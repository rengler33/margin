//! The port through which the engine starts an agent's tool.
//!
//! The real implementation (in the desktop shell) uses operating-system
//! processes. Tests use [`crate::agents::fake::FakeProcesses`], which replays
//! recorded output, so no test needs an agent installed.

use std::path::PathBuf;
use std::sync::Arc;

use crate::error::Result;

/// A program to start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    pub program: PathBuf,
    pub args: Vec<String>,
    /// Set on top of the environment the process would otherwise get.
    pub env: Vec<(String, String)>,
    pub cwd: PathBuf,
}

/// How a process ended.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Exit {
    pub success: bool,
    pub code: Option<i32>,
    /// The end of what it wrote to standard error.
    pub stderr: String,
}

/// Stops a process. Callable from any thread, any number of times.
pub type Killer = Arc<dyn Fn() + Send + Sync>;

pub trait ProcessPort: Send + Sync {
    /// Start `launch` with nothing on its standard input.
    fn spawn(&self, launch: &Launch) -> Result<Box<dyn Process>>;
}

pub trait Process: Send {
    /// The next line of its standard output; `None` once that has ended.
    fn next_line(&mut self) -> Option<String>;
    /// Wait for it to exit.
    fn wait(&mut self) -> Exit;
    fn killer(&self) -> Killer;
}
