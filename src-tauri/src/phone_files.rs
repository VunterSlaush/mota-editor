//! Files to and from a phone.
//!
//! One sent along with a prompt gets a folder of its own, so that it keeps
//! its name: the agent is told the path, and a name says more than a number.
//!
//! What a phone may look at is decided by the frontend core, which knows the
//! chat (ADR-0030). Here it is made sure that a file said to be in a project
//! is, wherever a link or a `..` leads.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;

use crate::fs_confine::confine_to_project;
use crate::workspace_file::write_private;

/// Leaves room for the folders before it on every system.
const LONGEST_NAME: usize = 100;

pub fn save(folder: &Path, name: &str, data: &str) -> Result<PathBuf, String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|why| format!("The file arrived damaged: {why}"))?;
    let own = folder.join(unused_name());
    fs::create_dir_all(&own).map_err(|why| why.to_string())?;
    let path = own.join(safe_name(name));
    write_private(&path, &bytes).map_err(|why| why.to_string())?;
    Ok(path)
}

/// Fits in one message to the phone, base64 and all.
const LARGEST_FILE: u64 = 10 * 1024 * 1024;

/// A file in the folder `within`, or anywhere without one, in base64.
pub fn read(path: &str, within: Option<&str>) -> Result<String, String> {
    let file = match within {
        Some(folder) => {
            let requested = Path::new(folder).join(path);
            confine_to_project(folder, &requested.to_string_lossy(), true)
                .map_err(|_| format!("{path} is not in this project, or not there any more."))?
        }
        None => whole_path(path)?,
    };
    let about = fs::metadata(&file).map_err(|why| format!("{path} could not be opened: {why}"))?;
    if !about.is_file() {
        return Err(format!("{path} is not a file."));
    }
    if about.len() > LARGEST_FILE {
        return Err(format!(
            "{path} is larger than 10 MB. Open it on your computer."
        ));
    }
    let bytes = fs::read(&file).map_err(|why| format!("{path} could not be read: {why}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// Agents write `~/Desktop/slides.html` to people.
fn whole_path(path: &str) -> Result<PathBuf, String> {
    let file = match (path.strip_prefix("~/"), std::env::home_dir()) {
        (Some(rest), Some(home)) => home.join(rest),
        _ => PathBuf::from(path),
    };
    if file.is_absolute() {
        Ok(file)
    } else {
        Err(format!("{path} does not say which folder it is in."))
    }
}

fn unused_name() -> String {
    static SAVED: AtomicU64 = AtomicU64::new(0);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let count = SAVED.fetch_add(1, Ordering::Relaxed);
    format!("{}-{count}", now.as_millis())
}

/// The name without anything that would put the file elsewhere, or that one
/// of the systems does not take.
fn safe_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let clean: String = last
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    // Windows drops these from the end; on their own, dots are a folder.
    let clean = clean.trim_start().trim_end_matches(['.', ' ']);
    if clean.is_empty() {
        return "file".to_owned();
    }
    shortened(clean)
}

/// Cut in front of the ending, which says what kind of file it is.
fn shortened(name: &str) -> String {
    if name.len() <= LONGEST_NAME {
        return name.to_owned();
    }
    let ending = Path::new(name).extension().and_then(|e| e.to_str());
    let ending = ending.filter(|e| e.len() < 10).map(|e| format!(".{e}"));
    let ending = ending.unwrap_or_default();
    let mut room = LONGEST_NAME - ending.len();
    while !name.is_char_boundary(room) {
        room -= 1;
    }
    format!("{}{ending}", &name[..room])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_keeps_its_name_and_contents() {
        let folder = tempfile::tempdir().unwrap();
        let path = save(folder.path(), "Screenshot 1.png", "aGk=").unwrap();
        assert_eq!(path.file_name().unwrap(), "Screenshot 1.png");
        assert_eq!(fs::read(path).unwrap(), b"hi");
    }

    #[test]
    fn two_files_of_one_name_do_not_replace_each_other() {
        let folder = tempfile::tempdir().unwrap();
        let first = save(folder.path(), "image.jpg", "aGk=").unwrap();
        let second = save(folder.path(), "image.jpg", "aG8=").unwrap();
        assert_ne!(first, second);
        assert_eq!(fs::read(first).unwrap(), b"hi");
    }

    #[test]
    fn a_name_cannot_lead_out_of_the_folder() {
        for name in [
            "../../.zshrc",
            "/etc/hosts",
            "..\\..\\a.bat",
            "..",
            "C:\\x\\a.bat",
        ] {
            let folder = tempfile::tempdir().unwrap();
            let path = save(folder.path(), name, "aGk=").unwrap();
            let own = path.parent().unwrap();
            assert_eq!(own.parent().unwrap(), folder.path(), "{name}");
        }
    }

    #[test]
    fn a_name_fits_every_system() {
        assert_eq!(safe_name("a:b?\n.png"), "a_b__.png");
        assert_eq!(safe_name(".env"), ".env");
        assert_eq!(safe_name("  "), "file");
        assert_eq!(safe_name("draft. "), "draft");
        let long = safe_name(&format!("{}.png", "é".repeat(300)));
        assert!(long.len() <= LONGEST_NAME, "{}", long.len());
        assert!(long.ends_with(".png"));
    }

    fn text_of(data: Result<String, String>) -> Result<String, String> {
        let bytes = base64::engine::general_purpose::STANDARD.decode(data?);
        Ok(String::from_utf8(bytes.unwrap()).unwrap())
    }

    #[test]
    fn a_project_file_is_read_by_either_path() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path().to_str().unwrap();
        fs::create_dir(project.path().join("docs")).unwrap();
        let file = project.path().join("docs/a.html");
        fs::write(&file, "<p>hi").unwrap();

        assert_eq!(text_of(read("docs/a.html", Some(root))).unwrap(), "<p>hi");
        let whole = file.to_str().unwrap();
        assert_eq!(text_of(read(whole, Some(root))).unwrap(), "<p>hi");
        assert_eq!(text_of(read(whole, None)).unwrap(), "<p>hi");
    }

    #[test]
    fn nothing_leads_out_of_the_project() {
        let around = tempfile::tempdir().unwrap();
        let project = around.path().join("shop");
        fs::create_dir(&project).unwrap();
        fs::write(around.path().join("secret.txt"), "x").unwrap();
        let root = Some(project.to_str().unwrap());

        let outside = around.path().join("secret.txt");
        assert!(read("../secret.txt", root).is_err());
        assert!(read(outside.to_str().unwrap(), root).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, project.join("link.txt")).unwrap();
            assert!(read("link.txt", root).is_err());
        }
    }

    #[test]
    fn what_cannot_be_shown_says_why() {
        let folder = tempfile::tempdir().unwrap();
        let root = Some(folder.path().to_str().unwrap());
        let large = fs::File::create(folder.path().join("large.html")).unwrap();
        large.set_len(LARGEST_FILE + 1).unwrap();

        assert!(read("large.html", root).unwrap_err().contains("10 MB"));
        assert!(read("gone.html", root).unwrap_err().contains("gone.html"));
        assert!(read(".", root).unwrap_err().contains("not a file"));
        // Relative to what?
        assert!(read("large.html", None).is_err());
    }

    #[test]
    fn a_damaged_file_is_not_kept() {
        let folder = tempfile::tempdir().unwrap();
        assert!(save(folder.path(), "a.png", "not base64!").is_err());
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 0);
    }
}
