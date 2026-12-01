// Smart PDF Text Layout Analysis & Paragraph Reflow Engine
import type { NativeTextRun, NormRect, PdfColor, TextOpRef } from "./native-pdf-edit";

export interface RawPdfJsSpan {
  id: string;
  str: string;
  u: number;
  v: number;
  uw: number;
  vh: number;
  baselineV?: number;
  fontPt: number;
  ascent?: number;
  fontWeight?: number;
  bold?: boolean;
  italic?: boolean;
  origFontName?: string;
  fontKey?: string;
  maskRect?: NormRect;
}

export interface ReconciledSpan extends RawPdfJsSpan {
  baselineV: number;
  ascent: number;
  fontWeight: number;
  bold: boolean;
  italic: boolean;
  origFontName: string;
  fontKey: string;
  color: string;
  fillColor?: PdfColor;
  opacity: number;
  charSpace: number;
  horizScale: number;
  rotationDeg: number;
  opRefs: TextOpRef[];
  maskRect: NormRect;
}

export interface EditableTextBlock {
  id: string;
  str: string;
  u: number;
  v: number;
  uw: number;
  vh: number;
  baselineV: number;
  fontPt: number;
  ascent: number;
  lineHeight: number;
  textAlign: "left" | "center" | "right";
  isMultiLine: boolean;
  boxWidthU?: number;
  color: string;
  fillColor?: PdfColor;
  opacity: number;
  origFontName: string;
  fontKey: string;
  fontWeight: number;
  bold: boolean;
  italic: boolean;
  rotationDeg: number;
  opRefs: TextOpRef[];
  maskRect: NormRect;
}

function normFontId(origFontName: string, fontKey: string): string {
  const base = origFontName || fontKey || "sans";
  return base
    .replace(/^[A-Z]{6}\+/, "")
    .replace(/[^A-Za-z0-9\u4E00-\u9FFF]/g, "")
    .toLowerCase();
}

function stylesCompatible(a: ReconciledSpan, b: ReconciledSpan): boolean {
  const minPt = Math.min(a.fontPt, b.fontPt);
  const maxPt = Math.max(a.fontPt, b.fontPt);
  if (minPt <= 0 || maxPt / minPt > 1.085) return false;
  if (a.bold !== b.bold || a.italic !== b.italic) return false;
  if (a.color.toLowerCase() !== b.color.toLowerCase()) return false;
  if (Math.abs(a.rotationDeg - b.rotationDeg) > 5) return false;
  const fa = normFontId(a.origFontName, a.fontKey);
  const fb = normFontId(b.origFontName, b.fontKey);
  if (fa && fb && fa !== fb) return false;
  return true;
}

function rectIoUOrContain(
  a: { u: number; v: number; uw: number; vh: number },
  b: { u: number; v: number; uw: number; vh: number }
): number {
  const x1 = Math.max(a.u, b.u);
  const y1 = Math.max(a.v, b.v);
  const x2 = Math.min(a.u + a.uw, b.u + b.uw);
  const y2 = Math.min(a.v + a.vh, b.v + b.vh);
  if (x2 <= x1 || y2 <= y1) return 0;
  const inter = (x2 - x1) * (y2 - y1);
  const areaA = Math.max(1e-8, a.uw * a.vh);
  const areaB = Math.max(1e-8, b.uw * b.vh);
  const minArea = Math.min(areaA, areaB);
  const union = areaA + areaB - inter;
  return Math.max(inter / union, (inter / minArea) * 0.85);
}

function dedupeOpRefs(refs: TextOpRef[]): TextOpRef[] {
  const seen = new Set<string>();
  const out: TextOpRef[] = [];
  for (const r of refs) {
    const key = `${r.stream_key}:${r.op_index}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(r);
    }
  }
  return out;
}

export function reconcilePdfJsWithNativeRuns(
  pdfJsSpans: RawPdfJsSpan[],
  nativeRuns: NativeTextRun[]
): ReconciledSpan[] {
  return pdfJsSpans.map((sp) => {
    const asc = typeof sp.ascent === "number" ? sp.ascent : 0.86;
    const baseV = typeof sp.baselineV === "number" ? sp.baselineV : sp.v + sp.vh * 0.82;
    const maskRect: NormRect = sp.maskRect
      ? { ...sp.maskRect }
      : { u: sp.u, v: sp.v, uw: sp.uw, vh: sp.vh };

    const candidates: Array<{ run: NativeTextRun; score: number }> = [];
    for (const nr of nativeRuns) {
      const overlap = rectIoUOrContain(sp, nr);
      const baseDist = Math.abs(baseV - nr.baseline_v);
      const nrCx = nr.u + nr.uw * 0.5;
      const nrCy = nr.v + nr.vh * 0.5;
      const spCx = sp.u + sp.uw * 0.5;
      const spCy = sp.v + sp.vh * 0.5;
      const centerInSp =
        nrCx >= sp.u - 0.004 &&
        nrCx <= sp.u + sp.uw + 0.004 &&
        nrCy >= sp.v - 0.004 &&
        nrCy <= sp.v + sp.vh + 0.004;
      const spCenterInNr =
        spCx >= nr.u - 0.004 &&
        spCx <= nr.u + nr.uw + 0.004 &&
        spCy >= nr.v - 0.004 &&
        spCy <= nr.v + nr.vh + 0.004;
      const sameBaseline = baseDist <= Math.max(sp.vh, nr.vh, 0.015) * 1.15;
      const horizOverlap = Math.min(sp.u + sp.uw, nr.u + nr.uw) - Math.max(sp.u, nr.u);

      if (overlap > 0.08 || centerInSp || spCenterInNr || (sameBaseline && horizOverlap > 0.001)) {
        const sizeRatio =
          Math.min(sp.fontPt, nr.font_pt) / Math.max(1, Math.max(sp.fontPt, nr.font_pt));
        if (sizeRatio >= 0.55 && sameBaseline) {
          const score =
            overlap * 2 +
            (centerInSp ? 0.6 : 0) +
            (spCenterInNr ? 0.4 : 0) +
            Math.max(0, horizOverlap) -
            baseDist * 4;
          candidates.push({ run: nr, score });
        }
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const primary = candidates[0]?.run;
    const opRefs = dedupeOpRefs(
      candidates.map((c) => ({ stream_key: c.run.stream_key, op_index: c.run.op_index }))
    );

    const origFontName = sp.origFontName || primary?.orig_font_name || "";
    const fontKey = sp.fontKey || (origFontName ? `orig:${origFontName}` : "sans");

    return {
      ...sp,
      baselineV: primary ? primary.baseline_v : baseV,
      ascent: asc,
      fontWeight: sp.fontWeight || primary?.font_weight || (sp.bold || primary?.bold ? 700 : 400),
      bold: Boolean(sp.bold || primary?.bold),
      italic: Boolean(sp.italic || primary?.italic),
      origFontName,
      fontKey,
      color: primary?.color_hex || "#181817",
      fillColor: primary?.fill_color,
      opacity: primary?.opacity ?? 1,
      charSpace: primary?.char_space ?? 0,
      horizScale: primary?.horiz_scale ?? 100,
      rotationDeg: primary?.rotation_deg ?? 0,
      opRefs,
      maskRect
    };
  });
}

function shouldInsertSpaceBetween(prevStr: string, nextStr: string, gapPt: number, fontPt: number): boolean {
  if (gapPt <= 0.22 * fontPt) return false;
  if (!prevStr || !nextStr) return false;
  const lastChar = prevStr.slice(-1);
  const firstChar = nextStr.slice(0, 1);
  if (/\s/.test(lastChar) || /\s/.test(firstChar)) return false;
  const isLatinLike = (ch: string) => /[A-Za-z0-9.,;:!?'"()\-/%]/.test(ch);
  return isLatinLike(lastChar) && isLatinLike(firstChar);
}

function mergeRects(a: NormRect, b: NormRect): NormRect {
  const u = Math.min(a.u, b.u);
  const v = Math.min(a.v, b.v);
  const r = Math.max(a.u + a.uw, b.u + b.uw);
  const bot = Math.max(a.v + a.vh, b.v + b.vh);
  return { u, v, uw: r - u, vh: bot - v };
}

export function groupSpansIntoLines(
  spans: ReconciledSpan[],
  pageWPt: number,
  pageHPt: number
): ReconciledSpan[] {
  if (spans.length <= 1) return spans.map((s) => ({ ...s }));

  const wPt = Math.max(1, pageWPt);
  const hPt = Math.max(1, pageHPt);
  const sorted = [...spans].sort((a, b) => {
    const tol = (Math.min(a.fontPt, b.fontPt) * 0.35) / hPt;
    if (Math.abs(a.baselineV - b.baselineV) > tol) {
      return a.baselineV - b.baselineV;
    }
    return a.u - b.u;
  });

  const lines: ReconciledSpan[] = [];

  for (const sp of sorted) {
    const prev = lines[lines.length - 1];
    if (prev) {
      const avgPt = (prev.fontPt + sp.fontPt) * 0.5;
      const sameBaseline = Math.abs(prev.baselineV - sp.baselineV) * hPt <= 0.35 * avgPt;
      const gapPt = (sp.u - (prev.u + prev.uw)) * wPt;
      const closeEnough = gapPt >= -0.35 * avgPt && gapPt <= 1.2 * avgPt;

      if (sameBaseline && closeEnough && stylesCompatible(prev, sp)) {
        const spacer = shouldInsertSpaceBetween(prev.str, sp.str, gapPt, avgPt) ? " " : "";
        prev.str = prev.str + spacer + sp.str;
        const nextRight = Math.max(prev.u + prev.uw, sp.u + sp.uw);
        const nextTop = Math.min(prev.v, sp.v);
        const nextBot = Math.max(prev.v + prev.vh, sp.v + sp.vh);
        prev.u = Math.min(prev.u, sp.u);
        prev.v = nextTop;
        prev.uw = nextRight - prev.u;
        prev.vh = nextBot - nextTop;
        prev.maskRect = mergeRects(prev.maskRect, sp.maskRect);
        prev.opRefs = dedupeOpRefs([...prev.opRefs, ...sp.opRefs]);
        if (!prev.origFontName && sp.origFontName) {
          prev.origFontName = sp.origFontName;
          prev.fontKey = sp.fontKey;
        }
        continue;
      }
    }
    lines.push({ ...sp, opRefs: [...sp.opRefs], maskRect: { ...sp.maskRect } });
  }

  return lines;
}

function lineToSingleBlock(ln: ReconciledSpan): EditableTextBlock {
  return {
    id: ln.id,
    str: ln.str,
    u: ln.u,
    v: ln.v,
    uw: ln.uw,
    vh: ln.vh,
    baselineV: ln.baselineV,
    fontPt: ln.fontPt,
    ascent: ln.ascent,
    lineHeight: 1.08,
    textAlign: "left",
    isMultiLine: false,
    boxWidthU: undefined,
    color: ln.color,
    fillColor: ln.fillColor,
    opacity: ln.opacity,
    origFontName: ln.origFontName,
    fontKey: ln.fontKey,
    fontWeight: ln.fontWeight,
    bold: ln.bold,
    italic: ln.italic,
    rotationDeg: ln.rotationDeg,
    opRefs: [...ln.opRefs],
    maskRect: { ...ln.maskRect }
  };
}

function inferParagraphAlignment(
  group: ReconciledSpan[],
  pageWPt: number
): "left" | "center" | "right" {
  if (group.length <= 1) return "left";
  const fontPt = group[0].fontPt;
  const tol = 0.8 * fontPt;
  const lefts = group.map((g) => g.u * pageWPt);
  const rights = group.map((g) => (g.u + g.uw) * pageWPt);
  const centers = group.map((g) => (g.u + g.uw * 0.5) * pageWPt);

  const spread = (arr: number[]) => Math.max(...arr) - Math.min(...arr);
  const lSpread = spread(lefts);
  const cSpread = spread(centers);
  const rSpread = spread(rights);

  if (cSpread <= tol && lSpread > tol * 1.3 && rSpread > tol * 1.3) {
    return "center";
  }
  if (rSpread <= tol && lSpread > tol * 1.3) {
    return "right";
  }
  return "left";
}

function finalizeParagraphGroup(
  group: ReconciledSpan[],
  pageWPt: number,
  pageHPt: number
): EditableTextBlock {
  if (group.length === 1) {
    return lineToSingleBlock(group[0]);
  }
  const first = group[0];
  let minU = first.u;
  let minV = first.v;
  let maxR = first.u + first.uw;
  let maxB = first.v + first.vh;
  let maskRect = { ...first.maskRect };
  const opRefs: TextOpRef[] = [...first.opRefs];
  const deltas: number[] = [];

  for (let i = 1; i < group.length; i++) {
    const g = group[i];
    const prev = group[i - 1];
    const dyPt = (g.baselineV - prev.baselineV) * pageHPt;
    if (dyPt > 0.5) deltas.push(dyPt / Math.max(4, first.fontPt));
    minU = Math.min(minU, g.u);
    minV = Math.min(minV, g.v);
    maxR = Math.max(maxR, g.u + g.uw);
    maxB = Math.max(maxB, g.v + g.vh);
    maskRect = mergeRects(maskRect, g.maskRect);
    opRefs.push(...g.opRefs);
  }

  deltas.sort((a, b) => a - b);
  const medianRatio = deltas.length ? deltas[Math.floor(deltas.length / 2)] : 1.15;
  const lineHeight = Math.round(Math.max(0.95, Math.min(1.85, medianRatio)) * 1000) / 1000;
  const uw = maxR - minU;

  return {
    id: first.id,
    str: group.map((g) => g.str).join("\n"),
    u: minU,
    v: minV,
    uw,
    vh: maxB - minV,
    baselineV: first.baselineV,
    fontPt: first.fontPt,
    ascent: first.ascent,
    lineHeight,
    textAlign: inferParagraphAlignment(group, pageWPt),
    isMultiLine: true,
    boxWidthU: uw,
    color: first.color,
    fillColor: first.fillColor,
    opacity: first.opacity,
    origFontName: first.origFontName,
    fontKey: first.fontKey,
    fontWeight: first.fontWeight,
    bold: first.bold,
    italic: first.italic,
    rotationDeg: first.rotationDeg,
    opRefs: dedupeOpRefs(opRefs),
    maskRect
  };
}

export function groupLinesIntoParagraphs(
  lines: ReconciledSpan[],
  pageWPt: number,
  pageHPt: number
): EditableTextBlock[] {
  if (lines.length === 0) return [];
  if (lines.length === 1) return [lineToSingleBlock(lines[0])];

  const wPt = Math.max(1, pageWPt);
  const hPt = Math.max(1, pageHPt);
  const sorted = [...lines].sort((a, b) => a.baselineV - b.baselineV || a.u - b.u);
  const used = new Array<boolean>(sorted.length).fill(false);
  const blocks: EditableTextBlock[] = [];

  for (let i = 0; i < sorted.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const group: ReconciledSpan[] = [sorted[i]];
    let firstDyPt: number | null = null;

    while (true) {
      const prev = group[group.length - 1];
      const prevL = prev.u * wPt;
      const prevR = (prev.u + prev.uw) * wPt;
      const prevC = (prev.u + prev.uw * 0.5) * wPt;
      const fontPt = prev.fontPt;

      let bestIdx = -1;
      let bestDy = Infinity;

      for (let j = i + 1; j < sorted.length; j++) {
        if (used[j]) continue;
        const cand = sorted[j];
        const dyPt = (cand.baselineV - prev.baselineV) * hPt;
        if (dyPt < 0.88 * fontPt) continue;
        if (dyPt > 1.85 * fontPt) break; // sorted by baselineV

        if (!stylesCompatible(prev, cand)) continue;

        if (firstDyPt !== null && Math.abs(dyPt - firstDyPt) > Math.max(2.5, firstDyPt * 0.28)) {
          continue;
        }

        const candL = cand.u * wPt;
        const candR = (cand.u + cand.uw) * wPt;
        const candC = (cand.u + cand.uw * 0.5) * wPt;

        // Column guard: lines must horizontally overlap
        const hOverlap = Math.min(prevR, candR) - Math.max(prevL, candL);
        if (hOverlap <= 0) continue;

        const tol = 0.85 * fontPt;
        const leftMatch = Math.abs(prevL - candL) <= tol;
        const centerMatch = Math.abs(prevC - candC) <= tol;
        const rightMatch = Math.abs(prevR - candR) <= tol;
        const firstLineIndentMatch =
          group.length === 1 && prevL - candL >= 0.8 * fontPt && prevL - candL <= 2.8 * fontPt;

        if (!leftMatch && !centerMatch && !rightMatch && !firstLineIndentMatch) {
          continue;
        }

        if (dyPt < bestDy) {
          bestDy = dyPt;
          bestIdx = j;
        }
      }

      if (bestIdx === -1) break;
      if (firstDyPt === null) firstDyPt = bestDy;
      used[bestIdx] = true;
      group.push(sorted[bestIdx]);
    }

    blocks.push(finalizeParagraphGroup(group, wPt, hPt));
  }

  return blocks.sort((a, b) => a.baselineV - b.baselineV || a.u - b.u);
}

export function nativeRunsToEditableBlocks(
  nativeRuns: NativeTextRun[],
  pageWPt: number,
  pageHPt: number,
  mode: "paragraph" | "line" = "paragraph"
): EditableTextBlock[] {
  const spans: ReconciledSpan[] = nativeRuns.map((nr, idx) => ({
    id: `pdfium_${nr.stream_key}_${nr.op_index}_${idx}`,
    str: nr.text,
    u: nr.u,
    v: nr.v,
    uw: nr.uw,
    vh: nr.vh,
    baselineV: nr.baseline_v,
    fontPt: nr.font_pt || 12,
    ascent: 0.86,
    fontWeight: nr.font_weight || (nr.bold ? 700 : 400),
    bold: Boolean(nr.bold),
    italic: Boolean(nr.italic),
    origFontName: nr.orig_font_name || "",
    fontKey: nr.orig_font_name ? `orig:${nr.orig_font_name}` : "sans",
    color: nr.color_hex || "#181817",
    fillColor: nr.fill_color,
    opacity: nr.opacity ?? 1,
    charSpace: nr.char_space ?? 0,
    horizScale: nr.horiz_scale ?? 100,
    rotationDeg: nr.rotation_deg ?? 0,
    opRefs: [{ stream_key: nr.stream_key, op_index: nr.op_index }],
    maskRect: { u: nr.u, v: nr.v, uw: nr.uw, vh: nr.vh }
  }));

  const lines = groupSpansIntoLines(spans, pageWPt, pageHPt);
  if (mode === "line") {
    return lines.map(lineToSingleBlock);
  }
  return groupLinesIntoParagraphs(lines, pageWPt, pageHPt);
}

export function buildEditableTextBlocks(
  pdfJsSpans: RawPdfJsSpan[],
  nativeRuns: NativeTextRun[],
  pageWPt: number,
  pageHPt: number,
  mode: "paragraph" | "line" = "paragraph"
): EditableTextBlock[] {
  const reconciled = reconcilePdfJsWithNativeRuns(pdfJsSpans, nativeRuns);
  const lines = groupSpansIntoLines(reconciled, pageWPt, pageHPt);
  if (mode === "line") {
    return lines.map(lineToSingleBlock);
  }
  return groupLinesIntoParagraphs(lines, pageWPt, pageHPt);
}
