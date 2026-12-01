import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");
const targetDir = path.join(rootDir, "src-tauri", "resources");

const DEFAULT_PDFIUM_TAG = "chromium/8193";

function resolvePlatformSpec() {
  const tag = process.env.PDFIUM_TAG || DEFAULT_PDFIUM_TAG;
  const plat = process.platform;
  const arch = process.arch;

  if (plat === "win32") {
    const asset = arch === "arm64" ? "pdfium-win-arm64.tgz" : "pdfium-win-x64.tgz";
    return { tag, asset, innerPath: "bin/pdfium.dll", outName: "pdfium.dll" };
  }
  if (plat === "darwin") {
    return { tag, asset: "pdfium-mac-univ.tgz", innerPath: "lib/libpdfium.dylib", outName: "libpdfium.dylib" };
  }
  if (plat === "linux") {
    const asset = arch === "arm64" ? "pdfium-linux-arm64.tgz" : "pdfium-linux-x64.tgz";
    return { tag, asset, innerPath: "lib/libpdfium.so", outName: "libpdfium.so" };
  }

  console.log(`[ShibaPDF] Unsupported platform for prebuilt PDFium (${plat}/${arch}); skipping.`);
  return null;
}

async function main() {
  const spec = resolvePlatformSpec();
  if (!spec) return;

  const outPath = path.join(targetDir, spec.outName);
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 1_000_000) {
    console.log(`[ShibaPDF] PDFium binary already present at ${outPath}`);
    return;
  }

  const url = `https://github.com/bblanchon/pdfium-binaries/releases/download/${spec.tag}/${spec.asset}`;
  console.log(`[ShibaPDF] Downloading Google PDFium (${spec.tag} -> ${spec.asset})...`);

  const res = await fetch(url, {
    headers: { "User-Agent": "ShibaPDF-Build" },
    redirect: "follow"
  });
  if (!res.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${res.status} ${res.statusText}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shiba-pdfium-"));
  try {
    const tgzPath = path.join(tmpDir, spec.asset);
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(tgzPath, buf);

    const extractDir = path.join(tmpDir, "out");
    fs.mkdirSync(extractDir, { recursive: true });
    execFileSync("tar", ["-xzf", tgzPath, "-C", extractDir], { stdio: "inherit" });

    const extractedLib = path.join(extractDir, spec.innerPath);
    if (!fs.existsSync(extractedLib)) {
      throw new Error(`Expected library '${spec.innerPath}' not found inside ${spec.asset}`);
    }

    fs.mkdirSync(targetDir, { recursive: true });
    fs.copyFileSync(extractedLib, outPath);
    console.log(`[ShibaPDF] Installed ${outPath} (${(fs.statSync(outPath).size / 1048576).toFixed(2)} MB)`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("[ShibaPDF] fetch-pdfium error:", err);
  process.exit(1);
});
