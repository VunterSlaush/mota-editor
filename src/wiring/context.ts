import {
  DemoAgentCatalog,
  DemoAgentGateway,
  DemoAppBadge,
  DemoBillingStore,
  DemoBoundarySuggestions,
  DemoCheckpoints,
  DemoCommandCatalog,
  DemoExtensionHost,
  DemoFilePicker,
  DemoFolderPicker,
  DemoGit,
  DemoMcpProbe,
  DemoNotifications,
  DemoPastedImageStore,
  DemoPhoneAlerts,
  DemoProjectFiles,
  DemoProviderProbe,
  DemoRemote,
  DemoShell,
  DemoShellHistory,
  DemoTranscriptStore,
  DemoTrustPrompt,
  DemoWindow,
  DemoWorkspaceStore,
  DemoWorktreeProvisioning,
  DemoZoom,
} from "../adapters/demo/demoAdapters";
import { isTauriRuntime } from "../adapters/tauri/runtime";
import { TauriAgentCatalog } from "../adapters/tauri/tauriAgentCatalog";
import { TauriAgentGateway } from "../adapters/tauri/tauriAgentGateway";
import { TauriAppBadge } from "../adapters/tauri/tauriAppBadge";
import { TauriBillingStore } from "../adapters/tauri/tauriBillingStore";
import { TauriBoundarySuggestions } from "../adapters/tauri/tauriBoundarySuggestions";
import { TauriCheckpoints } from "../adapters/tauri/tauriCheckpoints";
import { TauriCommandCatalog } from "../adapters/tauri/tauriCommandCatalog";
import { TauriExtensionHost } from "../adapters/tauri/tauriExtensionHost";
import { TauriFilePicker } from "../adapters/tauri/tauriFilePicker";
import { TauriFolderPicker } from "../adapters/tauri/tauriFolderPicker";
import { TauriGitStatus } from "../adapters/tauri/tauriGitStatus";
import { TauriMcpProbe } from "../adapters/tauri/tauriMcpProbe";
import { TauriNotifications } from "../adapters/tauri/tauriNotifications";
import { TauriPastedImageStore } from "../adapters/tauri/tauriPastedImageStore";
import { TauriPhoneAlerts } from "../adapters/tauri/tauriPhoneAlerts";
import { TauriProjectFiles } from "../adapters/tauri/tauriProjectFiles";
import { TauriProviderProbe } from "../adapters/tauri/tauriProviderProbe";
import { TauriRemote } from "../adapters/tauri/tauriRemote";
import { TauriShell } from "../adapters/tauri/tauriShell";
import { TauriShellHistory } from "../adapters/tauri/tauriShellHistory";
import { TauriTranscriptStore } from "../adapters/tauri/tauriTranscriptStore";
import { TauriTrustPrompt } from "../adapters/tauri/tauriTrustPrompt";
import { TauriWindow } from "../adapters/tauri/tauriWindow";
import { TauriWorkspaceStore } from "../adapters/tauri/tauriWorkspaceStore";
import { TauriWorktreeProvisioning } from "../adapters/tauri/tauriWorktreeProvisioning";
import { TauriZoom } from "../adapters/tauri/tauriZoom";
import type { InsightsRange, InsightsReport } from "../core/entities/insights";
import type { AppBadgePort } from "../core/ports/appBadgePort";
import type { McpProbe } from "../core/ports/mcpProbe";
import type { ProviderProbe } from "../core/ports/providerProbe";
import type { ShellHistorySource } from "../core/ports/shellHistorySource";
import type { ShellPort } from "../core/ports/shellPort";
import type { FilePicker, PastedImageStore } from "../core/ports/workspacePort";
import type { WorktreeProvisioning } from "../core/ports/worktreeProvisioning";
import type { ZoomPort } from "../core/ports/zoomPort";
import { Store } from "../core/state/store";
import { ApplyCommandConfig } from "../core/usecases/applyCommandConfig";
import { ApplyPendingSpec, DiscardPendingSpec } from "../core/usecases/applyPendingSpec";
import { CancelSubagent } from "../core/usecases/cancelSubagent";
import { CancelTurn } from "../core/usecases/cancelTurn";
import { CloseProject } from "../core/usecases/closeProject";
import { DiscoverModels } from "../core/usecases/discoverModels";
import { EditDraft } from "../core/usecases/editDraft";
import { EditFile } from "../core/usecases/editFile";
import { ExecutePlanInFreshSession } from "../core/usecases/executePlanInFreshSession";
import { ExtensionPanels } from "../core/usecases/extensionPanels";
import { GitActions } from "../core/usecases/gitActions";
import { SessionHistory } from "../core/usecases/history";
import { ListCommands } from "../core/usecases/listCommands";
import { ListProjectFiles } from "../core/usecases/listProjectFiles";
import { ListSubagents } from "../core/usecases/listSubagents";
import { LoadBranches } from "../core/usecases/loadBranches";
import { LoadGitChanges } from "../core/usecases/loadGitChanges";
import { LoadInsights } from "../core/usecases/loadInsights";
import { ManageExtensions } from "../core/usecases/manageExtensions";
import { OpenProject } from "../core/usecases/openProject";
import { PhoneAlerts } from "../core/usecases/phoneAlerts";
import { RunPhoneCommand } from "../core/usecases/phoneCommand";
import { AnswerPhoneQuestion } from "../core/usecases/phoneQuestion";
import { QuitApp } from "../core/usecases/quitApp";
import { RemoteControl } from "../core/usecases/remoteControl";
import { ReorderTabs } from "../core/usecases/reorderTabs";
import { ReportedWorkspaceStore } from "../core/usecases/reportedSaves";
import { RespondLink } from "../core/usecases/respondLink";
import { RespondPermission, RespondQuestion } from "../core/usecases/respondPermission";
import { RestoreWorkspace } from "../core/usecases/restoreWorkspace";
import { Rewind } from "../core/usecases/rewind";
import { RunExtensionCommand } from "../core/usecases/runExtensionCommand";
import { ScopeMcpServer } from "../core/usecases/scopeMcpServer";
import { ScopeWorktreeProvisioning } from "../core/usecases/scopeWorktreeProvisioning";
import { SendPrompt } from "../core/usecases/sendPrompt";
import { SessionStatus } from "../core/usecases/sessionStatus";
import { Shells } from "../core/usecases/shells";
import { StartNewChatOnDefaults } from "../core/usecases/startNewChatOnDefaults";
import { Subtasks } from "../core/usecases/subtasks";
import {
  SelectEffort,
  SelectMode,
  SelectModel,
  SelectPermission,
  SelectProvider,
  SelectVerbose,
  SwitchTab,
  UpdateSettings,
} from "../core/usecases/switchTab";
import { RecolorTab, RenameTab } from "../core/usecases/tabIdentity";
import { WaitingAlerts } from "../core/usecases/waitingAlerts";
import { RemoveWorktree, Worktrees } from "../core/usecases/worktrees";

/**
 * Composition root — the one place where concrete adapters are chosen and
 * wired into use cases (Uncle Bob's `Context` from the Clean Code case
 * study). Everything inward of here sees interfaces only.
 */
export interface AppContext {
  readonly store: Store;
  readonly restoreWorkspace: RestoreWorkspace;
  readonly openProject: OpenProject;
  readonly closeProject: CloseProject;
  /** The user has read what is wrong with the app itself. */
  readonly dismissTrouble: () => void;
  /** Guards the window's close button while a tab is still working. */
  readonly quitApp: QuitApp;
  readonly switchTab: SwitchTab;
  readonly reorderTabs: ReorderTabs;
  readonly renameTab: RenameTab;
  readonly recolorTab: RecolorTab;
  readonly selectProvider: SelectProvider;
  readonly selectMode: SelectMode;
  readonly selectPermission: SelectPermission;
  readonly selectModel: SelectModel;
  readonly selectEffort: SelectEffort;
  readonly applyPendingSpec: ApplyPendingSpec;
  readonly discardPendingSpec: DiscardPendingSpec;
  readonly selectVerbose: SelectVerbose;
  readonly scopeMcpServer: ScopeMcpServer;
  readonly scopeWorktreeProvisioning: ScopeWorktreeProvisioning;
  readonly loadGitChanges: LoadGitChanges;
  readonly loadBranches: LoadBranches;
  readonly gitActions: GitActions;
  readonly worktrees: Worktrees;
  /** Scoped tabs on a folder already open: create one, re-scope one. */
  readonly subtasks: Subtasks;
  /** Exposed for the settings panel, which asks what a copy would cost. */
  readonly worktreeProvisioning: WorktreeProvisioning;
  readonly removeWorktree: RemoveWorktree;
  readonly sessionHistory: SessionHistory;
  /** The New chat button: a fresh conversation on the app's defaults. */
  readonly startNewChatOnDefaults: StartNewChatOnDefaults;
  readonly updateSettings: UpdateSettings;
  readonly sendPrompt: SendPrompt;
  readonly editDraft: EditDraft;
  readonly cancelTurn: CancelTurn;
  readonly respondPermission: RespondPermission;
  readonly respondQuestion: RespondQuestion;
  readonly respondLink: RespondLink;
  readonly cancelSubagent: CancelSubagent;
  /** Back to before a prompt: files, conversation, or both. */
  readonly rewind: Rewind;
  /** Hands a plan card's plan to a fresh session on a model the user picks. */
  readonly executePlanInFreshSession: ExecutePlanInFreshSession;
  readonly listCommands: ListCommands;
  readonly listSubagents: ListSubagents;
  readonly listProjectFiles: ListProjectFiles;
  readonly editFile: EditFile;
  /** Installed extensions: list, enable (native consent), disable, log. */
  readonly manageExtensions: ManageExtensions;
  /** Extension sidebar panels: load the view, route interactions. */
  readonly extensionPanels: ExtensionPanels;
  /** The user's terminals — the panel opens, feeds, and closes them. */
  readonly shells: Shells;
  /** Historical usage report for the settings Insights section. */
  readonly loadInsights: (range: InsightsRange) => Promise<InsightsReport>;
  /** Paired phones: a second view of the same tabs. */
  readonly remoteControl: RemoteControl;
  /** What those phones are told while their app is closed (ADR-0032). */
  readonly phoneAlerts: PhoneAlerts;
  readonly waitingAlerts: WaitingAlerts;
  /** Another window, where this computer is the remote (ADR-0031). */
  readonly openOtherComputers: () => Promise<void>;
  readonly discoverModels: DiscoverModels;
  readonly providerProbe: ProviderProbe;
  /** Measures what an MCP server's tools cost on every request. */
  readonly mcpProbe: McpProbe;
  readonly filePicker: FilePicker;
  readonly pastedImages: PastedImageStore;
  /** Live output of an agent-owned terminal, for the tool-call cards. */
  readonly readTerminalOutput: (
    tabId: string,
    terminalId: string,
  ) => Promise<{ output: string; truncated: boolean; exited: boolean } | null>;
  /** Scales the whole interface, driven by the Ctrl+= / Ctrl+- keys. */
  readonly zoom: ZoomPort;
  /** The app's own icon in the OS: taskbar, dock, launcher. */
  readonly appBadge: AppBadgePort;
  /** Ids for things the UI creates, e.g. a new MCP server row. */
  readonly newId: () => string;
  /** False when the UI is opened in a plain browser tab (no backend). */
  readonly runningInTauri: boolean;
}

export function createAppContext(): AppContext {
  const store = new Store();
  const inTauri = isTauriRuntime();
  const agentGateway = inTauri ? new TauriAgentGateway() : new DemoAgentGateway();
  const workspaceStore = new ReportedWorkspaceStore(
    store,
    inTauri ? new TauriWorkspaceStore() : new DemoWorkspaceStore(),
  );
  const folderPicker = inTauri ? new TauriFolderPicker() : new DemoFolderPicker();
  const filePicker = inTauri ? new TauriFilePicker() : new DemoFilePicker();
  const commandCatalog = inTauri ? new TauriCommandCatalog() : new DemoCommandCatalog();
  const agentCatalog = inTauri ? new TauriAgentCatalog() : new DemoAgentCatalog();
  const gitPort = inTauri ? new TauriGitStatus() : new DemoGit();
  const projectFiles = inTauri ? new TauriProjectFiles() : new DemoProjectFiles();
  const transcriptStore = inTauri
    ? new TauriTranscriptStore()
    : new DemoTranscriptStore();
  const billingStore = inTauri ? new TauriBillingStore() : new DemoBillingStore();
  const mcpProbe = inTauri ? new TauriMcpProbe() : new DemoMcpProbe();
  const notifications = inTauri ? new TauriNotifications() : new DemoNotifications();
  const shellPort: ShellPort = inTauri ? new TauriShell() : new DemoShell();
  const shellHistory: ShellHistorySource = inTauri
    ? new TauriShellHistory()
    : new DemoShellHistory();
  const worktreeProvisioning = inTauri
    ? new TauriWorktreeProvisioning()
    : new DemoWorktreeProvisioning();
  const extensionHost = inTauri ? new TauriExtensionHost() : new DemoExtensionHost();
  const windowPort = inTauri ? new TauriWindow() : new DemoWindow();
  const checkpoints = inTauri ? new TauriCheckpoints() : new DemoCheckpoints();
  const newId = () => crypto.randomUUID();

  // Session-level events (warm-up stages, agent mode switches) arrive
  // outside turns; registering the listener is the whole job.
  new SessionStatus(store, agentGateway);

  // Shared: the settings a slash command applies are the same use cases
  // the toolbar drives, so both routes persist and restart identically.
  // Removing a worktree closes its tab, and closing a tab is exactly
  // what CloseProject does — so it is shared rather than reimplemented.
  const closeProject = new CloseProject(store, agentGateway, workspaceStore, shellPort);
  // Shared for the same reason: the History panel opens a worktree's
  // session by opening that worktree's tab, which is Worktrees' verb.
  const worktrees = new Worktrees(
    store,
    gitPort,
    workspaceStore,
    agentGateway,
    newId,
    worktreeProvisioning,
  );
  const selectMode = new SelectMode(store, workspaceStore);
  const selectPermission = new SelectPermission(store, workspaceStore);
  const selectEffort = new SelectEffort(store, workspaceStore, agentGateway);
  const selectModel = new SelectModel(store, workspaceStore, agentGateway);

  // Extension commands route out of SendPrompt, and a command's
  // `startTurn` action routes back in — the knot is tied here, where
  // both ends exist.
  const runExtensionCommand = new RunExtensionCommand(
    store,
    extensionHost,
    notifications,
  );
  const listSubagents = new ListSubagents(store, agentCatalog);
  const sendPrompt = new SendPrompt(
    store,
    agentGateway,
    workspaceStore,
    transcriptStore,
    notifications,
    new ApplyCommandConfig(
      store,
      selectMode,
      selectPermission,
      selectEffort,
      selectModel,
    ),
    newId,
    runExtensionCommand,
    listSubagents,
    checkpoints,
  );
  runExtensionCommand.connectTurnStarter((tabId, prompt) =>
    sendPrompt.execute(tabId, prompt),
  );

  const providerProbe = inTauri ? new TauriProviderProbe() : new DemoProviderProbe();

  // Shared: what the screen drives is what a paired phone drives.
  const cancelTurn = new CancelTurn(store, agentGateway, (tabId) =>
    sendPrompt.saveTranscript(tabId),
  );
  const respondPermission = new RespondPermission(store, agentGateway, workspaceStore);
  const respondQuestion = new RespondQuestion(store, agentGateway);
  const respondLink = new RespondLink(store, agentGateway);
  const updateSettings = new UpdateSettings(store, workspaceStore);
  const listProjectFiles = new ListProjectFiles(store, projectFiles);
  const listCommands = new ListCommands(store, commandCatalog);
  const remote = inTauri ? new TauriRemote() : new DemoRemote();
  const openProject = new OpenProject(
    store,
    folderPicker,
    workspaceStore,
    agentGateway,
    newId,
    gitPort,
    inTauri ? new TauriTrustPrompt() : new DemoTrustPrompt(),
  );
  const phoneAlerts = new PhoneAlerts(
    store,
    inTauri ? new TauriPhoneAlerts() : new DemoPhoneAlerts(),
    updateSettings,
    () => `mota-${crypto.randomUUID().replaceAll("-", "")}`,
  );
  const phoneActions = {
    sendPrompt,
    cancelTurn,
    respondPermission,
    respondQuestion,
    respondLink,
    openProject,
    alerts: phoneAlerts,
  };
  return {
    store,
    discoverModels: new DiscoverModels(store, providerProbe),
    restoreWorkspace: new RestoreWorkspace(
      store,
      workspaceStore,
      agentGateway,
      transcriptStore,
    ),
    openProject,
    closeProject,
    dismissTrouble: () =>
      store.dispatch({ type: "app/troubleChanged", trouble: undefined }),
    quitApp: new QuitApp(store, windowPort),
    switchTab: new SwitchTab(store, workspaceStore),
    reorderTabs: new ReorderTabs(store, workspaceStore),
    selectProvider: new SelectProvider(store, workspaceStore, agentGateway),
    selectMode,
    selectPermission,
    selectModel,
    applyPendingSpec: new ApplyPendingSpec(store, workspaceStore, agentGateway),
    discardPendingSpec: new DiscardPendingSpec(store),
    selectEffort,
    selectVerbose: new SelectVerbose(store, workspaceStore),
    renameTab: new RenameTab(store, workspaceStore),
    recolorTab: new RecolorTab(store, workspaceStore),
    scopeMcpServer: new ScopeMcpServer(store, workspaceStore, agentGateway),
    scopeWorktreeProvisioning: new ScopeWorktreeProvisioning(store, workspaceStore),
    loadGitChanges: new LoadGitChanges(store, gitPort),
    loadBranches: new LoadBranches(store, gitPort),
    gitActions: new GitActions(store, gitPort),
    worktrees,
    subtasks: new Subtasks(
      store,
      workspaceStore,
      agentGateway,
      newId,
      worktreeProvisioning,
      inTauri ? new TauriBoundarySuggestions() : new DemoBoundarySuggestions(),
    ),
    worktreeProvisioning,
    removeWorktree: new RemoveWorktree(
      store,
      gitPort,
      worktreeProvisioning,
      closeProject,
    ),
    sendPrompt,
    editDraft: new EditDraft(store),
    cancelTurn,
    respondPermission,
    respondQuestion,
    respondLink,
    cancelSubagent: new CancelSubagent(store, agentGateway),
    rewind: new Rewind(store, agentGateway, checkpoints, (tabId) =>
      sendPrompt.saveTranscript(tabId),
    ),
    // Same knot as the extension turn starter above: the handoff needs a
    // turn started, and SendPrompt exists by here.
    executePlanInFreshSession: new ExecutePlanInFreshSession(
      store,
      agentGateway,
      workspaceStore,
      (tabId, prompt) => sendPrompt.execute(tabId, prompt),
    ),
    listCommands,
    listSubagents,
    listProjectFiles,
    editFile: new EditFile(store, projectFiles),
    manageExtensions: new ManageExtensions(store, extensionHost, notifications),
    extensionPanels: new ExtensionPanels(extensionHost),
    shells: new Shells(store, shellPort, shellHistory),
    loadInsights: (range) =>
      new LoadInsights(store, transcriptStore, billingStore).execute(range),
    sessionHistory: new SessionHistory(store, transcriptStore, agentGateway, worktrees),
    startNewChatOnDefaults: new StartNewChatOnDefaults(
      store,
      agentGateway,
      workspaceStore,
    ),
    updateSettings,
    openOtherComputers: () => windowPort.openOtherComputers(),
    remoteControl: new RemoteControl(
      store,
      remote,
      new RunPhoneCommand(store, phoneActions, remote),
      new AnswerPhoneQuestion(
        store,
        { files: listProjectFiles, commands: listCommands },
        remote,
      ),
      updateSettings,
    ),
    phoneAlerts,
    waitingAlerts: new WaitingAlerts(store, notifications),
    providerProbe,
    mcpProbe,
    filePicker,
    pastedImages: inTauri ? new TauriPastedImageStore() : new DemoPastedImageStore(),
    readTerminalOutput: (tabId, terminalId) =>
      agentGateway.readTerminalOutput(tabId, terminalId),
    zoom: inTauri ? new TauriZoom() : new DemoZoom(),
    appBadge: inTauri ? new TauriAppBadge() : new DemoAppBadge(),
    newId,
    runningInTauri: inTauri,
  };
}
