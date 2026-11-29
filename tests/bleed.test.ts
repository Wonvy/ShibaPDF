import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { PDFLib } from "@/core/pdf-runtime";
import {
  MM_TO_PT,
  applyBleedToDoc,
  readPageContentLatin1,
  readPdfBox,
  resolveVisualBleedForPage,
  stripTextBlocksFromStream,
  writePageContentLatin1
} from "@/core/bleed-engine";

const root = path.resolve(__dirname, "..");

function loadImposeModule() {
  const code = fs.readFileSync(path.join(root, "src/imposition.js"), "utf8");
  const win: Record<string, any> = {};
  const ctx = vm.createContext({
    window: win,
    Math,
    Set,
    Map,
    Number,
    Array,
    console
  });
  vm.runInContext(code, ctx, { filename: "src/imposition.js" });
  return win.ShibaImpose;
}

function extractNumbersFromStream(stream: string): number[] {
  return (stream.match(/[+-]?(?:\d+\.?\d*|\.\d+)/g) || []).map((s) => parseFloat(s));
}

describe("ShibaPDF Smart Bleed Engine", () => {
  it("extrapolates cut red cubic-Bezier oval smoothly by 3mm WITHOUT drawing full circle (Effect B)", async () => {
    const doc = await PDFLib.PDFDocument.create();
    const page = doc.addPage([200, 200]);

    // Red ellipse centered at (-15, 100) clipped along x = 0 (matches user's Figure B input):
    // Top arc runs from (0, 127) -> (60, 100), bottom arc runs from (60, 100) -> (0, 73),
    // closed by flat vertical cut segment (0, 73) -> (0, 127).
    const cutOvalStream = [
      "q",
      "0.8 0 0 rg 0 0 0 RG 0.5 w",
      "0 127 m",
      "35 127 60 115 60 100 c",
      "60 85 35 73 0 73 c",
      "0 127 l",
      "h B",
      "Q"
    ].join("\n");
    writePageContentLatin1(doc, page, cutOvalStream);

    const stats = await applyBleedToDoc(doc, {
      mode: "vector",
      bleedMm: 3,
      bindingPreset: "all",
      unclipHidden: true
    });

    expect(stats.length).toBe(1);
    expect(stats[0].extrapolatedPaths).toBeGreaterThanOrEqual(1);

    const trim = readPdfBox(page, "TrimBox")!;
    const bleed = readPdfBox(page, "BleedBox")!;
    const bPt = 3 * MM_TO_PT;
    expect(trim.x).toBeCloseTo(0, 3);
    expect(trim.width).toBeCloseTo(200, 3);
    expect(bleed.x).toBeCloseTo(-bPt, 3);
    expect(bleed.y).toBeCloseTo(-bPt, 3);
    expect(bleed.width).toBeCloseTo(200 + 2 * bPt, 3);
    expect(bleed.height).toBeCloseTo(200 + 2 * bPt, 3);

    const outStream = readPageContentLatin1(doc, page);
    // Original flat vertical cut segment along x = 0 must be removed
    expect(outStream).not.toContain("0 73 m 0 127 l");

    // Verify curve coordinates extend into [-bPt, 0) and stop strictly at -bPt (never drawing full circle past 3mm)
    const nums = extractNumbersFromStream(outStream);
    const hasBleedNegativeX = nums.some((n) => n < -1.0 && n >= -bPt - 0.05);
    const hasOvershootPastBleed = nums.some((n) => n < -bPt - 0.15);
    expect(hasBleedNegativeX).toBe(true);
    expect(hasOvershootPastBleed).toBe(false);
  });

  it("extrapolates half-ellipse centered on trim edge (horizontal tangent at x=0) smoothly by 3mm", async () => {
    const doc = await PDFLib.PDFDocument.create();
    const page = doc.addPage([200, 200]);
    // Standard right-half ellipse centered at (0, 100) with rx=60, ry=30 (kappa=0.55228)
    const halfEllipse = [
      "q",
      "0.75 0 0 rg 0 0 0 RG 0.5 w",
      "0 130 m",
      "33.137 130 60 116.5685 60 100 c",
      "60 83.4315 33.137 70 0 70 c",
      "0 130 l",
      "h B",
      "Q"
    ].join("\n");
    writePageContentLatin1(doc, page, halfEllipse);

    const stats = await applyBleedToDoc(doc, { mode: "vector", bleedMm: 3 });
    expect(stats[0].extrapolatedPaths).toBe(1);

    const outStream = readPageContentLatin1(doc, page);
    const bPt = 3 * MM_TO_PT;
    const nums = extractNumbersFromStream(outStream);
    expect(outStream).not.toContain("0 70 m 0 130 l");
    expect(nums.some((n) => Math.abs(n - -bPt) < 0.05)).toBe(true);
    expect(nums.some((n) => n < -bPt - 0.15)).toBe(false);
  });

  it("expands axis-aligned rectangle (re) touching left and top trim edges into corner bleed", async () => {
    const doc = await PDFLib.PDFDocument.create();
    const page = doc.addPage([200, 200]);
    writePageContentLatin1(doc, page, "q 0.1 0.3 0.8 rg 0 140 80 60 re f Q");

    const stats = await applyBleedToDoc(doc, {
      mode: "vector",
      bleedMm: 3,
      bindingPreset: "all"
    });

    expect(stats[0].extrapolatedPaths).toBe(1);
    const outStream = readPageContentLatin1(doc, page);
    const bPt = 3 * MM_TO_PT;
    const nums = extractNumbersFromStream(outStream);
    expect(nums.some((n) => Math.abs(n - -bPt) < 0.05)).toBe(true);
    expect(nums.some((n) => Math.abs(n - (200 + bPt)) < 0.05)).toBe(true);
  });

  it("reveals hidden bleed by widening TrimBox clip path (re W n) to BleedBox", async () => {
    const doc = await PDFLib.PDFDocument.create();
    const page = doc.addPage([200, 200]);
    writePageContentLatin1(doc, page, "q 0 0 200 200 re W n 1 0 0 rg -15 -15 230 230 re f Q");

    const stats = await applyBleedToDoc(doc, {
      mode: "smart",
      bleedMm: 3,
      unclipHidden: true
    });

    expect(stats[0].unclippedCount).toBe(1);
    const saved = await doc.save();
    expect(saved.byteLength).toBeGreaterThan(200);
  });

  it("strips BT..ET text blocks when building text-free mirror layer", async () => {
    const sample = "q 1 0 0 rg 0 0 50 200 re f BT /F1 12 Tf 10 100 Td (HELLO) Tj ET Q";
    const stripped = stripTextBlocksFromStream(sample);
    expect(stripped).not.toContain("HELLO");
    expect(stripped).not.toContain("BT");
    expect(stripped).toContain("50 200 re f");

    const doc = await PDFLib.PDFDocument.create();
    const page = doc.addPage([200, 200]);
    writePageContentLatin1(doc, page, sample);

    const stats = await applyBleedToDoc(doc, {
      mode: "mirror",
      bleedMm: 3,
      skipWhiteEdges: true
    });

    expect(stats[0].mirroredEdges).toBeGreaterThanOrEqual(1);
    // Top-level stream references /ShibaMirror & /ShibaMain, and /ShibaMirror has no HELLO text
    const resDict = page.node.lookup(PDFLib.PDFName.of("Resources")) as any;
    const xObjs = resDict.lookup(PDFLib.PDFName.of("XObject")) as any;
    const mirrorRef = xObjs.get(PDFLib.PDFName.of("ShibaMirror"));
    expect(mirrorRef).toBeTruthy();
    const mirrorStream = doc.context.lookup(mirrorRef) as any;
    const decodedMirror = new TextDecoder("latin1").decode(
      PDFLib.decodePDFRawStream(mirrorStream).decode()
    );
    expect(decodedMirror).not.toContain("HELLO");
    expect(decodedMirror).toContain("50 200 re f");
  });

  it("maps visual bleed sides correctly on /Rotate 90 pages", async () => {
    const doc = await PDFLib.PDFDocument.create();
    const page = doc.addPage([200, 300]);
    page.setRotation(PDFLib.degrees(90));
    writePageContentLatin1(doc, page, "q 0.2 0.2 0.2 rg 0 0 200 300 re f Q");

    await applyBleedToDoc(doc, {
      mode: "solid",
      bleedMm: 3,
      bindingPreset: "custom",
      customSidesMm: { left: 3, right: 0, top: 0, bottom: 0 }
    });

    const trim = readPdfBox(page, "TrimBox")!;
    const bleed = readPdfBox(page, "BleedBox")!;
    const bPt = 3 * MM_TO_PT;
    // At Rotate=90, visual LEFT maps to physical BOTTOM (y < 0)
    expect(bleed.x).toBeCloseTo(trim.x, 3);
    expect(bleed.y).toBeCloseTo(trim.y - bPt, 3);
    expect(bleed.height).toBeCloseTo(trim.height + bPt, 3);
    expect(bleed.width).toBeCloseTo(trim.width, 3);
  });

  it("suppresses inner spine bleed on odd/even pages in saddle-stitch preset", () => {
    const p1 = resolveVisualBleedForPage(0, {
      mode: "smart",
      pageSizeMode: "expand",
      bleedMm: 3,
      bindingPreset: "saddle",
      readingDir: "ltr",
      spineBleedMm: 0,
      customSidesMm: { top: 3, bottom: 3, left: 3, right: 3 },
      unclipHidden: true,
      skipWhiteEdges: true,
      addCropMarks: false,
      solidColorHex: "#ffffff",
      onlyNoBleedPages: false
    });
    const p2 = resolveVisualBleedForPage(1, {
      mode: "smart",
      pageSizeMode: "expand",
      bleedMm: 3,
      bindingPreset: "saddle",
      readingDir: "ltr",
      spineBleedMm: 0,
      customSidesMm: { top: 3, bottom: 3, left: 3, right: 3 },
      unclipHidden: true,
      skipWhiteEdges: true,
      addCropMarks: false,
      solidColorHex: "#ffffff",
      onlyNoBleedPages: false
    });

    expect(p1).toEqual({ top: 3, bottom: 3, left: 0, right: 3 });
    expect(p2).toEqual({ top: 3, bottom: 3, left: 3, right: 0 });
  });

  it("integrates TrimBox and outer bleed crop-mark clearance into ShibaImpose", () => {
    const ShibaImpose = loadImposeModule();
    const bleedPt = 3 * MM_TO_PT;
    const netW = 210 * MM_TO_PT;
    const netH = 297 * MM_TO_PT;

    const slots = Array.from({ length: 4 }, (_, i) => ({ uid: `s${i}` }));
    const getSizePt = () => ({
      wPt: netW + 2 * bleedPt,
      hPt: netH + 2 * bleedPt,
      trimInsetPt: { left: bleedPt, right: bleedPt, top: bleedPt, bottom: bleedPt }
    });

    const plan = ShibaImpose.computeImpositionPlan(slots, getSizePt, {
      type: "booklet",
      sheetPreset: "auto",
      gutterMm: 0,
      cropMarks: true,
      autoSplitSpreads: false
    });

    // Cell width/height matches net TrimBox, NOT bloated MediaBox
    expect(plan.cellWMm).toBeCloseTo(210, 1);
    expect(plan.cellHMm).toBeCloseTo(297, 1);

    const sheet0 = plan.sheets[0];
    const leftPl = sheet0.placements[0];
    const rightPl = sheet0.placements[1];
    // Spine seam must have 0 bleed extension so facing pages don't overlap; outer edges keep bleed
    expect(leftPl.bleedExt.right).toBe(0);
    expect(leftPl.bleedExt.left).toBeCloseTo(bleedPt, 1);
    expect(rightPl.bleedExt.left).toBe(0);
    expect(rightPl.bleedExt.right).toBeCloseTo(bleedPt, 1);

    // Crop marks must stay outside the outer bleed margin
    const segs: number[][] = ShibaImpose.getCropMarkSegments(sheet0);
    const minSegY = Math.min(...segs.map((s) => Math.min(s[1], s[3])));
    expect(sheet0.startYTop - bleedPt - minSegY).toBeGreaterThan(2 * MM_TO_PT);
  });

  it("strips trim-edge dark border strokes and steps inward in stretch mode (Effect A)", async () => {
    const doc = await PDFLib.PDFDocument.create();
    const page = doc.addPage([200, 200]);

    // Green rectangle touching right trim edge x=200 with both B (fill+stroke) and separate S border
    const stream = [
      "q",
      "0 0.7 0.2 rg 0.05 0.08 0.1 RG 1 w",
      "120 80 80 40 re B",
      "120 20 80 30 re f",
      "120 20 80 30 re S",
      "Q"
    ].join("\n");
    writePageContentLatin1(doc, page, stream);

    await applyBleedToDoc(doc, { mode: "stretch", bleedMm: 3 });

    const resDict = page.node.lookup(PDFLib.PDFName.of("Resources")) as any;
    const xObjs = resDict.lookup(PDFLib.PDFName.of("XObject")) as any;
    const stretchRef = xObjs.get(PDFLib.PDFName.of("ShibaStretch"));
    const mainRef = xObjs.get(PDFLib.PDFName.of("ShibaMain"));
    expect(stretchRef).toBeTruthy();
    expect(mainRef).toBeTruthy();

    const stretchStream = new TextDecoder("latin1").decode(
      PDFLib.decodePDFRawStream(doc.context.lookup(stretchRef) as any).decode()
    );
    const mainStream = new TextDecoder("latin1").decode(
      PDFLib.decodePDFRawStream(doc.context.lookup(mainRef) as any).decode()
    );

    // Bleed source XObject must drop edge border strokes (B->f, S->n) while center keeps original border
    expect(stretchStream).not.toMatch(/\b(B|S)\b/);
    expect(stretchStream).toContain("120 80 80 40 re f");
    expect(mainStream).toContain("120 80 80 40 re B");

    // Top-level stream uses inset-offset CTM pointing to ShibaStretch on outer strips
    const topStream = readPageContentLatin1(doc, page);
    expect(topStream).toContain("/ShibaStretch Do");
    expect(topStream).toContain("/ShibaMain Do");
  });

  it("keeps paper size and insets TrimBox to fill white margin in keepSize mode", async () => {
    const doc = await PDFLib.PDFDocument.create();
    const bPt = 3 * MM_TO_PT;
    const totalW = 200 + 2 * bPt;
    const totalH = 200 + 2 * bPt;
    const page = doc.addPage([totalW, totalH]);

    // Artwork drawn inside [bPt, bPt, 200, 200] with white full-page backdrop + 3mm empty white margin
    const stream = [
      "q",
      `1 1 1 rg 0 0 ${totalW.toFixed(4)} ${totalH.toFixed(4)} re f`,
      `0.2 0.6 0.3 rg ${bPt.toFixed(4)} ${(bPt + 50).toFixed(4)} 80 60 re f`,
      "Q"
    ].join("\n");
    writePageContentLatin1(doc, page, stream);

    const stats = await applyBleedToDoc(doc, {
      mode: "vector",
      pageSizeMode: "keepSize",
      bleedMm: 3
    });

    expect(stats[0].extrapolatedPaths).toBe(1);
    const media = readPdfBox(page, "MediaBox")!;
    const bleed = readPdfBox(page, "BleedBox")!;
    const trim = readPdfBox(page, "TrimBox")!;

    // Paper dimensions remain unchanged; TrimBox is inset by 3mm on all 4 sides
    expect(media.width).toBeCloseTo(totalW, 3);
    expect(media.height).toBeCloseTo(totalH, 3);
    expect(bleed.width).toBeCloseTo(totalW, 3);
    expect(trim.x).toBeCloseTo(bPt, 3);
    expect(trim.y).toBeCloseTo(bPt, 3);
    expect(trim.width).toBeCloseTo(200, 3);
    expect(trim.height).toBeCloseTo(200, 3);

    // The green rect touching inset TrimBox left edge x=bPt expands outward into [0, bPt]
    const outStream = readPageContentLatin1(doc, page);
    const nums = extractNumbersFromStream(outStream);
    expect(nums.some((n) => Math.abs(n - 0) < 0.05)).toBe(true);
  });
});
