import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, PDFName, PDFArray, PDFRawStream, decodePDFRawStream, StandardFonts, rgb } from 'pdf-lib';

import { MM_TO_PT, computeImpositionPlan } from '../resources/js/engine/impositionEngine.js';
import { exportImposedPdf } from '../resources/js/engine/pdfExporter.js';
import {
  QUICK_IMPOSITION_PRESETS,
  computeSheetwiseLayout,
  splitSheetwisePlatesPdf,
} from '../resources/js/engine/quickImpositionPresets.js';
import {
  CARD_FLIP_AXES,
  expandPagesForMultiPart,
  remapPlanPageIndices,
  computeBackPlacementRotation,
  computeDutchCutSplitLineMm,
  enhanceCommercialCutPlan,
  injectBatchSlipSheetsPdf,
  exportChunkedPdfFiles,
} from '../resources/js/engine/commercialCutTrimExtension.js';

const ROOT = path.resolve(import.meta.dirname, '..');

/**
 * Helper to create a multi-page source PDF in memory wrapped in a File-compatible object
 * for `exportImposedPdf`.
 */
async function createMockSourcePdfFile({ pageCount = 2, mediaWmm = 93, mediaHmm = 57, fileName = 'card.pdf' } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const wPt = mediaWmm * MM_TO_PT;
  const hPt = mediaHmm * MM_TO_PT;

  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([wPt, hPt]);
    page.drawRectangle({
      x: 2,
      y: hPt - 14,
      width: wPt - 4,
      height: 10,
      color: i % 2 === 0 ? rgb(0.03, 0.5, 0.36) : rgb(0.96, 0.62, 0.04),
    });
    page.drawText(`PAGE_${i + 1}_HEAD`, {
      x: 8,
      y: hPt - 12,
      size: 8,
      font,
      color: rgb(1, 1, 1),
    });
  }

  const bytes = await doc.save();
  const fileLike = new File([bytes], fileName, { type: 'application/pdf' });
  const pagesMeta = Array.from({ length: pageCount }, (_, idx) => ({
    mediaWmm,
    mediaHmm,
    trimWmm: mediaWmm,
    trimHmm: mediaHmm,
    hasExplicitTrimBox: false,
    globalPageIndex: idx,
  }));

  return { file: fileLike, bytes, pagesMeta };
}

/**
 * Multiply two 2D affine matrices `[a, b, c, d, e, f]` where `M([x, y]) = [a*x + c*y + e, b*x + d*y + f]`:
 * `composeMatrix(outer, inner)` computes `outer(inner(pt))`.
 */
function composeMatrix([a1, b1, c1, d1, e1, f1], [a2, b2, c2, d2, e2, f2]) {
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

/**
 * Extract the full composed CTM `[a, b, c, d, e, f]` for every `/Page... Do` Form-XObject draw
 * on a `pdf-lib` page (walking `q` / `Q` graphics state stack and all `cm` operators).
 */
function extractFormDrawMatricesFromPage(pdfDoc, page) {
  const contentsRef = page.node.get(PDFName.of('Contents'));
  if (!contentsRef) return [];
  const ctx = pdfDoc.context;
  const resolved = ctx.lookup(contentsRef);
  const refs = resolved instanceof PDFArray ? resolved.asArray() : [contentsRef];

  let fullStreamText = '';
  for (const ref of refs) {
    const obj = ctx.lookup(ref);
    if (obj instanceof PDFRawStream) {
      const decoded = decodePDFRawStream(obj).decode();
      fullStreamText += Buffer.from(decoded).toString('latin1') + '\n';
    }
  }

  const matrices = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const tokenRe =
    /(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+cm\b|(\/\S+)\s+Do\b|\b(q|Q)\b/g;
  let m;
  while ((m = tokenRe.exec(fullStreamText)) !== null) {
    if (m[8] === 'q') {
      stack.push(ctm);
    } else if (m[8] === 'Q') {
      ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    } else if (m[7]) {
      matrices.push(ctm);
    } else {
      const nextCm = m.slice(1, 7).map(Number);
      ctm = composeMatrix(ctm, nextCm);
    }
  }
  return matrices;
}

/**
 * Apply 2D affine matrix `[a, b, c, d, e, f]` to local point `(u, v)`.
 * Note: `pdf-lib`'s `drawPage({ width, height, x, y, rotate })` emits `[a, b, c, d, e, f] cm`
 * mapping normalized/page space `(u, v)` -> `(a*u + c*v + e, b*u + d*v + f)`.
 */
function applyMatrix([a, b, c, d, e, f], u, v) {
  return {
    x: a * u + c * v + e,
    y: b * u + d * v + f,
  };
}

test('CCT-01: computeBackPlacementRotation covers all [0, 90, 180, 270] rotations for workAndTurn & workAndTumble', () => {
  assert.equal(CARD_FLIP_AXES.HEAD_TO_HEAD, 'head_to_head');
  assert.equal(CARD_FLIP_AXES.HEAD_TO_FOOT, 'head_to_foot');

  // 1. Head-to-Head (standard card turn / long_edge)
  // workAndTurn: (360 - rot) % 360 -> 0->0, 90->270, 180->180, 270->90
  assert.equal(computeBackPlacementRotation(0, 'workAndTurn', 'head_to_head'), 0);
  assert.equal(computeBackPlacementRotation(90, 'workAndTurn', 'head_to_head'), 270);
  assert.equal(computeBackPlacementRotation(180, 'workAndTurn', 'head_to_head'), 180);
  assert.equal(computeBackPlacementRotation(270, 'workAndTurn', 'head_to_head'), 90);

  // workAndTumble: (180 - rot + 360) % 360 -> 0->180, 90->90, 180->0, 270->270
  assert.equal(computeBackPlacementRotation(0, 'workAndTumble', 'head_to_head'), 180);
  assert.equal(computeBackPlacementRotation(90, 'workAndTumble', 'head_to_head'), 90);
  assert.equal(computeBackPlacementRotation(180, 'workAndTumble', 'head_to_head'), 0);
  assert.equal(computeBackPlacementRotation(270, 'workAndTumble', 'head_to_head'), 270);

  // 2. Head-to-Foot (calendar / vertical tent-card flip / short_edge -> +180°)
  assert.equal(computeBackPlacementRotation(0, 'workAndTurn', 'head_to_foot'), 180);
  assert.equal(computeBackPlacementRotation(90, 'workAndTurn', 'head_to_foot'), 90);
  assert.equal(computeBackPlacementRotation(180, 'workAndTurn', 'head_to_foot'), 0);
  assert.equal(computeBackPlacementRotation(270, 'workAndTurn', 'head_to_foot'), 270);

  assert.equal(computeBackPlacementRotation(0, 'workAndTumble', 'head_to_foot'), 0);
  assert.equal(computeBackPlacementRotation(90, 'workAndTumble', 'head_to_foot'), 270);
  assert.equal(computeBackPlacementRotation(180, 'workAndTumble', 'head_to_foot'), 180);
  assert.equal(computeBackPlacementRotation(270, 'workAndTumble', 'head_to_foot'), 90);

  // Alias support ('long_edge' / 'short_edge')
  assert.equal(computeBackPlacementRotation(90, 'workAndTurn', 'long_edge'), 270);
  assert.equal(computeBackPlacementRotation(90, 'workAndTurn', 'short_edge'), 90);
});

test('CCT-02: Real 2-sided 90x54 Namecard Dutch-Cut on 325x430mm aligns 0° & 90° cards Head-to-Head in exported PDF (workAndTurn & workAndTumble)', async () => {
  // 90x54mm trim + 1.5mm bleed each side = 93x57mm source PDF
  const { file, pagesMeta } = await createMockSourcePdfFile({
    pageCount: 2,
    mediaWmm: 93,
    mediaHmm: 57,
    fileName: 'namecard_2sided.pdf',
  });

  for (const duplexMode of ['workAndTurn', 'workAndTumble']) {
    const config = {
      mode: 'namecard',
      paperSizeKey: 'D325x430',
      orientation: 'landscape', // 430 x 325 mm
      layoutType: 'optimal',
      duplexMode,
      collation: 'stepAndRepeat',
      bleedMm: 1.5,
      gutterX: 2,
      gutterY: 2,
      marginTop: 7,
      marginBottom: 7,
      marginLeft: 7,
      marginRight: 7,
      markStyle: 'western',
      markLength: 4,
      markOffset: 2,
      customWorkshopSlug: 'L1106.074 - F300 - 4m2s - Cán màng - Cắt TP',
    };

    const basePlan = computeImpositionPlan(pagesMeta, config);
    // Snapshot original basePlan back rotations to prove non-destructive cloning
    const origBackRots = basePlan.sheets[1].placements.map((p) => p.rotate);

    const plan = enhanceCommercialCutPlan(basePlan, config);

    // Non-destructive guarantee
    assert.deepEqual(
      basePlan.sheets[1].placements.map((p) => p.rotate),
      origBackRots,
      'enhanceCommercialCutPlan must not mutate basePlan in place'
    );

    // Mixed Dutch-Cut summary: 10 primary (0°) + 12 secondary (90°) = 22 cards/sheet
    assert.equal(plan.summary.hasDutchCut, true);
    assert.equal(plan.summary.primaryCount, 10);
    assert.equal(plan.summary.secondaryCount, 12);
    assert.equal(plan.summary.itemsPerSheet, 22);
    assert.equal(plan.sheets.length, 2);

    const frontSheet = plan.sheets[0];
    const backSheet = plan.sheets[1];
    assert.equal(frontSheet.side, 'Front');
    assert.equal(backSheet.side, 'Back');

    // Verify custom workshop slug formatting (Vietnamese + ASCII-safe PDF slug)
    assert.match(frontSheet.workshopSlugVi, /Tờ 1\/1 \(Mặt Trước\)/);
    assert.match(backSheet.workshopSlugVi, /Tờ 1\/1 \(Mặt Sau\)/);
    assert.match(frontSheet.slugText, /L1106\.074.*To 1\/1 \(Mat Truoc\)/);
    assert.match(backSheet.slugText, /L1106\.074.*To 1\/1 \(Mat Sau\)/);

    // Export real 2-page vector PDF via locked pdfExporter.js!
    const pdfBytes = await exportImposedPdf([file], plan, config);
    const outDoc = await PDFDocument.load(pdfBytes);
    assert.equal(outDoc.getPageCount(), 2);

    const sheetWPt = plan.sheetDim.width * MM_TO_PT;
    const sheetHPt = plan.sheetDim.height * MM_TO_PT;
    const mediaWPt = 93 * MM_TO_PT;
    const mediaHPt = 57 * MM_TO_PT;
    const bleedPt = 1.5 * MM_TO_PT;

    const frontMatrices = extractFormDrawMatricesFromPage(outDoc, outDoc.getPage(0));
    const backMatrices = extractFormDrawMatricesFromPage(outDoc, outDoc.getPage(1));
    assert.equal(frontMatrices.length, 22, 'Front PDF page must draw all 22 embedded card XObjects');
    assert.equal(backMatrices.length, 22, 'Back PDF page must draw all 22 embedded card XObjects');

    // Note: pdf-lib `drawPage(embedded, { x, y, width, height, rotate })` builds a `cm` matrix
    // mapping the embedded Form XObject's normalized/media coordinates. Because `embedPages`
    // preserves source page dimensions (mediaWPt x mediaHPt) and `drawPage` scales by (width/mediaW, height/mediaH),
    // the local card HEAD center in XObject space is `(u = mediaWPt / 2, v = mediaHPt - bleedPt)`
    // and the local card FOOT center is `(u = mediaWPt / 2, v = bleedPt)`.
    const headLocal = { u: mediaWPt / 2, v: mediaHPt - bleedPt };
    const footLocal = { u: mediaWPt / 2, v: bleedPt };

    for (let i = 0; i < 22; i++) {
      const fHead = applyMatrix(frontMatrices[i], headLocal.u, headLocal.v);
      const fFoot = applyMatrix(frontMatrices[i], footLocal.u, footLocal.v);
      const bHead = applyMatrix(backMatrices[i], headLocal.u, headLocal.v);
      const bFoot = applyMatrix(backMatrices[i], footLocal.u, footLocal.v);

      // Physical sheet flip transform in PDF page coordinates (origin bottom-left):
      // - workAndTurn flips left<->right: X_back = sheetWPt - X_front, Y_back = Y_front
      // - workAndTumble flips top<->bottom: X_back = X_front, Y_back = sheetHPt - Y_front
      const expectedBackHeadX = duplexMode === 'workAndTurn' ? sheetWPt - fHead.x : fHead.x;
      const expectedBackHeadY = duplexMode === 'workAndTurn' ? fHead.y : sheetHPt - fHead.y;
      const expectedBackFootX = duplexMode === 'workAndTurn' ? sheetWPt - fFoot.x : fFoot.x;
      const expectedBackFootY = duplexMode === 'workAndTurn' ? fFoot.y : sheetHPt - fFoot.y;

      const slotRot = frontSheet.placements[i].rotate;
      assert.ok(
        Math.hypot(bHead.x - expectedBackHeadX, bHead.y - expectedBackHeadY) < 0.05,
        `[${duplexMode}] Card #${i} (frontRot=${slotRot}°) HEAD mismatch: Back=(${bHead.x.toFixed(2)}, ${bHead.y.toFixed(2)}) vs Expected=(${expectedBackHeadX.toFixed(2)}, ${expectedBackHeadY.toFixed(2)})`
      );
      assert.ok(
        Math.hypot(bFoot.x - expectedBackFootX, bFoot.y - expectedBackFootY) < 0.05,
        `[${duplexMode}] Card #${i} (frontRot=${slotRot}°) FOOT mismatch`
      );
    }

    // Also verify head_to_foot (calendar / vertical tent-card flip): Back HEAD aligns with physical Front FOOT!
    const htfPlan = enhanceCommercialCutPlan(basePlan, {
      ...config,
      cardFlipAxis: CARD_FLIP_AXES.HEAD_TO_FOOT,
    });
    const htfBytes = await exportImposedPdf([file], htfPlan, config);
    const htfDoc = await PDFDocument.load(htfBytes);
    const htfFrontM = extractFormDrawMatricesFromPage(htfDoc, htfDoc.getPage(0));
    const htfBackM = extractFormDrawMatricesFromPage(htfDoc, htfDoc.getPage(1));
    for (let i = 0; i < 22; i++) {
      const fFoot = applyMatrix(htfFrontM[i], footLocal.u, footLocal.v);
      const bHead = applyMatrix(htfBackM[i], headLocal.u, headLocal.v);
      const expX = duplexMode === 'workAndTurn' ? sheetWPt - fFoot.x : fFoot.x;
      const expY = duplexMode === 'workAndTurn' ? fFoot.y : sheetHPt - fFoot.y;
      assert.ok(
        Math.hypot(bHead.x - expX, bHead.y - expY) < 0.05,
        `[${duplexMode} head_to_foot] Card #${i} Back HEAD must align with physical Front FOOT`
      );
    }
  }
});

test('CCT-03: computeDutchCutSplitLineMm locates exact 1st-stage separating guillotine cut line', () => {
  const pagesMeta = [
    { mediaWmm: 93, mediaHmm: 57, trimWmm: 93, trimHmm: 57, hasExplicitTrimBox: false },
    { mediaWmm: 93, mediaHmm: 57, trimWmm: 93, trimHmm: 57, hasExplicitTrimBox: false },
  ];
  const basePlan = computeImpositionPlan(pagesMeta, {
    mode: 'namecard',
    paperSizeKey: 'D325x430',
    orientation: 'landscape',
    layoutType: 'optimal',
    duplexMode: 'workAndTurn',
    bleedMm: 1.5,
    gutterX: 2,
    gutterY: 2,
    marginTop: 7,
    marginBottom: 7,
    marginLeft: 7,
    marginRight: 7,
  });

  const enhanced = enhanceCommercialCutPlan(basePlan, { duplexMode: 'workAndTurn' });
  const frontSplit = enhanced.sheets[0].dutchSplitLineMm;
  const backSplit = enhanced.sheets[1].dutchSplitLineMm;

  assert.ok(frontSplit && frontSplit.active === true);
  assert.equal(frontSplit.axis, 'vertical');
  assert.equal(frontSplit.labelVi, 'NHÁT DAO 1 (Tách khối xoay 90°)');
  assert.equal(frontSplit.y1, 0);
  assert.equal(frontSplit.y2, 325);

  // Verify every 0° card lies strictly LEFT of frontSplit.posMm and every 90° card lies strictly RIGHT
  for (const p of enhanced.sheets[0].placements) {
    if (p.rotate % 180 === 0) {
      assert.ok(p.x + p.trimW <= frontSplit.posMm, '0° block must sit left of vertical split line');
    } else {
      assert.ok(p.x >= frontSplit.posMm, '90° block must sit right of vertical split line');
    }
  }

  // On workAndTurn Back sheet, the mirrored split line mirrors cleanly to sheetW - frontSplit.posMm
  assert.ok(backSplit && backSplit.active === true);
  assert.equal(backSplit.axis, 'vertical');
  assert.ok(Math.abs(backSplit.posMm - (430 - frontSplit.posMm)) < 0.05);

  // Horizontal split synthetic check
  const horizSplit = computeDutchCutSplitLineMm(
    [
      { x: 10, y: 10, trimW: 90, trimH: 54, rotate: 0 },
      { x: 10, y: 66, trimW: 54, trimH: 90, rotate: 90 },
    ],
    325,
    430
  );
  assert.ok(horizSplit && horizSplit.active === true);
  assert.equal(horizSplit.axis, 'horizontal');
  assert.equal(horizSplit.posMm, 65);
  assert.equal(horizSplit.x1, 0);
  assert.equal(horizSplit.x2, 325);

  // Uniform grid returns null
  const uniformNull = computeDutchCutSplitLineMm(
    [
      { x: 10, y: 10, trimW: 90, trimH: 54, rotate: 0 },
      { x: 102, y: 10, trimW: 90, trimH: 54, rotate: 0 },
    ],
    325,
    430
  );
  assert.equal(uniformNull, null);
});

test('CCT-04: expandPagesForMultiPart + remapPlanPageIndices (repeatEachPage=3 + cutAndStack) yields 3-part NCR stacks with zero PDF duplication', async () => {
  // 4 distinct A5 invoice pages (148x210mm) repeated 3 times (3 liên = 12 logical sheets) on 4-up 325x430mm
  const { file, pagesMeta } = await createMockSourcePdfFile({
    pageCount: 4,
    mediaWmm: 148,
    mediaHmm: 210,
    fileName: 'invoice_a5_4nums.pdf',
  });

  // repeatEachPage = 1 passthrough check
  const noOp = expandPagesForMultiPart(pagesMeta, { repeatEachPage: 1, isDuplex: false });
  assert.equal(noOp.expandedPagesMeta, pagesMeta);
  assert.deepEqual(noOp.pageIndexMap, [0, 1, 2, 3]);

  // 3 liên Simplex + Cut & Stack
  const { expandedPagesMeta, pageIndexMap } = expandPagesForMultiPart(pagesMeta, {
    repeatEachPage: 3,
    isDuplex: false,
  });
  assert.equal(expandedPagesMeta.length, 12);
  assert.deepEqual(pageIndexMap, [0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3]);

  const config = {
    mode: 'namecard',
    paperSizeKey: 'D325x430',
    orientation: 'landscape',
    layoutType: 'optimal',
    duplexMode: 'simplex',
    collation: 'cutAndStack',
    targetTrimW: 148,
    targetTrimH: 210,
    gutterX: 0,
    gutterY: 0,
    bleedMm: 0,
    marginTop: 5,
    marginBottom: 5,
    marginLeft: 5,
    marginRight: 5,
  };

  const rawPlan = computeImpositionPlan(expandedPagesMeta, config);
  const remappedPlan = enhanceCommercialCutPlan(remapPlanPageIndices(rawPlan, pageIndexMap), config);

  assert.equal(remappedPlan.summary.itemsPerSheet, 4);
  assert.equal(remappedPlan.sheets.length, 3, '12 expanded pages at 4-up -> 3 physical sheets');

  // Verify Cut & Stack order down each of the 4 slot stacks top-to-bottom across the 3 sheets!
  // Reading stack 0 (top->bottom), stack 1, stack 2, stack 3 must produce [0,0,0, 1,1,1, 2,2,2, 3,3,3]!
  const stackedOrder = [];
  for (let slot = 0; slot < 4; slot++) {
    for (let s = 0; s < 3; s++) {
      const idx = remappedPlan.sheets[s].placements[slot].pageIndex;
      assert.ok(idx >= 0 && idx < 4, 'Remapped pageIndex must point into real 4-page source PDF');
      stackedOrder.push(idx);
    }
  }
  assert.deepEqual(stackedOrder, [0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3]);

  // Verify exportImposedPdf succeeds directly against the un-duplicated 4-page source PDF!
  const outBytes = await exportImposedPdf([file], remappedPlan, config);
  const outDoc = await PDFDocument.load(outBytes);
  assert.equal(outDoc.getPageCount(), 3);

  // Duplex pair expansion check: 2 pairs ([0,1], [2,3]) x 3 liên
  const duplexExp = expandPagesForMultiPart(pagesMeta, { repeatEachPage: 3, isDuplex: true });
  assert.deepEqual(duplexExp.pageIndexMap, [0, 1, 0, 1, 0, 1, 2, 3, 2, 3, 2, 3]);
});

test('CCT-05: injectBatchSlipSheetsPdf preserves duplex even-page parity & exportChunkedPdfFiles never splits Front/Back duplex pairs', async () => {
  // Build a 10-page imposed duplex PDF (= 5 physical duplex sheets: S1..S5)
  const srcDoc = await PDFDocument.create();
  for (let i = 0; i < 10; i++) {
    srcDoc.addPage([430 * MM_TO_PT, 325 * MM_TO_PT]);
  }
  const duplexImposedBytes = await srcDoc.save();

  // Load real bundled Vietnamese TTF font from public/fonts/ to test Unicode Vietnamese Slip Sheet
  const fontsDir = path.join(ROOT, 'public', 'fonts');
  const fsLoader = (fileName) => fs.readFileSync(path.join(fontsDir, fileName));

  // 1. Duplex Batch Slip Sheets: 5 physical sheets, sheetsPerBatch = 2 -> 3 batches (2 + 2 + 1 sheets)
  // Each slip sheet adds 2 PDF pages (Front + Back) so duplex parity stays 100% intact: 10 + 3*2 = 16 pages!
  const slipDuplex = await injectBatchSlipSheetsPdf(duplexImposedBytes, {
    sheetsPerBatch: 2,
    isDuplex: true,
    orderCode: 'L2809 - Hóa đơn 3 liên Đỏ/Vàng/Xanh',
    repeatParts: 3,
    itemsPerSheet: 4,
    fontOptions: { fsLoader },
    timestamp: '2026-12-08 08:30:00',
  });

  assert.equal(slipDuplex.batchCount, 3);
  assert.equal(slipDuplex.slipSheetsInserted, 3);
  assert.equal(slipDuplex.totalPages, 16);
  assert.equal(slipDuplex.totalPages % 2, 0, 'Duplex output with slip sheets must remain strictly even');

  const slipDoc = await PDFDocument.load(slipDuplex.pdfBytes);
  assert.equal(slipDoc.getPageCount(), 16);

  // Also test Simplex + ASCII fallback (without fontOptions in Node) to prove WinAnsi fallback never crashes
  const slipSimplexFallback = await injectBatchSlipSheetsPdf(duplexImposedBytes, {
    sheetsPerBatch: 4,
    isDuplex: false,
    orderCode: 'L9999 - Phiếu xuất kho Tiếng Việt có dấu',
    repeatParts: 2,
    itemsPerSheet: 2,
  });
  assert.equal(slipSimplexFallback.batchCount, 3); // 10 simplex sheets / 4 = 3 batches (4 + 4 + 2)
  assert.equal(slipSimplexFallback.slipSheetsInserted, 3);
  assert.equal(slipSimplexFallback.totalPages, 13); // 10 + 3 = 13

  // 2. RIP-Safe Chunked PDF Export: odd maxPagesPerChunk = 5 on 16-page duplex PDF
  // Must round 5 -> 4 even pages per chunk -> 4 chunks of [4, 4, 4, 4] pages, never splitting a Front/Back pair!
  const chunks = await exportChunkedPdfFiles(slipDuplex.pdfBytes, {
    maxPagesPerChunk: 5,
    isDuplex: true,
    baseFileName: 'Don_NCR_A5.pdf',
  });

  assert.equal(chunks.length, 4);
  for (let c = 0; c < chunks.length; c++) {
    const ch = chunks[c];
    assert.equal(ch.partIndex, c + 1);
    assert.equal(ch.totalParts, 4);
    assert.equal(ch.fileName, `Don_NCR_A5_Phan_0${c + 1}.pdf`);
    assert.equal(ch.startPage % 2, 1, 'Every duplex chunk must start on an odd 1-based Front page');
    assert.equal(ch.endPage % 2, 0, 'Every duplex chunk must end on an even 1-based Back page');
    const cDoc = await PDFDocument.load(ch.bytes);
    assert.equal(cDoc.getPageCount(), 4);
  }
});

test('CCT-06: quickImpositionPresets preserves all existing presets/exports and exposes the 2 new Pro presets', () => {
  assert.equal(typeof computeSheetwiseLayout, 'function');
  assert.equal(typeof splitSheetwisePlatesPdf, 'function');

  const ids = QUICK_IMPOSITION_PRESETS.map((p) => p.id);
  for (const existingId of ['quick_r4', 'grid_namecard_90x54', 'grid_flyer_a5', 'grid_voucher_dl']) {
    assert.ok(ids.includes(existingId), `Existing preset ${existingId} must remain intact`);
  }

  const dutchPreset = QUICK_IMPOSITION_PRESETS.find((p) => p.id === 'monkey_dutch_namecard_2sided');
  assert.ok(dutchPreset);
  assert.equal(dutchPreset.label, 'Monkey / Dutch Cut Namecard 2 mặt (90×54)');
  assert.equal(dutchPreset.settings.paperSizeKey, 'D325x430');
  assert.equal(dutchPreset.settings.layoutType, 'optimal');
  assert.equal(dutchPreset.settings.duplexMode, 'workAndTurn');
  assert.equal(dutchPreset.settings.gutterX, 2);
  assert.equal(dutchPreset.settings.gutterY, 2);
  assert.equal(dutchPreset.settings.bleedMm, 1.5);

  const ncrPreset = QUICK_IMPOSITION_PRESETS.find((p) => p.id === 'ncr_invoice_a5_2part');
  assert.ok(ncrPreset);
  assert.equal(ncrPreset.label, 'Hóa đơn / Phiếu A5 2 Liên (Cut & Stack)');
  assert.equal(ncrPreset.settings.paperSizeKey, 'D325x430');
  assert.equal(ncrPreset.settings.collation, 'cutAndStack');
  assert.equal(ncrPreset.settings.cutRepeatEachPage, 2);
  assert.equal(ncrPreset.settings.targetTrimW, '148');
  assert.equal(ncrPreset.settings.targetTrimH, '210');
  assert.equal(ncrPreset.settings.gutterX, 0);
  assert.equal(ncrPreset.settings.gutterY, 0);
});
