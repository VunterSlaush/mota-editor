//! ⌘Q on macOS. The menu's own Quit ends the app there and then, and
//! nothing can hold it back — not even to say that an agent is in the
//! middle of something. This one closes the main window instead, which
//! asks first when it has to (`QuitApp` in the core) and is what ending
//! the app has always meant.
//!
//! Quitting from the Dock, or by logging out, still does not ask: macOS
//! gives an app built on tao no say in those.

use tauri::menu::{Menu, MenuEvent, MenuItem};
use tauri::{AppHandle, Manager};

const QUIT: &str = "quit-if-nothing-is-running";

/// The menu Tauri makes for every app, with another Quit in it.
pub fn build(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    if let Some(own) = menu.items()?.first().and_then(|first| first.as_submenu().cloned()) {
        // Quit is the last thing in it.
        own.remove_at(own.items()?.len().saturating_sub(1))?;
        let label = format!("Quit {}", app.package_info().name);
        own.append(&MenuItem::with_id(app, QUIT, label, true, Some("CmdOrCtrl+Q"))?)?;
    }
    Ok(menu)
}

pub fn on_event(app: &AppHandle, event: MenuEvent) {
    if event.id() != QUIT {
        return;
    }
    if let Some(main) = app.get_webview_window("main") {
        // Where the question will be, if there is one.
        let _ = main.unminimize();
        let _ = main.set_focus();
        let _ = main.close();
    }
}
