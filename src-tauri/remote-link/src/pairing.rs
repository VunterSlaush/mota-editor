//! Who may connect. Everything here is a decision, with the clock and the
//! network passed in, because this is the part that must not be wrong.

use std::collections::HashSet;
use std::fmt;
use std::net::IpAddr;
use std::time::{Duration, Instant};

use iroh::{EndpointAddr, EndpointId, SecretKey, TransportAddr};
use serde::{Deserialize, Serialize};

/// Long enough to find the phone, short enough that a photo of the screen
/// is soon worthless.
pub const OFFER_LIFETIME: Duration = Duration::from_secs(5 * 60);

/// Marks our codes, so that any other QR code is recognised as not one.
/// The number is the version of the format.
const CODE_PREFIX: &str = "mota-remote:1:";

const SECRET_BYTES: usize = 16;

/// What only someone who can see the computer's screen knows.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PairingSecret(String);

impl PairingSecret {
    pub fn generate() -> Self {
        // A new key is random bytes from the system, which is all this
        // needs, and saves a dependency on a random number crate.
        let random = SecretKey::generate().to_bytes();
        Self(
            random[..SECRET_BYTES]
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect(),
        )
    }

    /// Compares every byte whatever happens, so that how long it takes
    /// says nothing about how much of a guess was right.
    fn matches(&self, other: &Self) -> bool {
        let (ours, theirs) = (self.0.as_bytes(), other.0.as_bytes());
        ours.len() == theirs.len()
            && ours
                .iter()
                .zip(theirs)
                .fold(0, |seen, (a, b)| seen | (a ^ b))
                == 0
    }
}

impl fmt::Debug for PairingSecret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("PairingSecret(hidden)")
    }
}

/// The content of the QR code: which computer, how to reach it right now,
/// and the proof of having seen its screen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PairingOffer {
    pub computer: EndpointAddr,
    pub secret: PairingSecret,
}

#[derive(Debug, PartialEq, Eq)]
pub struct NotAPairingCode;

impl fmt::Display for NotAPairingCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("That is not a Mota pairing code. Scan the one Mota shows on your computer.")
    }
}

impl std::error::Error for NotAPairingCode {}

impl PairingOffer {
    pub fn new(computer: EndpointAddr) -> Self {
        Self {
            computer: reachable_nearby(computer),
            secret: PairingSecret::generate(),
        }
    }

    pub fn to_code(&self) -> String {
        let body = serde_json::to_string(self).expect("an offer is plain strings");
        format!("{CODE_PREFIX}{body}")
    }

    pub fn from_code(code: &str) -> Result<Self, NotAPairingCode> {
        let body = code
            .trim()
            .strip_prefix(CODE_PREFIX)
            .ok_or(NotAPairingCode)?;
        serde_json::from_str(body).map_err(|_| NotAPairingCode)
    }
}

/// Only the addresses worth trying from a phone in the same room, plus the
/// relay. A public address would tell whoever photographs the code where
/// the computer is, and make the code denser for nothing.
fn reachable_nearby(address: EndpointAddr) -> EndpointAddr {
    let nearby = address
        .addrs
        .into_iter()
        .filter(|candidate| match candidate {
            TransportAddr::Ip(socket) => match socket.ip() {
                IpAddr::V4(ip) => ip.is_private() || ip.is_loopback(),
                IpAddr::V6(_) => false,
            },
            other => other.is_relay(),
        });
    EndpointAddr::from_parts(address.id, nearby)
}

/// Why a phone was turned away.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Refusal {
    NotPaired,
    CodeExpired,
    /// The user said no, or did not answer in time.
    Declined,
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::NotPaired => {
                "This computer does not know this phone. Scan a new code to pair again."
            }
            Self::CodeExpired => "That code has expired. Show a new one on the computer.",
            Self::Declined => {
                "The computer did not accept this phone. Scan a new code to try again."
            }
        })
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Verdict {
    /// Paired before; the key it proved is enough.
    Known,
    /// Holds the secret of the code on screen now. The user has the last word.
    MayPair,
    Refused(Refusal),
}

struct OpenOffer {
    secret: PairingSecret,
    closes_at: Instant,
}

/// The computer's record of which phones are let in.
#[derive(Default)]
pub(crate) struct PairingDesk {
    paired: HashSet<EndpointId>,
    open: Option<OpenOffer>,
}

impl PairingDesk {
    pub(crate) fn with_paired(paired: impl IntoIterator<Item = EndpointId>) -> Self {
        Self {
            paired: paired.into_iter().collect(),
            open: None,
        }
    }

    /// Replaces any earlier offer: one code on screen, one code that works.
    pub(crate) fn open(&mut self, secret: PairingSecret, now: Instant) {
        self.open = Some(OpenOffer {
            secret,
            closes_at: now + OFFER_LIFETIME,
        });
    }

    pub(crate) fn judge(
        &self,
        phone: EndpointId,
        shown: Option<&PairingSecret>,
        now: Instant,
    ) -> Verdict {
        if self.paired.contains(&phone) {
            return Verdict::Known;
        }
        let offer = self.open.as_ref();
        let matching = offer.filter(|offer| shown.is_some_and(|s| offer.secret.matches(s)));
        match matching {
            Some(offer) if now < offer.closes_at => Verdict::MayPair,
            Some(_) => Verdict::Refused(Refusal::CodeExpired),
            None => Verdict::Refused(Refusal::NotPaired),
        }
    }

    /// Takes the code down. Nobody can use it from here on.
    pub(crate) fn close(&mut self) {
        self.open = None;
    }

    /// Lets the phone in from now on.
    pub(crate) fn pair(&mut self, phone: EndpointId) {
        self.paired.insert(phone);
    }

    pub(crate) fn forget(&mut self, phone: EndpointId) {
        self.paired.remove(&phone);
    }

    pub(crate) fn paired(&self) -> Vec<EndpointId> {
        self.paired.iter().copied().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a_phone() -> EndpointId {
        SecretKey::generate().public()
    }

    #[test]
    fn a_code_survives_being_read_back() {
        let offer = PairingOffer::new(EndpointAddr::new(a_phone()));
        assert_eq!(PairingOffer::from_code(&offer.to_code()), Ok(offer));
    }

    #[test]
    fn any_other_qr_code_is_recognised_as_not_ours() {
        for code in [
            "",
            "https://example.com",
            "mota-remote:1:",
            "mota-remote:1:{}",
            "{}",
        ] {
            assert_eq!(
                PairingOffer::from_code(code),
                Err(NotAPairingCode),
                "{code:?}"
            );
        }
    }

    #[test]
    fn a_code_gives_away_no_public_address() {
        let address = EndpointAddr::new(a_phone())
            .with_ip_addr("203.0.113.7:4000".parse().unwrap())
            .with_ip_addr("[2001:db8::1]:4000".parse().unwrap())
            .with_ip_addr("192.168.1.20:4000".parse().unwrap())
            .with_relay_url("https://relay.example.com".parse().unwrap());
        let code = PairingOffer::new(address).to_code();
        assert!(!code.contains("203.0.113.7") && !code.contains("2001:db8"));
        assert!(code.contains("192.168.1.20") && code.contains("relay.example.com"));
    }

    #[test]
    fn two_secrets_are_never_the_same() {
        assert_ne!(PairingSecret::generate(), PairingSecret::generate());
    }

    #[test]
    fn a_secret_does_not_show_up_in_logs() {
        let secret = PairingSecret::generate();
        assert!(!format!("{secret:?}").contains(&secret.0));
    }

    #[test]
    fn a_stranger_is_refused() {
        let desk = PairingDesk::default();
        let verdict = desk.judge(a_phone(), None, Instant::now());
        assert_eq!(verdict, Verdict::Refused(Refusal::NotPaired));
    }

    #[test]
    fn the_secret_on_screen_lets_a_phone_pair() {
        let (mut desk, secret, now) = (
            PairingDesk::default(),
            PairingSecret::generate(),
            Instant::now(),
        );
        desk.open(secret.clone(), now);
        assert_eq!(desk.judge(a_phone(), Some(&secret), now), Verdict::MayPair);
    }

    #[test]
    fn a_wrong_secret_is_refused_while_a_code_is_on_screen() {
        let (mut desk, now) = (PairingDesk::default(), Instant::now());
        desk.open(PairingSecret::generate(), now);
        let verdict = desk.judge(a_phone(), Some(&PairingSecret::generate()), now);
        assert_eq!(verdict, Verdict::Refused(Refusal::NotPaired));
    }

    #[test]
    fn a_code_stops_working_after_five_minutes() {
        let (mut desk, secret, now) = (
            PairingDesk::default(),
            PairingSecret::generate(),
            Instant::now(),
        );
        desk.open(secret.clone(), now);
        let verdict = desk.judge(a_phone(), Some(&secret), now + OFFER_LIFETIME);
        assert_eq!(verdict, Verdict::Refused(Refusal::CodeExpired));
    }

    #[test]
    fn a_code_taken_down_stops_working() {
        let (mut desk, secret, now) = (
            PairingDesk::default(),
            PairingSecret::generate(),
            Instant::now(),
        );
        desk.open(secret.clone(), now);
        desk.close();
        let verdict = desk.judge(a_phone(), Some(&secret), now);
        assert_eq!(verdict, Verdict::Refused(Refusal::NotPaired));
    }

    #[test]
    fn a_new_code_replaces_the_one_before() {
        let (mut desk, first, now) = (
            PairingDesk::default(),
            PairingSecret::generate(),
            Instant::now(),
        );
        desk.open(first.clone(), now);
        desk.open(PairingSecret::generate(), now);
        let verdict = desk.judge(a_phone(), Some(&first), now);
        assert_eq!(verdict, Verdict::Refused(Refusal::NotPaired));
    }

    #[test]
    fn a_paired_phone_comes_back_without_a_code() {
        let phone = a_phone();
        let desk = PairingDesk::with_paired([phone]);
        assert_eq!(desk.judge(phone, None, Instant::now()), Verdict::Known);
    }

    #[test]
    fn a_paired_phone_is_let_in_even_with_an_old_code() {
        let (phone, secret, now) = (a_phone(), PairingSecret::generate(), Instant::now());
        let mut desk = PairingDesk::with_paired([phone]);
        desk.open(secret.clone(), now);
        assert_eq!(
            desk.judge(phone, Some(&secret), now + OFFER_LIFETIME),
            Verdict::Known
        );
    }

    #[test]
    fn a_forgotten_phone_is_a_stranger_again() {
        let phone = a_phone();
        let mut desk = PairingDesk::with_paired([phone]);
        desk.forget(phone);
        let verdict = desk.judge(phone, None, Instant::now());
        assert_eq!(verdict, Verdict::Refused(Refusal::NotPaired));
    }
}
