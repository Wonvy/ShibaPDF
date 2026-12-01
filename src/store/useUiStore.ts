// UI Store: Theme, Language, Navigation Pillars, Reader State, Splitters, Toasts, and Modals
import { create } from "zustand";
import { translate } from "@/core/engines";

export type Lang = "zh" | "en";
export type Theme = "dark" | "light" | "paper";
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
  pillar: Pillar;
  readerFocus: boolean;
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
  flipbookTrigger: number;
  rightStatus: RightStatusInfo;
  toasts: ToastItem[];

  t: (key: string, vars?: Record<string, string | number>) => string;
  setLang: (lang: Lang) => void;
  toggleLang: () => void;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
  setPillar: (pillar: Pillar) => void;
  setReaderFocus: (focus: boolean) => void;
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
  openFlipbook: () => void;
  setRightStatus: (status: RightStatusInfo) => void;
  pushToast: (message: string, kind?: ToastKind, durationMs?: number) => void;
  dismissToast: (id: number) => void;
}

let toastSeq = 1;

function getInitialTheme(): Theme {
  try {
    const saved = localStorage.getItem("shibapdf_theme");
    if (saved === "dark" || saved === "light" || saved === "paper") return saved;
    if (window.matchMedia?.("(prefers-color-scheme: dark)").matches) return "dark";
  } catch {
    // ignore
  }
  return "light";
}

function getInitialLang(): Lang {
  try {
    return localStorage.getItem("shibapdf_lang") === "en" ? "en" : "zh";
  } catch {
    return "zh";
  }
}

function getSavedNum(key: string, fallback: number, min: number, max: number): number {
  try {
    const v = parseInt(localStorage.getItem(key) || String(fallback), 10);
    if (!Number.isNaN(v) && v >= min && v <= max) return v;
  } catch {
    // ignore
  }
  return fallback;
}

export const useUiStore = create<UiState>((set, get) => ({
  lang: getInitialLang(),
  theme: getInitialTheme(),
  pillar: "pages",
  readerFocus: false,
  openGroups: { pages: true, prepress: false, convert: false },
  pagesSub: "organize",
  prepressSub: "impose",
  convertSub: "compress",
  railWidth: getSavedNum("shibapdf_rail_w", 248, 200, 460),
  rightWidth: getSavedNum("shibapdf_right_w", 340, 240, 580),
  orgPreviewOpen: (() => {
    try {
      return localStorage.getItem("shibapdf_org_prev") !== "0";
    } catch {
      return true;
    }
  })(),
  orgGridScale: 1.0,
  navSubLayout: (() => {
    try {
      return localStorage.getItem("shibapdf_nav_sub_layout") === "grid" ? "grid" : "list";
    } catch {
      return "list";
    }
  })(),
  mobileRailOpen: false,
  infoModalOpen: false,
  shellModalOpen: false,
  flipbookTrigger: 0,
  rightStatus: { badge: "就绪", badgeKind: "default", main: "", meta: "" },
  toasts: [],

  t: (key, vars) => translate(get().lang, key, vars),

  setLang: (lang) => {
    try {
      localStorage.setItem("shibapdf_lang", lang);
    } catch {
      // ignore
    }
    set({ lang });
  },

  toggleLang: () => {
    const next: Lang = get().lang === "zh" ? "en" : "zh";
    get().setLang(next);
  },

  setTheme: (theme) => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("shibapdf_theme", theme);
    } catch {
      // ignore
    }
    set({ theme });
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

  setReaderFocus: (readerFocus) => set({ readerFocus }),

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
    try {
      localStorage.setItem("shibapdf_rail_w", String(clamped));
    } catch {
      // ignore
    }
    set({ railWidth: clamped });
  },

  setRightWidth: (w) => {
    const clamped = Math.max(240, Math.min(580, Math.round(w)));
    try {
      localStorage.setItem("shibapdf_right_w", String(clamped));
    } catch {
      // ignore
    }
    set({ rightWidth: clamped });
  },

  setOrgPreviewOpen: (open) => {
    try {
      localStorage.setItem("shibapdf_org_prev", open ? "1" : "0");
    } catch {
      // ignore
    }
    set({ orgPreviewOpen: open });
  },

  setOrgGridScale: (scale) => set({ orgGridScale: Math.max(0.6, Math.min(1.8, scale)) }),
  setNavSubLayout: (layout) => {
    try {
      localStorage.setItem("shibapdf_nav_sub_layout", layout);
    } catch {
      // ignore
    }
    set({ navSubLayout: layout });
  },
  setMobileRailOpen: (open) => set({ mobileRailOpen: open }),
  setInfoModalOpen: (open) => set({ infoModalOpen: open }),
  setShellModalOpen: (open) => set({ shellModalOpen: open }),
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
