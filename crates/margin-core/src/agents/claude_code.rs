//! Claude Code, driven through `claude -p`.
//!
//! Checked against Claude Code 2.1.337: the command line below, the
//! `stream-json` output, the `PostToolUse` payload and the session folder.
//! That a session from another folder can be copied into this one
//! (`--resume <id> --fork-session`) was checked against 2.1.341.
//! The session files' format is internal to Claude Code, so reading them
//! fails soft: a file that doesn't parse is a session that isn't listed.

use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Deserialize;
use serde_json::{json, Value};

use super::{
    file_name, one_line, AgentAdapter, Availability, Capabilities, CommandSpec, EditReport, Env,
    Instructions, RunEvent, RunRequest,
};
use crate::error::Result;
use crate::model::{ExternalSession, SessionScope};

/// Sessions offered by "Start from an existing session", for the project's
/// folder and again for all the others.
const MAX_SESSIONS: usize = 30;
/// How far into a session file to look for the folder it began in. It is on
/// the first prompt, a couple of dozen lines in at most.
const FOLDER_WITHIN_LINES: usize = 200;
/// Tools whose use means a file was written.
const EDIT_TOOLS: &[&str] = &["Edit", "MultiEdit", "Write"];

pub struct ClaudeCode;

impl AgentAdapter for ClaudeCode {
    fn id(&self) -> &'static str {
        "claude-code"
    }

    fn display_name(&self) -> &'static str {
        "Claude"
    }

    fn install_hint(&self) -> &'static str {
        "Install Claude Code from claude.com/claude-code, then run claude in a terminal once to sign in."
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities {
            resume: true,
            fork: true,
            edit_hook: true,
            restrict_edits: true,
            instructions: Instructions::Flag,
        }
    }

    /// Installed means `claude` is on the path. Whether it is signed in
    /// can't be told without running it (the login lives in the keychain),
    /// so a run that isn't fails with Claude Code's own message instead.
    fn detect(&self, env: &Env) -> Availability {
        match env.find("claude") {
            Some(program) => Availability::Ready { program },
            None => Availability::NotInstalled,
        }
    }

    fn list_sessions(
        &self,
        env: &Env,
        project: &Path,
        scope: SessionScope,
    ) -> Result<Vec<ExternalSession>> {
        let Some(home) = &env.home else {
            return Ok(Vec::new());
        };
        let own = encode_folder(project);
        let under = format!("{own}-");
        let wanted = scope == SessionScope::Project;
        let mut files: Vec<(i64, PathBuf)> = Vec::new();
        let kept = fs::read_dir(home.join(".claude").join("projects"));
        for dir in kept.into_iter().flatten().filter_map(|entry| entry.ok()) {
            let name = dir.file_name();
            let name = name.to_string_lossy();
            // A folder under the project's is kept under a name that begins
            // with the project's. So is one beside it whose name only starts
            // the same (`my-app-old`), and both can share a name (`my-app/old`),
            // so each of those sessions has to say for itself.
            let within = if name == own {
                Some(true)
            } else if name.starts_with(&under) {
                None
            } else {
                Some(false)
            };
            if within.is_some_and(|within| within != wanted) {
                continue;
            }
            files.extend(session_files(&dir.path()).into_iter().filter(|(_, path)| {
                let within = within
                    .unwrap_or_else(|| began_in(path).is_some_and(|at| at.starts_with(project)));
                within == wanted
            }));
        }
        files.sort_by(|a, b| b.cmp(a));
        Ok(files
            .into_iter()
            .take(MAX_SESSIONS)
            .filter_map(|(at, path)| read_session(&path, at))
            .map(|session| ExternalSession {
                // One from the project's own folder needn't say where it is from.
                folder: session
                    .folder
                    .filter(|folder| Path::new(folder) != project)
                    .map(|folder| crate::fsutil::display_path_in(Path::new(&folder), Some(home))),
                ..session
            })
            .collect())
    }

    fn command(&self, run: &RunRequest<'_>) -> CommandSpec {
        let settings = run.data_dir.join("settings.json");
        let mut args = vec!["-p".to_string(), run.message.to_string()];
        if let Some(theirs) = run.fork_from {
            args.extend(["--resume".into(), theirs.into(), "--fork-session".into()]);
        } else if let Some(session) = run.session {
            args.extend(["--resume".into(), session.into()]);
        }
        args.extend([
            "--append-system-prompt".into(),
            run.instructions.into(),
            "--settings".into(),
            settings.display().to_string(),
            // Whatever the user's own settings make the default (accepting
            // every edit, say), this run asks for only what is listed.
            "--permission-mode".into(),
            "default".into(),
            "--allowedTools".into(),
            "Read".into(),
            "Grep".into(),
            "Glob".into(),
            "Bash(margin *)".into(),
            edit_rule(run.project, run.file),
            "--output-format".into(),
            "stream-json".into(),
            "--verbose".into(),
        ]);
        CommandSpec {
            program: run.program.to_path_buf(),
            args,
            env: Vec::new(),
            files: vec![(settings, hook_settings(run.margin))],
        }
    }

    fn parse_output(&self, line: &str) -> Vec<RunEvent> {
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            return Vec::new();
        };
        let text = |key: &str| value.get(key).and_then(Value::as_str);
        match text("type") {
            Some("system") if text("subtype") == Some("init") => text("session_id")
                .map(|id| vec![RunEvent::SessionStarted(id.to_string())])
                .unwrap_or_default(),
            // A subagent's messages carry its parent; only the agent's own
            // count as what it is doing or saying.
            Some("assistant") if value.get("parent_tool_use_id").is_none_or(Value::is_null) => {
                let blocks = value
                    .pointer("/message/content")
                    .and_then(Value::as_array)
                    .map(Vec::as_slice)
                    .unwrap_or_default();
                blocks.iter().filter_map(block_event).collect()
            }
            Some("result") => {
                if value.get("is_error").and_then(Value::as_bool) == Some(true) {
                    vec![RunEvent::Failed(failure(&value))]
                } else {
                    vec![RunEvent::Finished]
                }
            }
            _ => Vec::new(),
        }
    }

    fn parse_hook(&self, payload: &[u8]) -> Option<EditReport> {
        let value: Value = serde_json::from_slice(payload).ok()?;
        let text = |pointer: &str| value.pointer(pointer).and_then(Value::as_str);
        if text("/hook_event_name") != Some("PostToolUse")
            || !EDIT_TOOLS.contains(&text("/tool_name")?)
        {
            return None;
        }
        let path = text("/tool_input/file_path").or(text("/tool_response/filePath"))?;
        Some(EditReport {
            path: PathBuf::from(path),
            session: text("/session_id").map(str::to_string),
        })
    }
}

/// The permission rule that lets it edit one file and no other. `//` begins
/// an absolute path in Claude Code's rules; a bare relative path would also
/// match a file of the same name in any subfolder.
fn edit_rule(project: &Path, file: &str) -> String {
    let abs = project.join(file);
    let abs = crate::fsutil::to_slash(&abs);
    format!("Edit(//{})", abs.trim_start_matches('/'))
}

/// Settings passed with `--settings`: one hook that tells Margin about every
/// file the agent writes.
fn hook_settings(margin: &Path) -> String {
    let command = format!("{} hook", shell_quote(&margin.display().to_string()));
    let settings = json!({
        "hooks": {
            "PostToolUse": [{
                "matcher": EDIT_TOOLS.join("|"),
                "hooks": [{ "type": "command", "command": command }],
            }],
        },
    });
    format!("{settings:#}\n")
}

fn shell_quote(text: &str) -> String {
    if cfg!(windows) {
        format!("\"{text}\"")
    } else {
        format!("'{}'", text.replace('\'', r"'\''"))
    }
}

/// What one block of an assistant message means.
fn block_event(block: &Value) -> Option<RunEvent> {
    let text = |pointer: &str| block.pointer(pointer).and_then(Value::as_str);
    match text("/type")? {
        "text" => {
            let said = text("/text")?.trim();
            (!said.is_empty()).then(|| RunEvent::Reply(said.to_string()))
        }
        "thinking" => Some(RunEvent::Progress("Thinking".into())),
        "tool_use" => {
            let file = || text("/input/file_path").map(file_name);
            let doing = match text("/name")? {
                "Read" => file().map_or("Reading".into(), |f| format!("Reading {f}")),
                "Edit" | "MultiEdit" | "Write" => {
                    file().map_or("Editing".into(), |f| format!("Editing {f}"))
                }
                "Grep" | "Glob" => "Searching".into(),
                "Bash" => {
                    let command = text("/input/command").unwrap_or_default().trim_start();
                    if command.starts_with("margin thread reply") {
                        "Replying".into()
                    } else if command.starts_with("margin thread")
                        || command.starts_with("margin threads")
                    {
                        "Reading the thread".into()
                    } else {
                        "Running a command".into()
                    }
                }
                _ => "Working".into(),
            };
            Some(RunEvent::Progress(doing))
        }
        _ => None,
    }
}

/// Why a run failed, in one line a person can act on.
fn failure(result: &Value) -> String {
    if result.get("startup_failure_reason").and_then(Value::as_str)
        == Some("resume_target_not_found")
    {
        return "Claude can't find Margin's session any more. Choose New Session, then send again."
            .into();
    }
    let said = result
        .pointer("/errors/0")
        .and_then(Value::as_str)
        .or(result.get("result").and_then(Value::as_str))
        .map(one_line)
        .filter(|line| !line.is_empty());
    said.unwrap_or_else(|| {
        match result.get("subtype").and_then(Value::as_str) {
            Some("error_max_turns") => "Claude stopped after too many steps.",
            _ => "Claude stopped with an error.",
        }
        .into()
    })
}

/// The name of the folder Claude Code keeps a project's sessions in: the
/// path with everything but letters and digits turned into `-`.
fn encode_folder(project: &Path) -> String {
    project
        .display()
        .to_string()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

/// The session files in one of Claude Code's folders, each with when it was
/// last written. Nothing, for a folder that can't be read.
fn session_files(dir: &Path) -> Vec<(i64, PathBuf)> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .filter_map(|entry| {
            let path = entry.ok()?.path();
            if path.extension()? != "jsonl" {
                return None;
            }
            let modified = fs::metadata(&path).ok()?.modified().ok()?;
            let at = modified.duration_since(UNIX_EPOCH).ok()?.as_millis() as i64;
            Some((at, path))
        })
        .collect()
}

/// The lines of a session file that matter here.
#[derive(Deserialize)]
struct SessionLine {
    #[serde(rename = "type")]
    kind: String,
    #[serde(default, rename = "isSidechain")]
    sidechain: bool,
    #[serde(default, rename = "isMeta")]
    meta: bool,
    message: Option<SessionMessage>,
}

#[derive(Deserialize)]
struct SessionMessage {
    content: Value,
}

/// The folder Claude Code was working in, on the lines that say.
#[derive(Deserialize)]
struct Located {
    cwd: Option<String>,
}

fn folder_on(line: &str) -> Option<String> {
    if !line.contains("\"cwd\"") {
        return None;
    }
    serde_json::from_str::<Located>(line).ok()?.cwd
}

/// The folder a session began in, from the top of its file. The name of the
/// folder the file is kept in can't be turned back into a path.
fn began_in(path: &Path) -> Option<PathBuf> {
    BufReader::new(fs::File::open(path).ok()?)
        .lines()
        .take(FOLDER_WITHIN_LINES)
        .map_while(|line| line.ok())
        .find_map(|line| folder_on(&line))
        .map(PathBuf::from)
}

/// One session, with the folder it began in as the file has it.
fn read_session(path: &Path, last_used_at: i64) -> Option<ExternalSession> {
    let id = path.file_stem()?.to_str()?.to_string();
    let mut title = None;
    let mut folder = None;
    let mut messages = 0;
    for line in BufReader::new(fs::File::open(path).ok()?).lines() {
        let Ok(line) = line else { break };
        if folder.is_none() {
            folder = folder_on(&line);
        }
        // Most lines are bookkeeping; don't parse what can't be a message.
        if !line.contains("\"message\"") {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<SessionLine>(&line) else {
            continue;
        };
        if entry.sidechain || entry.meta {
            continue;
        }
        let Some(said) = entry.message.and_then(|m| spoken(&m.content)) else {
            continue;
        };
        match entry.kind.as_str() {
            "user" => {
                // Slash commands and their output are recorded as prompts.
                if said.starts_with('<') {
                    continue;
                }
                messages += 1;
                title.get_or_insert_with(|| one_line(&said));
            }
            "assistant" => messages += 1,
            _ => {}
        }
    }
    Some(ExternalSession {
        id,
        title: title.filter(|t: &String| !t.is_empty())?,
        last_used_at,
        messages,
        folder,
    })
}

/// The text of a message, if it has any: tool calls and results don't count
/// as something said.
fn spoken(content: &Value) -> Option<String> {
    match content {
        Value::String(text) => Some(text.clone()),
        Value::Array(blocks) => blocks.iter().find_map(|block| {
            (block.get("type")?.as_str()? == "text")
                .then(|| block.get("text")?.as_str().map(str::to_string))
                .flatten()
        }),
        _ => None,
    }
    .filter(|text| !text.trim().is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    const STREAM: &str = include_str!("../../tests/fixtures/claude-code/stream.jsonl");
    const HOOK: &str = include_str!("../../tests/fixtures/claude-code/hook-post-tool-use.json");

    fn events(lines: &str) -> Vec<RunEvent> {
        lines
            .lines()
            .flat_map(|line| ClaudeCode.parse_output(line))
            .collect()
    }

    #[test]
    fn a_recorded_run_becomes_events() {
        use RunEvent::*;
        assert_eq!(
            events(STREAM),
            [
                SessionStarted("6bcf612d-bd9f-4161-bc28-7c8760862ac2".into()),
                Progress("Reading the thread".into()),
                Progress("Thinking".into()),
                Progress("Editing spec.md".into()),
                Progress("Editing other.md".into()),
                Progress("Thinking".into()),
                Progress("Replying".into()),
                Reply(
                    "Thread 7 is handled. I changed \"15 minutes\" to \"30 minutes\" in \
                     `docs/spec.md` and replied on the thread."
                        .into()
                ),
                Finished,
            ]
        );
    }

    #[test]
    fn failures_are_one_line() {
        let missing = r#"{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["No conversation found with session ID: 1111"],"startup_failure_reason":"resume_target_not_found"}"#;
        assert_eq!(
            events(missing),
            [RunEvent::Failed(
                "Claude can't find Margin's session any more. Choose New Session, then send again."
                    .into()
            )]
        );
        let signed_out = r#"{"type":"result","subtype":"success","is_error":true,"result":"Invalid API key · Please run /login\nmore"}"#;
        assert_eq!(
            events(signed_out),
            [RunEvent::Failed(
                "Invalid API key · Please run /login".into()
            )]
        );
        let bare = r#"{"type":"result","subtype":"error_max_turns","is_error":true}"#;
        assert_eq!(
            events(bare),
            [RunEvent::Failed(
                "Claude stopped after too many steps.".into()
            )]
        );
    }

    #[test]
    fn what_it_cannot_map_is_dropped() {
        assert_eq!(events("not json\n{}\n{\"type\":\"rate_limit_event\"}"), []);
        // A subagent's work isn't the agent speaking.
        let sub = r#"{"type":"assistant","parent_tool_use_id":"toolu_1","message":{"content":[{"type":"text","text":"hi"}]}}"#;
        assert_eq!(events(sub), []);
    }

    #[test]
    fn the_hook_payload_names_the_file_written() {
        assert_eq!(
            ClaudeCode.parse_hook(HOOK.as_bytes()),
            Some(EditReport {
                path: "/Users/you/code/example/docs/spec.md".into(),
                session: Some("6bcf612d-bd9f-4161-bc28-7c8760862ac2".into()),
            })
        );
        let read = HOOK.replace("\"tool_name\": \"Edit\"", "\"tool_name\": \"Read\"");
        assert_eq!(ClaudeCode.parse_hook(read.as_bytes()), None);
        assert_eq!(ClaudeCode.parse_hook(b"not json"), None);
    }

    fn request<'a>(session: Option<&'a str>, fork_from: Option<&'a str>) -> RunRequest<'a> {
        RunRequest {
            project: Path::new("/Users/you/code/example"),
            program: Path::new("/usr/local/bin/claude"),
            session,
            fork_from,
            message: "Thread 7",
            instructions: "Be brief.",
            file: "docs/spec.md",
            token: "tok",
            margin: Path::new("/Applications/Margin.app/Contents/MacOS/it's margin"),
            data_dir: Path::new("/data/agents/claude-code"),
        }
    }

    #[test]
    fn the_command_line_is_the_specs() {
        let spec = ClaudeCode.command(&request(None, None));
        assert_eq!(spec.program, Path::new("/usr/local/bin/claude"));
        assert_eq!(
            spec.args,
            [
                "-p",
                "Thread 7",
                "--append-system-prompt",
                "Be brief.",
                "--settings",
                "/data/agents/claude-code/settings.json",
                "--permission-mode",
                "default",
                "--allowedTools",
                "Read",
                "Grep",
                "Glob",
                "Bash(margin *)",
                "Edit(//Users/you/code/example/docs/spec.md)",
                "--output-format",
                "stream-json",
                "--verbose",
            ]
        );

        // The only file it asks for is in Margin's app data, and holds the hook.
        let [(path, settings)] = &spec.files[..] else {
            panic!("one settings file");
        };
        assert_eq!(path, Path::new("/data/agents/claude-code/settings.json"));
        let settings: Value = serde_json::from_str(settings).unwrap();
        assert_eq!(
            settings.pointer("/hooks/PostToolUse/0/matcher"),
            Some(&json!("Edit|MultiEdit|Write"))
        );
        if cfg!(unix) {
            assert_eq!(
                settings.pointer("/hooks/PostToolUse/0/hooks/0/command"),
                Some(&json!(
                    r"'/Applications/Margin.app/Contents/MacOS/it'\''s margin' hook"
                ))
            );
        }
    }

    #[test]
    fn later_runs_resume_and_a_copy_forks() {
        let resumed = ClaudeCode.command(&request(Some("mine"), None)).args;
        assert_eq!(resumed[2..4], ["--resume", "mine"]);
        assert!(!resumed.contains(&"--fork-session".to_string()));

        // Starting from one of the user's sessions never resumes it in place.
        let forked = ClaudeCode
            .command(&request(Some("mine"), Some("theirs")))
            .args;
        assert_eq!(forked[2..5], ["--resume", "theirs", "--fork-session"]);
    }

    #[test]
    fn sessions_are_listed_from_the_projects_folder() {
        let home = tempfile::tempdir().unwrap();
        let project = Path::new("/Users/you/code/my.app");
        let dir = home.path().join(".claude/projects/-Users-you-code-my-app");
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("aaaa.jsonl"),
            concat!(
                r#"{"type":"session-owner","sessionId":"aaaa"}"#,
                "\n",
                r#"{"type":"user","isMeta":true,"message":{"role":"user","content":"Caveat: ignore"}}"#,
                "\n",
                r#"{"type":"user","message":{"role":"user","content":"<command-name>/clear</command-name>"}}"#,
                "\n",
                r#"{"type":"user","isSidechain":false,"message":{"role":"user","content":"Draft the auth spec\nwith rotation"}}"#,
                "\n",
                r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{}}]}}"#,
                "\n",
                r#"{"type":"user","message":{"content":[{"type":"tool_result","content":"…"}]}}"#,
                "\n",
                r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Here it is."}]}}"#,
                "\n",
                r#"{"type":"assistant","isSidechain":true,"message":{"content":[{"type":"text","text":"sub"}]}}"#,
                "\n",
                "not json at all\n",
            ),
        )
        .unwrap();
        // No prompt in it: nothing to call it, so it isn't offered.
        fs::write(dir.join("bbbb.jsonl"), "{\"type\":\"summary\"}\n").unwrap();
        fs::write(dir.join("notes.txt"), "x").unwrap();

        let env = Env {
            path: Vec::new(),
            home: Some(home.path().to_path_buf()),
        };
        let sessions = ClaudeCode
            .list_sessions(&env, project, SessionScope::Project)
            .unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].id, "aaaa");
        assert_eq!(sessions[0].title, "Draft the auth spec");
        assert_eq!(sessions[0].messages, 2);
        assert!(sessions[0].last_used_at > 0);

        // A folder Claude Code has never worked in has no sessions.
        assert_eq!(
            ClaudeCode
                .list_sessions(&env, Path::new("/nowhere"), SessionScope::Project)
                .unwrap(),
            []
        );
    }

    #[test]
    fn sessions_in_other_folders_say_which() {
        let home = tempfile::tempdir().unwrap();
        let project = Path::new("/Users/you/code/my.app");
        let projects = home.path().join(".claude/projects");
        let session = |folder: &str, id: &str, line: String| {
            let dir = projects.join(folder);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join(format!("{id}.jsonl")), line + "\n").unwrap();
        };
        let prompt = |cwd: &Path, said: &str| {
            json!({ "type": "user", "cwd": cwd, "message": { "role": "user", "content": said } })
                .to_string()
        };
        let other = home.path().join("code/other");
        let unplaced = || r#"{"type":"user","message":{"content":"No folder in it"}}"#.to_string();
        session("-Users-you-code-my-app", "here", prompt(project, "Here"));
        session("-home-code-other", "there", prompt(&other, "There"));
        session("-somewhere", "nowhere", unplaced());
        // A folder under the project's is the project's. One beside it whose
        // name starts the same isn't, though Claude Code names the two alike.
        let docs = project.join("docs");
        let beside = Path::new("/Users/you/code/my.app-old/docs");
        session(
            "-Users-you-code-my-app-docs",
            "under",
            prompt(&docs, "Under"),
        );
        session(
            "-Users-you-code-my-app-old-docs",
            "beside",
            prompt(beside, "Beside"),
        );
        session("-Users-you-code-my-app-old-docs", "unplaced", unplaced());
        fs::write(
            projects.join("stray.jsonl"),
            prompt(&other, "Not in a folder"),
        )
        .unwrap();

        let env = Env {
            path: Vec::new(),
            home: Some(home.path().to_path_buf()),
        };
        let listed = |scope| {
            let mut sessions = ClaudeCode.list_sessions(&env, project, scope).unwrap();
            sessions.sort_by(|a, b| a.id.cmp(&b.id));
            sessions
                .into_iter()
                .map(|s| (s.id, s.folder))
                .collect::<Vec<_>>()
        };
        let at = |id: &str, folder: Option<&str>| (id.to_string(), folder.map(str::to_string));
        // One from the project's own folder doesn't say where it is from; one
        // from a folder under it does.
        assert_eq!(
            listed(SessionScope::Project),
            [
                at("here", None),
                at("under", Some("/Users/you/code/my.app/docs")),
            ]
        );
        // Every other folder's say, as the file has it.
        assert_eq!(
            listed(SessionScope::Elsewhere),
            [
                at("beside", Some("/Users/you/code/my.app-old/docs")),
                at("nowhere", None),
                at("there", Some("~/code/other")),
                at("unplaced", None),
            ]
        );
    }

    #[test]
    fn installed_means_on_the_path() {
        let bin = tempfile::tempdir().unwrap();
        let env = Env {
            path: vec![bin.path().to_path_buf()],
            home: None,
        };
        assert_eq!(ClaudeCode.detect(&env), Availability::NotInstalled);
        let name = if cfg!(windows) {
            "claude.exe"
        } else {
            "claude"
        };
        fs::write(bin.path().join(name), "").unwrap();
        assert_eq!(
            ClaudeCode.detect(&env),
            Availability::Ready {
                program: bin.path().join(name)
            }
        );
    }
}
