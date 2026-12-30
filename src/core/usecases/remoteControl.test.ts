import { beforeEach, describe, expect, it } from "vitest";
import { newProject } from "../entities/project";
import type { ComputerMessage, PhoneCommand, PhoneQuestion } from "../entities/remote";
import type { RemoteEvents, RemotePort } from "../ports/remotePort";
import { type AppSettings, defaultSettings, projectDefaults } from "../state/appState";
import { Store } from "../state/store";
import { RemoteControl } from "./remoteControl";

/** A network with one phone on it, which the test moves by hand. */
class FakeRemote implements RemotePort {
  events: RemoteEvents | null = null;
  paired = [{ id: "p1", name: "My phone" }];
  readonly calls: string[] = [];
  readonly sent: ComputerMessage[] = [];
  problem: string | null = null;
  /** What happens while the computer still gets ready. */
  beforeStarted: () => void = () => undefined;

  async start(events: RemoteEvents) {
    this.calls.push("start");
    this.events = events;
    if (this.problem) throw this.problem;
    this.beforeStarted();
    return this.paired;
  }
  async stop() {
    this.calls.push("stop");
  }
  async showCode() {
    return { picture: "data:,", text: "", lifetimeMs: 1 };
  }
  async hideCode() {
    this.calls.push("hide");
  }
  async accept(phoneId: string) {
    this.calls.push(`accept ${phoneId}`);
  }
  async decline(phoneId: string) {
    this.calls.push(`decline ${phoneId}`);
  }
  async forget(phoneId: string) {
    this.calls.push(`forget ${phoneId}`);
    if (this.problem) throw this.problem;
  }
  async send(_phoneId: string, message: ComputerMessage) {
    this.sent.push(message);
  }

  async saveFile() {
    return "/tmp/file";
  }
  async readFile() {
    return "";
  }
  async createFolder() {}
  async listFolder() {
    return { path: "/", folders: [], files: [] };
  }

  answers() {
    return this.sent.filter((message) => message.type === "answer");
  }
}

class CountingCommands {
  readonly ran: PhoneCommand[] = [];
  /** Held open until the test lets go. */
  finish: () => void = () => undefined;
  slow = false;

  async execute(command: PhoneCommand) {
    this.ran.push(command);
    if (this.slow) await new Promise<void>((resolve) => (this.finish = resolve));
    return undefined;
  }
}

const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const PHONE = { id: "p1", name: "My phone" };
const SEND = { type: "send", id: "c1", tabId: "t1", text: "hello" };

describe("RemoteControl", () => {
  let store: Store;
  let port: FakeRemote;
  let commands: CountingCommands;
  let remote: RemoteControl;

  beforeEach(() => {
    store = new Store();
    const project = newProject("t1", "/work/shop", projectDefaults(defaultSettings));
    store.dispatch({ type: "tab/opened", project });
    port = new FakeRemote();
    commands = new CountingCommands();
    const questions = {
      answer: async ({ id }: PhoneQuestion): Promise<ComputerMessage> => ({
        type: "found",
        id,
        paths: ["a.md"],
      }),
    };
    remote = new RemoteControl(store, port, commands, questions, {
      execute: async (patch: Partial<AppSettings>) =>
        store.dispatch({ type: "settings/changed", patch }),
    });
  });

  const state = () => store.getState().remote;

  describe("turning it on and off", () => {
    it("is off, and stays off at startup, until the user turns it on", async () => {
      await remote.resume();
      expect(port.calls).toEqual([]);
      expect(state().status).toBe("off");
      await remote.turnOn();
      expect(state()).toMatchObject({
        status: "on",
        phones: [{ ...PHONE, connected: false }],
      });
    });

    it("does not lose what a phone said before everything was ready", async () => {
      port.beforeStarted = () => {
        port.events?.connected(PHONE);
        port.events?.received("p1", { type: "watch", tabId: "t1", looking: true });
      };
      await remote.turnOn();
      expect(state().phones).toEqual([{ ...PHONE, connected: true, looksAt: "t1" }]);
    });

    it("carries on at startup when it was on", async () => {
      store.dispatch({ type: "settings/changed", patch: { remoteControl: true } });
      await remote.resume();
      expect(state().status).toBe("on");
    });

    it("says what went wrong, and can be tried again", async () => {
      port.problem = "No network.";
      await remote.turnOn();
      expect(state()).toMatchObject({ status: "off", problem: "No network." });
      port.problem = null;
      await remote.turnOn();
      expect(state().status).toBe("on");
      expect(state().problem).toBeUndefined();
    });

    it("hangs up on everyone when it is turned off", async () => {
      await remote.turnOn();
      port.events?.connected(PHONE);
      await settled();
      const before = port.sent.length;
      await remote.turnOff();
      store.dispatch({ type: "tab/labelChanged", tabId: "t1", label: "Shop" });
      await settled();
      expect(port.sent.length).toBe(before);
      expect(port.calls).toEqual(["start", "stop"]);
      expect(state()).toMatchObject({ status: "off", phones: [], asking: [] });
      expect(store.getState().settings.remoteControl).toBe(false);
    });
  });

  describe("who may connect", () => {
    beforeEach(() => remote.turnOn());

    it("asks the user about a new phone, and passes the answer on", async () => {
      port.events?.asked({ id: "p2", name: "Other" });
      expect(state().asking).toEqual([{ id: "p2", name: "Other" }]);
      await remote.accept("p2");
      expect(state().asking).toEqual([]);
      port.events?.asked({ id: "p3", name: "Stranger" });
      await remote.decline("p3");
      expect(port.calls.slice(1)).toEqual(["accept p2", "decline p3"]);
    });

    it("stops asking about a phone that gave up", () => {
      port.events?.asked({ id: "p2", name: "Other" });
      port.events?.withdrawn("p2");
      expect(state().asking).toEqual([]);
    });

    it("lists a phone once, whether it is here or not", () => {
      port.events?.connected({ id: "p2", name: "Other" });
      port.events?.connected({ id: "p2", name: "Other, renamed" });
      port.events?.disconnected("p2");
      expect(state().phones).toEqual([
        { ...PHONE, connected: false },
        { id: "p2", name: "Other, renamed", connected: false },
      ]);
    });

    it("forgets a phone, and stops telling it anything", async () => {
      port.events?.connected(PHONE);
      await remote.forget("p1");
      const before = port.sent.length;
      store.dispatch({ type: "tab/labelChanged", tabId: "t1", label: "Shop" });
      await settled();
      expect(port.sent.length).toBe(before);
      expect(port.calls).toContain("forget p1");
      expect(state().phones).toEqual([]);
    });
  });

  it("says so when a phone could not be forgotten", async () => {
    await remote.turnOn();
    port.problem = "The disk is full.";
    await remote.forget("p1");
    expect(state().problem).toBe("The disk is full.");
  });

  it("takes a code down only while there can be one", async () => {
    await remote.hideCode();
    expect(port.calls).toEqual([]);
    await remote.turnOn();
    await remote.hideCode();
    expect(port.calls).toEqual(["start", "hide"]);
  });

  describe("a connected phone", () => {
    beforeEach(async () => {
      await remote.turnOn();
      port.events?.connected(PHONE);
      await settled();
    });

    it("is told about the tabs, and about the chat it opens", async () => {
      expect(port.sent).toMatchObject([{ type: "tabs", tabs: [{ id: "t1" }] }]);
      port.events?.received("p1", { type: "watch", tabId: "t1" });
      await settled();
      expect(port.sent.at(-1)).toMatchObject({ type: "chat", tabId: "t1" });
    });

    it("is known by what it has on screen, while it is in use", async () => {
      const looksAt = () => state().phones[0].looksAt;
      const watch = (tabId: string | null, looking?: boolean) =>
        port.events?.received("p1", { type: "watch", tabId, looking });
      expect(looksAt()).toBeUndefined();
      watch("t1", true);
      expect(looksAt()).toBe("t1");
      watch(null, true);
      expect(looksAt()).toBeNull();
      await settled();
      const heard = port.sent.length;
      watch(null, false); // put away: there is nobody to answer
      await settled();
      expect(looksAt()).toBeUndefined();
      expect(port.sent).toHaveLength(heard);
      watch("t1", true);
      port.events?.disconnected("p1");
      expect(looksAt()).toBeUndefined();
    });

    it("may be a computer, which says nothing of who is in front of it", () => {
      port.events?.received("p1", { type: "watch", tabId: "t1" });
      expect(state().phones[0].looksAt).toBeUndefined();
    });

    it("has its command carried out and answered", async () => {
      port.events?.received("p1", SEND);
      await settled();
      expect(commands.ran).toEqual([SEND]);
      expect(port.answers()).toEqual([{ type: "answer", id: "c1" }]);
    });

    it("is told which tab a folder was opened in", async () => {
      const open = { type: "openProject", id: "c1", path: "/work/shop" };
      port.events?.received("p1", open);
      await settled();
      expect(port.answers()).toEqual([{ type: "answer", id: "c1", tabId: "t1" }]);
    });

    it("has its question answered, each time it asks", async () => {
      const question = { type: "find", id: "q1", tabId: "t1", text: "a" };
      port.events?.received("p1", question);
      port.events?.received("p1", question);
      await settled();
      const answer = { type: "found", id: "q1", paths: ["a.md"] };
      expect(port.sent.slice(1)).toEqual([answer, answer]);
      expect(commands.ran).toEqual([]);
    });

    it("is not listened to when it says something else", async () => {
      port.events?.received("p1", { type: "openTerminal", id: "c1", tabId: "t1" });
      port.events?.received("p1", "hello");
      await settled();
      expect(commands.ran).toEqual([]);
    });

    it("can ask again on a new connection without its prompt running twice", async () => {
      commands.slow = true;
      port.events?.received("p1", SEND);
      port.events?.connected(PHONE);
      port.events?.received("p1", SEND);
      commands.finish();
      await settled();
      expect(commands.ran.length).toBe(1);
      expect(port.answers().length).toBeGreaterThan(0);
    });

    it("does not share its command ids with another phone", async () => {
      port.events?.connected({ id: "p2", name: "Other" });
      port.events?.received("p1", SEND);
      port.events?.received("p2", SEND);
      await settled();
      expect(commands.ran.length).toBe(2);
    });
  });
});
