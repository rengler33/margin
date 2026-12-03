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

- Interface: system font (SF Pro), 13 px base.
- Reading: user-selectable; default serif (Newsreader in mockups). Source: JetBrains Mono.
- Authors: You `#0A64D8` (blue), AI `#D9730D` / text `#B54708` (orange), External `#8E8E93` (gray), Git = black diamond.
- Diffs: insertions green with underline, deletions red with strikethrough — never colour alone.
- One accent (blue); no gradients; native segmented controls and traffic lights.
