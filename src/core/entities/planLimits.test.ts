import { describe, expect, it } from "vitest";
import {
  limitLevel,
  limitsInForce,
  type PlanLimit,
  percentLeft,
  resetPhrase,
  tightestLimit,
} from "./planLimits";

const at = (day: number, hour: number, minute = 0) =>
  new Date(2027, 0, day, hour, minute).getTime();
const NOW = at(4, 12);

const limit = (
  label: string,
  usedPercent: number,
  more: Partial<PlanLimit> = {},
): PlanLimit => ({ label, usedPercent, isGeneral: true, ...more });
const until = (time: number) => ({ resetsAt: new Date(time).toISOString() });

describe("percentLeft", () => {
  it("is what the agent has not used", () => {
    expect(percentLeft(limit("5-hour limit", 38))).toBe(62);
  });

  it("does not say that nothing is left while something is", () => {
    expect(percentLeft(limit("5-hour limit", 99.6))).toBe(1);
    expect(percentLeft(limit("5-hour limit", 100))).toBe(0);
  });

  it("is never less than nothing", () => {
    expect(percentLeft(limit("Extra usage", 130))).toBe(0);
  });
});

describe("limitLevel", () => {
  it("warns before it runs out", () => {
    const levels = [0, 74, 75, 89, 90, 100].map((used) => limitLevel(limit("", used)));
    expect(levels).toEqual(["fine", "fine", "low", "low", "critical", "critical"]);
  });
});

describe("limitsInForce", () => {
  it("drops what has started over since it was reported", () => {
    const over = limit("5-hour limit", 90, until(NOW));
    const running = limit("Weekly limit", 20, until(NOW + 1));
    const noDate = limit("Extra usage", 5);
    expect(limitsInForce([over, running, noDate], NOW)).toEqual([running, noDate]);
  });

  it("knows of none for a provider that has not said anything", () => {
    expect(limitsInForce(undefined, NOW)).toEqual([]);
  });
});

describe("tightestLimit", () => {
  it("is the one that will stop the agent first", () => {
    const limits = [limit("5-hour limit", 38), limit("Weekly limit", 80)];
    expect(tightestLimit(limits, NOW)?.label).toBe("Weekly limit");
  });

  it("leaves out what may not hold for the next prompt", () => {
    const opus = limit("Opus weekly", 99, { isGeneral: false });
    expect(tightestLimit([limit("5-hour limit", 38), opus], NOW)?.label).toBe(
      "5-hour limit",
    );
    expect(tightestLimit([opus], NOW)).toBeUndefined();
  });

  it("is not one that has started over", () => {
    const over = limit("5-hour limit", 90, until(NOW - 1));
    expect(tightestLimit([over], NOW)).toBeUndefined();
  });
});

describe("resetPhrase", () => {
  const phrase = (time: number) => resetPhrase(limit("", 0, until(time)), NOW);

  it("gives the time today, the day this week, and else the date", () => {
    // The clock is the one of whoever runs this; the words are English.
    expect(phrase(at(4, 16, 10))).toMatch(/^(4:10\sPM|16:10)$/);
    expect(phrase(at(7, 21))).toMatch(/^Thu,? (9:00\sPM|21:00)$/);
    expect(phrase(at(31, 9))).toBe("Jan 31");
  });

  it("does not mistake the same weekday of next week for today's", () => {
    expect(phrase(at(11, 11))).toBe("Jan 11");
  });

  it("says nothing without a date that can be read", () => {
    expect(resetPhrase(limit("", 0), NOW)).toBe("");
    expect(resetPhrase(limit("", 0, { resetsAt: "soon" }), NOW)).toBe("");
  });
});
