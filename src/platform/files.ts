// Cross-Platform File Bridge (Web / Single-File Offline HTML / Tauri v2 Native Desktop)

export function isTauriDesktop(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function getBasename(filePath: string): string {
  const parts = filePath.split(/[/\\]/);
  return parts[parts.length - 1] || "document.pdf";
}

function guessMime(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".zip")) return "application/zip";
  return "application/octet-stream";
}

export async function saveBlobToDisk(blob: Blob, filename: string): Promise<boolean> {
  if (isTauriDesktop()) {
    try {
      const [{ save }, { writeFile }] = await Promise.all([
        import("@tauri-apps/plugin-dialog"),
        import("@tauri-apps/plugin-fs")
      ]);
      const ext = filename.includes(".") ? filename.split(".").pop() || "" : "";
      const targetPath = await save({
        defaultPath: filename,
        filters: ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : undefined
      });
      if (!targetPath) return false;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      await writeFile(targetPath, bytes);
      return true;
    } catch (err) {
      console.warn("[ShibaPDF] Tauri save fallback to browser download:", err);
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 12000);
  return true;
}

export async function openFilesWithPicker(
  accept = ".pdf,application/pdf",
  multiple = true
): Promise<File[]> {
  if (isTauriDesktop()) {
    try {
      const [{ open }, { readFile }] = await Promise.all([
        import("@tauri-apps/plugin-dialog"),
        import("@tauri-apps/plugin-fs")
      ]);
      const isPdf = accept.includes("pdf");
      const selected = await open({
        multiple,
        filters: isPdf
          ? [{ name: "PDF Documents", extensions: ["pdf"] }]
          : [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg"] }]
      });
      if (!selected) return [];
      const paths = Array.isArray(selected) ? selected : [selected];
      const files: File[] = [];
      for (const p of paths) {
        const bytes = await readFile(p);
        const name = getBasename(p);
        files.push(new File([bytes], name, { type: guessMime(name) }));
      }
      return files;
    } catch (err) {
      console.warn("[ShibaPDF] Tauri open fallback to browser picker:", err);
    }
  }

  return await new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = multiple;
    input.onchange = () => {
      const files = input.files ? Array.from(input.files) : [];
      resolve(files);
    };
    input.click();
  });
}
