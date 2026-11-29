import React, { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Crosshair, ShieldAlert, ShieldCheck, Wrench, XCircle } from "lucide-react";
import { PDFLib } from "@/core/pdf-runtime";
import { ShibaPrepress } from "@/core/engines";
import { saveBlobToDisk } from "@/platform/files";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";

interface SpotlightLoc {
  slotIdx: number;
  u: number;
  v: number;
  uw: number;
  vh: number;
  kind: string;
  label: string;
}

interface AuditItem {
  id: string;
  title: string;
  detail: string;
  status: "ok" | "warn" | "err";
  locs: SpotlightLoc[];
  canFixK100?: boolean;
}

export function PreflightView() {
  const { lang, pushToast, t } = useUiStore();
  const { docOrder, sourceDocs, pages, getSlotPreviewCanvas, buildWorkspacePdfBytes } = useWorkspaceStore();
  const [focusSlotIdx, setFocusSlotIdx] = useState<number>(0);
  const [activeLocs, setActiveLocs] = useState<SpotlightLoc[]>([]);
  const [stepCursor, setStepCursor] = useState<number>(-1);
  const [fixing, setFixing] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const auditItems = useMemo<AuditItem[]>(() => {
    const items: AuditItem[] = [];
    if (!docOrder.length) return items;

    const nonK100Locs: SpotlightLoc[] = [];
    const lowDpiLocs: SpotlightLoc[] = [];
    const rgbLocs: SpotlightLoc[] = [];
    const unembFonts: string[] = [];
    let smaskTotal = 0;
    let gradTotal = 0;
    let hasBleed = false;
    let anyEncrypted = false;
    let totalSingleEquiv = 0;

    docOrder.forEach((docId) => {
      const doc = sourceDocs.get(docId);
      const pf = doc?.preflight;
      if (!pf) return;
      if (pf.hasBleedBox || pf.matchedBleed > 0) hasBleed = true;
      if (pf.isEncrypted) anyEncrypted = true;
      smaskTotal += pf.smaskCount || 0;
      gradTotal += pf.gradientCount || 0;
      totalSingleEquiv += pf.singleEquivPages || doc.origPages.length;

      const mapZeroIdx = (origZeroIdx: number) => {
        const hit = pages.findIndex((s) => s.docId === docId && s.origIdx === origZeroIdx);
        return hit >= 0 ? hit : -1;
      };

      (pf.nonK100Locs || []).forEach((loc: any) => {
        const sIdx = mapZeroIdx(loc.pageIdx ?? 0);
        if (sIdx >= 0) {
          nonK100Locs.push({
            slotIdx: sIdx,
            u: loc.u ?? 0.05,
            v: loc.v ?? 0.05,
            uw: loc.uw ?? 0.9,
            vh: loc.vh ?? 0.9,
            kind: "nonK100",
            label: lang === "zh" ? "四色黑文字" : "4-Color Rich Black"
          });
        }
      });

      (pf.lowDpiLocs || []).forEach((loc: any) => {
        const sIdx = mapZeroIdx(loc.pageIdx ?? 0);
        if (sIdx >= 0) {
          lowDpiLocs.push({
            slotIdx: sIdx,
            u: loc.u ?? 0.05,
            v: loc.v ?? 0.05,
            uw: loc.uw ?? 0.4,
            vh: loc.vh ?? 0.4,
            kind: "lowDpi",
            label: `${Math.round(loc.dpi || 0)} DPI`
          });
        }
      });

      (pf.rgbImgLocs || []).forEach((loc: any) => {
        const sIdx = mapZeroIdx(loc.pageIdx ?? 0);
        if (sIdx >= 0) {
          rgbLocs.push({
            slotIdx: sIdx,
            u: loc.u ?? 0.05,
            v: loc.v ?? 0.05,
            uw: loc.uw ?? 0.4,
            vh: loc.vh ?? 0.4,
            kind: "rgbImg",
            label: "RGB Image"
          });
        }
      });

      (pf.fontDetails || []).forEach((f: any) => {
        if (!f.embedded && !unembFonts.includes(f.name)) unembFonts.push(f.name);
      });
    });

    items.push({
      id: "k100",
      title: lang === "zh" ? "四色黑文字检测 (K100)" : "4-Color Rich Black Text",
      detail: nonK100Locs.length
        ? lang === "zh"
          ? `检出 ${nonK100Locs.length} 处非纯黑文字区域，点击可高亮定位`
          : `Found ${nonK100Locs.length} rich black text spot(s) — click to spotlight`
        : lang === "zh"
          ? "未检出异常四色黑文字"
          : "No problematic 4-color rich black text found",
      status: nonK100Locs.length ? "warn" : "ok",
      locs: nonK100Locs,
      canFixK100: nonK100Locs.length > 0
    });

    items.push({
      id: "bleed",
      title: lang === "zh" ? "出血位检测 (BleedBox)" : "Bleed Margins",
      detail: hasBleed
        ? lang === "zh"
          ? "文档包含标准出血位或 BleedBox 定义"
          : "BleedBox or standard bleed margin detected"
        : lang === "zh"
          ? "未检测到 BleedBox，满版印刷建议预留 3mm 出血"
          : "No BleedBox detected; 3mm bleed recommended for full-bleed print",
      status: hasBleed ? "ok" : "warn",
      locs: []
    });

    items.push({
      id: "fonts",
      title: lang === "zh" ? "字体嵌入检查" : "Font Embedding",
      detail: unembFonts.length
        ? lang === "zh"
          ? `有 ${unembFonts.length} 个字体未嵌入（${unembFonts.slice(0, 3).join(", ")}）`
          : `${unembFonts.length} unembedded font(s): ${unembFonts.slice(0, 3).join(", ")}`
        : lang === "zh"
          ? "所有字体均已嵌入或已转曲"
          : "All fonts are embedded or outlined",
      status: unembFonts.length ? "err" : "ok",
      locs: []
    });

    items.push({
      id: "dpi",
      title: lang === "zh" ? "图片有效印刷精度 (DPI)" : "Effective Image DPI",
      detail: lowDpiLocs.length
        ? lang === "zh"
          ? `检出 ${lowDpiLocs.length} 处低于 250 DPI 的位图，点击定位高亮`
          : `${lowDpiLocs.length} low-DPI bitmap(s) (<250 DPI) — click to spotlight`
        : lang === "zh"
          ? "图片有效分辨率满足印刷要求"
          : "Placed image resolutions meet print standards",
      status: lowDpiLocs.length ? "warn" : "ok",
      locs: lowDpiLocs
    });

    items.push({
      id: "colorspace",
      title: lang === "zh" ? "色彩空间 (RGB / CMYK)" : "Color Space (RGB / CMYK)",
      detail: rgbLocs.length
        ? lang === "zh"
          ? `检出 ${rgbLocs.length} 处 RGB 图像，胶印制版建议关注色差`
          : `${rgbLocs.length} RGB image(s) detected`
        : lang === "zh"
          ? "未检出 RGB 位图，色彩空间整洁"
          : "No RGB bitmaps detected",
      status: rgbLocs.length ? "warn" : "ok",
      locs: rgbLocs
    });

    items.push({
      id: "transparency",
      title: lang === "zh" ? "透明度与渐变" : "Transparency & Gradients",
      detail:
        smaskTotal + gradTotal > 0
          ? lang === "zh"
            ? `包含 ${smaskTotal} 处透明遮罩、${gradTotal} 处矢量渐变（印前将无损保留）`
            : `${smaskTotal} soft masks & ${gradTotal} gradients (preserved losslessly)`
          : lang === "zh"
            ? "无复杂透明度叠印风险"
            : "No complex transparency layers detected",
      status: "ok",
      locs: []
    });

    const is4p = totalSingleEquiv > 0 && totalSingleEquiv % 4 === 0;
    items.push({
      id: "booklet4p",
      title: lang === "zh" ? "骑马钉 4P 倍数检查" : "4P Booklet Multiple",
      detail: is4p
        ? lang === "zh"
          ? `等效 ${totalSingleEquiv}P，正好为 4 的倍数`
          : `${totalSingleEquiv}P total — exact multiple of 4`
        : lang === "zh"
          ? `等效 ${totalSingleEquiv}P，骑马钉拼版将自动补齐空白页至 ${Math.ceil(totalSingleEquiv / 4) * 4}P`
          : `${totalSingleEquiv}P total — saddle-stitch auto-pads to ${Math.ceil(totalSingleEquiv / 4) * 4}P`,
      status: is4p ? "ok" : "warn",
      locs: []
    });

    items.push({
      id: "security",
      title: lang === "zh" ? "PDF 加密与权限" : "Encryption & Security",
      detail: anyEncrypted
        ? lang === "zh"
          ? "检测到文档加密标志，已自动兼容读取"
          : "Encrypted flag detected; handled safely"
        : lang === "zh"
          ? "无加密限制，可直接印刷输出"
          : "Unencrypted and print-ready",
      status: anyEncrypted ? "warn" : "ok",
      locs: []
    });

    return items;
  }, [docOrder, sourceDocs, pages, lang]);

  const allFlatLocs = useMemo(() => auditItems.flatMap((i) => i.locs), [auditItems]);

  const jumpToLoc = (loc: SpotlightLoc, allGroupLocs?: SpotlightLoc[]) => {
    setFocusSlotIdx(loc.slotIdx);
    const samePage = (allGroupLocs || [loc]).filter((x) => x.slotIdx === loc.slotIdx);
    setActiveLocs(samePage);
  };

  const stepIssue = (delta: number) => {
    if (!allFlatLocs.length) return;
    const next = (stepCursor + delta + allFlatLocs.length) % allFlatLocs.length;
    setStepCursor(next);
    jumpToLoc(allFlatLocs[next], [allFlatLocs[next]]);
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const cv = await getSlotPreviewCanvas(focusSlotIdx);
      if (cancelled || !cv || !canvasRef.current) return;
      const dst = canvasRef.current;
      dst.width = cv.width;
      dst.height = cv.height;
      const ctx = dst.getContext("2d");
      if (ctx) ctx.drawImage(cv, 0, 0);
    })();
    return () => {
      cancelled = true;
    };
  }, [focusSlotIdx, pages, getSlotPreviewCanvas]);

  const handleOneClickK100 = async () => {
    setFixing(true);
    try {
      const merged = await buildWorkspacePdfBytes();
      const pdfDoc = await PDFLib.PDFDocument.load(merged, { ignoreEncryption: true });
      ShibaPrepress.applyPureBlackK100ToDoc(pdfDoc);
      const outBytes = await pdfDoc.save({ useObjectStreams: true });
      const stem = (sourceDocs.get(docOrder[0])?.name || "ShibaPDF").replace(/\.pdf$/i, "");
      await saveBlobToDisk(
        new Blob([outBytes as unknown as BlobPart], { type: "application/pdf" }),
        `${stem}_K100.pdf`
      );
      pushToast(lang === "zh" ? "已生成纯黑 K100 PDF" : "Exported Pure K100 PDF", "success");
    } catch (err: any) {
      pushToast(t("errExportPdf") + (err?.message || String(err)), "error");
    } finally {
      setFixing(false);
    }
  };

  const okCount = auditItems.filter((i) => i.status === "ok").length;
  const warnCount = auditItems.filter((i) => i.status === "warn").length;
  const errCount = auditItems.filter((i) => i.status === "err").length;

  return (
    <div style={{ flex: 1, display: "flex", minHeight: 0, overflow: "hidden" }}>
      <div
        style={{
          width: 390,
          flex: "0 0 390px",
          borderRight: "1px solid var(--border)",
          overflowY: "auto",
          padding: 16,
          display: "flex",
          flexDirection: "column",
          gap: 12
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
            {errCount > 0 ? <ShieldAlert size={18} color="#e03e3e" /> : <ShieldCheck size={18} color="#16a34a" />}
            <span>{t("pillarPreflight")}</span>
          </div>
          <div style={{ display: "flex", gap: 6, fontSize: 11 }}>
            <span style={{ color: "#16a34a", fontWeight: 600 }}>✓ {okCount}</span>
            <span style={{ color: "#d97706", fontWeight: 600 }}>⚠ {warnCount}</span>
            <span style={{ color: "#e03e3e", fontWeight: 600 }}>✕ {errCount}</span>
          </div>
        </div>

        {allFlatLocs.length > 0 && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, fontSize: 12 }}>
            <span>
              {lang === "zh" ? `共 ${allFlatLocs.length} 处可定位问题` : `${allFlatLocs.length} locatable issue(s)`}
            </span>
            <div style={{ display: "flex", gap: 4 }}>
              <button type="button" className="ghost-btn" style={{ height: 26 }} onClick={() => stepIssue(-1)}>
                {lang === "zh" ? "上一处" : "Prev"}
              </button>
              <button type="button" className="ghost-btn" style={{ height: 26 }} onClick={() => stepIssue(1)}>
                {lang === "zh" ? "下一处" : "Next"}
              </button>
            </div>
          </div>
        )}

        {auditItems.map((it) => {
          const uniquePages = Array.from(new Set(it.locs.map((l) => l.slotIdx)));
          return (
            <div
              key={it.id}
              style={{
                padding: 12,
                borderRadius: 10,
                border: "1px solid var(--border)",
                background: "var(--surface)",
                display: "flex",
                flexDirection: "column",
                gap: 6
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600 }}>
                {it.status === "ok" ? (
                  <CheckCircle2 size={15} color="#16a34a" />
                ) : it.status === "err" ? (
                  <XCircle size={15} color="#e03e3e" />
                ) : (
                  <AlertTriangle size={15} color="#d97706" />
                )}
                <span>{it.title}</span>
              </div>
              <div style={{ fontSize: 12, opacity: 0.78, lineHeight: 1.5 }}>{it.detail}</div>
              {(uniquePages.length > 0 || it.canFixK100) && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 2 }}>
                  {uniquePages.slice(0, 8).map((sIdx) => (
                    <button
                      key={sIdx}
                      type="button"
                      className="ghost-btn"
                      style={{ height: 24, padding: "0 8px", fontSize: 11 }}
                      onClick={() => {
                        const first = it.locs.find((l) => l.slotIdx === sIdx);
                        if (first) jumpToLoc(first, it.locs);
                      }}
                    >
                      <Crosshair size={11} />
                      <span>P{sIdx + 1}</span>
                    </button>
                  ))}
                  {it.canFixK100 && (
                    <button
                      type="button"
                      className="primary-btn"
                      style={{ height: 24, padding: "0 10px", fontSize: 11 }}
                      disabled={fixing}
                      onClick={handleOneClickK100}
                    >
                      <Wrench size={11} />
                      <span>{lang === "zh" ? "一键转纯黑 K100" : "Fix Pure K100"}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div
        className="stage-viewport"
        style={{ flex: 1, overflow: "auto", padding: 24, display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
          <button
            type="button"
            className="ghost-btn"
            disabled={focusSlotIdx <= 0}
            onClick={() => {
              setFocusSlotIdx((i) => Math.max(0, i - 1));
              setActiveLocs([]);
            }}
          >
            ←
          </button>
          <span>
            P{focusSlotIdx + 1} / {pages.length}
          </span>
          <button
            type="button"
            className="ghost-btn"
            disabled={focusSlotIdx >= pages.length - 1}
            onClick={() => {
              setFocusSlotIdx((i) => Math.min(pages.length - 1, i + 1));
              setActiveLocs([]);
            }}
          >
            →
          </button>
        </div>

        <div style={{ position: "relative", display: "inline-block", maxWidth: "100%" }}>
          <canvas
            ref={canvasRef}
            style={{
              maxWidth: "100%",
              maxHeight: "78vh",
              width: "auto",
              height: "auto",
              display: "block",
              borderRadius: 6,
              boxShadow: "0 10px 30px rgba(0,0,0,0.18)",
              background: "#ffffff"
            }}
          />

          {/* Pulsing Red Spotlight Overlays */}
          {activeLocs
            .filter((l) => l.slotIdx === focusSlotIdx)
            .map((loc, idx) => (
              <div
                key={idx}
                className="pf-highlight-box"
                style={{
                  position: "absolute",
                  left: `${loc.u * 100}%`,
                  top: `${loc.v * 100}%`,
                  width: `${Math.max(2, loc.uw * 100)}%`,
                  height: `${Math.max(2, loc.vh * 100)}%`,
                  border: "2.5px solid #e03e3e",
                  background: "rgba(224, 62, 62, 0.16)",
                  borderRadius: 4,
                  boxShadow: "0 0 0 4px rgba(224,62,62,0.22)",
                  pointerEvents: "none"
                }}
              >
                <span
                  style={{
                    position: "absolute",
                    top: -20,
                    left: 0,
                    background: "#e03e3e",
                    color: "#fff",
                    fontSize: 10,
                    fontWeight: 600,
                    padding: "1px 6px",
                    borderRadius: 4,
                    whiteSpace: "nowrap"
                  }}
                >
                  {loc.label}
                </span>
              </div>
            ))}
        </div>
      </div>
    </div>
  );
}
