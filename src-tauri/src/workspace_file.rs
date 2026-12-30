//! Workspace persistence — one JSON file in the OS app-config directory.
//! The backend treats the payload as opaque; its shape is owned by the
//! frontend core (`PersistedWorkspace`).

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Manager};

const FILE_NAME: &str = "workspace.json";
/// What the app last started with, for when the file cannot be read.
const BACKUP_NAME: &str = "workspace.backup.json";

/// The workspace as far as it could be read.
#[derive(Serialize, Debug, Default, PartialEq)]
pub struct Loaded {
    json: Option<String>,
    /// A sentence for the user, when it is not the one that was saved.
    trouble: Option<String>,
}

fn workspace_dir(app: &AppHandle) -> io::Result<PathBuf> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| io::Error::other(e.to_string()))?;
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

pub fn load(app: &AppHandle) -> io::Result<Loaded> {
    load_from(&workspace_dir(app)?)
}

pub fn save(app: &AppHandle, json: &str) -> io::Result<()> {
    write_atomic(&workspace_dir(app)?.join(FILE_NAME), json.as_bytes())
}

/// A file that makes no sense is set aside rather than started over from:
/// the next save would write over all there is left of it.
fn load_from(dir: &Path) -> io::Result<Loaded> {
    let file = dir.join(FILE_NAME);
    match read_json(&file) {
        Ok(json) => {
            // Not worth refusing to start over.
            let _ = write_atomic(&dir.join(BACKUP_NAME), json.as_bytes());
            Ok(Loaded { json: Some(json), trouble: None })
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Loaded::default()),
        Err(_) => {
            let aside = dir.join(format!("workspace.damaged-{}.json", seconds_now()));
            fs::rename(&file, &aside)?;
            let json = read_json(&dir.join(BACKUP_NAME)).ok();
            if let Some(json) = &json {
                // In its place at once: there may be no change to save before
                // the next launch. If this fails, that save fails too, and
                // says so.
                let _ = write_atomic(&file, json.as_bytes());
            }
            let instead = match json {
                Some(_) => {
                    "These are the ones from the last time Mota started, so the newest changes may be missing."
                }
                None => "Mota starts empty.",
            };
            let trouble = format!(
                "The file with your tabs and settings was damaged. {instead} The damaged file is kept as {}.",
                aside.display()
            );
            Ok(Loaded { json, trouble: Some(trouble) })
        }
    }
}

fn read_json(path: &Path) -> io::Result<String> {
    let text = fs::read_to_string(path)?;
    serde_json::from_str::<serde::de::IgnoredAny>(&text)?;
    Ok(text)
}

fn seconds_now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_secs())
}

/// Write via a fresh temp file + atomic rename. `create_new` refuses to
/// write through anything pre-planted at the temp path (a symlink would
/// redirect the write), and neither a crash nor a power cut mid-write can
/// truncate the real file.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    write_through(&fs::OpenOptions::new(), path, bytes)
}

/// As [`write_atomic`], for a file only this user may read. On Windows
/// the app's own folder already sees to that.
pub(crate) fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    #[cfg_attr(windows, allow(unused_mut))]
    let mut options = fs::OpenOptions::new();
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    write_through(&options, path, bytes)
}

fn write_through(options: &fs::OpenOptions, path: &Path, bytes: &[u8]) -> io::Result<()> {
    use std::io::Write;
    let tmp = path.with_extension(format!("tmp-{}", std::process::id()));
    let _ = fs::remove_file(&tmp);
    let mut file = options.clone().write(true).create_new(true).open(&tmp)?;
    // Before the rename: a disk may otherwise keep the new name and lose
    // what was in it. Costs a few milliseconds.
    let result = file.write_all(bytes).and_then(|()| file.sync_all());
    drop(file);
    match result.and_then(|()| fs::rename(&tmp, path)) {
        Ok(()) => Ok(()),
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn damaged_files(dir: &Path) -> Vec<String> {
        fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .filter(|name| name.starts_with("workspace.damaged-"))
            .collect()
    }

    #[test]
    fn the_first_launch_has_nothing_to_load() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load_from(dir.path()).unwrap(), Loaded::default());
    }

    #[test]
    fn a_damaged_file_is_kept_and_the_last_good_one_used() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(FILE_NAME);
        fs::write(&file, r#"{"projects":[1]}"#).unwrap();
        assert_eq!(load_from(dir.path()).unwrap().trouble, None);

        // What a power cut leaves behind: the length is there, the text is not.
        fs::write(&file, [0; 16]).unwrap();
        let loaded = load_from(dir.path()).unwrap();

        assert_eq!(loaded.json.as_deref(), Some(r#"{"projects":[1]}"#));
        assert!(loaded.trouble.unwrap().contains("last time Mota started"));
        assert_eq!(damaged_files(dir.path()).len(), 1);

        // Quit without a change to save, the next launch has it as well.
        let next = load_from(dir.path()).unwrap();
        assert_eq!(next.json.as_deref(), Some(r#"{"projects":[1]}"#));
        assert_eq!(next.trouble, None);
    }

    #[test]
    fn without_a_good_one_it_says_that_it_starts_empty() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(FILE_NAME), r#"{"projects":["#).unwrap();
        let loaded = load_from(dir.path()).unwrap();
        assert_eq!(loaded.json, None);
        assert!(loaded.trouble.unwrap().contains("starts empty"));
        assert_eq!(damaged_files(dir.path()).len(), 1);
    }
}
