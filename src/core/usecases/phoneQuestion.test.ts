import { beforeEach, describe, expect, it } from "vitest";
import { assistantMessage, toolCallMessage, userMessage } from "../entities/message";
import { newProject } from "../entities/project";
import { defaultSettings, projectDefaults } from "../state/appState";
import { Store } from "../state/store";
import { AnswerPhoneQuestion } from "./phoneQuestion";

/** A disk that says what was asked of it. */
class FakeDisk {
  readonly read: [string, string | null][] = [];
  problem: string | null = null;

  async readFile(path: string, within: string | null) {
    this.read.push([path, within]);
    if (this.problem) throw this.problem;
    return "aGk=";
  }
}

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
      { execute: async (tabId) => (tabId === "t1" ? FILES : []) },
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
});
