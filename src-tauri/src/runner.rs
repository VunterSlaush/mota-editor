//! Process runner — spawns a provider's CLI for one turn and streams its
//! stdout through the provider's parser, emitting domain events to the
//! frontend. The only file that touches child processes.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;

use agent_core::{AgentEvent, Provider, TurnCommand};
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::process::{Child, Command};

/// Upper bound on retained child output (stdout kept for `parse_final`,
/// stderr kept for error summaries). A misbehaving CLI can stream
/// without limit; the app must not buffer it all.
const MAX_CAPTURE_BYTES: usize = 2 * 1024 * 1024;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WireEvent<'a> {
    tab_id: &'a str,
    event: &'a AgentEvent,
}

pub const EVENT_CHANNEL: &str = "agent-event";

pub fn emit(app: &AppHandle, tab_id: &str, event: &AgentEvent) {
    let _ = app.emit(EVENT_CHANNEL, WireEvent { tab_id, event });
}

/// Spawn the turn's process. Returns the child so the caller can register
/// it for cancellation.
pub fn spawn(command: &TurnCommand, project_path: &Path) -> std::io::Result<Child> {
    let mut cmd = os_command(&command.program, &command.args);
    cmd.current_dir(project_path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    cmd.spawn()
}

/// Resolve a program name to an absolute path by scanning PATH (and
/// PATHEXT on Windows) — never the process or project working
/// directory, so a hostile project folder cannot shadow a tool with a
/// planted `npx.cmd`. Real executables (`.com`/`.exe`) are preferred
/// over batch shims across all PATH entries. Results are cached for the
/// process lifetime.
pub fn resolve_program(program: &str) -> Option<PathBuf> {
    static CACHE: OnceLock<Mutex<HashMap<String, Option<PathBuf>>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let mut cache = cache.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(found) = cache.get(program) {
        return found.clone();
    }
    let found = find_on_path(program);
    cache.insert(program.to_owned(), found.clone());
    found
}

fn find_on_path(program: &str) -> Option<PathBuf> {
    let as_path = Path::new(program);
    if as_path.is_absolute() {
        return as_path.is_file().then(|| as_path.to_owned());
    }
    let dirs: Vec<PathBuf> = std::env::split_paths(&std::env::var_os("PATH")?)
        .filter(|d| !d.as_os_str().is_empty())
        .collect();
    for name in candidate_names(program) {
        for dir in &dirs {
            let full = dir.join(&name);
            if full.is_file() {
                return Some(full);
            }
        }
    }
    None
}

#[cfg(windows)]
fn candidate_names(program: &str) -> Vec<String> {
    if Path::new(program).extension().is_some() {
        return vec![program.to_owned()];
    }
    // Extension-major (not the dir-major CreateProcess order): a native
    // .exe anywhere on PATH beats a .cmd shim, because argv can be
    // passed to an .exe verbatim while batch files re-parse it.
    let pathext =
        std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_owned());
    let (mut exes, mut shims): (Vec<String>, Vec<String>) = (Vec::new(), Vec::new());
    for ext in pathext.split(';').filter(|e| !e.is_empty()) {
        let name = format!("{program}{ext}");
        if ext.eq_ignore_ascii_case(".bat") || ext.eq_ignore_ascii_case(".cmd") {
            shims.push(name);
        } else {
            exes.push(name);
        }
    }
    exes.extend(shims);
    exes
}

#[cfg(not(windows))]
fn candidate_names(program: &str) -> Vec<String> {
    vec![program.to_owned()]
}

/// Spawn the program directly — never through `cmd /C`. Arguments here
/// include repo-controlled strings (branch names, file paths) and raw
/// prompts; handing them to `cmd.exe` lets metacharacters (`&`, `|`,
/// `"`) break out into arbitrary commands. Spawning the resolved
/// absolute path keeps argv intact for `.exe`s, and for `.cmd`/`.bat`
/// shims Rust applies strict batch escaping and refuses arguments it
/// cannot make safe — failing closed instead of injecting.
#[cfg(windows)]
pub fn os_command(program: &str, args: &[String]) -> Command {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let resolved = resolve_program(program).unwrap_or_else(|| PathBuf::from(program));
    let mut cmd = Command::new(resolved);
    cmd.args(args);
    // Children that themselves shell out must not resolve programs from
    // our cwd either (it is the untrusted project folder).
    cmd.env("NoDefaultCurrentDirectoryInExePath", "1");
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

#[cfg(not(windows))]
pub fn os_command(program: &str, args: &[String]) -> Command {
    let resolved = resolve_program(program).unwrap_or_else(|| PathBuf::from(program));
    let mut cmd = Command::new(resolved);
    cmd.args(args);
    cmd
}

/// Make the command the first of a process group of its own, so that
/// `see_off` reaches whatever it starts. A no-op on Windows, where a process
/// can be followed to its children without one.
#[cfg_attr(windows, allow(unused_variables))]
pub fn lead_a_group(command: &mut Command) {
    #[cfg(unix)]
    command.process_group(0);
}

/// How long a process that was told to leave has to do so. The Claude
/// adapter takes about three seconds.
const LEAVING_PATIENCE: Duration = Duration::from_secs(6);

/// The ones that are being given it.
fn leaving() -> MutexGuard<'static, BTreeSet<u32>> {
    static LEAVING: Mutex<BTreeSet<u32>> = Mutex::new(BTreeSet::new());
    LEAVING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Give a process whose input has just been closed the time to put its things
/// away, and then end it with everything it started. Returns at once.
///
/// Killing it right away would reach `npx` alone, and leave the agent behind
/// it running for as long as Mota does.
pub fn see_off(child: Child) {
    let Some(pid) = child.id() else { return };
    leaving().insert(pid);
    tauri::async_runtime::spawn(async move {
        end_within(child, LEAVING_PATIENCE).await;
        leaving().remove(&pid);
    });
}

/// End whatever is still being seen off. For when Mota itself leaves, and
/// nobody will be there once their time is up.
pub async fn end_those_leaving() {
    let pids = std::mem::take(&mut *leaving());
    for pid in pids {
        kill_tree(pid).await;
    }
}

async fn end_within(mut child: Child, patience: Duration) {
    let Some(pid) = child.id() else { return };
    // On Windows a process that is gone no longer leads to its children.
    let has_left = tokio::time::timeout(patience, child.wait()).await.is_ok();
    if !has_left || cfg!(unix) {
        kill_tree(pid).await;
    }
    let _ = child.start_kill();
}

#[cfg(unix)]
async fn kill_tree(pid: u32) {
    let group = format!("-{pid}");
    let _ = Command::new("/bin/kill")
        .args(["-KILL", "--", &group])
        .stderr(Stdio::null())
        .status()
        .await;
}

#[cfg(windows)]
async fn kill_tree(pid: u32) {
    let args = ["/T", "/F", "/PID", &pid.to_string()].map(str::to_owned);
    let _ = os_command("taskkill", &args)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await;
}

/// Pump the child's output through the provider parser until it exits,
/// then guarantee exactly one `TurnCompleted` reaches the frontend.
pub async fn stream_turn(
    app: AppHandle,
    tab_id: String,
    provider: &'static dyn Provider,
    mut child: Child,
) {
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    // Drain stderr concurrently with stdout: a child that fills the
    // ~64 KB stderr pipe while we are still reading stdout would block
    // on its next stderr write and the whole turn would deadlock.
    let stderr_task = stderr.map(|stderr| {
        tokio::spawn(async move {
            let mut text = String::new();
            let _ = stderr
                .take(MAX_CAPTURE_BYTES as u64)
                .read_to_string(&mut text)
                .await;
            text
        })
    });

    let wants_full_output = provider.wants_full_output();
    let mut full_output = String::new();
    let mut emitted_message = false;
    let mut completed = false;

    if let Some(stdout) = stdout {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if wants_full_output && full_output.len() < MAX_CAPTURE_BYTES {
                full_output.push_str(&line);
                full_output.push('\n');
            }
            for event in provider.parse_line(&line) {
                track(&event, &mut emitted_message, &mut completed);
                emit(&app, &tab_id, &event);
            }
        }
    }

    let stderr_text = match stderr_task {
        Some(task) => task.await.unwrap_or_default(),
        None => String::new(),
    };
    let status = child.wait().await;

    for event in provider.parse_final(&full_output, emitted_message) {
        track(&event, &mut emitted_message, &mut completed);
        emit(&app, &tab_id, &event);
    }

    if !completed {
        let ok = status.map(|s| s.success()).unwrap_or(false);
        let result = if ok { None } else { Some(failure_summary(&stderr_text)) };
        emit(
            &app,
            &tab_id,
            &AgentEvent::TurnCompleted {
                result,
                provider_session_id: None,
                is_error: !ok,
                stop_reason: None,
            },
        );
    }
}

fn track(event: &AgentEvent, emitted_message: &mut bool, completed: &mut bool) {
    match event {
        AgentEvent::AssistantMessage { .. } => *emitted_message = true,
        AgentEvent::TurnCompleted { .. } => *completed = true,
        _ => {}
    }
}

fn failure_summary(stderr_text: &str) -> String {
    let tail: String = stderr_text
        .lines()
        .rev()
        .take(5)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<Vec<_>>()
        .join("\n");
    if tail.trim().is_empty() {
        "The agent process exited with an error.".to_owned()
    } else {
        tail
    }
}

#[cfg(all(test, unix))]
pub(crate) async fn is_running(pid: u32) -> bool {
    let asked = Command::new("/bin/kill")
        .args(["-0", &pid.to_string()])
        .stderr(Stdio::null())
        .status()
        .await;
    asked.is_ok_and(|status| status.success())
}

/// Far less than an agent is given, so a pass means it was not needed.
#[cfg(all(test, unix))]
pub(crate) async fn ends_soon(pid: u32) -> bool {
    let end = async {
        while is_running(pid).await {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(3), end).await.is_ok()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn one_that_will_not_leave_is_ended_with_what_it_started() {
        let script = "sleep 60 & echo $!; while :; do sleep 1; done".to_owned();
        let mut command = os_command("sh", &["-c".to_owned(), script]);
        lead_a_group(&mut command);
        let mut child = command.stdout(Stdio::piped()).spawn().unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let started: u32 = lines.next_line().await.unwrap().unwrap().parse().unwrap();
        let pid = child.id().unwrap();

        end_within(child, Duration::from_millis(100)).await;

        assert!(ends_soon(pid).await);
        assert!(ends_soon(started).await);
    }

    #[tokio::test]
    async fn one_still_being_seen_off_does_not_outlive_mota() {
        let script = "while :; do sleep 1; done".to_owned();
        let mut command = os_command("sh", &["-c".to_owned(), script]);
        lead_a_group(&mut command);
        let child = command.spawn().unwrap();
        let pid = child.id().unwrap();

        see_off(child);
        end_those_leaving().await;

        assert!(ends_soon(pid).await);
    }
}
