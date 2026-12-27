//! What a device that follows computers keeps between launches: its own key,
//! and the computers it is paired with. In a private folder of its app.

use std::path::{Path, PathBuf};
use std::{fs, io};

use iroh::{EndpointAddr, SecretKey};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KnownComputer {
    pub name: String,
    /// The key, and where it was last. The key alone is enough to find it.
    pub address: EndpointAddr,
}

impl KnownComputer {
    /// The key it proves on every connection, as text.
    pub fn id(&self) -> String {
        self.address.id.to_string()
    }
}

pub struct Memory(PathBuf);

impl Memory {
    pub fn in_folder(folder: &Path) -> io::Result<Self> {
        fs::create_dir_all(folder)?;
        Ok(Self(folder.to_owned()))
    }

    /// The same key every time: it is what the computers recognise.
    pub fn own_key(&self) -> io::Result<SecretKey> {
        let file = self.0.join("key.json");
        if let Some(key) = read(&file) {
            return Ok(key);
        }
        let key = SecretKey::generate();
        write(&file, &key)?;
        Ok(key)
    }

    /// In the order they were paired.
    pub fn computers(&self) -> Vec<KnownComputer> {
        read(&self.list()).unwrap_or_else(|| read(&self.only_one()).into_iter().collect())
    }

    /// Adds a computer, or gives it the name and address it has now.
    pub fn remember(&self, computer: &KnownComputer) -> io::Result<()> {
        let mut known = self.computers();
        match known.iter_mut().find(|other| other.id() == computer.id()) {
            Some(same) => *same = computer.clone(),
            None => known.push(computer.clone()),
        }
        write(&self.list(), &known)
    }

    pub fn forget(&self, computer_id: &str) -> io::Result<()> {
        let mut known = self.computers();
        known.retain(|computer| computer.id() != computer_id);
        write(&self.list(), &known)
    }

    fn list(&self) -> PathBuf {
        self.0.join("computers.json")
    }

    /// Where the first versions kept the one computer they could have. Read
    /// until there is a list, so that nobody has to pair again.
    fn only_one(&self) -> PathBuf {
        self.0.join("computer.json")
    }
}

fn read<T: serde::de::DeserializeOwned>(file: &Path) -> Option<T> {
    serde_json::from_slice(&fs::read(file).ok()?).ok()
}

/// All of it or nothing: half a list would be every computer lost. Only this
/// user may read it, because the key is in here.
fn write(file: &Path, value: &impl Serialize) -> io::Result<()> {
    let unfinished = file.with_extension("new");
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut out = options.open(&unfinished)?;
    io::Write::write_all(&mut out, &serde_json::to_vec(value)?)?;
    drop(out);
    fs::rename(&unfinished, file)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a_memory() -> (Memory, tempfile::TempDir) {
        let folder = tempfile::tempdir().unwrap();
        (Memory::in_folder(folder.path()).unwrap(), folder)
    }

    fn a_computer(name: &str) -> KnownComputer {
        KnownComputer {
            name: name.into(),
            address: EndpointAddr::new(SecretKey::generate().public()),
        }
    }

    #[test]
    fn the_key_is_the_same_after_a_restart() {
        let (memory, folder) = a_memory();
        let first = memory.own_key().unwrap();
        let second = Memory::in_folder(folder.path()).unwrap().own_key().unwrap();
        assert_eq!(first.public(), second.public());
    }

    #[cfg(unix)]
    #[test]
    fn nobody_else_on_this_device_can_read_the_key() {
        use std::os::unix::fs::PermissionsExt;
        let (memory, folder) = a_memory();
        memory.own_key().unwrap();
        let file = fs::metadata(folder.path().join("key.json")).unwrap();
        assert_eq!(file.permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn each_computer_is_known_until_it_is_forgotten() {
        let (memory, _folder) = a_memory();
        assert_eq!(memory.computers(), []);
        let (desk, laptop) = (a_computer("Desk"), a_computer("Laptop"));
        memory.remember(&desk).unwrap();
        memory.remember(&laptop).unwrap();
        assert_eq!(memory.computers(), [desk.clone(), laptop.clone()]);

        memory.forget(&desk.id()).unwrap();
        memory.forget(&desk.id()).unwrap();
        assert_eq!(memory.computers(), [laptop]);
    }

    #[test]
    fn a_computer_paired_again_is_not_there_twice() {
        let (memory, _folder) = a_memory();
        let desk = a_computer("Desk");
        let renamed = KnownComputer {
            name: "Studio".into(),
            ..desk.clone()
        };
        memory.remember(&desk).unwrap();
        memory.remember(&renamed).unwrap();
        assert_eq!(memory.computers(), [renamed]);
    }

    #[test]
    fn the_one_computer_of_the_first_versions_is_kept() {
        let (memory, folder) = a_memory();
        let desk = a_computer("Desk");
        write(&folder.path().join("computer.json"), &desk).unwrap();
        assert_eq!(memory.computers(), [desk.clone()]);

        let laptop = a_computer("Laptop");
        memory.remember(&laptop).unwrap();
        assert_eq!(memory.computers(), [desk.clone(), laptop.clone()]);
        memory.forget(&desk.id()).unwrap();
        memory.forget(&laptop.id()).unwrap();
        assert_eq!(memory.computers(), []);
    }
}
