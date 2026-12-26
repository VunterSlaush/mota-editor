/**
 * Ports layer — snapshots of a project's files, and the way back to one.
 * The core knows a checkpoint only by its id; how the files are kept is
 * the implementation's business.
 */
export interface RestorePreview {
  /** The files this answer is about. Handing it back to `restore` is how
   *  the user gets exactly what they were shown. */
  readonly snapshot: string;
  /** Files that would get their earlier contents back. */
  readonly write: readonly string[];
  /** Files made since, which would go. */
  readonly delete: readonly string[];
  /** Files that differ but would be left alone, because their contents
   *  were never saved and touching them could not be undone. */
  readonly kept: readonly string[];
}

export interface RestoreOutcome {
  /** A checkpoint of the files as they were just before. */
  readonly undo: string;
  readonly written: number;
  readonly deleted: number;
  /** Set when it stopped partway; `undo` still leads back. */
  readonly problem?: string;
}

export interface CheckpointPort {
  /**
   * Snapshot the project's files, or null where that is not possible (a
   * folder outside git). Must never disturb the user's own git state.
   */
  create(projectPath: string): Promise<string | null>;
  /** What going back would change. Changes nothing itself. */
  preview(projectPath: string, checkpoint: string): Promise<RestorePreview>;
  /** Go back. Rejects, touching nothing, when the files have changed
   *  since `snapshot` was taken. */
  restore(
    projectPath: string,
    checkpoint: string,
    snapshot: string,
  ): Promise<RestoreOutcome>;
}
