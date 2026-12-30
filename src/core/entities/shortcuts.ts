/**
 * Entities layer — the app's keyboard shortcuts, in one list: what each
 * key does, how it is written on each system, and when it belongs to
 * somebody else.
 *
 * The app's key is Cmd on macOS and Ctrl elsewhere. On a Mac that leaves
 * Ctrl to the text fields and the shell, which both have uses for it;
 * elsewhere the two have to share (see `belongsToTheShell`).
 */

export type ShortcutAction =
  | "openFolder"
  | "closeTab"
  | "nextTab"
  | "previousTab"
  | "newChat"
  | "find"
  | "focusPrompt"
  | "showFiles"
  | "showChanges"
  | "showHistory"
  | "toggleTerminal"
  | "openSettings";

/** The parts of a keyboard event this decision reads. */
export interface ShortcutKey {
  readonly key: string;
  readonly code?: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

export interface ShortcutContext {
  readonly isMac: boolean;
  /** The keyboard is in one of the project's terminals. */
  readonly inTerminal: boolean;
}

type Group = "Tabs" | "Chat" | "Panels" | "Files" | "Window";

interface Shortcut {
  readonly action: ShortcutAction;
  readonly group: Group;
  readonly label: string;
  readonly key: string;
  readonly shift?: true;
  /** `app`, the default, is Cmd on a Mac and Ctrl elsewhere. `ctrl` is
   *  Ctrl everywhere, and `either` takes both and is written as Ctrl. */
  readonly holding?: "ctrl" | "either";
}

const SHORTCUTS: readonly Shortcut[] = [
  { action: "openFolder", group: "Tabs", label: "Open a folder in a new tab", key: "t" },
  { action: "closeTab", group: "Tabs", label: "Close this tab", key: "w" },
  {
    action: "nextTab",
    group: "Tabs",
    label: "Next tab",
    key: "tab",
    holding: "ctrl",
  },
  {
    action: "previousTab",
    group: "Tabs",
    label: "Previous tab",
    key: "tab",
    shift: true,
    holding: "ctrl",
  },
  { action: "newChat", group: "Chat", label: "New chat", key: "n" },
  { action: "find", group: "Chat", label: "Find in this chat, or terminal", key: "f" },
  { action: "focusPrompt", group: "Chat", label: "Go to the message box", key: "l" },
  { action: "showFiles", group: "Panels", label: "Files", key: "e", shift: true },
  {
    action: "showChanges",
    group: "Panels",
    label: "Source control",
    key: "g",
    shift: true,
  },
  {
    action: "showHistory",
    group: "Panels",
    label: "Session history",
    key: "h",
    shift: true,
  },
  {
    action: "toggleTerminal",
    group: "Panels",
    label: "Terminal",
    key: "`",
    holding: "either",
  },
  { action: "openSettings", group: "Window", label: "Settings", key: "," },
];

export interface ShortcutRow {
  readonly label: string;
  readonly keys: string;
}

/** The keys other parts of the app answer to, here to be listed. */
const ANSWERED_ELSEWHERE: readonly (ShortcutRow & {
  readonly group: Group;
  readonly onMac?: string;
})[] = [
  {
    group: "Tabs",
    label: "Go to a tab by its place",
    keys: "Ctrl+1 … Ctrl+8",
    onMac: "⌘1 … ⌘8",
  },
  { group: "Chat", label: "Send, or queue while the agent works", keys: "Enter" },
  { group: "Chat", label: "New line", keys: "Shift+Enter", onMac: "⇧Enter" },
  { group: "Chat", label: "Stop the agent, from the message box", keys: "Esc" },
  { group: "Files", label: "Save the open file", keys: "Ctrl+S", onMac: "⌘S" },
  { group: "Window", label: "Bigger", keys: "Ctrl+=", onMac: "⌘=" },
  { group: "Window", label: "Smaller", keys: "Ctrl+-", onMac: "⌘-" },
  { group: "Window", label: "Normal size", keys: "Ctrl+0", onMac: "⌘0" },
];

const GROUPS: readonly Group[] = ["Tabs", "Chat", "Panels", "Files", "Window"];

/** What a keystroke asks the app for, or null when the key is not ours. */
export function shortcutAction(
  e: ShortcutKey,
  context: ShortcutContext,
): ShortcutAction | null {
  // AltGr arrives as Ctrl+Alt, and types ordinary characters.
  if (e.altKey) return null;
  const key = pressedKey(e);
  const shortcut = SHORTCUTS.find(
    (each) =>
      each.key === key &&
      Boolean(each.shift) === e.shiftKey &&
      isHeld(each.holding ?? (context.isMac ? "cmd" : "ctrl"), e),
  );
  if (!shortcut || (context.inTerminal && belongsToTheShell(shortcut, context)))
    return null;
  return shortcut.action;
}

/** A shortcut as this system writes it: ⇧⌘E, or Ctrl+Shift+E. */
export function shortcutLabel(action: ShortcutAction, isMac: boolean): string {
  const shortcut = SHORTCUTS.find((each) => each.action === action);
  return shortcut ? written(shortcut, isMac) : "";
}

/** All of them, in the order the settings list them. */
export function shortcutGroups(
  isMac: boolean,
): readonly { readonly title: string; readonly rows: readonly ShortcutRow[] }[] {
  return GROUPS.map((group) => ({
    title: group,
    rows: [
      ...SHORTCUTS.filter((each) => each.group === group).map((each) => ({
        label: each.label,
        keys: written(each, isMac),
      })),
      ...ANSWERED_ELSEWHERE.filter((each) => each.group === group).map((each) => ({
        label: each.label,
        keys: (isMac && each.onMac) || each.keys,
      })),
    ],
  }));
}

/**
 * The key by its letter, so that the keyboards which move letters about
 * work as printed. Where the letters are not Latin there is no such letter,
 * and the key's place says which one is meant.
 */
function pressedKey(e: ShortcutKey): string {
  const placed = e.code?.match(/^Key([A-Z])$/)?.[1];
  const isLatin = /^[ -~]/.test(e.key);
  return (placed && !isLatin ? placed : e.key).toLowerCase();
}

function isHeld(holding: "cmd" | "ctrl" | "either", e: ShortcutKey): boolean {
  if (e.ctrlKey === e.metaKey) return false;
  if (holding === "either") return true;
  return holding === "cmd" ? e.metaKey : e.ctrlKey;
}

/**
 * Ctrl and a letter is how a shell is edited: Ctrl+W deletes a word there,
 * and must not close the tab instead. A terminal also finds in itself.
 */
function belongsToTheShell(shortcut: Shortcut, { isMac }: ShortcutContext): boolean {
  if (shortcut.action === "find") return true;
  return !isMac && !shortcut.shift && /^[a-z]$/.test(shortcut.key);
}

function written({ key, shift, holding }: Shortcut, isMac: boolean): string {
  const name = key === "tab" ? "Tab" : key.toUpperCase();
  if (!isMac) return `Ctrl+${shift ? "Shift+" : ""}${name}`;
  return `${holding ? "⌃" : ""}${shift ? "⇧" : ""}${holding ? "" : "⌘"}${name}`;
}
