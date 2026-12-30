import { CaretDown, CaretUp } from "@phosphor-icons/react";
import { type KeyboardEvent, useLayoutEffect, useRef } from "react";
import { placeAmongMatches } from "../../src/core/entities/textSearch";
import type { Find } from "../../src/ui/useFind";

interface Props {
  readonly query: string;
  readonly find: Find;
  readonly onQueryChange: (query: string) => void;
  readonly onClose: () => void;
}

/** Takes the place of the header while a chat is searched. */
export function SearchBar({ query, find, onQueryChange, onClose }: Props) {
  const box = useRef<HTMLInputElement>(null);
  // Not in a later effect: iOS brings up the keyboard only during a tap.
  useLayoutEffect(() => box.current?.focus(), []);
  const { results, step } = find;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") onClose();
    if (event.key !== "Enter") return;
    event.preventDefault();
    step(event.shiftKey ? "previous" : "next");
  };
  return (
    <header>
      <search className="search">
        <input
          ref={box}
          value={query}
          placeholder="Find in this chat"
          aria-label="Find in this chat"
          enterKeyHint="search"
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <small aria-live="polite">{query.trim() && placeAmongMatches(results)}</small>
        <button
          type="button"
          className="round quiet"
          aria-label="Previous match"
          disabled={results.total === 0}
          onClick={() => step("previous")}
        >
          <CaretUp size={20} weight="bold" />
        </button>
        <button
          type="button"
          className="round quiet"
          aria-label="Next match"
          disabled={results.total === 0}
          onClick={() => step("next")}
        >
          <CaretDown size={20} weight="bold" />
        </button>
        <button type="button" className="quiet search__done" onClick={onClose}>
          Done
        </button>
      </search>
    </header>
  );
}
