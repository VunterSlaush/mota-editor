import { beforeEach, describe, expect, it } from "vitest";
import type { PermissionPolicy } from "../entities/agentSettings";
import { approvalMessage, linkMessage, questionMessage } from "../entities/message";
import { newProject } from "../entities/project";
import {
  type PhoneCommand,
  type RemoteFolder,
  takenBackFileId,
} from "../entities/remote";
import { defaultSettings, projectDefaults } from "../state/appState";
import { Store } from "../state/store";
import { type PhoneActions, RunPhoneCommand } from "./phoneCommand";
import { LONGEST_TEXT, remoteQueue } from "./remoteView";

/** Writes down what was set in motion, and fails when told to. */
class RecordingActions implements PhoneActions {
  readonly calls: unknown[][] = [];
  failing = false;

  readonly sendPrompt = {
    ...this.recorder("send"),
    removeQueued: (tabId: string, index: number) => {
      this.calls.push(["unqueue", tabId, index]);
    },
  };
  readonly cancelTurn = this.recorder("stop");
  readonly respondPermission = this.recorder("approve");
  readonly respondQuestion = this.recorder("reply");
  readonly respondLink = this.recorder("link");
  readonly openProject = { open: this.recorder("openProject").execute };
  readonly alerts = {
    turnOn: this.recorder("alerts on").execute,
    turnOff: this.recorder("alerts off").execute,
    test: async () => {
      if (this.failing) throw "ntfy could not be reached.";
      this.calls.push(["alerts test"]);
    },
  };

  private recorder(name: string) {
    return {
      execute: async (...args: unknown[]) => {
        this.calls.push([name, ...args]);
        if (this.failing) throw new Error("No active agent session for this tab.");
      },
    };
  }
}

/** Keeps files where a test can look, and fails when told to. */
class FakeFiles {
  readonly saved: string[][] = [];
  readonly created: string[] = [];
  failing = false;

  async saveFile(name: string, data: string): Promise<string> {
    // Slower than a prompt that comes right behind it.
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (this.failing) throw new Error("No space left on device");
    this.saved.push([name, data]);
    return `/tmp/${name}`;
  }

  async createFolder(within: string, name: string): Promise<void> {
    if (name === "taken") throw "There is already a “taken” here.";
    this.created.push(`${within}/${name}`);
  }

  async listFolder(path: string | null): Promise<RemoteFolder> {
    if (path === "/gone") throw "/gone is not there any more.";
    return { path: path ?? "/", folders: [], files: [] };
  }
}

const ALLOW = { optionId: "allow", name: "Allow", kind: "allow_once" };
const BYPASS = {
  optionId: "exit-plan-bypass",
  name: "Yes, and bypass",
  kind: "allow_always",
};

describe("RunPhoneCommand", () => {
  let store: Store;
  let actions: RecordingActions;
  let files: FakeFiles;
  let commands: RunPhoneCommand;

  beforeEach(() => {
    store = new Store();
    const project = newProject("t1", "/work/shop", projectDefaults(defaultSettings));
    store.dispatch({ type: "tab/opened", project });
    actions = new RecordingActions();
    files = new FakeFiles();
    commands = new RunPhoneCommand(store, actions, files);
  });

  const send = (text: string): Extract<PhoneCommand, { type: "send" }> => ({
    type: "send",
    id: "c1",
    tabId: "t1",
    text,
  });
  const approve = (optionId: string): PhoneCommand => ({
    type: "approve",
    id: "c1",
    tabId: "t1",
    requestId: "r1",
    optionId,
  });
  const ask = (options = [ALLOW]) =>
    store.dispatch({
      type: "chat/messageAppended",
      tabId: "t1",
      message: approvalMessage("Run npm test?", { requestId: "r1", options }),
    });

  it("sends a prompt to the tab it names", async () => {
    expect(await commands.execute(send("fix the build"))).toBeUndefined();
    expect(actions.calls).toEqual([["send", "t1", "fix the build", []]]);
  });

  describe("files", () => {
    const file = (id: string): PhoneCommand => ({
      type: "file",
      id,
      tabId: "t1",
      name: `${id}.png`,
      data: "aGk=",
    });
    const withFiles = (...ids: string[]): PhoneCommand => ({
      type: "send",
      id: "c1",
      tabId: "t1",
      text: "look",
      files: ids,
    });

    it("go with the prompt that names them, even right behind them", async () => {
      const saving = commands.execute(file("f1"));
      expect(await commands.execute(withFiles("f1"))).toBeUndefined();
      expect(await saving).toBeUndefined();
      expect(files.saved).toEqual([["f1.png", "aGk="]]);
      expect(actions.calls).toEqual([["send", "t1", "look", ["/tmp/f1.png"]]]);
    });

    it("that never arrived hold the prompt back", async () => {
      expect(await commands.execute(withFiles("f1"))).toMatch(/attach it again/i);
      expect(actions.calls).toEqual([]);
    });

    it("that could not be saved are refused, and so is the prompt", async () => {
      files.failing = true;
      expect(await commands.execute(file("f1"))).toMatch(/could not be saved/i);
      expect(await commands.execute(withFiles("f1"))).toMatch(/attach it again/i);
    });
  });

  it("does not keep the phone waiting for the agent to start", async () => {
    actions.sendPrompt.execute = () => new Promise(() => undefined);
    expect(await commands.execute(send("hello"))).toBeUndefined();
  });

  it("stops a turn", async () => {
    expect(
      await commands.execute({ type: "stop", id: "c1", tabId: "t1" }),
    ).toBeUndefined();
    expect(actions.calls).toEqual([["stop", "t1"]]);
  });

  describe("taking a prompt back out of the queue", () => {
    const queue = (prompt: string, attachments: readonly string[] = []) =>
      store.dispatch({ type: "chat/promptQueued", tabId: "t1", prompt, attachments });
    const unqueue = (index: number, text: string): PhoneCommand => ({
      type: "unqueue",
      id: "c1",
      tabId: "t1",
      index,
      text,
    });

    it("lets the phone send it again with the files it had", async () => {
      queue("first");
      queue("second", ["/work/shop/a.csv", "/tmp/b.png"]);
      expect(await commands.execute(unqueue(1, "second"))).toBeUndefined();

      const files = [takenBackFileId("c1", 1)]; // one was dropped
      await commands.execute({ ...send("better"), id: "c2", files });
      expect(actions.calls).toEqual([
        ["unqueue", "t1", 1],
        ["send", "t1", "better", ["/tmp/b.png"]],
      ]);
    });

    it("is refused when another one is in that place by now", async () => {
      queue("second");
      expect(await commands.execute(unqueue(0, "first"))).toMatch(/no longer waiting/);
      expect(await commands.execute(unqueue(1, "second"))).toMatch(/no longer waiting/);
      expect(actions.calls).toEqual([]);
    });

    it("is refused when the phone has only the beginning of it", async () => {
      queue("x".repeat(LONGEST_TEXT + 1));
      const [{ text }] = remoteQueue(store.getState().tabs[0].queued);
      expect(await commands.execute(unqueue(0, text))).toMatch(/too long/);
      expect(actions.calls).toEqual([]);
    });
  });

  it("opens a folder as a tab, if it is there", async () => {
    const open = (path: string) =>
      commands.execute({ type: "openProject", id: "c1", path, trusted: true });
    expect(await open("/work/site")).toBeUndefined();
    expect(await open("/gone")).toBe("/gone is not there any more.");
    expect(actions.calls).toEqual([["openProject", "/work/site"]]);
    actions.failing = true;
    expect(await open("/work/site")).toMatch(/could not be opened/);
  });

  it("opens no folder that nobody vouched for", async () => {
    const open = { type: "openProject", id: "c1", path: "/work/found" } as const;
    expect(await commands.execute(open)).toMatch(/whether you trust this folder/);
    expect(actions.calls).toEqual([]);
    const patch = { trustedFolders: ["/work/found"] };
    store.dispatch({ type: "settings/changed", patch });
    expect(await commands.execute(open)).toBeUndefined();
  });

  it("turns alerts on and off, and tries them out", async () => {
    for (const want of ["on", "test", "off"] as const) {
      expect(await commands.execute({ type: "alerts", id: want, want })).toBeUndefined();
    }
    expect(actions.calls).toEqual([["alerts on"], ["alerts test"], ["alerts off"]]);
    actions.failing = true;
    expect(await commands.execute({ type: "alerts", id: "c1", want: "test" })).toBe(
      "ntfy could not be reached.",
    );
  });

  it("creates a folder, or passes on why it cannot", async () => {
    const create = (name: string) =>
      commands.execute({ type: "createFolder", id: "c1", within: "/work", name });
    expect(await create("site")).toBeUndefined();
    expect(await create("taken")).toBe("There is already a “taken” here.");
    expect(files.created).toEqual(["/work/site"]);
  });

  it("says so when the tab has been closed", async () => {
    const refusal = await commands.execute({ ...send("hello"), tabId: "gone" });
    expect(refusal).toContain("closed");
    expect(actions.calls).toEqual([]);
  });

  it("answers an approval that is still waiting", async () => {
    ask();
    expect(await commands.execute(approve("allow"))).toBeUndefined();
    expect(actions.calls).toEqual([["approve", "t1", "r1", "allow"]]);
  });

  it("says so when the computer answered first", async () => {
    ask();
    store.dispatch({
      type: "chat/approvalResolved",
      tabId: "t1",
      requestId: "r1",
      optionId: "allow",
    });
    expect(await commands.execute(approve("allow"))).toContain("already answered");
    expect(actions.calls).toEqual([]);
  });

  it.each(["exit-plan-bypass", "never-offered"])(
    "does not choose %s for a phone that asks anyway",
    async (optionId) => {
      ask([ALLOW, BYPASS]);
      expect(await commands.execute(approve(optionId))).toContain("on your computer");
      expect(actions.calls).toEqual([]);
    },
  );

  it("answers a question, and only once", async () => {
    const reply: PhoneCommand = {
      type: "reply",
      id: "c1",
      tabId: "t1",
      requestId: "q1",
      answers: { colour: "blue" },
    };
    expect(await commands.execute(reply)).toContain("already answered");
    store.dispatch({
      type: "chat/messageAppended",
      tabId: "t1",
      message: questionMessage("Which colour?", "q1", []),
    });
    expect(await commands.execute(reply)).toBeUndefined();
    expect(actions.calls).toEqual([["reply", "t1", "q1", { colour: "blue" }]]);
  });

  it("answers a link that is still waiting", async () => {
    const open: PhoneCommand = {
      type: "link",
      id: "c1",
      tabId: "t1",
      requestId: "l1",
      action: "accept",
    };
    expect(await commands.execute(open)).toContain("already answered");
    store.dispatch({
      type: "chat/messageAppended",
      tabId: "t1",
      message: linkMessage("Sign in", {
        requestId: "l1",
        elicitationId: "e1",
        url: "https://example.com",
      }),
    });
    expect(await commands.execute(open)).toBeUndefined();
    expect(actions.calls).toEqual([["link", "t1", "l1", "accept"]]);
  });

  it("does not pass on what the agent said when it fails", async () => {
    actions.failing = true;
    const refusal = await commands.execute({ type: "stop", id: "c1", tabId: "t1" });
    expect(refusal).toContain("did not get it");
    expect(refusal).not.toContain("session");
  });

  describe("a slash command that comes with its own permission level", () => {
    const withConfig = (permission: PermissionPolicy) =>
      store.dispatch({
        type: "settings/changed",
        patch: {
          commandConfigs: { "claude:/ship": { permission } },
          commandSequences: [
            {
              id: "s1",
              name: "release",
              description: "",
              steps: ["write tests", "/ship"],
            },
          ],
        },
      });

    it("is refused, by name or as a step of a sequence", async () => {
      withConfig("bypass");
      expect(await commands.execute(send("/ship now"))).toContain("without asking");
      expect(await commands.execute(send("/release"))).toContain("without asking");
      expect(actions.calls).toEqual([]);
    });

    it("is sent when the tab is on that level already", async () => {
      withConfig("bypass");
      store.dispatch({
        type: "tab/permissionChanged",
        tabId: "t1",
        permission: "bypass",
      });
      expect(await commands.execute(send("/ship"))).toBeUndefined();
    });

    it("does not stop a prompt that only mentions it", async () => {
      withConfig("bypass");
      expect(await commands.execute(send("what does /ship do?"))).toBeUndefined();
    });
  });
});
