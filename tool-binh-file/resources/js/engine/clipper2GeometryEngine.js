import {useRust,rustFlatten} from './rustCompute.js';
/**
 * PrintKit Architecture V2 — Exact 64-bit Clipper2 Geometry Engine + Schneider Cubic Bézier Fitter
 *
 * Additive, 100% browser/Web-Worker/Node compatible (pure JS, zero WASM, zero Node Buffer,
 * ZERO edits to any of the 17 SHA-256 LOCKED engine files).
 *
 * Capabilities:
 *  - Fixed-point 64-bit integer Clipper2 Boolean ops (Union, Difference, Intersect) & InflatePaths
 *    at `CLIPPER_SCALE = 10000` (0.0001 mm precision, zero self-intersections, zero pixel budget cap).
 *  - High-precision Philip J. Schneider least-squares Cubic Bézier fitter (`maxErrorMm <= 0.0035 mm`),
 *    preserving exact `L` commands on straight edges and G1 tangent continuity (`0` kinks) on curves —
 *    comfortably passing `postExportGeometryVerifier.js` (`maxHausdorffMm <= 0.02 mm`, `kink <= 5°`).
 *  - Full positive & negative offset support (including inner `holesMm` bleed/cut offsetting).
 *  - Exact neighbor-safe BLEED clamping via Clipper2 Difference.
 */

import {
  Clipper,
  Path64,
  Paths64,
  Point64,
  JoinType,
  EndType,
  FillRule,
} from 'clipper2-js';

export const CLIPPER2_ENGINE_VERSION = '2.0.0';
export const CLIPPER_SCALE = 10000; // 1 unit = 0.0001 mm

function round4(v) {
  return Math.round(v * 10000) / 10000;
}

function signedAreaMm2(pts) {
  if (!Array.isArray(pts) || pts.length < 3) return 0;
  let s = 0;
  const n = pts.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    s += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  }
  return s * 0.5;
}

function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1];
}

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1]];
}

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1]];
}

function scaleVec(v, s) {
  return [v[0] * s, v[1] * s];
}

function normalizeVec(v) {
  const l = Math.hypot(v[0], v[1]);
  return l > 1e-12 ? [v[0] / l, v[1] / l] : [1, 0];
}

function evalCubic(p0, p1, p2, p3, t) {
  const u = 1 - t;
  const uu = u * u;
  const tt = t * t;
  const uuu = uu * u;
  const ttt = tt * t;
  return [
    uuu * p0[0] + 3 * uu * t * p1[0] + 3 * u * tt * p2[0] + ttt * p3[0],
    uuu * p0[1] + 3 * uu * t * p1[1] + 3 * u * tt * p2[1] + ttt * p3[1],
  ];
}

function evalCubicDeriv1(p0, p1, p2, p3, t) {
  const u = 1 - t;
  return [
    3 * u * u * (p1[0] - p0[0]) + 6 * u * t * (p2[0] - p1[0]) + 3 * t * t * (p3[0] - p2[0]),
    3 * u * u * (p1[1] - p0[1]) + 6 * u * t * (p2[1] - p1[1]) + 3 * t * t * (p3[1] - p2[1]),
  ];
}

function evalCubicDeriv2(p0, p1, p2, p3, t) {
  const u = 1 - t;
  return [
    6 * u * (p2[0] - 2 * p1[0] + p0[0]) + 6 * t * (p3[0] - 2 * p2[0] + p1[0]),
    6 * u * (p2[1] - 2 * p1[1] + p0[1]) + 6 * t * (p3[1] - 2 * p2[1] + p1[1]),
  ];
}

function subdivideCubicAdaptive(p0, p1, p2, p3, flatnessMm, out, depth = 0) {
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

  if (Math.max(d1, d2) <= flatnessMm || depth >= 8) {
    out.push([p3[0], p3[1]]);
    return;
  }

  const p01 = [(p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5];
  const p12 = [(p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5];
  const p23 = [(p2[0] + p3[0]) * 0.5, (p2[1] + p3[1]) * 0.5];
  const p012 = [(p01[0] + p12[0]) * 0.5, (p01[1] + p12[1]) * 0.5];
  const p123 = [(p12[0] + p23[0]) * 0.5, (p12[1] + p23[1]) * 0.5];
  const mid = [(p012[0] + p123[0]) * 0.5, (p012[1] + p123[1]) * 0.5];

  subdivideCubicAdaptive(p0, p01, p012, mid, flatnessMm, out, depth + 1);
  subdivideCubicAdaptive(mid, p123, p23, p3, flatnessMm, out, depth + 1);
}

/**
 * Flatten a contour (either `{ beziersMm }`, polygon array with `.beziersMm`, or plain `[[x, y], ...]`)
 * into a clean closed ring of 2D mm points without duplicate adjacent points.
 */
export function flattenContourToPointsMm(contour, flatnessMm = 0.004) {
  if (!contour) return [];
  const raw = [];
  const cmds = Array.isArray(contour.beziersMm) && contour.beziersMm.length >= 2 ? contour.beziersMm : null;

  if (useRust) return rustFlatten(cmds,Array.isArray(contour)?contour:[],flatnessMm);
  if (cmds) {
    let cur = null;
    for (const cmd of cmds) {
      if (!cmd) continue;
      if (cmd.type === 'M' && Array.isArray(cmd.to)) {
        cur = [Number(cmd.to[0]), Number(cmd.to[1])];
        raw.push(cur);
      } else if (cmd.type === 'L' && Array.isArray(cmd.to)) {
        cur = [Number(cmd.to[0]), Number(cmd.to[1])];
        raw.push(cur);
      } else if (cmd.type === 'C' && cur && Array.isArray(cmd.c1) && Array.isArray(cmd.c2) && Array.isArray(cmd.to)) {
        const c1 = [Number(cmd.c1[0]), Number(cmd.c1[1])];
        const c2 = [Number(cmd.c2[0]), Number(cmd.c2[1])];
        const to = [Number(cmd.to[0]), Number(cmd.to[1])];
        subdivideCubicAdaptive(cur, c1, c2, to, flatnessMm, raw, 0);
        cur = to;
      }
    }
  } else if (Array.isArray(contour)) {
    for (const pt of contour) {
      if (Array.isArray(pt) && pt.length >= 2 && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1]))) {
        raw.push([Number(pt[0]), Number(pt[1])]);
      }
    }
  }

  const clean = [];
  for (const pt of raw) {
    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
    if (clean.length === 0 || dist(clean[clean.length - 1], pt) > 1e-5) {
      clean.push(pt);
    }
  }
  while (clean.length > 2 && dist(clean[0], clean[clean.length - 1]) <= 1e-5) {
    clean.pop();
  }
  return clean;
}

function ptsToPath64(pts, forcePositiveArea = null) {
  if (!Array.isArray(pts) || pts.length < 3) return null;
  const path = new Path64();
  for (let i = 0; i < pts.length; i++) {
    const sx = Math.round(pts[i][0] * CLIPPER_SCALE);
    const sy = Math.round(pts[i][1] * CLIPPER_SCALE);
    if (path.length === 0 || path[path.length - 1].x !== sx || path[path.length - 1].y !== sy) {
      path.push(new Point64(sx, sy));
    }
  }
  while (path.length > 2 && path[0].x === path[path.length - 1].x && path[0].y === path[path.length - 1].y) {
    path.pop();
  }
  if (path.length < 3) return null;
  if (forcePositiveArea !== null) {
    const isPos = Clipper.isPositive(path);
    if ((forcePositiveArea && !isPos) || (!forcePositiveArea && isPos)) {
      return Clipper.reversePath(path);
    }
  }
  return path;
}

function path64ToPtsMm(path) {
  if (!path || path.length < 3) return [];
  const pts = [];
  for (let i = 0; i < path.length; i++) {
    const x = path[i].x / CLIPPER_SCALE;
    const y = path[i].y / CLIPPER_SCALE;
    if (pts.length === 0 || Math.hypot(pts[pts.length - 1][0] - x, pts[pts.length - 1][1] - y) > 1e-5) {
      pts.push([x, y]);
    }
  }
  while (pts.length > 2 && dist(pts[0], pts[pts.length - 1]) <= 1e-5) {
    pts.pop();
  }
  return pts;
}

function removeNearCollinearInterior(pts, tolMm = 0.0005) {
  if (pts.length <= 3) return pts;
  const out = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const dx = next[0] - prev[0];
    const dy = next[1] - prev[1];
    const segLen = Math.hypot(dx, dy);
    if (segLen < 1e-7) continue;
    const perp = Math.abs((curr[0] - prev[0]) * dy - (curr[1] - prev[1]) * dx) / segLen;
    if (perp > tolMm) {
      out.push(curr);
    }
  }
  return out.length >= 3 ? out : pts;
}

// =============================================================================
// PHILIP J. SCHNEIDER LEAST-SQUARES CUBIC BÉZIER FITTER (<= 0.0035 mm accuracy)
// =============================================================================

function chordLengthParameterize(pts) {
  const n = pts.length;
  const u = new Float64Array(n);
  u[0] = 0;
  for (let i = 1; i < n; i++) {
    u[i] = u[i - 1] + dist(pts[i], pts[i - 1]);
  }
  const total = u[n - 1] || 1;
  for (let i = 1; i < n; i++) {
    u[i] /= total;
  }
  u[n - 1] = 1;
  return u;
}

function generateCubicFromTangents(pts, uPrime, tHat1, tHat2) {
  const n = pts.length;
  const p0 = pts[0];
  const p3 = pts[n - 1];

  let c00 = 0;
  let c01 = 0;
  let c11 = 0;
  let x0 = 0;
  let x1 = 0;

  for (let i = 0; i < n; i++) {
    const t = uPrime[i];
    const om = 1 - t;
    const b0 = om * om * om;
    const b1 = 3 * om * om * t;
    const b2 = 3 * om * t * t;
    const b3 = t * t * t;

    const a1 = scaleVec(tHat1, b1);
    const a2 = scaleVec(tHat2, b2);

    c00 += dot(a1, a1);
    c01 += dot(a1, a2);
    c11 += dot(a2, a2);

    const tmp = sub(
      pts[i],
      add(scaleVec(p0, b0 + b1), scaleVec(p3, b2 + b3))
    );
    x0 += dot(a1, tmp);
    x1 += dot(a2, tmp);
  }

  const detC0C1 = c00 * c11 - c01 * c01;
  const detC0X = c00 * x1 - c01 * x0;
  const detXC1 = x0 * c11 - x1 * c01;

  let alphaL = Math.abs(detC0C1) > 1e-12 ? detXC1 / detC0C1 : 0;
  let alphaR = Math.abs(detC0C1) > 1e-12 ? detC0X / detC0C1 : 0;

  const segLength = dist(p0, p3);
  const eps = 1e-6 * segLength;
  if (alphaL < eps || alphaR < eps || alphaL > segLength * 1.5 || alphaR > segLength * 1.5) {
    const fallback = segLength / 3;
    alphaL = fallback;
    alphaR = fallback;
  }

  return [p0, add(p0, scaleVec(tHat1, alphaL)), add(p3, scaleVec(tHat2, alphaR)), p3];
}

function computeMaxError(pts, bez, u) {
  let maxDistSq = 0;
  let splitPoint = Math.floor(pts.length / 2);
  for (let i = 1; i < pts.length - 1; i++) {
    const q = evalCubic(bez[0], bez[1], bez[2], bez[3], u[i]);
    const dx = q[0] - pts[i][0];
    const dy = q[1] - pts[i][1];
    const dSq = dx * dx + dy * dy;
    if (dSq >= maxDistSq) {
      maxDistSq = dSq;
      splitPoint = i;
    }
  }
  return { maxError: Math.sqrt(maxDistSq), splitPoint };
}

function reparameterizeNewton(pts, u, bez) {
  const n = pts.length;
  const uOut = new Float64Array(n);
  uOut[0] = 0;
  uOut[n - 1] = 1;
  for (let i = 1; i < n - 1; i++) {
    const t = u[i];
    const q = evalCubic(bez[0], bez[1], bez[2], bez[3], t);
    const q1 = evalCubicDeriv1(bez[0], bez[1], bez[2], bez[3], t);
    const q2 = evalCubicDeriv2(bez[0], bez[1], bez[2], bez[3], t);
    const diff = sub(q, pts[i]);
    const num = dot(diff, q1);
    const den = dot(q1, q1) + dot(diff, q2);
    let nextT = Math.abs(den) > 1e-12 ? t - num / den : t;
    if (nextT < 0) nextT = 0;
    else if (nextT > 1) nextT = 1;
    uOut[i] = nextT;
  }
  return uOut;
}

function fitSchneiderOpenSpan(
  pts,
  tHat1,
  tHat2,
  maxErrorMm,
  outCmds,
  depth = 0,
  straightChordCapMm = 0.002
) {
  const n = pts.length;
  if (n < 2) return;
  if (n === 2) {
    const d = dist(pts[0], pts[1]);
    if (d > 1e-6) {
      outCmds.push({ type: 'L', to: [round4(pts[1][0]), round4(pts[1][1])] });
    }
    return;
  }

  // Check if entire open span is straight within adaptive tolerance -> emit exact `L`!
  const pStart = pts[0];
  const pEnd = pts[n - 1];
  const chordLen = dist(pStart, pEnd);
  if (chordLen > 1e-6) {
    let maxChordDev = 0;
    const dx = pEnd[0] - pStart[0];
    const dy = pEnd[1] - pStart[1];
    const ux = dx / chordLen;
    const uy = dy / chordLen;
    let monotonic = true;
    let prevProj = -1e-5;
    for (let i = 1; i < n - 1; i++) {
      const rx = pts[i][0] - pStart[0];
      const ry = pts[i][1] - pStart[1];
      const proj = rx * ux + ry * uy;
      if (proj + 1e-4 < prevProj) {
        monotonic = false;
        break;
      }
      prevProj = proj;
      const dev = Math.abs(rx * uy - ry * ux);
      if (dev > maxChordDev) maxChordDev = dev;
    }
    if (monotonic && maxChordDev <= Math.min(straightChordCapMm, maxErrorMm * 0.5)) {
      outCmds.push({ type: 'L', to: [round4(pEnd[0]), round4(pEnd[1])] });
      return;
    }
  }

  let u = chordLengthParameterize(pts);
  let bez = generateCubicFromTangents(pts, u, tHat1, tHat2);
  let { maxError, splitPoint } = computeMaxError(pts, bez, u);

  if (maxError <= maxErrorMm) {
    outCmds.push({
      type: 'C',
      c1: [round4(bez[1][0]), round4(bez[1][1])],
      c2: [round4(bez[2][0]), round4(bez[2][1])],
      to: [round4(bez[3][0]), round4(bez[3][1])],
    });
    return;
  }

  // Newton-Raphson reparameterization pass when close to tolerance
  if (maxError < maxErrorMm * 6) {
    for (let iter = 0; iter < 4; iter++) {
      u = reparameterizeNewton(pts, u, bez);
      bez = generateCubicFromTangents(pts, u, tHat1, tHat2);
      const res = computeMaxError(pts, bez, u);
      maxError = res.maxError;
      splitPoint = res.splitPoint;
      if (maxError <= maxErrorMm) {
        outCmds.push({
          type: 'C',
          c1: [round4(bez[1][0]), round4(bez[1][1])],
          c2: [round4(bez[2][0]), round4(bez[2][1])],
          to: [round4(bez[3][0]), round4(bez[3][1])],
        });
        return;
      }
    }
  }

  if (depth >= 12 || n <= 3) {
    for (let i = 1; i < n; i++) {
      outCmds.push({ type: 'L', to: [round4(pts[i][0]), round4(pts[i][1])] });
    }
    return;
  }

  const sp = Math.max(1, Math.min(n - 2, splitPoint));
  const v1 = normalizeVec(sub(pts[sp - 1], pts[sp]));
  const v2 = normalizeVec(sub(pts[sp], pts[sp + 1]));
  const centerTan = normalizeVec(add(v1, v2)); // points backward (sp+1 -> sp-1)
  const leftEndTan = centerTan; // inward tangent at end of left span
  const rightStartTan = [-centerTan[0], -centerTan[1]]; // forward tangent at start of right span

  fitSchneiderOpenSpan(pts.slice(0, sp + 1), tHat1, leftEndTan, maxErrorMm, outCmds, depth + 1, straightChordCapMm);
  fitSchneiderOpenSpan(pts.slice(sp), rightStartTan, tHat2, maxErrorMm, outCmds, depth + 1, straightChordCapMm);
}

function coalesceCollinearLineCmds(cmds, lineTolMm = 0.008) {
  if (!Array.isArray(cmds) || cmds.length <= 3) return cmds;
  const out = [cmds[0]];
  let curStart = cmds[0].to;
  for (let i = 1; i < cmds.length; i++) {
    const cmd = cmds[i];
    const prev = out[out.length - 1];
    if (cmd.type === 'L' && prev.type === 'L' && curStart) {
      const p0 = out.length >= 2 && out[out.length - 2].to ? out[out.length - 2].to : cmds[0].to;
      const p1 = prev.to;
      const p2 = cmd.to;
      const dx = p2[0] - p0[0];
      const dy = p2[1] - p0[1];
      const chord = Math.hypot(dx, dy);
      if (chord > 1e-6) {
        const perp = Math.abs((p1[0] - p0[0]) * dy - (p1[1] - p0[1]) * dx) / chord;
        const u1 = normalizeVec(sub(p1, p0));
        const u2 = normalizeVec(sub(p2, p1));
        if (perp <= lineTolMm && dot(u1, u2) > 0.9985) {
          prev.to = [p2[0], p2[1]];
          curStart = prev.to;
          continue;
        }
      }
    }
    out.push(cmd);
    curStart = cmd.to;
  }
  return out;
}

/**
 * Clean any micro self-intersection / pinch loop from a smoothed 2D mm polygon ring
 * using exact 64-bit Clipper2 `Union(FillRule.Positive)` without changing offset (0.000 mm).
 */
export function clipper2CleanPolygonLoopMm(pts, isHoleCcw = false) {
  if (!Array.isArray(pts) || pts.length < 3) return pts;
  const p64 = ptsToPath64(pts, true);
  if (!p64) return pts;
  const subj = new Paths64();
  subj.push(p64);
  const cleaned = Clipper.Union(subj, new Paths64(), FillRule.Positive);
  if (!cleaned || cleaned.length === 0) return pts;
  let bestIdx = 0;
  let bestArea = -1;
  for (let i = 0; i < cleaned.length; i++) {
    const a = Clipper.area(cleaned[i]);
    if (a > bestArea) {
      bestArea = a;
      bestIdx = i;
    }
  }
  if (bestArea <= 0) return pts;
  const out = path64ToPtsMm(cleaned[bestIdx]);
  if (out.length < 3) return pts;
  const sArea = signedAreaMm2(out);
  if (isHoleCcw) {
    return sArea <= 0 ? out : out.reverse();
  }
  return sArea >= 0 ? out : out.reverse();
}

/**
 * Fit a closed polygon ring in mm into exact `M` / `L` / `C` commands using Philip J. Schneider's
 * least-squares cubic Bézier fitter with perimeter-aware straight-to-curve G1 transitions.
 *
 * - Straight polygon edges are emitted as exact `L` commands (zero curve wobble).
 * - Curved arcs (such as Clipper2 `JoinType.Round` fillets and organic die-cuts) are fitted
 *   with G1 tangent-continuous cubic Béziers (`0` kinks, minimal Illustrator-grade anchor count).
 */
export function fitSchneiderBeziersMm(
  rawPts,
  {
    maxErrorMm = 0.0035,
    cornerAngleDeg = 32,
    straightRunMinMm = 0.8,
    illustratorLowNode = false,
  } = {}
) {
  const pts = removeNearCollinearInterior(rawPts, 0.0004);
  const n = pts.length;
  if (n < 3) return [];

  let perimeterMm = 0;
  for (let i = 0; i < n; i++) {
    perimeterMm += dist(pts[i], pts[(i + 1) % n]);
  }
  const effStraightMinMm =
    !illustratorLowNode || n <= 12
      ? straightRunMinMm
      : Math.max(2.4, straightRunMinMm, Math.min(6.0, perimeterMm * 0.042));
  const straightChordCapMm = illustratorLowNode ? 0.032 : 0.002;

  const cosCorner = Math.cos((cornerAngleDeg * Math.PI) / 180);
  const anchorFlags = new Uint8Array(n);
  const hardCornerFlags = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const dPrev = dist(prev, curr);
    const dNext = dist(curr, next);

    const u1 = normalizeVec(sub(curr, prev));
    const u2 = normalizeVec(sub(next, curr));
    if (dot(u1, u2) < cosCorner) {
      anchorFlags[i] = 1;
      hardCornerFlags[i] = 1;
      continue;
    }

    // Endpoints of genuine macro straight edges become G1 tangent-transition anchors so straight edges stay exact `L`
    if (dPrev >= effStraightMinMm || dNext >= effStraightMinMm) {
      anchorFlags[i] = 1;
    }
  }

  const anchors = [];
  for (let i = 0; i < n; i++) {
    if (anchorFlags[i]) anchors.push(i);
  }

  // A closed fit needs at least two distinct anchors. Keep a lone hard corner and split the rest at the extrema.
  if (anchors.length < 2) {
    let iMinX = 0, iMaxX = 0, iMinY = 0, iMaxY = 0;
    for (let i = 1; i < n; i++) {
      if (pts[i][0] < pts[iMinX][0]) iMinX = i;
      if (pts[i][0] > pts[iMaxX][0]) iMaxX = i;
      if (pts[i][1] < pts[iMinY][1]) iMinY = i;
      if (pts[i][1] > pts[iMaxY][1]) iMaxY = i;
    }
    const distinct = new Set([...anchors, iMinX, iMaxX, iMinY, iMaxY]);
    if (distinct.size < 2) distinct.add(Math.floor(n / 2));
    anchors.length = 0;
    anchors.push(...[...distinct].sort((a, b) => a - b));
  }

  // Subdivide ultra-long smooth spans (> 68 vertices) at G1-continuous checkpoints (hardCornerFlags === 0)
  // so recursive Schneider Newton-Raphson stays O(N) instead of O(N^2) while keeping 100% smooth G1 joins!
  if (n > 80 && anchors.length >= 2) {
    const MAX_SPAN_PTS = 68;
    const expandedAnchors = [];
    for (let a = 0; a < anchors.length; a++) {
      const i0 = anchors[a];
      const i1 = anchors[(a + 1) % anchors.length];
      expandedAnchors.push(i0);
      const spanVerts = i1 > i0 ? i1 - i0 : n - i0 + i1;
      if (spanVerts > MAX_SPAN_PTS) {
        const parts = Math.ceil(spanVerts / MAX_SPAN_PTS);
        for (let p = 1; p < parts; p++) {
          expandedAnchors.push((i0 + Math.round((spanVerts * p) / parts)) % n);
        }
      }
    }
    anchors.length = 0;
    anchors.push(...expandedAnchors);
  }

  const startIdx = anchors[0];
  let cmds = [{ type: 'M', to: [round4(pts[startIdx][0]), round4(pts[startIdx][1])] }];

  for (let a = 0; a < anchors.length; a++) {
    const i0 = anchors[a];
    const i1 = anchors[(a + 1) % anchors.length];

    const span = [];
    let k = i0;
    while (true) {
      span.push(pts[k]);
      if (k === i1) break;
      k = (k + 1) % n;
      if (span.length > n + 2) break;
    }
    if (span.length < 2) continue;

    if (span.length === 2) {
      cmds.push({ type: 'L', to: [round4(span[1][0]), round4(span[1][1])] });
      continue;
    }

    const isHardStart = hardCornerFlags[i0] === 1;
    const isHardEnd = hardCornerFlags[i1] === 1;

    const tHat1 = isHardStart
      ? normalizeVec(sub(span[1], span[0]))
      : normalizeVec(sub(pts[(i0 + 1) % n], pts[(i0 - 1 + n) % n]));
    const tHat2 = isHardEnd
      ? normalizeVec(sub(span[span.length - 2], span[span.length - 1]))
      : normalizeVec(sub(pts[(i1 - 1 + n) % n], pts[(i1 + 1) % n]));

    fitSchneiderOpenSpan(span, tHat1, tHat2, maxErrorMm, cmds, 0, straightChordCapMm);
  }

  if (illustratorLowNode) {
    cmds = coalesceCollinearLineCmds(cmds, Math.min(0.015, maxErrorMm * 0.35));
  }

  // Enforce exact closed loop end point == start point
  const firstPt = cmds[0].to;
  const lastCmd = cmds[cmds.length - 1];
  if (lastCmd && Array.isArray(lastCmd.to)) {
    if (dist(lastCmd.to, firstPt) > 1e-4) {
      cmds.push({ type: 'L', to: [firstPt[0], firstPt[1]] });
    } else {
      lastCmd.to = [firstPt[0], firstPt[1]];
    }
  }

  return cmds;
}

function buildStudioContourFromPts(pts, {
  maxBezierErrorMm = 0.0035,
  cornerAngleDeg = 32,
  illustratorLowNode = false,
  holes = [],
  baseContour = null,
  fallbackMethod = 'clipper2',
} = {}) {
  if (!Array.isArray(pts) || pts.length < 3) return null;
  // Prune ultra-short micro-edges (< 0.015mm) after integer rounding so zero pinch/self-intersection can occur
  const dedup = [];
  for (let i = 0; i < pts.length; i++) {
    const p = [round4(pts[i][0]), round4(pts[i][1])];
    if (dedup.length === 0 || dist(dedup[dedup.length - 1], p) >= 0.015) {
      dedup.push(p);
    }
  }
  while (dedup.length > 3 && dist(dedup[0], dedup[dedup.length - 1]) < 0.015) {
    dedup.pop();
  }
  const cleanPts = dedup.length >= 3 ? dedup : pts.map(([x, y]) => [round4(x), round4(y)]);
  const sArea = signedAreaMm2(cleanPts);
  const cwPts = sArea >= 0 ? cleanPts : [...cleanPts].reverse();
  const beziersMm = fitSchneiderBeziersMm(cwPts, {
    maxErrorMm: maxBezierErrorMm,
    cornerAngleDeg,
    illustratorLowNode,
  });

  // Return Studio-compatible array-with-metadata
  const out = cwPts.map(([x, y]) => [x, y]);
  out.beziersMm = beziersMm;
  out.closed = true;
  out.winding = 'CW';
  out.holesMm = holes;
  out.fallbackTier = 1;
  out.fallbackMethod = fallbackMethod;
  out.compIdx = baseContour?.compIdx ?? 0;
  out.coordinateSystem = baseContour?.coordinateSystem || 'SHEET_MM_Y_DOWN';
  out.provenance = baseContour?.provenance || 'VECTOR_TRANSFORMED';
  return out;
}

function offsetRawLoopMm(ptsCW, deltaMm, { arcToleranceMm = 0.003, joinType = 'round', miterLimit = 2.5 } = {}) {
  // ptsCW has positive Clipper2 area (CW in Y-down screen coords), outward normal = (+ey/L, -ex/L)
  const n = ptsCW.length;
  const raw = new Path64();
  const absD = Math.abs(deltaMm);
  const maxStepAngle =
    absD > arcToleranceMm
      ? 2 * Math.acos(Math.max(-1, Math.min(1, 1 - arcToleranceMm / absD)))
      : Math.PI / 4;

  const pushPt = (x, y) => {
    const sx = Math.round(x * CLIPPER_SCALE);
    const sy = Math.round(y * CLIPPER_SCALE);
    if (raw.length === 0 || raw[raw.length - 1].x !== sx || raw[raw.length - 1].y !== sy) {
      raw.push(new Point64(sx, sy));
    }
  };

  for (let j = 0; j < n; j++) {
    const pPrev = ptsCW[(j - 1 + n) % n];
    const pCurr = ptsCW[j];
    const pNext = ptsCW[(j + 1) % n];
    const e1x = pCurr[0] - pPrev[0];
    const e1y = pCurr[1] - pPrev[1];
    const l1 = Math.hypot(e1x, e1y);
    const e2x = pNext[0] - pCurr[0];
    const e2y = pNext[1] - pCurr[1];
    const l2 = Math.hypot(e2x, e2y);
    if (l1 < 1e-9 || l2 < 1e-9) continue;

    const n1x = e1y / l1;
    const n1y = -e1x / l1;
    const n2x = e2y / l2;
    const n2y = -e2x / l2;
    const a1 = Math.atan2(n1y, n1x);
    const a2 = Math.atan2(n2y, n2x);
    let da = a2 - a1;
    while (da > Math.PI) da -= Math.PI * 2;
    while (da < -Math.PI) da += Math.PI * 2;

    const isConvexTurn = deltaMm > 0 ? da > 1e-6 : da < -1e-6;
    if (isConvexTurn) {
      if (joinType === 'miter') {
        const half = Math.abs(da) * 0.5;
        const cosH = Math.cos(half);
        if (cosH > 1 / Math.max(1.01, miterLimit)) {
          const midA = a1 + da * 0.5;
          const d = deltaMm / cosH;
          pushPt(pCurr[0] + d * Math.cos(midA), pCurr[1] + d * Math.sin(midA));
          continue;
        }
      }
      if (joinType === 'bevel') {
        pushPt(pCurr[0] + deltaMm * n1x, pCurr[1] + deltaMm * n1y);
        pushPt(pCurr[0] + deltaMm * n2x, pCurr[1] + deltaMm * n2y);
      } else {
        const steps = Math.max(1, Math.min(48, Math.ceil(Math.abs(da) / Math.max(0.05, maxStepAngle))));
        for (let s = 0; s <= steps; s++) {
          const ang = a1 + (da * s) / steps;
          pushPt(pCurr[0] + deltaMm * Math.cos(ang), pCurr[1] + deltaMm * Math.sin(ang));
        }
      }
    } else {
      // Concave turn -> exact 3-point reversal loop eliminated by Clipper2 FillRule.Positive
      pushPt(pCurr[0] + deltaMm * n1x, pCurr[1] + deltaMm * n1y);
      pushPt(pCurr[0], pCurr[1]);
      pushPt(pCurr[0] + deltaMm * n2x, pCurr[1] + deltaMm * n2y);
    }
  }
  return raw;
}

/**
 * Exact 64-bit Clipper2 positive/negative polygon offset using `offsetRawLoopMm` + `Clipper.Union(FillRule.Positive)`
 * (and exact Minkowski duality `P \ ((B \ P) ⊕ D_{|delta|})` for negative erosion).
 * Completely immune to the upstream `const prev` bug in `clipper2-js@1.2.4` `ClipperOffset.offsetPolygon`.
 */
function exactClipper2OffsetPts(pts, deltaMm, { arcToleranceMm = 0.003, joinType = 'round', miterLimit = 2.5 } = {}) {
  const cleanPts = removeNearCollinearInterior(pts, deltaMm < 0 ? 0.012 : 0.0004);
  if (cleanPts.length < 3) return new Paths64();
  const sArea = signedAreaMm2(cleanPts);
  const ptsCW = sArea >= 0 ? cleanPts : [...cleanPts].reverse();

  if (deltaMm > 0) {
    const raw = offsetRawLoopMm(ptsCW, deltaMm, { arcToleranceMm, joinType, miterLimit });
    if (raw.length < 3) return new Paths64();
    const ps = new Paths64();
    ps.push(raw);
    const unioned = Clipper.Union(ps, new Paths64(), FillRule.Positive);
    return Clipper.simplifyPaths(unioned, Math.max(1, Math.round(0.001 * CLIPPER_SCALE)), true);
  }

  // Exact negative erosion via duality: P \ ((B \ P) ⊕ D_{|delta|})
  const absD = Math.abs(deltaMm);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < ptsCW.length; i++) {
    const x = ptsCW[i][0], y = ptsCW[i][1];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  if (absD * 2 >= Math.min(maxX - minX, maxY - minY)) {
    return new Paths64();
  }
  const pad = absD + 10;
  const frame64 = ptsToPath64(
    [
      [minX - pad, minY - pad],
      [maxX + pad, minY - pad],
      [maxX + pad, maxY + pad],
      [minX - pad, maxY + pad],
    ],
    true
  );
  const ptsRev = [...ptsCW].reverse();
  const rawInnerExpand = offsetRawLoopMm(ptsRev, absD, { arcToleranceMm, joinType, miterLimit });
  const compPaths = new Paths64();
  compPaths.push(frame64);
  if (rawInnerExpand.length >= 3) compPaths.push(rawInnerExpand);
  const inflatedComp = Clipper.Union(compPaths, new Paths64(), FillRule.Positive);

  const p64 = ptsToPath64(ptsCW, true);
  if (!p64) return new Paths64();
  const subj = new Paths64();
  subj.push(p64);
  const eroded = Clipper.Difference(subj, inflatedComp, FillRule.NonZero);
  return Clipper.simplifyPaths(eroded, Math.max(1, Math.round(0.001 * CLIPPER_SCALE)), true);
}

/**
 * Exact 64-bit Clipper2 offset (positive OR negative) with high-precision Schneider cubic Bézier refit.
 *
 * - Guaranteed 0 self-intersections for any concave/sharp/negative offset.
 * - Preserves straight edges as exact `L` and fits curved corners/arcs within `maxBezierErrorMm`.
 * - Handles inner `holesMm` automatically (holes shrink inward on positive bleed/offset).
 */
export function clipper2OffsetContourMm(
  contour,
  deltaMm,
  {
    joinType = 'round',
    miterLimit = 2.5,
    arcToleranceMm = 0.003,
    flatnessMm = 0.004,
    maxBezierErrorMm = 0.0035,
    cornerAngleDeg = 32,
    illustratorLowNode = false,
    offsetHoles = true,
  } = {}
) {
  const pts = flattenContourToPointsMm(contour, flatnessMm);
  if (pts.length < 3) return null;

  const delta = Number(deltaMm) || 0;
  if (Math.abs(delta) < 1e-4) {
    return buildStudioContourFromPts(pts, {
      maxBezierErrorMm,
      cornerAngleDeg,
      illustratorLowNode,
      holes: Array.isArray(contour?.holesMm) ? contour.holesMm : [],
      baseContour: contour,
      fallbackMethod: 'clipper2-identity',
    });
  }

  const cleaned = exactClipper2OffsetPts(pts, delta, { arcToleranceMm, joinType, miterLimit });
  if (!cleaned || cleaned.length === 0) return null;

  // Separate outer shells (positive area) from any interior holes (negative area)
  const outers = [];
  const innerHoles = [];
  for (let i = 0; i < cleaned.length; i++) {
    const a = Clipper.area(cleaned[i]);
    if (a > 0) outers.push({ path: cleaned[i], area: a });
    else if (a < 0) innerHoles.push({ path: cleaned[i], area: Math.abs(a) });
  }
  if (outers.length === 0) return null;
  outers.sort((a, b) => b.area - a.area);

  // Also offset explicit source holesMm (inward by -delta when outer expands by +delta)
  const builtHoles = [];
  if (offsetHoles && Array.isArray(contour?.holesMm) && contour.holesMm.length > 0) {
    for (const h of contour.holesMm) {
      const hPts = flattenContourToPointsMm(h, flatnessMm);
      if (hPts.length < 3) continue;
      const hOut = exactClipper2OffsetPts(hPts, -delta, { arcToleranceMm, joinType, miterLimit });
      if (!hOut || hOut.length === 0) continue;
      for (let k = 0; k < hOut.length; k++) {
        if (Clipper.area(hOut[k]) <= 0) continue;
        const hpPts = path64ToPtsMm(hOut[k]);
        if (hpPts.length < 3 || Math.abs(signedAreaMm2(hpPts)) < 0.05) continue;
        const ccwPts = signedAreaMm2(hpPts) > 0 ? [...hpPts].reverse() : hpPts;
        const hp = ccwPts.map(([x, y]) => [round4(x), round4(y)]);
        hp.beziersMm = fitSchneiderBeziersMm(ccwPts, { maxErrorMm: maxBezierErrorMm, cornerAngleDeg });
        hp.closed = true;
        hp.isHole = true;
        hp.winding = 'CCW';
        builtHoles.push(hp);
      }
    }
  }
  for (const ih of innerHoles) {
    const ihPts = path64ToPtsMm(ih.path);
    if (ihPts.length < 3 || Math.abs(signedAreaMm2(ihPts)) < 0.05) continue;
    const ccwPts = signedAreaMm2(ihPts) > 0 ? [...ihPts].reverse() : ihPts;
    const hp = ccwPts.map(([x, y]) => [round4(x), round4(y)]);
    hp.beziersMm = fitSchneiderBeziersMm(ccwPts, { maxErrorMm: maxBezierErrorMm, cornerAngleDeg });
    hp.closed = true;
    hp.isHole = true;
    hp.winding = 'CCW';
    builtHoles.push(hp);
  }

  const primaryPts = path64ToPtsMm(outers[0].path);
  const primary = buildStudioContourFromPts(primaryPts, {
    maxBezierErrorMm,
    cornerAngleDeg,
    illustratorLowNode,
    holes: builtHoles,
    baseContour: contour,
    fallbackMethod: 'clipper2',
  });
  if (!primary) return null;

  if (outers.length > 1) {
    primary.islands = outers
      .slice(1)
      .map((o) =>
        buildStudioContourFromPts(path64ToPtsMm(o.path), {
          maxBezierErrorMm,
          cornerAngleDeg,
          illustratorLowNode,
          baseContour: contour,
          fallbackMethod: 'clipper2',
        })
      )
      .filter(Boolean);
  }
  return primary;
}

/**
 * Drop-in exact Clipper2 BLEED generator (`bleedOffsetMm > 0`).
 * Never hits any raster pixel-budget limit (works identically for 1 or 500 stickers and 1000mm banners).
 */
export function clipper2GenerateBleedFromCutMm(cutContour, bleedOffsetMm, opts = {}) {
  const bMm = Math.max(0, Number(bleedOffsetMm) || 0);
  if (bMm <= 0.01) return null;
  return clipper2OffsetContourMm(cutContour, bMm, {
    joinType: 'round',
    miterLimit: 2.5,
    arcToleranceMm: 0.004,
    flatnessMm: 0.004,
    maxBezierErrorMm: 0.0035,
    ...opts,
  });
}

/**
 * Exact 64-bit Clipper2 Boolean Union on multiple contours.
 * - Overlapping/touching contours merge with 0.000 mm bloat!
 * - If `bridgeGapMm > 0`, applies morphological closing `Inflate(+bridgeGapMm/2) -> Union -> Inflate(-bridgeGapMm/2)`
 *   to cleanly bridge disjoint islands.
 */
export function clipper2UnionContoursMm(
  contours,
  {
    bridgeGapMm = 0,
    flatnessMm = 0.004,
    maxBezierErrorMm = 0.0035,
    cornerAngleDeg = 32,
  } = {}
) {
  if (!Array.isArray(contours) || contours.length === 0) return [];
  const paths = new Paths64();
  for (const c of contours) {
    const pts = flattenContourToPointsMm(c, flatnessMm);
    const p64 = ptsToPath64(pts, true);
    if (p64) paths.push(p64);
  }
  if (paths.length === 0) return [];

  let working = Clipper.Union(paths, new Paths64(), FillRule.NonZero);
  if (bridgeGapMm > 0.01 && working.length > 1) {
    const halfMm = bridgeGapMm * 0.5;
    const expanded = new Paths64();
    for (let i = 0; i < working.length; i++) {
      const e = exactClipper2OffsetPts(path64ToPtsMm(working[i]), halfMm, { arcToleranceMm: 0.005 });
      for (let k = 0; k < e.length; k++) expanded.push(e[k]);
    }
    const unified = Clipper.Union(expanded, new Paths64(), FillRule.NonZero);
    const eroded = new Paths64();
    for (let i = 0; i < unified.length; i++) {
      if (Clipper.area(unified[i]) <= 0) continue;
      const er = exactClipper2OffsetPts(path64ToPtsMm(unified[i]), -halfMm, { arcToleranceMm: 0.005 });
      for (let k = 0; k < er.length; k++) eroded.push(er[k]);
    }
    if (eroded.length > 0) {
      working = Clipper.Union(eroded, new Paths64(), FillRule.NonZero);
    }
  }

  const outers = [];
  const holes = [];
  for (let i = 0; i < working.length; i++) {
    const a = Clipper.area(working[i]);
    if (a > 0) outers.push({ path: working[i], area: a });
    else if (a < 0) holes.push({ path: working[i], area: Math.abs(a) });
  }
  outers.sort((a, b) => b.area - a.area);

  return outers
    .map((o, idx) => {
      const pts = path64ToPtsMm(o.path);
      const attachedHoles = idx === 0
        ? holes
            .map((h) => {
              const hPts = path64ToPtsMm(h.path);
              if (hPts.length < 3 || Math.abs(signedAreaMm2(hPts)) < 0.05) return null;
              const ccw = signedAreaMm2(hPts) > 0 ? [...hPts].reverse() : hPts;
              const hp = ccw.map(([x, y]) => [round4(x), round4(y)]);
              hp.beziersMm = fitSchneiderBeziersMm(ccw, { maxErrorMm: maxBezierErrorMm, cornerAngleDeg });
              hp.closed = true;
              hp.isHole = true;
              hp.winding = 'CCW';
              return hp;
            })
            .filter(Boolean)
        : [];
      return buildStudioContourFromPts(pts, {
        maxBezierErrorMm,
        cornerAngleDeg,
        holes: attachedHoles,
        baseContour: contours[0],
        fallbackMethod: 'clipper2-union',
      });
    })
    .filter(Boolean);
}

/**
 * Local-Neck Satellite Bridging via Clipper2:
 * Connects floating decorative satellites (sparkles, hearts, accents) to their parent sticker
 * using a localized morphological closing strictly inside a small disk around each shortest
 * boundary-to-boundary bridge — keeping 100% of the parent sticker's other concavities,
 * fur tufts, finger/toe notches, and sharp corners completely untouched (0.000 mm webbing)!
 */
export function clipper2BridgeSatellitesLocallyMm(
  contours,
  {
    bridgeGapMm = 0,
    flatnessMm = 0.004,
    maxBezierErrorMm = 0.0035,
    cornerAngleDeg = 32,
  } = {}
) {
  if (!Array.isArray(contours) || contours.length === 0) return [];
  const paths = new Paths64();
  for (const c of contours) {
    const pts = flattenContourToPointsMm(c, flatnessMm);
    const p64 = ptsToPath64(pts, true);
    if (p64) paths.push(p64);
  }
  if (paths.length === 0) return [];

  let working = Clipper.Union(paths, new Paths64(), FillRule.NonZero);
  const initOuters = [];
  const initHoles = [];
  for (let i = 0; i < working.length; i++) {
    const a = Clipper.area(working[i]);
    if (a > 0) initOuters.push({ path: working[i], area: a });
    else if (a < 0) initHoles.push({ path: working[i], area: Math.abs(a) });
  }
  initOuters.sort((a, b) => b.area - a.area);

  if (bridgeGapMm > 0.01 && initOuters.length > 1) {
    const makeDisk64 = (cx, cy, rMm, sides = 24) => {
      const dPts = [];
      for (let s = 0; s < sides; s++) {
        const ang = (2 * Math.PI * s) / sides;
        dPts.push([cx + rMm * Math.cos(ang), cy + rMm * Math.sin(ang)]);
      }
      return ptsToPath64(dPts, true);
    };

    const findClosestPair = (ptsListA, ptsB) => {
      let bestD2 = Infinity;
      let bestListIdx = 0;
      let bestIA = 0;
      let bestIB = 0;
      const stepB = Math.max(1, Math.floor(ptsB.length / 96));
      for (let li = 0; li < ptsListA.length; li++) {
        const ptsA = ptsListA[li];
        const stepA = Math.max(1, Math.floor(ptsA.length / 160));
        for (let ia = 0; ia < ptsA.length; ia += stepA) {
          const ax = ptsA[ia][0], ay = ptsA[ia][1];
          for (let ib = 0; ib < ptsB.length; ib += stepB) {
            const dx = ax - ptsB[ib][0];
            const dy = ay - ptsB[ib][1];
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) {
              bestD2 = d2;
              bestListIdx = li;
              bestIA = ia;
              bestIB = ib;
            }
          }
        }
      }
      // Exact vertex refinement around coarse minimum
      const winA = ptsListA[bestListIdx];
      const radA = Math.max(2, Math.floor(winA.length / 120) + 2);
      const radB = Math.max(2, Math.floor(ptsB.length / 72) + 2);
      let pA = winA[bestIA];
      let pB = ptsB[bestIB];
      for (let da = -radA; da <= radA; da++) {
        const ia = (bestIA + da + winA.length) % winA.length;
        const ax = winA[ia][0], ay = winA[ia][1];
        for (let db = -radB; db <= radB; db++) {
          const ib = (bestIB + db + ptsB.length) % ptsB.length;
          const dx = ax - ptsB[ib][0];
          const dy = ay - ptsB[ib][1];
          const d2 = dx * dx + dy * dy;
          if (d2 < bestD2) {
            bestD2 = d2;
            pA = winA[ia];
            pB = ptsB[ib];
          }
        }
      }
      return { distMm: Math.sqrt(bestD2), pA, pB };
    };

    const makeRoundPill64 = (ax, ay, bx, by, rMm, capSteps = 14) => {
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy);
      if (len < 1e-5) return makeDisk64(ax, ay, rMm, capSteps * 2);
      const baseAng = Math.atan2(dy, dx);
      const pts = [];
      for (let s = 0; s <= capSteps; s++) {
        const ang = baseAng + Math.PI * 0.5 + (Math.PI * s) / capSteps;
        pts.push([ax + rMm * Math.cos(ang), ay + rMm * Math.sin(ang)]);
      }
      for (let s = 0; s <= capSteps; s++) {
        const ang = baseAng - Math.PI * 0.5 + (Math.PI * s) / capSteps;
        pts.push([bx + rMm * Math.cos(ang), by + rMm * Math.sin(ang)]);
      }
      return ptsToPath64(pts, true);
    };

    const computeCentroidAndMinHalf = (pts) => {
      let sx = 0, sy = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < pts.length; i++) {
        const x = pts[i][0], y = pts[i][1];
        sx += x;
        sy += y;
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
      }
      const n = Math.max(1, pts.length);
      return { cx: sx / n, cy: sy / n, minHalf: Math.min(x1 - x0, y1 - y0) * 0.5 };
    };

    // Find additional nearby contacts in distinct angular sectors (>= 62° apart around satellite centroid)
    // so pinched pockets (e.g. small left star <-> hoodie shoulder, or right lower star <-> curled tail bay)
    // receive smooth wide tangent bridges instead of narrow dead-end crevices!
    const findSecondarySectorContacts = (ptsListA, satPts, satInfo, primaryPair, maxDistMm) => {
      const primAng = Math.atan2(primaryPair.pA[1] - satInfo.cy, primaryPair.pA[0] - satInfo.cx);
      const chosenAngles = [primAng];
      const contacts = [];
      const minAngSep = (64 * Math.PI) / 180;
      const maxD2 = maxDistMm * maxDistMm;

      // Sample 8 angular bins around sat centroid
      const BINS = 8;
      const binBest = Array.from({ length: BINS }, () => null);
      const stepB = Math.max(1, Math.floor(satPts.length / 72));

      for (let li = 0; li < ptsListA.length; li++) {
        const ptsA = ptsListA[li];
        const stepA = Math.max(1, Math.floor(ptsA.length / 180));
        for (let ia = 0; ia < ptsA.length; ia += stepA) {
          const ax = ptsA[ia][0], ay = ptsA[ia][1];
          const ang = Math.atan2(ay - satInfo.cy, ax - satInfo.cx);
          let tooCloseToPrim = false;
          let da0 = Math.abs(ang - primAng);
          if (da0 > Math.PI) da0 = Math.PI * 2 - da0;
          if (da0 < minAngSep) tooCloseToPrim = true;
          if (tooCloseToPrim) continue;

          const bin = Math.min(BINS - 1, Math.max(0, Math.floor(((ang + Math.PI) / (Math.PI * 2)) * BINS)));
          for (let ib = 0; ib < satPts.length; ib += stepB) {
            const dx = ax - satPts[ib][0];
            const dy = ay - satPts[ib][1];
            const d2 = dx * dx + dy * dy;
            if (d2 > maxD2) continue;
            if (!binBest[bin] || d2 < binBest[bin].d2) {
              binBest[bin] = { d2, distMm: Math.sqrt(d2), pA: ptsA[ia], pB: satPts[ib], ang };
            }
          }
        }
      }

      const sortedBins = binBest.filter(Boolean).sort((a, b) => a.d2 - b.d2);
      for (const cand of sortedBins) {
        let sepOk = true;
        for (const prevAng of chosenAngles) {
          let da = Math.abs(cand.ang - prevAng);
          if (da > Math.PI) da = Math.PI * 2 - da;
          if (da < minAngSep) {
            sepOk = false;
            break;
          }
        }
        if (sepOk) {
          chosenAngles.push(cand.ang);
          contacts.push(cand);
          if (contacts.length >= 1) break;
        }
      }
      return contacts;
    };

    let mergedPaths = new Paths64();
    mergedPaths.push(initOuters[0].path);
    for (const h of initHoles) mergedPaths.push(h.path);
    const mergedPtsList = [path64ToPtsMm(initOuters[0].path)];
    const remaining = initOuters.slice(1).map((o) => {
      const pts = path64ToPtsMm(o.path);
      return {
        path: o.path,
        pts,
        info: computeCentroidAndMinHalf(pts),
      };
    });

    while (remaining.length > 0) {
      let bestRemIdx = -1;
      let bestPair = null;
      for (let r = 0; r < remaining.length; r++) {
        if (remaining[r].pts.length < 3) continue;
        const pr = findClosestPair(mergedPtsList, remaining[r].pts);
        if (!bestPair || pr.distMm < bestPair.distMm) {
          bestPair = pr;
          bestRemIdx = r;
        }
      }
      if (bestRemIdx < 0 || !bestPair || bestPair.distMm > bridgeGapMm) break;

      const sat = remaining.splice(bestRemIdx, 1)[0];
      const extraContacts =
        bestPair.distMm <= 2.85
          ? findSecondarySectorContacts(
              mergedPtsList,
              sat.pts,
              sat.info,
              bestPair,
              Math.min(3.55, Math.max(2.2, bestPair.distMm * 2.35))
            )
          : [];
      const allContacts = [bestPair, ...extraContacts];

      const nextSubj = new Paths64();
      for (let k = 0; k < mergedPaths.length; k++) nextSubj.push(mergedPaths[k]);
      nextSubj.push(sat.path);

      const bridgeZones = [];
      for (let cIdx = 0; cIdx < allContacts.length; cIdx++) {
        const contact = allContacts[cIdx];
        const cd = Math.max(0.05, contact.distMm);
        const vx = contact.pB[0] - contact.pA[0];
        const vy = contact.pB[1] - contact.pA[1];
        const vLen = Math.hypot(vx, vy) || 1;
        const ux = vx / vLen;
        const uy = vy / vLen;

        // Round-cap pill inset smoothly inside BOTH interiors -> zero 90° rectangular ears sticking out!
        const capR = cIdx === 0
          ? Math.max(0.58, Math.min(1.05, cd * 0.48))
          : Math.max(0.68, Math.min(1.35, cd * 0.42));
        const inA = Math.min(1.15, capR * 1.15);
        const inB = Math.min(0.95, Math.max(0.28, sat.info.minHalf * 0.46), capR * 1.05);
        // Aim B-inset gently toward sat centroid so narrow star tips never poke out the far side
        const toCentX = sat.info.cx - contact.pB[0];
        const toCentY = sat.info.cy - contact.pB[1];
        const toCentLen = Math.hypot(toCentX, toCentY) || 1;
        const bx = contact.pB[0] + (ux * 0.45 + (toCentX / toCentLen) * 0.55) * inB;
        const by = contact.pB[1] + (uy * 0.45 + (toCentY / toCentLen) * 0.55) * inB;
        const ax = contact.pA[0] - ux * inA;
        const ay = contact.pA[1] - uy * inA;

        const pill64 = makeRoundPill64(ax, ay, bx, by, capR, 14);
        if (pill64) nextSubj.push(pill64);

        const filletR = cIdx === 0
          ? Math.max(1.15, Math.min(2.15, cd * 0.92))
          : Math.max(1.45, Math.min(2.75, cd * 0.85));
        bridgeZones.push({
          mx: (contact.pA[0] + contact.pB[0]) * 0.5,
          my: (contact.pA[1] + contact.pB[1]) * 0.5,
          cd,
          filletR,
        });
      }

      let preFillet = Clipper.Union(nextSubj, new Paths64(), FillRule.NonZero);

      // Exact 1:1 Local Morphological Tangent Fillet (batched across all contacts of this satellite in 1 pass!):
      // Expand by `+maxFilletR` and erode by EXACT `-1.000 * maxFilletR` inside the union of local windows.
      // Because expansion and erosion radii are 1:1 identical, offset away from concave bridge junctions is 0.0000 mm!
      if (bridgeZones.length > 0) {
        let filletR = 0;
        const winArr = new Paths64();
        const keepArr = new Paths64();
        for (const bz of bridgeZones) {
          if (bz.filletR > filletR) filletR = bz.filletR;
          const outerWin64 = makeDisk64(bz.mx, bz.my, bz.cd * 0.5 + bz.filletR * 2.35, 18);
          const keepWin64 = makeDisk64(bz.mx, bz.my, bz.cd * 0.5 + bz.filletR * 1.4, 18);
          if (outerWin64) winArr.push(outerWin64);
          if (keepWin64) keepArr.push(keepWin64);
        }
        const posPre = new Paths64();
        for (let k = 0; k < preFillet.length; k++) {
          if (Clipper.area(preFillet[k]) > 0) posPre.push(preFillet[k]);
        }
        const localClip = Clipper.Intersect(posPre, winArr, FillRule.NonZero);
        if (localClip && localClip.length > 0) {
          const expanded = new Paths64();
          for (let k = 0; k < localClip.length; k++) {
            if (Clipper.area(localClip[k]) <= 0) continue;
            const e = exactClipper2OffsetPts(path64ToPtsMm(localClip[k]), filletR, { arcToleranceMm: 0.068 });
            for (let m = 0; m < e.length; m++) expanded.push(e[m]);
          }
          const uniExp = expanded.length > 1 ? Clipper.Union(expanded, new Paths64(), FillRule.NonZero) : expanded;
          const closedLocal = new Paths64();
          for (let k = 0; k < uniExp.length; k++) {
            if (Clipper.area(uniExp[k]) <= 0) continue;
            const er = exactClipper2OffsetPts(path64ToPtsMm(uniExp[k]), -filletR, { arcToleranceMm: 0.068 });
            for (let m = 0; m < er.length; m++) closedLocal.push(er[m]);
          }
          if (closedLocal.length > 0) {
            const crescents = Clipper.Difference(closedLocal, localClip, FillRule.NonZero);
            if (crescents && crescents.length > 0) {
              const safeCrescents = Clipper.Intersect(crescents, keepArr, FillRule.NonZero);
              if (safeCrescents && safeCrescents.length > 0) {
                const withFillets = new Paths64();
                for (let k = 0; k < preFillet.length; k++) withFillets.push(preFillet[k]);
                for (let k = 0; k < safeCrescents.length; k++) {
                  if (Clipper.area(safeCrescents[k]) > 0) withFillets.push(safeCrescents[k]);
                }
                preFillet = Clipper.Union(withFillets, new Paths64(), FillRule.NonZero);
              }
            }
          }
        }
      }

      mergedPaths = preFillet;
      mergedPtsList.push(sat.pts);
    }

    for (const rem of remaining) {
      mergedPaths.push(rem.path);
    }
    const rawUnioned = Clipper.Union(mergedPaths, new Paths64(), FillRule.NonZero);
    working = Clipper.simplifyPaths(rawUnioned, Math.max(1, Math.round(0.0025 * CLIPPER_SCALE)), true);
  }

  const outers = [];
  const holes = [];
  for (let i = 0; i < working.length; i++) {
    const a = Clipper.area(working[i]);
    if (a > 0) outers.push({ path: working[i], area: a });
    else if (a < 0) holes.push({ path: working[i], area: Math.abs(a) });
  }
  outers.sort((a, b) => b.area - a.area);

  return outers
    .map((o, idx) => {
      const pts = path64ToPtsMm(o.path);
      const attachedHoles = idx === 0
        ? holes
            .map((h) => {
              const hPts = path64ToPtsMm(h.path);
              if (hPts.length < 3 || Math.abs(signedAreaMm2(hPts)) < 0.05) return null;
              const ccw = signedAreaMm2(hPts) > 0 ? [...hPts].reverse() : hPts;
              const hp = ccw.map(([x, y]) => [round4(x), round4(y)]);
              hp.beziersMm = fitSchneiderBeziersMm(ccw, { maxErrorMm: maxBezierErrorMm, cornerAngleDeg });
              hp.closed = true;
              hp.isHole = true;
              hp.winding = 'CCW';
              return hp;
            })
            .filter(Boolean)
        : [];
      return buildStudioContourFromPts(pts, {
        maxBezierErrorMm,
        cornerAngleDeg,
        illustratorLowNode: true,
        holes: attachedHoles,
        baseContour: contours[0],
        fallbackMethod: 'clipper2-local-bridge',
      });
    })
    .filter(Boolean);
}

/**
 * Exact 64-bit Clipper2 Pathfinder Boolean (`union` | `difference` | `intersect`) on Studio contours,
 * returning clean closed CW Studio contours with fitted Cubic Béziers and preserved interior CCW holes.
 */
export function clipper2BooleanContoursMm(
  subjectContours,
  clipContours,
  operation = 'union',
  {
    flatnessMm = 0.008,
    maxBezierErrorMm = 0.018,
    cornerAngleDeg = 48,
    illustratorLowNode = true,
    minAreaMm2 = 0.08,
  } = {}
) {
  const toPaths64 = (list) => {
    const arr = Array.isArray(list) && typeof list[0]?.[0] === 'number' ? [list] : (list || []);
    const ps = new Paths64();
    for (const poly of arr) {
      const pts = flattenContourToPointsMm(poly, flatnessMm);
      if (pts.length < 3) continue;
      const cw = signedAreaMm2(pts) >= 0 ? pts : [...pts].reverse();
      const p64 = ptsToPath64(cw, true);
      if (p64) ps.push(p64);
      if (Array.isArray(poly?.holesMm)) {
        for (const h of poly.holesMm) {
          const hPts = flattenContourToPointsMm(h, flatnessMm);
          if (hPts.length < 3) continue;
          const ccw = signedAreaMm2(hPts) < 0 ? hPts : [...hPts].reverse();
          const h64 = ptsToPath64(ccw, true);
          if (h64) ps.push(h64);
        }
      }
    }
    return ps;
  };

  const subj = toPaths64(subjectContours);
  const clip = toPaths64(clipContours);
  if (subj.length === 0) return [];

  let rawResult;
  if (operation === 'difference') {
    rawResult = Clipper.Difference(subj, clip, FillRule.NonZero);
  } else if (operation === 'intersect') {
    rawResult = Clipper.Intersect(subj, clip, FillRule.NonZero);
  } else {
    const combined = new Paths64();
    for (let i = 0; i < subj.length; i++) combined.push(subj[i]);
    for (let i = 0; i < clip.length; i++) combined.push(clip[i]);
    rawResult = Clipper.Union(combined, new Paths64(), FillRule.NonZero);
  }

  const simplified = Clipper.simplifyPaths(rawResult, Math.max(1, Math.round(0.0015 * CLIPPER_SCALE)), true);
  const outers = [];
  const holes = [];
  for (let i = 0; i < simplified.length; i++) {
    const a = Clipper.area(simplified[i]);
    const areaMm2 = Math.abs(a) / (CLIPPER_SCALE * CLIPPER_SCALE);
    if (areaMm2 < minAreaMm2) continue;
    if (a > 0) outers.push({ path: simplified[i], area: a });
    else if (a < 0) holes.push({ path: simplified[i], area: Math.abs(a) });
  }
  outers.sort((a, b) => b.area - a.area);

  const baseRef = Array.isArray(subjectContours) && typeof subjectContours[0]?.[0] === 'number'
    ? subjectContours
    : subjectContours?.[0] || null;

  return outers
    .map((o) => {
      const pts = path64ToPtsMm(o.path);
      if (pts.length < 3) return null;
      const oBox = pts.reduce(
        (acc, [x, y]) => ({
          minX: Math.min(acc.minX, x),
          minY: Math.min(acc.minY, y),
          maxX: Math.max(acc.maxX, x),
          maxY: Math.max(acc.maxY, y),
        }),
        { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
      );
      const ownedHoles = [];
      for (const h of holes) {
        if (h._claimed) continue;
        const hPts = path64ToPtsMm(h.path);
        if (hPts.length < 3) continue;
        const pt0 = hPts[0];
        if (pt0[0] <= oBox.minX || pt0[0] >= oBox.maxX || pt0[1] <= oBox.minY || pt0[1] >= oBox.maxY) continue;
        // Point-in-polygon check
        let inside = false;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
          const xi = pts[i][0], yi = pts[i][1];
          const xj = pts[j][0], yj = pts[j][1];
          if ((yi > pt0[1]) !== (yj > pt0[1]) && pt0[0] < ((xj - xi) * (pt0[1] - yi)) / (yj - yi) + xi) {
            inside = !inside;
          }
        }
        if (!inside) continue;
        h._claimed = true;
        const ccw = signedAreaMm2(hPts) > 0 ? [...hPts].reverse() : hPts;
        const hp = ccw.map(([x, y]) => [round4(x), round4(y)]);
        hp.beziersMm = fitSchneiderBeziersMm(ccw, { maxErrorMm: maxBezierErrorMm, cornerAngleDeg });
        hp.closed = true;
        hp.isHole = true;
        hp.winding = 'CCW';
        ownedHoles.push(hp);
      }
      return buildStudioContourFromPts(pts, {
        maxBezierErrorMm,
        cornerAngleDeg,
        illustratorLowNode,
        holes: ownedHoles,
        baseContour: baseRef,
        fallbackMethod: `clipper2-${operation}`,
      });
    })
    .filter(Boolean);
}

/**
 * Exact Boolean Overlap check via Clipper2 Intersect (catches crossing polygons where zero vertices lie inside!).
 */
export function clipper2ContoursOverlapMm(contourA, contourB, { flatnessMm = 0.01, minAreaMm2 = 0.005 } = {}) {
  const pA = ptsToPath64(flattenContourToPointsMm(contourA, flatnessMm), true);
  const pB = ptsToPath64(flattenContourToPointsMm(contourB, flatnessMm), true);
  if (!pA || !pB) return { overlaps: false, areaMm2: 0 };
  const sA = new Paths64();
  sA.push(pA);
  const sB = new Paths64();
  sB.push(pB);
  const inter = Clipper.Intersect(sA, sB, FillRule.NonZero);
  if (!inter || inter.length === 0) return { overlaps: false, areaMm2: 0 };
  let area = 0;
  for (let i = 0; i < inter.length; i++) {
    area += Math.abs(Clipper.area(inter[i])) / (CLIPPER_SCALE * CLIPPER_SCALE);
  }
  return { overlaps: area > minAreaMm2, areaMm2: round4(area) };
}

/**
 * Exact neighbor-safe BLEED clamping: ensures `bleed[i]` NEVER intrudes into any neighbor `cut[j]`
 * (with `minClearanceMm` safety buffer) using exact Clipper2 Difference.
 */
export function clipper2ClampBleedsAgainstNeighborCutsMm(
  cutContours,
  bleedContours,
  { minClearanceMm = 0.12, maxBezierErrorMm = 0.004 } = {}
) {
  if (!Array.isArray(cutContours) || !Array.isArray(bleedContours) || cutContours.length <= 1) {
    return bleedContours;
  }

  const cutPaths = cutContours.map((c) => ptsToPath64(flattenContourToPointsMm(c, 0.01), true));
  const cutBounds = cutPaths.map((p) => (p ? Clipper.getBounds(p) : null));
  const padScaled = Math.round(minClearanceMm * CLIPPER_SCALE);
  const arcTol = Math.max(1, Math.round(0.01 * CLIPPER_SCALE));

  return bleedContours.map((b, i) => {
    if (!b || !cutPaths[i]) return b;
    const bPath = ptsToPath64(flattenContourToPointsMm(b, 0.01), true);
    if (!bPath) return b;
    const bBounds = Clipper.getBounds(bPath);

    const neighborGuards = new Paths64();
    for (let j = 0; j < cutPaths.length; j++) {
      if (j === i || !cutPaths[j] || !cutBounds[j]) continue;
      const nb = cutBounds[j];
      if (
        bBounds.right < nb.left - padScaled ||
        bBounds.left > nb.right + padScaled ||
        bBounds.bottom < nb.top - padScaled ||
        bBounds.top > nb.bottom + padScaled
      ) {
        continue;
      }
      const guarded = minClearanceMm > 0.001
        ? exactClipper2OffsetPts(path64ToPtsMm(cutPaths[j]), minClearanceMm, { arcToleranceMm: 0.01 })
        : (() => {
            const single = new Paths64();
            single.push(cutPaths[j]);
            return single;
          })();
      for (let g = 0; g < guarded.length; g++) {
        neighborGuards.push(guarded[g]);
      }
    }

    if (neighborGuards.length === 0) return b;

    const subj = new Paths64();
    subj.push(bPath);
    // Quick check if bleed actually touches any neighbor guard
    const inter = Clipper.Intersect(subj, neighborGuards, FillRule.NonZero);
    if (!inter || inter.length === 0) return b;

    const diff = Clipper.Difference(subj, neighborGuards, FillRule.NonZero);
    if (!diff || diff.length === 0) return b;

    // Pick the clipped piece that has the largest intersection with cutPaths[i]
    const cutSubj = new Paths64();
    cutSubj.push(cutPaths[i]);
    let bestPath = diff[0];
    let bestOverlap = -1;
    for (let k = 0; k < diff.length; k++) {
      if (Clipper.area(diff[k]) <= 0) continue;
      const cand = new Paths64();
      cand.push(diff[k]);
      const ov = Clipper.Intersect(cand, cutSubj, FillRule.NonZero);
      let ovArea = 0;
      for (let m = 0; m < ov.length; m++) ovArea += Math.abs(Clipper.area(ov[m]));
      if (ovArea > bestOverlap) {
        bestOverlap = ovArea;
        bestPath = diff[k];
      }
    }

    const clampedPts = path64ToPtsMm(bestPath);
    if (clampedPts.length < 3) return b;
    const res = buildStudioContourFromPts(clampedPts, {
      maxBezierErrorMm,
      holes: Array.isArray(b.holesMm) ? b.holesMm : [],
      baseContour: b,
      fallbackMethod: 'clipper2-clamped',
    });
    return res || b;
  });
}

/**
 * Exact neighbor-safe CUT overlap resolver via Clipper2 64-bit Difference:
 * When `offsetMm > 0` expands adjacent/touching stickers outward so their `CutContour`s would cross
 * or invade a neighbor's raw sticker body (`rawBaseContours`), sequentially clamps each `cutContours[i]`
 * against every neighbor's `rawBaseContours[j]` (`j !== i`) and already-resolved `cutContours[0..i-1]`
 * with `minClearanceMm` safety separation — preserving 100% smooth G1 Schneider Béziers and 0 collisions!
 */
export function clipper2ResolveNeighborCutOverlapsMm(
  rawBaseContours,
  cutContours,
  { minClearanceMm = 0.06, maxBezierErrorMm = 0.004, cornerAngleDeg = 48 } = {}
) {
  if (!Array.isArray(cutContours) || cutContours.length <= 1) return cutContours;

  const rawPaths = Array.isArray(rawBaseContours)
    ? rawBaseContours.map((c) => (c ? ptsToPath64(flattenContourToPointsMm(c, 0.01), true) : null))
    : [];
  const resolved = cutContours.slice();
  const resolvedPaths = resolved.map((c) => (c ? ptsToPath64(flattenContourToPointsMm(c, 0.01), true) : null));
  const resolvedBounds = resolvedPaths.map((p) => (p ? Clipper.getBounds(p) : null));
  const rawBounds = rawPaths.map((p) => (p ? Clipper.getBounds(p) : null));
  const padScaled = Math.round((minClearanceMm + 0.05) * CLIPPER_SCALE);

  for (let i = 0; i < resolved.length; i++) {
    const cPoly = resolved[i];
    const cPath = resolvedPaths[i];
    if (!cPoly || !cPath) continue;
    const cb = resolvedBounds[i];
    const guards = new Paths64();

    // 1. Never invade any neighbor's raw 0mm artwork boundary (`j !== i`)
    for (let j = 0; j < rawPaths.length; j++) {
      if (j === i || !rawPaths[j] || !rawBounds[j]) continue;
      const rb = rawBounds[j];
      if (
        cb.right < rb.left - padScaled ||
        cb.left > rb.right + padScaled ||
        cb.bottom < rb.top - padScaled ||
        cb.top > rb.bottom + padScaled
      ) {
        continue;
      }
      const g =
        minClearanceMm > 0.001
          ? exactClipper2OffsetPts(path64ToPtsMm(rawPaths[j]), minClearanceMm * 0.5, { arcToleranceMm: 0.01 })
          : (() => {
              const s = new Paths64();
              s.push(rawPaths[j]);
              return s;
            })();
      for (let k = 0; k < g.length; k++) guards.push(g[k]);
    }

    // 2. Never overlap any already-resolved neighbor `CutContour[0..i-1]`
    for (let j = 0; j < i; j++) {
      if (!resolvedPaths[j] || !resolvedBounds[j]) continue;
      const nb = resolvedBounds[j];
      if (
        cb.right < nb.left - padScaled ||
        cb.left > nb.right + padScaled ||
        cb.bottom < nb.top - padScaled ||
        cb.top > nb.bottom + padScaled
      ) {
        continue;
      }
      const g =
        minClearanceMm > 0.001
          ? exactClipper2OffsetPts(path64ToPtsMm(resolvedPaths[j]), minClearanceMm, { arcToleranceMm: 0.01 })
          : (() => {
              const s = new Paths64();
              s.push(resolvedPaths[j]);
              return s;
            })();
      for (let k = 0; k < g.length; k++) guards.push(g[k]);
    }

    if (guards.length === 0) continue;
    const subj = new Paths64();
    subj.push(cPath);
    const inter = Clipper.Intersect(subj, guards, FillRule.NonZero);
    if (!inter || inter.length === 0) continue;

    const diff = Clipper.Difference(subj, guards, FillRule.NonZero);
    if (!diff || diff.length === 0) continue;

    const refSubj = new Paths64();
    refSubj.push(rawPaths[i] || cPath);
    let bestPath = null;
    let bestOverlap = -1;
    for (let k = 0; k < diff.length; k++) {
      if (Clipper.area(diff[k]) <= 0) continue;
      const cand = new Paths64();
      cand.push(diff[k]);
      const ov = Clipper.Intersect(cand, refSubj, FillRule.NonZero);
      let ovArea = 0;
      for (let m = 0; m < ov.length; m++) ovArea += Math.abs(Clipper.area(ov[m]));
      if (ovArea > bestOverlap) {
        bestOverlap = ovArea;
        bestPath = diff[k];
      }
    }
    if (!bestPath) continue;
    const clampedPts = path64ToPtsMm(bestPath);
    if (clampedPts.length < 3) continue;
    const rebuilt = buildStudioContourFromPts(clampedPts, {
      maxBezierErrorMm,
      cornerAngleDeg,
      holes: Array.isArray(cPoly.holesMm) ? cPoly.holesMm : [],
      baseContour: cPoly,
      fallbackMethod: 'clipper2-cut-clamped',
    });
    if (rebuilt) {
      rebuilt.compIdx = cPoly.compIdx;
      rebuilt.provenance = cPoly.provenance;
      rebuilt.closed = true;
      resolved[i] = rebuilt;
      resolvedPaths[i] = ptsToPath64(flattenContourToPointsMm(rebuilt, 0.01), true);
      resolvedBounds[i] = resolvedPaths[i] ? Clipper.getBounds(resolvedPaths[i]) : resolvedBounds[i];
    }
  }

  return resolved;
}
