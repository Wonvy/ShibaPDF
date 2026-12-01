import React, { useRef, useState } from "react";
import { Menu, Settings, Upload } from "lucide-react";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import { useMergeStore } from "@/store/useMergeStore";
import { openFilesWithPicker } from "@/platform/files";
import { LeftRail } from "./LeftRail";

interface WorkbenchLayoutProps {
  topStrip?: React.ReactNode;
  children: React.ReactNode;
}

export function WorkbenchLayout({ topStrip, children }: WorkbenchLayoutProps) {
  const {
    railWidth,
    rightWidth,
    pillar,
    readerFocus,
    readerFullscreen,
    mobileRailOpen,
    rightStatus,
    setRailWidth,
    setMobileRailOpen,
    setSettingsModalOpen,
    lang
  } = useUiStore();
  const { loadPdfFiles, pages, busy, busyLabel, externalLoading } = useWorkspaceStore();
  const addMergeFiles = useMergeStore((s) => s.addFiles);

  const [draggingFile, setDraggingFile] = useState(false);
  const dragDepthRef = useRef(0);

  const handleLeftSplitterDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    ev.preventDefault();
    const target = ev.currentTarget;
    target.classList.add("dragging");
    document.body.classList.add("is-resizing-col");

    const onMove = (mv: PointerEvent) => {
      setRailWidth(mv.clientX);
    };
    const onEnd = (up: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      target.classList.remove("dragging");
      document.body.classList.remove("is-resizing-col");
      if (up.type === "pointerup") setRailWidth(up.clientX);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  };

  const handleDragEnter = (ev: React.DragEvent) => {
    if (!ev.dataTransfer?.types?.includes("Files")) return;
    ev.preventDefault();
    dragDepthRef.current++;
    setDraggingFile(true);
  };

  const handleDragLeave = (ev: React.DragEvent) => {
    if (!ev.dataTransfer?.types?.includes("Files")) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDraggingFile(false);
  };

  const handleDrop = async (ev: React.DragEvent) => {
    if (!ev.dataTransfer?.files?.length) return;
    ev.preventDefault();
    dragDepthRef.current = 0;
    setDraggingFile(false);
    const files = Array.from(ev.dataTransfer.files);
    if (pillar === "merge") {
      await addMergeFiles(files);
    } else {
      await loadPdfFiles(files, { enterReadMode: pillar === "read" });
    }
  };

  const handleMobileOpen = async () => {
    const files = await openFilesWithPicker(".pdf,application/pdf", true);
    if (!files.length) return;
    if (pillar === "merge") {
      await addMergeFiles(files);
    } else {
      await loadPdfFiles(files, { enterReadMode: pillar === "read" });
    }
  };

  const isReaderFullscreen = pillar === "read" && readerFullscreen && pages.length > 0;
  const isReaderImmersive = pillar === "read" && (readerFocus || readerFullscreen) && pages.length > 0;

  return (
    <div
      className={`workbench${isReaderImmersive ? " reader-immersive" : ""}${isReaderFullscreen ? " reader-fullscreen" : ""}`}
      style={
        {
          "--rail-w": `${railWidth}px`,
          "--right-w": `${rightWidth}px`
        } as React.CSSProperties
      }
      onDragEnter={handleDragEnter}
      onDragOver={(ev) => {
        if (ev.dataTransfer?.types?.includes("Files")) ev.preventDefault();
      }}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {!isReaderImmersive && <LeftRail />}

      {!isReaderImmersive && mobileRailOpen && (
        <div className="mobile-backdrop" onClick={() => setMobileRailOpen(false)} />
      )}

      {!isReaderImmersive && (
        <div
          id="leftSplitter"
          className="col-splitter"
          title="Drag to resize · Double-click to reset"
          onDoubleClick={() => setRailWidth(248)}
          onPointerDown={handleLeftSplitterDown}
        />
      )}

      <main className="right-workspace">
        {!isReaderFullscreen && (
          <div className="mobile-top-bar">
            <button className="ghost-btn" type="button" onClick={() => setMobileRailOpen(true)}>
              <Menu size={16} />
              <span style={{ fontWeight: 700 }}>ShibaPDF</span>
              <span className="version-pill">v{__APP_VERSION__}</span>
            </button>
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <button
                className="ghost-btn"
                type="button"
                onClick={() => setSettingsModalOpen(true)}
                aria-label="Settings"
              >
                <Settings size={16} />
              </button>
              <button className="ghost-btn" type="button" onClick={handleMobileOpen} aria-label="Open PDF">
                <Upload size={16} />
              </button>
            </div>
          </div>
        )}

        {topStrip}

        {children}

        {!isReaderFullscreen && (
          <footer id="rightStatusBar" className="right-status-bar">
            <div className="right-status-left">
              <span
                id="rightStatusBadge"
                className={`right-status-badge${
                  rightStatus.badgeKind && rightStatus.badgeKind !== "default"
                    ? ` ${rightStatus.badgeKind}`
                    : ""
                }`}
              >
                {rightStatus.badge || (lang === "zh" ? "就绪" : "Ready")}
              </span>
              <span id="rightStatusMain" className="right-status-main">
                {rightStatus.main}
              </span>
            </div>
            <div id="rightStatusMeta" className="right-status-meta">
              {rightStatus.meta}
            </div>
          </footer>
        )}

        {busy && !externalLoading && (
          <div
            style={{
              position: "fixed",
              left: "50%",
              bottom: 22,
              transform: "translateX(-50%)",
              zIndex: 9500,
              padding: "9px 16px",
              borderRadius: 999,
              background: "var(--glass-bg)",
              backdropFilter: "blur(12px)",
              WebkitBackdropFilter: "blur(12px)",
              border: "none",
              boxShadow: "var(--shadow-float)",
              fontSize: 13,
              fontWeight: 500
            }}
          >
            {busyLabel || (lang === "zh" ? "处理中..." : "Working...")}
          </div>
        )}
      </main>

      {draggingFile && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 9800,
            background: "var(--accent-soft)",
            backdropFilter: "blur(4px)",
            display: "grid",
            placeItems: "center",
            pointerEvents: "none"
          }}
        >
          <div
            style={{
              padding: "24px 36px",
              borderRadius: 14,
              background: "var(--bg-surface)",
              border: "none",
              boxShadow: "var(--shadow-popover)",
              fontSize: 15,
              fontWeight: 600
            }}
          >
            {pillar === "merge"
              ? lang === "zh"
                ? "松开鼠标以添加到合并列表"
                : "Drop PDF files to add to merge list"
              : lang === "zh"
                ? "松开鼠标以打开 PDF"
                : "Drop PDF files to open"}
          </div>
        </div>
      )}
    </div>
  );
}
