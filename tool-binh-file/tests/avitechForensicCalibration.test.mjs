import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import {
  SOP_MACHINE_PRESETS,
  getSopMachinePreset,
  resolveAvitechMarkInsetMm,
  formatProductionFilename,
} from '../resources/js/engine/digitalDieCutSopEngine.js';
import {
  SAFE_ZONE_CORNER_STYLES,
  ORIENTATION_DOT_STYLES,
  computeParametricMarkLayout,
  isRectInsideSafePolygon,
} from '../resources/js/engine/parametricMarkGeometry.js';
import {
  LAYER_SCHEMES,
  exportLayeredAiFiles,
  exportSopPrintAndCutPair,
} from '../resources/js/engine/layeredAiExporter.js';

const MM_TO_PT = 72 / 25.4;

function makePlan({
  widthMm = 320,
  heightMm = 360,
  markInsetMm = 10,
  markSizeMm = 5,
  placements = [],
} = {}) {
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
    uiParams: { bleedOutsetMm: 2.0 },
  };
}

async function makeDummyPrintPdfBytes(widthMm = 320, heightMm = 360) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([widthMm * MM_TO_PT, heightMm * MM_TO_PT]);
  page.drawRectangle({ x: 36, y: 36, width: 72, height: 50 });
  return doc.save();
}

test('AV-01: L-Mark arm length 1.8x bug fixed — markSizeMm=5.0 produces exact 5.00 mm (14.1732 pt) arm while 10.0 stays 10.00 mm and <5 scales >=5.00 mm', () => {
  const layout5 = computeParametricMarkLayout({
    sheetWidthMm: 320,
    sheetHeightMm: 360,
    profileId: 'sheet_l_inward',
    pontType: 'graphtec',
    markInsetMm: 10,
    markSizeMm: 5.0,
    strokeMm: 0.40,
    orientationDotsCount: 2,
    orientationDotStyle: 'dash',
    cornerStyle: SAFE_ZONE_CORNER_STYLES.NOTCH_90,
  });

  for (const key of ['topLeft', 'topRight', 'bottomLeft', 'bottomRight']) {
    const m = layout5.marks[key];
    assert.ok(Math.abs(m.armMm - 5.0) < 1e-4, `${key} armMm must be exact 5.0000 mm, got ${m.armMm}`);
    assert.ok(Math.abs(m.wMm - 5.0) < 1e-4, `${key} wMm must be exact 5.0000 mm, got ${m.wMm}`);
    assert.ok(Math.abs(m.hMm - 5.0) < 1e-4, `${key} hMm must be exact 5.0000 mm, got ${m.hMm}`);
  }

  // TL anchor (10, 10) -> spans [10, 15] x [10, 15]; BR anchor (310, 350) -> spans [305, 310] x [345, 350]
  assert.equal(layout5.marks.topLeft.xMm, 10);
  assert.equal(layout5.marks.topLeft.yMm, 10);
  assert.equal(layout5.marks.bottomRight.xMm, 305);
  assert.equal(layout5.marks.bottomRight.yMm, 345);

  // markSizeMm = 10.0 still produces exact 10.00 mm arm
  const layout10 = computeParametricMarkLayout({
    sheetWidthMm: 320,
    sheetHeightMm: 360,
    profileId: 'sheet_l_inward',
    pontType: 'graphtec',
    markInsetMm: 10,
    markSizeMm: 10.0,
  });
  assert.equal(layout10.marks.bottomRight.armMm, 10.0);

  // markSizeMm < 5 (e.g. 3.0) scales by 1.8x -> 5.4 mm (>= 5.0 mm floor)
  const layoutSmall = computeParametricMarkLayout({
    sheetWidthMm: 320,
    sheetHeightMm: 360,
    profileId: 'sheet_l_inward',
    pontType: 'graphtec',
    markInsetMm: 10,
    markSizeMm: 3.0,
  });
  assert.equal(layoutSmall.marks.bottomRight.armMm, 5.4);
});

test('AV-02: Forensic 0.0001 mm match to L2809.036 — 0.40 mm stroke, Butt Cap (0 J), and 0.50 × 0.40 mm rectangular dashes at cx - 7.25 mm & cx - 9.75 mm in parametricMarkGeometry & layeredAiExporter', async () => {
  // 1. Sheet 320x360 mm (inset = 10.0 mm -> BR cx = 310.0, cy = 350.0, armTipX = 305.0)
  const layout360 = computeParametricMarkLayout({
    sheetWidthMm: 320,
    sheetHeightMm: 360,
    profileId: 'sheet_l_inward',
    pontType: 'graphtec',
    markInsetMm: 10.0,
    markSizeMm: 5.0,
    strokeMm: 0.40,
    orientationDotsCount: 2,
    orientationDotStyle: ORIENTATION_DOT_STYLES.DASH,
    cornerStyle: SAFE_ZONE_CORNER_STYLES.NOTCH_90,
  });

  assert.equal(layout360.orientationDotStyle, 'dash');
  assert.equal(layout360.orientationDots.length, 2);

  const brCx = layout360.marks.bottomRight.anchorXMm; // 310.0
  const brCy = layout360.marks.bottomRight.anchorYMm; // 350.0
  const [dash0, dash1] = layout360.orientationDots;

  assert.equal(dash0.kind, 'dash');
  assert.equal(dash1.kind, 'dash');
  assert.ok(Math.abs(dash0.wMm - 0.50) < 1e-4);
  assert.ok(Math.abs(dash0.hMm - 0.40) < 1e-4);
  assert.ok(Math.abs(dash1.wMm - 0.50) < 1e-4);
  assert.ok(Math.abs(dash1.hMm - 0.40) < 1e-4);

  // Dash #1 center = cx - 7.25 mm (302.75 mm), spanning [302.50, 303.00] mm
  assert.ok(Math.abs(dash0.cxMm - (brCx - 7.25)) < 1e-4, `Dash #1 center expected ${brCx - 7.25}, got ${dash0.cxMm}`);
  assert.ok(Math.abs(dash0.xMm - (brCx - 7.50)) < 1e-4);
  assert.ok(Math.abs(dash0.x1Mm - (brCx - 7.00)) < 1e-4);
  assert.ok(Math.abs(dash0.cyMm - brCy) < 1e-4);

  // Dash #2 center = cx - 9.75 mm (300.25 mm), spanning [300.00, 300.50] mm
  assert.ok(Math.abs(dash1.cxMm - (brCx - 9.75)) < 1e-4, `Dash #2 center expected ${brCx - 9.75}, got ${dash1.cxMm}`);
  assert.ok(Math.abs(dash1.xMm - (brCx - 10.00)) < 1e-4);
  assert.ok(Math.abs(dash1.x1Mm - (brCx - 9.50)) < 1e-4);
  assert.ok(Math.abs(dash1.cyMm - brCy) < 1e-4);

  // 2. Sheet 320x330 mm (inset = 7.0 mm -> BR cx = 313.0, cy = 323.0, dashes at 305.75 & 303.25)
  const layout330 = computeParametricMarkLayout({
    sheetWidthMm: 320,
    sheetHeightMm: 330,
    profileId: 'sheet_l_inward',
    pontType: 'graphtec',
    markInsetMm: resolveAvitechMarkInsetMm(320, 330),
    markSizeMm: 5.0,
    strokeMm: 0.40,
    orientationDotsCount: 2,
    layerScheme: 'avitech_vn',
    cornerStyle: SAFE_ZONE_CORNER_STYLES.NOTCH_90,
  });
  assert.equal(layout330.markInsetMm, 7.0);
  assert.ok(Math.abs(layout330.orientationDots[0].cxMm - (313.0 - 7.25)) < 1e-4);
  assert.ok(Math.abs(layout330.orientationDots[1].cxMm - (313.0 - 9.75)) < 1e-4);

  // 3. Verify PDF/AI stream operators in layeredAiExporter (exportSopPrintAndCutPair with AVITECH_VN)
  const printPdfBytes = await makeDummyPrintPdfBytes(320, 360);
  const plan360 = makePlan({ widthMm: 320, heightMm: 360, markInsetMm: 10.0, markSizeMm: 5.0 });
  const pair = await exportSopPrintAndCutPair({
    v1PlanState: plan360,
    printPdfBytes,
    layerScheme: LAYER_SCHEMES.AVITECH_VN,
    baseFileName: 'L2809_036',
  });

  for (const fileObj of [pair.printFiles[0], pair.cutFiles[0]]) {
    assert.equal(fileObj.orientationDotStyle, 'dash');
    assert.equal(fileObj.orientationDotsCount, 2);
    const raw = Buffer.from(fileObj.bytes).toString('latin1');

    // Exact 0.40 mm stroke = 1.1339 pt, Butt Cap 0 J, Miter Join 0 j
    assert.ok(raw.includes('1.1339 w'), 'Must emit exact 0.40 mm = 1.1339 pt stroke width');
    assert.ok(raw.includes('0 j'), 'Must emit Miter Join 0 j');
    assert.ok(raw.includes('0 J'), 'Must emit Butt Cap 0 J matching Illustrator L2809.036');
    assert.equal((raw.match(/\bc\b/g) || []).length, 0, 'Dash mode must NOT emit circular cubic bezier dots');

    // Verify exact 5.00 mm (14.1732 pt) BR L-mark arm:
    // BR anchor in PDF Y-up: cxPt = 310 * MM_TO_PT = 878.7402, cyPt = (360 - 350) * MM_TO_PT = 28.3465
    // BR armTipXPt = 305 * MM_TO_PT = 864.5669, armTipYPt = 15 * MM_TO_PT = 42.5197
    const cxPt = (310.0 * MM_TO_PT).toFixed(4);
    const cyPt = (10.0 * MM_TO_PT).toFixed(4);
    const armTipXPt = (305.0 * MM_TO_PT).toFixed(4);
    const armTipYPt = (15.0 * MM_TO_PT).toFixed(4);
    assert.ok(
      raw.includes(`${armTipXPt} ${cyPt} m\n${cxPt} ${cyPt} l\n${cxPt} ${armTipYPt} l\nS`),
      'BR L-mark must have exact 5.00 mm (14.1732 pt) arms'
    );

    // Verify exact Dash #1 [302.50, 303.00] mm and Dash #2 [300.00, 300.50] mm strokes
    const d0RightPt = (303.0 * MM_TO_PT).toFixed(4);
    const d0LeftPt = (302.5 * MM_TO_PT).toFixed(4);
    const d1RightPt = (300.5 * MM_TO_PT).toFixed(4);
    const d1LeftPt = (300.0 * MM_TO_PT).toFixed(4);
    assert.ok(
      raw.includes(`${d0RightPt} ${cyPt} m ${d0LeftPt} ${cyPt} l S`),
      `Must emit Dash #1 at [302.50, 303.00] mm (${d0RightPt} -> ${d0LeftPt} pt)`
    );
    assert.ok(
      raw.includes(`${d1RightPt} ${cyPt} m ${d1LeftPt} ${cyPt} l S`),
      `Must emit Dash #2 at [300.00, 300.50] mm (${d1RightPt} -> ${d1LeftPt} pt)`
    );
  }
});

test('AV-03: avitech_sop preset calibration (0.40 mm stroke, dash style, notch_90 corner, [7, 8, 10] inset presets) & resolveAvitechMarkInsetMm', () => {
  const avitech = getSopMachinePreset('avitech_sop');
  assert.ok(avitech && Object.isFrozen(avitech));
  assert.equal(avitech, SOP_MACHINE_PRESETS.avitech_sop);
  assert.equal(avitech.markSizeMm, 5.0);
  assert.equal(avitech.markStrokeMm, 0.40);
  assert.equal(avitech.orientationDots, true);
  assert.equal(avitech.orientationDotsCount, 2);
  assert.equal(avitech.orientationDotStyle, 'dash');
  assert.equal(avitech.cornerStyle, 'notch_90');
  assert.ok(Object.isFrozen(avitech.markInsetPresetsMm));
  assert.deepEqual(avitech.markInsetPresetsMm, [7.0, 8.0, 10.0]);

  // Dynamic inset resolution for 32x33cm vs 32x36cm sheets
  assert.equal(resolveAvitechMarkInsetMm(320, 330), 7.0);
  assert.equal(resolveAvitechMarkInsetMm(330, 320), 7.0);
  assert.equal(resolveAvitechMarkInsetMm(320, 340), 7.0);
  assert.equal(resolveAvitechMarkInsetMm(320, 360), 10.0);
  assert.equal(resolveAvitechMarkInsetMm(360, 320), 10.0);
  assert.equal(resolveAvitechMarkInsetMm(330, 430), 10.0);

  // Verify notch_90 safePolygonMm lets middle L/R sheet edges reach 8 mm (unlike rect which shrinks whole width to corner clearance!)
  const notchLayout = computeParametricMarkLayout({
    sheetWidthMm: 320,
    sheetHeightMm: 360,
    profileId: avitech.machineProfileId,
    pontType: avitech.pontType,
    markInsetMm: resolveAvitechMarkInsetMm(320, 360),
    markSizeMm: avitech.markSizeMm,
    strokeMm: avitech.markStrokeMm,
    orientationDotsCount: avitech.orientationDotsCount,
    orientationDotStyle: avitech.orientationDotStyle,
    cornerStyle: avitech.cornerStyle,
  });
  assert.equal(notchLayout.safePolygonMm.length, 12);

  // Middle-left sticker reaching x = 8.0 mm (y = 140..200 mm) is INSIDE notch_90 safePolygonMm,
  // while corner-clashing sticker at (8.0, 8.0) is EXCLUDED!
  assert.equal(
    isRectInsideSafePolygon({ xMm: 8.0, yMm: 140, wMm: 60, hMm: 60 }, notchLayout.safePolygonMm).inside,
    true,
    'Middle sheet edge at x=8mm must be usable under notch_90'
  );
  assert.equal(
    isRectInsideSafePolygon({ xMm: 8.0, yMm: 8.0, wMm: 30, hMm: 30 }, notchLayout.safePolygonMm).inside,
    false,
    'Corner L-mark exclusion notch must block (8, 8) mm'
  );
});

test('AV-04: formatProductionFilename produces clean Vietnamese workshop L2809.036 print .pdf and cut .ai filenames', () => {
  // Full L2809.036 NMST 32x36cm Pair 6 print & cut filenames
  assert.equal(
    formatProductionFilename({
      orderCode: 'L2809.036',
      brandCode: 'NMST',
      sheetWidthMm: 320,
      sheetHeightMm: 360,
      labelWidthMm: 182,
      labelHeightMm: 152,
      printSpec: '4m1s',
      finishCode: 'ktp',
      copyLabel: '01 copy',
      role: 'print',
    }),
    'L2809.036 - NMST 32x36cm - Tem 182 x 152mm - 4m1s - ktp - 01 copy.pdf'
  );

  assert.equal(
    formatProductionFilename({
      orderCode: 'L2809.036',
      brandCode: 'NMST',
      sheetWidthMm: 320,
      sheetHeightMm: 360,
      labelWidthMm: 182,
      labelHeightMm: 152,
      role: 'cut',
    }),
    'L2809.036 - NMST 32x36cm - Tem 182 x 152mm - khuon be.ai'
  );

  // 320x330 -> 32x33cm + decimal label dimensions rounded cleanly
  assert.equal(
    formatProductionFilename({
      orderCode: 'L2809.036',
      brandCode: 'NMST',
      sheetWidthMm: 320,
      sheetHeightMm: 330,
      labelWidthMm: 135,
      labelHeightMm: 112.75,
      role: 'cut',
    }),
    'L2809.036 - NMST 32x33cm - Tem 135 x 113mm - khuon be.ai'
  );

  // Non-multiple of 10 sheet size -> mm format + graceful omission of empty orderCode/brandCode
  assert.equal(
    formatProductionFilename({
      orderCode: '',
      brandCode: '',
      sheetWidthMm: 265,
      sheetHeightMm: 355,
      labelWidthMm: 50,
      labelHeightMm: 40,
      printSpec: '4m0',
      finishCode: '',
      copyLabel: '',
      role: 'print',
    }),
    '265x355mm - Tem 50 x 40mm - 4m0.pdf'
  );

  // Compound UI printSpec ('4m1s - ktp - 01 copy') does not duplicate finishCode/copyLabel
  assert.equal(
    formatProductionFilename({
      orderCode: 'L2809.036',
      brandCode: 'NMST',
      sheetWidthMm: 320,
      sheetHeightMm: 360,
      labelWidthMm: 50,
      labelHeightMm: 50,
      printSpec: '4m1s - ktp - 01 copy',
      role: 'print',
    }),
    'L2809.036 - NMST 32x36cm - Tem 50 x 50mm - 4m1s - ktp - 01 copy.pdf'
  );
});

test('AV-05: Generic sheet_l_inward and default layerScheme preserve circle orientation dots for backward compatibility', async () => {
  const genericLayout = computeParametricMarkLayout({
    sheetWidthMm: 320,
    sheetHeightMm: 430,
    profileId: 'sheet_l_inward',
    markInsetMm: 10,
    markSizeMm: 10,
  });
  assert.equal(genericLayout.orientationDotStyle, 'circle');
  assert.equal(genericLayout.orientationDots.length, 3);
  assert.equal(genericLayout.orientationDots[0].kind, 'circle');
  assert.ok(genericLayout.orientationDots[0].radiusMm >= 0.6);

  const plan = makePlan({ widthMm: 320, heightMm: 430, markInsetMm: 10, markSizeMm: 10 });
  const aiFiles = await exportLayeredAiFiles({
    v1PlanState: plan,
    pontType: 'graphtec',
    orientationDots: true,
    orientationDotsCount: 3,
    exportMode: 'cut_only',
  });
  assert.equal(aiFiles[0].orientationDotStyle, 'circle');
  const raw = Buffer.from(aiFiles[0].bytes).toString('latin1');
  assert.equal((raw.match(/\bc\b/g) || []).length, 12);
});
