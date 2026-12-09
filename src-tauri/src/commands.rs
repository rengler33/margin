//! Commands the frontend can invoke. Each is a direct call into
//! `margin-core`; errors cross the bridge as display-ready strings.
//!
//! All commands are `async` so that file and database work stays off the
//! main thread.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use margin_core::{
    AgentState, CommitInfo, ExternalSession, FileChange, FileChangeKind, FileDiff, FileDoc,
    HunkRef, NewThread, Point, Project, ProjectState, RecentFile, RecentProject, RevisionInfo,
    RunInfo, SaveOutcome, SessionScope, ThreadInfo, ThreadStatus, Timeline, TurnInfo,
};
use serde::Deserialize;
use tauri::{AppHandle, Emitter, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::session::{emit_project, AppState, MenuTarget, FILE_CHANGED};
use crate::{menu, trash, windows};

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn project(state: &AppState) -> CmdResult<Arc<Project>> {
    state
        .project()
        .ok_or_else(|| "No project is open".to_string())
}

#[tauri::command(async)]
pub fn recent_projects(state: State<'_, AppState>) -> CmdResult<Vec<RecentProject>> {
    state.engine.recent_projects().map_err(err)
}

/// The Welcome window's Recent files.
#[tauri::command(async)]
pub fn recent_files(state: State<'_, AppState>) -> CmdResult<Vec<RecentFile>> {
    state.engine.recent_files(RECENT_FILES).map_err(err)
}

/// How many recent files Welcome lists.
const RECENT_FILES: usize = 10;

/// Open a folder or a single markdown file and switch to the main window.
#[tauri::command(async)]
pub fn open_project(app: AppHandle, path: PathBuf) -> CmdResult<ProjectState> {
    windows::open_project(&app, &path).map_err(err)
}

/// Show the folder picker; `None` if the user cancelled.
#[tauri::command(async)]
pub fn pick_project_folder(app: AppHandle) -> CmdResult<Option<ProjectState>> {
    let picked = app
        .dialog()
        .file()
        .set_title("Open Project Folder")
        .blocking_pick_folder();
    open_picked(&app, picked)
}

/// Show the file picker for a single markdown file.
#[tauri::command(async)]
pub fn pick_single_file(app: AppHandle) -> CmdResult<Option<ProjectState>> {
    let picked = app
        .dialog()
        .file()
        .set_title("Open a Markdown File")
        .add_filter("Markdown", &["md", "markdown"])
        .blocking_pick_file();
    open_picked(&app, picked)
}

pub fn open_picked(
    app: &AppHandle,
    picked: Option<tauri_plugin_dialog::FilePath>,
) -> CmdResult<Option<ProjectState>> {
    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(err)?;
    windows::open_project(app, &path).map(Some).map_err(err)
}

#[tauri::command(async)]
pub fn current_project(state: State<'_, AppState>) -> CmdResult<Option<ProjectState>> {
    match state.project() {
        Some(project) => project.state().map(Some).map_err(err),
        None => Ok(None),
    }
}

/// Close the project and go back to the welcome window.
#[tauri::command(async)]
pub fn close_project(app: AppHandle) -> CmdResult<()> {
    windows::close_project(&app).map_err(err)
}

#[tauri::command(async)]
pub fn relink_project(app: AppHandle, state: State<'_, AppState>, id: String) -> CmdResult<bool> {
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("Locate Project Folder")
        .blocking_pick_folder()
    else {
        return Ok(false);
    };
    let path = picked.into_path().map_err(err)?;
    state.engine.relink_project(&id, &path).map_err(err)?;
    Ok(true)
}

/// Leave a project out of Recent projects, and the project switcher, until
/// it is next opened. Its history stays.
#[tauri::command(async)]
pub fn remove_recent_project(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    state.engine.remove_from_recents(&id).map_err(err)
}

/// Leave a file out of Recent files until it is edited, or opened on its
/// own, again.
#[tauri::command(async)]
pub fn remove_recent_file(state: State<'_, AppState>, path: String) -> CmdResult<()> {
    state.engine.remove_recent_file(&path).map_err(err)
}

#[tauri::command(async)]
pub fn forget_project(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    if state.project().is_some_and(|p| p.id() == id) {
        return Err("Close the project before removing it".into());
    }
    state.engine.forget_project(&id).map_err(err)
}

#[tauri::command(async)]
pub fn read_file(state: State<'_, AppState>, file_id: i64) -> CmdResult<FileDoc> {
    project(&state)?.read_file(file_id).map_err(err)
}

/// What was right-clicked in the sidebar.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TreeItem {
    File {
        id: i64,
    },
    /// By its path from the project's root.
    Folder {
        path: String,
    },
    /// A file that isn't markdown, by its path from the project's root.
    Other {
        path: String,
    },
    /// The list itself: its empty part.
    Project,
    /// The + button by the list's heading: only what adds to the project.
    Add,
}

/// Show the right-click menu for something in the sidebar. Returns once it
/// has closed where the platform waits for that (macOS, Windows).
#[tauri::command(async)]
pub fn tree_menu(
    window: WebviewWindow,
    state: State<'_, AppState>,
    item: TreeItem,
) -> CmdResult<()> {
    let project = project(&state)?;
    // A project that is one file has no folder of its own to add to.
    let addable = project.single_file().is_none();
    let reveal = !matches!(item, TreeItem::Add);
    let target = match item {
        TreeItem::File { id } => {
            let path = project.file_path(id).map_err(err)?;
            let folder = project
                .rel_path(&path)
                .map(|rel| match rel.rsplit_once('/') {
                    Some((folder, _)) => folder.to_string(),
                    None => String::new(),
                });
            MenuTarget {
                path,
                folder: folder.filter(|_| addable),
                // Nor can it put its one file in the Trash.
                file: addable.then_some(id),
            }
        }
        TreeItem::Folder { path } => MenuTarget {
            path: project.folder_path(&path).map_err(err)?,
            folder: Some(path),
            file: None,
        },
        // A new file or folder goes beside it, as beside a markdown file.
        // Only markdown goes to the Trash from here.
        TreeItem::Other { path } => MenuTarget {
            path: project.other_file_path(&path).map_err(err)?,
            folder: Some(match path.rsplit_once('/') {
                Some((folder, _)) => folder.to_string(),
                None => String::new(),
            }),
            file: None,
        },
        TreeItem::Project | TreeItem::Add => MenuTarget {
            path: project.path().to_path_buf(),
            folder: addable.then(String::new),
            file: None,
        },
    };
    menu::popup_for_tree(&window, target, reveal).map_err(|e| e.to_string())
}

/// Open one of the project's files that isn't markdown in the application
/// the system has for it, as opening it in the file manager would. `path`
/// is from the project's root.
#[tauri::command(async)]
pub fn open_other_file(state: State<'_, AppState>, path: String) -> CmdResult<()> {
    let abs = project(&state)?.other_file_path(&path).map_err(err)?;
    tauri_plugin_opener::open_path(&abs, None::<&str>).map_err(|e| {
        let name = abs.file_name().unwrap_or_default().to_string_lossy();
        format!("Couldn't open “{name}”: {e}")
    })
}

/// Make an empty markdown file in one of the project's folders, and return
/// its id.
#[tauri::command(async)]
pub fn create_file(
    app: AppHandle,
    state: State<'_, AppState>,
    folder: String,
    name: String,
) -> CmdResult<i64> {
    let project = project(&state)?;
    let doc = project.create_file(&folder, &name).map_err(err)?;
    emit_project(&app, &project);
    Ok(doc.file_id)
}

/// Make an empty folder in one of the project's folders, and return its
/// path from the project's root.
#[tauri::command(async)]
pub fn create_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    folder: String,
    name: String,
) -> CmdResult<String> {
    let project = project(&state)?;
    let made = project.create_folder(&folder, &name).map_err(err)?;
    state.sync_watched_dirs(&project);
    emit_project(&app, &project);
    Ok(made)
}

/// Move one of the project's markdown files to the Trash. Its history stays.
#[tauri::command(async)]
pub fn trash_file(app: AppHandle, state: State<'_, AppState>, file_id: i64) -> CmdResult<()> {
    let project = project(&state)?;
    project.trash_file(file_id, trash::trash).map_err(err)?;
    emit_project(&app, &project);
    Ok(())
}

/// Move a markdown file into one of the project's folders (`""` is the
/// top), and return its new path from the root.
#[tauri::command(async)]
pub fn move_file(
    app: AppHandle,
    state: State<'_, AppState>,
    file_id: i64,
    into: String,
) -> CmdResult<String> {
    let project = project(&state)?;
    let moved = project.move_file(file_id, &into).map_err(err)?;
    emit_project(&app, &project);
    Ok(moved)
}

/// Move a folder, and everything in it, into another of the project's
/// folders, and return its new path from the root.
#[tauri::command(async)]
pub fn move_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    into: String,
) -> CmdResult<String> {
    let project = project(&state)?;
    let moved = project.move_folder(&path, &into).map_err(err)?;
    state.sync_watched_dirs(&project);
    emit_project(&app, &project);
    Ok(moved)
}

#[tauri::command(async)]
pub fn save_file(
    app: AppHandle,
    state: State<'_, AppState>,
    file_id: i64,
    content: String,
    base_hash: String,
) -> CmdResult<SaveOutcome> {
    let project = project(&state)?;
    let outcome = project
        .save_file(file_id, &content, &base_hash)
        .map_err(err)?;
    emit_project(&app, &project);
    Ok(outcome)
}

#[tauri::command(async)]
pub fn mark_read(app: AppHandle, state: State<'_, AppState>, file_id: i64) -> CmdResult<()> {
    let project = project(&state)?;
    project.mark_read(file_id).map_err(err)?;
    emit_project(&app, &project);
    Ok(())
}

#[tauri::command(async)]
pub fn file_timeline(state: State<'_, AppState>, file_id: i64) -> CmdResult<Timeline> {
    project(&state)?.timeline(file_id).map_err(err)
}

/// Recent turns across the whole project, optionally only those whose
/// changed text contains `query`.
#[tauri::command(async)]
pub fn project_timeline(
    state: State<'_, AppState>,
    limit: usize,
    query: Option<String>,
) -> CmdResult<Vec<TurnInfo>> {
    project(&state)?
        .project_timeline(limit, query.as_deref())
        .map_err(err)
}

#[tauri::command(async)]
pub fn project_commits(state: State<'_, AppState>, limit: usize) -> CmdResult<Vec<CommitInfo>> {
    Ok(project(&state)?.recent_commits(limit))
}

#[tauri::command(async)]
pub fn content_at(state: State<'_, AppState>, file_id: i64, point: Point) -> CmdResult<String> {
    project(&state)?.content_at(file_id, &point).map_err(err)
}

#[tauri::command(async)]
pub fn file_diff(
    state: State<'_, AppState>,
    file_id: i64,
    from: Point,
    to: Point,
) -> CmdResult<FileDiff> {
    project(&state)?.diff(file_id, &from, &to).map_err(err)
}

#[tauri::command(async)]
pub fn keep_change(
    app: AppHandle,
    state: State<'_, AppState>,
    file_id: i64,
    hunk: HunkRef,
) -> CmdResult<FileDiff> {
    let project = project(&state)?;
    let diff = project.keep_change(file_id, hunk).map_err(err)?;
    emit_project(&app, &project);
    Ok(diff)
}

#[tauri::command(async)]
pub fn revert_change(
    app: AppHandle,
    state: State<'_, AppState>,
    file_id: i64,
    from: Point,
    hunk: HunkRef,
) -> CmdResult<FileDiff> {
    let project = project(&state)?;
    let diff = project.revert_change(file_id, &from, hunk).map_err(err)?;
    announce_write(
        &app,
        &project,
        &diff.rel_path,
        file_id,
        diff.to.revision.clone(),
    );
    Ok(diff)
}

#[tauri::command(async)]
pub fn restore_version(
    app: AppHandle,
    state: State<'_, AppState>,
    file_id: i64,
    point: Point,
) -> CmdResult<FileDoc> {
    let project = project(&state)?;
    let doc = project.restore(file_id, &point).map_err(err)?;
    announce_write(
        &app,
        &project,
        &doc.rel_path,
        file_id,
        Some(doc.revision.clone()),
    );
    Ok(doc)
}

/// The engine wrote a file on the user's behalf (a revert, a restore): tell
/// the windows the same way a change from outside would be told, so an open
/// editor picks it up.
fn announce_write(
    app: &AppHandle,
    project: &Project,
    rel_path: &str,
    file_id: i64,
    revision: Option<RevisionInfo>,
) {
    let _ = app.emit(
        FILE_CHANGED,
        FileChange {
            file_id,
            rel_path: rel_path.to_string(),
            kind: FileChangeKind::Modified,
            revision,
        },
    );
    emit_project(app, project);
}

// ── Agents ──────────────────────────────────────────────────────────────────
//
// Each of these changes what `agent_state` returns; the runner announces
// that itself (`agent:updated`), so none of them needs to.

#[tauri::command(async)]
pub fn agent_state(app: AppHandle, state: State<'_, AppState>) -> CmdResult<AgentState> {
    state.runner(&app).state(&*project(&state)?).map_err(err)
}

/// Queue one run for these threads. Returns at once.
#[tauri::command(async)]
pub fn send_threads(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_ids: Vec<i64>,
) -> CmdResult<RunInfo> {
    state
        .runner(&app)
        .send(&*project(&state)?, &thread_ids)
        .map_err(err)
}

#[tauri::command(async)]
pub fn stop_run(app: AppHandle, state: State<'_, AppState>, run_id: i64) -> CmdResult<()> {
    state
        .runner(&app)
        .stop(&*project(&state)?, run_id)
        .map_err(err)
}

#[tauri::command(async)]
pub fn new_agent_session(app: AppHandle, state: State<'_, AppState>) -> CmdResult<()> {
    state
        .runner(&app)
        .new_session(&*project(&state)?)
        .map_err(err)
}

/// The agent's own sessions, in this project's folder or in every other,
/// for "Start from an Existing Session".
#[tauri::command(async)]
pub fn agent_sessions(
    app: AppHandle,
    state: State<'_, AppState>,
    scope: SessionScope,
) -> CmdResult<Vec<ExternalSession>> {
    state
        .runner(&app)
        .external_sessions(&*project(&state)?, scope)
        .map_err(err)
}

#[tauri::command(async)]
pub fn start_from_session(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
) -> CmdResult<()> {
    state
        .runner(&app)
        .start_from(&*project(&state)?, &session_id)
        .map_err(err)
}

#[tauri::command(async)]
pub fn set_project_agent(
    app: AppHandle,
    state: State<'_, AppState>,
    agent: String,
) -> CmdResult<()> {
    state
        .runner(&app)
        .set_agent(&*project(&state)?, &agent)
        .map_err(err)
}

#[tauri::command(async)]
pub fn set_default_agent(
    app: AppHandle,
    state: State<'_, AppState>,
    agent: String,
) -> CmdResult<()> {
    state.runner(&app).set_default_agent(&agent).map_err(err)?;
    if let Some(project) = state.project() {
        crate::session::emit_agent(&app, project.id());
    }
    Ok(())
}

// ── Threads ─────────────────────────────────────────────────────────────────

#[tauri::command(async)]
pub fn list_threads(state: State<'_, AppState>, file_id: i64) -> CmdResult<Vec<ThreadInfo>> {
    project(&state)?.threads(file_id).map_err(err)
}

#[tauri::command(async)]
pub fn create_thread(
    app: AppHandle,
    state: State<'_, AppState>,
    file_id: i64,
    thread: NewThread,
) -> CmdResult<ThreadInfo> {
    let project = project(&state)?;
    let thread = project.create_thread(file_id, thread).map_err(err)?;
    emit_project(&app, &project);
    Ok(thread)
}

#[tauri::command(async)]
pub fn reply_thread(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: i64,
    body: String,
) -> CmdResult<ThreadInfo> {
    let project = project(&state)?;
    let thread = project.reply(thread_id, &body).map_err(err)?;
    emit_project(&app, &project);
    Ok(thread)
}

#[tauri::command(async)]
pub fn set_thread_status(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: i64,
    status: ThreadStatus,
) -> CmdResult<ThreadInfo> {
    let project = project(&state)?;
    let thread = project.set_thread_status(thread_id, status).map_err(err)?;
    emit_project(&app, &project);
    Ok(thread)
}

#[tauri::command(async)]
pub fn delete_thread(app: AppHandle, state: State<'_, AppState>, thread_id: i64) -> CmdResult<()> {
    let project = project(&state)?;
    project.delete_thread(thread_id).map_err(err)?;
    emit_project(&app, &project);
    Ok(())
}

/// Where the editor found each thread's text: `(thread id, offset)` pairs.
#[tauri::command(async)]
pub fn remember_anchors(
    state: State<'_, AppState>,
    file_id: i64,
    found: Vec<(i64, i64)>,
) -> CmdResult<()> {
    project(&state)?
        .remember_anchors(file_id, &found)
        .map_err(err)
}

#[tauri::command(async)]
pub fn get_settings(state: State<'_, AppState>) -> CmdResult<HashMap<String, String>> {
    state.engine.settings().map_err(err)
}

/// Persist a setting and tell every window, so they stay in step.
#[tauri::command(async)]
pub fn set_setting(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    value: String,
) -> CmdResult<()> {
    use crate::windows::{appearance, apply_appearance, THEME};
    // Most theme changes are to the colours: only a change of light or dark
    // goes to the windows.
    let before = if key == THEME {
        state.engine.setting(THEME).map_err(err)?
    } else {
        None
    };
    state.engine.set_setting(&key, &value).map_err(err)?;
    if key == THEME && appearance(before.as_deref().unwrap_or_default()) != appearance(&value) {
        apply_appearance(&app, &value);
    }
    let _ = app.emit("settings:changed", (key, value));
    Ok(())
}

/// An uncaught error in the frontend. There is no console to look at in a
/// shipped app, so these go to stderr where a bug report can pick them up.
#[tauri::command(async)]
pub fn report_error(message: String) {
    eprintln!("margin: frontend error: {message}");
}

/// The web view's half of the startup trace: each stage it reached, as
/// milliseconds since the Unix epoch. Only sent under `MARGIN_TRACE`.
#[tauri::command(async)]
pub fn startup_trace(marks: Vec<(String, f64)>) {
    for (label, at) in marks {
        crate::trace::point_at(at, &format!("page: {label}"));
    }
}
