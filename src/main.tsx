import { IconContext } from "@phosphor-icons/react";
import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./ui/App";
import { blockReloadShortcuts } from "./ui/blockReload";
import { DisplayGuard } from "./ui/components/DisplayGuard";
import { createAppContext } from "./wiring/context";
import "./ui/styles.css";

// Before anything else can register a key handler — see blockReload.ts.
blockReloadShortcuts();

const context = createAppContext();
context.phoneAlerts.watch();
context.waitingAlerts.watch();
// After the workspace, which holds the setting that says whether to.
void context.restoreWorkspace.execute().then(() => context.remoteControl.resume());

/** Every icon's default size and weight — call sites override only where they differ. */
const ICON_DEFAULTS = { size: 16, weight: "regular" } as const;

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <IconContext.Provider value={ICON_DEFAULTS}>
      <DisplayGuard what="Mota's window">
        <App context={context} />
      </DisplayGuard>
    </IconContext.Provider>
  </React.StrictMode>,
);
