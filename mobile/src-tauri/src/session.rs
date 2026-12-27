//! Staying connected to one computer, whatever the network does.

use std::sync::Arc;
use std::time::Duration;

use remote_link::{
    connect, retry_waits, ConnectError, Endpoint, Introduction, Link, LinkMonitor, RouteKind,
};
use serde::Serialize;
use serde_json::Value;
use tokio::sync::{mpsc, Notify};
use tokio::time::{interval, sleep, sleep_until, Instant};

use crate::memory::KnownComputer;

const ROUTE_CHECK: Duration = Duration::from_secs(2);

/// How long a link may stay silent after the app comes back on screen. The
/// phone freezes an app it hides, so the link may have died unnoticed, and
/// iroh would take up to half a minute to be sure of it.
const PROOF_OF_LIFE: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum LinkState {
    Connecting {
        computer: String,
    },
    Online {
        computer: String,
        route: Option<RouteKind>,
        round_trip_ms: Option<u64>,
    },
    Offline {
        computer: String,
        why: String,
    },
    /// Final: only pairing again helps.
    Refused {
        computer: String,
        why: String,
    },
}

/// Where news of the link goes.
pub trait Screen: Clone + Send + Sync + 'static {
    fn link_changed(&self, state: LinkState);
    fn message(&self, message: Value);
}

pub struct Session<S> {
    pub endpoint: Endpoint,
    pub computer: KnownComputer,
    pub phone_name: String,
    pub to_send: mpsc::Receiver<Value>,
    pub on_screen_again: Arc<Notify>,
    pub screen: S,
}

impl<S: Screen> Session<S> {
    /// Starts with the link that pairing opened, when there is one. Ends
    /// only when the computer refuses this phone.
    pub async fn stay_connected(mut self, opened: Option<Link>) {
        if let Some(link) = opened {
            self.converse(link).await;
        }
        while let Ok(link) = self.reach().await {
            self.converse(link).await;
        }
    }

    /// Tries until it gets through, or is told not to.
    async fn reach(&self) -> Result<Link, ConnectError> {
        let introduction = Introduction {
            name: self.phone_name.clone(),
            secret: None,
        };
        let computer = || self.computer.name.clone();
        let mut waits = retry_waits();
        loop {
            tokio::select! {
                _ = sleep(waits.next().unwrap_or_default()) => {}
                _ = self.on_screen_again.notified() => waits = retry_waits(),
            }
            self.screen.link_changed(LinkState::Connecting {
                computer: computer(),
            });
            let address = self.computer.address.clone();
            let attempt = tokio::select! {
                attempt = connect(&self.endpoint, address, &introduction) => attempt,
                // Begun before the phone froze us, and going nowhere since.
                _ = self.on_screen_again.notified() => {
                    waits = retry_waits();
                    continue;
                }
            };
            match attempt {
                Err(refused @ ConnectError::Refused(_)) => {
                    let why = refused.to_string();
                    self.screen.link_changed(LinkState::Refused {
                        computer: computer(),
                        why,
                    });
                    return Err(refused);
                }
                Err(why) => {
                    let why = why.to_string();
                    self.screen.link_changed(LinkState::Offline {
                        computer: computer(),
                        why,
                    });
                }
                link => return link,
            }
        }
    }

    /// Carries messages both ways until the link is lost.
    async fn converse(&mut self, link: Link) {
        let Link {
            mut outbox,
            mut inbox,
            monitor,
            ..
        } = link;
        // Left over from before the break. The screen sends again whatever
        // was not answered, so sending these too would only repeat it.
        while self.to_send.try_recv().is_ok() {}

        let heard = Arc::new(Notify::new());
        let hearing = tokio::spawn({
            let (heard, screen) = (heard.clone(), self.screen.clone());
            async move {
                while let Ok(message) = inbox.receive().await {
                    heard.notify_one();
                    screen.message(message);
                }
            }
        });

        let mut route_check = interval(ROUTE_CHECK);
        let mut give_up_at: Option<Instant> = None;
        loop {
            tokio::select! {
                _ = monitor.closed() => break,
                _ = route_check.tick() => self.screen.link_changed(self.online(&monitor)),
                Some(message) = self.to_send.recv() => {
                    if outbox.send(&message).await.is_err() {
                        break;
                    }
                }
                _ = self.on_screen_again.notified() => {
                    give_up_at = Some(Instant::now() + PROOF_OF_LIFE);
                }
                _ = heard.notified() => give_up_at = None,
                _ = until(give_up_at) => break,
            }
        }
        monitor.close();
        hearing.abort();
    }

    fn online(&self, monitor: &LinkMonitor) -> LinkState {
        let route = monitor.route();
        LinkState::Online {
            computer: self.computer.name.clone(),
            route: route.map(|route| route.kind),
            round_trip_ms: route.map(|route| route.round_trip.as_millis() as u64),
        }
    }
}

async fn until(moment: Option<Instant>) {
    match moment {
        Some(moment) => sleep_until(moment).await,
        None => std::future::pending().await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use remote_link::{within_this_machine, Arrival, Arrivals, ComputerEnd, SecretKey};
    use serde_json::json;
    use tokio::time::timeout;

    #[derive(Debug, PartialEq)]
    enum Shown {
        Link(LinkState),
        Message(Value),
    }

    #[derive(Clone)]
    struct FakeScreen(mpsc::UnboundedSender<Shown>);

    impl Screen for FakeScreen {
        fn link_changed(&self, state: LinkState) {
            let _ = self.0.send(Shown::Link(state));
        }
        fn message(&self, message: Value) {
            let _ = self.0.send(Shown::Message(message));
        }
    }

    struct PhoneInHand {
        shown: mpsc::UnboundedReceiver<Shown>,
        say: mpsc::Sender<Value>,
        on_screen_again: Arc<Notify>,
    }

    impl PhoneInHand {
        async fn sees(&mut self, what: impl Fn(&Shown) -> bool) -> Shown {
            timeout(Duration::from_secs(30), async {
                loop {
                    let shown = self.shown.recv().await.expect("the session ended");
                    if what(&shown) {
                        return shown;
                    }
                }
            })
            .await
            .expect("it never showed")
        }

        async fn sees_online(&mut self) {
            self.sees(|shown| matches!(shown, Shown::Link(LinkState::Online { .. })))
                .await;
        }
    }

    /// A computer that knows this phone, and whoever comes to its door.
    struct Desk {
        computer: ComputerEnd,
        door: Arrivals,
    }

    impl Desk {
        async fn next_phone(&mut self) -> Option<Link> {
            match self.door.next().await? {
                Arrival::Phone(link) => Some(link),
                Arrival::WantsToPair(_) => panic!("this phone is paired already"),
            }
        }
    }

    async fn a_desk(key: &SecretKey, phone: &Endpoint) -> (Desk, KnownComputer) {
        let endpoint = within_this_machine(key.clone()).await.unwrap();
        let known = KnownComputer {
            name: "Desk".into(),
            address: endpoint.addr(),
        };
        let (computer, door) = ComputerEnd::listen(endpoint, "Desk".into(), [phone.id()]);
        (Desk { computer, door }, known)
    }

    fn a_session(endpoint: Endpoint, computer: KnownComputer) -> PhoneInHand {
        let (shown_to, shown) = mpsc::unbounded_channel();
        let (say, to_send) = mpsc::channel(8);
        let on_screen_again = Arc::new(Notify::new());
        let session = Session {
            endpoint,
            computer,
            phone_name: "Pocket".into(),
            to_send,
            on_screen_again: on_screen_again.clone(),
            screen: FakeScreen(shown_to),
        };
        tokio::spawn(session.stay_connected(None));
        PhoneInHand {
            shown,
            say,
            on_screen_again,
        }
    }

    async fn a_phone() -> Endpoint {
        within_this_machine(SecretKey::generate()).await.unwrap()
    }

    #[tokio::test]
    async fn messages_go_both_ways_once_connected() {
        let phone = a_phone().await;
        let (mut desk, known) = a_desk(&SecretKey::generate(), &phone).await;
        let mut hand = a_session(phone, known);
        let mut link = desk.next_phone().await.unwrap();
        hand.sees_online().await;

        hand.say.send(json!("up")).await.unwrap();
        assert_eq!(link.inbox.receive().await.unwrap(), json!("up"));
        link.outbox.send(&json!("down")).await.unwrap();
        hand.sees(|shown| *shown == Shown::Message(json!("down")))
            .await;
    }

    #[tokio::test]
    async fn it_comes_back_by_itself_when_the_link_breaks() {
        let phone = a_phone().await;
        let (mut desk, known) = a_desk(&SecretKey::generate(), &phone).await;
        let mut hand = a_session(phone, known);
        let first = desk.next_phone().await.unwrap();
        hand.sees_online().await;

        first.monitor.close();
        hand.sees(|shown| matches!(shown, Shown::Link(LinkState::Connecting { .. })))
            .await;
        desk.next_phone().await.unwrap();
        hand.sees_online().await;
    }

    #[tokio::test]
    async fn a_phone_that_was_removed_is_told_and_stops_trying() {
        let phone = a_phone().await;
        let (desk, known) = a_desk(&SecretKey::generate(), &phone).await;
        desk.computer.forget_phone(phone.id());
        let mut hand = a_session(phone, known);
        hand.sees(|shown| matches!(shown, Shown::Link(LinkState::Refused { .. })))
            .await;
        assert_eq!(hand.shown.recv().await, None);
    }

    #[tokio::test]
    async fn back_on_screen_a_silent_link_is_replaced() {
        let phone = a_phone().await;
        let (mut desk, known) = a_desk(&SecretKey::generate(), &phone).await;
        let mut hand = a_session(phone, known);
        let _silent = desk.next_phone().await.unwrap();
        hand.sees_online().await;

        hand.on_screen_again.notify_one();
        let again = timeout(PROOF_OF_LIFE * 3, desk.next_phone()).await;
        assert!(again.expect("it kept the silent link").is_some());
    }

    #[tokio::test]
    async fn back_on_screen_a_live_link_is_kept() {
        let phone = a_phone().await;
        let (mut desk, known) = a_desk(&SecretKey::generate(), &phone).await;
        let mut hand = a_session(phone, known);
        let mut link = desk.next_phone().await.unwrap();
        hand.sees_online().await;

        hand.on_screen_again.notify_one();
        link.outbox.send(&json!("alive")).await.unwrap();
        hand.sees(|shown| *shown == Shown::Message(json!("alive")))
            .await;
        let replaced = timeout(PROOF_OF_LIFE * 2, desk.next_phone()).await;
        assert!(replaced.is_err(), "it dropped a link that worked");
    }
}
