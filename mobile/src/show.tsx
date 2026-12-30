import { createRoot } from "react-dom/client";
import { DisplayGuard } from "../../src/ui/components/DisplayGuard";
import { App } from "./App";
import type { Computers } from "./computers";
import "./styles.css";

export function show(computers: Computers): void {
  createRoot(document.getElementById("root")!).render(
    <DisplayGuard what="This screen">
      <App computers={computers} />
    </DisplayGuard>,
  );
}
