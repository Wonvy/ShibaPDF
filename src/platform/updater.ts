// Cross-Platform Auto-Updater Bridge (Tauri v2 Updater + Process Relaunch)
import { isTauriDesktop } from "./files";

export interface AvailableDesktopUpdate {
  version: string;
  currentVersion: string;
  body: string;
  installAndRelaunch: (onProgress?: (pct: number) => void) => Promise<void>;
}

export async function checkDesktopUpdate(): Promise<AvailableDesktopUpdate | null> {
  if (!isTauriDesktop()) return null;

  const [{ check }, { relaunch }] = await Promise.all([
    import("@tauri-apps/plugin-updater"),
    import("@tauri-apps/plugin-process")
  ]);

  const update = await check();
  if (!update) return null;

  return {
    version: update.version,
    currentVersion: update.currentVersion,
    body: update.body || "",
    installAndRelaunch: async (onProgress) => {
      let totalBytes = 0;
      let downloadedBytes = 0;
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") {
          totalBytes = event.data.contentLength || 0;
          if (onProgress) onProgress(0);
        } else if (event.event === "Progress") {
          downloadedBytes += event.data.chunkLength || 0;
          if (onProgress && totalBytes > 0) {
            onProgress(Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)));
          }
        } else if (event.event === "Finished") {
          if (onProgress) onProgress(100);
        }
      });
      await relaunch();
    }
  };
}
