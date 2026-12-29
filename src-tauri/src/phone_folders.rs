//! The folders of this computer, for a phone that opens one as a project
//! (ADR-0030).

use std::fs::{self, DirEntry};
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;

/// More than anyone scrolls through on a phone.
const MOST_NAMES: usize = 500;

/// Windows has no folder that its drives are in, so this stands for it.
const ALL_DRIVES: &str = "";

#[derive(Debug, Serialize, PartialEq)]
pub struct Folder {
    path: String,
    /// The folder it is in. None at the top.
    #[serde(skip_serializing_if = "Option::is_none")]
    parent: Option<String>,
    folders: Vec<Subfolder>,
    files: Vec<String>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Subfolder {
    name: String,
    path: String,
}

/// What is in a folder, hidden things aside. The user's own without a path.
pub fn list(path: Option<&str>) -> Result<Folder, String> {
    match path {
        Some(ALL_DRIVES) if cfg!(windows) => Ok(all_drives()),
        Some(path) => list_folder(Path::new(path)),
        None => {
            let home = std::env::home_dir().ok_or("Your home folder could not be found.")?;
            list_folder(&home)
        }
    }
}

/// A new, empty folder. Never more than one, and never in place of anything.
pub fn create(within: &Path, name: &str) -> Result<(), String> {
    must_be_absolute(within)?;
    if name.starts_with('.') {
        return Err(format!(
            "The dot would hide “{name}”. Begin with something else."
        ));
    }
    if !is_one_name(name) {
        return Err(format!("“{name}” cannot be the name of a folder."));
    }
    fs::create_dir(within.join(name)).map_err(|why| match why.kind() {
        ErrorKind::AlreadyExists => format!("There is already a “{name}” here."),
        ErrorKind::PermissionDenied => format!(
            "Mota may not create anything in {}. You can allow it on your computer.",
            within.display()
        ),
        ErrorKind::NotFound => format!("{} is not there any more.", within.display()),
        _ => format!("“{name}” could not be created here."),
    })
}

/// Not a path, which could lead out of the folder it is meant for.
fn is_one_name(name: &str) -> bool {
    let mut parts = Path::new(name).components();
    let is_plain = matches!(parts.next(), Some(Component::Normal(part)) if part == name);
    is_plain && parts.next().is_none() && !name.contains('\\')
}

fn must_be_absolute(folder: &Path) -> Result<(), String> {
    if folder.is_absolute() {
        return Ok(());
    }
    Err(format!(
        "{} does not say which folder it is in.",
        folder.display()
    ))
}

fn list_folder(folder: &Path) -> Result<Folder, String> {
    must_be_absolute(folder)?;
    let entries = fs::read_dir(folder).map_err(|why| reason(folder, why.kind()))?;
    let mut folders = Vec::new();
    let mut files = Vec::new();
    for entry in entries.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        if is_folder(&entry) {
            let path = text(&entry.path());
            folders.push(Subfolder { name, path });
        } else {
            files.push(name);
        }
    }
    folders.sort_by_key(|sub| sub.name.to_lowercase());
    files.sort_by_key(|name| name.to_lowercase());
    folders.truncate(MOST_NAMES);
    files.truncate(MOST_NAMES - folders.len());
    Ok(Folder {
        path: text(folder),
        parent: parent_of(folder),
        folders,
        files,
    })
}

/// Follows a link, and looks into nothing: on a Mac that would have the
/// system ask the user about every protected folder in a list.
fn is_folder(entry: &DirEntry) -> bool {
    match entry.file_type() {
        Ok(kind) if kind.is_symlink() => entry.path().is_dir(),
        Ok(kind) => kind.is_dir(),
        Err(_) => false,
    }
}

fn parent_of(folder: &Path) -> Option<String> {
    let top = cfg!(windows).then(|| ALL_DRIVES.to_owned());
    folder.parent().map(text).or(top)
}

/// From C on: looking for a floppy disk takes seconds.
fn all_drives() -> Folder {
    let folders = ('C'..='Z')
        .map(|letter| PathBuf::from(format!("{letter}:\\")))
        .filter(|drive| drive.exists())
        .map(|drive| Subfolder {
            name: text(&drive),
            path: text(&drive),
        })
        .collect();
    Folder {
        path: ALL_DRIVES.to_owned(),
        parent: None,
        folders,
        files: Vec::new(),
    }
}

fn reason(folder: &Path, why: ErrorKind) -> String {
    let folder = folder.display();
    match why {
        ErrorKind::PermissionDenied => {
            format!("Mota may not look in {folder}. You can allow it on your computer.")
        }
        ErrorKind::NotFound => format!("{folder} is not there any more."),
        _ => format!("{folder} could not be opened."),
    }
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(folder: &Folder) -> Vec<&str> {
        folder.folders.iter().map(|sub| sub.name.as_str()).collect()
    }

    #[test]
    fn a_folder_shows_what_is_in_it_and_the_way_on() {
        let around = tempfile::tempdir().unwrap();
        for name in ["shop", "Site", ".git"] {
            fs::create_dir(around.path().join(name)).unwrap();
        }
        for name in ["b.txt", "A.txt", ".env"] {
            fs::write(around.path().join(name), "").unwrap();
        }
        let listed = list(around.path().to_str()).unwrap();
        assert_eq!(names(&listed), ["shop", "Site"]);
        assert_eq!(listed.files, ["A.txt", "b.txt"]);
        assert_eq!(listed.parent, around.path().parent().map(text));

        let shop = list(Some(&listed.folders[0].path)).unwrap();
        assert_eq!(shop.parent, Some(listed.path));
        assert!(shop.folders.is_empty() && shop.files.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_a_folder_is_a_folder() {
        let around = tempfile::tempdir().unwrap();
        fs::create_dir(around.path().join("real")).unwrap();
        let link = |to: &str, name: &str| {
            std::os::unix::fs::symlink(around.path().join(to), around.path().join(name)).unwrap();
        };
        link("real", "link");
        link("gone", "broken");
        let listed = list(around.path().to_str()).unwrap();
        assert_eq!(names(&listed), ["link", "real"]);
        assert_eq!(listed.files, ["broken"]);
    }

    #[test]
    fn it_begins_at_home() {
        let home = std::env::home_dir().unwrap();
        assert_eq!(list(None).unwrap().path, text(&home));
    }

    #[test]
    fn a_folder_that_cannot_be_shown_says_why() {
        let around = tempfile::tempdir().unwrap();
        let gone = around.path().join("gone");
        let why = list(gone.to_str()).unwrap_err();
        assert!(why.contains("not there any more"), "{why}");
        // Relative to what?
        assert!(list(Some("shop")).is_err());
        assert!(reason(&gone, ErrorKind::PermissionDenied).contains("allow it"));
    }

    #[test]
    fn a_new_folder_is_empty_and_replaces_nothing() {
        let around = tempfile::tempdir().unwrap();
        create(around.path(), "my shop ñ").unwrap();
        assert_eq!(names(&list(around.path().to_str()).unwrap()), ["my shop ñ"]);

        fs::write(around.path().join("notes"), "kept").unwrap();
        for taken in ["my shop ñ", "notes"] {
            let why = create(around.path(), taken).unwrap_err();
            assert!(why.contains("already"), "{why}");
        }
        assert_eq!(fs::read(around.path().join("notes")).unwrap(), b"kept");
    }

    #[test]
    fn a_new_folder_goes_where_it_was_meant_to() {
        let around = tempfile::tempdir().unwrap();
        let within = around.path().join("within");
        fs::create_dir(&within).unwrap();
        for name in [
            "../out", "..", ".", "", "a/b", "a/", "/out", "a\\b", "..\\out", ".git", "a\0b",
        ] {
            assert!(create(&within, name).is_err(), "{name:?}");
        }
        assert_eq!(fs::read_dir(&within).unwrap().count(), 0);
        assert_eq!(fs::read_dir(around.path()).unwrap().count(), 1);

        assert!(create(Path::new("within"), "shop").is_err());
        let why = create(&around.path().join("gone"), "shop").unwrap_err();
        assert!(why.contains("not there any more"), "{why}");
    }

    #[test]
    fn a_crowded_folder_is_cut_short() {
        let around = tempfile::tempdir().unwrap();
        fs::create_dir(around.path().join("last")).unwrap();
        for number in 0..MOST_NAMES + 5 {
            fs::write(around.path().join(format!("{number}")), "").unwrap();
        }
        let listed = list(around.path().to_str()).unwrap();
        assert_eq!(names(&listed), ["last"]);
        assert_eq!(listed.files.len(), MOST_NAMES - 1);
    }
}
