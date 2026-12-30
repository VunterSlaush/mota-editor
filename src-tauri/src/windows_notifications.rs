//! Notifications on Windows (ADR-0036). Other systems use the plugin.
//!
//! Windows drops what an app it does not know wants to show, and reports
//! nothing. The installers introduce Mota through its Start menu shortcut; a
//! copy of the program on its own has to do that itself.
//!
//! The plugin could show one here too, but drops the click on it.

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use crate::runner;

const ICON: &[u8] = include_bytes!("../icons/128x128.png");

/// A click on it brings Mota to the front.
#[tauri::command]
pub async fn show_windows_notification(
    app: AppHandle,
    title: String,
    body: String,
) -> Result<(), String> {
    let id = app.config().identifier.clone();
    toast::show(&id, &title, &body, move || bring_to_front(&app))
}

fn bring_to_front(app: &AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
}

#[cfg(windows)]
mod toast {
    use tauri_winrt_notification::Toast;

    pub fn show(
        app_id: &str,
        title: &str,
        body: &str,
        on_click: impl Fn() + Send + 'static,
    ) -> Result<(), String> {
        Toast::new(app_id)
            .title(title)
            .text1(body)
            .sound(None) // as on the other systems
            .on_activated(move |_| {
                on_click();
                Ok(())
            })
            .show()
            .map_err(|e| e.to_string())
    }
}

#[cfg(not(windows))]
mod toast {
    pub fn show(_: &str, _: &str, _: &str, _: impl Fn()) -> Result<(), String> {
        Err("This is not Windows.".to_owned())
    }
}

/// At every start, because the program may have been copied to another
/// computer. Nothing waits for it.
pub fn introduce(app: &AppHandle) {
    if !cfg!(windows) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let id = &app.config().identifier;
        let registered = match app.path().app_config_dir() {
            Ok(home) => register(id, &app.package_info().name, &home).await,
            Err(e) => Err(e.to_string()),
        };
        if let Err(why) = registered {
            eprintln!("notifications: could not introduce Mota to Windows: {why}");
        }
    });
}

async fn register(id: &str, name: &str, home: &Path) -> Result<(), String> {
    let icon = place_icon(home).map_err(|e| e.to_string())?;
    write_value(id, "DisplayName", name).await?;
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

    /// Asks Windows itself, which keeps a list of what it has shown. Ignored
    /// because it leaves a trace: a notification, and an app in the registry.
    /// GitHub runs it, on a computer that is thrown away.
    #[cfg(windows)]
    #[tokio::test]
    #[ignore]
    async fn windows_shows_what_an_app_that_was_not_installed_has_to_say() {
        const ID: &str = "co.example.mota-notification-test";
        let home = tempfile::tempdir().unwrap();
        register(ID, "Mota test", home.path()).await.unwrap();
        toast::show(
            ID,
            "Claude is waiting <for> you",
            "Run \"npm test\" & more",
            || (),
        )
        .unwrap();
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        assert_eq!(
            shown(ID).await,
            ["Claude is waiting <for> you|Run \"npm test\" & more"]
        );
    }

    #[cfg(windows)]
    async fn shown(id: &str) -> Vec<String> {
        let script = format!(
            "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, \
               ContentType = WindowsRuntime] | Out-Null; \
             [Windows.UI.Notifications.ToastNotificationManager]::History.GetHistory('{id}') | \
             ForEach-Object {{ ($_.Content.GetElementsByTagName('text') | \
               ForEach-Object {{ $_.InnerText }}) -join '|' }}"
        );
        let args = ["-NoProfile", "-Command", &script].map(str::to_owned);
        let answer = runner::os_command("powershell", &args)
            .output()
            .await
            .unwrap();
        let told = String::from_utf8_lossy(&answer.stderr).into_owned();
        assert!(answer.status.success(), "{told}");
        String::from_utf8_lossy(&answer.stdout)
            .lines()
            .map(str::to_owned)
            .collect()
    }
}
