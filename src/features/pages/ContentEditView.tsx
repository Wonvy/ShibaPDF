import React, { useEffect, useRef, useState } from "react";
import {
  AlignCenter,
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalDistributeCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalDistributeCenter,
  Bold,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FlipHorizontal,
  FlipVertical,
  ImagePlus,
  Info,
  Italic,
  Minus,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Redo2,
  RefreshCw,
  Replace,
  RotateCw,
  Strikethrough,
  Trash2,
  Type,
  Underline,
  Undo2,
  X
} from "lucide-react";
import { PDFLib, pdfjsLib } from "@/core/pdf-runtime";
import { ShibaEditProps, ShibaImageEdit, ShibaPrepress } from "@/core/engines";
import {
  ensureNativeFontFaceLoaded,
  exportVectorEditedPdf,
  extractNativePageText,
  getPdfEngineInfo,
  listNativeFonts,
  matchNativeFont,
  NativeFontEntry,
  PdfColor,
  registerPdfDocInEngine,
  releasePdfDocFromEngine,
  renderNativePagePreview,
  stripPageTextForPreview,
  TextOpRef,
  VectorPageEdits,
  VectorTextItem
} from "@/core/native-pdf-edit";
import { buildEditableTextBlocks, EditableTextBlock, nativeRunsToEditableBlocks } from "@/core/text-layout";
import { isTauriDesktop, openFilesWithPicker, saveBlobToDisk } from "@/platform/files";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";

const MM_TO_PT = 72.0 / 25.4;
const PT_TO_MM = 25.4 / 72.0;

async function pngBytesToCanvas(pngBytes: Uint8Array): Promise<HTMLCanvasElement> {
  const copy = new Uint8Array(pngBytes.byteLength);
  copy.set(pngBytes);
  const blob = new Blob([copy], { type: "image/png" });
  const canvas = document.createElement("canvas");

  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob);
    try {
      canvas.width = Math.max(1, bitmap.width);
      canvas.height = Math.max(1, bitmap.height);
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0);
      return canvas;
    } finally {
      bitmap.close();
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Failed to decode PDFium PNG preview"));
      el.src = url;
    });
    canvas.width = Math.max(1, img.naturalWidth || img.width);
    canvas.height = Math.max(1, img.naturalHeight || img.height);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

interface TextEditItem {
  id: string;
  origSpanId?: string;
  u: number;
  v: number;
  baselineV?: number | null;
  text: string;
  fontPt: number;
  fontFamily?: string;
  origFontName?: string;
  fontKey?: string;
  fontWeight?: number;
  nativeFaceId?: string;
  nativeCssFamily?: string;
  ascent?: number;
  color: string;
  fillColor?: PdfColor;
  bold: boolean;
  italic: boolean;
  underline?: boolean;
  strike?: boolean;
  textAlign?: "left" | "center" | "right" | "justify";
  lineHeight?: number;
  letterSpacing?: number;
  opacity?: number;
  boxWidthU?: number;
  maskBg: boolean;
  bgColor: string;
  origRect?: { u: number; v: number; uw: number; vh: number };
  opRefs?: TextOpRef[];
  modified?: boolean;
  isDeleted?: boolean;
  isStrippedNative?: boolean;
  isMultiLine?: boolean;
}

interface ImageEditItem {
  id: string;
  origId?: string;
  xObjKey?: string;
  origRect?: { u: number; v: number; uw: number; vh: number };
  u: number;
  v: number;
  uw: number;
  vh: number;
  fitMode: "cover" | "contain" | "fill";
  flipX?: boolean;
  flipY?: boolean;
  dataUrl: string;
  hasAlpha?: boolean;
}

interface OrigImageBox {
  id: string;
  xObjKey: string;
  u: number;
  v: number;
  uw: number;
  vh: number;
}

const DEFAULT_FONTS = [
  '-apple-system, "PingFang SC", "Microsoft YaHei", sans-serif',
  '"Microsoft YaHei", "PingFang SC", sans-serif',
  '"SimSun", "Songti SC", serif',
  '"SimHei", "Heiti SC", sans-serif',
  '"KaiTi", "Kaiti SC", serif',
  'Georgia, "Times New Roman", serif',
  '"Courier New", monospace'
];

const QUICK_SIZES = [9, 10.5, 12, 14, 18, 24, 36];
const QUICK_SWATCHES = ["#000000", "#181817", "#dc2626", "#2563eb", "#15803d", "#d97706", "#ffffff"];

const cssBaselinePxCache = new Map<string, number>();
let baselineProbeWrap: HTMLDivElement | null = null;
let baselineProbeTextNode: Text | null = null;
let baselineProbeStrut: HTMLSpanElement | null = null;

function measureCssBaselinePx(
  fontStack: string,
  bold: boolean,
  italic: boolean,
  lineHeight: number,
  sampleText: string,
  fontPx: number
): number {
  const px = Math.max(4, fontPx || 16);
  const lh = typeof lineHeight === "number" && lineHeight >= 0.8 ? lineHeight : 1.08;
  if (typeof document === "undefined" || !document.body) return px * 0.86;

  const firstLine = String(sampleText || "").split("\n")[0] || "";
  const hasNonAscii = /[^\x00-\x7F]/.test(firstLine);
  const isEmb = fontStack.includes("ShibaPdfEmb_") || fontStack.includes("ShibaNative_");
  const sampleKey = isEmb ? firstLine.slice(0, 6) : hasNonAscii ? "cjk" : "asc";
  const cacheKey = `${fontStack}|${bold ? 700 : 400}|${italic ? 1 : 0}|${lh.toFixed(3)}|${px.toFixed(2)}|${sampleKey}`;
  const cached = cssBaselinePxCache.get(cacheKey);
  if (cached !== undefined) return cached;

  if (!baselineProbeWrap) {
    baselineProbeWrap = document.createElement("div");
    baselineProbeWrap.style.cssText =
      "position:fixed;left:-9999px;top:-9999px;visibility:hidden;pointer-events:none;padding:0;margin:0;border:none;white-space:pre;";
    baselineProbeTextNode = document.createTextNode("Hg");
    baselineProbeStrut = document.createElement("span");
    baselineProbeStrut.style.cssText =
      "display:inline-block;width:0;height:0;margin:0;padding:0;border:0;overflow:hidden;vertical-align:baseline;";
    baselineProbeWrap.appendChild(baselineProbeTextNode);
    baselineProbeWrap.appendChild(baselineProbeStrut);
    document.body.appendChild(baselineProbeWrap);
  }

  if (baselineProbeTextNode) {
    baselineProbeTextNode.nodeValue = isEmb ? firstLine.slice(0, 12) || "Hg" : hasNonAscii ? "Hg中" : "Hg";
  }
  baselineProbeWrap.style.fontFamily = fontStack;
  baselineProbeWrap.style.fontSize = `${px}px`;
  baselineProbeWrap.style.fontWeight = bold ? "700" : "400";
  baselineProbeWrap.style.fontStyle = italic ? "italic" : "normal";
  baselineProbeWrap.style.lineHeight = String(lh);

  const wrapRect = baselineProbeWrap.getBoundingClientRect();
  const strutRect = baselineProbeStrut!.getBoundingClientRect();
  const offsetPx = strutRect.top - wrapRect.top;
  const safeOffset = offsetPx > px * 0.35 && offsetPx < px * 1.55 ? offsetPx : px * 0.86;
  if (cssBaselinePxCache.size > 600) cssBaselinePxCache.clear();
  cssBaselinePxCache.set(cacheKey, safeOffset);
  return safeOffset;
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    "#" +
    [clamp(r), clamp(g), clamp(b)]
      .map((n) => n.toString(16).padStart(2, "0"))
      .join("")
  );
}

function sampleColorsAroundRect(
  canvas: HTMLCanvasElement | null,
  rect: { u: number; v: number; uw: number; vh: number }
): { fg: string; bg: string } {
  if (!canvas || canvas.width <= 4 || canvas.height <= 4) {
    return { fg: "#181817", bg: "#ffffff" };
  }
  try {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return { fg: "#181817", bg: "#ffffff" };
    const x = Math.max(0, Math.floor(rect.u * canvas.width));
    const y = Math.max(0, Math.floor(rect.v * canvas.height));
    const w = Math.max(2, Math.min(canvas.width - x, Math.ceil(rect.uw * canvas.width)));
    const h = Math.max(2, Math.min(canvas.height - y, Math.ceil(rect.vh * canvas.height)));

    const bgPts: Array<[number, number, number]> = [];
    const samplePt = (px: number, py: number) => {
      const sx = Math.max(0, Math.min(canvas.width - 1, px));
      const sy = Math.max(0, Math.min(canvas.height - 1, py));
      const d = ctx.getImageData(sx, sy, 1, 1).data;
      bgPts.push([d[0], d[1], d[2]]);
    };
    samplePt(x - 2, y - 2);
    samplePt(x + w + 2, y - 2);
    samplePt(x - 2, y + h + 2);
    samplePt(x + w + 2, y + h + 2);
    samplePt(x + w / 2, y - 2);
    samplePt(x + w / 2, y + h + 2);

    let br = 0;
    let bg = 0;
    let bb = 0;
    for (const [r, g, b] of bgPts) {
      br += r;
      bg += g;
      bb += b;
    }
    br /= bgPts.length;
    bg /= bgPts.length;
    bb /= bgPts.length;
    const bgHex = rgbToHex(br, bg, bb);

    const block = ctx.getImageData(x, y, w, h).data;
    let maxDist = -1;
    for (let i = 0; i < block.length; i += 4) {
      const dist = Math.abs(block[i] - br) + Math.abs(block[i + 1] - bg) + Math.abs(block[i + 2] - bb);
      if (dist > maxDist) maxDist = dist;
    }
    if (maxDist <= 45) return { fg: "#231f20", bg: bgHex };

    const thresh = maxDist * 0.58;
    const inkSamples: Array<{ dist: number; r: number; g: number; b: number }> = [];
    for (let i = 0; i < block.length; i += 4) {
      const r = block[i];
      const g = block[i + 1];
      const b = block[i + 2];
      const dist = Math.abs(r - br) + Math.abs(g - bg) + Math.abs(b - bb);
      if (dist >= thresh) inkSamples.push({ dist, r, g, b });
    }
    inkSamples.sort((a, b) => a.dist - b.dist);
    const pick = inkSamples[Math.min(inkSamples.length - 1, Math.floor(inkSamples.length * 0.75))];
    return { fg: pick ? rgbToHex(pick.r, pick.g, pick.b) : "#181817", bg: bgHex };
  } catch {
    return { fg: "#181817", bg: "#ffffff" };
  }
}

function resolveEditFontStack(ed: Partial<TextEditItem>): string {
  const parts: string[] = [];
  if (ed.nativeCssFamily) {
    parts.push(`"${ed.nativeCssFamily}"`);
  }
  if (ed.fontKey && ShibaPrepress?.getCssFontStack) {
    const pre = ShibaPrepress.getCssFontStack(ed.fontKey);
    if (pre) parts.push(pre);
  }
  if (ed.fontFamily) {
    parts.push(ed.fontFamily);
  }
  if (!parts.length) {
    parts.push(DEFAULT_FONTS[0]);
  }
  return parts.join(", ");
}

async function extractOriginalImageBoxes(pdfJsDoc: any, pageOneBased: number): Promise<OrigImageBox[]> {
  try {
    const pg = await pdfJsDoc.getPage(pageOneBased);
    const vp = pg.getViewport({ scale: 1 });
    const opList = await pg.getOperatorList();
    const OPS = pdfjsLib.OPS;
    const stack: number[][] = [];
    let ctm = [1, 0, 0, 1, 0, 0];
    const boxes: OrigImageBox[] = [];

    const mul = (m1: number[], m2: number[]) => [
      m1[0] * m2[0] + m1[2] * m2[1],
      m1[1] * m2[0] + m1[3] * m2[1],
      m1[0] * m2[2] + m1[2] * m2[3],
      m1[1] * m2[2] + m1[3] * m2[3],
      m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
      m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
    ];

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];
      if (fn === OPS.save) {
        stack.push([...ctm]);
      } else if (fn === OPS.restore) {
        if (stack.length) ctm = stack.pop()!;
      } else if (fn === OPS.transform && args && args.length >= 6) {
        ctm = mul(ctm, args);
      } else if (fn === OPS.paintImageXObject || fn === (OPS as any).paintJpegXObject) {
        const m = mul(vp.transform, ctm);
        const pts = [
          [m[4], m[5]],
          [m[0] + m[4], m[1] + m[5]],
          [m[2] + m[4], m[3] + m[5]],
          [m[0] + m[2] + m[4], m[1] + m[3] + m[5]]
        ];
        const xs = pts.map((p) => p[0]);
        const ys = pts.map((p) => p[1]);
        const minX = Math.max(0, Math.min(...xs));
        const maxX = Math.min(vp.width, Math.max(...xs));
        const minY = Math.max(0, Math.min(...ys));
        const maxY = Math.min(vp.height, Math.max(...ys));
        const uw = (maxX - minX) / Math.max(1, vp.width);
        const vh = (maxY - minY) / Math.max(1, vp.height);
        if (uw >= 0.03 && vh >= 0.03) {
          boxes.push({
            id: `origImg_${pageOneBased}_${i}`,
            xObjKey: String(args?.[0] || ""),
            u: minX / Math.max(1, vp.width),
            v: minY / Math.max(1, vp.height),
            uw,
            vh
          });
        }
      }
    }
    return boxes;
  } catch {
    return [];
  }
}

export function ContentEditView() {
  const { lang, rightWidth, setRightWidth, pushToast, t, openFlipbook, setInfoModalOpen, setRightStatus } =
    useUiStore();
  const {
    pages,
    sourceDocs,
    docOrder,
    activeSlotIdx,
    setActiveSlotIdx,
    undoStack,
    redoStack,
    undo,
    redo,
    rotateSlot,
    deleteSlot,
    getSlotPreviewCanvas,
    updateSlotEdits,
    buildWorkspacePdfBytes
  } = useWorkspaceStore();

  const [zoom, setZoom] = useState(1.0);
  const [stageViewportW, setStageViewportW] = useState(620);
  const [propsOpen, setPropsOpen] = useState(true);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const [textSpans, setTextSpans] = useState<EditableTextBlock[]>([]);
  const [layoutMode, setLayoutMode] = useState<"paragraph" | "line">("paragraph");
  const [origImages, setOrigImages] = useState<OrigImageBox[]>([]);
  const [nativeFonts, setNativeFonts] = useState<NativeFontEntry[]>([]);
  const [matchedFontsByOrig, setMatchedFontsByOrig] = useState<
    Record<string, { faceId: string; cssFamily: string; family: string; matchKind: string }>
  >({});
  const [sysFonts, setSysFonts] = useState<string[]>([]);
  const [placingNewText, setPlacingNewText] = useState(false);
  const [marqueeBox, setMarqueeBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [cleanBgVersion, setCleanBgVersion] = useState(0);
  const [pdfiumReady, setPdfiumReady] = useState(false);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const inlineEditorRef = useRef<HTMLDivElement | null>(null);
  const suppressNextStageClickRef = useRef(false);
  const strippedBgCacheRef = useRef<Map<string, { canvas: HTMLCanvasElement; strippedCount: number }>>(new Map());
  const dragRef = useRef<{
    kind: "text" | "img" | "resize-img" | "resize-text";
    id: string;
    startX: number;
    startY: number;
    origU: number;
    origV: number;
    origUw?: number;
    origVh?: number;
  } | null>(null);

  const safeIdx = Math.min(activeSlotIdx, Math.max(0, pages.length - 1));
  const slot = pages[safeIdx];
  const edits: TextEditItem[] = (slot?.edits as TextEditItem[]) || [];
  const visibleEdits = edits.filter((e) => !e.isDeleted);
  const imgEdits: ImageEditItem[] = (slot?.imgEdits as ImageEditItem[]) || [];
  const primarySelectedId = selectedIds[selectedIds.length - 1] || null;
  const selectedText = visibleEdits.find((e) => e.id === primarySelectedId) || null;
  const selectedImg = imgEdits.find((e) => e.id === primarySelectedId) || null;

  const { pageWPt, pageHPt } = (() => {
    if (!slot) return { pageWPt: 595, pageHPt: 842 };
    const orig = sourceDocs.get(slot.docId)?.origPages[slot.origIdx];
    if (!orig) return { pageWPt: 595, pageHPt: 842 };
    const isRot90 = ((orig.rot + slot.extraRot) % 180) !== 0;
    return {
      pageWPt: Math.max(72, isRot90 ? orig.hPt : orig.wPt),
      pageHPt: Math.max(72, isRot90 ? orig.wPt : orig.hPt)
    };
  })();
  const stageCssW = Math.round(Math.min(720, Math.max(360, stageViewportW - 64)) * zoom);
  const stageCssH = Math.max(1, Math.round((stageCssW / Math.max(1, pageWPt)) * pageHPt));
  const isDesktopEngine = isTauriDesktop();

  useEffect(() => {
    const el = viewportRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const updateW = () => {
      const w = el.clientWidth;
      if (w > 0) setStageViewportW(w);
    };
    updateW();
    const ro = new ResizeObserver(updateW);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Load OS fonts automatically on Desktop (zero prompt), or auto-init granted Web Local Fonts
  useEffect(() => {
    let cancelled = false;
    if (isDesktopEngine) {
      void getPdfEngineInfo()
        .then((info) => {
          if (!cancelled) {
            setPdfiumReady(info.backend === "pdfium" && info.available);
          }
        })
        .catch(() => {});
      void listNativeFonts().then((list) => {
        if (!cancelled && list.length) {
          setNativeFonts(list);
        }
      });
    } else if (typeof (window as any).queryLocalFonts === "function" && navigator.permissions?.query) {
      void navigator.permissions
        .query({ name: "local-fonts" as PermissionName })
        .then(async (status) => {
          if (status.state === "granted" && !cancelled) {
            const list = await (window as any).queryLocalFonts();
            if (ShibaPrepress?.indexSystemFontData) {
              ShibaPrepress.indexSystemFontData(list);
            }
            const families = Array.from(new Set<string>(list.map((f: any) => String(f.family || "")).filter(Boolean))).sort();
            if (!cancelled) setSysFonts(families);
          }
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [isDesktopEngine]);

  // Ensure any existing edits referencing a nativeFaceId have their FontFace loaded
  useEffect(() => {
    if (!isDesktopEngine) return;
    const faceIds = Array.from(
      new Set(visibleEdits.map((e) => e.nativeFaceId).filter((id): id is string => Boolean(id)))
    );
    if (!faceIds.length) return;
    void Promise.all(faceIds.map((fid) => ensureNativeFontFaceLoaded(fid)));
  }, [isDesktopEngine, visibleEdits]);

  // Sync Right Status Bar
  useEffect(() => {
    if (!slot) return;
    const wMm = Math.round(pageWPt * PT_TO_MM);
    const hMm = Math.round(pageHPt * PT_TO_MM);
    let mainMsg =
      lang === "zh"
        ? `点击画布任意原有文字即可原位直编（本页检出 ${textSpans.length} 处${layoutMode === "paragraph" ? "段落" : "文本行"}） · 支持拖入图片原位替换`
        : `Click any PDF text on canvas to edit in-place (${textSpans.length} ${layoutMode === "paragraph" ? "blocks" : "lines"}) · Drop image to replace`;
    if (editingTextId && selectedText) {
      mainMsg =
        lang === "zh"
          ? `原位直编 (${Math.round(selectedText.fontPt)}pt${selectedText.isStrippedNative ? " · 内容流无损" : ""}) · 点空白处完成或按 Esc 退出`
          : `Editing text (${Math.round(selectedText.fontPt)}pt${selectedText.isStrippedNative ? " · Native Stream" : ""}) · Click outside or Esc to finish`;
    } else if (selectedText) {
      mainMsg =
        lang === "zh"
          ? `已选中文字 (${Math.round(selectedText.fontPt)}pt) · 双击直接编辑或使用右侧属性检查器排版`
          : `Selected text (${Math.round(selectedText.fontPt)}pt) · Double-click to edit or use inspector`;
    } else if (selectedImg) {
      mainMsg =
        lang === "zh"
          ? `已选中图片 · 拖拽四角缩放或使用右侧检查器切换裁切适应模式`
          : `Selected image · Drag corner to resize or adjust fit mode in inspector`;
    }
    setRightStatus({
      badge: t("navSubEdit"),
      badgeKind: "default",
      main: mainMsg,
      meta: `P${safeIdx + 1}/${pages.length} · ${wMm}×${hMm}mm · ${Math.round(zoom * 100)}%`
    });
  }, [slot, safeIdx, pages.length, pageWPt, pageHPt, zoom, textSpans.length, layoutMode, editingTextId, selectedText, selectedImg, lang, t, setRightStatus]);

  // Populate & focus inline contentEditable once when entering edit mode
  useEffect(() => {
    if (!editingTextId || !inlineEditorRef.current) return;
    const el = inlineEditorRef.current;
    const cur = edits.find((item) => item.id === editingTextId);
    if (cur && el.innerText !== cur.text) {
      el.innerText = cur.text;
    }
    el.focus();
    try {
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    } catch {
      // ignore
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingTextId]);

  useEffect(() => {
    setEditingTextId(null);
  }, [safeIdx]);

  // Stable signatures of natively stripped operators (decoupled from text edits so typing never cancels render)
  const buildStrippedTargetsKey = (
    list: Array<{ op_refs: TextOpRef[]; fallback_rect: { u: number; v: number; uw: number; vh: number } | null }>
  ) =>
    list
      .map((t) =>
        t.op_refs.length
          ? t.op_refs.map((r) => `${r.stream_key}:${r.op_index}`).join(",")
          : t.fallback_rect
            ? `rect:${t.fallback_rect.u.toFixed(4)},${t.fallback_rect.v.toFixed(4)},${t.fallback_rect.uw.toFixed(4)},${t.fallback_rect.vh.toFixed(4)}`
            : ""
      )
      .filter(Boolean)
      .join("|");

  const activeStrippedTargets = edits
    .filter((ed) => (ed.modified || ed.isDeleted) && ((ed.opRefs && ed.opRefs.length > 0) || ed.isStrippedNative))
    .map((ed) => ({
      op_refs: ed.opRefs || [],
      fallback_rect: ed.origRect || null
    }));
  const activeStrippedKey = buildStrippedTargetsKey(activeStrippedTargets);

  const prewarmTargets = (() => {
    const base = [...activeStrippedTargets];
    if (editingTextId) {
      const activeEd = edits.find((ed) => ed.id === editingTextId);
      if (
        activeEd &&
        activeEd.modified === false &&
        !activeEd.isDeleted &&
        ((activeEd.opRefs && activeEd.opRefs.length > 0) || activeEd.isStrippedNative)
      ) {
        base.push({
          op_refs: activeEd.opRefs || [],
          fallback_rect: activeEd.origRect || null
        });
      }
    }
    return base;
  })();
  const prewarmKey = buildStrippedTargetsKey(prewarmTargets);

  const engineKey = pdfiumReady ? "pdfium" : "lopdf";
  const basePdfiumCacheKey =
    pdfiumReady && slot ? `${slot.docId}_${slot.origIdx}_${slot.extraRot}_pdfium_base` : "";
  const activeCleanCacheKey =
    slot && activeStrippedKey ? `${slot.docId}_${slot.origIdx}_${slot.extraRot}_${engineKey}_${activeStrippedKey}` : "";
  const activeCleanEntry =
    isDesktopEngine && activeCleanCacheKey ? strippedBgCacheRef.current.get(activeCleanCacheKey) : undefined;
  const hasVerifiedCleanBg = Boolean(activeCleanEntry && activeCleanEntry.strippedCount > 0);

  // Dedicated stripped-background renderer & pre-warmer (never re-runs on keystrokes)
  useEffect(() => {
    if (!isDesktopEngine || !slot) return;
    const doc = sourceDocs.get(slot.docId);
    if (!doc) return;
    let cancelled = false;
    const targetWidthPx = Math.max(480, Math.min(1080, Math.round(pageWPt * 1.8)));

    const ensureBasePdfiumRendered = async () => {
      if (!pdfiumReady || !basePdfiumCacheKey) return;
      if (strippedBgCacheRef.current.has(basePdfiumCacheKey)) return;

      const ok = await registerPdfDocInEngine(doc.id, doc.rawBytes);
      if (!ok || cancelled) return;

      const res = await renderNativePagePreview(doc.id, slot.origIdx, slot.extraRot, targetWidthPx, []);
      if (!res || cancelled) return;

      try {
        const canvas = await pngBytesToCanvas(res.pngBytes);
        if (cancelled) return;
        if (strippedBgCacheRef.current.size > 24) {
          strippedBgCacheRef.current.clear();
        }
        strippedBgCacheRef.current.set(basePdfiumCacheKey, {
          canvas,
          strippedCount: 0
        });
        setCleanBgVersion((v) => v + 1);
      } catch (err) {
        console.warn("[ShibaPDF] PDFium base PNG decode failed:", err);
      }
    };

    const renderAndCache = async (
      key: string,
      targets: Array<{ op_refs: TextOpRef[]; fallback_rect: { u: number; v: number; uw: number; vh: number } | null }>
    ) => {
      if (!key || !targets.length) return;
      const cacheKey = `${slot.docId}_${slot.origIdx}_${slot.extraRot}_${engineKey}_${key}`;
      if (strippedBgCacheRef.current.has(cacheKey)) return;

      const ok = await registerPdfDocInEngine(doc.id, doc.rawBytes);
      if (!ok || cancelled) return;

      if (pdfiumReady) {
        const pngRes = await renderNativePagePreview(doc.id, slot.origIdx, slot.extraRot, targetWidthPx, targets);
        if (cancelled) return;
        if (pngRes) {
          try {
            const canvas = await pngBytesToCanvas(pngRes.pngBytes);
            if (cancelled) return;
            if (strippedBgCacheRef.current.size > 24) {
              strippedBgCacheRef.current.clear();
            }
            strippedBgCacheRef.current.set(cacheKey, {
              canvas,
              strippedCount: pngRes.strippedCount
            });
            setCleanBgVersion((v) => v + 1);
            return;
          } catch (err) {
            console.warn("[ShibaPDF] PDFium stripped PNG decode failed:", err);
          }
        }
      }

      const stripped = await stripPageTextForPreview(doc.id, slot.origIdx, targets);
      if (!stripped || cancelled) return;

      let tempPdfDoc: any = null;
      try {
        tempPdfDoc = await pdfjsLib.getDocument({ data: stripped.bytes.slice() }).promise;
        if (cancelled) return;
        const pg = await tempPdfDoc.getPage(slot.origIdx + 1);
        const totalRot = ((doc.origPages[slot.origIdx]?.rot || 0) + slot.extraRot) % 360;
        const vp1 = pg.getViewport({ scale: 1, rotation: totalRot });
        const targetScale = Math.min(1080 / Math.max(vp1.width, 1), 1.8);
        const vp = pg.getViewport({ scale: targetScale, rotation: totalRot });
        const off = document.createElement("canvas");
        off.width = Math.max(1, Math.round(vp.width));
        off.height = Math.max(1, Math.round(vp.height));
        const octx = off.getContext("2d")!;
        octx.fillStyle = "#ffffff";
        octx.fillRect(0, 0, off.width, off.height);
        await pg.render({ canvasContext: octx, viewport: vp }).promise;
        if (cancelled) return;
        if (strippedBgCacheRef.current.size > 24) {
          strippedBgCacheRef.current.clear();
        }
        strippedBgCacheRef.current.set(cacheKey, {
          canvas: off,
          strippedCount: stripped.strippedCount
        });
        setCleanBgVersion((v) => v + 1);
      } catch (err) {
        console.warn("[ShibaPDF] Stripped preview render failed:", err);
      } finally {
        if (tempPdfDoc && typeof tempPdfDoc.destroy === "function") {
          try {
            void tempPdfDoc.destroy();
          } catch {
            // ignore
          }
        }
      }
    };

    void (async () => {
      if (pdfiumReady) {
        await ensureBasePdfiumRendered();
      }
      if (!cancelled && activeStrippedKey) {
        await renderAndCache(activeStrippedKey, activeStrippedTargets);
      }
      if (!cancelled && prewarmKey && prewarmKey !== activeStrippedKey) {
        await renderAndCache(prewarmKey, prewarmTargets);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slot?.docId, slot?.origIdx, slot?.extraRot, activeStrippedKey, prewarmKey, isDesktopEngine, pdfiumReady, pageWPt, sourceDocs]);

  // Render base (or truly stripped clean-background) PDF page + image edits + rich typography text edits onto canvas
  useEffect(() => {
    if (!slot) return;
    let cancelled = false;
    void (async () => {
      const cachedClean =
        isDesktopEngine && activeCleanCacheKey
          ? strippedBgCacheRef.current.get(activeCleanCacheKey)?.canvas
          : undefined;
      const cachedPdfiumBase =
        pdfiumReady && basePdfiumCacheKey
          ? strippedBgCacheRef.current.get(basePdfiumCacheKey)?.canvas
          : undefined;
      const baseCv = cachedClean || cachedPdfiumBase || (await getSlotPreviewCanvas(safeIdx));
      if (cancelled || !baseCv || !canvasRef.current) return;

      const dst = canvasRef.current;
      dst.width = baseCv.width;
      dst.height = baseCv.height;
      const ctx = dst.getContext("2d")!;
      ctx.drawImage(baseCv, 0, 0);

      if (ShibaImageEdit?.paintSlotImageEditsSync && imgEdits.length) {
        for (const im of imgEdits) {
          if (im.dataUrl) {
            await ShibaImageEdit.ensureCachedImage(im.dataUrl).catch(() => null);
          }
        }
        if (!cancelled) {
          ShibaImageEdit.paintSlotImageEditsSync(ctx, dst.width, dst.height, slot);
        }
      }

      const scale = dst.width / pageWPt;
      edits.forEach((ed) => {
        if (ed.isDeleted) return;
        // Keep pristine clicked original PDF text untouched until user modifies it
        if (ed.origSpanId && ed.modified === false) return;

        const needsFallbackMask = Boolean(ed.maskBg || (ed.isStrippedNative && !hasVerifiedCleanBg));
        if (needsFallbackMask && ed.origRect) {
          ctx.fillStyle = ed.bgColor || "#ffffff";
          ctx.fillRect(
            ed.origRect.u * dst.width - 1,
            ed.origRect.v * dst.height - 1,
            ed.origRect.uw * dst.width + 2,
            ed.origRect.vh * dst.height + 2
          );
        }
        if (ed.id === editingTextId) return;
        if (ed.text && ShibaEditProps?.drawFormattedTextBlock) {
          ShibaEditProps.drawFormattedTextBlock(
            ctx,
            ed,
            ed.u * dst.width,
            ed.v * dst.height,
            scale,
            pageWPt,
            () => resolveEditFontStack(ed)
          );
        } else if (ed.text) {
          const px = Math.max(8, (ed.fontPt || 14) * scale);
          const fam = resolveEditFontStack(ed);
          ctx.font = `${ed.italic ? "italic " : ""}${ed.bold ? "700" : "400"} ${px}px ${fam}`;
          ctx.fillStyle = ed.color || "#181817";
          ctx.textBaseline = "alphabetic";
          const asc = ed.ascent || 0.84;
          ed.text.split("\n").forEach((ln, idx) => {
            ctx.fillText(ln, ed.u * dst.width, ed.v * dst.height + px * asc + idx * px * 1.15);
          });
        }
      });
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [safeIdx, slot, edits, imgEdits, editingTextId, pageWPt, activeCleanCacheKey, basePdfiumCacheKey, cleanBgVersion, hasVerifiedCleanBg, isDesktopEngine, pdfiumReady, getSlotPreviewCanvas]);

  // Extract clickable PDF text blocks (with Rust graphics-state enrichment + paragraph reflow) & image hotspots
  useEffect(() => {
    if (!slot) return;
    const doc = sourceDocs.get(slot.docId);
    if (!doc) return;
    let cancelled = false;
    void (async () => {
      try {
        const nativePromise = isDesktopEngine
          ? registerPdfDocInEngine(doc.id, doc.rawBytes).then((ok) =>
              ok ? extractNativePageText(doc.id, slot.origIdx) : []
            )
          : Promise.resolve([]);

        // On Web, ensure embedded PDF fonts are registered in CSS even if preflight was deferred
        if (!isDesktopEngine && !doc.preflight && ShibaPrepress?.runPrepressPreflight) {
          void ShibaPrepress.runPrepressPreflight(doc.rawBytes, doc.pdfJsDoc, doc.origPages).catch(() => null);
        }

        const [spans, nativeRuns, imgs] = await Promise.all([
          ShibaPrepress?.extractPageTextSpans ? ShibaPrepress.extractPageTextSpans(doc.pdfJsDoc, slot.origIdx + 1) : [],
          nativePromise,
          extractOriginalImageBoxes(doc.pdfJsDoc, slot.origIdx + 1)
        ]);
        if (cancelled) return;

        const blocks =
          pdfiumReady && nativeRuns && nativeRuns.length > 0
            ? nativeRunsToEditableBlocks(nativeRuns, pageWPt, pageHPt, layoutMode)
            : buildEditableTextBlocks(spans || [], nativeRuns || [], pageWPt, pageHPt, layoutMode);
        setTextSpans(blocks);
        setOrigImages(imgs || []);

        // Eagerly match & load native FontFaces for every unique original PDF font on this page
        if (isDesktopEngine && blocks.length) {
          const uniqueFonts = new Map<string, EditableTextBlock>();
          for (const b of blocks) {
            if (b.origFontName && !uniqueFonts.has(b.origFontName)) {
              uniqueFonts.set(b.origFontName, b);
            }
          }
          const resolvedEntries: Array<[string, { faceId: string; cssFamily: string; family: string; matchKind: string }]> = [];
          await Promise.all(
            Array.from(uniqueFonts.entries()).map(async ([origNm, sampleBlock]) => {
              const matched = await matchNativeFont(
                origNm,
                sampleBlock.fontWeight || 400,
                sampleBlock.italic,
                sampleBlock.str.slice(0, 24)
              );
              if (matched) {
                const cssFamily = await ensureNativeFontFaceLoaded(matched.face_id);
                if (cssFamily) {
                  resolvedEntries.push([
                    origNm,
                    {
                      faceId: matched.face_id,
                      cssFamily,
                      family: matched.family,
                      matchKind: matched.match_kind
                    }
                  ]);
                }
              }
            })
          );
          if (!cancelled && resolvedEntries.length) {
            setMatchedFontsByOrig((prev) => {
              const next = { ...prev };
              for (const [k, v] of resolvedEntries) next[k] = v;
              return next;
            });
          }
        }
      } catch {
        if (!cancelled) {
          setTextSpans([]);
          setOrigImages([]);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [slot?.docId, slot?.origIdx, sourceDocs, pageWPt, pageHPt, layoutMode, isDesktopEngine, pdfiumReady]);

  const handleLoadSystemFonts = async () => {
    if (isDesktopEngine) {
      const list = await listNativeFonts();
      setNativeFonts(list);
      pushToast(
        lang === "zh" ? `已自动载入本机 ${list.length} 款矢量字体` : `Loaded ${list.length} native system fonts`,
        "success"
      );
      return;
    }
    const q = (window as any).queryLocalFonts;
    if (typeof q !== "function") {
      pushToast(t("sysFontsUnsupported"), "warn");
      return;
    }
    try {
      const list = await q();
      if (ShibaPrepress?.indexSystemFontData) {
        ShibaPrepress.indexSystemFontData(list);
      }
      const families = Array.from(new Set<string>(list.map((f: any) => String(f.family || "")).filter(Boolean))).sort();
      setSysFonts(families);
      if (ShibaPrepress?.ensureLocalFontForPdfName) {
        const origNames = Array.from(new Set(textSpans.map((b) => b.origFontName).filter(Boolean)));
        await Promise.all(origNames.map((nm) => ShibaPrepress.ensureLocalFontForPdfName(nm)));
      }
      pushToast(
        lang === "zh" ? `已读取本机 ${families.length} 款字体` : `Loaded ${families.length} local fonts`,
        "success"
      );
    } catch {
      pushToast(lang === "zh" ? "未授权访问本机字体" : "Local font permission denied", "warn");
    }
  };

  const replaceOriginalPdfImage = async (origBox: OrigImageBox, file?: File) => {
    let targetFile = file;
    if (!targetFile) {
      const files = await openFilesWithPicker("image/*", false);
      if (!files.length) return;
      targetFile = files[0];
    }
    if (!ShibaImageEdit?.readImageFileMeta) return;
    try {
      const meta = await ShibaImageEdit.readImageFileMeta(targetFile);
      const id = `im_${Date.now()}`;
      const newImg: ImageEditItem = {
        id,
        origId: origBox.id,
        xObjKey: origBox.xObjKey,
        origRect: { u: origBox.u, v: origBox.v, uw: origBox.uw, vh: origBox.vh },
        u: origBox.u,
        v: origBox.v,
        uw: origBox.uw,
        vh: origBox.vh,
        fitMode: "cover",
        flipX: false,
        flipY: false,
        dataUrl: meta.dataUrl,
        hasAlpha: meta.hasAlpha
      };
      updateSlotEdits(safeIdx, { imgEdits: [...imgEdits.filter((x) => x.origId !== origBox.id), newImg] });
      setSelectedIds([id]);
      pushToast(lang === "zh" ? "已原位替换 PDF 原图（保留前景文字层）" : "Replaced PDF image in-place", "success");
    } catch (err: any) {
      pushToast(err?.message || "Image replace failed", "error");
    }
  };

  const handleWheel = (ev: React.WheelEvent) => {
    if (!ev.ctrlKey && !ev.metaKey) return;
    ev.preventDefault();
    setZoom((z) => Math.max(0.5, Math.min(2.4, Number((z + (ev.deltaY < 0 ? 0.12 : -0.12)).toFixed(2)))));
  };

  const buildEditFromBlock = (block: EditableTextBlock): TextEditItem => {
    const matched = block.origFontName ? matchedFontsByOrig[block.origFontName] : undefined;
    const initFontKey = block.fontKey || (block.origFontName ? `orig:${block.origFontName}` : "sans");
    const initLh = block.lineHeight || 1.08;
    const fontPx = Math.max(4, block.fontPt || 12) * (stageCssH / Math.max(1, pageHPt));
    const fontStack = resolveEditFontStack({
      nativeCssFamily: matched?.cssFamily,
      fontKey: initFontKey
    });
    const baseOffPx = measureCssBaselinePx(fontStack, block.bold, block.italic, initLh, block.str, fontPx);
    const baseRatio = Math.round((baseOffPx / Math.max(1, fontPx)) * 10000) / 10000;
    const exactV = Math.max(0, (block.baselineV * stageCssH - baseOffPx) / Math.max(1, stageCssH));

    const canNativeStrip = isDesktopEngine && block.opRefs.length > 0;
    const sampled = sampleColorsAroundRect(canvasRef.current, block.maskRect);
    const fgColor =
      block.fillColor || (block.color && block.color !== "#181817")
        ? block.color
        : sampled.fg || "#181817";

    return {
      id: `tx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      origSpanId: block.id,
      u: block.u,
      v: exactV,
      baselineV: block.baselineV,
      text: block.str,
      fontPt: block.fontPt || 12,
      origFontName: block.origFontName || "",
      fontKey: initFontKey,
      fontWeight: block.fontWeight || (block.bold ? 700 : 400),
      nativeFaceId: matched?.faceId,
      nativeCssFamily: matched?.cssFamily,
      ascent: baseRatio || block.ascent || 0.85,
      color: fgColor,
      fillColor: block.fillColor,
      bold: Boolean(block.bold),
      italic: Boolean(block.italic),
      textAlign: block.textAlign || "left",
      lineHeight: initLh,
      letterSpacing: 0,
      opacity: block.opacity ?? 1,
      boxWidthU: block.isMultiLine ? block.boxWidthU : undefined,
      isMultiLine: block.isMultiLine,
      maskBg: !canNativeStrip,
      bgColor: sampled.bg || "#ffffff",
      origRect: block.maskRect,
      opRefs: block.opRefs,
      modified: false,
      isDeleted: false,
      isStrippedNative: canNativeStrip
    };
  };

  const handleClickOriginalSpan = (block: EditableTextBlock) => {
    const existing = visibleEdits.find((e) => e.origSpanId === block.id);
    if (existing) {
      setSelectedIds([existing.id]);
      setEditingTextId(existing.id);
      return;
    }
    const newEd = buildEditFromBlock(block);
    updateSlotEdits(safeIdx, { edits: [...edits, newEd] });
    setSelectedIds([newEd.id]);
    setEditingTextId(newEd.id);
  };

  const handleStagePointerDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    if (ev.button !== 0 || placingNewText || !stageRef.current) return;
    const tgt = ev.target as HTMLElement;
    if (tgt !== stageRef.current && tgt !== canvasRef.current && !tgt.classList.contains("pdf-text-hit")) return;

    const stageEl = stageRef.current;
    const sx = ev.clientX;
    const sy = ev.clientY;
    let dragged = false;

    const onMove = (mv: PointerEvent) => {
      if (!dragged && Math.hypot(mv.clientX - sx, mv.clientY - sy) > 6) {
        dragged = true;
      }
      if (!dragged) return;
      const r = stageEl.getBoundingClientRect();
      const x0 = Math.max(0, Math.min(sx, mv.clientX) - r.left);
      const y0 = Math.max(0, Math.min(sy, mv.clientY) - r.top);
      const x1 = Math.min(r.width, Math.max(sx, mv.clientX) - r.left);
      const y1 = Math.min(r.height, Math.max(sy, mv.clientY) - r.top);
      setMarqueeBox({ x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) });
    };

    const onUp = (up: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (!dragged) return;
      suppressNextStageClickRef.current = true;
      setMarqueeBox(null);

      const mLeft = Math.min(sx, up.clientX);
      const mRight = Math.max(sx, up.clientX);
      const mTop = Math.min(sy, up.clientY);
      const mBottom = Math.max(sy, up.clientY);

      const hitIds: string[] = [];
      stageEl.querySelectorAll<HTMLElement>("[data-edit-id]").forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.right >= mLeft && r.left <= mRight && r.bottom >= mTop && r.top <= mBottom) {
          if (el.dataset.editId) hitIds.push(el.dataset.editId);
        }
      });
      stageEl.querySelectorAll<HTMLElement>("[data-img-edit-id]").forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.right >= mLeft && r.left <= mRight && r.bottom >= mTop && r.top <= mBottom) {
          if (el.dataset.imgEditId) hitIds.push(el.dataset.imgEditId);
        }
      });

      // If no existing edits matched, promote up to 24 intersected original PDF text blocks
      if (hitIds.length === 0 && (slot?.extraRot || 0) === 0) {
        const promoted: TextEditItem[] = [];
        stageEl.querySelectorAll<HTMLElement>(".pdf-text-hit[data-span-id]").forEach((hEl) => {
          const r = hEl.getBoundingClientRect();
          if (r.right >= mLeft && r.left <= mRight && r.bottom >= mTop && r.top <= mBottom) {
            const sp = textSpans.find((s) => s.id === hEl.dataset.spanId);
            if (sp && !visibleEdits.some((e) => e.origSpanId === sp.id)) {
              promoted.push(buildEditFromBlock(sp));
            }
          }
        });
        if (promoted.length > 0 && promoted.length <= 24) {
          updateSlotEdits(safeIdx, { edits: [...edits, ...promoted] });
          setSelectedIds(promoted.map((e) => e.id));
          setEditingTextId(null);
          return;
        }
      }

      setEditingTextId(null);
      setSelectedIds(hitIds);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const handleStageClick = (ev: React.MouseEvent<HTMLDivElement>) => {
    if (suppressNextStageClickRef.current) {
      suppressNextStageClickRef.current = false;
      return;
    }
    if (!placingNewText || !stageRef.current) {
      setEditingTextId(null);
      setSelectedIds([]);
      return;
    }
    const rect = stageRef.current.getBoundingClientRect();
    const u = Math.max(0.02, Math.min(0.92, (ev.clientX - rect.left) / Math.max(1, rect.width)));
    const v = Math.max(0.02, Math.min(0.92, (ev.clientY - rect.top) / Math.max(1, rect.height)));
    const id = `tx_${Date.now()}`;
    const newEd: TextEditItem = {
      id,
      u,
      v,
      baselineV: null,
      text: lang === "zh" ? "输入文字" : "New text",
      fontPt: 16,
      color: "#000000",
      bold: false,
      italic: false,
      textAlign: "left",
      lineHeight: 1.15,
      letterSpacing: 0,
      opacity: 1,
      maskBg: false,
      bgColor: "#ffffff",
      modified: true,
      isDeleted: false
    };
    updateSlotEdits(safeIdx, { edits: [...edits, newEd] });
    setSelectedIds([id]);
    setEditingTextId(id);
    setPlacingNewText(false);
  };

  const handleAddImage = async () => {
    const files = await openFilesWithPicker("image/*", false);
    if (!files.length || !ShibaImageEdit?.readImageFileMeta) return;
    try {
      const meta = await ShibaImageEdit.readImageFileMeta(files[0]);
      const ratio = meta.natW / Math.max(1, meta.natH);
      const uw = 0.34;
      const vh = Math.min(0.48, uw / Math.max(0.25, ratio));
      const id = `im_${Date.now()}`;
      const newImg: ImageEditItem = {
        id,
        u: 0.22,
        v: 0.22,
        uw,
        vh,
        fitMode: "contain",
        flipX: false,
        flipY: false,
        dataUrl: meta.dataUrl,
        hasAlpha: meta.hasAlpha
      };
      updateSlotEdits(safeIdx, { imgEdits: [...imgEdits, newImg] });
      setSelectedIds([id]);
      pushToast(lang === "zh" ? "已插入图片，可在画布上直接拖拽缩放" : "Image inserted — drag or resize on canvas", "success");
    } catch (err: any) {
      pushToast(err?.message || "Image load failed", "error");
    }
  };

  const handleReplaceSelectedImage = async () => {
    if (!selectedImg || !ShibaImageEdit?.readImageFileMeta) return;
    const files = await openFilesWithPicker("image/*", false);
    if (!files.length) return;
    try {
      const meta = await ShibaImageEdit.readImageFileMeta(files[0]);
      patchSelectedImg({ dataUrl: meta.dataUrl, hasAlpha: meta.hasAlpha });
      pushToast(lang === "zh" ? "已替换图片" : "Image replaced", "success");
    } catch (err: any) {
      pushToast(err?.message || "Replace failed", "error");
    }
  };

  const patchSelectedText = (patch: Partial<TextEditItem>) => {
    if (!selectedText) return;
    const nextPatch: Partial<TextEditItem> = { ...patch, modified: true };
    if ("v" in patch || "fontPt" in patch) {
      nextPatch.baselineV = null;
    }
    if ("color" in patch && !("fillColor" in patch)) {
      nextPatch.fillColor = undefined;
    }
    if ("bold" in patch && !("fontWeight" in patch)) {
      nextPatch.fontWeight = patch.bold ? 700 : 400;
    }
    updateSlotEdits(safeIdx, {
      edits: edits.map((e) => (e.id === selectedText.id ? { ...e, ...nextPatch } : e))
    });
  };

  const handleSelectFontChange = async (val: string) => {
    if (!selectedText) return;
    if (val.startsWith("native:")) {
      const faceId = val.slice("native:".length);
      const cssFamily = await ensureNativeFontFaceLoaded(faceId);
      const found = nativeFonts.find((f) => f.face_id === faceId);
      patchSelectedText({
        nativeFaceId: faceId,
        nativeCssFamily: cssFamily || undefined,
        fontKey: found ? `local:${found.family}` : val,
        fontFamily: found ? `"${found.family}", ${DEFAULT_FONTS[0]}` : undefined
      });
      return;
    }
    if (val.startsWith("orig:")) {
      const origNm = val.slice(5);
      const matched = matchedFontsByOrig[origNm];
      patchSelectedText({
        fontKey: val,
        origFontName: origNm,
        nativeFaceId: matched?.faceId,
        nativeCssFamily: matched?.cssFamily,
        fontFamily: undefined
      });
      return;
    }
    if (val.startsWith("local:")) {
      patchSelectedText({
        fontKey: val,
        nativeFaceId: undefined,
        nativeCssFamily: undefined,
        fontFamily: undefined
      });
      return;
    }
    patchSelectedText({
      fontFamily: val,
      fontKey: undefined,
      nativeFaceId: undefined,
      nativeCssFamily: undefined
    });
  };

  const patchSelectedImg = (patch: Partial<ImageEditItem>) => {
    if (!selectedImg) return;
    updateSlotEdits(safeIdx, {
      imgEdits: imgEdits.map((im) => (im.id === selectedImg.id ? { ...im, ...patch } : im))
    });
  };

  const duplicateSelected = () => {
    if (selectedText) {
      const copy: TextEditItem = {
        ...selectedText,
        id: `tx_${Date.now()}`,
        origSpanId: undefined,
        origRect: undefined,
        opRefs: undefined,
        isStrippedNative: false,
        maskBg: false,
        baselineV: null,
        modified: true,
        isDeleted: false,
        u: Math.min(0.92, selectedText.u + 0.03),
        v: Math.min(0.92, selectedText.v + 0.03)
      };
      updateSlotEdits(safeIdx, { edits: [...edits, copy] });
      setSelectedIds([copy.id]);
    } else if (selectedImg) {
      const copy: ImageEditItem = {
        ...selectedImg,
        id: `im_${Date.now()}`,
        origId: undefined,
        origRect: undefined,
        u: Math.min(0.9, selectedImg.u + 0.03),
        v: Math.min(0.9, selectedImg.v + 0.03)
      };
      updateSlotEdits(safeIdx, { imgEdits: [...imgEdits, copy] });
      setSelectedIds([copy.id]);
    }
  };

  const deleteByIdSet = (selSet: Set<string>) => {
    const nextEdits: TextEditItem[] = [];
    for (const x of edits) {
      if (!selSet.has(x.id)) {
        nextEdits.push(x);
        continue;
      }
      if (x.origSpanId || (x.opRefs && x.opRefs.length > 0)) {
        nextEdits.push({
          ...x,
          modified: true,
          isDeleted: true,
          text: ""
        });
      }
    }
    updateSlotEdits(safeIdx, {
      edits: nextEdits,
      imgEdits: imgEdits.filter((x) => !selSet.has(x.id))
    });
  };

  const deleteSelectedObject = () => {
    if (!selectedIds.length) return;
    deleteByIdSet(new Set(selectedIds));
    setSelectedIds([]);
    setEditingTextId(null);
  };

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null;
      if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT" || active.isContentEditable)) {
        return;
      }
      if (ev.key === "Escape") {
        if (placingNewText || selectedIds.length || editingTextId) {
          ev.preventDefault();
          setPlacingNewText(false);
          setEditingTextId(null);
          setSelectedIds([]);
        }
        return;
      }
      if ((ev.key === "Delete" || ev.key === "Backspace") && selectedIds.length && !editingTextId) {
        ev.preventDefault();
        deleteByIdSet(new Set(selectedIds));
        setSelectedIds([]);
        return;
      }
      if (
        (ev.key === "ArrowLeft" || ev.key === "ArrowRight" || ev.key === "ArrowUp" || ev.key === "ArrowDown") &&
        selectedIds.length &&
        !editingTextId
      ) {
        ev.preventDefault();
        const stepPt = ev.shiftKey ? 5 : 1;
        const du = ev.key === "ArrowLeft" ? -stepPt / pageWPt : ev.key === "ArrowRight" ? stepPt / pageWPt : 0;
        const dv = ev.key === "ArrowUp" ? -stepPt / pageHPt : ev.key === "ArrowDown" ? stepPt / pageHPt : 0;
        const selSet = new Set(selectedIds);
        updateSlotEdits(safeIdx, {
          edits: edits.map((e) =>
            selSet.has(e.id)
              ? {
                  ...e,
                  modified: true,
                  baselineV: dv !== 0 ? null : e.baselineV,
                  u: Math.max(0, Math.min(0.98, e.u + du)),
                  v: Math.max(0, Math.min(0.98, e.v + dv))
                }
              : e
          ),
          imgEdits: imgEdits.map((im) =>
            selSet.has(im.id) ? { ...im, u: Math.max(0, Math.min(0.98, im.u + du)), v: Math.max(0, Math.min(0.98, im.v + dv)) } : im
          )
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placingNewText, selectedIds, editingTextId, safeIdx, edits, imgEdits, pageWPt, pageHPt, updateSlotEdits]);

  const startDrag = (ev: React.PointerEvent, kind: "text" | "img" | "resize-img" | "resize-text", item: any) => {
    ev.stopPropagation();
    ev.currentTarget.setPointerCapture(ev.pointerId);
    if (ev.shiftKey) {
      setSelectedIds((prev) => (prev.includes(item.id) ? prev : [...prev, item.id]));
    } else if (!selectedIds.includes(item.id)) {
      setSelectedIds([item.id]);
    }
    dragRef.current = {
      kind,
      id: item.id,
      startX: ev.clientX,
      startY: ev.clientY,
      origU: item.u,
      origV: item.v,
      origUw: kind === "resize-text" ? item.boxWidthU || item.origRect?.uw || 0.2 : item.uw,
      origVh: item.vh
    };
  };

  const onStagePointerMove = (ev: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const du = (ev.clientX - d.startX) / Math.max(1, rect.width);
    const dv = (ev.clientY - d.startY) / Math.max(1, rect.height);

    if (d.kind === "text") {
      const nextU = Math.max(0, Math.min(0.96, d.origU + du));
      const nextV = Math.max(0, Math.min(0.96, d.origV + dv));
      updateSlotEdits(safeIdx, {
        edits: edits.map((e) =>
          e.id === d.id ? { ...e, u: nextU, v: nextV, modified: true, baselineV: null } : e
        )
      });
    } else if (d.kind === "resize-text") {
      const nextBoxW = Math.max(0.04, Math.min(0.98 - d.origU, (d.origUw || 0.2) + du));
      updateSlotEdits(safeIdx, {
        edits: edits.map((e) =>
          e.id === d.id ? { ...e, boxWidthU: nextBoxW, modified: true } : e
        )
      });
    } else if (d.kind === "img") {
      const nextU = Math.max(0, Math.min(0.95, d.origU + du));
      const nextV = Math.max(0, Math.min(0.95, d.origV + dv));
      updateSlotEdits(safeIdx, {
        imgEdits: imgEdits.map((e) => (e.id === d.id ? { ...e, u: nextU, v: nextV } : e))
      });
    } else if (d.kind === "resize-img") {
      const nextUw = Math.max(0.05, Math.min(1 - d.origU, (d.origUw || 0.2) + du));
      const nextVh = Math.max(0.05, Math.min(1 - d.origV, (d.origVh || 0.2) + dv));
      updateSlotEdits(safeIdx, {
        imgEdits: imgEdits.map((e) => (e.id === d.id ? { ...e, uw: nextUw, vh: nextVh } : e))
      });
    }
  };

  const endDrag = () => {
    dragRef.current = null;
  };

  const handleRightSplitterDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    ev.preventDefault();
    const target = ev.currentTarget;
    target.classList.add("dragging");
    document.body.classList.add("is-resizing-col");

    const onMove = (mv: PointerEvent) => {
      setRightWidth(window.innerWidth - mv.clientX);
    };
    const onEnd = (up: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      target.classList.remove("dragging");
      document.body.classList.remove("is-resizing-col");
      if (up.type === "pointerup") setRightWidth(window.innerWidth - up.clientX);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  };

  const alignSelected = (op: "left" | "center-h" | "right" | "top" | "center-v" | "bottom" | "distribute-h" | "distribute-v") => {
    const clonedEdits = edits.map((e) => ({ ...e }));
    const clonedImgs = imgEdits.map((im) => ({ ...im }));
    const targets = [
      ...clonedEdits
        .filter((e) => !e.isDeleted && selectedIds.includes(e.id))
        .map((e) => ({
          ref: e,
          kind: "text",
          u: e.u,
          v: e.v,
          uw: e.boxWidthU || e.origRect?.uw || 0.14,
          vh: e.origRect?.vh || (e.fontPt * 1.25) / pageHPt
        })),
      ...clonedImgs
        .filter((im) => selectedIds.includes(im.id))
        .map((im) => ({ ref: im, kind: "img", u: im.u, v: im.v, uw: im.uw, vh: im.vh }))
    ];
    if (!targets.length || !ShibaEditProps?.alignAndDistributeItems) return;
    if (ShibaEditProps.alignAndDistributeItems(targets, op)) {
      const isVerticalOp = op === "top" || op === "center-v" || op === "bottom" || op === "distribute-v";
      targets.forEach((tItem) => {
        if (tItem.kind === "text") {
          const textRef = tItem.ref as TextEditItem;
          textRef.modified = true;
          if (isVerticalOp) textRef.baselineV = null;
        }
      });
      updateSlotEdits(safeIdx, { edits: clonedEdits, imgEdits: clonedImgs });
    }
  };

  const handleExportEdited = async () => {
    setExporting(true);
    try {
      const mergedBytes = await buildWorkspacePdfBytes();
      const hasAnyImgEdits = pages.some((p) => (p.imgEdits?.length || 0) > 0);
      let baseBytes: Uint8Array = mergedBytes;

      if (hasAnyImgEdits) {
        const imgDoc = await PDFLib.PDFDocument.load(mergedBytes, { ignoreEncryption: true });
        for (let i = 0; i < pages.length; i++) {
          const s = pages[i];
          if (!s.imgEdits?.length || !ShibaImageEdit?.applySlotImageEditsToPdfPage) continue;
          const pg = imgDoc.getPage(i);
          const { width, height } = pg.getSize();
          const crop = { x: 0, y: 0, width, height };
          await ShibaImageEdit.applySlotImageEditsToPdfPage(
            imgDoc,
            pg,
            s,
            crop,
            0,
            (_c: any, _r: number, r: any) => ({
              x: r.u * width,
              y: (1 - r.v - r.vh) * height,
              w: r.uw * width,
              h: r.vh * height
            }),
            (hex: string) => {
              const h = (hex || "#ffffff").replace("#", "");
              return {
                r: parseInt(h.slice(0, 2) || "ff", 16) / 255,
                g: parseInt(h.slice(2, 4) || "ff", 16) / 255,
                b: parseInt(h.slice(4, 6) || "ff", 16) / 255
              };
            }
          );
        }
        baseBytes = await imgDoc.save({ useObjectStreams: true });
      }

      const activeTextPages = pages
        .map((s, pageIdx) => ({
          page_index: pageIdx,
          items: ((s.edits || []) as TextEditItem[])
            .filter((ed) => ed.modified !== false || ed.isDeleted)
            .map(
              (ed): VectorTextItem => ({
                u: ed.u,
                v: ed.v,
                baseline_v: typeof ed.baselineV === "number" ? ed.baselineV : null,
                text: ed.text || "",
                font_pt: ed.fontPt || 12,
                face_id: ed.nativeFaceId,
                orig_font_name: ed.origFontName,
                font_key: ed.fontKey,
                font_weight: ed.fontWeight || (ed.bold ? 700 : 400),
                bold: Boolean(ed.bold),
                italic: Boolean(ed.italic),
                underline: Boolean(ed.underline),
                strike: Boolean(ed.strike),
                text_align: ed.textAlign || "left",
                line_height: ed.lineHeight ?? 1.12,
                letter_spacing: ed.letterSpacing ?? 0,
                opacity: ed.opacity ?? 1,
                box_width_u: ed.boxWidthU,
                color_hex: ed.color || "#000000",
                fill_color: ed.fillColor,
                mask_bg: Boolean(ed.maskBg),
                bg_color: ed.bgColor || "#ffffff",
                orig_rect: ed.origRect,
                op_refs: ed.opRefs || [],
                modified: ed.modified !== false,
                is_deleted: Boolean(ed.isDeleted)
              })
            )
        }))
        .filter((p) => p.items.length > 0);

      let finalBytes: Uint8Array | null = null;
      let usedVectorExport = false;

      if (isDesktopEngine && activeTextPages.length > 0) {
        const exportDocId = `__export_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        try {
          const ok = await registerPdfDocInEngine(exportDocId, baseBytes, true);
          if (ok) {
            finalBytes = await exportVectorEditedPdf(exportDocId, activeTextPages as VectorPageEdits[]);
            usedVectorExport = Boolean(finalBytes && finalBytes.length > 0);
          }
        } catch (vecErr) {
          console.warn("[ShibaPDF] Native vector export failed, falling back to pdf-lib:", vecErr);
        } finally {
          void releasePdfDocFromEngine(exportDocId);
        }
      }

      if (!finalBytes) {
        const outDoc = await PDFLib.PDFDocument.load(baseBytes, { ignoreEncryption: true });
        for (let i = 0; i < pages.length; i++) {
          const s = pages[i];
          const pg = outDoc.getPage(i);
          const { width, height } = pg.getSize();

          for (const ed of (s.edits || []) as TextEditItem[]) {
            if (ed.origSpanId && ed.modified === false) continue;
            if (ed.maskBg && ed.origRect) {
              const hex = (ed.bgColor || "#ffffff").replace("#", "");
              pg.drawRectangle({
                x: ed.origRect.u * width - 0.5,
                y: (1 - ed.origRect.v - ed.origRect.vh) * height - 0.5,
                width: ed.origRect.uw * width + 1,
                height: ed.origRect.vh * height + 1,
                color: PDFLib.rgb(
                  parseInt(hex.slice(0, 2) || "ff", 16) / 255,
                  parseInt(hex.slice(2, 4) || "ff", 16) / 255,
                  parseInt(hex.slice(4, 6) || "ff", 16) / 255
                )
              });
            }
            if (!ed.isDeleted && ed.text && ed.text.trim()) {
              if (ShibaEditProps?.renderRichTextStampPng) {
                const stamp = ShibaEditProps.renderRichTextStampPng(
                  ed,
                  width,
                  () => resolveEditFontStack(ed)
                );
                const emb = await outDoc.embedPng(stamp.bytes);
                pg.drawImage(emb, {
                  x: ed.u * width - stamp.padPt,
                  y: (1 - ed.v) * height - stamp.ptH + stamp.padPt,
                  width: stamp.ptW,
                  height: stamp.ptH
                });
              }
            }
          }
        }
        finalBytes = await outDoc.save({ useObjectStreams: true });
      }

      const stem = (sourceDocs.get(docOrder[0])?.name || "ShibaPDF").replace(/\.pdf$/i, "");
      await saveBlobToDisk(
        new Blob([finalBytes as unknown as BlobPart], { type: "application/pdf" }),
        `${stem}_edited.pdf`
      );
      pushToast(
        usedVectorExport
          ? lang === "zh"
            ? "已导出真矢量直编 PDF（无遮罩 · 子集嵌入原字体 · 保留 CMYK/K100）"
            : "Exported true-vector edited PDF (subset fonts & CMYK preserved)"
          : lang === "zh"
            ? "已导出原位编辑 PDF（完整支持中文与富文本排版）"
            : "Exported edited PDF",
        "success"
      );
    } catch (err: any) {
      pushToast(t("errExportPdf") + (err?.message || String(err)), "error");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
      <header className="top-action-strip">
        <div className="strip-left" style={{ gap: 6 }}>
          <button
            type="button"
            className={`ghost-btn${placingNewText ? " active" : ""}`}
            onClick={() => setPlacingNewText((v) => !v)}
          >
            <Type size={14} />
            <span>{placingNewText ? (lang === "zh" ? "点击画布放置文字..." : "Click page to place...") : t("addTextBtn")}</span>
          </button>
          <button type="button" className="ghost-btn" onClick={handleAddImage}>
            <ImagePlus size={14} />
            <span>{t("addImgBtn")}</span>
          </button>
          <button type="button" className="ghost-btn" onClick={() => rotateSlot(safeIdx)}>
            <RotateCw size={14} />
            <span>{t("rotatePageBtn")}</span>
          </button>
          <button type="button" className="ghost-btn" onClick={() => deleteSlot(safeIdx)}>
            <Trash2 size={14} />
            <span>{t("deletePageBtn")}</span>
          </button>

          <div
            className="soft-pills"
            title={lang === "zh" ? "切换段落重排识别或逐行精确编辑" : "Switch between Paragraph Reflow and Single-Line mode"}
          >
            <button
              type="button"
              className={`soft-pill${layoutMode === "paragraph" ? " active" : ""}`}
              onClick={() => setLayoutMode("paragraph")}
            >
              {lang === "zh" ? "段落" : "Paragraph"}
            </button>
            <button
              type="button"
              className={`soft-pill${layoutMode === "line" ? " active" : ""}`}
              onClick={() => setLayoutMode("line")}
            >
              {lang === "zh" ? "单行" : "Line"}
            </button>
          </div>

          {selectedIds.length >= 2 && (
            <div id="multiAlignGroup" className="soft-pills">
              <button type="button" className="soft-pill align-op-btn" title="左对齐" onClick={() => alignSelected("left")}>
                <AlignStartVertical size={14} />
              </button>
              <button type="button" className="soft-pill align-op-btn" title="水平居中" onClick={() => alignSelected("center-h")}>
                <AlignCenterVertical size={14} />
              </button>
              <button type="button" className="soft-pill align-op-btn" title="右对齐" onClick={() => alignSelected("right")}>
                <AlignEndVertical size={14} />
              </button>
              <button type="button" className="soft-pill align-op-btn" title="顶对齐" onClick={() => alignSelected("top")}>
                <AlignStartHorizontal size={14} />
              </button>
              <button type="button" className="soft-pill align-op-btn" title="垂直居中" onClick={() => alignSelected("center-v")}>
                <AlignCenterHorizontal size={14} />
              </button>
              <button type="button" className="soft-pill align-op-btn" title="底对齐" onClick={() => alignSelected("bottom")}>
                <AlignEndHorizontal size={14} />
              </button>
              {selectedIds.length >= 3 && (
                <>
                  <button
                    type="button"
                    className="soft-pill align-op-btn dist-op-btn"
                    title="水平等距分布"
                    onClick={() => alignSelected("distribute-h")}
                  >
                    <AlignHorizontalDistributeCenter size={14} />
                  </button>
                  <button
                    type="button"
                    className="soft-pill align-op-btn dist-op-btn"
                    title="垂直等距分布"
                    onClick={() => alignSelected("distribute-v")}
                  >
                    <AlignVerticalDistributeCenter size={14} />
                  </button>
                </>
              )}
            </div>
          )}

          <button type="button" className="ghost-btn" disabled={!undoStack.length} onClick={undo} title="Ctrl+Z">
            <Undo2 size={14} />
          </button>
          <button type="button" className="ghost-btn" disabled={!redoStack.length} onClick={redo} title="Ctrl+Shift+Z">
            <Redo2 size={14} />
          </button>
          <button
            type="button"
            className={`ghost-btn${propsOpen ? " active" : ""}`}
            onClick={() => setPropsOpen((v) => !v)}
          >
            <PanelRightOpen size={14} />
            <span>{t("editPropsBtn")}</span>
          </button>

          {(placingNewText || selectedIds.length > 0) && (
            <button
              id="cancelEditTaskBtn"
              type="button"
              className="ghost-btn active"
              onClick={() => {
                setPlacingNewText(false);
                setEditingTextId(null);
                setSelectedIds([]);
              }}
            >
              <X size={14} />
              <span>{t("cancelTaskBtn")}</span>
            </button>
          )}
        </div>

        <div className="strip-right" style={{ gap: 7 }}>
          <span
            id="dimSummaryText"
            className="dim-summary-txt"
            style={{ cursor: "pointer" }}
            title="Ctrl+D"
            onClick={() => setInfoModalOpen(true)}
          >
            {Math.round(pageWPt * PT_TO_MM)}×{Math.round(pageHPt * PT_TO_MM)}mm · {pages.length}
            {lang === "zh" ? "页" : "P"}
          </span>
          <button id="openFlipbookBtn" type="button" className="ghost-btn active" onClick={openFlipbook}>
            <BookOpen size={14} />
            <span>{t("playFlipbookBtn")}</span>
          </button>
          <button id="docInfoBtn" type="button" className="ghost-btn" title="Ctrl+D" onClick={() => setInfoModalOpen(true)}>
            <Info size={14} />
            <span>{t("docInfoShort")}</span>
          </button>
          <button type="button" className="primary-btn" disabled={exporting} onClick={handleExportEdited}>
            <Download size={14} />
            <span>{t("exportPdfBtn")}</span>
          </button>
        </div>
      </header>

      <div style={{ flex: 1, display: "flex", minHeight: 0, overflow: "hidden", position: "relative" }}>
        <div
          style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0, position: "relative" }}
        >
        <div
          ref={viewportRef}
          className="stage-viewport"
          onWheel={handleWheel}
          onPointerMove={onStagePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          style={{ justifyContent: "safe center" }}
        >
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12, margin: "auto" }}>
            <div
              ref={stageRef}
              className="paper-shell"
              onClick={handleStageClick}
              onPointerDown={handleStagePointerDown}
              style={{
                position: "relative",
                display: "inline-block",
                width: `${stageCssW}px`,
                maxWidth: "none",
                cursor: placingNewText ? "crosshair" : "default"
              }}
            >
              <canvas ref={canvasRef} style={{ width: "100%", height: "auto", display: "block" }} />

              {/* Clickable / Drop-to-Replace Original PDF Embedded Image Hotspots */}
              {!placingNewText &&
                origImages.map((ob) => (
                  <div
                    key={ob.id}
                    className="pdf-img-hit"
                    title={lang === "zh" ? "点击或拖入新图片原位替换此 PDF 原图" : "Click or drop image to replace this PDF image"}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      void replaceOriginalPdfImage(ob);
                    }}
                    onDragOver={(ev) => {
                      ev.preventDefault();
                      ev.stopPropagation();
                      ev.currentTarget.style.borderColor = "#16a34a";
                      ev.currentTarget.style.background = "rgba(22,163,74,0.14)";
                    }}
                    onDragLeave={(ev) => {
                      ev.currentTarget.style.borderColor = "transparent";
                      ev.currentTarget.style.background = "transparent";
                    }}
                    onDrop={(ev) => {
                      ev.preventDefault();
                      ev.stopPropagation();
                      ev.currentTarget.style.borderColor = "transparent";
                      ev.currentTarget.style.background = "transparent";
                      const f = ev.dataTransfer?.files?.[0];
                      if (f && ShibaImageEdit?.isImageFile?.(f)) {
                        void replaceOriginalPdfImage(ob, f);
                      }
                    }}
                    style={{
                      position: "absolute",
                      left: `${ob.u * 100}%`,
                      top: `${ob.v * 100}%`,
                      width: `${ob.uw * 100}%`,
                      height: `${ob.vh * 100}%`,
                      cursor: "pointer",
                      border: "1.5px dashed transparent",
                      borderRadius: 4,
                      transition: "background 120ms, border-color 120ms"
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.borderColor = "rgba(22,163,74,0.7)";
                      e.currentTarget.style.background = "rgba(22,163,74,0.08)";
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.borderColor = "transparent";
                      e.currentTarget.style.background = "transparent";
                    }}
                  />
                ))}

              {/* Clickable Original PDF Text Blocks Overlay for Zero-Shift In-Place Editing */}
              {!placingNewText &&
                textSpans
                  .filter((sp) => {
                    if (edits.some((e) => e.origSpanId === sp.id)) return false;
                    if (sp.opRefs.length) {
                      const spKeys = new Set(sp.opRefs.map((r) => `${r.stream_key}:${r.op_index}`));
                      if (edits.some((e) => e.opRefs?.some((r) => spKeys.has(`${r.stream_key}:${r.op_index}`)))) {
                        return false;
                      }
                    }
                    return true;
                  })
                  .map((sp) => (
                    <div
                      key={sp.id}
                      className="pdf-text-hit"
                      data-span-id={sp.id}
                      title={lang === "zh" ? `点击原位直编: ${sp.str}` : `Click to edit: ${sp.str}`}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        handleClickOriginalSpan(sp);
                      }}
                      style={{
                        position: "absolute",
                        left: `${sp.u * 100}%`,
                        top: `${sp.v * 100}%`,
                        width: `${sp.uw * 100}%`,
                        height: `${sp.vh * 100}%`,
                        cursor: "text",
                        borderRadius: 2,
                        border: "1px solid transparent",
                        transition: "background 120ms, border-color 120ms"
                      }}
                      onMouseEnter={(e) => {
                        e.currentTarget.style.background = "var(--accent-soft)";
                        e.currentTarget.style.borderColor = "var(--accent-ring)";
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.background = "transparent";
                        e.currentTarget.style.borderColor = "transparent";
                      }}
                    />
                  ))}

              {/* Draggable Image Edit Handles */}
              {imgEdits.map((im) => {
                const isSel = selectedIds.includes(im.id);
                const isMulti = selectedIds.length >= 2 && isSel;
                return (
                  <div
                    key={im.id}
                    data-img-edit-id={im.id}
                    className={`img-box-wrap${isMulti ? " multi-selected" : ""}`}
                    onPointerDown={(ev) => startDrag(ev, "img", im)}
                    style={{
                      position: "absolute",
                      left: `${im.u * 100}%`,
                      top: `${im.v * 100}%`,
                      width: `${im.uw * 100}%`,
                      height: `${im.vh * 100}%`,
                      border: isSel ? "2px solid var(--accent)" : "1px dashed var(--accent-ring)",
                      cursor: "move",
                      boxSizing: "border-box"
                    }}
                  >
                    {isSel && (
                      <div
                        onPointerDown={(ev) => startDrag(ev, "resize-img", im)}
                        style={{
                          position: "absolute",
                          right: -5,
                          bottom: -5,
                          width: 11,
                          height: 11,
                          borderRadius: 3,
                          background: "var(--accent)",
                          border: "2px solid #fff",
                          cursor: "nwse-resize"
                        }}
                      />
                    )}
                  </div>
                );
              })}

              {/* Draggable & In-Place ContentEditable Text Edit Boxes */}
              {visibleEdits.map((ed) => {
                const isSel = selectedIds.includes(ed.id);
                const isMulti = selectedIds.length >= 2 && isSel;
                const isEditing = editingTextId === ed.id;
                const isPristine = Boolean(ed.origSpanId && ed.modified === false);
                const fontCssPx = Math.max(8, (ed.fontPt || 14) * (stageCssW / pageWPt));
                const fontStack = resolveEditFontStack(ed);
                const lhVal = ed.lineHeight ?? 1.12;
                const baseOffPx = measureCssBaselinePx(
                  fontStack,
                  Boolean(ed.bold),
                  Boolean(ed.italic),
                  lhVal,
                  ed.text,
                  fontCssPx
                );
                const topPx =
                  typeof ed.baselineV === "number"
                    ? Math.max(0, ed.baselineV * stageCssH - baseOffPx)
                    : ed.v * stageCssH;

                const boxW = ed.boxWidthU ? `${Math.max(4, ed.boxWidthU * 100)}%` : undefined;
                const boxH = ed.origRect ? `${Math.max(1.5, ed.origRect.vh * 100)}%` : undefined;

                const editBg = isPristine
                  ? "transparent"
                  : isEditing
                    ? ed.maskBg
                      ? ed.bgColor || "#ffffff"
                      : ed.isStrippedNative && hasVerifiedCleanBg
                        ? "transparent"
                        : ed.bgColor || "#ffffff"
                    : isSel
                      ? "var(--accent-soft)"
                      : "transparent";

                return (
                  <div
                    key={ed.id}
                    data-edit-id={ed.id}
                    className={`text-box-wrap${isSel ? " selected" : ""}${isMulti ? " multi-selected" : ""}`}
                    onPointerDown={(ev) => {
                      if (isEditing) {
                        ev.stopPropagation();
                        return;
                      }
                      startDrag(ev, "text", ed);
                    }}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      if (ev.shiftKey) {
                        setSelectedIds((prev) => (prev.includes(ed.id) ? prev : [...prev, ed.id]));
                        return;
                      }
                      setSelectedIds([ed.id]);
                      if (isSel && !isEditing) {
                        setEditingTextId(ed.id);
                      }
                    }}
                    onDoubleClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedIds([ed.id]);
                      setEditingTextId(ed.id);
                    }}
                    style={{
                      position: "absolute",
                      left: `${ed.u * 100}%`,
                      top: `${topPx}px`,
                      minWidth: boxW || 20,
                      width: boxW,
                      minHeight: boxH || Math.round(fontCssPx * 1.1),
                      padding: 0,
                      cursor: isEditing ? "text" : "move",
                      background: editBg,
                      boxShadow: isEditing ? "0 0 0 3px var(--accent-soft)" : "none",
                      zIndex: isEditing ? 30 : isSel ? 20 : 10
                    }}
                  >
                    {isSel && !isEditing && (
                      <div
                        title={lang === "zh" ? "拖拽调整文本框宽度" : "Drag to resize width"}
                        onPointerDown={(ev) => startDrag(ev, "resize-text", ed)}
                        style={{
                          position: "absolute",
                          right: -5,
                          top: "50%",
                          transform: "translateY(-50%)",
                          width: 8,
                          height: 16,
                          borderRadius: 3,
                          background: "var(--accent)",
                          border: "1.5px solid #fff",
                          cursor: "ew-resize"
                        }}
                      />
                    )}
                    {isEditing && (
                      <div
                        ref={inlineEditorRef}
                        className={`editable-text-node${isPristine ? " pristine-orig" : ""}`}
                        contentEditable
                        suppressContentEditableWarning
                        spellCheck={false}
                        onInput={(ev) => {
                          const nextText = ev.currentTarget.innerText.replace(/\r\n/g, "\n");
                          updateSlotEdits(safeIdx, {
                            edits: edits.map((item) =>
                              item.id === ed.id ? { ...item, text: nextText, modified: true } : item
                            )
                          });
                        }}
                        onKeyDown={(ev) => {
                          if (ev.key === "Escape") {
                            ev.preventDefault();
                            setEditingTextId(null);
                          }
                        }}
                        onBlur={() => {
                          setEditingTextId((cur) => (cur === ed.id ? null : cur));
                        }}
                        style={{
                          outline: "none",
                          fontSize: `${fontCssPx}px`,
                          lineHeight: lhVal,
                          letterSpacing: ed.letterSpacing ? `${ed.letterSpacing * (stageCssW / pageWPt)}px` : undefined,
                          textAlign: ed.textAlign || "left",
                          textDecoration: `${ed.underline ? "underline " : ""}${ed.strike ? "line-through" : ""}`.trim() || "none",
                          opacity: ed.opacity ?? 1,
                          fontFamily: fontStack,
                          fontWeight: ed.bold ? 700 : ed.fontWeight || 400,
                          fontStyle: ed.italic ? "italic" : "normal",
                          color: ed.color || "#181817",
                          caretColor: ed.color || "#181817",
                          whiteSpace: ed.boxWidthU ? "pre-wrap" : "pre",
                          wordBreak: ed.boxWidthU ? "break-word" : "normal",
                          minWidth: 14,
                          padding: 0
                        }}
                      />
                    )}
                  </div>
                );
              })}

              {/* Rubber-Band Marquee Selection Box */}
              {marqueeBox && (
                <div
                  className="selection-marquee-box"
                  style={{
                    left: `${marqueeBox.x}px`,
                    top: `${marqueeBox.y}px`,
                    width: `${marqueeBox.w}px`,
                    height: `${marqueeBox.h}px`
                  }}
                />
              )}
            </div>

          </div>
        </div>

        <div className="floating-pager" style={{ bottom: 16 }}>
          <button
            type="button"
            className="pager-btn"
            disabled={safeIdx <= 0}
            onClick={() => setActiveSlotIdx(safeIdx - 1)}
          >
            <ChevronLeft size={14} />
          </button>
          <span className="pager-text">
            {safeIdx + 1} / {pages.length}
          </span>
          <button
            type="button"
            className="pager-btn"
            disabled={safeIdx >= pages.length - 1}
            onClick={() => setActiveSlotIdx(safeIdx + 1)}
          >
            <ChevronRight size={14} />
          </button>
          <button
            type="button"
            className="pager-btn"
            onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.12).toFixed(2))))}
          >
            <Minus size={13} />
          </button>
          <button
            type="button"
            className="pager-btn"
            style={{ width: "auto", padding: "0 6px", fontSize: 12 }}
            onClick={() => setZoom(1.0)}
          >
            {zoom === 1 ? (lang === "zh" ? "适应" : "Fit") : `${Math.round(zoom * 100)}%`}
          </button>
          <button
            type="button"
            className="pager-btn"
            onClick={() => setZoom((z) => Math.min(2.4, Number((z + 0.12).toFixed(2))))}
          >
            <Plus size={13} />
          </button>
        </div>
        </div>

        {/* Right Properties Inspector (Exact ShibaPDF .edit-props-drawer Layout with Resizable Splitter) */}
        {propsOpen ? (
          <>
            <div
              id="rightSplitter"
              className="col-splitter"
              title="Drag to resize · Double-click to reset"
              onDoubleClick={() => setRightWidth(340)}
              onPointerDown={handleRightSplitterDown}
            />
            <aside
              id="editPropsDrawer"
              className="edit-props-drawer"
              style={{ width: rightWidth, flex: `0 0 ${rightWidth}px` }}
            >
            <div className="org-preview-head">
              <span className="org-preview-title">{t("propDrawerTitle") || (lang === "zh" ? "属性检查器" : "Property Inspector")}</span>
              <button
                type="button"
                className="ghost-btn icon-only-btn"
                title={lang === "zh" ? "收起属性栏" : "Collapse"}
                onClick={() => setPropsOpen(false)}
              >
                <PanelRightClose size={14} />
              </button>
            </div>

            {!selectedText && !selectedImg && (
              <div className="prop-card">
                <p className="prop-empty-copy">
                  {t("propEmptyHint") ||
                    (lang === "zh"
                      ? "在画布上点选文字或图片即可在此精细调整字体、字号、两端对齐与颜色；按住 Shift 点击多个元素可批量对齐与等距分布。"
                      : "Click any text or image on canvas to adjust typography, alignment, and color; Shift-click multiple items to align & distribute.")}
                </p>
                <div className="prop-two-btns">
                  <button
                    type="button"
                    className="prop-action-btn"
                    onClick={() => setPlacingNewText(true)}
                  >
                    <Type size={13} />
                    <span>{t("addTextBtn")}</span>
                  </button>
                  <button
                    type="button"
                    className="prop-action-btn"
                    onClick={handleAddImage}
                  >
                    <ImagePlus size={13} />
                    <span>{t("addImgBtn")}</span>
                  </button>
                </div>
              </div>
            )}

            {(selectedText || selectedImg) && (
              <div className="prop-card">
                <div className="prop-sec-head">
                  <span>{t("propSecAlign") || (lang === "zh" ? "对齐与分布" : "Align & Position")}</span>
                  <span style={{ fontSize: 12, fontWeight: 500, color: "var(--text-3)" }}>
                    {selectedIds.length >= 2
                      ? lang === "zh"
                        ? `已选 ${selectedIds.length} 项`
                        : `${selectedIds.length} selected`
                      : lang === "zh"
                        ? "相对页面"
                        : "Relative to Page"}
                  </span>
                </div>
                <div className="prop-align-grid">
                  <button type="button" className="prop-icon-btn" title="Left" onClick={() => alignSelected("left")}>
                    <AlignStartVertical size={13} />
                  </button>
                  <button type="button" className="prop-icon-btn" title="Center H" onClick={() => alignSelected("center-h")}>
                    <AlignCenterVertical size={13} />
                  </button>
                  <button type="button" className="prop-icon-btn" title="Right" onClick={() => alignSelected("right")}>
                    <AlignEndVertical size={13} />
                  </button>
                  <button type="button" className="prop-icon-btn" title="Top" onClick={() => alignSelected("top")}>
                    <AlignStartHorizontal size={13} />
                  </button>
                  <button type="button" className="prop-icon-btn" title="Center V" onClick={() => alignSelected("center-v")}>
                    <AlignCenterHorizontal size={13} />
                  </button>
                  <button type="button" className="prop-icon-btn" title="Bottom" onClick={() => alignSelected("bottom")}>
                    <AlignEndHorizontal size={13} />
                  </button>
                  <button
                    type="button"
                    className="prop-icon-btn"
                    disabled={selectedIds.length < 3}
                    title="Distribute H"
                    onClick={() => alignSelected("distribute-h")}
                  >
                    <AlignHorizontalDistributeCenter size={13} />
                  </button>
                  <button
                    type="button"
                    className="prop-icon-btn"
                    disabled={selectedIds.length < 3}
                    title="Distribute V"
                    onClick={() => alignSelected("distribute-v")}
                  >
                    <AlignVerticalDistributeCenter size={13} />
                  </button>
                </div>

                {selectedText && (
                  <div className="prop-coord-grid">
                    <label className="prop-mini-field">
                      <span>X</span>
                      <input
                        type="number"
                        step={0.5}
                        value={Number((selectedText.u * pageWPt * PT_TO_MM).toFixed(1))}
                        onChange={(e) =>
                          patchSelectedText({ u: Math.max(0, Math.min(0.98, ((Number(e.target.value) || 0) * MM_TO_PT) / pageWPt)) })
                        }
                      />
                      <em>mm</em>
                    </label>
                    <label className="prop-mini-field">
                      <span>Y</span>
                      <input
                        type="number"
                        step={0.5}
                        value={Number((selectedText.v * pageHPt * PT_TO_MM).toFixed(1))}
                        onChange={(e) =>
                          patchSelectedText({ v: Math.max(0, Math.min(0.98, ((Number(e.target.value) || 0) * MM_TO_PT) / pageHPt)) })
                        }
                      />
                      <em>mm</em>
                    </label>
                    <label className="prop-mini-field">
                      <span>W</span>
                      <input
                        type="number"
                        min={5}
                        step={1}
                        value={Number((((selectedText.boxWidthU || selectedText.origRect?.uw || 0.2) * pageWPt) * PT_TO_MM).toFixed(1))}
                        onChange={(e) =>
                          patchSelectedText({
                            boxWidthU: Math.max(0.03, Math.min(0.98, ((Number(e.target.value) || 10) * MM_TO_PT) / pageWPt))
                          })
                        }
                      />
                      <em>mm</em>
                    </label>
                  </div>
                )}
              </div>
            )}

            {selectedText && (
              <div className="prop-card">
                <div className="prop-sec-head">
                  <span>{t("propSecFont") || (lang === "zh" ? "字体与字号" : "Font & Size")}</span>
                  <button
                    type="button"
                    className="ghost-btn"
                    style={{ height: 24, padding: "0 6px", fontSize: 12 }}
                    onClick={handleLoadSystemFonts}
                  >
                    {isDesktopEngine
                      ? lang === "zh"
                        ? `系统字库 (${nativeFonts.length})`
                        : `OS Fonts (${nativeFonts.length})`
                      : sysFonts.length
                        ? lang === "zh"
                          ? `本机字体 (${sysFonts.length})`
                          : `Local (${sysFonts.length})`
                        : lang === "zh"
                          ? "读取本机字体"
                          : "Local Fonts"}
                  </button>
                </div>

                {selectedText.isStrippedNative && (
                  <div
                    style={{
                      fontSize: 11.5,
                      padding: "5px 8px",
                      borderRadius: 6,
                      background: "var(--accent-soft)",
                      color: "var(--accent)",
                      fontWeight: 500
                    }}
                  >
                    {lang === "zh"
                      ? `${pdfiumReady ? "Google PDFium 原生直编 · 零遮罩" : "内容流原生直编 · 无遮罩"} · 矢量导出${selectedText.fillColor?.space === "cmyk" ? " · 保留 CMYK" : ""}`
                      : `${pdfiumReady ? "Google PDFium Direct Edit · Zero Mask" : "Native Stream Direct Edit · Zero Mask"} · Vector Export${selectedText.fillColor?.space === "cmyk" ? " · CMYK" : ""}`}
                  </div>
                )}

                <textarea
                  rows={2}
                  value={selectedText.text}
                  onChange={(e) => patchSelectedText({ text: e.target.value })}
                  style={{
                    width: "100%",
                    borderRadius: 8,
                    padding: "7px 9px",
                    fontSize: 12.5,
                    border: "none",
                    outline: "none",
                    background: "var(--bg-pill-rail)",
                    color: "var(--text-1)",
                    resize: "vertical"
                  }}
                />

                <select
                  className="prop-select"
                  value={
                    selectedText.nativeFaceId && !selectedText.fontKey?.startsWith("orig:")
                      ? `native:${selectedText.nativeFaceId}`
                      : selectedText.fontKey || selectedText.fontFamily || DEFAULT_FONTS[0]
                  }
                  onChange={(e) => void handleSelectFontChange(e.target.value)}
                >
                  {selectedText.origFontName && (
                    <option value={`orig:${selectedText.origFontName}`}>
                      {lang === "zh"
                        ? `原文档字体: ${selectedText.origFontName}${matchedFontsByOrig[selectedText.origFontName] ? ` → ${matchedFontsByOrig[selectedText.origFontName].family}` : ""}`
                        : `Original: ${selectedText.origFontName}`}
                    </option>
                  )}
                  <option value={DEFAULT_FONTS[0]}>{lang === "zh" ? "默认无衬线" : "System Sans"}</option>
                  <option value={DEFAULT_FONTS[1]}>{lang === "zh" ? "微软雅黑 / 苹方" : "YaHei / PingFang"}</option>
                  <option value={DEFAULT_FONTS[2]}>{lang === "zh" ? "宋体 / Serif" : "Songti / Serif"}</option>
                  <option value={DEFAULT_FONTS[3]}>{lang === "zh" ? "黑体 / Heiti" : "Heiti"}</option>
                  <option value={DEFAULT_FONTS[4]}>{lang === "zh" ? "楷体 / KaiTi" : "KaiTi"}</option>
                  <option value={DEFAULT_FONTS[5]}>Georgia / Times</option>
                  <option value={DEFAULT_FONTS[6]}>Courier Mono</option>
                  {nativeFonts.length > 0 && (
                    <optgroup label={lang === "zh" ? "系统原生字库 (矢量嵌入)" : "OS Native Fonts (Vector)"}>
                      {nativeFonts.map((f) => (
                        <option key={f.face_id} value={`native:${f.face_id}`}>
                          {f.family}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {!isDesktopEngine &&
                    sysFonts.map((f) => (
                      <option key={f} value={`local:${f}`}>
                        {f}
                      </option>
                    ))}
                </select>

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <div className="prop-stepper">
                    <button
                      type="button"
                      onClick={() => patchSelectedText({ fontPt: Math.max(6, Number((selectedText.fontPt - 1).toFixed(1))) })}
                    >
                      −
                    </button>
                    <input
                      type="number"
                      min={6}
                      max={144}
                      step={0.5}
                      value={Number(selectedText.fontPt.toFixed(1))}
                      onChange={(e) => patchSelectedText({ fontPt: Math.max(6, Number(e.target.value) || 12) })}
                    />
                    <span className="unit-txt">pt</span>
                    <button
                      type="button"
                      onClick={() => patchSelectedText({ fontPt: Math.min(144, Number((selectedText.fontPt + 1).toFixed(1))) })}
                    >
                      +
                    </button>
                  </div>

                  <div className="prop-style-toggles">
                    <button
                      type="button"
                      className={`prop-icon-btn${selectedText.bold ? " active" : ""}`}
                      title="Bold"
                      onClick={() => patchSelectedText({ bold: !selectedText.bold })}
                    >
                      <Bold size={13} />
                    </button>
                    <button
                      type="button"
                      className={`prop-icon-btn${selectedText.italic ? " active" : ""}`}
                      title="Italic"
                      onClick={() => patchSelectedText({ italic: !selectedText.italic })}
                    >
                      <Italic size={13} />
                    </button>
                    <button
                      type="button"
                      className={`prop-icon-btn${selectedText.underline ? " active" : ""}`}
                      title="Underline"
                      onClick={() => patchSelectedText({ underline: !selectedText.underline })}
                    >
                      <Underline size={13} />
                    </button>
                    <button
                      type="button"
                      className={`prop-icon-btn${selectedText.strike ? " active" : ""}`}
                      title="Strikethrough"
                      onClick={() => patchSelectedText({ strike: !selectedText.strike })}
                    >
                      <Strikethrough size={13} />
                    </button>
                  </div>
                </div>

                <div className="prop-size-presets">
                  {QUICK_SIZES.map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      className={`prop-chip-btn${Math.abs(selectedText.fontPt - sz) < 0.3 ? " active" : ""}`}
                      onClick={() => patchSelectedText({ fontPt: sz })}
                    >
                      {sz}
                    </button>
                  ))}
                </div>

                <div className="prop-sec-head" style={{ marginTop: 4 }}>
                  <span>{t("propSecPara") || (lang === "zh" ? "文本与段落对齐" : "Paragraph & Spacing")}</span>
                </div>

                <div className="prop-para-grid">
                  {(
                    [
                      ["left", AlignLeft, lang === "zh" ? "左对齐" : "Left"],
                      ["center", AlignCenter, lang === "zh" ? "居中" : "Center"],
                      ["right", AlignRight, lang === "zh" ? "右对齐" : "Right"],
                      ["justify", AlignJustify, lang === "zh" ? "两端对齐" : "Justify"]
                    ] as const
                  ).map(([al, IconComp, lbl]) => (
                    <button
                      key={al}
                      type="button"
                      className={`prop-para-btn${(selectedText.textAlign || "left") === al ? " active" : ""}`}
                      onClick={() => patchSelectedText({ textAlign: al })}
                    >
                      <IconComp size={13} />
                      <span>{lbl}</span>
                    </button>
                  ))}
                </div>

                <div className="prop-two-fields">
                  <label className="prop-mini-field">
                    <span>{lang === "zh" ? "行距" : "Line"}</span>
                    <input
                      type="number"
                      min={0.85}
                      max={3}
                      step={0.05}
                      value={selectedText.lineHeight ?? 1.08}
                      onChange={(e) => patchSelectedText({ lineHeight: Math.max(0.85, Number(e.target.value) || 1.15) })}
                    />
                    <em>×</em>
                  </label>
                  <label className="prop-mini-field">
                    <span>{lang === "zh" ? "字距" : "Track"}</span>
                    <input
                      type="number"
                      min={-4}
                      max={20}
                      step={0.5}
                      value={selectedText.letterSpacing ?? 0}
                      onChange={(e) => patchSelectedText({ letterSpacing: Number(e.target.value) || 0 })}
                    />
                    <em>pt</em>
                  </label>
                </div>

                <div className="prop-sec-head" style={{ marginTop: 4 }}>
                  <span>{t("propSecColor") || (lang === "zh" ? "色彩与遮底" : "Color & Background Mask")}</span>
                </div>

                <div className="prop-color-bar">
                  <input
                    type="color"
                    className="prop-color-well"
                    value={selectedText.color}
                    onChange={(e) => patchSelectedText({ color: e.target.value })}
                  />
                  <div className="prop-swatch-row">
                    {QUICK_SWATCHES.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        className={`prop-swatch${selectedText.color.toLowerCase() === hex ? " active" : ""}`}
                        style={{
                          background: hex,
                          border: hex === "#ffffff" ? "1px solid var(--border-strong)" : undefined
                        }}
                        onClick={() => patchSelectedText({ color: hex })}
                      />
                    ))}
                  </div>
                  <span className="prop-hex-txt">{selectedText.color.toUpperCase()}</span>
                </div>

                <div className="pop-row" style={{ fontSize: 12 }}>
                  <span>{lang === "zh" ? "不透明度" : "Opacity"}</span>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, maxWidth: 168 }}>
                    <input
                      type="range"
                      min={10}
                      max={100}
                      step={5}
                      value={Math.round((selectedText.opacity ?? 1) * 100)}
                      onChange={(e) => patchSelectedText({ opacity: (Number(e.target.value) || 100) / 100 })}
                      style={{ flex: 1, accentColor: "var(--accent)" }}
                    />
                    <span style={{ fontSize: 12, fontVariantNumeric: "tabular-nums", minWidth: 34, textAlign: "right" }}>
                      {Math.round((selectedText.opacity ?? 1) * 100)}%
                    </span>
                  </div>
                </div>

                <div className="pop-row" style={{ fontSize: 12 }}>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={selectedText.maskBg}
                      onChange={(e) => patchSelectedText({ maskBg: e.target.checked })}
                    />
                    <span>{lang === "zh" ? "遮盖原底层文字" : "Mask Original Text"}</span>
                  </label>
                  {selectedText.maskBg && (
                    <input
                      type="color"
                      className="prop-color-well"
                      value={selectedText.bgColor || "#ffffff"}
                      onChange={(e) => patchSelectedText({ bgColor: e.target.value })}
                    />
                  )}
                </div>
              </div>
            )}

            {selectedImg && (
              <div className="prop-card">
                <div className="prop-sec-head">
                  <span>{t("propSecImg") || (lang === "zh" ? "图片属性" : "Image Properties")}</span>
                </div>
                <button
                  type="button"
                  className="primary-btn"
                  style={{ width: "100%", justifyContent: "center", height: 36 }}
                  onClick={handleReplaceSelectedImage}
                >
                  <Replace size={14} />
                  <span>{t("replaceImgBtn") || (lang === "zh" ? "替换图片..." : "Replace Image...")}</span>
                </button>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <span style={{ fontSize: 12, color: "var(--text-2)" }}>
                    {lang === "zh" ? "画面填充方式" : "Image Fit"}
                  </span>
                  <div className="soft-pills" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)" }}>
                    {(
                      [
                        ["cover", lang === "zh" ? "铺满裁切" : "Cover"],
                        ["contain", lang === "zh" ? "完整适应" : "Contain"],
                        ["fill", lang === "zh" ? "拉伸填满" : "Fill"]
                      ] as const
                    ).map(([m, lbl]) => (
                      <button
                        key={m}
                        type="button"
                        className={`soft-pill${selectedImg.fitMode === m ? " active" : ""}`}
                        onClick={() => patchSelectedImg({ fitMode: m })}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="prop-two-btns">
                  <button
                    type="button"
                    className={`prop-action-btn${selectedImg.flipX ? " active" : ""}`}
                    onClick={() => patchSelectedImg({ flipX: !selectedImg.flipX })}
                  >
                    <FlipHorizontal size={13} />
                    <span>{lang === "zh" ? "水平翻转" : "Flip H"}</span>
                  </button>
                  <button
                    type="button"
                    className={`prop-action-btn${selectedImg.flipY ? " active" : ""}`}
                    onClick={() => patchSelectedImg({ flipY: !selectedImg.flipY })}
                  >
                    <FlipVertical size={13} />
                    <span>{lang === "zh" ? "垂直翻转" : "Flip V"}</span>
                  </button>
                </div>
                {selectedImg.origId && (
                  <button
                    id="propImgRestoreBtn"
                    type="button"
                    className="prop-action-btn"
                    onClick={() => {
                      updateSlotEdits(safeIdx, {
                        imgEdits: imgEdits.filter((im) => im.id !== selectedImg.id)
                      });
                      setSelectedIds([]);
                      pushToast(lang === "zh" ? "已恢复原图" : "Restored original image", "info");
                    }}
                  >
                    <RefreshCw size={13} />
                    <span>{t("restoreImgBtn")}</span>
                  </button>
                )}
              </div>
            )}

            {(selectedText || selectedImg) && (
              <div className="prop-two-btns">
                <button type="button" className="prop-action-btn" onClick={duplicateSelected}>
                  <Copy size={13} />
                  <span>{t("propDupBtn") || (lang === "zh" ? "复制元素" : "Duplicate")}</span>
                </button>
                <button type="button" className="prop-action-btn danger" onClick={deleteSelectedObject}>
                  <Trash2 size={13} />
                  <span>{t("propDelBtn") || (lang === "zh" ? "删除所选" : "Delete")}</span>
                </button>
              </div>
            )}
          </aside>
          </>
        ) : (
          <button
            type="button"
            className="reopen-preview-tab"
            title={lang === "zh" ? "展开右侧属性栏" : "Expand Property Inspector"}
            onClick={() => setPropsOpen(true)}
          >
            <PanelRightOpen size={16} />
          </button>
        )}
      </div>
    </div>
  );
}
