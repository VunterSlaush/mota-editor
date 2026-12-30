import { invoke } from "@tauri-apps/api/core";
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";
import type { NotificationPort, WaitingAgent } from "../../core/ports/notificationPort";

const IS_WINDOWS =
  typeof navigator !== "undefined" && navigator.userAgent.includes("Windows");

/** Enough for the few lines a notification has. */
const LONGEST_TEXT = 240;

/**
 * An agent's command can be long and have anything in it. Windows then shows
 * no notification at all, and reports nothing.
 */
export function showable(text: string): string {
  const letters = [...text.replace(/\p{Cc}+/gu, " ")];
  if (letters.length <= LONGEST_TEXT) return letters.join("");
  return `${letters.slice(0, LONGEST_TEXT).join("")}…`;
}

/**
 * Interface adapter — OS notifications via the Tauri plugin. Suppressed
 * when the user is already looking at the tab it is about in a focused
 * window; permission is requested lazily on first use.
 */
export class TauriNotifications implements NotificationPort {
  private permissionChecked = false;
  private permissionGranted = false;

  async turnCompleted(
    projectName: string,
    providerName: string,
    tabActive: boolean,
  ): Promise<void> {
    if (tabActive && document.hasFocus()) return; // already watching
    await this.show(
      `${providerName} finished — ${projectName}`,
      "The agent completed its task. Click the tab to review.",
    );
  }

  async agentWaiting(agent: WaitingAgent): Promise<void> {
    if (agent.tabActive && document.hasFocus()) return; // already watching
    await this.show(
      `${agent.providerName} is waiting for you — ${agent.projectName}`,
      agent.request,
    );
  }

  async show(title: string, body: string): Promise<void> {
    const text = { title: showable(title), body: showable(body) };
    // The plugin drops the click there, and nobody has to give permission.
    if (IS_WINDOWS) return invoke("show_windows_notification", text);
    if (!(await this.ensurePermission())) return;
    sendNotification(text);
  }

  private async ensurePermission(): Promise<boolean> {
    if (!this.permissionChecked) {
      this.permissionGranted = await isPermissionGranted();
      if (!this.permissionGranted) {
        this.permissionGranted = (await requestPermission()) === "granted";
      }
      this.permissionChecked = true;
    }
    return this.permissionGranted;
  }
}
