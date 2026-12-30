import type { Computers, KnownComputer } from "./computers";
import { Follower } from "./follower";
import type { PhoneState } from "./phoneState";

/** A computer and what is known of it at this moment. */
export interface Followed {
  readonly follower: Follower;
  readonly now: PhoneState;
}

/** Every computer this device follows, all at the same time. */
export class Fleet {
  private readonly followers = new Map<string, Follower>();
  private readonly listeners = new Set<() => void>();
  private list: readonly Followed[] = [];

  constructor(readonly computers: Computers) {}

  async start(): Promise<void> {
    await this.computers.listen(
      (id, link) => this.followers.get(id)?.linkChanged(link),
      (id, message) => this.followers.get(id)?.heard(message),
    );
    for (const computer of await this.computers.known()) this.follow(computer);
  }

  /** In the order they were paired. The same list until something changes. */
  readonly all = (): readonly Followed[] => this.list;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Rejects with a sentence for the user. */
  async pair(code: string): Promise<void> {
    this.follow(await this.computers.pair(code));
  }

  async forget(id: string): Promise<void> {
    this.followers.delete(id);
    this.changed();
    await this.computers.forget(id);
  }

  async wake(): Promise<void> {
    await this.computers.wake();
    for (const follower of this.followers.values()) follower.woke();
  }

  putAway(): void {
    for (const follower of this.followers.values()) follower.putAway();
  }

  private follow(computer: KnownComputer): void {
    const { id, name } = computer;
    const follower =
      this.followers.get(id) ?? new Follower(computer, this.computers, this.changed);
    this.followers.set(id, follower);
    this.changed();
    this.computers.follow(id).catch((why) => {
      follower.linkChanged({ state: "offline", computer: name, why: String(why) });
    });
  }

  private readonly changed = (): void => {
    this.list = [...this.followers.values()].map((follower) => ({
      follower,
      now: follower.now,
    }));
    for (const listener of this.listeners) listener();
  };
}
