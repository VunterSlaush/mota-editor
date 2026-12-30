import { ask } from "@tauri-apps/plugin-dialog";
import type { TrustPrompt } from "../../core/ports/workspacePort";

/** Interface adapter — the question as a native dialog, so that it looks
 *  the same whether or not a tab is open behind it. */
export class TauriTrustPrompt implements TrustPrompt {
  ask(path: string): Promise<boolean> {
    return ask(
      `${path}\n\nIts agent starts as soon as it is open, and settings inside a folder can run programs on this computer. Only open it if you know who made what is in it.`,
      {
        title: "Do you trust this folder?",
        kind: "warning",
        okLabel: "Trust and open",
        cancelLabel: "Cancel",
      },
    );
  }
}
