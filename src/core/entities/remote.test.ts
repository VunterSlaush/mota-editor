import { describe, expect, it } from "vitest";
import { foldChat, phoneMessage, type RemoteChat, type RemoteMessage } from "./remote";

const said = (id: string, text: string): RemoteMessage => ({
  id,
  role: "assistant",
  text,
});

describe("phoneMessage", () => {
  it.each([
    { type: "watch", tabId: "t1" },
    { type: "watch", tabId: null },
    { type: "send", id: "1", tabId: "t1", text: "hello" },
    { type: "stop", id: "1", tabId: "t1" },
    { type: "approve", id: "1", tabId: "t1", requestId: "r", optionId: "allow" },
    { type: "reply", id: "1", tabId: "t1", requestId: "r", answers: { q: "yes" } },
    { type: "link", id: "1", tabId: "t1", requestId: "r", action: "decline" },
  ])("reads $type", (message) => {
    expect(phoneMessage(message)).toEqual(message);
  });

  it.each([
    ["nothing", null],
    ["a plain string", "send"],
    ["something not on the list", { type: "openTerminal", id: "1", tabId: "t1" }],
    ["a command without an id", { type: "stop", tabId: "t1" }],
    ["an empty prompt", { type: "send", id: "1", tabId: "t1", text: "" }],
    ["a prompt that is not text", { type: "send", id: "1", tabId: "t1", text: {} }],
    [
      "an approval without a choice",
      { type: "approve", id: "1", tabId: "t", requestId: "r" },
    ],
    [
      "answers that are not text",
      { type: "reply", id: "1", tabId: "t", requestId: "r", answers: { q: 1 } },
    ],
    [
      "an unknown answer to a link",
      { type: "link", id: "1", tabId: "t", requestId: "r", action: "open" },
    ],
  ])("refuses %s", (_, message) => {
    expect(phoneMessage(message)).toBeNull();
  });

  it("drops fields nobody asked for", () => {
    const read = phoneMessage({
      type: "stop",
      id: "1",
      tabId: "t1",
      permission: "bypass",
    });
    expect(read).toEqual({ type: "stop", id: "1", tabId: "t1" });
  });
});

describe("foldChat", () => {
  const chat: RemoteChat = {
    tabId: "t1",
    first: 3,
    messages: [said("a", "one"), said("b", "two")],
  };
  const update = (changes: Parameters<typeof foldChat>[1]["changes"], count = 5) =>
    ({ type: "chat", tabId: "t1", first: 3, count, changes }) as const;

  it("adds to the end of a message that is still being written", () => {
    const after = foldChat(chat, update([{ index: 4, more: " and" }]));
    expect(after?.messages.map((m) => m.text)).toEqual(["one", "two and"]);
  });

  it("replaces one message and appends another", () => {
    const changes = [
      { index: 3, message: said("a", "ONE") },
      { index: 5, message: said("c", "three") },
    ];
    const after = foldChat(chat, update(changes, 6));
    expect(after?.messages.map((m) => m.text)).toEqual(["ONE", "two", "three"]);
  });

  it("forgets what was rewound", () => {
    expect(foldChat(chat, update([], 4))?.messages).toHaveLength(1);
  });

  it("starts over for another tab", () => {
    const other = {
      type: "chat",
      tabId: "t2",
      first: 3,
      count: 4,
      changes: [{ index: 3, message: said("z", "other") }],
    } as const;
    expect(foldChat(chat, other)?.messages.map((m) => m.id)).toEqual(["z"]);
  });

  it("waits for the whole chat when it only has news of a part", () => {
    expect(foldChat(null, update([{ index: 4, more: " and" }]))).toBeNull();
  });
});
