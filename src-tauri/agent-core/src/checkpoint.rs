//! File checkpoints — the pure half: what a snapshot records about
//! itself, and which files going back to one may touch.
//!
//! The rule everything here serves: **never touch a file whose contents
//! are not saved somewhere.** A snapshot leaves files out (ignored ones,
//! very large ones), so "not in the snapshot" does not mean "did not
//! exist" — reading it that way would delete someone's `.env` the moment
//! an agent edited `.gitignore`. Each snapshot therefore names what it
//! left out, and the plan keeps its hands off those paths.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

/// First line of a checkpoint commit. Going back to a commit that does
/// not start with it is refused: an id reaches the shell from a stored
/// transcript, and a checkpoint is the only thing it may name.
const MARKER: &str = "mota-checkpoint";

/// A snapshot: a git commit no ref points at, whose message says what it
/// left out.
#[derive(Debug, Clone, PartialEq)]
pub struct Checkpoint {
    /// The commit's tree — equal trees mean equal saved files.
    pub tree: String,
    /// Paths that existed but were not saved; a folder ends in `/`.
    pub unsaved: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct Manifest {
    unsaved: Vec<String>,
}

/// The commit message for a snapshot that left `unsaved` out.
pub fn commit_message(unsaved: &[String]) -> String {
    let manifest = Manifest { unsaved: unsaved.to_vec() };
    let json = serde_json::to_string(&manifest).unwrap_or_else(|_| "{}".to_owned());
    format!("{MARKER}\n\n{json}\n")
}

/// Read a raw commit object (`git cat-file commit`) back. `None` for any
/// commit that is not one of ours.
pub fn parse_commit(raw: &str) -> Option<Checkpoint> {
    let (headers, message) = raw.split_once("\n\n")?;
    let tree = headers.lines().find_map(|line| line.strip_prefix("tree "))?;
    let json = message.strip_prefix(MARKER)?;
    let manifest: Manifest = serde_json::from_str(json.trim()).ok()?;
    Some(Checkpoint { tree: tree.to_owned(), unsaved: manifest.unsaved })
}

/// Whether this could be a git object id — checked before one goes on a
/// command line, where anything else might read as a flag or a refspec.
pub fn is_object_id(id: &str) -> bool {
    matches!(id.len(), 40 | 64) && id.chars().all(|c| c.is_ascii_hexdigit())
}

/// What going back to a checkpoint would do, by path.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestorePlan {
    /// Rewritten with their checkpoint contents, or brought back.
    pub write: Vec<String>,
    /// Created since the checkpoint.
    pub delete: Vec<String>,
    /// Different, but left alone: one side of the difference was never
    /// saved, so acting on it could not be undone.
    pub kept: Vec<String>,
}

/// Plan the way from the files as they are (`now`) to `target`.
///
/// `diff` is `git diff-tree -z --name-status now target`: status and
/// path, alternating, NUL-terminated.
pub fn plan_restore(diff: &str, now: &Checkpoint, target: &Checkpoint) -> RestorePlan {
    let unsaved_now = PathSet::new(&now.unsaved);
    let unsaved_then = PathSet::new(&target.unsaved);
    let mut plan = RestorePlan::default();
    let mut fields = diff.split('\0');
    while let (Some(status), Some(path)) = (fields.next(), fields.next()) {
        let deleting = status == "D";
        // Deleting is wrong if the file was there and merely unsaved;
        // writing is wrong if what is there now is unsaved. A path git
        // could not spell in UTF-8 does not name a file here at all.
        let blocked = if deleting { &unsaved_then } else { &unsaved_now };
        if blocked.touches(path) || path.contains(char::REPLACEMENT_CHARACTER) {
            plan.kept.push(path.to_owned());
        } else if deleting {
            plan.delete.push(path.to_owned());
        } else {
            plan.write.push(path.to_owned());
        }
    }
    plan
}

/// Paths, asked about by kinship: a folder stands for all it holds, and
/// a file stands in the way of a folder by the same name.
struct PathSet(BTreeSet<String>);

impl PathSet {
    fn new(paths: &[String]) -> Self {
        Self(paths.iter().map(|path| path.trim_end_matches('/').to_owned()).collect())
    }

    /// Whether `path` is in the set, inside something in it, or holds
    /// something in it.
    fn touches(&self, path: &str) -> bool {
        let inside = path
            .match_indices('/')
            .map(|(at, _)| &path[..at])
            .chain([path])
            .any(|ancestor| self.0.contains(ancestor));
        let prefix = format!("{path}/");
        inside
            || self
                .0
                .range(prefix.clone()..)
                .next()
                .is_some_and(|next| next.starts_with(&prefix))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn leaving_out(unsaved: &[&str]) -> Checkpoint {
        Checkpoint {
            tree: "t".to_owned(),
            unsaved: unsaved.iter().map(|path| (*path).to_owned()).collect(),
        }
    }

    fn paths(list: &[&str]) -> Vec<String> {
        list.iter().map(|path| (*path).to_owned()).collect()
    }

    #[test]
    fn a_checkpoint_survives_the_trip_through_a_commit() {
        let unsaved = paths(&["node_modules/", "odd \"name\"\nwith a newline"]);
        let raw = format!(
            "tree abc\nauthor x\ncommitter x\n\n{}",
            commit_message(&unsaved)
        );
        assert_eq!(
            parse_commit(&raw),
            Some(Checkpoint { tree: "abc".to_owned(), unsaved })
        );
    }

    #[test]
    fn someone_elses_commit_is_not_a_checkpoint() {
        assert_eq!(parse_commit("tree abc\nauthor x\n\nfix: a bug\n"), None);
        assert_eq!(parse_commit("garbage"), None);
    }

    #[test]
    fn only_a_full_object_id_may_reach_the_command_line() {
        assert!(is_object_id(&"a".repeat(40)));
        assert!(is_object_id(&"0".repeat(64)));
        for id in ["", "HEAD", "abc123", "--output=x", &"g".repeat(40)] {
            assert!(!is_object_id(id), "{id}");
        }
    }

    #[test]
    fn changed_and_deleted_files_come_back_and_new_ones_go() {
        let plan = plan_restore(
            "M\0a.ts\0A\0gone.ts\0D\0new.ts\0T\0link\0",
            &leaving_out(&[]),
            &leaving_out(&[]),
        );
        assert_eq!(plan.write, paths(&["a.ts", "gone.ts", "link"]));
        assert_eq!(plan.delete, paths(&["new.ts"]));
        assert!(plan.kept.is_empty());
    }

    #[test]
    fn a_file_that_was_there_but_unsaved_is_never_deleted() {
        // The agent un-ignored `.env`, so it now looks newly created.
        let plan = plan_restore(
            "D\0.env\0D\0dist/app.js\0D\0new.ts\0",
            &leaving_out(&[]),
            &leaving_out(&[".env", "dist/"]),
        );
        assert_eq!(plan.kept, paths(&[".env", "dist/app.js"]));
        assert_eq!(plan.delete, paths(&["new.ts"]));
    }

    #[test]
    fn a_file_whose_present_contents_are_unsaved_is_never_overwritten() {
        // Small enough to save then, grown past the limit since.
        let plan = plan_restore(
            "A\0data.bin\0M\0a.ts\0",
            &leaving_out(&["data.bin"]),
            &leaving_out(&[]),
        );
        assert_eq!(plan.kept, paths(&["data.bin"]));
        assert_eq!(plan.write, paths(&["a.ts"]));
    }

    #[test]
    fn a_file_does_not_replace_a_folder_holding_unsaved_ones() {
        let plan = plan_restore(
            "A\0out\0A\0out-dir.ts\0",
            &leaving_out(&["out/cache.db"]),
            &leaving_out(&[]),
        );
        assert_eq!(plan.kept, paths(&["out"]));
        // A shared prefix is not kinship.
        assert_eq!(plan.write, paths(&["out-dir.ts"]));
    }

    #[test]
    fn no_differences_is_an_empty_plan() {
        assert_eq!(
            plan_restore("", &leaving_out(&[]), &leaving_out(&[])),
            RestorePlan::default()
        );
    }
}
