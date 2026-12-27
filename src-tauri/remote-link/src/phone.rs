//! The phone's end: it dials, and says who it is.

use std::fmt;
use std::time::Duration;

use iroh::endpoint::Connection;
use iroh::{Endpoint, EndpointAddr};
use serde::{Deserialize, Serialize};
use tokio::time::timeout;

use crate::computer::{Answer, ANSWER_PATIENCE};
use crate::frame::{read_frame, write_frame, FrameError, LONGEST_INTRODUCTION};
use crate::link::{Link, Peer};
use crate::network::ALPN;
use crate::pairing::{PairingSecret, Refusal};

const CONNECT_PATIENCE: Duration = Duration::from_secs(20);

/// When pairing, someone has to walk up to the computer and accept. A little
/// longer than the computer waits, so that its answer is the one that counts.
const PAIRING_PATIENCE: Duration = ANSWER_PATIENCE.saturating_add(CONNECT_PATIENCE);

/// The first thing a phone says. The secret is only there when pairing.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Introduction {
    pub name: String,
    pub secret: Option<PairingSecret>,
}

#[derive(Debug)]
pub enum ConnectError {
    /// Worth trying again: asleep, closed, or no network.
    Unreachable,
    /// Not worth trying again without the user.
    Refused(Refusal),
    Broken(FrameError),
}

impl fmt::Display for ConnectError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unreachable => f.write_str(
                "The computer did not answer. Check that it is awake and that Mota is open.",
            ),
            Self::Refused(refusal) => refusal.fmt(f),
            Self::Broken(why) => why.fmt(f),
        }
    }
}

impl std::error::Error for ConnectError {}

pub async fn connect(
    endpoint: &Endpoint,
    computer: EndpointAddr,
    introduction: &Introduction,
) -> Result<Link, ConnectError> {
    let connection = timeout(CONNECT_PATIENCE, endpoint.connect(computer, ALPN))
        .await
        .map_err(|_| ConnectError::Unreachable)?
        .map_err(|_| ConnectError::Unreachable)?;
    let patience = match introduction.secret {
        Some(_) => PAIRING_PATIENCE,
        None => CONNECT_PATIENCE,
    };
    timeout(patience, introduce(connection, introduction))
        .await
        .unwrap_or(Err(ConnectError::Unreachable))
}

async fn introduce(
    connection: Connection,
    introduction: &Introduction,
) -> Result<Link, ConnectError> {
    let (mut send, mut receive) = connection
        .open_bi()
        .await
        .map_err(|_| ConnectError::Unreachable)?;
    write_frame(&mut send, introduction)
        .await
        .map_err(ConnectError::Broken)?;
    match read_frame(&mut receive, LONGEST_INTRODUCTION)
        .await
        .map_err(ConnectError::Broken)?
    {
        Answer::Welcome { name } => {
            let computer = Peer {
                id: connection.remote_id(),
                name,
            };
            Ok(Link::new(connection, computer, (send, receive)))
        }
        Answer::Refused(refusal) => Err(ConnectError::Refused(refusal)),
    }
}

/// How long to wait before each new try: soon at first, because most
/// losses are a moment in a lift, then never more than a few seconds,
/// because someone is looking at the screen.
pub fn retry_waits() -> impl Iterator<Item = Duration> {
    [0, 1, 2, 4]
        .into_iter()
        .chain(std::iter::repeat(8))
        .map(Duration::from_secs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retries_start_at_once_and_settle_at_a_steady_pace() {
        let seconds: Vec<u64> = retry_waits().take(7).map(|wait| wait.as_secs()).collect();
        assert_eq!(seconds, [0, 1, 2, 4, 8, 8, 8]);
    }
}
