import { describe, expect, it } from "vitest";
import { documentKind, isDocument, mimeType, namesFile } from "./document";

describe("documentKind", () => {
  it.each([
    ["deck/slides.html", "page"],
    ["README.MD", "markdown"],
    ["shots/a.png", "picture"],
    ["logo.svg", "picture"],
    ["src/main.rs", "text"],
    [".gitignore", "text"],
    ["Makefile", "text"],
    ["C:\\work\\deck.pptx", "other"],
    ["report.pdf", "other"],
    ["app.zip", "other"],
  ])("knows how to show %s", (path, kind) => {
    expect(documentKind(path)).toBe(kind);
  });
});

describe("isDocument", () => {
  it("is what is made to be looked at, and not the code", () => {
    const made = ["a.html", "a.md", "a.png", "a.pdf", "a.pptx", "a.docx", "a.xlsx"];
    expect(made.filter(isDocument)).toEqual(made);
    expect(["a.ts", "a.json", "a.css", "Makefile", "a.zip"].filter(isDocument)).toEqual(
      [],
    );
  });
});

describe("mimeType", () => {
  it("is what a page's parts need to work", () => {
    expect(mimeType("a/index.html")).toBe("text/html; charset=utf-8");
    expect(mimeType("a/style.css")).toBe("text/css; charset=utf-8");
    expect(mimeType("a/app.JS")).toBe("text/javascript; charset=utf-8");
    expect(mimeType("a/logo.svg")).toBe("image/svg+xml");
    expect(mimeType("a/font.woff2")).toBe("font/woff2");
    expect(mimeType("a/thing")).toBe("application/octet-stream");
  });
});

describe("namesFile", () => {
  it("finds the file a piece of text names, without its line", () => {
    expect(namesFile("docs/slides.html")).toBe("docs/slides.html");
    expect(namesFile("src/main.ts:42")).toBe("src/main.ts");
    expect(namesFile("~/Desktop/My deck.pptx")).toBe("~/Desktop/My deck.pptx");
    expect(namesFile("./README.md")).toBe("README.md");
  });

  it("leaves everything else alone", () => {
    for (const text of [
      "npm run build",
      "node build.js",
      "Array.map",
      "console.log",
      "event.key",
      "v1.2.3",
      "example.com",
      "https://example.com/a.html",
      "a = b.html\nc",
    ]) {
      expect(namesFile(text), text).toBeNull();
    }
  });
});
