# Margin — Vim mode

> Status: Implemented · Last updated 2026-12-11

Edit and Raw can take vim's keys. It is off until you turn it on, and Margin remembers that you did.

The keys are not Margin's own. They come from `@replit/codemirror-vim`, the vim mode CodeMirror 5 had, carried over to CodeMirror 6. Margin adds a setting, a button, and the few changes below that make it sit well in a prose editor.

## Turning it on

- A button marked `vim` sits at the foot of the right-hand panel, to the left of the colours and **Aa**. It is in the accent while vim mode is on.
- Edit ▸ Toggle Vim Mode does the same, for when the panel is hidden or no file is open.
- It is one setting for the app, like the reading font. Every window has it, and it is still on after a relaunch.
- Turning it on or off changes the open document at once. The text, the cursor and the undo history stay as they were.

## Where it applies

- Edit and Raw. Read has nothing to type into, so it has no vim keys, no block cursor, and selects as it always did.
- The documents shown in a review are read-only and have none either.
- A document starts in normal mode. Going between Edit and Raw keeps the mode vim was in. Coming back from Read, or opening another file, starts in normal mode again.

## What you get

What the package gives. In short:

- Motions, counts, operators and text objects: `w`, `3j`, `dw`, `ci"`, `dap`, `.` to repeat.
- Insert, visual, visual line and visual block (`v`, `V`, `⌃V`), and replace (`R`).
- Registers, marks and macros (`"ayy`, `ma`, `qa`).
- `/` and `?` to search, with `n` and `N`. `:` for commands, among them `:s`, `:g`, `:noh`, `:map` and `:w`.
- `u` and `⌃R` undo and redo through the same history as ⌘Z.

Every ⌘ shortcut works as before, in any mode. In insert mode the keys that aren't vim's go to the editor as usual.

## What Margin changes

- **`j` and `k` go by lines as drawn.** A paragraph is one long line of the file, wrapped. Vim's `j` would jump a paragraph at a time, so `j`, `k` and the arrow keys do what `gj` and `gk` do. After an operator they still mean lines of the file, and `dj` deletes two of them.
- **`:w` saves now.** The document saves itself after a pause as it always does. `:w` is ⌘S.
- **The cursor is a block in the accent colour** with the letter under it in white, and it doesn't blink. In insert mode it is the usual caret.
- **A visual selection is drawn as any selection is**, and brings up the same bar, with Comment on it. A selection made with the pointer puts vim in visual mode.
- **Link on that bar leaves you in insert mode**, because the next thing typed is the address.
- **`:` and `/` are typed on a line under the document**, in the monospaced face. Errors show there too.
- **`zc`, `zo`, `za`, `zM` and `zR` collapse and expand sections** (spec 012). The package has no fold keys, so these are Margin's. `j` and `k` step over a collapsed section, and a move that lands inside one opens it.
- **A key pressed after a click outside the document still reaches vim.** In WebKit such a click takes focus from the document but leaves the caret in it, and vim would have missed the key.

## In Edit

Edit hides markdown syntax until the cursor touches it. That works the same with vim's cursor. Move onto a heading and its `#` shows. Move into bold text and the asterisks show.

A table stays drawn, and its cells are the cursor: `h`, `j`, `k` and `l` go between them, and `i` types into one. The keys are in [`013-typing-into-tables.md`](013-typing-into-tables.md).

## Stored

One setting, `vim`, `true` or `false`. Missing reads as off.

## How it is built

- `src/lib/editor/vim.ts` holds everything that touches the package: the extension, the `j` and `k` mappings, `:w`, the `z` keys, and the marks for the other columns of a block selection.
- `src/lib/editor/setup.ts` puts vim in the same compartment as the mode, since Read has none. `setVim` turns it on and off in an open editor. `strayKeys` passes on the keys WebKit sends to the page, and leaves them alone while a table's cell is typed into.
- `vimIdle` and `modeHandler` in `vim.ts` are what `tableedit.ts` knows of vim: whether a count or an operator is waiting, and when the mode changes.
- The styles are under "Vim keys" in `src/styles/editor.css`.
- `app.vim` is the setting, and `InspectorPanel.svelte` has the button.
- Nothing in the engine changes. Vim's edits are ordinary CodeMirror transactions, so saving, history and byte-exact output treat them as typing.

## Known differences from vim

- A change that ends in typing takes two undos. `cw`, a new word, `Esc`, then `u` takes out the new word, and a second `u` brings back the old one. CodeMirror's history keeps the two apart.
- Yank and paste use vim's registers. The system clipboard is ⌘C and ⌘V, or the `"+` register.
- There is no line saying which mode you are in. The cursor's shape says it.

## Not in this

A `.vimrc` or any way to keep your own mappings between launches. Relative line numbers. A mode indicator. Other key schemes.
