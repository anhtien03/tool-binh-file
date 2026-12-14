/**
 * Sticker Pipeline V3 — Stage 5: Independent Contour & Hole Geometry Validator
 *
 * Wraps `validateContoursGeometry` from `../bleedContourEngine.js` for 100% Studio contract
 * compatibility while adding strict Parent-Child Hierarchy & Prepress validation:
 *  - Closed loop check (`dist(first, last) <= 1e-4` or explicit `closed === true` with `>= 3` finite points)
 *  - Outer winding `CW` (`signedArea > 0`) and Hole winding `CCW` (`signedArea < 0`) in Y-down mm coords
 *  - Every hole strictly inside its parent outer BBox & polygon (zero hole-outer crossings)
 *  - Zero hole-hole intersection / nesting inside any sticker
 *  - `wholeSheetWrapperDetected`: true whenever a single contour spans `>= 94%` of `pageWmm` AND `>= 94%`
 *    of `pageHmm` with rectangular fill ratio `>= 0.90` (regardless of `candidateRegionCount`)
 *
 * 100% pure browser/WebWorker/Node JS (zero Node built-ins, zero Buffer).
 */

import { validateContoursGeometry } from '../bleedContourEngine.js';
import { hasInteriorLoop } from './offsetAndBleedGenerator.js';
import { tessellateAndVerifyContourMm } from '../productionBleedSafetyH22.js';
import {
  flattenContourToPointsMm,
  clipper2ContoursOverlapMm,
} from '../clipper2GeometryEngine.js';
import {
  signedAreaMm2,
  computePolyBboxMm,
  pointInPolygonMm,
} from './outerContourExtractor.js';

function hasFinite2DPts(poly) {
  if (!Array.isArray(poly) || poly.length < 3) return false;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    if (!Array.isArray(p) || p.length < 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
      return false;
    }
  }
  return true;
}

function isLoopExplicitlyClosed(poly) {
  if (!hasFinite2DPts(poly)) return false;
  const first = poly[0];
  const last = poly[poly.length - 1];
  const endpointsClose = Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-4;
  const ringClosed = poly.closed === true || endpointsClose;
  if (!ringClosed) return false;

  if (Array.isArray(poly.beziersMm) && poly.beziersMm.length > 0) {
    if (poly.beziersMm.length < 2) return false;
    const bFirst = poly.beziersMm[0];
    const bLast = poly.beziersMm[poly.beziersMm.length - 1];
    if (!bFirst || bFirst.type !== 'M' || !Array.isArray(bFirst.to) || !Array.isArray(bLast?.to)) {
      return false;
    }
    if (Math.hypot(bFirst.to[0] - bLast.to[0], bFirst.to[1] - bLast.to[1]) > 2e-3) {
      return false;
    }
  }
  return true;
}

function properSegmentsCross(a1, a2, b1, b2) {
  const eps = 1e-8;
  const cross = (o, p, q) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross(a1, a2, b1);
  const d2 = cross(a1, a2, b2);
  const d3 = cross(b1, b2, a1);
  const d4 = cross(b1, b2, a2);
  if (((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) &&
      ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))) {
    return true;
  }
  return false;
}

function polygonsEdgesCross(ptsA, ptsB) {
  const nA = ptsA.length;
  const nB = ptsB.length;
  if (nA < 3 || nB < 3) return false;
  for (let i = 0; i < nA; i++) {
    const a1 = ptsA[i];
    const a2 = ptsA[(i + 1) % nA];
    const minAX = Math.min(a1[0], a2[0]);
    const maxAX = Math.max(a1[0], a2[0]);
    const minAY = Math.min(a1[1], a2[1]);
    const maxAY = Math.max(a1[1], a2[1]);
    for (let j = 0; j < nB; j++) {
      const b1 = ptsB[j];
      const b2 = ptsB[(j + 1) % nB];
      if (
        maxAX < Math.min(b1[0], b2[0]) ||
        minAX > Math.max(b1[0], b2[0]) ||
        maxAY < Math.min(b1[1], b2[1]) ||
        minAY > Math.max(b1[1], b2[1])
      ) {
        continue;
      }
      if (properSegmentsCross(a1, a2, b1, b2)) return true;
    }
  }
  return false;
}

/**
 * Validate 0mm Stage 4 `detectedModels` hierarchy independently before Stage 6 offsetting.
 */
export function validateDetectedModelsHierarchy(detectedModels, pageWmm = 100, pageHmm = 100) {
  const models = Array.isArray(detectedModels) ? detectedModels : [];
  const issues = [];

  for (let i = 0; i < models.length; i++) {
    const m = models[i];
    const stickerNum = (m?.groupId ?? i) + 1;
    const outers = [m?.primaryOuterMm, ...(m?.satelliteOutersMm || [])].filter(Boolean);
    if (outers.length === 0) {
      issues.push({ sticker: stickerNum, code: 'EMPTY_OUTER_MODEL', reason: 'Model không có đường bao ngoài' });
      continue;
    }
    for (let o = 0; o < outers.length; o++) {
      const op = outers[o];
      if (!hasFinite2DPts(op)) {
        issues.push({ sticker: stickerNum, code: 'INVALID_OUTER_COORDS', reason: 'Outer loop thiếu điểm hữu hạn' });
        continue;
      }
      if (signedAreaMm2(op) <= 0) {
        issues.push({ sticker: stickerNum, code: 'OUTER_WINDING_NOT_CW', reason: 'Outer loop không theo chiều CW' });
      }
    }
    const holes = m?.verifiedHolesMm || [];
    for (let h = 0; h < holes.length; h++) {
      const hp = holes[h];
      if (!hasFinite2DPts(hp)) {
        issues.push({ sticker: stickerNum, holeIndex: h, code: 'INVALID_HOLE_COORDS', reason: 'Hole thiếu điểm hữu hạn' });
        continue;
      }
      if (signedAreaMm2(hp) >= 0) {
        issues.push({ sticker: stickerNum, holeIndex: h, code: 'HOLE_WINDING_NOT_CCW', reason: 'Hole không theo chiều CCW' });
      }
    }
  }

  let wholeSheetWrapperDetected = false;
  if (models.length === 1 && pageWmm > 0 && pageHmm > 0) {
    const m0 = models[0];
    const bb = m0.bboxMm || computePolyBboxMm(m0.primaryOuterMm);
    const rectArea = Math.max(1e-6, bb.width * bb.height);
    const fillRatio = (m0.areaMm2 || Math.abs(signedAreaMm2(m0.primaryOuterMm))) / rectArea;
    if (bb.width >= 0.94 * pageWmm && bb.height >= 0.94 * pageHmm && fillRatio >= 0.90) {
      wholeSheetWrapperDetected = true;
    }
  }

  return {
    valid: issues.length === 0,
    issues,
    wholeSheetWrapperDetected,
  };
}

/**
 * Stage 5 Entry Point:
 * Full geometry, winding, hole containment, hole-hole non-intersection, and whole-sheet wrapper validation.
 */
export function validateDetectedAndOffsetContours(
  cutContours,
  bleedContours = [],
  pageWmm = 100,
  pageHmm = 100,
  opts = {}
) {
  const safeCuts = Array.isArray(cutContours) ? cutContours : [];
  const hasAnyBleed = Array.isArray(bleedContours) && bleedContours.some(Boolean);
  const safeBleeds = hasAnyBleed ? bleedContours : [];
  const effW = Number(pageWmm) > 0 ? Number(pageWmm) : 100;
  const effH = Number(pageHmm) > 0 ? Number(pageHmm) : 100;

  let base = validateContoursGeometry(safeCuts, safeBleeds, effW, effH, opts);
  // Recheck suspect raster cuts at tight turns where coarse chords may cross.
  // Only the validation copy is tessellated. Keep the original curves for export.
  if (base.selfIntersections) {
    const refined = safeCuts.slice();
    for (const { sticker, reason } of base.cutIssues) {
      if (!reason.startsWith('CUT tự giao')) continue;
      const cut = safeCuts[sticker - 1];
      const cmds = cut?.beziersMm;
      if (cut?.provenance !== 'PNG_ALPHA_CLIPPER2' || !cmds?.length || !isLoopExplicitlyClosed(cut)) continue;
      if (cmds.some((cmd, i) => i > 0 && cmd.type === 'C' && hasInteriorLoop(cmds[i - 1].to, cmd))) continue;
      const checked = tessellateAndVerifyContourMm(cut, { flatnessMm: 0.001, closeTolMm: 0.0001 });
      if (checked.valid) refined[sticker - 1] = checked.poly;
    }
    if (refined.some((cut, i) => cut !== safeCuts[i])) {
      const recheck = validateContoursGeometry(refined, safeBleeds, effW, effH, opts);
      recheck.totalBezierSegments = base.totalBezierSegments;
      base = recheck;
    }
  }
  const hierarchyIssues = [];
  let holeCount = 0;

  for (let i = 0; i < safeCuts.length; i++) {
    const cut = safeCuts[i];
    const stickerNum = i + 1;

    if (!isLoopExplicitlyClosed(cut)) {
      const reason = 'Đường CUT không khép kín (dist(first,last) > 1e-4 và closed !== true)';
      hierarchyIssues.push({ sticker: stickerNum, code: 'CUT_NOT_CLOSED', reason });
      if (!base.errors.some((e) => e.includes(`Tem #${stickerNum}`) && e.includes('khép kín'))) {
        base.errors.push(`Tem #${stickerNum}: ${reason}`);
      }
      continue;
    }

    const outerPts = flattenContourToPointsMm(cut, 0.01);
    const outerSignedArea = signedAreaMm2(outerPts.length >= 3 ? outerPts : cut);
    if (outerSignedArea <= 0) {
      const reason = 'Đường CUT ngoài không đúng chiều kim đồng hồ (CW, signedArea > 0)';
      hierarchyIssues.push({ sticker: stickerNum, code: 'OUTER_WINDING_NOT_CW', reason });
      base.errors.push(`Tem #${stickerNum}: ${reason}`);
    }

    const outerBbox = computePolyBboxMm(outerPts.length >= 3 ? outerPts : cut);
    const holes = Array.isArray(cut.holesMm) ? cut.holesMm : [];
    const validHoleEntries = [];

    for (let h = 0; h < holes.length; h++) {
      const hole = holes[h];
      holeCount++;

      if (!isLoopExplicitlyClosed(hole)) {
        const reason = `Lỗ trong #${h + 1} không khép kín hoặc tọa độ không hợp lệ`;
        hierarchyIssues.push({ sticker: stickerNum, holeIndex: h, code: 'HOLE_NOT_CLOSED', reason });
        base.errors.push(`Tem #${stickerNum}: ${reason}`);
        continue;
      }

      const holePts = flattenContourToPointsMm(hole, 0.01);
      const effHolePts = holePts.length >= 3 ? holePts : hole;
      const holeSignedArea = signedAreaMm2(effHolePts);
      if (holeSignedArea >= 0) {
        const reason = `Lỗ trong #${h + 1} không đúng ngược chiều kim đồng hồ (CCW, signedArea < 0)`;
        hierarchyIssues.push({ sticker: stickerNum, holeIndex: h, code: 'HOLE_WINDING_NOT_CCW', reason });
        base.errors.push(`Tem #${stickerNum}: ${reason}`);
      }

      const holeBbox = computePolyBboxMm(effHolePts);
      const bboxInside =
        holeBbox.minX >= outerBbox.minX - 1e-3 &&
        holeBbox.maxX <= outerBbox.maxX + 1e-3 &&
        holeBbox.minY >= outerBbox.minY - 1e-3 &&
        holeBbox.maxY <= outerBbox.maxY + 1e-3;

      const refOuter = outerPts.length >= 3 ? outerPts : cut;
      const sampleInside =
        pointInPolygonMm(effHolePts[0], refOuter) &&
        pointInPolygonMm(effHolePts[Math.floor(effHolePts.length / 2)], refOuter);
      const crossesOuter = polygonsEdgesCross(effHolePts, refOuter);

      if (!bboxInside || !sampleInside || crossesOuter) {
        const reason = `Lỗ trong #${h + 1} vượt ra ngoài hoặc cắt ngang đường bao CUT cha`;
        hierarchyIssues.push({ sticker: stickerNum, holeIndex: h, code: 'HOLE_OUTSIDE_PARENT', reason });
        base.errors.push(`Tem #${stickerNum}: ${reason}`);
      }

      validHoleEntries.push({ index: h, hole, pts: effHolePts, bbox: holeBbox });
    }

    // Check pairwise hole-hole non-intersection
    for (let a = 0; a < validHoleEntries.length; a++) {
      for (let b = a + 1; b < validHoleEntries.length; b++) {
        const A = validHoleEntries[a];
        const B = validHoleEntries[b];
        if (
          A.bbox.maxX < B.bbox.minX ||
          B.bbox.maxX < A.bbox.minX ||
          A.bbox.maxY < B.bbox.minY ||
          B.bbox.maxY < A.bbox.minY
        ) {
          continue;
        }
        const ov = clipper2ContoursOverlapMm(A.hole, B.hole, { flatnessMm: 0.01, minAreaMm2: 0.002 });
        const crossed = polygonsEdgesCross(A.pts, B.pts);
        const nested = pointInPolygonMm(A.pts[0], B.pts) || pointInPolygonMm(B.pts[0], A.pts);
        if (ov.overlaps || crossed || nested) {
          const reason = `Lỗ trong #${A.index + 1} và #${B.index + 1} giao cắt hoặc lồng nhau`;
          hierarchyIssues.push({
            sticker: stickerNum,
            holeIndex: A.index,
            otherHoleIndex: B.index,
            code: 'HOLE_HOLE_INTERSECTION',
            reason,
          });
          base.errors.push(`Tem #${stickerNum}: ${reason}`);
        }
      }
    }
  }

  // Whole-sheet wrapper trap detector (independent of candidateRegionCount!)
  let wholeSheetWrapperDetected = false;
  if (safeCuts.length === 1 && effW > 0 && effH > 0) {
    const c0 = safeCuts[0];
    const pts0 = flattenContourToPointsMm(c0, 0.02);
    const ref0 = pts0.length >= 3 ? pts0 : c0;
    if (Array.isArray(ref0) && ref0.length >= 3) {
      const bb0 = computePolyBboxMm(ref0);
      const bboxArea = Math.max(1e-6, bb0.width * bb0.height);
      const polyArea = Math.abs(signedAreaMm2(ref0));
      const rectFillRatio = polyArea / bboxArea;
      if (bb0.width >= 0.94 * effW && bb0.height >= 0.94 * effH && rectFillRatio >= 0.90) {
        wholeSheetWrapperDetected = true;
        base.warnings.push(
          'Phát hiện 1 đường CUT chữ nhật bao trùm >= 94% toàn bộ trang (nghi ngờ nền trắng/SMask chưa tách nền).'
        );
      }
    }
  }

  const hierarchyValid = hierarchyIssues.length === 0;
  if (!hierarchyValid) {
    base.geometryValid = false;
    base.valid = false;
    base.productionReady = false;
  }

  base.hierarchyValid = hierarchyValid;
  base.hierarchyIssues = hierarchyIssues;
  base.holeCount = holeCount;
  base.wholeSheetWrapperDetected = wholeSheetWrapperDetected;
  return base;
}
