# Margin

A Mac-first app for reading, editing and reviewing the markdown specs you write with AI — with comment threads and turn-by-turn history that never touch your repo.

- [v0 spec](docs/spec.md)
- [Decisions](docs/decisions.md)
- [Design mockups](design/README.md)

## Status

M0 and M1 of the spec are built: open a folder or a single file, read and edit in Read / Live / Source, and see what changed on disk since you last read each file, attributed to You, Git or External. History (M2) and comment threads (M3) are next.

The macOS window chrome (overlay title bar, vibrancy) is written but has only been run on Linux so far.

## Develop

You need Rust, Node and pnpm, plus [Tauri's system dependencies](https://tauri.app/start/prerequisites/) for your platform.

```sh
pnpm install
pnpm tauri dev               # the app, with hot reload
pnpm tauri dev -- -- <path>  # …opening a folder or .md file directly
pnpm dev                     # just the UI in a browser, on a mock backend
```

`pnpm dev` serves the interface at <http://localhost:1420> with an in-memory project, which is the quickest way to work on screens. Add `?view=welcome` for the Welcome window.

### Checks

```sh
cargo test --workspace   # engine: store, attribution, saving, watcher (needs git)
pnpm test                # editor: byte-exact saving, live preview
pnpm check               # types
```

### Layout

| Path | What |
|---|---|
| `crates/margin-core` | The engine. No UI dependencies: SQLite store, scanning, git, attribution, diffs, watcher. |
| `src-tauri` | The desktop shell: windows, menus, and commands that call into the engine. |
| `src` | The interface: Svelte 5 and CodeMirror 6. `src/lib/editor` is the editor proper. |
| `design` | Mockups and the app icon source. |
| `scripts/headless-shot.sh` | Linux: run the real app in a headless GNOME session and screenshot it. |

Margin keeps its database in `~/Library/Application Support/Margin` (macOS) or the platform equivalent. Set `MARGIN_DATA_DIR` to use somewhere else while developing.
