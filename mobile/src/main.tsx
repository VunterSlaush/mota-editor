import { createRoot } from "react-dom/client";
import { App } from "./App";
import type { RemoteComputer } from "./remoteComputer";
import "./styles.css";
import { isTauri } from "@tauri-apps/api/core";
import { TauriComputer } from "./tauriComputer";

/** The stand-in is for a browser during development, and is not shipped. */
async function theComputer(): Promise<RemoteComputer> {
  if (import.meta.env.DEV && !isTauri()) {
    const { DemoComputer } = await import("./demoComputer");
    return new DemoComputer();
  }
  return new TauriComputer();
}

const computer = await theComputer();
createRoot(document.getElementById("root")!).render(<App computer={computer} />);
