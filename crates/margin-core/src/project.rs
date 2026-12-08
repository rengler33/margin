//! An open project: keeping the store in step with the files on disk.
//!
//! The file on disk is the source of truth. [`Project::reconcile`] is the one
//! place where a disk change becomes a revision, and therefore the one place
//! that decides who authored it. [`Project::report_agent_edit`] sits beside
//! it: an agent's hook saying "I just wrote this" is what lets reconcile
//! name the agent, or corrects a revision reconcile recorded before the
//! report arrived.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use crate::blob;
use crate::diff;
use crate::error::{Error, Result};
use crate::fsutil::{self, stat_key};
use crate::git::GitRepo;
use crate::model::*;
use crate::now_ms;
use crate::scan::{self, Scan, ScannedFile};
use crate::store::{
    AgentEditRow, AgentStamp, FileRow, NewAgentEdit, NewRevision, ProjectRow, Store,
};

/// A new file is treated as a renamed-and-edited old one when this much of
/// its content matches a file that just disappeared.
const RENAME_SIMILARITY: f32 = 0.6;
/// Don't compare content pairwise when many files vanished at once (a branch
/// switch, say): exact matches still follow, fuzzy ones aren't worth the cost.
const RENAME_FUZZY_LIMIT: usize = 8;

pub struct Project {
    store: Arc<Mutex<Store>>,
    scratch: PathBuf,
    id: String,
    name: String,
    /// What the user opened: a folder, or a single markdown file.
    path: PathBuf,
    /// The folder that is scanned and that relative paths are relative to.
    root: PathBuf,
    kind: ProjectKind,
    /// For single-file projects, the file's name inside `root`.
    single: Option<String>,
    /// What the last scan found besides markdown.
    rest: Mutex<Rest>,
}

/// The rest of a project, as paths from its root: what the sidebar can list
/// around the markdown.
#[derive(Debug, Default, Clone)]
struct Rest {
    /// Every folder the scan walked, sorted.
    folders: Vec<String>,
    /// Every file that isn't markdown, sorted.
    others: Vec<String>,
}

/// Who a change found on disk is attributed to.
struct Attribution {
    kind: AuthorKind,
    name: Option<String>,
    git_commit: Option<String>,
    ai_assisted: bool,
    baseline: bool,
    /// The hook report that proves an agent made it.
    agent: Option<AgentEditRow>,
}

impl Attribution {
    fn external() -> Self {
        Attribution {
            kind: AuthorKind::External,
            name: None,
            git_commit: None,
            ai_assisted: false,
            baseline: false,
            agent: None,
        }
    }

    /// An agent's hook reported writing exactly this content.
    fn agent(report: AgentEditRow) -> Self {
        Attribution {
            kind: AuthorKind::Ai,
            name: Some(report.agent_name.clone()),
            agent: Some(report),
            ..Self::external()
        }
    }

    /// Content that was already there when the project was first opened.
    fn baseline() -> Self {
        Attribution {
            baseline: true,
            ..Self::external()
        }
    }

    /// The user made it, in Margin.
    fn user() -> Self {
        Attribution {
            kind: AuthorKind::User,
            ..Self::external()
        }
    }
}

/// What an agent's hook reported: it wrote `path` during one of Margin's runs.
#[derive(Debug, Clone, Copy)]
pub struct AgentEdit<'a> {
    pub run_id: i64,
    /// When the run began; a change older than that can't be its work.
    pub run_started_at: i64,
    /// The adapter's id and the name its edits are credited to.
    pub agent: &'a str,
    pub agent_name: &'a str,
    pub session: Option<&'a str>,
    pub path: &'a Path,
}

/// Everything one reconcile pass needs, gathered once.
struct Pass<'a> {
    store: &'a Store,
    git: Option<&'a GitRepo>,
    head: Option<&'a str>,
    now: i64,
}

impl Project {
    pub(crate) fn new(store: Arc<Mutex<Store>>, scratch: PathBuf, row: &ProjectRow) -> Project {
        let path = PathBuf::from(&row.path);
        let (root, single) = match row.kind {
            ProjectKind::Folder => (path.clone(), None),
            ProjectKind::File => (
                path.parent().map(Path::to_path_buf).unwrap_or_default(),
                path.file_name().map(|n| n.to_string_lossy().into_owned()),
            ),
        };
        Project {
            store,
            scratch,
            id: row.id.clone(),
            name: row.name.clone(),
            path,
            root,
            kind: row.kind,
            single,
            rest: Mutex::new(Rest::default()),
        }
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn kind(&self) -> ProjectKind {
        self.kind
    }

    /// The single markdown file of a "single file" project.
    pub fn single_file(&self) -> Option<&str> {
        self.single.as_deref()
    }

    pub(crate) fn lock(&self) -> MutexGuard<'_, Store> {
        // A poisoned lock means a panic mid-operation; SQLite transactions
        // have already rolled back, so the store itself is still consistent.
        self.store.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn scan(&self) -> Result<Scan> {
        match &self.single {
            Some(name) => Ok(scan::scan_single(&self.root, name)),
            None => scan::scan_folder(&self.root),
        }
    }

    /// Directories the watcher should observe, as of now.
    pub fn watch_dirs(&self) -> Result<Vec<PathBuf>> {
        Ok(self.scan()?.dirs)
    }

    /// Project-relative `/`-separated path for an absolute path inside it.
    pub fn rel_path(&self, abs: &Path) -> Option<String> {
        abs.strip_prefix(&self.root).ok().map(fsutil::to_slash)
    }

    pub(crate) fn abs_path(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }

    // ── Reconcile ───────────────────────────────────────────────────────────

    /// Bring the store in line with the disk and report what changed.
    ///
    /// `dirty` names files (absolute paths) that are known to have been
    /// written, so they are re-read even if their size and timestamp look
    /// unchanged. Everything else is checked by stat only.
    pub fn reconcile(&self, dirty: &[PathBuf]) -> Result<Vec<FileChange>> {
        let dirty: HashSet<String> = dirty.iter().filter_map(|p| self.rel_path(p)).collect();
        let store = self.lock();
        self.reconcile_locked(&store, &dirty, false)
    }

    /// The first scan of a newly registered project: every file becomes a
    /// baseline revision and counts as read.
    pub(crate) fn baseline(&self) -> Result<()> {
        let store = self.lock();
        self.reconcile_locked(&store, &HashSet::new(), true)?;
        Ok(())
    }

    fn reconcile_locked(
        &self,
        store: &Store,
        dirty: &HashSet<String>,
        baseline: bool,
    ) -> Result<Vec<FileChange>> {
        let scan = self.scan()?;
        self.remember_rest(&scan);
        let git = GitRepo::discover(&self.root);
        let head = git.as_ref().and_then(|g| g.head_hex());
        let pass = Pass {
            store,
            git: git.as_ref(),
            head: head.as_deref(),
            now: now_ms(),
        };

        let live: HashMap<String, FileRow> = store
            .live_files(&self.id)?
            .into_iter()
            .map(|row| (row.rel_path.clone(), row))
            .collect();

        let mut changes = Vec::new();
        let mut on_disk: HashSet<&str> = HashSet::new();
        let mut fresh: Vec<(&ScannedFile, String)> = Vec::new();

        // Files we already know: has the content changed?
        for file in &scan.files {
            on_disk.insert(&file.rel_path);
            let Some(row) = live.get(&file.rel_path) else {
                // Binary or unreadable files with a markdown name are ignored.
                if let Ok(content) = fsutil::read_utf8(&file.abs_path) {
                    fresh.push((file, content));
                }
                continue;
            };
            let (mtime, size) = stat_key(&file.meta);
            let looks_unchanged = mtime != 0 && row.mtime_ns == mtime && row.size == size;
            if looks_unchanged && !dirty.contains(&file.rel_path) {
                continue;
            }
            let Ok(content) = fsutil::read_utf8(&file.abs_path) else {
                continue;
            };
            if row.current_blob.as_deref() != Some(blob::hash(content.as_bytes()).as_str()) {
                let revision = self.record_disk_change(&pass, row, &file.rel_path, &content)?;
                changes.push(FileChange {
                    file_id: row.id,
                    rel_path: file.rel_path.clone(),
                    kind: FileChangeKind::Modified,
                    revision: Some(revision),
                });
            }
            self.remember_stat(&pass, row.id, file, &content)?;
        }

        let mut missing: Vec<&FileRow> = live
            .values()
            .filter(|row| !on_disk.contains(row.rel_path.as_str()))
            .collect();
        missing.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));

        // Paths we haven't seen before: a rename, a file coming back, or new.
        for (file, content) in fresh {
            let hash = blob::hash(content.as_bytes());
            let rel = &file.rel_path;

            if let Some(i) = self.find_renamed(&pass, &missing, &content, &hash)? {
                let row = missing.remove(i);
                store.rename_file(row.id, rel)?;
                let revision = if row.current_blob.as_deref() != Some(hash.as_str()) {
                    Some(self.record_disk_change(&pass, row, rel, &content)?)
                } else {
                    None
                };
                self.remember_stat(&pass, row.id, file, &content)?;
                changes.push(FileChange {
                    file_id: row.id,
                    rel_path: rel.clone(),
                    kind: FileChangeKind::Renamed {
                        from: row.rel_path.clone(),
                    },
                    revision,
                });
                continue;
            }

            if let Some(row) = store.deleted_file_at(&self.id, rel)? {
                // The file is back (a branch switch, an undo). Its history and
                // read marker carry on from where they were.
                store.set_file_deleted(row.id, None)?;
                let revision = if row.current_blob.as_deref() != Some(hash.as_str()) {
                    Some(self.record_disk_change(&pass, &row, rel, &content)?)
                } else {
                    None
                };
                self.remember_stat(&pass, row.id, file, &content)?;
                changes.push(FileChange {
                    file_id: row.id,
                    rel_path: rel.clone(),
                    kind: FileChangeKind::Created,
                    revision,
                });
                continue;
            }

            let file_id = store.insert_file(&self.id, rel)?;
            let revision = if baseline {
                // Content that predates Margin has no author we can name.
                let revision = self.record(&pass, file_id, &content, Attribution::baseline())?;
                store.set_read_mark(file_id, revision.id, pass.now)?;
                revision
            } else {
                // A file that appeared while we were watching (or away) is
                // left without a read marker, which makes it unread.
                let who = self.attribute(&pass, rel, content.as_bytes(), None);
                self.record(&pass, file_id, &content, who)?
            };
            self.remember_stat(&pass, file_id, file, &content)?;
            changes.push(FileChange {
                file_id,
                rel_path: rel.clone(),
                kind: FileChangeKind::Created,
                revision: Some(revision),
            });
        }

        for row in missing {
            store.set_file_deleted(row.id, Some(pass.now))?;
            changes.push(FileChange {
                file_id: row.id,
                rel_path: row.rel_path.clone(),
                kind: FileChangeKind::Deleted,
                revision: None,
            });
        }

        Ok(changes)
    }

    /// Which of the `missing` files, if any, turned into this new one.
    fn find_renamed(
        &self,
        pass: &Pass<'_>,
        missing: &[&FileRow],
        content: &str,
        hash: &str,
    ) -> Result<Option<usize>> {
        if content.trim().is_empty() {
            // Empty files all look alike; that says nothing about identity.
            return Ok(None);
        }
        if let Some(i) = missing
            .iter()
            .position(|row| row.current_blob.as_deref() == Some(hash))
        {
            return Ok(Some(i));
        }
        if missing.len() > RENAME_FUZZY_LIMIT {
            return Ok(None);
        }
        let mut best: Option<(usize, f32)> = None;
        for (i, row) in missing.iter().enumerate() {
            let Some(blob) = &row.current_blob else {
                continue;
            };
            let old = pass.store.blob_text(blob)?;
            let score = diff::similarity(&old, content);
            if score >= RENAME_SIMILARITY && best.is_none_or(|(_, b)| score > b) {
                best = Some((i, score));
            }
        }
        Ok(best.map(|(i, _)| i))
    }

    /// Decide who made a change that arrived from disk.
    ///
    /// It is a git change only when a ref moved since the file's previous
    /// revision *and* the new content is exactly what HEAD has committed.
    /// It is an agent's only when its hook reported this very content (see
    /// [`Project::record_disk_change`]). Nothing else is provable from here,
    /// so everything else is External.
    fn attribute(
        &self,
        pass: &Pass<'_>,
        rel: &str,
        content: &[u8],
        previous_head: Option<&str>,
    ) -> Attribution {
        let (Some(git), Some(head)) = (pass.git, pass.head) else {
            return Attribution::external();
        };
        if previous_head == Some(head) {
            return Attribution::external();
        }
        let committed = git.blob_at_head(rel);
        if committed.is_none() || committed != git.blob_oid(content) {
            return Attribution::external();
        }
        match git
            .last_change(rel, previous_head)
            .or_else(|| git.last_change(rel, None))
        {
            Some(change) => Attribution {
                kind: AuthorKind::Git,
                name: Some(change.author).filter(|n| !n.is_empty()),
                git_commit: Some(change.commit),
                ai_assisted: change.ai_assisted,
                baseline: false,
                agent: None,
            },
            None => Attribution::external(),
        }
    }

    fn record_disk_change(
        &self,
        pass: &Pass<'_>,
        row: &FileRow,
        rel: &str,
        content: &str,
    ) -> Result<RevisionInfo> {
        let previous = match row.current_rev {
            Some(rev) => Some(pass.store.revision_with_head(rev)?),
            None => None,
        };
        // An agent's hook reporting this exact content, since the file was
        // last recorded, is the signal that the agent wrote it.
        let since = previous.as_ref().map_or(0, |(rev, _)| rev.created_at);
        let hash = blob::hash(content.as_bytes());
        let who = match pass.store.pending_agent_edit(row.id, &hash, since)? {
            Some(report) => Attribution::agent(report),
            None => {
                let previous_head = previous.and_then(|(_, head)| head);
                self.attribute(pass, rel, content.as_bytes(), previous_head.as_deref())
            }
        };
        self.record(pass, row.id, content, who)
    }

    fn record(
        &self,
        pass: &Pass<'_>,
        file_id: i64,
        content: &str,
        who: Attribution,
    ) -> Result<RevisionInfo> {
        let revision = pass.store.record_revision(NewRevision {
            file_id,
            content: content.as_bytes(),
            author_kind: who.kind,
            author_name: who.name.as_deref(),
            head_commit: pass.head,
            git_commit: who.git_commit.as_deref(),
            ai_assisted: who.ai_assisted,
            baseline: who.baseline,
            agent: who.agent.as_ref().map(|report| AgentStamp {
                run_id: report.run_id,
                session: report.session.as_deref(),
            }),
            at: pass.now,
        })?;
        if let Some(report) = &who.agent {
            pass.store.consume_agent_edit(report.id, revision.id)?;
        }
        settle_read_mark(pass.store, &revision)?;
        Ok(revision)
    }

    /// An agent's hook says it has just written `path`, during `run`.
    ///
    /// The report is stored for reconcile to match against the change when
    /// the watcher delivers it. If reconcile got there first and recorded
    /// the change as External, that revision is corrected here, provided it
    /// is still the file's newest and was made during the run.
    ///
    /// Returns `false` when the path isn't a file Margin tracks.
    pub fn report_agent_edit(&self, edit: &AgentEdit<'_>) -> Result<bool> {
        let path = edit
            .path
            .canonicalize()
            .unwrap_or_else(|_| edit.path.to_path_buf());
        let Some(rel) = self.rel_path(&path) else {
            return Ok(false);
        };
        let Ok(content) = std::fs::read(&path) else {
            return Ok(false);
        };
        let hash = blob::hash(&content);
        let store = self.lock();
        store.transaction(|s| {
            let Some(row) = s.live_file_at(&self.id, &rel)? else {
                return Ok(false);
            };
            let stamp = AgentStamp {
                run_id: edit.run_id,
                session: edit.session,
            };
            let report = s.insert_agent_edit(&NewAgentEdit {
                run_id: edit.run_id,
                agent: edit.agent,
                agent_name: edit.agent_name,
                session: edit.session,
                file_id: row.id,
                blob_hash: &hash,
                at: now_ms(),
            })?;
            if row.current_blob.as_deref() != Some(hash.as_str()) {
                // The usual order: reconcile hasn't seen the change yet.
                return Ok(true);
            }
            let Some(current) = row.current_rev else {
                return Ok(true);
            };
            let revision = s.revision(current)?;
            if revision.author_kind == AuthorKind::External
                && !revision.baseline
                && revision.created_at >= edit.run_started_at
            {
                s.reattribute_to_agent(revision.id, edit.agent_name, stamp)?;
                s.consume_agent_edit(report, revision.id)?;
            } else if revision.author_kind == AuthorKind::Ai {
                // Already credited (a second report of the same content).
                s.consume_agent_edit(report, revision.id)?;
            }
            Ok(true)
        })
    }

    fn remember_stat(
        &self,
        pass: &Pass<'_>,
        file_id: i64,
        file: &ScannedFile,
        content: &str,
    ) -> Result<()> {
        let (mtime, size) = stat_key(&file.meta);
        let git_oid = pass
            .git
            .and_then(|g| g.blob_oid(content.as_bytes()))
            .map(|id| id.to_hex().to_string());
        pass.store
            .set_file_stat(file_id, mtime, size, git_oid.as_deref())
    }

    // ── State for the UI ────────────────────────────────────────────────────

    pub fn state(&self) -> Result<ProjectState> {
        let store = self.lock();
        let listings = store.file_listings(&self.id)?;
        let git = GitRepo::discover(&self.root);
        let committed = git
            .as_ref()
            .map(|g| g.blobs_at_head(listings.iter().map(|l| l.file.rel_path.as_str())))
            .unwrap_or_default();

        let mut uncommitted = 0;
        let files = listings
            .into_iter()
            .map(|l| {
                let git_status = git
                    .as_ref()
                    .and_then(|_| match committed.get(&l.file.rel_path) {
                        None => Some(GitStatus::Untracked),
                        Some(oid) if Some(oid.to_hex().to_string()) != l.file.git_oid => {
                            Some(GitStatus::Modified)
                        }
                        Some(_) => None,
                    });
                if git_status.is_some() {
                    uncommitted += 1;
                }
                FileEntry {
                    id: l.file.id,
                    unread: l.read_blob != l.file.current_blob,
                    rel_path: l.file.rel_path,
                    open_threads: l.open_threads,
                    git_status,
                    last_author_kind: l.author_kind,
                    last_author_name: l.author_name,
                    last_changed_at: l.changed_at,
                }
            })
            .collect();

        let rest = self.rest();
        Ok(ProjectState {
            id: self.id.clone(),
            name: self.name.clone(),
            path: self.path.display().to_string(),
            display_path: fsutil::display_path(&self.path),
            kind: self.kind,
            files,
            folders: rest.folders,
            other_files: rest.others,
            git: git.as_ref().map(|g| GitInfo {
                branch: g.branch(),
                head: g.head_hex().map(|h| h[..7.min(h.len())].to_string()),
                uncommitted,
            }),
            revision_count: store.revision_count(&self.id)?,
        })
    }

    // ── Folders, and making files and folders ───────────────────────────────

    fn rest(&self) -> Rest {
        self.rest.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Keep the folders a scan walked and the other files it passed, for
    /// [`Project::state`]. A single file has neither: the folder it is in
    /// isn't the project.
    fn remember_rest(&self, scan: &Scan) {
        let mut folders: Vec<String> = match self.single {
            Some(_) => Vec::new(),
            None => scan
                .dirs
                .iter()
                .filter_map(|dir| self.rel_path(dir))
                .filter(|rel| !rel.is_empty())
                .collect(),
        };
        folders.sort();
        *self.rest.lock().unwrap_or_else(|e| e.into_inner()) = Rest {
            folders,
            others: scan.others.clone(),
        };
    }

    /// Where one of the project's files that isn't markdown is on disk, for
    /// the application that opens it. `rel` is its path from the root, and
    /// has to be one the last scan listed: nothing `.gitignore` hides, and
    /// nothing outside the project.
    pub fn other_file_path(&self, rel: &str) -> Result<PathBuf> {
        let abs = self.abs_path(rel);
        let rest = self.rest.lock().unwrap_or_else(|e| e.into_inner());
        match rest
            .others
            .binary_search_by(|other| other.as_str().cmp(rel))
        {
            Ok(_) => Ok(abs),
            Err(_) => Err(Error::NotFound(abs)),
        }
    }

    /// Where one of the project's folders is on disk. `folder` is its path
    /// from the root; the root itself is `""`.
    pub fn folder_path(&self, folder: &str) -> Result<PathBuf> {
        if self.single.is_some() {
            return Err(Error::Other(
                "This project is a single file, so there is no folder to add to.".into(),
            ));
        }
        let rel = Path::new(folder);
        let abs = self.root.join(rel);
        // Nothing that climbs out of the project, by `..` or through a link.
        let plain = rel
            .components()
            .all(|c| matches!(c, std::path::Component::Normal(_)));
        let inside = abs
            .canonicalize()
            .is_ok_and(|real| real.is_dir() && real.starts_with(&self.root));
        if !plain || !inside {
            return Err(Error::NotFound(abs));
        }
        Ok(abs)
    }

    /// Make an empty markdown file called `name` in `folder`, as the user:
    /// its first revision is theirs and it is read. A name with no markdown
    /// extension is given `.md`. Nothing already there is replaced, and a
    /// file the project wouldn't list (`.gitignore` hides it) isn't made.
    pub fn create_file(&self, folder: &str, name: &str) -> Result<FileDoc> {
        let dir = self.folder_path(folder)?;
        let name = entry_name(name)?;
        let name = if scan::is_markdown(Path::new(name)) {
            name.to_string()
        } else {
            format!("{name}.md")
        };
        let abs = dir.join(&name);
        let rel = self
            .rel_path(&abs)
            .ok_or_else(|| Error::NotFound(abs.clone()))?;

        // Held from before the file exists until it is recorded, so that the
        // watcher's reconcile can't see it first and call it External.
        let store = self.lock();
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&abs)
            .map_err(|e| taken_or_io(&abs, &name, e))?;
        let scan = self.scan()?;
        let Some(found) = scan.files.iter().find(|file| file.rel_path == rel) else {
            let _ = std::fs::remove_file(&abs);
            return Err(unlisted(&name));
        };

        let git = GitRepo::discover(&self.root);
        let head = git.as_ref().and_then(|g| g.head_hex());
        let pass = Pass {
            store: &store,
            git: git.as_ref(),
            head: head.as_deref(),
            now: now_ms(),
        };
        // A file that was once at this path carries its history on.
        let file_id = match store.deleted_file_at(&self.id, &rel)? {
            Some(row) => {
                store.set_file_deleted(row.id, None)?;
                row.id
            }
            None => store.insert_file(&self.id, &rel)?,
        };
        let revision = self.record(&pass, file_id, "", Attribution::user())?;
        store.set_read_mark(file_id, revision.id, pass.now)?;
        self.remember_stat(&pass, file_id, found, "")?;
        self.read_file_locked(&store, file_id)
    }

    /// Make an empty folder called `name` in `folder`, and return its path
    /// from the root. Nothing already there is replaced, and a folder the
    /// project wouldn't list isn't made.
    pub fn create_folder(&self, folder: &str, name: &str) -> Result<String> {
        let dir = self.folder_path(folder)?;
        let name = entry_name(name)?;
        let abs = dir.join(name);
        let rel = self
            .rel_path(&abs)
            .ok_or_else(|| Error::NotFound(abs.clone()))?;

        std::fs::create_dir(&abs).map_err(|e| taken_or_io(&abs, name, e))?;
        let scan = self.scan()?;
        if !scan.dirs.contains(&abs) {
            let _ = std::fs::remove_dir(&abs);
            return Err(unlisted(name));
        }
        self.remember_rest(&scan);
        Ok(rel)
    }

    // ── Deleting ────────────────────────────────────────────────────────────

    /// Move one of the project's markdown files to the Trash, with
    /// `to_trash`: only the OS knows where its Trash is. The file leaves the
    /// list; its history and threads stay in the store, as for a file
    /// deleted by anything else. Done under the store lock, so the watcher
    /// finds nothing left to record.
    pub fn trash_file(
        &self,
        file_id: i64,
        to_trash: impl FnOnce(&Path) -> std::io::Result<()>,
    ) -> Result<()> {
        if self.single.is_some() {
            return Err(Error::Other(
                "A project that is one file can't put its file in the Trash.".into(),
            ));
        }
        let store = self.lock();
        let row = self.owned_file(&store, file_id)?;
        let path = self.abs_path(&row.rel_path);
        if row.deleted_at.is_some() || !path.is_file() {
            return Err(Error::NotFound(path));
        }
        to_trash(&path).map_err(|e| {
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            Error::Other(format!("Couldn't move “{name}” to the Trash: {e}"))
        })?;
        store.set_file_deleted(file_id, Some(now_ms()))?;
        Ok(())
    }

    // ── Moving ──────────────────────────────────────────────────────────────

    /// Move one of the project's markdown files into `into`, a folder's path
    /// from the root (`""` for the root). It keeps its name, and its history,
    /// threads and read marker go with it. Returns its new path.
    pub fn move_file(&self, file_id: i64, into: &str) -> Result<String> {
        let from = {
            let store = self.lock();
            self.owned_file(&store, file_id)?.rel_path
        };
        self.move_entry(&from, into)
    }

    /// Move a folder, with everything in it, into `into`. The markdown files
    /// in it keep their history. Returns its new path.
    pub fn move_folder(&self, folder: &str, into: &str) -> Result<String> {
        if folder.is_empty() {
            return Err(Error::Other("The project itself can't be moved.".into()));
        }
        self.folder_path(folder)?;
        if into == folder || into.starts_with(&format!("{folder}/")) {
            let name = folder.rsplit('/').next().unwrap_or(folder);
            return Err(Error::Other(format!("“{name}” can't go inside itself.")));
        }
        self.move_entry(folder, into)
    }

    /// Move the file or folder at `from` into the folder `into`, unless it
    /// is there already. Nothing is replaced, and nothing is moved where the
    /// project wouldn't list it.
    fn move_entry(&self, from: &str, into: &str) -> Result<String> {
        let dir = self.folder_path(into)?;
        let src = self.abs_path(from);
        let name = src
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .ok_or_else(|| Error::NotFound(src.clone()))?;
        let dest = dir.join(&name);
        let to = self
            .rel_path(&dest)
            .ok_or_else(|| Error::NotFound(dest.clone()))?;
        if to == from {
            return Ok(to);
        }

        // Held from before the move until the store follows it, so that the
        // watcher's reconcile can't see it first and take it for a deletion
        // and a new file.
        let store = self.lock();
        if dest.symlink_metadata().is_ok() {
            let place = if into.is_empty() {
                "at the top of the project".to_string()
            } else {
                format!("in “{into}”")
            };
            return Err(Error::Other(format!(
                "There is already a “{name}” {place}."
            )));
        }
        let live = store.live_files(&self.id)?;
        // The files that go, and whether each is on disk now: one that has
        // already gone is not expected to be found after.
        let going: Vec<(&FileRow, String, bool)> = live
            .iter()
            .filter_map(|row| {
                let moved = moved_path(&row.rel_path, from, &to)?;
                Some((row, moved, self.abs_path(&row.rel_path).exists()))
            })
            .collect();

        std::fs::rename(&src, &dest).map_err(|e| Error::io(&src, e))?;
        let scan = self.scan()?;
        let listed: HashSet<&str> = scan.files.iter().map(|f| f.rel_path.as_str()).collect();
        let lost = going
            .iter()
            .any(|(_, moved, there)| *there && !listed.contains(moved.as_str()));
        if lost || (dest.is_dir() && !scan.dirs.contains(&dest)) {
            std::fs::rename(&dest, &src).map_err(|e| Error::io(&dest, e))?;
            return Err(Error::Other(format!(
                "“{name}” would be hidden there (by .gitignore, or because Margin never looks in a folder of that name), so it wasn't moved."
            )));
        }

        let now = now_ms();
        store.transaction(|store| {
            for (row, moved, _) in &going {
                // A file once at the new path that has gone without the
                // watcher noticing yet: it is gone.
                if let Some(old) = live.iter().find(|other| &other.rel_path == moved) {
                    if !going.iter().any(|(row, _, _)| row.id == old.id) {
                        store.set_file_deleted(old.id, Some(now))?;
                    }
                }
                store.rename_file(row.id, moved)?;
            }
            Ok(())
        })?;
        self.remember_rest(&scan);
        Ok(to)
    }

    // ── Reading and saving ──────────────────────────────────────────────────

    pub(crate) fn owned_file(&self, store: &Store, file_id: i64) -> Result<FileRow> {
        let row = store.file(file_id)?;
        if row.project_id != self.id {
            return Err(Error::UnknownFile(file_id));
        }
        Ok(row)
    }

    /// Where one of the project's files is on disk.
    pub fn file_path(&self, file_id: i64) -> Result<PathBuf> {
        let store = self.lock();
        Ok(self.abs_path(&self.owned_file(&store, file_id)?.rel_path))
    }

    /// Read a file from disk, first recording anything that changed there.
    pub fn read_file(&self, file_id: i64) -> Result<FileDoc> {
        let store = self.lock();
        self.read_file_locked(&store, file_id)
    }

    pub(crate) fn read_file_locked(&self, store: &Store, file_id: i64) -> Result<FileDoc> {
        let row = self.owned_file(store, file_id)?;
        let abs = self.abs_path(&row.rel_path);
        let content = fsutil::read_utf8(&abs)?;
        let hash = blob::hash(content.as_bytes());
        let row = if row.current_blob.as_deref() != Some(hash.as_str()) {
            self.reconcile_locked(store, &HashSet::from([row.rel_path.clone()]), false)?;
            store.file(file_id)?
        } else {
            row
        };
        let rev_id = row.current_rev.ok_or(Error::UnknownFile(file_id))?;
        Ok(FileDoc {
            file_id,
            rel_path: row.rel_path.clone(),
            unread: self.unread_info(store, &row, &content)?,
            revision: store.revision(rev_id)?,
            content,
            hash,
        })
    }

    fn unread_info(
        &self,
        store: &Store,
        row: &FileRow,
        current: &str,
    ) -> Result<Option<UnreadInfo>> {
        let mark = store.read_mark(row.id)?;
        let (since_rev, since_at, old) = match mark {
            Some(mark) => {
                if Some(&mark.blob_hash) == row.current_blob.as_ref() {
                    return Ok(None);
                }
                (
                    Some(mark.rev_id),
                    Some(store.revision(mark.rev_id)?.created_at),
                    store.blob_text(&mark.blob_hash)?,
                )
            }
            // Never read: the whole file is new to the reader.
            None => (None, None, String::new()),
        };

        // One entry per author, counting distinct turns, most recent first.
        let mut authors: Vec<AuthorSummary> = Vec::new();
        let mut seen_turns = HashSet::new();
        for rev in store.revisions(row.id, since_rev)? {
            if !seen_turns.insert(rev.turn_id) {
                continue;
            }
            match authors
                .iter_mut()
                .find(|a| a.kind == rev.author_kind && a.name == rev.author_name)
            {
                Some(a) => a.turns += 1,
                None => authors.push(AuthorSummary {
                    kind: rev.author_kind,
                    name: rev.author_name,
                    turns: 1,
                }),
            }
        }

        let stats = diff::stats(&old, current);
        Ok(Some(UnreadInfo {
            since_rev,
            since_at,
            changes: stats.changes,
            words_added: stats.words_added,
            words_removed: stats.words_removed,
            authors,
        }))
    }

    /// Write the user's edit to disk and record it as theirs.
    ///
    /// `base_hash` is the hash of the content the edit was based on. If the
    /// file on disk is neither that nor already the new content, someone else
    /// wrote it in the meantime: nothing is written and the disk version is
    /// returned so the caller can merge and retry.
    pub fn save_file(&self, file_id: i64, content: &str, base_hash: &str) -> Result<SaveOutcome> {
        let store = self.lock();
        self.save_locked(&store, file_id, content, base_hash)
    }

    pub(crate) fn save_locked(
        &self,
        store: &Store,
        file_id: i64,
        content: &str,
        base_hash: &str,
    ) -> Result<SaveOutcome> {
        let row = self.owned_file(store, file_id)?;
        let abs = self.abs_path(&row.rel_path);
        let new_hash = blob::hash(content.as_bytes());

        let disk_hash = match std::fs::read(&abs) {
            Ok(bytes) => Some(blob::hash(&bytes)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(Error::io(&abs, e)),
        };
        if let Some(disk) = &disk_hash {
            if disk != base_hash && *disk != new_hash {
                return Ok(SaveOutcome::Conflict {
                    disk: self.read_file_locked(store, file_id)?,
                });
            }
        }

        // Anything on disk the store hasn't recorded yet belongs to someone
        // else; record it before our revision so it isn't credited to "You".
        if disk_hash.is_some() && disk_hash != row.current_blob {
            self.reconcile_locked(store, &HashSet::from([row.rel_path.clone()]), false)?;
        }
        if disk_hash.as_deref() != Some(new_hash.as_str()) {
            fsutil::write_atomic(&abs, content.as_bytes(), &self.scratch)?;
        }

        let row = store.file(file_id)?;
        let revision = if row.current_blob.as_deref() == Some(new_hash.as_str()) {
            store.revision(row.current_rev.ok_or(Error::UnknownFile(file_id))?)?
        } else {
            let git = GitRepo::discover(&self.root);
            let head = git.as_ref().and_then(|g| g.head_hex());
            let was_read = self.is_read(store, &row)?;
            let revision = store.record_revision(NewRevision {
                file_id,
                content: content.as_bytes(),
                author_kind: AuthorKind::User,
                author_name: None,
                head_commit: head.as_deref(),
                git_commit: None,
                ai_assisted: false,
                baseline: false,
                agent: None,
                at: now_ms(),
            })?;
            if was_read {
                // You wrote it, so you've read it — unless there were unread
                // changes underneath, which stay unread.
                store.set_read_mark(file_id, revision.id, revision.created_at)?;
            } else {
                settle_read_mark(store, &revision)?;
            }
            revision
        };

        if let Ok(meta) = std::fs::metadata(&abs) {
            let (mtime, size) = stat_key(&meta);
            let git_oid = GitRepo::discover(&self.root)
                .and_then(|g| g.blob_oid(content.as_bytes()))
                .map(|id| id.to_hex().to_string());
            store.set_file_stat(file_id, mtime, size, git_oid.as_deref())?;
        }
        if row.deleted_at.is_some() {
            store.set_file_deleted(file_id, None)?;
        }

        Ok(SaveOutcome::Saved {
            hash: new_hash,
            revision,
        })
    }

    pub(crate) fn is_read(&self, store: &Store, row: &FileRow) -> Result<bool> {
        Ok(store
            .read_mark(row.id)?
            .is_some_and(|mark| Some(mark.blob_hash) == row.current_blob))
    }

    /// Move the read marker to the file's current revision.
    pub fn mark_read(&self, file_id: i64) -> Result<()> {
        let store = self.lock();
        let row = self.owned_file(&store, file_id)?;
        if let Some(rev) = row.current_rev {
            store.set_read_mark(file_id, rev, now_ms())?;
        }
        Ok(())
    }

    /// Revisions of a file, newest first.
    pub fn revisions(&self, file_id: i64) -> Result<Vec<RevisionInfo>> {
        let store = self.lock();
        self.owned_file(&store, file_id)?;
        store.revisions(file_id, None)
    }
}

/// The name typed for a new file or folder, or why it won't do. It names one
/// thing in one folder, so it can't hold a path.
fn entry_name(name: &str) -> Result<&str> {
    let name = name.trim();
    if name.is_empty() {
        return Err(Error::Other("Give it a name.".into()));
    }
    if name == "." || name == ".." || name.contains(['/', '\\', '\0']) {
        return Err(Error::Other(format!(
            "“{name}” can't be a name: it has to be one name, with no slashes."
        )));
    }
    Ok(name)
}

fn taken_or_io(abs: &Path, name: &str, e: std::io::Error) -> Error {
    if e.kind() == std::io::ErrorKind::AlreadyExists {
        Error::Other(format!("There is already a “{name}” here."))
    } else {
        Error::io(abs, e)
    }
}

/// Where `path` ends up when what is at `from` moves to `to`: itself, or
/// anything inside it. `None` for a path that doesn't move.
fn moved_path(path: &str, from: &str, to: &str) -> Option<String> {
    if path == from {
        return Some(to.to_string());
    }
    let rest = path.strip_prefix(from)?.strip_prefix('/')?;
    Some(format!("{to}/{rest}"))
}

/// Made, not found by the scan, and so taken away again.
fn unlisted(name: &str) -> Error {
    Error::Other(format!(
        "“{name}” would be hidden here (by .gitignore, or because Margin never looks in a folder of that name), so it wasn't made."
    ))
}

/// A file that has come back to exactly what the reader last saw (a change
/// was undone, by anyone) is read again: move the marker up to the revision
/// that got it there, so history shows nothing pending after it.
fn settle_read_mark(store: &Store, revision: &RevisionInfo) -> Result<()> {
    if let Some(mark) = store.read_mark(revision.file_id)? {
        if mark.rev_id != revision.id && mark.blob_hash == revision.blob_hash {
            store.set_read_mark(revision.file_id, revision.id, revision.created_at)?;
        }
    }
    Ok(())
}
