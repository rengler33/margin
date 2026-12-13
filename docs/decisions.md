# Decisions

A running log of product and architecture decisions. Newest first.

## 2026-12-12 — typing into tables

- **In Edit a table stays drawn and its cells are typed into where they stand** (spec 013). The owner found Edit clumsy for tables. A click landed at one end of the table's source, `j` stepped over the whole table, and the pipes had to be kept right by hand. The owner suggested cells you type in and a way to add rows and columns, with Raw for anyone who wants the source. Everything below is my call.
- **The cursor's cell is an editable of its own, kept in step with the document.** CodeMirror takes a drawn table for one thing and can't show a caret in it. Every letter typed in the cell is an ordinary transaction, so saving, undo, threads and the other modes need to know nothing about it. The other way was to write the cell back when it is left. Then a mode switch, a save or an agent's edit could each lose what was typed.
- **Only what was changed is rewritten.** Typing changes one cell's text. Where a column's pipes line up they are kept lined up while the text fits, and when it doesn't that row grows alone. Margin never realigns a table, because that rewrites rows nobody touched and every one of them would show as changed in a review.
- **The open cell shows its markdown.** Edit shows the syntax of the line being edited, and a cell is the same. The other cells stay drawn.
- **Rows and columns are added from handles beside the table**, one for the cursor's row and one for its column, as Notes has. There is no right-click menu, which is the browser's and has spelling in it.
- **Tab and Return move as in a spreadsheet, and add a row at the end.** A cell is one line in markdown, so Return has nothing else to do.
- **With vim keys the cell is the cursor in normal mode and typed into in insert mode.** `h`, `j`, `k` and `l` go between cells. The keys Margin doesn't take over are vim's and act on the source, so `dd` deletes a row.
- **A table being written by hand stays as source until the cursor leaves it.** It becomes a table part of the way through its row of dashes. Found when I typed one.
- **A selection across cells still shows the source**, as it did. So does vim's visual mode.
- **A press on a cell isn't left to the browser.** The text pressed is gone once the cell shows its source, and WebKit then put no caret anywhere. Margin puts the caret at the letter pressed and selects as the pointer is dragged.
- **⌘A in a cell selects the cell.** Left alone, WebKit selected the whole document from inside the cell, and the next key deleted it.
- **Going between Read and Edit keeps a table's row exactly where it was.** The place was measured to the text in a cell, which sits lower than the cell and moves when the cell is opened. It is measured to the cell now.
- **Not done:** moving rows and columns, selecting several cells, a line break in a cell, a command that makes a new table. The bar for changed lines still doesn't show on a drawn table.
- Seen in headless WebKit against the mock: clicks on plain, bold, code and highlighted text, drags, typing, pipes, paste, undo and redo, Tab, Return and the arrows, the menus, a table of sixty rows, tables in a list and a quote, comments from a cell, Find, the three modes, dark, and vim's keys. In the app on a Mac a script in the page did the same as the e2e check and more: a press on a cell, typing, a pipe, undo, Tab, a new row, a new column from the menu, and the file on disk afterwards. A real pointer and keyboard haven't been tried there. The e2e check types in a cell now, but it runs on Linux and I haven't run it.

## 2026-12-11 — collapsing sections

- **The section under a heading can be collapsed, in Read, Edit and Raw** (spec 012), at the owner's request. The owner asked for that and for the cursor to keep its place between the three. Everything below is my call.
- **What is kept is which headings are collapsed, not what they hide.** The hidden range is worked out from the headings each time the document changes. CodeMirror's own folding keeps ranges, and a range doesn't grow when an agent writes at its end, so new text would have shown under a collapsed heading. It also has no notion of a line that stops being a heading.
- **The hidden lines are a block of no height under the heading, and the mark for them is after the heading's text.** The first version replaced the text in the line, from the heading's end. Then the end of the heading's line was the end of the hidden text. Vim's `j` onto the heading from a column further right landed there and the section opened. A click past the mark did the same.
- **The arrow keys step over a collapsed section, and every other way in opens it.** Find, undo, a thread from the panel and vim's `w` all go to a place, and a place that can't be seen is no use. Vim itself opens a fold for a sideways move and not for `j` and `k`, so this matches it.
- **The reader's own change to hidden text opens the section. An agent's doesn't.** Undo that changed text out of sight would look like nothing happened. An agent's edit is reported by the bar beside the heading, and opening sections under the reader while they read would move the page.
- **A collapsed heading has the bar for changed lines when anything it hides has changed.** Otherwise collapsing would hide the one thing the app is for.
- **Only a heading that stands by itself collapses.** One inside a quote or a list item belongs to that block, and hiding half a quote would leave its other half looking like a different quote.
- **The blank lines after a section stay.** A collapsed heading is then spaced from the next as headings are, and an outline of collapsed headings reads as a list and not as a wall.
- **Collapse All looks past a lone title.** Most specs are one `#` with everything under it. Collapsing that leaves one line, which nobody wants from the command.
- **Collapse Section takes the innermost open section, then its parent on the next press.** One key walks outward, and no second command is needed for "collapse the parent".
- **The keys are ⌥⌘[ and ⌥⌘], which VS Code uses.** Collapse All and Expand All have menu items and no keys. With vim keys on, `zc`, `zo`, `za`, `zM` and `zR` do the same. The package has no fold keys, so `vim.ts` defines them.
- **The arrow shows on hover, in the margin, and takes no room in the line.** A page of headings with an arrow beside each would be noisier than the feature is worth. A collapsed heading keeps its arrow, since that is how it opens.
- **Clicking the arrow or the mark doesn't move the cursor.** It is a control beside the text, not a place in it.
- **Kept per file in the web view's storage**, beside the file a project opens at. It is how a window is arranged, and nothing the engine or a project's history needs. A heading is found again by its line as written and which of its namesakes it is, since positions don't survive an agent rewriting the file while it is closed.
- **Not in a review or a past version.** A change must never be out of sight there, and those views are read once.
- **Raw's margin is arranged differently.** The text starts 26px from the line numbers where it was 20px, to make room for the arrow, and the bar for a changed line sits 4px from the numbers where it was 8px. This shows with nothing collapsed.
- **Not done:** collapsing code blocks, lists or quotes, collapsing to a chosen level, and a count of the threads a collapsed heading hides.
- Seen in headless WebKit against the mock, light and dark: the cursor's line through all three modes with sections collapsed above it (within 1.5px), the arrow keys, End, a click past the mark, ⌥⌘[ and ⌥⌘], the vim keys, Find, a thread from the panel, the bars for changed lines, a reload, and that the review views draw no arrows. A collapsed heading near the top of a document moves about 20px going into Raw, because Raw's lines are shorter and the page can't scroll above its top. That happens with nothing collapsed too. In the app on a Mac, with a script run in its web view: the arrow, the four commands sent as the menu sends them, the cursor's line through the three modes with two sections collapsed above it (within 1.5px), and the collapsed sections there again after a relaunch. The app starts with the new menu items, but nobody has chosen one or pressed its keys. The e2e check has collapsing in it now. I ran its steps against the mock, where they pass, but the check itself runs on Linux and I haven't run it.

## 2026-12-10 — code that scrolls instead of wrapping

- **Long lines of code can be told not to wrap, in Read and Edit** (spec 011), at the owner's request. The block then scrolls sideways. Wrapping stays the default. Everything below is my call.
- **It is a reading setting**, under Aa as "Long lines of code", with View ▸ Toggle Code Wrapping beside it. It is about how the page is set, like the line width, and Reset to defaults covers it. The menu item has no shortcut.
- **Raw is left alone.** Raw wraps the whole file and has no code blocks to speak of. The owner asked for Read and Edit.
- **Each line of code gets a box inside its line, and the boxes of a block are scrolled together.** CodeMirror draws a document as one element per line and wraps all of them or none, so a block has no element of its own to scroll. The other way was to draw a code block as a widget, as a table is drawn. That would have taken comments, Find and the change bars off code, and Edit would still have needed the lines.
- **The box is inside the line, not the line itself.** A line that scrolls cuts off what is drawn beside it, and the bar for changed lines is drawn beside it.
- **With wrapping on, nothing is added to the page.** The boxes exist only while the setting is off, so the default draws exactly as it did.
- **The wheel is read by Margin, not left to the browser.** A box the browser scrolls by itself moves one line, a frame ahead of the others. The cost is that a block doesn't bounce at its ends.
- **The block has one bar of its own, shown while it scrolls.** The boxes can't use the system's scroll bar, which would be one per line. It can't be dragged. I left that out to keep this small, and it is the first thing to add if a mouse turns out to need it.
- **⌘←, ⌘→, Home, End and ⌘⌫ are given the line's real ends on a line of code.** CodeMirror's own stop at the window's edge, because it believes the line wraps there. Without this ⌘→ went about a screen along the line each time.
- **A click never scrolls a block.** The block follows the cursor when a key or Find moves it, and a move under the pointer would be a surprise.
- **Not done:** dragging the bar, and scrolling a block by dragging a selection past its edge in Read. WebKit does the second by itself in Edit and not in Read, where the text can't be typed in. Shift-click after scrolling selects the same stretch.
- Seen in headless WebKit against the mock: Read, Edit, both review views, vim's cursor, the selection bar, Find, going to a thread, the change bars, and switching modes with a block scrolled. Wheel events were made up by the test driver. Not tried in the app on a Mac, so a real trackpad's momentum is unseen. The e2e check for the setting runs on Linux and I haven't run it.

## 2026-12-10 — selecting text in a table

- **In Read, the text of a table is selected and commented on like the text of a line**, at the owner's request. Before, a drag inside a table selected nothing or the whole table. CodeMirror takes a drawn table for one thing and knows no place in it but its two ends.
- **The browser selects the text, and Margin works out which stretch of the source that is.** Each piece of text in a drawn table remembers where in the table's source it came from (`widgets.ts`), and the selection is read from the page, not from CodeMirror (`pageSelection` in `preview.ts`). My call. The other way was to build a table out of the document's own lines, which would have given up the column widths settled on 8 December.
- **A table takes focus while its text is being selected.** CodeMirror puts the page's selection back where its own is every time it draws, and a scroll is enough to make it draw. It leaves the page's selection alone while something inside the document has focus. The table has no focus ring and Tab doesn't stop on it.
- **A thread's highlight shows on a drawn table**, in Read and in Edit. Spec 010 said it didn't. The draft highlight while a comment is being written shows there too.
- **A click in a table in Read puts the cursor in that cell**, so Edit opens with the cursor there. It used to go to the start of the table.
- **Copying a selection in a table copies the markdown it covers**, pipes included, as copying does anywhere else in Read.
- **Going to a thread scrolls to its row.** CodeMirror knows where the table is and no more. In a table of sixty rows it centred the table and the row was off screen. Switching between Read and Edit keeps the row in place for the same reason.
- **Review tables are the same.** Text in a table in the redline or side by side can be selected and copied.
- **An empty cell keeps its column.** Found on the way. `| a |  | c |` drew `c` in the second column, because an empty cell has no node in the syntax tree.
- **Not done:** a drag that starts outside a table and ends inside one still takes the whole table, since CodeMirror runs that drag. One that starts inside and leaves is exact. A selection in a table is dropped if focus goes elsewhere and the document then redraws, where a selection in a line would stay. The bar for changed lines and matches from Find still don't show on a drawn table. Edit is unchanged, and a click on a table there shows its source.
- Seen in headless WebKit against the mock: drags, double and shift clicks, a comment on part of the third row, copying, a table of sixty rows, tables inside a list and a quote, Edit, and both review views. Not tried in the app on a Mac. The e2e check has a table in it now, but it runs on Linux and I haven't run it.

## 2026-12-09 — diagrams

- **A fenced block marked `mermaid` is drawn as a diagram in Read and Edit** (spec 010), at the owner's request. Spec 001 had it as post-v0. The drawing is the `mermaid` package's, 12.4.1. Everything below is my call; the owner asked for diagrams and left the rest open.
- **The package is fetched when the first diagram is on show.** It adds about 5.5 MB and 77 files to the built frontend, which was 2.9 MB. None of it is in the first load: opening a document without diagrams in the built app's bundle requested no part of it.
- **In Edit the source shows where the cursor is, with the diagram under it.** Every other block shows its source in place of its rendering. A diagram can't be written blind, so the drawing stays, and redraws a quarter of a second after the typing stops. While the source doesn't parse, the last drawing stays dimmed and the reason sits between the two.
- **A changed diagram in a review shows its source, marked, with the current diagram under it.** What changed is text, and a picture of the new diagram alone would hide which line. The redline draws from the source without what is struck out. Side by side, each side draws its own. Whether a change touches a diagram is asked of the change's extent, not its marks, since a blank line put in has none.
- **Drawn in the window's own colours, with `theme: "base"`.** Mermaid's stock themes sit badly on the page and have no dark form that matches. The colours are read from the tokens as the browser resolves them, flattened over the page, because the package works its palette out from hex and many tokens are see-through. Appearance and theme changes redraw.
- **The interface's sans-serif at 14 px, not the reading font.** The package measures labels in the face it is told, so there has to be one, and a diagram reads as a figure beside the text.
- **Eight colours in a fixed order for pies, git graphs and the like**, stepped separately for light and dark. I ran both sets through a palette check for colour-blind separation of neighbours and for contrast with the page. Both pass. On the light page four of them (orange, aqua, yellow, pink) are under 3:1 against white, which is acceptable only where the diagram also labels them, as a pie does.
- **`look: "classic"`, boxes as wide as their labels, corners rounded 6 px.** The package's default for a flowchart is its "neo" look with boxes at least 120 px wide. Side by side the classic one was the quieter, and narrow boxes fit a column of text.
- **A wide diagram runs past the column of text**, up to the pane's gutters, before it is scaled down. Scaling shrinks the labels, and the column is narrower than most flowcharts.
- **`securityLevel: "strict"`, and links' addresses are removed.** A spec may come from anywhere. Following a link would also take the window away from the app.
- **A fence that shares its line with a list marker is not drawn.** Replaced by a drawing, the marker would go with it.
- **Four functions the package calls are supplied where WebKit lacks them** (`fillIn`): `structuredClone`, `Object.hasOwn` and `at` came with macOS 12.3, `Object.groupBy` with 14.4, and the app says it runs on 12.0. Without them a diagram there shows its source and an error.
- **A diagram opens by itself over the window to be read closer**, at the owner's request for zoom. How is my call. I chose a viewer over zooming in place because a pinch on the page would fight the page's own scrolling, and a diagram enlarged in place has nowhere to go but over the text. The button shows on hover in the diagram's corner. A click on the diagram already means something in Edit (it puts the cursor in the source), so the click was not available.
- **The viewer zooms by resizing the drawing inside a scrolling box, not with a transform.** Scrolling is then the system's, with momentum, and labels stay sharp. Mermaid's flowchart labels are HTML inside the SVG, which WebKit has drawn in the wrong place under transforms before.
- **It opens with all of the diagram in view, a small one at up to twice its size.** Opened at 100%, a small diagram would look the same as on the page and the button would seem to do nothing.
- **A theme a diagram asks for is not used; colours it gives its own boxes are.** The first is how the package treats the colours it is given at the start: they go over whichever theme is named. I left it, since a stock theme on the dark page is what drawing in the window's colours was for. I had written in the spec that a diagram's own theme was honoured without trying it; writing the example files showed it wasn't, and the spec now says what happens.
- **Text on a box the diagram coloured is kept readable.** `style A fill:#d3f9d8` says nothing about the text, which stays the page's: pale, on the dark page, on a pale box. Agents write that line often. Where the text would be under 4.5:1 on its box and the box doesn't say its own text colour, a rule is added to the drawing that sets it in dark ink or white, whichever reads better (`legible` in `mermaid.ts`). Flowcharts, state diagrams and class diagrams, which share how a box is built; other kinds are untouched.
- **Not done:** indenting a diagram with its list, the changed-lines bar and thread highlights on a drawn diagram, Font Awesome icons in labels. Listed in the spec.
- Seen in headless WebKit against the mock, light and dark: thirteen kinds of diagram, a block that doesn't parse, typing in Edit, the redline and side by side. The built bundle was served with the app's content security policy and drew the same, and again with the four functions deleted first. The viewer was driven the same way: its buttons, keys, dragging, and wheel events made up with Control held, opened from Read, from Edit and from a review. A real pinch on a trackpad can't be made there, so `gesturechange` is covered by a unit test with a made-up event and nothing else. Not tried in the app on a Mac or on an older macOS. The e2e check has a diagram in it now, but it runs on Linux and I haven't run it.

## 2026-12-09 — documents with many changes

- **Two versions of a document are compared by line first, then by character inside the lines that differ.** The owner reported a second or two of lag when reviewing a document with about fifty changes. The bars beside changed lines came from a character-by-character comparison of the whole last-read text with the whole current text, and that takes time in proportion to the document's length times how much of it differs. It ran when the file opened, after every keep and revert, on leaving a review, and whenever an agent finished. On a test document of 176,000 characters with 90 changes it stopped the window for 8.2 seconds in headless WebKit. The engine was never the slow part. Its diff of the same kind of document takes 3 ms.
- **The bars need only the lines**, so they come from the line comparison alone (`changedLines` in `rawdoc.ts`), which takes about 1 ms on that document.
- **Saving looks as hard as it did for the smallest edit, inside the changed lines only.** A line that didn't change is never part of an edit, so it keeps its own line ending without the diff having to get that right.
- **What changed on disk is merged with a bounded search** (`scanLimit: 500` within each stretch of changed lines). Nothing is written from that comparison. Where an agent rewrote a paragraph the buffer gets the paragraph replaced, not the smallest set of character edits. My call.
- **A redline scores a pair of lines only if the words they share could reach the threshold.** Pairing old lines with new ones inside a change diffs every old line against every new one, word by word. One change of sixty long paragraphs took 2 seconds in WebKit, on every keep and revert, because the view is rebuilt each time. Counting shared words is cheap and rules out nearly every pair that would have scored below the threshold anyway. The pairs chosen are the same as before. I ran the old and new code over 1,500 changes made from the specs in this repository and they agreed on all of them.
- **A change that would still take too long to pair is drawn unpaired**, whole lines struck and whole lines added, as a change of too many lines already was. That takes long lines that nearly all share their words, sixteen of them rewritten as sixteen others at 80 words a line. The limit is `MOST_WORK` in `linediff.ts`, about 70 ms in WebKit. Also my call.
- Measured in headless WebKit and Chrome against the mock backend, with a script that clicks through open, review, keep, style changes and mark as read and reports how long the page stops. Opening that document went from 8.2 seconds stopped to about 0.17, a keep from 8.0 to about 0.14, and most of what is left is the mock doing the engine's work in the page. Not tried in the app on a Mac.

## 2026-12-09 — sessions from other folders

- **Start from an Existing Session offers sessions from other folders too**, under an Other Folders heading that starts closed, at the owner's request. The session wanted is nearly always one from the project's folder, so those stay the list and the rest are one click away. Before this a session begun anywhere else couldn't be chosen at all.
- **Claude Code can copy a session across folders.** `claude -p --resume <id> --fork-session` run in one folder on a session made in another answered from that session's history, and wrote the copy under the folder it was run in. Tried by hand on 2.1.341 with two scratch folders.
- **The other folders are read when the heading is opened, not with the sheet.** On the owner's machine the 30 newest sessions outside this repository come to 240 MB of files. The debug build reads them in about 150 ms. That is cheap enough to do on a click, and not worth doing for a list that mostly stays shut.
- **A row from another folder leads with the folder's name**, and its tooltip has the path. The whole path would push the date off the end of the line. Two folders with the same name look alike until the pointer is over them, which I left as it is.
- **The heading sticks to whichever edge the list scrolls it to.** With thirty sessions in this folder it would otherwise be at the bottom of a long scroll. Opening it from there scrolls its first three rows into view. My call, not the owner's.
- **With nothing in this folder the heading starts open**, since the other folders are then the only place to look. Also my call.
- **Margin's own sessions are left out whichever project made them.** The filter used to cover this project's only. Sessions Margin made for other projects sit in other folders, and they would have shown up in the new list under titles like "Margin thread 1 on spec.md is waiting for you."
- **A session begun in a folder under the project's is listed with the project's**, at the owner's request, with the name of its folder on the row. Claude Code keeps it under a name that begins with the project's, but so does a folder beside the project whose name starts the same, `my-app-docs` next to `my-app`. The adapter reads the folder each of those sessions recorded and goes by that.
- Seen in headless WebKit against the mock, light and dark, with three sessions, fourteen and none. The adapter was run against the owner's real session files. Not tried in the app by hand, and the e2e check doesn't open this sheet.

## 2026-12-08 — table column widths

- **A table's cells break between words, not inside them.** The owner sent a table whose first column was one letter wide, with "Family" and "Colour" set down the page a letter a line. CodeMirror lets the document's lines break anywhere, so that nothing is wider than the window, and the table inherited that. A column beside a long one was squeezed past its longest word to a single letter.
- **Columns are sized by a grid, not by the table.** With whole words, a table still squeezes a short column to its longest word when the one beside it is long, so "Last updated" and "8 December 2026" took two and three lines. A table shares width out in proportion to how much each column holds. A grid gives every column the same amount until it has all it can use, then gives the rest to the columns that want more. A column that fits in an equal share is never wrapped.
- **Rows are grids on the table's columns** (`subgrid`), so a row is still a box and keeps the background a review gives it. Without `subgrid` the table is laid out as a table, with whole words.
- **The table is still a `<table>`, with its roles written out.** WebKit drops a table's roles when it is displayed as something else.
- **A word wider than its share is not broken.** The column is at least that wide, and the table scrolls sideways if it has to, as it always could. Before, such a word was broken wherever it met the edge.
- Seen in headless WebKit against the mock: the owner's table, tables of two, three and ten columns, and a table in a review, redline and side by side. Not tried in the app on a Mac.

## 2026-12-08 — vim mode

- **Edit and Raw can take vim's keys** (spec 009), from `@replit/codemirror-vim` rather than anything written here. It is the vim mode CodeMirror 5 had, and it covers motions, operators, text objects, the visual modes, registers, macros, search and a good part of `:`.
- **Off by default, behind a `vim` button at the foot of the right-hand panel**, at the owner's request, and remembered as the `vim` setting. Edit ▸ Toggle Vim Mode does the same. I added the menu item because the panel isn't always there.
- **Not in Read.** The package draws its cursor and takes over how a selection is drawn wherever it is loaded, and Read has nothing to type into. It lives in the mode's compartment, so going to Read removes it and coming back starts in normal mode.
- **`j`, `k` and the arrow keys go by lines as drawn**, as `gj` and `gk` do. In a prose editor a paragraph is one line of the file, and vim's own `j` would step over all of it. After an operator they are lines of the file still. My call, not the owner's.
- **The page's own selection draws a visual selection**, not CodeMirror's `drawSelection`, which the package's README asks for. That one paints behind the lines, where a code block's background covers it. It would also have replaced the caret, which several WebKit fixes in `setup.ts` are about. The package hides the page's selection in normal and visual mode, and `editor.css` shows it again.
- **A block selection marks its other columns itself.** The page's selection can only be one range, so the rest get a mark in the same colour. Several ranges are allowed only while vim is on, and a ⌘-click doesn't add one.
- **The selection bar shows for a visual selection too.** Any selection brings it up without vim, and it is the pointer's way to Comment. It can cover the line above a selection being stretched upwards. If that grates, the fix is to hold it back while the selection is vim's.
- **A key pressed after a click outside the document goes to vim.** WebKit leaves the caret in the document after such a click and sends keys to the page, so vim never saw them: after a click on the sidebar, `x` typed an x. `strayKeys` hands the key to vim and gives the document focus. Seen and fixed in headless WebKit.
- **No block cursor without focus.** The package draws an outline there. A document just opened would have had a box on its first letter, and Edit doesn't show syntax until it has focus either.
- **Two things left as the package has them.** A change that ends in typing is two undo steps, where vim makes it one. And `y` and `p` use vim's registers, not the system clipboard. Each could be changed, at the cost of code that second-guesses the package.
- Checked in headless WebKit against the mock, light and dark: motions, the three visual modes, insert, undo, `/`, `:w`, the button, and switching modes and files. Not tried in the app on a Mac by hand. The e2e check has a vim section and wasn't run here, since it is Linux only.

## 2026-12-08 — opening a project

- **A project opened for the first time shows one button, Open a file, with both panels hidden** (spec 008), at the owner's request. The button shows the sidebar. The panel on the right waits for a file.
- **Margin no longer chooses a file.** It used to open one with unread changes, then the README, then the first in the list. A project now opens at the file last open in it, or at none.
- **New means no last file.** The window already kept each project's last file in the web view's storage. A project without one is treated as new, which needs nothing from the engine. A project whose last file was deleted opens as new as well, and so does one that was opened before this change but never had a file chosen in it.
- **The panels are held back, not turned off.** `App.starting` hides both without writing the sidebar and inspector settings, which are for every project. Opening a new project doesn't change how the last one looks when you go back to it. Open a file does turn the sidebar setting on if it was off.
- **With no file open there is no panel on the right, no button for it and no mode switch**, the first time or later. Everything in the panel is about one file. Trashing the open file leaves the sidebar where it was and nothing in the middle but a line saying to choose a file.
- **A file opens in Read the first time, and in the mode it was left in after that**, at the owner's request that a newly opened file default to Read. I took newly opened to mean new to the window, not every opening. Read on every opening would put a file you were editing back in Read each time you looked at another, the day after the cursor was made to stay put for that. Each file's mode is kept while the window is open, as its cursor and scroll position are.
- **One mode is stored, the last file's.** A project comes back at its last file in that mode. Every other file is new to the window after a launch and opens in Read.
- **The window no longer listens for its own mode coming back from the store.** Only it sets the mode. A file made in Margin opens in Read and is then put in Edit, two writes in a row, and the first one's echo would have put it back in Read for a moment.
- **A document about to be replaced isn't switched to the new file's mode.** Both change at once, and the editor used to switch whatever was on screen. That showed the old file in the new mode for a moment, and its keep-your-place scrolling would have run on the new file.
- **A file opens at its top.** One opened after a scrolled file started 14 px down. CodeMirror holds what is on screen in place while it measures line heights, and did that from the old file's scroll position. The scroller now goes to the top before the documents are swapped. Seen in headless WebKit whether or not the mode changed, so it was there before this.
- **A renamed or moved file is still the last file.** The path was written only when a file was opened, so renaming the open file and quitting lost it. The old fallback to the README hid that.
- Checked in headless WebKit against the mock, light and dark. Not tried in the app on a Mac. The e2e check is updated for the new start and not run here, since it is Linux only.

## 2026-12-08 — the cursor when files are switched

- **A file comes back with its cursor where it was left**, as it already did with its scroll position. `Editor.svelte` keeps both for each file while the window is open. A position past the end of a file that got shorter meanwhile goes to the end. A file opened for the first time starts at its first character.
- **The keyboard stays in the document through a switch from the sidebar**, the rule Go to File already had. The owner saw a caret above the first line after opening a file. In WebKit a click on something that can't be selected, and nothing in the sidebar can, takes focus from the document but leaves its caret, and typing still goes to a caret. The new document's lines replaced the old ones under it, so the caret ended up between two lines, at a place the editor had not chosen and did not know of. In headless WebKit a letter typed after a switch landed on the last line of the new file. `hasKeyboard` in `setup.ts` counts that leftover caret as having the keyboard, and `takeKeyboard` gives the new document focus at its own cursor.
- **A document swapped in under the keyboard is told it has focus** (`noteFocus` in `preview.ts`). CodeMirror reports focus only when it changes, so a state given to a view that was focused all along thought it wasn't, and Edit didn't show the markdown on the cursor's line. This is what a file moved on disk while you type in it does.
- A file opened while the keyboard is elsewhere doesn't take it.
- Checked in headless WebKit against the mock, with real clicks on the sidebar. Not tried in the app on a Mac. The e2e check clicks from script, which moves no focus, so it can't cover this.

## 2026-12-07 — every file in the sidebar

- **The sidebar can list the files that aren't markdown** (spec 007), behind an eye button by the Project heading and View ▸ Toggle All Files. Off at first, and remembered as Show All Folders is.
- **A click opens one in its own application**, at the owner's request, through the opener plugin's `open_path`. One click, not two as in Finder, because one click is what opens a markdown file in the same list. It runs what the system would run: a `.command` file goes to Terminal.
- **Only a listed file is opened.** `Project::other_file_path` looks the path up in what the last scan found. A path from the web view that the sidebar couldn't have shown is refused, so there is no need to check for `..` or links separately.
- **Markdown is heavier and the rest quieter while everything is listed.** The owner suggested bold, and markdown names are at weight 600. The other names also take the secondary text colour, as a folder with no markdown does, so the two differ in colour as well as weight. With the others hidden, markdown keeps its regular weight.
- **One list by name**, not markdown first. A spec and the spreadsheet that goes with it sit together, as in Finder.
- **The paths ride in the project's state**, shown or not. Asking for them only while shown would save sending them, but then a folder move updates markdown first and the other files a moment later, and the old folder flashes back for a frame. The scan walks every file anyway, so the cost is one string a file.
- **`.DS_Store`, `Thumbs.db` and `desktop.ini` are never listed.** Other dotfiles are, as dotfolders are.
- Seen in Chrome against the mock, light and dark. In a debug build on a Mac the click wasn't tried in the app; the e2e check is Linux only and not run here.

## 2026-12-07 — long documents scroll to their end

- **Reduce Motion turns transitions off. It used to shorten them.** With Reduce Motion on, every element had `transition-duration: 0.01ms`, and `transition-property` is `all` unless something says otherwise. So any property set from script began a transition, and until the next frame the element kept its old computed value and its old layout. `display` can't be transitioned, so it alone applied at once. The rule is now `transition: none`. Animations keep their 0.01 ms: they only run where one is declared.
- **That rule was the "two WebKit bugs" of 2026-12-05.** A spacer kept its old height, and lines kept the old mode's font, because each was in the middle of a transition. It showed on a Mac with Reduce Motion on, and not in headless WebKit or Chrome, which don't ask for reduced motion. Either does it when told to.
- **The spacer rebuild is gone (`gaps.ts`), and it was what stopped the scrolling.** It hid each stale spacer for one forced layout. With the spacers hidden the document is only as tall as the lines drawn, so the browser moved the scroll position back to fit, and it stayed there when the spacers came back. With Reduce Motion on, every scroll left the spacers stale, so a long document could not be scrolled past about 1,500 px by wheel, scrollbar or key.
- **So is the scroller rebuild on a mode switch (`restyle` in `setup.ts`).** It was there for the lines that kept the old mode's font, which no longer happens. With and without it, a switch settles in the same 40 to 55 ms at the same place. The lines still name their own face and size in `editor.css`, which was for the same thing and does no harm.
- In the real app with Reduce Motion on, a 3,800-line document: before, scrolling by script in 400 px steps stalled between 1,450 and 1,900 px, and a jump to the end came back to 1,640. After, both reach the last line, no spacer is stale in any frame, and switching between Read, Edit and Raw lands where it did. Headless WebKit and Chrome with reduced motion emulated, against the mock, stall and recover the same way. Not tried by hand with a trackpad: wheel events sent to the test window never reached the page. The e2e check is Linux only and not run here.

## 2026-12-07 — Go to File

- **⌘P is Go to File** (spec 006), a field over the window as in Zed and VS Code. It had focused the sidebar's filter, which meant showing the sidebar to change files and left the choosing to the pointer or to Return on the first match.
- **The sidebar's filter is taken out for now**: the field, View ▸ Filter Files… and the filtered list. It was first moved to ⌥⌘F (not ⌘M, which minimises the window on a Mac), then removed the same day at the owner's request. Its matching (`filterFiles`, 2026-12-06 below) is what Go to File uses. Spec 003's lines about a filtered list no longer apply.
- **Opaque, and the window isn't dimmed.** Glass is for what floats over the document all the time. Over the sidebar on a Mac the window itself shows through, and a field you read file names in shouldn't have that behind it. It is drawn as the other popovers are.
- **With nothing typed, the file you were in before is first**, so ⌘P and Return goes between two files. The visited order is the window's and isn't stored: after a relaunch the list is the project by path until you have been somewhere.
- **Recency only breaks ties.** A better match always comes before a file visited later. Weighing the two together, as VS Code does, makes the order harder to predict from what was typed.
- **A second ⌘P closes it**, as in Zed. VS Code moves down a row instead, for holding ⌘ and tapping P through recent files; the first row already being the last file covers the common case.
- Seen in Chrome against the mock, light and dark. In a debug build on a Mac Go ▸ Go to File… is there with ⌘P, but choosing it wasn't watched in the app; the e2e check is Linux only and not run here.

## 2026-12-06 — a fuzzy file filter

- **The sidebar's filter matches as Quick Open does.** Each word typed has to be found in the file's path with its letters in order but not side by side, so "athrd" finds `auth-redesign.md`; the words can come in any order, as before. It had needed each word as typed, letter for letter.
- **Best first.** Of the ways a word's letters can be found, the best is taken, scored after fzy: a letter following the last one scores most, then one starting a word (after `/`, `-`, `_`, `.` or a space, or a capital), and letters skipped cost a little. A word found in the file's name counts double. Ties are in name order.
- **The letters matched are in bold**, as Spotlight marks them.

## 2026-12-06 — saved colours

- **Colours can be saved and a default put back** (spec 005), in a row above the swatches: Default, then the saved sets, then Save. Default is Margin's own look in full (no colour, no grain, following the system); No colour, on the Neutral page, only takes the colours off and keeps the rest.
- **A saved set is colours, strength and grain, not light or dark.** Appearance is more often a matter of the hour than of taste, and a set chosen at night shouldn't turn the window light.
- **Five, in one row.** More would need a second row or scrolling in a popover that is already full; a set is removed with its × or Delete to make room. Saving the same set twice does nothing.
- Stored as its own setting, `looks`, so the theme's setting and the code that reads it are unchanged. Seen in WebKit against the mock, light and dark; the e2e check is Linux only and not run here.

## 2026-12-06 — panel edges

- **A popover is above the panel's edge.** The edge a panel is dragged by lies over the panel's side, above it, so with the colours open it could be grabbed through the popover. While a popover or menu is open in a panel, the panel is raised over its edge; the part of the edge outside the panel still works, and a click there closes the popover as any click outside does.
- **The cursor says which way the edge can go**, as a split view's divider does on macOS: both ways (`col-resize`), or one way once the panel is as narrow or as wide as it can be (`e-resize` or `w-resize`), on hover and while dragging.
- **A drag holds the cursor still.** While an edge is dragged, a clear cover lies over the window: the cursor no longer turned to an I-beam over the text or an arrow over buttons as the pointer passed them, and nothing under it lights up on hover.
- Seen in WebKit against the mock. The shapes macOS draws for `e-resize` and `w-resize` haven't been looked at in the app.

## 2026-12-06 — colours at the display's rate

- **The web view draws at 120 Hz on a ProMotion display.** WKWebView draws a page at 60 frames a second or near it on any display (its `PreferPageRenderingUpdatesNear60FPSEnabled` feature), so a dragged colour handle moved at half the pointer's rate and trailed it. Each window turns the feature off when it is built (`src-tauri/src/frame_rate.rs`), through WebKit's list of features, as Safari's Feature Flags settings do. That list is not public API: on a WebKit without it nothing changes. It applies to the whole window, so scrolling by script, transitions and animations run at the display's rate too, as native views do.
- **A drag restyles the window once a frame.** Pointer events can come twice a frame, and each wrote the theme; each pointer move also measured the control, which made WebKit restyle for the previous one first. The theme is now written in the next frame (`applyThemeSoon`), the control is measured when the drag starts, and only properties whose value changed are written. Ending a drag or choosing a swatch puts the theme on at once.
- **The theme is on `#app`, not the root.** Any change to a custom property restyles everything inside the element that holds it, and on the root that included the root's own style with all its tokens, about a third of the cost. `--bg`, `--bg-inspector` and `--bg-bar` are worked out on `#app` with it.
- **The window's appearance is set only when light or dark changes.** Each save of the theme set it again, to the same value nearly every time, on every window.
- Measured in the real app on an M3 Max with a 120 Hz display, by in-page pointer events at 120 Hz: the web process went from about 42% of a core during a drag to 28% at 60 Hz; at 120 Hz frames take 8 ms at the median and 9–11 ms at the 90th percentile, against 8–9 ms with no theme change at all. A change still restyles every element in the window, about 2 ms here, and growing with the size of the page; making it cheaper means taking the colours out of inherited custom properties. The e2e check is Linux only and not run here.

## 2026-12-06 — colours

- **OpenBoard's theme editor, ported** (spec 005). Its controls, presets and colour maths are taken from OpenBoard (MIT; the notice is in `src/lib/theme.ts`): a field of hue and saturation with a handle per colour, swatches, a wave for strength and a dial for grain. It is Svelte here, not SwiftUI, and the maths is pure functions with tests.
- **Appearance is the window's.** Light or dark is set on each window by the shell (`set_theme`, and when the window is built), not by the page, so the web view's `prefers-color-scheme` follows it and the existing dark tokens apply unchanged; so do the title bar and the vibrancy behind the sidebar. In the browser mock, which has no window, light and dark follow the system only.
- **Both side panels wear the colours.** The panel on the right has the sidebar's gradient and grain too (the `themed` class in `base.css`), not just the document's wash, so the window is framed by the colours on both sides.
- **The wash is in the tokens.** `--bg`, `--bg-inspector` and `--bg-bar` are their plain colours mixed with the theme's, at 0% with no theme, so nothing using them changed.
- **A drag is shown, then kept.** While a handle, the wave or the dial is dragged the window follows in this window only; the setting is written when the drag ends, and other windows follow then. The window ignores its own save when the backend echoes it, so a drag begun since isn't undone.
- **Colours chosen with none turn them on**, from the field and ± as well as swatches, where OpenBoard only does it for swatches.
- Seen in WebKit against the mock, light and dark. The appearance setting goes through Tauri's `set_theme`, which hasn't been run on a Mac; the e2e check is Linux only and not run here.

## 2026-12-06 — a larger project window

- **The project window opens at 1664 × 1066**, 30% larger than 1280 × 820, so a document, the sidebar and the panel fit side by side. On a screen too small for that it takes 92% of the usable area of the main screen instead, never less than its minimum of 760 × 480. Welcome keeps its size.

## 2026-12-06 — no Open in Terminal

- **Margin's session stays Margin's.** "Open in Terminal" handed the session to the agent's own tool in a terminal and stopped Margin sending until it came back; it is gone, with Continue Here, `margin session release`, the adapters' resume command, `src-tauri/src/terminal.rs` and the `in_terminal` column (dropped in migration 6). A session handed over before this is Margin's again.
- **The session menu says less.** Its note that Margin keeps its own session and leaves terminal sessions alone is gone too; the menu's only note is how to install an agent that isn't.

## 2026-12-05 — mode switches without a jump

- **Two WebKit bugs were most of the jumping**, both in WKWebView on macOS and neither in the WebKit Playwright runs headless, which is why switches looked exact there. When the mode's class changes on the editor, the lines can keep the old mode's font and size for a frame or more; and when CodeMirror resizes a spacer standing in for undrawn text, the spacer can keep its old height indefinitely, with its inline style already correct. CodeMirror measures, scrolls, and the text lands hundreds of pixels off; each correction then overshoots the other way. Only rebuilding the box (`display: none` and back, in the same task, so it is never painted) fixes either: setting the style again, changing an attribute or a class don't. The editor's scroller is rebuilt once on each switch (`restyle` in `setup.ts`), and any spacer whose laid-out height disagrees with its style is rebuilt after CodeMirror updates (`gaps.ts`, for every document view; where layout is right it only reads).
- **The place is held until it stays put.** For a few frames after a switch, the window is corrected until the cursor's line is where it was: by CodeMirror's `scrollIntoView` while the line isn't drawn, then by exactly the pixels it is off, since `scrollIntoView` goes by estimates again.
- **Those frames aren't seen.** A still copy of the document as drawn (a clone of CodeMirror's DOM, scrolled to the same place) lies over it until the place has settled or 400 ms have passed, then fades over 140 ms, or goes at once with Reduce Motion. A view transition did this first, but it redraws the whole window, and macOS then flashed every overlay scrollbar in it, the sidebar's included; WebKit has no view transitions scoped to one element. The copy is only the document, so nothing else is redrawn, and it works where view transitions don't.
- **The caret shows once, where it ends up.** macOS draws the caret itself, over the web view, so the held picture doesn't cover it: in the first frame of a switch it was hundreds of pixels from the text, then jumped back. It is transparent until the switch is revealed, and the page's selection is set again first, so it comes back in place.
- **No scrollbar after a switch until the document is used.** Keeping your place scrolls the document, and macOS shows its overlay scrollbar on every scroll, so each switch flashed it. The scroller has `scrollbar-width: none` from the switch until the next wheel, click, key or touch in the document, when macOS would show the scrollbar anyway; bringing it back any sooner may flash it too. Only with overlay scrollbars: hiding one that takes room would move the text. One cost: hovering at the edge doesn't show the scrollbar until you've scrolled once.
- **Back and forth doesn't creep.** Each switch lands within a pixel of where it aims, and each measured the place afresh from where the last had landed, so going back and forth moved the document down a pixel a round trip. When nothing has moved since the last switch (same text, selection and scroll), the next aims for the same place the last one did.
- **A list item is the same height with its `- ` showing.** The bullet is set in the system face, which at the line's own height sits lower than the reading face, so every bulleted line was 0.38 px taller than one showing its source. Putting the cursor on an item in Edit nudged everything below it. The bullet now has a line height of 1; a sweep of a long document finds no line, in Read or Edit, taller than its rows of text.
- **Raw's font is loaded before it is needed.** JetBrains Mono loaded on the first switch to Raw, so the first switch measured a fallback font and shifted when it arrived; the editor asks for it half a second after opening.
- **Clicking the mode switch doesn't take focus**, so Edit and Raw keep the cursor where it was without stealing it back.
- In the real app, the spacer fix took switches from never settling (the cursor's line alternating between ±700 px off) to exact within 3 frames, and the line-style bug was seen and fixed by rebuilding the boxes. With the scroller rebuild, switches settle in 30–90 ms, under the copy, within 1 px, and the copy lines up with the document it covers to the pixel. The caret and scrollbar can't be seen from the test window, which never takes focus or shows a pointer: they are untested there. The e2e check is Linux only and not run here.

## 2026-12-05 — Read, Edit and Raw keep your place

- **Switching mode keeps the document where it was in the window** (spec 001). The three modes were already one buffer, so the cursor carried over, but the window kept its scroll offset in pixels while every line changed height under it: a line near the cursor could move 200px. The cursor's line now stays at the same height when it is in view, since that is where you were looking; when it isn't, the line at the top stays at the top (CodeMirror's `scrollSnapshot`).
- **Edit and Raw take the keyboard when switched to**, so the cursor shows where you left it, unless you are typing somewhere else, such as a reply. Clicking the switch had left nothing focused.
- **A click in Read already moves the cursor**: CodeMirror follows it although Read isn't editable, so nothing was needed there.
- **A past version switches between Read and Raw in place too**, instead of being built again at the top.
- Seen in WebKit against the mock; the e2e check is Linux only and not run here.

## 2026-12-05 — scrollbars

- **macOS gets its own scrollbars.** The thin, coloured scrollbar given to every element is now for Linux and Windows only. In WebKit, a scrollbar colour replaces the system's overlay scrollbar with one drawn into the layout, so on a Mac the sidebar's rows narrowed whenever the list grew long enough to scroll.
- **Lists and the document keep the room a scrollbar takes** (`scrollbar-gutter: stable`): the sidebar, Welcome's lists, the panel's tabs and the document. With scroll bars shown always (System Settings › Appearance), or on Linux and Windows, nothing moves when one appears; the room is there, empty, until it is needed. An overlay scrollbar takes no room, so with scroll bars shown only while scrolling nothing changes.
- Headless WebKit only draws overlay scrollbars, so this hasn't been seen with scroll bars shown always; it needs a look in the real window.

## 2026-12-05 — Remove from Recents

- **Removing a project from Recents hides it; it doesn't forget it** (spec 004). Its history stays, and opening it again lists it again. The engine's `forget_project`, which deletes the history, stays without a button: losing history should not be one click on a list.
- **One list of recents.** Removing from Welcome or from the project switcher removes from both, and the project's files leave Recent files, since they were recent as part of it.
- **A recent file can be removed too, until it is next edited or opened on its own.** The store keeps when it was removed, rather than a flag, so the next edit brings it back without anything having to clear the mark. Removing a file opened on its own removes that project from the switcher too: in Welcome it is listed as a file, but it is the same entry.
- **A × at the row's end, while the row is pointed at**, in place of the date, rather than a right-click menu: it is found without knowing to look, and works the same in the switcher, which is a web view popover, not a native menu.
- Seen in WebKit against the mock; the e2e check is Linux only and not run here.

## 2026-12-05 — Move to Trash

- **A file can be moved to the Trash from its right-click menu** (spec 003). The system's Trash, not a permanent delete, so it can be put back from there; and so, as in Finder, Margin doesn't ask first. Files only: a folder holds things that aren't markdown, which Margin never shows.
- **The engine decides, the shell trashes.** `Project::trash_file` takes the OS's trash function, calls it under the store lock and marks the file deleted, so the watcher finds nothing to record and the file's history and threads stay, as for any deleted file.
- **No new crate.** macOS uses `NSFileManager` (Finder's own Trash, with Put Back). Linux follows the freedesktop.org spec directly: the home Trash, or the disk's own `.Trash-<uid>` when the project is on another disk. Windows uses .NET's Recycle Bin call through PowerShell, which has not been run.
- **Checked on macOS** by the opt-in test `trash::real`, which moves a scratch file to the real Trash. The Linux code is type-checked and tested on a Mac; the e2e check is Linux only and not run here. The menu item hasn't been chosen in the real window.

## 2026-12-05 — dragging in the sidebar, smoothly

- **What follows the pointer while dragging moves without repainting.** It was placed with `left`/`top`, which repainted it, its blurred shadow, and whatever was beneath it (the sidebar's glass, or the document) on every move. It is now a composited layer moved by `transform`, written to the element directly rather than through Svelte state.
- **The work of a drag is done once a frame**, not once per pointer event: placing the image, scrolling near an edge, and finding the folder under the pointer. Letting go aims again at the point of release, so a quick drop isn't lost between frames.
- **While dragging, only the list takes pointer events** (`html.moving`): the editor's hover handlers, cursors and hover styles have nothing to do, and the cursor stays an arrow over the document.
- Measured in WebKit, a move costs about 0.1ms of script, style and layout either way; the lag was in painting, which only the real window (transparent, over vibrancy) shows. Not yet felt in the real window.

## 2026-12-05 — recent files on Welcome

- **Welcome lists recent projects and recent files apart** (spec 004). Recent projects are folders only; a file opened on its own moves to the files.
- **A file is recent when you edited it, in any project, or opened it on its own.** Edits by agents, git or other apps don't count: they are things to review, and the unread count already covers them. The engine takes "edited" from revisions by You that aren't a baseline, so opening a project for the first time makes nothing recent.
- **Opening a recent file opens its project at the file**, by recording it as that project's last file before opening it, the same record the main window reopens at. It lives in the web view's storage, shared by every window; nothing new crosses the bridge.
- **Four projects, then Show More**, so the files are in view in the fixed-size Welcome window. The lists scroll together and fade out above the drop target.
- **Seen in WebKit against the mock only.** That the Welcome window and the main window share storage in the real app (it is one origin and one data store in Tauri's WebKit) has not been tried; the e2e check covers the list over the bridge, and is Linux only and not run here.

## 2026-12-05 — new files and folders, moving them, and every folder

- **Margin makes markdown files and folders, nothing else** (spec 003). A name without `.md` or `.markdown` gets `.md`; a name with any other extension gets `.md` after it. This widens "only the markdown file being edited" to "only what you named": a folder can be made, because a file has to go somewhere.
- **A file you make is yours, and read.** Its first version is recorded as You under the store lock, before the watcher can see it and call it External.
- **Nothing is made where the sidebar wouldn't list it.** The engine makes the file or folder, scans, and removes it again if the scan didn't find it (`.gitignore`, `node_modules`). A file is opened with `create_new`, so it never replaces one, and a folder that leads out of the project through a link is refused.
- **The name is typed where the thing will sit, in the list**, as in Finder and editors, not in a dialog. The menu that offers it is the native one from the right-click, and the shell keeps the path; the web view gets only the folder relative to the project.
- **Folders without markdown are a view setting, Show All Folders, remembered for every project.** They are dimmed and start closed, and never list their files. A folder made in this window stays listed, without the setting, until the window closes, so you can fill it.
- **Show All Folders is a button of its own by the Project heading**, not an item in the + button's menu: it changes what is shown, and + adds to the project. The + menu holds only New File… and New Folder…; the right-click menu on the list keeps Reveal in Finder too.
- **Files and folders move by dragging them in the list.** A move keeps the file's id, so its history, threads and read state go with it, and it is not a change to read. The engine moves it on disk and renames the store's rows under the store lock, as for a new file, so the watcher finds nothing to record. A whole folder moves, files that aren't markdown included: that is what the user dragged.
- **A move never replaces anything and never hides anything.** A taken name stops it, with the reason. If a scan after the move doesn't find everything that moved (`.gitignore` hides it there), it is moved back.
- **Dragging uses pointer events, not HTML drag and drop.** The window takes over drag and drop for files dropped on it from Finder, and its handling differs by platform. The image that follows the pointer is a small label beside it, not the row, so the folder it would go into stays visible.
- **Links are not rewritten when a file moves.** Doing that would change files the user didn't touch.
- **Collapse Folders is a one-way button, not a toggle.** It closes every folder, nested ones included, as an editor's Collapse All does, and is dimmed when none is open. There is no Expand All: opening everything in a large project is rarely wanted, and Show All Folders already widens the view.
- **History lists "First seen" only when it is a version of its own.** When the file Margin first saw is exactly as the commit just before it left it, the two are one version, and the tab lists the commit, marked Current if nothing has changed since. The engine compares the contents (`Timeline.baselineCommit`); a file first seen with uncommitted edits still shows First seen. A commit made after it was first seen is unaffected.
- **Seen in WebKit against the mock backend only.** The native menus, the + button's menu, Collapse Folders, ⌘N / ⇧⌘N and dragging have not been tried in the real window; Linux and Windows have not been run.

## 2026-12-04 — traffic lights

- **The lights are centred on the 56pt toolbar and sit 21pt in from the window's left edge**, which puts them as far from the floating sidebar's side as from its top. At (22, 22) they were 8pt too high on macOS 27.
- **The inset is worked out at startup from the system's own title bar** (`src-tauri/src/lights.rs`), not fixed. The inset a window is asked for is not the lights' position: the title bar becomes as tall as a light plus the inset and the lights keep their place within it, so the same number lands them in different places on systems whose title bar and lights differ in size, as macOS 26 and later do from what came before.
- **The web view leaves 60pt for them**: 14pt lights 23pt apart, as on macOS 26 and later. Before that they are 20pt apart and the room is 6pt generous.
- **A change of title is followed by a redraw.** Setting a window's title, which opening a project does, sends the lights back to the system's own corner, over the sidebar's rounded one, until the window is next drawn. tao moves them back straight after setting the title, but on macOS 27 the system moves them later, when it lays the title bar out. Asking for the window to be drawn is what holds them (`lights::keep`). Theme changes, zooming, losing focus and a second window were checked and leave them alone.
- **Seen on macOS 27 only.** There the lights land at x 21–81, centred 28pt down, in both windows. On macOS 12–15 the same code should give an inset of 26, which has not been run.

## 2026-12-04 — selection over a code block

- **A line showing its markdown source lays out as `flow-root`, not `block`.** In Edit mode, selecting over a code fence or a rule and then deselecting left those lines painted as selected in the app's web view (WebKit), because everything on the line is replaced in the same update that takes the selection off it. Changing the line's `display` makes WebKit build it afresh; the two values lay a line out identically. Chrome never showed it.

## 2026-12-04 — commits in the History tab

- **History lists commits as well as turns.** Each commit that touched the file is a version to go back to, including those from before Margin first saw it, which sit below "First seen". Picking one shows the file as committed, read-only, with the same Compare with now and Restore this version. A commit row carries its message, as in the Changes tab.
- **A commit Margin also saw arrive on disk is listed once.** A pull or checkout is already a turn that names the commit; the commit's own row would be the same version twice.
- **The same limits as the Changes tab apply:** the newest 50 commits that touched the file, found within the newest 400 commits of the repository.

## 2026-12-04 — a file's right-click menu

- **Right-clicking a file in the sidebar shows a native menu with one item:** "Reveal in Finder" on macOS, "Show in File Explorer" on Windows, "Open Containing Folder" on Linux. It selects the file in the file manager. The menu is the system's own (popped up by the shell), not one drawn in the web view, and the row it is for stays outlined while it is up.
- **The shell builds the menu and acts on it.** The web view only says which file was right-clicked; the path never crosses the bridge.

## 2026-12-04 — commits in the Changes panel

- **A commit row is a change, picked like any other.** One click compares the file just before the commit with the commit: what it changed. A second click stretches to another row, commit or turn, with the same dashed preview. This replaces "a commit is itself a version, so Old sits above its row": there, a click meant "everything since this commit", the two-click stretch skipped commits, and a file whose only history was commits had a selector that half worked.
- **`beforeCommit` is a comparison point.** The file at the commit's first parent, and empty when the commit is the one that added it, so the oldest commit can be clicked too. It names itself by the commit ("Before a3f91c2") and is not offered in the toolbar's pickers.
- **A commit picked as From in the toolbar still leaves that commit out.** Old sits above its row; against now, New sits above the top row; against another commit, above that one. With nothing in between, both lines share one gap.

## 2026-12-04 — sending threads, as built

Decisions made while implementing `docs/specs/002-sending-threads.md`.

- **The run's message carries the threads in full.** The spec had the agent fetch each with `margin thread show`. Inlining saves a round trip per thread, and a forked session may keep its original system prompt, in which case the appended instructions never arrive; the message has to stand on its own. `margin thread show` is still there.
- **A late hook report re-attributes.** The hook and the watcher race. When `reconcile` records the change before the report arrives, the report corrects that revision from External to the agent, but only if it is still the file's newest, its content is what the hook saw, and it was made during the run. This is still a hook signal, so the rule in `CLAUDE.md` holds.
- **Each run is its own turn** (`turns.agent_run`), and a reply's "N changes · Review" chip is the run's edits (`agent_edits.revision_id`). The chip opens the usual last-read review when those edits are exactly what is unread, so Keep and Revert work; otherwise it compares the two revisions.
- **The store takes its write lock up front** (`BEGIN IMMEDIATE`). The `margin` command is a second writer in another process; a transaction that read first and wrote later failed instead of waiting.
- **The app finds out about the command's writes by polling `PRAGMA data_version`** every 400 ms and emitting `store:changed`. No socket, no file to watch.
- **Forking is lazy.** Start from an Existing Session only records which session; the copy is made by the next Send (`--resume <theirs> --fork-session`). Nothing runs until there is something to say.
- **Open in Terminal hands the session over.** Margin refuses to send until it is back, which happens when the agent's tool exits (the terminal script runs `margin session release`) or when the user chooses Continue Here.
- **`margin` reaches the agent through a link** at `<app data>/bin/margin`, put first on the run's `PATH`. Inside an app bundle the binary isn't on anyone's path.
- **Runs pass `--permission-mode default`.** Allow rules can only add, so a user whose own default accepts every edit would otherwise make the one-file rule moot. Their own allow rules still apply; see the spec.
- **Signed-in can't be detected cheaply**, so `detect` only checks that the tool is installed. Not being signed in shows up as the run's error line.
- **Stopping a run kills its process group**, TERM then KILL after two seconds, so nothing the tool started is left behind.
- **No Settings window yet.** The default agent is set from the session menu; `agentFullAccess:<agent>` has no interface and no agent that needs it.

## 2026-12-04 — numbered specs

- **Specs live in `docs/specs/`, numbered in the order they were written:** `001-v0.md` (was `docs/spec.md`), `002-sending-threads.md`. A new feature gets the next number. Decisions stay in one log.

## 2026-12-04 — sending threads to an agent

The spec left open how comments reach the AI. Full design in `docs/specs/002-sending-threads.md`.

- **Agents sit behind a port.** Claude Code is first; OpenAI Codex and Google Antigravity are expected. The engine owns threads, the queue, the instructions, the `margin` command and attribution; an adapter per agent only translates (command line, output events, hook payload, where sessions live) and declares its capabilities. Process spawning is a port too, so tests replay recorded output instead of needing an agent installed.
- **Margin owns one session per project and agent.** Sending into a session the user also has open in a terminal means two writers on one conversation, which loses messages. Tracking which sessions are live, queueing for them and handing threads over through hooks would have worked, but it needed user-level hooks and still left a race. With Margin's own session there is nothing to coordinate. Prior context comes in by forking an existing session (`--fork-session`) once; the original is never written to.
- **Run the agent's installed command-line tool, no SDK sidecar.** Claude's Agent SDK would mean bundling a JavaScript runtime or requiring Node. `claude -p --resume … --output-format stream-json` gives the same session handling from Rust. Each later adapter has to confirm its agent has a non-interactive CLI with resumable sessions; see `docs/specs/002-sending-threads.md`.
- **No MCP.** Some organisations forbid it. Agents reach threads through a `margin` command instead (the app binary with subcommands), which they run with their shell tool. That also makes it agent-neutral.
- **Hooks and settings are passed per run** from Margin's app data (`--settings` for Claude Code). Nothing is written to the project or to the agent's own config folder.
- **Comments from the command carry the agent's name only inside a Margin run** (`MARGIN_RUN` token); otherwise "Agent", since anything can run it.

## 2026-12-03 — restore lives in History only

- **A comparison has no "Restore this version".** With two versions on screen it wasn't clear which one the button meant. Restoring is done from the History tab, where one version is on screen and the button can only mean that one.

## 2026-12-03 — appearance: Glass

The first look (warm off-white panels, Newsreader, a clay orange for unread and AI, a black pill button) read as the house style of the AI that drew it, not as a Mac app. The owner chose "Glass" from three directions in `design/proposals/appearance-directions.html`. Layout and behaviour are unchanged.

- **The look is the system's.** Neutral greys with no warm tint; the accent is the one chosen in System Settings where the web view reports it (`AccentColor`, macOS only), system blue elsewhere. Authors keep fixed colours whatever the accent is.
- **What floats is glass.** The sidebar is a rounded panel a gap in from the window's edge; the toolbar's controls, the unread notice and the selection bar are glass capsules. Controls are capsules throughout.
- **The toolbar has no rule under it**; the document fades as it scrolls up to it. The document does not truly scroll *under* the toolbar: that would mean padding every pane, the find bar and every scroll-to. Worth revisiting once the look has been seen on a Mac.
- **A review and an older version use the same bar as reading**: the document's surface, no rule, glass controls. The review's summary (who, how many words, the stepper) is a capsule under it, not a strip across the document. A grey bar with straight edges read as a different app beside the floating panels.
- **The right-hand panel is the sidebar's twin**: full height, floating, with its tabs and its own hide button in its top row. The toolbar spans the document alone, between the two panels, and shows a panel button only while the panel is closed. A review opens the panel, since that is where a comparison is chosen, but it can be hidden like any other time; that lasts for the review only, and the setting kept is the one for the document.
- **AI is purple, not orange.** Orange is one vendor's colour, and Margin attributes to whichever agent signalled.
- **Unread is the accent's dot**, as in Mail. The open-thread count in the sidebar keeps the highlighter yellow its text is marked with in the document.
- **New York is the default reading face on macOS** (`ui-serif`); Newsreader stays bundled for other platforms. Source font choices are unchanged.
- **"Keep" and "Review" are accent-filled**, not black. Black is left to the error toast and the git marks.
- **The Welcome window is centred and plain**: icon, name in the system face, two capsule buttons, recents in the same floating panel.
- **The app icon is light**: a white page with a highlighter-yellow note in its margin. Bundle icons regenerated with `tauri icon`.
- **Not yet seen on a Mac.** The glass is CSS blur inside the web view plus the existing sidebar vibrancy; the traffic lights moved to (22, 22) to sit inside the floating sidebar. `AccentColor` and `ui-serif` need checking there. (The light position was wrong; see "traffic lights", 2026-12-04.)

## 2026-12-03 — history, review and threads

Decisions made while building M2 and M3.

### Review

- **Hunks are line ranges, counted the way the editor counts lines.** The engine splits on `\n`, `\r\n` and lone `\r`, exactly as CodeMirror does, so "lines 12–14" means the same thing on both sides of the bridge. Lines compare without their terminators: a file whose line endings were converted shows no changes.
- **The engine says which lines changed; the interface decides how to draw them.** Word-level detail (which words inside a changed line) is worked out in the frontend. Keep and Revert act on engine hunks, so they stay exact whatever the drawing.
- **Redline is a real document.** The two versions are woven into one markdown text (edited lines merged word by word, added and removed lines whole) and shown through the same live preview as the editor, so a diff is typeset exactly like the document. Lines are only merged word by word when their block prefix matches; a heading that changed level, a table row or a code fence is shown as a removed line and an added line.
- **Side by side and Source use CodeMirror's merge views** over the same rendering. Side by side has Keep / Revert in the strip between the two versions; its changes are matched to the engine's hunks by the lines they cover.
- **A table in a diff is marked row by row.** A rendered table stands in for its lines, so the usual line marking can't reach it; the diff view tells the table which rows changed instead. In the redline a change that starts part-way down a table has its heading (who, Keep, Revert) on a row of its own inside the table. Changed rows are shown whole, old then new, not word by word.
- **In a narrow window the sidebar yields to the right-hand panel.** Below about 1040 px there isn't room for both; whichever the reader asked for last (history, threads, a review) stays.
- **"Keep" moves the reader's baseline, change by change.** The read marker can carry content of its own (the last-read version plus whatever was kept), which no revision ever had. Keeping the last change marks the file read.
- **"Revert" and "Restore" are edits of yours.** They write the file through the normal save path, so they are attributed to You, can be undone from history, and nothing is ever deleted from it.
- **A file that returns to exactly what you last read is read again**, whoever put it back.
- **Per-change authorship comes from a small blame**: replay the revisions between the two points, tracking which revision last wrote or removed each line. It only exists along Margin's own history; a comparison against a commit, or backwards in time, has no per-change author.
- **Stale actions are refused.** Keep and Revert name the change by its coordinates; if the file has moved on and that change isn't there any more, nothing is written.
- **The panel has three tabs: Threads, Changes, History.** Changes is what was done: pick New and Old, see a diff. History is what the file was: the file as it stood after each change, back to when Margin first saw it. Picking a checkpoint shows that version whole and read-only where the document is; Compare with now, Restore and Done take the place of the toolbar's usual buttons, where the review bar keeps its own, and the bar takes the review bar's tone and says "Viewing an older version", so it reads as a mode. Read and Source both apply to it. Leaving the tab returns to the present, and in the same way choosing Threads or History while a comparison is showing ends the comparison: the tabs are how you move between the three ways of looking at a file. (Older entries here call the Changes tab the history panel.)
- **Done, in a comparison or over an old version, goes back to the document and to the Threads tab.** Threads is the panel's resting state; Changes and History are places you visit. Escape does the same. Clicking the top checkpoint also returns to the present but stays on History.
- **There is no separate history page.** It listed changes across the whole project, which the owner rarely wants; everything else it did is in the two tabs. Its clock button is gone, and Document ▸ History (⌘Y) opens the History tab. What went with it: the project-wide list, search over changed text, the author filters and "Copy as markdown". The engine still answers the project-wide and search queries.
- **A comparison is picked by the changes it takes in.** The history panel lists changes, but a comparison is between two versions, and a version is the file as it stood *between* two changes. So nobody has to work out whether a clicked row is included: click the newest change wanted, then the oldest, and both are in. The first click alone shows that one change. The second click has to follow while the pointer is still in the panel; once it has left, or after a second click, the choice stands and the next click starts again. Either end can also be picked from the toolbar.
- **Its two ends are drawn as lines in the gaps**: "New" above the newest change taken in, "Old" below the oldest, which is where those two versions are. Before a first click, pointing at a row only highlights it. After one, a dashed line follows the pointer to show where a second click would move that end, while the comparison's own lines stay where they are. Rows in the comparison are not tinted.
- **No "Now", "Last read" or "First seen" rows.** The panel lists changes, and none of these is one. Now is always the file just after the top change; the last-read point shows as the Old line whenever the comparison starts from it; and the file as first seen is simply what the oldest change is compared against, so Old below the last row means "since the beginning". A file nothing has changed yet says "No changes yet". A commit row is a change like the others (see "commits in the Changes panel").

### Threads

- **The editor does the anchoring, not the engine.** The engine stores each thread's quote, context and messages. Finding the text again needs the live buffer, where positions move with every keystroke, so it happens in the frontend, which reports back where it found each thread.
- **Anchoring order:** exact match where it was; exact match anywhere, preferring the occurrence whose surrounding text matches, then the nearest; then a fuzzy match (diff-match-patch) that must keep at least 60% of the quote. Quotes shorter than six characters are never fuzzy-matched. Otherwise the thread is orphaned and says so.
- **Offsets are in the editor's coordinates** (UTF-16, line breaks as `\n`), since only the editor uses them.
- **Notes can't be copied as a prompt.** They are the one thread type that is never meant for an AI.
- **Replying to a resolved thread reopens it.**

### Getting around

- **Back and Forward step through the documents visited in this window**, like a browser: choosing a document from the sidebar, a link or history adds to the trail and drops whatever lay forward. Each document comes back at the scroll position it was left at. The trail is per window and not saved; it starts empty with each project.
- **Deleted documents are passed over**, and a renamed one is still the same stop.
- **The shortcuts are ⌃⌘← and ⌃⌘→ (Alt+← / Alt+→ off the Mac), not ⌘[ and ⌘]**, which indent in an editor. The side buttons on a mouse work too.
- **The buttons live in the document toolbar only.** A review has its own bar, already full; the shortcuts still work there and leave the review, as picking another file does.

### Rendering

- **`[text]` with no URL and no reference label is not a link.** The parser can't tell whether a definition exists, and far more often it is just brackets (`[TODO]`, `items[0]`); hiding them would misrepresent the text.
- **Images load from inside the project only.** They go through Tauri's asset protocol, scoped to the project folder when it is opened. Remote images are not fetched; they stay as text.

### Frontmatter

- **YAML frontmatter is part of the file, read as YAML.** It is saved, diffed, attributed and commented on like any other lines; only the reading differs. In Read and Live it is drawn as a block of highlighted YAML (the way a fenced code block is, labelled "frontmatter") instead of what markdown makes of it, which is a rule and a heading. With the cursor inside in Live, and always in Source, the `---` fences show.
- **What counts:** the very first line is `---`, a later line is `---`, and the line after the opening one isn't blank. Unclosed, it is not frontmatter, so a document that just opens with a horizontal rule is left alone, and so is one being typed until its closing fence arrives. The engine and the editor apply the same rule.
- **A change inside it is said to be "in frontmatter"** in the timeline and on threads, where a heading would otherwise be named. A `# comment` in the YAML is not taken for a heading.
- **Parsing:** CodeMirror's own YAML-frontmatter grammar wraps the markdown parser, switched on only when the document has a closed block; on its own it would swallow the rest of a document after any leading `---`.

### Toolbars

- **The middle of the toolbar is centred over the document, not over the bar.** Read / Live / Source, and in review the comparison pickers, sit midway between the sidebar and the panel on the right, whatever is either side of them and whether or not the panel is open. The title and the buttons give way first: the file name is dropped from the bar when there is no room for it beside a centred control (in review at the default window size, with the sidebar open, it shows in the sidebar only). At the minimum window size there isn't room to centre, and the control sits as near as it can without overlapping anything.

### Naming and placement

- **The modes are called Read, Edit and Raw.** The code and the mockups say `live` for Edit and `source` for Raw; the third diff view is Raw too, and the reading settings say "Raw font". While an old version is on screen the option isn't offered at all, since there is nothing to edit; Read shows as chosen in its place.
- **Reading settings (Aa) sit at the foot of the right-hand panel**, not in the toolbar. View ▸ Reading Settings… opens the panel if it is closed.
- **The toolbar's second line is only the folder the file is in.** "Edited by you 39 min ago" is gone, and a file at the top of the project has no second line. An old version has no "As of …" label either: the History tab's highlighted row says which version it is.

- **Both side panels can be dragged wider or narrower by their inner edge**, the sidebar from 200 to 480 px and the right-hand panel from 260 to 520, always leaving the document at least 360. Double-clicking the edge returns a panel to its standard width; the arrow keys work on it too. The widths are remembered. The point at which a narrow window stops showing both panels at once moves with them.
- **The Edit segment is filled with the "You" blue while it is the active mode.** Read and Raw stay the plain white segment.
- **The button is "Restore this version" in both places it appears**, without an ellipsis, though it still asks before doing it.
- **The sidebar's thread count is in the colour threads are marked with** in the document, so the number and the highlights read as the same thing.
- **The file tree steps in 10 px a level** (16 in the mockups, which pushed deep files too far across), with a file's name set in from its folder's icon as before so it still reads as inside the folder.

### Less explaining

The owner asked for explanatory text to go, in several places where the mockups have it:

- **No initials badges.** The coloured square with a project's first two letters (sidebar, project menu, recent projects on Welcome) and the "Y" disc beside your comments in a thread are gone; names stand on their own. Recent projects in the project menu take a folder or file glyph so they line up with the items below.
- **Welcome:** no tagline under the name, no "Comments and history stay on this Mac…" note at the foot, and a recent project shows its path without "· N markdown files".
- **Sidebar footer:** the branch only. The uncommitted count and "History saved on this Mac · N revisions" are gone; each file still carries its `M`.
- **History panel:** one line per row: who, when, and the words added and removed. No "N revisions on this Mac" at the top, no instructions at the foot, and no second line saying what a turn did ("6 edits in …", "Changed outside Margin"). A commit keeps its message, and a turn that came from git shows the commit's id. Rows keep a tooltip saying what a click does.
- **Threads panel:** an empty panel says "No open threads" and nothing more, and there is no "Select text and press ⌥⌘M to comment" line at the foot. The shortcut is in the Document menu.

### Starting up

- **Font lists are short and per platform.** On Linux, WebKit asks fontconfig about every family named in a `font-family` list, for every size and weight in use, whether or not the font is installed; on a desktop with ~500 fonts each lookup measured about 10 ms. The interface list began with four Mac and Windows names, which cost roughly half a second before the first paint. The default lists now name only what exists everywhere (`system-ui, sans-serif`), and the Mac and Windows fonts are added under `data-platform`.
- **`MARGIN_TRACE=1` prints where startup time goes**, from process start to the first document on screen, across the shell and the web view. Measured on Linux after the font change: about 0.9 s to a settled first document, of which ~0.3 s is creating the window, ~0.25 s loading the page and script, and ~0.25 s the first layout and paint. The spec's 300 ms cold start is not met.

### Testing

- **The real app is tested end to end on Linux** by driving it through WebKitGTK's remote inspector in a headless session (`scripts/e2e.sh`). It covers what unit tests can't: real IPC, the watcher, the CSP of a built app.

## 2026-12-03 — first build

Decisions made while building M0 and M1. Each one is where the spec left a choice open, or where implementing it surfaced one.

### Architecture

- **Frontend framework: Svelte 5.** Closes the open question. Small runtime, and the editor is imperative CodeMirror either way, so the framework only has to do chrome.
- **The engine is its own crate.** `crates/margin-core` has no UI or Tauri dependency: store, scanning, attribution, diffs, watcher. `src-tauri` is a thin command layer over it. The same crate can back a CLI or MCP server when agent attribution lands.
- **The UI runs without the shell.** Outside Tauri the frontend uses an in-memory mock backend seeded with the mockups' project, so screens can be built and tested in a browser.

### Editing and saving

- **Margin autosaves.** Edits go to disk after ~1.5 s idle, on blur, on window deactivation and on ⌘S. The spec's snapshot rules become save rules: a revision is always a state the file actually had on disk, and the agent never reads a stale file because of an unsaved buffer.
- **Saves splice, they don't serialise.** CodeMirror normalises line endings, so writing its buffer back would rewrite CRLF and mixed-ending files. A save takes the file's original bytes and replaces only the edited ranges. Untouched text is byte-identical by construction; new line breaks use the file's prevailing ending.
- **Atomic saves use a temp file outside the project.** The usual sibling temp file would break "nothing but the markdown file". The temp lives in Margin's data directory and is renamed over the target. Across volumes, or when the file has several hard links, the save falls back to an in-place write plus fsync: not atomic, but every earlier version is in the store.
- **Disk changes merge into unsaved edits.** If the file changes while the buffer is dirty, their change is rebased onto the buffer (and a save that finds the disk has moved does the same, then retries). No "file changed on disk" dialog. Where both sides touched the same text, both versions are kept.
- **Read mode is the same buffer, read-only.** All three modes are decorations over one CodeMirror document, so switching can't lose or change anything.
- **Live mode reveals syntax only while the editor has focus.** A freshly opened document reads cleanly instead of showing `# ` on the first line.
- **A one-line blockquote directly under the title is a status line.** It renders as a quiet caption, as in the mockups (`> Draft · Target: Q1 rollout`), not as a quotation.

### History and attribution

- **A change is "Git" only when HEAD moved since the file's previous revision and the new content equals the committed blob.** Each revision records HEAD at the time, so this needs no timing window and also works for changes that happened while Margin was closed. The author is the newest commit in `old..new` that changed the file; any commit in that range with a `Co-Authored-By: Claude` trailer marks it AI-assisted.
- **Content that predates Margin is a baseline.** On first open every file gets a baseline revision ("First seen") and counts as read. A file that appears later has no read marker, so it shows up under "Needs your attention".
- **Your own edit advances the read marker** if the file was fully read before it. Unread changes underneath stay unread.
- **Deleted files keep their row and history.** If a file reappears at the same path (a branch switch, an undo) its history and read marker continue.
- **Renames: exact content match first, then similarity.** A new file with the content of one that just vanished is a rename. Failing that, at least 60% line similarity counts, but only when at most 8 files vanished at once.

### Projects and files

- **A second checkout is a second project.** Identity is `git:<root commit>:<path in work tree>`. A project with a matching identity is treated as moved only if its old folder is gone; otherwise (a clone, a worktree) it gets its own history.
- **"Uncommitted" means markdown files that differ from HEAD,** compared by blob id. It is not a full `git status`: other file types aren't counted, and git filters (autocrlf) aren't applied.
- **`.markdown` is indexed alongside `.md`.** Dotfolders (`.claude/`, `.github/`) are included; symlinks are not followed. `.mdx` and `.txt` stay open.
- **Linux watches folder by folder.** inotify has no recursive mode, and emulating one over ignored folders (`target/`, `node_modules/`) can exhaust the watch limit. macOS and Windows use one recursive watch.

### Data model

Columns added to the spec's draft, all bookkeeping:

- `projects.kind` (`folder` | `file`) and `last_opened_at`.
- `files.deleted_at`, `mtime_ns`, `size`, `git_oid` — to keep history for deleted files and to skip unchanged files without reading them.
- `revisions.head_commit`, `git_commit`, `ai_assisted`, `baseline`.
- `read_marks.blob_hash` — the content the reader has seen, once individual changes have been kept (added 2026-12-03).

## 2026-12-03 — spec

- **Attribution is never guessed.** Unexplained disk changes are "External". "Claude" requires a hook or MCP signal. Git changes are attributed to commit authors, with `Co-Authored-By: Claude` marking AI-assisted commits.
- **No jj, no hidden git repo.** History is a snapshot store in one app-level SQLite database. Git is read-only, for commit milestones and baselines.
- **The user's repo only ever gets their markdown.** No sidecar files in the project.
- **Stable project ID plus Relink.** Keyed on the git root commit when available.
- **Track file renames** so history follows the file.
- **History is local-only for now.** Team sync to the cloud is a candidate paid tier.
- **Mac is the flagship.** Tauri 2; Windows supported; Linux best-effort.
- **Live preview over true WYSIWYG** so editing never reformats markdown.
- **Reading font is a user setting.**
- **Working name: Margin.**
