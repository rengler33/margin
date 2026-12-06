//! The app-level SQLite database: projects, files, blobs, revisions, turns,
//! threads, read markers, agent sessions and runs, and settings.
//!
//! This layer only knows about rows. Policy (who authored a change, when a
//! file counts as read) lives in [`crate::project`].
//!
//! More than one process has it open at a time: the app, and the `margin`
//! command an agent runs. Transactions therefore take the write lock up
//! front, so two writers queue behind each other instead of one failing.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension, Row, Transaction, TransactionBehavior};

use crate::blob;
use crate::error::{Error, Result};
use crate::model::{AuthorKind, ProjectKind, RevisionInfo};

/// A turn ends when the author changes or after this long without a change.
pub const TURN_IDLE_GAP_MS: i64 = 10 * 60 * 1000;

const MIGRATIONS: &[&str] = &[
    // 1 — the v0 data model from docs/specs/001-v0.md, plus the bookkeeping columns
    // noted in docs/decisions.md.
    r#"
    CREATE TABLE projects (
        id             TEXT PRIMARY KEY,
        identity       TEXT NOT NULL,
        path           TEXT NOT NULL,
        name           TEXT NOT NULL,
        kind           TEXT NOT NULL DEFAULT 'folder',
        created_at     INTEGER NOT NULL,
        last_opened_at INTEGER NOT NULL
    );
    CREATE INDEX projects_identity ON projects(identity);
    CREATE INDEX projects_path ON projects(path);

    CREATE TABLE files (
        id           INTEGER PRIMARY KEY,
        project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        rel_path     TEXT NOT NULL,
        current_rev  INTEGER,
        current_blob TEXT,
        renamed_from TEXT,
        deleted_at   INTEGER,
        mtime_ns     INTEGER NOT NULL DEFAULT 0,
        size         INTEGER NOT NULL DEFAULT 0,
        git_oid      TEXT
    );
    -- Only one live file per path; deleted files keep their row and history.
    CREATE UNIQUE INDEX files_live_path ON files(project_id, rel_path)
        WHERE deleted_at IS NULL;
    CREATE INDEX files_project ON files(project_id);

    CREATE TABLE blobs (
        hash    TEXT PRIMARY KEY,
        content BLOB NOT NULL,
        size    INTEGER NOT NULL
    ) WITHOUT ROWID;

    CREATE TABLE turns (
        id            INTEGER PRIMARY KEY,
        file_id       INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        author_kind   TEXT NOT NULL,
        author_name   TEXT,
        agent_session TEXT,
        started_at    INTEGER NOT NULL,
        ended_at      INTEGER NOT NULL
    );
    CREATE INDEX turns_file ON turns(file_id, id);

    CREATE TABLE revisions (
        id          INTEGER PRIMARY KEY,
        file_id     INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        blob_hash   TEXT NOT NULL REFERENCES blobs(hash),
        parent_id   INTEGER REFERENCES revisions(id),
        author_kind TEXT NOT NULL,
        author_name TEXT,
        turn_id     INTEGER NOT NULL REFERENCES turns(id),
        created_at  INTEGER NOT NULL,
        head_commit TEXT,
        git_commit  TEXT,
        ai_assisted INTEGER NOT NULL DEFAULT 0,
        -- Content that was already there when the project was first opened.
        baseline    INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX revisions_file ON revisions(file_id, id);

    CREATE TABLE threads (
        id          INTEGER PRIMARY KEY,
        file_id     INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        kind        TEXT NOT NULL,
        status      TEXT NOT NULL DEFAULT 'open',
        quote       TEXT NOT NULL,
        prefix      TEXT NOT NULL DEFAULT '',
        suffix      TEXT NOT NULL DEFAULT '',
        offset_hint INTEGER NOT NULL DEFAULT 0,
        created_rev INTEGER REFERENCES revisions(id),
        created_at  INTEGER NOT NULL
    );
    CREATE INDEX threads_file ON threads(file_id, status);

    CREATE TABLE comments (
        id          INTEGER PRIMARY KEY,
        thread_id   INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        author_kind TEXT NOT NULL,
        body        TEXT NOT NULL,
        created_at  INTEGER NOT NULL
    );
    CREATE INDEX comments_thread ON comments(thread_id, id);

    CREATE TABLE read_marks (
        file_id    INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
        rev_id     INTEGER NOT NULL REFERENCES revisions(id),
        updated_at INTEGER NOT NULL
    );

    CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    ) WITHOUT ROWID;
    "#,
    // 2 — "Keep" on a single change moves the reader's baseline to content
    // that no revision ever had (the last-read version plus the kept change),
    // so the marker can carry its own content.
    r#"
    ALTER TABLE read_marks ADD COLUMN blob_hash TEXT REFERENCES blobs(hash);
    "#,
    // 3 — sending threads to an agent (docs/specs/002-sending-threads.md).
    // Beyond the spec's columns: `in_terminal` (the session was handed to the
    // agent's own tool; dropped in 6), `queued_at`, the agent's name and the revision an
    // edit report became on `agent_edits`, and the run on comments and turns.
    r#"
    ALTER TABLE comments ADD COLUMN author_name TEXT;
    ALTER TABLE comments ADD COLUMN run_id INTEGER;
    ALTER TABLE projects ADD COLUMN agent TEXT;
    ALTER TABLE turns ADD COLUMN agent_run INTEGER;

    CREATE TABLE agent_sessions (
        project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        agent       TEXT NOT NULL,
        session_id  TEXT,
        forked_from TEXT,
        in_terminal INTEGER NOT NULL DEFAULT 0,
        updated_at  INTEGER NOT NULL,
        PRIMARY KEY (project_id, agent)
    ) WITHOUT ROWID;

    CREATE TABLE agent_runs (
        id         INTEGER PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        agent      TEXT NOT NULL,
        session_id TEXT,
        token      TEXT NOT NULL,
        thread_ids TEXT NOT NULL,
        status     TEXT NOT NULL DEFAULT 'queued',
        error      TEXT,
        queued_at  INTEGER NOT NULL,
        started_at INTEGER,
        ended_at   INTEGER
    );
    CREATE INDEX agent_runs_project ON agent_runs(project_id, id);
    CREATE UNIQUE INDEX agent_runs_token ON agent_runs(token);

    CREATE TABLE agent_edits (
        id          INTEGER PRIMARY KEY,
        run_id      INTEGER NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
        agent       TEXT NOT NULL,
        agent_name  TEXT NOT NULL,
        session_id  TEXT,
        file_id     INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        blob_hash   TEXT NOT NULL,
        reported_at INTEGER NOT NULL,
        -- The revision this report was matched to; NULL until reconcile
        -- (or a late report) has used it.
        revision_id INTEGER REFERENCES revisions(id) ON DELETE SET NULL
    );
    CREATE INDEX agent_edits_file ON agent_edits(file_id, blob_hash);
    CREATE INDEX agent_edits_run ON agent_edits(run_id, file_id);
    "#,
    // 4 — a project removed from the recent lists, until it is next opened.
    // Its history stays.
    r#"
    ALTER TABLE projects ADD COLUMN removed_from_recents INTEGER NOT NULL DEFAULT 0;
    "#,
    // 5 — a file removed from Recent files: when. It is listed again once
    // it is edited, or opened on its own, after that.
    r#"
    ALTER TABLE files ADD COLUMN removed_from_recents_at INTEGER;
    "#,
    // 6 — "Open in Terminal" is gone, and with it `in_terminal`: a session
    // is never handed over.
    r#"
    ALTER TABLE agent_sessions DROP COLUMN in_terminal;
    "#,
];

#[derive(Debug, Clone)]
pub struct RecentFileRow {
    pub file_id: i64,
    pub project_id: String,
    pub project_path: String,
    pub project_kind: ProjectKind,
    pub rel_path: String,
    pub at: i64,
    pub unread: bool,
}

impl RecentFileRow {
    /// Where the file is on disk.
    pub fn path(&self) -> PathBuf {
        let project = Path::new(&self.project_path);
        match self.project_kind {
            ProjectKind::File => project.to_path_buf(),
            ProjectKind::Folder => project.join(&self.rel_path),
        }
    }
}

#[derive(Debug, Clone)]
pub struct ProjectRow {
    pub id: String,
    pub identity: String,
    pub path: String,
    pub name: String,
    pub kind: ProjectKind,
    pub created_at: i64,
    pub last_opened_at: i64,
}

#[derive(Debug, Clone)]
pub struct FileRow {
    pub id: i64,
    pub project_id: String,
    pub rel_path: String,
    pub current_rev: Option<i64>,
    pub current_blob: Option<String>,
    pub renamed_from: Option<String>,
    pub deleted_at: Option<i64>,
    pub mtime_ns: i64,
    pub size: i64,
    pub git_oid: Option<String>,
}

/// One row of the sidebar listing, before git status is layered on.
#[derive(Debug, Clone)]
pub struct FileListing {
    pub file: FileRow,
    pub author_kind: AuthorKind,
    pub author_name: Option<String>,
    pub changed_at: i64,
    /// Blob the read marker points at; `None` if the file has never been read.
    pub read_blob: Option<String>,
    pub open_threads: i64,
}

#[derive(Debug, Clone)]
pub struct ReadMark {
    pub rev_id: i64,
    pub updated_at: i64,
    /// Hash of the content the reader has seen.
    pub blob_hash: String,
}

#[derive(Debug, Clone)]
pub struct TurnRow {
    pub id: i64,
    pub author_kind: AuthorKind,
    pub author_name: Option<String>,
    pub agent_session: Option<String>,
    pub agent_run: Option<i64>,
    pub started_at: i64,
    pub ended_at: i64,
}

/// The run an agent's revision belongs to. Each run is a turn of its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AgentStamp<'a> {
    pub run_id: i64,
    pub session: Option<&'a str>,
}

pub struct NewAgentEdit<'a> {
    pub run_id: i64,
    pub agent: &'a str,
    pub agent_name: &'a str,
    pub session: Option<&'a str>,
    pub file_id: i64,
    pub blob_hash: &'a str,
    pub at: i64,
}

/// An edit report waiting to be matched to a revision.
#[derive(Debug, Clone)]
pub struct AgentEditRow {
    pub id: i64,
    pub run_id: i64,
    pub agent_name: String,
    pub session: Option<String>,
}

pub struct NewRevision<'a> {
    pub file_id: i64,
    pub content: &'a [u8],
    pub author_kind: AuthorKind,
    pub author_name: Option<&'a str>,
    /// HEAD at the time of recording, so a later change can tell whether a
    /// ref moved in between.
    pub head_commit: Option<&'a str>,
    pub git_commit: Option<&'a str>,
    pub ai_assisted: bool,
    /// The content predates Margin's knowledge of the project.
    pub baseline: bool,
    /// Set for `ai` revisions.
    pub agent: Option<AgentStamp<'a>>,
    pub at: i64,
}

pub struct Store {
    conn: Connection,
}

impl Store {
    pub fn open(path: &Path) -> Result<Store> {
        let conn = Connection::open(path)?;
        Self::init(conn)
    }

    pub fn open_in_memory() -> Result<Store> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> Result<Store> {
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        let mut store = Store { conn };
        store.migrate()?;
        Ok(store)
    }

    fn migrate(&mut self) -> Result<()> {
        let version: i64 = self
            .conn
            .pragma_query_value(None, "user_version", |r| r.get(0))?;
        for (i, sql) in MIGRATIONS.iter().enumerate().skip(version as usize) {
            let tx = self.conn.transaction()?;
            tx.execute_batch(sql)?;
            tx.pragma_update(None, "user_version", (i + 1) as i64)?;
            tx.commit()?;
        }
        Ok(())
    }

    /// The connection, for modules that own their own tables' queries.
    pub(crate) fn conn(&self) -> &Connection {
        &self.conn
    }

    /// Run `f` inside a transaction; roll back if it fails. Nested calls
    /// join the transaction already open.
    pub fn transaction<T>(&self, f: impl FnOnce(&Store) -> Result<T>) -> Result<T> {
        if !self.conn.is_autocommit() {
            return f(self);
        }
        // Immediate: with another process writing, a transaction that reads
        // first and writes later would fail instead of waiting its turn.
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let out = f(self)?;
        tx.commit()?;
        Ok(out)
    }

    /// Changes every time another connection commits. The app polls it to
    /// notice what the `margin` command wrote.
    pub fn data_version(&self) -> Result<i64> {
        Ok(self
            .conn
            .pragma_query_value(None, "data_version", |r| r.get(0))?)
    }

    // ── Projects ────────────────────────────────────────────────────────────

    fn project_from(row: &Row<'_>) -> rusqlite::Result<ProjectRow> {
        Ok(ProjectRow {
            id: row.get(0)?,
            identity: row.get(1)?,
            path: row.get(2)?,
            name: row.get(3)?,
            kind: ProjectKind::parse(&row.get::<_, String>(4)?),
            created_at: row.get(5)?,
            last_opened_at: row.get(6)?,
        })
    }

    const PROJECT_COLS: &'static str = "id, identity, path, name, kind, created_at, last_opened_at";

    pub fn project(&self, id: &str) -> Result<Option<ProjectRow>> {
        Ok(self
            .conn
            .query_row(
                &format!("SELECT {} FROM projects WHERE id = ?1", Self::PROJECT_COLS),
                [id],
                Self::project_from,
            )
            .optional()?)
    }

    pub fn project_by_path(&self, path: &str) -> Result<Option<ProjectRow>> {
        Ok(self
            .conn
            .query_row(
                &format!(
                    "SELECT {} FROM projects WHERE path = ?1
                     ORDER BY last_opened_at DESC LIMIT 1",
                    Self::PROJECT_COLS
                ),
                [path],
                Self::project_from,
            )
            .optional()?)
    }

    pub fn projects_by_identity(&self, identity: &str) -> Result<Vec<ProjectRow>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {} FROM projects WHERE identity = ?1 ORDER BY last_opened_at DESC",
            Self::PROJECT_COLS
        ))?;
        let rows = stmt.query_map([identity], Self::project_from)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The projects to list as recent, most recently opened first.
    pub fn recent_projects(&self) -> Result<Vec<ProjectRow>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {} FROM projects WHERE removed_from_recents = 0
             ORDER BY last_opened_at DESC",
            Self::PROJECT_COLS
        ))?;
        let rows = stmt.query_map([], Self::project_from)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn projects(&self) -> Result<Vec<ProjectRow>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {} FROM projects ORDER BY last_opened_at DESC",
            Self::PROJECT_COLS
        ))?;
        let rows = stmt.query_map([], Self::project_from)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn insert_project(&self, p: &ProjectRow) -> Result<()> {
        self.conn.execute(
            "INSERT INTO projects (id, identity, path, name, kind, created_at, last_opened_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                p.id,
                p.identity,
                p.path,
                p.name,
                p.kind.as_str(),
                p.created_at,
                p.last_opened_at
            ],
        )?;
        Ok(())
    }

    pub fn update_project_location(&self, id: &str, path: &str, name: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE projects SET path = ?2, name = ?3 WHERE id = ?1",
            params![id, path, name],
        )?;
        Ok(())
    }

    pub fn update_project_identity(&self, id: &str, identity: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE projects SET identity = ?2 WHERE id = ?1",
            params![id, identity],
        )?;
        Ok(())
    }

    /// Opened just now: listed among the recent projects again, if it had
    /// been removed from them.
    pub fn touch_project(&self, id: &str, at: i64) -> Result<()> {
        self.conn.execute(
            "UPDATE projects SET last_opened_at = ?2, removed_from_recents = 0 WHERE id = ?1",
            params![id, at],
        )?;
        Ok(())
    }

    /// Leave a project out of the recent lists until it is next opened.
    /// False if there is no such project.
    pub fn remove_from_recents(&self, id: &str) -> Result<bool> {
        let changed = self.conn.execute(
            "UPDATE projects SET removed_from_recents = 1 WHERE id = ?1",
            [id],
        )?;
        Ok(changed > 0)
    }

    /// Remove a project and all of its history. Blobs no longer referenced by
    /// any revision are dropped with it.
    pub fn delete_project(&self, id: &str) -> Result<()> {
        self.transaction(|s| {
            // Revisions reference each other (parent_id) and are referenced by
            // read marks and threads, so clear them in dependency order rather
            // than leaning on cascade ordering.
            let files = "SELECT id FROM files WHERE project_id = ?1";
            for sql in [
                format!("DELETE FROM read_marks WHERE file_id IN ({files})"),
                format!("DELETE FROM threads WHERE file_id IN ({files})"),
                format!("UPDATE revisions SET parent_id = NULL WHERE file_id IN ({files})"),
                format!("DELETE FROM revisions WHERE file_id IN ({files})"),
                format!("DELETE FROM turns WHERE file_id IN ({files})"),
                "DELETE FROM files WHERE project_id = ?1".to_string(),
                "DELETE FROM projects WHERE id = ?1".to_string(),
            ] {
                s.conn.execute(&sql, [id])?;
            }
            s.conn.execute(
                "DELETE FROM blobs WHERE hash NOT IN (SELECT blob_hash FROM revisions)
                   AND hash NOT IN (SELECT blob_hash FROM read_marks WHERE blob_hash IS NOT NULL)",
                [],
            )?;
            Ok(())
        })
    }

    /// (live markdown files, unread files) for the welcome window.
    pub fn project_counts(&self, id: &str) -> Result<(i64, i64)> {
        Ok(self.conn.query_row(
            "SELECT COUNT(*),
                    COALESCE(SUM(CASE WHEN COALESCE(rm.blob_hash, rr.blob_hash) IS NULL
                                        OR COALESCE(rm.blob_hash, rr.blob_hash) <> f.current_blob
                                      THEN 1 ELSE 0 END), 0)
             FROM files f
             LEFT JOIN read_marks rm ON rm.file_id = f.id
             LEFT JOIN revisions rr ON rr.id = rm.rev_id
             WHERE f.project_id = ?1 AND f.deleted_at IS NULL",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?)
    }

    /// Files you edited (not a baseline: content that was already there),
    /// and the files of single-file projects, most recent first; none from a
    /// project removed from the recent lists. A file in
    /// two projects (a folder, and opened on its own) has a row for each.
    /// Up to `limit` of them (`None`: all).
    pub fn recent_files(&self, limit: Option<usize>) -> Result<Vec<RecentFileRow>> {
        let mut stmt = self.conn.prepare(
            "WITH edits AS (
                 SELECT file_id, MAX(created_at) AS at FROM revisions
                 WHERE author_kind = 'user' AND baseline = 0
                 GROUP BY file_id
             ),
             candidates AS (
                 SELECT f.id, f.project_id, p.path, p.kind, f.rel_path,
                        MAX(COALESCE(e.at, 0),
                            CASE WHEN p.kind = 'file' THEN p.last_opened_at ELSE 0 END) AS at,
                        COALESCE(rm.blob_hash, rr.blob_hash) IS NULL
                            OR COALESCE(rm.blob_hash, rr.blob_hash) <> f.current_blob AS unread,
                        f.removed_from_recents_at AS removed
                 FROM files f
                 JOIN projects p ON p.id = f.project_id
                 LEFT JOIN edits e ON e.file_id = f.id
                 LEFT JOIN read_marks rm ON rm.file_id = f.id
                 LEFT JOIN revisions rr ON rr.id = rm.rev_id
                 WHERE f.deleted_at IS NULL AND p.removed_from_recents = 0
                   AND (e.at IS NOT NULL OR p.kind = 'file')
             )
             SELECT id, project_id, path, kind, rel_path, at, unread FROM candidates
             -- Removed, and not edited or opened since.
             WHERE removed IS NULL OR at > removed
             -- In the same millisecond, the file Margin met later first.
             ORDER BY at DESC, id DESC
             LIMIT ?1",
        )?;
        // SQLite reads a negative limit as none.
        let limit = limit.map_or(-1, |n| n as i64);
        let rows = stmt.query_map([limit], |row| {
            Ok(RecentFileRow {
                file_id: row.get(0)?,
                project_id: row.get(1)?,
                project_path: row.get(2)?,
                project_kind: ProjectKind::parse(&row.get::<_, String>(3)?),
                rel_path: row.get(4)?,
                at: row.get(5)?,
                unread: row.get(6)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Leave a file out of Recent files until it is edited, or opened on
    /// its own, after `at`.
    pub fn remove_file_from_recents(&self, file_id: i64, at: i64) -> Result<()> {
        self.conn.execute(
            "UPDATE files SET removed_from_recents_at = ?2 WHERE id = ?1",
            params![file_id, at],
        )?;
        Ok(())
    }

    pub fn revision_count(&self, project_id: &str) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT COUNT(*) FROM revisions r JOIN files f ON f.id = r.file_id
             WHERE f.project_id = ?1",
            [project_id],
            |r| r.get(0),
        )?)
    }

    // ── Files ───────────────────────────────────────────────────────────────

    const FILE_COLS: &'static str = "f.id, f.project_id, f.rel_path, f.current_rev, \
         f.current_blob, f.renamed_from, f.deleted_at, f.mtime_ns, f.size, f.git_oid";

    fn file_from(row: &Row<'_>) -> rusqlite::Result<FileRow> {
        Ok(FileRow {
            id: row.get(0)?,
            project_id: row.get(1)?,
            rel_path: row.get(2)?,
            current_rev: row.get(3)?,
            current_blob: row.get(4)?,
            renamed_from: row.get(5)?,
            deleted_at: row.get(6)?,
            mtime_ns: row.get(7)?,
            size: row.get(8)?,
            git_oid: row.get(9)?,
        })
    }

    pub fn file(&self, id: i64) -> Result<FileRow> {
        self.conn
            .query_row(
                &format!("SELECT {} FROM files f WHERE f.id = ?1", Self::FILE_COLS),
                [id],
                Self::file_from,
            )
            .optional()?
            .ok_or(Error::UnknownFile(id))
    }

    /// Live (not deleted) files of a project, by path.
    pub fn live_files(&self, project_id: &str) -> Result<Vec<FileRow>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {} FROM files f
             WHERE f.project_id = ?1 AND f.deleted_at IS NULL ORDER BY f.rel_path",
            Self::FILE_COLS
        ))?;
        let rows = stmt.query_map([project_id], Self::file_from)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The live file at `rel_path`, if there is one.
    pub fn live_file_at(&self, project_id: &str, rel_path: &str) -> Result<Option<FileRow>> {
        Ok(self
            .conn
            .query_row(
                &format!(
                    "SELECT {} FROM files f
                     WHERE f.project_id = ?1 AND f.rel_path = ?2 AND f.deleted_at IS NULL",
                    Self::FILE_COLS
                ),
                params![project_id, rel_path],
                Self::file_from,
            )
            .optional()?)
    }

    /// The most recently deleted file that used to live at `rel_path`.
    pub fn deleted_file_at(&self, project_id: &str, rel_path: &str) -> Result<Option<FileRow>> {
        Ok(self
            .conn
            .query_row(
                &format!(
                    "SELECT {} FROM files f
                     WHERE f.project_id = ?1 AND f.rel_path = ?2 AND f.deleted_at IS NOT NULL
                     ORDER BY f.deleted_at DESC LIMIT 1",
                    Self::FILE_COLS
                ),
                params![project_id, rel_path],
                Self::file_from,
            )
            .optional()?)
    }

    pub fn insert_file(&self, project_id: &str, rel_path: &str) -> Result<i64> {
        self.conn.execute(
            "INSERT INTO files (project_id, rel_path) VALUES (?1, ?2)",
            params![project_id, rel_path],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    pub fn rename_file(&self, id: i64, new_rel_path: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE files SET renamed_from = rel_path, rel_path = ?2 WHERE id = ?1",
            params![id, new_rel_path],
        )?;
        Ok(())
    }

    pub fn set_file_deleted(&self, id: i64, deleted_at: Option<i64>) -> Result<()> {
        self.conn.execute(
            "UPDATE files SET deleted_at = ?2 WHERE id = ?1",
            params![id, deleted_at],
        )?;
        Ok(())
    }

    /// Remember what we last saw on disk so unchanged files can be skipped.
    pub fn set_file_stat(
        &self,
        id: i64,
        mtime_ns: i64,
        size: i64,
        git_oid: Option<&str>,
    ) -> Result<()> {
        self.conn.execute(
            "UPDATE files SET mtime_ns = ?2, size = ?3, git_oid = ?4 WHERE id = ?1",
            params![id, mtime_ns, size, git_oid],
        )?;
        Ok(())
    }

    pub fn file_listings(&self, project_id: &str) -> Result<Vec<FileListing>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {}, r.author_kind, r.author_name, r.created_at,
                    COALESCE(rm.blob_hash, rr.blob_hash),
                    (SELECT COUNT(*) FROM threads t
                      WHERE t.file_id = f.id AND t.status = 'open')
             FROM files f
             JOIN revisions r ON r.id = f.current_rev
             LEFT JOIN read_marks rm ON rm.file_id = f.id
             LEFT JOIN revisions rr ON rr.id = rm.rev_id
             WHERE f.project_id = ?1 AND f.deleted_at IS NULL
             ORDER BY f.rel_path",
            Self::FILE_COLS
        ))?;
        let rows = stmt.query_map([project_id], |row| {
            Ok(FileListing {
                file: Self::file_from(row)?,
                author_kind: AuthorKind::parse(&row.get::<_, String>(10)?),
                author_name: row.get(11)?,
                changed_at: row.get(12)?,
                read_blob: row.get(13)?,
                open_threads: row.get(14)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    // ── Blobs ───────────────────────────────────────────────────────────────

    pub fn put_blob(&self, content: &[u8]) -> Result<String> {
        let hash = blob::hash(content);
        self.conn.execute(
            "INSERT OR IGNORE INTO blobs (hash, content, size) VALUES (?1, ?2, ?3)",
            params![hash, blob::compress(content), content.len() as i64],
        )?;
        Ok(hash)
    }

    pub fn blob(&self, hash: &str) -> Result<Vec<u8>> {
        let (compressed, size): (Vec<u8>, i64) = self
            .conn
            .query_row(
                "SELECT content, size FROM blobs WHERE hash = ?1",
                [hash],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or_else(|| Error::CorruptBlob(hash.to_string()))?;
        blob::decompress(hash, &compressed, size as usize)
    }

    pub fn blob_text(&self, hash: &str) -> Result<String> {
        String::from_utf8(self.blob(hash)?).map_err(|_| Error::CorruptBlob(hash.to_string()))
    }

    // ── Revisions and turns ─────────────────────────────────────────────────

    const REV_COLS: &'static str = "id, file_id, parent_id, turn_id, blob_hash, author_kind, \
         author_name, created_at, git_commit, ai_assisted, baseline, head_commit";

    fn revision_from(row: &Row<'_>) -> rusqlite::Result<(RevisionInfo, Option<String>)> {
        Ok((
            RevisionInfo {
                id: row.get(0)?,
                file_id: row.get(1)?,
                parent_id: row.get(2)?,
                turn_id: row.get(3)?,
                blob_hash: row.get(4)?,
                author_kind: AuthorKind::parse(&row.get::<_, String>(5)?),
                author_name: row.get(6)?,
                created_at: row.get(7)?,
                git_commit: row.get(8)?,
                ai_assisted: row.get::<_, i64>(9)? != 0,
                baseline: row.get::<_, i64>(10)? != 0,
            },
            row.get(11)?,
        ))
    }

    pub fn revision(&self, id: i64) -> Result<RevisionInfo> {
        Ok(self.revision_with_head(id)?.0)
    }

    /// A revision plus the HEAD commit recorded alongside it.
    pub fn revision_with_head(&self, id: i64) -> Result<(RevisionInfo, Option<String>)> {
        self.conn
            .query_row(
                &format!("SELECT {} FROM revisions WHERE id = ?1", Self::REV_COLS),
                [id],
                Self::revision_from,
            )
            .optional()?
            .ok_or(Error::UnknownRevision(id))
    }

    /// Revisions of a file, newest first. `after` limits the result to
    /// revisions newer than that id.
    pub fn revisions(&self, file_id: i64, after: Option<i64>) -> Result<Vec<RevisionInfo>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {} FROM revisions WHERE file_id = ?1 AND id > ?2 ORDER BY id DESC",
            Self::REV_COLS
        ))?;
        let rows = stmt.query_map(params![file_id, after.unwrap_or(0)], |r| {
            Self::revision_from(r).map(|(rev, _)| rev)
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Store `content` as the file's new current revision, extending the
    /// current turn when the author is unchanged and the idle gap is short.
    pub fn record_revision(&self, new: NewRevision<'_>) -> Result<RevisionInfo> {
        self.transaction(|s| {
            let hash = s.put_blob(new.content)?;
            let parent: Option<i64> = s.conn.query_row(
                "SELECT current_rev FROM files WHERE id = ?1",
                [new.file_id],
                |r| r.get(0),
            )?;

            // The turn of the file's newest revision (not simply the newest
            // turn: a late edit report can give an older revision a new one).
            // id, author kind, author name, agent run, ended at
            type LastTurn = (i64, String, Option<String>, Option<i64>, i64);
            let last_turn: Option<LastTurn> = s
                .conn
                .query_row(
                    "SELECT t.id, t.author_kind, t.author_name, t.agent_run, t.ended_at
                     FROM revisions r JOIN turns t ON t.id = r.turn_id
                     WHERE r.id = ?1",
                    [parent],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .optional()?;
            let turn_id = match last_turn {
                // The baseline is its own turn: whatever comes next, even
                // from the same kind of author, is the first real change.
                // So is each run of an agent.
                Some((id, kind, name, agent_run, ended_at))
                    if !new.baseline
                        && !s.is_baseline_turn(id)?
                        && kind == new.author_kind.as_str()
                        && name.as_deref() == new.author_name
                        && agent_run == new.agent.map(|a| a.run_id)
                        && new.at - ended_at <= TURN_IDLE_GAP_MS =>
                {
                    s.conn.execute(
                        "UPDATE turns SET ended_at = ?2 WHERE id = ?1",
                        params![id, new.at],
                    )?;
                    id
                }
                _ => s.insert_turn(
                    new.file_id,
                    new.author_kind,
                    new.author_name,
                    new.agent,
                    new.at,
                )?,
            };

            s.conn.execute(
                "INSERT INTO revisions (file_id, blob_hash, parent_id, author_kind, author_name,
                                        turn_id, created_at, head_commit, git_commit, ai_assisted,
                                        baseline)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    new.file_id,
                    hash,
                    parent,
                    new.author_kind.as_str(),
                    new.author_name,
                    turn_id,
                    new.at,
                    new.head_commit,
                    new.git_commit,
                    new.ai_assisted as i64,
                    new.baseline as i64
                ],
            )?;
            let id = s.conn.last_insert_rowid();
            s.conn.execute(
                "UPDATE files SET current_rev = ?2, current_blob = ?3 WHERE id = ?1",
                params![new.file_id, id, hash],
            )?;
            s.revision(id)
        })
    }

    fn insert_turn(
        &self,
        file_id: i64,
        kind: AuthorKind,
        name: Option<&str>,
        agent: Option<AgentStamp<'_>>,
        at: i64,
    ) -> Result<i64> {
        self.conn.execute(
            "INSERT INTO turns (file_id, author_kind, author_name, agent_session, agent_run,
                                started_at, ended_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
            params![
                file_id,
                kind.as_str(),
                name,
                agent.and_then(|a| a.session),
                agent.map(|a| a.run_id),
                at
            ],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    pub fn turn(&self, id: i64) -> Result<TurnRow> {
        Ok(self.conn.query_row(
            "SELECT id, author_kind, author_name, agent_session, agent_run, started_at, ended_at
             FROM turns WHERE id = ?1",
            [id],
            |r| {
                Ok(TurnRow {
                    id: r.get(0)?,
                    author_kind: AuthorKind::parse(&r.get::<_, String>(1)?),
                    author_name: r.get(2)?,
                    agent_session: r.get(3)?,
                    agent_run: r.get(4)?,
                    started_at: r.get(5)?,
                    ended_at: r.get(6)?,
                })
            },
        )?)
    }

    /// Give the file's newest revision to an agent after the fact: its hook
    /// reported the edit only once the change had been recorded as External.
    ///
    /// The revision joins the turn before it when that is the same run's,
    /// keeps its own turn when it has one to itself, and otherwise leaves
    /// the External turn it was grouped into for a new one.
    pub(crate) fn reattribute_to_agent(
        &self,
        rev_id: i64,
        name: &str,
        agent: AgentStamp<'_>,
    ) -> Result<()> {
        self.transaction(|s| {
            let rev = s.revision(rev_id)?;
            let old_turn = rev.turn_id;
            let alone: bool = s.conn.query_row(
                "SELECT COUNT(*) = 1 FROM revisions WHERE turn_id = ?1",
                [old_turn],
                |r| r.get(0),
            )?;
            let before = match rev.parent_id {
                Some(parent) => Some(s.turn(s.revision(parent)?.turn_id)?),
                None => None,
            };
            let joins = before.filter(|t| {
                t.id != old_turn
                    && t.author_kind == AuthorKind::Ai
                    && t.agent_run == Some(agent.run_id)
            });

            let turn_id = if let Some(turn) = joins {
                s.conn.execute(
                    "UPDATE turns SET ended_at = ?2 WHERE id = ?1",
                    params![turn.id, rev.created_at],
                )?;
                turn.id
            } else if alone {
                s.conn.execute(
                    "UPDATE turns SET author_kind = 'ai', author_name = ?2, agent_session = ?3,
                                      agent_run = ?4
                     WHERE id = ?1",
                    params![old_turn, name, agent.session, agent.run_id],
                )?;
                old_turn
            } else {
                s.insert_turn(
                    rev.file_id,
                    AuthorKind::Ai,
                    Some(name),
                    Some(agent),
                    rev.created_at,
                )?
            };
            s.conn.execute(
                "UPDATE revisions SET author_kind = 'ai', author_name = ?2, turn_id = ?3
                 WHERE id = ?1",
                params![rev_id, name, turn_id],
            )?;
            if turn_id != old_turn {
                if alone {
                    s.conn
                        .execute("DELETE FROM turns WHERE id = ?1", [old_turn])?;
                } else {
                    // The turn it left ends at its own last revision again.
                    s.conn.execute(
                        "UPDATE turns SET ended_at =
                            (SELECT MAX(created_at) FROM revisions WHERE turn_id = ?1)
                         WHERE id = ?1",
                        [old_turn],
                    )?;
                }
            }
            Ok(())
        })
    }

    /// The newest revisions across a whole project, newest first.
    pub fn project_revisions(&self, project_id: &str, limit: usize) -> Result<Vec<RevisionInfo>> {
        let cols = Self::REV_COLS
            .split(", ")
            .map(|c| format!("r.{c}"))
            .collect::<Vec<_>>()
            .join(", ");
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {cols} FROM revisions r JOIN files f ON f.id = r.file_id
             WHERE f.project_id = ?1 ORDER BY r.id DESC LIMIT ?2"
        ))?;
        let rows = stmt.query_map(params![project_id, limit as i64], |r| {
            Self::revision_from(r).map(|(rev, _)| rev)
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Every file of a project, deleted ones included, for showing history.
    pub fn all_files(&self, project_id: &str) -> Result<Vec<FileRow>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {} FROM files f WHERE f.project_id = ?1",
            Self::FILE_COLS
        ))?;
        let rows = stmt.query_map([project_id], Self::file_from)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    fn is_baseline_turn(&self, turn_id: i64) -> Result<bool> {
        Ok(self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM revisions WHERE turn_id = ?1 AND baseline = 1)",
            [turn_id],
            |r| r.get(0),
        )?)
    }

    // ── Agent edit reports ──────────────────────────────────────────────────

    /// Record that an agent's hook reported writing `blob_hash` to a file.
    pub(crate) fn insert_agent_edit(&self, edit: &NewAgentEdit<'_>) -> Result<i64> {
        self.conn.execute(
            "INSERT INTO agent_edits (run_id, agent, agent_name, session_id, file_id, blob_hash,
                                      reported_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                edit.run_id,
                edit.agent,
                edit.agent_name,
                edit.session,
                edit.file_id,
                edit.blob_hash,
                edit.at
            ],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// A report not yet matched to a revision that says an agent wrote
    /// exactly this content, no earlier than `since`. A report older than
    /// the file's current revision describes a state the file has left.
    pub(crate) fn pending_agent_edit(
        &self,
        file_id: i64,
        blob_hash: &str,
        since: i64,
    ) -> Result<Option<AgentEditRow>> {
        Ok(self
            .conn
            .query_row(
                "SELECT id, run_id, agent_name, session_id FROM agent_edits
                 WHERE file_id = ?1 AND blob_hash = ?2 AND revision_id IS NULL
                   AND reported_at >= ?3
                 ORDER BY id DESC LIMIT 1",
                params![file_id, blob_hash, since],
                |r| {
                    Ok(AgentEditRow {
                        id: r.get(0)?,
                        run_id: r.get(1)?,
                        agent_name: r.get(2)?,
                        session: r.get(3)?,
                    })
                },
            )
            .optional()?)
    }

    /// Tie a report to the revision it explains, so it is used only once.
    pub(crate) fn consume_agent_edit(&self, id: i64, revision_id: i64) -> Result<()> {
        self.conn.execute(
            "UPDATE agent_edits SET revision_id = ?2 WHERE id = ?1",
            params![id, revision_id],
        )?;
        Ok(())
    }

    // ── Read markers ────────────────────────────────────────────────────────

    /// The read marker: the revision it sits at, when it was set, and the
    /// content the reader has seen (which differs from that revision's own
    /// content once individual changes have been kept).
    pub fn read_mark(&self, file_id: i64) -> Result<Option<ReadMark>> {
        Ok(self
            .conn
            .query_row(
                "SELECT rm.rev_id, rm.updated_at, COALESCE(rm.blob_hash, r.blob_hash)
                 FROM read_marks rm JOIN revisions r ON r.id = rm.rev_id
                 WHERE rm.file_id = ?1",
                [file_id],
                |r| {
                    Ok(ReadMark {
                        rev_id: r.get(0)?,
                        updated_at: r.get(1)?,
                        blob_hash: r.get(2)?,
                    })
                },
            )
            .optional()?)
    }

    /// Move the read marker to a revision.
    pub fn set_read_mark(&self, file_id: i64, rev_id: i64, at: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO read_marks (file_id, rev_id, updated_at, blob_hash)
             VALUES (?1, ?2, ?3, NULL)
             ON CONFLICT(file_id) DO UPDATE SET rev_id = ?2, updated_at = ?3, blob_hash = NULL",
            params![file_id, rev_id, at],
        )?;
        Ok(())
    }

    /// Record that the reader has seen `content`, without moving the marker
    /// to a different revision. Requires an existing marker.
    pub fn set_read_content(&self, file_id: i64, content: &[u8], at: i64) -> Result<()> {
        let hash = self.put_blob(content)?;
        self.conn.execute(
            "UPDATE read_marks SET blob_hash = ?2, updated_at = ?3 WHERE file_id = ?1",
            params![file_id, hash, at],
        )?;
        Ok(())
    }

    // ── Settings ────────────────────────────────────────────────────────────

    pub fn setting(&self, key: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| {
                r.get(0)
            })
            .optional()?)
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = ?2",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn settings(&self) -> Result<HashMap<String, String>> {
        let mut stmt = self.conn.prepare("SELECT key, value FROM settings")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store_with_file() -> (Store, i64) {
        let store = Store::open_in_memory().unwrap();
        store
            .insert_project(&ProjectRow {
                id: "p".into(),
                identity: "uuid:p".into(),
                path: "/tmp/p".into(),
                name: "p".into(),
                kind: ProjectKind::Folder,
                created_at: 0,
                last_opened_at: 0,
            })
            .unwrap();
        let file = store.insert_file("p", "a.md").unwrap();
        (store, file)
    }

    fn rev<'a>(file_id: i64, content: &'a str, kind: AuthorKind, at: i64) -> NewRevision<'a> {
        NewRevision {
            file_id,
            content: content.as_bytes(),
            author_kind: kind,
            author_name: None,
            head_commit: None,
            git_commit: None,
            ai_assisted: false,
            baseline: false,
            agent: None,
            at,
        }
    }

    fn baseline(file_id: i64, content: &str, at: i64) -> NewRevision<'_> {
        NewRevision {
            baseline: true,
            ..rev(file_id, content, AuthorKind::External, at)
        }
    }

    #[test]
    fn migrations_are_idempotent() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("margin.db");
        drop(Store::open(&path).unwrap());
        let store = Store::open(&path).unwrap();
        let mode: String = store
            .conn
            .pragma_query_value(None, "journal_mode", |r| r.get(0))
            .unwrap();
        assert_eq!(mode, "wal");
    }

    #[test]
    fn revisions_chain_and_dedupe_blobs() {
        let (store, file) = store_with_file();
        let r1 = store.record_revision(baseline(file, "one", 1)).unwrap();
        let r2 = store
            .record_revision(rev(file, "two", AuthorKind::User, 2))
            .unwrap();
        let r3 = store
            .record_revision(rev(file, "one", AuthorKind::User, 3))
            .unwrap();

        assert!(r1.baseline && r1.parent_id.is_none());
        assert_eq!(r2.parent_id, Some(r1.id));
        assert_eq!(r3.blob_hash, r1.blob_hash);
        let blobs: i64 = store
            .conn
            .query_row("SELECT COUNT(*) FROM blobs", [], |r| r.get(0))
            .unwrap();
        assert_eq!(blobs, 2);
        assert_eq!(store.blob_text(&r2.blob_hash).unwrap(), "two");
        assert_eq!(store.file(file).unwrap().current_rev, Some(r3.id));
        assert_eq!(store.revisions(file, Some(r1.id)).unwrap().len(), 2);
    }

    #[test]
    fn turns_group_by_author_and_idle_gap() {
        let (store, file) = store_with_file();
        let min = 60_000;
        let base = store.record_revision(baseline(file, "0", 0)).unwrap();
        // Same author kind as the baseline, but the baseline stands alone.
        let e1 = store
            .record_revision(rev(file, "1", AuthorKind::External, min))
            .unwrap();
        let u1 = store
            .record_revision(rev(file, "2", AuthorKind::User, 2 * min))
            .unwrap();
        let u2 = store
            .record_revision(rev(file, "3", AuthorKind::User, 5 * min))
            .unwrap();
        // The gap is measured from the last change, not the start of the turn.
        let u3 = store
            .record_revision(rev(file, "4", AuthorKind::User, 14 * min))
            .unwrap();
        let u4 = store
            .record_revision(rev(file, "5", AuthorKind::User, 30 * min))
            .unwrap();

        assert_ne!(base.turn_id, e1.turn_id);
        assert_ne!(e1.turn_id, u1.turn_id);
        assert_eq!(u1.turn_id, u2.turn_id);
        assert_eq!(u2.turn_id, u3.turn_id);
        assert_ne!(
            u3.turn_id, u4.turn_id,
            "more than 10 idle minutes starts a new turn"
        );
    }

    #[test]
    fn turns_split_on_author_name() {
        let (store, file) = store_with_file();
        store
            .record_revision(rev(file, "0", AuthorKind::External, 0))
            .unwrap();
        let mut a = rev(file, "1", AuthorKind::Git, 1);
        a.author_name = Some("Sam");
        let mut b = rev(file, "2", AuthorKind::Git, 2);
        b.author_name = Some("Alex");
        let a = store.record_revision(a).unwrap();
        let b = store.record_revision(b).unwrap();
        assert_ne!(a.turn_id, b.turn_id);
    }

    #[test]
    fn deleted_files_free_their_path() {
        let (store, file) = store_with_file();
        assert!(
            store.insert_file("p", "a.md").is_err(),
            "live paths are unique"
        );
        store.set_file_deleted(file, Some(10)).unwrap();
        let again = store.insert_file("p", "a.md").unwrap();
        assert_ne!(again, file);
        assert_eq!(
            store.deleted_file_at("p", "a.md").unwrap().unwrap().id,
            file
        );
        assert_eq!(store.live_files("p").unwrap().len(), 1);
    }

    #[test]
    fn delete_project_removes_history_and_orphan_blobs() {
        let (store, file) = store_with_file();
        let r = store
            .record_revision(rev(file, "one", AuthorKind::External, 1))
            .unwrap();
        store
            .record_revision(rev(file, "two", AuthorKind::User, 2))
            .unwrap();
        store.set_read_mark(file, r.id, 3).unwrap();
        store.delete_project("p").unwrap();
        for table in [
            "projects",
            "files",
            "revisions",
            "turns",
            "read_marks",
            "blobs",
        ] {
            let n: i64 = store
                .conn
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
                .unwrap();
            assert_eq!(n, 0, "{table} should be empty");
        }
    }

    #[test]
    fn settings_roundtrip() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(store.setting("font").unwrap(), None);
        store.set_setting("font", "serif").unwrap();
        store.set_setting("font", "sans").unwrap();
        assert_eq!(store.setting("font").unwrap().as_deref(), Some("sans"));
        assert_eq!(store.settings().unwrap().len(), 1);
    }
}
