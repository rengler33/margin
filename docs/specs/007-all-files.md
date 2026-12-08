# Margin — Every file in the sidebar

> Status: Implemented · Last updated 2026-12-07

The sidebar can list the files that aren't markdown, so you can see everything in the project. They stay hidden until you ask for them. Clicking one opens it in its own application.

## Showing them

- **Show All Files** is the button with an eye by the Project heading, between Show All Folders and +. It is in the accent colour when on. **View › Toggle All Files** does the same.
- It is off at first. Margin remembers it for every project, as it does Show All Folders.
- A project that is a single file has nothing else to list, and has no button.

## What is listed

- Every file Margin walks past when it looks for markdown. `.gitignore` is respected, and `.git` and `node_modules` are left out, as for markdown.
- Dotfiles are listed (`.gitignore`, `.env`), as dotfolders already are. The files a file manager keeps for itself are not: `.DS_Store`, `Thumbs.db`, `desktop.ini`.
- A file sits in its folder among the markdown, in one list by name.
- A folder that holds files but no markdown is listed too. It is dimmed and starts closed, as under Show All Folders. An empty folder still needs Show All Folders.
- The number by a closed folder still counts markdown only.
- A file that appears, goes or is renamed outside Margin shows up or leaves the list as markdown does.

## Telling them apart

- While every file is listed, markdown names are in a heavier weight (600) and the other names are in the quieter text colour.
- With the others hidden nothing changes: markdown names are in the regular weight, as before.
- The other files carry none of what Margin keeps for markdown: no unread dot, no thread count, no git mark, and they are never the selected row.
- Needs your attention is unchanged. It only ever lists markdown.

## Opening one

- A click hands the file to the application the system has for it, as opening it in Finder would: an `.xlsx` opens in Excel, a `.png` in Preview.
- The document open in Margin stays as it is.
- That includes anything the system would run. A `.command` file or a shell script with no extension runs in Terminal, as it does from Finder.
- If the system can't open it, a message says so.
- Only a file the sidebar lists can be opened this way. The engine checks the path against its last look at the disk, so nothing outside the project and nothing `.gitignore` hides is handed over.

## Its menu

- A right-click offers **New File…** and **New Folder…**, which go beside it, and **Reveal in Finder**.
- There is no Move to Trash. That is for markdown, which keeps its history in Margin.

## Dragging

- A file that isn't markdown can't be dragged.
- A drop on one goes into the folder it is in, as a drop on a markdown file does.
- A folder still moves with everything in it.

## What spec 003 said

Spec 003 says files that aren't markdown are never listed. They are now, when asked for. The rest of it stands, including that Margin makes only markdown files and folders.

## How it is built

- The scan already walks every file. It now keeps the paths of the ones that aren't markdown (`Scan::others`), and the project's state carries them (`otherFiles`, paths from the root, sorted), beside `folders`.
- They are in the state whether or not they are shown, so a move or a change on disk updates markdown and the rest in one step. They are paths only. Margin reads none of them and records nothing about them.
- `Project::other_file_path` gives the place on disk of a listed file and refuses anything else. The shell's `open_other_file` command passes that to the opener plugin's `open_path`.
- `buildTree` in `src/lib/tree.ts` takes the other files as a third list and merges them into each folder's files. A folder's count is still its markdown.
- The setting is `allFiles`, the window's, stored as `allFolders` is.
- The watcher needed nothing new. A file of any kind appearing or going already makes it look again.

## Not in this

Previewing other files in Margin (images, PDFs, code). Dragging them, renaming them or moving them to the Trash. Finding them in Go to File. Choosing which application opens one. Hiding more kinds of file than `.gitignore` does.
