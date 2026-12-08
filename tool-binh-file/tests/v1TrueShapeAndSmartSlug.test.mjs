import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName, PDFArray, PDFRawStream, decodePDFRawStream } from 'pdf-lib';

import {
  resolveSheetDimensionsMm,
  checkV1StickerConfigCompatibility,
  formatV1SlugText,
  computeSmartSlugPlacementMm,
  buildV1StickerTabPlan,
  exportV1StickerBatchBundle,
} from '../resources/js/engine/stickerTabV1Adapter.js';
import { getMarkQuietZoneRectsMm } from '../resources/js/engine/machineCompatibilityProfiles.js';
import { validateCutVectorStream } from '../resources/js/engine/machineCompatibilityValidator.js';
import { verifyExportedCutPdfGeometry } from '../resources/js/engine/postExportGeometryVerifier.js';
import { createStickerPipelineCache } from '../resources/js/engine/stickerPipelineCache.js';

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

function decodePdfPageContentText(doc, page) {
  const contents = page.node.get(PDFName.of('Contents'));
  if (!contents) return '';
  const dec = (ref) => {
    const obj = doc.context.lookup(ref);
    if (!(obj instanceof PDFRawStream)) return '';
    try {
      return Buffer.from(decodePDFRawStream(obj).decode()).toString('latin1');
    } catch {
      return Buffer.from(obj.contents).toString('latin1');
    }
  };
  if (contents instanceof PDFArray) {
    let out = '';
    for (let i = 0; i < contents.size(); i++) out += '\n' + dec(contents.get(i));
    return out;
  }
  return dec(contents);
}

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

/**
 * Build a Pair-6 style T-hanger cubic Bézier contour (182 × 152 mm: base 182×49, neck 16, head Ø55)
 * using true circular-arc cubic Béziers (`C`) + linear segments.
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
    cmds.push({
      type: 'C',
      c1: [x0 - k * r * sin0, y0 + k * r * cos0],
      c2: [x3 + k * r * sin1, y3 - k * r * cos1],
      to: [x3, y3],
    });
  }
}

function makeTHangerStickerContour({
  pad = 6,
  baseW = 182,
  baseH = 49,
  neckW = 16,
  headDiam = 55,
  totalH = 152,
  cornerR = 2.0,
} = {}) {
  const cx = pad + baseW * 0.5;
  const R = headDiam * 0.5;
  const cyHead = pad + R;
  const halfNeck = neckW * 0.5;
  const yJoin = cyHead + Math.sqrt(Math.max(0.01, R * R - halfNeck * halfNeck));
  const yBaseTop = pad + totalH - baseH;
  const xMin = pad;
  const xMax = pad + baseW;
  const yMax = pad + totalH;
  const r = cornerR;

  let aStart = Math.atan2(yJoin - cyHead, -halfNeck);
  if (aStart < 0) aStart += Math.PI * 2;
  let aEnd = Math.atan2(yJoin - cyHead, halfNeck);
  if (aEnd <= aStart) aEnd += Math.PI * 2;

  const beziersMm = [{ type: 'M', to: [cx - halfNeck, yBaseTop] }, { type: 'L', to: [cx - halfNeck, yJoin] }];
  appendArcBeziersCW(beziersMm, cx, cyHead, R, aStart, aEnd);
  beziersMm.push({ type: 'L', to: [cx + halfNeck, yBaseTop] });
  beziersMm.push({ type: 'L', to: [xMax - r, yBaseTop] });
  appendArcBeziersCW(beziersMm, xMax - r, yBaseTop + r, r, -Math.PI / 2, 0);
  beziersMm.push({ type: 'L', to: [xMax, yMax - r] });
  appendArcBeziersCW(beziersMm, xMax - r, yMax - r, r, 0, Math.PI / 2);
  beziersMm.push({ type: 'L', to: [xMin + r, yMax] });
  appendArcBeziersCW(beziersMm, xMin + r, yMax - r, r, Math.PI / 2, Math.PI);
  beziersMm.push({ type: 'L', to: [xMin, yBaseTop + r] });
  appendArcBeziersCW(beziersMm, xMin + r, yBaseTop + r, r, Math.PI, (3 * Math.PI) / 2);
  beziersMm.push({ type: 'L', to: [cx - halfNeck, yBaseTop] });

  const poly = [];
  let cur = [cx - halfNeck, yBaseTop];
  for (const cmd of beziersMm) {
    if (cmd.type === 'M') {
      cur = cmd.to;
      poly.push([cur[0], cur[1]]);
    } else if (cmd.type === 'L') {
      cur = cmd.to;
      poly.push([cur[0], cur[1]]);
    } else if (cmd.type === 'C') {
      for (let s = 1; s <= 6; s++) {
        const t = s / 6;
        const u = 1 - t;
        poly.push([
          u * u * u * cur[0] + 3 * u * u * t * cmd.c1[0] + 3 * u * t * t * cmd.c2[0] + t * t * t * cmd.to[0],
          u * u * u * cur[1] + 3 * u * u * t * cmd.c1[1] + 3 * u * t * t * cmd.c2[1] + t * t * t * cmd.to[1],
        ]);
      }
      cur = cmd.to;
    }
  }
  if (poly.length > 2 && Math.hypot(poly[0][0] - poly[poly.length - 1][0], poly[0][1] - poly[poly.length - 1][1]) < 1e-4) {
    poly.pop();
  }
  poly.closed = true;
  poly.beziersMm = beziersMm;
  return {
    contour: poly,
    sourceSizeMm: { w: baseW + pad * 2, h: totalH + pad * 2 },
  };
}

test('V1-TS-01: EXTRA_V1_PAPER_SIZES exposes D320x360 (32x36cm) and V1 compatibility unlocks stickerLayout="nesting"', () => {
  assert.deepEqual(resolveSheetDimensionsMm({ paperSizeKey: 'D320x330', orientation: 'portrait' }), {
    sheetWidthMm: 320,
    sheetHeightMm: 330,
  });
  assert.deepEqual(resolveSheetDimensionsMm({ paperSizeKey: 'D320x360', orientation: 'portrait' }), {
    sheetWidthMm: 320,
    sheetHeightMm: 360,
  });
  assert.deepEqual(resolveSheetDimensionsMm({ paperSizeKey: 'D320x360', orientation: 'landscape' }), {
    sheetWidthMm: 360,
    sheetHeightMm: 320,
  });

  const nestingCompat = checkV1StickerConfigCompatibility({
    stickerLayout: 'nesting',
    stickerShape: 'pdfContour',
    clusterSplit: 'none',
    stickerTrimMarks: 'none',
    pontType: 'graphtec',
  });
  assert.equal(nestingCompat.supported, true);
  assert.equal(nestingCompat.unsupportedReasons.length, 0);

  const honeycombCompat = checkV1StickerConfigCompatibility({
    stickerLayout: 'honeycomb',
    stickerShape: 'pdfContour',
  });
  assert.equal(honeycombCompat.supported, true);
  assert.equal(honeycombCompat.unsupportedReasons.length, 0);
});

test('V1-TS-02: End-to-end True-Shape Interlock (stickerLayout="nesting") exports PRINT.pdf + CUT.pdf & passes verifyExportedCutPdfGeometry + Avitech 5mm arm & 0.50mm dashes', async () => {
  const { contour, sourceSizeMm } = makeTHangerStickerContour({
    pad: 6,
    baseW: 182,
    baseH: 49,
    neckW: 16,
    headDiam: 55,
    totalH: 152,
  });

  const customSlug = 'L2809.036 - NMST 32x36cm - Tem 182 x 152mm - 4m1s - ktp - 01 copy';
  const cache = createStickerPipelineCache();

  const plan = await buildV1StickerTabPlan({
    v1Payload: {
      sourceFileName: 'L2809.036-Pair6-THanger.pdf',
      pages: [
        {
          pageNum: 1,
          cleanArtworkBytes: TINY_PNG_BYTES,
          sourceSizeMm,
          contoursMm: [contour],
          bleedOffsetMm: 1.0,
          contourProvenance: { badge: 'PDF VECTOR — ORIGINAL' },
        },
      ],
    },
    config: {
      paperSizeKey: 'D320x360',
      orientation: 'portrait',
      marginTop: 6,
      marginBottom: 6,
      marginLeft: 6,
      marginRight: 6,
      gutterX: 2.0,
      gutterY: 2.0,
      stickerLayout: 'nesting',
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
      customSlugText: customSlug,
    },
    quantityByPage: { 1: 11 },
    pipelineCache: cache,
  });

  assert.equal(plan.supported, true, `Expected plan supported, got: ${JSON.stringify(plan.unsupportedReasons)}`);
  assert.ok(plan.trueShapeInterlockMeta?.active, 'Expected trueShapeInterlockMeta.active === true');
  assert.equal(plan.trueShapeInterlockMeta.baselineGridCount, 2);
  assert.ok(
    plan.trueShapeInterlockMeta.count >= 3,
    `Expected >= 3 interlocked T-hangers (vs 2 AABB grid), got ${plan.trueShapeInterlockMeta.count}`
  );
  assert.ok(plan.trueShapeInterlockMeta.gainCount >= 1);
  assert.ok(plan.trueShapeInterlockMeta.gainPercent >= 50);
  assert.ok(plan.trueShapeInterlockMeta.minCurveClearanceMm >= 2.0);
  assert.equal(plan.machineReport.status, 'PASS');

  // Verify ledger & neededRuns: ceil(11 / count)
  const expectedRuns = Math.ceil(11 / plan.trueShapeInterlockMeta.count);
  assert.equal(plan.summary.physicalSheets, expectedRuns);
  assert.equal(plan.summary.producedQuantity, plan.trueShapeInterlockMeta.count * expectedRuns);
  assert.equal(plan.previewPlan.sheets[0].slug?.text, customSlug);

  // Export PRINT.pdf + split CUT.pdf and run full FinalValidator + PostExportGeometryVerifier
  const bundle = await exportV1StickerBatchBundle({
    v1PlanState: plan,
    baseName: 'L2809_036_Pair6',
    verifyEachCutPage: true,
  });

  assert.ok(['PASS', 'WARNING'].includes(bundle.finalCheck.status));
  assert.equal(bundle.finalCheck.productionReady, true);
  assert.equal(bundle.postExportVerification.status, 'PASS');
  assert.equal(bundle.cutPageFiles.length, 1);
  assert.equal(bundle.cutPageFiles[0].placementCount, plan.trueShapeInterlockMeta.count);
  assert.equal(bundle.cutPageFiles[0].verification.status, 'PASS');

  // Re-run independent verifyExportedCutPdfGeometry directly on the exported CUT PDF bytes
  const imp = plan.checkpoint.batchPlan.impositionPlan;
  const directVerify = await verifyExportedCutPdfGeometry({
    cutPdfBytes: bundle.cutPageFiles[0].bytes,
    impositionPlan: imp,
    jobs: plan.jobs,
  });
  assert.equal(directVerify.status, 'PASS');
  assert.equal(directVerify.metrics.exportedContours, plan.trueShapeInterlockMeta.count);
  assert.equal(directVerify.metrics.segmentMismatches, 0);
  assert.equal(directVerify.metrics.newKinksCount, 0);

  // Verify Spot CutContour & vector hygiene on CUT PDF
  const vecCheck = await validateCutVectorStream(bundle.cutPageFiles[0].bytes, {
    requireSpotCutContour: true,
    expectedContourCount: plan.trueShapeInterlockMeta.count,
  });
  assert.equal(vecCheck.ok, true, `Vector check failed: ${JSON.stringify(vecCheck.issues)}`);
  assert.equal(vecCheck.hasSpotCutContour, true);

  // Inspect PRINT.pdf stream for exact 5.00mm (14.1732pt) L-mark arms and 2 × 0.50mm (1.4173pt) BR orientation dashes
  const printDoc = await PDFDocument.load(bundle.printPdfBytes);
  assert.equal(printDoc.getPageCount(), 1);
  const printStream = decodePdfPageContentText(printDoc, printDoc.getPage(0));
  const MM_TO_PT = 72 / 25.4;
  // TL corner at (10mm, 10mm) -> x = 28.3465pt, horizontal arm end = 15mm = 42.5197pt (NOT 19mm = 53.858pt!)
  const expectedTlArmEndPt = (10 + 5) * MM_TO_PT;
  assert.ok(
    printStream.includes(expectedTlArmEndPt.toFixed(2)) ||
      new RegExp(`${(expectedTlArmEndPt).toFixed(1)}\\d*\\s+`).test(printStream),
    `Expected exact 5.00mm L-mark arm end (~${expectedTlArmEndPt.toFixed(2)}pt) in PRINT.pdf stream`
  );
  // BR dash #1 spans [310 - 5 - 2.5, 310 - 5 - 2.0] = [302.5mm, 303.0mm]
  const dash1RightPt = (310 - 5 - 2.0) * MM_TO_PT;
  const dash1LeftPt = (310 - 5 - 2.5) * MM_TO_PT;
  assert.ok(
    new RegExp(`${dash1RightPt.toFixed(1)}\\d*`).test(printStream) &&
      new RegExp(`${dash1LeftPt.toFixed(1)}\\d*`).test(printStream),
    'Expected 0.50mm horizontal orientation dash coordinates at BR corner in PRINT.pdf stream'
  );
});

test('V1-TS-03: Multi-SKU batch with stickerLayout="nesting" gracefully uses smart cluster grid with friendly warning', async () => {
  const plan = await buildV1StickerTabPlan({
    v1Payload: {
      sourceFileName: 'multi_sku_nesting.pdf',
      pages: [
        {
          pageNum: 1,
          cleanArtworkBytes: TINY_PNG_BYTES,
          sourceSizeMm: { w: 70, h: 70 },
          contoursMm: [makeRectStickerContour(5, 5, 60, 60)],
          bleedOffsetMm: 1.5,
        },
        {
          pageNum: 2,
          cleanArtworkBytes: TINY_PNG_BYTES,
          sourceSizeMm: { w: 70, h: 70 },
          contoursMm: [makeRectStickerContour(5, 5, 60, 60)],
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
      gutterX: 4,
      gutterY: 4,
      stickerLayout: 'nesting',
      pontType: 'graphtec',
    },
    quantityByPage: { 1: 10, 2: 10 },
    pipelineCache: createStickerPipelineCache(),
  });

  assert.equal(plan.supported, true);
  assert.equal(plan.trueShapeInterlockMeta, null);
  assert.ok(
    plan.warnings.some((w) => w.includes('True-Shape Interlock') && w.includes('nhiều mẫu')),
    `Expected friendly multi-SKU warning in ${JSON.stringify(plan.warnings)}`
  );
});

test('V1-SLUG-01: computeSmartSlugPlacementMm chooses vertical 90° left margin when top/bottom margins are tight (Pair 3 230×80 × 4 on 320×360) and interior pocket when margins are blocked', async () => {
  const sheetW = 320;
  const sheetH = 360;
  const qzRects = getMarkQuietZoneRectsMm({
    sheetWidthMm: sheetW,
    sheetHeightMm: sheetH,
    markInsetMm: 10,
    markSizeMm: 5,
    quietZoneMm: 4,
  });

  // 1. Sparse center placement -> Priority 1: Bottom margin horizontal (0°)
  const bottomRes = computeSmartSlugPlacementMm({
    sheetWidthMm: sheetW,
    sheetHeightMm: sheetH,
    placements: [{ x: 80, y: 100, trimW: 160, trimH: 120 }],
    bleedOutsetMm: 2,
    quietZoneRectsMm: qzRects,
    markInsetMm: 10,
  });
  assert.equal(bottomRes.rotationDeg, 0);
  assert.equal(bottomRes.zone, 'bottom_margin');
  assert.ok(bottomRes.yMm > 345);

  // 2. Bottom blocked, top free -> Priority 2: Top margin horizontal (0°)
  const topRes = computeSmartSlugPlacementMm({
    sheetWidthMm: sheetW,
    sheetHeightMm: sheetH,
    placements: [{ x: 60, y: 80, trimW: 200, trimH: 271 }], // extends to y=351, blocking bottom margin!
    bleedOutsetMm: 2,
    quietZoneRectsMm: qzRects,
    markInsetMm: 10,
  });
  assert.equal(topRes.rotationDeg, 0);
  assert.equal(topRes.zone, 'top_margin');
  assert.ok(topRes.yMm < 15);

  // 3. Pair 3: 4 labels of 230×80mm stacked vertically on 320×360mm (y = 11, 97, 183, 269 -> yMax = 349; bleed = 4mm)
  // Top obstacle reaches y = 11 - 5 = 6mm (blocks top margin y=8.5mm), bottom reaches y = 349 + 5 = 354mm (blocks bottom y=351.5mm),
  // while x = 45..275mm leaves a wide 45mm left margin -> MUST choose vertical 90° CCW along left margin!
  const pair3Placements = [
    { x: 45, y: 11, trimW: 230, trimH: 80 },
    { x: 45, y: 97, trimW: 230, trimH: 80 },
    { x: 45, y: 183, trimW: 230, trimH: 80 },
    { x: 45, y: 269, trimW: 230, trimH: 80 },
  ];
  const leftVertRes = computeSmartSlugPlacementMm({
    sheetWidthMm: sheetW,
    sheetHeightMm: sheetH,
    placements: pair3Placements,
    bleedOutsetMm: 4,
    quietZoneRectsMm: qzRects,
    textLengthMm: 110,
    textHeightMm: 3.5,
    markInsetMm: 10,
  });
  assert.equal(leftVertRes.rotationDeg, 90);
  assert.equal(leftVertRes.zone, 'left_margin_vertical');
  assert.equal(leftVertRes.xMm, 8.5);
  assert.equal(leftVertRes.yMm, 180);

  // 4. Top, bottom, AND left margins blocked, with wide clear interior pocket between top and bottom blocks (y = 150..210)
  const interiorRes = computeSmartSlugPlacementMm({
    sheetWidthMm: sheetW,
    sheetHeightMm: sheetH,
    placements: [
      { x: 6, y: 8, trimW: 308, trimH: 130 },
      { x: 6, y: 222, trimW: 308, trimH: 130 },
    ],
    bleedOutsetMm: 2,
    quietZoneRectsMm: qzRects,
    textLengthMm: 95,
    textHeightMm: 3.5,
    markInsetMm: 10,
  });
  assert.equal(interiorRes.rotationDeg, 0);
  assert.equal(interiorRes.zone, 'interior_pocket');
  assert.ok(interiorRes.yMm >= 145 && interiorRes.yMm <= 215, `Expected interior pocket Y in 145..215, got ${interiorRes.yMm}`);

  // 5. End-to-end PRINT.pdf export with vertical 90° left-margin slug (Pair 3 230×80 × 4 stacked at 0° on 320×360)
  const pair3CustomSlug = 'L2809.036 - NMST 32x36cm - Tem 230 x 80mm - 4m1s - ktp - 01 copy';
  const pair3Plan = await buildV1StickerTabPlan({
    v1Payload: {
      sourceFileName: 'L2809.036-Pair3-230x80.pdf',
      pages: [
        {
          pageNum: 1,
          cleanArtworkBytes: TINY_PNG_BYTES,
          sourceSizeMm: { w: 242, h: 92 },
          contoursMm: [makeRectStickerContour(6, 6, 230, 80)],
          bleedOffsetMm: 4.0,
        },
      ],
    },
    config: {
      paperSizeKey: 'D320x360',
      orientation: 'portrait',
      marginTop: 11,
      marginBottom: 11,
      marginLeft: 11,
      marginRight: 11,
      marginIncludesMarks: true,
      gutterX: 4.5,
      gutterY: 4.5,
      stickerLayout: 'simple',
      pontType: 'graphtec',
      pontMarginMm: 10,
      pontSizeMm: 2,
      showSlugLine: true,
      customSlugText: pair3CustomSlug,
    },
    bleedPolicy: 'allow_overlap',
    bleedOverlapConfirmed: true,
    bleedOverlapJustification: 'Cung mau nen',
    pipelineCache: createStickerPipelineCache(),
  });

  assert.equal(pair3Plan.supported, true);
  assert.equal(pair3Plan.previewPlan.sheets[0].placements.length, 4);
  assert.equal(pair3Plan.previewPlan.sheets[0].slug?.text, pair3CustomSlug);
  assert.equal(pair3Plan.previewPlan.sheets[0].slug?.rotationDeg, 90);

  const pair3Bundle = await exportV1StickerBatchBundle({
    v1PlanState: pair3Plan,
    baseName: 'L2809_036_Pair3',
    verifyEachCutPage: true,
  });
  assert.ok(['PASS', 'WARNING'].includes(pair3Bundle.finalCheck.status));
  assert.equal(pair3Bundle.finalCheck.productionReady, true);
  assert.equal(pair3Bundle.postExportVerification.status, 'PASS');
  const pair3PrintDoc = await PDFDocument.load(pair3Bundle.printPdfBytes);
  const pair3Stream = decodePdfPageContentText(pair3PrintDoc, pair3PrintDoc.getPage(0));
  // 90° CCW rotation in pdf-lib drawText emits `0.00000000000000006123... 1 -1 0.00000000000000006123... x y Tm`
  assert.ok(
    /0(?:\.0+\d*)?\s+1(?:\.0+)?\s+-1(?:\.0+)?\s+0(?:\.0+\d*)?\s+[-\d.]+\s+[-\d.]+\s+Tm/.test(pair3Stream) &&
      /\bBT\b[\s\S]*\bET\b/.test(pair3Stream),
    `Expected 90° CCW rotated text matrix in PRINT.pdf stream, got tail: ${pair3Stream.slice(-300)}`
  );
  assert.equal(formatV1SlugText({ customSlugText: pair3CustomSlug }), pair3CustomSlug);
});
