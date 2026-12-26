import { infoMessage } from "../entities/message";
import type { AgentGateway } from "../ports/agentGateway";
import type { Store } from "../state/store";

/**
 * Use case — stop one subagent and leave the turn that started it
 * running. Nothing is marked stopped here: the agent reports what became
 * of the run, and until it does the run is still going.
 */
export class CancelSubagent {
  constructor(
    private readonly store: Store,
    private readonly agentGateway: Pick<AgentGateway, "cancelSubagent">,
  ) {}

  async execute(tabId: string, sessionId: string): Promise<void> {
    try {
      await this.agentGateway.cancelSubagent(tabId, sessionId);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      this.store.dispatch({
        type: "chat/messageAppended",
        tabId,
        message: infoMessage(`The subagent could not be stopped: ${reason}`),
      });
    }
  }
}
