//! Mota Remote (ADR-0029): pairs with a computer, stays connected, and
//! carries messages both ways without reading them. The composition root
//! of the phone app.

mod memory;
mod session;
mod web_link;

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use memory::{KnownComputer, Memory};
use remote_link::{connect, over_the_internet, Endpoint, Introduction, Link, PairingOffer};
use serde_json::Value;
use session::{LinkState, Screen, Session};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::{mpsc, Notify, OnceCell};
use tokio::task::AbortHandle;

struct Running {
    say: mpsc::Sender<Value>,
    task: AbortHandle,
}

struct Phone {
    memory: Memory,
    endpoint: OnceCell<Endpoint>,
    on_screen_again: Arc<Notify>,
    running: Mutex<Option<Running>>,
}

impl Phone {
    /// Opened on first use, and then the same one for as long as the app
    /// lives: it is what notices that the network changed.
    async fn endpoint(&self) -> Result<Endpoint, String> {
        let open = || async {
            let key = self.memory.own_key().map_err(|why| why.to_string())?;
            over_the_internet(key).await.map_err(|why| why.to_string())
        };
        self.endpoint.get_or_try_init(open).await.cloned()
    }

    fn running(&self) -> MutexGuard<'_, Option<Running>> {
        self.running.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn start(&self, session: Session<AppHandle>, say: mpsc::Sender<Value>, opened: Option<Link>) {
        self.stop();
        let task = tokio::spawn(session.stay_connected(opened)).abort_handle();
        *self.running() = Some(Running { say, task });
    }

    fn stop(&self) {
        if let Some(running) = self.running().take() {
            running.task.abort();
        }
    }
}

impl Screen for AppHandle {
    fn link_changed(&self, state: LinkState) {
        let _ = self.emit("link", state);
    }

    fn message(&self, message: Value) {
        let _ = self.emit("message", message);
    }
}

fn phone_name() -> String {
    if cfg!(target_os = "ios") {
        "iPhone"
    } else {
        "Phone"
    }
    .to_owned()
}

async fn keep_connected(
    app: AppHandle,
    computer: KnownComputer,
    opened: Option<Link>,
) -> Result<(), String> {
    let phone = app.state::<Phone>();
    let (say, to_send) = mpsc::channel(32);
    let session = Session {
        endpoint: phone.endpoint().await?,
        computer,
        phone_name: phone_name(),
        to_send,
        on_screen_again: phone.on_screen_again.clone(),
        screen: app.clone(),
    };
    phone.start(session, say, opened);
    Ok(())
}

#[tauri::command]
async fn pair(app: AppHandle, phone: State<'_, Phone>, code: String) -> Result<(), String> {
    let offer = PairingOffer::from_code(&code).map_err(|why| why.to_string())?;
    let introduction = Introduction {
        name: phone_name(),
        secret: Some(offer.secret),
    };
    let endpoint = phone.endpoint().await?;
    let link = connect(&endpoint, offer.computer.clone(), &introduction)
        .await
        .map_err(|why| why.to_string())?;
    let computer = KnownComputer {
        name: link.peer.name.clone(),
        address: offer.computer,
    };
    phone
        .memory
        .remember(&computer)
        .map_err(|why| why.to_string())?;
    keep_connected(app, computer, Some(link)).await
}

#[tauri::command]
async fn resume(app: AppHandle, phone: State<'_, Phone>) -> Result<Option<String>, String> {
    let Some(computer) = phone.memory.computer() else {
        return Ok(None);
    };
    let name = computer.name.clone();
    keep_connected(app, computer, None).await?;
    Ok(Some(name))
}

#[tauri::command]
fn say(phone: State<'_, Phone>, message: Value) {
    if let Some(running) = phone.running().as_ref() {
        // Full means the link is stuck. The screen sends it again later.
        let _ = running.say.try_send(message);
    }
}

#[tauri::command]
async fn wake(phone: State<'_, Phone>) -> Result<(), String> {
    if let Some(endpoint) = phone.endpoint.get() {
        endpoint.network_change().await;
    }
    phone.on_screen_again.notify_one();
    Ok(())
}

#[tauri::command]
fn forget(phone: State<'_, Phone>) -> Result<(), String> {
    phone.stop();
    phone
        .memory
        .forget_computer()
        .map_err(|why| why.to_string())
}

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
    app.setup(|app| {
        app.manage(Phone {
            memory: Memory::in_folder(&app.path().app_data_dir()?)?,
            endpoint: OnceCell::new(),
            on_screen_again: Arc::default(),
            running: Mutex::default(),
        });
        Ok(())
    })
    .invoke_handler(tauri::generate_handler![
        pair,
        resume,
        say,
        wake,
        forget,
        open_external
    ])
    .run(tauri::generate_context!())
    .expect("the app could not start");
}
