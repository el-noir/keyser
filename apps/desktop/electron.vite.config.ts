import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const alias = { "@shared": here("./src/shared"), "@protocol": here("../../packages/protocol/src") };

export default defineConfig({
  main: {
    resolve: { alias },
    build: { rollupOptions: { input: here("./src/main/index.ts") } },
  },
  preload: {
    resolve: { alias },
    // A sandboxed preload script must be CommonJS.
    build: { rollupOptions: { input: here("./src/preload/index.ts"), output: { format: "cjs", entryFileNames: "index.cjs" } } },
  },
  renderer: {
    root: here("./src/renderer"),
    resolve: { alias: { ...alias, "@": here("./src/renderer") } },
    plugins: [react()],
    worker: { format: "es" },
    server: { fs: { allow: [here("."), here("../../packages/protocol")] } },
    build: { rollupOptions: { input: here("./src/renderer/index.html") }, chunkSizeWarningLimit: 10_000, assetsInlineLimit: 0 },
  },
});
