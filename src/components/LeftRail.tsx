import React, { useEffect, useState } from "react";
import {
  BookOpen,
  ChevronDown,
  Combine,
  Contrast,
  FileLock2,
  FileText,
  Grid2x2,
  HardDriveDownload,
  Images,
  Info,
  Languages,
  Layers,
  LayoutGrid,
  List,
  Maximize2,
  Minimize2,
  Moon,
  PenLine,
  PencilRuler,
  Plus,
  RefreshCw,
  Scissors,
  Settings,
  ShieldCheck,
  Sparkles,
  SquarePen,
  Sun,
  Trash2,
  Upload,
  Wrench
} from "lucide-react";
import { useUiStore, type Theme } from "@/store/useUiStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import { useMergeStore } from "@/store/useMergeStore";
import { buildAggregatedPreflightItems } from "@/core/preflight-audit";
import { isTauriDesktop, openFilesWithPicker } from "@/platform/files";
import { checkDesktopUpdate, type AvailableDesktopUpdate } from "@/platform/updater";
import { BrandLogo } from "./BrandLogo";

export function LeftRail() {
  const {
    lang,
    theme,
    pillar,
    openGroups,
    pagesSub,
    prepressSub,
    convertSub,
    navSubLayout,
    mobileRailOpen,
    t,
    toggleLang,
    setTheme,
    toggleGroup,
    setPillar,
    setPagesSub,
    setPrepressSub,
    setConvertSub,
    setNavSubLayout,
    setInfoModalOpen,
    setShellModalOpen,
    setSettingsModalOpen,
    autoCheckUpdate,
    pushToast
  } = useUiStore();

  const { docOrder, sourceDocs, pages, loadPdfFiles, removeDoc, clearAll } = useWorkspaceStore();
  const mergeCount = useMergeStore((s) => s.items.length);

  const preflightBadge = React.useMemo(() => {
    if (!pages.length || !docOrder.length) return { visible: false, count: 0, status: "ok" as "ok" | "warn" | "err" };
    const items = buildAggregatedPreflightItems(docOrder, sourceDocs, pages, t);
    const errCount = items.filter((i) => i.status === "err").length;
    const warnCount = items.filter((i) => i.status === "warn").length;
    const count = errCount + warnCount;
    return {
      visible: true,
      count,
      status: (count === 0 ? "ok" : errCount > 0 ? "err" : "warn") as "ok" | "warn" | "err"
    };
  }, [pages, docOrder, sourceDocs, t]);
  const [availUpdate, setAvailUpdate] = useState<AvailableDesktopUpdate | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updatePct, setUpdatePct] = useState<number | null>(null);
  const inDesktop = isTauriDesktop();

  useEffect(() => {
    if (!inDesktop || !autoCheckUpdate) return;
    const timer = setTimeout(() => {
      void checkDesktopUpdate()
        .then((u) => {
          if (u) setAvailUpdate(u);
        })
        .catch(() => {});
    }, 3000);
    return () => clearTimeout(timer);
  }, [inDesktop, autoCheckUpdate]);

  const handleManualCheckUpdate = async () => {
    if (!inDesktop || checkingUpdate) return;
    setCheckingUpdate(true);
    try {
      const u = await checkDesktopUpdate();
      if (u) {
        setAvailUpdate(u);
        pushToast(
          lang === "zh" ? `发现新版本 v${u.version}` : `New version v${u.version} available`,
          "info"
        );
      } else {
        pushToast(lang === "zh" ? "当前已是最新版本" : "You are on the latest version", "success");
      }
    } catch (err: any) {
      pushToast(
        (lang === "zh" ? "检查更新失败：" : "Update check failed: ") + (err?.message || String(err)),
        "warn"
      );
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (!availUpdate || updatePct !== null) return;
    setUpdatePct(0);
    try {
      await availUpdate.installAndRelaunch((pct) => setUpdatePct(pct));
    } catch (err: any) {
      setUpdatePct(null);
      pushToast(
        (lang === "zh" ? "更新安装失败：" : "Update failed: ") + (err?.message || String(err)),
        "error"
      );
    }
  };

  const handleOpenFiles = async () => {
    const files = await openFilesWithPicker(".pdf,application/pdf", true);
    if (files.length) await loadPdfFiles(files);
  };

  return (
    <aside id="leftRail" className={`left-rail${mobileRailOpen ? " mobile-open" : ""}`}>
      <header className="rail-header">
        <div className="brand-mark">
          <BrandLogo size={20} />
          <span>ShibaPDF</span>
        </div>
        <div className="header-mini-btns">
          <div
            className="theme-segmented"
            role="radiogroup"
            aria-label={lang === "zh" ? "切换主题风格" : "Theme Mode"}
          >
            {(
              [
                {
                  id: "dark",
                  icon: <Moon size={12} />,
                  title: lang === "zh" ? "深邃暗色 (Dark)" : "Dark Theme"
                },
                {
                  id: "light",
                  icon: <Sun size={12} />,
                  title: lang === "zh" ? "极简浅白 (Light)" : "Light Theme"
                },
                {
                  id: "paper",
                  icon: <BookOpen size={12} />,
                  title: lang === "zh" ? "温暖纸感 (Paper)" : "Paper Theme"
                }
              ] as { id: Theme; icon: React.ReactNode; title: string }[]
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={theme === item.id}
                className={`theme-seg-btn${theme === item.id ? " active" : ""}`}
                title={item.title}
                onClick={() => setTheme(item.id)}
              >
                {item.icon}
              </button>
            ))}
          </div>
          <button
            className="ghost-btn"
            style={{ padding: "0 6px", height: 26 }}
            type="button"
            title={lang === "zh" ? "切换语言" : "Switch Language"}
            onClick={toggleLang}
          >
            <Languages size={13} />
            <span>{lang === "zh" ? "EN" : "中"}</span>
          </button>
        </div>
      </header>

      <nav className={`rail-tools${navSubLayout === "grid" ? " sub-grid-view" : ""}`} aria-label="PDF Studio Navigation">
        <div className="rail-tools-head">
          <span className="rail-tools-label">{lang === "zh" ? "功能视图" : "Menu Layout"}</span>
          <div
            className="rail-view-toggle"
            role="radiogroup"
            aria-label={lang === "zh" ? "二级菜单布局" : "Submenu Layout"}
          >
            <button
              type="button"
              role="radio"
              aria-checked={navSubLayout === "list"}
              className={`rail-view-btn${navSubLayout === "list" ? " active" : ""}`}
              title={lang === "zh" ? "列表视图" : "List view"}
              onClick={() => setNavSubLayout("list")}
            >
              <List size={12} />
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={navSubLayout === "grid"}
              className={`rail-view-btn${navSubLayout === "grid" ? " active" : ""}`}
              title={lang === "zh" ? "卡片视图 (一行两个)" : "Card view (2 per row)"}
              onClick={() => setNavSubLayout("grid")}
            >
              <LayoutGrid size={12} />
            </button>
          </div>
        </div>

        {/* Pillar 0: Reader Mode */}
        <button
          id="navReadBtn"
          className={`big-tool-btn${pillar === "read" ? " active" : ""}`}
          type="button"
          onClick={() => setPillar("read")}
        >
          <span className="tool-icon-box">
            <BookOpen size={16} />
          </span>
          <span className="tool-btn-copy">
            <span className="tool-btn-title-row">
              <span className="tool-btn-title">{t("pillarRead")}</span>
            </span>
            <span className="tool-btn-desc">{t("pillarReadSub")}</span>
          </span>
        </button>

        {/* Group 1: Pages & Edit */}
        <div className={`rail-group${openGroups.pages ? " open" : ""}`}>
          <button
            className={`big-tool-btn${pillar === "pages" ? " active" : ""}`}
            type="button"
            onClick={() => toggleGroup("pages")}
          >
            <span className="tool-icon-box">
              <SquarePen size={16} />
            </span>
            <span className="tool-btn-copy">
              <span className="tool-btn-title-row">
                <span className="tool-btn-title">{t("pillarPages")}</span>
                <span className="group-chevron">
                  <ChevronDown size={14} />
                </span>
              </span>
              <span className="tool-btn-desc">{t("pillarPagesSub")}</span>
            </span>
          </button>
          <div className="rail-sub-list">
            <button
              className={`rail-sub-btn${pillar === "pages" && pagesSub === "organize" ? " active" : ""}`}
              type="button"
              onClick={() => setPagesSub("organize")}
            >
              <LayoutGrid size={14} />
              <span>{t("navSubOrg")}</span>
            </button>
            <button
              className={`rail-sub-btn${pillar === "pages" && pagesSub === "text" ? " active" : ""}`}
              type="button"
              onClick={() => setPagesSub("text")}
            >
              <PenLine size={14} />
              <span>{t("navSubEdit")}</span>
            </button>
            <button
              className={`rail-sub-btn${pillar === "pages" && pagesSub === "annotate" ? " active" : ""}`}
              type="button"
              onClick={() => setPagesSub("annotate")}
            >
              <PencilRuler size={14} />
              <span>{t("navSubAnnotate")}</span>
            </button>
          </div>
        </div>

        {/* Pillar: Merge PDF (Standalone) */}
        <button
          id="navMergeBtn"
          className={`big-tool-btn${pillar === "merge" ? " active" : ""}`}
          type="button"
          onClick={() => setPillar("merge")}
        >
          <span className="tool-icon-box">
            <Combine size={16} />
          </span>
          <span className="tool-btn-copy">
            <span className="tool-btn-title-row">
              <span className="tool-btn-title">{t("pillarMerge")}</span>
              {mergeCount > 0 && <span className="status-pill ok">{mergeCount}</span>}
            </span>
            <span className="tool-btn-desc">{t("pillarMergeSub")}</span>
          </span>
        </button>

        {/* Group 2: Prepress & Impose */}
        <div className={`rail-group${openGroups.prepress ? " open" : ""}`}>
          <button
            className={`big-tool-btn${pillar === "prepress" ? " active" : ""}`}
            type="button"
            onClick={() => toggleGroup("prepress")}
          >
            <span className="tool-icon-box">
              <Layers size={16} />
            </span>
            <span className="tool-btn-copy">
              <span className="tool-btn-title-row">
                <span className="tool-btn-title">{t("pillarPrepress")}</span>
                <span className="group-chevron">
                  <ChevronDown size={14} />
                </span>
              </span>
              <span className="tool-btn-desc">{t("pillarPrepressSub")}</span>
            </span>
          </button>
          <div className="rail-sub-list">
            <button
              className={`rail-sub-btn${pillar === "prepress" && prepressSub === "impose" ? " active" : ""}`}
              type="button"
              onClick={() => setPrepressSub("impose")}
            >
              <Grid2x2 size={14} />
              <span>{t("navSubImpose")}</span>
            </button>
            <button
              className={`rail-sub-btn${pillar === "prepress" && prepressSub === "split" ? " active" : ""}`}
              type="button"
              onClick={() => setPrepressSub("split")}
            >
              <Scissors size={14} />
              <span>{t("navSubSplit")}</span>
            </button>
            <button
              className={`rail-sub-btn${pillar === "prepress" && prepressSub === "bleed" ? " active" : ""}`}
              type="button"
              onClick={() => setPrepressSub("bleed")}
            >
              <Maximize2 size={14} />
              <span>{t("navSubBleed")}</span>
            </button>
            <button
              className={`rail-sub-btn${pillar === "prepress" && prepressSub === "k100" ? " active" : ""}`}
              type="button"
              onClick={() => setPrepressSub("k100")}
            >
              <Contrast size={14} />
              <span>{t("navSubK100")}</span>
            </button>
          </div>
        </div>

        {/* Pillar 3: Preflight */}
        <button
          className={`big-tool-btn${pillar === "preflight" ? " active" : ""}`}
          type="button"
          onClick={() => setPillar("preflight")}
        >
          <span className="tool-icon-box">
            <ShieldCheck size={16} />
          </span>
          <span className="tool-btn-copy">
            <span className="tool-btn-title-row">
              <span className="tool-btn-title">{t("pillarPreflight")}</span>
              {preflightBadge.visible && (
                <span className={`status-pill ${preflightBadge.status}`}>
                  {preflightBadge.count === 0 ? "✓" : preflightBadge.count}
                </span>
              )}
            </span>
            <span className="tool-btn-desc">{t("pillarPreflightSub")}</span>
          </span>
        </button>

        {/* Group 4: Convert & Compress */}
        <div className={`rail-group${openGroups.convert ? " open" : ""}`}>
          <button
            className={`big-tool-btn${pillar === "convert" ? " active" : ""}`}
            type="button"
            onClick={() => toggleGroup("convert")}
          >
            <span className="tool-icon-box">
              <Sparkles size={16} />
            </span>
            <span className="tool-btn-copy">
              <span className="tool-btn-title-row">
                <span className="tool-btn-title">{t("pillarConvert")}</span>
                <span className="group-chevron">
                  <ChevronDown size={14} />
                </span>
              </span>
              <span className="tool-btn-desc">{t("pillarConvertSub")}</span>
            </span>
          </button>
          <div className="rail-sub-list">
            <button
              className={`rail-sub-btn${pillar === "convert" && convertSub === "compress" ? " active" : ""}`}
              type="button"
              onClick={() => setConvertSub("compress")}
            >
              <Minimize2 size={14} />
              <span>{t("navSubCompress")}</span>
            </button>
            <button
              className={`rail-sub-btn${pillar === "convert" && convertSub === "img" ? " active" : ""}`}
              type="button"
              onClick={() => setConvertSub("img")}
            >
              <Images size={14} />
              <span>{t("navSubExportImg")}</span>
            </button>
            <button
              className={`rail-sub-btn${pillar === "convert" && convertSub === "imgpdf" ? " active" : ""}`}
              type="button"
              onClick={() => setConvertSub("imgpdf")}
            >
              <FileLock2 size={14} />
              <span>{t("navSubImgPdf")}</span>
            </button>
          </div>
        </div>
      </nav>

      <div className="rail-footer">
        {docOrder.length > 0 && (
          <div className="rail-files-box">
            <div className="rail-files-head">
              <span>{t("secFiles")}</span>
              <div style={{ display: "flex", gap: 4 }}>
                <button
                  className="ghost-btn"
                  style={{ height: 24, padding: "0 6px", fontSize: 12 }}
                  type="button"
                  title="Ctrl+D"
                  onClick={() => setInfoModalOpen(true)}
                >
                  <Info size={12} />
                  <span>{t("docInfoShort")}</span>
                </button>
                <button
                  className="ghost-btn"
                  style={{ height: 24, padding: "0 6px", fontSize: 12 }}
                  type="button"
                  onClick={handleOpenFiles}
                >
                  <Plus size={12} />
                  <span>{t("addBtn")}</span>
                </button>
                <button
                  className="ghost-btn"
                  style={{ height: 24, padding: "0 6px", fontSize: 12 }}
                  type="button"
                  onClick={clearAll}
                >
                  <span>{t("clearAll")}</span>
                </button>
              </div>
            </div>
            <div className="rail-file-list">
              {docOrder.map((docId) => {
                const doc = sourceDocs.get(docId);
                if (!doc) return null;
                return (
                  <div key={docId} className="file-row">
                    <div className="file-row-left" title={doc.name}>
                      <FileText size={13} />
                      <span className="file-row-name">{doc.name}</span>
                      <span style={{ fontSize: 12, opacity: 0.65, flexShrink: 0 }}>{doc.origPages.length}P</span>
                    </div>
                    <button
                      type="button"
                      className="del-icon-btn"
                      title="Remove"
                      onClick={() => removeDoc(docId)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <button className="rail-soft-btn" type="button" onClick={handleOpenFiles}>
          <Upload size={14} />
          <span>{t("addPdfBtn")}</span>
        </button>

        <button
          id="openSettingsBtn"
          className="rail-soft-btn"
          type="button"
          title="Ctrl+,"
          onClick={() => setSettingsModalOpen(true)}
        >
          <Settings size={14} />
          <span>{t("settingsBtn")}</span>
          <kbd className="rail-shortcut-hint">Ctrl+,</kbd>
        </button>

        {inDesktop ? (
          <>
            <button className="rail-soft-btn" type="button" onClick={() => setShellModalOpen(true)}>
              <Wrench size={14} />
              <span>{t("shellIntegrationBtn")}</span>
            </button>
            {availUpdate ? (
              <button
                className="primary-btn"
                type="button"
                disabled={updatePct !== null}
                onClick={handleInstallUpdate}
                style={{ width: "100%", justifyContent: "center" }}
              >
                <RefreshCw size={14} />
                <span>
                  {updatePct !== null
                    ? lang === "zh"
                      ? `正在更新 ${updatePct}%...`
                      : `Updating ${updatePct}%...`
                    : lang === "zh"
                      ? `更新至 v${availUpdate.version}`
                      : `Update to v${availUpdate.version}`}
                </span>
              </button>
            ) : (
              <button
                className="rail-soft-btn"
                type="button"
                disabled={checkingUpdate}
                onClick={handleManualCheckUpdate}
              >
                <RefreshCw size={14} />
                <span>
                  {checkingUpdate
                    ? lang === "zh"
                      ? "检查更新中..."
                      : "Checking..."
                    : lang === "zh"
                      ? "检查桌面版更新"
                      : "Check for Updates"}
                </span>
              </button>
            )}
          </>
        ) : (
          <a
            className="rail-soft-btn"
            href="./ShibaPDF_Offline_Studio.html"
            download="ShibaPDF_Offline_Studio.html"
            style={{ textDecoration: "none" }}
          >
            <HardDriveDownload size={14} />
            <span>{t("downloadOfflineBtn")}</span>
          </a>
        )}
      </div>

      <footer className="left-status-bar">
        <a
          className="status-author-link"
          href="https://github.com/Wonvy/ShibaPDF"
          target="_blank"
          rel="noopener noreferrer"
          title="GitHub · Wonvy/ShibaPDF"
        >
          <span>Wonvy</span>
          <span className="version-pill">v{__APP_VERSION__}</span>
        </a>
        <span className="left-status-info">
          <span className="status-dot" />
          <span>
            {pages.length > 0
              ? `${docOrder.length} PDF · ${pages.length}P`
              : t("stLeftIdle")}
          </span>
        </span>
      </footer>
    </aside>
  );
}
