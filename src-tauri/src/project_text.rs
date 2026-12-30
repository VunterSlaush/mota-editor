//! One of the project's files as text, for the window that shows and edits
//! it (ADR-0034).
//!
//! An agent is usually writing in the same folder, so every read comes with
//! a mark of what was read, and a write says which contents it is meant to
//! take the place of.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::ErrorKind;
use std::path::PathBuf;

use crate::commands::run_blocking;
use crate::fs_confine::confine_to_project;

/// Past this it is not something anyone reads or edits in a text box, and
/// carrying it across would freeze the window while it arrived.
const MAX_TEXT_BYTES: usize = 2 * 1024 * 1024;

/// What is in a file, and a mark that changes when that does.
#[derive(Debug, serde::Serialize)]
pub struct ProjectText {
    text: String,
    version: String,
}

/// `path` is project-relative, as the file tree lists it, or a full path
/// inside the project. Null when the file is not text.
#[tauri::command]
pub async fn read_project_text(
    project_path: String,
    path: String,
) -> Result<Option<ProjectText>, String> {
    run_blocking(move || read_text(&project_path, &path)).await
}

/// Null when the disk holds something other than `replacing`, and then
/// nothing was written. Without `replacing` it is written whatever is there.
#[tauri::command]
pub async fn write_project_text(
    project_path: String,
    path: String,
    text: String,
    replacing: Option<String>,
) -> Result<Option<String>, String> {
    run_blocking(move || write_text(&project_path, &path, &text, replacing.as_deref())).await
}

fn read_text(project_path: &str, path: &str) -> Result<Option<ProjectText>, String> {
    let file = in_project(project_path, path)?;
    let about = std::fs::metadata(&file).map_err(|e| could_not("open", path, &e))?;
    if !about.is_file() {
        return Err(format!("{path} is not a file."));
    }
    if about.len() > MAX_TEXT_BYTES as u64 {
        return Ok(None);
    }
    let bytes = std::fs::read(&file).map_err(|e| could_not("read", path, &e))?;
    let version = version_of(&bytes);
    // A zero byte is valid in UTF-8 and never in anything written by hand.
    Ok(String::from_utf8(bytes)
        .ok()
        .filter(|text| !text.contains('\0'))
        .map(|text| ProjectText { text, version }))
}

fn write_text(
    project_path: &str,
    path: &str,
    text: &str,
    replacing: Option<&str>,
) -> Result<Option<String>, String> {
    let file = in_project(project_path, path)?;
    if let Some(replacing) = replacing {
        let on_disk = match std::fs::read(&file) {
            Ok(bytes) => Some(version_of(&bytes)),
            Err(e) if e.kind() == ErrorKind::NotFound => None,
            Err(e) => return Err(could_not("read", path, &e)),
        };
        if on_disk.as_deref() != Some(replacing) {
            return Ok(None);
        }
    }
    // Written into, not replaced by a new file with its name: the file keeps
    // its permissions, and one marked read-only is refused.
    std::fs::write(&file, text).map_err(|e| could_not("save", path, &e))?;
    Ok(Some(version_of(text.as_bytes())))
}

/// The path comes from the repository, so it is held to the project like
/// every other path from outside: a link or a `..` in a hostile one must not
/// turn "show this file" into any file on the disk.
fn in_project(project_path: &str, path: &str) -> Result<PathBuf, String> {
    let requested = std::path::Path::new(project_path).join(path);
    confine_to_project(project_path, &requested.to_string_lossy(), false)
}

/// Told apart by content, not by date: a checkout and back is no change.
fn version_of(bytes: &[u8]) -> String {
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

fn could_not(verb: &str, path: &str, e: &std::io::Error) -> String {
    match e.kind() {
        ErrorKind::NotFound => format!("{path} is not on disk any more."),
        ErrorKind::PermissionDenied => format!("Could not {verb} {path}: not allowed."),
        _ => format!("Could not {verb} {path}: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A project folder holding one file, and the path to it.
    fn project_with(name: &str, contents: impl AsRef<[u8]>) -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(name), contents).unwrap();
        let root = dir.path().to_str().unwrap().to_owned();
        (dir, root)
    }

    fn read(root: &str, path: &str) -> ProjectText {
        read_text(root, path).unwrap().expect("text")
    }

    #[test]
    fn reads_a_file_and_saves_it_changed() {
        let (dir, root) = project_with("main.rs", "fn main() {}\n");
        let before = read(&root, "main.rs");

        let saved = write_text(
            &root,
            "main.rs",
            "fn main() { go() }\n",
            Some(&before.version),
        )
        .unwrap();

        assert_eq!(before.text, "fn main() {}\n");
        assert_eq!(
            std::fs::read_to_string(dir.path().join("main.rs")).unwrap(),
            "fn main() { go() }\n"
        );
        assert_eq!(saved, Some(read(&root, "main.rs").version));
    }

    #[test]
    fn reads_one_nested_in_a_folder_by_either_path() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("docs")).unwrap();
        let file = dir.path().join("docs").join("adr.md");
        std::fs::write(&file, "body").unwrap();
        let root = dir.path().to_str().unwrap();

        assert_eq!(read(root, "docs/adr.md").text, "body");
        assert_eq!(read(root, file.to_str().unwrap()).text, "body");
    }

    #[test]
    fn does_not_write_over_what_was_written_in_the_meantime() {
        let (dir, root) = project_with("main.rs", "one");
        let before = read(&root, "main.rs");
        std::fs::write(dir.path().join("main.rs"), "the agent's").unwrap();

        assert_eq!(
            write_text(&root, "main.rs", "mine", Some(&before.version)),
            Ok(None)
        );
        assert_eq!(read(&root, "main.rs").text, "the agent's");

        assert!(write_text(&root, "main.rs", "mine", None)
            .unwrap()
            .is_some());
        assert_eq!(read(&root, "main.rs").text, "mine");
    }

    #[test]
    fn a_file_deleted_in_the_meantime_has_changed_too() {
        let (dir, root) = project_with("main.rs", "one");
        let before = read(&root, "main.rs");
        std::fs::remove_file(dir.path().join("main.rs")).unwrap();

        assert_eq!(
            write_text(&root, "main.rs", "mine", Some(&before.version)),
            Ok(None)
        );
        assert!(read_text(&root, "main.rs")
            .unwrap_err()
            .contains("not on disk"));

        assert!(write_text(&root, "main.rs", "mine", None)
            .unwrap()
            .is_some());
        assert_eq!(read(&root, "main.rs").text, "mine");
    }

    #[test]
    fn says_when_a_file_is_not_text() {
        let too_long = vec![b'x'; MAX_TEXT_BYTES + 1];
        for contents in [&b"PNG\0"[..], &[0xff, 0xfe, 0x41][..], &too_long[..]] {
            let (_dir, root) = project_with("thing", contents);
            assert!(read_text(&root, "thing").unwrap().is_none());
        }
    }

    #[test]
    fn stays_inside_the_project() {
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret.md"), "private").unwrap();
        let (_dir, root) = project_with("README.md", "ok");
        let folder = outside.path().file_name().unwrap().to_str().unwrap();
        let escape = format!("../{folder}/secret.md");

        assert!(read_text(&root, &escape).is_err());
        assert!(write_text(&root, &escape, "gone", None).is_err());
        assert_eq!(
            std::fs::read_to_string(outside.path().join("secret.md")).unwrap(),
            "private"
        );
    }

    #[test]
    fn refuses_a_folder() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("notes.md")).unwrap();

        let error = read_text(dir.path().to_str().unwrap(), "notes.md").unwrap_err();
        assert!(error.contains("not a file"), "unexpected: {error}");
    }

    #[cfg(unix)]
    #[test]
    fn keeps_the_file_the_kind_it_was() {
        use std::os::unix::fs::PermissionsExt;
        let (dir, root) = project_with("run.sh", "echo one");
        let script = dir.path().join("run.sh");
        std::fs::set_permissions(&script, PermissionsExt::from_mode(0o755)).unwrap();
        std::os::unix::fs::symlink("run.sh", dir.path().join("link.sh")).unwrap();

        write_text(&root, "link.sh", "echo two", None).unwrap();

        let link = std::fs::symlink_metadata(dir.path().join("link.sh")).unwrap();
        assert!(link.file_type().is_symlink());
        assert_eq!(std::fs::read_to_string(&script).unwrap(), "echo two");
        assert_eq!(
            std::fs::metadata(&script).unwrap().permissions().mode() & 0o777,
            0o755
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_read_only_file_stays_as_it_is() {
        use std::os::unix::fs::PermissionsExt;
        let (dir, root) = project_with("locked.txt", "one");
        let file = dir.path().join("locked.txt");
        std::fs::set_permissions(&file, PermissionsExt::from_mode(0o444)).unwrap();

        let error = write_text(&root, "locked.txt", "two", None).unwrap_err();

        assert!(error.contains("not allowed"), "unexpected: {error}");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "one");
    }
}
