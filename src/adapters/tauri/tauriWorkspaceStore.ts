import { invoke } from "@tauri-apps/api/core";
import type {
  LoadedWorkspace,
  PersistedWorkspace,
  WorkspaceStore,
} from "../../core/ports/workspacePort";
import { InTurn } from "./inTurn";

/** As `workspace_file.rs` answers. */
interface Loaded {
  readonly json: string | null;
  readonly trouble: string | null;
}

/**
 * Interface adapter — persists the workspace via the Tauri backend,
 * which writes JSON into the OS-appropriate app-config directory.
 */
export class TauriWorkspaceStore implements WorkspaceStore {
  private readonly saves = new InTurn();

  async load(): Promise<LoadedWorkspace | null> {
    const { json, trouble } = await invoke<Loaded>("load_workspace");
    if (!json && !trouble) return null;
    const workspace: PersistedWorkspace = json
      ? JSON.parse(json)
      : { projects: [], activeTabId: null };
    return { ...workspace, trouble: trouble ?? undefined };
  }

  async save(workspace: PersistedWorkspace): Promise<void> {
    const json = JSON.stringify(workspace);
    await this.saves.run(() => invoke("save_workspace", { json }));
  }
}
