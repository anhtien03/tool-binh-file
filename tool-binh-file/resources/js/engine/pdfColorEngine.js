/**
 * PrintKit — Client-Side PDF Vector Color Management & Hairline Preflight Engine (Additive)
 *
 * Strictly additive module (0 locked files touched):
 * - Extracts unique vector color swatches (RGB / CMYK / Gray) from PDF content streams
 * - Detects Rich Black (RGB near-black or 4-color CMYK black) & Hairline strokes (< 0.25 pt)
 * - 1-Click Rich Black -> pure K100 (`0 0 0 1 k` / `0 0 0 1 K`)
 * - Vector RGB -> DeviceCMYK / DeviceGray conversion
 * - Direct Swatch Color Remapping (`#oldHex` -> `#newHex`)
 * - Hairline Auto-Fix (`< 0.25 pt` -> `0.25 pt`)
 * - Preserves `/Separation /CutContour` spot color operators (`scn` / `SCN`) untouched.
 */

import {
  PDFDocument,
  PDFName,
  PDFArray,
  PDFRawStream,
  decodePDFRawStream,
} from 'pdf-lib';

export const COLOR_TARGET_MODES = Object.freeze({
  KEEP: 'keep',
  CMYK: 'cmyk',
  GRAYSCALE: 'grayscale',
});

export const DEFAULT_HAIRLINE_MIN_PT = 0.25;

function clamp01(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function fmt4(n) {
  const r = Math.round(Number(n) * 10000) / 10000;
  return Number.isFinite(r) ? String(r) : '0';
}

export function rgbToHex(r, g, b) {
  const toByte = (v) => Math.round(clamp01(v) * 255).toString(16).padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`.toLowerCase();
}

export function cmykToHex(c, m, y, k) {
  const r = (1 - clamp01(c)) * (1 - clamp01(k));
  const g = (1 - clamp01(m)) * (1 - clamp01(k));
  const b = (1 - clamp01(y)) * (1 - clamp01(k));
  return rgbToHex(r, g, b);
}

export function hexToRgb01(hex) {
  const clean = String(hex || '#000000').replace('#', '').trim();
  const full = clean.length === 3
    ? clean.split('').map((ch) => ch + ch).join('')
    : clean.padEnd(6, '0').slice(0, 6);
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  return [clamp01(r), clamp01(g), clamp01(b)];
}

export function rgb01ToCmyk01(r, g, b) {
  const cr = clamp01(r);
  const cg = clamp01(g);
  const cb = clamp01(b);
  const k = 1 - Math.max(cr, cg, cb);
  if (k >= 0.999) return [0, 0, 0, 1];
  const denom = 1 - k;
  return [
    clamp01((1 - cr - k) / denom),
    clamp01((1 - cg - k) / denom),
    clamp01((1 - cb - k) / denom),
    clamp01(k),
  ];
}

export function rgb01ToGray01(r, g, b) {
  return clamp01(0.299 * clamp01(r) + 0.587 * clamp01(g) + 0.114 * clamp01(b));
}

export function cmyk01ToGray01(c, m, y, k) {
  const r = (1 - clamp01(c)) * (1 - clamp01(k));
  const g = (1 - clamp01(m)) * (1 - clamp01(k));
  const b = (1 - clamp01(y)) * (1 - clamp01(k));
  return rgb01ToGray01(r, g, b);
}

export function isRichBlackRgb(r, g, b) {
  return clamp01(r) <= 0.12 && clamp01(g) <= 0.12 && clamp01(b) <= 0.12;
}

export function isRichBlackCmyk(c, m, y, k) {
  const cc = clamp01(c);
  const cm = clamp01(m);
  const cy = clamp01(y);
  const ck = clamp01(k);
  const cmySum = cc + cm + cy;
  if (cmySum <= 0.02) return false; // Already pure K or white
  // 4-color black (K >= 0.5 with CMY mix) or heavy 3-color composite black
  return (ck >= 0.5 && cmySum >= 0.15) || (cc >= 0.45 && cm >= 0.45 && cy >= 0.45);
}

function decodeContentStreamToString(rawStream) {
  try {
    const decoded = decodePDFRawStream(rawStream).decode();
    return new TextDecoder('latin1').decode(decoded);
  } catch {
    const bytes = rawStream.getContents();
    return new TextDecoder('latin1').decode(bytes);
  }
}

function getPageStreamRefs(pdfDoc, page) {
  const contents = page.node.get(PDFName.of('Contents'));
  if (!contents) return [];
  const resolved = pdfDoc.context.lookup(contents);
  if (resolved instanceof PDFRawStream) {
    return [{ ref: contents, stream: resolved }];
  }
  if (resolved instanceof PDFArray) {
    const out = [];
    for (let i = 0; i < resolved.size(); i++) {
      const itemRef = resolved.get(i);
      const item = pdfDoc.context.lookup(itemRef);
      if (item instanceof PDFRawStream) {
        out.push({ ref: itemRef, stream: item });
      }
    }
    return out;
  }
  return [];
}

const RGB_OP_RE = /(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(rg|RG)\b/g;
const CMYK_OP_RE = /(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(k|K)\b/g;
const GRAY_OP_RE = /(-?\d*\.?\d+)\s+(g|G)\b/g;
const WIDTH_OP_RE = /(-?\d*\.?\d+)\s+(w)\b/g;

/**
 * Analyze vector colors, Rich Black occurrences, unique swatches, and hairline strokes (< minPt).
 */
export async function analyzePdfColorsAndStrokes(
  pdfBytes,
  { hairlineMinPt = DEFAULT_HAIRLINE_MIN_PT } = {}
) {
  const bytes = pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes);
  const pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pageCount = pdfDoc.getPageCount();

  const swatchMap = new Map();
  const hairlines = [];
  let rgbOpCount = 0;
  let cmykOpCount = 0;
  let grayOpCount = 0;
  let richBlackCount = 0;
  let hairlineCount = 0;

  const recordSwatch = ({ space, hex, values, isRichBlack }) => {
    const key = `${space}:${hex}`;
    const prev = swatchMap.get(key);
    if (prev) {
      prev.count += 1;
      if (isRichBlack) prev.isRichBlack = true;
    } else {
      swatchMap.set(key, {
        key,
        space,
        hex,
        values,
        count: 1,
        isRichBlack: Boolean(isRichBlack),
      });
    }
  };

  for (let pIdx = 0; pIdx < pageCount; pIdx++) {
    const page = pdfDoc.getPage(pIdx);
    const streams = getPageStreamRefs(pdfDoc, page);
    let pageHairlines = 0;
    let minWidthOnPage = Infinity;

    for (const { stream } of streams) {
      const text = decodeContentStreamToString(stream);

      RGB_OP_RE.lastIndex = 0;
      let m;
      while ((m = RGB_OP_RE.exec(text)) !== null) {
        const r = clamp01(parseFloat(m[1]));
        const g = clamp01(parseFloat(m[2]));
        const b = clamp01(parseFloat(m[3]));
        rgbOpCount++;
        const rb = isRichBlackRgb(r, g, b);
        if (rb) richBlackCount++;
        recordSwatch({ space: 'RGB', hex: rgbToHex(r, g, b), values: [r, g, b], isRichBlack: rb });
      }

      CMYK_OP_RE.lastIndex = 0;
      while ((m = CMYK_OP_RE.exec(text)) !== null) {
        const c = clamp01(parseFloat(m[1]));
        const mm = clamp01(parseFloat(m[2]));
        const y = clamp01(parseFloat(m[3]));
        const k = clamp01(parseFloat(m[4]));
        cmykOpCount++;
        const rb = isRichBlackCmyk(c, mm, y, k);
        if (rb) richBlackCount++;
        recordSwatch({ space: 'CMYK', hex: cmykToHex(c, mm, y, k), values: [c, mm, y, k], isRichBlack: rb });
      }

      GRAY_OP_RE.lastIndex = 0;
      while ((m = GRAY_OP_RE.exec(text)) !== null) {
        const gv = clamp01(parseFloat(m[1]));
        grayOpCount++;
        recordSwatch({ space: 'Gray', hex: rgbToHex(gv, gv, gv), values: [gv], isRichBlack: false });
      }

      WIDTH_OP_RE.lastIndex = 0;
      while ((m = WIDTH_OP_RE.exec(text)) !== null) {
        const w = parseFloat(m[1]);
        if (Number.isFinite(w) && w > 0 && w < hairlineMinPt) {
          pageHairlines++;
          hairlineCount++;
          if (w < minWidthOnPage) minWidthOnPage = w;
        }
      }
    }

    if (pageHairlines > 0) {
      hairlines.push({
        pageNum: pIdx + 1,
        count: pageHairlines,
        minWidthPt: Math.round(minWidthOnPage * 1000) / 1000,
      });
    }
  }

  const swatches = Array.from(swatchMap.values()).sort((a, b) => b.count - a.count);

  return {
    pageCount,
    rgbOpCount,
    cmykOpCount,
    grayOpCount,
    richBlackCount,
    hairlineCount,
    hairlineMinPt,
    hairlines,
    swatches,
  };
}

/**
 * Transform PDF vector colors & hairline strokes client-side while preserving
 * `/Separation /CutContour` spot color operators untouched.
 */
export async function transformPdfColorsAndStrokes(
  pdfBytes,
  {
    richBlackToK100 = false,
    colorMode = COLOR_TARGET_MODES.KEEP,
    swatchMap = {}, // { '#rrggbb': '#newrrggbb' }
    fixHairlines = false,
    hairlineMinPt = DEFAULT_HAIRLINE_MIN_PT,
  } = {}
) {
  const bytes = pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes);
  const pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pageCount = pdfDoc.getPageCount();

  // Normalize swatchMap keys to lowercase #rrggbb
  const normalizedRemap = {};
  for (const [k, v] of Object.entries(swatchMap || {})) {
    if (!k || !v) continue;
    const lk = String(k).trim().toLowerCase();
    const lv = String(v).trim().toLowerCase();
    if (lk !== lv) normalizedRemap[lk] = lv;
  }

  const stats = {
    pagesProcessed: pageCount,
    richBlackConverted: 0,
    rgbConverted: 0,
    swatchesRemapped: 0,
    hairlinesFixed: 0,
  };

  for (let pIdx = 0; pIdx < pageCount; pIdx++) {
    const page = pdfDoc.getPage(pIdx);
    const streams = getPageStreamRefs(pdfDoc, page);

    for (const { ref, stream } of streams) {
      const originalText = decodeContentStreamToString(stream);
      let modified = originalText;

      // 1. Rewrite RGB operators (`rg` / `RG`)
      modified = modified.replace(RGB_OP_RE, (full, rStr, gStr, bStr, op) => {
        const isStroke = op === 'RG';
        const r = clamp01(parseFloat(rStr));
        const g = clamp01(parseFloat(gStr));
        const b = clamp01(parseFloat(bStr));
        const hex = rgbToHex(r, g, b);

        // Priority A: Explicit Swatch Remap
        if (normalizedRemap[hex]) {
          const [nr, ng, nb] = hexToRgb01(normalizedRemap[hex]);
          stats.swatchesRemapped++;
          if (colorMode === COLOR_TARGET_MODES.CMYK) {
            const [c, m, y, k] = rgb01ToCmyk01(nr, ng, nb);
            return `${fmt4(c)} ${fmt4(m)} ${fmt4(y)} ${fmt4(k)} ${isStroke ? 'K' : 'k'}`;
          }
          if (colorMode === COLOR_TARGET_MODES.GRAYSCALE) {
            const gv = rgb01ToGray01(nr, ng, nb);
            return `${fmt4(gv)} ${isStroke ? 'G' : 'g'}`;
          }
          return `${fmt4(nr)} ${fmt4(ng)} ${fmt4(nb)} ${op}`;
        }

        // Priority B: Rich Black -> K100
        if (richBlackToK100 && isRichBlackRgb(r, g, b)) {
          stats.richBlackConverted++;
          return `0 0 0 1 ${isStroke ? 'K' : 'k'}`;
        }

        // Priority C: Target Color Mode
        if (colorMode === COLOR_TARGET_MODES.CMYK) {
          const [c, m, y, k] = rgb01ToCmyk01(r, g, b);
          stats.rgbConverted++;
          return `${fmt4(c)} ${fmt4(m)} ${fmt4(y)} ${fmt4(k)} ${isStroke ? 'K' : 'k'}`;
        }
        if (colorMode === COLOR_TARGET_MODES.GRAYSCALE) {
          const gv = rgb01ToGray01(r, g, b);
          stats.rgbConverted++;
          return `${fmt4(gv)} ${isStroke ? 'G' : 'g'}`;
        }
        return full;
      });

      // 2. Rewrite CMYK operators (`k` / `K`)
      modified = modified.replace(CMYK_OP_RE, (full, cStr, mStr, yStr, kStr, op) => {
        const isStroke = op === 'K';
        const c = clamp01(parseFloat(cStr));
        const m = clamp01(parseFloat(mStr));
        const y = clamp01(parseFloat(yStr));
        const k = clamp01(parseFloat(kStr));
        const hex = cmykToHex(c, m, y, k);

        if (normalizedRemap[hex]) {
          const [nr, ng, nb] = hexToRgb01(normalizedRemap[hex]);
          stats.swatchesRemapped++;
          if (colorMode === COLOR_TARGET_MODES.GRAYSCALE) {
            return `${fmt4(rgb01ToGray01(nr, ng, nb))} ${isStroke ? 'G' : 'g'}`;
          }
          const [nc, nm, ny, nk] = rgb01ToCmyk01(nr, ng, nb);
          return `${fmt4(nc)} ${fmt4(nm)} ${fmt4(ny)} ${fmt4(nk)} ${op}`;
        }

        if (richBlackToK100 && isRichBlackCmyk(c, m, y, k)) {
          stats.richBlackConverted++;
          return `0 0 0 1 ${op}`;
        }

        if (colorMode === COLOR_TARGET_MODES.GRAYSCALE) {
          const gv = cmyk01ToGray01(c, m, y, k);
          return `${fmt4(gv)} ${isStroke ? 'G' : 'g'}`;
        }

        return full;
      });

      // 3. Rewrite Hairline strokes (`w`)
      if (fixHairlines) {
        const minPt = Math.max(0.1, Number(hairlineMinPt) || DEFAULT_HAIRLINE_MIN_PT);
        modified = modified.replace(WIDTH_OP_RE, (full, wStr, op) => {
          const w = parseFloat(wStr);
          if (Number.isFinite(w) && w > 0 && w < minPt) {
            stats.hairlinesFixed++;
            return `${fmt4(minPt)} ${op}`;
          }
          return full;
        });
      }

      if (modified !== originalText) {
        const newBytes = new TextEncoder().encode(modified);
        const newStream = pdfDoc.context.flateStream(newBytes);
        pdfDoc.context.assign(ref, newStream);
      }
    }
  }

  const outBytes = await pdfDoc.save();
  return { pdfBytes: outBytes, stats };
}
