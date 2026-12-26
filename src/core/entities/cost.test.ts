import { describe, expect, it } from "vitest";
import { costBetween, formatCost } from "./cost";

const usd = (amount: number) => ({ amount, currency: "USD" });

describe("costBetween", () => {
  it("is the difference between two readings of the running total", () => {
    expect(costBetween(usd(1), usd(1.25))).toEqual(usd(0.25));
  });

  it("is the whole total when nothing came before it", () => {
    expect(costBetween(undefined, usd(0.4))).toEqual(usd(0.4));
  });

  it("says nothing when the agent reported nothing new", () => {
    const reading = usd(1);
    expect(costBetween(reading, reading)).toBeUndefined();
    expect(costBetween(reading, undefined)).toBeUndefined();
  });

  it("says nothing when the count started again", () => {
    expect(costBetween(usd(2), usd(0.1))).toBeUndefined();
  });

  it("never subtracts one currency from another", () => {
    expect(costBetween(usd(1), { amount: 2, currency: "EUR" })).toBeUndefined();
  });
});

describe("formatCost", () => {
  it("writes dollars the way the rest of the app does", () => {
    expect(formatCost(usd(1.234))).toBe("$1.23");
    expect(formatCost(usd(0.004))).toBe("<$0.01");
  });

  it("names any other currency rather than guessing its symbol", () => {
    expect(formatCost({ amount: 3, currency: "EUR" })).toBe("3.00 EUR");
  });
});
