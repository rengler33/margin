# Margin — Sending threads to an agent

> Status: Implemented, Claude Code only · Last updated 2026-12-09 · Mockup: `design/proposals/claude-sessions.html`

Questions and change requests can be sent to a coding agent from the thread itself. The agent answers in the thread and edits the file directly, and its edits show up as AI changes you can Keep or Revert. This replaces Copy as prompt as the main way a thread reaches an agent; Copy as prompt stays.

Claude Code is the first agent. OpenAI's Codex and Google's Antigravity are expected to follow, so the engine talks to agents through one port, and each agent is an adapter behind it.

## Principles

- **Margin owns its agent session.** Each project has one session per agent that Margin starts and keeps going. Nothing else writes to it, so Margin never competes with a session open in your terminal.
- **Use what's installed.** Margin runs the agent's own command-line tool with your login. No API keys, no bundled runtime, no sidecar, no MCP.
- **Nothing new in the project or in the agent's own config folder.** Everything Margin hands the agent (instructions, hooks, permissions) is passed on the command line or from Margin's app data. The only file in the project that changes is the one the thread is on, and only the agent changes it.
- **Attribution stays honest.** An edit is labelled with the agent's name only when the agent's hook reports it.
- **The product doesn't know which agent it's talking to.** Threads, the queue, replies, the `margin` command and attribution are the same for every agent. Only the adapter knows command lines, output formats and session storage.
- **Notes are never sent.**

## What you see

The mockup shows Claude; with another agent, its name takes Claude's place everywhere.

### On a thread

- Open Question and Change request threads get **Send to Claude** next to Resolve. A reply you've typed but not posted goes with it.
- While the agent works, the thread shows what it's doing ("Reading auth-redesign.md", "Editing auth-redesign.md") and **Stop**.
- The agent's replies appear in the thread under its name, in purple (AI is purple whichever agent it is).
- If the agent changed the file, its reply carries a chip, **1 change · Review**, that opens the change in the usual review.
- Replying in the thread after the agent has answered and pressing Send again continues the same conversation.
- If a run fails (agent not installed, not signed in, a limit reached), the thread shows the error in one line, with **Try again**.

### In the Threads tab

- At the top: the project's session, **Claude · 3 conversations · 5:58 PM**, with a menu:
  - **Send all open threads** — one run handles every open Question and Change request in this file.
  - **Start from an existing session…** — see below. Shown only if the adapter can fork.
  - **New session** — forget the current one; the next Send starts fresh.
  - **Agent** — choose which installed agent this project uses. Each agent keeps its own session, so switching back continues where it left off.
- Sends are queued per project and run one at a time. Queued threads show **Waiting…**, with **Cancel**.
- The default agent for new projects is chosen in the same menu (**Use … for New Projects**). Agents that aren't installed are listed but disabled, with how to install them. With one adapter shipped, the Agent section is hidden.

### Start from an existing session

A sheet lists the agent's sessions in this project's folder, newest first: the first prompt as the title, when it was last used, and how long it is. Choosing one gives Margin a copy of that conversation; the original is never changed. The copy is a snapshot: what you say in the terminal afterwards isn't carried over, but you can start from a newer session at any time.

The session wanted is nearly always one from this folder, so those are the list. Sessions begun in a folder under the project's are in it too, each with the name of its folder in front of the date. Under them is a heading, **Other Folders**, closed to begin with. Opening it lists the agent's sessions from every other folder, newest first, each with the name of its folder in front of the date and the whole path as its tooltip. Margin looks for them only when the heading is first opened. The heading stays in view while the list scrolls. With no sessions in this folder it starts open.

### In the document

- The agent's edits are ordinary revisions authored by it (purple). The unread notice reads "Claude made 1 change since you last read", and Review, Keep and Revert work as they do now.

## Architecture: ports and adapters

The engine (`margin-core`) owns everything that is product: what to send, the queue, run state, replies, attribution. It reaches the outside world through three ports. Adapters implement them; the engine never names an agent.

```
                 ┌──────────────── margin-core ────────────────┐
  UI / margin ──▶│ threads · run queue · prompt · attribution  │
  command        │                                             │
                 │   AgentPort        ProcessPort     Store    │
                 └──────┬──────────────────┬─────────────┬─────┘
                        │                  │             │
        ┌───────────────┼─────────┐   OS processes    SQLite
        ▼               ▼         ▼   (fake in tests)
   ClaudeCode        Codex    Antigravity   FakeAgent (tests)
    (first)         (later)     (later)
```

### `AgentPort` — one adapter per agent

What the engine asks of an agent, roughly (Rust trait, names indicative):

```rust
trait AgentAdapter {
    fn id(&self) -> AgentId;                       // "claude-code", "codex", "antigravity"
    fn display_name(&self) -> &str;                // "Claude", used on bylines and buttons
    fn capabilities(&self) -> Capabilities;

    /// Is the tool installed and signed in? Cheap; no network if avoidable.
    fn detect(&self, env: &Env) -> Availability;

    /// The agent's own sessions for "Start from an existing session": the
    /// ones in the project's folder, or the ones in every other.
    fn list_sessions(&self, project: &Path, scope: SessionScope) -> Result<Vec<ExternalSession>>;

    /// Everything needed to start one run: program, args, env, and any files
    /// to write into Margin's app data (never the project).
    fn command(&self, run: &RunRequest) -> CommandSpec;

    /// One line (or chunk) of the tool's machine-readable output → engine events.
    fn parse_output(&self, line: &str) -> Vec<RunEvent>;

    /// The agent's hook payload (stdin of `margin hook`) → an edit report.
    fn parse_hook(&self, payload: &[u8]) -> Option<EditReport>;
}
```

- `RunRequest` is agent-neutral: project folder, Margin's session id for this agent (if any), whether to fork from an external session, the message, the instructions, the one file it may edit, the run token, the path to the `margin` binary.
- `RunEvent` is a small closed set: `SessionStarted(id)`, `Progress(text)`, `Reply(text)`, `Finished`, `Failed(reason)`. Anything an adapter can't map is dropped, not passed through.
- `Capabilities` lets the UI and the engine adapt without naming agents: `resume`, `fork`, `edit_hook` (can report edits through a hook), `restrict_edits` (can be limited to one file), `instructions` (how instructions are passed: a flag, or prepended to the message).
- An adapter is pure translation: no database, no queue, no UI. That keeps adapters small and each one testable from recorded output.

### `ProcessPort`

Spawn a command with args and env in a folder, stream its output lines, kill it. The real implementation uses the OS; tests use a fake that replays recorded output, so no test needs an agent installed.

### `Store`

The existing SQLite store, with the tables below.

### What stays agent-neutral

- **The `margin` command** is how every agent reads and answers threads, since every one of these tools can run shell commands. The instructions tell the agent to use it.
- **The instructions** are one text in `margin-core`. The adapter decides only how they're delivered.
- **`margin hook`** is one entry point; it hands the payload to the adapter of the run whose token is in the environment, then records the edit the same way for all agents.
- **Attribution** is `author_kind = ai` with `author_name` = the adapter's display name, and the session as the turn's `agent_session`. Purple for every agent, as already decided.

## The Claude Code adapter (first)

Each Send runs, in the project folder:

```
claude -p "<what to do>" \
  [--resume <session id> [--fork-session]] \
  --append-system-prompt "<instructions>" \
  --settings <app data>/agents/claude-code/settings.json \
  --permission-mode default \
  --allowedTools "Read" "Grep" "Glob" "Bash(margin *)" "Edit(//<absolute path of the thread's file>)" \
  --output-format stream-json --verbose
```

- Capabilities: resume, fork, edit hook, restrict edits, instructions by flag.
- The first Send has no `--resume`; the adapter reads the new session id from the start of the output stream. **Start from an existing session** is one run with `--resume <their id> --fork-session`.
- `settings.json` in Margin's app data adds one `PostToolUse` hook for Edit, MultiEdit and Write that runs `margin hook`.
- `list_sessions` reads `~/.claude/projects/<encoded folder>/` read-only. Its format is internal to Claude Code, so a parse failure shows fewer sessions, never an error.
- For other folders it reads every other folder under `~/.claude/projects/` and keeps the 30 newest sessions. A session's folder is the first `cwd` in its file, because the encoded folder name can't be turned back into a path.
- A folder under the project's is kept under a name that begins with the project's (`…-my-app-docs` for `my-app/docs`). So is a folder beside it called `my-app-docs`. For those names the adapter reads each session's `cwd`, and the session is the project's only if that path is inside the project.
- `--resume <their id> --fork-session` works on a session from another folder, and the copy is stored under the project's own. Confirmed against Claude Code 2.1.341.
- The permission rules were confirmed against Claude Code 2.1.337. `Edit(//<absolute path>)` allows that file and no other, including a file of the same name in another folder; a relative path would match that one too. `Bash(margin *)` lets it run `margin`, with a reply on standard input, and nothing that writes. `--permission-mode default` keeps a user's own default (accepting every edit, say) out of the run.
- Allow rules in the user's own Claude Code settings still apply on top of these. Someone who has allowed `Edit` everywhere has allowed it here too; holding the run to one file regardless would take a `PreToolUse` hook, which isn't built.
- The message for a run carries the threads in full, so the agent needn't call `margin thread show` first, and so a forked session (which may keep its original system prompt) still knows what to do.
- A session Claude Code no longer has fails the run with a line saying to choose New Session.

## Later adapters

**OpenAI Codex** and **Google Antigravity** are planned. Before writing each adapter, confirm against its current docs:

- a non-interactive mode Margin can run from a process, with machine-readable output;
- resuming a session by id, and forking one;
- a hook (or equivalent) that reports file edits with the session, for attribution;
- limiting which files it may edit and which commands it may run, from the command line or a settings file outside the project;
- where its sessions are stored, for **Start from an existing session**, and whether a session from another folder can be forked into this one;
- how to pass instructions without writing into the project (e.g. no `AGENTS.md` changes).

An adapter that lacks a capability still ships, with that feature turned off: no fork means no Start from; no edit hook means its edits stay External (see Open); no edit restriction means the run is refused unless the user allows full write access for that agent in Settings.

## The run

1. Send queues a run: project, agent, thread ids. The message is written when the run starts, from the threads as they are then.
2. When the project's queue is free, the engine builds a `RunRequest` and asks the adapter for a `CommandSpec`, writing any app-data files it lists.
3. `ProcessPort` starts it with Margin's binary on `PATH` and `MARGIN_RUN=<token>` set.
4. Output lines go through `parse_output`; events update run state and the progress line. `SessionStarted` stores the session id for this project and agent.
5. The agent reads threads and replies with `margin`; its edits trigger the hook, which records them for attribution.
6. On exit the run is done or failed; Stop kills the process and whatever it started.
7. If the agent answered in its output and not through `margin`, and the run had one thread, that answer is posted to the thread for it.

The hook and the file watcher race. Usually the hook's report is stored first and `reconcile` matches the change to it by content hash. If `reconcile` gets there first the change is recorded as External, and the report, when it arrives, re-attributes that revision, provided it is still the file's newest and was made during the run. Each run's edits are one turn.

## The `margin` command

The Margin binary, run with arguments, works on the same database as the app:

```
margin threads [--file <path>] [--open]        list, with quote, kind and line range
margin thread show <id>                        the quote, where it is now, every message
margin thread reply <id> <text>                add a comment
margin thread resolve <id>
margin thread new <path> --lines <a-b> --kind question|change "<text>"
margin hook                                    hook mode: reads the agent's hook payload on stdin
```

- Comments made with `MARGIN_RUN` set to a live run's token are authored by that run's agent. Without it, or once the run has ended, they are **Agent**, since anything can run the command.
- `margin thread reply <id> -` reads the reply from standard input, for text a shell would mangle.
- Notes don't exist as far as the command is concerned.
- `margin` is on the agent's `PATH` as a link in Margin's app data to the running binary.
- The app notices writes from the command (SQLite `data_version`) and refreshes the thread list.
- The command writes nothing outside Margin's database.

## Instructions to the agent

Roughly: you are answering review threads in Margin; read each thread with `margin thread show`; for a change request, edit the file and then reply saying what you changed; for a question, reply; edit only the file the thread is on; don't resolve threads unless asked.

## Data model

- `agent_sessions` — `project_id, agent, session_id, forked_from, updated_at`; one row per project and agent.
- `projects.agent` — the agent this project uses (falls back to the default in settings).
- `agent_runs` — `id, project_id, agent, session_id, token, thread_ids, status (queued | running | done | failed | stopped), error, queued_at, started_at, ended_at`.
- `agent_edits` — `run_id, agent, agent_name, session_id, file_id, blob_hash, reported_at, revision_id`, consumed by `reconcile`; `revision_id` is the revision a report was matched to, which is how a reply knows its changes.
- `comments` gain `author_name` and `run_id`; `author_kind` gains `ai` (a run's agent) and `agent` (unverified, from the command outside a run).
- `turns` gain `agent_run`, so each run is its own turn.
- Settings: `defaultAgent`, and `agentFullAccess:<agent>` for an agent that can't be held to one file.

## Where it lives

- `margin-core`: the ports, the run queue, the instructions, the `margin` subcommands, matching edit reports in `reconcile`, and the adapters, each in its own module (`agents/claude_code.rs`, later `agents/codex.rs`, `agents/antigravity.rs`), with tests from recorded output. A `FakeAgent` adapter drives the engine's tests.
- `src-tauri`: argument dispatch to the subcommands, the real `ProcessPort`, the login shell's `PATH` (an app started from the Finder doesn't have it), opening a terminal, events for run progress (`agent:updated`) and for writes by the `margin` command (`store:changed`).
- `src`: Send, run state on the thread, the session menu, the agent picker and the Start from sheet. `types.ts` and `mock.ts` follow `model.rs`.

## Not in this

- Sending to a session open in your terminal, or attributing edits made by one. Those edits stay External.
- Agents starting threads on their own (the command supports `thread new`; nothing in the UI prompts for it yet).
- Calling model APIs directly. Every adapter drives an agent's own tool.

## Open

- An agent with no edit hook: keep its edits External, or treat the edit events in the output of a run Margin started as the signal? The second would change the rule in CLAUDE.md ("hook/MCP signal") and needs the owner's sign-off.
- What to do when a session gets very long (agents compact on their own; we may offer New session).
- Whether Send all open threads should include other files.
