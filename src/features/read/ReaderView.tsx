import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Columns2,
  FileText,
  FolderOpen,
  Info,
  LayoutGrid,
  ListTree,
  Maximize2,
  Minus,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PenLine,
  Plus,
  RotateCw,
  Scan,
  Sun
} from "lucide-react";
import { pdfjsLib } from "@/core/pdf-runtime";
import {
  buildReaderSpreadIndices,
  clampReaderZoom,
  computeReaderPageScale,
  type ReaderFitMode,
  type ReaderLayoutMode as ReaderLayout
} from "@/core/reader-layout";
import { releaseCanvas } from "@/core/runtime-utils";
import { openFilesWithPicker } from "@/platform/files";
import { useUiStore, type Theme } from "@/store/useUiStore";
import { useWorkspaceStore, type PageSlot, type SourceDocEntry } from "@/store/useWorkspaceStore";

type DrawerTab = "thumbs" | "outline";

interface OutlineItem {
  id: string;
  title: string;
  slotIdx: number | null;
  children: OutlineItem[];
}

function ReaderThumbItem({
  slotIdx,
  slot,
  active,
  onJump
}: {
  slotIdx: number;
  slot: PageSlot;
  active: boolean;
  onJump: (idx: number) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLButtonElement | null>(null);
  const [visible, setVisible] = useState(false);
  const getSlotPreviewCanvas = useWorkspaceStore((s) => s.getSlotPreviewCanvas);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: "200px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    void (async () => {
      const src = await getSlotPreviewCanvas(slotIdx);
      if (cancelled || !src || !canvasRef.current) return;
      const dst = canvasRef.current;
      const sc = Math.min(1, 200 / Math.max(1, src.width));
      dst.width = Math.max(1, Math.round(src.width * sc));
      dst.height = Math.max(1, Math.round(src.height * sc));
      dst.getContext("2d")?.drawImage(src, 0, 0, dst.width, dst.height);
    })();
    return () => {
      cancelled = true;
    };
  }, [visible, slotIdx, slot.docId, slot.origIdx, slot.extraRot, getSlotPreviewCanvas]);

  return (
    <button
      ref={wrapRef}
      type="button"
      className={`reader-thumb-btn${active ? " active" : ""}`}
      onClick={() => onJump(slotIdx)}
    >
      <div className="reader-thumb-frame">
        <canvas ref={canvasRef} width={110} height={150} />
      </div>
      <span className="reader-thumb-num">{slotIdx + 1}</span>
    </button>
  );
}

function ReaderPageSheet({
  slotIdx,
  slot,
  docEntry,
  cssW,
  cssH,
  cssScale,
  totalRot,
  scrollRoot,
  onRegisterEl
}: {
  slotIdx: number;
  slot: PageSlot;
  docEntry: SourceDocEntry;
  cssW: number;
  cssH: number;
  cssScale: number;
  totalRot: number;
  scrollRoot: HTMLDivElement | null;
  onRegisterEl: (idx: number, el: HTMLDivElement | null) => void;
}) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(
    () => slotIdx < 3 || slotIdx === useWorkspaceStore.getState().activeSlotIdx
  );
  const [renderedKey, setRenderedKey] = useState("");

  useEffect(() => {
    onRegisterEl(slotIdx, cardRef.current);
    return () => onRegisterEl(slotIdx, null);
  }, [slotIdx, onRegisterEl]);

  useEffect(() => {
    const el = cardRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        const hit = entries.some((e) => e.isIntersecting);
        setInView(hit);
      },
      {
        root: scrollRoot,
        rootMargin: "720px 0px"
      }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [scrollRoot]);

  useEffect(() => {
    if (!inView) {
      if (canvasRef.current) releaseCanvas(canvasRef.current);
      if (textLayerRef.current) textLayerRef.current.innerHTML = "";
      setRenderedKey("");
      return;
    }

    let cancelled = false;
    let renderTask: any = null;
    let textTask: any = null;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const maxDimCap = 3600;
    const rawTargetW = cssW * dpr;
    const rawTargetH = cssH * dpr;
    const capScale = Math.min(1, maxDimCap / Math.max(rawTargetW, rawTargetH, 1));
    const renderScale = Math.max(0.2, cssScale * dpr * capScale);
    const targetKey = `${slot.docId}_${slot.origIdx}_${totalRot}_${Math.round(cssW)}x${Math.round(cssH)}_${dpr.toFixed(2)}`;

    if (renderedKey === targetKey) return;

    void (async () => {
      try {
        const page = await docEntry.pdfJsDoc.getPage(slot.origIdx + 1);
        if (cancelled) return;

        const cv = canvasRef.current;
        if (!cv) return;
        const vp = page.getViewport({ scale: renderScale, rotation: totalRot });
        cv.width = Math.max(1, Math.round(vp.width));
        cv.height = Math.max(1, Math.round(vp.height));

        const ctx = cv.getContext("2d");
        if (!ctx) return;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, cv.width, cv.height);

        renderTask = page.render({ canvasContext: ctx, viewport: vp });
        await renderTask.promise;
        if (cancelled) return;
        setRenderedKey(targetKey);
        useWorkspaceStore.getState().notifyReaderPageRendered(slotIdx);

        // Render selectable text layer aligned with CSS dimensions
        const tlEl = textLayerRef.current;
        if (tlEl && typeof pdfjsLib.renderTextLayer === "function") {
          tlEl.innerHTML = "";
          tlEl.style.setProperty("--scale-factor", String(cssScale));
          const cssVp = page.getViewport({ scale: cssScale, rotation: totalRot });
          const textContent = await page.getTextContent();
          if (cancelled) return;
          textTask = pdfjsLib.renderTextLayer({
            textContentSource: textContent,
            container: tlEl,
            viewport: cssVp,
            textDivs: []
          });
          await textTask.promise;
        }
      } catch (err: any) {
        if (err?.name !== "RenderingCancelledException") {
          // Ignore cancellations during fast scroll/zoom
        }
      }
    })();

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel?.();
      } catch {
        // ignore
      }
      try {
        textTask?.cancel?.();
      } catch {
        // ignore
      }
    };
  }, [inView, docEntry, slot.docId, slot.origIdx, cssW, cssH, cssScale, totalRot, renderedKey]);

  return (
    <div
      ref={cardRef}
      data-slot-idx={slotIdx}
      className="reader-page-card"
      style={{ width: cssW, height: cssH }}
    >
      <canvas ref={canvasRef} className="reader-page-canvas" style={{ width: cssW, height: cssH }} />
      <div ref={textLayerRef} className="textLayer reader-text-layer" style={{ width: cssW, height: cssH }} />
    </div>
  );
}

export function ReaderView() {
  const {
    lang,
    theme,
    t,
    readerFocus,
    setTheme,
    setReaderFocus,
    setPillar,
    setPagesSub,
    openFlipbook,
    setInfoModalOpen,
    setRightStatus
  } = useUiStore();
  const { pages, sourceDocs, docOrder, activeSlotIdx, setActiveSlotIdx, setPreviewSlotIdx, rotateSlot, loadPdfFiles } =
    useWorkspaceStore();

  const [layout, setLayout] = useState<ReaderLayout>("single");
  const [fitMode, setFitMode] = useState<ReaderFitMode>("fit-width");
  const [customZoom, setCustomZoom] = useState<number>(1.0);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>("thumbs");
  const [outlineItems, setOutlineItems] = useState<OutlineItem[]>([]);
  const [pageInput, setPageInput] = useState<string>(String(activeSlotIdx + 1));
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({ w: 960, h: 720 });
  const [viewportEl, setViewportEl] = useState<HTMLDivElement | null>(null);

  const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const jumpingRef = useRef(false);
  const prevDocKeyRef = useRef<string>(docOrder.join("|"));

  const safeActiveIdx = Math.min(Math.max(0, activeSlotIdx), Math.max(0, pages.length - 1));

  useEffect(() => {
    const nextKey = docOrder.join("|");
    if (nextKey === prevDocKeyRef.current) return;
    prevDocKeyRef.current = nextKey;
    requestAnimationFrame(() => {
      const el = pageElsRef.current.get(safeActiveIdx);
      if (el && viewportEl) {
        jumpingRef.current = true;
        el.scrollIntoView({ behavior: "auto", block: "start" });
        setTimeout(() => {
          jumpingRef.current = false;
        }, 200);
      }
    });
  }, [docOrder, safeActiveIdx, viewportEl]);

  useEffect(() => {
    setPageInput(String(safeActiveIdx + 1));
  }, [safeActiveIdx]);

  useEffect(() => {
    if (!viewportEl || typeof ResizeObserver === "undefined") return;
    const updateSize = () => {
      setViewportSize({
        w: Math.max(320, viewportEl.clientWidth),
        h: Math.max(280, viewportEl.clientHeight)
      });
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(viewportEl);
    return () => ro.disconnect();
  }, [viewportEl]);

  // Load PDF bookmarks/outline from loaded documents
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const all: OutlineItem[] = [];
      let seq = 1;

      const resolveDestSlot = async (docId: string, pdfJsDoc: any, dest: any): Promise<number | null> => {
        try {
          let resolved = dest;
          if (typeof dest === "string") {
            resolved = await pdfJsDoc.getDestination(dest);
          }
          if (Array.isArray(resolved) && resolved[0]) {
            const pageIdx = await pdfJsDoc.getPageIndex(resolved[0]);
            const slotIdx = pages.findIndex((p) => p.docId === docId && p.origIdx === pageIdx);
            return slotIdx >= 0 ? slotIdx : null;
          }
        } catch {
          // ignore invalid destinations
        }
        return null;
      };

      const convertNode = async (docId: string, pdfJsDoc: any, node: any): Promise<OutlineItem> => {
        const slotIdx = node.dest ? await resolveDestSlot(docId, pdfJsDoc, node.dest) : null;
        const children: OutlineItem[] = [];
        if (Array.isArray(node.items)) {
          for (const ch of node.items) {
            children.push(await convertNode(docId, pdfJsDoc, ch));
          }
        }
        return {
          id: `ol_${seq++}`,
          title: String(node.title || "(Untitled)"),
          slotIdx,
          children
        };
      };

      for (const docId of docOrder) {
        const doc = sourceDocs.get(docId);
        if (!doc?.pdfJsDoc) continue;
        try {
          const rawOutline = await doc.pdfJsDoc.getOutline();
          if (cancelled) return;
          if (Array.isArray(rawOutline) && rawOutline.length) {
            for (const item of rawOutline) {
              all.push(await convertNode(docId, doc.pdfJsDoc, item));
            }
          }
        } catch {
          // ignore
        }
      }

      if (!cancelled) setOutlineItems(all);
    })();
    return () => {
      cancelled = true;
    };
  }, [docOrder, sourceDocs, pages]);

  const registerPageEl = useCallback((idx: number, el: HTMLDivElement | null) => {
    if (el) pageElsRef.current.set(idx, el);
    else pageElsRef.current.delete(idx);
  }, []);

  const jumpToPage = useCallback(
    (targetIdx: number) => {
      if (!pages.length) return;
      const clamped = Math.max(0, Math.min(pages.length - 1, targetIdx));
      setActiveSlotIdx(clamped);
      setPreviewSlotIdx(clamped);
      const el = pageElsRef.current.get(clamped);
      if (el && viewportEl) {
        jumpingRef.current = true;
        el.scrollIntoView({ behavior: "smooth", block: "start" });
        setTimeout(() => {
          jumpingRef.current = false;
        }, 420);
      }
    },
    [pages.length, setActiveSlotIdx, setPreviewSlotIdx, viewportEl]
  );

  // Sync active page indicator while user scrolls continuously
  const handleViewportScroll = useCallback(() => {
    if (jumpingRef.current || !viewportEl) return;
    const vpRect = viewportEl.getBoundingClientRect();
    const probeY = vpRect.top + vpRect.height * 0.34;
    let bestIdx = safeActiveIdx;
    let bestDist = Infinity;
    pageElsRef.current.forEach((el, idx) => {
      const r = el.getBoundingClientRect();
      if (r.bottom < vpRect.top || r.top > vpRect.bottom) return;
      const dist =
        probeY >= r.top && probeY <= r.bottom ? 0 : Math.min(Math.abs(r.top - probeY), Math.abs(r.bottom - probeY));
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = idx;
      }
    });
    if (bestIdx !== safeActiveIdx) {
      setActiveSlotIdx(bestIdx);
      setPreviewSlotIdx(bestIdx);
    }
  }, [viewportEl, safeActiveIdx, setActiveSlotIdx, setPreviewSlotIdx]);

  // Compute ergonomic reading scale for each page
  const pageMetrics = useMemo(() => {
    return pages.map((slot) => {
      const doc = sourceDocs.get(slot.docId);
      const orig = doc?.origPages[slot.origIdx];
      const totalRot = ((orig?.rot || 0) + slot.extraRot) % 360;
      const isRot90 = totalRot % 180 !== 0;
      const wPt = orig ? (isRot90 ? orig.hPt : orig.wPt) : 595;
      const hPt = orig ? (isRot90 ? orig.wPt : orig.hPt) : 842;

      const { cssScale, cssW, cssH } = computeReaderPageScale(
        wPt,
        hPt,
        viewportSize.w,
        viewportSize.h,
        layout,
        fitMode,
        customZoom
      );

      return {
        slot,
        doc,
        orig,
        totalRot,
        cssScale,
        cssW,
        cssH,
        wMm: Math.round(orig ? (isRot90 ? orig.hMm : orig.wMm) : 210),
        hMm: Math.round(orig ? (isRot90 ? orig.wMm : orig.hMm) : 297)
      };
    });
  }, [pages, sourceDocs, viewportSize, layout, fitMode, customZoom]);

  const activeMetric = pageMetrics[safeActiveIdx];
  const displayZoomPct = Math.round((activeMetric?.cssScale || customZoom) * 100);

  const stepZoom = useCallback(
    (delta: number) => {
      const base = fitMode === "custom" ? customZoom : activeMetric?.cssScale || 1.0;
      const next = clampReaderZoom(base + delta);
      setFitMode("custom");
      setCustomZoom(next);
    },
    [fitMode, customZoom, activeMetric?.cssScale]
  );

  const handleWheel = (ev: React.WheelEvent<HTMLDivElement>) => {
    if (!ev.ctrlKey && !ev.metaKey) return;
    ev.preventDefault();
    stepZoom(ev.deltaY < 0 ? 0.1 : -0.1);
  };

  // Keyboard shortcuts for Reading Mode
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      const mod = ev.ctrlKey || ev.metaKey;
      if (mod && (ev.key === "=" || ev.key === "+")) {
        ev.preventDefault();
        stepZoom(0.12);
      } else if (mod && ev.key === "-") {
        ev.preventDefault();
        stepZoom(-0.12);
      } else if (mod && ev.key === "0") {
        ev.preventDefault();
        setFitMode("fit-width");
      } else if (ev.key === "ArrowLeft" || ev.key === "PageUp") {
        ev.preventDefault();
        jumpToPage(safeActiveIdx - (layout === "dual" ? 2 : 1));
      } else if (ev.key === "ArrowRight" || ev.key === "PageDown") {
        ev.preventDefault();
        jumpToPage(safeActiveIdx + (layout === "dual" ? 2 : 1));
      } else if (ev.key === "Home") {
        ev.preventDefault();
        jumpToPage(0);
      } else if (ev.key === "End") {
        ev.preventDefault();
        jumpToPage(pages.length - 1);
      } else if (ev.key === "Escape" && readerFocus) {
        setReaderFocus(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [stepZoom, jumpToPage, safeActiveIdx, layout, pages.length, readerFocus, setReaderFocus]);

  useEffect(() => {
    const docName = activeMetric?.doc?.name || "";
    setRightStatus({
      badge: t("pillarRead"),
      badgeKind: "default",
      main:
        lang === "zh"
          ? `${docName ? `${docName} · ` : ""}第 ${safeActiveIdx + 1} / ${pages.length} 页 · 支持框选复制文字 · Ctrl+滚轮缩放`
          : `${docName ? `${docName} · ` : ""}Page ${safeActiveIdx + 1} / ${pages.length} · Selectable text · Ctrl+Wheel zoom`,
      meta: `${activeMetric?.wMm || 210}×${activeMetric?.hMm || 297}mm · ${displayZoomPct}%`
    });
  }, [activeMetric, safeActiveIdx, pages.length, displayZoomPct, lang, t, setRightStatus]);

  // Group pages into rows for Single Scroll vs Two-Page Spread
  const spreadRows = useMemo(() => {
    const indexRows = buildReaderSpreadIndices(pageMetrics.length, layout);
    return indexRows.map((row) => row.map((idx) => ({ ...pageMetrics[idx], slotIdx: idx })));
  }, [layout, pageMetrics]);

  const renderOutlineNodes = (nodes: OutlineItem[], depth = 0): React.ReactNode => {
    return nodes.map((item) => (
      <div key={item.id}>
        <button
          type="button"
          className={`reader-outline-btn${item.slotIdx === safeActiveIdx ? " active" : ""}`}
          style={{ paddingLeft: 10 + depth * 12 }}
          disabled={item.slotIdx === null}
          title={item.title}
          onClick={() => {
            if (item.slotIdx !== null) jumpToPage(item.slotIdx);
          }}
        >
          <span className="reader-outline-title">{item.title}</span>
          {item.slotIdx !== null && <span className="reader-outline-page">{item.slotIdx + 1}</span>}
        </button>
        {item.children.length > 0 && renderOutlineNodes(item.children, depth + 1)}
      </div>
    ));
  };

  return (
    <div className="reader-shell">
      <header className="top-action-strip reader-toolbar">
        <div className="strip-left" style={{ gap: 6, flexWrap: "wrap" }}>
          <button
            type="button"
            className={`ghost-btn${readerFocus ? "" : " active"}`}
            title={readerFocus ? t("readExitFocus") : t("readFocusMode")}
            onClick={() => setReaderFocus(!readerFocus)}
          >
            {readerFocus ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
            <span>{readerFocus ? t("readExitFocus") : t("readFocusMode")}</span>
          </button>

          <button
            type="button"
            className={`ghost-btn${drawerOpen ? " active" : ""}`}
            onClick={() => setDrawerOpen(!drawerOpen)}
          >
            <ListTree size={14} />
            <span>{t("readThumbnails")}</span>
          </button>

          <div className="reader-pager-pill">
            <button
              type="button"
              className="pager-btn"
              disabled={safeActiveIdx <= 0}
              onClick={() => jumpToPage(safeActiveIdx - 1)}
              title={lang === "zh" ? "上一页" : "Previous"}
            >
              <ChevronLeft size={14} />
            </button>
            <input
              type="text"
              inputMode="numeric"
              className="reader-page-input"
              value={pageInput}
              aria-label="Page number"
              onChange={(e) => setPageInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  const num = parseInt(pageInput, 10);
                  if (!Number.isNaN(num)) jumpToPage(num - 1);
                  (e.currentTarget as HTMLInputElement).blur();
                }
              }}
              onBlur={() => {
                const num = parseInt(pageInput, 10);
                if (!Number.isNaN(num) && num >= 1 && num <= pages.length) {
                  if (num - 1 !== safeActiveIdx) jumpToPage(num - 1);
                } else {
                  setPageInput(String(safeActiveIdx + 1));
                }
              }}
            />
            <span className="reader-page-total">/ {pages.length}</span>
            <button
              type="button"
              className="pager-btn"
              disabled={safeActiveIdx >= pages.length - 1}
              onClick={() => jumpToPage(safeActiveIdx + 1)}
              title={lang === "zh" ? "下一页" : "Next"}
            >
              <ChevronRight size={14} />
            </button>
          </div>

          <div className="reader-seg-group" role="group" aria-label="Reading layout">
            <button
              type="button"
              className={`ghost-btn${layout === "single" ? " active" : ""}`}
              onClick={() => setLayout("single")}
            >
              <FileText size={13} />
              <span>{t("readSinglePage")}</span>
            </button>
            <button
              type="button"
              className={`ghost-btn${layout === "dual" ? " active" : ""}`}
              onClick={() => setLayout("dual")}
            >
              <Columns2 size={13} />
              <span>{t("readDualPage")}</span>
            </button>
          </div>

          <div className="reader-seg-group" role="group" aria-label="Reading zoom">
            <button
              type="button"
              className={`ghost-btn${fitMode === "fit-width" ? " active" : ""}`}
              onClick={() => setFitMode("fit-width")}
            >
              <Scan size={13} />
              <span>{t("readFitWidth")}</span>
            </button>
            <button
              type="button"
              className={`ghost-btn${fitMode === "fit-page" ? " active" : ""}`}
              onClick={() => setFitMode("fit-page")}
            >
              <Maximize2 size={13} />
              <span>{t("readFitPage")}</span>
            </button>
            <button
              type="button"
              className="ghost-btn icon-only-btn"
              onClick={() => stepZoom(-0.15)}
              title={lang === "zh" ? "缩小" : "Zoom Out"}
            >
              <Minus size={13} />
            </button>
            <button
              type="button"
              className="ghost-btn"
              style={{ minWidth: 52, justifyContent: "center", fontVariantNumeric: "tabular-nums" }}
              onClick={() => {
                setFitMode("custom");
                setCustomZoom(1.0);
              }}
              title={lang === "zh" ? "重置为 100%" : "Reset 100%"}
            >
              {displayZoomPct}%
            </button>
            <button
              type="button"
              className="ghost-btn icon-only-btn"
              onClick={() => stepZoom(0.15)}
              title={lang === "zh" ? "放大" : "Zoom In"}
            >
              <Plus size={13} />
            </button>
          </div>

          <button
            type="button"
            className="ghost-btn icon-only-btn"
            title={t("rotatePageBtn")}
            onClick={() => rotateSlot(safeActiveIdx)}
          >
            <RotateCw size={14} />
          </button>
        </div>

        <div className="strip-right" style={{ gap: 6 }}>
          {readerFocus && (
            <>
              <button
                type="button"
                className="ghost-btn icon-only-btn"
                title={t("addPdfBtn")}
                onClick={async () => {
                  const files = await openFilesWithPicker(".pdf,application/pdf", true);
                  if (files.length) await loadPdfFiles(files, { enterReadMode: true });
                }}
              >
                <FolderOpen size={14} />
              </button>
              <div
                className="theme-segmented"
                role="radiogroup"
                aria-label={lang === "zh" ? "切换主题风格" : "Theme Mode"}
              >
                {(
                  [
                    { id: "dark", icon: <Moon size={12} />, title: lang === "zh" ? "深邃暗色 (Dark)" : "Dark Theme" },
                    { id: "light", icon: <Sun size={12} />, title: lang === "zh" ? "极简浅白 (Light)" : "Light Theme" },
                    { id: "paper", icon: <BookOpen size={12} />, title: lang === "zh" ? "温暖纸感 (Paper)" : "Paper Theme" }
                  ] as { id: Theme; icon: React.ReactNode; title: string }[]
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={theme === item.id}
                    className={`theme-seg-btn${theme === item.id ? " active" : ""}`}
                    title={item.title}
                    onClick={() => setTheme(item.id)}
                  >
                    {item.icon}
                  </button>
                ))}
              </div>
            </>
          )}
          <button
            type="button"
            className="ghost-btn"
            title="Ctrl+D"
            onClick={() => setInfoModalOpen(true)}
          >
            <Info size={14} />
            <span>{t("docInfoShort")}</span>
          </button>
          <button type="button" className="ghost-btn" onClick={openFlipbook}>
            <BookOpen size={14} />
            <span>{t("playFlipbookBtn")}</span>
          </button>
          <button
            type="button"
            className="ghost-btn"
            onClick={() => {
              setReaderFocus(false);
              setPillar("pages");
              setPagesSub("organize");
            }}
          >
            <LayoutGrid size={14} />
            <span>{t("readBackToStudio")}</span>
          </button>
          <button
            type="button"
            className="primary-btn"
            onClick={() => {
              setReaderFocus(false);
              setPagesSub("text");
            }}
          >
            <PenLine size={14} />
            <span>{t("readEditThisPage")}</span>
          </button>
        </div>
      </header>

      <div className="reader-body">
        {drawerOpen && (
          <aside className="reader-drawer">
            <div className="reader-drawer-tabs">
              <button
                type="button"
                className={`reader-tab-btn${drawerTab === "thumbs" ? " active" : ""}`}
                onClick={() => setDrawerTab("thumbs")}
              >
                {t("readThumbnails")}
              </button>
              <button
                type="button"
                className={`reader-tab-btn${drawerTab === "outline" ? " active" : ""}`}
                onClick={() => setDrawerTab("outline")}
              >
                {t("readOutline")}
              </button>
            </div>
            <div className="reader-drawer-scroll">
              {drawerTab === "thumbs" ? (
                <div className="reader-thumb-list">
                  {pages.map((slot, idx) => (
                    <ReaderThumbItem
                      key={slot.uid}
                      slotIdx={idx}
                      slot={slot}
                      active={idx === safeActiveIdx}
                      onJump={jumpToPage}
                    />
                  ))}
                </div>
              ) : outlineItems.length > 0 ? (
                <div className="reader-outline-list">{renderOutlineNodes(outlineItems)}</div>
              ) : (
                <div className="reader-outline-empty">{t("readNoOutline")}</div>
              )}
            </div>
          </aside>
        )}

        <div
          ref={setViewportEl}
          className="reader-viewport"
          onScroll={handleViewportScroll}
          onWheel={handleWheel}
        >
          <div className="reader-pages-stack">
            {spreadRows.map((row, rIdx) => (
              <div key={row.map((m) => m.slot.uid).join("_") || rIdx} className="reader-spread-row">
                {row.map((m) =>
                  m.doc ? (
                    <ReaderPageSheet
                      key={m.slot.uid}
                      slotIdx={m.slotIdx}
                      slot={m.slot}
                      docEntry={m.doc}
                      cssW={m.cssW}
                      cssH={m.cssH}
                      cssScale={m.cssScale}
                      totalRot={m.totalRot}
                      scrollRoot={viewportEl}
                      onRegisterEl={registerPageEl}
                    />
                  ) : null
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
