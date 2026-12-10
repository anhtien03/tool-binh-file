/**
 * PrintKit V1 — Phase 1 Bleed & Contour Studio Pure Edit Helpers
 *
 * Pure, testable, zero-LOCKED-edits helpers for:
 *  1. Non-destructive canvas preprocessing for tracing (shadow removal, PNG alpha mode, manual mask)
 *  2. Additive corner rounding (fillet) in mm — leaves VECTOR_ORIGINAL untouched when cornerRadiusMm <= 0
 *  3. Merging selected contours ("Gộp với tem")
 *  4. Direct canvas hit-testing (point-in-polygon + bbox fallback) for sticker selection
 *  5. 4-mode Dieline contour resolution (original | png_alpha | bleed_edge | none)
 *  6. Scope filtering ("Đối tượng đang chọn" vs "Toàn trang")
 *  7. UI slider mapping ("XEM VÀ CHỈNH ĐƯỜNG BẾ")
 *  8. Prepress PDF TrimBox/BleedBox extraction for "PDF/PNG đã có biên"
 */

import { PDFDocument, PDFName } from 'pdf-lib';
import {
  fitCornerPreservingBezier,
  precisionBleedFromCut,
  offsetPolygonAndFitBezierMm,
  validateContoursGeometry,
} from './bleedContourEngine.js';
import {
  clipper2OffsetContourMm,
  clipper2UnionContoursMm,
  clipper2GenerateBleedFromCutMm,
  clipper2ClampBleedsAgainstNeighborCutsMm,
  clipper2ContoursOverlapMm,
} from './clipper2GeometryEngine.js';
import { exactDisjointPolygonDistanceMm, tessellateAndVerifyContourMm } from './productionBleedSafetyH22.js';

export const DIELINE_MODES = Object.freeze({
  ORIGINAL: 'original',
  PRINTED_OUTLINE: 'printed_outline',
  PNG_ALPHA: 'png_alpha',
  BLEED_EDGE: 'bleed_edge',
  NONE: 'none',
});

export const DIELINE_MODE_OPTIONS = Object.freeze([
  { id: DIELINE_MODES.ORIGINAL, label: 'Theo hình gốc' },
  { id: DIELINE_MODES.PNG_ALPHA, label: 'Theo biên trong suốt PNG' },
  { id: DIELINE_MODES.BLEED_EDGE, label: 'Theo mép tràn lề' },
  { id: DIELINE_MODES.NONE, label: 'Không vẽ đường cắt' },
]);

export const MANUAL_EDIT_TOOLS = Object.freeze({
  NONE: 'none',
  ERASE_SHADOW: 'erase_shadow',
  KEEP_REGION: 'keep_region',
  MERGE_STICKER: 'merge_sticker',
  SPLIT_STICKER: 'split_sticker',
  EDIT_BEZIER: 'edit_bezier',
  REPLACE_SPAN: 'replace_span',
  ADD_REGION: 'add_region',
  SUBTRACT_REGION: 'subtract_region',
  VECTOR_SPLIT: 'vector_split',
});

/** Round small concavities in the generated bleed envelope while retaining the requested clearance. */
export function smoothPerStickerBleedContours(contours, bleedOffsetMm) {
  const bleedMm = Number(bleedOffsetMm);
  if (!Array.isArray(contours?.bleedContoursMm) || contours.hasExistingBleed || !(bleedMm > 0.05)) {
    return contours;
  }

  const roundingRadiusMm = Math.min(0.55, bleedMm * 0.275);
  const flatnessMm = Math.min(0.002, bleedMm * 0.01);
  const offsetOptions = {
    joinType: 'round',
    flatnessMm,
    arcToleranceMm: flatnessMm * 2,
    maxBezierErrorMm: Math.min(0.024, bleedMm * 0.04),
    cornerAngleDeg: 125,
    offsetHoles: false,
  };
  const tessellation = { flatnessMm };
  const cutRings = contours.map((cut) => tessellateAndVerifyContourMm(cut, tessellation));
  let changed = false;
  const roundedBleeds = contours.bleedContoursMm.map((bleed, index) => {
    const cut = cutRings[index];
    if (!bleed || bleed.invalid || !cut?.valid || bleed.fallbackMethod === 'clipper2-clamped' ||
        bleed.sourceMeta?.clampedToNeighbor || bleed.fallbackMethod === 'clipper2-rounded-bleed') {
      return bleed;
    }

    for (const allowance of [0.03, 0.045, 0.06]) {
      const expanded = clipper2OffsetContourMm(cut.poly, bleedMm * (1 + allowance) + roundingRadiusMm, offsetOptions);
      if (!expanded || expanded.islands?.length) continue;
      const rounded = clipper2OffsetContourMm(expanded, -roundingRadiusMm, offsetOptions);
      if (!rounded || rounded.islands?.length) continue;
      const fitted = tessellateAndVerifyContourMm(rounded, tessellation);
      if (!fitted.valid || !pointInPolygonMm(fitted.poly, ...cut.poly[0])) continue;

      const minimumBleedMm = exactDisjointPolygonDistanceMm(cut.poly, fitted.poly);
      if (minimumBleedMm < bleedMm + 2 * flatnessMm) continue;

      const { minX, minY, maxX, maxY } = fitted.bounds;
      const touchesNewCut = cutRings.some((neighbor, otherIndex) => {
        if (otherIndex === index || !neighbor.valid) return false;
        const box = neighbor.bounds;
        if (box.maxX < minX || box.minX > maxX || box.maxY < minY || box.minY > maxY) return false;
        return clipper2ContoursOverlapMm(fitted.poly, neighbor.poly).overlaps &&
          !clipper2ContoursOverlapMm(bleed, neighbor.poly).overlaps;
      });
      if (touchesNewCut) return bleed;

      changed = true;
      return Object.assign(rounded, {
        compIdx: bleed.compIdx ?? contours[index].compIdx,
        holesMm: bleed.holesMm ?? rounded.holesMm,
        fallbackMethod: 'clipper2-rounded-bleed',
        minimumBleedMm,
      });
    }
    return bleed;
  });

  return changed ? Object.assign(contours.slice(), contours, { bleedContoursMm: roundedBleeds }) : contours;
}

/**
 * Auto-prune un-cuttable degenerate micro-fragments (< minFragmentAreaMm2 or < 3 finite points)
 * and auto-seal tiny Bezier closing gaps so stray vector/raster dust never triggers alarming
 * "CUT suy biến / không khép kín" errors in the Studio UI.
 */
export function pruneAndHealStudioContours(
  contours,
  {
    minFragmentAreaMm2 = 0.05,
    totalWidthMm = 330,
    totalHeightMm = 390,
    targetBleedMm = null,
  } = {}
) {
  if (!Array.isArray(contours) || contours.length === 0) return contours;

  const polyAreaAbs = (pts) => {
    if (!Array.isArray(pts) || pts.length < 3) return 0;
    let sum = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const a = pts[j];
      const b = pts[i];
      if (!Array.isArray(a) || !Array.isArray(b)) return 0;
      if (!Number.isFinite(a[0]) || !Number.isFinite(a[1]) || !Number.isFinite(b[0]) || !Number.isFinite(b[1])) {
        return 0;
      }
      sum += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(sum) * 0.5;
  };

  const oldBleeds = Array.isArray(contours.bleedContoursMm) ? contours.bleedContoursMm : null;
  const keptCuts = [];
  const keptBleeds = oldBleeds ? [] : null;
  let mutated = false;

  for (let i = 0; i < contours.length; i++) {
    const c = contours[i];
    if (!Array.isArray(c) || c.length < 3) {
      mutated = true;
      continue;
    }
    const area = polyAreaAbs(c);
    if (!(area >= minFragmentAreaMm2)) {
      mutated = true;
      continue;
    }

    if (c.closed !== true) {
      c.closed = true;
      mutated = true;
    }
    if (Array.isArray(c.beziersMm) && c.beziersMm.length >= 2) {
      const bFirst = c.beziersMm[0];
      const bLast = c.beziersMm[c.beziersMm.length - 1];
      if (bFirst?.type === 'M' && Array.isArray(bFirst.to) && Array.isArray(bLast?.to)) {
        const gap = Math.hypot(bFirst.to[0] - bLast.to[0], bFirst.to[1] - bLast.to[1]);
        if (gap > 1e-4 && gap <= 0.6) {
          c.beziersMm.push({ type: 'L', to: [bFirst.to[0], bFirst.to[1]] });
          mutated = true;
        }
      }
    }

    keptCuts.push(c);
    if (keptBleeds) keptBleeds.push(oldBleeds[i] || null);
  }

  if (!mutated || keptCuts.length === 0) return contours;

  const out = keptCuts;
  for (const key of Object.keys(contours)) {
    if (!/^\d+$/.test(key)) {
      out[key] = contours[key];
    }
  }
  if (keptBleeds) out.bleedContoursMm = keptBleeds;
  out.validation = validateContoursGeometry(
    keptCuts,
    keptBleeds || [],
    Number(totalWidthMm) > 0 ? Number(totalWidthMm) : 330,
    Number(totalHeightMm) > 0 ? Number(totalHeightMm) : 390,
    { targetBleedMm: Number(targetBleedMm) > 0.05 ? Number(targetBleedMm) : null }
  );
  return out;
}

/**
 * Map the 3 visual contour sliders to tracer parameters cleanly.
 */
export function mapSliderControlsToTracerParams({
  antiAliasPct = 50,
  fidelityPct = 50,
  minAreaMm2 = 1.0,
} = {}) {
  const aa = Math.max(0, Math.min(100, Number(antiAliasPct) || 0));
  const fid = Math.max(0, Math.min(100, Number(fidelityPct) || 0));
  const area = Math.max(0.5, Math.min(50, Number(minAreaMm2) || 1.0));

  const smoothLevel = Math.max(0, Math.min(3, Math.round((aa / 100) * 3)));
  const simplifyMm = Math.round((0.35 - (fid / 100) * 0.30) * 1000) / 1000; // 0.35mm .. 0.05mm
  const cornerAngleDeg = Math.round(115 + (fid / 100) * 35); // 115° .. 150°

  return {
    smoothLevel,
    simplifyMm,
    cornerAngleDeg,
    minAreaMm2: area,
  };
}

/**
 * Extract RGBA pixel buffer from either an HTMLCanvasElement or a Node test buffer `{ width, height, data }`.
 */
function readRgbaBuffer(surface) {
  if (!surface) return null;
  if (typeof surface.getContext === 'function') {
    const w = surface.width | 0;
    const h = surface.height | 0;
    if (w <= 0 || h <= 0) return null;
    const ctx = surface.getContext('2d', { willReadFrequently: true });
    const img = ctx.getImageData(0, 0, w, h);
    return { width: w, height: h, data: new Uint8ClampedArray(img.data), isCanvas: true };
  }
  if (surface.width > 0 && surface.height > 0 && surface.data && surface.data.length >= surface.width * surface.height * 4) {
    return {
      width: surface.width | 0,
      height: surface.height | 0,
      data: new Uint8ClampedArray(surface.data),
      isCanvas: false,
    };
  }
  return null;
}

function writeRgbaBuffer(buf, createCanvasFn) {
  if (buf.isCanvas && typeof document !== 'undefined') {
    const out = createCanvasFn ? createCanvasFn(buf.width, buf.height) : document.createElement('canvas');
    out.width = buf.width;
    out.height = buf.height;
    const ctx = out.getContext('2d');
    const imgData = ctx.createImageData(buf.width, buf.height);
    imgData.data.set(buf.data);
    ctx.putImageData(imgData, 0, 0);
    return out;
  }
  return { width: buf.width, height: buf.height, data: buf.data };
}

function computeChebyshevDist(mask, w, h) {
  const n = w * h;
  const dist = new Uint16Array(n);
  for (let p = 0; p < n; p++) dist[p] = mask[p] ? 60000 : 0;
  for (let x = 0; x < w; x++) {
    if (dist[x]) dist[x] = 1;
    if (dist[(h - 1) * w + x]) dist[(h - 1) * w + x] = 1;
  }
  for (let y = 0; y < h; y++) {
    if (dist[y * w]) dist[y * w] = 1;
    if (dist[y * w + w - 1]) dist[y * w + w - 1] = 1;
  }
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const p = row + x;
      if (!dist[p]) continue;
      const m = Math.min(dist[p - 1], dist[p - w], dist[p - w - 1], dist[p - w + 1]) + 1;
      if (m < dist[p]) dist[p] = m;
    }
  }
  for (let y = h - 2; y >= 1; y--) {
    const row = y * w;
    for (let x = w - 2; x >= 1; x--) {
      const p = row + x;
      if (!dist[p]) continue;
      const m = Math.min(dist[p + 1], dist[p + w], dist[p + w - 1], dist[p + w + 1]) + 1;
      if (m < dist[p]) dist[p] = m;
    }
  }
  return dist;
}

function floodFillExteriorBg(mask, w, h) {
  const n = w * h;
  const ext = new Uint8Array(n);
  const q = new Int32Array(n);
  let head = 0;
  let tail = 0;
  const seed = (x, y) => {
    const p = y * w + x;
    if (!mask[p] && !ext[p]) {
      ext[p] = 1;
      q[tail++] = p;
    }
  };
  for (let x = 0; x < w; x++) {
    seed(x, 0);
    seed(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    seed(0, y);
    seed(w - 1, y);
  }
  while (head < tail) {
    const p = q[head++];
    const x = p % w;
    const y = (p - x) / w;
    if (x > 0 && !mask[p - 1] && !ext[p - 1]) { ext[p - 1] = 1; q[tail++] = p - 1; }
    if (x + 1 < w && !mask[p + 1] && !ext[p + 1]) { ext[p + 1] = 1; q[tail++] = p + 1; }
    if (y > 0 && !mask[p - w] && !ext[p - w]) { ext[p - w] = 1; q[tail++] = p - w; }
    if (y + 1 < h && !mask[p + w] && !ext[p + w]) { ext[p + w] = 1; q[tail++] = p + w; }
  }
  return ext;
}

/**
 * Option 2 Sticker Separator & Trace Sanitizer (invisible tracing copy ONLY — original artwork untouched):
 *  Stage 1 (Pre-Fill Hairline Wire Stripper): Strips 1-2px neutral printed cutline wires that float in white
 *    margins BEFORE fillInteriorHoles(), cleanly ungluing closed touching sticker borders without eroding
 *    pure black text or solid cartoon outlines (Safety Guard 1).
 *  Stage 2 (Bottleneck / Neck-Bridge Watershed Splitter): Splits two large solid stickers touching through
 *    a very narrow corner/shadow bridge while preserving natural single-sticker shapes like lollipops (Safety Guard 2).
 *  Stage 3 (Post-Fill Trash Removal & Satellite Bridging): Erases leftover broken gray wire arcs/dust and
 *    smoothly bridges close detached satellites (stars, hearts, speech bubbles) to their parent sticker (Safety Guard 3).
 *
 * Returns { width, height, data, stats: { preFillWiresStripped, bottlenecksSplit, trashRemoved, mainCount, satellitesMerged } }.
 */
export function sanitizeStickerTraceBuffer(src, { bgTolerance = 26, splitBarrier = null } = {}) {
  if (!src || !src.data || src.width < 16 || src.height < 16) {
    return {
      width: src?.width || 0,
      height: src?.height || 0,
      data: src?.data,
      stats: { preFillWiresStripped: 0, bottlenecksSplit: 0, trashRemoved: 0, mainCount: 0, satellitesMerged: 0 },
    };
  }

  const { width: w, height: h, data } = src;
  const n = w * h;
  const resScale = Math.max(w, h) / 1000;

  // Detect whether image has meaningful transparency
  let transparentSamples = 0;
  let totalSamples = 0;
  const borderSamples = [];
  const stepX = Math.max(1, (w / 24) | 0);
  const stepY = Math.max(1, (h / 24) | 0);
  for (let y = 2; y < h - 2; y += stepY) {
    for (let x = 2; x < w - 2; x += stepX) {
      totalSamples++;
      const i = (y * w + x) * 4;
      if (data[i + 3] < 242) {
        transparentSamples++;
      } else if (x < w * 0.12 || x > w * 0.88 || y < h * 0.12 || y > h * 0.88) {
        borderSamples.push([data[i], data[i + 1], data[i + 2]]);
      }
    }
  }
  const useAlpha = transparentSamples > totalSamples * 0.15;

  let bgR = 255;
  let bgG = 255;
  let bgB = 255;
  if (!useAlpha && borderSamples.length > 0) {
    borderSamples.sort((a, b) => b[0] + b[1] + b[2] - (a[0] + a[1] + a[2]));
    const top = borderSamples[Math.floor(borderSamples.length * 0.15)] || borderSamples[0];
    bgR = top[0];
    bgG = top[1];
    bgB = top[2];
  }
  const bgLum = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;
  const canStripGrayWires = !useAlpha && bgLum >= 220;

  // 1. Build raw foreground mask matching bleedContourEngine.js
  const fg = new Uint8Array(n);
  const tolSum = bgTolerance * 2;
  let coloredPx = 0;
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    if (data[i + 3] < 28) continue;
    if (useAlpha) {
      fg[p] = 1;
      if (Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) >= 30) coloredPx++;
    } else {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const d = Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB);
      if (d > tolSum) {
        fg[p] = 1;
        if (Math.max(r, g, b) - Math.min(r, g, b) >= 30) coloredPx++;
      }
    }
  }

  // Stage 1: Pre-Fill Outer Hairline Die-Line Stripping (Safety Guard 1 protects monochrome thin text/logos)
  let preFillWiresStripped = 0;
  if (canStripGrayWires) {
    const distRaw = computeChebyshevDist(fg, w, h);
    const thickThresh = Math.max(4, Math.ceil(resScale * 4));
    let thickCorePx = 0;
    for (let p = 0; p < n; p++) {
      if (distRaw[p] >= thickThresh) thickCorePx++;
    }
    const hasSolidStickerBodies = thickCorePx >= n * 0.015 || coloredPx >= n * 0.015;

    if (hasSolidStickerBodies) {
      const wireMaxD = Math.max(2, Math.min(4, Math.round(resScale * 1.9)));
      const isThinNeutral = new Uint8Array(n);
      for (let p = 0; p < n; p++) {
        if (!fg[p] || distRaw[p] >= wireMaxD) continue;
        const i = p * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        if (Math.max(r, g, b) - Math.min(r, g, b) < 35) {
          isThinNeutral[p] = 1;
        }
      }

      const extRaw = floodFillExteriorBg(fg, w, h);
      const wireCandidate = new Uint8Array(n);
      const checkRad = Math.max(2, Math.min(3, Math.ceil(resScale * 1.8)));
      for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        for (let x = 1; x < w - 1; x++) {
          const p = row + x;
          if (!isThinNeutral[p]) continue;
          let nearSolidOrColor = false;
          for (let dy = -checkRad; dy <= checkRad && !nearSolidOrColor; dy++) {
            const ny = y + dy;
            if (ny < 0 || ny >= h) continue;
            const nrow = ny * w;
            for (let dx = -checkRad; dx <= checkRad; dx++) {
              const nx = x + dx;
              if (nx < 0 || nx >= w) continue;
              const np = nrow + nx;
              if (!fg[np]) continue;
              if (distRaw[np] >= wireMaxD + 1) {
                nearSolidOrColor = true;
                break;
              }
              const ni = np * 4;
              if (Math.max(data[ni], data[ni + 1], data[ni + 2]) - Math.min(data[ni], data[ni + 1], data[ni + 2]) >= 38) {
                nearSolidOrColor = true;
                break;
              }
            }
          }
          if (!nearSolidOrColor) {
            wireCandidate[p] = 1;
          }
        }
      }

      const wVis = new Uint8Array(n);
      const wStack = [];
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const p0 = y * w + x;
          if (!wireCandidate[p0] || wVis[p0]) continue;
          wVis[p0] = 1;
          wStack.length = 0;
          wStack.push(p0);
          const wPixels = [];
          let touchesExt = false;
          let wMinX = x, wMaxX = x, wMinY = y, wMaxY = y;
          let wLumSum = 0;
          while (wStack.length > 0) {
            const p = wStack.pop();
            wPixels.push(p);
            const cx = p % w;
            const cy = (p - cx) / w;
            if (cx < wMinX) wMinX = cx;
            if (cx > wMaxX) wMaxX = cx;
            if (cy < wMinY) wMinY = cy;
            if (cy > wMaxY) wMaxY = cy;
            const pi = p * 4;
            wLumSum += 0.299 * data[pi] + 0.587 * data[pi + 1] + 0.114 * data[pi + 2];
            for (let dy = -1; dy <= 1; dy++) {
              const ny = cy + dy;
              if (ny < 0 || ny >= h) continue;
              const nrow = ny * w;
              for (let dx = -1; dx <= 1; dx++) {
                if (!dx && !dy) continue;
                const nx = cx + dx;
                if (nx < 0 || nx >= w) continue;
                const np = nrow + nx;
                if (extRaw[np]) touchesExt = true;
                if (wireCandidate[np] && !wVis[np]) {
                  wVis[np] = 1;
                  wStack.push(np);
                }
              }
            }
          }
          if (!touchesExt || wPixels.length < 12) continue;

          // Distinguish printed cutline wires from standalone black ink signatures / calligraphy / icons:
          // - Light/medium gray wires (wAvgLum >= 122) are printed die-line fragments (e.g. Sheet 1).
          // - Darker wires (wAvgLum < 122, e.g. Sheet 2 closed dark cutlines) MUST actually enclose
          //   a substantial solid/colored sticker body inside their bounding box; standalone black signatures
          //   in empty white space enclose ~0 solid/colored pixels and are 100% preserved!
          const wAvgLum = wLumSum / wPixels.length;
          let isPrintedCutWire = wAvgLum >= 122;
          if (!isPrintedCutWire) {
            let enclosedBodyPx = 0;
            const needBodyPx = Math.max(800, Math.round(wPixels.length * 1.4));
            const stepScan = Math.max(1, Math.floor(Math.min(wMaxX - wMinX + 1, wMaxY - wMinY + 1) / 90));
            const scaleArea = stepScan * stepScan;
            for (let sy = wMinY; sy <= wMaxY && enclosedBodyPx < needBodyPx; sy += stepScan) {
              const srow = sy * w;
              for (let sx = wMinX; sx <= wMaxX; sx += stepScan) {
                const sp = srow + sx;
                if (!fg[sp] || wireCandidate[sp]) continue;
                if (distRaw[sp] >= wireMaxD + 2) {
                  enclosedBodyPx += scaleArea;
                } else {
                  const si = sp * 4;
                  if (Math.max(data[si], data[si + 1], data[si + 2]) - Math.min(data[si], data[si + 1], data[si + 2]) >= 35) {
                    enclosedBodyPx += scaleArea;
                  }
                }
              }
            }
            isPrintedCutWire = enclosedBodyPx >= needBodyPx;
          }

          if (isPrintedCutWire) {
            preFillWiresStripped++;
            const hRad = Math.max(1, Math.min(2, Math.ceil(resScale)));
            for (let k = 0; k < wPixels.length; k++) {
              const p = wPixels[k];
              fg[p] = 0;
              const i = p * 4;
              data[i] = bgR;
              data[i + 1] = bgG;
              data[i + 2] = bgB;
              data[i + 3] = 255;
              const cx = p % w;
              const cy = (p - cx) / w;
              for (let dy = -hRad; dy <= hRad; dy++) {
                const ny = cy + dy;
                if (ny < 0 || ny >= h) continue;
                const nrow = ny * w;
                for (let dx = -hRad; dx <= hRad; dx++) {
                  const nx = cx + dx;
                  if (nx < 0 || nx >= w) continue;
                  const np = nrow + nx;
                  if (!isThinNeutral[np] && fg[np]) continue;
                  const ni = np * 4;
                  const nr = data[ni], ng = data[ni + 1], nb = data[ni + 2];
                  if (Math.max(nr, ng, nb) - Math.min(nr, ng, nb) <= 28 && 0.299 * nr + 0.587 * ng + 0.114 * nb >= 145) {
                    fg[np] = 0;
                    data[ni] = bgR;
                    data[ni + 1] = bgG;
                    data[ni + 2] = bgB;
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  // 2. Fill internal holes (4-connected exterior flood fill) so white faces/bellies stay solid
  const ext = floodFillExteriorBg(fg, w, h);
  const filled = new Uint8Array(n);
  for (let p = 0; p < n; p++) filled[p] = ext[p] ? 0 : 1;

  // 3. 2-pass Chebyshev distance to background on filled blobs
  let dist = computeChebyshevDist(filled, w, h);

  // Stage 2: Bottleneck / Narrow-Bridge Watershed Splitter (Safety Guard 2 protects natural single shapes like lollipops)
  let bottlenecksSplit = 0;
  {
    const vis2 = new Uint8Array(n);
    const st2 = [];
    const blobList = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p0 = y * w + x;
        if (!filled[p0] || vis2[p0]) continue;
        vis2[p0] = 1;
        st2.length = 0;
        st2.push(p0);
        const pixels = [];
        let maxT = 0;
        while (st2.length > 0) {
          const p = st2.pop();
          pixels.push(p);
          if (dist[p] > maxT) maxT = dist[p];
          const cx = p % w;
          const cy = (p - cx) / w;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = cy + dy;
            if (ny < 0 || ny >= h) continue;
            const nrow = ny * w;
            for (let dx = -1; dx <= 1; dx++) {
              if (!dx && !dy) continue;
              const nx = cx + dx;
              if (nx < 0 || nx >= w) continue;
              const np = nrow + nx;
              if (filled[np] && !vis2[np]) {
                vis2[np] = 1;
                st2.push(np);
              }
            }
          }
        }
        if (pixels.length >= 2000 && maxT >= Math.max(18, Math.round(18 * resScale))) {
          blobList.push({ pixels, maxT });
        }
      }
    }

    for (const blob of blobList) {
      const neckCutR = Math.max(4, Math.min(9, Math.round(blob.maxT * 0.09)));
      const inBlob = new Uint8Array(n);
      for (let k = 0; k < blob.pixels.length; k++) inBlob[blob.pixels[k]] = 1;

      const coreVis = new Uint8Array(n);
      const coreStack = [];
      const bigCores = [];
      for (let k = 0; k < blob.pixels.length; k++) {
        const p0 = blob.pixels[k];
        if (dist[p0] <= neckCutR || coreVis[p0]) continue;
        coreVis[p0] = 1;
        coreStack.length = 0;
        coreStack.push(p0);
        const cPixels = [];
        let cMaxT = 0;
        while (coreStack.length > 0) {
          const p = coreStack.pop();
          cPixels.push(p);
          if (dist[p] > cMaxT) cMaxT = dist[p];
          const cx = p % w;
          const cy = (p - cx) / w;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = cy + dy;
            if (ny < 0 || ny >= h) continue;
            const nrow = ny * w;
            for (let dx = -1; dx <= 1; dx++) {
              if (!dx && !dy) continue;
              const nx = cx + dx;
              if (nx < 0 || nx >= w) continue;
              const np = nrow + nx;
              if (inBlob[np] && dist[np] > neckCutR && !coreVis[np]) {
                coreVis[np] = 1;
                coreStack.push(np);
              }
            }
          }
        }
        if (cPixels.length >= blob.pixels.length * 0.14 && cMaxT >= blob.maxT * 0.48) {
          bigCores.push(cPixels);
        }
      }

      if (bigCores.length >= 2) {
        const label = new Int16Array(n);
        const bfsQ = new Int32Array(blob.pixels.length + 16);
        let qh = 0;
        let qt = 0;
        for (let ci = 0; ci < bigCores.length; ci++) {
          const id = ci + 1;
          const arr = bigCores[ci];
          for (let k = 0; k < arr.length; k++) {
            const p = arr[k];
            label[p] = id;
            bfsQ[qt++] = p;
          }
        }
        while (qh < qt) {
          const p = bfsQ[qh++];
          const curLab = label[p];
          const cx = p % w;
          const cy = (p - cx) / w;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = cy + dy;
            if (ny < 0 || ny >= h) continue;
            const nrow = ny * w;
            for (let dx = -1; dx <= 1; dx++) {
              if (!dx && !dy) continue;
              const nx = cx + dx;
              if (nx < 0 || nx >= w) continue;
              const np = nrow + nx;
              if (inBlob[np] && label[np] === 0) {
                label[np] = curLab;
                bfsQ[qt++] = np;
              }
            }
          }
        }

        const seamCut = [];
        for (let k = 0; k < blob.pixels.length; k++) {
          const p = blob.pixels[k];
          if (dist[p] > neckCutR + 2) continue;
          const myLab = label[p];
          if (myLab <= 0) continue;
          const cx = p % w;
          const cy = (p - cx) / w;
          let touchesOther = false;
          for (let dy = -1; dy <= 1 && !touchesOther; dy++) {
            const ny = cy + dy;
            if (ny < 0 || ny >= h) continue;
            const nrow = ny * w;
            for (let dx = -1; dx <= 1; dx++) {
              const nx = cx + dx;
              if (nx < 0 || nx >= w) continue;
              const nl = label[nrow + nx];
              if (nl > 0 && nl !== myLab) {
                touchesOther = true;
                break;
              }
            }
          }
          if (touchesOther) seamCut.push(p);
        }

        if (seamCut.length > 0 && seamCut.length <= Math.max(80, Math.round(blob.maxT * 3))) {
          bottlenecksSplit += bigCores.length - 1;
          for (let k = 0; k < seamCut.length; k++) {
            const p = seamCut[k];
            const cx = p % w;
            const cy = (p - cx) / w;
            for (let dy = -1; dy <= 1; dy++) {
              const ny = cy + dy;
              if (ny < 0 || ny >= h) continue;
              const nrow = ny * w;
              for (let dx = -1; dx <= 1; dx++) {
                const nx = cx + dx;
                if (nx < 0 || nx >= w) continue;
                const np = nrow + nx;
                filled[np] = 0;
                fg[np] = 0;
                const ni = np * 4;
                data[ni] = bgR;
                data[ni + 1] = bgG;
                data[ni + 2] = bgB;
                data[ni + 3] = useAlpha ? 0 : 255;
              }
            }
          }
        }
      }
    }
    if (bottlenecksSplit > 0) {
      dist = computeChebyshevDist(filled, w, h);
    }
  }

  // 4. 8-connected components with thickness & color statistics
  const vis = new Uint8Array(n);
  const comps = [];
  const stack = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p0 = y * w + x;
      if (!filled[p0] || vis[p0]) continue;
      vis[p0] = 1;
      stack.length = 0;
      stack.push(p0);
      const pixels = [];
      const boundary = [];
      let minX = x, maxX = x, minY = y, maxY = y;
      let maxT = 0, sumSat = 0, sumLum = 0, fgCnt = 0;
      while (stack.length > 0) {
        const p = stack.pop();
        const cx = p % w;
        const cy = (p - cx) / w;
        pixels.push(p);
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        if (dist[p] > maxT) maxT = dist[p];
        if (dist[p] === 1) boundary.push([cx, cy]);
        if (fg[p]) {
          fgCnt++;
          const i = p * 4;
          const r = data[i], g = data[i + 1], b = data[i + 2];
          sumSat += Math.max(r, g, b) - Math.min(r, g, b);
          sumLum += 0.299 * r + 0.587 * g + 0.114 * b;
        }
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= h) continue;
          const nrow = ny * w;
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= w) continue;
            const np = nrow + nx;
            if (filled[np] && !vis[np]) {
              vis[np] = 1;
              stack.push(np);
            }
          }
        }
      }
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      comps.push({
        pixels,
        boundary,
        cnt: pixels.length,
        minX,
        maxX,
        minY,
        maxY,
        bw,
        bh,
        maxT,
        fillRatio: pixels.length / Math.max(1, bw * bh),
        avgSat: sumSat / Math.max(1, fgCnt),
        avgLum: sumLum / Math.max(1, fgCnt),
      });
    }
  }

  if (comps.length <= 1) {
    return { width: w, height: h, data, stats: { preFillWiresStripped, bottlenecksSplit, trashRemoved: 0, mainCount: comps.length, satellitesMerged: 0 } };
  }

  comps.sort((a, b) => b.cnt - a.cnt);
  const largest = comps[0].cnt;
  const maxMainT = comps[0].maxT || 1;
  if (largest < Math.max(200, Math.round(180 * resScale * resScale))) {
    return { width: w, height: h, data, stats: { preFillWiresStripped, bottlenecksSplit, trashRemoved: 0, mainCount: comps.length, satellitesMerged: 0 } };
  }

  // Resolution-invariant thresholds (identical behavior at 724x1024, 1054x1491, 2480x3508, etc.)
  const wireMaxT = Math.max(4, Math.min(18, Math.ceil(resScale * 4.5), Math.floor(maxMainT * 0.10)));
  const wrapWireMaxT = Math.max(wireMaxT, Math.min(22, Math.floor(maxMainT * 0.12)));
  const microSpeckMaxPx = Math.max(24, Math.round(28 * resScale * resScale));
  const microSpeckMaxT = Math.max(2, Math.ceil(resScale * 2.2));
  const haloRad = Math.max(1, Math.min(4, Math.ceil(resScale * 1.4)));

  const thickMains = comps.filter((c) => c.cnt >= largest * 0.12 && c.maxT >= Math.max(10, Math.round(maxMainT * 0.22)));
  const overlapsAnyMain = (c) => {
    for (let i = 0; i < thickMains.length; i++) {
      const m = thickMains[i];
      if (c.minX < m.maxX && c.maxX > m.minX && c.minY < m.maxY && c.maxY > m.minY) return true;
    }
    return false;
  };

  // 5. Pass 1: Erase broken thin printed gray cutline arcs & micro specks (scale-invariant)
  const trash = [];
  const kept = [];
  for (const c of comps) {
    const isMainBody = thickMains.includes(c);
    const isThinGrayWire =
      !isMainBody &&
      canStripGrayWires &&
      c.maxT <= wireMaxT &&
      c.avgSat <= 26 &&
      c.avgLum >= 118 &&
      c.fillRatio < 0.42 &&
      c.cnt < largest * 0.16;
    const isWrappingGrayArc =
      !isMainBody &&
      canStripGrayWires &&
      c.maxT <= wrapWireMaxT &&
      c.avgSat <= 32 &&
      c.avgLum >= 105 &&
      c.fillRatio < 0.22 &&
      c.cnt < largest * 0.18 &&
      overlapsAnyMain(c);
    const isMicroSpeck = !isMainBody && c.cnt < microSpeckMaxPx && c.maxT <= microSpeckMaxT;
    const isLightGrayDust =
      !isMainBody && canStripGrayWires && c.avgSat <= 18 && c.avgLum >= 170 && c.cnt < largest * 0.004;
    if (isThinGrayWire || isWrappingGrayArc || isMicroSpeck || isLightGrayDust) {
      trash.push(c);
    } else {
      kept.push(c);
    }
  }

  for (const c of trash) {
    for (let k = 0; k < c.pixels.length; k++) {
      const p = c.pixels[k];
      const i = p * 4;
      data[i] = bgR;
      data[i + 1] = bgG;
      data[i + 2] = bgB;
      data[i + 3] = useAlpha ? 0 : 255;
      // Also clear neutral light-gray anti-alias halo directly adjacent to erased wire
      if (canStripGrayWires) {
        const cx = p % w;
        const cy = (p - cx) / w;
        for (let dy = -haloRad; dy <= haloRad; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= h) continue;
          const nrow = ny * w;
          for (let dx = -haloRad; dx <= haloRad; dx++) {
            if (!dx && !dy) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= w) continue;
            const np = nrow + nx;
            if (filled[np]) continue;
            const ni = np * 4;
            const nr = data[ni], ng = data[ni + 1], nb = data[ni + 2];
            if (Math.max(nr, ng, nb) - Math.min(nr, ng, nb) <= 28 && 0.299 * nr + 0.587 * ng + 0.114 * nb >= 160) {
              data[ni] = bgR;
              data[ni + 1] = bgG;
              data[ni + 2] = bgB;
            }
          }
        }
      }
    }
  }

  // 6. Pass 2: Smoothly bridge close detached satellite details (stars, hearts, speech bubbles, sparks)
  // to their unambiguous parent sticker on the tracing copy ONLY.
  const mains = kept.filter((c) => c.cnt >= largest * 0.14 && c.maxT >= Math.max(8, Math.round(8 * resScale)));
  const sats = kept.filter((c) => !mains.includes(c));
  let satellitesMerged = 0;

  if (mains.length >= 1 && sats.length > 0) {
    const samplePts = (arr, maxN) => {
      if (arr.length <= maxN) return arr;
      const step = arr.length / maxN;
      const out = [];
      for (let i = 0; i < maxN; i++) out.push(arr[Math.floor(i * step)]);
      return out;
    };

    const paintDisk = (px, py, rad) => {
      const r2 = rad * rad;
      for (let dy = -rad; dy <= rad; dy++) {
        const ny = py + dy;
        if (ny < 0 || ny >= h) continue;
        const nrow = ny * w;
        for (let dx = -rad; dx <= rad; dx++) {
          if (dx * dx + dy * dy > r2) continue;
          const nx = px + dx;
          if (nx < 0 || nx >= w) continue;
          const i = (nrow + nx) * 4;
          data[i] = 40;
          data[i + 1] = 40;
          data[i + 2] = 40;
          data[i + 3] = 255;
        }
      }
    };

    const segmentHitsSplitBarrier = (a, b) => {
      if (!splitBarrier || splitBarrier.length !== n) return false;
      const distAB = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.max(2, Math.ceil(distAB * 2));
      for (let t = 0; t <= steps; t++) {
        const u = t / steps;
        const cx = Math.round(a[0] + (b[0] - a[0]) * u);
        const cy = Math.round(a[1] + (b[1] - a[1]) * u);
        for (let dy = -2; dy <= 2; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= h) continue;
          const row = ny * w;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = cx + dx;
            if (nx >= 0 && nx < w && splitBarrier[row + nx]) return true;
          }
        }
      }
      return false;
    };

    const paintCapsule = (a, b, rad) => {
      if (segmentHitsSplitBarrier(a, b)) return;
      const distAB = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.max(1, Math.ceil(distAB * 1.5));
      for (let t = 0; t <= steps; t++) {
        const u = t / steps;
        paintDisk(Math.round(a[0] + (b[0] - a[0]) * u), Math.round(a[1] + (b[1] - a[1]) * u), rad);
      }
    };

    // 6A. Peer Clustering for Monochrome Black Ink Text / Logos (e.g. `HH` + `HIEUTHUHAI`, `HIEU/THU/HAI`, signature strokes):
    // Group nearby dark monochrome letters/strokes with EACH OTHER so multi-letter word stickers become 1 clean sticker
    // instead of fragmenting or getting swallowed into an adjacent photo portrait.
    const monoInk = sats.filter((c) => c.avgSat <= 10 && c.avgLum <= 92);
    const monoClustered = new Set();
    if (monoInk.length >= 2) {
      const monoBounds = monoInk.map((c) => samplePts(c.boundary, 160));
      const peerMaxGap = Math.max(10, Math.round(13 * resScale));
      for (let i = 0; i < monoInk.length; i++) {
        for (let j = i + 1; j < monoInk.length; j++) {
          const ci = monoInk[i], cj = monoInk[j];
          const bdx = Math.max(0, ci.minX - cj.maxX, cj.minX - ci.maxX);
          const bdy = Math.max(0, ci.minY - cj.maxY, cj.minY - ci.maxY);
          if (Math.hypot(bdx, bdy) > peerMaxGap + 2) continue;

          let md = Infinity;
          let pair = null;
          const bi = monoBounds[i], bj = monoBounds[j];
          for (let a = 0; a < bi.length; a++) {
            for (let b = 0; b < bj.length; b++) {
              const d = Math.hypot(bi[a][0] - bj[b][0], bi[a][1] - bj[b][1]);
              if (d < md) {
                md = d;
                pair = [bi[a], bj[b]];
              }
            }
          }
          if (pair && md <= peerMaxGap) {
            paintCapsule(pair[0], pair[1], Math.max(2, Math.ceil(2.5 * resScale)));
            monoClustered.add(ci);
            monoClustered.add(cj);
          }
        }
      }
    }

    const mainBounds = mains.map((m) => samplePts(m.boundary, 700));

    for (const s of sats) {
      const isDarkMonochrome = s.avgSat <= 10 && s.avgLum <= 92;

      const sb = samplePts(s.boundary, 180);
      let bestIdx = -1;
      let bestD = Infinity;
      let secondD = Infinity;
      let bestPair = null;

      for (let mi = 0; mi < mains.length; mi++) {
        const m = mains[mi];
        const bdx = Math.max(0, m.minX - s.maxX, s.minX - m.maxX);
        const bdy = Math.max(0, m.minY - s.maxY, s.minY - m.maxY);
        const bdist = Math.hypot(bdx, bdy);
        if (bdist > secondD + Math.ceil(6 * resScale)) continue;

        let md = Infinity;
        let mp = null;
        const mb = mainBounds[mi];
        for (let ai = 0; ai < sb.length; ai++) {
          const a = sb[ai];
          for (let bi = 0; bi < mb.length; bi++) {
            const b = mb[bi];
            const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
            if (d < md) {
              md = d;
              mp = [a, b];
            }
          }
        }
        if (md < bestD) {
          secondD = bestD;
          bestD = md;
          bestIdx = mi;
          bestPair = mp;
        } else if (md < secondD) {
          secondD = md;
        }
      }

      if (bestIdx < 0 || !bestPair) continue;
      const parent = mains[bestIdx];
      const padIn = Math.round(4 * resScale);
      const isInsideParentBox =
        s.cnt <= parent.cnt * 0.04 &&
        s.minX >= parent.minX - padIn &&
        s.maxX <= parent.maxX + padIn &&
        s.minY >= parent.minY - padIn &&
        s.maxY <= parent.maxY + padIn;

      if (!isInsideParentBox && monoClustered.has(s)) continue;

      if (isDarkMonochrome && !isInsideParentBox) {
        const isTinyComicTick =
          (s.cnt <= parent.cnt * 0.015 &&
            Math.max(s.bw, s.bh) <= Math.round(32 * resScale) &&
            bestD <= Math.round(10 * resScale)) ||
          (s.cnt <= parent.cnt * 0.025 &&
            Math.max(s.bw, s.bh) <= Math.round(58 * resScale) &&
            bestD <= Math.max(4, Math.round(5.5 * resScale)));
        if (!isTinyComicTick) continue;
      }

      const maxGap = Math.max(Math.round(16 * resScale), Math.min(parent.bw, parent.bh) * 0.13);
      const isSmallEnough =
        s.cnt <= parent.cnt * 0.16 &&
        s.maxT <= parent.maxT * 0.48 &&
        s.bw <= parent.bw * 0.35 &&
        s.bh <= parent.bh * 0.35;
      const isUnambiguouslyCloser = mains.length < 2 || bestD <= secondD * 0.68 || bestD <= Math.round(13 * resScale);

      if (isSmallEnough && bestD <= maxGap && isUnambiguouslyCloser) {
        satellitesMerged++;
        // Collect facing boundary pairs near the shortest gap to build a smooth waist (not a thin pin)
        const mb = mainBounds[bestIdx];
        const nearPairs = [];
        const nearLim = bestD + Math.max(Math.round(6 * resScale), Math.min(Math.round(14 * resScale), Math.min(s.bw, s.bh) * 0.25));
        for (let ai = 0; ai < sb.length; ai++) {
          const a = sb[ai];
          let md = Infinity;
          let bp = null;
          for (let bi = 0; bi < mb.length; bi++) {
            const b = mb[bi];
            const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
            if (d < md) {
              md = d;
              bp = b;
            }
          }
          if (bp && md <= nearLim) nearPairs.push([a, bp]);
        }

        const rad = Math.max(Math.ceil(2 * resScale), Math.min(Math.ceil(5 * resScale), Math.round(Math.min(s.bw, s.bh) * 0.14)));
        paintCapsule(bestPair[0], bestPair[1], rad);
        // Also bridge up to 4 evenly spaced facing pairs so wide satellites (e.g. speech bubble) get a smooth die-cut neck
        if (nearPairs.length >= 2) {
          const stride = Math.max(1, Math.floor(nearPairs.length / 4));
          for (let k = 0; k < nearPairs.length; k += stride) {
            paintCapsule(nearPairs[k][0], nearPairs[k][1], Math.max(Math.ceil(2 * resScale), rad - 1));
          }
        }
      }
    }
  }

  return {
    width: w,
    height: h,
    data,
    stats: { preFillWiresStripped, bottlenecksSplit, trashRemoved: trash.length, mainCount: mains.length, satellitesMerged },
  };
}

/**
 * Non-destructive preprocessing copy for contour tracing ONLY.
 * Original renderedCanvas artwork is NEVER mutated or deformed.
 *
 * - shadowRemovalMode === 'auto': strips soft drop shadows / low-alpha grey fringes
 * - forcePngAlpha === true: strictly respects transparent PNG alpha channel
 * - cleanPrintedOutlines === true: removes broken 1-3px printed gray cutlines & bridges detached satellites
 * - manualMaskCanvas:
 *     Red stroke (R > 128 && G < 80)   -> erase/exclude ("Xóa bóng")
 *     Green stroke (G > 128 && R < 80) -> force-include ("Giữ lại")
 */
export function preprocessCanvasForTracing(
  canvas,
  {
    shadowRemovalMode = 'keep',
    forcePngAlpha = false,
    manualMaskCanvas = null,
    whiteThreshold = 255,
    cleanPrintedOutlines = false,
  } = {}
) {
  const src = readRgbaBuffer(canvas);
  if (!src) return canvas;

  const safeWhiteThresh = Number.isFinite(Number(whiteThreshold))
    ? Math.max(180, Math.min(255, Math.round(Number(whiteThreshold))))
    : 255;
  const needsWhiteRemoval = safeWhiteThresh < 255;
  const needsShadow = shadowRemovalMode === 'auto';
  const needsAlpha = Boolean(forcePngAlpha);
  const needsCleanOutlines = Boolean(cleanPrintedOutlines);
  const maskBuf = manualMaskCanvas ? readRgbaBuffer(manualMaskCanvas) : null;

  if (!needsShadow && !needsAlpha && !maskBuf && !needsWhiteRemoval && !needsCleanOutlines) {
    // Still return a clean copy if buffer-based, or original canvas when zero transforms requested
    return canvas;
  }

  const { width, height, data } = src;
  const totalPx = width * height;

  // Detect whether image actually has meaningful transparency
  let hasTransparency = false;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 245) {
      hasTransparency = true;
      break;
    }
  }

  // GAP-5b: Exterior-seeded 4-connected BFS flood-fill for manual whiteThreshold (< 255).
  // Seeded ONLY from the 4 image edges and traversable through exterior transparent pixels (a < 16)
  // plus background-connected near-white pixels (r,g,b >= safeWhiteThresh) — preserving 100% of
  // enclosed interior white fur/faces/chins/text (Panda, Cat, Corgi)!
  let exteriorWhiteKnockout = null;
  if (needsWhiteRemoval && width > 0 && height > 0) {
    const visited = new Uint8Array(totalPx);
    const queue = new Int32Array(totalPx);
    let qHead = 0;
    let qTail = 0;

    const canTraverseExterior = (pxIdx) => {
      const i4 = pxIdx * 4;
      if (data[i4 + 3] < 16) return true;
      return (
        data[i4] >= safeWhiteThresh &&
        data[i4 + 1] >= safeWhiteThresh &&
        data[i4 + 2] >= safeWhiteThresh
      );
    };

    const trySeed = (pxIdx) => {
      if (!visited[pxIdx] && canTraverseExterior(pxIdx)) {
        visited[pxIdx] = 1;
        queue[qTail++] = pxIdx;
      }
    };

    for (let x = 0; x < width; x++) {
      trySeed(x);
      if (height > 1) trySeed((height - 1) * width + x);
    }
    for (let y = 1; y < height - 1; y++) {
      trySeed(y * width);
      if (width > 1) trySeed(y * width + (width - 1));
    }

    while (qHead < qTail) {
      const cur = queue[qHead++];
      const x = cur % width;
      const y = (cur - x) / width;
      if (x > 0) {
        const np = cur - 1;
        if (!visited[np] && canTraverseExterior(np)) {
          visited[np] = 1;
          queue[qTail++] = np;
        }
      }
      if (x + 1 < width) {
        const np = cur + 1;
        if (!visited[np] && canTraverseExterior(np)) {
          visited[np] = 1;
          queue[qTail++] = np;
        }
      }
      if (y > 0) {
        const np = cur - width;
        if (!visited[np] && canTraverseExterior(np)) {
          visited[np] = 1;
          queue[qTail++] = np;
        }
      }
      if (y + 1 < height) {
        const np = cur + width;
        if (!visited[np] && canTraverseExterior(np)) {
          visited[np] = 1;
          queue[qTail++] = np;
        }
      }
    }
    exteriorWhiteKnockout = visited;
  }

  for (let p = 0; p < totalPx; p++) {
    const idx = p * 4;
    let r = data[idx];
    let g = data[idx + 1];
    let b = data[idx + 2];
    let a = data[idx + 3];

    if (exteriorWhiteKnockout && exteriorWhiteKnockout[p] && a > 0) {
      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = hasTransparency ? 0 : 255;
      r = 255; g = 255; b = 255; a = hasTransparency ? 0 : 255;
    }

    // GAP-5a: Preserve continuous sub-pixel anti-aliased alpha a ∈ [8..255] untouched
    // (NEVER clamp a >= 24 -> 255!) so sub-pixel Marching Squares keeps 0.01mm smoothness!
    if (needsAlpha && hasTransparency) {
      if (a < 8) {
        data[idx] = 255;
        data[idx + 1] = 255;
        data[idx + 2] = 255;
        data[idx + 3] = 0;
        r = 255; g = 255; b = 255; a = 0;
      } else if (r > 245 && g > 245 && b > 245 && a >= 200) {
        // Keep fully opaque interior white pixels visible to RGB-based fallback tracers without altering alpha `a`
        data[idx] = 232;
        data[idx + 1] = 232;
        data[idx + 2] = 232;
        r = 232; g = 232; b = 232;
      }
    }

    if (needsShadow && a > 0) {
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC - minC;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;

      if (hasTransparency) {
        // Semi-transparent soft drop shadow or grey halo around sticker
        const isSoftAlphaShadow = a < 175 || (a < 225 && sat < 26 && lum < 170);
        if (isSoftAlphaShadow) {
          data[idx] = 255;
          data[idx + 1] = 255;
          data[idx + 2] = 255;
          data[idx + 3] = 0;
          a = 0;
        }
      } else {
        // Opaque white-background soft grey drop shadow (neutral low-chroma grey near white)
        const isLightGreyShadow = sat < 20 && lum >= 182 && lum <= 248;
        if (isLightGreyShadow) {
          data[idx] = 255;
          data[idx + 1] = 255;
          data[idx + 2] = 255;
          data[idx + 3] = 255;
        }
      }
    }

    if (maskBuf && maskBuf.width === width && maskBuf.height === height) {
      const mr = maskBuf.data[idx];
      const mg = maskBuf.data[idx + 1];
      const mb = maskBuf.data[idx + 2];
      const ma = maskBuf.data[idx + 3];
      if (ma > 32) {
        if ((mr > 128 && mg < 80) || (mb > 150 && mr < 80 && mg < 140)) {
          // Erase ("Xóa bóng" red) or Split Knife ("Tách tem" blue) -> exclude from contour
          data[idx] = 255;
          data[idx + 1] = 255;
          data[idx + 2] = 255;
          data[idx + 3] = hasTransparency || needsAlpha ? 0 : 255;
        } else if (mg > 128 && mr < 80) {
          // Keep / Giữ lại -> force solid foreground on tracing copy only
          data[idx] = Math.min(r, 40);
          data[idx + 1] = Math.min(g, 40);
          data[idx + 2] = Math.min(b, 40);
          data[idx + 3] = 255;
        }
      }
    }
  }

  const reapplyManualSplitMask = (targetBuf) => {
    if (!maskBuf || !targetBuf || !targetBuf.data) return;
    const tw = targetBuf.width;
    const th = targetBuf.height;
    const sx = maskBuf.width / Math.max(1, tw);
    const sy = maskBuf.height / Math.max(1, th);
    for (let ty = 0; ty < th; ty++) {
      const my = Math.min(maskBuf.height - 1, Math.round(ty * sy));
      const mRow = my * maskBuf.width;
      const tRow = ty * tw;
      for (let tx = 0; tx < tw; tx++) {
        const mx = Math.min(maskBuf.width - 1, Math.round(tx * sx));
        const mi = (mRow + mx) * 4;
        const ma = maskBuf.data[mi + 3];
        if (ma > 32 && maskBuf.data[mi + 2] > 150 && maskBuf.data[mi] < 80 && maskBuf.data[mi + 1] < 140) {
          const ti = (tRow + tx) * 4;
          targetBuf.data[ti] = 255;
          targetBuf.data[ti + 1] = 255;
          targetBuf.data[ti + 2] = 255;
          targetBuf.data[ti + 3] = hasTransparency ? 0 : 255;
        }
      }
    }
  };

  const buildSplitBarrierForBuf = (targetBuf) => {
    if (!maskBuf || !targetBuf || !targetBuf.data) return null;
    const tw = targetBuf.width;
    const th = targetBuf.height;
    const sx = maskBuf.width / Math.max(1, tw);
    const sy = maskBuf.height / Math.max(1, th);
    const barrier = new Uint8Array(tw * th);
    let count = 0;
    for (let ty = 0; ty < th; ty++) {
      const my = Math.min(maskBuf.height - 1, Math.round(ty * sy));
      const mRow = my * maskBuf.width;
      const tRow = ty * tw;
      for (let tx = 0; tx < tw; tx++) {
        const mx = Math.min(maskBuf.width - 1, Math.round(tx * sx));
        const mi = (mRow + mx) * 4;
        const ma = maskBuf.data[mi + 3];
        if (ma > 32 && maskBuf.data[mi + 2] > 150 && maskBuf.data[mi] < 80 && maskBuf.data[mi + 1] < 140) {
          barrier[tRow + tx] = 1;
          count++;
        }
      }
    }
    return count > 0 ? barrier : null;
  };

  if (needsCleanOutlines) {
    // Normalize large browser canvases to <= 1280px (matching bleedContourEngine.js maxDim)
    // so thin printed cutlines & satellite bridges behave identically at any DPI and stay ultra-fast.
    if (src.isCanvas && typeof document !== 'undefined' && Math.max(width, height) > 1280) {
      const preCanvas = writeRgbaBuffer(src);
      const scale = 1280 / Math.max(width, height);
      const nw = Math.max(16, Math.round(width * scale));
      const nh = Math.max(16, Math.round(height * scale));
      const scaled = document.createElement('canvas');
      scaled.width = nw;
      scaled.height = nh;
      const sctx = scaled.getContext('2d');
      sctx.drawImage(preCanvas, 0, 0, nw, nh);
      const scaledBuf = readRgbaBuffer(scaled);
      if (scaledBuf) {
        const splitBarrier = buildSplitBarrierForBuf(scaledBuf);
        sanitizeStickerTraceBuffer(scaledBuf, { splitBarrier });
        reapplyManualSplitMask(scaledBuf);
        return writeRgbaBuffer(scaledBuf);
      }
    }
    const splitBarrier = buildSplitBarrierForBuf(src);
    sanitizeStickerTraceBuffer(src, { splitBarrier });
    reapplyManualSplitMask(src);
  }

  return writeRgbaBuffer(src);
}

/**
 * Compute polygon bounding box in mm.
 */
function polyBoundsMm(poly) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const x = poly[i][0];
    const y = poly[i][1];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

function polyAbsAreaMm2(poly) {
  if (!Array.isArray(poly) || poly.length < 3) return 0;
  let s = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    s += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  }
  return Math.abs(s) * 0.5;
}

/**
 * Standard ray-casting point-in-polygon check in mm.
 */
export function pointInPolygonMm(poly, x, y) {
  if (!Array.isArray(poly) || poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect = (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Direct sticker hit-test on canvas in mm coordinates.
 * Prefers exact point-in-polygon (smallest area if nested), with padded bbox fallback.
 */
export function hitTestStickerAtMm(contoursMm, xMm, yMm, toleranceMm = 1.0) {
  if (!Array.isArray(contoursMm) || contoursMm.length === 0) return null;
  if (!Number.isFinite(xMm) || !Number.isFinite(yMm)) return null;

  let bestPolyHit = null;
  let bestBboxHit = null;

  for (let idx = 0; idx < contoursMm.length; idx++) {
    const poly = contoursMm[idx];
    if (!Array.isArray(poly) || poly.length < 3) continue;
    const compIdx = poly?.compIdx ?? idx;
    const b = polyBoundsMm(poly);

    // Quick reject outside padded bbox
    if (
      xMm < b.minX - toleranceMm ||
      xMm > b.maxX + toleranceMm ||
      yMm < b.minY - toleranceMm ||
      yMm > b.maxY + toleranceMm
    ) {
      continue;
    }

    const area = polyAbsAreaMm2(poly);
    if (pointInPolygonMm(poly, xMm, yMm)) {
      if (!bestPolyHit || area < bestPolyHit.area) {
        bestPolyHit = { index: idx, compIdx, hitType: 'polygon', area };
      }
    } else if (
      xMm >= b.minX - toleranceMm &&
      xMm <= b.maxX + toleranceMm &&
      yMm >= b.minY - toleranceMm &&
      yMm <= b.maxY + toleranceMm
    ) {
      const cx = (b.minX + b.maxX) * 0.5;
      const cy = (b.minY + b.maxY) * 0.5;
      const dist = Math.hypot(xMm - cx, yMm - cy);
      if (!bestBboxHit || dist < bestBboxHit.dist) {
        bestBboxHit = { index: idx, compIdx, hitType: 'bbox', dist };
      }
    }
  }

  if (bestPolyHit) {
    return { index: bestPolyHit.index, compIdx: bestPolyHit.compIdx, hitType: 'polygon' };
  }
  if (bestBboxHit) {
    return { index: bestBboxHit.index, compIdx: bestBboxHit.compIdx, hitType: 'bbox' };
  }
  return null;
}

/**
 * Build closed cubic Bézier path commands from a polygon with optional quadratic-fillet curves.
 */
function buildLineBeziersFromPoly(poly) {
  if (!Array.isArray(poly) || poly.length < 3) return [];
  const cmds = [{ type: 'M', to: [poly[0][0], poly[0][1]] }];
  for (let i = 1; i < poly.length; i++) {
    cmds.push({ type: 'L', to: [poly[i][0], poly[i][1]] });
  }
  cmds.push({ type: 'L', to: [poly[0][0], poly[0][1]] });
  return cmds;
}

/**
 * Additive corner rounding (fillet) in mm.
 * When cornerRadiusMm <= 0, returns `poly` untouched (preserving VECTOR_ORIGINAL Bézier 100%).
 */
export function applyCornerRoundingMm(poly, cornerRadiusMm = 0) {
  const r = Number(cornerRadiusMm) || 0;
  if (!(r > 0.01) || !Array.isArray(poly) || poly.length < 3) {
    return poly;
  }

  // Deduplicate closing vertex if duplicated
  const pts = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    if (pts.length > 0) {
      const prev = pts[pts.length - 1];
      if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) < 1e-4) continue;
    }
    pts.push([p[0], p[1]]);
  }
  if (pts.length > 2 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-4) {
    pts.pop();
  }
  if (pts.length < 3) return poly;

  const n = pts.length;
  const outPts = [];
  const beziers = [];
  const SAMPLES = 4;

  for (let i = 0; i < n; i++) {
    const pPrev = pts[(i - 1 + n) % n];
    const pCurr = pts[i];
    const pNext = pts[(i + 1) % n];

    const v1x = pPrev[0] - pCurr[0];
    const v1y = pPrev[1] - pCurr[1];
    const v2x = pNext[0] - pCurr[0];
    const v2y = pNext[1] - pCurr[1];
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);

    if (len1 < 1e-4 || len2 < 1e-4) {
      outPts.push([pCurr[0], pCurr[1]]);
      continue;
    }

    const u1x = v1x / len1;
    const u1y = v1y / len1;
    const u2x = v2x / len2;
    const u2y = v2y / len2;
    const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
    const angle = Math.acos(dot);

    // Nearly straight vertex (>= 172 deg) -> no fillet needed
    if (angle > (172 * Math.PI) / 180) {
      outPts.push([pCurr[0], pCurr[1]]);
      if (beziers.length === 0) beziers.push({ type: 'M', to: [pCurr[0], pCurr[1]] });
      else beziers.push({ type: 'L', to: [pCurr[0], pCurr[1]] });
      continue;
    }

    const maxD = Math.min(len1 * 0.45, len2 * 0.45);
    const halfAngle = angle * 0.5;
    const tanHalf = Math.max(0.1, Math.tan(halfAngle));
    const d = Math.min(maxD, r / tanHalf);

    const startX = pCurr[0] + u1x * d;
    const startY = pCurr[1] + u1y * d;
    const endX = pCurr[0] + u2x * d;
    const endY = pCurr[1] + u2y * d;

    // Quadratic-to-cubic exact elevation: c1 = start + 2/3*(curr - start), c2 = end + 2/3*(curr - end)
    const c1x = startX + (2 / 3) * (pCurr[0] - startX);
    const c1y = startY + (2 / 3) * (pCurr[1] - startY);
    const c2x = endX + (2 / 3) * (pCurr[0] - endX);
    const c2y = endY + (2 / 3) * (pCurr[1] - endY);

    if (beziers.length === 0) {
      beziers.push({ type: 'M', to: [startX, startY] });
    } else {
      beziers.push({ type: 'L', to: [startX, startY] });
    }
    beziers.push({
      type: 'C',
      c1: [c1x, c1y],
      c2: [c2x, c2y],
      to: [endX, endY],
    });

    for (let s = 0; s <= SAMPLES; s++) {
      const t = s / SAMPLES;
      const omt = 1 - t;
      const qx = omt * omt * startX + 2 * omt * t * pCurr[0] + t * t * endX;
      const qy = omt * omt * startY + 2 * omt * t * pCurr[1] + t * t * endY;
      outPts.push([qx, qy]);
    }
  }

  if (beziers.length >= 2) {
    const first = beziers[0].to;
    beziers.push({ type: 'L', to: [first[0], first[1]] });
  }

  const rounded = outPts.length >= 3 ? outPts : poly.map(([x, y]) => [x, y]);
  rounded.beziersMm = beziers.length >= 3 ? beziers : buildLineBeziersFromPoly(rounded);
  rounded.closed = true;
  if (poly.compIdx !== undefined) rounded.compIdx = poly.compIdx;
  if (poly.groupId !== undefined) rounded.groupId = poly.groupId;
  if (poly.baseLoopsMm !== undefined) rounded.baseLoopsMm = poly.baseLoopsMm;
  if (poly.baseHolesMm !== undefined) rounded.baseHolesMm = poly.baseHolesMm;
  if (poly.holesMm !== undefined) rounded.holesMm = poly.holesMm;
  if (poly.provenance !== undefined) rounded.provenance = poly.provenance;
  if (poly.coordinateSystem !== undefined) rounded.coordinateSystem = poly.coordinateSystem;
  if (poly.winding !== undefined) rounded.winding = poly.winding;
  rounded.sourceMeta = { ...(poly.sourceMeta || {}), cornerRadiusMm: r };
  return rounded;
}

/**
 * Andrew's monotone chain 2D convex hull (guaranteed simple, closed, non-self-intersecting).
 */
function convexHullMm(points) {
  if (!Array.isArray(points) || points.length < 3) return points || [];
  const sorted = points
    .map(([x, y]) => [Number(x), Number(y)])
    .sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));

  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const lower = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/**
 * Merge 2+ selected sticker contours into 1 combined outer contour ("Gộp với tem").
 * `selectedIndices` matches `poly.compIdx`, array index, or any id inside `poly.mergedFrom`.
 * Builds a smooth organic capsule-bridged contour (instead of a huge straight convex tent)
 * and re-syncs its BLEED contour.
 */
export function mergeSelectedContours(contoursMm, selectedIndices = [], options = {}) {
  if (!Array.isArray(contoursMm) || contoursMm.length < 2) return contoursMm;
  const selSet = new Set(Array.isArray(selectedIndices) ? selectedIndices : []);
  if (selSet.size < 2) return contoursMm;

  const matchedPositions = [];
  for (let i = 0; i < contoursMm.length; i++) {
    const poly = contoursMm[i];
    const cIdx = poly?.compIdx !== undefined ? poly.compIdx : i;
    const hasSubMatch =
      Array.isArray(poly?.mergedFrom) && poly.mergedFrom.some((subId) => selSet.has(subId));
    if (selSet.has(cIdx) || hasSubMatch) {
      matchedPositions.push(i);
    }
  }
  if (matchedPositions.length < 2) return contoursMm;

  const matchedSet = new Set(matchedPositions);
  const firstPos = matchedPositions[0];
  const firstPoly = contoursMm[firstPos];
  const allPts = [];
  const mergedCompIds = [];
  const selectedRings = [];

  for (const pos of matchedPositions) {
    const poly = contoursMm[pos];
    if (Array.isArray(poly?.mergedFrom) && poly.mergedFrom.length > 0) {
      for (const id of poly.mergedFrom) {
        if (!mergedCompIds.includes(id)) mergedCompIds.push(id);
      }
    } else {
      const id = poly?.compIdx !== undefined ? poly.compIdx : pos;
      if (!mergedCompIds.includes(id)) mergedCompIds.push(id);
    }
    const ring = flattenContourRingMm(poly);
    if (ring.length >= 3) selectedRings.push(ring);
    for (const pt of ring) {
      allPts.push([pt[0], pt[1]]);
    }
  }

  let mergedCut = null;

  // Tier 1: Exact 64-bit Clipper2 Boolean Union when selected contours overlap or touch
  // (0.000 mm bloat, zero self-intersections, Schneider cubic Bézier preservation).
  // Disjoint stickers (> 0.35 mm gap) continue to the smooth organic capsule-bridge path below.
  const selectedPolys = matchedPositions.map((pos) => contoursMm[pos]).filter(Boolean);
  if (selectedPolys.length >= 2) {
    try {
      const m = selectedPolys.length;
      const adj = Array.from({ length: m }, () => []);
      for (let a = 0; a < m; a++) {
        for (let b = a + 1; b < m; b++) {
          const ov = clipper2ContoursOverlapMm(selectedPolys[a], selectedPolys[b]);
          if (ov.overlaps) {
            adj[a].push(b);
            adj[b].push(a);
          } else {
            // Also treat contours within <= 0.35 mm of each other as touching
            const ra = selectedRings[a];
            const rb = selectedRings[b];
            if (ra && rb) {
              let minD = Infinity;
              const sa = Math.max(1, Math.floor(ra.length / 64));
              const sb = Math.max(1, Math.floor(rb.length / 64));
              for (let ia = 0; ia < ra.length && minD > 0.35; ia += sa) {
                for (let ib = 0; ib < rb.length && minD > 0.35; ib += sb) {
                  const d = Math.hypot(ra[ia][0] - rb[ib][0], ra[ia][1] - rb[ib][1]);
                  if (d < minD) minD = d;
                }
              }
              if (minD <= 0.35) {
                adj[a].push(b);
                adj[b].push(a);
              }
            }
          }
        }
      }
      const vis = new Set([0]);
      const q = [0];
      while (q.length > 0) {
        const u = q.shift();
        for (const v of adj[u]) {
          if (!vis.has(v)) {
            vis.add(v);
            q.push(v);
          }
        }
      }
      if (vis.size === m) {
        const unionRes = clipper2UnionContoursMm(selectedPolys, { fitErrorMm: 0.015 });
        if (Array.isArray(unionRes) && unionRes.length === 1 && unionRes[0].length >= 3) {
          mergedCut = unionRes[0];
        }
      }
    } catch {
      mergedCut = null;
    }
  }

  if (!mergedCut && selectedRings.length >= 2) {
    const ub = polyBoundsMm(allPts);
    const padMm = 4.0;
    const x0 = ub.minX - padMm;
    const y0 = ub.minY - padMm;
    const wMm = ub.w + padMm * 2;
    const hMm = ub.h + padMm * 2;
    if (wMm > 0.5 && hMm > 0.5) {
      const scale = Math.min(8.5, Math.sqrt(380000 / Math.max(1, wMm * hMm)), 1400 / Math.max(1, wMm, hMm));
      const gw = Math.max(16, Math.ceil(wMm * scale));
      const gh = Math.max(16, Math.ceil(hMm * scale));
      const mask = new Uint8Array(gw * gh);
      for (const ring of selectedRings) {
        rasterizeRingOntoMask(ring, mask, gw, gh, x0, y0, scale);
      }

      // Connect all selected rings via Minimum Spanning Tree of smooth rounded capsule bridges
      const sampledRings = selectedRings.map((r) => {
        if (r.length <= 96) return r;
        const st = r.length / 96;
        const out = [];
        for (let k = 0; k < 96; k++) out.push(r[Math.floor(k * st)]);
        return out;
      });
      const ringBoxes = selectedRings.map((r) => polyBoundsMm(r));
      const inTree = new Set([0]);
      const paintMaskDisk = (px, py, radPx) => {
        const r2 = radPx * radPx;
        for (let dy = -radPx; dy <= radPx; dy++) {
          const ny = py + dy;
          if (ny < 0 || ny >= gh) continue;
          const row = ny * gw;
          for (let dx = -radPx; dx <= radPx; dx++) {
            if (dx * dx + dy * dy > r2) continue;
            const nx = px + dx;
            if (nx >= 0 && nx < gw) mask[row + nx] = 1;
          }
        }
      };
      const paintMaskCapsuleMm = (pA, pB, radMm) => {
        const ax = (pA[0] - x0) * scale;
        const ay = (pA[1] - y0) * scale;
        const bx = (pB[0] - x0) * scale;
        const by = (pB[1] - y0) * scale;
        const distPx = Math.hypot(bx - ax, by - ay);
        const steps = Math.max(1, Math.ceil(distPx * 1.5));
        const radPx = Math.max(2, Math.round(radMm * scale));
        for (let s = 0; s <= steps; s++) {
          const u = s / steps;
          paintMaskDisk(Math.round(ax + (bx - ax) * u), Math.round(ay + (by - ay) * u), radPx);
        }
      };

      while (inTree.size < sampledRings.length) {
        let bestD = Infinity;
        let bestU = -1;
        let bestV = -1;
        let bestPair = null;
        for (const u of inTree) {
          const ru = sampledRings[u];
          for (let v = 0; v < sampledRings.length; v++) {
            if (inTree.has(v)) continue;
            const rv = sampledRings[v];
            for (let ia = 0; ia < ru.length; ia++) {
              const a = ru[ia];
              for (let ib = 0; ib < rv.length; ib++) {
                const b = rv[ib];
                const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
                if (d < bestD) {
                  bestD = d;
                  bestU = u;
                  bestV = v;
                  bestPair = [a, b];
                }
              }
            }
          }
        }
        if (bestV < 0 || !bestPair) break;
        inTree.add(bestV);
        const minSpanMm = Math.min(
          ringBoxes[bestU].w,
          ringBoxes[bestU].h,
          ringBoxes[bestV].w,
          ringBoxes[bestV].h
        );
        const bridgeRadMm = Math.max(1.8, Math.min(4.8, minSpanMm * 0.22));
        paintMaskCapsuleMm(bestPair[0], bestPair[1], bridgeRadMm);

        // Add up to 3 nearby facing boundary pairs for a smooth die-cut waist
        const ru = sampledRings[bestU];
        const rv = sampledRings[bestV];
        const nearLim = bestD + Math.max(2.0, minSpanMm * 0.25);
        const nearPairs = [];
        for (let ia = 0; ia < ru.length; ia++) {
          const a = ru[ia];
          let md = Infinity;
          let bp = null;
          for (let ib = 0; ib < rv.length; ib++) {
            const b = rv[ib];
            const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
            if (d < md) {
              md = d;
              bp = b;
            }
          }
          if (bp && md <= nearLim) nearPairs.push([a, bp]);
        }
        if (nearPairs.length >= 2) {
          const stride = Math.max(1, Math.floor(nearPairs.length / 3));
          for (let k = 0; k < nearPairs.length; k += stride) {
            paintMaskCapsuleMm(nearPairs[k][0], nearPairs[k][1], Math.max(1.4, bridgeRadMm * 0.85));
          }
        }
      }

      // Gentle 1.4mm morphological close to round concave neck transitions
      const closePx = Math.max(1.5, 1.4 * scale);
      const outDist = computeEdtPixels(mask, gw, gh);
      const dilated = new Uint8Array(gw * gh);
      const invDil = new Uint8Array(gw * gh);
      for (let p = 0; p < gw * gh; p++) {
        const on = outDist[p] <= closePx ? 1 : 0;
        dilated[p] = on;
        invDil[p] = on ? 0 : 1;
      }
      const inDist = computeEdtPixels(invDil, gw, gh);
      const closedMask = new Uint8Array(gw * gh);
      for (let p = 0; p < gw * gh; p++) {
        if (dilated[p] && inDist[p] > closePx - 0.35) closedMask[p] = 1;
      }

      const solid = keepLargestSolidComponent(closedMask, gw, gh);
      const loopPx = solid ? traceSingleMaskLoopPx(solid, gw, gh) : null;
      if (loopPx) {
        const rawPtsMm = loopPx.map(([px, py]) => [x0 + (px + 0.5) / scale, y0 + (py + 0.5) / scale]);
        const fitted = fitCornerPreservingBezier(rawPtsMm, {
          simplifyTolMm: Number(options.simplifyMm) || 0.16,
          cornerAngleDeg: Number(options.cornerAngleDeg) || 130,
          smoothPasses: 2,
        });
        mergedCut = [...fitted.ptsMm];
        Object.assign(mergedCut, fitted);
      }
    }
  }

  if (!mergedCut) {
    const hull = convexHullMm(allPts);
    if (hull.length < 3) return contoursMm;
    hull.beziersMm = buildLineBeziersFromPoly(hull);
    mergedCut = hull;
  }

  mergedCut.closed = true;
  mergedCut.compIdx = firstPoly?.compIdx !== undefined ? firstPoly.compIdx : firstPos;
  if (firstPoly?.groupId !== undefined) mergedCut.groupId = firstPoly.groupId;
  mergedCut.provenance = firstPoly?.provenance;
  mergedCut.mergedFrom = mergedCompIds;
  const combinedBaseLoops = [];
  const combinedBaseHoles = [];
  for (const pos of matchedPositions) {
    const p = contoursMm[pos];
    if (Array.isArray(p?.baseLoopsMm)) combinedBaseLoops.push(...p.baseLoopsMm);
    if (Array.isArray(p?.baseHolesMm)) combinedBaseHoles.push(...p.baseHolesMm);
  }
  if (combinedBaseLoops.length > 0) mergedCut.baseLoopsMm = combinedBaseLoops;
  if (combinedBaseHoles.length > 0) mergedCut.baseHolesMm = combinedBaseHoles;

  // Also merge / recompute corresponding bleed contour
  const oldBleeds = Array.isArray(contoursMm.bleedContoursMm) ? contoursMm.bleedContoursMm : null;
  const effBleedMm = Number(options.bleedOffsetMm) || 0;
  let mergedBleed = null;
  if (oldBleeds && oldBleeds.length === contoursMm.length) {
    if (effBleedMm > 0.05) {
      try {
        mergedBleed = clipper2GenerateBleedFromCutMm(mergedCut, effBleedMm, { fitErrorMm: 0.012 });
      } catch {
        mergedBleed = null;
      }
      if (!mergedBleed) {
        try {
          mergedBleed = precisionBleedFromCut(mergedCut, effBleedMm, {});
        } catch {
          mergedBleed = null;
        }
      }
      if (!mergedBleed) {
        mergedBleed = buildPureJsPrecisionBleedFromCut(mergedCut, effBleedMm, {});
      }
    }
    if (!mergedBleed) {
      const bleedPts = [];
      for (const pos of matchedPositions) {
        const bPoly = oldBleeds[pos];
        if (Array.isArray(bPoly)) {
          for (const pt of bPoly) {
            if (Array.isArray(pt) && pt.length >= 2) bleedPts.push([pt[0], pt[1]]);
          }
        }
      }
      if (bleedPts.length >= 3) {
        const bHull = convexHullMm(bleedPts);
        bHull.beziersMm = buildLineBeziersFromPoly(bHull);
        bHull.closed = true;
        bHull.compIdx = mergedCut.compIdx;
        mergedBleed = bHull;
      }
    } else {
      mergedBleed.compIdx = mergedCut.compIdx;
    }
  }

  const result = [];
  const newBleeds = [];
  for (let i = 0; i < contoursMm.length; i++) {
    if (i === firstPos) {
      result.push(mergedCut);
      if (oldBleeds) newBleeds.push(mergedBleed || mergedCut);
    } else if (!matchedSet.has(i)) {
      result.push(contoursMm[i]);
      if (oldBleeds && oldBleeds[i]) newBleeds.push(oldBleeds[i]);
    }
  }

  if (oldBleeds) result.bleedContoursMm = newBleeds;
  if (contoursMm.bleedReport !== undefined) result.bleedReport = contoursMm.bleedReport;
  if (contoursMm.groupingReport !== undefined) result.groupingReport = contoursMm.groupingReport;
  if (contoursMm.provenance !== undefined) result.provenance = contoursMm.provenance;
  if (Number(options.totalWidthMm) > 0 && Number(options.totalHeightMm) > 0) {
    result.validation = validateContoursGeometry(
      result,
      oldBleeds ? newBleeds : [],
      Number(options.totalWidthMm),
      Number(options.totalHeightMm),
      { targetBleedMm: effBleedMm > 0.05 ? effBleedMm : null }
    );
  } else if (contoursMm.validation !== undefined) {
    result.validation = {
      ...contoursMm.validation,
      stickerCount: result.length,
      closedCount: result.length,
    };
  }
  return result;
}

/**
 * Simple outward polygon expansion around centroid (fallback only when bleedContoursMm is missing).
 */
function expandPolyOutwardMm(poly, deltaMm) {
  if (!Array.isArray(poly) || poly.length < 3 || !(deltaMm > 0)) return poly;
  let cx = 0;
  let cy = 0;
  for (const [x, y] of poly) {
    cx += x;
    cy += y;
  }
  cx /= poly.length;
  cy /= poly.length;

  const out = poly.map(([x, y]) => {
    const dx = x - cx;
    const dy = y - cy;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return [x, y];
    return [x + (dx / len) * deltaMm, y + (dy / len) * deltaMm];
  });
  out.beziersMm = buildLineBeziersFromPoly(out);
  out.closed = true;
  if (poly.compIdx !== undefined) out.compIdx = poly.compIdx;
  if (poly.provenance !== undefined) out.provenance = poly.provenance;
  return out;
}

/**
 * Resolve final contours according to the 4 Dieline modes:
 *  - 'original'   : Theo hình gốc
 *  - 'png_alpha'  : Theo biên trong suốt PNG
 *  - 'bleed_edge' : Theo mép tràn lề (uses bleedContoursMm[i] as active CUT)
 *  - 'none'       : Không vẽ đường cắt (suppresses CUT output cleanly)
 */
export function resolveDielineModeContours(contoursMm, dielineMode = DIELINE_MODES.ORIGINAL, bleedOffsetMm = 0) {
  const mode = dielineMode || DIELINE_MODES.ORIGINAL;
  if (!Array.isArray(contoursMm)) return [];

  if (mode === DIELINE_MODES.NONE) {
    const empty = [];
    empty.bleedContoursMm = Array.isArray(contoursMm.bleedContoursMm) ? contoursMm.bleedContoursMm : [];
    empty.dielineMode = DIELINE_MODES.NONE;
    empty.dielineSuppressed = true;
    empty.provenance = contoursMm.provenance;
    empty.validation = contoursMm.validation;
    return empty;
  }

  if (mode === DIELINE_MODES.BLEED_EDGE) {
    const bleeds = Array.isArray(contoursMm.bleedContoursMm) ? contoursMm.bleedContoursMm : [];
    const effDelta = Math.max(0.5, Number(bleedOffsetMm) || 0);
    const out = contoursMm.map((poly, idx) => {
      const bPoly = bleeds[idx];
      if (Array.isArray(bPoly) && bPoly.length >= 3 && !bPoly.invalid) {
        const cloned = bPoly.map(([x, y]) => [x, y]);
        cloned.beziersMm = Array.isArray(bPoly.beziersMm) ? bPoly.beziersMm : buildLineBeziersFromPoly(cloned);
        cloned.closed = true;
        cloned.compIdx = poly.compIdx !== undefined ? poly.compIdx : idx;
        cloned.provenance = poly.provenance;
        cloned.sourceMeta = { ...(poly.sourceMeta || {}), promotedFromBleed: true };
        return cloned;
      }
      return expandPolyOutwardMm(poly, effDelta);
    });
    out.bleedContoursMm = bleeds;
    out.dielineMode = DIELINE_MODES.BLEED_EDGE;
    out.dielineSuppressed = false;
    out.provenance = contoursMm.provenance;
    out.validation = contoursMm.validation;
    return out;
  }

  // 'original' or 'png_alpha': preserve exact array & Bézier references
  contoursMm.dielineMode = mode;
  contoursMm.dielineSuppressed = false;
  return contoursMm;
}

/**
 * Filter contours by export/handoff scope:
 *  - selectionScope === 'selected' with selectedIndices.length > 0 -> only selected stickers
 *  - selectionScope === 'all' -> all stickers on page
 */
export function filterContoursByScope(contoursMm, { selectionScope = 'all', selectedIndices = [] } = {}) {
  if (!Array.isArray(contoursMm) || contoursMm.length === 0) return contoursMm || [];
  if (selectionScope !== 'selected' || !Array.isArray(selectedIndices) || selectedIndices.length === 0) {
    return contoursMm;
  }
  const selSet = new Set(selectedIndices);
  const oldBleeds = Array.isArray(contoursMm.bleedContoursMm) ? contoursMm.bleedContoursMm : [];
  const filtered = [];
  const filteredBleeds = [];

  for (let i = 0; i < contoursMm.length; i++) {
    const poly = contoursMm[i];
    const cIdx = poly?.compIdx !== undefined ? poly.compIdx : i;
    if (selSet.has(cIdx)) {
      filtered.push(poly);
      if (oldBleeds[i]) filteredBleeds.push(oldBleeds[i]);
    }
  }

  filtered.bleedContoursMm = filteredBleeds;
  filtered.provenance = contoursMm.provenance;
  filtered.dielineMode = contoursMm.dielineMode;
  filtered.dielineSuppressed = contoursMm.dielineSuppressed;
  if (contoursMm.validation) {
    filtered.validation = {
      ...contoursMm.validation,
      stickerCount: filtered.length,
      closedCount: filtered.length,
    };
  }
  return filtered;
}

const PT_TO_MM_HELPER = 25.4 / 72;

/**
 * Inspect a PDF page's MediaBox, CropBox, TrimBox, and BleedBox (in top-down mm
 * relative to the rendered viewport CropBox/MediaBox).
 * Used for Vietnamese prepress "PDF đã có biên (tràn lề 2–3 mm)" workflow:
 * detects explicit TrimBox < CropBox/MediaBox so CUT follows TrimBox and
 * existing bleed artwork is preserved without double-bleeding.
 */
export async function extractPdfTrimBleedBoxesMm(pdfBytes, pageNumber = 1) {
  try {
    const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
    const count = doc.getPageCount();
    if (count === 0) return null;
    const idx = Math.max(0, Math.min(count - 1, (Number(pageNumber) || 1) - 1));
    const page = doc.getPage(idx);

    const mb = page.getMediaBox();
    const cb = page.getCropBox() || mb;
    const hasTrimEntry = Boolean(page.node.get(PDFName.of('TrimBox')));
    const hasBleedEntry = Boolean(page.node.get(PDFName.of('BleedBox')));
    const tb = hasTrimEntry ? page.getTrimBox() : null;
    const bb = hasBleedEntry ? page.getBleedBox() : null;

    // Viewport origin is cb (CropBox, or MediaBox if no CropBox)
    const vpX = cb.x;
    const vpY = cb.y;
    const vpW = cb.width;
    const vpH = cb.height;

    const toTopDownMm = (box) => ({
      x: (box.x - vpX) * PT_TO_MM_HELPER,
      y: (vpY + vpH - (box.y + box.height)) * PT_TO_MM_HELPER,
      w: box.width * PT_TO_MM_HELPER,
      h: box.height * PT_TO_MM_HELPER,
    });

    const viewportMm = { x: 0, y: 0, w: vpW * PT_TO_MM_HELPER, h: vpH * PT_TO_MM_HELPER };
    if (!tb) {
      return {
        pageNumber: idx + 1,
        hasExplicitTrimBox: false,
        hasExplicitBleedBox: Boolean(bb),
        hasExistingBleed: false,
        viewportMm,
        trimRectMm: viewportMm,
        bleedRectMm: bb ? toTopDownMm(bb) : viewportMm,
        existingBleedMm: { left: 0, right: 0, top: 0, bottom: 0, min: 0, max: 0 },
      };
    }

    const trimRectMm = toTopDownMm(tb);
    const bleedRectMm = bb ? toTopDownMm(bb) : viewportMm;

    const insetLeft = Math.max(0, trimRectMm.x);
    const insetTop = Math.max(0, trimRectMm.y);
    const insetRight = Math.max(0, viewportMm.w - (trimRectMm.x + trimRectMm.w));
    const insetBottom = Math.max(0, viewportMm.h - (trimRectMm.y + trimRectMm.h));

    const bLeft = Math.max(0, trimRectMm.x - bleedRectMm.x);
    const bTop = Math.max(0, trimRectMm.y - bleedRectMm.y);
    const bRight = Math.max(0, bleedRectMm.x + bleedRectMm.w - (trimRectMm.x + trimRectMm.w));
    const bBottom = Math.max(0, bleedRectMm.y + bleedRectMm.h - (trimRectMm.y + trimRectMm.h));

    const sidesInsetCount = [insetLeft, insetRight, insetTop, insetBottom].filter((v) => v >= 0.3).length;
    const hasExplicitTrimBox =
      sidesInsetCount >= 2 && trimRectMm.w >= 5 && trimRectMm.h >= 5;

    const effLeft = hasBleedEntry ? bLeft : insetLeft;
    const effRight = hasBleedEntry ? bRight : insetRight;
    const effTop = hasBleedEntry ? bTop : insetTop;
    const effBottom = hasBleedEntry ? bBottom : insetBottom;
    const minBleed = Math.min(effLeft, effRight, effTop, effBottom);
    const maxBleed = Math.max(effLeft, effRight, effTop, effBottom);

    return {
      pageNumber: idx + 1,
      hasExplicitTrimBox,
      hasExplicitBleedBox: hasBleedEntry,
      hasExistingBleed: hasExplicitTrimBox && minBleed >= 0.5,
      viewportMm,
      trimRectMm,
      bleedRectMm,
      existingBleedMm: {
        left: +effLeft.toFixed(3),
        right: +effRight.toFixed(3),
        top: +effTop.toFixed(3),
        bottom: +effBottom.toFixed(3),
        min: +minBleed.toFixed(3),
        max: +maxBleed.toFixed(3),
      },
    };
  } catch {
    return null;
  }
}

/**
 * Build a clean 4-corner closed vector contour from a PDF's explicit TrimBox
 * and attach its BleedBox boundary so prepress PDFs with built-in bleed keep
 * their original bleed artwork intact.
 */
export function buildContourFromTrimBoxMm(trimBleedInfo, { offsetMm = 0, extraBleedMm = 0 } = {}) {
  if (!trimBleedInfo?.trimRectMm) return [];
  const off = Number(offsetMm) || 0;
  const tr = trimBleedInfo.trimRectMm;
  const x0 = tr.x - off;
  const y0 = tr.y - off;
  const x1 = tr.x + tr.w + off;
  const y1 = tr.y + tr.h + off;

  const makeRectPoly = (ax, ay, bx, by) => {
    const pts = [
      [ax, ay],
      [bx, ay],
      [bx, by],
      [ax, by],
    ];
    pts.beziersMm = [
      { type: 'M', to: [ax, ay] },
      { type: 'L', to: [bx, ay] },
      { type: 'L', to: [bx, by] },
      { type: 'L', to: [ax, by] },
      { type: 'L', to: [ax, ay] },
    ];
    pts.closed = true;
    pts.compIdx = 0;
    pts.provenance = 'VECTOR_ORIGINAL';
    return pts;
  };

  const cutPoly = makeRectPoly(x0, y0, x1, y1);
  const contours = [cutPoly];

  const br = trimBleedInfo.bleedRectMm;
  let bleedPoly;
  if (trimBleedInfo.hasExistingBleed && br) {
    bleedPoly = makeRectPoly(br.x, br.y, br.x + br.w, br.y + br.h);
  } else {
    const bOff = Math.max(0, Number(extraBleedMm) || 0);
    bleedPoly = makeRectPoly(x0 - bOff, y0 - bOff, x1 + bOff, y1 + bOff);
  }
  contours.bleedContoursMm = [bleedPoly];
  contours.provenance = 'VECTOR_ORIGINAL';
  contours.fromPdfTrimBox = true;
  contours.hasExistingBleed = Boolean(trimBleedInfo.hasExistingBleed);
  contours.validation = {
    valid: true,
    geometryValid: true,
    offsetWithinTolerance: true,
    productionReady: true,
    stickerCount: 1,
    closedCount: 1,
    bleedPathCount: 1,
    selfIntersections: 0,
    bleedSelfIntersections: 0,
    collisions: [],
    bleedCollisions: [],
    cutIssues: [],
    bleedIssues: [],
    offsetToleranceIssues: [],
    bleedDiagnostics: [],
    errors: [],
    warnings: [],
  };
  return contours;
}

/**
 * Flatten a CUT/BLEED contour (sampling cubic Béziers if present) into a dense closed 2D point ring in mm.
 */
function flattenContourRingMm(poly) {
  if (Array.isArray(poly?.beziersMm) && poly.beziersMm.length >= 2) {
    const pts = [];
    let cur = null;
    for (const cmd of poly.beziersMm) {
      if (cmd.type === 'M' && Array.isArray(cmd.to)) {
        cur = [Number(cmd.to[0]), Number(cmd.to[1])];
        pts.push(cur);
      } else if (cmd.type === 'L' && Array.isArray(cmd.to)) {
        cur = [Number(cmd.to[0]), Number(cmd.to[1])];
        pts.push(cur);
      } else if (cmd.type === 'C' && cur && Array.isArray(cmd.c1) && Array.isArray(cmd.c2) && Array.isArray(cmd.to)) {
        const p0 = cur;
        const p1 = cmd.c1;
        const p2 = cmd.c2;
        const p3 = cmd.to;
        const steps = 6;
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          const u = 1 - t;
          pts.push([
            u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
            u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
          ]);
        }
        cur = [Number(p3[0]), Number(p3[1])];
      }
    }
    if (pts.length > 2 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-4) {
      pts.pop();
    }
    if (pts.length >= 3) return pts;
  }
  if (!Array.isArray(poly)) return [];
  const out = [];
  for (const pt of poly) {
    if (Array.isArray(pt) && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
      out.push([Number(pt[0]), Number(pt[1])]);
    }
  }
  if (out.length > 2 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) < 1e-4) {
    out.pop();
  }
  return out;
}

function segmentsCross2d(a1, a2, b1, b2) {
  const ccw = (p1, p2, p3) => (p3[1] - p1[1]) * (p2[0] - p1[0]) - (p2[1] - p1[1]) * (p3[0] - p1[0]);
  const d1 = ccw(b1, b2, a1);
  const d2 = ccw(b1, b2, a2);
  const d3 = ccw(a1, a2, b1);
  const d4 = ccw(a1, a2, b2);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  return false;
}

function pointToSegmentDistSq2d(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) return (p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  const qx = a[0] + t * dx;
  const qy = a[1] + t * dy;
  return (p[0] - qx) ** 2 + (p[1] - qy) ** 2;
}

function polygonsCollideOrTooCloseMm(ringA, boxA, ringB, boxB, minGapMm = 0) {
  if (
    boxA.maxX + minGapMm < boxB.minX ||
    boxB.maxX + minGapMm < boxA.minX ||
    boxA.maxY + minGapMm < boxB.minY ||
    boxB.maxY + minGapMm < boxA.minY
  ) {
    return false;
  }
  const nA = ringA.length;
  const nB = ringB.length;
  if (nA < 3 || nB < 3) return false;

  const minGapSq = minGapMm > 0 ? minGapMm * minGapMm : 0;
  for (let i = 0; i < nA; i++) {
    const a1 = ringA[i];
    const a2 = ringA[(i + 1) % nA];
    for (let j = 0; j < nB; j++) {
      const b1 = ringB[j];
      const b2 = ringB[(j + 1) % nB];
      if (segmentsCross2d(a1, a2, b1, b2)) return true;
      if (minGapSq > 0) {
        if (pointToSegmentDistSq2d(a1, b1, b2) < minGapSq) return true;
        if (pointToSegmentDistSq2d(b1, a1, a2) < minGapSq) return true;
      }
    }
  }
  if (pointInPolygonMm(ringB, ringA[0][0], ringA[0][1]) || pointInPolygonMm(ringA, ringB[0][0], ringB[0][1])) {
    return true;
  }
  return false;
}

/**
 * Pure-JS sub-pixel scanline polygon fill onto a binary mask (works identically in Browser & headless Node).
 */
function rasterizeRingOntoMask(ring, mask, w, h, x0Mm, y0Mm, scale) {
  const n = ring.length;
  if (n < 3) return;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const y = ring[i][1];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const rowStart = Math.max(0, Math.floor((minY - y0Mm) * scale - 0.5));
  const rowEnd = Math.min(h - 1, Math.ceil((maxY - y0Mm) * scale + 0.5));
  const xs = [];

  for (let py = rowStart; py <= rowEnd; py++) {
    const yMm = y0Mm + (py + 0.5) / scale;
    xs.length = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const x1 = ring[j][0];
      const y1 = ring[j][1];
      const x2 = ring[i][0];
      const y2 = ring[i][1];
      if ((y1 <= yMm && y2 > yMm) || (y2 <= yMm && y1 > yMm)) {
        const xInt = x1 + ((yMm - y1) * (x2 - x1)) / (y2 - y1);
        xs.push(xInt);
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    const rowOff = py * w;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const px0 = Math.max(0, Math.ceil((xs[k] - x0Mm) * scale - 0.5));
      const px1 = Math.min(w - 1, Math.floor((xs[k + 1] - x0Mm) * scale - 0.5));
      for (let px = px0; px <= px1; px++) {
        mask[rowOff + px] = 1;
      }
    }
  }
}

/**
 * Exact O(W * H) 2-pass Felzenszwalb-Huttenlocher Euclidean Distance Transform (distance in pixels to nearest 1-pixel).
 */
function computeEdtPixels(binaryMask, w, h) {
  const INF = 1e9;
  const g = new Float32Array(w * h);
  for (let x = 0; x < w; x++) {
    g[x] = binaryMask[x] ? 0 : INF;
    for (let y = 1; y < h; y++) {
      const idx = y * w + x;
      g[idx] = binaryMask[idx] ? 0 : g[(y - 1) * w + x] + 1;
    }
    for (let y = h - 2; y >= 0; y--) {
      const idx = y * w + x;
      const down = g[(y + 1) * w + x] + 1;
      if (down < g[idx]) g[idx] = down;
    }
  }

  const dist = new Float32Array(w * h);
  const v = new Int32Array(w);
  const z = new Float32Array(w + 1);
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let q = 1; q < w; q++) {
      const gq = g[rowOff + q];
      const gq2 = gq >= INF ? INF : gq * gq;
      let s = 0;
      while (true) {
        const r = v[k];
        const gr = g[rowOff + r];
        const gr2 = gr >= INF ? INF : gr * gr;
        s = (gq2 + q * q - (gr2 + r * r)) / (2 * q - 2 * r);
        if (s > z[k] || k === 0) break;
        k--;
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < w; q++) {
      while (z[k + 1] < q) k++;
      const r = v[k];
      const gr = g[rowOff + r];
      const d2 = (q - r) * (q - r) + (gr >= INF ? INF : gr * gr);
      dist[rowOff + q] = Math.sqrt(d2);
    }
  }
  return dist;
}

function keepLargestSolidComponent(mask, w, h) {
  const n = w * h;
  const labels = new Int32Array(n);
  const q = new Int32Array(n);
  let curLabel = 0;
  let bestLabel = 0;
  let bestArea = 0;

  for (let p = 0; p < n; p++) {
    if (!mask[p] || labels[p]) continue;
    curLabel++;
    let head = 0;
    let tail = 0;
    labels[p] = curLabel;
    q[tail++] = p;
    while (head < tail) {
      const cur = q[head++];
      const cx = cur % w;
      const cy = (cur - cx) / w;
      if (cx > 0 && mask[cur - 1] && !labels[cur - 1]) { labels[cur - 1] = curLabel; q[tail++] = cur - 1; }
      if (cx + 1 < w && mask[cur + 1] && !labels[cur + 1]) { labels[cur + 1] = curLabel; q[tail++] = cur + 1; }
      if (cy > 0 && mask[cur - w] && !labels[cur - w]) { labels[cur - w] = curLabel; q[tail++] = cur - w; }
      if (cy + 1 < h && mask[cur + w] && !labels[cur + w]) { labels[cur + w] = curLabel; q[tail++] = cur + w; }
    }
    if (tail > bestArea) {
      bestArea = tail;
      bestLabel = curLabel;
    }
  }

  if (!bestLabel || bestArea < 9) return null;
  const single = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    if (labels[p] === bestLabel) single[p] = 1;
  }
  const extBg = floodFillExteriorBg(single, w, h);
  for (let p = 0; p < n; p++) {
    single[p] = extBg[p] ? 0 : 1;
  }
  return single;
}

function traceSingleMaskLoopPx(mask, w, h) {
  const dirs = [
    [-1, 0],
    [-1, -1],
    [0, -1],
    [1, -1],
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
  ];
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      if (mask[idx] && !mask[idx - 1]) {
        const poly = [];
        let cx = x;
        let cy = y;
        let backDir = 0;
        const maxSteps = Math.min(30000, (w + h) * 12);
        let steps = 0;
        do {
          poly.push([cx, cy]);
          let found = false;
          for (let i = 1; i <= 8; i++) {
            const d = (backDir + i) % 8;
            const nx = cx + dirs[d][0];
            const ny = cy + dirs[d][1];
            if (nx >= 0 && nx < w && ny >= 0 && ny < h && mask[ny * w + nx]) {
              cx = nx;
              cy = ny;
              backDir = (d + 4) % 8;
              found = true;
              break;
            }
          }
          if (!found) break;
          steps++;
        } while ((cx !== x || cy !== y) && steps < maxSteps);
        if (poly.length >= 6) return poly;
      }
    }
  }
  return null;
}

function buildPureJsPrecisionBleedFromCut(cutPoly, bleedOffsetMm, fitOpts = {}) {
  const ring = flattenContourRingMm(cutPoly);
  if (ring.length < 3 || !(bleedOffsetMm > 0.05)) return null;
  const b = polyBoundsMm(ring);
  const margin = bleedOffsetMm + 1.2;
  const x0 = b.minX - margin;
  const y0 = b.minY - margin;
  const wMm = b.w + margin * 2;
  const hMm = b.h + margin * 2;
  const scale = Math.min(10, Math.sqrt(450000 / Math.max(1, wMm * hMm)), 1600 / Math.max(1, wMm, hMm));
  const w = Math.max(12, Math.ceil(wMm * scale));
  const h = Math.max(12, Math.ceil(hMm * scale));
  const mask = new Uint8Array(w * h);
  rasterizeRingOntoMask(ring, mask, w, h, x0, y0, scale);
  const dist = computeEdtPixels(mask, w, h);
  const threshPx = bleedOffsetMm * scale + 0.5;
  const dilated = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) {
    if (dist[p] <= threshPx) dilated[p] = 1;
  }
  const solid = keepLargestSolidComponent(dilated, w, h);
  if (!solid) return null;
  const loopPx = traceSingleMaskLoopPx(solid, w, h);
  if (!loopPx) return null;
  const rawMm = loopPx.map(([px, py]) => [x0 + (px + 0.5) / scale, y0 + (py + 0.5) / scale]);
  const fitted = fitCornerPreservingBezier(rawMm, {
    ...fitOpts,
    simplifyTolMm: 0.06,
    smoothPasses: 0,
    tension: 0.2,
    preserveOffset: true,
  });
  const res = [...fitted.ptsMm];
  Object.assign(res, fitted, {
    bleedMethod: 'precision',
    compIdx: cutPoly.compIdx,
    fallbackTier: 1,
    fallbackMethod: 'precision',
  });
  return res;
}

/**
 * Automatic Pairwise CutContour Collision & Nesting Resolver (Symmetric Voronoi Midline Separation).
 *
 * When a tightly-packed sticker sheet (such as HIEUTHUHAI on A4 where adjacent artwork gaps are 1.3–2.2 mm)
 * is traced with a large outward CUT offset (e.g. +1.25 mm or +1.50 mm), adjacent pink CUT lines would
 * otherwise cross each other across narrow pinch-points.
 *
 * This pure post-processor:
 *  1. Leaves non-colliding sheets & non-colliding stickers 100% untouched (0 ms fast exit).
 *  2. Absorbs true 100%-nested duplicate artifacts strictly inside a larger sticker's CUT polygon.
 *  3. Symmetrically parts colliding adjacent CUT contours along their exact Euclidean Voronoi midline
 *     with a clean `clearanceMm` (default 0.36 mm) blade safety gap, preserving full `+offsetMm` margin
 *     around all free edges.
 *  4. Re-syncs BLEED contours for parted stickers and re-validates geometry via `validateContoursGeometry`.
 */
export function resolvePairwiseContourCollisionsMm(
  contoursMm,
  {
    totalWidthMm = 210,
    totalHeightMm = 297,
    bleedOffsetMm = 0,
    clearanceMm = 0.36,
    simplifyMm = 0.14,
    cornerAngleDeg = 130,
    smoothLevel = 1,
    detailMode = 'standard',
  } = {}
) {
  if (!Array.isArray(contoursMm) || contoursMm.length < 2) return contoursMm;

  const rings = contoursMm.map((c) => flattenContourRingMm(c));
  const boxes = rings.map((r) => polyBoundsMm(r));
  const areas = rings.map((r) => polyAbsAreaMm2(r));

  // 1. Detect nested / heavily-swallowed inner contours (including 4-vertex forced-rect boxes whose vertices
  // poke out slightly on one edge while >= 82% of their interior area lies inside a much larger contour)
  const droppedNested = new Set();
  for (let i = 0; i < contoursMm.length; i++) {
    if (droppedNested.has(i) || rings[i].length < 3) continue;
    const bi = boxes[i];
    if (!(bi.w > 0.05 && bi.h > 0.05)) continue;
    for (let j = 0; j < contoursMm.length; j++) {
      if (i === j || droppedNested.has(j) || rings[j].length < 3) continue;
      if (areas[i] >= areas[j] * 0.65) continue;
      const bj = boxes[j];
      const ix0 = Math.max(bi.minX, bj.minX);
      const iy0 = Math.max(bi.minY, bj.minY);
      const ix1 = Math.min(bi.maxX, bj.maxX);
      const iy1 = Math.min(bi.maxY, bj.maxY);
      if (ix1 <= ix0 || iy1 <= iy0) continue;
      const boxOverlapRatio = ((ix1 - ix0) * (iy1 - iy0)) / Math.max(1e-6, bi.w * bi.h);
      if (boxOverlapRatio < 0.82) continue;

      let insideICnt = 0;
      let totalICnt = 0;
      for (let gy = 0; gy < 5; gy++) {
        const sy = bi.minY + ((gy + 0.5) / 5) * bi.h;
        for (let gx = 0; gx < 5; gx++) {
          const sx = bi.minX + ((gx + 0.5) / 5) * bi.w;
          if (!pointInPolygonMm(rings[i], sx, sy)) continue;
          totalICnt++;
          if (pointInPolygonMm(rings[j], sx, sy)) insideICnt++;
        }
      }
      if (totalICnt > 0 && insideICnt / totalICnt >= 0.82) {
        droppedNested.add(i);
        break;
      }
    }
  }

  let workContours = contoursMm;
  let workBleeds = Array.isArray(contoursMm.bleedContoursMm) ? [...contoursMm.bleedContoursMm] : [];
  let workBleedReport = Array.isArray(contoursMm.bleedReport) ? [...contoursMm.bleedReport] : [];
  if (droppedNested.size > 0) {
    workContours = [];
    const nextBleeds = [];
    const nextReport = [];
    for (let i = 0; i < contoursMm.length; i++) {
      if (droppedNested.has(i)) continue;
      workContours.push(contoursMm[i]);
      if (workBleeds[i]) nextBleeds.push(workBleeds[i]);
      if (workBleedReport[i]) nextReport.push(workBleedReport[i]);
    }
    workBleeds = nextBleeds;
    workBleedReport = nextReport;
  }

  const n = workContours.length;
  if (n < 2) {
    if (droppedNested.size === 0) return contoursMm;
    workContours.bleedContoursMm = workBleeds;
    workContours.bleedReport = workBleedReport;
    workContours.provenance = contoursMm.provenance;
    workContours.groupingReport = contoursMm.groupingReport;
    workContours.validation = validateContoursGeometry(workContours, workBleeds, totalWidthMm, totalHeightMm, {
      targetBleedMm: bleedOffsetMm > 0.05 ? bleedOffsetMm : null,
    });
    return workContours;
  }

  const wRings = workContours.map((c) => flattenContourRingMm(c));
  const wBoxes = wRings.map((r) => polyBoundsMm(r));

  // 2. Find all colliding or < 0.08mm-touching sticker pairs
  const neighborsOf = Array.from({ length: n }, () => []);
  let collisionPairs = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (polygonsCollideOrTooCloseMm(wRings[i], wBoxes[i], wRings[j], wBoxes[j], 0.06)) {
        neighborsOf[i].push(j);
        neighborsOf[j].push(i);
        collisionPairs++;
      }
    }
  }

  if (collisionPairs === 0 && droppedNested.size === 0) {
    return contoursMm;
  }

  // 3. Simultaneously part every colliding sticker along its Euclidean Voronoi midline against colliding neighbors
  const fitOpts = {
    simplifyTolMm: Math.max(0.08, Math.min(0.22, Number(simplifyMm) || 0.14)),
    cornerAngleDeg: Number(cornerAngleDeg) || 130,
    smoothPasses: Math.max(1, Math.min(3, Number(smoothLevel) || 1)),
    detailMode,
  };

  const outContours = [...workContours];
  const modifiedIndices = new Set();
  const vanishedIndices = new Set();

  for (let k = 0; k < n; k++) {
    const nbrs = neighborsOf[k];
    if (nbrs.length === 0) continue;

    const bk = wBoxes[k];
    const padMm = Math.max(1.5, clearanceMm * 3);
    const x0 = bk.minX - padMm;
    const y0 = bk.minY - padMm;
    const wMm = bk.w + padMm * 2;
    const hMm = bk.h + padMm * 2;
    if (!(wMm > 0.2 && hMm > 0.2)) continue;

    // Sub-millimeter grid (~8–10 px/mm = 0.10–0.125 mm/px), bounded at 420k pixels for instant response
    const scale = Math.min(9.5, Math.sqrt(420000 / Math.max(1, wMm * hMm)), 1500 / Math.max(1, wMm, hMm));
    const gw = Math.max(16, Math.ceil(wMm * scale));
    const gh = Math.max(16, Math.ceil(hMm * scale));
    const totalPx = gw * gh;

    const maskK = new Uint8Array(totalPx);
    rasterizeRingOntoMask(wRings[k], maskK, gw, gh, x0, y0, scale);

    const maskU = new Uint8Array(totalPx);
    for (const m of nbrs) {
      rasterizeRingOntoMask(wRings[m], maskU, gw, gh, x0, y0, scale);
    }

    const invK = new Uint8Array(totalPx);
    const invU = new Uint8Array(totalPx);
    for (let p = 0; p < totalPx; p++) {
      invK[p] = maskK[p] ? 0 : 1;
      invU[p] = maskU[p] ? 0 : 1;
    }

    // Signed Euclidean distances in pixels (negative inside, positive outside)
    const inDistK = computeEdtPixels(invK, gw, gh);
    const outDistU = computeEdtPixels(maskU, gw, gh);
    const inDistU = computeEdtPixels(invU, gw, gh);

    const clearancePx = Math.max(2.4, clearanceMm * scale);
    const parted = new Uint8Array(totalPx);
    for (let p = 0; p < totalPx; p++) {
      if (!maskK[p]) continue;
      const phiK = -inDistK[p];
      const phiU = maskU[p] ? -inDistU[p] : outDistU[p];
      if (phiU - phiK >= clearancePx) {
        parted[p] = 1;
      }
    }

    const solid = keepLargestSolidComponent(parted, gw, gh);
    if (!solid) {
      vanishedIndices.add(k);
      continue;
    }
    const loopPx = traceSingleMaskLoopPx(solid, gw, gh);
    if (!loopPx) {
      vanishedIndices.add(k);
      continue;
    }

    const rawPtsMm = loopPx.map(([px, py]) => [x0 + (px + 0.5) / scale, y0 + (py + 0.5) / scale]);
    const fitted = fitCornerPreservingBezier(rawPtsMm, fitOpts);
    const newCut = [...fitted.ptsMm];
    Object.assign(newCut, fitted);
    const origPoly = workContours[k];
    if (origPoly.compIdx !== undefined) newCut.compIdx = origPoly.compIdx;
    if (origPoly.provenance !== undefined) newCut.provenance = origPoly.provenance;
    newCut.collisionParted = true;
    outContours[k] = newCut;
    modifiedIndices.add(k);
  }

  // 4. Recompute BLEED contours for parted CUT contours so CUT/BLEED stay 100% synchronized
  const hasBleeds = bleedOffsetMm > 0.05 && workBleeds.length === n;
  const outBleeds = hasBleeds ? [...workBleeds] : workBleeds;
  if (hasBleeds && modifiedIndices.size > 0) {
    for (const k of modifiedIndices) {
      const cutPoly = outContours[k];
      let newBleed = null;
      try {
        newBleed = clipper2GenerateBleedFromCutMm(cutPoly, bleedOffsetMm, { fitErrorMm: 0.012 });
      } catch {
        newBleed = null;
      }
      if (!newBleed) {
        try {
          newBleed = precisionBleedFromCut(cutPoly, bleedOffsetMm, fitOpts);
        } catch {
          newBleed = null;
        }
      }
      if (!newBleed) {
        newBleed = buildPureJsPrecisionBleedFromCut(cutPoly, bleedOffsetMm, fitOpts);
      }
      if (!newBleed) {
        try {
          newBleed = offsetPolygonAndFitBezierMm(cutPoly, bleedOffsetMm, fitOpts);
        } catch {
          newBleed = outBleeds[k];
        }
      }
      if (newBleed) {
        if (cutPoly.compIdx !== undefined) newBleed.compIdx = cutPoly.compIdx;
        outBleeds[k] = newBleed;
      }
    }
  }

  let finalContours = outContours;
  let finalBleeds = outBleeds;
  let finalReport = workBleedReport;
  if (vanishedIndices.size > 0) {
    finalContours = [];
    finalBleeds = [];
    finalReport = [];
    for (let i = 0; i < n; i++) {
      if (vanishedIndices.has(i)) continue;
      finalContours.push(outContours[i]);
      if (outBleeds[i]) finalBleeds.push(outBleeds[i]);
      if (workBleedReport[i]) finalReport.push(workBleedReport[i]);
    }
  }

  finalContours.bleedContoursMm = finalBleeds;
  finalContours.bleedReport = finalReport;
  finalContours.provenance = contoursMm.provenance;
  finalContours.groupingReport = contoursMm.groupingReport;
  if (contoursMm.rawOutlineLoopsMm !== undefined) finalContours.rawOutlineLoopsMm = contoursMm.rawOutlineLoopsMm;
  if (contoursMm.printedOutlineMaskInfo !== undefined) finalContours.printedOutlineMaskInfo = contoursMm.printedOutlineMaskInfo;
  finalContours.collisionResolvedCount = modifiedIndices.size + droppedNested.size + vanishedIndices.size;
  finalContours.validation = validateContoursGeometry(finalContours, finalBleeds, totalWidthMm, totalHeightMm, {
    targetBleedMm: bleedOffsetMm > 0.05 ? bleedOffsetMm : null,
  });

  return finalContours;
}

/**
 * Geometric Vector Knife Splitter ("✂️ Tách tem"):
 * Cleanly severs any CUT contour crossed from side to side by one or more user knife polylines (`splitStrokesMm`),
 * even when two close sub-items (< 3mm apart) were grouped together by `groupStickerComponents`.
 * Original artwork pixels are untouched; each split piece receives a smooth closed Bézier CUT + re-synced BLEED.
 */
export function splitContoursByKnifeStrokesMm(
  contoursMm,
  splitStrokesMm = [],
  {
    totalWidthMm = 210,
    totalHeightMm = 297,
    bleedOffsetMm = 0,
    minPieceAreaMm2 = 3.5,
    simplifyMm = 0.14,
    cornerAngleDeg = 130,
    smoothLevel = 1,
    detailMode = 'standard',
  } = {}
) {
  if (!Array.isArray(contoursMm) || contoursMm.length === 0) return contoursMm;
  if (!Array.isArray(splitStrokesMm) || splitStrokesMm.length === 0) return contoursMm;

  const validStrokes = [];
  for (const s of splitStrokesMm) {
    const pts = Array.isArray(s?.pointsMm) ? s.pointsMm : Array.isArray(s) ? s : null;
    if (!pts || pts.length < 2) continue;
    const b = polyBoundsMm(pts);
    const radiusMm = Math.max(0.28, Math.min(1.2, (Number(s?.radiusMm) || 0.8) * 0.45));
    validStrokes.push({ pts, box: b, radiusMm });
  }
  if (validStrokes.length === 0) return contoursMm;

  const oldBleeds = Array.isArray(contoursMm.bleedContoursMm) ? contoursMm.bleedContoursMm : [];
  const hasBleeds = oldBleeds.length === contoursMm.length;
  const fitOpts = {
    simplifyTolMm: Math.max(0.08, Math.min(0.22, Number(simplifyMm) || 0.14)),
    cornerAngleDeg: Number(cornerAngleDeg) || 130,
    smoothPasses: Math.max(1, Math.min(3, Number(smoothLevel) || 1)),
    detailMode,
  };

  let maxCompIdx = contoursMm.reduce(
    (mx, p, idx) => Math.max(mx, Number.isFinite(p?.compIdx) ? p.compIdx : idx),
    0
  );
  let didSplitAny = false;
  const outContours = [];
  const outBleeds = [];

  for (let i = 0; i < contoursMm.length; i++) {
    const poly = contoursMm[i];
    const ring = flattenContourRingMm(poly);
    if (ring.length < 3) {
      outContours.push(poly);
      if (hasBleeds) outBleeds.push(oldBleeds[i]);
      continue;
    }
    const pb = polyBoundsMm(ring);
    const hittingStrokes = validStrokes.filter(
      (st) =>
        !(
          st.box.maxX + st.radiusMm < pb.minX ||
          pb.maxX < st.box.minX - st.radiusMm ||
          st.box.maxY + st.radiusMm < pb.minY ||
          pb.maxY < st.box.minY - st.radiusMm
        )
    );
    if (hittingStrokes.length === 0) {
      outContours.push(poly);
      if (hasBleeds) outBleeds.push(oldBleeds[i]);
      continue;
    }

    const padMm = 2.0;
    const x0 = pb.minX - padMm;
    const y0 = pb.minY - padMm;
    const wMm = pb.w + padMm * 2;
    const hMm = pb.h + padMm * 2;
    const scale = Math.min(9.5, Math.sqrt(420000 / Math.max(1, wMm * hMm)), 1500 / Math.max(1, wMm, hMm));
    const gw = Math.max(16, Math.ceil(wMm * scale));
    const gh = Math.max(16, Math.ceil(hMm * scale));
    const totalPx = gw * gh;

    const mask = new Uint8Array(totalPx);
    rasterizeRingOntoMask(ring, mask, gw, gh, x0, y0, scale);

    // Carve each intersecting knife polyline through the contour mask
    for (const st of hittingStrokes) {
      const radPx = Math.max(2, Math.round(st.radiusMm * scale));
      const r2 = radPx * radPx;
      for (let k = 0; k + 1 < st.pts.length; k++) {
        const ax = (st.pts[k][0] - x0) * scale;
        const ay = (st.pts[k][1] - y0) * scale;
        const bx = (st.pts[k + 1][0] - x0) * scale;
        const by = (st.pts[k + 1][1] - y0) * scale;
        const segLen = Math.hypot(bx - ax, by - ay);
        const steps = Math.max(1, Math.ceil(segLen * 1.8));
        for (let sIdx = 0; sIdx <= steps; sIdx++) {
          const u = sIdx / steps;
          const cx = Math.round(ax + (bx - ax) * u);
          const cy = Math.round(ay + (by - ay) * u);
          for (let dy = -radPx; dy <= radPx; dy++) {
            const ny = cy + dy;
            if (ny < 0 || ny >= gh) continue;
            const row = ny * gw;
            for (let dx = -radPx; dx <= radPx; dx++) {
              if (dx * dx + dy * dy <= r2) {
                const nx = cx + dx;
                if (nx >= 0 && nx < gw) mask[row + nx] = 0;
              }
            }
          }
        }
      }
    }

    // Extract all surviving connected pieces >= minPieceAreaMm2
    const labels = new Int32Array(totalPx);
    const q = new Int32Array(totalPx);
    const minAreaPx = Math.max(12, Math.round(minPieceAreaMm2 * scale * scale));
    const pieceLabels = [];
    let curLabel = 0;

    for (let p = 0; p < totalPx; p++) {
      if (!mask[p] || labels[p]) continue;
      curLabel++;
      let head = 0;
      let tail = 0;
      labels[p] = curLabel;
      q[tail++] = p;
      let sumY = 0;
      let sumX = 0;
      while (head < tail) {
        const cur = q[head++];
        const cx = cur % gw;
        const cy = (cur - cx) / gw;
        sumX += cx;
        sumY += cy;
        if (cx > 0 && mask[cur - 1] && !labels[cur - 1]) { labels[cur - 1] = curLabel; q[tail++] = cur - 1; }
        if (cx + 1 < gw && mask[cur + 1] && !labels[cur + 1]) { labels[cur + 1] = curLabel; q[tail++] = cur + 1; }
        if (cy > 0 && mask[cur - gw] && !labels[cur - gw]) { labels[cur - gw] = curLabel; q[tail++] = cur - gw; }
        if (cy + 1 < gh && mask[cur + gw] && !labels[cur + gw]) { labels[cur + gw] = curLabel; q[tail++] = cur + gw; }
      }
      if (tail >= minAreaPx) {
        pieceLabels.push({ label: curLabel, areaPx: tail, cx: sumX / tail, cy: sumY / tail });
      }
    }

    if (pieceLabels.length < 2) {
      outContours.push(poly);
      if (hasBleeds) outBleeds.push(oldBleeds[i]);
      continue;
    }

    // Sort split pieces top-to-bottom, left-to-right
    pieceLabels.sort((a, b) => (Math.abs(a.cy - b.cy) > 12 ? a.cy - b.cy : a.cx - b.cx));
    const tracedPieces = [];
    for (let pIdx = 0; pIdx < pieceLabels.length; pIdx++) {
      const pl = pieceLabels[pIdx];
      const subMask = new Uint8Array(totalPx);
      for (let p = 0; p < totalPx; p++) {
        if (labels[p] === pl.label) subMask[p] = 1;
      }
      const extBg = floodFillExteriorBg(subMask, gw, gh);
      for (let p = 0; p < totalPx; p++) subMask[p] = extBg[p] ? 0 : 1;
      const loopPx = traceSingleMaskLoopPx(subMask, gw, gh);
      if (!loopPx) continue;
      const rawPtsMm = loopPx.map(([px, py]) => [x0 + (px + 0.5) / scale, y0 + (py + 0.5) / scale]);
      const fitted = fitCornerPreservingBezier(rawPtsMm, fitOpts);
      const newCut = [...fitted.ptsMm];
      Object.assign(newCut, fitted);
      newCut.compIdx = pIdx === 0 && poly.compIdx !== undefined ? poly.compIdx : ++maxCompIdx;
      newCut.provenance = poly.provenance;
      newCut.splitPiece = true;
      tracedPieces.push(newCut);
    }

    if (tracedPieces.length < 2) {
      outContours.push(poly);
      if (hasBleeds) outBleeds.push(oldBleeds[i]);
      continue;
    }

    didSplitAny = true;
    for (const cutPiece of tracedPieces) {
      outContours.push(cutPiece);
      if (hasBleeds) {
        let bPiece = null;
        if (bleedOffsetMm > 0.05) {
          try {
            bPiece = clipper2GenerateBleedFromCutMm(cutPiece, bleedOffsetMm, { fitErrorMm: 0.012 });
          } catch {
            bPiece = null;
          }
          if (!bPiece) {
            try {
              bPiece = precisionBleedFromCut(cutPiece, bleedOffsetMm, fitOpts);
            } catch {
              bPiece = null;
            }
          }
          if (!bPiece) {
            bPiece = buildPureJsPrecisionBleedFromCut(cutPiece, bleedOffsetMm, fitOpts);
          }
        }
        if (!bPiece) {
          bPiece = expandPolyOutwardMm(cutPiece, Math.max(0.5, bleedOffsetMm));
        }
        bPiece.compIdx = cutPiece.compIdx;
        outBleeds.push(bPiece);
      }
    }
  }

  if (!didSplitAny) return contoursMm;

  if (hasBleeds) outContours.bleedContoursMm = outBleeds;
  outContours.bleedReport = contoursMm.bleedReport;
  outContours.groupingReport = contoursMm.groupingReport;
  outContours.provenance = contoursMm.provenance;
  outContours.validation = validateContoursGeometry(
    outContours,
    hasBleeds ? outBleeds : [],
    totalWidthMm,
    totalHeightMm,
    { targetBleedMm: bleedOffsetMm > 0.05 ? bleedOffsetMm : null }
  );
  return outContours;
}

/**
 * Upgrade any array of CUT contours (e.g. from raster tracing with bleedOffsetMm: 0)
 * by generating exact 64-bit Clipper2 BLEED contours + exact neighbor-CUT bleed clamping.
 * Eliminates the legacy 16M-pixel bitmap budget cap on 50+ sticker sheets and large banners,
 * and guarantees 0 bleed self-intersections with <= 0.005 mm radial accuracy.
 */
export function upgradeRasterBleedsWithClipper2(
  tracedContours,
  totalWidthMm = 210,
  totalHeightMm = 297,
  bleedOffsetMm = 0,
  { clampNeighborBleeds = true } = {}
) {
  if (!Array.isArray(tracedContours)) return tracedContours;
  const bMm = Number(bleedOffsetMm) || 0;
  if (tracedContours.length === 0 || bMm <= 0.05) {
    tracedContours.bleedContoursMm = [];
    tracedContours.bleedReport = [];
    tracedContours.validation = validateContoursGeometry(
      tracedContours,
      [],
      totalWidthMm,
      totalHeightMm,
      { targetBleedMm: null }
    );
    return tracedContours;
  }

  const rawBleeds = [];
  const bleedReport = [];
  for (let i = 0; i < tracedContours.length; i++) {
    const cut = tracedContours[i];
    let bleed = null;
    try {
      bleed = clipper2GenerateBleedFromCutMm(cut, bMm, { maxBezierErrorMm: 0.005 });
    } catch {
      bleed = null;
    }
    if (!bleed) {
      bleed = buildPureJsPrecisionBleedFromCut(cut, bMm, {}) || expandPolyOutwardMm(cut, bMm);
    }
    if (bleed) {
      bleed.compIdx = cut.compIdx !== undefined ? cut.compIdx : i;
    }
    rawBleeds.push(bleed);
    bleedReport.push({
      stickerIndex: i,
      compIdx: cut.compIdx !== undefined ? cut.compIdx : i,
      targetBleedMm: bMm,
      engine: String(bleed?.fallbackMethod || '').startsWith('clipper2') ? 'clipper2' : 'fallback',
      clampedToNeighbor: false,
      invalid: !bleed || bleed.length < 3,
    });
  }

  const clampedBleeds =
    clampNeighborBleeds && tracedContours.length >= 2
      ? clipper2ClampBleedsAgainstNeighborCutsMm(tracedContours, rawBleeds, {
        minClearanceMm: 0.15,
        maxBezierErrorMm: 0.005,
      })
      : rawBleeds;

  for (let i = 0; i < clampedBleeds.length; i++) {
    if (clampedBleeds[i]?.sourceMeta?.clampedToNeighbor && bleedReport[i]) {
      bleedReport[i].clampedToNeighbor = true;
    }
  }

  tracedContours.bleedContoursMm = clampedBleeds;
  tracedContours.bleedReport = bleedReport;
  tracedContours.validation = validateContoursGeometry(
    tracedContours,
    clampedBleeds,
    totalWidthMm,
    totalHeightMm,
    { targetBleedMm: bMm }
  );
  return tracedContours;
}

/**
 * Read embedded physical DPI from a PNG file's `pHYs` chunk (unitSpecifier === 1 -> pixels per meter).
 * Returns `{ dpiX, dpiY }` if present and sane (50..2400 DPI), otherwise `null`.
 */
export function readPngPhysicalDpi(bytes) {
  if (!bytes || bytes.length < 33) return null;
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d || bytes[5] !== 0x0a || bytes[6] !== 0x1a || bytes[7] !== 0x0a
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8;
  while (pos + 12 <= bytes.length) {
    const len = view.getUint32(pos, false);
    const t0 = bytes[pos + 4];
    const t1 = bytes[pos + 5];
    const t2 = bytes[pos + 6];
    const t3 = bytes[pos + 7];
    // 'pHYs' = 0x70 0x48 0x59 0x73
    if (t0 === 0x70 && t1 === 0x48 && t2 === 0x59 && t3 === 0x73 && len === 9 && pos + 8 + 9 <= bytes.length) {
      const ppuX = view.getUint32(pos + 8, false);
      const ppuY = view.getUint32(pos + 12, false);
      const unit = bytes[pos + 16];
      if (unit === 1 && ppuX > 0 && ppuY > 0) {
        const dpiX = Math.round(ppuX * 0.0254);
        const dpiY = Math.round(ppuY * 0.0254);
        if (dpiX >= 50 && dpiX <= 2400 && dpiY >= 50 && dpiY <= 2400) {
          return { dpiX, dpiY };
        }
      }
      return null;
    }
    // Stop at IDAT or IEND
    if ((t0 === 0x49 && t1 === 0x44 && t2 === 0x41 && t3 === 0x54) || (t0 === 0x49 && t1 === 0x45 && t2 === 0x4e && t3 === 0x44)) {
      break;
    }
    pos += 12 + len;
  }
  return null;
}

/**
 * Check whether an uploaded raster canvas has a transparent background (e.g. cut-ready PNG with alpha=0 corners).
 */
export function detectTransparentArtworkCanvas(surface) {
  const buf = readRgbaBuffer(surface);
  if (!buf || buf.width < 4 || buf.height < 4) return false;
  const { width: w, height: h, data } = buf;
  const corners = [
    0,
    (w - 1) * 4,
    (h - 1) * w * 4,
    (h * w - 1) * 4,
  ];
  const cornersTransparent = corners.every((idx) => data[idx + 3] < 30);
  if (!cornersTransparent) return false;
  // Also ensure there are actual opaque artwork pixels so empty canvases don't trigger falsely
  const stride = Math.max(1, Math.floor((w * h) / 4000));
  let opaqueHits = 0;
  for (let p = 0; p < w * h; p += stride) {
    if (data[p * 4 + 3] >= 200) {
      opaqueHits++;
      if (opaqueHits >= 8) return true;
    }
  }
  return false;
}

/**
 * Extract enclosed interior transparent holes (alpha < 64 completely surrounded by opaque artwork,
 * e.g. oval punch-out holes, letter-O cavities, hang-holes) from a transparent PNG/canvas
 * and attach them as smooth Schneider-Bézier CCW `holesMm` onto their owning CUT contours.
 *
 * Strictly ignores opaque white interior artwork (alpha >= 128) so white bellies, letters,
 * or paper flaps on stickers are NEVER misclassified as cut-out holes.
 */
export function attachRasterInteriorHolesMm(
  sourceCanvas,
  contoursMm,
  totalWidthMm,
  totalHeightMm,
  {
    offsetMm = 0,
    minHoleAreaMm2 = 5.0,
    alphaHoleThreshold = 64,
    alphaOpaqueThreshold = 128,
  } = {}
) {
  if (!sourceCanvas || !Array.isArray(contoursMm) || contoursMm.length === 0) return contoursMm;
  if (!(totalWidthMm > 0) || !(totalHeightMm > 0)) return contoursMm;
  const buf = readRgbaBuffer(sourceCanvas);
  if (!buf || buf.width < 8 || buf.height < 8) return contoursMm;

  const { width: w, height: h, data } = buf;
  const totalPx = w * h;
  const pxPerMmX = w / totalWidthMm;
  const pxPerMmY = h / totalHeightMm;
  const mm2PerPx = 1 / (pxPerMmX * pxPerMmY);

  // Build opaque mask and check if any transparent pixels exist at all
  const opaque = new Uint8Array(totalPx);
  let transparentCount = 0;
  for (let p = 0; p < totalPx; p++) {
    const a = data[p * 4 + 3];
    if (a >= alphaOpaqueThreshold) {
      opaque[p] = 1;
    } else if (a < alphaHoleThreshold) {
      transparentCount++;
    }
  }
  if (transparentCount < 16) return contoursMm;

  // 4-connected exterior flood fill over non-opaque pixels from all 4 canvas edges
  const extBg = floodFillExteriorBg(opaque, w, h);

  // Strictly enclosed transparent cavities (alpha < alphaHoleThreshold AND unreachable from exterior)
  const holeMask = new Uint8Array(totalPx);
  let holePxTotal = 0;
  for (let p = 0; p < totalPx; p++) {
    if (!extBg[p] && data[p * 4 + 3] < alphaHoleThreshold) {
      holeMask[p] = 1;
      holePxTotal++;
    }
  }
  if (holePxTotal < 16 || holePxTotal * mm2PerPx < minHoleAreaMm2) return contoursMm;

  // Connected-component labeling of interior hole cavities
  const labels = new Int32Array(totalPx);
  const queue = new Int32Array(totalPx);
  const components = [];
  let nextLabel = 0;

  for (let p = 0; p < totalPx; p++) {
    if (!holeMask[p] || labels[p]) continue;
    nextLabel++;
    let head = 0;
    let tail = 0;
    labels[p] = nextLabel;
    queue[tail++] = p;
    let minX = w, maxX = 0, minY = h, maxY = 0;
    let sumX = 0, sumY = 0, cnt = 0;
    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % w;
      const cy = (cur - cx) / w;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;
      sumX += cx;
      sumY += cy;
      cnt++;

      if (cx > 0 && holeMask[cur - 1] && !labels[cur - 1]) {
        labels[cur - 1] = nextLabel;
        queue[tail++] = cur - 1;
      }
      if (cx + 1 < w && holeMask[cur + 1] && !labels[cur + 1]) {
        labels[cur + 1] = nextLabel;
        queue[tail++] = cur + 1;
      }
      if (cy > 0 && holeMask[cur - w] && !labels[cur - w]) {
        labels[cur - w] = nextLabel;
        queue[tail++] = cur - w;
      }
      if (cy + 1 < h && holeMask[cur + w] && !labels[cur + w]) {
        labels[cur + w] = nextLabel;
        queue[tail++] = cur + w;
      }
    }
    const areaMm2 = cnt * mm2PerPx;
    if (areaMm2 >= minHoleAreaMm2 && cnt >= 24) {
      components.push({
        label: nextLabel,
        minX,
        maxX,
        minY,
        maxY,
        cxMm: (sumX / cnt + 0.5) / pxPerMmX,
        cyMm: (sumY / cnt + 0.5) / pxPerMmY,
        areaMm2,
      });
    }
  }
  if (components.length === 0) return contoursMm;

  // Precompute outer rings + areas for ownership matching
  const outerRings = contoursMm.map((c) => flattenContourRingMm(c));
  const outerAreas = outerRings.map((r) => {
    let a = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
    }
    return Math.abs(a) * 0.5;
  });

  const effOff = Number(offsetMm) || 0;
  for (const comp of components) {
    // Match smallest enclosing outer contour
    let ownerIdx = -1;
    let ownerArea = Infinity;
    for (let i = 0; i < outerRings.length; i++) {
      if (outerRings[i].length < 3 || outerAreas[i] <= comp.areaMm2 * 1.25) continue;
      if (pointInPolygonMm(outerRings[i], comp.cxMm, comp.cyMm) && outerAreas[i] < ownerArea) {
        ownerArea = outerAreas[i];
        ownerIdx = i;
      }
    }
    if (ownerIdx < 0) continue;

    // Extract padded local binary mask for crisp loop tracing
    const pad = 3;
    const lx0 = Math.max(0, comp.minX - pad);
    const ly0 = Math.max(0, comp.minY - pad);
    const lx1 = Math.min(w - 1, comp.maxX + pad);
    const ly1 = Math.min(h - 1, comp.maxY + pad);
    const lw = lx1 - lx0 + 1;
    const lh = ly1 - ly0 + 1;
    const localMask = new Uint8Array(lw * lh);
    for (let y = ly0; y <= ly1; y++) {
      const srcRow = y * w;
      const dstRow = (y - ly0) * lw;
      for (let x = lx0; x <= lx1; x++) {
        if (labels[srcRow + x] === comp.label) {
          localMask[dstRow + (x - lx0)] = 1;
        }
      }
    }

    // Fill any tiny islands inside the hole mask so the hole loop is clean & simple
    const locExt = floodFillExteriorBg(localMask, lw, lh);
    for (let p = 0; p < lw * lh; p++) localMask[p] = locExt[p] ? 0 : 1;

    const loopPx = traceSingleMaskLoopPx(localMask, lw, lh);
    if (!loopPx || loopPx.length < 4) continue;

    // Gentle 2-pass Chaikin/Laplacian sub-pixel smoothing to eliminate 1px staircase before Clipper2 + Schneider Bezier
    let ptsMm = loopPx.map(([px, py]) => [(lx0 + px + 0.5) / pxPerMmX, (ly0 + py + 0.5) / pxPerMmY]);
    for (let pass = 0; pass < 2; pass++) {
      const m = ptsMm.length;
      const next = new Array(m);
      for (let k = 0; k < m; k++) {
        const pPrev = ptsMm[(k - 1 + m) % m];
        const pCurr = ptsMm[k];
        const pNext = ptsMm[(k + 1) % m];
        next[k] = [
          pPrev[0] * 0.25 + pCurr[0] * 0.5 + pNext[0] * 0.25,
          pPrev[1] * 0.25 + pCurr[1] * 0.5 + pNext[1] * 0.25,
        ];
      }
      ptsMm = next;
    }

    // Expanding outer cut by +offsetMm shrinks interior hole by -offsetMm (matching Illustrator Offset Path)
    const built = clipper2OffsetContourMm(ptsMm, -effOff, {
      joinType: 'round',
      maxBezierErrorMm: 0.015,
      cornerAngleDeg: 35,
      offsetHoles: false,
    });
    if (!built || built.length < 3) continue;

    // Enforce CCW winding for interior hole (opposite CW outer contour)
    let hArea2 = 0;
    for (let i = 0, j = built.length - 1; i < built.length; j = i++) {
      hArea2 += built[j][0] * built[i][1] - built[i][0] * built[j][1];
    }
    let holeOut = built;
    if (hArea2 > 0) {
      // Reverse both polygon & Bezier commands so CCW winding is preserved consistently
      const revPts = [...built].reverse();
      const revBeziers = [];
      if (Array.isArray(built.beziersMm) && built.beziersMm.length >= 2) {
        const segs = [];
        let cur = null;
        for (const cmd of built.beziersMm) {
          if (cmd.type === 'M' && cmd.to) {
            cur = cmd.to;
          } else if (cmd.type === 'L' && cur && cmd.to) {
            segs.push({ type: 'L', from: cur, to: cmd.to });
            cur = cmd.to;
          } else if (cmd.type === 'C' && cur && cmd.c1 && cmd.c2 && cmd.to) {
            segs.push({ type: 'C', from: cur, c1: cmd.c1, c2: cmd.c2, to: cmd.to });
            cur = cmd.to;
          }
        }
        if (segs.length > 0) {
          revBeziers.push({ type: 'M', to: segs[segs.length - 1].to });
          for (let s = segs.length - 1; s >= 0; s--) {
            const sg = segs[s];
            if (sg.type === 'L') {
              revBeziers.push({ type: 'L', to: sg.from });
            } else {
              revBeziers.push({ type: 'C', c1: sg.c2, c2: sg.c1, to: sg.from });
            }
          }
        }
      }
      holeOut = revPts;
      holeOut.beziersMm = revBeziers.length >= 2 ? revBeziers : buildLineBeziersFromPoly(revPts);
    }

    holeOut.closed = true;
    holeOut.isHole = true;
    holeOut.winding = 'CCW';
    holeOut.compIdx = contoursMm[ownerIdx].compIdx ?? ownerIdx;
    holeOut.provenance = contoursMm[ownerIdx].provenance;

    if (!Array.isArray(contoursMm[ownerIdx].holesMm)) {
      contoursMm[ownerIdx].holesMm = [];
    }
    contoursMm[ownerIdx].holesMm.push(holeOut);
  }

  return contoursMm;
}
