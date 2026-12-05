//! Where agents' tools are looked for.
//!
//! An app started from the Finder or the Dock gets a bare `PATH`, without
//! anything the user's shell adds, which is where tools like `claude`
//! live. So the login shell is asked for its `PATH` once, and the usual
//! places are added in case it doesn't answer.

use std::path::PathBuf;

use margin_core::agents::Env;

pub fn resolve() -> Env {
    let home = std::env::home_dir();
    let mut path: Vec<PathBuf> = Vec::new();
    let mut add = |dir: PathBuf| {
        if !dir.as_os_str().is_empty() && !path.contains(&dir) {
            path.push(dir);
        }
    };
    if let Some(shell) = login_shell_path() {
        std::env::split_paths(&shell).for_each(&mut add);
    }
    if let Some(own) = std::env::var_os("PATH") {
        std::env::split_paths(&own).for_each(&mut add);
    }
    if let Some(home) = &home {
        for dir in [
            ".local/bin",
            ".claude/local",
            ".npm-global/bin",
            ".bun/bin",
            ".volta/bin",
        ] {
            add(home.join(dir));
        }
    }
    if cfg!(unix) {
        for dir in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"] {
            add(PathBuf::from(dir));
        }
    }
    Env { path, home }
}

#[cfg(unix)]
fn login_shell_path() -> Option<String> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    // A slow or broken shell profile mustn't hold Margin up.
    const PATIENCE: Duration = Duration::from_secs(4);
    // Profiles print things; the markers say which part is the answer.
    const START: &str = "__MARGIN_PATH_START__";
    const END: &str = "__MARGIN_PATH_END__";

    let shell = std::env::var_os("SHELL").filter(|s| !s.is_empty())?;
    let mut child = Command::new(shell)
        .args(["-ilc", &format!("printf '{START}%s{END}' \"$PATH\"")])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut out = String::new();
        let _ = stdout.read_to_string(&mut out);
        out
    });
    let deadline = Instant::now() + PATIENCE;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(20));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let out = reader.join().ok()?;
    between(&out, START, END).map(str::to_string)
}

#[cfg(not(unix))]
fn login_shell_path() -> Option<String> {
    None
}

/// The text between the last `start` and the `end` that follows it.
#[cfg(any(unix, test))]
fn between<'a>(text: &'a str, start: &str, end: &str) -> Option<&'a str> {
    let from = text.rfind(start)? + start.len();
    let len = text[from..].find(end)?;
    Some(&text[from..from + len]).filter(|found| !found.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_answer_is_picked_out_of_whatever_the_profile_printed() {
        assert_eq!(
            between("Welcome back!\n<<a:b>> bye", "<<", ">>"),
            Some("a:b")
        );
        assert_eq!(between("<<>>", "<<", ">>"), None);
        assert_eq!(between("nothing", "<<", ">>"), None);
        assert_eq!(between("<<never ends", "<<", ">>"), None);
    }

    #[test]
    fn the_usual_places_are_always_searched() {
        let env = resolve();
        assert!(env.home.is_some());
        if cfg!(unix) {
            assert!(env.path.contains(&PathBuf::from("/usr/local/bin")));
            assert!(env.path.contains(&PathBuf::from("/usr/bin")));
        }
        let mut seen = env.path.clone();
        seen.dedup();
        assert_eq!(seen.len(), env.path.len(), "no folder twice in a row");
    }
}
