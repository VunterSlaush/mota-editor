import { describe, expect, it } from "vitest";
import type { RemoteTab } from "../../src/core/entities/remote";
import { foldedIn, keepFolded, summaryOf, toggled } from "./folded";

const tab = (status: RemoteTab["status"]): RemoteTab => ({
  id: status,
  label: status,
  provider: "claude",
  status,
  activity: "",
  busy: false,
  queued: 0,
});

describe("what a folded computer says of its tabs", () => {
  it("counts them", () => {
    expect(summaryOf([])).toBe("No tabs");
    expect(summaryOf([tab("idle")])).toBe("1 tab");
    expect(summaryOf([tab("idle"), tab("done")])).toBe("2 tabs");
  });

  it("begins with those that need the user", () => {
    expect(summaryOf([tab("busy"), tab("idle"), tab("needsInput")])).toBe(
      "1 waiting for you · 1 working · 3 tabs",
    );
  });

  it("does not hide a failure", () => {
    expect(summaryOf([tab("error"), tab("error")])).toBe("2 failed · 2 tabs");
  });
});

describe("which computers are folded", () => {
  const memoryWith = (kept: string | null) => {
    let value = kept;
    return {
      getItem: () => value,
      setItem: (_key: string, next: string) => {
        value = next;
      },
    };
  };

  it("is none at first", () => {
    expect([...foldedIn(memoryWith(null))]).toEqual([]);
  });

  it("is remembered", () => {
    const memory = memoryWith(null);
    keepFolded(memory, new Set(["mac", "pc"]));
    expect([...foldedIn(memory)]).toEqual(["mac", "pc"]);
  });

  it("survives a memory that makes no sense", () => {
    expect([...foldedIn(memoryWith("{not json"))]).toEqual([]);
    expect([...foldedIn(memoryWith("null"))]).toEqual([]);
  });

  it("changes for one computer at a time", () => {
    const one = toggled(new Set(["mac"]), "pc");
    expect([...one]).toEqual(["mac", "pc"]);
    expect([...toggled(one, "mac")]).toEqual(["pc"]);
  });
});
