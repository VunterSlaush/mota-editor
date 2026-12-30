import { describe, expect, it } from "vitest";
import type { ComputerMessage, RemoteTab } from "../../src/core/entities/remote";
import {
  follow,
  type LinkState,
  newPhoneState,
  type PhoneEvent,
  type PhoneState,
  unanswered,
} from "./phoneState";

const online: LinkState = { state: "online", computer: "Desk" };
const offline: LinkState = { state: "offline", computer: "Desk", why: "asleep" };

const after = (...events: PhoneEvent[]): PhoneState =>
  events.reduce(follow, newPhoneState("Desk"));

const link = (state: LinkState): PhoneEvent => ({
  type: "linkChanged",
  link: state,
});
const heard = (message: ComputerMessage): PhoneEvent => ({ type: "heard", message });
const listed = (...ids: string[]): PhoneEvent =>
  heard({ type: "tabs", tabs: ids.map(tab) });
const opened = (tabId: string | null): PhoneEvent => ({ type: "tabOpened", tabId });
const prompted = (id: string): PhoneEvent => ({
  type: "asked",
  command: { type: "send", id, tabId: "t1", text: `text ${id}` },
});
const chatOf = (tabId: string, text: string): PhoneEvent =>
  heard({
    type: "chat",
    tabId,
    first: 0,
    count: 1,
    changes: [{ index: 0, message: { id: "m1", role: "user", text } }],
  });

function tab(id: string): RemoteTab {
  return {
    id,
    label: id,
    provider: "claude",
    status: "idle",
    activity: "",
    busy: false,
    queued: 0,
  };
}

describe("the phone", () => {
  it("shows the chat it opened, and not one it has left", () => {
    const now = after(listed("t1", "t2"), opened("t2"), chatOf("t1", "old"));
    expect(now.chat).toBeNull();
    expect(follow(now, chatOf("t2", "new")).chat?.messages[0].text).toBe("new");
  });

  it("knows where the computer sends alerts, or that it sends none", () => {
    expect(after(listed("t1")).alertChannel).toBe("");
    const on = after(heard({ type: "tabs", tabs: [], alerts: "mota-1" }));
    expect(on.alertChannel).toBe("mota-1");
    expect(follow(on, listed()).alertChannel).toBe("");
  });

  it("knows what is left of the plan, or that nobody says", () => {
    expect(after(listed("t1")).planLimits).toEqual({});
    const claude = [{ label: "5-hour limit", usedPercent: 38, isGeneral: true }];
    const now = after(heard({ type: "tabs", tabs: [], planLimits: { claude } }));
    expect(now.planLimits).toEqual({ claude });
  });

  it("goes back to the list when the tab is closed on the computer", () => {
    const now = after(listed("t1", "t2"), opened("t1"), chatOf("t1", "a"), listed("t2"));
    expect(now).toMatchObject({ openTabId: null, chat: null });
  });

  it("keeps the chat on screen while the computer is away", () => {
    const now = after(
      link(online),
      listed("t1"),
      opened("t1"),
      chatOf("t1", "a"),
      link(offline),
    );
    expect(now.chat?.messages).toHaveLength(1);
    expect(now.tabs).toHaveLength(1);
  });

  it("knows what the computer can be asked, which an older one does not say", () => {
    expect(after(listed("t1")).accepts).toEqual([]);
    const now = after(heard({ type: "tabs", tabs: [], accepts: ["file"] }));
    expect(now.accepts).toEqual(["file"]);
  });

  it("counts connections, however often the same one reports", () => {
    const now = after(link(online), link(online), link(offline), link(online));
    expect(now.connection).toBe(2);
  });

  it("knows what to ask again after a break", () => {
    const now = after(prompted("a"), prompted("b"), heard({ type: "answer", id: "a" }));
    expect(unanswered(now).map((command) => command.id)).toEqual(["b"]);
  });

  it("keeps a refused prompt until its reason is read, without asking again", () => {
    const refused = after(
      prompted("a"),
      heard({ type: "answer", id: "a", refused: "No." }),
    );
    expect(refused.sent).toMatchObject([{ refused: "No." }]);
    expect(unanswered(refused)).toEqual([]);
    expect(follow(refused, { type: "refusalRead", id: "a" }).sent).toEqual([]);
  });

  it("goes to the tab it had opened, which is listed right after", () => {
    const wanted = after(listed("t1"), {
      type: "asked",
      command: { type: "openProject", id: "a", path: "/work/site" },
    });
    const now = follow(wanted, heard({ type: "answer", id: "a", tabId: "t2" }));
    expect(now).toMatchObject({ openTabId: "t2", sent: [] });
    expect(follow(now, listed("t1", "t2")).openTabId).toBe("t2");
  });

  it("skips what a newer computer says that it does not know", () => {
    const news = { type: "news" } as unknown as ComputerMessage;
    expect(after(heard(news))).toEqual(newPhoneState("Desk"));
  });
});
