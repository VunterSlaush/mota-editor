import { describe, expect, it } from "vitest";
import type { Conversation, ConversationEvent, LinkState } from "./conversation";
import { emptyConversation, follow, undelivered } from "./conversation";

const online: LinkState = { state: "online", computer: "Desk" };
const offline: LinkState = { state: "offline", computer: "Desk", why: "asleep" };

const after = (...events: ConversationEvent[]): Conversation =>
  events.reduce(follow, emptyConversation);

const link = (state: LinkState): ConversationEvent => ({
  type: "linkChanged",
  link: state,
});
const said = (id: string): ConversationEvent => ({
  type: "said",
  id,
  text: `text ${id}`,
});
const answered = (id: string): ConversationEvent => ({
  type: "heard",
  message: { type: "said", id, reply: `reply ${id}` },
});
const tick = (count: number): ConversationEvent => ({
  type: "heard",
  message: { type: "tick", count },
});

describe("a conversation", () => {
  it("shows what I said at once, before the computer has it", () => {
    const [line] = after(link(online), said("a")).lines;
    expect(line).toMatchObject({ from: "me", text: "text a", delivered: false });
  });

  it("marks it delivered when the answer comes", () => {
    const { lines } = after(link(online), said("a"), answered("a"));
    expect(lines.map((line) => [line.from, line.delivered])).toEqual([
      ["me", true],
      ["computer", true],
    ]);
  });

  it("knows what to send again after a break", () => {
    const now = after(link(online), said("a"), answered("a"), link(offline), said("b"));
    expect(undelivered(now).map((line) => line.id)).toEqual(["b"]);
  });

  it("shows one answer when the same prompt was sent twice", () => {
    const now = after(link(online), said("a"), answered("a"), answered("a"));
    expect(now.lines).toHaveLength(2);
  });

  it("keeps the chat while the computer is away", () => {
    const now = after(link(online), said("a"), answered("a"), link(offline));
    expect(now.lines).toHaveLength(2);
  });

  it("counts each time the link comes back, but not the first time it opens", () => {
    const connecting: LinkState = { state: "connecting", computer: "Desk" };
    const now = after(link(connecting), link(online), tick(1), link(online));
    expect(now.returns).toBe(0);
    expect(
      [link(offline), link(connecting), link(online)].reduce(follow, now),
    ).toMatchObject({ returns: 1 });
  });

  it("starts empty again once the computer is forgotten", () => {
    const now = after(link(online), said("a"), { type: "linkChanged", link: null });
    expect(now).toEqual(emptyConversation);
  });
});
