// Cross-platform Fullscreen Utility (Tauri Desktop Window + Web Fullscreen API)
import { isTauriDesktop } from "./files";

export async function isAppFullscreen(): Promise<boolean> {
  if (isTauriDesktop()) {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      return await getCurrentWindow().isFullscreen();
    } catch {
      // Fallback to DOM state
    }
  }
  if (typeof document !== "undefined") {
    return Boolean(document.fullscreenElement);
  }
  return false;
}

export async function setAppFullscreen(enable: boolean): Promise<boolean> {
  if (isTauriDesktop()) {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      await win.setFullscreen(enable);
      return await win.isFullscreen();
    } catch {
      // Fallback to DOM fullscreen
    }
  }
  if (typeof document !== "undefined") {
    try {
      if (enable) {
        if (!document.fullscreenElement && document.documentElement?.requestFullscreen) {
          await document.documentElement.requestFullscreen();
        }
      } else if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
      return Boolean(document.fullscreenElement);
    } catch {
      return Boolean(document.fullscreenElement);
    }
  }
  return false;
}

export function onAppFullscreenChange(cb: (full: boolean) => void): () => void {
  let disposed = false;
  let lastReported: boolean | null = null;
  let unlistenResize: (() => void) | null = null;

  const emit = (val: boolean) => {
    if (disposed || lastReported === val) return;
    lastReported = val;
    cb(val);
  };

  const onDomChange = () => {
    if (typeof document === "undefined") return;
    emit(Boolean(document.fullscreenElement));
  };

  if (typeof document !== "undefined") {
    document.addEventListener("fullscreenchange", onDomChange);
  }

  if (isTauriDesktop()) {
    void import("@tauri-apps/api/window")
      .then(async ({ getCurrentWindow }) => {
        if (disposed) return;
        const win = getCurrentWindow();
        const unlisten = await win.onResized(() => {
          void win
            .isFullscreen()
            .then((full) => emit(full))
            .catch(() => {});
        });
        if (disposed) unlisten();
        else unlistenResize = unlisten;
      })
      .catch(() => {});
  }

  return () => {
    disposed = true;
    if (typeof document !== "undefined") {
      document.removeEventListener("fullscreenchange", onDomChange);
    }
    unlistenResize?.();
  };
}
