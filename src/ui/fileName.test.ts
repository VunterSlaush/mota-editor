import { describe, expect, it } from "vitest";
import { within } from "./fileName";

describe("within", () => {
  it("shortens a path an agent wrote out in full", () => {
    expect(within("/work/shop", "/work/shop/src/a.ts")).toBe("src/a.ts");
    expect(within("C:\\work\\shop", "C:\\work\\shop\\a.ts")).toBe("a.ts");
  });

  it("leaves any other path as it is", () => {
    expect(within("/work/shop", "src/a.ts")).toBe("src/a.ts");
    expect(within("/work/shop", "/work/shopping/a.ts")).toBe("/work/shopping/a.ts");
    expect(within("/work/shop", "/tmp/a.ts")).toBe("/tmp/a.ts");
  });
});
