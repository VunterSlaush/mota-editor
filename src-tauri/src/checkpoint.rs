//! File checkpoints — a snapshot of the project's files before each
//! prompt, and the way back to one (ADR-0026).
//!
//! Git plumbing against a throwaway index: the snapshot is a commit
//! object no ref names, so the user's index, HEAD, branches and stash
//! are never written, and git's own gc clears old snapshots away. What
//! may be touched on the way back is decided in `agent_core::checkpoint`.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use agent_core::checkpoint::{self, Checkpoint, RestorePlan};
use serde::Serialize;
use tokio::io::AsyncWriteExt;

use crate::commands::run_blocking;
use crate::runner;

/// An untracked file past this size is left out. Saving one means copying
/// it into `.git`, and a dataset dropped in the folder must not be copied
/// there every time it changes.
const LARGE_FILE: u64 = 10 * 1024 * 1024;

/// How long a prompt may wait for its snapshot. A folder too slow for
/// this goes without one rather than making every message wait.
const SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(10);

const EXPIRED: &str = "This checkpoint is no longer available — git clears old ones away \
                       after about two weeks.";

/// Snapshot the project's files. `None` when the folder is not in a git
/// repository: there is nowhere to keep one.
#[tauri::command]
pub async fn checkpoint_create(project_path: String) -> Result<Option<String>, String> {
    let taken = tokio::time::timeout(SNAPSHOT_TIMEOUT, take(&project_path))
        .await
        .map_err(|_| "Taking a checkpoint of this folder takes too long.".to_owned())??;
    Ok(taken.map(|snapshot| snapshot.id))
}

/// What going back would change, and the state that answer is about.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestorePreview {
    /// The files as they were when this was worked out. Handed back to
    /// `checkpoint_restore`, which refuses if they have moved on.
    snapshot: String,
    #[serde(flatten)]
    plan: RestorePlan,
}

#[tauri::command]
pub async fn checkpoint_preview(
    project_path: String,
    checkpoint_id: String,
) -> Result<RestorePreview, String> {
    let target = read(&project_path, &checkpoint_id).await?;
    let now = take(&project_path).await?.ok_or(EXPIRED)?;
    let plan = plan(&project_path, &now.checkpoint, &target).await?;
    Ok(RestorePreview { snapshot: now.id, plan })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreOutcome {
    /// The files as they were just before, so this can itself be undone.
    undo: String,
    written: usize,
    deleted: usize,
    /// Set when it stopped partway; `undo` still holds the way back.
    problem: Option<String>,
}

/// Put the files back as the checkpoint has them. `snapshot` is the one
/// the preview returned: what the user agreed to is what happens, or
/// nothing does.
#[tauri::command]
pub async fn checkpoint_restore(
    project_path: String,
    checkpoint_id: String,
    snapshot: String,
) -> Result<RestoreOutcome, String> {
    let target = read(&project_path, &checkpoint_id).await?;
    let previewed = read(&project_path, &snapshot).await?;
    let now = take(&project_path).await?.ok_or(EXPIRED)?;
    if now.checkpoint != previewed {
        return Err("The files changed while you were deciding. Nothing was touched — \
                    look at the list again."
            .to_owned());
    }
    let plan = plan(&project_path, &now.checkpoint, &target).await?;
    let problem = apply(&project_path, &target, &plan).await.err();
    Ok(RestoreOutcome {
        undo: now.id,
        written: plan.write.len(),
        deleted: plan.delete.len(),
        problem,
    })
}

struct Snapshot {
    id: String,
    checkpoint: Checkpoint,
}

async fn take(project: &str) -> Result<Option<Snapshot>, String> {
    let plain = Git::new(project);
    let Ok(index) = plain.run(&["rev-parse", "--git-path", "index"]).await else {
        return Ok(None);
    };
    let (untracked, ignored) = tokio::join!(
        plain.run(&["ls-files", "-z", "--others", "--exclude-standard"]),
        plain.run(&[
            "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory",
        ]),
    );
    let too_large = unsuitable(project, split_nul(&untracked?)).await?;

    // Starting from the user's own index is what makes this fast: git
    // already knows which tracked files have not changed since.
    let scratch = ScratchIndex::copy_of(&Path::new(project).join(index.trim_end()))?;
    let git = Git { project, index: Some(&scratch.path) };
    git.run_with_input(
        &[
            // A line-ending warning is not a reason to go without.
            "-c", "core.safecrlf=false",
            "add", "--all", "--pathspec-from-file=-", "--pathspec-file-nul",
        ],
        &everything_but(&too_large),
    )
    .await?;
    let tree = git.run(&["write-tree"]).await?.trim().to_owned();

    let mut unsaved = split_nul(&ignored?);
    unsaved.extend(too_large);
    let id = git
        .run_with_input(
            &["commit-tree", &tree, "-F", "-"],
            &checkpoint::commit_message(&unsaved),
        )
        .await?;
    Ok(Some(Snapshot {
        id: id.trim().to_owned(),
        checkpoint: Checkpoint { tree, unsaved },
    }))
}

async fn read(project: &str, id: &str) -> Result<Checkpoint, String> {
    if !checkpoint::is_object_id(id) {
        return Err("Not a checkpoint.".to_owned());
    }
    let raw = Git::new(project)
        .run(&["cat-file", "commit", id])
        .await
        .map_err(|_| EXPIRED.to_owned())?;
    checkpoint::parse_commit(&raw).ok_or_else(|| "Not a checkpoint.".to_owned())
}

async fn plan(
    project: &str,
    now: &Checkpoint,
    target: &Checkpoint,
) -> Result<RestorePlan, String> {
    let diff = Git::new(project)
        .run(&[
            "diff-tree", "-r", "-z", "--no-renames", "--name-status",
            // Only this folder, spelled from this folder: the project may
            // be one corner of a larger repository.
            "--relative",
            // A submodule is its own repository, with its own history.
            "--ignore-submodules=all",
            &now.tree, &target.tree,
        ])
        .await?;
    Ok(checkpoint::plan_restore(&diff, now, target))
}

/// Deletions first: a new file may sit where a folder has to come back.
async fn apply(project: &str, target: &Checkpoint, plan: &RestorePlan) -> Result<(), String> {
    let root = PathBuf::from(project);
    let doomed = plan.delete.clone();
    run_blocking(move || delete_files(&root, &doomed)).await?;
    if plan.write.is_empty() {
        return Ok(());
    }
    let scratch = ScratchIndex::empty();
    let git = Git { project, index: Some(&scratch.path) };
    git.run(&["read-tree", &target.tree]).await?;
    let paths: String = plan.write.iter().map(|path| format!("{path}\0")).collect();
    git.run_with_input(&["checkout-index", "--force", "-z", "--stdin"], &paths)
        .await
        .map(|_| ())
}

fn delete_files(root: &Path, paths: &[String]) -> Result<(), String> {
    for path in paths {
        let file = root.join(path);
        match std::fs::remove_file(&file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                return Err(format!("Could not remove {path}: {e}"));
            }
            _ => remove_empty_parents(root, &file),
        }
    }
    Ok(())
}

/// Git keeps no empty folders, so one emptied here was made since.
/// `remove_dir` refuses a folder with anything in it, which is the check.
fn remove_empty_parents(root: &Path, file: &Path) {
    for folder in file.ancestors().skip(1) {
        if folder == root || std::fs::remove_dir(folder).is_err() {
            return;
        }
    }
}

/// Untracked paths that stay out of the snapshot: very large files, and
/// repositories nested in this one (listed with a trailing slash).
async fn unsuitable(project: &str, untracked: Vec<String>) -> Result<Vec<String>, String> {
    let root = PathBuf::from(project);
    run_blocking(move || {
        Ok(untracked
            .into_iter()
            .filter(|path| {
                path.ends_with('/')
                    || std::fs::symlink_metadata(root.join(path))
                        .is_ok_and(|meta| meta.len() > LARGE_FILE)
            })
            .collect())
    })
    .await
}

/// Pathspecs for the whole folder minus `excluded`, NUL-separated.
fn everything_but(excluded: &[String]) -> String {
    let mut specs = ".".to_owned();
    for path in excluded {
        specs.push_str("\0:(exclude,literal)");
        specs.push_str(path.trim_end_matches('/'));
    }
    specs
}

fn split_nul(output: &str) -> Vec<String> {
    output.split('\0').filter(|path| !path.is_empty()).map(str::to_owned).collect()
}

/// A git index of our own, gone when dropped.
struct ScratchIndex {
    path: PathBuf,
}

impl ScratchIndex {
    fn empty() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let name = format!(
            "mota-checkpoint-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        let path = std::env::temp_dir().join(name);
        // Left by a crashed process that had this pid before us.
        let _ = std::fs::remove_file(&path);
        Self { path }
    }

    /// A repository with nothing committed or staged has no index yet.
    fn copy_of(index: &Path) -> Result<Self, String> {
        let scratch = Self::empty();
        match std::fs::copy(index, &scratch.path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                Err(format!("Could not read git's index: {e}"))
            }
            _ => Ok(scratch),
        }
    }
}

impl Drop for ScratchIndex {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
        let _ = std::fs::remove_file(self.path.with_extension("lock"));
    }
}

/// Git in the project folder, on the user's index unless given another.
struct Git<'a> {
    project: &'a str,
    index: Option<&'a Path>,
}

impl<'a> Git<'a> {
    fn new(project: &'a str) -> Self {
        Self { project, index: None }
    }

    async fn run(&self, args: &[&str]) -> Result<String, String> {
        self.run_with_input(args, "").await
    }

    async fn run_with_input(&self, args: &[&str], input: &str) -> Result<String, String> {
        let mut full_args = vec!["-C".to_owned(), self.project.to_owned()];
        full_args.extend(args.iter().map(|arg| (*arg).to_owned()));
        let mut command = runner::os_command("git", &full_args);
        command
            .env("GIT_TERMINAL_PROMPT", "0")
            // Whoever set up this machine may not have told git who they
            // are, and these commits are not theirs anyway.
            .env("GIT_AUTHOR_NAME", "Mota Editor")
            .env("GIT_AUTHOR_EMAIL", "checkpoint@mota.invalid")
            .env("GIT_COMMITTER_NAME", "Mota Editor")
            .env("GIT_COMMITTER_EMAIL", "checkpoint@mota.invalid")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        if let Some(index) = self.index {
            command.env("GIT_INDEX_FILE", index);
        }
        let mut child = command.spawn().map_err(|e| format!("Could not run git: {e}"))?;
        let stdin = child.stdin.take();
        // Fed while the output is read: git answers as it goes, and a
        // long list would otherwise fill both pipes and stop.
        let feed = async move {
            if let Some(mut stdin) = stdin {
                // Git may be done before it has read everything.
                let _ = stdin.write_all(input.as_bytes()).await;
            }
        };
        let ((), output) = tokio::join!(feed, child.wait_with_output());
        let output = output.map_err(|e| format!("Could not run git: {e}"))?;
        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        } else {
            Err(String::from_utf8_lossy(&output.stderr).trim().to_owned())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    /// A real repository: the whole point is what git actually does.
    struct Repo {
        dir: TempDir,
    }

    impl Repo {
        async fn new() -> Self {
            let repo = Self { dir: tempfile::tempdir().expect("temp dir") };
            repo.git(&["init", "--quiet"]).await;
            // Git for Windows changes line endings unless told not to.
            repo.git(&["config", "core.autocrlf", "false"]).await;
            repo
        }

        fn path(&self) -> String {
            self.dir.path().to_string_lossy().into_owned()
        }

        async fn git(&self, args: &[&str]) -> String {
            Git::new(&self.path()).run(args).await.expect("git")
        }

        fn write(&self, path: &str, contents: &str) {
            let file = self.dir.path().join(path);
            std::fs::create_dir_all(file.parent().expect("parent")).expect("mkdir");
            std::fs::write(file, contents).expect("write");
        }

        fn read(&self, path: &str) -> Option<String> {
            std::fs::read_to_string(self.dir.path().join(path)).ok()
        }

        fn remove(&self, path: &str) {
            std::fs::remove_file(self.dir.path().join(path)).expect("remove");
        }

        async fn checkpoint(&self) -> String {
            checkpoint_create(self.path()).await.expect("checkpoint").expect("a repository")
        }

        async fn go_back(&self, id: &str) -> RestoreOutcome {
            let preview = checkpoint_preview(self.path(), id.to_owned()).await.expect("preview");
            checkpoint_restore(self.path(), id.to_owned(), preview.snapshot)
                .await
                .expect("restore")
        }
    }

    #[tokio::test]
    async fn going_back_undoes_edits_creations_and_deletions() {
        let repo = Repo::new().await;
        repo.write("kept.ts", "same");
        repo.write("edited.ts", "before");
        repo.write("sub/deleted.ts", "precious");
        let id = repo.checkpoint().await;

        repo.write("edited.ts", "after");
        repo.remove("sub/deleted.ts");
        repo.write("made/up/new.ts", "new");
        let outcome = repo.go_back(&id).await;

        assert_eq!(outcome.problem, None);
        assert_eq!((outcome.written, outcome.deleted), (2, 1));
        assert_eq!(repo.read("edited.ts").as_deref(), Some("before"));
        assert_eq!(repo.read("sub/deleted.ts").as_deref(), Some("precious"));
        assert_eq!(repo.read("kept.ts").as_deref(), Some("same"));
        assert!(!repo.dir.path().join("made").exists(), "emptied folders go too");
    }

    #[tokio::test]
    async fn going_back_can_itself_be_undone() {
        let repo = Repo::new().await;
        repo.write("a.ts", "before");
        let id = repo.checkpoint().await;
        repo.write("a.ts", "after");
        repo.write("b.ts", "new");

        let outcome = repo.go_back(&id).await;
        assert_eq!(repo.read("b.ts"), None);
        repo.go_back(&outcome.undo).await;

        assert_eq!(repo.read("a.ts").as_deref(), Some("after"));
        assert_eq!(repo.read("b.ts").as_deref(), Some("new"));
    }

    #[tokio::test]
    async fn the_users_own_git_state_is_never_touched() {
        let repo = Repo::new().await;
        repo.write("a.ts", "committed");
        repo.git(&["add", "."]).await;
        repo.git(&["commit", "--quiet", "--message", "first"]).await;
        repo.write("a.ts", "staged");
        repo.git(&["add", "."]).await;
        repo.write("a.ts", "unstaged");
        let state = || async {
            [
                repo.git(&["diff", "--cached"]).await,
                repo.git(&["rev-parse", "HEAD"]).await,
                repo.git(&["for-each-ref"]).await,
                repo.git(&["log", "--all", "--oneline"]).await,
            ]
        };
        let before = state().await;

        let id = repo.checkpoint().await;
        repo.write("a.ts", "agent");
        repo.go_back(&id).await;

        assert_eq!(repo.read("a.ts").as_deref(), Some("unstaged"));
        assert_eq!(state().await, before);
    }

    #[tokio::test]
    async fn an_ignored_file_survives_being_unignored() {
        let repo = Repo::new().await;
        repo.write(".gitignore", ".env\nbuild/\n");
        repo.write(".env", "SECRET=1");
        repo.write("build/out.js", "built");
        let id = repo.checkpoint().await;

        // Now both look like files the agent just created.
        repo.write(".gitignore", "");
        let preview = checkpoint_preview(repo.path(), id.clone()).await.expect("preview");
        assert_eq!(preview.plan.kept, [".env", "build/out.js"]);
        assert!(preview.plan.delete.is_empty());

        repo.go_back(&id).await;
        assert_eq!(repo.read(".env").as_deref(), Some("SECRET=1"));
        assert_eq!(repo.read("build/out.js").as_deref(), Some("built"));
        assert_eq!(repo.read(".gitignore").as_deref(), Some(".env\nbuild/\n"));
    }

    #[tokio::test]
    async fn a_very_large_untracked_file_is_left_out_and_left_alone() {
        let repo = Repo::new().await;
        repo.write("a.ts", "before");
        let big = std::fs::File::create(repo.dir.path().join("[big] data.bin")).expect("create");
        big.set_len(LARGE_FILE + 1).expect("grow");
        let id = repo.checkpoint().await;

        // Shrunk since, so it is saved now and was not then.
        repo.write("[big] data.bin", "small");
        repo.write("a.ts", "after");
        repo.go_back(&id).await;

        assert_eq!(repo.read("[big] data.bin").as_deref(), Some("small"));
        assert_eq!(repo.read("a.ts").as_deref(), Some("before"));
    }

    #[tokio::test]
    async fn nothing_happens_when_the_files_moved_on_after_the_preview() {
        let repo = Repo::new().await;
        repo.write("a.ts", "before");
        let id = repo.checkpoint().await;
        repo.write("a.ts", "after");
        let preview = checkpoint_preview(repo.path(), id.clone()).await.expect("preview");
        repo.write("a.ts", "typed while the dialog was open");

        let refused = checkpoint_restore(repo.path(), id, preview.snapshot).await;

        assert!(refused.is_err());
        assert_eq!(repo.read("a.ts").as_deref(), Some("typed while the dialog was open"));
    }

    #[tokio::test]
    async fn a_project_in_a_corner_of_a_repository_leaves_the_rest_alone() {
        let repo = Repo::new().await;
        repo.write("other/b.ts", "before");
        repo.write("app/a.ts", "before");
        let app = repo.dir.path().join("app").to_string_lossy().into_owned();
        let id = checkpoint_create(app.clone()).await.expect("checkpoint").expect("repo");
        repo.write("other/b.ts", "after");
        repo.write("app/a.ts", "after");
        repo.write("app/new.ts", "new");

        let preview = checkpoint_preview(app.clone(), id.clone()).await.expect("preview");
        assert_eq!(preview.plan.write, ["a.ts"]);
        assert_eq!(preview.plan.delete, ["new.ts"]);
        checkpoint_restore(app, id, preview.snapshot).await.expect("restore");

        assert_eq!(repo.read("app/a.ts").as_deref(), Some("before"));
        assert_eq!(repo.read("app/new.ts"), None);
        assert_eq!(repo.read("other/b.ts").as_deref(), Some("after"));
    }

    #[tokio::test]
    async fn a_file_and_a_folder_can_trade_places() {
        let repo = Repo::new().await;
        repo.write("thing/inner.ts", "folder");
        let id = repo.checkpoint().await;
        repo.remove("thing/inner.ts");
        std::fs::remove_dir(repo.dir.path().join("thing")).expect("rmdir");
        repo.write("thing", "file");

        let outcome = repo.go_back(&id).await;
        assert_eq!(repo.read("thing/inner.ts").as_deref(), Some("folder"));
        repo.go_back(&outcome.undo).await;
        assert_eq!(repo.read("thing").as_deref(), Some("file"));
    }

    #[tokio::test]
    async fn a_nested_repository_does_not_stop_the_snapshot() {
        let repo = Repo::new().await;
        repo.write("a.ts", "before");
        repo.write("nested/x.ts", "x");
        let nested = repo.dir.path().join("nested").to_string_lossy().into_owned();
        Git::new(&nested).run(&["init", "--quiet"]).await.expect("init");

        let id = repo.checkpoint().await;
        repo.write("a.ts", "after");
        repo.go_back(&id).await;

        assert_eq!(repo.read("a.ts").as_deref(), Some("before"));
        assert_eq!(repo.read("nested/x.ts").as_deref(), Some("x"));
    }

    #[tokio::test]
    async fn a_folder_outside_git_has_no_checkpoint() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().to_string_lossy().into_owned();
        assert_eq!(checkpoint_create(path).await, Ok(None));
    }

    #[tokio::test]
    async fn an_ordinary_commit_or_a_lost_one_is_refused() {
        let repo = Repo::new().await;
        repo.write("a.ts", "x");
        repo.git(&["add", "."]).await;
        repo.git(&["commit", "--quiet", "--message", "mine"]).await;
        let head = repo.git(&["rev-parse", "HEAD"]).await.trim().to_owned();

        for id in [head, "0".repeat(40), "HEAD".to_owned()] {
            assert!(checkpoint_preview(repo.path(), id).await.is_err());
        }
    }
}
