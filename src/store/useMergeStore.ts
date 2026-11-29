import { create } from "zustand";
import { pdfjsLib } from "@/core/pdf-runtime";
import { computeMergePlan, mergePdfItems } from "@/core/merge-engine";
import { releaseCanvas } from "@/core/runtime-utils";
import { saveBlobToDisk } from "@/platform/files";
import { useUiStore } from "./useUiStore";
import { useWorkspaceStore } from "./useWorkspaceStore";

const PT_TO_MM = 25.4 / 72.0;

export interface MergeDocItem {
  id: string;
  name: string;
  size: number;
  rawBytes: Uint8Array;
  pageCount: number;
  firstPageMm: { w: number; h: number };
  thumbDataUrl: string | null;
  pageRange: string;
  rotation: number;
  sourceDocId?: string;
}

interface MergeState {
  items: MergeDocItem[];
  outputName: string;
  padDuplexBlank: boolean;
  loading: boolean;
  merging: boolean;
  progress: { cur: number; total: number } | null;

  addFiles: (files: File[]) => Promise<void>;
  importFromWorkspace: () => Promise<void>;
  removeItem: (id: string) => void;
  duplicateItem: (id: string) => void;
  rotateItem: (id: string) => void;
  setItemPageRange: (id: string, range: string) => void;
  moveItem: (fromIdx: number, toIdx: number) => void;
  sortByName: (asc: boolean) => void;
  reverseOrder: () => void;
  clearItems: () => void;
  setOutputName: (name: string) => void;
  setPadDuplexBlank: (val: boolean) => void;
  executeMerge: (mode: "download" | "workspace") => Promise<void>;
}

let mergeUidSeq = 1;

function destroyPdfDocSafe(doc: any) {
  if (doc && typeof doc.destroy === "function") {
    try {
      const p = doc.destroy();
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch {
      // ignore
    }
  }
}

async function renderFirstPageThumb(pdfJsDoc: any): Promise<{
  wMm: number;
  hMm: number;
  thumbDataUrl: string | null;
}> {
  const page = await pdfJsDoc.getPage(1);
  const vp1 = page.getViewport({ scale: 1 });
  const wMm = vp1.width * PT_TO_MM;
  const hMm = vp1.height * PT_TO_MM;

  let thumbDataUrl: string | null = null;
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    try {
      const scale = Math.min(180 / Math.max(vp1.width, 1), 1.5);
      const vp = page.getViewport({ scale });
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        thumbDataUrl = canvas.toDataURL("image/jpeg", 0.82);
      }
    } catch {
      thumbDataUrl = null;
    } finally {
      releaseCanvas(canvas);
    }
  }

  return { wMm, hMm, thumbDataUrl };
}

async function parseMergeDocFromBytes(
  name: string,
  size: number,
  rawBytes: Uint8Array,
  sourceDocId?: string
): Promise<MergeDocItem> {
  // Slice rawBytes so PDF.js worker transfer never detaches the source buffer
  const pdfJsDoc = await pdfjsLib.getDocument({ data: rawBytes.slice() }).promise;
  try {
    const pageCount = pdfJsDoc.numPages || 0;
    const { wMm, hMm, thumbDataUrl } =
      pageCount > 0
        ? await renderFirstPageThumb(pdfJsDoc)
        : { wMm: 210, hMm: 297, thumbDataUrl: null };
    return {
      id: `merge_${Date.now()}_${mergeUidSeq++}`,
      name,
      size,
      rawBytes,
      pageCount,
      firstPageMm: { w: wMm, h: hMm },
      thumbDataUrl,
      pageRange: "",
      rotation: 0,
      sourceDocId
    };
  } finally {
    destroyPdfDocSafe(pdfJsDoc);
  }
}

export const useMergeStore = create<MergeState>((set, get) => ({
  items: [],
  outputName: "",
  padDuplexBlank: false,
  loading: false,
  merging: false,
  progress: null,

  addFiles: async (files) => {
    const pdfs = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf");
    if (!pdfs.length) return;

    const ui = useUiStore.getState();
    set({ loading: true });
    try {
      const added: MergeDocItem[] = [];
      for (const file of pdfs) {
        const rawBytes = new Uint8Array(await file.arrayBuffer());
        const item = await parseMergeDocFromBytes(file.name, file.size, rawBytes);
        added.push(item);
      }
      set((s) => ({ items: [...s.items, ...added] }));
      ui.pushToast(
        ui.lang === "zh"
          ? `已添加 ${added.length} 份 PDF 到合并列表`
          : `Added ${added.length} PDF(s) to merge list`,
        "success"
      );
    } catch (err: any) {
      ui.pushToast(ui.t("errLoadPdf") + (err?.message || String(err)), "error");
    } finally {
      set({ loading: false });
    }
  },

  importFromWorkspace: async () => {
    const ui = useUiStore.getState();
    const ws = useWorkspaceStore.getState();
    if (!ws.docOrder.length) return;

    const existingIds = new Set(get().items.map((it) => it.sourceDocId).filter(Boolean));
    const missingDocIds = ws.docOrder.filter((id) => ws.sourceDocs.has(id) && !existingIds.has(id));
    if (!missingDocIds.length) {
      ui.pushToast(
        ui.lang === "zh" ? "工作区文档已全部在合并列表中" : "All workspace documents are already in the merge list",
        "info"
      );
      return;
    }

    set({ loading: true });
    try {
      const imported: MergeDocItem[] = [];
      for (const docId of missingDocIds) {
        const doc = ws.sourceDocs.get(docId);
        if (!doc) continue;
        const { wMm, hMm, thumbDataUrl } = doc.origPages.length
          ? await renderFirstPageThumb(doc.pdfJsDoc)
          : { wMm: 210, hMm: 297, thumbDataUrl: null };
        imported.push({
          id: `merge_${Date.now()}_${mergeUidSeq++}`,
          name: doc.name,
          size: doc.size,
          rawBytes: doc.rawBytes,
          pageCount: doc.origPages.length,
          firstPageMm: { w: wMm, h: hMm },
          thumbDataUrl,
          pageRange: "",
          rotation: 0,
          sourceDocId: doc.id
        });
      }
      set((s) => ({ items: [...s.items, ...imported] }));
      ui.pushToast(
        ui.lang === "zh"
          ? `已从工作区导入 ${imported.length} 份文档`
          : `Imported ${imported.length} document(s) from workspace`,
        "success"
      );
    } catch (err: any) {
      ui.pushToast(ui.t("errLoadPdf") + (err?.message || String(err)), "error");
    } finally {
      set({ loading: false });
    }
  },

  removeItem: (id) =>
    set((s) => ({
      items: s.items.filter((it) => it.id !== id)
    })),

  duplicateItem: (id) =>
    set((s) => {
      const idx = s.items.findIndex((it) => it.id === id);
      if (idx < 0) return s;
      const src = s.items[idx];
      const clone: MergeDocItem = {
        ...src,
        id: `merge_${Date.now()}_${mergeUidSeq++}`
      };
      const next = [...s.items];
      next.splice(idx + 1, 0, clone);
      return { items: next };
    }),

  rotateItem: (id) =>
    set((s) => ({
      items: s.items.map((it) => (it.id === id ? { ...it, rotation: (it.rotation + 90) % 360 } : it))
    })),

  setItemPageRange: (id, range) =>
    set((s) => ({
      items: s.items.map((it) => (it.id === id ? { ...it, pageRange: range } : it))
    })),

  moveItem: (fromIdx, toIdx) =>
    set((s) => {
      if (
        fromIdx === toIdx ||
        fromIdx < 0 ||
        toIdx < 0 ||
        fromIdx >= s.items.length ||
        toIdx >= s.items.length
      ) {
        return s;
      }
      const next = [...s.items];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return { items: next };
    }),

  sortByName: (asc) =>
    set((s) => {
      const next = [...s.items].sort((a, b) => {
        const cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
        return asc ? cmp : -cmp;
      });
      return { items: next };
    }),

  reverseOrder: () =>
    set((s) => ({
      items: [...s.items].reverse()
    })),

  clearItems: () => set({ items: [], progress: null }),

  setOutputName: (outputName) => set({ outputName }),

  setPadDuplexBlank: (padDuplexBlank) => set({ padDuplexBlank }),

  executeMerge: async (mode) => {
    const s = get();
    const ui = useUiStore.getState();
    if (!s.items.length || s.merging) return;

    const plan = computeMergePlan(s.items, s.padDuplexBlank);
    if (!plan.valid) {
      ui.pushToast(
        ui.lang === "zh"
          ? "部分文档的页码范围无效，请修正后再合并"
          : "Some documents have invalid page ranges. Please fix them first.",
        "error"
      );
      return;
    }

    set({ merging: true, progress: { cur: 0, total: plan.totalSourcePages } });
    try {
      const result = await mergePdfItems(s.items, {
        padDuplexBlank: s.padDuplexBlank,
        onProgress: (cur, total) => set({ progress: { cur, total } })
      });

      const firstStem = (s.items[0]?.name || "ShibaPDF").replace(/\.pdf$/i, "");
      const rawName = s.outputName.trim() || `${firstStem}_merged.pdf`;
      const finalName = /\.pdf$/i.test(rawName) ? rawName : `${rawName}.pdf`;

      if (mode === "download") {
        const saved = await saveBlobToDisk(
          new Blob([result.bytes as unknown as BlobPart], { type: "application/pdf" }),
          finalName
        );
        if (saved) {
          ui.pushToast(
            ui.lang === "zh"
              ? `已合并导出 ${finalName}（共 ${result.totalPages} 页）`
              : `Merged & exported ${finalName} (${result.totalPages} pages)`,
            "success"
          );
        }
      } else {
        const msg =
          ui.lang === "zh"
            ? `已合并 ${s.items.length} 份文档（共 ${result.totalPages} 页）并载入工作区`
            : `Merged ${s.items.length} PDF(s) (${result.totalPages} pages) into workspace`;
        await useWorkspaceStore.getState().applyProcessedPdfToWorkspace(result.bytes, finalName, msg);
        ui.setPagesSub("organize");
      }
    } catch (err: any) {
      ui.pushToast(ui.t("errExportPdf") + (err?.message || String(err)), "error");
    } finally {
      set({ merging: false, progress: null });
    }
  }
}));
