import { describe, expect, it } from "vitest";
import { buildReaderSpreadIndices, clampReaderZoom, computeReaderPageScale } from "../src/core/reader-layout";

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
});
