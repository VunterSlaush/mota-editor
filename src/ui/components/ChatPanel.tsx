import {
  GitBranch,
  GitFork,
  MagnifyingGlass,
  NotePencil,
  TerminalWindow,
} from "@phosphor-icons/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { AgentMode, PermissionPolicy } from "../../core/entities/agentSettings";
import {
  type CommandInfo,
  commandNames,
  paletteCommands,
} from "../../core/entities/command";
import { type CommandSequence, withSequences } from "../../core/entities/commandSequence";
import type { ChatMessage } from "../../core/entities/message";
import type { ModelCatalog } from "../../core/entities/modelCatalog";
import type { PlanLimit } from "../../core/entities/planLimits";
import type { ProviderId } from "../../core/entities/provider";
import { providerById } from "../../core/entities/provider";
import type { SubtaskScope } from "../../core/entities/subtask";
import {
  type AgentEdit,
  agentEditedFiles,
  countFileChangingTools,
} from "../../core/entities/tool";
import type { RemovalCheck } from "../../core/entities/worktree";
import type { RestorePreview } from "../../core/ports/checkpointPort";
import type { WorktreeAddMode, WorktreeRemoveMode } from "../../core/ports/gitPort";
import type { ShellSize } from "../../core/ports/shellPort";
import type { TabState } from "../../core/state/appState";
import type { FreshSessionSpec } from "../../core/usecases/executePlanInFreshSession";
import type { GitActionResult } from "../../core/usecases/gitActions";
import type { HistoryItem, HistoryListing } from "../../core/usecases/history";
import type { GitChanges } from "../../core/usecases/loadGitChanges";
import {
  conversationRewind,
  isRunning,
  type RewindScope,
} from "../../core/usecases/rewind";
import type { OpenShellRequest, OpenShellResult } from "../../core/usecases/shells";
import type { WorktreeItem } from "../../core/usecases/worktrees";
import type { FileActions } from "../fileActions";
import { keysFor } from "../platform";
import { useDragWidth } from "../useDragWidth";
import { useShortcuts } from "../useShortcuts";
import {
  ActivityBar,
  ALL_SIDEBAR_VIEWS,
  panelSidebarView,
  type SidebarView,
} from "./ActivityBar";
import { BranchPicker } from "./BranchPicker";
import { ChangesPanel } from "./ChangesPanel";
import { Composer } from "./Composer";
import { ContextFullBar } from "./ContextFullBar";
import { DiffModal } from "./DiffModal";
import { DisplayGuard } from "./DisplayGuard";
import { ExtensionPanel, type ExtensionPanelsView } from "./ExtensionPanel";
import { FilesPanel } from "./FilesPanel";
import { HistoryPanel } from "./HistoryPanel";
import { MessageList } from "./MessageList";
import { PendingSpecBar } from "./PendingSpecBar";
import { PlanBar, PlanModal, PlanSidePanel } from "./PlanPanel";
import { ProviderPicker } from "./ProviderPicker";
import { RewindDialog } from "./RewindDialog";
import { RunsPanel } from "./RunsPanel";
import { SubtaskPicker } from "./SubtaskPicker";
import { SubtasksPanel } from "./SubtasksPanel";
import { TerminalPanel } from "./TerminalPanel";
import type { AgentDiff } from "./ToolCallContentView";
import { WorktreePicker } from "./WorktreePicker";
import { WorktreesPanel } from "./WorktreesPanel";

/**
 * Which panel occupies the right-hand column. One at a time: two
 * resizable columns beside a chat leaves the chat with nothing.
 */
export type RightPanel = "plan" | "terminal" | null;

/**
 * What the terminal panel needs from outside, bundled — this component
 * already takes more props than it should, and a terminal is six more.
 */
export interface ShellsView {
  readonly fontSize: number;
  readonly theme: string;
  readonly open: (request: OpenShellRequest) => Promise<OpenShellResult>;
  readonly write: (sessionId: string, data: string) => void;
  readonly acceptSuggestion: (sessionId: string) => void;
  readonly resize: (sessionId: string, size: ShellSize) => void;
  readonly select: (sessionId: string) => void;
  readonly close: (sessionId: string) => void;
  /** The greyed-in rest of a "!" line in the composer — the terminals'
   *  own history, asked rather than pushed (there is no session to push
   *  to before one is open). */
  readonly suggestLine: (prefix: string) => string;
}

/** Going back, bundled like the terminals above. Stable identity: the
 *  dialog loads its preview from an effect. */
export interface RewindView {
  readonly preview: (checkpoint: string) => Promise<RestorePreview>;
  readonly toPrompt: (
    messageId: string,
    scope: RewindScope,
    snapshot?: string,
  ) => Promise<string | null>;
  readonly filesTo: (checkpoint: string, snapshot: string) => Promise<string | null>;
}

/** What the rewind dialog is open about. */
type RewindTarget =
  | { readonly kind: "prompt"; readonly message: ChatMessage }
  | { readonly kind: "undo"; readonly checkpoint: string };

/** A burst of agent edits should cost one `git status`, not twenty. */
const GIT_RELOAD_DEBOUNCE_MS = 400;

/** Stable identity for the common "no attachments" case. */
const EMPTY_ATTACHMENTS: readonly string[] = [];

/** The file whose diff the modal is showing, and which side of it. */
type DiffTarget =
  | {
      readonly kind: "git";
      readonly path: string;
      readonly staged: boolean;
      readonly untracked: boolean;
    }
  | {
      readonly kind: "agent";
      readonly path: string;
      /** Every edit the agent reported for it, oldest first. */
      readonly edits: readonly AgentEdit[];
    };

/** The views a linked worktree's tab offers — every one but its own. */
const WORKTREE_TAB_SIDEBAR_VIEWS: readonly SidebarView[] = ALL_SIDEBAR_VIEWS.filter(
  (view) => view !== "worktrees",
);

interface Props {
  modelCatalog?: ModelCatalog;
  modelProblem?: string;
  /** Every provider's models, for a plan card's handoff pickers — the
   *  singular pair above is this tab's provider, for the composer. */
  modelCatalogs?: Partial<Record<ProviderId, ModelCatalog>>;
  modelProblems?: Partial<Record<ProviderId, string>>;
  /** Probes a provider's models on demand. Stable identity. */
  discoverModels: (provider: ProviderId) => Promise<void>;
  tab: TabState;
  /** Every open tab — the worktree panel reads its rows' status here. */
  tabs: readonly TabState[];
  /** Fraction of the context window at which auto-compact kicks in. */
  autoCompactThreshold: number;
  planLimits: readonly PlanLimit[] | undefined;
  /** The app's default model/effort for this tab's provider, so the
   *  composer's pickers can name what "default" gets. Empty = provider's own. */
  defaultModel: string;
  defaultEffort: string;
  /** Last-known git changes for this project, from before the remount a
   *  tab switch causes. Seeding from it lets the sidebar paint instantly
   *  instead of blinking through its empty state until git answers. */
  cachedChanges: GitChanges | null;
  /** Reports every loaded answer back, so the cache stays current. */
  onChangesLoaded: (projectId: string, changes: GitChanges | null) => void;
  sidebarView: SidebarView | null;
  onSelectSidebarView: (view: SidebarView | null) => void;
  /** Extension sidebar panels, bundled like `shells` (ADR-0013). */
  extensionPanels: ExtensionPanelsView;
  /** Which right-hand panel is showing. Lifted for the same reason
   *  `sidebarView` is: this component remounts on every project switch. */
  rightPanel: RightPanel;
  onSelectRightPanel: (panel: RightPanel) => void;
  shells: ShellsView;
  onOpenSettings: () => void;
  /** Resolves with the instant local listing; `onRefresh`, when given,
   *  delivers the merged native listing later. Omit it to read the local
   *  store alone — the only half that is safe to ask mid-turn. */
  loadHistory: (onRefresh?: (listing: HistoryListing) => void) => Promise<HistoryListing>;
  /** Just the sessions had in this repo's other checkouts, for the
   *  worktrees panel's short list. */
  loadWorktreeSessions: () => Promise<readonly HistoryItem[]>;
  /** What each session was about, for History's search. Read on demand. */
  loadSessionKeywords: () => Promise<Map<string, readonly string[]>>;
  onOpenSession: (item: HistoryItem) => Promise<void>;
  onDeleteSession: (item: HistoryItem) => Promise<void>;
  onNewChat: () => void;
  /** The header's New chat button, which also puts the tab back on the
   *  app's defaults. The other new-chat routes deliberately do not —
   *  they continue work in hand with the settings it was started with. */
  onNewChatOnDefaults: () => void;
  onSend: (prompt: string, attachments: readonly string[]) => void;
  onDraftChange: (draft: string, attachments: readonly string[]) => void;
  onEditQueued: (index: number) => void;
  onRemoveQueued: (index: number) => void;
  onCancel: () => void;
  onSelectProvider: (provider: ProviderId) => void;
  onSelectMode: (mode: AgentMode) => void;
  onSelectPermission: (permission: PermissionPolicy) => void;
  onSelectModel: (model: string) => void;
  onSelectEffort: (effort: string) => void;
  /** Respawn the agent now to apply the deferred model/effort change. */
  onApplyPendingSpec: () => void;
  onDiscardPendingSpec: () => void;
  /** Compact the conversation now, when the user was asked and chose to. */
  onCompactNow: () => void;
  onDismissContextFull: () => void;
  onToggleVerbose: (verbose: boolean) => void;
  onRespondPermission: (requestId: string, optionId: string) => void;
  onAnswerQuestion: (requestId: string, answers: Record<string, string>) => void;
  onRespondLink: (requestId: string, action: "accept" | "decline") => void;
  rewind: RewindView;
  onStopSubagent: (tabId: string, sessionId: string) => void;
  /** Hand a plan card's plan to a fresh session. Stable identity. */
  onExecutePlanInFreshSession: (spec: FreshSessionSpec) => void;
  onRetry: () => void;
  /** Open the provider's login prompt, offered on a sign-in failure. */
  onSignIn: () => void;
  loadCommands: () => Promise<CommandInfo[]>;
  /** The user's sequences, folded into the palette on every render:
   *  naming one in Settings must not wait for a reload this panel has no
   *  reason to do while it sits mounted behind the modal. */
  commandSequences: readonly CommandSequence[];
  loadGitChanges: () => Promise<GitChanges | null>;
  onGitStage: (path: string) => Promise<GitActionResult>;
  onGitUnstage: (path: string) => Promise<GitActionResult>;
  onGitStageAll: () => Promise<GitActionResult>;
  onGitUnstageAll: () => Promise<GitActionResult>;
  /** Throw away one file's unstaged changes, or all of them. */
  onGitDiscard: (path: string) => Promise<GitActionResult>;
  onGitDiscardAll: () => Promise<GitActionResult>;
  onGitCommitPush: (message: string) => Promise<GitActionResult>;
  onGitCheckout: (branch: string) => Promise<GitActionResult>;
  onGitPush: () => Promise<GitActionResult>;
  onGitPull: () => Promise<GitActionResult>;
  onGitFetch: () => Promise<GitActionResult>;
  onGitDiff: (
    path: string,
    staged: boolean,
    untracked: boolean,
  ) => Promise<GitActionResult>;
  /** The repo's checkouts, for the worktree picker. */
  loadWorktrees: () => Promise<WorktreeItem[]>;
  onOpenWorktree: (path: string, mainPath: string) => void;
  onCreateWorktree: (
    branch: string,
    mode: WorktreeAddMode,
    base: string,
  ) => Promise<GitActionResult>;
  /** Try the heavy-folder copy again after it failed. */
  onRetryPreparing: () => void;
  /** Acknowledge a worktree that git refused to create. */
  onDismissWorktreeProblem: () => void;
  onCheckWorktreeRemoval: (path: string) => Promise<RemovalCheck>;
  onRemoveWorktree: (path: string, mode: WorktreeRemoveMode) => Promise<GitActionResult>;
  /** The project's folders, candidates for a subtask's write boundary. */
  loadFolderCandidates: () => Promise<string[]>;
  /** Open a scoped tab on this folder; resolves with a problem, or not. */
  onNewSubtask: (scope: SubtaskScope) => Promise<string | undefined>;
  /** Re-scope this tab (a subtask only); the agent session respawns. */
  onChangeSubtaskScope: (scope: SubtaskScope) => Promise<string | undefined>;
  /** Go to another open tab (a subtask row was clicked). */
  onActivateTab: (tabId: string) => void;
  /** Everything a file row can do to the file it names. */
  fileActions: FileActions;
  /** Goes up with each file saved in the app: git has news then. */
  fileSaves: number;
  onPickFiles: () => Promise<string[]>;
  /** Save an image pasted into the composer; returns its file path. */
  onPasteImage: (bytes: Uint8Array, mimeType: string) => Promise<string>;
  /** The project's files, for the composer's "@" menu. */
  loadProjectFiles: () => Promise<string[]>;
  /** Read an agent-owned terminal's live output. Stable identity. */
  onReadTerminal: (
    terminalId: string,
  ) => Promise<{ output: string; truncated: boolean; exited: boolean } | null>;
}

/** UI — the chat for one project: header, transcript, plan, composer. An
 *  error in it leaves the tab bar, and so the way to the other tabs. */
export function ChatPanel(props: Props) {
  return (
    <DisplayGuard what="This tab">
      <Chat {...props} />
    </DisplayGuard>
  );
}

function Chat({
  modelCatalog,
  modelProblem,
  modelCatalogs,
  modelProblems,
  discoverModels,
  tab,
  tabs,
  autoCompactThreshold,
  planLimits,
  defaultModel,
  defaultEffort,
  cachedChanges,
  onChangesLoaded,
  sidebarView,
  onSelectRightPanel,
  rightPanel,
  shells,
  extensionPanels,
  onSelectSidebarView,
  onOpenSettings,
  loadHistory,
  loadWorktreeSessions,
  loadSessionKeywords,
  onOpenSession,
  onDeleteSession,
  onNewChat,
  onNewChatOnDefaults,
  onSend,
  onDraftChange,
  onEditQueued,
  onRemoveQueued,
  onCancel,
  onSelectProvider,
  onSelectMode,
  onSelectPermission,
  onSelectModel,
  onSelectEffort,
  onApplyPendingSpec,
  onDiscardPendingSpec,
  onCompactNow,
  onDismissContextFull,
  onToggleVerbose,
  onRespondPermission,
  onAnswerQuestion,
  onRespondLink,
  rewind,
  onStopSubagent,
  onExecutePlanInFreshSession,
  onRetry,
  onSignIn,
  loadCommands,
  commandSequences,
  loadGitChanges,
  onGitStage,
  onGitUnstage,
  onGitStageAll,
  onGitUnstageAll,
  onGitDiscard,
  onGitDiscardAll,
  onGitCommitPush,
  onGitCheckout,
  onGitPush,
  onGitPull,
  onGitFetch,
  onGitDiff,
  loadWorktrees,
  onOpenWorktree,
  onCreateWorktree,
  onRetryPreparing,
  onDismissWorktreeProblem,
  onCheckWorktreeRemoval,
  onRemoveWorktree,
  loadFolderCandidates,
  onNewSubtask,
  onChangeSubtaskScope,
  onActivateTab,
  fileActions,
  fileSaves,
  onPickFiles,
  onPasteImage,
  loadProjectFiles,
  onReadTerminal,
}: Props) {
  const providerName = providerById(tab.project.provider).displayName;
  const [discoveredCommands, setDiscoveredCommands] = useState<readonly CommandInfo[]>(
    [],
  );
  const [changes, setChanges] = useState<GitChanges | null>(cachedChanges);
  const [changesRefreshKey, setChangesRefreshKey] = useState(0);
  // Every loaded answer goes to the parent's cache too, so the NEXT
  // remount of this panel has something to paint on its first frame.
  const applyChanges = (loaded: GitChanges | null) => {
    setChanges(loaded);
    onChangesLoaded(tab.project.id, loaded);
  };
  const [history, setHistory] = useState<HistoryListing>({ native: false, sessions: [] });
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);
  const sidebar = useDragWidth(270, 180, 520);
  const planPanel = useDragWidth(420, 280, 760, "left");
  const terminalPanel = useDragWidth(520, 320, 900, "left");
  const [branchPickerOpen, setBranchPickerOpen] = useState(false);
  const [worktreePickerOpen, setWorktreePickerOpen] = useState(false);
  // "edit" reopens the picker on this tab's own scope; "new" makes one.
  const [subtaskPicker, setSubtaskPicker] = useState<"new" | "edit" | null>(null);
  const [planModalOpen, setPlanModalOpen] = useState(false);
  const [diffTarget, setDiffTarget] = useState<DiffTarget | null>(null);
  const [rewindTarget, setRewindTarget] = useState<RewindTarget | null>(null);
  // How often each was asked for: asking again brings the keyboard back.
  const [findAsked, setFindAsked] = useState(0);
  const [promptAsked, setPromptAsked] = useState(0);

  const currentBranch = changes?.branches.find((b) => b.current)?.name;

  // A disabled extension takes its sidebar view with it — the column
  // simply shows nothing until another view is picked.
  const activeExtensionPanel = sidebarView?.startsWith("ext:")
    ? extensionPanels.panels.find((panel) => panelSidebarView(panel) === sidebarView)
    : undefined;

  // Which right-hand panel this project actually shows. The choice is
  // remembered per project, but a plan can go away underneath it — a new
  // chat clears one — and an empty plan panel taking a third of the
  // window is noise. So "plan" applies only where there is a plan (the
  // same rule PlanBar follows), and the panel comes back on its own when
  // the project has one again.
  // A build or a server holding one of this project's terminals — worth
  // saying on the button, because the panel it lives behind is closed.
  const shellRunning = tab.shells.some((shell) => shell.running && !shell.exit);
  const hasPlan = tab.plan.length > 0 || tab.planMarkdown !== undefined;
  const shownRightPanel = rightPanel === "plan" && !hasPlan ? null : rightPanel;

  // Worktrees are the main checkout's business: a linked worktree has no
  // siblings of its own to list, and "what is running where?" is a
  // question you ask from the root folder. A worktree tab that inherited
  // the Worktrees view — from the default, or from a project that later
  // became one — falls back to Changes rather than to an empty column.
  const isWorktreeTab = tab.project.worktreeOf !== undefined;
  const sidebarViews = isWorktreeTab ? WORKTREE_TAB_SIDEBAR_VIEWS : ALL_SIDEBAR_VIEWS;
  // Extension views are never in the builtin list — they pass through,
  // and a disabled extension's view shows an empty column instead.
  const shownSidebarView =
    sidebarView && !sidebarView.startsWith("ext:") && !sidebarViews.includes(sidebarView)
      ? "changes"
      : sidebarView;

  // These reach memoized transcript rows — never a fresh arrow per render.
  const rewindTo = useCallback(
    (message: ChatMessage) => setRewindTarget({ kind: "prompt", message }),
    [],
  );
  const undoRestore = useCallback(
    (checkpoint: string) => setRewindTarget({ kind: "undo", checkpoint }),
    [],
  );
  const closeRewind = useCallback(() => setRewindTarget(null), []);
  const showPlan = useCallback(() => onSelectRightPanel("plan"), [onSelectRightPanel]);
  const closeFind = useCallback(() => setFindAsked(0), []);
  const closeRightPanel = useCallback(
    () => onSelectRightPanel(null),
    [onSelectRightPanel],
  );
  const toggleTerminal = () =>
    onSelectRightPanel(rightPanel === "terminal" ? null : "terminal");
  const toggleSidebar = (view: SidebarView) =>
    onSelectSidebarView(shownSidebarView === view ? null : view);
  const askToFind = () => setFindAsked((n) => n + 1);
  useShortcuts({
    newChat: tab.busy ? undefined : onNewChatOnDefaults,
    find: askToFind,
    focusPrompt: () => setPromptAsked((n) => n + 1),
    showFiles: () => toggleSidebar("files"),
    showChanges: () => toggleSidebar("changes"),
    showHistory: () => toggleSidebar("history"),
    toggleTerminal,
  });
  const showAgentDiff = useCallback(
    (diff: AgentDiff) => setDiffTarget({ kind: "agent", ...diff }),
    [],
  );
  const openTouchedFile = useCallback(
    (path: string) => void fileActions.open(path),
    [fileActions],
  );

  // Bumps every time the agent runs a tool that could touch the tree.
  // Keyed on length, not the array: deltas replace the array per token
  // but only ever mutate the LAST message's text; tool rows always add
  // a message, so length is the sufficient (and cheap) dependency.
  const messageCount = tab.messages.length;
  const fileChangingTools = useMemo(
    () => countFileChangingTools(tab.messages),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [messageCount],
  );

  // What the agent said it edited — first-hand data for the Changes
  // panel, next to (not instead of) what git reports.
  const agentEdits = useMemo(
    () => agentEditedFiles(tab.messages),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [messageCount, fileChangingTools],
  );

  // Naming a sequence in Settings makes the list below out of date while
  // this panel stays mounted behind the modal. Re-merging is exact and
  // costs nothing; re-reading would put a disk scan on every keystroke
  // spent typing the sequence.
  const fallbackCommands = useMemo(
    () => withSequences(discoveredCommands, commandSequences),
    [discoveredCommands, commandSequences],
  );

  // The running agent's own list is the truth about the CLI's builtins;
  // Mota's own commands, extensions and command files come from here,
  // because the agent has never heard of them.
  const commands = useMemo(
    () => paletteCommands(tab.agentCommands, fallbackCommands),
    [tab.agentCommands, fallbackCommands],
  );

  // Stable identity: this reaches memoized transcript rows, so a fresh
  // Set every render would defeat their memo.
  const commandNameSet = useMemo(() => commandNames(commands), [commands]);

  useEffect(() => {
    let cancelled = false;
    loadCommands().then((loaded) => {
      if (!cancelled) setDiscoveredCommands(loaded);
    });
    return () => {
      cancelled = true;
    };
    // Reload when the tab's provider changes; loadCommands is stable per
    // tab. Sequences are folded in above rather than re-read here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.project.provider, tab.project.id]);

  // Reload git whenever the working tree may have moved: a turn starting
  // or ending, the running agent touching files, a git verb of our own
  // starting or finishing, a file saved in the app, or the user asking.
  // Reading git is safe mid-turn, so this stays live while the agent
  // works. Debounced, so a burst of edits costs one `git status`.
  // Loaded even with the panel closed, so the header branch stays live.
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      loadGitChanges().then((loaded) => {
        if (!cancelled) applyChanges(loaded);
      });
    }, GIT_RELOAD_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    tab.busy,
    tab.project.id,
    tab.gitVerb,
    changesRefreshKey,
    fileChangingTools,
    fileSaves,
  ]);

  // Refresh the session list whenever the history view is open: on the
  // tab going idle (a finished turn may have added or updated a
  // session), and whenever the user asks with the refresh button.
  //
  // The local listing paints first and needs no agent, so it runs even
  // mid-turn — gating the whole read on `busy` left the panel showing
  // "no saved sessions" for as long as a session took to start, which is
  // exactly when you go looking for one. Only the agent's native listing
  // waits: asking it means talking to a process already mid-prompt, and
  // it lands as a second update once the tab is idle.
  useEffect(() => {
    if (shownSidebarView !== "history") return;
    let cancelled = false;
    let refreshed = false;
    setHistoryLoading(true);
    const askAgent = tab.busy
      ? undefined
      : (merged: HistoryListing) => {
          if (cancelled) return;
          refreshed = true;
          setHistory(merged);
          setHistoryLoading(false);
        };
    loadHistory(askAgent).then((loaded) => {
      // The merged listing may already have landed — a stale local
      // paint must not overwrite it.
      if (cancelled || refreshed) return;
      setHistory(loaded);
      setHistoryLoading(false);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownSidebarView, tab.busy, tab.project.id, historyRefreshKey]);

  return (
    <main className="chat-panel">
      <div className="chat-panel__header">
        <span className="chat-panel__path" title={tab.project.path}>
          {tab.project.path}
        </span>
        {currentBranch && (
          <button
            type="button"
            className="branch-chip"
            title="Checkout a branch"
            onClick={() => setBranchPickerOpen(true)}
          >
            <GitBranch size={12} aria-hidden="true" />
            {currentBranch}
          </button>
        )}
        {tab.preparing && (
          <span
            className="worktree-preparing"
            title="Copying this worktree's dependencies and build folders into place."
          >
            Preparing…
          </span>
        )}
        {tab.preparingProblem && (
          <button
            type="button"
            className="worktree-preparing worktree-preparing--failed"
            title={`${tab.preparingProblem} — click to try again.`}
            onClick={onRetryPreparing}
          >
            Not prepared
          </button>
        )}
        {/* The new worktree has no tab to say this on yet: git is still
            checking it out, and its folder is half-written until then. */}
        {tab.creatingWorktrees && tab.creatingWorktrees.length > 0 && (
          <span
            className="worktree-preparing"
            title={`Git is checking out a worktree for ${tab.creatingWorktrees.join(
              ", ",
            )}. Its tab opens when the checkout finishes.`}
          >
            Creating…
          </span>
        )}
        {tab.worktreeProblem && (
          <button
            type="button"
            className="worktree-preparing worktree-preparing--failed"
            title={`${tab.worktreeProblem} — click to dismiss.`}
            onClick={onDismissWorktreeProblem}
          >
            Worktree failed
          </button>
        )}
        <div className="chat-panel__controls">
          {/* Only where the sidebar has no worktrees section to hold it.
              A folder tab reaches them from there instead, which keeps a
              header that shows nothing out of a crowded row — unlike the
              branch chip beside it, this button names no state. */}
          {currentBranch && isWorktreeTab && (
            <button
              type="button"
              className="branch-chip"
              title="Open or create a worktree"
              onClick={() => setWorktreePickerOpen(true)}
            >
              <GitFork size={12} aria-hidden="true" />
              Worktrees
            </button>
          )}
          <button
            type="button"
            className="new-chat-button"
            disabled={tab.busy}
            title={`New chat (${keysFor("newChat")}) — clears the screen, starts a fresh agent context, and returns the tab to your defaults`}
            onClick={onNewChatOnDefaults}
          >
            <NotePencil size={14} aria-hidden="true" />
            New chat
          </button>
          <label
            className="verbose-toggle"
            title="Verbose: show tool activity, thoughts, and status rows. Off: only the conversation."
          >
            Verbose
            <input
              type="checkbox"
              role="switch"
              aria-checked={tab.project.verbose}
              className="switch__input"
              checked={tab.project.verbose}
              onChange={(e) => onToggleVerbose(e.target.checked)}
            />
            <span className="switch" aria-hidden="true" />
          </label>
          <button
            type="button"
            className="icon-button"
            aria-label="Find in chat"
            title={`Find in chat (${keysFor("find")})`}
            onClick={askToFind}
          >
            <MagnifyingGlass size={16} />
          </button>
          <button
            type="button"
            className={`icon-button ${rightPanel === "terminal" ? "icon-button--on" : ""} ${
              shellRunning ? "icon-button--running" : ""
            }`}
            aria-label="Terminal"
            aria-pressed={rightPanel === "terminal"}
            title={
              shellRunning
                ? `Terminal (${keysFor("toggleTerminal")}) — a command is running`
                : `Terminal (${keysFor("toggleTerminal")})`
            }
            onClick={toggleTerminal}
          >
            <TerminalWindow size={16} />
          </button>
          <ProviderPicker
            value={tab.project.provider}
            disabled={tab.busy}
            onChange={onSelectProvider}
          />
        </div>
      </div>
      <div className="chat-panel__body">
        <ActivityBar
          active={shownSidebarView}
          available={sidebarViews}
          panels={extensionPanels.panels}
          onSelect={onSelectSidebarView}
          onOpenSettings={onOpenSettings}
        />
        {shownSidebarView && (
          <>
            <div style={{ width: sidebar.width }} className="changes-container">
              {shownSidebarView === "files" && (
                <FilesPanel
                  loadProjectFiles={loadProjectFiles}
                  fileActions={fileActions}
                />
              )}
              {shownSidebarView === "changes" && (
                <ChangesPanel
                  changes={changes}
                  busy={tab.busy}
                  working={tab.gitVerb ?? null}
                  notice={tab.gitNotice ?? null}
                  agentEdits={agentEdits}
                  onShowAgentDiff={showAgentDiff}
                  onStage={onGitStage}
                  onUnstage={onGitUnstage}
                  onStageAll={onGitStageAll}
                  onUnstageAll={onGitUnstageAll}
                  onDiscard={onGitDiscard}
                  onDiscardAll={onGitDiscardAll}
                  onCommitPush={onGitCommitPush}
                  onOpenBranchPicker={() => setBranchPickerOpen(true)}
                  onPush={onGitPush}
                  onPull={onGitPull}
                  onFetch={onGitFetch}
                  onRefresh={() => setChangesRefreshKey((k) => k + 1)}
                  onOpenFile={fileActions.open}
                  onShowDiff={(file, staged) =>
                    setDiffTarget({
                      kind: "git",
                      path: file.path,
                      staged,
                      untracked: file.label === "untracked",
                    })
                  }
                />
              )}
              {shownSidebarView === "worktrees" && (
                <WorktreesPanel
                  loadWorktrees={loadWorktrees}
                  loadWorktreeSessions={loadWorktreeSessions}
                  tabs={tabs}
                  currentPath={tab.project.path}
                  onOpen={onOpenWorktree}
                  onNewWorktree={() => setWorktreePickerOpen(true)}
                  onCheckRemoval={onCheckWorktreeRemoval}
                  onRemove={onRemoveWorktree}
                  onOpenSession={(item) => void onOpenSession(item)}
                  onShowAllSessions={() => onSelectSidebarView("history")}
                />
              )}
              {shownSidebarView === "subtasks" && (
                <SubtasksPanel
                  tabs={tabs}
                  currentTab={tab}
                  onActivate={onActivateTab}
                  onNewSubtask={() => setSubtaskPicker("new")}
                  onEditScope={() => setSubtaskPicker("edit")}
                />
              )}
              {shownSidebarView === "runs" && (
                <RunsPanel
                  tabs={tabs}
                  currentTabId={tab.project.id}
                  onActivate={onActivateTab}
                  onStopSubagent={onStopSubagent}
                />
              )}
              {shownSidebarView === "history" && (
                <HistoryPanel
                  sessions={history.sessions}
                  loadKeywords={loadSessionKeywords}
                  native={history.native}
                  loading={historyLoading}
                  error={history.error}
                  activeSessionId={tab.historySessionId}
                  busy={tab.busy}
                  onOpen={(item) => void onOpenSession(item)}
                  onDelete={(item) =>
                    void onDeleteSession(item).then(() =>
                      setHistory({
                        ...history,
                        sessions: history.sessions.filter((s) => s.id !== item.id),
                      }),
                    )
                  }
                  onNewChat={onNewChat}
                  onRefresh={() => setHistoryRefreshKey((k) => k + 1)}
                />
              )}
              {activeExtensionPanel && (
                <ExtensionPanel
                  key={panelSidebarView(activeExtensionPanel)}
                  panel={activeExtensionPanel}
                  panels={extensionPanels}
                />
              )}
            </div>
            <div
              className="panel-resizer"
              role="separator"
              aria-orientation="vertical"
              title="Drag to resize"
              onPointerDown={sidebar.startResize}
            />
          </>
        )}
        <div className="chat-panel__main">
          <PlanBar plan={tab.plan} planMarkdown={tab.planMarkdown} onOpen={showPlan} />
          <MessageList
            messages={tab.messages}
            busy={tab.busy}
            turnStartedAt={tab.turnStartedAt}
            sessionStage={tab.sessionStage}
            onRetry={onRetry}
            onSignIn={onSignIn}
            onOpenFile={openTouchedFile}
            onShowAgentDiff={showAgentDiff}
            onReadTerminal={onReadTerminal}
            commands={commandNameSet}
            verbose={tab.project.verbose}
            onRespondPermission={onRespondPermission}
            onAnswerQuestion={onAnswerQuestion}
            onRespondLink={onRespondLink}
            onRewind={isRunning(tab) ? undefined : rewindTo}
            onUndoRestore={isRunning(tab) ? undefined : undoRestore}
            onShowPlan={showPlan}
            provider={tab.project.provider}
            permission={tab.project.permission}
            modelCatalogs={modelCatalogs}
            modelProblems={modelProblems}
            discoverModels={discoverModels}
            onExecutePlanInFreshSession={onExecutePlanInFreshSession}
            findAsked={findAsked}
            onCloseFind={closeFind}
          />
          {tab.contextFullPercent !== undefined && (
            <ContextFullBar
              percent={tab.contextFullPercent}
              contextTokens={tab.usage?.used}
              onCompact={onCompactNow}
              onNewChat={onNewChat}
              onDismiss={onDismissContextFull}
            />
          )}
          {tab.pendingSpec && (
            <PendingSpecBar
              pending={tab.pendingSpec}
              contextTokens={tab.usage?.used}
              onApplyNow={onApplyPendingSpec}
              onDiscard={onDiscardPendingSpec}
            />
          )}
          <Composer
            modelCatalog={modelCatalog}
            modelProblem={modelProblem}
            busy={tab.busy}
            draft={tab.draft ?? ""}
            attachments={tab.draftAttachments ?? EMPTY_ATTACHMENTS}
            onDraftChange={onDraftChange}
            queued={tab.queued}
            onEditQueued={onEditQueued}
            onRemoveQueued={onRemoveQueued}
            placeholder={`Ask ${providerName} about ${tab.project.name}… (/ commands, @ files, ! terminal)`}
            commands={commands}
            provider={tab.project.provider}
            mode={tab.project.mode}
            permission={tab.project.permission}
            model={tab.project.model ?? ""}
            effort={tab.project.effort ?? ""}
            defaultModel={defaultModel}
            defaultEffort={defaultEffort}
            usage={tab.usage}
            cost={tab.cost}
            autoCompactThreshold={autoCompactThreshold}
            planLimits={planLimits}
            onSend={onSend}
            onCancel={onCancel}
            onPickFiles={onPickFiles}
            onPasteImage={onPasteImage}
            loadProjectFiles={loadProjectFiles}
            suggestShellLine={shells.suggestLine}
            onSelectMode={onSelectMode}
            onSelectPermission={onSelectPermission}
            onSelectModel={onSelectModel}
            onSelectEffort={onSelectEffort}
            pendingSpec={tab.pendingSpec}
            focusAsked={promptAsked}
          />
        </div>
        {shownRightPanel && (
          <div
            className="panel-resizer"
            role="separator"
            aria-orientation="vertical"
            title="Drag to resize"
            onPointerDown={
              shownRightPanel === "plan"
                ? planPanel.startResize
                : terminalPanel.startResize
            }
          />
        )}
        {shownRightPanel === "plan" && (
          <PlanSidePanel
            plan={tab.plan}
            planMarkdown={tab.planMarkdown}
            width={planPanel.width}
            onExpand={() => setPlanModalOpen(true)}
            onClose={closeRightPanel}
          />
        )}
        {shownRightPanel === "terminal" && (
          <TerminalPanel
            sessions={tab.shells}
            activeShellId={tab.activeShellId}
            awaitingLine={tab.pendingShellLine !== undefined}
            width={terminalPanel.width}
            fontSize={shells.fontSize}
            theme={shells.theme}
            onOpen={shells.open}
            onWrite={shells.write}
            onAcceptSuggestion={shells.acceptSuggestion}
            onResize={shells.resize}
            onSelect={shells.select}
            onClose={shells.close}
            onClosePanel={closeRightPanel}
          />
        )}
      </div>
      {planModalOpen && (
        <PlanModal
          plan={tab.plan}
          planMarkdown={tab.planMarkdown}
          onClose={() => setPlanModalOpen(false)}
        />
      )}
      {diffTarget && (
        <DiffModal
          key={
            diffTarget.kind === "git"
              ? `git:${diffTarget.path}:${diffTarget.staged}`
              : `agent:${diffTarget.path}`
          }
          path={diffTarget.path}
          source={
            diffTarget.kind === "git"
              ? {
                  kind: "git",
                  staged: diffTarget.staged,
                  load: () =>
                    onGitDiff(diffTarget.path, diffTarget.staged, diffTarget.untracked),
                }
              : { kind: "agent", edits: diffTarget.edits }
          }
          onClose={() => setDiffTarget(null)}
        />
      )}
      {rewindTarget && (
        <RewindDialog
          title={
            rewindTarget.kind === "prompt"
              ? "Rewind to before this message"
              : "Undo the restore"
          }
          checkpoint={
            rewindTarget.kind === "prompt"
              ? rewindTarget.message.turn?.checkpoint
              : rewindTarget.checkpoint
          }
          conversation={
            rewindTarget.kind === "prompt"
              ? conversationRewind(tab, rewindTarget.message)
              : "none"
          }
          loadPreview={rewind.preview}
          onConfirm={async (scope, snapshot) => {
            const problem =
              rewindTarget.kind === "prompt"
                ? await rewind.toPrompt(rewindTarget.message.id, scope, snapshot)
                : await rewind.filesTo(rewindTarget.checkpoint, snapshot ?? "");
            // Even after a problem: a restore can stop partway.
            setChangesRefreshKey((k) => k + 1);
            return problem;
          }}
          onClose={closeRewind}
        />
      )}
      {branchPickerOpen && changes && (
        <BranchPicker
          branches={changes.branches}
          onPick={async (branch) => {
            const result = await onGitCheckout(branch);
            // Re-read git BEFORE handing the outcome back: the picker
            // closes on success, and it must close onto the branch the
            // user just chose — header, tab bar and file list included.
            // The debounced background refresh is too late for that.
            if (result.ok) applyChanges(await loadGitChanges());
            return result;
          }}
          onClose={() => setBranchPickerOpen(false)}
        />
      )}
      {worktreePickerOpen && (
        <WorktreePicker
          loadWorktrees={loadWorktrees}
          branches={changes?.branches ?? []}
          currentBranch={currentBranch ?? ""}
          onOpen={onOpenWorktree}
          onCreate={onCreateWorktree}
          onCheckRemoval={onCheckWorktreeRemoval}
          onRemove={onRemoveWorktree}
          onClose={() => setWorktreePickerOpen(false)}
        />
      )}
      {subtaskPicker && (
        <SubtaskPicker
          loadFolders={loadFolderCandidates}
          presets={tab.project.boundaryPresets ?? []}
          initialScope={subtaskPicker === "edit" ? tab.project.subtask : undefined}
          onSubmit={subtaskPicker === "edit" ? onChangeSubtaskScope : onNewSubtask}
          onClose={() => setSubtaskPicker(null)}
        />
      )}
    </main>
  );
}
