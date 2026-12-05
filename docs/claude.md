# Margin — Sending threads to Claude

> Status: Planned · Last updated 2026-12-04 · Mockup: `design/proposals/claude-sessions.html`

Questions and change requests can be sent to Claude from the thread itself. Claude answers in the thread and edits the file directly, and its edits show up as Claude changes you can Keep or Revert. This replaces Copy as prompt as the main way a thread reaches an agent; Copy as prompt stays.

## Principles

- **Margin owns its Claude session.** Each project has one Claude Code session that Margin starts and keeps going. Nothing else writes to it, so Margin never competes with a session open in your terminal.
- **Use what's installed.** Margin runs your `claude` command with your login. No API key, no bundled runtime, no sidecar, no MCP.
- **Nothing new in the project or in `~/.claude`.** Everything Margin hands Claude (instructions, the hook, permissions) is passed on the command line or from Margin's app data. The only file in the project that changes is the one the thread is on, and only Claude changes it.
- **Attribution stays honest.** An edit is labelled Claude only when the hook reports it.
- **Notes are never sent.**

## What you see

### On a thread

- Open Question and Change request threads get **Send to Claude** next to Resolve. A reply you've typed but not posted goes with it.
- While Claude works, the thread shows **Claude is working…** with what it's doing ("Reading auth-redesign.md", "Editing auth-redesign.md") and **Stop**.
- Claude's replies appear in the thread with a purple **Claude** byline.
- If Claude changed the file, its reply carries a chip, **1 change · Review**, that opens the change in the usual review.
- Replying in the thread after Claude has answered and pressing Send again continues the same conversation.
- If a run fails (Claude not installed, not signed in, a limit reached), the thread shows the error in one line, with **Try again**.

### In the Threads tab

- At the top: the project's session, **Claude · 3 conversations · 5:58 PM**, with a menu:
  - **Send all open threads** — one run handles every open Question and Change request in this file.
  - **Start from an existing session…** — see below.
  - **New session** — forget the current one; the next Send starts fresh.
  - **Open in Terminal** — `claude --resume <id>` in the project folder, for when you want to carry on there. Margin stops sending to it until you come back, so the two never overlap.
- Sends are queued per project and run one at a time. Queued threads show **Waiting…**.

### Start from an existing session

A sheet lists the Claude Code sessions in this project's folder, newest first: the first prompt as the title, when it was last used, and how long it is. Choosing one gives Margin a copy of that conversation; the original is never changed. The copy is a snapshot: what you say in the terminal afterwards isn't carried over, but you can start from a newer session at any time.

### In the document

- Claude's edits are ordinary revisions authored by Claude (purple). The unread notice reads "Claude made 1 change since you last read", and Review, Keep and Revert work as they do now.

## How it works

### The run

Each Send runs, in the project folder:

```
claude -p "<what to do>" \
  [--resume <session id>] \
  --append-system-prompt "<how to work with Margin>" \
  --settings <app data>/claude/settings.json \
  --allowedTools "Read" "Grep" "Glob" "Bash(margin *)" "Edit(<the thread's file>)" \
  --output-format stream-json --verbose
```

- The first Send has no `--resume`; Margin reads the new session id from the start of the output stream and stores it. Later Sends resume it.
- **Start from an existing session** is one run with `--resume <their id> --fork-session`; the forked id becomes the project's session.
- `<what to do>` names the threads by id and file, e.g. "Margin threads 41 and 42 on specs/auth-redesign.md need your attention." Claude reads them with `margin`.
- The environment adds Margin's own binary to `PATH` and sets `MARGIN_RUN=<token>` for this run.
- The output stream drives the progress line and Stop (which ends the process).
- Exact permission-rule syntax for `Edit(…)` and `Bash(…)` is to be confirmed against the installed Claude Code.

### The `margin` command

The Margin binary, run with arguments, works on the same database as the app:

```
margin threads [--file <path>] [--open]        list, with quote, kind and line range
margin thread show <id>                        the quote, where it is now, every message
margin thread reply <id> <text>                add a comment
margin thread resolve <id>
margin thread new <path> --lines <a-b> --kind question|change "<text>"
margin hook                                    hook mode: reads Claude Code's hook input on stdin
```

- Comments made with `MARGIN_RUN` set to a live run's token are authored **Claude**. Without it they are **Agent**, since anything can run the command.
- The app notices writes from the command (SQLite `data_version`) and refreshes the thread list.
- The command writes nothing outside Margin's database.

### The hook

`settings.json` in Margin's app data adds one `PostToolUse` hook for Edit, MultiEdit and Write that runs `margin hook`. It records the session id, the file and the hash of the file's content after the edit. `reconcile` attributes the next revision of that file with that content to Claude, with the session as the turn's `agent_session`. A change it can't match stays External.

### Instructions to Claude

Passed with `--append-system-prompt`, roughly: you are answering review threads in Margin; read each thread with `margin thread show`; for a change request, edit the file and then reply saying what you changed; for a question, reply; edit only the file the thread is on; don't resolve threads unless asked.

## Data model

- `projects.claude_session` — the session id Margin owns for the project, if any.
- `claude_runs` — `id, project_id, session_id, token, thread_ids, status (queued | running | done | failed | stopped), error, started_at, ended_at`.
- `agent_edits` — `run_id, session_id, file_id, blob_hash, reported_at`, consumed by `reconcile`.
- `comments.author_kind` gains `ai` (Claude) and `agent` (unverified CLI).

## Where it lives

- `margin-core`: the prompt, the run queue, parsing the output stream, the `margin` subcommands, matching hook reports in `reconcile`. All with tests; the run itself is behind a trait so tests don't need `claude`.
- `src-tauri`: argument dispatch to the subcommands, starting runs, events for run progress.
- `src`: Send, run state on the thread, the session menu and the Start from sheet.

## Not in this

- Sending to a session open in your terminal, or attributing edits made by one. Those edits stay External.
- Claude starting threads on its own (the command supports `thread new`; nothing in the UI prompts for it yet).
- Other agents. The command and hook are agent-neutral, but only Claude Code is run.

## Open

- What to do when the project's session gets very long (Claude Code compacts on its own; we may offer New session).
- Whether Send all open threads should include other files.
