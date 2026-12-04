//! Margin's engine.
//!
//! Everything here is UI-agnostic: the snapshot store, project scanning,
//! attribution, diffs and the file watcher. The Tauri shell is a thin layer
//! of commands over [`Engine`] and [`Project`], so the same code can back a
//! CLI or an MCP server later.
//!
//! Two invariants from the spec are enforced in this crate and nowhere else:
//!
//! * Nothing is ever written inside a project folder except the markdown file
//!   being saved (see [`fsutil::write_atomic`]).
//! * A change is only attributed to an author we can prove (see
//!   [`project::Project::reconcile`]); everything else is `External`.

pub mod blob;
pub mod diff;
pub mod engine;
pub mod error;
pub mod fsutil;
pub mod git;
pub mod history;
pub mod model;
pub mod project;
pub mod scan;
pub mod store;
pub mod threads;
pub mod watch;

pub use engine::Engine;
pub use error::{Error, Result};
pub use history::HunkRef;
pub use model::*;
pub use project::Project;
pub use threads::NewThread;

/// Milliseconds since the Unix epoch. All timestamps in the store use this.
pub fn now_ms() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
