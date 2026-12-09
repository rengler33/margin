//! A pretend agent and pretend processes, for driving the engine in tests.
//!
//! [`FakeAgent`] speaks a protocol simple enough to write by hand, one event
//! per line: `session <id>`, `progress <text>`, `reply <text>`, `done`,
//! `fail <reason>`. [`FakeProcesses`] plays a scripted run of such lines,
//! with side effects in between where a real agent would edit a file or call
//! the `margin` command.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};

use super::{
    AgentAdapter, Availability, Capabilities, CommandSpec, EditReport, Env, Instructions, RunEvent,
    RunRequest,
};
use crate::error::Result;
use crate::model::{ExternalSession, SessionScope};
use crate::process::{Exit, Killer, Launch, Process, ProcessPort};

#[derive(Debug, Clone)]
pub struct FakeAgent {
    pub id: &'static str,
    pub name: &'static str,
    pub capabilities: Capabilities,
    pub installed: bool,
    /// What it claims to have in the project's folder.
    pub sessions: Vec<ExternalSession>,
    /// What it claims to have in other folders.
    pub elsewhere: Vec<ExternalSession>,
}

impl Default for FakeAgent {
    fn default() -> Self {
        FakeAgent {
            id: "fake",
            name: "Fake",
            capabilities: Capabilities {
                resume: true,
                fork: true,
                edit_hook: true,
                restrict_edits: true,
                instructions: Instructions::Prepended,
            },
            installed: true,
            sessions: Vec::new(),
            elsewhere: Vec::new(),
        }
    }
}

impl AgentAdapter for FakeAgent {
    fn id(&self) -> &'static str {
        self.id
    }

    fn display_name(&self) -> &'static str {
        self.name
    }

    fn install_hint(&self) -> &'static str {
        "Install the fake agent."
    }

    fn capabilities(&self) -> Capabilities {
        self.capabilities
    }

    fn detect(&self, _env: &Env) -> Availability {
        if self.installed {
            Availability::Ready {
                program: PathBuf::from("fake-agent"),
            }
        } else {
            Availability::NotInstalled
        }
    }

    fn list_sessions(
        &self,
        _env: &Env,
        _project: &Path,
        scope: SessionScope,
    ) -> Result<Vec<ExternalSession>> {
        Ok(match scope {
            SessionScope::Project => self.sessions.clone(),
            SessionScope::Elsewhere => self.elsewhere.clone(),
        })
    }

    fn command(&self, run: &RunRequest<'_>) -> CommandSpec {
        let mut args = vec![format!("{}\n\n{}", run.instructions, run.message)];
        if let Some(theirs) = run.fork_from {
            args.extend(["--fork".into(), theirs.into()]);
        } else if let Some(session) = run.session {
            args.extend(["--session".into(), session.into()]);
        }
        args.extend(["--only".into(), run.file.into()]);
        CommandSpec {
            program: run.program.to_path_buf(),
            args,
            env: Vec::new(),
            files: vec![(
                run.data_dir.join("hook.txt"),
                format!("{} hook\n", run.margin.display()),
            )],
        }
    }

    fn parse_output(&self, line: &str) -> Vec<RunEvent> {
        let (word, rest) = line.split_once(' ').unwrap_or((line, ""));
        let rest = rest.to_string();
        match word {
            "session" => vec![RunEvent::SessionStarted(rest)],
            "progress" => vec![RunEvent::Progress(rest)],
            "reply" => vec![RunEvent::Reply(rest)],
            "done" => vec![RunEvent::Finished],
            "fail" => vec![RunEvent::Failed(rest)],
            _ => Vec::new(),
        }
    }

    /// The payload is `<session>\n<path>`.
    fn parse_hook(&self, payload: &[u8]) -> Option<EditReport> {
        let text = std::str::from_utf8(payload).ok()?;
        let (session, path) = text.trim_end().split_once('\n')?;
        Some(EditReport {
            path: PathBuf::from(path),
            session: Some(session.to_string()),
        })
    }
}

/// One thing a scripted process does.
pub enum Step {
    /// Write a line of output.
    Line(String),
    /// Do something an agent would do between lines.
    Do(Box<dyn FnOnce() + Send>),
    /// Sit there until stopped.
    Hang,
    /// End with this status instead of success.
    Exit(Exit),
}

impl Step {
    pub fn line(text: impl Into<String>) -> Step {
        Step::Line(text.into())
    }

    pub fn act(action: impl FnOnce() + Send + 'static) -> Step {
        Step::Do(Box::new(action))
    }
}

type Script = Box<dyn FnMut(&Launch) -> Result<Vec<Step>> + Send>;

/// Processes that follow a script instead of running anything.
pub struct FakeProcesses {
    script: Mutex<Script>,
    launches: Mutex<Vec<Launch>>,
}

impl FakeProcesses {
    /// `script` is asked what each launched process should do.
    pub fn new(script: impl FnMut(&Launch) -> Result<Vec<Step>> + Send + 'static) -> FakeProcesses {
        FakeProcesses {
            script: Mutex::new(Box::new(script)),
            launches: Mutex::new(Vec::new()),
        }
    }

    /// Everything that has been started, in order.
    pub fn launches(&self) -> Vec<Launch> {
        self.launches.lock().unwrap().clone()
    }
}

impl ProcessPort for FakeProcesses {
    fn spawn(&self, launch: &Launch) -> Result<Box<dyn Process>> {
        self.launches.lock().unwrap().push(launch.clone());
        let steps = (self.script.lock().unwrap())(launch)?;
        Ok(Box::new(FakeProcess {
            steps: steps.into(),
            killed: Arc::new((Mutex::new(false), Condvar::new())),
            exit: None,
        }))
    }
}

struct FakeProcess {
    steps: VecDeque<Step>,
    killed: Arc<(Mutex<bool>, Condvar)>,
    exit: Option<Exit>,
}

impl FakeProcess {
    fn is_killed(&self) -> bool {
        *self.killed.0.lock().unwrap()
    }
}

impl Process for FakeProcess {
    fn next_line(&mut self) -> Option<String> {
        loop {
            if self.is_killed() {
                return None;
            }
            match self.steps.pop_front()? {
                Step::Line(line) => return Some(line),
                Step::Do(action) => action(),
                Step::Hang => {
                    let (flag, wake) = &*self.killed;
                    let mut killed = flag.lock().unwrap();
                    while !*killed {
                        killed = wake.wait(killed).unwrap();
                    }
                }
                Step::Exit(exit) => {
                    self.exit = Some(exit);
                    return None;
                }
            }
        }
    }

    fn wait(&mut self) -> Exit {
        if self.is_killed() {
            return Exit::default();
        }
        self.exit.take().unwrap_or(Exit {
            success: true,
            code: Some(0),
            stderr: String::new(),
        })
    }

    fn killer(&self) -> Killer {
        let killed = self.killed.clone();
        Arc::new(move || {
            *killed.0.lock().unwrap() = true;
            killed.1.notify_all();
        })
    }
}
