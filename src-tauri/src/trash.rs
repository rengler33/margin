//! Moving a file to the Trash (the Recycle Bin on Windows), where it can be
//! put back from. Where that is, and how, is the OS's to say.

use std::io;
use std::path::Path;

/// What each platform calls it, in a menu.
pub const LABEL: &str = if cfg!(windows) {
    "Delete"
} else {
    "Move to Trash"
};

pub fn trash(path: &Path) -> io::Result<()> {
    imp::trash(path)
}

#[cfg(target_os = "macos")]
mod imp {
    use std::io;
    use std::path::Path;

    use objc2_foundation::{NSFileManager, NSString, NSURL};

    /// Finder's own: the file can be put back from the Trash.
    pub fn trash(path: &Path) -> io::Result<()> {
        let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
        NSFileManager::defaultManager()
            .trashItemAtURL_resultingItemURL_error(&url, None)
            .map_err(|e| io::Error::other(e.localizedDescription().to_string()))
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
mod imp {
    use std::io;
    use std::path::{Path, PathBuf};

    pub fn trash(path: &Path) -> io::Result<()> {
        let data = std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| {
                std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share"))
            })
            .ok_or_else(|| io::Error::other("there is no home folder"))?;
        let now = super::freedesktop::now();
        match super::freedesktop::trash_into(path, &data.join("Trash"), &now) {
            // On another disk: that disk's own Trash, at its top.
            Err(e) if super::freedesktop::other_disk(&e) => {
                let top = super::freedesktop::mount_top(path)?;
                // SAFETY: getuid has no failure mode and touches no memory.
                let uid = unsafe { libc::getuid() };
                super::freedesktop::trash_into(path, &top.join(format!(".Trash-{uid}")), &now)
            }
            other => other,
        }
    }
}

#[cfg(windows)]
mod imp {
    use std::io;
    use std::os::windows::process::CommandExt;
    use std::path::Path;
    use std::process::Command;

    /// Through .NET, which sends it to the Recycle Bin as Explorer does.
    pub fn trash(path: &Path) -> io::Result<()> {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let out = Command::new("powershell")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Add-Type -AssemblyName Microsoft.VisualBasic; \
                 [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile(\
                 $env:MARGIN_TRASH, 'OnlyErrorDialogs', 'SendToRecycleBin')",
            ])
            .env("MARGIN_TRASH", path)
            .creation_flags(CREATE_NO_WINDOW)
            .output()?;
        if out.status.success() {
            Ok(())
        } else {
            Err(io::Error::other(
                String::from_utf8_lossy(&out.stderr).trim().to_string(),
            ))
        }
    }
}

/// Puts a file in your real Trash, so only when asked:
/// `cargo test -p margin --lib trash::real -- --ignored`.
#[cfg(all(test, target_os = "macos"))]
mod real {
    #[test]
    #[ignore]
    fn a_file_goes_to_the_trash() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("margin-trash-check.md");
        std::fs::write(&file, "Margin checking it can move a file to the Trash.\n").unwrap();
        super::trash(&file).unwrap();
        assert!(!file.exists());
        assert!(super::trash(&file).is_err(), "nothing left to trash");
    }
}

/// The freedesktop.org Trash, which Linux desktops share: the file goes in
/// `files/`, and a note of where it came from in `info/`, so it can be put
/// back. Compiled on every Unix so it is tested on a Mac too.
#[cfg(unix)]
mod freedesktop {
    use std::fs::{self, OpenOptions};
    use std::io::{self, Write};
    use std::os::unix::ffi::OsStrExt;
    use std::path::{Path, PathBuf};

    /// Move `path` into the Trash at `trash`. `deleted` is the local time,
    /// as `YYYY-MM-DDThh:mm:ss`.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub fn trash_into(path: &Path, trash: &Path, deleted: &str) -> io::Result<()> {
        let files = trash.join("files");
        let info = trash.join("info");
        fs::create_dir_all(&files)?;
        fs::create_dir_all(&info)?;
        let name = path
            .file_name()
            .ok_or_else(|| io::Error::other("it has no name"))?
            .to_string_lossy()
            .into_owned();
        let (stem, ext) = match name.rsplit_once('.') {
            Some((stem, ext)) if !stem.is_empty() => (stem.to_string(), format!(".{ext}")),
            _ => (name.clone(), String::new()),
        };
        // Claim a name by making its info file, which no other trashing can
        // then take; a file already in the Trash by that name keeps it.
        for n in 1.. {
            let candidate = if n == 1 {
                name.clone()
            } else {
                format!("{stem}.{n}{ext}")
            };
            let note = info.join(format!("{candidate}.trashinfo"));
            let mut claimed = match OpenOptions::new().write(true).create_new(true).open(&note) {
                Ok(file) => file,
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            };
            if files.join(&candidate).exists() {
                let _ = fs::remove_file(&note);
                continue;
            }
            let written = write!(
                claimed,
                "[Trash Info]\nPath={}\nDeletionDate={deleted}\n",
                escape(path)
            );
            let moved = written.and_then(|_| fs::rename(path, files.join(&candidate)));
            if let Err(e) = moved {
                let _ = fs::remove_file(&note);
                return Err(e);
            }
            return Ok(());
        }
        unreachable!()
    }

    /// The file is on a different disk from the Trash it was moved to.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub fn other_disk(e: &io::Error) -> bool {
        e.raw_os_error() == Some(libc::EXDEV)
    }

    /// The top of the disk `path` is on: the last folder above it that is
    /// still on the same device.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub fn mount_top(path: &Path) -> io::Result<PathBuf> {
        use std::os::unix::fs::MetadataExt;
        let device = fs::metadata(path)?.dev();
        let mut top = path.parent().unwrap_or(path).to_path_buf();
        while let Some(parent) = top.parent() {
            if fs::metadata(parent)?.dev() != device {
                break;
            }
            top = parent.to_path_buf();
        }
        Ok(top)
    }

    /// The path as the spec writes it: URL-escaped, but for `/`.
    fn escape(path: &Path) -> String {
        let mut out = String::new();
        for &b in path.as_os_str().as_bytes() {
            if b.is_ascii_alphanumeric() || b"/-_.~".contains(&b) {
                out.push(b as char);
            } else {
                out.push_str(&format!("%{b:02X}"));
            }
        }
        out
    }

    /// The local time now, as the spec's DeletionDate wants it.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub fn now() -> String {
        // SAFETY: `time` and `localtime_r` only write to the values given.
        unsafe {
            let now = libc::time(std::ptr::null_mut());
            let mut tm: libc::tm = std::mem::zeroed();
            libc::localtime_r(&now, &mut tm);
            format!(
                "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}",
                tm.tm_year + 1900,
                tm.tm_mon + 1,
                tm.tm_mday,
                tm.tm_hour,
                tm.tm_min,
                tm.tm_sec
            )
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn trashes_with_a_note_of_where_it_was_and_never_replaces() {
            let dir = tempfile::tempdir().unwrap();
            let trash = dir.path().join("Trash");
            let project = dir.path().join("my project");
            fs::create_dir(&project).unwrap();
            for content in ["one", "two"] {
                fs::write(project.join("notes.md"), content).unwrap();
                trash_into(&project.join("notes.md"), &trash, "2026-12-05T21:00:00").unwrap();
            }
            assert!(!project.join("notes.md").exists());
            assert_eq!(
                fs::read_to_string(trash.join("files/notes.md")).unwrap(),
                "one"
            );
            assert_eq!(
                fs::read_to_string(trash.join("files/notes.2.md")).unwrap(),
                "two"
            );
            let note = fs::read_to_string(trash.join("info/notes.2.md.trashinfo")).unwrap();
            let expected = format!(
                "[Trash Info]\nPath={}/my%20project/notes.md\nDeletionDate=2026-12-05T21:00:00\n",
                escape(dir.path())
            );
            assert_eq!(note, expected);
        }

        #[test]
        fn a_file_that_cant_move_leaves_no_note() {
            let dir = tempfile::tempdir().unwrap();
            let trash = dir.path().join("Trash");
            assert!(trash_into(&dir.path().join("missing.md"), &trash, "x").is_err());
            assert_eq!(fs::read_dir(trash.join("info")).unwrap().count(), 0);
            assert_eq!(now().len(), "2026-12-05T21:00:00".len());
        }

        #[test]
        fn the_top_of_a_disk_is_above_what_is_on_it() {
            let dir = tempfile::tempdir().unwrap();
            let file = dir.path().join("a.md");
            fs::write(&file, "a").unwrap();
            let top = mount_top(&file).unwrap();
            assert!(file.starts_with(&top));
            assert!(!other_disk(&io::Error::from_raw_os_error(libc::ENOENT)));
            assert!(other_disk(&io::Error::from_raw_os_error(libc::EXDEV)));
        }
    }
}
