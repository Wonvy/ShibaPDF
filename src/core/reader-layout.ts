export type ReaderLayoutMode = "single" | "scroll" | "dual";
export type ReaderFitMode = "fit-width" | "fit-page" | "custom";
export type ReaderPageTone = "original" | "warm" | "night";
export type ExternalLoadStage = "reading" | "parsing" | "rendering" | "done";

export interface ReaderSearchMatch {
  slotIdx: number;
  matchIndexInPage: number;
}

export function computeExternalLoadPercent(
  stage: ExternalLoadStage,
  current = 0,
  total = 1
): number {
  const safeTotal = Math.max(1, total);
  const ratio = Math.max(0, Math.min(1, current / safeTotal));
  let raw = 0;
  if (stage === "reading") {
    raw = 8 + ratio * 20;
  } else if (stage === "parsing") {
    raw = 28 + ratio * 60;
  } else if (stage === "rendering") {
    raw = 95;
  } else {
    raw = 100;
  }
  return Math.max(0, Math.min(100, Math.round(raw)));
}

export interface ReaderPageScaleResult {
  cssScale: number;
  cssW: number;
  cssH: number;
}

export function clampReaderZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1.0;
  return Math.max(0.35, Math.min(3.5, Number(zoom.toFixed(2))));
}

export function computeReaderPageScale(
  wPt: number,
  hPt: number,
  viewportW: number,
  viewportH: number,
  layout: ReaderLayoutMode,
  fitMode: ReaderFitMode,
  customZoom: number
): ReaderPageScaleResult {
  const safeW = Math.max(1, wPt);
  const safeH = Math.max(1, hPt);
  const availW = Math.max(260, viewportW - (layout === "dual" ? 84 : 64));
  const availH = Math.max(240, viewportH - 52);

  let cssScale = clampReaderZoom(customZoom);
  if (fitMode === "fit-width") {
    const targetMaxW = layout === "dual" ? Math.min((availW - 18) / 2, 620) : Math.min(availW, 980);
    cssScale = Math.max(0.35, Math.min(2.6, targetMaxW / safeW));
  } else if (fitMode === "fit-page") {
    const maxColW = layout === "dual" ? (availW - 18) / 2 : availW;
    cssScale = Math.max(0.35, Math.min(2.6, Math.min(maxColW / safeW, availH / safeH)));
  }

  return {
    cssScale,
    cssW: Math.max(40, Math.round(safeW * cssScale)),
    cssH: Math.max(40, Math.round(safeH * cssScale))
  };
}

export function buildReaderSpreadIndices(pageCount: number, layout: ReaderLayoutMode): number[][] {
  if (pageCount <= 0) return [];
  if (layout === "single" || layout === "scroll") {
    return Array.from({ length: pageCount }, (_, i) => [i]);
  }
  const rows: number[][] = [];
  if (pageCount > 2) {
    rows.push([0]);
    for (let i = 1; i < pageCount; i += 2) {
      rows.push(i + 1 < pageCount ? [i, i + 1] : [i]);
    }
  } else {
    for (let i = 0; i < pageCount; i += 2) {
      rows.push(i + 1 < pageCount ? [i, i + 1] : [i]);
    }
  }
  return rows;
}

export function getVisibleReaderRows(
  pageCount: number,
  activeIdx: number,
  layout: ReaderLayoutMode
): number[][] {
  if (pageCount <= 0) return [];
  if (layout === "single") {
    const clamped = Math.max(0, Math.min(pageCount - 1, activeIdx));
    return [[clamped]];
  }
  return buildReaderSpreadIndices(pageCount, layout);
}

export function getAdjacentReaderSlot(
  currentIdx: number,
  direction: -1 | 1,
  pageCount: number,
  layout: ReaderLayoutMode
): number {
  if (pageCount <= 0) return 0;
  const clamped = Math.max(0, Math.min(pageCount - 1, currentIdx));
  if (layout === "single" || layout === "scroll") {
    return Math.max(0, Math.min(pageCount - 1, clamped + direction));
  }
  const rows = buildReaderSpreadIndices(pageCount, "dual");
  if (!rows.length) return 0;
  const rowIdx = Math.max(0, rows.findIndex((r) => r.includes(clamped)));
  const nextRow = Math.max(0, Math.min(rows.length - 1, rowIdx + direction));
  return rows[nextRow][0];
}

export function computeReaderProgressPercent(activeIdx: number, pageCount: number): number {
  if (pageCount <= 0) return 0;
  const clamped = Math.max(0, Math.min(pageCount - 1, activeIdx));
  return Math.round(((clamped + 1) / pageCount) * 100);
}

export function findTextMatchesInPages(pageTexts: string[], query: string): ReaderSearchMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const matches: ReaderSearchMatch[] = [];
  for (let slotIdx = 0; slotIdx < pageTexts.length; slotIdx++) {
    const hay = (pageTexts[slotIdx] || "").toLowerCase();
    if (!hay) continue;
    let pos = 0;
    let matchIndexInPage = 0;
    while (pos <= hay.length - needle.length) {
      const hit = hay.indexOf(needle, pos);
      if (hit === -1) break;
      matches.push({ slotIdx, matchIndexInPage });
      matchIndexInPage++;
      pos = hit + needle.length;
    }
  }
  return matches;
}
