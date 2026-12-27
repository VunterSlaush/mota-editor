import { beforeEach, describe, expect, it } from "vitest";
import type { PhoneMessage, PhoneQuestion } from "../../src/core/entities/remote";
import type { ReadPart } from "./computers";
import { bytesOf, Library } from "./library";

describe("Library", () => {
  let asked: PhoneQuestion[];
  let library: Library;
  let readPart: ReadPart;

  beforeEach(() => {
    asked = [];
    library = new Library({
      say: async (message: PhoneMessage) => {
        asked.push(message as PhoneQuestion);
      },
      showPage: async (path, read) => {
        readPart = read;
        return `page://${path}`;
      },
    });
  });

  it("matches answers to questions, whatever order they come in", async () => {
    const page = library.open("t1", "a.html");
    const found = library.find("t1", "md");
    expect(asked).toMatchObject([
      { type: "open", tabId: "t1", path: "a.html" },
      { type: "find", tabId: "t1", text: "md" },
    ]);
    library.heard({ type: "found", id: asked[1].id, paths: ["a.md"] });
    library.heard({ type: "file", id: asked[0].id, data: "aGk=" });
    expect(await page).toBe("aGk=");
    expect(await found).toEqual(["a.md"]);
  });

  it("passes on why a file cannot be opened", async () => {
    const page = library.open("t1", "a.html");
    library.heard({ type: "file", id: asked[0].id, refused: "a.html is gone." });
    await expect(page).rejects.toThrow("a.html is gone.");
  });

  it("opens an empty file as an empty file", async () => {
    const page = library.open("t1", "a.txt");
    library.heard({ type: "file", id: asked[0].id, data: "" });
    expect(await page).toBe("");
  });

  it("shows a page it already has, and asks for the rest of it", async () => {
    expect(await library.showPage("t1", "a.html", "aGk=")).toBe("page://a.html");
    expect(await readPart("a.html")).toEqual(bytesOf("aGk="));
    expect(asked).toEqual([]);
    const style = readPart("a.css");
    expect(asked).toMatchObject([{ type: "open", tabId: "t1", path: "a.css" }]);
    library.heard({ type: "file", id: asked[0].id, data: "cHt9" });
    expect(new TextDecoder().decode(await style)).toBe("p{}");
  });

  it("asks again after a break, but only what was not answered", async () => {
    void library.open("t1", "a.html");
    void library.open("t1", "b.html");
    library.heard({ type: "file", id: asked[0].id, data: "aGk=" });
    asked.length = 0;
    library.askAgain();
    expect(asked).toMatchObject([{ path: "b.html" }]);
  });
});
