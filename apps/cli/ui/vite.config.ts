import { fileURLToPath } from "node:url";
import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "/",
  // npm pack --json reserves stdout for its machine-readable result.
  logLevel: "warn",
  plugins: [solid()],
  build: { outDir: "../dist/ui", emptyOutDir: true, assetsInlineLimit: 0 },
});
