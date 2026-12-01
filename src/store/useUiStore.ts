// UI Store: Theme, Language, Navigation Pillars, Reader State, Splitters, Toasts, and Modals
import { create } from "zustand";
import { translate } from "@/core/engines";
import type { ReaderLayoutMode, ReaderPageTone } from "@/core/reader-layout";

export type { ReaderLayoutMode, ReaderPageTone };

export type Lang = "zh" | "en";
export type Theme = "dark" | "light" | "paper";
export type ThemePreference = "system" | Theme;
export type ReaderRenderQuality = "standard" | "high" | "ultra";
export type ExportImgFormat = "png" | "jpg";
export type ExportImgDpi = 150 | 220 | 300 | 600;
export type CompressPreset = "high" | "balanced" | "max";
export type StartupPillar = "pages" | "read" | "merge" | "prepress" | "convert";
export type Pillar = "read" | "pages" | "merge" | "prepress" | "preflight" | "convert";
export type PagesSub = "organize" | "text" | "annotate";
export type PrepressSub = "impose" | "split" | "bleed" | "k100";
export type ConvertSub = "compress" | "img" | "imgpdf";
export type ToastKind = "info" | "success" | "warn" | "error";

export interface ToastItem {
  id: number;
  message: string;
  kind: ToastKind;
}

export interface RightStatusInfo {
  badge: string;
  badgeKind?: "default" | "ok" | "warn" | "err" | "busy";
  main: string;
  meta: string;
}

interface UiState {
  lang: Lang;
  theme: Theme;
  themePreference: ThemePreference;
  pillar: Pillar;
  defaultPillar: StartupPillar;
  readerFocus: boolean;
  readerFullscreen: boolean;
  readerPageTone: ReaderPageTone;
  readerDefaultLayout: ReaderLayoutMode;
  readerDrawerWidth: number;
  readerDefaultFit: "fit-width" | "fit-page" | "custom";
  readerRenderQuality: ReaderRenderQuality;
  readerTextLayerEnabled: boolean;
  autoFocusOnExternalOpen: boolean;
  autoSaveWorkspace: boolean;
  autoPreflightOnImport: boolean;
  defaultExportImgFormat: ExportImgFormat;
  defaultExportImgDpi: ExportImgDpi;
  defaultCompressPreset: CompressPreset;
  autoCheckUpdate: boolean;
  openGroups: Record<"pages" | "prepress" | "convert", boolean>;
  pagesSub: PagesSub;
  prepressSub: PrepressSub;
  convertSub: ConvertSub;
  railWidth: number;
  rightWidth: number;
  orgPreviewOpen: boolean;
  orgGridScale: number;
  navSubLayout: "list" | "grid";
  mobileRailOpen: boolean;
  infoModalOpen: boolean;
  shellModalOpen: boolean;
  settingsModalOpen: boolean;
  flipbookTrigger: number;
  rightStatus: RightStatusInfo;
  toasts: ToastItem[];

  t: (key: string, vars?: Record<string, string | number>) => string;
  setLang: (lang: Lang) => void;
  toggleLang: () => void;
  setTheme: (theme: Theme) => void;
  setThemePreference: (pref: ThemePreference) => void;
  syncSystemTheme: () => void;
  toggleTheme: () => void;
  setPillar: (pillar: Pillar) => void;
  setDefaultPillar: (pillar: StartupPillar) => void;
  setReaderFocus: (focus: boolean) => void;
  setReaderFullscreen: (full: boolean) => void;
  setReaderPageTone: (tone: ReaderPageTone) => void;
  setReaderDefaultLayout: (layout: ReaderLayoutMode) => void;
  setReaderDrawerWidth: (w: number) => void;
  setReaderDefaultFit: (fit: "fit-width" | "fit-page" | "custom") => void;
  setReaderRenderQuality: (quality: ReaderRenderQuality) => void;
  setReaderTextLayerEnabled: (enabled: boolean) => void;
  setAutoFocusOnExternalOpen: (enabled: boolean) => void;
  setAutoSaveWorkspace: (enabled: boolean) => void;
  setAutoPreflightOnImport: (enabled: boolean) => void;
  setDefaultExportImgFormat: (format: ExportImgFormat) => void;
  setDefaultExportImgDpi: (dpi: ExportImgDpi) => void;
  setDefaultCompressPreset: (preset: CompressPreset) => void;
  setAutoCheckUpdate: (enabled: boolean) => void;
  toggleGroup: (grp: "pages" | "prepress" | "convert") => void;
  setPagesSub: (sub: PagesSub) => void;
  setPrepressSub: (sub: PrepressSub) => void;
  setConvertSub: (sub: ConvertSub) => void;
  setRailWidth: (w: number) => void;
  setRightWidth: (w: number) => void;
  setOrgPreviewOpen: (open: boolean) => void;
  setOrgGridScale: (scale: number) => void;
  setNavSubLayout: (layout: "list" | "grid") => void;
  setMobileRailOpen: (open: boolean) => void;
  setInfoModalOpen: (open: boolean) => void;
  setShellModalOpen: (open: boolean) => void;
  setSettingsModalOpen: (open: boolean) => void;
  resetPanelWidths: () => void;
  resetAllSettings: () => void;
  openFlipbook: () => void;
  setRightStatus: (status: RightStatusInfo) => void;
  pushToast: (message: string, kind?: ToastKind, durationMs?: number) => void;
  dismissToast: (id: number) => void;
}

let toastSeq = 1;

const STARTUP_PILLARS: readonly StartupPillar[] = ["pages", "read", "merge", "prepress", "convert"];
const READER_LAYOUTS: readonly ReaderLayoutMode[] = ["single", "scroll", "dual"];
const READER_FITS: readonly ("fit-width" | "fit-page" | "custom")[] = ["fit-width", "fit-page", "custom"];
const READER_TONES: readonly ReaderPageTone[] = ["original", "warm", "night"];
const RENDER_QUALITIES: readonly ReaderRenderQuality[] = ["standard", "high", "ultra"];
const EXPORT_FORMATS: readonly ExportImgFormat[] = ["png", "jpg"];
const COMPRESS_PRESETS: readonly CompressPreset[] = ["high", "balanced", "max"];
const EXPORT_DPIS: readonly ExportImgDpi[] = [150, 220, 300, 600];

const RESETTABLE_SETTINGS_KEYS = [
  "shibapdf_theme_pref",
  "shibapdf_theme",
  "shibapdf_rail_w",
  "shibapdf_right_w",
  "shibapdf_reader_drawer_w",
  "shibapdf_org_prev",
  "shibapdf_nav_sub_layout",
  "shibapdf_default_pillar",
  "shibapdf_reader_layout",
  "shibapdf_reader_fit",
  "shibapdf_reader_quality",
  "shibapdf_reader_text_layer",
  "shibapdf_reader_page_tone",
  "shibapdf_ext_focus",
  "shibapdf_auto_save",
  "shibapdf_auto_preflight",
  "shibapdf_default_img_fmt",
  "shibapdf_default_img_dpi",
  "shibapdf_default_compress",
  "shibapdf_auto_check_update"
] as const;

function safeStorageGet(key: string): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, value);
    }
  } catch {
    // ignore
  }
}

function safeStorageRemove(key: string): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
}

function resolveSystemTheme(): "dark" | "light" {
  try {
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches) {
      return "dark";
    }
  } catch {
    // ignore
  }
  return "light";
}

function applyThemeToDom(theme: Theme): void {
  try {
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.setAttribute("data-theme", theme);
    }
  } catch {
    // ignore
  }
}

function getInitialThemePreference(): ThemePreference {
  const pref = safeStorageGet("shibapdf_theme_pref");
  if (pref === "system" || pref === "dark" || pref === "light" || pref === "paper") {
    return pref;
  }
  const saved = safeStorageGet("shibapdf_theme");
  if (saved === "dark" || saved === "light" || saved === "paper") {
    return saved;
  }
  return "system";
}

function resolveThemeFromPreference(pref: ThemePreference): Theme {
  return pref === "system" ? resolveSystemTheme() : pref;
}

function getInitialLang(): Lang {
  return safeStorageGet("shibapdf_lang") === "en" ? "en" : "zh";
}

function getSavedNum(key: string, fallback: number, min: number, max: number): number {
  const raw = safeStorageGet(key);
  if (raw === null) return fallback;
  const v = parseInt(raw, 10);
  if (!Number.isNaN(v) && v >= min && v <= max) return v;
  return fallback;
}

function getSavedBool(key: string, fallback: boolean): boolean {
  const raw = safeStorageGet(key);
  if (raw === "1" || raw === "true") return true;
  if (raw === "0" || raw === "false") return false;
  return fallback;
}

function getSavedEnum<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  const raw = safeStorageGet(key);
  if (raw && (allowed as readonly string[]).includes(raw)) {
    return raw as T;
  }
  return fallback;
}

function getSavedDpi(key: string, fallback: ExportImgDpi): ExportImgDpi {
  const raw = safeStorageGet(key);
  if (raw === null) return fallback;
  const parsed = parseInt(raw, 10);
  if ((EXPORT_DPIS as readonly number[]).includes(parsed)) {
    return parsed as ExportImgDpi;
  }
  return fallback;
}

function buildOpenGroupsForPillar(p: StartupPillar): Record<"pages" | "prepress" | "convert", boolean> {
  return {
    pages: p === "pages",
    prepress: p === "prepress",
    convert: p === "convert"
  };
}

const initialThemePreference = getInitialThemePreference();
const initialTheme = resolveThemeFromPreference(initialThemePreference);
const initialDefaultPillar = getSavedEnum("shibapdf_default_pillar", STARTUP_PILLARS, "pages");

export const useUiStore = create<UiState>((set, get) => ({
  lang: getInitialLang(),
  theme: initialTheme,
  themePreference: initialThemePreference,
  pillar: initialDefaultPillar,
  defaultPillar: initialDefaultPillar,
  readerFocus: false,
  readerFullscreen: false,
  readerPageTone: getSavedEnum("shibapdf_reader_page_tone", READER_TONES, "original"),
  readerDefaultLayout: getSavedEnum("shibapdf_reader_layout", READER_LAYOUTS, "single"),
  readerDrawerWidth: getSavedNum("shibapdf_reader_drawer_w", 212, 160, 440),
  readerDefaultFit: getSavedEnum("shibapdf_reader_fit", READER_FITS, "fit-width"),
  readerRenderQuality: getSavedEnum("shibapdf_reader_quality", RENDER_QUALITIES, "high"),
  readerTextLayerEnabled: getSavedBool("shibapdf_reader_text_layer", true),
  autoFocusOnExternalOpen: getSavedBool("shibapdf_ext_focus", true),
  autoSaveWorkspace: getSavedBool("shibapdf_auto_save", true),
  autoPreflightOnImport: getSavedBool("shibapdf_auto_preflight", true),
  defaultExportImgFormat: getSavedEnum("shibapdf_default_img_fmt", EXPORT_FORMATS, "png"),
  defaultExportImgDpi: getSavedDpi("shibapdf_default_img_dpi", 300),
  defaultCompressPreset: getSavedEnum("shibapdf_default_compress", COMPRESS_PRESETS, "balanced"),
  autoCheckUpdate: getSavedBool("shibapdf_auto_check_update", true),
  openGroups: buildOpenGroupsForPillar(initialDefaultPillar),
  pagesSub: "organize",
  prepressSub: "impose",
  convertSub: "compress",
  railWidth: getSavedNum("shibapdf_rail_w", 248, 200, 460),
  rightWidth: getSavedNum("shibapdf_right_w", 340, 240, 580),
  orgPreviewOpen: getSavedBool("shibapdf_org_prev", true),
  orgGridScale: 1.0,
  navSubLayout: getSavedEnum("shibapdf_nav_sub_layout", ["list", "grid"] as const, "list"),
  mobileRailOpen: false,
  infoModalOpen: false,
  shellModalOpen: false,
  settingsModalOpen: false,
  flipbookTrigger: 0,
  rightStatus: { badge: "就绪", badgeKind: "default", main: "", meta: "" },
  toasts: [],

  t: (key, vars) => translate(get().lang, key, vars),

  setLang: (lang) => {
    safeStorageSet("shibapdf_lang", lang);
    set({ lang });
  },

  toggleLang: () => {
    const next: Lang = get().lang === "zh" ? "en" : "zh";
    get().setLang(next);
  },

  setTheme: (theme) => {
    applyThemeToDom(theme);
    safeStorageSet("shibapdf_theme_pref", theme);
    safeStorageSet("shibapdf_theme", theme);
    set({ theme, themePreference: theme });
  },

  setThemePreference: (pref) => {
    safeStorageSet("shibapdf_theme_pref", pref);
    if (pref === "system") {
      safeStorageRemove("shibapdf_theme");
    } else {
      safeStorageSet("shibapdf_theme", pref);
    }
    const resolved = resolveThemeFromPreference(pref);
    applyThemeToDom(resolved);
    set({ themePreference: pref, theme: resolved });
  },

  syncSystemTheme: () => {
    if (get().themePreference !== "system") return;
    const resolved = resolveSystemTheme();
    applyThemeToDom(resolved);
    set({ theme: resolved });
  },

  toggleTheme: () => {
    const cur = get().theme;
    const next: Theme = cur === "dark" ? "light" : cur === "light" ? "paper" : "dark";
    get().setTheme(next);
  },

  setPillar: (pillar) =>
    set((s) => ({
      pillar,
      openGroups:
        pillar === "read" || pillar === "preflight" || pillar === "merge"
          ? s.openGroups
          : { ...s.openGroups, [pillar]: true },
      mobileRailOpen: false
    })),

  setDefaultPillar: (defaultPillar) => {
    safeStorageSet("shibapdf_default_pillar", defaultPillar);
    set({ defaultPillar });
  },

  setReaderFocus: (readerFocus) => set({ readerFocus }),

  setReaderFullscreen: (readerFullscreen) => set({ readerFullscreen }),

  setReaderPageTone: (readerPageTone) => {
    safeStorageSet("shibapdf_reader_page_tone", readerPageTone);
    set({ readerPageTone });
  },

  setReaderDefaultLayout: (readerDefaultLayout) => {
    safeStorageSet("shibapdf_reader_layout", readerDefaultLayout);
    set({ readerDefaultLayout });
  },

  setReaderDrawerWidth: (w) => {
    const clamped = Math.max(160, Math.min(440, Math.round(w)));
    safeStorageSet("shibapdf_reader_drawer_w", String(clamped));
    set({ readerDrawerWidth: clamped });
  },

  setReaderDefaultFit: (readerDefaultFit) => {
    safeStorageSet("shibapdf_reader_fit", readerDefaultFit);
    set({ readerDefaultFit });
  },

  setReaderRenderQuality: (readerRenderQuality) => {
    safeStorageSet("shibapdf_reader_quality", readerRenderQuality);
    set({ readerRenderQuality });
  },

  setReaderTextLayerEnabled: (readerTextLayerEnabled) => {
    safeStorageSet("shibapdf_reader_text_layer", readerTextLayerEnabled ? "1" : "0");
    set({ readerTextLayerEnabled });
  },

  setAutoFocusOnExternalOpen: (autoFocusOnExternalOpen) => {
    safeStorageSet("shibapdf_ext_focus", autoFocusOnExternalOpen ? "1" : "0");
    set({ autoFocusOnExternalOpen });
  },

  setAutoSaveWorkspace: (autoSaveWorkspace) => {
    safeStorageSet("shibapdf_auto_save", autoSaveWorkspace ? "1" : "0");
    set({ autoSaveWorkspace });
  },

  setAutoPreflightOnImport: (autoPreflightOnImport) => {
    safeStorageSet("shibapdf_auto_preflight", autoPreflightOnImport ? "1" : "0");
    set({ autoPreflightOnImport });
  },

  setDefaultExportImgFormat: (defaultExportImgFormat) => {
    safeStorageSet("shibapdf_default_img_fmt", defaultExportImgFormat);
    set({ defaultExportImgFormat });
  },

  setDefaultExportImgDpi: (defaultExportImgDpi) => {
    safeStorageSet("shibapdf_default_img_dpi", String(defaultExportImgDpi));
    set({ defaultExportImgDpi });
  },

  setDefaultCompressPreset: (defaultCompressPreset) => {
    safeStorageSet("shibapdf_default_compress", defaultCompressPreset);
    set({ defaultCompressPreset });
  },

  setAutoCheckUpdate: (autoCheckUpdate) => {
    safeStorageSet("shibapdf_auto_check_update", autoCheckUpdate ? "1" : "0");
    set({ autoCheckUpdate });
  },

  toggleGroup: (grp) =>
    set((s) => ({
      pillar: grp,
      openGroups: { ...s.openGroups, [grp]: !s.openGroups[grp] }
    })),

  setPagesSub: (sub) =>
    set((s) => ({
      pillar: "pages",
      pagesSub: sub,
      openGroups: { ...s.openGroups, pages: true },
      mobileRailOpen: false
    })),

  setPrepressSub: (sub) =>
    set((s) => ({
      pillar: "prepress",
      prepressSub: sub,
      openGroups: { ...s.openGroups, prepress: true },
      mobileRailOpen: false
    })),

  setConvertSub: (sub) =>
    set((s) => ({
      pillar: "convert",
      convertSub: sub,
      openGroups: { ...s.openGroups, convert: true },
      mobileRailOpen: false
    })),

  setRailWidth: (w) => {
    const clamped = Math.max(200, Math.min(460, Math.round(w)));
    safeStorageSet("shibapdf_rail_w", String(clamped));
    set({ railWidth: clamped });
  },

  setRightWidth: (w) => {
    const clamped = Math.max(240, Math.min(580, Math.round(w)));
    safeStorageSet("shibapdf_right_w", String(clamped));
    set({ rightWidth: clamped });
  },

  setOrgPreviewOpen: (open) => {
    safeStorageSet("shibapdf_org_prev", open ? "1" : "0");
    set({ orgPreviewOpen: open });
  },

  setOrgGridScale: (scale) => set({ orgGridScale: Math.max(0.6, Math.min(1.8, scale)) }),
  setNavSubLayout: (layout) => {
    safeStorageSet("shibapdf_nav_sub_layout", layout);
    set({ navSubLayout: layout });
  },
  setMobileRailOpen: (open) => set({ mobileRailOpen: open }),
  setInfoModalOpen: (open) => set({ infoModalOpen: open }),
  setShellModalOpen: (open) => set({ shellModalOpen: open }),
  setSettingsModalOpen: (open) => set({ settingsModalOpen: open }),

  resetPanelWidths: () => {
    safeStorageSet("shibapdf_rail_w", "248");
    safeStorageSet("shibapdf_right_w", "340");
    safeStorageSet("shibapdf_reader_drawer_w", "212");
    set({ railWidth: 248, rightWidth: 340, readerDrawerWidth: 212 });
  },

  resetAllSettings: () => {
    for (const key of RESETTABLE_SETTINGS_KEYS) {
      safeStorageRemove(key);
    }
    const resolvedTheme = resolveThemeFromPreference("system");
    applyThemeToDom(resolvedTheme);
    set({
      themePreference: "system",
      theme: resolvedTheme,
      defaultPillar: "pages",
      readerDefaultLayout: "single",
      readerDrawerWidth: 212,
      readerDefaultFit: "fit-width",
      readerRenderQuality: "high",
      readerTextLayerEnabled: true,
      readerPageTone: "original",
      autoFocusOnExternalOpen: true,
      autoSaveWorkspace: true,
      autoPreflightOnImport: true,
      defaultExportImgFormat: "png",
      defaultExportImgDpi: 300,
      defaultCompressPreset: "balanced",
      autoCheckUpdate: true,
      railWidth: 248,
      rightWidth: 340,
      orgPreviewOpen: true,
      navSubLayout: "list"
    });
  },

  openFlipbook: () => set((s) => ({ flipbookTrigger: s.flipbookTrigger + 1 })),
  setRightStatus: (rightStatus) => set({ rightStatus }),

  pushToast: (message, kind = "info", durationMs) => {
    const text = String(message || "").trim();
    if (!text) return;
    const id = toastSeq++;
    const ms = typeof durationMs === "number" ? durationMs : kind === "error" ? 5600 : 3600;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, message: text, kind }] }));
    if (ms > 0) {
      setTimeout(() => get().dismissToast(id), ms);
    }
  },

  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
}));
