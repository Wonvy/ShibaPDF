import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  Download,
  Image as ImageIcon,
  PanelRightOpen,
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

  return (
    <canvas
      ref={canvasRef}
      width={180}
      height={240}
      style={{
        width: "100%",
        height: "auto",
        display: "block",
        borderRadius: 4,
        background: "#ffffff"
      }}
    />
  );
}

function RightPreviewPane() {
  const { rightWidth, setRightWidth, lang } = useUiStore();
  const { pages, sourceDocs, previewSlotIdx, getSlotPreviewCanvas } = useWorkspaceStore();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const slot = pages[previewSlotIdx];
  const doc = slot ? sourceDocs.get(slot.docId) : null;
  const orig = slot && doc ? doc.origPages[slot.origIdx] : null;

  useEffect(() => {
    if (!slot) return;
    let cancelled = false;
    void (async () => {
      const srcCv = await getSlotPreviewCanvas(previewSlotIdx);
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
  }, [previewSlotIdx, slot?.docId, slot?.origIdx, slot?.extraRot, getSlotPreviewCanvas]);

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
        <div className="org-preview-head" style={{ padding: "12px 14px", borderBottom: "1px solid var(--border)" }}>
          <div style={{ fontWeight: 600, fontSize: 13 }}>
            P{previewSlotIdx + 1} · {doc.name}
          </div>
          <div style={{ fontSize: 11, opacity: 0.7, marginTop: 3 }}>
            {wMm} × {hMm} mm · {lang === "zh" ? `原第 ${slot.origIdx + 1} 页` : `Source P${slot.origIdx + 1}`}
            {slot.extraRot ? ` · +${slot.extraRot}°` : ""}
          </div>
        </div>
        <div
          style={{
            flex: 1,
            overflow: "auto",
            padding: 16,
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "center"
          }}
        >
          <canvas
            ref={canvasRef}
            style={{
              maxWidth: "100%",
              height: "auto",
              borderRadius: 6,
              boxShadow: "0 6px 22px rgba(0,0,0,0.16)",
              background: "#ffffff"
            }}
          />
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
    setOrgGridScale
  } = useUiStore();
  const {
    pages,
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
              <span>
                {lang === "zh" ? `导出所选 (${selectedCount}P)` : `Extract (${selectedCount}P)`}
              </span>
            </button>
          </div>
        )}
      </div>

      <div className="strip-right">
        <button className="primary-btn" type="button" onClick={() => void exportAllMergedPdf()}>
          <Download size={14} />
          <span>{lang === "zh" ? `导出全部 (${pages.length}P)` : `Export All (${pages.length}P)`}</span>
        </button>
      </div>
    </header>
  );
}

export function OrganizeView() {
  const { orgPreviewOpen, orgGridScale, setPagesSub } = useUiStore();
  const {
    pages,
    sourceDocs,
    previewSlotIdx,
    setActiveSlotIdx,
    setPreviewSlotIdx,
    toggleSelectSlot,
    rotateSlot,
    deleteSlot,
    reorderSlot
  } = useWorkspaceStore();

  const [dragIdx, setDragIdx] = useState<number>(-1);
  const [overIdx, setOverIdx] = useState<number>(-1);
  const [loupe, setLoupe] = useState<{ idx: number; left: number; top: number; label: string } | null>(null);
  const loupeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null);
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

  const cardWidth = Math.round(168 * orgGridScale);

  return (
    <div style={{ flex: 1, display: "flex", minHeight: 0, overflow: "hidden" }}>
      <div
        className="stage-viewport align-top"
        onScroll={hideLoupe}
        onWheel={hideLoupe}
        style={{ flex: 1, overflow: "auto", padding: 20 }}
      >
        <div
          className="sequence-grid"
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(auto-fill, minmax(${cardWidth}px, 1fr))`,
            gap: 16
          }}
        >
          {pages.map((slot, idx) => {
            const doc = sourceDocs.get(slot.docId);
            const isFocused = idx === previewSlotIdx;
            const isOver = idx === overIdx && dragIdx !== -1 && dragIdx !== idx;
            return (
              <div
                key={slot.uid}
                draggable
                onMouseEnter={(ev) => scheduleLoupe(idx, ev.currentTarget.getBoundingClientRect(), `P${idx + 1} · ${doc?.name || ""}`)}
                onMouseLeave={hideLoupe}
                onDragStart={(ev) => {
                  hideLoupe();
                  setDragIdx(idx);
                  ev.dataTransfer.effectAllowed = "move";
                }}
                onDragOver={(ev) => {
                  ev.preventDefault();
                  if (overIdx !== idx) setOverIdx(idx);
                }}
                onDragLeave={() => {
                  if (overIdx === idx) setOverIdx(-1);
                }}
                onDrop={(ev) => {
                  ev.preventDefault();
                  if (dragIdx !== -1 && dragIdx !== idx) reorderSlot(dragIdx, idx);
                  setDragIdx(-1);
                  setOverIdx(-1);
                }}
                onDragEnd={() => {
                  setDragIdx(-1);
                  setOverIdx(-1);
                }}
                onClick={(ev) => {
                  setPreviewSlotIdx(idx);
                  toggleSelectSlot(idx, ev.shiftKey);
                }}
                className={`seq-card${slot.selected ? " selected" : ""}${isFocused ? " focused" : ""}`}
                style={{
                  position: "relative",
                  padding: 10,
                  borderRadius: 10,
                  border: isOver
                    ? "2px dashed var(--accent, #2563eb)"
                    : slot.selected
                      ? "2px solid var(--accent, #2563eb)"
                      : isFocused
                        ? "1px solid var(--text)"
                        : "1px solid var(--border)",
                  background: "var(--surface)",
                  cursor: "pointer",
                  userSelect: "none",
                  transition: "border-color 120ms ease, transform 120ms ease"
                }}
              >
                <div
                  style={{
                    position: "absolute",
                    top: 14,
                    left: 14,
                    width: 20,
                    height: 20,
                    borderRadius: 6,
                    background: slot.selected ? "var(--accent, #2563eb)" : "rgba(0,0,0,0.42)",
                    color: "#fff",
                    display: "grid",
                    placeItems: "center",
                    zIndex: 2
                  }}
                >
                  {slot.selected && <Check size={12} />}
                </div>

                <LazyThumbCanvas slotIdx={idx} slot={slot} />

                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    marginTop: 8,
                    fontSize: 12
                  }}
                >
                  <span
                    style={{
                      fontWeight: 600,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      maxWidth: "62%"
                    }}
                    title={doc?.name}
                  >
                    P{idx + 1}
                    {slot.extraRot ? ` · ${slot.extraRot}°` : ""}
                  </span>
                  <div style={{ display: "flex", gap: 4 }}>
                    <button
                      type="button"
                      className="ghost-btn icon-only-btn"
                      style={{ width: 24, height: 24 }}
                      title="Edit Text / Image"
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
                      className="ghost-btn icon-only-btn"
                      style={{ width: 24, height: 24 }}
                      title="Rotate 90°"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        rotateSlot(idx);
                      }}
                    >
                      <RotateCw size={12} />
                    </button>
                    <button
                      type="button"
                      className="ghost-btn icon-only-btn"
                      style={{ width: 24, height: 24 }}
                      title="Delete page"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        deleteSlot(idx);
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {orgPreviewOpen && <RightPreviewPane />}

      {loupe && (
        <div
          id="hoverLoupePopover"
          style={{
            position: "fixed",
            left: loupe.left,
            top: loupe.top,
            zIndex: 9200,
            padding: 10,
            borderRadius: 12,
            background: "var(--surface)",
            border: "1px solid var(--border)",
            boxShadow: "0 16px 42px rgba(0,0,0,0.26)",
            pointerEvents: "none",
            display: "flex",
            flexDirection: "column",
            gap: 6
          }}
        >
          <canvas ref={loupeCanvasRef} style={{ display: "block", borderRadius: 6, background: "#fff" }} />
          <div style={{ fontSize: 11, fontWeight: 600, opacity: 0.8, maxWidth: 310, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {loupe.label}
          </div>
        </div>
      )}
    </div>
  );
}
