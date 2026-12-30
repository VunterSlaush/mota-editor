import { describe, expect, it } from "vitest";
import {
  type ShortcutContext,
  type ShortcutKey,
  shortcutAction,
  shortcutGroups,
  shortcutLabel,
} from "./shortcuts";

const mac: ShortcutContext = { isMac: true, inTerminal: false };
const pc: ShortcutContext = { isMac: false, inTerminal: false };

const press = (key: string, over: Partial<ShortcutKey> = {}): ShortcutKey => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...over,
});
const cmd = (key: string, over: Partial<ShortcutKey> = {}) =>
  press(key, { metaKey: true, ...over });
const ctrl = (key: string, over: Partial<ShortcutKey> = {}) =>
  press(key, { ctrlKey: true, ...over });

describe("shortcutAction", () => {
  it("puts the app's shortcuts on Cmd on a Mac and on Ctrl elsewhere", () => {
    expect(shortcutAction(cmd("t"), mac)).toBe("openFolder");
    expect(shortcutAction(ctrl("t"), pc)).toBe("openFolder");
    expect(shortcutAction(cmd("w"), mac)).toBe("closeTab");
    expect(shortcutAction(ctrl(","), pc)).toBe("openSettings");
  });

  it("leaves Ctrl to a Mac's own text editing, and the Windows key alone", () => {
    expect(shortcutAction(ctrl("n"), mac)).toBeNull();
    expect(shortcutAction(cmd("n"), pc)).toBeNull();
    expect(shortcutAction(press("n", { ctrlKey: true, metaKey: true }), mac)).toBeNull();
  });

  it("walks the tabs with Ctrl+Tab on every system", () => {
    for (const system of [mac, pc]) {
      expect(shortcutAction(ctrl("Tab"), system)).toBe("nextTab");
      expect(shortcutAction(ctrl("Tab", { shiftKey: true }), system)).toBe("previousTab");
    }
  });

  it("wants Shift exactly where a shortcut has it", () => {
    expect(shortcutAction(cmd("E", { shiftKey: true }), mac)).toBe("showFiles");
    expect(shortcutAction(cmd("e"), mac)).toBeNull();
    expect(shortcutAction(cmd("T", { shiftKey: true }), mac)).toBeNull();
  });

  it("is not set off by AltGr, which arrives as Ctrl+Alt", () => {
    expect(shortcutAction(ctrl("n", { altKey: true }), pc)).toBeNull();
  });

  it("says nothing about an ordinary letter", () => {
    expect(shortcutAction(press("t"), mac)).toBeNull();
  });

  it("goes by the key's place where the letters are not Latin", () => {
    expect(shortcutAction(ctrl("е", { code: "KeyT" }), pc)).toBe("openFolder");
  });

  it("goes by the letter where the keys are moved about", () => {
    // On a French keyboard the key where W would be types Z.
    expect(shortcutAction(ctrl("z", { code: "KeyW" }), pc)).toBeNull();
  });

  it("opens the terminal with either key, as it always has", () => {
    expect(shortcutAction(ctrl("`"), mac)).toBe("toggleTerminal");
    expect(shortcutAction(cmd("`"), mac)).toBe("toggleTerminal");
    expect(shortcutAction(ctrl("`"), pc)).toBe("toggleTerminal");
  });
});

describe("shortcutAction, in a terminal", () => {
  const macShell = { ...mac, inTerminal: true };
  const pcShell = { ...pc, inTerminal: true };

  it("leaves the shell its own Ctrl letters", () => {
    // Delete a word, clear the screen, next in history, swap two letters.
    for (const key of ["w", "l", "n", "t"])
      expect(shortcutAction(ctrl(key), pcShell)).toBeNull();
  });

  it("still answers to what a shell has no use for", () => {
    expect(shortcutAction(cmd("w"), macShell)).toBe("closeTab");
    expect(shortcutAction(ctrl("Tab"), pcShell)).toBe("nextTab");
    expect(shortcutAction(ctrl("`"), pcShell)).toBe("toggleTerminal");
    expect(shortcutAction(ctrl("E", { shiftKey: true }), pcShell)).toBe("showFiles");
  });

  it("leaves finding to the terminal's own find bar", () => {
    expect(shortcutAction(cmd("f"), macShell)).toBeNull();
    expect(shortcutAction(ctrl("f"), pcShell)).toBeNull();
  });
});

describe("shortcutLabel", () => {
  it("is written the way each system writes it", () => {
    expect(shortcutLabel("closeTab", true)).toBe("⌘W");
    expect(shortcutLabel("closeTab", false)).toBe("Ctrl+W");
    expect(shortcutLabel("showFiles", true)).toBe("⇧⌘E");
    expect(shortcutLabel("showFiles", false)).toBe("Ctrl+Shift+E");
    expect(shortcutLabel("previousTab", true)).toBe("⌃⇧Tab");
    expect(shortcutLabel("previousTab", false)).toBe("Ctrl+Shift+Tab");
    expect(shortcutLabel("toggleTerminal", true)).toBe("⌃`");
  });
});

describe("shortcutGroups", () => {
  it("lists every shortcut once, with a name and its keys", () => {
    const rows = shortcutGroups(true).flatMap((group) => group.rows);

    expect(rows).toContainEqual({ label: "Close this tab", keys: "⌘W" });
    expect(rows).toContainEqual({ label: "Go to a tab by its place", keys: "⌘1 … ⌘8" });
    expect(new Set(rows.map((row) => row.keys)).size).toBe(rows.length);
  });
});
