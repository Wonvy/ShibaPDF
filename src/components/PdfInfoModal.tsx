import React, { useMemo, useState } from "react";
import { Copy, X } from "lucide-react";
import { ShibaPdfInfo } from "@/core/engines";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";

export function PdfInfoModal() {
  const { infoModalOpen, setInfoModalOpen, t, pushToast, lang } = useUiStore();
  const { sourceDocs, docOrder, pages } = useWorkspaceStore();
  const [tab, setTab] = useState<"meta" | "fonts">("meta");
  const [targetDocId, setTargetDocId] = useState<string>("__all__");

  const data = useMemo(() => {
    if (!infoModalOpen || !docOrder.length || !ShibaPdfInfo?.buildInspectData) return null;
    return ShibaPdfInfo.buildInspectData(targetDocId, sourceDocs, docOrder, pages, t);
  }, [infoModalOpen, targetDocId, sourceDocs, docOrder, pages, t]);

  if (!infoModalOpen || !data) return null;

  const handleCopyReport = async () => {
    try {
      const report = ShibaPdfInfo.formatPlainTextReport(data, t);
      await navigator.clipboard.writeText(report);
      pushToast(lang === "zh" ? "已复制文档体检报告" : "Copied document report", "success");
    } catch {
      pushToast(lang === "zh" ? "复制失败" : "Copy failed", "warn");
    }
  };

  return (
    <div
      className="info-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) setInfoModalOpen(false);
      }}
    >
      <div className="info-modal-card" role="dialog" aria-modal="true" aria-label={t("infoModalTitle")}>
        <header className="info-modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <strong>{t("infoModalTitle")}</strong>
            {docOrder.length > 1 && (
              <select
                value={targetDocId}
                onChange={(e) => setTargetDocId(e.target.value)}
                style={{
                  fontSize: 12,
                  padding: "4px 8px",
                  borderRadius: 7,
                  border: "none",
                  background: "var(--bg-rail)",
                  color: "var(--text-1)",
                  outline: "none"
                }}
              >
                <option value="__all__">{t("infoAllDocsOpt", { n: docOrder.length })}</option>
                {docOrder.map((id) => {
                  const d = sourceDocs.get(id);
                  return d ? (
                    <option key={id} value={id}>
                      {d.name}
                    </option>
                  ) : null;
                })}
              </select>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button type="button" className="ghost-btn" onClick={handleCopyReport}>
              <Copy size={13} />
              <span>{lang === "zh" ? "复制报告" : "Copy"}</span>
            </button>
            <button type="button" className="ghost-btn icon-only-btn" onClick={() => setInfoModalOpen(false)}>
              <X size={15} />
            </button>
          </div>
        </header>

        <div className="soft-pills" style={{ margin: "12px 18px 0" }}>
          <button
            type="button"
            className={`soft-pill${tab === "meta" ? " active" : ""}`}
            onClick={() => setTab("meta")}
          >
            {t("infoTabMeta")}
          </button>
          <button
            type="button"
            className={`soft-pill${tab === "fonts" ? " active" : ""}`}
            onClick={() => setTab("fonts")}
          >
            {t("infoTabFonts")} ({data.fonts.length})
          </button>
        </div>

        <div style={{ padding: 18, overflowY: "auto", maxHeight: "62vh" }}>
          {tab === "meta" ? (
            <div style={{ display: "grid", gridTemplateColumns: "140px 1fr", gap: "8px 12px", fontSize: 13 }}>
              <span style={{ opacity: 0.65 }}>{t("infoFileName")}</span>
              <span>{data.fileName}</span>
              <span style={{ opacity: 0.65 }}>{t("infoFileSize")}</span>
              <span>{data.fileSizeStr}</span>
              <span style={{ opacity: 0.65 }}>{t("infoPdfVer")}</span>
              <span>{data.pdfVerStr}</span>
              <span style={{ opacity: 0.65 }}>{t("infoPages")}</span>
              <span>{data.pagesStr}</span>
              <span style={{ opacity: 0.65 }}>{t("infoPageSize")}</span>
              <span>{data.sizeStr}</span>
              <span style={{ opacity: 0.65 }}>{t("infoBoxes")}</span>
              <span>{data.boxesStr}</span>
              <span style={{ opacity: 0.65 }}>{t("infoImagesSummary")}</span>
              <span>{data.imgStr}</span>
              <span style={{ opacity: 0.65 }}>{t("infoSecurity")}</span>
              <span>{data.isEncrypted ? t("infoSecLocked") : t("infoSecOpen")}</span>
              <span style={{ opacity: 0.65 }}>{t("infoCreator")}</span>
              <span>{data.creator || t("infoNone")}</span>
              <span style={{ opacity: 0.65 }}>{t("infoProducer")}</span>
              <span>{data.producer || t("infoNone")}</span>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
              {!data.fonts.length ? (
                <div style={{ opacity: 0.7 }}>{t("fontZeroBanner")}</div>
              ) : (
                data.fonts.map((f: any, idx: number) => (
                  <div
                    key={`${f.name}_${idx}`}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      padding: "8px 4px",
                      borderBottom: "1px solid var(--divider-whisper)"
                    }}
                  >
                    <div>
                      <strong>{f.name}</strong>
                      <span style={{ opacity: 0.65, marginLeft: 8 }}>
                        {f.fontType} · {f.encoding}
                      </span>
                    </div>
                    <span
                      style={{
                        color: f.embedded ? "#16a34a" : "#e03e3e",
                        fontWeight: 600
                      }}
                    >
                      {f.embedded ? (f.isSubset ? t("fontEmbSub") : t("fontEmbFull")) : t("fontNotEmb")}
                    </span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
