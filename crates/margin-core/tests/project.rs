//! End-to-end tests of the engine against real folders and real git repos.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use margin_core::watch::{Batch, ProjectWatcher, Targets};
use margin_core::{
    AuthorKind, Engine, FileChangeKind, GitStatus, Project, ProjectKind, SaveOutcome,
};
use tempfile::TempDir;

struct Fixture {
    _data: TempDir,
    _work: TempDir,
    engine: Engine,
    root: PathBuf,
}

impl Fixture {
    fn new() -> Fixture {
        let data = TempDir::new().unwrap();
        let work = TempDir::new().unwrap();
        // Canonical, so paths compare equal on platforms where the temp
        // directory is reached through a symlink (macOS).
        let root = work.path().canonicalize().unwrap().join("example");
        fs::create_dir(&root).unwrap();
        Fixture {
            engine: Engine::open(data.path()).unwrap(),
            _data: data,
            _work: work,
            root,
        }
    }

    fn write(&self, rel: &str, content: &str) {
        write(&self.root, rel, content);
    }

    fn read(&self, rel: &str) -> String {
        fs::read_to_string(self.root.join(rel)).unwrap()
    }

    fn open(&self) -> Project {
        self.engine.open_project(&self.root).unwrap()
    }

    fn git(&self, args: &[&str]) {
        git(&self.root, args);
    }

    fn init_git(&self) {
        self.git(&["init", "-q", "-b", "main"]);
    }

    fn commit_all(&self, message: &str) {
        self.git(&["add", "-A"]);
        self.git(&["commit", "-q", "-m", message]);
    }
}

fn write(root: &Path, rel: &str, content: &str) {
    let path = root.join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, content).unwrap();
}

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        // Isolate from the developer's own git configuration.
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_SYSTEM", "/dev/null")
        .env("GIT_AUTHOR_NAME", "Sam Rivera")
        .env("GIT_AUTHOR_EMAIL", "sam@example.com")
        .env("GIT_COMMITTER_NAME", "Sam Rivera")
        .env("GIT_COMMITTER_EMAIL", "sam@example.com")
        .output()
        .expect("git must be installed to run these tests");
    assert!(
        out.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

/// Every path under `root`, for asserting Margin left nothing behind.
fn tree(root: &Path) -> Vec<String> {
    fn walk(dir: &Path, root: &Path, out: &mut Vec<String>) {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.file_name().unwrap() == ".git" {
                continue;
            }
            out.push(path.strip_prefix(root).unwrap().display().to_string());
            if path.is_dir() {
                walk(&path, root, out);
            }
        }
    }
    let mut out = Vec::new();
    walk(root, root, &mut out);
    out.sort();
    out
}

fn file_id(project: &Project, rel: &str) -> i64 {
    project
        .state()
        .unwrap()
        .files
        .iter()
        .find(|f| f.rel_path == rel)
        .unwrap_or_else(|| panic!("{rel} not listed"))
        .id
}

fn saved(outcome: SaveOutcome) -> String {
    match outcome {
        SaveOutcome::Saved { hash, .. } => hash,
        SaveOutcome::Conflict { .. } => panic!("unexpected conflict"),
    }
}

#[test]
fn first_open_baselines_everything_as_read() {
    let fx = Fixture::new();
    fx.write("README.md", "# Example\n");
    fx.write("specs/auth.md", "# Auth\n\nDraft.\n");
    fx.write("src/main.rs", "fn main() {}\n");
    let before = tree(&fx.root);

    let project = fx.open();
    let state = project.state().unwrap();

    assert_eq!(state.name, "example");
    assert_eq!(state.kind, ProjectKind::Folder);
    let paths: Vec<_> = state.files.iter().map(|f| f.rel_path.as_str()).collect();
    assert_eq!(paths, ["README.md", "specs/auth.md"]);
    assert!(state.files.iter().all(|f| !f.unread));
    assert!(state.git.is_none());
    assert_eq!(state.revision_count, 2);

    let doc = project
        .read_file(file_id(&project, "specs/auth.md"))
        .unwrap();
    assert_eq!(doc.content, "# Auth\n\nDraft.\n");
    assert!(doc.revision.baseline);
    assert!(doc.unread.is_none());

    assert_eq!(
        tree(&fx.root),
        before,
        "opening a project writes nothing into it"
    );
}

#[test]
fn unexplained_disk_changes_are_external_and_unread() {
    let fx = Fixture::new();
    fx.write(
        "spec.md",
        "# Spec\n\nNo change for current users.\n\n## Open\n\n- one\n",
    );
    let project = fx.open();
    let id = file_id(&project, "spec.md");

    fx.write(
        "spec.md",
        "# Spec\n\nNo change for existing users.\n\n## Open\n\n- one\n- two\n",
    );
    let changes = project.reconcile(&[fx.root.join("spec.md")]).unwrap();

    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].kind, FileChangeKind::Modified);
    let rev = changes[0].revision.as_ref().unwrap();
    assert_eq!(
        rev.author_kind,
        AuthorKind::External,
        "never guessed to be an AI"
    );
    assert!(!rev.baseline);

    assert!(project.state().unwrap().files[0].unread);
    let unread = project.read_file(id).unwrap().unread.expect("unread info");
    assert_eq!(unread.changes, 2);
    assert_eq!(unread.words_removed, 1);
    assert_eq!(unread.authors.len(), 1);
    assert_eq!(unread.authors[0].kind, AuthorKind::External);
    assert_eq!(unread.authors[0].turns, 1);

    project.mark_read(id).unwrap();
    assert!(!project.state().unwrap().files[0].unread);
    assert!(project.read_file(id).unwrap().unread.is_none());

    // Nothing changed: reconciling again records nothing.
    assert!(project
        .reconcile(&[fx.root.join("spec.md")])
        .unwrap()
        .is_empty());
    assert_eq!(project.history(id).unwrap().len(), 2);
}

#[test]
fn changes_made_while_margin_was_closed_are_found_on_open() {
    let fx = Fixture::new();
    fx.write("a.md", "one\n");
    let id = file_id(&fx.open(), "a.md");

    fx.write("a.md", "one\ntwo\n");
    let project = fx.open();

    let doc = project.read_file(id).unwrap();
    assert_eq!(doc.revision.author_kind, AuthorKind::External);
    assert!(doc.unread.is_some());
}

#[test]
fn saving_is_yours_byte_exact_and_leaves_no_trace() {
    let fx = Fixture::new();
    fx.write("spec.md", "# Spec\r\n\r\nBody\r\n");
    let project = fx.open();
    let id = file_id(&project, "spec.md");
    let doc = project.read_file(id).unwrap();
    let before = tree(&fx.root);

    let edited = "# Spec\r\n\r\nBody, edited — ✓\r\n";
    let hash = saved(project.save_file(id, edited, &doc.hash).unwrap());

    assert_eq!(
        fs::read(fx.root.join("spec.md")).unwrap(),
        edited.as_bytes()
    );
    assert_eq!(tree(&fx.root), before, "no temp or sidecar files");
    let doc = project.read_file(id).unwrap();
    assert_eq!(doc.hash, hash);
    assert_eq!(doc.revision.author_kind, AuthorKind::User);
    assert!(
        doc.unread.is_none(),
        "your own edit doesn't need your attention"
    );

    // The watcher will report our own write; it must not become a revision.
    assert!(project
        .reconcile(&[fx.root.join("spec.md")])
        .unwrap()
        .is_empty());
    // Saving the same content again is a no-op.
    saved(project.save_file(id, edited, &hash).unwrap());
    assert_eq!(project.history(id).unwrap().len(), 2);
}

#[test]
fn saving_over_an_unseen_change_is_a_conflict() {
    let fx = Fixture::new();
    fx.write("spec.md", "base\n");
    let project = fx.open();
    let id = file_id(&project, "spec.md");
    let doc = project.read_file(id).unwrap();

    fx.write("spec.md", "theirs\n");
    let outcome = project.save_file(id, "mine\n", &doc.hash).unwrap();

    let SaveOutcome::Conflict { disk } = outcome else {
        panic!("expected a conflict");
    };
    assert_eq!(disk.content, "theirs\n");
    assert_eq!(disk.revision.author_kind, AuthorKind::External);
    assert_eq!(
        fx.read("spec.md"),
        "theirs\n",
        "their write is not clobbered"
    );

    // After merging against the new base, the save goes through.
    saved(project.save_file(id, "theirs\nmine\n", &disk.hash).unwrap());
    assert_eq!(fx.read("spec.md"), "theirs\nmine\n");
    let kinds: Vec<_> = project
        .history(id)
        .unwrap()
        .iter()
        .map(|r| r.author_kind)
        .collect();
    assert_eq!(
        kinds,
        [AuthorKind::User, AuthorKind::External, AuthorKind::External]
    );
}

#[test]
fn editing_an_unread_file_keeps_it_unread() {
    let fx = Fixture::new();
    fx.write("spec.md", "one\n");
    let project = fx.open();
    let id = file_id(&project, "spec.md");

    fx.write("spec.md", "one\ntwo\n");
    let doc = project.read_file(id).unwrap();
    saved(
        project
            .save_file(id, "one\ntwo\nthree\n", &doc.hash)
            .unwrap(),
    );

    let unread = project.read_file(id).unwrap().unread.expect("still unread");
    let kinds: Vec<_> = unread.authors.iter().map(|a| a.kind).collect();
    assert_eq!(kinds, [AuthorKind::User, AuthorKind::External]);
}

#[test]
fn new_files_are_unread_with_no_marker() {
    let fx = Fixture::new();
    fx.write("a.md", "a\n");
    let project = fx.open();

    fx.write("plans/new.md", "# Plan\n\nWritten by an agent.\n");
    let changes = project.reconcile(&[]).unwrap();

    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].kind, FileChangeKind::Created);
    let id = file_id(&project, "plans/new.md");
    let doc = project.read_file(id).unwrap();
    assert!(!doc.revision.baseline);
    let unread = doc.unread.unwrap();
    assert_eq!(unread.since_rev, None);
    assert_eq!(unread.changes, 1);
}

#[test]
fn history_follows_renames_deletes_and_returns() {
    let fx = Fixture::new();
    fx.write(
        "rate-limit.md",
        "# Rate limits\n\nline 1\nline 2\nline 3\nline 4\n",
    );
    fx.write("other.md", "unrelated\n");
    let project = fx.open();
    let id = file_id(&project, "rate-limit.md");

    // Plain rename.
    fs::rename(
        fx.root.join("rate-limit.md"),
        fx.root.join("rate-limits.md"),
    )
    .unwrap();
    let changes = project.reconcile(&[]).unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].file_id, id);
    assert_eq!(
        changes[0].kind,
        FileChangeKind::Renamed {
            from: "rate-limit.md".into()
        }
    );
    assert!(changes[0].revision.is_none());

    // Renamed and edited in one go.
    fs::remove_file(fx.root.join("rate-limits.md")).unwrap();
    fx.write(
        "specs/limits.md",
        "# Rate limits\n\nline 1\nline 2\nline 3\nline 4\nline 5\n",
    );
    let changes = project.reconcile(&[]).unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].file_id, id);
    assert!(matches!(changes[0].kind, FileChangeKind::Renamed { .. }));
    assert!(changes[0].revision.is_some());
    assert_eq!(project.history(id).unwrap().len(), 2);

    // Deleted, then back at the same path: same file, same history.
    fs::remove_file(fx.root.join("specs/limits.md")).unwrap();
    let changes = project.reconcile(&[]).unwrap();
    assert_eq!(changes[0].kind, FileChangeKind::Deleted);
    assert_eq!(project.state().unwrap().files.len(), 1);

    fx.write("specs/limits.md", "completely different now\n");
    let changes = project.reconcile(&[]).unwrap();
    assert_eq!(changes[0].kind, FileChangeKind::Created);
    assert_eq!(changes[0].file_id, id);
    assert_eq!(project.history(id).unwrap().len(), 3);
}

#[test]
fn git_status_and_branch() {
    let fx = Fixture::new();
    fx.init_git();
    fx.write("clean.md", "clean\n");
    fx.write("docs/modified.md", "v1\n");
    fx.commit_all("Initial");
    fx.write("docs/modified.md", "v2\n");
    fx.write("new.md", "new\n");

    let project = fx.open();
    let state = project.state().unwrap();

    let git = state.git.expect("git info");
    assert_eq!(git.branch.as_deref(), Some("main"));
    assert_eq!(git.uncommitted, 2);
    assert_eq!(git.head.unwrap().len(), 7);
    let status = |rel: &str| {
        state
            .files
            .iter()
            .find(|f| f.rel_path == rel)
            .unwrap()
            .git_status
    };
    assert_eq!(status("clean.md"), None);
    assert_eq!(status("docs/modified.md"), Some(GitStatus::Modified));
    assert_eq!(status("new.md"), Some(GitStatus::Untracked));

    fx.commit_all("More");
    let state = project.state().unwrap();
    assert_eq!(state.git.unwrap().uncommitted, 0);
}

#[test]
fn respects_gitignore() {
    let fx = Fixture::new();
    fx.init_git();
    fx.write(".gitignore", "build/\n");
    fx.write("a.md", "a\n");
    fx.write("build/generated.md", "x\n");
    let project = fx.open();
    let paths: Vec<_> = project
        .state()
        .unwrap()
        .files
        .into_iter()
        .map(|f| f.rel_path)
        .collect();
    assert_eq!(paths, ["a.md"]);
}

#[test]
fn committed_changes_that_arrive_are_attributed_to_git() {
    let fx = Fixture::new();
    fx.init_git();
    fx.write("spec.md", "v1\n");
    fx.commit_all("Initial");
    let project = fx.open();
    let id = file_id(&project, "spec.md");

    // Someone else's work arrives, as a pull would bring it.
    fx.git(&["checkout", "-q", "-b", "theirs"]);
    fx.write("spec.md", "v2\n");
    fx.commit_all("Tighten scope\n\nCo-Authored-By: Claude <noreply@anthropic.com>");
    fx.write("spec.md", "v3\n");
    fx.commit_all("Fix typo");
    fx.git(&["checkout", "-q", "main"]);
    assert!(
        project.reconcile(&[]).unwrap().is_empty(),
        "back on main: nothing changed"
    );
    fx.git(&["merge", "-q", "--ff-only", "theirs"]);

    let changes = project.reconcile(&[fx.root.join("spec.md")]).unwrap();
    let rev = changes[0].revision.as_ref().unwrap();
    assert_eq!(rev.author_kind, AuthorKind::Git);
    assert_eq!(rev.author_name.as_deref(), Some("Sam Rivera"));
    assert!(rev.git_commit.is_some());
    assert!(
        rev.ai_assisted,
        "a commit in the range has a Claude trailer"
    );
    assert!(project.read_file(id).unwrap().unread.is_some());
}

#[test]
fn committing_your_own_edit_is_not_a_git_change() {
    let fx = Fixture::new();
    fx.init_git();
    fx.write("spec.md", "v1\n");
    fx.commit_all("Initial");
    let project = fx.open();
    let id = file_id(&project, "spec.md");
    let doc = project.read_file(id).unwrap();

    saved(project.save_file(id, "v2\n", &doc.hash).unwrap());
    fx.commit_all("Mine");
    assert!(project
        .reconcile(&[fx.root.join("spec.md")])
        .unwrap()
        .is_empty());

    // A later uncommitted edit from outside is External, even though HEAD
    // has moved since the file's last revision.
    fx.write("spec.md", "v3\n");
    let changes = project.reconcile(&[fx.root.join("spec.md")]).unwrap();
    assert_eq!(
        changes[0].revision.as_ref().unwrap().author_kind,
        AuthorKind::External
    );
    assert_eq!(project.history(id).unwrap().len(), 3);
}

#[test]
fn a_moved_project_is_recognised_by_its_git_identity() {
    let fx = Fixture::new();
    fx.init_git();
    fx.write("spec.md", "v1\n");
    fx.commit_all("Initial");
    let project = fx.open();
    let id = file_id(&project, "spec.md");
    let doc = project.read_file(id).unwrap();
    saved(project.save_file(id, "v2\n", &doc.hash).unwrap());
    let project_id = project.id().to_string();

    let moved = fx.root.with_file_name("example-renamed");
    fs::rename(&fx.root, &moved).unwrap();
    let recent = fx.engine.recent_projects().unwrap();
    assert!(recent[0].missing);

    let reopened = fx.engine.open_project(&moved).unwrap();
    assert_eq!(reopened.id(), project_id);
    assert_eq!(reopened.name(), "example-renamed");
    assert_eq!(reopened.history(id).unwrap().len(), 2, "history came along");
    let recent = fx.engine.recent_projects().unwrap();
    assert_eq!(recent.len(), 1);
    assert!(!recent[0].missing);

    // A second checkout of the same repository, while the first still
    // exists, is its own project.
    let clone = fx.root.with_file_name("example-clone");
    git(
        moved.parent().unwrap(),
        &[
            "clone",
            "-q",
            moved.to_str().unwrap(),
            clone.to_str().unwrap(),
        ],
    );
    let second = fx.engine.open_project(&clone).unwrap();
    assert_ne!(second.id(), project_id);
    assert_eq!(fx.engine.recent_projects().unwrap().len(), 2);
}

#[test]
fn relink_and_forget() {
    let fx = Fixture::new();
    fx.write("a.md", "a\n");
    let project = fx.open();
    let project_id = project.id().to_string();
    let id = file_id(&project, "a.md");

    // No git, so the move can't be detected automatically.
    let moved = fx.root.with_file_name("elsewhere");
    fs::rename(&fx.root, &moved).unwrap();
    assert!(fx.engine.recent_projects().unwrap()[0].missing);

    let relinked = fx.engine.relink_project(&project_id, &moved).unwrap();
    assert_eq!(relinked.id(), project_id);
    assert_eq!(relinked.history(id).unwrap().len(), 1);

    fx.engine.forget_project(&project_id).unwrap();
    assert!(fx.engine.recent_projects().unwrap().is_empty());
    assert_eq!(fs::read_to_string(moved.join("a.md")).unwrap(), "a\n");
}

#[test]
fn single_file_projects() {
    let fx = Fixture::new();
    fx.write("notes.md", "notes\n");
    fx.write("other.md", "other\n");

    let project = fx.engine.open_project(&fx.root.join("notes.md")).unwrap();
    let state = project.state().unwrap();
    assert_eq!(state.kind, ProjectKind::File);
    assert_eq!(state.name, "notes.md");
    assert_eq!(state.files.len(), 1);
    assert_eq!(state.files[0].rel_path, "notes.md");

    fx.write("other.md", "changed\n");
    assert!(project.reconcile(&[]).unwrap().is_empty());

    assert!(fx.engine.open_project(&fx.root.join("missing.md")).is_err());
    fx.write("code.rs", "");
    assert!(fx.engine.open_project(&fx.root.join("code.rs")).is_err());
}

#[test]
fn settings_persist() {
    let fx = Fixture::new();
    fx.engine.set_setting("reading.font", "serif").unwrap();
    assert_eq!(
        fx.engine.setting("reading.font").unwrap().as_deref(),
        Some("serif")
    );
    assert_eq!(fx.engine.settings().unwrap().len(), 1);
}

#[test]
fn watcher_reports_external_writes_and_new_folders() {
    let fx = Fixture::new();
    fx.init_git();
    fx.write("a.md", "one\n");
    fx.commit_all("Initial");
    let project = fx.open();

    let (tx, rx) = std::sync::mpsc::channel::<Batch>();
    let mut watcher = ProjectWatcher::start(
        Targets {
            root: fx.root.clone(),
            single_file: None,
            dirs: project.watch_dirs().unwrap(),
            git_dirs: vec![fx.root.join(".git")],
        },
        move |batch| {
            let _ = tx.send(batch);
        },
    )
    .unwrap();
    let wait = std::time::Duration::from_secs(5);
    // Let the platform watcher settle before making changes.
    std::thread::sleep(std::time::Duration::from_millis(200));

    fx.write("a.md", "one\ntwo\n");
    let batch = rx.recv_timeout(wait).expect("a batch for the write");
    assert_eq!(batch.paths, vec![fx.root.join("a.md")]);
    let changes = project.reconcile(&batch.paths).unwrap();
    assert_eq!(changes.len(), 1);

    // A new folder triggers a rescan; once watched, files in it are seen.
    fs::create_dir(fx.root.join("plans")).unwrap();
    let batch = rx.recv_timeout(wait).expect("a batch for the new folder");
    assert!(batch.rescan);
    watcher.sync_dirs(&project.watch_dirs().unwrap());
    fx.write("plans/next.md", "# Next\n");
    let batch = rx.recv_timeout(wait).expect("a batch for the new file");
    assert_eq!(batch.paths, vec![fx.root.join("plans/next.md")]);

    // A commit moves a ref.
    fx.commit_all("Second");
    let mut saw_git = false;
    while let Ok(batch) = rx.recv_timeout(std::time::Duration::from_secs(2)) {
        saw_git |= batch.git;
    }
    assert!(saw_git, "the commit should be noticed");
}
