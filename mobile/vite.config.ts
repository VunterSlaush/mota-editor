import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Set by `tauri ios dev` and `tauri android dev`: a phone cannot reach the
// "localhost" of the computer it is plugged into.
const host = process.env.TAURI_DEV_HOST;

// Beside the desktop app's 1520, so both can run at once.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1530,
    strictPort: true,
    host: host ?? false,
    // The wire format, and what the chat is drawn with, are the desktop's.
    fs: { allow: [".."] },
    hmr: host ? { protocol: "ws", host, port: 1531 } : undefined,
  },
  build: { target: "es2022", outDir: "dist" },
});
