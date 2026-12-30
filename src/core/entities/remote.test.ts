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
    { type: "watch", tabId: "t1", looking: true },
    { type: "watch", tabId: null, looking: false },
    { type: "alerts", id: "1", want: "on" },
    { type: "alerts", id: "1", want: "test" },
    { type: "send", id: "1", tabId: "t1", text: "hello" },
    { type: "send", id: "1", tabId: "t1", text: "look", files: ["f1", "f2"] },
    { type: "send", id: "1", tabId: "t1", text: "", files: ["f1"] },
    { type: "file", id: "f1", tabId: "t1", name: "a.png", data: "aGk=" },
    { type: "open", id: "1", tabId: "t1", path: "docs/slides.html" },
    { type: "find", id: "1", tabId: "t1", text: "slides" },
    { type: "find", id: "1", tabId: "t1", text: "" },
    { type: "commands", id: "1", tabId: "t1" },
    { type: "folder", id: "1", path: null },
    { type: "folder", id: "1", path: "" },
    { type: "folder", id: "1", path: "/work" },
    { type: "openProject", id: "1", path: "/work/shop" },
    { type: "openProject", id: "1", path: "/work/shop", trusted: true },
    { type: "createFolder", id: "1", within: "/work", name: "shop" },
    { type: "stop", id: "1", tabId: "t1" },
    { type: "unqueue", id: "1", tabId: "t1", index: 0, text: "then test it" },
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
    ["alerts of another kind", { type: "alerts", id: "1", want: "https://a.b" }],
    ["an empty prompt", { type: "send", id: "1", tabId: "t1", text: "" }],
    ["a prompt that is not text", { type: "send", id: "1", tabId: "t1", text: {} }],
    [
      "files that are not ids",
      { type: "send", id: "1", tabId: "t1", text: "look", files: [{ path: "/etc" }] },
    ],
    [
      "a prompt with neither text nor files",
      { type: "send", id: "1", tabId: "t1", text: "", files: [] },
    ],
    ["a tab on no folder", { type: "openProject", id: "1", path: "" }],
    [
      "a folder without a name",
      { type: "createFolder", id: "1", within: "/w", name: "" },
    ],
    ["a folder in no place", { type: "createFolder", id: "1", name: "shop" }],
    ["looking in no place", { type: "folder", id: "1" }],
    ["opening nothing", { type: "open", id: "1", tabId: "t1", path: "" }],
    ["looking for what is not text", { type: "find", id: "1", tabId: "t1", text: 1 }],
    ["a file without a name", { type: "file", id: "f1", tabId: "t1", data: "aGk=" }],
    ["an empty file", { type: "file", id: "f1", tabId: "t1", name: "a", data: "" }],
    [
      "a place in the queue that is none",
      { type: "unqueue", id: "1", tabId: "t1", index: -1, text: "then test it" },
    ],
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

  it("keeps what is queued until it hears otherwise", () => {
    const queued = [{ text: "then this" }];
    const waiting = foldChat(chat, { ...update([]), queued });
    expect(waiting?.queued).toEqual(queued);
    expect(waiting?.messages).toEqual(chat.messages);
    const later = foldChat(waiting, update([{ index: 4, more: " and" }]));
    expect(later?.queued).toEqual(queued);
    expect(foldChat(later, { ...update([]), queued: [] })?.queued).toEqual([]);
  });

  it("takes nothing queued along to another tab", () => {
    const waiting = { ...chat, queued: [{ text: "then this" }] };
    const other = { type: "chat", tabId: "t2", first: 0, count: 0, changes: [] } as const;
    expect(foldChat(waiting, other)?.queued).toBeUndefined();
  });

  it("waits for the whole chat when it only has news of a part", () => {
    expect(foldChat(null, update([{ index: 4, more: " and" }]))).toBeNull();
  });
});
