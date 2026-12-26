import { describe, expect, it } from "vitest";
import {
  hasActiveRun,
  type SubagentRun,
  withSubagentActivity,
  withSubagentPatch,
} from "./subagentRun";

const announce = (sessionId = "c1", at = 1_000): readonly SubagentRun[] =>
  withSubagentPatch(
    [],
    {
      sessionId,
      title: "Tests",
      description: "Runs them",
      state: "running",
      canCancel: true,
    },
    at,
  );

describe("subagent runs", () => {
  it("starts a run when the agent announces one", () => {
    expect(announce()).toEqual([
      {
        sessionId: "c1",
        title: "Tests",
        description: "Runs them",
        state: "running",
        canCancel: true,
        activity: [],
        startedAt: 1_000,
      },
    ]);
  });

  it("changes only what a patch names", () => {
    const [run] = withSubagentPatch(
      announce(),
      { sessionId: "c1", description: "" },
      2_000,
    );
    expect(run.title).toBe("Tests");
    expect(run.description).toBe("");
    expect(run.state).toBe("running");
  });

  it("records when a run ended, and why when it did not just finish", () => {
    const stopped = withSubagentPatch(
      announce(),
      { sessionId: "c1", state: "idle", problem: "Stopped" },
      5_000,
    );
    expect(stopped[0]).toMatchObject({
      state: "idle",
      endedAt: 5_000,
      problem: "Stopped",
    });
    expect(hasActiveRun(stopped)).toBe(false);
  });

  it("times a second piece of work from when it began", () => {
    const idle = withSubagentPatch(
      announce(),
      { sessionId: "c1", state: "idle", problem: "Stopped" },
      5_000,
    );
    const [again] = withSubagentPatch(idle, { sessionId: "c1", state: "running" }, 9_000);
    expect(again.startedAt).toBe(9_000);
    expect(again.endedAt).toBeUndefined();
    expect(again.problem).toBeUndefined();
  });

  it("keeps the clock running while a run waits on the user", () => {
    const [waiting] = withSubagentPatch(
      announce(),
      { sessionId: "c1", state: "requires_action" },
      3_000,
    );
    expect(waiting.startedAt).toBe(1_000);
    expect(hasActiveRun([waiting])).toBe(true);
  });

  it("stops showing a run as working once its agent is gone", () => {
    const [lost] = withSubagentPatch(
      announce(),
      { sessionId: "c1", state: "unknown", canCancel: false },
      4_000,
    );
    expect(hasActiveRun([lost])).toBe(false);
    expect(lost.endedAt).toBe(4_000);
  });

  it("leaves a finished run finished when its agent goes away later", () => {
    const idle = withSubagentPatch(announce(), { sessionId: "c1", state: "idle" }, 2_000);
    const [run] = withSubagentPatch(idle, { sessionId: "c1", state: "unknown" }, 9_000);
    expect(run).toMatchObject({ state: "idle", endedAt: 2_000 });
  });

  it("does not resurrect a run from a conversation already cleared", () => {
    expect(withSubagentPatch([], { sessionId: "c1", state: "unknown" }, 1)).toEqual([]);
  });

  it("keeps the latest activity only", () => {
    let runs = announce();
    for (let i = 0; i < 60; i += 1) runs = withSubagentActivity(runs, "c1", `step ${i}`);
    expect(runs[0].activity).toHaveLength(50);
    expect(runs[0].activity.at(-1)).toBe("step 59");
    expect(withSubagentActivity(runs, "stranger", "x")).toEqual(runs);
  });

  it("forgets the oldest finished runs and never one still going", () => {
    let runs = announce("live");
    for (let i = 0; i < 25; i += 1) {
      runs = withSubagentPatch(runs, { sessionId: `d${i}`, state: "running" }, i);
      runs = withSubagentPatch(runs, { sessionId: `d${i}`, state: "idle" }, i);
    }
    expect(runs).toHaveLength(21);
    expect(runs[0].sessionId).toBe("live");
    expect(runs[1].sessionId).toBe("d5");
  });
});
