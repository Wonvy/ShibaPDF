import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "package.json"), "utf8"));
const isSingleFile = process.env.SINGLE_FILE === "1";

function renameOfflineHtmlPlugin() {
  return {
    name: "shibapdf-rename-offline-html",
    closeBundle() {
      if (!isSingleFile) return;
      const outDir = path.resolve(__dirname, "dist-offline");
      const srcHtml = path.join(outDir, "index.html");
      const dstHtml = path.join(outDir, "ShibaPDF_Offline_Studio.html");
      if (fs.existsSync(srcHtml)) {
        fs.copyFileSync(srcHtml, dstHtml);
      }
    }
  };
}

export default defineConfig({
  base: "./",
  plugins: [
    react(),
    ...(isSingleFile ? [viteSingleFile({ removeViteModuleLoader: true }), renameOfflineHtmlPlugin()] : [])
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src")
    }
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version || "2.4.0")
  },
  build: {
    outDir: isSingleFile ? "dist-offline" : "dist",
    emptyOutDir: true,
    target: "es2020",
    assetsInlineLimit: isSingleFile ? 100_000_000 : 4096,
    cssCodeSplit: !isSingleFile
  },
  server: {
    host: "127.0.0.1",
    port: 4173,
    strictPort: false
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.{ts,js}"]
  }
});
