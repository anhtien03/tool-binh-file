import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName } from 'pdf-lib';
import {
  LAYER_ROLES,
  MARK_COLOR_MODES,
  MARK_COLOR_MODE_META,
  listMarkColorModes,
  getMachineProfile,
  listVisibleMachineProfiles,
  inferMachineProfileFromPontType,
} from '../resources/js/engine/machineCompatibilityProfiles.js';
import {
  validateMachineCompatibility,
  validateSafeMarginsMm,
} from '../resources/js/engine/machineCompatibilityValidator.js';
import {
  generateStraightGridCutlines,
  buildStraightGridCutSvg,
} from '../resources/js/engine/straightGridCutlineExtension.js';
import { exportLayeredAiFiles } from '../resources/js/engine/layeredAiExporter.js';

function makeMinimalPlan({ widthMm = 320, heightMm = 330, markInsetMm = 10, markSizeMm = 5, placements = [] } = {}) {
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

test('VN-01: 4 vendor-neutral visible profiles + mark color modes + exact geometry parameters', () => {
  const visible = listVisibleMachineProfiles();
  assert.equal(visible.length, 4);
  assert.deepEqual(
    visible.map((p) => p.id),
    ['cn_circle', 'cn_square', 'sheet_l_inward', 'graphtec_arms_t2']
  );

  for (const p of visible) {
    assert.equal(p.minMarkInsetMm, 7.0, `${p.id} minMarkInsetMm`);
    assert.equal(p.defaultMarkInsetMm, 10.0, `${p.id} defaultMarkInsetMm`);
    assert.equal(p.strokeMm, 1.0, `${p.id} strokeMm`);
    assert.equal(p.quietZoneMm, 4.0, `${p.id} quietZoneMm`);
  }

  const cnCircle = getMachineProfile('cn_circle');
  assert.equal(cnCircle.pontType, 'circle5mm');
  assert.deepEqual(cnCircle.allowedPontTypes, ['circle5mm', 'circleHollow']);

  const cnSquare = getMachineProfile('cn_square');
  assert.equal(cnSquare.pontType, 'square');
  assert.deepEqual(cnSquare.allowedPontTypes, ['square']);
  assert.equal(cnSquare.markShape, 'square_solid');
  assert.equal(cnSquare.markSizeMm, 5.0);

  const lInward = getMachineProfile('sheet_l_inward');
  assert.equal(lInward.pontType, 'graphtec');
  assert.equal(lInward.markSizeMm, 10.0);
  assert.equal(lInward.orientationDots, true);
  assert.deepEqual(lInward.safeMarginsMm, { top: 8, bottom: 8, left: 8, right: 8, cornerChamferMm: 0 });

  const gt2 = getMachineProfile('graphtec_arms_t2');
  assert.equal(gt2.pontType, 'graphtecType2');
  assert.equal(gt2.markSizeMm, 10.0);
  assert.deepEqual(gt2.safeMarginsMm, { top: 22, bottom: 32, left: 20, right: 20, cornerChamferMm: 12 });
  assert.deepEqual(gt2.compactSafeMarginsMm, { top: 15, bottom: 25, left: 15, right: 15, cornerChamferMm: 10 });

  // Mark color modes
  assert.equal(MARK_COLOR_MODES.STANDARD_K100, 'standard_k100');
  assert.equal(MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK, 'high_contrast_red_on_black');
  assert.equal(MARK_COLOR_MODE_META[MARK_COLOR_MODES.STANDARD_K100].label, 'Tiêu chuẩn (Đen K100)');
  assert.equal(
    MARK_COLOR_MODE_META[MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK].label,
    'Tương phản cao (Nền đen – Boong đỏ)'
  );
  assert.equal(listMarkColorModes().length, 2);
});

test('VN-02: Legacy profile IDs resolve cleanly & pontType inference includes square', () => {
  const dc = getMachineProfile('diecut_sheet_5mm');
  const g1 = getMachineProfile('graphtec_arms_t1');
  const g2 = getMachineProfile('graphtec_arms_t2');
  assert.ok(dc && dc.pontType === 'circle5mm' && dc.minMarkInsetMm === 7.0);
  assert.ok(g1 && g1.pontType === 'graphtec' && g1.strokeMm === 1.0);
  assert.ok(g2 && g2.pontType === 'graphtecType2' && g2.markSizeMm === 10.0);

  assert.equal(inferMachineProfileFromPontType('square')?.id, 'cn_square');
  assert.equal(inferMachineProfileFromPontType('circle5mm')?.id, 'cn_circle');
  assert.equal(inferMachineProfileFromPontType('graphtec')?.id, 'sheet_l_inward');
  assert.equal(inferMachineProfileFromPontType('graphtecType2')?.id, 'graphtec_arms_t2');
});

test('VN-03: Validator supports square marks, 1.0mm stroke, 7mm min inset, high-contrast mode & safeMarginsMm', async () => {
  const planOk = makeMinimalPlan({
    widthMm: 320,
    heightMm: 330,
    markInsetMm: 7.0,
    markSizeMm: 5.0,
    placements: [
      { jobId: 'J1', targetSizeMm: { w: 40, h: 40 }, rigidMatrixMm: [1, 0, 0, 1, 50, 50] },
    ],
  });

  const resSquare = await validateMachineCompatibility({
    v1PlanState: planOk,
    machineProfileId: 'cn_square',
    pontType: 'square',
    markStrokeMm: 1.0,
    markColorMode: MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK,
    requireSpotCutContour: true,
    enforceSafeMargins: true,
  });
  assert.equal(resSquare.machineReport.status, 'PASS');
  const checkMap = Object.fromEntries(resSquare.machineReport.checks.map((c) => [c.code, c.status]));
  assert.equal(checkMap.REGMARK_TYPE, 'PASS');
  assert.equal(checkMap.REGMARK_COLOR_MODE, 'PASS');
  assert.equal(checkMap.REGMARK_STROKE, 'PASS');
  assert.equal(checkMap.REGMARK_INSET, 'PASS');
  assert.equal(checkMap.SAFE_MARGINS, 'PASS');

  // Graphtec Type 2 safe margin violation (placement at bottom y=290 + h=20 = 310 -> bottom margin 20 < 32mm)
  const planGt2 = makeMinimalPlan({
    widthMm: 320,
    heightMm: 330,
    markInsetMm: 10,
    markSizeMm: 10,
    placements: [
      { jobId: 'J2', targetSizeMm: { w: 40, h: 20 }, rigidMatrixMm: [1, 0, 0, 1, 50, 290] },
    ],
  });
  const smCheck = validateSafeMarginsMm({
    sheets: planGt2.checkpoint.batchPlan.impositionPlan.sheets,
    safeMarginsMm: getMachineProfile('graphtec_arms_t2').safeMarginsMm,
    bleedOutsetMm: 1.5,
  });
  assert.equal(smCheck.ok, false);
  assert.equal(smCheck.violationCount, 1);
  assert.ok(smCheck.violations[0].edges.includes('bottom'));

  const resGt2 = await validateMachineCompatibility({
    v1PlanState: planGt2,
    machineProfileId: 'graphtec_arms_t2',
    pontType: 'graphtecType2',
    enforceSafeMargins: true,
  });
  assert.equal(resGt2.machineReport.status, 'WARNING');
  assert.ok(resGt2.machineReport.warnings.some((w) => w.code === 'SAFE_MARGINS'));
});

test('VN-04: generateStraightGridCutlines emits exact (cols+1)+(rows+1) lines with overcut & SVG', () => {
  const grid = generateStraightGridCutlines({
    originXmm: 20,
    originYmm: 25,
    cols: 5,
    rows: 4,
    cellWmm: 50,
    cellHmm: 40,
    overcutMm: 1.5,
  });

  assert.equal(grid.verticalLines.length, 6);
  assert.equal(grid.horizontalLines.length, 5);
  assert.equal(grid.allLines.length, 11);
  assert.equal(grid.segmentCount, 11);
  // (5-1)*4 + 5*(4-1) = 16 + 15 = 31 shared interior edges saved
  assert.equal(grid.savedDoubleCutEdges, 31);

  // Verify first and last vertical line overcut
  assert.equal(grid.verticalLines[0].x1, 20);
  assert.equal(grid.verticalLines[0].y1, 23.5);
  assert.equal(grid.verticalLines[0].y2, 186.5);
  assert.equal(grid.verticalLines[5].x1, 270);

  // Verify first and last horizontal line overcut
  assert.equal(grid.horizontalLines[0].y1, 25);
  assert.equal(grid.horizontalLines[0].x1, 18.5);
  assert.equal(grid.horizontalLines[0].x2, 271.5);
  assert.equal(grid.horizontalLines[4].y1, 185);

  const svg = buildStraightGridCutSvg({
    sheetWidthMm: 320,
    sheetHeightMm: 330,
    gridCutlines: grid,
  });
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(svg.includes('width="320mm" height="330mm"'));
  assert.ok(svg.includes('stroke="#ec008c"'));
  assert.equal((svg.match(/<line /g) || []).length, 11);
});

test('VN-05: layeredAiExporter outputs valid .ai for square marks, high-contrast red-on-black, orientation dots & straightGridCutlines', async () => {
  const grid = generateStraightGridCutlines({
    originXmm: 25,
    originYmm: 25,
    cols: 3,
    rows: 2,
    cellWmm: 60,
    cellHmm: 50,
    overcutMm: 1.5,
  });

  const plan = makeMinimalPlan({
    widthMm: 320,
    heightMm: 330,
    markInsetMm: 10,
    markSizeMm: 5,
    placements: [],
  });

  // 1. Square marks + High-Contrast Red-on-Black + 1-Dao Straight Grid Cutlines
  const aiSquareHc = await exportLayeredAiFiles({
    v1PlanState: plan,
    pontType: 'square',
    markColorMode: MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK,
    requireSpotCutContour: true,
    straightGridCutlines: grid,
    baseFileName: 'Square_HC_1Dao',
  });

  assert.equal(aiSquareHc.length, 1);
  const aiDoc1 = await PDFDocument.load(aiSquareHc[0].bytes);
  assert.equal(aiDoc1.getPageCount(), 1);
  assert.ok(aiDoc1.catalog.lookup(PDFName.of('OCProperties')));
  assert.deepEqual(aiSquareHc[0].layers, [
    LAYER_ROLES.REGMARK,
    LAYER_ROLES.CUTLINE,
    LAYER_ROLES.CREASE,
    LAYER_ROLES.DESIGN,
  ]);

  const raw1 = Buffer.from(aiSquareHc[0].bytes).toString('latin1');
  // K100 black backing pad + CMYK Red registration mark
  assert.ok(raw1.includes('0 0 0 1 k'), 'Must include K100 black backing pad');
  assert.ok(raw1.includes('0 1 1 0 k'), 'Must include CMYK Red fill for high-contrast mark');
  // 4 backing pads + 4 square marks = 8 `re` rectangles
  assert.equal((raw1.match(/\bre\b/g) || []).length, 8);
  // 1-Dao CutLine has (3+1)+(2+1) = 7 straight segments with Spot Color CutContour
  assert.ok(raw1.includes('/CS_CutContour CS'));
  assert.equal((raw1.match(/\bS\b/g) || []).length, 7);

  // 2. L-mark inward with 1.0 mm stroke + orientationDots + high-contrast
  const aiLInward = await exportLayeredAiFiles({
    v1PlanState: makeMinimalPlan({ widthMm: 320, heightMm: 330, markInsetMm: 10, markSizeMm: 10 }),
    pontType: 'graphtec',
    markStrokeMm: 1.0,
    orientationDots: true,
    markColorMode: MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK,
    baseFileName: 'L_Inward_Dots',
  });

  assert.equal(aiLInward.length, 1);
  const aiDoc2 = await PDFDocument.load(aiLInward[0].bytes);
  assert.equal(aiDoc2.getPageCount(), 1);
  const raw2 = Buffer.from(aiLInward[0].bytes).toString('latin1');
  assert.ok(raw2.includes('2.8346 w'), '1.0 mm stroke = 2.8346 pt');
  assert.ok(raw2.includes('0 0 0 1 k'), 'Must include K100 black backing pad');
  assert.ok(raw2.includes('0 1 1 0 K'), 'Must include CMYK Red stroke for high-contrast L-marks');
  // 2 orientation dots = 2 * 4 = 8 cubic bezier segments
  assert.equal((raw2.match(/\bc\b/g) || []).length, 8);
});
