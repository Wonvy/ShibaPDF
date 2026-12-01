import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Columns2,
  Eye,
  FileText,
  FolderOpen,
  Hand,
  Info,
  LayoutGrid,
  List,
  ListTree,
  Maximize,
  Maximize2,
  Minimize,
  Minus,
  Moon,
  MousePointer2,
  PanelLeftClose,
  PanelLeftOpen,
  PenLine,
  Plus,
  RotateCw,
  Scan,
  Search,
  Settings,
  Sun,
  X
} from "lucide-react";
import { pdfjsLib } from "@/core/pdf-runtime";
import {
  buildReaderSpreadIndices,
  clampReaderZoom,
  computeReaderPageScale,
  computeReaderProgressPercent,
  findTextMatchesInPages,
  getAdjacentReaderSlot,
  getVisibleReaderRows,
  type ReaderFitMode,
  type ReaderLayoutMode as ReaderLayout,
  type ReaderSearchMatch
} from "@/core/reader-layout";
import { releaseCanvas } from "@/core/runtime-utils";
import { openFilesWithPicker } from "@/platform/files";
import { onAppFullscreenChange, setAppFullscreen } from "@/platform/window";
import { useUiStore, type ReaderPageTone, type ReaderRenderQuality, type Theme } from "@/store/useUiStore";
import { useWorkspaceStore, type PageSlot, type SourceDocEntry } from "@/store/useWorkspaceStore";

type DrawerTab = "thumbs" | "outline";

interface OutlineItem {
  id: string;
  title: string;
  slotIdx: number | null;
  children: OutlineItem[];
}

const READ_POS_STORAGE_KEY = "shibapdf_read_pos_map";
const MAX_STORED_READ_POS = 50;

function readSavedDocPositions(): Record<string, number> {
  try {
    const raw = localStorage.getItem(READ_POS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveDocPosition(docKey: string, slotIdx: number): void {
  if (!docKey) return;
  try {
    const map = readSavedDocPositions();
    if (slotIdx <= 0) {
      delete map[docKey];
    } else {
      delete map[docKey];
      map[docKey] = slotIdx;
      const keys = Object.keys(map);
      while (keys.length > MAX_STORED_READ_POS) {
        const oldest = keys.shift();
        if (oldest) delete map[oldest];
      }
    }
    localStorage.setItem(READ_POS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

function applyTextLayerHighlights(
  container: HTMLDivElement | null,
  query: string,
  activeMatchInPage: number | null
): void {
  if (!container) return;
  const spans = Array.from(container.querySelectorAll("span")) as HTMLSpanElement[];
  const needle = query.trim();
  const needleLower = needle.toLowerCase();
  let pageMatchSeq = 0;

  for (const span of spans) {
    if (span.dataset.origText === undefined) {
      span.dataset.origText = span.textContent || "";
    }
    const orig = span.dataset.origText;

    if (!needleLower) {
      if (span.querySelector("mark.reader-search-hit")) {
        span.textContent = orig;
      }
      continue;
    }

    const origLower = orig.toLowerCase();
    if (!origLower.includes(needleLower)) {
      if (span.querySelector("mark.reader-search-hit")) {
        span.textContent = orig;
      }
      continue;
    }

    const frag = document.createDocumentFragment();
    let pos = 0;
    while (pos < orig.length) {
      const hit = origLower.indexOf(needleLower, pos);
      if (hit === -1) {
        frag.appendChild(document.createTextNode(orig.slice(pos)));
        break;
      }
      if (hit > pos) {
        frag.appendChild(document.createTextNode(orig.slice(pos, hit)));
      }
      const mark = document.createElement("mark");
      mark.className =
        activeMatchInPage !== null && pageMatchSeq === activeMatchInPage
          ? "reader-search-hit active"
          : "reader-search-hit";
      mark.textContent = orig.slice(hit, hit + needle.length);
      frag.appendChild(mark);
      pageMatchSeq++;
      pos = hit + needle.length;
    }
    span.textContent = "";
    span.appendChild(frag);
  }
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
      const sc = Math.min(1, 360 / Math.max(1, src.width));
      dst.width = Math.max(1, Math.round(src.width * sc));
      dst.height = Math.max(1, Math.round(src.height * sc));
      dst.getContext("2d")?.drawImage(src, 0, 0, dst.width, dst.height);
    })();
    return () => {
      cancelled = true;
    };
  }, [visible, slotIdx, slot.docId, slot.origIdx, slot.extraRot, getSlotPreviewCanvas]);

  useEffect(() => {
    if (active && wrapRef.current) {
      wrapRef.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [active]);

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
  renderQuality,
  textLayerEnabled,
  forceInView,
  searchQuery,
  activeMatchInPage,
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
  renderQuality: ReaderRenderQuality;
  textLayerEnabled: boolean;
  forceInView?: boolean;
  searchQuery: string;
  activeMatchInPage: number | null;
  scrollRoot: HTMLDivElement | null;
  onRegisterEl: (idx: number, el: HTMLDivElement | null) => void;
}) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(
    () => Boolean(forceInView) || slotIdx < 3 || slotIdx === useWorkspaceStore.getState().activeSlotIdx
  );
  const [renderedKey, setRenderedKey] = useState("");
  const [textLayerSeq, setTextLayerSeq] = useState(0);

  useEffect(() => {
    onRegisterEl(slotIdx, cardRef.current);
    return () => onRegisterEl(slotIdx, null);
  }, [slotIdx, onRegisterEl]);

  useEffect(() => {
    if (forceInView) {
      setInView(true);
      return;
    }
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
  }, [scrollRoot, forceInView]);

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

    const qualityCfg =
      renderQuality === "standard"
        ? { dprCap: 1, maxDimCap: 2400 }
        : renderQuality === "ultra"
          ? { dprCap: 3, maxDimCap: 4800 }
          : { dprCap: 2, maxDimCap: 3600 };
    const dpr = Math.min(window.devicePixelRatio || 1, qualityCfg.dprCap);
    const maxDimCap = qualityCfg.maxDimCap;
    const rawTargetW = cssW * dpr;
    const rawTargetH = cssH * dpr;
    const capScale = Math.min(1, maxDimCap / Math.max(rawTargetW, rawTargetH, 1));
    const renderScale = Math.max(0.2, cssScale * dpr * capScale);
    const targetKey = `${slot.docId}_${slot.origIdx}_${totalRot}_${Math.round(cssW)}x${Math.round(cssH)}_${dpr.toFixed(2)}_${renderQuality}_${textLayerEnabled ? 1 : 0}`;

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
        if (tlEl) {
          tlEl.innerHTML = "";
          if (textLayerEnabled && typeof pdfjsLib.renderTextLayer === "function") {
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
            if (!cancelled) setTextLayerSeq((n) => n + 1);
          }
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
  }, [
    inView,
    docEntry,
    slot.docId,
    slot.origIdx,
    cssW,
    cssH,
    cssScale,
    totalRot,
    renderQuality,
    textLayerEnabled,
    renderedKey
  ]);

  useEffect(() => {
    if (!inView || !textLayerEnabled) return;
    applyTextLayerHighlights(textLayerRef.current, searchQuery, activeMatchInPage);
  }, [inView, textLayerEnabled, searchQuery, activeMatchInPage, textLayerSeq]);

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
    readerFullscreen,
    readerPageTone,
    readerDefaultLayout,
    readerDrawerWidth,
    readerDefaultFit,
    readerRenderQuality,
    readerTextLayerEnabled,
    settingsModalOpen,
    infoModalOpen,
    shellModalOpen,
    setTheme,
    setReaderFocus,
    setReaderFullscreen,
    setReaderPageTone,
    setReaderDrawerWidth,
    setPillar,
    setPagesSub,
    openFlipbook,
    setInfoModalOpen,
    setSettingsModalOpen,
    setRightStatus,
    pushToast
  } = useUiStore();
  const { pages, sourceDocs, docOrder, activeSlotIdx, setActiveSlotIdx, setPreviewSlotIdx, rotateSlot, loadPdfFiles } =
    useWorkspaceStore();

  const [layout, setLayout] = useState<ReaderLayout>(() => readerDefaultLayout);
  const [fitMode, setFitMode] = useState<ReaderFitMode>(() => readerDefaultFit);
  const [customZoom, setCustomZoom] = useState<number>(1.0);

  useEffect(() => {
    setLayout(readerDefaultLayout);
  }, [readerDefaultLayout]);

  useEffect(() => {
    setFitMode(readerDefaultFit);
    if (readerDefaultFit === "custom") {
      setCustomZoom(1.0);
    }
  }, [readerDefaultFit]);

  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>("thumbs");
  const [outlineItems, setOutlineItems] = useState<OutlineItem[]>([]);
  const [pageInput, setPageInput] = useState<string>(String(activeSlotIdx + 1));
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({ w: 960, h: 720 });
  const [viewportEl, setViewportEl] = useState<HTMLDivElement | null>(null);
  const [handTool, setHandTool] = useState<boolean>(false);
  const [isGrabbing, setIsGrabbing] = useState<boolean>(false);
  const [hudText, setHudText] = useState<string>("");
  const [fsToolbarVisible, setFsToolbarVisible] = useState<boolean>(true);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [searchMatches, setSearchMatches] = useState<ReaderSearchMatch[]>([]);
  const [activeMatchIdx, setActiveMatchIdx] = useState<number>(0);

  const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const drawerRef = useRef<HTMLElement | null>(null);
  const pageInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const jumpingRef = useRef(false);
  const jumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastJumpAtRef = useRef<number>(0);
  const wheelTurnAtRef = useRef<number>(0);
  const hudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fsHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fsHoverToolbarRef = useRef<boolean>(false);
  const prevFocusBeforeFsRef = useRef<boolean>(false);
  const restoredDocSigRef = useRef<string>("");
  const pageTextCacheRef = useRef<Map<string, string>>(new Map());
  const panStateRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  }>({ active: false, startX: 0, startY: 0, scrollLeft: 0, scrollTop: 0 });
  const prevDocKeyRef = useRef<string>(docOrder.join("|"));

  const safeActiveIdx = Math.min(Math.max(0, activeSlotIdx), Math.max(0, pages.length - 1));
  const progressPct = computeReaderProgressPercent(safeActiveIdx, pages.length);

  const firstDoc = docOrder.length ? sourceDocs.get(docOrder[0]) : undefined;
  const docStorageKey = firstDoc ? `${firstDoc.name}_${firstDoc.size}_${firstDoc.origPages.length}` : "";
  const docSessionSig = `${docOrder.join("|")}_${pages.length}`;

  const showHud = useCallback((text: string) => {
    setHudText(text);
    if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
    hudTimerRef.current = setTimeout(() => {
      setHudText("");
    }, 950);
  }, []);

  useEffect(() => {
    return () => {
      if (jumpTimerRef.current) clearTimeout(jumpTimerRef.current);
      if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
      if (fsHideTimerRef.current) clearTimeout(fsHideTimerRef.current);
    };
  }, []);

  // Sync OS / Browser fullscreen events and clean up when leaving ReaderView
  useEffect(() => {
    const unlisten = onAppFullscreenChange((full) => {
      setReaderFullscreen(full);
      if (!full) {
        setFsToolbarVisible(true);
      }
    });
    return () => {
      unlisten();
      if (useUiStore.getState().readerFullscreen) {
        useUiStore.getState().setReaderFullscreen(false);
        void setAppFullscreen(false);
      }
    };
  }, [setReaderFullscreen]);

  const toggleFullscreen = useCallback(async () => {
    const cur = useUiStore.getState().readerFullscreen;
    if (!cur) {
      prevFocusBeforeFsRef.current = useUiStore.getState().readerFocus;
      setReaderFocus(true);
    }
    const actual = await setAppFullscreen(!cur);
    setReaderFullscreen(actual);
    if (actual) {
      setFsToolbarVisible(true);
    } else {
      setReaderFocus(prevFocusBeforeFsRef.current);
      setFsToolbarVisible(true);
    }
  }, [setReaderFocus, setReaderFullscreen]);

  // Auto-hide fullscreen toolbar after mouse idles below top edge
  useEffect(() => {
    if (!readerFullscreen) {
      setFsToolbarVisible(true);
      if (fsHideTimerRef.current) clearTimeout(fsHideTimerRef.current);
      return;
    }

    const scheduleHide = () => {
      if (fsHideTimerRef.current) clearTimeout(fsHideTimerRef.current);
      fsHideTimerRef.current = setTimeout(() => {
        if (!fsHoverToolbarRef.current && !searchOpen) {
          setFsToolbarVisible(false);
        }
      }, 2200);
    };

    scheduleHide();

    const onMouseMove = (ev: MouseEvent) => {
      if (ev.clientY <= 72 || fsHoverToolbarRef.current || searchOpen) {
        setFsToolbarVisible(true);
        scheduleHide();
      }
    };

    window.addEventListener("mousemove", onMouseMove, { passive: true });
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      if (fsHideTimerRef.current) clearTimeout(fsHideTimerRef.current);
    };
  }, [readerFullscreen, searchOpen]);

  // Restore last read page for document once per document session
  useEffect(() => {
    if (!docStorageKey || !pages.length || !viewportEl) return;
    if (restoredDocSigRef.current === docSessionSig) return;
    restoredDocSigRef.current = docSessionSig;

    if (safeActiveIdx > 0) return;
    const savedMap = readSavedDocPositions();
    const savedIdx = savedMap[docStorageKey];
    if (typeof savedIdx === "number" && savedIdx > 0 && savedIdx < pages.length) {
      setActiveSlotIdx(savedIdx);
      setPreviewSlotIdx(savedIdx);
      requestAnimationFrame(() => {
        const el = pageElsRef.current.get(savedIdx);
        if (el) {
          jumpingRef.current = true;
          el.scrollIntoView({ behavior: "auto", block: "start" });
          setTimeout(() => {
            jumpingRef.current = false;
          }, 220);
        }
      });
      pushToast(t("readRestoredPageToast", { p: savedIdx + 1 }), "info", 2200);
    }
  }, [docStorageKey, docSessionSig, pages.length, viewportEl, safeActiveIdx, setActiveSlotIdx, setPreviewSlotIdx, pushToast, t]);

  // Persist reading position per document
  useEffect(() => {
    if (!docStorageKey || !pages.length) return;
    saveDocPosition(docStorageKey, safeActiveIdx);
  }, [docStorageKey, pages.length, safeActiveIdx]);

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
    (targetIdx: number, behaviorOverride?: ScrollBehavior) => {
      if (!pages.length) return;
      const clamped = Math.max(0, Math.min(pages.length - 1, targetIdx));
      setActiveSlotIdx(clamped);
      setPreviewSlotIdx(clamped);
      if (layout === "single") {
        if (viewportEl) viewportEl.scrollTop = 0;
        return;
      }
      const el = pageElsRef.current.get(clamped);
      if (el && viewportEl) {
        const now = Date.now();
        const isRapid = now - lastJumpAtRef.current < 340;
        lastJumpAtRef.current = now;
        const behavior: ScrollBehavior = behaviorOverride ?? (isRapid ? "auto" : "smooth");
        jumpingRef.current = true;
        if (jumpTimerRef.current) clearTimeout(jumpTimerRef.current);
        el.scrollIntoView({ behavior, block: "start" });
        jumpTimerRef.current = setTimeout(
          () => {
            jumpingRef.current = false;
          },
          behavior === "auto" ? 120 : 380
        );
      }
    },
    [pages.length, layout, setActiveSlotIdx, setPreviewSlotIdx, viewportEl]
  );

  const turnPage = useCallback(
    (direction: -1 | 1) => {
      if (!pages.length) return;
      const next = getAdjacentReaderSlot(safeActiveIdx, direction, pages.length, layout);
      if (next === safeActiveIdx) return;
      jumpToPage(next);
      showHud(`${next + 1} / ${pages.length}`);
    },
    [pages.length, safeActiveIdx, layout, jumpToPage, showHud]
  );

  // Sync active page indicator while user scrolls continuously
  const handleViewportScroll = useCallback(() => {
    if (layout === "single" || jumpingRef.current || !viewportEl) return;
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
      showHud(`${Math.round(next * 100)}%`);
    },
    [fitMode, customZoom, activeMetric?.cssScale, showHud]
  );

  const handleWheel = (ev: React.WheelEvent<HTMLDivElement>) => {
    if (ev.ctrlKey || ev.metaKey) {
      ev.preventDefault();
      stepZoom(ev.deltaY < 0 ? 0.1 : -0.1);
      return;
    }
    if (layout !== "single" || !viewportEl) return;
    const canScrollY = viewportEl.scrollHeight > viewportEl.clientHeight + 4;
    const now = Date.now();
    if (!canScrollY) {
      ev.preventDefault();
      if (now - wheelTurnAtRef.current < 240) return;
      if (ev.deltaY > 12) {
        wheelTurnAtRef.current = now;
        turnPage(1);
      } else if (ev.deltaY < -12) {
        wheelTurnAtRef.current = now;
        turnPage(-1);
      }
      return;
    }
    const atBottom = viewportEl.scrollTop + viewportEl.clientHeight >= viewportEl.scrollHeight - 2;
    const atTop = viewportEl.scrollTop <= 2;
    if (now - wheelTurnAtRef.current < 320) return;
    if (atBottom && ev.deltaY > 18) {
      ev.preventDefault();
      wheelTurnAtRef.current = now;
      turnPage(1);
    } else if (atTop && ev.deltaY < -18) {
      ev.preventDefault();
      wheelTurnAtRef.current = now;
      turnPage(-1);
    }
  };

  const handleDrawerSplitterDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    ev.preventDefault();
    const target = ev.currentTarget;
    const drawerLeft = drawerRef.current?.getBoundingClientRect().left ?? 0;
    target.classList.add("dragging");
    document.body.classList.add("is-resizing-col");

    const onMove = (mv: PointerEvent) => {
      setReaderDrawerWidth(mv.clientX - drawerLeft);
    };
    const onEnd = (up: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      target.classList.remove("dragging");
      document.body.classList.remove("is-resizing-col");
      if (up.type === "pointerup") setReaderDrawerWidth(up.clientX - drawerLeft);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  };

  // Drag-to-pan (Hand tool or middle mouse button)
  const handleViewportMouseDown = (ev: React.MouseEvent<HTMLDivElement>) => {
    if (!viewportEl) return;
    const isMiddle = ev.button === 1;
    const isLeftHand = ev.button === 0 && handTool;
    if (!isMiddle && !isLeftHand) return;
    ev.preventDefault();
    panStateRef.current = {
      active: true,
      startX: ev.clientX,
      startY: ev.clientY,
      scrollLeft: viewportEl.scrollLeft,
      scrollTop: viewportEl.scrollTop
    };
    setIsGrabbing(true);

    const onMove = (mv: MouseEvent) => {
      if (!panStateRef.current.active || !viewportEl) return;
      const dx = mv.clientX - panStateRef.current.startX;
      const dy = mv.clientY - panStateRef.current.startY;
      viewportEl.scrollLeft = panStateRef.current.scrollLeft - dx;
      viewportEl.scrollTop = panStateRef.current.scrollTop - dy;
    };
    const onUp = () => {
      panStateRef.current.active = false;
      setIsGrabbing(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // In-document search extraction
  useEffect(() => {
    const q = searchQuery.trim();
    if (!searchOpen || !q || !pages.length) {
      setSearchMatches([]);
      setActiveMatchIdx(0);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        const texts: string[] = new Array(pages.length).fill("");
        for (let i = 0; i < pages.length; i++) {
          if (cancelled) return;
          const slot = pages[i];
          const cacheKey = `${slot.docId}_${slot.origIdx}`;
          let cached = pageTextCacheRef.current.get(cacheKey);
          if (cached === undefined) {
            let extracted = "";
            const doc = sourceDocs.get(slot.docId);
            if (doc?.pdfJsDoc) {
              try {
                const pg = await doc.pdfJsDoc.getPage(slot.origIdx + 1);
                const tc = await pg.getTextContent();
                extracted = Array.isArray(tc?.items)
                  ? tc.items.map((it: any) => String(it?.str || "")).join("")
                  : "";
              } catch {
                extracted = "";
              }
            }
            cached = extracted;
            pageTextCacheRef.current.set(cacheKey, extracted);
          }
          texts[i] = cached;
        }
        if (cancelled) return;
        const matches = findTextMatchesInPages(texts, q);
        setSearchMatches(matches);
        setActiveMatchIdx(0);
        if (matches.length > 0) {
          jumpToPage(matches[0].slotIdx);
        }
      })();
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchOpen, searchQuery, pages, sourceDocs, jumpToPage]);

  const stepSearchMatch = useCallback(
    (delta: -1 | 1) => {
      if (!searchMatches.length) return;
      const next = (activeMatchIdx + delta + searchMatches.length) % searchMatches.length;
      setActiveMatchIdx(next);
      jumpToPage(searchMatches[next].slotIdx);
    },
    [searchMatches, activeMatchIdx, jumpToPage]
  );

  const cyclePageTone = useCallback(() => {
    const order: ReaderPageTone[] = ["original", "warm", "night"];
    const idx = order.indexOf(readerPageTone);
    const next = order[(idx + 1) % order.length];
    setReaderPageTone(next);
    const label =
      next === "original" ? t("readToneOriginal") : next === "warm" ? t("readToneWarm") : t("readToneNight");
    showHud(`${t("readToneLabel")}: ${label}`);
  }, [readerPageTone, setReaderPageTone, t, showHud]);

  // Keyboard shortcuts for Reading Mode
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (settingsModalOpen || infoModalOpen || shellModalOpen) return;

      const target = ev.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      const mod = ev.ctrlKey || ev.metaKey;
      if (mod && ev.key.toLowerCase() === "f") {
        ev.preventDefault();
        setSearchOpen(true);
        setFsToolbarVisible(true);
        requestAnimationFrame(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        });
        return;
      }

      if (ev.key === "F11") {
        ev.preventDefault();
        void toggleFullscreen();
        return;
      }

      if (isEditable) {
        if (ev.key === "Escape") {
          (target as HTMLElement).blur();
          if (searchOpen) setSearchOpen(false);
        }
        return;
      }

      if (mod && (ev.key === "=" || ev.key === "+")) {
        ev.preventDefault();
        stepZoom(0.12);
      } else if (mod && ev.key === "-") {
        ev.preventDefault();
        stepZoom(-0.12);
      } else if (mod && ev.key === "0") {
        ev.preventDefault();
        setFitMode("fit-width");
        showHud(t("readFitWidth"));
      } else if (mod && ev.key === "1") {
        ev.preventDefault();
        setFitMode("custom");
        setCustomZoom(1.0);
        showHud("100%");
      } else if (mod && ev.key === "2") {
        ev.preventDefault();
        setFitMode("fit-page");
        showHud(t("readFitPage"));
      } else if (ev.key === "ArrowLeft" || ev.key === "PageUp") {
        ev.preventDefault();
        turnPage(-1);
      } else if (ev.key === "ArrowRight" || ev.key === "PageDown") {
        ev.preventDefault();
        turnPage(1);
      } else if (ev.key === "Home") {
        ev.preventDefault();
        jumpToPage(0);
      } else if (ev.key === "End") {
        ev.preventDefault();
        jumpToPage(pages.length - 1);
      } else if (ev.key === " ") {
        ev.preventDefault();
        const fitsVertically =
          !viewportEl || viewportEl.scrollHeight <= viewportEl.clientHeight + 4;
        if (fitMode === "fit-page" || (layout === "single" && fitsVertically) || !viewportEl) {
          turnPage(ev.shiftKey ? -1 : 1);
        } else {
          const stepY = Math.max(160, Math.round(viewportEl.clientHeight * 0.85));
          if (ev.shiftKey) {
            if (viewportEl.scrollTop <= 8) {
              turnPage(-1);
            } else {
              viewportEl.scrollBy({ top: -stepY, behavior: "smooth" });
            }
          } else {
            const atBottom =
              viewportEl.scrollTop + viewportEl.clientHeight >= viewportEl.scrollHeight - 8;
            if (atBottom) {
              turnPage(1);
            } else {
              viewportEl.scrollBy({ top: stepY, behavior: "smooth" });
            }
          }
        }
      } else if (!mod && !ev.altKey) {
        const lower = ev.key.toLowerCase();
        if (lower === "f") {
          ev.preventDefault();
          void toggleFullscreen();
        } else if (lower === "h") {
          ev.preventDefault();
          setHandTool((v) => {
            const next = !v;
            showHud(next ? t("readHandTool") : t("readSelectTool"));
            return next;
          });
        } else if (lower === "w") {
          ev.preventDefault();
          setFitMode("fit-width");
          showHud(t("readFitWidth"));
        } else if (lower === "p") {
          ev.preventDefault();
          setFitMode("fit-page");
          showHud(t("readFitPage"));
        } else if (lower === "1") {
          ev.preventDefault();
          setLayout("single");
          showHud(t("readSinglePage"));
        } else if (lower === "2") {
          ev.preventDefault();
          setLayout("dual");
          showHud(t("readDualPage"));
        } else if (lower === "3") {
          ev.preventDefault();
          setLayout("scroll");
          showHud(t("readScrollPage"));
        } else if (lower === "t") {
          ev.preventDefault();
          setDrawerOpen((v) => !v);
        } else if (lower === "r") {
          ev.preventDefault();
          rotateSlot(safeActiveIdx);
        } else if (lower === "g") {
          ev.preventDefault();
          setFsToolbarVisible(true);
          requestAnimationFrame(() => {
            pageInputRef.current?.focus();
            pageInputRef.current?.select();
          });
        } else if (ev.key === "Escape") {
          if (searchOpen) {
            setSearchOpen(false);
          } else if (readerFullscreen) {
            void toggleFullscreen();
          } else if (readerFocus) {
            setReaderFocus(false);
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    settingsModalOpen,
    infoModalOpen,
    shellModalOpen,
    searchOpen,
    readerFullscreen,
    readerFocus,
    fitMode,
    layout,
    viewportEl,
    pages.length,
    safeActiveIdx,
    stepZoom,
    turnPage,
    jumpToPage,
    toggleFullscreen,
    rotateSlot,
    setReaderFocus,
    showHud,
    t
  ]);

  useEffect(() => {
    const docName = activeMetric?.doc?.name || "";
    setRightStatus({
      badge: t("pillarRead"),
      badgeKind: "default",
      main: `${docName ? `${docName} · ` : ""}${safeActiveIdx + 1} / ${pages.length} · ${progressPct}% · ${t("readShortcutsHint")}`,
      meta: `${activeMetric?.wMm || 210}×${activeMetric?.hMm || 297}mm · ${displayZoomPct}%`
    });
  }, [activeMetric, safeActiveIdx, pages.length, progressPct, displayZoomPct, t, setRightStatus]);

  // Group pages into visible rows (single page vs continuous scroll vs two-page spread)
  const spreadRows = useMemo(() => {
    const indexRows = getVisibleReaderRows(pageMetrics.length, safeActiveIdx, layout);
    return indexRows.map((row) => row.map((idx) => ({ ...pageMetrics[idx], slotIdx: idx })));
  }, [layout, pageMetrics, safeActiveIdx]);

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

  const activeMatch = searchMatches[activeMatchIdx] || null;
  const activeToneLabel =
    readerPageTone === "original"
      ? t("readToneOriginal")
      : readerPageTone === "warm"
        ? t("readToneWarm")
        : t("readToneNight");

  const canPrev = safeActiveIdx > 0;
  const canNext = safeActiveIdx < pages.length - 1;

  return (
    <div className="reader-shell">
      <header
        className={`top-action-strip reader-toolbar${readerFullscreen ? " fs-floating" : ""}${
          readerFullscreen && !fsToolbarVisible ? " fs-hidden" : ""
        }`}
        onMouseEnter={() => {
          fsHoverToolbarRef.current = true;
          if (readerFullscreen) setFsToolbarVisible(true);
        }}
        onMouseLeave={() => {
          fsHoverToolbarRef.current = false;
        }}
      >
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
            className={`ghost-btn${readerFullscreen ? " active" : ""}`}
            title={`${readerFullscreen ? t("readExitFullscreen") : t("readFullscreen")} (F11 / F)`}
            onClick={() => void toggleFullscreen()}
          >
            {readerFullscreen ? <Minimize size={14} /> : <Maximize size={14} />}
            <span>{readerFullscreen ? t("readExitFullscreen") : t("readFullscreen")}</span>
          </button>

          <button
            type="button"
            className={`ghost-btn${drawerOpen ? " active" : ""}`}
            title={`${t("readThumbnails")} (T)`}
            onClick={() => setDrawerOpen(!drawerOpen)}
          >
            <ListTree size={14} />
            <span>{t("readThumbnails")}</span>
          </button>

          <div className="reader-pager-pill">
            <button
              type="button"
              className="pager-btn"
              disabled={!canPrev}
              onClick={() => turnPage(-1)}
              title={t("readPrevPage")}
            >
              <ChevronLeft size={14} />
            </button>
            <input
              ref={pageInputRef}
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
              disabled={!canNext}
              onClick={() => turnPage(1)}
              title={t("readNextPage")}
            >
              <ChevronRight size={14} />
            </button>
          </div>

          <div className="reader-seg-group" role="group" aria-label="Reading layout">
            <button
              type="button"
              className={`ghost-btn${layout === "single" ? " active" : ""}`}
              title={`${t("readSinglePage")} (1)`}
              onClick={() => setLayout("single")}
            >
              <FileText size={13} />
              <span>{t("readSinglePage")}</span>
            </button>
            <button
              type="button"
              className={`ghost-btn${layout === "scroll" ? " active" : ""}`}
              title={`${t("readScrollPage")} (3)`}
              onClick={() => setLayout("scroll")}
            >
              <List size={13} />
              <span>{t("readScrollPage")}</span>
            </button>
            <button
              type="button"
              className={`ghost-btn${layout === "dual" ? " active" : ""}`}
              title={`${t("readDualPage")} (2)`}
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
              title={`${t("readFitWidth")} (W)`}
              onClick={() => setFitMode("fit-width")}
            >
              <Scan size={13} />
              <span>{t("readFitWidth")}</span>
            </button>
            <button
              type="button"
              className={`ghost-btn${fitMode === "fit-page" ? " active" : ""}`}
              title={`${t("readFitPage")} (P)`}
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
            className={`ghost-btn icon-only-btn${handTool ? " active" : ""}`}
            title={handTool ? t("readSelectTool") : t("readHandTool")}
            onClick={() => setHandTool((v) => !v)}
          >
            {handTool ? <Hand size={14} /> : <MousePointer2 size={14} />}
          </button>

          <button
            type="button"
            className={`ghost-btn${readerPageTone !== "original" ? " active" : ""}`}
            title={`${t("readToneLabel")}: ${activeToneLabel}`}
            onClick={cyclePageTone}
          >
            <Eye size={14} />
            <span>{activeToneLabel}</span>
          </button>

          <button
            type="button"
            className={`ghost-btn icon-only-btn${searchOpen ? " active" : ""}`}
            title={t("readSearchToggle")}
            onClick={() => {
              const next = !searchOpen;
              setSearchOpen(next);
              if (next) {
                requestAnimationFrame(() => {
                  searchInputRef.current?.focus();
                  searchInputRef.current?.select();
                });
              }
            }}
          >
            <Search size={14} />
          </button>

          <button
            type="button"
            className="ghost-btn icon-only-btn"
            title={`${t("rotatePageBtn")} (R)`}
            onClick={() => rotateSlot(safeActiveIdx)}
          >
            <RotateCw size={14} />
          </button>
        </div>

        <div className="strip-right" style={{ gap: 6 }}>
          {(readerFocus || readerFullscreen) && (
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
              <button
                type="button"
                className="ghost-btn icon-only-btn"
                title={t("settingsBtn")}
                onClick={() => setSettingsModalOpen(true)}
              >
                <Settings size={14} />
              </button>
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
              if (readerFullscreen) {
                setReaderFullscreen(false);
                void setAppFullscreen(false);
              }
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
              if (readerFullscreen) {
                setReaderFullscreen(false);
                void setAppFullscreen(false);
              }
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
          <>
            <aside
              ref={drawerRef}
              className="reader-drawer"
              style={{ width: readerDrawerWidth, flex: `0 0 ${readerDrawerWidth}px` }}
            >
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
            <div
              id="readerDrawerSplitter"
              className="col-splitter"
              title={t("readDrawerResizeTip")}
              onDoubleClick={() => setReaderDrawerWidth(212)}
              onPointerDown={handleDrawerSplitterDown}
            />
          </>
        )}

        <div className="reader-stage-wrap">
          <div className="reader-progress-track" aria-hidden="true">
            <div className="reader-progress-fill" style={{ width: `${progressPct}%` }} />
          </div>

          {searchOpen && (
            <div className="reader-search-bar" role="search">
              <Search size={14} style={{ opacity: 0.65, flexShrink: 0 }} />
              <input
                ref={searchInputRef}
                type="text"
                className="reader-search-input"
                value={searchQuery}
                placeholder={t("readSearchPlaceholder")}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    stepSearchMatch(e.shiftKey ? -1 : 1);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setSearchOpen(false);
                  }
                }}
              />
              <span className="reader-search-count">
                {searchQuery.trim()
                  ? searchMatches.length
                    ? `${activeMatchIdx + 1} / ${searchMatches.length}`
                    : t("readSearchNoResults")
                  : ""}
              </span>
              <button
                type="button"
                className="ghost-btn icon-only-btn"
                disabled={!searchMatches.length}
                title={t("readSearchPrev")}
                onClick={() => stepSearchMatch(-1)}
              >
                <ChevronUp size={14} />
              </button>
              <button
                type="button"
                className="ghost-btn icon-only-btn"
                disabled={!searchMatches.length}
                title={t("readSearchNext")}
                onClick={() => stepSearchMatch(1)}
              >
                <ChevronDown size={14} />
              </button>
              <button
                type="button"
                className="ghost-btn icon-only-btn"
                aria-label={t("infoCloseBtn")}
                onClick={() => setSearchOpen(false)}
              >
                <X size={14} />
              </button>
            </div>
          )}

          {canPrev && (
            <button
              type="button"
              className="reader-edge-nav prev"
              title={t("readPrevPage")}
              aria-label={t("readPrevPage")}
              onClick={() => turnPage(-1)}
            >
              <ChevronLeft size={20} />
            </button>
          )}

          {canNext && (
            <button
              type="button"
              className="reader-edge-nav next"
              title={t("readNextPage")}
              aria-label={t("readNextPage")}
              onClick={() => turnPage(1)}
            >
              <ChevronRight size={20} />
            </button>
          )}

          {hudText && (
            <div className="reader-hud-pill" role="status" aria-live="polite">
              {hudText}
            </div>
          )}

          {readerFullscreen && !fsToolbarVisible && (
            <div className="reader-fs-page-pill">
              <span>
                {safeActiveIdx + 1} / {pages.length} · {progressPct}%
              </span>
              <button
                type="button"
                className="ghost-btn icon-only-btn"
                title={t("readExitFullscreen")}
                onClick={() => void toggleFullscreen()}
              >
                <Minimize size={13} />
              </button>
            </div>
          )}

          <div
            ref={setViewportEl}
            className={`reader-viewport${handTool ? " hand-mode" : ""}${isGrabbing ? " hand-grabbing" : ""}${
              readerPageTone === "warm" ? " tone-warm" : readerPageTone === "night" ? " tone-night" : ""
            }`}
            onScroll={handleViewportScroll}
            onWheel={handleWheel}
            onMouseDown={handleViewportMouseDown}
          >
            <div className={`reader-pages-stack${layout === "single" ? " single-paged" : ""}`}>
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
                        renderQuality={readerRenderQuality}
                        textLayerEnabled={readerTextLayerEnabled}
                        forceInView={layout === "single"}
                        searchQuery={searchOpen ? searchQuery : ""}
                        activeMatchInPage={
                          searchOpen && activeMatch && activeMatch.slotIdx === m.slotIdx
                            ? activeMatch.matchIndexInPage
                            : null
                        }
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
    </div>
  );
}
