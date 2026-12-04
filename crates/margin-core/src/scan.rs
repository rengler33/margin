//! Finding the markdown files in a project.

use std::fs::Metadata;
use std::path::{Path, PathBuf};

use ignore::WalkBuilder;

use crate::error::{Error, Result};
use crate::fsutil::to_slash;

/// Directories that are never walked, whatever `.gitignore` says.
const ALWAYS_SKIP: &[&str] = &[".git", "node_modules"];

#[derive(Debug, Clone)]
pub struct ScannedFile {
    /// Relative to the project root, `/`-separated.
    pub rel_path: String,
    pub abs_path: PathBuf,
    pub meta: Metadata,
}

#[derive(Debug, Default)]
pub struct Scan {
    pub files: Vec<ScannedFile>,
    /// Every directory that was walked, root included. The watcher uses this
    /// on platforms without cheap recursive watching.
    pub dirs: Vec<PathBuf>,
}

/// `.md` and `.markdown`, case-insensitively.
pub fn is_markdown(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("md") || e.eq_ignore_ascii_case("markdown"))
}

/// Walk `root` for markdown files, respecting `.gitignore` (including parent
/// and global ignore files) whether or not `root` is inside a git repository.
/// Dotfolders such as `.claude/` and `.github/` are included; symlinks are not
/// followed.
pub fn scan_folder(root: &Path) -> Result<Scan> {
    if !root.is_dir() {
        return Err(Error::NotFound(root.to_path_buf()));
    }
    let mut scan = Scan::default();
    let walker = WalkBuilder::new(root)
        .hidden(false)
        .require_git(false)
        .follow_links(false)
        .filter_entry(|entry| {
            let is_dir = entry.file_type().is_some_and(|t| t.is_dir());
            !(is_dir
                && entry
                    .file_name()
                    .to_str()
                    .is_some_and(|name| ALWAYS_SKIP.contains(&name)))
        })
        .build();

    for entry in walker {
        // Unreadable directories and the like are skipped, not fatal.
        let Ok(entry) = entry else { continue };
        let Some(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() {
            scan.dirs.push(entry.path().to_path_buf());
            continue;
        }
        if !file_type.is_file() || !is_markdown(entry.path()) {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(root) else {
            continue;
        };
        let Ok(meta) = entry.metadata() else { continue };
        scan.files.push(ScannedFile {
            rel_path: to_slash(rel),
            abs_path: entry.path().to_path_buf(),
            meta,
        });
    }
    scan.files.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    Ok(scan)
}

/// The scan for a single-file project: just that file, if it still exists.
pub fn scan_single(dir: &Path, file_name: &str) -> Scan {
    let abs_path = dir.join(file_name);
    let files = match std::fs::metadata(&abs_path) {
        Ok(meta) if meta.is_file() => vec![ScannedFile {
            rel_path: file_name.to_string(),
            abs_path,
            meta,
        }],
        _ => Vec::new(),
    };
    Scan {
        files,
        dirs: vec![dir.to_path_buf()],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn touch(root: &Path, rel: &str) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, "x").unwrap();
    }

    fn rels(scan: &Scan) -> Vec<&str> {
        scan.files.iter().map(|f| f.rel_path.as_str()).collect()
    }

    #[test]
    fn finds_markdown_and_respects_gitignore_without_a_repo() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        touch(root, "README.md");
        touch(root, "specs/auth.md");
        touch(root, "specs/NOTES.MD");
        touch(root, "specs/notes.markdown");
        touch(root, "specs/code.rs");
        touch(root, ".claude/plan.md");
        touch(root, "node_modules/pkg/README.md");
        touch(root, ".git/description.md");
        touch(root, "build/out.md");
        touch(root, "specs/drafts/wip.md");
        fs::write(root.join(".gitignore"), "build/\n").unwrap();
        fs::write(root.join("specs/.gitignore"), "drafts/\n").unwrap();

        let scan = scan_folder(root).unwrap();
        assert_eq!(
            rels(&scan),
            vec![
                ".claude/plan.md",
                "README.md",
                "specs/NOTES.MD",
                "specs/auth.md",
                "specs/notes.markdown",
            ]
        );
        assert!(scan.dirs.contains(&root.to_path_buf()));
        assert!(scan.dirs.contains(&root.join("specs")));
        assert!(!scan.dirs.iter().any(|d| d.ends_with("node_modules")));
        assert!(!scan.dirs.iter().any(|d| d.ends_with("build")));
    }

    #[test]
    fn single_file_scan() {
        let dir = tempfile::tempdir().unwrap();
        touch(dir.path(), "a.md");
        touch(dir.path(), "b.md");
        assert_eq!(rels(&scan_single(dir.path(), "a.md")), vec!["a.md"]);
        assert!(scan_single(dir.path(), "gone.md").files.is_empty());
    }
}
