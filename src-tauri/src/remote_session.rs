//! Remote control (ADR-0029): paired phones on one side, the app's own
//! frontend on the other.
//!
//! What a phone may ask for is not decided here. Messages are passed on
//! unread in both directions, and the frontend core checks each one
//! against what is on screen. This decides only who is connected.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use base64::Engine as _;
use qrcode::{render::svg, QrCode};
use remote_link::{
    over_the_internet, Arrival, Arrivals, ComputerEnd, Endpoint, Link, LinkMonitor, Outbox,
    PairingRequest, OFFER_LIFETIME,
};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{oneshot, Mutex as AsyncMutex};
use tokio::time::timeout;

use crate::commands::run_blocking;
use crate::remote_book::{PairedPhone, RemoteBook};
use crate::stay_awake::Awake;
use crate::{phone_alerts, phone_files, phone_folders, runner};

/// One topic for every phone, with its id as discriminator.
const REMOTE_EVENT: &str = "remote-event";

/// How long to wait for a way in from outside before showing a code. After
/// that it is shown anyway: at home it works without one.
const REACHABLE_PATIENCE: Duration = Duration::from_secs(10);

/// How long quitting may be held up to say goodbye.
const FAREWELL_PATIENCE: Duration = Duration::from_millis(500);

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum RemoteEvent {
    Asked { phone: PairedPhone },
    Withdrawn { phone_id: String },
    Connected { phone: PairedPhone },
    Disconnected { phone_id: String },
    Received { phone_id: String, message: Value },
}

type Tell = Box<dyn Fn(RemoteEvent) + Send + Sync>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingCode {
    picture: String,
    /// The same, for a computer, which has no camera to point at it.
    text: String,
    lifetime_ms: u128,
}

struct OpenLink {
    /// Its own lock, so that a phone that takes its time holds up nobody
    /// else. Also what tells this link from the one that replaces it.
    outbox: Arc<AsyncMutex<Outbox>>,
    monitor: LinkMonitor,
}

/// Remote control while it is on.
struct Switchboard {
    computer: ComputerEnd,
    book: RemoteBook,
    questions: Mutex<HashMap<String, oneshot::Sender<()>>>,
    links: Mutex<HashMap<String, OpenLink>>,
    tell: Tell,
}

impl Switchboard {
    fn open(endpoint: Endpoint, name: String, book: RemoteBook, tell: Tell) -> Arc<Self> {
        let paired: Vec<_> = book
            .phones()
            .iter()
            .filter_map(|p| p.id.parse().ok())
            .collect();
        let (computer, arrivals) = ComputerEnd::listen(endpoint, name, paired);
        let switchboard = Arc::new(Self {
            computer,
            book,
            questions: Mutex::default(),
            links: Mutex::default(),
            tell,
        });
        tokio::spawn(switchboard.clone().answer_the_door(arrivals));
        switchboard
    }

    async fn answer_the_door(self: Arc<Self>, mut arrivals: Arrivals) {
        while let Some(arrival) = arrivals.next().await {
            match arrival {
                Arrival::WantsToPair(request) => {
                    tokio::spawn(self.clone().ask(request));
                }
                Arrival::Phone(link) => self.connect(link),
            }
        }
    }

    /// Puts the question to the user, for as long as the phone waits.
    async fn ask(self: Arc<Self>, mut request: PairingRequest) {
        let phone = PairedPhone::from(&request.phone);
        let phone_id = phone.id.clone();
        let (yes, answered) = oneshot::channel();
        lock(&self.questions).insert(phone_id.clone(), yes);
        (self.tell)(RemoteEvent::Asked { phone });
        tokio::select! {
            answer = answered => if answer.is_ok() { request.accept() },
            () = request.withdrawn() => {
                lock(&self.questions).remove(&phone_id);
                (self.tell)(RemoteEvent::Withdrawn { phone_id });
            }
        }
    }

    fn accept(&self, phone_id: &str) {
        if let Some(yes) = lock(&self.questions).remove(phone_id) {
            // Nobody left to hear it means the phone has just given up.
            let _ = yes.send(());
        }
    }

    /// A question that goes unanswered is a no.
    fn decline(&self, phone_id: &str) {
        lock(&self.questions).remove(phone_id);
    }

    /// A phone that comes back takes the place of its old link, which can
    /// take half a minute to be noticed as gone.
    fn connect(self: &Arc<Self>, link: Link) {
        let phone = PairedPhone::from(&link.peer);
        // Held until the phone is on every list, as `forget` holds it until
        // it is on none.
        let mut links = lock(&self.links);
        // It was paired when it knocked. It can hold up its own welcome for
        // as long as it likes, and be removed meanwhile.
        if !self.computer.paired_phones().contains(&link.peer.id) {
            link.monitor.close();
            return;
        }
        if let Err(e) = self.book.remember(&phone) {
            eprintln!("remote control: could not save the list of phones: {e}");
        }
        let outbox = Arc::new(AsyncMutex::new(link.outbox));
        let open = OpenLink {
            outbox: outbox.clone(),
            monitor: link.monitor.clone(),
        };
        if let Some(old) = links.insert(phone.id.clone(), open) {
            old.monitor.close();
        }
        drop(links);
        (self.tell)(RemoteEvent::Connected {
            phone: phone.clone(),
        });

        let switchboard = self.clone();
        let mut inbox = link.inbox;
        tokio::spawn(async move {
            while let Ok(message) = inbox.receive().await {
                if !switchboard.is_current(&phone.id, &outbox) {
                    return;
                }
                let phone_id = phone.id.clone();
                (switchboard.tell)(RemoteEvent::Received { phone_id, message });
            }
            link.monitor.close();
            switchboard.disconnect(phone.id, &outbox);
        });
    }

    fn is_current(&self, phone_id: &str, outbox: &Arc<AsyncMutex<Outbox>>) -> bool {
        lock(&self.links)
            .get(phone_id)
            .is_some_and(|open| Arc::ptr_eq(&open.outbox, outbox))
    }

    /// Says nothing about a link that was replaced: the phone is here.
    fn disconnect(&self, phone_id: String, outbox: &Arc<AsyncMutex<Outbox>>) {
        if self.is_current(&phone_id, outbox) {
            lock(&self.links).remove(&phone_id);
            (self.tell)(RemoteEvent::Disconnected { phone_id });
        }
    }

    async fn send(&self, phone_id: &str, message: &Value) -> Result<(), String> {
        let outbox = lock(&self.links)
            .get(phone_id)
            .map(|open| open.outbox.clone());
        let outbox = outbox.ok_or("That phone is not connected.")?;
        let mut outbox = outbox.lock().await;
        outbox.send(message).await.map_err(|e| e.to_string())
    }

    fn forget(&self, phone_id: &str) -> Result<(), String> {
        let mut links = lock(&self.links);
        if let Ok(key) = phone_id.parse() {
            self.computer.forget_phone(key);
        }
        if let Some(open) = links.remove(phone_id) {
            open.monitor.close();
        }
        self.book
            .forget(phone_id)
            .map_err(|e| format!("Could not save the list of phones: {e}"))
    }

    async fn close(&self) {
        self.computer.stop().await;
    }
}

fn lock<T>(shared: &Mutex<T>) -> MutexGuard<'_, T> {
    shared.lock().unwrap_or_else(PoisonError::into_inner)
}

struct Running {
    switchboard: Arc<Switchboard>,
    _awake: Awake,
}

/// Remote control, on or off.
#[derive(Default)]
pub struct RemoteSession(AsyncMutex<Option<Running>>);

impl RemoteSession {
    async fn switchboard(&self) -> Result<Arc<Switchboard>, String> {
        let running = self.0.lock().await;
        running
            .as_ref()
            .map(|on| on.switchboard.clone())
            .ok_or_else(|| "Remote control is off.".to_owned())
    }

    /// Whatever was running is closed first: two ends with one key would
    /// take each other's phones.
    async fn replace(&self, app: &AppHandle) -> Result<Vec<PairedPhone>, String> {
        let mut running = self.0.lock().await;
        if let Some(old) = running.take() {
            old.switchboard.close().await;
        }
        let book = open_book(app)?;
        let phones = book.phones();
        let endpoint = over_the_internet(book.own_key()?)
            .await
            .map_err(|e| e.to_string())?;
        let app = app.clone();
        let tell: Tell = Box::new(move |event| {
            let _ = app.emit(REMOTE_EVENT, event);
        });
        *running = Some(Running {
            switchboard: Switchboard::open(endpoint, computer_name().await, book, tell),
            _awake: Awake::stay(),
        });
        Ok(phones)
    }

    async fn stop(&self) {
        if let Some(running) = self.0.lock().await.take() {
            running.switchboard.close().await;
        }
    }

    pub fn hang_up_on_exit(&self) {
        let _ =
            tauri::async_runtime::block_on(async { timeout(FAREWELL_PATIENCE, self.stop()).await });
    }
}

/// A development build keeps its own key. It shares every other file with
/// the installed app, and may be running beside it.
fn open_book(app: &AppHandle) -> Result<RemoteBook, String> {
    let folder = if cfg!(debug_assertions) {
        "remote-dev"
    } else {
        "remote"
    };
    let home = app.path().app_config_dir().map_err(|e| e.to_string())?;
    RemoteBook::open(home.join(folder)).map_err(|e| format!("Could not open {folder}: {e}"))
}

/// What the other end calls this computer. `hostname` is on every system we run
/// on, and one without it still gets a name.
pub(crate) async fn computer_name() -> String {
    let output = runner::os_command("hostname", &[]).output().await;
    let said = output
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    match said.trim().trim_end_matches(".local") {
        "" => "Computer".to_owned(),
        name => name.to_owned(),
    }
}

fn picture_of(code: &str) -> Result<String, String> {
    let drawn = QrCode::new(code).map_err(|e| e.to_string())?;
    let picture = drawn
        .render::<svg::Color>()
        .min_dimensions(240, 240)
        .build();
    let encoded = base64::engine::general_purpose::STANDARD.encode(picture);
    Ok(format!("data:image/svg+xml;base64,{encoded}"))
}

#[tauri::command]
pub async fn remote_start(
    app: AppHandle,
    remote: State<'_, RemoteSession>,
) -> Result<Vec<PairedPhone>, String> {
    remote.replace(&app).await
}

#[tauri::command]
pub async fn remote_stop(remote: State<'_, RemoteSession>) -> Result<(), String> {
    remote.stop().await;
    Ok(())
}

#[tauri::command]
pub async fn remote_show_code(remote: State<'_, RemoteSession>) -> Result<PairingCode, String> {
    let switchboard = remote.switchboard().await?;
    let _ = timeout(
        REACHABLE_PATIENCE,
        switchboard.computer.reachable_from_anywhere(),
    )
    .await;
    let text = switchboard.computer.offer_pairing().to_code();
    Ok(PairingCode {
        picture: picture_of(&text)?,
        text,
        lifetime_ms: OFFER_LIFETIME.as_millis(),
    })
}

#[tauri::command]
pub async fn remote_hide_code(remote: State<'_, RemoteSession>) -> Result<(), String> {
    remote.switchboard().await?.computer.withdraw_offer();
    Ok(())
}

#[tauri::command]
pub async fn remote_accept_phone(
    remote: State<'_, RemoteSession>,
    phone_id: String,
) -> Result<(), String> {
    remote.switchboard().await?.accept(&phone_id);
    Ok(())
}

#[tauri::command]
pub async fn remote_decline_phone(
    remote: State<'_, RemoteSession>,
    phone_id: String,
) -> Result<(), String> {
    remote.switchboard().await?.decline(&phone_id);
    Ok(())
}

#[tauri::command]
pub async fn remote_forget_phone(
    remote: State<'_, RemoteSession>,
    phone_id: String,
) -> Result<(), String> {
    remote.switchboard().await?.forget(&phone_id)
}

#[tauri::command]
pub async fn remote_send(
    remote: State<'_, RemoteSession>,
    phone_id: String,
    message: Value,
) -> Result<(), String> {
    remote.switchboard().await?.send(&phone_id, &message).await
}

#[tauri::command]
pub async fn remote_save_file(name: String, data: String) -> Result<String, String> {
    let folder = std::env::temp_dir().join("mota-editor").join("from-phone");
    let path = run_blocking(move || phone_files::save(&folder, &name, &data)).await?;
    path.into_os_string()
        .into_string()
        .map_err(|_| "The temp folder has a name that cannot be passed on.".to_owned())
}

#[tauri::command]
pub async fn remote_read_file(path: String, within: Option<String>) -> Result<String, String> {
    run_blocking(move || phone_files::read(&path, within.as_deref())).await
}

#[tauri::command]
pub async fn remote_list_folder(path: Option<String>) -> Result<phone_folders::Folder, String> {
    run_blocking(move || phone_folders::list(path.as_deref())).await
}

#[tauri::command]
pub async fn remote_create_folder(within: String, name: String) -> Result<(), String> {
    run_blocking(move || phone_folders::create(within.as_ref(), &name)).await
}

#[tauri::command]
pub async fn remote_send_alert(channel: String, alert: phone_alerts::Alert) -> Result<(), String> {
    phone_alerts::send(&channel, alert).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use remote_link::{connect, within_this_machine, EndpointAddr, Introduction, SecretKey};
    use serde_json::json;
    use tokio::sync::mpsc;

    /// A running switchboard, what it says, and a phone in the same room.
    struct Scene {
        switchboard: Arc<Switchboard>,
        said: mpsc::UnboundedReceiver<RemoteEvent>,
        address: EndpointAddr,
        phone: Endpoint,
        home: tempfile::TempDir,
    }

    async fn a_scene() -> Scene {
        let endpoint = within_this_machine(SecretKey::generate()).await.unwrap();
        let address = endpoint.addr();
        let home = tempfile::tempdir().unwrap();
        let book = RemoteBook::open(home.path().to_owned()).unwrap();
        let (tell, said) = mpsc::unbounded_channel();
        let tell: Tell = Box::new(move |event| tell.send(event).unwrap_or_default());
        Scene {
            switchboard: Switchboard::open(endpoint, "Desk".into(), book, tell),
            said,
            address,
            phone: within_this_machine(SecretKey::generate()).await.unwrap(),
            home,
        }
    }

    impl Scene {
        fn phone_id(&self) -> String {
            self.phone.id().to_string()
        }

        fn paired_phone(&self) -> PairedPhone {
            PairedPhone {
                id: self.phone_id(),
                name: "Pocket".into(),
            }
        }

        async fn next_event(&mut self) -> RemoteEvent {
            self.said.recv().await.unwrap()
        }

        /// Scans a code, and is accepted.
        async fn pair(&mut self) -> Link {
            let offer = self.switchboard.computer.offer_pairing();
            let introduction = introduction(Some(offer.secret));
            let phone = self.phone.clone();
            let address = self.address.clone();
            let scanning =
                tokio::spawn(async move { connect(&phone, address, &introduction).await });
            assert_eq!(
                self.next_event().await,
                RemoteEvent::Asked {
                    phone: self.paired_phone()
                }
            );
            self.switchboard.accept(&self.phone_id());
            let link = scanning.await.unwrap().unwrap();
            assert_eq!(
                self.next_event().await,
                RemoteEvent::Connected {
                    phone: self.paired_phone()
                }
            );
            link
        }

        async fn come_back(&self) -> Result<Link, remote_link::ConnectError> {
            connect(&self.phone, self.address.clone(), &introduction(None)).await
        }
    }

    fn introduction(secret: Option<remote_link::PairingSecret>) -> Introduction {
        Introduction {
            name: "Pocket".into(),
            secret,
        }
    }

    #[tokio::test]
    async fn an_accepted_phone_is_connected_and_remembered() {
        let mut scene = a_scene().await;
        let mut link = scene.pair().await;
        let book = RemoteBook::open(scene.home.path().to_owned()).unwrap();
        assert_eq!(book.phones(), [scene.paired_phone()]);

        link.outbox.send(&json!({ "type": "watch" })).await.unwrap();
        let phone_id = scene.phone_id();
        let message = json!({ "type": "watch" });
        assert_eq!(
            scene.next_event().await,
            RemoteEvent::Received { phone_id, message }
        );

        scene
            .switchboard
            .send(&scene.phone_id(), &json!({ "type": "tabs" }))
            .await
            .unwrap();
        assert_eq!(
            link.inbox.receive().await.unwrap(),
            json!({ "type": "tabs" })
        );
    }

    #[tokio::test]
    async fn a_declined_phone_stays_out() {
        let mut scene = a_scene().await;
        let offer = scene.switchboard.computer.offer_pairing();
        let introduction = introduction(Some(offer.secret));
        let scanning = {
            let (phone, address) = (scene.phone.clone(), scene.address.clone());
            tokio::spawn(async move { connect(&phone, address, &introduction).await })
        };
        scene.next_event().await;
        scene.switchboard.decline(&scene.phone_id());
        assert!(scanning.await.unwrap().is_err());
        assert!(scene.come_back().await.is_err());
        assert!(scene.switchboard.book.phones().is_empty());
    }

    #[tokio::test]
    async fn whoever_is_removed_while_being_let_in_stays_out() {
        let mut scene = a_scene().await;
        // Its other end is the computer, which is on no list of phones.
        let link = scene.pair().await;
        let nobody = link.peer.id.to_string();
        scene.switchboard.connect(link);
        assert!(!lock(&scene.switchboard.links).contains_key(&nobody));
        assert_eq!(scene.switchboard.book.phones(), [scene.paired_phone()]);
    }

    #[tokio::test]
    async fn a_phone_that_comes_back_replaces_its_old_link_without_a_goodbye() {
        let mut scene = a_scene().await;
        let mut old = scene.pair().await;
        let mut new = scene.come_back().await.unwrap();
        assert_eq!(
            scene.next_event().await,
            RemoteEvent::Connected {
                phone: scene.paired_phone()
            }
        );
        assert!(old.inbox.receive().await.is_err());

        scene
            .switchboard
            .send(&scene.phone_id(), &json!(1))
            .await
            .unwrap();
        assert_eq!(new.inbox.receive().await.unwrap(), json!(1));
        new.monitor.close();
        let phone_id = scene.phone_id();
        assert_eq!(
            scene.next_event().await,
            RemoteEvent::Disconnected { phone_id }
        );
        assert!(scene
            .switchboard
            .send(&scene.phone_id(), &json!(2))
            .await
            .is_err());
    }

    #[tokio::test]
    async fn a_forgotten_phone_is_hung_up_on_and_cannot_come_back() {
        let mut scene = a_scene().await;
        let mut link = scene.pair().await;
        scene.switchboard.forget(&scene.phone_id()).unwrap();
        assert!(link.inbox.receive().await.is_err());
        assert!(scene.come_back().await.is_err());
        assert!(scene.switchboard.book.phones().is_empty());
    }

    #[tokio::test]
    async fn turning_it_off_hangs_up() {
        let mut scene = a_scene().await;
        let mut link = scene.pair().await;
        scene.switchboard.close().await;
        assert!(link.inbox.receive().await.is_err());
    }

    #[test]
    fn events_reach_the_frontend_in_its_own_spelling() {
        let event = RemoteEvent::Received {
            phone_id: "p1".into(),
            message: json!([1]),
        };
        assert_eq!(
            serde_json::to_value(event).unwrap(),
            json!({ "kind": "received", "phoneId": "p1", "message": [1] })
        );
    }

    #[test]
    fn a_code_is_a_picture_and_the_time_it_works_for() {
        let picture = picture_of("mota:example").unwrap();
        assert!(picture.starts_with("data:image/svg+xml;base64,"));
        let code = PairingCode {
            picture: "p".into(),
            text: "t".into(),
            lifetime_ms: OFFER_LIFETIME.as_millis(),
        };
        assert_eq!(
            serde_json::to_value(code).unwrap(),
            json!({ "picture": "p", "text": "t", "lifetimeMs": 300_000 })
        );
    }
}
