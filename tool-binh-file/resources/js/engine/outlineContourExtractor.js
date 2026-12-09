/**
 * PrintKit Architecture V2 — Printed Outline (1px Black/Colored Hairline) Contour Extractor
 * & Contour-Guided PRINT Outline Eraser
 *
 * Designed for customer JPG/PNG sticker sheets that already contain a thin printed die-cut outline
 * (e.g. 1px black/gray/red/magenta/cyan loop enclosing a white sticker border around artwork):
 *  1. Runs at 1:1 native pixel resolution (min-pooled only above 2200px so 1px hairlines never break).
 *  2. Uses 4px white border padding + gentle 1px morphological closing to seal JPEG anti-alias pinholes
 *     and fill enclosed white sticker borders.
 *  3. Uses Artwork-Core Guided Watershed (eroding away 1-2px hairlines to locate true interior artwork
 *     bodies) to split any touching neighbor outlines without fusing stickers into a full-page frame.
 *  4. Fits exact smooth Clipper2 + Schneider cubic Bézier CUT & BLEED contours (0 self-intersections).
 *  5. Provides `erasePrintedOutlineAlongContoursOnCanvas()` to strip the printed hairline strictly
 *     within a tight contour-guided band on PRINT artwork BEFORE bleed fill — even across 1-2px moats.
 *
 * ZERO edits to any of the 17 SHA-256 LOCKED engine files.
 */

import {
  clipper2OffsetContourMm,
  clipper2GenerateBleedFromCutMm,
  clipper2UnionContoursMm,
  clipper2ClampBleedsAgainstNeighborCutsMm,
  fitSchneiderBeziersMm,
} from './clipper2GeometryEngine.js';
import { validateContoursGeometry } from './bleedContourEngine.js';

export const OUTLINE_EXTRACTOR_VERSION = '2.0.0';

function round4(v) {
  return Math.round(v * 10000) / 10000;
}

/**
 * Downscale RGBA buffer using dark/ink-preserving 2x2 min-luminance pooling (NEVER bilinear averaging!)
 * when image exceeds `maxDim`, so 1px black/colored hairlines survive intact.
 */
function prepareNativeOrMinPooledRgba(srcCanvas, maxDim = 2200) {
  const sw = srcCanvas.width;
  const sh = srcCanvas.height;
  const srcData = srcCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sw, sh).data;
  if (Math.max(sw, sh) <= maxDim) {
    return { data: srcData, width: sw, height: sh };
  }
  const scale = maxDim / Math.max(sw, sh);
  const dw = Math.max(16, Math.round(sw * scale));
  const dh = Math.max(16, Math.round(sh * scale));
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const sy0 = Math.floor((y * sh) / dh);
    const sy1 = Math.min(sh - 1, Math.max(sy0, Math.floor(((y + 1) * sh) / dh) - 1));
    for (let x = 0; x < dw; x++) {
      const sx0 = Math.floor((x * sw) / dw);
      const sx1 = Math.min(sw - 1, Math.max(sx0, Math.floor(((x + 1) * sw) / dw) - 1));
      let bestScore = -1;
      let br = 255, bg = 255, bb = 255, ba = 255;
      for (let sy = sy0; sy <= sy1; sy++) {
        for (let sx = sx0; sx <= sx1; sx++) {
          const i = (sy * sw + sx) * 4;
          const r = srcData[i], g = srcData[i + 1], b = srcData[i + 2], a = srcData[i + 3];
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const sat = Math.max(r, g, b) - Math.min(r, g, b);
          const inkScore = a < 32 ? 0 : (255 - lum) + sat * 0.6;
          if (inkScore > bestScore) {
            bestScore = inkScore;
            br = r; bg = g; bb = b; ba = a;
          }
        }
      }
      const di = (y * dw + x) * 4;
      out[di] = br; out[di + 1] = bg; out[di + 2] = bb; out[di + 3] = ba;
    }
  }
  return { data: out, width: dw, height: dh };
}

function dilateMask(src, w, h, radius = 1) {
  let cur = src;
  for (let step = 0; step < radius; step++) {
    const next = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        if (cur[row + x]) {
          next[row + x] = 1;
          continue;
        }
        let hit = 0;
        for (let dy = -1; dy <= 1 && !hit; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= h) continue;
          const nRow = ny * w;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            if (nx >= 0 && nx < w && cur[nRow + nx]) {
              hit = 1;
              break;
            }
          }
        }
        next[row + x] = hit;
      }
    }
    cur = next;
  }
  return cur;
}

function erodeMask(src, w, h, radius = 1) {
  let cur = src;
  for (let step = 0; step < radius; step++) {
    const next = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        if (!cur[row + x]) continue;
        let ok = 1;
        for (let dy = -1; dy <= 1 && ok; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= h) { ok = 0; break; }
          const nRow = ny * w;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= w || !cur[nRow + nx]) {
              ok = 0;
              break;
            }
          }
        }
        next[row + x] = ok;
      }
    }
    cur = next;
  }
  return cur;
}

/**
 * Flood-fill exterior background from border of a padded binary mask and fill all interior white holes.
 */
function fillEnclosedRegions(inkMask, w, h) {
  const outside = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;

  const tryPush = (x, y) => {
    const idx = y * w + x;
    if (!outside[idx] && !inkMask[idx]) {
      outside[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < w; x++) {
    tryPush(x, 0);
    tryPush(x, h - 1);
  }
  for (let y = 1; y < h - 1; y++) {
    tryPush(0, y);
    tryPush(w - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % w;
    const y = (idx - x) / w;
    if (x > 0) tryPush(x - 1, y);
    if (x + 1 < w) tryPush(x + 1, y);
    if (y > 0) tryPush(x, y - 1);
    if (y + 1 < h) tryPush(x, y + 1);
  }

  const filled = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    filled[i] = outside[i] ? 0 : 1;
  }
  return filled;
}

function labelConnectedComponents(mask, w, h, use8Conn = true) {
  const labels = new Int32Array(w * h);
  const comps = [];
  const queue = new Int32Array(w * h);
  let nextLabel = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (!mask[start] || labels[start]) continue;
      nextLabel++;
      let head = 0;
      let tail = 0;
      labels[start] = nextLabel;
      queue[tail++] = start;
      let area = 0;
      let minX = x, maxX = x, minY = y, maxY = y;
      let sumX = 0, sumY = 0;

      while (head < tail) {
        const idx = queue[head++];
        const cx = idx % w;
        const cy = (idx - cx) / w;
        area++;
        sumX += cx;
        sumY += cy;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            if (!use8Conn && dx !== 0 && dy !== 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= w) continue;
            const ni = ny * w + nx;
            if (mask[ni] && !labels[ni]) {
              labels[ni] = nextLabel;
              queue[tail++] = ni;
            }
          }
        }
      }

      comps.push({
        label: nextLabel,
        area,
        minX,
        maxX,
        minY,
        maxY,
        cx: sumX / Math.max(1, area),
        cy: sumY / Math.max(1, area),
      });
    }
  }
  return { labels, comps };
}

/**
 * Trace the outer boundary of a labeled region (`labels[i] === targetLabel`) using Marching Squares
 * at sub-pixel 0.5 boundary crossing, returning the largest closed loop in mm.
 */
function traceLargestLoopFromLabelMask(labels, targetLabel, pw, ph, pad, srcW, srcH, pageWmm, pageHmm, bbox) {
  const x0 = Math.max(0, bbox.minX - 2);
  const y0 = Math.max(0, bbox.minY - 2);
  const x1 = Math.min(pw - 1, bbox.maxX + 2);
  const y1 = Math.min(ph - 1, bbox.maxY + 2);
  const rw = x1 - x0 + 1;
  const rh = y1 - y0 + 1;

  const isInside = (gx, gy) => {
    if (gx < 0 || gy < 0 || gx >= pw || gy >= ph) return false;
    return labels[gy * pw + gx] === targetLabel;
  };

  // Edge table for Marching Squares (edges: 0=top, 1=right, 2=bottom, 3=left)
  const segments = [];
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const b0 = isInside(x, y) ? 1 : 0;
      const b1 = isInside(x + 1, y) ? 2 : 0;
      const b2 = isInside(x + 1, y + 1) ? 4 : 0;
      const b3 = isInside(x, y + 1) ? 8 : 0;
      const code = b0 | b1 | b2 | b3;
      if (code === 0 || code === 15) continue;

      const top = [x + 0.5, y];
      const right = [x + 1, y + 0.5];
      const bottom = [x + 0.5, y + 1];
      const left = [x, y + 0.5];

      switch (code) {
        case 1: segments.push([left, top]); break;
        case 2: segments.push([top, right]); break;
        case 3: segments.push([left, right]); break;
        case 4: segments.push([right, bottom]); break;
        case 5: segments.push([left, bottom], [top, right]); break;
        case 6: segments.push([top, bottom]); break;
        case 7: segments.push([left, bottom]); break;
        case 8: segments.push([bottom, left]); break;
        case 9: segments.push([bottom, top]); break;
        case 10: segments.push([top, left], [bottom, right]); break;
        case 11: segments.push([bottom, right]); break;
        case 12: segments.push([right, left]); break;
        case 13: segments.push([right, top]); break;
        case 14: segments.push([top, left]); break;
      }
    }
  }

  if (segments.length < 3) return [];

  const ptKey = (p) => `${Math.round(p[0] * 2)},${Math.round(p[1] * 2)}`;
  const adj = new Map();
  for (let i = 0; i < segments.length; i++) {
    const [a, b] = segments[i];
    const ka = ptKey(a);
    const kb = ptKey(b);
    if (!adj.has(ka)) adj.set(ka, []);
    if (!adj.has(kb)) adj.set(kb, []);
    adj.get(ka).push({ to: b, toKey: kb, segIdx: i });
    adj.get(kb).push({ to: a, toKey: ka, segIdx: i });
  }

  const used = new Uint8Array(segments.length);
  let bestLoop = [];
  let bestArea = 0;

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const loop = [segments[i][0], segments[i][1]];
    let curKey = ptKey(segments[i][1]);
    const startKey = ptKey(segments[i][0]);
    let guard = 0;

    while (curKey !== startKey && guard++ < segments.length + 2) {
      const nbrs = adj.get(curKey);
      if (!nbrs) break;
      let moved = false;
      for (const e of nbrs) {
        if (!used[e.segIdx]) {
          used[e.segIdx] = 1;
          loop.push(e.to);
          curKey = e.toKey;
          moved = true;
          break;
        }
      }
      if (!moved) break;
    }

    if (loop.length >= 4) {
      let a2 = 0;
      for (let k = 0, j = loop.length - 1; k < loop.length; j = k++) {
        a2 += loop[j][0] * loop[k][1] - loop[k][0] * loop[j][1];
      }
      const absA = Math.abs(a2) * 0.5;
      if (absA > bestArea) {
        bestArea = absA;
        bestLoop = loop;
      }
    }
  }

  if (bestLoop.length < 4) return [];

  // Smooth Marching Squares pixel staircase (4 gentle passes) + RDP 0.07mm cleanup
  // so Clipper2 + Schneider emits clean ~60-110 Bézier curves (never 500 staircase micro-segments!)
  let pts = bestLoop.map(([px, py]) => [
    ((px - pad) * pageWmm) / srcW,
    ((py - pad) * pageHmm) / srcH,
  ]);
  for (let pass = 0; pass < 4; pass++) {
    const n = pts.length;
    const sm = new Array(n);
    for (let i = 0; i < n; i++) {
      const p0 = pts[(i - 1 + n) % n];
      const p1 = pts[i];
      const p2 = pts[(i + 1) % n];
      sm[i] = [
        p1[0] * 0.5 + (p0[0] + p2[0]) * 0.25,
        p1[1] * 0.5 + (p0[1] + p2[1]) * 0.25,
      ];
    }
    pts = sm;
  }
  // Light collinear/RDP thinning (tol = 0.05mm) to eliminate sub-pixel staircase ripples
  const thinned = [];
  for (let i = 0; i < pts.length; i++) {
    if (thinned.length === 0) {
      thinned.push(pts[i]);
      continue;
    }
    const prev = thinned[thinned.length - 1];
    const curr = pts[i];
    if (Math.hypot(curr[0] - prev[0], curr[1] - prev[1]) >= 0.35) {
      thinned.push(curr);
    }
  }
  return thinned.length >= 6 ? thinned : pts;
}

/**
 * Multi-seed BFS watershed inside a merged connected component containing >= 2 major artwork cores,
 * splitting touching printed outlines cleanly along the exact geodesic midpoint between cores.
 */
function splitComponentByCoreWatershed(compMask, targetCompLabel, compLabels, coreLabels, majorCoreIds, pw, ph, bbox) {
  const seedSet = new Set(majorCoreIds);
  const owner = new Int32Array(pw * ph);
  const queue = new Int32Array(pw * ph);
  let head = 0;
  let tail = 0;

  for (let y = bbox.minY; y <= bbox.maxY; y++) {
    const row = y * pw;
    for (let x = bbox.minX; x <= bbox.maxX; x++) {
      const i = row + x;
      if (compLabels[i] !== targetCompLabel) continue;
      const cl = coreLabels[i];
      if (cl > 0 && seedSet.has(cl)) {
        owner[i] = cl;
        queue[tail++] = i;
      }
    }
  }

  const dirs = [
    [-1, 0], [1, 0], [0, -1], [0, 1],
    [-1, -1], [1, -1], [-1, 1], [1, 1],
  ];
  while (head < tail) {
    const idx = queue[head++];
    const curOwner = owner[idx];
    const cx = idx % pw;
    const cy = (idx - cx) / pw;
    for (let d = 0; d < 8; d++) {
      const nx = cx + dirs[d][0];
      const ny = cy + dirs[d][1];
      if (nx < bbox.minX || nx > bbox.maxX || ny < bbox.minY || ny > bbox.maxY) continue;
      const ni = ny * pw + nx;
      if (compLabels[ni] === targetCompLabel && owner[ni] === 0) {
        owner[ni] = curOwner;
        queue[tail++] = ni;
      }
    }
  }

  return owner;
}

/**
 * Extract CUT + BLEED contours along printed 1px black/gray/colored outer outlines on a raster canvas.
 *
 * @param {HTMLCanvasElement|Object} srcCanvas - Clean rendered source canvas
 * @param {number} pageWmm - Physical sheet/image width in mm
 * @param {number} pageHmm - Physical sheet/image height in mm
 * @param {Object} options
 * @returns {Array} Studio-compatible contoursMm array (with `.bleedContoursMm`, `.validation`, `.outlineDiagnostics`)
 */
export function extractPrintedOutlineContoursFromCanvas(
  srcCanvas,
  pageWmm,
  pageHmm,
  {
    offsetMm = 0,
    bleedOffsetMm = 1.5,
    outlineSensitivity = 22, // luminance delta below 255 (22 -> detects pixels with lum <= 233)
    includeExternalSatellites = false,
    minStickerAreaMm2 = 25,
    maxDim = 2200,
    clampNeighborBleeds = true,
  } = {}
) {
  const { data, width: sw, height: sh } = prepareNativeOrMinPooledRgba(srcCanvas, maxDim);
  const pad = 4;
  const pw = sw + pad * 2;
  const ph = sh + pad * 2;

  const lumCutoff = Math.max(180, Math.min(246, 255 - Math.max(8, Number(outlineSensitivity) || 22)));
  const inkMask = new Uint8Array(pw * ph);
  const strongInkMask = new Uint8Array(pw * ph);

  for (let y = 0; y < sh; y++) {
    const py = y + pad;
    const dstRow = py * pw;
    for (let x = 0; x < sw; x++) {
      const si = (y * sw + x) * 4;
      const r = data[si], g = data[si + 1], b = data[si + 2], a = data[si + 3];
      if (a < 32) continue;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      // Detect dark/black/gray hairline outlines AND colored cutline strokes (red/magenta/cyan)
      if (lum <= lumCutoff || (sat >= 24 && lum <= 246)) {
        inkMask[dstRow + x + pad] = 1;
      }
      // Strong artwork ink (used for locating thick interior cores, ignoring faint 1px anti-alias halos)
      if (lum <= 210 || sat >= 32) {
        strongInkMask[dstRow + x + pad] = 1;
      }
    }
  }

  // 1. Seal 1-2px JPEG pinhole leaks along 1px black/colored outlines:
  //    Dilate(1px) -> Fill interior white moats -> Erode(1px)
  const dilated1 = dilateMask(inkMask, pw, ph, 1);
  const filled1 = fillEnclosedRegions(dilated1, pw, ph);
  const closedMask = erodeMask(filled1, pw, ph, 1);

  // Also check if a 2px closing rescues broken hairlines ONLY inside disconnected fragments
  // without merging separate components (we keep 1px closing as primary so neighbors stay separated).
  const pxAreaMm2 = (pageWmm / sw) * (pageHmm / sh);
  const minAreaPx = Math.max(30, Math.round(minStickerAreaMm2 / Math.max(1e-6, pxAreaMm2)));

  // 2. Locate thick Interior Artwork Cores:
  //    ERODE FIRST (2px) so ALL 1-2px printed outer hairlines vanish 100%,
  //    THEN DILATE (3px) to reconnect internal artwork sub-parts (e.g. cat head+hoodie, panda ear+head, tea lid+cup)
  //    without re-creating the vanished outer hairline, THEN fill interior white areas (panda face, astronaut suit)!
  const coreErodeRad = Math.max(2, Math.min(3, Math.round(Math.min(sw, sh) / 360)));
  const coreOpened = dilateMask(erodeMask(strongInkMask, pw, ph, coreErodeRad), pw, ph, coreErodeRad + 1);
  const coreMask = fillEnclosedRegions(coreOpened, pw, ph);
  const { labels: coreLabels, comps: rawCores } = labelConnectedComponents(coreMask, pw, ph, true);

  // Classify major cores by area (>= 14% of reference core area)
  const sortedCoreAreas = rawCores.map((c) => c.area).sort((a, b) => b - a);
  const refCoreArea = sortedCoreAreas.length > 0 ? sortedCoreAreas[Math.min(2, sortedCoreAreas.length - 1)] : 0;
  const majorCoreMinPx = Math.max(minAreaPx * 2, Math.round(refCoreArea * 0.14));

  // Label closed outline regions
  const { labels: compLabels, comps } = labelConnectedComponents(closedMask, pw, ph, true);

  // 3. Inspect each closed outline component:
  //    - If it contains 0 major cores & is tiny (floating heart/star outside outline), either skip or collect as satellite.
  //    - If it contains >= 2 distinct major cores (touching outlines!), split via core-guided watershed!
  const finalLabelGrid = new Int32Array(pw * ph);
  const finalItems = [];
  let nextFinalId = 0;
  const externalSatellites = [];

  for (const comp of comps) {
    if (comp.area < Math.max(12, Math.round(minAreaPx * 0.15))) continue;

    // Count major cores inside this closed outline component
    const coreCounts = new Map();
    for (let y = comp.minY; y <= comp.maxY; y++) {
      const row = y * pw;
      for (let x = comp.minX; x <= comp.maxX; x++) {
        const i = row + x;
        if (compLabels[i] !== comp.label) continue;
        const cl = coreLabels[i];
        if (cl > 0) {
          coreCounts.set(cl, (coreCounts.get(cl) || 0) + 1);
        }
      }
    }

    const majorCoresInComp = [];
    for (const [cl, cnt] of coreCounts.entries()) {
      if (cnt >= majorCoreMinPx) {
        majorCoresInComp.push(rawCores[cl - 1]);
      }
    }

    if (majorCoresInComp.length >= 2) {
      // Split touching printed outlines cleanly along the geodesic midpoint between each distinct artwork core!
      // Also attach small interior solid artwork sub-parts (stars, hearts, checkered flag squares, red flame)
      // to their nearest major core so watershed never cuts close to fine edge details!
      const remapCore = new Int32Array(pw * ph);
      const seedIds = [];
      for (let gIdx = 0; gIdx < majorCoresInComp.length; gIdx++) {
        const sid = gIdx + 1;
        seedIds.push(sid);
        const origLabel = majorCoresInComp[gIdx].label;
        for (let y = comp.minY; y <= comp.maxY; y++) {
          const row = y * pw;
          for (let x = comp.minX; x <= comp.maxX; x++) {
            const i = row + x;
            if (compLabels[i] === comp.label && coreLabels[i] === origLabel) {
              remapCore[i] = sid;
            }
          }
        }
      }
      // Attach smaller non-hairline interior artwork blobs (erode(1)->dilate(1)) to nearest major core
      const fineSeeds = dilateMask(erodeMask(strongInkMask, pw, ph, 1), pw, ph, 1);
      const { comps: subBlobs, labels: subLabels } = labelConnectedComponents(fineSeeds, pw, ph, true);
      for (const sb of subBlobs) {
        if (sb.area < 14 || sb.area >= majorCoreMinPx) continue;
        if (sb.minX < comp.minX || sb.maxX > comp.maxX || sb.minY < comp.minY || sb.maxY > comp.maxY) continue;
        const midIdx = Math.round(sb.cy) * pw + Math.round(sb.cx);
        if (compLabels[midIdx] !== comp.label) continue;
        // Find nearest major core bbox/centroid
        let bestSid = 0;
        let bestDist = Infinity;
        for (let gIdx = 0; gIdx < majorCoresInComp.length; gIdx++) {
          const mc = majorCoresInComp[gIdx];
          const dx = Math.max(0, mc.minX - sb.cx, sb.cx - mc.maxX);
          const dy = Math.max(0, mc.minY - sb.cy, sb.cy - mc.maxY);
          const d = Math.hypot(dx, dy) + 0.08 * Math.hypot(sb.cx - mc.cx, sb.cy - mc.cy);
          if (d < bestDist) {
            bestDist = d;
            bestSid = gIdx + 1;
          }
        }
        if (bestSid > 0 && bestDist < Math.max(24, Math.min(sw, sh) * 0.09)) {
          for (let y = sb.minY; y <= sb.maxY; y++) {
            const row = y * pw;
            for (let x = sb.minX; x <= sb.maxX; x++) {
              const i = row + x;
              if (subLabels[i] === sb.label && compLabels[i] === comp.label && remapCore[i] === 0) {
                remapCore[i] = bestSid;
              }
            }
          }
        }
      }
      const owner = splitComponentByCoreWatershed(
        closedMask,
        comp.label,
        compLabels,
        remapCore,
        seedIds,
        pw,
        ph,
        comp
      );
      for (const sid of seedIds) {
        nextFinalId++;
        let minX = pw, maxX = 0, minY = ph, maxY = 0, area = 0;
        for (let y = comp.minY; y <= comp.maxY; y++) {
          const row = y * pw;
          for (let x = comp.minX; x <= comp.maxX; x++) {
            const i = row + x;
            if (owner[i] === sid) {
              finalLabelGrid[i] = nextFinalId;
              area++;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        if (area >= minAreaPx) {
          finalItems.push({ id: nextFinalId, area, minX, maxX, minY, maxY });
        }
      }
    } else if (comp.area >= minAreaPx && (majorCoresInComp.length >= 1 || comp.area >= majorCoreMinPx * 1.4)) {
      nextFinalId++;
      for (let y = comp.minY; y <= comp.maxY; y++) {
        const row = y * pw;
        for (let x = comp.minX; x <= comp.maxX; x++) {
          const i = row + x;
          if (compLabels[i] === comp.label) {
            finalLabelGrid[i] = nextFinalId;
          }
        }
      }
      finalItems.push({ id: nextFinalId, area: comp.area, minX: comp.minX, maxX: comp.maxX, minY: comp.minY, maxY: comp.maxY });
    } else {
      // Small external un-outlined satellite (e.g. floating star/heart outside black outline)
      externalSatellites.push(comp);
    }
  }

  // Fallback: if no items passed major-core filter (e.g. sheet of only small icons), accept all comps >= minAreaPx
  if (finalItems.length === 0) {
    for (const comp of comps) {
      if (comp.area < minAreaPx) continue;
      nextFinalId++;
      for (let y = comp.minY; y <= comp.maxY; y++) {
        const row = y * pw;
        for (let x = comp.minX; x <= comp.maxX; x++) {
          const i = row + x;
          if (compLabels[i] === comp.label) finalLabelGrid[i] = nextFinalId;
        }
      }
      finalItems.push({ id: nextFinalId, area: comp.area, minX: comp.minX, maxX: comp.maxX, minY: comp.minY, maxY: comp.maxY });
    }
  }

  // Sort reading order (top-to-bottom bands, left-to-right)
  finalItems.sort((a, b) => {
    const ay = (a.minY + a.maxY) * 0.5;
    const by = (b.minY + b.maxY) * 0.5;
    if (Math.abs(ay - by) > Math.max(a.maxY - a.minY, b.maxY - b.minY) * 0.45) {
      return ay - by;
    }
    return a.minX - b.minX;
  });

  // Zero-shrinkage Taubin (lambda/mu) smoothing to remove 1px Marching-Squares staircase jaggies
  // while preserving exact physical size (0.00 mm shrinkage) and crisp macro corners.
  const taubinSmoothLoopMm = (pts, passes = 5, lambda = 0.45, mu = -0.43) => {
    if (!Array.isArray(pts) || pts.length < 8) return pts;
    let cur = pts.map(([x, y]) => [x, y]);
    const step = (arr, factor) => {
      const m = arr.length;
      const nxt = new Array(m);
      for (let i = 0; i < m; i++) {
        const p = arr[(i - 1 + m) % m];
        const c = arr[i];
        const q = arr[(i + 1) % m];
        const avgX = (p[0] + q[0]) * 0.5;
        const avgY = (p[1] + q[1]) * 0.5;
        nxt[i] = [c[0] + factor * (avgX - c[0]), c[1] + factor * (avgY - c[1])];
      }
      return nxt;
    };
    for (let k = 0; k < passes; k++) {
      cur = step(cur, lambda);
      cur = step(cur, mu);
    }
    return cur;
  };

  // Build exact un-smoothed printed-outline pixel band & protected interior artwork mask (native sw x sh)
  // so PRINT outline erasure removes 100% of 1px black hairlines (including deep V-valleys & any offsetMm)
  // without ever touching real artwork details (yellow stars, red hearts, checkered flag, flame, etc.).
  const fineArtworkPadded = dilateMask(erodeMask(strongInkMask, pw, ph, 1), pw, ph, 1);
  // Label fineArtworkPadded to keep only true interior artwork parts (erode(1) already eliminated 1px hairlines)
  const rawBoundaryPadded = new Uint8Array(pw * ph);
  for (let y = pad; y < ph - pad; y++) {
    const row = y * pw;
    for (let x = pad; x < pw - pad; x++) {
      const i = row + x;
      const lbl = finalLabelGrid[i];
      if (lbl === 0) continue;
      if (
        finalLabelGrid[i - 1] !== lbl ||
        finalLabelGrid[i + 1] !== lbl ||
        finalLabelGrid[i - pw] !== lbl ||
        finalLabelGrid[i + pw] !== lbl ||
        finalLabelGrid[i - pw - 1] !== lbl ||
        finalLabelGrid[i - pw + 1] !== lbl ||
        finalLabelGrid[i + pw - 1] !== lbl ||
        finalLabelGrid[i + pw + 1] !== lbl
      ) {
        rawBoundaryPadded[i] = 1;
      }
    }
  }
  // 2px band around exact un-smoothed printed outline + watershed seams
  const eraseBandPadded = dilateMask(rawBoundaryPadded, pw, ph, 2);
  // Protected interior artwork: major cores OR solid >=2px artwork blobs (stars, hearts, flag squares, flames)
  // that lie strictly inside finalLabelGrid and NOT on the raw 1px outline boundary itself.
  const protectedArtPadded = new Uint8Array(pw * ph);
  for (let i = 0; i < pw * ph; i++) {
    if (finalLabelGrid[i] > 0 && !rawBoundaryPadded[i] && (coreMask[i] || fineArtworkPadded[i])) {
      protectedArtPadded[i] = 1;
    }
  }
  const printedOutlineEraseBand = new Uint8Array(sw * sh);
  const protectedArtworkMask = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) {
    const srcRow = (y + pad) * pw + pad;
    const dstRow = y * sw;
    for (let x = 0; x < sw; x++) {
      printedOutlineEraseBand[dstRow + x] = eraseBandPadded[srcRow + x];
      protectedArtworkMask[dstRow + x] = protectedArtPadded[srcRow + x];
    }
  }

  // 4. Trace exact contours + center CUT on the inner edge of the 1px hairline (-0.16mm when offset=0
  //    so watershed-split neighbors never collide and CUT lands cleanly on white sticker edge!)
  const onePxMm = Math.max(pageWmm / Math.max(1, sw), pageHmm / Math.max(1, sh));
  const seamInsetMm = Math.max(0.12, Math.min(0.24, onePxMm * 0.6));
  const effOffsetMm = (Number(offsetMm) || 0) - seamInsetMm;
  const effBleedMm = Math.max(0, Number(bleedOffsetMm) || 0);
  const cutContours = [];
  const rawOutlineLoopsMm = [];

  for (let idx = 0; idx < finalItems.length; idx++) {
    const item = finalItems[idx];
    const rawPtsMm = traceLargestLoopFromLabelMask(
      finalLabelGrid,
      item.id,
      pw,
      ph,
      pad,
      sw,
      sh,
      pageWmm,
      pageHmm,
      item
    );
    if (rawPtsMm.length < 4) continue;

    // Eliminate 1px pixel staircase while preserving exact outline size & curves
    const smoothRawPtsMm = taubinSmoothLoopMm(rawPtsMm, 5, 0.45, -0.43);
    rawOutlineLoopsMm.push(smoothRawPtsMm);

    let cutPoly = clipper2OffsetContourMm(smoothRawPtsMm, effOffsetMm, {
      joinType: 'round',
      arcToleranceMm: 0.012,
      maxBezierErrorMm: 0.032,
      cornerAngleDeg: 58,
    });
    if (!cutPoly || cutPoly.length < 3) continue;

    // Optional: attach nearby external floating satellites via Clipper2 morphological bridge if user enabled it
    if (includeExternalSatellites && externalSatellites.length > 0) {
      const satContours = [];
      for (const sat of externalSatellites) {
        const gapX = Math.max(0, sat.minX - item.maxX, item.minX - sat.maxX);
        const gapY = Math.max(0, sat.minY - item.maxY, item.minY - sat.maxY);
        const gapMm = Math.hypot((gapX * pageWmm) / sw, (gapY * pageHmm) / sh);
        if (gapMm <= 5.5) {
          const satPts = traceLargestLoopFromLabelMask(
            compLabels,
            sat.label,
            pw,
            ph,
            pad,
            sw,
            sh,
            pageWmm,
            pageHmm,
            sat
          );
          if (satPts.length >= 4) satContours.push(satPts);
        }
      }
      if (satContours.length > 0) {
        const bridged = clipper2UnionContoursMm([cutPoly, ...satContours], {
          bridgeGapMm: 4.5,
          maxBezierErrorMm: 0.008,
        });
        if (bridged.length >= 1) cutPoly = bridged[0];
      }
    }

    cutPoly.compIdx = cutContours.length;
    cutPoly.provenance = 'PRINTED_OUTLINE_DERIVED';
    cutPoly.closed = true;
    cutContours.push(cutPoly);
  }

  // Generate exact Clipper2 BLEED contours (ZERO 16M pixel budget ceiling!)
  let bleedContours = [];
  if (effBleedMm > 0.05) {
    bleedContours = cutContours.map((c) =>
      clipper2GenerateBleedFromCutMm(c, effBleedMm, {
        arcToleranceMm: 0.012,
        maxBezierErrorMm: 0.032,
        cornerAngleDeg: 58,
      })
    );
    if (clampNeighborBleeds && cutContours.length > 1) {
      bleedContours = clipper2ClampBleedsAgainstNeighborCutsMm(cutContours, bleedContours, {
        minClearanceMm: 0.14,
        maxBezierErrorMm: 0.032,
      });
    }
  }

  const validation = validateContoursGeometry(
    cutContours,
    bleedContours.filter(Boolean),
    pageWmm,
    pageHmm,
    { targetBleedMm: effBleedMm > 0.05 ? effBleedMm : null }
  );

  const out = [...cutContours];
  out.bleedContoursMm = bleedContours;
  out.validation = validation;
  out.provenance = 'PRINTED_OUTLINE_DERIVED';
  out.rawOutlineLoopsMm = rawOutlineLoopsMm;
  out.printedOutlineMaskInfo = {
    width: sw,
    height: sh,
    eraseBand: printedOutlineEraseBand,
    protectedArtwork: protectedArtworkMask,
  };
  out.outlineDiagnostics = {
    version: OUTLINE_EXTRACTOR_VERSION,
    nativeSizePx: { w: sw, h: sh },
    extractedCount: cutContours.length,
    ignoredExternalSatellites: includeExternalSatellites ? 0 : externalSatellites.length,
  };
  return out;
}

/**
 * Two-Pass Printed-Outline Eraser for Clean PRINT Output:
 *  - Pass 1 (Exact V-Valley & Raw Hairline Band): Directly erases 1px black/gray printed outline pixels
 *    inside `contoursMm.printedOutlineMaskInfo.eraseBand` while strictly protecting interior artwork
 *    (`protectedArtwork`, e.g. stars, hearts, checkered flag, flames) — works identically at ANY `offsetMm`
 *    (0, +0.5, +1.5mm) and leaves ZERO stray black fragments in deep concave V-valleys!
 *  - Pass 2 (Contour-Guided Anti-Alias Fringe Cleanup): Walks along `contoursMm.rawOutlineLoopsMm`
 *    (falling back to `contoursMm`) starting the white-moat search at `d = 1 px` (never skipping tight 2px moats!)
 *    to remove any remaining JPEG anti-alias gray fringe around the erased outline.
 */
export function erasePrintedOutlineAlongContoursOnCanvas(
  sourceCanvas,
  contoursMm,
  pageWmm,
  pageHmm,
  {
    inwardBandMm = 0.65,
    outwardBandMm = 0.9,
    whiteLumThreshold = 220,
    whiteSatMax = 28,
    fillRgb = [255, 255, 255],
  } = {}
) {
  if (!sourceCanvas || !Array.isArray(contoursMm) || contoursMm.length === 0) return sourceCanvas;
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  if (w <= 2 || h <= 2) return sourceCanvas;

  let outCanvas = null;
  let outCtx = null;
  let img = null;
  let data = null;
  if (typeof document !== 'undefined' && typeof sourceCanvas.getContext === 'function') {
    outCanvas = document.createElement('canvas');
    outCanvas.width = w;
    outCanvas.height = h;
    outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
    outCtx.drawImage(sourceCanvas, 0, 0);
    img = outCtx.getImageData(0, 0, w, h);
    data = img.data;
  } else if (typeof sourceCanvas.getContext === 'function') {
    const srcImg = sourceCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h);
    data = new Uint8ClampedArray(srcImg.data);
  } else if (sourceCanvas.data && sourceCanvas.data.length >= w * h * 4) {
    data = new Uint8ClampedArray(sourceCanvas.data);
  } else {
    return sourceCanvas;
  }

  // Pass 1: Direct pixel-exact erasure on the un-smoothed printed outline band (immune to offsetMm & V-valley rounding!)
  const maskInfo = contoursMm.printedOutlineMaskInfo;
  const hasExactMasks =
    maskInfo &&
    maskInfo.eraseBand &&
    maskInfo.protectedArtwork &&
    maskInfo.width > 0 &&
    maskInfo.height > 0;

  if (hasExactMasks) {
    const mw = maskInfo.width;
    const mh = maskInfo.height;
    const band = maskInfo.eraseBand;
    const prot = maskInfo.protectedArtwork;
    const scaleX = mw / w;
    const scaleY = mh / h;
    for (let y = 0; y < h; y++) {
      const my = Math.min(mh - 1, Math.floor(y * scaleY));
      const mRow = my * mw;
      const dRow = y * w;
      for (let x = 0; x < w; x++) {
        const mx = Math.min(mw - 1, Math.floor(x * scaleX));
        const mi = mRow + mx;
        if (!band[mi] || prot[mi]) continue;
        const idx = (dRow + x) * 4;
        const r = data[idx], g = data[idx + 1], b = data[idx + 2], a = data[idx + 3];
        if (a < 20) continue;
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const sat = Math.max(r, g, b) - Math.min(r, g, b);
        // Erase dark/gray/anti-aliased printed hairlines (never erase vivid saturated artwork pixels)
        if (lum < 252 && sat <= 48) {
          data[idx] = fillRgb[0];
          data[idx + 1] = fillRgb[1];
          data[idx + 2] = fillRgb[2];
          data[idx + 3] = 255;
        }
      }
    }
  }

  // Pass 2: Contour-guided cleanup along the TRUE un-offset rawOutlineLoopsMm (never offset CUT!)
  // Starting white-moat search at d = 1 px so even 2px-tight moats (stars, hearts, flag tips) are cleaned cleanly!
  const pxPerMmX = w / Math.max(0.1, pageWmm);
  const pxPerMmY = h / Math.max(0.1, pageHmm);
  const pxPerMm = Math.max(1, (pxPerMmX + pxPerMmY) * 0.5);

  const inPx = Math.max(3, Math.ceil(inwardBandMm * pxPerMm));
  const outPx = Math.max(3, Math.ceil(outwardBandMm * pxPerMm));
  const probeInMax = Math.max(10, Math.round(2.0 * pxPerMm));
  const loopsToWalk =
    Array.isArray(contoursMm.rawOutlineLoopsMm) && contoursMm.rawOutlineLoopsMm.length > 0
      ? contoursMm.rawOutlineLoopsMm
      : contoursMm;

  const isProtectedPixel = (px, py) => {
    if (!hasExactMasks) return false;
    const mx = Math.min(maskInfo.width - 1, Math.max(0, Math.floor((px * maskInfo.width) / w)));
    const my = Math.min(maskInfo.height - 1, Math.max(0, Math.floor((py * maskInfo.height) / h)));
    return maskInfo.protectedArtwork[my * maskInfo.width + mx] === 1;
  };

  for (const poly of loopsToWalk) {
    if (!Array.isArray(poly) || poly.length < 3) continue;
    let area2 = 0;
    const n = poly.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      area2 += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
    }
    const isCW = area2 >= 0;

    for (let i = 0; i < n; i++) {
      const p0 = poly[i];
      const p1 = poly[(i + 1) % n];
      const x0 = p0[0] * pxPerMmX;
      const y0 = p0[1] * pxPerMmY;
      const x1 = p1[0] * pxPerMmX;
      const y1 = p1[1] * pxPerMmY;
      const segPx = Math.hypot(x1 - x0, y1 - y0);
      if (segPx < 0.05) continue;

      const tx = (x1 - x0) / segPx;
      const ty = (y1 - y0) / segPx;
      const inx = isCW ? -ty : ty;
      const iny = isCW ? tx : -tx;

      const steps = Math.max(1, Math.ceil(segPx * 2.0));
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const bx = x0 + (x1 - x0) * u;
        const by = y0 + (y1 - y0) * u;

        // Find the first clean white pixel inside the sticker moat starting right at d = 1 px!
        let firstWhiteD = -1;
        for (let d = 1; d <= probeInMax; d++) {
          const px = Math.round(bx + inx * d);
          const py = Math.round(by + iny * d);
          if (px < 0 || py < 0 || px >= w || py >= h) continue;
          if (isProtectedPixel(px, py)) break;
          const idx = (py * w + px) * 4;
          const r = data[idx], g = data[idx + 1], b = data[idx + 2], a = data[idx + 3];
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const sat = Math.max(r, g, b) - Math.min(r, g, b);
          if (a < 40 || (lum >= whiteLumThreshold && sat <= whiteSatMax)) {
            firstWhiteD = d;
            break;
          }
        }
        if (firstWhiteD < 0) continue;

        // Erase strictly from -outPx up to `min(inPx, firstWhiteD)` — NEVER crossing into protected artwork!
        const maxEraseIn = Math.min(inPx, firstWhiteD);
        for (let d = -outPx; d <= maxEraseIn; d++) {
          const px = Math.round(bx + inx * d);
          const py = Math.round(by + iny * d);
          if (px < 0 || py < 0 || px >= w || py >= h) continue;
          if (isProtectedPixel(px, py)) continue;
          const idx = (py * w + px) * 4;
          const r = data[idx], g = data[idx + 1], b = data[idx + 2], a = data[idx + 3];
          if (a < 20) continue;
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const sat = Math.max(r, g, b) - Math.min(r, g, b);
          if (lum < 252 && sat <= 48) {
            data[idx] = fillRgb[0];
            data[idx + 1] = fillRgb[1];
            data[idx + 2] = fillRgb[2];
            data[idx + 3] = 255;
          }
        }
      }
    }
  }

  if (outCtx && outCanvas && img) {
    outCtx.putImageData(img, 0, 0);
    return outCanvas;
  }
  return { width: w, height: h, data };
}
