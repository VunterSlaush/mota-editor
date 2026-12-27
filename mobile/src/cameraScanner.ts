import {
  cancel,
  checkPermissions,
  Format,
  requestPermissions,
  scan,
} from "@tauri-apps/plugin-barcode-scanner";
import type { CodeScanner } from "./computers";

const NO_CAMERA =
  "Mota Remote needs the camera to scan the code. Allow it in the phone's settings.";

async function cameraAllowed(): Promise<boolean> {
  if ((await checkPermissions()) === "granted") return true;
  return (await requestPermissions()) === "granted";
}

export class CameraScanner implements CodeScanner {
  private isCancelled = false;

  async scan(): Promise<string | null> {
    if (!(await cameraAllowed())) throw new Error(NO_CAMERA);
    this.isCancelled = false;
    try {
      // Windowed: the camera goes behind the page, so that our own Cancel
      // button can be on top of it. The plugin has none.
      const found = await scan({ windowed: true, formats: [Format.QRCode] });
      return found.content;
    } catch (why) {
      if (this.isCancelled) return null;
      throw why;
    }
  }

  async cancel(): Promise<void> {
    this.isCancelled = true;
    await cancel();
  }
}
