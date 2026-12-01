import React, { useEffect, useRef, useState } from "react";
import { BookOpen, BookOpenCheck, Check, Images, Info, Minimize2, XCircle } from "lucide-react";
import { ShibaConvert } from "@/core/engines";
import { saveBlobToDisk } from "@/platform/files";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";

interface PresetCardOption<T extends string | number> {
  id: T;
  dpi: string;
  title: string;
  sub: string;
  rec?: boolean;
}

function DpiPresetGrid<T extends string | number>({
  ariaLabel,
  recLabel,
  value,
  options,
  onChange
}: {
  ariaLabel: string;
  recLabel: string;
  value: T;
  options: readonly PresetCardOption<T>[];
  onChange: (val: T) => void;
}) {
  return (
    <div className="comp-preset-grid" role="radiogroup" aria-label={ariaLabel}>
      {options.map((item) => {
        const active = value === item.id;
        return (
          <button
            key={String(item.id)}
            type="button"
            role="radio"
            aria-checked={active}
            className={`comp-preset-card${active ? " active" : ""}`}
            onClick={() => onChange(item.id)}
          >
            <div className="comp-card-top">
              <span className="comp-card-title">{item.title}</span>
              <span className="comp-card-top-right">
                {item.rec && <span className="comp-rec-pill">{recLabel}</span>}
                <span className="comp-card-check" aria-hidden="true">
                  {active && <Check size={12} strokeWidth={2.5} />}
                </span>
              </span>
            </div>

            <div className="comp-dpi-row">
              <span className="comp-dpi-num">{item.dpi}</span>
              <span className="comp-dpi-unit">DPI</span>
            </div>

            <div className="comp-card-sub">{item.sub}</div>
          </button>
        );
      })}
    </div>
  );
}

export function ConvertView() {
  const {
    convertSub,
    lang,
    defaultCompressPreset,
    defaultExportImgFormat,
    defaultExportImgDpi,
    pushToast,
    t,
    openFlipbook,
    setInfoModalOpen,
    setRightStatus
  } = useUiStore();
  const { sourceDocs, docOrder, pages, buildWorkspacePdfBytes } = useWorkspaceStore();

  // Compress state
  const [preset, setPreset] = useState<"high" | "balanced" | "max">(() => defaultCompressPreset);
  const [preserveVectors, setPreserveVectors] = useState(true);
  const [lastRatioMsg, setLastRatioMsg] = useState<string | null>(null);

  // Image export state
  const [imgFormat, setImgFormat] = useState<"png" | "jpg">(() => defaultExportImgFormat);
  const [imgDpi, setImgDpi] = useState<number>(() => defaultExportImgDpi);
  const [onlySelected, setOnlySelected] = useState(false);

  // Image-only PDF state
  const [lockDpi, setLockDpi] = useState<number>(220);

  useEffect(() => {
    setPreset(defaultCompressPreset);
  }, [defaultCompressPreset]);

  useEffect(() => {
    setImgFormat(defaultExportImgFormat);
  }, [defaultExportImgFormat]);

  useEffect(() => {
    setImgDpi(defaultExportImgDpi);
  }, [defaultExportImgDpi]);

  const [progress, setProgress] = useState<{ cur: number; total: number } | null>(null);
  const cancelRef = useRef(false);

  const stem = (sourceDocs.get(docOrder[0])?.name || "ShibaPDF").replace(/\.pdf$/i, "");
  const selectedSlots = pages.filter((p) => p.selected);

  useEffect(() => {
    const modeTitle =
      convertSub === "compress"
        ? t("navSubCompress")
        : convertSub === "img"
          ? t("navSubExportImg")
          : t("navSubImgPdf");
    const detail =
      convertSub === "imgpdf"
        ? t("stImgPdfMsg", { dpi: lockDpi })
        : progress
          ? `${modeTitle} (${progress.cur}/${progress.total})...`
          : lastRatioMsg || `${modeTitle} · ${pages.length}P`;
    setRightStatus({
      badge: modeTitle,
      badgeKind: progress ? "busy" : "default",
      main: detail,
      meta: `${docOrder.length} PDF · ${pages.length}P`
    });
  }, [convertSub, lockDpi, progress, lastRatioMsg, pages.length, docOrder.length, t, setRightStatus]);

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
        0.92,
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

  const modeHeaderTitle =
    convertSub === "compress"
      ? t("navSubCompress")
      : convertSub === "img"
        ? t("navSubExportImg")
        : t("navSubImgPdf");

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
      <header className="top-action-strip">
        <div className="strip-left" style={{ gap: 8 }}>
          <span style={{ fontWeight: 600, fontSize: 13 }}>{modeHeaderTitle}</span>
          <span
            id="dimSummaryText"
            className="dim-summary-txt"
            style={{ cursor: "pointer" }}
            title="Ctrl+D"
            onClick={() => setInfoModalOpen(true)}
          >
            {pages.length} {lang === "zh" ? "页" : "page(s)"}
          </span>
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
        </div>
      </header>

      <div className="stage-viewport">
        <div id="convertViewPanel" className="convert-panel compress-wide">
          {convertSub === "compress" && (
            <div id="panelCompress" className="comp-stack">
              <div className="comp-header">
                <h3>{t("compTitle")}</h3>
                <p>{t("compDesc")}</p>
              </div>

              <DpiPresetGrid
                ariaLabel={t("compTitle")}
                recLabel={lang === "zh" ? "推荐" : "Best"}
                value={preset}
                onChange={setPreset}
                options={[
                  {
                    id: "high",
                    dpi: "220",
                    title: lang === "zh" ? "轻度压缩" : "Light",
                    sub: lang === "zh" ? "印刷清晰 · 优先保真" : "Print crisp · high fidelity"
                  },
                  {
                    id: "balanced",
                    dpi: "150",
                    title: lang === "zh" ? "推荐压缩" : "Balanced",
                    sub: lang === "zh" ? "办公阅览 · 体积均衡" : "Office reading · best balance",
                    rec: true
                  },
                  {
                    id: "max",
                    dpi: "100",
                    title: lang === "zh" ? "极限瘦身" : "Compact",
                    sub: lang === "zh" ? "微信 / 邮件极速传输" : "Instant chat & email share"
                  }
                ]}
              />

              <label className="comp-option-card">
                <span className="comp-option-copy">
                  <span className="comp-option-title">
                    {lang === "zh" ? "优先保留矢量文字清晰度" : "Preserve crisp vector text clarity"}
                  </span>
                  <span className="comp-option-sub">
                    {lang === "zh"
                      ? "仅对内嵌大图按目标 DPI 重编码；若文件以复杂扫描图层为主可关闭以整页极限压缩"
                      : "Downsamples embedded bitmaps only; disable to rasterize whole pages for maximum reduction"}
                  </span>
                </span>
                <span className="switch-ctrl">
                  <input
                    id="compKeepVecCheck"
                    type="checkbox"
                    checked={preserveVectors}
                    onChange={(e) => setPreserveVectors(e.target.checked)}
                  />
                  <span className="switch-track" />
                </span>
              </label>

              {lastRatioMsg && (
                <div id="compResultBox" className="result-banner">
                  {lastRatioMsg}
                </div>
              )}

              <button
                id="runCompressBtn"
                className="primary-btn comp-run-btn"
                type="button"
                disabled={Boolean(progress)}
                onClick={runCompress}
              >
                <Minimize2 size={15} />
                <span>{t("compRunBtn")}</span>
              </button>
            </div>
          )}

          {convertSub === "img" && (
            <div id="panelExportImg" className="comp-stack">
              <div className="comp-header">
                <h3>{t("imgExportTitle")}</h3>
                <p>{t("imgExportDesc")}</p>
              </div>

              <DpiPresetGrid
                ariaLabel={t("imgExportTitle")}
                recLabel={lang === "zh" ? "推荐" : "Best"}
                value={imgDpi}
                onChange={setImgDpi}
                options={[
                  {
                    id: 150,
                    dpi: "150",
                    title: lang === "zh" ? "标准高清" : "Standard",
                    sub: lang === "zh" ? "屏幕阅览 · 体积小巧" : "Screen preview · compact"
                  },
                  {
                    id: 300,
                    dpi: "300",
                    title: lang === "zh" ? "印刷级高清" : "Print HD",
                    sub: lang === "zh" ? "画册展示 · 细节锐利" : "Crisp print & presentation",
                    rec: true
                  },
                  {
                    id: 600,
                    dpi: "600",
                    title: lang === "zh" ? "超清原画" : "Ultra HD",
                    sub: lang === "zh" ? "大幅面海报 · 极致精度" : "Large-format · ultra sharp"
                  }
                ]}
              />

              <div className="comp-option-card static">
                <div className="comp-option-copy">
                  <span className="comp-option-title">{t("imgFormatLabel")}</span>
                  <span className="comp-option-sub">
                    {lang === "zh"
                      ? "PNG 保留无损文字锐度，JPG 适合网络传播与节省空间"
                      : "PNG preserves lossless text clarity; JPG produces smaller files"}
                  </span>
                </div>
                <div className="soft-pills" style={{ flexShrink: 0 }}>
                  <button
                    type="button"
                    className={`soft-pill img-fmt-chip${imgFormat === "png" ? " active" : ""}`}
                    onClick={() => setImgFormat("png")}
                  >
                    {lang === "zh" ? "PNG (无损)" : "PNG (Lossless)"}
                  </button>
                  <button
                    type="button"
                    className={`soft-pill img-fmt-chip${imgFormat === "jpg" ? " active" : ""}`}
                    onClick={() => setImgFormat("jpg")}
                  >
                    {lang === "zh" ? "JPG (体积小)" : "JPG (Compact)"}
                  </button>
                </div>
              </div>

              <div className="comp-option-card static">
                <div className="comp-option-copy">
                  <span className="comp-option-title">{lang === "zh" ? "导出页面范围" : "Page Scope"}</span>
                  <span className="comp-option-sub">
                    {lang === "zh"
                      ? "支持导出整本或仅导出「页面管理」中已勾选的页面（多页自动打包 ZIP）"
                      : "Export all pages or only checked pages from Organize (multi-page zips automatically)"}
                  </span>
                </div>
                <div className="soft-pills" style={{ flexShrink: 0 }}>
                  <button
                    id="imgScopeAllBtn"
                    className={`soft-pill${!onlySelected ? " active" : ""}`}
                    type="button"
                    onClick={() => setOnlySelected(false)}
                  >
                    {lang === "zh" ? `全部 (${pages.length}P)` : `All (${pages.length}P)`}
                  </button>
                  <button
                    id="imgScopeSelBtn"
                    className={`soft-pill${onlySelected ? " active" : ""}`}
                    disabled={selectedSlots.length === 0}
                    type="button"
                    onClick={() => setOnlySelected(true)}
                  >
                    {lang === "zh" ? `已选 (${selectedSlots.length}P)` : `Selected (${selectedSlots.length}P)`}
                  </button>
                </div>
              </div>

              <button
                id="runExportImgBtn"
                className="primary-btn comp-run-btn"
                type="button"
                disabled={Boolean(progress)}
                onClick={runImageExport}
              >
                <Images size={15} />
                <span>{t("imgRunBtn")}</span>
              </button>
            </div>
          )}

          {convertSub === "imgpdf" && (
            <div id="panelImgPdf" className="comp-stack">
              <div className="comp-header">
                <h3>{t("imgPdfTitle")}</h3>
                <p>{t("imgPdfDesc")}</p>
              </div>

              <DpiPresetGrid
                ariaLabel={t("imgPdfTitle")}
                recLabel={lang === "zh" ? "推荐" : "Best"}
                value={lockDpi}
                onChange={setLockDpi}
                options={[
                  {
                    id: 150,
                    dpi: "150",
                    title: lang === "zh" ? "轻巧阅览" : "Compact",
                    sub: lang === "zh" ? "合同传阅 · 快速发送" : "Fast sharing · compact size"
                  },
                  {
                    id: 220,
                    dpi: "220",
                    title: lang === "zh" ? "推荐清晰" : "Balanced",
                    sub: lang === "zh" ? "文字锐利 · 防复制首选" : "Sharp text · best balance",
                    rec: true
                  },
                  {
                    id: 300,
                    dpi: "300",
                    title: lang === "zh" ? "高清归档" : "Print HD",
                    sub: lang === "zh" ? "印刷交付 · 锁死字体防变体" : "Print-ready · locked fonts"
                  }
                ]}
              />

              <div className="comp-option-card static">
                <div className="comp-option-copy">
                  <span className="comp-option-title">
                    {lang === "zh" ? "全页栅格化 · 不可编辑锁死字体" : "Full-Page Rasterization · Font & Copy Lock"}
                  </span>
                  <span className="comp-option-sub">
                    {lang === "zh"
                      ? `输出共 ${pages.length} 页纯图像 PDF，彻底避免跨设备缺字乱码与文字被二次复制篡改`
                      : `Outputs ${pages.length} image-only page(s), preventing font substitution and text copying`}
                  </span>
                </div>
                <span className="comp-rec-pill" style={{ flexShrink: 0 }}>
                  {pages.length}P
                </span>
              </div>

              <button
                id="runImgPdfBtn"
                className="primary-btn comp-run-btn"
                type="button"
                disabled={Boolean(progress)}
                onClick={runImageOnlyPdf}
              >
                <BookOpenCheck size={15} />
                <span>{t("imgPdfRunBtn")}</span>
              </button>
            </div>
          )}

          {progress && (
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <div style={{ flex: 1, height: 8, borderRadius: 99, background: "var(--bg-rail)", overflow: "hidden" }}>
                <div
                  style={{
                    width: `${Math.round((progress.cur / Math.max(1, progress.total)) * 100)}%`,
                    height: "100%",
                    background: "var(--accent)",
                    transition: "width 120ms ease"
                  }}
                />
              </div>
              <span style={{ fontSize: 12, minWidth: 52, fontVariantNumeric: "tabular-nums" }}>
                {progress.cur}/{progress.total}
              </span>
              <button
                type="button"
                className="ghost-btn"
                style={{ height: 26, padding: "0 8px", fontSize: 12 }}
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
    </div>
  );
}
