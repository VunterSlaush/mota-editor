import { isTauri } from "@tauri-apps/api/core";
import type { Computers } from "./computers";
import { show } from "./show";
import { TauriComputers } from "./tauriComputers";

/**
 * The same screens in a window of the desktop app (ADR-0031), without a
 * camera. Opened by `other-computers.html` in the root of the repository.
 */
async function theComputers(): Promise<Computers> {
  if (import.meta.env.DEV && !isTauri()) {
    const { DemoComputers } = await import("./demoComputers");
    return new DemoComputers(null);
  }
  return new TauriComputers(null, false);
}

show(await theComputers());
