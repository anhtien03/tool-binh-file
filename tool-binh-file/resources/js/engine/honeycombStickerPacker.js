/**
 * PrintKit Architecture V1 — Hexagonal / Honeycomb True-Contour Sticker Packer
 *
 * Pure, additive V1 staggered hexagonal lattice packer supporting rigid rotations
 * [0°, 90°, 180°, 270°] (`det = +1`, ZERO scale/shear/mirror, 100% cubic Bézier preservation).
 *
 * Evaluates:
 *  - Uniform non-staggered rectangular baseline grid (0° and 90°) inside the active safe zone.
 *  - Hexagonal Staggered Horizontal Rows (0°, 90°, plus alternating 0°/180° & 90°/270° row flips
 *    and bipartite pair-row tucking for triangles, teardrops, shields, circles, ovals, and hexagons).
 *  - Hexagonal Staggered Vertical Columns (symmetric dual across 0°, 90°, 0°/180°, and 90°/270°).
 *
 * Enforces all physical print-shop & H.2 / H.2.2 contour constraints:
 *  a) Every CUT polygon lies strictly inside `safePolygonMm` (when provided), `marginsMm`,
 *     and outside `quietZoneRectsMm`.
 *  b) Every BLEED polygon stays strictly inside `[0.5..sheetWidthMm-0.5] × [0.5..sheetHeightMm-0.5]`
 *     and outside `quietZoneRectsMm`.
 *  c) Exact 2D Euclidean CUT-to-CUT clearance >= `cutGapMm + 0.08` mm.
 *  d) Two-way BLEED-to-CUT non-intrusion (`polygonMinDistanceMm(bleedA, cutB) >= 0.08` mm and vice-versa).
 *
 * ZERO edits to any LOCKED engine module.
 */

import {
  buildRigidMatrixMm,
  applyRigidMatrixMm,
} from './batchImpositionAdapter.js';

export const HONEYCOMB_PACKER_VERSION = '1.0';

const ALLOWED_ROTS = [0, 90, 180, 270];
const SAFETY_EPS_MM = 0.095; // Strictly > 0.08 mm so H.2 (curveSteps=8) and H.2.2 (flatness=0.002..0.15mm) always pass
const BLEED_SHEET_EDGE_MIN_MM = 0.5;
const QUIET_ZONE_CLEARANCE_EPS_MM = 0.05;
const SOLVER_FLATNESS_MM = 0.03; // Fast adaptive Bézier subdivision (< 0.03mm chord error << SAFETY_EPS_MM)
const METRIC_FLATNESS_MM = 0.015; // High-precision tessellation for reported minCurveClearanceMm
const MAX_SUBDIV_DEPTH = 8;

function r4(v) {
  return Number.isFinite(v) ? Math.round(v * 10000) / 10000 : 0;
}

function subdivideCubicAdaptive(p0, p1, p2, p3, flatnessMm, depth, out) {
  const dx = p3[0] - p0[0];
  const dy = p3[1] - p0[1];
  const lenSq = dx * dx + dy * dy;
  let d1;
  let d2;
  if (lenSq < 1e-12) {
    d1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    d2 = Math.hypot(p2[0] - p0[0], p2[1] - p0[1]);
  } else {
    const invLen = 1 / Math.sqrt(lenSq);
    d1 = Math.abs((p1[0] - p0[0]) * dy - (p1[1] - p0[1]) * dx) * invLen;
    d2 = Math.abs((p2[0] - p0[0]) * dy - (p2[1] - p0[1]) * dx) * invLen;
  }

  if (Math.max(d1, d2) <= flatnessMm || depth >= MAX_SUBDIV_DEPTH) {
    out.push([p3[0], p3[1]]);
    return;
  }

  const p01 = [(p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5];
  const p12 = [(p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5];
  const p23 = [(p2[0] + p3[0]) * 0.5, (p2[1] + p3[1]) * 0.5];
  const p012 = [(p01[0] + p12[0]) * 0.5, (p01[1] + p12[1]) * 0.5];
  const p123 = [(p12[0] + p23[0]) * 0.5, (p12[1] + p23[1]) * 0.5];
  const mid = [(p012[0] + p123[0]) * 0.5, (p012[1] + p123[1]) * 0.5];

  subdivideCubicAdaptive(p0, p01, p012, mid, flatnessMm, depth + 1, out);
  subdivideCubicAdaptive(mid, p123, p23, p3, flatnessMm, depth + 1, out);
}

/**
 * Sample a local contour (`{ beziersMm }` or `Array<[x, y]>`) into a clean closed polygon in mm.
 */
export function sampleLocalContourToPolygonMm(
  contourMm,
  fallbackSizeMm = null,
  flatnessMm = SOLVER_FLATNESS_MM
) {
  const rawPts = [];
  const cmds = contourMm?.beziersMm;

  if (Array.isArray(cmds) && cmds.length >= 3) {
    let cur = [0, 0];
    let startPt = null;
    for (const cmd of cmds) {
      if (!cmd) continue;
      if (cmd.type === 'M' && Array.isArray(cmd.to)) {
        cur = [Number(cmd.to[0]), Number(cmd.to[1])];
        if (!startPt) startPt = cur;
        rawPts.push(cur);
      } else if (cmd.type === 'L' && Array.isArray(cmd.to)) {
        cur = [Number(cmd.to[0]), Number(cmd.to[1])];
        rawPts.push(cur);
      } else if (cmd.type === 'C' && Array.isArray(cmd.c1) && Array.isArray(cmd.c2) && Array.isArray(cmd.to)) {
        const c1 = [Number(cmd.c1[0]), Number(cmd.c1[1])];
        const c2 = [Number(cmd.c2[0]), Number(cmd.c2[1])];
        const to = [Number(cmd.to[0]), Number(cmd.to[1])];
        subdivideCubicAdaptive(cur, c1, c2, to, flatnessMm, 0, rawPts);
        cur = to;
      } else if (cmd.type === 'Z' && startPt) {
        cur = startPt;
      }
    }
  } else if (Array.isArray(contourMm) && contourMm.length >= 3) {
    for (const pt of contourMm) {
      if (Array.isArray(pt) && pt.length >= 2 && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1]))) {
        rawPts.push([Number(pt[0]), Number(pt[1])]);
      }
    }
  }

  const clean = [];
  for (const pt of rawPts) {
    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
    if (
      clean.length === 0 ||
      Math.hypot(pt[0] - clean[clean.length - 1][0], pt[1] - clean[clean.length - 1][1]) > 1e-6
    ) {
      clean.push(pt);
    }
  }
  if (
    clean.length > 2 &&
    Math.hypot(clean[0][0] - clean[clean.length - 1][0], clean[0][1] - clean[clean.length - 1][1]) <= 1e-6
  ) {
    clean.pop();
  }

  if (clean.length >= 3) {
    return clean;
  }

  const w = Number(fallbackSizeMm?.w) > 0 ? Number(fallbackSizeMm.w) : 10;
  const h = Number(fallbackSizeMm?.h) > 0 ? Number(fallbackSizeMm.h) : 10;
  return [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ];
}

function orient2dCoords(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function onSegmentCoords(ax, ay, bx, by, px, py) {
  return (
    Math.min(ax, bx) - 1e-9 <= px &&
    px <= Math.max(ax, bx) + 1e-9 &&
    Math.min(ay, by) - 1e-9 <= py &&
    py <= Math.max(ay, by) + 1e-9
  );
}

function segmentsIntersectCoords(ax, ay, bx, by, cx, cy, dx, dy) {
  const o1 = orient2dCoords(ax, ay, bx, by, cx, cy);
  const o2 = orient2dCoords(ax, ay, bx, by, dx, dy);
  const o3 = orient2dCoords(cx, cy, dx, dy, ax, ay);
  const o4 = orient2dCoords(cx, cy, dx, dy, bx, by);
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) {
    return true;
  }
  if (Math.abs(o1) < 1e-9 && onSegmentCoords(ax, ay, bx, by, cx, cy)) return true;
  if (Math.abs(o2) < 1e-9 && onSegmentCoords(ax, ay, bx, by, dx, dy)) return true;
  if (Math.abs(o3) < 1e-9 && onSegmentCoords(cx, cy, dx, dy, ax, ay)) return true;
  if (Math.abs(o4) < 1e-9 && onSegmentCoords(cx, cy, dx, dy, bx, by)) return true;
  return false;
}

function segmentsStrictlyCrossCoords(ax, ay, bx, by, cx, cy, dx, dy) {
  const o1 = orient2dCoords(ax, ay, bx, by, cx, cy);
  const o2 = orient2dCoords(ax, ay, bx, by, dx, dy);
  const o3 = orient2dCoords(cx, cy, dx, dy, ax, ay);
  const o4 = orient2dCoords(cx, cy, dx, dy, bx, by);
  const eps = 1e-8;
  return (
    ((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) &&
    ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))
  );
}

function pointToSegmentDistSqCoords(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-12) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  let t = ((px - ax) * vx + (py - ay) * vy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const qx = ax + t * vx;
  const qy = ay + t * vy;
  const dx = px - qx;
  const dy = py - qy;
  return dx * dx + dy * dy;
}

function pointInPolygonRayOnly(px, py, poly) {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Exact minimum 2D Euclidean distance between two closed polygons `polyA` and `polyB` in mm.
 * Returns `0` if any segments intersect/touch or one polygon lies inside the other.
 */
export function polygonMinDistanceMm(polyA, polyB) {
  const nA = Array.isArray(polyA) ? polyA.length : 0;
  const nB = Array.isArray(polyB) ? polyB.length : 0;
  if (nA < 3 || nB < 3) return Infinity;

  let aMinX = Infinity;
  let aMinY = Infinity;
  let aMaxX = -Infinity;
  let aMaxY = -Infinity;
  for (let i = 0; i < nA; i++) {
    const x = polyA[i][0];
    const y = polyA[i][1];
    if (x < aMinX) aMinX = x;
    if (y < aMinY) aMinY = y;
    if (x > aMaxX) aMaxX = x;
    if (y > aMaxY) aMaxY = y;
  }

  let bMinX = Infinity;
  let bMinY = Infinity;
  let bMaxX = -Infinity;
  let bMaxY = -Infinity;
  for (let j = 0; j < nB; j++) {
    const x = polyB[j][0];
    const y = polyB[j][1];
    if (x < bMinX) bMinX = x;
    if (y < bMinY) bMinY = y;
    if (x > bMaxX) bMaxX = x;
    if (y > bMaxY) bMaxY = y;
  }

  if (
    aMinX >= bMinX - 1e-6 &&
    aMaxX <= bMaxX + 1e-6 &&
    aMinY >= bMinY - 1e-6 &&
    aMaxY <= bMaxY + 1e-6 &&
    pointInPolygonRayOnly(polyA[0][0], polyA[0][1], polyB)
  ) {
    return 0;
  }
  if (
    bMinX >= aMinX - 1e-6 &&
    bMaxX <= aMaxX + 1e-6 &&
    bMinY >= aMinY - 1e-6 &&
    bMaxY <= aMaxY + 1e-6 &&
    pointInPolygonRayOnly(polyB[0][0], polyB[0][1], polyA)
  ) {
    return 0;
  }

  const ebMinX = new Float64Array(nB);
  const ebMaxX = new Float64Array(nB);
  const ebMinY = new Float64Array(nB);
  const ebMaxY = new Float64Array(nB);
  for (let j = 0; j < nB; j++) {
    const p1 = polyB[j];
    const p2 = polyB[(j + 1) % nB];
    ebMinX[j] = p1[0] < p2[0] ? p1[0] : p2[0];
    ebMaxX[j] = p1[0] > p2[0] ? p1[0] : p2[0];
    ebMinY[j] = p1[1] < p2[1] ? p1[1] : p2[1];
    ebMaxY[j] = p1[1] > p2[1] ? p1[1] : p2[1];
  }

  let bestAIdx = 0;
  let bestBoxSq = Infinity;
  for (let i = 0; i < nA; i++) {
    const px = polyA[i][0];
    const py = polyA[i][1];
    const dx = px < bMinX ? bMinX - px : px > bMaxX ? px - bMaxX : 0;
    const dy = py < bMinY ? bMinY - py : py > bMaxY ? py - bMaxY : 0;
    const dSq = dx * dx + dy * dy;
    if (dSq < bestBoxSq) {
      bestBoxSq = dSq;
      bestAIdx = i;
    }
  }

  let minSq = Infinity;
  const seed = polyA[bestAIdx];
  for (let j = 0; j < nB; j++) {
    const p1 = polyB[j];
    const p2 = polyB[(j + 1) % nB];
    const dSq = pointToSegmentDistSqCoords(seed[0], seed[1], p1[0], p1[1], p2[0], p2[1]);
    if (dSq < minSq) minSq = dSq;
  }

  for (let i = 0; i < nA; i++) {
    const a1 = polyA[i];
    const a2 = polyA[(i + 1) % nA];
    const ax1 = a1[0];
    const ay1 = a1[1];
    const ax2 = a2[0];
    const ay2 = a2[1];
    const eMinX = ax1 < ax2 ? ax1 : ax2;
    const eMaxX = ax1 > ax2 ? ax1 : ax2;
    const eMinY = ay1 < ay2 ? ay1 : ay2;
    const eMaxY = ay1 > ay2 ? ay1 : ay2;

    const dxBox = eMaxX < bMinX ? bMinX - eMaxX : eMinX > bMaxX ? eMinX - bMaxX : 0;
    const dyBox = eMaxY < bMinY ? bMinY - eMaxY : eMinY > bMaxY ? eMinY - bMaxY : 0;
    if (dxBox * dxBox + dyBox * dyBox > minSq) continue;

    for (let j = 0; j < nB; j++) {
      const dxE = eMaxX < ebMinX[j] ? ebMinX[j] - eMaxX : eMinX > ebMaxX[j] ? eMinX - ebMaxX[j] : 0;
      const dyE = eMaxY < ebMinY[j] ? ebMinY[j] - eMaxY : eMinY > ebMaxY[j] ? eMinY - ebMaxY[j] : 0;
      if (dxE * dxE + dyE * dyE > minSq) continue;

      const b1 = polyB[j];
      const b2 = polyB[(j + 1) % nB];
      if (segmentsIntersectCoords(ax1, ay1, ax2, ay2, b1[0], b1[1], b2[0], b2[1])) {
        return 0;
      }
      const d1 = pointToSegmentDistSqCoords(ax1, ay1, b1[0], b1[1], b2[0], b2[1]);
      if (d1 < minSq) minSq = d1;
      const d2 = pointToSegmentDistSqCoords(b1[0], b1[1], ax1, ay1, ax2, ay2);
      if (d2 < minSq) minSq = d2;
    }
  }

  return Math.sqrt(minSq);
}

function compilePolyTemplate(poly) {
  const n = poly.length;
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  const ebMinX = new Float64Array(n);
  const ebMaxX = new Float64Array(n);
  const ebMinY = new Float64Array(n);
  const ebMaxY = new Float64Array(n);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < n; i++) {
    const x = poly[i][0];
    const y = poly[i][1];
    xs[i] = x;
    ys[i] = y;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }

  for (let i = 0; i < n; i++) {
    const inext = i + 1 === n ? 0 : i + 1;
    const x1 = xs[i];
    const y1 = ys[i];
    const x2 = xs[inext];
    const y2 = ys[inext];
    ebMinX[i] = x1 < x2 ? x1 : x2;
    ebMaxX[i] = x1 > x2 ? x1 : x2;
    ebMinY[i] = y1 < y2 ? y1 : y2;
    ebMaxY[i] = y1 > y2 ? y1 : y2;
  }

  const probeSet = new Set();
  for (let i = 0; i < n; i++) {
    if (
      Math.abs(xs[i] - minX) < 1e-3 ||
      Math.abs(xs[i] - maxX) < 1e-3 ||
      Math.abs(ys[i] - minY) < 1e-3 ||
      Math.abs(ys[i] - maxY) < 1e-3
    ) {
      probeSet.add(i);
    }
  }
  const extremeIndices = Int32Array.from(probeSet);

  return { n, xs, ys, ebMinX, ebMaxX, ebMinY, ebMaxY, minX, minY, maxX, maxY, extremeIndices };
}

function pointInCompiledTemplateRay(px, py, tpl) {
  if (px < tpl.minX || px > tpl.maxX || py < tpl.minY || py > tpl.maxY) {
    return false;
  }
  const n = tpl.n;
  const xs = tpl.xs;
  const ys = tpl.ys;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const yi = ys[i];
    const yj = ys[j];
    if ((yi > py) !== (yj > py)) {
      const xi = xs[i];
      const xj = xs[j];
      if (px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
  }
  return inside;
}

function isTemplatePairSeparatedByAtLeast(tplA, ax, ay, tplB, bx, by, reqDistMm) {
  const dx = bx - ax;
  const dy = by - ay;
  const bMinX = tplB.minX + dx;
  const bMaxX = tplB.maxX + dx;
  const bMinY = tplB.minY + dy;
  const bMaxY = tplB.maxY + dy;

  const boxDx = tplA.maxX < bMinX ? bMinX - tplA.maxX : tplA.minX > bMaxX ? tplA.minX - bMaxX : 0;
  if (boxDx >= reqDistMm) return true;
  const boxDy = tplA.maxY < bMinY ? bMinY - tplA.maxY : tplA.minY > bMaxY ? tplA.minY - bMaxY : 0;
  const reqSq = reqDistMm * reqDistMm;
  if (boxDy >= reqDistMm || boxDx * boxDx + boxDy * boxDy >= reqSq) {
    return true;
  }

  const nA = tplA.n;
  const nB = tplB.n;
  const axs = tplA.xs;
  const ays = tplA.ys;
  const bxs = tplB.xs;
  const bys = tplB.ys;
  const aEbMinX = tplA.ebMinX;
  const aEbMaxX = tplA.ebMaxX;
  const aEbMinY = tplA.ebMinY;
  const aEbMaxY = tplA.ebMaxY;
  const bEbMinX = tplB.ebMinX;
  const bEbMaxX = tplB.ebMaxX;
  const bEbMinY = tplB.ebMinY;
  const bEbMaxY = tplB.ebMaxY;

  for (let i = 0; i < nA; i++) {
    const eMinX = aEbMinX[i];
    const eMaxX = aEbMaxX[i];
    const dBoxX = eMaxX < bMinX ? bMinX - eMaxX : eMinX > bMaxX ? eMinX - bMaxX : 0;
    if (dBoxX >= reqDistMm) continue;

    const eMinY = aEbMinY[i];
    const eMaxY = aEbMaxY[i];
    const dBoxY = eMaxY < bMinY ? bMinY - eMaxY : eMinY > bMaxY ? eMinY - bMaxY : 0;
    if (dBoxY >= reqDistMm || dBoxX * dBoxX + dBoxY * dBoxY >= reqSq) continue;

    const iNext = i + 1 === nA ? 0 : i + 1;
    const ax1 = axs[i];
    const ay1 = ays[i];
    const ax2 = axs[iNext];
    const ay2 = ays[iNext];

    for (let j = 0; j < nB; j++) {
      const bjMinX = bEbMinX[j] + dx;
      const bjMaxX = bEbMaxX[j] + dx;
      const dEx = eMaxX < bjMinX ? bjMinX - eMaxX : eMinX > bjMaxX ? eMinX - bjMaxX : 0;
      if (dEx >= reqDistMm) continue;

      const bjMinY = bEbMinY[j] + dy;
      const bjMaxY = bEbMaxY[j] + dy;
      const dEy = eMaxY < bjMinY ? bjMinY - eMaxY : eMinY > bjMaxY ? eMinY - bjMaxY : 0;
      if (dEy >= reqDistMm || dEx * dEx + dEy * dEy >= reqSq) continue;

      const jNext = j + 1 === nB ? 0 : j + 1;
      const bx1 = bxs[j] + dx;
      const by1 = bys[j] + dy;
      const bx2 = bxs[jNext] + dx;
      const by2 = bys[jNext] + dy;

      if (segmentsIntersectCoords(ax1, ay1, ax2, ay2, bx1, by1, bx2, by2)) {
        return false;
      }
      if (pointToSegmentDistSqCoords(ax1, ay1, bx1, by1, bx2, by2) < reqSq) {
        return false;
      }
      if (pointToSegmentDistSqCoords(bx1, by1, ax1, ay1, ax2, ay2) < reqSq) {
        return false;
      }
    }
  }

  if (
    tplA.minX >= bMinX - 1e-5 &&
    tplA.maxX <= bMaxX + 1e-5 &&
    tplA.minY >= bMinY - 1e-5 &&
    tplA.maxY <= bMaxY + 1e-5 &&
    pointInCompiledTemplateRay(axs[0] - dx, ays[0] - dy, tplB)
  ) {
    return false;
  }
  if (
    bMinX >= tplA.minX - 1e-5 &&
    bMaxX <= tplA.maxX + 1e-5 &&
    bMinY >= tplA.minY - 1e-5 &&
    bMaxY <= tplA.maxY + 1e-5 &&
    pointInCompiledTemplateRay(bxs[0] + dx, bys[0] + dy, tplA)
  ) {
    return false;
  }

  return true;
}

function boundedTemplatePairDistanceMm(tplA, ax, ay, tplB, bx, by, minRequiredMm, capDistMm) {
  const dx = bx - ax;
  const dy = by - ay;
  const bMinX = tplB.minX + dx;
  const bMaxX = tplB.maxX + dx;
  const bMinY = tplB.minY + dy;
  const bMaxY = tplB.maxY + dy;

  const boxDx = tplA.maxX < bMinX ? bMinX - tplA.maxX : tplA.minX > bMaxX ? tplA.minX - bMaxX : 0;
  if (boxDx >= capDistMm) return capDistMm;
  const boxDy = tplA.maxY < bMinY ? bMinY - tplA.maxY : tplA.minY > bMaxY ? tplA.minY - bMaxY : 0;
  const capSq = capDistMm * capDistMm;
  if (boxDy >= capDistMm || boxDx * boxDx + boxDy * boxDy >= capSq) {
    return capDistMm;
  }

  const minReqSq = minRequiredMm * minRequiredMm;
  let bestSq = capSq;

  const nA = tplA.n;
  const nB = tplB.n;
  const axs = tplA.xs;
  const ays = tplA.ys;
  const bxs = tplB.xs;
  const bys = tplB.ys;
  const aEbMinX = tplA.ebMinX;
  const aEbMaxX = tplA.ebMaxX;
  const aEbMinY = tplA.ebMinY;
  const aEbMaxY = tplA.ebMaxY;
  const bEbMinX = tplB.ebMinX;
  const bEbMaxX = tplB.ebMaxX;
  const bEbMinY = tplB.ebMinY;
  const bEbMaxY = tplB.ebMaxY;

  for (let i = 0; i < nA; i++) {
    const eMinX = aEbMinX[i];
    const eMaxX = aEbMaxX[i];
    const dBoxX = eMaxX < bMinX ? bMinX - eMaxX : eMinX > bMaxX ? eMinX - bMaxX : 0;
    if (dBoxX * dBoxX >= bestSq) continue;

    const eMinY = aEbMinY[i];
    const eMaxY = aEbMaxY[i];
    const dBoxY = eMaxY < bMinY ? bMinY - eMaxY : eMinY > bMaxY ? eMinY - bMaxY : 0;
    if (dBoxX * dBoxX + dBoxY * dBoxY >= bestSq) continue;

    const iNext = i + 1 === nA ? 0 : i + 1;
    const ax1 = axs[i];
    const ay1 = ays[i];
    const ax2 = axs[iNext];
    const ay2 = ays[iNext];

    for (let j = 0; j < nB; j++) {
      const bjMinX = bEbMinX[j] + dx;
      const bjMaxX = bEbMaxX[j] + dx;
      const dEx = eMaxX < bjMinX ? bjMinX - eMaxX : eMinX > bjMaxX ? eMinX - bjMaxX : 0;
      if (dEx * dEx >= bestSq) continue;

      const bjMinY = bEbMinY[j] + dy;
      const bjMaxY = bEbMaxY[j] + dy;
      const dEy = eMaxY < bjMinY ? bjMinY - eMaxY : eMinY > bjMaxY ? eMinY - bjMaxY : 0;
      if (dEx * dEx + dEy * dEy >= bestSq) continue;

      const jNext = j + 1 === nB ? 0 : j + 1;
      const bx1 = bxs[j] + dx;
      const by1 = bys[j] + dy;
      const bx2 = bxs[jNext] + dx;
      const by2 = bys[jNext] + dy;

      if (segmentsIntersectCoords(ax1, ay1, ax2, ay2, bx1, by1, bx2, by2)) {
        return 0;
      }
      const d1 = pointToSegmentDistSqCoords(ax1, ay1, bx1, by1, bx2, by2);
      if (d1 < minReqSq) return 0;
      if (d1 < bestSq) bestSq = d1;

      const d2 = pointToSegmentDistSqCoords(bx1, by1, ax1, ay1, ax2, ay2);
      if (d2 < minReqSq) return 0;
      if (d2 < bestSq) bestSq = d2;
    }
  }

  if (
    tplA.minX >= bMinX - 1e-5 &&
    tplA.maxX <= bMaxX + 1e-5 &&
    tplA.minY >= bMinY - 1e-5 &&
    tplA.maxY <= bMaxY + 1e-5 &&
    pointInCompiledTemplateRay(axs[0] - dx, ays[0] - dy, tplB)
  ) {
    return 0;
  }
  if (
    bMinX >= tplA.minX - 1e-5 &&
    bMaxX <= tplA.maxX + 1e-5 &&
    bMinY >= tplA.minY - 1e-5 &&
    bMaxY <= tplA.maxY + 1e-5 &&
    pointInCompiledTemplateRay(bxs[0] + dx, bys[0] + dy, tplA)
  ) {
    return 0;
  }

  return Math.sqrt(bestSq);
}

function computeMaxBleedReachMm(localCutPoly, localBleedPoly) {
  if (!localBleedPoly || localBleedPoly.length < 3) return 0;
  const nC = localCutPoly.length;
  let maxOutset = 0;
  for (let b = 0; b < localBleedPoly.length; b++) {
    const bx = localBleedPoly[b][0];
    const by = localBleedPoly[b][1];
    let minSq = Infinity;
    for (let i = 0; i < nC; i++) {
      const p1 = localCutPoly[i];
      const p2 = localCutPoly[(i + 1) % nC];
      const dSq = pointToSegmentDistSqCoords(bx, by, p1[0], p1[1], p2[0], p2[1]);
      if (dSq < minSq) minSq = dSq;
    }
    const d = Math.sqrt(minSq);
    if (d > maxOutset) maxOutset = d;
  }
  return maxOutset;
}

function normalizeQuietZoneRects(quietZoneRectsMm) {
  if (!Array.isArray(quietZoneRectsMm) || quietZoneRectsMm.length === 0) return [];
  const out = [];
  for (const rc of quietZoneRectsMm) {
    if (!rc || typeof rc !== 'object') continue;
    let minX;
    let minY;
    let maxX;
    let maxY;
    if (
      Number.isFinite(rc.x0Mm) &&
      Number.isFinite(rc.x1Mm) &&
      Number.isFinite(rc.y0Mm) &&
      Number.isFinite(rc.y1Mm)
    ) {
      minX = Number(rc.x0Mm);
      maxX = Number(rc.x1Mm);
      minY = Number(rc.y0Mm);
      maxY = Number(rc.y1Mm);
    } else {
      const x = Number(rc.xMm ?? rc.x ?? 0);
      const y = Number(rc.yMm ?? rc.y ?? 0);
      const w = Number(rc.wMm ?? rc.w ?? 0);
      const h = Number(rc.hMm ?? rc.h ?? 0);
      minX = x;
      minY = y;
      maxX = x + w;
      maxY = y + h;
    }
    if (Number.isFinite(minX) && Number.isFinite(maxX) && maxX > minX && maxY > minY) {
      const poly = [
        [minX, minY],
        [maxX, minY],
        [maxX, maxY],
        [minX, maxY],
      ];
      out.push({
        minX,
        minY,
        maxX,
        maxY,
        tpl: compilePolyTemplate(poly),
      });
    }
  }
  return out;
}

function isPointInsideSafePolygonFast(px, py, safePoly, eps = 1e-4) {
  const n = safePoly.length;
  const epsSq = eps * eps;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xj = safePoly[j][0];
    const yj = safePoly[j][1];
    const xi = safePoly[i][0];
    const yi = safePoly[i][1];
    if (
      px >= (xj < xi ? xj : xi) - eps &&
      px <= (xj > xi ? xj : xi) + eps &&
      py >= (yj < yi ? yj : yi) - eps &&
      py <= (yj > yi ? yj : yi) + eps &&
      pointToSegmentDistSqCoords(px, py, xj, yj, xi, yi) <= epsSq
    ) {
      return true;
    }
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function translateLocalPolyByRigidMatrix(localPoly, xMm, yMm, tw, th, rot) {
  const mat = buildRigidMatrixMm(xMm, yMm, tw, th, rot);
  const out = new Array(localPoly.length);
  for (let i = 0; i < localPoly.length; i++) {
    out[i] = applyRigidMatrixMm(mat, localPoly[i]);
  }
  return out;
}

function buildSafeCrossZones(safePoly, sMinX, sMinY, sMaxX, sMaxY) {
  let innerMinX = sMinX;
  let innerMaxX = sMaxX;
  let innerMinY = sMinY;
  let innerMaxY = sMaxY;
  for (const [vx, vy] of safePoly) {
    if (vx > sMinX + 1e-3 && vx < (sMinX + sMaxX) * 0.5 && vx > innerMinX) innerMinX = vx;
    if (vx < sMaxX - 1e-3 && vx > (sMinX + sMaxX) * 0.5 && vx < innerMaxX) innerMaxX = vx;
    if (vy > sMinY + 1e-3 && vy < (sMinY + sMaxY) * 0.5 && vy > innerMinY) innerMinY = vy;
    if (vy < sMaxY - 1e-3 && vy > (sMinY + sMaxY) * 0.5 && vy < innerMaxY) innerMaxY = vy;
  }
  const vStripValid =
    innerMaxX > innerMinX &&
    isPointInsideSafePolygonFast(innerMinX + 1e-3, sMinY + 1e-3, safePoly) &&
    isPointInsideSafePolygonFast(innerMaxX - 1e-3, sMinY + 1e-3, safePoly) &&
    isPointInsideSafePolygonFast(innerMinX + 1e-3, sMaxY - 1e-3, safePoly) &&
    isPointInsideSafePolygonFast(innerMaxX - 1e-3, sMaxY - 1e-3, safePoly);

  const hStripValid =
    innerMaxY > innerMinY &&
    isPointInsideSafePolygonFast(sMinX + 1e-3, innerMinY + 1e-3, safePoly) &&
    isPointInsideSafePolygonFast(sMaxX - 1e-3, innerMinY + 1e-3, safePoly) &&
    isPointInsideSafePolygonFast(sMinX + 1e-3, innerMaxY - 1e-3, safePoly) &&
    isPointInsideSafePolygonFast(sMaxX - 1e-3, innerMaxY - 1e-3, safePoly);

  return {
    hasCross: vStripValid && hStripValid,
    innerMinX,
    innerMaxX,
    innerMinY,
    innerMaxY,
  };
}

/**
 * Exact monotone binary search for minimum parameter `v` in `[lo, hi]` satisfying `predicate(v)`.
 * Returns `null` if `predicate(hi)` is false.
 */
function binarySearchMinValid(lo, hi, predicate, iterations = 16) {
  if (hi < lo) return null;
  if (predicate(lo)) return r4(lo);
  if (!predicate(hi)) return null;
  let left = lo;
  let right = hi;
  for (let iter = 0; iter < iterations; iter++) {
    const mid = (left + right) * 0.5;
    if (predicate(mid)) {
      right = mid;
    } else {
      left = mid;
    }
  }
  const rounded = r4(right + 0.0005);
  return predicate(rounded) ? rounded : r4(right + 0.001);
}

/**
 * PrintKit V1 Hexagonal / Honeycomb True-Contour Sticker Packer.
 */
export function packHoneycombV1({
  contourMm,
  bleedContourMm = null,
  targetSizeMm,
  sheetWidthMm,
  sheetHeightMm,
  cutGapMm = 2.0,
  bleedOutsetMm = 2.0,
  safePolygonMm = null,
  marginsMm = { top: 6, bottom: 6, left: 6, right: 6 },
  quietZoneRectsMm = [],
  allowSameJobBleedOverlap = true,
} = {}) {
  const sheetW = Number(sheetWidthMm) || 320;
  const sheetH = Number(sheetHeightMm) || 360;
  const cutGap = Math.max(0, Number(cutGapMm) || 0);
  const bleedOutset = Math.max(0, Number(bleedOutsetMm) || 0);

  const localCutPoly = sampleLocalContourToPolygonMm(contourMm, targetSizeMm, SOLVER_FLATNESS_MM);
  let tw = Number(targetSizeMm?.w);
  let th = Number(targetSizeMm?.h);
  if (!Number.isFinite(tw) || tw <= 0 || !Number.isFinite(th) || th <= 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of localCutPoly) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    tw = Math.max(0.1, maxX - minX);
    th = Math.max(0.1, maxY - minY);
  }

  const hasExplicitBleed =
    bleedContourMm !== null &&
    bleedContourMm !== undefined &&
    ((Array.isArray(bleedContourMm?.beziersMm) && bleedContourMm.beziersMm.length >= 3) ||
      (Array.isArray(bleedContourMm) && bleedContourMm.length >= 3));
  const localBleedPoly = hasExplicitBleed
    ? sampleLocalContourToPolygonMm(bleedContourMm, null, SOLVER_FLATNESS_MM)
    : null;

  const maxBleedReachMm = hasExplicitBleed
    ? computeMaxBleedReachMm(localCutPoly, localBleedPoly)
    : bleedOutset;

  const cutTplByRot = {};
  const bleedTplByRot = {};
  const rectCutTplByRot = {};
  const rectBleedTplByRot = {};
  const boxByRot = {};

  for (const rot of ALLOWED_ROTS) {
    const rotCut = translateLocalPolyByRigidMatrix(localCutPoly, 0, 0, tw, th, rot);
    const cTpl = compilePolyTemplate(rotCut);
    cutTplByRot[rot] = cTpl;

    const bw = rot === 90 || rot === 270 ? th : tw;
    const bh = rot === 90 || rot === 270 ? tw : th;
    const cutSpanW = Math.max(0.1, cTpl.maxX - cTpl.minX);
    const cutSpanH = Math.max(0.1, cTpl.maxY - cTpl.minY);
    boxByRot[rot] = { w: bw, h: bh, cutSpanW, cutSpanH };

    rectCutTplByRot[rot] = compilePolyTemplate([
      [cTpl.minX, cTpl.minY],
      [cTpl.maxX, cTpl.minY],
      [cTpl.maxX, cTpl.maxY],
      [cTpl.minX, cTpl.maxY],
    ]);

    if (localBleedPoly) {
      const rotBleed = translateLocalPolyByRigidMatrix(localBleedPoly, 0, 0, tw, th, rot);
      const bTpl = compilePolyTemplate(rotBleed);
      bleedTplByRot[rot] = bTpl;
      rectBleedTplByRot[rot] = compilePolyTemplate([
        [bTpl.minX, bTpl.minY],
        [bTpl.maxX, bTpl.minY],
        [bTpl.maxX, bTpl.maxY],
        [bTpl.minX, bTpl.maxY],
      ]);
    }
  }

  const mLeft = Math.max(0, Number(marginsMm?.left ?? 6));
  const mRight = Math.max(0, Number(marginsMm?.right ?? 6));
  const mTop = Math.max(0, Number(marginsMm?.top ?? 6));
  const mBottom = Math.max(0, Number(marginsMm?.bottom ?? 6));

  const hasSafePoly = Array.isArray(safePolygonMm) && safePolygonMm.length >= 3;
  const cleanSafePoly = hasSafePoly
    ? safePolygonMm.map((pt) => [Number(pt[0]), Number(pt[1])])
    : null;

  let safeMinX = mLeft;
  let safeMaxX = sheetW - mRight;
  let safeMinY = mTop;
  let safeMaxY = sheetH - mBottom;

  if (cleanSafePoly) {
    let pMinX = Infinity;
    let pMinY = Infinity;
    let pMaxX = -Infinity;
    let pMaxY = -Infinity;
    for (const [x, y] of cleanSafePoly) {
      if (x < pMinX) pMinX = x;
      if (y < pMinY) pMinY = y;
      if (x > pMaxX) pMaxX = x;
      if (y > pMaxY) pMaxY = y;
    }
    safeMinX = Math.max(safeMinX, pMinX);
    safeMaxX = Math.min(safeMaxX, pMaxX);
    safeMinY = Math.max(safeMinY, pMinY);
    safeMaxY = Math.min(safeMaxY, pMaxY);
  }

  const safeCross = cleanSafePoly
    ? buildSafeCrossZones(cleanSafePoly, safeMinX, safeMinY, safeMaxX, safeMaxY)
    : null;

  const quietRects = normalizeQuietZoneRects(quietZoneRectsMm);
  const implicitBleedMargin = !hasExplicitBleed ? bleedOutset : 0;
  const bleedSheetMinX = BLEED_SHEET_EDGE_MIN_MM + implicitBleedMargin;
  const bleedSheetMaxX = sheetW - BLEED_SHEET_EDGE_MIN_MM - implicitBleedMargin;
  const bleedSheetMinY = BLEED_SHEET_EDGE_MIN_MM + implicitBleedMargin;
  const bleedSheetMaxY = sheetH - BLEED_SHEET_EDGE_MIN_MM - implicitBleedMargin;

  const reqCutDistMm = hasExplicitBleed
    ? cutGap + SAFETY_EPS_MM
    : Math.max(cutGap, allowSameJobBleedOverlap ? bleedOutset : 2 * bleedOutset) + SAFETY_EPS_MM;

  const safeBleedSkipDistMm = Math.max(
    reqCutDistMm,
    (allowSameJobBleedOverlap ? maxBleedReachMm : 2 * maxBleedReachMm) + SAFETY_EPS_MM + 0.25
  );

  function isPtInSafeFast(px, py) {
    if (
      px < safeMinX - 1e-4 ||
      px > safeMaxX + 1e-4 ||
      py < safeMinY - 1e-4 ||
      py > safeMaxY + 1e-4
    ) {
      return false;
    }
    if (!cleanSafePoly) return true;
    if (safeCross && safeCross.hasCross) {
      if (
        (px >= safeCross.innerMinX && px <= safeCross.innerMaxX) ||
        (py >= safeCross.innerMinY && py <= safeCross.innerMaxY)
      ) {
        return true;
      }
    }
    return isPointInsideSafePolygonFast(px, py, cleanSafePoly);
  }

  function isTemplateInSafeZone(cTpl, bTpl, xMm, yMm) {
    const cMinX = cTpl.minX + xMm;
    const cMaxX = cTpl.maxX + xMm;
    const cMinY = cTpl.minY + yMm;
    const cMaxY = cTpl.maxY + yMm;

    if (
      cMinX < safeMinX - 1e-4 ||
      cMaxX > safeMaxX + 1e-4 ||
      cMinY < safeMinY - 1e-4 ||
      cMaxY > safeMaxY + 1e-4
    ) {
      return false;
    }

    if (hasExplicitBleed && bTpl) {
      if (
        bTpl.minX + xMm < BLEED_SHEET_EDGE_MIN_MM - 1e-4 ||
        bTpl.maxX + xMm > sheetW - BLEED_SHEET_EDGE_MIN_MM + 1e-4 ||
        bTpl.minY + yMm < BLEED_SHEET_EDGE_MIN_MM - 1e-4 ||
        bTpl.maxY + yMm > sheetH - BLEED_SHEET_EDGE_MIN_MM + 1e-4
      ) {
        return false;
      }
    } else if (
      cMinX < bleedSheetMinX - 1e-4 ||
      cMaxX > bleedSheetMaxX + 1e-4 ||
      cMinY < bleedSheetMinY - 1e-4 ||
      cMaxY > bleedSheetMaxY + 1e-4
    ) {
      return false;
    }

    if (cleanSafePoly) {
      const all4CornersIn =
        isPtInSafeFast(cMinX, cMinY) &&
        isPtInSafeFast(cMaxX, cMinY) &&
        isPtInSafeFast(cMaxX, cMaxY) &&
        isPtInSafeFast(cMinX, cMaxY);

      if (!all4CornersIn) {
        const xs = cTpl.xs;
        const ys = cTpl.ys;
        const ext = cTpl.extremeIndices;
        for (let k = 0; k < ext.length; k++) {
          const idx = ext[k];
          if (!isPtInSafeFast(xs[idx] + xMm, ys[idx] + yMm)) {
            return false;
          }
        }
        const n = cTpl.n;
        for (let i = 0; i < n; i++) {
          if (!isPtInSafeFast(xs[i] + xMm, ys[i] + yMm)) {
            return false;
          }
        }
        const sn = cleanSafePoly.length;
        for (let s = 0; s < sn; s++) {
          const sp1 = cleanSafePoly[s];
          const sp2 = cleanSafePoly[s + 1 === sn ? 0 : s + 1];
          const sMinX = sp1[0] < sp2[0] ? sp1[0] : sp2[0];
          const sMaxX = sp1[0] > sp2[0] ? sp1[0] : sp2[0];
          const sMinY = sp1[1] < sp2[1] ? sp1[1] : sp2[1];
          const sMaxY = sp1[1] > sp2[1] ? sp1[1] : sp2[1];
          if (cMaxX < sMinX || cMinX > sMaxX || cMaxY < sMinY || cMinY > sMaxY) continue;
          if (
            sp1[0] > cMinX + 1e-4 &&
            sp1[0] < cMaxX - 1e-4 &&
            sp1[1] > cMinY + 1e-4 &&
            sp1[1] < cMaxY - 1e-4 &&
            pointInCompiledTemplateRay(sp1[0] - xMm, sp1[1] - yMm, cTpl)
          ) {
            return false;
          }
          for (let i = 0; i < n; i++) {
            if (
              cTpl.ebMaxX[i] + xMm < sMinX ||
              cTpl.ebMinX[i] + xMm > sMaxX ||
              cTpl.ebMaxY[i] + yMm < sMinY ||
              cTpl.ebMinY[i] + yMm > sMaxY
            ) {
              continue;
            }
            const iNext = i + 1 === n ? 0 : i + 1;
            if (
              segmentsStrictlyCrossCoords(
                xs[i] + xMm,
                ys[i] + yMm,
                xs[iNext] + xMm,
                ys[iNext] + yMm,
                sp1[0],
                sp1[1],
                sp2[0],
                sp2[1]
              )
            ) {
              return false;
            }
          }
        }
      }
    }

    if (quietRects.length > 0) {
      const qCutClear = QUIET_ZONE_CLEARANCE_EPS_MM;
      const qImplicitBleedClear = implicitBleedMargin + QUIET_ZONE_CLEARANCE_EPS_MM;
      for (let q = 0; q < quietRects.length; q++) {
        const qr = quietRects[q];
        if (hasExplicitBleed && bTpl) {
          if (
            bTpl.maxX + xMm > qr.minX - qCutClear &&
            bTpl.minX + xMm < qr.maxX + qCutClear &&
            bTpl.maxY + yMm > qr.minY - qCutClear &&
            bTpl.minY + yMm < qr.maxY + qCutClear
          ) {
            if (!isTemplatePairSeparatedByAtLeast(bTpl, xMm, yMm, qr.tpl, 0, 0, qCutClear)) {
              return false;
            }
          }
          if (
            cMaxX > qr.minX - qCutClear &&
            cMinX < qr.maxX + qCutClear &&
            cMaxY > qr.minY - qCutClear &&
            cMinY < qr.maxY + qCutClear
          ) {
            if (!isTemplatePairSeparatedByAtLeast(cTpl, xMm, yMm, qr.tpl, 0, 0, qCutClear)) {
              return false;
            }
          }
        } else if (
          cMaxX > qr.minX - qImplicitBleedClear &&
          cMinX < qr.maxX + qImplicitBleedClear &&
          cMaxY > qr.minY - qImplicitBleedClear &&
          cMinY < qr.maxY + qImplicitBleedClear
        ) {
          if (!isTemplatePairSeparatedByAtLeast(cTpl, xMm, yMm, qr.tpl, 0, 0, qImplicitBleedClear)) {
            return false;
          }
        }
      }
    }

    return true;
  }

  function isSinglePlacementInSafeZone(rot, xMm, yMm) {
    return isTemplateInSafeZone(cutTplByRot[rot], bleedTplByRot[rot] || null, xMm, yMm);
  }

  function isRectCellInSafeZone(rot, xMm, yMm) {
    return isTemplateInSafeZone(rectCutTplByRot[rot], rectBleedTplByRot[rot] || null, xMm, yMm);
  }

  /**
   * Exact pair validity check:
   *  a) `polygonMinDistanceMm(cutA, cutB) >= cutGapMm + SAFETY_EPS_MM` (> cutGapMm + 0.08)
   *  b) Two-way `polygonMinDistanceMm(bleedA, cutB) >= SAFETY_EPS_MM` (> 0.08) & vice versa
   *  c) Optional `polygonMinDistanceMm(bleedA, bleedB) >= SAFETY_EPS_MM` when `!allowSameJobBleedOverlap`
   */
  function isPairValid(rotA, ax, ay, rotB, bx, by) {
    const cutA = cutTplByRot[rotA];
    const cutB = cutTplByRot[rotB];
    if (!hasExplicitBleed) {
      return isTemplatePairSeparatedByAtLeast(cutA, ax, ay, cutB, bx, by, reqCutDistMm);
    }

    const dBounded = boundedTemplatePairDistanceMm(
      cutA,
      ax,
      ay,
      cutB,
      bx,
      by,
      reqCutDistMm,
      safeBleedSkipDistMm
    );
    if (dBounded < reqCutDistMm) return false;
    if (dBounded >= safeBleedSkipDistMm - 1e-6) return true;

    const bleedA = bleedTplByRot[rotA];
    const bleedB = bleedTplByRot[rotB];
    if (!isTemplatePairSeparatedByAtLeast(bleedA, ax, ay, cutB, bx, by, SAFETY_EPS_MM)) {
      return false;
    }
    if (!isTemplatePairSeparatedByAtLeast(cutA, ax, ay, bleedB, bx, by, SAFETY_EPS_MM)) {
      return false;
    }
    if (!allowSameJobBleedOverlap) {
      if (!isTemplatePairSeparatedByAtLeast(bleedA, ax, ay, bleedB, bx, by, SAFETY_EPS_MM)) {
        return false;
      }
    }
    return true;
  }

  const usableW = safeMaxX - safeMinX;
  const usableH = safeMaxY - safeMinY;
  if (usableW <= 0.2 || usableH <= 0.2) {
    return {
      placements: [],
      count: 0,
      baselineGridCount: 0,
      gainCount: 0,
      gainPercent: 0,
      strategyUsed: 'none',
      rowPitchMm: 0,
      colPitchMm: 0,
      pitchXMm: 0,
      pitchYMm: 0,
      minCurveClearanceMm: r4(cutGap),
      requiresBleedOverlap: false,
    };
  }

  /**
   * Place a pairwise-valid relative lattice cluster onto the sheet, searching safe shifts
   * around exact sheet center `(sheetW / 2, sheetH / 2)` so corner notches never drop items
   * unnecessarily, then smoothly pulling the cluster as close to exact sheet center as safe.
   */
  function placeAndCenterCluster(relItems, checkFn = isSinglePlacementInSafeZone) {
    if (!relItems || relItems.length === 0) return [];
    let uMinX = Infinity;
    let uMinY = Infinity;
    let uMaxX = -Infinity;
    let uMaxY = -Infinity;
    for (let i = 0; i < relItems.length; i++) {
      const it = relItems[i];
      const cTpl = cutTplByRot[it.rotationDeg];
      if (it.xMm + cTpl.minX < uMinX) uMinX = it.xMm + cTpl.minX;
      if (it.yMm + cTpl.minY < uMinY) uMinY = it.yMm + cTpl.minY;
      if (it.xMm + cTpl.maxX > uMaxX) uMaxX = it.xMm + cTpl.maxX;
      if (it.yMm + cTpl.maxY > uMaxY) uMaxY = it.yMm + cTpl.maxY;
    }

    const spanW = uMaxX - uMinX;
    const spanH = uMaxY - uMinY;
    const idealDx = (sheetW - spanW) * 0.5 - uMinX;
    const idealDy = (sheetH - spanH) * 0.5 - uMinY;
    const safeCenterDx = safeMinX + (usableW - spanW) * 0.5 - uMinX;
    const safeCenterDy = safeMinY + (usableH - spanH) * 0.5 - uMinY;

    const minAllowedDx = safeMinX - uMinX;
    const maxAllowedDx = safeMaxX - uMaxX;
    const minAllowedDy = safeMinY - uMinY;
    const maxAllowedDy = safeMaxY - uMaxY;

    const xCandidates = [idealDx];
    if (Math.abs(safeCenterDx - idealDx) > 0.05) xCandidates.push(safeCenterDx);
    if (maxAllowedDx >= minAllowedDx) {
      const halfSlackX = (maxAllowedDx - minAllowedDx) * 0.5;
      if (halfSlackX > 0.25) {
        const midX = (minAllowedDx + maxAllowedDx) * 0.5;
        xCandidates.push(
          midX - halfSlackX * 0.4,
          midX + halfSlackX * 0.4,
          midX - halfSlackX * 0.75,
          midX + halfSlackX * 0.75,
          minAllowedDx + 0.15,
          maxAllowedDx - 0.15
        );
      }
    }

    const yCandidates = [idealDy];
    if (Math.abs(safeCenterDy - idealDy) > 0.05) yCandidates.push(safeCenterDy);
    if (maxAllowedDy >= minAllowedDy) {
      const halfSlackY = (maxAllowedDy - minAllowedDy) * 0.5;
      if (halfSlackY > 0.25) {
        const midY = (minAllowedDy + maxAllowedDy) * 0.5;
        yCandidates.push(
          midY - halfSlackY * 0.4,
          midY + halfSlackY * 0.4,
          midY - halfSlackY * 0.75,
          midY + halfSlackY * 0.75,
          minAllowedDy + 0.15,
          maxAllowedDy - 0.15
        );
      }
    }

    let bestAccepted = [];
    let bestShiftDist = Infinity;

    for (let xi = 0; xi < xCandidates.length; xi++) {
      const sx = xCandidates[xi];
      for (let yi = 0; yi < yCandidates.length; yi++) {
        const sy = yCandidates[yi];
        const dist = Math.hypot(sx - idealDx, sy - idealDy);
        if (bestAccepted.length === relItems.length && dist >= bestShiftDist - 1e-5) {
          continue;
        }
        const accepted = [];
        for (let k = 0; k < relItems.length; k++) {
          const it = relItems[k];
          const px = r4(it.xMm + sx);
          const py = r4(it.yMm + sy);
          if (checkFn(it.rotationDeg, px, py)) {
            accepted.push({ xMm: px, yMm: py, rotationDeg: it.rotationDeg });
          }
        }
        if (
          accepted.length > bestAccepted.length ||
          (accepted.length === bestAccepted.length && accepted.length > 0 && dist < bestShiftDist - 1e-5)
        ) {
          bestAccepted = accepted;
          bestShiftDist = dist;
        }
      }
    }

    if (bestAccepted.length === 0) return [];

    // Re-center the accepted subset symmetrically toward `(sheetW / 2, sheetH / 2)`
    let aMinX = Infinity;
    let aMinY = Infinity;
    let aMaxX = -Infinity;
    let aMaxY = -Infinity;
    for (let i = 0; i < bestAccepted.length; i++) {
      const p = bestAccepted[i];
      const cTpl = cutTplByRot[p.rotationDeg];
      if (p.xMm + cTpl.minX < aMinX) aMinX = p.xMm + cTpl.minX;
      if (p.yMm + cTpl.minY < aMinY) aMinY = p.yMm + cTpl.minY;
      if (p.xMm + cTpl.maxX > aMaxX) aMaxX = p.xMm + cTpl.maxX;
      if (p.yMm + cTpl.maxY > aMaxY) aMaxY = p.yMm + cTpl.maxY;
    }

    const targetShiftX = (sheetW - (aMaxX - aMinX)) * 0.5 - aMinX;
    const targetShiftY = (sheetH - (aMaxY - aMinY)) * 0.5 - aMinY;

    const isDeltaSafe = (dx, dy) => {
      for (let i = 0; i < bestAccepted.length; i++) {
        const p = bestAccepted[i];
        if (!checkFn(p.rotationDeg, r4(p.xMm + dx), r4(p.yMm + dy))) {
          return false;
        }
      }
      return true;
    };

    let curDx = 0;
    let curDy = 0;
    if (isDeltaSafe(targetShiftX, targetShiftY)) {
      curDx = targetShiftX;
      curDy = targetShiftY;
    } else {
      let lo = 0;
      let hi = 1;
      for (let iter = 0; iter < 12; iter++) {
        const mid = (lo + hi) * 0.5;
        if (isDeltaSafe(targetShiftX * mid, targetShiftY * mid)) lo = mid;
        else hi = mid;
      }
      curDx = targetShiftX * lo;
      curDy = targetShiftY * lo;

      if (isDeltaSafe(targetShiftX, curDy)) {
        curDx = targetShiftX;
      } else {
        let xLo = 0;
        let xHi = 1;
        for (let iter = 0; iter < 10; iter++) {
          const mid = (xLo + xHi) * 0.5;
          if (isDeltaSafe(curDx + (targetShiftX - curDx) * mid, curDy)) xLo = mid;
          else xHi = mid;
        }
        curDx = curDx + (targetShiftX - curDx) * xLo;
      }

      if (isDeltaSafe(curDx, targetShiftY)) {
        curDy = targetShiftY;
      } else {
        let yLo = 0;
        let yHi = 1;
        for (let iter = 0; iter < 10; iter++) {
          const mid = (yLo + yHi) * 0.5;
          if (isDeltaSafe(curDx, curDy + (targetShiftY - curDy) * mid)) yLo = mid;
          else yHi = mid;
        }
        curDy = curDy + (targetShiftY - curDy) * yLo;
      }
    }

    if (isDeltaSafe(curDx, curDy)) {
      return bestAccepted.map((p) => ({
        xMm: r4(p.xMm + curDx),
        yMm: r4(p.yMm + curDy),
        rotationDeg: p.rotationDeg,
      }));
    }
    return bestAccepted;
  }

  // =========================================================================
  // 1. BASELINE UNIFORM NON-STAGGERED RECTANGULAR GRID (0° & 90°)
  // =========================================================================
  let baselineGridCount = 0;
  let bestUniformTruePlacements = [];
  let bestUniformPitchX = 0;
  let bestUniformPitchY = 0;

  for (const rot of [0, 90]) {
    const { w: bw, h: bh, cutSpanW, cutSpanH } = boxByRot[rot];
    if (cutSpanW > usableW + 1e-4 || cutSpanH > usableH + 1e-4) continue;

    // Rectangular grid baseline (boxW + cutGap, boxH + cutGap, rectangular cell safe check)
    const rectPitchX = Math.max(
      bw + cutGap,
      !allowSameJobBleedOverlap ? bw + 2 * bleedOutset : bw + cutGap
    );
    const rectPitchY = Math.max(
      bh + cutGap,
      !allowSameJobBleedOverlap ? bh + 2 * bleedOutset : bh + cutGap
    );
    if (bw <= usableW + 1e-4 && bh <= usableH + 1e-4) {
      const rCols = Math.max(1, Math.floor((usableW - bw + 1e-4) / rectPitchX) + 1);
      const rRows = Math.max(1, Math.floor((usableH - bh + 1e-4) / rectPitchY) + 1);
      const rectRel = [];
      for (let r = 0; r < rRows; r++) {
        for (let c = 0; c < rCols; c++) {
          rectRel.push({ xMm: r4(c * rectPitchX), yMm: r4(r * rectPitchY), rotationDeg: rot });
        }
      }
      const rectPlaced = placeAndCenterCluster(rectRel, isRectCellInSafeZone);
      if (rectPlaced.length > baselineGridCount) {
        baselineGridCount = rectPlaced.length;
      }
    }

    // Validated uniform fallback candidate (respecting SAFETY_EPS_MM)
    const maxSearchX = Math.max(bw, cutSpanW) + cutGap + 2 * Math.max(bleedOutset, maxBleedReachMm) + 2.0;
    const maxSearchY = Math.max(bh, cutSpanH) + cutGap + 2 * Math.max(bleedOutset, maxBleedReachMm) + 2.0;
    const safePitchX =
      binarySearchMinValid(cutSpanW + cutGap, maxSearchX, (dx) => isPairValid(rot, 0, 0, rot, dx, 0)) ??
      r4(maxSearchX);
    const safePitchY =
      binarySearchMinValid(cutSpanH + cutGap, maxSearchY, (dy) => isPairValid(rot, 0, 0, rot, 0, dy)) ??
      r4(maxSearchY);

    const cols = Math.max(1, Math.floor((usableW - cutSpanW + 1e-4) / safePitchX) + 1);
    const rows = Math.max(1, Math.floor((usableH - cutSpanH + 1e-4) / safePitchY) + 1);
    const rel = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        rel.push({ xMm: r4(c * safePitchX), yMm: r4(r * safePitchY), rotationDeg: rot });
      }
    }
    const placed = placeAndCenterCluster(rel, isSinglePlacementInSafeZone);
    if (placed.length > bestUniformTruePlacements.length) {
      bestUniformTruePlacements = placed;
      bestUniformPitchX = safePitchX;
      bestUniformPitchY = safePitchY;
    }
  }

  const candidates = [
    {
      strategy: 'uniform_grid',
      placements: bestUniformTruePlacements,
      rowPitchMm: bestUniformPitchY,
      colPitchMm: bestUniformPitchX,
      pitchXMm: bestUniformPitchX,
      pitchYMm: bestUniformPitchY,
      priority: 99,
    },
  ];

  function buildCandidateClusterFromRows({
    rotEven,
    rotOdd,
    colPitch,
    yPositions,
    evenShifted,
    oddCountMode, // 'same' | 'minus_one'
  }) {
    const spanWEven = boxByRot[rotEven].cutSpanW;
    const spanWOdd = boxByRot[rotOdd].cutSpanW;
    const unshiftedSpanW = evenShifted ? spanWOdd : spanWEven;
    const shiftedSpanW = evenShifted ? spanWEven : spanWOdd;

    const maxColsUnshifted = Math.floor((usableW - unshiftedSpanW + 1e-4) / colPitch) + 1;
    if (maxColsUnshifted < 1) return null;

    const maxColsShiftedFit =
      usableW - colPitch * 0.5 - shiftedSpanW >= -1e-4
        ? Math.floor((usableW - colPitch * 0.5 - shiftedSpanW + 1e-4) / colPitch) + 1
        : 0;
    const targetShiftedCols =
      oddCountMode === 'same'
        ? Math.min(maxColsUnshifted, maxColsShiftedFit)
        : Math.min(Math.max(0, maxColsUnshifted - 1), maxColsShiftedFit);

    const rel = [];
    for (let r = 0; r < yPositions.length; r++) {
      const isOdd = r % 2 === 1;
      const rot = isOdd ? rotOdd : rotEven;
      const isShiftedRow = evenShifted ? !isOdd : isOdd;
      const cols = isShiftedRow ? targetShiftedCols : maxColsUnshifted;
      if (cols <= 0) continue;
      const xOffset = isShiftedRow ? colPitch * 0.5 : 0;
      const y = yPositions[r];
      for (let c = 0; c < cols; c++) {
        rel.push({
          xMm: r4(xOffset + c * colPitch),
          yMm: r4(y),
          rotationDeg: rot,
        });
      }
    }
    return placeAndCenterCluster(rel, isSinglePlacementInSafeZone);
  }

  function buildCandidateClusterFromCols({
    rotEven,
    rotOdd,
    rowPitch,
    xPositions,
    evenShifted,
    oddCountMode, // 'same' | 'minus_one'
  }) {
    const spanHEven = boxByRot[rotEven].cutSpanH;
    const spanHOdd = boxByRot[rotOdd].cutSpanH;
    const unshiftedSpanH = evenShifted ? spanHOdd : spanHEven;
    const shiftedSpanH = evenShifted ? spanHEven : spanHOdd;

    const maxRowsUnshifted = Math.floor((usableH - unshiftedSpanH + 1e-4) / rowPitch) + 1;
    if (maxRowsUnshifted < 1) return null;

    const maxRowsShiftedFit =
      usableH - rowPitch * 0.5 - shiftedSpanH >= -1e-4
        ? Math.floor((usableH - rowPitch * 0.5 - shiftedSpanH + 1e-4) / rowPitch) + 1
        : 0;
    const targetShiftedRows =
      oddCountMode === 'same'
        ? Math.min(maxRowsUnshifted, maxRowsShiftedFit)
        : Math.min(Math.max(0, maxRowsUnshifted - 1), maxRowsShiftedFit);

    const rel = [];
    for (let c = 0; c < xPositions.length; c++) {
      const isOdd = c % 2 === 1;
      const rot = isOdd ? rotOdd : rotEven;
      const isShiftedCol = evenShifted ? !isOdd : isOdd;
      const rows = isShiftedCol ? targetShiftedRows : maxRowsUnshifted;
      if (rows <= 0) continue;
      const yOffset = isShiftedCol ? rowPitch * 0.5 : 0;
      const x = xPositions[c];
      for (let r = 0; r < rows; r++) {
        rel.push({
          xMm: r4(x),
          yMm: r4(yOffset + r * rowPitch),
          rotationDeg: rot,
        });
      }
    }
    return placeAndCenterCluster(rel, isSinglePlacementInSafeZone);
  }

  function areCompiledTemplatesCongruent(tplA, tplB, tolMm = 0.015) {
    if (!tplA || !tplB) return tplA === tplB;
    if (
      Math.abs(tplA.minX - tplB.minX) > tolMm ||
      Math.abs(tplA.maxX - tplB.maxX) > tolMm ||
      Math.abs(tplA.minY - tplB.minY) > tolMm ||
      Math.abs(tplA.maxY - tplB.maxY) > tolMm
    ) {
      return false;
    }
    const tolSq = tolMm * tolMm;
    const checkVertsClose = (src, dst) => {
      const ns = src.n;
      const nd = dst.n;
      for (let i = 0; i < ns; i++) {
        const px = src.xs[i];
        const py = src.ys[i];
        let minSq = Infinity;
        for (let j = 0; j < nd; j++) {
          const jNext = j + 1 === nd ? 0 : j + 1;
          const dSq = pointToSegmentDistSqCoords(px, py, dst.xs[j], dst.ys[j], dst.xs[jNext], dst.ys[jNext]);
          if (dSq < minSq) {
            minSq = dSq;
            if (minSq <= tolSq) break;
          }
        }
        if (minSq > tolSq) return false;
      }
      return true;
    };
    return checkVertsClose(tplA, tplB) && checkVertsClose(tplB, tplA);
  }

  function areRotationsCongruent(rotA, rotB) {
    if (rotA === rotB) return true;
    if (!areCompiledTemplatesCongruent(cutTplByRot[rotA], cutTplByRot[rotB])) return false;
    if (localBleedPoly && !areCompiledTemplatesCongruent(bleedTplByRot[rotA], bleedTplByRot[rotB])) {
      return false;
    }
    return true;
  }

  const isRot90SameAs0 = areRotationsCongruent(0, 90);
  const isRot180SameAs0 = areRotationsCongruent(0, 180);
  const isRot270SameAs90 = areRotationsCongruent(90, 270);

  // =========================================================================
  // 2. HEXAGONAL STAGGERED HORIZONTAL ROWS
  //    Base orientations 0° & 90°, plus alternating 0°/180° & 90°/270° row flips!
  // =========================================================================
  const rowOrientationConfigs = [{ rotEven: 0, rotOdd: 0, label: 'honeycomb_rows_0', priority: 1 }];
  if (!isRot90SameAs0) {
    rowOrientationConfigs.push({ rotEven: 90, rotOdd: 90, label: 'honeycomb_rows_90', priority: 1 });
  }
  if (!isRot180SameAs0) {
    rowOrientationConfigs.push(
      { rotEven: 0, rotOdd: 180, label: 'honeycomb_rows_flip_0_180', priority: 2 },
      { rotEven: 180, rotOdd: 0, label: 'honeycomb_rows_flip_180_0', priority: 2 }
    );
  }
  if (!isRot270SameAs90 && !isRot90SameAs0) {
    rowOrientationConfigs.push(
      { rotEven: 90, rotOdd: 270, label: 'honeycomb_rows_flip_90_270', priority: 2 },
      { rotEven: 270, rotOdd: 90, label: 'honeycomb_rows_flip_270_90', priority: 2 }
    );
  }

  for (const cfg of rowOrientationConfigs) {
    const { rotEven, rotOdd, label, priority } = cfg;
    const bEven = boxByRot[rotEven];
    const bOdd = boxByRot[rotOdd];
    const maxW = Math.max(bEven.w, bOdd.w, bEven.cutSpanW, bOdd.cutSpanW);
    const maxH = Math.max(bEven.h, bOdd.h, bEven.cutSpanH, bOdd.cutSpanH);
    const minCutSpanW = Math.min(bEven.cutSpanW, bOdd.cutSpanW);
    const minCutSpanH = Math.min(bEven.cutSpanH, bOdd.cutSpanH);
    if (minCutSpanW > usableW + 1e-4 || minCutSpanH > usableH + 1e-4) continue;

    const maxExtra = cutGap + 2 * Math.max(bleedOutset, maxBleedReachMm) + 2.5;
    const minSameRowDx = binarySearchMinValid(
      Math.max(reqCutDistMm, minCutSpanW * 0.4),
      maxW + maxExtra,
      (dx) => isPairValid(rotEven, 0, 0, rotEven, dx, 0) && isPairValid(rotOdd, 0, 0, rotOdd, dx, 0)
    );
    if (minSameRowDx === null) continue;

    const colPitchesToTest = [minSameRowDx];
    const boxColPitch = r4(maxW + cutGap);
    if (boxColPitch > minSameRowDx + 0.05 && isPairValid(rotEven, 0, 0, rotEven, boxColPitch, 0)) {
      colPitchesToTest.push(boxColPitch);
    }

    // Also test slightly spread same-row pitch within the same column count N (shrinks staggered rowPitch!)
    const maxColsAtTight = Math.floor((usableW - bEven.cutSpanW + 1e-4) / minSameRowDx) + 1;
    if (maxColsAtTight >= 2) {
      const spreadSameN = r4((usableW - bEven.cutSpanW - 0.2) / (maxColsAtTight - 1));
      if (spreadSameN > minSameRowDx + 0.25 && spreadSameN <= minSameRowDx * 1.28) {
        colPitchesToTest.push(spreadSameN);
      }
      if (maxColsAtTight >= 3) {
        const spreadMinusOne = r4((usableW - bEven.cutSpanW - 0.2) / (maxColsAtTight - 1.5));
        if (spreadMinusOne > minSameRowDx + 0.25 && spreadMinusOne <= minSameRowDx * 1.35) {
          colPitchesToTest.push(spreadMinusOne);
        }
      }
    }

    for (let cpIdx = 0; cpIdx < colPitchesToTest.length; cpIdx++) {
      const colPitch = colPitchesToTest[cpIdx];
      const candPriority = cpIdx === 0 ? priority : priority + 0.5;
      const halfCol = colPitch * 0.5;
      const loRowPitch = rotEven === rotOdd ? minCutSpanH * 0.45 : Math.max(0.5, minCutSpanH * 0.2);
      const hiRowPitch = maxH + maxExtra;

      const isUniformStaggerRowPitchValid = (rp) => {
        // Adjacent staggered rows: row 0 (rotEven) <-> row 1 (rotOdd)
        if (!isPairValid(rotEven, 0, 0, rotOdd, halfCol, rp)) return false;
        if (!isPairValid(rotEven, 0, 0, rotOdd, -halfCol, rp)) return false;
        if (rotEven !== rotOdd) {
          if (!isPairValid(rotOdd, 0, 0, rotEven, halfCol, rp)) return false;
          if (!isPairValid(rotOdd, 0, 0, rotEven, -halfCol, rp)) return false;
        }
        // Second-nearest staggered neighbors at (±1.5 * colPitch, rp)
        if (!isPairValid(rotEven, 0, 0, rotOdd, colPitch + halfCol, rp)) return false;
        if (!isPairValid(rotEven, 0, 0, rotOdd, -(colPitch + halfCol), rp)) return false;
        // Row r vs Row r + 2 (same parity at 2 * rp)
        const rp2 = 2 * rp;
        if (rp2 < maxH + maxExtra) {
          if (!isPairValid(rotEven, 0, 0, rotEven, 0, rp2)) return false;
          if (!isPairValid(rotEven, 0, 0, rotEven, colPitch, rp2)) return false;
          if (!isPairValid(rotEven, 0, 0, rotEven, -colPitch, rp2)) return false;
          if (rotEven !== rotOdd) {
            if (!isPairValid(rotOdd, 0, 0, rotOdd, 0, rp2)) return false;
            if (!isPairValid(rotOdd, 0, 0, rotOdd, colPitch, rp2)) return false;
            if (!isPairValid(rotOdd, 0, 0, rotOdd, -colPitch, rp2)) return false;
          }
        }
        return true;
      };

      const rowPitch = binarySearchMinValid(loRowPitch, hiRowPitch, isUniformStaggerRowPitchValid);
      if (rowPitch !== null) {
        const numRows = Math.max(1, Math.floor((usableH - minCutSpanH + 1e-4) / rowPitch) + 1);
        const yPositions = Array.from({ length: numRows }, (_, r) => r * rowPitch);

        for (const evenShifted of [false, true]) {
          let prevShiftedCols = -1;
          for (const oddCountMode of ['same', 'minus_one']) {
            const unshiftedSpanW = evenShifted ? boxByRot[rotOdd].cutSpanW : boxByRot[rotEven].cutSpanW;
            const shiftedSpanW = evenShifted ? boxByRot[rotEven].cutSpanW : boxByRot[rotOdd].cutSpanW;
            const maxCU = Math.floor((usableW - unshiftedSpanW + 1e-4) / colPitch) + 1;
            const maxCS =
              usableW - colPitch * 0.5 - shiftedSpanW >= -1e-4
                ? Math.floor((usableW - colPitch * 0.5 - shiftedSpanW + 1e-4) / colPitch) + 1
                : 0;
            const effSC =
              oddCountMode === 'same' ? Math.min(maxCU, maxCS) : Math.min(Math.max(0, maxCU - 1), maxCS);
            if (effSC === prevShiftedCols) continue;
            prevShiftedCols = effSC;

            const placed = buildCandidateClusterFromRows({
              rotEven,
              rotOdd,
              colPitch,
              yPositions,
              evenShifted,
              oddCountMode,
            });
            if (placed && placed.length > 0) {
              candidates.push({
                strategy: label,
                placements: placed,
                rowPitchMm: r4(rowPitch),
                colPitchMm: r4(colPitch),
                pitchXMm: r4(colPitch),
                pitchYMm: r4(rowPitch),
                priority: candPriority,
              });
            }
          }
        }
      }

      // For alternating 0°/180° & 90°/270° flips (triangles / teardrops / shields),
      // also solve bipartite (dy01, dy12) pair-band pitch so inverted odd rows tuck tightly into row 0!
      if (rotEven !== rotOdd) {
        const dy01 = binarySearchMinValid(0, hiRowPitch, (dy) => {
          return (
            isPairValid(rotEven, 0, 0, rotOdd, halfCol, dy) &&
            isPairValid(rotEven, 0, 0, rotOdd, -halfCol, dy) &&
            isPairValid(rotEven, 0, 0, rotOdd, colPitch + halfCol, dy) &&
            isPairValid(rotEven, 0, 0, rotOdd, -(colPitch + halfCol), dy)
          );
        });
        if (dy01 !== null) {
          const dy12 = binarySearchMinValid(Math.max(0.5, reqCutDistMm - dy01), hiRowPitch, (dy) => {
            const bandPitch = dy01 + dy;
            return (
              isPairValid(rotOdd, 0, 0, rotEven, halfCol, dy) &&
              isPairValid(rotOdd, 0, 0, rotEven, -halfCol, dy) &&
              isPairValid(rotEven, 0, 0, rotEven, 0, bandPitch) &&
              isPairValid(rotEven, 0, 0, rotEven, colPitch, bandPitch) &&
              isPairValid(rotEven, 0, 0, rotEven, -colPitch, bandPitch) &&
              isPairValid(rotOdd, 0, 0, rotOdd, 0, bandPitch) &&
              isPairValid(rotOdd, 0, 0, rotOdd, colPitch, bandPitch) &&
              isPairValid(rotOdd, 0, 0, rotOdd, -colPitch, bandPitch)
            );
          });

          if (dy12 !== null) {
            const avgRowPitch = (dy01 + dy12) * 0.5;
            const yPositions = [];
            let curY = 0;
            let r = 0;
            while (curY + minCutSpanH <= usableH + 1e-4 && r < 200) {
              yPositions.push(curY);
              curY += r % 2 === 0 ? dy01 : dy12;
              r++;
            }
            if (yPositions.length >= 2) {
              for (const evenShifted of [false, true]) {
                for (const oddCountMode of ['same', 'minus_one']) {
                  const placed = buildCandidateClusterFromRows({
                    rotEven,
                    rotOdd,
                    colPitch,
                    yPositions,
                    evenShifted,
                    oddCountMode,
                  });
                  if (placed && placed.length > 0) {
                    candidates.push({
                      strategy: `${label}_bipartite`,
                      placements: placed,
                      rowPitchMm: r4(avgRowPitch),
                      colPitchMm: r4(colPitch),
                      pitchXMm: r4(colPitch),
                      pitchYMm: r4(avgRowPitch),
                      priority: candPriority,
                    });
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  // =========================================================================
  // 3. HEXAGONAL STAGGERED VERTICAL COLUMNS (Symmetric Dual)
  //    Odd/even columns shift vertically by +rowPitch/2; inter-column X pitch is binary-searched!
  // =========================================================================
  const colOrientationConfigs = [{ rotEven: 0, rotOdd: 0, label: 'honeycomb_cols_0', priority: 1 }];
  if (!isRot90SameAs0) {
    colOrientationConfigs.push({ rotEven: 90, rotOdd: 90, label: 'honeycomb_cols_90', priority: 1 });
  }
  if (!isRot180SameAs0) {
    colOrientationConfigs.push(
      { rotEven: 0, rotOdd: 180, label: 'honeycomb_cols_flip_0_180', priority: 2 },
      { rotEven: 180, rotOdd: 0, label: 'honeycomb_cols_flip_180_0', priority: 2 }
    );
  }
  if (!isRot270SameAs90 && !isRot90SameAs0) {
    colOrientationConfigs.push(
      { rotEven: 90, rotOdd: 270, label: 'honeycomb_cols_flip_90_270', priority: 2 },
      { rotEven: 270, rotOdd: 90, label: 'honeycomb_cols_flip_270_90', priority: 2 }
    );
  }

  for (const cfg of colOrientationConfigs) {
    const { rotEven, rotOdd, label, priority } = cfg;
    const bEven = boxByRot[rotEven];
    const bOdd = boxByRot[rotOdd];
    const maxW = Math.max(bEven.w, bOdd.w, bEven.cutSpanW, bOdd.cutSpanW);
    const maxH = Math.max(bEven.h, bOdd.h, bEven.cutSpanH, bOdd.cutSpanH);
    const minCutSpanW = Math.min(bEven.cutSpanW, bOdd.cutSpanW);
    const minCutSpanH = Math.min(bEven.cutSpanH, bOdd.cutSpanH);
    if (minCutSpanW > usableW + 1e-4 || minCutSpanH > usableH + 1e-4) continue;

    const maxExtra = cutGap + 2 * Math.max(bleedOutset, maxBleedReachMm) + 2.5;
    const minSameColDy = binarySearchMinValid(
      Math.max(reqCutDistMm, minCutSpanH * 0.4),
      maxH + maxExtra,
      (dy) => isPairValid(rotEven, 0, 0, rotEven, 0, dy) && isPairValid(rotOdd, 0, 0, rotOdd, 0, dy)
    );
    if (minSameColDy === null) continue;

    const intraColPitchesToTest = [minSameColDy];
    const boxRowPitch = r4(maxH + cutGap);
    if (boxRowPitch > minSameColDy + 0.05 && isPairValid(rotEven, 0, 0, rotEven, 0, boxRowPitch)) {
      intraColPitchesToTest.push(boxRowPitch);
    }

    const maxRowsAtTight = Math.floor((usableH - bEven.cutSpanH + 1e-4) / minSameColDy) + 1;
    if (maxRowsAtTight >= 2) {
      const spreadSameN = r4((usableH - bEven.cutSpanH - 0.2) / (maxRowsAtTight - 1));
      if (spreadSameN > minSameColDy + 0.25 && spreadSameN <= minSameColDy * 1.28) {
        intraColPitchesToTest.push(spreadSameN);
      }
      if (maxRowsAtTight >= 3) {
        const spreadMinusOne = r4((usableH - bEven.cutSpanH - 0.2) / (maxRowsAtTight - 1.5));
        if (spreadMinusOne > minSameColDy + 0.25 && spreadMinusOne <= minSameColDy * 1.35) {
          intraColPitchesToTest.push(spreadMinusOne);
        }
      }
    }

    for (let rpIdx = 0; rpIdx < intraColPitchesToTest.length; rpIdx++) {
      const intraColPitchY = intraColPitchesToTest[rpIdx];
      const candPriority = rpIdx === 0 ? priority : priority + 0.5;
      const halfRow = intraColPitchY * 0.5;
      const loColPitch = rotEven === rotOdd ? minCutSpanW * 0.45 : Math.max(0.5, minCutSpanW * 0.2);
      const hiColPitch = maxW + maxExtra;

      const isUniformStaggerColPitchValid = (cp) => {
        if (!isPairValid(rotEven, 0, 0, rotOdd, cp, halfRow)) return false;
        if (!isPairValid(rotEven, 0, 0, rotOdd, cp, -halfRow)) return false;
        if (rotEven !== rotOdd) {
          if (!isPairValid(rotOdd, 0, 0, rotEven, cp, halfRow)) return false;
          if (!isPairValid(rotOdd, 0, 0, rotEven, cp, -halfRow)) return false;
        }
        if (!isPairValid(rotEven, 0, 0, rotOdd, cp, intraColPitchY + halfRow)) return false;
        if (!isPairValid(rotEven, 0, 0, rotOdd, cp, -(intraColPitchY + halfRow))) return false;

        const cp2 = 2 * cp;
        if (cp2 < maxW + maxExtra) {
          if (!isPairValid(rotEven, 0, 0, rotEven, cp2, 0)) return false;
          if (!isPairValid(rotEven, 0, 0, rotEven, cp2, intraColPitchY)) return false;
          if (!isPairValid(rotEven, 0, 0, rotEven, cp2, -intraColPitchY)) return false;
          if (rotEven !== rotOdd) {
            if (!isPairValid(rotOdd, 0, 0, rotOdd, cp2, 0)) return false;
            if (!isPairValid(rotOdd, 0, 0, rotOdd, cp2, intraColPitchY)) return false;
            if (!isPairValid(rotOdd, 0, 0, rotOdd, cp2, -intraColPitchY)) return false;
          }
        }
        return true;
      };

      const interColPitchX = binarySearchMinValid(loColPitch, hiColPitch, isUniformStaggerColPitchValid);
      if (interColPitchX !== null) {
        const numCols = Math.max(1, Math.floor((usableW - minCutSpanW + 1e-4) / interColPitchX) + 1);
        const xPositions = Array.from({ length: numCols }, (_, c) => c * interColPitchX);

        for (const evenShifted of [false, true]) {
          let prevShiftedRows = -1;
          for (const oddCountMode of ['same', 'minus_one']) {
            const unshiftedSpanH = evenShifted ? boxByRot[rotOdd].cutSpanH : boxByRot[rotEven].cutSpanH;
            const shiftedSpanH = evenShifted ? boxByRot[rotEven].cutSpanH : boxByRot[rotOdd].cutSpanH;
            const maxRU = Math.floor((usableH - unshiftedSpanH + 1e-4) / intraColPitchY) + 1;
            const maxRS =
              usableH - intraColPitchY * 0.5 - shiftedSpanH >= -1e-4
                ? Math.floor((usableH - intraColPitchY * 0.5 - shiftedSpanH + 1e-4) / intraColPitchY) + 1
                : 0;
            const effSR =
              oddCountMode === 'same' ? Math.min(maxRU, maxRS) : Math.min(Math.max(0, maxRU - 1), maxRS);
            if (effSR === prevShiftedRows) continue;
            prevShiftedRows = effSR;

            const placed = buildCandidateClusterFromCols({
              rotEven,
              rotOdd,
              rowPitch: intraColPitchY,
              xPositions,
              evenShifted,
              oddCountMode,
            });
            if (placed && placed.length > 0) {
              // In staggered-column layout, each column is a staggered rank:
              // `rowPitchMm` reports the compressed staggered rank-to-rank pitch (e.g. ~36.45 mm),
              // `colPitchMm` reports the intra-rank neighbor pitch (e.g. ~42.09 mm),
              // while `pitchXMm` / `pitchYMm` report raw sheet-axis pitches.
              candidates.push({
                strategy: label,
                placements: placed,
                rowPitchMm: r4(interColPitchX),
                colPitchMm: r4(intraColPitchY),
                pitchXMm: r4(interColPitchX),
                pitchYMm: r4(intraColPitchY),
                priority: candPriority,
              });
            }
          }
        }
      }

      if (rotEven !== rotOdd) {
        const dx01 = binarySearchMinValid(0, hiColPitch, (dx) => {
          return (
            isPairValid(rotEven, 0, 0, rotOdd, dx, halfRow) &&
            isPairValid(rotEven, 0, 0, rotOdd, dx, -halfRow) &&
            isPairValid(rotEven, 0, 0, rotOdd, dx, intraColPitchY + halfRow) &&
            isPairValid(rotEven, 0, 0, rotOdd, dx, -(intraColPitchY + halfRow))
          );
        });
        if (dx01 !== null) {
          const dx12 = binarySearchMinValid(Math.max(0.5, reqCutDistMm - dx01), hiColPitch, (dx) => {
            const bandPitch = dx01 + dx;
            return (
              isPairValid(rotOdd, 0, 0, rotEven, dx, halfRow) &&
              isPairValid(rotOdd, 0, 0, rotEven, dx, -halfRow) &&
              isPairValid(rotEven, 0, 0, rotEven, bandPitch, 0) &&
              isPairValid(rotEven, 0, 0, rotEven, bandPitch, intraColPitchY) &&
              isPairValid(rotEven, 0, 0, rotEven, bandPitch, -intraColPitchY) &&
              isPairValid(rotOdd, 0, 0, rotOdd, bandPitch, 0) &&
              isPairValid(rotOdd, 0, 0, rotOdd, bandPitch, intraColPitchY) &&
              isPairValid(rotOdd, 0, 0, rotOdd, bandPitch, -intraColPitchY)
            );
          });

          if (dx12 !== null) {
            const avgRankPitch = (dx01 + dx12) * 0.5;
            const xPositions = [];
            let curX = 0;
            let c = 0;
            while (curX + minCutSpanW <= usableW + 1e-4 && c < 200) {
              xPositions.push(curX);
              curX += c % 2 === 0 ? dx01 : dx12;
              c++;
            }
            if (xPositions.length >= 2) {
              for (const evenShifted of [false, true]) {
                for (const oddCountMode of ['same', 'minus_one']) {
                  const placed = buildCandidateClusterFromCols({
                    rotEven,
                    rotOdd,
                    rowPitch: intraColPitchY,
                    xPositions,
                    evenShifted,
                    oddCountMode,
                  });
                  if (placed && placed.length > 0) {
                    candidates.push({
                      strategy: `${label}_bipartite`,
                      placements: placed,
                      rowPitchMm: r4(avgRankPitch),
                      colPitchMm: r4(intraColPitchY),
                      pitchXMm: r4(avgRankPitch),
                      pitchYMm: r4(intraColPitchY),
                      priority: candPriority,
                    });
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  // =========================================================================
  // 4. SELECT WINNING CANDIDATE & VERIFY PAIRWISE SAFETY
  // =========================================================================
  function clusterAreaMm2(pls) {
    if (!pls || pls.length === 0) return Infinity;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < pls.length; i++) {
      const p = pls[i];
      const cTpl = cutTplByRot[p.rotationDeg];
      if (p.xMm + cTpl.minX < minX) minX = p.xMm + cTpl.minX;
      if (p.yMm + cTpl.minY < minY) minY = p.yMm + cTpl.minY;
      if (p.xMm + cTpl.maxX > maxX) maxX = p.xMm + cTpl.maxX;
      if (p.yMm + cTpl.maxY > maxY) maxY = p.yMm + cTpl.maxY;
    }
    return (maxX - minX) * (maxY - minY);
  }

  // Sort candidates descending by count, then ascending by priority & compact cluster area
  const scoredCandidates = candidates
    .filter((c) => c.placements && c.placements.length > 0)
    .map((c) => ({ ...c, area: clusterAreaMm2(c.placements) }))
    .sort((a, b) => {
      if (b.placements.length !== a.placements.length) {
        return b.placements.length - a.placements.length;
      }
      if (a.priority !== b.priority) {
        return a.priority - b.priority;
      }
      return a.area - b.area;
    });

  let envMinX = Infinity;
  let envMaxX = -Infinity;
  let envMinY = Infinity;
  let envMaxY = -Infinity;
  for (const rot of ALLOWED_ROTS) {
    const cT = cutTplByRot[rot];
    const bT = bleedTplByRot[rot];
    const loX = bT ? Math.min(cT.minX, bT.minX) : cT.minX - implicitBleedMargin;
    const hiX = bT ? Math.max(cT.maxX, bT.maxX) : cT.maxX + implicitBleedMargin;
    const loY = bT ? Math.min(cT.minY, bT.minY) : cT.minY - implicitBleedMargin;
    const hiY = bT ? Math.max(cT.maxY, bT.maxY) : cT.maxY + implicitBleedMargin;
    if (loX < envMinX) envMinX = loX;
    if (hiX > envMaxX) envMaxX = hiX;
    if (loY < envMinY) envMinY = loY;
    if (hiY > envMaxY) envMaxY = hiY;
  }
  const maxEnvSpanX = Math.max(0.1, envMaxX - envMinX);
  const maxEnvSpanY = Math.max(0.1, envMaxY - envMinY);
  const maxInteractDx = maxEnvSpanX + safeBleedSkipDistMm + 0.5;
  const maxInteractDy = maxEnvSpanY + safeBleedSkipDistMm + 0.5;

  let winner = candidates[0];
  for (const cand of scoredCandidates) {
    const sortedPls = [...cand.placements].sort((a, b) => (a.yMm !== b.yMm ? a.yMm - b.yMm : a.xMm - b.xMm));
    let allSafe = true;
    // Both compiled-template predicates depend only on rotations and the
    // exact relative offset. Repeated grid neighbours need one check per offset.
    const checked = new Set();
    for (let i = 0; i < sortedPls.length && allSafe; i++) {
      const pi = sortedPls[i];
      if (!isSinglePlacementInSafeZone(pi.rotationDeg, pi.xMm, pi.yMm)) {
        allSafe = false;
        break;
      }
      for (let j = i + 1; j < sortedPls.length; j++) {
        const pj = sortedPls[j];
        if (pj.yMm - pi.yMm > maxInteractDy) break;
        if (Math.abs(pj.xMm - pi.xMm) > maxInteractDx) continue;
        const key = [pi.rotationDeg, pj.rotationDeg, pj.xMm - pi.xMm, pj.yMm - pi.yMm].join(',');
        if (checked.has(key)) continue;
        checked.add(key);
        if (!isPairValid(pi.rotationDeg, pi.xMm, pi.yMm, pj.rotationDeg, pj.xMm, pj.yMm)) {
          allSafe = false;
          break;
        }
      }
    }
    if (allSafe) {
      winner = cand;
      break;
    }
  }

  // Deterministic top-to-bottom, left-to-right ordering so partial remainder sheets fill cleanly row-by-row
  const finalPlacements = (winner.placements || [])
    .map((p) => ({
      xMm: r4(p.xMm),
      yMm: r4(p.yMm),
      rotationDeg: p.rotationDeg,
    }))
    .sort((a, b) => (Math.abs(a.yMm - b.yMm) > 0.25 ? a.yMm - b.yMm : a.xMm - b.xMm));

  // =========================================================================
  // 5. HIGH-PRECISION METRICS WITH AABB SPATIAL PRE-FILTERING & SWEEP-LINE
  // =========================================================================
  const metricCutPoly = sampleLocalContourToPolygonMm(contourMm, targetSizeMm, METRIC_FLATNESS_MM);
  const metricBleedPoly = hasExplicitBleed
    ? sampleLocalContourToPolygonMm(bleedContourMm, null, METRIC_FLATNESS_MM)
    : null;

  const metricCutTplByRot = {};
  const metricBleedTplByRot = {};
  for (const rot of ALLOWED_ROTS) {
    metricCutTplByRot[rot] = compilePolyTemplate(
      translateLocalPolyByRigidMatrix(metricCutPoly, 0, 0, tw, th, rot)
    );
    if (metricBleedPoly) {
      metricBleedTplByRot[rot] = compilePolyTemplate(
        translateLocalPolyByRigidMatrix(metricBleedPoly, 0, 0, tw, th, rot)
      );
    }
  }

  const nFinal = finalPlacements.length;
  const cutMinX = new Float64Array(nFinal);
  const cutMaxX = new Float64Array(nFinal);
  const cutMinY = new Float64Array(nFinal);
  const cutMaxY = new Float64Array(nFinal);
  const bleedMinX = metricBleedPoly ? new Float64Array(nFinal) : null;
  const bleedMaxX = metricBleedPoly ? new Float64Array(nFinal) : null;
  const bleedMinY = metricBleedPoly ? new Float64Array(nFinal) : null;
  const bleedMaxY = metricBleedPoly ? new Float64Array(nFinal) : null;

  for (let i = 0; i < nFinal; i++) {
    const p = finalPlacements[i];
    const ct = metricCutTplByRot[p.rotationDeg];
    cutMinX[i] = ct.minX + p.xMm;
    cutMaxX[i] = ct.maxX + p.xMm;
    cutMinY[i] = ct.minY + p.yMm;
    cutMaxY[i] = ct.maxY + p.yMm;
    if (metricBleedPoly) {
      const bt = metricBleedTplByRot[p.rotationDeg];
      bleedMinX[i] = bt.minX + p.xMm;
      bleedMaxX[i] = bt.maxX + p.xMm;
      bleedMinY[i] = bt.minY + p.yMm;
      bleedMaxY[i] = bt.maxY + p.yMm;
    }
  }

  let minCutClearance = Infinity;
  let requiresBleedOverlap = false;

  if (nFinal >= 2) {
    const p0 = finalPlacements[0];
    const p1 = finalPlacements[1];
    minCutClearance = boundedTemplatePairDistanceMm(
      metricCutTplByRot[p0.rotationDeg],
      p0.xMm,
      p0.yMm,
      metricCutTplByRot[p1.rotationDeg],
      p1.xMm,
      p1.yMm,
      0,
      sheetW + sheetH
    );
  }

  const bleedOverlapScanSpan = 2 * Math.max(bleedOutset, maxBleedReachMm) + 0.25;
  const implicitBleedThresh = 2 * bleedOutset + 0.05;

  // minCutClearance can only decrease. An already-tested offset cannot
  // improve it a second time or change a previously checked overlap result.
  const measured = new Set();
  for (let i = 0; i < nFinal; i++) {
    const pi = finalPlacements[i];
    const mCutI = metricCutTplByRot[pi.rotationDeg];
    const mBleedI = metricBleedPoly ? metricBleedTplByRot[pi.rotationDeg] : null;
    const cMinXi = cutMinX[i];
    const cMaxXi = cutMaxX[i];
    const cMinYi = cutMinY[i];
    const cMaxYi = cutMaxY[i];

    for (let j = i + 1; j < nFinal; j++) {
      const pj = finalPlacements[j];
      const maxRangeY = requiresBleedOverlap
        ? minCutClearance
        : Math.max(minCutClearance, bleedOverlapScanSpan);
      if (pj.yMm - pi.yMm > maxEnvSpanY + maxRangeY + 1.0) {
        break;
      }

      const xRange = Math.max(maxRangeY, implicitBleedThresh);
      if (Math.abs(pj.xMm - pi.xMm) > maxEnvSpanX + xRange + 1) continue;
      const offsetKey = [pi.rotationDeg, pj.rotationDeg, pj.xMm - pi.xMm, pj.yMm - pi.yMm].join(',');
      if (measured.has(offsetKey)) continue;
      measured.add(offsetKey);

      const dxCut =
        cutMinX[j] > cMaxXi ? cutMinX[j] - cMaxXi : cMinXi > cutMaxX[j] ? cMinXi - cutMaxX[j] : 0;
      const dyCut =
        cutMinY[j] > cMaxYi ? cutMinY[j] - cMaxYi : cMinYi > cutMaxY[j] ? cMinYi - cutMaxY[j] : 0;

      if (
        dxCut <= minCutClearance &&
        dyCut <= minCutClearance &&
        dxCut * dxCut + dyCut * dyCut <= minCutClearance * minCutClearance + 1e-9
      ) {
        const dCut = boundedTemplatePairDistanceMm(
          mCutI,
          pi.xMm,
          pi.yMm,
          metricCutTplByRot[pj.rotationDeg],
          pj.xMm,
          pj.yMm,
          0,
          minCutClearance
        );
        if (dCut < minCutClearance) minCutClearance = dCut;
        if (!metricBleedPoly && bleedOutset > 0 && dCut < implicitBleedThresh) {
          requiresBleedOverlap = true;
        }
      } else if (!metricBleedPoly && !requiresBleedOverlap && bleedOutset > 0) {
        if (
          dxCut < implicitBleedThresh &&
          dyCut < implicitBleedThresh &&
          dxCut * dxCut + dyCut * dyCut < implicitBleedThresh * implicitBleedThresh
        ) {
          const dCutB = boundedTemplatePairDistanceMm(
            mCutI,
            pi.xMm,
            pi.yMm,
            metricCutTplByRot[pj.rotationDeg],
            pj.xMm,
            pj.yMm,
            0,
            implicitBleedThresh
          );
          if (dCutB < implicitBleedThresh) {
            requiresBleedOverlap = true;
          }
        }
      }

      if (metricBleedPoly && !requiresBleedOverlap) {
        const dxBleed =
          bleedMinX[j] > bleedMaxX[i]
            ? bleedMinX[j] - bleedMaxX[i]
            : bleedMinX[i] > bleedMaxX[j]
            ? bleedMinX[i] - bleedMaxX[j]
            : 0;
        const dyBleed =
          bleedMinY[j] > bleedMaxY[i]
            ? bleedMinY[j] - bleedMaxY[i]
            : bleedMinY[i] > bleedMaxY[j]
            ? bleedMinY[i] - bleedMaxY[j]
            : 0;
        if (dxBleed < 0.05 && dyBleed < 0.05) {
          if (
            !isTemplatePairSeparatedByAtLeast(
              mBleedI,
              pi.xMm,
              pi.yMm,
              metricBleedTplByRot[pj.rotationDeg],
              pj.xMm,
              pj.yMm,
              0.05
            )
          ) {
            requiresBleedOverlap = true;
          }
        }
      }
    }
  }

  const count = finalPlacements.length;
  const gainCount = Math.max(0, count - baselineGridCount);
  const gainPercent =
    baselineGridCount > 0 ? Math.round(((count - baselineGridCount) / baselineGridCount) * 1000) / 10 : 0;
  const minCurveClearanceMm =
    count >= 2 && Number.isFinite(minCutClearance) ? r4(minCutClearance) : r4(cutGap);

  return {
    placements: finalPlacements,
    count,
    baselineGridCount,
    gainCount,
    gainPercent,
    strategyUsed: winner.strategy || 'uniform_grid',
    rowPitchMm: r4(winner.rowPitchMm || 0),
    colPitchMm: r4(winner.colPitchMm || 0),
    pitchXMm: r4(winner.pitchXMm || 0),
    pitchYMm: r4(winner.pitchYMm || 0),
    minCurveClearanceMm,
    requiresBleedOverlap,
  };
}
