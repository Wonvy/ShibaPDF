import React, { useEffect, useRef } from "react";
import {
  BookOpen,
  Box,
  ChevronLeft,
  ChevronRight,
  Layers,
  Maximize,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  Sparkles,
  Volume2,
  VolumeX,
  X
} from "lucide-react";
import { ShibaFlipbook3D } from "@/core/engines";
import { useUiStore } from "@/store/useUiStore";
import { useWorkspaceStore, type PageSlot } from "@/store/useWorkspaceStore";

interface Flipbook3DModalProps {
  open?: boolean;
  onClose?: () => void;
}

export function Flipbook3DModal({ open, onClose }: Flipbook3DModalProps) {
  const lang = useUiStore((s) => s.lang);
  const t = useUiStore((s) => s.t);
  const flipbookTrigger = useUiStore((s) => s.flipbookTrigger);
  const lastTriggerRef = useRef(0);

  useEffect(() => {
    if (!ShibaFlipbook3D?.init) return;

    ShibaFlipbook3D.init({
      renderUnitHiRes: async (unit: any) => {
        const ws = useWorkspaceStore.getState();
        const baseCv = await ws.getSlotPreviewCanvas(unit.slotIdx);
        if (!baseCv) return null;
        const u = typeof unit.u === "number" ? unit.u : 0;
        const v = typeof unit.v === "number" ? unit.v : 0;
        const uw = typeof unit.uw === "number" ? unit.uw : 1;
        const vh = typeof unit.vh === "number" ? unit.vh : 1;
        if (u === 0 && v === 0 && uw === 1 && vh === 1) return baseCv;
        const cropped = document.createElement("canvas");
        const sx = Math.round(u * baseCv.width);
        const sy = Math.round(v * baseCv.height);
        const sw = Math.max(1, Math.round(uw * baseCv.width));
        const sh = Math.max(1, Math.round(vh * baseCv.height));
        cropped.width = sw;
        cropped.height = sh;
        cropped.getContext("2d")!.drawImage(baseCv, sx, sy, sw, sh, 0, 0, sw, sh);
        return cropped;
      },
      getSlotsInfo: () => {
        const ws = useWorkspaceStore.getState();
        return {
          slots: ws.pages,
          getSlotSizePt: (slot: PageSlot) => {
            const orig = ws.sourceDocs.get(slot.docId)?.origPages[slot.origIdx];
            if (!orig) return { wPt: 595, hPt: 842 };
            const isRot90 = ((orig.rot + slot.extraRot) % 180) !== 0;
            return {
              wPt: isRot90 ? orig.hPt : orig.wPt,
              hPt: isRot90 ? orig.wPt : orig.hPt
            };
          }
        };
      },
      t: (key: string, vars?: Record<string, string | number>) => useUiStore.getState().t(key, vars)
    });
  }, []);

  useEffect(() => {
    if (!ShibaFlipbook3D?.open) return;
    if (flipbookTrigger > lastTriggerRef.current) {
      lastTriggerRef.current = flipbookTrigger;
      const ws = useWorkspaceStore.getState();
      if (ws.pages.length) {
        ShibaFlipbook3D.open(ws.activeSlotIdx, false);
      }
    }
  }, [flipbookTrigger]);

  useEffect(() => {
    if (!ShibaFlipbook3D) return;
    if (open) {
      const ws = useWorkspaceStore.getState();
      if (ws.pages.length) {
        ShibaFlipbook3D.open(ws.activeSlotIdx, false);
      }
    } else if (open === false && ShibaFlipbook3D.isOpen?.()) {
      ShibaFlipbook3D.close();
    }
  }, [open]);

  useEffect(() => {
    ShibaFlipbook3D?.refreshLabels?.();
  }, [lang]);

  return (
    <div id="flipbookModal" className="flipbook-modal hidden" data-fb-scene="studio3d" role="dialog" aria-modal="true">
      {/* Top Floating Glass HUD */}
      <header className="fb-hud fb-hud-top">
        <div className="fb-scene-pills" role="tablist" aria-label="3D Showcase Scene">
          <button className="fb-scene-btn active" data-fb-scene="studio3d" data-scene="studio3d" type="button">
            <Sparkles size={14} />
            <span>{t("fbSceneStudio") || (lang === "zh" ? "3D 暗厅聚光" : "3D Spotlight")}</span>
          </button>
          <button className="fb-scene-btn" data-fb-scene="wood3d" data-scene="wood3d" type="button">
            <Box size={14} />
            <span>{t("fbSceneWood") || (lang === "zh" ? "3D 胡桃木桌" : "3D Walnut Desk")}</span>
          </button>
          <button className="fb-scene-btn" data-fb-scene="marble3d" data-scene="marble3d" type="button">
            <Layers size={14} />
            <span>{t("fbSceneMarble") || (lang === "zh" ? "3D 艺术展台" : "3D Gallery Plinth")}</span>
          </button>
          <button className="fb-scene-btn" data-fb-scene="flatmax" data-scene="flatmax" type="button">
            <BookOpen size={14} />
            <span>{t("fbSceneFlat") || (lang === "zh" ? "2D 巨幕正视" : "2D Cinema Spread")}</span>
          </button>
        </div>

        <div className="fb-top-actions">
          <button id="fbSplitToggleBtn" className="fb-glass-btn active hidden" type="button">
            <Scissors size={14} />
            <span>{t("fbSplitToggle") || (lang === "zh" ? "跨页拆单翻阅" : "Split Spreads")}</span>
          </button>
          <button id="fbResetCamBtn" className="fb-glass-btn" type="button">
            <RotateCcw size={14} />
            <span>{t("fbResetCam") || (lang === "zh" ? "重置 3D 视角" : "Reset 3D View")}</span>
          </button>
          <button
            id="fbSoundBtn"
            className="fb-glass-btn icon-only"
            type="button"
            title={lang === "zh" ? "翻书音效开关" : "Toggle Paper Audio"}
          >
            <span id="fbSoundOnIcon">
              <Volume2 size={14} />
            </span>
            <span id="fbSoundOffIcon" className="hidden">
              <VolumeX size={14} />
            </span>
          </button>
          <button
            id="fbFullscreenBtn"
            className="fb-glass-btn icon-only"
            type="button"
            title={lang === "zh" ? "全屏最大化显示" : "Fullscreen"}
          >
            <Maximize size={14} />
          </button>
          <button
            id="fbCloseBtn"
            className="fb-glass-btn close-btn"
            type="button"
            title="Esc"
            onClick={() => onClose?.()}
          >
            <X size={14} />
          </button>
        </div>
      </header>

      {/* Interactive 3D Perspective Viewport */}
      <div id="fbStage" className="fb-stage">
        <div className="fb-ambient-light" />
        <div id="fbWorld" className="fb-world">
          {/* 3D Tabletop / Plinth Surface with Ambient Gobo Lighting */}
          <div id="fbTableSurface" className="fb-table-surface">
            <div className="fb-table-gobo" />
          </div>

          {/* Book Assembly in 3D Space */}
          <div id="fbBookRig" className="fb-book-rig">
            <div id="fbBookShadow" className="fb-book-shadow" />
            <div id="fbStackLeft" className="fb-page-stack left" />
            <div id="fbStackRight" className="fb-page-stack right" />

            {/* Static Left Half */}
            <div id="fbLeftPage" className="fb-half-page left">
              <img id="fbLeftImg" className="fb-page-img" alt="" />
              <div className="fb-gutter-ao left" />
              <div id="fbLeftShade" className="fb-cast-shade" />
              <span id="fbLeftNum" className="fb-corner-num left" />
            </div>

            {/* Static Right Half */}
            <div id="fbRightPage" className="fb-half-page right">
              <img id="fbRightImg" className="fb-page-img" alt="" />
              <div className="fb-gutter-ao right" />
              <div id="fbRightShade" className="fb-cast-shade" />
              <span id="fbRightNum" className="fb-corner-num right" />
            </div>

            <div id="fbSpineCrease" className="fb-spine-crease" />

            {/* 3D Turning Page Leaf (Front + Back Faces) */}
            <div id="fbFlipLeaf" className="fb-flip-leaf hidden">
              <div className="fb-leaf-face front">
                <img id="fbFlipFrontImg" className="fb-page-img" alt="" />
                <div className="fb-gutter-ao right" />
                <div id="fbFlipFrontLight" className="fb-leaf-lighting" />
                <span id="fbFlipFrontNum" className="fb-corner-num right" />
              </div>
              <div className="fb-leaf-face back">
                <img id="fbFlipBackImg" className="fb-page-img" alt="" />
                <div className="fb-gutter-ao left" />
                <div id="fbFlipBackLight" className="fb-leaf-lighting" />
                <span id="fbFlipBackNum" className="fb-corner-num left" />
              </div>
            </div>
          </div>
        </div>

        <div id="fbOrbitHint" className="fb-orbit-hint">
          {t("fbOrbitHint") ||
            (lang === "zh"
              ? "拖拽书页边缘可真实翻页 · 拖拽桌面空白处可 3D 旋转视角 · 滚轮翻页 / Ctrl+滚轮缩放"
              : "Drag page edge to flip · Drag table to orbit 3D view · Wheel flip / Ctrl+Wheel zoom")}
        </div>
      </div>

      {/* Bottom Floating Playback & Scrubber Bar */}
      <footer className="fb-hud fb-hud-bottom">
        <button id="fbPrevBtn" className="fb-glass-btn icon-only" type="button" title="Previous Page">
          <ChevronLeft size={14} />
        </button>

        <button id="fbPlayBtn" className="fb-play-btn" type="button">
          <span id="fbPlayIcon">
            <Play size={14} />
          </span>
          <span id="fbPauseIcon" className="hidden">
            <Pause size={14} />
          </span>
          <span id="fbPlayText">{t("fbAutoPlay") || (lang === "zh" ? "自动翻页" : "Auto-Play")}</span>
        </button>

        <select id="fbSpeedSelect" className="fb-speed-select" title="Auto-Play Interval" defaultValue="3200">
          <option value="1800">1.8s</option>
          <option value="3200">3.2s</option>
          <option value="5000">5.0s</option>
        </select>

        <input id="fbSlider" className="fb-scrubber" type="range" min={0} max={1} step={1} defaultValue={0} />
        <span id="fbPageLabel" className="fb-page-label">
          P1 / 1
        </span>

        <button id="fbNextBtn" className="fb-glass-btn icon-only" type="button" title="Next Page">
          <ChevronRight size={14} />
        </button>
      </footer>
    </div>
  );
}
