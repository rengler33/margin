# Margin — Recent projects and recent files

> Status: Implemented · Last updated 2026-12-05

The Welcome window lists recent projects and recent files separately, so a file you were working on is one click away, whichever project it is in. A project can be removed from the lists.

## Principles

- **A project is a folder.** Recent projects lists folders only. A file opened on its own is a file, and is listed with the files.
- **Recent means yours.** A file is recent because you edited it (typing, Revert, Restore, or making it in Margin) in any project, or because you opened it on its own. A change made by an agent, by git or by another app doesn't make a file recent: those are things to review, and the project's unread count already says so.

## What it shows

- **Recent projects**: the four most recently opened folders, with Show More for the rest. Each has its unread count, or when it was last opened; a folder that has moved offers Relink, as before.
- **Recent files**: the ten files most recently edited or opened on their own, newest first. Each shows its name, the folder it is in, and Unread if it has changed since you last read it, or else when you last edited or opened it.
- A file in more than one project (in a folder, and opened on its own) is listed once, for whichever it was most recently in.
- A file deleted from its folder isn't listed. One opened on its own that has moved offers Relink.
- Both lists scroll together above the drop target. With neither, Welcome says there are no projects yet.

## Removing one

- **Remove from Recents**: the × at the end of a recent project's row, where its date is, shown while the row is pointed at. In Welcome and in the main window's project switcher alike: it leaves both.
- Its files leave Recent files too.
- Nothing is deleted. Its history stays, and opening the project again (Open Project Folder…, or dropping it on Welcome) lists it again, as it was.
- A recent file has the same ×. It stays off the list until you edit it, or open it on its own, again. It leaves the list for every project it was listed for.
- A file opened on its own is that project's entry in the switcher too: removing it from either list removes it from both.

## Opening one

- A file in a folder opens that project, showing the file. A file opened on its own opens on its own again.
- The project switcher in the main window is unchanged: it lists recent projects, files opened on their own included.

## How it is built

- A project removed from Recents is marked so in the store (`removed_from_recents`), and opening it clears the mark. A file removed from Recent files has the time it was removed (`removed_from_recents_at`), and is listed again once an edit or an opening is later than that. `Engine::recent_projects` and `Engine::recent_files` leave marked projects out.
- `Engine::recent_files` asks the store for files with a revision by You that isn't a baseline (content that was already there when a project was first opened), and the files of single-file projects, then lists each path once.
- The Welcome window chooses the file a project opens at by remembering it as that project's last file, the same record the main window uses to reopen where you left off (`src/lib/lastfile.ts`; the web view's storage, which every window shares).

## Not in this

Pinning an entry. Recent files in the File menu or the Dock menu. Files an agent edited.
