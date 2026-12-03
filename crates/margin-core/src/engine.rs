//! The app-level entry point: one database, many projects.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use crate::error::{Error, IoContext, Result};
use crate::fsutil::{self, to_slash};
use crate::git::GitRepo;
use crate::model::{ProjectKind, RecentProject};
use crate::now_ms;
use crate::project::Project;
use crate::scan::is_markdown;
use crate::store::{ProjectRow, Store};

pub struct Engine {
    store: Arc<Mutex<Store>>,
    data_dir: PathBuf,
}

impl Engine {
    /// Where Margin keeps its database: `~/Library/Application Support/Margin`
    /// on macOS and the platform equivalent elsewhere. `MARGIN_DATA_DIR`
    /// overrides it, for development and tests.
    pub fn default_data_dir() -> PathBuf {
        if let Some(dir) = std::env::var_os("MARGIN_DATA_DIR") {
            return PathBuf::from(dir);
        }
        dirs::data_dir()
            .unwrap_or_else(std::env::temp_dir)
            .join("Margin")
    }

    pub fn open(data_dir: &Path) -> Result<Engine> {
        std::fs::create_dir_all(data_dir).at(data_dir)?;
        let engine = Engine {
            store: Arc::new(Mutex::new(Store::open(&data_dir.join("margin.db"))?)),
            data_dir: data_dir.to_path_buf(),
        };
        // Temp files from a save that was interrupted are never needed again.
        let _ = std::fs::remove_dir_all(engine.scratch_dir());
        Ok(engine)
    }

    fn scratch_dir(&self) -> PathBuf {
        self.data_dir.join("tmp")
    }

    fn lock(&self) -> MutexGuard<'_, Store> {
        self.store.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn project_from(&self, row: &ProjectRow) -> Project {
        Project::new(self.store.clone(), self.scratch_dir(), row)
    }

    /// Open the project at `path` — a folder, or a single markdown file —
    /// registering it on first sight, and bring its history up to date with
    /// whatever changed on disk while Margin wasn't looking.
    pub fn open_project(&self, path: &Path) -> Result<Project> {
        let path = path
            .canonicalize()
            .map_err(|_| Error::NotFound(path.to_path_buf()))?;
        let kind = if path.is_dir() {
            ProjectKind::Folder
        } else if is_markdown(&path) {
            ProjectKind::File
        } else {
            return Err(Error::NotMarkdown(path));
        };
        let path_str = path.display().to_string();
        let name = display_name(&path);

        let (row, is_new) = {
            let store = self.lock();
            let known = match store.project_by_path(&path_str)? {
                Some(row) => Some(row),
                None => self.find_moved(&store, &path, kind)?,
            };
            match known {
                Some(mut row) => {
                    if row.path != path_str {
                        store.update_project_location(&row.id, &path_str, &name)?;
                        row.path = path_str;
                        row.name = name;
                    }
                    // A project first opened before its first commit gets a
                    // git identity as soon as there is one.
                    if row.identity.starts_with("uuid:") {
                        if let Some(identity) = git_identity(&path, kind) {
                            store.update_project_identity(&row.id, &identity)?;
                            row.identity = identity;
                        }
                    }
                    store.touch_project(&row.id, now_ms())?;
                    (row, false)
                }
                None => {
                    let id = uuid::Uuid::new_v4().to_string();
                    let now = now_ms();
                    let row = ProjectRow {
                        identity: git_identity(&path, kind)
                            .unwrap_or_else(|| format!("uuid:{id}")),
                        id,
                        path: path_str,
                        name,
                        kind,
                        created_at: now,
                        last_opened_at: now,
                    };
                    store.insert_project(&row)?;
                    (row, true)
                }
            }
        };

        let project = self.project_from(&row);
        if is_new {
            project.baseline()?;
        } else {
            project.reconcile(&[])?;
        }
        Ok(project)
    }

    /// A project with the same git identity whose folder is gone has moved
    /// here. If its old folder still exists this is a second checkout (a
    /// clone, a worktree) and gets its own history instead.
    fn find_moved(
        &self,
        store: &Store,
        path: &Path,
        kind: ProjectKind,
    ) -> Result<Option<ProjectRow>> {
        let Some(identity) = git_identity(path, kind) else {
            return Ok(None);
        };
        Ok(store
            .projects_by_identity(&identity)?
            .into_iter()
            .find(|row| row.kind == kind && !Path::new(&row.path).exists()))
    }

    /// Point a project whose folder moved at its new location.
    pub fn relink_project(&self, id: &str, new_path: &Path) -> Result<Project> {
        let new_path = new_path
            .canonicalize()
            .map_err(|_| Error::NotFound(new_path.to_path_buf()))?;
        {
            let store = self.lock();
            let row = store
                .project(id)?
                .ok_or_else(|| Error::Other(format!("unknown project {id}")))?;
            let fits = match row.kind {
                ProjectKind::Folder => new_path.is_dir(),
                ProjectKind::File => new_path.is_file() && is_markdown(&new_path),
            };
            if !fits {
                return Err(Error::NotFound(new_path));
            }
            store.update_project_location(
                id,
                &new_path.display().to_string(),
                &display_name(&new_path),
            )?;
        }
        self.open_project(&new_path)
    }

    /// Drop a project and its local history. Files on disk are untouched.
    pub fn forget_project(&self, id: &str) -> Result<()> {
        self.lock().delete_project(id)
    }

    pub fn recent_projects(&self) -> Result<Vec<RecentProject>> {
        let store = self.lock();
        store
            .projects()?
            .into_iter()
            .map(|row| {
                let (markdown_files, unread) = store.project_counts(&row.id)?;
                let path = Path::new(&row.path);
                Ok(RecentProject {
                    display_path: fsutil::display_path(path),
                    missing: !path.exists(),
                    id: row.id,
                    name: row.name,
                    path: row.path,
                    kind: row.kind,
                    markdown_files,
                    unread,
                    last_opened_at: row.last_opened_at,
                })
            })
            .collect()
    }

    pub fn setting(&self, key: &str) -> Result<Option<String>> {
        self.lock().setting(key)
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        self.lock().set_setting(key, value)
    }

    pub fn settings(&self) -> Result<HashMap<String, String>> {
        self.lock().settings()
    }
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string())
}

/// `git:<root commit>:<path inside the work tree>`, when `path` is in a
/// repository that has at least one commit.
fn git_identity(path: &Path, kind: ProjectKind) -> Option<String> {
    let dir = match kind {
        ProjectKind::Folder => path,
        ProjectKind::File => path.parent()?,
    };
    let git = GitRepo::discover(dir)?;
    let root = git.root_commit()?;
    let workdir = git.workdir()?;
    let inside = to_slash(path.strip_prefix(&workdir).ok()?);
    Some(format!("git:{root}:{inside}"))
}
