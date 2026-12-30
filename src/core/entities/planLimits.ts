/**
 * Entities layer — what is left of a subscription, as the agent reports it
 * (ADR-0035).
 */

/** One limit of a plan: what it allows in five hours, or in a week. */
export interface PlanLimit {
  /** The agent's name for it: "5-hour limit", "Opus weekly". */
  readonly label: string;
  /** More than 100 for usage beyond the limit. */
  readonly usedPercent: number;
  /** When it starts over, in ISO 8601. */
  readonly resetsAt?: string;
  /** Holds whatever the model, so also for the next prompt. */
  readonly isGeneral: boolean;
}

export type LimitLevel = "fine" | "low" | "critical";

const LOW_PERCENT = 25;
const CRITICAL_PERCENT = 10;
/** The sentences these dates end up in are in English, whoever reads them. */
const LANGUAGE = "en-US";
const DAY_MS = 24 * 60 * 60 * 1000;

/** Rounded up: "0% left" is said only of a limit that is used up. */
export function percentLeft({ usedPercent }: PlanLimit): number {
  return Math.min(100, Math.max(0, Math.ceil(100 - usedPercent)));
}

export function limitLevel(limit: PlanLimit): LimitLevel {
  const left = percentLeft(limit);
  if (left <= CRITICAL_PERCENT) return "critical";
  return left <= LOW_PERCENT ? "low" : "fine";
}

/** Without those that have started over since: what was said of them is
 *  about the time before, and the agent says the rest on its next turn. */
export function limitsInForce(
  limits: readonly PlanLimit[] | undefined,
  now: number,
): readonly PlanLimit[] {
  return (limits ?? []).filter(
    ({ resetsAt }) => resetsAt === undefined || !(Date.parse(resetsAt) <= now),
  );
}

/** The one that would stop the agent first, whatever the model. */
export function tightestLimit(
  limits: readonly PlanLimit[] | undefined,
  now: number,
): PlanLimit | undefined {
  return limitsInForce(limits, now)
    .filter(({ isGeneral }) => isGeneral)
    .reduce<PlanLimit | undefined>(
      (tightest, limit) =>
        tightest && tightest.usedPercent >= limit.usedPercent ? tightest : limit,
      undefined,
    );
}

/** When it starts over, as short as it can be told apart: "4:10 PM",
 *  "Thu 9:00 AM", "Jan 31". "" when nobody knows. */
export function resetPhrase({ resetsAt }: PlanLimit, now: number): string {
  const at = new Date(resetsAt ?? "");
  if (Number.isNaN(at.getTime())) return "";
  const time = { hour: "numeric", minute: "2-digit", hourCycle: hourCycle() } as const;
  if (at.toDateString() === new Date(now).toDateString()) {
    return at.toLocaleTimeString(LANGUAGE, time);
  }
  return at.getTime() - now < 6 * DAY_MS
    ? at.toLocaleString(LANGUAGE, { weekday: "short", ...time })
    : at.toLocaleDateString(LANGUAGE, { month: "short", day: "numeric" });
}

/** Whether the user's clock goes to twelve. */
function hourCycle() {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions()
    .hourCycle;
}
