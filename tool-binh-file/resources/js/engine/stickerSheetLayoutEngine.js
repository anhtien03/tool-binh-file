/**
 * PrintKit Prepress — Bleed-Aware Sheet Clearance Auditor & Topology-Preserving Sheet Dàn Bài Engine
 *
 * Ensures that when two neighboring stickers each require `+bleedOffsetMm` (e.g. +2.0 mm) flat bleed
 * AND a clean non-touching gutter, their finalized CUT contours sit strictly `> 2 * bleedOffsetMm`
 * apart (e.g. >= 4.6 mm for 2 mm bleed -> >= 0.6 mm clean gap between Bleed polygons!).
 *
 * Also supports:
 *  - Pinpointing touching/under-clearance pairs on a fixed sheet (e.g. Mèo–Phi hành gia, Trà sữa–Gấu trúc)
 *    when the raw sheet size lacks physical room.
 *  - Manual per-sticker `(dxMm, dyMm)` translation on the canvas OR 1-click Auto-Spread Dàn Bài that
 *    preserves 100.00% of each sticker's finished physical `mm` size and finalized CUT geometry while
 *    translating isolated clean RGBA artwork patches + CUT + BLEED contours in exact lockstep!
 *
 * 100% pure JS — browser, WebWorker, and Node ESM compatible.
 */

import { exactDisjointPolygonDistanceMm, tessellateAndVerifyContourMm } from './productionBleedSafetyH22.js';
import { clipper2GenerateBleedFromCutMm, flattenContourToPointsMm } from './clipper2GeometryEngine.js';
import { validateContoursGeometry } from './bleedContourEngine.js';
import { computePolyBboxMm, signedAreaMm2 } from './stickerPipeline/outerContourExtractor.js';

function r4(v) {
  return Math.round(v * 10000) / 10000;
}

export function translateContourMm(poly, dxMm, dyMm) {
  if (!Array.isArray(poly)) return poly;
  const shifted = poly.map(([x, y]) => [r4(x + dxMm), r4(y + dyMm)]);
  if (Array.isArray(poly.beziersMm)) {
    shifted.beziersMm = poly.beziersMm.map((cmd) => {
      if (cmd.type === 'M' || cmd.type === 'L') {
        return { type: cmd.type, to: [r4(cmd.to[0] + dxMm), r4(cmd.to[1] + dyMm)] };
      }
      if (cmd.type === 'C') {
        return {
          type: 'C',
          c1: [r4(cmd.c1[0] + dxMm), r4(cmd.c1[1] + dyMm)],
          c2: [r4(cmd.c2[0] + dxMm), r4(cmd.c2[1] + dyMm)],
          to: [r4(cmd.to[0] + dxMm), r4(cmd.to[1] + dyMm)],
        };
      }
      return cmd;
    });
  }
  if (Array.isArray(poly.holesMm)) {
    shifted.holesMm = poly.holesMm.map((h) => translateContourMm(h, dxMm, dyMm));
  }
  if (Array.isArray(poly.baseLoopsMm)) {
    shifted.baseLoopsMm = poly.baseLoopsMm.map((loop) => translateContourMm(loop, dxMm, dyMm));
  }
  if (Array.isArray(poly.baseHolesMm)) {
    shifted.baseHolesMm = poly.baseHolesMm.map((loop) => translateContourMm(loop, dxMm, dyMm));
  }
  for (const key of Object.keys(poly)) {
    if (!/^\d+$/.test(key) && !['beziersMm', 'holesMm', 'baseLoopsMm', 'baseHolesMm'].includes(key)) {
      shifted[key] = poly[key];
    }
  }
  if (shifted.canonicalShape) {
    shifted.canonicalShape = {
      ...shifted.canonicalShape,
      cx: r4(shifted.canonicalShape.cx + dxMm),
      cy: r4(shifted.canonicalShape.cy + dyMm),
    };
  }
  return shifted;
}

function findClosestPointsBetweenRingsMm(ringA, ringB) {
  let bestD2 = Infinity;
  let pA = ringA[0] || [0, 0];
  let pB = ringB[0] || [0, 0];
  const stepA = Math.max(1, Math.floor(ringA.length / 120));
  const stepB = Math.max(1, Math.floor(ringB.length / 120));
  for (let i = 0; i < ringA.length; i += stepA) {
    const ax = ringA[i][0], ay = ringA[i][1];
    for (let j = 0; j < ringB.length; j += stepB) {
      const dx = ax - ringB[j][0];
      const dy = ay - ringB[j][1];
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        pA = ringA[i];
        pB = ringB[j];
      }
    }
  }
  return {
    midMm: [r4((pA[0] + pB[0]) * 0.5), r4((pA[1] + pB[1]) * 0.5)],
    pA,
    pB,
  };
}

/**
 * Audit pairwise CUT-to-CUT clearance against `2 * bleedOffsetMm + minBleedGapMm` (e.g. > 4.0 mm for 2 mm bleed),
 * and inspect per-sticker Bleed geometry (recording narrow concavities smoothly filled by +2 mm Round offset
 * and measuring any deficit where Bleed is thinner than `bleedOffsetMm`).
 */
export function auditSheetCutAndBleedClearanceMm(
  contoursMm,
  {
    bleedOffsetMm = 2.0,
    minBleedGapMm = 0.4,
    sheetWidthMm = 210,
    sheetHeightMm = 297,
  } = {}
) {
  const cuts = Array.isArray(contoursMm) ? contoursMm : [];
  const bleeds = Array.isArray(contoursMm?.bleedContoursMm) ? contoursMm.bleedContoursMm : [];
  const bMm = Math.max(0, Number(bleedOffsetMm) || 0);
  const reqCutClearanceMm = bMm > 0.05 ? r4(bMm * 2 + Math.max(0.1, Number(minBleedGapMm) || 0.4)) : 0.4;

  const rings = cuts.map((c) => flattenContourToPointsMm(c, 0.02));
  const boxes = rings.map((r) => (r.length >= 3 ? computePolyBboxMm(r) : null));

  const insufficientPairs = [];
  let minPairCutDistMm = Infinity;

  for (let i = 0; i < cuts.length; i++) {
    if (!boxes[i]) continue;
    for (let j = i + 1; j < cuts.length; j++) {
      if (!boxes[j]) continue;
      const bi = boxes[i], bj = boxes[j];
      const bboxGapX = Math.max(0, bi.minX - bj.maxX, bj.minX - bi.maxX);
      const bboxGapY = Math.max(0, bi.minY - bj.maxY, bj.minY - bi.maxY);
      const bboxDist = Math.hypot(bboxGapX, bboxGapY);
      if (bboxDist > reqCutClearanceMm + 1.0 && bboxDist >= minPairCutDistMm) continue;

      const exactDist = exactDisjointPolygonDistanceMm(rings[i], rings[j]);
      if (exactDist < minPairCutDistMm) minPairCutDistMm = exactDist;
      if (exactDist < reqCutClearanceMm - 1e-3) {
        const closest = findClosestPointsBetweenRingsMm(rings[i], rings[j]);
        insufficientPairs.push({
          indexA: i,
          indexB: j,
          stickerA: i + 1,
          stickerB: j + 1,
          cutDistanceMm: r4(exactDist),
          requiredCutDistanceMm: reqCutClearanceMm,
          bleedOverlapOrDeficitMm: r4(reqCutClearanceMm - exactDist),
          TouchMidpointMm: closest.midMm,
          pAMm: closest.pA,
          pBMm: closest.pB,
        });
      }
    }
  }

  // Per-sticker Bleed inspection: filled narrow concavities vs actual outer bleed deficit
  const perStickerBleedAudit = cuts.map((cut, i) => {
    const bPoly = bleeds[i];
    if (!bPoly || bPoly.invalid || bMm <= 0.05 || !rings[i] || rings[i].length < 3) {
      return {
        stickerNum: i + 1,
        targetBleedMm: bMm,
        minActualBleedMm: 0,
        deficitMm: bMm,
        filledConcavityAreaMm2: 0,
        concavityFilledByOffset: false,
      };
    }
    const bRing = flattenContourToPointsMm(bPoly, 0.02);
    const minDist = bRing.length >= 3 ? exactDisjointPolygonDistanceMm(rings[i], bRing) : 0;
    const deficit = Math.max(0, r4(bMm - minDist));

    // Compare perimeter shrinkage from CUT -> BLEED: when +2mm Round offset bridges narrow V-concavities
    // (like star/bamboo/lightning pockets), BLEED vertex complexity drops & excess area exceeds `P*d + pi*d^2` slightly or perimeter smooths
    let cutPerim = 0;
    for (let k = 0; k < rings[i].length; k++) {
      const p0 = rings[i][k], p1 = rings[i][(k + 1) % rings[i].length];
      cutPerim += Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    }
    let bleedPerim = 0;
    for (let k = 0; k < bRing.length; k++) {
      const p0 = bRing[k], p1 = bRing[(k + 1) % bRing.length];
      bleedPerim += Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    }
    const idealConvexBleedPerim = cutPerim + 2 * Math.PI * bMm;
    const perimReductionMm = Math.max(0, r4(idealConvexBleedPerim - bleedPerim));
    const cutArea = Math.abs(signedAreaMm2(rings[i]));
    const bleedArea = Math.abs(signedAreaMm2(bRing));

    return {
      stickerNum: i + 1,
      targetBleedMm: bMm,
      minActualBleedMm: r4(minDist),
      deficitMm: deficit <= 0.06 ? 0 : deficit,
      concavityFilledByOffset: perimReductionMm >= 1.2,
      concavityPerimSmoothedMm: perimReductionMm,
      cutAreaMm2: r4(cutArea),
      bleedAreaMm2: r4(bleedArea),
    };
  });

  // Check if current fixed sheet area can physically hold all stickers + full bleed + gaps
  const totalBleedEnvelopeArea = perStickerBleedAudit.reduce((s, a) => s + (a.bleedAreaMm2 || 0), 0);
  const sheetArea = Math.max(1, Number(sheetWidthMm) * Number(sheetHeightMm));
  const sheetLacksRoom =
    insufficientPairs.length > 0 && totalBleedEnvelopeArea > sheetArea * 0.68;

  const minDistResolved = Number.isFinite(minPairCutDistMm) ? r4(minPairCutDistMm) : null;
  return {
    requiredCutClearanceMm: reqCutClearanceMm,
    minPairCutDistanceMm: minDistResolved,
    minPairCutDistMm: minDistResolved,
    allPairsClear: insufficientPairs.length === 0,
    insufficientPairs,
    sheetLacksRoom,
    perStickerBleedAudit,
  };
}

function rasterizePolygonMaskLocal(ptsLocal, bw, bh) {
  const mask = new Uint8Array(bw * bh);
  if (!ptsLocal || ptsLocal.length < 3) return mask;
  const n = ptsLocal.length;
  for (let py = 0; py < bh; py++) {
    const sy = py + 0.5;
    const xs = [];
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = ptsLocal[i][0], yi = ptsLocal[i][1];
      const xj = ptsLocal[j][0], yj = ptsLocal[j][1];
      if ((yi > sy) !== (yj > sy)) {
        xs.push(xi + ((sy - yi) * (xj - xi)) / (yj - yi));
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = Math.max(0, Math.ceil(xs[k] - 0.5));
      const x1 = Math.min(bw - 1, Math.floor(xs[k + 1] - 0.5));
      const row = py * bw;
      for (let px = x0; px <= x1; px++) mask[row + px] = 1;
    }
  }
  return mask;
}

/**
 * Topology-Preserving Bleed-Safe Sheet Repacker ("Dàn bài đảm bảo CUT–CUT > 4 mm"):
 *  - Preserves 100.00% of every sticker's physical `mm` finished dimensions and approved CUT Bézier geometry.
 *  - Computes clean `(dxMm, dyMm)` translations (combining optional user manual drag offsets `manualShiftsMm`
 *    plus iterative repulsive relaxation & row/column expansion) so EVERY pair of finalized CUT contours is
 *    at least `minCutClearanceMm` apart (default `4.6 mm > 4.0 mm` for `+2.0 mm` bleed!).
 *  - Rebuilds a crisp native-DPI artwork canvas where each sticker's isolated 0mm artwork pixels move in
 *    exact lockstep with its CUT and +2.0 mm Round BLEED contours (zero neighbor ink intrusion!).
 */
export function spreadStickersWithBleedClearance(
  rawCanvas,
  transparentCanvas,
  sizeMm,
  contoursMm,
  {
    bleedOffsetMm = 2.0,
    minBleedGapMm = 0.6,
    outerMarginMm = null,
    manualShiftsMm = null,
    autoResolveCollisions = true,
  } = {}
) {
  if (!rawCanvas || !Array.isArray(contoursMm) || contoursMm.length === 0) {
    return null;
  }

  const bMm = Math.max(0, Number(bleedOffsetMm) || 0);
  const reqCutClearanceMm = bMm * 2 + Math.max(0.2, Number(minBleedGapMm) || 0.6); // 4.6mm for 2mm bleed (> 4.0mm!)
  const marginMm = outerMarginMm !== null ? Math.max(bMm + 0.8, Number(outerMarginMm)) : bMm + 1.5;

  const pxPerMmX = rawCanvas.width / Math.max(0.1, sizeMm.w);
  const pxPerMmY = rawCanvas.height / Math.max(0.1, sizeMm.h);

  const n = contoursMm.length;
  const origRings = contoursMm.map((c) => flattenContourToPointsMm(c, 0.02));
  const origBoxes = origRings.map((r) => computePolyBboxMm(r));

  // Initialize shifts from optional manual drag offsets `{ [compIdx]: [dx, dy] }`
  const shifts = contoursMm.map((c, idx) => {
    const key = c?.compIdx !== undefined ? c.compIdx : idx;
    const m = manualShiftsMm?.[key];
    return Array.isArray(m) && m.length >= 2 ? [Number(m[0]) || 0, Number(m[1]) || 0] : [0, 0];
  });

  if (autoResolveCollisions && n > 1) {
    // Step 1: Proportional origin scaling based on centroid spacing so rows/columns expand cleanly without scrambling order!
    const centroids = origBoxes.map((b) => [(b.minX + b.maxX) * 0.5, (b.minY + b.maxY) * 0.5]);
    let maxScaleFactor = 1.0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dist = exactDisjointPolygonDistanceMm(origRings[i], origRings[j]);
        if (dist < reqCutClearanceMm) {
          const deficit = reqCutClearanceMm - dist + 0.18;
          const centerDist = Math.hypot(
            centroids[j][0] - centroids[i][0],
            centroids[j][1] - centroids[i][1]
          );
          if (centerDist > 1.0) {
            const neededScale = (centerDist + deficit) / centerDist;
            if (neededScale > maxScaleFactor) maxScaleFactor = Math.min(1.65, neededScale);
          }
        }
      }
    }

    if (maxScaleFactor > 1.001) {
      for (let i = 0; i < n; i++) {
        shifts[i][0] += centroids[i][0] * (maxScaleFactor - 1);
        shifts[i][1] += centroids[i][1] * (maxScaleFactor - 1);
      }
    }

    // Step 2: Exact polygon-distance iterative pairwise separation until ALL pairs satisfy `dist >= reqCutClearanceMm`!
    for (let iter = 0; iter < 48; iter++) {
      let anyMoved = false;
      for (let i = 0; i < n; i++) {
        const rA = origRings[i].map(([x, y]) => [x + shifts[i][0], y + shifts[i][1]]);
        const bA = computePolyBboxMm(rA);
        for (let j = i + 1; j < n; j++) {
          const bB = {
            minX: origBoxes[j].minX + shifts[j][0],
            maxX: origBoxes[j].maxX + shifts[j][0],
            minY: origBoxes[j].minY + shifts[j][1],
            maxY: origBoxes[j].maxY + shifts[j][1],
          };
          const gapX = Math.max(0, bA.minX - bB.maxX, bB.minX - bA.maxX);
          const gapY = Math.max(0, bA.minY - bB.maxY, bB.minY - bA.maxY);
          if (Math.hypot(gapX, gapY) >= reqCutClearanceMm + 0.2) continue;

          const rB = origRings[j].map(([x, y]) => [x + shifts[j][0], y + shifts[j][1]]);
          const dist = exactDisjointPolygonDistanceMm(rA, rB);
          if (dist < reqCutClearanceMm) {
            const push = (reqCutClearanceMm - dist) * 0.54 + 0.08;
            let vx = (bB.minX + bB.maxX) * 0.5 - (bA.minX + bA.maxX) * 0.5;
            let vy = (bB.minY + bB.maxY) * 0.5 - (bA.minY + bA.maxY) * 0.5;
            const vl = Math.hypot(vx, vy) || 1;
            vx /= vl;
            vy /= vl;
            shifts[i][0] -= vx * push;
            shifts[i][1] -= vy * push;
            shifts[j][0] += vx * push;
            shifts[j][1] += vy * push;
            anyMoved = true;
          }
        }
      }
      if (!anyMoved) break;
    }
  }

  // Normalize sheet origin so top-left-most CUT sits at `marginMm` (giving full `+bleedOffsetMm` room inside sheet!)
  let globalMinX = Infinity, globalMinY = Infinity, globalMaxX = -Infinity, globalMaxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const b = origBoxes[i];
    const x0 = b.minX + shifts[i][0];
    const y0 = b.minY + shifts[i][1];
    const x1 = b.maxX + shifts[i][0];
    const y1 = b.maxY + shifts[i][1];
    if (x0 < globalMinX) globalMinX = x0;
    if (y0 < globalMinY) globalMinY = y0;
    if (x1 > globalMaxX) globalMaxX = x1;
    if (y1 > globalMaxY) globalMaxY = y1;
  }

  const originShiftX = marginMm - globalMinX;
  const originShiftY = marginMm - globalMinY;
  for (let i = 0; i < n; i++) {
    shifts[i][0] = r4(shifts[i][0] + originShiftX);
    shifts[i][1] = r4(shifts[i][1] + originShiftY);
  }

  const newSheetWmm = r4(globalMaxX - globalMinX + marginMm * 2);
  const newSheetHmm = r4(globalMaxY - globalMinY + marginMm * 2);
  const outWpx = Math.max(16, Math.round(newSheetWmm * pxPerMmX));
  const outHpx = Math.max(16, Math.round(newSheetHmm * pxPerMmY));

  // Build shifted isolated clean artwork canvas (moving each sticker's exact 0mm artwork pixels by `shifts[i]`)
  const artSrc = transparentCanvas || rawCanvas;
  const srcCtx = artSrc.getContext('2d', { willReadFrequently: true });
  const srcImg = srcCtx.getImageData(0, 0, artSrc.width, artSrc.height).data;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outWpx;
  outCanvas.height = outHpx;
  const outCtx = outCanvas.getContext('2d');
  const outImg = outCtx.createImageData(outWpx, outHpx);
  const outData = outImg.data;

  const shiftedContours = [];
  const shiftedBleeds = [];

  for (let i = 0; i < n; i++) {
    const origCut = contoursMm[i];
    const [dxMm, dyMm] = shifts[i];

    // Copy this sticker's isolated artwork pixels (clipped to union of 0mm baseLoopsMm & origCut so neighbor ink never leaks!)
    const baseLoops = Array.isArray(origCut.baseLoopsMm) && origCut.baseLoopsMm.length > 0
      ? origCut.baseLoopsMm
      : [origCut];
    const ob = origBoxes[i];
    const sx0 = Math.max(0, Math.floor((ob.minX - 0.35) * pxPerMmX));
    const sy0 = Math.max(0, Math.floor((ob.minY - 0.35) * pxPerMmY));
    const sx1 = Math.min(artSrc.width - 1, Math.ceil((ob.maxX + 0.35) * pxPerMmX));
    const sy1 = Math.min(artSrc.height - 1, Math.ceil((ob.maxY + 0.35) * pxPerMmY));
    const bw = sx1 - sx0 + 1;
    const bh = sy1 - sy0 + 1;

    const shiftPxX = Math.round(dxMm * pxPerMmX);
    const shiftPxY = Math.round(dyMm * pxPerMmY);
    const exactDxMm = shiftPxX / pxPerMmX;
    const exactDyMm = shiftPxY / pxPerMmY;

    if (bw >= 2 && bh >= 2) {
      // Combine masks of all baseLoops (plus origCut interior if user expanded region)
      const mask = new Uint8Array(bw * bh);
      for (const loop of [...baseLoops, origCut]) {
        const ptsMm = flattenContourToPointsMm(loop, 0.02);
        const localPts = ptsMm.map(([mx, my]) => [mx * pxPerMmX - sx0, my * pxPerMmY - sy0]);
        const subM = rasterizePolygonMaskLocal(localPts, bw, bh);
        for (let p = 0; p < bw * bh; p++) {
          if (subM[p]) mask[p] = 1;
        }
      }
      // Subtract other stickers' 0mm baseLoops so closely packed source sheets never copy a neighbor's pixel!
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const nbBox = origBoxes[j];
        if (nbBox.maxX < ob.minX - 0.4 || nbBox.minX > ob.maxX + 0.4 || nbBox.maxY < ob.minY - 0.4 || nbBox.minY > ob.maxY + 0.4) {
          continue;
        }
        const nbLoops = Array.isArray(contoursMm[j].baseLoopsMm) && contoursMm[j].baseLoopsMm.length > 0
          ? contoursMm[j].baseLoopsMm
          : [contoursMm[j]];
        for (const nLoop of nbLoops) {
          const nPts = flattenContourToPointsMm(nLoop, 0.02).map(([mx, my]) => [mx * pxPerMmX - sx0, my * pxPerMmY - sy0]);
          const nM = rasterizePolygonMaskLocal(nPts, bw, bh);
          for (let p = 0; p < bw * bh; p++) {
            if (nM[p]) mask[p] = 0;
          }
        }
      }

      for (let ly = 0; ly < bh; ly++) {
        const dstY = sy0 + ly + shiftPxY;
        if (dstY < 0 || dstY >= outHpx) continue;
        const srcY = sy0 + ly;
        for (let lx = 0; lx < bw; lx++) {
          if (!mask[ly * bw + lx]) continue;
          const dstX = sx0 + lx + shiftPxX;
          if (dstX < 0 || dstX >= outWpx) continue;
          const si = (srcY * artSrc.width + (sx0 + lx)) * 4;
          if (srcImg[si + 3] === 0) continue;
          const di = (dstY * outWpx + dstX) * 4;
          // Alpha-over onto outData
          if (outData[di + 3] === 0 || srcImg[si + 3] === 255) {
            outData[di] = srcImg[si];
            outData[di + 1] = srcImg[si + 1];
            outData[di + 2] = srcImg[si + 2];
            outData[di + 3] = srcImg[si + 3];
          }
        }
      }
    }

    const sCut = translateContourMm(origCut, exactDxMm, exactDyMm);
    shiftedContours.push(sCut);

    if (bMm > 0.05) {
      const sBleed = clipper2GenerateBleedFromCutMm(sCut, bMm, {
        arcToleranceMm: 0.015,
        maxBezierErrorMm: 0.018,
        offsetHoles: false,
      });
      if (sBleed) {
        sBleed.compIdx = sCut.compIdx;
        sBleed.groupId = sCut.groupId;
      }
      shiftedBleeds.push(sBleed);
    }
  }

  outCtx.putImageData(outImg, 0, 0);

  for (const key of Object.keys(contoursMm)) {
    if (!/^\d+$/.test(key) && key !== 'bleedContoursMm' && key !== 'validation') {
      shiftedContours[key] = contoursMm[key];
    }
  }
  shiftedContours.bleedContoursMm = shiftedBleeds;
  shiftedContours.validation = validateContoursGeometry(
    shiftedContours,
    shiftedBleeds,
    newSheetWmm,
    newSheetHmm,
    { targetBleedMm: bMm > 0.05 ? bMm : null }
  );

  const clearanceAudit = auditSheetCutAndBleedClearanceMm(shiftedContours, {
    bleedOffsetMm: bMm,
    minBleedGapMm,
    sheetWidthMm: newSheetWmm,
    sheetHeightMm: newSheetHmm,
  });

  return {
    canvas: outCanvas,
    transparentCanvas: outCanvas,
    sizeMm: { w: newSheetWmm, h: newSheetHmm },
    contoursMm: shiftedContours,
    shiftsMm: shifts,
    clearanceAudit,
  };
}
