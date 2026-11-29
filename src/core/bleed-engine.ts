// Smart Prepress Bleed Engine:
// 1. PageBox inspection & ISO-compliant TrimBox/BleedBox/CropBox/MediaBox output
// 2. Hidden-bleed unclipping (widening page-boundary clip paths to BleedBox)
// 3. Vector path & cubic Bezier extrapolation (Effect B: smoothly extends curves by bleed distance, capped at BleedBox)
// 4. Text-stripped vector Form XObject mirroring (no backwards text in bleed)
// 5. Edge stretch (Effect A), proportional scale-up, solid fill, and K100 crop marks

import { PDFLib } from "./pdf-runtime";

export const MM_TO_PT = 72.0 / 25.4;
export const PT_TO_MM = 25.4 / 72.0;

export type BleedMode = "smart" | "vector" | "mirror" | "stretch" | "scale" | "solid";
export type BindingBleedPreset = "all" | "saddle" | "perfect" | "custom";
export type BleedPageSizeMode = "expand" | "keepSize";

export interface BleedSidesMm {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface PdfBoxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageBleedOverride {
  mode?: BleedMode;
  customSidesMm?: BleedSidesMm;
  solidColorHex?: string;
}

export interface BleedOptions {
  mode: BleedMode;
  pageSizeMode: BleedPageSizeMode;
  bleedMm: number;
  bindingPreset: BindingBleedPreset;
  readingDir: "ltr" | "rtl";
  spineBleedMm: number;
  customSidesMm: BleedSidesMm;
  unclipHidden: boolean;
  skipWhiteEdges: boolean;
  addCropMarks: boolean;
  solidColorHex: string;
  onlyNoBleedPages: boolean;
  perPageOverrides?: Record<number, PageBleedOverride>;
}

export interface PageBleedInspectResult {
  trimBox: PdfBoxRect;
  bleedBox: PdfBoxRect;
  cropBox: PdfBoxRect;
  mediaBox: PdfBoxRect;
  rot: number;
  currentBleedMm: BleedSidesMm;
  minBleedMm: number;
  hasExplicitTrimBox: boolean;
  hasExplicitBleedBox: boolean;
  hasHiddenBleed: boolean;
  touchedEdges: { top: boolean; bottom: boolean; left: boolean; right: boolean };
}

export interface PageBleedStats {
  pageIndex: number;
  modeUsed: BleedMode;
  skippedAlreadyHasBleed: boolean;
  unclippedCount: number;
  extrapolatedPaths: number;
  mirroredEdges: number;
  skippedWhiteEdges: number;
  trimBox: PdfBoxRect;
  bleedBox: PdfBoxRect;
  appliedBleedMm: BleedSidesMm;
}

export const DEFAULT_BLEED_OPTIONS: BleedOptions = {
  mode: "smart",
  pageSizeMode: "expand",
  bleedMm: 3,
  bindingPreset: "all",
  readingDir: "ltr",
  spineBleedMm: 0,
  customSidesMm: { top: 3, bottom: 3, left: 3, right: 3 },
  unclipHidden: true,
  skipWhiteEdges: true,
  addCropMarks: false,
  solidColorHex: "#ffffff",
  onlyNoBleedPages: false
};

// Crisp monochrome SVG schematics for the 6 bleed modes (matching ShibaPDF architectural aesthetic)
export const BLEED_MODE_SVGS: Record<BleedMode, string> = {
  smart: `<svg viewBox="0 0 88 56" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="12" y="8" width="64" height="40" rx="2" stroke="currentColor" stroke-opacity="0.35" stroke-width="1" stroke-dasharray="2.5 2"/>
    <line x1="26" y1="6" x2="26" y2="50" stroke="currentColor" stroke-width="1.2"/>
    <path d="M16 20 C20 17.6 23.2 17 26 17 L26 39 C23.2 39 20 38.4 16 36 Z" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round"/>
    <path d="M26 17 C45 17 58 21.5 58 28 C58 34.5 45 39 26 39 Z" fill="currentColor" fill-opacity="0.72" stroke="currentColor" stroke-width="1.25"/>
    <rect x="64" y="13" width="12" height="14" fill="currentColor" fill-opacity="0.16" stroke="currentColor" stroke-opacity="0.55" stroke-width="1"/>
  </svg>`,
  vector: `<svg viewBox="0 0 88 56" fill="none" xmlns="http://www.w3.org/2000/svg">
    <line x1="16" y1="8" x2="16" y2="48" stroke="currentColor" stroke-opacity="0.4" stroke-width="1" stroke-dasharray="2.5 2"/>
    <line x1="28" y1="8" x2="28" y2="48" stroke="currentColor" stroke-width="1.3"/>
    <path d="M16 20.5 C20.5 18 24.5 17 28 17 L28 39 C24.5 39 20.5 38 16 35.5 Z" fill="currentColor" fill-opacity="0.24" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>
    <path d="M28 17 C48 17 64 21.5 64 28 C64 34.5 48 39 28 39 Z" fill="currentColor" fill-opacity="0.78" stroke="currentColor" stroke-width="1.3"/>
    <circle cx="16" cy="20.5" r="1.6" fill="currentColor"/>
    <circle cx="16" cy="35.5" r="1.6" fill="currentColor"/>
  </svg>`,
  mirror: `<svg viewBox="0 0 88 56" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="13" y="9" width="62" height="38" rx="1.5" stroke="currentColor" stroke-opacity="0.38" stroke-width="1" stroke-dasharray="2.5 2"/>
    <rect x="23" y="15" width="42" height="26" fill="currentColor" fill-opacity="0.04" stroke="currentColor" stroke-width="1.25"/>
    <path d="M23 20 L36 28 L23 36 Z" fill="currentColor" fill-opacity="0.68"/>
    <path d="M23 20 L13 26 L13 30 L23 36 Z" fill="currentColor" fill-opacity="0.22" stroke="currentColor" stroke-opacity="0.7" stroke-width="1"/>
    <path d="M44 10 V46" stroke="currentColor" stroke-opacity="0.18" stroke-width="1"/>
  </svg>`,
  stretch: `<svg viewBox="0 0 88 56" fill="none" xmlns="http://www.w3.org/2000/svg">
    <line x1="16" y1="8" x2="16" y2="48" stroke="currentColor" stroke-opacity="0.4" stroke-width="1" stroke-dasharray="2.5 2"/>
    <line x1="28" y1="8" x2="28" y2="48" stroke="currentColor" stroke-width="1.3"/>
    <rect x="16" y="17" width="12" height="22" fill="currentColor" fill-opacity="0.24" stroke="currentColor" stroke-width="1.2"/>
    <path d="M28 17 C48 17 64 21.5 64 28 C64 34.5 48 39 28 39 Z" fill="currentColor" fill-opacity="0.78" stroke="currentColor" stroke-width="1.3"/>
  </svg>`,
  scale: `<svg viewBox="0 0 88 56" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="14" y="9" width="60" height="38" rx="1.5" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-opacity="0.5" stroke-width="1.15" stroke-dasharray="2.5 2"/>
    <rect x="22" y="14" width="44" height="28" rx="1" stroke="currentColor" stroke-width="1.3"/>
    <path d="M25 17 L17 11 M63 17 L71 11 M25 39 L17 45 M63 39 L71 45" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
  </svg>`,
  solid: `<svg viewBox="0 0 88 56" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="14" y="9" width="60" height="38" rx="1.5" fill="currentColor" fill-opacity="0.18" stroke="currentColor" stroke-opacity="0.45" stroke-width="1.1" stroke-dasharray="2.5 2"/>
    <rect x="23" y="15" width="42" height="26" fill="var(--bg-surface, #fff)" stroke="currentColor" stroke-width="1.3"/>
    <circle cx="44" cy="28" r="7" fill="currentColor" fill-opacity="0.25" stroke="currentColor" stroke-width="1.2"/>
  </svg>`
};

// ============================================================================
// Binary / Latin1 Helpers & PDF Box / Rotation Math
// ============================================================================

function uint8ToLatin1(u8: Uint8Array): string {
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < u8.length; i += CHUNK) {
    parts.push(String.fromCharCode.apply(null, Array.from(u8.subarray(i, i + CHUNK))));
  }
  return parts.join("");
}

function latin1ToUint8(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function fmtNum(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const rounded = Math.abs(n) < 1e-6 ? 0 : Number(n.toFixed(4));
  return String(rounded);
}

export function normalizeRot(angle: number): number {
  return ((Math.round(angle || 0) % 360) + 360) % 360;
}

export function readPdfBox(page: any, boxName: "TrimBox" | "BleedBox" | "CropBox" | "MediaBox"): PdfBoxRect | null {
  try {
    const raw = page?.node?.lookup?.(PDFLib.PDFName.of(boxName));
    if (!raw || !(raw instanceof PDFLib.PDFArray) || raw.size() < 4) return null;
    const vals: number[] = [];
    for (let i = 0; i < 4; i++) {
      const item = raw.lookup(i);
      const num =
        item && typeof (item as any).asNumber === "function"
          ? (item as any).asNumber()
          : item && typeof (item as any).numberValue === "function"
          ? (item as any).numberValue()
          : NaN;
      if (!Number.isFinite(num)) return null;
      vals.push(num);
    }
    const x = Math.min(vals[0], vals[2]);
    const y = Math.min(vals[1], vals[3]);
    const width = Math.abs(vals[2] - vals[0]);
    const height = Math.abs(vals[3] - vals[1]);
    if (width <= 0 || height <= 0) return null;
    return { x, y, width, height };
  } catch {
    return null;
  }
}

export function visualToPhysicalBleedPt(vis: BleedSidesMm, rot: number): BleedSidesMm {
  const r = normalizeRot(rot);
  if (r === 90) {
    return { left: vis.top, right: vis.bottom, bottom: vis.left, top: vis.right };
  }
  if (r === 180) {
    return { left: vis.right, right: vis.left, bottom: vis.top, top: vis.bottom };
  }
  if (r === 270) {
    return { left: vis.bottom, right: vis.top, bottom: vis.right, top: vis.left };
  }
  return { left: vis.left, right: vis.right, bottom: vis.bottom, top: vis.top };
}

export function physicalToVisualBleedPt(phys: BleedSidesMm, rot: number): BleedSidesMm {
  const r = normalizeRot(rot);
  if (r === 90) {
    return { top: phys.left, bottom: phys.right, left: phys.bottom, right: phys.top };
  }
  if (r === 180) {
    return { left: phys.right, right: phys.left, top: phys.bottom, bottom: phys.top };
  }
  if (r === 270) {
    return { bottom: phys.left, top: phys.right, right: phys.bottom, left: phys.top };
  }
  return { left: phys.left, right: phys.right, top: phys.top, bottom: phys.bottom };
}

export function resolveVisualBleedForPage(pageIndex: number, opts: BleedOptions): BleedSidesMm {
  const ov = opts.perPageOverrides?.[pageIndex];
  if (ov?.customSidesMm) {
    return {
      top: Math.max(0, ov.customSidesMm.top),
      bottom: Math.max(0, ov.customSidesMm.bottom),
      left: Math.max(0, ov.customSidesMm.left),
      right: Math.max(0, ov.customSidesMm.right)
    };
  }
  const b = Math.max(0, opts.bleedMm);
  if (opts.bindingPreset === "custom") {
    return {
      top: Math.max(0, opts.customSidesMm.top),
      bottom: Math.max(0, opts.customSidesMm.bottom),
      left: Math.max(0, opts.customSidesMm.left),
      right: Math.max(0, opts.customSidesMm.right)
    };
  }
  if (opts.bindingPreset === "saddle" || opts.bindingPreset === "perfect") {
    const spineVal = opts.bindingPreset === "perfect" ? Math.max(0, opts.spineBleedMm || 0) : 0;
    const isOddPageOneBased = pageIndex % 2 === 0; // P1 (idx 0) = odd page (recto)
    const spineOnLeft = opts.readingDir === "rtl" ? !isOddPageOneBased : isOddPageOneBased;
    return {
      top: b,
      bottom: b,
      left: spineOnLeft ? spineVal : b,
      right: spineOnLeft ? b : spineVal
    };
  }
  return { top: b, bottom: b, left: b, right: b };
}

export function parseHexRgb(hex: string): { r: number; g: number; b: number } {
  const clean = String(hex || "#ffffff").trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    return {
      r: parseInt(clean[0] + clean[0], 16) / 255,
      g: parseInt(clean[1] + clean[1], 16) / 255,
      b: parseInt(clean[2] + clean[2], 16) / 255
    };
  }
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return {
      r: parseInt(clean.slice(0, 2), 16) / 255,
      g: parseInt(clean.slice(2, 4), 16) / 255,
      b: parseInt(clean.slice(4, 6), 16) / 255
    };
  }
  return { r: 1, g: 1, b: 1 };
}

// ============================================================================
// Content Stream Tokenizer & 2D Affine Matrix Math
// ============================================================================

interface PdfToken {
  type: "num" | "name" | "str" | "hex" | "arrOpen" | "arrClose" | "dictOpen" | "dictClose" | "inlineImg" | "op" | "other";
  raw: string;
  wsBefore: string;
}

function isPdfWsCode(c: number): boolean {
  return c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
}

function isPdfDelimChar(ch: string): boolean {
  return ch === "(" || ch === ")" || ch === "<" || ch === ">" || ch === "[" || ch === "]" || ch === "{" || ch === "}" || ch === "/" || ch === "%";
}

function tokenizePdfContentStream(latin1: string): { tokens: PdfToken[]; trailingWs: string } {
  const len = latin1.length;
  let pos = 0;
  const tokens: PdfToken[] = [];
  let trailingWs = "";

  while (pos < len) {
    const wsStart = pos;
    while (pos < len) {
      const c = latin1.charCodeAt(pos);
      if (isPdfWsCode(c)) pos++;
      else if (c === 37) {
        while (pos < len && latin1.charCodeAt(pos) !== 10 && latin1.charCodeAt(pos) !== 13) pos++;
      } else break;
    }
    const wsBefore = latin1.slice(wsStart, pos);
    if (pos >= len) {
      trailingWs = wsBefore;
      break;
    }

    const ch = latin1[pos];
    if (ch === "(") {
      const start = pos++;
      let depth = 1;
      while (pos < len && depth > 0) {
        const cur = latin1[pos];
        if (cur === "\\") pos += 2;
        else {
          if (cur === "(") depth++;
          else if (cur === ")") depth--;
          pos++;
        }
      }
      tokens.push({ type: "str", raw: latin1.slice(start, pos), wsBefore });
    } else if (ch === "<") {
      if (latin1[pos + 1] === "<") {
        tokens.push({ type: "dictOpen", raw: "<<", wsBefore });
        pos += 2;
      } else {
        const start = pos++;
        while (pos < len && latin1[pos] !== ">") pos++;
        if (pos < len) pos++;
        tokens.push({ type: "hex", raw: latin1.slice(start, pos), wsBefore });
      }
    } else if (ch === ">") {
      if (latin1[pos + 1] === ">") {
        tokens.push({ type: "dictClose", raw: ">>", wsBefore });
        pos += 2;
      } else {
        tokens.push({ type: "other", raw: ">", wsBefore });
        pos++;
      }
    } else if (ch === "[") {
      tokens.push({ type: "arrOpen", raw: "[", wsBefore });
      pos++;
    } else if (ch === "]") {
      tokens.push({ type: "arrClose", raw: "]", wsBefore });
      pos++;
    } else if (ch === "{" || ch === "}" || ch === ")") {
      tokens.push({ type: "other", raw: ch, wsBefore });
      pos++;
    } else if (ch === "/") {
      const start = pos++;
      while (pos < len && !isPdfWsCode(latin1.charCodeAt(pos)) && !isPdfDelimChar(latin1[pos])) pos++;
      tokens.push({ type: "name", raw: latin1.slice(start, pos), wsBefore });
    } else {
      const start = pos;
      while (pos < len && !isPdfWsCode(latin1.charCodeAt(pos)) && !isPdfDelimChar(latin1[pos])) pos++;
      const word = latin1.slice(start, pos);

      if (word === "BI") {
        while (pos < len) {
          if (
            latin1[pos] === "I" &&
            latin1[pos + 1] === "D" &&
            pos > start &&
            (isPdfWsCode(latin1.charCodeAt(pos - 1)) || isPdfDelimChar(latin1[pos - 1])) &&
            (pos + 2 >= len || isPdfWsCode(latin1.charCodeAt(pos + 2)))
          ) {
            pos += 3;
            break;
          }
          pos++;
        }
        while (pos < len) {
          if (
            latin1[pos] === "E" &&
            latin1[pos + 1] === "I" &&
            isPdfWsCode(latin1.charCodeAt(pos - 1)) &&
            (pos + 2 >= len || isPdfWsCode(latin1.charCodeAt(pos + 2)) || isPdfDelimChar(latin1[pos + 2]))
          ) {
            pos += 2;
            break;
          }
          pos++;
        }
        tokens.push({ type: "inlineImg", raw: latin1.slice(start, pos), wsBefore });
      } else if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
        tokens.push({ type: "num", raw: word, wsBefore });
      } else {
        tokens.push({ type: "op", raw: word, wsBefore });
      }
    }
  }
  return { tokens, trailingWs };
}

function serializeTokens(tokens: PdfToken[], trailingWs = ""): string {
  let out = "";
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    let ws = t.wsBefore;
    if (i > 0 && ws === "") {
      const prev = tokens[i - 1];
      const needSep =
        (prev.type === "num" || prev.type === "op" || prev.type === "name") &&
        (t.type === "num" || t.type === "op");
      if (needSep) ws = " ";
    }
    out += ws + t.raw;
  }
  return out + trailingWs;
}

type Mat6 = [number, number, number, number, number, number];
const ID_MAT: Mat6 = [1, 0, 0, 1, 0, 0];

function mulMat(m1: Mat6, m2: Mat6): Mat6 {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5]
  ];
}

function applyMat(m: Mat6, x: number, y: number): { x: number; y: number } {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

function invertMat(m: Mat6): Mat6 | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-10) return null;
  const inv = 1 / det;
  return [
    m[3] * inv,
    -m[1] * inv,
    -m[2] * inv,
    m[0] * inv,
    (m[2] * m[5] - m[3] * m[4]) * inv,
    (m[1] * m[4] - m[0] * m[5]) * inv
  ];
}

export function readPageContentLatin1(pdfDoc: any, page: any): string {
  const parts: string[] = [];
  const decodeStreamObj = (obj: any) => {
    if (!obj) return;
    try {
      if (obj instanceof PDFLib.PDFRawStream) {
        parts.push(uint8ToLatin1(PDFLib.decodePDFRawStream(obj).decode()));
      } else if (obj instanceof PDFLib.PDFContentStream) {
        parts.push(uint8ToLatin1(obj.getUnencodedContents()));
      }
    } catch {
      // ignore undecodable stream
    }
  };

  const cEntry = page?.node?.get?.(PDFLib.PDFName.of("Contents"));
  if (cEntry instanceof PDFLib.PDFRef) {
    decodeStreamObj(pdfDoc.context.lookup(cEntry));
  } else {
    const resolved = page?.node?.lookup?.(PDFLib.PDFName.of("Contents"));
    if (resolved instanceof PDFLib.PDFArray) {
      for (let i = 0; i < resolved.size(); i++) {
        decodeStreamObj(pdfDoc.context.lookup(resolved.get(i)));
      }
    } else {
      decodeStreamObj(resolved);
    }
  }
  return parts.join("\n");
}

export function writePageContentLatin1(pdfDoc: any, page: any, latin1: string): void {
  const flated = pdfDoc.context.flateStream(latin1ToUint8(latin1));
  const ref = pdfDoc.context.register(flated);
  page.node.set(PDFLib.PDFName.of("Contents"), ref);
  if (page && "contentStream" in page) {
    page.contentStream = undefined;
    page.contentStreamRef = undefined;
  }
}

// ============================================================================
// Text Block Stripping (For Text-Free Mirror Layer)
// ============================================================================

export function stripTextBlocksFromStream(latin1: string): string {
  const { tokens, trailingWs } = tokenizePdfContentStream(latin1);
  const out: PdfToken[] = [];
  let inText = false;
  let bracketDepth = 0;

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === "arrOpen" || t.type === "dictOpen") bracketDepth++;
    else if (t.type === "arrClose" || t.type === "dictClose") bracketDepth = Math.max(0, bracketDepth - 1);

    if (bracketDepth === 0 && t.type === "op") {
      if (t.raw === "BT") {
        inText = true;
        continue;
      }
      if (t.raw === "ET") {
        inText = false;
        continue;
      }
    }
    if (!inText) out.push(t);
  }
  return serializeTokens(out, trailingWs);
}

function stripBleedArtifactsFromStream(latin1: string, trimBox: PdfBoxRect): string {
  const { tokens, trailingWs } = tokenizePdfContentStream(latin1);
  const out: PdfToken[] = [];
  let inText = false;
  let bracketDepth = 0;

  const ctmStack: Mat6[] = [];
  const lwStack: number[] = [];
  let ctm: Mat6 = [...ID_MAT];
  let lineWidth = 1.0;

  let pathMinX = Infinity;
  let pathMinY = Infinity;
  let pathMaxX = -Infinity;
  let pathMaxY = -Infinity;
  let pathHasPoints = false;

  const resetPath = () => {
    pathMinX = Infinity;
    pathMinY = Infinity;
    pathMaxX = -Infinity;
    pathMaxY = -Infinity;
    pathHasPoints = false;
  };

  const addPt = (lx: number, ly: number) => {
    const p = applyMat(ctm, lx, ly);
    if (p.x < pathMinX) pathMinX = p.x;
    if (p.x > pathMaxX) pathMaxX = p.x;
    if (p.y < pathMinY) pathMinY = p.y;
    if (p.y > pathMaxY) pathMaxY = p.y;
    pathHasPoints = true;
  };

  const touchesTrimEdge = () => {
    if (!pathHasPoints) return false;
    const tol = 2.0;
    const tL = trimBox.x;
    const tR = trimBox.x + trimBox.width;
    const tB = trimBox.y;
    const tT = trimBox.y + trimBox.height;
    return (
      Math.abs(pathMinX - tL) <= tol ||
      Math.abs(pathMaxX - tR) <= tol ||
      Math.abs(pathMinY - tB) <= tol ||
      Math.abs(pathMaxY - tT) <= tol
    );
  };

  const pendingNums: number[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === "arrOpen" || t.type === "dictOpen") bracketDepth++;
    else if (t.type === "arrClose" || t.type === "dictClose") bracketDepth = Math.max(0, bracketDepth - 1);

    if (bracketDepth === 0 && t.type === "op") {
      if (t.raw === "BT") {
        inText = true;
        pendingNums.length = 0;
        continue;
      }
      if (t.raw === "ET") {
        inText = false;
        pendingNums.length = 0;
        continue;
      }
    }
    if (inText) continue;

    if (bracketDepth === 0 && t.type === "num") {
      pendingNums.push(parseFloat(t.raw));
      out.push(t);
      continue;
    }

    if (bracketDepth === 0 && t.type === "op") {
      const op = t.raw;
      if (op === "q") {
        ctmStack.push([...ctm]);
        lwStack.push(lineWidth);
      } else if (op === "Q") {
        const prevM = ctmStack.pop();
        if (prevM) ctm = prevM;
        const prevLw = lwStack.pop();
        if (prevLw !== undefined) lineWidth = prevLw;
      } else if (op === "cm" && pendingNums.length >= 6) {
        ctm = mulMat(pendingNums.slice(-6) as Mat6, ctm);
      } else if (op === "w" && pendingNums.length >= 1) {
        lineWidth = Math.max(0, pendingNums[pendingNums.length - 1]);
      } else if (op === "re" && pendingNums.length >= 4) {
        const [rx, ry, rw, rh] = pendingNums.slice(-4);
        addPt(rx, ry);
        addPt(rx + rw, ry);
        addPt(rx + rw, ry + rh);
        addPt(rx, ry + rh);
      } else if ((op === "m" || op === "l") && pendingNums.length >= 2) {
        const [px, py] = pendingNums.slice(-2);
        addPt(px, py);
      } else if (op === "c" && pendingNums.length >= 6) {
        const [x1, y1, x2, y2, x3, y3] = pendingNums.slice(-6);
        addPt(x1, y1);
        addPt(x2, y2);
        addPt(x3, y3);
      } else if ((op === "v" || op === "y") && pendingNums.length >= 4) {
        const [x1, y1, x2, y2] = pendingNums.slice(-4);
        addPt(x1, y1);
        addPt(x2, y2);
      } else if (op === "B" || op === "b") {
        // Drop stroke on fill+stroke shapes so edge borders don't stretch into bleed
        out.push({ ...t, raw: "f" });
        resetPath();
        pendingNums.length = 0;
        continue;
      } else if (op === "B*" || op === "b*") {
        out.push({ ...t, raw: "f*" });
        resetPath();
        pendingNums.length = 0;
        continue;
      } else if (op === "S" || op === "s") {
        const ctmScale = Math.max(Math.hypot(ctm[0], ctm[1]), Math.hypot(ctm[2], ctm[3]), 1e-4);
        const effWidth = lineWidth * ctmScale;
        if (effWidth <= 3.5 && touchesTrimEdge()) {
          out.push({ ...t, raw: "n" });
          resetPath();
          pendingNums.length = 0;
          continue;
        }
        resetPath();
      } else if (op === "f" || op === "F" || op === "f*" || op === "n") {
        resetPath();
      }
      pendingNums.length = 0;
    } else if (bracketDepth === 0) {
      pendingNums.length = 0;
    }

    out.push(t);
  }
  return serializeTokens(out, trailingWs);
}

function stripBleedArtifactsFromDocResources(pdfDoc: any, page: any, trimBox?: PdfBoxRect): void {
  const visited = new Set<string>();
  const transformStream = (str: string) =>
    trimBox ? stripBleedArtifactsFromStream(str, trimBox) : stripTextBlocksFromStream(str);

  const stripRes = (resDict: any) => {
    if (!resDict || !(resDict instanceof PDFLib.PDFDict)) return;
    const xoDict = resDict.lookup(PDFLib.PDFName.of("XObject"));
    if (!xoDict || !(xoDict instanceof PDFLib.PDFDict)) return;
    for (const [, ref] of xoDict.entries()) {
      if (!(ref instanceof PDFLib.PDFRef)) continue;
      const rk = ref.toString();
      if (visited.has(rk)) continue;
      visited.add(rk);
      const xo = pdfDoc.context.lookup(ref);
      if (xo && xo instanceof PDFLib.PDFRawStream) {
        const sub = xo.dict.get(PDFLib.PDFName.of("Subtype"))?.toString();
        if (sub === "/Form") {
          try {
            const rawStr = uint8ToLatin1(PDFLib.decodePDFRawStream(xo).decode());
            const stripped = transformStream(rawStr);
            const newStream = pdfDoc.context.flateStream(latin1ToUint8(stripped));
            for (const [k, v] of xo.dict.entries()) {
              const ks = k.toString();
              if (ks !== "/Filter" && ks !== "/DecodeParms" && ks !== "/Length") {
                newStream.dict.set(k, v);
              }
            }
            pdfDoc.context.assign(ref, newStream);
            stripRes(xo.dict.lookup(PDFLib.PDFName.of("Resources")));
          } catch {
            // ignore
          }
        }
      }
    }
  };

  const mainStr = readPageContentLatin1(pdfDoc, page);
  writePageContentLatin1(pdfDoc, page, transformStream(mainStr));
  stripRes(page.node.lookup(PDFLib.PDFName.of("Resources")));
}

// ============================================================================
// Stage 1: Unclip Hidden Bleed + Edge Ink/Coverage Analysis
// ============================================================================

interface EdgeCoverage {
  hasHiddenBleed: boolean;
  coveredByHidden: { left: boolean; right: boolean; bottom: boolean; top: boolean };
  touchedEdges: { left: boolean; right: boolean; bottom: boolean; top: boolean };
}

export function unclipAndAnalyzeStream(
  latin1: string,
  trimBox: PdfBoxRect,
  bleedBox: PdfBoxRect,
  doUnclip: boolean
): { stream: string; unclippedCount: number; coverage: EdgeCoverage } {
  const { tokens, trailingWs } = tokenizePdfContentStream(latin1);
  const ctmStack: Mat6[] = [];
  const whiteStack: boolean[] = [];
  let ctm: Mat6 = [...ID_MAT];
  let isWhiteFill = false;
  let unclippedCount = 0;

  const coverage: EdgeCoverage = {
    hasHiddenBleed: false,
    coveredByHidden: { left: false, right: false, bottom: false, top: false },
    touchedEdges: { left: false, right: false, bottom: false, top: false }
  };

  // Track simple path bounding boxes for edge ink & hidden bleed detection
  let pathMinX = Infinity;
  let pathMinY = Infinity;
  let pathMaxX = -Infinity;
  let pathMaxY = -Infinity;
  let pathHasPoints = false;
  let pathReRect: { tokIdx: number; x: number; y: number; w: number; h: number } | null = null;
  let pathLinePts: { x: number; y: number }[] = [];

  const resetPathTracker = () => {
    pathMinX = Infinity;
    pathMinY = Infinity;
    pathMaxX = -Infinity;
    pathMaxY = -Infinity;
    pathHasPoints = false;
    pathReRect = null;
    pathLinePts = [];
  };

  const addPt = (lx: number, ly: number) => {
    const p = applyMat(ctm, lx, ly);
    if (p.x < pathMinX) pathMinX = p.x;
    if (p.x > pathMaxX) pathMaxX = p.x;
    if (p.y < pathMinY) pathMinY = p.y;
    if (p.y > pathMaxY) pathMaxY = p.y;
    pathHasPoints = true;
    return p;
  };

  const recordCoverage = (minX: number, minY: number, maxX: number, maxY: number) => {
    const touchTol = 3.0;
    const tL = trimBox.x;
    const tR = trimBox.x + trimBox.width;
    const tB = trimBox.y;
    const tT = trimBox.y + trimBox.height;

    if (minX <= tL + touchTol && maxX >= tL - touchTol && maxY > tB + 1 && minY < tT - 1) {
      coverage.touchedEdges.left = true;
      if (minX <= bleedBox.x + 0.8 && trimBox.x - bleedBox.x > 0.5) {
        coverage.coveredByHidden.left = true;
        coverage.hasHiddenBleed = true;
      }
    }
    if (maxX >= tR - touchTol && minX <= tR + touchTol && maxY > tB + 1 && minY < tT - 1) {
      coverage.touchedEdges.right = true;
      if (maxX >= bleedBox.x + bleedBox.width - 0.8 && bleedBox.x + bleedBox.width - tR > 0.5) {
        coverage.coveredByHidden.right = true;
        coverage.hasHiddenBleed = true;
      }
    }
    if (minY <= tB + touchTol && maxY >= tB - touchTol && maxX > tL + 1 && minX < tR - 1) {
      coverage.touchedEdges.bottom = true;
      if (minY <= bleedBox.y + 0.8 && trimBox.y - bleedBox.y > 0.5) {
        coverage.coveredByHidden.bottom = true;
        coverage.hasHiddenBleed = true;
      }
    }
    if (maxY >= tT - touchTol && minY <= tT + touchTol && maxX > tL + 1 && minX < tR - 1) {
      coverage.touchedEdges.top = true;
      if (maxY >= bleedBox.y + bleedBox.height - 0.8 && bleedBox.y + bleedBox.height - tT > 0.5) {
        coverage.coveredByHidden.top = true;
        coverage.hasHiddenBleed = true;
      }
    }
  };

  let bracketDepth = 0;
  let pendingNums: number[] = [];
  let pendingNumTokenIndices: number[] = [];
  let lastOpWasClip = false;

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === "arrOpen" || t.type === "dictOpen") bracketDepth++;
    else if (t.type === "arrClose" || t.type === "dictClose") bracketDepth = Math.max(0, bracketDepth - 1);

    if (bracketDepth > 0) continue;

    if (t.type === "num") {
      pendingNums.push(parseFloat(t.raw));
      pendingNumTokenIndices.push(i);
      continue;
    }

    if (t.type !== "op") {
      pendingNums = [];
      pendingNumTokenIndices = [];
      continue;
    }

    const op = t.raw;
    if (op === "q") {
      ctmStack.push([...ctm]);
      whiteStack.push(isWhiteFill);
      lastOpWasClip = false;
    } else if (op === "Q") {
      const prev = ctmStack.pop();
      if (prev) ctm = prev;
      const prevW = whiteStack.pop();
      if (prevW !== undefined) isWhiteFill = prevW;
      lastOpWasClip = false;
    } else if (op === "g" && pendingNums.length >= 1) {
      isWhiteFill = pendingNums[pendingNums.length - 1] >= 0.99;
      lastOpWasClip = false;
    } else if (op === "rg" && pendingNums.length >= 3) {
      const [r, g, b] = pendingNums.slice(-3);
      isWhiteFill = r >= 0.99 && g >= 0.99 && b >= 0.99;
      lastOpWasClip = false;
    } else if (op === "k" && pendingNums.length >= 4) {
      const [c, m, y, k] = pendingNums.slice(-4);
      isWhiteFill = c <= 0.01 && m <= 0.01 && y <= 0.01 && k <= 0.01;
      lastOpWasClip = false;
    } else if (op === "cm" && pendingNums.length >= 6) {
      const m: Mat6 = pendingNums.slice(-6) as Mat6;
      ctm = mulMat(m, ctm);
      lastOpWasClip = false;
    } else if (op === "re" && pendingNums.length >= 4) {
      const [rx, ry, rw, rh] = pendingNums.slice(-4);
      const p0 = addPt(rx, ry);
      addPt(rx + rw, ry);
      addPt(rx + rw, ry + rh);
      addPt(rx, ry + rh);
      if (!pathReRect && pathLinePts.length === 0) {
        pathReRect = { tokIdx: pendingNumTokenIndices[pendingNumTokenIndices.length - 4], x: rx, y: ry, w: rw, h: rh };
      } else {
        pathReRect = null;
      }
      void p0;
    } else if ((op === "m" || op === "l") && pendingNums.length >= 2) {
      const [px, py] = pendingNums.slice(-2);
      const p = addPt(px, py);
      pathLinePts.push(p);
      pathReRect = null;
    } else if (op === "c" && pendingNums.length >= 6) {
      const [x1, y1, x2, y2, x3, y3] = pendingNums.slice(-6);
      addPt(x1, y1);
      addPt(x2, y2);
      addPt(x3, y3);
      pathReRect = null;
    } else if ((op === "v" || op === "y") && pendingNums.length >= 4) {
      const [x1, y1, x2, y2] = pendingNums.slice(-4);
      addPt(x1, y1);
      addPt(x2, y2);
      pathReRect = null;
    } else if (op === "W" || op === "W*") {
      lastOpWasClip = true;
    } else if (op === "n") {
      if (doUnclip && lastOpWasClip && pathHasPoints && pathReRect) {
        const tol = 2.0;
        const matchesTrim =
          Math.abs(pathMinX - trimBox.x) <= tol &&
          Math.abs(pathMinY - trimBox.y) <= tol &&
          Math.abs(pathMaxX - (trimBox.x + trimBox.width)) <= tol &&
          Math.abs(pathMaxY - (trimBox.y + trimBox.height)) <= tol;
        if (matchesTrim) {
          const inv = invertMat(ctm);
          if (inv) {
            const pBL = applyMat(inv, bleedBox.x, bleedBox.y);
            const pTR = applyMat(inv, bleedBox.x + bleedBox.width, bleedBox.y + bleedBox.height);
            const pTL = applyMat(inv, bleedBox.x, bleedBox.y + bleedBox.height);
            const pBR = applyMat(inv, bleedBox.x + bleedBox.width, bleedBox.y);
            const nx = Math.min(pBL.x, pTR.x, pTL.x, pBR.x);
            const ny = Math.min(pBL.y, pTR.y, pTL.y, pBR.y);
            const nw = Math.max(pBL.x, pTR.x, pTL.x, pBR.x) - nx;
            const nh = Math.max(pBL.y, pTR.y, pTL.y, pBR.y) - ny;
            const idx0 = pathReRect.tokIdx;
            tokens[idx0].raw = fmtNum(nx);
            tokens[idx0 + 1].raw = fmtNum(ny);
            tokens[idx0 + 2].raw = fmtNum(nw);
            tokens[idx0 + 3].raw = fmtNum(nh);
            unclippedCount++;
          }
        }
      }
      resetPathTracker();
      lastOpWasClip = false;
    } else if (op === "f" || op === "F" || op === "f*" || op === "S" || op === "s" || op === "B" || op === "B*" || op === "b" || op === "b*") {
      if (pathHasPoints) {
        const isExactTrimWhiteRect =
          isWhiteFill &&
          (op === "f" || op === "F" || op === "f*") &&
          pathMaxX - pathMinX >= trimBox.width * 0.94 &&
          pathMaxY - pathMinY >= trimBox.height * 0.94;
        if (!isExactTrimWhiteRect) {
          recordCoverage(pathMinX, pathMinY, pathMaxX, pathMaxY);
        }
      }
      resetPathTracker();
      lastOpWasClip = false;
    } else if (op === "Do") {
      // An image or Form XObject drawn via current CTM unit square [0,1]x[0,1] or local space
      const p0 = applyMat(ctm, 0, 0);
      const p1 = applyMat(ctm, 1, 0);
      const p2 = applyMat(ctm, 1, 1);
      const p3 = applyMat(ctm, 0, 1);
      const minX = Math.min(p0.x, p1.x, p2.x, p3.x);
      const maxX = Math.max(p0.x, p1.x, p2.x, p3.x);
      const minY = Math.min(p0.y, p1.y, p2.y, p3.y);
      const maxY = Math.max(p0.y, p1.y, p2.y, p3.y);
      if (maxX - minX > 4 && maxY - minY > 4) {
        recordCoverage(minX, minY, maxX, maxY);
      }
      lastOpWasClip = false;
    } else {
      lastOpWasClip = false;
    }

    pendingNums = [];
    pendingNumTokenIndices = [];
  }

  return {
    stream: doUnclip && unclippedCount > 0 ? serializeTokens(tokens, trailingWs) : latin1,
    unclippedCount,
    coverage
  };
}

// ============================================================================
// Stage 2: Vector Path & Cubic Bezier Extrapolation (Effect B, Capped at BleedBox)
// ============================================================================

interface Pt {
  x: number;
  y: number;
}

type PathSeg =
  | { kind: "line"; p0: Pt; p1: Pt }
  | { kind: "cubic"; p0: Pt; p1: Pt; p2: Pt; p3: Pt };

interface Subpath {
  segments: PathSeg[];
  closed: boolean;
  wasRect?: boolean;
}

type EdgeName = "left" | "right" | "bottom" | "top";

function distPt(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function evalCubic(p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: number): Pt {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return {
    x: mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x,
    y: mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y
  };
}

function evalCubicDeriv(p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: number): Pt {
  const mt = 1 - t;
  return {
    x: 3 * mt * mt * (p1.x - p0.x) + 6 * mt * t * (p2.x - p1.x) + 3 * t * t * (p3.x - p2.x),
    y: 3 * mt * mt * (p1.y - p0.y) + 6 * mt * t * (p2.y - p1.y) + 3 * t * t * (p3.y - p2.y)
  };
}

/**
 * Exact C^2 reparameterization of cubic Bezier C(t) for t in [1, 1 + s] (s > 0).
 * Returns new control points Q0..Q3 for u in [0, 1] where Q0 = C(1) and Q3 = C(1 + s).
 */
function extrapolateCubicForwardPts(p0: Pt, p1: Pt, p2: Pt, p3: Pt, s: number): [Pt, Pt, Pt, Pt] {
  const d1x = p3.x - p2.x;
  const d1y = p3.y - p2.y;
  const d2x = p3.x - 2 * p2.x + p1.x;
  const d2y = p3.y - 2 * p2.y + p1.y;
  const d3x = p3.x - 3 * p2.x + 3 * p1.x - p0.x;
  const d3y = p3.y - 3 * p2.y + 3 * p1.y - p0.y;
  const s2 = s * s;
  const s3 = s2 * s;

  const q0: Pt = { x: p3.x, y: p3.y };
  const q1: Pt = { x: p3.x + s * d1x, y: p3.y + s * d1y };
  const q2: Pt = { x: p3.x + 2 * s * d1x + s2 * d2x, y: p3.y + 2 * s * d1y + s2 * d2y };
  const q3: Pt = {
    x: p3.x + 3 * s * d1x + 3 * s2 * d2x + s3 * d3x,
    y: p3.y + 3 * s * d1y + 3 * s2 * d2y + s3 * d3y
  };
  return [q0, q1, q2, q3];
}

function getEdgeCoord(box: PdfBoxRect, edge: EdgeName): number {
  if (edge === "left") return box.x;
  if (edge === "right") return box.x + box.width;
  if (edge === "bottom") return box.y;
  return box.y + box.height;
}

function outwardNormal(edge: EdgeName): Pt {
  if (edge === "left") return { x: -1, y: 0 };
  if (edge === "right") return { x: 1, y: 0 };
  if (edge === "bottom") return { x: 0, y: -1 };
  return { x: 0, y: 1 };
}

function signedOutwardDist(pt: Pt, trimBox: PdfBoxRect, edge: EdgeName): number {
  if (edge === "left") return trimBox.x - pt.x;
  if (edge === "right") return pt.x - (trimBox.x + trimBox.width);
  if (edge === "bottom") return trimBox.y - pt.y;
  return pt.y - (trimBox.y + trimBox.height);
}

function isPtOnEdge(pt: Pt, trimBox: PdfBoxRect, edge: EdgeName, tol = 1.8): boolean {
  if (edge === "left") {
    return Math.abs(pt.x - trimBox.x) <= tol && pt.y >= trimBox.y - tol && pt.y <= trimBox.y + trimBox.height + tol;
  }
  if (edge === "right") {
    return (
      Math.abs(pt.x - (trimBox.x + trimBox.width)) <= tol &&
      pt.y >= trimBox.y - tol &&
      pt.y <= trimBox.y + trimBox.height + tol
    );
  }
  if (edge === "bottom") {
    return Math.abs(pt.y - trimBox.y) <= tol && pt.x >= trimBox.x - tol && pt.x <= trimBox.x + trimBox.width + tol;
  }
  return (
    Math.abs(pt.y - (trimBox.y + trimBox.height)) <= tol &&
    pt.x >= trimBox.x - tol &&
    pt.x <= trimBox.x + trimBox.width + tol
  );
}

function isSegOnEdge(seg: PathSeg, trimBox: PdfBoxRect, edge: EdgeName, tol = 1.8): boolean {
  if (seg.kind === "line") {
    return isPtOnEdge(seg.p0, trimBox, edge, tol) && isPtOnEdge(seg.p1, trimBox, edge, tol);
  }
  const mid = evalCubic(seg.p0, seg.p1, seg.p2, seg.p3, 0.5);
  return (
    isPtOnEdge(seg.p0, trimBox, edge, tol) &&
    isPtOnEdge(seg.p3, trimBox, edge, tol) &&
    isPtOnEdge(mid, trimBox, edge, tol)
  );
}

function clampPtToBox(pt: Pt, box: PdfBoxRect): Pt {
  return {
    x: Math.max(box.x, Math.min(box.x + box.width, pt.x)),
    y: Math.max(box.y, Math.min(box.y + box.height, pt.y))
  };
}

function intersectSegWithLine(a: Pt, b: Pt, p: Pt, q: Pt): Pt | null {
  const r = { x: b.x - a.x, y: b.y - a.y };
  const s = { x: q.x - p.x, y: q.y - p.y };
  const denom = r.x * s.y - r.y * s.x;
  if (Math.abs(denom) < 1e-8) return null;
  const u = ((p.x - a.x) * r.y - (p.y - a.y) * r.x) / denom;
  const t = ((p.x - a.x) * s.y - (p.y - a.y) * s.x) / denom;
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
    return { x: a.x + t * r.x, y: a.y + t * r.y };
  }
  return null;
}

function findExtrapolationIntersection(segA: PathSeg, segB: PathSeg): { tA: number; tB: number; pt: Pt } | null {
  const steps = 14;
  const sample = (seg: PathSeg, t: number): Pt =>
    seg.kind === "line"
      ? { x: seg.p0.x + t * (seg.p1.x - seg.p0.x), y: seg.p0.y + t * (seg.p1.y - seg.p0.y) }
      : evalCubic(seg.p0, seg.p1, seg.p2, seg.p3, t);

  for (let i = 0; i < steps; i++) {
    const tA0 = i / steps;
    const tA1 = (i + 1) / steps;
    const a0 = sample(segA, tA0);
    const a1 = sample(segA, tA1);
    for (let j = 0; j < steps; j++) {
      const tB0 = j / steps;
      const tB1 = (j + 1) / steps;
      const b0 = sample(segB, tB0);
      const b1 = sample(segB, tB1);
      const hit = intersectSegWithLine(a0, a1, b0, b1);
      if (hit) {
        return { tA: (tA0 + tA1) / 2, tB: (tB0 + tB1) / 2, pt: hit };
      }
    }
  }
  return null;
}

function splitCubicAt(p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: number): [[Pt, Pt, Pt, Pt], [Pt, Pt, Pt, Pt]] {
  const lerp = (a: Pt, b: Pt): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const a0 = lerp(p0, p1);
  const a1 = lerp(p1, p2);
  const a2 = lerp(p2, p3);
  const b0 = lerp(a0, a1);
  const b1 = lerp(a1, a2);
  const c0 = lerp(b0, b1);
  return [
    [p0, a0, b0, c0],
    [c0, b1, a2, p3]
  ];
}

function extrapolateForwardIntoBleed(
  seg: PathSeg,
  edge: EdgeName,
  trimBox: PdfBoxRect,
  bleedBox: PdfBoxRect
): { extSeg: PathSeg; endPt: Pt; stoppedAtWall: boolean } {
  const bleedDepth = Math.max(0.1, signedOutwardDist(
    edge === "left"
      ? { x: bleedBox.x, y: trimBox.y }
      : edge === "right"
      ? { x: bleedBox.x + bleedBox.width, y: trimBox.y }
      : edge === "bottom"
      ? { x: trimBox.x, y: bleedBox.y }
      : { x: trimBox.x, y: bleedBox.y + bleedBox.height },
    trimBox,
    edge
  ));
  const n = outwardNormal(edge);
  const endPtOriginal = seg.kind === "line" ? seg.p1 : seg.p3;

  // Tangent at t = 1 going forward
  let tang: Pt;
  if (seg.kind === "line") {
    tang = { x: seg.p1.x - seg.p0.x, y: seg.p1.y - seg.p0.y };
  } else {
    tang = evalCubicDeriv(seg.p0, seg.p1, seg.p2, seg.p3, 1);
    if (Math.hypot(tang.x, tang.y) < 1e-4) {
      const prev = evalCubic(seg.p0, seg.p1, seg.p2, seg.p3, 0.92);
      tang = { x: seg.p3.x - prev.x, y: seg.p3.y - prev.y };
    }
  }
  const tangLen = Math.hypot(tang.x, tang.y);
  const outDot = tang.x * n.x + tang.y * n.y;

  // If tangent points inward or nearly parallel to the trim edge, extend cleanly along outward normal
  if (tangLen < 1e-5 || outDot <= tangLen * 0.08) {
    const target: Pt = {
      x: edge === "left" || edge === "right" ? getEdgeCoord(bleedBox, edge) : endPtOriginal.x,
      y: edge === "bottom" || edge === "top" ? getEdgeCoord(bleedBox, edge) : endPtOriginal.y
    };
    const clamped = clampPtToBox(target, bleedBox);
    return {
      extSeg: { kind: "line", p0: endPtOriginal, p1: clamped },
      endPt: clamped,
      stoppedAtWall: true
    };
  }

  if (seg.kind === "line") {
    const scale = bleedDepth / outDot;
    const rawTarget = {
      x: endPtOriginal.x + tang.x * scale,
      y: endPtOriginal.y + tang.y * scale
    };
    // Also clip against lateral bleedBox bounds if line exits sideways
    let bestT = 1.0;
    if (rawTarget.x < bleedBox.x && rawTarget.x !== endPtOriginal.x) {
      bestT = Math.min(bestT, (bleedBox.x - endPtOriginal.x) / (rawTarget.x - endPtOriginal.x));
    }
    if (rawTarget.x > bleedBox.x + bleedBox.width && rawTarget.x !== endPtOriginal.x) {
      bestT = Math.min(bestT, (bleedBox.x + bleedBox.width - endPtOriginal.x) / (rawTarget.x - endPtOriginal.x));
    }
    if (rawTarget.y < bleedBox.y && rawTarget.y !== endPtOriginal.y) {
      bestT = Math.min(bestT, (bleedBox.y - endPtOriginal.y) / (rawTarget.y - endPtOriginal.y));
    }
    if (rawTarget.y > bleedBox.y + bleedBox.height && rawTarget.y !== endPtOriginal.y) {
      bestT = Math.min(bestT, (bleedBox.y + bleedBox.height - endPtOriginal.y) / (rawTarget.y - endPtOriginal.y));
    }
    bestT = Math.max(0, bestT);
    const target = clampPtToBox(
      {
        x: endPtOriginal.x + (rawTarget.x - endPtOriginal.x) * bestT,
        y: endPtOriginal.y + (rawTarget.y - endPtOriginal.y) * bestT
      },
      bleedBox
    );
    return {
      extSeg: { kind: "line", p0: endPtOriginal, p1: target },
      endPt: target,
      stoppedAtWall: true
    };
  }

  // Cubic Bezier C^2 extrapolation along C(1 + s)
  const { p0, p1, p2, p3 } = seg;
  const maxS = 4.0;
  const steps = 80;
  let prevS = 0;
  let prevD = signedOutwardDist(p3, trimBox, edge);
  let hitS: number | null = null;
  let turnaroundS: number | null = null;

  for (let k = 1; k <= steps; k++) {
    const s = (maxS * k) / steps;
    const [, , , q3] = extrapolateCubicForwardPts(p0, p1, p2, p3, s);
    const d = signedOutwardDist(q3, trimBox, edge);

    // Check lateral BleedBox bounds too
    const outOfLateral =
      q3.x < bleedBox.x - 0.05 ||
      q3.x > bleedBox.x + bleedBox.width + 0.05 ||
      q3.y < bleedBox.y - 0.05 ||
      q3.y > bleedBox.y + bleedBox.height + 0.05;

    if (d >= bleedDepth || outOfLateral) {
      // Bisection between prevS and s to land cleanly on the BleedBox boundary
      let lo = prevS;
      let hi = s;
      for (let b = 0; b < 22; b++) {
        const mid = 0.5 * (lo + hi);
        const [, , , mPt] = extrapolateCubicForwardPts(p0, p1, p2, p3, mid);
        const md = signedOutwardDist(mPt, trimBox, edge);
        const mOutLat =
          mPt.x < bleedBox.x ||
          mPt.x > bleedBox.x + bleedBox.width ||
          mPt.y < bleedBox.y ||
          mPt.y > bleedBox.y + bleedBox.height;
        if (md >= bleedDepth || mOutLat) hi = mid;
        else lo = mid;
      }
      hitS = 0.5 * (lo + hi);
      break;
    }

    if (d < prevD - 1e-4) {
      // Curve reached its furthest outward apex inside the 3mm bleed zone and began turning back
      turnaroundS = prevS;
      break;
    }

    prevS = s;
    prevD = d;
  }

  if (hitS !== null) {
    const [q0, q1, q2, q3] = extrapolateCubicForwardPts(p0, p1, p2, p3, hitS);
    // Clamp control points softly so the curve never bulges outside BleedBox
    const cq1 = clampPtToBox(q1, bleedBox);
    const cq2 = clampPtToBox(q2, bleedBox);
    const cq3 = clampPtToBox(q3, bleedBox);
    return {
      extSeg: { kind: "cubic", p0: q0, p1: cq1, p2: cq2, p3: cq3 },
      endPt: cq3,
      stoppedAtWall: true
    };
  }

  if (turnaroundS !== null && turnaroundS > 0.02) {
    const [q0, q1, q2, q3] = extrapolateCubicForwardPts(p0, p1, p2, p3, turnaroundS);
    return {
      extSeg: {
        kind: "cubic",
        p0: q0,
        p1: clampPtToBox(q1, bleedBox),
        p2: clampPtToBox(q2, bleedBox),
        p3: clampPtToBox(q3, bleedBox)
      },
      endPt: clampPtToBox(q3, bleedBox),
      stoppedAtWall: false
    };
  }

  // Fallback linear tangent extension to BleedBox
  const scale = bleedDepth / outDot;
  const target = clampPtToBox(
    { x: p3.x + tang.x * scale, y: p3.y + tang.y * scale },
    bleedBox
  );
  return {
    extSeg: { kind: "line", p0: p3, p1: target },
    endPt: target,
    stoppedAtWall: true
  };
}

function reverseSeg(seg: PathSeg): PathSeg {
  if (seg.kind === "line") return { kind: "line", p0: seg.p1, p1: seg.p0 };
  return { kind: "cubic", p0: seg.p3, p1: seg.p2, p2: seg.p1, p3: seg.p0 };
}

function extrapolateBackwardIntoBleed(
  seg: PathSeg,
  edge: EdgeName,
  trimBox: PdfBoxRect,
  bleedBox: PdfBoxRect
): { extSeg: PathSeg; startPt: Pt; stoppedAtWall: boolean } {
  const revRes = extrapolateForwardIntoBleed(reverseSeg(seg), edge, trimBox, bleedBox);
  return {
    extSeg: reverseSeg(revRes.extSeg),
    startPt: revRes.endPt,
    stoppedAtWall: revRes.stoppedAtWall
  };
}

function isSubpathAxisAlignedRect(sub: Subpath): { minX: number; minY: number; maxX: number; maxY: number } | null {
  if (sub.wasRect && sub.segments.length === 4) {
    const xs = sub.segments.map((s) => s.p0.x);
    const ys = sub.segments.map((s) => s.p0.y);
    return {
      minX: Math.min(...xs),
      minY: Math.min(...ys),
      maxX: Math.max(...xs),
      maxY: Math.max(...ys)
    };
  }
  if (!sub.closed || sub.segments.length !== 4) return null;
  if (!sub.segments.every((s) => s.kind === "line")) return null;
  let horiz = 0;
  let vert = 0;
  for (const s of sub.segments) {
    if (Math.abs(s.p0.y - s.p1.y) <= 0.3 && Math.abs(s.p0.x - s.p1.x) > 0.5) horiz++;
    else if (Math.abs(s.p0.x - s.p1.x) <= 0.3 && Math.abs(s.p0.y - s.p1.y) > 0.5) vert++;
  }
  if (horiz === 2 && vert === 2) {
    const xs = sub.segments.map((s) => s.p0.x);
    const ys = sub.segments.map((s) => s.p0.y);
    return {
      minX: Math.min(...xs),
      minY: Math.min(...ys),
      maxX: Math.max(...xs),
      maxY: Math.max(...ys)
    };
  }
  return null;
}

function subpathBBox(sub: Subpath): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of sub.segments) {
    const pts = s.kind === "line" ? [s.p0, s.p1] : [s.p0, s.p1, s.p2, s.p3];
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  return { minX, minY, maxX, maxY };
}

function extrapolateSubpathOnEdge(
  sub: Subpath,
  edge: EdgeName,
  trimBox: PdfBoxRect,
  bleedBox: PdfBoxRect
): boolean {
  const segs = sub.segments;
  if (!segs.length) return false;
  const n = segs.length;
  const onEdge = segs.map((s) => isSegOnEdge(s, trimBox, edge, 1.8));
  const countOn = onEdge.filter(Boolean).length;

  // Case A: Closed subpath has one or more segments lying flat on the trim boundary (cut-off shape!)
  if (sub.closed && countOn > 0 && countOn < n) {
    // Check edge contact span to avoid stretching tiny glyphs/dots
    let minSpan = Infinity;
    let maxSpan = -Infinity;
    for (let i = 0; i < n; i++) {
      if (!onEdge[i]) continue;
      const seg = segs[i];
      const a = seg.p0;
      const b = seg.kind === "line" ? seg.p1 : seg.p3;
      const cA = edge === "left" || edge === "right" ? a.y : a.x;
      const cB = edge === "left" || edge === "right" ? b.y : b.x;
      minSpan = Math.min(minSpan, cA, cB);
      maxSpan = Math.max(maxSpan, cA, cB);
    }
    if (maxSpan - minSpan < 2.5) return false;

    // Find runs of consecutive true in circular array `onEdge`
    // Start rotation from a `false` element so runs aren't split across wraparound
    const firstFalse = onEdge.indexOf(false);
    const rotatedSegs: PathSeg[] = [];
    const rotatedOn: boolean[] = [];
    for (let k = 0; k < n; k++) {
      const idx = (firstFalse + k) % n;
      rotatedSegs.push(segs[idx]);
      rotatedOn.push(onEdge[idx]);
    }

    const outSegs: PathSeg[] = [];
    let modified = false;
    let i = 0;
    while (i < n) {
      if (!rotatedOn[i]) {
        outSegs.push(rotatedSegs[i]);
        i++;
        continue;
      }
      // Run of onEdge segments [runStart .. runEnd]
      const runStart = i;
      while (i < n && rotatedOn[i]) i++;
      const runEnd = i - 1;

      const sIn = outSegs[outSegs.length - 1]; // immediately preceding non-edge segment
      const nextIdx = i < n ? i : 0; // immediately following non-edge segment (wraps to 0 if at end)
      const sOut = rotatedSegs[nextIdx];

      if (sIn && sOut) {
        const fwd = extrapolateForwardIntoBleed(sIn, edge, trimBox, bleedBox);
        const bwd = extrapolateBackwardIntoBleed(sOut, edge, trimBox, bleedBox);

        // Check if fwd and bwd curves intersect inside the bleed band before reaching the bleed wall
        const inter = findExtrapolationIntersection(fwd.extSeg, bwd.extSeg);
        if (inter && signedOutwardDist(inter.pt, trimBox, edge) > 0.2) {
          const trimFwd =
            fwd.extSeg.kind === "cubic"
              ? (() => {
                  const [first] = splitCubicAt(
                    fwd.extSeg.p0,
                    fwd.extSeg.p1,
                    fwd.extSeg.p2,
                    fwd.extSeg.p3,
                    Math.min(1, Math.max(0.05, inter.tA))
                  );
                  return { kind: "cubic" as const, p0: first[0], p1: first[1], p2: first[2], p3: inter.pt };
                })()
              : { kind: "line" as const, p0: fwd.extSeg.p0, p1: inter.pt };

          const trimBwd =
            bwd.extSeg.kind === "cubic"
              ? (() => {
                  const [, second] = splitCubicAt(
                    bwd.extSeg.p0,
                    bwd.extSeg.p1,
                    bwd.extSeg.p2,
                    bwd.extSeg.p3,
                    Math.min(0.95, Math.max(0, inter.tB))
                  );
                  return { kind: "cubic" as const, p0: inter.pt, p1: second[1], p2: second[2], p3: second[3] };
                })()
              : { kind: "line" as const, p0: inter.pt, p1: bwd.extSeg.p1 };

          outSegs.push(trimFwd, trimBwd);
        } else {
          outSegs.push(fwd.extSeg);
          if (distPt(fwd.endPt, bwd.startPt) > 0.05) {
            outSegs.push({ kind: "line", p0: fwd.endPt, p1: bwd.startPt });
          }
          outSegs.push(bwd.extSeg);
        }
        modified = true;
      } else {
        for (let k = runStart; k <= runEnd; k++) outSegs.push(rotatedSegs[k]);
      }
    }

    if (modified) {
      sub.segments = outSegs;
      return true;
    }
  }

  // Case B: Open stroked path whose start or end touches the trim boundary
  if (!sub.closed && segs.length >= 1) {
    let modified = false;
    const first = segs[0];
    if (isPtOnEdge(first.p0, trimBox, edge, 1.8)) {
      const bwd = extrapolateBackwardIntoBleed(first, edge, trimBox, bleedBox);
      if (distPt(bwd.startPt, first.p0) > 0.2) {
        segs.unshift(bwd.extSeg);
        modified = true;
      }
    }
    const last = segs[segs.length - 1];
    const lastEnd = last.kind === "line" ? last.p1 : last.p3;
    if (isPtOnEdge(lastEnd, trimBox, edge, 1.8)) {
      const fwd = extrapolateForwardIntoBleed(last, edge, trimBox, bleedBox);
      if (distPt(lastEnd, fwd.endPt) > 0.2) {
        segs.push(fwd.extSeg);
        modified = true;
      }
    }
    return modified;
  }

  return false;
}

function extrapolateSubpath(
  sub: Subpath,
  trimBox: PdfBoxRect,
  bleedBox: PdfBoxRect,
  physPt: BleedSidesMm,
  skipWhitePageRect: boolean,
  isWhiteFill: boolean
): boolean {
  if (!sub.segments.length) return false;
  const bb = subpathBBox(sub);
  const w = bb.maxX - bb.minX;
  const h = bb.maxY - bb.minY;
  // Guard tiny glyphs / dots
  if (w < 6 && h < 6) return false;

  // Skip pure-white full-page background rectangle when requested (keeps smart mirror layers visible underneath)
  if (
    skipWhitePageRect &&
    isWhiteFill &&
    w >= trimBox.width * 0.94 &&
    h >= trimBox.height * 0.94
  ) {
    return false;
  }

  // Axis-aligned rectangle fast path (expands touching edges cleanly to bleedBox, including corners)
  const rect = isSubpathAxisAlignedRect(sub);
  if (rect) {
    const tol = 1.8;
    let nx0 = rect.minX;
    let ny0 = rect.minY;
    let nx1 = rect.maxX;
    let ny1 = rect.maxY;
    let changed = false;

    if (physPt.left > 0.1 && Math.abs(rect.minX - trimBox.x) <= tol) {
      nx0 = bleedBox.x;
      changed = true;
    }
    if (physPt.right > 0.1 && Math.abs(rect.maxX - (trimBox.x + trimBox.width)) <= tol) {
      nx1 = bleedBox.x + bleedBox.width;
      changed = true;
    }
    if (physPt.bottom > 0.1 && Math.abs(rect.minY - trimBox.y) <= tol) {
      ny0 = bleedBox.y;
      changed = true;
    }
    if (physPt.top > 0.1 && Math.abs(rect.maxY - (trimBox.y + trimBox.height)) <= tol) {
      ny1 = bleedBox.y + bleedBox.height;
      changed = true;
    }
    if (changed) {
      const p0 = { x: nx0, y: ny0 };
      const p1 = { x: nx1, y: ny0 };
      const p2 = { x: nx1, y: ny1 };
      const p3 = { x: nx0, y: ny1 };
      sub.segments = [
        { kind: "line", p0, p1 },
        { kind: "line", p0: p1, p1: p2 },
        { kind: "line", p0: p2, p1: p3 },
        { kind: "line", p0: p3, p1: p0 }
      ];
      sub.closed = true;
      sub.wasRect = true;
      return true;
    }
    return false;
  }

  // Ensure closed subpaths have an explicit closing line segment if lastPt != firstPt
  if (sub.closed && sub.segments.length >= 1) {
    const firstPt = sub.segments[0].p0;
    const lastSeg = sub.segments[sub.segments.length - 1];
    const lastPt = lastSeg.kind === "line" ? lastSeg.p1 : lastSeg.p3;
    if (distPt(lastPt, firstPt) > 0.15) {
      sub.segments.push({ kind: "line", p0: lastPt, p1: firstPt });
    }
  }

  let anyModified = false;
  const activeEdges: EdgeName[] = [];
  if (physPt.left > 0.1) activeEdges.push("left");
  if (physPt.right > 0.1) activeEdges.push("right");
  if (physPt.bottom > 0.1) activeEdges.push("bottom");
  if (physPt.top > 0.1) activeEdges.push("top");

  for (const edge of activeEdges) {
    if (extrapolateSubpathOnEdge(sub, edge, trimBox, bleedBox)) {
      anyModified = true;
    }
  }
  return anyModified;
}

const PATH_OPS = new Set(["m", "l", "c", "v", "y", "re", "h"]);
const PAINT_OPS = new Set(["f", "F", "f*", "S", "s", "B", "B*", "b", "b*"]);

export function extrapolateVectorsInStream(
  latin1: string,
  trimBox: PdfBoxRect,
  bleedBox: PdfBoxRect,
  physPt: BleedSidesMm,
  skipWhitePageRect = true
): { stream: string; extrapolatedPaths: number } {
  const { tokens, trailingWs } = tokenizePdfContentStream(latin1);
  const ctmStack: Mat6[] = [];
  const fillWhiteStack: boolean[] = [];
  let ctm: Mat6 = [...ID_MAT];
  let isWhiteFill = false;

  const outTokens: PdfToken[] = [];
  let extrapolatedPaths = 0;

  // Buffer tokens belonging to the current in-progress path construction
  let pathBufTokens: PdfToken[] = [];
  let subpaths: Subpath[] = [];
  let curSub: Subpath | null = null;
  let curPt: Pt = { x: 0, y: 0 };
  let startPt: Pt = { x: 0, y: 0 };

  const flushPathBufferVerbatim = () => {
    for (const pt of pathBufTokens) outTokens.push(pt);
    pathBufTokens = [];
    subpaths = [];
    curSub = null;
  };

  let bracketDepth = 0;
  let operandBuf: PdfToken[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === "arrOpen" || t.type === "dictOpen") bracketDepth++;
    else if (t.type === "arrClose" || t.type === "dictClose") bracketDepth = Math.max(0, bracketDepth - 1);

    if (bracketDepth > 0 || t.type !== "op") {
      operandBuf.push(t);
      continue;
    }

    const op = t.raw;

    if (PATH_OPS.has(op)) {
      // Append operand tokens + op to pathBufTokens, and also parse geometry in page space
      const nums = operandBuf.filter((x) => x.type === "num").map((x) => parseFloat(x.raw));
      pathBufTokens.push(...operandBuf, t);
      operandBuf = [];

      if (op === "m" && nums.length >= 2) {
        const p = applyMat(ctm, nums[nums.length - 2], nums[nums.length - 1]);
        curSub = { segments: [], closed: false };
        subpaths.push(curSub);
        curPt = p;
        startPt = p;
      } else if (op === "l" && nums.length >= 2 && curSub) {
        const p = applyMat(ctm, nums[nums.length - 2], nums[nums.length - 1]);
        curSub.segments.push({ kind: "line", p0: curPt, p1: p });
        curPt = p;
      } else if (op === "c" && nums.length >= 6 && curSub) {
        const p1 = applyMat(ctm, nums[nums.length - 6], nums[nums.length - 5]);
        const p2 = applyMat(ctm, nums[nums.length - 4], nums[nums.length - 3]);
        const p3 = applyMat(ctm, nums[nums.length - 2], nums[nums.length - 1]);
        curSub.segments.push({ kind: "cubic", p0: curPt, p1, p2, p3 });
        curPt = p3;
      } else if (op === "v" && nums.length >= 4 && curSub) {
        const p2 = applyMat(ctm, nums[nums.length - 4], nums[nums.length - 3]);
        const p3 = applyMat(ctm, nums[nums.length - 2], nums[nums.length - 1]);
        curSub.segments.push({ kind: "cubic", p0: curPt, p1: curPt, p2, p3 });
        curPt = p3;
      } else if (op === "y" && nums.length >= 4 && curSub) {
        const p1 = applyMat(ctm, nums[nums.length - 4], nums[nums.length - 3]);
        const p3 = applyMat(ctm, nums[nums.length - 2], nums[nums.length - 1]);
        curSub.segments.push({ kind: "cubic", p0: curPt, p1, p2: p3, p3 });
        curPt = p3;
      } else if (op === "re" && nums.length >= 4) {
        const [rx, ry, rw, rh] = nums.slice(-4);
        const p0 = applyMat(ctm, rx, ry);
        const p1 = applyMat(ctm, rx + rw, ry);
        const p2 = applyMat(ctm, rx + rw, ry + rh);
        const p3 = applyMat(ctm, rx, ry + rh);
        curSub = {
          segments: [
            { kind: "line", p0, p1 },
            { kind: "line", p0: p1, p1: p2 },
            { kind: "line", p0: p2, p1: p3 },
            { kind: "line", p0: p3, p1: p0 }
          ],
          closed: true,
          wasRect: true
        };
        subpaths.push(curSub);
        curPt = p0;
        startPt = p0;
      } else if (op === "h" && curSub) {
        if (distPt(curPt, startPt) > 0.05) {
          curSub.segments.push({ kind: "line", p0: curPt, p1: startPt });
        }
        curSub.closed = true;
        curPt = startPt;
      }
      continue;
    }

    if (PAINT_OPS.has(op) && subpaths.length > 0) {
      // Note: s, b, b* implicitly close subpaths before stroking/filling
      if (op === "s" || op === "b" || op === "b*") {
        subpaths.forEach((sp) => {
          sp.closed = true;
        });
      }

      const inv = invertMat(ctm);
      let anyChanged = false;
      if (inv) {
        for (const sub of subpaths) {
          if (extrapolateSubpath(sub, trimBox, bleedBox, physPt, skipWhitePageRect, isWhiteFill)) {
            anyChanged = true;
          }
        }
      }

      if (anyChanged && inv) {
        extrapolatedPaths++;
        for (const sub of subpaths) {
          if (!sub.segments.length) continue;
          const s0 = applyMat(inv, sub.segments[0].p0.x, sub.segments[0].p0.y);
          outTokens.push(
            { type: "num", raw: fmtNum(s0.x), wsBefore: "\n" },
            { type: "num", raw: fmtNum(s0.y), wsBefore: " " },
            { type: "op", raw: "m", wsBefore: " " }
          );
          for (const seg of sub.segments) {
            if (seg.kind === "line") {
              const p1 = applyMat(inv, seg.p1.x, seg.p1.y);
              outTokens.push(
                { type: "num", raw: fmtNum(p1.x), wsBefore: " " },
                { type: "num", raw: fmtNum(p1.y), wsBefore: " " },
                { type: "op", raw: "l", wsBefore: " " }
              );
            } else {
              const p1 = applyMat(inv, seg.p1.x, seg.p1.y);
              const p2 = applyMat(inv, seg.p2.x, seg.p2.y);
              const p3 = applyMat(inv, seg.p3.x, seg.p3.y);
              outTokens.push(
                { type: "num", raw: fmtNum(p1.x), wsBefore: " " },
                { type: "num", raw: fmtNum(p1.y), wsBefore: " " },
                { type: "num", raw: fmtNum(p2.x), wsBefore: " " },
                { type: "num", raw: fmtNum(p2.y), wsBefore: " " },
                { type: "num", raw: fmtNum(p3.x), wsBefore: " " },
                { type: "num", raw: fmtNum(p3.y), wsBefore: " " },
                { type: "op", raw: "c", wsBefore: " " }
              );
            }
          }
          if (sub.closed) {
            outTokens.push({ type: "op", raw: "h", wsBefore: " " });
          }
        }
        outTokens.push(...operandBuf, t);
        pathBufTokens = [];
        subpaths = [];
        curSub = null;
        operandBuf = [];
        continue;
      }

      // Unmodified path
      flushPathBufferVerbatim();
      outTokens.push(...operandBuf, t);
      operandBuf = [];
      continue;
    }

    // Clipping (`W`, `W*`, `n`) or non-path ops: flush buffered path verbatim
    if (pathBufTokens.length > 0) {
      flushPathBufferVerbatim();
    }

    // Track CTM & white fill state
    const nums = operandBuf.filter((x) => x.type === "num").map((x) => parseFloat(x.raw));
    if (op === "q") {
      ctmStack.push([...ctm]);
      fillWhiteStack.push(isWhiteFill);
    } else if (op === "Q") {
      const prev = ctmStack.pop();
      if (prev) ctm = prev;
      const prevW = fillWhiteStack.pop();
      if (prevW !== undefined) isWhiteFill = prevW;
    } else if (op === "cm" && nums.length >= 6) {
      ctm = mulMat(nums.slice(-6) as Mat6, ctm);
    } else if (op === "g" && nums.length >= 1) {
      isWhiteFill = nums[nums.length - 1] >= 0.99;
    } else if (op === "rg" && nums.length >= 3) {
      const [r, g, b] = nums.slice(-3);
      isWhiteFill = r >= 0.99 && g >= 0.99 && b >= 0.99;
    } else if (op === "k" && nums.length >= 4) {
      const [c, m, y, k] = nums.slice(-4);
      isWhiteFill = c <= 0.01 && m <= 0.01 && y <= 0.01 && k <= 0.01;
    }

    outTokens.push(...operandBuf, t);
    operandBuf = [];
  }

  if (pathBufTokens.length > 0) flushPathBufferVerbatim();
  if (operandBuf.length > 0) outTokens.push(...operandBuf);

  return {
    stream: extrapolatedPaths > 0 ? serializeTokens(outTokens, trailingWs) : latin1,
    extrapolatedPaths
  };
}

// ============================================================================
// Inspection & Crop Marks
// ============================================================================

export function inspectPageBleed(pdfDoc: any, page: any): PageBleedInspectResult {
  const mediaBox = readPdfBox(page, "MediaBox") || page.getMediaBox();
  const cropBox = readPdfBox(page, "CropBox") || mediaBox;
  const rawTrim = readPdfBox(page, "TrimBox");
  const rawBleed = readPdfBox(page, "BleedBox");
  const trimBox = rawTrim || cropBox;
  const bleedBox = rawBleed || cropBox;
  const rot = normalizeRot(page.getRotation().angle || 0);

  const outerBox = rawBleed || cropBox;
  const physBleedPt: BleedSidesMm = {
    left: Math.max(0, trimBox.x - outerBox.x),
    bottom: Math.max(0, trimBox.y - outerBox.y),
    right: Math.max(0, outerBox.x + outerBox.width - (trimBox.x + trimBox.width)),
    top: Math.max(0, outerBox.y + outerBox.height - (trimBox.y + trimBox.height))
  };
  const visBleedPt = physicalToVisualBleedPt(physBleedPt, rot);
  const currentBleedMm: BleedSidesMm = {
    left: Number((visBleedPt.left * PT_TO_MM).toFixed(2)),
    right: Number((visBleedPt.right * PT_TO_MM).toFixed(2)),
    top: Number((visBleedPt.top * PT_TO_MM).toFixed(2)),
    bottom: Number((visBleedPt.bottom * PT_TO_MM).toFixed(2))
  };

  const vals = [currentBleedMm.left, currentBleedMm.right, currentBleedMm.top, currentBleedMm.bottom];
  const minBleedMm = Math.min(...vals);

  const latin1 = readPageContentLatin1(pdfDoc, page);
  const probeBleed: PdfBoxRect = {
    x: trimBox.x - 3 * MM_TO_PT,
    y: trimBox.y - 3 * MM_TO_PT,
    width: trimBox.width + 6 * MM_TO_PT,
    height: trimBox.height + 6 * MM_TO_PT
  };
  const { coverage } = unclipAndAnalyzeStream(latin1, trimBox, probeBleed, false);

  return {
    trimBox,
    bleedBox,
    cropBox,
    mediaBox,
    rot,
    currentBleedMm,
    minBleedMm,
    hasExplicitTrimBox: Boolean(rawTrim),
    hasExplicitBleedBox: Boolean(rawBleed),
    hasHiddenBleed: coverage.hasHiddenBleed,
    touchedEdges: physicalToVisualBleedPt(
      {
        left: coverage.touchedEdges.left ? 1 : 0,
        right: coverage.touchedEdges.right ? 1 : 0,
        top: coverage.touchedEdges.top ? 1 : 0,
        bottom: coverage.touchedEdges.bottom ? 1 : 0
      },
      rot
    ) as unknown as { top: boolean; bottom: boolean; left: boolean; right: boolean }
  };
}

function drawTrimCropMarks(pdfDoc: any, page: any, trimBox: PdfBoxRect, physBleedPt: BleedSidesMm): void {
  const markLen = 5.5 * MM_TO_PT;
  const offL = Math.max(2.5 * MM_TO_PT, physBleedPt.left + 1.2 * MM_TO_PT);
  const offR = Math.max(2.5 * MM_TO_PT, physBleedPt.right + 1.2 * MM_TO_PT);
  const offB = Math.max(2.5 * MM_TO_PT, physBleedPt.bottom + 1.2 * MM_TO_PT);
  const offT = Math.max(2.5 * MM_TO_PT, physBleedPt.top + 1.2 * MM_TO_PT);

  const x0 = trimBox.x;
  const x1 = trimBox.x + trimBox.width;
  const y0 = trimBox.y;
  const y1 = trimBox.y + trimBox.height;

  const lines: [[number, number], [number, number]][] = [
    [[x0 - offL - markLen, y0], [x0 - offL, y0]],
    [[x0 - offL - markLen, y1], [x0 - offL, y1]],
    [[x1 + offR, y0], [x1 + offR + markLen, y0]],
    [[x1 + offR, y1], [x1 + offR + markLen, y1]],
    [[x0, y0 - offB - markLen], [x0, y0 - offB]],
    [[x1, y0 - offB - markLen], [x1, y0 - offB]],
    [[x0, y1 + offT], [x0, y1 + offT + markLen]],
    [[x1, y1 + offT], [x1, y1 + offT + markLen]]
  ];

  let cmd = "\nq 0 0 0 1 K 0.35 w 0 J\n";
  for (const [start, end] of lines) {
    cmd += `${fmtNum(start[0])} ${fmtNum(start[1])} m ${fmtNum(end[0])} ${fmtNum(end[1])} l S\n`;
  }
  cmd += "Q\n";

  const existing = readPageContentLatin1(pdfDoc, page);
  writePageContentLatin1(pdfDoc, page, `${existing}${cmd}`);
}

// ============================================================================
// Form XObject Composition Builders (Mirror / Stretch / Scale / Smart)
// ============================================================================

function clipFullWhiteBackdropsToTrim(latin1: string, trimBox: PdfBoxRect, bleedBox: PdfBoxRect): string {
  const { tokens, trailingWs } = tokenizePdfContentStream(latin1);
  const ctmStack: Mat6[] = [];
  const whiteStack: boolean[] = [];
  let ctm: Mat6 = [...ID_MAT];
  let isWhiteFill = false;

  let bracketDepth = 0;
  const pendingNums: number[] = [];
  const pendingNumIdx: number[] = [];
  let lastRe: { tokIdx: number; minX: number; minY: number; maxX: number; maxY: number } | null = null;
  let changed = false;

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === "arrOpen" || t.type === "dictOpen") bracketDepth++;
    else if (t.type === "arrClose" || t.type === "dictClose") bracketDepth = Math.max(0, bracketDepth - 1);
    if (bracketDepth > 0) continue;

    if (t.type === "num") {
      pendingNums.push(parseFloat(t.raw));
      pendingNumIdx.push(i);
      continue;
    }

    if (t.type !== "op") {
      pendingNums.length = 0;
      pendingNumIdx.length = 0;
      lastRe = null;
      continue;
    }

    const op = t.raw;
    if (op === "q") {
      ctmStack.push([...ctm]);
      whiteStack.push(isWhiteFill);
      lastRe = null;
    } else if (op === "Q") {
      const pm = ctmStack.pop();
      if (pm) ctm = pm;
      const pw = whiteStack.pop();
      if (pw !== undefined) isWhiteFill = pw;
      lastRe = null;
    } else if (op === "cm" && pendingNums.length >= 6) {
      ctm = mulMat(pendingNums.slice(-6) as Mat6, ctm);
      lastRe = null;
    } else if (op === "g" && pendingNums.length >= 1) {
      isWhiteFill = pendingNums[pendingNums.length - 1] >= 0.99;
      lastRe = null;
    } else if (op === "rg" && pendingNums.length >= 3) {
      const [r, g, b] = pendingNums.slice(-3);
      isWhiteFill = r >= 0.99 && g >= 0.99 && b >= 0.99;
      lastRe = null;
    } else if (op === "k" && pendingNums.length >= 4) {
      const [c, m, y, k] = pendingNums.slice(-4);
      isWhiteFill = c <= 0.01 && m <= 0.01 && y <= 0.01 && k <= 0.01;
      lastRe = null;
    } else if (op === "re" && pendingNums.length >= 4 && pendingNumIdx.length >= 4) {
      const [rx, ry, rw, rh] = pendingNums.slice(-4);
      const p0 = applyMat(ctm, rx, ry);
      const p1 = applyMat(ctm, rx + rw, ry);
      const p2 = applyMat(ctm, rx + rw, ry + rh);
      const p3 = applyMat(ctm, rx, ry + rh);
      lastRe = {
        tokIdx: pendingNumIdx[pendingNumIdx.length - 4],
        minX: Math.min(p0.x, p1.x, p2.x, p3.x),
        minY: Math.min(p0.y, p1.y, p2.y, p3.y),
        maxX: Math.max(p0.x, p1.x, p2.x, p3.x),
        maxY: Math.max(p0.y, p1.y, p2.y, p3.y)
      };
    } else if ((op === "f" || op === "F" || op === "f*") && lastRe && isWhiteFill) {
      const w = lastRe.maxX - lastRe.minX;
      const h = lastRe.maxY - lastRe.minY;
      if (w >= bleedBox.width * 0.94 && h >= bleedBox.height * 0.94) {
        const inv = invertMat(ctm);
        if (inv) {
          const b0 = applyMat(inv, trimBox.x, trimBox.y);
          const b1 = applyMat(inv, trimBox.x + trimBox.width, trimBox.y + trimBox.height);
          const b2 = applyMat(inv, trimBox.x, trimBox.y + trimBox.height);
          const b3 = applyMat(inv, trimBox.x + trimBox.width, trimBox.y);
          const nx = Math.min(b0.x, b1.x, b2.x, b3.x);
          const ny = Math.min(b0.y, b1.y, b2.y, b3.y);
          const nw = Math.max(b0.x, b1.x, b2.x, b3.x) - nx;
          const nh = Math.max(b0.y, b1.y, b2.y, b3.y) - ny;
          tokens[lastRe.tokIdx].raw = fmtNum(nx);
          tokens[lastRe.tokIdx + 1].raw = fmtNum(ny);
          tokens[lastRe.tokIdx + 2].raw = fmtNum(nw);
          tokens[lastRe.tokIdx + 3].raw = fmtNum(nh);
          changed = true;
        }
      }
      lastRe = null;
    } else {
      lastRe = null;
    }

    pendingNums.length = 0;
    pendingNumIdx.length = 0;
  }

  return changed ? serializeTokens(tokens, trailingWs) : latin1;
}

function buildClipRectCmd(r: PdfBoxRect, bodyCmd: string): string {
  return `q ${fmtNum(r.x)} ${fmtNum(r.y)} ${fmtNum(r.width)} ${fmtNum(r.height)} re W n ${bodyCmd} Q\n`;
}

function buildMirrorBleedCommands(
  xoName: string,
  trimBox: PdfBoxRect,
  bleedBox: PdfBoxRect,
  phys: BleedSidesMm,
  drawSides: { left: boolean; right: boolean; bottom: boolean; top: boolean }
): string {
  const W = trimBox.width;
  const H = trimBox.height;
  const tx = trimBox.x;
  const ty = trimBox.y;
  const inset = Math.min(0.3, W * 0.04, H * 0.04);
  let cmds = "";

  // Left edge
  if (phys.left > 0.05 && drawSides.left) {
    const r = { x: bleedBox.x, y: ty, width: phys.left, height: H };
    cmds += buildClipRectCmd(r, `-1 0 0 1 ${fmtNum(tx + inset)} ${fmtNum(ty)} cm ${xoName} Do`);
  }
  // Right edge
  if (phys.right > 0.05 && drawSides.right) {
    const r = { x: tx + W, y: ty, width: phys.right, height: H };
    cmds += buildClipRectCmd(r, `-1 0 0 1 ${fmtNum(tx + 2 * W - inset)} ${fmtNum(ty)} cm ${xoName} Do`);
  }
  // Bottom edge
  if (phys.bottom > 0.05 && drawSides.bottom) {
    const r = { x: tx, y: bleedBox.y, width: W, height: phys.bottom };
    cmds += buildClipRectCmd(r, `1 0 0 -1 ${fmtNum(tx)} ${fmtNum(ty + inset)} cm ${xoName} Do`);
  }
  // Top edge
  if (phys.top > 0.05 && drawSides.top) {
    const r = { x: tx, y: ty + H, width: W, height: phys.top };
    cmds += buildClipRectCmd(r, `1 0 0 -1 ${fmtNum(tx)} ${fmtNum(ty + 2 * H - inset)} cm ${xoName} Do`);
  }
  // Corners
  if (phys.left > 0.05 && phys.bottom > 0.05 && (drawSides.left || drawSides.bottom)) {
    const r = { x: bleedBox.x, y: bleedBox.y, width: phys.left, height: phys.bottom };
    cmds += buildClipRectCmd(r, `-1 0 0 -1 ${fmtNum(tx + inset)} ${fmtNum(ty + inset)} cm ${xoName} Do`);
  }
  if (phys.right > 0.05 && phys.bottom > 0.05 && (drawSides.right || drawSides.bottom)) {
    const r = { x: tx + W, y: bleedBox.y, width: phys.right, height: phys.bottom };
    cmds += buildClipRectCmd(r, `-1 0 0 -1 ${fmtNum(tx + 2 * W - inset)} ${fmtNum(ty + inset)} cm ${xoName} Do`);
  }
  if (phys.left > 0.05 && phys.top > 0.05 && (drawSides.left || drawSides.top)) {
    const r = { x: bleedBox.x, y: ty + H, width: phys.left, height: phys.top };
    cmds += buildClipRectCmd(r, `-1 0 0 -1 ${fmtNum(tx + inset)} ${fmtNum(ty + 2 * H - inset)} cm ${xoName} Do`);
  }
  if (phys.right > 0.05 && phys.top > 0.05 && (drawSides.right || drawSides.top)) {
    const r = { x: tx + W, y: ty + H, width: phys.right, height: phys.top };
    cmds += buildClipRectCmd(r, `-1 0 0 -1 ${fmtNum(tx + 2 * W - inset)} ${fmtNum(ty + 2 * H - inset)} cm ${xoName} Do`);
  }
  return cmds;
}

function buildStretchBleedCommands(
  xoName: string,
  trimBox: PdfBoxRect,
  bleedBox: PdfBoxRect,
  phys: BleedSidesMm
): string {
  const W = trimBox.width;
  const H = trimBox.height;
  const tx = trimBox.x;
  const ty = trimBox.y;
  const inset = Math.min(2.0, W * 0.04, H * 0.04);
  const strip = Math.min(0.6, W * 0.04, H * 0.04);
  const sxL = phys.left / strip;
  const sxR = phys.right / strip;
  const syB = phys.bottom / strip;
  const syT = phys.top / strip;
  let cmds = "";

  if (phys.left > 0.05) {
    cmds += buildClipRectCmd(
      { x: bleedBox.x, y: ty, width: phys.left, height: H },
      `${fmtNum(-sxL)} 0 0 1 ${fmtNum(tx + sxL * inset)} ${fmtNum(ty)} cm ${xoName} Do`
    );
  }
  if (phys.right > 0.05) {
    cmds += buildClipRectCmd(
      { x: tx + W, y: ty, width: phys.right, height: H },
      `${fmtNum(-sxR)} 0 0 1 ${fmtNum(tx + W + sxR * (W - inset))} ${fmtNum(ty)} cm ${xoName} Do`
    );
  }
  if (phys.bottom > 0.05) {
    cmds += buildClipRectCmd(
      { x: tx, y: bleedBox.y, width: W, height: phys.bottom },
      `1 0 0 ${fmtNum(-syB)} ${fmtNum(tx)} ${fmtNum(ty + syB * inset)} cm ${xoName} Do`
    );
  }
  if (phys.top > 0.05) {
    cmds += buildClipRectCmd(
      { x: tx, y: ty + H, width: W, height: phys.top },
      `1 0 0 ${fmtNum(-syT)} ${fmtNum(tx)} ${fmtNum(ty + H + syT * (H - inset))} cm ${xoName} Do`
    );
  }
  if (phys.left > 0.05 && phys.bottom > 0.05) {
    cmds += buildClipRectCmd(
      { x: bleedBox.x, y: bleedBox.y, width: phys.left, height: phys.bottom },
      `${fmtNum(-sxL)} 0 0 ${fmtNum(-syB)} ${fmtNum(tx + sxL * inset)} ${fmtNum(ty + syB * inset)} cm ${xoName} Do`
    );
  }
  if (phys.right > 0.05 && phys.bottom > 0.05) {
    cmds += buildClipRectCmd(
      { x: tx + W, y: bleedBox.y, width: phys.right, height: phys.bottom },
      `${fmtNum(-sxR)} 0 0 ${fmtNum(-syB)} ${fmtNum(tx + W + sxR * (W - inset))} ${fmtNum(ty + syB * inset)} cm ${xoName} Do`
    );
  }
  if (phys.left > 0.05 && phys.top > 0.05) {
    cmds += buildClipRectCmd(
      { x: bleedBox.x, y: ty + H, width: phys.left, height: phys.top },
      `${fmtNum(-sxL)} 0 0 ${fmtNum(-syT)} ${fmtNum(tx + sxL * inset)} ${fmtNum(ty + H + syT * (H - inset))} cm ${xoName} Do`
    );
  }
  if (phys.right > 0.05 && phys.top > 0.05) {
    cmds += buildClipRectCmd(
      { x: tx + W, y: ty + H, width: phys.right, height: phys.top },
      `${fmtNum(-sxR)} 0 0 ${fmtNum(-syT)} ${fmtNum(tx + W + sxR * (W - inset))} ${fmtNum(ty + H + syT * (H - inset))} cm ${xoName} Do`
    );
  }
  return cmds;
}

function clearPageXObjectsAndRebuild(pdfDoc: any, page: any, newStream: string, newXObjects: [string, any][]): void {
  const res = pdfDoc.context.obj({});
  const xo = pdfDoc.context.obj({});
  for (const [k, emb] of newXObjects) {
    xo.set(PDFLib.PDFName.of(k), emb.ref);
  }
  res.set(PDFLib.PDFName.of("XObject"), xo);
  page.node.set(PDFLib.PDFName.of("Resources"), res);
  writePageContentLatin1(pdfDoc, page, newStream);
}

// ============================================================================
// Main Document Bleed Application
// ============================================================================

export async function applyBleedToDoc(pdfDoc: any, optsInput?: Partial<BleedOptions>): Promise<PageBleedStats[]> {
  const opts: BleedOptions = { ...DEFAULT_BLEED_OPTIONS, ...(optsInput || {}) };
  const pages = pdfDoc.getPages();
  const statsList: PageBleedStats[] = [];

  // Snapshot untouched pages before any mutation when any page may use Form XObject composition
  const mayNeedScratch =
    opts.mode === "smart" ||
    opts.mode === "mirror" ||
    opts.mode === "stretch" ||
    Object.values(opts.perPageOverrides || {}).some(
      (o) => o?.mode === "smart" || o?.mode === "mirror" || o?.mode === "stretch"
    );
  const scratchBytes: Uint8Array | null = mayNeedScratch
    ? await pdfDoc.save({ useObjectStreams: false })
    : null;

  const ensureScratchDoc = async () => {
    const bytes = scratchBytes || (await pdfDoc.save({ useObjectStreams: false }));
    return await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
  };

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const page = pages[pIdx];
    const inspect = inspectPageBleed(pdfDoc, page);
    const ov = opts.perPageOverrides?.[pIdx];
    const modeUsed: BleedMode = ov?.mode || opts.mode;

    const visBleedMm = resolveVisualBleedForPage(pIdx, opts);
    const visBleedPt: BleedSidesMm = {
      top: visBleedMm.top * MM_TO_PT,
      bottom: visBleedMm.bottom * MM_TO_PT,
      left: visBleedMm.left * MM_TO_PT,
      right: visBleedMm.right * MM_TO_PT
    };
    let physPt = visualToPhysicalBleedPt(visBleedPt, inspect.rot);
    const isKeepSize = opts.pageSizeMode === "keepSize";

    // Check if we should skip pages that already have >= requested bleed
    if (opts.onlyNoBleedPages && inspect.minBleedMm >= Math.min(visBleedMm.left, visBleedMm.right, visBleedMm.top, visBleedMm.bottom) - 0.3) {
      if (opts.addCropMarks) {
        const curPhys: BleedSidesMm = {
          left: Math.max(0, inspect.trimBox.x - inspect.bleedBox.x),
          bottom: Math.max(0, inspect.trimBox.y - inspect.bleedBox.y),
          right: Math.max(0, inspect.bleedBox.x + inspect.bleedBox.width - (inspect.trimBox.x + inspect.trimBox.width)),
          top: Math.max(0, inspect.bleedBox.y + inspect.bleedBox.height - (inspect.trimBox.y + inspect.trimBox.height))
        };
        const mPad = 10 * MM_TO_PT;
        const mBox = {
          x: inspect.bleedBox.x - mPad,
          y: inspect.bleedBox.y - mPad,
          width: inspect.bleedBox.width + mPad * 2,
          height: inspect.bleedBox.height + mPad * 2
        };
        page.setTrimBox(inspect.trimBox.x, inspect.trimBox.y, inspect.trimBox.width, inspect.trimBox.height);
        page.setBleedBox(inspect.bleedBox.x, inspect.bleedBox.y, inspect.bleedBox.width, inspect.bleedBox.height);
        page.setMediaBox(mBox.x, mBox.y, mBox.width, mBox.height);
        page.setCropBox(mBox.x, mBox.y, mBox.width, mBox.height);
        drawTrimCropMarks(pdfDoc, page, inspect.trimBox, curPhys);
      }
      statsList.push({
        pageIndex: pIdx,
        modeUsed,
        skippedAlreadyHasBleed: true,
        unclippedCount: 0,
        extrapolatedPaths: 0,
        mirroredEdges: 0,
        skippedWhiteEdges: 0,
        trimBox: inspect.trimBox,
        bleedBox: inspect.bleedBox,
        appliedBleedMm: inspect.currentBleedMm
      });
      continue;
    }

    let trimBox: PdfBoxRect;
    let bleedBox: PdfBoxRect;
    if (isKeepSize) {
      bleedBox = { ...inspect.cropBox };
      const maxH = Math.max(0, bleedBox.width - 20);
      const maxV = Math.max(0, bleedBox.height - 20);
      if (physPt.left + physPt.right > maxH && physPt.left + physPt.right > 0) {
        const sc = maxH / (physPt.left + physPt.right);
        physPt = { ...physPt, left: physPt.left * sc, right: physPt.right * sc };
      }
      if (physPt.bottom + physPt.top > maxV && physPt.bottom + physPt.top > 0) {
        const sc = maxV / (physPt.bottom + physPt.top);
        physPt = { ...physPt, bottom: physPt.bottom * sc, top: physPt.top * sc };
      }
      trimBox = {
        x: bleedBox.x + physPt.left,
        y: bleedBox.y + physPt.bottom,
        width: Math.max(20, bleedBox.width - physPt.left - physPt.right),
        height: Math.max(20, bleedBox.height - physPt.bottom - physPt.top)
      };
    } else {
      trimBox = inspect.trimBox;
      bleedBox = {
        x: trimBox.x - physPt.left,
        y: trimBox.y - physPt.bottom,
        width: trimBox.width + physPt.left + physPt.right,
        height: trimBox.height + physPt.bottom + physPt.top
      };
    }

    const origStream = readPageContentLatin1(pdfDoc, page);
    let workingStream = origStream;
    let unclippedCount = 0;
    let extrapolatedPaths = 0;
    let mirroredEdges = 0;
    let skippedWhiteEdges = 0;

    // Stage 1: Unclip hidden bleed + edge coverage
    const stage1 = unclipAndAnalyzeStream(
      workingStream,
      trimBox,
      bleedBox,
      opts.unclipHidden && (modeUsed === "smart" || modeUsed === "vector")
    );
    workingStream = stage1.stream;
    unclippedCount = stage1.unclippedCount;

    const hasPageContent = workingStream.trim().length > 0;

    // Stage 2: Vector extrapolation (Effect B, capped strictly at bleedBox)
    if (hasPageContent && (modeUsed === "smart" || modeUsed === "vector")) {
      const stage2 = extrapolateVectorsInStream(
        workingStream,
        trimBox,
        bleedBox,
        physPt,
        modeUsed === "smart"
      );
      workingStream = stage2.stream;
      extrapolatedPaths = stage2.extrapolatedPaths;
    }

    if (modeUsed === "vector") {
      if (unclippedCount > 0 || extrapolatedPaths > 0) {
        const clippedStream = buildClipRectCmd(bleedBox, `\n${workingStream}\n`);
        writePageContentLatin1(pdfDoc, page, clippedStream);
      }
    } else if (modeUsed === "solid") {
      const rgb = parseHexRgb(ov?.solidColorHex || opts.solidColorHex);
      const fillCmd = `q ${fmtNum(rgb.r)} ${fmtNum(rgb.g)} ${fmtNum(rgb.b)} rg ${fmtNum(bleedBox.x)} ${fmtNum(bleedBox.y)} ${fmtNum(bleedBox.width)} ${fmtNum(bleedBox.height)} re f Q\n`;
      const combined = `${fillCmd}${buildClipRectCmd(trimBox, `\n${origStream}\n`)}`;
      writePageContentLatin1(pdfDoc, page, combined);
    } else if (hasPageContent && (modeUsed === "smart" || modeUsed === "mirror" || modeUsed === "stretch" || modeUsed === "scale")) {
      if (modeUsed === "scale") {
        const sx = bleedBox.width / Math.max(1, trimBox.width);
        const sy = bleedBox.height / Math.max(1, trimBox.height);
        const s = Math.max(sx, sy);
        const cx = trimBox.x + trimBox.width / 2;
        const cy = trimBox.y + trimBox.height / 2;
        const bcx = bleedBox.x + bleedBox.width / 2;
        const bcy = bleedBox.y + bleedBox.height / 2;
        const tx = bcx - s * cx;
        const ty = bcy - s * cy;
        const scaledStream = buildClipRectCmd(
          bleedBox,
          `${fmtNum(s)} 0 0 ${fmtNum(s)} ${fmtNum(tx)} ${fmtNum(ty)} cm\n${origStream}\n`
        );
        writePageContentLatin1(pdfDoc, page, scaledStream);
      } else {
        // Need Form XObjects (via scratchDoc copy to avoid self-referencing Contents mutation)
        const sDoc = await ensureScratchDoc();
        const sPage = sDoc.getPages()[pIdx];

        if (modeUsed === "stretch") {
          const trimBb = {
            left: trimBox.x,
            bottom: trimBox.y,
            right: trimBox.x + trimBox.width,
            top: trimBox.y + trimBox.height
          };
          const stDoc = await PDFLib.PDFDocument.create();
          const [stPage] = await stDoc.copyPages(sDoc, [pIdx]);
          stDoc.addPage(stPage);
          stripBleedArtifactsFromDocResources(stDoc, stPage, trimBox);

          const stretchEmb = await pdfDoc.embedPage(stPage, trimBb);
          await stretchEmb.embed();
          const mainEmb = await pdfDoc.embedPage(sPage, trimBb);
          await mainEmb.embed();

          const stretchCmds = buildStretchBleedCommands("/ShibaStretch", trimBox, bleedBox, physPt);
          const centerCmd = buildClipRectCmd(
            trimBox,
            `1 0 0 1 ${fmtNum(trimBox.x)} ${fmtNum(trimBox.y)} cm /ShibaMain Do`
          );
          clearPageXObjectsAndRebuild(pdfDoc, page, `${stretchCmds}${centerCmd}`, [
            ["ShibaStretch", stretchEmb],
            ["ShibaMain", mainEmb]
          ]);
          mirroredEdges = (["left", "right", "bottom", "top"] as const).filter((e) => physPt[e] > 0.05).length;
        } else {
          // "mirror" or "smart"
          const cov = stage1.coverage;
          const needEdge = (e: "left" | "right" | "bottom" | "top") => {
            if (physPt[e] <= 0.05) return false;
            if (modeUsed === "smart" && cov.coveredByHidden[e]) return false;
            if (opts.skipWhiteEdges && !cov.touchedEdges[e]) {
              skippedWhiteEdges++;
              return false;
            }
            return true;
          };

          const drawSides = {
            left: needEdge("left"),
            right: needEdge("right"),
            bottom: needEdge("bottom"),
            top: needEdge("top")
          };
          mirroredEdges = (["left", "right", "bottom", "top"] as const).filter((e) => drawSides[e]).length;

          // Build text-stripped mirror XObject if any edge needs mirror
          let mirrorCmds = "";
          const xObjList: [string, any][] = [];
          if (mirroredEdges > 0) {
            const mDoc = await PDFLib.PDFDocument.create();
            const [mPage] = await mDoc.copyPages(sDoc, [pIdx]);
            mDoc.addPage(mPage);
            stripBleedArtifactsFromDocResources(mDoc, mPage, trimBox);

            const trimBb = {
              left: trimBox.x,
              bottom: trimBox.y,
              right: trimBox.x + trimBox.width,
              top: trimBox.y + trimBox.height
            };
            const mirrorEmb = await pdfDoc.embedPage(mPage, trimBb);
            await mirrorEmb.embed();
            xObjList.push(["ShibaMirror", mirrorEmb]);
            mirrorCmds = buildMirrorBleedCommands("/ShibaMirror", trimBox, bleedBox, physPt, drawSides);
          }

          if (modeUsed === "smart") {
            // Embed modified (unclipped + vector extrapolated) main page with B = bleedBox on top of mirror!
            const mainDoc = await PDFLib.PDFDocument.create();
            const [mainCopy] = await mainDoc.copyPages(sDoc, [pIdx]);
            mainDoc.addPage(mainCopy);
            const mainStreamForSmart =
              mirroredEdges > 0
                ? clipFullWhiteBackdropsToTrim(workingStream, trimBox, bleedBox)
                : workingStream;
            writePageContentLatin1(mainDoc, mainCopy, mainStreamForSmart);

            const bleedBb = {
              left: bleedBox.x,
              bottom: bleedBox.y,
              right: bleedBox.x + bleedBox.width,
              top: bleedBox.y + bleedBox.height
            };
            const mainEmb = await pdfDoc.embedPage(mainCopy, bleedBb);
            await mainEmb.embed();
            xObjList.push(["ShibaMain", mainEmb]);

            const mainCmd = buildClipRectCmd(
              bleedBox,
              `1 0 0 1 ${fmtNum(bleedBox.x)} ${fmtNum(bleedBox.y)} cm /ShibaMain Do`
            );
            clearPageXObjectsAndRebuild(pdfDoc, page, `${mirrorCmds}${mainCmd}`, xObjList);
          } else {
            // Pure "mirror" mode: original page clipped to trimBox on top of mirror
            const trimBb = {
              left: trimBox.x,
              bottom: trimBox.y,
              right: trimBox.x + trimBox.width,
              top: trimBox.y + trimBox.height
            };
            const mainEmb = await pdfDoc.embedPage(sPage, trimBb);
            await mainEmb.embed();
            xObjList.push(["ShibaMain", mainEmb]);
            const mainCmd = buildClipRectCmd(
              trimBox,
              `1 0 0 1 ${fmtNum(trimBox.x)} ${fmtNum(trimBox.y)} cm /ShibaMain Do`
            );
            clearPageXObjectsAndRebuild(pdfDoc, page, `${mirrorCmds}${mainCmd}`, xObjList);
          }
        }
      }
    }

    // Write ISO-compliant PDF PageBoxes
    page.setTrimBox(trimBox.x, trimBox.y, trimBox.width, trimBox.height);
    page.setBleedBox(bleedBox.x, bleedBox.y, bleedBox.width, bleedBox.height);

    if (opts.addCropMarks) {
      const mPad = 10 * MM_TO_PT;
      const mediaBox: PdfBoxRect = {
        x: bleedBox.x - mPad,
        y: bleedBox.y - mPad,
        width: bleedBox.width + mPad * 2,
        height: bleedBox.height + mPad * 2
      };
      page.setMediaBox(mediaBox.x, mediaBox.y, mediaBox.width, mediaBox.height);
      page.setCropBox(mediaBox.x, mediaBox.y, mediaBox.width, mediaBox.height);
      drawTrimCropMarks(pdfDoc, page, trimBox, physPt);
    } else {
      page.setMediaBox(bleedBox.x, bleedBox.y, bleedBox.width, bleedBox.height);
      page.setCropBox(bleedBox.x, bleedBox.y, bleedBox.width, bleedBox.height);
    }

    statsList.push({
      pageIndex: pIdx,
      modeUsed,
      skippedAlreadyHasBleed: false,
      unclippedCount,
      extrapolatedPaths,
      mirroredEdges,
      skippedWhiteEdges,
      trimBox,
      bleedBox,
      appliedBleedMm: visBleedMm
    });
  }

  return statsList;
}

export async function buildSinglePageBleedPreviewBytes(
  srcBytes: Uint8Array,
  origPageIdx: number,
  extraRot: number,
  pageIndexInDoc: number,
  opts: BleedOptions
): Promise<{ bytes: Uint8Array; stats: PageBleedStats; inspect: PageBleedInspectResult }> {
  const srcDoc = await PDFLib.PDFDocument.load(srcBytes, { ignoreEncryption: true });
  const tempDoc = await PDFLib.PDFDocument.create();
  const [copied] = await tempDoc.copyPages(srcDoc, [origPageIdx]);
  if (extraRot) {
    const curRot = copied.getRotation().angle || 0;
    copied.setRotation(PDFLib.degrees((curRot + extraRot) % 360));
  }
  tempDoc.addPage(copied);

  const inspect = inspectPageBleed(tempDoc, copied);
  const effectiveOpts: BleedOptions = {
    ...opts,
    perPageOverrides: opts.perPageOverrides?.[pageIndexInDoc]
      ? { 0: opts.perPageOverrides[pageIndexInDoc] }
      : undefined
  };
  // Pass resolved sides directly for pageIndexInDoc so saddle/perfect odd/even parity matches the full doc
  const resolvedSides = resolveVisualBleedForPage(pageIndexInDoc, opts);
  const singleOpts: BleedOptions = {
    ...effectiveOpts,
    bindingPreset: "custom",
    customSidesMm: resolvedSides
  };

  const [stats] = await applyBleedToDoc(tempDoc, singleOpts);
  const bytes = await tempDoc.save({ useObjectStreams: false });
  return {
    bytes,
    stats: { ...stats, pageIndex: pageIndexInDoc },
    inspect
  };
}
