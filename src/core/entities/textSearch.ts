/**
 * Entities layer — finding typed words in what a chat shows.
 *
 * Pure text in, places out: what is on the screen, and how to mark it, is
 * the view's to know.
 */
import type { Row } from "./toolRun";

export type SearchDirection = "next" | "previous";

/** Where a search got to: which match is shown, out of how many. */
export interface SearchResults {
  /** Counting from one, for display; 0 when there is none. */
  readonly current: number;
  readonly total: number;
}

/** Where looking stops: with more than this it is not a search, it is a
 *  letter. A terminal's own search stops at the same number. */
export const MOST_MATCHES = 1000;

/** What there is to say before anything was looked for. */
export const NO_RESULTS: SearchResults = { current: 0, total: 0 };

/**
 * Where the words start in the text, first to last. Case does not matter,
 * and any white space is a space: a line break inside a paragraph is drawn
 * as one, so it has to be found as one.
 */
export function matchOffsets(text: string, query: string): number[] {
  if (query.trim() === "") return [];
  const wanted = folded(query);
  const searched = folded(text);
  const offsets: number[] = [];
  for (let at = searched.indexOf(wanted); at !== -1; ) {
    offsets.push(at);
    at = searched.indexOf(wanted, at + wanted.length);
  }
  return offsets;
}

/** The match to go to, counting from zero, round and round. -1 for none. */
export function stepMatch(
  { at, total }: { readonly at: number; readonly total: number },
  direction: SearchDirection,
): number {
  if (total === 0) return -1;
  return (at + (direction === "next" ? 1 : -1) + total) % total;
}

/** The two, as the find bar writes them. */
export function placeAmongMatches({ current, total }: SearchResults): string {
  if (total === 0) return "no matches";
  return `${current}/${total}${total >= MOST_MATCHES ? "+" : ""}`;
}

/** Whether a folded-up run of tools and thoughts has the words in it. */
export function runMentions(rows: readonly Row[], query: string): boolean {
  return rows.some(({ message, detail }) =>
    [message.toolName ?? "", detail, message.text].some(
      (text) => matchOffsets(text, query).length > 0,
    ),
  );
}

/** Lower case, white space as spaces, and exactly as long as it was: the
 *  offsets are used on the text as it stands. */
function folded(text: string): string {
  const lower = text.toLowerCase();
  // "İ" is one letter that turns into two.
  const sameLength =
    lower.length === text.length ? lower : text.replace(/[\s\S]/g, lowerIfAsLong);
  return sameLength.replace(/\s/g, " ");
}

function lowerIfAsLong(unit: string): string {
  const lower = unit.toLowerCase();
  return lower.length === unit.length ? lower : unit;
}
