import type { RemoteMessage } from "../../src/core/entities/remote";

/** One entry of the chat, or a run of the agent's steps shown as one. */
export type ChatItem =
  | { readonly kind: "message"; readonly message: RemoteMessage }
  | {
      readonly kind: "steps";
      readonly id: string;
      readonly steps: readonly RemoteMessage[];
    };

/**
 * Folds what the agent did between two things it said. On a phone those
 * rows would push the answer off the screen.
 */
export function chatItems(messages: readonly RemoteMessage[]): ChatItem[] {
  const items: ChatItem[] = [];
  for (const message of messages) {
    if (message.role !== "tool" && message.role !== "thought") {
      items.push({ kind: "message", message });
      continue;
    }
    const last = items.at(-1);
    if (last?.kind === "steps") {
      items[items.length - 1] = { ...last, steps: [...last.steps, message] };
    } else {
      items.push({ kind: "steps", id: message.id, steps: [message] });
    }
  }
  return items;
}

/** What the agent made to be looked at, the newest first. */
export function documentsIn(messages: readonly RemoteMessage[]): readonly string[] {
  const made = messages.flatMap(({ documents }) => documents ?? []);
  return [...new Set(made.reverse())];
}
