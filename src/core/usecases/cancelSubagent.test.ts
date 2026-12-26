import { describe, expect, it } from "vitest";
import { newProject } from "../entities/project";
import { defaultSettings, projectDefaults } from "../state/appState";
import { Store } from "../state/store";
import { CancelSubagent } from "./cancelSubagent";

function setup(cancelSubagent: () => Promise<void>) {
  const store = new Store();
  store.dispatch({
    type: "tab/opened",
    project: newProject("t1", "/a", projectDefaults(defaultSettings)),
  });
  store.dispatch({
    type: "subagent/updated",
    tabId: "t1",
    patch: { sessionId: "child", state: "running", canCancel: true },
    at: 1,
  });
  const tab = () => store.getState().tabs[0];
  return { tab, useCase: new CancelSubagent(store, { cancelSubagent }) };
}

describe("CancelSubagent", () => {
  it("leaves the run going until the agent says it stopped", async () => {
    const { tab, useCase } = setup(async () => {});
    await useCase.execute("t1", "child");

    expect(tab().subagents?.[0].state).toBe("running");
    expect(tab().messages).toEqual([]);
  });

  it("says why when the subagent cannot be stopped", async () => {
    // Tauri rejects with the backend's message as a bare string.
    const { tab, useCase } = setup(() => Promise.reject("No agent session."));
    await useCase.execute("t1", "child");

    expect(tab().messages.at(-1)?.text).toBe(
      "The subagent could not be stopped: No agent session.",
    );
  });
});
