//! End-to-end tests of the engine against real folders and real git repos.

mod common;

use std::fs;

use common::*;
use margin_core::watch::{Batch, ProjectWatcher, Targets};
use margin_core::{AuthorKind, FileChangeKind, GitStatus, ProjectKind, RecentFile, SaveOutcome};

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
    assert_eq!(project.revisions(id).unwrap().len(), 2);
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
    assert_eq!(project.revisions(id).unwrap().len(), 2);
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
        .revisions(id)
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
    assert_eq!(project.revisions(id).unwrap().len(), 2);

    // Deleted, then back at the same path: same file, same history.
    fs::remove_file(fx.root.join("specs/limits.md")).unwrap();
    let changes = project.reconcile(&[]).unwrap();
    assert_eq!(changes[0].kind, FileChangeKind::Deleted);
    assert_eq!(project.state().unwrap().files.len(), 1);

    fx.write("specs/limits.md", "completely different now\n");
    let changes = project.reconcile(&[]).unwrap();
    assert_eq!(changes[0].kind, FileChangeKind::Created);
    assert_eq!(changes[0].file_id, id);
    assert_eq!(project.revisions(id).unwrap().len(), 3);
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
    assert_eq!(project.revisions(id).unwrap().len(), 3);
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
    assert_eq!(
        reopened.revisions(id).unwrap().len(),
        2,
        "history came along"
    );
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
    assert_eq!(relinked.revisions(id).unwrap().len(), 1);

    fx.engine.forget_project(&project_id).unwrap();
    assert!(fx.engine.recent_projects().unwrap().is_empty());
    assert_eq!(fs::read_to_string(moved.join("a.md")).unwrap(), "a\n");
}

#[test]
fn a_file_knows_where_it_is_on_disk() {
    let fx = Fixture::new();
    fx.write("specs/auth.md", "# Auth\n");
    let project = fx.open();
    let id = file_id(&project, "specs/auth.md");
    assert_eq!(
        project.file_path(id).unwrap(),
        project.root().join("specs").join("auth.md")
    );
    assert!(project.file_path(id + 100).is_err(), "not one of its files");
}

#[test]
fn the_project_lists_the_files_that_are_not_markdown() {
    let fx = Fixture::new();
    fx.write("README.md", "# Example\n");
    fx.write("docs/plan.xlsx", "cells\n");
    fx.write("src/api/main.rs", "fn main() {}\n");
    fx.write("build/out/report.pdf", "built\n");
    fx.write("node_modules/pkg/index.js", "pkg\n");
    fx.write(".DS_Store", "finder\n");
    fx.write(".gitignore", "build/\n");
    let project = fx.open();

    let state = project.state().unwrap();
    assert_eq!(
        state.other_files,
        [".gitignore", "docs/plan.xlsx", "src/api/main.rs"],
        "not what .gitignore hides, nor Finder's own files"
    );
    let paths: Vec<_> = state.files.iter().map(|f| f.rel_path.as_str()).collect();
    assert_eq!(paths, ["README.md"], "and they are not among the markdown");
    assert_eq!(state.revision_count, 1, "nothing is recorded for them");

    // One that appears later is there after the next look at the disk, and
    // one that goes is gone.
    fx.write("docs/diagram.png", "pixels\n");
    fs::remove_file(fx.root.join("src/api/main.rs")).unwrap();
    project.reconcile(&[]).unwrap();
    assert_eq!(
        project.state().unwrap().other_files,
        [".gitignore", "docs/diagram.png", "docs/plan.xlsx"]
    );

    // A folder takes them with it when it moves.
    project.move_folder("docs", "src").unwrap();
    assert_eq!(
        project.state().unwrap().other_files,
        [".gitignore", "src/docs/diagram.png", "src/docs/plan.xlsx"]
    );
}

#[test]
fn only_a_listed_file_can_be_handed_to_its_application() {
    let fx = Fixture::new();
    fx.write("README.md", "# Example\n");
    fx.write("docs/plan.xlsx", "cells\n");
    fx.write("build/report.pdf", "built\n");
    fx.write(".gitignore", "build/\n");
    let project = fx.open();

    assert_eq!(
        project.other_file_path("docs/plan.xlsx").unwrap(),
        project.root().join("docs").join("plan.xlsx")
    );
    assert!(
        project.other_file_path("README.md").is_err(),
        "markdown opens in Margin"
    );
    assert!(
        project.other_file_path("build/report.pdf").is_err(),
        "hidden by .gitignore"
    );
    assert!(project.other_file_path("docs").is_err(), "a folder");
    assert!(project.other_file_path("docs/gone.pdf").is_err());
    assert!(
        project.other_file_path("../outside.txt").is_err(),
        "outside the project"
    );
    assert!(project.other_file_path("/etc/hosts").is_err());
}

#[test]
fn the_project_lists_every_folder_it_looks_in() {
    let fx = Fixture::new();
    fx.write("README.md", "# Example\n");
    fx.write("docs/specs/auth.md", "# Auth\n");
    fx.write("src/api/main.rs", "fn main() {}\n");
    fx.write("build/out/report.md", "built\n");
    fx.write("node_modules/pkg/README.md", "pkg\n");
    fx.write(".gitignore", "build/\n");
    let project = fx.open();

    assert_eq!(
        project.state().unwrap().folders,
        ["docs", "docs/specs", "src", "src/api"],
        "with or without markdown, but not what .gitignore hides"
    );

    // One that appears later is there after the next look at the disk.
    fs::create_dir_all(fx.root.join("scripts/ci")).unwrap();
    project.reconcile(&[]).unwrap();
    assert_eq!(
        project.state().unwrap().folders,
        [
            "docs",
            "docs/specs",
            "scripts",
            "scripts/ci",
            "src",
            "src/api"
        ]
    );
}

#[test]
fn a_new_file_is_yours_read_and_markdown() {
    let fx = Fixture::new();
    fx.write("docs/auth.md", "# Auth\n");
    let project = fx.open();
    let before = tree(&fx.root);

    let doc = project.create_file("docs", " rollout plan ").unwrap();

    assert_eq!(doc.rel_path, "docs/rollout plan.md", "given .md");
    assert_eq!(doc.content, "");
    assert_eq!(doc.revision.author_kind, AuthorKind::User);
    assert!(doc.unread.is_none(), "you made it, so you've read it");
    assert_eq!(fx.read("docs/rollout plan.md"), "");

    let mut after = tree(&fx.root);
    after.retain(|path| !before.contains(path));
    assert_eq!(
        after,
        ["docs/rollout plan.md"],
        "the one file, and nothing else"
    );

    // The watcher's look at the disk finds nothing left to say about it.
    let changes = project
        .reconcile(&[fx.root.join("docs/rollout plan.md")])
        .unwrap();
    assert!(changes.is_empty());
    let state = project.state().unwrap();
    let entry = state
        .files
        .iter()
        .find(|f| f.rel_path == "docs/rollout plan.md")
        .unwrap();
    assert!(!entry.unread);
    assert_eq!(entry.last_author_kind, AuthorKind::User);
    assert_eq!(project.revisions(entry.id).unwrap().len(), 1);

    // A markdown extension typed is kept as typed; at the root, too.
    assert_eq!(
        project.create_file("", "NOTES.markdown").unwrap().rel_path,
        "NOTES.markdown"
    );
    assert_eq!(
        project.create_file("", "data.json").unwrap().rel_path,
        "data.json.md",
        "only ever markdown"
    );
}

#[test]
fn a_new_file_never_replaces_or_strays() {
    let fx = Fixture::new();
    fx.write("docs/auth.md", "# Auth\n");
    fx.write("build/keep.txt", "x\n");
    fx.write(".gitignore", "build/\ndrafts/\n*.wip.md\n");
    let outside = fx.root.parent().unwrap().join("elsewhere");
    fs::create_dir(&outside).unwrap();
    let project = fx.open();
    let before = tree(&fx.root);

    let taken = project.create_file("docs", "auth").unwrap_err().to_string();
    assert!(taken.contains("already"), "{taken}");
    assert_eq!(fx.read("docs/auth.md"), "# Auth\n", "left as it was");

    for name in ["", "  ", "a/b", "..", "a\\b"] {
        assert!(project.create_file("docs", name).is_err(), "{name:?}");
        assert!(project.create_folder("docs", name).is_err(), "{name:?}");
    }
    for folder in [
        "..",
        "../elsewhere",
        "docs/../..",
        "nowhere",
        "docs/auth.md",
    ] {
        assert!(project.create_file(folder, "x").is_err(), "{folder:?}");
        assert!(project.create_folder(folder, "x").is_err(), "{folder:?}");
    }
    assert!(project.create_file(outside.to_str().unwrap(), "x").is_err());

    // Where the project wouldn't list it, it isn't left behind.
    let hidden = project.create_file("", "plan.wip").unwrap_err().to_string();
    assert!(hidden.contains("hidden"), "{hidden}");
    assert!(project.create_folder("", "drafts").is_err());
    assert!(project.create_folder("", "node_modules").is_err());
    assert!(
        project.create_file("build", "x").is_err(),
        "not a folder it lists"
    );

    assert_eq!(tree(&fx.root), before, "none of that wrote anything");
    assert!(!outside.join("x.md").exists());
}

#[cfg(unix)]
#[test]
fn nothing_is_made_through_a_link_out_of_the_project() {
    let fx = Fixture::new();
    fx.write("README.md", "# Example\n");
    let outside = fx.root.parent().unwrap().join("elsewhere");
    fs::create_dir(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, fx.root.join("link")).unwrap();
    let project = fx.open();

    assert!(project.create_file("link", "x").is_err());
    assert!(project.create_folder("link", "x").is_err());
    let readme = file_id(&project, "README.md");
    assert!(project.move_file(readme, "link").is_err());
    assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);
}

#[test]
fn a_new_folder_is_listed_and_can_be_filled() {
    let fx = Fixture::new();
    fx.write("README.md", "# Example\n");
    let project = fx.open();

    assert_eq!(project.create_folder("", "docs").unwrap(), "docs");
    assert_eq!(
        project.create_folder("docs", "specs").unwrap(),
        "docs/specs"
    );
    assert!(fx.root.join("docs/specs").is_dir());
    assert_eq!(project.state().unwrap().folders, ["docs", "docs/specs"]);

    let taken = project.create_folder("", "docs").unwrap_err().to_string();
    assert!(taken.contains("already"), "{taken}");

    let doc = project.create_file("docs/specs", "auth.md").unwrap();
    assert_eq!(doc.rel_path, "docs/specs/auth.md");
}

#[test]
fn a_file_made_where_one_was_deleted_carries_its_history_on() {
    let fx = Fixture::new();
    fx.write("notes.md", "old notes\n");
    let project = fx.open();
    let id = file_id(&project, "notes.md");
    fs::remove_file(fx.root.join("notes.md")).unwrap();
    project.reconcile(&[]).unwrap();

    let doc = project.create_file("", "notes").unwrap();

    assert_eq!(doc.file_id, id);
    assert_eq!(doc.content, "");
    assert_eq!(doc.revision.author_kind, AuthorKind::User);
    assert!(doc.unread.is_none());
    assert_eq!(project.revisions(id).unwrap().len(), 2);
}

#[test]
fn a_moved_file_keeps_its_history_and_is_not_a_change() {
    let fx = Fixture::new();
    fx.write("notes.md", "# Notes\n");
    fx.write("docs/auth.md", "# Auth\n");
    let project = fx.open();
    let id = file_id(&project, "notes.md");
    fx.write("notes.md", "# Notes\n\nMore.\n");
    project.reconcile(&[]).unwrap();
    project.mark_read(id).unwrap();

    assert_eq!(project.move_file(id, "docs").unwrap(), "docs/notes.md");

    assert!(!fx.root.join("notes.md").exists());
    assert_eq!(fx.read("docs/notes.md"), "# Notes\n\nMore.\n");
    let doc = project.read_file(id).unwrap();
    assert_eq!(doc.rel_path, "docs/notes.md");
    assert!(doc.unread.is_none(), "still read");
    assert_eq!(project.revisions(id).unwrap().len(), 2, "history came too");
    assert!(
        project.reconcile(&[]).unwrap().is_empty(),
        "the watcher finds nothing to record"
    );
    let state = project.state().unwrap();
    let paths: Vec<_> = state.files.iter().map(|f| f.rel_path.as_str()).collect();
    assert_eq!(paths, ["docs/auth.md", "docs/notes.md"]);

    // And back to the top, where it was.
    assert_eq!(project.move_file(id, "").unwrap(), "notes.md");
    assert_eq!(project.read_file(id).unwrap().rel_path, "notes.md");
    // Into the folder it is already in: nothing happens.
    assert_eq!(project.move_file(id, "").unwrap(), "notes.md");
    assert_eq!(project.revisions(id).unwrap().len(), 2);
}

#[test]
fn a_moved_folder_takes_everything_in_it() {
    let fx = Fixture::new();
    fx.write("specs/auth.md", "# Auth\n");
    fx.write("specs/old/billing.md", "# Billing\n");
    fx.write("specs/diagram.png", "png");
    fx.write("docs/README.md", "# Docs\n");
    let project = fx.open();
    let auth = file_id(&project, "specs/auth.md");
    let billing = file_id(&project, "specs/old/billing.md");

    assert_eq!(project.move_folder("specs", "docs").unwrap(), "docs/specs");

    assert!(!fx.root.join("specs").exists());
    assert_eq!(
        fx.read("docs/specs/diagram.png"),
        "png",
        "not only markdown"
    );
    assert_eq!(
        project.read_file(auth).unwrap().rel_path,
        "docs/specs/auth.md"
    );
    assert_eq!(
        project.read_file(billing).unwrap().rel_path,
        "docs/specs/old/billing.md"
    );
    assert!(project.reconcile(&[]).unwrap().is_empty());
    assert_eq!(
        project.state().unwrap().folders,
        ["docs", "docs/specs", "docs/specs/old"]
    );

    // A folder can't go inside itself, or anything in it.
    for into in ["docs/specs", "docs/specs/old"] {
        let wrong = project.move_folder("docs/specs", into).unwrap_err();
        assert!(wrong.to_string().contains("itself"), "{wrong}");
    }
    assert!(project.move_folder("", "docs").is_err());
    assert!(fx.root.join("docs/specs/old/billing.md").exists());
}

#[test]
fn a_file_moved_to_the_trash_leaves_the_list_and_keeps_its_history() {
    let fx = Fixture::new();
    fx.write("notes.md", "# Notes\n");
    fx.write("docs/auth.md", "# Auth\n");
    let project = fx.open();
    let id = file_id(&project, "notes.md");
    let trash = fx.root.with_file_name("trash");
    fs::create_dir(&trash).unwrap();
    let to_trash = |path: &std::path::Path| fs::rename(path, trash.join(path.file_name().unwrap()));

    project.trash_file(id, to_trash).unwrap();

    assert!(!fx.root.join("notes.md").exists());
    assert_eq!(
        fs::read_to_string(trash.join("notes.md")).unwrap(),
        "# Notes\n"
    );
    assert!(
        project
            .reconcile(&[fx.root.join("notes.md")])
            .unwrap()
            .is_empty(),
        "the watcher finds nothing to record"
    );
    let state = project.state().unwrap();
    let paths: Vec<_> = state.files.iter().map(|f| f.rel_path.as_str()).collect();
    assert_eq!(paths, ["docs/auth.md"]);
    assert_eq!(project.revisions(id).unwrap().len(), 1, "history is kept");
    assert!(project.trash_file(id, to_trash).is_err(), "gone already");

    // If it can't be moved, it stays, listed.
    let auth = file_id(&project, "docs/auth.md");
    let refused = |_: &std::path::Path| Err(std::io::Error::other("the Trash is full"));
    let error = project.trash_file(auth, refused).unwrap_err().to_string();
    assert!(
        error.contains("auth.md") && error.contains("the Trash is full"),
        "{error}"
    );
    assert!(fx.root.join("docs/auth.md").exists());
    assert_eq!(project.state().unwrap().files.len(), 1);
}

#[test]
fn a_single_file_project_cant_trash_its_file() {
    let fx = Fixture::new();
    fx.write("solo.md", "# Solo\n");
    let project = fx.engine.open_project(&fx.root.join("solo.md")).unwrap();
    let id = file_id(&project, "solo.md");
    assert!(project.trash_file(id, |_| Ok(())).is_err());
    assert!(fx.root.join("solo.md").exists());
}

#[test]
fn a_move_never_replaces_or_strays() {
    let fx = Fixture::new();
    fx.write("notes.md", "top\n");
    fx.write("docs/notes.md", "inside\n");
    fx.write("specs/auth.md", "# Auth\n");
    fx.write("docs/specs/keep.txt", "x\n");
    fx.write("build/keep.txt", "x\n");
    fx.write("plans/a.wip.md", "hidden\n");
    fx.write("plans/b.md", "# B\n");
    fx.write(".gitignore", "build/\ndrafts/\n*.wip.md\n");
    fs::create_dir(fx.root.join("drafts")).unwrap();
    let outside = fx.root.parent().unwrap().join("elsewhere");
    fs::create_dir(&outside).unwrap();
    let project = fx.open();
    let notes = file_id(&project, "notes.md");
    let before = tree(&fx.root);

    let taken = project.move_file(notes, "docs").unwrap_err().to_string();
    assert!(taken.contains("already a “notes.md” in “docs”"), "{taken}");
    let taken = project
        .move_folder("specs", "docs")
        .unwrap_err()
        .to_string();
    assert!(taken.contains("already"), "{taken}");

    for into in ["..", "../elsewhere", "nowhere", "docs/notes.md"] {
        assert!(project.move_file(notes, into).is_err(), "{into:?}");
        assert!(project.move_folder("specs", into).is_err(), "{into:?}");
    }
    assert!(project.move_folder("..", "docs").is_err());
    assert!(project.move_folder("nowhere", "docs").is_err());

    // Where the project wouldn't list it, it isn't left.
    let hidden = project.move_file(notes, "drafts").unwrap_err().to_string();
    assert!(hidden.contains("hidden"), "{hidden}");
    assert!(project.move_folder("specs", "drafts").is_err());
    assert!(project.move_folder("specs", "build").is_err());

    assert_eq!(tree(&fx.root), before, "none of that moved anything");
    assert!(fs::read_dir(&outside).unwrap().next().is_none());
    assert_eq!(project.read_file(notes).unwrap().rel_path, "notes.md");

    // A folder that holds a file the project doesn't list moves with it.
    assert_eq!(project.move_folder("plans", "docs").unwrap(), "docs/plans");
    assert!(fx.root.join("docs/plans/a.wip.md").exists());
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
    assert!(
        state.folders.is_empty(),
        "the folder it is in isn't the project"
    );
    assert!(project.create_file("", "more").is_err());
    assert!(project.create_folder("", "more").is_err());
    assert!(project.move_file(state.files[0].id, "").is_err());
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

#[test]
fn recent_files_are_those_you_edited_anywhere_and_those_opened_alone() {
    let pause = || std::thread::sleep(std::time::Duration::from_millis(3));
    let fx = Fixture::new();
    fx.write("a.md", "a\n");
    fx.write("docs/b.md", "b\n");
    fx.write("c.md", "c\n");
    let project = fx.open();
    assert!(
        fx.engine.recent_files(10).unwrap().is_empty(),
        "opening a project edits nothing"
    );

    let edit = |rel: &str, text: &str| {
        let id = file_id(&project, rel);
        let doc = project.read_file(id).unwrap();
        saved(project.save_file(id, text, &doc.hash).unwrap());
    };
    edit("docs/b.md", "b2\n");
    pause();
    edit("a.md", "a2\n");
    pause();
    // Changed by something else: not an edit of yours.
    fx.write("c.md", "c2\n");
    project.reconcile(&[fx.root.join("c.md")]).unwrap();

    let names = |files: &[RecentFile]| files.iter().map(|f| f.name.clone()).collect::<Vec<_>>();
    let recent = fx.engine.recent_files(10).unwrap();
    assert_eq!(names(&recent), ["a.md", "b.md"]);
    assert_eq!(
        recent[1].path,
        fx.root.join("docs/b.md").display().to_string()
    );
    assert_eq!(recent[1].rel_path, "docs/b.md");
    assert_eq!(recent[1].project_id, project.id());
    assert_eq!(recent[1].project_path, fx.root.display().to_string());
    assert!(!recent[1].missing && !recent[1].unread);

    // A file opened on its own is recent though nothing was edited.
    pause();
    let loose = fx.root.with_file_name("loose");
    fs::create_dir(&loose).unwrap();
    write(&loose, "notes.md", "n\n");
    let single = fx.engine.open_project(&loose.join("notes.md")).unwrap();
    assert_eq!(
        names(&fx.engine.recent_files(10).unwrap()),
        ["notes.md", "a.md", "b.md"]
    );

    // Opened on its own too: listed once, as it was most recently.
    pause();
    let alone = fx.engine.open_project(&fx.root.join("a.md")).unwrap();
    let recent = fx.engine.recent_files(10).unwrap();
    assert_eq!(names(&recent), ["a.md", "notes.md", "b.md"]);
    assert_eq!(recent[0].project_id, alone.id());
    assert_eq!(recent[0].project_kind, ProjectKind::File);
    assert_eq!(fx.engine.recent_files(2).unwrap().len(), 2);

    // Deleted: gone. Moved, when opened on its own: offered for relinking.
    fs::remove_file(fx.root.join("docs/b.md")).unwrap();
    project.reconcile(&[fx.root.join("docs/b.md")]).unwrap();
    fs::rename(loose.join("notes.md"), loose.join("renamed.md")).unwrap();
    let recent = fx.engine.recent_files(10).unwrap();
    assert_eq!(names(&recent), ["a.md", "notes.md"]);
    assert!(recent[1].missing);
    assert_eq!(recent[1].project_id, single.id());
}

#[test]
fn a_project_removed_from_recents_keeps_its_history_and_comes_back_when_opened() {
    let fx = Fixture::new();
    fx.write("a.md", "a\n");
    let project = fx.open();
    let id = file_id(&project, "a.md");
    let doc = project.read_file(id).unwrap();
    saved(project.save_file(id, "a2\n", &doc.hash).unwrap());
    let project_id = project.id().to_string();
    // Recent files are in order of the millisecond they were edited or opened.
    std::thread::sleep(std::time::Duration::from_millis(3));
    let loose = fx.root.with_file_name("loose");
    fs::create_dir(&loose).unwrap();
    write(&loose, "notes.md", "n\n");
    fx.engine.open_project(&loose.join("notes.md")).unwrap();
    let projects = || {
        fx.engine
            .recent_projects()
            .unwrap()
            .into_iter()
            .map(|p| p.name)
            .collect::<Vec<_>>()
    };
    let files = || {
        fx.engine
            .recent_files(10)
            .unwrap()
            .into_iter()
            .map(|f| f.name)
            .collect::<Vec<_>>()
    };
    assert_eq!(projects(), ["notes.md", "example"]);
    assert_eq!(files(), ["notes.md", "a.md"]);

    fx.engine.remove_from_recents(&project_id).unwrap();
    assert_eq!(projects(), ["notes.md"]);
    assert_eq!(files(), ["notes.md"], "nor are its files recent");

    // Opened again: back, with its history.
    let reopened = fx.open();
    assert_eq!(reopened.id(), project_id);
    assert_eq!(reopened.revisions(id).unwrap().len(), 2);
    assert_eq!(projects(), ["example", "notes.md"]);
    assert_eq!(files(), ["notes.md", "a.md"]);

    assert!(fx.engine.remove_from_recents("no-such-project").is_err());
}

#[test]
fn a_file_removed_from_recents_comes_back_when_edited_or_opened_again() {
    let pause = || std::thread::sleep(std::time::Duration::from_millis(3));
    let fx = Fixture::new();
    fx.write("a.md", "a\n");
    fx.write("b.md", "b\n");
    let project = fx.open();
    let edit = |rel: &str, text: &str| {
        let id = file_id(&project, rel);
        let doc = project.read_file(id).unwrap();
        saved(project.save_file(id, text, &doc.hash).unwrap());
    };
    edit("a.md", "a2\n");
    edit("b.md", "b2\n");
    let loose = fx.root.with_file_name("loose");
    fs::create_dir(&loose).unwrap();
    write(&loose, "notes.md", "n\n");
    let single = fx.engine.open_project(&loose.join("notes.md")).unwrap();
    let names = || {
        fx.engine
            .recent_files(10)
            .unwrap()
            .into_iter()
            .map(|f| f.name)
            .collect::<Vec<_>>()
    };
    let path = |p: std::path::PathBuf| p.display().to_string();
    assert_eq!(names(), ["notes.md", "b.md", "a.md"]);

    pause();
    fx.engine
        .remove_recent_file(&path(fx.root.join("a.md")))
        .unwrap();
    assert_eq!(names(), ["notes.md", "b.md"]);
    // Opened on its own, it is that project's entry too: it leaves the
    // switcher's list as well.
    fx.engine
        .remove_recent_file(&path(loose.join("notes.md")))
        .unwrap();
    assert_eq!(names(), ["b.md"]);
    assert!(!fx
        .engine
        .recent_projects()
        .unwrap()
        .iter()
        .any(|p| p.id == single.id()));

    // Edited again, or opened again: back.
    pause();
    edit("a.md", "a3\n");
    assert_eq!(names(), ["a.md", "b.md"]);
    pause();
    fx.engine.open_project(&loose.join("notes.md")).unwrap();
    assert_eq!(names(), ["notes.md", "a.md", "b.md"]);

    // Listed for two projects: removed from both.
    pause();
    fx.engine.open_project(&fx.root.join("b.md")).unwrap();
    fx.engine
        .remove_recent_file(&path(fx.root.join("b.md")))
        .unwrap();
    assert_eq!(names(), ["notes.md", "a.md"]);

    assert!(fx.engine.remove_recent_file("/no/such/file.md").is_err());
}
