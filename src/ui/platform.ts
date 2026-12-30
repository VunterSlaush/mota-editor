import { type ShortcutAction, shortcutLabel } from "../core/entities/shortcuts";

/** UI — whether this is a Mac, where the app's shortcuts are on Cmd. */
export const IS_MAC = navigator.userAgent.includes("Mac");

/** A shortcut as this computer writes it, for the tooltip of its button. */
export function keysFor(action: ShortcutAction): string {
  return shortcutLabel(action, IS_MAC);
}
