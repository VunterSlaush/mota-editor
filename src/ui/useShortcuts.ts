import { useEffect, useRef } from "react";
import { type ShortcutAction, shortcutAction } from "../core/entities/shortcuts";
import { IS_MAC } from "./platform";

/** What to do for each shortcut a part of the app answers to. */
type Handlers = Partial<Record<ShortcutAction, () => void>>;

/**
 * UI — answers to the app's shortcuts while this part of it is on the
 * screen. A shortcut nobody has a handler for is left alone: with no tab
 * open, Cmd+W is still the window's.
 *
 * Capture phase on the window, and the event stops there, so that neither a
 * focused terminal nor the text box also makes something of it.
 */
export function useShortcuts(handlers: Handlers): void {
  // Fresh handlers on every render, one listener for good.
  const latest = useRef(handlers);
  latest.current = handlers;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const inTerminal =
        e.target instanceof Element && e.target.closest(".terminal-side") !== null;
      const action = shortcutAction(e, { isMac: IS_MAC, inTerminal });
      const answer = action && latest.current[action];
      if (!answer) return;
      e.preventDefault();
      e.stopPropagation();
      // A key held down would close one tab after another; and what is
      // behind a dialog stays as it is until the dialog is done with.
      if (!e.repeat && !document.querySelector(".modal-overlay")) answer();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, []);
}
