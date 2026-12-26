import { invoke } from "@tauri-apps/api/core";
import type {
  CheckpointPort,
  RestoreOutcome,
  RestorePreview,
} from "../../core/ports/checkpointPort";

/** Interface adapter — file checkpoints, kept by the Rust backend in the
 *  project's own git object store. */
export class TauriCheckpoints implements CheckpointPort {
  async create(projectPath: string): Promise<string | null> {
    return invoke("checkpoint_create", { projectPath });
  }

  async preview(projectPath: string, checkpointId: string): Promise<RestorePreview> {
    return invoke("checkpoint_preview", { projectPath, checkpointId });
  }

  async restore(
    projectPath: string,
    checkpointId: string,
    snapshot: string,
  ): Promise<RestoreOutcome> {
    const { problem, ...outcome } = await invoke<
      Omit<RestoreOutcome, "problem"> & { problem: string | null }
    >("checkpoint_restore", { projectPath, checkpointId, snapshot });
    return { ...outcome, ...(problem ? { problem } : {}) };
  }
}
