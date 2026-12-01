// Multi-PDF Workspace Store: Documents, Page Slots, Undo/Redo, LRU Preview Cache & Per-Doc IndexedDB Sync
import { create } from "zustand";
import { PDFLib, pdfjsLib } from "@/core/pdf-runtime";
import { computeExternalLoadPercent } from "@/core/reader-layout";
import { createLruCache, createUndoAssetStore, releaseCanvas } from "@/core/runtime-utils";
import { ShibaConvert, ShibaImageEdit, ShibaPrepress } from "@/core/engines";
import { releasePdfDocFromEngine } from "@/core/native-pdf-edit";
import { readLocalPdfPaths, saveBlobToDisk, takePendingOpenFiles } from "@/platform/files";
import {
  clearWorkspaceStorage,
  deleteSourceDocBinary,
  loadWorkspaceFull,
  saveSourceDocBinary,
  saveWorkspaceMeta
} from "@/platform/storage";
import { useUiStore } from "./useUiStore";

const PT_TO_MM = 25.4 / 72.0;

export interface OrigPageInfo {
  wPt: number;
  hPt: number;
  wMm: number;
  hMm: number;
  rot: number;
}

export interface SourceDocEntry {
  id: string;
  name: string;
  size: number;
  rawBytes: Uint8Array;
  pdfJsDoc: any;
  origPages: OrigPageInfo[];
  preflight: any;
}

export interface PageSlot {
  uid: string;
  docId: string;
  origIdx: number;
  extraRot: number;
  selected: boolean;
  edits: any[];
  imgEdits: any[];
}

export interface ExternalLoadState {
  fileName: string;
  fileCount: number;
  percent: number;
  stageText: string;
  readyToReveal: boolean;
  targetSlotIdx: number;
  fadingOut: boolean;
}

export interface LoadPdfOptions {
  enterReadMode?: boolean;
  replace?: boolean;
  silentToast?: boolean;
  deferPreflight?: boolean;
  onPageProgress?: (docIdx: number, totalDocs: number, pageCur: number, pageTotal: number, fileName: string) => void;
}

interface WorkspaceState {
  sourceDocs: Map<string, SourceDocEntry>;
  docOrder: string[];
  pages: PageSlot[];
  annotations: any[];
  activeSlotIdx: number;
  previewSlotIdx: number;
  lastClickedOrgIdx: number;
  undoStack: string[];
  redoStack: string[];
  busy: boolean;
  busyLabel: string;
  bootRestored: boolean;
  externalLoading: ExternalLoadState | null;

  loadPdfFiles: (files: File[], options?: LoadPdfOptions) => Promise<void>;
  openPathsInReaderMode: (paths: string[], options?: { replace?: boolean }) => Promise<void>;
  notifyReaderPageRendered: (slotIdx: number) => void;
  restoreFromStorage: () => Promise<void>;
  removeDoc: (docId: string) => void;
  clearAll: () => void;

  setActiveSlotIdx: (idx: number) => void;
  setPreviewSlotIdx: (idx: number) => void;
  toggleSelectSlot: (idx: number, shiftKey?: boolean) => void;
  selectAll: () => void;
  clearSelection: () => void;
  rotateSlot: (idx: number) => void;
  deleteSlot: (idx: number) => void;
  rotateSelected: () => void;
  deleteSelected: () => void;
  reorderSlot: (fromIdx: number, toIdx: number) => void;

  undo: () => void;
  redo: () => void;

  getSlotPreviewCanvas: (slotIdx: number) => Promise<HTMLCanvasElement | null>;
  buildWorkspacePdfBytes: (slotsOverride?: PageSlot[]) => Promise<Uint8Array>;
  updateSlotEdits: (slotIdx: number, patch: Partial<Pick<PageSlot, "edits" | "imgEdits">>) => void;
  setAnnotations: (updater: any[] | ((prev: any[]) => any[])) => void;
  applyProcessedPdfToWorkspace: (bytes: Uint8Array, fileName: string, toastMsg?: string) => Promise<void>;
  extractSelectedPdf: () => Promise<void>;
  exportAllMergedPdf: () => Promise<void>;
  exportSelectedImages: (format?: "png" | "jpg", dpi?: number) => Promise<void>;
}

const bitmapCache = createLruCache<string, HTMLCanvasElement>(120, releaseCanvas);
const inFlightPreviewRenders = new Map<string, Promise<HTMLCanvasElement | null>>();
const undoAssets = createUndoAssetStore();
let uidSeq = 1;
let metaSaveTimer: ReturnType<typeof setTimeout> | null = null;
let revealFallbackTimer: ReturnType<typeof setTimeout> | null = null;
let revealFadeTimer: ReturnType<typeof setTimeout> | null = null;

function clearRevealTimers() {
  if (revealFallbackTimer) {
    clearTimeout(revealFallbackTimer);
    revealFallbackTimer = null;
  }
  if (revealFadeTimer) {
    clearTimeout(revealFadeTimer);
    revealFadeTimer = null;
  }
}

function getPathBasename(filePath: string): string {
  const parts = filePath.split(/[/\\]/);
  return parts[parts.length - 1] || "document.pdf";
}

function destroyPdfJsDoc(entry: SourceDocEntry | undefined) {
  if (entry?.pdfJsDoc && typeof entry.pdfJsDoc.destroy === "function") {
    try {
      const p = entry.pdfJsDoc.destroy();
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch {
      // ignore
    }
  }
}

async function parsePdfEntry(
  id: string,
  name: string,
  size: number,
  rawBytes: Uint8Array,
  opts?: {
    deferPreflight?: boolean;
    onPageProgress?: (cur: number, total: number) => void;
  }
): Promise<SourceDocEntry> {
  // Pass a copy to PDF.js so it never detaches rawBytes's ArrayBuffer
  const pdfJsDoc = await pdfjsLib.getDocument({ data: rawBytes.slice() }).promise;
  const origPages: OrigPageInfo[] = [];
  const totalPages = pdfJsDoc.numPages || 0;

  for (let p = 1; p <= totalPages; p++) {
    const pg = await pdfJsDoc.getPage(p);
    const vp = pg.getViewport({ scale: 1 });
    origPages.push({
      wPt: vp.width,
      hPt: vp.height,
      wMm: vp.width * PT_TO_MM,
      hMm: vp.height * PT_TO_MM,
      rot: pg.rotate || 0
    });
    opts?.onPageProgress?.(p, totalPages);
    if (opts?.onPageProgress && (p % 8 === 0 || p === totalPages)) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  let preflight: any = null;
  if (!opts?.deferPreflight) {
    try {
      if (ShibaPrepress?.runPrepressPreflight) {
        preflight = await ShibaPrepress.runPrepressPreflight(rawBytes, pdfJsDoc, origPages);
      }
    } catch {
      preflight = null;
    }
  }

  return { id, name, size, rawBytes, pdfJsDoc, origPages, preflight };
}

function scheduleMetaPersist(get: () => WorkspaceState) {
  if (!useUiStore.getState().autoSaveWorkspace) return;
  if (metaSaveTimer) clearTimeout(metaSaveTimer);
  metaSaveTimer = setTimeout(() => {
    const s = get();
    if (!s.docOrder.length) return;
    void saveWorkspaceMeta({
      version: 2,
      savedAt: Date.now(),
      docOrder: s.docOrder,
      pages: s.pages,
      annotations: s.annotations
    });
  }, 450);
}

async function buildMergedPdfBytes(sourceDocs: Map<string, SourceDocEntry>, slots: PageSlot[]): Promise<Uint8Array> {
  const outDoc = await PDFLib.PDFDocument.create();
  const loadedCache = new Map<string, any>();

  for (const slot of slots) {
    const entry = sourceDocs.get(slot.docId);
    if (!entry) continue;
    let srcDoc = loadedCache.get(slot.docId);
    if (!srcDoc) {
      srcDoc = await PDFLib.PDFDocument.load(entry.rawBytes, { ignoreEncryption: true });
      loadedCache.set(slot.docId, srcDoc);
    }
    const [copied] = await outDoc.copyPages(srcDoc, [slot.origIdx]);
    if (slot.extraRot) {
      const curRot = copied.getRotation().angle || 0;
      copied.setRotation(PDFLib.degrees((curRot + slot.extraRot) % 360));
    }
    outDoc.addPage(copied);
  }

  return await outDoc.save({ useObjectStreams: true });
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => {
  function pushUndoSnapshot() {
    const s = get();
    const snap = undoAssets.serializePages(s.pages);
    const nextUndo = [...s.undoStack.slice(-24), snap];
    set({ undoStack: nextUndo, redoStack: [] });
  }

  return {
    sourceDocs: new Map(),
    docOrder: [],
    pages: [],
    annotations: [],
    activeSlotIdx: 0,
    previewSlotIdx: 0,
    lastClickedOrgIdx: -1,
    undoStack: [],
    redoStack: [],
    busy: false,
    busyLabel: "",
    bootRestored: false,
    externalLoading: null,

    loadPdfFiles: async (files, options) => {
      const pdfs = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf");
      if (!pdfs.length) return;

      const replace = Boolean(options?.replace);
      const silentToast = Boolean(options?.silentToast);
      const deferPreflight = Boolean(options?.deferPreflight);
      const ui = useUiStore.getState();
      const shouldRunPreflight = ui.autoPreflightOnImport;
      set({ busy: true, busyLabel: ui.lang === "zh" ? "正在解析 PDF..." : "Loading PDF..." });

      try {
        let nextDocs: Map<string, SourceDocEntry>;
        let nextOrder: string[];
        let nextPages: PageSlot[];

        if (replace) {
          get().sourceDocs.forEach((entry) => destroyPdfJsDoc(entry));
          bitmapCache.clear();
          inFlightPreviewRenders.clear();
          undoAssets.clear();
          if (ShibaImageEdit?.clearImageCache) ShibaImageEdit.clearImageCache();
          await clearWorkspaceStorage();
          nextDocs = new Map();
          nextOrder = [];
          nextPages = [];
        } else {
          nextDocs = new Map(get().sourceDocs);
          nextOrder = [...get().docOrder];
          nextPages = [...get().pages];
          if (nextPages.length) pushUndoSnapshot();
        }

        const firstAddedSlotIdx = nextPages.length;
        const addedDocIds: string[] = [];

        for (let docIdx = 0; docIdx < pdfs.length; docIdx++) {
          const file = pdfs[docIdx];
          const rawBytes = new Uint8Array(await file.arrayBuffer());
          const docId = `doc_${Date.now()}_${uidSeq++}`;
          const entry = await parsePdfEntry(docId, file.name, file.size, rawBytes, {
            deferPreflight: deferPreflight || !shouldRunPreflight,
            onPageProgress: options?.onPageProgress
              ? (cur, total) => options.onPageProgress!(docIdx, pdfs.length, cur, total, file.name)
              : undefined
          });
          nextDocs.set(docId, entry);
          nextOrder.push(docId);
          addedDocIds.push(docId);

          for (let i = 0; i < entry.origPages.length; i++) {
            nextPages.push({
              uid: `slot_${uidSeq++}`,
              docId,
              origIdx: i,
              extraRot: 0,
              selected: false,
              edits: [],
              imgEdits: []
            });
          }

          if (ui.autoSaveWorkspace) {
            void saveSourceDocBinary({ id: docId, name: file.name, size: file.size, rawBytes });
          }
        }

        set({
          sourceDocs: nextDocs,
          docOrder: nextOrder,
          pages: nextPages,
          annotations: replace ? [] : get().annotations,
          activeSlotIdx: replace ? 0 : firstAddedSlotIdx < nextPages.length ? firstAddedSlotIdx : get().activeSlotIdx,
          previewSlotIdx: replace
            ? 0
            : Math.min(get().previewSlotIdx, Math.max(0, nextPages.length - 1)),
          lastClickedOrgIdx: replace ? -1 : get().lastClickedOrgIdx,
          undoStack: replace ? [] : get().undoStack,
          redoStack: replace ? [] : get().redoStack,
          bootRestored: true
        });
        scheduleMetaPersist(get);

        if (options?.enterReadMode && nextPages.length) {
          ui.setPillar("read");
          if (ui.autoFocusOnExternalOpen) {
            ui.setReaderFocus(true);
          }
        }

        if (deferPreflight && shouldRunPreflight && addedDocIds.length && ShibaPrepress?.runPrepressPreflight) {
          setTimeout(() => {
            void (async () => {
              for (const docId of addedDocIds) {
                const curEntry = get().sourceDocs.get(docId);
                if (!curEntry || curEntry.preflight) continue;
                try {
                  const pf = await ShibaPrepress.runPrepressPreflight(
                    curEntry.rawBytes,
                    curEntry.pdfJsDoc,
                    curEntry.origPages
                  );
                  const latest = get().sourceDocs.get(docId);
                  if (latest && pf) {
                    const updated = new Map(get().sourceDocs);
                    updated.set(docId, { ...latest, preflight: pf });
                    set({ sourceDocs: updated });
                  }
                } catch {
                  // ignore background preflight errors
                }
              }
            })();
          }, 260);
        }

        if (!silentToast) {
          ui.pushToast(
            ui.lang === "zh"
              ? `已加载 ${pdfs.length} 个文档，共 ${nextPages.length} 页`
              : `Loaded ${pdfs.length} PDF(s), ${nextPages.length} pages total`,
            "success"
          );
        }
      } catch (err: any) {
        ui.pushToast(ui.t("errLoadPdf") + (err?.message || String(err)), "error");
      } finally {
        set({ busy: false, busyLabel: "" });
      }
    },

    openPathsInReaderMode: async (paths, options) => {
      if (!paths.length) return;
      clearRevealTimers();
      const ui = useUiStore.getState();
      const firstFileName = getPathBasename(paths[0]);

      set({
        externalLoading: {
          fileName: firstFileName,
          fileCount: paths.length,
          percent: computeExternalLoadPercent("reading", 0, paths.length),
          stageText: ui.t("extLoadReading"),
          readyToReveal: false,
          targetSlotIdx: 0,
          fadingOut: false
        }
      });

      try {
        const files: File[] = [];
        for (let i = 0; i < paths.length; i++) {
          const chunk = await readLocalPdfPaths([paths[i]]);
          files.push(...chunk);
          set((s) =>
            s.externalLoading
              ? {
                  externalLoading: {
                    ...s.externalLoading,
                    percent: computeExternalLoadPercent("reading", i + 1, paths.length),
                    stageText: ui.t("extLoadReading")
                  }
                }
              : s
          );
        }

        if (!files.length) {
          set({ externalLoading: null, bootRestored: true });
          return;
        }

        const startSlotIdx = options?.replace ? 0 : get().pages.length;

        await get().loadPdfFiles(files, {
          replace: options?.replace ?? false,
          enterReadMode: true,
          silentToast: true,
          deferPreflight: true,
          onPageProgress: (docIdx, totalDocs, pageCur, pageTotal, fileName) => {
            const overallRatio = (docIdx + pageCur / Math.max(1, pageTotal)) / Math.max(1, totalDocs);
            set((s) =>
              s.externalLoading
                ? {
                    externalLoading: {
                      ...s.externalLoading,
                      fileName,
                      percent: computeExternalLoadPercent("parsing", overallRatio, 1),
                      stageText: ui.t("extLoadParsing", { c: pageCur, t: pageTotal })
                    }
                  }
                : s
            );
          }
        });

        const totalLoadedPages = get().pages.length;
        if (!totalLoadedPages) {
          set({ externalLoading: null, bootRestored: true });
          return;
        }

        const targetSlotIdx = Math.max(0, Math.min(totalLoadedPages - 1, startSlotIdx));
        set((s) =>
          s.externalLoading
            ? {
                externalLoading: {
                  ...s.externalLoading,
                  percent: computeExternalLoadPercent("rendering", 1, 1),
                  stageText: ui.t("extLoadRendering"),
                  readyToReveal: true,
                  targetSlotIdx
                }
              }
            : s
        );

        revealFallbackTimer = setTimeout(() => {
          get().notifyReaderPageRendered(targetSlotIdx);
        }, 1200);
      } catch {
        clearRevealTimers();
        set({ externalLoading: null, bootRestored: true });
      }
    },

    notifyReaderPageRendered: (slotIdx) => {
      const cur = get().externalLoading;
      if (!cur || !cur.readyToReveal || cur.fadingOut) return;
      if (slotIdx !== cur.targetSlotIdx) return;

      clearRevealTimers();
      set({
        externalLoading: {
          ...cur,
          percent: computeExternalLoadPercent("done", 1, 1),
          stageText: useUiStore.getState().t("extLoadReady"),
          fadingOut: true
        }
      });
      revealFadeTimer = setTimeout(() => {
        revealFadeTimer = null;
        set({ externalLoading: null });
      }, 220);
    },

    restoreFromStorage: async () => {
      if (get().bootRestored) return;
      try {
        const pendingPaths = await takePendingOpenFiles();
        if (pendingPaths.length) {
          await get().openPathsInReaderMode(pendingPaths, { replace: true });
          return;
        }

        if (!useUiStore.getState().autoSaveWorkspace) {
          set({ bootRestored: true });
          return;
        }

        const { meta, docs } = await loadWorkspaceFull();
        if (!meta || !docs.length) {
          set({ bootRestored: true });
          return;
        }
        const docMap = new Map<string, SourceDocEntry>();
        for (const d of docs) {
          const entry = await parsePdfEntry(d.id, d.name, d.size, d.rawBytes);
          docMap.set(d.id, entry);
        }
        const validOrder = meta.docOrder.filter((id) => docMap.has(id));
        const validPages = (meta.pages as PageSlot[]).filter((p) => docMap.has(p.docId));
        for (const p of validPages) {
          const m = /^slot_(\d+)$/.exec(String(p.uid || ""));
          if (m) uidSeq = Math.max(uidSeq, parseInt(m[1], 10) + 1);
        }
        set({
          sourceDocs: docMap,
          docOrder: validOrder,
          pages: validPages,
          annotations: Array.isArray(meta.annotations) ? meta.annotations : [],
          previewSlotIdx: 0,
          bootRestored: true
        });
      } catch {
        set({ bootRestored: true });
      }
    },

    removeDoc: (docId) => {
      const s = get();
      const removed = s.sourceDocs.get(docId);
      if (!removed) return;
      pushUndoSnapshot();
      const nextDocs = new Map(s.sourceDocs);
      nextDocs.delete(docId);
      destroyPdfJsDoc(removed);
      bitmapCache.purgeByPrefix(`${docId}_`);
      void deleteSourceDocBinary(docId);
      void releasePdfDocFromEngine(docId);

      const nextOrder = s.docOrder.filter((id) => id !== docId);
      const nextPages = s.pages.filter((p) => p.docId !== docId);
      set({
        sourceDocs: nextDocs,
        docOrder: nextOrder,
        pages: nextPages,
        activeSlotIdx: Math.min(s.activeSlotIdx, Math.max(0, nextPages.length - 1)),
        previewSlotIdx: Math.min(s.previewSlotIdx, Math.max(0, nextPages.length - 1))
      });
      if (!nextOrder.length) {
        void clearWorkspaceStorage();
      } else {
        scheduleMetaPersist(get);
      }
    },

    clearAll: () => {
      const s = get();
      s.sourceDocs.forEach((entry, docId) => {
        destroyPdfJsDoc(entry);
        void releasePdfDocFromEngine(docId);
      });
      bitmapCache.clear();
      inFlightPreviewRenders.clear();
      undoAssets.clear();
      if (ShibaImageEdit?.clearImageCache) ShibaImageEdit.clearImageCache();
      void clearWorkspaceStorage();
      set({
        sourceDocs: new Map(),
        docOrder: [],
        pages: [],
        annotations: [],
        activeSlotIdx: 0,
        previewSlotIdx: 0,
        lastClickedOrgIdx: -1,
        undoStack: [],
        redoStack: []
      });
    },

    setActiveSlotIdx: (idx) => {
      const len = get().pages.length;
      if (!len) return;
      set({ activeSlotIdx: Math.max(0, Math.min(len - 1, idx)) });
    },

    setPreviewSlotIdx: (idx) => {
      const len = get().pages.length;
      if (!len) return;
      set({ previewSlotIdx: Math.max(0, Math.min(len - 1, idx)) });
    },

    toggleSelectSlot: (idx, shiftKey = false) => {
      const s = get();
      if (idx < 0 || idx >= s.pages.length) return;
      const next = s.pages.map((p) => ({ ...p }));
      if (shiftKey && s.lastClickedOrgIdx >= 0 && s.lastClickedOrgIdx < next.length) {
        const lo = Math.min(s.lastClickedOrgIdx, idx);
        const hi = Math.max(s.lastClickedOrgIdx, idx);
        const targetVal = !next[idx].selected;
        for (let i = lo; i <= hi; i++) next[i].selected = targetVal;
      } else {
        next[idx].selected = !next[idx].selected;
      }
      set({ pages: next, previewSlotIdx: idx, lastClickedOrgIdx: idx });
    },

    selectAll: () => {
      set((s) => ({ pages: s.pages.map((p) => ({ ...p, selected: true })) }));
    },

    clearSelection: () => {
      set((s) => ({ pages: s.pages.map((p) => ({ ...p, selected: false })) }));
    },

    rotateSlot: (idx) => {
      const s = get();
      if (idx < 0 || idx >= s.pages.length) return;
      pushUndoSnapshot();
      const next = s.pages.map((p, i) => (i === idx ? { ...p, extraRot: (p.extraRot + 90) % 360 } : p));
      set({ pages: next });
      scheduleMetaPersist(get);
    },

    deleteSlot: (idx) => {
      const s = get();
      if (idx < 0 || idx >= s.pages.length) return;
      pushUndoSnapshot();
      const next = s.pages.filter((_, i) => i !== idx);
      set({
        pages: next,
        previewSlotIdx: Math.min(s.previewSlotIdx, Math.max(0, next.length - 1))
      });
      scheduleMetaPersist(get);
    },

    rotateSelected: () => {
      const s = get();
      if (!s.pages.some((p) => p.selected)) return;
      pushUndoSnapshot();
      const next = s.pages.map((p) => (p.selected ? { ...p, extraRot: (p.extraRot + 90) % 360 } : p));
      set({ pages: next });
      scheduleMetaPersist(get);
    },

    deleteSelected: () => {
      const s = get();
      if (!s.pages.some((p) => p.selected)) return;
      pushUndoSnapshot();
      const next = s.pages.filter((p) => !p.selected);
      set({
        pages: next,
        previewSlotIdx: Math.min(s.previewSlotIdx, Math.max(0, next.length - 1))
      });
      scheduleMetaPersist(get);
    },

    reorderSlot: (fromIdx, toIdx) => {
      const s = get();
      if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= s.pages.length || toIdx >= s.pages.length) {
        return;
      }
      pushUndoSnapshot();
      const next = [...s.pages];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      set({ pages: next, previewSlotIdx: toIdx });
      scheduleMetaPersist(get);
    },

    undo: () => {
      const s = get();
      if (!s.undoStack.length) return;
      const curSnap = undoAssets.serializePages(s.pages);
      const prevSnap = s.undoStack[s.undoStack.length - 1];
      const restored = undoAssets.deserializePages<PageSlot[]>(prevSnap).filter((p) => s.sourceDocs.has(p.docId));
      const restoredDocs = Array.from(new Set(restored.map((p) => p.docId)));
      set({
        docOrder: restoredDocs.length ? restoredDocs : s.docOrder,
        pages: restored,
        undoStack: s.undoStack.slice(0, -1),
        redoStack: [...s.redoStack.slice(-24), curSnap],
        previewSlotIdx: Math.min(s.previewSlotIdx, Math.max(0, restored.length - 1))
      });
      scheduleMetaPersist(get);
    },

    redo: () => {
      const s = get();
      if (!s.redoStack.length) return;
      const curSnap = undoAssets.serializePages(s.pages);
      const nextSnap = s.redoStack[s.redoStack.length - 1];
      const restored = undoAssets.deserializePages<PageSlot[]>(nextSnap).filter((p) => s.sourceDocs.has(p.docId));
      const restoredDocs = Array.from(new Set(restored.map((p) => p.docId)));
      set({
        docOrder: restoredDocs.length ? restoredDocs : s.docOrder,
        pages: restored,
        undoStack: [...s.undoStack.slice(-24), curSnap],
        redoStack: s.redoStack.slice(0, -1),
        previewSlotIdx: Math.min(s.previewSlotIdx, Math.max(0, restored.length - 1))
      });
      scheduleMetaPersist(get);
    },

    getSlotPreviewCanvas: async (slotIdx) => {
      const s = get();
      const slot = s.pages[slotIdx];
      if (!slot) return null;
      const docEntry = s.sourceDocs.get(slot.docId);
      if (!docEntry) return null;

      const baseKey = `${slot.docId}_${slot.origIdx}_${slot.extraRot}`;
      const cached = bitmapCache.get(baseKey);
      if (cached && cached.width > 0 && cached.height > 0) {
        return cached;
      }

      const pending = inFlightPreviewRenders.get(baseKey);
      if (pending) {
        return await pending;
      }

      const task = (async () => {
        try {
          const page = await docEntry.pdfJsDoc.getPage(slot.origIdx + 1);
          const totalRot = ((docEntry.origPages[slot.origIdx]?.rot || 0) + slot.extraRot) % 360;
          const vp1 = page.getViewport({ scale: 1, rotation: totalRot });
          const targetScale = Math.min(1080 / Math.max(vp1.width, 1), 1.8);
          const vp = page.getViewport({ scale: targetScale, rotation: totalRot });

          const baseCv = document.createElement("canvas");
          baseCv.width = Math.max(1, Math.round(vp.width));
          baseCv.height = Math.max(1, Math.round(vp.height));
          const ctx = baseCv.getContext("2d")!;
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, baseCv.width, baseCv.height);
          await page.render({ canvasContext: ctx, viewport: vp }).promise;
          bitmapCache.set(baseKey, baseCv);
          return baseCv;
        } finally {
          inFlightPreviewRenders.delete(baseKey);
        }
      })();

      inFlightPreviewRenders.set(baseKey, task);
      return await task;
    },

    buildWorkspacePdfBytes: async (slotsOverride) => {
      const s = get();
      return await buildMergedPdfBytes(s.sourceDocs, slotsOverride || s.pages);
    },

    updateSlotEdits: (slotIdx, patch) => {
      const s = get();
      if (slotIdx < 0 || slotIdx >= s.pages.length) return;
      pushUndoSnapshot();
      const next = s.pages.map((p, i) => (i === slotIdx ? { ...p, ...patch } : p));
      set({ pages: next });
      scheduleMetaPersist(get);
    },

    setAnnotations: (updater) => {
      const s = get();
      const next = typeof updater === "function" ? updater(s.annotations) : updater;
      set({ annotations: next });
      scheduleMetaPersist(get);
    },

    applyProcessedPdfToWorkspace: async (bytes, fileName, toastMsg) => {
      const s = get();
      const ui = useUiStore.getState();
      set({ busy: true, busyLabel: ui.lang === "zh" ? "正在应用到工作区..." : "Applying to workspace..." });
      try {
        if (s.pages.length) pushUndoSnapshot();
        const docId = `doc_${Date.now()}_${uidSeq++}`;
        const entry = await parsePdfEntry(docId, fileName, bytes.byteLength, bytes, {
          deferPreflight: !ui.autoPreflightOnImport
        });

        const nextDocs = new Map(s.sourceDocs);
        nextDocs.set(docId, entry);

        const newPages: PageSlot[] = [];
        for (let i = 0; i < entry.origPages.length; i++) {
          newPages.push({
            uid: `slot_${uidSeq++}`,
            docId,
            origIdx: i,
            extraRot: 0,
            selected: false,
            edits: [],
            imgEdits: []
          });
        }

        if (ui.autoSaveWorkspace) {
          void saveSourceDocBinary({ id: docId, name: fileName, size: bytes.byteLength, rawBytes: bytes });
        }

        set({
          sourceDocs: nextDocs,
          docOrder: [docId],
          pages: newPages,
          activeSlotIdx: 0,
          previewSlotIdx: 0
        });
        scheduleMetaPersist(get);
        if (toastMsg) ui.pushToast(toastMsg, "success");
      } catch (err: any) {
        ui.pushToast(ui.t("errExportPdf") + (err?.message || String(err)), "error");
      } finally {
        set({ busy: false, busyLabel: "" });
      }
    },

    extractSelectedPdf: async () => {
      const s = get();
      const ui = useUiStore.getState();
      const selected = s.pages.filter((p) => p.selected);
      if (!selected.length) return;

      set({ busy: true, busyLabel: ui.lang === "zh" ? "正在导出所选页面..." : "Exporting selected pages..." });
      try {
        const bytes = await buildMergedPdfBytes(s.sourceDocs, selected);
        const firstDoc = s.sourceDocs.get(s.docOrder[0]);
        const stem = (firstDoc?.name || "ShibaPDF").replace(/\.pdf$/i, "");
        await saveBlobToDisk(
          new Blob([bytes as unknown as BlobPart], { type: "application/pdf" }),
          `${stem}_extracted_${selected.length}P.pdf`
        );
        ui.pushToast(
          ui.lang === "zh" ? `已导出 ${selected.length} 页 PDF` : `Exported ${selected.length}-page PDF`,
          "success"
        );
      } catch (err: any) {
        ui.pushToast(ui.t("errExportPdf") + (err?.message || String(err)), "error");
      } finally {
        set({ busy: false, busyLabel: "" });
      }
    },

    exportAllMergedPdf: async () => {
      const s = get();
      const ui = useUiStore.getState();
      if (!s.pages.length) return;

      set({ busy: true, busyLabel: ui.lang === "zh" ? "正在导出合并 PDF..." : "Exporting merged PDF..." });
      try {
        const bytes = await buildMergedPdfBytes(s.sourceDocs, s.pages);
        const firstDoc = s.sourceDocs.get(s.docOrder[0]);
        const stem = (firstDoc?.name || "ShibaPDF").replace(/\.pdf$/i, "");
        const suffix = s.docOrder.length > 1 ? "_merged" : "_edited";
        await saveBlobToDisk(
          new Blob([bytes as unknown as BlobPart], { type: "application/pdf" }),
          `${stem}${suffix}.pdf`
        );
        ui.pushToast(
          ui.lang === "zh" ? `已导出 ${s.pages.length} 页 PDF` : `Exported ${s.pages.length}-page PDF`,
          "success"
        );
      } catch (err: any) {
        ui.pushToast(ui.t("errExportPdf") + (err?.message || String(err)), "error");
      } finally {
        set({ busy: false, busyLabel: "" });
      }
    },

    exportSelectedImages: async (format, dpi) => {
      const s = get();
      const ui = useUiStore.getState();
      const targetFormat = format ?? ui.defaultExportImgFormat;
      const targetDpi = dpi ?? ui.defaultExportImgDpi;
      const selected = s.pages.filter((p) => p.selected);
      if (!selected.length) return;

      set({ busy: true, busyLabel: ui.lang === "zh" ? "正在渲染高清图片..." : "Rendering high-res images..." });
      try {
        const firstDoc = s.sourceDocs.get(s.docOrder[0]);
        const stem = (firstDoc?.name || "ShibaPDF").replace(/\.pdf$/i, "");
        const res = await ShibaConvert.exportSlotsAsImages(s.sourceDocs, selected, stem, targetFormat, targetDpi);
        await saveBlobToDisk(res.blob, res.filename);
        ui.pushToast(
          ui.lang === "zh" ? `已导出 ${res.filename}` : `Exported ${res.filename}`,
          "success"
        );
      } catch (err: any) {
        ui.pushToast(ui.t("errExportPdf") + (err?.message || String(err)), "error");
      } finally {
        set({ busy: false, busyLabel: "" });
      }
    }
  };
});
