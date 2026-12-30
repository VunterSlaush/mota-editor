import { beforeEach, describe, expect, it } from "vitest";
import { assistantMessage, type ChatMessage, userMessage } from "../entities/message";
import { newProject } from "../entities/project";
import {
  type ComputerMessage,
  foldChat,
  PHONE_REQUESTS,
  type RemoteChat,
} from "../entities/remote";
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

  it("tells how much is left of the plan when that changes", async () => {
    const limits = [{ label: "5-hour limit", usedPercent: 38, isGeneral: true }];
    store.dispatch({ type: "planLimits/reported", provider: "claude", limits });
    await settled();
    expect(phone.kinds()).toEqual(["tabs", "tabs"]);
    expect(phone.heard.at(-1)).toMatchObject({ planLimits: { claude: limits } });

    store.dispatch({ type: "planLimits/reported", provider: "claude", limits });
    await settled();
    expect(phone.heard).toHaveLength(2);
  });

  it("starts with the tabs, and says nothing more until one changes", async () => {
    store.dispatch({ type: "settings/changed", patch: { zoomLevel: 2 } });
    await settled();
    expect(phone.kinds()).toEqual(["tabs"]);
    store.dispatch({ type: "tab/labelChanged", tabId: "t1", label: "Shop" });
    await settled();
    expect(phone.kinds()).toEqual(["tabs", "tabs"]);
  });

  it("says what it can be asked, for a phone that is newer or older", () => {
    expect(phone.heard[0]).toMatchObject({ accepts: PHONE_REQUESTS });
  });

  it("says where alerts go, and when that changes", async () => {
    expect(phone.heard[0]).not.toHaveProperty("alerts");
    store.dispatch({ type: "settings/changed", patch: { alertChannel: "mota-1" } });
    await settled();
    expect(phone.heard.at(-1)).toMatchObject({ type: "tabs", alerts: "mota-1" });
    store.dispatch({ type: "settings/changed", patch: { alertChannel: "" } });
    await settled();
    expect(phone.heard.at(-1)).not.toHaveProperty("alerts");
    expect(phone.kinds()).toEqual(["tabs", "tabs", "tabs"]);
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
    expect(phone.chat).toEqual({ tabId: "t1", first: 0, messages: [], queued: [] });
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

  describe("with prompts waiting behind the turn", () => {
    const queue = (prompt: string, attachments: string[] = []) =>
      store.dispatch({ type: "chat/promptQueued", tabId: "t1", prompt, attachments });

    it("sends them with the chat, wherever they were written", async () => {
      say(userMessage("hello"));
      queue("then this", ["/tmp/a.png"]);
      session.watch("t1");
      await settled();
      expect(phone.chat?.queued).toEqual([{ text: "then this", files: ["a.png"] }]);
      queue("and that");
      await settled();
      expect(phone.chat?.queued?.map(({ text }) => text)).toEqual([
        "then this",
        "and that",
      ]);
      expect(phone.texts()).toEqual(["hello"]);
    });

    it("turns one into a message in the same update", async () => {
      queue("then this");
      session.watch("t1");
      await settled();
      phone.heard.length = 0;
      store.dispatch({ type: "chat/queueShifted", tabId: "t1" });
      say(userMessage("then this"));
      await settled();
      expect(phone.kinds()).toEqual(["tabs", "chat"]);
      expect(phone.chat?.queued).toEqual([]);
      expect(phone.texts()).toEqual(["then this"]);
    });

    it("does not repeat them while an answer is written", async () => {
      queue("then this");
      say(assistantMessage("one"));
      session.watch("t1");
      await settled();
      phone.heard.length = 0;
      store.dispatch({ type: "chat/assistantDelta", tabId: "t1", text: " two" });
      await settled();
      expect(phone.heard.at(-1)).not.toHaveProperty("queued");
      expect(phone.chat?.queued).toHaveLength(1);
    });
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
    session.answer({ type: "answer", id: "c1" });
    session.answer({ type: "answer", id: "c2", refused: "No." });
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
