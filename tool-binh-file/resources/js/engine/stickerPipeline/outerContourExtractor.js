/**
 * Sticker Pipeline V3 — Stage 4: Sub-Pixel Outer Contour Extraction & Parent-Child Hierarchy Tree
 *
 * Responsibilities:
 *  1. Sub-pixel linear-interpolated Marching Squares on `seg.field` masked by `groupRes.labels`
 *     using physical coordinate mapping `((px - pad + 0.5) * mmPerPx)`.
 *  2. True geometric Parent-Child Contour Hierarchy Tree (`depth = 0` outer loops,
 *     `depth = 1` candidate interior holes, `depth = 2` islands inside holes) via BBox containment
 *     + multi-vertex ray-casting Point-in-Polygon.
 *  3. Strict hole policy:
 *     - On opaque white-background images (`!seg.hasTransparency && !opts.hasManualBrushErase`),
 *       keep 100% solid (`verifiedHolesMm = []`) — zero false eye/mouth/pattern holes.
 *     - When `seg.hasTransparency || opts.hasManualBrushErase`, accept a `depth = 1` loop as a
 *       verified die-cut hole ONLY if `areaMm2 >= minHoleAreaMm2` AND mean raw alpha across the
 *       net ring `Depth1Poly \ Union(Depth2Children)` is genuinely transparent (`netAlphaMean < 56`).
 *     - Preserve any `depth = 2` graphical island (`>= minOuterAreaMm2`) inside a verified hole
 *       as an independent `depth = 0` outer model rather than deleting or bridging across the hole.
 *  4. Corner-preserving zero-shrinkage Taubin (`lambda = 0.42, mu = -0.436`) smoothing and
 *     strict winding enforcement (`CW` `signedArea > 0` for outers, `CCW` `signedArea < 0` for holes).
 *
 * 100% pure browser/WebWorker/Node JS (zero Node built-ins, zero Buffer).
 */

import { clipper2CleanPolygonLoopMm } from '../clipper2GeometryEngine.js';

export function signedAreaMm2(pts) {
  if (!Array.isArray(pts) || pts.length < 3) return 0;
  let area2 = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    area2 += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  }
  return area2 * 0.5;
}

export function computePolyBboxMm(pts) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  if (Array.isArray(pts)) {
    for (let i = 0; i < pts.length; i++) {
      const x = pts[i][0];
      const y = pts[i][1];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

export function mergeBboxesMm(boxes) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (!b) continue;
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

/**
 * Exact ray-casting Point-in-Polygon check in 2D mm coordinates.
 */
export function pointInPolygonMm(pt, poly) {
  if (!pt || !Array.isArray(poly) || poly.length < 3) return false;
  const px = pt[0];
  const py = pt[1];
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersects =
      (yi > py) !== (yj > py) &&
      px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function ensureCwLoopMm(pts) {
  if (!Array.isArray(pts) || pts.length < 3) return pts;
  return signedAreaMm2(pts) >= 0 ? pts : [...pts].reverse();
}

export function ensureCcwLoopMm(pts) {
  if (!Array.isArray(pts) || pts.length < 3) return pts;
  return signedAreaMm2(pts) <= 0 ? pts : [...pts].reverse();
}

function pruneDenseLoopVerticesMm(pts, curveTolMm = 0.0025) {
  if (!Array.isArray(pts) || pts.length <= 24) return pts;
  const out = [pts[0]];
  const n = pts.length;
  for (let i = 1; i < n; i++) {
    const prev = out[out.length - 1];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const dx = next[0] - prev[0];
    const dy = next[1] - prev[1];
    const chord = Math.hypot(dx, dy);
    if (chord < 1e-6) continue;
    const perp = Math.abs((curr[0] - prev[0]) * dy - (curr[1] - prev[1]) * dx) / chord;
    // Exact collinear runs collapse freely; gentle curves stay < 0.72mm (< 0.80mm straightRunMinMm)
    const canDrop = perp <= 0.00035 || (perp <= curveTolMm && chord < 0.72);
    if (!canDrop) {
      out.push(curr);
    }
  }
  return out.length >= 8 ? out : pts;
}

/**
 * Sub-Pixel Linear-Interpolated Marching Squares on continuous scalar field `field[y*pw+x]`,
 * strictly masked to `targetLabel` in `labels` so adjacent components never fuse.
 */
export function traceSubPixelIsoLoopsMm(
  field,
  labels,
  targetLabel,
  iso,
  pw,
  ph,
  pad,
  sw,
  sh,
  pageWmm,
  pageHmm,
  bbox,
  minLoopAreaMm2 = 0.15
) {
  const x0 = Math.max(0, bbox.minX - 2);
  const y0 = Math.max(0, bbox.minY - 2);
  const x1 = Math.min(pw - 2, bbox.maxX + 2);
  const y1 = Math.min(ph - 2, bbox.maxY + 2);

  const valAt = (gx, gy) => {
    const idx = gy * pw + gx;
    const lbl = labels[idx];
    if (lbl === targetLabel) return Math.max(iso + 0.01, field[idx]);
    if (lbl === 0) return Math.min(iso - 0.01, field[idx]);
    return 0;
  };

  const interp = (vA, vB) => {
    const d = vB - vA;
    if (Math.abs(d) < 1e-6) return 0.5;
    return Math.max(0.03, Math.min(0.97, (iso - vA) / d));
  };

  const segments = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const v0 = valAt(x, y);
      const v1 = valAt(x + 1, y);
      const v2 = valAt(x + 1, y + 1);
      const v3 = valAt(x, y + 1);
      const b0 = v0 >= iso ? 1 : 0;
      const b1 = v1 >= iso ? 2 : 0;
      const b2 = v2 >= iso ? 4 : 0;
      const b3 = v3 >= iso ? 8 : 0;
      const code = b0 | b1 | b2 | b3;
      if (code === 0 || code === 15) continue;

      const top = [x + interp(v0, v1), y];
      const right = [x + 1, y + interp(v1, v2)];
      const bottom = [x + interp(v3, v2), y + 1];
      const left = [x, y + interp(v0, v3)];

      if (code === 5) {
        const avg = (v0 + v1 + v2 + v3) * 0.25;
        if (avg >= iso) segments.push([left, top], [right, bottom]);
        else segments.push([left, bottom], [top, right]);
      } else if (code === 10) {
        const avg = (v0 + v1 + v2 + v3) * 0.25;
        if (avg >= iso) segments.push([top, right], [bottom, left]);
        else segments.push([top, left], [bottom, right]);
      } else {
        switch (code) {
          case 1: segments.push([left, top]); break;
          case 2: segments.push([top, right]); break;
          case 3: segments.push([left, right]); break;
          case 4: segments.push([right, bottom]); break;
          case 6: segments.push([top, bottom]); break;
          case 7: segments.push([left, bottom]); break;
          case 8: segments.push([bottom, left]); break;
          case 9: segments.push([bottom, top]); break;
          case 11: segments.push([bottom, right]); break;
          case 12: segments.push([right, left]); break;
          case 13: segments.push([right, top]); break;
          case 14: segments.push([top, left]); break;
        }
      }
    }
  }

  if (segments.length < 3) return [];

  const ptKey = (p) => `${Math.round(p[0] * 256)},${Math.round(p[1] * 256)}`;
  const adj = new Map();
  for (let i = 0; i < segments.length; i++) {
    const [a, b] = segments[i];
    const ka = ptKey(a);
    const kb = ptKey(b);
    if (ka === kb) continue;
    if (!adj.has(ka)) adj.set(ka, []);
    if (!adj.has(kb)) adj.set(kb, []);
    adj.get(ka).push({ to: b, toKey: kb, segIdx: i });
    adj.get(kb).push({ to: a, toKey: ka, segIdx: i });
  }

  const used = new Uint8Array(segments.length);
  const loops = [];
  const mmPerPxX = pageWmm / sw;
  const mmPerPxY = pageHmm / sh;

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    const [startPt, nextPt] = segments[i];
    const startKey = ptKey(startPt);
    let curKey = ptKey(nextPt);
    if (startKey === curKey) continue;

    used[i] = 1;
    const rawPx = [startPt, nextPt];
    let guard = segments.length + 4;

    while (curKey !== startKey && guard-- > 0) {
      const list = adj.get(curKey);
      if (!list) break;
      let chosen = null;
      for (let e = 0; e < list.length; e++) {
        if (!used[list[e].segIdx]) {
          chosen = list[e];
          break;
        }
      }
      if (!chosen) break;
      used[chosen.segIdx] = 1;
      rawPx.push(chosen.to);
      curKey = chosen.toKey;
    }

    if (rawPx.length < 4) continue;
    if (curKey === startKey && rawPx.length > 3) rawPx.pop();

    const ptsMm = rawPx.map(([px, py]) => [
      (px - pad + 0.5) * mmPerPxX,
      (py - pad + 0.5) * mmPerPxY,
    ]);
    const sArea = signedAreaMm2(ptsMm);
    const absArea = Math.abs(sArea);
    if (absArea < minLoopAreaMm2) continue;

    loops.push({
      ptsMm,
      areaMm2: absArea,
      signedArea: sArea,
      bboxMm: computePolyBboxMm(ptsMm),
      compLabel: targetLabel,
    });
  }

  loops.sort((a, b) => b.areaMm2 - a.areaMm2);
  return loops;
}

/**
 * Potrace-inspired Zero-Curvature Staircase Regularizer:
 * Collapses diagonal raster pixel-staircase oscillations (`|d_i| <= pipeTolMm`) along genuinely straight runs
 * while strictly preserving curved arcs (whose signed deviations are one-sided sagitta rather than symmetric oscillation).
 */
export function regularizePotraceStaircaseMm(pts, mmPerPx = 0.25) {
  if (!Array.isArray(pts) || pts.length < 16 || !(mmPerPx > 0)) return pts;
  const n = pts.length;
  const pipeTolMm = Math.min(0.22, mmPerPx * 0.42);
  const maxMeanSagittaMm = Math.min(0.06, mmPerPx * 0.13);
  const minStraightLenMm = Math.max(1.2, mmPerPx * 4.5);

  const out = [];
  let i = 0;
  while (i < n) {
    const pStart = pts[i];
    let bestJ = -1;
    const maxLook = Math.min(n - 1, i + Math.min(96, Math.floor(n * 0.45)));

    for (let j = i + 4; j <= maxLook; j++) {
      const pEnd = pts[j];
      const dx = pEnd[0] - pStart[0];
      const dy = pEnd[1] - pStart[1];
      const chord = Math.hypot(dx, dy);
      if (chord < minStraightLenMm) continue;

      const invChord = 1 / chord;
      const ux = dx * invChord;
      const uy = dy * invChord;
      let maxAbsDev = 0;
      let signedSum = 0;
      let prevProj = -1e-6;
      let valid = true;

      for (let k = i + 1; k < j; k++) {
        const rx = pts[k][0] - pStart[0];
        const ry = pts[k][1] - pStart[1];
        const proj = rx * ux + ry * uy;
        // Must advance monotonically along chord (never fold back across a sharp tooth)
        if (proj + mmPerPx * 0.35 < prevProj || proj > chord + mmPerPx * 0.35) {
          valid = false;
          break;
        }
        prevProj = Math.max(prevProj, proj);
        const signedDev = rx * uy - ry * ux;
        const absDev = Math.abs(signedDev);
        if (absDev > pipeTolMm) {
          valid = false;
          break;
        }
        if (absDev > maxAbsDev) maxAbsDev = absDev;
        signedSum += signedDev;
      }

      if (!valid) {
        if (j > i + 10 && bestJ < 0) break;
        continue;
      }

      const count = j - i - 1;
      const meanSigned = Math.abs(signedSum / Math.max(1, count));
      // True straight edge has near-zero net signed sagitta (symmetric raster staircase), unlike a circular arc!
      if (meanSigned <= maxMeanSagittaMm) {
        bestJ = j;
      }
    }

    if (bestJ > i + 3) {
      out.push(pStart);
      // Keep 1 midpoint anchor along straightened run so Taubin boundary neighbors stay well-conditioned
      const midPt = [
        (pStart[0] + pts[bestJ][0]) * 0.5,
        (pStart[1] + pts[bestJ][1]) * 0.5,
      ];
      out.push(midPt);
      i = bestJ;
    } else {
      out.push(pts[i]);
      i++;
    }
  }

  return out.length >= 8 ? out : pts;
}

/**
 * Corner-Preserving Zero-Shrinkage Taubin (lambda = 0.45, mu = -0.468) Smoothing
 * with physical arc-length multi-step corner apex pinning (immune to 1-pixel raster jitter).
 */
export function cornerPreservingTaubinSmoothMm(
  pts,
  { passes = 4, lambda = 0.45, mu = -0.468, sharpCornerDeg = 46, mmPerPx = 0.2, multiScale = true } = {}
) {
  if (!Array.isArray(pts) || pts.length < 10) return pts;
  const n = pts.length;
  const cosCornerThresh = Math.cos((sharpCornerDeg * Math.PI) / 180);
  const targetArmMm = Math.max(0.42, (Number(mmPerPx) || 0.2) * 2.35);
  const maxStepSpan = Math.max(2, Math.min(10, Math.floor(n / 6)));

  const dots = new Float32Array(n).fill(1);
  for (let i = 0; i < n; i++) {
    const pCurr = pts[i];
    let backIdx = (i - 1 + n) % n;
    let accBack = 0;
    for (let s = 1; s <= maxStepSpan; s++) {
      const idx = (i - s + n) % n;
      const nxt = (i - s + 1 + n) % n;
      accBack += Math.hypot(pts[nxt][0] - pts[idx][0], pts[nxt][1] - pts[idx][1]);
      backIdx = idx;
      if (accBack >= targetArmMm) break;
    }

    let fwdIdx = (i + 1) % n;
    let accFwd = 0;
    for (let s = 1; s <= maxStepSpan; s++) {
      const idx = (i + s) % n;
      const prv = (i + s - 1 + n) % n;
      accFwd += Math.hypot(pts[idx][0] - pts[prv][0], pts[idx][1] - pts[prv][1]);
      fwdIdx = idx;
      if (accFwd >= targetArmMm) break;
    }

    const pPrev = pts[backIdx];
    const pNext = pts[fwdIdx];
    const v1x = pCurr[0] - pPrev[0];
    const v1y = pCurr[1] - pPrev[1];
    const v2x = pNext[0] - pCurr[0];
    const v2y = pNext[1] - pCurr[1];
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 < 1e-6 || l2 < 1e-6) continue;
    dots[i] = (v1x * v2x + v1y * v2y) / (l1 * l2);
  }

  const pinned = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const d = dots[i];
    if (d < cosCornerThresh) {
      if (
        d <= dots[(i - 1 + n) % n] &&
        d <= dots[(i + 1) % n] &&
        d <= dots[(i - 2 + n) % n] &&
        d <= dots[(i + 2) % n]
      ) {
        pinned[i] = 1;
      }
    }
  }

  let cur = pts.map(([x, y]) => [x, y]);
  const taubinStep = (arr, factor, stride = 1) => {
    const nxt = new Array(n);
    for (let i = 0; i < n; i++) {
      if (pinned[i]) {
        nxt[i] = arr[i];
        continue;
      }
      if (stride > 1) {
        let nearPin = false;
        for (let s = 1; s <= stride; s++) {
          if (pinned[(i - s + n) % n] || pinned[(i + s) % n]) {
            nearPin = true;
            break;
          }
        }
        if (nearPin) {
          nxt[i] = arr[i];
          continue;
        }
      }
      const p = arr[(i - stride + n) % n];
      const c = arr[i];
      const q = arr[(i + stride) % n];
      const avgX = (p[0] + q[0]) * 0.5;
      const avgY = (p[1] + q[1]) * 0.5;
      nxt[i] = [c[0] + factor * (avgX - c[0]), c[1] + factor * (avgY - c[1])];
    }
    return nxt;
  };

  // Multi-scale zero-shrinkage Taubin: 2 stride-3 passes dissolve 8-12px axial shelves on binary silhouettes,
  // followed by fine stride-1 passes for silky continuous curvature without rounding pinned sharp corners!
  if (multiScale && n >= 36 && passes >= 3) {
    for (let k = 0; k < 2; k++) {
      cur = taubinStep(cur, lambda, 3);
      cur = taubinStep(cur, mu, 3);
    }
  }
  for (let k = 0; k < passes; k++) {
    cur = taubinStep(cur, lambda, 1);
    cur = taubinStep(cur, mu, 1);
  }
  return cur;
}

function isBboxInsideMm(inner, outer, epsMm = 0.05) {
  return (
    inner.minX >= outer.minX - epsMm &&
    inner.maxX <= outer.maxX + epsMm &&
    inner.minY >= outer.minY - epsMm &&
    inner.maxY <= outer.maxY + epsMm
  );
}

function isLoopInsidePolygonMm(childPts, parentPts) {
  const n = childPts.length;
  if (n < 3) return false;
  const sampleCount = Math.min(5, n);
  let insideVotes = 0;
  for (let s = 0; s < sampleCount; s++) {
    const idx = Math.floor((s * n) / sampleCount);
    if (pointInPolygonMm(childPts[idx], parentPts)) {
      insideVotes++;
    }
  }
  return insideVotes * 2 > sampleCount;
}

/**
 * Build a true geometric Parent-Child Contour Hierarchy Tree:
 *  - `depth = 0`: outer loops (`primaryOuterMm` + `satelliteOutersMm`)
 *  - `depth = 1`: candidate interior holes directly inside a `depth = 0` outer loop
 *  - `depth = 2`: graphical islands inside a `depth = 1` hole (and deeper nesting recursively)
 */
export function buildContourHierarchyTree(rawLoops) {
  if (!Array.isArray(rawLoops) || rawLoops.length === 0) return { nodes: [], roots: [] };

  const sorted = [...rawLoops].sort((a, b) => b.areaMm2 - a.areaMm2);
  const nodes = sorted.map((lp, idx) => ({
    idx,
    ptsMm: lp.ptsMm,
    areaMm2: lp.areaMm2,
    bboxMm: lp.bboxMm || computePolyBboxMm(lp.ptsMm),
    compLabel: lp.compLabel ?? 0,
    parentIdx: -1,
    depth: 0,
    children: [],
  }));

  for (let i = 1; i < nodes.length; i++) {
    const child = nodes[i];
    let bestParent = -1;
    let bestParentArea = Infinity;

    for (let p = i - 1; p >= 0; p--) {
      const cand = nodes[p];
      if (cand.areaMm2 <= child.areaMm2) continue;
      if (cand.areaMm2 >= bestParentArea) continue;
      if (!isBboxInsideMm(child.bboxMm, cand.bboxMm, 0.05)) continue;
      if (isLoopInsidePolygonMm(child.ptsMm, cand.ptsMm)) {
        bestParent = p;
        bestParentArea = cand.areaMm2;
      }
    }

    if (bestParent >= 0) {
      child.parentIdx = bestParent;
      nodes[bestParent].children.push(child);
    }
  }

  const roots = [];
  for (let i = 0; i < nodes.length; i++) {
    const nd = nodes[i];
    if (nd.parentIdx < 0) {
      nd.depth = 0;
      roots.push(nd);
    } else {
      nd.depth = nodes[nd.parentIdx].depth + 1;
    }
  }

  return { nodes, roots };
}

/**
 * Sample mean raw alpha (0..255) across the net hole ring `Depth1Poly \ Union(Depth2Children + innerIslands)`.
 */
function computeNetHoleAlphaMean(holeNode, extraInnerIslands, prep, pageWmm, pageHmm) {
  const rgba = prep?.rgba;
  const sw = prep?.sw | 0;
  const sh = prep?.sh | 0;
  if (!rgba || sw <= 0 || sh <= 0) return 255;

  const mmPerPxX = pageWmm / sw;
  const mmPerPxY = pageHmm / sh;
  const hb = holeNode.bboxMm;

  const px0 = Math.max(0, Math.floor(hb.minX / mmPerPxX));
  const px1 = Math.min(sw - 1, Math.ceil(hb.maxX / mmPerPxX));
  const py0 = Math.max(0, Math.floor(hb.minY / mmPerPxY));
  const py1 = Math.min(sh - 1, Math.ceil(hb.maxY / mmPerPxY));
  if (px1 < px0 || py1 < py0) return 255;

  const excluded = [];
  for (let i = 0; i < holeNode.children.length; i++) {
    const ch = holeNode.children[i];
    excluded.push({ ptsMm: ch.ptsMm, bboxMm: ch.bboxMm });
  }
  if (Array.isArray(extraInnerIslands)) {
    for (let i = 0; i < extraInnerIslands.length; i++) {
      const isl = extraInnerIslands[i];
      if (isl.areaMm2 >= holeNode.areaMm2) continue;
      if (
        isl.bboxMm.maxX < hb.minX ||
        isl.bboxMm.minX > hb.maxX ||
        isl.bboxMm.maxY < hb.minY ||
        isl.bboxMm.minY > hb.maxY
      ) {
        continue;
      }
      excluded.push(isl);
    }
  }

  const isExcludedPt = (pt) => {
    for (let i = 0; i < excluded.length; i++) {
      const ex = excluded[i];
      const eb = ex.bboxMm;
      if (pt[0] < eb.minX || pt[0] > eb.maxX || pt[1] < eb.minY || pt[1] > eb.maxY) continue;
      if (pointInPolygonMm(pt, ex.ptsMm)) return true;
    }
    return false;
  };

  const sampleGrid = (stepX, stepY) => {
    let sum = 0;
    let cnt = 0;
    for (let py = py0; py <= py1; py += stepY) {
      const yMm = (py + 0.5) * mmPerPxY;
      const rowOffset = py * sw;
      for (let px = px0; px <= px1; px += stepX) {
        const xMm = (px + 0.5) * mmPerPxX;
        const pt = [xMm, yMm];
        if (!pointInPolygonMm(pt, holeNode.ptsMm)) continue;
        if (excluded.length > 0 && isExcludedPt(pt)) continue;
        sum += rgba[(rowOffset + px) * 4 + 3];
        cnt++;
      }
    }
    return { sum, cnt };
  };

  const spanX = px1 - px0 + 1;
  const spanY = py1 - py0 + 1;
  const stepX = Math.max(1, Math.floor(spanX / 28));
  const stepY = Math.max(1, Math.floor(spanY / 28));
  let res = sampleGrid(stepX, stepY);
  if (res.cnt === 0 && (stepX > 1 || stepY > 1)) {
    res = sampleGrid(1, 1);
  }
  return res.cnt > 0 ? res.sum / res.cnt : 255;
}

/**
 * Stage 4 Entry Point:
 * Extract smoothed 0mm base sticker models (`primaryOuterMm`, `satelliteOutersMm`, `verifiedHolesMm`)
 * with stable `groupId`s and full Parent-Child Contour Hierarchy verification.
 */
export function extractStickerGroupContours(seg, prep, groupRes, pageWmm, pageHmm, opts = {}) {
  const stickerGroups = groupRes?.stickerGroups || [];
  if (!seg || !prep || !groupRes || stickerGroups.length === 0 || !(pageWmm > 0) || !(pageHmm > 0)) {
    return [];
  }

  const {
    minAreaMm2 = 8.0,
    minHoleAreaMm2 = 4.0,
    detailMode = 'standard',
    smoothLevel = 1,
    cornerAngleDeg: customCornerAngleDeg = null,
    hasManualBrushErase = false,
  } = opts;

  const minOuterAreaMm2 = Math.max(1.0, Number(minAreaMm2) || 8.0);
  const effMinHoleAreaMm2 = Math.max(0.5, Number(minHoleAreaMm2) || 4.0);
  const isHighDetail = detailMode === 'high';
  const smoothPasses = Math.max(3, Math.min(8, (Number(smoothLevel) ?? 1) * 2 + (isHighDetail ? 2 : 4)));
  const rawCustomAngle = Number(customCornerAngleDeg);
  const normalizedCustomAngle =
    Number.isFinite(rawCustomAngle) && rawCustomAngle > 0
      ? rawCustomAngle > 90
        ? Math.max(18, Math.min(80, 180 - rawCustomAngle))
        : Math.max(15, Math.min(85, rawCustomAngle))
      : null;
  const cornerAngleDeg =
    normalizedCustomAngle !== null ? normalizedCustomAngle : isHighDetail ? 46 : 54;
  const allowInteriorHoles = Boolean(seg.hasTransparency || hasManualBrushErase);
  const mmPerPx = Math.max(pageWmm / Math.max(1, prep.sw), pageHmm / Math.max(1, prep.sh));
  const minLoopAreaMm2 = Math.min(0.2, minOuterAreaMm2 * 0.03);

  // First trace raw loops per stickerGroup and build each group's hierarchy tree
  const groupTrees = [];
  const allRootOutersForHoleMask = [];
  let maxAssignedGroupId = -1;

  for (let gIdx = 0; gIdx < stickerGroups.length; gIdx++) {
    const grp = stickerGroups[gIdx];
    const groupId = Number.isInteger(grp.groupId) ? grp.groupId : gIdx;
    if (groupId > maxAssignedGroupId) maxAssignedGroupId = groupId;

    const rawLoops = [];
    const comps = grp.comps || [];
    for (let cIdx = 0; cIdx < comps.length; cIdx++) {
      const comp = comps[cIdx];
      const traced = traceSubPixelIsoLoopsMm(
        seg.field,
        groupRes.labels,
        comp.label,
        seg.iso,
        seg.pw,
        seg.ph,
        seg.pad,
        prep.sw,
        prep.sh,
        pageWmm,
        pageHmm,
        comp,
        minLoopAreaMm2
      );
      for (let t = 0; t < traced.length; t++) {
        rawLoops.push(traced[t]);
      }
    }

    const tree = buildContourHierarchyTree(rawLoops);
    for (let r = 0; r < tree.roots.length; r++) {
      allRootOutersForHoleMask.push({
        ptsMm: tree.roots[r].ptsMm,
        bboxMm: tree.roots[r].bboxMm,
        areaMm2: tree.roots[r].areaMm2,
      });
    }
    groupTrees.push({ grp, groupId, tree });
  }

  const pruneTolMm = Math.min(0.005, mmPerPx * 0.055);
  const useMultiScaleTaubin = !groupRes.isPrintedDielineSheet;
  const smoothOuterCw = (pts) => {
    const sm = cornerPreservingTaubinSmoothMm(pts, {
      passes: smoothPasses,
      lambda: 0.45,
      mu: -0.468,
      sharpCornerDeg: cornerAngleDeg,
      mmPerPx,
      multiScale: useMultiScaleTaubin,
    });
    const pruned = ensureCwLoopMm(pruneDenseLoopVerticesMm(sm, pruneTolMm));
    return clipper2CleanPolygonLoopMm(pruned, false);
  };

  const smoothHoleCcw = (pts) => {
    const sm = cornerPreservingTaubinSmoothMm(pts, {
      passes: smoothPasses,
      lambda: 0.45,
      mu: -0.468,
      sharpCornerDeg: cornerAngleDeg,
      mmPerPx,
      multiScale: useMultiScaleTaubin,
    });
    const pruned = ensureCcwLoopMm(pruneDenseLoopVerticesMm(sm, pruneTolMm));
    return clipper2CleanPolygonLoopMm(pruned, true);
  };

  const detectedModels = [];
  const promotedIslandModels = [];

  // Process outer roots (and any promoted depth=2 graphical islands inside verified holes)
  const extractVerifiedHolesAndIslands = (outerNodes) => {
    const verifiedHolesMm = [];
    if (!allowInteriorHoles) {
      // User Decision #1: Opaque white-background images without manual brush erase stay 100% solid!
      return verifiedHolesMm;
    }

    for (let o = 0; o < outerNodes.length; o++) {
      const outerNode = outerNodes[o];
      for (let h = 0; h < outerNode.children.length; h++) {
        const holeNode = outerNode.children[h];
        if (holeNode.areaMm2 < effMinHoleAreaMm2) {
          continue;
        }
        const netAlphaMean = computeNetHoleAlphaMean(
          holeNode,
          allRootOutersForHoleMask,
          prep,
          pageWmm,
          pageHmm
        );
        if (netAlphaMean >= 56) {
          // Opaque or semi-opaque interior feature (white belly, eye, stained window) -> NOT a die-cut hole!
          continue;
        }

        const holeCcw = smoothHoleCcw(holeNode.ptsMm);
        if (holeCcw.length >= 3) {
          verifiedHolesMm.push(holeCcw);
        }

        // Preserve any depth=2 graphical island >= minOuterAreaMm2 inside this verified hole as a depth=0 model
        for (let c = 0; c < holeNode.children.length; c++) {
          const islandNode = holeNode.children[c];
          if (islandNode.areaMm2 >= minOuterAreaMm2) {
            maxAssignedGroupId++;
            const islandGroupId = maxAssignedGroupId;
            const islandOuterMm = smoothOuterCw(islandNode.ptsMm);
            const islandHolesMm = extractVerifiedHolesAndIslands([islandNode]);
            const islandBbox = computePolyBboxMm(islandOuterMm);
            const netArea = Math.max(
              0.1,
              Math.abs(signedAreaMm2(islandOuterMm)) -
                islandHolesMm.reduce((acc, hp) => acc + Math.abs(signedAreaMm2(hp)), 0)
            );
            promotedIslandModels.push({
              groupId: islandGroupId,
              primaryOuterMm: islandOuterMm,
              satelliteOutersMm: [],
              verifiedHolesMm: islandHolesMm,
              maxBridgeGapMm: 0,
              bboxMm: islandBbox,
              areaMm2: Math.round(netArea * 10000) / 10000,
              mmPerPx,
              promotedFromHoleIsland: true,
            });
          }
        }
      }
    }

    return verifiedHolesMm;
  };

  for (let i = 0; i < groupTrees.length; i++) {
    const { grp, groupId, tree } = groupTrees[i];
    if (tree.roots.length === 0) continue;

    // tree.roots are sorted descending by areaMm2: roots[0] is primaryOuterMm, roots[1..] are satelliteOutersMm
    const smoothedOuters = tree.roots
      .map((r) => smoothOuterCw(r.ptsMm))
      .filter((p) => Array.isArray(p) && p.length >= 3);
    if (smoothedOuters.length === 0) continue;

    const primaryOuterMm = smoothedOuters[0];
    const satelliteOutersMm = smoothedOuters.slice(1);
    const verifiedHolesMm = extractVerifiedHolesAndIslands(tree.roots);

    const outerBoxes = smoothedOuters.map((p) => computePolyBboxMm(p));
    const bboxMm = mergeBboxesMm(outerBoxes);
    const outerAreaSum = smoothedOuters.reduce((acc, p) => acc + Math.abs(signedAreaMm2(p)), 0);
    const holeAreaSum = verifiedHolesMm.reduce((acc, h) => acc + Math.abs(signedAreaMm2(h)), 0);
    const maxBridgeGapMm = Math.max(0, Number(grp.maxBridgeGapMm ?? grp.bridgeGapMm) || 0);

    detectedModels.push({
      groupId,
      primaryOuterMm,
      satelliteOutersMm,
      verifiedHolesMm,
      maxBridgeGapMm,
      bboxMm,
      areaMm2: Math.round(Math.max(0.05, outerAreaSum - holeAreaSum) * 10000) / 10000,
      mmPerPx,
    });
  }

  for (let p = 0; p < promotedIslandModels.length; p++) {
    detectedModels.push(promotedIslandModels[p]);
  }

  return detectedModels;
}
