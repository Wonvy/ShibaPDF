// Shared 8-point Prepress Preflight Aggregator (1-to-1 parity with v2.1.7)
import { ShibaPrepress } from "./engines";
import type { PageSlot, SourceDocEntry } from "@/store/useWorkspaceStore";

const PT_TO_MM = 25.4 / 72.0;

export interface PreflightHighlightLoc {
  slotIdx: number;
  u: number;
  v: number;
  uw: number;
  vh: number;
  kind?: string;
  label: string;
  isPerimeter?: boolean;
}

export interface PreflightAuditItem {
  id: string;
  status: "ok" | "warn" | "err";
  title: string;
  desc: string;
  locations: PreflightHighlightLoc[];
  fixAction?: "exportK100" | "openBleed";
}

export interface PreflightFlatStep {
  cardIdx: number;
  slotIdx: number;
  locations: PreflightHighlightLoc[];
}

type TFn = (key: string, vars?: Record<string, string | number>) => string;

function getSlotSizeMm(slot: PageSlot, sourceDocs: Map<string, SourceDocEntry>) {
  const doc = sourceDocs.get(slot.docId);
  const orig = doc?.origPages[slot.origIdx];
  if (!orig) return { wMm: 210, hMm: 297 };
  const isRot90 = ((orig.rot + slot.extraRot) % 180) !== 0;
  return {
    wMm: isRot90 ? orig.hPt * PT_TO_MM : orig.wPt * PT_TO_MM,
    hMm: isRot90 ? orig.wPt * PT_TO_MM : orig.hPt * PT_TO_MM
  };
}

export function buildAggregatedPreflightItems(
  docOrder: string[],
  sourceDocs: Map<string, SourceDocEntry>,
  pages: PageSlot[],
  t: TFn
): PreflightAuditItem[] {
  if (!pages.length || !docOrder.length) return [];

  const keyToSlot = new Map<string, number>();
  pages.forEach((s, slotIdx) => {
    const k = `${s.docId}_${s.origIdx}`;
    if (!keyToSlot.has(k)) keyToSlot.set(k, slotIdx);
  });

  let isEncrypted = false;
  let nonK100Pages = 0;
  const nonK100Locs: PreflightHighlightLoc[] = [];
  const lowDpiLocs: PreflightHighlightLoc[] = [];
  const rgbImgLocs: PreflightHighlightLoc[] = [];
  const placedDpis: { pageIdx: number; dpi: number }[] = [];
  let rgbImageCount = 0;
  let rgbVectorPages = 0;
  let smaskCount = 0;
  let gradientCount = 0;
  const fontMap = new Map<string, boolean>();

  docOrder.forEach((docId) => {
    const doc = sourceDocs.get(docId);
    const pf = doc?.preflight;
    if (!pf) return;
    if (pf.isEncrypted) isEncrypted = true;

    (pf.fonts || []).forEach(([fName, emb]: [string, boolean]) => {
      if (!fontMap.has(fName) || !emb) fontMap.set(fName, Boolean(emb));
    });
    (pf.fontDetails || []).forEach((f: { name?: string; embedded?: boolean }) => {
      if (!f?.name) return;
      if (!fontMap.has(f.name) || !f.embedded) fontMap.set(f.name, Boolean(f.embedded));
    });

    rgbImageCount += pf.rgbImageCount || 0;
    rgbVectorPages += pf.rgbVectorPages || 0;
    smaskCount += pf.smaskCount || 0;
    gradientCount += pf.gradientCount || 0;

    const activeOrigSet = new Set<number>();
    (pf.nonK100Locs || []).forEach((l: any) => {
      const slotIdx = keyToSlot.get(`${docId}_${l.pageIdx ?? 0}`);
      if (slotIdx !== undefined) {
        activeOrigSet.add(l.pageIdx ?? 0);
        nonK100Locs.push({
          slotIdx,
          u: l.u ?? 0.05,
          v: l.v ?? 0.05,
          uw: l.uw ?? 0.9,
          vh: l.vh ?? 0.9,
          kind: "nonK100",
          isPerimeter: Boolean(l.isPerimeter),
          label: t("pfTagNonK100")
        });
      }
    });
    nonK100Pages += activeOrigSet.size;

    (pf.placedDpis || []).forEach((d: any) => {
      if (keyToSlot.has(`${docId}_${d.pageIdx ?? 0}`)) placedDpis.push(d);
    });
    (pf.lowDpiLocs || []).forEach((l: any) => {
      const slotIdx = keyToSlot.get(`${docId}_${l.pageIdx ?? 0}`);
      if (slotIdx !== undefined) {
        lowDpiLocs.push({
          slotIdx,
          u: l.u ?? 0.05,
          v: l.v ?? 0.05,
          uw: l.uw ?? 0.4,
          vh: l.vh ?? 0.4,
          kind: "lowDpi",
          label: t("pfTagLowDpi", { dpi: Math.round(l.dpi || 0) })
        });
      }
    });
    (pf.rgbImgLocs || []).forEach((l: any) => {
      const slotIdx = keyToSlot.get(`${docId}_${l.pageIdx ?? 0}`);
      if (slotIdx !== undefined) {
        rgbImgLocs.push({
          slotIdx,
          u: l.u ?? 0.05,
          v: l.v ?? 0.05,
          uw: l.uw ?? 0.4,
          vh: l.vh ?? 0.4,
          kind: "rgbImg",
          label: t("pfTagRgbImg")
        });
      }
    });
  });

  // Bleed & Page Size uniformity across active slots
  const firstSz = getSlotSizeMm(pages[0], sourceDocs);
  const uniformSize = pages.every((s) => {
    const sz = getSlotSizeMm(s, sourceDocs);
    return Math.abs(sz.wMm - firstSz.wMm) <= 1.0 && Math.abs(sz.hMm - firstSz.hMm) <= 1.0;
  });

  const knownSizes: { w: number; h: number }[] = ShibaPrepress?.KNOWN_NET_SIZES || [];
  let matchedBleed: number | null = null;
  if (uniformSize) {
    for (const spec of knownSizes) {
      if (Math.abs(firstSz.wMm - spec.w) <= 0.9 && Math.abs(firstSz.hMm - spec.h) <= 0.9) {
        matchedBleed = 0;
        break;
      }
      for (const bCand of [3, 5]) {
        if (Math.abs(firstSz.wMm - (spec.w + 2 * bCand)) <= 0.9 && Math.abs(firstSz.hMm - (spec.h + 2 * bCand)) <= 0.9) {
          matchedBleed = bCand;
          break;
        }
      }
      if (matchedBleed !== null) break;
    }
  }

  let singleEquiv = 0;
  pages.forEach((s) => {
    const sz = getSlotSizeMm(s, sourceDocs);
    singleEquiv += sz.wMm > sz.hMm ? 2 : 1;
  });

  const items: PreflightAuditItem[] = [];

  // 1. Black Text & K100
  if (nonK100Pages > 0) {
    items.push({
      id: "k100",
      status: "warn",
      title: t("pfBlackTitle"),
      desc: t("pfBlackWarn", { n: nonK100Pages }),
      fixAction: "exportK100",
      locations: nonK100Locs
    });
  } else {
    items.push({
      id: "k100",
      status: "ok",
      title: t("pfBlackTitle"),
      desc: t("pfBlackOk"),
      locations: []
    });
  }

  // 2. Bleed & Size (prefer explicit PDF TrimBox/BleedBox when available, fallback to KNOWN_NET_SIZES)
  const slotPageBoxes = pages.map((s) => sourceDocs.get(s.docId)?.preflight?.pageBoxes?.[s.origIdx] || null);
  const allHaveExplicitTrim = slotPageBoxes.every((pb) => Boolean(pb?.hasTrimBox));

  if (!uniformSize && !allHaveExplicitTrim) {
    items.push({
      id: "bleed",
      status: "warn",
      title: t("pfBleedTitle"),
      desc: t("pfBleedMixed"),
      fixAction: "openBleed",
      locations: []
    });
  } else if (allHaveExplicitTrim) {
    const lowBleedSlots: number[] = [];
    let sampleBleedVal = 3;
    let sampleTrimW = firstSz.wMm;
    let sampleTrimH = firstSz.hMm;

    slotPageBoxes.forEach((pb, slotIdx) => {
      if (!pb) return;
      const b = pb.bleedMm || { left: 0, right: 0, top: 0, bottom: 0 };
      const sidesOk = [b.left, b.right, b.top, b.bottom].filter((v: number) => v >= 2.4).length;
      if (sidesOk < 3 || b.top < 2.4 || b.bottom < 2.4) {
        lowBleedSlots.push(slotIdx);
      } else {
        sampleBleedVal = Math.max(b.left, b.right, b.top, b.bottom);
      }
      if (slotIdx === 0) {
        sampleTrimW = pb.trimWMm || firstSz.wMm;
        sampleTrimH = pb.trimHMm || firstSz.hMm;
      }
    });

    if (lowBleedSlots.length > 0) {
      const noBleedLocs: PreflightHighlightLoc[] = lowBleedSlots.map((slotIdx) => ({
        slotIdx,
        u: 0.008,
        v: 0.01,
        uw: 0.984,
        vh: 0.98,
        isPerimeter: true,
        label: t("pfTagNoBleed")
      }));
      items.push({
        id: "bleed",
        status: "warn",
        title: t("pfBleedTitle"),
        desc: t("pfBleedNone", { w: sampleTrimW.toFixed(1), h: sampleTrimH.toFixed(1) }),
        fixAction: "openBleed",
        locations: noBleedLocs
      });
    } else {
      items.push({
        id: "bleed",
        status: "ok",
        title: t("pfBleedTitle"),
        desc: t("pfBleedHas", {
          w: firstSz.wMm.toFixed(1),
          h: firstSz.hMm.toFixed(1),
          b: Number(sampleBleedVal.toFixed(1))
        }),
        locations: []
      });
    }
  } else if (matchedBleed === 0) {
    const noBleedLocs: PreflightHighlightLoc[] = pages.map((_, slotIdx) => ({
      slotIdx,
      u: 0.008,
      v: 0.01,
      uw: 0.984,
      vh: 0.98,
      isPerimeter: true,
      label: t("pfTagNoBleed")
    }));
    items.push({
      id: "bleed",
      status: "warn",
      title: t("pfBleedTitle"),
      desc: t("pfBleedNone", { w: firstSz.wMm.toFixed(1), h: firstSz.hMm.toFixed(1) }),
      fixAction: "openBleed",
      locations: noBleedLocs
    });
  } else if (matchedBleed !== null && matchedBleed > 0) {
    items.push({
      id: "bleed",
      status: "ok",
      title: t("pfBleedTitle"),
      desc: t("pfBleedHas", { w: firstSz.wMm.toFixed(1), h: firstSz.hMm.toFixed(1), b: matchedBleed }),
      locations: []
    });
  } else {
    items.push({
      id: "bleed",
      status: "ok",
      title: t("pfBleedTitle"),
      desc: t("pfBleedCustom", { w: firstSz.wMm.toFixed(1), h: firstSz.hMm.toFixed(1) }),
      locations: []
    });
  }

  // 3. Fonts
  const fontsArr = Array.from(fontMap.entries());
  const unembedded = fontsArr.filter(([, emb]) => !emb).map(([n]) => n);
  if (unembedded.length > 0) {
    items.push({
      id: "fonts",
      status: "err",
      title: t("pfFontTitle"),
      desc: `${t("pfFontErr", { n: unembedded.length })} (${unembedded.join(", ")})`,
      locations: []
    });
  } else if (fontsArr.length === 0) {
    items.push({
      id: "fonts",
      status: "ok",
      title: t("pfFontTitle"),
      desc: t("pfFontNoFonts"),
      locations: []
    });
  } else {
    items.push({
      id: "fonts",
      status: "ok",
      title: t("pfFontTitle"),
      desc: t("pfFontOk", { n: fontsArr.length }),
      locations: []
    });
  }

  // 4. Image DPI
  if (!placedDpis.length) {
    items.push({
      id: "dpi",
      status: "ok",
      title: t("pfDpiTitle"),
      desc: t("pfDpiNoImg"),
      locations: []
    });
  } else {
    const dpis = placedDpis.map((x) => x.dpi);
    const minDpi = Math.round(Math.min(...dpis));
    const maxDpi = Math.round(Math.max(...dpis));
    if (minDpi < 150) {
      items.push({
        id: "dpi",
        status: "err",
        title: t("pfDpiTitle"),
        desc: t("pfDpiErr", { min: minDpi }),
        locations: lowDpiLocs
      });
    } else if (minDpi < 250) {
      items.push({
        id: "dpi",
        status: "warn",
        title: t("pfDpiTitle"),
        desc: t("pfDpiWarn", { min: minDpi }),
        locations: lowDpiLocs
      });
    } else {
      items.push({
        id: "dpi",
        status: "ok",
        title: t("pfDpiTitle"),
        desc: t("pfDpiOk", { n: placedDpis.length, min: minDpi, max: maxDpi }),
        locations: []
      });
    }
  }

  // 5. Color Space
  if (rgbImageCount > 0 || rgbVectorPages > 0) {
    items.push({
      id: "colorspace",
      status: "warn",
      title: t("pfColorTitle"),
      desc: t("pfColorWarn", { rgbImg: rgbImageCount, rgbVec: rgbVectorPages }),
      locations: rgbImgLocs
    });
  } else {
    items.push({
      id: "colorspace",
      status: "ok",
      title: t("pfColorTitle"),
      desc: t("pfColorOk"),
      locations: []
    });
  }

  // 6. Transparency
  items.push({
    id: "transparency",
    status: "ok",
    title: t("pfTransTitle"),
    desc: smaskCount + gradientCount > 0 ? t("pfTransOk", { smask: smaskCount, grad: gradientCount }) : t("pfTransNone"),
    locations: []
  });

  // 7. Booklet 4P Multiple
  if (singleEquiv <= 2) {
    items.push({
      id: "booklet4p",
      status: "ok",
      title: t("pfBookletTitle"),
      desc: t("pfBookletLeaflet", { p: singleEquiv }),
      locations: []
    });
  } else if (singleEquiv % 4 === 0) {
    items.push({
      id: "booklet4p",
      status: "ok",
      title: t("pfBookletTitle"),
      desc: t("pfBookletOk", { p: singleEquiv }),
      locations: []
    });
  } else {
    items.push({
      id: "booklet4p",
      status: "warn",
      title: t("pfBookletTitle"),
      desc: t("pfBookletWarn", {
        p: singleEquiv,
        prev: Math.floor(singleEquiv / 4) * 4,
        next: Math.ceil(singleEquiv / 4) * 4
      }),
      locations: []
    });
  }

  // 8. Encryption
  items.push({
    id: "security",
    status: isEncrypted ? "warn" : "ok",
    title: t("pfSecTitle"),
    desc: isEncrypted ? t("pfSecWarn") : t("pfSecOk"),
    locations: []
  });

  return items;
}

export function buildPreflightFlatSteps(items: PreflightAuditItem[]): PreflightFlatStep[] {
  const flatSteps: PreflightFlatStep[] = [];
  items.forEach((it, cardIdx) => {
    if (!it.locations.length) return;
    const uniqueSlots = Array.from(new Set(it.locations.map((l) => l.slotIdx))).sort((a, b) => a - b);
    uniqueSlots.forEach((slotIdx) => {
      flatSteps.push({ cardIdx, slotIdx, locations: it.locations });
    });
  });
  return flatSteps;
}
