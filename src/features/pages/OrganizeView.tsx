import React, { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  Download,
  Image as ImageIcon,
  Info,
  Minus,
  PanelRightClose,
  PanelRightOpen,
  PenLine,
  Plus,
  Redo2,
  RotateCw,
  SquarePen,
  Trash2,
  Undo2
} from "lucide-react";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore, type PageSlot } from "@/store/useWorkspaceStore";

function LazyThumbCanvas({ slotIdx, slot }: { slotIdx: number; slot: PageSlot }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [visible, setVisible] = useState(false);
  const getSlotPreviewCanvas = useWorkspaceStore((s) => s.getSlotPreviewCanvas);

  useEffect(() => {
    const el = canvasRef.current;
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
      { rootMargin: "220px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    void (async () => {
      const srcCv = await getSlotPreviewCanvas(slotIdx);
      if (cancelled || !srcCv || !canvasRef.current) return;
      const dst = canvasRef.current;
      const maxW = 360;
      const sc = Math.min(1, maxW / Math.max(1, srcCv.width));
      dst.width = Math.max(1, Math.round(srcCv.width * sc));
      dst.height = Math.max(1, Math.round(srcCv.height * sc));
      const ctx = dst.getContext("2d");
      if (ctx) ctx.drawImage(srcCv, 0, 0, dst.width, dst.height);
    })();
    return () => {
      cancelled = true;
    };
  }, [visible, slotIdx, slot.docId, slot.origIdx, slot.extraRot, getSlotPreviewCanvas]);

  return <canvas ref={canvasRef} width={180} height={240} />;
}

function RightPreviewPane({ displayIdx }: { displayIdx: number }) {
  const { rightWidth, setRightWidth, setOrgPreviewOpen, setPagesSub, lang, t } = useUiStore();
  const { pages, sourceDocs, setActiveSlotIdx, getSlotPreviewCanvas } = useWorkspaceStore();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const safeIdx = Math.min(Math.max(0, displayIdx), Math.max(0, pages.length - 1));
  const slot = pages[safeIdx];
  const doc = slot ? sourceDocs.get(slot.docId) : null;
  const orig = slot && doc ? doc.origPages[slot.origIdx] : null;

  useEffect(() => {
    if (!slot) return;
    let cancelled = false;
    void (async () => {
      const srcCv = await getSlotPreviewCanvas(safeIdx);
      if (cancelled || !srcCv || !canvasRef.current) return;
      const dst = canvasRef.current;
      dst.width = srcCv.width;
      dst.height = srcCv.height;
      const ctx = dst.getContext("2d");
      if (ctx) ctx.drawImage(srcCv, 0, 0);
    })();
    return () => {
      cancelled = true;
    };
  }, [safeIdx, slot?.docId, slot?.origIdx, slot?.extraRot, getSlotPreviewCanvas]);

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

  if (!slot || !doc || !orig) return null;

  const isRot90 = ((orig.rot + slot.extraRot) % 180) !== 0;
  const wMm = (isRot90 ? orig.hMm : orig.wMm).toFixed(1);
  const hMm = (isRot90 ? orig.wMm : orig.hMm).toFixed(1);

  return (
    <>
      <div
        id="rightSplitter"
        className="col-splitter"
        title="Drag to resize · Double-click to reset"
        onDoubleClick={() => setRightWidth(340)}
        onPointerDown={handleRightSplitterDown}
      />
      <aside
        id="orgPreviewDrawer"
        className="org-preview-drawer"
        style={{ width: rightWidth, flex: `0 0 ${rightWidth}px` }}
      >
        <div className="org-preview-head">
          <span id="orgPreviewTitle" className="org-preview-title">
            P{safeIdx + 1} · {wMm}×{hMm}mm
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <button
              id="orgPrevEditPageBtn"
              className="ghost-btn"
              style={{ height: 26, padding: "0 8px", fontSize: 12 }}
              type="button"
              onClick={() => {
                setActiveSlotIdx(safeIdx);
                setPagesSub("text");
              }}
            >
              <PenLine size={12} />
              <span>{t("navSubEdit")}</span>
            </button>
            <button
              id="closeOrgPreviewBtn"
              className="ghost-btn icon-only-btn"
              type="button"
              title="Collapse Preview"
              onClick={() => setOrgPreviewOpen(false)}
            >
              <PanelRightClose size={14} />
            </button>
          </div>
        </div>
        <div className="org-preview-body">
          <canvas ref={canvasRef} />
        </div>
        <div id="orgPreviewMeta" className="org-preview-meta">
          {doc.name} · {lang === "zh" ? `原第 ${slot.origIdx + 1} 页` : `Source P${slot.origIdx + 1}`}
          {slot.extraRot ? ` · +${slot.extraRot}°` : ""}
        </div>
      </aside>
    </>
  );
}

export function OrganizeTopStrip() {
  const {
    t,
    lang,
    orgPreviewOpen,
    orgGridScale,
    setOrgPreviewOpen,
    setOrgGridScale,
    openFlipbook,
    setInfoModalOpen
  } = useUiStore();
  const {
    pages,
    sourceDocs,
    previewSlotIdx,
    undoStack,
    redoStack,
    selectAll,
    clearSelection,
    rotateSelected,
    deleteSelected,
    undo,
    redo,
    extractSelectedPdf,
    exportAllMergedPdf,
    exportSelectedImages
  } = useWorkspaceStore();

  const selectedCount = pages.filter((p) => p.selected).length;
  const curSlot = pages[Math.min(previewSlotIdx, Math.max(0, pages.length - 1))];
  const curOrig = curSlot ? sourceDocs.get(curSlot.docId)?.origPages[curSlot.origIdx] : null;
  const curRot = curSlot && curOrig ? ((curOrig.rot + curSlot.extraRot) % 180) !== 0 : false;
  const wMm = curOrig ? Math.round(curRot ? curOrig.hMm : curOrig.wMm) : 210;
  const hMm = curOrig ? Math.round(curRot ? curOrig.wMm : curOrig.hMm) : 297;

  return (
    <header id="topStrip" className="top-action-strip">
      <div className="strip-left" style={{ flexWrap: "wrap", gap: 6 }}>
        {selectedCount < pages.length ? (
          <button className="ghost-btn" type="button" onClick={selectAll}>
            {t("selAll")}
          </button>
        ) : (
          <button className="ghost-btn" type="button" onClick={clearSelection}>
            {t("selNone")}
          </button>
        )}

        {selectedCount > 0 && selectedCount < pages.length && (
          <button className="ghost-btn" type="button" onClick={clearSelection}>
            {t("selNone")} ({selectedCount})
          </button>
        )}

        <button
          className={`ghost-btn${orgPreviewOpen ? " active" : ""}`}
          type="button"
          onClick={() => setOrgPreviewOpen(!orgPreviewOpen)}
        >
          <PanelRightOpen size={14} />
          <span>{t("orgPreviewBtn")}</span>
        </button>

        <button
          className="ghost-btn"
          type="button"
          disabled={!undoStack.length}
          title="Ctrl+Z"
          onClick={undo}
        >
          <Undo2 size={14} />
          <span>{t("undoBtn")}</span>
        </button>

        <button
          className="ghost-btn"
          type="button"
          disabled={!redoStack.length}
          title="Ctrl+Shift+Z"
          onClick={redo}
        >
          <Redo2 size={14} />
          <span>{lang === "zh" ? "重做" : "Redo"}</span>
        </button>

        <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, opacity: 0.78, marginLeft: 4 }}>
          <span>{Math.round(orgGridScale * 100)}%</span>
          <input
            type="range"
            min={0.65}
            max={1.6}
            step={0.05}
            value={orgGridScale}
            onChange={(e) => setOrgGridScale(parseFloat(e.target.value))}
            style={{ width: 72 }}
          />
        </label>

        {selectedCount > 0 && (
          <div className="strip-left" style={{ gap: 6 }}>
            <button className="ghost-btn" type="button" onClick={rotateSelected}>
              <RotateCw size={14} />
              <span>{t("rotSelBtn")}</span>
            </button>
            <button className="ghost-btn" type="button" onClick={deleteSelected}>
              <Trash2 size={14} />
              <span>{t("delSelBtn")}</span>
            </button>
            <button className="ghost-btn" type="button" onClick={() => void exportSelectedImages("png", 300)}>
              <ImageIcon size={14} />
              <span>{t("imgSelBtn")}</span>
            </button>
            <button className="primary-btn" type="button" onClick={() => void extractSelectedPdf()}>
              <Download size={14} />
              <span>{lang === "zh" ? `导出所选 (${selectedCount}P)` : `Extract (${selectedCount}P)`}</span>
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
          {wMm}×{hMm}mm · {pages.length}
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
        <button className="primary-btn" type="button" onClick={() => void exportAllMergedPdf()}>
          <Download size={14} />
          <span>{lang === "zh" ? `导出全部 (${pages.length}P)` : `Export All (${pages.length}P)`}</span>
        </button>
      </div>
    </header>
  );
}

export function OrganizeView() {
  const { orgPreviewOpen, orgGridScale, lang, t, setPagesSub, setOrgPreviewOpen, setOrgGridScale, setRightStatus } =
    useUiStore();
  const {
    pages,
    sourceDocs,
    docOrder,
    previewSlotIdx,
    setActiveSlotIdx,
    setPreviewSlotIdx,
    toggleSelectSlot,
    rotateSlot,
    deleteSlot,
    reorderSlot
  } = useWorkspaceStore();

  useEffect(() => {
    const selCount = pages.filter((p) => p.selected).length;
    setRightStatus({
      badge: t("navSubOrg"),
      badgeKind: "default",
      main: selCount
        ? lang === "zh"
          ? `已选择 ${selCount} 页 · 可批量旋转、删除、导图片或单独导出 · 拖拽页面可调整顺序`
          : `${selCount} page(s) selected · Rotate, delete, export images or extract · Drag to reorder`
        : lang === "zh"
          ? "点选页面可勾选，双击进入原位编辑，拖拽卡片或间距调整页序"
          : "Click to select, double-click to edit in-place, drag cards to reorder",
      meta: `${docOrder.length} PDF · ${pages.length}P · ${Math.round(orgGridScale * 100)}%`
    });
  }, [pages, docOrder.length, orgGridScale, lang, t, setRightStatus]);

  const [dragIdx, setDragIdx] = useState<number>(-1);
  const [dropMarker, setDropMarker] = useState<{ targetIdx: number; pos: "before" | "after"; insertIdx: number } | null>(
    null
  );
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [loupe, setLoupe] = useState<{ idx: number; left: number; top: number; label: string } | null>(null);
  const loupeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const getSlotPreviewCanvas = useWorkspaceStore((s) => s.getSlotPreviewCanvas);

  const hideLoupe = () => {
    if (loupeTimerRef.current) clearTimeout(loupeTimerRef.current);
    loupeTimerRef.current = null;
    setLoupe(null);
  };

  const scheduleLoupe = (idx: number, rect: DOMRect, label: string) => {
    if (window.innerWidth <= 900 || dragIdx !== -1) return;
    if (loupeTimerRef.current) clearTimeout(loupeTimerRef.current);
    loupeTimerRef.current = setTimeout(() => {
      const popW = 340;
      const popH = 440;
      let left = rect.right + 14;
      if (left + popW > window.innerWidth - 16) left = Math.max(12, rect.left - popW - 14);
      const top = Math.max(14, Math.min(window.innerHeight - popH - 14, rect.top - 10));
      setLoupe({ idx, left: Math.round(left), top: Math.round(top), label });
    }, 220);
  };

  useEffect(() => {
    if (!loupe) return;
    let cancelled = false;
    void (async () => {
      const src = await getSlotPreviewCanvas(loupe.idx);
      if (cancelled || !src || !loupeCanvasRef.current) return;
      const cv = loupeCanvasRef.current;
      const sc = Math.min(320 / Math.max(1, src.width), 400 / Math.max(1, src.height), 1);
      cv.width = Math.max(1, Math.round(src.width * sc));
      cv.height = Math.max(1, Math.round(src.height * sc));
      cv.getContext("2d")?.drawImage(src, 0, 0, cv.width, cv.height);
    })();
    return () => {
      cancelled = true;
    };
  }, [loupe, getSlotPreviewCanvas]);

  const applyDropMarkerAtCard = (targetIdx: number, rect: DOMRect, clientX: number) => {
    if (dragIdx < 0) return;
    const pos: "before" | "after" = clientX < rect.left + rect.width / 2 ? "before" : "after";
    const rawInsertIdx = pos === "before" ? targetIdx : targetIdx + 1;
    if (rawInsertIdx === dragIdx || rawInsertIdx === dragIdx + 1) {
      setDropMarker(null);
      return;
    }
    setDropMarker({ targetIdx, pos, insertIdx: rawInsertIdx });
  };

  const commitOrgDrop = () => {
    const fromIdx = dragIdx;
    const insertIdx = dropMarker ? dropMarker.insertIdx : -1;
    setDragIdx(-1);
    setDropMarker(null);
    document.body.classList.remove("is-sorting-pages");
    if (fromIdx < 0 || insertIdx < 0) return;
    let targetIdx = insertIdx;
    if (fromIdx < targetIdx) targetIdx -= 1;
    targetIdx = Math.max(0, Math.min(pages.length - 1, targetIdx));
    if (targetIdx === fromIdx) return;
    reorderSlot(fromIdx, targetIdx);
    setActiveSlotIdx(targetIdx);
    setPreviewSlotIdx(targetIdx);
  };

  const handleStageWheel = (ev: React.WheelEvent) => {
    hideLoupe();
    if (!ev.ctrlKey && !ev.metaKey) return;
    ev.preventDefault();
    setOrgGridScale(Number((orgGridScale + (ev.deltaY < 0 ? 0.08 : -0.08)).toFixed(2)));
  };

  const minCardW = Math.round(172 * orgGridScale);

  return (
    <div style={{ flex: 1, display: "flex", minHeight: 0, overflow: "hidden", position: "relative" }}>
      <div
        style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0, position: "relative" }}
      >
        <div
          className="stage-viewport align-top"
          onScroll={hideLoupe}
          onWheel={handleStageWheel}
          style={{ flex: 1, overflow: "auto" }}
        >
          <div
            ref={gridRef}
            id="sequenceGrid"
            className="clean-grid"
            style={{ "--org-min-w": `${minCardW}px` } as React.CSSProperties}
            onDragOver={(ev) => {
              if (dragIdx < 0) return;
              ev.preventDefault();
              if (ev.target === ev.currentTarget && gridRef.current) {
                const cards = Array.from(gridRef.current.querySelectorAll(".org-card"));
                let bestCard: Element | null = null;
                let bestIdx = -1;
                let bestDist = Infinity;
                cards.forEach((c, cIdx) => {
                  const r = c.getBoundingClientRect();
                  const cx = (r.left + r.right) / 2;
                  const cy = (r.top + r.bottom) / 2;
                  const dist = Math.abs(ev.clientY - cy) * 4 + Math.abs(ev.clientX - cx);
                  if (dist < bestDist) {
                    bestDist = dist;
                    bestCard = c;
                    bestIdx = cIdx;
                  }
                });
                if (bestCard) applyDropMarkerAtCard(bestIdx, (bestCard as HTMLElement).getBoundingClientRect(), ev.clientX);
              }
            }}
            onDrop={(ev) => {
              if (dragIdx < 0) return;
              ev.preventDefault();
              ev.stopPropagation();
              commitOrgDrop();
            }}
          >
            {pages.map((slot, idx) => {
              const doc = sourceDocs.get(slot.docId);
              const orig = doc?.origPages[slot.origIdx];
              const isRot90 = orig ? ((orig.rot + slot.extraRot) % 180) !== 0 : false;
              const wMm = orig ? (isRot90 ? orig.hMm : orig.wMm).toFixed(0) : "210";
              const hMm = orig ? (isRot90 ? orig.wMm : orig.hMm).toFixed(0) : "297";

              const isDragging = dragIdx === idx;
              const dropCls =
                dropMarker && dropMarker.targetIdx === idx
                  ? dropMarker.pos === "before"
                    ? " drop-before"
                    : " drop-after"
                  : "";

              return (
                <div
                  key={slot.uid}
                  draggable
                  className={`org-card${slot.selected ? " selected" : ""}${isDragging ? " dragging" : ""}${dropCls}`}
                  onPointerEnter={(ev) => {
                    if (ev.pointerType === "touch") return;
                    setHoverIdx(idx);
                    scheduleLoupe(idx, ev.currentTarget.getBoundingClientRect(), `P${idx + 1} · ${wMm}×${hMm}mm`);
                  }}
                  onPointerLeave={() => {
                    hideLoupe();
                    setHoverIdx((cur) => (cur === idx ? null : cur));
                  }}
                  onDragStart={(ev) => {
                    hideLoupe();
                    setDragIdx(idx);
                    document.body.classList.add("is-sorting-pages");
                    ev.dataTransfer.effectAllowed = "move";
                    ev.dataTransfer.setData("text/plain", String(idx));
                  }}
                  onDragOver={(ev) => {
                    if (dragIdx < 0) return;
                    ev.preventDefault();
                    ev.stopPropagation();
                    ev.dataTransfer.dropEffect = "move";
                    applyDropMarkerAtCard(idx, ev.currentTarget.getBoundingClientRect(), ev.clientX);
                  }}
                  onDrop={(ev) => {
                    if (dragIdx < 0) return;
                    ev.preventDefault();
                    ev.stopPropagation();
                    commitOrgDrop();
                  }}
                  onDragEnd={() => {
                    setDragIdx(-1);
                    setDropMarker(null);
                    document.body.classList.remove("is-sorting-pages");
                  }}
                  onClick={(ev) => {
                    setActiveSlotIdx(idx);
                    setPreviewSlotIdx(idx);
                    toggleSelectSlot(idx, ev.shiftKey);
                  }}
                  onDoubleClick={() => {
                    setActiveSlotIdx(idx);
                    setPagesSub("text");
                  }}
                >
                  <div className="org-check">{slot.selected && <Check size={13} />}</div>

                  <div className="org-quick-actions">
                    <button
                      type="button"
                      className="org-mini-btn"
                      title={t("navSubEdit")}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        setActiveSlotIdx(idx);
                        setPagesSub("text");
                      }}
                    >
                      <SquarePen size={12} />
                    </button>
                    <button
                      type="button"
                      className="org-mini-btn"
                      title={t("rotSelBtn")}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        rotateSlot(idx);
                      }}
                    >
                      <RotateCw size={12} />
                    </button>
                    {pages.length > 1 && (
                      <button
                        type="button"
                        className="org-mini-btn"
                        title={t("delSelBtn")}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          deleteSlot(idx);
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>

                  <div className="clean-thumb-wrap">
                    <LazyThumbCanvas slotIdx={idx} slot={slot} />
                  </div>

                  <div className="clean-caption">
                    <strong title={doc?.name}>
                      P{idx + 1}
                      {slot.extraRot ? ` · ${slot.extraRot}°` : ""}
                    </strong>
                    <span>
                      {wMm}×{hMm}mm
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="floating-pager" style={{ bottom: 16 }}>
          <span className="pager-text">
            {pages.length} {lang === "zh" ? "页" : "pages"}
          </span>
          <button
            type="button"
            className="pager-btn"
            onClick={() => setOrgGridScale(Math.max(0.65, Number((orgGridScale - 0.1).toFixed(2))))}
          >
            <Minus size={13} />
          </button>
          <button
            type="button"
            className="pager-btn"
            style={{ width: "auto", padding: "0 6px", fontSize: 12 }}
            onClick={() => setOrgGridScale(1.0)}
          >
            {Math.round(orgGridScale * 100)}%
          </button>
          <button
            type="button"
            className="pager-btn"
            onClick={() => setOrgGridScale(Math.min(1.6, Number((orgGridScale + 0.1).toFixed(2))))}
          >
            <Plus size={13} />
          </button>
        </div>
      </div>

      {orgPreviewOpen ? (
        <RightPreviewPane displayIdx={hoverIdx !== null ? hoverIdx : previewSlotIdx} />
      ) : (
        <button
          type="button"
          className="reopen-preview-tab"
          title={lang === "zh" ? "展开右侧预览栏" : "Expand Preview Pane"}
          onClick={() => setOrgPreviewOpen(true)}
        >
          <PanelRightOpen size={16} />
        </button>
      )}

      {loupe && (
        <div
          id="hoverLoupePopover"
          style={{
            position: "fixed",
            left: loupe.left,
            top: loupe.top,
            zIndex: 9200,
            padding: 10,
            borderRadius: 14,
            background: "var(--bg-surface)",
            border: "none",
            boxShadow: "var(--shadow-popover)",
            pointerEvents: "none",
            display: "flex",
            flexDirection: "column",
            gap: 6
          }}
        >
          <canvas ref={loupeCanvasRef} style={{ display: "block", borderRadius: 6, background: "#fff" }} />
          <div
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: "var(--text-2)",
              maxWidth: 310,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap"
            }}
          >
            {loupe.label}
          </div>
        </div>
      )}
    </div>
  );
}
