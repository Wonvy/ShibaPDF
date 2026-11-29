import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Circle,
  Eraser,
  FileText,
  Hand,
  Image as ImageIcon,
  Info,
  MessageSquarePlus,
  Minus,
  MousePointer2,
  MoveUpRight,
  Pencil,
  Plus,
  Square,
  Trash2,
  Undo2
} from "lucide-react";
import { PDFLib } from "@/core/pdf-runtime";
import { ShibaAnnotate } from "@/core/engines";
import { saveBlobToDisk } from "@/platform/files";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore, type PageSlot } from "@/store/useWorkspaceStore";

type AnnTool = "pan" | "select" | "rect" | "ellipse" | "arrow" | "pen" | "note";

const ANN_COLOR_PRESETS = [
  { hex: "#e03e3e", label: "Red" },
  { hex: "#f59e0b", label: "Amber" },
  { hex: "#2383e2", label: "Blue" },
  { hex: "#10b981", label: "Green" }
];

function CalloutNoteCard({
  ann,
  isSelected,
  scale,
  onSelect,
  onChangeText,
  onMove,
  onDelete
}: {
  ann: any;
  isSelected: boolean;
  scale: number;
  onSelect: () => void;
  onChangeText: (text: string) => void;
  onMove: (dx: number, dy: number) => void;
  onDelete: () => void;
}) {
  const textRef = useRef<HTMLDivElement | null>(null);
  const dragCardRef = useRef<{ lastX: number; lastY: number } | null>(null);

  useEffect(() => {
    const el = textRef.current;
    if (!el) return;
    if (document.activeElement !== el && el.innerText !== (ann.text || "")) {
      el.innerText = ann.text || "";
    }
    if (ann._autoFocus) {
      delete ann._autoFocus;
      requestAnimationFrame(() => {
        el.focus();
        try {
          const range = document.createRange();
          range.selectNodeContents(el);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
        } catch {
          // ignore
        }
      });
    }
  }, [ann]);

  return (
    <div
      className={`ann-callout-card${isSelected ? " selected" : ""}`}
      style={{
        left: `${ann.x}px`,
        top: `${ann.y}px`,
        borderLeftColor: ann.color || "#e03e3e"
      }}
      onPointerDown={(ev) => {
        ev.stopPropagation();
        onSelect();
        ev.currentTarget.setPointerCapture(ev.pointerId);
        dragCardRef.current = { lastX: ev.clientX, lastY: ev.clientY };
      }}
      onPointerMove={(ev) => {
        const d = dragCardRef.current;
        if (!d) return;
        const dx = (ev.clientX - d.lastX) / Math.max(0.1, scale);
        const dy = (ev.clientY - d.lastY) / Math.max(0.1, scale);
        d.lastX = ev.clientX;
        d.lastY = ev.clientY;
        onMove(dx, dy);
      }}
      onPointerUp={() => {
        dragCardRef.current = null;
      }}
      onPointerCancel={() => {
        dragCardRef.current = null;
      }}
    >
      <div
        ref={textRef}
        className="ann-callout-text"
        contentEditable
        suppressContentEditableWarning
        spellCheck={false}
        onPointerDown={(ev) => {
          ev.stopPropagation();
          onSelect();
        }}
        onInput={(ev) => {
          onChangeText(ev.currentTarget.innerText.replace(/\r\n/g, "\n"));
        }}
        onKeyDown={(ev) => {
          if (ev.key === "Escape") {
            (ev.currentTarget as HTMLElement).blur();
          }
        }}
      />
      <button
        type="button"
        className="ann-callout-del"
        title="Delete"
        onPointerDown={(ev) => ev.stopPropagation()}
        onClick={(ev) => {
          ev.stopPropagation();
          onDelete();
        }}
      >
        ×
      </button>
    </div>
  );
}

export function AnnotateBoardView() {
  const { lang, theme, pushToast, t, openFlipbook, setInfoModalOpen, setRightStatus } = useUiStore();
  const { pages, sourceDocs, docOrder, annotations, setAnnotations, getSlotPreviewCanvas, buildWorkspacePdfBytes } =
    useWorkspaceStore();

  const [tool, setTool] = useState<AnnTool>("rect");
  const [spacePan, setSpacePan] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [color, setColor] = useState("#e03e3e");
  const [strokeW, setStrokeW] = useState(3.5);
  const [annUndoStack, setAnnUndoStack] = useState<any[][]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [scale, setScale] = useState(0.75);
  const [pan, setPan] = useState({ x: 36, y: 28 });
  const [exporting, setExporting] = useState(false);

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const baseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef<any | null>(null);
  const panStartRef = useRef<{ x: number; y: number; origX: number; origY: number } | null>(null);
  const moveAnnRef = useRef<{ id: string; lastX: number; lastY: number; snapshotPushed: boolean } | null>(null);
  const didInitialFitRef = useRef(false);

  const pushAnnUndo = useCallback(() => {
    setAnnUndoStack((st) => [...st.slice(-24), structuredClone(annotations)]);
  }, [annotations]);

  const layout = useMemo(() => {
    if (!pages.length || !ShibaAnnotate?.computeBoardLayout) return { boardW: 900, boardH: 600, placements: [] };
    return ShibaAnnotate.computeBoardLayout(pages, (slot: PageSlot) => {
      const doc = sourceDocs.get(slot.docId);
      const orig = doc?.origPages[slot.origIdx];
      if (!orig) return { wPt: 595, hPt: 842 };
      const isRot90 = ((orig.rot + slot.extraRot) % 180) !== 0;
      return {
        wPt: isRot90 ? orig.hPt : orig.wPt,
        hPt: isRot90 ? orig.wPt : orig.hPt
      };
    });
  }, [pages, sourceDocs]);

  const fitBoard = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap || !layout.boardW || !layout.boardH) return;
    const vw = Math.max(240, wrap.clientWidth - 40);
    const vh = Math.max(240, wrap.clientHeight - 40);
    const fitSc = Math.max(0.25, Math.min(1.25, Math.min(vw / layout.boardW, vh / layout.boardH)));
    setScale(Number(fitSc.toFixed(2)));
    setPan({
      x: Math.round((wrap.clientWidth - layout.boardW * fitSc) / 2),
      y: Math.max(20, Math.round((wrap.clientHeight - layout.boardH * fitSc) / 2))
    });
  }, [layout.boardW, layout.boardH]);

  useEffect(() => {
    if (!didInitialFitRef.current && layout.placements.length) {
      didInitialFitRef.current = true;
      fitBoard();
    }
  }, [layout.placements.length, fitBoard]);

  // Draw Base PDF Board (shadows + pages + P1..Pn labels)
  useEffect(() => {
    const cv = baseCanvasRef.current;
    if (!cv) return;
    let cancelled = false;
    void (async () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      cv.width = Math.max(1, Math.round(layout.boardW * dpr));
      cv.height = Math.max(1, Math.round(layout.boardH * dpr));
      const ctx = cv.getContext("2d")!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, layout.boardW, layout.boardH);

      for (const pl of layout.placements) {
        if (cancelled) return;
        ctx.save();
        ctx.shadowColor = "rgba(15,15,15,0.14)";
        ctx.shadowBlur = 22;
        ctx.shadowOffsetY = 6;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(pl.x, pl.y, pl.w, pl.h);
        ctx.restore();

        const pageCv = await getSlotPreviewCanvas(pl.slotIdx);
        if (cancelled) return;
        if (pageCv) {
          ctx.drawImage(pageCv, pl.x, pl.y, pl.w, pl.h);
        }

        ctx.fillStyle = theme === "dark" ? "#9d9d9a" : "#63625e";
        ctx.font = '600 12px -apple-system, "PingFang SC", sans-serif';
        ctx.fillText(`P${pl.slotIdx + 1}`, pl.x, pl.y - 10);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [layout, theme, getSlotPreviewCanvas]);

  const redrawShapesLayer = useCallback(
    (draftAnn?: any) => {
      const cv = drawCanvasRef.current;
      if (!cv || !ShibaAnnotate?.drawSingleAnnotationOnCtx) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      cv.width = Math.max(1, Math.round(layout.boardW * dpr));
      cv.height = Math.max(1, Math.round(layout.boardH * dpr));
      const ctx = cv.getContext("2d")!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, layout.boardW, layout.boardH);

      const all = draftAnn ? [...annotations, draftAnn] : annotations;
      all.forEach((ann) => {
        if (ann.type !== "note") {
          ShibaAnnotate.drawSingleAnnotationOnCtx(ctx, ann, ann.id === selectedId);
        }
      });
    },
    [layout.boardW, layout.boardH, annotations, selectedId]
  );

  useEffect(() => {
    redrawShapesLayer();
  }, [redrawShapesLayer]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null;
      const isEditingText = Boolean(
        active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable)
      );
      if (isEditingText) return;

      if (e.code === "Space") {
        e.preventDefault();
        setSpacePan(true);
      } else if ((e.key === "Delete" || e.key === "Backspace") && selectedId) {
        e.preventDefault();
        pushAnnUndo();
        setAnnotations((prev) => prev.filter((a) => a.id !== selectedId));
        setSelectedId(null);
      } else if (e.key === "Escape" && selectedId) {
        setSelectedId(null);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpacePan(false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [selectedId, pushAnnUndo, setAnnotations]);

  useEffect(() => {
    setRightStatus({
      badge: t("navSubAnnotate"),
      badgeKind: "default",
      main: selectedId
        ? t("stAnnSelected")
        : lang === "zh"
          ? `自由批注画板（共 ${annotations.length} 条批注） · 按住空格拖拽漫游 · Ctrl+滚轮缩放画布`
          : `Freeform markup board (${annotations.length} item(s)) · Hold Space to pan · Ctrl+Wheel to zoom`,
      meta: `${pages.length}P · ${Math.round(scale * 100)}%`
    });
  }, [annotations.length, selectedId, pages.length, scale, lang, t, setRightStatus]);

  const getBoardCoords = (clientX: number, clientY: number) => {
    const cv = drawCanvasRef.current!;
    const rect = cv.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) / Math.max(1, rect.width)) * layout.boardW,
      y: ((clientY - rect.top) / Math.max(1, rect.height)) * layout.boardH
    };
  };

  const handleWheel = (ev: React.WheelEvent) => {
    if (!ev.ctrlKey && !ev.metaKey) return;
    ev.preventDefault();
    const wrap = wrapRef.current;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
    const nextScale = Math.max(0.2, Math.min(2.6, Number((scale * factor).toFixed(3))));
    const ratio = nextScale / scale;
    setPan({
      x: mx - (mx - pan.x) * ratio,
      y: my - (my - pan.y) * ratio
    });
    setScale(nextScale);
  };

  const handlePointerDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    ev.currentTarget.setPointerCapture(ev.pointerId);
    if (tool === "pan" || spacePan || ev.button === 1) {
      setIsPanning(true);
      panStartRef.current = { x: ev.clientX, y: ev.clientY, origX: pan.x, origY: pan.y };
      return;
    }

    const pt = getBoardCoords(ev.clientX, ev.clientY);

    if (tool === "select") {
      const hit = ShibaAnnotate.hitTestShapes(annotations, pt.x, pt.y);
      setSelectedId(hit ? hit.id : null);
      if (hit) {
        moveAnnRef.current = { id: hit.id, lastX: pt.x, lastY: pt.y, snapshotPushed: false };
      }
      return;
    }

    if (tool === "note") {
      pushAnnUndo();
      const newNote = {
        id: `a_${Date.now()}`,
        type: "note",
        x: pt.x,
        y: pt.y,
        text: t("annNoteDefault"),
        color,
        _autoFocus: true
      };
      setAnnotations((prev) => [...prev, newNote]);
      setSelectedId(newNote.id);
      setTool("select");
      return;
    }

    setSelectedId(null);
    if (tool === "rect" || tool === "ellipse") {
      drawingRef.current = { id: `a_${Date.now()}`, type: tool, x: pt.x, y: pt.y, w: 0, h: 0, color, strokeW };
    } else if (tool === "arrow") {
      drawingRef.current = {
        id: `a_${Date.now()}`,
        type: "arrow",
        x1: pt.x,
        y1: pt.y,
        x2: pt.x,
        y2: pt.y,
        color,
        strokeW
      };
    } else if (tool === "pen") {
      drawingRef.current = { id: `a_${Date.now()}`, type: "pen", pts: [[pt.x, pt.y]], color, strokeW };
    }
  };

  const handlePointerMove = (ev: React.PointerEvent<HTMLDivElement>) => {
    if (panStartRef.current) {
      const ps = panStartRef.current;
      setPan({ x: ps.origX + (ev.clientX - ps.x), y: ps.origY + (ev.clientY - ps.y) });
      return;
    }

    if (moveAnnRef.current) {
      const pt = getBoardCoords(ev.clientX, ev.clientY);
      const mv = moveAnnRef.current;
      if (!mv.snapshotPushed) {
        pushAnnUndo();
        mv.snapshotPushed = true;
      }
      const dx = pt.x - mv.lastX;
      const dy = pt.y - mv.lastY;
      mv.lastX = pt.x;
      mv.lastY = pt.y;
      setAnnotations((prev) =>
        prev.map((a) => {
          if (a.id !== mv.id) return a;
          const clone = structuredClone(a);
          ShibaAnnotate.moveAnnotation(clone, dx, dy);
          return clone;
        })
      );
      return;
    }

    const cur = drawingRef.current;
    if (!cur) return;
    const pt = getBoardCoords(ev.clientX, ev.clientY);
    if (cur.type === "rect" || cur.type === "ellipse") {
      cur.w = pt.x - cur.x;
      cur.h = pt.y - cur.y;
    } else if (cur.type === "arrow") {
      cur.x2 = pt.x;
      cur.y2 = pt.y;
    } else if (cur.type === "pen") {
      cur.pts.push([pt.x, pt.y]);
    }
    redrawShapesLayer(cur);
  };

  const handlePointerUp = () => {
    setIsPanning(false);
    panStartRef.current = null;
    moveAnnRef.current = null;
    const cur = drawingRef.current;
    if (!cur) return;
    drawingRef.current = null;
    if (cur.type === "rect" || cur.type === "ellipse") {
      if (cur.w < 0) {
        cur.x += cur.w;
        cur.w = -cur.w;
      }
      if (cur.h < 0) {
        cur.y += cur.h;
        cur.h = -cur.h;
      }
      if (cur.w < 4 && cur.h < 4) {
        redrawShapesLayer();
        return;
      }
    } else if (cur.type === "arrow") {
      if (Math.hypot(cur.x2 - cur.x1, cur.y2 - cur.y1) < 6) {
        redrawShapesLayer();
        return;
      }
    } else if (cur.type === "pen" && cur.pts.length < 2) {
      redrawShapesLayer();
      return;
    }
    pushAnnUndo();
    setAnnotations((prev) => [...prev, cur]);
  };

  const handleUndoAnn = () => {
    if (!annUndoStack.length) return;
    const prev = annUndoStack[annUndoStack.length - 1];
    setAnnUndoStack((st) => st.slice(0, -1));
    setAnnotations(prev);
    setSelectedId(null);
  };

  const handleClearAnn = () => {
    if (!annotations.length) return;
    pushAnnUndo();
    setAnnotations([]);
    setSelectedId(null);
  };

  const stem = (sourceDocs.get(docOrder[0])?.name || "ShibaPDF").replace(/\.pdf$/i, "");

  const handleExportPng = async () => {
    setExporting(true);
    try {
      const blob = await ShibaAnnotate.exportReviewBoardPngBlob(layout, getSlotPreviewCanvas, annotations);
      await saveBlobToDisk(blob, `${stem}_markup_review.png`);
      pushToast(lang === "zh" ? "已导出高清设计批注 PNG" : "Exported markup review PNG", "success");
    } catch (err: any) {
      pushToast(t("errExportPdf") + (err?.message || String(err)), "error");
    } finally {
      setExporting(false);
    }
  };

  const handleExportPdf = async () => {
    setExporting(true);
    try {
      const mergedBytes = await buildWorkspacePdfBytes();
      const preparedDoc = await PDFLib.PDFDocument.load(mergedBytes, { ignoreEncryption: true });
      const outBytes = await ShibaAnnotate.exportAnnotatedPdfBytes(preparedDoc, layout, annotations);
      await saveBlobToDisk(
        new Blob([outBytes as unknown as BlobPart], { type: "application/pdf" }),
        `${stem}_markup_review.pdf`
      );
      pushToast(lang === "zh" ? "已导出设计批注 PDF" : "Exported markup PDF", "success");
    } catch (err: any) {
      pushToast(t("errExportPdf") + (err?.message || String(err)), "error");
    } finally {
      setExporting(false);
    }
  };

  const boardCursor = isPanning || spacePan ? "panning" : tool === "pan" ? "pan" : tool === "select" ? "select" : tool === "note" ? "note" : "draw";

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
      <header className="top-action-strip">
        <div id="annotateControls" className="strip-left" style={{ gap: 6, flexWrap: "nowrap" }}>
          <div className="soft-pills">
            {(
              [
                ["pan", Hand, t("annPan")],
                ["select", MousePointer2, t("annSelect")],
                ["rect", Square, t("annRect")],
                ["ellipse", Circle, t("annEllipse")],
                ["arrow", MoveUpRight, t("annArrow")],
                ["pen", Pencil, t("annPen")],
                ["note", MessageSquarePlus, t("annNote")]
              ] as const
            ).map(([k, Icon, lbl]) => (
              <button
                key={k}
                type="button"
                className={`soft-pill ann-tool-btn${tool === k ? " active" : ""}`}
                onClick={() => setTool(k)}
              >
                <Icon size={13} />
                <span>{lbl}</span>
              </button>
            ))}
          </div>

          <div className="ann-color-row">
            {ANN_COLOR_PRESETS.map((c) => (
              <button
                key={c.hex}
                type="button"
                className={`ann-color-dot${color.toLowerCase() === c.hex ? " active" : ""}`}
                style={{ background: c.hex }}
                title={c.label}
                onClick={() => setColor(c.hex)}
              />
            ))}
            <input
              id="annColorInput"
              className="fmt-color-input"
              type="color"
              value={color}
              title="Custom Color"
              onChange={(e) => setColor(e.target.value)}
            />
          </div>

          <div className="soft-pills">
            {(
              [
                [2, t("annStrokeThin")],
                [3.5, t("annStrokeMid")],
                [6, t("annStrokeBold")]
              ] as const
            ).map(([w, lbl]) => (
              <button
                key={w}
                type="button"
                className={`soft-pill ann-width-btn${strokeW === w ? " active" : ""}`}
                onClick={() => setStrokeW(w)}
              >
                {lbl}
              </button>
            ))}
          </div>

          <button
            id="annUndoBtn"
            type="button"
            className="ghost-btn"
            disabled={!annUndoStack.length}
            onClick={handleUndoAnn}
          >
            <Undo2 size={14} />
            <span>{t("undoBtn")}</span>
          </button>

          {annotations.length > 0 && (
            <button id="annClearBtn" type="button" className="ghost-btn" onClick={handleClearAnn}>
              <Eraser size={14} />
              <span>{t("annClearBtn")}</span>
            </button>
          )}

          {selectedId && (
            <button
              type="button"
              className="ghost-btn"
              onClick={() => {
                pushAnnUndo();
                setAnnotations((prev) => prev.filter((x) => x.id !== selectedId));
                setSelectedId(null);
              }}
              title="Delete Selected"
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>

        <div className="strip-right" style={{ gap: 7 }}>
          <button id="openFlipbookBtn" type="button" className="ghost-btn active" onClick={openFlipbook}>
            <BookOpen size={14} />
            <span>{t("playFlipbookBtn")}</span>
          </button>
          <button id="docInfoBtn" type="button" className="ghost-btn" title="Ctrl+D" onClick={() => setInfoModalOpen(true)}>
            <Info size={14} />
            <span>{t("docInfoBtn")}</span>
          </button>
          <button id="annExportPngBtn" type="button" className="ghost-btn active" disabled={exporting} onClick={handleExportPng}>
            <ImageIcon size={14} />
            <span>{t("annExportPngBtn")}</span>
          </button>
          <button type="button" className="primary-btn" disabled={exporting} onClick={handleExportPdf}>
            <FileText size={14} />
            <span>{t("annExportPdfBtn")}</span>
          </button>
        </div>
      </header>

      <div style={{ flex: 1, position: "relative", minHeight: 0, overflow: "hidden" }}>
        <div
          ref={wrapRef}
          id="annotateBoardWrap"
          className="annotate-board-wrap"
          data-cursor={boardCursor}
          onWheel={handleWheel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
        >
          <div
            id="annotateStageInner"
            className="annotate-stage-inner"
            style={{
              width: `${layout.boardW}px`,
              height: `${layout.boardH}px`,
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`
            }}
          >
            <canvas
              ref={baseCanvasRef}
              id="annotateBaseCanvas"
              style={{ position: "absolute", inset: 0, width: `${layout.boardW}px`, height: `${layout.boardH}px` }}
            />
            <canvas
              ref={drawCanvasRef}
              id="annotateDrawCanvas"
              style={{ position: "absolute", inset: 0, width: `${layout.boardW}px`, height: `${layout.boardH}px` }}
            />
            <div id="annotateNotesLayer" className="annotate-notes-layer">
              {annotations
                .filter((a) => a.type === "note")
                .map((ann) => (
                  <CalloutNoteCard
                    key={ann.id}
                    ann={ann}
                    isSelected={selectedId === ann.id}
                    scale={scale}
                    onSelect={() => setSelectedId(ann.id)}
                    onChangeText={(txt) =>
                      setAnnotations((prev) => prev.map((x) => (x.id === ann.id ? { ...x, text: txt } : x)))
                    }
                    onMove={(dx, dy) =>
                      setAnnotations((prev) =>
                        prev.map((x) => (x.id === ann.id ? { ...x, x: x.x + dx, y: x.y + dy } : x))
                      )
                    }
                    onDelete={() => {
                      pushAnnUndo();
                      setAnnotations((prev) => prev.filter((x) => x.id !== ann.id));
                      if (selectedId === ann.id) setSelectedId(null);
                    }}
                  />
                ))}
            </div>
          </div>
        </div>

        <div className="floating-pager" style={{ bottom: 16 }}>
          <span className="pager-text">
            {pages.length} {lang === "zh" ? "页" : "pages"} · {annotations.length}
          </span>
          <button
            type="button"
            className="pager-btn"
            onClick={() => setScale((s) => Math.max(0.2, Number((s - 0.1).toFixed(2))))}
          >
            <Minus size={13} />
          </button>
          <button
            type="button"
            className="pager-btn"
            style={{ width: "auto", padding: "0 6px", fontSize: 12 }}
            onClick={fitBoard}
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            className="pager-btn"
            onClick={() => setScale((s) => Math.min(2.6, Number((s + 0.1).toFixed(2))))}
          >
            <Plus size={13} />
          </button>
        </div>
      </div>
    </div>
  );
}
