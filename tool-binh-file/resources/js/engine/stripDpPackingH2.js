/**
 * PrintKit Architecture V1 — Strip-DP Complete-Set Packing Engine (H.2 Additive)
 *
 * Implements "Xếp theo dải" (Strip Dynamic Programming) for "Nhân bộ để đầy tờ":
 *  - Computes per-sticker CUT & BLEED bounding envelopes directly from approved V1 contours
 *    (strictly preserving source Cubic Bézier curves; only outputs { jobId, xMm, yMm, rotationDeg }).
 *  - Uses dynamic programming:
 *      dp[i] = min height to pack first i items in a K-complete-set queue
 *      transition over j < i when rowWidth(j..i-1) fits strip width
 *  - Respects rotation lock (ROTATION_MODES), sheet mechanical margins, concave safe polygons
 *    (checking both vertices and edges against chamfer_45 / notch_90), and corner mark quiet zones
 *    for BOTH CUT and BLEED envelopes.
 *  - Supports width-aware row placement so top/bottom rows tuck cleanly between corner registration
 *    marks while middle rows utilize the full printable sheet width.
 *  - ZERO edits to any LOCKED engine file.
 */

import {
  buildRigidMatrixMm,
  applyRigidMatrixMm,
} from './batchImpositionAdapter.js';
import {
  sampleLocalContourToPolygonMm,
} from './trueShapeInterlockPacker.js';

export const STRIP_DP_PACKING_VERSION = '1.0';

const EPS = 1e-6;
const SAFETY_PAD_MM = 0.04; // Small guard for numeric rounding so exact Bézier check never trips on boundary

function r4(v) {
  return Number.isFinite(v) ? Math.round(v * 10000) / 10000 : 0;
}

function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function polyBounds(pts) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const x = pts[i][0];
    const y = pts[i][1];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

function pointInPolyOrOnEdge(px, py, poly) {
  if (!Array.isArray(poly) || poly.length < 3) return true;
  // Boundary tolerance check
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ax = poly[j][0];
    const ay = poly[j][1];
    const bx = poly[i][0];
    const by = poly[i][1];
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    let t = lenSq > 1e-12 ? ((px - ax) * dx + (py - ay) * dy) / lenSq : 0;
    t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(ax + t * dx - px, ay + t * dy - py);
    if (d <= 0.02) return true;
  }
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

function segmentsProperlyCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const o1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const o2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  const o3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const o4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const tol = 1e-6;
  return (
    ((o1 > tol && o2 < -tol) || (o1 < -tol && o2 > tol)) &&
    ((o3 > tol && o4 < -tol) || (o3 < -tol && o4 > tol))
  );
}

/**
 * Checks whether an axis-aligned rectangle [x0, y0, x1, y1] is completely inside
 * a potentially CONCAVE safePolygonMm (e.g. notch_90 or chamfer_45):
 *  - All 4 corners + 4 edge midpoints + center inside/on polygon
 *  - None of the 4 rectangle edges properly cross any polygon edge
 */
export function rectInsideSafePolygonMm(x0, y0, x1, y1, safePolygonMm) {
  if (!Array.isArray(safePolygonMm) || safePolygonMm.length < 3) return true;
  const cx = (x0 + x1) * 0.5;
  const cy = (y0 + y1) * 0.5;
  const samplePts = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
    [cx, y0],
    [x1, cy],
    [cx, y1],
    [x0, cy],
    [cx, cy],
  ];
  for (let i = 0; i < samplePts.length; i++) {
    if (!pointInPolyOrOnEdge(samplePts[i][0], samplePts[i][1], safePolygonMm)) {
      return false;
    }
  }
  const rectEdges = [
    [x0, y0, x1, y0],
    [x1, y0, x1, y1],
    [x1, y1, x0, y1],
    [x0, y1, x0, y0],
  ];
  for (let r = 0; r < rectEdges.length; r++) {
    const [ax, ay, bx, by] = rectEdges[r];
    for (let i = 0, j = safePolygonMm.length - 1; i < safePolygonMm.length; j = i++) {
      const cx0 = safePolygonMm[j][0];
      const cy0 = safePolygonMm[j][1];
      const cx1 = safePolygonMm[i][0];
      const cy1 = safePolygonMm[i][1];
      if (segmentsProperlyCross(ax, ay, bx, by, cx0, cy0, cx1, cy1)) {
        return false;
      }
    }
  }
  return true;
}

function rectIntersectsAnyZone(x0, y0, x1, y1, quietZonesMm) {
  if (!Array.isArray(quietZonesMm) || quietZonesMm.length === 0) return false;
  for (let i = 0; i < quietZonesMm.length; i++) {
    const z = quietZonesMm[i];
    if (!z) continue;
    const zx0 = Number(z.x0Mm ?? z.x0 ?? 0);
    const zy0 = Number(z.y0Mm ?? z.y0 ?? 0);
    const zx1 = Number(z.x1Mm ?? z.x1 ?? 0);
    const zy1 = Number(z.y1Mm ?? z.y1 ?? 0);
    if (x0 < zx1 - 1e-4 && x1 > zx0 + 1e-4 && y0 < zy1 - 1e-4 && y1 > zy0 + 1e-4) {
      return true;
    }
  }
  return false;
}

/**
 * Compute horizontal safe interval [minX, maxX] available for a band [y0, y1]
 * given outer mechanical margins, corner quiet zones, and concave safePolygonMm.
 */
function resolveHorizontalSpanForBand(y0, y1, boundsRect, quietZonesMm, safePolygonMm) {
  let minX = boundsRect.left;
  let maxX = boundsRect.right;

  if (Array.isArray(quietZonesMm)) {
    const midX = (boundsRect.left + boundsRect.right) * 0.5;
    for (const z of quietZonesMm) {
      if (!z) continue;
      const zx0 = Number(z.x0Mm ?? z.x0 ?? 0);
      const zy0 = Number(z.y0Mm ?? z.y0 ?? 0);
      const zx1 = Number(z.x1Mm ?? z.x1 ?? 0);
      const zy1 = Number(z.y1Mm ?? z.y1 ?? 0);
      if (y0 < zy1 - 1e-4 && y1 > zy0 + 1e-4) {
        if ((zx0 + zx1) * 0.5 < midX) {
          minX = Math.max(minX, zx1);
        } else {
          maxX = Math.min(maxX, zx0);
        }
      }
    }
  }

  // Refine against concave/chamfered safePolygonMm at band top & bottom edges
  if (Array.isArray(safePolygonMm) && safePolygonMm.length >= 3) {
    const scanYs = [y0, (y0 + y1) * 0.5, y1];
    for (const sy of scanYs) {
      const xs = [];
      for (let i = 0, j = safePolygonMm.length - 1; i < safePolygonMm.length; j = i++) {
        const ax = safePolygonMm[j][0];
        const ay = safePolygonMm[j][1];
        const bx = safePolygonMm[i][0];
        const by = safePolygonMm[i][1];
        if ((ay <= sy && by > sy) || (by <= sy && ay > sy)) {
          const t = (sy - ay) / (by - ay);
          xs.push(ax + t * (bx - ax));
        } else if (Math.abs(ay - sy) < 1e-5 && Math.abs(by - sy) < 1e-5) {
          xs.push(ax, bx);
        }
      }
      if (xs.length >= 2) {
        xs.sort((a, b) => a - b);
        minX = Math.max(minX, xs[0]);
        maxX = Math.min(maxX, xs[xs.length - 1]);
      }
    }
  }

  return { minX: r4(minX), maxX: r4(maxX), width: r4(Math.max(0, maxX - minX)) };
}

/**
 * Build rotated CUT & BLEED envelope metrics for a single StickerJobV1 at a given angle.
 * Guarantees that packing two envelopes side-by-side (or vertically) with zero overlap between
 * their expanded packing boxes satisfies BOTH:
 *   - CUT–CUT >= cutGapMm
 *   - BLEED–BLEED >= bleedGapMm
 *   - BLEED–CUT (two-way) >= 0 (strictly non-intruding)
 */
function buildJobRotationVariant(job, rotationDeg, { cutGapMm, bleedGapMm, bleedOutsetMm = 0 }) {
  const cutContour = job.canonicalCut?.contourMm || job.geometry?.cutContourMm;
  const bleedContour = job.productionGeometry?.bleedContourMm || job.geometry?.bleedContourMm || cutContour;
  const tw = Number(job.order?.targetSizeMm?.w ?? job.geometry?.trimWidthMm ?? cutContour?.bboxMm?.w) || 0;
  const th = Number(job.order?.targetSizeMm?.h ?? job.geometry?.trimHeightMm ?? cutContour?.bboxMm?.h) || 0;
  if (!(tw > 0 && th > 0)) return null;

  const cutLocal = sampleLocalContourToPolygonMm(cutContour, { w: tw, h: th }, 0.08);
  const bleedLocal = sampleLocalContourToPolygonMm(bleedContour, { w: tw, h: th }, 0.08);
  if (!cutLocal || cutLocal.length < 3) return null;

  const mat = buildRigidMatrixMm(0, 0, tw, th, rotationDeg);
  const rotCut = cutLocal.map((p) => applyRigidMatrixMm(mat, p));
  const rotBleed = (bleedLocal && bleedLocal.length >= 3 ? bleedLocal : cutLocal).map((p) =>
    applyRigidMatrixMm(mat, p)
  );

  const cb = polyBounds(rotCut);
  const bb = polyBounds(rotBleed);

  const boxW = rotationDeg === 90 || rotationDeg === 270 ? th : tw;
  const boxH = rotationDeg === 90 || rotationDeg === 270 ? tw : th;

  // Normalize relative to rigid target box [0..boxW, 0..boxH] used by gridPackingH2.js
  const cutW = Math.max(boxW, cb.w);
  const cutH = Math.max(boxH, cb.h);
  const nominalBleed = Math.max(
    Number(bleedOutsetMm) || 0,
    Number(
      job.productionGeometry?.bleedMm ??
        job.productionGeometry?.bleedOutsetMm ??
        job.order?.bleedMm ??
        job.order?.bleedOutsetMm
    ) || 0
  );
  const bleedOutLeft = Math.max(nominalBleed, Math.max(0, -bb.minX));
  const bleedOutRight = Math.max(nominalBleed, Math.max(0, bb.maxX - boxW));
  const bleedOutTop = Math.max(nominalBleed, Math.max(0, -bb.minY));
  const bleedOutBottom = Math.max(nominalBleed, Math.max(0, bb.maxY - boxH));

  // Half-clearance padding around CUT so placing packBoxA adjacent to packBoxB guarantees:
  //   1) cutGap between CUT_A and CUT_B >= cutGapMm + SAFETY_PAD_MM
  //   2) bleedGap between BLEED_A and BLEED_B >= bleedGapMm + SAFETY_PAD_MM
  const halfCutX = (cutGapMm + SAFETY_PAD_MM) * 0.5;
  const halfCutY = (cutGapMm + SAFETY_PAD_MM) * 0.5;
  const halfBleedGap = (bleedGapMm + SAFETY_PAD_MM) * 0.5;

  const padL = Math.max(halfCutX, bleedOutLeft + halfBleedGap);
  const padR = Math.max(halfCutX, bleedOutRight + halfBleedGap);
  const padT = Math.max(halfCutY, bleedOutTop + halfBleedGap);
  const padB = Math.max(halfCutY, bleedOutBottom + halfBleedGap);

  // Actual bleed box size (used for sheet boundary / safe-polygon checks without wasting half-gap at outer sheet border)
  const outerW = bleedOutLeft + cutW + bleedOutRight;
  const outerH = bleedOutTop + cutH + bleedOutBottom;

  return {
    jobId: job.jobId,
    rotationDeg,
    // Rigid placement offset needed so rotated CUT minX/minY sits at (xMm, yMm)
    cutOffsetX: -cb.minX,
    cutOffsetY: -cb.minY,
    cutW: r4(cutW),
    cutH: r4(cutH),
    bleedOutLeft: r4(bleedOutLeft),
    bleedOutRight: r4(bleedOutRight),
    bleedOutTop: r4(bleedOutTop),
    bleedOutBottom: r4(bleedOutBottom),
    outerW: r4(outerW),
    outerH: r4(outerH),
    // Effective inter-item box padding around CUT
    padL: r4(padL),
    padR: r4(padR),
    padT: r4(padT),
    padB: r4(padB),
    // Packing box dimensions (for DP transitions: consecutive items share padR + padL)
    packW: r4(padL + cutW + padR),
    packH: r4(padT + cutH + padB),
    aspectRatio: cutH > EPS ? cutW / cutH : 1,
    areaMm2: r4(cutW * cutH),
  };
}

/**
 * Exact 1D Strip-DP row-break solver for an ordered sequence of item variants:
 *   dp[i] = minimum total outer height (mm) to pack items[0..i-1] into horizontal rows
 *           whose outer width (first.outerL .. last.outerR with inter-item pack spacing)
 *           fits within `stripWidthMm`.
 *
 * Returns { feasible, totalHeightMm, rows: Array<{ start, end, rowOuterW, rowOuterH, maxTopOverCut, maxBotOverCut, items }> }
 */
function solveStripDpRows(queue, stripWidthMm, edgeStripWidthMm = null) {
  const n = queue.length;
  if (n === 0) return { feasible: true, totalHeightMm: 0, rows: [] };

  const prefPackW = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    prefPackW[i + 1] = prefPackW[i] + queue[i].packW;
  }

  const dp = new Float64Array(n + 1);
  const prev = new Int32Array(n + 1);
  const rowMeta = new Array(n + 1);
  dp.fill(Infinity);
  prev.fill(-1);
  dp[0] = 0;

  for (let i = 1; i <= n; i++) {
    let maxPadT = 0;
    let maxPadB = 0;
    let maxBleedTop = 0;
    let maxBleedBot = 0;
    let maxCutH = 0;

    // Walk backwards from j = i - 1 down to 0 while row fits inside allowed width
    for (let j = i - 1; j >= 0; j--) {
      const it = queue[j];
      const leftTrim = it.padL - it.bleedOutLeft;
      const rightTrim = queue[i - 1].padR - queue[i - 1].bleedOutRight;
      const rowOuterW = prefPackW[i] - prefPackW[j] - leftTrim - rightTrim;

      const isEdgeRow = edgeStripWidthMm != null && (j === 0 || i === n);
      const allowedW = isEdgeRow ? edgeStripWidthMm : stripWidthMm;

      if (rowOuterW > stripWidthMm + 1e-5) {
        break;
      }
      if (rowOuterW > allowedW + 1e-5) {
        if (it.padT > maxPadT) maxPadT = it.padT;
        if (it.padB > maxPadB) maxPadB = it.padB;
        if (it.bleedOutTop > maxBleedTop) maxBleedTop = it.bleedOutTop;
        if (it.bleedOutBottom > maxBleedBot) maxBleedBot = it.bleedOutBottom;
        if (it.cutH > maxCutH) maxCutH = it.cutH;
        continue;
      }

      if (it.padT > maxPadT) maxPadT = it.padT;
      if (it.padB > maxPadB) maxPadB = it.padB;
      if (it.bleedOutTop > maxBleedTop) maxBleedTop = it.bleedOutTop;
      if (it.bleedOutBottom > maxBleedBot) maxBleedBot = it.bleedOutBottom;
      if (it.cutH > maxCutH) maxCutH = it.cutH;

      if (!Number.isFinite(dp[j])) continue;

      // Vertical spacing between row ending at j and new row [j..i-1]:
      //   Previous row already contributed its outer bottom (bleedOutBottom);
      //   if j > 0 we add the vertical inter-row gap = max(prevRow.padB - prevRow.bleedBot, 0) + max(maxPadT - maxBleedTop, 0)
      //   which equals exact `prevRow.padB + maxPadT` between CUT boxes of adjacent rows!
      const prevRow = j > 0 ? rowMeta[j] : null;
      const interRowExtra =
        prevRow
          ? Math.max(0, prevRow.maxPadB - prevRow.maxBleedBot) + Math.max(0, maxPadT - maxBleedTop)
          : 0;
      const rowOuterH = maxBleedTop + maxCutH + maxBleedBot;
      const candH = dp[j] + interRowExtra + rowOuterH;

      if (candH + 1e-6 < dp[i]) {
        dp[i] = candH;
        prev[i] = j;
        rowMeta[i] = {
          start: j,
          end: i,
          rowOuterW: r4(rowOuterW),
          rowOuterH: r4(rowOuterH),
          maxPadT,
          maxPadB,
          maxBleedTop,
          maxBleedBot,
          maxCutH,
        };
      }
    }
  }

  if (!Number.isFinite(dp[n])) {
    return { feasible: false, totalHeightMm: Infinity, rows: [] };
  }

  // Backtrack rows
  const rows = [];
  let cur = n;
  while (cur > 0) {
    const meta = rowMeta[cur];
    rows.push(meta);
    cur = prev[cur];
  }
  rows.reverse();

  return {
    feasible: true,
    totalHeightMm: r4(dp[n]),
    rows,
  };
}

/**
 * Place backtracked DP rows onto the sheet and verify every item's CUT & BLEED envelope
 * stays strictly within mechanical margins, concave safePolygonMm, and outside corner quiet zones.
 */
function materializeAndValidateRows({
  queue,
  rows,
  boundsRect,
  quietZonesMm,
  safePolygonMm,
  alignMode = 'center',
  vAlignMode = 'center',
}) {
  if (!rows || rows.length === 0) return null;

  // Compute total height of the stacked rows
  let totalH = 0;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (r > 0) {
      const prevRow = rows[r - 1];
      totalH +=
        Math.max(0, prevRow.maxPadB - prevRow.maxBleedBot) +
        Math.max(0, row.maxPadT - row.maxBleedTop);
    }
    totalH += row.rowOuterH;
  }

  const availH = boundsRect.bottom - boundsRect.top;
  if (totalH > availH + 1e-4) return null;

  const yStart =
    vAlignMode === 'top'
      ? boundsRect.top
      : vAlignMode === 'bottom'
        ? boundsRect.bottom - totalH
        : boundsRect.top + (availH - totalH) * 0.5;

  const placements = [];
  let curY = yStart;

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (r > 0) {
      const prevRow = rows[r - 1];
      curY +=
        Math.max(0, prevRow.maxPadB - prevRow.maxBleedBot) +
        Math.max(0, row.maxPadT - row.maxBleedTop);
    }

    const rowTopY = curY;
    const rowBotY = curY + row.rowOuterH;
    const span = resolveHorizontalSpanForBand(rowTopY, rowBotY, boundsRect, quietZonesMm, safePolygonMm);
    if (row.rowOuterW > span.width + 1e-4) {
      return null;
    }

    const xStart =
      alignMode === 'left'
        ? span.minX
        : alignMode === 'right'
          ? span.maxX - row.rowOuterW
          : span.minX + (span.width - row.rowOuterW) * 0.5;

    let curX = xStart;
    for (let idx = row.start; idx < row.end; idx++) {
      const it = queue[idx];
      if (idx > row.start) {
        const prevIt = queue[idx - 1];
        curX += Math.max(0, prevIt.padR - prevIt.bleedOutRight) + Math.max(0, it.padL - it.bleedOutLeft);
      }

      const bleedX0 = curX;
      const cutX0 = bleedX0 + it.bleedOutLeft;
      const bleedX1 = cutX0 + it.cutW + it.bleedOutRight;

      // Center item vertically inside the row's CUT band
      const rowCutBandTop = rowTopY + row.maxBleedTop;
      const cutY0 = rowCutBandTop + (row.maxCutH - it.cutH) * 0.5;
      const bleedY0 = cutY0 - it.bleedOutTop;
      const bleedY1 = cutY0 + it.cutH + it.bleedOutBottom;

      // Check BOTH bleed box and cut box against sheet bounds, quiet zones, and concave safePolygonMm
      if (
        bleedX0 < boundsRect.left - 1e-4 ||
        bleedX1 > boundsRect.right + 1e-4 ||
        bleedY0 < boundsRect.top - 1e-4 ||
        bleedY1 > boundsRect.bottom + 1e-4
      ) {
        return null;
      }
      if (
        rectIntersectsAnyZone(bleedX0, bleedY0, bleedX1, bleedY1, quietZonesMm) ||
        !rectInsideSafePolygonMm(bleedX0, bleedY0, bleedX1, bleedY1, safePolygonMm)
      ) {
        return null;
      }

      // Compute rigid placement origin (xMm, yMm) expected by V1 gridPackingH2 explicitPlacements:
      // gridPackingH2 passes (xMm, yMm, trimW, trimH, rot) directly to buildRigidMatrixMm, so
      // xMm = cutX0 - cb.minX (where cb.minX ~ 0 for rigid box-aligned rotation).
      placements.push({
        jobId: it.jobId,
        xMm: r4(cutX0),
        yMm: r4(cutY0),
        rotationDeg: it.rotationDeg,
        rowIndex: r,
        cutBoxMm: { x0: r4(cutX0), y0: r4(cutY0), x1: r4(cutX0 + it.cutW), y1: r4(cutY0 + it.cutH) },
        bleedBoxMm: { x0: r4(bleedX0), y0: r4(bleedY0), x1: r4(bleedX1), y1: r4(bleedY1) },
      });

      curX = bleedX1;
    }

    curY = rowBotY;
  }

  return {
    placements,
    rowCount: rows.length,
    usedHeightMm: r4(totalH),
    maxRowWidthMm: r4(rows.reduce((m, rw) => Math.max(m, rw.rowOuterW), 0)),
  };
}

/**
 * Generate deterministic ordering strategies for K complete sets of source items.
 * Each strategy guarantees every source job appears EXACTLY K times.
 */
function buildCandidateQueues(variantList, kSets) {
  const queues = [];

  const pushGrouped = (name, sortedVariants) => {
    const q = [];
    for (const v of sortedVariants) {
      for (let c = 0; c < kSets; c++) q.push(v);
    }
    queues.push({ name, queue: q });
  };

  // 1. Grouped by source SKU, sorted by descending height (minimizes wasted height inside each row)
  pushGrouped(
    'height_desc_grouped',
    [...variantList].sort((a, b) => b.packH - a.packH || b.packW - a.packW || a.jobId.localeCompare(b.jobId))
  );

  // 2. Grouped by source SKU, sorted by ascending height (puts shortest rows near top/bottom corner marks!)
  pushGrouped(
    'height_asc_grouped',
    [...variantList].sort((a, b) => a.packH - b.packH || a.packW - b.packW || a.jobId.localeCompare(b.jobId))
  );

  // 3. Grouped by descending width (pairs wide & narrow items smoothly across strip boundaries)
  pushGrouped(
    'width_desc_grouped',
    [...variantList].sort((a, b) => b.packW - a.packW || b.packH - a.packH || a.jobId.localeCompare(b.jobId))
  );

  // 4. Center-tall / edge-narrow bell ordering: narrowest items on top & bottom rows (near corner marks),
  //    widest/tallest items in middle rows (full sheet width)
  const byWidthAsc = [...variantList].sort((a, b) => a.packW - b.packW || a.packH - b.packH || a.jobId.localeCompare(b.jobId));
  const bell = new Array(byWidthAsc.length);
  let lo = 0;
  let hi = byWidthAsc.length - 1;
  for (let i = 0; i < byWidthAsc.length; i++) {
    if (i % 2 === 0) bell[lo++] = byWidthAsc[i];
    else bell[hi--] = byWidthAsc[i];
  }
  pushGrouped('edge_narrow_bell', bell);

  // 5. Original deterministic source order (grouped K copies per SKU)
  pushGrouped('source_grouped', variantList);

  return queues;
}

/**
 * Main Strip-DP Complete-Set Packer.
 * Finds the MAXIMUM integer K >= 1 such that K complete sets (each source job appearing K times)
 * fit on 1 sheet while satisfying CUT–CUT >= cutGapMm, BLEED–BLEED >= bleedGapMm,
 * mechanical margins, concave safePolygonMm, and corner quiet zones.
 */
export function packCompleteSetsStripDp({
  jobs,
  sheetWidthMm,
  sheetHeightMm,
  marginsMm = { top: 10, bottom: 10, left: 10, right: 10 },
  safePolygonMm = null,
  quietZoneRectsMm = [],
  cutGapMm = 4.2,
  bleedGapMm = 0.2,
  bleedOutsetMm = 0,
  allowRotate90 = true,
  abortSignal = null,
}) {
  const t0 = nowMs();
  if (!Array.isArray(jobs) || jobs.length === 0) {
    return {
      supported: false,
      setsPerSheet: 0,
      placements: [],
      reason: 'Không có mẫu tem nguồn để xếp theo dải.',
      elapsedMs: r4(nowMs() - t0),
    };
  }

  const boundsRect = {
    left: Number(marginsMm.left) || 0,
    top: Number(marginsMm.top) || 0,
    right: sheetWidthMm - (Number(marginsMm.right) || 0),
    bottom: sheetHeightMm - (Number(marginsMm.bottom) || 0),
  };
  const fullW = boundsRect.right - boundsRect.left;
  const fullH = boundsRect.bottom - boundsRect.top;
  if (fullW <= 1 || fullH <= 1) {
    return {
      supported: false,
      setsPerSheet: 0,
      placements: [],
      reason: 'Vùng in hữu dụng nhỏ hơn 1 mm sau khi trừ lề.',
      elapsedMs: r4(nowMs() - t0),
    };
  }

  // Build rotation variants (0° and optionally 90° if rotation is allowed)
  const variants0 = [];
  const variants90 = [];
  const variantsMinH = [];
  const variantsMinW = [];

  for (const job of jobs) {
    const v0 = buildJobRotationVariant(job, 0, { cutGapMm, bleedGapMm, bleedOutsetMm });
    if (!v0) {
      return {
        supported: false,
        setsPerSheet: 0,
        placements: [],
        reason: `Không thể tính hộp bao cho mẫu ${job.jobId}.`,
        elapsedMs: r4(nowMs() - t0),
      };
    }
    variants0.push(v0);
    const v90 = allowRotate90 ? buildJobRotationVariant(job, 90, { cutGapMm, bleedGapMm, bleedOutsetMm }) : null;
    variants90.push(v90 || v0);
    variantsMinH.push(v90 && v90.packH < v0.packH - 0.05 ? v90 : v0);
    variantsMinW.push(v90 && v90.packW < v0.packW - 0.05 ? v90 : v0);
  }

  const variantSets = [{ tag: 'rot0', list: variants0 }];
  if (allowRotate90) {
    variantSets.push(
      { tag: 'rot90', list: variants90 },
      { tag: 'minH', list: variantsMinH },
      { tag: 'minW', list: variantsMinW }
    );
  }

  // Compute candidate strip widths:
  //  - Full width between margins (maximizes middle rows)
  //  - Narrow width between top/bottom corner marks (guarantees even top/bottom rows clear marks)
  //  - Intermediate widths (95%, 90% of full width) to explore tighter row wraps
  const topBandSpan = resolveHorizontalSpanForBand(
    boundsRect.top,
    boundsRect.top + 22,
    boundsRect,
    quietZoneRectsMm,
    safePolygonMm
  );
  const botBandSpan = resolveHorizontalSpanForBand(
    boundsRect.bottom - 22,
    boundsRect.bottom,
    boundsRect,
    quietZoneRectsMm,
    safePolygonMm
  );
  const narrowW = Math.min(topBandSpan.width, botBandSpan.width);
  const stripModes = [{ bodyW: r4(fullW), edgeW: null }];
  if (narrowW > 10 && narrowW < fullW - 0.5) {
    stripModes.push(
      { bodyW: r4(fullW), edgeW: r4(narrowW) },
      { bodyW: r4(narrowW), edgeW: r4(narrowW) }
    );
  }
  stripModes.push({ bodyW: r4(fullW * 0.95), edgeW: narrowW > 10 && narrowW < fullW - 0.5 ? r4(narrowW) : null });

  // Upper bound on K from total bounding-box area
  const minSetPackArea = variantsMinH.reduce((sum, v) => sum + v.outerW * v.outerH, 0);
  const maxPossibleK = Math.max(1, Math.min(60, Math.floor((fullW * fullH) / Math.max(1, minSetPackArea)) + 2));

  const tryPackK = (kSets) => {
    let bestForK = null;
    for (const vs of variantSets) {
      if (abortSignal?.aborted) return null;
      const queues = buildCandidateQueues(vs.list, kSets);
      for (const qEntry of queues) {
        for (const sm of stripModes) {
          const dpRes = solveStripDpRows(qEntry.queue, sm.bodyW, sm.edgeW);
          if (!dpRes.feasible || dpRes.totalHeightMm > fullH + 1e-4) continue;

          // Try center/top vertical alignments & center/left horizontal alignments
          for (const vAlign of ['center', 'top']) {
            for (const hAlign of ['center', 'left']) {
              const placed = materializeAndValidateRows({
                queue: qEntry.queue,
                rows: dpRes.rows,
                boundsRect,
                quietZonesMm: quietZoneRectsMm,
                safePolygonMm,
                alignMode: hAlign,
                vAlignMode: vAlign,
              });
              if (!placed) continue;

              // Prefer more compact height and fewer rows (cleaner guillotine / strip lines)
              const compactness = placed.usedHeightMm * 1000 + placed.rowCount * 10;
              if (!bestForK || compactness < bestForK.compactness) {
                bestForK = {
                  ...placed,
                  setsPerSheet: kSets,
                  strategy: `${vs.tag}:${qEntry.name}:w=${sm.bodyW}${sm.edgeW ? '/' + sm.edgeW : ''}:${hAlign}/${vAlign}`,
                  stripWidthMm: sm.bodyW,
                  compactness,
                };
              }
            }
          }
        }
      }
    }
    return bestForK;
  };

  // Binary search for largest feasible K in [1..maxPossibleK]
  let bestOverall = null;
  let lo = 1;
  let hi = maxPossibleK;
  while (lo <= hi) {
    if (abortSignal?.aborted) {
      return {
        supported: false,
        setsPerSheet: 0,
        placements: [],
        reason: 'Đã hủy tính toán xếp theo dải.',
        elapsedMs: r4(nowMs() - t0),
      };
    }
    const mid = (lo + hi) >> 1;
    const res = tryPackK(mid);
    if (res) {
      bestOverall = res;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (!bestOverall) {
    return {
      supported: false,
      setsPerSheet: 0,
      placements: [],
      reason: 'Không xếp được 1 bộ tem trọn vẹn theo dải trong vùng an toàn với khe CUT/BLEED yêu cầu.',
      elapsedMs: r4(nowMs() - t0),
    };
  }

  return {
    supported: true,
    setsPerSheet: bestOverall.setsPerSheet,
    count: bestOverall.placements.length,
    placements: bestOverall.placements,
    rowCount: bestOverall.rowCount,
    usedHeightMm: bestOverall.usedHeightMm,
    maxRowWidthMm: bestOverall.maxRowWidthMm,
    strategy: bestOverall.strategy,
    stripWidthMm: bestOverall.stripWidthMm,
    elapsedMs: r4(nowMs() - t0),
  };
}
