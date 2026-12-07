/**
 * PrintKit Architecture V1 — True-Shape 2D Curve-to-Curve Multi-Angle Interlock Packer Tests
 *
 * Verifies:
 *  - Pair 1 (135×112.75 mm T-tag on 320×330 mm, inset=7, bleed=2.0) -> 6 items (> 4 baseline, +50%)
 *  - Pair 4 (230×115.09 mm Crest/Medallion on 320×360 mm, inset=10, bleed=4.0) -> 3 items (> 2 baseline, +50%)
 *  - Pair 5 (182×155.47 mm T-hanger on 320×360 mm, inset=10, bleed=4.0) -> 3 items (> 2 baseline, +50%)
 *  - Pair 6 (182×152.00 mm T-hanger on 320×360 mm, inset=10, bleed=2.0) -> 4 items (> 2 baseline, +100%)
 *  - Every winning layout passes `packSheetTemplateGrid` (explicitPlacements) + `validateTemplateContoursH2`
 *    with ZERO `CUT_COLLISION`, ZERO `CUT_GAP_VIOLATION`, and ZERO `BLEED_INTRUDES_NEIGHBOR_CUT`!
 *  - Full backward compatibility of `packSheetTemplateGrid` when `explicitPlacements` is omitted/empty.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  packTrueShapeInterlock,
  polygonMinDistanceMm,
  sampleLocalContourToPolygonMm,
} from '../resources/js/engine/trueShapeInterlockPacker.js';
import {
  packSheetTemplateGrid,
  GridPackingError,
} from '../resources/js/engine/gridPackingH2.js';
import { validateTemplateContoursH2 } from '../resources/js/engine/productionPlanValidatorH2.js';
import {
  computeParametricMarkLayout,
  SAFE_ZONE_CORNER_STYLES,
} from '../resources/js/engine/parametricMarkGeometry.js';
import { getMarkQuietZoneRectsMm } from '../resources/js/engine/machineCompatibilityProfiles.js';

/**
 * Append cubic Bézier circular arc segments (CW in Y-down screen coordinates)
 * from angle `a0` to `a1` (`a1 > a0`, in radians) around `(cx, cy)` with radius `r`.
 */
function appendArcBeziersCW(cmds, cx, cy, r, a0, a1) {
  const total = a1 - a0;
  const segs = Math.max(1, Math.ceil(Math.abs(total) / (Math.PI / 2)));
  const dTheta = total / segs;
  const k = (4 / 3) * Math.tan(dTheta / 4);

  for (let s = 0; s < segs; s++) {
    const t0 = a0 + s * dTheta;
    const t1 = t0 + dTheta;
    const cos0 = Math.cos(t0);
    const sin0 = Math.sin(t0);
    const cos1 = Math.cos(t1);
    const sin1 = Math.sin(t1);
    const x0 = cx + r * cos0;
    const y0 = cy + r * sin0;
    const x3 = cx + r * cos1;
    const y3 = cy + r * sin1;
    const c1 = [x0 - k * r * sin0, y0 + k * r * cos0];
    const c2 = [x3 + k * r * sin1, y3 - k * r * cos1];
    cmds.push({ type: 'C', c1, c2, to: [x3, y3] });
  }
}

/**
 * Build exact closed cubic Bézier contour for a T-tag / Bottle-Neck Hanger (`w × h`),
 * plus optional uniform outward offset `outsetMm` for true freeform `bleedTargetMm`.
 */
function buildTTagBezierContour({
  w,
  h,
  baseH,
  neckW,
  headDiam,
  cornerR = 2.0,
  outsetMm = 0,
}) {
  const b = outsetMm;
  const cx = w * 0.5;
  const R = headDiam * 0.5 + b;
  const cyHead = headDiam * 0.5;
  const halfNeck = neckW * 0.5 + b;
  const yJoin = cyHead + Math.sqrt(Math.max(0.01, R * R - halfNeck * halfNeck));
  const yBaseTop = h - baseH - b;
  const xMin = -b;
  const xMax = w + b;
  const yMax = h + b;
  const r = Math.max(0.2, cornerR + b);

  // Angle on circle (cx, cyHead) in Y-down: bottom-left join -> left (PI) -> top (1.5*PI) -> right (2*PI) -> bottom-right join
  let aStart = Math.atan2(yJoin - cyHead, -halfNeck);
  if (aStart < 0) aStart += Math.PI * 2;
  let aEnd = Math.atan2(yJoin - cyHead, halfNeck);
  if (aEnd <= aStart) aEnd += Math.PI * 2;

  const cmds = [];
  cmds.push({ type: 'M', to: [cx - halfNeck, yBaseTop] });
  cmds.push({ type: 'L', to: [cx - halfNeck, yJoin] });
  appendArcBeziersCW(cmds, cx, cyHead, R, aStart, aEnd);
  cmds.push({ type: 'L', to: [cx + halfNeck, yBaseTop] });
  cmds.push({ type: 'L', to: [xMax - r, yBaseTop] });
  appendArcBeziersCW(cmds, xMax - r, yBaseTop + r, r, -Math.PI / 2, 0);
  cmds.push({ type: 'L', to: [xMax, yMax - r] });
  appendArcBeziersCW(cmds, xMax - r, yMax - r, r, 0, Math.PI / 2);
  cmds.push({ type: 'L', to: [xMin + r, yMax] });
  appendArcBeziersCW(cmds, xMin + r, yMax - r, r, Math.PI / 2, Math.PI);
  cmds.push({ type: 'L', to: [xMin, yBaseTop + r] });
  appendArcBeziersCW(cmds, xMin + r, yBaseTop + r, r, Math.PI, (3 * Math.PI) / 2);
  cmds.push({ type: 'L', to: [cx - halfNeck, yBaseTop] });

  return { beziersMm: cmds, closed: true };
}

/**
 * Build exact closed cubic Bézier contour for Pair 4 Crest + Medallion label (`w × h`),
 * with rectangular body + top circular crest protrusion + bottom circular medallion protrusion,
 * plus optional uniform outward offset `outsetMm` for `bleedTargetMm`.
 */
function buildCrestMedallionBezierContour({
  w = 230.0,
  h = 115.09,
  topCrestMm = 20.88,
  bottomMedallionMm = 19.92,
  cornerR = 0.71,
  outsetMm = 0,
}) {
  const b = outsetMm;
  const cx = w * 0.5;
  const yBodyTop = topCrestMm - b;
  const yBodyBot = h - bottomMedallionMm + b;
  const xMin = -b;
  const xMax = w + b;
  const r = Math.max(0.2, cornerR + b);

  // Top crest circle of base radius 34 mm (reaches y = 0 at outset=0, y = -b at outset=b)
  const rTopBase = 34.0;
  const cyTop = rTopBase;
  const rTop = rTopBase + b;
  const dxTop = Math.sqrt(Math.max(0.01, rTop * rTop - (cyTop - yBodyTop) ** 2));
  let aTopStart = Math.atan2(yBodyTop - cyTop, -dxTop);
  let aTopEnd = Math.atan2(yBodyTop - cyTop, dxTop);
  if (aTopEnd <= aTopStart) aTopEnd += Math.PI * 2;

  // Bottom medallion circle of base radius 32 mm (reaches y = h at outset=0, y = h+b at outset=b)
  const rBotBase = 32.0;
  const cyBot = h - rBotBase;
  const rBot = rBotBase + b;
  const dxBot = Math.sqrt(Math.max(0.01, rBot * rBot - (yBodyBot - cyBot) ** 2));
  let aBotStart = Math.atan2(yBodyBot - cyBot, dxBot);
  let aBotEnd = Math.atan2(yBodyBot - cyBot, -dxBot);
  if (aBotEnd <= aBotStart) aBotEnd += Math.PI * 2;

  const cmds = [];
  cmds.push({ type: 'M', to: [cx - dxTop, yBodyTop] });
  appendArcBeziersCW(cmds, cx, cyTop, rTop, aTopStart, aTopEnd);
  cmds.push({ type: 'L', to: [xMax - r, yBodyTop] });
  appendArcBeziersCW(cmds, xMax - r, yBodyTop + r, r, -Math.PI / 2, 0);
  cmds.push({ type: 'L', to: [xMax, yBodyBot - r] });
  appendArcBeziersCW(cmds, xMax - r, yBodyBot - r, r, 0, Math.PI / 2);
  cmds.push({ type: 'L', to: [cx + dxBot, yBodyBot] });
  appendArcBeziersCW(cmds, cx, cyBot, rBot, aBotStart, aBotEnd);
  cmds.push({ type: 'L', to: [xMin + r, yBodyBot] });
  appendArcBeziersCW(cmds, xMin + r, yBodyBot - r, r, Math.PI / 2, Math.PI);
  cmds.push({ type: 'L', to: [xMin, yBodyTop + r] });
  appendArcBeziersCW(cmds, xMin + r, yBodyTop + r, r, Math.PI, (3 * Math.PI) / 2);
  cmds.push({ type: 'L', to: [cx - dxTop, yBodyTop] });

  return { beziersMm: cmds, closed: true };
}

function makeMockJobV1({ jobId, w, h, cutContourMm, bleedContourMm, bleedMm, copies }) {
  return {
    jobId,
    jobRevision: 1,
    canonicalCut: { cutRevision: 1 },
    productionGeometry: {
      productionGeometryRevision: 1,
      cutTargetMm: cutContourMm,
      bleedTargetMm: bleedContourMm,
    },
    bleedConfig: {
      bleedMode: bleedMm > 0 ? 'precision' : 'none',
      bleedOffsetMm: bleedMm,
    },
    order: {
      targetSizeMm: { w, h },
      quantity: copies,
      allowRotate: true,
      included: true,
    },
  };
}

function buildAvitechSafeZoneAndQuietRects(sheetWidthMm, sheetHeightMm, markInsetMm) {
  const layout = computeParametricMarkLayout({
    sheetWidthMm,
    sheetHeightMm,
    profileId: 'sheet_l_inward',
    pontType: 'graphtec',
    markInsetMm,
    markSizeMm: 5.0,
    strokeMm: 0.4,
    quietZoneMm: 4.0,
    orientationDotsCount: 2,
    cornerStyle: SAFE_ZONE_CORNER_STYLES.NOTCH_90,
  });
  const quietZoneRectsMm = getMarkQuietZoneRectsMm({
    sheetWidthMm,
    sheetHeightMm,
    markInsetMm,
    markSizeMm: 5.0,
    quietZoneMm: 4.0,
  });
  return { safePolygonMm: layout.safePolygonMm, quietZoneRectsMm };
}

function verifyWinningLayoutThroughH2({
  templateId,
  jobId,
  w,
  h,
  sheetWidthMm,
  sheetHeightMm,
  cutGapMm,
  bleedMm,
  cutContourMm,
  bleedContourMm,
  interlockResult,
}) {
  const job = makeMockJobV1({
    jobId,
    w,
    h,
    cutContourMm,
    bleedContourMm,
    bleedMm,
    copies: interlockResult.count,
  });
  const jobMap = new Map([[jobId, job]]);

  const packed = packSheetTemplateGrid({
    templateId,
    sheetIndex: 1,
    sheetWidthMm,
    sheetHeightMm,
    marginsMm: { top: 6, right: 6, bottom: 6, left: 6 },
    gridSpec: {
      rows: interlockResult.count,
      columns: 1,
      cutGapMm,
      explicitPlacements: interlockResult.placements.map((p) => ({
        ...p,
        jobId,
      })),
      skipRectSafeCheck: true,
    },
    items: [{ jobId, copiesPerRun: interlockResult.count }],
    jobMap,
  });

  assert.equal(packed.placementCount, interlockResult.count);
  assert.equal(packed.placements.length, interlockResult.count);

  const safety = validateTemplateContoursH2({
    templateId,
    sheet: {
      sheetIndex: 1,
      templateId,
      widthMm: sheetWidthMm,
      heightMm: sheetHeightMm,
      placements: packed.placements,
    },
    jobMap,
    cutGapMm,
    bleedPolicy: interlockResult.requiresBleedOverlap ? 'allow_overlap' : 'strict',
    bleedClearanceMm: 0,
    bleedOverlapConfirmed: interlockResult.requiresBleedOverlap,
    bleedOverlapJustification: interlockResult.requiresBleedOverlap
      ? 'Cùng mẫu tem lồng khớp True-Shape: khe dao >= 2mm, chỉ giao nhẹ vành Bleed cùng màu'
      : null,
  });

  const cutCollisions = safety.errors.filter((e) => e.code === 'CUT_COLLISION' || e.code === 'CUT_GAP_VIOLATION');
  const bleedIntrusions = safety.errors.filter(
    (e) => e.code === 'BLEED_INTRUDES_NEIGHBOR_CUT' || e.code === 'BLEED_CUT_INTRUSION'
  );
  assert.equal(cutCollisions.length, 0, `Unexpected CUT collision/gap errors: ${JSON.stringify(cutCollisions)}`);
  assert.equal(bleedIntrusions.length, 0, `Unexpected BLEED->CUT intrusion: ${JSON.stringify(bleedIntrusions)}`);
  assert.equal(safety.valid, true, `Expected H.2.2 safety valid=true, got errors: ${JSON.stringify(safety.errors)}`);
  assert.ok(safety.minCutDistanceMm >= cutGapMm - 0.005, `minCutDistanceMm=${safety.minCutDistanceMm} < ${cutGapMm}`);
  return { packed, safety };
}

test('TS-01: polygonMinDistanceMm computes exact 0 on intersection/containment and exact Euclidean clearance on disjoint polygons', () => {
  const squareA = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ];
  const squareDisjoint = [
    [13, 4],
    [20, 4],
    [20, 14],
    [13, 14],
  ];
  const squareOverlap = [
    [5, 5],
    [15, 5],
    [15, 15],
    [5, 15],
  ];
  const squareInside = [
    [2, 2],
    [8, 2],
    [8, 8],
    [2, 8],
  ];

  assert.ok(Math.abs(polygonMinDistanceMm(squareA, squareDisjoint) - 3.0) < 1e-6);
  assert.equal(polygonMinDistanceMm(squareA, squareOverlap), 0);
  assert.equal(polygonMinDistanceMm(squareA, squareInside), 0);
  assert.equal(polygonMinDistanceMm(squareInside, squareA), 0);
});

test('TS-02 (Pair 1): 135×112.75 mm T-tag on 320×330 mm (inset=7, bleed=2.0) achieves 6 items (+50% vs 4 grid) with 0 H.2 collisions', () => {
  const w = 135.0;
  const h = 112.75;
  const cutContourMm = buildTTagBezierContour({
    w,
    h,
    baseH: 36.35,
    neckW: 11.87,
    headDiam: 40.8,
    cornerR: 2.0,
    outsetMm: 0,
  });
  const bleedContourMm = buildTTagBezierContour({
    w,
    h,
    baseH: 36.35,
    neckW: 11.87,
    headDiam: 40.8,
    cornerR: 2.0,
    outsetMm: 2.0,
  });
  const { safePolygonMm, quietZoneRectsMm } = buildAvitechSafeZoneAndQuietRects(320, 330, 7.0);

  const res = packTrueShapeInterlock({
    contourMm: cutContourMm,
    bleedContourMm,
    targetSizeMm: { w, h },
    sheetWidthMm: 320,
    sheetHeightMm: 330,
    cutGapMm: 2.0,
    bleedOutsetMm: 2.0,
    safePolygonMm,
    quietZoneRectsMm,
    allowSameJobBleedOverlap: true,
  });

  assert.equal(res.baselineGridCount, 4);
  assert.equal(res.count, 6, `Pair 1 expected 6 items, got ${res.count} (strategy=${res.strategyUsed})`);
  assert.equal(res.gainCount, 2);
  assert.equal(res.gainPercent, 50);
  assert.ok(res.minCurveClearanceMm >= 2.0, `Expected minCurveClearanceMm >= 2.0, got ${res.minCurveClearanceMm}`);
  assert.ok(res.elapsedMs < 150, `Expected fast solve, took ${res.elapsedMs}ms`);

  verifyWinningLayoutThroughH2({
    templateId: 'TPL-PAIR-1',
    jobId: 'L2809-P1',
    w,
    h,
    sheetWidthMm: 320,
    sheetHeightMm: 330,
    cutGapMm: 2.0,
    bleedMm: 2.0,
    cutContourMm,
    bleedContourMm,
    interlockResult: res,
  });
});

test('TS-03 (Pair 4): 230×115.09 mm Crest/Medallion on 320×360 mm (inset=10, bleed=4.0) achieves 3 items (+50% vs 2 grid) with 0 H.2 collisions', () => {
  const w = 230.0;
  const h = 115.09;
  const cutContourMm = buildCrestMedallionBezierContour({
    w,
    h,
    topCrestMm: 20.88,
    bottomMedallionMm: 19.92,
    cornerR: 0.71,
    outsetMm: 0,
  });
  const bleedContourMm = buildCrestMedallionBezierContour({
    w,
    h,
    topCrestMm: 20.88,
    bottomMedallionMm: 19.92,
    cornerR: 0.71,
    outsetMm: 4.0,
  });
  const { safePolygonMm, quietZoneRectsMm } = buildAvitechSafeZoneAndQuietRects(320, 360, 10.0);

  const res = packTrueShapeInterlock({
    contourMm: cutContourMm,
    bleedContourMm,
    targetSizeMm: { w, h },
    sheetWidthMm: 320,
    sheetHeightMm: 360,
    cutGapMm: 2.0,
    bleedOutsetMm: 4.0,
    safePolygonMm,
    quietZoneRectsMm,
    allowSameJobBleedOverlap: true,
  });

  assert.equal(res.baselineGridCount, 2);
  assert.equal(res.count, 3, `Pair 4 expected 3 items, got ${res.count} (strategy=${res.strategyUsed})`);
  assert.equal(res.gainCount, 1);
  assert.equal(res.gainPercent, 50);
  assert.ok(res.minCurveClearanceMm >= 2.0);

  verifyWinningLayoutThroughH2({
    templateId: 'TPL-PAIR-4',
    jobId: 'L2809-P4',
    w,
    h,
    sheetWidthMm: 320,
    sheetHeightMm: 360,
    cutGapMm: 2.0,
    bleedMm: 4.0,
    cutContourMm,
    bleedContourMm,
    interlockResult: res,
  });
});

test('TS-04 (Pair 5): 182×155.47 mm T-hanger on 320×360 mm (inset=10, bleed=4.0) achieves 3 items (+50% vs 2 grid) with 0 H.2 collisions', () => {
  const w = 182.0;
  const h = 155.47;
  const cutContourMm = buildTTagBezierContour({
    w,
    h,
    baseH: 50.0,
    neckW: 16.0,
    headDiam: 55.0,
    cornerR: 4.0,
    outsetMm: 0,
  });
  const bleedContourMm = buildTTagBezierContour({
    w,
    h,
    baseH: 50.0,
    neckW: 16.0,
    headDiam: 55.0,
    cornerR: 4.0,
    outsetMm: 4.0,
  });
  const { safePolygonMm, quietZoneRectsMm } = buildAvitechSafeZoneAndQuietRects(320, 360, 10.0);

  const res = packTrueShapeInterlock({
    contourMm: cutContourMm,
    bleedContourMm,
    targetSizeMm: { w, h },
    sheetWidthMm: 320,
    sheetHeightMm: 360,
    cutGapMm: 2.0,
    bleedOutsetMm: 4.0,
    safePolygonMm,
    quietZoneRectsMm,
    allowSameJobBleedOverlap: true,
  });

  assert.equal(res.baselineGridCount, 2);
  assert.equal(res.count, 3, `Pair 5 expected 3 items, got ${res.count} (strategy=${res.strategyUsed})`);
  assert.equal(res.gainCount, 1);
  assert.equal(res.gainPercent, 50);
  assert.ok(res.minCurveClearanceMm >= 2.0);

  verifyWinningLayoutThroughH2({
    templateId: 'TPL-PAIR-5',
    jobId: 'L2809-P5',
    w,
    h,
    sheetWidthMm: 320,
    sheetHeightMm: 360,
    cutGapMm: 2.0,
    bleedMm: 4.0,
    cutContourMm,
    bleedContourMm,
    interlockResult: res,
  });
});

test('TS-05 (Pair 6): 182×152.00 mm T-hanger on 320×360 mm (inset=10, bleed=2.0) achieves 4 items (+100% vs 2 grid) inside notch_90 safe zone with 0 H.2 collisions', () => {
  const w = 182.0;
  const h = 152.0;
  const cutContourMm = buildTTagBezierContour({
    w,
    h,
    baseH: 49.0,
    neckW: 16.0,
    headDiam: 55.0,
    cornerR: 2.0,
    outsetMm: 0,
  });
  const bleedContourMm = buildTTagBezierContour({
    w,
    h,
    baseH: 49.0,
    neckW: 16.0,
    headDiam: 55.0,
    cornerR: 2.0,
    outsetMm: 2.0,
  });
  const { safePolygonMm, quietZoneRectsMm } = buildAvitechSafeZoneAndQuietRects(320, 360, 10.0);

  const res = packTrueShapeInterlock({
    contourMm: cutContourMm,
    bleedContourMm,
    targetSizeMm: { w, h },
    sheetWidthMm: 320,
    sheetHeightMm: 360,
    cutGapMm: 2.0,
    bleedOutsetMm: 2.0,
    safePolygonMm,
    quietZoneRectsMm,
    allowSameJobBleedOverlap: true,
  });

  assert.equal(res.baselineGridCount, 2);
  assert.equal(res.count, 4, `Pair 6 expected 4 items, got ${res.count} (strategy=${res.strategyUsed})`);
  assert.equal(res.gainCount, 2);
  assert.equal(res.gainPercent, 100);
  assert.ok(res.minCurveClearanceMm >= 2.0);

  // Verify symmetric centering on 320 × 360 mm sheet
  const localPoly = sampleLocalContourToPolygonMm(cutContourMm, { w, h });
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const { packed } = verifyWinningLayoutThroughH2({
    templateId: 'TPL-PAIR-6',
    jobId: 'L2809-P6',
    w,
    h,
    sheetWidthMm: 320,
    sheetHeightMm: 360,
    cutGapMm: 2.0,
    bleedMm: 2.0,
    cutContourMm,
    bleedContourMm,
    interlockResult: res,
  });
  for (const pl of packed.placements) {
    const [a, b, c, d, tx, ty] = pl.rigidMatrixMm;
    for (const [u, v] of localPoly) {
      const wx = a * u + c * v + tx;
      const wy = b * u + d * v + ty;
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy;
      if (wy > maxY) maxY = wy;
    }
  }
  assert.ok(Math.abs(minX - (320 - maxX)) <= 0.5, `Expected symmetric X margins: left=${minX}, right=${320 - maxX}`);
  assert.ok(Math.abs(minY - (360 - maxY)) <= 0.5, `Expected symmetric Y margins: top=${minY}, bottom=${360 - maxY}`);
});

test('TS-06: packSheetTemplateGrid preserves 100% backward compatibility and validates explicitPlacements bounds/count', () => {
  const cut = {
    beziersMm: [
      { type: 'M', to: [0, 0] },
      { type: 'L', to: [50, 0] },
      { type: 'L', to: [50, 40] },
      { type: 'L', to: [0, 40] },
      { type: 'L', to: [0, 0] },
    ],
    closed: true,
  };
  const job = makeMockJobV1({
    jobId: 'JOB-GRID',
    w: 50,
    h: 40,
    cutContourMm: cut,
    bleedContourMm: null,
    bleedMm: 0,
    copies: 2,
  });
  const jobMap = new Map([['JOB-GRID', job]]);

  // 1. Empty explicitPlacements=[] falls back 100% unchanged to standard row/col grid
  const legacy = packSheetTemplateGrid({
    templateId: 'TPL-LEGACY',
    sheetIndex: 1,
    sheetWidthMm: 200,
    sheetHeightMm: 200,
    marginsMm: { top: 10, right: 10, bottom: 10, left: 10 },
    gridSpec: { rows: 1, columns: 2, cutGapMm: 2, explicitPlacements: [] },
    items: [{ jobId: 'JOB-GRID', copiesPerRun: 2 }],
    jobMap,
  });
  assert.equal(legacy.placementCount, 2);
  assert.deepEqual(legacy.placements[1].gridCell, { row: 0, col: 1 });

  // 2. Count mismatch throws INVALID_GRID_CONFIG
  assert.throws(
    () =>
      packSheetTemplateGrid({
        templateId: 'TPL-MISMATCH',
        sheetIndex: 1,
        sheetWidthMm: 200,
        sheetHeightMm: 200,
        gridSpec: {
          rows: 2,
          columns: 1,
          explicitPlacements: [{ xMm: 10, yMm: 10, rotationDeg: 0 }],
          skipRectSafeCheck: true,
        },
        items: [{ jobId: 'JOB-GRID', copiesPerRun: 2 }],
        jobMap,
      }),
    (err) => err instanceof GridPackingError && err.code === 'INVALID_GRID_CONFIG'
  );

  // 3. Out-of-sheet bounds with skipRectSafeCheck=true throws GRID_CAPACITY_EXCEEDED
  assert.throws(
    () =>
      packSheetTemplateGrid({
        templateId: 'TPL-OOB',
        sheetIndex: 1,
        sheetWidthMm: 200,
        sheetHeightMm: 200,
        gridSpec: {
          rows: 2,
          columns: 1,
          explicitPlacements: [
            { xMm: 10, yMm: 10, rotationDeg: 0 },
            { xMm: 170, yMm: 10, rotationDeg: 90 }, // boxW=40 -> 170+40=210 > 200!
          ],
          skipRectSafeCheck: true,
        },
        items: [{ jobId: 'JOB-GRID', copiesPerRun: 2 }],
        jobMap,
      }),
    (err) => err instanceof GridPackingError && err.code === 'GRID_CAPACITY_EXCEEDED'
  );
});

test('TS-07 (Pair 2 & Bleed=null Fallback): 136×116.18 mm T-tag on 320×330 mm (inset=7, bleed=3.0) achieves 6 items (+50%) in < 80ms with 0 H.2 collisions', () => {
  const w = 136.0;
  const h = 116.18;
  const cutContourMm = buildTTagBezierContour({
    w,
    h,
    baseH: 37.36,
    neckW: 11.96,
    headDiam: 41.1,
    cornerR: 2.99,
    outsetMm: 0,
  });
  const bleedContourMm = buildTTagBezierContour({
    w,
    h,
    baseH: 37.36,
    neckW: 11.96,
    headDiam: 41.1,
    cornerR: 2.99,
    outsetMm: 3.0,
  });
  const { safePolygonMm, quietZoneRectsMm } = buildAvitechSafeZoneAndQuietRects(320, 330, 7.0);

  const res = packTrueShapeInterlock({
    contourMm: cutContourMm,
    bleedContourMm,
    targetSizeMm: { w, h },
    sheetWidthMm: 320,
    sheetHeightMm: 330,
    cutGapMm: 2.0,
    bleedOutsetMm: 3.0,
    safePolygonMm,
    quietZoneRectsMm,
    allowSameJobBleedOverlap: true,
  });

  assert.equal(res.baselineGridCount, 4);
  assert.equal(res.count, 6, `Pair 2 expected 6 items, got ${res.count}`);
  assert.equal(res.gainPercent, 50);
  assert.ok(res.elapsedMs < 80, `Expected < 80ms warm solve, took ${res.elapsedMs}ms`);

  verifyWinningLayoutThroughH2({
    templateId: 'TPL-PAIR-2',
    jobId: 'L2809-P2',
    w,
    h,
    sheetWidthMm: 320,
    sheetHeightMm: 330,
    cutGapMm: 2.0,
    bleedMm: 3.0,
    cutContourMm,
    bleedContourMm,
    interlockResult: res,
  });

  // Also verify implicit bleedOutsetMm when bleedContourMm = null
  const resImplicitBleed = packTrueShapeInterlock({
    contourMm: cutContourMm,
    bleedContourMm: null,
    targetSizeMm: { w, h },
    sheetWidthMm: 320,
    sheetHeightMm: 330,
    cutGapMm: 2.0,
    bleedOutsetMm: 3.0,
    safePolygonMm,
    quietZoneRectsMm,
    allowSameJobBleedOverlap: true,
  });
  assert.equal(resImplicitBleed.count, 6);
  assert.ok(resImplicitBleed.minCurveClearanceMm >= 3.0);
});

