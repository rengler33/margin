//! "Open in Terminal": carry on Margin's session in the agent's own tool.
//!
//! The engine says what to run ([`TerminalHandoff`]); this writes it as a
//! script in Margin's data folder and opens a terminal on it. The script
//! gives the session back to Margin when the tool exits, however it exits.

use std::path::Path;
use std::process::{Command, Stdio};

use margin_core::runs::TerminalHandoff;

/// Open a terminal running the handoff. `name` keeps one script per project.
pub fn open(handoff: &TerminalHandoff, data_dir: &Path, name: &str) -> Result<(), String> {
    let dir = data_dir.join("terminal");
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let path = dir.join(format!(
        "{name}.{}",
        if cfg!(windows) { "cmd" } else { "command" }
    ));
    let script = if cfg!(windows) {
        cmd_script(handoff, data_dir)
    } else {
        sh_script(handoff, data_dir)
    };
    std::fs::write(&path, script).map_err(|e| format!("{}: {e}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700))
            .map_err(|e| format!("{}: {e}", path.display()))?;
    }
    launch(&path)
}

#[cfg(target_os = "macos")]
fn launch(script: &Path) -> Result<(), String> {
    run(Command::new("open").arg("-a").arg("Terminal").arg(script))
        .then_some(())
        .ok_or_else(|| "Terminal couldn't be opened".to_string())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn launch(script: &Path) -> Result<(), String> {
    // Whichever terminal there is; each takes the command its own way.
    let terminals: [(&str, &[&str]); 5] = [
        ("x-terminal-emulator", &["-e"]),
        ("gnome-terminal", &["--"]),
        ("konsole", &["-e"]),
        ("xfce4-terminal", &["-x"]),
        ("xterm", &["-e"]),
    ];
    terminals
        .iter()
        .any(|(terminal, flags)| {
            Command::new(terminal)
                .args(*flags)
                .arg(script)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .is_ok()
        })
        .then_some(())
        .ok_or_else(|| "No terminal was found to open".to_string())
}

#[cfg(windows)]
fn launch(script: &Path) -> Result<(), String> {
    run(Command::new("cmd").args(["/c", "start", ""]).arg(script))
        .then_some(())
        .ok_or_else(|| "A terminal couldn't be opened".to_string())
}

#[cfg(any(target_os = "macos", windows))]
fn run(command: &mut Command) -> bool {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

/// One word for a POSIX shell, whatever is in it.
fn quoted(word: &str) -> String {
    format!("'{}'", word.replace('\'', r"'\''"))
}

fn words(command: &[String]) -> String {
    command
        .iter()
        .map(|word| quoted(word))
        .collect::<Vec<_>>()
        .join(" ")
}

fn sh_script(handoff: &TerminalHandoff, data_dir: &Path) -> String {
    format!(
        "#!/bin/sh\n\
         # Written by Margin for Open in Terminal. Safe to delete.\n\
         export MARGIN_DATA_DIR={data}\n\
         # Closing the window counts as leaving, too.\n\
         trap {release} EXIT\n\
         trap 'exit 129' HUP\n\
         trap 'exit 143' TERM\n\
         cd {cwd} || exit 1\n\
         {command}\n",
        data = quoted(&data_dir.display().to_string()),
        release = quoted(&words(&handoff.release)),
        cwd = quoted(&handoff.cwd.display().to_string()),
        command = words(&handoff.command),
    )
}

fn cmd_script(handoff: &TerminalHandoff, data_dir: &Path) -> String {
    let words = |command: &[String]| {
        command
            .iter()
            .map(|word| format!("\"{word}\""))
            .collect::<Vec<_>>()
            .join(" ")
    };
    format!(
        "@echo off\r\n\
         set \"MARGIN_DATA_DIR={data}\"\r\n\
         cd /d \"{cwd}\"\r\n\
         {command}\r\n\
         {release}\r\n",
        data = data_dir.display(),
        cwd = handoff.cwd.display(),
        command = words(&handoff.command),
        release = words(&handoff.release),
    )
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn handoff(cwd: &Path, release: Vec<String>) -> TerminalHandoff {
        TerminalHandoff {
            cwd: cwd.to_path_buf(),
            command: vec!["/bin/echo".into(), "it's".into(), "$HOME `id`".into()],
            release,
        }
    }

    /// Run the script the way a terminal would and see what it did.
    #[test]
    fn the_script_runs_the_tool_then_gives_the_session_back() {
        let dir = std::env::temp_dir().join(format!("margin-terminal-{}", std::process::id()));
        let cwd = dir.join("Sam's project");
        std::fs::create_dir_all(&cwd).unwrap();
        let released = dir.join("released");
        let release = vec![
            "/bin/sh".to_string(),
            "-c".to_string(),
            format!(
                "pwd > '{}'; echo \"$MARGIN_DATA_DIR\" >> '{}'",
                released.display(),
                released.display()
            ),
        ];
        let script = dir.join("run.command");
        std::fs::write(&script, sh_script(&handoff(&cwd, release), &dir)).unwrap();

        let out = Command::new("/bin/sh").arg(&script).output().unwrap();
        assert!(out.status.success());
        // Every word reached the tool untouched by the shell.
        assert_eq!(String::from_utf8_lossy(&out.stdout), "it's $HOME `id`\n");
        let released = std::fs::read_to_string(&released).unwrap();
        let mut lines = released.lines();
        assert!(lines.next().unwrap().ends_with("Sam's project"));
        assert_eq!(lines.next().unwrap(), dir.display().to_string());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_folder_that_is_gone_runs_nothing_but_still_releases() {
        let dir = std::env::temp_dir().join(format!("margin-terminal-gone-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let released = dir.join("released");
        let release = vec!["/usr/bin/touch".to_string(), released.display().to_string()];
        let script = dir.join("run.command");
        std::fs::write(
            &script,
            sh_script(&handoff(&dir.join("missing"), release), &dir),
        )
        .unwrap();

        let out = Command::new("/bin/sh").arg(&script).output().unwrap();
        assert!(!out.status.success());
        assert!(out.stdout.is_empty());
        assert!(released.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
