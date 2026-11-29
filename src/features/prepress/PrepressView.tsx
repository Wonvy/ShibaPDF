import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Info,
  LayoutGrid,
  Maximize2,
  Minus,
  PanelLeft,
  PanelRight,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Scissors,
  SlidersHorizontal
} from "lucide-react";
import { PDFLib } from "@/core/pdf-runtime";
import { ShibaImpose, ShibaPrepress } from "@/core/engines";
import { saveBlobToDisk } from "@/platform/files";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore, type PageSlot } from "@/store/useWorkspaceStore";
import { BleedView } from "./BleedView";

const MM_TO_PT = 72.0 / 25.4;
const PT_TO_MM = 25.4 / 72.0;

function normVisualToPdfRect(
  crop: { x: number; y: number; width: number; height: number },
  totalRot: number,
  r: { u: number; v: number; uw: number; vh: number }
) {
  const rot = ((totalRot % 360) + 360) % 360;
  if (rot === 90) {
    return { x: crop.x + r.v * crop.width, y: crop.y + r.u * crop.height, w: r.vh * crop.width, h: r.uw * crop.height };
  }
  if (rot === 180) {
    return {
      x: crop.x + (1 - r.u - r.uw) * crop.width,
      y: crop.y + r.v * crop.height,
      w: r.uw * crop.width,
      h: r.vh * crop.height
    };
  }
  if (rot === 270) {
    return {
      x: crop.x + (1 - r.v - r.vh) * crop.width,
      y: crop.y + (1 - r.u - r.uw) * crop.height,
      w: r.vh * crop.width,
      h: r.uw * crop.height
    };
  }
  return {
    x: crop.x + r.u * crop.width,
    y: crop.y + (1 - r.v - r.vh) * crop.height,
    w: r.uw * crop.width,
    h: r.vh * crop.height
  };
}

function SheetPreviewCard({
  sheet,
  idx,
  targetCssW,
  cropMarks,
  blankLabel
}: {
  sheet: any;
  idx: number;
  targetCssW: number;
  cropMarks: boolean;
  blankLabel: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const getSlotPreviewCanvas = useWorkspaceStore((s) => s.getSlotPreviewCanvas);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!canvasRef.current || !ShibaImpose?.renderImposedSheetPreview) return;
      const renderUnitFn = async (unit: any) => {
        const baseCv = await getSlotPreviewCanvas(unit.slotIdx);
        if (!baseCv) return null;
        const u = typeof unit.u === "number" ? unit.u : 0;
        const v = typeof unit.v === "number" ? unit.v : 0;
        const uw = typeof unit.uw === "number" ? unit.uw : 1;
        const vh = typeof unit.vh === "number" ? unit.vh : 1;
        if (u === 0 && v === 0 && uw === 1 && vh === 1) return baseCv;
        const cropped = document.createElement("canvas");
        const sx = Math.round(u * baseCv.width);
        const sy = Math.round(v * baseCv.height);
        const sw = Math.max(1, Math.round(uw * baseCv.width));
        const sh = Math.max(1, Math.round(vh * baseCv.height));
        cropped.width = sw;
        cropped.height = sh;
        cropped.getContext("2d")!.drawImage(baseCv, sx, sy, sw, sh, 0, 0, sw, sh);
        return cropped;
      };
      if (!cancelled) {
        await ShibaImpose.renderImposedSheetPreview(
          canvasRef.current,
          sheet,
          targetCssW,
          renderUnitFn,
          cropMarks,
          blankLabel
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sheet, targetCssW, cropMarks, blankLabel, getSlotPreviewCanvas]);

  const wMm = sheet.wPt ? Math.round(sheet.wPt * PT_TO_MM) : Math.round(sheet.wMm || 0);
  const hMm = sheet.hPt ? Math.round(sheet.hPt * PT_TO_MM) : Math.round(sheet.hMm || 0);
  const duplexTag =
    sheet.duplexSide === "front" ? "正面 Front" : sheet.duplexSide === "back" ? "背面 Back" : "";

  return (
    <div className="impose-sheet-card">
      <div
        style={{
          width: "100%",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          fontSize: 12,
          color: "var(--text-2)"
        }}
      >
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <strong style={{ color: "var(--text-1)" }}>
            #{idx + 1} · {sheet.pageSummary || `Sheet ${idx + 1}`}
          </strong>
          {duplexTag && <span className="duplex-pill">{duplexTag}</span>}
        </div>
        <span style={{ fontVariantNumeric: "tabular-nums" }}>
          {wMm} × {hMm} mm
        </span>
      </div>
      <canvas ref={canvasRef} style={{ width: "100%", height: "auto", borderRadius: 4, background: "#fff" }} />
    </div>
  );
}

function SplitSeqThumbCard({
  item,
  outIdx,
  totalCount,
  moveFirstToLast,
  bleed,
  bleedMode,
  wMm,
  hMm,
  lang,
  onClick
}: {
  item: { slotIdx: number; half: "full" | "left" | "right"; label: string };
  outIdx: number;
  totalCount: number;
  moveFirstToLast: boolean;
  bleed: { top: number; bottom: number; left: number; right: number };
  bleedMode: "trim" | "keep";
  wMm: number;
  hMm: number;
  lang: string;
  onClick: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const { pages, sourceDocs, getSlotPreviewCanvas } = useWorkspaceStore();
  const slot = pages[item.slotIdx];

  useEffect(() => {
    if (!slot) return;
    let cancelled = false;
    void (async () => {
      const baseCv = await getSlotPreviewCanvas(item.slotIdx);
      if (cancelled || !baseCv || !canvasRef.current) return;
      const orig = sourceDocs.get(slot.docId)?.origPages[slot.origIdx];
      const isRot90 = orig ? ((orig.rot + slot.extraRot) % 180) !== 0 : false;
      const wPt = orig ? (isRot90 ? orig.hPt : orig.wPt) : 595;
      const hPt = orig ? (isRot90 ? orig.wPt : orig.hPt) : 842;

      let u0 = 0;
      let u1 = 1;
      let v0 = 0;
      let v1 = 1;
      if (item.half === "left") u1 = 0.5;
      else if (item.half === "right") u0 = 0.5;

      if (bleedMode === "trim") {
        const bT = Math.min(0.45, (bleed.top * MM_TO_PT) / Math.max(1, hPt));
        const bB = Math.min(0.45, (bleed.bottom * MM_TO_PT) / Math.max(1, hPt));
        const bL = Math.min(0.45, (bleed.left * MM_TO_PT) / Math.max(1, wPt));
        const bR = Math.min(0.45, (bleed.right * MM_TO_PT) / Math.max(1, wPt));
        v0 = bT;
        v1 = Math.max(v0 + 0.05, 1 - bB);
        if (item.half === "left") {
          u0 = bL;
          u1 = Math.max(u0 + 0.05, 0.5);
        } else if (item.half === "right") {
          u0 = 0.5;
          u1 = Math.max(u0 + 0.05, 1 - bR);
        } else {
          u0 = bL;
          u1 = Math.max(u0 + 0.05, 1 - bR);
        }
      }

      const sx = Math.round(u0 * baseCv.width);
      const sy = Math.round(v0 * baseCv.height);
      const sw = Math.max(1, Math.round((u1 - u0) * baseCv.width));
      const sh = Math.max(1, Math.round((v1 - v0) * baseCv.height));

      const dst = canvasRef.current;
      const targetW = 240;
      const targetH = Math.max(40, Math.round((sh / sw) * targetW));
      dst.width = targetW;
      dst.height = targetH;
      const ctx = dst.getContext("2d")!;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.drawImage(baseCv, sx, sy, sw, sh, 0, 0, targetW, targetH);
    })();
    return () => {
      cancelled = true;
    };
  }, [item.slotIdx, item.half, slot, sourceDocs, bleed, bleedMode, getSlotPreviewCanvas]);

  const roleTag =
    outIdx === 0
      ? lang === "zh"
        ? "封面"
        : "Cover"
      : outIdx === totalCount - 1 && moveFirstToLast
        ? lang === "zh"
          ? "封底"
          : "Back"
        : item.label;

  return (
    <div className="split-seq-card" onClick={onClick} style={{ cursor: "pointer" }}>
      <canvas
        ref={canvasRef}
        style={{ width: "100%", height: "auto", borderRadius: 2, background: "#fff", boxShadow: "var(--shadow-paper)" }}
      />
      <div className="split-seq-meta" style={{ width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span>
          P{outIdx + 1} · {roleTag}
        </span>
        <span style={{ opacity: 0.72, fontVariantNumeric: "tabular-nums" }}>
          {Math.round(wMm)}×{Math.round(hMm)}
        </span>
      </div>
    </div>
  );
}

export function PrepressView() {
  const { prepressSub, lang, rightWidth, setRightWidth, pushToast, t, openFlipbook, setInfoModalOpen, setRightStatus } =
    useUiStore();
  const { pages, sourceDocs, docOrder, getSlotPreviewCanvas, buildWorkspacePdfBytes } = useWorkspaceStore();

  // Imposition params (all 6 modes with visual SVG schematics & dockable sidebar!)
  const [imposeType, setImposeType] = useState<"booklet" | "perfect" | "spread2up" | "fold" | "nup" | "steprepeat">("booklet");
  const [imposeView, setImposeView] = useState<"grid" | "single">("grid");
  const [imposeGridScale, setImposeGridScale] = useState<number>(1.0);
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [sheetPreset, setSheetPreset] = useState<string>("auto");
  const [nup, setNup] = useState<number>(4);
  const [sigPages, setSigPages] = useState<number>(8);
  const [spineGrindMm, setSpineGrindMm] = useState<number>(0);
  const [firstCoverAlone, setFirstCoverAlone] = useState<boolean>(true);
  const [foldPanels, setFoldPanels] = useState<number>(3);
  const [gutterMm, setGutterMm] = useState<number>(0);
  const [cropMarks, setCropMarks] = useState<boolean>(true);
  const [autoSplitSpreads, setAutoSplitSpreads] = useState<boolean>(true);
  const [spreadFirstBackFront, setSpreadFirstBackFront] = useState<boolean>(true);
  const [spreadBleedMm, setSpreadBleedMm] = useState<number>(0);
  const [imposeK100, setImposeK100] = useState<boolean>(true);
  const [imposeDrawerOpen, setImposeDrawerOpen] = useState<boolean>(true);
  const [imposeDockSide, setImposeDockSide] = useState<"right" | "left">("right");

  // Split params (independent 4-side bleed + trim/keep + LTR/RTL + landscape-only + popover)
  const [bleed, setBleed] = useState({ top: 3, bottom: 3, left: 3, right: 3 });
  const [bleedMode, setBleedMode] = useState<"trim" | "keep">("trim");
  const [independentBleed, setIndependentBleed] = useState<boolean>(false);
  const [splitPopoverOpen, setSplitPopoverOpen] = useState<boolean>(false);
  const [readingDir, setReadingDir] = useState<"ltr" | "rtl">("ltr");
  const [onlyLandscape, setOnlyLandscape] = useState<boolean>(true);
  const [moveFirstToLast, setMoveFirstToLast] = useState<boolean>(true);
  const [splitK100, setSplitK100] = useState<boolean>(true);
  const [splitTab, setSplitTab] = useState<"spread" | "sequence">("spread");
  const [splitPreviewIdx, setSplitPreviewIdx] = useState<number>(0);
  const [splitZoom, setSplitZoom] = useState<number>(1.0);
  const splitCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const splitPopRef = useRef<HTMLDivElement | null>(null);

  // K100 preview state
  const [k100PreviewIdx, setK100PreviewIdx] = useState<number>(0);
  const [k100Zoom, setK100Zoom] = useState<number>(1.0);
  const k100CanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [working, setWorking] = useState(false);

  const bindingSvgs: Record<string, string> = useMemo(
    () => (ShibaImpose?.getBindingMethodSvgs ? ShibaImpose.getBindingMethodSvgs() : {}),
    []
  );

  const stem = (sourceDocs.get(docOrder[0])?.name || "ShibaPDF").replace(/\.pdf$/i, "");

  const handleImposeSplitterDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    ev.preventDefault();
    const target = ev.currentTarget;
    target.classList.add("dragging");
    document.body.classList.add("is-resizing-col");

    const computeW = (clientX: number) => {
      if (imposeDockSide === "left") {
        const railRight = document.getElementById("leftRail")?.getBoundingClientRect().right || 0;
        return clientX - railRight;
      }
      return window.innerWidth - clientX;
    };

    const onMove = (mv: PointerEvent) => {
      setRightWidth(computeW(mv.clientX));
    };
    const onEnd = (up: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      target.classList.remove("dragging");
      document.body.classList.remove("is-resizing-col");
      if (up.type === "pointerup") setRightWidth(computeW(up.clientX));
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  };

  const getSlotSizePt = (slot: PageSlot) => {
    const doc = sourceDocs.get(slot.docId);
    const orig = doc?.origPages[slot.origIdx];
    if (!orig) return { wPt: 595, hPt: 842 };
    const totalRot = ((orig.rot + slot.extraRot) % 360 + 360) % 360;
    const isRot90 = (totalRot % 180) !== 0;
    const wPt = isRot90 ? orig.hPt : orig.wPt;
    const hPt = isRot90 ? orig.wPt : orig.hPt;

    const pb = doc?.preflight?.pageBoxes?.[slot.origIdx];
    if (pb?.hasTrimBox && pb.trimBox && pb.cropBox) {
      const tb = pb.trimBox;
      const cb = pb.cropBox;
      const physL = Math.max(0, tb.x - cb.x);
      const physB = Math.max(0, tb.y - cb.y);
      const physR = Math.max(0, cb.x + cb.width - (tb.x + tb.width));
      const physT = Math.max(0, cb.y + cb.height - (tb.y + tb.height));
      let vis = { left: physL, right: physR, top: physT, bottom: physB };
      if (totalRot === 90) vis = { top: physL, bottom: physR, left: physB, right: physT };
      else if (totalRot === 180) vis = { left: physR, right: physL, top: physB, bottom: physT };
      else if (totalRot === 270) vis = { bottom: physL, top: physR, right: physB, left: physT };

      if (vis.left > 0.5 || vis.right > 0.5 || vis.top > 0.5 || vis.bottom > 0.5) {
        return { wPt, hPt, trimInsetPt: vis };
      }
    }

    return { wPt, hPt };
  };

  const plan = useMemo(() => {
    if (prepressSub !== "impose" || !pages.length || !ShibaImpose?.computeImpositionPlan) return null;
    return ShibaImpose.computeImpositionPlan(pages, getSlotSizePt, {
      type: imposeType,
      sheetPreset,
      nup,
      sigPages,
      spineGrindMm,
      firstCoverAlone,
      foldPanels,
      gutterMm,
      cropMarks,
      autoSplitSpreads,
      spreadFirstBackFront,
      spreadBleedMm
    });
  }, [
    prepressSub,
    pages,
    sourceDocs,
    imposeType,
    sheetPreset,
    nup,
    sigPages,
    spineGrindMm,
    firstCoverAlone,
    foldPanels,
    gutterMm,
    cropMarks,
    autoSplitSpreads,
    spreadFirstBackFront,
    spreadBleedMm
  ]);

  // Close split settings popover on outside click
  useEffect(() => {
    if (!splitPopoverOpen) return;
    const onDocDown = (ev: MouseEvent) => {
      if (splitPopRef.current && !splitPopRef.current.contains(ev.target as Node)) {
        setSplitPopoverOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, [splitPopoverOpen]);

  // Split sequence calculation (for both Spread Preview badges and Sequence Grid)
  const splitSeqItems = useMemo(() => {
    const seqItems: { slotIdx: number; half: "full" | "left" | "right"; label: string; wMm: number; hMm: number }[] = [];
    const trimW = bleedMode === "trim" ? bleed.left + bleed.right : 0;
    const trimH = bleedMode === "trim" ? bleed.top + bleed.bottom : 0;
    const trimLeft = bleedMode === "trim" ? bleed.left : 0;
    const trimRight = bleedMode === "trim" ? bleed.right : 0;

    pages.forEach((slot, i) => {
      const sz = getSlotSizePt(slot);
      const wMm = sz.wPt * PT_TO_MM;
      const hMm = sz.hPt * PT_TO_MM;
      const isLandscape = sz.wPt > sz.hPt * 1.15;
      if (onlyLandscape && !isLandscape) {
        seqItems.push({
          slotIdx: i,
          half: "full",
          label: `S${i + 1}`,
          wMm: Math.max(10, wMm - trimW),
          hMm: Math.max(10, hMm - trimH)
        });
      } else {
        const leftItem = {
          slotIdx: i,
          half: "left" as const,
          label: `S${i + 1}-L`,
          wMm: Math.max(10, wMm / 2 - trimLeft),
          hMm: Math.max(10, hMm - trimH)
        };
        const rightItem = {
          slotIdx: i,
          half: "right" as const,
          label: `S${i + 1}-R`,
          wMm: Math.max(10, wMm / 2 - trimRight),
          hMm: Math.max(10, hMm - trimH)
        };
        if (readingDir === "rtl") seqItems.push(rightItem, leftItem);
        else seqItems.push(leftItem, rightItem);
      }
    });
    if (moveFirstToLast && seqItems.length > 2) {
      const first = seqItems.shift()!;
      seqItems.push(first);
    }
    return seqItems;
  }, [pages, sourceDocs, onlyLandscape, readingDir, moveFirstToLast, bleed, bleedMode]);

  // Render Split Spread Preview Canvas
  useEffect(() => {
    if (prepressSub !== "split" || splitTab !== "spread" || !pages.length) return;
    let cancelled = false;
    void (async () => {
      const idx = Math.min(splitPreviewIdx, pages.length - 1);
      const cv = await getSlotPreviewCanvas(idx);
      if (cancelled || !cv || !splitCanvasRef.current) return;
      const dst = splitCanvasRef.current;
      dst.width = cv.width;
      dst.height = cv.height;
      const ctx = dst.getContext("2d")!;
      ctx.drawImage(cv, 0, 0);
    })();
    return () => {
      cancelled = true;
    };
  }, [prepressSub, splitTab, splitPreviewIdx, pages, getSlotPreviewCanvas]);

  // Render K100 Preview Canvas
  useEffect(() => {
    if (prepressSub !== "k100" || !pages.length) return;
    let cancelled = false;
    void (async () => {
      const idx = Math.min(k100PreviewIdx, pages.length - 1);
      const cv = await getSlotPreviewCanvas(idx);
      if (cancelled || !cv || !k100CanvasRef.current) return;
      const dst = k100CanvasRef.current;
      dst.width = cv.width;
      dst.height = cv.height;
      dst.getContext("2d")!.drawImage(cv, 0, 0);
    })();
    return () => {
      cancelled = true;
    };
  }, [prepressSub, k100PreviewIdx, pages, getSlotPreviewCanvas]);

  // Update unified Right Status Bar per Prepress sub-mode
  useEffect(() => {
    if (!pages.length) return;
    if (prepressSub === "impose") {
      const sheets = plan?.sheets || [];
      const safeIdx = Math.min(activeSheetIdx, Math.max(0, sheets.length - 1));
      const modeNames: Record<string, string> = {
        booklet: lang === "zh" ? "骑马钉画册" : "Saddle-Stitch",
        perfect: lang === "zh" ? "无线胶装折手" : "Perfect Binding",
        spread2up: lang === "zh" ? "蝴蝶对裱跨页" : "2-Up Lay-Flat",
        fold: lang === "zh" ? "折页宣传单" : "Brochure Fold",
        nup: lang === "zh" ? "多联顺序拼" : "Sequential N-Up",
        steprepeat: lang === "zh" ? "同版连晒拼" : "Step & Repeat"
      };
      setRightStatus({
        badge: t("navSubImpose"),
        badgeKind: "default",
        main:
          lang === "zh"
            ? `${modeNames[imposeType]} · 生成 ${sheets.length} 个大版印张${cropMarks ? " · 含裁切角线" : ""}${imposeK100 ? " · 转单黑 K100" : ""}${plan?.didSplitSpreads ? ` · 跨页已拆单页 (${plan.logicalUnits?.length}P)` : ""}`
            : `${modeNames[imposeType]} · ${sheets.length} press sheet(s)${cropMarks ? " · Crop marks" : ""}${imposeK100 ? " · K100" : ""}`,
        meta:
          plan && sheets.length
            ? `${imposeView === "grid" ? `${sheets.length}/${sheets.length}` : `${safeIdx + 1}/${sheets.length}`} · ${plan.sheetWMm?.toFixed(0)}×${plan.sheetHMm?.toFixed(0)}mm · ${Math.round(imposeGridScale * 100)}%`
            : ""
      });
    } else if (prepressSub === "split") {
      const idx = Math.min(splitPreviewIdx, pages.length - 1);
      const bleedStr =
        bleed.top === bleed.bottom && bleed.left === bleed.right && bleed.top === bleed.left
          ? `${bleed.top}mm`
          : `${bleed.top}/${bleed.right}/${bleed.bottom}/${bleed.left}mm`;
      const sampleItem = splitSeqItems[0];
      const singleDim = sampleItem ? `${Math.round(sampleItem.wMm)}×${Math.round(sampleItem.hMm)}mm` : "";
      setRightStatus({
        badge: t("navSubSplit"),
        badgeKind: "default",
        main:
          lang === "zh"
            ? `原稿 ${pages.length} 页 ➜ 拆分为 ${splitSeqItems.length} 个单页 · 四周出血 ${bleedStr}（${bleedMode === "trim" ? "裁除出血" : "保留外出血"}）${singleDim ? ` · 单页成品 ${singleDim}` : ""}`
            : `${pages.length} source -> ${splitSeqItems.length} single page(s) · Bleed ${bleedStr} (${bleedMode})`,
        meta: `P${idx + 1}/${pages.length} · ${Math.round(splitZoom * 100)}%`
      });
    } else {
      const idx = Math.min(k100PreviewIdx, pages.length - 1);
      const sz = getSlotSizePt(pages[idx]);
      setRightStatus({
        badge: t("navSubK100"),
        badgeKind: "default",
        main:
          lang === "zh"
            ? "无损改写四色黑 / RGB 文字为 CMYK 纯黑 K100，完整保留矢量、渐变与透明阴影"
            : "Lossless conversion of rich black & RGB text to Pure K100 while preserving vectors & transparency",
        meta: `P${idx + 1}/${pages.length} · ${Math.round(sz.wPt * PT_TO_MM)}×${Math.round(sz.hPt * PT_TO_MM)}mm`
      });
    }
  }, [
    prepressSub,
    pages,
    sourceDocs,
    plan,
    imposeType,
    cropMarks,
    imposeK100,
    imposeView,
    activeSheetIdx,
    imposeGridScale,
    splitPreviewIdx,
    splitSeqItems,
    bleed,
    bleedMode,
    splitZoom,
    k100PreviewIdx,
    lang,
    t,
    setRightStatus
  ]);

  const handleExportImposed = async () => {
    if (!plan) return;
    setWorking(true);
    try {
      const mergedBytes = await buildWorkspacePdfBytes();
      const preparedDoc = await PDFLib.PDFDocument.load(mergedBytes, { ignoreEncryption: true });
      if (imposeK100 && ShibaPrepress?.applyPureBlackK100ToDoc) {
        ShibaPrepress.applyPureBlackK100ToDoc(preparedDoc);
      }
      const outBytes = await ShibaImpose.exportImposedPdfBytes(preparedDoc, plan, cropMarks, normVisualToPdfRect);
      await saveBlobToDisk(
        new Blob([outBytes as unknown as BlobPart], { type: "application/pdf" }),
        `${stem}_impose_${imposeType}.pdf`
      );
      pushToast(lang === "zh" ? "拼版 PDF 导出成功" : "Imposed PDF exported", "success");
    } catch (err: any) {
      pushToast(t("errExportPdf") + (err?.message || String(err)), "error");
    } finally {
      setWorking(false);
    }
  };

  const handleExportSplit = async () => {
    setWorking(true);
    try {
      const mergedBytes = await buildWorkspacePdfBytes();
      const srcDoc = await PDFLib.PDFDocument.load(mergedBytes, { ignoreEncryption: true });
      if (splitK100 && ShibaPrepress?.applyPureBlackK100ToDoc) {
        ShibaPrepress.applyPureBlackK100ToDoc(srcDoc);
      }

      const outDoc = await PDFLib.PDFDocument.create();
      const bTop = bleedMode === "trim" ? Math.max(0, bleed.top) * MM_TO_PT : 0;
      const bBottom = bleedMode === "trim" ? Math.max(0, bleed.bottom) * MM_TO_PT : 0;
      const bLeft = bleedMode === "trim" ? Math.max(0, bleed.left) * MM_TO_PT : 0;
      const bRight = bleedMode === "trim" ? Math.max(0, bleed.right) * MM_TO_PT : 0;
      const srcCount = srcDoc.getPageCount();
      const generated: any[] = [];

      for (let i = 0; i < srcCount; i++) {
        const srcPg = srcDoc.getPage(i);
        const { width, height } = srcPg.getSize();
        const isLandscape = width > height * 1.15;

        if (onlyLandscape && !isLandscape) {
          const [cp] = await outDoc.copyPages(srcDoc, [i]);
          if (bleedMode === "trim" && (bTop || bBottom || bLeft || bRight)) {
            const wTrim = Math.max(10, width - bLeft - bRight);
            const hTrim = Math.max(10, height - bTop - bBottom);
            cp.setCropBox(bLeft, bBottom, wTrim, hTrim);
            cp.setMediaBox(bLeft, bBottom, wTrim, hTrim);
          }
          generated.push(cp);
          continue;
        }

        const [leftPg, rightPg] = await outDoc.copyPages(srcDoc, [i, i]);
        const midX = width / 2;
        const hTrim = Math.max(10, height - bTop - bBottom);
        leftPg.setCropBox(bLeft, bBottom, Math.max(10, midX - bLeft), hTrim);
        leftPg.setMediaBox(bLeft, bBottom, Math.max(10, midX - bLeft), hTrim);
        rightPg.setCropBox(midX, bBottom, Math.max(10, midX - bRight), hTrim);
        rightPg.setMediaBox(midX, bBottom, Math.max(10, midX - bRight), hTrim);

        if (readingDir === "rtl") generated.push(rightPg, leftPg);
        else generated.push(leftPg, rightPg);
      }

      if (moveFirstToLast && generated.length > 2) {
        const first = generated.shift();
        generated.push(first);
      }
      generated.forEach((pg) => outDoc.addPage(pg));

      const outBytes = await outDoc.save({ useObjectStreams: true });
      await saveBlobToDisk(
        new Blob([outBytes as unknown as BlobPart], { type: "application/pdf" }),
        `${stem}_split_${generated.length}P.pdf`
      );
      pushToast(
        lang === "zh" ? `已无损拆分导出 ${generated.length} 单页` : `Split into ${generated.length} single pages`,
        "success"
      );
    } catch (err: any) {
      pushToast(t("errExportPdf") + (err?.message || String(err)), "error");
    } finally {
      setWorking(false);
    }
  };

  const handleExportK100 = async () => {
    setWorking(true);
    try {
      const mergedBytes = await buildWorkspacePdfBytes();
      const pdfDoc = await PDFLib.PDFDocument.load(mergedBytes, { ignoreEncryption: true });
      ShibaPrepress.applyPureBlackK100ToDoc(pdfDoc);
      const outBytes = await pdfDoc.save({ useObjectStreams: true });
      await saveBlobToDisk(
        new Blob([outBytes as unknown as BlobPart], { type: "application/pdf" }),
        `${stem}_pure_K100.pdf`
      );
      pushToast(lang === "zh" ? "已无损转换纯单色黑 K100 PDF" : "Exported Pure K100 PDF", "success");
    } catch (err: any) {
      pushToast(t("errExportPdf") + (err?.message || String(err)), "error");
    } finally {
      setWorking(false);
    }
  };

  // =========================================================================
  // SUB-VIEW 1: PRINT IMPOSITION (6 Visual SVG Modes + Dockable Sidebar)
  // =========================================================================
  if (prepressSub === "impose") {
    const sheets = plan?.sheets || [];
    const safeSheetIdx = Math.min(activeSheetIdx, Math.max(0, sheets.length - 1));

    const methodItems = [
      {
        id: "booklet" as const,
        title: t("bindBooklet") || (lang === "zh" ? "骑马钉画册" : "Saddle-Stitch"),
        sub: t("bindBookletSub") || (lang === "zh" ? "整本套帖对折 · 书脊钉装" : "Nested fold · center staple")
      },
      {
        id: "perfect" as const,
        title: t("bindPerfect") || (lang === "zh" ? "无线胶装 / 锁线" : "Perfect / Sewn"),
        sub: t("bindPerfectSub") || (lang === "zh" ? "分帖叠装 · 铣背胶订" : "Signatures · spine grind")
      },
      {
        id: "spread2up" as const,
        title: t("bindSpread") || (lang === "zh" ? "蝴蝶对裱跨页" : "Lay-Flat Spread"),
        sub: t("bindSpreadSub") || (lang === "zh" ? "180°平摊 · 相册画册" : "180° flat · photo album")
      },
      {
        id: "fold" as const,
        title: t("bindFold") || (lang === "zh" ? "折页宣传单" : "Brochure Fold"),
        sub: t("bindFoldSub") || (lang === "zh" ? "对折/三折/四折 · 折线" : "Bi/Tri/Quad fold panels")
      },
      {
        id: "nup" as const,
        title: t("bindNup") || (lang === "zh" ? "多联顺序拼" : "Sequential N-Up"),
        sub: t("bindNupSub") || (lang === "zh" ? "P1~Pn 排版 · 讲义卡片" : "P1~Pn grid · handouts")
      },
      {
        id: "steprepeat" as const,
        title: t("bindRepeat") || (lang === "zh" ? "同版连晒拼" : "Step & Repeat"),
        sub: t("bindRepeatSub") || (lang === "zh" ? "单页重复 · 名片传单" : "Same page repeat · cards")
      }
    ];

    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, position: "relative" }}>
        <header className="top-action-strip">
          <div className="strip-left" style={{ gap: 6, flexWrap: "nowrap" }}>
            <div className="soft-pills">
              <button
                type="button"
                className={`soft-pill${imposeView === "grid" ? " active" : ""}`}
                onClick={() => setImposeView("grid")}
              >
                <LayoutGrid size={13} />
                <span>{t("impViewGrid") || (lang === "zh" ? "多版总览" : "Sheet Grid")}</span>
              </button>
              <button
                type="button"
                className={`soft-pill${imposeView === "single" ? " active" : ""}`}
                onClick={() => setImposeView("single")}
              >
                <Maximize2 size={13} />
                <span>{t("impViewSingle") || (lang === "zh" ? "单版精查" : "Single Sheet")}</span>
              </button>
            </div>

            {plan?.hasAnySpread && (
              <button
                type="button"
                className={`ghost-btn${autoSplitSpreads ? " active" : ""}`}
                title={lang === "zh" ? "切换是否自动将跨页原稿拆为单页" : "Toggle auto-splitting spreads"}
                onClick={() => setAutoSplitSpreads((v) => !v)}
              >
                <Scissors size={13} />
                <span>
                  {autoSplitSpreads
                    ? lang === "zh"
                      ? `跨页已拆单页 (${plan.logicalUnits?.length || 0}P)`
                      : `Spreads Split (${plan.logicalUnits?.length || 0}P)`
                    : lang === "zh"
                      ? "保留原跨页"
                      : "Keep Spreads"}
                </span>
              </button>
            )}

            <button
              type="button"
              className={`ghost-btn${imposeDrawerOpen ? " active" : ""}`}
              onClick={() => setImposeDrawerOpen((v) => !v)}
            >
              <SlidersHorizontal size={13} />
              <span>{t("imposeSidebarBtn") || (lang === "zh" ? "拼版侧栏" : "Impose Sidebar")}</span>
            </button>
          </div>

          <div className="strip-right" style={{ gap: 7 }}>
            {plan && sheets.length > 0 && (
              <span
                id="dimSummaryText"
                className="dim-summary-txt"
                style={{ cursor: "pointer" }}
                title="Ctrl+D"
                onClick={() => setInfoModalOpen(true)}
              >
                {lang === "zh"
                  ? `${sheets.length} 版 · ${plan.sheetWMm?.toFixed(0)}×${plan.sheetHMm?.toFixed(0)}mm`
                  : `${sheets.length} Sheet(s) · ${plan.sheetWMm?.toFixed(0)}×${plan.sheetHMm?.toFixed(0)}mm`}
              </span>
            )}
            <button id="openFlipbookBtn" type="button" className="ghost-btn" onClick={openFlipbook}>
              <BookOpen size={14} />
              <span>{t("playFlipbookBtn")}</span>
            </button>
            <button
              type="button"
              className="ghost-btn"
              title="Ctrl+D"
              onClick={() => setInfoModalOpen(true)}
            >
              <Info size={14} />
              <span>{t("docInfoShort")}</span>
            </button>
            <button className="primary-btn" type="button" disabled={working || !plan} onClick={handleExportImposed}>
              <Download size={14} />
              <span>
                {lang === "zh" ? "导出拼版大版 PDF" : `Export Imposed (${sheets.length})`}
              </span>
            </button>
          </div>
        </header>

        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: imposeDockSide === "left" ? "row-reverse" : "row",
            minHeight: 0,
            overflow: "hidden",
            position: "relative"
          }}
        >
          <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0, position: "relative" }}>
            <div
              className="stage-viewport align-top"
              style={{ flex: 1, overflow: "auto", padding: "20px 28px 80px", display: "block" }}
              onWheel={(ev) => {
                if (!ev.ctrlKey && !ev.metaKey) return;
                ev.preventDefault();
                setImposeGridScale((s) => Math.max(0.65, Math.min(1.6, Number((s + (ev.deltaY < 0 ? 0.1 : -0.1)).toFixed(2)))));
              }}
            >
              {imposeView === "grid" ? (
                <div
                  className="clean-grid impose-grid"
                  style={{
                    margin: "0 auto",
                    "--imp-min-w": `${Math.round(380 * imposeGridScale)}px`
                  } as React.CSSProperties}
                >
                  {sheets.map((sheet: any, idx: number) => (
                    <div
                      key={idx}
                      onClick={() => {
                        setActiveSheetIdx(idx);
                        setImposeView("single");
                      }}
                    >
                      <SheetPreviewCard
                        sheet={sheet}
                        idx={idx}
                        targetCssW={Math.round(440 * imposeGridScale)}
                        cropMarks={cropMarks}
                        blankLabel={lang === "zh" ? "空白页" : "Blank"}
                      />
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ maxWidth: 940, margin: "0 auto", display: "flex", flexDirection: "column", gap: 12 }}>
                  {sheets[safeSheetIdx] && (
                    <SheetPreviewCard
                      sheet={sheets[safeSheetIdx]}
                      idx={safeSheetIdx}
                      targetCssW={860}
                      cropMarks={cropMarks}
                      blankLabel={lang === "zh" ? "空白页" : "Blank"}
                    />
                  )}
                </div>
              )}
            </div>

            {/* Bottom Floating Zoom / Pager Pill */}
            <div className="floating-pager" style={{ bottom: 16 }}>
              {imposeView === "single" ? (
                <>
                  <button
                    type="button"
                    className="pager-btn"
                    disabled={safeSheetIdx <= 0}
                    onClick={() => setActiveSheetIdx((i) => Math.max(0, i - 1))}
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <span className="pager-text">
                    {safeSheetIdx + 1} / {sheets.length}
                  </span>
                  <button
                    type="button"
                    className="pager-btn"
                    disabled={safeSheetIdx >= sheets.length - 1}
                    onClick={() => setActiveSheetIdx((i) => Math.min(sheets.length - 1, i + 1))}
                  >
                    <ChevronRight size={14} />
                  </button>
                </>
              ) : (
                <>
                  <span className="pager-text">
                    {sheets.length} {lang === "zh" ? "印张" : "sheets"}
                  </span>
                  <button
                    type="button"
                    className="pager-btn"
                    onClick={() => setImposeGridScale((s) => Math.max(0.65, Number((s - 0.12).toFixed(2))))}
                  >
                    <Minus size={13} />
                  </button>
                  <button
                    type="button"
                    className="pager-btn"
                    style={{ width: "auto", padding: "0 6px", fontSize: 12 }}
                    onClick={() => setImposeGridScale(1.0)}
                  >
                    {Math.round(imposeGridScale * 100)}%
                  </button>
                  <button
                    type="button"
                    className="pager-btn"
                    onClick={() => setImposeGridScale((s) => Math.min(1.6, Number((s + 0.12).toFixed(2))))}
                  >
                    <Plus size={13} />
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Dedicated Dockable Print Imposition Sidebar with 6 Visual SVG Binding Mode Cards */}
          {imposeDrawerOpen ? (
            <>
              <div
                id="rightSplitter"
                className="col-splitter"
                title="Drag to resize · Double-click to reset"
                onDoubleClick={() => setRightWidth(340)}
                onPointerDown={handleImposeSplitterDown}
              />
              <aside
                id="imposeDrawer"
                className="impose-drawer"
                style={{
                  width: rightWidth,
                  flex: `0 0 ${rightWidth}px`
                }}
              >
              <div className="org-preview-head">
                <span className="org-preview-title">
                  {t("imposeDrawerTitle") || (lang === "zh" ? "装订与拼版方案" : "Binding & Imposition")}
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  <button
                    type="button"
                    className="ghost-btn"
                    style={{ height: 26, padding: "0 7px", fontSize: 12 }}
                    title={lang === "zh" ? "切换侧栏至左侧 / 右侧" : "Dock Left / Right"}
                    onClick={() => setImposeDockSide((s) => (s === "right" ? "left" : "right"))}
                  >
                    {imposeDockSide === "right" ? <PanelLeft size={12} /> : <PanelRight size={12} />}
                    <span>
                      {imposeDockSide === "right"
                        ? lang === "zh"
                          ? "移至左栏"
                          : "Dock Left"
                        : lang === "zh"
                          ? "移至右栏"
                          : "Dock Right"}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="ghost-btn icon-only-btn"
                    title={lang === "zh" ? "收起侧栏" : "Collapse"}
                    onClick={() => setImposeDrawerOpen(false)}
                  >
                    <PanelRightClose size={14} />
                  </button>
                </div>
              </div>

              {/* 1. Six Visual SVG Binding & Imposition Method Cards */}
              <div className="prop-card">
                <div className="prop-sec-head">
                  <span>{t("imposeSecMethods") || (lang === "zh" ? "选择装订 / 拼版方式" : "Binding Method")}</span>
                </div>
                <div className="impose-method-grid">
                  {methodItems.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className={`impose-method-card${imposeType === m.id ? " active" : ""}`}
                      onClick={() => {
                        setImposeType(m.id);
                        setActiveSheetIdx(0);
                      }}
                    >
                      <div
                        className="impose-svg-slot"
                        dangerouslySetInnerHTML={{ __html: bindingSvgs[m.id] || "" }}
                      />
                      <div className="impose-card-title">{m.title}</div>
                      <div className="impose-card-sub">{m.sub}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* 2. Mode-Specific Binding & Sheet Parameters */}
              <div className="prop-card">
                <div className="prop-sec-head">
                  <span>{t("imposeSecSpec") || (lang === "zh" ? "装订规格与纸张参数" : "Binding & Sheet Spec")}</span>
                </div>

                {imposeType === "perfect" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                      <span style={{ fontSize: 12, color: "var(--text-2)" }}>
                        {lang === "zh" ? "每帖页数 (折手)" : "Pages per Signature"}
                      </span>
                      <div className="soft-pills" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)" }}>
                        {[4, 8, 16, 32].map((sp) => (
                          <button
                            key={sp}
                            type="button"
                            className={`soft-pill${sigPages === sp ? " active" : ""}`}
                            onClick={() => setSigPages(sp)}
                          >
                            {sp}P
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="pop-row">
                      <span>{lang === "zh" ? "铣背留空 (单侧)" : "Spine Grind"}</span>
                      <span className="num-pill">
                        <input
                          type="number"
                          min={0}
                          max={15}
                          step={0.5}
                          value={spineGrindMm}
                          onChange={(e) => setSpineGrindMm(Math.max(0, Number(e.target.value) || 0))}
                        />
                        <span className="unit-txt">mm</span>
                      </span>
                    </div>
                  </div>
                )}

                {imposeType === "spread2up" && (
                  <label className="pop-row" style={{ cursor: "pointer" }}>
                    <span>{lang === "zh" ? "首张封面独立成页 (右页起排)" : "First Cover Standalone"}</span>
                    <span className="switch-ctrl">
                      <input
                        type="checkbox"
                        checked={firstCoverAlone}
                        onChange={(e) => setFirstCoverAlone(e.target.checked)}
                      />
                      <span className="switch-track" />
                    </span>
                  </label>
                )}

                {imposeType === "fold" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                    <span style={{ fontSize: 12, color: "var(--text-2)" }}>
                      {lang === "zh" ? "折页联数" : "Fold Panels"}
                    </span>
                    <div className="soft-pills" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)" }}>
                      {[
                        { p: 2, lbl: lang === "zh" ? "对折 (4P)" : "Bi-fold" },
                        { p: 3, lbl: lang === "zh" ? "三折 (6P)" : "Tri-fold" },
                        { p: 4, lbl: lang === "zh" ? "四折 (8P)" : "Quad-fold" }
                      ].map((item) => (
                        <button
                          key={item.p}
                          type="button"
                          className={`soft-pill${foldPanels === item.p ? " active" : ""}`}
                          onClick={() => setFoldPanels(item.p)}
                        >
                          {item.lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {(imposeType === "nup" || imposeType === "steprepeat") && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                      <span style={{ fontSize: 12, color: "var(--text-2)" }}>
                        {t("nupCountLabel") || (lang === "zh" ? "每张拼数" : "Pages per Sheet")}
                      </span>
                      <div className="soft-pills" style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)" }}>
                        {[2, 4, 6, 8, 9, 16].map((n) => (
                          <button
                            key={n}
                            type="button"
                            className={`soft-pill${nup === n ? " active" : ""}`}
                            onClick={() => setNup(n)}
                          >
                            {n}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="pop-row">
                      <span>{t("gutterLabel") || (lang === "zh" ? "拼版间距" : "Gutter")}</span>
                      <span className="num-pill">
                        <input
                          type="number"
                          min={0}
                          max={30}
                          step={1}
                          value={gutterMm}
                          onChange={(e) => setGutterMm(Math.max(0, Number(e.target.value) || 0))}
                        />
                        <span className="unit-txt">mm</span>
                      </span>
                    </div>
                  </div>
                )}

                {/* Press Sheet Paper Preset */}
                <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                  <span style={{ fontSize: 12, color: "var(--text-2)" }}>
                    {t("sheetSizeLabel") || (lang === "zh" ? "印张尺寸" : "Press Sheet Size")}
                  </span>
                  <select
                    className="prop-select"
                    value={sheetPreset}
                    onChange={(e) => setSheetPreset(e.target.value)}
                  >
                    <option value="auto">{lang === "zh" ? "自动贴合原尺寸倍数" : "Auto Fit Page Size"}</option>
                    <option value="sra3">{lang === "zh" ? "SRA3 数码大纸 (450×320mm)" : "SRA3 (450×320mm)"}</option>
                    <option value="a3">{lang === "zh" ? "A3 标准 (420×297mm)" : "A3 (420×297mm)"}</option>
                    <option value="dadu4">{lang === "zh" ? "大度四开 (595×440mm)" : "4-Kai Large (595×440mm)"}</option>
                    <option value="zhengdu4">{lang === "zh" ? "正度四开 (543×390mm)" : "4-Kai Std (543×390mm)"}</option>
                  </select>
                </div>
              </div>

              {/* 3. Source Spread Splitting & Prepress Crop Marks / Pure K100 */}
              <div className="prop-card">
                <div className="prop-sec-head">
                  <span>{t("imposeSecSource") || (lang === "zh" ? "跨页原稿与印前输出" : "Spreads & Prepress")}</span>
                </div>

                <label className="pop-row" style={{ cursor: "pointer" }}>
                  <span>{t("impAutoSplitLabel") || (lang === "zh" ? "自动将横向跨页原稿拆为单页再拼版" : "Auto-split landscape spreads")}</span>
                  <span className="switch-ctrl">
                    <input
                      type="checkbox"
                      checked={autoSplitSpreads}
                      onChange={(e) => setAutoSplitSpreads(e.target.checked)}
                    />
                    <span className="switch-track" />
                  </span>
                </label>

                {autoSplitSpreads && (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                      paddingLeft: 12
                    }}
                  >
                    <label className="pop-row" style={{ cursor: "pointer" }}>
                      <span>{t("impSpreadCoverLabel") || (lang === "zh" ? "首张跨页为「左封底 · 右封面」" : "First spread is Back + Front Cover")}</span>
                      <span className="switch-ctrl">
                        <input
                          type="checkbox"
                          checked={spreadFirstBackFront}
                          onChange={(e) => setSpreadFirstBackFront(e.target.checked)}
                        />
                        <span className="switch-track" />
                      </span>
                    </label>
                    <div className="pop-row">
                      <span>{t("impSpreadBleedLabel") || (lang === "zh" ? "跨页外出血裁除" : "Trim Outer Bleed")}</span>
                      <span className="num-pill">
                        <input
                          type="number"
                          min={0}
                          max={30}
                          step={0.5}
                          value={spreadBleedMm}
                          onChange={(e) => setSpreadBleedMm(Math.max(0, Number(e.target.value) || 0))}
                        />
                        <span className="unit-txt">mm</span>
                      </span>
                    </div>
                  </div>
                )}

                <label className="pop-row" style={{ cursor: "pointer" }}>
                  <span>{t("cropMarksLabel") || (lang === "zh" ? "绘制 K100 标准印刷裁切角线" : "Draw K100 Crop Marks")}</span>
                  <span className="switch-ctrl">
                    <input
                      type="checkbox"
                      checked={cropMarks}
                      onChange={(e) => setCropMarks(e.target.checked)}
                    />
                    <span className="switch-track" />
                  </span>
                </label>

                <label className="pop-row" style={{ cursor: "pointer" }}>
                  <span>{t("pureBlackShort") || (lang === "zh" ? "同步转为印刷单色黑 K100" : "Convert to Pure K100")}</span>
                  <span className="switch-ctrl">
                    <input
                      type="checkbox"
                      checked={imposeK100}
                      onChange={(e) => setImposeK100(e.target.checked)}
                    />
                    <span className="switch-track" />
                  </span>
                </label>
              </div>

              {/* 4. Quick Export CTA inside Impose Sidebar */}
              <button
                id="imposeDrawerExportBtn"
                className="primary-btn"
                style={{ height: 38, width: "100%", justifyContent: "center", flexShrink: 0 }}
                type="button"
                disabled={working || !plan}
                onClick={handleExportImposed}
              >
                <Download size={14} />
                <span>{t("imposeExportBtn") || (lang === "zh" ? "导出拼版 PDF" : "Export Imposed PDF")}</span>
              </button>
            </aside>
            </>
          ) : (
            <button
              type="button"
              className="reopen-preview-tab"
              title={t("imposeSidebarBtn")}
              onClick={() => setImposeDrawerOpen(true)}
            >
              <PanelRightOpen size={16} />
            </button>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // SUB-VIEW 2: SPLIT SPREADS (1-to-1 Bleed Overlay + Popover + Sequence Grid)
  // =========================================================================
  if (prepressSub === "split") {
    const safeSplitIdx = Math.min(splitPreviewIdx, Math.max(0, pages.length - 1));
    const curSlot = pages[safeSplitIdx];
    const curSz = curSlot ? getSlotSizePt(curSlot) : { wPt: 842, hPt: 595 };
    const isCurLandscape = curSz.wPt > curSz.hPt * 1.15;
    const willSplitCur = !onlyLandscape || isCurLandscape;

    const topPct = bleedMode === "trim" ? Math.min(40, ((bleed.top * MM_TO_PT) / Math.max(1, curSz.hPt)) * 100) : 0;
    const botPct = bleedMode === "trim" ? Math.min(40, ((bleed.bottom * MM_TO_PT) / Math.max(1, curSz.hPt)) * 100) : 0;
    const leftPct = bleedMode === "trim" ? Math.min(40, ((bleed.left * MM_TO_PT) / Math.max(1, curSz.wPt)) * 100) : 0;
    const rightPct = bleedMode === "trim" ? Math.min(40, ((bleed.right * MM_TO_PT) / Math.max(1, curSz.wPt)) * 100) : 0;

    const bleedSummary =
      bleed.top === bleed.bottom && bleed.left === bleed.right && bleed.top === bleed.left
        ? `${bleed.top}mm`
        : `${bleed.top}/${bleed.right}/${bleed.bottom}/${bleed.left}`;

    const setUnifiedBleed = (mm: number) => {
      const val = Math.max(0, Math.min(30, mm));
      setBleed({ top: val, bottom: val, left: val, right: val });
    };

    const leftOutEntry = splitSeqItems.findIndex((it) => it.slotIdx === safeSplitIdx && it.half === "left");
    const rightOutEntry = splitSeqItems.findIndex((it) => it.slotIdx === safeSplitIdx && it.half === "right");
    const fullOutEntry = splitSeqItems.findIndex((it) => it.slotIdx === safeSplitIdx && it.half === "full");

    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
        <header className="top-action-strip">
          <div className="strip-left" style={{ gap: 6, flexWrap: "nowrap" }}>
            <div className="soft-pills">
              <button
                type="button"
                className={`soft-pill${splitTab === "spread" ? " active" : ""}`}
                onClick={() => setSplitTab("spread")}
              >
                {t("tabSpread")}
              </button>
              <button
                type="button"
                className={`soft-pill${splitTab === "sequence" ? " active" : ""}`}
                onClick={() => setSplitTab("sequence")}
              >
                {lang === "zh" ? `单页成品序列 (${splitSeqItems.length}P)` : `Single Sequence (${splitSeqItems.length}P)`}
              </button>
            </div>

            {/* Bleed & Split Settings Popover */}
            <div className="popover-anchor" ref={splitPopRef}>
              <button
                type="button"
                className={`ghost-btn${splitPopoverOpen ? " active" : ""}`}
                onClick={() => setSplitPopoverOpen((v) => !v)}
              >
                <SlidersHorizontal size={13} />
                <span>
                  {lang === "zh" ? `出血 ${bleedSummary} · 拆分设置` : `Bleed ${bleedSummary} · Settings`}
                </span>
                <ChevronDown size={13} />
              </button>

              {splitPopoverOpen && (
                <div className="popover-card">
                  <div className="pop-head">
                    <span>{t("secBleed") || (lang === "zh" ? "出血与裁切设置" : "Bleed & Split Settings")}</span>
                    <div className="soft-pills">
                      {[0, 3, 5].map((mm) => (
                        <button
                          key={mm}
                          type="button"
                          className={`soft-pill${bleed.top === mm && bleed.bottom === mm && bleed.left === mm && bleed.right === mm ? " active" : ""}`}
                          onClick={() => setUnifiedBleed(mm)}
                        >
                          {mm === 0 ? (lang === "zh" ? "无 0" : "0") : `${mm}mm`}
                        </button>
                      ))}
                    </div>
                  </div>

                  {!independentBleed ? (
                    <div className="pop-row">
                      <span>{lang === "zh" ? "统一四边出血" : "Uniform Bleed"}</span>
                      <span className="num-pill">
                        <input
                          type="number"
                          min={0}
                          max={30}
                          step={0.5}
                          value={bleed.top}
                          onChange={(e) => setUnifiedBleed(Number(e.target.value) || 0)}
                        />
                        <span className="unit-txt">mm</span>
                      </span>
                    </div>
                  ) : (
                    <div className="bleed-4-grid">
                      {(
                        [
                          ["top", lang === "zh" ? "上出血" : "Top"],
                          ["bottom", lang === "zh" ? "下出血" : "Bottom"],
                          ["left", lang === "zh" ? "左出血" : "Left"],
                          ["right", lang === "zh" ? "右出血" : "Right"]
                        ] as const
                      ).map(([side, label]) => (
                        <label key={side} className="bleed-mini">
                          <span>{label}</span>
                          <span className="num-pill">
                            <input
                              type="number"
                              min={0}
                              max={30}
                              step={0.5}
                              value={bleed[side]}
                              onChange={(e) =>
                                setBleed((b) => ({
                                  ...b,
                                  [side]: Math.max(0, Math.min(30, Number(e.target.value) || 0))
                                }))
                              }
                            />
                            <span className="unit-txt">mm</span>
                          </span>
                        </label>
                      ))}
                    </div>
                  )}

                  <label className="pop-row" style={{ cursor: "pointer" }}>
                    <span>{lang === "zh" ? "独立微调上下左右四边" : "Independent 4-side bleed"}</span>
                    <span className="switch-ctrl">
                      <input
                        type="checkbox"
                        checked={independentBleed}
                        onChange={(e) => setIndependentBleed(e.target.checked)}
                      />
                      <span className="switch-track" />
                    </span>
                  </label>

                  <div className="pop-row">
                    <span>{lang === "zh" ? "出血处理" : "Bleed Mode"}</span>
                    <div className="soft-pills">
                      <button
                        type="button"
                        className={`soft-pill${bleedMode === "trim" ? " active" : ""}`}
                        onClick={() => setBleedMode("trim")}
                      >
                        {lang === "zh" ? "裁除出血" : "Trim"}
                      </button>
                      <button
                        type="button"
                        className={`soft-pill${bleedMode === "keep" ? " active" : ""}`}
                        onClick={() => setBleedMode("keep")}
                      >
                        {lang === "zh" ? "保留外出血" : "Keep"}
                      </button>
                    </div>
                  </div>

                  <div className="pop-row">
                    <span>{lang === "zh" ? "阅读顺序" : "Reading Dir"}</span>
                    <div className="soft-pills">
                      <button
                        type="button"
                        className={`soft-pill${readingDir === "ltr" ? " active" : ""}`}
                        onClick={() => setReadingDir("ltr")}
                      >
                        {lang === "zh" ? "左→右" : "LTR"}
                      </button>
                      <button
                        type="button"
                        className={`soft-pill${readingDir === "rtl" ? " active" : ""}`}
                        onClick={() => setReadingDir("rtl")}
                      >
                        {lang === "zh" ? "右→左" : "RTL"}
                      </button>
                    </div>
                  </div>

                  <label className="pop-row" style={{ cursor: "pointer" }}>
                    <span>{lang === "zh" ? "仅拆横版跨页（保留单页）" : "Split landscape spreads only"}</span>
                    <span className="switch-ctrl">
                      <input
                        type="checkbox"
                        checked={onlyLandscape}
                        onChange={(e) => setOnlyLandscape(e.target.checked)}
                      />
                      <span className="switch-track" />
                    </span>
                  </label>

                  <label className="pop-row" style={{ cursor: "pointer" }}>
                    <span>{lang === "zh" ? "首张跨页为「左封底 · 右封面」" : "First spread is Back + Front Cover"}</span>
                    <span className="switch-ctrl">
                      <input
                        type="checkbox"
                        checked={moveFirstToLast}
                        onChange={(e) => setMoveFirstToLast(e.target.checked)}
                      />
                      <span className="switch-track" />
                    </span>
                  </label>

                  <label className="pop-row" style={{ cursor: "pointer" }}>
                    <span>{t("pureBlackShort") || (lang === "zh" ? "同步转为印刷单色黑 K100" : "Convert to Pure K100")}</span>
                    <span className="switch-ctrl">
                      <input
                        type="checkbox"
                        checked={splitK100}
                        onChange={(e) => setSplitK100(e.target.checked)}
                      />
                      <span className="switch-track" />
                    </span>
                  </label>
                </div>
              )}
            </div>
          </div>

          <div className="strip-right" style={{ gap: 7 }}>
            <button id="openFlipbookBtn" type="button" className="ghost-btn" onClick={openFlipbook}>
              <BookOpen size={14} />
              <span>{t("playFlipbookBtn")}</span>
            </button>
            <button type="button" className="ghost-btn" title="Ctrl+D" onClick={() => setInfoModalOpen(true)}>
              <Info size={14} />
              <span>{t("docInfoShort")}</span>
            </button>
            <button className="primary-btn" type="button" disabled={working} onClick={handleExportSplit}>
              <Download size={14} />
              <span>{t("exportSplitBtn")}</span>
            </button>
          </div>
        </header>

        <div
          className="stage-viewport"
          onWheel={(ev) => {
            if (splitTab !== "spread" || (!ev.ctrlKey && !ev.metaKey)) return;
            ev.preventDefault();
            setSplitZoom((z) => Math.max(0.5, Math.min(2.2, Number((z + (ev.deltaY < 0 ? 0.1 : -0.1)).toFixed(2)))));
          }}
        >
          {splitTab === "spread" ? (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12, margin: "auto" }}>
              <div
                className="paper-shell"
                style={{
                  position: "relative",
                  display: "inline-block",
                  width: `${Math.round(740 * splitZoom)}px`,
                  maxWidth: "none"
                }}
              >
                <canvas ref={splitCanvasRef} style={{ width: "100%", height: "auto", display: "block" }} />

                {/* Visual Bleed Shading Masks & Trim Box & Center Split Line */}
                <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
                  {topPct > 0 && (
                    <div
                      style={{
                        position: "absolute",
                        left: 0,
                        right: 0,
                        top: 0,
                        height: `${topPct}%`,
                        background: "var(--bleed-mask)"
                      }}
                    />
                  )}
                  {botPct > 0 && (
                    <div
                      style={{
                        position: "absolute",
                        left: 0,
                        right: 0,
                        bottom: 0,
                        height: `${botPct}%`,
                        background: "var(--bleed-mask)"
                      }}
                    />
                  )}
                  {leftPct > 0 && (
                    <div
                      style={{
                        position: "absolute",
                        left: 0,
                        top: `${topPct}%`,
                        bottom: `${botPct}%`,
                        width: `${leftPct}%`,
                        background: "var(--bleed-mask)"
                      }}
                    />
                  )}
                  {rightPct > 0 && (
                    <div
                      style={{
                        position: "absolute",
                        right: 0,
                        top: `${topPct}%`,
                        bottom: `${botPct}%`,
                        width: `${rightPct}%`,
                        background: "var(--bleed-mask)"
                      }}
                    />
                  )}

                  {/* Dashed Red Trim Box */}
                  <div
                    style={{
                      position: "absolute",
                      top: `${topPct}%`,
                      bottom: `${botPct}%`,
                      left: `${leftPct}%`,
                      right: `${rightPct}%`,
                      border: "1.5px dashed var(--bleed-stroke)"
                    }}
                  />

                  {/* Center Dashed Split Line */}
                  {willSplitCur && (
                    <div
                      style={{
                        position: "absolute",
                        left: "50%",
                        top: `${topPct}%`,
                        bottom: `${botPct}%`,
                        borderLeft: "2px dashed var(--split-stroke)"
                      }}
                    />
                  )}

                  {/* Left / Right Output Badges (Exact v2.1.7 Role Labels: 封面 / 封底 / 单页) */}
                  {willSplitCur ? (
                    <>
                      {leftOutEntry >= 0 && (() => {
                        const roleTag =
                          leftOutEntry === 0
                            ? ` · ${t("frontCover")}`
                            : leftOutEntry === splitSeqItems.length - 1 && moveFirstToLast
                              ? ` · ${t("backCover")}`
                              : "";
                        return (
                          <div
                            className="minimal-badge"
                            style={{ left: `${(leftPct + 50) / 2}%`, top: `${Math.max(2, topPct + 1.8)}%` }}
                          >
                            P{leftOutEntry + 1}{roleTag}  {Math.round(splitSeqItems[leftOutEntry].wMm)}×{Math.round(splitSeqItems[leftOutEntry].hMm)}
                          </div>
                        );
                      })()}
                      {rightOutEntry >= 0 && (() => {
                        const roleTag =
                          rightOutEntry === 0
                            ? ` · ${t("frontCover")}`
                            : rightOutEntry === splitSeqItems.length - 1 && moveFirstToLast
                              ? ` · ${t("backCover")}`
                              : "";
                        return (
                          <div
                            className="minimal-badge"
                            style={{ left: `${(50 + (100 - rightPct)) / 2}%`, top: `${Math.max(2, topPct + 1.8)}%` }}
                          >
                            P{rightOutEntry + 1}{roleTag}  {Math.round(splitSeqItems[rightOutEntry].wMm)}×{Math.round(splitSeqItems[rightOutEntry].hMm)}
                          </div>
                        );
                      })()}
                    </>
                  ) : (
                    fullOutEntry >= 0 && (
                      <div
                        className="minimal-badge"
                        style={{ left: "50%", top: `${Math.max(2, topPct + 1.8)}%` }}
                      >
                        P{fullOutEntry + 1} · {t("singleKept")}  {Math.round(splitSeqItems[fullOutEntry].wMm)}×{Math.round(splitSeqItems[fullOutEntry].hMm)}
                      </div>
                    )
                  )}
                </div>
              </div>

              <div className="floating-pager">
                <button
                  type="button"
                  className="pager-btn"
                  disabled={safeSplitIdx <= 0}
                  onClick={() => setSplitPreviewIdx((i) => Math.max(0, i - 1))}
                >
                  <ChevronLeft size={14} />
                </button>
                <span className="pager-text">
                  {safeSplitIdx + 1} / {pages.length}
                </span>
                <button
                  type="button"
                  className="pager-btn"
                  disabled={safeSplitIdx >= pages.length - 1}
                  onClick={() => setSplitPreviewIdx((i) => Math.min(pages.length - 1, i + 1))}
                >
                  <ChevronRight size={14} />
                </button>
                <button
                  type="button"
                  className="pager-btn"
                  onClick={() => setSplitZoom((z) => Math.max(0.5, Number((z - 0.12).toFixed(2))))}
                >
                  <Minus size={13} />
                </button>
                <button
                  type="button"
                  className="pager-btn"
                  style={{ width: "auto", padding: "0 6px", fontSize: 12 }}
                  onClick={() => setSplitZoom(1.0)}
                >
                  {splitZoom === 1 ? (lang === "zh" ? "适应" : "Fit") : `${Math.round(splitZoom * 100)}%`}
                </button>
                <button
                  type="button"
                  className="pager-btn"
                  onClick={() => setSplitZoom((z) => Math.min(2.2, Number((z + 0.12).toFixed(2))))}
                >
                  <Plus size={13} />
                </button>
              </div>
            </div>
          ) : (
            <div className="split-seq-grid" style={{ alignSelf: "flex-start" }}>
              {splitSeqItems.map((it, outIdx) => (
                <SplitSeqThumbCard
                  key={`${it.slotIdx}_${it.half}_${outIdx}`}
                  item={it}
                  outIdx={outIdx}
                  totalCount={splitSeqItems.length}
                  moveFirstToLast={moveFirstToLast}
                  bleed={bleed}
                  bleedMode={bleedMode}
                  wMm={it.wMm}
                  hMm={it.hMm}
                  lang={lang}
                  onClick={() => {
                    setSplitPreviewIdx(it.slotIdx);
                    setSplitTab("spread");
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // SUB-VIEW 3: SMART BLEED STUDIO
  // =========================================================================
  if (prepressSub === "bleed") {
    return <BleedView />;
  }

  // =========================================================================
  // SUB-VIEW 4: PURE K100 PREVIEW & EXPORT
  // =========================================================================
  const safeK100Idx = Math.min(k100PreviewIdx, Math.max(0, pages.length - 1));
  const k100Slot = pages[safeK100Idx];
  const k100Sz = k100Slot ? getSlotSizePt(k100Slot) : { wPt: 595, hPt: 842 };
  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
      <header className="top-action-strip">
        <div className="strip-left" style={{ gap: 8 }}>
          <span
            id="dimSummaryText"
            className="dim-summary-txt"
            style={{ cursor: "pointer" }}
            title="Ctrl+D"
            onClick={() => setInfoModalOpen(true)}
          >
            {t("keepDescInline")}
          </span>
        </div>
        <div className="strip-right" style={{ gap: 7 }}>
          <button id="openFlipbookBtn" type="button" className="ghost-btn active" onClick={openFlipbook}>
            <BookOpen size={14} />
            <span>{t("playFlipbookBtn")}</span>
          </button>
          <button id="docInfoBtn" type="button" className="ghost-btn" title="Ctrl+D" onClick={() => setInfoModalOpen(true)}>
            <Info size={14} />
            <span>{t("docInfoShort")}</span>
          </button>
          <button className="primary-btn" type="button" disabled={working} onClick={handleExportK100}>
            <Download size={14} />
            <span>{lang === "zh" ? `导出纯黑 K100 (${pages.length}P)` : `Export Pure K100 (${pages.length}P)`}</span>
          </button>
        </div>
      </header>

      <div
        className="stage-viewport"
        onWheel={(ev) => {
          if (!ev.ctrlKey && !ev.metaKey) return;
          ev.preventDefault();
          setK100Zoom((z) => Math.max(0.5, Math.min(2.2, Number((z + (ev.deltaY < 0 ? 0.1 : -0.1)).toFixed(2)))));
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12, margin: "auto" }}>
          <div className="paper-shell" style={{ position: "relative", width: `${Math.round(680 * k100Zoom)}px`, maxWidth: "none" }}>
            <canvas ref={k100CanvasRef} style={{ width: "100%", height: "auto", display: "block" }} />
            <div className="minimal-badge" style={{ left: "50%" }}>
              {t("keepBadge", {
                p: safeK100Idx + 1,
                w: Math.round(k100Sz.wPt * PT_TO_MM),
                h: Math.round(k100Sz.hPt * PT_TO_MM)
              })}
            </div>
          </div>

          <div className="floating-pager">
            <button
              type="button"
              className="pager-btn"
              disabled={safeK100Idx <= 0}
              onClick={() => setK100PreviewIdx((i) => Math.max(0, i - 1))}
            >
              <ChevronLeft size={14} />
            </button>
            <span className="pager-text">
              {safeK100Idx + 1} / {pages.length}
            </span>
            <button
              type="button"
              className="pager-btn"
              disabled={safeK100Idx >= pages.length - 1}
              onClick={() => setK100PreviewIdx((i) => Math.min(pages.length - 1, i + 1))}
            >
              <ChevronRight size={14} />
            </button>
            <button
              type="button"
              className="pager-btn"
              onClick={() => setK100Zoom((z) => Math.max(0.5, Number((z - 0.12).toFixed(2))))}
            >
              <Minus size={13} />
            </button>
            <button
              type="button"
              className="pager-btn"
              style={{ width: "auto", padding: "0 6px", fontSize: 12 }}
              onClick={() => setK100Zoom(1.0)}
            >
              {k100Zoom === 1 ? (lang === "zh" ? "适应" : "Fit") : `${Math.round(k100Zoom * 100)}%`}
            </button>
            <button
              type="button"
              className="pager-btn"
              onClick={() => setK100Zoom((z) => Math.min(2.2, Number((z + 0.12).toFixed(2))))}
            >
              <Plus size={13} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
