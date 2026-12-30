import { beforeEach, describe, expect, it } from "vitest";
import type { AgentGateway } from "../ports/agentGateway";
import type { GitPort } from "../ports/gitPort";
import type { PersistedWorkspace, WorkspaceStore } from "../ports/workspacePort";
import { Store } from "../state/store";
import { OpenProject } from "./openProject";

describe("OpenProject", () => {
  let store: Store;
  let picked: string | null;
  let warmed: string[];
  let saved: number[];
  let asked: string[];
  let isVouchedFor: boolean;
  let openProject: OpenProject;

  beforeEach(() => {
    store = new Store();
    picked = null;
    warmed = [];
    saved = [];
    asked = [];
    isVouchedFor = true;
    const ids = ["t1", "t2", "t3"];
    openProject = new OpenProject(
      store,
      { pickFolder: async () => picked },
      {
        save: async ({ projects }: PersistedWorkspace) =>
          void saved.push(projects.length),
      } as unknown as WorkspaceStore,
      {
        warmSession: async (tabId: string) => void warmed.push(tabId),
      } as unknown as AgentGateway,
      () => ids.shift() ?? "none left",
      { worktrees: async () => [] } as unknown as GitPort,
      {
        ask: async (path) => {
          asked.push(path);
          return isVouchedFor;
        },
      },
    );
  });

  const paths = () => store.getState().tabs.map(({ project }) => project.path);

  it("opens the folder the user picks, and nothing when they pick none", async () => {
    await openProject.execute();
    expect(paths()).toEqual([]);
    picked = "/work/shop";
    await openProject.execute();
    expect(paths()).toEqual(["/work/shop"]);
  });

  it("asks about a folder once, and leaves alone what is not trusted", async () => {
    picked = "/work/found";
    isVouchedFor = false;
    await openProject.execute();
    expect([paths(), warmed]).toEqual([[], []]);
    isVouchedFor = true;
    await openProject.execute();
    const [{ project }] = store.getState().tabs;
    store.dispatch({ type: "tab/closed", tabId: project.id });
    await openProject.execute();
    expect(asked).toEqual(["/work/found", "/work/found"]);
    expect(paths()).toEqual(["/work/found"]);
  });

  it("does not ask about a folder that a tab is on already", async () => {
    await openProject.open("/work/shop");
    store.dispatch({ type: "settings/changed", patch: { trustedFolders: [] } });
    picked = "/work/shop";
    await openProject.execute();
    expect(asked).toEqual([]);
  });

  it("opens a folder it is told, remembers it and wakes its agent", async () => {
    await openProject.open("/work/shop");
    expect(paths()).toEqual(["/work/shop"]);
    expect([warmed, saved]).toEqual([["t1"], [1]]);
  });

  it("goes to the tab of a folder that is open already", async () => {
    await openProject.open("/work/shop");
    await openProject.open("/work/site");
    await openProject.open("/work/shop");
    expect(paths()).toEqual(["/work/shop", "/work/site"]);
    expect(store.getState().activeTabId).toBe("t1");
  });
});
