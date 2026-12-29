import { beforeEach, describe, expect, it } from "vitest";
import { Suggester } from "./suggester";

const COMMANDS = [
  { name: "/clear", description: "Start a new chat" },
  { name: "/review", description: "Review the changes" },
];

describe("Suggester", () => {
  let timesAsked: number;
  let searches: string[];
  let suggester: Suggester;

  const find = async (text: string) => {
    searches.push(text);
    return ["src/price.ts"];
  };

  beforeEach(() => {
    timesAsked = 0;
    searches = [];
    const commands = async () => {
      timesAsked += 1;
      return COMMANDS;
    };
    suggester = new Suggester({ commands, find });
  });

  it("finishes a command, and leaves what is before it", async () => {
    expect(await suggester.finish("first /RE")).toEqual([
      { name: "/review", about: "Review the changes", text: "first /review " },
    ]);
    expect(await suggester.finish("/")).toHaveLength(2);
  });

  it("finishes the name of a file", async () => {
    expect(await suggester.finish("look at @pri")).toEqual([
      { name: "price.ts", about: "src", text: "look at src/price.ts " },
    ]);
    expect(searches).toEqual(["pri"]);
  });

  it("has nothing to say about other words", async () => {
    expect(await suggester.finish("")).toEqual([]);
    expect(await suggester.finish("me@example.com and/or")).toEqual([]);
    expect(await suggester.finish("/review ")).toEqual([]);
    expect([timesAsked, searches]).toEqual([0, []]);
  });

  it("asks for the commands once for each word, because they change", async () => {
    await suggester.finish("/r");
    await suggester.finish("/re");
    expect(timesAsked).toBe(1);
    await suggester.finish("/review ");
    await suggester.finish("/review /c");
    expect(timesAsked).toBe(2);
  });

  it("does without commands on a computer that cannot list them", async () => {
    suggester = new Suggester({ commands: null, find });
    expect(await suggester.finish("/r")).toEqual([]);
    expect(await suggester.finish("@pri")).toHaveLength(1);
  });
});
