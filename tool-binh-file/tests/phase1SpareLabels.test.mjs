import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ROTATION_MODES,
  CLUSTER_MODES,
  SPARE_STRATEGIES,
  generateSmartImpositionOptions,
  formatVietnameseYieldSummary,
} from '../resources/js/engine/smartImpositionPlanner.js';
import {
  buildV1StickerTabPlan,
  buildPreviewPlanFromH2Batch,
} from '../resources/js/engine/stickerTabV1Adapter.js';
import { createStickerPipelineCache } from '../resources/js/engine/stickerPipelineCache.js';

const TINY_PNG_BYTES = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAACXBIWXMAAAsTAAALEwEAmpwYAAAAFklEQVR4nGP8z8DAwMDAwMSABRgZGAARJgEB5vN28QAAAABJRU5ErkJggg==',
    'base64'
  )
);

function makeRectStickerContour(x0, y0, w, h) {
  const x1 = x0 + w;
  const y1 = y0 + h;
  const dx = w / 3;
  const dy = h / 3;
  const poly = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  poly.closed = true;
  poly.beziersMm = [
    { type: 'M', to: [x0, y0] },
    { type: 'C', c1: [x0 + dx, y0], c2: [x1 - dx, y0], to: [x1, y0] },
    { type: 'C', c1: [x1, y0 + dy], c2: [x1, y1 - dy], to: [x1, y1] },
    { type: 'C', c1: [x1 - dx, y1], c2: [x0 + dx, y1], to: [x0, y1] },
    { type: 'C', c1: [x0, y1 - dy], c2: [x0, y0 + dy], to: [x0, y0] },
  ];
  return poly;
}

function makeSyntheticPage(pageNum, wMm, hMm, bleedOffsetMm = 1.5) {
  const pad = 5;
  return {
    pageNum,
    cleanArtworkBytes: TINY_PNG_BYTES,
    sourceSizeMm: { w: wMm + pad * 2, h: hMm + pad * 2 },
    contoursMm: [makeRectStickerContour(pad, pad, wMm, hMm)],
    bleedOffsetMm,
    contourProvenance: { badge: 'PDF VECTOR — ORIGINAL' },
  };
}

test('formatVietnameseYieldSummary formats spare and exact Vietnamese readouts', () => {
  assert.equal(
    formatVietnameseYieldSummary({ requestedTotal: 100, producedTotal: 120, spareStickers: 20 }),
    'Đặt 100 → In 120 (+20 nhãn dự phòng)'
  );
  assert.equal(
    formatVietnameseYieldSummary({ requestedTotal: 100, producedTotal: 100, spareStickers: 0 }),
    'Đặt 100 → In 100 (vừa đủ)'
  );
});

test('fillSpareSlots: false preserves exact existing behavior with zero spare overrun in N-Up', () => {
  // Sheet 330x390, margins 15 => safe 300x360.
  // Sticker 58x58 with 2mm gap => pitch 60 => 5 cols x 6 rows = 30 slots/sheet.
  const items = [
    { id: 'SKU-A', pageNum: 1, jobId: 'J1', widthMm: 58, heightMm: 58, quantity: 10, label: 'Mẫu A' },
    { id: 'SKU-B', pageNum: 2, jobId: 'J2', widthMm: 58, heightMm: 58, quantity: 10, label: 'Mẫu B' },
  ];
  const resOff = generateSmartImpositionOptions({
    items,
    sheetWidthMm: 330,
    sheetHeightMm: 390,
    marginsMm: { top: 15, right: 15, bottom: 15, left: 15 },
    cutGapXMm: 2,
    cutGapYMm: 2,
    allowRotationMode: ROTATION_MODES.NONE,
    fillSpareSlots: false,
  });

  const nupOff = resOff.options.find((o) => o.optionId === 'OPT-NUP-AUTO') || resOff.options[0];
  assert.ok(nupOff, 'N-Up option should exist');
  assert.equal(nupOff.metrics.physicalSheetsNeeded, 1);
  assert.equal(nupOff.metrics.requestedTotal, 20);
  assert.equal(nupOff.metrics.producedTotal, 20);
  assert.equal(nupOff.metrics.spareStickers, 0);
  assert.equal(nupOff.metrics.overrunStickers, 0);
  assert.equal(nupOff.yieldSummary.readout, 'Đặt 20 → In 20 (vừa đủ)');
});

test('fillSpareSlots: true fills trailing empty slots without adding extra sheets (balanced & prioritySku)', () => {
  // 5x6 = 30 slots/sheet. Requested: SKU-A=12, SKU-B=8 => total 20 (10 empty slots on sheet 1).
  const items = [
    { id: 'SKU-A', pageNum: 1, jobId: 'J1', widthMm: 58, heightMm: 58, quantity: 12, label: 'Mẫu A' },
    { id: 'SKU-B', pageNum: 2, jobId: 'J2', widthMm: 58, heightMm: 58, quantity: 8, label: 'Mẫu B' },
  ];

  const resBalanced = generateSmartImpositionOptions({
    items,
    sheetWidthMm: 330,
    sheetHeightMm: 390,
    marginsMm: { top: 15, right: 15, bottom: 15, left: 15 },
    cutGapXMm: 2,
    cutGapYMm: 2,
    allowRotationMode: ROTATION_MODES.NONE,
    fillSpareSlots: true,
    spareStrategy: SPARE_STRATEGIES.BALANCED,
  });

  const nupBal = resBalanced.options.find((o) => o.optionId === 'OPT-NUP-AUTO') || resBalanced.options[0];
  assert.equal(nupBal.metrics.physicalSheetsNeeded, 1, 'Must NOT add any extra sheet');
  assert.equal(nupBal.metrics.requestedTotal, 20);
  assert.equal(nupBal.metrics.producedTotal, 30);
  assert.equal(nupBal.metrics.spareStickers, 10);
  assert.equal(nupBal.yieldSummary.readout, 'Đặt 20 → In 30 (+10 nhãn dự phòng)');

  const skuABal = nupBal.yieldSummary.skuYields.find((s) => s.id === 'SKU-A');
  const skuBBal = nupBal.yieldSummary.skuYields.find((s) => s.id === 'SKU-B');
  assert.deepEqual({ req: skuABal.requested, prod: skuABal.produced, spare: skuABal.spare }, { req: 12, prod: 17, spare: 5 });
  assert.deepEqual({ req: skuBBal.requested, prod: skuBBal.produced, spare: skuBBal.spare }, { req: 8, prod: 13, spare: 5 });

  // Priority SKU strategy should assign all 10 empty slots to SKU-A (highest requested qty = 12)
  const resPriority = generateSmartImpositionOptions({
    items,
    sheetWidthMm: 330,
    sheetHeightMm: 390,
    marginsMm: { top: 15, right: 15, bottom: 15, left: 15 },
    cutGapXMm: 2,
    cutGapYMm: 2,
    allowRotationMode: ROTATION_MODES.NONE,
    fillSpareSlots: true,
    spareStrategy: SPARE_STRATEGIES.PRIORITY_SKU,
  });

  const nupPri = resPriority.options.find((o) => o.optionId === 'OPT-NUP-AUTO') || resPriority.options[0];
  assert.equal(nupPri.metrics.physicalSheetsNeeded, 1, 'Must NOT add any extra sheet');
  assert.equal(nupPri.metrics.producedTotal, 30);
  assert.equal(nupPri.metrics.spareStickers, 10);
  const skuAPri = nupPri.yieldSummary.skuYields.find((s) => s.id === 'SKU-A');
  const skuBPri = nupPri.yieldSummary.skuYields.find((s) => s.id === 'SKU-B');
  assert.equal(skuAPri.spare, 10);
  assert.equal(skuBPri.spare, 0);
});

test('buildV1StickerTabPlan threads fillSpareSlots and populates jobChecks for warning conditions', async () => {
  const v1Payload = {
    sourceFileName: 'phase1-spare-test.pdf',
    pages: [
      makeSyntheticPage(1, 50, 50, 0.5), // low bleed < 1mm
      makeSyntheticPage(2, 80, 50, 0.5), // >20% width difference vs page 1 (60% variance!)
    ],
  };

  const baseConfig = {
    paperSizeKey: 'D330x390',
    orientation: 'portrait',
    marginTop: 15,
    marginBottom: 15,
    marginLeft: 15,
    marginRight: 15,
    marginIncludesMarks: true,
    gutterX: 3,
    gutterY: 3,
    stickerUnit: 'single',
    collation: 'sequential',
    stickerLayout: 'optimal',
    allowRotationMode: ROTATION_MODES.NONE,
    smartClusterMode: CLUSTER_MODES.NONE,
    pontType: 'graphtec',
    pontMarginMm: 10,
    pontSizeMm: 5,
    stickerTrimMarks: 'none',
    stickerShape: 'pdfContour',
  };

  const cache = createStickerPipelineCache();
  const planWithoutSpare = await buildV1StickerTabPlan({
    v1Payload,
    config: { ...baseConfig, fillSpareSlots: false },
    quantityByPage: { 1: 4, 2: 4 },
    pipelineCache: cache,
  });

  assert.equal(planWithoutSpare.supported, true);
  assert.equal(planWithoutSpare.summary.physicalSheets, 1);
  assert.equal(planWithoutSpare.summary.requestedQuantity, 8);
  assert.equal(planWithoutSpare.summary.producedQuantity, 8);
  assert.equal(planWithoutSpare.summary.spareQuantity, 0);

  const planWithSpare = await buildV1StickerTabPlan({
    v1Payload,
    config: { ...baseConfig, fillSpareSlots: true },
    quantityByPage: { 1: 4, 2: 4 },
    pipelineCache: cache,
  });

  assert.equal(planWithSpare.supported, true);
  assert.equal(
    planWithSpare.summary.physicalSheets,
    planWithoutSpare.summary.physicalSheets,
    'fillSpareSlots must not increase physicalSheets'
  );
  assert.ok(
    planWithSpare.summary.producedQuantity > planWithSpare.summary.requestedQuantity,
    `Expected produced (${planWithSpare.summary.producedQuantity}) > requested (${planWithSpare.summary.requestedQuantity})`
  );
  assert.equal(
    planWithSpare.summary.spareQuantity,
    planWithSpare.summary.producedQuantity - planWithSpare.summary.requestedQuantity
  );
  assert.match(planWithSpare.yieldSummary.readout, /Đặt 8 → In \d+ \(\+\d+ nhãn dự phòng\)/);

  // Verify jobChecks is populated (NOT empty!) with expected print-shop warnings
  const checks = planWithSpare.previewPlan.jobChecks;
  assert.ok(Array.isArray(checks) && checks.length > 0, 'jobChecks must be populated');
  const ids = checks.map((c) => c.id);
  assert.ok(ids.includes('low_bleed'), `Expected low_bleed warning in ${JSON.stringify(ids)}`);
  assert.ok(ids.includes('mixed_sku_size_variance'), `Expected mixed_sku_size_variance warning in ${JSON.stringify(ids)}`);
  assert.ok(ids.includes('high_spare_overrun'), `Expected high_spare_overrun warning in ${JSON.stringify(ids)}`);
});

test('buildPreviewPlanFromH2Batch reports tight_sheet_margin when placement is close to sheet edge', () => {
  const mockBatchPlan = {
    impositionPlan: {
      productionProfile: { includeMarksInCut: true, markInsetMm: 10, markSizeMm: 5 },
      sheets: [
        {
          templateId: 'TPL-1',
          widthMm: 330,
          heightMm: 390,
          placements: [
            {
              jobId: 'J-1',
              xMm: 3,
              yMm: 3,
              rotationDeg: 0,
              targetSizeMm: { w: 50, h: 50 },
              rigidMatrixMm: [1, 0, 0, 1, 3, 3],
            },
          ],
        },
      ],
    },
    productionOrderManifest: {
      runCountsByTemplateId: { 'TPL-1': 1 },
    },
  };
  const mockJobs = [
    {
      jobId: 'J-1',
      bleedConfig: { bleedOffsetMm: 2 },
      artworkRef: { cropBoxMm: { x: 0, y: 0, w: 50, h: 50 } },
      origin: { sourceAssetId: 'A1' },
    },
  ];

  const preview = buildPreviewPlanFromH2Batch(mockBatchPlan, mockJobs, {
    pontType: 'graphtec',
    marginsMm: { top: 3, right: 3, bottom: 3, left: 3 },
  });

  assert.ok(
    preview.jobChecks.some((c) => c.id === 'tight_sheet_margin' && c.level === 'warn'),
    `Expected tight_sheet_margin warn in ${JSON.stringify(preview.jobChecks)}`
  );
});
