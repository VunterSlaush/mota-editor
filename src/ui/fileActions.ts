/**
 * UI — everything a click can do to one of the project's files, as one value
 * rather than five props threaded side by side.
 *
 * Each resolves with an error message when it could not be done, and null
 * when it was, so a failed click can say why instead of doing nothing.
 */
export interface FileActions {
  /** Open it where files of its kind open (ADR-0034). */
  open: (path: string) => Promise<string | null>;
  /** Open it as text to change, whatever its kind. */
  edit: (path: string) => Promise<string | null>;
  /** Open in whatever app the OS associates with the file. */
  openOutside: (path: string) => Promise<string | null>;
  /** Open via the OS's "open with" chooser. Windows only — see `CAN_OPEN_WITH`. */
  openWith: (path: string) => Promise<string | null>;
  /** Show the file in the OS file manager. */
  reveal: (path: string) => Promise<string | null>;
}

/**
 * Whether this desktop has an "open with" chooser to hand a file to.
 *
 * Windows does; macOS and the Linux desktops keep theirs inside the file
 * manager, out of reach of a command line. Read here so the menu can
 * leave the item out rather than offer one that always fails — the same
 * `userAgent` check the drag and terminal code already make.
 */
export const CAN_OPEN_WITH = navigator.userAgent.includes("Windows");

/** What the OS calls the thing "show in…" opens, so the menu item is
 *  named after the app the user is about to be looking at. */
export function fileManagerName(): string {
  if (navigator.userAgent.includes("Windows")) return "File Explorer";
  if (navigator.userAgent.includes("Mac")) return "Finder";
  return "the file manager";
}
