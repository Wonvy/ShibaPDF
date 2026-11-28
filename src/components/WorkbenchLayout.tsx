import React, { useRef, useState } from "react";
import { Menu, Upload } from "lucide-react";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";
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
    mobileRailOpen,
    setRailWidth,
    setMobileRailOpen,
    lang
  } = useUiStore();
  const { loadPdfFiles, busy, busyLabel } = useWorkspaceStore();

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
    await loadPdfFiles(Array.from(ev.dataTransfer.files));
  };

  const handleMobileOpen = async () => {
    const files = await openFilesWithPicker(".pdf,application/pdf", true);
    if (files.length) await loadPdfFiles(files);
  };

  return (
    <div
      className="workbench"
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
      <LeftRail />

      {mobileRailOpen && (
        <div className="mobile-backdrop" onClick={() => setMobileRailOpen(false)} />
      )}

      <div
        id="leftSplitter"
        className="col-splitter"
        title="Drag to resize · Double-click to reset"
        onDoubleClick={() => setRailWidth(248)}
        onPointerDown={handleLeftSplitterDown}
      />

      <main className="right-workspace">
        <div className="mobile-top-bar">
          <button className="ghost-btn" type="button" onClick={() => setMobileRailOpen(true)}>
            <Menu size={16} />
            <span style={{ fontWeight: 700 }}>ShibaPDF</span>
            <span className="version-pill">v{__APP_VERSION__}</span>
          </button>
          <button className="ghost-btn" type="button" onClick={handleMobileOpen} aria-label="Open PDF">
            <Upload size={16} />
          </button>
        </div>

        {topStrip}

        {children}

        {busy && (
          <div
            style={{
              position: "fixed",
              left: "50%",
              bottom: 22,
              transform: "translateX(-50%)",
              zIndex: 9500,
              padding: "9px 16px",
              borderRadius: 999,
              background: "var(--surface)",
              border: "1px solid var(--border)",
              boxShadow: "0 8px 24px rgba(0,0,0,0.16)",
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
            background: "rgba(37, 99, 235, 0.14)",
            backdropFilter: "blur(3px)",
            display: "grid",
            placeItems: "center",
            pointerEvents: "none"
          }}
        >
          <div
            style={{
              padding: "24px 36px",
              borderRadius: 16,
              background: "var(--surface)",
              border: "2px dashed var(--accent, #2563eb)",
              fontSize: 16,
              fontWeight: 600
            }}
          >
            {lang === "zh" ? "松开鼠标以打开或合并 PDF" : "Drop PDF files to open or merge"}
          </div>
        </div>
      )}
    </div>
  );
}
