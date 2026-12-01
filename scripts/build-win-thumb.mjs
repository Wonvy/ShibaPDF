import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "win32") {
  console.log("[ShibaPDF] Non-Windows platform detected; skipping Windows PDF thumbnail DLL build.");
  process.exit(0);
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");
const manifestPath = path.join(rootDir, "src-tauri", "thumb-provider", "Cargo.toml");
const builtDll = path.join(
  rootDir,
  "src-tauri",
  "thumb-provider",
  "target",
  "release",
  "shibapdf_thumb.dll"
);
const targetDir = path.join(rootDir, "src-tauri", "resources");
const targetDll = path.join(targetDir, "shibapdf_thumb.dll");

console.log("[ShibaPDF] Building Windows Explorer PDF thumbnail provider (shibapdf_thumb.dll)...");
execFileSync("cargo", ["build", "--release", "--manifest-path", manifestPath], {
  cwd: rootDir,
  stdio: "inherit"
});

if (!fs.existsSync(builtDll)) {
  throw new Error(`Built thumbnail DLL not found at ${builtDll}`);
}

fs.mkdirSync(targetDir, { recursive: true });
fs.copyFileSync(builtDll, targetDll);
console.log(`[ShibaPDF] Copied ${targetDll}`);
