import { describe, expect, it } from "vitest";
import { linkedFile } from "./fileLinks";

describe("linkedFile", () => {
  it("finds a file from the project's folder, or from another file's", () => {
    expect(linkedFile("docs/a.html")).toBe("docs/a.html");
    expect(linkedFile("./a.md#part-2")).toBe("a.md");
    expect(linkedFile("b.md", "docs/a.md")).toBe("docs/b.md");
    expect(linkedFile("../src/x.ts:42", "docs/adr/a.md")).toBe("docs/src/x.ts");
    expect(linkedFile("../b.md", "/work/docs/a.md")).toBe("/work/b.md");
    expect(linkedFile("my%20deck.html", "docs/a.md")).toBe("docs/my deck.html");
  });

  it("leaves a whole path alone", () => {
    expect(linkedFile("/tmp/a.html", "docs/a.md")).toBe("/tmp/a.html");
    expect(linkedFile("~/Desktop/deck.pptx")).toBe("~/Desktop/deck.pptx");
  });

  it("keeps out what is not a file", () => {
    for (const href of ["https://a.b/c.html", "mailto:a@b.c", "//a.b/c", "#top", ""]) {
      expect(linkedFile(href), href).toBeNull();
    }
    expect(linkedFile("%E0%A4%A")).toBeNull();
  });
});
