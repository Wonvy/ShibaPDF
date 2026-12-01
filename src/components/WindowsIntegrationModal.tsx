import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle2, ExternalLink, RefreshCw, ShieldAlert, Wrench, X } from "lucide-react";
import {
  getWindowsShellStatus,
  isTauriDesktop,
  openWindowsDefaultApps,
  repairWindowsShellIntegration,
  type WindowsShellStatus
} from "@/platform/files";
import { useUiStore } from "@/store/useUiStore";

export function WindowsIntegrationModal() {
  const { shellModalOpen, setShellModalOpen, lang, t, pushToast } = useUiStore();
  const [status, setStatus] = useState<WindowsShellStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (!isTauriDesktop()) return;
    const res = await getWindowsShellStatus();
    if (res) setStatus(res);
  }, []);

  useEffect(() => {
    if (shellModalOpen) {
      void refresh();
    }
  }, [shellModalOpen, refresh]);

  if (!shellModalOpen) return null;

  const handleRepair = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const next = await repairWindowsShellIntegration(true);
      if (next) setStatus(next);
      pushToast(
        lang === "zh"
          ? "已刷新 Windows PDF 缩略图与「打开方式」注册（如桌面未立即刷新可按 F5）"
          : "Refreshed Windows PDF thumbnail & Open With registration",
        "success"
      );
    } catch (err: any) {
      pushToast((lang === "zh" ? "修复失败：" : "Repair failed: ") + (err?.message || String(err)), "error");
    } finally {
      setBusy(false);
    }
  };

  const handleOpenDefaultApps = async () => {
    try {
      await openWindowsDefaultApps();
    } catch (err: any) {
      pushToast(err?.message || String(err), "warn");
    }
  };

  const thumbOk = Boolean(status?.thumbComRegistered && status?.activeThumbHandler);

  return (
    <div
      className="info-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) setShellModalOpen(false);
      }}
    >
      <div
        className="info-modal-card"
        style={{ maxWidth: 520 }}
        role="dialog"
        aria-modal="true"
        aria-label={t("shellModalTitle")}
      >
        <header className="info-modal-header">
          <strong>{t("shellModalTitle")}</strong>
          <button type="button" className="ghost-btn icon-only-btn" onClick={() => setShellModalOpen(false)}>
            <X size={15} />
          </button>
        </header>

        <div className="shell-modal-body">
          {!status?.supported ? (
            <p className="shell-muted-note">
              {lang === "zh"
                ? "此设置仅适用于 Windows 桌面端（用于注册资源管理器 PDF 缩略图预览与系统「打开方式」）。"
                : "This panel applies to the Windows desktop app (Explorer PDF thumbnails & Open With integration)."}
            </p>
          ) : (
            <>
              <div className="shell-status-card">
                <div className="shell-status-head">
                  <span className="shell-status-title">{t("shellThumbTitle")}</span>
                  <span className={`status-pill ${thumbOk ? "ok" : "warn"}`}>
                    {thumbOk ? (
                      <>
                        <CheckCircle2 size={12} />
                        <span>{lang === "zh" ? "已启用" : "Active"}</span>
                      </>
                    ) : (
                      <>
                        <ShieldAlert size={12} />
                        <span>{lang === "zh" ? "待修复" : "Needs Repair"}</span>
                      </>
                    )}
                  </span>
                </div>
                <p className="shell-status-desc">
                  {status.thumbDllPresent
                    ? status.activeThumbHandlerName || status.activeThumbHandler
                      ? lang === "zh"
                        ? `当前缩略图引擎：${status.activeThumbHandlerName || status.activeThumbHandler}`
                        : `Active handler: ${status.activeThumbHandlerName || status.activeThumbHandler}`
                      : lang === "zh"
                        ? "未检测到有效的 PDF 缩略图提供程序，点击下方按钮即可启用 ShibaPDF 原生缩略图。"
                        : "No active PDF thumbnail handler detected. Click Repair below to enable ShibaPDF thumbnails."
                    : lang === "zh"
                      ? "未在程序目录找到 shibapdf_thumb.dll（开发模式请先运行 npm run build:win-thumb）。"
                      : "shibapdf_thumb.dll not found next to executable."}
                </p>
              </div>

              <div className="shell-status-card">
                <div className="shell-status-head">
                  <span className="shell-status-title">{t("shellOpenWithTitle")}</span>
                  <span className={`status-pill ${status.openWithRegistered ? "ok" : "warn"}`}>
                    {status.openWithRegistered
                      ? lang === "zh"
                        ? "已加入可选列表"
                        : "Registered"
                      : lang === "zh"
                        ? "未注册"
                        : "Missing"}
                  </span>
                </div>
                <p className="shell-status-desc">
                  {lang === "zh"
                    ? "ShibaPDF 不会强行接管您的默认 PDF 软件；右键 PDF 文件 →「打开方式」即可选择 ShibaPDF，打开后自动进入阅读模式。"
                    : "ShibaPDF never hijacks your default PDF viewer. Right-click any PDF → Open With → ShibaPDF to launch directly in Reader Mode."}
                </p>
              </div>

              <div className="shell-status-card">
                <div className="shell-status-head">
                  <span className="shell-status-title">{t("shellDefaultAppTitle")}</span>
                  <span className="status-pill">
                    {status.isDefaultPdfApp
                      ? "ShibaPDF"
                      : status.defaultProgId || (lang === "zh" ? "未指定" : "Unset")}
                  </span>
                </div>
                <p className="shell-status-desc">
                  {lang === "zh"
                    ? "如需将双击 PDF 设为默认使用 ShibaPDF 打开，可在 Windows「默认应用」中选择 ShibaPDF。"
                    : "To make ShibaPDF your default PDF reader on double-click, choose ShibaPDF in Windows Default Apps."}
                </p>
              </div>

              <div className="shell-actions-row">
                <button type="button" className="primary-btn" disabled={busy} onClick={() => void handleRepair()}>
                  {busy ? <RefreshCw size={14} className="spin" /> : <Wrench size={14} />}
                  <span>{t("shellRepairBtn")}</span>
                </button>
                <button type="button" className="ghost-btn" onClick={() => void handleOpenDefaultApps()}>
                  <ExternalLink size={14} />
                  <span>{t("shellOpenDefaultAppsBtn")}</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
