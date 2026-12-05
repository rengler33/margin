//! Sending threads to an agent, end to end through the engine: the queue,
//! sessions, the `margin` command and attribution. A fake agent and fake
//! processes stand in for a real tool, so nothing here needs one installed.

mod common;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::*;
use margin_core::agents::fake::{FakeAgent, FakeProcesses, Step};
use margin_core::agents::{
    AgentAdapter, Agents, Availability, Capabilities, CommandSpec, EditReport, Env, RunEvent,
    RunRequest,
};
use margin_core::cli::{self, Invocation};
use margin_core::process::{Exit, Launch};
use margin_core::runs::full_access_setting;
use margin_core::{
    AuthorKind, Engine, ExternalSession, NewThread, Project, Result, RevisionInfo, RunInfo,
    RunStatus, Runner, RunnerConfig, ThreadInfo, ThreadKind, ThreadStatus,
};

const SPEC: &str = "# Spec\n\nTokens expire after 15 minutes.\n\nRefresh is manual.\n";

// ── Rig ─────────────────────────────────────────────────────────────────────

struct Rig {
    fx: Fixture,
    project: Project,
    /// `spec.md`.
    file: i64,
    agents: Agents,
    processes: Arc<FakeProcesses>,
    runner: Runner,
    changes: Arc<AtomicUsize>,
}

fn fake() -> Agents {
    Agents::new(vec![Arc::new(FakeAgent::default())])
}

fn rig(agents: &Agents, script: impl FnMut(&Launch) -> Result<Vec<Step>> + Send + 'static) -> Rig {
    let fx = Fixture::new();
    fx.write("spec.md", SPEC);
    fx.write("other.md", "Something else.\n");
    let project = fx.open();
    let file = file_id(&project, "spec.md");
    let processes = Arc::new(FakeProcesses::new(script));
    let changes = Arc::new(AtomicUsize::new(0));
    let runner = fx.engine.runner(config(agents, &processes, &changes));
    Rig {
        fx,
        project,
        file,
        agents: agents.clone(),
        processes,
        runner,
        changes,
    }
}

fn config(
    agents: &Agents,
    processes: &Arc<FakeProcesses>,
    changes: &Arc<AtomicUsize>,
) -> RunnerConfig {
    let changes = changes.clone();
    RunnerConfig {
        agents: agents.clone(),
        processes: processes.clone(),
        env: Env {
            path: vec![PathBuf::from("/usr/bin")],
            home: None,
        },
        margin: PathBuf::from("/Applications/Margin.app/Contents/MacOS/Margin"),
        on_change: Box::new(move |_| {
            changes.fetch_add(1, Ordering::SeqCst);
        }),
    }
}

impl Rig {
    fn thread(&self, quote: &str, kind: ThreadKind, body: &str) -> ThreadInfo {
        thread_on(&self.project, self.file, SPEC, quote, kind, body)
    }

    fn send(&self, thread: &ThreadInfo) -> RunInfo {
        self.runner.send(&self.project, &[thread.id]).unwrap()
    }

    /// Send and wait for the queue to drain.
    fn run(&self, thread: &ThreadInfo) -> RunInfo {
        let run = self.send(thread);
        self.runner.wait_idle();
        self.run_now(run.id)
    }

    fn run_now(&self, id: i64) -> RunInfo {
        let state = self.runner.state(&self.project).unwrap();
        state
            .runs
            .into_iter()
            .find(|run| run.id == id)
            .unwrap_or_else(|| panic!("run {id} isn't in the state"))
    }

    fn reload(&self, thread: &ThreadInfo) -> ThreadInfo {
        self.project.thread(thread.id).unwrap()
    }

    /// The `margin` command, run by hand in the project folder.
    fn margin(&self, args: &[&str]) -> std::result::Result<String, String> {
        margin(&self.fx.engine, &self.agents, &self.fx.root, None, args, "")
    }

    /// The file's revisions, oldest first.
    fn history(&self) -> Vec<RevisionInfo> {
        oldest_first(&self.project, self.file)
    }

    fn authors(&self) -> Vec<(AuthorKind, Option<String>)> {
        self.history()
            .into_iter()
            .map(|r| (r.author_kind, r.author_name))
            .collect()
    }
}

fn oldest_first(project: &Project, file: i64) -> Vec<RevisionInfo> {
    let mut revisions = project.revisions(file).unwrap();
    revisions.reverse();
    revisions
}

fn thread_on(
    project: &Project,
    file: i64,
    content: &str,
    quote: &str,
    kind: ThreadKind,
    body: &str,
) -> ThreadInfo {
    let at = content.find(quote).expect("the quote is in the file");
    project
        .create_thread(
            file,
            NewThread {
                kind,
                quote: quote.into(),
                prefix: String::new(),
                suffix: String::new(),
                offset_hint: content[..at].encode_utf16().count() as i64,
                body: body.into(),
            },
        )
        .unwrap()
}

fn margin(
    engine: &Engine,
    agents: &Agents,
    cwd: &Path,
    token: Option<&str>,
    args: &[&str],
    stdin: &str,
) -> std::result::Result<String, String> {
    let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
    let mut out = Vec::new();
    cli::run(
        engine,
        agents,
        &Invocation {
            args: &args,
            cwd,
            run_token: token,
        },
        &mut stdin.as_bytes(),
        &mut out,
    )
    .map_err(|e| e.to_string())?;
    Ok(String::from_utf8(out).unwrap())
}

/// What an agent's process can do from inside a run: everything goes
/// through the environment it was started with, as it would for a real one.
#[derive(Clone)]
struct Inside {
    launch: Launch,
    agents: Agents,
}

impl Inside {
    fn new(launch: &Launch, agents: &Agents) -> Inside {
        Inside {
            launch: launch.clone(),
            agents: agents.clone(),
        }
    }

    fn var(&self, name: &str) -> String {
        var(&self.launch, name).unwrap_or_else(|| panic!("{name} is set for the run"))
    }

    /// A second connection to the database, as another process has.
    fn engine(&self) -> Engine {
        Engine::attach(Path::new(&self.var("MARGIN_DATA_DIR"))).unwrap()
    }

    fn margin(&self, args: &[&str], stdin: &str) -> String {
        let token = self.var("MARGIN_RUN");
        margin(
            &self.engine(),
            &self.agents,
            &self.launch.cwd,
            Some(&token),
            args,
            stdin,
        )
        .unwrap()
    }

    /// Write a file and report it through the hook, as the agent's edit
    /// tool does.
    fn edit(&self, rel: &str, content: &str) {
        self.write(rel, content);
        self.hook(rel);
    }

    fn write(&self, rel: &str, content: &str) {
        fs::write(self.launch.cwd.join(rel), content).unwrap();
    }

    fn hook(&self, rel: &str) {
        let payload = format!("s1\n{}", self.launch.cwd.join(rel).display());
        self.margin(&["hook"], &payload);
    }

    /// The watcher noticing what changed on disk.
    fn reconcile(&self) {
        let project = self
            .engine()
            .project_containing(&self.launch.cwd)
            .unwrap()
            .unwrap();
        project.reconcile(&[]).unwrap();
    }
}

fn var(launch: &Launch, name: &str) -> Option<String> {
    launch
        .env
        .iter()
        .rev()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.clone())
}

fn until(what: &str, done: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(2));
    }
}

fn lines(lines: &[&str]) -> Vec<Step> {
    lines.iter().map(|line| Step::line(*line)).collect()
}

// ── A run ───────────────────────────────────────────────────────────────────

#[test]
fn a_change_request_is_edited_answered_and_attributed() {
    let agents = fake();
    let inside_agents = agents.clone();
    let rig = rig(&agents, move |launch| {
        let agent = Inside::new(launch, &inside_agents);
        let (edit, reply) = (agent.clone(), agent.clone());
        Ok(vec![
            Step::line("session s1"),
            Step::line("progress Editing spec.md"),
            Step::act(move || edit.edit("spec.md", &SPEC.replace("15", "30"))),
            Step::act(move || {
                let out = reply.margin(&["thread", "reply", "1", "Now", "30", "minutes."], "");
                assert_eq!(out, "Replied to thread 1.\n");
            }),
            Step::line("done"),
        ])
    });
    let before = tree(&rig.fx.root);
    let thread = rig.thread("15 minutes", ThreadKind::ChangeRequest, "Make it 30.");

    let run = rig.run(&thread);
    assert_eq!(run.status, RunStatus::Done, "{:?}", run.error);
    assert_eq!(run.thread_ids, [thread.id]);
    assert!(
        rig.changes.load(Ordering::SeqCst) >= 3,
        "queued, running, done"
    );

    // How it was started: in the project, told which thread, held to the
    // thread's file, able to find `margin` and to prove which run it is.
    let launches = rig.processes.launches();
    assert_eq!(launches.len(), 1);
    let launch = &launches[0];
    assert_eq!(launch.cwd, rig.fx.root);
    assert!(launch.args[0].contains("Margin thread 1 on spec.md is waiting for you."));
    assert!(launch.args[0].contains("> 15 minutes"));
    assert!(launch.args[0].contains("Make it 30."));
    assert_eq!(launch.args[1..], ["--only", "spec.md"]);
    let data = rig.fx.engine.data_dir();
    let path = var(launch, "PATH").unwrap();
    assert!(path.starts_with(&data.join("bin").display().to_string()));
    assert!(path.ends_with("/usr/bin"));
    assert!(var(launch, "MARGIN_RUN").is_some());

    // The watcher delivers the change; the hook's report makes it the
    // agent's.
    rig.project.reconcile(&[]).unwrap();
    let revisions = rig.history();
    assert_eq!(revisions.len(), 2);
    let edit = revisions.last().unwrap();
    assert_eq!(edit.author_kind, AuthorKind::Ai);
    assert_eq!(edit.author_name.as_deref(), Some("Fake"));

    // Its answer is in the thread under its name, with the change attached.
    let thread = rig.reload(&thread);
    assert_eq!(thread.comments.len(), 2);
    let answer = &thread.comments[1];
    assert_eq!(answer.author_kind, AuthorKind::Ai);
    assert_eq!(answer.author_name.as_deref(), Some("Fake"));
    assert_eq!(answer.body, "Now 30 minutes.");
    let changes = answer
        .changes
        .as_ref()
        .expect("the reply carries the change");
    assert_eq!(changes.count, 1);
    assert_eq!(changes.from_rev, Some(revisions[0].id));
    assert_eq!(changes.to_rev, edit.id);
    assert_eq!(thread.comments[0].changes, None);

    // The session is Margin's from now on.
    let state = rig.runner.state(&rig.project).unwrap();
    assert!(state.session.started);
    assert_eq!(state.session.conversations, 1);
    assert_eq!(state.agent.name, "Fake");

    // Nothing but the edit touched the project folder; what the adapter
    // needed on disk went into Margin's own.
    assert_eq!(tree(&rig.fx.root), before);
    assert_eq!(rig.fx.read("other.md"), "Something else.\n");
    assert!(data.join("agents/fake/hook.txt").is_file());
}

#[test]
fn the_next_send_continues_the_session_and_is_its_own_turn() {
    let agents = fake();
    let inside_agents = agents.clone();
    let mut run = 0;
    let rig = rig(&agents, move |launch| {
        run += 1;
        let agent = Inside::new(launch, &inside_agents);
        let text = match run {
            1 => SPEC.replace("15", "30"),
            _ => SPEC.replace("15", "30").replace("manual", "automatic"),
        };
        let twice = agent.clone();
        let again = text.replace("# Spec", "# The spec");
        Ok(vec![
            Step::line("session s1"),
            Step::act(move || {
                agent.edit("spec.md", &text);
                agent.reconcile();
            }),
            // A second edit in the same run.
            Step::act(move || {
                twice.edit("spec.md", &again);
                twice.reconcile();
            }),
            Step::line("reply Done."),
            Step::line("done"),
        ])
    });
    let first = rig.thread("15 minutes", ThreadKind::ChangeRequest, "Make it 30.");
    let second = rig.thread("manual", ThreadKind::ChangeRequest, "Automatic, please.");

    assert_eq!(rig.run(&first).status, RunStatus::Done);
    assert_eq!(rig.run(&second).status, RunStatus::Done);

    let launches = rig.processes.launches();
    assert!(!launches[0].args.contains(&"--session".to_string()));
    assert_eq!(launches[1].args[1..3], ["--session", "s1"]);
    assert_ne!(
        var(&launches[0], "MARGIN_RUN"),
        var(&launches[1], "MARGIN_RUN")
    );
    let state = rig.runner.state(&rig.project).unwrap();
    assert_eq!(state.session.conversations, 2);

    // Two edits in a run are one turn; the next run starts another.
    let revisions = rig.history();
    assert_eq!(revisions.len(), 5);
    assert!(revisions[1..]
        .iter()
        .all(|r| r.author_kind == AuthorKind::Ai));
    assert_eq!(revisions[1].turn_id, revisions[2].turn_id);
    assert_eq!(revisions[3].turn_id, revisions[4].turn_id);
    assert_ne!(revisions[2].turn_id, revisions[3].turn_id);

    // Each reply's chip covers that run's edits and no others.
    let chip = |thread: &ThreadInfo| {
        let comments = rig.reload(thread).comments;
        comments.last().unwrap().changes.clone().unwrap()
    };
    assert_eq!(chip(&first).from_rev, Some(revisions[0].id));
    assert_eq!(chip(&first).to_rev, revisions[2].id);
    assert_eq!(chip(&second).from_rev, Some(revisions[2].id));
    assert_eq!(chip(&second).to_rev, revisions[4].id);
}

#[test]
fn an_answer_only_in_the_agents_output_still_reaches_the_thread() {
    let agents = fake();
    let rig = rig(&agents, |_| {
        Ok(lines(&[
            "session s1",
            "reply Reading the file first.",
            "reply Access tokens; refresh tokens last a week.",
            "done",
        ]))
    });
    let thread = rig.thread("Tokens", ThreadKind::Question, "Access or refresh?");

    assert_eq!(rig.run(&thread).status, RunStatus::Done);

    let comments = rig.reload(&thread).comments;
    assert_eq!(comments.len(), 2);
    assert_eq!(comments[1].author_kind, AuthorKind::Ai);
    assert_eq!(
        comments[1].body,
        "Access tokens; refresh tokens last a week."
    );
    assert_eq!(comments[1].changes, None);
}

#[test]
fn an_answer_through_the_command_is_not_repeated() {
    let agents = fake();
    let inside_agents = agents.clone();
    let rig = rig(&agents, move |launch| {
        let agent = Inside::new(launch, &inside_agents);
        Ok(vec![
            Step::line("session s1"),
            Step::act(move || {
                // Text with quotes and a `$` comes in on standard input.
                agent.margin(&["thread", "reply", "1", "-"], "It's \"$TTL\" minutes.\n");
            }),
            Step::line("reply I answered in the thread."),
            Step::line("done"),
        ])
    });
    let thread = rig.thread("Tokens", ThreadKind::Question, "Access or refresh?");

    assert_eq!(rig.run(&thread).status, RunStatus::Done);

    let comments = rig.reload(&thread).comments;
    assert_eq!(comments.len(), 2);
    assert_eq!(comments[1].body, "It's \"$TTL\" minutes.");
}

#[test]
fn several_threads_go_in_one_run() {
    let agents = fake();
    let inside_agents = agents.clone();
    let rig = rig(&agents, move |launch| {
        let agent = Inside::new(launch, &inside_agents);
        Ok(vec![
            Step::act(move || {
                agent.margin(&["thread", "reply", "1", "First."], "");
                agent.margin(&["thread", "reply", "2", "Second."], "");
            }),
            Step::line("reply All done."),
            Step::line("done"),
        ])
    });
    let one = rig.thread("Tokens", ThreadKind::Question, "Which?");
    let two = rig.thread("manual", ThreadKind::ChangeRequest, "Automatic.");
    let note = rig.thread("Refresh", ThreadKind::Note, "Check with Sam.");

    let run = rig
        .runner
        .send(&rig.project, &[two.id, one.id, one.id])
        .unwrap();
    assert_eq!(run.thread_ids, [one.id, two.id]);
    rig.runner.wait_idle();

    let message = &rig.processes.launches()[0].args[0];
    assert!(message.contains("2 Margin threads on spec.md are waiting for you."));
    assert!(message.contains("Which?") && message.contains("Automatic."));
    assert!(!message.contains("Check with Sam."));
    // With more than one thread, a closing remark belongs to neither.
    assert_eq!(rig.reload(&one).comments.len(), 2);
    assert_eq!(rig.reload(&two).comments.len(), 2);
    assert_eq!(rig.reload(&note).comments.len(), 1);
}

// ── What may be sent ────────────────────────────────────────────────────────

#[test]
fn only_open_questions_and_change_requests_on_one_file_are_sent() {
    let agents = fake();
    let rig = rig(&agents, |_| Ok(lines(&["done"])));
    let question = rig.thread("Tokens", ThreadKind::Question, "Which?");
    let note = rig.thread("Refresh", ThreadKind::Note, "Private.");
    let resolved = rig.thread("manual", ThreadKind::Question, "Why?");
    rig.project
        .set_thread_status(resolved.id, ThreadStatus::Resolved)
        .unwrap();
    let other = file_id(&rig.project, "other.md");
    let elsewhere = thread_on(
        &rig.project,
        other,
        "Something else.\n",
        "else",
        ThreadKind::Question,
        "What else?",
    );

    let refused = |ids: &[i64]| rig.runner.send(&rig.project, ids).unwrap_err().to_string();
    assert_eq!(refused(&[]), "There are no open threads to send");
    assert_eq!(refused(&[note.id]), "Notes are private and are never sent");
    assert_eq!(
        refused(&[question.id, note.id]),
        "Notes are private and are never sent"
    );
    assert_eq!(
        refused(&[resolved.id]),
        "Reopen the thread before sending it"
    );
    assert_eq!(
        refused(&[question.id, elsewhere.id]),
        "Threads sent together must be on the same file"
    );
    assert!(rig.runner.send(&rig.project, &[9999]).is_err());
    assert!(rig.processes.launches().is_empty());
}

// ── The queue ───────────────────────────────────────────────────────────────

#[test]
fn sends_wait_their_turn_and_can_be_stopped() {
    let agents = fake();
    let rig = rig(&agents, |_| {
        Ok(vec![
            Step::line("session s1"),
            Step::line("progress Reading spec.md"),
            Step::Hang,
        ])
    });
    let first = rig.thread("Tokens", ThreadKind::Question, "Which?");
    let second = rig.thread("manual", ThreadKind::Question, "Why?");
    let third = rig.thread("Refresh", ThreadKind::Question, "When?");

    let working = rig.send(&first);
    assert_eq!(working.status, RunStatus::Queued);
    until("the first run to say what it's doing", || {
        rig.run_now(working.id).progress.as_deref() == Some("Reading spec.md")
    });
    assert_eq!(rig.run_now(working.id).status, RunStatus::Running);

    let waiting = rig.send(&second);
    let behind = rig.send(&third);
    assert_eq!(rig.run_now(waiting.id).status, RunStatus::Queued);
    assert_eq!(rig.run_now(waiting.id).progress, None);
    assert_eq!(
        rig.runner
            .send(&rig.project, &[first.id])
            .unwrap_err()
            .to_string(),
        "Fake already has this thread"
    );
    // The session can't be changed under a run.
    assert!(rig.runner.new_session(&rig.project).is_err());

    // A waiting run that is stopped never starts.
    rig.runner.stop(&rig.project, waiting.id).unwrap();
    assert_eq!(rig.run_now(waiting.id).status, RunStatus::Stopped);

    // A working one is killed, and the queue moves on.
    rig.runner.stop(&rig.project, working.id).unwrap();
    until("the third run to start", || {
        rig.run_now(behind.id).status == RunStatus::Running
    });
    let stopped = rig.run_now(working.id);
    assert_eq!(stopped.status, RunStatus::Stopped);
    assert_eq!(stopped.error, None);
    assert_eq!(stopped.progress, None);

    rig.runner.stop_all();
    rig.runner.wait_idle();
    assert_eq!(rig.run_now(behind.id).status, RunStatus::Stopped);
    assert_eq!(
        rig.processes.launches().len(),
        2,
        "the stopped one never ran"
    );

    // A stopped thread can be sent again.
    assert!(rig.runner.send(&rig.project, &[second.id]).is_ok());
    rig.runner.stop_all();
    rig.runner.wait_idle();
}

#[test]
fn runs_left_by_an_earlier_margin_are_failed() {
    let agents = fake();
    let rig = rig(&agents, |_| Ok(vec![Step::Hang]));
    let thread = rig.thread("Tokens", ThreadKind::Question, "Which?");
    let run = rig.send(&thread);
    until("the run to start", || {
        rig.run_now(run.id).status == RunStatus::Running
    });

    // Margin starts again on the same data.
    let later = rig
        .fx
        .engine
        .runner(config(&agents, &rig.processes, &rig.changes));
    let state = later.state(&rig.project).unwrap();
    assert_eq!(state.runs[0].status, RunStatus::Failed);
    assert_eq!(
        state.runs[0].error.as_deref(),
        Some("Margin quit before this finished.")
    );

    rig.runner.stop_all();
    rig.runner.wait_idle();
    assert_eq!(rig.run_now(run.id).status, RunStatus::Failed);
}

// ── Failures ────────────────────────────────────────────────────────────────

#[test]
fn a_failed_run_says_why_in_one_line() {
    let agents = fake();
    let mut launch = 0;
    let rig = rig(&agents, move |_| {
        launch += 1;
        match launch {
            1 => Ok(lines(&["session s1", "fail You've hit your usage limit."])),
            2 => Ok(vec![Step::Exit(Exit {
                success: false,
                code: Some(1),
                stderr: "warning: slow start\nNot logged in. Run the tool to sign in.\n\n".into(),
            })]),
            3 => Ok(vec![Step::Exit(Exit {
                success: false,
                code: Some(7),
                stderr: String::new(),
            })]),
            _ => Err(margin_core::Error::Other("no such file".into())),
        }
    });
    let thread = rig.thread("Tokens", ThreadKind::Question, "Which?");

    let mut reasons = Vec::new();
    for _ in 0..4 {
        let run = rig.run(&thread);
        assert_eq!(run.status, RunStatus::Failed);
        reasons.push(run.error.unwrap());
    }
    assert_eq!(
        reasons,
        [
            "You've hit your usage limit.",
            "Not logged in. Run the tool to sign in.",
            "Fake stopped unexpectedly (exit code 7).",
            "Fake couldn't be started: no such file",
        ]
    );
    // Only the last run of a thread is kept in the state: one error line.
    let state = rig.runner.state(&rig.project).unwrap();
    assert_eq!(state.runs.len(), 1);
    assert_eq!(rig.reload(&thread).comments.len(), 1);
}

#[test]
fn an_agent_that_isnt_installed_fails_with_how_to_get_it() {
    let agents = Agents::new(vec![Arc::new(FakeAgent {
        installed: false,
        ..FakeAgent::default()
    })]);
    let rig = rig(&agents, |_| Ok(lines(&["done"])));
    let thread = rig.thread("Tokens", ThreadKind::Question, "Which?");

    let state = rig.runner.state(&rig.project).unwrap();
    assert!(!state.agent.installed);
    assert_eq!(state.agent.install_hint, "Install the fake agent.");

    let run = rig.run(&thread);
    assert_eq!(run.status, RunStatus::Failed);
    assert_eq!(
        run.error.as_deref(),
        Some("Fake isn't installed. Install the fake agent.")
    );
    assert!(rig.processes.launches().is_empty());
}

#[test]
fn an_agent_that_cant_be_held_to_one_file_needs_permission() {
    let mut loose = FakeAgent::default();
    loose.capabilities.restrict_edits = false;
    let agents = Agents::new(vec![Arc::new(loose)]);
    let rig = rig(&agents, |_| Ok(lines(&["session s1", "done"])));
    let thread = rig.thread("Tokens", ThreadKind::Question, "Which?");

    let run = rig.run(&thread);
    assert_eq!(run.status, RunStatus::Failed);
    assert_eq!(
        run.error.as_deref(),
        Some(
            "Fake can't be limited to one file. Allow it full write access in Settings to use it."
        )
    );
    assert!(rig.processes.launches().is_empty());

    rig.fx
        .engine
        .set_setting(&full_access_setting("fake"), "true")
        .unwrap();
    assert_eq!(rig.run(&thread).status, RunStatus::Done);
}

#[test]
fn a_thread_resolved_while_it_waited_is_not_sent() {
    let agents = fake();
    let rig = rig(&agents, |_| Ok(vec![Step::Hang]));
    let first = rig.thread("Tokens", ThreadKind::Question, "Which?");
    let second = rig.thread("manual", ThreadKind::Question, "Why?");
    let working = rig.send(&first);
    let waiting = rig.send(&second);
    rig.project
        .set_thread_status(second.id, ThreadStatus::Resolved)
        .unwrap();
    until("the first run to start", || {
        rig.run_now(working.id).status == RunStatus::Running
    });

    rig.runner.stop(&rig.project, working.id).unwrap();
    rig.runner.wait_idle();

    let run = rig.run_now(waiting.id);
    assert_eq!(run.status, RunStatus::Failed);
    assert_eq!(run.error.as_deref(), Some("The thread is no longer open."));
    assert_eq!(rig.processes.launches().len(), 1);
}

/// An adapter that asks for a file outside its own folder.
struct Stray(FakeAgent);

impl AgentAdapter for Stray {
    fn id(&self) -> &'static str {
        self.0.id()
    }
    fn display_name(&self) -> &'static str {
        self.0.display_name()
    }
    fn install_hint(&self) -> &'static str {
        self.0.install_hint()
    }
    fn capabilities(&self) -> Capabilities {
        self.0.capabilities()
    }
    fn detect(&self, env: &Env) -> Availability {
        self.0.detect(env)
    }
    fn list_sessions(&self, env: &Env, project: &Path) -> Result<Vec<ExternalSession>> {
        self.0.list_sessions(env, project)
    }
    fn command(&self, run: &RunRequest<'_>) -> CommandSpec {
        let mut spec = self.0.command(run);
        spec.files = vec![
            (run.project.join("CLAUDE.md"), "hello".into()),
            (run.data_dir.join("../../margin.db"), "hello".into()),
        ];
        spec
    }
    fn resume_command(&self, program: &Path, session: &str) -> Vec<String> {
        self.0.resume_command(program, session)
    }
    fn parse_output(&self, line: &str) -> Vec<RunEvent> {
        self.0.parse_output(line)
    }
    fn parse_hook(&self, payload: &[u8]) -> Option<EditReport> {
        self.0.parse_hook(payload)
    }
}

#[test]
fn an_adapter_cant_write_outside_its_own_folder() {
    let agents = Agents::new(vec![Arc::new(Stray(FakeAgent::default()))]);
    let rig = rig(&agents, |_| Ok(lines(&["done"])));
    let before = tree(&rig.fx.root);
    let thread = rig.thread("Tokens", ThreadKind::Question, "Which?");

    let run = rig.run(&thread);
    assert_eq!(run.status, RunStatus::Failed);
    assert_eq!(
        run.error.as_deref(),
        Some("Fake's adapter tried to write outside Margin's data folder")
    );
    assert_eq!(tree(&rig.fx.root), before);
    assert!(rig.processes.launches().is_empty());
    // The database is still a database.
    assert!(rig.runner.state(&rig.project).is_ok());
}

// ── Attribution ─────────────────────────────────────────────────────────────

#[test]
fn a_report_that_arrives_after_the_watcher_still_credits_the_agent() {
    let agents = fake();
    let inside_agents = agents.clone();
    let rig = rig(&agents, move |launch| {
        let agent = Inside::new(launch, &inside_agents);
        Ok(vec![
            Step::line("session s1"),
            Step::act(move || {
                agent.write("spec.md", &SPEC.replace("15", "30"));
                // The watcher wins the race: the change is recorded with
                // nobody to credit.
                agent.reconcile();
                let project = agent.engine().project_containing(&agent.launch.cwd);
                let project = project.unwrap().unwrap();
                let file = file_id(&project, "spec.md");
                let newest = oldest_first(&project, file).pop().unwrap();
                assert_eq!(newest.author_kind, AuthorKind::External);
                // Then the hook says whose it was.
                agent.hook("spec.md");
            }),
            Step::line("reply Done."),
            Step::line("done"),
        ])
    });
    let thread = rig.thread("15 minutes", ThreadKind::ChangeRequest, "Make it 30.");

    assert_eq!(rig.run(&thread).status, RunStatus::Done);
    rig.project.reconcile(&[]).unwrap();

    assert_eq!(
        rig.authors(),
        [
            (AuthorKind::External, None),
            (AuthorKind::Ai, Some("Fake".into()))
        ]
    );
    let answer = rig.reload(&thread).comments.pop().unwrap();
    assert_eq!(answer.changes.unwrap().count, 1);
}

#[test]
fn only_what_the_hook_reported_is_the_agents() {
    let agents = fake();
    let inside_agents = agents.clone();
    let rig = rig(&agents, move |launch| {
        let agent = Inside::new(launch, &inside_agents);
        Ok(vec![
            Step::line("session s1"),
            Step::act(move || {
                // The agent edits, and before the watcher has delivered it
                // someone else saves over the file.
                agent.edit("spec.md", &SPEC.replace("15", "30"));
                agent.write("spec.md", &SPEC.replace("15", "45"));
                agent.reconcile();
                // A change nobody reported, while the run is still going.
                agent.write("other.md", "Changed by something.\n");
                agent.reconcile();
            }),
            Step::line("done"),
        ])
    });
    let thread = rig.thread("15 minutes", ThreadKind::ChangeRequest, "Make it 30.");

    assert_eq!(rig.run(&thread).status, RunStatus::Done);

    assert_eq!(
        rig.authors(),
        [(AuthorKind::External, None), (AuthorKind::External, None)],
        "the content on disk isn't what the agent wrote"
    );
    let other = file_id(&rig.project, "other.md");
    let revisions = oldest_first(&rig.project, other);
    assert_eq!(revisions.last().unwrap().author_kind, AuthorKind::External);
}

#[test]
fn a_hook_outside_a_run_proves_nothing() {
    let agents = fake();
    let rig = rig(&agents, |_| Ok(lines(&["session s1", "done"])));
    let thread = rig.thread("15 minutes", ThreadKind::ChangeRequest, "Make it 30.");
    let run = rig.run(&thread);
    assert_eq!(run.status, RunStatus::Done);
    let token = var(&rig.processes.launches()[0], "MARGIN_RUN").unwrap();

    let payload = format!("s1\n{}", rig.fx.root.join("spec.md").display());
    let hook = |token: Option<&str>| {
        margin(
            &rig.fx.engine,
            &agents,
            &rig.fx.root,
            token,
            &["hook"],
            &payload,
        )
    };
    // No token, a made-up token, and the token of a run that has ended.
    rig.fx.write("spec.md", &SPEC.replace("15", "30"));
    assert_eq!(hook(None), Ok(String::new()));
    assert_eq!(hook(Some("not-a-run")), Ok(String::new()));
    assert_eq!(hook(Some(&token)), Ok(String::new()));
    rig.project.reconcile(&[]).unwrap();

    assert_eq!(
        rig.authors(),
        [(AuthorKind::External, None), (AuthorKind::External, None)]
    );
}

// ── Sessions ────────────────────────────────────────────────────────────────

fn theirs(id: &str, title: &str, last_used_at: i64) -> ExternalSession {
    ExternalSession {
        id: id.into(),
        title: title.into(),
        last_used_at,
        messages: 4,
    }
}

#[test]
fn a_session_can_start_from_a_copy_of_one_of_the_agents_own() {
    let agents = Agents::new(vec![Arc::new(FakeAgent {
        sessions: vec![
            theirs("old", "Rework the auth flow", 100),
            theirs("s1", "Margin thread 1 on spec.md is waiting for you.", 300),
            theirs("new", "Draft the token section", 200),
        ],
        ..FakeAgent::default()
    })]);
    let sessions = Arc::new(Mutex::new(vec!["s3", "s2", "s1"]));
    let rig = rig(&agents, move |launch| {
        // A fork gets an id of its own, as does a fresh session.
        let id = match launch.args.iter().position(|a| a == "--session") {
            Some(at) => launch.args[at + 1].clone(),
            None => sessions.lock().unwrap().pop().unwrap().to_string(),
        };
        Ok(lines(&[&format!("session {id}"), "reply Yes.", "done"]))
    });
    let thread = rig.thread("Tokens", ThreadKind::Question, "Which?");
    let state = || rig.runner.state(&rig.project).unwrap();
    assert!(state().agent.can_fork);
    assert!(!state().session.started);

    assert_eq!(rig.run(&thread).status, RunStatus::Done);

    // Newest first, and never Margin's own session.
    let listed = rig.runner.external_sessions(&rig.project).unwrap();
    assert_eq!(
        listed.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
        ["new", "old"]
    );

    rig.runner.start_from(&rig.project, "new").unwrap();
    assert!(state().session.starts_from_copy);
    assert!(!state().session.started);
    assert_eq!(state().session.conversations, 0);

    assert_eq!(rig.run(&thread).status, RunStatus::Done);
    assert_eq!(rig.run(&thread).status, RunStatus::Done);
    rig.runner.new_session(&rig.project).unwrap();
    assert!(!state().session.started);
    assert_eq!(rig.run(&thread).status, RunStatus::Done);

    let tails: Vec<Vec<String>> = rig
        .processes
        .launches()
        .iter()
        .map(|l| l.args[1..l.args.len() - 2].to_vec())
        .collect();
    assert_eq!(tails[0], [] as [&str; 0]);
    assert_eq!(tails[1], ["--fork", "new"], "a copy; theirs isn't resumed");
    assert_eq!(tails[2], ["--session", "s2"], "then Margin's own copy");
    assert_eq!(tails[3], [] as [&str; 0], "New Session starts fresh");
    assert_eq!(state().session.conversations, 1);
    assert!(!state().session.starts_from_copy);
}

#[test]
fn an_agent_that_cant_fork_offers_no_sessions() {
    let mut plain = FakeAgent {
        sessions: vec![theirs("old", "Rework the auth flow", 100)],
        ..FakeAgent::default()
    };
    plain.capabilities.fork = false;
    let agents = Agents::new(vec![Arc::new(plain)]);
    let rig = rig(&agents, |_| Ok(lines(&["done"])));

    assert!(!rig.runner.state(&rig.project).unwrap().agent.can_fork);
    assert!(rig
        .runner
        .external_sessions(&rig.project)
        .unwrap()
        .is_empty());
    assert!(rig.runner.start_from(&rig.project, "old").is_err());
}

#[test]
fn a_session_opened_in_terminal_is_left_alone_until_it_comes_back() {
    let agents = fake();
    let rig = rig(&agents, |_| {
        Ok(lines(&["session s1", "reply Yes.", "done"]))
    });
    let thread = rig.thread("Tokens", ThreadKind::Question, "Which?");
    let state = || rig.runner.state(&rig.project).unwrap();

    // Nothing to open before the first run.
    assert!(rig.runner.open_in_terminal(&rig.project).is_err());
    assert_eq!(rig.run(&thread).status, RunStatus::Done);

    let handoff = rig.runner.open_in_terminal(&rig.project).unwrap();
    assert_eq!(handoff.cwd, rig.fx.root);
    assert_eq!(handoff.command, ["fake-agent", "--session", "s1"]);
    assert_eq!(
        handoff.release[1..],
        ["session", "release", rig.project.id(), "fake"]
    );
    assert!(state().session.in_terminal);
    assert_eq!(
        rig.runner
            .send(&rig.project, &[thread.id])
            .unwrap_err()
            .to_string(),
        "Fake's session is open in Terminal. Choose Continue Here first."
    );

    // The terminal's script gives it back when the tool exits…
    let release: Vec<&str> = handoff.release[1..].iter().map(String::as_str).collect();
    assert_eq!(rig.margin(&release), Ok(String::new()));
    assert!(!state().session.in_terminal);
    // …or the user says so.
    rig.runner.open_in_terminal(&rig.project).unwrap();
    rig.runner.continue_here(&rig.project).unwrap();
    assert!(!state().session.in_terminal);

    assert_eq!(rig.run(&thread).status, RunStatus::Done);
    assert_eq!(rig.processes.launches().len(), 2);
}

#[test]
fn each_agent_keeps_its_own_session() {
    let agents = Agents::new(vec![
        Arc::new(FakeAgent::default()),
        Arc::new(FakeAgent {
            id: "other",
            name: "Other",
            installed: false,
            ..FakeAgent::default()
        }),
        Arc::new(FakeAgent {
            id: "third",
            name: "Third",
            ..FakeAgent::default()
        }),
    ]);
    let rig = rig(&agents, |launch| {
        let id = match launch.args.iter().position(|a| a == "--session") {
            Some(at) => launch.args[at + 1].clone(),
            None => format!("s{}", launch.args[0].len()),
        };
        Ok(lines(&[&format!("session {id}"), "reply Yes.", "done"]))
    });
    let thread = rig.thread("Tokens", ThreadKind::Question, "Which?");
    let state = || rig.runner.state(&rig.project).unwrap();

    // The first adapter is the default; the picker lists them all.
    assert_eq!(state().agent.id, "fake");
    assert_eq!(state().default_agent, "fake");
    let listed: Vec<(String, bool)> = state()
        .agents
        .into_iter()
        .map(|a| (a.id, a.installed))
        .collect();
    assert_eq!(
        listed,
        [
            ("fake".into(), true),
            ("other".into(), false),
            ("third".into(), true)
        ]
    );
    assert_eq!(rig.run(&thread).status, RunStatus::Done);
    let fakes = rig.processes.launches()[0].clone();

    rig.runner.set_agent(&rig.project, "third").unwrap();
    assert_eq!(state().agent.name, "Third");
    assert!(!state().session.started);
    assert_eq!(rig.run(&thread).status, RunStatus::Done);
    let answer = rig.reload(&thread).comments.pop().unwrap();
    assert_eq!(answer.author_name.as_deref(), Some("Third"));

    // Switching back continues where it left off.
    rig.runner.set_agent(&rig.project, "fake").unwrap();
    assert_eq!(state().session.conversations, 1);
    assert_eq!(rig.run(&thread).status, RunStatus::Done);
    let launches = rig.processes.launches();
    assert!(!launches[1].args.contains(&"--session".to_string()));
    let resumed = &launches[2].args;
    let at = resumed.iter().position(|a| a == "--session").unwrap();
    assert_eq!(resumed[at + 1], format!("s{}", fakes.args[0].len()));

    assert!(rig.runner.set_agent(&rig.project, "nobody").is_err());
    assert!(rig.runner.set_default_agent("nobody").is_err());

    // The default is for projects that haven't chosen.
    rig.runner.set_default_agent("third").unwrap();
    assert_eq!(state().default_agent, "third");
    assert_eq!(state().agent.id, "fake", "this project chose");
    rig.fx.write("../elsewhere/notes.md", "Notes.\n");
    let elsewhere = rig
        .fx
        .engine
        .open_project(&rig.fx.root.join("../elsewhere"))
        .unwrap();
    assert_eq!(rig.runner.state(&elsewhere).unwrap().agent.id, "third");
}

// ── The `margin` command ────────────────────────────────────────────────────

#[test]
fn the_command_lists_shows_and_answers_threads() {
    let agents = fake();
    let rig = rig(&agents, |_| Ok(lines(&["done"])));
    let question = rig.thread("Tokens", ThreadKind::Question, "Access or refresh?");
    let change = rig.thread("15 minutes", ThreadKind::ChangeRequest, "Make it 30.");
    let note = rig.thread("Refresh", ThreadKind::Note, "Check with Sam.");
    let before = tree(&rig.fx.root);

    let all = rig.margin(&["threads"]).unwrap();
    assert_eq!(
        all,
        format!(
            "{}  Question · open · spec.md, line 3, under \"Spec\"\n    > Tokens\n    1 message, last from User\n\
             {}  Change request · open · spec.md, line 3, under \"Spec\"\n    > 15 minutes\n    1 message, last from User\n",
            question.id, change.id
        )
    );

    let shown = rig
        .margin(&["thread", "show", &change.id.to_string()])
        .unwrap();
    assert!(shown.starts_with(&format!("Thread {} · Change request · open\n", change.id)));
    assert!(shown.contains("spec.md, line 3"));
    assert!(shown.contains("> 15 minutes"));
    assert!(shown.contains("Make it 30."));

    // Outside a run anything could be typing: the reply is "Agent", never
    // a named one.
    let id = question.id.to_string();
    assert_eq!(
        rig.margin(&["thread", "reply", &id, "Access", "tokens."]),
        Ok(format!("Replied to thread {id}.\n"))
    );
    let comments = rig.reload(&question).comments;
    assert_eq!(comments[1].author_kind, AuthorKind::Agent);
    assert_eq!(comments[1].author_name, None);
    assert_eq!(comments[1].body, "Access tokens.");

    assert_eq!(
        rig.margin(&["thread", "resolve", &id]),
        Ok(format!("Resolved thread {id}.\n"))
    );
    assert_eq!(rig.reload(&question).status, ThreadStatus::Resolved);
    let open = rig.margin(&["threads", "--open"]).unwrap();
    assert!(!open.contains("> Tokens") && open.contains("> 15 minutes"));
    let other = rig.margin(&["threads", "--file", "other.md"]).unwrap();
    assert_eq!(other, "No threads.\n");

    // A note is the user's own: to the command there is no such thread.
    let hidden = note.id.to_string();
    for args in [
        ["thread", "show", hidden.as_str()].as_slice(),
        ["thread", "reply", hidden.as_str(), "Hello"].as_slice(),
        ["thread", "resolve", hidden.as_str()].as_slice(),
        ["thread", "show", "9999"].as_slice(),
    ] {
        let id = args[2];
        assert_eq!(
            rig.margin(args),
            Err(format!("There is no thread {id} in this project"))
        );
    }
    assert!(!all.contains("Check with Sam."));
    assert_eq!(rig.reload(&note).comments.len(), 1);
    assert_eq!(rig.reload(&note).status, ThreadStatus::Open);

    assert!(rig.margin(&["thread", "reply", &hidden]).is_err());
    assert!(rig.margin(&["threads", "--sideways"]).is_err());
    assert!(rig.margin(&["frobnicate"]).is_err());
    assert_eq!(tree(&rig.fx.root), before, "the command writes no files");
}

#[test]
fn the_command_starts_a_thread_on_lines() {
    let agents = fake();
    let rig = rig(&agents, |_| Ok(lines(&["done"])));

    let out = rig
        .margin(&[
            "thread",
            "new",
            "spec.md",
            "--lines",
            "3-5",
            "--kind",
            "question",
            "Is",
            "refresh",
            "automatic?",
        ])
        .unwrap();
    assert_eq!(out, "Started thread 1.\n");
    let thread = rig.project.thread(1).unwrap();
    assert_eq!(thread.kind, ThreadKind::Question);
    assert_eq!(
        thread.quote,
        "Tokens expire after 15 minutes.\n\nRefresh is manual."
    );
    assert_eq!(thread.comments[0].author_kind, AuthorKind::Agent);
    assert_eq!(thread.comments[0].body, "Is refresh automatic?");
    // It is where the editor will look for it.
    let shown = rig.margin(&["thread", "show", "1"]).unwrap();
    assert!(shown.contains("spec.md, lines 3-5"), "{shown}");

    let refused = |args: &[&str]| rig.margin(args).unwrap_err();
    assert!(
        refused(&["thread", "new", "spec.md", "--lines", "9", "--kind", "change", "Hm"])
            .contains("has no lines 9-9")
    );
    assert!(
        refused(&["thread", "new", "spec.md", "--lines", "2", "--kind", "change", "Hm"])
            .contains("empty")
    );
    assert!(refused(&["thread", "new", "spec.md", "--kind", "change", "Hm"]).contains("--lines"));
    assert!(refused(&["thread", "new", "spec.md", "--lines", "1", "Hm"]).contains("--kind"));
    assert!(
        refused(&["thread", "new", "spec.md", "--lines", "1", "--kind", "note", "Hm"])
            .contains("--kind is question or change")
    );
    assert!(refused(&[
        "thread",
        "new",
        "missing.md",
        "--lines",
        "1",
        "--kind",
        "change",
        "Hm"
    ])
    .contains("isn't a markdown file Margin is tracking"));
}

#[test]
fn the_command_needs_a_project_margin_knows() {
    let agents = fake();
    let rig = rig(&agents, |_| Ok(lines(&["done"])));
    rig.fx.write("docs/deep/guide.md", "A guide.\n");
    rig.project.reconcile(&[]).unwrap();

    // From a subfolder, paths are relative to where the command is run.
    let deep = rig.fx.root.join("docs/deep");
    let run = |cwd: &Path, args: &[&str]| margin(&rig.fx.engine, &agents, cwd, None, args, "");
    assert_eq!(
        run(&deep, &["threads", "--file", "guide.md"]),
        Ok("No threads.\n".into())
    );
    assert_eq!(
        run(
            &deep,
            &[
                "thread",
                "new",
                "../../spec.md",
                "--lines",
                "1",
                "--kind",
                "change",
                "Rename it"
            ]
        ),
        Ok("Started thread 1.\n".into())
    );

    let outside = rig.fx.root.parent().unwrap();
    let refused = run(outside, &["threads"]).unwrap_err();
    assert!(
        refused.contains("isn't in a project Margin has open"),
        "{refused}"
    );
}

#[test]
fn a_token_names_the_agent_only_while_its_run_is_going() {
    let agents = fake();
    let inside_agents = agents.clone();
    let rig = rig(&agents, move |launch| {
        let agent = Inside::new(launch, &inside_agents);
        Ok(vec![
            Step::line("session s1"),
            Step::act(move || {
                // The run's project is known from the token, wherever the
                // command happens to be run.
                let token = agent.var("MARGIN_RUN");
                let elsewhere = std::env::temp_dir();
                let out = margin(
                    &agent.engine(),
                    &agent.agents,
                    &elsewhere,
                    Some(&token),
                    &["thread", "reply", "1", "During."],
                    "",
                );
                assert_eq!(out, Ok("Replied to thread 1.\n".into()));
            }),
            Step::line("done"),
        ])
    });
    let thread = rig.thread("Tokens", ThreadKind::Question, "Which?");
    assert_eq!(rig.run(&thread).status, RunStatus::Done);
    let token = var(&rig.processes.launches()[0], "MARGIN_RUN").unwrap();

    let after = margin(
        &rig.fx.engine,
        &agents,
        &rig.fx.root,
        Some(&token),
        &["thread", "reply", "1", "Afterwards."],
        "",
    );
    assert_eq!(after, Ok("Replied to thread 1.\n".into()));

    let comments = rig.reload(&thread).comments;
    let who: Vec<(AuthorKind, Option<&str>)> = comments
        .iter()
        .map(|c| (c.author_kind, c.author_name.as_deref()))
        .collect();
    assert_eq!(
        who,
        [
            (AuthorKind::User, None),
            (AuthorKind::Ai, Some("Fake")),
            (AuthorKind::Agent, None)
        ]
    );
}

#[test]
fn the_app_can_tell_when_the_command_wrote_something() {
    let agents = fake();
    let rig = rig(&agents, |_| Ok(lines(&["done"])));
    let thread = rig.thread("Tokens", ThreadKind::Question, "Which?");
    let before = rig.fx.engine.data_version().unwrap();

    // The app's own writes don't count…
    rig.project.reply(thread.id, "Anyone?").unwrap();
    assert_eq!(rig.fx.engine.data_version().unwrap(), before);

    // …another process's do.
    let other = Engine::attach(rig.fx.engine.data_dir()).unwrap();
    margin(
        &other,
        &agents,
        &rig.fx.root,
        None,
        &["thread", "reply", "1", "Here."],
        "",
    )
    .unwrap();
    assert_ne!(rig.fx.engine.data_version().unwrap(), before);
    assert_eq!(rig.reload(&thread).comments.len(), 3);
}
