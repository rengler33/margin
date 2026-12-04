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
        .initialization_script(init_script());
    mac_chrome(builder)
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

    builder
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        // Centres the lights in the 56pt toolbar, and sets them inside the
        // floating sidebar, which starts 8pt in from the window's edge.
        .traffic_light_position(LogicalPosition::new(22.0, 22.0))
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
    builder(app, WELCOME)
        .inner_size(960.0, 600.0)
        .resizable(false)
        .maximizable(false)
        .center()
        .build()
}

fn show_main(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(window) = app.get_webview_window(MAIN) {
        window.set_focus()?;
        return Ok(window);
    }
    let mut builder = builder(app, MAIN)
        .inner_size(1280.0, 820.0)
        .min_inner_size(760.0, 480.0)
        .center();
    // macOS has one menu bar for the app (installed at startup). Elsewhere
    // the menu belongs to the window, and only the main window wants one.
    if !cfg!(target_os = "macos") {
        builder = builder.menu(menu::build(app)?);
    }
    let window = builder.build()?;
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
        show_main(app)?.set_title(&format!("{} — Margin", state.name))?;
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
