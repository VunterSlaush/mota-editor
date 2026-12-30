import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  approvalMessage,
  assistantMessage,
  errorMessage,
  userMessage,
} from "../entities/message";
import { newProject } from "../entities/project";
import type { PhoneAlert, PhoneAlertPort } from "../ports/phoneAlertPort";
import {
  type AppSettings,
  defaultSettings,
  projectDefaults,
  type RemotePhone,
} from "../state/appState";
import { Store } from "../state/store";
import { ALERT_DELAY_MS, PhoneAlerts } from "./phoneAlerts";

class FakeAlertPort implements PhoneAlertPort {
  readonly sent: [string, PhoneAlert][] = [];
  inputAt = 0;
  problem: string | null = null;

  async send(channel: string, alert: PhoneAlert): Promise<void> {
    if (this.problem) throw this.problem;
    this.sent.push([channel, alert]);
  }

  lastInputAt(): number {
    return this.inputAt;
  }
}

describe("PhoneAlerts", () => {
  let store: Store;
  let port: FakeAlertPort;
  let alerts: PhoneAlerts;
  let channels = 0;

  const kinds = () => port.sent.map(([, alert]) => alert);
  const busy = (isBusy: boolean, tabId = "t1") =>
    store.dispatch({ type: "chat/busyChanged", tabId, busy: isBusy, at: Date.now() });
  const say = (message: ReturnType<typeof userMessage>, tabId = "t1") =>
    store.dispatch({ type: "chat/messageAppended", tabId, message });
  const askPermission = () =>
    say(
      approvalMessage("Edit a.ts", {
        requestId: "r1",
        toolCallId: "c1",
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      }),
    );
  const phoneLooks = (looksAt: RemotePhone["looksAt"]) =>
    store.dispatch({
      type: "remote/changed",
      patch: { phones: [{ id: "p1", name: "Phone", connected: true, looksAt }] },
    });
  const later = (ms = ALERT_DELAY_MS) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    store = new Store();
    for (const id of ["t1", "t2"]) {
      const project = newProject(id, `/work/${id}`, projectDefaults(defaultSettings));
      store.dispatch({ type: "tab/opened", project });
    }
    store.dispatch({ type: "remote/changed", patch: { status: "on" } });
    port = new FakeAlertPort();
    const updateSettings = {
      execute: async (patch: Partial<AppSettings>) =>
        store.dispatch({ type: "settings/changed", patch }),
    };
    channels = 0;
    alerts = new PhoneAlerts(store, port, updateSettings, () => {
      channels += 1;
      return `mota-${channels}`;
    });
    alerts.watch();
    await alerts.turnOn();
  });

  afterEach(() => vi.useRealTimers());

  it("says that an agent waits, once, and only after a while", async () => {
    busy(true);
    askPermission();
    await later(ALERT_DELAY_MS - 1);
    expect(port.sent).toEqual([]);
    await later(1);
    expect(port.sent).toEqual([["mota-1", "waiting"]]);
    await later(ALERT_DELAY_MS * 10);
    expect(port.sent).toHaveLength(1);
  });

  it("says that an agent finished, or failed", async () => {
    busy(true);
    say(assistantMessage("Done."));
    busy(false);
    await later();
    busy(true);
    say(errorMessage("Out of credit."));
    busy(false);
    await later();
    expect(kinds()).toEqual(["finished", "failed"]);
  });

  it("does not call it finished when the next prompt is already running", async () => {
    busy(true);
    busy(false);
    busy(true);
    await later();
    expect(port.sent).toEqual([]);
  });

  it("does not tell the user that they stopped the agent themselves", async () => {
    const prompt = { ...userMessage("hi"), turn: { sentAt: 1 } } as ReturnType<
      typeof userMessage
    >;
    say(prompt);
    busy(true);
    busy(false);
    store.dispatch({
      type: "chat/turnMetaCompleted",
      tabId: "t1",
      messageId: prompt.id,
      patch: { durationMs: 1, stopReason: "cancelled" },
    });
    await later();
    expect(port.sent).toEqual([]);
  });

  it("keeps quiet when it was answered in time", async () => {
    busy(true);
    askPermission();
    store.dispatch({
      type: "chat/approvalResolved",
      tabId: "t1",
      requestId: "r1",
      optionId: "allow",
    });
    await later();
    expect(port.sent).toEqual([]);
  });

  it("keeps quiet for somebody who is at the computer, but not who has left", async () => {
    port.inputAt = Date.now() - 1; // the last thing they did before
    busy(true);
    busy(false);
    await later();
    expect(kinds()).toEqual(["finished"]);
    busy(true);
    busy(false);
    port.inputAt = Date.now() + 5_000;
    await later();
    expect(port.sent).toHaveLength(1);
  });

  it("keeps quiet when the phone shows it, but not when it shows another chat", async () => {
    const finishWhilePhoneLooksAt = async (looksAt: RemotePhone["looksAt"]) => {
      port.sent.length = 0;
      phoneLooks(looksAt);
      busy(true);
      busy(false);
      await later();
      return kinds();
    };
    expect(await finishWhilePhoneLooksAt("t1")).toEqual([]);
    expect(await finishWhilePhoneLooksAt(null)).toEqual([]); // the list of tabs
    expect(await finishWhilePhoneLooksAt("t2")).toEqual(["finished"]);
    expect(await finishWhilePhoneLooksAt(undefined)).toEqual(["finished"]);
  });

  it("is about each tab on its own", async () => {
    busy(true);
    busy(true, "t2");
    busy(false);
    askPermission();
    busy(false, "t2");
    await later();
    expect(kinds().sort()).toEqual(["finished", "waiting"]);
  });

  it("says nothing about what was there before it was turned on", async () => {
    await alerts.turnOff();
    busy(true);
    askPermission();
    await alerts.turnOn();
    say(assistantMessage("Still waiting."));
    await later();
    expect(port.sent).toEqual([]);
  });

  it("says nothing while it is off, or remote control is", async () => {
    busy(true);
    busy(false);
    await alerts.turnOff();
    await later();
    await alerts.turnOn();
    busy(true);
    busy(false);
    store.dispatch({ type: "remote/changed", patch: { status: "off" } });
    await later();
    expect(port.sent).toEqual([]);
  });

  it("forgets a tab that is closed", async () => {
    busy(true);
    busy(false);
    store.dispatch({ type: "tab/closed", tabId: "t1" });
    await later();
    expect(port.sent).toEqual([]);
  });

  it("keeps its channel until it is turned off, and then takes another", async () => {
    await alerts.turnOn();
    expect(store.getState().settings.alertChannel).toBe("mota-1");
    await alerts.turnOff();
    expect(store.getState().settings.alertChannel).toBe("");
    await alerts.turnOn();
    expect(store.getState().settings.alertChannel).toBe("mota-2");
  });

  it("sends a test at once, whoever is looking, and says why it cannot", async () => {
    phoneLooks(null);
    await alerts.test();
    expect(port.sent).toEqual([["mota-1", "test"]]);
    port.problem = "ntfy could not be reached.";
    await expect(alerts.test()).rejects.toBe("ntfy could not be reached.");
    await alerts.turnOff();
    await expect(alerts.test()).rejects.toMatch(/off/);
  });

  it("goes on after an alert that did not get out", async () => {
    port.problem = "ntfy could not be reached.";
    busy(true);
    busy(false);
    await later();
    port.problem = null;
    busy(true);
    busy(false);
    await later();
    expect(kinds()).toEqual(["finished"]);
  });
});
