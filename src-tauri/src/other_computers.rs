//! The window that follows other computers (ADR-0031). It shows the phone
//! app's screens, and this computer is to the other one what a phone is.

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use crate::{remote_session, stays_in_app};

/// Also in `capabilities/other-computers.json`.
const WINDOW: &str = "other-computers";

/// Async because a command that is not would hang on Windows, where building
/// a window waits for the thread such a command runs on.
#[tauri::command]
pub async fn open_other_computers(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.unminimize();
        return window.set_focus().map_err(|e| e.to_string());
    }
    let own_name = remote_session::computer_name().await;
    let home = app.path().app_config_dir().map_err(|e| e.to_string())?;
    remote_view::prepare(&app, &home.join(folder()), own_name)
        .map_err(|e| format!("Could not open the list of computers: {e}"))?;
    let page = WebviewUrl::App("other-computers.html".into());
    let window = WebviewWindowBuilder::new(&app, WINDOW, page)
        .title("Other computers")
        .inner_size(520.0, 820.0)
        .min_inner_size(360.0, 480.0)
        .on_navigation(stays_in_app)
        .build()
        .map_err(|e| e.to_string())?;
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            app.state::<remote_view::Computers>().stop();
        }
    });
    Ok(())
}

/// The main window is the app: this one goes with it, or it would keep the
/// app running with nothing in it.
pub fn close_with_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = window.destroy();
    }
}

/// Not the folder of `remote_session`: with one key for both, this computer
/// would answer where it is supposed to ask. A development build has its own
/// for the same reason, since it may run beside the installed app.
fn folder() -> &'static str {
    if cfg!(debug_assertions) {
        "other-computers-dev"
    } else {
        "other-computers"
    }
}
