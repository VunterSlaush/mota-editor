import { useEffect } from "react";

/**
 * Keeps `--visible-height` at the part of the screen the keyboard leaves.
 *
 * iOS does not shrink the page when the keyboard opens: it lays the
 * keyboard over it and scrolls the page to show the focused field, header
 * and all. So the app is sized to what is visible, and the scroll undone.
 */
export function useVisibleHeight(): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const fit = () => {
      const root = document.documentElement;
      root.style.setProperty("--visible-height", `${viewport.height}px`);
      root.classList.toggle("keyboard-open", window.innerHeight - viewport.height > 120);
      window.scrollTo(0, 0);
    };
    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return () => {
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", fit);
    };
  }, []);
}
