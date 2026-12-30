import { isTauri } from "@tauri-apps/api/core";
import type { Computers } from "./computers";
import { show } from "./show";
import { TauriComputers } from "./tauriComputers";

/** The stand-in is for a browser during development, and is not shipped. */
async function theComputers(): Promise<Computers> {
  if (import.meta.env.DEV && !isTauri()) {
    const { DemoComputers, demoScanner } = await import("./demoComputers");
    return new DemoComputers(demoScanner);
  }
  const { CameraScanner } = await import("./cameraScanner");
  return new TauriComputers(new CameraScanner(), true);
}

show(await theComputers());
