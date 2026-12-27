import {useRust,rustScan,rustMask} from './rustCompute.js';
/**
 * PrintKit Architecture V1 — Multi-Shape True-Shape 2D Bitboard + Exact Vector Nesting Engine
 *
 * Synthesizes the strongest production nesting techniques into PrintKit V1:
 *  1. Heterogeneous Multi-SKU True-Shape Nesting (`mxnestspirit` concept, 100% clean-room V1 implementation)
 *  2. 32-bit Packed Dual-Bitboard (`occForCut` + `occForBleed`) 2D Grid Convolution Search (`logo-nest-studio` speed, zero degenerate-NFP crashes)
 *  3. Part-in-Concavity / Hole Stuffing & Deterministic Multi-Round Evolutionary Ordering (`SVGnest` MIT concept)
 *  4. Set-Multiplier & Area-Balanced Sheet Fill (`pack-sticker` Balanced / Spare Fill concept)
 *
 * Enforces all PrintKit V1/H.2.2 physical factory invariants with ZERO edits to any LOCKED engine file:
 *  - Rigid rotations [0°, 90°, 180°, 270°] (`det = +1`, zero scale/shear/mirror, 100% cubic Bézier preservation)
 *  - Sheet, Safe-Polygon (`chamfer_45` / `notch_90` Graphtec & Avitech registration marks) & Quiet-Zone containment
 *  - Exact 2D Euclidean CUT-to-CUT clearance >= cutGapMm + safetyEpsMm
 *  - Two-way BLEED-to-CUT non-intrusion (`BLEED_A` never touches `CUT_B` and vice versa)
 *  - Configurable `allowBleedOverlap` (`strict` zero bleed touch vs `allow_overlap` waste-margin bleed kiss)
 */

import {
  buildRigidMatrixMm,
  applyRigidMatrixMm,
} from './batchImpositionAdapter.js';
import {
  sampleLocalContourToPolygonMm,
  polygonMinDistanceMm,
} from './trueShapeInterlockPacker.js';

export const MULTISHAPE_TRUENEST_VERSION = '1.0';

const ALLOWED_ROTS = [0, 90, 180, 270];
const SAFETY_EPS_MM = 0.22;
const BLEED_EDGE_MIN_MM = 0.55;
const QUIET_EPS_MM = 0.08;
const SOLVER_FLATNESS_MM = 0.16;

function r4(v) {
  return Number.isFinite(v) ? Math.round(v * 10000) / 10000 : 0;
}

function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function polygonAreaMm2(poly) {
  if (!Array.isArray(poly) || poly.length < 3) return 0;
  let s = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    s += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  }
  return Math.abs(s) * 0.5;
}

function polyBounds(poly) {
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

function pointInPoly2d(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-18) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function segmentsCrossStrict(ax, ay, bx, by, cx, cy, dx, dy) {
  const o1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const o2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  const o3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const o4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const eps = 1e-8;
  return (
    ((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) &&
    ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))
  );
}

function polyFullyInsideSafePoly(worldPoly, safePoly) {
  if (!Array.isArray(safePoly) || safePoly.length < 3) return true;
  for (let i = 0; i < worldPoly.length; i++) {
    if (!pointInPoly2d(worldPoly[i][0], worldPoly[i][1], safePoly)) return false;
  }
  const nA = worldPoly.length;
  const nS = safePoly.length;
  for (let i = 0; i < nA; i++) {
    const a1 = worldPoly[i];
    const a2 = worldPoly[(i + 1) % nA];
    for (let j = 0; j < nS; j++) {
      const s1 = safePoly[j];
      const s2 = safePoly[(j + 1) % nS];
      if (segmentsCrossStrict(a1[0], a1[1], a2[0], a2[1], s1[0], s1[1], s2[0], s2[1])) {
        return false;
      }
    }
  }
  return true;
}

function polyHitsExpandedRect(worldPoly, worldBox, rect, padMm = 0) {
  const rx0 = rect.xMm - padMm;
  const ry0 = rect.yMm - padMm;
  const rx1 = rect.xMm + rect.wMm + padMm;
  const ry1 = rect.yMm + rect.hMm + padMm;
  if (worldBox.maxX <= rx0 || worldBox.minX >= rx1 || worldBox.maxY <= ry0 || worldBox.minY >= ry1) {
    return false;
  }
  for (let i = 0; i < worldPoly.length; i++) {
    const [x, y] = worldPoly[i];
    if (x > rx0 && x < rx1 && y > ry0 && y < ry1) return true;
  }
  const corners = [
    [rx0, ry0],
    [rx1, ry0],
    [rx1, ry1],
    [rx0, ry1],
  ];
  for (const [cx, cy] of corners) {
    if (pointInPoly2d(cx, cy, worldPoly)) return true;
  }
  const n = worldPoly.length;
  for (let i = 0; i < n; i++) {
    const a = worldPoly[i];
    const b = worldPoly[(i + 1) % n];
    for (let r = 0; r < 4; r++) {
      const c = corners[r];
      const d = corners[(r + 1) % 4];
      if (segmentsCrossStrict(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1])) return true;
    }
  }
  return false;
}

function transformLocalPolyAtOrigin(localPoly, tw, th, rot) {
  const mat = buildRigidMatrixMm(0, 0, tw, th, rot);
  return localPoly.map((pt) => applyRigidMatrixMm(mat, pt));
}

function translatePoly(poly, dx, dy) {
  const out = new Array(poly.length);
  for (let i = 0; i < poly.length; i++) {
    out[i] = [poly[i][0] + dx, poly[i][1] + dy];
  }
  return out;
}

/**
 * Scanline rasterize a polygon in local [0..boxW]x[0..boxH] mm onto a binary grid of cell size `cellMm`,
 * then dilate outward by `dilateMm` using exact 2-pass Euclidean distance transform.
 */
function buildDilatedBitRows(polyMm, boxW, boxH, cellMm, dilateMm) {
  // Explicit bleed contours extend past the trim box, even at zero dilation.
  let overhang = 0;
  for (const [x,y] of polyMm) overhang = Math.max(overhang,-x,-y,x-boxW,y-boxH);
  const padCells = Math.max(1, Math.ceil((dilateMm + cellMm + overhang) / cellMm));
  const gw = Math.max(2, Math.ceil(boxW / cellMm) + padCells * 2);
  const gh = Math.max(2, Math.ceil(boxH / cellMm) + padCells * 2);
  if (useRust) return {mask:rustMask(polyMm,gw,gh,padCells,cellMm,dilateMm),gw,gh,padCells};
  const x0 = -padCells * cellMm;
  const y0 = -padCells * cellMm;
  const n = gw * gh;
  const rawMask = new Uint8Array(n);

  if (polyMm.length >= 3) {
    const xs = [];
    for (let py = 0; py < gh; py++) {
      const ym = y0 + (py + 0.5) * cellMm;
      xs.length = 0;
      for (let i = 0, j = polyMm.length - 1; i < polyMm.length; j = i++) {
        const x1 = polyMm[j][0];
        const y1 = polyMm[j][1];
        const x2 = polyMm[i][0];
        const y2 = polyMm[i][1];
        if ((y1 <= ym && y2 > ym) || (y2 <= ym && y1 > ym)) {
          xs.push(x1 + ((ym - y1) * (x2 - x1)) / (y2 - y1));
        }
      }
      if (xs.length >= 2) {
        xs.sort((a, b) => a - b);
        const rowOff = py * gw;
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const c0 = Math.max(0, Math.floor((xs[k] - x0) / cellMm));
          const c1 = Math.min(gw - 1, Math.ceil((xs[k + 1] - x0) / cellMm));
          for (let px = c0; px <= c1; px++) rawMask[rowOff + px] = 1;
        }
      }
    }
    // Also mark every polygon edge cell so thin tips/strokes are never missed between scanlines
    for (let i = 0; i < polyMm.length; i++) {
      const a = polyMm[i];
      const b = polyMm[(i + 1) % polyMm.length];
      const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (cellMm * 0.5)));
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const px = Math.floor((a[0] + (b[0] - a[0]) * u - x0) / cellMm);
        const py = Math.floor((a[1] + (b[1] - a[1]) * u - y0) / cellMm);
        if (px >= 0 && px < gw && py >= 0 && py < gh) rawMask[py * gw + px] = 1;
      }
    }
  }

  let finalMask = rawMask;
  if (dilateMm > 1e-4) {
    const INF = 1e9;
    const g = new Float32Array(n);
    for (let x = 0; x < gw; x++) {
      g[x] = rawMask[x] ? 0 : INF;
      for (let y = 1; y < gh; y++) {
        const idx = y * gw + x;
        g[idx] = rawMask[idx] ? 0 : g[(y - 1) * gw + x] + 1;
      }
      for (let y = gh - 2; y >= 0; y--) {
        const idx = y * gw + x;
        const d = g[(y + 1) * gw + x] + 1;
        if (d < g[idx]) g[idx] = d;
      }
    }
    const v = new Int32Array(gw);
    const z = new Float32Array(gw + 1);
    const threshSq = (dilateMm / cellMm) ** 2;
    finalMask = new Uint8Array(n);
    for (let y = 0; y < gh; y++) {
      const rowOff = y * gw;
      let k = 0;
      v[0] = 0;
      z[0] = -INF;
      z[1] = INF;
      for (let q = 1; q < gw; q++) {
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
      for (let q = 0; q < gw; q++) {
        while (z[k + 1] < q) k++;
        const r = v[k];
        const gr = g[rowOff + r];
        const d2 = (q - r) * (q - r) + (gr >= INF ? INF : gr * gr);
        if (d2 <= threshSq) finalMask[rowOff + q] = 1;
      }
    }
  }

  return { mask: finalMask, gw, gh, padCells };
}

/**
 * Rotate a `{ mask, gw, gh, padCells }` binary grid 90°/180°/270° CW in O(gw * gh) without re-running EDT.
 */
function rotateMaskObj(mask0, rot) {
  if (rot === 0) return mask0;
  const { mask, gw, gh, padCells } = mask0;
  if (rot === 180) {
    const out = new Uint8Array(gw * gh);
    for (let y = 0; y < gh; y++) {
      const sRow = y * gw;
      const dRow = (gh - 1 - y) * gw;
      for (let x = 0; x < gw; x++) {
        out[dRow + (gw - 1 - x)] = mask[sRow + x];
      }
    }
    return { mask: out, gw, gh, padCells };
  }
  const nw = gh;
  const nh = gw;
  const out = new Uint8Array(nw * nh);
  if (rot === 90) {
    for (let y = 0; y < gh; y++) {
      const sRow = y * gw;
      for (let x = 0; x < gw; x++) {
        if (mask[sRow + x]) {
          out[x * nw + (gh - 1 - y)] = 1;
        }
      }
    }
  } else {
    // 270°
    for (let y = 0; y < gh; y++) {
      const sRow = y * gw;
      for (let x = 0; x < gw; x++) {
        if (mask[sRow + x]) {
          out[(gw - 1 - x) * nw + y] = 1;
        }
      }
    }
  }
  return { mask: out, gw: nw, gh: nh, padCells };
}

/**
 * Precompute 32 bit-shifted `Uint32Array` representations of a binary `(gw x gh)` mask
 * so `(gx, gy)` collision checks run at 32 cells per single bitwise `&` instruction!
 */
function buildShiftedBitMasks32(maskObj) {
  const { mask, gw, gh, padCells } = maskObj;
  const byShift = new Array(32);
  for (let shift = 0; shift < 32; shift++) {
    const wordsPerRow = Math.ceil((gw + shift) / 32);
    const data = new Uint32Array(gh * wordsPerRow);
    for (let y = 0; y < gh; y++) {
      const srcRow = y * gw;
      const dstRow = y * wordsPerRow;
      for (let x = 0; x < gw; x++) {
        if (mask[srcRow + x]) {
          const bitPos = x + shift;
          data[dstRow + (bitPos >>> 5)] |= (1 << (bitPos & 31)) >>> 0;
        }
      }
    }
    byShift[shift] = { wordsPerRow, data };
  }
  return { gw, gh, padCells, byShift };
}

function stampShiftedMaskOntoBoard(board, boardWords, boardWCells, boardHCells, shiftedSet, gxOrigin, gyOrigin) {
  const startCellX = gxOrigin - shiftedSet.padCells;
  const startCellY = gyOrigin - shiftedSet.padCells;
  for (let y = 0; y < shiftedSet.gh; y++) {
    const by = startCellY + y;
    if (by < 0 || by >= boardHCells) continue;
    // Direct cell-accurate OR when startCellX < 0, fast word-OR when startCellX >= 0
    if (startCellX >= 0) {
      const wordOff = startCellX >>> 5;
      const shift = startCellX & 31;
      const sh = shiftedSet.byShift[shift];
      const bRow = by * boardWords + wordOff;
      const sRow = y * sh.wordsPerRow;
      const maxW = Math.min(sh.wordsPerRow, boardWords - wordOff);
      for (let w = 0; w < maxW; w++) {
        board[bRow + w] = (board[bRow + w] | sh.data[sRow + w]) >>> 0;
      }
    } else {
      const sh0 = shiftedSet.byShift[0];
      const sRow = y * sh0.wordsPerRow;
      const bRow = by * boardWords;
      for (let x = 0; x < shiftedSet.gw; x++) {
        const bx = startCellX + x;
        if (bx < 0 || bx >= boardWCells) continue;
        if (sh0.data[sRow + (x >>> 5)] & (1 << (x & 31))) {
          board[bRow + (bx >>> 5)] |= (1 << (bx & 31)) >>> 0;
        }
      }
    }
  }
}

function testShiftedMaskCollision(board, boardWords, boardHCells, shiftedSet, gxOrigin, gyOrigin) {
  const startCellX = gxOrigin - shiftedSet.padCells;
  const startCellY = gyOrigin - shiftedSet.padCells;
  if (startCellX < 0 || startCellY < 0 || startCellY + shiftedSet.gh > boardHCells) {
    // Check cell-by-cell only for pad ring extending past 0; raw unpadded shape is always inside sheet
    const sh0 = shiftedSet.byShift[0];
    const maxBoardX = boardWords * 32;
    for (let y = 0; y < shiftedSet.gh; y++) {
      const by = startCellY + y;
      const sRow = y * sh0.wordsPerRow;
      for (let w = 0; w < sh0.wordsPerRow; w++) {
        const word = sh0.data[sRow + w];
        if (!word) continue;
        for (let b = 0; b < 32; b++) {
          if (word & (1 << b)) {
            const bx = startCellX + w * 32 + b;
            if (by < 0 || by >= boardHCells || bx < 0 || bx >= maxBoardX) return true;
            if (board[by * boardWords + (bx >>> 5)] & (1 << (bx & 31))) return true;
          }
        }
      }
    }
    return false;
  }

  const wordOff = startCellX >>> 5;
  const shift = startCellX & 31;
  const sh = shiftedSet.byShift[shift];
  if (wordOff + sh.wordsPerRow > boardWords) return true;

  for (let y = 0; y < shiftedSet.gh; y++) {
    const bRow = (startCellY + y) * boardWords + wordOff;
    const sRow = y * sh.wordsPerRow;
    for (let w = 0; w < sh.wordsPerRow; w++) {
      if ((board[bRow + w] & sh.data[sRow + w]) !== 0) return true;
    }
  }
  return false;
}

/**
 * Deterministic Xorshift32 PRNG so evolutionary ordering mutations are 100% reproducible
 * across Preview, Export, and PipelineCache!
 */
function createSeededRng(seed = 20261208) {
  let state = (seed | 0) || 1337;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) % 1000000) / 1000000;
  };
}

/**
 * Core Multi-Shape True-Shape Nesting Solver.
 */
export function packMultiShapeTrueNest({
  items = [],
  sheetWidthMm = 330,
  sheetHeightMm = 483,
  cutGapMm = 2.0,
  marginsMm = { top: 6, right: 6, bottom: 6, left: 6 },
  safePolygonMm = null,
  quietZoneRectsMm = [],
  allowBleedOverlap = true,
  bleedClearanceMm = 0,
  autoFillSheet = true,
  fillSpareSlots = true,
  allocationMode = 'set', // 'set' | 'balanced'
  targetSetCount = 1,
  maxEvolutionRounds = 6,
  onProgress = null,
} = {}) {
  const t0 = nowMs();
  const sheetW = Number(sheetWidthMm) || 330;
  const sheetH = Number(sheetHeightMm) || 483;
  const cutGap = Math.max(0, Number(cutGapMm) ?? 2.0);
  const bleedClear = Math.max(0, Number(bleedClearanceMm) || 0);
  const hasSafePoly = Array.isArray(safePolygonMm) && safePolygonMm.length >= 3;
  const quietRects = Array.isArray(quietZoneRectsMm)
    ? quietZoneRectsMm.filter((q) => q && Number(q.wMm) > 0 && Number(q.hMm) > 0)
    : [];

  const mTop = Math.max(0, Number(marginsMm?.top ?? 6));
  const mRight = Math.max(0, Number(marginsMm?.right ?? 6));
  const mBottom = Math.max(0, Number(marginsMm?.bottom ?? 6));
  const mLeft = Math.max(0, Number(marginsMm?.left ?? 6));

  let safeMinX = hasSafePoly ? Infinity : mLeft;
  let safeMinY = hasSafePoly ? Infinity : mTop;
  let safeMaxX = hasSafePoly ? -Infinity : sheetW - mRight;
  let safeMaxY = hasSafePoly ? -Infinity : sheetH - mBottom;
  if (hasSafePoly) {
    for (const [px, py] of safePolygonMm) {
      if (px < safeMinX) safeMinX = px;
      if (py < safeMinY) safeMinY = py;
      if (px > safeMaxX) safeMaxX = px;
      if (py > safeMaxY) safeMaxY = py;
    }
    safeMinX = Math.max(0, safeMinX);
    safeMinY = Math.max(0, safeMinY);
    safeMaxX = Math.min(sheetW, safeMaxX);
    safeMaxY = Math.min(sheetH, safeMaxY);
  }

  const usableW = Math.max(0, safeMaxX - safeMinX);
  const usableH = Math.max(0, safeMaxY - safeMinY);
  if (!Array.isArray(items) || items.length === 0 || usableW <= 1 || usableH <= 1) {
    return {
      sheets: [],
      unplacedItems: [],
      setsPerFirstSheet: 0,
      spareCount: 0,
      requiresBleedOverlap: false,
      utilizationPct: 0,
      roundsEvaluated: 0,
      elapsedMs: r4(nowMs() - t0),
    };
  }

  // Adaptive cell resolution (~0.85mm on 330x483 -> ~390x570 grid = 13 words/row, ultra-fast L1-cache bitboards)
  const cellMm = Math.max(0.65, Math.min(1.15, Math.max(sheetW, sheetH) / 520));
  const boardWCells = Math.ceil(sheetW / cellMm) + 4;
  const boardHCells = Math.ceil(sheetH / cellMm) + 4;
  const boardWords = Math.ceil(boardWCells / 32);

  // 1. Precompute static sheet boundary & sensor quiet-zone forbidden bitboards
  const baseForbiddenCut = new Uint32Array(boardHCells * boardWords);
  const baseForbiddenBleed = new Uint32Array(boardHCells * boardWords);
  const halfCell = cellMm * 0.5;

  for (let gy = 0; gy < boardHCells; gy++) {
    const ym = (gy + 0.5) * cellMm;
    const rowOff = gy * boardWords;
    for (let gx = 0; gx < boardWCells; gx++) {
      const xm = (gx + 0.5) * cellMm;
      const wordIdx = rowOff + (gx >>> 5);
      const bit = (1 << (gx & 31)) >>> 0;

      // CUT safe check
      let cutBad = false;
      if (xm - halfCell < safeMinX || xm + halfCell > safeMaxX || ym - halfCell < safeMinY || ym + halfCell > safeMaxY) {
        cutBad = true;
      } else if (hasSafePoly && !pointInPoly2d(xm, ym, safePolygonMm)) {
        cutBad = true;
      } else {
        for (let q = 0; q < quietRects.length; q++) {
          const qr = quietRects[q];
          const pad = QUIET_EPS_MM + halfCell;
          if (xm > qr.xMm - pad && xm < qr.xMm + qr.wMm + pad && ym > qr.yMm - pad && ym < qr.yMm + qr.hMm + pad) {
            cutBad = true;
            break;
          }
        }
      }
      if (cutBad) baseForbiddenCut[wordIdx] = (baseForbiddenCut[wordIdx] | bit) >>> 0;

      // BLEED safe check
      let bleedBad = false;
      if (
        xm - halfCell < BLEED_EDGE_MIN_MM ||
        xm + halfCell > sheetW - BLEED_EDGE_MIN_MM ||
        ym - halfCell < BLEED_EDGE_MIN_MM ||
        ym + halfCell > sheetH - BLEED_EDGE_MIN_MM
      ) {
        bleedBad = true;
      } else if (hasSafePoly && !pointInPoly2d(xm, ym, safePolygonMm)) {
        bleedBad = true;
      } else {
        for (let q = 0; q < quietRects.length; q++) {
          const qr = quietRects[q];
          const pad = QUIET_EPS_MM + halfCell;
          if (xm > qr.xMm - pad && xm < qr.xMm + qr.wMm + pad && ym > qr.yMm - pad && ym < qr.yMm + qr.hMm + pad) {
            bleedBad = true;
            break;
          }
        }
      }
      if (bleedBad) baseForbiddenBleed[wordIdx] = (baseForbiddenBleed[wordIdx] | bit) >>> 0;
    }
  }

  // 2. Build per-SKU rotated vector polygons & bitboard masks (compute EDT once at 0°, rotate array for 90°/180°/270°!)
  const safetyBitPad = SAFETY_EPS_MM + cellMm * 0.85;
  const skus = items.map((item, idx) => {
    const tw = Math.max(0.5, Number(item.targetSizeMm?.w) || 10);
    const th = Math.max(0.5, Number(item.targetSizeMm?.h) || 10);
    const bleedOut = Math.max(0, Number(item.bleedOutsetMm) || 0);
    const baseCutPoly = sampleLocalContourToPolygonMm(item.contourMm, { w: tw, h: th }, SOLVER_FLATNESS_MM);
    const hasExplicitBleed = Boolean(
      item.bleedContourMm &&
        ((Array.isArray(item.bleedContourMm.beziersMm) && item.bleedContourMm.beziersMm.length >= 3) ||
          (Array.isArray(item.bleedContourMm) && item.bleedContourMm.length >= 3))
    );
    const baseBleedPoly = hasExplicitBleed
      ? sampleLocalContourToPolygonMm(item.bleedContourMm, null, SOLVER_FLATNESS_MM)
      : null;

    const polyArea = Math.max(1, polygonAreaMm2(baseCutPoly));
    const bboxArea = Math.max(1, tw * th);
    const fillRatio = Math.min(1, polyArea / bboxArea);
    const rotsAllowed = item.allowRotate === false ? [0] : ALLOWED_ROTS;

    // Compute dilated binary masks ONCE at 0°
    const rawCut0 = buildDilatedBitRows(baseCutPoly, tw, th, cellMm, 0);
    const rawBleed0 = baseBleedPoly
      ? buildDilatedBitRows(baseBleedPoly, tw, th, cellMm, 0)
      : bleedOut > 1e-4
        ? buildDilatedBitRows(baseCutPoly, tw, th, cellMm, bleedOut)
        : rawCut0;
    const gapCut0 = buildDilatedBitRows(baseCutPoly, tw, th, cellMm, cutGap + safetyBitPad);
    const tinyCut0 = buildDilatedBitRows(baseCutPoly, tw, th, cellMm, safetyBitPad);
    const tinyBleed0 = baseBleedPoly
      ? buildDilatedBitRows(baseBleedPoly, tw, th, cellMm, bleedClear + safetyBitPad)
      : bleedOut > 1e-4
        ? buildDilatedBitRows(baseCutPoly, tw, th, cellMm, bleedOut + bleedClear + safetyBitPad)
        : tinyCut0;

    const rotTemplates = {};
    for (const rot of rotsAllowed) {
      const boxW = rot === 90 || rot === 270 ? th : tw;
      const boxH = rot === 90 || rot === 270 ? tw : th;
      const cutPoly = transformLocalPolyAtOrigin(baseCutPoly, tw, th, rot);
      const cutBox = polyBounds(cutPoly);
      const bleedPoly = baseBleedPoly ? transformLocalPolyAtOrigin(baseBleedPoly, tw, th, rot) : null;
      const bleedBox = bleedPoly ? polyBounds(bleedPoly) : null;

      const probeCut = buildShiftedBitMasks32(rotateMaskObj(rawCut0, rot));
      const probeBleed =
        rawBleed0 === rawCut0 ? probeCut : buildShiftedBitMasks32(rotateMaskObj(rawBleed0, rot));
      const stampCutGap = buildShiftedBitMasks32(rotateMaskObj(gapCut0, rot));
      const stampCutTiny = buildShiftedBitMasks32(rotateMaskObj(tinyCut0, rot));
      const stampBleedTiny =
        tinyBleed0 === tinyCut0 ? stampCutTiny : buildShiftedBitMasks32(rotateMaskObj(tinyBleed0, rot));

      rotTemplates[rot] = {
        rot,
        boxW,
        boxH,
        cutPoly,
        cutBox,
        bleedPoly,
        bleedBox,
        bleedOut,
        probeCut,
        probeBleed,
        stampCutGap,
        stampCutTiny,
        stampBleedTiny,
      };
    }

    return {
      skuIdx: idx,
      jobId: item.jobId || item.id || `SKU-${idx + 1}`,
      tw,
      th,
      bleedOut,
      polyArea,
      bboxArea,
      fillRatio,
      maxSpan: Math.max(tw, th),
      quantity: Math.max(1, Math.round(Number(item.quantity) || 1)),
      rotsAllowed,
      rotTemplates,
    };
  });

  // Exact vector safety verification for candidate (sku, rot, xMm, yMm) against placed list on current sheet
  const verifyExactVectorOnSheet = (sku, tpl, xMm, yMm, placedOnSheet) => {
    // 1. Physical bounding check
    const cMinX = xMm + tpl.cutBox.minX;
    const cMinY = yMm + tpl.cutBox.minY;
    const cMaxX = xMm + tpl.cutBox.maxX;
    const cMaxY = yMm + tpl.cutBox.maxY;

    if (hasSafePoly) {
      if (cMinX < -1e-4 || cMinY < -1e-4 || cMaxX > sheetW + 1e-4 || cMaxY > sheetH + 1e-4) return false;
    } else {
      if (
        cMinX < safeMinX - 1e-4 ||
        cMinY < safeMinY - 1e-4 ||
        cMaxX > safeMaxX + 1e-4 ||
        cMaxY > safeMaxY + 1e-4
      ) {
        return false;
      }
      // Also ensure job local box [0..boxW, 0..boxH] stays inside [0..sheetW, 0..sheetH] for gridPackingH2
      if (xMm < -1e-4 || yMm < -1e-4 || xMm + tpl.boxW > sheetW + 1e-4 || yMm + tpl.boxH > sheetH + 1e-4) {
        return false;
      }
    }
    if (xMm < -1e-4 || yMm < -1e-4 || xMm + tpl.boxW > sheetW + 1e-4 || yMm + tpl.boxH > sheetH + 1e-4) {
      return false;
    }

    const bPad = tpl.bleedPoly ? 0 : tpl.bleedOut;
    const bMinX = tpl.bleedBox ? xMm + tpl.bleedBox.minX : cMinX - bPad;
    const bMinY = tpl.bleedBox ? yMm + tpl.bleedBox.minY : cMinY - bPad;
    const bMaxX = tpl.bleedBox ? xMm + tpl.bleedBox.maxX : cMaxX + bPad;
    const bMaxY = tpl.bleedBox ? yMm + tpl.bleedBox.maxY : cMaxY + bPad;
    if (
      bMinX < BLEED_EDGE_MIN_MM - 1e-4 ||
      bMinY < BLEED_EDGE_MIN_MM - 1e-4 ||
      bMaxX > sheetW - BLEED_EDGE_MIN_MM + 1e-4 ||
      bMaxY > sheetH - BLEED_EDGE_MIN_MM + 1e-4
    ) {
      return false;
    }

    const worldCut = translatePoly(tpl.cutPoly, xMm, yMm);
    const worldCutBox = { minX: cMinX, minY: cMinY, maxX: cMaxX, maxY: cMaxY };
    const worldBleed = tpl.bleedPoly ? translatePoly(tpl.bleedPoly, xMm, yMm) : null;
    const worldBleedBox = worldBleed ? { minX: bMinX, minY: bMinY, maxX: bMaxX, maxY: bMaxY } : null;

    if (hasSafePoly) {
      if (!polyFullyInsideSafePoly(worldCut, safePolygonMm)) return false;
      if (worldBleed && !polyFullyInsideSafePoly(worldBleed, safePolygonMm)) return false;
    }

    for (let q = 0; q < quietRects.length; q++) {
      const qr = quietRects[q];
      if (polyHitsExpandedRect(worldCut, worldCutBox, qr, QUIET_EPS_MM)) return false;
      if (worldBleed && polyHitsExpandedRect(worldBleed, worldBleedBox, qr, QUIET_EPS_MM)) return false;
      if (!worldBleed && bPad > 0 && polyHitsExpandedRect(worldCut, worldCutBox, qr, bPad + QUIET_EPS_MM)) return false;
    }

    const reqCutDist = cutGap + SAFETY_EPS_MM;
    const reqBleedCutDist = SAFETY_EPS_MM * 0.65;
    const reqStrictBleedDist = bleedClear + SAFETY_EPS_MM * 0.65;

    for (let i = 0; i < placedOnSheet.length; i++) {
      const other = placedOnSheet[i];
      const maxReach = Math.max(reqCutDist, tpl.bleedOut + other.bleedOut + reqStrictBleedDist) + 1.0;
      if (
        worldCutBox.maxX + maxReach < other.worldCutBox.minX ||
        other.worldCutBox.maxX + maxReach < worldCutBox.minX ||
        worldCutBox.maxY + maxReach < other.worldCutBox.minY ||
        other.worldCutBox.maxY + maxReach < worldCutBox.minY
      ) {
        continue;
      }

      if (polygonMinDistanceMm(worldCut, other.worldCut) < reqCutDist) return false;

      if (worldBleed) {
        if (polygonMinDistanceMm(worldBleed, other.worldCut) < reqBleedCutDist) return false;
      } else if (tpl.bleedOut > 0) {
        if (polygonMinDistanceMm(worldCut, other.worldCut) < tpl.bleedOut + reqBleedCutDist) return false;
      }

      if (other.worldBleed) {
        if (polygonMinDistanceMm(other.worldBleed, worldCut) < reqBleedCutDist) return false;
      } else if (other.bleedOut > 0) {
        if (polygonMinDistanceMm(other.worldCut, worldCut) < other.bleedOut + reqBleedCutDist) return false;
      }

      if (!allowBleedOverlap) {
        if (worldBleed && other.worldBleed) {
          if (polygonMinDistanceMm(worldBleed, other.worldBleed) < reqStrictBleedDist) return false;
        } else if (tpl.bleedOut + other.bleedOut > 0) {
          if (polygonMinDistanceMm(worldCut, other.worldCut) < tpl.bleedOut + other.bleedOut + reqStrictBleedDist) {
            return false;
          }
        }
      }
    }
    return true;
  };

  const createEmptySheetBoard = () => ({
    occForCut: new Uint32Array(baseForbiddenCut),
    occForBleed: new Uint32Array(baseForbiddenBleed),
    placed: [],
    maxYCellUsed: 0,
  });

  const commitPlacementToSheet = (sheetBoard, sku, tpl, xMm, yMm) => {
    const gx = Math.round(xMm / cellMm);
    const gy = Math.round(yMm / cellMm);
    stampShiftedMaskOntoBoard(
      sheetBoard.occForCut,
      boardWords,
      boardWCells,
      boardHCells,
      tpl.stampCutGap,
      gx,
      gy
    );
    stampShiftedMaskOntoBoard(
      sheetBoard.occForCut,
      boardWords,
      boardWCells,
      boardHCells,
      tpl.stampBleedTiny,
      gx,
      gy
    );
    stampShiftedMaskOntoBoard(
      sheetBoard.occForBleed,
      boardWords,
      boardWCells,
      boardHCells,
      allowBleedOverlap ? tpl.stampCutTiny : tpl.stampBleedTiny,
      gx,
      gy
    );

    const worldCut = translatePoly(tpl.cutPoly, xMm, yMm);
    const worldCutBox = polyBounds(worldCut);
    const worldBleed = tpl.bleedPoly ? translatePoly(tpl.bleedPoly, xMm, yMm) : null;
    const endYCell = Math.ceil((yMm + tpl.boxH) / cellMm);
    if (endYCell > sheetBoard.maxYCellUsed) sheetBoard.maxYCellUsed = endYCell;

    sheetBoard.placed.push({
      skuIdx: sku.skuIdx,
      jobId: sku.jobId,
      xMm: r4(xMm),
      yMm: r4(yMm),
      rotationDeg: tpl.rot,
      boxW: tpl.boxW,
      boxH: tpl.boxH,
      polyArea: sku.polyArea,
      bleedOut: tpl.bleedOut,
      worldCut,
      worldCutBox,
      worldBleed,
    });
  };

  /**
   * Find the best valid `(xMm, yMm, rot)` for `sku` on `sheetBoard` using pure O(1)-word bitboard scan,
   * followed by ONE exact vector verification & micro-tuck on the winning candidate!
   */
  const findBestPlacementOnSheet = (sheetBoard, sku, gravityMode = 'top_left', preferredRots = null) => {
    const rots = preferredRots || sku.rotsAllowed;
    const topCands = []; // up to 4 best bitboard candidates sorted by score
    let worstKeptScore = Infinity;

    const minGxGlobal = Math.max(0, Math.floor((safeMinX - 2) / cellMm));
    const minGyGlobal = Math.max(0, Math.floor((safeMinY - 2) / cellMm));

    for (let rIdx = 0; rIdx < rots.length; rIdx++) {
      const rot = rots[rIdx];
      const tpl = sku.rotTemplates[rot];
      if (!tpl) continue;
      if (tpl.boxW > sheetW || tpl.boxH > sheetH) continue;

      const maxGx = Math.min(boardWCells - 1, Math.ceil((Math.min(sheetW, safeMaxX + 2) - tpl.boxW) / cellMm));
      const maxGy = Math.min(boardHCells - 1, Math.ceil((Math.min(sheetH, safeMaxY + 2) - tpl.boxH) / cellMm));
      if (maxGx < minGxGlobal || maxGy < minGyGlobal) continue;

      const stride = Math.min(tpl.boxW, tpl.boxH) >= 32 ? 2 : 1;
      if (useRust) {
        rustScan(sheetBoard,tpl,[boardWords,boardHCells,minGxGlobal,minGyGlobal,maxGx,maxGy,stride,cellMm,tpl.boxW,tpl.boxH,sheetW,Number(gravityMode==='center_top')],topCands);
        continue;
      }
      let foundRotHit = false;
      let firstHitYmm = Infinity;

      for (let gy = minGyGlobal; gy <= maxGy; gy += stride) {
        const baseYmm = gy * cellMm;
        if (gravityMode === 'top_left' && topCands.length >= 2 && baseYmm + tpl.boxH * 0.22 > worstKeptScore) {
          break;
        }

        for (let gx = minGxGlobal; gx <= maxGx; gx += stride) {
          if (testShiftedMaskCollision(sheetBoard.occForCut, boardWords, boardHCells, tpl.probeCut, gx, gy)) {
            continue;
          }
          if (testShiftedMaskCollision(sheetBoard.occForBleed, boardWords, boardHCells, tpl.probeBleed, gx, gy)) {
            continue;
          }

          let cgx = gx;
          let cgy = gy;
          if (stride > 1) {
            if (
              cgy > minGyGlobal &&
              !testShiftedMaskCollision(sheetBoard.occForCut, boardWords, boardHCells, tpl.probeCut, cgx, cgy - 1) &&
              !testShiftedMaskCollision(sheetBoard.occForBleed, boardWords, boardHCells, tpl.probeBleed, cgx, cgy - 1)
            ) {
              cgy -= 1;
            }
            if (
              cgx > minGxGlobal &&
              !testShiftedMaskCollision(sheetBoard.occForCut, boardWords, boardHCells, tpl.probeCut, cgx - 1, cgy) &&
              !testShiftedMaskCollision(sheetBoard.occForBleed, boardWords, boardHCells, tpl.probeBleed, cgx - 1, cgy)
            ) {
              cgx -= 1;
            }
          }

          const xMm = cgx * cellMm;
          const yMm = cgy * cellMm;
          const score =
            gravityMode === 'center_top'
              ? yMm + tpl.boxH * 0.25 + Math.abs(xMm + tpl.boxW * 0.5 - sheetW * 0.5) * 0.14
              : yMm + tpl.boxH * 0.22 + xMm * 0.14;

          if (topCands.length < 4 || score < worstKeptScore) {
            topCands.push({ xMm, yMm, tpl, score });
            topCands.sort((a, b) => a.score - b.score);
            if (topCands.length > 4) topCands.pop();
            worstKeptScore = topCands[topCands.length - 1].score;
          }

          if (!foundRotHit) {
            foundRotHit = true;
            firstHitYmm = yMm;
          }
          if (gravityMode === 'top_left') break;
        }

        if (foundRotHit && gravityMode === 'top_left' && baseYmm > firstHitYmm + 6) {
          break;
        }
      }
    }

    // Run exact vector verification + fast 1-step sub-mm tuck ONLY on the winning bitboard candidate
    for (let i = 0; i < topCands.length; i++) {
      const cand = topCands[i];
      let { xMm, yMm, tpl } = cand;
      let ok = verifyExactVectorOnSheet(sku, tpl, xMm, yMm, sheetBoard.placed);
      if (!ok) {
        for (const [dx, dy] of [
          [cellMm * 0.5, cellMm * 0.5],
          [cellMm, 0],
          [0, cellMm],
          [cellMm, cellMm],
        ]) {
          if (verifyExactVectorOnSheet(sku, tpl, xMm + dx, yMm + dy, sheetBoard.placed)) {
            xMm += dx;
            yMm += dy;
            ok = true;
            break;
          }
        }
      }
      if (!ok) continue;

      const microStep = 0.35;
      if (yMm - microStep >= 0 && verifyExactVectorOnSheet(sku, tpl, xMm, yMm - microStep, sheetBoard.placed)) {
        yMm -= microStep;
      }
      if (xMm - microStep >= 0 && verifyExactVectorOnSheet(sku, tpl, xMm - microStep, yMm, sheetBoard.placed)) {
        xMm -= microStep;
      }
      return { xMm: r4(xMm), yMm: r4(yMm), tpl, score: cand.score };
    }

    return null;
  };

  // Check if any SKU cannot fit on an empty sheet at all
  const emptyTestBoard = createEmptySheetBoard();
  const unplaceableSkus = [];
  const fitCapableSkus = [];
  for (const sku of skus) {
    const testHit = findBestPlacementOnSheet(emptyTestBoard, sku, 'top_left');
    if (!testHit) {
      unplaceableSkus.push(sku.jobId);
    } else {
      fitCapableSkus.push(sku);
    }
  }
  if (fitCapableSkus.length === 0) {
    return {
      sheets: [],
      unplacedItems: unplaceableSkus,
      setsPerFirstSheet: 0,
      spareCount: 0,
      requiresBleedOverlap: false,
      utilizationPct: 0,
      roundsEvaluated: 1,
      elapsedMs: r4(nowMs() - t0),
    };
  }

  // 3. Determine base item instance queue & how many complete sets can fit on 1 sheet
  const singleSetPolyArea = fitCapableSkus.reduce((s, sk) => s + sk.polyArea * sk.quantity, 0);
  const approxSafeArea = usableW * usableH;
  const requestedSets = Math.max(1, Math.round(Number(targetSetCount) || 1));

  // Build evolutionary candidate orderings for 1 set of instances
  const baseSetInstances = [];
  for (const sku of fitCapableSkus) {
    for (let c = 0; c < sku.quantity; c++) {
      baseSetInstances.push(sku);
    }
  }

  const makeOrderingForRound = (instances, roundIdx, rng) => {
    const arr = [...instances];
    if (roundIdx === 0) {
      // Round 1: True Polygon Area Descending
      arr.sort((a, b) => b.polyArea - a.polyArea || b.maxSpan - a.maxSpan);
    } else if (roundIdx === 1) {
      // Round 2: Max Span Descending (places long portraits/banners first)
      arr.sort((a, b) => b.maxSpan - a.maxSpan || b.polyArea - a.polyArea);
    } else if (roundIdx === 2) {
      // Round 3: Bounding Box Area Descending
      arr.sort((a, b) => b.bboxArea - a.bboxArea);
    } else if (roundIdx === 3) {
      // Round 4: Concave Large Shapes First (low fillRatio big shapes open pockets for small convex icons!)
      arr.sort((a, b) => b.polyArea / Math.max(0.35, b.fillRatio) - a.polyArea / Math.max(0.35, a.fillRatio));
    } else {
      // Rounds 5+: Seeded evolutionary perturbation of Area-Descending (swap nearby size neighbors)
      arr.sort((a, b) => b.polyArea - a.polyArea);
      const swaps = Math.max(2, Math.floor(arr.length * 0.3));
      for (let s = 0; s < swaps; s++) {
        const i = Math.floor(rng() * (arr.length - 1));
        const gap = 1 + Math.floor(rng() * Math.min(4, arr.length - 1 - i));
        const j = i + gap;
        // Only swap within comparable size tier (within 2.8x area) so tiny hearts never block huge portraits
        if (arr[i].polyArea <= arr[j].polyArea * 2.8) {
          const tmp = arr[i];
          arr[i] = arr[j];
          arr[j] = tmp;
        }
      }
    }
    return arr;
  };

  // Determine if we are trying to maximize complete sets on 1 sheet (`autoFillSheet` when `requestedSets === 1`)
  const maxTrySetsOnOneSheet =
    autoFillSheet && requestedSets === 1
      ? Math.min(20, Math.max(1, Math.floor((approxSafeArea * 0.85) / Math.max(1, singleSetPolyArea))))
      : requestedSets;

  const packInstanceQueueAcrossSheets = (queue, gravityMode, maxSheetsLimit = 50) => {
    const sheets = [createEmptySheetBoard()];
    for (let idx = 0; idx < queue.length; idx++) {
      const sku = queue[idx];
      let placedDone = false;
      // First-Fit Decreasing across open sheets (lets smaller items fall back into earlier sheets' concave holes!)
      for (let sIdx = 0; sIdx < sheets.length; sIdx++) {
        const hit = findBestPlacementOnSheet(sheets[sIdx], sku, gravityMode);
        if (hit) {
          commitPlacementToSheet(sheets[sIdx], sku, hit.tpl, hit.xMm, hit.yMm);
          placedDone = true;
          break;
        }
      }
      if (!placedDone) {
        if (sheets.length >= maxSheetsLimit) break;
        const freshSheet = createEmptySheetBoard();
        const hit = findBestPlacementOnSheet(freshSheet, sku, gravityMode);
        if (hit) {
          commitPlacementToSheet(freshSheet, sku, hit.tpl, hit.xMm, hit.yMm);
          sheets.push(freshSheet);
        }
      }
    }
    return sheets.filter((sh) => sh.placed.length > 0);
  };

  const rng = createSeededRng(fitCapableSkus.length * 7919 + Math.round(sheetW * 13 + sheetH * 7));
  const rounds = Math.max(1, Math.min(10, Number(maxEvolutionRounds) || 6));

  let bestSheets = null;
  let bestSetsOnSingleSheet = 0;
  let bestMetricTuple = null; // Lower is better: [numSheets, -totalPlaced, maxYOnLastSheet]

  // First find how many complete sets fit on 1 sheet when autoFillSheet is enabled
  let targetSetsToPack = requestedSets;
  if (autoFillSheet && requestedSets === 1 && maxTrySetsOnOneSheet >= 1) {
    let confirmedSets = 0;
    for (let k = 1; k <= maxTrySetsOnOneSheet; k++) {
      const multiQueue = [];
      for (let s = 0; s < k; s++) multiQueue.push(...baseSetInstances);
      const ordered = makeOrderingForRound(multiQueue, 0, rng);
      const testSheets = packInstanceQueueAcrossSheets(ordered, 'top_left', 2);
      if (testSheets.length === 1 && testSheets[0].placed.length === multiQueue.length) {
        confirmedSets = k;
        bestSheets = testSheets;
        bestSetsOnSingleSheet = k;
      } else {
        break;
      }
    }
    targetSetsToPack = Math.max(1, confirmedSets);
  }

  const fullTargetQueue = [];
  for (let s = 0; s < targetSetsToPack; s++) {
    fullTargetQueue.push(...baseSetInstances);
  }

  // 4. Multi-Round Evolutionary Optimization (runs fast within ~260ms evolution budget after setup)
  const tEvoStart = nowMs();
  const timeBudgetMs = 260;
  let roundsEvaluated = 0;

  for (let r = 0; r < rounds; r++) {
    if (r > 0 && nowMs() - tEvoStart > timeBudgetMs) break;
    roundsEvaluated++;

    if (typeof onProgress === 'function') {
      onProgress({
        phase: `Đang tiến hóa lồng ghép đa mẫu (Thế hệ ${r + 1}/${rounds})...`,
        percent: Math.min(92, Math.round(20 + ((r + 1) / rounds) * 65)),
      });
    }

    const ordered = makeOrderingForRound(fullTargetQueue, r, rng);
    const gravity = r === 2 ? 'center_top' : 'top_left';
    const candSheets = packInstanceQueueAcrossSheets(ordered, gravity);
    if (candSheets.length === 0) continue;

    const totalPlaced = candSheets.reduce((acc, sh) => acc + sh.placed.length, 0);
    const lastSheet = candSheets[candSheets.length - 1];
    let maxUsedY = 0;
    for (const p of lastSheet.placed) {
      if (p.yMm + p.boxH > maxUsedY) maxUsedY = p.yMm + p.boxH;
    }

    const tuple = [candSheets.length, -totalPlaced, maxUsedY];
    const isBetter =
      !bestMetricTuple ||
      tuple[0] < bestMetricTuple[0] ||
      (tuple[0] === bestMetricTuple[0] && tuple[1] < bestMetricTuple[1]) ||
      (tuple[0] === bestMetricTuple[0] && tuple[1] === bestMetricTuple[1] && tuple[2] < bestMetricTuple[2] - 0.5);

    if (isBetter) {
      bestMetricTuple = tuple;
      bestSheets = candSheets;
      if (candSheets.length === 1 && totalPlaced === fullTargetQueue.length) {
        bestSetsOnSingleSheet = targetSetsToPack;
      }
    }
  }

  // Bonus check: during evolution, if 1 sheet was super compact (maxUsedY < 0.72 * safeMaxY) and autoFillSheet, test if +1 extra full set now fits!
  if (
    autoFillSheet &&
    requestedSets === 1 &&
    bestSheets &&
    bestSheets.length === 1 &&
    nowMs() - tEvoStart < timeBudgetMs + 120
  ) {
    const nextK = targetSetsToPack + 1;
    const plusQueue = [];
    for (let s = 0; s < nextK; s++) plusQueue.push(...baseSetInstances);
    for (const rTry of [0, 1, 3]) {
      const ord = makeOrderingForRound(plusQueue, rTry, rng);
      const trySh = packInstanceQueueAcrossSheets(ord, 'top_left', 2);
      if (trySh.length === 1 && trySh[0].placed.length === plusQueue.length) {
        bestSheets = trySh;
        bestSetsOnSingleSheet = nextK;
        targetSetsToPack = nextK;
        break;
      }
    }
  }

  if (!bestSheets || bestSheets.length === 0) {
    return {
      sheets: [],
      unplacedItems: unplaceableSkus,
      setsPerFirstSheet: 0,
      spareCount: 0,
      requiresBleedOverlap: false,
      utilizationPct: 0,
      roundsEvaluated,
      elapsedMs: r4(nowMs() - t0),
    };
  }

  // 5. Part-in-Concavity / Balanced Spare Stuffing on the final sheet (zero extra sheets added!)
  let spareCount = 0;
  if (fillSpareSlots && bestSheets.length >= 1) {
    const lastSheet = bestSheets[bestSheets.length - 1];
    const areaPlacedBySku = new Float64Array(skus.length);
    for (const p of lastSheet.placed) {
      areaPlacedBySku[p.skuIdx] += p.polyArea;
    }

    const failedSkuSet = new Set();
    const maxSpareAdditions = Math.min(80, Math.max(12, fitCapableSkus.length * 3));

    for (let step = 0; step < maxSpareAdditions; step++) {
      if (failedSkuSet.size >= fitCapableSkus.length) break;

      // Pick next candidate SKU:
      // - 'balanced': pick fit-capable SKU (not yet failed) with smallest accumulated area on sheet (`pack-sticker` Balanced Fill!)
      // - 'set': cycle through SKUs largest-feasible-first so medium & small items tuck into open concavities!
      let chosen = null;
      if (allocationMode === 'balanced') {
        let minAreaSoFar = Infinity;
        for (const sku of fitCapableSkus) {
          if (failedSkuSet.has(sku.skuIdx)) continue;
          if (areaPlacedBySku[sku.skuIdx] < minAreaSoFar) {
            minAreaSoFar = areaPlacedBySku[sku.skuIdx];
            chosen = sku;
          }
        }
      } else {
        const sortedFeasible = [...fitCapableSkus]
          .filter((sk) => !failedSkuSet.has(sk.skuIdx))
          .sort((a, b) => a.areaRank ?? b.polyArea - a.polyArea);
        chosen = sortedFeasible[step % sortedFeasible.length] || sortedFeasible[0];
      }

      if (!chosen) break;
      const hit = findBestPlacementOnSheet(lastSheet, chosen, 'top_left');
      if (hit) {
        commitPlacementToSheet(lastSheet, chosen, hit.tpl, hit.xMm, hit.yMm);
        areaPlacedBySku[chosen.skuIdx] += chosen.polyArea;
        spareCount++;
      } else {
        failedSkuSet.add(chosen.skuIdx);
      }
    }
  }

  // 6. Smoothly center each sheet's nested cluster within the safe zone & check if any BLEED contours overlap
  let requiresBleedOverlap = false;
  const outputSheets = bestSheets.map((sh, sIdx) => {
    let uMinX = Infinity;
    let uMinY = Infinity;
    let uMaxX = -Infinity;
    let uMaxY = -Infinity;
    for (const p of sh.placed) {
      if (p.worldCutBox.minX < uMinX) uMinX = p.worldCutBox.minX;
      if (p.worldCutBox.minY < uMinY) uMinY = p.worldCutBox.minY;
      if (p.worldCutBox.maxX > uMaxX) uMaxX = p.worldCutBox.maxX;
      if (p.worldCutBox.maxY > uMaxY) uMaxY = p.worldCutBox.maxY;
    }

    const idealDx = (sheetW - (uMaxX - uMinX)) * 0.5 - uMinX;
    const idealDy = (sheetH - (uMaxY - uMinY)) * 0.5 - uMinY;

    const canShiftCluster = (dx, dy) => {
      for (const p of sh.placed) {
        const sku = skus[p.skuIdx];
        const tpl = sku.rotTemplates[p.rotationDeg];
        const nx = r4(p.xMm + dx);
        const ny = r4(p.yMm + dy);
        if (!verifyExactVectorOnSheet(sku, tpl, nx, ny, [])) return false;
      }
      return true;
    };

    let shiftX = 0;
    let shiftY = 0;
    if (canShiftCluster(idealDx, idealDy)) {
      shiftX = idealDx;
      shiftY = idealDy;
    } else {
      let lo = 0;
      let hi = 1;
      for (let it = 0; it < 10; it++) {
        const mid = (lo + hi) * 0.5;
        if (canShiftCluster(idealDx * mid, idealDy * mid)) lo = mid;
        else hi = mid;
      }
      shiftX = idealDx * lo;
      shiftY = idealDy * lo;
    }

    const finalPlaced = sh.placed.map((p) => {
      const xMm = r4(p.xMm + shiftX);
      const yMm = r4(p.yMm + shiftY);
      const worldCut = translatePoly(p.worldCut, shiftX, shiftY);
      const worldBleed = p.worldBleed ? translatePoly(p.worldBleed, shiftX, shiftY) : null;
      return {
        ...p,
        xMm,
        yMm,
        worldCut,
        worldCutBox: polyBounds(worldCut),
        worldBleed,
      };
    });

    // Detect if any pair has BLEED-BLEED touch/overlap so H.2.2 policy is set accurately
    for (let i = 0; i < finalPlaced.length && !requiresBleedOverlap; i++) {
      for (let j = i + 1; j < finalPlaced.length; j++) {
        const A = finalPlaced[i];
        const B = finalPlaced[j];
        const reach = A.bleedOut + B.bleedOut + 0.5;
        if (
          A.worldCutBox.maxX + reach < B.worldCutBox.minX ||
          B.worldCutBox.maxX + reach < A.worldCutBox.minX ||
          A.worldCutBox.maxY + reach < B.worldCutBox.minY ||
          B.worldCutBox.maxY + reach < A.worldCutBox.minY
        ) {
          continue;
        }
        if (A.worldBleed && B.worldBleed) {
          if (polygonMinDistanceMm(A.worldBleed, B.worldBleed) < 0.05) {
            requiresBleedOverlap = true;
            break;
          }
        } else if (A.bleedOut + B.bleedOut > 0) {
          if (polygonMinDistanceMm(A.worldCut, B.worldCut) < A.bleedOut + B.bleedOut + 0.05) {
            requiresBleedOverlap = true;
            break;
          }
        }
      }
    }

    const usedPolyArea = finalPlaced.reduce((acc, p) => acc + p.polyArea, 0);
    const usedBboxArea = finalPlaced.reduce((acc, p) => acc + p.boxW * p.boxH, 0);

    return {
      sheetIndex: sIdx + 1,
      placements: finalPlaced.map((p) => ({
        jobId: p.jobId,
        skuIdx: p.skuIdx,
        xMm: p.xMm,
        yMm: p.yMm,
        rotationDeg: p.rotationDeg,
      })),
      count: finalPlaced.length,
      usedPolyAreaMm2: Math.round(usedPolyArea),
      usedBboxAreaMm2: Math.round(usedBboxArea),
      trueShapeUtilizationPct: Math.min(100, Math.round((usedPolyArea / Math.max(1, approxSafeArea)) * 1000) / 10),
    };
  });

  const firstSheetUtil = outputSheets[0]?.trueShapeUtilizationPct || 0;
  return {
    sheets: outputSheets,
    unplacedItems: unplaceableSkus,
    setsPerFirstSheet: bestSetsOnSingleSheet || (outputSheets.length === 1 ? targetSetsToPack : 0),
    targetSetsPacked: targetSetsToPack,
    spareCount,
    requiresBleedOverlap,
    utilizationPct: firstSheetUtil,
    roundsEvaluated,
    elapsedMs: r4(nowMs() - t0),
  };
}
