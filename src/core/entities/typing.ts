/**
 * Entities layer — the little a plain text box needs to know to be
 * bearable for code: what one indent is in this file, and how far in the
 * line being typed on starts.
 */

const DEFAULT_INDENT = "  ";

/** What the file indents with, read off the first line that does. */
export function indentUnit(text: string): string {
  // One space is the star of a comment, not an indent.
  return text.match(/^(?:\t| {2,}(?=\S))/m)?.[0] ?? DEFAULT_INDENT;
}

/** The white space the caret's line starts with, up to the caret. */
export function indentAt(text: string, caret: number): string {
  const lineStart = text.lastIndexOf("\n", caret - 1) + 1;
  return text.slice(lineStart, caret).match(/^[\t ]*/)?.[0] ?? "";
}
