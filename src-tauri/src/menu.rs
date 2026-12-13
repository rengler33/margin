//! The native menu bar.
//!
//! Items that act on the document (view modes, save, panels) are forwarded to
//! the main window as a `menu` event carrying the item id; the frontend owns
//! what they do. Opening a project is handled here when there is no project
//! window to ask, so it works from Welcome and with no windows at all.

use std::path::Path;

use serde::Serialize;
use tauri::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, Wry};
use tauri_plugin_dialog::DialogExt;

use crate::commands::open_picked;
use crate::session::{AppState, MenuTarget};
use crate::windows;

const OPEN_FOLDER: &str = "open-folder";
const OPEN_FILE: &str = "open-file";
const CLOSE_PROJECT: &str = "close-project";
/// In the sidebar's right-click menu: they act on what it was shown for.
const REVEAL: &str = "tree-reveal";
const NEW_FILE_HERE: &str = "tree-new-file";
const NEW_FOLDER_HERE: &str = "tree-new-folder";
const TRASH: &str = "tree-trash";
/// View › Toggle All Folders and Toggle All Files; the frontend owns the
/// settings.
const TOGGLE_ALL_FOLDERS: &str = "toggle-all-folders";
const TOGGLE_ALL_FILES: &str = "toggle-all-files";
/// Edit › Toggle Vim Mode; the frontend owns this setting too.
const TOGGLE_VIM: &str = "toggle-vim";
/// View › Toggle Code Wrapping; and this one.
const TOGGLE_CODE_WRAP: &str = "toggle-code-wrap";

/// Emitted to the main window when New File or New Folder is chosen from
/// the sidebar's menu: it asks for the name.
const TREE_NEW: &str = "tree:new";

/// Emitted to the main window when Move to Trash is chosen, with the file's
/// id: it saves what was typed in it first, then asks for it to go.
const TREE_TRASH: &str = "tree:trash";

#[derive(Clone, Serialize)]
struct NewInTree<'a> {
    kind: &'a str,
    /// The folder it goes in, as a path from the project's root.
    folder: String,
}

/// What each platform calls showing a file in its file manager.
const REVEAL_LABEL: &str = if cfg!(target_os = "macos") {
    "Reveal in Finder"
} else if cfg!(windows) {
    "Show in File Explorer"
} else {
    "Open Containing Folder"
};

/// Ids forwarded to the frontend untouched.
const FORWARDED: &[&str] = &[
    "new-file",
    "new-folder",
    TOGGLE_ALL_FOLDERS,
    TOGGLE_ALL_FILES,
    TOGGLE_VIM,
    TOGGLE_CODE_WRAP,
    "collapse-section",
    "expand-section",
    "collapse-all",
    "expand-all",
    "save",
    "mode-read",
    "mode-live",
    "mode-source",
    "toggle-sidebar",
    "toggle-inspector",
    "go-to-file",
    "reading-settings",
    "mark-read",
    "review-changes",
    "show-history",
    "go-back",
    "go-forward",
    "comment",
    "find",
];

/// Install the app-wide menu bar (macOS). Other platforms attach the menu to
/// the main window instead; see [`windows`].
pub fn install(app: &AppHandle) -> tauri::Result<()> {
    if cfg!(target_os = "macos") {
        app.set_menu(build(app)?)?;
    }
    Ok(())
}

pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let item = |id: &str, text: &str, accelerator: Option<&str>| {
        MenuItem::with_id(app, id, text, true, accelerator)
    };
    let separator = || PredefinedMenuItem::separator(app);
    let mac = cfg!(target_os = "macos");

    let file = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &item("new-file", "New File…", Some("CmdOrCtrl+N"))?,
            &item("new-folder", "New Folder…", Some("CmdOrCtrl+Shift+N"))?,
            &separator()?,
            &item(OPEN_FOLDER, "Open Project Folder…", Some("CmdOrCtrl+O"))?,
            &item(OPEN_FILE, "Open a Single File…", Some("CmdOrCtrl+Shift+O"))?,
            &separator()?,
            &item("save", "Save", Some("CmdOrCtrl+S"))?,
            &separator()?,
            &item(CLOSE_PROJECT, "Close Project", Some("CmdOrCtrl+Shift+W"))?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;

    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &separator()?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
            &separator()?,
            &item("find", "Find…", Some("CmdOrCtrl+F"))?,
            &separator()?,
            &item(TOGGLE_VIM, "Toggle Vim Mode", None)?,
        ],
    )?;

    let view = Submenu::with_items(
        app,
        "View",
        true,
        &[
            &item("mode-read", "Read", Some("CmdOrCtrl+1"))?,
            &item("mode-live", "Edit", Some("CmdOrCtrl+2"))?,
            &item("mode-source", "Raw", Some("CmdOrCtrl+3"))?,
            &separator()?,
            &item(
                "toggle-sidebar",
                "Toggle Sidebar",
                Some(if mac { "Cmd+Ctrl+S" } else { "Ctrl+B" }),
            )?,
            &item(
                "toggle-inspector",
                "Toggle Inspector",
                Some(if mac { "Cmd+Alt+0" } else { "Ctrl+Alt+0" }),
            )?,
            &item(TOGGLE_ALL_FOLDERS, "Toggle All Folders", None)?,
            &item(TOGGLE_ALL_FILES, "Toggle All Files", None)?,
            &separator()?,
            // Sections under a heading (spec 012). The keys are the ones
            // VS Code folds with.
            &item("collapse-section", "Collapse Section", Some("CmdOrCtrl+Alt+["))?,
            &item("expand-section", "Expand Section", Some("CmdOrCtrl+Alt+]"))?,
            &item("collapse-all", "Collapse All Sections", None)?,
            &item("expand-all", "Expand All Sections", None)?,
            &separator()?,
            &item(TOGGLE_CODE_WRAP, "Toggle Code Wrapping", None)?,
            &item("reading-settings", "Reading Settings…", Some("CmdOrCtrl+,"))?,
            &separator()?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;

    // Brackets would be the Safari habit, but in an editor ⌘[ and ⌘] indent.
    let go = Submenu::with_items(
        app,
        "Go",
        true,
        &[
            &item(
                "go-back",
                "Back",
                Some(if mac { "Cmd+Ctrl+Left" } else { "Alt+Left" }),
            )?,
            &item(
                "go-forward",
                "Forward",
                Some(if mac { "Cmd+Ctrl+Right" } else { "Alt+Right" }),
            )?,
            &separator()?,
            &item("go-to-file", "Go to File…", Some("CmdOrCtrl+P"))?,
        ],
    )?;

    let document = Submenu::with_items(
        app,
        "Document",
        true,
        &[
            &item(
                "review-changes",
                "Review Changes",
                Some("CmdOrCtrl+Shift+D"),
            )?,
            &item("comment", "Comment on Selection", Some("CmdOrCtrl+Alt+M"))?,
            &PredefinedMenuItem::separator(app)?,
            &item("mark-read", "Mark as Read", Some("CmdOrCtrl+Shift+R"))?,
            &PredefinedMenuItem::separator(app)?,
            &item("show-history", "History", Some("CmdOrCtrl+Y"))?,
        ],
    )?;

    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
        ],
    )?;

    if mac {
        let app_menu = Submenu::with_items(
            app,
            "Margin",
            true,
            &[
                &PredefinedMenuItem::about(app, None, None)?,
                &separator()?,
                &PredefinedMenuItem::services(app, None)?,
                &separator()?,
                &PredefinedMenuItem::hide(app, None)?,
                &PredefinedMenuItem::hide_others(app, None)?,
                &PredefinedMenuItem::show_all(app, None)?,
                &separator()?,
                &PredefinedMenuItem::quit(app, None)?,
            ],
        )?;
        Menu::with_items(
            app,
            &[&app_menu, &file, &edit, &view, &go, &document, &window],
        )
    } else {
        Menu::with_items(app, &[&file, &edit, &view, &go, &document, &window])
    }
}

/// Show the menu for a right-click in the sidebar, at the pointer, or for
/// its + button. `reveal`: with Reveal in Finder (or its equivalent), which
/// the + button's menu, being only for adding, leaves out.
pub fn popup_for_tree(
    window: &WebviewWindow,
    target: MenuTarget,
    reveal: bool,
) -> tauri::Result<()> {
    let app = window.app_handle();
    let item = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
    let menu = Menu::new(app)?;
    if target.folder.is_some() {
        menu.append(&item(NEW_FILE_HERE, "New File…")?)?;
        menu.append(&item(NEW_FOLDER_HERE, "New Folder…")?)?;
    }
    if reveal {
        if target.folder.is_some() {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        }
        menu.append(&item(REVEAL, REVEAL_LABEL)?)?;
    }
    if target.file.is_some() {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        menu.append(&item(TRASH, crate::trash::LABEL)?)?;
    }
    app.state::<AppState>().show_tree_menu(menu.clone(), target);
    window.popup_menu(&menu)
}

/// Select `path` in the file manager, opening its folder.
fn reveal(path: &Path) -> Result<(), String> {
    tauri_plugin_opener::reveal_item_in_dir(path)
        .map_err(|e| format!("Couldn't show {} in its folder: {e}", path.display()))
}

pub fn handle_event(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref();
    if matches!(id, REVEAL | NEW_FILE_HERE | NEW_FOLDER_HERE | TRASH) {
        let Some(target) = app.state::<AppState>().tree_menu_target() else {
            return;
        };
        if id == REVEAL {
            report(app, reveal(&target.path));
        } else if id == TRASH {
            if let Some(file) = target.file {
                let _ = app.emit_to(windows::MAIN, TREE_TRASH, file);
            }
        } else if let Some(folder) = target.folder {
            let kind = if id == NEW_FILE_HERE {
                "file"
            } else {
                "folder"
            };
            let _ = app.emit_to(windows::MAIN, TREE_NEW, NewInTree { kind, folder });
        }
        return;
    }
    let forwarded = FORWARDED.contains(&id);
    let project_action = matches!(id, OPEN_FOLDER | OPEN_FILE | CLOSE_PROJECT);
    if !forwarded && !project_action {
        return;
    }
    // With a project window up, it gets first say: it may have unsaved edits
    // to flush before the project underneath it changes.
    if app.get_webview_window(windows::MAIN).is_some() {
        let _ = app.emit_to(windows::MAIN, "menu", id);
        return;
    }
    match id {
        OPEN_FOLDER => {
            let handle = app.clone();
            app.dialog()
                .file()
                .set_title("Open Project Folder")
                .pick_folder(move |picked| report(&handle, open_picked(&handle, picked)));
        }
        OPEN_FILE => {
            let handle = app.clone();
            app.dialog()
                .file()
                .set_title("Open a Markdown File")
                .add_filter("Markdown", &["md", "markdown"])
                .pick_file(move |picked| report(&handle, open_picked(&handle, picked)));
        }
        _ => {}
    }
}

/// Surface a failure from a menu-initiated open in whichever window is up.
fn report<T>(app: &AppHandle, result: Result<T, String>) {
    if let Err(message) = result {
        let _ = app.emit("app:error", message);
    }
}
