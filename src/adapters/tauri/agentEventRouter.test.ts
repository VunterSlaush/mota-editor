import { describe, expect, it } from "vitest";
import type { AgentTurnEvent } from "../../core/ports/agentGateway";
import { AgentEventRouter } from "./agentEventRouter";

const DELTA: AgentTurnEvent = { kind: "assistantDelta", text: "hi" };
const DONE: AgentTurnEvent = { kind: "completed", isError: false };
const USAGE: AgentTurnEvent = { kind: "usage", used: 1, size: 2 };
const CURSOR: AgentTurnEvent = { kind: "cursor", cursorId: "c1", rewindable: true };
const NOTICE: AgentTurnEvent = { kind: "notice", message: "Restarted." };
const SUBAGENT: AgentTurnEvent = { kind: "subagent", patch: { sessionId: "child" } };
const LINK: AgentTurnEvent = {
  kind: "link",
  requestId: "7",
  elicitationId: "e1",
  message: "Sign in",
  url: "https://example.com",
};

const LIMITS: AgentTurnEvent = { kind: "planLimits", limits: [] };

/** Records which lane each event came out of. */
function setup() {
  const heard: { turn: string[]; session: string[]; agent: string[] } = {
    turn: [],
    session: [],
    agent: [],
  };
  const router = new AgentEventRouter();
  router.subscribeSessionEvents((_, event) => heard.session.push(event.kind));
  router.subscribeAgentInitiated((_, event) => heard.agent.push(event.kind));
  const startTurn = () =>
    router.turnStarted("t1", (event) => heard.turn.push(event.kind));
  const send = (...events: AgentTurnEvent[]) => {
    for (const event of events) router.route("t1", event);
  };
  return { router, heard, startTurn, send };
}

describe("AgentEventRouter", () => {
  it("gives a running turn its own events, until it completes", () => {
    const { heard, startTurn, send } = setup();
    startTurn();
    send(DELTA, CURSOR, USAGE, DONE, DELTA);

    expect(heard.turn).toEqual(["assistantDelta", "cursor", "usage", "completed"]);
    // With the turn over, the same kind of event is the agent speaking up.
    expect(heard.agent).toEqual(["assistantDelta"]);
  });

  it("sends subagents and links to the session, turn or no turn", () => {
    const { heard, startTurn, send } = setup();
    send(LINK);
    startTurn();
    send(SUBAGENT, LINK);

    expect(heard.session).toEqual(["link", "subagent", "link"]);
    expect(heard.turn).toEqual([]);
    // Nor may they make an idle tab look as if the agent were talking.
    expect(heard.agent).toEqual([]);
  });

  it("does not take the state of the plan for the agent speaking up", () => {
    const { heard, startTurn, send } = setup();
    send(LIMITS);
    startTurn();
    send(LIMITS);

    expect(heard).toEqual({ turn: [], session: ["planLimits", "planLimits"], agent: [] });
  });

  it("keeps hearing about subagents after a stop", () => {
    const { router, heard, startTurn, send } = setup();
    startTurn();
    router.turnStopped("t1");
    send(SUBAGENT);

    expect(heard.session).toEqual(["subagent"]);
  });

  it("silences a stopped turn except for how it ended", () => {
    const { router, heard, startTurn, send } = setup();
    startTurn();
    router.turnStopped("t1");
    send(DELTA, CURSOR, USAGE, DONE);

    expect(heard.turn).toEqual(["cursor", "usage", "completed"]);
  });

  it("sends session-level news to the session when no turn is running", () => {
    const { heard, startTurn, send } = setup();
    send(NOTICE, CURSOR);
    startTurn();
    send(NOTICE);

    expect(heard.session).toEqual(["notice", "cursor"]);
    expect(heard.turn).toEqual(["notice"]);
  });

  it("keeps a replayed conversation out of the live one", () => {
    const { router, heard, startTurn, send } = setup();
    startTurn();
    router.replayStarted("t1");
    send(DELTA, SUBAGENT, DONE);
    expect(heard).toEqual({ turn: [], session: [], agent: [] });

    router.replayEnded("t1");
    send(DELTA, SUBAGENT);
    expect(heard).toEqual({
      turn: [],
      session: ["subagent"],
      agent: ["assistantDelta"],
    });
  });

  it("forgets a turn that never started", () => {
    const { router, heard, startTurn, send } = setup();
    startTurn();
    router.turnFailedToStart("t1");
    send(DELTA);

    expect(heard.turn).toEqual([]);
  });
});
