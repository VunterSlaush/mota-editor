import { beforeEach, describe, expect, it } from "vitest";
import type { CommandInfo } from "../entities/command";
import { assistantMessage, toolCallMessage, userMessage } from "../entities/message";
import { newProject } from "../entities/project";
import type { RemoteFolder } from "../entities/remote";
import { defaultSettings, projectDefaults } from "../state/appState";
import { Store } from "../state/store";
import { AnswerPhoneQuestion } from "./phoneQuestion";

/** A disk that says what was asked of it. */
class FakeDisk {
  readonly read: [string, string | null][] = [];
  readonly listed: (string | null)[] = [];
  problem: string | null = null;

  async readFile(path: string, within: string | null) {
    this.read.push([path, within]);
    if (this.problem) throw this.problem;
    return "aGk=";
  }

  async listFolder(path: string | null): Promise<RemoteFolder> {
    this.listed.push(path);
    if (path === this.problem) throw `${path} is gone.`;
    return { path: path ?? "/Users/me", folders: [], files: [] };
  }
}

const COMMANDS: readonly CommandInfo[] = [
  { name: "/clear", description: "Start a new chat", source: "builtin" },
  { name: "/ship", description: `Ships.\n\n${"And more. ".repeat(50)}`, source: "user" },
];
const FILES = ["README.md", "docs/deck.html", "src/deck.ts", "src/main.ts"];

describe("AnswerPhoneQuestion", () => {
  let store: Store;
  let disk: FakeDisk;
  let questions: AnswerPhoneQuestion;

  beforeEach(() => {
    store = new Store();
    const project = newProject("t1", "/work/shop", projectDefaults(defaultSettings));
    store.dispatch({ type: "tab/opened", project });
    disk = new FakeDisk();
    questions = new AnswerPhoneQuestion(
      store,
      {
        files: { execute: async (tabId) => (tabId === "t1" ? FILES : []) },
        commands: { execute: async (tabId) => (tabId === "t1" ? [...COMMANDS] : []) },
      },
      disk,
    );
  });

  const open = (path: string, tabId = "t1") =>
    questions.answer({ type: "open", id: "q1", tabId, path });
  const find = (text: string) =>
    questions.answer({ type: "find", id: "q1", tabId: "t1", text });
  const say = (message: ReturnType<typeof userMessage>) =>
    store.dispatch({ type: "chat/messageAppended", tabId: "t1", message });

  describe("opening a file", () => {
    it("reads it, and never outside the project", async () => {
      expect(await open("docs/deck.html")).toEqual({
        type: "file",
        id: "q1",
        data: "aGk=",
      });
      await open("/etc/passwd");
      expect(disk.read).toEqual([
        ["docs/deck.html", "/work/shop"],
        ["/etc/passwd", "/work/shop"],
      ]);
    });

    it("goes elsewhere for a file the agent named or made there", async () => {
      say(assistantMessage("The slides are in `~/Desktop/deck.html`."));
      const written = toolCallMessage("c1", "edit", "Write deck.html", "completed");
      const locations = [{ path: "/tmp/deck.html" }];
      say({ ...written, toolCall: { ...written.toolCall!, locations } });

      await open("~/Desktop/deck.html");
      await open("/tmp/deck.html");
      expect(disk.read).toEqual([
        ["~/Desktop/deck.html", null],
        ["/tmp/deck.html", null],
      ]);
    });

    it("does not count what the user named: a phone could name anything", async () => {
      say(userMessage("what is in /etc/passwd"));
      await open("/etc/passwd");
      expect(disk.read).toEqual([["/etc/passwd", "/work/shop"]]);
    });

    it("says why it could not", async () => {
      disk.problem = "deck.html is not on disk any more.";
      expect(await open("deck.html")).toEqual({
        type: "file",
        id: "q1",
        refused: "deck.html is not on disk any more.",
      });
      expect(await open("a.md", "gone")).toMatchObject({ refused: /closed/ });
    });
  });

  it("finds files by name, what is made to be read before the code", async () => {
    expect(await find("deck")).toEqual({
      type: "found",
      id: "q1",
      paths: ["docs/deck.html", "src/deck.ts"],
    });
  });

  it("lists the documents before the code when nothing is asked for", async () => {
    expect(await find("")).toMatchObject({
      paths: ["README.md", "docs/deck.html", "src/deck.ts", "src/main.ts"],
    });
  });

  describe("looking through folders", () => {
    const look = (path: string | null) =>
      questions.answer({ type: "folder", id: "q1", path });

    it("shows the one it is asked for", async () => {
      const folder = { path: "/work", folders: [], files: [], trusted: false };
      expect(await look("/work")).toEqual({ type: "folder", id: "q1", folder });
    });

    it("says of a folder whether the user vouched for it", async () => {
      const patch = { trustedFolders: ["/work/site"] };
      store.dispatch({ type: "settings/changed", patch });
      expect(await look("/work/site")).toMatchObject({ folder: { trusted: true } });
      expect(await look("/work/found")).toMatchObject({ folder: { trusted: false } });
    });

    it("begins where the projects are", async () => {
      expect(await look(null)).toMatchObject({ folder: { path: "/work" } });
    });

    it("begins at home when that is gone, or nothing is open", async () => {
      disk.problem = "/work";
      expect(await look(null)).toMatchObject({ folder: { path: "/Users/me" } });
      store.dispatch({ type: "tab/closed", tabId: "t1" });
      expect(await look(null)).toMatchObject({ folder: { path: "/Users/me" } });
      expect(disk.listed).toEqual(["/work", null, null]);
    });

    it("says why it could not", async () => {
      disk.problem = "/old";
      expect(await look("/old")).toEqual({
        type: "folder",
        id: "q1",
        refused: "/old is gone.",
      });
    });
  });

  it("lists the commands, each with a line about it that fits a phone", async () => {
    const answer = await questions.answer({ type: "commands", id: "q1", tabId: "t1" });
    if (answer.type !== "commands") throw new Error(answer.type);
    const [clear, ship] = answer.commands;
    expect(answer).toMatchObject({ id: "q1" });
    expect(clear).toEqual({ name: "/clear", description: "Start a new chat" });
    expect(ship.description).toMatch(/^Ships\. And more\. .*…$/);
    expect(ship.description.length).toBeLessThan(200);
  });
});
