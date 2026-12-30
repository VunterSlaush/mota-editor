import { beforeEach, describe, expect, it } from "vitest";
import {
  approvalMessage,
  type ChatMessage,
  linkMessage,
  questionMessage,
} from "../entities/message";
import { newProject } from "../entities/project";
import type { NotificationPort, WaitingAgent } from "../ports/notificationPort";
import { defaultSettings, projectDefaults, type RemotePhone } from "../state/appState";
import { Store } from "../state/store";
import { WaitingAlerts } from "./waitingAlerts";

class FakeNotifications implements NotificationPort {
  readonly waiting: WaitingAgent[] = [];
  problem: string | null = null;

  async turnCompleted(): Promise<void> {}
  async show(): Promise<void> {}
  async agentWaiting(agent: WaitingAgent): Promise<void> {
    if (this.problem) throw this.problem;
    this.waiting.push(agent);
  }
}

const permission = (requestId: string, title = "Run npm test") =>
  approvalMessage(title, {
    requestId,
    toolCallId: `c-${requestId}`,
    options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
  });

describe("WaitingAlerts", () => {
  let store: Store;
  let notifications: FakeNotifications;

  const say = (message: ChatMessage, tabId = "t1") =>
    store.dispatch({ type: "chat/messageAppended", tabId, message });
  const allow = (requestId: string) =>
    store.dispatch({
      type: "chat/approvalResolved",
      tabId: "t1",
      requestId,
      optionId: "allow",
    });
  const phoneLooks = (looksAt: RemotePhone["looksAt"]) =>
    store.dispatch({
      type: "remote/changed",
      patch: { phones: [{ id: "p1", name: "Phone", connected: true, looksAt }] },
    });
  const requests = () => notifications.waiting.map(({ request }) => request);

  beforeEach(() => {
    store = new Store();
    for (const id of ["t1", "t2"]) {
      const project = newProject(id, `/work/${id}`, projectDefaults(defaultSettings));
      store.dispatch({ type: "tab/opened", project });
    }
    store.dispatch({ type: "tab/activated", tabId: "t2" });
    notifications = new FakeNotifications();
    new WaitingAlerts(store, notifications).watch();
  });

  it("says which agent waits, and for what", () => {
    say(permission("r1"));
    expect(notifications.waiting).toEqual([
      {
        projectName: "t1",
        providerName: "Claude",
        request: "Run npm test",
        tabActive: false,
      },
    ]);
  });

  it("speaks up for a question and for a link too", () => {
    say(questionMessage("Which database?", "q1", []));
    say(
      linkMessage("Sign in to Linear", {
        requestId: "l1",
        elicitationId: "e1",
        url: "https://example.com",
      }),
      "t2",
    );
    expect(requests()).toEqual(["Which database?", "Sign in to Linear"]);
    expect(notifications.waiting[1].tabActive).toBe(true);
  });

  it("says it once for all that waits in a tab, and again after an answer", () => {
    say(permission("r1", "First"));
    say(permission("r2", "Second"));
    allow("r1");
    allow("r2");
    say(permission("r3", "Third"));
    expect(requests()).toEqual(["First", "Third"]);
  });

  it("keeps quiet about what a phone has on screen", () => {
    phoneLooks("t1");
    say(permission("r1"));
    phoneLooks("t2");
    allow("r1");
    say(permission("r2", "Second"));
    expect(requests()).toEqual(["Second"]);
  });

  it("says nothing of what an old conversation was once waiting for", () => {
    store.dispatch({
      type: "chat/transcriptLoaded",
      tabId: "t1",
      sessionId: "h1",
      messages: [permission("r1"), questionMessage("Which database?", "q1", [])],
    });
    expect(requests()).toEqual([]);
  });

  it("does not mind when the notification cannot be shown", async () => {
    notifications.problem = "not allowed";
    say(permission("r1"));
    await Promise.resolve();
    expect(notifications.waiting).toEqual([]);
  });
});
