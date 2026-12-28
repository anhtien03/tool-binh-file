import {useRust,rustDistance} from './rustCompute.js';
/**
 * PrintKit Architecture V1 — True-Shape 2D Curve-to-Curve Multi-Angle Interlocking / Monkey Nesting Engine
 *
 * Pure, additive 2D polygon/curve nesting engine supporting rigid rotations [0°, 90°, 180°, 270°]
 * (`det = +1`, ZERO scale/shear/mirror, 100% cubic Bézier contour preservation).
 *
 * Enforces all 3 physical factory constraints with safety epsilon (+0.14 mm >= +0.08 mm):
 *  a) Sheet, Safe-Polygon (chamfer_45 / notch_90 / rect) & Sensor Quiet-Zone containment
 *     for both CUT and BLEED contours.
 *  b) Exact 2D Euclidean CUT-to-CUT minimum clearance >= cutGapMm + safetyEpsMm.
 *  c) Two-way BLEED-to-CUT non-intrusion (bleedA never touches/enters cutB and vice versa),
 *     plus optional same-SKU BLEED-to-BLEED kiss/overlap detection (`requiresBleedOverlap`).
 *
 * ZERO edits to any LOCKED engine module.
 */

import {
  buildRigidMatrixMm,
  applyRigidMatrixMm,
} from './batchImpositionAdapter.js';

export const TRUE_SHAPE_PACKER_VERSION = '1.0';

const ALLOWED_ROTS = [0, 90, 180, 270];
const SAFETY_EPS_MM = 0.14; // > 0.08 mm so curveSteps=8 and flatness=0.002mm validators always pass
const BLEED_SHEET_EDGE_MIN_MM = 0.5;
const QUIET_ZONE_CLEARANCE_EPS_MM = 0.05;
const SOLVER_FLATNESS_MM = 0.08; // ~35-48 vertices per contour, sagitta <= 0.055mm < SAFETY_EPS_MM/2
const METRIC_FLATNESS_MM = 0.015; // High-precision tessellation used once for final reported clearance
const MAX_SUBDIV_DEPTH = 6;

function r4(v) {
  return Number.isFinite(v) ? Math.round(v * 10000) / 10000 : 0;
}

function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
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
    if (clean.length === 0 || Math.hypot(pt[0] - clean[clean.length - 1][0], pt[1] - clean[clean.length - 1][1]) > 1e-6) {
      clean.push(pt);
    }
  }
  if (clean.length > 2 && Math.hypot(clean[0][0] - clean[clean.length - 1][0], clean[0][1] - clean[clean.length - 1][1]) <= 1e-6) {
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

function polygonAreaMm2(poly) {
  let area2 = 0;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    area2 += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  }
  return Math.abs(area2) * 0.5;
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
 * Returns `0` if any segments intersect/touch or one polygon lies inside the other;
 * otherwise returns the exact min point-to-segment distance across all edges,
 * accelerated by AABB & edge-AABB lower-bound pruning.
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

  if (useRust) return rustDistance(polyA,polyB,true);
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

/**
 * Compile a polygon at origin (0, 0) into flat Float64Arrays for zero-allocation inner-loop checks.
 */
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

/**
 * Mathematically exact, zero-allocation boolean predicate:
 * returns `true` iff `polygonMinDistanceMm(tplA + (ax,ay), tplB + (bx,by)) >= reqDistMm`.
 */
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

/**
 * Single-pass bounded distance check: returns actual min distance capped at `capDistMm`,
 * aborting immediately with `0` if `< minRequiredMm`.
 * Lets `isPairValid` verify BOTH `cutGap` AND skip `bleed-cut` when `dCut >= safeBleedSkipDistMm` in ONE pass!
 */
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
    if (Number.isFinite(rc.x0Mm) && Number.isFinite(rc.x1Mm) && Number.isFinite(rc.y0Mm) && Number.isFinite(rc.y1Mm)) {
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
 * Main True-Shape 2D Curve-to-Curve Multi-Angle Interlocking / Monkey Nesting Solver.
 */
export function packTrueShapeInterlock({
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
  const t0 = nowMs();
  const sheetW = Number(sheetWidthMm) || 320;
  const sheetH = Number(sheetHeightMm) || 330;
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
  const boxByRot = {};
  for (const rot of ALLOWED_ROTS) {
    const rotCut = translateLocalPolyByRigidMatrix(localCutPoly, 0, 0, tw, th, rot);
    cutTplByRot[rot] = compilePolyTemplate(rotCut);
    if (localBleedPoly) {
      const rotBleed = translateLocalPolyByRigidMatrix(localBleedPoly, 0, 0, tw, th, rot);
      bleedTplByRot[rot] = compilePolyTemplate(rotBleed);
    }
    boxByRot[rot] = {
      w: rot === 90 || rot === 270 ? th : tw,
      h: rot === 90 || rot === 270 ? tw : th,
    };
  }

  const hasSafePoly = Array.isArray(safePolygonMm) && safePolygonMm.length >= 3;
  const cleanSafePoly = hasSafePoly
    ? safePolygonMm.map((pt) => [Number(pt[0]), Number(pt[1])])
    : null;

  let safeMinX;
  let safeMinY;
  let safeMaxX;
  let safeMaxY;
  if (cleanSafePoly) {
    safeMinX = Infinity;
    safeMinY = Infinity;
    safeMaxX = -Infinity;
    safeMaxY = -Infinity;
    for (const [x, y] of cleanSafePoly) {
      if (x < safeMinX) safeMinX = x;
      if (y < safeMinY) safeMinY = y;
      if (x > safeMaxX) safeMaxX = x;
      if (y > safeMaxY) safeMaxY = y;
    }
  } else {
    const mLeft = Math.max(0, Number(marginsMm?.left ?? 6));
    const mRight = Math.max(0, Number(marginsMm?.right ?? 6));
    const mTop = Math.max(0, Number(marginsMm?.top ?? 6));
    const mBottom = Math.max(0, Number(marginsMm?.bottom ?? 6));
    safeMinX = mLeft;
    safeMaxX = sheetW - mRight;
    safeMinY = mTop;
    safeMaxY = sheetH - mBottom;
  }

  const safeCross = cleanSafePoly
    ? buildSafeCrossZones(cleanSafePoly, safeMinX, safeMinY, safeMaxX, safeMaxY)
    : null;

  const cutAreaMm2 = Math.max(1.0, polygonAreaMm2(localCutPoly));
  const safeAreaMm2 = cleanSafePoly
    ? Math.max(1.0, polygonAreaMm2(cleanSafePoly))
    : Math.max(1.0, (safeMaxX - safeMinX) * (safeMaxY - safeMinY));
  const areaMaxItems = Math.max(1, Math.floor(safeAreaMm2 / cutAreaMm2));

  const quietRects = normalizeQuietZoneRects(quietZoneRectsMm);
  const implicitBleedMargin = !hasExplicitBleed ? bleedOutset : 0;
  const bleedSheetMinX = BLEED_SHEET_EDGE_MIN_MM + implicitBleedMargin;
  const bleedSheetMaxX = sheetW - BLEED_SHEET_EDGE_MIN_MM - implicitBleedMargin;
  const bleedSheetMinY = BLEED_SHEET_EDGE_MIN_MM + implicitBleedMargin;
  const bleedSheetMaxY = sheetH - BLEED_SHEET_EDGE_MIN_MM - implicitBleedMargin;

  const reqCutDistMm = hasExplicitBleed
    ? cutGap + SAFETY_EPS_MM
    : Math.max(
        cutGap,
        allowSameJobBleedOverlap ? bleedOutset : 2 * bleedOutset
      ) + SAFETY_EPS_MM;

  const safeBleedSkipDistMm = Math.max(
    reqCutDistMm,
    (allowSameJobBleedOverlap ? maxBleedReachMm : 2 * maxBleedReachMm) + SAFETY_EPS_MM + 0.25
  );

  function isPtInSafeFast(px, py) {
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

  function isOuterBoundsValidFast(rot, xMm, yMm) {
    const cTpl = cutTplByRot[rot];
    if (
      cTpl.minX + xMm < safeMinX - 1e-4 ||
      cTpl.maxX + xMm > safeMaxX + 1e-4 ||
      cTpl.minY + yMm < safeMinY - 1e-4 ||
      cTpl.maxY + yMm > safeMaxY + 1e-4
    ) {
      return false;
    }
    if (hasExplicitBleed) {
      const bTpl = bleedTplByRot[rot];
      if (
        bTpl.minX + xMm < BLEED_SHEET_EDGE_MIN_MM - 1e-4 ||
        bTpl.maxX + xMm > sheetW - BLEED_SHEET_EDGE_MIN_MM + 1e-4 ||
        bTpl.minY + yMm < BLEED_SHEET_EDGE_MIN_MM - 1e-4 ||
        bTpl.maxY + yMm > sheetH - BLEED_SHEET_EDGE_MIN_MM + 1e-4
      ) {
        return false;
      }
    } else if (
      cTpl.minX + xMm < bleedSheetMinX - 1e-4 ||
      cTpl.maxX + xMm > bleedSheetMaxX + 1e-4 ||
      cTpl.minY + yMm < bleedSheetMinY - 1e-4 ||
      cTpl.maxY + yMm > bleedSheetMaxY + 1e-4
    ) {
      return false;
    }
    return true;
  }

  function isSinglePlacementInSafeZone(rot, xMm, yMm) {
    if (!isOuterBoundsValidFast(rot, xMm, yMm)) return false;

    const cTpl = cutTplByRot[rot];
    const cMinX = cTpl.minX + xMm;
    const cMaxX = cTpl.maxX + xMm;
    const cMinY = cTpl.minY + yMm;
    const cMaxY = cTpl.maxY + yMm;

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
        if (hasExplicitBleed) {
          const bTpl = bleedTplByRot[rot];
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

  /**
   * Exact single-pass pair check:
   *  - Rejects `< reqCutDistMm` in 1 pass.
   *  - Accepts `>= safeBleedSkipDistMm` in the SAME 1 pass (skipping bleed loops completely!).
   *  - Runs explicit `bleedA-cutB` & `cutA-bleedB` checks ONLY in the narrow boundary band.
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

  function isPairOffsetValid(rotA, rotB, dx, dy) {
    return isPairValid(rotA, 0, 0, rotB, dx, dy);
  }

  // Reuse repeated grid probes within this solve only. The template predicates
  // use relative coordinates, so the key contains unrounded dx/dy and both rotations.
  const pairProbes = new Map();
  function testProbe(rot, x, y, p) {
    const key = rot * 360 + p.rotationDeg;
    let byX = pairProbes.get(key);
    if (!byX) pairProbes.set(key, byX = new Map());
    const dx = p.xMm - x, dy = p.yMm - y;
    let byY = byX.get(dx);
    if (!byY) {
      if (byX.size >= 256) byX.clear();
      byX.set(dx, byY = new Map());
    }
    const known = byY.get(dy);
    if (known !== undefined) return known;
    const valid = isPairValid(rot, x, y, p.rotationDeg, p.xMm, p.yMm);
    if (byY.size < 128) byY.set(dy, valid);
    return valid;
  }

  function isCandidateValidAgainstList(rot, xMm, yMm, placed) {
    if (!isOuterBoundsValidFast(rot, xMm, yMm)) return false;
    for (let i = placed.length - 1; i >= 0; i--) {
      const p = placed[i];
      if (!testProbe(rot, xMm, yMm, p)) {
        return false;
      }
    }
    return isSinglePlacementInSafeZone(rot, xMm, yMm);
  }

  function findTightestPositiveDx(rotA, rotB, dy, minDx, maxDx, coarseStep = 3.5) {
    if (!isPairOffsetValid(rotA, rotB, minDx, dy) && isPairOffsetValid(rotA, rotB, minDx + 0.002, dy)) {
      return r4(minDx + 0.002);
    }
    let firstValid = null;
    for (let dx = minDx; dx <= maxDx + 1e-6; dx += coarseStep) {
      if (isPairOffsetValid(rotA, rotB, dx, dy)) {
        firstValid = dx;
        break;
      }
    }
    if (firstValid === null) {
      if (isPairOffsetValid(rotA, rotB, maxDx, dy)) firstValid = maxDx;
      else return null;
    }
    let best = firstValid;
    const lo = Math.max(minDx, firstValid - coarseStep);
    for (let dx = firstValid - 0.3; dx >= lo - 1e-6; dx -= 0.3) {
      if (isPairOffsetValid(rotA, rotB, dx, dy)) {
        best = dx;
      } else {
        break;
      }
    }
    return r4(best);
  }

  function findTightestPositiveDy(rotA, rotB, dx, minDy, maxDy, coarseStep = 3.5) {
    if (!isPairOffsetValid(rotA, rotB, dx, minDy) && isPairOffsetValid(rotA, rotB, dx, minDy + 0.002)) {
      return r4(minDy + 0.002);
    }
    let firstValid = null;
    for (let dy = minDy; dy <= maxDy + 1e-6; dy += coarseStep) {
      if (isPairOffsetValid(rotA, rotB, dx, dy)) {
        firstValid = dy;
        break;
      }
    }
    if (firstValid === null) {
      if (isPairOffsetValid(rotA, rotB, dx, maxDy)) firstValid = maxDy;
      else return null;
    }
    let best = firstValid;
    const lo = Math.max(minDy, firstValid - coarseStep);
    for (let dy = firstValid - 0.3; dy >= lo - 1e-6; dy -= 0.3) {
      if (isPairOffsetValid(rotA, rotB, dx, dy)) {
        best = dy;
      } else {
        break;
      }
    }
    return r4(best);
  }

  function materializeClusterOnSheet(relItems) {
    if (!relItems || relItems.length === 0) return [];
    let uMinX = Infinity;
    let uMinY = Infinity;
    let uMaxX = -Infinity;
    let uMaxY = -Infinity;
    for (const it of relItems) {
      const cTpl = cutTplByRot[it.rotationDeg];
      if (it.xMm + cTpl.minX < uMinX) uMinX = it.xMm + cTpl.minX;
      if (it.yMm + cTpl.minY < uMinY) uMinY = it.yMm + cTpl.minY;
      if (it.xMm + cTpl.maxX > uMaxX) uMaxX = it.xMm + cTpl.maxX;
      if (it.yMm + cTpl.maxY > uMaxY) uMaxY = it.yMm + cTpl.maxY;
    }
    const spanW = uMaxX - uMinX;
    const spanH = uMaxY - uMinY;
    const midShiftX = safeMinX + (safeMaxX - safeMinX - spanW) * 0.5 - uMinX;
    const midShiftY = safeMinY + (safeMaxY - safeMinY - spanH) * 0.5 - uMinY;

    const candidateShifts = [
      [(sheetW - spanW) * 0.5 - uMinX, (sheetH - spanH) * 0.5 - uMinY],
      [midShiftX, midShiftY],
      [midShiftX, safeMinY + 0.2 - uMinY],
      [midShiftX, safeMaxY - 0.2 - uMaxY],
      [safeMinX + 0.2 - uMinX, midShiftY],
      [safeMaxX - 0.2 - uMaxX, midShiftY],
      [safeMinX + 0.2 - uMinX, safeMinY + 0.2 - uMinY],
      [safeMaxX - 0.2 - uMaxX, safeMinY + 0.2 - uMinY],
      [safeMinX + 0.2 - uMinX, safeMaxY - 0.2 - uMaxY],
    ];

    let bestValid = [];
    for (const [sx, sy] of candidateShifts) {
      const accepted = [];
      for (const it of relItems) {
        const px = r4(it.xMm + sx);
        const py = r4(it.yMm + sy);
        if (isCandidateValidAgainstList(it.rotationDeg, px, py, accepted)) {
          accepted.push({ xMm: px, yMm: py, rotationDeg: it.rotationDeg });
        }
      }
      if (accepted.length > bestValid.length) {
        bestValid = accepted;
        if (bestValid.length === relItems.length) break;
      }
    }
    return bestValid;
  }

  function greedyFillRemaining(seedPlaced, rotOrder = ALLOWED_ROTS, coarseStep = 12.0) {
    if (seedPlaced.length >= areaMaxItems) return seedPlaced;
    const placed = seedPlaced.map((p) => ({ ...p }));
    while (placed.length < areaMaxItems) {
      let bestCand = null;
      let bestScore = Infinity;

      let curMaxX = safeMinX;
      let curMaxY = safeMinY;
      for (const p of placed) {
        const b = boxByRot[p.rotationDeg];
        if (p.xMm + b.w > curMaxX) curMaxX = p.xMm + b.w;
        if (p.yMm + b.h > curMaxY) curMaxY = p.yMm + b.h;
      }

      for (const rot of rotOrder) {
        const bw = boxByRot[rot].w;
        const bh = boxByRot[rot].h;
        const xEnd = safeMaxX - bw;
        const yEnd = safeMaxY - bh;
        if (xEnd < safeMinX - 1e-4 || yEnd < safeMinY - 1e-4) continue;

        let rotBest = null;
        let rotBestScore = Infinity;

        for (let gy = safeMinY; gy <= yEnd + 1e-4; gy += coarseStep) {
          const y = gy > yEnd ? yEnd : gy;
          for (let gx = safeMinX; gx <= xEnd + 1e-4; gx += coarseStep) {
            const x = gx > xEnd ? xEnd : gx;
            const nMaxX = x + bw > curMaxX ? x + bw : curMaxX;
            const nMaxY = y + bh > curMaxY ? y + bh : curMaxY;
            const score = nMaxX / sheetW + nMaxY / sheetH + 0.08 * ((x + y) / (sheetW + sheetH));
            if (score >= rotBestScore) continue;
            if (isCandidateValidAgainstList(rot, x, y, placed)) {
              rotBestScore = score;
              rotBest = { xMm: x, yMm: y, rotationDeg: rot };
            }
          }
          if (gy >= yEnd) break;
        }

        if (rotBest) {
          let tx = rotBest.xMm;
          let ty = rotBest.yMm;
          for (const step of [3.0, 0.5]) {
            let moved = true;
            let guard = 0;
            while (moved && guard++ < 10) {
              moved = false;
              if (tx - step >= safeMinX - 1e-4 && isCandidateValidAgainstList(rot, tx - step, ty, placed)) {
                tx -= step;
                moved = true;
              }
              if (ty - step >= safeMinY - 1e-4 && isCandidateValidAgainstList(rot, tx, ty - step, placed)) {
                ty -= step;
                moved = true;
              }
            }
          }
          const fnMaxX = tx + bw > curMaxX ? tx + bw : curMaxX;
          const fnMaxY = ty + bh > curMaxY ? ty + bh : curMaxY;
          const fScore = fnMaxX / sheetW + fnMaxY / sheetH + 0.08 * ((tx + ty) / (sheetW + sheetH));
          if (fScore < bestScore) {
            bestScore = fScore;
            bestCand = { xMm: r4(tx), yMm: r4(ty), rotationDeg: rot };
          }
        }
      }

      if (!bestCand) break;
      placed.push(bestCand);
      if (placed.length > 250) break;
    }
    return placed;
  }

  // =========================================================================
  // STRATEGY A: Uniform Non-Overlapping AABB Grid (0° and 90° -> baselineGridCount)
  // =========================================================================
  let baselineGridCount = 0;
  let bestUniformPlacements = [];
  const usableW = safeMaxX - safeMinX;
  const usableH = safeMaxY - safeMinY;
  const gridInfoByRot = {};

  for (const rot of [0, 90]) {
    const bw = boxByRot[rot].w;
    const bh = boxByRot[rot].h;
    if (bw > usableW + 1e-4 || bh > usableH + 1e-4) continue;

    const minPitchX = findTightestPositiveDx(
      rot,
      rot,
      0,
      bw + cutGap + SAFETY_EPS_MM,
      bw + cutGap + 2 * bleedOutset + 2.0,
      0.5
    );
    const minPitchY = findTightestPositiveDy(
      rot,
      rot,
      0,
      bh + cutGap + SAFETY_EPS_MM,
      bh + cutGap + 2 * bleedOutset + 2.0,
      0.5
    );
    const pitchX = r4((minPitchX ?? bw + Math.max(cutGap, bleedOutset) + SAFETY_EPS_MM) + 0.002);
    const pitchY = r4((minPitchY ?? bh + Math.max(cutGap, bleedOutset) + SAFETY_EPS_MM) + 0.002);
    const cTpl = cutTplByRot[rot];
    gridInfoByRot[rot] = {
      pitchX,
      pitchY,
      cMinX: cTpl.minX,
      cMaxX: cTpl.maxX,
      cMinY: cTpl.minY,
      cMaxY: cTpl.maxY,
      itemW: cTpl.maxX - cTpl.minX,
      itemH: cTpl.maxY - cTpl.minY,
    };

    const cols = Math.max(1, Math.floor((usableW - bw + 1e-4) / pitchX) + 1);
    const rows = Math.max(1, Math.floor((usableH - bh + 1e-4) / pitchY) + 1);
    const rel = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        rel.push({ xMm: c * pitchX, yMm: r * pitchY, rotationDeg: rot });
      }
    }
    const placed = materializeClusterOnSheet(rel);
    if (placed.length > baselineGridCount) {
      baselineGridCount = placed.length;
      bestUniformPlacements = placed;
    }
  }

  const candidates = [
    {
      strategy: 'uniform_grid',
      placements: bestUniformPlacements,
      priority: 0,
    },
  ];

  let bestCountSoFar = baselineGridCount;

  // =========================================================================
  // STRATEGY A2: Full-Sheet Dutch-Cut Mixed-Orientation (0° + 90° 2-Band & 3-Band Sandwich)
  // Automatically tucks rotated 0°/90° bands into top/bottom/left/right remainder strips
  // while avoiding 4 corner registration marks & orientation dash quiet zones.
  // =========================================================================
  if (baselineGridCount >= 6 && Math.abs(tw - th) > 0.4 && gridInfoByRot[0] && gridInfoByRot[90]) {
    const orthoGap =
      Math.max(cutGap, allowSameJobBleedOverlap ? bleedOutset : 2 * bleedOutset) + SAFETY_EPS_MM + 0.005;

    const findRowValidXInterval = (rot, yMm) => {
      const info = gridInfoByRot[rot];
      const xBoundLo = safeMinX - info.cMinX;
      const xBoundHi = safeMaxX - info.cMaxX;
      if (xBoundLo > xBoundHi + 1e-4) return null;

      let firstOk = null;
      for (let x = xBoundLo; x <= xBoundHi + 1e-4; x += 2.0) {
        const tx = x > xBoundHi ? xBoundHi : x;
        if (isSinglePlacementInSafeZone(rot, tx, yMm)) {
          firstOk = tx;
          break;
        }
        if (x >= xBoundHi) break;
      }
      if (firstOk === null) {
        const xMid = (xBoundLo + xBoundHi) * 0.5;
        if (isSinglePlacementInSafeZone(rot, xMid, yMm)) firstOk = xMid;
        else return null;
      }
      let xLo = firstOk;
      for (const step of [0.4, 0.05]) {
        while (xLo - step >= xBoundLo - 1e-5 && isSinglePlacementInSafeZone(rot, xLo - step, yMm)) {
          xLo -= step;
        }
      }

      let lastOk = firstOk;
      for (let x = xBoundHi; x >= firstOk - 1e-4; x -= 2.0) {
        if (isSinglePlacementInSafeZone(rot, x, yMm)) {
          lastOk = x;
          break;
        }
      }
      let xHi = lastOk;
      for (const step of [0.4, 0.05]) {
        while (xHi + step <= xBoundHi + 1e-5 && isSinglePlacementInSafeZone(rot, xHi + step, yMm)) {
          xHi += step;
        }
      }
      return xLo <= xHi + 1e-5 ? [xLo, xHi] : null;
    };

    const findColValidYInterval = (rot, xMm) => {
      const info = gridInfoByRot[rot];
      const yBoundLo = safeMinY - info.cMinY;
      const yBoundHi = safeMaxY - info.cMaxY;
      if (yBoundLo > yBoundHi + 1e-4) return null;

      let firstOk = null;
      for (let y = yBoundLo; y <= yBoundHi + 1e-4; y += 2.0) {
        const ty = y > yBoundHi ? yBoundHi : y;
        if (isSinglePlacementInSafeZone(rot, xMm, ty)) {
          firstOk = ty;
          break;
        }
        if (y >= yBoundHi) break;
      }
      if (firstOk === null) {
        const yMid = (yBoundLo + yBoundHi) * 0.5;
        if (isSinglePlacementInSafeZone(rot, xMm, yMid)) firstOk = yMid;
        else return null;
      }
      let yLo = firstOk;
      for (const step of [0.4, 0.05]) {
        while (yLo - step >= yBoundLo - 1e-5 && isSinglePlacementInSafeZone(rot, xMm, yLo - step)) {
          yLo -= step;
        }
      }

      let lastOk = firstOk;
      for (let y = yBoundHi; y >= firstOk - 1e-4; y -= 2.0) {
        if (isSinglePlacementInSafeZone(rot, xMm, y)) {
          lastOk = y;
          break;
        }
      }
      let yHi = lastOk;
      for (const step of [0.4, 0.05]) {
        while (yHi + step <= yBoundHi + 1e-5 && isSinglePlacementInSafeZone(rot, xMm, yHi + step)) {
          yHi += step;
        }
      }
      return yLo <= yHi + 1e-5 ? [yLo, yHi] : null;
    };

    let bestDutchPlacements = [];

    for (const rotA of [0, 90]) {
      const rotB = rotA === 0 ? 90 : 0;
      const infoA = gridInfoByRot[rotA];
      const infoB = gridInfoByRot[rotB];

      // 1) Horizontal 2-Band & 3-Band Sandwich: (rTop @ rotB) + (rMid @ rotA) + (rBot @ rotB)
      const maxEdgeRowsB = Math.min(4, Math.max(1, Math.floor((usableH - infoB.itemH + 1e-4) / infoB.pitchY)));
      for (let rTop = 0; rTop <= maxEdgeRowsB; rTop++) {
        for (let rBot = 0; rBot <= maxEdgeRowsB; rBot++) {
          if (rTop + rBot === 0) continue;
          const hTop = rTop > 0 ? (rTop - 1) * infoB.pitchY + infoB.itemH : 0;
          const hBot = rBot > 0 ? (rBot - 1) * infoB.pitchY + infoB.itemH : 0;
          const usedEdgeH = (rTop > 0 ? hTop + orthoGap : 0) + (rBot > 0 ? hBot + orthoGap : 0);
          const availMidH = usableH - usedEdgeH;
          if (availMidH < infoA.itemH - 1e-4) continue;

          const rMid = Math.floor((availMidH - infoA.itemH + 1e-4) / infoA.pitchY) + 1;
          const hMid = (rMid - 1) * infoA.pitchY + infoA.itemH;
          const totalStackH = usedEdgeH + hMid;
          if (totalStackH > usableH + 1e-3) continue;

          const slackH = Math.max(0, usableH - totalStackH);
          const startYs = [safeMinY + slackH * 0.5];
          if (slackH > 0.6) {
            startYs.push(safeMinY + 0.15, safeMaxY - totalStackH - 0.15);
          }

          for (const stackTopY of startYs) {
            const accepted = [];
            let curVisualY = stackTopY;

            const appendHorizBand = (rot, rowCount, info) => {
              for (let r = 0; r < rowCount; r++) {
                const rowVisualTop = curVisualY + r * info.pitchY;
                const yMm = r4(rowVisualTop - info.cMinY);
                const xRange = findRowValidXInterval(rot, yMm);
                if (!xRange) continue;
                const [xLo, xHi] = xRange;
                const rowCols = Math.floor((xHi - xLo + 1e-4) / info.pitchX) + 1;
                if (rowCols < 1) continue;
                const spanX = (rowCols - 1) * info.pitchX;
                const xStart = xLo + (xHi - xLo - spanX) * 0.5;
                for (let c = 0; c < rowCols; c++) {
                  const px = r4(xStart + c * info.pitchX);
                  if (isCandidateValidAgainstList(rot, px, yMm, accepted)) {
                    accepted.push({ xMm: px, yMm, rotationDeg: rot });
                  }
                }
              }
            };

            if (rTop > 0) {
              appendHorizBand(rotB, rTop, infoB);
              curVisualY += hTop + orthoGap;
            }
            appendHorizBand(rotA, rMid, infoA);
            curVisualY += hMid + orthoGap;
            if (rBot > 0) {
              appendHorizBand(rotB, rBot, infoB);
            }

            if (accepted.length > bestDutchPlacements.length) {
              bestDutchPlacements = accepted;
            }
          }
        }
      }

      // 2) Vertical 2-Band & 3-Band Sandwich: (cLeft @ rotB) + (cMid @ rotA) + (cRight @ rotB)
      const maxEdgeColsB = Math.min(4, Math.max(1, Math.floor((usableW - infoB.itemW + 1e-4) / infoB.pitchX)));
      for (let cLeft = 0; cLeft <= maxEdgeColsB; cLeft++) {
        for (let cRight = 0; cRight <= maxEdgeColsB; cRight++) {
          if (cLeft + cRight === 0) continue;
          const wLeft = cLeft > 0 ? (cLeft - 1) * infoB.pitchX + infoB.itemW : 0;
          const wRight = cRight > 0 ? (cRight - 1) * infoB.pitchX + infoB.itemW : 0;
          const usedEdgeW = (cLeft > 0 ? wLeft + orthoGap : 0) + (cRight > 0 ? wRight + orthoGap : 0);
          const availMidW = usableW - usedEdgeW;
          if (availMidW < infoA.itemW - 1e-4) continue;

          const cMid = Math.floor((availMidW - infoA.itemW + 1e-4) / infoA.pitchX) + 1;
          const wMid = (cMid - 1) * infoA.pitchX + infoA.itemW;
          const totalStackW = usedEdgeW + wMid;
          if (totalStackW > usableW + 1e-3) continue;

          const slackW = Math.max(0, usableW - totalStackW);
          const startXs = [safeMinX + slackW * 0.5];
          if (slackW > 0.6) {
            startXs.push(safeMinX + 0.15, safeMaxX - totalStackW - 0.15);
          }

          for (const stackLeftX of startXs) {
            const accepted = [];
            let curVisualX = stackLeftX;

            const appendVertBand = (rot, colCount, info) => {
              for (let c = 0; c < colCount; c++) {
                const colVisualLeft = curVisualX + c * info.pitchX;
                const xMm = r4(colVisualLeft - info.cMinX);
                const yRange = findColValidYInterval(rot, xMm);
                if (!yRange) continue;
                const [yLo, yHi] = yRange;
                const colRows = Math.floor((yHi - yLo + 1e-4) / info.pitchY) + 1;
                if (colRows < 1) continue;
                const spanY = (colRows - 1) * info.pitchY;
                const yStart = yLo + (yHi - yLo - spanY) * 0.5;
                for (let r = 0; r < colRows; r++) {
                  const py = r4(yStart + r * info.pitchY);
                  if (isCandidateValidAgainstList(rot, xMm, py, accepted)) {
                    accepted.push({ xMm, yMm: py, rotationDeg: rot });
                  }
                }
              }
            };

            if (cLeft > 0) {
              appendVertBand(rotB, cLeft, infoB);
              curVisualX += wLeft + orthoGap;
            }
            appendVertBand(rotA, cMid, infoA);
            curVisualX += wMid + orthoGap;
            if (cRight > 0) {
              appendVertBand(rotB, cRight, infoB);
            }

            if (accepted.length > bestDutchPlacements.length) {
              bestDutchPlacements = accepted;
            }
          }
        }
      }
    }

    if (bestDutchPlacements.length > baselineGridCount) {
      const toppedUp = greedyFillRemaining(bestDutchPlacements, [0, 90], 4.0);
      const chosenDutch = toppedUp.length > bestDutchPlacements.length ? toppedUp : bestDutchPlacements;
      candidates.push({
        strategy: 'dutch_cut_mixed_0_90',
        placements: chosenDutch,
        priority: 1,
      });
      if (chosenDutch.length > bestCountSoFar) {
        bestCountSoFar = chosenDutch.length;
      }
    }
  }

  // =========================================================================
  // STRATEGY B: Pair Interlock & Staggered Comb (0°/180° and 90°/270°)
  // =========================================================================
  const anglePairs = [
    { rotA: 0, rotB: 180, strategyName: 'pair_interlock_0_180' },
    { rotA: 90, rotB: 270, strategyName: 'pair_interlock_90_270' },
  ];

  for (const { rotA, rotB, strategyName } of anglePairs) {
    const bw = boxByRot[rotA].w;
    const bh = boxByRot[rotA].h;
    const maxNonOverlapX = bw + Math.max(cutGap, 2 * bleedOutset) + 1.0;
    const maxNonOverlapY = bh + Math.max(cutGap, 2 * bleedOutset) + 1.0;
    let bestPairCand = null;

    // --- B1a: Horizontal interlocked pairs [(rotA, 0, 0), (rotB, dx, dy)] ---
    for (const [firstRot, secondRot] of [
      [rotA, rotB],
      [rotB, rotA],
    ]) {
      const dyValues = [0];
      const dyStep = Math.max(5.0, Math.round(bh / 6));
      for (let d = dyStep; d <= bh * 0.6; d += dyStep) {
        dyValues.push(d, -d);
      }

      let bestHorizPair = null;
      let bestHorizWidth = Infinity;
      let bestAreaPair = null;
      let bestAreaVal = Infinity;

      for (const dy of dyValues) {
        const dx = findTightestPositiveDx(firstRot, secondRot, dy, Math.max(cutGap, bw * 0.15), maxNonOverlapX, 3.5);
        if (dx === null) continue;
        const pMinX = Math.min(0, dx);
        const pMaxX = Math.max(bw, dx + bw);
        const pMinY = Math.min(0, dy);
        const pMaxY = Math.max(bh, dy + bh);
        const pW = pMaxX - pMinX;
        const pH = pMaxY - pMinY;
        if (pW > usableW + 1e-3 || pH > usableH + 1e-3) continue;

        if (Math.abs(dy) < 1e-6 && pW < bestHorizWidth) {
          bestHorizWidth = pW;
          bestHorizPair = { firstRot, secondRot, dx, dy, pMinX, pMinY, pW, pH };
        }
        if (pW * pH < bestAreaVal) {
          bestAreaVal = pW * pH;
          bestAreaPair = { firstRot, secondRot, dx, dy, pMinX, pMinY, pW, pH };
        }
      }

      const chosenPairs = [];
      if (bestHorizPair) chosenPairs.push(bestHorizPair);
      if (bestAreaPair && bestAreaPair !== bestHorizPair) chosenPairs.push(bestAreaPair);

      for (const hp of chosenPairs) {
        let rowPitchY = hp.pH + Math.max(cutGap, bleedOutset) + SAFETY_EPS_MM;
        for (let testPy = Math.max(cutGap + SAFETY_EPS_MM, bh * 0.5); testPy <= hp.pH + maxNonOverlapY - bh; testPy += 3.0) {
          if (
            isPairOffsetValid(hp.firstRot, hp.firstRot, 0, testPy) &&
            isPairOffsetValid(hp.secondRot, hp.secondRot, 0, testPy) &&
            isPairOffsetValid(hp.firstRot, hp.secondRot, hp.dx, hp.dy + testPy) &&
            isPairOffsetValid(hp.secondRot, hp.firstRot, -hp.dx, -hp.dy + testPy)
          ) {
            let finePy = testPy;
            for (let f = testPy - 0.3; f >= Math.max(cutGap, testPy - 3.0); f -= 0.3) {
              if (
                isPairOffsetValid(hp.firstRot, hp.firstRot, 0, f) &&
                isPairOffsetValid(hp.secondRot, hp.secondRot, 0, f) &&
                isPairOffsetValid(hp.firstRot, hp.secondRot, hp.dx, hp.dy + f) &&
                isPairOffsetValid(hp.secondRot, hp.firstRot, -hp.dx, -hp.dy + f)
              ) {
                finePy = f;
              } else {
                break;
              }
            }
            rowPitchY = r4(finePy);
            break;
          }
        }

        const colPitchX = hp.pW + Math.max(cutGap, bleedOutset) + SAFETY_EPS_MM;
        const pCols = Math.max(1, Math.floor((usableW - hp.pW + 1e-3) / colPitchX) + 1);
        const pRows = Math.max(1, Math.floor((usableH - hp.pH + 1e-3) / rowPitchY) + 1);
        const rel = [];
        for (let r = 0; r < pRows; r++) {
          for (let c = 0; c < pCols; c++) {
            const ox = c * colPitchX - hp.pMinX;
            const oy = r * rowPitchY - hp.pMinY;
            rel.push({ xMm: ox, yMm: oy, rotationDeg: hp.firstRot });
            rel.push({ xMm: ox + hp.dx, yMm: oy + hp.dy, rotationDeg: hp.secondRot });
          }
        }
        const placed = materializeClusterOnSheet(rel);
        if (placed.length > baselineGridCount && (!bestPairCand || placed.length > bestPairCand.length)) {
          bestPairCand = placed;
        }
      }
    }

    // --- B1b: Vertical interlocked pairs [(rotA, 0, 0), (rotB, dx, dy)] ---
    for (const [firstRot, secondRot] of [
      [rotA, rotB],
      [rotB, rotA],
    ]) {
      const dxValues = [0];
      const dxStep = Math.max(5.0, Math.round(bw / 6));
      for (let d = dxStep; d <= bw * 0.6; d += dxStep) {
        dxValues.push(d, -d);
      }

      let bestVertPair = null;
      let bestVertHeight = Infinity;

      for (const dx of dxValues) {
        const dy = findTightestPositiveDy(firstRot, secondRot, dx, Math.max(cutGap, bh * 0.15), maxNonOverlapY, 3.5);
        if (dy === null) continue;
        const pMinX = Math.min(0, dx);
        const pMaxX = Math.max(bw, dx + bw);
        const pMinY = Math.min(0, dy);
        const pMaxY = Math.max(bh, dy + bh);
        const pW = pMaxX - pMinX;
        const pH = pMaxY - pMinY;
        if (pW > usableW + 1e-3 || pH > usableH + 1e-3) continue;
        if (pH < bestVertHeight) {
          bestVertHeight = pH;
          bestVertPair = { firstRot, secondRot, dx, dy, pMinX, pMinY, pW, pH };
        }
      }

      if (bestVertPair) {
        const colPitchX = bestVertPair.pW + Math.max(cutGap, bleedOutset) + SAFETY_EPS_MM;
        const rowPitchY = bestVertPair.pH + Math.max(cutGap, bleedOutset) + SAFETY_EPS_MM;
        const pCols = Math.max(1, Math.floor((usableW - bestVertPair.pW + 1e-3) / colPitchX) + 1);
        const pRows = Math.max(1, Math.floor((usableH - bestVertPair.pH + 1e-3) / rowPitchY) + 1);
        const rel = [];
        for (let r = 0; r < pRows; r++) {
          for (let c = 0; c < pCols; c++) {
            const ox = c * colPitchX - bestVertPair.pMinX;
            const oy = r * rowPitchY - bestVertPair.pMinY;
            rel.push({ xMm: ox, yMm: oy, rotationDeg: bestVertPair.firstRot });
            rel.push({ xMm: ox + bestVertPair.dx, yMm: oy + bestVertPair.dy, rotationDeg: bestVertPair.secondRot });
          }
        }
        const placed = materializeClusterOnSheet(rel);
        if (placed.length > baselineGridCount && (!bestPairCand || placed.length > bestPairCand.length)) {
          bestPairCand = placed;
        }
      }
    }

    if (bestPairCand) {
      candidates.push({ strategy: strategyName, placements: bestPairCand, priority: 2 });
      if (bestPairCand.length > bestCountSoFar) bestCountSoFar = bestPairCand.length;
    }

    // --- B2a: Horizontal Staggered Comb (Cracks Pair 1: 3+3 = 6!) ---
    {
      const staggerStep = Math.max(4.0, Math.round(bh / 14));
      let bestCombWave = null;
      let bestCombCount = 0;
      let bestCombSpanW = Infinity;

      for (let absStagger = staggerStep; absStagger <= bh * 0.78; absStagger += staggerStep) {
        // Each spacing test requires both signs. A tie keeps the first wave.
        const staggerY = -absStagger;
        const waveH = bh + absStagger;
        if (waveH > usableH + 1e-3) continue;

        let foundStepX = null;
        const minStepX = Math.max(cutGap + SAFETY_EPS_MM, bw * 0.35);
        for (let sx = minStepX; sx <= bw - 1.0; sx += 3.0) {
          if (
            isPairOffsetValid(rotA, rotA, sx, staggerY) &&
            isPairOffsetValid(rotA, rotA, sx, -staggerY)
          ) {
            let fineSx = sx;
            for (let f = sx - 0.3; f >= Math.max(minStepX, sx - 3.0); f -= 0.3) {
              if (
                isPairOffsetValid(rotA, rotA, f, staggerY) &&
                isPairOffsetValid(rotA, rotA, f, -staggerY)
              ) {
                fineSx = f;
              } else {
                break;
              }
            }
            if (2 * fineSx + bw <= usableW + 1e-3 && !isPairOffsetValid(rotA, rotA, 2 * fineSx, 0)) {
              const minEven2 = findTightestPositiveDx(rotA, rotA, 0, 2 * fineSx, 2 * maxNonOverlapX, 1.5);
              if (minEven2 !== null) {
                fineSx = Math.max(fineSx, minEven2 * 0.5);
              } else {
                continue;
              }
            }
            foundStepX = r4(fineSx);
            break;
          }
        }

        if (foundStepX === null) continue;
        const kFit = Math.floor((usableW - bw + 1e-3) / foundStepX) + 1;
        if (kFit < 2) continue;
        const spanW = (kFit - 1) * foundStepX + bw;
        if (kFit > bestCombCount || (kFit === bestCombCount && spanW + waveH * 0.5 < bestCombSpanW)) {
          bestCombCount = kFit;
          bestCombSpanW = spanW + waveH * 0.5;
          bestCombWave = { stepX: foundStepX, staggerY, kFit };
        }
      }

      if (bestCombWave) {
        const { stepX, staggerY, kFit } = bestCombWave;
        const minYA = Math.min(0, staggerY);
        const waveA = [];
        for (let k = 0; k < kFit; k++) {
          waveA.push({
            rotationDeg: rotA,
            xMm: k * stepX,
            yMm: (k % 2 === 1 ? staggerY : 0) - minYA,
          });
        }
        const waveAH = bh + Math.abs(staggerY);

        for (const staggerB of [-staggerY, staggerY]) {
          const minYB = Math.min(0, staggerB);
          const waveBBase = [];
          for (let k = 0; k < kFit; k++) {
            waveBBase.push({
              rotationDeg: rotB,
              xMm: k * stepX,
              yMm: (k % 2 === 1 ? staggerB : 0) - minYB,
            });
          }
          const waveBH = bh + Math.abs(staggerB);

          let waveBSelfValid = true;
          for (let i = 0; i < waveBBase.length && waveBSelfValid; i++) {
            for (let j = i + 1; j < waveBBase.length; j++) {
              if (!isPairValid(rotB, waveBBase[i].xMm, waveBBase[i].yMm, rotB, waveBBase[j].xMm, waveBBase[j].yMm)) {
                waveBSelfValid = false;
                break;
              }
            }
          }
          if (!waveBSelfValid) continue;

          const isWaveBShiftValid = (shiftX, shiftY) => {
            for (let i = 0; i < waveA.length; i++) {
              for (let j = 0; j < waveBBase.length; j++) {
                if (
                  !isPairValid(
                    waveA[i].rotationDeg,
                    waveA[i].xMm,
                    waveA[i].yMm,
                    waveBBase[j].rotationDeg,
                    waveBBase[j].xMm + shiftX,
                    waveBBase[j].yMm + shiftY
                  )
                ) {
                  return false;
                }
              }
            }
            return true;
          };

          for (const shiftX of [0, stepX * 0.5, -stepX * 0.5]) {
            for (const dir of [1, -1]) {
              const startSy = dir === 1 ? Math.max(cutGap, waveAH * 0.35) : -Math.max(cutGap, waveBH * 0.35);
              const limitSy = dir === 1 ? waveAH + maxNonOverlapY - bh : -(waveBH + maxNonOverlapY - bh);
              let hitSy = null;
              for (
                let sy = startSy;
                dir === 1 ? sy <= limitSy + 1e-3 : sy >= limitSy - 1e-3;
                sy += dir * 3.5
              ) {
                const totMinY = Math.min(0, sy);
                const totMaxY = Math.max(waveAH, sy + waveBH);
                if (totMaxY - totMinY > usableH + 1e-3) break;
                if (isWaveBShiftValid(shiftX, sy)) {
                  hitSy = sy;
                  break;
                }
              }
              if (hitSy !== null) {
                let fineSy = hitSy;
                for (let s = 1; s <= 12; s++) {
                  const testSy = hitSy - dir * 0.3 * s;
                  if (isWaveBShiftValid(shiftX, testSy)) {
                    fineSy = testSy;
                  } else {
                    break;
                  }
                }
                const combined = [
                  ...waveA,
                  ...waveBBase.map((it) => ({
                    rotationDeg: it.rotationDeg,
                    xMm: it.xMm + shiftX,
                    yMm: it.yMm + fineSy,
                  })),
                ];
                const placed = materializeClusterOnSheet(combined);
                if (placed.length > baselineGridCount) {
                  candidates.push({ strategy: strategyName, placements: placed, priority: 2 });
                  if (placed.length > bestCountSoFar) bestCountSoFar = placed.length;
                }
              }
            }
          }
        }
      }
    }

    // --- B2b: Vertical Staggered Comb ---
    {
      const staggerStep = Math.max(4.0, Math.round(bw / 14));
      let bestVComb = null;
      let bestVCount = 0;
      let bestVSpanH = Infinity;

      for (let absStagger = staggerStep; absStagger <= bw * 0.78; absStagger += staggerStep) {
        // Each spacing test requires both signs. A tie keeps the first wave.
        const staggerX = -absStagger;
        const waveW = bw + absStagger;
        if (waveW > usableW + 1e-3) continue;

        let foundStepY = null;
        const minStepY = Math.max(cutGap + SAFETY_EPS_MM, bh * 0.35);
        for (let sy = minStepY; sy <= bh - 1.0; sy += 3.0) {
          if (
            isPairOffsetValid(rotA, rotA, staggerX, sy) &&
            isPairOffsetValid(rotA, rotA, -staggerX, sy)
          ) {
            let fineSy = sy;
            for (let f = sy - 0.3; f >= Math.max(minStepY, sy - 3.0); f -= 0.3) {
              if (
                isPairOffsetValid(rotA, rotA, staggerX, f) &&
                isPairOffsetValid(rotA, rotA, -staggerX, f)
              ) {
                fineSy = f;
              } else {
                break;
              }
            }
            if (2 * fineSy + bh <= usableH + 1e-3 && !isPairOffsetValid(rotA, rotA, 0, 2 * fineSy)) {
              const minEven2 = findTightestPositiveDy(rotA, rotA, 0, 2 * fineSy, 2 * maxNonOverlapY, 1.5);
              if (minEven2 !== null) {
                fineSy = Math.max(fineSy, minEven2 * 0.5);
              } else {
                continue;
              }
            }
            foundStepY = r4(fineSy);
            break;
          }
        }

        if (foundStepY === null) continue;
        const kFit = Math.floor((usableH - bh + 1e-3) / foundStepY) + 1;
        if (kFit < 2) continue;
        const spanH = (kFit - 1) * foundStepY + bh;
        if (kFit > bestVCount || (kFit === bestVCount && spanH + waveW * 0.5 < bestVSpanH)) {
          bestVCount = kFit;
          bestVSpanH = spanH + waveW * 0.5;
          bestVComb = { stepY: foundStepY, staggerX, kFit };
        }
      }

      if (bestVComb) {
        const { stepY, staggerX, kFit } = bestVComb;
        const minXA = Math.min(0, staggerX);
        const waveA = [];
        for (let k = 0; k < kFit; k++) {
          waveA.push({
            rotationDeg: rotA,
            xMm: (k % 2 === 1 ? staggerX : 0) - minXA,
            yMm: k * stepY,
          });
        }
        const waveAW = bw + Math.abs(staggerX);

        for (const staggerB of [-staggerX, staggerX]) {
          const minXB = Math.min(0, staggerB);
          const waveBBase = [];
          for (let k = 0; k < kFit; k++) {
            waveBBase.push({
              rotationDeg: rotB,
              xMm: (k % 2 === 1 ? staggerB : 0) - minXB,
              yMm: k * stepY,
            });
          }
          const waveBW = bw + Math.abs(staggerB);

          let waveBSelfValid = true;
          for (let i = 0; i < waveBBase.length && waveBSelfValid; i++) {
            for (let j = i + 1; j < waveBBase.length; j++) {
              if (!isPairValid(rotB, waveBBase[i].xMm, waveBBase[i].yMm, rotB, waveBBase[j].xMm, waveBBase[j].yMm)) {
                waveBSelfValid = false;
                break;
              }
            }
          }
          if (!waveBSelfValid) continue;

          const isWaveBShiftXValid = (shiftX) => {
            for (let i = 0; i < waveA.length; i++) {
              for (let j = 0; j < waveBBase.length; j++) {
                if (
                  !isPairValid(
                    waveA[i].rotationDeg,
                    waveA[i].xMm,
                    waveA[i].yMm,
                    waveBBase[j].rotationDeg,
                    waveBBase[j].xMm + shiftX,
                    waveBBase[j].yMm
                  )
                ) {
                  return false;
                }
              }
            }
            return true;
          };

          for (const dir of [1, -1]) {
            const startSx = dir === 1 ? Math.max(cutGap, waveAW * 0.35) : -Math.max(cutGap, waveBW * 0.35);
            const limitSx = dir === 1 ? waveAW + maxNonOverlapX - bw : -(waveBW + maxNonOverlapX - bw);
            let hitSx = null;
            for (
              let sx = startSx;
              dir === 1 ? sx <= limitSx + 1e-3 : sx >= limitSx - 1e-3;
              sx += dir * 3.5
            ) {
              const totMinX = Math.min(0, sx);
              const totMaxX = Math.max(waveAW, sx + waveBW);
              if (totMaxX - totMinX > usableW + 1e-3) break;
              if (isWaveBShiftXValid(sx)) {
                hitSx = sx;
                break;
              }
            }
            if (hitSx !== null) {
              let fineSx = hitSx;
              for (let s = 1; s <= 12; s++) {
                const testSx = hitSx - dir * 0.3 * s;
                if (isWaveBShiftXValid(testSx)) fineSx = testSx;
                else break;
              }
              const combined = [
                ...waveA,
                ...waveBBase.map((it) => ({
                  rotationDeg: it.rotationDeg,
                  xMm: it.xMm + fineSx,
                  yMm: it.yMm,
                })),
              ];
              const placed = materializeClusterOnSheet(combined);
              if (placed.length > baselineGridCount) {
                candidates.push({ strategy: strategyName, placements: placed, priority: 2 });
                if (placed.length > bestCountSoFar) bestCountSoFar = placed.length;
              }
            }
          }
        }
      }
    }
  }

  // =========================================================================
  // STRATEGY C: Monkey Orthogonal Valley / Waist Tuck
  // =========================================================================
  // Both orthogonal seeds have exactly three items and are only retained
  // when strictly better than the baseline, before any greedy fill.
  if (baselineGridCount < 3) {
    const vw = boxByRot[90].w;
    const vh = boxByRot[90].h;
    const hw = boxByRot[0].w;
    const hh = boxByRot[0].h;
    let bestTuckCand = null;

    // --- C1: Horizontal parallel pair of {90, 270} + orthogonal {0, 180} tucked vertically (Cracks Pair 4: 3 items!) ---
    if (2 * vw <= usableW + 1e-3 && vh <= usableH + 1e-3 && hw <= usableW + 1e-3) {
      const vertPairs = [
        [90, 270],
        [270, 90],
        [90, 90],
        [270, 270],
      ];

      for (const [r1, r2] of vertPairs) {
        if (bestTuckCand && bestTuckCand.length >= 3) break;
        const minDx = findTightestPositiveDx(
          r1,
          r2,
          0,
          Math.max(cutGap, vw * 0.4),
          vw + Math.max(cutGap, 2 * bleedOutset) + 2.0,
          3.0
        );
        if (minDx === null) continue;
        const maxDx = usableW - vw;
        if (minDx > maxDx + 1e-3) continue;

        const spreadDxs = [minDx];
        for (const extra of [10.0, 24.0]) {
          if (minDx + extra <= maxDx) spreadDxs.push(r4(minDx + extra));
        }
        if (maxDx - minDx > 6.0) spreadDxs.push(r4(maxDx - 1.0));

        for (const dx12 of spreadDxs) {
          if (bestTuckCand && bestTuckCand.length >= 3) break;
          const pairW = dx12 + vw;
          const x1 = r4((sheetW - pairW) * 0.5);
          const x2 = r4(x1 + dx12);

          for (const anchorTop of [true, false]) {
            if (bestTuckCand && bestTuckCand.length >= 3) break;
            let yPair = null;
            if (anchorTop) {
              for (let y = safeMinY; y <= safeMinY + 24 && y + vh <= safeMaxY; y += 2.5) {
                if (isSinglePlacementInSafeZone(r1, x1, y) && isSinglePlacementInSafeZone(r2, x2, y)) {
                  let fy = y;
                  while (
                    fy - 0.3 >= safeMinY &&
                    isSinglePlacementInSafeZone(r1, x1, fy - 0.3) &&
                    isSinglePlacementInSafeZone(r2, x2, fy - 0.3)
                  ) {
                    fy -= 0.3;
                  }
                  yPair = r4(fy);
                  break;
                }
              }
            } else {
              const yStart = safeMaxY - vh;
              for (let y = yStart; y >= yStart - 24 && y >= safeMinY; y -= 2.5) {
                if (isSinglePlacementInSafeZone(r1, x1, y) && isSinglePlacementInSafeZone(r2, x2, y)) {
                  let fy = y;
                  while (
                    fy + 0.3 + vh <= safeMaxY &&
                    isSinglePlacementInSafeZone(r1, x1, fy + 0.3) &&
                    isSinglePlacementInSafeZone(r2, x2, fy + 0.3)
                  ) {
                    fy += 0.3;
                  }
                  yPair = r4(fy);
                  break;
                }
              }
            }
            if (yPair === null) continue;

            const basePair = [
              { xMm: x1, yMm: yPair, rotationDeg: r1 },
              { xMm: x2, yMm: yPair, rotationDeg: r2 },
            ];

            for (const r3 of [180, 0]) {
              const cx3 = (sheetW - hw) * 0.5;
              const x3Offsets = [0, -5, 5, -14, 14];
              let placedTuck = null;

              for (const ox of x3Offsets) {
                const x3 = r4(cx3 + ox);
                if (x3 < safeMinX - 1e-3 || x3 + hw > safeMaxX + 1e-3) continue;

                if (anchorTop) {
                  const yMax3 = safeMaxY - hh;
                  const yMinSearch = Math.max(safeMinY, yPair + vh - hh * 0.65);
                  for (let y3 = yMax3; y3 >= yMinSearch - 1e-3; y3 -= 2.5) {
                    if (isCandidateValidAgainstList(r3, x3, y3, basePair)) {
                      let ty3 = y3;
                      while (ty3 - 0.5 >= yMinSearch && isCandidateValidAgainstList(r3, x3, ty3 - 0.5, basePair)) {
                        ty3 -= 0.5;
                      }
                      const midY3 = r4((y3 + ty3) * 0.5);
                      const chosenY3 = isCandidateValidAgainstList(r3, x3, midY3, basePair) ? midY3 : r4(y3);
                      placedTuck = [...basePair, { xMm: x3, yMm: chosenY3, rotationDeg: r3 }];
                      break;
                    }
                  }
                } else {
                  const yMin3 = safeMinY;
                  const yMaxSearch = Math.min(safeMaxY - hh, yPair - hh * 0.35);
                  for (let y3 = yMin3; y3 <= yMaxSearch + 1e-3; y3 += 2.5) {
                    if (isCandidateValidAgainstList(r3, x3, y3, basePair)) {
                      let ty3 = y3;
                      while (ty3 + 0.5 <= yMaxSearch && isCandidateValidAgainstList(r3, x3, ty3 + 0.5, basePair)) {
                        ty3 += 0.5;
                      }
                      const midY3 = r4((y3 + ty3) * 0.5);
                      const chosenY3 = isCandidateValidAgainstList(r3, x3, midY3, basePair) ? midY3 : r4(y3);
                      placedTuck = [...basePair, { xMm: x3, yMm: chosenY3, rotationDeg: r3 }];
                      break;
                    }
                  }
                }
                if (placedTuck) break;
              }

              if (placedTuck && placedTuck.length > baselineGridCount) {
                bestTuckCand = placedTuck;
                break;
              }
            }
          }
        }
      }
    }

    // --- C2: Vertical parallel stack of {0, 180} + orthogonal {90, 270} tucked horizontally (Cracks Pair 5: 3 items!) ---
    if (!bestTuckCand && 2 * hh <= usableH + 1e-3 && hw <= usableW + 1e-3 && vh <= usableH + 1e-3) {
      const stackPairs = [
        [0, 0],
        [180, 180],
        [0, 180],
        [180, 0],
      ];

      for (const [r1, r2] of stackPairs) {
        if (bestTuckCand && bestTuckCand.length >= 3) break;
        const minDy = findTightestPositiveDy(
          r1,
          r2,
          0,
          Math.max(cutGap, hh * 0.4),
          hh + Math.max(cutGap, 2 * bleedOutset) + 2.0,
          3.0
        );
        if (minDy === null) continue;
        const maxDy = usableH - hh;
        if (minDy > maxDy + 1e-3) continue;

        const spreadDys = [minDy];
        for (const extra of [4.0, 12.0]) {
          if (minDy + extra <= maxDy) spreadDys.push(r4(minDy + extra));
        }
        if (maxDy - minDy > 6.0) spreadDys.push(r4(maxDy - 1.0));

        for (const dy12 of spreadDys) {
          if (bestTuckCand && bestTuckCand.length >= 3) break;
          const stackH = dy12 + hh;
          const y1 = r4((sheetH - stackH) * 0.5);
          const y2 = r4(y1 + dy12);

          for (const anchorLeft of [true, false]) {
            if (bestTuckCand && bestTuckCand.length >= 3) break;
            let xStack = null;
            if (anchorLeft) {
              for (let x = safeMinX; x <= safeMinX + 24 && x + hw <= safeMaxX; x += 2.5) {
                if (isSinglePlacementInSafeZone(r1, x, y1) && isSinglePlacementInSafeZone(r2, x, y2)) {
                  let fx = x;
                  while (
                    fx - 0.3 >= safeMinX &&
                    isSinglePlacementInSafeZone(r1, fx - 0.3, y1) &&
                    isSinglePlacementInSafeZone(r2, fx - 0.3, y2)
                  ) {
                    fx -= 0.3;
                  }
                  xStack = r4(fx);
                  break;
                }
              }
            } else {
              const xStart = safeMaxX - hw;
              for (let x = xStart; x >= xStart - 24 && x >= safeMinX; x -= 2.5) {
                if (isSinglePlacementInSafeZone(r1, x, y1) && isSinglePlacementInSafeZone(r2, x, y2)) {
                  let fx = x;
                  while (
                    fx + 0.3 + hw <= safeMaxX &&
                    isSinglePlacementInSafeZone(r1, fx + 0.3, y1) &&
                    isSinglePlacementInSafeZone(r2, fx + 0.3, y2)
                  ) {
                    fx += 0.3;
                  }
                  xStack = r4(fx);
                  break;
                }
              }
            }
            if (xStack === null) continue;

            const baseStack = [
              { xMm: xStack, yMm: y1, rotationDeg: r1 },
              { xMm: xStack, yMm: y2, rotationDeg: r2 },
            ];

            for (const r3 of [270, 90]) {
              let placedTuck = null;
              const y3End = safeMaxY - vh;
              const cy3 = (sheetH - vh) * 0.5;
              const y3List = [r4(cy3)];
              for (let d = 6.0; d <= usableH * 0.5; d += 6.0) {
                if (cy3 - d >= safeMinY - 1e-3) y3List.push(r4(Math.max(safeMinY, cy3 - d)));
                if (cy3 + d <= y3End + 1e-3) y3List.push(r4(Math.min(y3End, cy3 + d)));
              }

              for (const y3 of y3List) {
                if (y3 < safeMinY - 1e-3 || y3 > y3End + 1e-3) continue;
                if (anchorLeft) {
                  const xMax3 = safeMaxX - vw;
                  const xMinSearch = Math.max(safeMinX, xStack + hw - vw * 0.65);
                  for (let x3 = xMax3; x3 >= xMinSearch - 1e-3; x3 -= 3.0) {
                    if (isCandidateValidAgainstList(r3, x3, y3, baseStack)) {
                      let tx3 = x3;
                      while (tx3 - 0.5 >= xMinSearch && isCandidateValidAgainstList(r3, tx3 - 0.5, y3, baseStack)) {
                        tx3 -= 0.5;
                      }
                      const midX3 = r4((x3 + tx3) * 0.5);
                      const chosenX3 = isCandidateValidAgainstList(r3, midX3, y3, baseStack) ? midX3 : r4(x3);
                      placedTuck = [...baseStack, { xMm: chosenX3, yMm: y3, rotationDeg: r3 }];
                      break;
                    }
                  }
                } else {
                  const xMin3 = safeMinX;
                  const xMaxSearch = Math.min(safeMaxX - vw, xStack - vw * 0.35);
                  for (let x3 = xMin3; x3 <= xMaxSearch + 1e-3; x3 += 3.0) {
                    if (isCandidateValidAgainstList(r3, x3, y3, baseStack)) {
                      let tx3 = x3;
                      while (tx3 + 0.5 <= xMaxSearch && isCandidateValidAgainstList(r3, tx3 + 0.5, y3, baseStack)) {
                        tx3 += 0.5;
                      }
                      const midX3 = r4((x3 + tx3) * 0.5);
                      const chosenX3 = isCandidateValidAgainstList(r3, midX3, y3, baseStack) ? midX3 : r4(x3);
                      placedTuck = [...baseStack, { xMm: chosenX3, yMm: y3, rotationDeg: r3 }];
                      break;
                    }
                  }
                }
                if (placedTuck) break;
              }

              if (placedTuck && placedTuck.length > baselineGridCount) {
                bestTuckCand = placedTuck;
                break;
              }
            }
          }
        }
      }
    }

    if (bestTuckCand) {
      const topped =
        bestTuckCand.length + 1 <= areaMaxItems && bestTuckCand.length >= bestCountSoFar
          ? greedyFillRemaining(bestTuckCand, [0, 90, 180, 270], 14.0)
          : bestTuckCand;
      candidates.push({ strategy: 'monkey_orthogonal_tuck', placements: topped, priority: 1 });
      if (topped.length > bestCountSoFar) bestCountSoFar = topped.length;
    }
  }

  // =========================================================================
  // STRATEGY D: Multi-Angle Bottom-Left / Top-Left Fill (0° / 90° / 180° / 270°)
  //   Runs full 4-seed exploration when symmetric strategies haven't yet beaten baseline
  //   (e.g. asymmetric Pair 2!), or a compact 2-seed pass within strict < 80ms budget.
  // =========================================================================
  const blfBudgetMs = bestCountSoFar > baselineGridCount ? 22 : 45;
  if (bestCountSoFar < areaMaxItems && nowMs() - t0 < blfBudgetMs) {
    const blfSeeds =
      bestCountSoFar > baselineGridCount
        ? [
            { prefix: [90, 90, 270], order: [270, 180, 90, 0] },
            { prefix: [270, 270, 90], order: [90, 0, 270, 180] },
          ]
        : [
            { prefix: [90, 90, 270], order: [270, 180, 90, 0] },
            { prefix: [270, 270, 90], order: [90, 0, 270, 180] },
            { prefix: [], order: [0, 180, 90, 270] },
            { prefix: [], order: [90, 270, 0, 180] },
          ];

    const coarseStep = Math.max(8.0, Math.min(12.0, Math.min(tw, th) * 0.085));

    for (let sIdx = 0; sIdx < blfSeeds.length; sIdx++) {
      if (nowMs() - t0 > blfBudgetMs) break;

      const seed = { prefix: [...blfSeeds[sIdx].prefix], order: blfSeeds[sIdx].order };
      const placed = [];

      for (let stepIdx = 0; stepIdx < areaMaxItems; stepIdx++) {
        if (stepIdx > 1 && nowMs() - t0 > blfBudgetMs + 8) break;

        const allowedRots = stepIdx < seed.prefix.length ? [seed.prefix[stepIdx]] : seed.order;

        let curMaxX = safeMinX;
        let curMaxY = safeMinY;
        for (const p of placed) {
          const b = boxByRot[p.rotationDeg];
          if (p.xMm + b.w > curMaxX) curMaxX = p.xMm + b.w;
          if (p.yMm + b.h > curMaxY) curMaxY = p.yMm + b.h;
        }

        let bestNext = null;
        let bestNextScore = Infinity;

        for (const rot of allowedRots) {
          const bw = boxByRot[rot].w;
          const bh = boxByRot[rot].h;
          const xEnd = safeMaxX - bw;
          const yEnd = safeMaxY - bh;
          if (xEnd < safeMinX - 1e-4 || yEnd < safeMinY - 1e-4) continue;

          let rotCand = null;
          let rotCandScore = Infinity;

          for (let gy = safeMinY; gy <= yEnd + 1e-4; gy += coarseStep) {
            const y = gy > yEnd ? yEnd : gy;
            for (let gx = safeMinX; gx <= xEnd + 1e-4; gx += coarseStep) {
              const x = gx > xEnd ? xEnd : gx;
              const nMaxX = x + bw > curMaxX ? x + bw : curMaxX;
              const nMaxY = y + bh > curMaxY ? y + bh : curMaxY;
              const score =
                placed.length === 0
                  ? (x + y) / (sheetW + sheetH)
                  : nMaxX / sheetW + nMaxY / sheetH + 0.12 * ((x + y) / (sheetW + sheetH));
              if (score >= rotCandScore) continue;
              if (isCandidateValidAgainstList(rot, x, y, placed)) {
                rotCandScore = score;
                rotCand = { xMm: x, yMm: y, rotationDeg: rot };
              }
            }
            if (gy >= yEnd) break;
          }

          if (rotCand) {
            let tx = rotCand.xMm;
            let ty = rotCand.yMm;
            for (const fStep of [3.0, 0.5]) {
              let moved = true;
              let guard = 0;
              while (moved && guard++ < 10) {
                moved = false;
                if (tx - fStep >= safeMinX - 1e-4 && isCandidateValidAgainstList(rot, tx - fStep, ty, placed)) {
                  tx -= fStep;
                  moved = true;
                }
                if (ty - fStep >= safeMinY - 1e-4 && isCandidateValidAgainstList(rot, tx, ty - fStep, placed)) {
                  ty -= fStep;
                  moved = true;
                }
              }
            }
            const fnMaxX = tx + bw > curMaxX ? tx + bw : curMaxX;
            const fnMaxY = ty + bh > curMaxY ? ty + bh : curMaxY;
            const fScore =
              placed.length === 0
                ? (tx + ty) / (sheetW + sheetH)
                : fnMaxX / sheetW + fnMaxY / sheetH + 0.12 * ((tx + ty) / (sheetW + sheetH));
            if (fScore < bestNextScore) {
              bestNextScore = fScore;
              bestNext = { xMm: r4(tx), yMm: r4(ty), rotationDeg: rot };
            }
          }
        }

        if (!bestNext) {
          if (stepIdx < seed.prefix.length) {
            seed.prefix = [];
            stepIdx--;
            continue;
          }
          break;
        }
        placed.push(bestNext);
      }

      if (placed.length > baselineGridCount) {
        candidates.push({ strategy: 'multi_angle_blf_nfp', placements: placed, priority: 3 });
        if (placed.length > bestCountSoFar) bestCountSoFar = placed.length;
      }
    }
  }

  // =========================================================================
  // SELECT WINNING STRATEGY & CENTER SYMMETRICALLY ON SHEET
  // =========================================================================
  function clusterAreaMm2(pls) {
    if (!pls || pls.length === 0) return Infinity;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of pls) {
      const cTpl = cutTplByRot[p.rotationDeg];
      if (p.xMm + cTpl.minX < minX) minX = p.xMm + cTpl.minX;
      if (p.yMm + cTpl.minY < minY) minY = p.yMm + cTpl.minY;
      if (p.xMm + cTpl.maxX > maxX) maxX = p.xMm + cTpl.maxX;
      if (p.yMm + cTpl.maxY > maxY) maxY = p.yMm + cTpl.maxY;
    }
    return (maxX - minX) * (maxY - minY);
  }

  let winner = candidates[0];
  let winnerArea = clusterAreaMm2(winner.placements);

  for (let i = 1; i < candidates.length; i++) {
    const cand = candidates[i];
    const cLen = cand.placements.length;
    const wLen = winner.placements.length;
    if (cLen > wLen) {
      winner = cand;
      winnerArea = clusterAreaMm2(cand.placements);
    } else if (cLen === wLen && cLen > 0) {
      if (winner.strategy === 'uniform_grid') continue;
      const cArea = clusterAreaMm2(cand.placements);
      if (cand.priority < winner.priority || (cand.priority === winner.priority && cArea < winnerArea - 1.0)) {
        winner = cand;
        winnerArea = cArea;
      }
    }
  }

  let finalPlacements = winner.placements.map((p) => ({
    xMm: r4(p.xMm),
    yMm: r4(p.yMm),
    rotationDeg: p.rotationDeg,
  }));

  if (finalPlacements.length > 0) {
    let uMinX = Infinity;
    let uMinY = Infinity;
    let uMaxX = -Infinity;
    let uMaxY = -Infinity;
    for (const p of finalPlacements) {
      const cTpl = cutTplByRot[p.rotationDeg];
      if (p.xMm + cTpl.minX < uMinX) uMinX = p.xMm + cTpl.minX;
      if (p.yMm + cTpl.minY < uMinY) uMinY = p.yMm + cTpl.minY;
      if (p.xMm + cTpl.maxX > uMaxX) uMaxX = p.xMm + cTpl.maxX;
      if (p.yMm + cTpl.maxY > uMaxY) uMaxY = p.yMm + cTpl.maxY;
    }

    const idealDx = (sheetW - (uMaxX - uMinX)) * 0.5 - uMinX;
    const idealDy = (sheetH - (uMaxY - uMinY)) * 0.5 - uMinY;

    const isShiftSafe = (sx, sy) => {
      for (let i = 0; i < finalPlacements.length; i++) {
        const p = finalPlacements[i];
        if (!isSinglePlacementInSafeZone(p.rotationDeg, r4(p.xMm + sx), r4(p.yMm + sy))) {
          return false;
        }
      }
      return true;
    };

    let bestSx = 0;
    let bestSy = 0;
    if (isShiftSafe(idealDx, idealDy)) {
      bestSx = idealDx;
      bestSy = idealDy;
    } else {
      let lo = 0;
      let hi = 1;
      for (let iter = 0; iter < 12; iter++) {
        const mid = (lo + hi) * 0.5;
        if (isShiftSafe(idealDx * mid, idealDy * mid)) lo = mid;
        else hi = mid;
      }
      bestSx = idealDx * lo;
      bestSy = idealDy * lo;

      if (isShiftSafe(idealDx, bestSy)) {
        bestSx = idealDx;
      } else {
        let xLo = 0;
        let xHi = 1;
        for (let iter = 0; iter < 10; iter++) {
          const mid = (xLo + xHi) * 0.5;
          if (isShiftSafe(bestSx + (idealDx - bestSx) * mid, bestSy)) xLo = mid;
          else xHi = mid;
        }
        bestSx = bestSx + (idealDx - bestSx) * xLo;
      }

      if (isShiftSafe(bestSx, idealDy)) {
        bestSy = idealDy;
      } else {
        let yLo = 0;
        let yHi = 1;
        for (let iter = 0; iter < 10; iter++) {
          const mid = (yLo + yHi) * 0.5;
          if (isShiftSafe(bestSx, bestSy + (idealDy - bestSy) * mid)) yLo = mid;
          else yHi = mid;
        }
        bestSy = bestSy + (idealDy - bestSy) * yLo;
      }
    }

    if (isShiftSafe(bestSx, bestSy)) {
      finalPlacements = finalPlacements.map((p) => ({
        xMm: r4(p.xMm + bestSx),
        yMm: r4(p.yMm + bestSy),
        rotationDeg: p.rotationDeg,
      }));
    }
  }

  // =========================================================================
  // EXACT FINAL METRICS VIA AUTHORITATIVE buildRigidMatrixMm + applyRigidMatrixMm
  // =========================================================================
  const metricCutPoly = sampleLocalContourToPolygonMm(contourMm, targetSizeMm, METRIC_FLATNESS_MM);
  const metricBleedPoly = hasExplicitBleed
    ? sampleLocalContourToPolygonMm(bleedContourMm, null, METRIC_FLATNESS_MM)
    : null;

  const worldCutPolys = finalPlacements.map((p) =>
    translateLocalPolyByRigidMatrix(metricCutPoly, p.xMm, p.yMm, tw, th, p.rotationDeg)
  );
  const worldBleedPolys = metricBleedPoly
    ? finalPlacements.map((p) =>
        translateLocalPolyByRigidMatrix(metricBleedPoly, p.xMm, p.yMm, tw, th, p.rotationDeg)
      )
    : null;

  // Skip exact metrics only when axis separation proves the pair cannot
  // lower the minimum or change the bleed-overlap flag.
  function bounds(poly) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const pt of poly) {
      minX = Math.min(minX, pt[0]); maxX = Math.max(maxX, pt[0]);
      minY = Math.min(minY, pt[1]); maxY = Math.max(maxY, pt[1]);
    }
    return { minX, minY, maxX, maxY };
  }
  function gap(a, b) {
    return Math.max(a.minX - b.maxX, b.minX - a.maxX, a.minY - b.maxY, b.minY - a.maxY);
  }
  const cuts = worldCutPolys.map(bounds);
  const bleeds = worldBleedPolys?.map(bounds);
  let minCutClearance = Infinity;
  let requiresBleedOverlap = false;
  for (let i = 0; i < finalPlacements.length; i++) {
    for (let j = i + 1; j < finalPlacements.length; j++) {
      if (gap(cuts[i], cuts[j]) <= minCutClearance) {
        minCutClearance = Math.min(minCutClearance, polygonMinDistanceMm(worldCutPolys[i], worldCutPolys[j]));
      }
      if (bleeds && !requiresBleedOverlap && gap(bleeds[i], bleeds[j]) <= 0.05) {
        requiresBleedOverlap = polygonMinDistanceMm(worldBleedPolys[i], worldBleedPolys[j]) < 0.05;
      }
    }
  }
  if (!bleeds && bleedOutset > 0) requiresBleedOverlap = minCutClearance < 2 * bleedOutset + 0.05;

  const count = finalPlacements.length;
  const gainCount = Math.max(0, count - baselineGridCount);
  const gainPercent =
    baselineGridCount > 0 ? Math.round((gainCount / baselineGridCount) * 1000) / 10 : 0;
  const minCurveClearanceMm =
    count >= 2 && Number.isFinite(minCutClearance) ? r4(minCutClearance) : r4(cutGap);

  return {
    placements: finalPlacements,
    count,
    baselineGridCount,
    gainCount,
    gainPercent,
    strategyUsed: count > baselineGridCount ? winner.strategy : 'uniform_grid',
    minCurveClearanceMm,
    requiresBleedOverlap,
    elapsedMs: r4(nowMs() - t0),
  };
}
