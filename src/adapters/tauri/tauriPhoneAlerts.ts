import { invoke } from "@tauri-apps/api/core";
import type { PhoneAlert, PhoneAlertPort } from "../../core/ports/phoneAlertPort";

const INPUT = ["pointerdown", "pointermove", "keydown", "wheel"] as const;

/** Adapter — alerts through ntfy, which the backend talks to. */
export class TauriPhoneAlerts implements PhoneAlertPort {
  private inputAt = 0;

  constructor() {
    const note = () => {
      this.inputAt = Date.now();
    };
    // Before anything on the page can keep an event to itself.
    const options = { capture: true, passive: true };
    for (const type of INPUT) window.addEventListener(type, note, options);
  }

  send(channel: string, alert: PhoneAlert): Promise<void> {
    return invoke("remote_send_alert", { channel, alert });
  }

  lastInputAt(): number {
    return this.inputAt;
  }
}
