import type { Cost } from "./cost";
import type {
  ApprovalState,
  LinkState,
  MessageRole,
  QuestionState,
  ToolCallContent,
  ToolCallState,
} from "./message";
import type { PlanLimit } from "./planLimits";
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
  /** The names of the files that came with a prompt. */
  readonly files?: readonly string[];
  /** The paths of what a tool call made to be looked at: pages, slides. */
  readonly documents?: readonly string[];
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

/** A prompt written while the agent was busy, on either end. */
export interface RemoteQueuedPrompt {
  readonly text: string;
  /** The names of its files. */
  readonly files?: readonly string[];
}

/** A slash command that a prompt in this tab may begin with. */
export interface RemoteCommand {
  readonly name: string;
  readonly description: string;
}

/** A folder of the computer, for a phone that is choosing one to open. */
export interface RemoteFolder {
  /** On Windows "" stands for all the drives. */
  readonly path: string;
  /** The folder it is in. Left out at the top. */
  readonly parent?: string;
  readonly folders: readonly { readonly name: string; readonly path: string }[];
  readonly files: readonly string[];
  /** Whether it can be opened without asking the user about it (ADR-0033).
   *  Left out by a computer that never asks. */
  readonly trusted?: boolean;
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
  /** What waits behind the running turn, in order. Left out when it is as
   *  it was, and by a computer older than this. */
  readonly queued?: readonly RemoteQueuedPrompt[];
}

export type ComputerMessage =
  | {
      readonly type: "tabs";
      readonly tabs: readonly RemoteTab[];
      /** What this computer can be asked. A phone can be newer than it. */
      readonly accepts?: readonly PhoneRequest[];
      /** The channel its alerts go to (ADR-0032). Left out while they are off. */
      readonly alerts?: string;
      /** What is left of the subscriptions it uses, as far as it knows. */
      readonly planLimits?: Readonly<Partial<Record<ProviderId, readonly PlanLimit[]>>>;
    }
  | ChatUpdate
  /** What came of a command. No `refused` means it was carried out. */
  | {
      readonly type: "answer";
      readonly id: string;
      readonly refused?: string;
      /** The tab a folder was opened in. */
      readonly tabId?: string;
    }
  /** The answer to `open`: the file in base64, or why not. */
  | {
      readonly type: "file";
      readonly id: string;
      readonly data?: string;
      readonly refused?: string;
    }
  /** The answer to `find`. */
  | { readonly type: "found"; readonly id: string; readonly paths: readonly string[] }
  /** The answer to `commands`. */
  | {
      readonly type: "commands";
      readonly id: string;
      readonly commands: readonly RemoteCommand[];
    }
  /** The answer to `folder`, or why not. */
  | {
      readonly type: "folder";
      readonly id: string;
      readonly folder?: RemoteFolder;
      readonly refused?: string;
    };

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
      /** The ids under which its files were sent before it. */
      readonly files?: readonly string[];
    }
  | {
      readonly type: "file";
      readonly id: string;
      readonly tabId: string;
      readonly name: string;
      /** In base64. */
      readonly data: string;
    }
  | { readonly type: "stop"; readonly id: string; readonly tabId: string }
  /** Takes a prompt out of the queue, to be edited on the phone. */
  | {
      readonly type: "unqueue";
      readonly id: string;
      readonly tabId: string;
      readonly index: number;
      /** Tells it from the one that has moved into its place since. */
      readonly text: string;
    }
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
    }
  /** Opens a folder in a tab of its own, or goes to the tab it has. */
  | {
      readonly type: "openProject";
      readonly id: string;
      readonly path: string;
      /** The user was asked on the phone, and vouches for the folder. */
      readonly trusted?: true;
    }
  | {
      readonly type: "createFolder";
      readonly id: string;
      /** The folder to create it in. */
      readonly within: string;
      readonly name: string;
    }
  | {
      readonly type: "alerts";
      readonly id: string;
      readonly want: AlertsWanted;
    };

/**
 * What a file of a prompt goes by once `unqueue` took it back. The computer
 * has the file already, and the phone never learns its path.
 */
export const takenBackFileId = (commandId: string, index: number) =>
  `${commandId}/${index}`;

const ALERTS_WANTED = ["on", "off", "test"] as const;
export type AlertsWanted = (typeof ALERTS_WANTED)[number];

/**
 * What a phone may want to know. Nothing changes by it, so unlike a command
 * it can be asked twice.
 */
export type PhoneQuestion =
  | {
      readonly type: "open";
      readonly id: string;
      readonly tabId: string;
      /** In the project, or one that the chat points to. */
      readonly path: string;
    }
  | {
      readonly type: "find";
      readonly id: string;
      readonly tabId: string;
      /** Part of a file's name. "" for all of them. */
      readonly text: string;
    }
  | { readonly type: "commands"; readonly id: string; readonly tabId: string }
  | {
      readonly type: "folder";
      readonly id: string;
      /** Null for wherever the computer would begin. */
      readonly path: string | null;
    };

export type PhoneRequest = (PhoneCommand | PhoneQuestion)["type"];

export const PHONE_REQUESTS: readonly PhoneRequest[] = [
  "send",
  "file",
  "stop",
  "unqueue",
  "approve",
  "reply",
  "link",
  "open",
  "find",
  "commands",
  "folder",
  "openProject",
  "createFolder",
  "alerts",
];

export type PhoneMessage =
  /** Which chat is open on the phone. Null when it shows the list. */
  | {
      readonly type: "watch";
      readonly tabId: string | null;
      /** Whether the phone is in use. Left out by a computer, which can be on
       *  with nobody in front of it. */
      readonly looking?: boolean;
    }
  | PhoneCommand
  | PhoneQuestion;

const QUESTIONS: readonly PhoneRequest[] = ["open", "find", "commands", "folder"];

export function isQuestion(asked: PhoneCommand | PhoneQuestion): asked is PhoneQuestion {
  return QUESTIONS.includes(asked.type);
}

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
    if (tabId !== null && !isText(tabId)) return null;
    const { looking } = from;
    return { type, tabId, ...(typeof looking === "boolean" ? { looking } : {}) };
  }
  if (!isText(id)) return null;
  if (type === "folder") {
    const { path } = from;
    return path === null || typeof path === "string" ? { type, id, path } : null;
  }
  if (type === "openProject") {
    const vouch = from.trusted === true ? { trusted: true as const } : {};
    return isText(from.path) ? { type, id, path: from.path, ...vouch } : null;
  }
  if (type === "createFolder") {
    const { within, name } = from;
    return isText(within) && isText(name) ? { type, id, within, name } : null;
  }
  if (type === "alerts") {
    const want = ALERTS_WANTED.find((known) => known === from.want);
    return want ? { type, id, want } : null;
  }
  if (!isText(tabId)) return null;
  if (type === "send") return prompt(id, tabId, from);
  if (type === "file") {
    const { name, data } = from;
    return isText(name) && isText(data) ? { type, id, tabId, name, data } : null;
  }
  if (type === "open") {
    return isText(from.path) ? { type, id, tabId, path: from.path } : null;
  }
  if (type === "find") {
    return typeof from.text === "string" ? { type, id, tabId, text: from.text } : null;
  }
  if (type === "stop" || type === "commands") return { type, id, tabId };
  if (type === "unqueue") {
    const { index, text } = from;
    const isOne = isPlace(index) && typeof text === "string";
    return isOne ? { type, id, tabId, index, text } : null;
  }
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

/** Files are enough without a word, as they are on the computer. */
function prompt(
  id: string,
  tabId: string,
  { text, files = [] }: Record<string, unknown>,
): PhoneCommand | null {
  if (typeof text !== "string" || !Array.isArray(files) || !files.every(isText)) {
    return null;
  }
  if (text === "" && files.length === 0) return null;
  return { type: "send", id, tabId, text, ...(files.length > 0 ? { files } : {}) };
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function isPlace(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 0;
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
  /** Undefined when the computer does not say. */
  readonly queued?: readonly RemoteQueuedPrompt[];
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
  const queued = update.queued ?? (continues ? chat.queued : undefined);
  return { tabId, first, messages, ...(queued ? { queued } : {}) };
}
