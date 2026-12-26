import { Stop } from "@phosphor-icons/react";
import { useEffect, useMemo, useState } from "react";
import { formatCost } from "../../core/entities/cost";
import { formatElapsed } from "../../core/entities/duration";
import { providerById } from "../../core/entities/provider";
import { isRunActive, type SubagentRun } from "../../core/entities/subagentRun";
import { TAB_STATUS_LABELS } from "../../core/entities/tabStatus";
import type { TabState } from "../../core/state/appState";
import { type RunRow, runsOverview } from "../../core/usecases/runsOverview";

interface Props {
  tabs: readonly TabState[];
  currentTabId: string;
  onActivate: (tabId: string) => void;
  onStopSubagent: (tabId: string, sessionId: string) => void;
}

/**
 * UI — every tab's agent at a glance: who is waiting for you, who is
 * working and on what, for how long, and what it has cost. Watching many
 * agents should not mean visiting many tabs.
 */
export function RunsPanel({ tabs, currentTabId, onActivate, onStopSubagent }: Props) {
  const rows = useMemo(() => runsOverview(tabs), [tabs]);
  const now = useClock(rows.some(isTiming));

  return (
    <aside className="worktrees">
      <ul className="changes__list">
        {rows.map((row) => (
          <li key={row.tabId} className="run">
            <button
              type="button"
              className="run__summary"
              title={row.tabId === currentTabId ? "This tab" : "Go to this tab"}
              onClick={() => onActivate(row.tabId)}
            >
              <span className="run__headline">
                <span
                  className={`tab__dot tab__dot--${row.status}`}
                  role="img"
                  aria-label={TAB_STATUS_LABELS[row.status]}
                  title={TAB_STATUS_LABELS[row.status]}
                />
                <span className="run__label">{row.label}</span>
                {row.startedAt !== undefined && (
                  <span className="run__elapsed">
                    {formatElapsed(now - row.startedAt)}
                  </span>
                )}
              </span>
              {row.activity && <span className="run__activity">{row.activity}</span>}
              <span className="run__facts">{factsOf(row).join(" · ")}</span>
            </button>
            {row.subagents.map((run) => (
              <SubagentRow
                key={run.sessionId}
                run={run}
                now={now}
                onStop={() => onStopSubagent(row.tabId, run.sessionId)}
              />
            ))}
          </li>
        ))}
      </ul>
    </aside>
  );
}

function factsOf(row: RunRow): string[] {
  return [
    providerById(row.provider).displayName,
    ...(row.cost ? [`${formatCost(row.cost)} at list price`] : []),
    ...(row.queued > 0 ? [`${row.queued} queued`] : []),
  ];
}

function SubagentRow({
  run,
  now,
  onStop,
}: {
  run: SubagentRun;
  now: number;
  onStop: () => void;
}) {
  const active = isRunActive(run);
  const detail = run.problem ?? run.activity.at(-1) ?? run.description;
  return (
    <div
      className={`run__child ${active ? "" : "run__child--ended"}`}
      title={run.activity.join("\n") || undefined}
    >
      <span
        className={`tab__dot tab__dot--${childDot(run)}`}
        role="img"
        aria-label={childStatus(run)}
        title={childStatus(run)}
      />
      <span className="run__child-text">
        <span className="run__child-title">{run.title || "Subagent"}</span>
        {detail && <span className="run__activity">{detail}</span>}
      </span>
      <span className="run__elapsed">
        {formatElapsed((run.endedAt ?? now) - run.startedAt)}
      </span>
      {active && run.canCancel && (
        <button
          type="button"
          className="worktree-picker__remove"
          aria-label={`Stop ${run.title || "this subagent"}`}
          title="Stop this subagent. The tab's own turn carries on."
          onClick={onStop}
        >
          <Stop size={13} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

function childDot(run: SubagentRun): string {
  if (run.state === "requires_action") return "needsInput";
  if (run.state === "running") return "busy";
  return run.problem ? "error" : "idle";
}

function childStatus(run: SubagentRun): string {
  if (run.state === "requires_action") return "Waiting for you";
  if (run.state === "running") return "Working";
  if (run.state === "stopped") return "Stopped";
  if (run.state === "unknown") return "Lost with its agent";
  return run.problem ? "Failed" : "Finished";
}

function isTiming(row: RunRow): boolean {
  return row.startedAt !== undefined || row.subagents.some(isRunActive);
}

/** The time, ticking once a second only while someone is counting. */
function useClock(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}
