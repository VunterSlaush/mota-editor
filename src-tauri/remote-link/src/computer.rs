//! The computer's end: it waits, and decides who comes in.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use iroh::endpoint::{Connection, Incoming, RecvStream, SendStream};
use iroh::{Endpoint, EndpointId};
use serde::{Deserialize, Serialize};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio::time::timeout;

use crate::frame::{read_frame, write_frame, LONGEST_INTRODUCTION};
use crate::link::{Link, Peer};
use crate::network::ALPN;
use crate::pairing::{PairingDesk, PairingOffer, PairingSecret, Refusal, Verdict};
use crate::phone::Introduction;

/// How long a stranger may keep us waiting for its introduction.
const INTRODUCTION_PATIENCE: Duration = Duration::from_secs(10);

/// How long the user has to accept a new phone.
pub(crate) const ANSWER_PATIENCE: Duration = Duration::from_secs(60);

/// How long to leave a refused phone to read why.
const FAREWELL_PATIENCE: Duration = Duration::from_secs(2);

/// What the computer says back to an introduction.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Answer {
    Welcome { name: String },
    Refused(Refusal),
}

/// Who is at the door.
pub enum Arrival {
    /// A phone that has been let in.
    Phone(Link),
    /// A phone that scanned the code, and waits for the user's word.
    WantsToPair(PairingRequest),
}

/// A question for the user. Dropped unanswered, it is a no.
pub struct PairingRequest {
    /// The name is the phone's own word for itself, and proves nothing.
    pub phone: Peer,
    answer: oneshot::Sender<()>,
}

impl PairingRequest {
    /// Lets the phone in, now and from now on.
    pub fn accept(self) {
        // Nobody left to hear it means the phone has given up.
        let _ = self.answer.send(());
    }

    /// Resolves when there is nothing left to answer: the phone has gone,
    /// or has waited too long.
    pub async fn withdrawn(&mut self) {
        self.answer.closed().await;
    }
}

/// Everyone who comes to the door, in order. Apart from the computer's end
/// so that waiting for one does not keep the rest of it from being used.
pub struct Arrivals(mpsc::Receiver<Arrival>);

impl Arrivals {
    /// `None` once the computer has stopped listening.
    pub async fn next(&mut self) -> Option<Arrival> {
        self.0.recv().await
    }
}

/// Decides who comes in, and lists who may come back.
pub struct ComputerEnd {
    endpoint: Endpoint,
    desk: Arc<Mutex<PairingDesk>>,
    listening: JoinHandle<()>,
}

impl ComputerEnd {
    /// `name` is what the phone will call this computer.
    pub fn listen(
        endpoint: Endpoint,
        name: String,
        paired: impl IntoIterator<Item = EndpointId>,
    ) -> (Self, Arrivals) {
        endpoint.set_alpns(vec![ALPN.to_vec()]);
        let desk = Arc::new(Mutex::new(PairingDesk::with_paired(paired)));
        let (announce, arrivals) = mpsc::channel(1);
        let door = Door {
            desk: desk.clone(),
            name: name.into(),
            announce,
        };
        let listening = tokio::spawn(door.answer_everyone(endpoint.clone()));
        let computer = Self {
            endpoint,
            desk,
            listening,
        };
        (computer, Arrivals(arrivals))
    }

    /// Resolves once a phone elsewhere could find us: a code shown before
    /// that only works on this network. It may never resolve.
    pub async fn reachable_from_anywhere(&self) {
        self.endpoint.online().await;
    }

    /// Puts a new code up and takes the previous one down.
    pub fn offer_pairing(&self) -> PairingOffer {
        let offer = PairingOffer::new(self.endpoint.addr());
        lock(&self.desk).open(offer.secret.clone(), Instant::now());
        offer
    }

    /// Takes the code down before anyone has used it.
    pub fn withdraw_offer(&self) {
        lock(&self.desk).close();
    }

    pub fn paired_phones(&self) -> Vec<EndpointId> {
        lock(&self.desk).paired()
    }

    /// Stops it coming back. A link it has open is the caller's to close.
    pub fn forget_phone(&self, phone: EndpointId) {
        lock(&self.desk).forget(phone);
    }

    /// Hangs up on everyone, and answers nobody from here on.
    pub async fn stop(&self) {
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
    announce: mpsc::Sender<Arrival>,
}

type Streams = (SendStream, RecvStream);

impl Door {
    /// Each caller gets a task, so one that says nothing holds up nobody.
    async fn answer_everyone(self, endpoint: Endpoint) {
        while let Some(caller) = endpoint.accept().await {
            tokio::spawn(self.clone().answer(caller));
        }
    }

    async fn answer(self, caller: Incoming) {
        let Ok(connection) = caller.await else { return };
        let heard = timeout(INTRODUCTION_PATIENCE, hear(&connection)).await;
        let Ok(Some((introduction, streams))) = heard else {
            return;
        };
        let phone = Peer {
            id: connection.remote_id(),
            name: introduction.name,
        };
        match self.admit(&connection, &phone, introduction.secret).await {
            Ok(()) => self.welcome(connection, phone, streams).await,
            Err(refusal) => refuse(connection, refusal, streams).await,
        }
    }

    async fn admit(
        &self,
        connection: &Connection,
        phone: &Peer,
        secret: Option<PairingSecret>,
    ) -> Result<(), Refusal> {
        match self.judge(phone.id, secret) {
            Verdict::Known => Ok(()),
            Verdict::Refused(refusal) => Err(refusal),
            Verdict::MayPair if self.user_accepts(connection, phone).await => {
                lock(&self.desk).pair(phone.id);
                Ok(())
            }
            Verdict::MayPair => Err(Refusal::Declined),
        }
    }

    /// Spends the code under the lock it is judged under, so that it cannot
    /// serve two phones that arrive together.
    fn judge(&self, phone: EndpointId, secret: Option<PairingSecret>) -> Verdict {
        let mut desk = lock(&self.desk);
        let verdict = desk.judge(phone, secret.as_ref(), Instant::now());
        if verdict == Verdict::MayPair {
            desk.close();
        }
        verdict
    }

    async fn user_accepts(&self, connection: &Connection, phone: &Peer) -> bool {
        let (answer, accepted) = oneshot::channel();
        let request = PairingRequest {
            phone: phone.clone(),
            answer,
        };
        if self
            .announce
            .send(Arrival::WantsToPair(request))
            .await
            .is_err()
        {
            return false;
        }
        tokio::select! {
            accepted = timeout(ANSWER_PATIENCE, accepted) => matches!(accepted, Ok(Ok(()))),
            _ = connection.closed() => false,
        }
    }

    async fn welcome(&self, connection: Connection, phone: Peer, mut streams: Streams) {
        let welcome = Answer::Welcome {
            name: self.name.to_string(),
        };
        if write_frame(&mut streams.0, &welcome).await.is_ok() {
            let link = Link::new(connection, phone, streams);
            // Nobody left to receive it means we are shutting down.
            let _ = self.announce.send(Arrival::Phone(link)).await;
        }
    }
}

/// `None` when the caller left, or said something that is no introduction.
async fn hear(connection: &Connection) -> Option<(Introduction, Streams)> {
    let (send, mut receive) = connection.accept_bi().await.ok()?;
    let introduction = read_frame(&mut receive, LONGEST_INTRODUCTION).await.ok()?;
    Some((introduction, (send, receive)))
}

async fn refuse(connection: Connection, refusal: Refusal, (mut send, _): Streams) {
    if write_frame(&mut send, &Answer::Refused(refusal))
        .await
        .is_ok()
    {
        let _ = send.finish();
        let _ = timeout(FAREWELL_PATIENCE, connection.closed()).await;
    }
}
