import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type AppBadge, appBadge, sameBadge } from "../core/entities/appBadge";
import type { ExtensionPanelRef } from "../core/entities/extension";
import { extensionPanels as panelsOfExtensions } from "../core/entities/extension";
import type { PanelView } from "../core/entities/extensionPanels";
import { tabLabel } from "../core/entities/project";
import type { ProviderId } from "../core/entities/provider";
import { isShellLine, shellCommand } from "../core/entities/shellLine";
import { tabShortcutIndex } from "../core/entities/tabShortcut";
import { themeById } from "../core/entities/theme";
import { UPDATE_EXTENSIONS_COMMAND } from "../core/entities/updateExtensionsGuide";
import { applyZoomIntent, zoomFactor, zoomIntent } from "../core/entities/zoom";
import type { ShellSize } from "../core/ports/shellPort";
import { activeTab } from "../core/state/appState";
import type { FreshSessionSpec } from "../core/usecases/executePlanInFreshSession";
import type { GitChanges } from "../core/usecases/loadGitChanges";
import type { QuitCost } from "../core/usecases/quitApp";
import type { RewindScope } from "../core/usecases/rewind";
import type { OpenShellRequest } from "../core/usecases/shells";
import type { AppContext } from "../wiring/context";
import type { SidebarView } from "./components/ActivityBar";
import type { RewindView, RightPanel, ShellsView } from "./components/ChatPanel";
import { ChatPanel } from "./components/ChatPanel";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { EmptyState } from "./components/EmptyState";
import type { ExtensionPanelsView } from "./components/ExtensionPanel";
import { SettingsModal, type SettingsSection } from "./components/SettingsModal";
import { TabBar } from "./components/TabBar";
import { TooltipLayer } from "./components/TooltipLayer";
import { useAppState } from "./useAppState";
import { useFileWindow } from "./useFileWindow";
import { useShortcuts } from "./useShortcuts";

/**
 * UI — the application shell: tab bar on top, active project's chat below.
 * Humble view: renders state and forwards intents to use cases; no logic.
 */
export function App({ context }: { context: AppContext }) {
  const state = useAppState(context.store);
  const tab = activeTab(state);
  // Which panels each project shows. Above ChatPanel, which is keyed by
  // project id and so remounts with empty state on every tab switch — a
  // terminal must still be showing when you come back to the project you
  // left it open on, and must NOT be showing on a project you never
  // opened one on.
  //
  // Not persisted: a panel is where you left it this session, and a
  // fresh start opens on Changes with nothing on the right.
  const [sidebarViews, setSidebarViews] = useState<
    Readonly<Record<string, SidebarView | null>>
  >({});
  const [rightPanels, setRightPanels] = useState<Readonly<Record<string, RightPanel>>>(
    {},
  );
  // The section settings are open on, or null while they are closed.
  const [settingsAt, setSettingsAt] = useState<SettingsSection | null>(null);
  const settingsOpen = settingsAt !== null;
  // The tab a close is waiting on an answer about, and what a quit would
  // cost. Null in both cases means nothing was asked.
  const [closingTabId, setClosingTabId] = useState<string | null>(null);
  const [quitCost, setQuitCost] = useState<QuitCost | null>(null);
  const [supportsCow, setSupportsCow] = useState<boolean | null>(null);
  // Last-known git changes per project. ChatPanel remounts on every tab
  // switch (it is keyed by project id), so its own state starts empty;
  // seeding from here lets the sidebar paint the previous answer on the
  // first frame instead of blinking while git is asked again. A ref, not
  // state: a cache write must not re-render the app.
  const gitChangesCache = useRef(new Map<string, GitChanges>());
  // The same trick for extension panels, keyed by panel AND project (a
  // panel is handed the tab's context, so its answer may be per-project).
  // Without this, every tab switch asks the extension again — a visible
  // reload, and for a panel that talks to the network, a wasted call.
  const panelViewCache = useRef(new Map<string, PanelView>());
  const projectPath = tab?.project.path ?? "";
  const catalogProvider = tab?.project.provider;
  useEffect(() => {
    if (catalogProvider)
      void context.discoverModels.execute(catalogProvider, projectPath);
  }, [context, catalogProvider, projectPath]);
  useEffect(() => {
    if (settingsOpen)
      void context.discoverModels.execute(state.settings.defaultProvider, projectPath);
  }, [context, settingsOpen, state.settings.defaultProvider, projectPath]);
  // Undefined once the tab is gone, so a tab that closes another way
  // takes its own question with it.
  const closingTab = closingTabId
    ? state.tabs.find((t) => t.project.id === closingTabId)
    : undefined;

  // Asked once per project, and only lazily: the probe writes a file to
  // find out, so it is not something to do on every settings render.
  useEffect(() => {
    if (!settingsOpen || !projectPath) return;
    let cancelled = false;
    context.worktreeProvisioning
      .supportsCow(projectPath)
      .then((can) => {
        if (!cancelled) setSupportsCow(can);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [context, settingsOpen, projectPath]);

  // Extensions load once at startup and again when settings open (the
  // Reload button covers mid-session installs). The list drives the
  // command palette and MCP merge, so it must exist before settings do.
  useEffect(() => {
    void context.manageExtensions.load();
  }, [context]);
  useEffect(() => {
    if (settingsOpen) void context.manageExtensions.load();
  }, [context, settingsOpen]);

  // The theme is a document-level attribute: the CSS palettes hang off
  // `[data-theme]`, so one line here restyles everything at once.
  useEffect(() => {
    document.documentElement.dataset.theme = themeById(state.settings.theme).id;
  }, [state.settings.theme]);

  // Zoom is the webview's own, not a CSS trick, so it survives every
  // fixed position and hairline border the layout leans on.
  const zoomLevel = state.settings.zoomLevel;
  useEffect(() => {
    void context.zoom.apply(zoomFactor(zoomLevel)).catch(() => undefined);
  }, [context, zoomLevel]);

  // Every tab's branch, so the strip can say it before you have been in
  // that project — a restored workspace otherwise knows only the branch
  // of whichever tab you happen to click. Re-read when the set of tabs
  // changes (a project opened, a worktree added), not on every state
  // change: it is one git call per project, and one is enough.
  const tabIds = state.tabs.map((t) => t.project.id).join("\u0000");
  useEffect(() => {
    void context.loadBranches.execute();
  }, [context, tabIds]);

  // The taskbar/dock badge — the tab dots, said once for the whole app
  // so a minimised window can still get your attention. Pushed only when
  // the badge actually changes: every keystroke of a streaming turn
  // dispatches, and none of them alter what the icon should say.
  const badge = useMemo(() => appBadge(state.tabs), [state.tabs]);
  const shownBadge = useRef<AppBadge | null>(null);
  useEffect(() => {
    if (sameBadge(shownBadge.current, badge)) return;
    shownBadge.current = badge;
    void context.appBadge.show(badge);
  }, [context, badge]);

  // The window's close button, from now on, comes here first. Whether it
  // is allowed through is the use case's call — this only paints the
  // question when the answer is "ask".
  useEffect(() => {
    context.quitApp.guard(setQuitCost);
    return () => context.quitApp.stopGuarding();
  }, [context]);

  // Ctrl+1…Ctrl+8 jump to a tab by position. Capture phase on the
  // window, and the event stops there: a focused terminal reads several
  // of these as control characters, and Ctrl+3 must switch tabs rather
  // than also sending ESC to the shell. The listener never re-registers
  // — which tab a digit means is the use case's to answer, read fresh
  // from the store on each press.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const index = tabShortcutIndex(e);
      if (index === null) return;
      e.preventDefault();
      e.stopPropagation();
      void context.switchTab.byIndex(index);
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [context]);

  // Ctrl+= / Ctrl+- / Ctrl+0, wherever the caret is: zoom belongs to the
  // window, so a composer with focus must not swallow it.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const intent = zoomIntent(e);
      if (!intent) return;
      e.preventDefault();
      const next = applyZoomIntent(zoomLevel, intent);
      if (next !== zoomLevel) void context.updateSettings.execute({ zoomLevel: next });
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [context, zoomLevel]);

  // Stable identity: the settings screen loads commands from an effect,
  // and a fresh closure every render would re-run it forever.
  const loadCommandsFor = useCallback(
    (provider: ProviderId) => context.listCommands.forProvider(projectPath, provider),
    [context, projectPath],
  );
  const loadSubagentsFor = useCallback(
    (provider: ProviderId) => context.listSubagents.forProvider(projectPath, provider),
    [context, projectPath],
  );
  const discoverModels = useCallback(
    (provider: ProviderId) => context.discoverModels.execute(provider, projectPath),
    [context, projectPath],
  );
  const probeProvider = useCallback(
    (provider: ProviderId) => context.discoverModels.recheck(provider, projectPath),
    [context, projectPath],
  );
  const signInProvider = useCallback(
    (provider: ProviderId) => context.providerProbe.signIn(provider),
    [context],
  );
  const loadFolders = useCallback(
    () => context.worktreeProvisioning.folderCandidates(projectPath),
    [context, projectPath],
  );
  // Stable identities: these reach memoized transcript rows (ApprovalCard)
  // and a document-level keydown effect; fresh arrows every render would
  // defeat the memo / re-register the listener on every streamed token.
  const activeProjectId = tab?.project.id ?? "";
  // `null` is a real choice for the sidebar (closed), so the project
  // that has never been touched is the one whose id is ABSENT from the
  // map — not the one reading null.
  const sidebarView =
    activeProjectId in sidebarViews ? sidebarViews[activeProjectId] : "changes";
  const rightPanel = rightPanels[activeProjectId] ?? null;
  const selectSidebarView = useCallback(
    (view: SidebarView | null) => {
      if (!activeProjectId) return;
      setSidebarViews((all) => ({ ...all, [activeProjectId]: view }));
    },
    [activeProjectId],
  );
  const selectRightPanel = useCallback(
    (panel: RightPanel) => {
      if (!activeProjectId) return;
      setRightPanels((all) => ({ ...all, [activeProjectId]: panel }));
    },
    [activeProjectId],
  );
  // Stable for a third reason: both the Files panel and the composer's "@"
  // menu fetch this from an effect, and a fresh arrow every render would
  // have them re-listing the whole project on every keystroke.
  const loadProjectFiles = useCallback(
    () => context.listProjectFiles.execute(activeProjectId),
    [context, activeProjectId],
  );
  // Its actions are bound once per project rather than per render: the
  // chat memoizes a callback on them.
  const fileWindow = useFileWindow(context.editFile, projectPath);
  const respondPermission = useCallback(
    (requestId: string, optionId: string) =>
      void context.respondPermission.execute(activeProjectId, requestId, optionId),
    [context, activeProjectId],
  );
  const answerQuestion = useCallback(
    (requestId: string, answers: Record<string, string>) =>
      void context.respondQuestion.execute(activeProjectId, requestId, answers),
    [context, activeProjectId],
  );
  const respondLink = useCallback(
    (requestId: string, action: "accept" | "decline") =>
      void context.respondLink.execute(activeProjectId, requestId, action),
    [context, activeProjectId],
  );
  const rewind: RewindView = useMemo(
    () => ({
      preview: (checkpoint: string) =>
        context.rewind.previewFiles(activeProjectId, checkpoint),
      toPrompt: (messageId: string, scope: RewindScope, snapshot?: string) =>
        context.rewind.toPrompt(activeProjectId, messageId, scope, snapshot),
      filesTo: (checkpoint: string, snapshot: string) =>
        context.rewind.filesTo(activeProjectId, checkpoint, snapshot),
    }),
    [context, activeProjectId],
  );
  const executePlanInFreshSession = useCallback(
    (spec: FreshSessionSpec) =>
      void context.executePlanInFreshSession.execute(activeProjectId, spec),
    [context, activeProjectId],
  );
  const retryLast = useCallback(
    () => void context.sendPrompt.retryLast(activeProjectId),
    [context, activeProjectId],
  );
  const activeProvider = tab?.project.provider;
  const signInActiveProvider = useCallback(
    () => void (activeProvider && context.providerProbe.signIn(activeProvider)),
    [context, activeProvider],
  );
  const readTerminal = useCallback(
    (terminalId: string) => context.readTerminalOutput(activeProjectId, terminalId),
    [context, activeProjectId],
  );
  const remoteActions = useMemo(
    () => ({
      turnOn: () => void context.remoteControl.turnOn(),
      turnOff: () => void context.remoteControl.turnOff(),
      showCode: () => context.remoteControl.showCode(),
      hideCode: () => void context.remoteControl.hideCode(),
      forget: (phoneId: string) => void context.remoteControl.forget(phoneId),
      openOtherComputers: () => context.openOtherComputers(),
      turnAlertsOn: () => void context.phoneAlerts.turnOn(),
      turnAlertsOff: () => void context.phoneAlerts.turnOff(),
    }),
    [context],
  );
  const askingPhone = state.remote.asking[0];
  const closeSettings = useCallback(() => setSettingsAt(null), []);
  const requestCloseTab = useCallback(
    (tabId: string) => {
      if (context.closeProject.needsConfirmation(tabId)) setClosingTabId(tabId);
      else void context.closeProject.execute(tabId);
    },
    [context],
  );
  const cancelCloseTab = useCallback(() => setClosingTabId(null), []);
  const cancelQuit = useCallback(() => setQuitCost(null), []);
  useShortcuts({
    openFolder: () => void context.openProject.execute(),
    closeTab: tab ? () => requestCloseTab(tab.project.id) : undefined,
    nextTab: () => void context.switchTab.step("next"),
    previousTab: () => void context.switchTab.step("previous"),
    openSettings: () => setSettingsAt("defaults"),
  });

  // Stable identity: these reach a component that creates and holds live
  // xterm instances in effects, and a fresh object every render would
  // tear the terminal down and rebuild it on every streamed token.
  const { terminalFontSize, theme } = state.settings;
  const shells: ShellsView = useMemo(
    () => ({
      fontSize: terminalFontSize,
      theme,
      open: (request: OpenShellRequest) => context.shells.open(activeProjectId, request),
      write: (sessionId: string, data: string) => context.shells.write(sessionId, data),
      acceptSuggestion: (sessionId: string) => context.shells.acceptSuggestion(sessionId),
      resize: (sessionId: string, size: ShellSize) =>
        context.shells.resize(sessionId, size),
      select: (sessionId: string) => context.shells.select(activeProjectId, sessionId),
      close: (sessionId: string) => void context.shells.close(activeProjectId, sessionId),
      suggestLine: (prefix: string) => context.shells.suggestFor(prefix),
    }),
    [context, activeProjectId, terminalFontSize, theme],
  );

  // Panels re-derive only when the extension list changes; the bundle
  // re-binds to whichever project is active, like every other intent.
  const panelRefs = useMemo(
    () => panelsOfExtensions(state.extensions),
    [state.extensions],
  );
  const extensionPanelsView: ExtensionPanelsView = useMemo(
    () => ({
      panels: panelRefs,
      cached: (panel) =>
        panelViewCache.current.get(panelCacheKey(panel, activeProjectId)) ?? null,
      remember: (panel, view) =>
        panelViewCache.current.set(panelCacheKey(panel, activeProjectId), view),
      load: (panel) => context.extensionPanels.load(panel, activeProjectId, projectPath),
      action: (panel, request) =>
        context.extensionPanels.action(panel, request, activeProjectId, projectPath),
      subscribe: (panel, onChanged) =>
        context.extensionPanels.onPanelChanged((extensionId, panelId) => {
          const mine =
            extensionId === panel.extensionId &&
            (panelId === undefined || panelId === panel.panelId);
          if (mine) onChanged();
        }),
    }),
    [context, panelRefs, activeProjectId, projectPath],
  );

  return (
    <div className="app">
      {!context.runningInTauri && (
        <div className="env-banner">
          Browser preview — you're driving a simulated demo agent. For real projects and
          agents, run <code>npm run tauri dev</code> and use the Mota Editor window it
          opens.
        </div>
      )}
      {state.trouble && (
        <div className="env-banner" role="alert">
          {state.trouble}
          <button type="button" onClick={context.dismissTrouble}>
            Dismiss
          </button>
        </div>
      )}
      <TabBar
        tabs={state.tabs}
        activeTabId={state.activeTabId}
        onSelect={(tabId) => void context.switchTab.execute(tabId)}
        onClose={requestCloseTab}
        onReorder={(tabId, toIndex) => void context.reorderTabs.execute(tabId, toIndex)}
        onOpenProject={() => void context.openProject.execute()}
        onRename={(tabId, label) => void context.renameTab.execute(tabId, label)}
        onRecolor={(tabId, color) => void context.recolorTab.execute(tabId, color)}
        remote={state.remote}
        onOpenRemote={() => setSettingsAt("remote")}
      />
      {tab ? (
        <ChatPanel
          key={tab.project.id}
          tab={tab}
          tabs={state.tabs}
          autoCompactThreshold={state.settings.autoCompactThreshold}
          planLimits={state.planLimits[tab.project.provider]}
          defaultModel={state.settings.defaultModel[tab.project.provider] ?? ""}
          defaultEffort={state.settings.defaultEffort[tab.project.provider] ?? ""}
          cachedChanges={gitChangesCache.current.get(tab.project.id) ?? null}
          onChangesLoaded={(projectId, changes) => {
            if (changes) gitChangesCache.current.set(projectId, changes);
            else gitChangesCache.current.delete(projectId);
          }}
          sidebarView={sidebarView}
          onSelectSidebarView={selectSidebarView}
          extensionPanels={extensionPanelsView}
          rightPanel={rightPanel}
          onSelectRightPanel={selectRightPanel}
          shells={shells}
          onOpenSettings={() => setSettingsAt("defaults")}
          loadHistory={(onRefresh) =>
            context.sessionHistory.list(tab.project.id, onRefresh)
          }
          loadWorktreeSessions={() =>
            context.sessionHistory.listWorktreeSessions(tab.project.id)
          }
          loadSessionKeywords={() => context.sessionHistory.keywords(tab.project.id)}
          onOpenSession={(item) => context.sessionHistory.open(tab.project.id, item)}
          onDeleteSession={(item) => context.sessionHistory.remove(tab.project.id, item)}
          onNewChat={() => context.sessionHistory.startNew(tab.project.id)}
          onNewChatOnDefaults={() =>
            void context.startNewChatOnDefaults.execute(tab.project.id)
          }
          onSend={(prompt, attachments) => {
            // A "!" line was never meant for the agent: it runs in this
            // project's own terminal, which is also where its output
            // belongs — so show the panel on the way.
            if (isShellLine(prompt)) {
              selectRightPanel("terminal");
              context.shells.runLine(tab.project.id, shellCommand(prompt));
              return;
            }
            void context.sendPrompt.execute(tab.project.id, prompt, attachments);
          }}
          onDraftChange={(draft, attachments) =>
            context.editDraft.execute(tab.project.id, draft, attachments)
          }
          onEditQueued={(index) => context.editDraft.takeBack(tab.project.id, index)}
          onRemoveQueued={(index) =>
            context.sendPrompt.removeQueued(tab.project.id, index)
          }
          onCancel={() => void context.cancelTurn.execute(tab.project.id)}
          onSelectProvider={(provider) =>
            void context.selectProvider.execute(tab.project.id, provider)
          }
          onSelectMode={(mode) => void context.selectMode.execute(tab.project.id, mode)}
          onSelectPermission={(permission) =>
            void context.selectPermission.execute(tab.project.id, permission)
          }
          onSelectModel={(model) =>
            void context.selectModel.execute(tab.project.id, model)
          }
          onSelectEffort={(effort) =>
            void context.selectEffort.execute(tab.project.id, effort)
          }
          onApplyPendingSpec={() => void context.applyPendingSpec.execute(tab.project.id)}
          onDiscardPendingSpec={() => context.discardPendingSpec.execute(tab.project.id)}
          onCompactNow={() => void context.sendPrompt.compactNow(tab.project.id)}
          onDismissContextFull={() =>
            context.sendPrompt.dismissContextFull(tab.project.id)
          }
          onToggleVerbose={(verbose) =>
            void context.selectVerbose.execute(tab.project.id, verbose)
          }
          loadGitChanges={() => context.loadGitChanges.execute(tab.project.id)}
          onGitStage={(path) => context.gitActions.stage(tab.project.id, path)}
          onGitUnstage={(path) => context.gitActions.unstage(tab.project.id, path)}
          onGitStageAll={() => context.gitActions.stageAll(tab.project.id)}
          onGitUnstageAll={() => context.gitActions.unstageAll(tab.project.id)}
          onGitDiscard={(path) => context.gitActions.discard(tab.project.id, path)}
          onGitDiscardAll={() => context.gitActions.discardAll(tab.project.id)}
          onGitCommitPush={(message) =>
            context.gitActions.commitAndPush(tab.project.id, message)
          }
          onGitCheckout={(branch) => context.gitActions.checkout(tab.project.id, branch)}
          onGitPush={() => context.gitActions.push(tab.project.id)}
          onGitPull={() => context.gitActions.pull(tab.project.id)}
          onGitFetch={() => context.gitActions.fetch(tab.project.id)}
          onGitDiff={(path, staged, untracked) =>
            context.gitActions.diff(tab.project.id, path, staged, untracked)
          }
          loadWorktrees={() => context.worktrees.list(tab.project.id)}
          onOpenWorktree={(path, mainPath) =>
            void context.worktrees.open(path, mainPath, tab.project.id)
          }
          onCreateWorktree={(branch, mode, base) =>
            context.worktrees.create(tab.project.id, branch, mode, base)
          }
          onRetryPreparing={() =>
            void context.worktrees.provision(
              tab.project.path,
              tab.project.worktreeOf ?? tab.project.path,
            )
          }
          onDismissWorktreeProblem={() =>
            context.worktrees.dismissProblem(tab.project.id)
          }
          onCheckWorktreeRemoval={(path) =>
            context.removeWorktree.check(tab.project.id, path)
          }
          onRemoveWorktree={(path, mode) =>
            context.removeWorktree.execute(tab.project.id, path, mode)
          }
          loadFolderCandidates={loadFolders}
          onNewSubtask={(scope) => context.subtasks.open(tab.project.id, scope)}
          onChangeSubtaskScope={(scope) =>
            context.subtasks.changeScope(tab.project.id, scope)
          }
          onActivateTab={(tabId) => void context.switchTab.execute(tabId)}
          fileActions={fileWindow.actions}
          fileSaves={fileWindow.saves}
          onRespondPermission={respondPermission}
          onAnswerQuestion={answerQuestion}
          onRespondLink={respondLink}
          rewind={rewind}
          onStopSubagent={(tabId, sessionId) =>
            void context.cancelSubagent.execute(tabId, sessionId)
          }
          onExecutePlanInFreshSession={executePlanInFreshSession}
          onRetry={retryLast}
          onSignIn={signInActiveProvider}
          onReadTerminal={readTerminal}
          loadCommands={() => context.listCommands.execute(tab.project.id)}
          modelCatalog={state.modelCatalogs?.[tab.project.provider]}
          modelProblem={state.modelProblems?.[tab.project.provider]}
          modelCatalogs={state.modelCatalogs}
          modelProblems={state.modelProblems}
          discoverModels={discoverModels}
          commandSequences={state.settings.commandSequences}
          onPickFiles={() => context.filePicker.pickFiles()}
          onPasteImage={(bytes, mimeType) =>
            context.pastedImages.saveImage(bytes, mimeType)
          }
          loadProjectFiles={loadProjectFiles}
        />
      ) : (
        <EmptyState onOpenProject={() => void context.openProject.execute()} />
      )}
      {settingsAt && (
        <SettingsModal
          startAt={settingsAt}
          modelCatalogs={state.modelCatalogs}
          discoverModels={discoverModels}
          modelCatalog={state.modelCatalogs?.[state.settings.defaultProvider]}
          modelProblem={state.modelProblems?.[state.settings.defaultProvider]}
          settings={state.settings}
          onChange={(patch) => void context.updateSettings.execute(patch)}
          loadCommands={loadCommandsFor}
          loadSubagents={loadSubagentsFor}
          probeProvider={probeProvider}
          signInProvider={signInProvider}
          loadInsights={context.loadInsights}
          planLimits={state.planLimits}
          tabs={state.tabs}
          activeTab={tab}
          mcpProbe={context.mcpProbe}
          onScopeMcpServer={(serverId, enabled) => {
            if (tab)
              void context.scopeMcpServer.execute(tab.project.id, serverId, enabled);
          }}
          onScopeProvisioning={(entries) => {
            if (tab)
              void context.scopeWorktreeProvisioning.execute(tab.project.id, entries);
          }}
          newId={context.newId}
          extensions={state.extensions}
          onEnableExtension={(id) => void context.manageExtensions.enable(id)}
          onDisableExtension={(id) => void context.manageExtensions.disable(id)}
          onReloadExtensions={() => void context.manageExtensions.load()}
          // The check is a conversation with an agent, so it runs in the
          // chat the user can answer — settings gets out of the way.
          onCheckExtensionUpdates={
            tab
              ? () => {
                  closeSettings();
                  void context.sendPrompt.execute(
                    tab.project.id,
                    UPDATE_EXTENSIONS_COMMAND,
                  );
                }
              : null
          }
          readExtensionLog={(id) => context.manageExtensions.readLog(id)}
          supportsCow={supportsCow}
          loadFolders={projectPath ? loadFolders : undefined}
          onSaveBoundaryPresets={(presets) =>
            tab
              ? context.subtasks.savePresets(tab.project.id, presets)
              : Promise.resolve("No project open.")
          }
          onSuggestBoundaryPresets={() =>
            tab
              ? context.subtasks.suggestPresets(tab.project.id)
              : Promise.resolve({ presets: [], problem: "No project open." })
          }
          remote={{
            state: state.remote,
            hasAlerts: state.settings.alertChannel !== "",
            ...remoteActions,
          }}
          onClose={closeSettings}
        />
      )}
      {fileWindow.window}
      {closingTab && (
        <ConfirmDialog
          title={`${tabLabel(closingTab.project)} is still working`}
          message="Closing this tab stops the turn the agent is running. It can't be resumed afterwards — the conversation stays in History, but the work in flight is lost."
          confirmLabel="Close anyway"
          onCancel={cancelCloseTab}
          onConfirm={() => {
            setClosingTabId(null);
            void context.closeProject.execute(closingTab.project.id);
          }}
        />
      )}
      {quitCost && (
        <ConfirmDialog
          {...quitQuestion(quitCost)}
          detail={quitCost.working.map((t) => ({
            id: t.project.id,
            label: tabLabel(t.project),
          }))}
          confirmLabel="Quit anyway"
          onCancel={cancelQuit}
          onConfirm={() => {
            setQuitCost(null);
            void context.quitApp.execute();
          }}
        />
      )}
      {askingPhone && (
        <ConfirmDialog
          key={askingPhone.id}
          title={`Let “${askingPhone.name || "a device"}” control Mota?`}
          message="It just used your code. From now on it can read every open tab, send prompts and answer approvals, until you remove it in Settings. If it isn't yours, cancel."
          confirmLabel="Accept"
          onCancel={() => void context.remoteControl.decline(askingPhone.id)}
          onConfirm={() => void context.remoteControl.accept(askingPhone.id)}
        />
      )}
      {/* Last, so it draws over everything it can describe. */}
      <TooltipLayer />
    </div>
  );
}

function panelCacheKey(panel: ExtensionPanelRef, projectId: string): string {
  return `${panel.extensionId}:${panel.panelId}:${projectId}`;
}

function quitQuestion({ working, unsavedFile }: QuitCost): {
  title: string;
  message: string;
} {
  const lost = unsavedFile && `What you changed in ${unsavedFile} isn't saved.`;
  if (working.length === 0)
    return {
      title: "A file isn't saved",
      message: `${lost} Quitting now loses it.`,
    };
  const stops =
    "Quitting stops every turn the agents are running. They can't be resumed afterwards — the conversations stay in History, but the work in flight is lost.";
  return {
    title:
      working.length === 1
        ? "A tab is still working"
        : `${working.length} tabs are still working`,
    message: lost ? `${stops} ${lost}` : stops,
  };
}
