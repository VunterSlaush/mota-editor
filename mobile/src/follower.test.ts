import { beforeEach, describe, expect, it } from "vitest";
import type {
  ComputerMessage,
  PhoneMessage,
  RemoteTab,
} from "../../src/core/entities/remote";
import { Follower } from "./follower";
import type { LinkState } from "./phoneState";

const online: LinkState = { state: "online", computer: "Desk" };
const offline: LinkState = { state: "offline", computer: "Desk", why: "asleep" };
const tabs = (...ids: string[]): ComputerMessage => ({
  type: "tabs",
  tabs: ids.map((id) => ({ id }) as RemoteTab),
});

describe("Follower", () => {
  let said: PhoneMessage[];
  let changes: number;
  let desk: Follower;
  let computers: ConstructorParameters<typeof Follower>[1];

  beforeEach(() => {
    said = [];
    changes = 0;
    computers = {
      isAPhone: false,
      say: async (id: string, message: PhoneMessage) => {
        expect(id).toBe("d1");
        said.push(message);
      },
      showPage: async () => null,
    };
    desk = new Follower({ id: "d1", name: "Desk" }, computers, () => {
      changes += 1;
    });
  });

  it("starts by saying which computer it is after", () => {
    expect(desk.now.link).toEqual({ state: "connecting", computer: "Desk" });
    expect(said).toEqual([]);
  });

  it("says which chat is open, on each connection and each change of it", () => {
    desk.openTab("t1");
    expect(said).toEqual([]);
    desk.linkChanged(online);
    expect(said).toEqual([{ type: "watch", tabId: "t1" }]);
    desk.linkChanged(online); // only a new measurement of the same link
    expect(said).toHaveLength(1);
    desk.openTab(null);
    expect(said.at(-1)).toEqual({ type: "watch", tabId: null });
    expect(changes).toBe(4);
  });

  it("stops watching a tab that was closed on the computer", () => {
    desk.linkChanged(online);
    desk.heard(tabs("t1", "t2"));
    desk.openTab("t1");
    desk.heard(tabs("t2"));
    expect(desk.now.openTabId).toBeNull();
    expect(said.at(-1)).toEqual({ type: "watch", tabId: null });
  });

  it("asks at once when connected, and again after a break until answered", () => {
    desk.linkChanged(online);
    const first = desk.ask({ type: "stop", tabId: "t1" });
    const second = desk.ask({ type: "send", tabId: "t1", text: "hi" });
    desk.heard({ type: "answer", id: first });
    desk.linkChanged(offline);
    said.length = 0;
    const third = desk.ask({ type: "stop", tabId: "t2" });
    expect(said).toEqual([]);
    desk.linkChanged(online);
    expect(said.map((message) => "id" in message && message.id)).toEqual([
      false, // what is open
      second,
      third,
    ]);
  });

  it("asks for files again too", async () => {
    desk.linkChanged(online);
    const file = desk.library.open("t1", "a.md");
    desk.linkChanged(offline);
    said.length = 0;
    desk.linkChanged(online);
    const question = said.find((message) => message.type === "open");
    if (question?.type !== "open") throw new Error("not asked again");
    desk.heard({ type: "file", id: question.id, data: "aGk=" });
    expect(await file).toBe("aGk=");
  });

  it("says on a phone whether anybody looks, to a computer that wants to know", () => {
    const phone = new Follower(
      { id: "d1", name: "Desk" },
      { ...computers, isAPhone: true },
      () => {},
    );
    phone.linkChanged(online);
    expect(said).toEqual([{ type: "watch", tabId: null, looking: true }]);
    phone.putAway();
    expect(said).toHaveLength(1); // an older one would send everything again
    phone.heard({ type: "tabs", tabs: [], accepts: ["alerts"] });
    phone.putAway();
    expect(said.at(-1)).toEqual({ type: "watch", tabId: null, looking: false });
    // Back on a new link, but still in a pocket.
    phone.linkChanged(offline);
    phone.linkChanged(online);
    expect(said.at(-1)).toEqual({ type: "watch", tabId: null, looking: false });
    phone.woke();
    expect(said.at(-1)).toEqual({ type: "watch", tabId: null, looking: true });
  });

  it("asks for the open chat when the device wakes, to see who is still there", () => {
    desk.linkChanged(online);
    desk.openTab("t1");
    said.length = 0;
    desk.woke();
    expect(said).toEqual([{ type: "watch", tabId: "t1" }]);
    desk.linkChanged(offline);
    desk.woke();
    expect(said).toHaveLength(1);
  });
});
