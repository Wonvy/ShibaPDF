import { PDFLib } from "./pdf-runtime";

export interface PageRangeResult {
  valid: boolean;
  indices: number[];
  error?: string;
}

/**
 * Parse a 1-based page range string (e.g. "1-3, 5", "3-1", "-2", "4-")
 * into 0-based page indices. Supports Chinese/full-width punctuation.
 */
export function parsePageRange(input: string, maxPages: number): PageRangeResult {
  if (!Number.isFinite(maxPages) || maxPages <= 0) {
    return { valid: false, indices: [], error: "empty" };
  }

  const trimmed = String(input || "").trim();
  if (!trimmed) {
    return {
      valid: true,
      indices: Array.from({ length: maxPages }, (_, i) => i)
    };
  }

  const normalized = trimmed
    .replace(/[，、；;]+/g, ",")
    .replace(/[～~–—－]+/g, "-");

  const tokens = normalized
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

  if (!tokens.length) {
    return {
      valid: true,
      indices: Array.from({ length: maxPages }, (_, i) => i)
    };
  }

  const indices: number[] = [];

  for (const token of tokens) {
    if (/^\d+$/.test(token)) {
      const pageNum = parseInt(token, 10);
      if (pageNum < 1 || pageNum > maxPages) {
        return { valid: false, indices: [], error: `Page ${pageNum} out of range 1-${maxPages}` };
      }
      indices.push(pageNum - 1);
      continue;
    }

    const rangeMatch = /^(\d*)-(\d*)$/.exec(token);
    if (rangeMatch) {
      const [, startStr, endStr] = rangeMatch;
      if (!startStr && !endStr) {
        return { valid: false, indices: [], error: `Invalid range token "${token}"` };
      }
      const start = startStr ? parseInt(startStr, 10) : 1;
      const end = endStr ? parseInt(endStr, 10) : maxPages;
      if (start < 1 || start > maxPages || end < 1 || end > maxPages) {
        return { valid: false, indices: [], error: `Range ${start}-${end} out of range 1-${maxPages}` };
      }
      if (start <= end) {
        for (let p = start; p <= end; p++) indices.push(p - 1);
      } else {
        for (let p = start; p >= end; p--) indices.push(p - 1);
      }
      continue;
    }

    return { valid: false, indices: [], error: `Invalid token "${token}"` };
  }

  if (!indices.length) {
    return { valid: false, indices: [], error: "empty" };
  }

  return { valid: true, indices };
}

export interface MergePlanItem {
  index: number;
  pageIndices: number[];
  valid: boolean;
  error?: string;
  padsBlankAfter: boolean;
}

export interface MergePlanSummary {
  valid: boolean;
  items: MergePlanItem[];
  totalSourcePages: number;
  blankPagesAdded: number;
  totalOutputPages: number;
}

/**
 * Compute per-document page selection and optional duplex blank-page padding.
 */
export function computeMergePlan(
  items: Array<{ pageCount: number; pageRange?: string }>,
  padDuplexBlank: boolean
): MergePlanSummary {
  const planItems: MergePlanItem[] = [];
  let totalSourcePages = 0;
  let blankPagesAdded = 0;
  let allValid = items.length > 0;

  items.forEach((item, idx) => {
    const parsed = parsePageRange(item.pageRange ?? "", item.pageCount);
    const isLast = idx === items.length - 1;
    const padsBlankAfter =
      Boolean(padDuplexBlank) && parsed.valid && !isLast && parsed.indices.length % 2 === 1;

    if (!parsed.valid) {
      allValid = false;
    } else {
      totalSourcePages += parsed.indices.length;
      if (padsBlankAfter) blankPagesAdded += 1;
    }

    planItems.push({
      index: idx,
      pageIndices: parsed.indices,
      valid: parsed.valid,
      error: parsed.error,
      padsBlankAfter
    });
  });

  return {
    valid: allValid && totalSourcePages > 0,
    items: planItems,
    totalSourcePages,
    blankPagesAdded,
    totalOutputPages: totalSourcePages + blankPagesAdded
  };
}

export interface MergePdfInputItem {
  rawBytes: Uint8Array;
  pageCount: number;
  pageRange?: string;
  rotation?: number;
}

export interface MergePdfOptions {
  padDuplexBlank?: boolean;
  onProgress?: (cur: number, total: number) => void;
}

/**
 * Losslessly merge multiple PDF documents according to order, page ranges,
 * per-document rotation, and optional duplex blank-page padding.
 */
export async function mergePdfItems(
  items: MergePdfInputItem[],
  options?: MergePdfOptions
): Promise<{ bytes: Uint8Array; totalPages: number; blankPagesAdded: number }> {
  const padDuplexBlank = Boolean(options?.padDuplexBlank);
  const plan = computeMergePlan(items, padDuplexBlank);
  if (!plan.valid) {
    const bad = plan.items.find((it) => !it.valid);
    throw new Error(bad?.error || "Invalid merge configuration");
  }

  const outDoc = await PDFLib.PDFDocument.create();
  let donePages = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const planItem = plan.items[i];
    if (!planItem.pageIndices.length) continue;

    const srcDoc = await PDFLib.PDFDocument.load(item.rawBytes, { ignoreEncryption: true });
    const copiedPages = await outDoc.copyPages(srcDoc, planItem.pageIndices);
    const extraRot = (((item.rotation || 0) % 360) + 360) % 360;

    let lastCopied: any = null;
    for (const copied of copiedPages) {
      if (extraRot !== 0) {
        const curRot = copied.getRotation().angle || 0;
        copied.setRotation(PDFLib.degrees((curRot + extraRot) % 360));
      }
      outDoc.addPage(copied);
      lastCopied = copied;
      donePages += 1;
      options?.onProgress?.(donePages, plan.totalSourcePages);
    }

    if (planItem.padsBlankAfter && lastCopied) {
      const { width, height } = lastCopied.getSize();
      outDoc.addPage([width, height]);
    }
  }

  const bytes = await outDoc.save({ useObjectStreams: true });
  return {
    bytes,
    totalPages: outDoc.getPageCount(),
    blankPagesAdded: plan.blankPagesAdded
  };
}
