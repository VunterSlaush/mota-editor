import { isTauri } from "@tauri-apps/api/core";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { DemoComputer } from "./demoComputer";
import "./styles.css";
import { TauriComputer } from "./tauriComputer";

const computer = isTauri() ? new TauriComputer() : new DemoComputer();

createRoot(document.getElementById("root")!).render(<App computer={computer} />);
