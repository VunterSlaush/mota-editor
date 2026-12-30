import type { ChatMessage } from "../entities/message";
import { infoMessage } from "../entities/message";
import type { PersistedTranscript } from "../ports/transcriptStore";

/** Said of a chat that was last saved in the middle of a turn. */
const CUT_SHORT =
  "The last turn was still running when this was saved, so the end of it is missing.";

/**
 * Use case (shared step) — a saved conversation as a tab shows it. The ids
 * are made anew, from the transcript's own: those it was saved with may be
 * in use in another tab.
 */
export function reopenedMessages({
  id,
  messages,
  unfinished,
}: PersistedTranscript): readonly ChatMessage[] {
  const shown = unfinished ? [...messages, infoMessage(CUT_SHORT)] : messages;
  return shown.map((message, index) => ({ ...message, id: `${id}-${index}` }));
}
