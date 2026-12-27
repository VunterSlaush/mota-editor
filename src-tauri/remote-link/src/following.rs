//! The computers a device follows, each over a link of its own.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use iroh::Endpoint;
use serde_json::Value;
use tokio::sync::{mpsc, Notify, OnceCell};
use tokio::task::AbortHandle;

use crate::link::Link;
use crate::memory::{KnownComputer, Memory};
use crate::network::over_the_internet;
use crate::pairing::PairingOffer;
use crate::phone::{connect, Introduction};
use crate::session::{Screen, Session};

/// How many messages may wait for a session to take them.
const WAITING_MESSAGES: usize = 32;

struct Running {
    say: mpsc::Sender<Value>,
    on_screen_again: Arc<Notify>,
    task: AbortHandle,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.task.abort();
    }
}

pub struct Following<S> {
    memory: Memory,
    /// What the computers are told this device is called.
    own_name: String,
    screen: S,
    endpoint: OnceCell<Endpoint>,
    /// Opened by pairing, for `follow` to go on with.
    just_paired: Mutex<HashMap<String, Link>>,
    running: Mutex<HashMap<String, Running>>,
}

impl<S: Screen> Following<S> {
    pub fn new(memory: Memory, own_name: String, screen: S) -> Self {
        Self {
            memory,
            own_name,
            screen,
            endpoint: OnceCell::new(),
            just_paired: Mutex::default(),
            running: Mutex::default(),
        }
    }

    pub fn known(&self) -> Vec<KnownComputer> {
        self.memory.computers()
    }

    /// Resolves once the user has accepted this device over there. Every
    /// error is a sentence for the user.
    pub async fn pair(&self, code: &str) -> Result<KnownComputer, String> {
        let offer = PairingOffer::from_code(code).map_err(|why| why.to_string())?;
        let introduction = Introduction {
            name: self.own_name.clone(),
            secret: Some(offer.secret),
        };
        let endpoint = self.endpoint().await?;
        let link = connect(&endpoint, offer.computer.clone(), &introduction)
            .await
            .map_err(|why| why.to_string())?;
        let computer = KnownComputer {
            name: link.peer.name.clone(),
            address: offer.computer,
        };
        self.memory
            .remember(&computer)
            .map_err(|why| why.to_string())?;
        lock(&self.just_paired).insert(computer.id(), link);
        Ok(computer)
    }

    /// Stays connected to a known computer from now on, and tells the screen
    /// about it. Begins afresh if it already was.
    pub async fn follow(&self, computer_id: &str) -> Result<(), String> {
        let computer = self
            .known()
            .into_iter()
            .find(|computer| computer.id() == computer_id)
            .ok_or("This device is not paired with that computer.")?;
        let endpoint = self.endpoint().await?;
        let opened = lock(&self.just_paired).remove(computer_id);
        let (say, to_send) = mpsc::channel(WAITING_MESSAGES);
        let on_screen_again = Arc::new(Notify::new());
        let session = Session {
            endpoint,
            computer,
            own_name: self.own_name.clone(),
            to_send,
            on_screen_again: on_screen_again.clone(),
            screen: self.screen.clone(),
        };
        // The old one first, or it could still speak after the new one has.
        lock(&self.running).remove(computer_id);
        let task = tokio::spawn(session.stay_connected(opened)).abort_handle();
        let running = Running {
            say,
            on_screen_again,
            task,
        };
        lock(&self.running).insert(computer_id.to_owned(), running);
        Ok(())
    }

    pub fn say(&self, computer_id: &str, message: Value) {
        if let Some(running) = lock(&self.running).get(computer_id) {
            // Full means the link is stuck. The screen sends it again later.
            let _ = running.say.try_send(message);
        }
    }

    /// The app is on screen again: whatever was open may be long dead.
    pub async fn wake(&self) {
        if let Some(endpoint) = self.endpoint.get() {
            endpoint.network_change().await;
        }
        for running in lock(&self.running).values() {
            running.on_screen_again.notify_one();
        }
    }

    pub fn forget(&self, computer_id: &str) -> Result<(), String> {
        lock(&self.running).remove(computer_id);
        lock(&self.just_paired).remove(computer_id);
        self.memory
            .forget(computer_id)
            .map_err(|why| why.to_string())
    }

    /// Hangs up on all of them. They stay known.
    pub fn stop(&self) {
        lock(&self.running).clear();
        lock(&self.just_paired).clear();
    }

    /// Opened on first use, and then the same one for as long as the app
    /// lives: it is what notices that the network changed.
    async fn endpoint(&self) -> Result<Endpoint, String> {
        let open = || async {
            let key = self.memory.own_key().map_err(|why| why.to_string())?;
            over_the_internet(key).await.map_err(|why| why.to_string())
        };
        self.endpoint.get_or_try_init(open).await.cloned()
    }
}

fn lock<T>(shared: &Mutex<T>) -> MutexGuard<'_, T> {
    shared.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::session::LinkState;
    use crate::{within_this_machine, Arrival, Arrivals, ComputerEnd, SecretKey};
    use serde_json::json;
    use tokio::time::timeout;

    #[derive(Clone)]
    struct FakeScreen(mpsc::UnboundedSender<(String, Value)>);

    impl Screen for FakeScreen {
        fn link_changed(&self, computer_id: &str, state: LinkState) {
            let _ = self
                .0
                .send((computer_id.into(), serde_json::to_value(state).unwrap()));
        }
        fn message(&self, computer_id: &str, message: Value) {
            let _ = self.0.send((computer_id.into(), message));
        }
    }

    /// A computer in the same room, and what comes to its door.
    struct Desk {
        end: ComputerEnd,
        door: Arrivals,
        address: iroh::EndpointAddr,
    }

    impl Desk {
        async fn new(name: &str) -> Self {
            let endpoint = within_this_machine(SecretKey::generate()).await.unwrap();
            let address = endpoint.addr();
            let (end, door) = ComputerEnd::listen(endpoint, name.into(), []);
            Self { end, door, address }
        }

        fn id(&self) -> String {
            self.address.id.to_string()
        }

        /// Its code with the address of this room, which a real one, meant
        /// for a home network, holds as well.
        fn code(&self) -> String {
            let mut offer = self.end.offer_pairing();
            offer.computer = self.address.clone();
            offer.to_code()
        }

        async fn accepts(&mut self) {
            match self.door.next().await.unwrap() {
                Arrival::WantsToPair(request) => request.accept(),
                Arrival::Phone(_) => panic!("it was let in without asking"),
            }
        }

        async fn link(&mut self) -> Link {
            match timeout(Duration::from_secs(20), self.door.next()).await {
                Ok(Some(Arrival::Phone(link))) => link,
                _ => panic!("nobody came"),
            }
        }
    }

    struct Hand {
        following: Following<FakeScreen>,
        shown: mpsc::UnboundedReceiver<(String, Value)>,
        _folder: tempfile::TempDir,
    }

    impl Hand {
        async fn new() -> Self {
            let folder = tempfile::tempdir().unwrap();
            let (screen, shown) = mpsc::unbounded_channel();
            let memory = Memory::in_folder(folder.path()).unwrap();
            let following = Following::new(memory, "Pocket".into(), FakeScreen(screen));
            let endpoint = within_this_machine(SecretKey::generate()).await.unwrap();
            following.endpoint.set(endpoint).unwrap();
            Self {
                following,
                shown,
                _folder: folder,
            }
        }

        async fn pairs_with(&self, desk: &mut Desk) -> Link {
            let code = desk.code();
            let (paired, ()) = tokio::join!(self.following.pair(&code), desk.accepts());
            self.following.follow(&paired.unwrap().id()).await.unwrap();
            desk.link().await
        }

        async fn hears(&mut self, from: &str, what: &Value) {
            timeout(Duration::from_secs(20), async {
                while self.shown.recv().await.unwrap() != (from.to_owned(), what.clone()) {}
            })
            .await
            .expect("it was not heard");
        }
    }

    #[tokio::test]
    async fn two_computers_are_followed_at_once_and_told_apart() {
        let (mut desk, mut laptop) = (Desk::new("Desk").await, Desk::new("Laptop").await);
        let mut hand = Hand::new().await;
        let mut to_desk = hand.pairs_with(&mut desk).await;
        let mut to_laptop = hand.pairs_with(&mut laptop).await;
        let names: Vec<_> = hand.following.known().into_iter().map(|c| c.name).collect();
        assert_eq!(names, ["Desk", "Laptop"]);

        to_laptop.outbox.send(&json!("from laptop")).await.unwrap();
        hand.hears(&laptop.id(), &json!("from laptop")).await;
        to_desk.outbox.send(&json!("from desk")).await.unwrap();
        hand.hears(&desk.id(), &json!("from desk")).await;

        hand.following.say(&desk.id(), json!("to desk"));
        assert_eq!(to_desk.inbox.receive().await.unwrap(), json!("to desk"));
        hand.following.say(&laptop.id(), json!("to laptop"));
        assert_eq!(to_laptop.inbox.receive().await.unwrap(), json!("to laptop"));
    }

    #[tokio::test]
    async fn forgetting_one_leaves_the_other_connected() {
        let (mut desk, mut laptop) = (Desk::new("Desk").await, Desk::new("Laptop").await);
        let mut hand = Hand::new().await;
        let mut to_desk = hand.pairs_with(&mut desk).await;
        let mut to_laptop = hand.pairs_with(&mut laptop).await;

        hand.following.forget(&desk.id()).unwrap();
        assert!(hand.following.follow(&desk.id()).await.is_err());
        assert!(to_desk.inbox.receive().await.is_err());
        to_laptop.outbox.send(&json!("still here")).await.unwrap();
        hand.hears(&laptop.id(), &json!("still here")).await;
    }

    #[tokio::test]
    async fn stopping_hangs_up_and_following_again_needs_no_code() {
        let mut desk = Desk::new("Desk").await;
        let hand = Hand::new().await;
        let mut link = hand.pairs_with(&mut desk).await;
        hand.following.stop();
        assert!(link.inbox.receive().await.is_err());

        hand.following.follow(&desk.id()).await.unwrap();
        desk.link().await;
    }

    #[tokio::test]
    async fn what_is_not_a_code_is_said_to_be_none() {
        let hand = Hand::new().await;
        let refused = hand.following.pair("https://example.com").await;
        assert!(refused.unwrap_err().contains("not a Mota pairing code"));
        assert_eq!(hand.following.known(), []);
    }
}
