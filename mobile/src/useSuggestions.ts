import { useEffect, useState } from "react";
import { mentionToken } from "../../src/core/entities/fileMention";
import type { Suggester, Suggestion } from "./suggester";

/** Long enough not to have the computer search for every letter. */
const TYPING_PAUSE_MS = 150;

/** Those before stay until the next are here, or the list would blink. */
export function useSuggestions(
  suggester: Suggester | null,
  text: string,
): readonly Suggestion[] {
  const [suggestions, setSuggestions] = useState<readonly Suggestion[]>([]);
  useEffect(() => {
    let isWanted = true;
    const suggest = () =>
      suggester?.finish(text).then((found) => isWanted && setSuggestions(found));
    const timer = setTimeout(suggest, mentionToken(text) ? TYPING_PAUSE_MS : 0);
    return () => {
      isWanted = false;
      clearTimeout(timer);
    };
  }, [suggester, text]);
  return suggestions;
}
