# Margin

Mac-first Tauri 2 app for reading, editing and reviewing markdown specs written with AI. Specs are numbered in `docs/specs/`, in the order they were written (`001-v0.md` is the base). Read the relevant ones before making product or architecture changes, add a new spec with the next number for a new feature, and log new decisions in `docs/decisions.md`.

Non-negotiables:
- Never write anything into the user's project folder except the markdown file being edited.
- Editing must never reformat untouched markdown.
- Never label a change as AI-authored without a hook/MCP signal; otherwise "External".
- The design bar is native macOS quality; see `design/README.md`.

## Where things live

- `crates/margin-core` — the engine, with no UI dependencies. Product logic belongs here, with tests. `project.rs` (`reconcile`) is the only place a disk change becomes a revision and gets an author; `history.rs` is diffs, the timeline and keep / revert / restore; `threads.rs` stores comment threads.
- Sending threads to an agent (spec 002) is in the engine too: `runs.rs` is the queue and Margin's sessions, `agents/` holds the port and one adapter per agent (pure translation; `agents/fake.rs` drives the tests), `cli.rs` is the `margin` command agents answer through, `prompt.rs` is what they are told. An agent's edit becomes AI-authored only in `project.rs`, from its hook's report.
- `src-tauri` — windows, menus, and thin commands over the engine. No product logic. It also holds what only an OS can do for the engine: `process.rs` (spawning an agent's tool), `environment.rs` (the login shell's `PATH`).
- `src` — Svelte 5 + CodeMirror 6. `src/lib/editor/rawdoc.ts` is what keeps saves byte-exact; `preview.ts` is live preview (decorations only — it must never change the document). `vim.ts` is the only file that touches the vim package (spec 009), and `mermaid.ts` the only one that touches mermaid (spec 010). `codescroll.ts` scrolls a code block sideways when code wrapping is off (spec 011). `fold.ts` collapses the section under a heading (spec 012); the main editor has it and the review views don't. `tableedit.ts` is typing into a drawn table in Edit (spec 013), and `src/lib/markdown/table.ts` the changes it makes to a table's source, each the smallest that does the job. `src/lib/review` builds the diff views; `src/lib/threads/anchor.ts` re-finds a thread's text after edits.
- `src/lib/types.ts` mirrors `crates/margin-core/src/model.rs`; change them together. `src/lib/mock.ts` implements the same backend interface for the browser and needs the same changes.

## Working on it

- `cargo test --workspace`, `pnpm test`, `pnpm check` should all pass before committing.
- No test needs an agent installed. To check an adapter against the real Claude Code (signed in; costs a few cents): `cargo test -p margin --test agent_run -- --ignored --nocapture`.
- For anything that crosses the bridge or touches the shell, also run `pnpm e2e` (Linux) after `pnpm tauri build --debug --no-bundle`. It drives the real app; extend `scripts/e2e/smoke.mjs` when adding a user-facing flow.
- UI work: `pnpm dev` and open http://localhost:1420 (mock backend; `?view=welcome` for Welcome). Compare against `design/mockups`.
- `docs/examples/` has two documents with every kind of markdown and diagram the editor draws, and the cases it leaves alone. Open them after changing how anything is drawn.
- The real shell on Linux, without opening a window on the desktop: `scripts/headless-shot.sh out.png <project>` after `cargo build -p margin` (uses the Vite dev server) or `pnpm tauri build --debug --no-bundle` (self-contained).
- Startup time: `MARGIN_TRACE=1 <binary> <project>` prints each stage. Keep `font-family` lists short (see `src/styles/tokens.css`): on Linux every family named costs a lookup per size and weight.
- macOS-only code (`#[cfg(target_os = "macos")]` in `src-tauri`) can't be compiled from Linux. Check API names against the Tauri source and say so when it hasn't been run on a Mac.
