import React, { useEffect } from "react";
import { BookOpen, Upload } from "lucide-react";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import { openFilesWithPicker } from "@/platform/files";
import { WorkbenchLayout } from "@/components/WorkbenchLayout";
import { ToastContainer } from "@/components/ToastContainer";
import { PdfInfoModal } from "@/components/PdfInfoModal";
import { OrganizeTopStrip, OrganizeView } from "@/features/pages/OrganizeView";
import { ContentEditView } from "@/features/pages/ContentEditView";
import { AnnotateBoardView } from "@/features/pages/AnnotateBoardView";
import { PrepressView } from "@/features/prepress/PrepressView";
import { Flipbook3DModal } from "@/features/prepress/Flipbook3DModal";
import { PreflightView } from "@/features/preflight/PreflightView";
import { ConvertView } from "@/features/convert/ConvertView";
import { MergeView } from "@/features/merge/MergeView";

function EmptyDropState() {
  const { t, lang, setRightStatus } = useUiStore();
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
    if (files.length) await loadPdfFiles(files);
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

export function App() {
  const { pillar, pagesSub, setInfoModalOpen, infoModalOpen, openFlipbook } = useUiStore();
  const { pages, restoreFromStorage, undo, redo } = useWorkspaceStore();

  useEffect(() => {
    void restoreFromStorage();
  }, [restoreFromStorage]);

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
      } else if (ev.key === "Escape" && infoModalOpen) {
        setInfoModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [undo, redo, pages.length, infoModalOpen, setInfoModalOpen, openFlipbook]);

  const hasPages = pages.length > 0;
  const isOrganize = pillar === "pages" && pagesSub === "organize";

  const renderContent = () => {
    if (pillar === "merge") return <MergeView />;
    if (!hasPages) return <EmptyDropState />;
    if (pillar === "pages") {
      if (pagesSub === "text") return <ContentEditView />;
      if (pagesSub === "annotate") return <AnnotateBoardView />;
      return <OrganizeView />;
    }
    if (pillar === "prepress") return <PrepressView />;
    if (pillar === "preflight") return <PreflightView />;
    return <ConvertView />;
  };

  return (
    <>
      <WorkbenchLayout topStrip={hasPages && isOrganize ? <OrganizeTopStrip /> : undefined}>
        {renderContent()}
      </WorkbenchLayout>
      <PdfInfoModal />
      <Flipbook3DModal />
      <ToastContainer />
    </>
  );
}
