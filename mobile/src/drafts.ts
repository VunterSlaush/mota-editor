import { withTakenBack } from "../../src/core/entities/draft";

/** A file the computer has, or that is on its way there, by the id it is
 *  known under at both ends. */
export interface DraftFile {
  readonly id: string;
  readonly name: string;
  readonly preview?: string;
}

/** A prompt that is not sent yet. */
export interface Draft {
  readonly text: string;
  readonly files: readonly DraftFile[];
}

export const EMPTY_DRAFT: Draft = { text: "", files: [] };

/** How a text box is told to change what is in it. */
type Edit = (change: (now: Draft) => Draft) => void;

/** Half-written prompts by chat, so that looking at another tab costs none. */
export class Drafts {
  private readonly kept = new Map<string, Draft>();
  private readonly shown = new Map<string, Edit>();

  of(chat: string): Draft {
    return this.kept.get(chat) ?? EMPTY_DRAFT;
  }

  keep(chat: string, draft: Draft): void {
    this.kept.set(chat, draft);
  }

  /** The text box of a chat is on screen, until what this returns is called. */
  show(chat: string, edit: Edit): () => void {
    this.shown.set(chat, edit);
    return () => this.shown.delete(chat);
  }

  /** For a prompt that was in the queue. The computer has let go of it, so it
   *  must end up somewhere even if its chat was closed meanwhile. */
  takeBack(chat: string, taken: Draft): void {
    const change = (now: Draft): Draft => ({
      text: withTakenBack(now.text, taken.text),
      files: [...taken.files, ...now.files],
    });
    const edit = this.shown.get(chat);
    if (edit) edit(change);
    else this.keep(chat, change(this.of(chat)));
  }
}
