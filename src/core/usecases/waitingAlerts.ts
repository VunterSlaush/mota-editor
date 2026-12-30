import { tabLabel } from "../entities/project";
import { providerById } from "../entities/provider";
import type { NotificationPort } from "../ports/notificationPort";
import { isOnAPhone, type TabState } from "../state/appState";
import type { Store } from "../state/store";
import { runRow } from "./runsOverview";
import { watchStatuses } from "./watchStatuses";

/**
 * Use case — tell the user, on this computer, that an agent has stopped and
 * goes no further without them: a permission, a plan, a question or a link.
 *
 * One notification for all that a tab waits for: a second request behind an
 * unanswered one is seen when they come to answer the first.
 */
export class WaitingAlerts {
  constructor(
    private readonly store: Store,
    private readonly notifications: NotificationPort,
  ) {}

  /** Once, at startup. */
  watch(): void {
    watchStatuses(this.store, ({ tab, now }) => {
      if (now === "needsInput") this.tell(tab);
    });
  }

  private tell(tab: TabState): void {
    const state = this.store.getState();
    // Being answered from there, and nobody may be here to clear it away.
    if (isOnAPhone(state, tab.project.id)) return;
    void this.notifications
      .agentWaiting({
        projectName: tabLabel(tab.project),
        providerName: providerById(tab.project.provider).displayName,
        request: runRow(tab).activity,
        tabActive: state.activeTabId === tab.project.id,
      })
      .catch(() => undefined); // notifications are best-effort
  }
}
