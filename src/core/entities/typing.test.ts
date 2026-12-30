import { describe, expect, it } from "vitest";
import { indentAt, indentUnit } from "./typing";

describe("indentUnit", () => {
  it("is what the file already uses", () => {
    expect(indentUnit("if x:\n    y\n")).toBe("    ");
    expect(indentUnit("{\n\t\ta\n}")).toBe("\t");
    expect(indentUnit("a {\n  b {\n    c")).toBe("  ");
  });

  it("does not take the star of a comment for one", () => {
    expect(indentUnit("/**\n * About\n */\nf() {\n    g();\n}")).toBe("    ");
  });

  it("is two spaces in a file that has none", () => {
    expect(indentUnit("# Title\n")).toBe("  ");
  });
});

describe("indentAt", () => {
  it("is the space at the start of the line the caret is on", () => {
    const text = "a\n    b\nc";

    expect(indentAt(text, text.indexOf("b") + 1)).toBe("    ");
    expect(indentAt(text, text.length)).toBe("");
  });

  it("is no more than what is before the caret", () => {
    expect(indentAt("    b", 2)).toBe("  ");
  });
});
