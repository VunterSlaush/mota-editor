import { describe, expect, it } from "vitest";
import { InTurn } from "./inTurn";

describe("InTurn", () => {
  it("does not begin the next before the last has ended, or failed", async () => {
    const saves = new InTurn();
    const log: string[] = [];
    const save = (name: string, ms: number) => async () => {
      log.push(`${name} begins`);
      await new Promise((resolve) => setTimeout(resolve, ms));
      log.push(`${name} ends`);
      if (name === "a") throw new Error("disk full");
      return name;
    };
    const first = saves.run(save("a", 10));
    const second = saves.run(save("b", 0));
    await expect(first).rejects.toThrow("disk full");
    expect(await second).toBe("b");
    expect(log).toEqual(["a begins", "a ends", "b begins", "b ends"]);
  });
});
