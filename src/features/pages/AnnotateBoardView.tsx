import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Circle,
  Download,
  FileText,
  Hand,
  MessageSquarePlus,
  MousePointer2,
  MoveUpRight,
  Pencil,
  Square,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut
} from "lucide-react";
import { PDFLib } from "@/core/pdf-runtime";
import { ShibaAnnotate } from "@/core/engines";
import { saveBlobToDisk } from "@/platform/files";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore, type PageSlot } from "@/store/useWorkspaceStore";

type AnnTool = "pan" | "select" | "rect" | "ellipse" | "arrow" | "pen" | "note";

export function AnnotateBoardView() {
  const { lang, pushToast, t } = useUiStore();
  const { pages, sourceDocs, docOrder, getSlotPreviewCanvas, buildWorkspacePdfBytes } = useWorkspaceStore();

  const [tool, setTool] = useState<AnnTool>("rect");
  const [color, setColor] = useState("#e03e3e");
  const [strokeW, setStrokeW] = useState(3.5);
  const [annotations, setAnnotations] = useState<any[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingNote, setEditingNote] = useState<{ id?: string; x: number; y: number; text: string } | null>(null);
  const [scale, setScale] = useState(0.75);
  const [pan, setPan] = useState({ x: 36, y: 28 });
  const [exporting, setExporting] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef<any | null>(null);
  const panStartRef = useRef<{ x: number; y: number; origX: number; origY: number } | null>(null);
  const moveAnnRef = useRef<{ id: string; lastX: number; lastY: number } | null>(null);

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

  const redrawBoard = async (draftAnn?: any) => {
    const cv = canvasRef.current;
    if (!cv) return;
    cv.width = layout.boardW;
    cv.height = layout.boardH;
    const ctx = cv.getContext("2d")!;
    ctx.fillStyle = "#e8e8e6";
    ctx.fillRect(0, 0, cv.width, cv.height);

    for (const pl of layout.placements) {
      const pageCv = await getSlotPreviewCanvas(pl.slotIdx);
      if (pageCv) {
        ctx.save();
        ctx.shadowColor = "rgba(0,0,0,0.16)";
        ctx.shadowBlur = 14;
        ctx.drawImage(pageCv, pl.x, pl.y, pl.w, pl.h);
        ctx.restore();
      }
    }

    const all = draftAnn ? [...annotations, draftAnn] : annotations;
    all.forEach((ann) => {
      ShibaAnnotate.drawSingleAnnotationOnCtx(ctx, ann, ann.id === selectedId);
    });
  };

  useEffect(() => {
    void redrawBoard();
  }, [layout, annotations, selectedId]);

  const getBoardCoords = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    const cv = canvasRef.current!;
    const rect = cv.getBoundingClientRect();
    return {
      x: ((ev.clientX - rect.left) / Math.max(1, rect.width)) * cv.width,
      y: ((ev.clientY - rect.top) / Math.max(1, rect.height)) * cv.height
    };
  };

  const handleWheel = (ev: React.WheelEvent) => {
    if (!ev.ctrlKey && !ev.metaKey) return;
    ev.preventDefault();
    setScale((s) => Math.max(0.25, Math.min(2.2, Number((s + (ev.deltaY < 0 ? 0.1 : -0.1)).toFixed(2)))));
  };

  const handlePointerDown = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    ev.currentTarget.setPointerCapture(ev.pointerId);
    if (tool === "pan" || ev.button === 1) {
      panStartRef.current = { x: ev.clientX, y: ev.clientY, origX: pan.x, origY: pan.y };
      return;
    }

    const pt = getBoardCoords(ev);

    if (tool === "select") {
      const hit = ShibaAnnotate.hitTestShapes(annotations, pt.x, pt.y);
      setSelectedId(hit ? hit.id : null);
      if (hit) {
        moveAnnRef.current = { id: hit.id, lastX: pt.x, lastY: pt.y };
      }
      return;
    }

    if (tool === "note") {
      setEditingNote({ x: pt.x, y: pt.y, text: "" });
      return;
    }

    if (tool === "rect" || tool === "ellipse") {
      drawingRef.current = { id: `a_${Date.now()}`, type: tool, x: pt.x, y: pt.y, w: 0, h: 0, color, strokeW };
    } else if (tool === "arrow") {
      drawingRef.current = { id: `a_${Date.now()}`, type: "arrow", x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y, color, strokeW };
    } else if (tool === "pen") {
      drawingRef.current = { id: `a_${Date.now()}`, type: "pen", points: [[pt.x, pt.y]], color, strokeW };
    }
  };

  const handlePointerMove = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    if (panStartRef.current) {
      const ps = panStartRef.current;
      setPan({ x: ps.origX + (ev.clientX - ps.x), y: ps.origY + (ev.clientY - ps.y) });
      return;
    }

    if (moveAnnRef.current) {
      const pt = getBoardCoords(ev);
      const mv = moveAnnRef.current;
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
    const pt = getBoardCoords(ev);
    if (cur.type === "rect" || cur.type === "ellipse") {
      cur.w = pt.x - cur.x;
      cur.h = pt.y - cur.y;
    } else if (cur.type === "arrow") {
      cur.x2 = pt.x;
      cur.y2 = pt.y;
    } else if (cur.type === "pen") {
      cur.points.push([pt.x, pt.y]);
    }
    void redrawBoard(cur);
  };

  const handlePointerUp = () => {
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
      if (cur.w < 4 && cur.h < 4) return;
    }
    setAnnotations((prev) => [...prev, cur]);
  };

  const commitEditingNote = () => {
    if (!editingNote) return;
    const text = editingNote.text.trim();
    if (text) {
      if (editingNote.id) {
        setAnnotations((prev) => prev.map((a) => (a.id === editingNote.id ? { ...a, text } : a)));
      } else {
        const newNote = { id: `a_${Date.now()}`, type: "note", x: editingNote.x, y: editingNote.y, text, color };
        setAnnotations((prev) => [...prev, newNote]);
        setSelectedId(newNote.id);
      }
    }
    setEditingNote(null);
  };

  const handleCanvasDoubleClick = (ev: React.MouseEvent<HTMLCanvasElement>) => {
    const cv = canvasRef.current;
    if (!cv) return;
    const rect = cv.getBoundingClientRect();
    const x = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * cv.width;
    const y = ((ev.clientY - rect.top) / Math.max(1, rect.height)) * cv.height;
    const hit = ShibaAnnotate.hitTestShapes(annotations, x, y);
    if (hit && hit.type === "note") {
      setEditingNote({ id: hit.id, x: hit.x, y: hit.y, text: hit.text || "" });
    }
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

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
      <header className="top-action-strip">
        <div className="strip-left" style={{ gap: 6, flexWrap: "wrap" }}>
          <div className="soft-pills">
            {(
              [
                ["pan", Hand, lang === "zh" ? "漫游" : "Pan"],
                ["select", MousePointer2, lang === "zh" ? "选择" : "Select"],
                ["rect", Square, lang === "zh" ? "框选" : "Rect"],
                ["ellipse", Circle, lang === "zh" ? "圈选" : "Circle"],
                ["arrow", MoveUpRight, lang === "zh" ? "箭头" : "Arrow"],
                ["pen", Pencil, lang === "zh" ? "画笔" : "Pen"],
                ["note", MessageSquarePlus, lang === "zh" ? "文字批注" : "Note"]
              ] as const
            ).map(([k, Icon, lbl]) => (
              <button
                key={k}
                type="button"
                className={`soft-pill${tool === k ? " active" : ""}`}
                onClick={() => setTool(k)}
              >
                <Icon size={13} />
                <span>{lbl}</span>
              </button>
            ))}
          </div>

          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
          <input
            type="range"
            min={1.5}
            max={10}
            step={0.5}
            value={strokeW}
            onChange={(e) => setStrokeW(parseFloat(e.target.value))}
            style={{ width: 64 }}
          />

          <button type="button" className="ghost-btn icon-only-btn" onClick={() => setScale((s) => Math.max(0.25, +(s - 0.1).toFixed(2)))}>
            <ZoomOut size={13} />
          </button>
          <span style={{ fontSize: 12, minWidth: 38, textAlign: "center" }}>{Math.round(scale * 100)}%</span>
          <button type="button" className="ghost-btn icon-only-btn" onClick={() => setScale((s) => Math.min(2.2, +(s + 0.1).toFixed(2)))}>
            <ZoomIn size={13} />
          </button>

          <button
            type="button"
            className="ghost-btn"
            disabled={!annotations.length}
            onClick={() => setAnnotations((a) => a.slice(0, -1))}
            title="Undo"
          >
            <Undo2 size={14} />
          </button>
          {selectedId && (
            <button
              type="button"
              className="ghost-btn"
              onClick={() => {
                setAnnotations((a) => a.filter((x) => x.id !== selectedId));
                setSelectedId(null);
              }}
              title="Delete Selected"
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>

        <div className="strip-right" style={{ gap: 6 }}>
          <button type="button" className="ghost-btn" disabled={exporting} onClick={handleExportPdf}>
            <FileText size={14} />
            <span>{lang === "zh" ? "导出批注 PDF" : "Export PDF"}</span>
          </button>
          <button type="button" className="primary-btn" disabled={exporting} onClick={handleExportPng}>
            <Download size={14} />
            <span>{lang === "zh" ? "导出高清 PNG" : "Export PNG"}</span>
          </button>
        </div>
      </header>

      <div
        className="stage-viewport freeform-mode"
        onWheel={handleWheel}
        style={{ flex: 1, overflow: "hidden", position: "relative", background: "#d9d9d6" }}
      >
        <div
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
            transformOrigin: "0 0",
            display: "inline-block",
            position: "relative"
          }}
        >
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onDoubleClick={handleCanvasDoubleClick}
            style={{
              display: "block",
              borderRadius: 8,
              cursor: tool === "pan" ? "grab" : tool === "select" ? "default" : "crosshair",
              touchAction: "none",
              boxShadow: "0 12px 36px rgba(0,0,0,0.2)"
            }}
          />

          {editingNote && (
            <div
              style={{
                position: "absolute",
                left: editingNote.x,
                top: editingNote.y,
                zIndex: 20,
                background: "var(--surface)",
                border: `2px solid ${color}`,
                borderRadius: 10,
                padding: 8,
                boxShadow: "0 12px 28px rgba(0,0,0,0.24)",
                minWidth: 220,
                display: "flex",
                flexDirection: "column",
                gap: 6
              }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <textarea
                autoFocus
                rows={3}
                value={editingNote.text}
                placeholder={lang === "zh" ? "输入页边批注（Ctrl+Enter 确认）" : "Enter note (Ctrl+Enter to save)"}
                onChange={(e) => setEditingNote((n) => (n ? { ...n, text: e.target.value } : null))}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setEditingNote(null);
                  else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) commitEditingNote();
                }}
                style={{ width: "100%", borderRadius: 6, padding: 6, fontSize: 13 }}
              />
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                <button type="button" className="ghost-btn" style={{ height: 24, fontSize: 11 }} onClick={() => setEditingNote(null)}>
                  {lang === "zh" ? "取消" : "Cancel"}
                </button>
                <button type="button" className="primary-btn" style={{ height: 24, fontSize: 11 }} onClick={commitEditingNote}>
                  {lang === "zh" ? "确定" : "Save"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
