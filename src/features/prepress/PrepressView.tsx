import React, { useEffect, useMemo, useRef, useState } from "react";
import { Contrast, Download, Grid2x2, Scissors } from "lucide-react";
import { PDFLib } from "@/core/pdf-runtime";
import { ShibaImpose, ShibaPrepress } from "@/core/engines";
import { saveBlobToDisk } from "@/platform/files";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore, type PageSlot } from "@/store/useWorkspaceStore";

const MM_TO_PT = 72.0 / 25.4;

function normVisualToPdfRect(crop: { x: number; y: number; width: number; height: number }, totalRot: number, r: { u: number; v: number; uw: number; vh: number }) {
  const rot = ((totalRot % 360) + 360) % 360;
  if (rot === 90) {
    return {
      x: crop.x + r.v * crop.width,
      y: crop.y + r.u * crop.height,
      w: r.vh * crop.width,
      h: r.uw * crop.height
    };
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
  cropMarks,
  blankLabel
}: {
  sheet: any;
  idx: number;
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
          440,
          renderUnitFn,
          cropMarks,
          blankLabel
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sheet, cropMarks, blankLabel, getSlotPreviewCanvas]);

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

  // Imposition params
  const [imposeType, setImposeType] = useState<"booklet" | "perfect" | "spread2up" | "nup">("booklet");
  const [sheetPreset, setSheetPreset] = useState<string>("auto");
  const [nup, setNup] = useState<number>(4);
  const [gutterMm, setGutterMm] = useState<number>(0);
  const [cropMarks, setCropMarks] = useState<boolean>(true);
  const [autoSplitSpreads, setAutoSplitSpreads] = useState<boolean>(true);
  const [imposeK100, setImposeK100] = useState<boolean>(true);

  // Split params
  const [bleedMm, setBleedMm] = useState<number>(3);
  const [moveFirstToLast, setMoveFirstToLast] = useState<boolean>(true);
  const [splitK100, setSplitK100] = useState<boolean>(true);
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
      gutterMm,
      cropMarks,
      autoSplitSpreads,
      spreadFirstBackFront: true,
      spreadBleedMm: 0
    });
  }, [prepressSub, pages, sourceDocs, imposeType, sheetPreset, nup, gutterMm, cropMarks, autoSplitSpreads]);

  // Render Split Spread preview with cut & bleed guide lines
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

      // Draw center cut line & outer bleed trim guide
      const slot = pages[idx];
      const sz = getSlotSizePt(slot);
      const bleedPxX = ((bleedMm * MM_TO_PT) / Math.max(1, sz.wPt)) * dst.width;
      const bleedPxY = ((bleedMm * MM_TO_PT) / Math.max(1, sz.hPt)) * dst.height;

      ctx.save();
      ctx.strokeStyle = "#e03e3e";
      ctx.lineWidth = Math.max(2, dst.width * 0.0022);
      ctx.setLineDash([8, 6]);
      // Center spine split
      ctx.beginPath();
      ctx.moveTo(dst.width / 2, 0);
      ctx.lineTo(dst.width / 2, dst.height);
      ctx.stroke();

      // Outer bleed box
      if (bleedMm > 0) {
        ctx.strokeStyle = "#2563eb";
        ctx.strokeRect(bleedPxX, bleedPxY, dst.width - bleedPxX * 2, dst.height - bleedPxY * 2);
      }
      ctx.restore();
    })();
    return () => {
      cancelled = true;
    };
  }, [prepressSub, splitPreviewIdx, pages, bleedMm, getSlotPreviewCanvas]);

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
      const bPt = Math.max(0, bleedMm) * MM_TO_PT;
      const srcCount = srcDoc.getPageCount();
      const generated: any[] = [];

      for (let i = 0; i < srcCount; i++) {
        const srcPg = srcDoc.getPage(i);
        const { width, height } = srcPg.getSize();
        const isLandscape = width > height * 1.15;

        if (!isLandscape) {
          const [cp] = await outDoc.copyPages(srcDoc, [i]);
          generated.push(cp);
          continue;
        }

        const [leftPg, rightPg] = await outDoc.copyPages(srcDoc, [i, i]);
        const midX = width / 2;
        leftPg.setCropBox(bPt, bPt, Math.max(10, midX - bPt), Math.max(10, height - bPt * 2));
        leftPg.setMediaBox(bPt, bPt, Math.max(10, midX - bPt), Math.max(10, height - bPt * 2));
        rightPg.setCropBox(midX, bPt, Math.max(10, midX - bPt), Math.max(10, height - bPt * 2));
        rightPg.setMediaBox(midX, bPt, Math.max(10, midX - bPt), Math.max(10, height - bPt * 2));
        generated.push(leftPg, rightPg);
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
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
        <header className="top-action-strip">
          <div className="strip-left" style={{ flexWrap: "wrap", gap: 8 }}>
            <div className="soft-pills">
              {(
                [
                  ["booklet", lang === "zh" ? "骑马钉" : "Booklet"],
                  ["perfect", lang === "zh" ? "胶装折手" : "Perfect"],
                  ["spread2up", "2-Up"],
                  ["nup", "N-Up"]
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

            {imposeType === "nup" && (
              <div className="soft-pills">
                {[2, 4, 8].map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={`soft-pill${nup === n ? " active" : ""}`}
                    onClick={() => setNup(n)}
                  >
                    {n}-Up
                  </button>
                ))}
              </div>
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
              <span>{lang === "zh" ? "K100 裁切线" : "Crop Marks"}</span>
            </label>

            <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
              <input type="checkbox" checked={autoSplitSpreads} onChange={(e) => setAutoSplitSpreads(e.target.checked)} />
              <span>{lang === "zh" ? "自动拆跨页" : "Auto-Split Spreads"}</span>
            </label>

            <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
              <input type="checkbox" checked={imposeK100} onChange={(e) => setImposeK100(e.target.checked)} />
              <span>K100</span>
            </label>

            {imposeType === "nup" && (
              <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}>
                <span>{lang === "zh" ? "间距" : "Gutter"}</span>
                <input
                  type="number"
                  min={0}
                  max={20}
                  value={gutterMm}
                  onChange={(e) => setGutterMm(Number(e.target.value) || 0)}
                  style={{ width: 48, height: 26, borderRadius: 6, padding: "0 6px" }}
                />
                <span>mm</span>
              </label>
            )}
          </div>

          <div className="strip-right">
            <button className="primary-btn" type="button" disabled={working || !plan} onClick={handleExportImposed}>
              <Download size={14} />
              <span>
                {lang === "zh"
                  ? `导出拼版 (${plan?.sheets?.length || 0} 版)`
                  : `Export Imposed (${plan?.sheets?.length || 0})`}
              </span>
            </button>
          </div>
        </header>

        <div className="stage-viewport align-top" style={{ flex: 1, overflow: "auto", padding: 20 }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(360px, 1fr))",
              gap: 16
            }}
          >
            {(plan?.sheets || []).map((sheet: any, idx: number) => (
              <SheetPreviewCard
                key={idx}
                sheet={sheet}
                idx={idx}
                cropMarks={cropMarks}
                blankLabel={lang === "zh" ? "空白页" : "Blank"}
              />
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (prepressSub === "split") {
    return (
      <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
        <header className="top-action-strip">
          <div className="strip-left" style={{ gap: 10, flexWrap: "wrap" }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600, fontSize: 13 }}>
              <Scissors size={15} />
              <span>{t("navSubSplit")}</span>
            </span>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
              <span>{lang === "zh" ? "外缘裁切出血" : "Outer Bleed"}</span>
              <input
                type="number"
                min={0}
                max={20}
                step={0.5}
                value={bleedMm}
                onChange={(e) => setBleedMm(Math.max(0, Number(e.target.value) || 0))}
                style={{ width: 54, height: 26, borderRadius: 6, padding: "0 6px" }}
              />
              <span>mm</span>
            </label>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={moveFirstToLast}
                onChange={(e) => setMoveFirstToLast(e.target.checked)}
              />
              <span>{lang === "zh" ? "首跨页 [封底|封面] 自动重排" : "Reorder [Back|Front] Cover"}</span>
            </label>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12 }}>
              <input type="checkbox" checked={splitK100} onChange={(e) => setSplitK100(e.target.checked)} />
              <span>{lang === "zh" ? "同步转纯黑 K100" : "Apply Pure K100"}</span>
            </label>
          </div>
          <div className="strip-right">
            <button className="primary-btn" type="button" disabled={working} onClick={handleExportSplit}>
              <Download size={14} />
              <span>{lang === "zh" ? "无损拆分导出单页 PDF" : "Export Split Single-Page PDF"}</span>
            </button>
          </div>
        </header>

        <div
          className="stage-viewport"
          style={{ flex: 1, overflow: "auto", padding: 24, display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            <button
              type="button"
              className="ghost-btn"
              disabled={splitPreviewIdx <= 0}
              onClick={() => setSplitPreviewIdx((i) => Math.max(0, i - 1))}
            >
              ←
            </button>
            <span>
              P{Math.min(splitPreviewIdx + 1, pages.length)} / {pages.length}
            </span>
            <button
              type="button"
              className="ghost-btn"
              disabled={splitPreviewIdx >= pages.length - 1}
              onClick={() => setSplitPreviewIdx((i) => Math.min(pages.length - 1, i + 1))}
            >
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
        </div>
      </div>
    );
  }

  // K100 Pure Black panel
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
