import React, { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, Contrast, Download, Grid2x2, Maximize2, Scissors } from "lucide-react";
import { PDFLib } from "@/core/pdf-runtime";
import { ShibaImpose, ShibaPrepress } from "@/core/engines";
import { saveBlobToDisk } from "@/platform/files";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore, type PageSlot } from "@/store/useWorkspaceStore";
import { Flipbook3DModal } from "./Flipbook3DModal";

const MM_TO_PT = 72.0 / 25.4;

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
        if (unit.u0 === 0 && unit.uw === 1) return baseCv;
        const cropped = document.createElement("canvas");
        const sx = Math.round(unit.u0 * baseCv.width);
        const sw = Math.max(1, Math.round(unit.uw * baseCv.width));
        cropped.width = sw;
        cropped.height = baseCv.height;
        cropped.getContext("2d")!.drawImage(baseCv, sx, 0, sw, baseCv.height, 0, 0, sw, baseCv.height);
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

  return (
    <div
      style={{
        padding: 12,
        borderRadius: 12,
        border: "1px solid var(--border)",
        background: "var(--surface)",
        display: "flex",
        flexDirection: "column",
        gap: 8
      }}
    >
      <div style={{ fontSize: 12, fontWeight: 600, display: "flex", justifyContent: "space-between" }}>
        <span>{sheet.label || `Sheet #${idx + 1}`}</span>
        <span style={{ opacity: 0.65 }}>
          {sheet.wMm?.toFixed(0)} × {sheet.hMm?.toFixed(0)} mm
        </span>
      </div>
      <canvas ref={canvasRef} style={{ width: "100%", height: "auto", borderRadius: 4, background: "#fff" }} />
    </div>
  );
}

export function PrepressView() {
  const { prepressSub, lang, pushToast, t } = useUiStore();
  const { pages, sourceDocs, docOrder, getSlotPreviewCanvas, buildWorkspacePdfBytes } = useWorkspaceStore();

  // Imposition params (all 6 modes!)
  const [imposeType, setImposeType] = useState<"booklet" | "perfect" | "spread2up" | "fold" | "nup" | "steprepeat">("booklet");
  const [imposeView, setImposeView] = useState<"grid" | "single">("grid");
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [sheetPreset, setSheetPreset] = useState<string>("auto");
  const [nup, setNup] = useState<number>(4);
  const [sigPages, setSigPages] = useState<number>(8);
  const [spineGrindMm, setSpineGrindMm] = useState<number>(0);
  const [foldPanels, setFoldPanels] = useState<number>(3);
  const [gutterMm, setGutterMm] = useState<number>(0);
  const [cropMarks, setCropMarks] = useState<boolean>(true);
  const [autoSplitSpreads, setAutoSplitSpreads] = useState<boolean>(true);
  const [imposeK100, setImposeK100] = useState<boolean>(true);
  const [flipbookOpen, setFlipbookOpen] = useState<boolean>(false);

  // Split params (independent 4-side bleed + LTR/RTL + landscape-only)
  const [bleed, setBleed] = useState({ top: 3, bottom: 3, left: 3, right: 3 });
  const [readingDir, setReadingDir] = useState<"ltr" | "rtl">("ltr");
  const [onlyLandscape, setOnlyLandscape] = useState<boolean>(true);
  const [moveFirstToLast, setMoveFirstToLast] = useState<boolean>(true);
  const [splitK100, setSplitK100] = useState<boolean>(true);
  const [splitTab, setSplitTab] = useState<"spread" | "sequence">("spread");
  const [splitPreviewIdx, setSplitPreviewIdx] = useState<number>(0);
  const splitCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [working, setWorking] = useState(false);

  const stem = (sourceDocs.get(docOrder[0])?.name || "ShibaPDF").replace(/\.pdf$/i, "");

  const getSlotSizePt = (slot: PageSlot) => {
    const doc = sourceDocs.get(slot.docId);
    const orig = doc?.origPages[slot.origIdx];
    if (!orig) return { wPt: 595, hPt: 842 };
    const isRot90 = ((orig.rot + slot.extraRot) % 180) !== 0;
    return {
      wPt: isRot90 ? orig.hPt : orig.wPt,
      hPt: isRot90 ? orig.wPt : orig.hPt
    };
  };

  const plan = useMemo(() => {
    if (prepressSub !== "impose" || !pages.length || !ShibaImpose?.computeImpositionPlan) return null;
    return ShibaImpose.computeImpositionPlan(pages, getSlotSizePt, {
      type: imposeType,
      sheetPreset,
      nup,
      sigPages,
      spineGrindMm,
      foldPanels,
      gutterMm,
      cropMarks,
      autoSplitSpreads,
      spreadFirstBackFront: true,
      spreadBleedMm: 0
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
    foldPanels,
    gutterMm,
    cropMarks,
    autoSplitSpreads
  ]);

  useEffect(() => {
    if (prepressSub !== "split" || !pages.length) return;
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

      const slot = pages[idx];
      const sz = getSlotSizePt(slot);
      const bTop = ((bleed.top * MM_TO_PT) / Math.max(1, sz.hPt)) * dst.height;
      const bBottom = ((bleed.bottom * MM_TO_PT) / Math.max(1, sz.hPt)) * dst.height;
      const bLeft = ((bleed.left * MM_TO_PT) / Math.max(1, sz.wPt)) * dst.width;
      const bRight = ((bleed.right * MM_TO_PT) / Math.max(1, sz.wPt)) * dst.width;

      ctx.save();
      ctx.strokeStyle = "#e03e3e";
      ctx.lineWidth = Math.max(2, dst.width * 0.0022);
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.moveTo(dst.width / 2, 0);
      ctx.lineTo(dst.width / 2, dst.height);
      ctx.stroke();

      ctx.strokeStyle = "#2563eb";
      ctx.strokeRect(bLeft, bTop, Math.max(10, dst.width - bLeft - bRight), Math.max(10, dst.height - bTop - bBottom));
      ctx.restore();
    })();
    return () => {
      cancelled = true;
    };
  }, [prepressSub, splitPreviewIdx, pages, bleed, getSlotPreviewCanvas]);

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
      const bTop = Math.max(0, bleed.top) * MM_TO_PT;
      const bBottom = Math.max(0, bleed.bottom) * MM_TO_PT;
      const bLeft = Math.max(0, bleed.left) * MM_TO_PT;
      const bRight = Math.max(0, bleed.right) * MM_TO_PT;
      const srcCount = srcDoc.getPageCount();
      const generated: any[] = [];

      for (let i = 0; i < srcCount; i++) {
        const srcPg = srcDoc.getPage(i);
        const { width, height } = srcPg.getSize();
        const isLandscape = width > height * 1.15;

        if (onlyLandscape && !isLandscape) {
          const [cp] = await outDoc.copyPages(srcDoc, [i]);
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

  if (prepressSub === "impose") {
    const sheets = plan?.sheets || [];
    const safeSheetIdx = Math.min(activeSheetIdx, Math.max(0, sheets.length - 1));

    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
        <header className="top-action-strip">
          <div className="strip-left" style={{ flexWrap: "wrap", gap: 6 }}>
            <div className="soft-pills">
              {(
                [
                  ["booklet", lang === "zh" ? "骑马钉" : "Booklet"],
                  ["perfect", lang === "zh" ? "胶装折手" : "Perfect"],
                  ["spread2up", "2-Up"],
                  ["fold", lang === "zh" ? "折页" : "Fold"],
                  ["nup", "N-Up"],
                  ["steprepeat", lang === "zh" ? "联拼" : "Step&Rep"]
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  className={`soft-pill${imposeType === k ? " active" : ""}`}
                  onClick={() => setImposeType(k)}
                >
                  {lbl}
                </button>
              ))}
            </div>

            {imposeType === "perfect" && (
              <>
                <select value={sigPages} onChange={(e) => setSigPages(Number(e.target.value))} style={{ height: 28, borderRadius: 7, fontSize: 12 }}>
                  <option value={8}>8P/贴</option>
                  <option value={16}>16P/贴</option>
                </select>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
                  <span>{lang === "zh" ? "铣背" : "Grind"}</span>
                  <input
                    type="number"
                    min={0}
                    max={10}
                    step={0.5}
                    value={spineGrindMm}
                    onChange={(e) => setSpineGrindMm(Number(e.target.value) || 0)}
                    style={{ width: 46, height: 26, borderRadius: 6, padding: "0 4px" }}
                  />
                  <span>mm</span>
                </label>
              </>
            )}

            {imposeType === "fold" && (
              <div className="soft-pills">
                {[2, 3, 4].map((p) => (
                  <button key={p} type="button" className={`soft-pill${foldPanels === p ? " active" : ""}`} onClick={() => setFoldPanels(p)}>
                    {p}{lang === "zh" ? "折" : "P"}
                  </button>
                ))}
              </div>
            )}

            {(imposeType === "nup" || imposeType === "steprepeat") && (
              <>
                <div className="soft-pills">
                  {[2, 4, 8].map((n) => (
                    <button key={n} type="button" className={`soft-pill${nup === n ? " active" : ""}`} onClick={() => setNup(n)}>
                      {n}-Up
                    </button>
                  ))}
                </div>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
                  <span>{lang === "zh" ? "间距" : "Gutter"}</span>
                  <input
                    type="number"
                    min={0}
                    max={20}
                    value={gutterMm}
                    onChange={(e) => setGutterMm(Number(e.target.value) || 0)}
                    style={{ width: 46, height: 26, borderRadius: 6, padding: "0 4px" }}
                  />
                  <span>mm</span>
                </label>
              </>
            )}

            <select
              value={sheetPreset}
              onChange={(e) => setSheetPreset(e.target.value)}
              style={{ height: 28, borderRadius: 7, padding: "0 8px", fontSize: 12 }}
            >
              <option value="auto">Auto</option>
              <option value="sra3">SRA3 (450×320)</option>
              <option value="a3">A3 (420×297)</option>
              <option value="4kai_large">{lang === "zh" ? "大度四开" : "4-Kai Large"}</option>
              <option value="4kai_std">{lang === "zh" ? "正度四开" : "4-Kai Std"}</option>
            </select>

            <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
              <input type="checkbox" checked={cropMarks} onChange={(e) => setCropMarks(e.target.checked)} />
              <span>{lang === "zh" ? "裁切线" : "Marks"}</span>
            </label>

            <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
              <input type="checkbox" checked={autoSplitSpreads} onChange={(e) => setAutoSplitSpreads(e.target.checked)} />
              <span>{lang === "zh" ? "自动拆跨页" : "Split"}</span>
            </label>

            <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
              <input type="checkbox" checked={imposeK100} onChange={(e) => setImposeK100(e.target.checked)} />
              <span>K100</span>
            </label>
          </div>

          <div className="strip-right" style={{ gap: 6 }}>
            <button
              type="button"
              className="ghost-btn"
              onClick={() => setImposeView((v) => (v === "grid" ? "single" : "grid"))}
            >
              <Maximize2 size={13} />
              <span>{imposeView === "grid" ? (lang === "zh" ? "单版大图" : "Single") : lang === "zh" ? "网格总览" : "Grid"}</span>
            </button>
            <button type="button" className="ghost-btn" onClick={() => setFlipbookOpen(true)}>
              <BookOpen size={14} />
              <span>{lang === "zh" ? "3D 翻页" : "3D Book"}</span>
            </button>
            <button className="primary-btn" type="button" disabled={working || !plan} onClick={handleExportImposed}>
              <Download size={14} />
              <span>
                {lang === "zh" ? `导出拼版 (${sheets.length} 版)` : `Export (${sheets.length})`}
              </span>
            </button>
          </div>
        </header>

        <div className="stage-viewport align-top" style={{ flex: 1, overflow: "auto", padding: 20 }}>
          {imposeView === "grid" ? (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(360px, 1fr))", gap: 16 }}>
              {sheets.map((sheet: any, idx: number) => (
                <div key={idx} onClick={() => { setActiveSheetIdx(idx); setImposeView("single"); }} style={{ cursor: "pointer" }}>
                  <SheetPreviewCard
                    sheet={sheet}
                    idx={idx}
                    targetCssW={440}
                    cropMarks={cropMarks}
                    blankLabel={lang === "zh" ? "空白页" : "Blank"}
                  />
                </div>
              ))}
            </div>
          ) : (
            <div style={{ maxWidth: 920, margin: "0 auto", display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 8, fontSize: 13 }}>
                <button type="button" className="ghost-btn" disabled={safeSheetIdx <= 0} onClick={() => setActiveSheetIdx((i) => Math.max(0, i - 1))}>
                  ←
                </button>
                <span>
                  {safeSheetIdx + 1} / {sheets.length}
                </span>
                <button type="button" className="ghost-btn" disabled={safeSheetIdx >= sheets.length - 1} onClick={() => setActiveSheetIdx((i) => Math.min(sheets.length - 1, i + 1))}>
                  →
                </button>
              </div>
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

        <Flipbook3DModal open={flipbookOpen} onClose={() => setFlipbookOpen(false)} />
      </div>
    );
  }

  if (prepressSub === "split") {
    const seqItems: { slotIdx: number; half: "full" | "left" | "right"; label: string }[] = [];
    pages.forEach((slot, i) => {
      const sz = getSlotSizePt(slot);
      const isLandscape = sz.wPt > sz.hPt * 1.15;
      if (onlyLandscape && !isLandscape) {
        seqItems.push({ slotIdx: i, half: "full", label: `S${i + 1}` });
      } else if (readingDir === "rtl") {
        seqItems.push({ slotIdx: i, half: "right", label: `S${i + 1}-R` });
        seqItems.push({ slotIdx: i, half: "left", label: `S${i + 1}-L` });
      } else {
        seqItems.push({ slotIdx: i, half: "left", label: `S${i + 1}-L` });
        seqItems.push({ slotIdx: i, half: "right", label: `S${i + 1}-R` });
      }
    });
    if (moveFirstToLast && seqItems.length > 2) {
      const first = seqItems.shift()!;
      seqItems.push(first);
    }

    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
        <header className="top-action-strip">
          <div className="strip-left" style={{ gap: 8, flexWrap: "wrap" }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600, fontSize: 13 }}>
              <Scissors size={15} />
              <span>{t("navSubSplit")}</span>
            </span>

            <div className="soft-pills">
              <button type="button" className={`soft-pill${splitTab === "spread" ? " active" : ""}`} onClick={() => setSplitTab("spread")}>
                {lang === "zh" ? "跨页裁切预览" : "Spread Guide"}
              </button>
              <button type="button" className={`soft-pill${splitTab === "sequence" ? " active" : ""}`} onClick={() => setSplitTab("sequence")}>
                {lang === "zh" ? `拆后单页顺序 (${seqItems.length}P)` : `Result Sequence (${seqItems.length}P)`}
              </button>
            </div>

            {(["top", "bottom", "left", "right"] as const).map((side) => (
              <label key={side} style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: 12 }}>
                <span>
                  {side === "top"
                    ? lang === "zh" ? "上" : "T"
                    : side === "bottom"
                      ? lang === "zh" ? "下" : "B"
                      : side === "left"
                        ? lang === "zh" ? "左" : "L"
                        : lang === "zh" ? "右" : "R"}
                </span>
                <input
                  type="number"
                  min={0}
                  max={25}
                  step={0.5}
                  value={bleed[side]}
                  onChange={(e) => setBleed((b) => ({ ...b, [side]: Math.max(0, Number(e.target.value) || 0) }))}
                  style={{ width: 46, height: 26, borderRadius: 6, padding: "0 4px" }}
                />
              </label>
            ))}

            <div className="soft-pills">
              <button type="button" className={`soft-pill${readingDir === "ltr" ? " active" : ""}`} onClick={() => setReadingDir("ltr")}>
                LTR
              </button>
              <button type="button" className={`soft-pill${readingDir === "rtl" ? " active" : ""}`} onClick={() => setReadingDir("rtl")}>
                RTL
              </button>
            </div>

            <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
              <input type="checkbox" checked={onlyLandscape} onChange={(e) => setOnlyLandscape(e.target.checked)} />
              <span>{lang === "zh" ? "仅拆横版" : "Landscape Only"}</span>
            </label>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
              <input type="checkbox" checked={moveFirstToLast} onChange={(e) => setMoveFirstToLast(e.target.checked)} />
              <span>{lang === "zh" ? "封底|封面重排" : "Cover Reorder"}</span>
            </label>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
              <input type="checkbox" checked={splitK100} onChange={(e) => setSplitK100(e.target.checked)} />
              <span>K100</span>
            </label>
          </div>
          <div className="strip-right">
            <button className="primary-btn" type="button" disabled={working} onClick={handleExportSplit}>
              <Download size={14} />
              <span>{lang === "zh" ? "无损拆分导出单页 PDF" : "Export Split PDF"}</span>
            </button>
          </div>
        </header>

        <div
          className="stage-viewport"
          style={{ flex: 1, overflow: "auto", padding: 24, display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}
        >
          {splitTab === "spread" ? (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                <button type="button" className="ghost-btn" disabled={splitPreviewIdx <= 0} onClick={() => setSplitPreviewIdx((i) => Math.max(0, i - 1))}>
                  ←
                </button>
                <span>
                  P{Math.min(splitPreviewIdx + 1, pages.length)} / {pages.length}
                </span>
                <button type="button" className="ghost-btn" disabled={splitPreviewIdx >= pages.length - 1} onClick={() => setSplitPreviewIdx((i) => Math.min(pages.length - 1, i + 1))}>
                  →
                </button>
              </div>
              <canvas
                ref={splitCanvasRef}
                style={{
                  maxWidth: "100%",
                  maxHeight: "75vh",
                  width: "auto",
                  height: "auto",
                  borderRadius: 6,
                  boxShadow: "0 10px 30px rgba(0,0,0,0.16)",
                  background: "#fff"
                }}
              />
            </>
          ) : (
            <div style={{ width: "100%", display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 14 }}>
              {seqItems.map((it, outIdx) => (
                <div
                  key={`${it.slotIdx}_${it.half}_${outIdx}`}
                  onClick={() => { setSplitPreviewIdx(it.slotIdx); setSplitTab("spread"); }}
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    border: "1px solid var(--border)",
                    background: "var(--surface)",
                    cursor: "pointer",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: 6
                  }}
                >
                  <div
                    style={{
                      width: "100%",
                      aspectRatio: "1 / 1.414",
                      borderRadius: 4,
                      background: "var(--bg)",
                      display: "grid",
                      placeItems: "center",
                      fontSize: 18,
                      fontWeight: 700,
                      opacity: 0.78
                    }}
                  >
                    P{outIdx + 1}
                  </div>
                  <div style={{ fontSize: 11, opacity: 0.72 }}>
                    {it.label} {outIdx === 0 ? (lang === "zh" ? "· 封面" : "· Cover") : outIdx === seqItems.length - 1 && moveFirstToLast ? (lang === "zh" ? "· 封底" : "· Back") : ""}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div style={{ flex: 1, display: "grid", placeItems: "center", padding: 28 }}>
      <div
        style={{
          maxWidth: 520,
          width: "100%",
          padding: 28,
          borderRadius: 16,
          border: "1px solid var(--border)",
          background: "var(--surface)",
          display: "flex",
          flexDirection: "column",
          gap: 16
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 18, fontWeight: 600 }}>
          <Contrast size={20} />
          <span>{t("navSubK100")}</span>
        </div>
        <p style={{ margin: 0, fontSize: 13, opacity: 0.78, lineHeight: 1.65 }}>
          {lang === "zh"
            ? "无损改写 PDF 内容流中的四色黑 / RGB 黑文字为印刷纯黑 CMYK (C0 M0 Y0 K100)，完整保留矢量曲线、渐变与透明软遮罩阴影。"
            : "Losslessly rewrites 4-color rich black and RGB black text streams to Pure CMYK Black (C0 M0 Y0 K100) while preserving vectors, gradients, and live transparency shadows."}
        </p>
        <button className="primary-btn" type="button" disabled={working} onClick={handleExportK100}>
          <Grid2x2 size={15} />
          <span>{lang === "zh" ? `一键转换并导出纯黑 K100 (${pages.length}P)` : `Convert & Export Pure K100 (${pages.length}P)`}</span>
        </button>
      </div>
    </div>
  );
}
