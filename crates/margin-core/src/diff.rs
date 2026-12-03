//! Diffs between two versions of a document.
//!
//! v0 starts with the summary numbers the unread banner needs. The redline
//! and side-by-side views (M2) build on the same line → word refinement.

use similar::{ChangeTag, DiffOp, TextDiff};

use crate::model::DiffStats;

/// Count changed regions and changed words between two versions.
///
/// A "change" is a maximal run of adjacent modified lines — what a reviewer
/// would step through with next/previous. Words are counted from a word-level
/// diff inside each changed region, so re-wrapping a paragraph doesn't count
/// every word in it.
pub fn stats(old: &str, new: &str) -> DiffStats {
    let lines = TextDiff::from_lines(old, new);
    let old_lines: Vec<&str> = old.split_inclusive('\n').collect();
    let new_lines: Vec<&str> = new.split_inclusive('\n').collect();

    let mut changes = 0;
    let mut words_added = 0;
    let mut words_removed = 0;
    let mut in_change = false;

    for op in lines.ops() {
        if let DiffOp::Equal { .. } = op {
            in_change = false;
            continue;
        }
        if !in_change {
            changes += 1;
            in_change = true;
        }
        let old_part = old_lines[op.old_range()].concat();
        let new_part = new_lines[op.new_range()].concat();
        let words = TextDiff::from_words(old_part.as_str(), new_part.as_str());
        for change in words.iter_all_changes() {
            if change.value().trim().is_empty() {
                continue;
            }
            match change.tag() {
                ChangeTag::Insert => words_added += 1,
                ChangeTag::Delete => words_removed += 1,
                ChangeTag::Equal => {}
            }
        }
    }

    DiffStats {
        changes,
        words_added,
        words_removed,
    }
}

/// How alike two documents are, from 0.0 (nothing shared) to 1.0 (identical).
/// Used to recognise a file that was renamed and edited in one step.
pub fn similarity(a: &str, b: &str) -> f32 {
    TextDiff::from_lines(a, b).ratio()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identical_has_no_changes() {
        let s = stats("# A\n\ntext\n", "# A\n\ntext\n");
        assert_eq!((s.changes, s.words_added, s.words_removed), (0, 0, 0));
    }

    #[test]
    fn counts_regions_and_words() {
        let old = "# Title\n\nNo change for current users.\n\n## Open\n\n- one\n";
        let new = "# Title\n\nNo change for existing users.\n\n## Open\n\n- one\n- two more\n";
        let s = stats(old, new);
        assert_eq!(s.changes, 2);
        assert_eq!(s.words_added, 4, "existing, -, two, more");
        assert_eq!(s.words_removed, 1, "current");
    }

    #[test]
    fn new_file_is_one_change() {
        let s = stats("", "# New\n\nHello there\n");
        assert_eq!(s.changes, 1);
        assert_eq!(s.words_removed, 0);
        assert!(s.words_added >= 3);
    }

    #[test]
    fn similarity_bounds() {
        assert_eq!(similarity("a\nb\n", "a\nb\n"), 1.0);
        assert!(similarity("a\nb\nc\nd\n", "a\nb\nc\nx\n") > 0.5);
        assert!(similarity("a\nb\n", "x\ny\n") < 0.1);
    }
}
