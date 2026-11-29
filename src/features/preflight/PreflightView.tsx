import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Info,
  Minus,
  Plus,
  Wrench,
  XCircle
} from "lucide-react";
import { PDFLib } from "@/core/pdf-runtime";
import { ShibaPrepress } from "@/core/engines";
import {
  buildAggregatedPreflightItems,
  buildPreflightFlatSteps,
  type PreflightAuditItem,
  type PreflightHighlightLoc
} from "@/core/preflight-audit";
import { saveBlobToDisk } from "@/platform/files";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";

const PT_TO_MM = 25.4 / 72.0;

export function PreflightView() {
  const { lang, rightWidth, setRightWidth, pushToast, t, openFlipbook, setInfoModalOpen, setRightStatus, setPrepressSub } =
    useUiStore();
  const { docOrder, sourceDocs, pages, getSlotPreviewCanvas, buildWorkspacePdfBytes } = useWorkspaceStore();

  const [focusSlotIdx, setFocusSlotIdx] = useState<number>(0);
  const [selectedCardIdx, setSelectedCardIdx] = useState<number>(-1);
  const [activeLocs, setActiveLocs] = useState<PreflightHighlightLoc[]>([]);
  const [stepCursor, setStepCursor] = useState<number>(-1);
  const [zoom, setZoom] = useState<number>(1.0);
  const [stageViewportW, setStageViewportW] = useState<number>(740);
  const [fixing, setFixing] = useState(false);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawerRef = useRef<HTMLElement | null>(null);

  const safeSlotIdx = Math.min(focusSlotIdx, Math.max(0, pages.length - 1));

  const auditItems = useMemo<PreflightAuditItem[]>(
    () => buildAggregatedPreflightItems(docOrder, sourceDocs, pages, t),
    [docOrder, sourceDocs, pages, t]
  );

  const flatSteps = useMemo(() => buildPreflightFlatSteps(auditItems), [auditItems]);

  const okCount = auditItems.filter((i) => i.status === "ok").length;
  const warnCount = auditItems.filter((i) => i.status === "warn").length;
  const errCount = auditItems.filter((i) => i.status === "err").length;

  const { pageWPt, pageHPt } = useMemo(() => {
    const slot = pages[safeSlotIdx];
    if (!slot) return { pageWPt: 595, pageHPt: 842 };
    const orig = sourceDocs.get(slot.docId)?.origPages[slot.origIdx];
    if (!orig) return { pageWPt: 595, pageHPt: 842 };
    const isRot90 = ((orig.rot + slot.extraRot) % 180) !== 0;
    return {
      pageWPt: Math.max(72, isRot90 ? orig.hPt : orig.wPt),
      pageHPt: Math.max(72, isRot90 ? orig.wPt : orig.hPt)
    };
  }, [pages, safeSlotIdx, sourceDocs]);

  const stageCssW = Math.round(Math.min(720, Math.max(240, stageViewportW - 64)) * zoom);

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

  const matchedCursor = useMemo(() => {
    if (!activeLocs.length) return stepCursor;
    const idx = flatSteps.findIndex((st) => st.cardIdx === selectedCardIdx && st.slotIdx === safeSlotIdx);
    return idx >= 0 ? idx : stepCursor;
  }, [flatSteps, selectedCardIdx, safeSlotIdx, activeLocs.length, stepCursor]);

  const jumpToIssue = (cardIdx: number, allLocs: PreflightHighlightLoc[], targetSlotIdx: number, explicitCursor?: number) => {
    const samePage = allLocs.filter((x) => x.slotIdx === targetSlotIdx);
    setSelectedCardIdx(cardIdx);
    setFocusSlotIdx(targetSlotIdx);
    setActiveLocs(samePage);
    if (typeof explicitCursor === "number") {
      setStepCursor(explicitCursor);
    } else {
      const found = flatSteps.findIndex((st) => st.cardIdx === cardIdx && st.slotIdx === targetSlotIdx);
      if (found >= 0) setStepCursor(found);
    }
    requestAnimationFrame(() => {
      const cardEl = drawerRef.current?.querySelector(`.pf-card[data-pf-idx="${cardIdx}"]`);
      if (cardEl && typeof cardEl.scrollIntoView === "function") {
        cardEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });
  };

  const stepIssue = (delta: number) => {
    if (!flatSteps.length) return;
    const cur = matchedCursor >= 0 ? matchedCursor : 0;
    const next = matchedCursor < 0 && delta > 0 ? 0 : (cur + delta + flatSteps.length) % flatSteps.length;
    const st = flatSteps[next];
    jumpToIssue(st.cardIdx, st.locations, st.slotIdx, next);
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const cv = await getSlotPreviewCanvas(safeSlotIdx);
      if (cancelled || !cv || !canvasRef.current) return;
      const dst = canvasRef.current;
      dst.width = cv.width;
      dst.height = cv.height;
      const ctx = dst.getContext("2d");
      if (ctx) ctx.drawImage(cv, 0, 0);
    })();
    return () => {
      cancelled = true;
    };
  }, [safeSlotIdx, pages, getSlotPreviewCanvas]);

  useEffect(() => {
    setRightStatus({
      badge: t("pillarPreflight"),
      badgeKind: errCount > 0 ? "err" : warnCount > 0 ? "warn" : "ok",
      main:
        lang === "zh"
          ? `8 项印前规范检查：${okCount} 通过 · ${warnCount} 留意 · ${errCount} 风险${flatSteps.length ? ` · 点击右侧卡片或「下一条」定位高亮` : ""}`
          : `8-point preflight audit: ${okCount} passed · ${warnCount} warn · ${errCount} error(s)`,
      meta: `P${safeSlotIdx + 1}/${pages.length} · ${Math.round(zoom * 100)}%`
    });
  }, [okCount, warnCount, errCount, flatSteps.length, safeSlotIdx, pages.length, zoom, lang, t, setRightStatus]);

  const handleOneClickK100 = async () => {
    setFixing(true);
    try {
      const merged = await buildWorkspacePdfBytes();
      const pdfDoc = await PDFLib.PDFDocument.load(merged, { ignoreEncryption: true });
      ShibaPrepress.applyPureBlackK100ToDoc(pdfDoc);
      const outBytes = await pdfDoc.save({ useObjectStreams: true });
      const stem = (sourceDocs.get(docOrder[0])?.name || "ShibaPDF").replace(/\.pdf$/i, "");
      await saveBlobToDisk(
        new Blob([outBytes as unknown as BlobPart], { type: "application/pdf" }),
        `${stem}_K100.pdf`
      );
      pushToast(lang === "zh" ? "已生成纯黑 K100 PDF" : "Exported Pure K100 PDF", "success");
    } catch (err: any) {
      pushToast(t("errExportPdf") + (err?.message || String(err)), "error");
    } finally {
      setFixing(false);
    }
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

  const visibleHighlights = activeLocs.filter((l) => l.slotIdx === safeSlotIdx);
  const dispStepIdx = matchedCursor >= 0 ? matchedCursor + 1 : 0;

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
      {/* Top Action Strip: Matches v2.1.7 #stripPreflight */}
      <header className="top-action-strip">
        <div className="strip-left" style={{ gap: 8 }}>
          <span style={{ fontSize: 13.5, fontWeight: 600 }}>{t("preflightReportTitle")}</span>
          <div id="pfScorePills" style={{ display: "flex", gap: 6 }}>
            {errCount > 0 && <span className="status-pill err">{t("pfErrCount", { n: errCount })}</span>}
            {warnCount > 0 && <span className="status-pill warn">{t("pfWarnCount", { n: warnCount })}</span>}
            <span className="status-pill ok">{t("pfPassCount", { n: okCount })}</span>
          </div>

          {flatSteps.length > 0 && (
            <div id="pfNavGroup" className="soft-pills" style={{ marginLeft: 4 }}>
              <button id="pfPrevIssueBtn" className="soft-pill" type="button" onClick={() => stepIssue(-1)}>
                <ChevronLeft size={13} />
                <span>{t("pfPrevBtn")}</span>
              </button>
              <span
                id="pfIssueCounter"
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  padding: "0 8px",
                  color: "var(--text-1)",
                  fontVariantNumeric: "tabular-nums"
                }}
              >
                {dispStepIdx} / {flatSteps.length}
              </span>
              <button id="pfNextIssueBtn" className="soft-pill" type="button" onClick={() => stepIssue(1)}>
                <span>{t("pfNextBtn")}</span>
                <ChevronRight size={13} />
              </button>
            </div>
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
            <span>{t("docInfoBtn")}</span>
          </button>
          <button type="button" className="primary-btn" disabled={fixing} onClick={handleOneClickK100}>
            <Wrench size={14} />
            <span>{lang === "zh" ? "导出纯黑 K100" : "Export K100"}</span>
          </button>
        </div>
      </header>

      {/* Main Body: Left Preview Stage + Resizable Splitter + Right Preflight Drawer (v2.1.7 Layout) */}
      <div className="workspace-body" style={{ flex: 1, minHeight: 0 }}>
        <div
          style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0, position: "relative" }}
        >
          <div
            ref={viewportRef}
            id="stageViewport"
            className="stage-viewport"
            onWheel={(ev) => {
              if (!ev.ctrlKey && !ev.metaKey) return;
              ev.preventDefault();
              setZoom((z) => Math.max(0.5, Math.min(2.4, Number((z + (ev.deltaY < 0 ? 0.12 : -0.12)).toFixed(2)))));
            }}
          >
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12, margin: "auto" }}>
              <div
                id="spreadViewContainer"
                className="paper-frame"
                style={{
                  position: "relative",
                  display: "inline-block",
                  width: `${stageCssW}px`,
                  maxWidth: "none"
                }}
              >
                <canvas ref={canvasRef} style={{ width: "100%", height: "auto", display: "block" }} />

                {visibleHighlights.length > 0 && (
                  <div id="pfHighlightOverlay" className="overlay-layer">
                    {visibleHighlights.map((loc, idx) => (
                      <div
                        key={idx}
                        className={`pf-highlight-box${loc.isPerimeter ? " perimeter" : ""}`}
                        style={{
                          left: `${loc.u * 100}%`,
                          top: `${loc.v * 100}%`,
                          width: `${Math.max(3, loc.uw * 100)}%`,
                          height: `${Math.max(2, loc.vh * 100)}%`
                        }}
                      >
                        <svg className="pf-highlight-svg" aria-hidden="true">
                          <rect
                            className="pf-highlight-rect"
                            x="1"
                            y="1"
                            rx={loc.isPerimeter ? 0 : 2}
                          />
                        </svg>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="floating-pager" style={{ bottom: 16 }}>
            <button
              type="button"
              className="pager-btn"
              disabled={safeSlotIdx <= 0}
              onClick={() => {
                setFocusSlotIdx(Math.max(0, safeSlotIdx - 1));
                setActiveLocs([]);
              }}
            >
              <ChevronLeft size={14} />
            </button>
            <span className="pager-text">
              {safeSlotIdx + 1} / {pages.length}
            </span>
            <button
              type="button"
              className="pager-btn"
              disabled={safeSlotIdx >= pages.length - 1}
              onClick={() => {
                setFocusSlotIdx(Math.min(pages.length - 1, safeSlotIdx + 1));
                setActiveLocs([]);
              }}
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

        <div
          id="rightSplitter"
          className="col-splitter"
          title="Drag to resize · Double-click to reset"
          onDoubleClick={() => setRightWidth(340)}
          onPointerDown={handleRightSplitterDown}
        />

        <aside
          ref={drawerRef}
          id="preflightDrawer"
          className="preflight-drawer"
          style={{ width: rightWidth, flex: `0 0 ${rightWidth}px` }}
        >
          {auditItems.map((it, cardIdx) => {
            const hasLocs = it.locations.length > 0;
            const uniqueSlots = Array.from(new Set(it.locations.map((l) => l.slotIdx))).sort((a, b) => a - b);
            const isCardSel = selectedCardIdx === cardIdx;

            return (
              <div
                key={it.id}
                data-pf-idx={cardIdx}
                className={`pf-card${hasLocs ? " clickable" : ""}${isCardSel ? " selected" : ""}`}
                onClick={hasLocs ? () => jumpToIssue(cardIdx, it.locations, it.locations[0].slotIdx) : undefined}
              >
                <div className="pf-card-head">
                  <span className={`pf-icon ${it.status}`} style={{ display: "inline-flex" }}>
                    {it.status === "ok" ? (
                      <CheckCircle2 size={16} />
                    ) : it.status === "err" ? (
                      <XCircle size={16} />
                    ) : (
                      <AlertTriangle size={16} />
                    )}
                  </span>
                  <div className="pf-card-title">{it.title}</div>
                </div>

                <div className="pf-card-desc">{it.desc}</div>

                {(hasLocs || it.fixAction) && (
                  <div className="pf-jump-row">
                    {uniqueSlots.slice(0, 12).map((sIdx) => {
                      const isCur = isCardSel && safeSlotIdx === sIdx && activeLocs.length > 0;
                      return (
                        <button
                          key={sIdx}
                          type="button"
                          className={`pf-jump-chip${isCur ? " active" : ""}`}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            jumpToIssue(cardIdx, it.locations, sIdx);
                          }}
                        >
                          <Crosshair size={11} />
                          <span>{t("pfLocatePage", { p: sIdx + 1 })}</span>
                        </button>
                      );
                    })}

                    {it.fixAction === "exportK100" && (
                      <button
                        type="button"
                        className="pf-jump-chip"
                        disabled={fixing}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          void handleOneClickK100();
                        }}
                      >
                        <Wrench size={11} />
                        <span>{t("pfFixK100Btn")}</span>
                      </button>
                    )}

                    {it.fixAction === "openBleed" && (
                      <button
                        type="button"
                        className="pf-jump-chip"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setPrepressSub("bleed");
                        }}
                      >
                        <Wrench size={11} />
                        <span>{t("pfFixBleedBtn")}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </aside>
      </div>
    </div>
  );
}
