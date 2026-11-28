import React, { useEffect, useRef, useState } from "react";
import { Download, ImagePlus, Trash2, Type } from "lucide-react";
import { PDFLib } from "@/core/pdf-runtime";
import { ShibaImageEdit, ShibaPrepress } from "@/core/engines";
import { openFilesWithPicker, saveBlobToDisk } from "@/platform/files";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";

interface TextEditItem {
  id: string;
  u: number;
  v: number;
  text: string;
  fontPt: number;
  color: string;
  bold: boolean;
  italic: boolean;
  maskBg: boolean;
  bgColor: string;
  origRect?: { u: number; v: number; uw: number; vh: number };
}

export function ContentEditView() {
  const { lang, pushToast, t } = useUiStore();
  const { pages, sourceDocs, docOrder, getSlotPreviewCanvas, updateSlotEdits, buildWorkspacePdfBytes } =
    useWorkspaceStore();

  const [slotIdx, setSlotIdx] = useState(0);
  const [selectedEditId, setSelectedEditId] = useState<string | null>(null);
  const [textSpans, setTextSpans] = useState<any[]>([]);
  const [exporting, setExporting] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const safeIdx = Math.min(slotIdx, Math.max(0, pages.length - 1));
  const slot = pages[safeIdx];
  const edits: TextEditItem[] = (slot?.edits as TextEditItem[]) || [];
  const imgEdits: any[] = slot?.imgEdits || [];
  const selectedEdit = edits.find((e) => e.id === selectedEditId) || null;

  useEffect(() => {
    if (!slot) return;
    let cancelled = false;
    void (async () => {
      const cv = await getSlotPreviewCanvas(safeIdx);
      if (cancelled || !cv || !canvasRef.current) return;
      const dst = canvasRef.current;
      dst.width = cv.width;
      dst.height = cv.height;
      const ctx = dst.getContext("2d")!;
      ctx.drawImage(cv, 0, 0);

      if (ShibaImageEdit?.paintSlotImageEditsSync && imgEdits.length) {
        ShibaImageEdit.paintSlotImageEditsSync(ctx, dst.width, dst.height, slot);
      }

      edits.forEach((ed) => {
        if (ed.maskBg && ed.origRect) {
          ctx.fillStyle = ed.bgColor || "#ffffff";
          ctx.fillRect(
            ed.origRect.u * dst.width - 1,
            ed.origRect.v * dst.height - 1,
            ed.origRect.uw * dst.width + 2,
            ed.origRect.vh * dst.height + 2
          );
        }
        if (ed.text) {
          const px = Math.max(10, (ed.fontPt || 14) * (dst.width / 595));
          ctx.font = `${ed.italic ? "italic " : ""}${ed.bold ? "700" : "400"} ${px}px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
          ctx.fillStyle = ed.color || "#181817";
          ctx.textBaseline = "top";
          ed.text.split("\n").forEach((ln, idx) => {
            ctx.fillText(ln, ed.u * dst.width, ed.v * dst.height + idx * px * 1.2);
          });
        }
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [safeIdx, slot, edits, imgEdits, getSlotPreviewCanvas]);

  useEffect(() => {
    if (!slot) return;
    const doc = sourceDocs.get(slot.docId);
    if (!doc || !ShibaPrepress?.extractPageTextSpans) return;
    let cancelled = false;
    void (async () => {
      try {
        const spans = await ShibaPrepress.extractPageTextSpans(doc.pdfJsDoc, slot.origIdx + 1);
        if (!cancelled) setTextSpans(spans || []);
      } catch {
        if (!cancelled) setTextSpans([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [slot?.docId, slot?.origIdx, sourceDocs]);

  const handleAddText = () => {
    const id = `tx_${Date.now()}`;
    const newEd: TextEditItem = {
      id,
      u: 0.14,
      v: 0.14,
      text: lang === "zh" ? "双击或右侧修改文字" : "Edit text in right panel",
      fontPt: 16,
      color: "#181817",
      bold: false,
      italic: false,
      maskBg: false,
      bgColor: "#ffffff"
    };
    updateSlotEdits(safeIdx, { edits: [...edits, newEd] });
    setSelectedEditId(id);
  };

  const handleAddImage = async () => {
    const files = await openFilesWithPicker("image/*", false);
    if (!files.length || !ShibaImageEdit?.readImageFileMeta) return;
    try {
      const meta = await ShibaImageEdit.readImageFileMeta(files[0]);
      const ratio = meta.natW / Math.max(1, meta.natH);
      const uw = 0.35;
      const vh = Math.min(0.5, uw / Math.max(0.2, ratio));
      const newImg = {
        id: `im_${Date.now()}`,
        u: 0.2,
        v: 0.2,
        uw,
        vh,
        fitMode: "contain",
        dataUrl: meta.dataUrl,
        hasAlpha: meta.hasAlpha
      };
      updateSlotEdits(safeIdx, { imgEdits: [...imgEdits, newImg] });
      pushToast(lang === "zh" ? "已插入图片到当前页" : "Inserted image onto page", "success");
    } catch (err: any) {
      pushToast(err?.message || "Image load failed", "error");
    }
  };

  const patchSelectedEdit = (patch: Partial<TextEditItem>) => {
    if (!selectedEdit) return;
    const next = edits.map((e) => (e.id === selectedEdit.id ? { ...e, ...patch } : e));
    updateSlotEdits(safeIdx, { edits: next });
  };

  const handleExportEdited = async () => {
    setExporting(true);
    try {
      const mergedBytes = await buildWorkspacePdfBytes();
      const outDoc = await PDFLib.PDFDocument.load(mergedBytes, { ignoreEncryption: true });
      const font = await outDoc.embedFont(PDFLib.StandardFonts.Helvetica);

      for (let i = 0; i < pages.length; i++) {
        const s = pages[i];
        const pg = outDoc.getPage(i);
        const { width, height } = pg.getSize();
        const crop = { x: 0, y: 0, width, height };

        if (s.imgEdits?.length && ShibaImageEdit?.applySlotImageEditsToPdfPage) {
          await ShibaImageEdit.applySlotImageEditsToPdfPage(
            outDoc,
            pg,
            s,
            crop,
            0,
            (_c: any, _r: number, r: any) => ({
              x: r.u * width,
              y: (1 - r.v - r.vh) * height,
              w: r.uw * width,
              h: r.vh * height
            }),
            (hex: string) => {
              const h = (hex || "#ffffff").replace("#", "");
              return {
                r: parseInt(h.slice(0, 2) || "ff", 16) / 255,
                g: parseInt(h.slice(2, 4) || "ff", 16) / 255,
                b: parseInt(h.slice(4, 6) || "ff", 16) / 255
              };
            }
          );
        }

        (s.edits || []).forEach((ed: TextEditItem) => {
          if (ed.maskBg && ed.origRect) {
            pg.drawRectangle({
              x: ed.origRect.u * width,
              y: (1 - ed.origRect.v - ed.origRect.vh) * height,
              width: ed.origRect.uw * width,
              height: ed.origRect.vh * height,
              color: PDFLib.rgb(1, 1, 1)
            });
          }
          if (ed.text) {
            try {
              pg.drawText(ed.text, {
                x: ed.u * width,
                y: (1 - ed.v) * height - (ed.fontPt || 14),
                size: ed.fontPt || 14,
                font,
                color: PDFLib.rgb(0.1, 0.1, 0.1)
              });
            } catch {
              // Non-WinAnsi CJK fallback handled in raster/font-embedding path
            }
          }
        });
      }

      const bytes = await outDoc.save({ useObjectStreams: true });
      const stem = (sourceDocs.get(docOrder[0])?.name || "ShibaPDF").replace(/\.pdf$/i, "");
      await saveBlobToDisk(
        new Blob([bytes as unknown as BlobPart], { type: "application/pdf" }),
        `${stem}_edited.pdf`
      );
      pushToast(lang === "zh" ? "已导出编辑后的 PDF" : "Exported edited PDF", "success");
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
          <button type="button" className="ghost-btn" onClick={handleAddText}>
            <Type size={14} />
            <span>{t("addTextBtn")}</span>
          </button>
          <button type="button" className="ghost-btn" onClick={handleAddImage}>
            <ImagePlus size={14} />
            <span>{t("addImgBtn")}</span>
          </button>
          <span style={{ fontSize: 12, opacity: 0.7 }}>
            P{safeIdx + 1} / {pages.length} · {textSpans.length} {lang === "zh" ? "处原位文字" : "text spans"}
          </span>
          <button
            type="button"
            className="ghost-btn"
            disabled={safeIdx <= 0}
            onClick={() => setSlotIdx((i) => Math.max(0, i - 1))}
          >
            ←
          </button>
          <button
            type="button"
            className="ghost-btn"
            disabled={safeIdx >= pages.length - 1}
            onClick={() => setSlotIdx((i) => Math.min(pages.length - 1, i + 1))}
          >
            →
          </button>
        </div>

        <div className="strip-right">
          <button type="button" className="primary-btn" disabled={exporting} onClick={handleExportEdited}>
            <Download size={14} />
            <span>{lang === "zh" ? "导出编辑结果" : "Export Edited PDF"}</span>
          </button>
        </div>
      </header>

      <div style={{ flex: 1, display: "flex", minHeight: 0, overflow: "hidden" }}>
        <div className="stage-viewport" style={{ flex: 1, overflow: "auto", padding: 24, display: "grid", placeItems: "center" }}>
          <div style={{ position: "relative", display: "inline-block" }}>
            <canvas
              ref={canvasRef}
              style={{
                maxWidth: "100%",
                maxHeight: "76vh",
                width: "auto",
                height: "auto",
                borderRadius: 6,
                boxShadow: "0 10px 30px rgba(0,0,0,0.16)",
                background: "#fff"
              }}
            />
          </div>
        </div>

        <aside
          style={{
            width: 300,
            flex: "0 0 300px",
            borderLeft: "1px solid var(--border)",
            padding: 16,
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: 12
          }}
        >
          <div style={{ fontWeight: 600, fontSize: 13 }}>
            {lang === "zh" ? `本页编辑项 (${edits.length + imgEdits.length})` : `Page Edits (${edits.length + imgEdits.length})`}
          </div>

          {edits.map((ed) => (
            <div
              key={ed.id}
              onClick={() => setSelectedEditId(ed.id)}
              style={{
                padding: 10,
                borderRadius: 8,
                border: ed.id === selectedEditId ? "1.5px solid var(--accent, #2563eb)" : "1px solid var(--border)",
                background: "var(--surface)",
                cursor: "pointer",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                fontSize: 12
              }}
            >
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 200 }}>
                {ed.text || "(empty)"}
              </span>
              <button
                type="button"
                className="ghost-btn icon-only-btn"
                style={{ width: 22, height: 22 }}
                onClick={(ev) => {
                  ev.stopPropagation();
                  updateSlotEdits(safeIdx, { edits: edits.filter((x) => x.id !== ed.id) });
                  if (selectedEditId === ed.id) setSelectedEditId(null);
                }}
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}

          {selectedEdit && (
            <div
              style={{
                padding: 12,
                borderRadius: 10,
                border: "1px solid var(--border)",
                background: "var(--surface)",
                display: "flex",
                flexDirection: "column",
                gap: 10,
                fontSize: 12
              }}
            >
              <textarea
                rows={3}
                value={selectedEdit.text}
                onChange={(e) => patchSelectedEdit({ text: e.target.value })}
                style={{ width: "100%", borderRadius: 6, padding: 6, fontSize: 12 }}
              />
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <span>{lang === "zh" ? "字号" : "Size"}</span>
                <input
                  type="number"
                  min={8}
                  max={72}
                  value={selectedEdit.fontPt}
                  onChange={(e) => patchSelectedEdit({ fontPt: Number(e.target.value) || 14 })}
                  style={{ width: 58, height: 26, borderRadius: 6, padding: "0 6px" }}
                />
                <input
                  type="color"
                  value={selectedEdit.color}
                  onChange={(e) => patchSelectedEdit({ color: e.target.value })}
                />
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <label style={{ flex: 1 }}>
                  X ({Math.round(selectedEdit.u * 100)}%)
                  <input
                    type="range"
                    min={0}
                    max={0.95}
                    step={0.01}
                    value={selectedEdit.u}
                    onChange={(e) => patchSelectedEdit({ u: parseFloat(e.target.value) })}
                    style={{ width: "100%" }}
                  />
                </label>
                <label style={{ flex: 1 }}>
                  Y ({Math.round(selectedEdit.v * 100)}%)
                  <input
                    type="range"
                    min={0}
                    max={0.95}
                    step={0.01}
                    value={selectedEdit.v}
                    onChange={(e) => patchSelectedEdit({ v: parseFloat(e.target.value) })}
                    style={{ width: "100%" }}
                  />
                </label>
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
