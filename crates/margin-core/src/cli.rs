//! The `margin` command: the app's binary, run with arguments.
//!
//! This is how every agent reads and answers threads, since every one of
//! them can run a shell command. It works on the same database as the app,
//! which notices what it wrote; it writes nothing else, anywhere.
//!
//! ```text
//! margin threads [--file <path>] [--open]
//! margin thread show <id>
//! margin thread reply <id> <text>
//! margin thread resolve <id>
//! margin thread new <path> --lines <a-b> --kind question|change "<text>"
//! margin hook
//! ```
//!
//! Notes are private to the user: the command behaves as if they didn't
//! exist.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use crate::agents::{AgentAdapter, Agents};
use crate::engine::Engine;
use crate::error::{Error, Result};
use crate::model::{RunStatus, ThreadInfo, ThreadKind, ThreadStatus};
use crate::project::{AgentEdit, Project};
use crate::runs::RunRow;
use crate::threads::{author_label, kind_label, where_label, CommentAuthor};

/// The environment variable that ties a command to one of Margin's runs.
pub const RUN_TOKEN: &str = "MARGIN_RUN";

pub const USAGE: &str = "\
Usage:
  margin threads [--file <path>] [--open]     list threads, with quote, kind and where they are
  margin thread show <id>                     the quote, where it is now, every message
  margin thread reply <id> <text>             add a comment (\"-\" reads the text from standard input)
  margin thread resolve <id>
  margin thread new <path> --lines <a-b> --kind question|change <text>
  margin hook                                 for an agent's edit hook: reads its payload on standard input
";

/// Whether `margin <arg> …` is a command rather than a project to open.
pub fn is_command(arg: &str) -> bool {
    matches!(arg, "threads" | "thread" | "hook" | "session" | "help")
}

/// One invocation, with everything it takes from its surroundings.
pub struct Invocation<'a> {
    /// The arguments after the program's name.
    pub args: &'a [String],
    pub cwd: &'a Path,
    /// `MARGIN_RUN`, if set.
    pub run_token: Option<&'a str>,
}

/// If this process was started as the `margin` command, run it and return
/// its exit code. `None` means it wasn't: carry on as the app.
pub fn from_process(agents: &Agents) -> Option<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if !args.first().is_some_and(|arg| is_command(arg)) {
        return None;
    }
    let token = std::env::var(RUN_TOKEN).ok().filter(|t| !t.is_empty());
    let cwd = std::env::current_dir().unwrap_or_default();
    let invocation = Invocation {
        args: &args,
        cwd: &cwd,
        run_token: token.as_deref(),
    };
    // A hook must never get in the agent's way, whatever goes wrong.
    let quiet = args[0] == "hook";
    let result = Engine::attach(&Engine::default_data_dir()).and_then(|engine| {
        run(
            &engine,
            agents,
            &invocation,
            &mut std::io::stdin().lock(),
            &mut std::io::stdout().lock(),
        )
    });
    Some(match result {
        Ok(()) => 0,
        Err(_) if quiet => 0,
        Err(e) => {
            eprintln!("margin: {e}");
            1
        }
    })
}

/// Who is running the command, as far as it can be proven.
struct Caller<'a> {
    project: Project,
    /// The live run whose token came with the command, and its agent.
    run: Option<(RunRow, &'a dyn AgentAdapter)>,
}

impl Caller<'_> {
    /// Comments are the agent's own only inside one of Margin's runs.
    /// Outside one, anything could have run the command.
    fn author(&self) -> CommentAuthor<'_> {
        match &self.run {
            Some((run, adapter)) => CommentAuthor::Ai {
                name: adapter.display_name(),
                run_id: run.id,
            },
            None => CommentAuthor::Agent,
        }
    }
}

fn other(message: impl Into<String>) -> Error {
    Error::Other(message.into())
}

pub fn run(
    engine: &Engine,
    agents: &Agents,
    invocation: &Invocation<'_>,
    stdin: &mut dyn Read,
    out: &mut dyn Write,
) -> Result<()> {
    let args: Vec<&str> = invocation.args.iter().map(String::as_str).collect();
    let mut say = |text: String| {
        let _ = out.write_all(text.as_bytes());
    };
    match args.as_slice() {
        ["help", ..] => say(USAGE.into()),
        ["hook", ..] => hook(engine, agents, invocation, stdin)?,
        ["session", "release", project, agent] => {
            engine
                .lock()
                .set_session_in_terminal(project, agent, false)?;
        }
        ["threads", options @ ..] => {
            let caller = caller(engine, agents, invocation)?;
            say(list(&caller, invocation, options)?);
        }
        ["thread", "show", id] => {
            let caller = caller(engine, agents, invocation)?;
            let thread = visible(&caller.project, id)?;
            say(caller.project.describe_thread(&thread)?);
        }
        ["thread", "reply", id, text @ ..] => {
            let caller = caller(engine, agents, invocation)?;
            let thread = visible(&caller.project, id)?;
            let body = match text {
                [] => return Err(other("Say what the reply is")),
                ["-"] => {
                    let mut body = String::new();
                    stdin
                        .read_to_string(&mut body)
                        .map_err(|e| other(format!("couldn't read the reply: {e}")))?;
                    body
                }
                words => words.join(" "),
            };
            caller.project.reply_as(thread.id, &body, caller.author())?;
            say(format!("Replied to thread {}.\n", thread.id));
        }
        ["thread", "resolve", id] => {
            let caller = caller(engine, agents, invocation)?;
            let thread = visible(&caller.project, id)?;
            caller
                .project
                .set_thread_status(thread.id, ThreadStatus::Resolved)?;
            say(format!("Resolved thread {}.\n", thread.id));
        }
        ["thread", "new", path, options @ ..] => {
            let caller = caller(engine, agents, invocation)?;
            let new = new_thread(options)?;
            let file_id = file_at(&caller.project, invocation.cwd, path)?;
            let thread = caller.project.create_thread_on_lines(
                file_id,
                new.lines,
                new.kind,
                &new.body,
                caller.author(),
            )?;
            say(format!("Started thread {}.\n", thread.id));
        }
        _ => return Err(other(format!("unknown command\n\n{USAGE}"))),
    }
    Ok(())
}

/// Work out which project the command is about, and whether it is running
/// inside one of Margin's runs.
fn caller<'a>(
    engine: &Engine,
    agents: &'a Agents,
    invocation: &Invocation<'_>,
) -> Result<Caller<'a>> {
    if let Some((run, adapter)) = live_run(engine, agents, invocation)? {
        if let Some(project) = engine.project_by_id(&run.project_id)? {
            return Ok(Caller {
                project,
                run: Some((run, adapter)),
            });
        }
    }
    let project = engine.project_containing(invocation.cwd)?.ok_or_else(|| {
        other(format!(
            "{} isn't in a project Margin has open. Open the folder in Margin first.",
            invocation.cwd.display()
        ))
    })?;
    Ok(Caller { project, run: None })
}

/// The run the command's token names, if that run is still going.
fn live_run<'a>(
    engine: &Engine,
    agents: &'a Agents,
    invocation: &Invocation<'_>,
) -> Result<Option<(RunRow, &'a dyn AgentAdapter)>> {
    let Some(token) = invocation.run_token else {
        return Ok(None);
    };
    let run = engine.lock().run_by_token(token)?;
    Ok(run
        .filter(|run| run.status == RunStatus::Running)
        .and_then(|run| {
            let adapter = agents.get(&run.agent)?.as_ref();
            Some((run, adapter))
        }))
}

/// A thread the command may see: one of this project's, and not a note.
fn visible(project: &Project, id: &str) -> Result<ThreadInfo> {
    let unknown = || other(format!("There is no thread {id} in this project"));
    let id: i64 = id.trim_start_matches('#').parse().map_err(|_| unknown())?;
    project
        .thread(id)
        .ok()
        .filter(|thread| thread.kind != ThreadKind::Note)
        .ok_or_else(unknown)
}

/// The tracked file a path names; relative paths are from where the
/// command was run.
fn file_at(project: &Project, cwd: &Path, path: &str) -> Result<i64> {
    let abs = cwd.join(path);
    let abs = abs.canonicalize().unwrap_or(abs);
    project
        .file_id_at(&abs)?
        .ok_or_else(|| other(format!("{path} isn't a markdown file Margin is tracking")))
}

fn list(caller: &Caller<'_>, invocation: &Invocation<'_>, options: &[&str]) -> Result<String> {
    let mut open_only = false;
    let mut file = None;
    let mut options = options.iter();
    while let Some(option) = options.next() {
        match *option {
            "--open" => open_only = true,
            "--file" => {
                let path = options.next().ok_or_else(|| other("--file needs a path"))?;
                file = Some(file_at(&caller.project, invocation.cwd, path)?);
            }
            unknown => return Err(other(format!("unknown option {unknown}\n\n{USAGE}"))),
        }
    }

    let mut out = String::new();
    for (rel_path, thread) in caller.project.threads_for_agents(file)? {
        if open_only && thread.status != ThreadStatus::Open {
            continue;
        }
        let place = caller.project.thread_place(&thread)?;
        let quote = thread.quote.lines().next().unwrap_or_default();
        let last = thread.comments.last();
        out.push_str(&format!(
            "{}  {} · {} · {}\n    > {}\n    {} message{}, last from {}\n",
            thread.id,
            kind_label(thread.kind),
            thread.status.as_str(),
            where_label(&rel_path, place.as_ref()),
            quote,
            thread.comments.len(),
            if thread.comments.len() == 1 { "" } else { "s" },
            last.map_or("nobody", |c| author_label(
                c.author_kind,
                c.author_name.as_deref()
            )),
        ));
    }
    if out.is_empty() {
        out = if open_only {
            "No open threads.\n".into()
        } else {
            "No threads.\n".into()
        };
    }
    Ok(out)
}

struct NewOnLines {
    lines: (usize, usize),
    kind: ThreadKind,
    body: String,
}

fn new_thread(options: &[&str]) -> Result<NewOnLines> {
    let mut lines = None;
    let mut kind = None;
    let mut body = Vec::new();
    let mut options = options.iter();
    while let Some(option) = options.next() {
        match *option {
            "--lines" => {
                let range = options
                    .next()
                    .ok_or_else(|| other("--lines needs a range"))?;
                let (first, last) = range.split_once('-').unwrap_or((range, range));
                let parse = |n: &str| {
                    n.parse::<usize>().map_err(|_| {
                        other(format!(
                            "--lines takes line numbers, like 12-14, not {range}"
                        ))
                    })
                };
                lines = Some((parse(first)?, parse(last)?));
            }
            "--kind" => {
                kind = Some(match options.next().copied() {
                    Some("question") => ThreadKind::Question,
                    Some("change") => ThreadKind::ChangeRequest,
                    _ => return Err(other("--kind is question or change")),
                });
            }
            word => body.push(word),
        }
    }
    Ok(NewOnLines {
        lines: lines.ok_or_else(|| other("Say which lines the thread is about: --lines <a-b>"))?,
        kind: kind.ok_or_else(|| other("Say what kind of thread it is: --kind question|change"))?,
        body: body.join(" "),
    })
}

/// An agent's hook reporting that it wrote a file. Only counts inside one
/// of Margin's runs; the adapter of that run's agent reads the payload.
fn hook(
    engine: &Engine,
    agents: &Agents,
    invocation: &Invocation<'_>,
    stdin: &mut dyn Read,
) -> Result<()> {
    let mut payload = Vec::new();
    stdin
        .read_to_end(&mut payload)
        .map_err(|e| other(format!("couldn't read the hook's payload: {e}")))?;
    let Some((run, adapter)) = live_run(engine, agents, invocation)? else {
        return Ok(());
    };
    let Some(report) = adapter.parse_hook(&payload) else {
        return Ok(());
    };
    let Some(project) = engine.project_by_id(&run.project_id)? else {
        return Ok(());
    };
    let path: PathBuf = if report.path.is_absolute() {
        report.path
    } else {
        invocation.cwd.join(report.path)
    };
    project.report_agent_edit(&AgentEdit {
        run_id: run.id,
        run_started_at: run.started_at.unwrap_or(run.queued_at),
        agent: adapter.id(),
        agent_name: adapter.display_name(),
        session: report.session.as_deref().or(run.session_id.as_deref()),
        path: &path,
    })?;
    Ok(())
}
