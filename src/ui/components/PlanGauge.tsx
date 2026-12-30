import { useCallback, useRef, useState } from "react";
import {
  limitLevel,
  limitsInForce,
  type PlanLimit,
  percentLeft,
  resetPhrase,
  tightestLimit,
} from "../../core/entities/planLimits";
import { useDismiss } from "../useDismiss";
import { PlanLimitRow } from "./PlanLimitRow";

interface Props {
  /** Undefined until the agent has said anything about them. */
  limits: readonly PlanLimit[] | undefined;
}

/**
 * UI — how much is left of the subscription the agent runs on: the limit
 * that will stop it first, and all of them on click.
 *
 * Words rather than another ring: the one beside it fills up as the chat
 * grows, and this counts down.
 */
export function PlanGauge({ limits }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(root, open ? close : null);

  const now = Date.now();
  const tightest = tightestLimit(limits, now);
  if (!tightest) return null;

  const left = `${percentLeft(tightest)}% left`;
  const resets = resetPhrase(tightest, now);
  return (
    <div className="context-gauge" ref={root}>
      <button
        type="button"
        className={`context-gauge__trigger plan-gauge plan-gauge--${limitLevel(tightest)}`}
        title={`${tightest.label}: ${left}${resets && `. Starts over ${resets}`}.`}
        aria-label={`Your plan: ${left} of the ${tightest.label}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {left}
      </button>
      {open && (
        <div className="context-gauge__panel">
          <div className="context-gauge__caption">Left of your plan</div>
          {limitsInForce(limits, now).map((limit) => (
            <PlanLimitRow key={limit.label} limit={limit} now={now} />
          ))}
        </div>
      )}
    </div>
  );
}
