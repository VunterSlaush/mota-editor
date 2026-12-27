/** Closer to the end than this counts as being there. */
const NEAR_THE_END = 80;

/** Where a list stands. `below` is what is left under the visible part, and
 *  negative while the list is pulled past its end. */
export interface ScrollPosition {
  readonly top: number;
  readonly below: number;
}

/**
 * Decides when a chat may be moved to its end by itself.
 *
 * It may not while a finger is on it, nor while it still glides or springs
 * back: two hands on one list is felt as a vibration.
 */
export class EndFollower {
  private isFollowing = true;
  private isHeld = false;
  private lastTop = 0;

  get mayMove(): boolean {
    return this.isFollowing && !this.isHeld;
  }

  /** From now on, wherever the reader was. */
  follow(): void {
    this.isFollowing = true;
  }

  touched(): void {
    this.isHeld = true;
  }

  rested(): void {
    this.isHeld = false;
  }

  /** Only going up is leaving: text that arrives also puts the end further
   *  away, without the reader having moved. */
  scrolled({ top, below }: ScrollPosition): void {
    if (below < NEAR_THE_END) this.isFollowing = true;
    else if (top < this.lastTop) this.isFollowing = false;
    this.lastTop = top;
  }
}
