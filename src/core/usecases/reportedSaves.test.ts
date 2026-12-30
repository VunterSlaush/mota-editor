import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PersistedWorkspace, WorkspaceStore } from "../ports/workspacePort";
import { Store } from "../state/store";
import { persistWorkspace } from "./persistWorkspace";
import { ReportedWorkspaceStore } from "./reportedSaves";

class FullDisk implements WorkspaceStore {
  isFull = true;
  async load() {
    return null;
  }
  async save(_workspace: PersistedWorkspace): Promise<void> {
    if (this.isFull) throw "No space left on device";
  }
}

describe("saving that fails", () => {
  let store: Store;
  let disk: FullDisk;
  const save = () =>
    persistWorkspace(store.getState(), new ReportedWorkspaceStore(store, disk));

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    store = new Store();
    disk = new FullDisk();
  });
  afterEach(() => vi.restoreAllMocks());

  it("is told to the user, until it works again", async () => {
    await save();
    expect(store.getState().trouble).toMatch(/could not save your tabs/);
    disk.isFull = false;
    await save();
    expect(store.getState().trouble).toBeUndefined();
  });

  it("does not take away what else there is to tell", async () => {
    store.dispatch({ type: "app/troubleChanged", trouble: "The file was damaged." });
    disk.isFull = false;
    await save();
    expect(store.getState().trouble).toBe("The file was damaged.");
  });
});
