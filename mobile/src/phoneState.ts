import {
  type ComputerMessage,
  foldChat,
  type PhoneCommand,
  type PhoneRequest,
  type RemoteChat,
  type RemoteTab,
} from "../../src/core/entities/remote";
import type { PlanLimits } from "../../src/core/state/appState";

/**
 * What a screen shows of one computer, and how it changes. No React and no Tauri, so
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

/** Something asked of the computer that is not settled yet. */
export interface SentCommand {
  readonly command: PhoneCommand;
  /** Why the computer would not. Stays until it is read. */
  readonly refused?: string;
}

export interface PhoneState {
  readonly link: LinkState;
  /** Goes up each time the link opens: a new one has heard nothing yet. */
  readonly connection: number;
  /** Null until the computer has listed them. */
  readonly tabs: readonly RemoteTab[] | null;
  /** What the computer can be asked, as far as it says. */
  readonly accepts: readonly PhoneRequest[];
  /** Where it sends alerts to, "" for nowhere (ADR-0032). */
  readonly alertChannel: string;
  /** What is left of the subscriptions it uses, as far as it says. */
  readonly planLimits: PlanLimits;
  readonly openTabId: string | null;
  readonly chat: RemoteChat | null;
  readonly sent: readonly SentCommand[];
}

export type PhoneEvent =
  | { readonly type: "linkChanged"; readonly link: LinkState }
  | { readonly type: "heard"; readonly message: ComputerMessage }
  | { readonly type: "tabOpened"; readonly tabId: string | null }
  | { readonly type: "asked"; readonly command: PhoneCommand }
  | { readonly type: "refusalRead"; readonly id: string };

/** Of a computer that is known, and not heard of yet. */
export const newPhoneState = (computer: string): PhoneState => ({
  link: { state: "connecting", computer },
  connection: 0,
  tabs: null,
  accepts: [],
  alertChannel: "",
  planLimits: {},
  openTabId: null,
  chat: null,
  sent: [],
});

export function follow(now: PhoneState, event: PhoneEvent): PhoneState {
  switch (event.type) {
    case "linkChanged":
      return withLink(now, event.link);
    case "heard":
      return withHeard(now, event.message);
    case "tabOpened":
      return { ...now, openTabId: event.tabId, chat: null };
    case "asked":
      return { ...now, sent: [...now.sent, { command: event.command }] };
    case "refusalRead":
      return { ...now, sent: now.sent.filter(({ command }) => command.id !== event.id) };
  }
}

/** What to ask again on a new connection: the computer may never have heard
 *  it. If it has, it knows the id, and does not do it twice. */
export function unanswered(now: PhoneState): readonly PhoneCommand[] {
  return now.sent.filter(({ refused }) => !refused).map(({ command }) => command);
}

function withLink(now: PhoneState, link: LinkState): PhoneState {
  const opens = link.state === "online" && now.link.state !== "online";
  return { ...now, link, connection: opens ? now.connection + 1 : now.connection };
}

function withHeard(now: PhoneState, message: ComputerMessage): PhoneState {
  switch (message.type) {
    case "tabs":
      return withTabs(
        {
          ...now,
          accepts: message.accepts ?? [],
          alertChannel: message.alerts ?? "",
          planLimits: message.planLimits ?? {},
        },
        message.tabs,
      );
    case "chat":
      return message.tabId === now.openTabId
        ? { ...now, chat: foldChat(now.chat, message) }
        : now;
    case "answer":
      return withAnswer(goneTo(now, message.tabId), message.id, message.refused);
    default:
      return now; // from a newer computer
  }
}

/** A tab that was closed on the computer closes here too. */
function withTabs(now: PhoneState, tabs: readonly RemoteTab[]): PhoneState {
  const isStillOpen = tabs.some((tab) => tab.id === now.openTabId);
  return isStillOpen ? { ...now, tabs } : { ...now, tabs, openTabId: null, chat: null };
}

/** Where a folder was opened. The computer lists that tab right after. */
function goneTo(now: PhoneState, tabId: string | undefined): PhoneState {
  return tabId ? { ...now, openTabId: tabId, chat: null } : now;
}

function withAnswer(
  now: PhoneState,
  id: string,
  refused: string | undefined,
): PhoneState {
  const sent = refused
    ? now.sent.map((one) => (one.command.id === id ? { ...one, refused } : one))
    : now.sent.filter(({ command }) => command.id !== id);
  return { ...now, sent };
}
