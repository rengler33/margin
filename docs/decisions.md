# Decisions

A running log of product and architecture decisions. Newest first.

## 2026-12-03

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
