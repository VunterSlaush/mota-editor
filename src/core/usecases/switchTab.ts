import type { AgentMode, PermissionPolicy } from "../entities/agentSettings";
import { supportedEffort } from "../entities/modelCatalog";
import type { ProviderId } from "../entities/provider";
import type { AgentGateway } from "../ports/agentGateway";
import type { WorkspaceStore } from "../ports/workspacePort";
import { type AppSettings, type TabState, tabById } from "../state/appState";
import type { Store } from "../state/store";
import { persistWorkspace } from "./persistWorkspace";
import { warmTab } from "./warmSessions";

/** Use case — activate another project tab. */
export class SwitchTab {
  constructor(
    private readonly store: Store,
    private readonly workspaceStore: WorkspaceStore,
  ) {}

  async execute(tabId: string): Promise<void> {
    this.store.dispatch({ type: "tab/activated", tabId });
    await persistWorkspace(this.store.getState(), this.workspaceStore);
  }

  /**
   * Activate the tab at a position on the strip, counting from zero —
   * what the Ctrl+<digit> shortcuts ask for.
   *
   * A position past the end does nothing. Ctrl+5 with four tabs open is
   * a miss, and landing on the last tab instead would make the shortcut
   * mean something different depending on how many tabs happen to be
   * open — which is the one thing a positional binding must never do.
   */
  async byIndex(index: number): Promise<void> {
    const tab = this.store.getState().tabs[index];
    if (!tab) return;
    await this.execute(tab.project.id);
  }

  /** Activate the tab beside this one, going round at either end. */
  async step(direction: "next" | "previous"): Promise<void> {
    const { tabs, activeTabId } = this.store.getState();
    if (tabs.length < 2) return;
    const at = tabs.findIndex((tab) => tab.project.id === activeTabId);
    const by = direction === "next" ? 1 : -1;
    await this.byIndex((at + by + tabs.length) % tabs.length);
  }
}

/** Use case — choose which AI provider drives a project's chat. */
export class SelectProvider {
  constructor(
    private readonly store: Store,
    private readonly workspaceStore: WorkspaceStore,
    private readonly agentGateway: AgentGateway,
  ) {}

  async execute(tabId: string, provider: ProviderId): Promise<void> {
    this.store.dispatch({ type: "tab/providerChanged", tabId, provider });
    warmTab(this.store, this.agentGateway, tabId); // pre-start the new agent
    await persistWorkspace(this.store.getState(), this.workspaceStore);
  }
}

/** Use case — choose the agent's mode for a tab (agent / plan / ask / debug). */
export class SelectMode {
  constructor(
    private readonly store: Store,
    private readonly workspaceStore: WorkspaceStore,
  ) {}

  async execute(tabId: string, mode: AgentMode): Promise<void> {
    this.store.dispatch({ type: "tab/modeChanged", tabId, mode });
    await persistWorkspace(this.store.getState(), this.workspaceStore);
  }
}

/** Use case — choose the permission policy for a tab. */
export class SelectPermission {
  constructor(
    private readonly store: Store,
    private readonly workspaceStore: WorkspaceStore,
  ) {}

  async execute(tabId: string, permission: PermissionPolicy): Promise<void> {
    this.store.dispatch({ type: "tab/permissionChanged", tabId, permission });
    await persistWorkspace(this.store.getState(), this.workspaceStore);
  }
}

/**
 * Use case — change the app-wide defaults that seed new project tabs.
 * Takes a patch so one settings screen needs one use case, not one per
 * field.
 */
export class UpdateSettings {
  constructor(
    private readonly store: Store,
    private readonly workspaceStore: WorkspaceStore,
  ) {}

  async execute(patch: Partial<AppSettings>): Promise<void> {
    this.store.dispatch({ type: "settings/changed", patch });
    await persistWorkspace(this.store.getState(), this.workspaceStore);
  }
}

/** Use case — toggle verbose chat (tool activity, thoughts, status). */
export class SelectVerbose {
  constructor(
    private readonly store: Store,
    private readonly workspaceStore: WorkspaceStore,
  ) {}

  async execute(tabId: string, verbose: boolean): Promise<void> {
    this.store.dispatch({ type: "tab/verboseChanged", tabId, verbose });
    await persistWorkspace(this.store.getState(), this.workspaceStore);
  }
}

/**
 * Whether applying a spec change to this tab would cost the user money.
 *
 * Model and effort are both spawn-time over ACP, so changing either
 * respawns the agent — and the respawned agent re-ingests the whole
 * conversation. Before the first turn there is nothing to re-ingest and
 * the change is free; once a provider session exists AND the user has
 * spoken into it, it is not. A warmed-but-empty session counts as
 * nothing: the agent is running, but respawning it re-sends no
 * conversation, so deferring the change would only ask the user to
 * approve a cost that does not exist.
 */
function conversationIsLive(tab: TabState): boolean {
  if (tab.project.providerSessions[tab.project.provider] === undefined) return false;
  return tab.messages.some((message) => message.role === "user");
}

/**
 * Use case — choose the model for a tab's agent (empty = provider
 * default).
 *
 * Free before the conversation starts, so it applies at once. Mid
 * conversation it is DEFERRED instead: respawning re-sends the whole
 * context, and because the prompt cache is keyed per model, a model
 * change pays for all of it at cache-write rates. The user is shown the
 * pending change and can still force it (see ApplyPendingSpec) — this
 * makes the cost a decision instead of a silent charge.
 */
export class SelectModel {
  constructor(
    private readonly store: Store,
    private readonly workspaceStore: WorkspaceStore,
    private readonly agentGateway: AgentGateway,
  ) {}

  async execute(tabId: string, model: string): Promise<void> {
    const tab = tabById(this.store.getState(), tabId);
    if (!tab) return;
    const effort = supportedEffort(
      this.store.getState().modelCatalogs?.[tab.project.provider],
      model,
      tab.pendingSpec?.effort ?? tab.project.effort ?? "",
    );
    if (conversationIsLive(tab)) {
      this.store.dispatch({ type: "tab/specDeferred", tabId, model, effort });
      return;
    }
    this.store.dispatch({ type: "tab/modelChanged", tabId, model });
    this.store.dispatch({ type: "tab/effortChanged", tabId, effort });
    warmTab(this.store, this.agentGateway, tabId); // restart with the new model
    await persistWorkspace(this.store.getState(), this.workspaceStore);
  }
}

/**
 * Use case — choose the reasoning effort for a tab's agent (empty =
 * provider default). Env-based over ACP, so it carries the same respawn
 * cost as the model and is deferred on the same terms.
 */
export class SelectEffort {
  constructor(
    private readonly store: Store,
    private readonly workspaceStore: WorkspaceStore,
    private readonly agentGateway: AgentGateway,
  ) {}

  async execute(tabId: string, effort: string): Promise<void> {
    const tab = tabById(this.store.getState(), tabId);
    if (!tab) return;
    if (conversationIsLive(tab)) {
      this.store.dispatch({ type: "tab/specDeferred", tabId, effort });
      return;
    }
    this.store.dispatch({ type: "tab/effortChanged", tabId, effort });
    warmTab(this.store, this.agentGateway, tabId); // restart with the new effort
    await persistWorkspace(this.store.getState(), this.workspaceStore);
  }
}
