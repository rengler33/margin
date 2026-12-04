# Design

The live mockups are on the [design canvas](https://claude.ai/artifact/5VnNyg47MxRQFhYGm592Kn) (private; share it from its Share menu).

`mockups/` holds a snapshot of each artboard's source (`.dc.html`, the canvas's component format). They're reference material, not app code.

| File | Screen |
|---|---|
| `Main.dc.html` | Main window — Read / Live / Source, sidebar, threads inspector |
| `Diff.dc.html` | Changes since last read — redline, dark |
| `SideBySide.dc.html` | Side-by-side diff |
| `Comment.dc.html` | New comment popover |
| `History.dc.html` | Full history window |
| `Welcome.dc.html` | Welcome / open a project |

## Visual language

The mockups above predate the "Glass" look (see `docs/decisions.md`, 2026-12-03) and still show the first palette; their layout is current. `proposals/appearance-directions.html` shows the three directions Glass was chosen from. The tokens in `src/styles/tokens.css` are the source of truth.

- Interface: system font (SF Pro), 13 px base. Neutral greys, no warm tint.
- Reading: user-selectable; default serif (New York on macOS, Newsreader elsewhere). Source: JetBrains Mono or the system mono.
- Accent: the system accent on macOS, system blue elsewhere. It marks the primary action, the selection, sidebar icons and unread; nothing else.
- Glass: whatever floats over the document (the sidebar panel, toolbar controls, the unread notice, the selection bar). Controls are capsules.
- Authors: You blue (`--you`), AI purple (`--ai`), External gray, Git = black diamond.
- Diffs: insertions green with underline, deletions red with strikethrough — never colour alone.
- No gradients; no black buttons; traffic lights sit inside the floating sidebar.
