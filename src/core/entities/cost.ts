import { formatUsd } from "./modelPricing";

/**
 * Entities layer — money, as an agent reports it.
 *
 * A session's running total, not a price we worked out: it covers what
 * the agent did in the conversation, delegated work included. On a
 * subscription plan it is still list price, and nobody is charged it.
 */
export interface Cost {
  readonly amount: number;
  /** ISO 4217, e.g. "USD". */
  readonly currency: string;
}

export function formatCost(cost: Cost): string {
  return cost.currency === "USD"
    ? formatUsd(cost.amount)
    : `${cost.amount.toFixed(2)} ${cost.currency}`;
}

/**
 * What was spent between two readings of a running total, or undefined
 * when the readings cannot say: nothing new was reported, the currency
 * changed, or the total went DOWN — which is the agent starting its
 * count again after a restart or a rewind, not a refund.
 */
export function costBetween(
  before: Cost | undefined,
  after: Cost | undefined,
): Cost | undefined {
  if (!after || after === before) return undefined;
  if (!before) return after;
  if (before.currency !== after.currency || after.amount < before.amount) {
    return undefined;
  }
  return { amount: after.amount - before.amount, currency: after.currency };
}
