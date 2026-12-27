import { createRoot } from "react-dom/client";
import { App } from "./App";
import type { Computers } from "./computers";
import "./styles.css";

export function show(computers: Computers): void {
  createRoot(document.getElementById("root")!).render(<App computers={computers} />);
}
