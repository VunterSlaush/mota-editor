import {
  limitLevel,
  limitsInForce,
  type PlanLimit,
  percentLeft,
  resetPhrase,
  tightestLimit,
} from "../../src/core/entities/planLimits";
import { PROVIDERS } from "../../src/core/entities/provider";
import type { PlanLimits } from "../../src/core/state/appState";
import { PlanLimitRow } from "../../src/ui/components/PlanLimitRow";

/** What is left of the subscriptions a computer uses: for each the limit that
 *  runs out first, and all of them once opened. */
export function PlanLeft({ planLimits }: { planLimits: PlanLimits }) {
  return PROVIDERS.map(({ id, displayName }) => (
    <ProviderPlan key={id} name={displayName} limits={planLimits[id]} />
  ));
}

interface ProviderPlanProps {
  readonly name: string;
  readonly limits: readonly PlanLimit[] | undefined;
}

function ProviderPlan({ name, limits }: ProviderPlanProps) {
  const now = Date.now();
  const tightest = tightestLimit(limits, now);
  if (!tightest) return null;
  const resets = resetPhrase(tightest, now);
  return (
    <details className={`plan-left plan-left--${limitLevel(tightest)}`}>
      <summary>
        <span>{name} plan</span>
        <strong>
          {percentLeft(tightest)}% left{resets && ` until ${resets}`}
        </strong>
      </summary>
      {limitsInForce(limits, now).map((limit) => (
        <PlanLimitRow key={limit.label} limit={limit} now={now} />
      ))}
    </details>
  );
}
