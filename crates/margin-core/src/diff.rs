//! Diffs between two versions of a document.
//!
//! Everything is built on line hunks: maximal runs of changed lines, which is
//! what a reviewer steps through, keeps or reverts. Word-level detail inside
//! a hunk is presentation and is worked out by whoever draws it; here words
//! are only counted.

use similar::{Algorithm, ChangeTag, DiffOp, TextDiff};

use crate::model::DiffStats;

/// Split into lines the way the editor does: `\n`, `\r\n` and a lone `\r`
/// each end a line. Every slice keeps its terminator, so concatenating the
/// result gives back `text` exactly, and line `n` here is line `n` there.
pub fn lines(text: &str) -> Vec<&str> {
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut start = 0;
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\n' => {
                out.push(&text[start..=i]);
                start = i + 1;
            }
            b'\r' => {
                if bytes.get(i + 1) == Some(&b'\n') {
                    i += 1;
                }
                out.push(&text[start..=i]);
                start = i + 1;
            }
            _ => {}
        }
        i += 1;
    }
    if start < text.len() {
        out.push(&text[start..]);
    }
    out
}

fn without_terminator(line: &str) -> &str {
    line.trim_end_matches(['\n', '\r'])
}

/// The line ending most lines in `lines` use; `\n` if there is no evidence.
fn prevailing_eol(lines: &[&str]) -> &'static str {
    let (mut lf, mut crlf, mut cr) = (0, 0, 0);
    for line in lines {
        if line.ends_with("\r\n") {
            crlf += 1;
        } else if line.ends_with('\n') {
            lf += 1;
        } else if line.ends_with('\r') {
            cr += 1;
        }
    }
    if crlf > lf && crlf >= cr {
        "\r\n"
    } else if cr > lf && cr > crlf {
        "\r"
    } else {
        "\n"
    }
}

/// A run of adjacent changed lines. Ranges are in lines, half-open, against
/// the old and the new document; either may be empty (a pure insertion or
/// deletion).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LineHunk {
    pub old_start: usize,
    pub old_lines: usize,
    pub new_start: usize,
    pub new_lines: usize,
}

impl LineHunk {
    pub fn old_range(&self) -> std::ops::Range<usize> {
        self.old_start..self.old_start + self.old_lines
    }

    pub fn new_range(&self) -> std::ops::Range<usize> {
        self.new_start..self.new_start + self.new_lines
    }
}

/// Line hunks between two already-split documents.
///
/// Lines compare without their terminators: a file whose line endings were
/// converted hasn't changed as far as a reader is concerned, and a final line
/// gaining a newline shouldn't show up as an edit to that line.
pub fn line_hunks(old: &[&str], new: &[&str]) -> Vec<LineHunk> {
    let old_keys: Vec<&str> = old.iter().map(|l| without_terminator(l)).collect();
    let new_keys: Vec<&str> = new.iter().map(|l| without_terminator(l)).collect();
    let mut hunks: Vec<LineHunk> = Vec::new();
    for op in similar::capture_diff_slices(Algorithm::Myers, &old_keys, &new_keys) {
        if let DiffOp::Equal { .. } = op {
            continue;
        }
        let (old_range, new_range) = (op.old_range(), op.new_range());
        match hunks.last_mut() {
            // Adjacent operations (a delete followed by an insert) are one
            // change to the reader.
            Some(last)
                if last.old_range().end == old_range.start
                    && last.new_range().end == new_range.start =>
            {
                last.old_lines += old_range.len();
                last.new_lines += new_range.len();
            }
            _ => hunks.push(LineHunk {
                old_start: old_range.start,
                old_lines: old_range.len(),
                new_start: new_range.start,
                new_lines: new_range.len(),
            }),
        }
    }
    hunks
}

/// Words added and removed inside one hunk, from a word-level diff, so that
/// re-wrapping a paragraph doesn't count every word in it.
pub fn hunk_words(old: &[&str], new: &[&str], hunk: &LineHunk) -> (usize, usize) {
    let old_part = old[hunk.old_range()].concat();
    let new_part = new[hunk.new_range()].concat();
    let words = TextDiff::from_words(old_part.as_str(), new_part.as_str());
    let (mut added, mut removed) = (0, 0);
    for change in words.iter_all_changes() {
        if change.value().trim().is_empty() {
            continue;
        }
        match change.tag() {
            ChangeTag::Insert => added += 1,
            ChangeTag::Delete => removed += 1,
            ChangeTag::Equal => {}
        }
    }
    (added, removed)
}

/// Count changed regions and changed words between two versions.
pub fn stats(old: &str, new: &str) -> DiffStats {
    let (old, new) = (lines(old), lines(new));
    let hunks = line_hunks(&old, &new);
    let mut stats = DiffStats {
        changes: hunks.len(),
        words_added: 0,
        words_removed: 0,
    };
    for hunk in &hunks {
        let (added, removed) = hunk_words(&old, &new, hunk);
        stats.words_added += added;
        stats.words_removed += removed;
    }
    stats
}

/// Replace `range` of `target` with `replacement`, keeping lines apart: if the
/// replacement's last line has no terminator but more lines follow, it gets
/// the document's prevailing one.
fn splice(target: &[&str], range: std::ops::Range<usize>, replacement: &[&str]) -> String {
    let mut out = String::new();
    out.extend(target[..range.start].iter().copied());
    out.extend(replacement.iter().copied());
    let rest = &target[range.end..];
    if !rest.is_empty()
        && replacement
            .last()
            .is_some_and(|l| !l.ends_with(['\n', '\r']))
    {
        out.push_str(prevailing_eol(target));
    }
    out.extend(rest.iter().copied());
    out
}

/// The old document with one hunk's change applied — what "keep this change"
/// makes the reader's baseline.
pub fn apply_hunk(old: &[&str], new: &[&str], hunk: &LineHunk) -> String {
    splice(old, hunk.old_range(), &new[hunk.new_range()])
}

/// The new document with one hunk's change undone.
pub fn revert_hunk(old: &[&str], new: &[&str], hunk: &LineHunk) -> String {
    splice(new, hunk.new_range(), &old[hunk.old_range()])
}

/// What a line inside the frontmatter block is said to be in.
pub const FRONTMATTER: &str = "frontmatter";

/// Longer than this and it isn't frontmatter, whatever it opens with.
const FRONTMATTER_LIMIT: usize = 64 * 1024;

/// How many of `lines` are YAML frontmatter, fences included; 0 if there is
/// none. It counts when the very first line is `---`, a later line is `---`
/// too, and the line after the opening one isn't blank, so a document that
/// merely starts with a horizontal rule is left alone.
///
/// The editor applies the same rule (`src/lib/markdown/frontmatter.ts`);
/// change them together.
pub fn frontmatter_lines(lines: &[&str]) -> usize {
    let line = |i: usize| without_terminator(lines[i]);
    if lines.len() < 2 || line(0) != "---" {
        return 0;
    }
    if line(1) != "---" && line(1).trim().is_empty() {
        return 0;
    }
    let mut bytes = lines[0].len();
    for i in 1..lines.len() {
        // The fence has to end within the limit, as it does for the editor.
        if bytes + line(i).len() > FRONTMATTER_LIMIT {
            return 0;
        }
        if line(i) == "---" {
            return i + 1;
        }
        bytes += lines[i].len();
    }
    0
}

/// The heading each line sits under: `sections(lines)[i]` is the text of the
/// nearest ATX heading at or above line `i`, if any. Fenced code is skipped so
/// a `# comment` in a shell snippet isn't taken for a heading.
pub fn sections(lines: &[&str]) -> Vec<Option<String>> {
    let mut out = Vec::with_capacity(lines.len());
    let mut current: Option<String> = None;
    let mut fence: Option<(char, usize)> = None;
    // Frontmatter is YAML, where `#` starts a comment, not a heading.
    let frontmatter = frontmatter_lines(lines);
    out.resize(frontmatter, Some(FRONTMATTER.to_string()));
    for line in &lines[frontmatter..] {
        let trimmed = without_terminator(line).trim_start();
        let fence_run = |ch: char| trimmed.chars().take_while(|c| *c == ch).count();
        let run = fence_run('`').max(fence_run('~'));
        if let Some((ch, len)) = fence {
            if run >= len && trimmed.starts_with(ch) && trimmed.trim_end().chars().all(|c| c == ch)
            {
                fence = None;
            }
        } else if run >= 3 {
            fence = Some((trimmed.chars().next().unwrap_or('`'), run));
        } else {
            let hashes = trimmed.chars().take_while(|c| *c == '#').count();
            let rest = &trimmed[hashes..];
            if (1..=6).contains(&hashes) && (rest.is_empty() || rest.starts_with([' ', '\t'])) {
                let title = rest.trim().trim_end_matches('#').trim();
                if !title.is_empty() {
                    current = Some(title.to_string());
                }
            }
        }
        out.push(current.clone());
    }
    out
}

/// How alike two documents are, from 0.0 (nothing shared) to 1.0 (identical).
/// Used to recognise a file that was renamed and edited in one step.
pub fn similarity(a: &str, b: &str) -> f32 {
    TextDiff::from_lines(a, b).ratio()
}

/// Where each line of a document came from, tracked across a sequence of
/// versions. This is a small blame: it answers "which revision made this
/// change" for the hunks of a diff that spans several revisions.
pub struct Blame<'a, Id: Copy + Ord> {
    lines: Vec<&'a str>,
    /// For each current line: the base line it is, or the version that wrote it.
    origin: Vec<Origin<Id>>,
    /// For each base line that has been removed: the version that removed it.
    removed_by: Vec<Option<Id>>,
}

#[derive(Clone, Copy)]
enum Origin<Id> {
    Base(usize),
    Version(Id),
}

impl<'a, Id: Copy + Ord> Blame<'a, Id> {
    pub fn new(base: &'a str) -> Self {
        let lines = lines(base);
        Blame {
            origin: (0..lines.len()).map(Origin::Base).collect(),
            removed_by: vec![None; lines.len()],
            lines,
        }
    }

    /// Advance to the next version of the document.
    pub fn step(&mut self, id: Id, content: &'a str) {
        let next = lines(content);
        let mut origin = Vec::with_capacity(next.len());
        let mut old_pos = 0;
        for hunk in line_hunks(&self.lines, &next) {
            origin.extend_from_slice(&self.origin[old_pos..hunk.old_start]);
            for removed in &self.origin[hunk.old_range()] {
                if let Origin::Base(i) = removed {
                    self.removed_by[*i] = Some(id);
                }
            }
            origin.extend(std::iter::repeat_n(Origin::Version(id), hunk.new_lines));
            old_pos = hunk.old_range().end;
        }
        origin.extend_from_slice(&self.origin[old_pos..]);
        debug_assert_eq!(origin.len(), next.len());
        // A base line that comes back (deleted, then restored by a later
        // version) is new text as far as the bookkeeping goes; that's fine,
        // since a diff against the base won't show it as a change.
        self.lines = next;
        self.origin = origin;
    }

    /// The latest version responsible for a hunk of the base → current diff:
    /// whoever wrote its new lines or removed its old ones.
    pub fn author_of(&self, hunk: &LineHunk) -> Option<Id> {
        let wrote = self
            .origin
            .get(hunk.new_range())
            .into_iter()
            .flatten()
            .filter_map(|o| match o {
                Origin::Version(id) => Some(*id),
                Origin::Base(_) => None,
            });
        let removed = self
            .removed_by
            .get(hunk.old_range())
            .into_iter()
            .flatten()
            .filter_map(|id| *id);
        wrote.chain(removed).max()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_split_like_the_editor_and_rejoin_exactly() {
        for text in ["", "a", "a\n", "a\r\nb\rc\n\nd", "\r\r\n\n", "x\r"] {
            assert_eq!(lines(text).concat(), text);
        }
        assert_eq!(lines("a\r\nb\rc\n\nd"), ["a\r\n", "b\r", "c\n", "\n", "d"]);
        assert_eq!(lines("a\n"), ["a\n"]);
        assert!(lines("").is_empty());
    }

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
    fn line_ending_changes_are_not_edits() {
        assert_eq!(stats("a\nb\n", "a\r\nb\r\n").changes, 0);
        assert_eq!(stats("a\nb", "a\nb\n").changes, 0);
    }

    #[test]
    fn replace_is_one_hunk() {
        let old = lines("a\nb\nc\n");
        let new = lines("a\nB1\nB2\nc\n");
        assert_eq!(
            line_hunks(&old, &new),
            [LineHunk {
                old_start: 1,
                old_lines: 1,
                new_start: 1,
                new_lines: 2
            }]
        );
    }

    #[test]
    fn keep_and_revert_one_hunk_at_a_time() {
        let old_text = "one\r\ntwo\r\nthree\r\nfour\r\n";
        let new_text = "one\r\nTWO\r\nthree\r\nfour\r\nfive\r\n";
        let (old, new) = (lines(old_text), lines(new_text));
        let hunks = line_hunks(&old, &new);
        assert_eq!(hunks.len(), 2);

        assert_eq!(
            apply_hunk(&old, &new, &hunks[0]),
            "one\r\nTWO\r\nthree\r\nfour\r\n"
        );
        assert_eq!(
            apply_hunk(&old, &new, &hunks[1]),
            "one\r\ntwo\r\nthree\r\nfour\r\nfive\r\n"
        );
        assert_eq!(
            revert_hunk(&old, &new, &hunks[0]),
            "one\r\ntwo\r\nthree\r\nfour\r\nfive\r\n"
        );
        assert_eq!(
            revert_hunk(&old, &new, &hunks[1]),
            "one\r\nTWO\r\nthree\r\nfour\r\n"
        );

        // Keeping every hunk, one after another, arrives at the new text.
        let mut base = old_text.to_string();
        loop {
            let base_lines = lines(&base);
            let Some(hunk) = line_hunks(&base_lines, &new).first().copied() else {
                break;
            };
            base = apply_hunk(&base_lines, &new, &hunk);
        }
        assert_eq!(base, new_text);
    }

    #[test]
    fn splicing_never_glues_two_lines_together() {
        // The old file ended without a newline; the new one grew past it.
        let old = lines("a\nlast");
        let new = lines("a\nLAST\nmore\n");
        let hunks = line_hunks(&old, &new);
        let partial = LineHunk {
            old_start: 1,
            old_lines: 1,
            new_start: 1,
            new_lines: 1,
        };
        assert_eq!(hunks.len(), 1);
        assert_eq!(revert_hunk(&old, &new, &partial), "a\nlast\nmore\n");
    }

    #[test]
    fn sections_follow_headings_but_not_code() {
        let text =
            "intro\n# Title\n\n## Goals ##\ntext\n```sh\n# not a heading\n```\nmore\n### Deep\n";
        let lines = lines(text);
        let s = sections(&lines);
        let at =
            |needle: &str| s[lines.iter().position(|l| l.starts_with(needle)).unwrap()].as_deref();
        assert_eq!(at("intro"), None);
        assert_eq!(at("# Title"), Some("Title"));
        assert_eq!(at("text"), Some("Goals"));
        assert_eq!(at("# not"), Some("Goals"));
        assert_eq!(at("more"), Some("Goals"));
        assert_eq!(at("### Deep"), Some("Deep"));
    }

    #[test]
    fn frontmatter_is_found_only_when_it_is_closed() {
        let count = |text: &str| frontmatter_lines(&lines(text));
        assert_eq!(count("---\nname: x\n---\n# T\n"), 3);
        assert_eq!(count("---\n---\n# T\n"), 2);
        assert_eq!(count("---\na: 1\n---"), 3);
        assert_eq!(count("---\r\na: 1\r\n---\r\n# T\r\n"), 3);
        assert_eq!(count("---\na: 1\n\nb: 2\n---\n"), 5);
        // No frontmatter, unclosed, or only a document that opens with a rule.
        assert_eq!(count("# T\n\ntext\n"), 0);
        assert_eq!(count("---\nname: x\n\n# T\n"), 0);
        assert_eq!(count("---\n\n# T\n\ntext\n\n---\n"), 0);
        assert_eq!(count("\n---\na: 1\n---\n"), 0);
        assert_eq!(count("----\na: 1\n----\n"), 0);
        assert_eq!(count("--- \na: 1\n---\n"), 0);
        assert_eq!(count("---"), 0);
        assert_eq!(count(&format!("---\n{}---\n", "a: 1\n".repeat(20_000))), 0);
    }

    #[test]
    fn sections_do_not_read_frontmatter_as_markdown() {
        let text = "---\nname: x\n# a YAML comment\n---\nintro\n# Title\ntext\n";
        let lines = lines(text);
        let s = sections(&lines);
        let at =
            |needle: &str| s[lines.iter().position(|l| l.starts_with(needle)).unwrap()].as_deref();
        assert_eq!(at("name"), Some(FRONTMATTER));
        assert_eq!(at("# a YAML"), Some(FRONTMATTER));
        assert_eq!(at("intro"), None);
        assert_eq!(at("text"), Some("Title"));
    }

    #[test]
    fn blame_attributes_each_hunk_to_its_latest_author() {
        let base = "title\nalpha\nbeta\ngamma\ndelta\n";
        let v1 = "title\nALPHA\nbeta\ngamma\ndelta\n"; // 1 edits alpha
        let v2 = "title\nALPHA\nbeta\ngamma\ndelta\nepsilon\n"; // 2 appends
        let v3 = "title\nALPHA\ngamma\ndelta\nepsilon\n"; // 3 deletes beta
        let v4 = "title\nALPHA!\ngamma\ndelta\nepsilon\n"; // 4 re-edits alpha

        let mut blame = Blame::new(base);
        for (id, content) in [(1, v1), (2, v2), (3, v3), (4, v4)] {
            blame.step(id, content);
        }
        let (old, new) = (lines(base), lines(v4));
        let authors: Vec<_> = line_hunks(&old, &new)
            .iter()
            .map(|h| blame.author_of(h))
            .collect();
        // alpha+beta form one hunk (edit then delete, adjacent): latest is 4.
        // The appended line is 2's.
        assert_eq!(authors, [Some(4), Some(2)]);

        let mut only_delete = Blame::new(base);
        only_delete.step(7, "title\nalpha\ngamma\ndelta\n");
        let new = lines("title\nalpha\ngamma\ndelta\n");
        let hunks = line_hunks(&old, &new);
        assert_eq!(only_delete.author_of(&hunks[0]), Some(7));
    }

    #[test]
    fn similarity_bounds() {
        assert_eq!(similarity("a\nb\n", "a\nb\n"), 1.0);
        assert!(similarity("a\nb\nc\nd\n", "a\nb\nc\nx\n") > 0.5);
        assert!(similarity("a\nb\n", "x\ny\n") < 0.1);
    }
}
