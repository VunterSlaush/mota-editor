import { type UIEvent, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { EndFollower } from "./endFollower";

/** Without a scroll event for this long, the list has come to rest. */
const REST_MS = 150;

interface Options {
  /** Whatever makes the list longer. */
  readonly changes: readonly unknown[];
  /** The reader is being shown a place in it. */
  readonly isSearched: boolean;
}

/** Keeps a list at its end, unless the reader has scrolled away or has a
 *  finger on it. */
export function useStickyEnd({ changes, isSearched }: Options) {
  const list = useRef<HTMLDivElement>(null);
  const follower = useRef(new EndFollower());
  const rest = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const moveToEnd = useCallback(() => {
    if (!list.current || isSearched || !follower.current.mayMove) return;
    list.current.scrollTop = list.current.scrollHeight;
  }, [isSearched]);
  useLayoutEffect(moveToEnd, changes);
  // The keyboard and a growing text box make the list lower.
  useEffect(() => {
    const height = new ResizeObserver(moveToEnd);
    if (list.current) height.observe(list.current);
    return () => {
      height.disconnect();
      clearTimeout(rest.current);
    };
  }, [moveToEnd]);

  const awaitRest = () => {
    clearTimeout(rest.current);
    rest.current = setTimeout(() => {
      rest.current = undefined;
      follower.current.rested();
      moveToEnd();
    }, REST_MS);
  };
  return {
    stickToEnd: () => follower.current.follow(),
    listProps: {
      ref: list,
      onTouchStart: () => {
        clearTimeout(rest.current);
        rest.current = undefined;
        follower.current.touched();
      },
      onTouchEnd: awaitRest,
      onTouchCancel: awaitRest,
      onScroll: ({ currentTarget }: UIEvent<HTMLDivElement>) => {
        const { scrollTop: top, scrollHeight, clientHeight } = currentTarget;
        follower.current.scrolled({ top, below: scrollHeight - top - clientHeight });
        // Let go, and still gliding or springing back.
        if (rest.current !== undefined) awaitRest();
      },
    },
  };
}
