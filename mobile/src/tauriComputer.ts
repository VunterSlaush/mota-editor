import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  cancel,
  checkPermissions,
  Format,
  requestPermissions,
  scan,
} from "@tauri-apps/plugin-barcode-scanner";
import type { ComputerMessage, PhoneMessage } from "../../src/core/entities/remote";
import type { LinkState } from "./phoneState";
import type { RemoteComputer } from "./remoteComputer";

const NO_CAMERA =
  "Mota Remote needs the camera to scan the code. Allow it in the phone's settings.";

async function cameraAllowed(): Promise<boolean> {
  if ((await checkPermissions()) === "granted") return true;
  return (await requestPermissions()) === "granted";
}

export class TauriComputer implements RemoteComputer {
  private scanCancelled = false;

  async listen(
    onLink: (link: LinkState) => void,
    onMessage: (message: ComputerMessage) => void,
  ): Promise<void> {
    await listen<LinkState>("link", ({ payload }) => onLink(payload));
    await listen<ComputerMessage>("message", ({ payload }) => onMessage(payload));
  }

  resume(): Promise<string | null> {
    return invoke("resume");
  }

  async scanCode(): Promise<string | null> {
    if (!(await cameraAllowed())) throw new Error(NO_CAMERA);
    this.scanCancelled = false;
    try {
      // Windowed: the camera goes behind the page, so that our own Cancel
      // button can be on top of it. The plugin has none.
      const found = await scan({ windowed: true, formats: [Format.QRCode] });
      return found.content;
    } catch (why) {
      if (this.scanCancelled) return null;
      throw why;
    }
  }

  async cancelScan(): Promise<void> {
    this.scanCancelled = true;
    await cancel();
  }

  pair(code: string): Promise<void> {
    return invoke("pair", { code });
  }

  say(message: PhoneMessage): Promise<void> {
    return invoke("say", { message });
  }

  wake(): Promise<void> {
    return invoke("wake");
  }

  forget(): Promise<void> {
    return invoke("forget");
  }
}
