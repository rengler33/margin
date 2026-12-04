//! Watching a project for changes made outside Margin.
//!
//! Raw filesystem events are noisy (an editor's save can be five events, a
//! `git checkout` hundreds), so they are collected into a [`Batch`] and
//! delivered once things go quiet. The batch only says *where to look*;
//! [`crate::Project::reconcile`] decides what actually changed.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

use notify::event::{EventKind, ModifyKind};
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};

use crate::error::{Error, Result};
use crate::scan::is_markdown;

/// Bursts of writes within this window become one revision.
pub const QUIET: Duration = Duration::from_millis(300);
/// Never sit on events longer than this, however busy the folder is.
const MAX_WAIT: Duration = Duration::from_secs(2);

/// Folders whose contents never matter, wherever they are in the tree.
const NOISE: &[&str] = &["node_modules"];

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Batch {
    /// Markdown files that were written, created, moved or removed.
    pub paths: Vec<PathBuf>,
    /// Something structural changed (a folder appeared, `.gitignore` was
    /// edited): the set of files and watched folders may be different now.
    pub rescan: bool,
    /// HEAD, a ref or the index changed.
    pub git: bool,
}

impl Batch {
    pub fn is_empty(&self) -> bool {
        self.paths.is_empty() && !self.rescan && !self.git
    }
}

/// What to watch for one project.
#[derive(Debug, Clone, Default)]
pub struct Targets {
    pub root: PathBuf,
    /// Set for single-file projects: only this file name inside `root` counts.
    pub single_file: Option<String>,
    /// Folders to watch (from [`crate::Project::watch_dirs`]).
    pub dirs: Vec<PathBuf>,
    /// The repository's git directories (work tree's and common), if any.
    pub git_dirs: Vec<PathBuf>,
}

pub struct ProjectWatcher {
    watcher: RecommendedWatcher,
    root: PathBuf,
    single: bool,
    /// Folders watched one by one (see [`per_folder`]).
    watched: HashSet<PathBuf>,
}

/// inotify has no recursive mode: `notify` emulates one by watching every
/// folder, ignored ones like `target/` included, which can exhaust the
/// kernel's watch limit. On Linux we watch only the folders the scan walks.
/// FSEvents (macOS) and ReadDirectoryChangesW (Windows) are recursive
/// natively and cheap.
const fn per_folder() -> bool {
    cfg!(target_os = "linux")
}

impl ProjectWatcher {
    pub fn start(
        targets: Targets,
        mut on_batch: impl FnMut(Batch) + Send + 'static,
    ) -> Result<ProjectWatcher> {
        let (tx, rx) = mpsc::channel::<Event>();
        let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
            if let Ok(event) = event {
                let _ = tx.send(event);
            }
        })
        .map_err(watch_error)?;

        let filter = Filter {
            root: targets.root.clone(),
            single_file: targets.single_file.clone(),
            git_dirs: targets.git_dirs.clone(),
        };
        std::thread::Builder::new()
            .name("margin-watch".into())
            .spawn(move || {
                // Ends when the watcher (and with it the sender) is dropped.
                while let Ok(first) = rx.recv() {
                    let mut batch = BatchBuilder::default();
                    filter.add(&first, &mut batch);
                    let started = Instant::now();
                    loop {
                        match rx.recv_timeout(QUIET) {
                            Ok(event) => filter.add(&event, &mut batch),
                            Err(RecvTimeoutError::Timeout) => break,
                            Err(RecvTimeoutError::Disconnected) => return,
                        }
                        if started.elapsed() >= MAX_WAIT {
                            break;
                        }
                    }
                    let batch = batch.finish();
                    if !batch.is_empty() {
                        on_batch(batch);
                    }
                }
            })
            .map_err(|e| Error::Other(format!("couldn't start the file watcher: {e}")))?;

        // Git metadata: the directory itself for HEAD, the index and
        // packed-refs; refs/ recursively for branch tips.
        for git_dir in &targets.git_dirs {
            let _ = watcher.watch(git_dir, RecursiveMode::NonRecursive);
            let refs = git_dir.join("refs");
            if refs.is_dir() {
                let _ = watcher.watch(&refs, RecursiveMode::Recursive);
            }
        }

        let single = targets.single_file.is_some();
        let mut this = ProjectWatcher {
            watcher,
            root: targets.root.clone(),
            single,
            watched: HashSet::new(),
        };
        if single {
            this.watcher
                .watch(&targets.root, RecursiveMode::NonRecursive)
                .map_err(watch_error)?;
        } else if per_folder() {
            this.sync_dirs(&targets.dirs);
        } else {
            this.watcher
                .watch(&targets.root, RecursiveMode::Recursive)
                .map_err(watch_error)?;
        }
        Ok(this)
    }

    /// Update the set of watched folders after a rescan. A no-op where the
    /// platform watches recursively.
    pub fn sync_dirs(&mut self, dirs: &[PathBuf]) {
        if self.single || !per_folder() {
            return;
        }
        let wanted: HashSet<PathBuf> = dirs.iter().cloned().collect();
        for gone in self.watched.difference(&wanted) {
            let _ = self.watcher.unwatch(gone);
        }
        for dir in wanted.difference(&self.watched) {
            // A folder can vanish between the scan and now; that's fine.
            let _ = self.watcher.watch(dir, RecursiveMode::NonRecursive);
        }
        self.watched = wanted;
    }

    pub fn root(&self) -> &Path {
        &self.root
    }
}

fn watch_error(e: notify::Error) -> Error {
    Error::Other(format!("couldn't watch for file changes: {e}"))
}

#[derive(Default)]
struct BatchBuilder {
    paths: HashSet<PathBuf>,
    rescan: bool,
    git: bool,
}

impl BatchBuilder {
    fn finish(self) -> Batch {
        let mut paths: Vec<PathBuf> = self.paths.into_iter().collect();
        paths.sort();
        Batch {
            paths,
            rescan: self.rescan,
            git: self.git,
        }
    }
}

/// Decides which raw events matter.
struct Filter {
    root: PathBuf,
    single_file: Option<String>,
    git_dirs: Vec<PathBuf>,
}

impl Filter {
    fn add(&self, event: &Event, batch: &mut BatchBuilder) {
        if matches!(event.kind, EventKind::Access(_)) {
            return;
        }
        // Content writes to non-markdown files are irrelevant; anything that
        // can add or remove a path might change what the scan finds.
        let structural = !matches!(
            event.kind,
            EventKind::Modify(ModifyKind::Data(_)) | EventKind::Modify(ModifyKind::Metadata(_))
        );

        for path in &event.paths {
            if let Some(inside) = self
                .git_dirs
                .iter()
                .find_map(|dir| path.strip_prefix(dir).ok())
            {
                batch.git |= is_git_state(inside);
                continue;
            }
            let Ok(rel) = path.strip_prefix(&self.root) else {
                continue;
            };
            if rel.components().any(|c| {
                c.as_os_str()
                    .to_str()
                    .is_some_and(|s| NOISE.contains(&s) || s == ".git")
            }) {
                continue;
            }
            if let Some(single) = &self.single_file {
                if rel.as_os_str().to_str() == Some(single.as_str()) {
                    batch.paths.insert(path.clone());
                }
                continue;
            }
            if is_markdown(path) {
                batch.paths.insert(path.clone());
            } else if structural || path.file_name().is_some_and(|n| n == ".gitignore") {
                batch.rescan = true;
            }
        }
    }
}

/// Inside a git directory, only these say that HEAD, a branch or the index
/// moved. Objects, logs and lock files are churn.
fn is_git_state(inside: &Path) -> bool {
    let name = inside.file_name().and_then(|n| n.to_str()).unwrap_or("");
    if name.ends_with(".lock") {
        return false;
    }
    matches!(
        inside
            .components()
            .next()
            .and_then(|c| c.as_os_str().to_str()),
        Some("HEAD" | "ORIG_HEAD" | "index" | "packed-refs" | "refs")
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{CreateKind, DataChange, RemoveKind};

    fn filter() -> Filter {
        Filter {
            root: PathBuf::from("/p"),
            single_file: None,
            git_dirs: vec![PathBuf::from("/p/.git")],
        }
    }

    fn batch(filter: &Filter, events: &[(EventKind, &str)]) -> Batch {
        let mut b = BatchBuilder::default();
        for (kind, path) in events {
            filter.add(&Event::new(*kind).add_path(PathBuf::from(path)), &mut b);
        }
        b.finish()
    }

    const WRITE: EventKind = EventKind::Modify(ModifyKind::Data(DataChange::Any));
    const CREATE: EventKind = EventKind::Create(CreateKind::Any);
    const REMOVE: EventKind = EventKind::Remove(RemoveKind::Any);

    #[test]
    fn markdown_writes_are_collected_once() {
        let b = batch(
            &filter(),
            &[
                (WRITE, "/p/specs/a.md"),
                (WRITE, "/p/specs/a.md"),
                (CREATE, "/p/b.md"),
            ],
        );
        assert_eq!(
            b.paths,
            vec![PathBuf::from("/p/b.md"), PathBuf::from("/p/specs/a.md")]
        );
        assert!(!b.rescan && !b.git);
    }

    #[test]
    fn other_files_only_matter_structurally() {
        let f = filter();
        assert!(batch(&f, &[(WRITE, "/p/src/main.rs")]).is_empty());
        assert!(batch(&f, &[(CREATE, "/p/newdir")]).rescan);
        assert!(batch(&f, &[(REMOVE, "/p/specs")]).rescan);
        assert!(batch(&f, &[(WRITE, "/p/.gitignore")]).rescan);
        assert!(batch(&f, &[(CREATE, "/p/node_modules/x/README.md")]).is_empty());
        assert!(batch(&f, &[(CREATE, "/elsewhere/a.md")]).is_empty());
    }

    #[test]
    fn git_state_changes_are_flagged() {
        let f = filter();
        assert!(batch(&f, &[(WRITE, "/p/.git/HEAD")]).git);
        assert!(batch(&f, &[(CREATE, "/p/.git/refs/heads/main")]).git);
        assert!(batch(&f, &[(WRITE, "/p/.git/index")]).git);
        assert!(batch(&f, &[(CREATE, "/p/.git/index.lock")]).is_empty());
        assert!(batch(&f, &[(CREATE, "/p/.git/objects/ab/cdef")]).is_empty());
        assert!(batch(&f, &[(WRITE, "/p/.git/logs/HEAD")]).is_empty());
    }

    #[test]
    fn single_file_projects_ignore_siblings() {
        let f = Filter {
            root: PathBuf::from("/p"),
            single_file: Some("a.md".into()),
            git_dirs: vec![],
        };
        let b = batch(
            &f,
            &[(WRITE, "/p/a.md"), (WRITE, "/p/b.md"), (CREATE, "/p/dir")],
        );
        assert_eq!(b.paths, vec![PathBuf::from("/p/a.md")]);
        assert!(!b.rescan);
    }
}
