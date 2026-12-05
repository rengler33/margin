# Margin

A Mac-first app for reading, editing and reviewing the markdown specs you write with AI — with comment threads and turn-by-turn history that never touch your repo.

![Margin's main window: the file sidebar, a spec open in Read mode with two highlighted passages, and their comment threads in the panel on the right](docs/images/main-window.png)

![Reviewing changes side by side: the version last read on the left, the file as it is now on the right, with keep and revert buttons between them](docs/images/side-by-side.png)

- [Specs](docs/specs/), starting with the [v0 spec](docs/specs/001-v0.md)
- [Decisions](docs/decisions.md)
- [Design mockups](design/README.md)

## Status

The v0 milestones in the spec are built:

- Open a folder or a single file; read and edit in Read / Edit / Raw.
- See what changed on disk since you last read each file, attributed to You, Git or External.
- Review changes as a redline, side by side or as source; keep or revert each one; compare any two points in history.
- Read the file as it stood at any earlier point, and restore that version.
- Comment threads anchored to text, which follow the text as it is edited, with Copy as prompt.

It is developed on Linux, and builds and installs on macOS. Windows builds but is untried. CI builds and tests all three on every push.

## Install on a Mac

### From a release

If there is a release on the [Releases](https://github.com/rengler33/margin/releases) page, download its `.dmg`, open it, and drag Margin to Applications. It is a universal build, for Apple silicon and Intel.

The app is not signed with an Apple Developer ID or notarised, so macOS refuses to open a downloaded copy the first time. Either open **System Settings ▸ Privacy & Security** and choose **Open Anyway** next to the message about Margin, or clear the download flag:

```sh
xattr -dr com.apple.quarantine /Applications/Margin.app
```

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

### Releasing

Pushing a version tag builds the universal Mac `.dmg` on CI and attaches it to a draft release, which is published by hand from the Releases page:

```sh
git tag v0.2.0 && git push origin v0.2.0
```

The version in the file name comes from `src-tauri/tauri.conf.json`; change it there first. The workflow (`.github/workflows/release.yml`) can also be run from the Actions tab without a tag, which leaves the disk image as a build artifact.

### Layout

| Path | What |
|---|---|
| `crates/margin-core` | The engine. No UI dependencies: SQLite store, scanning, git, attribution, diffs, watcher. |
| `src-tauri` | The desktop shell: windows, menus, and commands that call into the engine. |
| `src` | The interface: Svelte 5 and CodeMirror 6. `src/lib/editor` is the editor proper, `review` the diff views, `threads` comment anchoring. |
| `design` | Mockups, the appearance proposals and the app icon source. |
| `docs` | The spec, the decisions log, and the screenshots above. |
| `scripts/headless-shot.sh` | Linux: run the real app in a headless GNOME session and screenshot it. |
| `scripts/e2e.sh`, `scripts/e2e/` | The end-to-end test and its inspector driver. |

Margin keeps its database in `~/Library/Application Support/Margin` (macOS) or the platform equivalent. Set `MARGIN_DATA_DIR` to use somewhere else while developing.
