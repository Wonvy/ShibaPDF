import React, { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Pause, Play, Volume2, VolumeX, X } from "lucide-react";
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
  const [soundOn, setSoundOn] = useState(true);
  const [thumbs, setThumbs] = useState<string[]>([]);
  const [flipAngle, setFlipAngle] = useState(0); // 0 .. -180 during turn
  const [flipDir, setFlipDir] = useState<0 | 1 | -1>(0);
  const [camPitch, setCamPitch] = useState(14);
  const [camYaw, setCamYaw] = useState(-4);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const dragStateRef = useRef<{ mode: "flip" | "orbit"; startX: number; startY: number; basePitch: number; baseYaw: number; dir: 1 | -1 } | null>(null);

  const totalSpreads = Math.max(1, Math.ceil((pages.length + 1) / 2));

  const playPaperSound = (durationSec = 0.24) => {
    if (!soundOn) return;
    try {
      const AC = window.AudioContext || (window as any).webkitAudioContext;
      if (!AC) return;
      if (!audioCtxRef.current) audioCtxRef.current = new AC();
      const ctx = audioCtxRef.current;
      if (ctx.state === "suspended") void ctx.resume();
      const len = Math.floor(ctx.sampleRate * durationSec);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + w * 0.029;
        b1 = 0.985 * b1 + w * 0.032;
        b2 = 0.95 * b2 + w * 0.048;
        const t = i / len;
        data[i] = (b0 + b1 + b2 + w * 0.08) * Math.sin(t * Math.PI) * Math.pow(1 - t * 0.55, 1.4) * 0.28;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start();
    } catch {
      // ignore audio errors
    }
  };

  const animateFlip = (dir: 1 | -1) => {
    if (dir === 1 && spreadIdx >= totalSpreads - 1) return;
    if (dir === -1 && spreadIdx <= 0) return;
    playPaperSound(0.26);
    setFlipDir(dir);
    setFlipAngle(dir === 1 ? -180 : 0);
    setTimeout(() => {
      setSpreadIdx((s) => Math.max(0, Math.min(totalSpreads - 1, s + dir)));
      setFlipDir(0);
      setFlipAngle(0);
    }, 420);
  };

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
      if (spreadIdx + 1 >= totalSpreads) {
        setSpreadIdx(0);
        playPaperSound(0.2);
      } else {
        animateFlip(1);
      }
    }, 2800);
    return () => clearInterval(id);
  }, [open, autoPlay, spreadIdx, totalSpreads]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onClose();
      else if (ev.key === "ArrowRight") animateFlip(1);
      else if (ev.key === "ArrowLeft") animateFlip(-1);
      else if (ev.key === " ") {
        ev.preventDefault();
        setAutoPlay((p) => !p);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, spreadIdx, totalSpreads]);

  if (!open) return null;

  const leftIdx = spreadIdx === 0 ? -1 : spreadIdx * 2 - 1;
  const rightIdx = spreadIdx === 0 ? 0 : spreadIdx * 2;
  const nextRightIdx = (spreadIdx + 1) * 2;
  const nextLeftIdx = (spreadIdx + 1) * 2 - 1;

  const bgGradient =
    scene === "wood"
      ? "radial-gradient(circle at 50% 35%, #4a3525, #1f140d)"
      : scene === "gallery"
        ? "radial-gradient(circle at 50% 30%, #e7e5e4, #a8a29e)"
        : "radial-gradient(circle at 50% 30%, #27272a, #09090b)";

  const handleStagePointerDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    const rect = ev.currentTarget.getBoundingClientRect();
    const relX = (ev.clientX - rect.left) / Math.max(1, rect.width);
    if (ev.shiftKey || ev.button === 2) {
      dragStateRef.current = { mode: "orbit", startX: ev.clientX, startY: ev.clientY, basePitch: camPitch, baseYaw: camYaw, dir: 1 };
    } else if (relX > 0.55 && spreadIdx < totalSpreads - 1) {
      dragStateRef.current = { mode: "flip", startX: ev.clientX, startY: ev.clientY, basePitch: camPitch, baseYaw: camYaw, dir: 1 };
      setFlipDir(1);
      setFlipAngle(-8);
    } else if (relX < 0.45 && spreadIdx > 0) {
      dragStateRef.current = { mode: "flip", startX: ev.clientX, startY: ev.clientY, basePitch: camPitch, baseYaw: camYaw, dir: -1 };
      setFlipDir(-1);
      setFlipAngle(-172);
    }
  };

  const handleStagePointerMove = (ev: React.PointerEvent<HTMLDivElement>) => {
    const d = dragStateRef.current;
    if (!d) return;
    const dx = ev.clientX - d.startX;
    const dy = ev.clientY - d.startY;
    if (d.mode === "orbit") {
      setCamYaw(Math.max(-35, Math.min(35, d.baseYaw + dx * 0.14)));
      setCamPitch(Math.max(0, Math.min(42, d.basePitch - dy * 0.12)));
    } else if (d.mode === "flip") {
      const progress = d.dir === 1 ? Math.max(0, Math.min(1, -dx / 360)) : Math.max(0, Math.min(1, 1 - dx / 360));
      setFlipAngle(-180 * progress);
    }
  };

  const handleStagePointerUp = () => {
    const d = dragStateRef.current;
    if (!d) return;
    dragStateRef.current = null;
    if (d.mode === "flip") {
      const commit = d.dir === 1 ? flipAngle < -55 : flipAngle > -125;
      if (commit) {
        playPaperSound(0.24);
        setFlipAngle(d.dir === 1 ? -180 : 0);
        setTimeout(() => {
          setSpreadIdx((s) => Math.max(0, Math.min(totalSpreads - 1, s + d.dir)));
          setFlipDir(0);
          setFlipAngle(0);
        }, 260);
      } else {
        setFlipAngle(d.dir === 1 ? 0 : -180);
        setTimeout(() => {
          setFlipDir(0);
          setFlipAngle(0);
        }, 200);
      }
    }
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9900,
        background: bgGradient,
        display: "flex",
        flexDirection: "column",
        color: scene === "gallery" ? "#181817" : "#fafaf9",
        userSelect: "none"
      }}
    >
      <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 22px" }}>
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
              <button key={k} type="button" className={`soft-pill${scene === k ? " active" : ""}`} onClick={() => setScene(k)}>
                {lbl}
              </button>
            ))}
          </div>
          <span style={{ fontSize: 11, opacity: 0.65 }}>
            {lang === "zh" ? "拖拽页角翻页 · Shift+拖拽旋转视角" : "Drag page edge to flip · Shift+Drag to orbit"}
          </span>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <button type="button" className="ghost-btn icon-only-btn" onClick={() => setSoundOn((s) => !s)} title="Toggle Paper Audio">
            {soundOn ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </button>
          <button type="button" className="ghost-btn icon-only-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
      </header>

      <div
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerCancel={handleStagePointerUp}
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          perspective: "1800px",
          padding: 24,
          cursor: "grab"
        }}
      >
        <div
          style={{
            position: "relative",
            display: "flex",
            transform: `rotateX(${camPitch}deg) rotateY(${camYaw}deg)`,
            transformStyle: "preserve-3d",
            boxShadow: "0 30px 70px rgba(0,0,0,0.48)",
            borderRadius: 6
          }}
        >
          {/* Left Static Page */}
          <div style={{ width: "min(36vw, 440px)", minHeight: 320, background: leftIdx >= 0 ? "#fff" : "transparent", position: "relative" }}>
            {leftIdx >= 0 && thumbs[leftIdx] && (
              <img src={thumbs[leftIdx]} alt={`P${leftIdx + 1}`} draggable={false} style={{ width: "100%", maxHeight: "66vh", objectFit: "contain", display: "block" }} />
            )}
          </div>

          {/* Right Static Page (Underneath turning leaf) */}
          <div style={{ width: "min(36vw, 440px)", minHeight: 320, background: "#fff", position: "relative", borderLeft: "1px solid rgba(0,0,0,0.16)" }}>
            {thumbs[flipDir === 1 ? nextRightIdx : rightIdx] && (
              <img
                src={thumbs[flipDir === 1 ? nextRightIdx : rightIdx]}
                alt="Right Page"
                draggable={false}
                style={{ width: "100%", maxHeight: "66vh", objectFit: "contain", display: "block" }}
              />
            )}

            {/* Animated 3D Turning Leaf */}
            {flipDir !== 0 && (
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  transformOrigin: "left center",
                  transformStyle: "preserve-3d",
                  transform: `rotateY(${flipAngle}deg)`,
                  transition: dragStateRef.current ? "none" : "transform 420ms cubic-bezier(0.25, 0.85, 0.35, 1)",
                  boxShadow: "0 10px 28px rgba(0,0,0,0.32)"
                }}
              >
                <div style={{ position: "absolute", inset: 0, backfaceVisibility: "hidden", background: "#fff" }}>
                  {thumbs[rightIdx] && (
                    <img src={thumbs[rightIdx]} alt="Front Leaf" draggable={false} style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }} />
                  )}
                </div>
                <div style={{ position: "absolute", inset: 0, backfaceVisibility: "hidden", transform: "rotateY(180deg)", background: "#fff" }}>
                  {thumbs[nextLeftIdx] && (
                    <img src={thumbs[nextLeftIdx]} alt="Back Leaf" draggable={false} style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }} />
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      <footer style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 12, padding: "14px 20px" }}>
        <button type="button" className="ghost-btn" disabled={spreadIdx <= 0} onClick={() => animateFlip(-1)}>
          <ChevronLeft size={16} />
        </button>
        <span style={{ fontSize: 13 }}>
          {spreadIdx + 1} / {totalSpreads}
        </span>
        <button type="button" className="ghost-btn" disabled={spreadIdx >= totalSpreads - 1} onClick={() => animateFlip(1)}>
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
