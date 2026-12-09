//! Types shared with the frontend. Everything serialises as camelCase JSON.

use serde::{Deserialize, Serialize};

/// Who made a change or wrote a comment. Mirrors `author_kind` in the
/// spec's data model.
///
/// `Ai` is never a guess: a revision gets it only when the agent's hook
/// reported the edit, and a comment only when it was written inside a run
/// Margin started. Both carry the agent's name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AuthorKind {
    User,
    Ai,
    Git,
    External,
    /// Comments only: written with the `margin` command outside a run, so
    /// by some agent or script Margin can't name.
    Agent,
}

impl AuthorKind {
    pub fn as_str(self) -> &'static str {
        match self {
            AuthorKind::User => "user",
            AuthorKind::Ai => "ai",
            AuthorKind::Git => "git",
            AuthorKind::External => "external",
            AuthorKind::Agent => "agent",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s {
            "user" => AuthorKind::User,
            "ai" => AuthorKind::Ai,
            "git" => AuthorKind::Git,
            "agent" => AuthorKind::Agent,
            _ => AuthorKind::External,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProjectKind {
    Folder,
    /// "Open a Single File…": the project is one markdown file.
    File,
}

impl ProjectKind {
    pub fn as_str(self) -> &'static str {
        match self {
            ProjectKind::Folder => "folder",
            ProjectKind::File => "file",
        }
    }

    pub fn parse(s: &str) -> Self {
        if s == "file" {
            ProjectKind::File
        } else {
            ProjectKind::Folder
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum GitStatus {
    /// Tracked, and differs from the committed version.
    Modified,
    /// Not in the last commit at all.
    Untracked,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitInfo {
    /// Short branch name, or `None` when HEAD is detached.
    pub branch: Option<String>,
    /// Abbreviated HEAD commit, or `None` before the first commit.
    pub head: Option<String>,
    /// Markdown files in this project that differ from the last commit.
    pub uncommitted: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub id: i64,
    /// Path relative to the project root, always with `/` separators.
    pub rel_path: String,
    /// Changed since the read marker.
    pub unread: bool,
    pub open_threads: i64,
    pub git_status: Option<GitStatus>,
    pub last_author_kind: AuthorKind,
    pub last_author_name: Option<String>,
    pub last_changed_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectState {
    pub id: String,
    pub name: String,
    pub path: String,
    /// `path` with the home directory abbreviated to `~`.
    pub display_path: String,
    pub kind: ProjectKind,
    pub files: Vec<FileEntry>,
    /// Every folder in the project, as paths from its root with `/`
    /// separators, sorted: those with no markdown in them too. Folders that
    /// `.gitignore` hides are left out, as their files are.
    pub folders: Vec<String>,
    /// Every file that isn't markdown, likewise. They have no history and
    /// no id: the sidebar can list them, and the system opens them.
    pub other_files: Vec<String>,
    pub git: Option<GitInfo>,
    /// Revisions stored locally for this project.
    pub revision_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentProject {
    pub id: String,
    pub name: String,
    pub path: String,
    pub display_path: String,
    pub kind: ProjectKind,
    pub markdown_files: i64,
    pub unread: i64,
    pub last_opened_at: i64,
    /// The folder is no longer at `path` — offer Relink.
    pub missing: bool,
}

/// A file you edited, in any project, or opened on its own: the Welcome
/// window's Recent files.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentFile {
    pub name: String,
    /// Absolute.
    pub path: String,
    /// The folder it is in, with `~` for home.
    pub display_folder: String,
    /// The project to open to show it, and where the file is in it.
    pub project_id: String,
    pub project_path: String,
    pub project_kind: ProjectKind,
    pub rel_path: String,
    /// Your last edit of it, or when it was last opened on its own.
    pub at: i64,
    pub unread: bool,
    /// Opened on its own and no longer where it was: offer Relink. (A file
    /// gone from a folder project isn't listed.)
    pub missing: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RevisionInfo {
    pub id: i64,
    pub file_id: i64,
    pub parent_id: Option<i64>,
    pub turn_id: i64,
    pub blob_hash: String,
    pub author_kind: AuthorKind,
    pub author_name: Option<String>,
    pub created_at: i64,
    /// For `git` revisions: the commit that last changed the file.
    pub git_commit: Option<String>,
    /// For `git` revisions: a commit in the range carries a
    /// `Co-Authored-By: Claude` trailer.
    pub ai_assisted: bool,
    /// The content was already there when the project was first opened. Its
    /// author is unknown by definition, so the UI shows "First seen" rather
    /// than a name.
    pub baseline: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorSummary {
    pub kind: AuthorKind,
    pub name: Option<String>,
    pub turns: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnreadInfo {
    /// The revision the read marker points at; `None` for a file that has
    /// never been read (it appeared after the project was first opened).
    pub since_rev: Option<i64>,
    pub since_at: Option<i64>,
    /// Number of separate changed regions between the read marker and now.
    pub changes: usize,
    pub words_added: usize,
    pub words_removed: usize,
    /// Who changed the file since the marker, most recent first.
    pub authors: Vec<AuthorSummary>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDoc {
    pub file_id: i64,
    pub rel_path: String,
    pub content: String,
    /// blake3 of `content`; pass it back as `base_hash` when saving.
    pub hash: String,
    pub revision: RevisionInfo,
    pub unread: Option<UnreadInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum SaveOutcome {
    /// Written (or already identical on disk).
    #[serde(rename_all = "camelCase")]
    Saved {
        hash: String,
        revision: RevisionInfo,
    },
    /// The file changed on disk since `base_hash`. Nothing was written; the
    /// caller should merge `disk` into its buffer and save again.
    #[serde(rename_all = "camelCase")]
    Conflict { disk: FileDoc },
}

/// A change picked up from disk by [`crate::Project::reconcile`].
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub file_id: i64,
    pub rel_path: String,
    pub kind: FileChangeKind,
    /// The new revision, when content changed.
    pub revision: Option<RevisionInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum FileChangeKind {
    Created,
    Modified,
    Deleted,
    #[serde(rename_all = "camelCase")]
    Renamed {
        from: String,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffStats {
    pub changes: usize,
    pub words_added: usize,
    pub words_removed: usize,
}

/// One end of a comparison.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Point {
    /// What the reader last saw (the read marker, plus any kept changes).
    LastRead,
    /// The file as it is on disk.
    Now,
    Revision {
        id: i64,
    },
    /// The file as committed at a git commit.
    Commit {
        id: String,
    },
    /// The file as it stood just before a git commit: at the commit's first
    /// parent, and empty if the commit is the one that added it. Against
    /// `Commit` with the same id, this is what that commit changed.
    BeforeCommit {
        id: String,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitInfo {
    pub id: String,
    pub author: String,
    pub at: i64,
    pub summary: String,
    pub ai_assisted: bool,
}

/// A [`Point`] resolved against the store.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PointInfo {
    pub point: Point,
    /// When this version came to be; `None` for a file never read.
    pub at: Option<i64>,
    /// The revision this point sits at, where it is one.
    pub revision: Option<RevisionInfo>,
    pub commit: Option<CommitInfo>,
}

/// Who made one change in a diff.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HunkAuthor {
    pub kind: AuthorKind,
    pub name: Option<String>,
    pub revision_id: i64,
    pub turn_id: i64,
    pub at: i64,
}

/// One change: a run of adjacent lines that differ. Line ranges are
/// half-open and zero-based; line `n` is the editor's line `n + 1`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hunk {
    pub old_start: usize,
    pub old_lines: usize,
    pub new_start: usize,
    pub new_lines: usize,
    pub words_added: usize,
    pub words_removed: usize,
    /// `None` when the comparison doesn't run along the file's own history
    /// (a commit on either side, or newer → older).
    pub author: Option<HunkAuthor>,
    /// The heading the change sits under.
    pub section: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    pub file_id: i64,
    pub rel_path: String,
    pub from: PointInfo,
    pub to: PointInfo,
    pub old: String,
    pub new: String,
    pub hunks: Vec<Hunk>,
    pub stats: DiffStats,
    /// Individual changes can be kept (last read → now only).
    pub can_keep: bool,
    /// Individual changes can be reverted (anything → now).
    pub can_revert: bool,
}

/// A run of consecutive revisions by one author.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnInfo {
    pub id: i64,
    pub file_id: i64,
    pub rel_path: String,
    pub author_kind: AuthorKind,
    pub author_name: Option<String>,
    pub started_at: i64,
    pub ended_at: i64,
    /// The revision before the turn began; `None` for a file's first turn.
    pub parent_rev: Option<i64>,
    pub last_rev: i64,
    pub revisions: usize,
    pub baseline: bool,
    pub git_commit: Option<String>,
    pub ai_assisted: bool,
    pub changes: usize,
    pub words_added: usize,
    pub words_removed: usize,
    /// Headings the turn's changes sit under, in document order.
    pub sections: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TimelineEntry {
    Turn(TurnInfo),
    Commit(CommitInfo),
}

/// A file's history, newest first.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Timeline {
    pub entries: Vec<TimelineEntry>,
    /// Where the read marker sits; `None` if the file has never been read.
    pub read_rev: Option<i64>,
    pub current_rev: i64,
    pub revision_count: usize,
    /// The commit listed just before the file as Margin first saw it, when
    /// the file was exactly as committed there. They are one version, so the
    /// History tab lists the commit and not "First seen".
    pub baseline_commit: Option<String>,
}

// ── Threads ─────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ThreadKind {
    Question,
    ChangeRequest,
    /// Private to the user; never included in anything sent to an AI.
    Note,
}

impl ThreadKind {
    pub fn as_str(self) -> &'static str {
        match self {
            ThreadKind::Question => "question",
            ThreadKind::ChangeRequest => "change_request",
            ThreadKind::Note => "note",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s {
            "change_request" => ThreadKind::ChangeRequest,
            "note" => ThreadKind::Note,
            _ => ThreadKind::Question,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ThreadStatus {
    Open,
    Resolved,
}

impl ThreadStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            ThreadStatus::Open => "open",
            ThreadStatus::Resolved => "resolved",
        }
    }

    pub fn parse(s: &str) -> Self {
        if s == "resolved" {
            ThreadStatus::Resolved
        } else {
            ThreadStatus::Open
        }
    }
}

/// What an agent's run changed in the thread's file, for the chip on its
/// reply. The comparison runs from just before its first edit to its last.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentChanges {
    /// Separate changed regions between the two revisions.
    pub count: usize,
    /// The revision before the run's first edit; `None` if the file began
    /// with it.
    pub from_rev: Option<i64>,
    pub to_rev: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentInfo {
    pub id: i64,
    pub author_kind: AuthorKind,
    /// The agent's name, for `ai` comments.
    pub author_name: Option<String>,
    pub body: String,
    pub created_at: i64,
    /// Set on the last comment a run left in the thread, when that run
    /// also changed the file.
    pub changes: Option<CommentChanges>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadInfo {
    pub id: i64,
    pub file_id: i64,
    pub kind: ThreadKind,
    pub status: ThreadStatus,
    /// The text the thread is about, as it was when the thread was made.
    pub quote: String,
    pub prefix: String,
    pub suffix: String,
    /// Where the editor last found the quote (its coordinates).
    pub offset_hint: i64,
    /// The revision the thread was created against.
    pub created_rev: Option<i64>,
    pub created_at: i64,
    pub comments: Vec<CommentInfo>,
}

// ── Agents ──────────────────────────────────────────────────────────────────

/// An agent Margin knows how to drive, as the interface sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInfo {
    /// Stable id: `claude-code`.
    pub id: String,
    /// The name on bylines and buttons: "Claude".
    pub name: String,
    pub installed: bool,
    /// How to get it, for when it isn't installed.
    pub install_hint: String,
    /// It can start from a copy of one of its own sessions.
    pub can_fork: bool,
}

/// Margin's own session with one agent in one project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    /// `false` until the first run has started one (and after New Session).
    pub started: bool,
    /// Runs sent into this session so far.
    pub conversations: usize,
    pub updated_at: Option<i64>,
    /// The next run will start from a copy of one of the agent's own
    /// sessions.
    pub starts_from_copy: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunStatus {
    Queued,
    Running,
    Done,
    Failed,
    Stopped,
}

impl RunStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            RunStatus::Queued => "queued",
            RunStatus::Running => "running",
            RunStatus::Done => "done",
            RunStatus::Failed => "failed",
            RunStatus::Stopped => "stopped",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s {
            "queued" => RunStatus::Queued,
            "running" => RunStatus::Running,
            "done" => RunStatus::Done,
            "stopped" => RunStatus::Stopped,
            _ => RunStatus::Failed,
        }
    }

    /// Still waiting or working.
    pub fn is_active(self) -> bool {
        matches!(self, RunStatus::Queued | RunStatus::Running)
    }
}

/// One Send: some threads handed to an agent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunInfo {
    pub id: i64,
    pub agent: String,
    pub thread_ids: Vec<i64>,
    pub status: RunStatus,
    /// What the agent is doing right now ("Reading auth-redesign.md").
    pub progress: Option<String>,
    /// Why it failed, in one line.
    pub error: Option<String>,
    pub queued_at: i64,
    pub started_at: Option<i64>,
    pub ended_at: Option<i64>,
}

/// Everything the Threads tab shows about agents for the open project.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentState {
    /// The agent this project uses.
    pub agent: AgentInfo,
    /// Every agent Margin can drive, installed or not.
    pub agents: Vec<AgentInfo>,
    /// The agent new projects start with.
    pub default_agent: String,
    pub session: SessionInfo,
    /// Runs that are waiting or working, and the latest finished run of
    /// each thread, oldest first.
    pub runs: Vec<RunInfo>,
}

/// Which of the agent's own sessions "Start from an existing session" is
/// asking for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionScope {
    /// The ones in the project's folder and the folders under it.
    Project,
    /// The ones in every other folder.
    Elsewhere,
}

/// One of the agent's own sessions, offered by "Start from an existing
/// session".
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalSession {
    pub id: String,
    /// Its first prompt.
    pub title: String,
    pub last_used_at: i64,
    pub messages: usize,
    /// The folder it was used in, as shown (`~/code/other`), when that isn't
    /// the project's own: a folder under it, or one somewhere else.
    pub folder: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, to_value};

    fn revision() -> RevisionInfo {
        RevisionInfo {
            id: 7,
            file_id: 3,
            parent_id: Some(6),
            turn_id: 2,
            blob_hash: "abc".into(),
            author_kind: AuthorKind::Git,
            author_name: Some("Sam".into()),
            created_at: 1,
            git_commit: Some("def".into()),
            ai_assisted: true,
            baseline: false,
        }
    }

    // The frontend's types in src/lib/types.ts are written by hand against
    // these shapes; this pins them so a rename here can't silently break it.
    #[test]
    fn wire_format_matches_the_frontend() {
        let revision_json = json!({
            "id": 7, "fileId": 3, "parentId": 6, "turnId": 2, "blobHash": "abc",
            "authorKind": "git", "authorName": "Sam", "createdAt": 1,
            "gitCommit": "def", "aiAssisted": true, "baseline": false,
        });
        assert_eq!(to_value(revision()).unwrap(), revision_json);

        assert_eq!(
            to_value(SaveOutcome::Saved {
                hash: "h".into(),
                revision: revision()
            })
            .unwrap(),
            json!({ "status": "saved", "hash": "h", "revision": revision_json }),
        );

        let doc = FileDoc {
            file_id: 3,
            rel_path: "a/b.md".into(),
            content: "x".into(),
            hash: "h".into(),
            revision: revision(),
            unread: Some(UnreadInfo {
                since_rev: None,
                since_at: None,
                changes: 1,
                words_added: 2,
                words_removed: 0,
                authors: vec![AuthorSummary {
                    kind: AuthorKind::External,
                    name: None,
                    turns: 1,
                }],
            }),
        };
        let doc_json = json!({
            "fileId": 3, "relPath": "a/b.md", "content": "x", "hash": "h",
            "revision": revision_json,
            "unread": {
                "sinceRev": null, "sinceAt": null, "changes": 1,
                "wordsAdded": 2, "wordsRemoved": 0,
                "authors": [{ "kind": "external", "name": null, "turns": 1 }],
            },
        });
        assert_eq!(to_value(&doc).unwrap(), doc_json);
        assert_eq!(
            to_value(SaveOutcome::Conflict { disk: doc }).unwrap(),
            json!({ "status": "conflict", "disk": doc_json }),
        );

        let change = |kind| FileChange {
            file_id: 3,
            rel_path: "b.md".into(),
            kind,
            revision: None,
        };
        assert_eq!(
            to_value(change(FileChangeKind::Renamed {
                from: "a.md".into()
            }))
            .unwrap(),
            json!({
                "fileId": 3, "relPath": "b.md", "revision": null,
                "kind": { "type": "renamed", "from": "a.md" },
            }),
        );
        assert_eq!(
            to_value(change(FileChangeKind::Modified)).unwrap()["kind"],
            json!({ "type": "modified" }),
        );

        let state = ProjectState {
            id: "p".into(),
            name: "example".into(),
            path: "/x/example".into(),
            display_path: "~/example".into(),
            kind: ProjectKind::Folder,
            files: vec![FileEntry {
                id: 3,
                rel_path: "b.md".into(),
                unread: true,
                open_threads: 0,
                git_status: Some(GitStatus::Untracked),
                last_author_kind: AuthorKind::User,
                last_author_name: None,
                last_changed_at: 5,
            }],
            folders: vec!["docs".into(), "docs/old".into()],
            other_files: vec!["docs/plan.xlsx".into()],
            git: Some(GitInfo {
                branch: Some("main".into()),
                head: None,
                uncommitted: 1,
            }),
            revision_count: 9,
        };
        assert_eq!(
            to_value(state).unwrap(),
            json!({
                "id": "p", "name": "example", "path": "/x/example", "displayPath": "~/example",
                "kind": "folder", "revisionCount": 9,
                "git": { "branch": "main", "head": null, "uncommitted": 1 },
                "files": [{
                    "id": 3, "relPath": "b.md", "unread": true, "openThreads": 0,
                    "gitStatus": "untracked", "lastAuthorKind": "user",
                    "lastAuthorName": null, "lastChangedAt": 5,
                }],
                "folders": ["docs", "docs/old"],
                "otherFiles": ["docs/plan.xlsx"],
            }),
        );
    }

    #[test]
    fn review_wire_format_matches_the_frontend() {
        assert_eq!(
            to_value(Point::LastRead).unwrap(),
            json!({ "type": "lastRead" })
        );
        assert_eq!(to_value(Point::Now).unwrap(), json!({ "type": "now" }));
        assert_eq!(
            to_value(Point::Revision { id: 4 }).unwrap(),
            json!({ "type": "revision", "id": 4 })
        );
        let commit: Point =
            serde_json::from_value(json!({ "type": "commit", "id": "abc" })).unwrap();
        assert_eq!(commit, Point::Commit { id: "abc".into() });
        let before: Point =
            serde_json::from_value(json!({ "type": "beforeCommit", "id": "abc" })).unwrap();
        assert_eq!(before, Point::BeforeCommit { id: "abc".into() });

        let hunk = Hunk {
            old_start: 1,
            old_lines: 2,
            new_start: 3,
            new_lines: 4,
            words_added: 5,
            words_removed: 6,
            author: Some(HunkAuthor {
                kind: AuthorKind::User,
                name: None,
                revision_id: 7,
                turn_id: 2,
                at: 9,
            }),
            section: Some("Goals".into()),
        };
        assert_eq!(
            to_value(&hunk).unwrap(),
            json!({
                "oldStart": 1, "oldLines": 2, "newStart": 3, "newLines": 4,
                "wordsAdded": 5, "wordsRemoved": 6, "section": "Goals",
                "author": { "kind": "user", "name": null, "revisionId": 7, "turnId": 2, "at": 9 },
            })
        );
        // The frontend sends a hunk back by its four coordinates.
        let back: crate::HunkRef = serde_json::from_value(to_value(&hunk).unwrap()).unwrap();
        assert_eq!(
            (
                back.old_start,
                back.old_lines,
                back.new_start,
                back.new_lines
            ),
            (1, 2, 3, 4)
        );

        let point = PointInfo {
            point: Point::Now,
            at: Some(1),
            revision: None,
            commit: Some(CommitInfo {
                id: "abc".into(),
                author: "Sam".into(),
                at: 2,
                summary: "Draft".into(),
                ai_assisted: true,
            }),
        };
        let diff = FileDiff {
            file_id: 3,
            rel_path: "a.md".into(),
            from: point.clone(),
            to: point,
            old: "o".into(),
            new: "n".into(),
            hunks: vec![],
            stats: DiffStats {
                changes: 0,
                words_added: 0,
                words_removed: 0,
            },
            can_keep: true,
            can_revert: false,
        };
        let value = to_value(diff).unwrap();
        assert_eq!(value["canKeep"], json!(true));
        assert_eq!(value["relPath"], json!("a.md"));
        assert_eq!(
            value["stats"],
            json!({ "changes": 0, "wordsAdded": 0, "wordsRemoved": 0 })
        );
        assert_eq!(
            value["from"],
            json!({
                "point": { "type": "now" }, "at": 1, "revision": null,
                "commit": { "id": "abc", "author": "Sam", "at": 2, "summary": "Draft", "aiAssisted": true },
            })
        );

        let turn = TurnInfo {
            id: 2,
            file_id: 3,
            rel_path: "a.md".into(),
            author_kind: AuthorKind::External,
            author_name: None,
            started_at: 1,
            ended_at: 2,
            parent_rev: None,
            last_rev: 7,
            revisions: 1,
            baseline: false,
            git_commit: None,
            ai_assisted: false,
            changes: 1,
            words_added: 2,
            words_removed: 3,
            sections: vec!["Goals".into()],
        };
        assert_eq!(
            to_value(Timeline {
                entries: vec![TimelineEntry::Turn(turn)],
                read_rev: None,
                current_rev: 7,
                revision_count: 1,
                baseline_commit: Some("abc".into()),
            })
            .unwrap(),
            json!({
                "readRev": null, "currentRev": 7, "revisionCount": 1, "baselineCommit": "abc",
                "entries": [{
                    "type": "turn", "id": 2, "fileId": 3, "relPath": "a.md",
                    "authorKind": "external", "authorName": null,
                    "startedAt": 1, "endedAt": 2, "parentRev": null, "lastRev": 7,
                    "revisions": 1, "baseline": false, "gitCommit": null, "aiAssisted": false,
                    "changes": 1, "wordsAdded": 2, "wordsRemoved": 3, "sections": ["Goals"],
                }],
            })
        );
    }

    #[test]
    fn thread_wire_format_matches_the_frontend() {
        let new: crate::NewThread = serde_json::from_value(json!({
            "kind": "changeRequest", "quote": "q", "prefix": "p", "suffix": "s",
            "offsetHint": 12, "body": "b",
        }))
        .unwrap();
        assert_eq!(new.kind, ThreadKind::ChangeRequest);
        assert_eq!(new.offset_hint, 12);
        let status: ThreadStatus = serde_json::from_value(json!("resolved")).unwrap();
        assert_eq!(status, ThreadStatus::Resolved);

        let thread = ThreadInfo {
            id: 1,
            file_id: 3,
            kind: ThreadKind::Note,
            status: ThreadStatus::Open,
            quote: "q".into(),
            prefix: "p".into(),
            suffix: "s".into(),
            offset_hint: 12,
            created_rev: Some(7),
            created_at: 9,
            comments: vec![
                CommentInfo {
                    id: 2,
                    author_kind: AuthorKind::User,
                    author_name: None,
                    body: "b".into(),
                    created_at: 9,
                    changes: None,
                },
                CommentInfo {
                    id: 3,
                    author_kind: AuthorKind::Ai,
                    author_name: Some("Claude".into()),
                    body: "done".into(),
                    created_at: 10,
                    changes: Some(CommentChanges {
                        count: 2,
                        from_rev: Some(7),
                        to_rev: 9,
                    }),
                },
            ],
        };
        assert_eq!(
            to_value(thread).unwrap(),
            json!({
                "id": 1, "fileId": 3, "kind": "note", "status": "open",
                "quote": "q", "prefix": "p", "suffix": "s", "offsetHint": 12,
                "createdRev": 7, "createdAt": 9,
                "comments": [
                    { "id": 2, "authorKind": "user", "authorName": null, "body": "b",
                      "createdAt": 9, "changes": null },
                    { "id": 3, "authorKind": "ai", "authorName": "Claude", "body": "done",
                      "createdAt": 10, "changes": { "count": 2, "fromRev": 7, "toRev": 9 } },
                ],
            })
        );
        assert_eq!(to_value(AuthorKind::Agent).unwrap(), json!("agent"));
    }

    #[test]
    fn agent_wire_format_matches_the_frontend() {
        let agent = AgentInfo {
            id: "claude-code".into(),
            name: "Claude".into(),
            installed: true,
            install_hint: "hint".into(),
            can_fork: true,
        };
        let state = AgentState {
            agent: agent.clone(),
            agents: vec![agent],
            default_agent: "claude-code".into(),
            session: SessionInfo {
                started: true,
                conversations: 3,
                updated_at: Some(5),
                starts_from_copy: false,
            },
            runs: vec![RunInfo {
                id: 4,
                agent: "claude-code".into(),
                thread_ids: vec![1, 2],
                status: RunStatus::Running,
                progress: Some("Reading a.md".into()),
                error: None,
                queued_at: 1,
                started_at: Some(2),
                ended_at: None,
            }],
        };
        let agent_json = json!({
            "id": "claude-code", "name": "Claude", "installed": true,
            "installHint": "hint", "canFork": true,
        });
        assert_eq!(
            to_value(state).unwrap(),
            json!({
                "agent": agent_json, "agents": [agent_json], "defaultAgent": "claude-code",
                "session": {
                    "started": true, "conversations": 3, "updatedAt": 5,
                    "startsFromCopy": false,
                },
                "runs": [{
                    "id": 4, "agent": "claude-code", "threadIds": [1, 2], "status": "running",
                    "progress": "Reading a.md", "error": null,
                    "queuedAt": 1, "startedAt": 2, "endedAt": null,
                }],
            })
        );
        assert_eq!(
            to_value(ExternalSession {
                id: "s".into(),
                title: "Draft the spec".into(),
                last_used_at: 7,
                messages: 48,
                folder: Some("~/code/other".into()),
            })
            .unwrap(),
            json!({
                "id": "s", "title": "Draft the spec", "lastUsedAt": 7, "messages": 48,
                "folder": "~/code/other",
            })
        );
        assert_eq!(
            to_value(SessionScope::Elsewhere).unwrap(),
            json!("elsewhere")
        );
    }
}
