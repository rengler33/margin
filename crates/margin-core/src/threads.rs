//! Comment threads anchored to text.
//!
//! The engine stores each thread's *selector* — the quoted text with a little
//! context either side — and its messages. Finding where that text is now is
//! the editor's job: it has the live buffer, and positions that move with
//! every keystroke. It reports back where it found each thread so the next
//! search starts in the right place.

use rusqlite::{params, OptionalExtension};

use crate::error::{Error, Result};
use crate::model::{AuthorKind, CommentInfo, ThreadInfo, ThreadKind, ThreadStatus};
use crate::now_ms;
use crate::project::Project;
use crate::store::Store;

/// What the user selected when starting a thread.
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewThread {
    pub kind: ThreadKind,
    /// The selected text, exactly as it is in the file.
    pub quote: String,
    /// Up to ~32 characters before and after it, to tell repeats apart.
    pub prefix: String,
    pub suffix: String,
    /// Where it was found, in the editor's coordinates (UTF-16 offset into
    /// the text with line breaks normalised to `\n`).
    pub offset_hint: i64,
    /// The first message.
    pub body: String,
}

impl Store {
    fn thread(&self, id: i64) -> Result<ThreadInfo> {
        let mut thread = self
            .conn()
            .query_row(
                "SELECT id, file_id, kind, status, quote, prefix, suffix, offset_hint,
                        created_rev, created_at
                 FROM threads WHERE id = ?1",
                [id],
                thread_from,
            )
            .optional()?
            .ok_or_else(|| Error::Other(format!("unknown thread {id}")))?;
        thread.comments = self.comments(id)?;
        Ok(thread)
    }

    fn comments(&self, thread_id: i64) -> Result<Vec<CommentInfo>> {
        let mut stmt = self.conn().prepare(
            "SELECT id, author_kind, body, created_at FROM comments
             WHERE thread_id = ?1 ORDER BY id",
        )?;
        let rows = stmt.query_map([thread_id], |r| {
            Ok(CommentInfo {
                id: r.get(0)?,
                author_kind: AuthorKind::parse(&r.get::<_, String>(1)?),
                body: r.get(2)?,
                created_at: r.get(3)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    fn threads(&self, file_id: i64) -> Result<Vec<ThreadInfo>> {
        let ids: Vec<i64> = {
            let mut stmt = self
                .conn()
                .prepare("SELECT id FROM threads WHERE file_id = ?1 ORDER BY offset_hint, id")?;
            let rows = stmt.query_map([file_id], |r| r.get(0))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        ids.into_iter().map(|id| self.thread(id)).collect()
    }
}

fn thread_from(row: &rusqlite::Row<'_>) -> rusqlite::Result<ThreadInfo> {
    Ok(ThreadInfo {
        id: row.get(0)?,
        file_id: row.get(1)?,
        kind: ThreadKind::parse(&row.get::<_, String>(2)?),
        status: ThreadStatus::parse(&row.get::<_, String>(3)?),
        quote: row.get(4)?,
        prefix: row.get(5)?,
        suffix: row.get(6)?,
        offset_hint: row.get(7)?,
        created_rev: row.get(8)?,
        created_at: row.get(9)?,
        comments: Vec::new(),
    })
}

impl Project {
    /// The thread, checked to belong to a file of this project.
    fn owned_thread(&self, store: &Store, thread_id: i64) -> Result<ThreadInfo> {
        let thread = store.thread(thread_id)?;
        self.owned_file(store, thread.file_id)?;
        Ok(thread)
    }

    /// Every thread on a file, in document order, resolved ones included.
    pub fn threads(&self, file_id: i64) -> Result<Vec<ThreadInfo>> {
        let store = self.lock();
        self.owned_file(&store, file_id)?;
        store.threads(file_id)
    }

    pub fn create_thread(&self, file_id: i64, new: NewThread) -> Result<ThreadInfo> {
        if new.quote.is_empty() {
            return Err(Error::Other("Select some text to comment on".into()));
        }
        let body = new.body.trim();
        if body.is_empty() {
            return Err(Error::Other("Write a comment first".into()));
        }
        let store = self.lock();
        let row = self.owned_file(&store, file_id)?;
        store.transaction(|s| {
            let now = now_ms();
            s.conn().execute(
                "INSERT INTO threads (file_id, kind, status, quote, prefix, suffix, offset_hint,
                                      created_rev, created_at)
                 VALUES (?1, ?2, 'open', ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    file_id,
                    new.kind.as_str(),
                    new.quote,
                    new.prefix,
                    new.suffix,
                    new.offset_hint,
                    row.current_rev,
                    now
                ],
            )?;
            let id = s.conn().last_insert_rowid();
            s.conn().execute(
                "INSERT INTO comments (thread_id, author_kind, body, created_at)
                 VALUES (?1, 'user', ?2, ?3)",
                params![id, body, now],
            )?;
            s.thread(id)
        })
    }

    /// Add a message from the user to a thread. Replying reopens it.
    pub fn reply(&self, thread_id: i64, body: &str) -> Result<ThreadInfo> {
        let body = body.trim();
        if body.is_empty() {
            return Err(Error::Other("Write a reply first".into()));
        }
        let store = self.lock();
        self.owned_thread(&store, thread_id)?;
        store.transaction(|s| {
            s.conn().execute(
                "INSERT INTO comments (thread_id, author_kind, body, created_at)
                 VALUES (?1, 'user', ?2, ?3)",
                params![thread_id, body, now_ms()],
            )?;
            s.conn().execute(
                "UPDATE threads SET status = 'open' WHERE id = ?1",
                [thread_id],
            )?;
            s.thread(thread_id)
        })
    }

    pub fn set_thread_status(&self, thread_id: i64, status: ThreadStatus) -> Result<ThreadInfo> {
        let store = self.lock();
        self.owned_thread(&store, thread_id)?;
        store.conn().execute(
            "UPDATE threads SET status = ?2 WHERE id = ?1",
            params![thread_id, status.as_str()],
        )?;
        store.thread(thread_id)
    }

    pub fn delete_thread(&self, thread_id: i64) -> Result<()> {
        let store = self.lock();
        self.owned_thread(&store, thread_id)?;
        store
            .conn()
            .execute("DELETE FROM threads WHERE id = ?1", [thread_id])?;
        Ok(())
    }

    /// Record where the editor last found each thread's text, so the next
    /// search starts nearby. Unknown ids and other files' threads are ignored.
    pub fn remember_anchors(&self, file_id: i64, found: &[(i64, i64)]) -> Result<()> {
        let store = self.lock();
        self.owned_file(&store, file_id)?;
        store.transaction(|s| {
            for (thread_id, offset) in found {
                s.conn().execute(
                    "UPDATE threads SET offset_hint = ?3 WHERE id = ?1 AND file_id = ?2",
                    params![thread_id, file_id, offset],
                )?;
            }
            Ok(())
        })
    }
}
