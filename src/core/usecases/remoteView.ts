import { landsInBypass } from "../entities/approval";
import type { CommandInfo } from "../entities/command";
import { isDocument } from "../entities/document";
import type {
  ApprovalOption,
  ApprovalState,
  ChatMessage,
  ToolCallContent,
  ToolCallState,
} from "../entities/message";
import type {
  ChatChange,
  GuardedWork,
  RemoteCommand,
  RemoteMessage,
  RemoteQueuedPrompt,
  RemoteTab,
} from "../entities/remote";
import type { QueuedPrompt, TabState } from "../state/appState";
import { runRow } from "./runsOverview";

/** Longer than anyone reads on a phone, and short enough to send again. */
export const LONGEST_TEXT = 20_000;

/** What an agent's skills say of themselves can fill a page each. */
const LONGEST_DESCRIPTION = 160;

/** The tabs as a phone lists them, in the order the computer shows them. */
export function remoteTabs(tabs: readonly TabState[]): RemoteTab[] {
  return tabs.map((tab) => {
    const { tabId, label, provider, status, activity, queued, cost } = runRow(tab);
    return {
      id: tabId,
      label,
      ...(tab.project.color ? { color: tab.project.color } : {}),
      provider,
      status,
      activity,
      busy: tab.busy,
      queued,
      ...(tab.branch ? { branch: tab.branch } : {}),
      ...(cost ? { cost } : {}),
    };
  });
}

/**
 * One message as a phone shows it: tool output and settings stay behind.
 * `chat` is where it stands, which is where an approval's work is found.
 */
export function remoteMessage(
  message: ChatMessage,
  chat: readonly ChatMessage[],
): RemoteMessage {
  const { id, role, text, attachments, toolName, toolCall, approval, question, link } =
    message;
  const guarded = guardedWork(message, chat);
  const documents = documentsMade(toolCall);
  return {
    id,
    role,
    text: shortened(text),
    ...(attachments ? { files: attachments.map(nameOf) } : {}),
    ...(toolName ? { toolName } : {}),
    ...(toolCall ? { toolStatus: toolCall.status } : {}),
    ...(documents.length > 0 ? { documents } : {}),
    ...(approval ? { approval: remoteApproval(approval) } : {}),
    ...(guarded ? { guarded } : {}),
    ...(question ? { question } : {}),
    ...(link ? { link } : {}),
  };
}

export function remoteQueue(queued: readonly QueuedPrompt[]): RemoteQueuedPrompt[] {
  return queued.map(({ prompt, attachments }) => ({
    text: shortened(prompt),
    ...(attachments.length > 0 ? { files: attachments.map(nameOf) } : {}),
  }));
}

export function remoteCommands(commands: readonly CommandInfo[]): RemoteCommand[] {
  return commands.map(({ name, description }) => {
    const line = description.replace(/\s+/g, " ").trim();
    const isLong = line.length > LONGEST_DESCRIPTION;
    return {
      name,
      description: isLong ? `${line.slice(0, LONGEST_DESCRIPTION)}…` : line,
    };
  });
}

/**
 * The options a phone may choose. A phone cannot change what a tab may do
 * without asking (ADR-0029), so the ones that do are left to the computer.
 */
export function optionsForPhone(approval: ApprovalState): readonly ApprovalOption[] {
  return approval.options.filter((option) => !landsInBypass(option.optionId));
}

function documentsMade(call: ToolCallState | undefined): readonly string[] {
  if (call?.toolKind !== "edit" || call.status !== "completed") return [];
  return call.locations.map(({ path }) => path).filter(isDocument);
}

function nameOf(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

function remoteApproval(approval: ApprovalState): ApprovalState {
  const { planMarkdown } = approval;
  return {
    ...approval,
    options: optionsForPhone(approval),
    ...(planMarkdown ? { planMarkdown: shortened(planMarkdown) } : {}),
  };
}

function guardedWork(
  message: ChatMessage,
  chat: readonly ChatMessage[],
): GuardedWork | undefined {
  if (!isWaitingApproval(message)) return undefined;
  const call = toolCallById(chat, message.approval?.toolCallId);
  if (!call || (call.content.length === 0 && call.locations.length === 0)) {
    return undefined;
  }
  return {
    content: call.content.map(shortenedContent),
    paths: call.locations.map((location) => location.path),
  };
}

/** The latest one: an id is only unique inside the agent's own session. */
function toolCallById(
  chat: readonly ChatMessage[],
  id: string | undefined,
): ToolCallState | undefined {
  if (!id) return undefined;
  for (let i = chat.length - 1; i >= 0; i -= 1) {
    if (chat[i].toolCall?.toolCallId === id) return chat[i].toolCall;
  }
  return undefined;
}

function isWaitingApproval({ approval }: ChatMessage): boolean {
  return Boolean(approval) && !approval?.resolvedOptionId && !approval?.cancelled;
}

function shortenedContent(content: ToolCallContent): ToolCallContent {
  if (content.type === "text") return { ...content, text: shortened(content.text) };
  if (content.type === "terminal") return content;
  const { oldText, newText } = content;
  return {
    ...content,
    ...(oldText !== undefined ? { oldText: shortened(oldText) } : {}),
    newText: shortened(newText),
  };
}

function shortened(text: string): string {
  return text.length > LONGEST_TEXT
    ? `${text.slice(0, LONGEST_TEXT)}…\n\nThe rest is on your computer.`
    : text;
}

/**
 * What turns the chat a phone holds into the chat as it is, from `first`
 * on. The state keeps the identity of a message that did not change, so
 * only those that did are looked at — and an approval still waiting, whose
 * work is described by another message.
 */
export function chatChanges(
  before: readonly ChatMessage[],
  after: readonly ChatMessage[],
  first: number,
): ChatChange[] {
  const changes: ChatChange[] = [];
  for (let index = first; index < after.length; index += 1) {
    if (before[index] === after[index] && !isWaitingApproval(after[index])) continue;
    const change = changeAt(index, before, after);
    if (change) changes.push(change);
  }
  return changes;
}

/** Null when nothing a phone shows is different. */
function changeAt(
  index: number,
  before: readonly ChatMessage[],
  after: readonly ChatMessage[],
): ChatChange | null {
  const message = remoteMessage(after[index], after);
  if (!before[index]) return { index, message };
  const held = remoteMessage(before[index], before);
  if (JSON.stringify(held) === JSON.stringify(message)) return null;
  return isLonger(held, message)
    ? { index, more: message.text.slice(held.text.length) }
    : { index, message };
}

/** True for a message that only grew, which is every one being streamed. */
function isLonger(held: RemoteMessage, message: RemoteMessage): boolean {
  return (
    message.text.startsWith(held.text) &&
    JSON.stringify({ ...held, text: "" }) === JSON.stringify({ ...message, text: "" })
  );
}
