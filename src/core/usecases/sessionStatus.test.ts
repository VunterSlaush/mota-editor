import { describe, expect, it } from "vitest";
import { userMessage } from "../entities/message";
import { newProject } from "../entities/project";
import type { AgentGateway, AgentTurnEvent } from "../ports/agentGateway";
import { defaultSettings, projectDefaults } from "../state/appState";
import { Store } from "../state/store";
import { SessionStatus } from "./sessionStatus";

/** Gateway that hands its session-level subscriber straight back. */
class FakeGateway implements AgentGateway {
  emit: (tabId: string, event: AgentTurnEvent) => void = () => {};

  subscribeSessionEvents(onEvent: (tabId: string, event: AgentTurnEvent) => void) {
    this.emit = onEvent;
  }
  subscribeAgentInitiated() {}
  async startTurn() {}
  async cancelTurn() {}
  async respondPermission() {}
  async respondQuestion() {}
  async respondLink() {}
  async cancelSubagent() {}
  async rewindSession() {}
  async endSession() {}
  async warmSession() {}
  async listNativeSessions() {
    return null;
  }
  async loadNativeSession() {
    return { replayed: true };
  }
  async readTerminalOutput() {
    return null;
  }
}

function setup() {
  const store = new Store();
  store.dispatch({
    type: "tab/opened",
    project: newProject("t1", "/repo", projectDefaults(defaultSettings)),
  });
  const gateway = new FakeGateway();
  new SessionStatus(store, gateway);
  return { store, gateway };
}

/** A conversation whose second prompt the agent has a cursor for. */
function twoPrompts(store: Store) {
  const meta = { sentAt: 1, mode: "agent", permission: "manual" } as const;
  const first = userMessage("first", [], meta);
  const second = userMessage("second", [], {
    ...meta,
    cursor: { id: "before-second", sessionId: "s1" },
  });
  for (const message of [first, second]) {
    store.dispatch({ type: "chat/messageAppended", tabId: "t1", message });
  }
  return { first, second };
}

describe("SessionStatus", () => {
  it("records the session a warm-up created", () => {
    const { store, gateway } = setup();

    gateway.emit("t1", { kind: "session", providerSessionId: "agent-9" });

    // Warm-up runs long before the first prompt, so this is where a
    // session is usually born — a tab that misses it stamps every
    // transcript it saves with a conversation the agent no longer has.
    expect(store.getState().tabs[0].project.providerSessions.claude).toBe("agent-9");
  });

  it("keeps what is left of the plan for all the tabs of its provider", () => {
    const { store, gateway } = setup();
    const limits = [{ label: "5-hour limit", usedPercent: 38, isGeneral: true }];

    gateway.emit("t1", { kind: "planLimits", limits });

    expect(store.getState().planLimits).toEqual({ claude: limits });
  });

  it("folds warm-up stages and notices into the tab", () => {
    const { store, gateway } = setup();

    gateway.emit("t1", { kind: "sessionStage", stage: "booting" });
    gateway.emit("t1", { kind: "notice", message: "Agent restarted." });

    const tab = store.getState().tabs[0];
    expect(tab.sessionStage).toBe("booting");
    expect(tab.messages.at(-1)?.text).toBe("Agent restarted.");
  });

  it("follows a subagent from announcement to end", () => {
    const { store, gateway } = setup();
    const runs = () => store.getState().tabs[0].subagents;

    gateway.emit("t1", {
      kind: "subagent",
      patch: { sessionId: "child", title: "Check the docs", state: "running" },
    });
    gateway.emit("t1", {
      kind: "subagentActivity",
      sessionId: "child",
      detail: "Reading README.md",
    });
    expect(runs()).toMatchObject([
      { title: "Check the docs", state: "running", activity: ["Reading README.md"] },
    ]);

    gateway.emit("t1", {
      kind: "subagent",
      patch: { sessionId: "child", state: "idle" },
    });
    expect(runs()?.[0].endedAt).toBeDefined();
  });

  it("shows a link once, through to the end of its errand", () => {
    const { store, gateway } = setup();
    const link = () => store.getState().tabs[0].messages.at(-1)?.link;

    gateway.emit("t1", {
      kind: "link",
      requestId: "7",
      elicitationId: "e1",
      message: "Sign in to linear",
      url: "https://linear.app/oauth",
    });
    expect(link()).toEqual({
      requestId: "7",
      elicitationId: "e1",
      url: "https://linear.app/oauth",
    });

    gateway.emit("t1", { kind: "linkCompleted", elicitationId: "e1" });
    expect(link()?.outcome).toBe("completed");
  });

  it("retires a link the agent stopped waiting for", () => {
    const { store, gateway } = setup();
    gateway.emit("t1", {
      kind: "link",
      requestId: "7",
      elicitationId: "e1",
      message: "Sign in to linear",
      url: "https://linear.app/oauth",
    });
    gateway.emit("t1", { kind: "linkWithdrawn", requestId: "7" });

    expect(store.getState().tabs[0].messages.at(-1)?.link?.outcome).toBe("withdrawn");
  });

  it("follows the agent back when it rewinds by itself", () => {
    const { store, gateway } = setup();
    const { first, second } = twoPrompts(store);

    gateway.emit("t1", { kind: "rewound", cursorId: "unknown" });
    expect(store.getState().tabs[0].messages).toEqual([first, second]);

    gateway.emit("t1", { kind: "rewound", cursorId: "before-second" });
    expect(store.getState().tabs[0].messages).toEqual([first]);
  });

  it("stops offering a cursor the agent took back between turns", () => {
    const { store, gateway } = setup();
    twoPrompts(store);

    gateway.emit("t1", { kind: "cursor", cursorId: "before-second", rewindable: false });

    expect(store.getState().tabs[0].messages[1].turn?.cursor).toBeUndefined();
  });

  it("ignores events for a tab that is already closed", () => {
    const { store, gateway } = setup();

    expect(() =>
      gateway.emit("gone", { kind: "session", providerSessionId: "agent-9" }),
    ).not.toThrow();
    expect(store.getState().tabs[0].project.providerSessions.claude).toBeUndefined();
  });
});
