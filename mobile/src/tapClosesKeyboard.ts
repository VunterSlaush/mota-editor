/** Not a button: whoever uses the app with a real keyboard needs its focus. */
const isTyping = (element: Element | null) =>
  element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement;

/**
 * For a list with a text box beside it. iOS closes the keyboard only from the
 * bar it puts above it, which `tauri.conf.json` turns off for the room it takes.
 */
export const tapClosesKeyboard = {
  onClick: ({ target }: { readonly target: EventTarget }) => {
    const box = document.activeElement as HTMLElement | null;
    if (box !== target && isTyping(box)) box?.blur();
  },
};
