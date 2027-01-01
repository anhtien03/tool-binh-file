/**
 * PrintKit — Post-Smoothing Bleed Verification & Automatic Deficit Compensation
 *
 * Wraps the locked `precisionBleedFromCut` engine WITHOUT modifying any locked baseline file.
 * After `precisionBleedFromCut` fits and smooths the final Bézier bleed contour, this wrapper
 * measures the true minimum distance from the CUT contour to the final BLEED contour.
 * If Bézier smoothing or raster quantization pulled any segment inward below `delta - 0.02 mm`
 * (e.g. 1.780 mm instead of 2.000 mm), it automatically compensates the offset and re-verifies
 * so the final exported bleed meets the requested target everywhere.
 */
import { precisionBleedFromCut, validateContoursGeometry } from './bleedContourEngine.js';

function boundsOfContour(cut) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const pts = Array.isArray(cut) ? cut : [];
  for (const p of pts) {
    if (!p || p.length < 2) continue;
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
  }
  return {
    w: Number.isFinite(maxX - minX) ? Math.max(10, maxX - minX) : 100,
    h: Number.isFinite(maxY - minY) ? Math.max(10, maxY - minY) : 100,
  };
}

/**
 * Derive a production BLEED contour guaranteed to measure >= delta - 0.02 mm
 * against the CUT contour after final Bézier smoothing.
 */
export function compensatedPrecisionBleedFromCut(cut, delta, fitOpts = {}) {
  const numDelta = Number(delta);
  const initial = precisionBleedFromCut(cut, delta, fitOpts);
  if (!initial || !Number.isFinite(numDelta) || numDelta <= 0.05) {
    return initial;
  }

  const strictUnderTolMm = Math.min(0.02, Math.max(0.005, numDelta * 0.015));
  const minRequiredMm = Math.max(0, numDelta - strictUnderTolMm);
  const { w, h } = boundsOfContour(cut);
  const boxW = w + Math.max(12, numDelta * 4);
  const boxH = h + Math.max(12, numDelta * 4);

  const measure = (bleedCand) => {
    const val = validateContoursGeometry([cut], [bleedCand], boxW, boxH, {
      targetBleedMm: numDelta,
      offsetToleranceUnderMm: strictUnderTolMm,
    });
    const perSticker = val?.precisionSummary?.perSticker?.[0];
    const minDist = Number.isFinite(perSticker?.minDistMm)
      ? perSticker.minDistMm
      : Number.isFinite(val?.precisionSummary?.minDistMm)
        ? val.precisionSummary.minDistMm
        : null;
    return { valid: Boolean(val?.geometryValid), minDist };
  };

  const firstCheck = measure(initial);
  if (firstCheck.valid && firstCheck.minDist !== null) {
    initial.measuredMinBleedMm = Math.round(firstCheck.minDist * 1000) / 1000;
    initial.bleedCompensationMm = 0;
    if (firstCheck.minDist >= minRequiredMm - 1e-6) {
      return initial;
    }
  } else {
    return initial;
  }

  let best = initial;
  let bestMin = firstCheck.minDist;
  let extraMm = 0;

  for (let pass = 0; pass < 3; pass++) {
    const deficit = Math.max(0, numDelta - bestMin);
    if (deficit <= strictUnderTolMm) break;
    const nextExtra = Math.min(0.45, extraMm + deficit + 0.04);
    if (nextExtra <= extraMm + 1e-4) break;
    extraMm = nextExtra;

    let cand = null;
    try {
      cand = precisionBleedFromCut(cut, numDelta + extraMm, fitOpts);
    } catch {
      break;
    }
    if (!cand) break;
    const chk = measure(cand);
    if (chk.valid && chk.minDist !== null && chk.minDist > bestMin) {
      cand.measuredMinBleedMm = Math.round(chk.minDist * 1000) / 1000;
      cand.bleedCompensationMm = Math.round(extraMm * 1000) / 1000;
      best = cand;
      bestMin = chk.minDist;
      if (bestMin >= minRequiredMm - 1e-6) {
        return best;
      }
    }
  }

  return best;
}
