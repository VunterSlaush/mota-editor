import { describe, expect, it } from "vitest";
import type { ChatMessage } from "./message";
import {
  MOST_MATCHES,
  matchOffsets,
  placeAmongMatches,
  runMentions,
  stepMatch,
} from "./textSearch";
import type { Row } from "./toolRun";

describe("matchOffsets", () => {
  it("finds every place the words appear, whatever their case", () => {
    expect(matchOffsets("Port, port and PORT", "port")).toEqual([0, 6, 15]);
  });

  it("does not count one place twice", () => {
    expect(matchOffsets("aaaa", "aa")).toEqual([0, 2]);
  });

  it("reads a line break as the space it is drawn as", () => {
    expect(matchOffsets("rename the\nport", "the port")).toEqual([7]);
  });

  it("finds nothing for an empty box, or one with only spaces in it", () => {
    expect(matchOffsets("some text", "")).toEqual([]);
    expect(matchOffsets("some text", " ")).toEqual([]);
  });

  it("keeps its place after a letter that is longer in lower case", () => {
    const text = "İstanbul port";

    expect(text.toLowerCase().length).toBeGreaterThan(text.length);
    expect(matchOffsets(text, "port")).toEqual([9]);
  });
});

describe("stepMatch", () => {
  it("goes round at either end", () => {
    expect(stepMatch({ at: 2, total: 3 }, "next")).toBe(0);
    expect(stepMatch({ at: 0, total: 3 }, "previous")).toBe(2);
    expect(stepMatch({ at: 0, total: 3 }, "next")).toBe(1);
  });

  it("has nowhere to go when nothing was found", () => {
    expect(stepMatch({ at: -1, total: 0 }, "next")).toBe(-1);
  });
});

describe("placeAmongMatches", () => {
  it("says which match is shown, out of how many", () => {
    expect(placeAmongMatches({ current: 3, total: 12 })).toBe("3/12");
    expect(placeAmongMatches({ current: 0, total: 0 })).toBe("no matches");
  });

  it("does not claim to have counted them all when it stopped", () => {
    expect(placeAmongMatches({ current: 7, total: MOST_MATCHES })).toBe("7/1000+");
  });
});

describe("runMentions", () => {
  const row = (over: Partial<Row>, message: Partial<ChatMessage> = {}): Row => ({
    message: { id: "m", role: "tool", text: "", ...message },
    count: 1,
    detail: "",
    ...over,
  });

  it("looks at what each row of the run would show", () => {
    const run = [
      row({ detail: "npm test" }, { toolName: "Bash" }),
      row({}, { role: "thought", text: "The port is taken" }),
    ];

    expect(runMentions(run, "NPM")).toBe(true);
    expect(runMentions(run, "bash")).toBe(true);
    expect(runMentions(run, "port is")).toBe(true);
    expect(runMentions(run, "coffee")).toBe(false);
  });

  it("does not open every run for an empty box", () => {
    expect(runMentions([row({ detail: "npm test" })], "")).toBe(false);
  });
});
