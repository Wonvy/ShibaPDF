import React, { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Pause, Play, X } from "lucide-react";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";

interface Flipbook3DModalProps {
  open: boolean;
  onClose: () => void;
}

export function Flipbook3DModal({ open, onClose }: Flipbook3DModalProps) {
  const { lang } = useUiStore();
  const { pages, getSlotPreviewCanvas } = useWorkspaceStore();
  const [spreadIdx, setSpreadIdx] = useState(0);
  const [scene, setScene] = useState<"studio" | "wood" | "gallery">("studio");
  const [autoPlay, setAutoPlay] = useState(false);
  const [thumbs, setThumbs] = useState<string[]>([]);

  const totalSpreads = Math.max(1, Math.ceil((pages.length + 1) / 2));

  useEffect(() => {
    if (!open) {
      setAutoPlay(false);
      return;
    }
    let cancelled = false;
    void (async () => {
      const urls: string[] = [];
      for (let i = 0; i < Math.min(pages.length, 48); i++) {
        const cv = await getSlotPreviewCanvas(i);
        if (cancelled) return;
        urls.push(cv ? cv.toDataURL("image/jpeg", 0.85) : "");
      }
      if (!cancelled) setThumbs(urls);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, pages, getSlotPreviewCanvas]);

  useEffect(() => {
    if (!open || !autoPlay) return;
    const id = setInterval(() => {
      setSpreadIdx((s) => (s + 1 >= totalSpreads ? 0 : s + 1));
    }, 2800);
    return () => clearInterval(id);
  }, [open, autoPlay, totalSpreads]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onClose();
      else if (ev.key === "ArrowRight") setSpreadIdx((s) => Math.min(totalSpreads - 1, s + 1));
      else if (ev.key === "ArrowLeft") setSpreadIdx((s) => Math.max(0, s - 1));
      else if (ev.key === " ") {
        ev.preventDefault();
        setAutoPlay((p) => !p);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, totalSpreads]);

  if (!open) return null;

  const leftIdx = spreadIdx === 0 ? -1 : spreadIdx * 2 - 1;
  const rightIdx = spreadIdx === 0 ? 0 : spreadIdx * 2;

  const bgGradient =
    scene === "wood"
      ? "radial-gradient(circle at 50% 35%, #4a3525, #1f140d)"
      : scene === "gallery"
        ? "radial-gradient(circle at 50% 30%, #e7e5e4, #a8a29e)"
        : "radial-gradient(circle at 50% 30%, #27272a, #09090b)";

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9900,
        background: bgGradient,
        display: "flex",
        flexDirection: "column",
        color: scene === "gallery" ? "#181817" : "#fafaf9"
      }}
    >
      <header
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "14px 22px"
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <strong>{lang === "zh" ? "3D 立体翻页预览" : "3D Flipbook Showcase"}</strong>
          <div className="soft-pills">
            {(
              [
                ["studio", lang === "zh" ? "摄影棚" : "Studio"],
                ["wood", lang === "zh" ? "胡桃木" : "Walnut"],
                ["gallery", lang === "zh" ? "画廊白" : "Gallery"]
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                className={`soft-pill${scene === k ? " active" : ""}`}
                onClick={() => setScene(k)}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>
        <button type="button" className="ghost-btn icon-only-btn" onClick={onClose}>
          <X size={18} />
        </button>
      </header>

      <div
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          perspective: "1600px",
          padding: 24
        }}
      >
        <div
          style={{
            display: "flex",
            transform: "rotateX(12deg)",
            transformStyle: "preserve-3d",
            boxShadow: "0 28px 65px rgba(0,0,0,0.45)",
            borderRadius: 6,
            overflow: "hidden"
          }}
        >
          {leftIdx >= 0 && thumbs[leftIdx] && (
            <img
              src={thumbs[leftIdx]}
              alt={`P${leftIdx + 1}`}
              style={{
                maxHeight: "68vh",
                maxWidth: "42vw",
                display: "block",
                borderRight: "1px solid rgba(0,0,0,0.18)"
              }}
            />
          )}
          {rightIdx < thumbs.length && thumbs[rightIdx] && (
            <img
              src={thumbs[rightIdx]}
              alt={`P${rightIdx + 1}`}
              style={{
                maxHeight: "68vh",
                maxWidth: "42vw",
                display: "block"
              }}
            />
          )}
        </div>
      </div>

      <footer
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 12,
          padding: "14px 20px"
        }}
      >
        <button
          type="button"
          className="ghost-btn"
          disabled={spreadIdx <= 0}
          onClick={() => setSpreadIdx((s) => Math.max(0, s - 1))}
        >
          <ChevronLeft size={16} />
        </button>
        <span style={{ fontSize: 13 }}>
          {spreadIdx + 1} / {totalSpreads}
        </span>
        <button
          type="button"
          className="ghost-btn"
          disabled={spreadIdx >= totalSpreads - 1}
          onClick={() => setSpreadIdx((s) => Math.min(totalSpreads - 1, s + 1))}
        >
          <ChevronRight size={16} />
        </button>
        <button type="button" className="ghost-btn" onClick={() => setAutoPlay((p) => !p)}>
          {autoPlay ? <Pause size={14} /> : <Play size={14} />}
          <span>{autoPlay ? (lang === "zh" ? "暂停" : "Pause") : lang === "zh" ? "自动翻页" : "Auto-Play"}</span>
        </button>
      </footer>
    </div>
  );
}
