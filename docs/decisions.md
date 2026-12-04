# Decisions

A running log of product and architecture decisions. Newest first.

## 2026-12-03 — first build

Decisions made while building M0 and M1. Each one is where the spec left a choice open, or where implementing it surfaced one.

### Architecture

- **Frontend framework: Svelte 5.** Closes the open question. Small runtime, and the editor is imperative CodeMirror either way, so the framework only has to do chrome.
- **The engine is its own crate.** `crates/margin-core` has no UI or Tauri dependency: store, scanning, attribution, diffs, watcher. `src-tauri` is a thin command layer over it. The same crate can back a CLI or MCP server when agent attribution lands.
- **The UI runs without the shell.** Outside Tauri the frontend uses an in-memory mock backend seeded with the mockups' project, so screens can be built and tested in a browser.

### Editing and saving

- **Margin autosaves.** Edits go to disk after ~1.5 s idle, on blur, on window deactivation and on ⌘S. The spec's snapshot rules become save rules: a revision is always a state the file actually had on disk, and the agent never reads a stale file because of an unsaved buffer.
- **Saves splice, they don't serialise.** CodeMirror normalises line endings, so writing its buffer back would rewrite CRLF and mixed-ending files. A save takes the file's original bytes and replaces only the edited ranges. Untouched text is byte-identical by construction; new line breaks use the file's prevailing ending.
- **Atomic saves use a temp file outside the project.** The usual sibling temp file would break "nothing but the markdown file". The temp lives in Margin's data directory and is renamed over the target. Across volumes, or when the file has several hard links, the save falls back to an in-place write plus fsync: not atomic, but every earlier version is in the store.
- **Disk changes merge into unsaved edits.** If the file changes while the buffer is dirty, their change is rebased onto the buffer (and a save that finds the disk has moved does the same, then retries). No "file changed on disk" dialog. Where both sides touched the same text, both versions are kept.
- **Read mode is the same buffer, read-only.** All three modes are decorations over one CodeMirror document, so switching can't lose or change anything.
- **Live mode reveals syntax only while the editor has focus.** A freshly opened document reads cleanly instead of showing `# ` on the first line.
- **A one-line blockquote directly under the title is a status line.** It renders as a quiet caption, as in the mockups (`> Draft · Target: Q1 rollout`), not as a quotation.

### History and attribution

- **A change is "Git" only when HEAD moved since the file's previous revision and the new content equals the committed blob.** Each revision records HEAD at the time, so this needs no timing window and also works for changes that happened while Margin was closed. The author is the newest commit in `old..new` that changed the file; any commit in that range with a `Co-Authored-By: Claude` trailer marks it AI-assisted.
- **Content that predates Margin is a baseline.** On first open every file gets a baseline revision ("First seen") and counts as read. A file that appears later has no read marker, so it shows up under "Needs your attention".
- **Your own edit advances the read marker** if the file was fully read before it. Unread changes underneath stay unread.
- **Deleted files keep their row and history.** If a file reappears at the same path (a branch switch, an undo) its history and read marker continue.
- **Renames: exact content match first, then similarity.** A new file with the content of one that just vanished is a rename. Failing that, at least 60% line similarity counts, but only when at most 8 files vanished at once.

### Projects and files

- **A second checkout is a second project.** Identity is `git:<root commit>:<path in work tree>`. A project with a matching identity is treated as moved only if its old folder is gone; otherwise (a clone, a worktree) it gets its own history.
- **"Uncommitted" means markdown files that differ from HEAD,** compared by blob id. It is not a full `git status`: other file types aren't counted, and git filters (autocrlf) aren't applied.
- **`.markdown` is indexed alongside `.md`.** Dotfolders (`.claude/`, `.github/`) are included; symlinks are not followed. `.mdx` and `.txt` stay open.
- **Linux watches folder by folder.** inotify has no recursive mode, and emulating one over ignored folders (`target/`, `node_modules/`) can exhaust the watch limit. macOS and Windows use one recursive watch.

### Data model

Columns added to the spec's draft, all bookkeeping:

- `projects.kind` (`folder` | `file`) and `last_opened_at`.
- `files.deleted_at`, `mtime_ns`, `size`, `git_oid` — to keep history for deleted files and to skip unchanged files without reading them.
- `revisions.head_commit`, `git_commit`, `ai_assisted`, `baseline`.

## 2026-12-03 — spec

- **Attribution is never guessed.** Unexplained disk changes are "External". "Claude" requires a hook or MCP signal. Git changes are attributed to commit authors, with `Co-Authored-By: Claude` marking AI-assisted commits.
- **No jj, no hidden git repo.** History is a snapshot store in one app-level SQLite database. Git is read-only, for commit milestones and baselines.
- **The user's repo only ever gets their markdown.** No sidecar files in the project.
- **Stable project ID plus Relink.** Keyed on the git root commit when available.
- **Track file renames** so history follows the file.
- **History is local-only for now.** Team sync to the cloud is a candidate paid tier.
- **Mac is the flagship.** Tauri 2; Windows supported; Linux best-effort.
- **Live preview over true WYSIWYG** so editing never reformats markdown.
- **Reading font is a user setting.**
- **Working name: Margin.**
