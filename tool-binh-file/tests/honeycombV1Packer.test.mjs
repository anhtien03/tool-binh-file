import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFArray, PDFRawStream, decodePDFRawStream } from 'pdf-lib';

import { packHoneycombV1 } from '../resources/js/engine/honeycombStickerPacker.js';
import {
  PRINTKIT_WORKER_TASKS,
  processWorkerComputeMessage,
} from '../resources/js/workers/printkitCompute.worker.js';
import {
  runHoneycombPackAsync,
  isComputeAbortError,
  getWorkerClientStats,
  cancelActiveComputeWorker,
} from '../resources/js/engine/workerComputeClient.js';
import {
  LAYER_SCHEMES,
  exportSopPrintAndCutPair,
} from '../resources/js/engine/layeredAiExporter.js';
import {
  buildRigidMatrixMm,
  isRigidMatrixMm,
} from '../resources/js/engine/batchImpositionAdapter.js';
import { validateTemplateContoursH2 } from '../resources/js/engine/productionPlanValidatorH2.js';
import {
  computeParametricMarkLayout,
  SAFE_ZONE_CORNER_STYLES,
} from '../resources/js/engine/parametricMarkGeometry.js';
import {
  getMarkQuietZoneRectsMm,
  MARK_COLOR_MODES,
} from '../resources/js/engine/machineCompatibilityProfiles.js';
import { validateCutVectorStream } from '../resources/js/engine/machineCompatibilityValidator.js';
import { verifyExportedCutPdfGeometry } from '../resources/js/engine/postExportGeometryVerifier.js';
import { createStickerPipelineCache } from '../resources/js/engine/stickerPipelineCache.js';
import {
  checkV1StickerConfigCompatibility,
  buildV1StickerTabPlan,
  exportV1StickerBatchBundle,
} from '../resources/js/engine/stickerTabV1Adapter.js';

const TINY_PNG_BYTES = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAACXBIWXMAAAsTAAALEwEAmpwYAAAAFklEQVR4nGP8z8DAwMDAwMSABRgZGAARJgEB5vN28QAAAABJRU5ErkJggg==',
    'base64'
  )
);

// Minimal 2D canvas shim for Node.js SDF rasterization inside precisionBleedFromCut
function makeMockCanvas(initW = 0, initH = 0) {
  return {
    _w: initW,
    _h: initH,
    _data: new Uint8ClampedArray(initW * initH * 4),
    get width() {
      return this._w;
    },
    set width(v) {
      this._w = Math.max(0, v | 0);
      this._data = new Uint8ClampedArray(this._w * this._h * 4);
    },
    get height() {
      return this._h;
    },
    set height(v) {
      this._h = Math.max(0, v | 0);
      this._data = new Uint8ClampedArray(this._w * this._h * 4);
    },
    getContext() {
      const self = this;
      let pts = [];
      let cur = [0, 0];
      return {
        fillStyle: '#000',
        clearRect() {
          self._data.fill(0);
        },
        getImageData(x, y, w, h) {
          return { data: self._data, width: w, height: h };
        },
        beginPath() {
          pts = [];
        },
        moveTo(x, y) {
          cur = [x, y];
          pts.push(cur);
        },
        lineTo(x, y) {
          cur = [x, y];
          pts.push(cur);
        },
        bezierCurveTo(c1x, c1y, c2x, c2y, x, y) {
          const [p0x, p0y] = cur;
          for (let s = 1; s <= 12; s++) {
            const t = s / 12;
            const u = 1 - t;
            pts.push([
              u * u * u * p0x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x,
              u * u * u * p0y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * y,
            ]);
          }
          cur = [x, y];
        },
        closePath() {},
        fill() {
          const w = self._w;
          const h = self._h;
          const n = pts.length;
          if (n < 3) return;
          let minY = h;
          let maxY = 0;
          for (let i = 0; i < n; i++) {
            if (pts[i][1] < minY) minY = pts[i][1];
            if (pts[i][1] > maxY) maxY = pts[i][1];
          }
          const yStart = Math.max(0, Math.floor(minY));
          const yEnd = Math.min(h - 1, Math.ceil(maxY));
          for (let y = yStart; y <= yEnd; y++) {
            const py = y + 0.5;
            const xs = [];
            for (let i = 0, j = n - 1; i < n; j = i++) {
              const yi = pts[i][1];
              const yj = pts[j][1];
              if (yi > py !== yj > py) {
                xs.push(pts[j][0] + ((py - yj) / (yi - yj)) * (pts[i][0] - pts[j][0]));
              }
            }
            xs.sort((a, b) => a - b);
            for (let k = 0; k + 1 < xs.length; k += 2) {
              const x0 = Math.max(0, Math.ceil(xs[k] - 0.5));
              const x1 = Math.min(w - 1, Math.floor(xs[k + 1] - 0.5));
              for (let x = x0; x <= x1; x++) {
                self._data[(y * w + x) * 4 + 3] = 255;
              }
            }
          }
        },
      };
    },
  };
}

if (!globalThis.document) {
  globalThis.document = { createElement: (tag) => (tag === 'canvas' ? makeMockCanvas(0, 0) : {}) };
}

/**
 * Build a true 4-arc cubic Bézier circle contour centered at `(cx, cy)` with radius `r`.
 * Uses exact kappa `k = (4/3) * (sqrt(2) - 1)` for 90° circular quadrants.
 */
function makeFourArcBezierCircle(cx, cy, r) {
  const k = (4 / 3) * (Math.SQRT2 - 1);
  const kr = k * r;
  const beziersMm = [
    { type: 'M', to: [cx, cy - r] },
    { type: 'C', c1: [cx + kr, cy - r], c2: [cx + r, cy - kr], to: [cx + r, cy] },
    { type: 'C', c1: [cx + r, cy + kr], c2: [cx + kr, cy + r], to: [cx, cy + r] },
    { type: 'C', c1: [cx - kr, cy + r], c2: [cx - r, cy + kr], to: [cx - r, cy] },
    { type: 'C', c1: [cx - r, cy - kr], c2: [cx - kr, cy - r], to: [cx, cy - r] },
  ];

  const poly = [];
  let cur = [cx, cy - r];
  for (const cmd of beziersMm) {
    if (cmd.type === 'M') {
      cur = cmd.to;
      poly.push([cur[0], cur[1]]);
    } else if (cmd.type === 'C') {
      for (let s = 1; s <= 12; s++) {
        const t = s / 12;
        const u = 1 - t;
        poly.push([
          u * u * u * cur[0] + 3 * u * u * t * cmd.c1[0] + 3 * u * t * t * cmd.c2[0] + t * t * t * cmd.to[0],
          u * u * u * cur[1] + 3 * u * u * t * cmd.c1[1] + 3 * u * t * t * cmd.c2[1] + t * t * t * cmd.to[1],
        ]);
      }
      cur = cmd.to;
    }
  }
  poly.pop(); // remove duplicate closing vertex
  poly.closed = true;
  poly.beziersMm = beziersMm;
  return poly;
}

/**
 * Build an upright isosceles triangle contour (with smooth cubic Bézier edges) inside `[0..w] × [0..h]`
 * plus an analytic outset bleed triangle contour for testing 0°/180° alternating row flips.
 */
function makeTriangleBezierContour(w, h, outsetMm = 0) {
  const b = outsetMm;
  const top = [w * 0.5, -b * 1.4];
  const br = [w + b * 1.2, h + b];
  const bl = [-b * 1.2, h + b];
  const seg = (p0, p1) => ({
    type: 'C',
    c1: [p0[0] + (p1[0] - p0[0]) / 3, p0[1] + (p1[1] - p0[1]) / 3],
    c2: [p0[0] + ((p1[0] - p0[0]) * 2) / 3, p0[1] + ((p1[1] - p0[1]) * 2) / 3],
    to: [p1[0], p1[1]],
  });
  const beziersMm = [{ type: 'M', to: top }, seg(top, br), seg(br, bl), seg(bl, top)];
  const poly = [top, br, bl];
  poly.closed = true;
  poly.beziersMm = beziersMm;
  return poly;
}

test('HC-01: packHoneycombV1 packs Ø40 mm 4-arc cubic Bézier circle (cutGap=2.0, bleed=1.5) on 320×360 Avitech 10mm notch_90 with gainCount >= 5, rowPitchMm ≈ 36.4 mm, and 0 H.2 CUT_COLLISION / BLEED_CUT_INTRUSION', () => {
  const sheetWidthMm = 320;
  const sheetHeightMm = 360;
  const diamMm = 40;
  const radiusMm = diamMm / 2;
  const cutGapMm = 2.0;
  const bleedOutsetMm = 1.5;

  const cutCircle = makeFourArcBezierCircle(radiusMm, radiusMm, radiusMm);
  const bleedCircle = makeFourArcBezierCircle(radiusMm, radiusMm, radiusMm + bleedOutsetMm);

  const paramLayout = computeParametricMarkLayout({
    sheetWidthMm,
    sheetHeightMm,
    profileId: 'sheet_l_inward',
    pontType: 'graphtec',
    markInsetMm: 10,
    markSizeMm: 5,
    strokeMm: 0.4,
    quietZoneMm: 4,
    cornerStyle: SAFE_ZONE_CORNER_STYLES.NOTCH_90,
    orientationDotsCount: 2,
    orientationDotStyle: 'dash',
  });
  const quietZoneRectsMm = getMarkQuietZoneRectsMm({
    sheetWidthMm,
    sheetHeightMm,
    markInsetMm: 10,
    markSizeMm: 5,
    quietZoneMm: 4,
  });

  const hcRes = packHoneycombV1({
    contourMm: cutCircle,
    bleedContourMm: bleedCircle,
    targetSizeMm: { w: diamMm, h: diamMm },
    sheetWidthMm,
    sheetHeightMm,
    cutGapMm,
    bleedOutsetMm,
    safePolygonMm: paramLayout.safePolygonMm,
    marginsMm: { top: 6, right: 6, bottom: 6, left: 6 },
    quietZoneRectsMm,
    allowSameJobBleedOverlap: true,
  });

  assert.ok(
    hcRes.gainCount >= 5,
    `Expected gainCount >= 5 on Ø40mm circle (320×360 notch_90), got count=${hcRes.count}, baseline=${hcRes.baselineGridCount}, gain=${hcRes.gainCount}`
  );
  assert.ok(hcRes.gainPercent >= 9.0, `Expected positive gainPercent, got ${hcRes.gainPercent}%`);
  assert.ok(
    Math.abs(hcRes.rowPitchMm - 36.4) <= 0.4,
    `Expected hexagonal rowPitchMm ≈ 36.4 mm (vs 42.0 mm uniform grid), got ${hcRes.rowPitchMm} mm`
  );
  assert.ok(
    Math.abs(hcRes.colPitchMm - 42.1) <= 0.4,
    `Expected colPitchMm ≈ 42.1 mm, got ${hcRes.colPitchMm} mm`
  );
  assert.ok(
    hcRes.minCurveClearanceMm >= cutGapMm,
    `Expected minCurveClearanceMm >= ${cutGapMm}, got ${hcRes.minCurveClearanceMm}`
  );

  // Verify every placement uses a pure rigid transform (det = +1, zero scale/shear)
  const h2Placements = hcRes.placements.map((p, idx) => {
    const rigidMatrixMm = buildRigidMatrixMm(p.xMm, p.yMm, diamMm, diamMm, p.rotationDeg);
    assert.equal(isRigidMatrixMm(rigidMatrixMm), true, `Placement #${idx} must have det=+1 rigid matrix`);
    return {
      placementId: `PL-HC-${idx + 1}`,
      jobId: 'JOB-CIRCLE-40',
      xMm: p.xMm,
      yMm: p.yMm,
      rotationDeg: p.rotationDeg,
      targetSizeMm: { w: diamMm, h: diamMm },
      rigidMatrixMm,
    };
  });

  const jobMap = new Map([
    [
      'JOB-CIRCLE-40',
      {
        jobId: 'JOB-CIRCLE-40',
        productionGeometry: {
          cutTargetMm: cutCircle,
          bleedTargetMm: bleedCircle,
        },
      },
    ],
  ]);

  const h2Report = validateTemplateContoursH2({
    templateId: 'TPL-HONEYCOMB-1',
    sheet: {
      widthMm: sheetWidthMm,
      heightMm: sheetHeightMm,
      placements: h2Placements,
    },
    jobMap,
    cutGapMm,
    bleedPolicy: hcRes.requiresBleedOverlap ? 'allow_overlap' : 'strict',
    bleedOverlapConfirmed: Boolean(hcRes.requiresBleedOverlap),
    bleedOverlapJustification: 'Same-SKU circular honeycomb layout',
  });

  const cutCollisions = h2Report.errors.filter(
    (e) => e.code === 'CUT_COLLISION' || e.code === 'CUT_GAP_VIOLATION'
  );
  const bleedIntrusions = h2Report.errors.filter((e) => e.code === 'BLEED_INTRUDES_NEIGHBOR_CUT');
  assert.equal(cutCollisions.length, 0, `Expected 0 CUT_COLLISION, got ${JSON.stringify(cutCollisions)}`);
  assert.equal(bleedIntrusions.length, 0, `Expected 0 BLEED_CUT_INTRUSION, got ${JSON.stringify(bleedIntrusions)}`);
  assert.equal(h2Report.valid, true, `Expected H.2 contour validation PASS, got ${JSON.stringify(h2Report.errors)}`);
});

test('HC-02: packHoneycombV1 unlocks 0°/180° alternating row flip for triangles and prevents BLEED-into-CUT intrusion when bleedOutset > cutGap', () => {
  // 1. Triangle 42 × 42 mm on 320 × 360 mm -> 0°/180° flip nests apices into gaps for massive yield gain
  const triW = 42;
  const triH = 42;
  const triCut = makeTriangleBezierContour(triW, triH, 0);
  const triBleed = makeTriangleBezierContour(triW, triH, 1.0);

  const triRes = packHoneycombV1({
    contourMm: triCut,
    bleedContourMm: triBleed,
    targetSizeMm: { w: triW, h: triH },
    sheetWidthMm: 320,
    sheetHeightMm: 360,
    cutGapMm: 2.0,
    bleedOutsetMm: 1.0,
    marginsMm: { top: 10, right: 10, bottom: 10, left: 10 },
  });

  assert.ok(
    triRes.gainCount >= 12,
    `Expected triangle 0°/180° honeycomb to gain >= 12 items over uniform grid, got count=${triRes.count} vs baseline=${triRes.baselineGridCount}`
  );
  assert.ok(
    triRes.placements.some((p) => p.rotationDeg === 180 || p.rotationDeg === 270),
    'Expected alternating 180°/270° flipped items for triangular contour'
  );

  // 2. Wide bleed (2.4 mm > cutGap 2.0 mm) on Ø40 mm circle: must auto-detect requiresBleedOverlap & keep 0 BLEED-into-CUT intrusion
  const wideBleed = 2.4;
  const cut40 = makeFourArcBezierCircle(20, 20, 20);
  const bleed40Wide = makeFourArcBezierCircle(20, 20, 20 + wideBleed);
  const wideRes = packHoneycombV1({
    contourMm: cut40,
    bleedContourMm: bleed40Wide,
    targetSizeMm: { w: 40, h: 40 },
    sheetWidthMm: 320,
    sheetHeightMm: 360,
    cutGapMm: 2.0,
    bleedOutsetMm: wideBleed,
    marginsMm: { top: 10, right: 10, bottom: 10, left: 10 },
    allowSameJobBleedOverlap: true,
  });

  assert.equal(wideRes.requiresBleedOverlap, true, 'Expected requiresBleedOverlap === true when 2 * bleed > cutGap');
  const widePlacements = wideRes.placements.map((p, idx) => ({
    placementId: `PL-WIDE-${idx + 1}`,
    jobId: 'JOB-WIDE',
    xMm: p.xMm,
    yMm: p.yMm,
    rotationDeg: p.rotationDeg,
    targetSizeMm: { w: 40, h: 40 },
    rigidMatrixMm: buildRigidMatrixMm(p.xMm, p.yMm, 40, 40, p.rotationDeg),
  }));
  const wideH2 = validateTemplateContoursH2({
    templateId: 'TPL-HONEYCOMB-WIDE',
    sheet: { widthMm: 320, heightMm: 360, placements: widePlacements },
    jobMap: new Map([
      ['JOB-WIDE', { jobId: 'JOB-WIDE', productionGeometry: { cutTargetMm: cut40, bleedTargetMm: bleed40Wide } }],
    ]),
    cutGapMm: 2.0,
    bleedPolicy: 'allow_overlap',
    bleedOverlapConfirmed: true,
    bleedOverlapJustification: 'Same-SKU wide-bleed circle',
  });
  assert.equal(wideH2.valid, true, `Expected wide-bleed H.2 validation PASS, got ${JSON.stringify(wideH2.errors)}`);
  assert.equal(wideH2.bleedIntrusionCount, 0);
});

test('HC-03: End-to-end stickerLayout="honeycomb" passes checkV1StickerConfigCompatibility, buildV1StickerTabPlan, exportV1StickerBatchBundle (PRINT.pdf + CUT.pdf), and verifyExportedCutPdfGeometry', async () => {
  // 1. All 4 layouts ('grid', 'optimal', 'honeycomb', 'nesting') are 100% supported in V1
  for (const layout of ['grid', 'optimal', 'honeycomb', 'nesting']) {
    const compat = checkV1StickerConfigCompatibility({
      stickerLayout: layout,
      stickerShape: 'pdfContour',
      clusterSplit: 'none',
      stickerTrimMarks: 'none',
      pontType: 'graphtec',
    });
    assert.equal(compat.supported, true, `Expected stickerLayout="${layout}" to be 100% supported in V1`);
    assert.equal(compat.unsupportedReasons.length, 0);
  }

  // 2. Build Ø40 mm 4-arc cubic Bézier circle with 4mm page padding (48 × 48 mm source page)
  const pad = 4;
  const r = 20;
  const circleContour = makeFourArcBezierCircle(pad + r, pad + r, r);
  const v1Payload = {
    sourceFileName: 'Tem_Tron_40mm_Honeycomb.pdf',
    pages: [
      {
        pageNum: 1,
        cleanArtworkBytes: TINY_PNG_BYTES,
        sourceSizeMm: { w: 40 + pad * 2, h: 40 + pad * 2 },
        contoursMm: [circleContour],
        bleedOffsetMm: 1.5,
        contourProvenance: { badge: 'PDF VECTOR — ORIGINAL' },
      },
    ],
  };

  const baseConfig = {
    paperSizeKey: 'D320x360',
    orientation: 'portrait',
    marginTop: 6,
    marginBottom: 6,
    marginLeft: 6,
    marginRight: 6,
    gutterX: 2.0,
    gutterY: 2.0,
    stickerShape: 'pdfContour',
    stickerUnit: 'single',
    pontType: 'graphtec',
    machineProfileId: 'sheet_l_inward',
    pontMarginMm: 10,
    pontSizeMm: 5,
    markStrokeMm: 0.4,
    orientationDotsCount: 2,
    orientationDotStyle: 'dash',
    requireSpotCutContour: true,
    showSlugLine: true,
  };

  const cache = createStickerPipelineCache();
  const optimalGridPlan = await buildV1StickerTabPlan({
    v1Payload,
    config: { ...baseConfig, stickerLayout: 'optimal' },
    bleedPolicy: 'allow_overlap',
    bleedOverlapConfirmed: true,
    bleedOverlapJustification: 'Baseline grid comparison',
    quantityByPage: { 1: 120 },
    pipelineCache: cache,
  });

  // Note: hcPlan omits bleedPolicy ('strict' default) to ALSO prove auto-promotion to 'allow_overlap'!
  const hcPlan = await buildV1StickerTabPlan({
    v1Payload,
    config: { ...baseConfig, stickerLayout: 'honeycomb' },
    quantityByPage: { 1: 120 },
    pipelineCache: cache,
  });

  assert.equal(hcPlan.supported, true, `Expected honeycomb plan supported, got ${JSON.stringify(hcPlan.unsupportedReasons)}`);
  assert.ok(hcPlan.honeycombMeta?.active, 'Expected hcPlan.honeycombMeta.active === true');
  assert.equal(hcPlan.uiParams.sheetTemplates[0].templateId, 'TPL-HONEYCOMB-1');
  assert.ok(
    hcPlan.honeycombMeta.gainCount >= 5,
    `Expected honeycombMeta.gainCount >= 5, got ${JSON.stringify(hcPlan.honeycombMeta)}`
  );
  assert.ok(
    hcPlan.summary.stickersPerSheet > optimalGridPlan.summary.stickersPerSheet + 5,
    `Expected honeycomb (${hcPlan.summary.stickersPerSheet}/sheet) > optimal grid (${optimalGridPlan.summary.stickersPerSheet}/sheet)`
  );
  assert.ok(
    Math.abs(hcPlan.honeycombMeta.rowPitchMm - 36.4) <= 0.4,
    `Expected honeycombMeta.rowPitchMm ≈ 36.4 mm, got ${hcPlan.honeycombMeta.rowPitchMm}`
  );
  assert.ok(hcPlan.honeycombMeta.minCurveClearanceMm >= 2.0);
  assert.equal(hcPlan.machineReport.status, 'PASS');

  // 3. Export PRINT.pdf + CUT.pdf bundle and verify geometry & Spot CutContour 100% PASS
  const bundle = await exportV1StickerBatchBundle({
    v1PlanState: hcPlan,
    baseName: 'Tem_Tron_40mm_Honeycomb',
    verifyEachCutPage: true,
  });

  assert.ok(['PASS', 'WARNING'].includes(bundle.finalCheck.status));
  assert.equal(bundle.finalCheck.productionReady, true);
  assert.equal(bundle.postExportVerification.status, 'PASS');
  assert.equal(bundle.cutPageFiles.length, 1);
  assert.equal(bundle.cutPageFiles[0].placementCount, hcPlan.honeycombMeta.count);
  assert.equal(bundle.cutPageFiles[0].verification.status, 'PASS');

  const printDoc = await PDFDocument.load(bundle.printPdfBytes);
  assert.equal(printDoc.getPageCount(), 1);

  const directVerify = await verifyExportedCutPdfGeometry({
    cutPdfBytes: bundle.cutPageFiles[0].bytes,
    impositionPlan: hcPlan.checkpoint.batchPlan.impositionPlan,
    jobs: hcPlan.jobs,
  });
  assert.equal(directVerify.status, 'PASS');
  assert.equal(directVerify.metrics.exportedContours, hcPlan.honeycombMeta.count);
  assert.equal(directVerify.metrics.segmentMismatches, 0);
  assert.equal(directVerify.metrics.newKinksCount, 0);

  const vecCheck = await validateCutVectorStream(bundle.cutPageFiles[0].bytes, {
    requireSpotCutContour: true,
    expectedContourCount: hcPlan.honeycombMeta.count,
  });
  assert.equal(vecCheck.ok, true, `Vector check failed: ${JSON.stringify(vecCheck.issues)}`);
  assert.equal(vecCheck.hasSpotCutContour, true);
});

test('HC-04: Multi-SKU batch with stickerLayout="honeycomb" gracefully falls back to smart cluster grid with friendly Vietnamese warning', async () => {
  const c1 = makeFourArcBezierCircle(25, 25, 20);
  const c2 = makeFourArcBezierCircle(30, 30, 25);

  const plan = await buildV1StickerTabPlan({
    v1Payload: {
      sourceFileName: 'multi_sku_honeycomb.pdf',
      pages: [
        {
          pageNum: 1,
          cleanArtworkBytes: TINY_PNG_BYTES,
          sourceSizeMm: { w: 50, h: 50 },
          contoursMm: [c1],
          bleedOffsetMm: 1.5,
        },
        {
          pageNum: 2,
          cleanArtworkBytes: TINY_PNG_BYTES,
          sourceSizeMm: { w: 60, h: 60 },
          contoursMm: [c2],
          bleedOffsetMm: 1.5,
        },
      ],
    },
    config: {
      paperSizeKey: 'D320x360',
      orientation: 'portrait',
      marginTop: 10,
      marginBottom: 10,
      marginLeft: 10,
      marginRight: 10,
      gutterX: 3,
      gutterY: 3,
      stickerLayout: 'honeycomb',
      pontType: 'graphtec',
    },
    quantityByPage: { 1: 20, 2: 20 },
    pipelineCache: createStickerPipelineCache(),
  });

  assert.equal(plan.supported, true);
  assert.equal(plan.honeycombMeta, null);
  assert.ok(
    plan.warnings.some((w) => w.includes('Tổ Ong') && w.includes('nhiều mẫu')),
    `Expected friendly multi-SKU honeycomb warning in ${JSON.stringify(plan.warnings)}`
  );
});

/**
 * Build a T-hanger freeform cubic Bézier contour for testing True-Shape Interlock (`nesting`)
 * alongside Honeycomb (`honeycomb`) under exact order-quantity & 1-dao guard scenarios.
 */
function makeCompactLBracketContour(pad = 4) {
  // 90 × 90 mm L-shaped sticker that interlocks 0°/180° cleanly on 320 × 360 mm
  const x0 = pad;
  const y0 = pad;
  const pts = [
    [x0, y0],
    [x0 + 34, y0],
    [x0 + 34, y0 + 56],
    [x0 + 90, y0 + 56],
    [x0 + 90, y0 + 90],
    [x0, y0 + 90],
  ];
  const seg = (a, b) => ({
    type: 'C',
    c1: [a[0] + (b[0] - a[0]) / 3, a[1] + (b[1] - a[1]) / 3],
    c2: [a[0] + ((b[0] - a[0]) * 2) / 3, a[1] + ((b[1] - a[1]) * 2) / 3],
    to: [b[0], b[1]],
  });
  const beziersMm = [{ type: 'M', to: pts[0] }];
  for (let i = 0; i < pts.length; i++) {
    beziersMm.push(seg(pts[i], pts[(i + 1) % pts.length]));
  }
  const poly = pts.map(([x, y]) => [x, y]);
  poly.closed = true;
  poly.beziersMm = beziersMm;
  return {
    contour: poly,
    sourceSizeMm: { w: 90 + pad * 2, h: 90 + pad * 2 },
  };
}

function decodePdfStreamObj(ctx, refOrStream) {
  const obj = ctx.lookup(refOrStream);
  if (!(obj instanceof PDFRawStream)) return '';
  try {
    return Buffer.from(decodePDFRawStream(obj).decode()).toString('latin1');
  } catch {
    return Buffer.from(obj.contents).toString('latin1');
  }
}

function decodeAllPageStreams(doc, page) {
  const contents = page.node.get(PDFName.of('Contents'));
  if (!contents) return '';
  const resolved = doc.context.lookup(contents);
  if (resolved instanceof PDFArray) {
    let out = '';
    for (let i = 0; i < resolved.size(); i++) {
      out += '\n' + decodePdfStreamObj(doc.context, resolved.get(i));
    }
    return out;
  }
  return decodePdfStreamObj(doc.context, contents);
}

test('HC-05: AUDIT #1 — Exact order quantity (quantity=100 fillSpareSlots true vs false, quantity=25 partial sheet, and no-quantity fill-sheet) works with 0 H.1/H.2 errors in BOTH honeycomb and nesting', async () => {
  // Ø40 mm circle on D320x360 with 10mm margins holds EXACTLY 60 stickers per full honeycomb sheet!
  const pad = 4;
  const r = 20;
  const circleContour = makeFourArcBezierCircle(pad + r, pad + r, r);
  const hcPayload = {
    sourceFileName: 'Order_60PerSheet_Honeycomb.pdf',
    pages: [
      {
        pageNum: 1,
        cleanArtworkBytes: TINY_PNG_BYTES,
        sourceSizeMm: { w: 40 + pad * 2, h: 40 + pad * 2 },
        contoursMm: [circleContour],
        bleedOffsetMm: 1.5,
        contourProvenance: { badge: 'PDF VECTOR — ORIGINAL' },
      },
    ],
  };

  const hcBaseCfg = {
    paperSizeKey: 'D320x360',
    orientation: 'portrait',
    marginTop: 10,
    marginBottom: 10,
    marginLeft: 10,
    marginRight: 10,
    gutterX: 2.0,
    gutterY: 2.0,
    stickerShape: 'pdfContour',
    stickerUnit: 'single',
    stickerLayout: 'honeycomb',
    pontType: 'graphtec',
    machineProfileId: 'sheet_l_inward',
    pontMarginMm: 10,
    pontSizeMm: 5,
    markStrokeMm: 0.4,
    requireSpotCutContour: true,
    showSlugLine: true,
  };

  const cache = createStickerPipelineCache();

  // 1A. No explicit quantityByPage (fill-sheet mode × runCount = 2): 60 × 2 = 120 produced, 0 fake spare overrun
  const hcFillMode = await buildV1StickerTabPlan({
    v1Payload: hcPayload,
    config: hcBaseCfg,
    runCount: 2,
    fillSpareSlots: false,
    pipelineCache: cache,
  });
  assert.equal(hcFillMode.supported, true);
  assert.equal(hcFillMode.honeycombMeta.fullSheetCapacity, 60, 'Expected exact 60 stickers/sheet capacity');
  assert.equal(hcFillMode.uiParams.sheetTemplates.length, 1);
  assert.equal(hcFillMode.uiParams.sheetTemplates[0].runCount, 2);
  assert.equal(hcFillMode.summary.producedQuantity, 120);
  assert.equal(hcFillMode.summary.requestedQuantity, 120);
  assert.equal(hcFillMode.summary.spareQuantity, 0);
  assert.equal(
    hcFillMode.previewPlan.jobChecks.some((c) => c.id === 'high_spare_overrun'),
    false,
    'Fill-sheet mode without explicit quantity must NOT trigger fake high_spare_overrun'
  );

  // 1B. Explicit quantityByPage = { 1: 100 } + fillSpareSlots: true -> 2 runs of 60 = 120 produced, requestedTotal = 100, spareStickers = 20
  const hcSpareTrue = await buildV1StickerTabPlan({
    v1Payload: hcPayload,
    config: hcBaseCfg,
    quantityByPage: { 1: 100 },
    fillSpareSlots: true,
    pipelineCache: cache,
  });
  assert.equal(hcSpareTrue.supported, true);
  assert.equal(hcSpareTrue.uiParams.sheetTemplates.length, 1);
  assert.equal(hcSpareTrue.uiParams.sheetTemplates[0].runCount, 2);
  assert.equal(hcSpareTrue.wasteMetrics.requestedTotal, 100);
  assert.equal(hcSpareTrue.wasteMetrics.producedTotal, 120);
  assert.equal(hcSpareTrue.wasteMetrics.spareStickers, 20);
  assert.equal(hcSpareTrue.yieldSummary.requestedTotal, 100);
  assert.equal(hcSpareTrue.yieldSummary.producedTotal, 120);
  assert.equal(hcSpareTrue.yieldSummary.spareStickers, 20);
  assert.equal(hcSpareTrue.yieldSummary.readout, 'Đặt 100 → In 120 (+20 nhãn dự phòng)');

  const bundleSpareTrue = await exportV1StickerBatchBundle({
    v1PlanState: hcSpareTrue,
    baseName: 'HC_100_SpareTrue',
    verifyEachCutPage: true,
  });
  assert.equal(bundleSpareTrue.finalCheck.productionReady, true);
  assert.equal(bundleSpareTrue.postExportVerification.status, 'PASS');
  assert.equal(bundleSpareTrue.cutPageFiles.length, 1);
  assert.equal(bundleSpareTrue.cutPageFiles[0].placementCount, 60);

  // 1C. Explicit quantityByPage = { 1: 100 } + fillSpareSlots: false -> TPL-1 (runCount 1, 60 items) + TPL-2 (runCount 1, 40 items) = EXACT 100 produced (0 spare!)
  const hcExact100 = await buildV1StickerTabPlan({
    v1Payload: hcPayload,
    config: hcBaseCfg,
    quantityByPage: { 1: 100 },
    fillSpareSlots: false,
    pipelineCache: cache,
  });
  assert.equal(hcExact100.supported, true);
  assert.equal(hcExact100.uiParams.sheetTemplates.length, 2, 'Expected 2 templates: full 60 + partial 40');
  assert.equal(hcExact100.uiParams.sheetTemplates[0].templateId, 'TPL-HONEYCOMB-1');
  assert.equal(hcExact100.uiParams.sheetTemplates[0].runCount, 1);
  assert.equal(hcExact100.uiParams.sheetTemplates[0].items[0].copiesPerRun, 60);
  assert.equal(hcExact100.uiParams.sheetTemplates[1].templateId, 'TPL-HONEYCOMB-2');
  assert.equal(hcExact100.uiParams.sheetTemplates[1].runCount, 1);
  assert.equal(hcExact100.uiParams.sheetTemplates[1].items[0].copiesPerRun, 40);
  assert.equal(hcExact100.wasteMetrics.requestedTotal, 100);
  assert.equal(hcExact100.wasteMetrics.producedTotal, 100);
  assert.equal(hcExact100.wasteMetrics.spareStickers, 0);
  assert.equal(hcExact100.yieldSummary.readout, 'Đặt 100 → In 100 (vừa đủ)');
  assert.equal(hcExact100.summary.physicalSheets, 2);
  assert.equal(hcExact100.summary.producedQuantity, 100);
  assert.equal(hcExact100.summary.spareQuantity, 0);

  const bundleExact100 = await exportV1StickerBatchBundle({
    v1PlanState: hcExact100,
    baseName: 'HC_100_Exact',
    verifyEachCutPage: true,
  });
  assert.equal(bundleExact100.finalCheck.productionReady, true);
  assert.equal(bundleExact100.postExportVerification.status, 'PASS');
  assert.equal(bundleExact100.cutPageFiles.length, 2);
  assert.equal(bundleExact100.cutPageFiles[0].placementCount, 60);
  assert.equal(bundleExact100.cutPageFiles[1].placementCount, 40);
  const printDoc100 = await PDFDocument.load(bundleExact100.printPdfBytes);
  assert.equal(printDoc100.getPageCount(), 2);

  // 1D. Explicit quantityByPage = { 1: 25 } (< 60 capacity) + fillSpareSlots: false -> 1 template with ONLY 25 placements (0 spare!)
  const hcPartial25 = await buildV1StickerTabPlan({
    v1Payload: hcPayload,
    config: hcBaseCfg,
    quantityByPage: { 1: 25 },
    fillSpareSlots: false,
    pipelineCache: cache,
  });
  assert.equal(hcPartial25.supported, true);
  assert.equal(hcPartial25.uiParams.sheetTemplates.length, 1);
  assert.equal(hcPartial25.uiParams.sheetTemplates[0].runCount, 1);
  assert.equal(hcPartial25.uiParams.sheetTemplates[0].items[0].copiesPerRun, 25);
  assert.equal(hcPartial25.previewPlan.sheets[0].placements.length, 25);
  assert.equal(hcPartial25.wasteMetrics.requestedTotal, 25);
  assert.equal(hcPartial25.wasteMetrics.producedTotal, 25);
  assert.equal(hcPartial25.wasteMetrics.spareStickers, 0);
  assert.equal(hcPartial25.yieldSummary.readout, 'Đặt 25 → In 25 (vừa đủ)');
  // Verify top-to-bottom row ordering on the 25 partial placements
  const ys25 = hcPartial25.previewPlan.sheets[0].placements.map((p) => p.y);
  for (let i = 1; i < ys25.length; i++) {
    assert.ok(ys25[i] >= ys25[i - 1] - 0.3, `Expected top-to-bottom placement order at idx ${i}`);
  }
  const bundlePartial25 = await exportV1StickerBatchBundle({
    v1PlanState: hcPartial25,
    baseName: 'HC_25_Partial',
    verifyEachCutPage: true,
  });
  assert.equal(bundlePartial25.finalCheck.productionReady, true);
  assert.equal(bundlePartial25.cutPageFiles.length, 1);
  assert.equal(bundlePartial25.cutPageFiles[0].placementCount, 25);

  // 1E. Verify the exact same 3 cases for stickerLayout = 'nesting' (True-Shape Interlock)
  const lShape = makeCompactLBracketContour(4);
  const nestPayload = {
    sourceFileName: 'Order_Nesting_LBracket.pdf',
    pages: [
      {
        pageNum: 1,
        cleanArtworkBytes: TINY_PNG_BYTES,
        sourceSizeMm: lShape.sourceSizeMm,
        contoursMm: [lShape.contour],
        bleedOffsetMm: 1.0,
        contourProvenance: { badge: 'PDF VECTOR — ORIGINAL' },
      },
    ],
  };
  const nestCfg = { ...hcBaseCfg, stickerLayout: 'nesting' };
  const nestCache = createStickerPipelineCache();

  const nestFull = await buildV1StickerTabPlan({
    v1Payload: nestPayload,
    config: nestCfg,
    runCount: 2,
    fillSpareSlots: false,
    pipelineCache: nestCache,
  });
  assert.equal(nestFull.supported, true);
  const nestCap = nestFull.trueShapeInterlockMeta.fullSheetCapacity;
  assert.ok(nestCap >= 6, `Expected L-bracket nesting capacity >= 6, got ${nestCap}`);
  assert.equal(nestFull.summary.producedQuantity, nestCap * 2);
  assert.equal(nestFull.summary.spareQuantity, 0);

  const targetNestQty = nestCap + 3; // 1 full sheet + 3 partial remainder
  const nestSpareTrue = await buildV1StickerTabPlan({
    v1Payload: nestPayload,
    config: nestCfg,
    quantityByPage: { 1: targetNestQty },
    fillSpareSlots: true,
    pipelineCache: nestCache,
  });
  assert.equal(nestSpareTrue.wasteMetrics.requestedTotal, targetNestQty);
  assert.equal(nestSpareTrue.wasteMetrics.producedTotal, nestCap * 2);
  assert.equal(nestSpareTrue.wasteMetrics.spareStickers, nestCap * 2 - targetNestQty);

  const nestExact = await buildV1StickerTabPlan({
    v1Payload: nestPayload,
    config: nestCfg,
    quantityByPage: { 1: targetNestQty },
    fillSpareSlots: false,
    pipelineCache: nestCache,
  });
  assert.equal(nestExact.uiParams.sheetTemplates.length, 2);
  assert.equal(nestExact.uiParams.sheetTemplates[0].items[0].copiesPerRun, nestCap);
  assert.equal(nestExact.uiParams.sheetTemplates[1].items[0].copiesPerRun, 3);
  assert.equal(nestExact.wasteMetrics.requestedTotal, targetNestQty);
  assert.equal(nestExact.wasteMetrics.producedTotal, targetNestQty);
  assert.equal(nestExact.wasteMetrics.spareStickers, 0);

  const nestPartial3 = await buildV1StickerTabPlan({
    v1Payload: nestPayload,
    config: nestCfg,
    quantityByPage: { 1: 3 },
    fillSpareSlots: false,
    pipelineCache: nestCache,
  });
  assert.equal(nestPartial3.uiParams.sheetTemplates.length, 1);
  assert.equal(nestPartial3.uiParams.sheetTemplates[0].items[0].copiesPerRun, 3);
  assert.equal(nestPartial3.wasteMetrics.producedTotal, 3);
  assert.equal(nestPartial3.wasteMetrics.spareStickers, 0);

  const nestBundle = await exportV1StickerBatchBundle({
    v1PlanState: nestExact,
    baseName: 'Nest_Exact_MultiTpl',
    verifyEachCutPage: true,
  });
  assert.equal(nestBundle.finalCheck.productionReady, true);
  assert.equal(nestBundle.cutPageFiles.length, 2);
  assert.equal(nestBundle.cutPageFiles[0].placementCount, nestCap);
  assert.equal(nestBundle.cutPageFiles[1].placementCount, 3);
});

test('HC-06: AUDIT #2 — High-density Ø15 mm (500+ stickers on 330×480 mm) packs & validates H.2 in < 150ms + Web Worker PACK_HONEYCOMB_V1 & AbortController instant termination', async () => {
  const diamMm = 15;
  const r = diamMm / 2;
  const cutGapMm = 2.0;
  const bleedOutsetMm = 0.8;
  const sheetWidthMm = 330;
  const sheetHeightMm = 480;

  const cut15 = makeFourArcBezierCircle(r, r, r);
  const bleed15 = makeFourArcBezierCircle(r, r, r + bleedOutsetMm);

  // Warm V8 JIT once on a tiny 60×60 sheet before timing the 500+ sticker benchmark
  packHoneycombV1({
    contourMm: cut15,
    bleedContourMm: bleed15,
    targetSizeMm: { w: diamMm, h: diamMm },
    sheetWidthMm: 60,
    sheetHeightMm: 60,
    cutGapMm,
    bleedOutsetMm,
  });

  const t0 = performance.now();
  const hdRes = packHoneycombV1({
    contourMm: cut15,
    bleedContourMm: bleed15,
    targetSizeMm: { w: diamMm, h: diamMm },
    sheetWidthMm,
    sheetHeightMm,
    cutGapMm,
    bleedOutsetMm,
    marginsMm: { top: 6, right: 6, bottom: 6, left: 6 },
    allowSameJobBleedOverlap: true,
  });
  const t1 = performance.now();

  assert.ok(hdRes.count >= 500, `Expected >= 500 Ø15mm stickers on 330×480mm, got ${hdRes.count}`);
  assert.ok(
    hdRes.gainCount >= 50,
    `Expected >= 50 honeycomb gain over rectangular grid on Ø15mm, got ${hdRes.gainCount} (${hdRes.count} vs ${hdRes.baselineGridCount})`
  );
  assert.ok(hdRes.minCurveClearanceMm >= cutGapMm);

  const h2Placements = hdRes.placements.map((p, idx) => ({
    placementId: `PL-HD-${idx + 1}`,
    jobId: 'JOB-CIRCLE-15',
    xMm: p.xMm,
    yMm: p.yMm,
    rotationDeg: p.rotationDeg,
    targetSizeMm: { w: diamMm, h: diamMm },
    rigidMatrixMm: buildRigidMatrixMm(p.xMm, p.yMm, diamMm, diamMm, p.rotationDeg),
  }));

  const tH2Start = performance.now();
  const h2Report = validateTemplateContoursH2({
    templateId: 'TPL-HONEYCOMB-HD500',
    sheet: { widthMm: sheetWidthMm, heightMm: sheetHeightMm, placements: h2Placements },
    jobMap: new Map([
      [
        'JOB-CIRCLE-15',
        {
          jobId: 'JOB-CIRCLE-15',
          productionGeometry: { cutTargetMm: cut15, bleedTargetMm: bleed15 },
        },
      ],
    ]),
    cutGapMm,
    bleedPolicy: hdRes.requiresBleedOverlap ? 'allow_overlap' : 'strict',
    bleedOverlapConfirmed: Boolean(hdRes.requiresBleedOverlap),
    bleedOverlapJustification: 'High-density Ø15mm circular honeycomb',
    flatnessMm: 0.145,
  });
  const tH2End = performance.now();

  const packMs = t1 - t0;
  const h2Ms = tH2End - tH2Start;
  const totalMs = packMs + h2Ms;
  assert.equal(h2Report.valid, true, `Expected H.2 valid for ${hdRes.count} stickers, got ${JSON.stringify(h2Report.errors)}`);
  assert.ok(
    totalMs < 150,
    `Expected 500+ Ø15mm pack (${packMs.toFixed(1)}ms) + H.2 validate (${h2Ms.toFixed(1)}ms) < 150ms, got ${totalMs.toFixed(1)}ms`
  );

  // 2. Web Worker protocol test for PRINTKIT_WORKER_TASKS.PACK_HONEYCOMB_V1 & runHoneycombPackAsync
  assert.equal(PRINTKIT_WORKER_TASKS.PACK_HONEYCOMB_V1, 'PACK_HONEYCOMB_V1');
  const progressEvents = [];
  const asyncWorkerFactory = () => {
    let closed = false;
    const w = {
      onmessage: null,
      onerror: null,
      terminateCalls: 0,
      postMessage(msg) {
        setTimeout(() => {
          if (closed) return;
          processWorkerComputeMessage(msg, (reply) => {
            if (!closed && typeof w.onmessage === 'function') {
              w.onmessage({ data: reply });
            }
          });
        }, 4);
      },
      terminate() {
        closed = true;
        this.terminateCalls += 1;
      },
    };
    return w;
  };

  const workerHcRes = await runHoneycombPackAsync(
    {
      contourMm: cut15,
      bleedContourMm: bleed15,
      targetSizeMm: { w: diamMm, h: diamMm },
      sheetWidthMm,
      sheetHeightMm,
      cutGapMm,
      bleedOutsetMm,
      marginsMm: { top: 6, right: 6, bottom: 6, left: 6 },
    },
    {
      workerFactory: asyncWorkerFactory,
      onProgress: (ev) => progressEvents.push(ev),
    }
  );
  assert.equal(workerHcRes.count, hdRes.count);
  assert.deepEqual(workerHcRes.placements, hdRes.placements);
  assert.equal(progressEvents.length, 1);
  assert.equal(progressEvents[0].percent, 35);
  assert.match(progressEvents[0].phase, /Tổ Ong/);

  // 3. Mid-flight AbortController cancellation terminates active Worker OS thread immediately
  let slowWorker = null;
  let timerId = null;
  const slowWorkerFactory = () => {
    slowWorker = {
      onmessage: null,
      onerror: null,
      terminateCalls: 0,
      postMessage() {
        timerId = setTimeout(() => {}, 5000);
      },
      terminate() {
        this.terminateCalls += 1;
        if (timerId) clearTimeout(timerId);
      },
    };
    return slowWorker;
  };

  const ac = new AbortController();
  const pendingPromise = runHoneycombPackAsync(
    { contourMm: cut15, targetSizeMm: { w: 15, h: 15 }, sheetWidthMm: 330, sheetHeightMm: 480 },
    { signal: ac.signal, workerFactory: slowWorkerFactory }
  );
  assert.equal(getWorkerClientStats().workerActive, true);
  ac.abort();
  assert.equal(slowWorker.terminateCalls, 1, 'worker.terminate() must fire synchronously on abort()');
  assert.equal(getWorkerClientStats().workerActive, false);
  await assert.rejects(pendingPromise, (err) => {
    assert.equal(isComputeAbortError(err), true);
    return true;
  });

  // 4. Mid-flight AbortController inside buildV1StickerTabPlan(stickerLayout: 'honeycomb')
  const planAbortAc = new AbortController();
  let planWorkerTerminated = false;
  let planTimer = null;
  const planAbortFactory = () => ({
    onmessage: null,
    onerror: null,
    postMessage() {
      planTimer = setTimeout(() => {}, 5000);
      queueMicrotask(() => planAbortAc.abort());
    },
    terminate() {
      planWorkerTerminated = true;
      if (planTimer) clearTimeout(planTimer);
    },
  });

  await assert.rejects(
    buildV1StickerTabPlan({
      v1Payload: {
        sourceFileName: 'tiny15_abort.pdf',
        pages: [
          {
            pageNum: 1,
            cleanArtworkBytes: TINY_PNG_BYTES,
            sourceSizeMm: { w: 19, h: 19 },
            contoursMm: [makeFourArcBezierCircle(2 + r, 2 + r, r)],
            bleedOffsetMm: 0.8,
          },
        ],
      },
      config: {
        paperSizeKey: 'Custom',
        customPaperWidth: 330,
        customPaperHeight: 480,
        stickerLayout: 'honeycomb',
        gutterX: 2,
        gutterY: 2,
        abortSignal: planAbortAc.signal,
        workerFactory: planAbortFactory,
      },
    }),
    (err) => {
      assert.equal(isComputeAbortError(err), true);
      return true;
    }
  );
  assert.equal(planWorkerTerminated, true);
  cancelActiveComputeWorker();
});

test('HC-07: AUDIT #3 — cutGapMm = 0 stability (zero floating-point CUT_COLLISION), < 2mm shop warning, and strict block against 1-dao straight grid lines slicing honeycomb/nesting stickers', async () => {
  const pad = 4;
  const r = 20;
  const circleContour = makeFourArcBezierCircle(pad + r, pad + r, r);

  // 1. cutGapMm = 0 with bleedOffsetMm = 0 (kissing 0mm knife gap setting left over from 1-dao)
  const zeroGapNoBleedPlan = await buildV1StickerTabPlan({
    v1Payload: {
      sourceFileName: 'ZeroGap_NoBleed_Honeycomb.pdf',
      pages: [
        {
          pageNum: 1,
          cleanArtworkBytes: TINY_PNG_BYTES,
          sourceSizeMm: { w: 48, h: 48 },
          contoursMm: [circleContour],
          bleedOffsetMm: 0,
        },
      ],
    },
    config: {
      paperSizeKey: 'D320x360',
      orientation: 'portrait',
      marginTop: 10,
      marginBottom: 10,
      marginLeft: 10,
      marginRight: 10,
      gutterX: 0,
      gutterY: 0,
      stickerLayout: 'honeycomb',
      singleCut1Dao: true,
      straightGridCutlines1Dao: true,
      pontType: 'graphtec',
      pontMarginMm: 10,
      pontSizeMm: 5,
    },
    fillSpareSlots: false,
    pipelineCache: createStickerPipelineCache(),
  });

  assert.equal(zeroGapNoBleedPlan.supported, true);
  assert.ok(
    zeroGapNoBleedPlan.honeycombMeta.minCurveClearanceMm >= 0.08,
    `Expected positive safety epsilon >= 0.08mm at cutGap=0 to prevent knife/float collision, got ${zeroGapNoBleedPlan.honeycombMeta.minCurveClearanceMm}`
  );
  // Must emit clear Vietnamese 2-dao >= 2mm recommendation warning AND 1-dao disabled warning
  assert.ok(
    zeroGapNoBleedPlan.warnings.some((w) =>
      w.includes('Cảnh báo xưởng: Xếp Tổ ong / Lồng khớp là bế rời từng con (2 dao), khuyến nghị khe hở dao ≥ 2 mm để dễ lột đề-xê.')
    ),
    `Expected < 2mm 2-dao shop warning in ${JSON.stringify(zeroGapNoBleedPlan.warnings)}`
  );
  assert.ok(
    zeroGapNoBleedPlan.warnings.some((w) => w.includes('Bế 1 dao kẻ lưới thẳng')),
    `Expected 1-dao disabled warning in ${JSON.stringify(zeroGapNoBleedPlan.warnings)}`
  );
  assert.ok(
    zeroGapNoBleedPlan.previewPlan.jobChecks.some((c) => c.id === 'low_2dao_cut_gap' && c.level === 'warn'),
    'Expected low_2dao_cut_gap jobCheck in previewPlan'
  );
  // Straight 1-dao grid metadata must NEVER be attached to honeycomb or nesting sheets
  assert.equal(zeroGapNoBleedPlan.straightGridCutlines, null);
  assert.equal(zeroGapNoBleedPlan.singleCut1Dao, false);
  assert.equal(zeroGapNoBleedPlan.straightGridCutlines1Dao, false);
  for (const sh of zeroGapNoBleedPlan.previewPlan.sheets) {
    assert.equal(sh.straightGridCutlines, null);
  }
  for (const sh of zeroGapNoBleedPlan.checkpoint.batchPlan.impositionPlan.sheets) {
    assert.equal(sh.straightGridCutlines ?? null, null);
  }

  // Export PRINT + CUT + Layered .ai at cutGapMm = 0 and verify 0 CUT_COLLISION and 0 straight 1-dao lines
  const zeroBundle = await exportV1StickerBatchBundle({
    v1PlanState: zeroGapNoBleedPlan,
    baseName: 'ZeroGap_Honeycomb',
    verifyEachCutPage: true,
    includeLayeredAi: true,
  });
  assert.equal(zeroBundle.finalCheck.productionReady, true);
  assert.equal(zeroBundle.postExportVerification.status, 'PASS');
  assert.equal(zeroBundle.aiFiles.length, 1);
  const aiVec = await validateCutVectorStream(zeroBundle.aiFiles[0].bytes, {
    requireSpotCutContour: true,
  });
  assert.equal(aiVec.hasSpotCutContour, true);
  assert.equal(
    aiVec.bezierContours,
    zeroGapNoBleedPlan.honeycombMeta.count,
    'Layered .ai must contain closed Bézier contours, NEVER straight 1-dao grid lines'
  );

  // 2. cutGapMm = 1.5 (< 2.0 mm) in 'nesting' also emits the < 2mm shop warning, while cutGapMm = 2.0 does NOT
  const gap15Nest = await buildV1StickerTabPlan({
    v1Payload: {
      sourceFileName: 'Gap15_Nesting.pdf',
      pages: [
        {
          pageNum: 1,
          cleanArtworkBytes: TINY_PNG_BYTES,
          sourceSizeMm: { w: 48, h: 48 },
          contoursMm: [circleContour],
          bleedOffsetMm: 1.0,
        },
      ],
    },
    config: {
      paperSizeKey: 'D320x360',
      marginTop: 10,
      marginBottom: 10,
      marginLeft: 10,
      marginRight: 10,
      gutterX: 1.5,
      gutterY: 1.5,
      stickerLayout: 'nesting',
      pontType: 'graphtec',
    },
    pipelineCache: createStickerPipelineCache(),
  });
  assert.ok(
    gap15Nest.warnings.some((w) => w.includes('khuyến nghị khe hở dao ≥ 2 mm')),
    'Expected < 2mm warning at gutter = 1.5mm in nesting mode'
  );

  const gap20Hc = await buildV1StickerTabPlan({
    v1Payload: {
      sourceFileName: 'Gap20_Honeycomb.pdf',
      pages: [
        {
          pageNum: 1,
          cleanArtworkBytes: TINY_PNG_BYTES,
          sourceSizeMm: { w: 48, h: 48 },
          contoursMm: [circleContour],
          bleedOffsetMm: 1.0,
        },
      ],
    },
    config: {
      paperSizeKey: 'D320x360',
      marginTop: 10,
      marginBottom: 10,
      marginLeft: 10,
      marginRight: 10,
      gutterX: 2.0,
      gutterY: 2.0,
      stickerLayout: 'honeycomb',
      pontType: 'graphtec',
    },
    pipelineCache: createStickerPipelineCache(),
  });
  assert.equal(
    gap20Hc.warnings.some((w) => w.includes('khuyến nghị khe hở dao ≥ 2 mm')),
    false,
    'cutGapMm = 2.0mm must NOT emit low-gap warning'
  );
});

test('HC-08: AUDIT #4 — exportSopPrintAndCutPair (graphtec_vn & avitech_vn) on 60-item staggered Honeycomb matches all 60 Bézier CutContour paths in File_KhuonBe_*.ai to embedded artwork placements in File_In_*.pdf with 0.0000 mm delta', async () => {
  const pad = 4;
  const r = 20;
  const diam = 40;
  const srcW = diam + pad * 2; // 48 mm
  const srcH = diam + pad * 2; // 48 mm
  const circleContour = makeFourArcBezierCircle(pad + r, pad + r, r);

  const hcPlan = await buildV1StickerTabPlan({
    v1Payload: {
      sourceFileName: 'SOP_60_Staggered_Honeycomb.pdf',
      pages: [
        {
          pageNum: 1,
          cleanArtworkBytes: TINY_PNG_BYTES,
          sourceSizeMm: { w: srcW, h: srcH },
          contoursMm: [circleContour],
          bleedOffsetMm: 1.5,
          contourProvenance: { badge: 'PDF VECTOR — ORIGINAL' },
        },
      ],
    },
    config: {
      paperSizeKey: 'D320x360',
      orientation: 'portrait',
      marginTop: 10,
      marginBottom: 10,
      marginLeft: 10,
      marginRight: 10,
      gutterX: 2.0,
      gutterY: 2.0,
      stickerLayout: 'honeycomb',
      pontType: 'graphtec',
      machineProfileId: 'sheet_l_inward',
      pontMarginMm: 10,
      pontSizeMm: 5,
      markStrokeMm: 0.4,
      orientationDotsCount: 2,
      orientationDotStyle: 'dash',
      requireSpotCutContour: true,
    },
    fillSpareSlots: false,
    pipelineCache: createStickerPipelineCache(),
  });

  assert.equal(hcPlan.supported, true);
  assert.equal(hcPlan.honeycombMeta.count, 60, 'Expected exact 60 staggered stickers on 320×360 sheet');
  const sheetW = 320;
  const sheetH = 360;
  const PT_TO_MM = 25.4 / 72;
  const r4 = (v) => Math.round(v * 10000) / 10000;

  const bundle = await exportV1StickerBatchBundle({
    v1PlanState: hcPlan,
    baseName: 'SOP_60_Honeycomb',
    verifyEachCutPage: true,
  });

  const paramLayout = computeParametricMarkLayout({
    sheetWidthMm: sheetW,
    sheetHeightMm: sheetH,
    profileId: 'graphtec_arms_t2',
    pontType: 'graphtecType2',
    markInsetMm: 10,
    markSizeMm: 5,
    cornerStyle: SAFE_ZONE_CORNER_STYLES.CHAMFER_45,
  });

  // Parse all 4-arc cubic Bézier circle CutContour paths from File_KhuonBe_*.ai stream
  const extractCutCirclesFromAi = async (aiBytes) => {
    const doc = await PDFDocument.load(aiBytes);
    assert.equal(doc.getPageCount(), 1);
    const streamText = decodeAllPageStreams(doc, doc.getPage(0));
    assert.ok(streamText.includes('/CS_CutContour CS'), 'Cut .ai must use Spot CutContour');
    assert.ok(!streamText.includes('/XObj_DesignPage Do'), 'Cut .ai must omit artwork XObject');

    const circles = [];
    let curAnchors = [];
    let hasCubic = false;
    const NUM = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)';
    const reM = new RegExp(`^(${NUM})\\s+(${NUM})\\s+m$`);
    const reC = new RegExp(`^(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+c$`);

    for (const rawLine of streamText.split(/\r?\n/)) {
      const line = rawLine.trim();
      const m = line.match(reM);
      if (m) {
        curAnchors = [[parseFloat(m[1]) * PT_TO_MM, sheetH - parseFloat(m[2]) * PT_TO_MM]];
        hasCubic = false;
        continue;
      }
      const c = line.match(reC);
      if (c && curAnchors.length > 0) {
        hasCubic = true;
        curAnchors.push([parseFloat(c[5]) * PT_TO_MM, sheetH - parseFloat(c[6]) * PT_TO_MM]);
        continue;
      }
      if ((line === 'S' || line === 's') && hasCubic && curAnchors.length >= 5) {
        // Deduplicate closing/overcut duplicate anchors so all 4 distinct quadrant anchors are averaged
        const uniqueQuads = [];
        for (const pt of curAnchors) {
          if (!uniqueQuads.some((q) => Math.hypot(q[0] - pt[0], q[1] - pt[1]) < 0.05)) {
            uniqueQuads.push(pt);
          }
        }
        if (uniqueQuads.length >= 4) {
          // Exact circumcenter from 3 well-spaced points on the circle (invariant to de Casteljau seam splits by toolpath optimizer)
          const [p1, p2, p3] = [
            uniqueQuads[0],
            uniqueQuads[Math.floor(uniqueQuads.length / 3)],
            uniqueQuads[Math.floor((uniqueQuads.length * 2) / 3)],
          ];
          const d = 2 * (p1[0] * (p2[1] - p3[1]) + p2[0] * (p3[1] - p1[1]) + p3[0] * (p1[1] - p2[1]));
          let cx, cy;
          if (Math.abs(d) > 1e-6) {
            const p1sq = p1[0] * p1[0] + p1[1] * p1[1];
            const p2sq = p2[0] * p2[0] + p2[1] * p2[1];
            const p3sq = p3[0] * p3[0] + p3[1] * p3[1];
            cx = (p1sq * (p2[1] - p3[1]) + p2sq * (p3[1] - p1[1]) + p3sq * (p1[1] - p2[1])) / d;
            cy = (p1sq * (p3[0] - p2[0]) + p2sq * (p1[0] - p3[0]) + p3sq * (p2[0] - p1[0])) / d;
          } else {
            cx = uniqueQuads.reduce((s, p) => s + p[0], 0) / uniqueQuads.length;
            cy = uniqueQuads.reduce((s, p) => s + p[1], 0) / uniqueQuads.length;
          }
          circles.push({ cx, cy, quads: uniqueQuads });
        }
        curAnchors = [];
        hasCubic = false;
      } else if (line === 'f' || line === 'Q') {
        curAnchors = [];
        hasCubic = false;
      }
    }
    return circles;
  };

  // Parse all 60 embedded image placement CTMs from XObj_DesignPage inside File_In_*.pdf
  const extractArtworkPlacementsFromFileIn = async (printLayeredBytes) => {
    const doc = await PDFDocument.load(printLayeredBytes);
    assert.equal(doc.getPageCount(), 1);
    const page = doc.getPage(0);
    const topStream = decodeAllPageStreams(doc, page);
    assert.ok(topStream.includes('/XObj_DesignPage Do'), 'File_In_*.pdf must embed XObj_DesignPage at 1:1 identity');

    const res = page.node.Resources();
    const xObjDict = res.lookup(PDFName.of('XObject'));
    const designFormRef = xObjDict.get(PDFName.of('XObj_DesignPage'));
    const formStreamText = decodePdfStreamObj(doc.context, designFormRef);

    // In source image [0..1]x[0..1] (sw=48, sh=48, pad=4, r=20):
    // Trim center (24, 24) -> (u=0.5, v=0.5)
    // 4 quadrant points (24,4), (44,24), (24,44), (4,24) -> (u,v) in Y-up unit square:
    const uMin = pad / srcW;
    const uMax = (pad + diam) / srcW;
    const localQuadsUV = [
      [0.5, uMax], // top (24, 4)
      [uMax, 0.5], // right (44, 24)
      [0.5, uMin], // bottom (24, 44)
      [uMin, 0.5], // left (4, 24)
    ];

    const mulCtm = (m1, m2) => [
      m2[0] * m1[0] + m2[1] * m1[2],
      m2[0] * m1[1] + m2[1] * m1[3],
      m2[2] * m1[0] + m2[3] * m1[2],
      m2[2] * m1[1] + m2[3] * m1[3],
      m2[4] * m1[0] + m2[5] * m1[2] + m1[4],
      m2[4] * m1[1] + m2[5] * m1[3] + m1[5],
    ];

    const NUM = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?';
    const reCm = new RegExp(`^(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+(${NUM})\\s+cm$`);
    const placements = [];
    const ctmStack = [];
    let ctm = [1, 0, 0, 1, 0, 0];

    for (const rawLine of formStreamText.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line === 'q') {
        ctmStack.push([...ctm]);
        continue;
      }
      if (line === 'Q') {
        if (ctmStack.length > 0) ctm = ctmStack.pop();
        continue;
      }
      const cm = line.match(reCm);
      if (cm) {
        ctm = mulCtm(ctm, cm.slice(1, 7).map(Number));
        continue;
      }
      if (line.endsWith(' Do')) {
        const [a, b, c, d, e, f] = ctm;
        const mapUVToSheetMm = (u, v) => {
          const xPt = a * u + c * v + e;
          const yPt = b * u + d * v + f;
          return [xPt * PT_TO_MM, sheetH - yPt * PT_TO_MM];
        };
        const [cx, cy] = mapUVToSheetMm(0.5, 0.5);
        const quads = localQuadsUV.map(([u, v]) => mapUVToSheetMm(u, v));
        placements.push({ cx, cy, quads });
      }
    }
    return placements;
  };

  for (const scheme of [LAYER_SCHEMES.GRAPHTEC_VN, LAYER_SCHEMES.AVITECH_VN]) {
    const sopPair = await exportSopPrintAndCutPair({
      v1PlanState: hcPlan,
      printPdfBytes: bundle.printPdfBytes,
      layerScheme: scheme,
      pontType: scheme === LAYER_SCHEMES.GRAPHTEC_VN ? 'graphtecType2' : 'graphtec',
      markColorMode:
        scheme === LAYER_SCHEMES.GRAPHTEC_VN
          ? MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK
          : MARK_COLOR_MODES.STANDARD_K100,
      safePolygonMm: scheme === LAYER_SCHEMES.GRAPHTEC_VN ? paramLayout.safePolygonMm : null,
      straightGridCutlines: null,
      baseFileName: 'Honeycomb60',
    });

    assert.equal(sopPair.printFiles.length, 1);
    assert.equal(sopPair.cutFiles.length, 1);

    const cutCircles = await extractCutCirclesFromAi(sopPair.cutFiles[0].bytes);
    const artPlacements = await extractArtworkPlacementsFromFileIn(sopPair.printFiles[0].bytes);

    assert.equal(
      cutCircles.length,
      60,
      `Expected 60 staggered Bézier CutContour circles in ${sopPair.cutFiles[0].fileName}, got ${cutCircles.length}`
    );
    assert.equal(
      artPlacements.length,
      60,
      `Expected 60 embedded artwork placements in ${sopPair.printFiles[0].fileName}, got ${artPlacements.length}`
    );

    let maxCenterDeltaMm = 0;
    let maxQuadrantAnchorDeltaMm = 0;

    // Match each cut circle 1-to-1 to its nearest artwork placement (toolpath optimization reorders cut paths in .ai)
    const usedArt = new Set();

    for (let i = 0; i < 60; i++) {
      const cutItem = cutCircles[i];
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let j = 0; j < 60; j++) {
        if (usedArt.has(j)) continue;
        const d = Math.hypot(cutItem.cx - artPlacements[j].cx, cutItem.cy - artPlacements[j].cy);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = j;
        }
      }
      assert.ok(bestIdx >= 0, `Could not match cut circle #${i}`);
      usedArt.add(bestIdx);
      const artItem = artPlacements[bestIdx];
      const centerDelta = bestDist;
      if (centerDelta > maxCenterDeltaMm) maxCenterDeltaMm = centerDelta;

      // Match all 4 transformed artwork trim quadrant anchors against the CutContour Bézier anchors
      for (const aq of artItem.quads) {
        let bestAnchorDist = Infinity;
        for (const cq of cutItem.quads) {
          const d = Math.hypot(cq[0] - aq[0], cq[1] - aq[1]);
          if (d < bestAnchorDist) bestAnchorDist = d;
        }
        if (bestAnchorDist > maxQuadrantAnchorDeltaMm) {
          maxQuadrantAnchorDeltaMm = bestAnchorDist;
        }
      }
    }

    // 4-arc cubic Bézier midpoint has ~0.0055mm radial deviation when toolpath splits an arc, while all 240 quadrant anchors match to exact 0.0000 mm!
    assert.ok(
      maxCenterDeltaMm < 0.01,
      `[${scheme}] Expected < 0.01 mm center delta across all 60 staggered items, got ${maxCenterDeltaMm.toFixed(6)} mm`
    );
    assert.equal(
      r4(maxQuadrantAnchorDeltaMm),
      0,
      `[${scheme}] Expected 0.0000 mm Bézier anchor delta across all 60 staggered items, got ${maxQuadrantAnchorDeltaMm.toFixed(6)} mm`
    );
  }
});
