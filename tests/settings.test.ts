import { beforeEach, describe, expect, it, vi } from "vitest";

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear()
  };
}

describe("Settings Store & Preferences", () => {
  beforeEach(() => {
    vi.resetModules();
    const storage = createMemoryStorage();
    const attrs = new Map<string, string>();
    (globalThis as any).localStorage = storage;
    (globalThis as any).document = {
      documentElement: {
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null
      }
    };
    (globalThis as any).window = {
      matchMedia: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {}
      })
    };
  });

  it("initializes sensible defaults and persists preference changes", async () => {
    const { useUiStore } = await import("../src/store/useUiStore");
    const s = useUiStore.getState();

    expect(s.themePreference).toBe("system");
    expect(s.theme).toBe("light");
    expect(s.defaultPillar).toBe("pages");
    expect(s.readerDefaultLayout).toBe("single");
    expect(s.readerDrawerWidth).toBe(212);
    expect(s.readerDefaultFit).toBe("fit-width");
    expect(s.readerRenderQuality).toBe("high");
    expect(s.readerTextLayerEnabled).toBe(true);
    expect(s.readerPageTone).toBe("original");
    expect(s.autoSaveWorkspace).toBe(true);
    expect(s.autoPreflightOnImport).toBe(true);
    expect(s.defaultExportImgFormat).toBe("png");
    expect(s.defaultExportImgDpi).toBe(300);
    expect(s.defaultCompressPreset).toBe("balanced");

    s.setThemePreference("paper");
    expect(useUiStore.getState().themePreference).toBe("paper");
    expect(useUiStore.getState().theme).toBe("paper");
    expect(localStorage.getItem("shibapdf_theme_pref")).toBe("paper");
    expect(localStorage.getItem("shibapdf_theme")).toBe("paper");

    s.setTheme("dark");
    expect(useUiStore.getState().themePreference).toBe("dark");
    expect(useUiStore.getState().theme).toBe("dark");

    s.setThemePreference("system");
    expect(useUiStore.getState().themePreference).toBe("system");
    expect(useUiStore.getState().theme).toBe("light");
    expect(localStorage.getItem("shibapdf_theme")).toBeNull();
  });

  it("updates reading/workspace/export settings and resets cleanly while preserving language", async () => {
    const { useUiStore } = await import("../src/store/useUiStore");
    const s = useUiStore.getState();

    s.setLang("en");
    s.setDefaultPillar("read");
    s.setReaderDefaultLayout("dual");
    s.setReaderDefaultFit("fit-page");
    s.setReaderRenderQuality("ultra");
    s.setReaderTextLayerEnabled(false);
    s.setReaderPageTone("warm");
    s.setAutoFocusOnExternalOpen(false);
    s.setAutoSaveWorkspace(false);
    s.setAutoPreflightOnImport(false);
    s.setDefaultExportImgFormat("jpg");
    s.setDefaultExportImgDpi(600);
    s.setDefaultCompressPreset("max");
    s.setAutoCheckUpdate(false);
    s.setRailWidth(320);
    s.setRightWidth(420);
    s.setReaderDrawerWidth(500);
    expect(useUiStore.getState().readerDrawerWidth).toBe(440);
    s.setReaderDrawerWidth(120);
    expect(useUiStore.getState().readerDrawerWidth).toBe(160);
    s.setReaderDrawerWidth(300);

    expect(localStorage.getItem("shibapdf_default_pillar")).toBe("read");
    expect(localStorage.getItem("shibapdf_reader_quality")).toBe("ultra");
    expect(localStorage.getItem("shibapdf_default_img_dpi")).toBe("600");
    expect(localStorage.getItem("shibapdf_reader_page_tone")).toBe("warm");
    expect(localStorage.getItem("shibapdf_reader_drawer_w")).toBe("300");

    s.resetPanelWidths();
    expect(useUiStore.getState().railWidth).toBe(248);
    expect(useUiStore.getState().rightWidth).toBe(340);
    expect(useUiStore.getState().readerDrawerWidth).toBe(212);

    s.setRailWidth(300);
    s.setReaderDrawerWidth(320);
    s.resetAllSettings();

    const reset = useUiStore.getState();
    expect(reset.lang).toBe("en");
    expect(reset.themePreference).toBe("system");
    expect(reset.defaultPillar).toBe("pages");
    expect(reset.readerDefaultLayout).toBe("single");
    expect(reset.readerDrawerWidth).toBe(212);
    expect(reset.readerDefaultFit).toBe("fit-width");
    expect(reset.readerRenderQuality).toBe("high");
    expect(reset.readerTextLayerEnabled).toBe(true);
    expect(reset.readerPageTone).toBe("original");
    expect(reset.autoFocusOnExternalOpen).toBe(true);
    expect(reset.autoSaveWorkspace).toBe(true);
    expect(reset.autoPreflightOnImport).toBe(true);
    expect(reset.defaultExportImgFormat).toBe("png");
    expect(reset.defaultExportImgDpi).toBe(300);
    expect(reset.defaultCompressPreset).toBe("balanced");
    expect(reset.autoCheckUpdate).toBe(true);
    expect(reset.railWidth).toBe(248);
    expect(reset.rightWidth).toBe(340);
  });

  it("syncs OS theme changes when themePreference is system", async () => {
    let dark = false;
    (globalThis as any).window = {
      matchMedia: () => ({
        get matches() {
          return dark;
        },
        addEventListener: () => {},
        removeEventListener: () => {}
      })
    };

    const { useUiStore } = await import("../src/store/useUiStore");
    expect(useUiStore.getState().theme).toBe("light");

    dark = true;
    useUiStore.getState().syncSystemTheme();
    expect(useUiStore.getState().theme).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });
});
