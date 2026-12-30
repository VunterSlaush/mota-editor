import { CaretDown, CaretUp, MagnifyingGlass, X } from "@phosphor-icons/react";
import { useEffect, useRef } from "react";
import { terminalSearchIntent } from "../../core/entities/terminalSearch";
import {
  placeAmongMatches,
  type SearchDirection,
  type SearchResults,
} from "../../core/entities/textSearch";
import { IS_MAC } from "../platform";

interface Props {
  /** What is being searched, for the empty box: "Find in terminal". */
  label: string;
  query: string;
  results: SearchResults;
  /** Changes when the bar is asked for again while it is already open. */
  asked?: number;
  onQueryChange: (query: string) => void;
  onStep: (direction: SearchDirection) => void;
  onClose: () => void;
}

/**
 * UI — the find bar, for the chat and for a terminal. Type to search, Enter
 * and Shift+Enter to step through the matches, Escape to leave.
 *
 * Laid over what it searches rather than stacked above it: a bar that took
 * its own row would shrink a pty by one, and every full-screen program
 * running in it would redraw the moment someone pressed Ctrl+F.
 */
export function FindBar({
  label,
  query,
  results,
  asked,
  onQueryChange,
  onStep,
  onClose,
}: Props) {
  const field = useRef<HTMLInputElement>(null);

  // Opened by a keystroke somewhere else, so the caret has to be moved here
  // or the next letter typed would still go there. Asking again brings it
  // back.
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, [asked]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Pressed again with the bar already up, Ctrl+F selects what is in
    // it — the same second press every editor answers this way.
    if (terminalSearchIntent(e, { isMac: IS_MAC })) {
      e.preventDefault();
      field.current?.select();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== "Enter") return;
    e.preventDefault();
    onStep(e.shiftKey ? "previous" : "next");
  };

  const found = results.total > 0;
  return (
    <search className="find-bar">
      <MagnifyingGlass className="find-bar__icon" size={13} />
      <input
        ref={field}
        className="find-bar__input"
        value={query}
        placeholder={label}
        aria-label={label}
        spellCheck={false}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <span
        className={`find-bar__count ${query && !found ? "find-bar__count--none" : ""}`}
        aria-live="polite"
      >
        {query && placeAmongMatches(results)}
      </span>
      <button
        type="button"
        className="icon-button"
        aria-label="Previous match"
        title="Previous match (Shift+Enter)"
        disabled={!found}
        onClick={() => onStep("previous")}
      >
        <CaretUp size={13} />
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label="Next match"
        title="Next match (Enter)"
        disabled={!found}
        onClick={() => onStep("next")}
      >
        <CaretDown size={13} />
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label="Close find bar"
        title="Close (Escape)"
        onClick={onClose}
      >
        <X size={13} />
      </button>
    </search>
  );
}
