//! Lets a window's web view draw at the display's full rate.
//!
//! WebKit draws a page at 60 frames a second, or near it, even on a 120 Hz
//! ProMotion display: its `PreferPageRenderingUpdatesNear60FPSEnabled`
//! feature is on by default. Anything that follows the pointer, a colour
//! handle or a panel's edge, then moves at half the pointer's rate and
//! trails it. Native views move at the display's rate, so Margin's should.
//!
//! The feature is switched through WebKit's list of its features, as
//! Safari's Feature Flags settings do. On a WebKit without that list, or
//! without the feature, nothing changes.

use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send, sel};
use objc2_foundation::NSString;
use tauri::WebviewWindow;

const FEATURE: &str = "PreferPageRenderingUpdatesNear60FPSEnabled";

pub fn full_rate(window: &WebviewWindow) {
    let _ = window.with_webview(|webview| {
        // SAFETY: on macOS the platform web view is a WKWebView, and this
        // runs on the main thread, where WebKit is to be used.
        unsafe { unlock(webview.inner().cast()) }
    });
}

unsafe fn unlock(view: *mut AnyObject) {
    if view.is_null() {
        return;
    }
    let class = class!(WKPreferences);
    let listed: Bool = msg_send![class, respondsToSelector: sel!(_features)];
    if !listed.as_bool() {
        return;
    }
    // The configuration is a copy, but it shares the view's preferences, and
    // the view follows a change to those.
    let configuration: *mut AnyObject = msg_send![view, configuration];
    let preferences: *mut AnyObject = msg_send![configuration, preferences];
    if preferences.is_null() {
        return;
    }
    let settable: Bool = msg_send![preferences, respondsToSelector: sel!(_setEnabled:forFeature:)];
    if !settable.as_bool() {
        return;
    }
    let features: *mut AnyObject = msg_send![class, _features];
    if features.is_null() {
        return;
    }
    let count: usize = msg_send![features, count];
    for index in 0..count {
        let feature: *mut AnyObject = msg_send![features, objectAtIndex: index];
        let key: *mut NSString = msg_send![feature, key];
        if !key.is_null() && (*key).to_string() == FEATURE {
            let _: () = msg_send![preferences, _setEnabled: Bool::NO, forFeature: feature];
        }
    }
}
