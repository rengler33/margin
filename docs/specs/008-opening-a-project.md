# Margin — Opening a project

> Status: Implemented · Last updated 2026-12-08

A project opened for the first time shows nothing but a button, Open a file. A project you have been in before opens where you left it. A file opens in Read the first time, and after that in the mode you left it in.

## The first time

- The window opens with no document, the sidebar hidden and the right-hand panel hidden, whatever they were in the last project. In the middle is one button, **Open a file**.
- The button shows the sidebar, to choose a file from. The sidebar's own button in the toolbar does the same, and so does anything else that needs the sidebar, such as New File.
- With the sidebar showing and still no document, the middle says to choose a file from it.
- Go to File (⌘P) works from the start, with the sidebar hidden or not.
- Once a file is open the window is as it is for any project. The right-hand panel shows if it was showing in the last project, and its button is in the toolbar.
- Margin no longer picks a file for you. It used to open one with unread changes, or the README, or the first file in the list.

## Coming back

- A project opens at the file that was open in it last, with the sidebar and the panel as you last had them.
- It opens in the mode you were last in: Read, Edit or Raw. That is one setting for every project, as before, and it is the mode of the last file you had open anywhere.
- A file opened from Welcome's Recent files opens that file, as before.
- If the last file has since been deleted, the project opens as it does the first time.
- A file renamed or moved while it is open is still the last file.

## The mode a file opens in

- A file opened for the first time in the window opens in Read, whatever mode the file before it was in. You read a file before you edit it.
- A file you go back to opens in the mode you left it in. That holds from the sidebar, from Go to File, from a link, and with Back and Forward.
- So each file has its own mode while the window is open, as it has its own cursor and scroll position. The switch in the toolbar sets it for the file on screen.
- A file you make in Margin opens in Edit, ready to type in, as before.
- Only the last file's mode is kept when Margin quits. After that every other file is new to the window again and opens in Read.
- Opening another project forgets them too.
- Going from a file in Edit to one in Read leaves nothing to type into, so the keyboard doesn't follow. Between two files in Edit or Raw it still does.

## With no document

These hold whenever no file is open, which also happens when the open file is deleted or moved to the Trash.

- The toolbar has the project's name and no mode switch.
- The right-hand panel is hidden and has no button. Everything in it is about one file. Toggle Inspector, Show History and Reading Settings do nothing.
- If the sidebar is hidden, the middle has the Open a file button. Otherwise it says to choose a file.
- A project of one file opened on its own always shows that file.
- A folder with no markdown says so, as before, and has no button.

## How it is built

- All of it is in the window. `App.starting` (`src/lib/app.svelte.ts`) is set when a project is adopted with no file to go back to, and keeps both panels hidden without touching the settings that remember them. Showing the sidebar or opening a file ends it.
- `fileToResume` (`src/lib/lastfile.ts`) chooses the file a project opens at. The last file is kept by path in the web view's storage, as before, and `App.setProject` now writes the new path when the open file moves.
- Whether a project is new is whether it has a last file. Nothing is asked of the engine.
- `App.show` notes the mode of the file being left and sets the mode of the one being opened. The stored `mode` setting is written on every change, so it is always the mode of the file on screen. The window ignores that setting when the store sends it back, since two changes in a row would otherwise undo each other.
- The editor doesn't switch the mode of the document on screen while another is being loaded (`Editor.svelte`). The new document is made in its own mode.

## Not in this

Modes kept for each file between launches. The sidebar and the panel kept for each project. A way to make a new file from the empty window, other than File ▸ New File.
