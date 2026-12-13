# Margin — Code wrapping

> Status: Implemented · Last updated 2026-12-10

A long line in a code block wraps onto the next line, as it always has. Wrapping can be turned off. Then every line of code stays on one line, and a block wider than the column scrolls sideways.

## Turning it off and on

- **Aa**, at the foot of the right-hand panel, has **Long lines of code** with two choices, Wrap and Scroll.
- View ▸ Toggle Code Wrapping does the same, for when the panel is hidden.
- It is one setting for the app, kept with the other reading settings. It is still set after a relaunch, and Reset to defaults puts Wrap back.
- Changing it redraws the open document at once. The text you were looking at stays where it was in the window, though every block above it changes height.

## Where it applies

- Read and Edit. A review's redline and side-by-side views, and a past version opened from History, follow the setting too.
- Fenced blocks, indented blocks, the frontmatter, and a diagram's source while it is on show.
- Not Raw. Raw is the file as written and wraps every line, code or not.
- Not inline code, and not a table's source in Edit.

## Scrolling a block

- Scroll sideways with two fingers over the block, or hold shift and turn a mouse's wheel. Anywhere over the block will do, its padding and empty lines included.
- The block's lines move together. Its fences and its language label stay put.
- It stops where the longest line on screen ends, and at the start.
- A thin bar along the block's bottom edge shows how far it is scrolled. It is there while the block scrolls and fades about a second after, as a scroll bar does on macOS.
- Each block scrolls by itself and stays where it was left until another file is opened. Going to Raw and back keeps it. Turning wrapping on forgets it.
- The page never scrolls sideways. Prose wraps as before.
- A scroll that is more down than across is the page's, and the block stays still.

## In Edit

- The block follows the cursor. Typing past the edge, the arrow keys, Find and vim's motions (`$`, `0`, `w`) all bring the cursor back into view, with a little of the line beyond it.
- A click doesn't scroll the block. What was clicked is in view already.
- ⌘→ and End go to the end of the line, and ⌘← and Home to its start, however much of the line is in view. Home stops first where the code starts, after its indentation. With shift they select, and ⌘⌫ deletes back to the start of the line.
- A selection dragged past the block's edge scrolls the block, as it would in any text field.
- With vim keys, the block cursor moves with the block.
- The bar over a selection, with Comment on it, moves with the block.
- Going to a thread from the panel scrolls its block sideways to where the thread starts.

## What it does not do

- The bar can't be dragged. A mouse with no sideways wheel scrolls with shift.
- In Read, a selection dragged past the block's edge doesn't scroll the block. WebKit only does that for text that can be typed in. Click where the selection starts, scroll, and shift-click where it ends.
- A block doesn't bounce at its ends the way the page does.
- The two sides of a side-by-side review scroll separately.
- Stepping to the next change in a review scrolls the page to it, not the block. A change far along a long line can be off to the right.
- Code is cut off at the block's padding, with no fade to say there is more.
- How far a block scrolls is measured from the lines on screen. In a block taller than the window, a longer line further down adds to it when it comes into view.

## Stored

`wrapCode` in the `reading` setting, `true` or `false`. Missing reads as wrapping.

## How it is built

- CodeMirror wraps every line or none (`EditorView.lineWrapping`), and it stays on. `src/lib/editor/codescroll.ts` puts each line of code in a box of its own, a mark decoration round everything else on the line, and the stylesheet stops the box wrapping. The document is never changed. With wrapping on there are no boxes, and the page is what it was before this.
- The box is inside the line. A line that scrolled would cut off what is drawn beside it: the bar for a change since last read, and a review's.
- One box scrolls per line, so the file keeps the boxes of a block at the same place: on a wheel event, after the editor redraws a line, and when the browser scrolls one box by itself to follow a dragged selection.
- A short line has to scroll as far as the longest. Each box ends with a wide blank (`::after`), so any line can go as far as any other, and the file holds the block to where its longest line ends.
- CodeMirror takes the end of a line to be where the line meets the window's edge, since its lines wrap. `codeLineKeys` puts the line's real ends in front of that, for lines of code only.
- `codeWrap` is the setting inside the editor, set with the mode in `src/lib/editor/setup.ts`. `setCodeWrap` changes it under an open document.
- The styles are under "Code that scrolls" in `src/styles/editor.css`.
- `app.reading.wrapCode` is the setting, `ReadingSettings.svelte` has the control, and `src-tauri/src/menu.rs` the menu item. Nothing in the engine changes.
