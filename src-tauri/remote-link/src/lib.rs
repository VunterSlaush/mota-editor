//! The connection between a computer running Mota and a device that follows
//! it: a paired phone (ADR-0029), or another computer (ADR-0031), which the
//! code calls a phone too.
//!
//! Both apps link this crate, so the two ends of the handshake cannot
//! drift apart. It knows who may connect and how bytes travel, and nothing
//! about tabs or chats: what it carries is JSON it does not look inside.

mod computer;
mod following;
mod frame;
mod link;
mod memory;
mod network;
mod pairing;
mod phone;
mod session;

pub use computer::{Arrival, Arrivals, ComputerEnd, PairingRequest};
pub use following::Following;
pub use frame::FrameError;
pub use iroh::{Endpoint, EndpointAddr, EndpointId, SecretKey};
pub use link::{Inbox, Link, LinkMonitor, Outbox, Peer, Route, RouteKind};
pub use memory::{KnownComputer, Memory};
pub use network::{over_the_internet, within_this_machine, NetworkError};
pub use pairing::{NotAPairingCode, PairingOffer, PairingSecret, Refusal, OFFER_LIFETIME};
pub use phone::{connect, retry_waits, ConnectError, Introduction};
pub use session::{LinkState, Screen};
