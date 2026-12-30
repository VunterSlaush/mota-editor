import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";
import {
  NO_RESULTS,
  type SearchDirection,
  type SearchResults,
  stepMatch,
} from "../core/entities/textSearch";
import { rangesOf } from "./textRanges";

/** While an answer streams in, looking again this often is plenty. */
const LOOK_AGAIN_MS = 250;

/** How far from the edges of the list a match is brought. */
const MARGIN = 60;

export interface Find {
  readonly results: SearchResults;
  readonly step: (direction: SearchDirection) => void;
  /** The match being shown, or undefined with nothing found. */
  readonly current: () => Range | undefined;
}

/**
 * UI — finds the words in what a scrolling list shows, marks them, and
 * brings one after another into view. An empty query finds nothing.
 *
 * The marks are the browser's own highlights, painted over the text: the
 * rows are not drawn again for them, however long the chat is.
 */
export function useFind(list: RefObject<HTMLElement>, query: string): Find {
  const matches = useRef<Range[]>([]);
  const at = useRef(-1);
  const [results, setResults] = useState<SearchResults>(NO_RESULTS);

  const show = useCallback((index: number) => {
    at.current = index;
    const total = matches.current.length;
    paint(matches.current, matches.current[index]);
    setResults((shown) =>
      shown.current === index + 1 && shown.total === total
        ? shown
        : { current: index + 1, total },
    );
  }, []);

  useLayoutEffect(() => {
    const el = list.current;
    if (!el || query.trim() === "") return;

    matches.current = rangesOf(el, query);
    show(firstToShow(el, matches.current));
    reveal(el, matches.current[at.current]);

    /** What is shown moves on under the search; the match being looked at
     *  stays the one it was. */
    const lookAgain = () => {
      timer = undefined;
      const looking = matches.current[at.current];
      matches.current = rangesOf(el, query);
      const same = looking
        ? matches.current.findIndex((range) => startTogether(range, looking))
        : -1;
      show(same === -1 ? Math.min(at.current, matches.current.length - 1) : same);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => {
      timer ??= setTimeout(lookAgain, LOOK_AGAIN_MS);
    });
    observer.observe(el, { childList: true, subtree: true, characterData: true });

    return () => {
      observer.disconnect();
      clearTimeout(timer);
      matches.current = [];
      at.current = -1;
      paint([], undefined);
      setResults(NO_RESULTS);
    };
  }, [list, query, show]);

  const step = useCallback(
    (direction: SearchDirection) => {
      const el = list.current;
      if (!el) return;
      show(stepMatch({ at: at.current, total: matches.current.length }, direction));
      reveal(el, matches.current[at.current]);
    },
    [list, show],
  );
  const current = useCallback(() => matches.current[at.current], []);

  return { results, step, current };
}

/** Bring a place in the list into view, unless it already is. */
export function reveal(list: HTMLElement, place: Range | undefined): void {
  if (!place) return;
  revealAcross(place);
  const view = list.getBoundingClientRect();
  const { top, bottom } = place.getBoundingClientRect();
  if (top >= view.top + MARGIN && bottom <= view.bottom - MARGIN) return;
  list.scrollTop += top - view.top - view.height / 3;
}

/** Code and tables scroll sideways on their own. */
function revealAcross(place: Range): void {
  const box = place.startContainer.parentElement?.closest("pre, table");
  if (!box) return;
  const view = box.getBoundingClientRect();
  const { left, right } = place.getBoundingClientRect();
  if (left < view.left || right > view.right)
    box.scrollLeft += left - view.left - view.width / 3;
}

/** The first match from the top of the screen on down, or else the last
 *  one above it: the nearest to where the reader is. */
function firstToShow(list: HTMLElement, matches: readonly Range[]): number {
  const { top } = list.getBoundingClientRect();
  const below = matches.findIndex((m) => m.getBoundingClientRect().top >= top);
  return below === -1 ? matches.length - 1 : below;
}

function startTogether(a: Range, b: Range): boolean {
  return a.startContainer === b.startContainer && a.startOffset === b.startOffset;
}

/** See `::highlight(found)` in styles.css. A web view from before this
 *  existed still goes from match to match, only without the marks. */
function paint(all: readonly Range[], current: Range | undefined): void {
  if (!("highlights" in CSS)) return;
  CSS.highlights.set("found", new Highlight(...all));
  const shown = new Highlight(...(current ? [current] : []));
  shown.priority = 1;
  CSS.highlights.set("found-current", shown);
}
