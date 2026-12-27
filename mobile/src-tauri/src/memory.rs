//! What the phone keeps between launches: its own key, and the computer it
//! is paired with. In the app's private folder, which no other app can read.

use std::path::{Path, PathBuf};
use std::{fs, io};

use remote_link::{EndpointAddr, SecretKey};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KnownComputer {
    pub name: String,
    /// The key, and where it was last. The key alone is enough to find it.
    pub address: EndpointAddr,
}

pub struct Memory(PathBuf);

impl Memory {
    pub fn in_folder(folder: &Path) -> io::Result<Self> {
        fs::create_dir_all(folder)?;
        Ok(Self(folder.to_owned()))
    }

    /// The same key every time: it is what the computer recognises.
    pub fn own_key(&self) -> io::Result<SecretKey> {
        let file = self.0.join("key.json");
        if let Some(key) = read(&file) {
            return Ok(key);
        }
        let key = SecretKey::generate();
        write(&file, &key)?;
        Ok(key)
    }

    pub fn computer(&self) -> Option<KnownComputer> {
        read(&self.computer_file())
    }

    pub fn remember(&self, computer: &KnownComputer) -> io::Result<()> {
        write(&self.computer_file(), computer)
    }

    pub fn forget_computer(&self) -> io::Result<()> {
        match fs::remove_file(self.computer_file()) {
            Err(why) if why.kind() != io::ErrorKind::NotFound => Err(why),
            _ => Ok(()),
        }
    }

    fn computer_file(&self) -> PathBuf {
        self.0.join("computer.json")
    }
}

fn read<T: serde::de::DeserializeOwned>(file: &Path) -> Option<T> {
    serde_json::from_slice(&fs::read(file).ok()?).ok()
}

fn write(file: &Path, value: &impl Serialize) -> io::Result<()> {
    fs::write(file, serde_json::to_vec(value)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_key_is_the_same_after_a_restart() {
        let folder = tempfile::tempdir().unwrap();
        let first = Memory::in_folder(folder.path()).unwrap().own_key().unwrap();
        let second = Memory::in_folder(folder.path()).unwrap().own_key().unwrap();
        assert_eq!(first.public(), second.public());
    }

    #[test]
    fn a_computer_is_known_until_it_is_forgotten() {
        let folder = tempfile::tempdir().unwrap();
        let memory = Memory::in_folder(folder.path()).unwrap();
        assert_eq!(memory.computer(), None);

        let address = EndpointAddr::new(SecretKey::generate().public());
        let desk = KnownComputer {
            name: "Desk".into(),
            address,
        };
        memory.remember(&desk).unwrap();
        assert_eq!(memory.computer(), Some(desk));

        memory.forget_computer().unwrap();
        memory.forget_computer().unwrap();
        assert_eq!(memory.computer(), None);
    }
}
