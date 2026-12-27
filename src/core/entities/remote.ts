import type { Cost } from "./cost";
import type {
  ApprovalState,
  LinkState,
  MessageRole,
  QuestionState,
  ToolCallContent,
  ToolCallState,
} from "./message";
import type { ProviderId } from "./provider";
import type { TabColorId } from "./tabColor";
import type { TabStatus } from "./tabStatus";

/**
 * Entities layer — what a computer and a paired phone say to each other
 * (ADR-0029). The phone app imports this file, so the two ends cannot
 * drift apart in the same build. An older app on one side can: a field
 * added here must be optional, and a message neither side knows is skipped.
 */

/** A tab, as a phone lists it. */
export interface RemoteTab {
  readonly id: string;
  readonly label: string;
  readonly color?: TabColorId;
  readonly provider: ProviderId;
  readonly status: TabStatus;
  /** What it is doing, or what it is waiting for. "" when idle. */
  readonly activity: string;
  /** A turn is running, so there is something to stop. */
  readonly busy: boolean;
  /** Prompts waiting behind the running turn. */
  readonly queued: number;
  readonly branch?: string;
  readonly cost?: Cost;
}

/** One entry of a chat, without what a phone has no room or use for. */
export interface RemoteMessage {
  readonly id: string;
  readonly role: MessageRole;
  readonly text: string;
  readonly toolName?: string;
  readonly toolStatus?: ToolCallState["status"];
  /** Carries only the options a phone may choose. */
  readonly approval?: ApprovalState;
  /** What the approval is about to let happen, while it is unanswered: the
   *  title alone is not enough to say yes to. */
  readonly guarded?: GuardedWork;
  readonly question?: QuestionState;
  readonly link?: LinkState;
}

export interface GuardedWork {
  readonly content: readonly ToolCallContent[];
  readonly paths: readonly string[];
}

/** A message that is new or different, or text to add to the end of one. */
export type ChatChange =
  | { readonly index: number; readonly message: RemoteMessage }
  | { readonly index: number; readonly more: string };

export interface ChatUpdate {
  readonly type: "chat";
  readonly tabId: string;
  /** Where the part of the chat that is sent begins. */
  readonly first: number;
  /** How long the whole chat is now. */
  readonly count: number;
  readonly changes: readonly ChatChange[];
}

export type ComputerMessage =
  | { readonly type: "tabs"; readonly tabs: readonly RemoteTab[] }
  | ChatUpdate
  /** What came of a command. No `refused` means it was carried out. */
  | { readonly type: "answer"; readonly id: string; readonly refused?: string };

/**
 * What a phone may ask for. The list is the permission: anything that is
 * not on it cannot be asked for (ADR-0029).
 *
 * `id` is the phone's own. A phone that never heard the answer sends the
 * command again under the same id, and it is carried out once.
 */
export type PhoneCommand =
  | {
      readonly type: "send";
      readonly id: string;
      readonly tabId: string;
      readonly text: string;
    }
  | { readonly type: "stop"; readonly id: string; readonly tabId: string }
  | {
      readonly type: "approve";
      readonly id: string;
      readonly tabId: string;
      readonly requestId: string;
      readonly optionId: string;
    }
  | {
      readonly type: "reply";
      readonly id: string;
      readonly tabId: string;
      readonly requestId: string;
      /** By question field. Empty skips the question. */
      readonly answers: Readonly<Record<string, string>>;
    }
  | {
      readonly type: "link";
      readonly id: string;
      readonly tabId: string;
      readonly requestId: string;
      readonly action: "accept" | "decline";
    };

export type PhoneMessage =
  /** Which chat is open on the phone. Null when it shows the list. */
  { readonly type: "watch"; readonly tabId: string | null } | PhoneCommand;

/**
 * Reads what came off the wire, or null for anything that is not a message
 * a phone may send. Rebuilt field by field: what was not asked for does not
 * get in.
 */
export function phoneMessage(raw: unknown): PhoneMessage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const from = raw as Record<string, unknown>;
  const { type, id, tabId, requestId } = from;
  if (type === "watch") {
    return tabId === null || isText(tabId) ? { type, tabId } : null;
  }
  if (!isText(id) || !isText(tabId)) return null;
  if (type === "send") {
    return isText(from.text) ? { type, id, tabId, text: from.text } : null;
  }
  if (type === "stop") return { type, id, tabId };
  if (!isText(requestId)) return null;
  const card = { id, tabId, requestId };
  if (type === "approve") {
    return isText(from.optionId) ? { type, ...card, optionId: from.optionId } : null;
  }
  if (type === "reply") {
    return isAnswers(from.answers) ? { type, ...card, answers: from.answers } : null;
  }
  if (type === "link") {
    const { action } = from;
    return action === "accept" || action === "decline" ? { type, ...card, action } : null;
  }
  return null;
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function isAnswers(value: unknown): value is Readonly<Record<string, string>> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((answer) => typeof answer === "string")
  );
}

/** A chat as the phone holds it. */
export interface RemoteChat {
  readonly tabId: string;
  readonly first: number;
  readonly messages: readonly RemoteMessage[];
}

/**
 * The chat after an update. One about another tab, or that begins
 * elsewhere, starts the chat over: the computer sends everything then.
 * An update to a chat this end does not have is skipped, because the whole
 * of it is on its way: the phone closed the chat and opened it again.
 */
export function foldChat(chat: RemoteChat | null, update: ChatUpdate): RemoteChat | null {
  const { tabId, first, count, changes } = update;
  const continues = chat?.tabId === tabId && chat.first === first;
  if (!continues && changes.length < count - first) return chat;
  const messages = continues ? chat.messages.slice(0, count - first) : [];
  for (const change of changes) {
    const at = change.index - first;
    if ("message" in change) messages[at] = change.message;
    else if (messages[at]) {
      messages[at] = { ...messages[at], text: messages[at].text + change.more };
    }
  }
  return { tabId, first, messages };
}
