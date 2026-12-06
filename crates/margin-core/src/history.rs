//! Reviewing: comparing two points in a file's history, the timeline of
//! turns, and acting on individual changes (keep, revert, restore).

use std::collections::HashMap;

use crate::blob;
use crate::diff::{self, Blame, LineHunk};
use crate::error::{Error, Result};
use crate::git::GitRepo;
use crate::model::*;
use crate::now_ms;
use crate::project::Project;
use crate::store::{FileRow, Store};

/// Blame walks every revision between the two points; past this many it
/// stops attributing rather than make a comparison slow.
const MAX_BLAME_STEPS: usize = 400;
/// Turns shown in a timeline. Each needs a diff to summarise.
const MAX_TURNS: usize = 300;
/// Commits listed alongside a file's turns.
const MAX_COMMITS: usize = 50;

/// Identifies one change in a diff the caller is looking at. If the file has
/// moved on and the change is no longer there, the action is refused rather
/// than applied to something the user didn't see.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HunkRef {
    pub old_start: usize,
    pub old_lines: usize,
    pub new_start: usize,
    pub new_lines: usize,
}

impl HunkRef {
    fn matches(&self, hunk: &LineHunk) -> bool {
        self.old_start == hunk.old_start
            && self.old_lines == hunk.old_lines
            && self.new_start == hunk.new_start
            && self.new_lines == hunk.new_lines
    }
}

/// A point with its content loaded.
struct Resolved {
    info: PointInfo,
    content: String,
    /// Position on the file's revision chain: `Some(0)` is "before the first
    /// revision", `None` means the point isn't on the chain (a commit).
    chain: Option<i64>,
}

fn stale() -> Error {
    Error::Other("The file has changed since this comparison was made. Review it again.".into())
}

impl Project {
    fn resolve(&self, store: &Store, row: &FileRow, point: &Point) -> Result<Resolved> {
        match point {
            Point::Now => {
                // Reading from disk also records anything not yet seen.
                let doc = self.read_file_locked(store, row.id)?;
                Ok(Resolved {
                    info: PointInfo {
                        point: point.clone(),
                        at: Some(doc.revision.created_at),
                        commit: None,
                        revision: Some(doc.revision.clone()),
                    },
                    chain: Some(doc.revision.id),
                    content: doc.content,
                })
            }
            Point::LastRead => match store.read_mark(row.id)? {
                Some(mark) => {
                    let revision = store.revision(mark.rev_id)?;
                    Ok(Resolved {
                        content: store.blob_text(&mark.blob_hash)?,
                        chain: Some(revision.id),
                        info: PointInfo {
                            point: point.clone(),
                            at: Some(mark.updated_at),
                            commit: None,
                            revision: Some(revision),
                        },
                    })
                }
                // Never read: everything in the file is new to the reader.
                None => Ok(Resolved {
                    content: String::new(),
                    chain: Some(0),
                    info: PointInfo {
                        point: point.clone(),
                        at: None,
                        commit: None,
                        revision: None,
                    },
                }),
            },
            Point::Revision { id } => {
                let revision = store.revision(*id)?;
                if revision.file_id != row.id {
                    return Err(Error::UnknownRevision(*id));
                }
                Ok(Resolved {
                    content: store.blob_text(&revision.blob_hash)?,
                    chain: Some(revision.id),
                    info: PointInfo {
                        point: point.clone(),
                        at: Some(revision.created_at),
                        commit: None,
                        revision: Some(revision),
                    },
                })
            }
            Point::Commit { id } => {
                let git = GitRepo::discover(self.root())
                    .ok_or_else(|| Error::Other("This project isn't in a git repository".into()))?;
                let content = git.content_at(id, &row.rel_path).ok_or_else(|| {
                    Error::Other(format!(
                        "{} doesn't exist at commit {}",
                        row.rel_path,
                        &id[..7.min(id.len())]
                    ))
                })?;
                let commit = git
                    .file_commits(&row.rel_path, MAX_COMMITS)
                    .into_iter()
                    .find(|c| c.id == *id)
                    .map(commit_info);
                Ok(Resolved {
                    content,
                    chain: None,
                    info: PointInfo {
                        point: point.clone(),
                        at: commit.as_ref().map(|c| c.at),
                        revision: None,
                        commit,
                    },
                })
            }
            Point::BeforeCommit { id } => {
                let git = GitRepo::discover(self.root())
                    .ok_or_else(|| Error::Other("This project isn't in a git repository".into()))?;
                let content = git.content_before(id, &row.rel_path).ok_or_else(|| {
                    Error::Other(format!(
                        "There is no commit {} in this repository",
                        &id[..7.min(id.len())]
                    ))
                })?;
                // Named after the commit it comes before.
                let commit = git
                    .file_commits(&row.rel_path, MAX_COMMITS)
                    .into_iter()
                    .find(|c| c.id == *id)
                    .map(commit_info);
                Ok(Resolved {
                    content,
                    chain: None,
                    info: PointInfo {
                        point: point.clone(),
                        at: commit.as_ref().map(|c| c.at),
                        revision: None,
                        commit,
                    },
                })
            }
        }
    }

    /// Compare a file between two points.
    pub fn diff(&self, file_id: i64, from: &Point, to: &Point) -> Result<FileDiff> {
        let store = self.lock();
        self.diff_locked(&store, file_id, from, to)
    }

    fn diff_locked(
        &self,
        store: &Store,
        file_id: i64,
        from: &Point,
        to: &Point,
    ) -> Result<FileDiff> {
        // `Now` may reconcile and change the file's row, so resolve it first.
        let row = self.owned_file(store, file_id)?;
        let to_side = self.resolve(store, &row, to)?;
        let row = store.file(file_id)?;
        let from_side = self.resolve(store, &row, from)?;

        let old_lines = diff::lines(&from_side.content);
        let new_lines = diff::lines(&to_side.content);
        let line_hunks = diff::line_hunks(&old_lines, &new_lines);

        // Who made each change: replay the revisions between the two points.
        let steps: Vec<(RevisionInfo, String)> = match (from_side.chain, to_side.chain) {
            (Some(after), Some(upto)) if upto > after && !line_hunks.is_empty() => {
                let mut revisions: Vec<RevisionInfo> = store
                    .revisions(file_id, Some(after))?
                    .into_iter()
                    .filter(|r| r.id <= upto)
                    .collect();
                revisions.reverse();
                if revisions.len() > MAX_BLAME_STEPS {
                    Vec::new()
                } else {
                    revisions
                        .into_iter()
                        .map(|r| {
                            let content = store.blob_text(&r.blob_hash)?;
                            Ok((r, content))
                        })
                        .collect::<Result<_>>()?
                }
            }
            _ => Vec::new(),
        };
        let mut blame = Blame::new(&from_side.content);
        for (revision, content) in &steps {
            blame.step(revision.id, content);
        }
        let by_id: HashMap<i64, &RevisionInfo> = steps.iter().map(|(r, _)| (r.id, r)).collect();

        let old_sections = diff::sections(&old_lines);
        let new_sections = diff::sections(&new_lines);
        let mut stats = DiffStats {
            changes: line_hunks.len(),
            words_added: 0,
            words_removed: 0,
        };
        let hunks = line_hunks
            .iter()
            .map(|hunk| {
                let (words_added, words_removed) = diff::hunk_words(&old_lines, &new_lines, hunk);
                stats.words_added += words_added;
                stats.words_removed += words_removed;
                let author = (!steps.is_empty())
                    .then(|| blame.author_of(hunk))
                    .flatten()
                    .and_then(|id| by_id.get(&id))
                    .map(|r| HunkAuthor {
                        kind: r.author_kind,
                        name: r.author_name.clone(),
                        revision_id: r.id,
                        turn_id: r.turn_id,
                        at: r.created_at,
                    });
                Hunk {
                    old_start: hunk.old_start,
                    old_lines: hunk.old_lines,
                    new_start: hunk.new_start,
                    new_lines: hunk.new_lines,
                    words_added,
                    words_removed,
                    author,
                    section: section_of(hunk, &old_sections, &new_sections),
                }
            })
            .collect();

        let to_now = matches!(to, Point::Now);
        Ok(FileDiff {
            file_id,
            rel_path: row.rel_path.clone(),
            can_keep: to_now
                && matches!(from, Point::LastRead)
                && from_side.info.revision.is_some(),
            can_revert: to_now,
            from: from_side.info,
            to: to_side.info,
            old: from_side.content,
            new: to_side.content,
            hunks,
            stats,
        })
    }

    /// "Keep" one change while reviewing what's new: the reader has seen it,
    /// so it joins their baseline and stops showing as unread. Returns the
    /// comparison as it stands afterwards.
    pub fn keep_change(&self, file_id: i64, hunk: HunkRef) -> Result<FileDiff> {
        let store = self.lock();
        let row = self.owned_file(&store, file_id)?;
        let now = self.resolve(&store, &row, &Point::Now)?;
        let row = store.file(file_id)?;
        let Some(mark) = store.read_mark(file_id)? else {
            return Err(stale());
        };
        let base = store.blob_text(&mark.blob_hash)?;

        let old_lines = diff::lines(&base);
        let new_lines = diff::lines(&now.content);
        let hunks = diff::line_hunks(&old_lines, &new_lines);
        let kept = hunks.iter().find(|h| hunk.matches(h)).ok_or_else(stale)?;
        let seen = diff::apply_hunk(&old_lines, &new_lines, kept);

        let nothing_left = diff::line_hunks(&diff::lines(&seen), &new_lines).is_empty();
        match row.current_rev {
            // That was the last one: the file is simply read.
            Some(current) if nothing_left => store.set_read_mark(file_id, current, now_ms())?,
            _ => store.set_read_content(file_id, seen.as_bytes(), now_ms())?,
        }
        self.diff_locked(&store, file_id, &Point::LastRead, &Point::Now)
    }

    /// Undo one change in the file on disk, as an edit of yours. `from` is
    /// the other side of the comparison the change was seen in.
    pub fn revert_change(&self, file_id: i64, from: &Point, hunk: HunkRef) -> Result<FileDiff> {
        let store = self.lock();
        let row = self.owned_file(&store, file_id)?;
        let now = self.resolve(&store, &row, &Point::Now)?;
        let row = store.file(file_id)?;
        let base = self.resolve(&store, &row, from)?;

        let old_lines = diff::lines(&base.content);
        let new_lines = diff::lines(&now.content);
        let hunks = diff::line_hunks(&old_lines, &new_lines);
        let target = hunks.iter().find(|h| hunk.matches(h)).ok_or_else(stale)?;
        let reverted = diff::revert_hunk(&old_lines, &new_lines, target);

        let base_hash = blob::hash(now.content.as_bytes());
        match self.save_locked(&store, file_id, &reverted, &base_hash)? {
            SaveOutcome::Saved { .. } => self.diff_locked(&store, file_id, from, &Point::Now),
            SaveOutcome::Conflict { .. } => Err(stale()),
        }
    }

    /// Make the file on disk match an earlier point, as an edit of yours.
    /// Nothing is lost: the version being replaced stays in history.
    pub fn restore(&self, file_id: i64, point: &Point) -> Result<FileDoc> {
        let store = self.lock();
        let row = self.owned_file(&store, file_id)?;
        let now = self.resolve(&store, &row, &Point::Now)?;
        let row = store.file(file_id)?;
        let target = self.resolve(&store, &row, point)?;
        let base_hash = blob::hash(now.content.as_bytes());
        match self.save_locked(&store, file_id, &target.content, &base_hash)? {
            SaveOutcome::Saved { .. } => self.read_file_locked(&store, file_id),
            SaveOutcome::Conflict { .. } => Err(stale()),
        }
    }

    /// The content a file had at a point.
    pub fn content_at(&self, file_id: i64, point: &Point) -> Result<String> {
        let store = self.lock();
        let row = self.owned_file(&store, file_id)?;
        Ok(self.resolve(&store, &row, point)?.content)
    }

    // ── Timeline ────────────────────────────────────────────────────────────

    /// Summarise one turn from its revisions (newest first). Also returns
    /// the text of the lines it added or removed, for searching.
    fn summarise_turn(
        &self,
        store: &Store,
        rel_path: &str,
        revisions: &[RevisionInfo],
    ) -> Result<(TurnInfo, String)> {
        let last = &revisions[0];
        let first = &revisions[revisions.len() - 1];
        let before = match first.parent_id {
            Some(parent) => store.blob_text(&store.revision(parent)?.blob_hash)?,
            None => String::new(),
        };
        let after = store.blob_text(&last.blob_hash)?;
        let old_lines = diff::lines(&before);
        let new_lines = diff::lines(&after);
        let hunks = diff::line_hunks(&old_lines, &new_lines);
        let old_sections = diff::sections(&old_lines);
        let new_sections = diff::sections(&new_lines);

        let mut info = TurnInfo {
            id: last.turn_id,
            file_id: last.file_id,
            rel_path: rel_path.to_string(),
            author_kind: last.author_kind,
            author_name: last.author_name.clone(),
            started_at: first.created_at,
            ended_at: last.created_at,
            parent_rev: first.parent_id,
            last_rev: last.id,
            revisions: revisions.len(),
            baseline: last.baseline,
            git_commit: last.git_commit.clone(),
            ai_assisted: revisions.iter().any(|r| r.ai_assisted),
            changes: hunks.len(),
            words_added: 0,
            words_removed: 0,
            sections: Vec::new(),
        };
        let mut changed = String::new();
        for hunk in &hunks {
            let (added, removed) = diff::hunk_words(&old_lines, &new_lines, hunk);
            info.words_added += added;
            info.words_removed += removed;
            if let Some(section) = section_of(hunk, &old_sections, &new_sections) {
                if !info.sections.contains(&section) {
                    info.sections.push(section);
                }
            }
            changed.extend(old_lines[hunk.old_range()].iter().copied());
            changed.extend(new_lines[hunk.new_range()].iter().copied());
        }
        Ok((info, changed))
    }

    /// A file's history: its turns and the commits that touched it.
    pub fn timeline(&self, file_id: i64) -> Result<Timeline> {
        let store = self.lock();
        let row = self.owned_file(&store, file_id)?;
        let revisions = store.revisions(file_id, None)?;

        let mut entries: Vec<(i64, TimelineEntry)> = Vec::new();
        for turn in revisions
            .chunk_by(|a, b| a.turn_id == b.turn_id)
            .take(MAX_TURNS)
        {
            let (info, _) = self.summarise_turn(&store, &row.rel_path, turn)?;
            entries.push((info.ended_at, TimelineEntry::Turn(info)));
        }
        let git = GitRepo::discover(self.root());
        if let Some(git) = &git {
            for commit in git.file_commits(&row.rel_path, MAX_COMMITS) {
                entries.push((commit.at, TimelineEntry::Commit(commit_info(commit))));
            }
        }
        // Newest first; the sort is stable, so turns keep their own order.
        entries.sort_by_key(|(at, _)| std::cmp::Reverse(*at));

        // The file as first seen, and the commit listed just before it.
        let pair = entries
            .windows(2)
            .find_map(|pair| match (&pair[0].1, &pair[1].1) {
                (TimelineEntry::Turn(turn), TimelineEntry::Commit(commit)) if turn.baseline => {
                    Some((turn.last_rev, commit.id.as_str()))
                }
                _ => None,
            });
        let mut baseline_commit = None;
        if let (Some((rev, commit)), Some(git)) = (pair, &git) {
            let seen = store.blob_text(&store.revision(rev)?.blob_hash)?;
            if git.content_at(commit, &row.rel_path).as_deref() == Some(seen.as_str()) {
                baseline_commit = Some(commit.to_string());
            }
        }

        Ok(Timeline {
            entries: entries.into_iter().map(|(_, e)| e).collect(),
            read_rev: store.read_mark(file_id)?.map(|m| m.rev_id),
            current_rev: row.current_rev.ok_or(Error::UnknownFile(file_id))?,
            revision_count: revisions.len(),
            baseline_commit,
        })
    }

    /// The repository's newest commits, for the project-wide activity view.
    pub fn recent_commits(&self, limit: usize) -> Vec<CommitInfo> {
        GitRepo::discover(self.root())
            .map(|git| {
                git.recent_commits(limit)
                    .into_iter()
                    .map(commit_info)
                    .collect()
            })
            .unwrap_or_default()
    }

    /// The newest turns across the whole project, newest first. With a
    /// `query`, only turns whose changed lines contain it (case-insensitive).
    pub fn project_timeline(&self, limit: usize, query: Option<&str>) -> Result<Vec<TurnInfo>> {
        let store = self.lock();
        let paths: HashMap<i64, String> = store
            .all_files(self.id())?
            .into_iter()
            .map(|f| (f.id, f.rel_path))
            .collect();
        let query = query
            .map(|q| q.trim().to_lowercase())
            .filter(|q| !q.is_empty());

        // Turns are per file, so across files their revisions interleave.
        let limit = limit.min(MAX_TURNS);
        let mut order: Vec<i64> = Vec::new();
        let mut by_turn: HashMap<i64, Vec<RevisionInfo>> = HashMap::new();
        for revision in store.project_revisions(self.id(), limit * 8)? {
            by_turn
                .entry(revision.turn_id)
                .or_insert_with(|| {
                    order.push(revision.turn_id);
                    Vec::new()
                })
                .push(revision);
        }

        let mut out = Vec::new();
        for turn_id in order {
            if out.len() >= limit {
                break;
            }
            let revisions = &by_turn[&turn_id];
            let Some(rel_path) = paths.get(&revisions[0].file_id) else {
                continue;
            };
            let (info, changed) = self.summarise_turn(&store, rel_path, revisions)?;
            if let Some(query) = &query {
                if !changed.to_lowercase().contains(query) {
                    continue;
                }
            }
            out.push(info);
        }
        Ok(out)
    }
}

fn commit_info(commit: crate::git::FileCommit) -> CommitInfo {
    CommitInfo {
        id: commit.id,
        author: commit.author,
        at: commit.at,
        summary: commit.summary,
        ai_assisted: commit.ai_assisted,
    }
}

/// The heading a change sits under: where its new lines are, or for a pure
/// deletion, where the removed lines were.
fn section_of(
    hunk: &LineHunk,
    old_sections: &[Option<String>],
    new_sections: &[Option<String>],
) -> Option<String> {
    if hunk.new_lines > 0 {
        // A change that begins with a new heading belongs to that heading.
        new_sections.get(hunk.new_start).cloned().flatten()
    } else {
        old_sections.get(hunk.old_start).cloned().flatten()
    }
}
