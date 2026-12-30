import {
  limitLevel,
  type PlanLimit,
  percentLeft,
  resetPhrase,
} from "../../core/entities/planLimits";

/** UI — one limit of the user's plan: how much is left, and until when. */
export function PlanLimitRow({ limit, now }: { limit: PlanLimit; now: number }) {
  const left = percentLeft(limit);
  const resets = resetPhrase(limit, now);
  return (
    <div className={`plan-limit plan-limit--${limitLevel(limit)}`}>
      <span className="plan-limit__label">{limit.label}</span>
      <span className="plan-limit__left">{left}% left</span>
      <div className="plan-limit__bar" aria-hidden="true">
        <div className="plan-limit__fill" style={{ width: `${left}%` }} />
      </div>
      {resets && <span className="plan-limit__resets">Starts over {resets}</span>}
    </div>
  );
}
