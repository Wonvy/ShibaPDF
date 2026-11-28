import React, { useEffect } from "react";
import { FileUp } from "lucide-react";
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
import { PreflightView } from "@/features/preflight/PreflightView";
import { ConvertView } from "@/features/convert/ConvertView";

function EmptyDropState() {
  const { t, lang } = useUiStore();
  const loadPdfFiles = useWorkspaceStore((s) => s.loadPdfFiles);

  const handleOpen = async () => {
    const files = await openFilesWithPicker(".pdf,application/pdf", true);
    if (files.length) await loadPdfFiles(files);
  };

  return (
    <div style={{ flex: 1, display: "grid", placeItems: "center", padding: 32 }}>
      <div
        onClick={handleOpen}
        style={{
          maxWidth: 520,
          width: "100%",
          padding: "44px 32px",
          borderRadius: 18,
          border: "1.5px dashed var(--border)",
          background: "var(--surface)",
          textAlign: "center",
          cursor: "pointer",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 14
        }}
      >
        <div
          style={{
            width: 52,
            height: 52,
            borderRadius: 14,
            background: "var(--bg)",
            display: "grid",
            placeItems: "center"
          }}
        >
          <FileUp size={24} />
        </div>
        <h2 style={{ margin: 0, fontSize: 19 }}>{t("addPdfBtn")}</h2>
        <p style={{ margin: 0, fontSize: 13, opacity: 0.72, lineHeight: 1.6 }}>
          {lang === "zh"
            ? "拖拽一个或多个 PDF 到此处，或点击选择文件 · 100% 本地内存运行，零服务器上传"
            : "Drop one or more PDF files here, or click to browse · 100% local in browser memory"}
        </p>
      </div>
    </div>
  );
}

export function App() {
  const { pillar, pagesSub, setInfoModalOpen, infoModalOpen } = useUiStore();
  const { pages, restoreFromStorage, undo, redo } = useWorkspaceStore();

  useEffect(() => {
    void restoreFromStorage();
  }, [restoreFromStorage]);

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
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
  }, [undo, redo, pages.length, infoModalOpen, setInfoModalOpen]);

  const hasPages = pages.length > 0;
  const isOrganize = pillar === "pages" && pagesSub === "organize";

  const renderContent = () => {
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
      <ToastContainer />
    </>
  );
}
