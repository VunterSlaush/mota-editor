import { beforeEach, describe, expect, it } from "vitest";
import type { ComputerMessage, PhoneMessage } from "../../src/core/entities/remote";
import type { Computers, KnownComputer } from "./computers";
import { Fleet } from "./fleet";
import type { LinkState } from "./phoneState";

/** Two computers, of which only "desk" is known at first. */
class FakeComputers implements Computers {
  readonly scanner = null;
  readonly isAPhone = false;
  readonly followed: string[] = [];
  readonly forgotten: string[] = [];
  readonly said: [string, PhoneMessage][] = [];
  onLink: (id: string, link: LinkState) => void = () => {};
  onMessage: (id: string, message: ComputerMessage) => void = () => {};

  async listen(onLink: this["onLink"], onMessage: this["onMessage"]) {
    this.onLink = onLink;
    this.onMessage = onMessage;
  }
  async known(): Promise<readonly KnownComputer[]> {
    return [{ id: "desk", name: "Desk" }];
  }
  async pair(code: string): Promise<KnownComputer> {
    if (code !== "good") throw new Error("That code has expired.");
    return { id: "laptop", name: "Laptop" };
  }
  async follow(id: string) {
    this.followed.push(id);
  }
  async say(id: string, message: PhoneMessage) {
    this.said.push([id, message]);
  }
  async forget(id: string) {
    this.forgotten.push(id);
  }
  async wake() {}
  async showPage() {
    return null;
  }
}

const online = (computer: string): LinkState => ({ state: "online", computer });

describe("Fleet", () => {
  let computers: FakeComputers;
  let fleet: Fleet;
  const names = () => fleet.all().map(({ now }) => now.link.computer);

  beforeEach(async () => {
    computers = new FakeComputers();
    fleet = new Fleet(computers);
    await fleet.start();
  });

  it("follows every computer it knows from the start", () => {
    expect(names()).toEqual(["Desk"]);
    expect(computers.followed).toEqual(["desk"]);
  });

  it("follows a new one beside the others, and keeps their news apart", async () => {
    await fleet.pair("good");
    expect(computers.followed).toEqual(["desk", "laptop"]);
    computers.onLink("laptop", online("Laptop"));
    computers.onMessage("laptop", { type: "tabs", tabs: [] });
    expect(fleet.all().map(({ now }) => [now.link.state, now.tabs])).toEqual([
      ["connecting", null],
      ["online", []],
    ]);
  });

  it("does not list a computer twice that is paired again", async () => {
    await fleet.pair("good");
    await fleet.pair("good");
    expect(names()).toEqual(["Desk", "Laptop"]);
    expect(computers.followed).toEqual(["desk", "laptop", "laptop"]);
  });

  it("passes on why pairing failed", async () => {
    await expect(fleet.pair("old")).rejects.toThrow("That code has expired.");
    expect(names()).toEqual(["Desk"]);
  });

  it("says so when it cannot even begin", async () => {
    computers.follow = async () => {
      throw "The network could not be opened.";
    };
    await fleet.pair("good");
    await Promise.resolve();
    expect(fleet.all()[1].now.link).toMatchObject({
      state: "offline",
      why: "The network could not be opened.",
    });
  });

  it("forgets one for good, whatever is still heard of it", async () => {
    await fleet.pair("good");
    await fleet.forget("desk");
    computers.onLink("desk", online("Desk"));
    expect(names()).toEqual(["Laptop"]);
    expect(computers.forgotten).toEqual(["desk"]);
  });

  it("hands out a new list for each change, and the same one until then", () => {
    let changes = 0;
    const stop = fleet.subscribe(() => {
      changes += 1;
    });
    const before = fleet.all();
    expect(fleet.all()).toBe(before);
    computers.onLink("desk", online("Desk"));
    expect(fleet.all()).not.toBe(before);
    expect(changes).toBe(1);
    stop();
    computers.onLink("desk", online("Desk"));
    expect(changes).toBe(1);
  });

  it("asks every connected one for a sign of life when the device wakes", async () => {
    await fleet.pair("good");
    computers.onLink("desk", online("Desk"));
    computers.said.length = 0;
    await fleet.wake();
    expect(computers.said).toEqual([["desk", { type: "watch", tabId: null }]]);
  });
});
