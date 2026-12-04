//! Where startup time goes. Run with `MARGIN_TRACE=1` to have each stage
//! printed to stderr with the time since the process began.

use std::sync::OnceLock;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

struct Start {
    at: Instant,
    /// The same moment on the wall clock, to line the web view's times up.
    epoch_ms: f64,
}

static START: OnceLock<Option<Start>> = OnceLock::new();

fn start() -> Option<&'static Start> {
    START
        .get_or_init(|| {
            std::env::var_os("MARGIN_TRACE")
                .is_some_and(|v| !v.is_empty() && v != "0")
                .then(|| Start {
                    at: Instant::now(),
                    epoch_ms: SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map_or(0.0, |d| d.as_secs_f64() * 1000.0),
                })
        })
        .as_ref()
}

pub fn enabled() -> bool {
    start().is_some()
}

/// Note that startup has reached `label`. The first call starts the clock.
pub fn point(label: &str) {
    if let Some(start) = start() {
        print(start.at.elapsed().as_secs_f64() * 1000.0, label);
    }
}

/// A moment the web view measured, as milliseconds since the Unix epoch.
pub fn point_at(epoch_ms: f64, label: &str) {
    if let Some(start) = start() {
        print(epoch_ms - start.epoch_ms, label);
    }
}

fn print(ms: f64, label: &str) {
    eprintln!("margin: trace {ms:>7.0} ms  {label}");
}
