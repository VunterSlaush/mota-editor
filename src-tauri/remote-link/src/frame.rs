//! One JSON value at a time over a stream of bytes: its length, then it.

use std::{fmt, io};

use serde::{de::DeserializeOwned, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// The most a paired peer may send at once. A whole chat fits.
pub(crate) const LONGEST_MESSAGE: u32 = 16 * 1024 * 1024;

/// The most a peer may send before it is known who it is.
pub(crate) const LONGEST_INTRODUCTION: u32 = 1024;

#[derive(Debug)]
pub enum FrameError {
    /// The other side ended the conversation, or the connection was lost.
    Closed,
    TooLong(u32),
    Malformed(serde_json::Error),
}

impl fmt::Display for FrameError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Closed => f.write_str("The connection closed."),
            Self::TooLong(bytes) => write!(f, "A message of {bytes} bytes is too long to accept."),
            Self::Malformed(why) => write!(f, "A message could not be read: {why}"),
        }
    }
}

impl std::error::Error for FrameError {}

impl From<io::Error> for FrameError {
    fn from(_: io::Error) -> Self {
        Self::Closed
    }
}

pub(crate) async fn write_frame(
    stream: &mut (impl AsyncWrite + Unpin),
    message: &impl Serialize,
) -> Result<(), FrameError> {
    let body = serde_json::to_vec(message).map_err(FrameError::Malformed)?;
    let length = u32::try_from(body.len()).map_err(|_| FrameError::TooLong(u32::MAX))?;
    if length > LONGEST_MESSAGE {
        return Err(FrameError::TooLong(length));
    }
    stream.write_all(&length.to_be_bytes()).await?;
    stream.write_all(&body).await?;
    Ok(())
}

/// Not safe to cancel half way: whoever reads must keep reading.
pub(crate) async fn read_frame<T: DeserializeOwned>(
    stream: &mut (impl AsyncRead + Unpin),
    longest: u32,
) -> Result<T, FrameError> {
    let length = stream.read_u32().await?;
    if length > longest {
        return Err(FrameError::TooLong(length));
    }
    let mut body = vec![0; length as usize];
    stream.read_exact(&mut body).await?;
    serde_json::from_slice(&body).map_err(FrameError::Malformed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[tokio::test]
    async fn messages_arrive_whole_and_in_order() {
        let (mut near, mut far) = tokio::io::duplex(8);
        let sent = [json!({ "text": "é\n✓" }), json!([1, 2]), json!("")];
        let expected = sent.clone();
        tokio::spawn(async move {
            for message in &sent {
                write_frame(&mut near, message).await.unwrap();
            }
        });
        for message in expected {
            let received: Value = read_frame(&mut far, LONGEST_MESSAGE).await.unwrap();
            assert_eq!(received, message);
        }
    }

    #[tokio::test]
    async fn a_message_over_the_limit_is_refused_before_it_is_read() {
        let (mut near, mut far) = tokio::io::duplex(64);
        near.write_all(&u32::MAX.to_be_bytes()).await.unwrap();
        let refused = read_frame::<Value>(&mut far, LONGEST_INTRODUCTION).await;
        assert!(matches!(refused, Err(FrameError::TooLong(u32::MAX))));
    }

    #[tokio::test]
    async fn a_stream_cut_mid_message_reads_as_closed() {
        let (mut near, mut far) = tokio::io::duplex(64);
        near.write_all(&10_u32.to_be_bytes()).await.unwrap();
        near.write_all(b"{\"a\"").await.unwrap();
        drop(near);
        let cut = read_frame::<Value>(&mut far, LONGEST_MESSAGE).await;
        assert!(matches!(cut, Err(FrameError::Closed)));
    }

    #[tokio::test]
    async fn a_message_that_is_not_json_is_reported_as_such() {
        let (mut near, mut far) = tokio::io::duplex(64);
        near.write_all(&3_u32.to_be_bytes()).await.unwrap();
        near.write_all(b"no!").await.unwrap();
        let garbled = read_frame::<Value>(&mut far, LONGEST_MESSAGE).await;
        assert!(matches!(garbled, Err(FrameError::Malformed(_))));
    }
}
