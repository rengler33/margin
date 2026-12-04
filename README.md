# Margin

A Mac-first app for reading, editing and reviewing the markdown specs you write with AI — with comment threads and turn-by-turn history that never touch your repo.

![Margin's main window: the file sidebar, a spec open in Read mode with two highlighted passages, and their comment threads in the panel on the right](docs/images/main-window.png)

![Reviewing changes side by side: the version last read on the left, the file as it is now on the right, with keep and revert buttons between them](docs/images/side-by-side.png)

- [v0 spec](docs/spec.md)
- [Decisions](docs/decisions.md)
- [Design mockups](design/README.md)

## Status

The v0 milestones in the spec are built:

- Open a folder or a single file; read and edit in Read / Edit / Raw.
- See what changed on disk since you last read each file, attributed to You, Git or External.
- Review changes as a redline, side by side or as source; keep or revert each one; compare any two points in history; restore an older version.
- Comment threads anchored to text, which follow the text as it is edited, with Copy as prompt.

It has only been run on Linux. The macOS window chrome (overlay title bar, vibrancy) is written but has never been compiled, and Windows is untried; CI builds all three on every push.

## Install on a Mac

Margin has never been run on a Mac, and there is no release to download yet. Until there is, build it from source.

### Build it yourself

You need the Xcode command line tools (`xcode-select --install`), [Rust](https://rustup.rs), Node and pnpm (`npm install -g pnpm`).

```sh
git clone https://github.com/rengler33/margin.git
cd margin
pnpm install
pnpm tauri build --bundles app,dmg    # a few minutes the first time
open target/release/bundle/dmg        # the disk image; drag Margin to Applications
```

An app you build yourself opens without a warning.

### From a release

Pushing a version tag (`git tag v0.1.0 && git push origin v0.1.0`) makes CI build a universal `.dmg`, for Apple silicon and Intel, and attach it to a draft on the [Releases](https://github.com/rengler33/margin/releases) page. Once a release is published there: download the `.dmg`, open it, and drag Margin to Applications.

The app is not signed with an Apple Developer ID or notarised, so macOS will refuse to open a downloaded copy the first time. Either open **System Settings ▸ Privacy & Security** and choose **Open Anyway** next to the message about Margin, or clear the download flag:

```sh
xattr -dr com.apple.quarantine /Applications/Margin.app
```

## Develop

You need Rust, Node and pnpm, plus [Tauri's system dependencies](https://tauri.app/start/prerequisites/) for your platform.

```sh
pnpm install
pnpm tauri dev               # the app, with hot reload
pnpm tauri dev -- -- <path>  # …opening a folder or .md file directly
pnpm dev                     # just the UI in a browser, on a mock backend
```

`pnpm dev` serves the interface at <http://localhost:1420> with an in-memory project, which is the quickest way to work on screens. Add `?view=welcome` for the Welcome window.

`pnpm tauri dev` is for working on Margin, not for using it: it starts a dev server and compiles before the window appears. To use the app, build it once and run the binary, which needs neither pnpm nor Node:

```sh
pnpm tauri build --no-bundle          # a few minutes the first time
./target/release/margin <path>        # MARGIN_TRACE=1 prints where startup time goes
```

### Checks

```sh
cargo test --workspace   # engine: store, attribution, saving, watcher (needs git)
pnpm test                # editor: byte-exact saving, live preview
pnpm check               # types
pnpm e2e                 # the built app, end to end (Linux; see below)
```

`pnpm e2e` runs the real app in a headless GNOME session and drives it through WebKitGTK's remote inspector: typing and autosave, an edit from outside, the diff views, revert, threads and history. Build first, with `pnpm tauri build --debug --no-bundle`.

### Layout

| Path | What |
|---|---|
| `crates/margin-core` | The engine. No UI dependencies: SQLite store, scanning, git, attribution, diffs, watcher. |
| `src-tauri` | The desktop shell: windows, menus, and commands that call into the engine. |
| `src` | The interface: Svelte 5 and CodeMirror 6. `src/lib/editor` is the editor proper, `review` the diff views, `threads` comment anchoring. |
| `design` | Mockups and the app icon source. |
| `scripts/headless-shot.sh` | Linux: run the real app in a headless GNOME session and screenshot it. |
| `scripts/e2e.sh`, `scripts/e2e/` | The end-to-end test and its inspector driver. |

Margin keeps its database in `~/Library/Application Support/Margin` (macOS) or the platform equivalent. Set `MARGIN_DATA_DIR` to use somewhere else while developing.
