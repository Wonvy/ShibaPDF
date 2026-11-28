import React, { useEffect, useMemo, useRef, useState } from "react";
import { Circle, Download, MoveUpRight, Pencil, Square, Trash2, Undo2 } from "lucide-react";
import { ShibaAnnotate } from "@/core/engines";
import { saveBlobToDisk } from "@/platform/files";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore, type PageSlot } from "@/store/useWorkspaceStore";

type AnnTool = "rect" | "ellipse" | "arrow" | "pen";

export function AnnotateBoardView() {
  const { lang, pushToast, t } = useUiStore();
  const { pages, sourceDocs, docOrder, getSlotPreviewCanvas } = useWorkspaceStore();

  const [tool, setTool] = useState<AnnTool>("rect");
  const [color, setColor] = useState("#e03e3e");
  const [strokeW, setStrokeW] = useState(3.5);
  const [annotations, setAnnotations] = useState<any[]>([]);
  const [exporting, setExporting] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef<any | null>(null);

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
      if (ann.type === "note") ShibaAnnotate.drawNoteCalloutOnCanvas(ctx, ann);
      else ShibaAnnotate.drawSingleAnnotationOnCtx(ctx, ann, false);
    });
  };

  useEffect(() => {
    void redrawBoard();
  }, [layout, annotations]);

  const getBoardCoords = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    const cv = canvasRef.current!;
    const rect = cv.getBoundingClientRect();
    return {
      x: ((ev.clientX - rect.left) / Math.max(1, rect.width)) * cv.width,
      y: ((ev.clientY - rect.top) / Math.max(1, rect.height)) * cv.height
    };
  };

  const handlePointerDown = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    ev.currentTarget.setPointerCapture(ev.pointerId);
    const pt = getBoardCoords(ev);
    if (tool === "rect" || tool === "ellipse") {
      drawingRef.current = { id: `a_${Date.now()}`, type: tool, x: pt.x, y: pt.y, w: 0, h: 0, color, strokeW };
    } else if (tool === "arrow") {
      drawingRef.current = { id: `a_${Date.now()}`, type: "arrow", x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y, color, strokeW };
    } else if (tool === "pen") {
      drawingRef.current = { id: `a_${Date.now()}`, type: "pen", points: [[pt.x, pt.y]], color, strokeW };
    }
  };

  const handlePointerMove = (ev: React.PointerEvent<HTMLCanvasElement>) => {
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

  const handleExportPng = async () => {
    setExporting(true);
    try {
      const blob = await ShibaAnnotate.exportReviewBoardPngBlob(layout, getSlotPreviewCanvas, annotations);
      const stem = (sourceDocs.get(docOrder[0])?.name || "ShibaPDF").replace(/\.pdf$/i, "");
      await saveBlobToDisk(blob, `${stem}_markup_review.png`);
      pushToast(lang === "zh" ? "已导出高清设计批注图" : "Exported markup review PNG", "success");
    } catch (err: any) {
      pushToast(t("errExportPdf") + (err?.message || String(err)), "error");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
      <header className="top-action-strip">
        <div className="strip-left" style={{ gap: 8 }}>
          <div className="soft-pills">
            {(
              [
                ["rect", Square, lang === "zh" ? "框选" : "Rect"],
                ["ellipse", Circle, lang === "zh" ? "圈选" : "Circle"],
                ["arrow", MoveUpRight, lang === "zh" ? "箭头" : "Arrow"],
                ["pen", Pencil, lang === "zh" ? "画笔" : "Pen"]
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
            style={{ width: 68 }}
          />

          <button
            type="button"
            className="ghost-btn"
            disabled={!annotations.length}
            onClick={() => setAnnotations((a) => a.slice(0, -1))}
          >
            <Undo2 size={14} />
          </button>
          <button
            type="button"
            className="ghost-btn"
            disabled={!annotations.length}
            onClick={() => setAnnotations([])}
          >
            <Trash2 size={14} />
          </button>
        </div>

        <div className="strip-right">
          <button type="button" className="primary-btn" disabled={exporting} onClick={handleExportPng}>
            <Download size={14} />
            <span>{lang === "zh" ? "导出高清批注 PNG" : "Export Review PNG"}</span>
          </button>
        </div>
      </header>

      <div className="stage-viewport align-top" style={{ flex: 1, overflow: "auto", padding: 20 }}>
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          style={{
            maxWidth: "100%",
            height: "auto",
            borderRadius: 8,
            cursor: "crosshair",
            touchAction: "none",
            boxShadow: "0 8px 28px rgba(0,0,0,0.14)"
          }}
        />
      </div>
    </div>
  );
}
