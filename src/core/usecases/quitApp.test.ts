import { describe, expect, it } from "vitest";
import type { WindowPort } from "../ports/windowPort";
import type { TabState } from "../state/appState";
import { Store } from "../state/store";
import { QuitApp, type QuitCost } from "./quitApp";

class FakeWindow implements WindowPort {
  async openOtherComputers(): Promise<void> {}
  handler: (() => void) | null = null;
  closed = 0;
  onCloseRequested(handler: () => void): void {
    this.handler = handler;
  }
  async close(): Promise<void> {
    this.closed += 1;
  }
}

function tab(id: string, over: Partial<TabState> = {}): TabState {
  return {
    project: {
      id,
      path: `/work/${id}`,
      name: id,
      provider: "claude",
      mode: "agent",
      permission: "manual",
      verbose: true,
      providerSessions: {},
    },
    messages: [],
    busy: false,
    queued: [],
    agentCommands: [],
    plan: [],
    shells: [],
    ...over,
  };
}

function guarded(tabs: readonly TabState[]) {
  const store = new Store();
  store.dispatch({
    type: "workspace/restored",
    tabs,
    activeTabId: tabs[0]?.project.id ?? null,
    settings: store.getState().settings,
  });
  const window = new FakeWindow();
  const blocked: QuitCost[] = [];
  const quitApp = new QuitApp(store, window);
  quitApp.guard((cost) => blocked.push(cost));
  return { store, quitApp, window, blocked };
}

describe("QuitApp", () => {
  it("gets out of the way when every tab is idle", () => {
    const { window, blocked } = guarded([tab("alpha"), tab("beta")]);

    window.handler?.();

    expect(window.closed).toBe(1);
    expect(blocked).toEqual([]);
  });

  it("stops and names the tabs still running a turn", () => {
    const { window, blocked } = guarded([
      tab("alpha"),
      tab("beta", { busy: true }),
      tab("gamma", { busy: true }),
    ]);

    window.handler?.();

    expect(window.closed).toBe(0);
    expect(blocked).toHaveLength(1);
    expect(blocked[0].working.map((t) => t.project.id)).toEqual(["beta", "gamma"]);
  });

  it("counts a prompt waiting behind a finished turn as work in flight", () => {
    // Nothing is streaming, but the queue is about to start a turn the
    // user typed and walked away from — losing it is losing work.
    const { window, blocked } = guarded([
      tab("alpha", { queued: [{ prompt: "then deploy", attachments: [] }] }),
    ]);

    window.handler?.();

    expect(window.closed).toBe(0);
    expect(blocked[0].working.map((t) => t.project.id)).toEqual(["alpha"]);
  });

  it("stops for a file with changes that were not saved", () => {
    const { store, window, blocked } = guarded([tab("alpha")]);
    store.dispatch({ type: "file/unsavedChanged", path: "README.md" });

    window.handler?.();

    expect(window.closed).toBe(0);
    expect(blocked).toEqual([{ working: [], unsavedFile: "README.md" }]);

    store.dispatch({ type: "file/unsavedChanged", path: undefined });
    window.handler?.();
    expect(window.closed).toBe(1);
  });

  it("does not ask again once the user has said to go", async () => {
    const { window } = guarded([tab("alpha", { busy: true })]);
    window.handler?.();

    const store = new Store();
    await new QuitApp(store, window).execute();

    expect(window.closed).toBe(1);
  });

  it("closes without asking once there is nowhere to ask", () => {
    const { quitApp, window, blocked } = guarded([tab("alpha", { busy: true })]);
    quitApp.stopGuarding();
    window.handler?.();
    expect([window.closed, blocked]).toEqual([1, []]);
  });
});
