//! The desktop shell: windows, menus and a thin command layer over
//! `margin-core`. No product logic lives here.

mod commands;
mod environment;
#[cfg(target_os = "macos")]
mod lights;
mod menu;
pub mod process;
mod session;
mod terminal;
mod trace;
mod trash;
mod windows;

use margin_core::agents::Agents;
use margin_core::Engine;
use tauri::Manager;

pub use session::AppState;

pub fn run() {
    // `margin thread reply …`: the same binary is the command agents use to
    // read and answer threads. It never becomes the app.
    if let Some(code) = margin_core::cli::from_process(&Agents::builtin()) {
        std::process::exit(code);
    }
    trace::point("process started");
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            commands::recent_projects,
            commands::recent_files,
            commands::open_project,
            commands::pick_project_folder,
            commands::pick_single_file,
            commands::current_project,
            commands::close_project,
            commands::relink_project,
            commands::forget_project,
            commands::remove_recent_project,
            commands::remove_recent_file,
            commands::read_file,
            commands::tree_menu,
            commands::create_file,
            commands::create_folder,
            commands::move_file,
            commands::move_folder,
            commands::trash_file,
            commands::save_file,
            commands::mark_read,
            commands::file_timeline,
            commands::project_timeline,
            commands::project_commits,
            commands::content_at,
            commands::file_diff,
            commands::keep_change,
            commands::revert_change,
            commands::restore_version,
            commands::list_threads,
            commands::create_thread,
            commands::reply_thread,
            commands::set_thread_status,
            commands::delete_thread,
            commands::remember_anchors,
            commands::agent_state,
            commands::send_threads,
            commands::stop_run,
            commands::new_agent_session,
            commands::agent_sessions,
            commands::start_from_session,
            commands::set_project_agent,
            commands::set_default_agent,
            commands::open_in_terminal,
            commands::continue_here,
            commands::get_settings,
            commands::set_setting,
            commands::report_error,
            commands::startup_trace,
        ])
        .on_menu_event(menu::handle_event)
        .setup(|app| {
            trace::point("toolkit ready");
            #[cfg(target_os = "macos")]
            {
                lights::measure();
                trace::point("title bar measured");
            }
            let engine = Engine::open(&Engine::default_data_dir())?;
            app.manage(AppState::new(engine));
            trace::point("history database open");
            session::watch_store(app.handle());
            menu::install(app.handle())?;
            // `margin path/to/project` opens it directly; so does anything
            // that launches the app with a file or folder.
            let opened = std::env::args_os()
                .skip(1)
                .map(std::path::PathBuf::from)
                .find(|path| path.exists())
                .is_some_and(|path| match windows::open_project(app.handle(), &path) {
                    Ok(_) => true,
                    Err(e) => {
                        eprintln!("margin: couldn't open {}: {e}", path.display());
                        false
                    }
                });
            if !opened {
                windows::show_welcome(app.handle())?;
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while starting Margin");

    app.run(|app, event| {
        // An agent Margin started doesn't outlive it.
        if let tauri::RunEvent::Exit = event {
            app.state::<AppState>().stop_runs();
        }
        #[cfg(target_os = "macos")]
        match event {
            // On macOS an app stays alive without windows; closing the last
            // one must not quit. Everywhere else it should.
            tauri::RunEvent::ExitRequested { api, code, .. } if code.is_none() => {
                api.prevent_exit();
            }
            // A file or folder dropped on the Dock icon, or "Open With".
            tauri::RunEvent::Opened { urls } => {
                if let Some(path) = urls.iter().find_map(|url| url.to_file_path().ok()) {
                    if let Err(e) = windows::open_project(app, &path) {
                        eprintln!("margin: couldn't open {}: {e}", path.display());
                    }
                }
            }
            // Clicking the Dock icon with no windows open.
            tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => {
                let _ = windows::show_welcome(app);
            }
            _ => {}
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app, event);
    });
}
