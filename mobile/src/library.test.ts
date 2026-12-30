import { beforeEach, describe, expect, it } from "vitest";
import {
  type PhoneMessage,
  type PhoneQuestion,
  takenBackFileId,
} from "../../src/core/entities/remote";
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

  it("lists the commands of a tab", async () => {
    const commands = library.commands("t1");
    expect(asked).toMatchObject([{ type: "commands", tabId: "t1" }]);
    const clear = { name: "/clear", description: "Start a new chat" };
    library.heard({ type: "commands", id: asked[0].id, commands: [clear] });
    expect(await commands).toEqual([clear]);
  });

  it("looks in a folder, or passes on why it cannot", async () => {
    const folder = { path: "/work", folders: [], files: ["a.txt"] };
    const start = library.folder(null);
    const gone = library.folder("/gone");
    expect(asked).toMatchObject([
      { type: "folder", path: null },
      { type: "folder", path: "/gone" },
    ]);
    library.heard({ type: "folder", id: asked[0].id, folder });
    library.heard({ type: "folder", id: asked[1].id, refused: "/gone is gone." });
    expect(await start).toEqual(folder);
    await expect(gone).rejects.toThrow("/gone is gone.");
  });

  it("creates a folder, and finds out where it is", async () => {
    const created = library.createFolder("/work", "diseño");
    expect(asked).toMatchObject([
      { type: "createFolder", within: "/work", name: "diseño" },
    ]);
    library.heard({ type: "answer", id: asked[0].id });
    await Promise.resolve();
    // Some disks keep an accent as a letter of its own.
    const name = "diseño".normalize("NFD");
    const folders = [{ name, path: `/work/${name}` }];
    library.heard({
      type: "folder",
      id: asked[1].id,
      folder: { path: "/work", folders, files: [] },
    });
    expect(await created).toBe(`/work/${name}`);
  });

  it("passes on why a folder cannot be created", async () => {
    const created = library.createFolder("/work", "shop");
    library.heard({ type: "answer", id: asked[0].id, refused: "It is there already." });
    await expect(created).rejects.toThrow("It is there already.");
  });

  it("takes a prompt back with its files, or passes on why it cannot", async () => {
    const prompt = { text: "then test it", files: ["a.csv", "b.png"] };
    const taken = library.takeBack("t1", 1, prompt);
    const gone = library.takeBack("t1", 0, { text: "first" });
    expect(asked).toMatchObject([
      { type: "unqueue", tabId: "t1", index: 1, text: "then test it" },
      { type: "unqueue", tabId: "t1", index: 0, text: "first" },
    ]);
    library.heard({ type: "answer", id: asked[0].id });
    library.heard({ type: "answer", id: asked[1].id, refused: "Too late." });
    expect(await taken).toEqual({
      text: "then test it",
      files: [
        { id: takenBackFileId(asked[0].id, 0), name: "a.csv" },
        { id: takenBackFileId(asked[0].id, 1), name: "b.png" },
      ],
    });
    await expect(gone).rejects.toThrow("Too late.");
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
