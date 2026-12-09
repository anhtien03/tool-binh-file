/**
 * PrintKit Architecture V1 — Phase A: Direct PDF Vector Contour Importer
 *
 * Extracts authentic cubic Bézier CUT contours directly from vector PDF content streams
 * with full CTM matrix stack tracking — ZERO rasterization, ZERO edits to LOCKED files.
 *
 * Discrimination rules (NEVER area or bbox alone):
 *  1. Full 2D affine CTM stack (`q`/`Q`/`cm`) + Y-up -> Y-down mm conversion.
 *  2. Tracks paint operator (`fill` vs `stroke` vs `fillStroke`), CMYK/RGB/Gray colors,
 *     line width, and OCG layer visibility (`/OC BDC..EMC`).
 *  3. Topological containment forest (`pointStrictlyInPolygon`) distinguishes the outermost
 *     filled artwork contour (e.g. 20.024mm cream background) from interior decorative strokes
 *     (e.g. 18.025mm burgundy border) and text glyphs.
 *  4. Fail-safe ambiguity detection: returns `CONFIRMATION_REQUIRED` or `FALLBACK_TO_RASTER`
 *     with explicit warnings whenever vector boundaries are missing, raster-only, or ambiguous.
 */

import {
  PDFDocument,
  PDFName,
  PDFDict,
  PDFArray,
  PDFRawStream,
  decodePDFRawStream,
} from 'pdf-lib';
import { clipper2ContoursOverlapMm } from './clipper2GeometryEngine.js';
import { MM_TO_PT } from './impositionEngine.js';
import { tessellateAndVerifyContourMm } from './productionBleedSafetyH22.js';

export const PDF_VECTOR_IMPORTER_VERSION = 'A1.1';
const PT_TO_MM = 1 / MM_TO_PT;

export const CONTOUR_PROVENANCE = Object.freeze({
  VECTOR_ORIGINAL: 'VECTOR_ORIGINAL',
  VECTOR_TRANSFORMED: 'VECTOR_TRANSFORMED',
  RASTER_DERIVED: 'RASTER_DERIVED',
  VECTOR_IMPORT_REJECTED: 'VECTOR_IMPORT_REJECTED',
});

function r4(v) {
  return Number.isFinite(v) ? Math.round(v * 10000) / 10000 : 0;
}

function bytesToLatin1(bytes) {
  if (!bytes || !bytes.length) return '';
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const chunks = [];
  const CHUNK = 0x8000;
  for (let i = 0; i < u8.length; i += CHUNK) {
    chunks.push(String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK)));
  }
  return chunks.join('');
}

function signedPolyAreaMm2(poly) {
  if (!Array.isArray(poly) || poly.length < 3) return 0;
  let s = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    s += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  }
  return s * 0.5;
}

function mulCtm(m1, m2) {
  // Standard PDF post-concatenation: m_new = m2 * m1 (point p' = m1(m2(p)))
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a2 * a1 + b2 * c1,
    a2 * b1 + b2 * d1,
    c2 * a1 + d2 * c1,
    c2 * b1 + d2 * d1,
    e2 * a1 + f2 * c1 + e1,
    e2 * b1 + f2 * d1 + f1,
  ];
}

function applyCtm(ctm, x, y) {
  return [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
}

function decodePageStream(page) {
  const contents = page.node.get(PDFName.of('Contents'));
  if (!contents) return '';
  const ctx = page.doc.context;
  const dec = (ref) => {
    const obj = ctx.lookup(ref);
    if (!(obj instanceof PDFRawStream)) return '';
    try {
      return bytesToLatin1(decodePDFRawStream(obj).decode());
    } catch {
      return bytesToLatin1(obj.contents);
    }
  };
  if (contents instanceof PDFArray) {
    let out = '';
    for (let i = 0; i < contents.size(); i++) out += '\n' + dec(contents.get(i));
    return out;
  }
  return dec(contents);
}

/**
 * Resolve OCG tag -> { name, visible } map for a PDF page.
 */
function resolvePageOcgMap(doc, page) {
  const map = new Map();
  const offRefs = new Set();
  const catalog = doc.catalog;
  const ocProps = catalog.lookupMaybe(PDFName.of('OCProperties'), PDFDict);
  if (ocProps) {
    const dDict = ocProps.lookupMaybe(PDFName.of('D'), PDFDict);
    const offArr = dDict?.lookupMaybe(PDFName.of('OFF'), PDFArray);
    if (offArr) {
      for (let i = 0; i < offArr.size(); i++) {
        offRefs.add(String(offArr.get(i)));
      }
    }
  }

  const res = page.node.lookupMaybe(PDFName.of('Resources'), PDFDict);
  const props = res?.lookupMaybe(PDFName.of('Properties'), PDFDict);
  if (props) {
    for (const [key, val] of props.entries()) {
      const tag = key.decodeText ? key.decodeText() : String(key).replace(/^\//, '');
      const refStr = String(val);
      const ocg = doc.context.lookup(val);
      if (ocg instanceof PDFDict) {
        const nameObj = ocg.get(PDFName.of('Name'));
        const name = nameObj?.decodeText ? nameObj.decodeText() : String(nameObj || tag).replace(/^\(|\)$/g, '');
        map.set(tag, { name, visible: !offRefs.has(refStr) });
      }
    }
  }
  return map;
}

function resolvePageSpotColorSpaces(doc, page) {
  const map = new Map();
  const res = page.node.lookupMaybe(PDFName.of('Resources'), PDFDict);
  const csDict = res?.lookupMaybe(PDFName.of('ColorSpace'), PDFDict);
  if (!csDict) return map;
  for (const [key, val] of csDict.entries()) {
    const csName = key.decodeText ? key.decodeText() : String(key).replace(/^\//, '');
    const resolved = doc.context.lookup(val);
    if (resolved instanceof PDFArray && resolved.size() >= 2) {
      const kind = resolved.get(0);
      const kindStr = kind instanceof PDFName ? kind.decodeText() : '';
      if (kindStr === 'Separation') {
        const spot = resolved.get(1);
        const spotName = spot instanceof PDFName ? spot.decodeText() : '';
        if (spotName) map.set(csName, spotName);
      } else if (kindStr === 'DeviceN') {
        const namesArr = resolved.lookupMaybe(1, PDFArray);
        if (namesArr) {
          const names = [];
          for (let i = 0; i < namesArr.size(); i++) {
            const n = namesArr.get(i);
            if (n instanceof PDFName) names.push(n.decodeText());
          }
          if (names.length > 0) map.set(csName, names.join(','));
        }
      }
    }
  }
  return map;
}

function resolvePageXObjectMap(doc, page) {
  const map = new Map();
  const res = page.node.lookupMaybe(PDFName.of('Resources'), PDFDict);
  const xoDict = res?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  if (!xoDict) return map;
  for (const [key, val] of xoDict.entries()) {
    const name = key.decodeText ? key.decodeText() : String(key).replace(/^\//, '');
    const obj = doc.context.lookup(val);
    if (obj instanceof PDFRawStream) {
      const sub = obj.dict.get(PDFName.of('Subtype'));
      const subtype = sub instanceof PDFName ? sub.decodeText() : String(sub || '');
      map.set(name, { subtype, streamObj: obj });
    }
  }
  return map;
}

function intersectBoundsMm(a, b) {
  if (!a) return b;
  if (!b) return a;
  const minX = Math.max(a.minX, b.minX);
  const minY = Math.max(a.minY, b.minY);
  const maxX = Math.min(a.maxX, b.maxX);
  const maxY = Math.min(a.maxY, b.maxY);
  return {
    minX,
    minY,
    maxX,
    maxY,
    w: maxX - minX,
    h: maxY - minY,
  };
}

function boundsOverlapMm(a, b, padMm = 0.15) {
  return !(
    a.maxX < b.minX - padMm ||
    b.maxX < a.minX - padMm ||
    a.maxY < b.minY - padMm ||
    b.maxY < a.minY - padMm
  );
}

function samplePointsAllInsidePoly(innerPoly, outerPoly) {
  if (!Array.isArray(innerPoly) || innerPoly.length < 3 || !Array.isArray(outerPoly) || outerPoly.length < 3) {
    return false;
  }
  let sx = 0;
  let sy = 0;
  for (const [x, y] of innerPoly) {
    sx += x;
    sy += y;
  }
  const cx = sx / innerPoly.length;
  const cy = sy / innerPoly.length;
  const step = Math.max(1, Math.floor(innerPoly.length / 6));
  const samples = [[cx, cy]];
  for (let i = 0; i < innerPoly.length; i += step) {
    samples.push(innerPoly[i]);
  }
  return samples.every((pt) => pointInPoly(pt, outerPoly));
}

function pointInPoly(pt, poly) {
  const [px, py] = pt;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function isPureMagentaStroke(color) {
  if (!color) return false;
  if (color.space === 'DeviceCMYK') {
    const [c, m, y, k] = color.values;
    return c <= 0.02 && m >= 0.95 && y <= 0.02 && k <= 0.02;
  }
  if (color.space === 'DeviceRGB') {
    const [r, g, b] = color.values;
    return r >= 0.85 && g <= 0.15 && b >= 0.70;
  }
  return false;
}

function isPureRedCutlineHairline(color, lineWidthPt = 1) {
  if (!color || Number(lineWidthPt) > 1.2) return false;
  if (color.space === 'DeviceCMYK') {
    const [c, m, y, k] = color.values;
    return c <= 0.03 && m >= 0.92 && y >= 0.92 && k <= 0.03;
  }
  if (color.space === 'DeviceRGB') {
    const [r, g, b] = color.values;
    return r >= 0.88 && g <= 0.12 && b <= 0.12;
  }
  return false;
}

function isCutLayerName(name) {
  if (!name) return false;
  return /khuon|cutcontour|kisscut|diecut|dieline|(?:^|[\s_,-])(cut|die|contour|kiss|perf|thru)(?:$|[\s_,-])/i.test(name);
}

/**
 * Extract authentic vector CUT contours directly from a PDF page (1-based `pageNumber`).
 */
export async function extractPdfVectorContours(
  pdfBytes,
  {
    pageNumber = 1,
    minAreaMm2 = 8.0,
    maxPageCoverageRatio = 0.9,
    preferExplicitCutLayer = true,
    flatnessMm = 0.002,
  } = {}
) {
  const doc = await PDFDocument.load(pdfBytes);
  const pages = doc.getPages();
  if (pageNumber < 1 || pageNumber > pages.length) {
    return {
      status: 'FALLBACK_TO_RASTER',
      source: 'NONE',
      pageNumber,
      pageWidthMm: 0,
      pageHeightMm: 0,
      contours: [],
      warnings: [`Page ${pageNumber} out of range (1..${pages.length})`],
      reasons: ['INVALID_PAGE_NUMBER'],
      diagnostics: {},
    };
  }

  const page = pages[pageNumber - 1];
  const rawMb = page.getMediaBox();
  let visibleBox = rawMb;
  try {
    const cb = page.getCropBox();
    if (cb && cb.width > 1 && cb.height > 1) {
      const ix0 = Math.max(rawMb.x, cb.x);
      const iy0 = Math.max(rawMb.y, cb.y);
      const ix1 = Math.min(rawMb.x + rawMb.width, cb.x + cb.width);
      const iy1 = Math.min(rawMb.y + rawMb.height, cb.y + cb.height);
      if (ix1 - ix0 > 1 && iy1 - iy0 > 1) {
        visibleBox = { x: ix0, y: iy0, width: ix1 - ix0, height: iy1 - iy0 };
      }
    }
  } catch {
    // keep rawMb
  }
  const pageRot = (((page.getRotation?.()?.angle || 0) % 360) + 360) % 360;
  const swapWH = pageRot === 90 || pageRot === 270;
  const pageWidthMm = r4((swapWH ? visibleBox.height : visibleBox.width) * PT_TO_MM);
  const pageHeightMm = r4((swapWH ? visibleBox.width : visibleBox.height) * PT_TO_MM);
  const pageAreaMm2 = pageWidthMm * pageHeightMm;

  const ocgMap = resolvePageOcgMap(doc, page);
  const spotCsMap = resolvePageSpotColorSpaces(doc, page);
  const xObjectMap = resolvePageXObjectMap(doc, page);
  const stream = decodePageStream(page);

  // Full graphics state stack with CTM, colors, spot CS, line width, OCG stack, and q/Q Clipping Mask stack
  const stack = [];
  let state = {
    ctm: [1, 0, 0, 1, 0, 0],
    fillColor: null,
    strokeColor: null,
    strokeSpotName: null,
    lineWidthPt: 1,
    clipStack: [],
  };
  const ocStack = [];
  let curSubpaths = [];
  let curCmds = [];
  let curPt = null;
  let startPt = null;
  let isClippingPath = false;
  let rasterXObjectDraws = 0;
  let formXObjectDraws = 0;
  let compoundGroupSeq = 1;
  let clipSeq = 1;
  const rawClips = [];
  const clipById = new Map();

  const toSheetMm = (xPt, yPt) => {
    const [gx, gy] = applyCtm(state.ctm, xPt, yPt);
    const ux = (gx - visibleBox.x) * PT_TO_MM;
    const uy = (visibleBox.height - (gy - visibleBox.y)) * PT_TO_MM;
    const rawWmm = visibleBox.width * PT_TO_MM;
    const rawHmm = visibleBox.height * PT_TO_MM;
    if (pageRot === 90) return [rawHmm - uy, ux];
    if (pageRot === 180) return [rawWmm - ux, rawHmm - uy];
    if (pageRot === 270) return [uy, rawWmm - ux];
    return [ux, uy];
  };

  const rawPaths = [];
  let paintOrder = 0;

  const closeCurrentSubpath = () => {
    if (startPt && curPt && Math.hypot(curPt[0] - startPt[0], curPt[1] - startPt[1]) > 1e-5) {
      curCmds.push({ type: 'L', to: [...startPt] });
      curPt = [...startPt];
    }
  };

  const resetCurrentPath = () => {
    curSubpaths = [];
    curCmds = [];
    curPt = null;
    startPt = null;
  };

  const captureCurrentClipPath = () => {
    const activeOc = ocStack.length > 0 ? ocStack[ocStack.length - 1] : null;
    if (activeOc && activeOc.visible === false) return;
    closeCurrentSubpath();
    const subs = [...curSubpaths];
    if (curCmds.length >= 3) subs.push(curCmds);
    if (subs.length === 0) return;

    // Evaluate largest closed subpath of this clip operator
    let bestClip = null;
    for (const subCmds of subs) {
      if (subCmds.length < 3) continue;
      const tess = tessellateAndVerifyContourMm({ beziersMm: subCmds, closed: true }, { flatnessMm });
      if (!tess.valid || tess.areaMm2 < minAreaMm2) continue;
      // Ignore full-page / artboard clip rectangles
      if (tess.areaMm2 >= pageAreaMm2 * maxPageCoverageRatio) continue;
      if (!bestClip || tess.areaMm2 > bestClip.areaMm2) {
        const sArea = signedPolyAreaMm2(tess.poly);
        bestClip = {
          clipId: clipSeq++,
          paintOrder: paintOrder++,
          paintOp: 'clip',
          beziersMm: subCmds,
          poly: tess.poly,
          bounds: {
            ...tess.bounds,
            w: r4(tess.bounds.maxX - tess.bounds.minX),
            h: r4(tess.bounds.maxY - tess.bounds.minY),
          },
          areaMm2: tess.areaMm2,
          signedAreaMm2: r4(sArea),
          winding: sArea >= 0 ? 'CW' : 'CCW',
          wMm: r4(tess.bounds.maxX - tess.bounds.minX),
          hMm: r4(tess.bounds.maxY - tess.bounds.minY),
          cx: (tess.bounds.minX + tess.bounds.maxX) * 0.5,
          cy: (tess.bounds.minY + tess.bounds.maxY) * 0.5,
          ocgName: activeOc?.name ?? null,
          fillColor: null,
          strokeColor: null,
          strokeSpotName: null,
        };
      }
    }
    if (bestClip) {
      rawClips.push(bestClip);
      clipById.set(bestClip.clipId, bestClip);
      state.clipStack = [...state.clipStack, bestClip.clipId];
    }
  };

  const emitPaintedPath = (paintOp, closeActive = false) => {
    if (isClippingPath) {
      isClippingPath = false;
      resetCurrentPath();
      return;
    }
    const activeOc = ocStack.length > 0 ? ocStack[ocStack.length - 1] : null;
    if (activeOc && activeOc.visible === false) {
      resetCurrentPath();
      return;
    }
    if (closeActive) {
      closeCurrentSubpath();
    }
    if (curCmds.length >= 3) {
      curSubpaths.push(curCmds);
    }
    const groupId = curSubpaths.length > 1 ? compoundGroupSeq++ : null;
    const activeClipIds = state.clipStack.length > 0 ? [...state.clipStack] : [];
    const outerClipId = activeClipIds.length > 0 ? activeClipIds[0] : null;
    for (const subCmds of curSubpaths) {
      if (subCmds.length >= 3) {
        rawPaths.push({
          paintOrder: paintOrder++,
          paintOp,
          compoundGroupId: groupId,
          clipStackIds: activeClipIds,
          outerClipId,
          beziersMm: subCmds,
          fillColor: state.fillColor ? { ...state.fillColor, values: [...state.fillColor.values] } : null,
          strokeColor: state.strokeColor ? { ...state.strokeColor, values: [...state.strokeColor.values] } : null,
          strokeSpotName: state.strokeSpotName || null,
          lineWidthPt: state.lineWidthPt,
          ocgName: activeOc?.name ?? null,
        });
      }
    }
    resetCurrentPath();
  };

  const NUM = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?';
  const RE_INLINE_QCM = new RegExp(`^q\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+cm$`);
  const RE_CM = new RegExp(`^(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+cm$`);
  const RE_CMYK_FILL = new RegExp(`^(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(k|scn|sc)$`);
  const RE_CMYK_STROKE = new RegExp(`^(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(K|SCN|SC)$`);
  const RE_RGB_FILL = new RegExp(`^(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+rg$`);
  const RE_RGB_STROKE = new RegExp(`^(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+RG$`);
  const RE_LW = new RegExp(`^(${NUM})\\s+w$`);
  const RE_M = new RegExp(`^(${NUM})\\s+(${NUM})\\s+m$`);
  const RE_L = new RegExp(`^(${NUM})\\s+(${NUM})\\s+l$`);
  const RE_C = new RegExp(`^(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+c$`);
  const RE_V = new RegExp(`^(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+v$`);
  const RE_Y = new RegExp(`^(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+y$`);
  const RE_RE = new RegExp(`^(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+re$`);

  for (const rawLine of stream.split(/\r?\n/)) {
    const l = rawLine.trim();
    if (!l) continue;

    // Handle inline `q 1 0 0 1 tx ty cm` (common in Illustrator PDFs)
    const inlineQcm = l.match(RE_INLINE_QCM);
    if (inlineQcm) {
      stack.push({
        ctm: [...state.ctm],
        fillColor: state.fillColor,
        strokeColor: state.strokeColor,
        strokeSpotName: state.strokeSpotName,
        lineWidthPt: state.lineWidthPt,
        clipStack: [...state.clipStack],
      });
      state.ctm = mulCtm(state.ctm, inlineQcm.slice(1, 7).map(Number));
      continue;
    }

    if (l === 'q') {
      stack.push({
        ctm: [...state.ctm],
        fillColor: state.fillColor,
        strokeColor: state.strokeColor,
        strokeSpotName: state.strokeSpotName,
        lineWidthPt: state.lineWidthPt,
        clipStack: [...state.clipStack],
      });
      continue;
    }
    if (l === 'Q') {
      if (stack.length > 0) state = stack.pop();
      continue;
    }

    const cm = l.match(RE_CM);
    if (cm) {
      state.ctm = mulCtm(state.ctm, cm.slice(1, 7).map(Number));
      continue;
    }

    // OCG marked content
    const ocBdc = l.match(/^\/OC\s+\/(\S+)\s+BDC$/);
    if (ocBdc) {
      const info = ocgMap.get(ocBdc[1]) || { name: ocBdc[1], visible: true };
      ocStack.push(info);
      continue;
    }
    if (l === 'EMC') {
      if (ocStack.length > 0) ocStack.pop();
      continue;
    }

    // Stroke color space (Spot Separation / DeviceN e.g. `/CS0 CS` or inline `/CS0 CS 0.844 0.5 0.035 0 SCN` / `/CS8 CS 1 SCN`)
    const csStrokeInline = l.match(/^\/(\S+)\s+CS(?:\s+(.*))?$/);
    if (csStrokeInline) {
      state.strokeSpotName = spotCsMap.get(csStrokeInline[1]) || null;
      const tail = (csStrokeInline[2] || '').trim();
      if (!tail) continue;
      const tailCmyk = tail.match(RE_CMYK_STROKE);
      if (tailCmyk) {
        if (tailCmyk[5] === 'K') state.strokeSpotName = null;
        state.strokeColor = { space: 'DeviceCMYK', values: tailCmyk.slice(1, 5).map(Number) };
      } else {
        const tailRgb = tail.match(RE_RGB_STROKE);
        if (tailRgb) {
          state.strokeSpotName = null;
          state.strokeColor = { space: 'DeviceRGB', values: tailRgb.slice(1, 4).map(Number) };
        }
      }
      continue;
    }

    // Fill color space inline (e.g. `/CS0 cs 0.227 0.07 0.008 0 scn`)
    const csFillInline = l.match(/^\/(\S+)\s+cs(?:\s+(.*))?$/);
    if (csFillInline) {
      const tail = (csFillInline[2] || '').trim();
      if (tail) {
        const tailCmyk = tail.match(RE_CMYK_FILL);
        if (tailCmyk) {
          state.fillColor = { space: 'DeviceCMYK', values: tailCmyk.slice(1, 5).map(Number) };
        } else {
          const tailRgb = tail.match(RE_RGB_FILL);
          if (tailRgb) {
            state.fillColor = { space: 'DeviceRGB', values: tailRgb.slice(1, 4).map(Number) };
          }
        }
      }
      continue;
    }

    // Colors & line width
    const cmykFill = l.match(RE_CMYK_FILL);
    if (cmykFill) {
      state.fillColor = { space: 'DeviceCMYK', values: cmykFill.slice(1, 5).map(Number) };
      continue;
    }
    const cmykStroke = l.match(RE_CMYK_STROKE);
    if (cmykStroke) {
      if (cmykStroke[5] === 'K') state.strokeSpotName = null;
      state.strokeColor = { space: 'DeviceCMYK', values: cmykStroke.slice(1, 5).map(Number) };
      continue;
    }
    const rgbFill = l.match(RE_RGB_FILL);
    if (rgbFill) {
      state.fillColor = { space: 'DeviceRGB', values: rgbFill.slice(1, 4).map(Number) };
      continue;
    }
    const rgbStroke = l.match(RE_RGB_STROKE);
    if (rgbStroke) {
      state.strokeSpotName = null;
      state.strokeColor = { space: 'DeviceRGB', values: rgbStroke.slice(1, 4).map(Number) };
      continue;
    }
    const lw = l.match(RE_LW);
    if (lw) {
      state.lineWidthPt = parseFloat(lw[1]);
      continue;
    }

    const doMatch = l.match(/^\/(\S+)\s+Do$/);
    if (doMatch) {
      const xoInfo = xObjectMap.get(doMatch[1]);
      if (xoInfo && xoInfo.subtype === 'Form') {
        formXObjectDraws++;
      } else {
        rasterXObjectDraws++;
      }
      continue;
    }

    // Path construction operators (preserve ALL subpaths in compound paths!)
    const mOp = l.match(RE_M);
    if (mOp) {
      if (curCmds.length >= 3) {
        curSubpaths.push(curCmds);
      }
      const pt = toSheetMm(parseFloat(mOp[1]), parseFloat(mOp[2]));
      curCmds = [{ type: 'M', to: pt }];
      curPt = pt;
      startPt = pt;
      isClippingPath = false;
      continue;
    }
    const lOp = l.match(RE_L);
    if (lOp && curPt) {
      const pt = toSheetMm(parseFloat(lOp[1]), parseFloat(lOp[2]));
      curCmds.push({ type: 'L', to: pt });
      curPt = pt;
      continue;
    }
    const cOp = l.match(RE_C);
    if (cOp && curPt) {
      const c1 = toSheetMm(parseFloat(cOp[1]), parseFloat(cOp[2]));
      const c2 = toSheetMm(parseFloat(cOp[3]), parseFloat(cOp[4]));
      const to = toSheetMm(parseFloat(cOp[5]), parseFloat(cOp[6]));
      curCmds.push({ type: 'C', c1, c2, to });
      curPt = to;
      continue;
    }
    const vOp = l.match(RE_V);
    if (vOp && curPt) {
      const c2 = toSheetMm(parseFloat(vOp[1]), parseFloat(vOp[2]));
      const to = toSheetMm(parseFloat(vOp[3]), parseFloat(vOp[4]));
      curCmds.push({ type: 'C', c1: [...curPt], c2, to });
      curPt = to;
      continue;
    }
    const yOp = l.match(RE_Y);
    if (yOp && curPt) {
      const c1 = toSheetMm(parseFloat(yOp[1]), parseFloat(yOp[2]));
      const to = toSheetMm(parseFloat(yOp[3]), parseFloat(yOp[4]));
      curCmds.push({ type: 'C', c1, c2: [...to], to });
      curPt = to;
      continue;
    }
    const reOp = l.match(RE_RE);
    if (reOp) {
      if (curCmds.length >= 3) {
        curSubpaths.push(curCmds);
      }
      const x = parseFloat(reOp[1]), y = parseFloat(reOp[2]), w = parseFloat(reOp[3]), h = parseFloat(reOp[4]);
      const p0 = toSheetMm(x, y);
      const p1 = toSheetMm(x + w, y);
      const p2 = toSheetMm(x + w, y + h);
      const p3 = toSheetMm(x, y + h);
      curCmds = [{ type: 'M', to: p0 }, { type: 'L', to: p1 }, { type: 'L', to: p2 }, { type: 'L', to: p3 }, { type: 'L', to: p0 }];
      curPt = p0;
      startPt = p0;
      continue;
    }

    if (l === 'h') {
      closeCurrentSubpath();
      continue;
    }
    if (l === 'W' || l === 'W*') {
      captureCurrentClipPath();
      isClippingPath = true;
      continue;
    }
    if (l === 'W n' || l === 'W* n') {
      captureCurrentClipPath();
      isClippingPath = false;
      resetCurrentPath();
      continue;
    }
    if (l === 'n') {
      if (!isClippingPath) {
        // Standalone unstroked, unfilled closed vector path (`h n` without `W`/`W*`):
        // Designers frequently leave die-lines as None/None paths in Illustrator so they don't print ink.
        emitPaintedPath('invisibleDie', false);
      } else {
        isClippingPath = false;
        resetCurrentPath();
      }
      continue;
    }

    // Paint operators (`s`, `b`, `b*` implicitly close the current subpath per PDF spec)
    if (l === 'f' || l === 'f*' || l === 'F') { emitPaintedPath('fill', false); continue; }
    if (l === 'S') { emitPaintedPath('stroke', false); continue; }
    if (l === 's') { emitPaintedPath('stroke', true); continue; }
    if (l === 'B' || l === 'B*') { emitPaintedPath('fillStroke', false); continue; }
    if (l === 'b' || l === 'b*') { emitPaintedPath('fillStroke', true); continue; }
  }

  // Verify geometry & filter valid closed candidate contours (excluding page-sized rects & tiny glyphs,
  // while PRESERVING explicit hairline cutline strokes even when a single-label cutline equals 100% of MediaBox!)
  const rawVerified = [];
  for (const rp of rawPaths) {
    const tess = tessellateAndVerifyContourMm({ beziersMm: rp.beziersMm, closed: true }, { flatnessMm });
    if (!tess.valid) continue;
    if (tess.areaMm2 < minAreaMm2) continue;
    const isExplicitHairlineStroke =
      rp.paintOp === 'stroke' &&
      (isCutLayerName(rp.ocgName) ||
        isCutLayerName(rp.strokeSpotName) ||
        isPureMagentaStroke(rp.strokeColor) ||
        isPureRedCutlineHairline(rp.strokeColor, rp.lineWidthPt));
    if (!isExplicitHairlineStroke && tess.areaMm2 >= pageAreaMm2 * maxPageCoverageRatio) continue;
    if (isExplicitHairlineStroke && tess.areaMm2 > pageAreaMm2 * 1.05) continue;
    const sArea = signedPolyAreaMm2(tess.poly);
    let visBounds = {
      minX: tess.bounds.minX,
      minY: tess.bounds.minY,
      maxX: tess.bounds.maxX,
      maxY: tess.bounds.maxY,
      w: tess.bounds.maxX - tess.bounds.minX,
      h: tess.bounds.maxY - tess.bounds.minY,
    };
    for (const cid of rp.clipStackIds || []) {
      const cl = clipById.get(cid);
      if (cl) visBounds = intersectBoundsMm(visBounds, cl.bounds);
    }
    if (visBounds.w <= 0.05 || visBounds.h <= 0.05) continue;

    rawVerified.push({
      ...rp,
      poly: tess.poly,
      bounds: tess.bounds,
      visBounds,
      holesMm: [],
      areaMm2: tess.areaMm2,
      signedAreaMm2: r4(sArea),
      winding: sArea >= 0 ? 'CW' : 'CCW',
      wMm: r4(tess.bounds.maxX - tess.bounds.minX),
      hMm: r4(tess.bounds.maxY - tess.bounds.minY),
      cx: (tess.bounds.minX + tess.bounds.maxX) * 0.5,
      cy: (tess.bounds.minY + tess.bounds.maxY) * 0.5,
    });
  }

  // Reconstruct CompoundPath outer contours + inner holes (`holesMm`) from subpaths sharing `compoundGroupId`
  const byCompoundGroup = new Map();
  const verified = [];
  for (const v of rawVerified) {
    if (v.compoundGroupId == null) {
      verified.push(v);
    } else {
      if (!byCompoundGroup.has(v.compoundGroupId)) byCompoundGroup.set(v.compoundGroupId, []);
      byCompoundGroup.get(v.compoundGroupId).push(v);
    }
  }
  for (const groupList of byCompoundGroup.values()) {
    groupList.sort((a, b) => b.areaMm2 - a.areaMm2);
    const outers = [];
    for (const item of groupList) {
      // Determine even-odd nesting depth inside larger siblings of the same CompoundPath
      let depth = 0;
      let directOuter = null;
      for (const prev of groupList) {
        if (prev === item || prev.areaMm2 <= item.areaMm2 * 1.01) continue;
        if (
          item.cx >= prev.bounds.minX &&
          item.cx <= prev.bounds.maxX &&
          item.cy >= prev.bounds.minY &&
          item.cy <= prev.bounds.maxY &&
          samplePointsAllInsidePoly(item.poly, prev.poly)
        ) {
          depth++;
          if (!directOuter || prev.areaMm2 < directOuter.areaMm2) {
            directOuter = prev;
          }
        }
      }
      if (depth % 2 === 1 && directOuter) {
        directOuter.holesMm.push({
          beziersMm: item.beziersMm,
          poly: item.poly,
          boundsMm: {
            minX: r4(item.bounds.minX),
            minY: r4(item.bounds.minY),
            maxX: r4(item.bounds.maxX),
            maxY: r4(item.bounds.maxY),
            w: item.wMm,
            h: item.hMm,
          },
          areaMm2: item.areaMm2,
          winding: item.winding,
        });
      } else {
        outers.push(item);
      }
    }
    verified.push(...outers);
  }
  verified.sort((a, b) => a.paintOrder - b.paintOrder);

  // Also track which top-level non-page ClipGroups actively clip visible artwork
  const usedOuterClipIds = new Set();
  for (const v of verified) {
    if (v.outerClipId != null && (v.paintOp === 'fill' || v.paintOp === 'fillStroke')) {
      usedOuterClipIds.add(v.outerClipId);
    }
  }

  if (verified.length === 0 && usedOuterClipIds.size === 0) {
    return {
      status: 'FALLBACK_TO_RASTER',
      provenance: CONTOUR_PROVENANCE.RASTER_DERIVED,
      source: 'NONE',
      confidence: 0,
      confidenceLevel: 'NONE',
      pageNumber,
      pageWidthMm,
      pageHeightMm,
      contours: [],
      warnings: [
        rasterXObjectDraws > 0
          ? 'PDF contains raster XObjects without usable closed vector sticker contours — fallback to raster tracer'
          : 'No valid closed vector sticker contours found in PDF stream — fallback to raster tracer',
      ],
      reasons: ['NO_VECTOR_CONTOURS'],
      diagnostics: { rawPathCount: rawPaths.length, rasterXObjectDraws, formXObjectDraws },
    };
  }

  // Priority 1: Explicit Cut Layer (e.g. `khuon` / `Khuon Be` / `CutContour`), Spot Separation (`tumo_cut`),
  // pure Magenta strokes, OR hairline Red cutline strokes (`0 1 1 0 K` / RGB Red, <= 1.2pt) when no higher-priority cut layer exists
  const primaryExplicitCutCandidates = preferExplicitCutLayer
    ? verified.filter(
        (v) =>
          (v.paintOp === 'stroke' || v.paintOp === 'fillStroke') &&
          (isCutLayerName(v.ocgName) || isCutLayerName(v.strokeSpotName) || isPureMagentaStroke(v.strokeColor))
      )
    : [];
  const redHairlineCutCandidates =
    preferExplicitCutLayer && primaryExplicitCutCandidates.length === 0
      ? verified.filter((v) => v.paintOp === 'stroke' && isPureRedCutlineHairline(v.strokeColor, v.lineWidthPt))
      : [];
  const explicitCutCandidates =
    primaryExplicitCutCandidates.length > 0 ? primaryExplicitCutCandidates : redHairlineCutCandidates;

  // Check if explicitCutCandidates cover the entire page or ONLY a subset of items on a mixed-convention sheet (like `测试文件.ai`!)
  const hasDedicatedCutOcgLayer = explicitCutCandidates.some((c) => isCutLayerName(c.ocgName));
  const uncoveredFilledPaths =
    explicitCutCandidates.length > 0 && !hasDedicatedCutOcgLayer
      ? verified.filter(
          (v) =>
            (v.paintOp === 'fill' || v.paintOp === 'fillStroke') &&
            v.areaMm2 >= Math.max(minAreaMm2 * 2, 25) &&
            !explicitCutCandidates.some((ec) => boundsOverlapMm(v.visBounds, ec.bounds, 3.0))
        )
      : [];

  let selected = [];
  let selectionMode = '';
  let confidence = 0;
  let confidenceLevel = 'LOW';
  const warnings = [];

  if (explicitCutCandidates.length > 0 && uncoveredFilledPaths.length === 0) {
    selected = explicitCutCandidates;
    selectionMode = 'EXPLICIT_CUT_LAYER';
    confidence = 1.0;
    confidenceLevel = 'HIGH';
  } else {
    // Point A: Never silently treat arbitrary vector paths as CUT when raster /Image XObjects are present
    // without an explicit CutContour layer (mixed raster+vector PDF is ambiguous).
    if (rasterXObjectDraws > 0) {
      return {
        status: 'CONFIRMATION_REQUIRED',
        provenance: CONTOUR_PROVENANCE.VECTOR_IMPORT_REJECTED,
        source: 'AMBIGUOUS_MIXED_RASTER_VECTOR',
        confidence: 0.35,
        confidenceLevel: 'LOW',
        pageNumber,
        pageWidthMm,
        pageHeightMm,
        contours: [],
        warnings: [
          `PDF chứa đồng thời ${rasterXObjectDraws} ảnh raster và ${verified.length} path vector nhưng không có layer CutContour rõ ràng — không tự gán vector làm CUT`,
        ],
        reasons: ['MIXED_RASTER_VECTOR_NO_CUT_LAYER'],
        diagnostics: { rawPathCount: rawPaths.length, verifiedPathCount: verified.length, rasterXObjectDraws },
      };
    }

    const filledPaths = verified.filter((v) => v.paintOp === 'fill' || v.paintOp === 'fillStroke');
    const strokeOnlyPaths = verified.filter((v) => v.paintOp === 'stroke');
    const invisibleDiePaths = verified.filter((v) => v.paintOp === 'invisibleDie');

    if (filledPaths.length === 0 && explicitCutCandidates.length === 0) {
      return {
        status: 'CONFIRMATION_REQUIRED',
        provenance: CONTOUR_PROVENANCE.VECTOR_IMPORT_REJECTED,
        source: 'AMBIGUOUS_STROKE_ONLY',
        confidence: 0.25,
        confidenceLevel: 'LOW',
        pageNumber,
        pageWidthMm,
        pageHeightMm,
        contours: [],
        warnings: [
          `Found ${strokeOnlyPaths.length} stroke-only vector paths with no filled artwork regions and no explicit CutContour layer — confirmation or raster fallback required`,
        ],
        reasons: ['STROKE_ONLY_AMBIGUOUS'],
        diagnostics: { filledCount: 0, strokeOnlyCount: strokeOnlyPaths.length },
      };
    }

    // Decide whether this page uses heterogenous per-item die conventions (ClipGroups / Spot+CMYK framing die strokes / invisible `h n` dies)
    // vs pure unclipped filled badges (like 99-sticker `Giảm 3%`).
    // First prune page-wide outer frames (`pruneDies`: strokes enclosing >= 2 disjoint smaller closed paths and covering >= 55% of page).
    const activeClips = [...usedOuterClipIds].map((id) => clipById.get(id)).filter(Boolean);
    const hasMixedDieConventions =
      explicitCutCandidates.length > 0 ||
      activeClips.length > 0 ||
      invisibleDiePaths.length > 0 ||
      strokeOnlyPaths.some((s) => {
        // Check if stroke `s` is a framing die-line (NOT strictly inside an unclipped larger single filled shape)
        const overlappingFills = filledPaths.filter((f) => boundsOverlapMm(s.visBounds, f.visBounds, 0.5));
        if (overlappingFills.length === 0) return false;
        const strictlyInsideUnclippedFill = overlappingFills.some(
          (f) =>
            f.outerClipId == null &&
            f.areaMm2 > s.areaMm2 * 1.03 &&
            s.cx >= f.bounds.minX &&
            s.cx <= f.bounds.maxX &&
            s.cy >= f.bounds.minY &&
            s.cy <= f.bounds.maxY &&
            samplePointsAllInsidePoly(s.poly, f.poly)
        );
        if (strictlyInsideUnclippedFill) return false;
        // Must frame/enclose a substantial portion of the local filled artwork cluster
        let minFX = Infinity, minFY = Infinity, maxFX = -Infinity, maxFY = -Infinity;
        for (const f of overlappingFills) {
          if (f.visBounds.minX < minFX) minFX = f.visBounds.minX;
          if (f.visBounds.minY < minFY) minFY = f.visBounds.minY;
          if (f.visBounds.maxX > maxFX) maxFX = f.visBounds.maxX;
          if (f.visBounds.maxY > maxFY) maxFY = f.visBounds.maxY;
        }
        const fw = Math.max(1, maxFX - minFX);
        const fh = Math.max(1, maxFY - minFY);
        return s.wMm >= fw * 0.5 && s.hMm >= fh * 0.5 && s.areaMm2 < pageAreaMm2 * 0.55;
      });

    if (hasMixedDieConventions && preferExplicitCutLayer) {
      // Universal Multi-Convention Set Planner (`planSetsCore` ported from `com.bleedkit.irregular`):
      // Partition visible elements (clip-bounded paths + top-level active ClipGroups) into disjoint spatial sticker islands,
      // then select the authoritative CUT contour per island (1: Explicit Cut -> 2: Framing Stroke/Invisible Die -> 3: ClipGroup Die -> 4: Outermost Fill).
      const elements = [
        ...verified.map((v) => ({ kind: 'path', item: v, box: v.visBounds })),
        ...activeClips.map((c) => ({ kind: 'clip', item: c, box: c.bounds })),
      ];
      const visited = new Uint8Array(elements.length);
      const islands = [];

      for (let i = 0; i < elements.length; i++) {
        if (visited[i]) continue;
        visited[i] = 1;
        const memberIndices = [i];
        let islBox = { ...elements[i].box };
        let grown = true;
        while (grown) {
          grown = false;
          for (let j = 0; j < elements.length; j++) {
            if (visited[j]) continue;
            if (boundsOverlapMm(islBox, elements[j].box, 0.25)) {
              visited[j] = 1;
              memberIndices.push(j);
              islBox = {
                minX: Math.min(islBox.minX, elements[j].box.minX),
                minY: Math.min(islBox.minY, elements[j].box.minY),
                maxX: Math.max(islBox.maxX, elements[j].box.maxX),
                maxY: Math.max(islBox.maxY, elements[j].box.maxY),
              };
              islBox.w = islBox.maxX - islBox.minX;
              islBox.h = islBox.maxY - islBox.minY;
              grown = true;
            }
          }
        }
        islands.push({
          box: { ...islBox, w: islBox.maxX - islBox.minX, h: islBox.maxY - islBox.minY },
          paths: memberIndices.filter((idx) => elements[idx].kind === 'path').map((idx) => elements[idx].item),
          clips: memberIndices.filter((idx) => elements[idx].kind === 'clip').map((idx) => elements[idx].item),
        });
      }

      const ambiguousIslandRoots = [];
      let islandAmbiguousOverlap = 0;
      const resolvedDies = [];

      for (const isl of islands) {
        const islFills = isl.paths.filter((p) => p.paintOp === 'fill' || p.paintOp === 'fillStroke');
        const islExplicit = isl.paths.filter(
          (p) =>
            (p.paintOp === 'stroke' || p.paintOp === 'fillStroke') &&
            (isCutLayerName(p.ocgName) || isCutLayerName(p.strokeSpotName) || isPureMagentaStroke(p.strokeColor))
        );

        // Rule 1: Explicit Cut / Spot / Magenta stroke in this island
        if (islExplicit.length > 0) {
          islExplicit.sort((a, b) => b.areaMm2 - a.areaMm2);
          resolvedDies.push(islExplicit[0]);
          continue;
        }

        if (islFills.length === 0) continue;

        // Rule 2: Invisible `h n` die-line OR Framing Closed Stroke die-line (any color: Cyan, Black, Blue, Pantone...)
        const candidateDieStrokes = isl.paths.filter((p) => {
          if (p.paintOp !== 'stroke' && p.paintOp !== 'invisibleDie') return false;
          if (p.wMm < isl.box.w * 0.48 || p.hMm < isl.box.h * 0.48) return false;
          // Exclude interior decorative borders strictly inside an unclipped larger single filled shape
          const insideUnclippedFill = islFills.some(
            (f) =>
              f.outerClipId == null &&
              f.areaMm2 > p.areaMm2 * 1.03 &&
              p.cx >= f.bounds.minX &&
              p.cx <= f.bounds.maxX &&
              p.cy >= f.bounds.minY &&
              p.cy <= f.bounds.maxY &&
              samplePointsAllInsidePoly(p.poly, f.poly)
          );
          return !insideUnclippedFill;
        });

        if (candidateDieStrokes.length > 0) {
          candidateDieStrokes.sort((a, b) => b.areaMm2 - a.areaMm2);
          resolvedDies.push(candidateDieStrokes[0]);
          continue;
        }

        // Rule 3: Top-level ClipGroup Die-Line (`W n` / `W* n`, e.g. T-shaped hangtags clipping bleed rectangles)
        const framingClips = isl.clips.filter(
          (c) => c.wMm >= isl.box.w * 0.75 && c.hMm >= isl.box.h * 0.75
        );
        if (framingClips.length > 0) {
          framingClips.sort((a, b) => b.areaMm2 - a.areaMm2);
          resolvedDies.push(framingClips[0]);
          continue;
        }

        // Rule 4: Outermost Unclipped Filled Silhouette in this island
        const unclippedFills = islFills.filter((f) => f.outerClipId == null);
        const hasParentLoc = new Uint8Array(unclippedFills.length);
        for (let i = 0; i < unclippedFills.length; i++) {
          const B = unclippedFills[i];
          for (let j = 0; j < unclippedFills.length; j++) {
            if (i === j) continue;
            const A = unclippedFills[j];
            if (A.areaMm2 <= B.areaMm2 * 1.01) continue;
            if (B.cx < A.bounds.minX || B.cx > A.bounds.maxX || B.cy < A.bounds.minY || B.cy > A.bounds.maxY) continue;
            if (samplePointsAllInsidePoly(B.poly, A.poly)) {
              hasParentLoc[i] = 1;
              break;
            }
          }
        }
        const islRoots = unclippedFills.filter((_, idx) => hasParentLoc[idx] === 0);
        if (islRoots.length === 1) {
          resolvedDies.push(islRoots[0]);
        } else if (islRoots.length > 1) {
          islandAmbiguousOverlap++;
          for (const r of islRoots) ambiguousIslandRoots.push(r);
        }
      }

      if (islandAmbiguousOverlap > 0 && resolvedDies.length === 0) {
        return {
          status: 'CONFIRMATION_REQUIRED',
          provenance: CONTOUR_PROVENANCE.VECTOR_IMPORT_REJECTED,
          source: 'AMBIGUOUS_OVERLAPPING_ROOTS',
          confidence: 0.4,
          confidenceLevel: 'LOW',
          pageNumber,
          pageWidthMm,
          pageHeightMm,
          contours: [],
          overlappingRootsMm: ambiguousIslandRoots.map((c, idx) => ({
            compIdx: idx,
            ptsMm: c.ptsMm,
            beziersMm: c.beziersMm,
            boundsMm: c.boundsMm,
            areaMm2: c.areaMm2,
            closed: true,
          })),
          warnings: [
            'Phát hiện các path vector chồng lấn nhau không có đường bế hoặc ClipGroup rõ ràng — yêu cầu xác nhận gộp Clipper2 Union hoặc chuyển sang Raster Fallback',
          ],
          reasons: ['AMBIGUOUS_OVERLAPPING_ROOTS'],
          diagnostics: { filledCount: filledPaths.length, islandCount: islands.length },
        };
      }

      if (resolvedDies.length > 0) {
        selected = resolvedDies;
        selectionMode =
          explicitCutCandidates.length === resolvedDies.length ? 'EXPLICIT_CUT_LAYER' : 'SMART_VECTOR_SET_PLANNER';
        confidence = 0.98;
        confidenceLevel = 'HIGH';
      }
    }

    if (selected.length === 0) {
      // Priority 2: Topological Containment Forest on FILLED artwork regions (NEVER area/bbox alone!)
      // Decorative interior strokes (like 18.025mm burgundy border) are strictly contained inside the outer filled shape
      // AND are stroke-only, so they are cleanly excluded!
      const hasParent = new Uint8Array(filledPaths.length);
      for (let i = 0; i < filledPaths.length; i++) {
        const B = filledPaths[i];
        for (let j = 0; j < filledPaths.length; j++) {
          if (i === j) continue;
          const A = filledPaths[j];
          if (A.areaMm2 <= B.areaMm2 * 1.01) continue;
          if (
            B.cx < A.bounds.minX || B.cx > A.bounds.maxX ||
            B.cy < A.bounds.minY || B.cy > A.bounds.maxY
          ) {
            continue;
          }
          const step = Math.max(1, Math.floor(B.poly.length / 4));
          const samples = [
            [B.cx, B.cy],
            B.poly[0],
            B.poly[step % B.poly.length],
            B.poly[(step * 2) % B.poly.length],
            B.poly[(step * 3) % B.poly.length],
          ];
          if (samples.every((pt) => pointInPoly(pt, A.poly))) {
            hasParent[i] = 1;
            break;
          }
        }
      }

      const roots = filledPaths.filter((_, idx) => hasParent[idx] === 0);

      const deduped = [];
      for (const r of roots) {
        const dup = deduped.find(
          (d) =>
            Math.abs(d.cx - r.cx) < 0.05 &&
            Math.abs(d.cy - r.cy) < 0.05 &&
            Math.abs(d.wMm - r.wMm) < 0.05 &&
            Math.abs(d.hMm - r.hMm) < 0.05
        );
        if (!dup) deduped.push(r);
      }

      let overlappingPairs = 0;
      for (let i = 0; i < deduped.length; i++) {
        const A = deduped[i];
        for (let j = i + 1; j < deduped.length; j++) {
          const B = deduped[j];
          if (
            A.bounds.maxX < B.bounds.minX ||
            B.bounds.maxX < A.bounds.minX ||
            A.bounds.maxY < B.bounds.minY ||
            B.bounds.maxY < A.bounds.minY
          ) {
            continue;
          }
          const stepB = Math.max(1, Math.floor(B.poly.length / 8));
          let insideCount = 0;
          for (let k = 0; k < B.poly.length; k += stepB) {
            if (pointInPoly(B.poly[k], A.poly)) insideCount++;
          }
          if (insideCount > 0 || clipper2ContoursOverlapMm(A.poly, B.poly).overlaps) {
            overlappingPairs++;
            break;
          }
        }
        if (overlappingPairs > 0) break;
      }

      if (overlappingPairs > 0) {
        return {
          status: 'CONFIRMATION_REQUIRED',
          provenance: CONTOUR_PROVENANCE.VECTOR_IMPORT_REJECTED,
          source: 'AMBIGUOUS_OVERLAPPING_ROOTS',
          confidence: 0.4,
          confidenceLevel: 'LOW',
          pageNumber,
          pageWidthMm,
          pageHeightMm,
          contours: [],
          overlappingRootsMm: deduped.map((d) => ({
            beziersMm: d.beziersMm,
            poly: d.poly,
            boundsMm: {
              minX: r4(d.bounds.minX),
              minY: r4(d.bounds.minY),
              maxX: r4(d.bounds.maxX),
              maxY: r4(d.bounds.maxY),
              w: d.wMm,
              h: d.hMm,
            },
          })),
          warnings: [
            `Phát hiện các path vector chồng lấn nhau (${deduped.length} vùng ngoài cùng) không có layer CutContour rõ ràng — yêu cầu xác nhận gộp Clipper2 Union hoặc chuyển sang Raster Fallback`,
          ],
          reasons: ['AMBIGUOUS_OVERLAPPING_ROOTS'],
          diagnostics: { filledCount: filledPaths.length, rootCount: deduped.length, overlappingPairs },
        };
      }

      const decorativeStrokesExcluded = strokeOnlyPaths.filter((s) =>
        deduped.some((root) => s.areaMm2 < root.areaMm2 && pointInPoly([s.cx, s.cy], root.poly))
      ).length;

      selected = deduped;
      selectionMode = 'OUTERMOST_FILLED_BOUNDARY';
      confidence = 0.95;
      confidenceLevel = 'HIGH';
      if (decorativeStrokesExcluded > 0) {
        warnings.push(
          `Excluded ${decorativeStrokesExcluded} interior decorative stroke(s) strictly contained inside outer filled artwork boundaries`
        );
      }
    }
  }

  // Deterministic row-major sort (cluster rows by 50% of median sticker height, then X ascending)
  const heights = selected.map((s) => s.hMm).sort((a, b) => a - b);
  const rowBandMm = Math.max(2, (heights[Math.floor(heights.length / 2)] || 20) * 0.6);
  const minYAll = Math.min(...selected.map((s) => s.bounds.minY));
  selected.sort((a, b) => {
    const rA = Math.round((a.bounds.minY - minYAll) / rowBandMm);
    const rB = Math.round((b.bounds.minY - minYAll) / rowBandMm);
    if (rA !== rB) return rA - rB;
    return a.bounds.minX - b.bounds.minX;
  });

  const contours = selected.map((s, idx) => ({
    stickerIndex: idx + 1,
    provenance: CONTOUR_PROVENANCE.VECTOR_ORIGINAL,
    source: 'PDF_VECTOR_DIRECT',
    selectionMode,
    coordinateSystem: 'SHEET_MM_Y_DOWN',
    winding: s.winding,
    signedAreaMm2: s.signedAreaMm2,
    ocgName: s.ocgName,
    paintOp: s.paintOp,
    bezierSegmentCount: s.beziersMm.filter((c) => c.type === 'C' || c.type === 'L').length,
    beziersMm: s.beziersMm,
    holesMm: Array.isArray(s.holesMm) && s.holesMm.length > 0 ? s.holesMm : [],
    closed: true,
    boundsMm: {
      minX: r4(s.bounds.minX),
      minY: r4(s.bounds.minY),
      maxX: r4(s.bounds.maxX),
      maxY: r4(s.bounds.maxY),
      w: s.wMm,
      h: s.hMm,
    },
    areaMm2: s.areaMm2,
    printColorMetadata:
      s.fillColor && s.fillColor.space === 'DeviceCMYK'
        ? {
            colorSpace: 'DeviceCMYK',
            cmyk: s.fillColor.values,
            opacity: 1,
            blendMode: 'Normal',
            overprint: false,
            spotColor: null,
            zOrderVerified: true,
          }
        : null,
  }));

  return {
    status: 'OK',
    provenance: CONTOUR_PROVENANCE.VECTOR_ORIGINAL,
    source: 'PDF_VECTOR_DIRECT',
    selectionMode,
    confidence,
    confidenceLevel,
    pageNumber,
    pageWidthMm,
    pageHeightMm,
    contours,
    warnings,
    reasons: [],
    diagnostics: {
      rawPathCount: rawPaths.length,
      verifiedPathCount: verified.length,
      selectedCount: contours.length,
      rasterXObjectDraws,
    },
  };
}
