# Margin — New files and folders, moving them, trashing files, and seeing or collapsing every folder

> Status: Implemented · Last updated 2026-12-05

The sidebar can make a markdown file or a folder, move files and folders by dragging them, show the folders that hold no markdown, so you can see where you are in the whole project, and close every folder at once.

## Principles

- **Margin makes and moves only what you ask it to.** A markdown file or a folder, by name; a file or folder, by dragging it. Nothing else in the project is created or moved.
- **Only markdown files.** A name without `.md` or `.markdown` gets `.md`.
- **A file you make is yours.** Its first version is by You, and it is read.
- **A file keeps its history wherever it goes.** Moving it is not a change to its content: its versions, threads and read state go with it.
- **Nothing is replaced.** A name that is taken stops a new file, a new folder or a move.
- **What you can't see, you can't make.** A file or folder is made or moved only where the sidebar would list it. A place `.gitignore` hides is refused.

## Making a file or a folder

Where to ask:

- **Right-click** a folder, a file, or the empty part of the list: **New File…** and **New Folder…**, above Reveal in Finder. On a folder they go inside it; on a file, beside it; on the empty part, at the top of the project.
- **The + button** by the Project heading: New File… and New Folder…, at the top of the project.
- **File › New File (⌘N)** and **New Folder (⇧⌘N)** put it beside the document that is open, or at the top of the project if none is.

What happens:

- A field opens in the list, where the new thing will sit, inside its folder. The folder opens if it was closed, the sidebar shows if it was hidden, and any filter is cleared.
- For a file the field shows `.md` after what you type, unless you type an extension of your own.
- **Return** makes it. **Escape** gives up. Clicking away makes it if there is a name, and gives up if there isn't.
- If it can't be made, the field stays and says why underneath: the name is taken, the name has a `/` in it, `.gitignore` would hide it.
- A new file opens in Edit, ready to type in.
- A new folder stays in the list, although it holds no markdown yet, for as long as the window is open.

A project that is a single file has no folder to add to: the menu items are not offered.

## Moving

- **Drag** a file or a folder in the list and let go:
  - on a folder, to move it into that folder;
  - on a file, into the folder that file is in;
  - on the Project heading or the empty part of the list, to the top of the project.
- A drag starts once the pointer has moved 4pt with the button down; less than that is a click. **Escape** stops it.
- While dragging, the name of what is moving follows the pointer, and where it would go is marked: the folder, in the accent colour, or the whole list, outlined, for the top. Nothing is marked where it can't go: the folder it is in already, or a folder into itself or a folder inside it.
- Holding over a closed folder for a moment opens it. Near the top or bottom edge, the list scrolls.
- Files can be dragged from Needs your attention too. While the list is filtered there are no folders to drop on, so nothing drags.
- **A folder moves with everything in it**, files that aren't markdown included.
- The folder it went into opens to show it there. Folders inside a moved folder stay open or closed as they were.
- If the folder already has something of that name, nothing moves, and a message says so.
- **The open document stays open.** What has been typed is saved first, then the document is opened again from where it is now, so its links and images are found from there.
- Links are not rewritten. A relative link in a moved file, or to it from another, may need fixing by hand.

A project that is a single file has nowhere to move to.

## Moving a file to the Trash

- **Right-click** a file: **Move to Trash** (**Delete** on Windows), last in the menu, below Reveal in Finder.
- It goes to the system's Trash (the Recycle Bin on Windows), where it can be put back from. Margin doesn't ask first, as Finder doesn't.
- What was typed in it is saved first, so the copy in the Trash has it.
- It leaves the list. If it was open, the next file that needs your attention opens, or the README, or the first file.
- Its history and threads stay in Margin's store, as for a file deleted by anything else.
- If it can't be moved, it stays, and a message says why.
- Only files, not folders. A project that is a single file can't put its file in the Trash.

## Folders without markdown

- The list shows only folders with markdown somewhere inside them, as before.
- **Show All Folders** shows every other folder too. It is the button with two folders by the Project heading, in the accent colour when on, and **View › Toggle All Folders**. It is remembered, for every project.
- Those folders are dimmed and start closed. They hold only other folders: files that aren't markdown are never listed.
- "Every folder" means every folder Margin looks in: `.gitignore` is respected, and `.git` and `node_modules` are always left out, as for markdown files.
- The filter is unchanged: it finds files.

## Collapsing every folder

- **Collapse Folders**, the button with two chevrons closing on a line, left of Show All Folders, closes every folder in the list, and every folder inside them. Opening a folder afterwards shows its folders still closed.
- It is dimmed when no folder is open.
- It changes only what is shown: nothing is remembered beyond what opening and closing a folder by hand would be.

## How it is built

- The engine's scan already walks every folder. The project's state now carries them (`folders`, paths from the root), refreshed whenever the project is scanned.
- `Project::create_file` and `Project::create_folder` are the only places a file or folder is made. Each checks the name, makes it without replacing anything, and then scans: if the scan doesn't find it, it is removed again and the reason given.
- `create_file` records the file's first revision as the user's and moves the read marker to it, under the same lock the watcher's reconcile takes, so the watcher finds nothing left to record.
- `Project::trash_file` moves a file to the Trash with a function the shell gives it, since only the OS knows where its Trash is, and marks the file deleted under the store lock, so the watcher finds nothing to record. The shell's `trash.rs` uses `NSFileManager` on macOS, the freedesktop.org Trash on Linux (the home one, or the disk's own `.Trash-<uid>` for a project on another disk), and the Recycle Bin through PowerShell on Windows.
- `Project::move_file` and `Project::move_folder` move on disk and then give every file that went its new path in the store, under that same lock, so the watcher sees no deletion and no new file. A file's id doesn't change, and everything about it (revisions, threads, read marker, agents' edits) is kept by id. If a scan afterwards doesn't find all that moved, it is moved back.
- The shell builds the right-click menus and remembers what each was for. Choosing New File or New Folder tells the window which folder; the window asks for the name and calls the engine.
- Dragging is done with pointer events in the web view, not HTML drag and drop, which the window takes over for files dropped on it from Finder.
- What follows the pointer is a layer of its own, moved by a transform once a frame, so moving it repaints nothing beneath it: not the sidebar's glass, not the document. Finding the folder under the pointer and scrolling near an edge happen in that same frame, not on every move a trackpad reports, and while dragging nothing outside the list reacts to the pointer.

## Not in this

Renaming. Deleting a folder, or more than one file at once. Undoing a move or a Move to Trash, other than from the Trash itself. Rewriting links when a file moves. Dragging files in from Finder, or out to it. Templates for new files.
