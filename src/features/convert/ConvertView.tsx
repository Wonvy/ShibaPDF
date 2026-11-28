import React, { useRef, useState } from "react";
import { Download, FileLock2, Images, Minimize2, XCircle } from "lucide-react";
import { ShibaConvert } from "@/core/engines";
import { saveBlobToDisk } from "@/platform/files";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";

export function ConvertView() {
  const { convertSub, lang, pushToast, t } = useUiStore();
  const { sourceDocs, docOrder, pages, buildWorkspacePdfBytes } = useWorkspaceStore();

  // Compress state
  const [preset, setPreset] = useState<"high" | "balanced" | "max">("balanced");
  const [preserveVectors, setPreserveVectors] = useState(true);
  const [lastRatioMsg, setLastRatioMsg] = useState<string | null>(null);

  // Image export state
  const [imgFormat, setImgFormat] = useState<"png" | "jpg">("png");
  const [imgDpi, setImgDpi] = useState<number>(300);
  const [onlySelected, setOnlySelected] = useState(false);

  // Image-only PDF state
  const [lockDpi, setLockDpi] = useState<number>(200);
  const [lockQuality, setLockQuality] = useState<number>(0.84);

  const [progress, setProgress] = useState<{ cur: number; total: number } | null>(null);
  const cancelRef = useRef(false);

  const stem = (sourceDocs.get(docOrder[0])?.name || "ShibaPDF").replace(/\.pdf$/i, "");
  const selectedSlots = pages.filter((p) => p.selected);

  const runCompress = async () => {
    cancelRef.current = false;
    setLastRatioMsg(null);
    setProgress({ cur: 0, total: pages.length });
    try {
      const prepared = await buildWorkspacePdfBytes();
      const outBytes = await ShibaConvert.compressPreparedPdfBytes(
        prepared,
        sourceDocs,
        pages,
        preset,
        preserveVectors,
        (cur: number, total: number) => {
          if (cancelRef.current) throw new Error("__CANCELLED__");
          setProgress({ cur, total });
        }
      );
      const savedPct = Math.max(0, Math.round((1 - outBytes.length / Math.max(1, prepared.length)) * 100));
      setLastRatioMsg(
        `${(prepared.length / 1024).toFixed(0)} KB → ${(outBytes.length / 1024).toFixed(0)} KB (-${savedPct}%)`
      );
      await saveBlobToDisk(
        new Blob([outBytes as unknown as BlobPart], { type: "application/pdf" }),
        `${stem}_compressed_${preset}.pdf`
      );
      pushToast(lang === "zh" ? `压缩完成（减小 ${savedPct}%）` : `Compressed (-${savedPct}%)`, "success");
    } catch (err: any) {
      if (err?.message === "__CANCELLED__") {
        pushToast(lang === "zh" ? "已取消压缩" : "Compression cancelled", "info");
      } else {
        pushToast(t("errExportPdf") + (err?.message || String(err)), "error");
      }
    } finally {
      setProgress(null);
    }
  };

  const runImageExport = async () => {
    const targetSlots = onlySelected && selectedSlots.length ? selectedSlots : pages;
    if (!targetSlots.length) return;
    cancelRef.current = false;
    setProgress({ cur: 0, total: targetSlots.length });
    try {
      const res = await ShibaConvert.exportSlotsAsImages(
        sourceDocs,
        targetSlots,
        stem,
        imgFormat,
        imgDpi,
        (cur: number, total: number) => {
          if (cancelRef.current) throw new Error("__CANCELLED__");
          setProgress({ cur, total });
        }
      );
      await saveBlobToDisk(res.blob, res.filename);
      pushToast(lang === "zh" ? `已导出 ${res.filename}` : `Exported ${res.filename}`, "success");
    } catch (err: any) {
      if (err?.message === "__CANCELLED__") {
        pushToast(lang === "zh" ? "已取消导出" : "Export cancelled", "info");
      } else {
        pushToast(t("errExportPdf") + (err?.message || String(err)), "error");
      }
    } finally {
      setProgress(null);
    }
  };

  const runImageOnlyPdf = async () => {
    cancelRef.current = false;
    setProgress({ cur: 0, total: pages.length });
    try {
      const bytes = await ShibaConvert.buildRasterizedPdfBytes(
        sourceDocs,
        pages,
        lockDpi,
        lockQuality,
        (cur: number, total: number) => {
          if (cancelRef.current) throw new Error("__CANCELLED__");
          setProgress({ cur, total });
        }
      );
      await saveBlobToDisk(
        new Blob([bytes as unknown as BlobPart], { type: "application/pdf" }),
        `${stem}_image_only_${lockDpi}dpi.pdf`
      );
      pushToast(lang === "zh" ? "已导出防复制图片版 PDF" : "Exported Image-Only PDF", "success");
    } catch (err: any) {
      if (err?.message === "__CANCELLED__") {
        pushToast(lang === "zh" ? "已取消生成" : "Cancelled", "info");
      } else {
        pushToast(t("errExportPdf") + (err?.message || String(err)), "error");
      }
    } finally {
      setProgress(null);
    }
  };

  return (
    <div style={{ flex: 1, overflow: "auto", display: "grid", placeItems: "center", padding: 28 }}>
      <div
        style={{
          maxWidth: 560,
          width: "100%",
          padding: 26,
          borderRadius: 16,
          border: "1px solid var(--border)",
          background: "var(--surface)",
          display: "flex",
          flexDirection: "column",
          gap: 18
        }}
      >
        {convertSub === "compress" && (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 17, fontWeight: 600 }}>
              <Minimize2 size={18} />
              <span>{t("navSubCompress")}</span>
            </div>

            <div className="soft-pills">
              {(["high", "balanced", "max"] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  className={`soft-pill${preset === p ? " active" : ""}`}
                  onClick={() => setPreset(p)}
                >
                  {p === "high"
                    ? lang === "zh"
                      ? "高清 (220 DPI)"
                      : "High (220 DPI)"
                    : p === "balanced"
                      ? lang === "zh"
                        ? "均衡 (150 DPI)"
                        : "Balanced (150 DPI)"
                      : lang === "zh"
                        ? "极限 (105 DPI)"
                        : "Max (105 DPI)"}
                </button>
              ))}
            </div>

            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={preserveVectors}
                onChange={(e) => setPreserveVectors(e.target.checked)}
              />
              <span>
                {lang === "zh"
                  ? "保留矢量文字与线条（仅压缩内嵌大图）"
                  : "Preserve crisp vector text (downsample embedded images only)"}
              </span>
            </label>

            {lastRatioMsg && (
              <div style={{ padding: "8px 12px", borderRadius: 8, background: "var(--bg)", fontSize: 13 }}>
                {lang === "zh" ? "压缩结果：" : "Result: "} <strong>{lastRatioMsg}</strong>
              </div>
            )}

            <button className="primary-btn" type="button" disabled={Boolean(progress)} onClick={runCompress}>
              <Download size={15} />
              <span>{lang === "zh" ? `压缩并下载 (${pages.length}P)` : `Compress & Download (${pages.length}P)`}</span>
            </button>
          </>
        )}

        {convertSub === "img" && (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 17, fontWeight: 600 }}>
              <Images size={18} />
              <span>{t("navSubExportImg")}</span>
            </div>

            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <div className="soft-pills">
                {(["png", "jpg"] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    className={`soft-pill${imgFormat === fmt ? " active" : ""}`}
                    onClick={() => setImgFormat(fmt)}
                  >
                    {fmt.toUpperCase()}
                  </button>
                ))}
              </div>
              <div className="soft-pills">
                {[150, 300, 600].map((dpi) => (
                  <button
                    key={dpi}
                    type="button"
                    className={`soft-pill${imgDpi === dpi ? " active" : ""}`}
                    onClick={() => setImgDpi(dpi)}
                  >
                    {dpi} DPI
                  </button>
                ))}
              </div>
            </div>

            {selectedSlots.length > 0 && (
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={onlySelected}
                  onChange={(e) => setOnlySelected(e.target.checked)}
                />
                <span>
                  {lang === "zh"
                    ? `仅导出已选中的 ${selectedSlots.length} 页`
                    : `Export selected ${selectedSlots.length} page(s) only`}
                </span>
              </label>
            )}

            <button className="primary-btn" type="button" disabled={Boolean(progress)} onClick={runImageExport}>
              <Download size={15} />
              <span>
                {lang === "zh"
                  ? `导出高清图片 (${onlySelected && selectedSlots.length ? selectedSlots.length : pages.length}P)`
                  : `Export Images (${onlySelected && selectedSlots.length ? selectedSlots.length : pages.length}P)`}
              </span>
            </button>
          </>
        )}

        {convertSub === "imgpdf" && (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 17, fontWeight: 600 }}>
              <FileLock2 size={18} />
              <span>{t("navSubImgPdf")}</span>
            </div>

            <div className="soft-pills">
              {[150, 200, 300].map((dpi) => (
                <button
                  key={dpi}
                  type="button"
                  className={`soft-pill${lockDpi === dpi ? " active" : ""}`}
                  onClick={() => setLockDpi(dpi)}
                >
                  {dpi} DPI
                </button>
              ))}
            </div>

            <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}>
              <span>{lang === "zh" ? "画质" : "Quality"}: {Math.round(lockQuality * 100)}%</span>
              <input
                type="range"
                min={0.5}
                max={0.95}
                step={0.05}
                value={lockQuality}
                onChange={(e) => setLockQuality(parseFloat(e.target.value))}
              />
            </label>

            <button className="primary-btn" type="button" disabled={Boolean(progress)} onClick={runImageOnlyPdf}>
              <Download size={15} />
              <span>{lang === "zh" ? `转为防复制图片版 PDF (${pages.length}P)` : `Export Image-Only PDF (${pages.length}P)`}</span>
            </button>
          </>
        )}

        {progress && (
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div style={{ flex: 1, height: 8, borderRadius: 99, background: "var(--bg)", overflow: "hidden" }}>
              <div
                style={{
                  width: `${Math.round((progress.cur / Math.max(1, progress.total)) * 100)}%`,
                  height: "100%",
                  background: "var(--accent, #2563eb)",
                  transition: "width 120ms ease"
                }}
              />
            </div>
            <span style={{ fontSize: 12, minWidth: 52 }}>
              {progress.cur}/{progress.total}
            </span>
            <button
              type="button"
              className="ghost-btn"
              style={{ height: 26, padding: "0 8px", fontSize: 11 }}
              onClick={() => {
                cancelRef.current = true;
              }}
            >
              <XCircle size={12} />
              <span>{lang === "zh" ? "取消" : "Cancel"}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
