import type { RemoteTab } from "../../src/core/entities/remote";
import type { TabStatus } from "../../src/core/entities/tabStatus";

/** Computers whose tabs are folded away: which, and what they say instead. */

type Memory = Pick<Storage, "getItem" | "setItem">;

const KEY = "folded-computers";

/** What is worth unfolding the computer for comes first. */
const WORTH_SAYING: readonly (readonly [TabStatus, string])[] = [
  ["needsInput", "waiting for you"],
  ["error", "failed"],
  ["busy", "working"],
];

export function summaryOf(tabs: readonly RemoteTab[]): string {
  if (tabs.length === 0) return "No tabs";
  const said = WORTH_SAYING.map(([status, words]) => {
    const count = tabs.filter((tab) => tab.status === status).length;
    return count > 0 && `${count} ${words}`;
  });
  const total = tabs.length === 1 ? "1 tab" : `${tabs.length} tabs`;
  return [...said, total].filter(Boolean).join(" · ");
}

export function foldedIn(memory: Memory): ReadonlySet<string> {
  try {
    const ids: unknown = JSON.parse(memory.getItem(KEY) ?? "[]");
    return new Set(Array.isArray(ids) ? ids : []);
  } catch {
    return new Set(); // it only costs a tap to fold them again
  }
}

export function keepFolded(memory: Memory, ids: ReadonlySet<string>): void {
  memory.setItem(KEY, JSON.stringify([...ids]));
}

export function toggled(ids: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(ids);
  if (!next.delete(id)) next.add(id);
  return next;
}
