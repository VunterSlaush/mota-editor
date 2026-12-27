//! The computer's end: it waits, and decides who comes in.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use iroh::endpoint::{Connection, Incoming};
use iroh::{Endpoint, EndpointId};
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio::time::timeout;

use crate::frame::{read_frame, write_frame, LONGEST_INTRODUCTION};
use crate::link::Link;
use crate::network::ALPN;
use crate::pairing::{PairingDesk, PairingOffer, Refusal, Verdict};
use crate::phone::Introduction;

/// How long a stranger may keep us waiting for its introduction.
const INTRODUCTION_PATIENCE: Duration = Duration::from_secs(10);

/// How long to leave a refused phone to read why.
const FAREWELL_PATIENCE: Duration = Duration::from_secs(2);

/// What the computer says back to an introduction.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Answer {
    Welcome { name: String },
    Refused(Refusal),
}

/// Listens for as long as it exists.
pub struct ComputerEnd {
    endpoint: Endpoint,
    desk: Arc<Mutex<PairingDesk>>,
    arrivals: mpsc::Receiver<Link>,
    listening: JoinHandle<()>,
}

impl ComputerEnd {
    /// `name` is what the phone will call this computer.
    pub fn listen(
        endpoint: Endpoint,
        name: String,
        paired: impl IntoIterator<Item = EndpointId>,
    ) -> Self {
        endpoint.set_alpns(vec![ALPN.to_vec()]);
        let desk = Arc::new(Mutex::new(PairingDesk::with_paired(paired)));
        let (admitted, arrivals) = mpsc::channel(1);
        let door = Door {
            desk: desk.clone(),
            name: name.into(),
            admitted,
        };
        let listening = tokio::spawn(door.answer_everyone(endpoint.clone()));
        Self {
            endpoint,
            desk,
            arrivals,
            listening,
        }
    }

    /// Puts a new code up and takes the previous one down.
    pub fn offer_pairing(&self) -> PairingOffer {
        let offer = PairingOffer::new(self.endpoint.addr());
        lock(&self.desk).open(offer.secret.clone(), Instant::now());
        offer
    }

    /// The next phone to be let in, or `None` once the network is gone.
    pub async fn next_phone(&mut self) -> Option<Link> {
        self.arrivals.recv().await
    }

    pub fn paired_phones(&self) -> Vec<EndpointId> {
        lock(&self.desk).paired()
    }

    /// Stops it coming back. A link it has open is the caller's to close.
    pub fn forget_phone(&self, phone: EndpointId) {
        lock(&self.desk).forget(phone);
    }

    pub async fn stop(self) {
        self.listening.abort();
        self.endpoint.close().await;
    }
}

fn lock(desk: &Mutex<PairingDesk>) -> MutexGuard<'_, PairingDesk> {
    desk.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Clone)]
struct Door {
    desk: Arc<Mutex<PairingDesk>>,
    name: Arc<str>,
    admitted: mpsc::Sender<Link>,
}

impl Door {
    /// Each caller gets a task, so one that says nothing holds up nobody.
    async fn answer_everyone(self, endpoint: Endpoint) {
        while let Some(caller) = endpoint.accept().await {
            tokio::spawn(self.clone().answer(caller));
        }
    }

    async fn answer(self, caller: Incoming) {
        let Ok(connection) = caller.await else { return };
        let welcome = timeout(INTRODUCTION_PATIENCE, self.hear(connection)).await;
        if let Ok(Some(link)) = welcome {
            // Nobody left to receive it means we are shutting down.
            let _ = self.admitted.send(link).await;
        }
    }

    /// `None` when the caller was refused, or left before it was not.
    async fn hear(&self, connection: Connection) -> Option<Link> {
        let (mut send, mut receive) = connection.accept_bi().await.ok()?;
        let introduction: Introduction =
            read_frame(&mut receive, LONGEST_INTRODUCTION).await.ok()?;
        if let Err(refusal) = self.admit(connection.remote_id(), &introduction) {
            write_frame(&mut send, &Answer::Refused(refusal))
                .await
                .ok()?;
            let _ = send.finish();
            let _ = timeout(FAREWELL_PATIENCE, connection.closed()).await;
            return None;
        }
        let welcome = Answer::Welcome {
            name: self.name.to_string(),
        };
        write_frame(&mut send, &welcome).await.ok()?;
        Some(Link::new(connection, introduction.name, (send, receive)))
    }

    /// Judges and pairs under one lock, so a code cannot admit two phones
    /// that arrive together.
    fn admit(&self, phone: EndpointId, introduction: &Introduction) -> Result<(), Refusal> {
        let mut desk = lock(&self.desk);
        match desk.judge(phone, introduction.secret.as_ref(), Instant::now()) {
            Verdict::Known => Ok(()),
            Verdict::MayPair => {
                desk.pair(phone);
                Ok(())
            }
            Verdict::Refused(refusal) => Err(refusal),
        }
    }
}
