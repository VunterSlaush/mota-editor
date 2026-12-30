//! Introduces Mota to Windows, so that its notifications are shown.
//!
//! Windows drops what an app it does not know wants to show, and reports
//! nothing. The installers introduce Mota through its Start menu shortcut; a
//! copy of the program on its own has to do that itself (ADR-0036). Other
//! systems need none of it.

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use crate::runner;

const ICON: &[u8] = include_bytes!("../icons/128x128.png");

/// At every start, because the program may have been copied to another
/// computer. Nothing waits for it.
pub fn introduce(app: &AppHandle) {
    if !cfg!(windows) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(why) = register(&app).await {
            eprintln!("notifications: could not introduce Mota to Windows: {why}");
        }
    });
}

async fn register(app: &AppHandle) -> Result<(), String> {
    let home = app.path().app_config_dir().map_err(|e| e.to_string())?;
    let icon = place_icon(&home).map_err(|e| e.to_string())?;
    // The id the notification plugin signs with.
    let id = &app.config().identifier;
    write_value(id, "DisplayName", &app.package_info().name).await?;
    write_value(id, "IconUri", &icon.to_string_lossy()).await
}

/// Windows reads the icon from a file, and the program is all there is.
fn place_icon(home: &Path) -> std::io::Result<PathBuf> {
    let icon = home.join("notification-icon.png");
    std::fs::create_dir_all(home)?;
    std::fs::write(&icon, ICON)?;
    Ok(icon)
}

async fn write_value(id: &str, name: &str, value: &str) -> Result<(), String> {
    let written = runner::os_command("reg", &registry_args(id, name, value))
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if written.status.success() {
        return Ok(());
    }
    Err(String::from_utf8_lossy(&written.stderr).trim().to_owned())
}

/// Of the user alone, which takes no administrator.
fn registry_args(id: &str, name: &str, value: &str) -> Vec<String> {
    let key = format!(r"HKCU\Software\Classes\AppUserModelId\{id}");
    ["add", &key, "/v", name, "/t", "REG_SZ", "/d", value, "/f"]
        .map(str::to_owned)
        .to_vec()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_value_goes_under_the_apps_own_id() {
        let args = registry_args("com.example.app", "DisplayName", "My App");
        assert_eq!(
            args,
            [
                "add",
                r"HKCU\Software\Classes\AppUserModelId\com.example.app",
                "/v",
                "DisplayName",
                "/t",
                "REG_SZ",
                "/d",
                "My App",
                "/f"
            ]
        );
    }

    #[test]
    fn the_icon_is_put_where_windows_can_read_it() {
        let home = tempfile::tempdir().unwrap();
        let new_folder = home.path().join("mota");
        let icon = place_icon(&new_folder).unwrap();
        assert_eq!(std::fs::read(&icon).unwrap(), ICON);
        assert_eq!(place_icon(&new_folder).unwrap(), icon); // the next start
    }
}
