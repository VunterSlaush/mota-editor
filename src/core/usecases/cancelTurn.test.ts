import { describe, expect, it } from "vitest";
import { newProject } from "../entities/project";
import type { AgentGateway } from "../ports/agentGateway";
import { defaultSettings, projectDefaults } from "../state/appState";
import { Store } from "../state/store";
import { CancelTurn } from "./cancelTurn";

function busyTab() {
  const store = new Store();
  store.dispatch({
    type: "tab/opened",
    project: newProject("t1", "/work/alpha", projectDefaults(defaultSettings)),
  });
  store.dispatch({ type: "chat/busyChanged", tabId: "t1", busy: true, at: 1 });
  const saved: string[] = [];
  const gateway = { cancelTurn: async () => undefined } as unknown as AgentGateway;
  const useCase = new CancelTurn(store, gateway, async (tabId) => {
    saved.push(tabId);
  });
  return { store, saved, useCase };
}

describe("stopping a turn", () => {
  it("gives a chat that is on disk its ending", async () => {
    const { store, saved, useCase } = busyTab();
    store.dispatch({ type: "chat/historySessionAssigned", tabId: "t1", sessionId: "s1" });
    await useCase.execute("t1");
    expect(saved).toEqual(["t1"]);
  });

  it("does not make a chat of a saved one that was still being opened", async () => {
    const { saved, useCase } = busyTab();
    await useCase.execute("t1");
    expect(saved).toEqual([]);
  });
});
