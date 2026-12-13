# Margin — Collapsing sections

> Status: Implemented · Last updated 2026-12-11

A heading can be collapsed. Everything under it is then hidden, down to the next heading of the same level or above, and the heading is left to stand for it. It works in Read, Edit and Raw, and what is collapsed in one is collapsed in the others.

## What collapses

- A heading with something under it, written with `#` or underlined with `===` or `---`.
- Its section runs to the last line before the next heading of its level or above, or to the end of the file. The headings inside it go with it.
- The blank lines after the section stay, so a collapsed heading is as far from the next one as any two headings are.
- A heading inside a quote or a list item doesn't collapse. It is part of the quote or the item.
- A heading with nothing under it has no arrow.

## The arrow and the mark

- An arrow sits in the margin beside a heading while the pointer is on the heading's line. It points down. Click it and the section collapses.
- A collapsed heading keeps its arrow, pointing right, and has a small mark with three dots after its text. Clicking either one expands the section. The mark's tooltip says how many lines are hidden.
- Neither click moves the cursor or takes the keyboard away from where it was.
- In Raw the arrow is between the line numbers and the text, and the line numbers skip the hidden lines.

## The menu and the keys

View has four items.

- **Collapse Section**, ⌥⌘[, collapses the section being read. That is the innermost open section round the cursor, or round the middle of the window when the cursor is out of view. Pressed again, it collapses the section that one is part of.
- **Expand Section**, ⌥⌘], expands the collapsed section whose heading the cursor is on.
- **Collapse All Sections** leaves the document as its outline. A title with the whole document under it is left open, and the sections under it collapse. Sections collapsed inside those stay collapsed, and are found that way when one is opened.
- **Expand All Sections** opens everything.

Collapse All and Expand All keep what was being read where it was in the window. When that text is now hidden, its heading goes there.

With vim keys on (spec 009), `zc` collapses, `zo` expands, `za` does whichever applies, `zM` collapses all and `zR` expands all.

## The cursor

The cursor is never in hidden text.

- Collapsing a section with the cursor in it puts the cursor at the end of the heading.
- The arrow keys step over a collapsed section. Down from the heading goes to the first line after it, and right from the end of the heading does too. With shift held the selection reaches across, and it takes in the hidden text.
- Vim's `j` and `k` step over it the same way.
- A click past the end of a collapsed heading puts the cursor at the end of the heading. What is typed there is part of the heading.
- Select All, and a selection that covers the section from outside, leave it collapsed. Copying such a selection copies the hidden text with the rest.

## What opens a section

- Find, when the match is in hidden text.
- Going to a thread from the panel, when the thread's text is hidden. Only the sections that hide it open.
- Undo and redo, when what they change is hidden.
- Any other move that puts the cursor inside, such as vim's `w`, `}` and `/`.
- Return at the end of a collapsed heading. The new line would otherwise be hidden as it was typed.
- A key that deletes into the hidden text, such as Delete at the end of the heading.

What an agent writes under a collapsed heading doesn't open it. The section stays collapsed with the new text inside.

## Changes and the heading

- A collapsed heading has the bar for changed lines beside it when any line it hides has changed since last read. Without that, nothing would say the section had changed.
- A collapsed heading follows its line. Text added above it, or a `#` more at its start, leaves it collapsed.
- A line that stops being a heading stops hiding anything. So does a heading whose line is deleted.

## Switching between Read, Edit and Raw

The cursor's line stays at the same height in the window, as it does without anything collapsed (spec 001). Collapsed sections above it take the same lines out of all three.

## Kept between visits

- What is collapsed is kept for each file, and is there again when the file is reopened or the app relaunched.
- A heading is remembered by its line as written, and by which one it is among headings that say the same. A heading renamed outside Margin while its file was closed comes back expanded.

## Where it applies

- The document in the main window, in Read, Edit and Raw.
- Not a review's redline or side-by-side views, and not a past version opened from History. A change there must never be out of sight.

## What it does not do

- Code blocks, lists and quotes don't collapse. Only sections under headings do.
- A collapsed heading doesn't say that it hides threads. The threads are still in the panel, and going to one opens the section.
- Matches from Find aren't counted on a collapsed heading. Stepping to one opens its section.
- What is collapsed isn't shared between two Macs, and isn't part of a project's history.
- There is no collapse to a chosen level, such as "show headings down to level 2".

## Stored

`margin:folds:<file id>` in the web view's storage, a list of `[line, nth]` pairs. A file with nothing collapsed has no entry.

## How it is built

- `src/lib/editor/fold.ts` is all of it. A state field keeps which headings are collapsed, as where their lines start, and follows them through edits. What each one hides is worked out from the syntax tree each time the document or the tree changes. Nothing is stored about the hidden range, which is why new text under a collapsed heading is hidden with the rest.
- The hidden lines are one block decoration of no height, from the line after the heading to the section's end. The mark is a widget after the heading's text and the arrow a widget before it. The document is never changed, and a save is byte for byte what it would have been.
- The block is ahead of the other decorations, so a table or a diagram that starts a hidden section is not drawn in its place.
- A transaction filter moves the cursor past hidden text for the arrow keys. Everything else that lands inside opens the section, in the field's update.
- The extension is given to the main editor by `Editor.svelte`, not put in the extensions the review views share.
- `src/lib/folds.ts` reads and writes the stored list. `Editor.svelte` restores it when a file opens and writes it when the set changes.
- Vim has no fold keys of its own in the package. `vim.ts` defines the five `z` keys and passes them through a facet that `fold.ts` answers, so `vim.ts` is still the only file that touches the package.
- `placeOf`, `scrollTo` and `settle` in `setup.ts`, which keep the place across a mode switch, are what keep it across Collapse All and Expand All.
- The styles are under "Collapsing sections" in `src/styles/editor.css`. Raw's text starts 26px from the line numbers where it was 20px, to make room for the arrow, and the bar for a changed line moved out with it.
- `src-tauri/src/menu.rs` has the four menu items. Nothing in the engine changes.
