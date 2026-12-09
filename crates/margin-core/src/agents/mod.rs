//! The port through which the engine reaches a coding agent.
//!
//! Everything that is product (which threads to send, the queue, replies,
//! attribution) lives in [`crate::runs`] and never names an agent. An
//! [`AgentAdapter`] only translates: how to start the agent's own
//! command-line tool, what its output means, what its hook payload says,
//! where it keeps its sessions. An adapter has no database, no queue and no
//! UI, so each one can be tested from recorded output.
//!
//! See `docs/specs/002-sending-threads.md`.

pub mod claude_code;
pub mod fake;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::error::Result;
use crate::model::{ExternalSession, SessionScope};

/// How an agent takes its standing instructions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Instructions {
    /// Its tool has a flag for them.
    Flag,
    /// They go in front of each message.
    Prepended,
}

/// What an agent's tool can do, so the engine and the interface can adapt
/// without knowing which agent it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Capabilities {
    /// A later run can continue the same session.
    pub resume: bool,
    /// A session can be copied, leaving the original untouched.
    pub fork: bool,
    /// It reports its edits through a hook, so they can be attributed.
    pub edit_hook: bool,
    /// It can be held to editing one file.
    pub restrict_edits: bool,
    pub instructions: Instructions,
}

/// Where to look for an agent's tool and its files.
#[derive(Debug, Clone, Default)]
pub struct Env {
    /// Folders searched for programs, in order.
    pub path: Vec<PathBuf>,
    pub home: Option<PathBuf>,
}

impl Env {
    /// The first `name` on the path that is a file.
    pub fn find(&self, name: &str) -> Option<PathBuf> {
        let names: Vec<String> = if cfg!(windows) {
            vec![
                format!("{name}.exe"),
                format!("{name}.cmd"),
                name.to_string(),
            ]
        } else {
            vec![name.to_string()]
        };
        self.path
            .iter()
            .flat_map(|dir| names.iter().map(move |n| dir.join(n)))
            .find(|candidate| candidate.is_file())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Availability {
    Ready {
        /// The tool to run.
        program: PathBuf,
    },
    NotInstalled,
    NotSignedIn,
}

/// One run, described without reference to any agent.
#[derive(Debug, Clone)]
pub struct RunRequest<'a> {
    /// The folder the agent works in.
    pub project: &'a Path,
    /// The agent's tool, as [`AgentAdapter::detect`] found it.
    pub program: &'a Path,
    /// Margin's session with this agent, once there is one.
    pub session: Option<&'a str>,
    /// Start from a copy of this session of the agent's own instead.
    pub fork_from: Option<&'a str>,
    pub message: &'a str,
    pub instructions: &'a str,
    /// The one file it may edit, relative to `project`.
    pub file: &'a str,
    /// Identifies the run to the `margin` command and the hook.
    pub token: &'a str,
    /// The `margin` binary.
    pub margin: &'a Path,
    /// This adapter's folder in Margin's app data, for anything it needs on
    /// disk. Never the project, never the agent's own config folder.
    pub data_dir: &'a Path,
}

/// Everything needed to start a run.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CommandSpec {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    /// Files to write first, all inside [`RunRequest::data_dir`].
    pub files: Vec<(PathBuf, String)>,
}

/// What a line of an agent's output can mean to the engine. Anything an
/// adapter can't map is dropped, not passed through.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunEvent {
    /// The session this run belongs to.
    SessionStarted(String),
    /// What it is doing now, in a few words.
    Progress(String),
    /// Something it said to the user.
    Reply(String),
    Finished,
    Failed(String),
}

/// An agent's hook saying it wrote a file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EditReport {
    pub path: PathBuf,
    pub session: Option<String>,
}

/// One agent's translation layer.
pub trait AgentAdapter: Send + Sync {
    /// Stable id, stored in the database: `claude-code`.
    fn id(&self) -> &'static str;
    /// The name on bylines and buttons: "Claude".
    fn display_name(&self) -> &'static str;
    /// One line on how to get the tool, for when it isn't installed.
    fn install_hint(&self) -> &'static str;
    fn capabilities(&self) -> Capabilities;

    /// Is the tool installed and signed in? Cheap; no network.
    fn detect(&self, env: &Env) -> Availability;

    /// The agent's own sessions, newest first, for "Start from an existing
    /// session": the ones in the project's folder and the folders under it,
    /// or the ones everywhere else. Each says which folder, unless that is
    /// the project's own. Whatever can't be read is left out.
    fn list_sessions(
        &self,
        env: &Env,
        project: &Path,
        scope: SessionScope,
    ) -> Result<Vec<ExternalSession>>;

    /// How to start one run.
    fn command(&self, run: &RunRequest<'_>) -> CommandSpec;

    /// One line of the tool's machine-readable output.
    fn parse_output(&self, line: &str) -> Vec<RunEvent>;

    /// The hook's payload (what `margin hook` read on stdin).
    fn parse_hook(&self, payload: &[u8]) -> Option<EditReport>;
}

/// The agents Margin can drive. The first is the default.
#[derive(Clone)]
pub struct Agents(Arc<Vec<Arc<dyn AgentAdapter>>>);

impl Agents {
    /// Every adapter that ships.
    pub fn builtin() -> Agents {
        Agents::new(vec![Arc::new(claude_code::ClaudeCode)])
    }

    pub fn new(adapters: Vec<Arc<dyn AgentAdapter>>) -> Agents {
        assert!(!adapters.is_empty(), "at least one agent adapter");
        Agents(Arc::new(adapters))
    }

    pub fn get(&self, id: &str) -> Option<&Arc<dyn AgentAdapter>> {
        self.0.iter().find(|a| a.id() == id)
    }

    pub fn all(&self) -> &[Arc<dyn AgentAdapter>] {
        &self.0
    }

    /// The agent used when nothing else has been chosen.
    pub fn first(&self) -> &Arc<dyn AgentAdapter> {
        &self.0[0]
    }
}

/// The last component of a path, for progress lines ("Reading spec.md").
pub(crate) fn file_name(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

/// A message cut down to its first line, for showing in a thread.
pub(crate) fn one_line(text: &str) -> String {
    const MAX: usize = 200;
    let line = text.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
    let line = line.trim();
    if line.chars().count() > MAX {
        let cut: String = line.chars().take(MAX).collect();
        format!("{}…", cut.trim_end())
    } else {
        line.to_string()
    }
}
