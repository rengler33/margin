//! Read-only git access through gitoxide. Margin never writes to a repository.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use gix::bstr::ByteSlice;
use gix::ObjectId;

use crate::fsutil::to_slash;

/// How far back to look for the commit that last changed a file.
const MAX_WALK: usize = 400;

pub struct GitRepo {
    repo: gix::Repository,
    /// The project root relative to the work tree: `""` or `"docs/"`.
    prefix: String,
}

/// The commit that brought a file to its current committed content.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitChange {
    pub commit: String,
    pub author: String,
    /// Any commit in the examined range that touched the file carries a
    /// `Co-Authored-By: Claude` trailer.
    pub ai_assisted: bool,
}

impl GitRepo {
    /// The repository whose work tree contains `root`, if any.
    pub fn discover(root: &Path) -> Option<GitRepo> {
        let repo = gix::discover(root).ok()?;
        let workdir = repo.workdir()?.canonicalize().ok()?;
        let root = root.canonicalize().ok()?;
        let rel = root.strip_prefix(&workdir).ok()?;
        let mut prefix = to_slash(rel);
        if !prefix.is_empty() {
            prefix.push('/');
        }
        Some(GitRepo { repo, prefix })
    }

    /// The canonical work tree root.
    pub fn workdir(&self) -> Option<PathBuf> {
        self.repo.workdir()?.canonicalize().ok()
    }

    /// This work tree's git directory (differs from [`Self::common_dir`] in a
    /// linked worktree).
    pub fn git_dir(&self) -> PathBuf {
        self.repo.git_dir().to_path_buf()
    }

    /// Where shared refs live.
    pub fn common_dir(&self) -> PathBuf {
        self.repo.common_dir().to_path_buf()
    }

    /// Short branch name; `None` when HEAD is detached.
    pub fn branch(&self) -> Option<String> {
        let name = self.repo.head_name().ok()??;
        Some(name.shorten().to_str_lossy().into_owned())
    }

    /// HEAD's commit; `None` before the first commit.
    pub fn head_id(&self) -> Option<ObjectId> {
        self.repo.head_id().ok().map(|id| id.detach())
    }

    pub fn head_hex(&self) -> Option<String> {
        self.head_id().map(|id| id.to_hex().to_string())
    }

    /// The id git would give `content` as a blob. Comparing this against the
    /// committed blob id tells us whether a file is modified without running
    /// a full status.
    pub fn blob_oid(&self, content: &[u8]) -> Option<ObjectId> {
        gix::objs::compute_hash(self.repo.object_hash(), gix::objs::Kind::Blob, content).ok()
    }

    fn repo_path(&self, rel: &str) -> String {
        format!("{}{}", self.prefix, rel)
    }

    fn blob_in(&self, commit: &gix::Commit<'_>, rel: &str) -> Option<ObjectId> {
        let entry = commit
            .tree()
            .ok()?
            .lookup_entry_by_path(self.repo_path(rel))
            .ok()??;
        entry.mode().is_blob().then(|| entry.object_id())
    }

    /// The committed blob id of `rel` (project-relative) at HEAD.
    pub fn blob_at_head(&self, rel: &str) -> Option<ObjectId> {
        let head = self.repo.head_commit().ok()?;
        self.blob_in(&head, rel)
    }

    /// Committed blob ids at HEAD for many project-relative paths at once.
    pub fn blobs_at_head<'a>(
        &self,
        rels: impl IntoIterator<Item = &'a str>,
    ) -> HashMap<String, ObjectId> {
        let mut out = HashMap::new();
        let Ok(head) = self.repo.head_commit() else {
            return out;
        };
        let Ok(tree) = head.tree() else { return out };
        for rel in rels {
            if let Ok(Some(entry)) = tree.lookup_entry_by_path(self.repo_path(rel)) {
                if entry.mode().is_blob() {
                    out.insert(rel.to_string(), entry.object_id());
                }
            }
        }
        out
    }

    /// The root commit reached by following first parents from HEAD. Used as
    /// a stable project identity that survives moving or re-cloning.
    pub fn root_commit(&self) -> Option<String> {
        let head = self.head_id()?;
        let walk = self.repo.rev_walk([head]).first_parent_only().all().ok()?;
        let mut last = None;
        for info in walk {
            last = Some(info.ok()?.id);
        }
        last.map(|id| id.to_hex().to_string())
    }

    /// Find the newest commit that changed `rel` among the commits reachable
    /// from HEAD but not from `since` — the range `git log since..HEAD` would
    /// show, which stays meaningful across branch switches. Without a usable
    /// `since`, only the newest change is reported.
    ///
    /// A commit "changed" the file when its blob differs from the blob in
    /// every parent, which skips merges that merely inherited one side.
    pub fn last_change(&self, rel: &str, since: Option<&str>) -> Option<GitChange> {
        use gix::revision::walk::Sorting;
        use gix::traverse::commit::simple::CommitTimeOrder;

        let head = self.head_id()?;
        let since = since
            .and_then(|s| ObjectId::from_hex(s.as_bytes()).ok())
            .filter(|id| self.repo.find_object(*id).is_ok());
        let mut platform = self
            .repo
            .rev_walk([head])
            .sorting(Sorting::ByCommitTime(CommitTimeOrder::NewestFirst));
        if let Some(since) = since {
            platform = platform.with_hidden([since]);
        }
        let walk = platform.all().ok()?;

        let mut found: Option<GitChange> = None;
        let mut ai_assisted = false;
        for info in walk.take(MAX_WALK) {
            let Ok(info) = info else { break };
            let Ok(commit) = info.object() else { break };
            let here = self.blob_in(&commit, rel);
            let mut parents = commit.parent_ids().peekable();
            let changed = if parents.peek().is_none() {
                here.is_some()
            } else {
                parents.all(|p| {
                    p.object()
                        .ok()
                        .and_then(|o| o.try_into_commit().ok())
                        .map(|parent| self.blob_in(&parent, rel) != here)
                        .unwrap_or(false)
                })
            };
            if !changed {
                continue;
            }
            let message = commit.message_raw_sloppy().to_str_lossy();
            ai_assisted |= has_claude_trailer(&message);
            if found.is_none() {
                let author = commit
                    .author()
                    .map(|a| a.name.to_str_lossy().into_owned())
                    .unwrap_or_default();
                found = Some(GitChange {
                    commit: info.id.to_hex().to_string(),
                    author,
                    ai_assisted: false,
                });
            }
            if since.is_none() {
                // No lower bound: the newest change is all we can speak to.
                break;
            }
        }
        found.map(|mut change| {
            change.ai_assisted = ai_assisted;
            change
        })
    }
}

/// A commit that changed a file, for the history timeline.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileCommit {
    pub id: String,
    pub author: String,
    /// Commit time, in milliseconds since the Unix epoch.
    pub at: i64,
    /// First line of the commit message.
    pub summary: String,
    pub ai_assisted: bool,
}

impl GitRepo {
    /// The newest commits reachable from HEAD that changed `rel`, newest
    /// first. Looks back a bounded distance, so very old history is omitted.
    pub fn file_commits(&self, rel: &str, limit: usize) -> Vec<FileCommit> {
        use gix::revision::walk::Sorting;
        use gix::traverse::commit::simple::CommitTimeOrder;

        let mut out = Vec::new();
        let Some(head) = self.head_id() else {
            return out;
        };
        let Ok(walk) = self
            .repo
            .rev_walk([head])
            .sorting(Sorting::ByCommitTime(CommitTimeOrder::NewestFirst))
            .all()
        else {
            return out;
        };
        for info in walk.take(MAX_WALK) {
            if out.len() >= limit {
                break;
            }
            let Ok(info) = info else { break };
            let Ok(commit) = info.object() else { break };
            let here = self.blob_in(&commit, rel);
            let mut parents = commit.parent_ids().peekable();
            let changed = if parents.peek().is_none() {
                here.is_some()
            } else {
                parents.all(|p| {
                    p.object()
                        .ok()
                        .and_then(|o| o.try_into_commit().ok())
                        .map(|parent| self.blob_in(&parent, rel) != here)
                        .unwrap_or(false)
                })
            };
            if !changed {
                continue;
            }
            let message = commit.message_raw_sloppy().to_str_lossy();
            out.push(FileCommit {
                id: info.id.to_hex().to_string(),
                author: commit
                    .author()
                    .map(|a| a.name.to_str_lossy().into_owned())
                    .unwrap_or_default(),
                at: commit.time().map(|t| t.seconds * 1000).unwrap_or(0),
                summary: message.lines().next().unwrap_or("").trim().to_string(),
                ai_assisted: has_claude_trailer(&message),
            });
        }
        out
    }

    /// The newest commits reachable from HEAD, whatever they touched.
    pub fn recent_commits(&self, limit: usize) -> Vec<FileCommit> {
        use gix::revision::walk::Sorting;
        use gix::traverse::commit::simple::CommitTimeOrder;

        let Some(head) = self.head_id() else {
            return Vec::new();
        };
        let Ok(walk) = self
            .repo
            .rev_walk([head])
            .sorting(Sorting::ByCommitTime(CommitTimeOrder::NewestFirst))
            .all()
        else {
            return Vec::new();
        };
        walk.take(limit)
            .map_while(|info| info.ok()?.object().ok())
            .map(|commit| {
                let message = commit.message_raw_sloppy().to_str_lossy();
                FileCommit {
                    id: commit.id.to_hex().to_string(),
                    author: commit
                        .author()
                        .map(|a| a.name.to_str_lossy().into_owned())
                        .unwrap_or_default(),
                    at: commit.time().map(|t| t.seconds * 1000).unwrap_or(0),
                    summary: message.lines().next().unwrap_or("").trim().to_string(),
                    ai_assisted: has_claude_trailer(&message),
                }
            })
            .collect()
    }

    /// The content `rel` had at `commit`, if it existed there as UTF-8 text.
    pub fn content_at(&self, commit: &str, rel: &str) -> Option<String> {
        let id = ObjectId::from_hex(commit.as_bytes()).ok()?;
        let commit = self.repo.find_object(id).ok()?.try_into_commit().ok()?;
        let blob = self.blob_in(&commit, rel)?;
        let object = self.repo.find_object(blob).ok()?;
        String::from_utf8(object.data.clone()).ok()
    }
}

impl GitRepo {
    /// `rel` as it stood just before `commit`: at its first parent. Empty
    /// when the commit has no parent or the file wasn't there yet; `None`
    /// when there is no such commit.
    pub fn content_before(&self, commit: &str, rel: &str) -> Option<String> {
        let id = ObjectId::from_hex(commit.as_bytes()).ok()?;
        let commit = self.repo.find_object(id).ok()?.try_into_commit().ok()?;
        let Some(parent) = commit.parent_ids().next() else {
            return Some(String::new());
        };
        let parent = parent.object().ok()?.try_into_commit().ok()?;
        match self.blob_in(&parent, rel) {
            Some(blob) => String::from_utf8(self.repo.find_object(blob).ok()?.data.clone()).ok(),
            None => Some(String::new()),
        }
    }
}

/// `Co-Authored-By: Claude …` in a commit message, case-insensitively.
pub fn has_claude_trailer(message: &str) -> bool {
    message.lines().any(|line| {
        let line = line.trim().to_ascii_lowercase();
        line.strip_prefix("co-authored-by:")
            .is_some_and(|who| who.trim_start().starts_with("claude"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_trailer() {
        assert!(has_claude_trailer(
            "Fix thing\n\nCo-Authored-By: Claude <noreply@anthropic.com>"
        ));
        assert!(has_claude_trailer("x\n\nco-authored-by:   Claude Opus 4"));
        assert!(!has_claude_trailer("Mention Claude in the body\n"));
        assert!(!has_claude_trailer(
            "x\n\nCo-Authored-By: Sam Rivera <sam@example.com>"
        ));
    }
}
