//! Where the two ends look for each other.

use std::fmt;

use iroh::{endpoint::presets, Endpoint, RelayMode, SecretKey};

/// Names our protocol to iroh. A change that old apps would misread gets a
/// new number, and they are told apart before anything is said.
pub(crate) const ALPN: &[u8] = b"mota/remote/1";

#[derive(Debug)]
pub struct NetworkError(String);

impl fmt::Display for NetworkError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "The network could not be opened: {}", self.0)
    }
}

impl std::error::Error for NetworkError {}

/// Reachable from anywhere by key, through iroh's free relays when no
/// direct way is found.
pub async fn over_the_internet(key: SecretKey) -> Result<Endpoint, NetworkError> {
    Endpoint::builder(presets::N0)
        .secret_key(key)
        .bind()
        .await
        .map_err(|why| NetworkError(why.to_string()))
}

/// Contacts nobody outside this machine. For tests.
pub async fn within_this_machine(key: SecretKey) -> Result<Endpoint, NetworkError> {
    let loopback = Endpoint::builder(presets::Minimal)
        .relay_mode(RelayMode::Disabled)
        .secret_key(key)
        .clear_ip_transports()
        .bind_addr("127.0.0.1:0")
        .map_err(|why| NetworkError(why.to_string()))?;
    loopback
        .bind()
        .await
        .map_err(|why| NetworkError(why.to_string()))
}
