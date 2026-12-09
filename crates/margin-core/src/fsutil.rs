//! Filesystem helpers. The one that matters is [`write_atomic`].

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::error::{Error, IoContext, Result};

/// Read a file as UTF-8 text, byte-for-byte (no newline or BOM normalisation).
pub fn read_utf8(path: &Path) -> Result<String> {
    let bytes = fs::read(path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => Error::NotFound(path.to_path_buf()),
        _ => Error::io(path, e),
    })?;
    String::from_utf8(bytes).map_err(|_| Error::NotUtf8(path.to_path_buf()))
}

/// Replace `target`'s content with `content` without ever creating another
/// file in `target`'s directory.
///
/// The usual "write a sibling temp file, then rename" trick would briefly put
/// a second file in the user's project folder, where their agent, their
/// watcher or a crash could find it. Instead the temp file lives in `scratch`
/// (Margin's own data directory) and is renamed over the target, which is
/// atomic whenever both are on the same volume — the common case, since both
/// usually live under the home directory.
///
/// When a rename can't be used (different volume, or the target has several
/// hard links that a rename would silently break) the content is written in
/// place and fsynced. That isn't atomic, but every earlier version of the file
/// is in the snapshot store, so a torn write is recoverable.
pub fn write_atomic(target: &Path, content: &[u8], scratch: &Path) -> Result<()> {
    // Write through symlinks rather than replacing the link with a file.
    let target: PathBuf = fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf());
    let existing = fs::metadata(&target).ok();

    if existing.as_ref().is_some_and(has_multiple_links) {
        return write_in_place(&target, content);
    }

    fs::create_dir_all(scratch).at(scratch)?;
    let tmp = scratch.join(format!("save-{}.tmp", uuid::Uuid::new_v4().simple()));
    let staged = (|| -> Result<()> {
        let mut f = File::create(&tmp).at(&tmp)?;
        f.write_all(content).at(&tmp)?;
        if let Some(meta) = &existing {
            // Keep the file's mode; a fresh temp file would reset it.
            let _ = f.set_permissions(meta.permissions());
        }
        f.sync_all().at(&tmp)
    })();
    if let Err(e) = staged {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }

    match fs::rename(&tmp, &target) {
        Ok(()) => {
            sync_parent_dir(&target);
            Ok(())
        }
        Err(_) => {
            // Most likely a cross-volume rename. Fall back rather than fail.
            let _ = fs::remove_file(&tmp);
            write_in_place(&target, content)
        }
    }
}

fn write_in_place(target: &Path, content: &[u8]) -> Result<()> {
    let mut f = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(target)
        .at(target)?;
    f.write_all(content).at(target)?;
    f.sync_all().at(target)
}

#[cfg(unix)]
fn has_multiple_links(meta: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    meta.nlink() > 1
}

#[cfg(not(unix))]
fn has_multiple_links(_meta: &fs::Metadata) -> bool {
    false
}

/// Make the rename durable. Opening a directory read-only and fsyncing it
/// writes nothing into it.
#[cfg(unix)]
fn sync_parent_dir(target: &Path) {
    if let Some(dir) = target.parent() {
        if let Ok(d) = File::open(dir) {
            let _ = d.sync_all();
        }
    }
}

#[cfg(not(unix))]
fn sync_parent_dir(_target: &Path) {}

/// `/Users/sam/code/example` → `~/code/example`.
pub fn display_path(path: &Path) -> String {
    display_path_in(path, dirs::home_dir().as_deref())
}

/// [`display_path`], for a home folder that isn't necessarily this user's.
pub fn display_path_in(path: &Path, home: Option<&Path>) -> String {
    if let Some(home) = home {
        if let Ok(rest) = path.strip_prefix(home) {
            if rest.as_os_str().is_empty() {
                return "~".to_string();
            }
            return format!("~/{}", to_slash(rest));
        }
    }
    path.display().to_string()
}

/// A relative path as a `/`-separated string, the form stored in the database.
pub fn to_slash(path: &Path) -> String {
    path.components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

/// Modification time in nanoseconds and size, used to skip unchanged files.
pub fn stat_key(meta: &fs::Metadata) -> (i64, i64) {
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as i64)
        .unwrap_or(0);
    (mtime, meta.len() as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entries(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        v.sort();
        v
    }

    #[test]
    fn write_replaces_content_and_leaves_no_siblings() {
        let project = tempfile::tempdir().unwrap();
        let scratch = tempfile::tempdir().unwrap();
        let target = project.path().join("spec.md");
        fs::write(&target, "old").unwrap();

        write_atomic(&target, b"new content\r\n", scratch.path()).unwrap();

        assert_eq!(fs::read(&target).unwrap(), b"new content\r\n");
        assert_eq!(entries(project.path()), vec!["spec.md"]);
        assert!(entries(scratch.path()).is_empty(), "temp file cleaned up");
    }

    #[cfg(unix)]
    #[test]
    fn write_keeps_mode_and_follows_symlinks() {
        use std::os::unix::fs::PermissionsExt;
        let project = tempfile::tempdir().unwrap();
        let scratch = tempfile::tempdir().unwrap();
        let real = project.path().join("real.md");
        let link = project.path().join("link.md");
        fs::write(&real, "old").unwrap();
        fs::set_permissions(&real, fs::Permissions::from_mode(0o640)).unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();

        write_atomic(&link, b"new", scratch.path()).unwrap();

        assert!(fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(fs::read(&real).unwrap(), b"new");
        assert_eq!(
            fs::metadata(&real).unwrap().permissions().mode() & 0o777,
            0o640
        );
    }

    #[cfg(unix)]
    #[test]
    fn write_preserves_hard_links() {
        let project = tempfile::tempdir().unwrap();
        let scratch = tempfile::tempdir().unwrap();
        let a = project.path().join("a.md");
        let b = project.path().join("b.md");
        fs::write(&a, "old").unwrap();
        fs::hard_link(&a, &b).unwrap();

        write_atomic(&a, b"new", scratch.path()).unwrap();

        assert_eq!(
            fs::read(&b).unwrap(),
            b"new",
            "the other link sees the write"
        );
    }

    #[test]
    fn read_utf8_reports_bad_encoding() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("latin1.md");
        fs::write(&p, [0x63, 0x61, 0x66, 0xE9]).unwrap();
        assert!(matches!(read_utf8(&p), Err(Error::NotUtf8(_))));
        assert!(matches!(
            read_utf8(&dir.path().join("nope.md")),
            Err(Error::NotFound(_))
        ));
    }
}
