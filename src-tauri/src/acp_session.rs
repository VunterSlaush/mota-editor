//! ACP session manager — persistent Agent Client Protocol sessions, one
//! per tab. Owns the agent subprocess and the wire; all protocol logic
//! (message shapes, classification, translation) lives in
//! `agent_core::acp`, which keeps this file mechanical: spawn, route,
//! respond.

use std::collections::{HashMap, VecDeque};
use std::io::Write as _;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
// Locks recover from poisoning: the guarded state (session maps,
// pending-call tables) stays coherent even if a holder panicked, and
// permanently wedging every future turn is the worse failure.
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use agent_core::acp;
use agent_core::plan_limits::parse_plan_limits;
use agent_core::{AgentEvent, TurnRequest};
use serde_json::Value;
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin};
use tokio::sync::{oneshot, Notify};

use crate::fs_confine::confine_to_project;
use crate::runner;

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(120); // first npx run downloads the adapter
const SET_MODE_TIMEOUT: Duration = Duration::from_secs(10);
const QUOTA_TIMEOUT: Duration = Duration::from_secs(30);

/// Why an ACP turn could not start.
pub enum AcpStartError {
    /// The agent isn't installed/launchable — fall back to headless mode.
    Unavailable(String),
    /// The agent started but the request failed — surface, don't fall back.
    Failed(String),
}

impl AcpStartError {
    fn into_message(self) -> String {
        match self {
            Self::Unavailable(message) | Self::Failed(message) => message,
        }
    }
}

/// A session id worth trying to restore after its process died.
struct RecoveredSession {
    provider_id: String,
    session_id: String,
}

#[derive(Default)]
pub struct AcpSessions {
    map: Mutex<HashMap<String, Arc<AcpSession>>>,
    /// Last known agent-side session per tab, for crash recovery: when
    /// the process dies unexpectedly, the next turn tries `session/load`
    /// on a fresh agent instead of silently starting a blank context.
    /// Cleared by `end_session` — the user asked for a reset there.
    recovery: Mutex<HashMap<String, RecoveredSession>>,
    /// Per-tab boot serialization. Two callers arriving while no session
    /// exists (warm-up racing the first prompt, or the History panel
    /// opening mid-boot) must share ONE boot: each adapter process is a
    /// ~100-300MB Node runtime, and a parallel spare helps nobody.
    /// Entries live as long as the tab; a handful of small Arcs.
    booting: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// How many times each tab has been reset ("New chat"). A boot reads
    /// this when it starts and again before it registers what it built:
    /// a reset cannot wait for a boot it interrupted (the handshake can
    /// take a minute), so instead the boot notices it was overtaken and
    /// throws its session away. Without this, a reset landing mid-boot is
    /// silently undone — the finished boot re-registers the conversation
    /// the user just cleared.
    resets: Mutex<HashMap<String, u64>>,
}

/// The sessions an agent delegated work to, by id, with the name each goes
/// by. The agent announces a child before sending anything else for it,
/// which is what makes "is this a child?" answerable by looking here.
#[derive(Default)]
struct Children(HashMap<String, String>);

impl Children {
    /// Sort one batch of updates by whose they are. A child's arrive on
    /// the same wire as the tab's own, and only the gist of them is for
    /// this tab.
    fn attribute(&mut self, session_id: Option<&str>, events: Vec<AgentEvent>) -> Vec<AgentEvent> {
        let events = match session_id {
            Some(id) if self.0.contains_key(id) => acp::child_events(id, events),
            _ => events,
        };
        for event in &events {
            if let AgentEvent::SubagentUpdated { session_id, title, .. } = event {
                let name = self.0.entry(session_id.clone()).or_default();
                if let Some(title) = title {
                    name.clone_from(title);
                }
            }
        }
        events
    }

    /// Say who is asking when it is not the tab's own agent.
    fn attributed_title(&self, session_id: Option<&str>, title: String) -> String {
        match session_id.and_then(|id| self.0.get(id)) {
            Some(name) if name.is_empty() => format!("Subagent: {title}"),
            Some(name) => format!("{name}: {title}"),
            None => title,
        }
    }

    /// Forget every child, with the news that nobody knows any more what
    /// each was doing: they lived in the agent process that just ended.
    fn lose_all(&mut self) -> Vec<AgentEvent> {
        self.0
            .drain()
            .map(|(session_id, _)| AgentEvent::SubagentUpdated {
                session_id,
                title: None,
                description: None,
                state: Some("unknown".to_owned()),
                problem: None,
                can_cancel: Some(false),
            })
            .collect()
    }
}

pub struct AcpSession {
    provider_id: String,
    /// The project folder — the confinement root for the agent's
    /// client-fs requests.
    project_path: String,
    /// The tab's subtask scope: narrows client-fs writes and terminals
    /// below the confinement root. None = full authority (change = respawn).
    subtask: Option<agent_core::SubtaskScope>,
    /// Model the agent was spawned with (env-based; change = respawn).
    model: Option<String>,
    /// Effort the agent was spawned with (env-based; change = respawn).
    effort: Option<String>,
    /// Servers passed at session creation (fixed then; change = respawn).
    mcp_servers: Vec<acp::McpServer>,
    /// The agent-side session this tab currently talks to. Set after
    /// `session/new`, replaced when a saved session is loaded (resume).
    session_id: Mutex<String>,
    child: Mutex<Option<Child>>,
    /// None once the session is shut down. An agent takes its input ending
    /// as its leave, and stays for as long as it is held open.
    stdin: tokio::sync::Mutex<Option<ChildStdin>>,
    /// Wakes the reader when the session is shut down, so that what the tab
    /// is told about it comes before the next agent has its say.
    let_go: Notify,
    next_id: AtomicI64,
    pending: Mutex<HashMap<i64, oneshot::Sender<Result<Value, String>>>>,
    pending_permissions: Mutex<Vec<i64>>,
    /// In-flight `elicitation/create` ids — questions awaiting an answer.
    /// Separate from permissions: the two are cancelled with different
    /// response shapes.
    pending_questions: Mutex<Vec<i64>>,
    /// Links the agent asked the user to open. Kept out of the way of
    /// `cancel_turn`: signing in to a tool server belongs to the session,
    /// and stopping one turn must not call it off.
    pending_links: Mutex<Vec<i64>>,
    children: Mutex<Children>,
    /// Request id of the in-flight `session/prompt`, for the cancel
    /// watchdog: a cancelled turn whose response never arrives must not
    /// leave the tab stuck busy forever.
    current_turn: Mutex<Option<i64>>,
    bypass: AtomicBool,
    /// Auto permissions: the agent's own native auto mode judges what is
    /// safe where it has one; otherwise EDIT requests are approved
    /// unasked and everything else still reaches the user.
    auto: AtomicBool,
    /// True when the agent acknowledged native `auto` mode this turn —
    /// a permission request arriving then means "this one is risky", so
    /// the app must not second-guess it with its own approvals.
    native_auto: AtomicBool,
    /// True while the current turn runs in plan mode — Auto's own EDIT
    /// approvals stay off then. Bypass still holds: approving the plan
    /// is the user's call, approving the reads behind it is not.
    plan_mode: AtomicBool,
    turn_active: AtomicBool,
    /// Set once this session holds something worth restoring: a prompt
    /// was sent, or a saved conversation was loaded into it. A session
    /// that was only created has no agent-side state at all — nothing to
    /// recover, and nothing the agent would recognise if asked.
    has_conversation: AtomicBool,
    /// Set once the agent process is gone (crashed, killed, shut down).
    /// A dead session must never be handed out again — writes to it can
    /// only fail or hang.
    dead: AtomicBool,
    /// True while a crash-recovery `session/load` replays: its
    /// `session/update` stream restores the AGENT's memory, not the
    /// chat (which never lost the conversation), so updates are muted.
    replaying: AtomicBool,
    /// Set on a throwaway session whose ANSWER is the point: the
    /// assistant's words are collected here for the caller instead of
    /// emitted to a tab. No tab is listening for a session that exists
    /// only to answer one question (see `ask_once`).
    capture: Mutex<Option<String>>,
    /// What the agent advertised at `initialize` — gates optional calls
    /// (`session/list`, `session/load`) instead of assuming support.
    caps: Mutex<acp::AgentCaps>,
    /// Mode ids `session/set_mode` may name, per `session/new`. Empty
    /// means the agent reported none — requests are then sent untested.
    available_modes: Mutex<Vec<String>>,
    /// The agent's most recent stderr lines. Diagnostics live here: a
    /// handshake timeout with the real complaint attached beats "did not
    /// respond in time" every time.
    stderr_tail: Mutex<VecDeque<String>>,
    /// Client-owned terminals serving the agent's `terminal/*` requests.
    terminals: crate::terminal::TerminalManager,
}

/// Cap on the retained stderr ring — enough to carry a stack trace,
/// small enough to never matter.
const STDERR_TAIL_LINES: usize = 200;

impl AcpSessions {
    fn get(&self, tab_id: &str) -> Option<Arc<AcpSession>> {
        self.map.lock().unwrap_or_else(PoisonError::into_inner).get(tab_id).cloned()
    }

    pub fn end_session(&self, tab_id: &str) {
        // Bumped FIRST: a boot running right now must see the reset even
        // if it finishes before this call returns.
        {
            let mut resets = self.resets.lock().unwrap_or_else(PoisonError::into_inner);
            let count = resets.entry(tab_id.to_owned()).or_insert(0);
            *count = count.wrapping_add(1);
        }
        if let Some(session) = self.map.lock().unwrap_or_else(PoisonError::into_inner).remove(tab_id) {
            session.shutdown();
        }
        // An intentional reset must not resurrect the old context later.
        self.recovery.lock().unwrap_or_else(PoisonError::into_inner).remove(tab_id);
    }

    /// The tab's reset count — taken when a boot begins and compared
    /// before it registers anything. A change means "New chat" happened
    /// in between and the session under construction is already stale.
    fn reset_mark(&self, tab_id: &str) -> u64 {
        self.resets
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(tab_id)
            .copied()
            .unwrap_or(0)
    }

    /// Kill the tab's agent process but KEEP its conversation restorable.
    /// A reconfigure (model/effort/servers switch forces a respawn) is
    /// not a reset: the respawned agent should resume the conversation,
    /// not greet the user with amnesia.
    fn retire_session(&self, tab_id: &str) {
        if let Some(session) =
            self.map.lock().unwrap_or_else(PoisonError::into_inner).remove(tab_id)
        {
            session.shutdown();
        }
    }

    /// App exit: kill every agent subprocess deliberately rather than
    /// hoping `kill_on_drop` still runs.
    pub fn shutdown_all(&self) {
        for (_, session) in self.map.lock().unwrap_or_else(PoisonError::into_inner).drain() {
            session.shutdown();
        }
    }

    /// Remember the tab's live agent session for crash recovery. Only
    /// sessions that carry a conversation are worth recording: an agent
    /// writes nothing to disk until it is prompted, so asking it to
    /// restore a session that was only ever created fails with "resource
    /// not found" — an alarming message about an empty context nobody
    /// wanted back.
    fn record_recovery(&self, tab_id: &str, provider_id: &str, session_id: &str) {
        self.recovery.lock().unwrap_or_else(PoisonError::into_inner).insert(
            tab_id.to_owned(),
            RecoveredSession {
                provider_id: provider_id.to_owned(),
                session_id: session_id.to_owned(),
            },
        );
    }

    /// Take that back, unless the tab has moved on to another since.
    fn forget_recovery(&self, tab_id: &str, session_id: &str) {
        let mut recovery = self.recovery.lock().unwrap_or_else(PoisonError::into_inner);
        if recovery.get(tab_id).is_some_and(|r| r.session_id == session_id) {
            recovery.remove(tab_id);
        }
    }

    /// The session id to try restoring for this tab+provider, if any.
    fn recoverable_session(&self, tab_id: &str, provider_id: &str) -> Option<String> {
        let recovery = self.recovery.lock().unwrap_or_else(PoisonError::into_inner);
        recovery
            .get(tab_id)
            .filter(|r| r.provider_id == provider_id)
            .map(|r| r.session_id.clone())
    }

    /// The tab's boot lock. Holding it while creating a session is what
    /// coalesces concurrent boots; awaiting it is how a reader waits for
    /// an in-flight boot instead of concluding "no session".
    fn boot_lock(&self, tab_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        Arc::clone(
            self.booting
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .entry(tab_id.to_owned())
                .or_default(),
        )
    }

    /// Evict a session only if the map still holds THIS one — a respawn
    /// may already have replaced it under the same tab id.
    fn evict(&self, tab_id: &str, session: &Arc<AcpSession>) {
        let mut map = self.map.lock().unwrap_or_else(PoisonError::into_inner);
        if map.get(tab_id).is_some_and(|s| Arc::ptr_eq(s, session)) {
            map.remove(tab_id);
        }
    }
}

impl AcpSession {
    fn new(provider_id: &str, spec: &SessionSpec, child: Child, stdin: ChildStdin) -> Self {
        Self {
            provider_id: provider_id.to_owned(),
            project_path: spec.project_path.clone(),
            subtask: spec.subtask.clone(),
            model: spec.model.clone(),
            effort: spec.effort.clone(),
            mcp_servers: spec.mcp_servers.clone(),
            session_id: Mutex::new(String::new()),
            child: Mutex::new(Some(child)),
            stdin: tokio::sync::Mutex::new(Some(stdin)),
            let_go: Notify::new(),
            next_id: AtomicI64::new(0),
            pending: Mutex::new(HashMap::new()),
            pending_permissions: Mutex::new(Vec::new()),
            pending_questions: Mutex::new(Vec::new()),
            pending_links: Mutex::new(Vec::new()),
            children: Mutex::new(Children::default()),
            current_turn: Mutex::new(None),
            bypass: AtomicBool::new(false),
            auto: AtomicBool::new(false),
            native_auto: AtomicBool::new(false),
            plan_mode: AtomicBool::new(false),
            turn_active: AtomicBool::new(false),
            has_conversation: AtomicBool::new(false),
            dead: AtomicBool::new(false),
            replaying: AtomicBool::new(false),
            capture: Mutex::new(None),
            caps: Mutex::new(acp::AgentCaps::default()),
            available_modes: Mutex::new(Vec::new()),
            stderr_tail: Mutex::new(VecDeque::new()),
            terminals: crate::terminal::TerminalManager::default(),
        }
    }

    fn request_id(&self) -> i64 {
        self.next_id.fetch_add(1, Ordering::SeqCst)
    }

    /// Whether this session's scope leaves bypass on the table. Every
    /// turn's permission is capped by the scope at turn start; the plan
    /// card's bypass option arrives after that, so it has to ask the
    /// same question again or it would be a way around the cap.
    fn scope_permits_bypass(&self) -> bool {
        agent_core::scope::effective_permission(
            agent_core::Permission::Bypass,
            self.subtask.as_ref(),
        ) == agent_core::Permission::Bypass
    }

    fn caps(&self) -> acp::AgentCaps {
        self.caps.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    /// The agent's recent stderr as one block, or empty when silent.
    fn stderr_tail_text(&self) -> String {
        let tail = self.stderr_tail.lock().unwrap_or_else(PoisonError::into_inner);
        tail.iter().cloned().collect::<Vec<_>>().join("\n")
    }

    /// Append the agent's stderr to an error message, when there is any
    /// — the difference between "timed out" and knowing why.
    fn with_stderr(&self, message: String) -> String {
        let tail = self.stderr_tail_text();
        if tail.is_empty() {
            message
        } else {
            format!("{message}\n--- agent stderr ---\n{tail}")
        }
    }

    /// The tool servers this agent can be given, and why any were left
    /// out. Worked out each time rather than stored: a filled-in header is
    /// a secret, and this struct outlives the one message that needs it.
    fn deliverable_servers(&self) -> (Vec<acp::McpServer>, Vec<String>) {
        acp::deliverable_servers(&self.mcp_servers, &self.caps(), |name| {
            std::env::var(name).ok()
        })
    }

    fn children(&self) -> std::sync::MutexGuard<'_, Children> {
        self.children.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn sid(&self) -> String {
        self.session_id.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }

    fn set_sid(&self, session_id: String) {
        *self.session_id.lock().unwrap_or_else(PoisonError::into_inner) = session_id;
    }

    /// Start collecting the assistant's words instead of emitting them.
    fn start_capture(&self) {
        *self.capture.lock().unwrap_or_else(PoisonError::into_inner) = Some(String::new());
    }

    /// Everything the assistant said since `start_capture`.
    fn captured(&self) -> String {
        self.capture
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
            .unwrap_or_default()
    }

    /// Fold one event into the capture buffer. Returns false when this
    /// session is not capturing, and the event belongs to a tab instead.
    fn capture_event(&self, event: &AgentEvent) -> bool {
        let mut buffer = self.capture.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(text) = buffer.as_mut() else { return false };
        match event {
            AgentEvent::AssistantMessage { text: said }
            | AgentEvent::AssistantDelta { text: said } => text.push_str(said),
            // Thoughts, tool calls and plans are how the agent got to the
            // answer, not the answer.
            _ => {}
        }
        true
    }

    async fn write_message(&self, message: &Value) -> Result<(), String> {
        let mut line = message.to_string();
        line.push('\n');
        let mut stdin = self.stdin.lock().await;
        let stdin = stdin.as_mut().ok_or("Session closed.")?;
        stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|e| format!("Could not write to the agent: {e}"))
    }

    /// Send a request and await its response (no timeout — callers wrap).
    async fn call(&self, message: Value, id: i64) -> Result<Value, String> {
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap_or_else(PoisonError::into_inner).insert(id, tx);
        self.write_message(&message).await?;
        rx.await
            .unwrap_or_else(|_| Err("The agent ended before responding.".to_owned()))
    }

    async fn call_with_timeout(
        &self,
        message: Value,
        id: i64,
        timeout: Duration,
    ) -> Result<Value, String> {
        tokio::time::timeout(timeout, self.call(message, id))
            .await
            .unwrap_or_else(|_| {
                self.pending.lock().unwrap_or_else(PoisonError::into_inner).remove(&id);
                Err("The agent did not respond in time.".to_owned())
            })
    }

    /// Close the running turn. True for the first to do so, who is the one
    /// to tell the tab: told twice, it takes the second for the end of the
    /// turn it has started since.
    fn end_turn(&self) -> bool {
        self.turn_active.swap(false, Ordering::SeqCst)
    }

    fn shutdown(&self) {
        self.dead.store(true, Ordering::SeqCst);
        for (_, tx) in self.pending.lock().unwrap_or_else(PoisonError::into_inner).drain() {
            let _ = tx.send(Err("Session closed.".to_owned()));
        }
        // Commands the agent started must not outlive it.
        self.terminals.kill_all();
        // Held by a write only if the agent has stopped reading, and then
        // it would not notice this either.
        if let Ok(mut stdin) = self.stdin.try_lock() {
            stdin.take();
        }
        if let Some(child) = self.child.lock().unwrap_or_else(PoisonError::into_inner).take() {
            runner::see_off(child);
        }
        self.let_go.notify_one();
    }
}

/// Run one turn over ACP, creating or reusing the tab's session.
///
/// `cancelled` is the stop button's reach into the startup window: the
/// session handshake below can take seconds, and a stop clicked during
/// it must prevent the prompt from ever being sent — not just cancel a
/// turn the agent already has.
pub async fn start_turn(
    app: AppHandle,
    sessions: &AcpSessions,
    tab_id: &str,
    provider_id: &str,
    request: TurnRequest,
    mcp_servers: Vec<acp::McpServer>,
    cancelled: Arc<AtomicBool>,
) -> Result<(), AcpStartError> {
    let spec = SessionSpec {
        project_path: request.project_path.clone(),
        model: request.model.clone(),
        effort: request.effort.clone(),
        mcp_servers,
        subtask: request.subtask.clone(),
    };
    let session = ensure_session(&app, sessions, tab_id, provider_id, &spec).await?;

    if cancelled.load(Ordering::SeqCst) {
        // The now-warm session stays registered for the next turn.
        clear_running_turn(&app, tab_id);
        return Ok(());
    }

    if session.turn_active.swap(true, Ordering::SeqCst) {
        return Err(AcpStartError::Failed(
            "A turn is already running in this tab.".to_owned(),
        ));
    }
    // The scope caps the permission BEFORE it reaches the approval
    // flags: Mota's own auto-approval must never approve what the scope
    // forbids (a read-only tab asks about everything).
    let permission =
        agent_core::scope::effective_permission(request.permission, request.subtask.as_ref());
    session.bypass.store(
        permission == agent_core::Permission::Bypass,
        Ordering::SeqCst,
    );
    session.auto.store(
        permission == agent_core::Permission::Auto,
        Ordering::SeqCst,
    );
    session
        .plan_mode
        .store(request.mode == agent_core::Mode::Plan, Ordering::SeqCst);

    let applied =
        apply_mode(&session, provider_id, request.mode, permission, request.subtask.as_ref())
            .await;
    session
        .native_auto
        .store(applied == Some("auto"), Ordering::SeqCst);

    if let Some(mode_id) = acp::native_collaboration_mode_id(provider_id, request.mode) {
        let id = session.request_id();
        let message = acp::set_config_option_request(
            id,
            &session.sid(),
            "collaboration_mode",
            mode_id,
        );
        // Older adapters do not expose session config options. The prompt
        // preamble remains as the safe fallback when this best-effort call
        // is rejected.
        let _ = session.call_with_timeout(message, id, SET_MODE_TIMEOUT).await;
    }

    // Last look before the point of no return: once the prompt is
    // written, stopping is the agent's cooperation (`session/cancel`);
    // before it, stopping is simply not sending it.
    if cancelled.load(Ordering::SeqCst) {
        session.turn_active.store(false, Ordering::SeqCst);
        clear_running_turn(&app, tab_id);
        return Ok(());
    }

    let id = session.request_id();
    let prompt = acp::prompt_request_for_provider(id, &session.sid(), provider_id, &request);
    *session.current_turn.lock().unwrap_or_else(PoisonError::into_inner) = Some(id);
    // From here the session has a conversation in it — record it for
    // recovery BEFORE sending, so an agent that dies on this very prompt
    // is still restorable.
    session.has_conversation.store(true, Ordering::SeqCst);
    sessions.record_recovery(tab_id, provider_id, &session.sid());

    let app_for_task = app.clone();
    let tab = tab_id.to_owned();
    let provider = provider_id.to_owned();
    let session_for_task = Arc::clone(&session);
    tauri::async_runtime::spawn(async move {
        let result = session_for_task.call(prompt, id).await;
        if !session_for_task.end_turn() {
            return; // the agent died, and the reader has told the tab so
        }
        let mut current = session_for_task.current_turn.lock().unwrap_or_else(PoisonError::into_inner);
        if *current == Some(id) {
            *current = None;
        }
        drop(current);
        clear_running_turn(&app_for_task, &tab);
        // A stop clicked mid-turn resolves this call one way or another
        // (agent acknowledges, or the watchdog fails it) — either way the
        // completion is a cancellation, not an error or a success.
        let was_cancelled = cancelled.load(Ordering::SeqCst);
        let completion = acp::completion_from_prompt_result(&provider, &result, was_cancelled);
        // A turn that reached the model is the only real proof the CLI is
        // signed in — the handshake never exercises credentials. This is
        // what lets the settings screen show green honestly.
        if result.is_ok() {
            crate::provider_probe::mark_verified(&provider);
        }
        runner::emit(&app_for_task, &tab, &completion);
    });

    Ok(())
}

/// Drop the tab's cancel handle once its turn can no longer be started
/// or is over. No-op when `cancel_turn` already claimed it.
fn clear_running_turn(app: &AppHandle, tab_id: &str) {
    let turns = app.state::<crate::commands::RunningTurns>();
    crate::commands::remove_running_turn(&turns, tab_id);
}

/// Ask the agent to switch to the turn's native session mode, if any,
/// and return the mode id it acknowledged. Best-effort: an agent that
/// rejects the mode still runs the turn (the prompt preamble covers
/// non-native modes), it just returns None here.
async fn apply_mode(
    session: &Arc<AcpSession>,
    provider_id: &str,
    mode: agent_core::Mode,
    permission: agent_core::Permission,
    subtask: Option<&agent_core::SubtaskScope>,
) -> Option<&'static str> {
    // The scope's mode wins where a vendor has one (codex's read-only
    // sandbox): that is the mechanical layer, the mode is just comfort.
    let mode_id = agent_core::scope::native_scope_mode_id(provider_id, subtask)
        .or_else(|| acp::native_mode_id(provider_id, mode, permission))?;
    // Only name modes the agent actually offered; an adapter that renamed
    // its ids gets no bogus request (empty list = agent reported none,
    // send untested as before).
    {
        let available = session.available_modes.lock().unwrap_or_else(PoisonError::into_inner);
        if !available.is_empty() && !available.iter().any(|m| m == mode_id) {
            return None;
        }
    }
    let id = session.request_id();
    let message = acp::set_mode_request(id, &session.sid(), mode_id);
    session
        .call_with_timeout(message, id, SET_MODE_TIMEOUT)
        .await
        .ok()
        .map(|_| mode_id)
}

/// How long a cancelled turn may take to acknowledge before the
/// watchdog force-resolves it (so the tab can never stay stuck busy).
const CANCEL_GRACE: Duration = Duration::from_secs(8);

/// Cancel the in-flight turn: answer pending permission requests with
/// `cancelled`, send `session/cancel`, then guarantee the turn resolves
/// even if the agent never responds.
pub async fn cancel_turn(sessions: &AcpSessions, tab_id: &str) {
    let Some(session) = sessions.get(tab_id) else { return };
    stop_within(&session, CANCEL_GRACE).await;
}

async fn stop_within(session: &Arc<AcpSession>, grace: Duration) {
    // An agent that has stopped reading takes no message, and would keep
    // the one who pressed Stop waiting for as long as it lives.
    if tokio::time::timeout(grace, call_off(session)).await.is_err() {
        session.shutdown();
        return;
    }

    // Watchdog: an agent that has not even acknowledged the stop by now is
    // stuck, and would not hear the next prompt either. Shutting it down
    // ends the turn, and the next prompt takes the conversation back up in
    // a fresh one.
    let cancelled_turn = *session.current_turn.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(turn_id) = cancelled_turn {
        let session = Arc::clone(session);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(grace).await;
            if *session.current_turn.lock().unwrap_or_else(PoisonError::into_inner) != Some(turn_id) {
                return; // resolved normally in the meantime
            }
            session.shutdown();
        });
    }
}

/// Tell the agent to stop, and that nothing it waits for will be answered.
async fn call_off(session: &AcpSession) {
    let pending: Vec<i64> = session.pending_permissions.lock().unwrap_or_else(PoisonError::into_inner).drain(..).collect();
    for id in pending {
        let _ = session.write_message(&acp::permission_cancelled_response(id)).await;
    }
    // Unanswered questions must be released too, or the agent's tool call
    // waits forever on a card the user can no longer answer.
    let questions: Vec<i64> = session.pending_questions.lock().unwrap_or_else(PoisonError::into_inner).drain(..).collect();
    for id in questions {
        let _ = session.write_message(&acp::elicitation_cancelled_response(id)).await;
    }
    let _ = session
        .write_message(&acp::cancel_notification(&session.sid()))
        .await;
}

/// Deliver the user's answer to a pending permission request.
pub async fn respond_permission(
    sessions: &AcpSessions,
    tab_id: &str,
    request_id: &str,
    option_id: &str,
) -> Result<(), String> {
    let session = sessions
        .get(tab_id)
        .ok_or_else(|| "No active agent session for this tab.".to_owned())?;
    let id: i64 = request_id
        .parse()
        .map_err(|_| format!("Invalid permission request id: {request_id}"))?;
    session.pending_permissions.lock().unwrap_or_else(PoisonError::into_inner).retain(|p| *p != id);
    // Mota's own bypass button on a plan card. The agent hears its own
    // plainest accept; what changes is on this side — the session starts
    // answering the requests it would have shown the user, and stops
    // treating the turn as a planning one, because the plan the user just
    // approved is what the agent is about to carry out.
    // A scope that forbids bypass is never offered the button, so an id
    // arriving anyway is answered as the plain accept it wraps — the plan
    // still starts, the cap still holds.
    let option_id = match acp::plan_bypass_target(option_id) {
        Some(agent_option_id) => {
            if session.scope_permits_bypass() {
                session.bypass.store(true, Ordering::SeqCst);
                session.auto.store(false, Ordering::SeqCst);
                session.plan_mode.store(false, Ordering::SeqCst);
            }
            agent_option_id
        }
        None => option_id,
    };
    session
        .write_message(&acp::permission_selected_response(id, option_id))
        .await
}

/// Deliver the user's answers to a pending question. An empty map means
/// "skip": the agent is told the user declined rather than the turn being
/// aborted, which is what the built-in tool's Skip does.
pub async fn respond_question(
    sessions: &AcpSessions,
    tab_id: &str,
    request_id: &str,
    answers: HashMap<String, String>,
) -> Result<(), String> {
    let session = sessions
        .get(tab_id)
        .ok_or_else(|| "No active agent session for this tab.".to_owned())?;
    let id: i64 = request_id
        .parse()
        .map_err(|_| format!("Invalid question request id: {request_id}"))?;
    session
        .pending_questions
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .retain(|p| *p != id);

    if answers.is_empty() {
        return session
            .write_message(&acp::elicitation_declined_response(id))
            .await;
    }
    // Sorted so the payload is deterministic (question_0 before _1).
    let mut pairs: Vec<(String, String)> = answers.into_iter().collect();
    pairs.sort_by(|a, b| a.0.cmp(&b.0));
    session
        .write_message(&acp::elicitation_accept_response(id, &pairs))
        .await
}

/// The user's answer to a link the agent asked them to open. "accept"
/// means they agreed to open it, not that anything got done there.
pub async fn respond_link(
    sessions: &AcpSessions,
    tab_id: &str,
    request_id: &str,
    action: LinkAction,
) -> Result<(), String> {
    let session = sessions
        .get(tab_id)
        .ok_or_else(|| "No active agent session for this tab.".to_owned())?;
    let id: i64 = request_id
        .parse()
        .map_err(|_| format!("Invalid link request id: {request_id}"))?;
    session
        .pending_links
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .retain(|pending| *pending != id);
    let response = match action {
        LinkAction::Accept => acp::link_accepted_response(id),
        LinkAction::Decline => acp::elicitation_declined_response(id),
    };
    session.write_message(&response).await
}

#[derive(Debug, Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LinkAction {
    Accept,
    Decline,
}

/// Stop one child session. The tab's own turn carries on and hears from
/// the agent what became of the work it handed out.
pub async fn cancel_subagent(
    sessions: &AcpSessions,
    tab_id: &str,
    child_id: &str,
) -> Result<(), String> {
    let session = sessions
        .get(tab_id)
        .ok_or_else(|| "No active agent session for this tab.".to_owned())?;
    if !session.children().0.contains_key(child_id) {
        return Err("That subagent is no longer running.".to_owned());
    }
    session.write_message(&acp::cancel_notification(child_id)).await
}

/// Drop the tab's conversation from a cursor on. The session stays the
/// same one; the files are not involved.
pub async fn rewind(
    app: AppHandle,
    sessions: &AcpSessions,
    tab_id: &str,
    provider_id: &str,
    spec: &SessionSpec,
    cursor_id: &str,
) -> Result<(), String> {
    let session = ensure_session(&app, sessions, tab_id, provider_id, spec)
        .await
        .map_err(AcpStartError::into_message)?;
    // Rewinding cancels whatever is running, and nothing here would tell
    // the waiting turn why it ended.
    if !ends_within(&session.turn_active, CANCEL_GRACE + Duration::from_secs(1)).await {
        return Err("Stop the running turn first.".to_owned());
    }
    let id = session.request_id();
    session
        .call_with_timeout(
            acp::session_rewind_request(id, &session.sid(), cursor_id),
            id,
            REWIND_TIMEOUT,
        )
        .await
        .map(|_| ())
}

/// Whether the turn is over, or gets there in time. One that was just
/// stopped takes a moment to wind down, and the app calls the tab idle
/// from the click.
async fn ends_within(turn_active: &AtomicBool, limit: Duration) -> bool {
    let over = async {
        while turn_active.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    tokio::time::timeout(limit, over).await.is_ok()
}

/// Start (or reuse) a tab's session without running a turn — called on
/// app start and whenever provider/model changes, so the handshake cost
/// is paid in the background instead of on the user's first message.
pub async fn warm(
    app: AppHandle,
    sessions: &AcpSessions,
    tab_id: &str,
    provider_id: &str,
    spec: &SessionSpec,
) {
    let Ok(session) = ensure_session(&app, sessions, tab_id, provider_id, spec).await else {
        return;
    };
    // Say which session this tab is in, even when the answer is the one
    // it was already in. A REUSED session announces nothing on its own,
    // so a frontend that reloaded (every hot reload in development, and
    // any reconnect) would go on writing history against the session it
    // remembered from before — a conversation the tab may have left.
    let session_id = session.sid();
    if !session_id.is_empty() {
        runner::emit(&app, tab_id, &AgentEvent::SessionStarted { provider_session_id: session_id });
    }
}

/// Everything that decides WHICH agent process a tab talks to. Grouped
/// because it travels together through every entry point, and because
/// any difference here means the session must be respawned.
#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSpec {
    pub project_path: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    /// Servers Mota hands the agent at session creation.
    #[serde(default)]
    pub mcp_servers: Vec<acp::McpServer>,
    /// The tab's subtask scope. Spawn-time: codex's read-only sandbox is
    /// a session mode, so widening or narrowing means a fresh agent.
    #[serde(default)]
    pub subtask: Option<agent_core::SubtaskScope>,
}

async fn ensure_session(
    app: &AppHandle,
    sessions: &AcpSessions,
    tab_id: &str,
    provider_id: &str,
    spec: &SessionSpec,
) -> Result<Arc<AcpSession>, AcpStartError> {
    let SessionSpec { project_path, model, effort, mcp_servers, subtask } = spec;
    let (model, effort) = (model.clone(), effort.clone());

    // One boot per tab at a time: a second caller (the first prompt or
    // the History panel racing the warm-up) waits here and then finds
    // the finished session in the map, instead of spawning a duplicate
    // adapter process in parallel.
    let boot_lock = sessions.boot_lock(tab_id);
    let _booting = boot_lock.lock().await;
    // Taken under the boot lock, so a caller that arrives AFTER a reset
    // reads the new value and a boot interrupted BY one reads the old.
    let mark = sessions.reset_mark(tab_id);

    // Set only when a LIVE conversation is retired to apply a settings
    // change — the one respawn the user caused and pays for.
    let mut reconfigured: Option<&'static str> = None;

    if let Some(existing) = sessions.get(tab_id) {
        let matches = existing.provider_id == provider_id
            && existing.model == model
            && existing.effort == effort
            && existing.mcp_servers == *mcp_servers
            && existing.subtask == *subtask;
        // A dead session (agent crashed or was killed) must be respawned
        // even when the spec matches — reusing it can only fail or hang.
        if matches && !existing.dead.load(Ordering::SeqCst) {
            return Ok(existing);
        }
        // Provider, model, effort or tools switched: start over. Servers
        // are fixed when the session is created, so a changed list is
        // only real once the agent has been handed it. But start over
        // does NOT mean start from zero — remember the live conversation
        // so the recovery path below resumes it into the fresh agent.
        // (A dead session keeps the recovery entry its last prompt
        // recorded; a changed provider is filtered out by
        // `recoverable_session`, which matches on provider id. A session
        // never prompted in has nothing to remember, and asking for it
        // back is the "resource not found" the user should never see.)
        if !existing.dead.load(Ordering::SeqCst)
            && existing.has_conversation.load(Ordering::SeqCst)
        {
            let sid = existing.sid();
            if !sid.is_empty() {
                sessions.record_recovery(tab_id, &existing.provider_id, &sid);
                // A LIVE conversation deliberately retired — not a crash.
                // The user is about to pay for the re-send, so the
                // recovery path below says so. A crash already reports
                // itself and is nobody's decision to second-guess.
                reconfigured = Some(respawn_reason(
                    &SessionShape::of(&existing),
                    &SessionShape::wanted(provider_id, spec),
                ));
            }
        }
        sessions.retire_session(tab_id);
    }

    let session = boot_agent(app, tab_id, provider_id, spec, true).await.inspect_err(|_| {
        emit_stage(app, tab_id, "ready"); // never leave the chip stuck
    })?;
    discard_if_reset(app, sessions, tab_id, &session, mark)?;
    // Told once per agent process, which is once per change the user made.
    let (servers, left_out) = session.deliverable_servers();
    for message in left_out {
        runner::emit(app, tab_id, &AgentEvent::Notice { message });
    }

    // Recovery: when the previous process died — or was retired by a
    // model/effort reconfigure — with a conversation in it, try to reload
    // that session into the fresh agent instead of silently starting a
    // blank context (the tab still shows the chat — the agent should
    // still remember it).
    if let Some(old_id) = sessions.recoverable_session(tab_id, provider_id) {
        let caps = session.caps();
        if caps.session_resume || caps.load_session {
            emit_stage(app, tab_id, "recovering");
            // `session/resume` restores the agent's memory without the
            // whole-conversation replay — which recovery mutes anyway
            // (the transcript never left the screen). Cheap path first,
            // full reload as the fallback.
            let restored = if try_resume(&session, &old_id, project_path).await {
                Ok(())
            } else if caps.load_session {
                let id = session.request_id();
                // The replayed conversation must not flood the chat — the
                // transcript is already on screen; only the agent's memory
                // is being restored.
                session.replaying.store(true, Ordering::SeqCst);
                let loaded = session
                    .call_with_timeout(
                        acp::session_load_request(id, &old_id, project_path, &servers),
                        id,
                        LOAD_TIMEOUT,
                    )
                    .await;
                session.replaying.store(false, Ordering::SeqCst);
                loaded.map(|_| ())
            } else {
                Err("the agent could not resume it".to_owned())
            };
            match restored {
                Ok(()) => {
                    discard_if_reset(app, sessions, tab_id, &session, mark)?;
                    session.has_conversation.store(true, Ordering::SeqCst);
                    adopt_session(app, tab_id, &session, old_id.clone());
                    if let Some(reason) = reconfigured {
                        runner::emit(
                            app,
                            tab_id,
                            &AgentEvent::Notice {
                                message: format!(
                                    "Agent restarted to apply {reason} — the conversation \
                                     was re-sent to it."
                                ),
                            },
                        );
                    }
                    sessions
                        .map
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .insert(tab_id.to_owned(), Arc::clone(&session));
                    emit_stage(app, tab_id, "ready");
                    ask_plan_limits(app, tab_id, &session);
                    return Ok(session);
                }
                Err(e) => {
                    // Fall through to a fresh session — but say so, or the
                    // agent's sudden amnesia looks like a model failure.
                    runner::emit(
                        app,
                        tab_id,
                        &AgentEvent::ErrorOccurred {
                            message: format!(
                                "The previous conversation could not be restored ({e}); \
                                 the agent starts fresh."
                            ),
                            context: Some("session-not-restored".to_owned()),
                            stderr_tail: None,
                        },
                    );
                }
            }
        }
    }

    emit_stage(app, tab_id, "creating");
    let new_id = session.request_id();
    let new_result = session
        .call_with_timeout(
            acp::session_new_request(new_id, project_path, &servers),
            new_id,
            HANDSHAKE_TIMEOUT,
        )
        .await
        .map_err(|e| {
            let detail = session.with_stderr(format!(
                "Could not start an agent session: {e}. If this is an authentication \
                 problem, sign in to the {provider_id} CLI in a terminal first."
            ));
            session.shutdown();
            emit_stage(app, tab_id, "ready");
            AcpStartError::Failed(detail)
        })?;

    let (session_id, modes) = acp::parse_session_new_result(&new_result);
    let Some(session_id) = session_id else {
        session.shutdown();
        emit_stage(app, tab_id, "ready");
        return Err(AcpStartError::Failed("The agent returned no session id.".to_owned()));
    };

    discard_if_reset(app, sessions, tab_id, &session, mark)?;
    // No recovery entry yet: a session the agent has never been prompted
    // in exists only in this process, and asking a fresh agent to restore
    // it fails. `start_turn` records it the moment there is something to
    // restore.
    adopt_session(app, tab_id, &session, session_id);
    // Kept for validating `session/set_mode` requests — NOT emitted as a
    // ModeChanged: the user's picker choice is applied right after this
    // (apply_mode), and stomping it with the agent's default would be
    // the exact desync this field exists to prevent. Only genuine
    // `current_mode_update` notifications move the picker.
    *session.available_modes.lock().unwrap_or_else(PoisonError::into_inner) =
        modes.available;
    sessions
        .map
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(tab_id.to_owned(), Arc::clone(&session));
    emit_stage(app, tab_id, "ready");
    ask_plan_limits(app, tab_id, &session);
    Ok(session)
}

/// Ask what is left of the user's plan, without holding anything up for it.
/// From then on the agent tells by itself, but only when a turn moved it.
fn ask_plan_limits(app: &AppHandle, tab_id: &str, session: &Arc<AcpSession>) {
    if !session.caps().quota {
        return;
    }
    let (app, tab_id, session) = (app.clone(), tab_id.to_owned(), Arc::clone(session));
    tauri::async_runtime::spawn(async move {
        let id = session.request_id();
        let asked = session.call_with_timeout(acp::quota_status_request(id), id, QUOTA_TIMEOUT);
        // Not worth a word: the first turn brings the same news.
        let Ok(snapshot) = asked.await else { return };
        let limits = parse_plan_limits(&snapshot);
        // This agent may not have found out what another one already knows.
        if !limits.is_empty() {
            runner::emit(&app, &tab_id, &AgentEvent::PlanLimitsUpdated { limits });
        }
    });
}

/// Throw away a session built for a conversation the user has since
/// reset. "New chat" cannot wait for an in-flight boot — the handshake
/// runs to two minutes — so it bumps the tab's reset count and this
/// checks it at every point a session would become the tab's. Registering
/// one anyway is what made a New chat land on the old conversation: the
/// screen was blank, the agent still remembered everything, and the id it
/// left behind was later offered for a recovery that could only fail.
fn discard_if_reset(
    app: &AppHandle,
    sessions: &AcpSessions,
    tab_id: &str,
    session: &Arc<AcpSession>,
    mark: u64,
) -> Result<(), AcpStartError> {
    if sessions.reset_mark(tab_id) == mark {
        return Ok(());
    }
    session.shutdown();
    emit_stage(app, tab_id, "ready");
    Err(AcpStartError::Failed(
        "The chat was reset while the agent was starting.".to_owned(),
    ))
}

/// Spawn the provider's ACP adapter and complete `initialize` — the
/// session-agnostic half of a session. `session/new` is deliberately
/// not part of this: it can boot the provider's full CLI (tens of
/// seconds on slow adapters), which the settings probe never needs.
///
/// `emit_stages` gates the startup progress events: real sessions want
/// them; the throwaway settings probe must not flash the UI with
/// stages for a process the user never asked to watch.
async fn boot_agent(
    app: &AppHandle,
    tab_id: &str,
    provider_id: &str,
    spec: &SessionSpec,
    emit_stages: bool,
) -> Result<Arc<AcpSession>, AcpStartError> {
    let neutral_folder = app
        .path()
        .app_config_dir()
        .map_err(|e| AcpStartError::Failed(e.to_string()))?;
    let spawned = spawn_agent(provider_id, spec, &neutral_folder)?;
    let SpawnedAgent { mut child, install_hint, via_npx } = spawned;
    let stdin = child.stdin.take().expect("stdin piped");
    let stdout = child.stdout.take().expect("stdout piped");
    let stderr = child.stderr.take().expect("stderr piped");

    if emit_stages {
        emit_stage(app, tab_id, if via_npx { "installing" } else { "booting" });
    }

    let session = Arc::new(AcpSession::new(provider_id, spec, child, stdin));

    spawn_reader(app.clone(), tab_id.to_owned(), Arc::clone(&session), stdout);
    spawn_stderr_reader(app, provider_id, Arc::clone(&session), stderr);

    let init_id = session.request_id();
    let init_result = session
        .call_with_timeout(acp::initialize_request(init_id), init_id, HANDSHAKE_TIMEOUT)
        .await
        .map_err(|e| {
            let detail = session.with_stderr(format!("{e} (install with: {install_hint})"));
            session.shutdown();
            AcpStartError::Unavailable(detail)
        })?;
    match acp::parse_initialize_result(&init_result) {
        Ok(caps) => {
            *session.caps.lock().unwrap_or_else(PoisonError::into_inner) = caps;
        }
        Err(message) => {
            session.shutdown();
            return Err(AcpStartError::Failed(message));
        }
    }
    Ok(session)
}

/// The spawn-time identity of a session: the fields whose change forces
/// a respawn. Borrowed, because it is only ever compared — and plain
/// values, so the comparison can be tested without a live agent.
struct SessionShape<'a> {
    provider_id: &'a str,
    model: Option<&'a str>,
    effort: Option<&'a str>,
    subtask: Option<&'a agent_core::SubtaskScope>,
}

impl<'a> SessionShape<'a> {
    /// The shape of the session currently running.
    fn of(session: &'a AcpSession) -> Self {
        Self {
            provider_id: &session.provider_id,
            model: session.model.as_deref(),
            effort: session.effort.as_deref(),
            subtask: session.subtask.as_ref(),
        }
    }

    /// The shape the caller is asking for.
    fn wanted(provider_id: &'a str, spec: &'a SessionSpec) -> Self {
        Self {
            provider_id,
            model: spec.model.as_deref(),
            effort: spec.effort.as_deref(),
            subtask: spec.subtask.as_ref(),
        }
    }
}

/// Which spec field forced a respawn, phrased for the transcript notice.
///
/// Checked in the order the user is most likely to have just changed.
/// The fallback names the tool servers: they are the only other field in
/// the spec, and this is only ever called once something has differed.
fn respawn_reason(before: &SessionShape, after: &SessionShape) -> &'static str {
    if before.provider_id != after.provider_id {
        "a provider change"
    } else if before.model != after.model {
        "a model change"
    } else if before.effort != after.effort {
        "an effort change"
    } else if before.subtask != after.subtask {
        "an access-scope change"
    } else {
        "a tool-server change"
    }
}

/// One startup-stage breadcrumb for the UI's progress chip.
fn emit_stage(app: &AppHandle, tab_id: &str, stage: &str) {
    runner::emit(app, tab_id, &AgentEvent::SessionStage { stage: stage.to_owned() });
}

/// Take ownership of the agent's session id AND tell the frontend.
///
/// Both halves, always — a sid held only in this process is invisible to
/// everything that outlives it. The frontend persists what we emit here
/// (`providerSessions`, and the transcript's `providerSessionId`), which
/// is what lets a restarted app resume the conversation and what lets
/// Insights join a transcript to the vendor's own billing log. Setting
/// the sid without emitting is the bug this function exists to prevent.
fn adopt_session(app: &AppHandle, tab_id: &str, session: &AcpSession, session_id: String) {
    session.set_sid(session_id.clone());
    runner::emit(app, tab_id, &AgentEvent::SessionStarted { provider_session_id: session_id });
}

/// Drain the agent's stderr forever: every line goes into the session's
/// ring (attached to errors) and, best-effort, a per-provider log file.
/// Draining is not optional — a full pipe blocks the agent mid-write.
fn spawn_stderr_reader(
    app: &AppHandle,
    provider_id: &str,
    session: Arc<AcpSession>,
    stderr: tokio::process::ChildStderr,
) {
    let log_path = app
        .path()
        .app_log_dir()
        .ok()
        .map(|dir| dir.join(format!("acp-{provider_id}.log")));
    tauri::async_runtime::spawn(async move {
        let mut log_file = log_path.and_then(|path| {
            std::fs::create_dir_all(path.parent()?).ok()?;
            std::fs::OpenOptions::new().create(true).append(true).open(path).ok()
        });
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(file) = log_file.as_mut() {
                let _ = writeln!(file, "{line}");
            }
            let mut tail = session.stderr_tail.lock().unwrap_or_else(PoisonError::into_inner);
            if tail.len() >= STDERR_TAIL_LINES {
                tail.pop_front();
            }
            tail.push_back(line);
        }
    });
}

const LIST_TIMEOUT: Duration = Duration::from_secs(30);
const LOAD_TIMEOUT: Duration = Duration::from_secs(180); // replays the whole conversation
const RESUME_TIMEOUT: Duration = Duration::from_secs(30); // attaches without a replay
const REWIND_TIMEOUT: Duration = Duration::from_secs(60); // the agent restarts itself at the cursor

/// The agent's own saved sessions for this project (native history).
///
/// Local-first history: the panel paints from the local transcript
/// store, and this native listing only ever asks a session that is
/// ALREADY live — `Null` means "no live session, we didn't ask". No
/// process may be booted here: a throwaway adapter is tens of seconds
/// of boot and a ~100-300MB Node runtime, all to answer a listing the
/// local store already covers.
pub async fn list_native_sessions(
    sessions: &AcpSessions,
    tab_id: &str,
    provider_id: &str,
    spec: &SessionSpec,
) -> Result<Value, String> {
    // A boot already in flight (warm-up racing the panel) is worth
    // waiting for: the session it produces can answer, while asking
    // right now would miss it and report no history.
    drop(sessions.boot_lock(tab_id).lock().await);
    if let Some(existing) = sessions.get(tab_id) {
        // Reused whatever its model/effort spec — killing a warm session
        // just to ask it a question was this panel's "sometimes empty"
        // bug, and `session/list` only needs the cwd anyway.
        if existing.provider_id == provider_id && !existing.dead.load(Ordering::SeqCst) {
            return list_sessions_via(&existing, &spec.project_path).await;
        }
    }
    Ok(Value::Null)
}

async fn list_sessions_via(
    session: &Arc<AcpSession>,
    project_path: &str,
) -> Result<Value, String> {
    // `session/list` is an extension — calling it unadvertised earns a
    // -32601 and a confusing error row in the History panel.
    if !session.caps().session_list {
        return Ok(Value::Array(vec![]));
    }
    let id = session.request_id();
    let result = session
        .call_with_timeout(acp::session_list_request(id, project_path), id, LIST_TIMEOUT)
        .await?;
    Ok(result.get("sessions").cloned().unwrap_or(Value::Array(vec![])))
}

/// Attach the agent to a saved session WITHOUT replaying it
/// (`session/resume`, a draft extension). False when the capability
/// isn't advertised or the agent refused — callers fall back to the
/// full `session/load`.
async fn try_resume(
    session: &Arc<AcpSession>,
    session_id: &str,
    project_path: &str,
) -> bool {
    if !session.caps().session_resume {
        return false;
    }
    let (servers, _) = session.deliverable_servers();
    let id = session.request_id();
    session
        .call_with_timeout(
            acp::session_resume_request(id, session_id, project_path, &servers),
            id,
            RESUME_TIMEOUT,
        )
        .await
        .is_ok()
}

/// Truly resume one of the agent's saved sessions: the agent continues
/// WITH that context in memory. Returns whether the conversation was
/// REPLAYED through the event stream — `session/resume` skips the
/// replay, so the caller paints from its own transcript copy instead.
pub async fn load_native_session(
    app: AppHandle,
    sessions: &AcpSessions,
    tab_id: &str,
    provider_id: &str,
    spec: &SessionSpec,
    session_id: &str,
    prefer_resume: bool,
) -> Result<bool, String> {
    // Never load over an unfinished turn: replacing the session id
    // mid-flight can orphan the pending prompt and wedge the tab.
    if let Some(existing) = sessions.get(tab_id) {
        if existing.turn_active.load(Ordering::SeqCst) {
            return Err(
                "The previous turn is still finishing — wait a moment (or stop it) and try again."
                    .to_owned(),
            );
        }
    }
    // `prefer_resume` is only set when the caller has a transcript of
    // its own to show — resume skips the replay, so without one the
    // conversation would come back as a blank screen.
    //
    // With no agent here yet, the new one begins in that conversation.
    // Asked afterwards it would already have begun an empty one, and a
    // process of a hundred megabytes stays behind for each of those.
    if prefer_resume && sessions.get(tab_id).is_none() {
        sessions.record_recovery(tab_id, provider_id, session_id);
    }
    let session = ensure_session(&app, sessions, tab_id, provider_id, spec).await.map_err(|e| {
        // The tab is told that it is not in that conversation, so its next
        // prompt must not land in it.
        sessions.forget_recovery(tab_id, session_id);
        e.into_message()
    })?;
    if prefer_resume && session.sid() == session_id {
        return Ok(false);
    }
    if prefer_resume && try_resume(&session, session_id, &spec.project_path).await {
        session.has_conversation.store(true, Ordering::SeqCst);
        adopt_session(&app, tab_id, &session, session_id.to_owned());
        sessions.record_recovery(tab_id, provider_id, session_id);
        return Ok(false);
    }
    if !session.caps().load_session {
        return Err("This agent cannot resume saved sessions.".to_owned());
    }
    let (servers, _) = session.deliverable_servers();
    let id = session.request_id();
    session
        .call_with_timeout(
            acp::session_load_request(id, session_id, &spec.project_path, &servers),
            id,
            LOAD_TIMEOUT,
        )
        .await?;
    session.has_conversation.store(true, Ordering::SeqCst);
    adopt_session(&app, tab_id, &session, session_id.to_owned());
    sessions.record_recovery(tab_id, provider_id, session_id);
    Ok(true)
}

/// A freshly launched (not yet initialized) ACP agent process.
struct SpawnedAgent {
    child: Child,
    install_hint: &'static str,
    /// True when the npx fallback launched — the first run may be
    /// downloading the adapter, which is worth telling the user.
    via_npx: bool,
}

/// Try each launch candidate in order (global binary first, then npx);
/// return the first child that spawns, with the install hint for errors.
/// stderr is always piped — the caller must drain it (an undrained pipe
/// eventually blocks the agent mid-write).
///
/// `neutral_folder` is where `npx` runs. In a project it would take the
/// project's own copy of the adapter, and its `.npmrc`, over the real one.
fn spawn_agent(
    provider_id: &str,
    spec: &SessionSpec,
    neutral_folder: &Path,
) -> Result<SpawnedAgent, AcpStartError> {
    let candidates = acp::agent_commands(provider_id);
    let install_hint = candidates
        .first()
        .map(|c| c.install_hint)
        .ok_or_else(|| {
            AcpStartError::Unavailable(format!("No ACP agent known for {provider_id}"))
        })?;

    let mut last_error: Option<std::io::Error> = None;
    for candidate in &candidates {
        // Only try candidates that actually resolve on PATH, so the
        // install hint (not a raw spawn error) reaches the user when
        // nothing is installed. The lookup is cached — no process spawn.
        if runner::resolve_program(&candidate.program).is_none() {
            continue;
        }
        let via_npx = candidate.program == "npx";
        let mut command = runner::os_command(&candidate.program, &candidate.args);
        runner::lead_a_group(&mut command);
        command
            .current_dir(if via_npx { neutral_folder } else { Path::new(&spec.project_path) })
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        for (key, value) in
            acp::agent_env(provider_id, spec.model.as_deref(), spec.effort.as_deref())
        {
            command.env(key, value);
        }
        match command.spawn() {
            Ok(child) => {
                return Ok(SpawnedAgent {
                    child,
                    install_hint,
                    via_npx,
                })
            }
            Err(e) => last_error = Some(e),
        }
    }
    let detail = last_error
        .map(|e| e.to_string())
        .unwrap_or_else(|| "no launch candidate found on PATH".to_owned());
    Err(AcpStartError::Unavailable(format!(
        "{detail} (install with: {install_hint})"
    )))
}

/// One-shot connection check for the settings screen: boot the agent,
/// open (and immediately abandon) a session, report what it advertised.
/// Runs on the same wire code as real sessions — the probe used to be a
/// second hand-rolled JSON-RPC loop, and two implementations of one
/// protocol only ever drift apart. Never registered in the session map;
/// no stage events (nothing the user asked to watch).
pub(crate) async fn probe_handshake(
    app: &AppHandle,
    provider_id: &str,
    project_path: &str,
    timeout: Duration,
) -> Result<(acp::AgentCaps, Option<agent_core::model_catalog::ModelCatalog>), AcpStartError> {
    let fallback_path;
    let project_path = if project_path.is_empty() {
        fallback_path = std::env::current_dir()
            .map_err(|error| AcpStartError::Failed(error.to_string()))?
            .to_string_lossy().into_owned();
        &fallback_path
    } else { project_path };
    let spec = SessionSpec {
        project_path: project_path.to_owned(),
        model: None,
        effort: None,
        // No MCP servers: the probe asks "can you work at all?", and a
        // failing server would answer a different question.
        mcp_servers: Vec::new(),
        subtask: None,
    };
    let tab_id = format!("probe:{provider_id}");
    let session = boot_agent(app, &tab_id, provider_id, &spec, false).await?;

    let id = session.request_id();
    let opened = session
        .call_with_timeout(acp::session_new_request(id, project_path, &[]), id, timeout)
        .await;
    let result = match opened {
        Ok(opened) => Ok((session.caps(), agent_core::model_catalog::from_session(&opened))),
        // Started but refused to open a session — almost always a
        // missing login; the agent's stderr usually says so.
        Err(e) => Err(AcpStartError::Failed(session.with_stderr(e))),
    };
    session.shutdown();
    result
}

/// Ask a throwaway agent one question and return what it answered.
///
/// A session of its own, booted and shut down for this one exchange: the
/// answer must not land in a tab's conversation, and it must not eat a
/// tab's context window. Read-only throughout — the scope rides the
/// prompt (and codex's sandbox via `native_scope_mode_id`), so an agent
/// asked to look around cannot decide to tidy up while it is there.
///
/// Costs the user real tokens, so nothing calls this on its own: every
/// caller is behind a button the user pressed.
pub(crate) async fn ask_once(
    app: &AppHandle,
    provider_id: &str,
    project_path: &str,
    prompt: &str,
    timeout: Duration,
) -> Result<String, AcpStartError> {
    let spec = SessionSpec {
        project_path: project_path.to_owned(),
        model: None,
        effort: None,
        // No MCP servers: this asks about the folder tree, and a failing
        // server would only give the boot a way to fail for other reasons.
        mcp_servers: Vec::new(),
        subtask: Some(agent_core::SubtaskScope::ReadOnly),
    };
    let tab_id = format!("ask:{provider_id}");
    let session = boot_agent(app, &tab_id, provider_id, &spec, false).await?;
    session.start_capture();

    let answer = ask_in_session(&session, provider_id, project_path, prompt, timeout).await;
    session.shutdown();
    answer
}

/// The exchange itself, split out so the caller above always shuts the
/// agent down — an early return here must not leak the process.
async fn ask_in_session(
    session: &Arc<AcpSession>,
    provider_id: &str,
    project_path: &str,
    prompt: &str,
    timeout: Duration,
) -> Result<String, AcpStartError> {
    let id = session.request_id();
    let opened = session
        .call_with_timeout(acp::session_new_request(id, project_path, &[]), id, timeout)
        .await
        .map_err(|e| AcpStartError::Failed(session.with_stderr(e)))?;
    if let (Some(session_id), _) = acp::parse_session_new_result(&opened) {
        session.set_sid(session_id);
    }

    // Belt and braces on top of the prompt's own read-only wording: where
    // the vendor has a read-only session mode, take it.
    apply_mode(
        session,
        provider_id,
        agent_core::Mode::Ask,
        agent_core::Permission::Manual,
        Some(&agent_core::SubtaskScope::ReadOnly),
    )
    .await;

    let request = agent_core::TurnRequest {
        prompt: prompt.to_owned(),
        project_path: project_path.to_owned(),
        resume_session_id: None,
        mode: agent_core::Mode::Ask,
        permission: agent_core::Permission::Manual,
        attachments: Vec::new(),
        model: None,
        effort: None,
        subtask: Some(agent_core::SubtaskScope::ReadOnly),
        // Mota's own internal question, not a user's command turn.
        delegate_to: None,
        handoff: None,
    };
    let id = session.request_id();
    session
        .call_with_timeout(
            acp::prompt_request_for_provider(id, &session.sid(), provider_id, &request),
            id,
            timeout,
        )
        .await
        .map_err(|e| AcpStartError::Failed(session.with_stderr(e)))?;

    Ok(session.captured())
}

/// Serve one `terminal/*` request against the session's terminals.
async fn handle_terminal_request(
    session: &Arc<AcpSession>,
    request: acp::TerminalRequest,
) -> Value {
    use acp::TerminalRequest as T;
    match request {
        T::Create { id, command, args, env, cwd, output_byte_limit } => {
            // A shell writes anywhere: refusing it is what makes a
            // read-only subtask a guarantee rather than a suggestion.
            // A boundary subtask keeps its terminals (advisory — ADR-0014).
            if matches!(session.subtask, Some(agent_core::SubtaskScope::ReadOnly)) {
                return acp::internal_error_response(
                    id,
                    "Commands are disabled in a read-only subtask.",
                );
            }
            let cwd = cwd.unwrap_or_else(|| session.project_path.clone());
            match session.terminals.create(&command, &args, &env, &cwd, output_byte_limit)
            {
                Ok(terminal_id) => acp::terminal_create_response(id, &terminal_id),
                Err(message) => acp::internal_error_response(id, &message),
            }
        }
        T::Output { id, terminal_id } => match session.terminals.get(&terminal_id) {
            Some(handle) => {
                let (output, truncated, exit) = handle.output();
                let exit_pair = exit.as_ref().map(|e| (e.code, e.signal.as_deref()));
                acp::terminal_output_response(id, &output, truncated, exit_pair)
            }
            None => acp::internal_error_response(id, &unknown_terminal(&terminal_id)),
        },
        T::WaitForExit { id, terminal_id } => match session.terminals.get(&terminal_id) {
            Some(handle) => {
                let exit = handle.wait_for_exit().await;
                acp::terminal_exit_response(id, exit.code, exit.signal.as_deref())
            }
            None => acp::internal_error_response(id, &unknown_terminal(&terminal_id)),
        },
        T::Kill { id, terminal_id } => match session.terminals.get(&terminal_id) {
            Some(handle) => {
                handle.kill();
                acp::empty_result_response(id)
            }
            None => acp::internal_error_response(id, &unknown_terminal(&terminal_id)),
        },
        T::Release { id, terminal_id } => {
            session.terminals.release(&terminal_id);
            acp::empty_result_response(id)
        }
    }
}

fn unknown_terminal(terminal_id: &str) -> String {
    format!("No such terminal: {terminal_id}")
}

/// Read a terminal's captured output for the UI (polled by the tool-call
/// card that embeds it).
pub fn read_terminal_output(
    sessions: &AcpSessions,
    tab_id: &str,
    terminal_id: &str,
) -> Option<(String, bool, bool)> {
    let session = sessions.get(tab_id)?;
    let handle = session.terminals.get(terminal_id)?;
    let (output, truncated, exit) = handle.output();
    Some((output, truncated, exit.is_some()))
}

fn spawn_reader(
    app: AppHandle,
    tab_id: String,
    session: Arc<AcpSession>,
    stdout: tokio::process::ChildStdout,
) {
    tauri::async_runtime::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        loop {
            let line = tokio::select! {
                biased;
                () = session.let_go.notified() => break,
                line = lines.next_line() => line,
            };
            let Ok(Some(line)) = line else { break };
            handle_line(&app, &tab_id, &session, &line).await;
        }
        // Shut down on purpose, it is no news to anyone: the turn, if there
        // was one, ends with the call that waits for it.
        let died = !session.dead.load(Ordering::SeqCst);
        if died && session.end_turn() {
            clear_running_turn(&app, &tab_id);
            let tail = session.stderr_tail_text();
            runner::emit(
                &app,
                &tab_id,
                &AgentEvent::ErrorOccurred {
                    message: "The agent process ended unexpectedly. The next message \
                              will restart it and try to restore the conversation."
                        .to_owned(),
                    context: Some("agent-exited".to_owned()),
                    stderr_tail: (!tail.is_empty()).then_some(tail),
                },
            );
            runner::emit(
                &app,
                &tab_id,
                &AgentEvent::TurnCompleted {
                    result: None,
                    provider_session_id: None,
                    is_error: true,
                    stop_reason: None,
                },
            );
        }
        // Without this the runs view would show delegated work as still
        // under way for as long as the tab lives.
        let lost = session.children().lose_all();
        for event in lost {
            runner::emit(&app, &tab_id, &event);
        }
        // Nor may a link go on looking as if someone were waiting for it.
        let links: Vec<i64> = session
            .pending_links
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .drain(..)
            .collect();
        for id in links {
            runner::emit(
                &app,
                &tab_id,
                &AgentEvent::LinkWithdrawn { request_id: id.to_string() },
            );
        }
        session.shutdown();
        // Evict too: a shut-down session left in the map would be handed
        // to the next caller (history list, next turn) and can only fail
        // or hang them into a timeout.
        app.state::<AcpSessions>().evict(&tab_id, &session);
        // Whatever it still says while it leaves is taken and dropped: a
        // closed pipe could stop it from writing the conversation down.
        while let Ok(Some(_)) = lines.next_line().await {}
    });
}

async fn handle_line(app: &AppHandle, tab_id: &str, session: &Arc<AcpSession>, line: &str) {
    match acp::parse_incoming(line) {
        Some(acp::Incoming::Response { id, result }) => {
            if let Some(tx) = session.pending.lock().unwrap_or_else(PoisonError::into_inner).remove(&id) {
                let _ = tx.send(result);
            }
        }
        Some(acp::Incoming::PermissionRequest {
            id,
            session_id,
            title,
            options,
            plan_markdown,
            plan_file_path,
            tool_call_id,
            tool_kind,
        }) => {
            // Bypass auto-approves ordinary tool requests. Auto leaves
            // the judgment to the agent's native auto mode where one took
            // hold — a request arriving then means "this one is risky,
            // ask" and must reach the user untouched; only without a
            // native tier does the app approve EDITs itself. Never a plan
            // approval: accepting the plan stays the user's call whatever
            // the policy. Plan mode does NOT otherwise suspend bypass —
            // it changes what the agent does, not whether the user asked
            // to be left alone, and a planning turn is mostly the reads
            // and greps that would be the loudest to approve one by one.
            // Auto's edit fallback does stay off while planning: nobody
            // asked for elevation there. When the agent offers no allow
            // option, bypass_choice is None and the request falls through
            // to the user.
            let is_plan = acp::is_plan_approval(&title, &options, tool_kind.as_deref());
            let auto_edit_fallback = session.auto.load(Ordering::SeqCst)
                && !session.native_auto.load(Ordering::SeqCst)
                && tool_kind.as_deref() == Some("edit")
                && !session.plan_mode.load(Ordering::SeqCst);
            let may_auto_approve =
                (session.bypass.load(Ordering::SeqCst) || auto_edit_fallback) && !is_plan;
            if may_auto_approve {
                if let Some(choice) = acp::bypass_choice(&options) {
                    let response = acp::permission_selected_response(id, &choice.option_id);
                    let _ = session.write_message(&response).await;
                    return;
                }
            }
            // The card the user sees offers bypass whether or not the
            // agent's own card did — bypass is the app's policy to grant,
            // and the adapters have stopped offering it. A scoped turn is
            // the exception: its cap was applied at turn start, and a
            // button that undoes it mid-turn is a hole in the scope.
            let options = if is_plan && session.scope_permits_bypass() {
                acp::with_plan_bypass_option(options)
            } else {
                options
            };
            session.pending_permissions.lock().unwrap_or_else(PoisonError::into_inner).push(id);
            runner::emit(
                app,
                tab_id,
                &AgentEvent::PermissionRequested {
                    request_id: id.to_string(),
                    title: session.children().attributed_title(session_id.as_deref(), title),
                    options,
                    plan_markdown,
                    plan_file_path,
                    tool_call_id,
                    is_plan,
                },
            );
        }
        Some(acp::Incoming::ElicitationRequest { id, message, questions }) => {
            // Deliberately NOT auto-answered under bypass permissions.
            // Bypass means "don't ask me to approve your actions"; it does
            // not mean "decide for me". Picking an option on the user's
            // behalf would send the agent off on a choice nobody made.
            session
                .pending_questions
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(id);
            runner::emit(
                app,
                tab_id,
                &AgentEvent::QuestionAsked {
                    request_id: id.to_string(),
                    message,
                    questions,
                },
            );
        }
        Some(acp::Incoming::LinkRequest { id, elicitation_id, message, url }) => {
            // Bypass does not answer this either, and nothing is fetched
            // ahead of the user: opening a page is theirs to agree to.
            session
                .pending_links
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(id);
            runner::emit(
                app,
                tab_id,
                &AgentEvent::LinkRequested {
                    request_id: id.to_string(),
                    elicitation_id,
                    message,
                    url,
                },
            );
        }
        Some(acp::Incoming::RequestCancelled { id }) => {
            // Only links: approvals and questions already come down with
            // the turn they belong to, and a link belongs to no turn.
            let was_link = {
                let mut links =
                    session.pending_links.lock().unwrap_or_else(PoisonError::into_inner);
                let before = links.len();
                links.retain(|pending| *pending != id);
                links.len() < before
            };
            if was_link {
                let _ = session
                    .write_message(&acp::elicitation_cancelled_response(id))
                    .await;
                runner::emit(
                    app,
                    tab_id,
                    &AgentEvent::LinkWithdrawn { request_id: id.to_string() },
                );
            }
        }
        Some(acp::Incoming::UnanswerablePermission { id, title }) => {
            // Nothing to offer the user, so nothing they could ever
            // answer. Cancelling frees the agent — and the turn with it —
            // where drawing an option-less card would have left both
            // waiting on each other until the app restarted.
            let _ = session
                .write_message(&acp::permission_cancelled_response(id))
                .await;
            runner::emit(
                app,
                tab_id,
                &AgentEvent::Notice {
                    message: format!(
                        "The agent asked for approval to {title}, but offered no options Mota could show, so the request was cancelled."
                    ),
                },
            );
        }
        Some(acp::Incoming::UnsupportedElicitation { id }) => {
            // Declining (not erroring) lets the agent carry on without the
            // answer instead of failing the whole turn.
            let _ = session
                .write_message(&acp::elicitation_declined_response(id))
                .await;
        }
        Some(acp::Incoming::Updates { session_id, events }) => {
            let events = session.children().attribute(session_id.as_deref(), events);
            // A crash-recovery replay restores agent memory, not the
            // chat — the transcript on screen never went anywhere.
            if session.replaying.load(Ordering::SeqCst) {
                return;
            }
            for event in events {
                // A capturing session answers its caller, not a tab.
                if !session.capture_event(&event) {
                    runner::emit(app, tab_id, &event);
                }
            }
        }
        // Client fs, spawned off the reader loop (disk must never stall
        // the wire). Paths come from the AGENT and are confined to the
        // project folder — a prompt-injected agent must not turn this
        // into an arbitrary-file read or write.
        Some(acp::Incoming::FsReadRequest { id, path, line, limit }) => {
            let session = Arc::clone(session);
            tauri::async_runtime::spawn(async move {
                let response = match confine_to_project(&session.project_path, &path, true)
                {
                    Ok(file) => match tokio::fs::read_to_string(&file).await {
                        Ok(text) => {
                            acp::fs_read_response(id, &acp::slice_lines(&text, line, limit))
                        }
                        Err(e) => acp::internal_error_response(
                            id,
                            &format!("Could not read {path}: {e}"),
                        ),
                    },
                    Err(message) => acp::internal_error_response(id, &message),
                };
                let _ = session.write_message(&response).await;
            });
        }
        Some(acp::Incoming::Terminal(request)) => {
            let session = Arc::clone(session);
            tauri::async_runtime::spawn(async move {
                let response = handle_terminal_request(&session, request).await;
                let _ = session.write_message(&response).await;
            });
        }
        Some(acp::Incoming::FsWriteRequest { id, path, content }) => {
            let session = Arc::clone(session);
            tauri::async_runtime::spawn(async move {
                // Writes answer to the subtask scope on top of the
                // confinement root; the error text reaches the agent, so
                // it says what is off-limits rather than just "no".
                let confined = crate::fs_confine::confine_write_to_scope(
                    &session.project_path,
                    &path,
                    session.subtask.as_ref(),
                );
                let response = match confined {
                    Ok(file) => match tokio::fs::write(&file, &content).await {
                        Ok(()) => acp::fs_write_response(id),
                        Err(e) => acp::internal_error_response(
                            id,
                            &format!("Could not write {path}: {e}"),
                        ),
                    },
                    Err(message) => acp::internal_error_response(id, &message),
                };
                let _ = session.write_message(&response).await;
            });
        }
        Some(acp::Incoming::UnsupportedRequest { id, method }) => {
            let _ = session
                .write_message(&acp::method_not_found_response(id, &method))
                .await;
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A session on a shell script that stands in for the agent.
    #[cfg(unix)]
    fn session_on(script: &str) -> (AcpSession, u32) {
        let mut command = runner::os_command("sh", &["-c".to_owned(), script.to_owned()]);
        runner::lead_a_group(&mut command);
        let mut child = command.stdin(Stdio::piped()).spawn().unwrap();
        let (stdin, pid) = (child.stdin.take().unwrap(), child.id().unwrap());
        (AcpSession::new("claude", &SessionSpec::default(), child, stdin), pid)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_agent_that_is_let_go_of_leaves_while_its_session_is_still_held() {
        let (session, pid) = session_on("cat > /dev/null");
        assert!(runner::is_running(pid).await);
        session.shutdown();
        assert!(runner::ends_soon(pid).await);
        assert_eq!(
            session.write_message(&Value::Null).await,
            Err("Session closed.".to_owned())
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_end_of_a_turn_is_told_by_one_only() {
        let (session, _) = session_on("cat > /dev/null");
        session.turn_active.store(true, Ordering::SeqCst);
        assert!(session.end_turn());
        assert!(!session.end_turn());
        session.shutdown();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_agent_that_has_stopped_reading_can_be_stopped() {
        let (session, _) = session_on("sleep 60");
        let session = Arc::new(session);
        let stuck = Arc::clone(&session);
        // More than a pipe holds, so the write never gets to its end.
        let write = tokio::spawn(async move {
            stuck.write_message(&Value::String("x".repeat(1 << 20))).await
        });
        while session.stdin.try_lock().is_ok() {
            tokio::task::yield_now().await;
        }

        let stop = stop_within(&session, Duration::from_millis(50));
        assert!(tokio::time::timeout(Duration::from_secs(2), stop).await.is_ok());
        assert!(session.dead.load(Ordering::SeqCst));

        runner::end_those_leaving().await;
        assert!(write.await.unwrap().is_err());
    }

    #[test]
    fn a_conversation_that_could_not_be_taken_up_is_not_come_back_to() {
        let sessions = AcpSessions::default();
        sessions.record_recovery("t1", "claude", "old");
        sessions.forget_recovery("t1", "old");
        assert_eq!(sessions.recoverable_session("t1", "claude"), None);

        sessions.record_recovery("t1", "claude", "since");
        sessions.forget_recovery("t1", "old");
        assert_eq!(sessions.recoverable_session("t1", "claude").as_deref(), Some("since"));
    }

    #[tokio::test]
    async fn a_turn_just_stopped_is_waited_for_but_not_for_ever() {
        let winding_down = AtomicBool::new(true);
        let (over, ()) = tokio::join!(ends_within(&winding_down, Duration::from_secs(5)), async {
            tokio::time::sleep(Duration::from_millis(20)).await;
            winding_down.store(false, Ordering::SeqCst);
        });
        assert!(over);
        assert!(!ends_within(&AtomicBool::new(true), Duration::from_millis(20)).await);
    }

    fn shape<'a>(
        provider_id: &'a str,
        model: Option<&'a str>,
        effort: Option<&'a str>,
    ) -> SessionShape<'a> {
        SessionShape { provider_id, model, effort, subtask: None }
    }

    #[test]
    fn names_the_field_the_user_just_changed() {
        let running = shape("claude", Some("sonnet"), Some("medium"));
        assert_eq!(
            respawn_reason(&running, &shape("codex", Some("sonnet"), Some("medium"))),
            "a provider change"
        );
        assert_eq!(
            respawn_reason(&running, &shape("claude", Some("opus"), Some("medium"))),
            "a model change"
        );
        assert_eq!(
            respawn_reason(&running, &shape("claude", Some("sonnet"), Some("high"))),
            "an effort change"
        );
    }

    #[test]
    fn names_an_access_scope_change() {
        let running = shape("claude", Some("sonnet"), Some("medium"));
        let scoped = SessionShape {
            subtask: Some(&agent_core::SubtaskScope::ReadOnly),
            ..shape("claude", Some("sonnet"), Some("medium"))
        };
        assert_eq!(respawn_reason(&running, &scoped), "an access-scope change");
        assert_eq!(respawn_reason(&scoped, &running), "an access-scope change");
    }

    #[test]
    fn blames_the_tool_servers_when_nothing_else_moved() {
        // The only other field in the spec, and this is only called once
        // something has already differed.
        let running = shape("claude", Some("sonnet"), Some("medium"));
        assert_eq!(respawn_reason(&running, &running), "a tool-server change");
    }

    #[test]
    fn treats_clearing_a_field_as_a_change_to_it() {
        // Dropping back to the provider default respawns just as surely
        // as picking a different model does.
        let running = shape("claude", Some("opus"), None);
        assert_eq!(
            respawn_reason(&running, &shape("claude", None, None)),
            "a model change"
        );
        assert_eq!(
            respawn_reason(&shape("claude", None, None), &running),
            "a model change"
        );
    }

    #[test]
    fn reports_the_provider_first_when_several_fields_differ() {
        // A provider switch changes the model vocabulary too, so naming
        // the model would describe a consequence rather than the cause.
        assert_eq!(
            respawn_reason(
                &shape("claude", Some("sonnet"), Some("medium")),
                &shape("codex", Some("gpt-5.5"), Some("high")),
            ),
            "a provider change"
        );
    }

    fn announced(session_id: &str, title: Option<&str>) -> AgentEvent {
        AgentEvent::SubagentUpdated {
            session_id: session_id.to_owned(),
            title: title.map(str::to_owned),
            description: None,
            state: Some("running".to_owned()),
            problem: None,
            can_cancel: None,
        }
    }

    fn said(text: &str) -> AgentEvent {
        AgentEvent::AssistantDelta { text: text.to_owned() }
    }

    #[test]
    fn a_childs_words_never_reach_the_parents_chat() {
        let mut children = Children::default();
        // Before it is announced nothing marks it as a child, and a
        // session being loaded reports under an id the tab has yet to
        // adopt — so an unknown id has to pass.
        assert_eq!(children.attribute(Some("loading"), vec![said("hi")]), vec![said("hi")]);

        children.attribute(Some("parent"), vec![announced("child", Some("Tests"))]);
        assert_eq!(children.attribute(Some("child"), vec![said("psst")]), vec![]);
        assert_eq!(children.attribute(Some("parent"), vec![said("hi")]), vec![said("hi")]);
    }

    #[test]
    fn a_child_of_a_child_is_a_child_too() {
        let mut children = Children::default();
        children.attribute(Some("parent"), vec![announced("child", None)]);
        let passed = children.attribute(Some("child"), vec![announced("grandchild", None)]);
        assert_eq!(passed, vec![announced("grandchild", None)]);
        assert_eq!(children.attribute(Some("grandchild"), vec![said("psst")]), vec![]);
    }

    #[test]
    fn an_approval_says_which_child_is_asking() {
        let mut children = Children::default();
        children.attribute(None, vec![announced("a", Some("Tests")), announced("b", None)]);
        // A patch without a title keeps the name it had.
        children.attribute(None, vec![announced("a", None)]);
        let title = |id| children.attributed_title(Some(id), "Run npm test".to_owned());
        assert_eq!(title("a"), "Tests: Run npm test");
        assert_eq!(title("b"), "Subagent: Run npm test");
        assert_eq!(title("parent"), "Run npm test");
    }

    #[test]
    fn children_are_lost_with_the_process_they_ran_in() {
        let mut children = Children::default();
        children.attribute(None, vec![announced("child", Some("Tests"))]);
        let lost = children.lose_all();
        assert!(matches!(
            &lost[..],
            [AgentEvent::SubagentUpdated { session_id, state: Some(state), .. }]
                if session_id == "child" && state == "unknown"
        ));
        assert!(children.lose_all().is_empty());
    }
}
