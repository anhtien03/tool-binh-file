/**
 * PrintKit Sticker Pipeline — Canonical Geometric Die Fitter & Shared Master Template Harmonizer
 *
 * Implements the Illustrator prepress rule for geometric labels (such as "Mèo Bông Store" rounded
 * rectangles and "Nước Ép Cam Tươi" circles):
 *  - Detects true Circles and Rounded Rectangles via Signed Distance Field (SDF) fitting.
 *  - Builds exact mathematical Cubic Bézier paths (4 arcs for Circle; 4 straight lines + 4 circular
 *    arcs with κ = 0.5522847498 for Rounded Rectangle).
 *  - Harmonizes congruent copies across a sheet so every copy shares the exact same Master Die
 *    dimensions and corner radius (`masterTemplateId`, `widthMm`, `heightMm`, `cornerRadiusMm`).
 *
 * 100% pure JS — browser, WebWorker, and Node ESM compatible.
 */

const KAPPA = 0.5522847498307936;

function r4(v) {
  return Math.round(v * 10000) / 10000;
}

function medianOf(arr) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

function sampleCubicPts(p0, c1, c2, p3, steps = 10, out = []) {
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    const mt = 1 - t;
    out.push([
      r4(mt ** 3 * p0[0] + 3 * mt ** 2 * t * c1[0] + 3 * mt * t ** 2 * c2[0] + t ** 3 * p3[0]),
      r4(mt ** 3 * p0[1] + 3 * mt ** 2 * t * c1[1] + 3 * mt * t ** 2 * c2[1] + t ** 3 * p3[1]),
    ]);
  }
}

function copyContourMeta(dst, src) {
  if (!src || !dst) return dst;
  if (src.compIdx !== undefined) dst.compIdx = src.compIdx;
  if (src.groupId !== undefined) dst.groupId = src.groupId;
  if (src.baseLoopsMm !== undefined) dst.baseLoopsMm = src.baseLoopsMm;
  if (src.baseHolesMm !== undefined) dst.baseHolesMm = src.baseHolesMm;
  dst.holesMm = Array.isArray(src.holesMm) ? src.holesMm : [];
  dst.provenance = src.provenance || 'PNG_ALPHA_CLIPPER2';
  dst.closed = true;
  dst.winding = 'CW';
  return dst;
}

/**
 * Build an exact CW Circle / Ellipse Studio contour centered at `(cx, cy)` with radii `(rx, ry)`.
 */
export function buildExactEllipseContourMm(cx, cy, rx, ry = rx, basePoly = null) {
  const erx = Math.max(0.5, Number(rx) || 1);
  const ery = Math.max(0.5, Number(ry) || erx);
  const kx = erx * KAPPA;
  const ky = ery * KAPPA;

  const pTop = [r4(cx), r4(cy - ery)];
  const pRight = [r4(cx + erx), r4(cy)];
  const pBot = [r4(cx), r4(cy + ery)];
  const pLeft = [r4(cx - erx), r4(cy)];

  const beziersMm = [
    { type: 'M', to: pTop },
    { type: 'C', c1: [r4(cx + kx), r4(cy - ery)], c2: [r4(cx + erx), r4(cy - ky)], to: pRight },
    { type: 'C', c1: [r4(cx + erx), r4(cy + ky)], c2: [r4(cx + kx), r4(cy + ery)], to: pBot },
    { type: 'C', c1: [r4(cx - kx), r4(cy + ery)], c2: [r4(cx - erx), r4(cy + ky)], to: pLeft },
    { type: 'C', c1: [r4(cx - erx), r4(cy - ky)], c2: [r4(cx - kx), r4(cy - ery)], to: pTop },
  ];

  const pts = [pTop];
  let prev = pTop;
  for (let i = 1; i < beziersMm.length; i++) {
    const cmd = beziersMm[i];
    sampleCubicPts(prev, cmd.c1, cmd.c2, cmd.to, 12, pts);
    prev = cmd.to;
  }
  pts.pop(); // remove duplicate closing vertex in polygon ring

  pts.beziersMm = beziersMm;
  copyContourMeta(pts, basePoly);
  pts.canonicalShape = Math.abs(erx - ery) <= 0.05
    ? { type: 'circle', cx: r4(cx), cy: r4(cy), radiusMm: r4((erx + ery) * 0.5), widthMm: r4(erx * 2), heightMm: r4(ery * 2) }
    : { type: 'oval', cx: r4(cx), cy: r4(cy), widthMm: r4(erx * 2), heightMm: r4(ery * 2) };
  return pts;
}

/**
 * Build an exact CW Illustrator-grade Rounded Rectangle Studio contour centered at `(cx, cy)`
 * with dimensions `widthMm × heightMm` and corner radius `cornerRadiusMm`.
 */
export function buildExactRoundedRectContourMm(cx, cy, widthMm, heightMm, cornerRadiusMm = 0, basePoly = null) {
  const w = Math.max(1.0, Number(widthMm) || 10);
  const h = Math.max(1.0, Number(heightMm) || 10);
  const maxR = Math.min(w, h) * 0.5;
  const r = Math.max(0, Math.min(maxR, Number(cornerRadiusMm) || 0));

  const x0 = cx - w * 0.5;
  const x1 = cx + w * 0.5;
  const y0 = cy - h * 0.5;
  const y1 = cy + h * 0.5;

  if (r <= 0.02) {
    const pTL = [r4(x0), r4(y0)];
    const pTR = [r4(x1), r4(y0)];
    const pBR = [r4(x1), r4(y1)];
    const pBL = [r4(x0), r4(y1)];
    const pts = [pTL, pTR, pBR, pBL];
    pts.beziersMm = [
      { type: 'M', to: pTL },
      { type: 'L', to: pTR },
      { type: 'L', to: pBR },
      { type: 'L', to: pBL },
      { type: 'L', to: pTL },
    ];
    copyContourMeta(pts, basePoly);
    pts.canonicalShape = { type: 'rect', cx: r4(cx), cy: r4(cy), widthMm: r4(w), heightMm: r4(h), cornerRadiusMm: 0 };
    return pts;
  }

  const k = r * KAPPA;
  const pTopStart = [r4(x0 + r), r4(y0)];
  const pTopEnd = [r4(x1 - r), r4(y0)];
  const pRightStart = [r4(x1), r4(y0 + r)];
  const pRightEnd = [r4(x1), r4(y1 - r)];
  const pBotStart = [r4(x1 - r), r4(y1)];
  const pBotEnd = [r4(x0 + r), r4(y1)];
  const pLeftStart = [r4(x0), r4(y1 - r)];
  const pLeftEnd = [r4(x0), r4(y0 + r)];

  const beziersMm = [
    { type: 'M', to: pTopStart },
    ...(Math.hypot(pTopEnd[0] - pTopStart[0], pTopEnd[1] - pTopStart[1]) > 1e-4 ? [{ type: 'L', to: pTopEnd }] : []),
    {
      type: 'C',
      c1: [r4(x1 - r + k), r4(y0)],
      c2: [r4(x1), r4(y0 + r - k)],
      to: pRightStart,
    },
    ...(Math.hypot(pRightEnd[0] - pRightStart[0], pRightEnd[1] - pRightStart[1]) > 1e-4 ? [{ type: 'L', to: pRightEnd }] : []),
    {
      type: 'C',
      c1: [r4(x1), r4(y1 - r + k)],
      c2: [r4(x1 - r + k), r4(y1)],
      to: pBotStart,
    },
    ...(Math.hypot(pBotEnd[0] - pBotStart[0], pBotEnd[1] - pBotStart[1]) > 1e-4 ? [{ type: 'L', to: pBotEnd }] : []),
    {
      type: 'C',
      c1: [r4(x0 + r - k), r4(y1)],
      c2: [r4(x0), r4(y1 - r + k)],
      to: pLeftStart,
    },
    ...(Math.hypot(pLeftEnd[0] - pLeftStart[0], pLeftEnd[1] - pLeftStart[1]) > 1e-4 ? [{ type: 'L', to: pLeftEnd }] : []),
    {
      type: 'C',
      c1: [r4(x0), r4(y0 + r - k)],
      c2: [r4(x0 + r - k), r4(y0)],
      to: pTopStart,
    },
  ];

  const pts = [pTopStart];
  let prev = pTopStart;
  for (let i = 1; i < beziersMm.length; i++) {
    const cmd = beziersMm[i];
    if (cmd.type === 'L') {
      pts.push(cmd.to);
    } else if (cmd.type === 'C') {
      sampleCubicPts(prev, cmd.c1, cmd.c2, cmd.to, 8, pts);
    }
    prev = cmd.to;
  }
  pts.pop();

  pts.beziersMm = beziersMm;
  copyContourMeta(pts, basePoly);
  pts.canonicalShape = {
    type: 'rounded_rect',
    cx: r4(cx),
    cy: r4(cy),
    widthMm: r4(w),
    heightMm: r4(h),
    cornerRadiusMm: r4(r),
  };
  return pts;
}

/**
 * Fit & classify a single 0mm contour polygon against exact Circle and Rounded-Rectangle SDF models.
 */
export function analyzeCanonicalShapeCandidateMm(pts) {
  if (!Array.isArray(pts) || pts.length < 8) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, area2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = pts[i];
    const [nx, ny] = pts[(i + 1) % pts.length];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    area2 += x * ny - nx * y;
  }
  const w = maxX - minX;
  const h = maxY - minY;
  if (w < 6.0 || h < 6.0) return null;
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const area = Math.abs(area2) * 0.5;
  const fillRatio = area / Math.max(1e-6, w * h);
  const rx = w * 0.5;
  const ry = h * 0.5;

  // 1. Check Circle fit
  const aspect = w / h;
  if (aspect >= 0.93 && aspect <= 1.07 && fillRatio >= 0.75 && fillRatio <= 0.815) {
    let sumEll = 0;
    let maxEll = 0;
    const meanR = (rx + ry) * 0.5;
    for (let i = 0; i < pts.length; i++) {
      const d = Math.hypot(pts[i][0] - cx, pts[i][1] - cy);
      const e = Math.abs(d - meanR);
      sumEll += e;
      if (e > maxEll) maxEll = e;
    }
    const meanErr = sumEll / pts.length;
    if (meanErr <= 0.14 && maxEll <= 0.36) {
      return {
        type: 'circle',
        cx,
        cy,
        widthMm: meanR * 2,
        heightMm: meanR * 2,
        cornerRadiusMm: meanR,
        meanErrorMm: meanErr,
        maxErrorMm: maxEll,
      };
    }
  }

  // 2. Check Rounded Rectangle fit (requires genuine rounded corners R >= 0.8mm so sharp rects aren't altered)
  if (fillRatio >= 0.86 && fillRatio <= 0.996) {
    const minHalf = Math.min(rx, ry);
    const minCandR = Math.max(0.75, minHalf * 0.07);
    const maxCandR = minHalf * 0.46;
    if (maxCandR > minCandR) {
      let bestR = minCandR;
      let bestMean = Infinity;
      let bestMax = Infinity;
      const step = Math.max(0.05, (maxCandR - minCandR) / 36);
      for (let r = minCandR; r <= maxCandR + 1e-6; r += step) {
        const hx = rx - r;
        const hy = ry - r;
        let sumE = 0;
        let mxE = 0;
        for (let i = 0; i < pts.length; i++) {
          const qx = Math.abs(pts[i][0] - cx) - hx;
          const qy = Math.abs(pts[i][1] - cy) - hy;
          const outLen = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
          const inNeg = Math.min(Math.max(qx, qy), 0);
          const ae = Math.abs(outLen + inNeg - r);
          sumE += ae;
          if (ae > mxE) mxE = ae;
        }
        const mE = sumE / pts.length;
        if (mE < bestMean) {
          bestMean = mE;
          bestMax = mxE;
          bestR = r;
        }
      }
      if (bestMean <= 0.045 && bestMax <= 0.16) {
        return {
          type: 'rounded_rect',
          cx,
          cy,
          widthMm: w,
          heightMm: h,
          cornerRadiusMm: bestR,
          meanErrorMm: bestMean,
          maxErrorMm: bestMax,
        };
      }
    }
  }

  return null;
}

/**
 * Detect canonical Circles & Rounded Rectangles (such as the "Mèo Bông Store" row) and
 * synchronize congruent copies onto one shared Master Die Template so every copy has
 * 100% identical dimensions, corner radius, and Bézier geometry.
 */
export function detectAndHarmonizeCanonicalSheetShapes(
  models,
  cutContours,
  {
    globalShapeMode = 'auto',
    perStickerOverrides = {},
    defaultOffsetMm = 0,
  } = {}
) {
  if (!Array.isArray(cutContours) || cutContours.length === 0) return cutContours;

  // Map each cutContour back to its 0mm primaryOuterMm (only single-outer hole-free models qualify for auto canonical)
  const modelByGroupId = new Map();
  if (Array.isArray(models)) {
    for (let i = 0; i < models.length; i++) {
      const m = models[i];
      if (m) modelByGroupId.set(Number.isInteger(m.groupId) ? m.groupId : i, m);
    }
  }

  const candidates = new Array(cutContours.length).fill(null);
  for (let i = 0; i < cutContours.length; i++) {
    const cut = cutContours[i];
    if (!Array.isArray(cut) || cut.length < 3) continue;
    const gid = cut.compIdx !== undefined ? cut.compIdx : i;
    const ov = perStickerOverrides?.[gid] || {};
    const localShape = ov.shapeMode && ov.shapeMode !== 'default' ? ov.shapeMode : globalShapeMode || 'auto';
    const localOff = ov.offsetMm !== undefined ? Number(ov.offsetMm) || 0 : Number(defaultOffsetMm) || 0;
    const model = modelByGroupId.get(gid);

    if (localShape === 'rounded_rect') {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      const refPts = model?.primaryOuterMm || cut;
      for (const [x, y] of refPts) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      const fit = analyzeCanonicalShapeCandidateMm(refPts);
      const baseW = maxX - minX;
      const baseH = maxY - minY;
      const baseR = fit?.type === 'rounded_rect'
        ? fit.cornerRadiusMm
        : Number.isFinite(Number(ov.cornerRadiusMm))
          ? Number(ov.cornerRadiusMm)
          : Math.min(baseW, baseH) * 0.14;
      candidates[i] = {
        type: 'rounded_rect',
        cx: (minX + maxX) * 0.5,
        cy: (minY + maxY) * 0.5,
        widthMm: Math.max(1, baseW + localOff * 2),
        heightMm: Math.max(1, baseH + localOff * 2),
        cornerRadiusMm: Math.max(0, baseR + localOff),
        explicit: true,
      };
      continue;
    }

    if (localShape !== 'auto') continue;
    if (!model) continue;
    const hasSatellites = Array.isArray(model.satelliteOutersMm) && model.satelliteOutersMm.length > 0;
    const hasHoles = Array.isArray(model.verifiedHolesMm) && model.verifiedHolesMm.length > 0;
    if (hasSatellites || hasHoles) continue;

    if (model._cachedCanonicalFit === undefined) {
      model._cachedCanonicalFit = analyzeCanonicalShapeCandidateMm(model.primaryOuterMm) || null;
    }
    const autoFit = model._cachedCanonicalFit;
    if (!autoFit) continue;

    // For rounded-rect badges with cream border at offset=0, inset by 0.04mm so the die sits
    // cleanly inside the 0.5px outer alpha anti-alias fringe right on the crisp cream rim!
    const rimTrimMm = autoFit.type === 'rounded_rect' && Math.abs(localOff) < 1e-4 ? -0.04 : 0;
    const delta = localOff + rimTrimMm;
    candidates[i] = {
      type: autoFit.type,
      cx: autoFit.cx,
      cy: autoFit.cy,
      widthMm: Math.max(1, autoFit.widthMm + delta * 2),
      heightMm: Math.max(1, autoFit.heightMm + delta * 2),
      cornerRadiusMm: Math.max(0, autoFit.cornerRadiusMm + delta),
      explicit: false,
    };
  }

  // Cluster congruent canonical candidates (same type, W/H within 0.55mm, R within 0.45mm) -> Shared Master Die!
  const assignedCluster = new Int32Array(cutContours.length).fill(-1);
  const clusters = [];
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (!c || assignedCluster[i] >= 0) continue;
    const members = [i];
    assignedCluster[i] = clusters.length;
    for (let j = i + 1; j < candidates.length; j++) {
      const o = candidates[j];
      if (!o || assignedCluster[j] >= 0 || o.type !== c.type) continue;
      if (
        Math.abs(o.widthMm - c.widthMm) <= 0.55 &&
        Math.abs(o.heightMm - c.heightMm) <= 0.55 &&
        Math.abs(o.cornerRadiusMm - c.cornerRadiusMm) <= 0.45
      ) {
        assignedCluster[j] = clusters.length;
        members.push(j);
      }
    }
    clusters.push({ type: c.type, members });
  }

  const out = cutContours.slice();
  for (let cIdx = 0; cIdx < clusters.length; cIdx++) {
    const cl = clusters[cIdx];
    // Auto-harmonize rounded rectangles always (even single Mèo Bông!) and circles when >= 2 copies share a row/sheet
    if (cl.type === 'circle' && cl.members.length < 2 && !candidates[cl.members[0]]?.explicit) {
      continue;
    }
    const masterW = medianOf(cl.members.map((m) => candidates[m].widthMm));
    const masterH = medianOf(cl.members.map((m) => candidates[m].heightMm));
    const masterR = medianOf(cl.members.map((m) => candidates[m].cornerRadiusMm));
    const templateId = `MASTER_${cl.type.toUpperCase()}_${cIdx + 1}`;

    for (const idx of cl.members) {
      const cand = candidates[idx];
      const orig = cutContours[idx];
      const built =
        cl.type === 'circle'
          ? buildExactEllipseContourMm(cand.cx, cand.cy, masterW * 0.5, masterH * 0.5, orig)
          : buildExactRoundedRectContourMm(cand.cx, cand.cy, masterW, masterH, masterR, orig);
      built.masterTemplate = {
        templateId,
        type: cl.type,
        widthMm: r4(masterW),
        heightMm: r4(masterH),
        cornerRadiusMm: r4(masterR),
        copyCount: cl.members.length,
      };
      if (built.canonicalShape) {
        built.canonicalShape.masterClusterId = templateId;
      }
      out[idx] = built;
    }
  }

  return out;
}

/**
 * Fit an arbitrary Studio contour to its best canonical Rounded Rectangle (SDF corner radius or 12% min-side fallback).
 */
export function fitCanonicalRoundedRectMm(poly) {
  if (!Array.isArray(poly) || poly.length < 3) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of poly) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const w = maxX - minX;
  const h = maxY - minY;
  if (w < 1.0 || h < 1.0) return null;
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cand = analyzeCanonicalShapeCandidateMm(poly);
  const cornerR =
    cand?.type === 'rounded_rect' && cand.cornerRadiusMm > 0.2
      ? cand.cornerRadiusMm
      : Math.max(0.8, Math.min(w, h) * 0.13);
  const contour = buildExactRoundedRectContourMm(cx, cy, w, h, cornerR, poly);
  return { contour, widthMm: w, heightMm: h, cornerRadiusMm: cornerR };
}

/**
 * Manually stamp a selected sticker's canonical or custom CUT shape onto all congruent copies on the sheet
 * (aligned by each copy's centroid).
 */
export function applyMasterCutToCongruentCopiesMm(contoursMm, sourceStickerIndex, { sizeToleranceMm = 1.2 } = {}) {
  if (!Array.isArray(contoursMm) || sourceStickerIndex < 0 || sourceStickerIndex >= contoursMm.length) {
    return { contours: contoursMm, updatedIndices: [], appliedIndices: [] };
  }
  const src = contoursMm[sourceStickerIndex];
  if (!Array.isArray(src) || src.length < 3) return { contours: contoursMm, updatedIndices: [], appliedIndices: [] };

  const bboxOf = (poly) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of poly) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    return { cx: (minX + maxX) * 0.5, cy: (minY + maxY) * 0.5, w: maxX - minX, h: maxY - minY };
  };

  const srcBox = bboxOf(src);
  const updatedIndices = [];
  const next = contoursMm.map((poly, idx) => {
    if (idx === sourceStickerIndex || !Array.isArray(poly) || poly.length < 3) return poly;
    const b = bboxOf(poly);
    if (Math.abs(b.w - srcBox.w) > sizeToleranceMm || Math.abs(b.h - srcBox.h) > sizeToleranceMm) {
      return poly;
    }
    const dx = b.cx - srcBox.cx;
    const dy = b.cy - srcBox.cy;
    const shifted = src.map(([x, y]) => [r4(x + dx), r4(y + dy)]);
    if (Array.isArray(src.beziersMm)) {
      shifted.beziersMm = src.beziersMm.map((cmd) => {
        if (cmd.type === 'M' || cmd.type === 'L') {
          return { type: cmd.type, to: [r4(cmd.to[0] + dx), r4(cmd.to[1] + dy)] };
        }
        if (cmd.type === 'C') {
          return {
            type: 'C',
            c1: [r4(cmd.c1[0] + dx), r4(cmd.c1[1] + dy)],
            c2: [r4(cmd.c2[0] + dx), r4(cmd.c2[1] + dy)],
            to: [r4(cmd.to[0] + dx), r4(cmd.to[1] + dy)],
          };
        }
        return cmd;
      });
    }
    copyContourMeta(shifted, poly);
    if (src.canonicalShape) {
      shifted.canonicalShape = { ...src.canonicalShape, cx: r4(b.cx), cy: r4(b.cy) };
    }
    if (src.masterTemplate) {
      shifted.masterTemplate = { ...src.masterTemplate };
    }
    updatedIndices.push(idx);
    return shifted;
  });

  for (const key of Object.keys(contoursMm)) {
    if (!/^\d+$/.test(key)) next[key] = contoursMm[key];
  }
  return { contours: next, updatedIndices, appliedIndices: updatedIndices };
}
