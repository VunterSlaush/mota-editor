/**
 * What the screen shows, and how it changes. No React and no Tauri, so
 * that losing the connection can be tested without losing one.
 */

export type LinkState =
  | { readonly state: "connecting"; readonly computer: string }
  | {
      readonly state: "online";
      readonly computer: string;
      readonly route?: "direct" | "relayed";
      readonly roundTripMs?: number;
    }
  | { readonly state: "offline"; readonly computer: string; readonly why: string }
  | { readonly state: "refused"; readonly computer: string; readonly why: string };

export type ComputerMessage =
  | { readonly type: "tick"; readonly count: number }
  | { readonly type: "said"; readonly id: string; readonly reply: string };

export interface Line {
  readonly id: string;
  readonly from: "me" | "computer";
  readonly text: string;
  /** Ours only: whether the computer has said it got it. */
  readonly delivered: boolean;
}

export interface Conversation {
  readonly link: LinkState | null;
  readonly lines: readonly Line[];
  /** Seconds the computer has counted on this connection. */
  readonly ticks: number;
  /** How many times the link came back, since the app opened. */
  readonly returns: number;
}

export type ConversationEvent =
  | { readonly type: "linkChanged"; readonly link: LinkState | null }
  | { readonly type: "heard"; readonly message: ComputerMessage }
  | { readonly type: "said"; readonly id: string; readonly text: string };

export const emptyConversation: Conversation = {
  link: null,
  lines: [],
  ticks: 0,
  returns: 0,
};

export function follow(now: Conversation, event: ConversationEvent): Conversation {
  switch (event.type) {
    case "linkChanged":
      return withLink(now, event.link);
    case "heard":
      return withHeard(now, event.message);
    case "said":
      return {
        ...now,
        lines: [
          ...now.lines,
          { id: event.id, from: "me", text: event.text, delivered: false },
        ],
      };
  }
}

/** What to send again after a break: all we said and got no answer to. */
export function undelivered(now: Conversation): readonly Line[] {
  return now.lines.filter((line) => line.from === "me" && !line.delivered);
}

function withLink(now: Conversation, link: LinkState | null): Conversation {
  if (link === null) return emptyConversation;
  const cameBack =
    link.state === "online" && now.link !== null && now.link.state !== "online";
  return {
    ...now,
    link,
    returns: cameBack && now.ticks > 0 ? now.returns + 1 : now.returns,
  };
}

function withHeard(now: Conversation, message: ComputerMessage): Conversation {
  if (message.type === "tick") return { ...now, ticks: message.count };
  const asked = now.lines.find((line) => line.id === message.id);
  // Answered already: we asked twice, because the first answer was slow.
  if (asked?.delivered) return now;
  return {
    ...now,
    lines: [
      ...now.lines.map((line) => (line === asked ? { ...line, delivered: true } : line)),
      {
        id: `${message.id}-reply`,
        from: "computer",
        text: message.reply,
        delivered: true,
      },
    ],
  };
}
