import { withTrusted } from "../entities/folderTrust";
import { newProject } from "../entities/project";
import type { AgentGateway } from "../ports/agentGateway";
import type { GitPort } from "../ports/gitPort";
import type { FolderPicker, TrustPrompt, WorkspaceStore } from "../ports/workspacePort";
import { projectDefaults, trustsFolder } from "../state/appState";
import type { Store } from "../state/store";
import { persistWorkspace } from "./persistWorkspace";
import { warmTab } from "./warmSessions";
import { detectWorktreeOf } from "./worktrees";

export type IdGenerator = () => string;

/**
 * Use case — open a folder as a new project tab, warming its agent session
 * immediately. Opening an already-open folder activates its existing tab
 * instead.
 */
export class OpenProject {
  constructor(
    private readonly store: Store,
    private readonly folderPicker: FolderPicker,
    private readonly workspaceStore: WorkspaceStore,
    private readonly agentGateway: AgentGateway,
    private readonly newId: IdGenerator,
    private readonly git: GitPort,
    private readonly trustPrompt: TrustPrompt,
  ) {}

  /** The question comes before anything looks into the folder: its own git
   *  settings alone can name a program to run (ADR-0033). */
  async execute(): Promise<void> {
    const path = await this.folderPicker.pickFolder();
    if (!path) return;
    const isTrusted = trustsFolder(this.store.getState(), path);
    if (isTrusted || (await this.trustPrompt.ask(path))) await this.open(path);
  }

  /** For a folder that the user has vouched for, here or on a phone. */
  async open(path: string): Promise<void> {
    const { trustedFolders } = this.store.getState().settings;
    this.store.dispatch({
      type: "settings/changed",
      patch: { trustedFolders: withTrusted(trustedFolders, path) },
    });
    // A picked folder may itself be a linked worktree — mark it so the
    // tab's icon tells the truth however the folder was opened.
    const worktreeOf = await detectWorktreeOf(this.git, path);
    this.store.dispatch({
      type: "tab/opened",
      project: newProject(
        this.newId(),
        path,
        projectDefaults(this.store.getState().settings),
        worktreeOf,
      ),
    });
    const activeTabId = this.store.getState().activeTabId;
    if (activeTabId) warmTab(this.store, this.agentGateway, activeTabId);
    await persistWorkspace(this.store.getState(), this.workspaceStore);
  }
}
