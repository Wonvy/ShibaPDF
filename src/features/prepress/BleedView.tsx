import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  Info,
  Layers,
  Minus,
  Plus,
  RotateCcw
} from "lucide-react";
import { PDFLib, pdfjsLib } from "@/core/pdf-runtime";
import {
  BLEED_MODE_SVGS,
  DEFAULT_BLEED_OPTIONS,
  MM_TO_PT,
  PT_TO_MM,
  applyBleedToDoc,
  buildSinglePageBleedPreviewBytes,
  resolveVisualBleedForPage,
  type BindingBleedPreset,
  type BleedMode,
  type BleedOptions,
  type BleedPageSizeMode,
  type BleedSidesMm,
  type PageBleedStats
} from "@/core/bleed-engine";
import { saveBlobToDisk } from "@/platform/files";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";

interface NormBoxPct {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface OverlayBoxes {
  trim: NormBoxPct;
  bleed: NormBoxPct;
  safe: NormBoxPct;
}

function rectToNormPct(vp: any, box: { x: number; y: number; width: number; height: number }): NormBoxPct {
  const r = vp.convertToViewportRectangle([box.x, box.y, box.x + box.width, box.y + box.height]);
  const minX = Math.min(r[0], r[2]);
  const maxX = Math.max(r[0], r[2]);
  const minY = Math.min(r[1], r[3]);
  const maxY = Math.max(r[1], r[3]);
  const w = Math.max(1, vp.width);
  const h = Math.max(1, vp.height);
  return {
    left: (minX / w) * 100,
    top: (minY / h) * 100,
    width: ((maxX - minX) / w) * 100,
    height: ((maxY - minY) / h) * 100
  };
}

export function BleedView() {
  const { lang, rightWidth, setRightWidth, pushToast, t, openFlipbook, setInfoModalOpen, setRightStatus } =
    useUiStore();
  const {
    pages,
    sourceDocs,
    docOrder,
    getSlotPreviewCanvas,
    buildWorkspacePdfBytes,
    applyProcessedPdfToWorkspace
  } = useWorkspaceStore();

  const [opts, setOpts] = useState<BleedOptions>(() => ({ ...DEFAULT_BLEED_OPTIONS }));
  const [previewIdx, setPreviewIdx] = useState(0);
  const [zoom, setZoom] = useState(1.0);
  const [stageViewportW, setStageViewportW] = useState(740);
  const [compareOriginal, setCompareOriginal] = useState(false);
  const [showSafeGuide, setShowSafeGuide] = useState(true);
  const [showTrimGuide, setShowTrimGuide] = useState(true);
  const [showBleedGuide, setShowBleedGuide] = useState(true);
  const [rendering, setRendering] = useState(false);
  const [working, setWorking] = useState(false);
  const [pageStats, setPageStats] = useState<PageBleedStats | null>(null);
  const [overlayBoxes, setOverlayBoxes] = useState<OverlayBoxes | null>(null);
  const [previewDimMm, setPreviewDimMm] = useState<{
    origW: number;
    origH: number;
    trimW: number;
    trimH: number;
    outW: number;
    outH: number;
    mediaW: number;
    mediaH: number;
  }>({
    origW: 210,
    origH: 297,
    trimW: 210,
    trimH: 297,
    outW: 216,
    outH: 303,
    mediaW: 216,
    mediaH: 303
  });

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderSeqRef = useRef(0);

  const safeIdx = Math.min(previewIdx, Math.max(0, pages.length - 1));
  const activeSlot = pages[safeIdx];
  const stem = (sourceDocs.get(docOrder[0])?.name || "ShibaPDF").replace(/\.pdf$/i, "");

  const resolvedCurSides = useMemo(
    () => resolveVisualBleedForPage(safeIdx, opts),
    [safeIdx, opts]
  );
  const curOverride = opts.perPageOverrides?.[safeIdx];
  const effectiveMode: BleedMode = curOverride?.mode || opts.mode;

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

  const activeOrig = activeSlot ? sourceDocs.get(activeSlot.docId)?.origPages[activeSlot.origIdx] : undefined;
  const activeOrigRot90 = activeOrig && activeSlot ? ((activeOrig.rot + activeSlot.extraRot) % 180) !== 0 : false;
  const activeOrigWMm = activeOrig ? (activeOrigRot90 ? activeOrig.hMm : activeOrig.wMm) : previewDimMm.origW;
  const activeOrigHMm = activeOrig ? (activeOrigRot90 ? activeOrig.wMm : activeOrig.hMm) : previewDimMm.origH;

  const baseCssW = Math.min(640, Math.max(240, stageViewportW - 88)) * zoom;
  const paperScaleRatio =
    !compareOriginal && activeOrigWMm > 0
      ? Math.min(1.6, Math.max(0.85, previewDimMm.mediaW / activeOrigWMm))
      : 1.0;
  const stageCssW = Math.round(baseCssW * paperScaleRatio);

  // Real PDF.js single-page bleed preview rendering (debounced)
  useEffect(() => {
    if (!activeSlot) return;
    const entry = sourceDocs.get(activeSlot.docId);
    if (!entry) return;

    const seq = ++renderSeqRef.current;
    let cancelled = false;
    let previewPdfDoc: any = null;

    const timer = setTimeout(() => {
      void (async () => {
        if (cancelled || seq !== renderSeqRef.current) return;
        setRendering(true);
        try {
          if (compareOriginal) {
            const baseCv = await getSlotPreviewCanvas(safeIdx);
            if (cancelled || seq !== renderSeqRef.current || !baseCv || !canvasRef.current) return;
            const dst = canvasRef.current;
            dst.width = baseCv.width;
            dst.height = baseCv.height;
            dst.getContext("2d")?.drawImage(baseCv, 0, 0);
            setOverlayBoxes({
              trim: { left: 0, top: 0, width: 100, height: 100 },
              bleed: { left: 0, top: 0, width: 100, height: 100 },
              safe: { left: 2.5, top: 2.5, width: 95, height: 95 }
            });
            return;
          }

          const { bytes, stats, inspect } = await buildSinglePageBleedPreviewBytes(
            entry.rawBytes,
            activeSlot.origIdx,
            activeSlot.extraRot,
            safeIdx,
            opts
          );
          if (cancelled || seq !== renderSeqRef.current) return;

          previewPdfDoc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
          if (cancelled || seq !== renderSeqRef.current) return;

          const pg = await previewPdfDoc.getPage(1);
          const vp1 = pg.getViewport({ scale: 1 });
          const targetScale = Math.min(2.8, Math.max(1.2, 1300 / Math.max(vp1.width, 1)));
          const vp = pg.getViewport({ scale: targetScale });

          if (!canvasRef.current || cancelled || seq !== renderSeqRef.current) return;
          const dst = canvasRef.current;
          dst.width = Math.max(1, Math.round(vp.width));
          dst.height = Math.max(1, Math.round(vp.height));
          const ctx = dst.getContext("2d");
          if (ctx) {
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, dst.width, dst.height);
            await pg.render({ canvasContext: ctx, viewport: vp }).promise;
          }

          if (cancelled || seq !== renderSeqRef.current) return;

          const safeInset = 3 * MM_TO_PT;
          const safeBox = {
            x: stats.trimBox.x + Math.min(safeInset, stats.trimBox.width * 0.2),
            y: stats.trimBox.y + Math.min(safeInset, stats.trimBox.height * 0.2),
            width: Math.max(4, stats.trimBox.width - Math.min(safeInset * 2, stats.trimBox.width * 0.4)),
            height: Math.max(4, stats.trimBox.height - Math.min(safeInset * 2, stats.trimBox.height * 0.4))
          };

          setOverlayBoxes({
            trim: rectToNormPct(vp1, stats.trimBox),
            bleed: rectToNormPct(vp1, stats.bleedBox),
            safe: rectToNormPct(vp1, safeBox)
          });

          const isRot90 = inspect.rot % 180 !== 0;
          const oW = (isRot90 ? inspect.cropBox.height : inspect.cropBox.width) * PT_TO_MM;
          const oH = (isRot90 ? inspect.cropBox.width : inspect.cropBox.height) * PT_TO_MM;
          const tW = (isRot90 ? stats.trimBox.height : stats.trimBox.width) * PT_TO_MM;
          const tH = (isRot90 ? stats.trimBox.width : stats.trimBox.height) * PT_TO_MM;
          const bW = (isRot90 ? stats.bleedBox.height : stats.bleedBox.width) * PT_TO_MM;
          const bH = (isRot90 ? stats.bleedBox.width : stats.bleedBox.height) * PT_TO_MM;
          const mW = vp1.width * PT_TO_MM;
          const mH = vp1.height * PT_TO_MM;
          setPreviewDimMm({
            origW: Number(oW.toFixed(1)),
            origH: Number(oH.toFixed(1)),
            trimW: Number(tW.toFixed(1)),
            trimH: Number(tH.toFixed(1)),
            outW: Number(bW.toFixed(1)),
            outH: Number(bH.toFixed(1)),
            mediaW: Number(mW.toFixed(1)),
            mediaH: Number(mH.toFixed(1))
          });
          setPageStats(stats);
        } catch (err) {
          console.error("[BleedView preview]", err);
        } finally {
          if (previewPdfDoc && typeof previewPdfDoc.destroy === "function") {
            try {
              const p = previewPdfDoc.destroy();
              if (p && typeof p.catch === "function") p.catch(() => {});
            } catch {
              // ignore
            }
          }
          if (!cancelled && seq === renderSeqRef.current) setRendering(false);
        }
      })();
    }, compareOriginal ? 0 : 140);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeSlot, safeIdx, opts, compareOriginal, sourceDocs, getSlotPreviewCanvas]);

  useEffect(() => {
    setRightStatus({
      badge: t("navSubBleed"),
      badgeKind: pageStats?.extrapolatedPaths || pageStats?.unclippedCount ? "ok" : "default",
      main:
        opts.pageSizeMode === "keepSize"
          ? lang === "zh"
            ? `保持原纸 ${previewDimMm.outW}×${previewDimMm.outH}mm · 内缩成品 ${previewDimMm.trimW}×${previewDimMm.trimH}mm · Ctrl+滚轮最高可放大至 400%`
            : `Keep Paper ${previewDimMm.outW}×${previewDimMm.outH}mm · Trim ${previewDimMm.trimW}×${previewDimMm.trimH}mm · Ctrl+Wheel up to 400%`
          : lang === "zh"
            ? `成品 ${previewDimMm.trimW}×${previewDimMm.trimH}mm → 出血纸张变大至 ${previewDimMm.outW}×${previewDimMm.outH}mm · Ctrl+滚轮最高可放大至 400%`
            : `Trim ${previewDimMm.trimW}×${previewDimMm.trimH}mm → Expanded Paper ${previewDimMm.outW}×${previewDimMm.outH}mm · Ctrl+Wheel up to 400%`,
      meta: `P${safeIdx + 1}/${pages.length} · ${Math.round(zoom * 100)}%`
    });
  }, [previewDimMm, pageStats, safeIdx, pages.length, zoom, lang, t, setRightStatus]);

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

  const runFullDocumentBleed = async (): Promise<Uint8Array> => {
    const merged = await buildWorkspacePdfBytes();
    const pdfDoc = await PDFLib.PDFDocument.load(merged, { ignoreEncryption: true });
    await applyBleedToDoc(pdfDoc, opts);
    return await pdfDoc.save({ useObjectStreams: true });
  };

  const handleExportBleed = async () => {
    setWorking(true);
    try {
      const outBytes = await runFullDocumentBleed();
      await saveBlobToDisk(
        new Blob([outBytes as unknown as BlobPart], { type: "application/pdf" }),
        `${stem}_bleed_${opts.bleedMm}mm.pdf`
      );
      pushToast(
        lang === "zh" ? `已导出含出血 PDF (${pages.length}P)` : `Exported Bleed PDF (${pages.length}P)`,
        "success"
      );
    } catch (err: any) {
      pushToast(t("errExportPdf") + (err?.message || String(err)), "error");
    } finally {
      setWorking(false);
    }
  };

  const handleApplyToWorkspace = async () => {
    setWorking(true);
    try {
      const outBytes = await runFullDocumentBleed();
      await applyProcessedPdfToWorkspace(
        outBytes,
        `${stem}_bleed.pdf`,
        lang === "zh"
          ? "已应用补出血结果到工作区（可继续拼版或 Ctrl+Z 撤销）"
          : "Applied bleed PDF to workspace (ready for imposition or Ctrl+Z undo)"
      );
    } catch (err: any) {
      pushToast(t("errExportPdf") + (err?.message || String(err)), "error");
    } finally {
      setWorking(false);
    }
  };

  const modeCards: { id: BleedMode; title: string; sub: string }[] = [
    { id: "smart", title: t("bleedModeSmart"), sub: t("bleedModeSmartSub") },
    { id: "vector", title: t("bleedModeVector"), sub: t("bleedModeVectorSub") },
    { id: "mirror", title: t("bleedModeMirror"), sub: t("bleedModeMirrorSub") },
    { id: "stretch", title: t("bleedModeStretch"), sub: t("bleedModeStretchSub") },
    { id: "scale", title: t("bleedModeScale"), sub: t("bleedModeScaleSub") },
    { id: "solid", title: t("bleedModeSolid"), sub: t("bleedModeSolidSub") }
  ];

  const statsBadges: string[] = [];
  if (pageStats) {
    if (pageStats.skippedAlreadyHasBleed) {
      statsBadges.push(lang === "zh" ? "已有出血 · 跳过" : "Has bleed · skipped");
    } else {
      if (pageStats.unclippedCount > 0) {
        statsBadges.push(lang === "zh" ? `释放隐藏出血 ×${pageStats.unclippedCount}` : `Unclipped ×${pageStats.unclippedCount}`);
      }
      if (pageStats.extrapolatedPaths > 0) {
        statsBadges.push(lang === "zh" ? `外推矢量 ×${pageStats.extrapolatedPaths}` : `Extruded paths ×${pageStats.extrapolatedPaths}`);
      }
      if (pageStats.mirroredEdges > 0) {
        statsBadges.push(lang === "zh" ? `无字补边 ${pageStats.mirroredEdges}边` : `Text-free edges: ${pageStats.mirroredEdges}`);
      }
      if (pageStats.skippedWhiteEdges > 0) {
        statsBadges.push(lang === "zh" ? `跳过白边 ${pageStats.skippedWhiteEdges}` : `White edges skipped: ${pageStats.skippedWhiteEdges}`);
      }
    }
  }

  const updatePageOverride = (patch: { mode?: BleedMode; customSidesMm?: BleedSidesMm; solidColorHex?: string } | null) => {
    setOpts((prev) => {
      const nextMap = { ...(prev.perPageOverrides || {}) };
      if (!patch) {
        delete nextMap[safeIdx];
      } else {
        nextMap[safeIdx] = { ...(nextMap[safeIdx] || {}), ...patch };
      }
      return { ...prev, perPageOverrides: nextMap };
    });
  };

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, position: "relative" }}>
      <header className="top-action-strip">
        <div className="strip-left" style={{ gap: 6, flexWrap: "nowrap" }}>
          <button
            type="button"
            className={`bleed-guide-pill${showSafeGuide ? " active" : ""}`}
            onClick={() => setShowSafeGuide((v) => !v)}
          >
            <span className="bleed-guide-dot" style={{ background: "#3b82f6" }} />
            <span>{t("bleedGuideSafe")}</span>
          </button>
          <button
            type="button"
            className={`bleed-guide-pill${showTrimGuide ? " active" : ""}`}
            onClick={() => setShowTrimGuide((v) => !v)}
          >
            <span className="bleed-guide-dot" style={{ background: "#ef4444" }} />
            <span>{t("bleedGuideTrim")}</span>
          </button>
          <button
            type="button"
            className={`bleed-guide-pill${showBleedGuide ? " active" : ""}`}
            onClick={() => setShowBleedGuide((v) => !v)}
          >
            <span className="bleed-guide-dot" style={{ background: "#10b981" }} />
            <span>{t("bleedGuideBleed")}</span>
          </button>

          <button
            type="button"
            className={`ghost-btn${compareOriginal ? " active" : ""}`}
            onClick={() => setCompareOriginal((v) => !v)}
            title={lang === "zh" ? "切换对比原稿" : "Toggle original comparison"}
          >
            <Eye size={13} />
            <span>{t("bleedCompareHold")}</span>
          </button>

          {statsBadges.length > 0 && !compareOriginal && (
            <span className="bleed-stats-pill">
              <CheckCircle2 size={12} />
              <span>{statsBadges.join(" · ")}</span>
            </span>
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
            {opts.pageSizeMode === "keepSize"
              ? `${lang === "zh" ? "保持" : "Keep"} ${previewDimMm.outW}×${previewDimMm.outH} (${lang === "zh" ? "成品" : "Trim"} ${previewDimMm.trimW}×${previewDimMm.trimH}mm)`
              : `${previewDimMm.trimW}×${previewDimMm.trimH} → ${previewDimMm.outW}×${previewDimMm.outH}mm`}
          </span>
          <button id="openFlipbookBtn" type="button" className="ghost-btn" onClick={openFlipbook}>
            <BookOpen size={14} />
            <span>{t("playFlipbookBtn")}</span>
          </button>
          <button id="docInfoBtn" type="button" className="ghost-btn" title="Ctrl+D" onClick={() => setInfoModalOpen(true)}>
            <Info size={14} />
            <span>{t("docInfoShort")}</span>
          </button>
          <button type="button" className="ghost-btn" disabled={working} onClick={handleApplyToWorkspace}>
            <Layers size={14} />
            <span>{t("bleedApplyWorkspace")}</span>
          </button>
          <button type="button" className="primary-btn" disabled={working} onClick={handleExportBleed}>
            <Download size={14} />
            <span>
              {t("bleedExportBtn")} ({pages.length}P)
            </span>
          </button>
        </div>
      </header>

      <div className="workspace-body" style={{ flex: 1, minHeight: 0 }}>
        <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0, position: "relative" }}>
          <div
            ref={viewportRef}
            className="stage-viewport"
            onWheel={(ev) => {
              if (!ev.ctrlKey && !ev.metaKey) return;
              ev.preventDefault();
              setZoom((z) => Math.max(0.5, Math.min(4.0, Number((z + (ev.deltaY < 0 ? 0.15 : -0.15)).toFixed(2)))));
            }}
          >
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12, margin: "auto" }}>
              <div
                className="paper-frame"
                style={{
                  position: "relative",
                  display: "inline-block",
                  width: `${stageCssW}px`,
                  maxWidth: "none"
                }}
              >
                <canvas
                  ref={canvasRef}
                  style={{
                    width: "100%",
                    height: "auto",
                    display: "block",
                    opacity: rendering ? 0.82 : 1,
                    transition: "opacity 0.12s ease"
                  }}
                />

                {overlayBoxes && !compareOriginal && (
                  <svg
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    style={{
                      position: "absolute",
                      inset: 0,
                      width: "100%",
                      height: "100%",
                      pointerEvents: "none"
                    }}
                    aria-hidden="true"
                  >
                    {showBleedGuide && (
                      <rect
                        x={overlayBoxes.bleed.left}
                        y={overlayBoxes.bleed.top}
                        width={overlayBoxes.bleed.width}
                        height={overlayBoxes.bleed.height}
                        fill="none"
                        stroke="#10b981"
                        strokeWidth={0.38}
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                    {showTrimGuide && (
                      <rect
                        x={overlayBoxes.trim.left}
                        y={overlayBoxes.trim.top}
                        width={overlayBoxes.trim.width}
                        height={overlayBoxes.trim.height}
                        fill="none"
                        stroke="#ef4444"
                        strokeWidth={0.45}
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                    {showSafeGuide && (
                      <rect
                        x={overlayBoxes.safe.left}
                        y={overlayBoxes.safe.top}
                        width={overlayBoxes.safe.width}
                        height={overlayBoxes.safe.height}
                        fill="none"
                        stroke="#3b82f6"
                        strokeWidth={0.35}
                        strokeDasharray="4 3"
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                  </svg>
                )}

                <div className="minimal-badge" style={{ left: "50%" }}>
                  {compareOriginal
                    ? lang === "zh"
                      ? `P${safeIdx + 1} · 原稿 ${activeOrigWMm.toFixed(1)}×${activeOrigHMm.toFixed(1)}mm`
                      : `P${safeIdx + 1} · Original ${activeOrigWMm.toFixed(1)}×${activeOrigHMm.toFixed(1)}mm`
                    : opts.pageSizeMode === "keepSize"
                      ? lang === "zh"
                        ? `P${safeIdx + 1} · 保持纸张 · 内缩 ${resolvedCurSides.top}/${resolvedCurSides.right}/${resolvedCurSides.bottom}/${resolvedCurSides.left}mm`
                        : `P${safeIdx + 1} · Keep Size · Inset ${resolvedCurSides.top}/${resolvedCurSides.right}/${resolvedCurSides.bottom}/${resolvedCurSides.left}mm`
                      : `P${safeIdx + 1} · +${resolvedCurSides.top}/${resolvedCurSides.right}/${resolvedCurSides.bottom}/${resolvedCurSides.left}mm (${previewDimMm.outW}×${previewDimMm.outH}mm)`}
                </div>
              </div>
            </div>
          </div>

          <div className="floating-pager" style={{ bottom: 16 }}>
            <button
              type="button"
              className="pager-btn"
              disabled={safeIdx <= 0}
              onClick={() => setPreviewIdx((i) => Math.max(0, i - 1))}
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
              onClick={() => setPreviewIdx((i) => Math.min(pages.length - 1, i + 1))}
            >
              <ChevronRight size={14} />
            </button>
            <button
              type="button"
              className="pager-btn"
              onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.15).toFixed(2))))}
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
              onClick={() => setZoom((z) => Math.min(4.0, Number((z + 0.15).toFixed(2))))}
            >
              <Plus size={13} />
            </button>
          </div>
        </div>

        <div
          className="col-splitter"
          title="Drag to resize · Double-click to reset"
          onDoubleClick={() => setRightWidth(340)}
          onPointerDown={handleRightSplitterDown}
        />

        <aside
          className="impose-drawer"
          style={{ width: rightWidth, flex: `0 0 ${rightWidth}px` }}
        >
          <div className="org-preview-head">
            <span>{lang === "zh" ? "补出血策略（默认 3mm）" : "Bleed Strategy (Default 3mm)"}</span>
            {curOverride && (
              <button
                type="button"
                className="ghost-btn"
                style={{ height: 22, padding: "0 7px", fontSize: 11 }}
                onClick={() => updatePageOverride(null)}
              >
                <RotateCcw size={11} />
                <span>{lang === "zh" ? "清除单页覆盖" : "Reset Page"}</span>
              </button>
            )}
          </div>

          <div className="prop-card">
            <div className="prop-label">{lang === "zh" ? "出血生成模式" : "Generation Mode"}</div>
            <div className="impose-method-grid">
              {modeCards.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`impose-method-card${effectiveMode === m.id ? " active" : ""}`}
                  onClick={() => {
                    if (curOverride) updatePageOverride({ mode: m.id });
                    else setOpts((o) => ({ ...o, mode: m.id }));
                  }}
                >
                  <div
                    className="impose-svg-slot"
                    dangerouslySetInnerHTML={{ __html: BLEED_MODE_SVGS[m.id] }}
                  />
                  <div className="impose-card-title">{m.title}</div>
                  <div className="impose-card-sub">{m.sub}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="prop-card">
            <div className="prop-label">{lang === "zh" ? "纸张尺寸策略" : "Page Size Strategy"}</div>
            <div className="soft-pills" style={{ width: "100%", marginBottom: 6 }}>
              {([
                { id: "expand", label: t("bleedSizeExpand") },
                { id: "keepSize", label: t("bleedSizeKeep") }
              ] as { id: BleedPageSizeMode; label: string }[]).map((pm) => (
                <button
                  key={pm.id}
                  type="button"
                  className={`soft-pill${opts.pageSizeMode === pm.id ? " active" : ""}`}
                  style={{ flex: 1, justifyContent: "center" }}
                  onClick={() => setOpts((o) => ({ ...o, pageSizeMode: pm.id }))}
                >
                  {pm.label}
                </button>
              ))}
            </div>
            <div style={{ fontSize: 11, color: "var(--text-2)", lineHeight: 1.45 }}>
              {opts.pageSizeMode === "expand"
                ? lang === "zh"
                  ? "成品不变，纸张向外变大一圈（印刷厂标准，例如 A4 210×297 → 216×303mm）。"
                  : "Keeps trim net size & expands paper outward (print-shop standard, e.g. 210×297 → 216×303mm)."
                : lang === "zh"
                  ? "纸张不变，内缩成品线并将图文延展填满四周白边（适合客户已扩白边的来稿）。"
                  : "Keeps paper size, insets TrimBox & fills surrounding white margin with bleed."}
            </div>
          </div>

          <div className="prop-card">
            <div className="prop-label">{lang === "zh" ? "出血尺寸与装订边" : "Bleed Size & Binding"}</div>
            <div className="soft-pills" style={{ width: "100%", marginBottom: 8 }}>
              {([
                { id: "all", label: t("bleedBindAll") },
                { id: "saddle", label: t("bleedBindSaddle") },
                { id: "perfect", label: t("bleedBindPerfect") },
                { id: "custom", label: t("bleedBindCustom") }
              ] as { id: BindingBleedPreset; label: string }[]).map((b) => (
                <button
                  key={b.id}
                  type="button"
                  className={`soft-pill${opts.bindingPreset === b.id ? " active" : ""}`}
                  style={{ flex: 1, justifyContent: "center" }}
                  onClick={() => setOpts((o) => ({ ...o, bindingPreset: b.id }))}
                >
                  {b.label}
                </button>
              ))}
            </div>

            {opts.bindingPreset !== "custom" && (
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8 }}>
                <div className="soft-pills" style={{ flex: 1 }}>
                  {[2, 3, 5].map((mm) => (
                    <button
                      key={mm}
                      type="button"
                      className={`soft-pill${opts.bleedMm === mm ? " active" : ""}`}
                      style={{ flex: 1, justifyContent: "center" }}
                      onClick={() =>
                        setOpts((o) => ({
                          ...o,
                          bleedMm: mm,
                          customSidesMm: { top: mm, bottom: mm, left: mm, right: mm }
                        }))
                      }
                    >
                      {mm} mm
                    </button>
                  ))}
                </div>
                <input
                  type="number"
                  className="prop-input"
                  style={{ width: 68 }}
                  min={0}
                  max={20}
                  step={0.5}
                  value={opts.bleedMm}
                  onChange={(e) => {
                    const v = Math.max(0, Math.min(20, Number(e.target.value) || 0));
                    setOpts((o) => ({
                      ...o,
                      bleedMm: v,
                      customSidesMm: { top: v, bottom: v, left: v, right: v }
                    }));
                  }}
                />
              </div>
            )}

            {(opts.bindingPreset === "saddle" || opts.bindingPreset === "perfect") && (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 4 }}>
                <span style={{ fontSize: 12, color: "var(--text-2)" }}>
                  {lang === "zh" ? "翻页方向" : "Binding Direction"}
                </span>
                <div className="soft-pills">
                  <button
                    type="button"
                    className={`soft-pill${opts.readingDir === "ltr" ? " active" : ""}`}
                    onClick={() => setOpts((o) => ({ ...o, readingDir: "ltr" }))}
                  >
                    {lang === "zh" ? "左翻 (LTR)" : "LTR"}
                  </button>
                  <button
                    type="button"
                    className={`soft-pill${opts.readingDir === "rtl" ? " active" : ""}`}
                    onClick={() => setOpts((o) => ({ ...o, readingDir: "rtl" }))}
                  >
                    {lang === "zh" ? "右翻 (RTL)" : "RTL"}
                  </button>
                </div>
              </div>
            )}

            {opts.bindingPreset === "perfect" && (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 8 }}>
                <span style={{ fontSize: 12, color: "var(--text-2)" }}>
                  {lang === "zh" ? "书脊铣背出血 (mm)" : "Spine Mill Bleed (mm)"}
                </span>
                <input
                  type="number"
                  className="prop-input"
                  style={{ width: 76 }}
                  min={0}
                  max={10}
                  step={0.5}
                  value={opts.spineBleedMm}
                  onChange={(e) =>
                    setOpts((o) => ({ ...o, spineBleedMm: Math.max(0, Math.min(10, Number(e.target.value) || 0)) }))
                  }
                />
              </div>
            )}

            {(opts.bindingPreset === "custom" || Boolean(curOverride?.customSidesMm)) && (
              <div className="bleed-4side-grid" style={{ marginTop: 8 }}>
                {(["top", "bottom", "left", "right"] as const).map((side) => {
                  const labels = {
                    top: lang === "zh" ? "上 (Top mm)" : "Top (mm)",
                    bottom: lang === "zh" ? "下 (Bottom mm)" : "Bottom (mm)",
                    left: lang === "zh" ? "左 (Left mm)" : "Left (mm)",
                    right: lang === "zh" ? "右 (Right mm)" : "Right (mm)"
                  };
                  const val = curOverride?.customSidesMm
                    ? curOverride.customSidesMm[side]
                    : opts.customSidesMm[side];
                  return (
                    <label key={side} className="bleed-4side-field">
                      <span>{labels[side]}</span>
                      <input
                        type="number"
                        className="prop-input"
                        min={0}
                        max={20}
                        step={0.5}
                        value={val}
                        onChange={(e) => {
                          const v = Math.max(0, Math.min(20, Number(e.target.value) || 0));
                          if (curOverride?.customSidesMm) {
                            updatePageOverride({
                              customSidesMm: { ...curOverride.customSidesMm, [side]: v }
                            });
                          } else {
                            setOpts((o) => ({
                              ...o,
                              customSidesMm: { ...o.customSidesMm, [side]: v }
                            }));
                          }
                        }}
                      />
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          {effectiveMode === "solid" && (
            <div className="prop-card">
              <div className="prop-label">{lang === "zh" ? "纯色填充颜色" : "Solid Fill Color"}</div>
              <div className="bleed-swatch-row">
                {["#ffffff", "#000000", "#f5f0e6", "#d93025", "#1a73e8"].map((hex) => {
                  const curHex = curOverride?.solidColorHex || opts.solidColorHex;
                  return (
                    <button
                      key={hex}
                      type="button"
                      className={`bleed-swatch${curHex.toLowerCase() === hex ? " active" : ""}`}
                      style={{ background: hex }}
                      onClick={() => {
                        if (curOverride) updatePageOverride({ solidColorHex: hex });
                        else setOpts((o) => ({ ...o, solidColorHex: hex }));
                      }}
                    />
                  );
                })}
                <input
                  type="color"
                  value={curOverride?.solidColorHex || opts.solidColorHex}
                  onChange={(e) => {
                    const hex = e.target.value;
                    if (curOverride) updatePageOverride({ solidColorHex: hex });
                    else setOpts((o) => ({ ...o, solidColorHex: hex }));
                  }}
                  style={{ width: 28, height: 24, padding: 0, border: "none", background: "transparent", cursor: "pointer" }}
                />
              </div>
            </div>
          )}

          <div className="prop-card" style={{ display: "flex", flexDirection: "column", gap: 9 }}>
            <div className="prop-label">{lang === "zh" ? "印前与防错选项" : "Prepress & Safeguards"}</div>

            <label className="bleed-check-row">
              <span>{lang === "zh" ? "优先释放隐藏出血（Unclip）" : "Reveal hidden bleed (Unclip)"}</span>
              <input
                type="checkbox"
                checked={opts.unclipHidden}
                onChange={(e) => setOpts((o) => ({ ...o, unclipHidden: e.target.checked }))}
              />
            </label>

            <label className="bleed-check-row">
              <span>{lang === "zh" ? "跳过纯白边（避免边缘文字镜像）" : "Skip white edges (protect edge text)"}</span>
              <input
                type="checkbox"
                checked={opts.skipWhiteEdges}
                onChange={(e) => setOpts((o) => ({ ...o, skipWhiteEdges: e.target.checked }))}
              />
            </label>

            <label className="bleed-check-row">
              <span>{lang === "zh" ? "输出附带 K100 裁切角线" : "Include K100 Trim Crop Marks"}</span>
              <input
                type="checkbox"
                checked={opts.addCropMarks}
                onChange={(e) => setOpts((o) => ({ ...o, addCropMarks: e.target.checked }))}
              />
            </label>

            <label className="bleed-check-row">
              <span>{lang === "zh" ? "仅处理无出血页面（保留已有出血页）" : "Only process pages without bleed"}</span>
              <input
                type="checkbox"
                checked={opts.onlyNoBleedPages}
                onChange={(e) => setOpts((o) => ({ ...o, onlyNoBleedPages: e.target.checked }))}
              />
            </label>

            <label className="bleed-check-row">
              <span>
                {lang === "zh" ? `第 ${safeIdx + 1} 页单独微调模式/尺寸` : `Override P${safeIdx + 1} individually`}
              </span>
              <input
                type="checkbox"
                checked={Boolean(curOverride)}
                onChange={(e) => {
                  if (e.target.checked) {
                    updatePageOverride({
                      mode: opts.mode,
                      customSidesMm: { ...resolvedCurSides },
                      solidColorHex: opts.solidColorHex
                    });
                  } else {
                    updatePageOverride(null);
                  }
                }}
              />
            </label>
          </div>
        </aside>
      </div>
    </div>
  );
}
