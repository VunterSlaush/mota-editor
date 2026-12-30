import type {
  LoadedWorkspace,
  PersistedWorkspace,
  WorkspaceStore,
} from "../ports/workspacePort";
import type { Store } from "../state/store";

/**
 * Use case (shared step) — wait for a save, and tell the user when it does
 * not work, until one does. Never rejects: work goes on without it, but the
 * user has to know that closing Mota would lose it.
 */
export async function reportedSave(
  store: Store,
  what: string,
  saving: Promise<void>,
): Promise<void> {
  const trouble = `Mota could not save ${what}. What is new in it is lost if Mota closes now.`;
  const isShown = () => store.getState().trouble === trouble;
  const show = (now: string | undefined) =>
    store.dispatch({ type: "app/troubleChanged", trouble: now });
  try {
    await saving;
    if (isShown()) show(undefined);
  } catch (why) {
    console.error(trouble, why);
    if (!isShown()) show(trouble);
  }
}

/** The workspace file, for the many use cases that save it: what they
 *  write goes through here, so none of them has to look after failures. */
export class ReportedWorkspaceStore implements WorkspaceStore {
  constructor(
    private readonly store: Store,
    private readonly file: WorkspaceStore,
  ) {}

  load(): Promise<LoadedWorkspace | null> {
    return this.file.load();
  }

  save(workspace: PersistedWorkspace): Promise<void> {
    return reportedSave(this.store, "your tabs and settings", this.file.save(workspace));
  }
}
