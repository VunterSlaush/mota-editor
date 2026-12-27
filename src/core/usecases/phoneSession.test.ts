import { beforeEach, describe, expect, it } from "vitest";
import { assistantMessage, type ChatMessage, userMessage } from "../entities/message";
import { newProject } from "../entities/project";
import { type ComputerMessage, foldChat, type RemoteChat } from "../entities/remote";
import { defaultSettings, projectDefaults, tabById } from "../state/appState";
import { Store } from "../state/store";
import { OPENING_MESSAGES, PhoneSession } from "./phoneSession";

/** Takes one message at a time, and folds the chats as the phone does. */
class FakePhone {
  readonly heard: ComputerMessage[] = [];
  chat: RemoteChat | null = null;
  private waiting: (() => void)[] | null = null;
  gone = false;

  readonly take = async (message: ComputerMessage) => {
    if (this.gone) throw new Error("closed");
    this.heard.push(message);
    if (message.type === "chat") this.chat = foldChat(this.chat, message);
    if (this.waiting) {
      await new Promise<void>((resolve) => this.waiting?.push(resolve));
    }
  };

  slowDown() {
    this.waiting = [];
  }

  speedUp() {
    for (const taken of this.waiting ?? []) taken();
    this.waiting = null;
  }

  kinds() {
    return this.heard.map((message) => message.type);
  }

  texts() {
    return this.chat?.messages.map((message) => message.text);
  }
}

/** Lets everything that is ready to happen, happen. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("PhoneSession", () => {
  let store: Store;
  let phone: FakePhone;
  let session: PhoneSession;

  const say = (message: ChatMessage) =>
    store.dispatch({ type: "chat/messageAppended", tabId: "t1", message });
  const load = (sessionId: string, count: number) =>
    store.dispatch({
      type: "chat/transcriptLoaded",
      tabId: "t1",
      sessionId,
      messages: Array.from({ length: count }, (_, i) => ({
        ...userMessage(`${sessionId} ${i}`),
        id: `${sessionId}-${i}`,
      })),
      plan: [],
    });

  beforeEach(async () => {
    store = new Store();
    const project = newProject("t1", "/work/shop", projectDefaults(defaultSettings));
    store.dispatch({ type: "tab/opened", project });
    phone = new FakePhone();
    session = new PhoneSession(store, phone.take);
    await settled();
  });

  it("starts with the tabs, and says nothing more until one changes", async () => {
    store.dispatch({ type: "settings/changed", patch: { zoomLevel: 2 } });
    await settled();
    expect(phone.kinds()).toEqual(["tabs"]);
    store.dispatch({ type: "tab/labelChanged", tabId: "t1", label: "Shop" });
    await settled();
    expect(phone.kinds()).toEqual(["tabs", "tabs"]);
  });

  it("sends a chat only to a phone that has it open", async () => {
    say(userMessage("hello"));
    await settled();
    expect(phone.kinds()).not.toContain("chat");
    session.watch("t1");
    await settled();
    expect(phone.texts()).toEqual(["hello"]);
    session.watch(null);
    say(userMessage("more"));
    await settled();
    expect(phone.texts()).toEqual(["hello"]);
  });

  it.each(["t1", null])(
    "always answers a phone that looks at %s again",
    async (tabId) => {
      session.watch(tabId);
      await settled();
      const [before, chat] = [phone.heard.length, phone.chat];
      session.watch(tabId);
      await settled();
      expect(phone.heard.length).toBeGreaterThan(before);
      expect(phone.chat).toEqual(chat);
    },
  );

  it("opens an empty chat as an empty chat", async () => {
    session.watch("t1");
    await settled();
    expect(phone.chat).toEqual({ tabId: "t1", first: 0, messages: [] });
  });

  it("follows an answer as it is written, sending only what is new", async () => {
    say(assistantMessage("One"));
    session.watch("t1");
    await settled();
    store.dispatch({ type: "chat/assistantDelta", tabId: "t1", text: " two" });
    await settled();
    expect(phone.heard.at(-1)).toMatchObject({ changes: [{ index: 0, more: " two" }] });
    expect(phone.texts()).toEqual(["One two"]);
  });

  it("sends a slow phone one large update instead of many small ones", async () => {
    session.watch("t1");
    await settled();
    phone.slowDown();
    const before = phone.heard.length;
    for (const text of ["a", "b", "c", "d"]) {
      say(userMessage(text));
      await settled();
    }
    expect(phone.heard.length).toBe(before + 1);
    phone.speedUp();
    await settled();
    expect(phone.heard.length).toBe(before + 2);
    expect(phone.texts()).toEqual(["a", "b", "c", "d"]);
  });

  it("opens a long chat at its end, and keeps up from there", async () => {
    load("old", OPENING_MESSAGES + 50);
    session.watch("t1");
    await settled();
    expect(phone.chat?.first).toBe(50);
    expect(phone.texts()?.length).toBe(OPENING_MESSAGES);
    say(userMessage("new"));
    await settled();
    expect(phone.chat?.first).toBe(50);
    expect(phone.texts()?.at(-1)).toBe("new");
  });

  it.each([3, OPENING_MESSAGES * 2])(
    "starts over when the tab goes to another chat, of %i messages",
    async (count) => {
      load("old", 5);
      session.watch("t1");
      await settled();
      load("other", count);
      await settled();
      expect(phone.texts()?.at(-1)).toBe(`other ${count - 1}`);
      expect(phone.texts()?.length).toBe(Math.min(count, OPENING_MESSAGES));
      expect(phone.texts()?.every((text) => text.startsWith("other"))).toBe(true);
    },
  );

  it("drops what a rewind took back", async () => {
    load("old", 5);
    session.watch("t1");
    await settled();
    const { messages } = tabById(store.getState(), "t1")!;
    store.dispatch({ type: "chat/rewound", tabId: "t1", messageId: messages[2].id });
    await settled();
    expect(phone.texts()).toEqual(["old 0", "old 1"]);
  });

  it("answers a command before anything else", async () => {
    phone.slowDown();
    store.dispatch({ type: "tab/labelChanged", tabId: "t1", label: "Shop" });
    await settled();
    store.dispatch({ type: "tab/labelChanged", tabId: "t1", label: "Shop 2" });
    session.answer("c1", undefined);
    session.answer("c2", "No.");
    phone.speedUp();
    await settled();
    expect(phone.heard.slice(-3)).toMatchObject([
      { type: "answer", id: "c1" },
      { type: "answer", id: "c2", refused: "No." },
      { type: "tabs" },
    ]);
  });

  it("goes quiet once the phone is gone", async () => {
    phone.gone = true;
    say(userMessage("hello"));
    store.dispatch({ type: "tab/labelChanged", tabId: "t1", label: "Shop" });
    await settled();
    phone.gone = false;
    store.dispatch({ type: "tab/labelChanged", tabId: "t1", label: "Shop 2" });
    await settled();
    expect(phone.kinds()).toEqual(["tabs"]);
  });

  it("goes quiet once it is closed", async () => {
    session.close();
    store.dispatch({ type: "tab/labelChanged", tabId: "t1", label: "Shop" });
    await settled();
    expect(phone.kinds()).toEqual(["tabs"]);
  });
});
