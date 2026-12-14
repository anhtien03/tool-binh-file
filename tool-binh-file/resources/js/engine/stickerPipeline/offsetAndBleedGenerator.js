/**
 * Sticker Pipeline V3 — Stage 6: Separated Clipper2 64-bit Offset & Bleed Generator
 *
 * Strictly separated from detection (Stages 1–4): operates purely on 0mm `detectedModels`
 * so slider changes to `offsetMm`, `bleedOffsetMm`, `shapeMode`, or `perStickerOverrides`
 * execute standalone in `< 15 ms` without re-segmenting or re-tracing pixels.
 *
 * Implements User Decision #2 — Offset-First, Minimal-Local-Bridge-If-Disjoint:
 *  1. Respects `perStickerOverrides[model.groupId]` (`hidden`, `offsetMm`, `shapeMode`),
 *     preserving `cutPoly.compIdx = model.groupId` stably even when earlier stickers are hidden.
 *  2. Offsets `primaryOuterMm` and all `satelliteOutersMm` simultaneously by `localOffsetMm`,
 *     then unions overlapping polygons via `clipper2UnionContoursMm(..., { bridgeGapMm: 0 })`.
 *  3. If `satelliteOutersMm` remain disjoint after `localOffsetMm` (e.g. `localOffsetMm === 0`),
 *     connects them into 1 single closed peel-safe contour via `clipper2BridgeSatellitesLocallyMm`
 *     (`bridgeGapMm: Math.max(0.65, model.maxBridgeGapMm || 0)`), keeping opposite concavities untouched.
 *  4. Offsets `verifiedHolesMm` inward by `-localOffsetMm`, unions any touching holes, and enforces
 *     `CCW` winding + `.beziersMm` strictly inside parent outer contour.
 *  5. Resolves neighbor Cut overlaps (`clipper2ResolveNeighborCutOverlapsMm`), applies `shapeMode`,
 *     and generates neighbor-clamped `bleedContours` via Clipper2.
 *
 * 100% pure browser/WebWorker/Node JS (zero Node built-ins, zero Buffer).
 */

import {
  clipper2OffsetContourMm,
  clipper2UnionContoursMm,
  clipper2BridgeSatellitesLocallyMm,
  clipper2GenerateBleedFromCutMm,
  clipper2ClampBleedsAgainstNeighborCutsMm,
  clipper2ResolveNeighborCutOverlapsMm,
  clipper2ContoursOverlapMm,
  flattenContourToPointsMm,
  fitSchneiderBeziersMm,
} from '../clipper2GeometryEngine.js';
import { tessellateAndVerifyContourMm } from '../productionBleedSafetyH22.js';
import {
  signedAreaMm2,
  computePolyBboxMm,
  pointInPolygonMm,
} from './outerContourExtractor.js';
import {
  buildExactRoundedRectContourMm,
  detectAndHarmonizeCanonicalSheetShapes,
} from './canonicalShapeFitter.js';

function distanceToCutSegmentMm(point, start, end) {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq > 0
    ? Math.max(0, Math.min(1, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / lengthSq))
    : 0;
  return Math.hypot(point[0] - start[0] - t * dx, point[1] - start[1] - t * dy);
}

function isShortCutBacktrack(point, index, ring) {
  const previous = ring[(index + ring.length - 1) % ring.length];
  const next = ring[(index + 1) % ring.length];
  const ux = point[0] - previous[0], uy = point[1] - previous[1];
  const vx = next[0] - point[0], vy = next[1] - point[1];
  const before = Math.hypot(ux, uy), after = Math.hypot(vx, vy);
  return Math.min(before, after) <= 0.12 && ux * vx + uy * vy < -0.8 * before * after &&
    distanceToCutSegmentMm(point, previous, next) <= 0.1;
}

// For a cubic A*t³+B*t²+C*t+D, a loop requires two distinct parameters
// t,u inside (0,1) with A*(t²+tu+u²)+B*(t+u)+C = 0.
export function hasInteriorLoop(start, { c1, c2, to }) {
  const cx = 3 * (c1[0] - start[0]), cy = 3 * (c1[1] - start[1]);
  const bx = 3 * (c2[0] - c1[0]) - cx, by = 3 * (c2[1] - c1[1]) - cy;
  const ax = to[0] - start[0] - bx - cx, ay = to[1] - start[1] - by - cy;
  const det = ax * by - ay * bx;
  if (Math.abs(det) < 1e-12) return false;
  const sum = (ay * cx - ax * cy) / det;
  const discriminant = 4 * (bx * cy - by * cx) / det - 3 * sum * sum;
  if (discriminant <= 0) return false;
  const span = Math.sqrt(discriminant);
  return sum > span && sum + span < 2;
}

export function repairRasterCubicLoops(cut) {
  const commands = cut?.beziersMm;
  if (!commands?.length) return cut;
  let repaired;
  for (let i = 1; i < commands.length; i++) {
    const cmd = commands[i];
    const start = commands[i - 1].to;
    if (cmd.type !== 'C' || !hasInteriorLoop(start, cmd)) continue;
    const chord = Math.hypot(cmd.to[0] - start[0], cmd.to[1] - start[1]);
    if (chord < 1e-5) return cut;
    // Limit both handles to one third of the chord, preserving tangent directions.
    const shorten = (anchor, handle) => {
      const dx = handle[0] - anchor[0], dy = handle[1] - anchor[1];
      const scale = Math.min(1, chord / (3 * Math.hypot(dx, dy)));
      return [anchor[0] + scale * dx, anchor[1] + scale * dy];
    };
    const candidate = { ...cmd, c1: shorten(start, cmd.c1), c2: shorten(cmd.to, cmd.c2) };
    // Both spans must stay in a narrow strip around the same chord.
    const original = flattenContourToPointsMm({ beziersMm: [{ type: 'M', to: start }, cmd] }, 0.001);
    if ([...original, candidate.c1, candidate.c2].some(p => distanceToCutSegmentMm(p, start, cmd.to) > 0.04)) return cut;
    repaired ??= commands.slice();
    repaired[i] = candidate;
  }
  if (!repaired) return cut;
  const checked = tessellateAndVerifyContourMm({ beziersMm: repaired }, { flatnessMm: 0.002 });
  if (!checked.valid) return cut;
  const out = Object.assign(cut.slice(), cut, { beziersMm: repaired });
  out.splice(0, out.length, ...checked.poly);
  return out;
}

function regularizeRasterCutBacktracks(cut, cornerAngleDeg) {
  const commands = cut?.beziersMm;
  if (!commands?.some((command, index) => index > 0 && command.to && commands[index - 1].to &&
      Math.hypot(command.to[0] - commands[index - 1].to[0], command.to[1] - commands[index - 1].to[1]) <= 0.14)) {
    return cut;
  }
  const tessellation = { flatnessMm: 0.008 };
  const source = tessellateAndVerifyContourMm(cut, tessellation);
  if (!source.valid || !source.poly.some(isShortCutBacktrack)) return cut;

  let cleaned = source.poly;
  for (let pass = 0; pass < 3; pass++) {
    const next = cleaned.filter((point, index, ring) => !isShortCutBacktrack(point, index, ring));
    if (next.length < 3 || next.length === cleaned.length) break;
    cleaned = next;
  }
  const beziersMm = fitSchneiderBeziersMm(cleaned, { maxErrorMm: 0.02, cornerAngleDeg, illustratorLowNode: true });
  const fitted = tessellateAndVerifyContourMm({ beziersMm, closed: true }, tessellation);
  if (!fitted.valid || fitted.poly.filter(isShortCutBacktrack).length >= source.poly.filter(isShortCutBacktrack).length) {
    return cut;
  }
  const withinTolerance = (samples, ring) => samples.every((point) => ring.some((start, index) =>
    distanceToCutSegmentMm(point, start, ring[(index + 1) % ring.length]) <= 0.12));
  if (!withinTolerance(source.poly, fitted.poly) || !withinTolerance(fitted.poly, source.poly)) return cut;

  const out = Object.assign(cut.slice(), cut, { beziersMm });
  out.splice(0, out.length, ...fitted.poly);
  return out;
}

/**
 * Reverse a Studio contour (and its Bezier commands) to enforce CCW winding (`signedArea < 0`) for interior holes.
 */
export function ensureHoleCcw(holePoly, maxErrorMm = 0.015, cornerAngleDeg = 52) {
  if (!Array.isArray(holePoly) || holePoly.length < 3) return null;
  const sArea = signedAreaMm2(holePoly);
  if (sArea < 0) {
    if (!Array.isArray(holePoly.beziersMm) || holePoly.beziersMm.length < 2) {
      holePoly.beziersMm = fitSchneiderBeziersMm(holePoly, { maxErrorMm, cornerAngleDeg });
    }
    holePoly.isHole = true;
    holePoly.winding = 'CCW';
    holePoly.closed = true;
    return holePoly;
  }

  const rev = [...holePoly].reverse();
  const revBez = [];
  if (Array.isArray(holePoly.beziersMm) && holePoly.beziersMm.length >= 2) {
    const segs = [];
    let cur = null;
    for (let i = 0; i < holePoly.beziersMm.length; i++) {
      const cmd = holePoly.beziersMm[i];
      if (cmd.type === 'M' && cmd.to) cur = cmd.to;
      else if (cmd.type === 'L' && cur && cmd.to) {
        segs.push({ type: 'L', from: cur, to: cmd.to });
        cur = cmd.to;
      } else if (cmd.type === 'C' && cur && cmd.c1 && cmd.c2 && cmd.to) {
        segs.push({ type: 'C', from: cur, c1: cmd.c1, c2: cmd.c2, to: cmd.to });
        cur = cmd.to;
      }
    }
    if (segs.length > 0) {
      revBez.push({ type: 'M', to: [segs[segs.length - 1].to[0], segs[segs.length - 1].to[1]] });
      for (let s = segs.length - 1; s >= 0; s--) {
        const sg = segs[s];
        if (sg.type === 'L') revBez.push({ type: 'L', to: [sg.from[0], sg.from[1]] });
        else {
          revBez.push({
            type: 'C',
            c1: [sg.c2[0], sg.c2[1]],
            c2: [sg.c1[0], sg.c1[1]],
            to: [sg.from[0], sg.from[1]],
          });
        }
      }
    }
  }
  rev.beziersMm =
    revBez.length >= 2 ? revBez : fitSchneiderBeziersMm(rev, { maxErrorMm, cornerAngleDeg });
  rev.isHole = true;
  rev.winding = 'CCW';
  rev.closed = true;
  return rev;
}

/**
 * Geometric shape snap helper when user picks 'circle' | 'oval' | 'rect'.
 */
export function snapContourToGeometricShape(poly, shapeMode) {
  if (!shapeMode || shapeMode === 'auto' || !Array.isArray(poly) || poly.length < 3) return poly;
  const bb = computePolyBboxMm(poly);
  const bw = Number.isFinite(bb.width) ? bb.width : bb.maxX - bb.minX;
  const bh = Number.isFinite(bb.height) ? bb.height : bb.maxY - bb.minY;
  const cx = (bb.minX + bb.maxX) * 0.5;
  const cy = (bb.minY + bb.maxY) * 0.5;
  const rx = bw * 0.5;
  const ry = bh * 0.5;
  if (!(rx > 0.5 && ry > 0.5)) return poly;

  let out;
  if (shapeMode === 'rounded_rect') {
    const cornerR = Math.min(rx, ry) * 0.26;
    out = buildExactRoundedRectContourMm(cx, cy, bw, bh, cornerR, poly);
  } else if (shapeMode === 'rect') {
    out = [
      [bb.minX, bb.minY],
      [bb.maxX, bb.minY],
      [bb.maxX, bb.maxY],
      [bb.minX, bb.maxY],
    ];
    out.beziersMm = [
      { type: 'M', to: [bb.minX, bb.minY] },
      { type: 'L', to: [bb.maxX, bb.minY] },
      { type: 'L', to: [bb.maxX, bb.maxY] },
      { type: 'L', to: [bb.minX, bb.maxY] },
      { type: 'L', to: [bb.minX, bb.minY] },
    ];
  } else {
    const rX = shapeMode === 'circle' ? (rx + ry) * 0.5 : rx;
    const rY = shapeMode === 'circle' ? (rx + ry) * 0.5 : ry;
    const k = 0.5522847498;
    out = [];
    for (let i = 0; i < 64; i++) {
      const a = (2 * Math.PI * i) / 64;
      out.push([cx + rX * Math.cos(a), cy + rY * Math.sin(a)]);
    }
    out.beziersMm = [
      { type: 'M', to: [cx + rX, cy] },
      { type: 'C', c1: [cx + rX, cy + rY * k], c2: [cx + rX * k, cy + rY], to: [cx, cy + rY] },
      { type: 'C', c1: [cx - rX * k, cy + rY], c2: [cx - rX, cy + rY * k], to: [cx - rX, cy] },
      { type: 'C', c1: [cx - rX, cy - rY * k], c2: [cx - rX * k, cy - rY], to: [cx, cy - rY] },
      { type: 'C', c1: [cx + rX * k, cy - rY], c2: [cx + rX, cy - rY * k], to: [cx + rX, cy] },
    ];
  }

  // Keep only holes that remain strictly inside the snapped outer shape
  const outBox = computePolyBboxMm(out);
  const keptHoles = (poly.holesMm || []).filter((h) => {
    if (!Array.isArray(h) || h.length < 3) return false;
    const hb = computePolyBboxMm(h);
    if (
      hb.minX <= outBox.minX + 0.05 ||
      hb.maxX >= outBox.maxX - 0.05 ||
      hb.minY <= outBox.minY + 0.05 ||
      hb.maxY >= outBox.maxY - 0.05
    ) {
      return false;
    }
    return pointInPolygonMm(h[0], out) && pointInPolygonMm(h[Math.floor(h.length / 2)], out);
  });

  out.closed = true;
  out.winding = 'CW';
  out.holesMm = keptHoles;
  out.compIdx = poly.compIdx;
  out.groupId = poly.groupId;
  out.provenance = poly.provenance || 'PNG_ALPHA_CLIPPER2';
  return out;
}

function doAnyPolyBboxesOverlap(polys, padMm = 0) {
  if (!Array.isArray(polys) || polys.length <= 1) return false;
  const boxes = polys.map((p) => (p ? computePolyBboxMm(p) : null));
  for (let i = 0; i < boxes.length; i++) {
    const A = boxes[i];
    if (!A) continue;
    for (let j = i + 1; j < boxes.length; j++) {
      const B = boxes[j];
      if (!B) continue;
      if (
        !(
          A.maxX + padMm < B.minX ||
          B.maxX + padMm < A.minX ||
          A.maxY + padMm < B.minY ||
          B.maxY + padMm < A.minY
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

function isModelInsideAnotherHole(candPoly, allPolys, candIdx) {
  if (!Array.isArray(candPoly) || candPoly.length < 3) return false;
  const pt = candPoly[0];
  for (let i = 0; i < allPolys.length; i++) {
    if (i === candIdx) continue;
    const holes = allPolys[i]?.holesMm;
    if (!Array.isArray(holes) || holes.length === 0) continue;
    for (let h = 0; h < holes.length; h++) {
      if (pointInPolygonMm(pt, holes[h])) return true;
    }
  }
  return false;
}

function estimateMaxBboxGapToPrimaryMm(polys) {
  if (!Array.isArray(polys) || polys.length <= 1) return 0;
  const b0 = computePolyBboxMm(polys[0]);
  let maxGap = 0;
  for (let i = 1; i < polys.length; i++) {
    const bi = computePolyBboxMm(polys[i]);
    const dx = Math.max(0, b0.minX - bi.maxX, bi.minX - b0.maxX);
    const dy = Math.max(0, b0.minY - bi.maxY, bi.minY - b0.maxY);
    const d = Math.hypot(dx, dy) + Math.min(bi.width, bi.height) * 0.5;
    if (d > maxGap) maxGap = d;
  }
  return maxGap;
}

/**
 * Stage 6 Entry Point:
 * Generate exact Clipper2 CutContours + interior CCW Holes + neighbor-clamped BleedContours
 * directly from Stage 4 `detectedModels`.
 */
export function generateOffsetAndBleedFromModels(detectedModels, pageWmm, pageHmm, opts = {}) {
  const models = Array.isArray(detectedModels)
    ? detectedModels
    : Array.isArray(detectedModels?.detectedModels)
      ? detectedModels.detectedModels
      : [];

  if (models.length === 0 || !(pageWmm > 0) || !(pageHmm > 0)) {
    return { cutContours: [], bleedContours: [], rawBaseContours: [] };
  }

  const {
    offsetMm = 0,
    bleedOffsetMm = 1.5,
    mergeGapMm = 0.35,
    shapeMode = 'auto',
    detailMode = 'standard',
    simplifyMm = null,
    cornerAngleDeg: customCornerAngleDeg = null,
    perStickerOverrides = {},
    clampNeighborBleeds = true,
    tracedSizePx = null,
  } = opts;

  const isHighDetail = detailMode === 'high';
  const inferredMmPerPx =
    tracedSizePx && tracedSizePx.w > 0 && tracedSizePx.h > 0
      ? Math.max(pageWmm / tracedSizePx.w, pageHmm / tracedSizePx.h)
      : Number(models[0]?.mmPerPx) > 0
        ? Number(models[0].mmPerPx)
        : Math.max(pageWmm, pageHmm) / 1024;

  // Potrace / Illustrator pixel-corridor tolerance (~0.55 px by default so binary 0/255 raster pixel shelves
  // never explode into dozens of micro-nodes, scaled cleanly when user adjusts simplifyMm around 0.18 mm default)
  const baseBezierErr = Math.max(
    isHighDetail ? 0.024 : 0.048,
    inferredMmPerPx * (isHighDetail ? 0.34 : 0.54)
  );
  const simplifyScale =
    Number.isFinite(Number(simplifyMm)) && Number(simplifyMm) > 0
      ? Math.max(0.55, Math.min(2.4, Number(simplifyMm) / 0.18))
      : 1.0;
  const maxBezierErr = Math.max(0.02, Math.min(0.35, baseBezierErr * simplifyScale));
  const rawCustomAngle = Number(customCornerAngleDeg);
  const normalizedCustomAngle =
    Number.isFinite(rawCustomAngle) && rawCustomAngle > 0
      ? rawCustomAngle > 90
        ? Math.max(18, Math.min(80, 180 - rawCustomAngle))
        : Math.max(15, Math.min(85, rawCustomAngle))
      : null;
  const cornerAngleDeg =
    normalizedCustomAngle !== null ? normalizedCustomAngle : isHighDetail ? 46 : 56;
  const effMergeGapMm = Math.max(0, Number(mergeGapMm) || 0);
  const effBleedMm = Math.max(0, Number(bleedOffsetMm) || 0);

  const cutContours = [];
  const rawBaseContours = [];
  const minSplitIslandAreaMm2 = Math.max(0.8, (Number(opts.minAreaMm2) || 4.0) * 0.25);
  let nextDynamicCompIdx = models.reduce(
    (mx, m, idx) => Math.max(mx, Number.isInteger(m?.groupId) ? m.groupId : idx),
    models.length
  ) + 1;

  for (let mIdx = 0; mIdx < models.length; mIdx++) {
    const model = models[mIdx];
    if (!model || !Array.isArray(model.primaryOuterMm) || model.primaryOuterMm.length < 3) {
      continue;
    }

    const groupId = Number.isInteger(model.groupId) ? model.groupId : mIdx;
    const ov = perStickerOverrides?.[groupId] || {};
    if (ov.hidden) continue;

    const localOffsetMm =
      ov.offsetMm !== undefined ? Number(ov.offsetMm) || 0 : Number(offsetMm) || 0;
    const localShape = ov.shapeMode || shapeMode || 'auto';

    const satellites = Array.isArray(model.satelliteOutersMm)
      ? model.satelliteOutersMm.filter((s) => Array.isArray(s) && s.length >= 3)
      : [];

    let cutPoly = null;
    let rawBasePoly = model.primaryOuterMm;

    const cutArcTolMm = localOffsetMm < 0
      ? Math.max(0.038, maxBezierErr * 0.55)
      : Math.max(0.018, maxBezierErr * 0.32);
    const cutFlatnessMm = Math.max(0.016, cutArcTolMm * 0.85);
    if (satellites.length === 0) {
      cutPoly = clipper2OffsetContourMm(model.primaryOuterMm, localOffsetMm, {
        joinType: 'round',
        arcToleranceMm: cutArcTolMm,
        flatnessMm: cutFlatnessMm,
        maxBezierErrorMm: maxBezierErr,
        cornerAngleDeg,
        illustratorLowNode: true,
        offsetHoles: false,
      });
    } else {
      // User Decision #2: Offset-First, Minimal-Local-Bridge-If-Disjoint
      const allBaseLoops = [model.primaryOuterMm, ...satellites];
      const offsetLoops = [];

      if (Math.abs(localOffsetMm) <= 1e-4) {
        for (let k = 0; k < allBaseLoops.length; k++) offsetLoops.push(allBaseLoops[k]);
      } else {
        // When multiple outer loops will be unioned/bridged next, skip recursive Bezier subdivision on intermediate rings
        const fastPreUnionBezErr = allBaseLoops.length > 1 ? 12.0 : maxBezierErr;
        for (let k = 0; k < allBaseLoops.length; k++) {
          const off = clipper2OffsetContourMm(allBaseLoops[k], localOffsetMm, {
            joinType: 'round',
            arcToleranceMm: cutArcTolMm,
            flatnessMm: cutFlatnessMm,
            maxBezierErrorMm: fastPreUnionBezErr,
            cornerAngleDeg,
            offsetHoles: false,
          });
          if (off && off.length >= 3) {
            if (allBaseLoops.length > 1) off.beziersMm = null;
            offsetLoops.push(off);
            if (Array.isArray(off.islands)) {
              for (let isl = 0; isl < off.islands.length; isl++) {
                if (off.islands[isl]?.length >= 3) {
                  off.islands[isl].beziersMm = null;
                  offsetLoops.push(off.islands[isl]);
                }
              }
            }
          }
        }
      }

      if (offsetLoops.length === 0) continue;

      if (offsetLoops.length === 1) {
        cutPoly = offsetLoops[0];
        if (!Array.isArray(cutPoly.beziersMm) || cutPoly.beziersMm.length < 2) {
          cutPoly.beziersMm = fitSchneiderBeziersMm(cutPoly, {
            maxErrorMm: maxBezierErr,
            cornerAngleDeg,
            illustratorLowNode: true,
          });
        }
      } else {
        // 1. Pure Boolean Union ONLY if offset loops' BBoxes actually touch/overlap (0.000 mm bridge bloat)
        const unioned = doAnyPolyBboxesOverlap(offsetLoops, 0.005)
          ? clipper2UnionContoursMm(offsetLoops, {
            bridgeGapMm: 0,
            maxBezierErrorMm: maxBezierErr,
            cornerAngleDeg,
          })
          : offsetLoops;

        if (unioned.length === 1) {
          cutPoly = unioned[0];
        } else if (unioned.length > 1) {
          // 2. Satellites remain disjoint -> bridge locally across shortest boundary-to-boundary necks
          const baseBridgeGapMm = Math.max(
            0.65,
            effMergeGapMm * 1.45,
            (Number(model.maxBridgeGapMm) || 0) + Math.max(0, -localOffsetMm) * 2,
            localOffsetMm < 0 ? estimateMaxBboxGapToPrimaryMm(unioned) + 0.9 : 0
          );
          let bridged = clipper2BridgeSatellitesLocallyMm(unioned, {
            bridgeGapMm: baseBridgeGapMm,
            maxBezierErrorMm: maxBezierErr,
            cornerAngleDeg,
          });
          if (bridged.length > 1) {
            const fallbackBridgeMm = Math.max(
              baseBridgeGapMm + 1.0,
              estimateMaxBboxGapToPrimaryMm(bridged) + 1.2
            );
            bridged = clipper2BridgeSatellitesLocallyMm(bridged, {
              bridgeGapMm: fallbackBridgeMm,
              maxBezierErrorMm: maxBezierErr,
              cornerAngleDeg,
            });
          }
          cutPoly = bridged[0] || unioned[0];
        }
      }

      if (!model._cachedRawBasePoly) {
        if (Math.abs(localOffsetMm) <= 1e-4 && cutPoly) {
          model._cachedRawBasePoly = cutPoly;
        } else {
          const baseBridged = clipper2BridgeSatellitesLocallyMm(allBaseLoops, {
            bridgeGapMm: Math.max(0.65, effMergeGapMm * 1.45, Number(model.maxBridgeGapMm) || 0),
            maxBezierErrorMm: maxBezierErr,
            cornerAngleDeg,
          });
          model._cachedRawBasePoly = baseBridged[0] || model.primaryOuterMm;
        }
      }
      rawBasePoly = model._cachedRawBasePoly;
    }

    if (!cutPoly || cutPoly.length < 3) continue;

    // Offset verified interior holes inward by `-localOffsetMm` and enforce CCW winding + .beziersMm
    const verifiedHoles = Array.isArray(model.verifiedHolesMm) ? model.verifiedHolesMm : [];
    const rawOffsetHoles = [];
    for (let h = 0; h < verifiedHoles.length; h++) {
      const hLoop = verifiedHoles[h];
      const hOff = clipper2OffsetContourMm(hLoop, -localOffsetMm, {
        joinType: 'round',
        arcToleranceMm: cutArcTolMm,
        flatnessMm: cutFlatnessMm,
        maxBezierErrorMm: maxBezierErr,
        cornerAngleDeg,
        offsetHoles: false,
      });
      if (hOff && hOff.length >= 3 && Math.abs(signedAreaMm2(hOff)) >= 0.05) {
        rawOffsetHoles.push(hOff);
      }
    }

    // If multiple holes expanded under negative offset and touched/overlapped, union them cleanly
    let mergedHoleCandidates = rawOffsetHoles;
    if (rawOffsetHoles.length > 1) {
      const hBoxes = rawOffsetHoles.map((hp) => computePolyBboxMm(hp));
      let anyHoleBboxOverlap = false;
      for (let a = 0; a < hBoxes.length && !anyHoleBboxOverlap; a++) {
        for (let b = a + 1; b < hBoxes.length; b++) {
          if (
            !(
              hBoxes[a].maxX < hBoxes[b].minX ||
              hBoxes[b].maxX < hBoxes[a].minX ||
              hBoxes[a].maxY < hBoxes[b].minY ||
              hBoxes[b].maxY < hBoxes[a].minY
            )
          ) {
            anyHoleBboxOverlap = true;
            break;
          }
        }
      }
      if (anyHoleBboxOverlap) {
        mergedHoleCandidates = clipper2UnionContoursMm(rawOffsetHoles, {
          bridgeGapMm: 0,
          maxBezierErrorMm: maxBezierErr,
          cornerAngleDeg,
        });
      }
    }

    const outerBox = computePolyBboxMm(cutPoly);
    const builtHoles = [];
    for (let h = 0; h < mergedHoleCandidates.length; h++) {
      const ccwHole = ensureHoleCcw(mergedHoleCandidates[h], maxBezierErr, cornerAngleDeg);
      if (!ccwHole || ccwHole.length < 3) continue;
      const hb = computePolyBboxMm(ccwHole);
      const strictlyInsideOuter =
        hb.minX > outerBox.minX + 0.01 &&
        hb.maxX < outerBox.maxX - 0.01 &&
        hb.minY > outerBox.minY + 0.01 &&
        hb.maxY < outerBox.maxY - 0.01 &&
        pointInPolygonMm(ccwHole[0], cutPoly);
      if (!strictlyInsideOuter) continue;

      ccwHole.compIdx = groupId;
      ccwHole.groupId = groupId;
      ccwHole.provenance = 'PNG_ALPHA_CLIPPER2';
      builtHoles.push(ccwHole);
    }

    cutPoly.holesMm = builtHoles;
    cutPoly.baseLoopsMm = [model.primaryOuterMm, ...satellites];
    cutPoly.baseHolesMm = verifiedHoles;
    cutPoly.compIdx = groupId;
    cutPoly.groupId = groupId;
    cutPoly.provenance = 'PNG_ALPHA_CLIPPER2';
    cutPoly.closed = true;
    cutPoly.winding = 'CW';

    if (localShape && localShape !== 'auto') {
      cutPoly = snapContourToGeometricShape(cutPoly, localShape);
    }

    rawBaseContours.push(rawBasePoly);
    cutContours.push(cutPoly);

    // Preserve ALL valid disjoint parts when negative offset (`localOffsetMm < 0`) splits a single contour into 2+ valid islands!
    if (localOffsetMm < -1e-4 && satellites.length === 0 && Array.isArray(cutPoly.islands) && cutPoly.islands.length > 0) {
      for (let islIdx = 0; islIdx < cutPoly.islands.length; islIdx++) {
        const isl = cutPoly.islands[islIdx];
        if (!Array.isArray(isl) || isl.length < 3) continue;
        if (Math.abs(signedAreaMm2(isl)) < minSplitIslandAreaMm2) continue;
        if (!Array.isArray(isl.beziersMm) || isl.beziersMm.length < 2) {
          isl.beziersMm = fitSchneiderBeziersMm(isl, {
            maxErrorMm: maxBezierErr,
            cornerAngleDeg,
            illustratorLowNode: true,
          });
        }
        const islBox = computePolyBboxMm(isl);
        isl.holesMm = mergedHoleCandidates
          .map((h) => ensureHoleCcw(h, maxBezierErr, cornerAngleDeg))
          .filter(
            (ccwHole) =>
              ccwHole &&
              ccwHole.length >= 3 &&
              pointInPolygonMm(ccwHole[0], isl) &&
              islBox.width > 0.1
          );
        const splitGid = nextDynamicCompIdx++;
        isl.baseLoopsMm = [isl];
        isl.baseHolesMm = [];
        isl.compIdx = splitGid;
        isl.groupId = splitGid;
        isl.parentCompIdx = groupId;
        isl.splitByNegativeOffset = true;
        isl.provenance = 'PNG_ALPHA_CLIPPER2';
        isl.closed = true;
        isl.winding = 'CW';
        rawBaseContours.push(isl);
        cutContours.push(isl);
      }
    }
  }

  // Prevent neighbor CutContours from crossing or invading neighbor artwork when offsetMm > 0
  // (fast-skip when no cut bboxes are within clearance, and protect hole-nested islands from outer-shell subtraction)
  let resolvedCutContours = cutContours;
  if (cutContours.length > 1 && doAnyPolyBboxesOverlap(cutContours, 0.12)) {
    const nonHoleIndices = [];
    const subRaw = [];
    const subCut = [];
    for (let i = 0; i < cutContours.length; i++) {
      if (!isModelInsideAnotherHole(cutContours[i], cutContours, i)) {
        nonHoleIndices.push(i);
        subRaw.push(rawBaseContours[i]);
        subCut.push(cutContours[i]);
      }
    }
    if (subCut.length > 1 && doAnyPolyBboxesOverlap(subCut, 0.2)) {
      const subResolved = clipper2ResolveNeighborCutOverlapsMm(subRaw, subCut, {
        minClearanceMm: Math.max(0.14, maxBezierErr * 2.6),
        maxBezierErrorMm: maxBezierErr,
        cornerAngleDeg,
      });
      resolvedCutContours = cutContours.slice();
      for (let k = 0; k < nonHoleIndices.length; k++) {
        resolvedCutContours[nonHoleIndices[k]] = subResolved[k];
      }
    }
  }

  for (let i = 0; i < resolvedCutContours.length; i++) {
    const rc = resolvedCutContours[i];
    const orig = cutContours[i];
    if (rc && orig) {
      rc.compIdx = orig.compIdx;
      rc.groupId = orig.groupId;
      if (orig.baseLoopsMm !== undefined) rc.baseLoopsMm = orig.baseLoopsMm;
      if (orig.baseHolesMm !== undefined) rc.baseHolesMm = orig.baseHolesMm;
      if (Array.isArray(orig.holesMm) && (!Array.isArray(rc.holesMm) || rc.holesMm.length === 0)) {
        rc.holesMm = orig.holesMm;
      }
      rc.provenance = 'PNG_ALPHA_CLIPPER2';
      rc.closed = true;
      rc.winding = 'CW';
    }
  }

  for (let i = 0; i < resolvedCutContours.length; i++) {
    const cut = resolvedCutContours[i];
    const rounded = repairRasterCubicLoops(regularizeRasterCutBacktracks(cut, cornerAngleDeg));
    if (rounded === cut) continue;
    const crossesCut = resolvedCutContours.some((neighbor, index) => neighbor && index !== i &&
      clipper2ContoursOverlapMm(rounded, neighbor).overlaps && !clipper2ContoursOverlapMm(cut, neighbor).overlaps);
    if (!crossesCut) resolvedCutContours[i] = rounded;
  }

  // Auto-heal micro Bezier closing gaps & auto-prune un-cuttable degenerate slivers (< 0.05 mm² or < 3 finite points)
  // so tiny stray dust/clamped specks never trigger alarming "CUT suy biến / không khép kín" errors for operators.
  if (resolvedCutContours.length > 0) {
    const cleanCuts = [];
    const cleanRaws = [];
    for (let i = 0; i < resolvedCutContours.length; i++) {
      const c = resolvedCutContours[i];
      if (!Array.isArray(c) || c.length < 3) continue;
      let allFinite = true;
      for (let k = 0; k < c.length; k++) {
        if (!Array.isArray(c[k]) || !Number.isFinite(c[k][0]) || !Number.isFinite(c[k][1])) {
          allFinite = false;
          break;
        }
      }
      if (!allFinite) continue;
      if (Math.abs(signedAreaMm2(c)) < 0.05) continue;

      c.closed = true;
      if (Array.isArray(c.beziersMm) && c.beziersMm.length >= 2) {
        const bFirst = c.beziersMm[0];
        const bLast = c.beziersMm[c.beziersMm.length - 1];
        if (bFirst?.type === 'M' && Array.isArray(bFirst.to) && Array.isArray(bLast?.to)) {
          const gap = Math.hypot(bFirst.to[0] - bLast.to[0], bFirst.to[1] - bLast.to[1]);
          if (gap > 1e-4 && gap <= 0.6) {
            c.beziersMm.push({ type: 'L', to: [bFirst.to[0], bFirst.to[1]] });
          }
        }
      }

      cleanCuts.push(c);
      cleanRaws.push(rawBaseContours[i]);
    }
    resolvedCutContours = cleanCuts;
    rawBaseContours.length = 0;
    for (let i = 0; i < cleanRaws.length; i++) rawBaseContours.push(cleanRaws[i]);
  }

  // Canonical Geometric Shape Harmonization (Illustrator Shared Master Die for Rounded Rectangles like "Mèo Bông" & Circles)
  if (resolvedCutContours.length > 0 && opts.enableCanonicalShapes !== false) {
    resolvedCutContours = detectAndHarmonizeCanonicalSheetShapes(models, resolvedCutContours, {
      globalShapeMode: shapeMode,
      perStickerOverrides,
      defaultOffsetMm: offsetMm,
    });
  }

  // Compute pinpointed Draft CUT Inspection Markers (`narrowNecks` < 1.35mm) with zero-alloc squared-distance rejection
  const draftInspectionMarkers = [];
  for (let i = 0; i < resolvedCutContours.length; i++) {
    const c = resolvedCutContours[i];
    if (!Array.isArray(c) || c.length < 16 || c.canonicalShape) continue;
    const n = c.length;
    const minArcSkip = Math.max(6, Math.floor(n * 0.1));
    let bestPinchD2 = 1.35 * 1.35;
    let bestPinch = null;
    const stride = Math.max(1, Math.floor(n / 56));
    for (let a = 0; a < n; a += stride) {
      const ax = c[a][0], ay = c[a][1];
      for (let b = a + minArcSkip; b < n; b += stride) {
        if (n - (b - a) < minArcSkip) continue;
        const dx = ax - c[b][0];
        if (dx >= 1.35 || dx <= -1.35) continue;
        const dy = ay - c[b][1];
        if (dy >= 1.35 || dy <= -1.35) continue;
        const d2 = dx * dx + dy * dy;
        if (d2 > 0.0225 && d2 < bestPinchD2) {
          const mid = [(ax + c[b][0]) * 0.5, (ay + c[b][1]) * 0.5];
          if (pointInPolygonMm(mid, c)) {
            bestPinchD2 = d2;
            const d = Math.sqrt(d2);
            const xMm = Math.round(mid[0] * 1000) / 1000;
            const yMm = Math.round(mid[1] * 1000) / 1000;
            bestPinch = {
              type: 'NARROW_NECK',
              severity: 'warning',
              stickerIndex: i,
              stickerNum: i + 1,
              pointMm: [xMm, yMm],
              xMm,
              yMm,
              widthMm: Math.round(d * 100) / 100,
              message: `Tem #${i + 1}: Cổ nối hẹp (${d.toFixed(2)} mm)`,
            };
          }
        }
      }
    }
    if (bestPinch) draftInspectionMarkers.push(bestPinch);
  }
  resolvedCutContours.draftInspectionMarkers = draftInspectionMarkers;

  // Generate exact Clipper2 BLEED contours + neighbor CUT clamping
  let bleedContours = [];
  if (effBleedMm > 0.05 && resolvedCutContours.length > 0) {
    const bleedArcTolMm = Math.max(0.05, maxBezierErr * 1.1);
    const bleedBezErrMm = Math.max(0.12, maxBezierErr * 3.0);
    bleedContours = resolvedCutContours.map((c) => {
      if (!c) return null;
      // Pass outer vertex ring directly without .beziersMm re-subdivision or unused bleed interior hole erosion
      const outerPtsOnly = c.slice();
      outerPtsOnly.compIdx = c.compIdx;
      outerPtsOnly.provenance = c.provenance;
      return clipper2GenerateBleedFromCutMm(outerPtsOnly, effBleedMm, {
        arcToleranceMm: bleedArcTolMm,
        maxBezierErrorMm: bleedBezErrMm,
        cornerAngleDeg,
        offsetHoles: false,
      });
    });
    if (clampNeighborBleeds && resolvedCutContours.length > 1 && doAnyPolyBboxesOverlap(bleedContours, 0.2)) {
      const nonHoleIndices = [];
      const subCut = [];
      const subBleed = [];
      for (let i = 0; i < resolvedCutContours.length; i++) {
        if (!isModelInsideAnotherHole(resolvedCutContours[i], resolvedCutContours, i)) {
          nonHoleIndices.push(i);
          subCut.push(resolvedCutContours[i]);
          subBleed.push(bleedContours[i]);
        }
      }
      if (subCut.length > 1 && doAnyPolyBboxesOverlap(subBleed, 0.2)) {
        const subClamped = clipper2ClampBleedsAgainstNeighborCutsMm(subCut, subBleed, {
          minClearanceMm: 0.14,
          maxBezierErrorMm: bleedBezErrMm,
        });
        bleedContours = bleedContours.slice();
        for (let k = 0; k < nonHoleIndices.length; k++) {
          bleedContours[nonHoleIndices[k]] = subClamped[k];
        }
      }
    }
    for (let i = 0; i < bleedContours.length; i++) {
      if (bleedContours[i] && resolvedCutContours[i]) {
        bleedContours[i].compIdx = resolvedCutContours[i].compIdx;
        bleedContours[i].groupId = resolvedCutContours[i].groupId;
      }
    }
  }

  return {
    cutContours: resolvedCutContours,
    bleedContours,
    rawBaseContours,
  };
}
