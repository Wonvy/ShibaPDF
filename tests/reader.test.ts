import { describe, expect, it } from "vitest";
import {
  buildReaderSpreadIndices,
  clampReaderZoom,
  computeExternalLoadPercent,
  computeReaderPageScale,
  computeReaderProgressPercent,
  findTextMatchesInPages,
  getAdjacentReaderSlot,
  getVisibleReaderRows
} from "../src/core/reader-layout";

describe("Reader Mode Layout Helpers", () => {
  it("clamps zoom safely within [0.35, 3.5]", () => {
    expect(clampReaderZoom(0.1)).toBe(0.35);
    expect(clampReaderZoom(5.0)).toBe(3.5);
    expect(clampReaderZoom(1.254)).toBe(1.25);
    expect(clampReaderZoom(Number.NaN)).toBe(1.0);
  });

  it("computes fit-width and fit-page ergonomics", () => {
    // A4 portrait (595x842 pt) inside a 1100x760 viewport
    const fitW = computeReaderPageScale(595, 842, 1100, 760, "single", "fit-width", 1);
    expect(fitW.cssW).toBe(980);
    expect(fitW.cssH).toBeGreaterThan(fitW.cssW);

    const fitP = computeReaderPageScale(595, 842, 1100, 760, "single", "fit-page", 1);
    expect(fitP.cssH).toBe(708);
    expect(fitP.cssW).toBeLessThanOrEqual(1100 - 64);

    const dualFitW = computeReaderPageScale(595, 842, 1100, 760, "dual", "fit-width", 1);
    expect(dualFitW.cssW).toBeLessThanOrEqual(620);
  });

  it("builds single and two-page cover-solo spread rows", () => {
    expect(buildReaderSpreadIndices(4, "single")).toEqual([[0], [1], [2], [3]]);
    expect(buildReaderSpreadIndices(2, "dual")).toEqual([[0, 1]]);
    expect(buildReaderSpreadIndices(5, "dual")).toEqual([[0], [1, 2], [3, 4]]);
    expect(buildReaderSpreadIndices(6, "dual")).toEqual([[0], [1, 2], [3, 4], [5]]);
  });

  it("computes monotonic external open progress percentages within [0, 100]", () => {
    const r0 = computeExternalLoadPercent("reading", 0, 2);
    const r1 = computeExternalLoadPercent("reading", 1, 2);
    const r2 = computeExternalLoadPercent("reading", 2, 2);
    const p1 = computeExternalLoadPercent("parsing", 1, 10);
    const p5 = computeExternalLoadPercent("parsing", 5, 10);
    const p10 = computeExternalLoadPercent("parsing", 10, 10);
    const ren = computeExternalLoadPercent("rendering", 1, 1);
    const done = computeExternalLoadPercent("done", 1, 1);

    expect([r0, r1, r2, p1, p5, p10, ren, done]).toEqual([8, 18, 28, 34, 58, 88, 95, 100]);
    expect(computeExternalLoadPercent("reading", -5, 0)).toBe(8);
    expect(computeExternalLoadPercent("parsing", 99, 10)).toBe(88);
  });

  it("computes adjacent page slots accurately in single and cover-solo dual spreads", () => {
    expect(getAdjacentReaderSlot(0, -1, 5, "single")).toBe(0);
    expect(getAdjacentReaderSlot(0, 1, 5, "single")).toBe(1);
    expect(getAdjacentReaderSlot(4, 1, 5, "single")).toBe(4);
    expect(getAdjacentReaderSlot(0, 1, 0, "single")).toBe(0);

    // 5-page dual layout: [[0], [1, 2], [3, 4]]
    expect(getAdjacentReaderSlot(0, 1, 5, "dual")).toBe(1);
    expect(getAdjacentReaderSlot(1, 1, 5, "dual")).toBe(3);
    expect(getAdjacentReaderSlot(2, 1, 5, "dual")).toBe(3);
    expect(getAdjacentReaderSlot(4, -1, 5, "dual")).toBe(1);
    expect(getAdjacentReaderSlot(2, -1, 5, "dual")).toBe(0);
    expect(getAdjacentReaderSlot(3, 1, 5, "dual")).toBe(3);

    // 2-page dual layout: [[0, 1]]
    expect(getAdjacentReaderSlot(0, 1, 2, "dual")).toBe(0);
    expect(getAdjacentReaderSlot(1, -1, 2, "dual")).toBe(0);

    // Continuous scroll layout steps by 1
    expect(getAdjacentReaderSlot(1, 1, 5, "scroll")).toBe(2);
    expect(getAdjacentReaderSlot(1, -1, 5, "scroll")).toBe(0);
  });

  it("renders strictly one active page in single mode and all spreads in scroll/dual mode", () => {
    expect(getVisibleReaderRows(0, 0, "single")).toEqual([]);
    expect(getVisibleReaderRows(5, 2, "single")).toEqual([[2]]);
    expect(getVisibleReaderRows(5, 99, "single")).toEqual([[4]]);
    expect(getVisibleReaderRows(4, 1, "scroll")).toEqual([[0], [1], [2], [3]]);
    expect(getVisibleReaderRows(5, 1, "dual")).toEqual([[0], [1, 2], [3, 4]]);
  });

  it("computes reading progress percentages and finds case-insensitive page text matches", () => {
    expect(computeReaderProgressPercent(0, 0)).toBe(0);
    expect(computeReaderProgressPercent(0, 4)).toBe(25);
    expect(computeReaderProgressPercent(3, 4)).toBe(100);

    const matches = findTextMatchesInPages(
      ["ShibaPDF Reader", "No hit here", "Hello shibapdf and SHIBAPDF!"],
      "ShibaPDF"
    );
    expect(matches).toEqual([
      { slotIdx: 0, matchIndexInPage: 0 },
      { slotIdx: 2, matchIndexInPage: 0 },
      { slotIdx: 2, matchIndexInPage: 1 }
    ]);
    expect(findTextMatchesInPages(["abc"], "   ")).toEqual([]);
  });
});
