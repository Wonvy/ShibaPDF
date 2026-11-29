// Prepress Pure K100 Stream Rewriter & 8-Point Preflight Inspector
window.ShibaPrepress = (function () {
  "use strict";

  const MM_TO_PT = 72.0 / 25.4;
  const KNOWN_NET_SIZES = [
    { w: 420, h: 285 }, { w: 420, h: 297 }, { w: 297, h: 210 },
    { w: 594, h: 420 }, { w: 370, h: 260 }, { w: 570, h: 210 },
    { w: 210, h: 285 }, { w: 210, h: 297 }, { w: 148.5, h: 210 }
  ];

  function uint8ToLatin1(u8) {
    const CHUNK = 0x8000;
    const parts = [];
    for (let i = 0; i < u8.length; i += CHUNK) {
      parts.push(String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK)));
    }
    return parts.join("");
  }

  function latin1ToUint8(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
    return out;
  }

  function isPdfWsCode(c) {
    return c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
  }

  function isPdfDelimChar(ch) {
    return ch === "(" || ch === ")" || ch === "<" || ch === ">" ||
           ch === "[" || ch === "]" || ch === "{" || ch === "}" ||
           ch === "/" || ch === "%";
  }

  function tokenizePdfContentStream(latin1) {
    const len = latin1.length;
    let pos = 0;
    const tokens = [];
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
      if (pos >= len) { trailingWs = wsBefore; break; }

      const ch = latin1[pos];
      if (ch === "(") {
        const start = pos++;
        let depth = 1;
        while (pos < len && depth > 0) {
          const cur = latin1[pos];
          if (cur === "\\") pos += 2;
          else { if (cur === "(") depth++; else if (cur === ")") depth--; pos++; }
        }
        tokens.push({ type: "str", raw: latin1.slice(start, pos), wsBefore });
      } else if (ch === "<") {
        if (latin1[pos + 1] === "<") { tokens.push({ type: "dictOpen", raw: "<<", wsBefore }); pos += 2; }
        else {
          const start = pos++;
          while (pos < len && latin1[pos] !== ">") pos++;
          if (pos < len) pos++;
          tokens.push({ type: "hex", raw: latin1.slice(start, pos), wsBefore });
        }
      } else if (ch === ">") {
        if (latin1[pos + 1] === ">") { tokens.push({ type: "dictClose", raw: ">>", wsBefore }); pos += 2; }
        else { tokens.push({ type: "other", raw: ">", wsBefore }); pos++; }
      } else if (ch === "[") { tokens.push({ type: "arrOpen", raw: "[", wsBefore }); pos++; }
      else if (ch === "]") { tokens.push({ type: "arrClose", raw: "]", wsBefore }); pos++; }
      else if (ch === "{" || ch === "}" || ch === ")") { tokens.push({ type: "other", raw: ch, wsBefore }); pos++; }
      else if (ch === "/") {
        const start = pos++;
        while (pos < len && !isPdfWsCode(latin1.charCodeAt(pos)) && !isPdfDelimChar(latin1[pos])) pos++;
        tokens.push({ type: "name", raw: latin1.slice(start, pos), wsBefore });
      } else {
        const start = pos;
        while (pos < len && !isPdfWsCode(latin1.charCodeAt(pos)) && !isPdfDelimChar(latin1[pos])) pos++;
        const word = latin1.slice(start, pos);

        if (word === "BI") {
          while (pos < len) {
            if (latin1[pos] === "I" && latin1[pos + 1] === "D" && pos > start &&
                (isPdfWsCode(latin1.charCodeAt(pos - 1)) || isPdfDelimChar(latin1[pos - 1])) &&
                (pos + 2 >= len || isPdfWsCode(latin1.charCodeAt(pos + 2)))) { pos += 3; break; }
            pos++;
          }
          while (pos < len) {
            if (latin1[pos] === "E" && latin1[pos + 1] === "I" &&
                isPdfWsCode(latin1.charCodeAt(pos - 1)) &&
                (pos + 2 >= len || isPdfWsCode(latin1.charCodeAt(pos + 2)) || isPdfDelimChar(latin1[pos + 2]))) { pos += 2; break; }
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

  function multiplyCtm(m1, m2) {
    return [
      m1[0] * m2[0] + m1[1] * m2[2],
      m1[0] * m2[1] + m1[1] * m2[3],
      m1[2] * m2[0] + m1[3] * m2[2],
      m1[2] * m2[1] + m1[3] * m2[3],
      m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
      m1[4] * m2[1] + m1[5] * m2[3] + m2[5]
    ];
  }

  function pdfBoxToVisualNorm(rawCrop, ctm) {
    const pts = [
      [ctm[4], ctm[5]],
      [ctm[0] + ctm[4], ctm[1] + ctm[5]],
      [ctm[2] + ctm[4], ctm[3] + ctm[5]],
      [ctm[0] + ctm[2] + ctm[4], ctm[1] + ctm[3] + ctm[5]]
    ];
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const minX = Math.max(rawCrop.x, Math.min(...xs));
    const maxX = Math.min(rawCrop.x + rawCrop.width, Math.max(...xs));
    const minY = Math.max(rawCrop.y, Math.min(...ys));
    const maxY = Math.min(rawCrop.y + rawCrop.height, Math.max(...ys));
    return {
      u: Math.max(0, (minX - rawCrop.x) / rawCrop.width),
      uw: Math.max(0.02, (maxX - minX) / rawCrop.width),
      v: Math.max(0, 1 - (maxY - rawCrop.y) / rawCrop.height),
      vh: Math.max(0.02, (maxY - minY) / rawCrop.height)
    };
  }

  const registeredEmbeddedFaces = new Map(); // cleanFontName -> CSS @font-face family name
  const registeredLocalFaces = new Map(); // cleanFontName -> CSS @font-face family name (full OS SFNT via queryLocalFonts)
  const localFontIndex = new Map(); // normalized postscript/full/family key -> FontData

  function normFontLookupKey(str) {
    return String(str || "")
      .replace(/--GBK1-0|--GB1-0|-GBK|-GB2312|-UTF8/gi, "")
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5]/g, "");
  }

  function indexSystemFontData(fontList) {
    if (!Array.isArray(fontList)) return 0;
    localFontIndex.clear();
    fontList.forEach((fd) => {
      if (!fd) return;
      [fd.postscriptName, fd.fullName, `${fd.family || ""}-${fd.style || ""}`, fd.family].forEach((k) => {
        const nk = normFontLookupKey(k);
        if (nk && !localFontIndex.has(nk)) localFontIndex.set(nk, fd);
      });
    });
    return localFontIndex.size;
  }

  function findMatchingLocalFontData(cleanName) {
    if (!cleanName || !localFontIndex.size) return null;
    const candidates = [cleanName, ...expandPdfFontAliases(cleanName).map((s) => s.replace(/"/g, ""))];
    for (const c of candidates) {
      const nk = normFontLookupKey(c);
      if (nk && localFontIndex.has(nk)) return localFontIndex.get(nk);
    }
    return null;
  }

  async function ensureLocalFontForPdfName(cleanName) {
    if (!cleanName || registeredLocalFaces.has(cleanName)) return registeredLocalFaces.has(cleanName);
    const fd = findMatchingLocalFontData(cleanName);
    if (!fd || typeof fd.blob !== "function" || typeof FontFace === "undefined") return false;
    try {
      const blob = await fd.blob();
      const buf = await blob.arrayBuffer();
      const fMeta = classifyPdfFontStyle(cleanName, null);
      const safeId = `ShibaLocalMatch_${registeredLocalFaces.size}_${cleanName.replace(/[^A-Za-z0-9]/g, "")}`;
      const face = new FontFace(safeId, buf, {
        weight: String(fMeta.fontWeight || 400),
        style: fMeta.italic ? "italic" : "normal"
      });
      await face.load();
      document.fonts.add(face);
      registeredLocalFaces.set(cleanName, safeId);
      return true;
    } catch (_) {
      return false;
    }
  }

  function hasValidUnicodeSfntCmap(u8) {
    if (!u8 || u8.length < 28) return false;
    const b0 = u8[0], b1 = u8[1], b2 = u8[2], b3 = u8[3];
    const isTtf = b0 === 0x00 && b1 === 0x01 && b2 === 0x00 && b3 === 0x00;
    const isOtto = b0 === 0x4f && b1 === 0x54 && b2 === 0x54 && b3 === 0x4f; // 'OTTO'
    const isTrue = b0 === 0x74 && b1 === 0x72 && b2 === 0x75 && b3 === 0x65; // 'true'
    if (!isTtf && !isOtto && !isTrue) return false;

    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const numTables = dv.getUint16(4, false);
    if (numTables === 0 || numTables > 80 || u8.length < 12 + numTables * 16) return false;

    for (let i = 0; i < numTables; i++) {
      const recOff = 12 + i * 16;
      const tag = String.fromCharCode(u8[recOff], u8[recOff + 1], u8[recOff + 2], u8[recOff + 3]);
      if (tag === "cmap") {
        const cmapOff = dv.getUint32(recOff + 8, false);
        const cmapLen = dv.getUint32(recOff + 12, false);
        if (cmapLen < 16 || cmapOff + cmapLen > u8.length) return false;
        const numSub = dv.getUint16(cmapOff + 2, false);
        if (numSub === 0 || cmapOff + 4 + numSub * 8 > u8.length) return false;
        for (let s = 0; s < numSub; s++) {
          const sOff = cmapOff + 4 + s * 8;
          const platId = dv.getUint16(sOff, false);
          const encId = dv.getUint16(sOff + 2, false);
          if (platId === 0 || (platId === 3 && (encId === 1 || encId === 10))) {
            return true;
          }
        }
        return false;
      }
    }
    return false;
  }

  // Parse PDF /ToUnicode CMap stream + optional /CIDToGIDMap stream into Map<unicodeBMP, glyphId>
  function parsePdfToUnicodeMap(toUniStreamObj, cidToGidStreamObj) {
    const uniToGid = new Map();
    if (!toUniStreamObj || !(toUniStreamObj instanceof PDFLib.PDFRawStream)) return uniToGid;
    try {
      const cmapBytes = PDFLib.decodePDFRawStream(toUniStreamObj).decode();
      const txt = uint8ToLatin1(cmapBytes);
      let cidMapBytes = null;
      if (cidToGidStreamObj && cidToGidStreamObj instanceof PDFLib.PDFRawStream) {
        try { cidMapBytes = PDFLib.decodePDFRawStream(cidToGidStreamObj).decode(); } catch (err) { if (window.ShibaRuntime) window.ShibaRuntime.debugLog("prepress", err); }
      }
      const mapCid = (cid) => {
        if (cidMapBytes && cid * 2 + 1 < cidMapBytes.length) {
          return (cidMapBytes[cid * 2] << 8) | cidMapBytes[cid * 2 + 1];
        }
        return cid;
      };

      const bfCharRe = /beginbfchar([\s\S]*?)endbfchar/g;
      let m;
      while ((m = bfCharRe.exec(txt)) !== null) {
        const pairRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
        let pm;
        while ((pm = pairRe.exec(m[1])) !== null) {
          const cid = parseInt(pm[1], 16);
          if (pm[2].length === 4) {
            const uni = parseInt(pm[2], 16);
            const gid = mapCid(cid);
            if (gid > 0 && uni >= 0x20 && uni <= 0xfffd && !uniToGid.has(uni)) {
              uniToGid.set(uni, gid);
            }
          }
        }
      }

      const bfRangeRe = /beginbfrange([\s\S]*?)endbfrange/g;
      while ((m = bfRangeRe.exec(txt)) !== null) {
        const lineRe = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g;
        let rm;
        while ((rm = lineRe.exec(m[1])) !== null) {
          const cStart = parseInt(rm[1], 16);
          const cEnd = parseInt(rm[2], 16);
          if (rm[3]) {
            if (rm[3].length === 4) {
              let uCur = parseInt(rm[3], 16);
              for (let c = cStart; c <= cEnd && c - cStart < 4096; c++, uCur++) {
                const gid = mapCid(c);
                if (gid > 0 && uCur >= 0x20 && uCur <= 0xfffd && !uniToGid.has(uCur)) {
                  uniToGid.set(uCur, gid);
                }
              }
            }
          } else if (rm[4]) {
            const hexItems = rm[4].match(/<([0-9A-Fa-f]+)>/g) || [];
            for (let k = 0; k < hexItems.length && cStart + k <= cEnd; k++) {
              const hx = hexItems[k].slice(1, -1);
              if (hx.length === 4) {
                const uVal = parseInt(hx, 16);
                const gid = mapCid(cStart + k);
                if (gid > 0 && uVal >= 0x20 && uVal <= 0xfffd && !uniToGid.has(uVal)) {
                  uniToGid.set(uVal, gid);
                }
              }
            }
          }
        }
      }
    } catch (err) { if (window.ShibaRuntime) window.ShibaRuntime.debugLog("prepress", err); }
    return uniToGid;
  }

  // Synthesize a valid OpenType Format-4 cmap (+ post/name if stripped) into a TrueType FontFile2 subset binary!
  function patchSfntWithSynthesizedCmap(origBytes, uniToGid) {
    if (!origBytes || origBytes.length < 28 || !uniToGid || uniToGid.size === 0) return null;
    const b0 = origBytes[0], b1 = origBytes[1], b2 = origBytes[2], b3 = origBytes[3];
    const isTtf = (b0 === 0x00 && b1 === 0x01 && b2 === 0x00 && b3 === 0x00) ||
      (b0 === 0x74 && b1 === 0x72 && b2 === 0x75 && b3 === 0x65);
    if (!isTtf) return null;

    const dv = new DataView(origBytes.buffer, origBytes.byteOffset, origBytes.byteLength);
    const numTables = dv.getUint16(4, false);
    if (numTables === 0 || numTables > 64 || origBytes.length < 12 + numTables * 16) return null;

    const tables = new Map();
    for (let i = 0; i < numTables; i++) {
      const off = 12 + i * 16;
      const tag = String.fromCharCode(origBytes[off], origBytes[off + 1], origBytes[off + 2], origBytes[off + 3]);
      const tOff = dv.getUint32(off + 8, false);
      const tLen = dv.getUint32(off + 12, false);
      if (tOff + tLen <= origBytes.length && tag !== "cmap") {
        tables.set(tag, origBytes.slice(tOff, tOff + tLen));
      }
    }
    if (!tables.has("head") || !tables.has("hhea") || !tables.has("maxp") || !tables.has("hmtx") || !tables.has("loca") || !tables.has("glyf")) {
      return null;
    }

    // Build Format 4 cmap subtable (Platform 3, Encoding 1)
    const sorted = Array.from(uniToGid.entries()).sort((a, b) => a[0] - b[0]);
    const segs = [];
    for (const [u, gid] of sorted) {
      const delta = (gid - u) & 0xffff;
      const prev = segs[segs.length - 1];
      if (prev && prev.end + 1 === u && prev.delta === delta) {
        prev.end = u;
      } else {
        segs.push({ start: u, end: u, delta });
      }
    }
    segs.push({ start: 0xffff, end: 0xffff, delta: 1 });
    const segCount = segs.length;
    const subLen = 16 + segCount * 8;
    if (subLen > 65520) return null;

    const cmapBuf = new Uint8Array(12 + subLen);
    const cdv = new DataView(cmapBuf.buffer);
    cdv.setUint16(0, 0, false); // version
    cdv.setUint16(2, 1, false); // numTables = 1
    cdv.setUint16(4, 3, false); // platformID = 3 (Windows)
    cdv.setUint16(6, 1, false); // encodingID = 1 (Unicode BMP)
    cdv.setUint32(8, 12, false); // offset = 12

    const subOff = 12;
    const pow2 = 1 << Math.floor(Math.log2(segCount));
    const searchRange = pow2 * 2;
    const entrySelector = Math.floor(Math.log2(segCount));
    const rangeShift = segCount * 2 - searchRange;

    cdv.setUint16(subOff + 0, 4, false);
    cdv.setUint16(subOff + 2, subLen, false);
    cdv.setUint16(subOff + 4, 0, false);
    cdv.setUint16(subOff + 6, segCount * 2, false);
    cdv.setUint16(subOff + 8, searchRange, false);
    cdv.setUint16(subOff + 10, entrySelector, false);
    cdv.setUint16(subOff + 12, rangeShift, false);

    let p = subOff + 14;
    for (let i = 0; i < segCount; i++) { cdv.setUint16(p, segs[i].end, false); p += 2; }
    cdv.setUint16(p, 0, false); p += 2; // reservedPad
    for (let i = 0; i < segCount; i++) { cdv.setUint16(p, segs[i].start, false); p += 2; }
    for (let i = 0; i < segCount; i++) { cdv.setUint16(p, segs[i].delta, false); p += 2; }
    for (let i = 0; i < segCount; i++) { cdv.setUint16(p, 0, false); p += 2; } // idRangeOffset = 0
    tables.set("cmap", cmapBuf);

    // Ensure minimal valid post v3.0 table (32 bytes) if stripped
    if (!tables.has("post")) {
      const postBuf = new Uint8Array(32);
      const pdv = new DataView(postBuf.buffer);
      pdv.setUint32(0, 0x00030000, false);
      pdv.setInt16(8, -100, false);
      pdv.setInt16(10, 50, false);
      tables.set("post", postBuf);
    }

    // Ensure minimal valid name table if stripped
    if (!tables.has("name")) {
      const strBytes = new Uint8Array([0, 83, 0, 104, 0, 105, 0, 98, 0, 97]); // UTF-16BE "Shiba"
      const recIds = [1, 2, 4, 6];
      const nameBuf = new Uint8Array(6 + recIds.length * 12 + strBytes.length);
      const ndv = new DataView(nameBuf.buffer);
      ndv.setUint16(0, 0, false);
      ndv.setUint16(2, recIds.length, false);
      ndv.setUint16(4, 6 + recIds.length * 12, false);
      recIds.forEach((nid, idx) => {
        const ro = 6 + idx * 12;
        ndv.setUint16(ro + 0, 3, false);
        ndv.setUint16(ro + 2, 1, false);
        ndv.setUint16(ro + 4, 0x0409, false);
        ndv.setUint16(ro + 6, nid, false);
        ndv.setUint16(ro + 8, strBytes.length, false);
        ndv.setUint16(ro + 10, 0, false);
      });
      nameBuf.set(strBytes, 6 + recIds.length * 12);
      tables.set("name", nameBuf);
    }

    // Zero checkSumAdjustment in head
    const headCopy = tables.get("head").slice();
    if (headCopy.length >= 12) {
      new DataView(headCopy.buffer).setUint32(8, 0, false);
      tables.set("head", headCopy);
    }

    const sortedTags = Array.from(tables.keys()).sort();
    const outNum = sortedTags.length;
    let totalSize = 12 + outNum * 16;
    sortedTags.forEach((tg) => {
      totalSize += (tables.get(tg).length + 3) & ~3;
    });

    const out = new Uint8Array(totalSize);
    const odv = new DataView(out.buffer);
    odv.setUint32(0, 0x00010000, false);
    odv.setUint16(4, outNum, false);
    const tPow2 = 1 << Math.floor(Math.log2(outNum));
    odv.setUint16(6, tPow2 * 16, false);
    odv.setUint16(8, Math.floor(Math.log2(outNum)), false);
    odv.setUint16(10, outNum * 16 - tPow2 * 16, false);

    let dataPos = 12 + outNum * 16;
    sortedTags.forEach((tg, idx) => {
      const buf = tables.get(tg);
      const padLen = (buf.length + 3) & ~3;
      out.set(buf, dataPos);

      let sum = 0;
      for (let k = 0; k < padLen; k += 4) {
        sum = (sum + odv.getUint32(dataPos + k, false)) >>> 0;
      }
      const rec = 12 + idx * 16;
      out[rec] = tg.charCodeAt(0);
      out[rec + 1] = tg.charCodeAt(1);
      out[rec + 2] = tg.charCodeAt(2);
      out[rec + 3] = tg.charCodeAt(3);
      odv.setUint32(rec + 4, sum, false);
      odv.setUint32(rec + 8, dataPos, false);
      odv.setUint32(rec + 12, buf.length, false);
      dataPos += padLen;
    });
    return out;
  }

  async function tryRegisterEmbeddedPdfFontFace(cleanName, fontStreamObj, fMeta, toUniStreamObj, cidToGidStreamObj) {
    if (!cleanName || registeredEmbeddedFaces.has(cleanName)) return;
    if (typeof FontFace === "undefined" || typeof document === "undefined" || !document.fonts) return;
    try {
      let decoded = PDFLib.decodePDFRawStream(fontStreamObj).decode();
      if (!hasValidUnicodeSfntCmap(decoded)) {
        const uniMap = parsePdfToUnicodeMap(toUniStreamObj, cidToGidStreamObj);
        const patched = patchSfntWithSynthesizedCmap(decoded, uniMap);
        if (!patched) return;
        decoded = patched;
      }
      const safeId = `ShibaPdfEmb_${registeredEmbeddedFaces.size}_${cleanName.replace(/[^A-Za-z0-9]/g, "")}`;
      const copyBuf = decoded.slice().buffer;
      const face = new FontFace(safeId, copyBuf, {
        weight: String(fMeta.fontWeight || (fMeta.bold ? 700 : 400)),
        style: fMeta.italic ? "italic" : "normal"
      });
      await face.load();
      document.fonts.add(face);
      registeredEmbeddedFaces.set(cleanName, safeId);
    } catch (err) { if (window.ShibaRuntime) window.ShibaRuntime.debugLog("prepress", err); }
  }

  function classifyPdfFontStyle(fontName, styleObj) {
    const raw = `${fontName || ""} ${(styleObj && styleObj.fontFamily) || ""}`;
    let fontWeight = 400;
    if (/ultralight|extralight|thin|hairline|-el\b|-ul\b|w[12]|25s|极细|纤黑|超细/i.test(raw)) {
      fontWeight = 200;
    } else if (/demilight|light|-light|-l\b|fzltxh|w3|35s|45l|细体|细黑|细宋/i.test(raw)) {
      fontWeight = 300;
    } else if (/\bnormal\b|-normal|40s/i.test(raw)) {
      fontWeight = 350;
    } else if (/extrabold|heavy|black|ultra|-eb\b|-h\b|w[89]|大黑|特黑|浓/i.test(raw)) {
      fontWeight = 700;
    } else if (/\bbold\b|-bold|-b\b|w7|粗体|粗宋|粗黑|粗楷/i.test(raw) && !/semibold|demibold/i.test(raw)) {
      fontWeight = 700;
    } else if (/semibold|demibold|demi|-db\b|-sb\b|w6|中黑|中粗|半粗/i.test(raw)) {
      fontWeight = 600;
    } else if (/\bmedium\b|-medium|-m\b|w5|55s|中等/i.test(raw)) {
      fontWeight = 500;
    }
    const bold = fontWeight >= 700;
    const italic = /italic|oblique|倾斜/i.test(raw);
    let fontKey = "sans";
    if (/mono|consolas|courier|menlo|fira\s*code|jetbrains|等宽/i.test(raw)) {
      fontKey = "mono";
    } else if (/fangsong|stfangsong|fzfs|仿宋/i.test(raw)) {
      fontKey = "fangsong";
    } else if (/kai|kaiti|stkaiti|fzkai|wenkai|楷/i.test(raw)) {
      fontKey = "kai";
    } else if (/yuan|youyuan|yuanti|fzy[1234]|圆/i.test(raw)) {
      fontKey = "round";
    } else if (/times|georgia|garamond|cambria|palatino|baskerville/i.test(raw)) {
      fontKey = "times";
    } else if (/song|simsun|stsong|nsimsun|fzss|fzxbs|sourcehanserif|notoserif|mincho|ming|宋|明体|serif/i.test(raw) && !/sans/i.test(raw)) {
      fontKey = "serif";
    } else if (/arial|helvetica|calibri|roboto|inter|segoe/i.test(raw)) {
      fontKey = "helvetica";
    }
    return { bold, fontWeight, italic, fontKey };
  }

  function expandPdfFontAliases(origName) {
    const aliases = [];
    const add = (nm) => {
      const clean = String(nm || "").replace(/["']/g, "").trim();
      if (clean && !aliases.includes(clean)) aliases.push(clean);
    };
    add(origName);

    // Strip common PostScript suffixes (-Bold, -Regular, MT, PSMT, --GBK1-0, etc.)
    const stem = origName
      .replace(/--GBK1-0|--GB1-0|-GBK|-GB2312|-UTF8/gi, "")
      .replace(/(?:PS)?-(?:BoldItalic|BoldOblique|Bold|Italic|Oblique|Regular|Medium|Light|Heavy|Black|SemiBold|DemiBold|ExtraBold|Thin|SC|CN|TC|HK)+$/gi, "")
      .replace(/(?:PSMT|MT)$/g, "")
      .trim();
    add(stem);

    // CamelCase split (e.g. SourceHanSansCN -> Source Han Sans CN, MicrosoftYaHei -> Microsoft YaHei)
    const spaced = stem.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
    add(spaced);

    const low = origName.toLowerCase();
    if (low.includes("sourcehansans") || low.includes("notosanscjk") || low.includes("思源黑")) {
      ["Source Han Sans SC", "Source Han Sans CN", "思源黑体 CN", "思源黑体", "Noto Sans CJK SC", "Noto Sans SC"].forEach(add);
    } else if (low.includes("sourcehanserif") || low.includes("notoserifcjk") || low.includes("思源宋")) {
      ["Source Han Serif SC", "Source Han Serif CN", "思源宋体 CN", "思源宋体", "Noto Serif CJK SC", "Noto Serif SC"].forEach(add);
    } else if (low.includes("dengxian") || low.includes("等线")) {
      ["DengXian", "等线"].forEach(add);
    } else if (low.includes("yahei") || low.includes("雅黑")) {
      ["Microsoft YaHei", "微软雅黑"].forEach(add);
    } else if (low.includes("simhei") || low === "heiti") {
      ["SimHei", "黑体"].forEach(add);
    } else if (low.includes("simsun") || low.includes("nsimsun")) {
      ["SimSun", "宋体", "NSimSun", "新宋体"].forEach(add);
    } else if (low.includes("stsong") || low.includes("华文宋")) {
      ["STSong", "华文宋体", "Songti SC"].forEach(add);
    } else if (low.includes("stkaiti") || low.includes("华文楷")) {
      ["STKaiti", "华文楷体", "Kaiti SC", "KaiTi", "楷体"].forEach(add);
    } else if (low.includes("kaiti") || low.includes("楷体")) {
      ["KaiTi", "楷体", "STKaiti", "Kaiti SC"].forEach(add);
    } else if (low.includes("fangsong") || low.includes("仿宋")) {
      ["FangSong", "仿宋", "STFangsong", "华文仿宋"].forEach(add);
    } else if (low.includes("alibaba") || low.includes("puhuiti") || low.includes("普惠")) {
      ["Alibaba PuHuiTi 2.0", "Alibaba PuHuiTi 3.0", "Alibaba PuHuiTi", "阿里巴巴普惠体 2.0", "阿里巴巴普惠体"].forEach(add);
    } else if (low.includes("harmonyos") || low.includes("鸿蒙")) {
      ["HarmonyOS Sans SC", "HarmonyOS Sans"].forEach(add);
    } else if (low.includes("fzlt") || low.includes("lanting") || low.includes("兰亭")) {
      ["FZLanTingHeiS-R-GB", "FZLanTingHeiS-DB-GB", "FZLanTingHeiS-B-GB", "方正兰亭黑简体", "方正兰亭黑_GBK", "方正兰亭中黑_GBK"].forEach(add);
    } else if (low.includes("times")) {
      ["Times New Roman", "Times"].forEach(add);
    } else if (low.includes("arial")) {
      ["Arial", "Helvetica Neue", "Helvetica"].forEach(add);
    }

    return aliases.map((a) => `"${a}"`);
  }

  function getBaseCategoryStack(catKey) {
    if (catKey === "serif") return '"Songti SC", "STSong", "Noto Serif CJK SC", "SimSun", Georgia, "Times New Roman", serif';
    if (catKey === "kai") return '"Kaiti SC", "STKaiti", "KaiTi", serif';
    if (catKey === "fangsong") return '"FangSong", "STFangsong", "FangSong_GB2312", "Songti SC", serif';
    if (catKey === "round") return '"YouYuan", "STYuanti-SC-Regular", "Microsoft YaHei UI", "PingFang SC", sans-serif';
    if (catKey === "helvetica") return 'Arial, "Helvetica Neue", Helvetica, "PingFang SC", "Microsoft YaHei", sans-serif';
    if (catKey === "times") return '"Times New Roman", Times, Georgia, "Songti SC", "SimSun", serif';
    if (catKey === "mono") return '"JetBrains Mono", Consolas, "SFMono-Regular", Menlo, "Courier New", monospace';
    return '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif';
  }

  function getCssFontStack(fontKey) {
    if (fontKey && fontKey.startsWith("orig:")) {
      const origName = fontKey.slice(5).trim();
      const parts = [];
      const locFace = registeredLocalFaces.get(origName);
      if (locFace) parts.push(`"${locFace}"`);
      const embFace = registeredEmbeddedFaces.get(origName);
      if (embFace) parts.push(`"${embFace}"`);
      parts.push(...expandPdfFontAliases(origName));
      const fStyle = classifyPdfFontStyle(origName, null);
      if (fStyle.fontKey === "sans" && fStyle.fontWeight <= 350) {
        parts.push('"PingFang SC"', '"Microsoft YaHei Light"', '"DengXian Light"', '"DengXian"');
      }
      parts.push(getBaseCategoryStack(fStyle.fontKey));
      return parts.join(", ");
    }
    if (fontKey && fontKey.startsWith("local:")) {
      const localFam = fontKey.slice(6).replace(/["']/g, "").trim();
      const cat = classifyPdfFontStyle(localFam, null).fontKey;
      return `"${localFam}", ${getBaseCategoryStack(cat)}`;
    }
    return getBaseCategoryStack(fontKey);
  }

  async function extractPageTextSpans(pdfJsDoc, pageOneBased) {
    const pg = await pdfJsDoc.getPage(pageOneBased);
    const vp = pg.getViewport({ scale: 1 });
    const tc = await pg.getTextContent();
    try {
      await pg.getOperatorList();
    } catch (err) { if (window.ShibaRuntime) window.ShibaRuntime.debugLog("prepress", err); }
    const styles = tc.styles || {};
    const spans = [];

    tc.items.forEach((item, idx) => {
      if (!item.str || !item.str.trim()) return;
      const st = styles[item.fontName] || {};
      let realPdfFontName = "";
      let fontObjBold = false;
      let fontObjItalic = false;
      try {
        const fObj =
          pg.commonObjs && pg.commonObjs.has(item.fontName)
            ? pg.commonObjs.get(item.fontName)
            : pg.objs && pg.objs.has(item.fontName)
              ? pg.objs.get(item.fontName)
              : null;
        if (fObj) {
          if (fObj.name) realPdfFontName = decodePdfFontBaseName(fObj.name).cleanName;
          // Note: pdf.js sets fObj.bold = true whenever FontDescriptor /StemV >= 70, which is true for ~90% of Regular CJK fonts!
          // Only trust explicit fObj.black or real font-name weight tokens in classifyPdfFontStyle.
          if (fObj.black) fontObjBold = true;
          if (fObj.italic) fontObjItalic = true;
        }
      } catch (err) { if (window.ShibaRuntime) window.ShibaRuntime.debugLog("prepress", err); }

      const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
      const det = Math.abs(tx[0] * tx[3] - tx[1] * tx[2]);
      const scaleX = Math.hypot(tx[0], tx[1]) || Math.hypot(tx[2], tx[3]) || 1;
      const fontH = Math.max(4, det > 0.01 ? det / scaleX : Math.hypot(tx[2], tx[3]));
      const ascent = (typeof st.ascent === "number" && st.ascent > 0.45 && st.ascent < 1.15) ? st.ascent : 0.86;
      const descent = (typeof st.descent === "number" && Math.abs(st.descent) < 0.5) ? Math.abs(st.descent) : Math.max(0.16, 1 - ascent);
      const left = tx[4];
      const baselineY = tx[5];
      const top = baselineY - fontH * ascent;
      const boxH = fontH * (ascent + descent);
      const maskAsc = Math.max(ascent, 0.90);
      const maskDesc = Math.max(descent, 0.24);
      const maskTop = Math.max(0, baselineY - fontH * maskAsc);
      const maskH = fontH * (maskAsc + maskDesc);
      const w = Math.max(fontH * 0.55, item.width || fontH * item.str.length * 0.58);

      const u = Math.min(0.985, Math.max(0, left / vp.width));
      const v = Math.min(0.985, Math.max(0, top / vp.height));
      const maskV = Math.min(0.985, Math.max(0, maskTop / vp.height));
      const uw = Math.min(1 - u, Math.max(0.01, w / vp.width));
      const fMeta = classifyPdfFontStyle(realPdfFontName || item.fontName, st);

      spans.push({
        id: `orig_${pageOneBased}_${idx}`,
        str: item.str,
        u,
        v,
        baselineV: baselineY / vp.height,
        uw,
        vh: Math.min(1 - v, Math.max(0.012, boxH / vp.height)),
        maskRect: {
          u,
          v: maskV,
          uw,
          vh: Math.min(1 - maskV, Math.max(0.012, maskH / vp.height))
        },
        fontPt: Math.round(fontH * 100) / 100,
        ascent: Math.round(ascent * 1000) / 1000,
        fontWeight: fontObjBold ? 700 : (fMeta.fontWeight || 400),
        bold: Boolean(fontObjBold || fMeta.bold),
        italic: Boolean(fontObjItalic || fMeta.italic),
        origFontName: realPdfFontName || "",
        fontKey: realPdfFontName ? `orig:${realPdfFontName}` : fMeta.fontKey
      });
    });
    return spans;
  }

  async function extractPdfMetadataSummary(rawBytes, doc, pdfJsDoc) {
    let pdfVersion = "1.4+";
    let isLinearized = false;
    try {
      const headLen = Math.min(rawBytes.length, 1024);
      let headStr = "";
      for (let i = 0; i < headLen; i++) headStr += String.fromCharCode(rawBytes[i]);
      const mVer = headStr.match(/%PDF-(\d+\.\d+)/);
      if (mVer) pdfVersion = mVer[1];
      if (/\/Linearized\b/.test(headStr)) isLinearized = true;
    } catch (err) { if (window.ShibaRuntime) window.ShibaRuntime.debugLog("prepress", err); }

    function formatPdfDate(val) {
      if (!val) return "";
      if (val instanceof Date && !isNaN(val.getTime())) {
        const pad = (n) => String(n).padStart(2, "0");
        return `${val.getFullYear()}-${pad(val.getMonth() + 1)}-${pad(val.getDate())} ${pad(val.getHours())}:${pad(val.getMinutes())}`;
      }
      const s = String(val).trim();
      const m = s.match(/^(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?/);
      if (m && m[1]) {
        const yr = m[1];
        const mo = m[2] || "01";
        const dy = m[3] || "01";
        const hr = m[4] || "00";
        const mn = m[5] || "00";
        return `${yr}-${mo}-${dy} ${hr}:${mn}`;
      }
      return s;
    }

    let info = {};
    try {
      if (pdfJsDoc && typeof pdfJsDoc.getMetadata === "function") {
        const md = await pdfJsDoc.getMetadata();
        if (md && md.info) info = md.info;
      }
    } catch (err) { if (window.ShibaRuntime) window.ShibaRuntime.debugLog("prepress", err); }

    const pickStr = (jsVal, libGetter) => {
      if (jsVal && String(jsVal).trim()) return String(jsVal).trim();
      try {
        const v = libGetter();
        if (v && String(v).trim()) return String(v).trim();
      } catch (err) { if (window.ShibaRuntime) window.ShibaRuntime.debugLog("prepress", err); }
      return "";
    };

    return {
      pdfVersion,
      isLinearized,
      title: pickStr(info.Title, () => doc.getTitle()),
      author: pickStr(info.Author, () => doc.getAuthor()),
      subject: pickStr(info.Subject, () => doc.getSubject()),
      keywords: pickStr(info.Keywords, () => doc.getKeywords()),
      creator: pickStr(info.Creator, () => doc.getCreator()),
      producer: pickStr(info.Producer, () => doc.getProducer()),
      creationDate: formatPdfDate(info.CreationDate || (() => { try { return doc.getCreationDate(); } catch (_) { return ""; } })()),
      modDate: formatPdfDate(info.ModDate || (() => { try { return doc.getModificationDate(); } catch (_) { return ""; } })())
    };
  }

  function decodePdfFontBaseName(rawStr) {
    let s = String(rawStr || "").replace(/^\//, "").trim();
    let isSubset = false;
    if (/^[A-Z]{6}\+/.test(s)) {
      isSubset = true;
      s = s.slice(7);
    }
    if (/#[0-9A-Fa-f]{2}/.test(s) && typeof TextDecoder !== "undefined") {
      try {
        const bytes = [];
        for (let i = 0; i < s.length; i++) {
          if (s[i] === "#" && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) {
            bytes.push(parseInt(s.slice(i + 1, i + 3), 16));
            i += 2;
          } else {
            bytes.push(s.charCodeAt(i) & 0xff);
          }
        }
        const u8 = new Uint8Array(bytes);
        try {
          s = new TextDecoder("utf-8", { fatal: true }).decode(u8);
        } catch (_) {
          s = new TextDecoder("gbk").decode(u8);
        }
      } catch (err) { if (window.ShibaRuntime) window.ShibaRuntime.debugLog("prepress", err); }
    }
    return { cleanName: s || "UnnamedFont", isSubset };
  }

  async function runPrepressPreflight(rawBytes, pdfJsDoc, origPages) {
    const doc = await PDFLib.PDFDocument.load(rawBytes, { ignoreEncryption: true });
    const pages = doc.getPages();
    const metaInfo = await extractPdfMetadataSummary(rawBytes, doc, pdfJsDoc);

    const nonK100PageIndices = new Set();
    const nonK100Locs = [];
    const lowDpiLocs = [];
    const rgbImgLocs = [];

    let rgbImageCount = 0;
    let rgbVectorPages = 0;
    let smaskCount = 0;
    let gradientCount = 0;
    let hasTrimBox = false;
    let hasBleedBox = false;
    const pageBoxes = [];

    function readBoxRect(page, boxName) {
      try {
        const raw = page.node.lookup(PDFLib.PDFName.of(boxName));
        if (!raw || !(raw instanceof PDFLib.PDFArray) || raw.size() < 4) return null;
        const nums = [];
        for (let i = 0; i < 4; i++) {
          const it = raw.lookup(i);
          const v = it && typeof it.asNumber === "function" ? it.asNumber() : (it && typeof it.numberValue === "function" ? it.numberValue() : NaN);
          if (!Number.isFinite(v)) return null;
          nums.push(v);
        }
        const x = Math.min(nums[0], nums[2]);
        const y = Math.min(nums[1], nums[3]);
        const width = Math.abs(nums[2] - nums[0]);
        const height = Math.abs(nums[3] - nums[1]);
        return width > 0 && height > 0 ? { x, y, width, height } : null;
      } catch (_) {
        return null;
      }
    }

    const allFonts = new Map();
    const fontDetailsMap = new Map();
    const detectedWeightsMap = new Map();
    const fontEmbedTasks = [];
    const queuedEmbedNames = new Set();
    const placedDpis = [];
    const seenImgRefs = new Set();

    function scanResFonts(resDict, pageNumOneBased, visitedFormRefs) {
      if (!resDict || !(resDict instanceof PDFLib.PDFDict)) return;
      const fontDict = resDict.lookup(PDFLib.PDFName.of("Font"));
      if (fontDict && fontDict instanceof PDFLib.PDFDict) {
        for (const [, fRef] of fontDict.entries()) {
          const fObj = doc.context.lookup(fRef);
          if (!fObj || !(fObj instanceof PDFLib.PDFDict)) continue;

          const rawBase = (fObj.get(PDFLib.PDFName.of("BaseFont")) || "").toString();
          const { cleanName, isSubset } = decodePdfFontBaseName(rawBase);
          const subTypeRaw = (fObj.get(PDFLib.PDFName.of("Subtype")) || "").toString().replace(/^\//, "") || "Font";
          let cidSubType = "";

          const encObj = fObj.get(PDFLib.PDFName.of("Encoding"));
          let encoding = "Built-in";
          if (encObj) {
            const es = encObj.toString();
            if (es.startsWith("/")) encoding = es.slice(1);
            else {
              const encDict = fObj.lookup(PDFLib.PDFName.of("Encoding"));
              if (encDict && encDict instanceof PDFLib.PDFDict) {
                const baseEnc = encDict.get(PDFLib.PDFName.of("BaseEncoding"));
                encoding = baseEnc ? baseEnc.toString().replace(/^\//, "") : "Custom";
              } else {
                encoding = "Custom";
              }
            }
          }

          let embedded = subTypeRaw === "Type3";
          let streamFormat = subTypeRaw === "Type3" ? "Type3" : "";
          let sfntStreamObj = null;
          const toUniObj = fObj.lookup(PDFLib.PDFName.of("ToUnicode"));
          let cidToGidObj = null;

          let desc = fObj.lookup(PDFLib.PDFName.of("FontDescriptor"));
          if (!desc) {
            const descArr = fObj.lookup(PDFLib.PDFName.of("DescendantFonts"));
            if (descArr && descArr instanceof PDFLib.PDFArray && descArr.size() > 0) {
              const cidFont = doc.context.lookup(descArr.get(0));
              if (cidFont && cidFont instanceof PDFLib.PDFDict) {
                cidSubType = (cidFont.get(PDFLib.PDFName.of("Subtype")) || "").toString().replace(/^\//, "");
                cidToGidObj = cidFont.lookup(PDFLib.PDFName.of("CIDToGIDMap"));
                desc = cidFont.lookup(PDFLib.PDFName.of("FontDescriptor"));
              }
            }
          }
          if (desc && desc instanceof PDFLib.PDFDict) {
            if (desc.get(PDFLib.PDFName.of("FontFile"))) {
              embedded = true;
              streamFormat = "Type1";
            } else if (desc.get(PDFLib.PDFName.of("FontFile2"))) {
              embedded = true;
              streamFormat = "TrueType";
              sfntStreamObj = desc.lookup(PDFLib.PDFName.of("FontFile2"));
            } else if (desc.get(PDFLib.PDFName.of("FontFile3"))) {
              embedded = true;
              streamFormat = "OpenType / CFF";
              sfntStreamObj = desc.lookup(PDFLib.PDFName.of("FontFile3"));
            }
          }

          let pdfDescWeight = 0;
          if (desc && desc instanceof PDFLib.PDFDict) {
            const fwObj = desc.get(PDFLib.PDFName.of("FontWeight"));
            if (fwObj && typeof fwObj.asNumber === "function") pdfDescWeight = fwObj.asNumber();
          }
          if (pdfDescWeight >= 100 && pdfDescWeight <= 900 && cleanName) {
            detectedWeightsMap.set(cleanName, pdfDescWeight);
          }

          if (cleanName && localFontIndex.size > 0 && !registeredLocalFaces.has(cleanName)) {
            fontEmbedTasks.push(ensureLocalFontForPdfName(cleanName));
          }

          if (
            sfntStreamObj &&
            sfntStreamObj instanceof PDFLib.PDFRawStream &&
            cleanName &&
            !registeredEmbeddedFaces.has(cleanName) &&
            !queuedEmbedNames.has(cleanName)
          ) {
            queuedEmbedNames.add(cleanName);
            const fMeta = classifyPdfFontStyle(cleanName, null);
            if (pdfDescWeight >= 100 && pdfDescWeight <= 900) {
              fMeta.fontWeight = pdfDescWeight;
              fMeta.bold = pdfDescWeight >= 700;
            }
            if (desc && desc instanceof PDFLib.PDFDict) {
              const flObj = desc.get(PDFLib.PDFName.of("Flags"));
              const descFlags = flObj && typeof flObj.asNumber === "function" ? flObj.asNumber() : 0;
              if (descFlags & 262144) { fMeta.bold = true; fMeta.fontWeight = 700; }
              if (descFlags & 64) fMeta.italic = true;
            }
            fontEmbedTasks.push(tryRegisterEmbeddedPdfFontFace(cleanName, sfntStreamObj, fMeta, toUniObj, cidToGidObj));
          }

          const dispType = cidSubType ? `${subTypeRaw} (${cidSubType})` : subTypeRaw;
          if (!allFonts.has(cleanName) || !embedded) allFonts.set(cleanName, embedded);

          const detailKey = `${cleanName}__${dispType}__${embedded ? "1" : "0"}`;
          if (!fontDetailsMap.has(detailKey)) {
            fontDetailsMap.set(detailKey, {
              name: cleanName,
              embedded,
              isSubset,
              fontType: dispType,
              encoding,
              streamFormat,
              pages: new Set([pageNumOneBased])
            });
          } else {
            const existing = fontDetailsMap.get(detailKey);
            if (isSubset) existing.isSubset = true;
            existing.pages.add(pageNumOneBased);
          }
        }
      }

      const xObjD = resDict.lookup(PDFLib.PDFName.of("XObject"));
      if (xObjD && xObjD instanceof PDFLib.PDFDict) {
        for (const [, xRef] of xObjD.entries()) {
          if (!(xRef instanceof PDFLib.PDFRef)) continue;
          const rk = xRef.toString();
          if (visitedFormRefs.has(rk)) continue;
          visitedFormRefs.add(rk);
          const xo = doc.context.lookup(xRef);
          if (xo && xo instanceof PDFLib.PDFRawStream) {
            const sub = (xo.dict.get(PDFLib.PDFName.of("Subtype")) || "").toString();
            if (sub === "/Form") {
              scanResFonts(xo.dict.lookup(PDFLib.PDFName.of("Resources")), pageNumOneBased, visitedFormRefs);
            }
          }
        }
      }
    }

    for (let pIdx = 0; pIdx < pages.length; pIdx++) {
      const page = pages[pIdx];
      const pageTrim = readBoxRect(page, "TrimBox");
      const pageBleed = readBoxRect(page, "BleedBox");
      const pageCrop = readBoxRect(page, "CropBox") || page.getCropBox();
      const pageMedia = readBoxRect(page, "MediaBox") || page.getMediaBox();
      if (pageTrim) hasTrimBox = true;
      if (pageBleed) hasBleedBox = true;
      const effTrim = pageTrim || pageCrop;
      const effBleed = pageBleed || pageCrop;
      const pRot = ((Math.round((page.getRotation && page.getRotation().angle) || 0) % 360) + 360) % 360;
      const physL = Math.max(0, effTrim.x - effBleed.x);
      const physB = Math.max(0, effTrim.y - effBleed.y);
      const physR = Math.max(0, effBleed.x + effBleed.width - (effTrim.x + effTrim.width));
      const physT = Math.max(0, effBleed.y + effBleed.height - (effTrim.y + effTrim.height));
      let visBleedPt = { left: physL, right: physR, top: physT, bottom: physB };
      if (pRot === 90) visBleedPt = { top: physL, bottom: physR, left: physB, right: physT };
      else if (pRot === 180) visBleedPt = { left: physR, right: physL, top: physB, bottom: physT };
      else if (pRot === 270) visBleedPt = { bottom: physL, top: physR, right: physB, left: physT };
      const ptToMm = 25.4 / 72.0;
      const bleedMm = {
        left: Number((visBleedPt.left * ptToMm).toFixed(2)),
        right: Number((visBleedPt.right * ptToMm).toFixed(2)),
        top: Number((visBleedPt.top * ptToMm).toFixed(2)),
        bottom: Number((visBleedPt.bottom * ptToMm).toFixed(2))
      };
      const isRot90 = pRot % 180 !== 0;
      pageBoxes.push({
        hasTrimBox: Boolean(pageTrim),
        hasBleedBox: Boolean(pageBleed),
        rot: pRot,
        trimBox: effTrim,
        bleedBox: effBleed,
        cropBox: pageCrop,
        mediaBox: pageMedia,
        bleedMm,
        minBleedMm: Math.min(bleedMm.left, bleedMm.right, bleedMm.top, bleedMm.bottom),
        trimWMm: Number(((isRot90 ? effTrim.height : effTrim.width) * ptToMm).toFixed(2)),
        trimHMm: Number(((isRot90 ? effTrim.width : effTrim.height) * ptToMm).toFixed(2))
      });
      const rawCrop = pageCrop;
      const res = page.node.lookup(PDFLib.PDFName.of("Resources"));
      let hasRgbGroup = false;
      const grp = page.node.lookup(PDFLib.PDFName.of("Group"));
      if (grp && grp instanceof PDFLib.PDFDict) {
        const cs = grp.get(PDFLib.PDFName.of("CS"));
        if (cs && cs.toString() === "/DeviceRGB") hasRgbGroup = true;
      }

      scanResFonts(res, pIdx + 1, new Set());

      const extDict = res && res instanceof PDFLib.PDFDict ? res.lookup(PDFLib.PDFName.of("ExtGState")) : null;
      if (extDict && extDict instanceof PDFLib.PDFDict) {
        for (const [, gsRef] of extDict.entries()) {
          const gs = doc.context.lookup(gsRef);
          if (gs && gs instanceof PDFLib.PDFDict && gs.get(PDFLib.PDFName.of("SMask"))) smaskCount++;
        }
      }
      const patDict = res && res instanceof PDFLib.PDFDict ? res.lookup(PDFLib.PDFName.of("Pattern")) : null;
      if (patDict && patDict instanceof PDFLib.PDFDict) {
        for (const [, pRef] of patDict.entries()) {
          const pat = doc.context.lookup(pRef);
          if (pat && pat instanceof PDFLib.PDFDict && pat.get(PDFLib.PDFName.of("Shading"))) gradientCount++;
        }
      }

      const pageImages = new Map();
      const pageForms = new Map();
      const xObjDict = res && res instanceof PDFLib.PDFDict ? res.lookup(PDFLib.PDFName.of("XObject")) : null;
      if (xObjDict && xObjDict instanceof PDFLib.PDFDict) {
        for (const [kName, xRef] of xObjDict.entries()) {
          const xObj = doc.context.lookup(xRef);
          if (!xObj || !(xObj instanceof PDFLib.PDFRawStream)) continue;
          const sub = (xObj.dict.get(PDFLib.PDFName.of("Subtype")) || "").toString();
          if (sub === "/Image") {
            // Skip helper soft-mask grayscale images unless drawn directly
            const wObj = xObj.dict.lookup(PDFLib.PDFName.of("Width"));
            const hObj = xObj.dict.lookup(PDFLib.PDFName.of("Height"));
            const pxW = wObj && typeof wObj.asNumber === "function" ? wObj.asNumber() : 0;
            const pxH = hObj && typeof hObj.asNumber === "function" ? hObj.asNumber() : 0;
            const csEntry = xObj.dict.lookup(PDFLib.PDFName.of("ColorSpace"));
            const csStr = csEntry ? csEntry.toString() : "";
            const isRgb = csStr.includes("DeviceRGB") || csStr.includes("/N 3");
            pageImages.set(kName.toString(), { pxW, pxH, isRgb });

            const refKey = xRef.toString();
            if (!seenImgRefs.has(refKey)) {
              seenImgRefs.add(refKey);
              if (isRgb) rgbImageCount++;
            }
          } else if (sub === "/Form") {
            pageForms.set(kName.toString(), xObj);
          }
        }
      }

      const pageImgSpans = [];
      const xObjUseCounts = new Map();

      let combinedStr = "";
      const cEntry = page.node.get(PDFLib.PDFName.of("Contents"));
      const refs = [];
      if (cEntry instanceof PDFLib.PDFRef) refs.push(cEntry);
      else {
        const arr = page.node.lookup(PDFLib.PDFName.of("Contents"));
        if (arr && arr instanceof PDFLib.PDFArray) {
          for (let i = 0; i < arr.size(); i++) refs.push(arr.get(i));
        }
      }
      refs.forEach((r) => {
        const st = doc.context.lookup(r);
        if (st && st instanceof PDFLib.PDFRawStream) {
          try { combinedStr += uint8ToLatin1(PDFLib.decodePDFRawStream(st).decode()) + "\n"; } catch (err) { if (window.ShibaRuntime) window.ShibaRuntime.debugLog("prepress", err); }
        }
      });

      function scanStreamForOps(streamLatin1, initCtm, localImagesMap, localFormsMap, insideForm, depth) {
        if (!streamLatin1 || depth > 4) return;
        const { tokens } = tokenizePdfContentStream(streamLatin1);
        let ctm = initCtm.slice();
        const ctmStack = [];
        let pageHasNonK100 = false;
        let pageHasRgbVec = false;

        for (let i = 0; i < tokens.length; i++) {
          const tok = tokens[i];
          if (tok.type !== "op") continue;
          const op = tok.raw;

          if (op === "q") ctmStack.push(ctm.slice());
          else if (op === "Q") { if (ctmStack.length) ctm = ctmStack.pop(); }
          else if (op === "cm" && i >= 6) {
            const nums = tokens.slice(i - 6, i);
            if (nums.every((x) => x.type === "num")) ctm = multiplyCtm(nums.map((x) => parseFloat(x.raw)), ctm);
          } else if (op === "Do" && i >= 1 && tokens[i - 1].type === "name") {
            const rawName = tokens[i - 1].raw;
            const imInfo = localImagesMap.get(rawName);
            if (imInfo && imInfo.pxW > 8 && imInfo.pxH > 8) {
              const box = pdfBoxToVisualNorm(rawCrop, ctm);
              const wIn = Math.hypot(ctm[0], ctm[1]) / 72.0;
              const hIn = Math.hypot(ctm[2], ctm[3]) / 72.0;
              if (wIn > 0.05 && hIn > 0.05) {
                const effDpi = Math.round(Math.min(imInfo.pxW / wIn, imInfo.pxH / hIn));
                if (effDpi > 10 && effDpi < 20000) {
                  placedDpis.push({ pageIdx: pIdx, dpi: effDpi });
                  if (effDpi < 250) lowDpiLocs.push({ pageIdx: pIdx, ...box, dpi: effDpi, kind: "lowDpi" });
                }
              }
              if (imInfo.isRgb) rgbImgLocs.push({ pageIdx: pIdx, ...box, kind: "rgbImg" });

              if (imInfo.pxW >= 16 && imInfo.pxH >= 16 && box.uw >= 0.02 && box.vh >= 0.02) {
                const cleanKey = rawName.replace(/^\//, "");
                if (!insideForm) xObjUseCounts.set(cleanKey, (xObjUseCounts.get(cleanKey) || 0) + 1);
                pageImgSpans.push({
                  id: `img_${pIdx + 1}_${pageImgSpans.length}`,
                  xObjKey: cleanKey,
                  inForm: insideForm,
                  flipX: ctm[0] < 0,
                  flipY: ctm[3] < 0,
                  u: box.u,
                  v: box.v,
                  uw: box.uw,
                  vh: box.vh,
                  pxW: imInfo.pxW,
                  pxH: imInfo.pxH
                });
              }
            } else if (localFormsMap && localFormsMap.has(rawName)) {
              const fmStream = localFormsMap.get(rawName);
              try {
                let fmCtm = ctm.slice();
                const matArr = fmStream.dict.lookup(PDFLib.PDFName.of("Matrix"));
                if (matArr && matArr instanceof PDFLib.PDFArray && matArr.size() === 6) {
                  const m6 = [];
                  for (let k = 0; k < 6; k++) m6.push(matArr.lookup(k).asNumber());
                  fmCtm = multiplyCtm(m6, fmCtm);
                }
                const fmRes = fmStream.dict.lookup(PDFLib.PDFName.of("Resources"));
                const fmImgs = new Map();
                const fmSubForms = new Map();
                const fmXObj = fmRes && fmRes instanceof PDFLib.PDFDict ? fmRes.lookup(PDFLib.PDFName.of("XObject")) : null;
                if (fmXObj && fmXObj instanceof PDFLib.PDFDict) {
                  for (const [fk, fRef] of fmXObj.entries()) {
                    const fo = doc.context.lookup(fRef);
                    if (!fo || !(fo instanceof PDFLib.PDFRawStream)) continue;
                    const fSub = (fo.dict.get(PDFLib.PDFName.of("Subtype")) || "").toString();
                    if (fSub === "/Image") {
                      const fw = fo.dict.lookup(PDFLib.PDFName.of("Width"));
                      const fh = fo.dict.lookup(PDFLib.PDFName.of("Height"));
                      const csE = fo.dict.lookup(PDFLib.PDFName.of("ColorSpace"));
                      const csS = csE ? csE.toString() : "";
                      fmImgs.set(fk.toString(), {
                        pxW: fw && typeof fw.asNumber === "function" ? fw.asNumber() : 0,
                        pxH: fh && typeof fh.asNumber === "function" ? fh.asNumber() : 0,
                        isRgb: csS.includes("DeviceRGB") || csS.includes("/N 3")
                      });
                    } else if (fSub === "/Form") {
                      fmSubForms.set(fk.toString(), fo);
                    }
                  }
                }
                const fmDecoded = uint8ToLatin1(PDFLib.decodePDFRawStream(fmStream).decode());
                scanStreamForOps(fmDecoded, fmCtm, fmImgs, fmSubForms, true, depth + 1);
              } catch (err) { if (window.ShibaRuntime) window.ShibaRuntime.debugLog("prepress", err); }
            }
          } else if ((op === "g" || op === "G") && i >= 1 && tokens[i - 1].type === "num") {
            if (hasRgbGroup && parseFloat(tokens[i - 1].raw) < 0.95) pageHasNonK100 = true;
          } else if ((op === "rg" || op === "RG") && i >= 3) {
            const n3 = tokens.slice(i - 3, i);
            if (n3.every((x) => x.type === "num")) {
              const [r, g, b] = n3.map((x) => parseFloat(x.raw));
              if (Math.max(r, g, b) - Math.min(r, g, b) <= 0.02 && r < 0.95) pageHasNonK100 = true;
              else pageHasRgbVec = true;
            }
          } else if ((op === "k" || op === "K") && i >= 4) {
            const n4 = tokens.slice(i - 4, i);
            if (n4.every((x) => x.type === "num")) {
              const [c, m, y, k] = n4.map((x) => parseFloat(x.raw));
              if (c >= 0.45 && m >= 0.40 && y >= 0.40 && k >= 0.80) pageHasNonK100 = true;
            }
          }
        }
        if (pageHasNonK100) nonK100PageIndices.add(pIdx);
        if (pageHasRgbVec) rgbVectorPages++;
      }

      scanStreamForOps(combinedStr, [1, 0, 0, 1, 0, 0], pageImages, pageForms, false, 0);
      pageImgSpans.forEach((sp) => {
        sp.sharedOnPage = (xObjUseCounts.get(sp.xObjKey) || 0) > 1;
      });
      if (origPages[pIdx]) {
        origPages[pIdx].imageSpans = pageImgSpans;
      }
    }

    if (fontEmbedTasks.length) {
      await Promise.all(fontEmbedTasks);
    }

    // Backfill exact PDF FontDescriptor /FontWeight onto extracted textSpans if detected
    if (detectedWeightsMap.size > 0) {
      origPages.forEach((op) => {
        (op.textSpans || []).forEach((sp) => {
          if (sp.origFontName && detectedWeightsMap.has(sp.origFontName)) {
            const dw = detectedWeightsMap.get(sp.origFontName);
            sp.fontWeight = dw;
            sp.bold = dw >= 700;
          }
        });
      });
    }

    for (const pIdx of nonK100PageIndices) {
      const spans = origPages[pIdx].textSpans || [];
      const pg = await pdfJsDoc.getPage(pIdx + 1);
      const vp = pg.getViewport({ scale: 0.42 });
      const off = document.createElement("canvas");
      off.width = Math.max(1, Math.round(vp.width));
      off.height = Math.max(1, Math.round(vp.height));
      const ctx = off.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, off.width, off.height);
      await pg.render({ canvasContext: ctx, viewport: vp }).promise;
      const imgData = ctx.getImageData(0, 0, off.width, off.height).data;

      let matchedOnPage = 0;
      for (const sp of spans) {
        const x0 = Math.max(0, Math.floor(sp.u * off.width));
        const y0 = Math.max(0, Math.floor(sp.v * off.height));
        const x1 = Math.min(off.width - 1, Math.ceil((sp.u + sp.uw) * off.width));
        const y1 = Math.min(off.height - 1, Math.ceil((sp.v + sp.vh) * off.height));
        let foundDarkNeutral = false;
        for (let py = y0; py <= y1 && !foundDarkNeutral; py += 2) {
          for (let px = x0; px <= x1; px += 2) {
            const k = (py * off.width + px) * 4;
            const r = imgData[k], g = imgData[k + 1], b = imgData[k + 2];
            if (r < 95 && g < 95 && b < 95 && (Math.max(r, g, b) - Math.min(r, g, b) < 28)) {
              foundDarkNeutral = true;
              break;
            }
          }
        }
        if (foundDarkNeutral) {
          nonK100Locs.push({ pageIdx: pIdx, u: sp.u, v: sp.v, uw: sp.uw, vh: sp.vh, kind: "nonK100" });
          matchedOnPage++;
          if (matchedOnPage >= 18) break;
        }
      }
      if (matchedOnPage === 0) {
        nonK100Locs.push({ pageIdx: pIdx, u: 0.04, v: 0.04, uw: 0.92, vh: 0.92, isPerimeter: true, kind: "nonK100" });
      }
    }

    const p0 = origPages[0];
    const uniformSize = origPages.every((p) => Math.abs(p.wMm - p0.wMm) <= 1.0 && Math.abs(p.hMm - p0.hMm) <= 1.0);
    let matchedBleed = null;
    if (uniformSize && p0) {
      for (const spec of KNOWN_NET_SIZES) {
        if (Math.abs(p0.wMm - spec.w) <= 0.9 && Math.abs(p0.hMm - spec.h) <= 0.9) { matchedBleed = 0; break; }
        for (const bCand of [3, 5]) {
          if (Math.abs(p0.wMm - (spec.w + 2 * bCand)) <= 0.9 && Math.abs(p0.hMm - (spec.h + 2 * bCand)) <= 0.9) {
            matchedBleed = bCand;
            break;
          }
        }
        if (matchedBleed !== null) break;
      }
    }

    let singleEquivPages = 0;
    origPages.forEach((p) => { singleEquivPages += p.wMm > p.hMm ? 2 : 1; });

    const fontDetails = Array.from(fontDetailsMap.values())
      .map((f) => ({
        name: f.name,
        embedded: f.embedded,
        isSubset: f.isSubset,
        fontType: f.fontType,
        encoding: f.encoding,
        streamFormat: f.streamFormat,
        pages: Array.from(f.pages).sort((a, b) => a - b)
      }))
      .sort((a, b) => {
        if (a.embedded !== b.embedded) return a.embedded ? 1 : -1;
        return a.name.localeCompare(b.name);
      });

    return {
      isEncrypted: doc.isEncrypted,
      metaInfo,
      fontDetails,
      totalImages: seenImgRefs.size,
      hasTrimBox,
      hasBleedBox,
      pageBoxes,
      nonK100Pages: nonK100PageIndices.size,
      nonK100Locs,
      lowDpiLocs,
      rgbImgLocs,
      uniformSize,
      firstWMm: p0 ? p0.wMm : 0,
      firstHMm: p0 ? p0.hMm : 0,
      matchedBleed,
      fonts: Array.from(allFonts.entries()),
      placedDpis,
      rgbImageCount,
      rgbVectorPages,
      smaskCount,
      gradientCount,
      singleEquivPages
    };
  }

  function fmtCmykVal(v) {
    return Number(Math.min(1, Math.max(0, v)).toFixed(4)).toString();
  }

  function rewritePdfContentStreamToK100(latin1, prependInitK100) {
    const { tokens, trailingWs } = tokenizePdfContentStream(latin1);
    const outStack = [];
    let bracketDepth = 0;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.type === "arrOpen" || tok.type === "dictOpen") bracketDepth++;
      else if (tok.type === "arrClose" || tok.type === "dictClose") bracketDepth = Math.max(0, bracketDepth - 1);

      if (bracketDepth === 0 && tok.type === "op") {
        if ((tok.raw === "g" || tok.raw === "G") && outStack.length >= 1 && outStack[outStack.length - 1].type === "num") {
          const t1 = outStack[outStack.length - 1];
          const v = parseFloat(t1.raw);
          if (v >= 0 && v <= 1) {
            outStack.pop();
            outStack.push({ type: "rewritten", wsBefore: t1.wsBefore, raw: `0 0 0 ${fmtCmykVal(1 - v)} ${tok.raw === "g" ? "k" : "K"}` });
            continue;
          }
        }
        if ((tok.raw === "rg" || tok.raw === "RG") && outStack.length >= 3 &&
            outStack[outStack.length - 1].type === "num" && outStack[outStack.length - 2].type === "num" && outStack[outStack.length - 3].type === "num") {
          const tR = outStack[outStack.length - 3], tG = outStack[outStack.length - 2], tB = outStack[outStack.length - 1];
          const r = parseFloat(tR.raw), g = parseFloat(tG.raw), b = parseFloat(tB.raw);
          if (r >= 0 && r <= 1 && g >= 0 && g <= 1 && b >= 0 && b <= 1 && (Math.max(r, g, b) - Math.min(r, g, b) <= 0.02)) {
            outStack.pop(); outStack.pop(); outStack.pop();
            outStack.push({ type: "rewritten", wsBefore: tR.wsBefore, raw: `0 0 0 ${fmtCmykVal(1 - (r + g + b) / 3)} ${tok.raw === "rg" ? "k" : "K"}` });
            continue;
          }
        }
        if ((tok.raw === "k" || tok.raw === "K") && outStack.length >= 4 &&
            outStack[outStack.length - 1].type === "num" && outStack[outStack.length - 2].type === "num" &&
            outStack[outStack.length - 3].type === "num" && outStack[outStack.length - 4].type === "num") {
          const tC = outStack[outStack.length - 4], tM = outStack[outStack.length - 3], tY = outStack[outStack.length - 2], tK = outStack[outStack.length - 1];
          const c = parseFloat(tC.raw), m = parseFloat(tM.raw), y = parseFloat(tY.raw), k = parseFloat(tK.raw);
          if (c >= 0.45 && m >= 0.40 && y >= 0.40 && k >= 0.80) {
            outStack.pop(); outStack.pop(); outStack.pop(); outStack.pop();
            outStack.push({ type: "rewritten", wsBefore: tC.wsBefore, raw: `0 0 0 1 ${tok.raw}` });
            continue;
          }
        }
      }
      outStack.push(tok);
    }

    const prefix = prependInitK100 ? "0 0 0 1 k 0 0 0 1 K\n" : "";
    let body = "";
    for (let i = 0; i < outStack.length; i++) body += outStack[i].wsBefore + outStack[i].raw;
    return prefix + body + trailingWs;
  }

  function convertStreamRefToK100(pdfDoc, streamRef, visitedRefs, prependInitK100) {
    if (!streamRef || !(streamRef instanceof PDFLib.PDFRef)) return;
    const key = streamRef.toString();
    if (visitedRefs.has(key)) return;
    visitedRefs.add(key);

    const rawStream = pdfDoc.context.lookup(streamRef);
    if (!rawStream || !(rawStream instanceof PDFLib.PDFRawStream)) return;
    try {
      const decodedBytes = PDFLib.decodePDFRawStream(rawStream).decode();
      const rewrittenStr = rewritePdfContentStreamToK100(uint8ToLatin1(decodedBytes), prependInitK100);
      const flated = pdfDoc.context.flateStream(latin1ToUint8(rewrittenStr));
      for (const [k, v] of rawStream.dict.entries()) {
        const ks = k.toString();
        if (ks !== "/Filter" && ks !== "/DecodeParms" && ks !== "/Length") flated.dict.set(k, v);
      }
      pdfDoc.context.assign(streamRef, flated);
    } catch (err) { if (window.ShibaRuntime) window.ShibaRuntime.debugLog("prepress", err); }
  }

  function fixTransparencyGroupToCmyk(dictObj) {
    if (!dictObj || typeof dictObj.lookup !== "function") return;
    const group = dictObj.lookup(PDFLib.PDFName.of("Group"));
    if (group && group instanceof PDFLib.PDFDict) {
      const sType = group.get(PDFLib.PDFName.of("S"));
      const csVal = group.get(PDFLib.PDFName.of("CS"));
      if (sType && sType.toString() === "/Transparency" && (!csVal || csVal.toString() === "/DeviceRGB")) {
        group.set(PDFLib.PDFName.of("CS"), PDFLib.PDFName.of("DeviceCMYK"));
      }
    }
  }

  function applyPureBlackK100ToDoc(pdfDoc) {
    const visitedStreams = new Set();
    const visitedRes = new Set();

    function processResources(resDict) {
      if (!resDict || !(resDict instanceof PDFLib.PDFDict)) return;
      const xObjDict = resDict.lookup(PDFLib.PDFName.of("XObject"));
      if (xObjDict && xObjDict instanceof PDFLib.PDFDict) {
        for (const [, valRef] of xObjDict.entries()) {
          if (!(valRef instanceof PDFLib.PDFRef)) continue;
          const rKey = valRef.toString();
          if (visitedRes.has(rKey)) continue;
          visitedRes.add(rKey);
          const xObj = pdfDoc.context.lookup(valRef);
          if (xObj && xObj instanceof PDFLib.PDFRawStream) {
            const sub = xObj.dict.get(PDFLib.PDFName.of("Subtype"));
            if (sub && sub.toString() === "/Form") {
              fixTransparencyGroupToCmyk(xObj.dict);
              convertStreamRefToK100(pdfDoc, valRef, visitedStreams, false);
              processResources(xObj.dict.lookup(PDFLib.PDFName.of("Resources")));
            }
          }
        }
      }
    }

    pdfDoc.getPages().forEach((page) => {
      fixTransparencyGroupToCmyk(page.node);
      const contentsEntry = page.node.get(PDFLib.PDFName.of("Contents"));
      if (contentsEntry instanceof PDFLib.PDFRef) convertStreamRefToK100(pdfDoc, contentsEntry, visitedStreams, true);
      else {
        const arr = page.node.lookup(PDFLib.PDFName.of("Contents"));
        if (arr && arr instanceof PDFLib.PDFArray) {
          for (let i = 0; i < arr.size(); i++) convertStreamRefToK100(pdfDoc, arr.get(i), visitedStreams, i === 0);
        }
      }
      processResources(page.node.lookup(PDFLib.PDFName.of("Resources")));
    });
  }

  return {
    KNOWN_NET_SIZES,
    getCssFontStack,
    hasEmbeddedFontFace: (name) => registeredEmbeddedFaces.has(name) || registeredLocalFaces.has(name),
    hasLocalFontMatch: (name) => registeredLocalFaces.has(name) || Boolean(findMatchingLocalFontData(name)),
    indexSystemFontData,
    ensureLocalFontForPdfName,
    hasValidUnicodeSfntCmap,
    extractPageTextSpans,
    runPrepressPreflight,
    applyPureBlackK100ToDoc
  };
})();
