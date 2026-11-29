import { describe, expect, it } from "vitest";
import { PDFLib } from "@/core/pdf-runtime";
import { computeMergePlan, mergePdfItems, parsePageRange } from "@/core/merge-engine";

async function makePdfWithSizes(sizes: Array<[number, number]>): Promise<Uint8Array> {
  const doc = await PDFLib.PDFDocument.create();
  for (const [w, h] of sizes) {
    doc.addPage([w, h]);
  }
  return await doc.save();
}

describe("ShibaPDF Merge Engine", () => {
  it("parsePageRange handles empty, single, forward/reverse, open-ended, Chinese punctuation, and invalid inputs", () => {
    expect(parsePageRange("", 4)).toEqual({ valid: true, indices: [0, 1, 2, 3] });
    expect(parsePageRange("2", 4)).toEqual({ valid: true, indices: [1] });
    expect(parsePageRange("1-3, 4", 5)).toEqual({ valid: true, indices: [0, 1, 2, 3] });
    expect(parsePageRange("4-2", 5)).toEqual({ valid: true, indices: [3, 2, 1] });
    expect(parsePageRange("-2, 4-", 5)).toEqual({ valid: true, indices: [0, 1, 3, 4] });
    expect(parsePageRange("1－2，4；3", 5)).toEqual({ valid: true, indices: [0, 1, 3, 2] });

    expect(parsePageRange("0", 4).valid).toBe(false);
    expect(parsePageRange("5", 4).valid).toBe(false);
    expect(parsePageRange("1-6", 4).valid).toBe(false);
    expect(parsePageRange("-", 4).valid).toBe(false);
    expect(parsePageRange("abc", 4).valid).toBe(false);
    expect(parsePageRange("1-2", 0).valid).toBe(false);
  });

  it("computeMergePlan pads blank pages only after odd non-last documents when padDuplexBlank is enabled", () => {
    const items = [
      { pageCount: 3, pageRange: "" }, // odd, not last -> pad
      { pageCount: 2, pageRange: "" }, // even -> no pad
      { pageCount: 5, pageRange: "1,3,5" }, // odd, not last -> pad
      { pageCount: 3, pageRange: "1" } // odd, last -> no pad
    ];

    const noPad = computeMergePlan(items, false);
    expect(noPad.valid).toBe(true);
    expect(noPad.totalSourcePages).toBe(9);
    expect(noPad.blankPagesAdded).toBe(0);
    expect(noPad.totalOutputPages).toBe(9);

    const withPad = computeMergePlan(items, true);
    expect(withPad.valid).toBe(true);
    expect(withPad.totalSourcePages).toBe(9);
    expect(withPad.blankPagesAdded).toBe(2);
    expect(withPad.totalOutputPages).toBe(11);
    expect(withPad.items.map((x) => x.padsBlankAfter)).toEqual([true, false, true, false]);

    const bad = computeMergePlan([{ pageCount: 2, pageRange: "9" }], true);
    expect(bad.valid).toBe(false);
  });

  it("mergePdfItems preserves custom order, page ranges, rotation, and duplex blank padding", async () => {
    const pdfA = await makePdfWithSizes([
      [200, 300],
      [210, 310],
      [220, 320]
    ]);
    const pdfB = await makePdfWithSizes([
      [400, 500],
      [410, 510]
    ]);

    const progressCalls: Array<[number, number]> = [];
    const result = await mergePdfItems(
      [
        { rawBytes: pdfA, pageCount: 3, pageRange: "3, 1", rotation: 90 },
        { rawBytes: pdfB, pageCount: 2, pageRange: "2", rotation: 0 },
        { rawBytes: pdfA, pageCount: 3, pageRange: "2", rotation: 180 }
      ],
      {
        padDuplexBlank: true,
        onProgress: (cur, total) => progressCalls.push([cur, total])
      }
    );

    // Item 1: 2 pages (even, no pad); Item 2: 1 page (odd, not last -> +1 blank matching 410x510); Item 3: 1 page (last -> no pad)
    expect(result.blankPagesAdded).toBe(1);
    expect(result.totalPages).toBe(5);
    expect(progressCalls).toEqual([
      [1, 4],
      [2, 4],
      [3, 4],
      [4, 4]
    ]);

    const mergedDoc = await PDFLib.PDFDocument.load(result.bytes);
    expect(mergedDoc.getPageCount()).toBe(5);

    const pages = mergedDoc.getPages();
    expect(pages[0].getSize()).toEqual({ width: 220, height: 320 });
    expect(pages[0].getRotation().angle).toBe(90);

    expect(pages[1].getSize()).toEqual({ width: 200, height: 300 });
    expect(pages[1].getRotation().angle).toBe(90);

    expect(pages[2].getSize()).toEqual({ width: 410, height: 510 });
    expect(pages[2].getRotation().angle).toBe(0);

    // Duplex blank page appended after item 2 matching its last copied page size
    expect(pages[3].getSize()).toEqual({ width: 410, height: 510 });

    expect(pages[4].getSize()).toEqual({ width: 210, height: 310 });
    expect(pages[4].getRotation().angle).toBe(180);
  });
});
