import type { WindowPort } from "../ports/windowPort";
import type { TabState } from "../state/appState";
import { workingTabs } from "../state/appState";
import type { Store } from "../state/store";

/** What leaving now would throw away. */
export interface QuitCost {
  readonly working: readonly TabState[];
  /** A file being edited, with changes that were not saved. */
  readonly unsavedFile?: string;
}

/**
 * Use case — leaving the app.
 *
 * Agent turns die with the process: there is no background run to come
 * back to, and no way to reattach to one that was killed mid-tool-call.
 * A window closed while a tab is still working therefore throws away
 * work the user may not even know is running — which is the only reason
 * this asks anything at all, along with a file that was changed and not
 * saved. With neither it gets out of the way.
 */
export class QuitApp {
  constructor(
    private readonly store: Store,
    private readonly window: WindowPort,
  ) {}

  /**
   * Take over the window's close button. `onBlocked` is called with the
   * what closing would cost, instead of closing, whenever it costs
   * anything.
   */
  guard(onBlocked: (cost: QuitCost) => void): void {
    this.window.onCloseRequested(() => {
      const state = this.store.getState();
      const working = workingTabs(state);
      const { unsavedFile } = state;
      if (working.length === 0 && unsavedFile === undefined) {
        void this.execute();
        return;
      }
      onBlocked({ working, unsavedFile });
    });
  }

  /** For a view that goes away: with nowhere to ask, closing just closes. */
  stopGuarding(): void {
    this.window.onCloseRequested(() => void this.execute());
  }

  /** Leave, whatever is running. */
  async execute(): Promise<void> {
    await this.window.close();
  }
}
