//! Reviewing: diffs between points, attribution of each change, the
//! timeline, and keep / revert / restore.

mod common;

use common::*;
use margin_core::{AuthorKind, HunkRef, Point, TimelineEntry};

const BASE: &str = "# Spec\n\n## Goals\n\n- one\n- two\n\n## Open\n\n- first question\n";

fn hunk_ref(h: &margin_core::Hunk) -> HunkRef {
    HunkRef {
        old_start: h.old_start,
        old_lines: h.old_lines,
        new_start: h.new_start,
        new_lines: h.new_lines,
    }
}

/// A project whose file was edited by someone else, then you, then someone
/// else again since it was last read.
fn reviewed() -> (Fixture, margin_core::Project, i64) {
    let fx = Fixture::new();
    fx.write("spec.md", BASE);
    let project = fx.open();
    let id = file_id(&project, "spec.md");
    let path = fx.root.join("spec.md");

    // External: adds a question.
    fx.write(
        "spec.md",
        &BASE.replace(
            "- first question\n",
            "- first question\n- second question\n",
        ),
    );
    project.reconcile(std::slice::from_ref(&path)).unwrap();
    // You: change a goal.
    let doc = project.read_file(id).unwrap();
    saved(
        project
            .save_file(
                id,
                &doc.content.replace("- two", "- two, revised"),
                &doc.hash,
            )
            .unwrap(),
    );
    // External: retitles.
    let now = fx.read("spec.md");
    fx.write("spec.md", &now.replace("# Spec", "# Auth spec"));
    project.reconcile(&[path]).unwrap();
    (fx, project, id)
}

#[test]
fn each_change_is_attributed_to_whoever_made_it() {
    let (_fx, project, id) = reviewed();
    let diff = project.diff(id, &Point::LastRead, &Point::Now).unwrap();

    assert_eq!(diff.old, BASE);
    assert!(diff.can_keep && diff.can_revert);
    assert_eq!(diff.stats.changes, 3);
    let summary: Vec<_> = diff
        .hunks
        .iter()
        .map(|h| (h.section.as_deref(), h.author.as_ref().map(|a| a.kind)))
        .collect();
    assert_eq!(
        summary,
        [
            (Some("Auth spec"), Some(AuthorKind::External)),
            (Some("Goals"), Some(AuthorKind::User)),
            (Some("Open"), Some(AuthorKind::External)),
        ]
    );
    // The two external changes came from different turns.
    let turn = |i: usize| diff.hunks[i].author.as_ref().unwrap().turn_id;
    assert_ne!(turn(0), turn(2));
    assert_eq!(
        (diff.hunks[1].words_added, diff.hunks[1].words_removed),
        (2, 1)
    );
}

#[test]
fn any_two_points_can_be_compared() {
    let (_fx, project, id) = reviewed();
    let revisions = project.revisions(id).unwrap(); // newest first
    let (newest, you, first_external) = (&revisions[0], &revisions[1], &revisions[2]);

    // One turn on its own.
    let diff = project
        .diff(
            id,
            &Point::Revision {
                id: first_external.id,
            },
            &Point::Revision { id: you.id },
        )
        .unwrap();
    assert_eq!(diff.hunks.len(), 1);
    assert_eq!(
        diff.hunks[0].author.as_ref().unwrap().kind,
        AuthorKind::User
    );
    assert!(!diff.can_keep && !diff.can_revert);

    // Backwards: still a diff, but there is no "who" in reverse.
    let diff = project
        .diff(
            id,
            &Point::Now,
            &Point::Revision {
                id: first_external.id,
            },
        )
        .unwrap();
    assert_eq!(diff.hunks.len(), 2);
    assert!(diff.hunks.iter().all(|h| h.author.is_none()));

    // Identical points.
    let diff = project
        .diff(id, &Point::Revision { id: newest.id }, &Point::Now)
        .unwrap();
    assert!(diff.hunks.is_empty());

    assert_eq!(
        project
            .content_at(
                id,
                &Point::Revision {
                    id: revisions[3].id
                }
            )
            .unwrap(),
        BASE
    );
}

#[test]
fn keeping_changes_one_at_a_time_reads_the_file() {
    let (_fx, project, id) = reviewed();
    let diff = project.diff(id, &Point::LastRead, &Point::Now).unwrap();

    // Keep the middle change (yours). The other two stay unread.
    let diff = project.keep_change(id, hunk_ref(&diff.hunks[1])).unwrap();
    assert_eq!(diff.hunks.len(), 2);
    assert!(
        diff.old.contains("- two, revised"),
        "the kept change joined the baseline"
    );
    assert!(diff.old.starts_with("# Spec"), "the others did not");
    let unread = project.read_file(id).unwrap().unread.expect("still unread");
    assert_eq!(unread.changes, 2);
    // Attribution still holds against the moved baseline.
    assert!(diff
        .hunks
        .iter()
        .all(|h| h.author.as_ref().unwrap().kind == AuthorKind::External));

    // A change that is no longer in the diff can't be kept again.
    let gone = HunkRef {
        old_start: 5,
        old_lines: 1,
        new_start: 5,
        new_lines: 1,
    };
    assert!(project.keep_change(id, gone).is_err());

    let diff = project.keep_change(id, hunk_ref(&diff.hunks[0])).unwrap();
    assert_eq!(diff.hunks.len(), 1);
    let diff = project.keep_change(id, hunk_ref(&diff.hunks[0])).unwrap();
    assert!(diff.hunks.is_empty());
    assert!(project.read_file(id).unwrap().unread.is_none());
    assert!(!project.state().unwrap().files[0].unread);
}

#[test]
fn reverting_a_change_is_an_edit_of_yours() {
    let (fx, project, id) = reviewed();
    let diff = project.diff(id, &Point::LastRead, &Point::Now).unwrap();
    let before = project.revisions(id).unwrap().len();

    // Undo the retitle.
    let diff = project
        .revert_change(id, &Point::LastRead, hunk_ref(&diff.hunks[0]))
        .unwrap();

    assert!(fx.read("spec.md").starts_with("# Spec\n"));
    assert!(
        fx.read("spec.md").contains("- second question"),
        "other changes untouched"
    );
    assert_eq!(diff.hunks.len(), 2);
    let revisions = project.revisions(id).unwrap();
    assert_eq!(revisions.len(), before + 1);
    assert_eq!(revisions[0].author_kind, AuthorKind::User);
    assert!(
        project.read_file(id).unwrap().unread.is_some(),
        "the rest is still unread"
    );
}

#[test]
fn reverting_preserves_line_endings() {
    let fx = Fixture::new();
    fx.write("spec.md", "one\r\ntwo\r\nthree\r\n");
    let project = fx.open();
    let id = file_id(&project, "spec.md");
    fx.write("spec.md", "one\r\nTWO\r\nthree\r\nfour\r\n");
    project.reconcile(&[fx.root.join("spec.md")]).unwrap();

    let diff = project.diff(id, &Point::LastRead, &Point::Now).unwrap();
    assert_eq!(diff.hunks.len(), 2);
    project
        .revert_change(id, &Point::LastRead, hunk_ref(&diff.hunks[0]))
        .unwrap();
    assert_eq!(fx.read("spec.md"), "one\r\ntwo\r\nthree\r\nfour\r\n");
}

#[test]
fn a_stale_revert_is_refused() {
    let (fx, project, id) = reviewed();
    let diff = project.diff(id, &Point::LastRead, &Point::Now).unwrap();
    let seen = hunk_ref(&diff.hunks[2]);

    // The file moves on before the user clicks Revert.
    let now = fx.read("spec.md");
    fx.write("spec.md", &format!("New first line\n\n{now}"));

    assert!(project.revert_change(id, &Point::LastRead, seen).is_err());
    assert!(
        fx.read("spec.md").starts_with("New first line"),
        "nothing was written"
    );
}

#[test]
fn restoring_a_version_keeps_what_it_replaced() {
    let (fx, project, id) = reviewed();
    let revisions = project.revisions(id).unwrap();
    let original = revisions.last().unwrap();
    let replaced = fx.read("spec.md");

    let doc = project
        .restore(id, &Point::Revision { id: original.id })
        .unwrap();

    assert_eq!(doc.content, BASE);
    assert_eq!(fx.read("spec.md"), BASE);
    assert_eq!(doc.revision.author_kind, AuthorKind::User);
    assert!(doc.unread.is_none(), "back to exactly what was last read");
    let previous = project.revisions(id).unwrap()[1].id;
    assert_eq!(
        project
            .content_at(id, &Point::Revision { id: previous })
            .unwrap(),
        replaced
    );
}

#[test]
fn timeline_lists_turns_with_what_they_changed() {
    let (_fx, project, id) = reviewed();
    let timeline = project.timeline(id).unwrap();

    assert_eq!(timeline.revision_count, 4);
    let turns: Vec<_> = timeline
        .entries
        .iter()
        .map(|e| match e {
            TimelineEntry::Turn(t) => t,
            TimelineEntry::Commit(_) => panic!("no git here"),
        })
        .collect();
    assert_eq!(turns.len(), 4);

    let kinds: Vec<_> = turns.iter().map(|t| (t.author_kind, t.baseline)).collect();
    assert_eq!(
        kinds,
        [
            (AuthorKind::External, false),
            (AuthorKind::User, false),
            (AuthorKind::External, false),
            (AuthorKind::External, true),
        ]
    );
    assert_eq!(turns[0].sections, ["Auth spec"]);
    assert_eq!(turns[1].sections, ["Goals"]);
    assert_eq!((turns[1].words_added, turns[1].words_removed), (2, 1));
    assert_eq!(turns[2].sections, ["Open"]);
    assert_eq!(turns[1].parent_rev, Some(turns[2].last_rev));
    assert_eq!(timeline.read_rev, Some(turns[3].last_rev));
    assert_eq!(timeline.current_rev, turns[0].last_rev);
}

#[test]
fn consecutive_saves_are_one_turn() {
    let fx = Fixture::new();
    fx.write("spec.md", BASE);
    let project = fx.open();
    let id = file_id(&project, "spec.md");
    let mut doc = project.read_file(id).unwrap();
    for word in ["alpha", "beta", "gamma"] {
        let content = format!("{}\n{word}\n", doc.content);
        saved(project.save_file(id, &content, &doc.hash).unwrap());
        doc = project.read_file(id).unwrap();
    }

    let timeline = project.timeline(id).unwrap();
    assert_eq!(timeline.entries.len(), 2);
    let TimelineEntry::Turn(turn) = &timeline.entries[0] else {
        panic!()
    };
    assert_eq!(turn.revisions, 3);
    assert_eq!(turn.author_kind, AuthorKind::User);
    assert_eq!(turn.words_added, 3);
}

#[test]
fn first_seen_as_committed_is_that_commit() {
    let fx = Fixture::new();
    fx.init_git();
    fx.write("spec.md", "v1\n");
    fx.commit_all("Add spec skeleton");
    fx.write("spec.md", "v1\nv2\n");
    fx.commit_all("Draft the spec");
    let project = fx.open();
    let id = file_id(&project, "spec.md");
    fx.write("spec.md", "v1\nv2\nmore\n");
    project.reconcile(&[fx.root.join("spec.md")]).unwrap();

    let timeline = project.timeline(id).unwrap();
    let newest_commit = timeline.entries.iter().find_map(|e| match e {
        TimelineEntry::Commit(c) => Some(c.id.clone()),
        _ => None,
    });
    assert_eq!(timeline.baseline_commit, newest_commit);

    // First seen with changes that were never committed: it stands alone.
    let fx = Fixture::new();
    fx.init_git();
    fx.write("spec.md", "v1\n");
    fx.commit_all("Add spec skeleton");
    fx.write("spec.md", "v1\nuncommitted\n");
    let project = fx.open();
    let id = file_id(&project, "spec.md");
    assert_eq!(project.timeline(id).unwrap().baseline_commit, None);

    // No repository: nothing to match.
    let fx = Fixture::new();
    fx.write("spec.md", "v1\n");
    let project = fx.open();
    let id = file_id(&project, "spec.md");
    assert_eq!(project.timeline(id).unwrap().baseline_commit, None);
}

#[test]
fn commits_appear_in_the_timeline_and_can_be_compared() {
    let fx = Fixture::new();
    fx.init_git();
    fx.write("spec.md", "v1\n");
    fx.write("other.md", "x\n");
    fx.commit_all("Add spec skeleton");
    fx.write("other.md", "y\n");
    fx.commit_all("Unrelated");
    fx.write("spec.md", "v1\nv2\n");
    fx.commit_all("Draft the spec\n\nCo-Authored-By: Claude <noreply@anthropic.com>");
    let project = fx.open();
    let id = file_id(&project, "spec.md");
    fx.write("spec.md", "v1\nv2\nuncommitted\n");
    project.reconcile(&[fx.root.join("spec.md")]).unwrap();

    let timeline = project.timeline(id).unwrap();
    let commits: Vec<_> = timeline
        .entries
        .iter()
        .filter_map(|e| match e {
            TimelineEntry::Commit(c) => Some(c),
            _ => None,
        })
        .collect();
    let summaries: Vec<_> = commits.iter().map(|c| c.summary.as_str()).collect();
    assert_eq!(
        summaries,
        ["Draft the spec", "Add spec skeleton"],
        "only commits touching the file"
    );
    assert!(commits[0].ai_assisted && !commits[1].ai_assisted);
    assert_eq!(commits[0].author, "Sam Rivera");

    let since_first = project
        .diff(
            id,
            &Point::Commit {
                id: commits[1].id.clone(),
            },
            &Point::Now,
        )
        .unwrap();
    assert_eq!(since_first.old, "v1\n");
    assert_eq!(since_first.hunks.len(), 1);
    assert_eq!(since_first.hunks[0].new_lines, 2);
    assert!(
        since_first.hunks[0].author.is_none(),
        "not along Margin's own history"
    );
    assert!(since_first.can_revert && !since_first.can_keep);
    assert_eq!(
        since_first.from.commit.as_ref().unwrap().summary,
        "Add spec skeleton"
    );

    // What one commit changed: the file just before it, against it.
    let changed_by = |commit: &str| {
        project
            .diff(
                id,
                &Point::BeforeCommit { id: commit.into() },
                &Point::Commit { id: commit.into() },
            )
            .unwrap()
    };
    let draft = changed_by(&commits[0].id);
    // Its parent is the unrelated commit, where the file was still "v1".
    assert_eq!(
        (draft.old.as_str(), draft.new.as_str()),
        ("v1\n", "v1\nv2\n")
    );
    assert_eq!(
        draft.from.commit.as_ref().unwrap().summary,
        "Draft the spec"
    );
    // The commit that added the file is compared against nothing.
    let added = changed_by(&commits[1].id);
    assert_eq!((added.old.as_str(), added.new.as_str()), ("", "v1\n"));
    assert!(project
        .diff(id, &Point::BeforeCommit { id: "0".repeat(40) }, &Point::Now)
        .is_err());
}

#[test]
fn project_timeline_spans_files_and_searches_changed_text() {
    let fx = Fixture::new();
    fx.write("a.md", "alpha\n");
    fx.write("b.md", "bravo\n");
    let project = fx.open();
    fx.write("a.md", "alpha\nthe quick brown fox\n");
    project.reconcile(&[]).unwrap();
    fx.write("b.md", "bravo\nlazy dog\n");
    project.reconcile(&[]).unwrap();

    let turns = project.project_timeline(50, None).unwrap();
    assert_eq!(turns.len(), 4);
    assert_eq!(turns[0].rel_path, "b.md");
    assert_eq!(turns[1].rel_path, "a.md");
    assert!(turns[2].baseline && turns[3].baseline);

    let found = project
        .project_timeline(50, Some("  Quick BROWN "))
        .unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].rel_path, "a.md");
    assert!(project
        .project_timeline(50, Some("nowhere"))
        .unwrap()
        .is_empty());
}

#[test]
fn read_markers_survive_the_schema_upgrade_path() {
    // Kept content is stored with the marker; reopening the engine (which
    // re-runs migrations) must leave it as it was.
    let (fx, project, id) = reviewed();
    let diff = project.diff(id, &Point::LastRead, &Point::Now).unwrap();
    project.keep_change(id, hunk_ref(&diff.hunks[1])).unwrap();
    drop(project);

    let project = fx.open();
    let diff = project.diff(id, &Point::LastRead, &Point::Now).unwrap();
    assert_eq!(diff.hunks.len(), 2);
}

#[test]
fn undoing_every_unread_change_reads_the_file() {
    let fx = Fixture::new();
    fx.write("spec.md", BASE);
    let project = fx.open();
    let id = file_id(&project, "spec.md");
    fx.write("spec.md", &BASE.replace("- one", "- uno"));
    project.reconcile(&[fx.root.join("spec.md")]).unwrap();

    // Whoever changed it changes it back.
    fx.write("spec.md", BASE);
    project.reconcile(&[fx.root.join("spec.md")]).unwrap();

    assert!(project.read_file(id).unwrap().unread.is_none());
    let timeline = project.timeline(id).unwrap();
    assert_eq!(
        timeline.read_rev,
        Some(timeline.current_rev),
        "nothing pending after the marker"
    );
    assert_eq!(timeline.revision_count, 3);
}
