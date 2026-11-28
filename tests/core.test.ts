import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createLruCache, createUndoAssetStore, releaseCanvas } from "@/core/runtime-utils";
import { createZipBlob } from "@/core/zip";

const root = path.resolve(__dirname, "..");

function loadLegacyBrowserModule(relPath: string) {
  const code = fs.readFileSync(path.join(root, relPath), "utf8");
  const win: Record<string, any> = {};
  const ctx = vm.createContext({
    window: win,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    Uint32Array,
    ArrayBuffer,
    DataView,
    Blob,
    Map,
    Set,
    Math,
    console
  });
  vm.runInContext(code, ctx, { filename: relPath });
  return win;
}

describe("ShibaPDF Core Engines", () => {
  it("LRU cache evicts least-recently-used and releases canvas memory", () => {
    const evicted: string[] = [];
    const cache = createLruCache<string, { width: number; height: number }>(2, (cv, k) => {
      releaseCanvas(cv);
      evicted.push(k);
    });

    const c1 = { width: 100, height: 100 };
    const c2 = { width: 200, height: 200 };
    const c3 = { width: 300, height: 300 };

    cache.set("doc1_0", c1);
    cache.set("doc1_1", c2);
    expect(cache.get("doc1_0")).toBe(c1);
    cache.set("doc2_0", c3);

    expect(evicted).toEqual(["doc1_1"]);
    expect(c2.width).toBe(0);
    expect(c2.height).toBe(0);

    cache.purgeByPrefix("doc1_");
    expect(cache.size).toBe(1);
    expect(c1.width).toBe(0);
    expect(cache.has("doc2_0")).toBe(true);
  });

  it("UndoAssetStore deduplicates large dataUrls and restores losslessly", () => {
    const store = createUndoAssetStore();
    const bigImg = "data:image/png;base64," + "A".repeat(4000);
    const pages = [
      { uid: "p1", imgEdits: [{ id: "im1", dataUrl: bigImg }] },
      { uid: "p2", imgEdits: [{ id: "im2", dataUrl: bigImg }] }
    ];

    const serialized = store.serializePages(pages);
    expect(serialized.length).toBeLessThan(400);
    expect(serialized).not.toContain("AAAA");

    const restored = store.deserializePages(serialized);
    expect(restored).toEqual(pages);
  });

  it("createZipBlob produces valid ZIP headers and EOCD for UTF-8 filenames", async () => {
    const blob = createZipBlob([
      { name: "页面_01.png", data: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]) },
      { name: "page_02.jpg", data: new Uint8Array([255, 216, 255, 224]) }
    ]);
    const buf = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

    expect(view.getUint32(0, true)).toBe(0x04034b50);
    const eocdOffset = buf.length - 22;
    expect(view.getUint32(eocdOffset, true)).toBe(0x06054b50);
    expect(view.getUint16(eocdOffset + 8, true)).toBe(2);
    expect(view.getUint16(eocdOffset + 10, true)).toBe(2);
  });

  it("ShibaImpose computes 4P-padded booklet and 4-Up N-Up plans", () => {
    const win = loadLegacyBrowserModule("src/imposition.js");
    const slots6 = Array.from({ length: 6 }, (_, i) => ({ uid: `p${i + 1}` }));
    const getSizePt = () => ({ wPt: 595, hPt: 842 });

    const booklet = win.ShibaImpose.computeImpositionPlan(slots6, getSizePt, {
      type: "booklet",
      sheetPreset: "auto",
      gutterMm: 0,
      cropMarks: true,
      autoSplitSpreads: false
    });
    expect(booklet.paddedTotal).toBe(8);
    expect(booklet.sheets.length).toBe(4);
    expect(booklet.sheets[0].placements.length).toBe(2);

    const nup = win.ShibaImpose.computeImpositionPlan(slots6, getSizePt, {
      type: "nup",
      nup: 4,
      sheetPreset: "sra3",
      gutterMm: 3,
      cropMarks: true,
      autoSplitSpreads: false
    });
    expect(nup.sheets.length).toBe(2);
  });

  it("SHIBA_I18N maintains 100% key parity between zh and en", () => {
    const win = loadLegacyBrowserModule("src/i18n.js");
    const zhKeys = Object.keys(win.SHIBA_I18N.zh).sort();
    const enKeys = Object.keys(win.SHIBA_I18N.en).sort();
    expect(zhKeys).toEqual(enKeys);
    expect(zhKeys.length).toBeGreaterThanOrEqual(300);
  });
});
