/**
 * Entities layer — one session the tab's agent delegated work to.
 *
 * Its full output is deliberately not kept: keeping it out of the
 * conversation is what delegating was for. What stays is enough to
 * answer "what is it doing, for how long, and did it work?".
 */
export interface SubagentRun {
  readonly sessionId: string;
  readonly title: string;
  readonly description: string;
  /** running | requires_action | idle | stopped | unknown. */
  readonly state: string;
  /** What went wrong, when it did not simply finish. */
  readonly problem?: string;
  /** Whether the agent lets this one be stopped on its own. */
  readonly canCancel: boolean;
  /** What it did, oldest first. */
  readonly activity: readonly string[];
  readonly startedAt: number;
  readonly endedAt?: number;
}

/** What the agent said about a run. Absent means unchanged. */
export interface SubagentPatch {
  readonly sessionId: string;
  readonly title?: string;
  readonly description?: string;
  readonly state?: string;
  readonly problem?: string;
  readonly canCancel?: boolean;
}

/** Enough to see the shape of the work without growing for ever. */
const ACTIVITY_LIMIT = 50;
/** Finished runs kept. The ones still going are never dropped. */
const FINISHED_LIMIT = 20;

/** True while the child has work in hand, waiting on the user included. */
export function isRunActive(run: { readonly state: string }): boolean {
  return run.state === "running" || run.state === "requires_action";
}

export function hasActiveRun(runs: readonly SubagentRun[] | undefined): boolean {
  return runs?.some(isRunActive) ?? false;
}

/** Fold one announcement or patch in. `at` is the caller's clock. */
export function withSubagentPatch(
  runs: readonly SubagentRun[],
  patch: SubagentPatch,
  at: number,
): readonly SubagentRun[] {
  const existing = runs.find((run) => run.sessionId === patch.sessionId);
  if (existing) {
    const patched = applyPatch(existing, patch, at);
    return withinLimit(runs.map((run) => (run === existing ? patched : run)));
  }
  // "Nobody knows" about a run nobody here has heard of: the agent
  // process ended after this conversation had already been cleared.
  if (patch.state === "unknown") return runs;
  const fresh: SubagentRun = {
    sessionId: patch.sessionId,
    title: "",
    description: "",
    state: "idle",
    canCancel: false,
    activity: [],
    startedAt: at,
  };
  return withinLimit([...runs, applyPatch(fresh, patch, at)]);
}

export function withSubagentActivity(
  runs: readonly SubagentRun[],
  sessionId: string,
  detail: string,
): readonly SubagentRun[] {
  return runs.map((run) =>
    run.sessionId === sessionId
      ? { ...run, activity: [...run.activity, detail].slice(-ACTIVITY_LIMIT) }
      : run,
  );
}

function applyPatch(run: SubagentRun, patch: SubagentPatch, at: number): SubagentRun {
  const labelled = {
    ...run,
    title: patch.title ?? run.title,
    description: patch.description ?? run.description,
    canCancel: patch.canCancel ?? run.canCancel,
  };
  if (patch.state === undefined) return labelled;

  const wasActive = isRunActive(run);
  // Losing sight of a run that had already ended changes nothing.
  if (patch.state === "unknown" && !wasActive) return labelled;

  const { problem: _, endedAt: ended, ...rest } = labelled;
  const active = isRunActive({ state: patch.state });
  return {
    ...rest,
    state: patch.state,
    // The same child can be given more work: that is a new stretch.
    startedAt: active && !wasActive ? at : run.startedAt,
    ...(patch.problem ? { problem: patch.problem } : {}),
    ...(active ? {} : { endedAt: wasActive ? at : (ended ?? at) }),
  };
}

function withinLimit(runs: readonly SubagentRun[]): readonly SubagentRun[] {
  const excess = runs.filter((run) => !isRunActive(run)).length - FINISHED_LIMIT;
  if (excess <= 0) return runs;
  const dropped = new Set(runs.filter((run) => !isRunActive(run)).slice(0, excess));
  return runs.filter((run) => !dropped.has(run));
}
