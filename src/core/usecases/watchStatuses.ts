import { type TabStatus, tabStatus } from "../entities/tabStatus";
import type { TabState } from "../state/appState";
import type { Store } from "../state/store";

interface Seen {
  readonly tab: TabState;
  readonly status: TabStatus;
}

export interface StatusChange {
  readonly tab: TabState;
  readonly before: TabStatus;
  readonly now: TabStatus;
}

/**
 * Tells of every tab whose status changes from now on. Never of a tab seen
 * for the first time: what a restored one says is old.
 */
export function watchStatuses(
  store: Store,
  onChange: (change: StatusChange) => void,
): void {
  let seen = statusesOf(store.getState().tabs, new Map());
  store.subscribe(() => {
    const before = seen;
    seen = statusesOf(store.getState().tabs, before);
    for (const [tabId, { tab, status }] of seen) {
      const was = before.get(tabId)?.status;
      if (was !== undefined && was !== status) {
        onChange({ tab, before: was, now: status });
      }
    }
  });
}

/** Only what changed is read again: this runs for every word of an answer. */
function statusesOf(
  tabs: readonly TabState[],
  before: ReadonlyMap<string, Seen>,
): ReadonlyMap<string, Seen> {
  return new Map(
    tabs.map((tab) => {
      const held = before.get(tab.project.id);
      const seen = held?.tab === tab ? held : { tab, status: tabStatus(tab) };
      return [tab.project.id, seen];
    }),
  );
}
