import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName } from 'pdf-lib';
import {
  SAFE_ZONE_CORNER_STYLES,
  GRAPHTEC_MARGIN_PRESETS,
  GRAPHTEC_MARGIN_PRESET_META,
  computeParametricMarkLayout,
  isPointInsidePolygon,
  isRectInsideSafePolygon,
  filterPlacementsBySafeZone,
} from '../resources/js/engine/parametricMarkGeometry.js';
import {
  LAYER_ROLES,
  MARK_COLOR_MODES,
  getMachineProfile,
} from '../resources/js/engine/machineCompatibilityProfiles.js';
import { exportLayeredAiFiles } from '../resources/js/engine/layeredAiExporter.js';
import { generateStraightGridCutlines } from '../resources/js/engine/straightGridCutlineExtension.js';

function makeMinimalPlan({ widthMm = 320, heightMm = 430, markInsetMm = 10, markSizeMm = 10, placements = [] } = {}) {
  return {
    checkpoint: {
      batchPlan: {
        impositionPlan: {
          productionProfile: { markInsetMm, markSizeMm },
          sheets: [
            {
              widthMm,
              heightMm,
              placements,
            },
          ],
        },
        productionOrderManifest: {
          bleedPolicy: {
            geometryStatus: 'GEOMETRY_SAFE',
            colorStatus: 'GEOMETRY_SAFE_COLOR_VERIFIED',
            cutGapMm: 2,
          },
        },
      },
    },
    jobs: [],
    uiParams: { bleedOutsetMm: 1.5 },
  };
}

test('PM-01: Dynamic computation across arbitrary sheet sizes (265x360, 320x356, 326x355, 320x430, 330x487)', () => {
  const sizes = [
    [265, 360],
    [320, 356],
    [326, 355],
    [320, 430],
    [330, 487],
  ];

  for (const [w, h] of sizes) {
    const layout = computeParametricMarkLayout({
      sheetWidthMm: w,
      sheetHeightMm: h,
      profileId: 'cn_circle',
      markInsetMm: 10,
      cornerStyle: SAFE_ZONE_CORNER_STYLES.CHAMFER_45,
    });

    assert.equal(layout.sheetWidthMm, w);
    assert.equal(layout.sheetHeightMm, h);
    assert.equal(layout.marks.topLeft.anchorXMm, 10);
    assert.equal(layout.marks.topLeft.anchorYMm, 10);
    assert.equal(layout.marks.topRight.anchorXMm, w - 10);
    assert.equal(layout.marks.bottomLeft.anchorYMm, h - 10);
    assert.equal(layout.marks.bottomRight.anchorXMm, w - 10);
    assert.equal(layout.marks.bottomRight.anchorYMm, h - 10);
    assert.equal(layout.safePolygonMm.length, 8);
    assert.equal(layout.cornerExclusionZonesMm.length, 4);

    // Every vertex of safePolygonMm must stay strictly inside [0, w] x [0, h]
    for (const [vx, vy] of layout.safePolygonMm) {
      assert.ok(vx >= 0 && vx <= w, `vx ${vx} out of [0, ${w}]`);
      assert.ok(vy >= 0 && vy <= h, `vy ${vy} out of [0, ${h}]`);
    }
  }
});

test('PM-02: Enforces markInsetMm >= 7.0, strokeMm === 1.0 default, quietZoneMm >= 4.0 with warnings', () => {
  const clamped = computeParametricMarkLayout({
    sheetWidthMm: 320,
    sheetHeightMm: 430,
    profileId: 'cn_square',
    markInsetMm: 4.5,
    quietZoneMm: 2.0,
    markColorMode: MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK,
  });

  assert.equal(clamped.markInsetMm, 7.0);
  assert.equal(clamped.strokeMm, 1.0);
  assert.equal(clamped.quietZoneMm, 4.0);
  assert.equal(clamped.warnings.length, 2);
  assert.equal(clamped.backingPads.length, 4);
  assert.equal(clamped.marks.topLeft.anchorXMm, 7.0);
  assert.equal(clamped.marks.bottomRight.anchorXMm, 313.0);
});

test('PM-03: Generates 8-vertex chamfer_45 octagon, 12-vertex notch_90 stepped polygon, and 4-vertex rect', () => {
  const chamfer = computeParametricMarkLayout({
    sheetWidthMm: 320,
    sheetHeightMm: 430,
    profileId: 'cn_circle',
    cornerStyle: SAFE_ZONE_CORNER_STYLES.CHAMFER_45,
  });
  assert.equal(chamfer.safePolygonMm.length, 8);

  const notch = computeParametricMarkLayout({
    sheetWidthMm: 320,
    sheetHeightMm: 430,
    profileId: 'sheet_l_inward',
    cornerStyle: SAFE_ZONE_CORNER_STYLES.NOTCH_90,
  });
  assert.equal(notch.safePolygonMm.length, 12);

  const rect = computeParametricMarkLayout({
    sheetWidthMm: 320,
    sheetHeightMm: 430,
    profileId: 'cn_square',
    cornerStyle: SAFE_ZONE_CORNER_STYLES.RECT,
  });
  assert.equal(rect.safePolygonMm.length, 4);

  // Verify mark centers are strictly outside all 3 safe polygons
  for (const layout of [chamfer, notch, rect]) {
    for (const m of Object.values(layout.marks)) {
      assert.equal(
        isPointInsidePolygon(m.anchorXMm, m.anchorYMm, layout.safePolygonMm),
        false,
        `Mark ${m.corner} must be outside ${layout.cornerStyle} safePolygonMm`
      );
    }
  }
});

test('PM-04: sheet_l_inward emits exactly 3 horizontal orientation dots (...┘) to the left of BR mark', () => {
  const profile = getMachineProfile('sheet_l_inward');
  assert.equal(profile.orientationDots, true);
  assert.equal(profile.orientationDotsCount, 3);

  const layout = computeParametricMarkLayout({
    sheetWidthMm: 320,
    sheetHeightMm: 430,
    profileId: 'sheet_l_inward',
    markInsetMm: 10,
    markSizeMm: 10,
  });

  assert.equal(layout.orientationDots.length, 3);
  const br = layout.marks.bottomRight;
  for (let i = 0; i < 3; i++) {
    const dot = layout.orientationDots[i];
    assert.equal(dot.cyMm, br.anchorYMm, 'Dots must align horizontally with bottom-right mark');
    assert.ok(dot.cxMm < br.xMm, 'Dots must be to the left of bottom-right L-mark arm');
    assert.ok(dot.radiusMm >= 0.6);
    if (i > 0) {
      assert.ok(dot.cxMm < layout.orientationDots[i - 1].cxMm, 'Dots progress monotonically left');
    }
  }
});

test('PM-05: graphtec_arms_t2 supports standard_safe (20/22/32) and compact_economy (15/15/25) asymmetric margins', () => {
  assert.equal(GRAPHTEC_MARGIN_PRESET_META[GRAPHTEC_MARGIN_PRESETS.STANDARD_SAFE].bottom, 32);
  assert.equal(GRAPHTEC_MARGIN_PRESET_META[GRAPHTEC_MARGIN_PRESETS.COMPACT_ECONOMY].bottom, 25);

  const std = computeParametricMarkLayout({
    sheetWidthMm: 320,
    sheetHeightMm: 430,
    profileId: 'graphtec_arms_t2',
    marginPreset: GRAPHTEC_MARGIN_PRESETS.STANDARD_SAFE,
  });
  assert.deepEqual(std.marginsMm, { top: 22, bottom: 32, left: 20, right: 20, cornerChamferMm: 12 });
  assert.equal(std.orientationDots.length, 0);

  const compact = computeParametricMarkLayout({
    sheetWidthMm: 320,
    sheetHeightMm: 430,
    profileId: 'graphtec_arms_t2',
    marginPreset: GRAPHTEC_MARGIN_PRESETS.COMPACT_ECONOMY,
  });
  assert.deepEqual(compact.marginsMm, { top: 15, bottom: 25, left: 15, right: 15, cornerChamferMm: 10 });

  // Verify bottom edge of safePolygonMm respects asymmetric 32mm vs 25mm bottom margin
  const maxYStd = Math.max(...std.safePolygonMm.map(([, y]) => y));
  const maxYCompact = Math.max(...compact.safePolygonMm.map(([, y]) => y));
  assert.equal(maxYStd, 430 - 32);
  assert.equal(maxYCompact, 430 - 25);
});

test('PM-06: filterPlacementsBySafeZone keeps edge-middle stickers and excludes corner-clashing stickers', () => {
  const layout = computeParametricMarkLayout({
    sheetWidthMm: 320,
    sheetHeightMm: 430,
    profileId: 'cn_circle',
    markInsetMm: 10,
    markSizeMm: 5,
    quietZoneMm: 4,
    cornerStyle: SAFE_ZONE_CORNER_STYLES.CHAMFER_45,
  });

  // On-edge point should be inclusive
  const [v0x, v0y] = layout.safePolygonMm[0];
  assert.equal(isPointInsidePolygon(v0x, v0y, layout.safePolygonMm), true);

  const placements = [
    // Edge-middle left sticker (x=10 is past left margin 8, y=180..220 is well clear of TL/BL chamfers)
    { id: 'edge-mid-left', xMm: 10, yMm: 180, wMm: 40, hMm: 40 },
    // Center sticker
    { id: 'center', x: 140, y: 200, w: 50, h: 50 },
    // Top-left corner clashing sticker
    { id: 'tl-clash', xMm: 9, yMm: 9, wMm: 30, hMm: 30 },
    // Bottom-right corner clashing sticker
    { id: 'br-clash', x: 285, y: 395, w: 25, h: 25 },
  ];

  const checkEdgeMid = isRectInsideSafePolygon(placements[0], layout.safePolygonMm);
  assert.equal(checkEdgeMid.inside, true);
  assert.deepEqual(checkEdgeMid.outsideCorners, []);

  const checkTlClash = isRectInsideSafePolygon(placements[2], layout.safePolygonMm);
  assert.equal(checkTlClash.inside, false);
  assert.ok(checkTlClash.outsideCorners.includes('TL'));

  const res = filterPlacementsBySafeZone(placements, layout);
  assert.equal(res.kept.length, 2);
  assert.deepEqual(
    res.kept.map((p) => p.id),
    ['edge-mid-left', 'center']
  );
  assert.equal(res.excludedCount, 2);
  assert.deepEqual(
    res.excluded.map((p) => p.id),
    ['tl-clash', 'br-clash']
  );
  assert.equal(res.warnings.length, 2);
});

test('PM-07: layeredAiExporter exports print_only, cut_only, 3 orientation dots, and non-printing OFF Vung In layer', async () => {
  const layout = computeParametricMarkLayout({
    sheetWidthMm: 320,
    sheetHeightMm: 430,
    profileId: 'sheet_l_inward',
    markInsetMm: 10,
    markSizeMm: 10,
    cornerStyle: SAFE_ZONE_CORNER_STYLES.NOTCH_90,
  });

  const grid = generateStraightGridCutlines({
    originXmm: 30,
    originYmm: 30,
    cols: 3,
    rows: 2,
    cellWmm: 60,
    cellHmm: 50,
    overcutMm: 1.5,
  });

  const plan = makeMinimalPlan({ widthMm: 320, heightMm: 430, markInsetMm: 10, markSizeMm: 10 });

  // 1. print_only mode: ONLY RegMark + Design
  const printOnly = await exportLayeredAiFiles({
    v1PlanState: plan,
    pontType: 'graphtec',
    orientationDots: true,
    orientationDotsCount: 3,
    exportMode: 'print_only',
    safePolygonMm: layout.safePolygonMm,
    includeVungInLayer: true, // must be omitted in print_only!
    baseFileName: 'Clean_Print',
  });
  assert.equal(printOnly.length, 1);
  assert.deepEqual(printOnly[0].layers, [LAYER_ROLES.REGMARK, LAYER_ROLES.DESIGN]);
  assert.equal(printOnly[0].hasSpotCutContour, false);
  assert.equal(printOnly[0].hasVungInLayer, false);
  assert.equal(printOnly[0].orientationDotsCount, 3);
  const rawPrintOnly = Buffer.from(printOnly[0].bytes).toString('latin1');
  // 3 orientation dots = 3 * 4 = 12 cubic bezier `c` segments
  assert.equal((rawPrintOnly.match(/\bc\b/g) || []).length, 12);

  // 2. cut_only mode: ONLY RegMark + CutLine (no Design, no Vung In)
  const cutOnly = await exportLayeredAiFiles({
    v1PlanState: plan,
    pontType: 'graphtec',
    orientationDots: true,
    orientationDotsCount: 3,
    straightGridCutlines: grid,
    exportMode: 'cut_only',
    safePolygonMm: layout.safePolygonMm,
    includeVungInLayer: true, // must be omitted in cut_only!
    baseFileName: 'Clean_Cut',
  });
  assert.equal(cutOnly.length, 1);
  assert.deepEqual(cutOnly[0].layers, [LAYER_ROLES.REGMARK, LAYER_ROLES.CUTLINE]);
  assert.equal(cutOnly[0].hasSpotCutContour, true);
  assert.equal(cutOnly[0].hasVungInLayer, false);
  const rawCutOnly = Buffer.from(cutOnly[0].bytes).toString('latin1');
  assert.ok(rawCutOnly.includes('/CS_CutContour CS'));
  assert.equal((rawCutOnly.match(/\bc\b/g) || []).length, 12);

  // 3. full mode with includeVungInLayer: adds Vung In OCG set to /OFF in /D
  const fullWithVungIn = await exportLayeredAiFiles({
    v1PlanState: plan,
    pontType: 'graphtec',
    orientationDotsCount: 3,
    safePolygonMm: layout.safePolygonMm,
    includeVungInLayer: true,
    exportMode: 'full',
    baseFileName: 'Full_VungIn',
  });
  assert.equal(fullWithVungIn.length, 1);
  assert.equal(fullWithVungIn[0].hasVungInLayer, true);
  assert.ok(fullWithVungIn[0].layers.includes('Vung In'));
  const docFull = await PDFDocument.load(fullWithVungIn[0].bytes);
  const ocProps = docFull.catalog.lookup(PDFName.of('OCProperties'));
  const dConfig = ocProps.lookup(PDFName.of('D'));
  const offArr = dConfig.lookup(PDFName.of('OFF'));
  assert.ok(offArr, 'Default /D config must contain /OFF array for Vung In layer');
  assert.equal(offArr.size(), 1);
});
