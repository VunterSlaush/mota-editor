//! Mota Remote (ADR-0029): follows and answers Mota from a phone. The
//! composition root of the phone app; the work is done in `remote-view`,
//! which the desktop app shares.

mod web_link;

use remote_view::{commands, pages};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

const OWN_NAME: &str = if cfg!(target_os = "ios") {
    "iPhone"
} else {
    "Phone"
};

/// The same name and rule as the desktop app's, so both screens share the
/// code that calls it. Off the main thread, because it waits for an answer.
#[tauri::command(async)]
fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    if !web_link::may_be_opened(&url) {
        return Err("Only http(s) and mailto links can be opened.".to_owned());
    }
    app.opener()
        .open_url(url, None::<String>)
        .map_err(|why| why.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Without its own click handler: the screen decides which links open.
    let opener = tauri_plugin_opener::Builder::new()
        .open_js_links_on_click(false)
        .build();
    let app = tauri::Builder::default().plugin(opener);
    #[cfg(mobile)]
    let app = app.plugin(tauri_plugin_barcode_scanner::init());
    remote_view::with_pages(app)
        .setup(|app| {
            let folder = app.path().app_data_dir()?;
            remote_view::prepare(app.handle(), &folder, OWN_NAME.to_owned())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::computers_known,
            commands::computers_pair,
            commands::computers_follow,
            commands::computers_say,
            commands::computers_wake,
            commands::computers_forget,
            pages::can_show_pages,
            pages::give_page_part,
            open_external,
        ])
        .run(tauri::generate_context!())
        .expect("the app could not start");
}
