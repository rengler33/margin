# Margin

Mac-first Tauri 2 app for reading, editing and reviewing markdown specs written with AI. Read `docs/spec.md` before making product or architecture changes, and log new decisions in `docs/decisions.md`.

Non-negotiables:
- Never write anything into the user's project folder except the markdown file being edited.
- Editing must never reformat untouched markdown.
- Never label a change as AI-authored without a hook/MCP signal; otherwise "External".
- The design bar is native macOS quality; see `design/README.md`.
