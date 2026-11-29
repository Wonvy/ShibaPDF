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
import { openFilesWithPicker, saveBlobToDisk } from "@/platform/files";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";

const MM_TO_PT = 72.0 / 25.4;
const PT_TO_MM = 25.4 / 72.0;

interface TextEditItem {
  id: string;
  origSpanId?: string;
  u: number;
  v: number;
  text: string;
  fontPt: number;
  fontFamily?: string;
  fontKey?: string;
  fontWeight?: number;
  ascent?: number;
  color: string;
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
  const [textSpans, setTextSpans] = useState<any[]>([]);
  const [origImages, setOrigImages] = useState<OrigImageBox[]>([]);
  const [sysFonts, setSysFonts] = useState<string[]>([]);
  const [placingNewText, setPlacingNewText] = useState(false);
  const [marqueeBox, setMarqueeBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [exporting, setExporting] = useState(false);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const inlineEditorRef = useRef<HTMLDivElement | null>(null);
  const suppressNextStageClickRef = useRef(false);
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
  const imgEdits: ImageEditItem[] = (slot?.imgEdits as ImageEditItem[]) || [];
  const primarySelectedId = selectedIds[selectedIds.length - 1] || null;
  const selectedText = edits.find((e) => e.id === primarySelectedId) || null;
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

  // Sync Right Status Bar
  useEffect(() => {
    if (!slot) return;
    const wMm = Math.round(pageWPt * PT_TO_MM);
    const hMm = Math.round(pageHPt * PT_TO_MM);
    let mainMsg =
      lang === "zh"
        ? `点击画布任意原有文字即可原位改字（本页检出 ${textSpans.length} 处文字） · 支持拖入图片原位替换`
        : `Click any existing PDF text on canvas to edit in-place (${textSpans.length} spans) · Drop image to replace`;
    if (editingTextId && selectedText) {
      mainMsg =
        lang === "zh"
          ? `原位改字 (${Math.round(selectedText.fontPt)}pt) · 拖边框移动 · 点空白处完成或按 Esc 退出`
          : `Editing text (${Math.round(selectedText.fontPt)}pt) · Drag border to move · Click outside or Esc to finish`;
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
  }, [slot, safeIdx, pages.length, pageWPt, pageHPt, zoom, textSpans.length, editingTextId, selectedText, selectedImg, lang, t, setRightStatus]);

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

  // Render base PDF page + image edits + rich typography text edits onto canvas
  useEffect(() => {
    if (!slot) return;
    let cancelled = false;
    void (async () => {
      const cv = await getSlotPreviewCanvas(safeIdx);
      if (cancelled || !cv || !canvasRef.current) return;
      const dst = canvasRef.current;
      dst.width = cv.width;
      dst.height = cv.height;
      const ctx = dst.getContext("2d")!;
      ctx.drawImage(cv, 0, 0);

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
        if (ed.maskBg && ed.origRect) {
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
            () => ed.fontFamily || DEFAULT_FONTS[0]
          );
        } else if (ed.text) {
          const px = Math.max(8, (ed.fontPt || 14) * scale);
          const fam = ed.fontFamily || DEFAULT_FONTS[0];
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
  }, [safeIdx, slot, edits, imgEdits, editingTextId, pageWPt, getSlotPreviewCanvas]);

  // Extract clickable in-place PDF text spans & original embedded image hotspots
  useEffect(() => {
    if (!slot) return;
    const doc = sourceDocs.get(slot.docId);
    if (!doc) return;
    let cancelled = false;
    void (async () => {
      try {
        const [spans, imgs] = await Promise.all([
          ShibaPrepress?.extractPageTextSpans ? ShibaPrepress.extractPageTextSpans(doc.pdfJsDoc, slot.origIdx + 1) : [],
          extractOriginalImageBoxes(doc.pdfJsDoc, slot.origIdx + 1)
        ]);
        if (!cancelled) {
          setTextSpans(spans || []);
          setOrigImages(imgs || []);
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
  }, [slot?.docId, slot?.origIdx, sourceDocs]);

  const handleLoadSystemFonts = async () => {
    const q = (window as any).queryLocalFonts;
    if (typeof q !== "function") {
      pushToast(t("sysFontsUnsupported"), "warn");
      return;
    }
    try {
      const list = await q();
      const families = Array.from(new Set<string>(list.map((f: any) => String(f.family || "")).filter(Boolean))).sort();
      setSysFonts(families);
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

  const buildEditFromSpan = (span: any): TextEditItem => ({
    id: `tx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    origSpanId: span.id,
    u: span.u,
    v: span.v,
    text: span.str,
    fontPt: span.fontPt || 12,
    fontFamily: span.origFontName ? `"${span.origFontName}", ${DEFAULT_FONTS[0]}` : undefined,
    fontKey: span.fontKey,
    fontWeight: span.fontWeight || (span.bold ? 700 : 400),
    ascent: span.ascent || 0.85,
    color: "#000000",
    bold: Boolean(span.bold),
    italic: Boolean(span.italic),
    textAlign: "left",
    lineHeight: 1.08,
    letterSpacing: 0,
    opacity: 1,
    boxWidthU: span.uw ? Math.max(0.04, span.uw) : undefined,
    maskBg: true,
    bgColor: "#ffffff",
    origRect: span.maskRect || { u: span.u, v: span.v, uw: span.uw, vh: span.vh }
  });

  const handleClickOriginalSpan = (span: any) => {
    const existing = edits.find((e) => e.origSpanId === span.id);
    if (existing) {
      setSelectedIds([existing.id]);
      setEditingTextId(existing.id);
      return;
    }
    const newEd = buildEditFromSpan(span);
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

      // If no existing edits matched, promote up to 24 intersected original PDF text spans
      if (hitIds.length === 0 && (slot?.extraRot || 0) === 0) {
        const promoted: TextEditItem[] = [];
        stageEl.querySelectorAll<HTMLElement>(".pdf-text-hit[data-span-id]").forEach((hEl) => {
          const r = hEl.getBoundingClientRect();
          if (r.right >= mLeft && r.left <= mRight && r.bottom >= mTop && r.top <= mBottom) {
            const sp = textSpans.find((s) => s.id === hEl.dataset.spanId);
            if (sp && !edits.some((e) => e.origSpanId === sp.id)) {
              promoted.push(buildEditFromSpan(sp));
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
      bgColor: "#ffffff"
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
    updateSlotEdits(safeIdx, {
      edits: edits.map((e) => (e.id === selectedText.id ? { ...e, ...patch } : e))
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

  const deleteSelectedObject = () => {
    if (!selectedIds.length) return;
    const selSet = new Set(selectedIds);
    updateSlotEdits(safeIdx, {
      edits: edits.filter((x) => !selSet.has(x.id)),
      imgEdits: imgEdits.filter((x) => !selSet.has(x.id))
    });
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
        const selSet = new Set(selectedIds);
        updateSlotEdits(safeIdx, {
          edits: edits.filter((x) => !selSet.has(x.id)),
          imgEdits: imgEdits.filter((x) => !selSet.has(x.id))
        });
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
          edits: edits.map((e) => (selSet.has(e.id) ? { ...e, u: Math.max(0, Math.min(0.98, e.u + du)), v: Math.max(0, Math.min(0.98, e.v + dv)) } : e)),
          imgEdits: imgEdits.map((im) =>
            selSet.has(im.id) ? { ...im, u: Math.max(0, Math.min(0.98, im.u + du)), v: Math.max(0, Math.min(0.98, im.v + dv)) } : im
          )
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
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
        edits: edits.map((e) => (e.id === d.id ? { ...e, u: nextU, v: nextV } : e))
      });
    } else if (d.kind === "resize-text") {
      const nextBoxW = Math.max(0.04, Math.min(0.98 - d.origU, (d.origUw || 0.2) + du));
      updateSlotEdits(safeIdx, {
        edits: edits.map((e) => (e.id === d.id ? { ...e, boxWidthU: nextBoxW } : e))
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
        .filter((e) => selectedIds.includes(e.id))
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
      updateSlotEdits(safeIdx, { edits: clonedEdits, imgEdits: clonedImgs });
    }
  };

  const handleExportEdited = async () => {
    setExporting(true);
    try {
      const mergedBytes = await buildWorkspacePdfBytes();
      const outDoc = await PDFLib.PDFDocument.load(mergedBytes, { ignoreEncryption: true });

      for (let i = 0; i < pages.length; i++) {
        const s = pages[i];
        const pg = outDoc.getPage(i);
        const { width, height } = pg.getSize();
        const crop = { x: 0, y: 0, width, height };

        if (s.imgEdits?.length && ShibaImageEdit?.applySlotImageEditsToPdfPage) {
          await ShibaImageEdit.applySlotImageEditsToPdfPage(
            outDoc,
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

        for (const ed of (s.edits || []) as TextEditItem[]) {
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
          if (ed.text && ed.text.trim()) {
            if (ShibaEditProps?.renderRichTextStampPng) {
              const stamp = ShibaEditProps.renderRichTextStampPng(
                ed,
                width,
                () => ed.fontFamily || DEFAULT_FONTS[0]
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

      const bytes = await outDoc.save({ useObjectStreams: true });
      const stem = (sourceDocs.get(docOrder[0])?.name || "ShibaPDF").replace(/\.pdf$/i, "");
      await saveBlobToDisk(
        new Blob([bytes as unknown as BlobPart], { type: "application/pdf" }),
        `${stem}_edited.pdf`
      );
      pushToast(lang === "zh" ? "已导出原位编辑 PDF（完整支持中文与富文本排版）" : "Exported edited PDF", "success");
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

              {/* Clickable Original PDF Text Spans Overlay for Zero-Shift In-Place Editing */}
              {!placingNewText &&
                textSpans.map((sp) => (
                  <div
                    key={sp.id}
                    className="pdf-text-hit"
                    data-span-id={sp.id}
                    title={lang === "zh" ? `点击原位编辑: ${sp.str}` : `Click to edit: ${sp.str}`}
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
              {edits.map((ed) => {
                const isSel = selectedIds.includes(ed.id);
                const isMulti = selectedIds.length >= 2 && isSel;
                const isEditing = editingTextId === ed.id;
                const fontCssPx = Math.max(8, (ed.fontPt || 14) * (stageCssW / pageWPt));
                const boxW = ed.boxWidthU ? `${Math.max(4, ed.boxWidthU * 100)}%` : ed.origRect ? `${Math.max(4, ed.origRect.uw * 100)}%` : undefined;
                const boxH = ed.origRect ? `${Math.max(1.5, ed.origRect.vh * 100)}%` : undefined;

                return (
                  <div
                    key={ed.id}
                    data-edit-id={ed.id}
                    className={`text-box-wrap${isMulti ? " multi-selected" : ""}`}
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
                      top: `${ed.v * 100}%`,
                      minWidth: boxW || 32,
                      width: ed.boxWidthU ? `${ed.boxWidthU * 100}%` : undefined,
                      minHeight: boxH || Math.round(fontCssPx * 1.15),
                      padding: 0,
                      border: isEditing || isSel ? "1.5px solid var(--accent)" : "1px dashed var(--accent-ring)",
                      borderRadius: 3,
                      cursor: isEditing ? "text" : "move",
                      background: isEditing
                        ? ed.maskBg
                          ? ed.bgColor || "#ffffff"
                          : "rgba(255, 255, 255, 0.85)"
                        : isSel
                          ? "var(--accent-soft)"
                          : "transparent",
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
                        contentEditable
                        suppressContentEditableWarning
                        spellCheck={false}
                        onInput={(ev) => {
                          const nextText = ev.currentTarget.innerText.replace(/\r\n/g, "\n");
                          updateSlotEdits(safeIdx, {
                            edits: edits.map((item) => (item.id === ed.id ? { ...item, text: nextText } : item))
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
                          lineHeight: ed.lineHeight ?? 1.15,
                          letterSpacing: ed.letterSpacing ? `${ed.letterSpacing * (stageCssW / pageWPt)}px` : undefined,
                          textAlign: ed.textAlign || "left",
                          textDecoration: `${ed.underline ? "underline " : ""}${ed.strike ? "line-through" : ""}`.trim() || "none",
                          opacity: ed.opacity ?? 1,
                          fontFamily: ed.fontFamily || DEFAULT_FONTS[0],
                          fontWeight: ed.bold ? 700 : 400,
                          fontStyle: ed.italic ? "italic" : "normal",
                          color: ed.color || "#000000",
                          whiteSpace: "pre-wrap",
                          wordBreak: "break-word",
                          minWidth: 24,
                          padding: "0 2px"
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
                    {sysFonts.length
                      ? lang === "zh"
                        ? `本机字体 (${sysFonts.length})`
                        : `Local (${sysFonts.length})`
                      : lang === "zh"
                        ? "读取本机字体"
                        : "Local Fonts"}
                  </button>
                </div>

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
                  value={selectedText.fontFamily || DEFAULT_FONTS[0]}
                  onChange={(e) => patchSelectedText({ fontFamily: e.target.value })}
                >
                  <option value={DEFAULT_FONTS[0]}>{lang === "zh" ? "默认无衬线" : "System Sans"}</option>
                  <option value={DEFAULT_FONTS[1]}>{lang === "zh" ? "微软雅黑 / 苹方" : "YaHei / PingFang"}</option>
                  <option value={DEFAULT_FONTS[2]}>{lang === "zh" ? "宋体 / Serif" : "Songti / Serif"}</option>
                  <option value={DEFAULT_FONTS[3]}>{lang === "zh" ? "黑体 / Heiti" : "Heiti"}</option>
                  <option value={DEFAULT_FONTS[4]}>{lang === "zh" ? "楷体 / KaiTi" : "KaiTi"}</option>
                  <option value={DEFAULT_FONTS[5]}>Georgia / Times</option>
                  <option value={DEFAULT_FONTS[6]}>Courier Mono</option>
                  {selectedText.fontFamily && !DEFAULT_FONTS.includes(selectedText.fontFamily) && !sysFonts.some((f) => `"${f}", sans-serif` === selectedText.fontFamily) && (
                    <option value={selectedText.fontFamily}>{selectedText.fontFamily.split(",")[0].replace(/"/g, "")}</option>
                  )}
                  {sysFonts.map((f) => (
                    <option key={f} value={`"${f}", sans-serif`}>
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
