# Margin — v0 Spec

> Status: Draft · M0–M3 built; builds and installs on macOS · Last updated 2026-12-04

## What Margin is

Margin is a Mac-first desktop app for reading, editing and reviewing the markdown files you write with an AI agent — mostly specs and plans. It adds three things on top of plain `.md` files without changing how they live in your repo:

1. **Beautiful reading and editing** — rendered, live-preview and raw source modes over one buffer.
2. **Comment threads** anchored to text — questions, change requests and private notes.
3. **Turn-level history** — every change between commits, attributed to you, the AI, git, or "external", with diffs between any two points.

Your repository only ever gets your markdown. Comments and history live in Margin's own database.

## Principles

- **The file on disk is the source of truth.** Agents read and write it directly; Margin never requires a proprietary format.
- **The repo stays clean.** No sidecar files, no `.margin/` folder, no hidden git repo inside the project.
- **Never mangle markdown.** Editing in any mode must not reformat untouched text, or diffs become noise.
- **Attribution is honest.** Label a change "Claude" only when we know; otherwise "External".
- **Feels native on macOS.** Speed, keyboard, typography and window chrome must meet the bar of Bear, Things and iA Writer.

## Target platforms

- **Flagship:** macOS.
- **Supported:** Windows. Linux works but is not held to the same visual bar (WebKitGTK).

## Core flows

### Open a project

- Welcome window: **Open Project Folder… (⌘O)**, **Open a Single File… (⇧⌘O)**, recent projects, drag-and-drop a folder.
- The sidebar lists every `.md` file in the folder tree, respecting `.gitignore` (and always skipping `node_modules`, `.git`).
- A **Needs your attention** section at the top lists files changed since you last read them.
- Per-file signals: accent-coloured dot = unread changes, number = open threads, `M` = uncommitted in git.
- Footer: current git branch.

### Read and edit

- Three modes over one CodeMirror buffer, switchable instantly and losslessly:
  - **Read** — fully rendered, not editable.
  - **Edit** (called Live in the mockups and in the code) — rendered in place; markdown syntax appears only on the line or selection being edited.
  - **Raw** (Source in the mockups and the code) — raw markdown with line numbers.
- **Reading settings (Aa):** reading font (serif / sans / mono, user choice), size, line width, line height. Mono font for source is separately configurable.
- GitHub-flavored markdown: tables, task lists, fenced code with highlighting, footnotes. Mermaid is post-v0.
- YAML frontmatter is shown as a block of YAML, and tracked like the rest of the file.
- Saves write the file atomically. External changes reload in place, preserving scroll and cursor where possible.
- **Back / Forward** (toolbar, ⌃⌘← / ⌃⌘→) step through the documents visited in the window, so following a link to another document is one step away from where you were.

### Comment threads

- Select text → selection toolbar → **Comment** (⌘⌥M) opens a popover.
- Thread types: **Question**, **Change request**, **Note** (private; never sent to an AI).
- Threads list in the inspector; each shows the anchored quote, messages, reply box, Resolve.
- Resolved threads collapse into a count and can be reopened.
- **Copy as prompt** puts the quote, thread, file path and line range on the clipboard — the v0 bridge to any agent.
- Anchors survive edits (see Anchoring).

### History and diffs

- Every change to a tracked file becomes a **revision**; consecutive revisions by the same author group into a **turn**.
- **Changes since last read:** a banner when a file changed since you finished reading it; one click opens the diff. "Mark as read" moves the read marker.
- **Diff views:** Redline (inline, rendered), Side by side (rendered, aligned, linked scrolling, unchanged sections collapsed), Raw (line diff of the markdown).
- Compare **any two points**: last read, any revision, any commit, now.
- Per-change **Keep / Revert**.
- **History tab:** this file's checkpoints, one per change back to when it was first seen. Pick one to read that version whole, in place of the document, read-only; Compare with now; Restore. (The mockups' separate history window, with its project-wide list, activity strip, author filters and search, is not built; see the decisions log.)

## Attribution model

| Source | Detection | Label |
|---|---|---|
| Edits in Margin | Direct | **You** (blue) |
| Agent edits | A hook reports file + content hash; matched to the watcher event (see `sending-threads.md`) | **Claude** or the agent's name (purple), with real turn boundaries |
| Git operations | A ref moved (`.git/HEAD`, refs) and new content matches the committed blob | **Git · author**; commits with a `Co-Authored-By: Claude` trailer marked AI-assisted |
| Anything else | No match | **External** (gray) |
| Corrections | User right-clicks a turn | Reassigned |

- **v0 ships You / Git / External.** Hook attribution comes with sending threads to an agent (`sending-threads.md`); the data model supports it from day one.
- Line-level authorship for git changes uses the commit range (old HEAD → new HEAD), refined with blame.

### Snapshot rules

- In-app edits: snapshot after ~1.5 s typing idle, on blur, and on save — never per keystroke.
- External writes: debounce bursts (~300 ms) into one revision.
- A turn ends when the author changes or after a long idle gap (default 10 min).

## Anchoring comments

- Each thread stores a **text-quote selector**: exact quote + ~32 chars of prefix and suffix, plus the revision it was created against and a character offset hint.
- After any change, re-anchor: exact match near the hint → exact match anywhere → fuzzy match (diff-match-patch) above a threshold.
- If nothing matches, the thread becomes **orphaned**: still visible, showing the original quote and a link to the revision it was made on.

## Projects, files and storage

- **One app-level SQLite database** (in `~/Library/Application Support/Margin/`), WAL mode.
- **Project identity:** a stable ID derived from the git root commit hash when available, otherwise a generated UUID; path stored as a hint. If the folder moves, the project shows **Relink…**.
- **File renames:** detected by matching a disappeared file to a new file with similar content (or via git rename detection); history follows the file.
- **History is local-only** in v0. Export is a post-v0 option.

### Data model (draft)

```
projects    id, identity, path, name, kind, created_at, last_opened_at
files       id, project_id, rel_path, current_rev, current_blob, renamed_from, deleted_at, mtime_ns, size, git_oid
blobs       hash (blake3), content (zstd), size
revisions   id, file_id, blob_hash, parent_id, author_kind, author_name, turn_id, created_at,
            head_commit, git_commit, ai_assisted, baseline
turns       id, file_id, author_kind, author_name, agent_session, started_at, ended_at
threads     id, file_id, kind, status, quote, prefix, suffix, offset_hint, created_rev, created_at
comments    id, thread_id, author_kind, body, created_at
read_marks  file_id, rev_id, updated_at, blob_hash
settings    key, value
```

`author_kind` ∈ `user | ai | git | external`. The schema lives in `crates/margin-core/src/store.rs`.

## Architecture

| Layer | Choice |
|---|---|
| Shell | Tauri 2 (Rust core + system WebView) |
| Editor | CodeMirror 6 with live-preview decorations |
| Markdown | Lezer markdown (editor), comrak or markdown-it (rendering) |
| Diff | `similar` (Rust) for line diffs; word-level diff for redline |
| Storage | SQLite via `rusqlite`; blobs hashed with blake3, compressed with zstd |
| File watching | `notify` crate (FSEvents on macOS) |
| Git (read-only) | `gix` (gitoxide) |
| Frontend | TypeScript, Svelte 5 |

macOS polish: transparent title bar with inset traffic lights, sidebar vibrancy, native menus and context menus, system font for the interface, spring animations, cold start under 300 ms.

## Milestones

### M0 — Spikes (de-risk)
- ✅ Live-preview editor in CodeMirror 6 that round-trips any markdown byte-for-byte.
- ⚠️ Tauri window with native Mac chrome and vibrancy — builds and installs on a Mac; its look there has not been reviewed against the designs.
- ✅ Watcher → snapshot → diff pipeline against a real repo with an agent editing files.

### M1 — Reader and editor
- ✅ Welcome window, open folder, sidebar file list with git status.
- ✅ Read / Edit / Raw modes, reading settings.
- ✅ Snapshots and the unread marker.
- ✅ Footnotes, images from inside the project, find in document.
- ✅ Back and forward between documents.

### M2 — History
- ✅ Turns, timeline, Redline and Side-by-side diffs, compare any two points, Keep / Revert.
- ✅ Git detection and the External label; a History tab for reading any earlier version of the file.
- Not yet: dragging across the timeline to pick a range (click the newest change, then the oldest, instead).

### M3 — Threads
- ✅ Comment popover, threads inspector, anchoring and orphaning, Copy as prompt.

### Before calling v0 done
- Run on macOS: title bar, traffic lights, vibrancy, Dock / Open With, native Undo and Redo. It compiles and installs; none of it has been checked by hand.
- Windows has not been run either.

### Post-v0
- Sending threads to an agent (Claude Code first; Codex and Antigravity later): replies and edits in threads, attribution through a hook. Planned in [`sending-threads.md`](sending-threads.md).
- AI-initiated threads.
- Team sync as a paid tier.
- Mermaid, export, multi-window, Windows polish.

## Open questions

- Do we index non-`.md` text files (e.g. `.mdx`, `.txt`)?
- Retention: prune old revisions, or keep everything (storage is cheap)?
- App name availability: "Margin".

## Designs

High-fidelity mockups: [Design canvas](https://claude.ai/artifact/5VnNyg47MxRQFhYGm592Kn) · source in `design/mockups/`.
