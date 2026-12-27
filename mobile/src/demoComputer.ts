import type { ComputerMessage, LinkState } from "./conversation";
import type { RemoteComputer } from "./remoteComputer";

const COMPUTER = "Demo computer";

/** Stands in for a computer in a plain browser, where there is no Rust. */
export class DemoComputer implements RemoteComputer {
  private onLink: (link: LinkState) => void = () => {};
  private onMessage: (message: ComputerMessage) => void = () => {};
  private count = 0;

  async listen(
    onLink: (link: LinkState) => void,
    onMessage: (message: ComputerMessage) => void,
  ): Promise<void> {
    this.onLink = onLink;
    this.onMessage = onMessage;
  }

  async resume(): Promise<string | null> {
    return null;
  }

  async scanCode(): Promise<string | null> {
    return "demo";
  }

  async cancelScan(): Promise<void> {}

  async pair(): Promise<void> {
    this.onLink({ state: "online", computer: COMPUTER, route: "direct", roundTripMs: 4 });
    setInterval(() => {
      this.count += 1;
      this.onMessage({ type: "tick", count: this.count });
    }, 1000);
  }

  async say(id: string, text: string): Promise<void> {
    const reply =
      text.toLowerCase() === "long" ? "A long answer. ".repeat(80) : `Heard: ${text}`;
    setTimeout(() => this.onMessage({ type: "said", id, reply }), 300);
  }

  async wake(): Promise<void> {}

  async forget(): Promise<void> {}
}
