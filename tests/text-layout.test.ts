import { describe, expect, it } from "vitest";
import {
  buildEditableTextBlocks,
  groupLinesIntoParagraphs,
  groupSpansIntoLines,
  nativeRunsToEditableBlocks,
  reconcilePdfJsWithNativeRuns,
  type RawPdfJsSpan
} from "@/core/text-layout";
import type { NativeTextRun } from "@/core/native-pdf-edit";

describe("Smart PDF Text Layout & Reflow Engine", () => {
  const PAGE_W = 595;
  const PAGE_H = 842;

  it("reconciles pdf.js spans with Rust NativeTextRuns to attach opRefs and exact CMYK/RGB colors", () => {
    const pdfJsSpans: RawPdfJsSpan[] = [
      {
        id: "sp_1",
        str: "侨安教育",
        u: 0.1,
        v: 0.2,
        uw: 0.16,
        vh: 0.03,
        baselineV: 0.225,
        fontPt: 22,
        origFontName: "SimHei",
        fontKey: "orig:SimHei",
        bold: true
      },
      {
        id: "sp_2",
        str: "集团",
        u: 0.262,
        v: 0.2,
        uw: 0.08,
        vh: 0.03,
        baselineV: 0.225,
        fontPt: 22,
        origFontName: "SimHei",
        fontKey: "orig:SimHei",
        bold: true
      }
    ];

    const nativeRuns: NativeTextRun[] = [
      {
        stream_key: "page",
        op_index: 4,
        text: "侨安教育",
        u: 0.1,
        v: 0.2,
        uw: 0.16,
        vh: 0.03,
        baseline_v: 0.225,
        font_pt: 22,
        orig_font_name: "SimHei",
        font_weight: 700,
        bold: true,
        italic: false,
        color_hex: "#15803d",
        fill_color: { space: "cmyk", c: 0.8, m: 0.0, y: 0.7, k: 0.2 },
        opacity: 0.9,
        char_space: 0,
        horiz_scale: 100,
        rotation_deg: 0,
        render_mode: 0
      },
      {
        stream_key: "page",
        op_index: 5,
        text: "集团",
        u: 0.262,
        v: 0.2,
        uw: 0.08,
        vh: 0.03,
        baseline_v: 0.225,
        font_pt: 22,
        orig_font_name: "SimHei",
        font_weight: 700,
        bold: true,
        italic: false,
        color_hex: "#15803d",
        fill_color: { space: "cmyk", c: 0.8, m: 0.0, y: 0.7, k: 0.2 },
        opacity: 0.9,
        char_space: 0,
        horiz_scale: 100,
        rotation_deg: 0,
        render_mode: 0
      }
    ];

    const reconciled = reconcilePdfJsWithNativeRuns(pdfJsSpans, nativeRuns);
    expect(reconciled).toHaveLength(2);
    expect(reconciled[0].color).toBe("#15803d");
    expect(reconciled[0].fillColor).toEqual({ space: "cmyk", c: 0.8, m: 0.0, y: 0.7, k: 0.2 });
    expect(reconciled[0].opacity).toBeCloseTo(0.9);
    expect(reconciled[0].opRefs).toEqual([{ stream_key: "page", op_index: 4 }]);
    expect(reconciled[1].opRefs).toEqual([{ stream_key: "page", op_index: 5 }]);
  });

  it("merges fragmented same-baseline spans into lines while keeping separate columns apart", () => {
    const spans = reconcilePdfJsWithNativeRuns(
      [
        {
          id: "a",
          str: "Hello",
          u: 0.1,
          v: 0.1,
          uw: 0.06,
          vh: 0.018,
          baselineV: 0.115,
          fontPt: 12,
          origFontName: "Arial"
        },
        {
          id: "b",
          str: "World",
          u: 0.168, // gap ~0.008 * 595 = 4.76pt (> 0.22 * 12 = 2.64pt, <= 1.2 * 12 = 14.4pt)
          v: 0.1,
          uw: 0.06,
          vh: 0.018,
          baselineV: 0.115,
          fontPt: 12,
          origFontName: "Arial"
        },
        {
          id: "c",
          str: "RightColumn",
          u: 0.65, // wide gap across page -> separate column!
          v: 0.1,
          uw: 0.12,
          vh: 0.018,
          baselineV: 0.115,
          fontPt: 12,
          origFontName: "Arial"
        }
      ],
      []
    );

    const lines = groupSpansIntoLines(spans, PAGE_W, PAGE_H);
    expect(lines).toHaveLength(2);
    expect(lines[0].str).toBe("Hello World");
    expect(lines[1].str).toBe("RightColumn");
  });

  it("clusters multi-line paragraphs for reflow while leaving single-line headings unconstrained", () => {
    const spans: RawPdfJsSpan[] = [
      // Single-line heading
      {
        id: "h1",
        str: "侨安教育集团",
        u: 0.1,
        v: 0.08,
        uw: 0.35,
        vh: 0.032,
        baselineV: 0.105,
        fontPt: 24,
        origFontName: "SimHei",
        bold: true
      },
      // 3-line left-aligned body paragraph (12pt, 1.5x leading = 18pt / 842 = 0.02138)
      {
        id: "p1",
        str: "深耕华侨生联考18载，助力海外华侨学子圆梦",
        u: 0.1,
        v: 0.16,
        uw: 0.55,
        vh: 0.016,
        baselineV: 0.172,
        fontPt: 12,
        origFontName: "Microsoft YaHei"
      },
      {
        id: "p2",
        str: "国内双一流名校，提供一站式升学指导服务。",
        u: 0.1,
        v: 0.1814,
        uw: 0.54,
        vh: 0.016,
        baselineV: 0.1934,
        fontPt: 12,
        origFontName: "Microsoft YaHei"
      },
      {
        id: "p3",
        str: "欢迎咨询全国招生办公室。",
        u: 0.1,
        v: 0.2028,
        uw: 0.3,
        vh: 0.016,
        baselineV: 0.2148,
        fontPt: 12,
        origFontName: "Microsoft YaHei"
      }
    ];

    const paraBlocks = buildEditableTextBlocks(spans, [], PAGE_W, PAGE_H, "paragraph");
    expect(paraBlocks).toHaveLength(2);

    // Single-line heading MUST NOT force a boxWidthU (prevents premature wrapping!)
    expect(paraBlocks[0].isMultiLine).toBe(false);
    expect(paraBlocks[0].boxWidthU).toBeUndefined();
    expect(paraBlocks[0].str).toBe("侨安教育集团");

    // Multi-line paragraph MUST cluster together with inferred lineHeight ~ 1.5 and boxWidthU
    expect(paraBlocks[1].isMultiLine).toBe(true);
    expect(paraBlocks[1].boxWidthU).toBeCloseTo(0.55, 3);
    expect(paraBlocks[1].lineHeight).toBeCloseTo(1.5, 1);
    expect(paraBlocks[1].str.split("\n")).toHaveLength(3);

    // Line mode keeps every line separate
    const lineBlocks = buildEditableTextBlocks(spans, [], PAGE_W, PAGE_H, "line");
    expect(lineBlocks).toHaveLength(4);
    expect(lineBlocks.every((b) => !b.isMultiLine && b.boxWidthU === undefined)).toBe(true);
  });

  it("infers center alignment for centered multi-line blocks", () => {
    const lines = reconcilePdfJsWithNativeRuns(
      [
        {
          id: "c1",
          str: "Centered Title Line One",
          u: 0.25,
          v: 0.2,
          uw: 0.5,
          vh: 0.02,
          baselineV: 0.215,
          fontPt: 16,
          origFontName: "SimSun"
        },
        {
          id: "c2",
          str: "Subtitle",
          u: 0.4,
          v: 0.228,
          uw: 0.2,
          vh: 0.02,
          baselineV: 0.243,
          fontPt: 16,
          origFontName: "SimSun"
        }
      ],
      []
    );

    const paras = groupLinesIntoParagraphs(lines, PAGE_W, PAGE_H);
    expect(paras).toHaveLength(1);
    expect(paras[0].textAlign).toBe("center");
  });

  it("builds authoritative editable blocks directly from Google PDFium NativeTextRuns", () => {
    const k100: NativeTextRun["fill_color"] = { space: "cmyk", c: 0, m: 0, y: 0, k: 1 };
    const pdfiumRuns: NativeTextRun[] = [
      {
        stream_key: "pdfium",
        op_index: 0,
        text: "PDFium Authoritative Heading",
        u: 0.1,
        v: 0.08,
        uw: 0.42,
        vh: 0.032,
        baseline_v: 0.105,
        font_pt: 24,
        orig_font_name: "SimHei",
        font_weight: 700,
        bold: true,
        italic: false,
        color_hex: "#000000",
        fill_color: k100,
        opacity: 1,
        char_space: 0,
        horiz_scale: 100,
        rotation_deg: 0,
        render_mode: 0
      },
      {
        stream_key: "pdfium",
        op_index: 1,
        text: "First body line with exact object tracking",
        u: 0.1,
        v: 0.16,
        uw: 0.56,
        vh: 0.016,
        baseline_v: 0.172,
        font_pt: 12,
        orig_font_name: "Microsoft YaHei",
        font_weight: 400,
        bold: false,
        italic: false,
        color_hex: "#000000",
        fill_color: k100,
        opacity: 1,
        char_space: 0,
        horiz_scale: 100,
        rotation_deg: 0,
        render_mode: 0
      },
      {
        stream_key: "pdfium",
        op_index: 2,
        text: "Second body line merged into same paragraph.",
        u: 0.1,
        v: 0.1814,
        uw: 0.52,
        vh: 0.016,
        baseline_v: 0.1934,
        font_pt: 12,
        orig_font_name: "Microsoft YaHei",
        font_weight: 400,
        bold: false,
        italic: false,
        color_hex: "#000000",
        fill_color: k100,
        opacity: 1,
        char_space: 0,
        horiz_scale: 100,
        rotation_deg: 0,
        render_mode: 0
      }
    ];

    const paraBlocks = nativeRunsToEditableBlocks(pdfiumRuns, PAGE_W, PAGE_H, "paragraph");
    expect(paraBlocks).toHaveLength(2);
    expect(paraBlocks[0].isMultiLine).toBe(false);
    expect(paraBlocks[0].boxWidthU).toBeUndefined();
    expect(paraBlocks[0].opRefs).toEqual([{ stream_key: "pdfium", op_index: 0 }]);

    expect(paraBlocks[1].isMultiLine).toBe(true);
    expect(paraBlocks[1].boxWidthU).toBeCloseTo(0.56, 3);
    expect(paraBlocks[1].opRefs).toEqual([
      { stream_key: "pdfium", op_index: 1 },
      { stream_key: "pdfium", op_index: 2 }
    ]);
    expect(paraBlocks[1].fillColor).toEqual(k100);

    const lineBlocks = nativeRunsToEditableBlocks(pdfiumRuns, PAGE_W, PAGE_H, "line");
    expect(lineBlocks).toHaveLength(3);
    expect(lineBlocks.every((b) => !b.isMultiLine && b.boxWidthU === undefined)).toBe(true);
  });
});
