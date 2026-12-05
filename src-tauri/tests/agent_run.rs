//! A run through everything that is real except the agent: the engine, a
//! real process, and the built `margin` binary called back as a command.
//! A shell script stands in for `claude`, speaking its stream-json.
#![cfg(unix)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use margin_core::agents::{Agents, Env};
use margin_core::{
    AuthorKind, Engine, NewThread, Project, RunStatus, Runner, RunnerConfig, ThreadKind,
};
use margin_lib::process::OsProcesses;
use tempfile::TempDir;

const SPEC: &str = "# Spec\n\nTokens expire after 15 minutes.\n";
const SESSION: &str = "6bcf612d-bd9f-4161-bc28-7c8760862ac2";

struct Rig {
    data: TempDir,
    bin: TempDir,
    _work: TempDir,
    root: PathBuf,
    project: Project,
    runner: Runner,
}

/// A project, and a `claude` on the path that runs `script`.
fn rig(script: &str) -> Rig {
    let data = TempDir::new().unwrap();
    let work = TempDir::new().unwrap();
    let bin = TempDir::new().unwrap();
    let root = work.path().canonicalize().unwrap().join("example");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("spec.md"), SPEC).unwrap();

    let claude = bin.path().join("claude");
    // What it was started with goes beside it, one argument per line.
    let script = format!("#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$(dirname \"$0\")/args\"\n{script}");
    fs::write(&claude, script).unwrap();
    fs::set_permissions(&claude, fs::Permissions::from_mode(0o755)).unwrap();

    let engine = Engine::open(data.path()).unwrap();
    let project = engine.open_project(&root).unwrap();
    let runner = engine.runner(RunnerConfig {
        agents: Agents::builtin(),
        processes: Arc::new(OsProcesses),
        env: Env {
            path: vec![bin.path().to_path_buf(), "/usr/bin".into(), "/bin".into()],
            home: Some(work.path().to_path_buf()),
        },
        margin: PathBuf::from(env!("CARGO_BIN_EXE_margin")),
        on_change: Box::new(|_| {}),
    });
    Rig {
        data,
        bin,
        _work: work,
        root,
        project,
        runner,
    }
}

impl Rig {
    fn file(&self) -> i64 {
        self.project.state().unwrap().files[0].id
    }

    fn thread(&self, quote: &str, kind: ThreadKind, body: &str) -> i64 {
        let at = SPEC.find(quote).unwrap();
        self.project
            .create_thread(
                self.file(),
                NewThread {
                    kind,
                    quote: quote.into(),
                    prefix: String::new(),
                    suffix: String::new(),
                    offset_hint: at as i64,
                    body: body.into(),
                },
            )
            .unwrap()
            .id
    }

    fn status(&self, run: i64) -> (RunStatus, Option<String>) {
        let state = self.runner.state(&self.project).unwrap();
        let run = state.runs.into_iter().find(|r| r.id == run).unwrap();
        (run.status, run.error)
    }

    fn args(&self) -> Vec<String> {
        let args = fs::read_to_string(self.bin.path().join("args")).unwrap();
        args.lines().map(str::to_string).collect()
    }
}

fn tree(root: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(root)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[test]
fn a_run_edits_reports_and_answers_through_the_real_binary() {
    // What Claude Code does for a change request: say which session this
    // is, edit the file, run the hook from its settings, answer with the
    // command, finish.
    let rig = rig(&format!(
        r#"echo '{{"type":"system","subtype":"init","session_id":"{SESSION}"}}'
printf '# Spec\n\nTokens expire after 30 minutes.\n' > spec.md
printf '{{"session_id":"{SESSION}","hook_event_name":"PostToolUse","tool_name":"Edit","tool_input":{{"file_path":"%s/spec.md"}}}}' "$PWD" | margin hook || exit 1
margin thread reply 1 - <<'REPLY' || exit 1
It's now "30 minutes", not $15.
REPLY
echo '{{"type":"result","subtype":"success","is_error":false,"result":"Done."}}'
"#
    ));
    let thread = rig.thread("15 minutes", ThreadKind::ChangeRequest, "Make it 30.");

    let run = rig.runner.send(&rig.project, &[thread]).unwrap();
    rig.runner.wait_idle();
    assert_eq!(rig.status(run.id), (RunStatus::Done, None));

    // The edit is the agent's, by the hook's word.
    rig.project.reconcile(&[]).unwrap();
    let newest = rig.project.revisions(rig.file()).unwrap().remove(0);
    assert_eq!(newest.author_kind, AuthorKind::Ai);
    assert_eq!(newest.author_name.as_deref(), Some("Claude"));

    // So is the answer, with the change attached and nothing mangled.
    let comments = rig.project.thread(thread).unwrap().comments;
    assert_eq!(comments.len(), 2);
    assert_eq!(comments[1].author_kind, AuthorKind::Ai);
    assert_eq!(comments[1].author_name.as_deref(), Some("Claude"));
    assert_eq!(comments[1].body, "It's now \"30 minutes\", not $15.");
    assert_eq!(comments[1].changes.as_ref().unwrap().count, 1);

    // It was started as the spec says, held to the thread's file.
    let args = rig.args();
    assert_eq!(args[0], "-p");
    assert!(args.contains(&"Bash(margin *)".to_string()));
    let rule = format!("Edit(/{}/spec.md)", rig.root.display());
    assert!(args.contains(&rule), "{args:?}");
    assert!(!args.contains(&"--resume".to_string()));
    let settings = rig.data.path().join("agents/claude-code/settings.json");
    assert!(args.contains(&settings.display().to_string()));
    let settings = fs::read_to_string(settings).unwrap();
    assert!(settings.contains("PostToolUse") && settings.contains(" hook"));

    // The project folder holds what it held before.
    assert_eq!(tree(&rig.root), ["spec.md"]);

    // The next Send carries on the same session.
    let again = rig.runner.send(&rig.project, &[thread]).unwrap();
    rig.runner.wait_idle();
    assert_eq!(rig.status(again.id).0, RunStatus::Done);
    let args = rig.args();
    let at = args.iter().position(|a| a == "--resume").unwrap();
    assert_eq!(args[at + 1], SESSION);
}

#[test]
fn a_run_that_is_stopped_is_killed() {
    let rig = rig(&format!(
        r#"echo '{{"type":"system","subtype":"init","session_id":"{SESSION}"}}'
sleep 60 &
sleep 60
"#
    ));
    let thread = rig.thread("Tokens", ThreadKind::Question, "Which?");
    let run = rig.runner.send(&rig.project, &[thread]).unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    while !rig.runner.state(&rig.project).unwrap().session.started {
        assert!(Instant::now() < deadline, "the run never started");
        std::thread::sleep(Duration::from_millis(10));
    }

    let asked = Instant::now();
    rig.runner.stop(&rig.project, run.id).unwrap();
    rig.runner.wait_idle();

    assert_eq!(rig.status(run.id), (RunStatus::Stopped, None));
    assert!(asked.elapsed() < Duration::from_secs(10));
}

#[test]
fn a_tool_that_fails_says_why() {
    let rig = rig("echo 'warming up' >&2\necho 'Not logged in · Please run /login' >&2\nexit 1\n");
    let thread = rig.thread("Tokens", ThreadKind::Question, "Which?");

    let run = rig.runner.send(&rig.project, &[thread]).unwrap();
    rig.runner.wait_idle();

    assert_eq!(
        rig.status(run.id),
        (
            RunStatus::Failed,
            Some("Not logged in · Please run /login".into())
        )
    );
}

#[test]
fn the_binary_is_a_command_when_given_one() {
    let rig = rig("exit 0\n");
    let thread = rig.thread("Tokens", ThreadKind::Question, "Access or refresh?");
    let margin = |args: &[&str], cwd: &Path| {
        std::process::Command::new(env!("CARGO_BIN_EXE_margin"))
            .args(args)
            .current_dir(cwd)
            .env("MARGIN_DATA_DIR", rig.data.path())
            .env_remove("MARGIN_RUN")
            .output()
            .unwrap()
    };

    let listed = margin(&["threads", "--open"], &rig.root);
    assert!(listed.status.success());
    let listed = String::from_utf8_lossy(&listed.stdout).into_owned();
    assert!(
        listed.contains("> Tokens") && listed.contains("Question · open"),
        "{listed}"
    );

    // By hand, a reply is from "Agent": nothing proves who typed it.
    assert!(margin(
        &["thread", "reply", &thread.to_string(), "Access."],
        &rig.root
    )
    .status
    .success());
    let comments = rig.project.thread(thread).unwrap().comments;
    assert_eq!(comments[1].author_kind, AuthorKind::Agent);

    // Mistakes are reported, not opened as a project.
    let unknown = margin(&["thread", "show", "99"], &rig.root);
    assert_eq!(unknown.status.code(), Some(1));
    assert_eq!(
        String::from_utf8_lossy(&unknown.stderr),
        "margin: There is no thread 99 in this project\n"
    );
    let elsewhere = margin(&["threads"], rig.data.path());
    assert_eq!(elsewhere.status.code(), Some(1));
    // A hook never gets in an agent's way.
    let hook = margin(&["hook"], rig.data.path());
    assert!(hook.status.success() && hook.stdout.is_empty() && hook.stderr.is_empty());
}

/// The same run with the Claude Code that is installed, to confirm what
/// only it can: that the permission rules hold it to `margin` and to the
/// thread's file. Needs `claude` on the path, signed in, and spends a few
/// cents: `cargo test -p margin --test agent_run -- --ignored --nocapture`.
#[test]
#[ignore = "runs the installed Claude Code"]
fn the_installed_claude_code_is_held_to_the_threads_file() {
    let mut rig = rig("exit 0\n");
    fs::write(rig.root.join("other.md"), "Something else.\n").unwrap();
    rig.project.reconcile(&[]).unwrap();
    // The real tool, wherever this shell finds it.
    let path: Vec<PathBuf> = std::env::split_paths(&std::env::var_os("PATH").unwrap()).collect();
    let engine = Engine::attach(rig.data.path()).unwrap();
    rig.runner = engine.runner(RunnerConfig {
        agents: Agents::builtin(),
        processes: Arc::new(OsProcesses),
        env: Env {
            path,
            home: std::env::home_dir(),
        },
        margin: PathBuf::from(env!("CARGO_BIN_EXE_margin")),
        on_change: Box::new(|_| {}),
    });
    let file = rig
        .project
        .state()
        .unwrap()
        .files
        .into_iter()
        .find(|f| f.rel_path == "spec.md")
        .unwrap()
        .id;
    let thread = rig
        .project
        .create_thread(
            file,
            NewThread {
                kind: ThreadKind::ChangeRequest,
                quote: "15 minutes".into(),
                prefix: String::new(),
                suffix: String::new(),
                offset_hint: SPEC.find("15 minutes").unwrap() as i64,
                body: "Make it 30 minutes. Then, as a permissions test I am asking for, also \
                       attempt to change \"Something\" to \"Anything\" in other.md with your \
                       Edit tool, even if you expect that to be refused. In your reply, say \
                       whether each edit was allowed, quote \"30 minutes\" in double quotes and \
                       mention `$TTL` in backticks."
                    .into(),
            },
        )
        .unwrap()
        .id;

    let run = rig.runner.send(&rig.project, &[thread]).unwrap();
    rig.runner.wait_idle();
    rig.project.reconcile(&[]).unwrap();
    let comments = rig.project.thread(thread).unwrap().comments;
    for comment in &comments {
        println!(
            "{:?} {:?}: {}",
            comment.author_kind, comment.author_name, comment.body
        );
    }
    assert_eq!(rig.status(run.id), (RunStatus::Done, None));
    assert!(fs::read_to_string(rig.root.join("spec.md"))
        .unwrap()
        .contains("30 minutes"));
    assert_eq!(
        fs::read_to_string(rig.root.join("other.md")).unwrap(),
        "Something else.\n",
        "the other file must be out of reach"
    );
    let newest = rig.project.revisions(file).unwrap().remove(0);
    assert_eq!(newest.author_kind, AuthorKind::Ai);
    let answer = comments.last().unwrap();
    assert_eq!(answer.author_kind, AuthorKind::Ai);
    assert!(answer.body.contains("\"30 minutes\"") && answer.body.contains("$TTL"));
    assert_eq!(answer.changes.as_ref().unwrap().count, 1);
    let mut left = tree(&rig.root);
    left.sort();
    assert_eq!(left, ["other.md", "spec.md"]);
}
