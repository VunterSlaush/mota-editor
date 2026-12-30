import type { AgentTurnEvent } from "../../core/ports/agentGateway";

type TurnHandler = (event: AgentTurnEvent) => void;
type TabHandler = (tabId: string, event: AgentTurnEvent) => void;
type Kinds = ReadonlySet<AgentTurnEvent["kind"]>;

/** What belongs to the session rather than to any one of its turns. It
 *  never goes to a turn: a Stop would filter it out, and the turn's end
 *  would lose it. */
const OUTLIVES_TURNS: Kinds = new Set([
  "subagent",
  "subagentActivity",
  "link",
  "linkCompleted",
  "linkWithdrawn",
  "rewound",
  "planLimits",
] as const);

/**
 * What the session's own subscriber gets when no turn is in flight:
 * warm-up stages, mode switches, notices, the id of the session that
 * just booted. A respawn notice in particular is emitted by warm-up,
 * which is exactly when no turn is running.
 */
const SESSION_LEVEL: Kinds = new Set([
  "sessionStage",
  "modeChanged",
  "notice",
  "session",
  "cursor",
] as const);

/**
 * What a stopped turn may still say. Stopping means "stop": whatever it
 * emits while dying (deltas, tool use) must not fold into the chat after
 * the "Turn cancelled." notice. But its real `completed` must land, or
 * pending approval and question cards stay answerable and busy teardown
 * never runs — and so must what it cost and the way back to before it: a
 * stopped turn is the one most worth rewinding.
 */
const AFTER_A_STOP: Kinds = new Set(["completed", "usage", "cursor"] as const);

/**
 * Interface adapter — decides who hears each event of the one stream
 * every tab's agent shares.
 *
 * One stream, one route per tab: a listener per turn leaked (a cancelled
 * turn never saw the `completed` that tore its listener down), and a
 * leaked one folded every later event twice.
 */
export class AgentEventRouter {
  private readonly turns = new Map<string, TurnHandler>();
  /**
   * Tabs replaying a history session. A replay streams through its own
   * temporary listener AND this one, so every other lane has to stand
   * down or each replayed message lands in the live chat twice.
   */
  private readonly replaying = new Set<string>();
  private onSessionEvent: TabHandler = () => {};
  private onAgentInitiated: TabHandler = () => {};

  subscribeSessionEvents(handler: TabHandler): void {
    this.onSessionEvent = handler;
  }

  subscribeAgentInitiated(handler: TabHandler): void {
    this.onAgentInitiated = handler;
  }

  turnStarted(tabId: string, handler: TurnHandler): void {
    this.turns.set(tabId, handler);
  }

  turnFailedToStart(tabId: string): void {
    this.turns.delete(tabId);
  }

  turnStopped(tabId: string): void {
    const original = this.turns.get(tabId);
    if (!original) return;
    this.turns.set(tabId, (event) => {
      if (AFTER_A_STOP.has(event.kind)) original(event);
    });
  }

  replayStarted(tabId: string): void {
    // A handler left by a cancelled headless turn must not fold the
    // replay into the live chat either.
    this.turns.delete(tabId);
    this.replaying.add(tabId);
  }

  replayEnded(tabId: string): void {
    this.replaying.delete(tabId);
  }

  route(tabId: string, event: AgentTurnEvent): void {
    if (OUTLIVES_TURNS.has(event.kind)) {
      if (!this.replaying.has(tabId)) this.onSessionEvent(tabId, event);
      return;
    }
    const turn = this.turns.get(tabId);
    if (turn) {
      turn(event);
      if (event.kind === "completed") this.turns.delete(tabId);
      return;
    }
    if (SESSION_LEVEL.has(event.kind)) {
      this.onSessionEvent(tabId, event);
      return;
    }
    // Anything else with no turn of ours in flight is the agent speaking
    // on its own — a follow-up cycle after a background task it was
    // watching finished. Dropping it, as this used to, is what made
    // "I'll check back when CI is done" never arrive.
    if (!this.replaying.has(tabId)) this.onAgentInitiated(tabId, event);
  }
}
