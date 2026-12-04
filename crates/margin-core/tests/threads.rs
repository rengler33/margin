//! Comment threads: storage and the counts that surface in the sidebar.

mod common;

use common::*;
use margin_core::{AuthorKind, NewThread, ThreadKind, ThreadStatus};

fn about(quote: &str, offset: i64, kind: ThreadKind, body: &str) -> NewThread {
    NewThread {
        kind,
        quote: quote.into(),
        prefix: "before ".into(),
        suffix: " after".into(),
        offset_hint: offset,
        body: body.into(),
    }
}

#[test]
fn threads_live_with_their_file_and_leave_the_repo_alone() {
    let fx = Fixture::new();
    fx.write("spec.md", "# Spec\n\nTokens expire after 15 minutes.\n");
    fx.write("other.md", "x\n");
    let project = fx.open();
    let id = file_id(&project, "spec.md");
    let before = tree(&fx.root);

    let later = project
        .create_thread(
            id,
            about(
                "15 minutes",
                28,
                ThreadKind::ChangeRequest,
                "  Make it configurable.  ",
            ),
        )
        .unwrap();
    let earlier = project
        .create_thread(
            id,
            about("Tokens", 8, ThreadKind::Question, "Access or refresh?"),
        )
        .unwrap();

    assert_eq!(later.status, ThreadStatus::Open);
    assert_eq!(later.comments.len(), 1);
    assert_eq!(later.comments[0].body, "Make it configurable.", "trimmed");
    assert_eq!(later.comments[0].author_kind, AuthorKind::User);
    assert!(later.created_rev.is_some());

    // Listed in document order, not creation order.
    let threads = project.threads(id).unwrap();
    assert_eq!(
        threads.iter().map(|t| t.id).collect::<Vec<_>>(),
        [earlier.id, later.id]
    );
    assert_eq!(threads[1].quote, "15 minutes");
    assert_eq!(threads[1].kind, ThreadKind::ChangeRequest);

    let state = project.state().unwrap();
    let count = |rel: &str| {
        state
            .files
            .iter()
            .find(|f| f.rel_path == rel)
            .unwrap()
            .open_threads
    };
    assert_eq!((count("spec.md"), count("other.md")), (2, 0));
    assert_eq!(
        tree(&fx.root),
        before,
        "comments never touch the project folder"
    );
}

#[test]
fn reply_resolve_reopen_delete() {
    let fx = Fixture::new();
    fx.write("spec.md", "Some text here.\n");
    let project = fx.open();
    let id = file_id(&project, "spec.md");
    let thread = project
        .create_thread(id, about("text", 5, ThreadKind::Note, "Check this."))
        .unwrap();

    let thread = project.reply(thread.id, "Checked.").unwrap();
    assert_eq!(thread.comments.len(), 2);

    let thread = project
        .set_thread_status(thread.id, ThreadStatus::Resolved)
        .unwrap();
    assert_eq!(thread.status, ThreadStatus::Resolved);
    assert_eq!(project.state().unwrap().files[0].open_threads, 0);
    assert_eq!(
        project.threads(id).unwrap().len(),
        1,
        "resolved threads are kept"
    );

    // Replying to a resolved thread reopens it.
    let thread = project.reply(thread.id, "Actually…").unwrap();
    assert_eq!(thread.status, ThreadStatus::Open);
    assert_eq!(project.state().unwrap().files[0].open_threads, 1);

    project.delete_thread(thread.id).unwrap();
    assert!(project.threads(id).unwrap().is_empty());
    assert!(project.reply(thread.id, "gone").is_err());
}

#[test]
fn empty_comments_are_refused() {
    let fx = Fixture::new();
    fx.write("spec.md", "Some text here.\n");
    let project = fx.open();
    let id = file_id(&project, "spec.md");

    assert!(project
        .create_thread(id, about("text", 5, ThreadKind::Note, "   "))
        .is_err());
    assert!(project
        .create_thread(id, about("", 5, ThreadKind::Note, "hi"))
        .is_err());
    let thread = project
        .create_thread(id, about("text", 5, ThreadKind::Note, "hi"))
        .unwrap();
    assert!(project.reply(thread.id, "\n").is_err());
}

#[test]
fn anchors_are_remembered_per_file() {
    let fx = Fixture::new();
    fx.write("a.md", "alpha beta\n");
    fx.write("b.md", "gamma\n");
    let project = fx.open();
    let (a, b) = (file_id(&project, "a.md"), file_id(&project, "b.md"));
    let on_a = project
        .create_thread(a, about("beta", 6, ThreadKind::Question, "?"))
        .unwrap();
    let on_b = project
        .create_thread(b, about("gamma", 0, ThreadKind::Question, "?"))
        .unwrap();

    // The second pair names a thread on another file and must be ignored.
    project
        .remember_anchors(a, &[(on_a.id, 42), (on_b.id, 99)])
        .unwrap();

    assert_eq!(project.threads(a).unwrap()[0].offset_hint, 42);
    assert_eq!(project.threads(b).unwrap()[0].offset_hint, 0);
}

#[test]
fn threads_follow_a_renamed_file_and_survive_reopening() {
    let fx = Fixture::new();
    fx.write("old.md", "# Title\n\nA paragraph worth commenting on.\n");
    let project = fx.open();
    let id = file_id(&project, "old.md");
    project
        .create_thread(id, about("paragraph", 11, ThreadKind::Question, "Why?"))
        .unwrap();

    std::fs::rename(fx.root.join("old.md"), fx.root.join("new.md")).unwrap();
    drop(project);
    let project = fx.open();

    assert_eq!(file_id(&project, "new.md"), id);
    assert_eq!(project.threads(id).unwrap().len(), 1);
}
