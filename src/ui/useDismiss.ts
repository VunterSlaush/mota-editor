import { type RefObject, useEffect } from "react";

/** UI — a click outside of `root`, or Escape, closes what is open in it.
 *  `close` null while nothing is. */
export function useDismiss(root: RefObject<HTMLElement>, close: (() => void) | null) {
  useEffect(() => {
    if (!close) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [root, close]);
}
