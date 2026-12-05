//! Agents' tools as operating-system processes: the real side of
//! `margin-core`'s `ProcessPort`.

use std::io::{BufRead, BufReader, Read};
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

use margin_core::process::{Exit, Killer, Launch, Process, ProcessPort};
use margin_core::{Error, Result};

/// How much of a tool's standard error is kept for the error line.
const STDERR_TAIL: usize = 8 * 1024;
/// How long a tool gets to stop when asked before it is made to.
const GRACE: Duration = Duration::from_secs(2);

pub struct OsProcesses;

impl ProcessPort for OsProcesses {
    fn spawn(&self, launch: &Launch) -> Result<Box<dyn Process>> {
        let mut command = Command::new(&launch.program);
        command
            .args(&launch.args)
            .envs(launch.env.iter().map(|(key, value)| (key, value)))
            .current_dir(&launch.cwd)
            // Nothing to read: a tool that waits for input would wait forever.
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        {
            // Its own group, so stopping it stops what it started too.
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = command.spawn().map_err(|e| Error::io(&launch.program, e))?;
        let stdout = child.stdout.take().map(BufReader::new);
        let stderr = child
            .stderr
            .take()
            .map(|pipe| std::thread::spawn(move || tail(pipe, STDERR_TAIL)));
        Ok(Box::new(OsProcess {
            child,
            stdout,
            stderr,
            exited: Arc::new(AtomicBool::new(false)),
        }))
    }
}

struct OsProcess {
    child: Child,
    stdout: Option<BufReader<ChildStdout>>,
    stderr: Option<JoinHandle<String>>,
    exited: Arc<AtomicBool>,
}

impl Process for OsProcess {
    fn next_line(&mut self) -> Option<String> {
        let stdout = self.stdout.as_mut()?;
        let mut line = Vec::new();
        match stdout.read_until(b'\n', &mut line) {
            Ok(0) | Err(_) => {
                self.stdout = None;
                None
            }
            Ok(_) => {
                let text = String::from_utf8_lossy(&line);
                Some(text.trim_end_matches(['\n', '\r']).to_string())
            }
        }
    }

    fn wait(&mut self) -> Exit {
        let status = self.child.wait();
        self.exited.store(true, Ordering::SeqCst);
        let stderr = self
            .stderr
            .take()
            .and_then(|reader| reader.join().ok())
            .unwrap_or_default();
        match status {
            Ok(status) => Exit {
                success: status.success(),
                code: status.code(),
                stderr,
            },
            Err(e) => Exit {
                success: false,
                code: None,
                stderr: format!("{stderr}\n{e}"),
            },
        }
    }

    fn killer(&self) -> Killer {
        let pid = self.child.id();
        let exited = self.exited.clone();
        Arc::new(move || {
            // Once it has been waited for, the id may be someone else's.
            if !exited.load(Ordering::SeqCst) {
                stop(pid, &exited);
            }
        })
    }
}

/// Ask the process and everything it started to stop; insist if it doesn't.
#[cfg(unix)]
fn stop(pid: u32, exited: &Arc<AtomicBool>) {
    let Ok(group) = i32::try_from(pid) else {
        return;
    };
    // SAFETY: `kill` has no memory-safety preconditions; a negative id
    // addresses the process group this process was started as the leader of.
    unsafe { libc::kill(-group, libc::SIGTERM) };
    let exited = exited.clone();
    std::thread::spawn(move || {
        let step = Duration::from_millis(50);
        let mut waited = Duration::ZERO;
        while waited < GRACE {
            if exited.load(Ordering::SeqCst) {
                return;
            }
            std::thread::sleep(step);
            waited += step;
        }
        // SAFETY: as above.
        unsafe { libc::kill(-group, libc::SIGKILL) };
    });
}

#[cfg(not(unix))]
fn stop(pid: u32, _exited: &Arc<AtomicBool>) {
    let _ = GRACE;
    // The whole tree: the tool is usually a script that started the real one.
    let _ = Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

/// Read a pipe to its end, keeping only the last `keep` bytes.
fn tail(mut pipe: impl Read, keep: usize) -> String {
    let mut kept: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match pipe.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                kept.extend_from_slice(&chunk[..n]);
                if kept.len() > keep * 2 {
                    kept.drain(..kept.len() - keep);
                }
            }
        }
    }
    if kept.len() > keep {
        kept.drain(..kept.len() - keep);
    }
    String::from_utf8_lossy(&kept).into_owned()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::time::Instant;

    fn sh(script: &str) -> Launch {
        Launch {
            program: "/bin/sh".into(),
            args: vec!["-c".into(), script.into()],
            env: vec![("MARGIN_TEST".into(), "from margin".into())],
            cwd: std::env::temp_dir(),
        }
    }

    #[test]
    fn output_arrives_line_by_line_with_the_exit_and_stderr() {
        let mut process = OsProcesses
            .spawn(&sh(
                "echo one; printf 'two\\r\\n'; echo \"$MARGIN_TEST\"; echo oops >&2; exit 3",
            ))
            .unwrap();
        let mut lines = Vec::new();
        while let Some(line) = process.next_line() {
            lines.push(line);
        }
        assert_eq!(lines, ["one", "two", "from margin"]);
        let exit = process.wait();
        assert!(!exit.success);
        assert_eq!(exit.code, Some(3));
        assert_eq!(exit.stderr, "oops\n");
    }

    #[test]
    fn nothing_is_waiting_on_standard_input() {
        let mut process = OsProcesses.spawn(&sh("cat; echo done")).unwrap();
        assert_eq!(process.next_line().as_deref(), Some("done"));
        assert!(process.wait().success);
    }

    #[test]
    fn stopping_takes_what_it_started_with_it() {
        let started = Instant::now();
        // A child of the tool holds the output open, as a tool's own
        // subprocesses do.
        let mut process = OsProcesses
            .spawn(&sh("echo ready; sleep 30 & sleep 30"))
            .unwrap();
        assert_eq!(process.next_line().as_deref(), Some("ready"));
        let kill = process.killer();
        kill();
        kill();
        assert_eq!(process.next_line(), None);
        let exit = process.wait();
        assert!(!exit.success);
        assert!(started.elapsed() < Duration::from_secs(10));
        // Harmless afterwards.
        kill();
    }

    #[test]
    fn a_program_that_isnt_there_is_an_error() {
        let mut launch = sh("true");
        launch.program = "/nonexistent/claude".into();
        assert!(OsProcesses.spawn(&launch).is_err());
    }

    #[test]
    fn only_the_end_of_a_long_error_is_kept() {
        let text = "x".repeat(50_000) + "the end";
        let kept = tail(text.as_bytes(), 100);
        assert_eq!(kept.len(), 100);
        assert!(kept.ends_with("the end"));
    }
}
