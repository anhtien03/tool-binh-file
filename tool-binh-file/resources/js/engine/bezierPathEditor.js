/**
 * PrintKit Prepress — Illustrator-Style Direct Bézier Path Editor, Span Replacer,
 * Shape-Builder Boolean (`Thêm/Bớt vùng bế`), and Vector Curve Splitter (`Chia tem theo đường vẽ`).
 *
 * 100% pure JS — browser, WebWorker, and Node ESM compatible (zero Node-only built-ins or Buffer).
 */

import {
  clipper2BooleanContoursMm,
  clipper2GenerateBleedFromCutMm,
  clipper2ClampBleedsAgainstNeighborCutsMm,
  fitSchneiderBeziersMm,
  flattenContourToPointsMm,
} from './clipper2GeometryEngine.js';
import { validateContoursGeometry } from './bleedContourEngine.js';
import { signedAreaMm2, pointInPolygonMm, computePolyBboxMm } from './stickerPipeline/outerContourExtractor.js';

function r4(v) {
  return Math.round(v * 10000) / 10000;
}

function evalCubicPt(p0, c1, c2, p3, t) {
  const mt = 1 - t;
  return [
    mt ** 3 * p0[0] + 3 * mt ** 2 * t * c1[0] + 3 * mt * t ** 2 * c2[0] + t ** 3 * p3[0],
    mt ** 3 * p0[1] + 3 * mt ** 2 * t * c1[1] + 3 * mt * t ** 2 * c2[1] + t ** 3 * p3[1],
  ];
}

function splitCubicDeCasteljau(p0, c1, c2, p3, t) {
  const lerp = (a, b, u) => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
  const p01 = lerp(p0, c1, t);
  const p12 = lerp(c1, c2, t);
  const p23 = lerp(c2, p3, t);
  const p012 = lerp(p01, p12, t);
  const p123 = lerp(p12, p23, t);
  const mid = lerp(p012, p123, t);
  return {
    left: [p0, p01, p012, mid],
    right: [mid, p123, p23, p3],
    mid,
  };
}

function classifyNodeSmoothness(x, y, inX, inY, outX, outY) {
  const dIn = Math.hypot(inX - x, inY - y);
  const dOut = Math.hypot(outX - x, outY - y);
  if (dIn < 1e-3 || dOut < 1e-3) return 'corner';
  const ux1 = (x - inX) / dIn;
  const uy1 = (y - inY) / dIn;
  const ux2 = (outX - x) / dOut;
  const uy2 = (outY - y) / dOut;
  const dot = ux1 * ux2 + uy1 * uy2;
  return dot >= Math.cos((14 * Math.PI) / 180) ? 'smooth' : 'corner';
}

/**
 * Convert a closed Studio contour (`poly` + `poly.beziersMm`) into an explicit array of editable
 * Illustrator Bézier anchor nodes: `[{ x, y, inX, inY, outX, outY, nodeType: 'smooth' | 'corner' }]`.
 */
export function contourToBezierNodesMm(contour) {
  if (!Array.isArray(contour) || contour.length < 3) return [];
  const cmds = Array.isArray(contour.beziersMm) && contour.beziersMm.length >= 3 ? contour.beziersMm : null;

  if (!cmds || cmds[0]?.type !== 'M') {
    return contour.map(([x, y]) => ({
      x: r4(x),
      y: r4(y),
      inX: r4(x),
      inY: r4(y),
      outX: r4(x),
      outY: r4(y),
      nodeType: 'corner',
    }));
  }

  // Extract sequential cubic segments [from, c1, c2, to]
  const segs = [];
  let cur = cmds[0].to;
  for (let i = 1; i < cmds.length; i++) {
    const cmd = cmds[i];
    if (!cmd || !Array.isArray(cmd.to)) continue;
    if (cmd.type === 'L') {
      if (Math.hypot(cmd.to[0] - cur[0], cmd.to[1] - cur[1]) < 1e-5) continue;
      segs.push({ from: cur, c1: cur, c2: cmd.to, to: cmd.to, isLine: true });
      cur = cmd.to;
    } else if (cmd.type === 'C' && Array.isArray(cmd.c1) && Array.isArray(cmd.c2)) {
      segs.push({ from: cur, c1: cmd.c1, c2: cmd.c2, to: cmd.to, isLine: false });
      cur = cmd.to;
    }
  }
  if (segs.length === 0) return [];

  // Ensure ring closes onto segs[0].from
  const firstPt = segs[0].from;
  const lastPt = segs[segs.length - 1].to;
  if (Math.hypot(firstPt[0] - lastPt[0], firstPt[1] - lastPt[1]) > 1e-3) {
    segs.push({ from: lastPt, c1: lastPt, c2: firstPt, to: firstPt, isLine: true });
  }

  const m = segs.length;
  const nodes = new Array(m);
  for (let i = 0; i < m; i++) {
    const prevSeg = segs[(i - 1 + m) % m];
    const nextSeg = segs[i];
    const x = r4(nextSeg.from[0]);
    const y = r4(nextSeg.from[1]);
    const inX = r4(prevSeg.c2[0]);
    const inY = r4(prevSeg.c2[1]);
    const outX = r4(nextSeg.c1[0]);
    const outY = r4(nextSeg.c1[1]);
    nodes[i] = {
      x,
      y,
      inX,
      inY,
      outX,
      outY,
      nodeType: classifyNodeSmoothness(x, y, inX, inY, outX, outY),
    };
  }
  return nodes;
}

/**
 * Compile an array of editable Bézier anchor nodes back into a closed CW Studio contour
 * with exact `.beziersMm`, dense polygon ring, and preserved sticker metadata.
 */
export function bezierNodesToContourMm(nodes, baseContour = null) {
  if (!Array.isArray(nodes) || nodes.length < 3) return null;

  // Enforce CW outer winding in Y-down mm coords (`signedArea >= 0`)
  let workingNodes = nodes.map((nd) => ({ ...nd }));
  const coarseRing = workingNodes.map((nd) => [nd.x, nd.y]);
  if (signedAreaMm2(coarseRing) < 0) {
    workingNodes = workingNodes.reverse().map((nd) => ({
      x: nd.x,
      y: nd.y,
      inX: nd.outX,
      inY: nd.outY,
      outX: nd.inX,
      outY: nd.inY,
      nodeType: nd.nodeType,
    }));
  }

  const m = workingNodes.length;
  const first = workingNodes[0];
  const beziersMm = [{ type: 'M', to: [r4(first.x), r4(first.y)] }];
  const pts = [];

  for (let i = 0; i < m; i++) {
    const a = workingNodes[i];
    const b = workingNodes[(i + 1) % m];
    const p0 = [r4(a.x), r4(a.y)];
    const c1 = [r4(a.outX), r4(a.outY)];
    const c2 = [r4(b.inX), r4(b.inY)];
    const p3 = [r4(b.x), r4(b.y)];

    pts.push(p0);
    const isStraight =
      Math.hypot(c1[0] - p0[0], c1[1] - p0[1]) < 1e-4 &&
      Math.hypot(c2[0] - p3[0], c2[1] - p3[1]) < 1e-4;

    if (isStraight) {
      beziersMm.push({ type: 'L', to: p3 });
    } else {
      beziersMm.push({ type: 'C', c1, c2, to: p3 });
      const chord = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]);
      const steps = Math.max(4, Math.min(18, Math.ceil(chord / 0.65)));
      for (let s = 1; s < steps; s++) {
        const pt = evalCubicPt(p0, c1, c2, p3, s / steps);
        pts.push([r4(pt[0]), r4(pt[1])]);
      }
    }
  }

  pts.beziersMm = beziersMm;
  pts.closed = true;
  pts.winding = 'CW';
  pts.customApprovedCut = true;

  if (baseContour) {
    if (baseContour.compIdx !== undefined) pts.compIdx = baseContour.compIdx;
    if (baseContour.groupId !== undefined) pts.groupId = baseContour.groupId;
    if (baseContour.baseLoopsMm !== undefined) pts.baseLoopsMm = baseContour.baseLoopsMm;
    if (baseContour.baseHolesMm !== undefined) pts.baseHolesMm = baseContour.baseHolesMm;
    pts.holesMm = Array.isArray(baseContour.holesMm) ? baseContour.holesMm : [];
    pts.provenance = baseContour.provenance || 'PNG_ALPHA_CLIPPER2';
  } else {
    pts.holesMm = [];
    pts.provenance = 'MANUAL_BEZIER_APPROVED';
  }
  return pts;
}

/** Move anchor `nodeIdx` to `(newX, newY)`, translating both tangent handles with it. */
export function moveBezierAnchorMm(nodes, nodeIdx, newX, newY) {
  if (!Array.isArray(nodes) || nodeIdx < 0 || nodeIdx >= nodes.length) return nodes;
  const next = nodes.map((nd) => ({ ...nd }));
  const cur = next[nodeIdx];
  const dx = newX - cur.x;
  const dy = newY - cur.y;
  cur.x = r4(newX);
  cur.y = r4(newY);
  cur.inX = r4(cur.inX + dx);
  cur.inY = r4(cur.inY + dy);
  cur.outX = r4(cur.outX + dx);
  cur.outY = r4(cur.outY + dy);
  return next;
}

/** Move `in` or `out` control handle of `nodeIdx`; maintains collinear G1 tangent when `nodeType === 'smooth'`. */
export function moveBezierHandleMm(nodes, nodeIdx, which, newX, newY, { breakSymmetry = false } = {}) {
  if (!Array.isArray(nodes) || nodeIdx < 0 || nodeIdx >= nodes.length) return nodes;
  const next = nodes.map((nd) => ({ ...nd }));
  const cur = next[nodeIdx];
  if (breakSymmetry) cur.nodeType = 'corner';

  if (which === 'in') {
    cur.inX = r4(newX);
    cur.inY = r4(newY);
    if (cur.nodeType === 'smooth') {
      const vx = cur.x - cur.inX;
      const vy = cur.y - cur.inY;
      const lenIn = Math.hypot(vx, vy);
      const lenOut = Math.hypot(cur.outX - cur.x, cur.outY - cur.y);
      if (lenIn > 1e-4 && lenOut > 1e-4) {
        cur.outX = r4(cur.x + (vx / lenIn) * lenOut);
        cur.outY = r4(cur.y + (vy / lenIn) * lenOut);
      }
    }
  } else {
    cur.outX = r4(newX);
    cur.outY = r4(newY);
    if (cur.nodeType === 'smooth') {
      const vx = cur.x - cur.outX;
      const vy = cur.y - cur.outY;
      const lenOut = Math.hypot(vx, vy);
      const lenIn = Math.hypot(cur.inX - cur.x, cur.inY - cur.y);
      if (lenOut > 1e-4 && lenIn > 1e-4) {
        cur.inX = r4(cur.x + (vx / lenOut) * lenIn);
        cur.inY = r4(cur.y + (vy / lenOut) * lenIn);
      }
    }
  }
  return next;
}

/** Exact De Casteljau anchor insertion on segment `segIdx` at parameter `t ∈ (0.02, 0.98)` (0.0000mm shape shift). */
export function addBezierAnchorAtSegmentMm(nodes, segIdx, t = 0.5) {
  if (!Array.isArray(nodes) || nodes.length < 2) return nodes;
  const m = nodes.length;
  const idxA = ((segIdx % m) + m) % m;
  const idxB = (idxA + 1) % m;
  const u = Math.max(0.04, Math.min(0.96, Number(t) || 0.5));

  const next = nodes.map((nd) => ({ ...nd }));
  const a = next[idxA];
  const b = next[idxB];
  const sub = splitCubicDeCasteljau([a.x, a.y], [a.outX, a.outY], [b.inX, b.inY], [b.x, b.y], u);

  a.outX = r4(sub.left[1][0]);
  a.outY = r4(sub.left[1][1]);
  b.inX = r4(sub.right[2][0]);
  b.inY = r4(sub.right[2][1]);

  const inserted = {
    x: r4(sub.mid[0]),
    y: r4(sub.mid[1]),
    inX: r4(sub.left[2][0]),
    inY: r4(sub.left[2][1]),
    outX: r4(sub.right[1][0]),
    outY: r4(sub.right[1][1]),
    nodeType: 'smooth',
  };

  next.splice(idxA + 1, 0, inserted);
  return next;
}

/** Delete anchor `nodeIdx` (preserving at least 3 nodes for a valid closed path). */
export function deleteBezierAnchorMm(nodes, nodeIdx) {
  if (!Array.isArray(nodes) || nodes.length <= 3 || nodeIdx < 0 || nodeIdx >= nodes.length) {
    return nodes;
  }
  const m = nodes.length;
  const next = nodes.map((nd) => ({ ...nd }));
  const prevIdx = (nodeIdx - 1 + m) % m;
  const nextIdx = (nodeIdx + 1) % m;
  const pPrev = next[prevIdx];
  const pNext = next[nextIdx];

  // Gently scale facing handles by 1.2x to compensate for removed intermediate span
  pPrev.outX = r4(pPrev.x + (pPrev.outX - pPrev.x) * 1.2);
  pPrev.outY = r4(pPrev.y + (pPrev.outY - pPrev.y) * 1.2);
  pNext.inX = r4(pNext.x + (pNext.inX - pNext.x) * 1.2);
  pNext.inY = r4(pNext.y + (pNext.inY - pNext.y) * 1.2);

  next.splice(nodeIdx, 1);
  return next;
}

/** Convert anchor `nodeIdx` between `'corner'` (sharp cusp) and `'smooth'` (Catmull-Rom tangent handles). */
export function toggleBezierAnchorTypeMm(nodes, nodeIdx, forceType = null) {
  if (!Array.isArray(nodes) || nodes.length < 3 || nodeIdx < 0 || nodeIdx >= nodes.length) return nodes;
  const m = nodes.length;
  const next = nodes.map((nd) => ({ ...nd }));
  const cur = next[nodeIdx];
  const targetType = forceType || (cur.nodeType === 'smooth' ? 'corner' : 'smooth');

  if (targetType === 'corner') {
    cur.nodeType = 'corner';
    cur.inX = cur.x;
    cur.inY = cur.y;
    cur.outX = cur.x;
    cur.outY = cur.y;
  } else {
    const prev = next[(nodeIdx - 1 + m) % m];
    const nxt = next[(nodeIdx + 1) % m];
    const tx = nxt.x - prev.x;
    const ty = nxt.y - prev.y;
    const tLen = Math.hypot(tx, ty) || 1;
    const ux = tx / tLen;
    const uy = ty / tLen;
    const dPrev = Math.hypot(cur.x - prev.x, cur.y - prev.y);
    const dNext = Math.hypot(nxt.x - cur.x, nxt.y - cur.y);
    const hIn = Math.max(0.25, Math.min(dPrev * 0.34, 6.0));
    const hOut = Math.max(0.25, Math.min(dNext * 0.34, 6.0));
    cur.nodeType = 'smooth';
    cur.inX = r4(cur.x - ux * hIn);
    cur.inY = r4(cur.y - uy * hIn);
    cur.outX = r4(cur.x + ux * hOut);
    cur.outY = r4(cur.y + uy * hOut);
  }
  return next;
}

/**
 * Snap an arbitrary `(xMm, yMm)` point onto the nearest location `(segIdx, t, x, y, tangent)` on a node ring.
 */
export function projectPointOntoBezierNodesMm(nodes, xMm, yMm) {
  if (!Array.isArray(nodes) || nodes.length < 2) return null;
  const m = nodes.length;
  let best = null;
  const SAMPLES = 24;

  for (let i = 0; i < m; i++) {
    const a = nodes[i];
    const b = nodes[(i + 1) % m];
    const p0 = [a.x, a.y];
    const c1 = [a.outX, a.outY];
    const c2 = [b.inX, b.inY];
    const p3 = [b.x, b.y];
    for (let s = 0; s <= SAMPLES; s++) {
      const t = s / SAMPLES;
      const pt = evalCubicPt(p0, c1, c2, p3, t);
      const d = Math.hypot(pt[0] - xMm, pt[1] - yMm);
      if (!best || d < best.distMm) {
        const dt = 0.01;
        const pBefore = evalCubicPt(p0, c1, c2, p3, Math.max(0, t - dt));
        const pAfter = evalCubicPt(p0, c1, c2, p3, Math.min(1, t + dt));
        const vx = pAfter[0] - pBefore[0];
        const vy = pAfter[1] - pBefore[1];
        const vl = Math.hypot(vx, vy) || 1;
        best = {
          segIdx: i,
          t,
          x: r4(pt[0]),
          y: r4(pt[1]),
          distMm: d,
          tangent: [vx / vl, vy / vl],
        };
      }
    }
  }
  return best;
}

/**
 * Hit-test handles, anchor squares, and curve segments for interactive canvas mouse editing.
 */
export function hitTestBezierEditorMm(nodes, xMm, yMm, hitRadiusMm = 1.2, selectedNodeIdx = null) {
  if (!Array.isArray(nodes) || nodes.length === 0) return null;

  // 1. Check handles of selected node (or all visible handles) first so handle dragging never conflicts with anchor
  const indicesToCheckHandles =
    selectedNodeIdx !== null && selectedNodeIdx >= 0 && selectedNodeIdx < nodes.length
      ? [selectedNodeIdx]
      : nodes.map((_, idx) => idx);

  for (const idx of indicesToCheckHandles) {
    const nd = nodes[idx];
    if (Math.hypot(nd.inX - nd.x, nd.inY - nd.y) > 0.08) {
      const dIn = Math.hypot(nd.inX - xMm, nd.inY - yMm);
      if (dIn <= hitRadiusMm * 1.1) {
        return { kind: 'handle', nodeIdx: idx, which: 'in', distMm: dIn };
      }
    }
    if (Math.hypot(nd.outX - nd.x, nd.outY - nd.y) > 0.08) {
      const dOut = Math.hypot(nd.outX - xMm, nd.outY - yMm);
      if (dOut <= hitRadiusMm * 1.1) {
        return { kind: 'handle', nodeIdx: idx, which: 'out', distMm: dOut };
      }
    }
  }

  // 2. Check anchor points
  let bestAnchor = null;
  for (let i = 0; i < nodes.length; i++) {
    const d = Math.hypot(nodes[i].x - xMm, nodes[i].y - yMm);
    if (d <= hitRadiusMm * 1.15 && (!bestAnchor || d < bestAnchor.distMm)) {
      bestAnchor = { kind: 'anchor', nodeIdx: i, distMm: d };
    }
  }
  if (bestAnchor) return bestAnchor;

  // 3. Check curve segment projection
  const proj = projectPointOntoBezierNodesMm(nodes, xMm, yMm);
  if (proj && proj.distMm <= hitRadiusMm * 1.35) {
    return { kind: 'segment', ...proj };
  }
  return null;
}

function estimateSegmentArcLength(a, b) {
  const p0 = [a.x, a.y], c1 = [a.outX, a.outY], c2 = [b.inX, b.inY], p3 = [b.x, b.y];
  let len = 0;
  let prev = p0;
  for (let s = 1; s <= 10; s++) {
    const cur = evalCubicPt(p0, c1, c2, p3, s / 10);
    len += Math.hypot(cur[0] - prev[0], cur[1] - prev[1]);
    prev = cur;
  }
  return len;
}

function insertPickAsExactAnchor(nodes, pick) {
  const proj = projectPointOntoBezierNodesMm(nodes, pick[0], pick[1]);
  if (!proj) return { nodes, anchorIdx: 0 };
  const m = nodes.length;
  if (proj.t <= 0.03) return { nodes: nodes.map((n) => ({ ...n })), anchorIdx: proj.segIdx };
  if (proj.t >= 0.97) return { nodes: nodes.map((n) => ({ ...n })), anchorIdx: (proj.segIdx + 1) % m };
  const subdivided = addBezierAnchorAtSegmentMm(nodes, proj.segIdx, proj.t);
  return { nodes: subdivided, anchorIdx: proj.segIdx + 1 };
}

/**
 * Preview which span between two picked points `pointAMm` and `pointBMm` on `contour` will be replaced
 * (and which span will be retained untouched).
 */
export function previewContourSpanSelectionMm(contour, pointAMm, pointBMm, { preferLongerSpan = false } = {}) {
  const baseNodes = contourToBezierNodesMm(contour);
  if (baseNodes.length < 3 || !Array.isArray(pointAMm) || !Array.isArray(pointBMm)) return null;

  const insA = insertPickAsExactAnchor(baseNodes, pointAMm);
  const ptA = [insA.nodes[insA.anchorIdx].x, insA.nodes[insA.anchorIdx].y];
  const insB = insertPickAsExactAnchor(insA.nodes, pointBMm);

  // Locate exact indices of ptA and ptB in insB.nodes
  let idxA = 0;
  let bestDA = Infinity;
  for (let i = 0; i < insB.nodes.length; i++) {
    const d = Math.hypot(insB.nodes[i].x - ptA[0], insB.nodes[i].y - ptA[1]);
    if (d < bestDA) {
      bestDA = d;
      idxA = i;
    }
  }
  const idxB = insB.anchorIdx;
  if (idxA === idxB) return null;

  const nodes = insB.nodes;
  const m = nodes.length;

  // Measure CW arc length A -> B vs CW arc length B -> A
  let lenAB = 0;
  const spanPtsAB = [[nodes[idxA].x, nodes[idxA].y]];
  for (let cur = idxA; cur !== idxB; cur = (cur + 1) % m) {
    const nxt = (cur + 1) % m;
    lenAB += estimateSegmentArcLength(nodes[cur], nodes[nxt]);
    for (let s = 1; s <= 8; s++) {
      spanPtsAB.push(
        evalCubicPt(
          [nodes[cur].x, nodes[cur].y],
          [nodes[cur].outX, nodes[cur].outY],
          [nodes[nxt].inX, nodes[nxt].inY],
          [nodes[nxt].x, nodes[nxt].y],
          s / 8
        )
      );
    }
  }

  let lenBA = 0;
  const spanPtsBA = [[nodes[idxB].x, nodes[idxB].y]];
  for (let cur = idxB; cur !== idxA; cur = (cur + 1) % m) {
    const nxt = (cur + 1) % m;
    lenBA += estimateSegmentArcLength(nodes[cur], nodes[nxt]);
    for (let s = 1; s <= 8; s++) {
      spanPtsBA.push(
        evalCubicPt(
          [nodes[cur].x, nodes[cur].y],
          [nodes[cur].outX, nodes[cur].outY],
          [nodes[nxt].inX, nodes[nxt].inY],
          [nodes[nxt].x, nodes[nxt].y],
          s / 8
        )
      );
    }
  }

  const replaceAB = preferLongerSpan ? lenAB >= lenBA : lenAB <= lenBA;
  return {
    nodes,
    idxA,
    idxB,
    replaceAB,
    pointASnapped: [nodes[idxA].x, nodes[idxA].y],
    pointBSnapped: [nodes[idxB].x, nodes[idxB].y],
    replacedSpanPolylineMm: replaceAB ? spanPtsAB : spanPtsBA,
    retainedSpanPolylineMm: replaceAB ? spanPtsBA : spanPtsAB,
    replacedLengthMm: r4(replaceAB ? lenAB : lenBA),
    retainedLengthMm: r4(replaceAB ? lenBA : lenAB),
  };
}

/**
 * Priority Tool — "Thay đoạn viền":
 * Replaces ONLY the selected span between `pointAMm` and `pointBMm` on `contour` with a newly drawn
 * curve `drawnPtsMm`, snapping both endpoints and matching G1 tangents smoothly into the retained path!
 */
export function replaceContourSpanWithCurveMm(
  contour,
  pointAMm,
  pointBMm,
  drawnPtsMm,
  {
    preferLongerSpan = false,
    smoothTangentJoin = true,
    maxErrorMm = 0.038,
  } = {}
) {
  const spanInfo = previewContourSpanSelectionMm(contour, pointAMm, pointBMm, { preferLongerSpan });
  if (!spanInfo || !Array.isArray(drawnPtsMm) || drawnPtsMm.length < 2) return null;

  const { nodes, idxA, idxB, replaceAB } = spanInfo;
  const m = nodes.length;
  // Walk CW along the RETAINED span from `keepStartIdx` to `keepEndIdx`, then bridge `keepEndIdx -> keepStartIdx` with the new curve!
  const keepStartIdx = replaceAB ? idxB : idxA;
  const keepEndIdx = replaceAB ? idxA : idxB;

  const retainedNodes = [];
  for (let cur = keepStartIdx; ; cur = (cur + 1) % m) {
    retainedNodes.push({ ...nodes[cur] });
    if (cur === keepEndIdx) break;
  }
  if (retainedNodes.length < 2) return null;

  const startBridgeAnchor = retainedNodes[retainedNodes.length - 1]; // where new curve begins (CW)
  const endBridgeAnchor = retainedNodes[0]; // where new curve ends (CW)

  // Orient drawnPtsMm from startBridgeAnchor -> endBridgeAnchor and snap endpoints tightly
  const firstDrawn = drawnPtsMm[0];
  const lastDrawn = drawnPtsMm[drawnPtsMm.length - 1];
  const dDirect =
    Math.hypot(firstDrawn[0] - startBridgeAnchor.x, firstDrawn[1] - startBridgeAnchor.y) +
    Math.hypot(lastDrawn[0] - endBridgeAnchor.x, lastDrawn[1] - endBridgeAnchor.y);
  const dReversed =
    Math.hypot(lastDrawn[0] - startBridgeAnchor.x, lastDrawn[1] - startBridgeAnchor.y) +
    Math.hypot(firstDrawn[0] - endBridgeAnchor.x, firstDrawn[1] - endBridgeAnchor.y);

  const ordered = (dReversed < dDirect ? [...drawnPtsMm].reverse() : [...drawnPtsMm]).map(([x, y]) => [x, y]);
  ordered[0] = [startBridgeAnchor.x, startBridgeAnchor.y];
  ordered[ordered.length - 1] = [endBridgeAnchor.x, endBridgeAnchor.y];

  // Deduplicate ultra-close polyline samples
  const cleanCurve = [ordered[0]];
  for (let i = 1; i < ordered.length - 1; i++) {
    const prev = cleanCurve[cleanCurve.length - 1];
    if (Math.hypot(ordered[i][0] - prev[0], ordered[i][1] - prev[1]) >= 0.18) {
      cleanCurve.push(ordered[i]);
    }
  }
  cleanCurve.push(ordered[ordered.length - 1]);

  // Incoming tangent at `startBridgeAnchor` (from retained path) & outgoing tangent at `endBridgeAnchor` (into retained path)
  const computeIncomingDir = () => {
    const dx = startBridgeAnchor.x - startBridgeAnchor.inX;
    const dy = startBridgeAnchor.y - startBridgeAnchor.inY;
    const dl = Math.hypot(dx, dy);
    if (dl > 0.04) return [dx / dl, dy / dl];
    const prevNd = retainedNodes[retainedNodes.length - 2];
    const cx = startBridgeAnchor.x - prevNd.x;
    const cy = startBridgeAnchor.y - prevNd.y;
    const cl = Math.hypot(cx, cy) || 1;
    return [cx / cl, cy / cl];
  };
  const computeOutgoingDir = () => {
    const dx = endBridgeAnchor.outX - endBridgeAnchor.x;
    const dy = endBridgeAnchor.outY - endBridgeAnchor.y;
    const dl = Math.hypot(dx, dy);
    if (dl > 0.04) return [dx / dl, dy / dl];
    const nextNd = retainedNodes[1];
    const cx = nextNd.x - endBridgeAnchor.x;
    const cy = nextNd.y - endBridgeAnchor.y;
    const cl = Math.hypot(cx, cy) || 1;
    return [cx / cl, cy / cl];
  };

  if (cleanCurve.length === 2) {
    // 2-point bridge: smooth G1 tangent cubic arc (when smoothTangentJoin) or clean straight segment
    const chord = Math.hypot(
      endBridgeAnchor.x - startBridgeAnchor.x,
      endBridgeAnchor.y - startBridgeAnchor.y
    );
    if (smoothTangentJoin && chord > 0.25) {
      const [ux1, uy1] = computeIncomingDir();
      const [ux2, uy2] = computeOutgoingDir();
      const hLen = Math.min(chord * 0.36, 8.0);
      startBridgeAnchor.outX = r4(startBridgeAnchor.x + ux1 * hLen);
      startBridgeAnchor.outY = r4(startBridgeAnchor.y + uy1 * hLen);
      startBridgeAnchor.nodeType = 'smooth';
      endBridgeAnchor.inX = r4(endBridgeAnchor.x - ux2 * hLen);
      endBridgeAnchor.inY = r4(endBridgeAnchor.y - uy2 * hLen);
      endBridgeAnchor.nodeType = 'smooth';
    } else {
      startBridgeAnchor.outX = startBridgeAnchor.x;
      startBridgeAnchor.outY = startBridgeAnchor.y;
      endBridgeAnchor.inX = endBridgeAnchor.x;
      endBridgeAnchor.inY = endBridgeAnchor.y;
    }
    return bezierNodesToContourMm(retainedNodes, contour);
  }

  // Multi-point drawn curve -> Light Chaikin denoise on interior points + open Catmull-Rom / Schneider cubic chain
  let smoothed = cleanCurve;
  if (smoothed.length >= 5) {
    const pass = [smoothed[0]];
    for (let i = 1; i < smoothed.length - 1; i++) {
      pass.push([
        smoothed[i - 1][0] * 0.2 + smoothed[i][0] * 0.6 + smoothed[i + 1][0] * 0.2,
        smoothed[i - 1][1] * 0.2 + smoothed[i][1] * 0.6 + smoothed[i + 1][1] * 0.2,
      ]);
    }
    pass.push(smoothed[smoothed.length - 1]);
    smoothed = pass;
  }

  // Downsample interior anchors to clean Illustrator spacing (~1.8mm or maxErrorMm corridor)
  const anchorPts = [smoothed[0]];
  const stepMin = Math.max(1.2, maxErrorMm * 32);
  for (let i = 1; i < smoothed.length - 1; i++) {
    const prev = anchorPts[anchorPts.length - 1];
    const distPrev = Math.hypot(smoothed[i][0] - prev[0], smoothed[i][1] - prev[1]);
    const distEnd = Math.hypot(
      smoothed[smoothed.length - 1][0] - smoothed[i][0],
      smoothed[smoothed.length - 1][1] - smoothed[i][1]
    );
    if (distPrev >= stepMin && distEnd >= stepMin * 0.65) {
      anchorPts.push(smoothed[i]);
    }
  }
  if (anchorPts.length === 1 && smoothed.length >= 3) {
    anchorPts.push(smoothed[smoothed.length >> 1]);
  }
  anchorPts.push(smoothed[smoothed.length - 1]);

  const [inDirX, inDirY] = computeIncomingDir();
  const [outDirX, outDirY] = computeOutgoingDir();
  const k = anchorPts.length;

  // Tangent unit vector at each anchor of the new span
  const tangents = new Array(k);
  for (let i = 0; i < k; i++) {
    if (i === 0) {
      const cx = anchorPts[1][0] - anchorPts[0][0];
      const cy = anchorPts[1][1] - anchorPts[0][1];
      const cl = Math.hypot(cx, cy) || 1;
      if (smoothTangentJoin && (inDirX * (cx / cl) + inDirY * (cy / cl)) > -0.25) {
        const bx = inDirX * 0.72 + (cx / cl) * 0.28;
        const by = inDirY * 0.72 + (cy / cl) * 0.28;
        const bl = Math.hypot(bx, by) || 1;
        tangents[i] = [bx / bl, by / bl];
      } else {
        tangents[i] = [cx / cl, cy / cl];
      }
    } else if (i === k - 1) {
      const cx = anchorPts[k - 1][0] - anchorPts[k - 2][0];
      const cy = anchorPts[k - 1][1] - anchorPts[k - 2][1];
      const cl = Math.hypot(cx, cy) || 1;
      if (smoothTangentJoin && (outDirX * (cx / cl) + outDirY * (cy / cl)) > -0.25) {
        const bx = outDirX * 0.72 + (cx / cl) * 0.28;
        const by = outDirY * 0.72 + (cy / cl) * 0.28;
        const bl = Math.hypot(bx, by) || 1;
        tangents[i] = [bx / bl, by / bl];
      } else {
        tangents[i] = [cx / cl, cy / cl];
      }
    } else {
      const tx = anchorPts[i + 1][0] - anchorPts[i - 1][0];
      const ty = anchorPts[i + 1][1] - anchorPts[i - 1][1];
      const tl = Math.hypot(tx, ty) || 1;
      tangents[i] = [tx / tl, ty / tl];
    }
  }

  const dFirst = Math.hypot(anchorPts[1][0] - anchorPts[0][0], anchorPts[1][1] - anchorPts[0][1]);
  startBridgeAnchor.outX = r4(startBridgeAnchor.x + tangents[0][0] * (dFirst * 0.34));
  startBridgeAnchor.outY = r4(startBridgeAnchor.y + tangents[0][1] * (dFirst * 0.34));
  startBridgeAnchor.nodeType = smoothTangentJoin ? 'smooth' : 'corner';

  const interiorNewNodes = [];
  for (let i = 1; i < k - 1; i++) {
    const dPrev = Math.hypot(anchorPts[i][0] - anchorPts[i - 1][0], anchorPts[i][1] - anchorPts[i - 1][1]);
    const dNext = Math.hypot(anchorPts[i + 1][0] - anchorPts[i][0], anchorPts[i + 1][1] - anchorPts[i][1]);
    const pt = anchorPts[i];
    const tVec = tangents[i];
    interiorNewNodes.push({
      x: r4(pt[0]),
      y: r4(pt[1]),
      inX: r4(pt[0] - tVec[0] * (dPrev * 0.34)),
      inY: r4(pt[1] - tVec[1] * (dPrev * 0.34)),
      outX: r4(pt[0] + tVec[0] * (dNext * 0.34)),
      outY: r4(pt[1] + tVec[1] * (dNext * 0.34)),
      nodeType: 'smooth',
    });
  }

  const dLast = Math.hypot(
    anchorPts[k - 1][0] - anchorPts[k - 2][0],
    anchorPts[k - 1][1] - anchorPts[k - 2][1]
  );
  endBridgeAnchor.inX = r4(endBridgeAnchor.x - tangents[k - 1][0] * (dLast * 0.34));
  endBridgeAnchor.inY = r4(endBridgeAnchor.y - tangents[k - 1][1] * (dLast * 0.34));
  endBridgeAnchor.nodeType = smoothTangentJoin ? 'smooth' : 'corner';

  const combinedNodes = [...retainedNodes, ...interiorNewNodes];
  return bezierNodesToContourMm(combinedNodes, contour);
}

/**
 * Shape Builder / Pathfinder Boolean ("Thêm vùng bế" / "Bớt vùng bế"):
 * Unions (`mode = 'add'`) or Subtracts (`mode = 'subtract'`) a user-drawn closed region `regionPtsMm`
 * directly against a target contour (or whichever contour on the sheet intersects `regionPtsMm`).
 */
export function applyBooleanRegionToContoursMm(
  contoursMm,
  regionPtsMm,
  {
    mode = 'add',
    targetStickerIdx = null,
    bleedOffsetMm = 2.0,
    totalWidthMm = 210,
    totalHeightMm = 297,
    minPieceAreaMm2 = 1.0,
  } = {}
) {
  if (!Array.isArray(contoursMm) || contoursMm.length === 0 || !Array.isArray(regionPtsMm) || regionPtsMm.length < 3) {
    return { ok: false, reason: 'Vùng vẽ chưa đủ 3 điểm để tạo hình khép kín.', contours: contoursMm };
  }
  if (Math.abs(signedAreaMm2(regionPtsMm)) < 0.08) {
    return { ok: false, reason: 'Vùng vẽ quá nhỏ (< 0.08 mm²).', contours: contoursMm };
  }

  const regBox = computePolyBboxMm(regionPtsMm);
  let targetIndices = [];
  if (targetStickerIdx !== null && targetStickerIdx >= 0 && targetStickerIdx < contoursMm.length) {
    targetIndices = [targetStickerIdx];
  } else {
    for (let i = 0; i < contoursMm.length; i++) {
      const c = contoursMm[i];
      if (!Array.isArray(c) || c.length < 3) continue;
      const b = computePolyBboxMm(c);
      if (!(b.maxX < regBox.minX || regBox.maxX < b.minX || b.maxY < regBox.minY || regBox.maxY < b.minY)) {
        const inter = clipper2BooleanContoursMm(c, regionPtsMm, 'intersect', { minAreaMm2: 0.02 });
        if (inter.length > 0) targetIndices.push(i);
      }
    }
    if (targetIndices.length === 0 && mode === 'add') {
      // Find nearest contour to attach added region
      let bestIdx = 0, bestD = Infinity;
      const rcx = (regBox.minX + regBox.maxX) * 0.5;
      const rcy = (regBox.minY + regBox.maxY) * 0.5;
      for (let i = 0; i < contoursMm.length; i++) {
        const b = computePolyBboxMm(contoursMm[i]);
        const d = Math.hypot((b.minX + b.maxX) * 0.5 - rcx, (b.minY + b.maxY) * 0.5 - rcy);
        if (d < bestD) { bestD = d; bestIdx = i; }
      }
      targetIndices = [bestIdx];
    }
  }

  if (targetIndices.length === 0) {
    return { ok: false, reason: 'Vùng vẽ chưa chạm vào đường bế nào.', contours: contoursMm };
  }

  let maxCompIdx = contoursMm.reduce(
    (mx, p, idx) => Math.max(mx, Number.isFinite(p?.compIdx) ? p.compIdx : idx),
    contoursMm.length
  );

  const nextContours = [];
  let changed = false;

  for (let i = 0; i < contoursMm.length; i++) {
    const orig = contoursMm[i];
    if (!targetIndices.includes(i)) {
      nextContours.push(orig);
      continue;
    }

    const op = mode === 'subtract' ? 'difference' : 'union';
    const pieces = clipper2BooleanContoursMm(orig, regionPtsMm, op, {
      minAreaMm2: minPieceAreaMm2,
      illustratorLowNode: true,
    });

    if (pieces.length === 0) {
      return {
        ok: false,
        reason: 'Phép trừ vùng làm xoá mất toàn bộ tem — hãy khoanh vùng nhỏ hơn.',
        contours: contoursMm,
      };
    }

    changed = true;
    pieces.forEach((piece, pIdx) => {
      piece.compIdx = pIdx === 0 && orig.compIdx !== undefined ? orig.compIdx : ++maxCompIdx;
      piece.groupId = piece.compIdx;
      piece.provenance = orig.provenance || 'PNG_ALPHA_CLIPPER2';
      piece.customApprovedCut = true;
      piece.closed = true;
      piece.winding = 'CW';
      if (mode === 'subtract' && Array.isArray(orig.baseLoopsMm) && orig.baseLoopsMm.length > 0) {
        const clippedBase = clipper2BooleanContoursMm(orig.baseLoopsMm, regionPtsMm, 'difference', {
          minAreaMm2: 0.05,
        });
        piece.baseLoopsMm = clippedBase.length > 0 ? clippedBase : [piece];
      } else {
        piece.baseLoopsMm = orig.baseLoopsMm || [piece];
      }
      piece.baseHolesMm = orig.baseHolesMm || [];
      nextContours.push(piece);
    });
  }

  if (!changed) return { ok: false, reason: 'Đường bế không thay đổi.', contours: contoursMm };

  const rebuilt = rebuildBleedsAndValidationForContours(nextContours, {
    bleedOffsetMm,
    totalWidthMm,
    totalHeightMm,
    clampNeighborBleeds: contoursMm.length > 1,
    sourceMetaFrom: contoursMm,
  });
  return { ok: true, contours: rebuilt, modifiedIndices: targetIndices };
}

function buildThinVectorKnifeRibbonMm(curvePtsMm, halfThicknessMm = 0.004) {
  if (!Array.isArray(curvePtsMm) || curvePtsMm.length < 2) return null;
  const clean = [curvePtsMm[0]];
  for (let i = 1; i < curvePtsMm.length; i++) {
    const prev = clean[clean.length - 1];
    if (Math.hypot(curvePtsMm[i][0] - prev[0], curvePtsMm[i][1] - prev[1]) >= 0.05) {
      clean.push(curvePtsMm[i]);
    }
  }
  if (clean.length < 2) return null;

  const leftSide = [];
  const rightSide = [];
  for (let i = 0; i < clean.length; i++) {
    const pPrev = clean[Math.max(0, i - 1)];
    const pNext = clean[Math.min(clean.length - 1, i + 1)];
    const tx = pNext[0] - pPrev[0];
    const ty = pNext[1] - pPrev[1];
    const tl = Math.hypot(tx, ty) || 1;
    const nx = -ty / tl;
    const ny = tx / tl;
    leftSide.push([clean[i][0] + nx * halfThicknessMm, clean[i][1] + ny * halfThicknessMm]);
    rightSide.push([clean[i][0] - nx * halfThicknessMm, clean[i][1] - ny * halfThicknessMm]);
  }
  return [...leftSide, ...rightSide.reverse()];
}

/**
 * Step 4 — "Chia tem theo đường vẽ" (Vector Line / Curve Split with Live Preview & Pinpointed Diagnostics):
 * Uses the exact drawn line or curve `splitCurvePtsMm` as a vector cutting boundary to divide an
 * intersected CUT contour into 2+ closed vector paths!
 *
 * If the drawn line does not completely cross the contour, or creates a sliver smaller than `minPieceAreaMm2`,
 * returns `ok: false` with exact `diagnosticPointsMm` and human-friendly guidance!
 */
export function splitContoursByVectorCurveMm(
  contoursMm,
  splitCurvePtsMm,
  {
    minPieceAreaMm2 = 3.0,
    bleedOffsetMm = 2.0,
    totalWidthMm = 210,
    totalHeightMm = 297,
    clampNeighborBleeds = false,
  } = {}
) {
  if (!Array.isArray(contoursMm) || contoursMm.length === 0) {
    const msg = 'Chưa có đường bế nào để chia.';
    return { ok: false, code: 'NO_CONTOURS', message: msg, reason: msg, contours: contoursMm };
  }
  if (!Array.isArray(splitCurvePtsMm) || splitCurvePtsMm.length < 2) {
    const msg = 'Hãy kéo một đường thẳng hoặc đường cong xuyên qua tem cần chia.';
    return { ok: false, code: 'SHORT_LINE', message: msg, reason: msg, contours: contoursMm };
  }

  const pStart = splitCurvePtsMm[0];
  const pEnd = splitCurvePtsMm[splitCurvePtsMm.length - 1];
  if (Math.hypot(pEnd[0] - pStart[0], pEnd[1] - pStart[1]) < 0.4 && splitCurvePtsMm.length < 4) {
    const msg = 'Đường vẽ quá ngắn — hãy kéo xuyên qua cả hai bờ đường bế.';
    return { ok: false, code: 'SHORT_LINE', message: msg, reason: msg, contours: contoursMm };
  }

  // Extend endpoints by 0.12mm ONLY when already outside the polygon so near-boundary clicks cross cleanly,
  // while interior endpoints stay inside so non-crossing lines are accurately caught!
  const extendIfOutside = (pts, poly) => {
    const out = pts.map(([x, y]) => [x, y]);
    if (!pointInPolygonMm(out[0], poly)) {
      const dx = out[0][0] - out[1][0];
      const dy = out[0][1] - out[1][1];
      const dl = Math.hypot(dx, dy) || 1;
      out[0] = [out[0][0] + (dx / dl) * 0.15, out[0][1] + (dy / dl) * 0.15];
    }
    const last = out.length - 1;
    if (!pointInPolygonMm(out[last], poly)) {
      const dx = out[last][0] - out[last - 1][0];
      const dy = out[last][1] - out[last - 1][1];
      const dl = Math.hypot(dx, dy) || 1;
      out[last] = [out[last][0] + (dx / dl) * 0.15, out[last][1] + (dy / dl) * 0.15];
    }
    return out;
  };

  const curveBox = computePolyBboxMm(splitCurvePtsMm);
  let maxCompIdx = contoursMm.reduce(
    (mx, p, idx) => Math.max(mx, Number.isFinite(p?.compIdx) ? p.compIdx : idx),
    contoursMm.length
  );

  const nextContours = [];
  const previewPieces = [];
  const splitTargetIndices = [];
  let didSplit = false;
  let lastDiagnostic = null;

  for (let i = 0; i < contoursMm.length; i++) {
    const poly = contoursMm[i];
    if (!Array.isArray(poly) || poly.length < 3) {
      nextContours.push(poly);
      continue;
    }
    const pb = computePolyBboxMm(poly);
    if (pb.maxX < curveBox.minX - 0.2 || curveBox.maxX + 0.2 < pb.minX || pb.maxY < curveBox.minY - 0.2 || curveBox.maxY + 0.2 < pb.minY) {
      nextContours.push(poly);
      continue;
    }

    const adjCurve = extendIfOutside(splitCurvePtsMm, poly);
    const ribbon = buildThinVectorKnifeRibbonMm(adjCurve, 0.004);
    if (!ribbon) {
      nextContours.push(poly);
      continue;
    }

    // Check if the knife ribbon actually touches `poly`
    const hitCheck = clipper2BooleanContoursMm(poly, ribbon, 'intersect', { minAreaMm2: 0.0001 });
    if (hitCheck.length === 0) {
      nextContours.push(poly);
      continue;
    }

    const rawPieces = clipper2BooleanContoursMm(poly, ribbon, 'difference', {
      minAreaMm2: 0.01,
      illustratorLowNode: true,
    });

    if (rawPieces.length < 2) {
      const insideEnds = [];
      if (pointInPolygonMm(pStart, poly)) insideEnds.push(pStart);
      if (pointInPolygonMm(pEnd, poly)) insideEnds.push(pEnd);
      lastDiagnostic = {
        ok: false,
        code: 'LINE_NOT_THROUGH',
        stickerIndex: i,
        stickerNum: i + 1,
        diagnosticPointsMm: insideEnds.length > 0 ? insideEnds : [pEnd],
        message: `Đường chia trên Tem #${i + 1} chưa cắt xuyên hết hai bờ đường bế — hãy kéo đầu đường vẽ vượt ra ngoài nét CUT.`,
      };
      nextContours.push(poly);
      continue;
    }

    // Check minimum piece area threshold
    const undersized = rawPieces.find((pc) => Math.abs(signedAreaMm2(pc)) < minPieceAreaMm2);
    if (undersized) {
      const ub = computePolyBboxMm(undersized);
      const uArea = Math.round(Math.abs(signedAreaMm2(undersized)) * 100) / 100;
      lastDiagnostic = {
        ok: false,
        code: 'PIECE_BELOW_THRESHOLD',
        stickerIndex: i,
        stickerNum: i + 1,
        smallAreaMm2: uArea,
        minPieceAreaMm2,
        smallPieceMm: undersized,
        diagnosticPointsMm: [[(ub.minX + ub.maxX) * 0.5, (ub.minY + ub.maxY) * 0.5]],
        message: `Mảnh cắt ra trên Tem #${i + 1} quá nhỏ (${uArea} mm² < ngưỡng ${minPieceAreaMm2} mm²) — hãy dịch đường chia vào trong hơn.`,
      };
      nextContours.push(poly);
      continue;
    }

    // Sort pieces top-to-bottom, left-to-right for predictable numbering
    rawPieces.sort((a, b) => {
      const ba = computePolyBboxMm(a);
      const bb = computePolyBboxMm(b);
      const ay = (ba.minY + ba.maxY) * 0.5;
      const by = (bb.minY + bb.maxY) * 0.5;
      return Math.abs(ay - by) > 3.0 ? ay - by : (ba.minX + ba.maxX) * 0.5 - (bb.minX + bb.maxX) * 0.5;
    });

    didSplit = true;
    splitTargetIndices.push(i);
    const origKey = poly.compIdx !== undefined ? poly.compIdx : i;
    const origBase = Array.isArray(poly.baseLoopsMm) && poly.baseLoopsMm.length > 0 ? poly.baseLoopsMm : [poly];
    rawPieces.forEach((pc, pIdx) => {
      pc.compIdx = pIdx === 0 && poly.compIdx !== undefined ? poly.compIdx : ++maxCompIdx;
      pc.groupId = pc.compIdx;
      pc.parentCompIdx = origKey;
      pc.provenance = poly.provenance || 'PNG_ALPHA_CLIPPER2';
      pc.splitPiece = true;
      pc.customApprovedCut = true;
      pc.closed = true;
      pc.winding = 'CW';
      // Clip 0mm baseLoopsMm cleanly to this split piece so each split sticker carries ONLY its own half of the artwork!
      const clippedBase = clipper2BooleanContoursMm(origBase, pc, 'intersect', { minAreaMm2: 0.02 });
      pc.baseLoopsMm = clippedBase.length > 0 ? clippedBase : [pc];
      pc.baseHolesMm = poly.baseHolesMm || [];
      nextContours.push(pc);
      previewPieces.push(pc);
    });
  }

  if (!didSplit) {
    if (lastDiagnostic) {
      return { ...lastDiagnostic, reason: lastDiagnostic.message, contours: contoursMm };
    }
    const msg = 'Đường vẽ chưa đi qua con tem nào trên trang.';
    return {
      ok: false,
      code: 'NO_INTERSECTION',
      diagnosticPointsMm: [pStart, pEnd],
      message: msg,
      reason: msg,
      contours: contoursMm,
    };
  }

  const rebuilt = rebuildBleedsAndValidationForContours(nextContours, {
    bleedOffsetMm,
    totalWidthMm,
    totalHeightMm,
    clampNeighborBleeds,
    sourceMetaFrom: contoursMm,
  });

  const okMsg = `Đã chia thành ${previewPieces.length} đường bế khép kín.`;
  return {
    ok: true,
    code: 'SPLIT_OK',
    pieces: previewPieces,
    piecesCreated: previewPieces.length,
    splitTargetIndex: splitTargetIndices[0] ?? 0,
    splitTargetIndices,
    contours: rebuilt,
    message: okMsg,
    reason: okMsg,
  };
}

/**
 * Rebuild +2mm Round Clipper2 Bleed contours and geometry validation for an updated CUT contour list.
 */
export function rebuildBleedsAndValidationForContours(
  cutList,
  {
    bleedOffsetMm = 2.0,
    totalWidthMm = 210,
    totalHeightMm = 297,
    clampNeighborBleeds = false,
    sourceMetaFrom = null,
  } = {}
) {
  const out = cutList.slice();
  if (sourceMetaFrom) {
    for (const key of Object.keys(sourceMetaFrom)) {
      if (!/^\d+$/.test(key) && key !== 'bleedContoursMm' && key !== 'validation') {
        out[key] = sourceMetaFrom[key];
      }
    }
  }

  const bMm = Math.max(0, Number(bleedOffsetMm) || 0);
  let bleeds = [];
  if (bMm > 0.05 && out.length > 0) {
    bleeds = out.map((c) => {
      if (!c || c.length < 3) return null;
      const b = clipper2GenerateBleedFromCutMm(c, bMm, {
        arcToleranceMm: 0.015,
        maxBezierErrorMm: 0.02,
        offsetHoles: false,
      });
      if (b) {
        b.compIdx = c.compIdx;
        b.groupId = c.groupId;
      }
      return b;
    });
    if (clampNeighborBleeds && out.length > 1) {
      bleeds = clipper2ClampBleedsAgainstNeighborCutsMm(out, bleeds, {
        minClearanceMm: 0.14,
        maxBezierErrorMm: 0.02,
      });
    }
  }

  out.bleedContoursMm = bleeds;
  out.validation = validateContoursGeometry(
    out,
    bleeds,
    Number(totalWidthMm) > 0 ? Number(totalWidthMm) : 210,
    Number(totalHeightMm) > 0 ? Number(totalHeightMm) : 297,
    { targetBleedMm: bMm > 0.05 ? bMm : null }
  );
  return out;
}

/**
 * Serialize an approved custom CUT contour to a plain JSON-safe object (for state/cache/localStorage persistence).
 */
export function serializeApprovedCustomCut(poly) {
  if (!Array.isArray(poly) || poly.length < 3) return null;
  return {
    pts: poly.map(([x, y]) => [r4(x), r4(y)]),
    beziersMm: Array.isArray(poly.beziersMm) ? JSON.parse(JSON.stringify(poly.beziersMm)) : null,
    holesMm: Array.isArray(poly.holesMm)
      ? poly.holesMm.map((h) => ({
          pts: h.map(([x, y]) => [r4(x), r4(y)]),
          beziersMm: Array.isArray(h.beziersMm) ? JSON.parse(JSON.stringify(h.beziersMm)) : null,
        }))
      : [],
    baseLoopsMm: Array.isArray(poly.baseLoopsMm)
      ? poly.baseLoopsMm.map((loop) => loop.map(([x, y]) => [r4(x), r4(y)]))
      : null,
    canonicalShape: poly.canonicalShape ? { ...poly.canonicalShape } : null,
    compIdx: poly.compIdx,
    groupId: poly.groupId,
  };
}

/**
 * Restore a serialized approved custom CUT onto a live Studio contour object.
 */
export function deserializeApprovedCustomCut(record, fallbackBasePoly = null) {
  if (!record || !Array.isArray(record.pts) || record.pts.length < 3) return null;
  const poly = record.pts.map(([x, y]) => [x, y]);
  if (Array.isArray(record.beziersMm) && record.beziersMm.length >= 2) {
    poly.beziersMm = JSON.parse(JSON.stringify(record.beziersMm));
  } else {
    poly.beziersMm = fitSchneiderBeziersMm(poly, { maxErrorMm: 0.02, illustratorLowNode: true });
  }
  poly.holesMm = Array.isArray(record.holesMm)
    ? record.holesMm.map((hr) => {
        const hp = hr.pts.map(([x, y]) => [x, y]);
        hp.beziersMm = hr.beziersMm || fitSchneiderBeziersMm(hp, { maxErrorMm: 0.02 });
        hp.closed = true;
        hp.isHole = true;
        hp.winding = 'CCW';
        return hp;
      })
    : fallbackBasePoly?.holesMm || [];
  poly.baseLoopsMm =
    record.baseLoopsMm ||
    fallbackBasePoly?.baseLoopsMm ||
    [poly.map(([x, y]) => [x, y])];
  poly.baseHolesMm = fallbackBasePoly?.baseHolesMm || [];
  if (record.canonicalShape) poly.canonicalShape = { ...record.canonicalShape };
  poly.compIdx = record.compIdx !== undefined ? record.compIdx : fallbackBasePoly?.compIdx;
  poly.groupId = record.groupId !== undefined ? record.groupId : fallbackBasePoly?.groupId;
  poly.provenance = fallbackBasePoly?.provenance || 'MANUAL_BEZIER_APPROVED';
  poly.closed = true;
  poly.winding = 'CW';
  poly.customApprovedCut = true;
  return poly;
}

/**
 * Re-apply saved `approvedCustomCuts` (`{ [compIdx]: serializedRecord }`) onto traced contours
 * so changing bleed width, bleed color, zoom, or reopening the document NEVER overwrites approved CUT paths!
 */
export function applyApprovedCustomCutsToContours(
  contoursMm,
  approvedCustomCuts,
  {
    bleedOffsetMm = 2.0,
    totalWidthMm = 210,
    totalHeightMm = 297,
    clampNeighborBleeds = false,
  } = {}
) {
  if (!Array.isArray(contoursMm) || !approvedCustomCuts || Object.keys(approvedCustomCuts).length === 0) {
    return contoursMm;
  }
  let appliedAny = false;
  const next = [];
  for (let idx = 0; idx < contoursMm.length; idx++) {
    const poly = contoursMm[idx];
    const key = poly?.compIdx !== undefined ? poly.compIdx : idx;
    const saved = approvedCustomCuts[key];
    if (!saved) {
      next.push(poly);
      continue;
    }
    if (Array.isArray(saved)) {
      const pieces = saved.map((rec) => deserializeApprovedCustomCut(rec, poly)).filter(Boolean);
      if (pieces.length > 0) {
        appliedAny = true;
        next.push(...pieces);
        continue;
      }
      next.push(poly);
      continue;
    }
    const restored = deserializeApprovedCustomCut(saved, poly);
    if (!restored) {
      next.push(poly);
      continue;
    }
    appliedAny = true;
    next.push(restored);
  }
  if (!appliedAny) return contoursMm;

  return rebuildBleedsAndValidationForContours(next, {
    bleedOffsetMm,
    totalWidthMm,
    totalHeightMm,
    clampNeighborBleeds,
    sourceMetaFrom: contoursMm,
  });
}
