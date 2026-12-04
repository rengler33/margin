# Margin

Mac-first Tauri 2 app for reading, editing and reviewing markdown specs written with AI. Read `docs/spec.md` before making product or architecture changes, and log new decisions in `docs/decisions.md`.

Non-negotiables:
- Never write anything into the user's project folder except the markdown file being edited.
- Editing must never reformat untouched markdown.
- Never label a change as AI-authored without a hook/MCP signal; otherwise "External".
- The design bar is native macOS quality; see `design/README.md`.

## Where things live

- `crates/margin-core` — the engine, with no UI dependencies. Product logic belongs here, with tests. `project.rs` (`reconcile`) is the only place a disk change becomes a revision and gets an author.
- `src-tauri` — windows, menus, and thin commands over the engine. No product logic.
- `src` — Svelte 5 + CodeMirror 6. `src/lib/editor/rawdoc.ts` is what keeps saves byte-exact; `preview.ts` is live preview (decorations only — it must never change the document).
- `src/lib/types.ts` mirrors `crates/margin-core/src/model.rs`; change them together. `src/lib/mock.ts` implements the same backend interface for the browser and needs the same changes.

## Working on it

- `cargo test --workspace`, `pnpm test`, `pnpm check` should all pass before committing.
- UI work: `pnpm dev` and open http://localhost:1420 (mock backend; `?view=welcome` for Welcome). Compare against `design/mockups`.
- The real shell on Linux, without opening a window on the desktop: `scripts/headless-shot.sh out.png <project>` after `cargo build -p margin` (uses the Vite dev server) or `pnpm tauri build --debug --no-bundle` (self-contained).
- macOS-only code (`#[cfg(target_os = "macos")]` in `src-tauri`) can't be compiled from Linux. Check API names against the Tauri source and say so when it hasn't been run on a Mac.
