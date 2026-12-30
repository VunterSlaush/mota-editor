/**
 * Entities layer — the text box once a queued prompt is taken back into it.
 * What was being written already stays, below the prompt that was to go
 * first.
 */
export function withTakenBack(draft: string, prompt: string): string {
  return draft.trim() ? `${prompt}\n\n${draft}` : prompt;
}
