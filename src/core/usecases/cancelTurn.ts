import type { AgentGateway } from "../ports/agentGateway";
import { tabById } from "../state/appState";
import type { Store } from "../state/store";
import type { SaveTranscript } from "./rewind";
import { stopTurn } from "./stopTurn";

/** Use case — stop the agent turn currently running in a tab. */
export class CancelTurn {
  constructor(
    private readonly store: Store,
    private readonly agentGateway: AgentGateway,
    private readonly saveTranscript: SaveTranscript,
  ) {}

  async execute(tabId: string): Promise<void> {
    const tab = tabById(this.store.getState(), tabId);
    if (!tab?.busy) return;

    await stopTurn(this.store, this.agentGateway, tabId, "Turn cancelled.");
    // A turn stopped before the agent had it is never reported as over, and
    // would stay on disk as one that Mota was closed on.
    const isOnDisk = tabById(this.store.getState(), tabId)?.historySessionId;
    if (isOnDisk) await this.saveTranscript(tabId);
  }
}
