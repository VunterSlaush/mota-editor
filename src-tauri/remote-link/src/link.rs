//! An open connection to a peer that has been let in.

use std::time::Duration;

use iroh::endpoint::{Connection, ConnectionError, RecvStream, SendStream};
use iroh::EndpointId;
use serde::Serialize;
use serde_json::Value;

use crate::frame::{read_frame, write_frame, FrameError, LONGEST_MESSAGE};

/// The other end: the key it proved, and the name it gave itself.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Peer {
    pub id: EndpointId,
    pub name: String,
}

/// Sending and receiving are separate so that each can have its own task.
pub struct Link {
    pub peer: Peer,
    pub outbox: Outbox,
    pub inbox: Inbox,
    pub monitor: LinkMonitor,
}

pub struct Outbox(SendStream);

impl Outbox {
    pub async fn send(&mut self, message: &Value) -> Result<(), FrameError> {
        write_frame(&mut self.0, message).await
    }
}

pub struct Inbox(RecvStream);

impl Inbox {
    /// Must not be raced against something else and dropped: half a
    /// message would be lost with it. Give it a task of its own.
    pub async fn receive(&mut self) -> Result<Value, FrameError> {
        read_frame(&mut self.0, LONGEST_MESSAGE).await
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RouteKind {
    Direct,
    Relayed,
}

/// How the bytes travel at this moment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Route {
    pub kind: RouteKind,
    pub round_trip: Duration,
}

/// Watches a link without being able to read or write it.
#[derive(Clone)]
pub struct LinkMonitor(Connection);

impl LinkMonitor {
    /// `None` between paths, which is a moment, not a failure.
    pub fn route(&self) -> Option<Route> {
        self.0
            .paths()
            .iter()
            .find(|path| path.is_selected())
            .map(|path| Route {
                kind: if path.is_relay() {
                    RouteKind::Relayed
                } else {
                    RouteKind::Direct
                },
                round_trip: path.rtt(),
            })
    }

    pub async fn closed(&self) -> ConnectionError {
        self.0.closed().await
    }

    pub fn close(&self) {
        self.0.close(0_u32.into(), b"done");
    }
}

impl Link {
    pub(crate) fn new(
        connection: Connection,
        name: String,
        (send, receive): (SendStream, RecvStream),
    ) -> Self {
        Self {
            peer: Peer {
                id: connection.remote_id(),
                name,
            },
            outbox: Outbox(send),
            inbox: Inbox(receive),
            monitor: LinkMonitor(connection),
        }
    }
}
