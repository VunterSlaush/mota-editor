import { pendingLink } from "../entities/message";
import type { AgentGateway } from "../ports/agentGateway";
import { tabById } from "../state/appState";
import type { Store } from "../state/store";

/**
 * Use case — tell the agent whether the user opened its link, and mark
 * the card so it cannot be answered twice.
 *
 * Opening the page is the view's job, on the user's own click; this only
 * reports it. An agent that is no longer there to hear the answer
 * retires the card instead of leaving it looking answerable.
 */
export class RespondLink {
  constructor(
    private readonly store: Store,
    private readonly agentGateway: Pick<AgentGateway, "respondLink">,
  ) {}

  async execute(
    tabId: string,
    requestId: string,
    action: "accept" | "decline",
  ): Promise<void> {
    const tab = tabById(this.store.getState(), tabId);
    if (!pendingLink(tab?.messages ?? [], requestId)) return;
    const delivered = await this.agentGateway
      .respondLink(tabId, requestId, action)
      .then(() => true)
      .catch(() => false);
    this.store.dispatch({
      type: "chat/linkAnswered",
      tabId,
      requestId,
      outcome: !delivered ? "withdrawn" : action === "accept" ? "opened" : "declined",
    });
  }
}
