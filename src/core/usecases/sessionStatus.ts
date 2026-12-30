import { modeFromAgentModeId } from "../entities/agentSettings";
import { infoMessage, linkMessage } from "../entities/message";
import type { AgentGateway, AgentTurnEvent } from "../ports/agentGateway";
import { tabById } from "../state/appState";
import type { Store } from "../state/store";

/**
 * Use case — fold session-level agent events that arrive OUTSIDE a turn
 * into the app state: warm-up progress ("booting…"), agent-initiated
 * mode switches, and the id of a session as it boots. During a turn the
 * same events flow through SendPrompt; this covers the quiet stretches
 * in between — which is where a session is USUALLY born, since warm-up
 * runs long before the first prompt.
 *
 * What outlives any one turn — subagents, links, a rewind, the state of the
 * user's plan — comes here
 * whether or not one is running.
 */
export class SessionStatus {
  constructor(
    private readonly store: Store,
    agentGateway: AgentGateway,
  ) {
    agentGateway.subscribeSessionEvents((tabId, event) => this.onEvent(tabId, event));
  }

  private onEvent(tabId: string, event: AgentTurnEvent): void {
    const tab = tabById(this.store.getState(), tabId);
    if (!tab) return;

    if (event.kind === "sessionStage") {
      this.store.dispatch({
        type: "tab/sessionStageChanged",
        tabId,
        stage: event.stage === "ready" ? undefined : event.stage,
      });
    }
    // Warm-up is where a reconfigure respawn happens, so this notice
    // usually arrives with no turn running.
    if (event.kind === "notice") {
      this.store.dispatch({
        type: "chat/messageAppended",
        tabId,
        message: infoMessage(event.message),
      });
    }
    // The session a warm-up (or a history open) just created. Without
    // this the tab keeps whatever id it was restored with, and every
    // transcript it saves is stamped with a conversation the agent no
    // longer has — which is what made one chat list as two.
    if (event.kind === "session") {
      this.store.dispatch({
        type: "chat/sessionRecorded",
        tabId,
        provider: tab.project.provider,
        sessionId: event.providerSessionId,
      });
    }
    if (event.kind === "planLimits") {
      const { provider } = tab.project;
      this.store.dispatch({
        type: "planLimits/reported",
        provider,
        limits: event.limits,
      });
    }
    if (event.kind === "subagent") {
      this.store.dispatch({
        type: "subagent/updated",
        tabId,
        patch: event.patch,
        at: Date.now(),
      });
    }
    if (event.kind === "subagentActivity") {
      this.store.dispatch({
        type: "subagent/active",
        tabId,
        sessionId: event.sessionId,
        detail: event.detail,
      });
    }
    if (event.kind === "link") {
      this.store.dispatch({
        type: "chat/messageAppended",
        tabId,
        message: linkMessage(event.message, {
          requestId: event.requestId,
          elicitationId: event.elicitationId,
          url: event.url,
        }),
      });
    }
    if (event.kind === "linkCompleted") {
      this.store.dispatch({
        type: "chat/linkCompleted",
        tabId,
        elicitationId: event.elicitationId,
      });
    }
    if (event.kind === "linkWithdrawn") {
      this.store.dispatch({
        type: "chat/linkAnswered",
        tabId,
        requestId: event.requestId,
        outcome: "withdrawn",
      });
    }
    if (event.kind === "cursor" && !event.rewindable) {
      this.store.dispatch({
        type: "chat/cursorWithdrawn",
        tabId,
        cursorId: event.cursorId,
      });
    }
    // Usually the echo of a rewind the user asked for, already applied.
    // When the agent rewound by itself, this is the only word of it. A
    // cursor that marks no prompt here is left alone rather than guessed.
    if (event.kind === "rewound") {
      const prompt = tab.messages.find((m) => m.turn?.cursor?.id === event.cursorId);
      if (prompt) {
        this.store.dispatch({ type: "chat/rewound", tabId, messageId: prompt.id });
      }
    }
    if (event.kind === "modeChanged") {
      const mapped = modeFromAgentModeId(event.modeId, tab.project.mode);
      if (mapped && mapped !== tab.project.mode) {
        this.store.dispatch({ type: "tab/modeChanged", tabId, mode: mapped });
      }
    }
  }
}
