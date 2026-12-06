//! Where a window's traffic lights go on macOS.
//!
//! A window is asked for an inset, and how far down that puts the lights
//! depends on the system: the title bar is made as tall as a light plus the
//! inset, and each light keeps its distance from the bar's bottom edge. Both
//! sizes changed in macOS 26, so the inset is worked out from a title bar
//! the running system builds.

use std::sync::OnceLock;

use objc2::MainThreadMarker;
use objc2_app_kit::{NSBackingStoreType, NSWindow, NSWindowButton, NSWindowStyleMask};
use objc2_foundation::{NSPoint, NSRect, NSSize};
use tauri::WebviewWindow;

/// From the window's left edge to the first light. The sidebar floats 8pt in
/// from the window's edge and its top bar is 40pt tall, so a light is as far
/// from the sidebar's side as from its top. `TrafficLights.svelte` leaves
/// this much room.
const LEFT: f64 = 21.0;

/// The lights are centred on the middle of the 56pt toolbar.
const CENTRE: f64 = 28.0;

/// What `measure` finds on macOS 26 and 27, for a window built before it ran.
const USUAL_TOP: f64 = 30.0;

static TOP: OnceLock<f64> = OnceLock::new();

/// The inset to ask a window for.
pub fn inset() -> (f64, f64) {
    (LEFT, TOP.get().copied().unwrap_or(USUAL_TOP))
}

/// Finds the inset that centres the lights on this system. Call once, on the
/// main thread, before the first window; anywhere else it does nothing.
pub fn measure() {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    // A window like ours, to read the lights' own size and place from. It is
    // never shown, and costs startup next to nothing: what the system loads
    // to build its lights, it would load for the first real window.
    let style = NSWindowStyleMask::Titled
        | NSWindowStyleMask::Closable
        | NSWindowStyleMask::Miniaturizable
        | NSWindowStyleMask::Resizable
        | NSWindowStyleMask::FullSizeContentView;
    let content = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(480.0, 320.0));
    // SAFETY: an ordinary window; it is not released on close because it is
    // released when dropped here.
    let window = unsafe {
        let window = NSWindow::initWithContentRect_styleMask_backing_defer(
            mtm.alloc(),
            content,
            style,
            NSBackingStoreType::Buffered,
            true,
        );
        window.setReleasedWhenClosed(false);
        window
    };
    let Some(close) = window.standardWindowButton(NSWindowButton::CloseButton) else {
        return;
    };
    let light = close.frame();
    let _ = TOP.set(CENTRE - light.size.height / 2.0 + light.origin.y);
}

/// Keeps the lights where they were put across a change of title. Setting a
/// title has the system lay the title bar out afresh, lights back where it
/// would have them, and they stay there until the window is next drawn,
/// which is when the inset is applied. So have it drawn: that follows the
/// layout. Call after `set_title`.
pub fn keep(window: &WebviewWindow) {
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Ok(ptr) = target.ns_window() else {
            return;
        };
        // SAFETY: this is the main thread, and the window was there to give
        // its pointer a moment ago on this same thread.
        let window = unsafe { &*ptr.cast::<NSWindow>() };
        if let Some(view) = window.contentView() {
            view.setNeedsDisplay(true);
        }
    });
}
