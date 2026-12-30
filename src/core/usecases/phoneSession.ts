import type { ChatMessage } from "../entities/message";
import { type ComputerMessage, PHONE_REQUESTS } from "../entities/remote";
import { type QueuedPrompt, tabById } from "../state/appState";
import type { Store } from "../state/store";
import { chatChanges, remoteQueue, remoteTabs } from "./remoteView";

/** How much of a chat a phone gets when it opens one, from the end. */
export const OPENING_MESSAGES = 200;

/** A chat as the phone has it: `messages` whole, though it got them from
 *  `first` on. */
interface HeldChat {
  readonly tabId: string;
  readonly first: number;
  readonly messages: readonly ChatMessage[];
  readonly queued: readonly QueuedPrompt[];
}

/**
 * One connected phone, and what it has been told so far.
 *
 * Nothing is sent on a clock. A change is sent when the message before it
 * has been taken, so a slow link gets fewer and larger updates instead of
 * a backlog — and a window the system has slowed down because nobody looks
 * at it, which is when a phone is used, is not left waiting on a timer.
 */
export class PhoneSession {
  private readonly answers: ComputerMessage[] = [];
  private readonly stopListening: () => void;
  private watching: string | null = null;
  /** The parts of the state that the list of tabs was last made of. */
  private listSeen: readonly unknown[] = [];
  private listSent = "";
  private chat: HeldChat | null = null;
  private sending = false;
  private closed = false;

  constructor(
    private readonly store: Store,
    /** Resolves when the link can take more. */
    private readonly send: (message: ComputerMessage) => Promise<void>,
  ) {
    this.stopListening = store.subscribe(() => this.catchUp());
    this.catchUp();
  }

  /**
   * The chat the phone has open, or null for none. Always answered, and in
   * full, whatever was sent before: a phone that was asleep asks this to
   * find out whether anyone is still there.
   */
  watch(tabId: string | null): void {
    this.watching = tabId;
    this.chat = null;
    this.listSeen = [];
    this.listSent = "";
    this.catchUp();
  }

  /** Something the phone waits for: it goes before the rest. */
  answer(message: ComputerMessage): void {
    this.answers.push(message);
    this.catchUp();
  }

  close(): void {
    this.closed = true;
    this.stopListening();
  }

  private catchUp(): void {
    if (this.sending) return; // it looks again before it stops
    this.sending = true;
    // Later, so that a burst of changes is read once.
    queueMicrotask(() => void this.sendUntilEven());
  }

  private async sendUntilEven(): Promise<void> {
    try {
      for (let next = this.next(); next; next = this.next()) await this.send(next);
    } catch {
      this.close(); // the phone is gone, and comes back as a new session
    } finally {
      this.sending = false;
    }
  }

  /** What the phone does not know yet, the most pressing first. */
  private next(): ComputerMessage | null {
    if (this.closed) return null;
    return this.answers.shift() ?? this.nextTabs() ?? this.nextChat();
  }

  private nextTabs(): ComputerMessage | null {
    const { tabs, settings, planLimits } = this.store.getState();
    const { alertChannel } = settings;
    const seen = [tabs, alertChannel, planLimits];
    if (seen.every((part, index) => part === this.listSeen[index])) return null;
    this.listSeen = seen;
    const list: ComputerMessage = {
      type: "tabs",
      tabs: remoteTabs(tabs),
      accepts: PHONE_REQUESTS,
      ...(alertChannel ? { alerts: alertChannel } : {}),
      planLimits,
    };
    const asText = JSON.stringify(list);
    if (asText === this.listSent) return null;
    this.listSent = asText;
    return list;
  }

  private nextChat(): ComputerMessage | null {
    const tab = this.watching && tabById(this.store.getState(), this.watching);
    if (!this.watching || !tab) return null;
    const { messages, queued } = tab;
    if (messages === this.chat?.messages && queued === this.chat.queued) return null;
    const held = this.chat && isContinued(this.chat, messages) ? this.chat : null;
    const first = held?.first ?? Math.max(0, messages.length - OPENING_MESSAGES);
    const changes = chatChanges(held?.messages ?? [], messages, first);
    const isSameLength = held?.messages.length === messages.length;
    const isSameQueue = held?.queued === queued;
    this.chat = { tabId: this.watching, first, messages, queued };
    if (isSameLength && isSameQueue && changes.length === 0) return null;
    return {
      type: "chat",
      tabId: this.watching,
      first,
      count: messages.length,
      changes,
      ...(isSameQueue ? {} : { queued: remoteQueue(queued) }),
    };
  }
}

/**
 * True while this is the chat the phone has, grown or cut short. A tab can
 * also start another: from then on its first message is a different one.
 */
function isContinued(chat: HeldChat, messages: readonly ChatMessage[]): boolean {
  const { first, messages: before } = chat;
  if (messages.length - before.length > OPENING_MESSAGES) return false;
  return before.length > first && before[first].id === messages[first]?.id;
}
