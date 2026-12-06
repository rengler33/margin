//! The open project and its watcher.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use margin_core::agents::Agents;
use margin_core::git::GitRepo;
use margin_core::watch::{Batch, ProjectWatcher, Targets};
use margin_core::{Engine, Project, ProjectState, Runner, RunnerConfig};
use tauri::menu::Menu;
use tauri::{AppHandle, Emitter, Manager, Wry};

use crate::process::OsProcesses;

/// Emitted with the full [`ProjectState`] whenever anything in it may have
/// changed: files, unread markers, git status.
pub const PROJECT_UPDATED: &str = "project:updated";
/// Emitted with a `FileChange` for each file that changed on disk.
pub const FILE_CHANGED: &str = "file:changed";
/// Emitted with the open project's `AgentState` whenever its runs, its
/// session or its agent change.
pub const AGENT_UPDATED: &str = "agent:updated";
/// Emitted when the `margin` command has written to the database: threads
/// and authorship may have changed under the windows.
pub const STORE_CHANGED: &str = "store:changed";

/// How often to look for writes by the `margin` command.
const STORE_POLL: Duration = Duration::from_millis(400);

pub struct Session {
    pub project: Arc<Project>,
    watcher: ProjectWatcher,
}

/// What a right-click menu in the sidebar was shown for.
#[derive(Debug, Clone)]
pub struct MenuTarget {
    /// What Reveal shows in the file manager.
    pub path: PathBuf,
    /// The folder a new file or folder would go in, as a path from the
    /// project's root. `None` where nothing can be added.
    pub folder: Option<String>,
    /// The file Move to Trash would take; `None` for anything else.
    pub file: Option<i64>,
}

pub struct AppState {
    pub engine: Engine,
    session: Mutex<Option<Session>>,
    runner: OnceLock<Runner>,
    /// The right-click menu last shown in the sidebar, and what it was for.
    tree_menu: Mutex<Option<(Menu<Wry>, MenuTarget)>>,
}

impl AppState {
    pub fn new(engine: Engine) -> AppState {
        AppState {
            engine,
            session: Mutex::new(None),
            runner: OnceLock::new(),
            tree_menu: Mutex::new(None),
        }
    }

    /// Remember the menu being shown in the sidebar. It is kept until the
    /// next one: where showing a menu doesn't wait for it to close, it has
    /// to outlive the call that showed it.
    pub fn show_tree_menu(&self, menu: Menu<Wry>, target: MenuTarget) {
        *self.tree_menu.lock().unwrap_or_else(|e| e.into_inner()) = Some((menu, target));
    }

    /// What the last right-click menu in the sidebar was for.
    pub fn tree_menu_target(&self) -> Option<MenuTarget> {
        let shown = self.tree_menu.lock().unwrap_or_else(|e| e.into_inner());
        shown.as_ref().map(|(_, target)| target.clone())
    }

    /// The queue that sends threads to agents. Made on first use, off the
    /// main thread: finding the agents' tools means asking the login shell
    /// for its `PATH`, which can take a moment.
    pub fn runner(&self, app: &AppHandle) -> &Runner {
        self.runner.get_or_init(|| {
            let app = app.clone();
            self.engine.runner(RunnerConfig {
                agents: Agents::builtin(),
                processes: Arc::new(OsProcesses),
                env: crate::environment::resolve(),
                margin: std::env::current_exe().unwrap_or_else(|_| "margin".into()),
                on_change: Box::new(move |project_id| emit_agent(&app, project_id)),
            })
        })
    }

    /// Stop every run, as the app quits. Nothing to do if none was started.
    pub fn stop_runs(&self) {
        if let Some(runner) = self.runner.get() {
            runner.stop_all();
        }
    }

    fn session(&self) -> MutexGuard<'_, Option<Session>> {
        self.session.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The open project, if any.
    pub fn project(&self) -> Option<Arc<Project>> {
        self.session().as_ref().map(|s| s.project.clone())
    }

    /// Stop watching and forget the open project.
    pub fn close(&self) {
        self.session().take();
    }

    /// Open `path` as the current project and start watching it.
    pub fn open(&self, app: &AppHandle, path: &Path) -> Result<ProjectState, margin_core::Error> {
        let project = Arc::new(self.engine.open_project(path)?);
        let state = project.state()?;

        // Let the web view load images that live in the project. Read-only,
        // and nothing outside the project folder.
        let _ = app
            .asset_protocol_scope()
            .allow_directory(project.root(), true);

        let git = GitRepo::discover(project.root());
        let mut git_dirs = Vec::new();
        if let Some(git) = &git {
            git_dirs.push(git.git_dir());
            let common = git.common_dir();
            if !git_dirs.contains(&common) {
                git_dirs.push(common);
            }
        }
        let targets = Targets {
            root: project.root().to_path_buf(),
            single_file: project.single_file().map(str::to_string),
            dirs: project.watch_dirs()?,
            git_dirs,
        };

        let watcher = {
            let app = app.clone();
            let project = project.clone();
            ProjectWatcher::start(targets, move |batch| on_batch(&app, &project, batch))?
        };
        *self.session() = Some(Session { project, watcher });
        Ok(state)
    }

    /// Watch the folders the project has now: after a scan found folders
    /// come or go, or after one was made or moved here.
    pub fn sync_watched_dirs(&self, project: &Project) {
        let mut session = self.session();
        if let Some(session) = session.as_mut() {
            if session.project.id() == project.id() {
                if let Ok(dirs) = project.watch_dirs() {
                    session.watcher.sync_dirs(&dirs);
                }
            }
        }
    }
}

/// Something changed on disk: record it, then tell the windows.
fn on_batch(app: &AppHandle, project: &Arc<Project>, batch: Batch) {
    let state = app.state::<AppState>();
    if batch.rescan {
        state.sync_watched_dirs(project);
    }
    match project.reconcile(&batch.paths) {
        Ok(changes) => {
            for change in &changes {
                let _ = app.emit(FILE_CHANGED, change);
            }
        }
        Err(e) => eprintln!("margin: reconcile failed: {e}"),
    }
    // Always refresh: a commit changes git status without touching a file.
    emit_project(app, project);
}

pub fn emit_project(app: &AppHandle, project: &Project) {
    match project.state() {
        Ok(state) => {
            let _ = app.emit(PROJECT_UPDATED, state);
        }
        Err(e) => eprintln!("margin: couldn't read project state: {e}"),
    }
}

/// Tell the windows about the open project's agent, if `project_id` is it.
pub fn emit_agent(app: &AppHandle, project_id: &str) {
    let state = app.state::<AppState>();
    let (Some(runner), Some(project)) = (state.runner.get(), state.project()) else {
        return;
    };
    if project.id() != project_id {
        return;
    }
    match runner.state(&project) {
        Ok(agent) => {
            let _ = app.emit(AGENT_UPDATED, agent);
        }
        Err(e) => eprintln!("margin: couldn't read agent state: {e}"),
    }
}

/// Get the runner ready and watch for writes by the `margin` command, which
/// is another process on the same database.
pub fn watch_store(app: &AppHandle) {
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("margin-store-watch".into())
        .spawn(move || {
            let state = app.state::<AppState>();
            state.runner(&app);
            let mut seen = state.engine.data_version().ok();
            loop {
                std::thread::sleep(STORE_POLL);
                let now = state.engine.data_version().ok();
                if now == seen {
                    continue;
                }
                seen = now;
                let _ = app.emit(STORE_CHANGED, ());
                if let Some(project) = state.project() {
                    emit_project(&app, &project);
                    emit_agent(&app, project.id());
                }
            }
        });
    if let Err(e) = spawned {
        eprintln!("margin: couldn't watch for the margin command's writes: {e}");
    }
}
