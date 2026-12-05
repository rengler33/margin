//! Comment threads anchored to text.
//!
//! The engine stores each thread's *selector* — the quoted text with a little
//! context either side — and its messages. Finding where that text is now is
//! the editor's job: it has the live buffer, and positions that move with
//! every keystroke. It reports back where it found each thread so the next
//! search starts in the right place.
//!
//! An agent has no editor, so for the `margin` command the engine does a
//! plainer search of its own ([`locate`]): exact matches only, in the file as
//! it is on disk.

use rusqlite::{params, OptionalExtension};

use crate::diff;
use crate::error::{Error, Result};
use crate::fsutil;
use crate::model::{AuthorKind, CommentChanges, CommentInfo, ThreadInfo, ThreadKind, ThreadStatus};
use crate::now_ms;
use crate::project::Project;
use crate::store::Store;

/// Characters of context kept either side of a quote. The editor uses the
/// same number (`src/lib/threads/anchor.ts`).
const CONTEXT: usize = 32;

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

/// Who is writing a comment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommentAuthor<'a> {
    User,
    /// An agent, inside a run Margin started.
    Ai {
        name: &'a str,
        run_id: i64,
    },
    /// The `margin` command outside a run: anything could have run it.
    Agent,
}

impl CommentAuthor<'_> {
    fn kind(&self) -> AuthorKind {
        match self {
            CommentAuthor::User => AuthorKind::User,
            CommentAuthor::Ai { .. } => AuthorKind::Ai,
            CommentAuthor::Agent => AuthorKind::Agent,
        }
    }

    fn name(&self) -> Option<&str> {
        match self {
            CommentAuthor::Ai { name, .. } => Some(name),
            _ => None,
        }
    }

    fn run_id(&self) -> Option<i64> {
        match self {
            CommentAuthor::Ai { run_id, .. } => Some(*run_id),
            _ => None,
        }
    }
}

/// Where a thread's quote is in the file on disk. Lines are one-based.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuotePlace {
    pub line_from: usize,
    pub line_to: usize,
    /// The heading it sits under.
    pub section: Option<String>,
}

impl Store {
    pub(crate) fn thread(&self, id: i64) -> Result<ThreadInfo> {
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
        thread.comments = self.comments(id, thread.file_id)?;
        Ok(thread)
    }

    fn comments(&self, thread_id: i64, file_id: i64) -> Result<Vec<CommentInfo>> {
        let mut stmt = self.conn().prepare(
            "SELECT id, author_kind, author_name, body, created_at, run_id FROM comments
             WHERE thread_id = ?1 ORDER BY id",
        )?;
        let rows = stmt.query_map([thread_id], |r| {
            Ok((
                CommentInfo {
                    id: r.get(0)?,
                    author_kind: AuthorKind::parse(&r.get::<_, String>(1)?),
                    author_name: r.get(2)?,
                    body: r.get(3)?,
                    created_at: r.get(4)?,
                    changes: None,
                },
                r.get::<_, Option<i64>>(5)?,
            ))
        })?;
        let rows: Vec<(CommentInfo, Option<i64>)> = rows.collect::<rusqlite::Result<_>>()?;

        // What a run changed is shown once, on the last thing it said here.
        let runs: Vec<Option<i64>> = rows.iter().map(|(_, run)| *run).collect();
        let mut comments = Vec::with_capacity(rows.len());
        for (i, (mut comment, run)) in rows.into_iter().enumerate() {
            if let Some(run) = run {
                if !runs[i + 1..].contains(&Some(run)) {
                    comment.changes = self.run_changes(run, file_id)?;
                }
            }
            comments.push(comment);
        }
        Ok(comments)
    }

    /// What a run changed in a file: from just before the first revision
    /// its edit reports were matched to, to the last.
    fn run_changes(&self, run_id: i64, file_id: i64) -> Result<Option<CommentChanges>> {
        let (first, last): (Option<i64>, Option<i64>) = self.conn().query_row(
            "SELECT MIN(revision_id), MAX(revision_id) FROM agent_edits
             WHERE run_id = ?1 AND file_id = ?2 AND revision_id IS NOT NULL",
            params![run_id, file_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let (Some(first), Some(last)) = (first, last) else {
            return Ok(None);
        };
        let from_rev = self.revision(first)?.parent_id;
        let before = match from_rev {
            Some(parent) => self.blob_text(&self.revision(parent)?.blob_hash)?,
            None => String::new(),
        };
        let after = self.blob_text(&self.revision(last)?.blob_hash)?;
        let count = diff::stats(&before, &after).changes;
        Ok((count > 0).then_some(CommentChanges {
            count,
            from_rev,
            to_rev: last,
        }))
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

    fn insert_thread(
        &self,
        file_id: i64,
        created_rev: Option<i64>,
        new: &NewThread,
        author: CommentAuthor<'_>,
    ) -> Result<ThreadInfo> {
        self.transaction(|s| {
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
                    created_rev,
                    now
                ],
            )?;
            let id = s.conn().last_insert_rowid();
            s.insert_comment(id, author, new.body.trim(), now)?;
            s.thread(id)
        })
    }

    fn insert_comment(
        &self,
        thread_id: i64,
        author: CommentAuthor<'_>,
        body: &str,
        at: i64,
    ) -> Result<()> {
        self.conn().execute(
            "INSERT INTO comments (thread_id, author_kind, author_name, body, created_at, run_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                thread_id,
                author.kind().as_str(),
                author.name(),
                body,
                at,
                author.run_id()
            ],
        )?;
        Ok(())
    }

    /// Whether a run has said anything in a thread.
    pub(crate) fn run_commented(&self, run_id: i64, thread_id: i64) -> Result<bool> {
        Ok(self.conn().query_row(
            "SELECT EXISTS(SELECT 1 FROM comments WHERE run_id = ?1 AND thread_id = ?2)",
            params![run_id, thread_id],
            |r| r.get(0),
        )?)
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
    pub(crate) fn owned_thread(&self, store: &Store, thread_id: i64) -> Result<ThreadInfo> {
        let thread = store.thread(thread_id)?;
        self.owned_file(store, thread.file_id)?;
        Ok(thread)
    }

    /// One thread of this project, with its messages.
    pub fn thread(&self, thread_id: i64) -> Result<ThreadInfo> {
        let store = self.lock();
        self.owned_thread(&store, thread_id)
    }

    /// Every thread on a file, in document order, resolved ones included.
    pub fn threads(&self, file_id: i64) -> Result<Vec<ThreadInfo>> {
        let store = self.lock();
        self.owned_file(&store, file_id)?;
        store.threads(file_id)
    }

    pub fn create_thread(&self, file_id: i64, new: NewThread) -> Result<ThreadInfo> {
        self.create_thread_as(file_id, new, CommentAuthor::User)
    }

    pub fn create_thread_as(
        &self,
        file_id: i64,
        new: NewThread,
        author: CommentAuthor<'_>,
    ) -> Result<ThreadInfo> {
        if new.quote.is_empty() {
            return Err(Error::Other("Select some text to comment on".into()));
        }
        if new.body.trim().is_empty() {
            return Err(Error::Other("Write a comment first".into()));
        }
        let store = self.lock();
        let row = self.owned_file(&store, file_id)?;
        store.insert_thread(file_id, row.current_rev, &new, author)
    }

    /// Start a thread on whole lines of a file (one-based, inclusive), as
    /// the `margin` command does: it has line numbers, not a selection.
    pub fn create_thread_on_lines(
        &self,
        file_id: i64,
        lines: (usize, usize),
        kind: ThreadKind,
        body: &str,
        author: CommentAuthor<'_>,
    ) -> Result<ThreadInfo> {
        let doc = self.read_file(file_id)?;
        let text = editor_text(&doc.content);
        let (from, to) = line_span(&text, lines).ok_or_else(|| {
            Error::Other(format!(
                "{} has no lines {}-{}",
                doc.rel_path, lines.0, lines.1
            ))
        })?;
        if text[from..to].trim().is_empty() {
            return Err(Error::Other("Those lines are empty".into()));
        }
        let before: Vec<char> = text[..from].chars().rev().take(CONTEXT).collect();
        self.create_thread_as(
            file_id,
            NewThread {
                kind,
                quote: text[from..to].to_string(),
                prefix: before.into_iter().rev().collect(),
                suffix: text[to..].chars().take(CONTEXT).collect(),
                offset_hint: text[..from].encode_utf16().count() as i64,
                body: body.to_string(),
            },
            author,
        )
    }

    /// Add a message from the user to a thread. Replying reopens it.
    pub fn reply(&self, thread_id: i64, body: &str) -> Result<ThreadInfo> {
        self.reply_as(thread_id, body, CommentAuthor::User)
    }

    pub fn reply_as(
        &self,
        thread_id: i64,
        body: &str,
        author: CommentAuthor<'_>,
    ) -> Result<ThreadInfo> {
        let body = body.trim();
        if body.is_empty() {
            return Err(Error::Other("Write a reply first".into()));
        }
        let store = self.lock();
        self.owned_thread(&store, thread_id)?;
        store.transaction(|s| {
            s.insert_comment(thread_id, author, body, now_ms())?;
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

    /// The tracked file at an absolute path, if there is one.
    pub fn file_id_at(&self, abs: &std::path::Path) -> Result<Option<i64>> {
        let Some(rel) = self.rel_path(abs) else {
            return Ok(None);
        };
        Ok(self.lock().live_file_at(self.id(), &rel)?.map(|row| row.id))
    }

    /// What an agent may see: every question and change request in the
    /// project (or on one file), by file and then document order. Notes
    /// are the user's own and are never included.
    pub fn threads_for_agents(&self, file_id: Option<i64>) -> Result<Vec<(String, ThreadInfo)>> {
        let store = self.lock();
        let mut out = Vec::new();
        for file in store.live_files(self.id())? {
            if file_id.is_some_and(|id| id != file.id) {
                continue;
            }
            for thread in store.threads(file.id)? {
                if thread.kind != ThreadKind::Note {
                    out.push((file.rel_path.clone(), thread));
                }
            }
        }
        Ok(out)
    }

    /// Where a thread's quote is in its file on disk, if it is still there
    /// word for word.
    pub fn thread_place(&self, thread: &ThreadInfo) -> Result<Option<QuotePlace>> {
        let rel = {
            let store = self.lock();
            self.owned_file(&store, thread.file_id)?.rel_path
        };
        Ok(fsutil::read_utf8(&self.abs_path(&rel))
            .ok()
            .and_then(|content| locate(&content, thread)))
    }

    /// A thread written out for an agent: what `margin thread show` prints,
    /// and what a run's message carries.
    pub fn describe_thread(&self, thread: &ThreadInfo) -> Result<String> {
        let rel = {
            let store = self.lock();
            self.owned_file(&store, thread.file_id)?.rel_path
        };
        let place = self.thread_place(thread)?;
        Ok(describe(thread, &rel, place.as_ref()))
    }
}

/// How a comment's author is named to an agent.
pub fn author_label(kind: AuthorKind, name: Option<&str>) -> &str {
    match kind {
        AuthorKind::User => "User",
        AuthorKind::Ai => name.unwrap_or("AI"),
        _ => "Agent",
    }
}

pub fn kind_label(kind: ThreadKind) -> &'static str {
    match kind {
        ThreadKind::Question => "Question",
        ThreadKind::ChangeRequest => "Change request",
        ThreadKind::Note => "Note",
    }
}

/// "docs/spec.md, lines 14-15, under "Goals"".
pub fn where_label(rel_path: &str, place: Option<&QuotePlace>) -> String {
    let Some(place) = place else {
        return format!("{rel_path} (the quoted text is no longer in the file)");
    };
    let lines = if place.line_from == place.line_to {
        format!("line {}", place.line_from)
    } else {
        format!("lines {}-{}", place.line_from, place.line_to)
    };
    match &place.section {
        Some(section) => format!("{rel_path}, {lines}, under \"{section}\""),
        None => format!("{rel_path}, {lines}"),
    }
}

fn describe(thread: &ThreadInfo, rel_path: &str, place: Option<&QuotePlace>) -> String {
    let mut out = format!(
        "Thread {} · {} · {}\n{}\n",
        thread.id,
        kind_label(thread.kind),
        thread.status.as_str(),
        where_label(rel_path, place),
    );
    for line in thread.quote.split('\n') {
        out.push_str(format!("> {line}").trim_end());
        out.push('\n');
    }
    for comment in &thread.comments {
        out.push_str(&format!(
            "\n{}:\n{}\n",
            author_label(comment.author_kind, comment.author_name.as_deref()),
            comment.body
        ));
    }
    out
}

/// The text as the editor holds it: every line break is `\n`.
fn editor_text(content: &str) -> String {
    content.replace("\r\n", "\n").replace('\r', "\n")
}

/// Byte range of lines `first..=last` (one-based), without the last line's
/// terminator.
fn line_span(text: &str, (first, last): (usize, usize)) -> Option<(usize, usize)> {
    if first == 0 || last < first {
        return None;
    }
    let mut starts = vec![0];
    starts.extend(text.match_indices('\n').map(|(i, _)| i + 1));
    // A trailing line break doesn't begin another line.
    if text.ends_with('\n') || text.is_empty() {
        starts.pop();
    }
    if last > starts.len() {
        return None;
    }
    let from = starts[first - 1];
    let end = text.strip_suffix('\n').map_or(text.len(), str::len);
    let to = starts.get(last).map_or(end, |next| next - 1);
    Some((from, to.max(from)))
}

/// Find a thread's quote in `content`, exact matches only: where the editor
/// last saw it if it is still there, otherwise the occurrence whose
/// surroundings agree best, then the one nearest the old position.
pub fn locate(content: &str, thread: &ThreadInfo) -> Option<QuotePlace> {
    let text = editor_text(content);
    let quote = thread.quote.as_str();
    if quote.is_empty() {
        return None;
    }
    // The hint counts UTF-16 units, as the editor does.
    let mut units = 0i64;
    let mut hint = text.len();
    for (at, ch) in text.char_indices() {
        if units >= thread.offset_hint {
            hint = at;
            break;
        }
        units += ch.len_utf16() as i64;
    }

    let at = if text[hint..].starts_with(quote) {
        hint
    } else {
        let agreeing = |at: usize| {
            let before = text[..at]
                .chars()
                .rev()
                .zip(thread.prefix.chars().rev())
                .take_while(|(a, b)| a == b)
                .count();
            let after = text[at + quote.len()..]
                .chars()
                .zip(thread.suffix.chars())
                .take_while(|(a, b)| a == b)
                .count();
            before + after
        };
        text.match_indices(quote)
            .map(|(at, _)| (agreeing(at), std::cmp::Reverse(at.abs_diff(hint)), at))
            .max()?
            .2
    };

    let line_of = |byte: usize| text[..byte].matches('\n').count() + 1;
    let line_from = line_of(at);
    let end = at + quote.trim_end_matches('\n').len();
    let lines = diff::lines(&text);
    Some(QuotePlace {
        line_from,
        line_to: line_of(end).max(line_from),
        section: diff::sections(&lines).get(line_from - 1).cloned().flatten(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn thread(quote: &str, prefix: &str, suffix: &str, hint: i64) -> ThreadInfo {
        ThreadInfo {
            id: 1,
            file_id: 1,
            kind: ThreadKind::Question,
            status: ThreadStatus::Open,
            quote: quote.into(),
            prefix: prefix.into(),
            suffix: suffix.into(),
            offset_hint: hint,
            created_rev: None,
            created_at: 0,
            comments: Vec::new(),
        }
    }

    #[test]
    fn locate_finds_the_quote_where_it_was() {
        let text = "# Spec\n\n## Goals\n\nTokens expire after 15 minutes.\n";
        let at = text.find("15 minutes").unwrap() as i64;
        let place = locate(text, &thread("15 minutes", "after ", ".", at)).unwrap();
        assert_eq!((place.line_from, place.line_to), (5, 5));
        assert_eq!(place.section.as_deref(), Some("Goals"));
    }

    #[test]
    fn locate_prefers_matching_surroundings_then_the_nearest() {
        let text = "one token\n\ntwo token\n\nthree token\n";
        // The hint is stale; the context says which "token" was meant.
        let place = locate(text, &thread("token", "two ", "\n", 0)).unwrap();
        assert_eq!(place.line_from, 3);
        // No context to go on: the occurrence nearest the hint.
        let place = locate(text, &thread("token", "", "", 30)).unwrap();
        assert_eq!(place.line_from, 5);
        assert_eq!(locate(text, &thread("gone", "", "", 0)), None);
    }

    #[test]
    fn locate_counts_as_the_editor_does() {
        // CRLF is one line break to the editor, and an emoji two units.
        let text = "🙂 first\r\nsecond line\r\nthird\r\n";
        let place = locate(text, &thread("second line\nthird", "", "", 9)).unwrap();
        assert_eq!((place.line_from, place.line_to), (2, 3));
    }

    #[test]
    fn line_spans() {
        let text = "a\nbb\nccc\n";
        assert_eq!(line_span(text, (1, 1)), Some((0, 1)));
        assert_eq!(line_span(text, (2, 3)), Some((2, 8)));
        assert_eq!(line_span(text, (3, 4)), None);
        assert_eq!(line_span(text, (0, 1)), None);
        assert_eq!(line_span("no newline", (1, 1)), Some((0, 10)));
    }

    #[test]
    fn a_thread_is_written_out_for_an_agent() {
        let mut t = thread("15 minutes", "", "", 0);
        t.kind = ThreadKind::ChangeRequest;
        t.comments = vec![
            CommentInfo {
                id: 1,
                author_kind: AuthorKind::User,
                author_name: None,
                body: "Make it configurable.".into(),
                created_at: 0,
                changes: None,
            },
            CommentInfo {
                id: 2,
                author_kind: AuthorKind::Ai,
                author_name: Some("Claude".into()),
                body: "Done.".into(),
                created_at: 0,
                changes: None,
            },
        ];
        let place = QuotePlace {
            line_from: 5,
            line_to: 5,
            section: Some("Goals".into()),
        };
        assert_eq!(
            describe(&t, "docs/spec.md", Some(&place)),
            "Thread 1 · Change request · open\n\
             docs/spec.md, line 5, under \"Goals\"\n\
             > 15 minutes\n\
             \n\
             User:\nMake it configurable.\n\
             \n\
             Claude:\nDone.\n"
        );
        assert!(describe(&t, "docs/spec.md", None).contains("no longer in the file"));
    }
}
