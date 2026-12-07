# Margin — Go to File

> Status: Implemented · Last updated 2026-12-07

⌘P opens a field over the window. Type part of a file's name, pick from what it finds with the arrow keys, and Return opens it. It works as Quick Open does in Zed and VS Code, and it works with the sidebar hidden.

## What it shows

- A field at the top of the window, centred, with the list of files under it. The document stays in sight behind it, undimmed.
- Each row is the file's name, then the folder it is in, smaller and quieter. A file that has changed since you last read it has its dot.
- With nothing typed, the files you visited in this window come first, the latest first, and then the rest of the project by path. The open document is not counted among the visited ones, so the first row is the file you were in before it. ⌘P then Return goes back to that file, and doing it again comes back.
- With something typed, it lists the files that match, the best first. Matching is what the sidebar's filter had (see the decisions log, 2026-12-06): each word's letters in order but not side by side, the words in any order, a match in the name counting double. Of two files that match equally well, the one visited later comes first.
- The letters that matched are in bold, in the name and in the folder.
- It lists 100 files at most. If more match, a line under them says how many, and typing more of the name finds them.

## Keys

- **↓ and ↑** move the choice a row. Past the last row it comes round to the first, and the other way.
- **⌃N and ⌃P** do the same on a Mac. **Page Down and Page Up** move eight rows.
- **Return** opens the chosen file. **Escape** closes without opening anything.
- **⌘P** again closes it.
- The first row is chosen as soon as it opens, and again whenever what is typed changes.

## Pointer

- Moving the pointer over a row chooses it. A click opens it.
- A press anywhere outside closes it.
- The list scrolling under a pointer that isn't moving doesn't change the choice, so the arrow keys aren't fought by where the pointer happens to be.

## Where the keyboard goes

- While it is open the field keeps the keyboard. Pressing on a row doesn't take it.
- Closed without a choice, the keyboard goes back to where it was.
- After a choice, the keyboard is in the document if it was in the document before, so you can go on typing in the new file. Opened from anywhere else, the new document is not focused. In Edit a focused document shows its markdown syntax on the line the cursor is on, and a file opened to be read shouldn't.
- If something else takes the keyboard while it is open (a menu command, say), it closes. Switching to another app doesn't close it.

## The sidebar's filter

- The filter field at the top of the sidebar, which had ⌘P, is taken out for now, along with View ▸ Filter Files…. The sidebar always shows the whole project.
- Go to File is on the Go menu, as Go to File… (⌘P; Ctrl+P on Windows and Linux).
- What spec 003 says about a filtered list (a new file clears the filter, nothing drags while filtering) no longer applies.

## How it is built

- `src/lib/gotofile.ts` decides what is listed and in what order (`goToFile`), keeps the order files were visited in (`visited`), and cuts a match into the name and folder a row shows (`shown`). It has no state and is tested on its own.
- Matching is `filterFiles` in `src/lib/tree.ts`, written for the sidebar's filter, which now takes an order to break ties with.
- The window keeps the files visited (`app.recent`), added to wherever a document is shown: the sidebar, a link, Back and Forward, Go to File itself. It is forgotten when the project changes. It is not stored.
- `src/lib/components/GoToFile.svelte` is the field and the list. `MainWindow.svelte` opens it for the menu's `go-to-file` and hands the keyboard back afterwards.
- Nothing in the engine or across the bridge changes: the files are the ones the project already lists.

## Not in this

Going to a line (`file:42`) or a heading. Files outside the project, or ones that aren't markdown. Commands (a command palette). Searching inside files. Remembering visited files between launches.
