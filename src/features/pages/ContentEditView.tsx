import React, { useEffect, useRef, useState } from "react";
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalDistributeCenter,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalDistributeCenter,
  Bold,
  Download,
  FlipHorizontal,
  FlipVertical,
  ImagePlus,
  Italic,
  Redo2,
  RotateCw,
  Trash2,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut
} from "lucide-react";
import { PDFLib, pdfjsLib } from "@/core/pdf-runtime";
import { ShibaImageEdit, ShibaPrepress } from "@/core/engines";
import { openFilesWithPicker, saveBlobToDisk } from "@/platform/files";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";

interface TextEditItem {
  id: string;
  origSpanId?: string;
  u: number;
  v: number;
  text: string;
  fontPt: number;
  fontFamily?: string;
  ascent?: number;
  color: string;
  bold: boolean;
  italic: boolean;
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
  const { lang, pushToast, t } = useUiStore();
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
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [textSpans, setTextSpans] = useState<any[]>([]);
  const [origImages, setOrigImages] = useState<OrigImageBox[]>([]);
  const [sysFonts, setSysFonts] = useState<string[]>([]);
  const [placingNewText, setPlacingNewText] = useState(false);
  const [exporting, setExporting] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    kind: "text" | "img" | "resize-img";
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

  // Render base PDF page + image edits + text edits onto canvas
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
        if (ed.text) {
          const px = Math.max(10, (ed.fontPt || 14) * (dst.width / 595));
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
  }, [safeIdx, slot, edits, imgEdits, getSlotPreviewCanvas]);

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

  // Ctrl + Wheel canvas zoom
  const handleWheel = (ev: React.WheelEvent) => {
    if (!ev.ctrlKey && !ev.metaKey) return;
    ev.preventDefault();
    setZoom((z) => Math.max(0.5, Math.min(2.4, Number((z + (ev.deltaY < 0 ? 0.12 : -0.12)).toFixed(2)))));
  };

  const handleClickOriginalSpan = (span: any) => {
    const existing = edits.find((e) => e.origSpanId === span.id);
    if (existing) {
      setSelectedIds([existing.id]);
      return;
    }
    const id = `tx_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    const newEd: TextEditItem = {
      id,
      origSpanId: span.id,
      u: span.u,
      v: span.v,
      text: span.str,
      fontPt: span.fontPt || 12,
      ascent: span.ascent || 0.85,
      color: "#181817",
      bold: Boolean(span.bold),
      italic: Boolean(span.italic),
      maskBg: true,
      bgColor: "#ffffff",
      origRect: span.maskRect || { u: span.u, v: span.v, uw: span.uw, vh: span.vh }
    };
    updateSlotEdits(safeIdx, { edits: [...edits, newEd] });
    setSelectedIds([id]);
  };

  const handleStageClick = (ev: React.MouseEvent<HTMLDivElement>) => {
    if (!placingNewText || !stageRef.current) return;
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
      color: "#181817",
      bold: false,
      italic: false,
      maskBg: false,
      bgColor: "#ffffff"
    };
    updateSlotEdits(safeIdx, { edits: [...edits, newEd] });
    setSelectedIds([id]);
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
      imgEdits: imgEdits.map((e) => (e.id === selectedImg.id ? { ...e, ...patch } : e))
    });
  };

  const startDrag = (
    ev: React.PointerEvent,
    kind: "text" | "img" | "resize-img",
    item: { id: string; u: number; v: number; uw?: number; vh?: number }
  ) => {
    ev.stopPropagation();
    (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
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
      origUw: item.uw,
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

  const alignSelected = (op: "left" | "center-h" | "right" | "top" | "center-v" | "bottom" | "dist-h" | "dist-v") => {
    if (selectedIds.length < 2) return;
    const targets = edits.filter((e) => selectedIds.includes(e.id));
    if (targets.length < 2) return;

    if (op === "dist-h" && targets.length >= 3) {
      const sorted = [...targets].sort((a, b) => a.u - b.u);
      const minU = sorted[0].u;
      const maxU = sorted[sorted.length - 1].u;
      const step = (maxU - minU) / (sorted.length - 1);
      const mapU = new Map(sorted.map((item, idx) => [item.id, minU + idx * step]));
      updateSlotEdits(safeIdx, { edits: edits.map((e) => (mapU.has(e.id) ? { ...e, u: mapU.get(e.id)! } : e)) });
      return;
    }
    if (op === "dist-v" && targets.length >= 3) {
      const sorted = [...targets].sort((a, b) => a.v - b.v);
      const minV = sorted[0].v;
      const maxV = sorted[sorted.length - 1].v;
      const step = (maxV - minV) / (sorted.length - 1);
      const mapV = new Map(sorted.map((item, idx) => [item.id, minV + idx * step]));
      updateSlotEdits(safeIdx, { edits: edits.map((e) => (mapV.has(e.id) ? { ...e, v: mapV.get(e.id)! } : e)) });
      return;
    }

    if (op === "left" || op === "center-h" || op === "right") {
      const targetU =
        op === "left"
          ? Math.min(...targets.map((e) => e.u))
          : op === "right"
            ? Math.max(...targets.map((e) => e.u))
            : targets.reduce((s, e) => s + e.u, 0) / targets.length;
      updateSlotEdits(safeIdx, { edits: edits.map((e) => (selectedIds.includes(e.id) ? { ...e, u: targetU } : e)) });
    } else {
      const targetV =
        op === "top"
          ? Math.min(...targets.map((e) => e.v))
          : op === "bottom"
            ? Math.max(...targets.map((e) => e.v))
            : targets.reduce((s, e) => s + e.v, 0) / targets.length;
      updateSlotEdits(safeIdx, { edits: edits.map((e) => (selectedIds.includes(e.id) ? { ...e, v: targetV } : e)) });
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

        // Render text edits cleanly (hi-res PNG raster stamp guarantees 100% CJK + Bold/Italic fidelity!)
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
            const scale = 4;
            const fontPt = ed.fontPt || 14;
            const lines = ed.text.split("\n");
            const measureCv = document.createElement("canvas");
            const mCtx = measureCv.getContext("2d")!;
            const fam = ed.fontFamily || DEFAULT_FONTS[0];
            const fontCss = `${ed.italic ? "italic " : ""}${ed.bold ? "700" : "400"} ${fontPt * scale}px ${fam}`;
            mCtx.font = fontCss;
            let maxW = 16;
            lines.forEach((l) => {
              maxW = Math.max(maxW, mCtx.measureText(l).width);
            });
            const lineH = fontPt * scale * 1.18;
            measureCv.width = Math.ceil(maxW + 12);
            measureCv.height = Math.ceil(lines.length * lineH + 12);
            const tCtx = measureCv.getContext("2d")!;
            tCtx.font = fontCss;
            tCtx.fillStyle = ed.color || "#181817";
            tCtx.textBaseline = "alphabetic";
            const asc = ed.ascent || 0.84;
            lines.forEach((ln, li) => {
              tCtx.fillText(ln, 2, fontPt * scale * asc + li * lineH);
            });
            const blob = await new Promise<Blob | null>((res) => measureCv.toBlob(res, "image/png"));
            if (blob) {
              const pngBytes = new Uint8Array(await blob.arrayBuffer());
              const emb = await outDoc.embedPng(pngBytes);
              const ptW = measureCv.width / scale;
              const ptH = measureCv.height / scale;
              pg.drawImage(emb, {
                x: ed.u * width,
                y: (1 - ed.v) * height - ptH,
                width: ptW,
                height: ptH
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
      pushToast(lang === "zh" ? "已导出原位编辑 PDF（完整支持中文）" : "Exported edited PDF", "success");
    } catch (err: any) {
      pushToast(t("errExportPdf") + (err?.message || String(err)), "error");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
      <header className="top-action-strip">
        <div className="strip-left" style={{ gap: 6, flexWrap: "wrap" }}>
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
          </button>
          <button type="button" className="ghost-btn" onClick={() => deleteSlot(safeIdx)}>
            <Trash2 size={14} />
          </button>
          <button type="button" className="ghost-btn" disabled={!undoStack.length} onClick={undo} title="Ctrl+Z">
            <Undo2 size={14} />
          </button>
          <button type="button" className="ghost-btn" disabled={!redoStack.length} onClick={redo} title="Ctrl+Shift+Z">
            <Redo2 size={14} />
          </button>

          {selectedIds.length >= 2 && (
            <div className="soft-pills">
              <button type="button" className="soft-pill" title="Left" onClick={() => alignSelected("left")}>
                <AlignStartVertical size={13} />
              </button>
              <button type="button" className="soft-pill" title="Center H" onClick={() => alignSelected("center-h")}>
                <AlignCenterVertical size={13} />
              </button>
              <button type="button" className="soft-pill" title="Right" onClick={() => alignSelected("right")}>
                <AlignEndVertical size={13} />
              </button>
              <button type="button" className="soft-pill" title="Top" onClick={() => alignSelected("top")}>
                <AlignStartHorizontal size={13} />
              </button>
              <button type="button" className="soft-pill" title="Center V" onClick={() => alignSelected("center-v")}>
                <AlignCenterHorizontal size={13} />
              </button>
              <button type="button" className="soft-pill" title="Bottom" onClick={() => alignSelected("bottom")}>
                <AlignEndHorizontal size={13} />
              </button>
              {selectedIds.length >= 3 && (
                <>
                  <button type="button" className="soft-pill" title="Distribute H" onClick={() => alignSelected("dist-h")}>
                    <AlignHorizontalDistributeCenter size={13} />
                  </button>
                  <button type="button" className="soft-pill" title="Distribute V" onClick={() => alignSelected("dist-v")}>
                    <AlignVerticalDistributeCenter size={13} />
                  </button>
                </>
              )}
            </div>
          )}

          <div style={{ display: "inline-flex", alignItems: "center", gap: 4, marginLeft: 4 }}>
            <button type="button" className="ghost-btn icon-only-btn" onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.15).toFixed(2)))}>
              <ZoomOut size={13} />
            </button>
            <span style={{ fontSize: 12, minWidth: 38, textAlign: "center" }}>{Math.round(zoom * 100)}%</span>
            <button type="button" className="ghost-btn icon-only-btn" onClick={() => setZoom((z) => Math.min(2.4, +(z + 0.15).toFixed(2)))}>
              <ZoomIn size={13} />
            </button>
          </div>

          <div style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
            <button type="button" className="ghost-btn" disabled={safeIdx <= 0} onClick={() => setActiveSlotIdx(safeIdx - 1)}>
              ←
            </button>
            <span>
              P{safeIdx + 1}/{pages.length}
            </span>
            <button
              type="button"
              className="ghost-btn"
              disabled={safeIdx >= pages.length - 1}
              onClick={() => setActiveSlotIdx(safeIdx + 1)}
            >
              →
            </button>
          </div>
        </div>

        <div className="strip-right">
          <button type="button" className="primary-btn" disabled={exporting} onClick={handleExportEdited}>
            <Download size={14} />
            <span>{lang === "zh" ? "导出编辑结果" : "Export Edited PDF"}</span>
          </button>
        </div>
      </header>

      <div style={{ flex: 1, display: "flex", minHeight: 0, overflow: "hidden" }}>
        <div
          className="stage-viewport"
          onWheel={handleWheel}
          onPointerMove={onStagePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          style={{ flex: 1, overflow: "auto", padding: 24, display: "grid", placeItems: "center" }}
        >
          <div
            ref={stageRef}
            onClick={handleStageClick}
            style={{
              position: "relative",
              display: "inline-block",
              width: `${Math.round(640 * zoom)}px`,
              maxWidth: "none",
              cursor: placingNewText ? "crosshair" : "default",
              boxShadow: "0 10px 32px rgba(0,0,0,0.18)",
              borderRadius: 6,
              overflow: "hidden",
              background: "#fff"
            }}
          >
            <canvas ref={canvasRef} style={{ width: "100%", height: "auto", display: "block" }} />

            {/* Clickable / Drop-to-Replace Original PDF Embedded Image Hotspots */}
            {!placingNewText &&
              origImages.map((ob) => (
                <div
                  key={ob.id}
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
                    e.currentTarget.style.background = "rgba(37,99,235,0.12)";
                    e.currentTarget.style.borderColor = "rgba(37,99,235,0.55)";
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
              return (
                <div
                  key={im.id}
                  onPointerDown={(ev) => startDrag(ev, "img", im)}
                  style={{
                    position: "absolute",
                    left: `${im.u * 100}%`,
                    top: `${im.v * 100}%`,
                    width: `${im.uw * 100}%`,
                    height: `${im.vh * 100}%`,
                    border: isSel ? "2px solid #2563eb" : "1px dashed rgba(37,99,235,0.5)",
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
                        background: "#2563eb",
                        border: "2px solid #fff",
                        cursor: "nwse-resize"
                      }}
                    />
                  )}
                </div>
              );
            })}

            {/* Draggable Text Edit Boxes */}
            {edits.map((ed) => {
              const isSel = selectedIds.includes(ed.id);
              return (
                <div
                  key={ed.id}
                  onPointerDown={(ev) => startDrag(ev, "text", ed)}
                  style={{
                    position: "absolute",
                    left: `${ed.u * 100}%`,
                    top: `${ed.v * 100}%`,
                    minWidth: 28,
                    minHeight: 18,
                    padding: "2px 4px",
                    border: isSel ? "1.5px solid #2563eb" : "1px dashed rgba(37,99,235,0.4)",
                    borderRadius: 3,
                    cursor: "move",
                    background: isSel ? "rgba(37,99,235,0.06)" : "transparent"
                  }}
                />
              );
            })}
          </div>
        </div>

        {/* Right Properties Inspector */}
        <aside
          style={{
            width: 310,
            flex: "0 0 310px",
            borderLeft: "1px solid var(--border)",
            padding: 16,
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: 12
          }}
        >
          <div style={{ fontSize: 12, opacity: 0.72 }}>
            {lang === "zh"
              ? `提示：直接点击画布上任意原有文字即可原位修改（检测到 ${textSpans.length} 处文字）`
              : `Tip: Click any existing PDF text on canvas to edit in-place (${textSpans.length} spans)`}
          </div>

          {selectedText && (
            <div
              style={{
                padding: 12,
                borderRadius: 10,
                border: "1px solid var(--border)",
                background: "var(--surface)",
                display: "flex",
                flexDirection: "column",
                gap: 10,
                fontSize: 12
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontWeight: 600 }}>
                <span>{lang === "zh" ? "文字属性" : "Text Properties"}</span>
                <button
                  type="button"
                  className="ghost-btn icon-only-btn"
                  style={{ width: 24, height: 24 }}
                  onClick={() => {
                    updateSlotEdits(safeIdx, { edits: edits.filter((x) => x.id !== selectedText.id) });
                    setSelectedIds([]);
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
              <textarea
                rows={3}
                value={selectedText.text}
                onChange={(e) => patchSelectedText({ text: e.target.value })}
                style={{ width: "100%", borderRadius: 6, padding: 6, fontSize: 13 }}
              />
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <select
                  value={selectedText.fontFamily || DEFAULT_FONTS[0]}
                  onChange={(e) => patchSelectedText({ fontFamily: e.target.value })}
                  style={{ flex: 1, height: 28, borderRadius: 6, fontSize: 11, minWidth: 0 }}
                >
                  <option value={DEFAULT_FONTS[0]}>{lang === "zh" ? "默认无衬线" : "System Sans"}</option>
                  <option value={DEFAULT_FONTS[1]}>{lang === "zh" ? "微软雅黑 / 苹方" : "YaHei / PingFang"}</option>
                  <option value={DEFAULT_FONTS[2]}>{lang === "zh" ? "宋体 / Serif" : "Songti / Serif"}</option>
                  <option value={DEFAULT_FONTS[3]}>{lang === "zh" ? "黑体 / Heiti" : "Heiti"}</option>
                  <option value={DEFAULT_FONTS[4]}>{lang === "zh" ? "楷体 / KaiTi" : "KaiTi"}</option>
                  <option value={DEFAULT_FONTS[5]}>Georgia / Times</option>
                  <option value={DEFAULT_FONTS[6]}>Courier Mono</option>
                  {sysFonts.map((f) => (
                    <option key={f} value={`"${f}", sans-serif`}>
                      {f}
                    </option>
                  ))}
                </select>
                <button type="button" className="ghost-btn" style={{ height: 28, fontSize: 11, padding: "0 8px" }} onClick={handleLoadSystemFonts}>
                  {lang === "zh" ? "本机字体" : "Fonts"}
                </button>
              </div>
              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                <input
                  type="number"
                  min={6}
                  max={96}
                  value={Math.round(selectedText.fontPt)}
                  onChange={(e) => patchSelectedText({ fontPt: Number(e.target.value) || 12 })}
                  style={{ width: 56, height: 28, borderRadius: 6, padding: "0 6px" }}
                />
                <button
                  type="button"
                  className={`ghost-btn icon-only-btn${selectedText.bold ? " active" : ""}`}
                  onClick={() => patchSelectedText({ bold: !selectedText.bold })}
                >
                  <Bold size={13} />
                </button>
                <button
                  type="button"
                  className={`ghost-btn icon-only-btn${selectedText.italic ? " active" : ""}`}
                  onClick={() => patchSelectedText({ italic: !selectedText.italic })}
                >
                  <Italic size={13} />
                </button>
                <input
                  type="color"
                  value={selectedText.color}
                  onChange={(e) => patchSelectedText({ color: e.target.value })}
                />
              </div>
              <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <input
                  type="checkbox"
                  checked={selectedText.maskBg}
                  onChange={(e) => patchSelectedText({ maskBg: e.target.checked })}
                />
                <span>{lang === "zh" ? "遮盖原位底色" : "Mask original background"}</span>
                {selectedText.maskBg && (
                  <input
                    type="color"
                    value={selectedText.bgColor || "#ffffff"}
                    onChange={(e) => patchSelectedText({ bgColor: e.target.value })}
                  />
                )}
              </label>
            </div>
          )}

          {selectedImg && (
            <div
              style={{
                padding: 12,
                borderRadius: 10,
                border: "1px solid var(--border)",
                background: "var(--surface)",
                display: "flex",
                flexDirection: "column",
                gap: 10,
                fontSize: 12
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontWeight: 600 }}>
                <span>{lang === "zh" ? "图片属性" : "Image Properties"}</span>
                <button
                  type="button"
                  className="ghost-btn icon-only-btn"
                  style={{ width: 24, height: 24 }}
                  onClick={() => {
                    updateSlotEdits(safeIdx, { imgEdits: imgEdits.filter((x) => x.id !== selectedImg.id) });
                    setSelectedIds([]);
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
              <div className="soft-pills">
                {(["cover", "contain", "fill"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`soft-pill${selectedImg.fitMode === m ? " active" : ""}`}
                    onClick={() => patchSelectedImg({ fitMode: m })}
                  >
                    {m}
                  </button>
                ))}
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  className={`ghost-btn${selectedImg.flipX ? " active" : ""}`}
                  onClick={() => patchSelectedImg({ flipX: !selectedImg.flipX })}
                >
                  <FlipHorizontal size={13} />
                </button>
                <button
                  type="button"
                  className={`ghost-btn${selectedImg.flipY ? " active" : ""}`}
                  onClick={() => patchSelectedImg({ flipY: !selectedImg.flipY })}
                >
                  <FlipVertical size={13} />
                </button>
                <button type="button" className="ghost-btn" onClick={handleReplaceSelectedImage}>
                  {lang === "zh" ? "替换图片" : "Replace"}
                </button>
              </div>
            </div>
          )}

          <div style={{ fontWeight: 600, fontSize: 12, marginTop: 4 }}>
            {lang === "zh" ? `本页编辑层 (${edits.length + imgEdits.length})` : `Page Layers (${edits.length + imgEdits.length})`}
          </div>
          {edits.map((ed) => (
            <div
              key={ed.id}
              onClick={() => setSelectedIds([ed.id])}
              style={{
                padding: "7px 10px",
                borderRadius: 7,
                border: selectedIds.includes(ed.id) ? "1.5px solid #2563eb" : "1px solid var(--border)",
                fontSize: 12,
                cursor: "pointer",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap"
              }}
            >
              T · {ed.text || "(empty)"}
            </div>
          ))}
          {imgEdits.map((im, idx) => (
            <div
              key={im.id}
              onClick={() => setSelectedIds([im.id])}
              style={{
                padding: "7px 10px",
                borderRadius: 7,
                border: selectedIds.includes(im.id) ? "1.5px solid #2563eb" : "1px solid var(--border)",
                fontSize: 12,
                cursor: "pointer"
              }}
            >
              IMG #{idx + 1} ({im.fitMode})
            </div>
          ))}
        </aside>
      </div>
    </div>
  );
}
