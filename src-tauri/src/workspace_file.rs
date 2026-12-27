//! Workspace persistence — one JSON file in the OS app-config directory.
//! The backend treats the payload as opaque; its shape is owned by the
//! frontend core (`PersistedWorkspace`).

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

const FILE_NAME: &str = "workspace.json";

fn workspace_path(app: &AppHandle) -> io::Result<PathBuf> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| io::Error::other(e.to_string()))?;
    fs::create_dir_all(&dir)?;
    Ok(dir.join(FILE_NAME))
}

pub fn load(app: &AppHandle) -> io::Result<Option<String>> {
    let path = workspace_path(app)?;
    match fs::read_to_string(path) {
        Ok(contents) => Ok(Some(contents)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

pub fn save(app: &AppHandle, json: &str) -> io::Result<()> {
    let path = workspace_path(app)?;
    write_atomic(&path, json.as_bytes())
}

/// Write via a fresh temp file + atomic rename. `create_new` refuses to
/// write through anything pre-planted at the temp path (a symlink would
/// redirect the write), and a crash mid-write can never truncate the
/// real file.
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
    let result = file.write_all(bytes);
    drop(file);
    match result.and_then(|()| fs::rename(&tmp, path)) {
        Ok(()) => Ok(()),
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            Err(e)
        }
    }
}
