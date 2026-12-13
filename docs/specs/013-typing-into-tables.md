# Margin — Typing into tables

> Status: Implemented · Last updated 2026-12-12

In Edit a table stays drawn, and you type into its cells where they stand. Rows and columns are added and taken out from a menu beside the table. The markdown is still there in Raw, and only what you changed is rewritten.

Before this, Edit showed a table's source as soon as the cursor touched it. A click on a cell put the cursor at one end of the table, not in the cell. The arrow keys, and `j` and `k` with vim keys, stepped over the whole table. Changing a table meant keeping the pipes right by hand.

## Cells

- Click a cell and the caret is at the letter you clicked. Drag from there and you select.
- The cell you are in has a ring round it in the accent. It shows its markdown while you are in it, so the stars round bold text are there to edit, as they are on a line in Edit. It is drawn again when you leave.
- What you type is written to the file a letter at a time. It is saved, undone with ⌘Z and tracked as any other typing is.
- A cell is one line. Pasted text loses its line breaks. A pipe you type is written `\|`, because a bare pipe would end the cell.
- A selection inside a cell brings up the usual bar, with Bold, Italic, Code, Link and Comment.
- ⌘A selects the cell's text.

## Moving

- **Tab** goes to the next cell and **⇧Tab** to the one before, with its text selected. Tab in the last cell adds a row.
- **Return** goes to the cell below. Under the last row it adds one.
- **↑ and ↓** go through the lines of a cell that wraps, then to the row above or below. Past the first or last row they leave the table for the line beside it.
- **← and →** go to the cell before or after once the caret is at the end of the text.
- From the line above or below a table, the arrow keys go into it.

## Rows and columns

While the cursor is in a cell, two small handles show beside the table. The one on the left is for the cursor's row, and the one above is for its column. Each opens a menu.

- **Row:** Add Row Above, Add Row Below, Delete Row. The header row can't be deleted, and nothing can go above it.
- **Column:** Add Column Before, Add Column After, Align Left, Align Center, Align Right, Delete Column. The way the column is aligned now is ticked, and choosing it again takes the alignment off. A table keeps at least one column.

The cursor goes to the new row or column, and you can type at once. One undo takes the change back.

In a table longer than the window, the column's handle sits over the cursor's row.

## What is written to the file

Each change is the smallest that does the job.

- Typing changes the cell's text and nothing else on its row. The spaces round the text stay.
- Where the pipes of a column line up in every row, they are kept lined up while what you type fits. When it doesn't fit, that row grows and the others are left alone.
- A new row is written like the row of dashes, with spaces for the dashes. In a table whose pipes line up it lines up too.
- A new column is `---` in the row of dashes, or ` --- ` if the column beside it is written that way.
- Alignment is the colons in the dashes. The dashes stay as wide as they were.
- A row with fewer cells than the header gets the missing ones when you type into one of them.

Margin never realigns a whole table. That would rewrite rows you didn't touch.

## When the source shows

- A selection that takes in more than the inside of one cell shows the table's source, as before. A drag from a line into the table does it, and so does ⇧↓ from the line above.
- A table you are writing by hand stays as source until the cursor leaves it. It becomes a table part of the way through its row of dashes, and the rest of the dashes shouldn't be typed into a cell.
- Raw is the source, always.

## With vim keys

- In normal mode the cursor's cell is marked, filled as well as ringed. Vim's block cursor isn't drawn in a table.
- `h`, `j`, `k` and `l` and the arrow keys go between cells. `j` and `k` go into a table from the line beside it and out past its first and last rows. `h` and `l` stop at the ends of a row.
- `i` types where the cursor is, which is the start of the cell after `h`, `j`, `k` or `l`. `I` types at the start and `a` or `A` at the end. `o` and `O` add a row below or above and type in it.
- `Esc` goes back to normal mode with the cell still marked.
- In insert mode Tab, Return and the arrow keys do what they do without vim.
- A click marks the cell in normal mode. A double click types into it.
- Every other key is vim's own and acts on the source the cell is drawn from. `dd` deletes the row, `yy` and `p` copy it, `u` undoes. `v` selects, which shows the source.
- With a count or an operator `j` and `k` are vim's, and still step over a table. `3j` and `dj` do.
- Vim's own insert-mode keys, ⌃W among them, do nothing in a cell.

## Read and review

Read is as it was. A table's text is selected and commented on, and nothing is typed. The documents in a review are read-only.

## How it is built

- `src/lib/markdown/table.ts` is a table as it is written and the changes that edit one. They set a cell, add or take out a row or a column, and align. Pure functions over text, with tests.
- `src/lib/editor/tableedit.ts` is the rest. CodeMirror takes a drawn table for one thing and can't show a caret in it. So the cursor's cell is an editable of its own inside the table, and this file keeps it in step with the document. Each input there is an ordinary transaction, and the caret there is the document's selection. `reconcile` runs after every update and makes the page match the state.
- `src/lib/editor/widgets.ts` opens and closes the cell (`editCell`, `closeCell`) and redraws a table in place while one of its cells is typed into.
- `src/lib/editor/preview.ts` decides when a table shows its source (`tableShowsSource`). `tableEditing` is the facet that says tables are typed into as drawn.
- `src/lib/editor/setup.ts` adds `tableEditor` in Edit. `hasKeyboard` counts a cell as the document.
- `src/lib/editor/vim.ts` gained `vimIdle` and `modeHandler`.
- `src/lib/components/TableMenu.svelte` is the menu, shown by `Editor.svelte`.
- The styles are under "Typing into a table" in `src/styles/editor.css`.
- Nothing in the engine changes.

## Not in this

- Moving a row or a column.
- Selecting several cells, or copying and pasting a block of them.
- A line break inside a cell.
- A right-click menu. The handles are the way to the menus.
- Making a table from nothing with a command. Type one as markdown and it becomes a table.
- The bar for changed lines and matches from Find still don't show on a drawn table. Find does select its match in the cell.
