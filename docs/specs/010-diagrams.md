# Margin — Diagrams

> Status: Implemented · Last updated 2026-12-09

A fenced code block marked `mermaid` is drawn as the diagram it describes. Read and Edit draw it. Raw shows the text.

The drawing is done by the `mermaid` package. Margin decides which blocks are diagrams, where the drawing goes, and what colours and type it is drawn in.

## Which blocks

- A fenced block, with backticks or tildes, whose info string starts with the word `mermaid`. Case doesn't matter, and anything after the word is ignored.
- The block has to be closed and have something in it. One being typed has no closing fence yet, and stays a code block until it does.
- The opening fence has to be on a line of its own. A block inside a list item or a quote is drawn, but one that shares its first line with the list's marker (`- ```mermaid`) is left as code.
- Every kind of diagram the package knows: flowcharts, sequence, class, state and entity diagrams, gantt charts, pies, git graphs, mind maps, timelines and the rest.

## In Read

- The diagram takes the place of its source, centred on the column of text, at its own size. A small diagram is not scaled up.
- A diagram wider than the column runs past it on both sides, as far as the pane's gutters. Wider than that, it is scaled down to fit. In a side-by-side comparison it stays inside its own side, and on macOS 12 inside the column, where WebKit can't measure the pane from a stylesheet.
- Nothing in a diagram can be clicked, and its text can't be selected. A node the source gives a link to is drawn without the link.
- A block that can't be drawn shows its source as a code block, with the reason under it: the first line of what the package said, such as "Parse error on line 3".

## In Edit

- With the cursor elsewhere, a diagram looks as it does in Read. Clicking it puts the cursor in its source. The arrow keys pass over a drawn diagram, as they pass over a table.
- With the cursor in the block, on either fence or between them, the source shows as a code block with the diagram under it.
- The diagram is drawn again a quarter of a second after the typing stops. Until then the last drawing stays.
- While the source doesn't parse, the last drawing stays, dimmed, and the reason shows between the source and the drawing.

## Closer

A diagram scaled down to fit has small text, and a large one is hard to follow in a column. Any drawn diagram can be opened by itself over the whole window.

- A round button with two arrows shows in the diagram's top right corner while the pointer is over the diagram. It opens the viewer. It is there in Read, in Edit and in a review.
- The viewer opens with the whole diagram in view. A small diagram opens enlarged, up to twice its size.
- **Zoom:** pinch, or hold ⌘ and scroll. What is under the pointer stays under it. The `−` and `+` buttons and the `-` and `+` keys step through fixed sizes, from 25% (or less, if that is what it takes to show all of it) to 800%.
- **Move:** scroll with two fingers, drag, or use the arrow keys.
- The size between the buttons is a button too. It goes from the whole diagram to a closer look and back, and so does a double click. `0` shows the whole diagram and `1` its actual size.
- **Done** or Escape closes it. Escape there does not also leave a review.
- The viewer shows what the diagram on the page shows. If the document changes while it is open, the drawing in it changes too, and if the diagram is removed it closes.
- Pressing the button doesn't move the cursor. After closing, the keyboard is back where it was.

## In a review

- A diagram no change touches is drawn as in Read.
- **Redline:** a diagram with a change in it keeps its source on show, marked up like any other changed text, with its controls. Under the source is the diagram as it is now, drawn from the source without what is struck out. A diagram that was removed shows its struck source and no drawing.
- **Side by side:** a changed diagram shows its source on both sides, each with that side's diagram under it.
- Raw compares the text, as always.

## Colours and type

- Diagrams are drawn in the window's colours: the page, the text, the quiet fill of a code block for boxes, the secondary text colour for lines and arrows. A note in a sequence diagram has the yellow of a question thread.
- They follow the appearance and the theme (spec 005). Changing either draws the diagrams on show again.
- Text is the interface's sans-serif at 14 px, whatever the reading font is. A diagram is a figure, and the package measures its labels in the face it is told, so there is one face.
- Where a diagram tells things apart by colour alone (a pie's slices, a git graph's branches, a timeline's sections), it uses eight colours in a fixed order, with separate steps for the light page and the dark. Past the eighth they come round again.
- Boxes have the plain look, corners rounded a little. A box is as wide as its label.
- A gantt chart's dates read "Jan 12" unless the chart sets its own format.
- Colours a diagram gives its own parts, with `classDef` or `style`, are kept. A box coloured that way without a text colour of its own has the page's text, and where that can't be read on it (a pale box on the dark page, a dark one on the light) the text is set in an ink that can. This covers the boxes and groups of flowcharts, state diagrams and class diagrams.
- A theme a diagram asks for, with a `%%{init}%%` line or frontmatter, is not used: the window's colours are set over whichever theme is named, so the diagram still matches the page.

## What it does not do

- No zooming in place: a diagram too wide for the pane is scaled down on the page, and read at size in the viewer.
- The viewer is opened with the pointer. There is no key or menu item for it.
- The marks Margin draws on text don't show on a drawn diagram: the bar for lines changed since last read, a thread's highlight, a match from Find. They show on the source, in Edit with the cursor there, and in Raw. Tables are the same, except that a drawn table shows a thread's highlight.
- To comment on part of a diagram, select its source in Edit or Raw.
- A diagram inside a list item or a quote is centred on the column like any other. It isn't indented with the list.
- Font Awesome icons in labels (`fa:fa-user`) are not shown. Margin doesn't carry the font.
- Nothing is fetched from the network. An image a diagram names by web address isn't loaded.
- A few of the newer kinds (C4, Cynefin, Wardley maps, event modelling) have colours of their own that the theme doesn't reach, and look out of place on the dark page.

## How it is built

- `src/lib/editor/mermaid.ts` is the only file that touches the package. It reads the window's colours, turns them into the package's theme, draws, and keeps what it has drawn. `DiagramWidget` is what the editor shows.
- The package is several megabytes, in about eighty files. It is fetched the first time a diagram is on show, and each kind of diagram fetches its own part. A document without diagrams fetches none of it.
- `src/lib/editor/preview.ts` decides which blocks are diagrams (`diagramBlock`) and puts the widgets in (`blockField`, which also does tables). They are decorations. The document is never changed.
- `diagramSource` in `preview.ts` is how a view says a diagram's source should stay on show. `src/lib/review/views.ts` uses it for the redline and the side-by-side view.
- A drawing is kept by its source and the colours it was drawn in. Scrolling back to a diagram, or showing it on both sides of a comparison, doesn't draw it twice.
- The package is told `securityLevel: "strict"`: labels are text and never markup. What it returns is put on the page as it is, with its links' addresses taken off. The app's content security policy needs no change.
- The package calls four functions older WebKit doesn't have: `structuredClone`, `Object.hasOwn` and `at` (macOS 12.3) and `Object.groupBy` (macOS 14.4). `fillIn` in `mermaid.ts` supplies each where it is missing, before the package loads.
- `src/lib/editor/viewer.ts` is the viewer. It is given a drawing and knows nothing of the package. Zooming sets the drawing's size inside a box that scrolls, so moving about is the system's scrolling and the text is redrawn sharp at every size. WebKit reports a pinch as `gesturechange`; other engines send a wheel event with Control held. It handles both.
- `mermaid.ts` keeps track of which figure the viewer was opened from. In Edit, opening it takes the keyboard out of the document, which swaps the diagram under its source for one in place of it. The viewer then follows the new figure.
- The styles are under "Diagrams" in `src/styles/editor.css`.
- Nothing in the engine changes.
