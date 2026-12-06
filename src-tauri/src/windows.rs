//! Margin's two windows: Welcome, and the main project window.

use std::path::Path;

use margin_core::ProjectState;
use tauri::{
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

use crate::menu;
use crate::session::AppState;

pub const WELCOME: &str = "welcome";
pub const MAIN: &str = "main";

/// Emitted to the main window when a different project is opened into it.
const PROJECT_OPENED: &str = "project:opened";

/// Tells the frontend which platform chrome to draw around.
fn init_script() -> String {
    let platform = if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    };
    let trace = crate::trace::enabled();
    format!("window.__MARGIN__ = {{ platform: {platform:?}, trace: {trace} }};")
}

fn builder<'a>(app: &'a AppHandle, label: &str) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title("Margin")
        .theme(stored_appearance(app))
        .initialization_script(init_script());
    mac_chrome(builder)
}

/// The setting that holds the theme the reader chose (see `src/lib/theme.ts`).
pub const THEME: &str = "theme";

/// Light or dark as the theme asks, or `None` to follow the system. The
/// window's appearance is what the web view's `prefers-color-scheme` reports,
/// so this is all it takes for the frontend's colours to follow.
pub fn appearance(theme: &str) -> Option<tauri::Theme> {
    let value: serde_json::Value = serde_json::from_str(theme).ok()?;
    match value.get("appearance")?.as_str()? {
        "light" => Some(tauri::Theme::Light),
        "dark" => Some(tauri::Theme::Dark),
        _ => None,
    }
}

fn stored_appearance(app: &AppHandle) -> Option<tauri::Theme> {
    let theme = app
        .try_state::<AppState>()?
        .engine
        .setting(THEME)
        .ok()
        .flatten()?;
    appearance(&theme)
}

/// Give every open window the theme's appearance.
pub fn apply_appearance(app: &AppHandle, theme: &str) {
    for window in app.webview_windows().values() {
        let _ = window.set_theme(appearance(theme));
    }
}

/// Transparent title bar with inset traffic lights, and vibrancy behind the
/// web content. The frontend leaves the sidebar translucent so it shows.
#[cfg(target_os = "macos")]
fn mac_chrome<'a>(
    builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    use tauri::utils::config::WindowEffectsConfig;
    use tauri::window::{Effect, EffectState};
    use tauri::{LogicalPosition, TitleBarStyle};

    let (x, y) = crate::lights::inset();
    builder
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(LogicalPosition::new(x, y))
        .transparent(true)
        .effects(WindowEffectsConfig {
            effects: vec![Effect::Sidebar],
            state: Some(EffectState::FollowsWindowActiveState),
            // Newer Tauri releases add fields here (Liquid Glass options).
            ..Default::default()
        })
}

#[cfg(not(target_os = "macos"))]
fn mac_chrome<'a>(
    builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    builder
}

pub fn show_welcome(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(window) = app.get_webview_window(WELCOME) {
        window.set_focus()?;
        return Ok(window);
    }
    let window = builder(app, WELCOME)
        .inner_size(960.0, 600.0)
        .resizable(false)
        .maximizable(false)
        .center()
        .build()?;
    #[cfg(target_os = "macos")]
    crate::frame_rate::full_rate(&window);
    Ok(window)
}

/// The project window's size when it opens, and the least it can be made.
const MAIN_SIZE: (f64, f64) = (1664.0, 1066.0);
const MAIN_MIN: (f64, f64) = (760.0, 480.0);

/// [`MAIN_SIZE`], made to fit the screen's usable area (logical pixels) with
/// a margin around it, but never below [`MAIN_MIN`].
fn main_size(area: Option<(f64, f64)>) -> (f64, f64) {
    let Some((width, height)) = area else {
        return MAIN_SIZE;
    };
    let fit = |want: f64, room: f64, least: f64| want.min((room * 0.92).floor()).max(least);
    (
        fit(MAIN_SIZE.0, width, MAIN_MIN.0),
        fit(MAIN_SIZE.1, height, MAIN_MIN.1),
    )
}

fn show_main(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(window) = app.get_webview_window(MAIN) {
        window.set_focus()?;
        return Ok(window);
    }
    let area = app.primary_monitor().ok().flatten().map(|monitor| {
        let size = monitor
            .work_area()
            .size
            .to_logical::<f64>(monitor.scale_factor());
        (size.width, size.height)
    });
    let (width, height) = main_size(area);
    let mut builder = builder(app, MAIN)
        .inner_size(width, height)
        .min_inner_size(MAIN_MIN.0, MAIN_MIN.1)
        .center();
    // macOS has one menu bar for the app (installed at startup). Elsewhere
    // the menu belongs to the window, and only the main window wants one.
    if !cfg!(target_os = "macos") {
        builder = builder.menu(menu::build(app)?);
    }
    let window = builder.build()?;
    #[cfg(target_os = "macos")]
    crate::frame_rate::full_rate(&window);
    crate::trace::point("window created");

    let handle = app.clone();
    window.on_window_event(move |event| match event {
        // Closing the project window returns to Welcome, so there is always
        // a way back in. Welcome is created while this window still exists so
        // the app never has zero windows (which would quit it).
        WindowEvent::CloseRequested { .. } => {
            let _ = show_welcome(&handle);
        }
        // The project stays open until the window is really gone: the
        // frontend flushes unsaved edits between the two events.
        WindowEvent::Destroyed => handle.state::<AppState>().close(),
        _ => {}
    });
    Ok(window)
}

/// Open `path` as the current project and bring up the main window.
pub fn open_project(app: &AppHandle, path: &Path) -> Result<ProjectState, margin_core::Error> {
    let state = app.state::<AppState>().open(app, path)?;
    crate::trace::point("project opened");
    let shown = (|| -> tauri::Result<()> {
        if app.get_webview_window(MAIN).is_some() {
            // Already showing a project: swap it in place.
            app.emit_to(MAIN, PROJECT_OPENED, &state)?;
        }
        // Shown in the title bar off macOS, and in the window switcher on it.
        let window = show_main(app)?;
        window.set_title(&format!("{} — Margin", state.name))?;
        #[cfg(target_os = "macos")]
        crate::lights::keep(&window);
        if let Some(welcome) = app.get_webview_window(WELCOME) {
            welcome.close()?;
        }
        Ok(())
    })();
    shown
        .map_err(|e| margin_core::Error::Other(format!("couldn't open the project window: {e}")))?;
    Ok(state)
}

pub fn close_project(app: &AppHandle) -> tauri::Result<()> {
    show_welcome(app)?;
    match app.get_webview_window(MAIN) {
        // Its Destroyed handler closes the project.
        Some(main) => main.destroy()?,
        None => app.state::<AppState>().close(),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_project_window_opens_large_but_fits_the_screen() {
        // A 30% larger window than the 1280 × 820 it was.
        assert_eq!(main_size(None), (1664.0, 1066.0));
        assert_eq!(main_size(Some((2560.0, 1415.0))), (1664.0, 1066.0));
        // A 13-inch laptop: the window takes most of the screen instead.
        assert_eq!(main_size(Some((1470.0, 919.0))), (1352.0, 845.0));
        // Never smaller than it can be made.
        assert_eq!(main_size(Some((700.0, 400.0))), (760.0, 480.0));
    }

    #[test]
    fn the_theme_sets_light_or_dark_or_follows_the_system() {
        assert_eq!(
            appearance(r#"{"appearance":"dark","colors":[]}"#),
            Some(tauri::Theme::Dark)
        );
        assert_eq!(
            appearance(r#"{"appearance":"light"}"#),
            Some(tauri::Theme::Light)
        );
        assert_eq!(appearance(r#"{"appearance":"auto"}"#), None);
        assert_eq!(appearance(r#"{"colors":[]}"#), None);
        assert_eq!(appearance("not json"), None);
    }
}
