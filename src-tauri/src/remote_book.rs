//! What remote control keeps between runs: this computer's key, and the
//! phones that may come back without a code (ADR-0029).

use std::path::PathBuf;
use std::{fs, io};

use remote_link::{Peer, SecretKey};
use serde::{Deserialize, Serialize};

use crate::workspace_file::write_private;

/// Enough to tell two phones apart, and short enough for a dialog. The name
/// is the phone's own choice, so it does not get to choose the length.
const LONGEST_NAME: usize = 48;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PairedPhone {
    pub id: String,
    pub name: String,
}

impl From<&Peer> for PairedPhone {
    fn from(peer: &Peer) -> Self {
        let name = peer.name.chars().filter(|c| !c.is_control());
        Self {
            id: peer.id.to_string(),
            name: name.take(LONGEST_NAME).collect(),
        }
    }
}

pub struct RemoteBook {
    folder: PathBuf,
}

impl RemoteBook {
    pub fn open(folder: PathBuf) -> io::Result<Self> {
        fs::create_dir_all(&folder)?;
        Ok(Self { folder })
    }

    /// The key the phones know this computer by, made on first use. One
    /// that cannot be read is an error, not a reason for a new one: every
    /// paired phone would be looking for the old one.
    pub fn own_key(&self) -> Result<SecretKey, String> {
        let file = self.folder.join("key");
        match fs::read_to_string(&file) {
            Ok(saved) => saved.trim().parse().map_err(|_| {
                format!(
                    "The key in {} is damaged. Delete that file to start over; \
                     phones then have to be paired again.",
                    file.display()
                )
            }),
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                let key = SecretKey::generate();
                let text: String = key.to_bytes().iter().map(|b| format!("{b:02x}")).collect();
                write_private(&file, text.as_bytes()).map_err(|e| e.to_string())?;
                Ok(key)
            }
            Err(e) => Err(format!("Could not read this computer's key: {e}")),
        }
    }

    /// Nobody, when there is no list or it makes no sense: pairing again is
    /// safe, and letting in the wrong phone is not.
    pub fn phones(&self) -> Vec<PairedPhone> {
        fs::read(self.list())
            .ok()
            .and_then(|saved| serde_json::from_slice(&saved).ok())
            .unwrap_or_default()
    }

    /// Adds a phone, or gives it the name it goes by now.
    pub fn remember(&self, phone: &PairedPhone) -> io::Result<()> {
        let mut phones = self.phones();
        if phones.contains(phone) {
            return Ok(());
        }
        phones.retain(|known| known.id != phone.id);
        phones.push(phone.clone());
        self.save(&phones)
    }

    pub fn forget(&self, phone_id: &str) -> io::Result<()> {
        let mut phones = self.phones();
        phones.retain(|known| known.id != phone_id);
        self.save(&phones)
    }

    fn save(&self, phones: &[PairedPhone]) -> io::Result<()> {
        write_private(&self.list(), &serde_json::to_vec_pretty(phones)?)
    }

    fn list(&self) -> PathBuf {
        self.folder.join("phones.json")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a_book() -> (RemoteBook, tempfile::TempDir) {
        let home = tempfile::tempdir().unwrap();
        (RemoteBook::open(home.path().join("remote")).unwrap(), home)
    }

    fn a_phone(name: &str) -> PairedPhone {
        PairedPhone {
            id: "abc".into(),
            name: name.into(),
        }
    }

    #[test]
    fn a_computer_keeps_the_key_it_made() {
        let (book, _home) = a_book();
        let first = book.own_key().unwrap();
        assert_eq!(book.own_key().unwrap().to_bytes(), first.to_bytes());
    }

    #[test]
    fn a_damaged_key_is_not_replaced_behind_the_users_back() {
        let (book, _home) = a_book();
        fs::write(book.folder.join("key"), "nonsense").unwrap();
        assert!(book.own_key().unwrap_err().contains("damaged"));
        assert_eq!(
            fs::read_to_string(book.folder.join("key")).unwrap(),
            "nonsense"
        );
    }

    #[cfg(unix)]
    #[test]
    fn nobody_else_on_this_computer_can_read_the_key() {
        use std::os::unix::fs::PermissionsExt;
        let (book, _home) = a_book();
        book.own_key().unwrap();
        let mode = fs::metadata(book.folder.join("key"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn a_phone_is_listed_once_under_its_latest_name() {
        let (book, _home) = a_book();
        book.remember(&a_phone("Old name")).unwrap();
        book.remember(&a_phone("New name")).unwrap();
        assert_eq!(book.phones(), [a_phone("New name")]);
        book.forget("abc").unwrap();
        assert_eq!(book.phones(), []);
    }

    #[test]
    fn a_list_that_makes_no_sense_lets_nobody_in() {
        let (book, _home) = a_book();
        fs::write(book.list(), "{").unwrap();
        assert_eq!(book.phones(), []);
    }

    #[test]
    fn a_phone_cannot_fill_the_screen_with_its_name() {
        let peer = Peer {
            id: SecretKey::generate().public(),
            name: format!("a\n{}", "b".repeat(900)),
        };
        let phone = PairedPhone::from(&peer);
        assert_eq!(phone.name.len(), LONGEST_NAME);
        assert!(phone.name.starts_with("ab"));
    }
}
