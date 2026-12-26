import { describe, expect, it } from "vitest";
import {
  approvalMessage,
  assistantMessage,
  errorMessage,
  userMessage,
} from "../entities/message";
import { newProject } from "../entities/project";
import { type Action, defaultSettings, projectDefaults } from "../state/appState";
import { Store } from "../state/store";
import { runsOverview } from "./runsOverview";

function setup(...tabIds: string[]) {
  const store = new Store();
  for (const id of tabIds) {
    store.dispatch({
      type: "tab/opened",
      project: newProject(id, `/work/${id}`, projectDefaults(defaultSettings)),
    });
  }
  return {
    dispatch: (action: Action) => store.dispatch(action),
    rows: () => runsOverview(store.getState().tabs),
  };
}

const say = (tabId: string, message: ReturnType<typeof userMessage>): Action => ({
  type: "chat/messageAppended",
  tabId,
  message,
});

describe("runsOverview", () => {
  it("puts what needs a person above what is merely running", () => {
    const { dispatch, rows } = setup("idle", "running", "asking", "failed");
    dispatch({ type: "chat/busyChanged", tabId: "running", busy: true, at: 5 });
    dispatch(
      say("asking", approvalMessage("Run npm test", { requestId: "1", options: [] })),
    );
    dispatch(say("failed", errorMessage("The agent exited.\nstack…")));

    expect(rows().map((row) => [row.label, row.status, row.activity])).toEqual([
      ["asking", "needsInput", "Run npm test"],
      ["failed", "error", "The agent exited."],
      ["running", "busy", ""],
      ["idle", "idle", ""],
    ]);
    expect(rows()[2].startedAt).toBe(5);
  });

  it("names the step the running turn is on, never the last turn's", () => {
    const { dispatch, rows } = setup("t1");
    dispatch({ type: "chat/busyChanged", tabId: "t1", busy: true, at: 5 });
    dispatch(say("t1", userMessage("first")));
    dispatch(say("t1", assistantMessage("done")));
    expect(rows()[0].activity).toBe("Writing a reply");

    dispatch(say("t1", userMessage("second")));
    expect(rows()[0].activity).toBe("");
  });

  it("counts a tab whose helper outlived its turn as running", () => {
    const { dispatch, rows } = setup("t1");
    dispatch({
      type: "subagent/updated",
      tabId: "t1",
      patch: { sessionId: "child", title: "Check the docs", state: "running" },
      at: 9,
    });
    dispatch({
      type: "tab/usageUpdated",
      tabId: "t1",
      used: 1,
      size: 2,
      cost: { amount: 0.5, currency: "USD" },
    });

    expect(rows()[0]).toMatchObject({
      status: "busy",
      cost: { amount: 0.5, currency: "USD" },
      subagents: [{ title: "Check the docs", startedAt: 9 }],
    });
  });
});
