import type { Cost } from "../entities/cost";
import type { ChatMessage } from "../entities/message";
import { tabLabel } from "../entities/project";
import type { ProviderId } from "../entities/provider";
import type { SubagentRun } from "../entities/subagentRun";
import { type TabStatus, tabStatus } from "../entities/tabStatus";
import type { TabState } from "../state/appState";

/**
 * Use case — what the runs panel draws: every open tab's agent, told
 * apart by what it needs from you.
 *
 * Pure on purpose, like the worktree overview: everything a row says is
 * already in the open tabs, so watching ten agents costs no more than
 * watching one.
 */
export interface RunRow {
  readonly tabId: string;
  readonly label: string;
  readonly provider: ProviderId;
  readonly status: TabStatus;
  /** When the running turn began; absent while none is running. */
  readonly startedAt?: number;
  /** What it is doing, or what it is waiting for. "" when idle. */
  readonly activity: string;
  /** The session's running total, for agents that report one. */
  readonly cost?: Cost;
  /** Prompts waiting behind the running turn. */
  readonly queued: number;
  readonly subagents: readonly SubagentRun[];
}

/** Most in need of a person first. */
const URGENCY: readonly TabStatus[] = ["needsInput", "error", "busy", "done", "idle"];

/** One row per tab, the most urgent first and tab order within that. */
export function runsOverview(tabs: readonly TabState[]): RunRow[] {
  return tabs
    .map(runRow)
    .sort((a, b) => URGENCY.indexOf(a.status) - URGENCY.indexOf(b.status));
}

/** What one open tab's agent is doing. */
export function runRow(tab: TabState): RunRow {
  const status = tabStatus(tab);
  return {
    tabId: tab.project.id,
    label: tabLabel(tab.project),
    provider: tab.project.provider,
    status,
    ...(tab.turnStartedAt !== undefined ? { startedAt: tab.turnStartedAt } : {}),
    activity: activityOf(tab, status),
    ...(tab.cost ? { cost: tab.cost } : {}),
    queued: tab.queued.length,
    subagents: tab.subagents ?? [],
  };
}

function activityOf(tab: TabState, status: TabStatus): string {
  switch (status) {
    case "needsInput":
      return lastText(tab.messages, (m) => Boolean(m.approval ?? m.question ?? m.link));
    case "error":
      return lastText(tab.messages, (m) => m.role === "error");
    case "busy":
      return tab.busy ? currentStep(tab.messages) : "";
    default:
      return "";
  }
}

/** The step the running turn is on — never one from the turn before. */
function currentStep(messages: readonly ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const { role, text } = messages[i];
    if (role === "tool") return firstLine(text);
    if (role === "assistant") return "Writing a reply";
    if (role === "thought") return "Thinking";
    if (role === "user") return "";
  }
  return "";
}

function lastText(
  messages: readonly ChatMessage[],
  matches: (message: ChatMessage) => boolean,
): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (matches(messages[i])) return firstLine(messages[i].text);
  }
  return "";
}

function firstLine(text: string): string {
  return text.split("\n", 1)[0].trim();
}
