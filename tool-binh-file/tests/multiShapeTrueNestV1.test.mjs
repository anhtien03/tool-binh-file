import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { packMultiShapeTrueNest } from '../resources/js/engine/multiShapeTrueNestPacker.js';
import { buildStickerSheetPreflight } from '../resources/js/engine/stickerSheetPreflight.js';
import {
  buildV1StickerTabPlan,
  exportV1StickerBatchBundle,
} from '../resources/js/engine/stickerTabV1Adapter.js';
import { createStickerPipelineCache } from '../resources/js/engine/stickerPipelineCache.js';
import {
  processWorkerComputeMessage,
  PRINTKIT_WORKER_TASKS,
} from '../resources/js/workers/printkitCompute.worker.js';

// Minimal 2D canvas shim for Node.js SDF rasterization inside precisionBleedFromCut
if (typeof globalThis.document === 'undefined') {
  const makeMockCanvas = (initW = 0, initH = 0) => ({
    _w: initW,
    _h: initH,
    _data: new Uint8ClampedArray(initW * initH * 4),
    get width() { return this._w; },
    set width(v) { this._w = Math.max(0, v | 0); this._data = new Uint8ClampedArray(this._w * this._h * 4); },
    get height() { return this._h; },
    set height(v) { this._h = Math.max(0, v | 0); this._data = new Uint8ClampedArray(this._w * this._h * 4); },
    getContext() {
      const self = this;
      let pts = [];
      let cur = [0, 0];
      return {
        fillStyle: '#000',
        clearRect() { self._data.fill(0); },
        getImageData(x, y, w, h) { return { data: self._data, width: w, height: h }; },
        beginPath() { pts = []; },
        moveTo(x, y) { cur = [x, y]; pts.push(cur); },
        lineTo(x, y) { cur = [x, y]; pts.push(cur); },
        bezierCurveTo(c1x, c1y, c2x, c2y, x, y) {
          const [x0, y0] = cur;
          for (let s = 1; s <= 6; s++) {
            const t = s / 6;
            const u = 1 - t;
            pts.push([
              u * u * u * x0 + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x,
              u * u * u * y0 + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * y,
            ]);
          }
          cur = [x, y];
        },
        closePath() {},
        fill() {
          if (pts.length < 3) return;
          let minY = Infinity;
          let maxY = -Infinity;
          for (const [, y] of pts) { if (y < minY) minY = y; if (y > maxY) maxY = y; }
          const y0 = Math.max(0, Math.floor(minY));
          const y1 = Math.min(self._h - 1, Math.ceil(maxY));
          for (let py = y0; py <= y1; py++) {
            const ym = py + 0.5;
            const xs = [];
            for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
              const [ax, ay] = pts[j];
              const [bx, by] = pts[i];
              if ((ay <= ym && by > ym) || (by <= ym && ay > ym)) {
                xs.push(ax + ((ym - ay) * (bx - ax)) / (by - ay));
              }
            }
            xs.sort((a, b) => a - b);
            for (let k = 0; k + 1 < xs.length; k += 2) {
              const px0 = Math.max(0, Math.ceil(xs[k] - 0.5));
              const px1 = Math.min(self._w - 1, Math.floor(xs[k + 1] - 0.5));
              for (let px = px0; px <= px1; px++) {
                self._data[(py * self._w + px) * 4 + 3] = 255;
              }
            }
          }
        },
      };
    },
  });
  globalThis.document = {
    createElement(tag) {
      if (tag === 'canvas') return makeMockCanvas(0, 0);
      return {};
    },
  };
}

function makePolyContour(pts, xOffset = 0, yOffset = 0) {
  const shifted = pts.map(([x, y]) => [x + xOffset, y + yOffset]);
  const beziersMm = [{ type: 'M', to: [...shifted[0]] }];
  for (let i = 1; i < shifted.length; i++) {
    beziersMm.push({ type: 'L', to: [...shifted[i]] });
  }
  beziersMm.push({ type: 'L', to: [...shifted[0]] });
  shifted.beziersMm = beziersMm;
  shifted.closed = true;
  shifted.provenance = 'RASTER_DERIVED';
  return shifted;
}

// Create a minimal valid 1x1 PNG buffer for headless V1 export tests
const TINY_PNG_BYTES = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR42mP8z/C/ngEJMJIuAA+UBf3326+sAAAAAElFTkSuQmCC',
    'base64'
  )
);

test('MSN-01 & MSN-03: Multi-Shape True-Shape Nesting rescues mixed-size sheets, tucks small icons into concave L-pockets, and exports verified PRINT.pdf + CUT.pdf', async () => {
  // Build a mixed-size 13-sticker collage sheet (210x297mm):
  // - 3 large L-shaped / concave portraits (~95x95mm each -> uniform 95x95 cell grid on 330x390 only fits 3x3=9 < 13!)
  // - 3 medium horizontal wordmark banners (72x26mm)
  // - 7 small decorative star/heart icons (14x14mm)
  const lShapeLocal = [
    [0, 0],
    [92, 0],
    [92, 34],
    [38, 34],
    [38, 92],
    [0, 92],
  ];
  const bannerLocal = [
    [0, 0],
    [70, 0],
    [70, 24],
    [0, 24],
  ];
  const iconLocal = [
    [0, 0],
    [13, 0],
    [13, 13],
    [0, 13],
  ];

  const contoursMm = [
    makePolyContour(lShapeLocal, 4, 4),
    makePolyContour(lShapeLocal, 110, 4),
    makePolyContour(lShapeLocal, 4, 108),
    makePolyContour(bannerLocal, 110, 110),
    makePolyContour(bannerLocal, 110, 145),
    makePolyContour(bannerLocal, 110, 180),
    makePolyContour(iconLocal, 10, 220),
    makePolyContour(iconLocal, 32, 220),
    makePolyContour(iconLocal, 54, 220),
    makePolyContour(iconLocal, 76, 220),
    makePolyContour(iconLocal, 98, 220),
    makePolyContour(iconLocal, 120, 220),
    makePolyContour(iconLocal, 142, 220),
  ];
  contoursMm.provenance = 'RASTER_DERIVED';

  // Even when stickerLayout='optimal' (default handoff), uniform grid (3x3=9 < 13) would fail without Heterogeneous Rescue!
  const plan = await buildV1StickerTabPlan({
    v1Payload: {
      cleanArtworkBytes: TINY_PNG_BYTES,
      sourceSizeMm: { w: 210, h: 297 },
      contoursMm,
      bleedOffsetMm: 1.0,
      sourceFileName: 'Test_Mixed_Collage.png',
    },
    config: {
      paperSizeKey: 'D330x390',
      orientation: 'portrait',
      marginTop: 12,
      marginBottom: 12,
      marginLeft: 12,
      marginRight: 12,
      gutterX: 2.0,
      gutterY: 2.0,
      stickerUnit: 'single',
      stickerShape: 'pdfContour',
      stickerLayout: 'nesting',
      multiShapeTrueNest: true,
      pontType: 'graphtecType2',
      machineProfileId: 'graphtec_arms_t2',
    },
    bleedPolicy: 'strict',
    fillSpareSlots: true,
    pipelineCache: createStickerPipelineCache(),
  });

  assert.equal(plan.supported, true, `Expected plan.supported=true, got ${JSON.stringify(plan.unsupportedReasons)}`);
  assert.ok(plan.multiShapeNestMeta?.active, 'Expected multiShapeNestMeta.active === true');
  assert.equal(plan.multiShapeNestMeta.sheetCount, 1);
  assert.ok(
    !plan.warnings.some((warning) => /BLEED overlap pair/i.test(warning)),
    'Strict True-Nest must keep bleed regions apart even when the configured CUT gap is small'
  );
  assert.ok(
    plan.multiShapeNestMeta.placedOnFirstSheet >= 26,
    `Expected >= 2 sets (26+ items) tucked onto 330x390 sheet, got ${plan.multiShapeNestMeta.placedOnFirstSheet}`
  );

  // Full atomic PRINT.pdf + CUT.pdf export & post-export Bézier geometry verification!
  const bundle = await exportV1StickerBatchBundle({
    v1PlanState: plan,
    baseName: 'Test_Mixed_Collage',
    verifyEachCutPage: true,
  });

  assert.ok(bundle.printPdfBytes.byteLength > 200);
  assert.equal(bundle.cutPageFiles.length, 1);
  assert.equal(bundle.finalCheck.productionReady, true);
  assert.equal(bundle.finalCheck.errors.length, 0);
  assert.equal(bundle.postExportVerification.status, 'PASS');
  assert.equal(bundle.cutPageFiles[0].placementCount, plan.multiShapeNestMeta.placedOnFirstSheet);

  const printDoc = await PDFDocument.load(bundle.printPdfBytes);
  const cutDoc = await PDFDocument.load(bundle.cutPageFiles[0].bytes);
  assert.equal(printDoc.getPageCount(), 1);
  assert.equal(cutDoc.getPageCount(), 1);
});

test('Repeat complete sets fills one sheet using equal quantities and strict bleed', async () => {
  const contoursMm = [
    makePolyContour([[0, 0], [45, 0], [45, 40], [0, 40]], 5, 5),
    makePolyContour([[0, 0], [36, 0], [36, 28], [0, 28]], 55, 8),
  ];
  const plan = await buildV1StickerTabPlan({
    v1Payload: {
      cleanArtworkBytes: TINY_PNG_BYTES,
      sourceSizeMm: { w: 100, h: 60 },
      contoursMm,
      bleedOffsetMm: 2,
    },
    config: {
      repeatCompleteSets: true,
      paperSizeKey: 'custom',
      customPaperWidth: 125,
      customPaperHeight: 155,
      marginTop: 5,
      marginRight: 5,
      marginBottom: 5,
      marginLeft: 5,
      gutterX: 1,
      gutterY: 1,
      stickerUnit: 'single',
      stickerShape: 'pdfContour',
      stickerLayout: 'optimal',
    },
    fillSpareSlots: true,
  });

  assert.equal(plan.supported, true, JSON.stringify(plan.unsupportedReasons));
  assert.equal(plan.summary.totalSheets, 1);
  assert.equal(plan.summary.geometryStatus, 'GEOMETRY_SAFE');
  assert.equal(plan.summary.cutGapXMm, 4.2);
  assert.ok(plan.completeSetFill.setsPerSheet > 1);
  assert.equal(
    plan.completeSetFill.setsPerSheet,
    Math.max(plan.completeSetFill.gridSets, plan.completeSetFill.stripSets || 0, plan.completeSetFill.nestingSets)
  );
  const [sheet] = plan.checkpoint.batchPlan.impositionPlan.sheets;
  const quantities = Object.values(Object.groupBy(sheet.placements, (p) => p.jobId)).map((group) => group.length);
  assert.deepEqual(quantities, Array(2).fill(plan.completeSetFill.setsPerSheet));
  assert.equal(plan.summary.spareQuantity, 0);
  const [preflight] = buildStickerSheetPreflight(plan);
  assert.equal(preflight.count, sheet.placements.length);
  assert.ok(preflight.cutGap.mm >= 4.15);
  assert.ok(preflight.bleedGap.mm > 0);
  assert.equal(preflight.overlapCount, 0);
  assert.match(preflight.cutGap.label, /^Tem #\d+ và #\d+$/);
  assert.ok(preflight.cutGap.focus.wMm > 0 && preflight.cutGap.focus.hMm > 0);
});

test('MSN-02 & MSN-04: Balanced Fill allocation & Web Worker PACK_MULTISHAPE_TRUENEST progress telemetry', async () => {
  const big = makePolyContour([[0, 0], [80, 0], [80, 80], [0, 80]]);
  const small = makePolyContour([[0, 0], [18, 0], [18, 18], [0, 18]]);

  const payload = {
    items: [
      { jobId: 'BIG', contourMm: big, targetSizeMm: { w: 80, h: 80 }, bleedOutsetMm: 1.0, quantity: 1, allowRotate: true },
      { jobId: 'SMALL', contourMm: small, targetSizeMm: { w: 18, h: 18 }, bleedOutsetMm: 1.0, quantity: 1, allowRotate: true },
    ],
    sheetWidthMm: 220,
    sheetHeightMm: 220,
    cutGapMm: 2.0,
    marginsMm: { top: 8, right: 8, bottom: 8, left: 8 },
    autoFillSheet: true,
    fillSpareSlots: true,
    allocationMode: 'balanced',
  };

  const messages = [];
  await processWorkerComputeMessage(
    { id: 77, task: PRINTKIT_WORKER_TASKS.PACK_MULTISHAPE_TRUENEST, payload },
    (msg) => messages.push(msg)
  );

  const progressMsgs = messages.filter((m) => m.type === 'progress');
  const resMsg = messages.find((m) => m.type === 'result');
  assert.ok(progressMsgs.length >= 2, 'Expected worker progress updates during evolution');
  assert.ok(resMsg?.result?.sheets?.length === 1);

  // In 'balanced' mode, SMALL (324 mm2) receives many spare copies to balance BIG (6400 mm2)
  const smallCount = resMsg.result.sheets[0].placements.filter((p) => p.jobId === 'SMALL').length;
  const bigCount = resMsg.result.sheets[0].placements.filter((p) => p.jobId === 'BIG').length;
  assert.ok(smallCount > bigCount * 2, `Expected balanced fill to add extra SMALL copies (${smallCount} vs ${bigCount})`);

  // Direct determinism check
  const direct = packMultiShapeTrueNest(payload);
  assert.deepEqual(resMsg.result.sheets[0].placements, direct.sheets[0].placements);
});

test('MSN-05: Deep narrow U-groove / spiky contours with valid outward bleed envelope pass post-export CUT.pdf check without false BLEED_INVALID', async () => {
  // Deep narrow U-groove (1.4mm gap < 2 * 1.5mm bleed) causes outward bleed to bridge across the groove -> bleedStatus='FAIL' (SUSTAINED_OVER), geometryValid=true
  const uGrooveShape = makePolyContour(
    [
      [0, 0],
      [20, 0],
      [20, 32],
      [21.4, 32],
      [21.4, 0],
      [42, 0],
      [42, 48],
      [0, 48],
    ],
    10,
    10
  );

  const plan = await buildV1StickerTabPlan({
    v1Payload: {
      cleanArtworkBytes: TINY_PNG_BYTES,
      sourceSizeMm: { w: 120, h: 120 },
      contoursMm: [uGrooveShape],
      bleedOffsetMm: 1.5,
      sourceFileName: 'Deep_UGroove_Sticker.png',
    },
    config: {
      paperSizeKey: 'D330x390',
      orientation: 'portrait',
      marginTop: 12,
      marginBottom: 12,
      marginLeft: 12,
      marginRight: 12,
      gutterX: 2.0,
      gutterY: 2.0,
      stickerUnit: 'single',
      stickerShape: 'pdfContour',
      stickerLayout: 'nesting',
      multiShapeTrueNest: true,
      pontType: 'graphtecType2',
      machineProfileId: 'graphtec_arms_t2',
    },
    bleedPolicy: 'strict',
    fillSpareSlots: false,
    pipelineCache: createStickerPipelineCache(),
  });

  assert.equal(plan.supported, true);
  assert.equal(plan.jobs[0].validation.geometryValidation.geometryValid, true);
  assert.equal(plan.jobs[0].validation.geometryValidation.bleedStatus, 'FAIL');

  const bundle = await exportV1StickerBatchBundle({
    v1PlanState: plan,
    baseName: 'Deep_UGroove_Sticker',
    verifyEachCutPage: true,
  });

  assert.equal(bundle.finalCheck.productionReady, true);
  assert.equal(bundle.postExportVerification.passed, true);
  assert.equal(bundle.postExportVerification.errors.length, 0);
  assert.ok(
    bundle.postExportVerification.warnings.some((w) => w.includes('BLEED_TOLERANCE_NOTE')),
    'Expected non-blocking BLEED_TOLERANCE_NOTE warning for bridged U-groove'
  );
});
