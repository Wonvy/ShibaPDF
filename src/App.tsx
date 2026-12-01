import React, { useEffect } from "react";
import { BookOpen, Upload } from "lucide-react";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore, type ExternalLoadState } from "@/store/useWorkspaceStore";
import { isTauriDesktop, listenOpenPdfFiles, openFilesWithPicker } from "@/platform/files";
import { BrandLogo } from "@/components/BrandLogo";
import { WorkbenchLayout } from "@/components/WorkbenchLayout";
import { ToastContainer } from "@/components/ToastContainer";
import { PdfInfoModal } from "@/components/PdfInfoModal";
import { SettingsModal } from "@/components/SettingsModal";
import { WindowsIntegrationModal } from "@/components/WindowsIntegrationModal";
import { ReaderView } from "@/features/read/ReaderView";
import { OrganizeTopStrip, OrganizeView } from "@/features/pages/OrganizeView";
import { ContentEditView } from "@/features/pages/ContentEditView";
import { AnnotateBoardView } from "@/features/pages/AnnotateBoardView";
import { PrepressView } from "@/features/prepress/PrepressView";
import { Flipbook3DModal } from "@/features/prepress/Flipbook3DModal";
import { PreflightView } from "@/features/preflight/PreflightView";
import { ConvertView } from "@/features/convert/ConvertView";
import { MergeView } from "@/features/merge/MergeView";

function EmptyDropState() {
  const { t, lang, pillar, setRightStatus } = useUiStore();
  const loadPdfFiles = useWorkspaceStore((s) => s.loadPdfFiles);

  useEffect(() => {
    setRightStatus({
      badge: lang === "zh" ? "就绪" : "Ready",
      badgeKind: "default",
      main:
        lang === "zh"
          ? "拖拽一个或多个 PDF 到此处 · 100% 本地处理"
          : "Drop one or more PDF files here · 100% local processing",
      meta: ""
    });
  }, [lang, setRightStatus]);

  const handleOpen = async () => {
    const files = await openFilesWithPicker(".pdf,application/pdf", true);
    if (files.length) await loadPdfFiles(files, { enterReadMode: pillar === "read" });
  };

  return (
    <div id="emptyStage" className="center-placeholder">
      <div id="dropzone" className="drop-surface" role="button" tabIndex={0} onClick={handleOpen}>
        <div className="drop-icon">
          <BookOpen size={30} />
        </div>
        <h2>{t("emptyHeading") || (lang === "zh" ? "打开或拖入 PDF 文件" : "Open or Drop PDF Files")}</h2>
        <p>
          {t("emptySub") ||
            (lang === "zh"
              ? "支持多 PDF 拖入合并、拼版印刷、印前检查高亮定位、原位改字、导图片与体积压缩"
              : "Merge PDFs, print imposition, preflight spotlight, in-place edit, image export & compression")}
        </p>
        <div className="drop-cta">
          <Upload size={16} />
          <span>{t("addPdfBtn")}</span>
        </div>
        <div className="empty-foot">
          {t("localFootnote") ||
            (lang === "zh"
              ? "100% 浏览器本地处理 · 支持 Ctrl + 滚轮丝滑缩放画布"
              : "100% local processing · Ctrl + Wheel to zoom canvas")}
        </div>
      </div>
    </div>
  );
}

function ExternalOpenLoadingOverlay({ progress }: { progress: ExternalLoadState }) {
  const { lang } = useUiStore();
  const displayName =
    progress.fileCount > 1
      ? `${progress.fileName} (+${progress.fileCount - 1})`
      : progress.fileName;

  return (
    <div
      className={`ext-loading-overlay${progress.fadingOut ? " fading-out" : ""}`}
      role="status"
      aria-live="polite"
      aria-label={lang === "zh" ? "正在加载 PDF 文档" : "Loading PDF document"}
    >
      <div className="ext-loading-card">
        <div className="ext-loading-logo">
          <BrandLogo size={34} />
        </div>
        <div className="ext-loading-name" title={displayName}>
          {displayName}
        </div>
        <div className="ext-loading-track">
          <div className="ext-loading-fill" style={{ width: `${progress.percent}%` }} />
        </div>
        <div className="ext-loading-meta">
          <span>{progress.stageText}</span>
          <span>{progress.percent}%</span>
        </div>
      </div>
    </div>
  );
}

export function App() {
  const {
    pillar,
    pagesSub,
    setInfoModalOpen,
    infoModalOpen,
    shellModalOpen,
    setShellModalOpen,
    settingsModalOpen,
    setSettingsModalOpen,
    syncSystemTheme,
    openFlipbook
  } = useUiStore();
  const {
    pages,
    docOrder,
    sourceDocs,
    bootRestored,
    externalLoading,
    restoreFromStorage,
    openPathsInReaderMode,
    undo,
    redo
  } = useWorkspaceStore();

  useEffect(() => {
    void restoreFromStorage();
  }, [restoreFromStorage]);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => syncSystemTheme();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, [syncSystemTheme]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void listenOpenPdfFiles((paths) => {
      if (!disposed && paths.length) {
        void openPathsInReaderMode(paths, { replace: false });
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [openPathsInReaderMode]);

  useEffect(() => {
    const firstDoc = docOrder.length ? sourceDocs.get(docOrder[0]) : null;
    const title = firstDoc
      ? `${firstDoc.name}${docOrder.length > 1 ? ` (+${docOrder.length - 1})` : ""} — ShibaPDF`
      : "ShibaPDF — PDF Studio";
    document.title = title;
    if (isTauriDesktop()) {
      void import("@tauri-apps/api/window")
        .then(({ getCurrentWindow }) => getCurrentWindow().setTitle(title))
        .catch(() => {});
    }
  }, [docOrder, sourceDocs]);

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "F5") {
        if (pages.length) {
          ev.preventDefault();
          openFlipbook();
        }
        return;
      }
      const target = ev.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      const mod = ev.ctrlKey || ev.metaKey;
      if (mod && ev.key.toLowerCase() === "z") {
        ev.preventDefault();
        if (ev.shiftKey) redo();
        else undo();
      } else if (mod && ev.key.toLowerCase() === "y") {
        ev.preventDefault();
        redo();
      } else if (mod && ev.key.toLowerCase() === "d") {
        if (pages.length) {
          ev.preventDefault();
          setInfoModalOpen(!infoModalOpen);
        }
      } else if (mod && ev.key === ",") {
        ev.preventDefault();
        setSettingsModalOpen(!settingsModalOpen);
      } else if (ev.key === "Escape") {
        if (settingsModalOpen) setSettingsModalOpen(false);
        else if (shellModalOpen) setShellModalOpen(false);
        else if (infoModalOpen) setInfoModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    undo,
    redo,
    pages.length,
    infoModalOpen,
    setInfoModalOpen,
    shellModalOpen,
    setShellModalOpen,
    settingsModalOpen,
    setSettingsModalOpen,
    openFlipbook
  ]);

  const hasPages = pages.length > 0;
  const isOrganize = pillar === "pages" && pagesSub === "organize";

  const renderContent = () => {
    if (pillar === "merge") return <MergeView />;
    if (!hasPages) return <EmptyDropState />;
    if (pillar === "read") return <ReaderView />;
    if (pillar === "pages") {
      if (pagesSub === "text") return <ContentEditView />;
      if (pagesSub === "annotate") return <AnnotateBoardView />;
      return <OrganizeView />;
    }
    if (pillar === "prepress") return <PrepressView />;
    if (pillar === "preflight") return <PreflightView />;
    return <ConvertView />;
  };

  if (!bootRestored && !externalLoading) {
    return (
      <>
        <div className="boot-blank-stage" />
        <ToastContainer />
      </>
    );
  }

  if (externalLoading && !externalLoading.readyToReveal) {
    return (
      <>
        <ExternalOpenLoadingOverlay progress={externalLoading} />
        <ToastContainer />
      </>
    );
  }

  return (
    <>
      <WorkbenchLayout topStrip={hasPages && isOrganize ? <OrganizeTopStrip /> : undefined}>
        {renderContent()}
      </WorkbenchLayout>
      {externalLoading && <ExternalOpenLoadingOverlay progress={externalLoading} />}
      <PdfInfoModal />
      <SettingsModal />
      <WindowsIntegrationModal />
      <Flipbook3DModal />
      <ToastContainer />
    </>
  );
}
