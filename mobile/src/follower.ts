import type { ComputerMessage, PhoneCommand } from "../../src/core/entities/remote";
import type { Computers, KnownComputer } from "./computers";
import { Library } from "./library";
import {
  follow,
  type LinkState,
  newPhoneState,
  type PhoneEvent,
  type PhoneState,
  unanswered,
} from "./phoneState";

/** What a screen asks of a computer. Returns the id it was sent under. */
export type Ask = (command: WithoutId<PhoneCommand>) => string;
type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;

/**
 * One computer as this device follows it: what is known of it, and what has
 * to be said to it when.
 *
 * Each connection starts from nothing. The computer is told again which chat
 * is open here, and asked again for whatever it never answered.
 */
export class Follower {
  readonly id: string;
  readonly library: Library;
  now: PhoneState;
  private isInUse = true;

  constructor(
    { id, name }: KnownComputer,
    private readonly computers: Pick<Computers, "say" | "showPage" | "isAPhone">,
    private readonly changed: () => void,
  ) {
    this.id = id;
    this.now = newPhoneState(name);
    this.library = new Library({
      say: (question) => computers.say(id, question),
      showPage: (path, read) => computers.showPage(path, read),
    });
  }

  linkChanged(link: LinkState): void {
    this.happened({ type: "linkChanged", link });
  }

  heard(message: ComputerMessage): void {
    this.library.heard(message);
    this.happened({ type: "heard", message });
  }

  openTab(tabId: string | null): void {
    this.happened({ type: "tabOpened", tabId });
  }

  readonly ask: Ask = (wanted) => {
    const command = { ...wanted, id: crypto.randomUUID() } as PhoneCommand;
    this.happened({ type: "asked", command });
    if (this.isOnline()) void this.computers.say(this.id, command);
    return command.id;
  };

  refusalRead(id: string): void {
    this.happened({ type: "refusalRead", id });
  }

  /** Back on screen. The chat is asked for again because that brings an
   *  answer, which is how a link that died meanwhile is told from one that
   *  is just quiet. */
  woke(): void {
    this.isInUse = true;
    if (this.isOnline()) this.sayWhatIsOpen();
  }

  /** Off the screen, so that the computer alerts the user from now on. */
  putAway(): void {
    this.isInUse = false;
    const isWorthSaying = this.now.accepts.includes("alerts");
    if (this.isOnline() && isWorthSaying) this.sayWhatIsOpen();
  }

  private happened(event: PhoneEvent): void {
    const before = this.now;
    this.now = follow(before, event);
    const isNewLink = this.now.connection !== before.connection;
    if (this.isOnline() && (isNewLink || this.now.openTabId !== before.openTabId)) {
      this.sayWhatIsOpen();
    }
    if (isNewLink) {
      for (const command of unanswered(this.now)) {
        void this.computers.say(this.id, command);
      }
      this.library.askAgain();
    }
    this.changed();
  }

  private sayWhatIsOpen(): void {
    void this.computers.say(this.id, {
      type: "watch",
      tabId: this.now.openTabId,
      ...(this.computers.isAPhone ? { looking: this.isInUse } : {}),
    });
  }

  private isOnline(): boolean {
    return this.now.link.state === "online";
  }
}
