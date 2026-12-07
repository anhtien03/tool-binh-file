import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PDFDocument,
  PDFName,
  PDFArray,
  PDFRawStream,
  decodePDFRawStream,
  rgb,
} from 'pdf-lib';

import {
  EXTENDED_BOOKLET_STYLES,
  BROCHURE_FOLD_TYPES,
  TWO_UP_BOOKLET_MODES,
  computeExtendedBookletPlan,
  exportExtendedBookletPdf,
} from '../resources/js/engine/bookletImpositionExtension.js';

const MM_TO_PT = 72 / 25.4;

function makePagesMeta(count, widthMm = 148, heightMm = 210) {
  return Array.from({ length: count }, () => ({ widthMm, heightMm }));
}

async function createSamplePdfBytes(pageCount, widthMm = 148, heightMm = 210) {
  const doc = await PDFDocument.create();
  const wPt = widthMm * MM_TO_PT;
  const hPt = heightMm * MM_TO_PT;
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([wPt, hPt]);
    page.drawRectangle({
      x: 12,
      y: 12,
      width: Math.max(20, wPt - 24),
      height: Math.max(20, hPt - 24),
      color: rgb(0.15, 0.45, 0.35),
    });
  }
  return await doc.save();
}

function extractPageContentText(pdfDoc, pageIndex) {
  const page = pdfDoc.getPage(pageIndex);
  const contentsRef = page.node.get(PDFName.of('Contents'));
  if (!contentsRef) return '';
  const resolved = pdfDoc.context.lookup(contentsRef);
  const refs = resolved instanceof PDFArray ? resolved.asArray() : [contentsRef];
  const chunks = [];
  for (const ref of refs) {
    const stream = pdfDoc.context.lookup(ref);
    if (stream instanceof PDFRawStream) {
      const decoded = decodePDFRawStream(stream).decode();
      chunks.push(new TextDecoder('latin1').decode(decoded));
    } else if (stream && typeof stream.getContentsString === 'function') {
      chunks.push(stream.getContentsString());
    }
  }
  return chunks.join('\n');
}

test('TWO_UP_BOOKLET_MODES and BROCHURE_FOLD_TYPES expose exact Factory Pro constants', () => {
  assert.deepEqual(TWO_UP_BOOKLET_MODES, {
    OFF: 'off',
    REPEAT_2UP: 'repeat_2up',
    CUT_STACK_2UP: 'cut_stack_2up',
  });
  assert.ok(Object.isFrozen(TWO_UP_BOOKLET_MODES));
  assert.equal(BROCHURE_FOLD_TYPES.ROLL_4, 'roll4');
  assert.equal(BROCHURE_FOLD_TYPES.DOUBLE_PARALLEL, 'doubleParallel');
  assert.ok(Object.isFrozen(BROCHURE_FOLD_TYPES));
});

test('Brochure ROLL_4 (Gấp 4 cuộn) builds [W-4, W-2, W, W] front & mirrored back panels with aligned fold lines', () => {
  // Choose sheet width 394mm so full panel W = (394 + 6) / 4 = 100mm -> [96, 98, 100, 100]
  const plan = computeExtendedBookletPlan({
    pagesMeta: makePagesMeta(8, 100, 210),
    bookletStyle: EXTENDED_BOOKLET_STYLES.BROCHURE,
    brochureFoldType: BROCHURE_FOLD_TYPES.ROLL_4,
    sheetWidthMm: 394,
    sheetHeightMm: 210,
    orientation: 'landscape',
  });

  assert.equal(plan.brochureFoldType, 'roll4');
  assert.equal(plan.sheets.length, 2);
  assert.equal(plan.foldMarksMm.length, 3);
  assert.equal(plan.foldLinesMm.length, 3);

  const front = plan.sheets[0];
  const back = plan.sheets[1];
  assert.deepEqual(front.panelWidthsMm, [96, 98, 100, 100]);
  assert.deepEqual(back.panelWidthsMm, [100, 100, 98, 96]);

  // Verify outer 2 panels = W, panel 3 = W - 2mm, inner tuck panel 4 = W - 4mm
  const W = front.panelWidthsMm[3];
  assert.equal(front.panelWidthsMm[2], W);
  assert.ok(Math.abs(front.panelWidthsMm[1] - (W - 2)) < 0.05);
  assert.ok(Math.abs(front.panelWidthsMm[0] - (W - 4)) < 0.05);

  // Verify panel page assignments: Front [6, 7, 8, 1], Back [2, 3, 4, 5]
  assert.deepEqual(
    front.placements.map((p) => p.panelNumber),
    [6, 7, 8, 1]
  );
  assert.deepEqual(
    back.placements.map((p) => p.panelNumber),
    [2, 3, 4, 5]
  );

  // Back-to-back fold marks mirror across sheet width 394mm
  const mirroredFrontFolds = [...front.foldMarksMm].map((x) => 394 - x).reverse();
  assert.deepEqual(back.foldMarksMm, mirroredFrontFolds);
});

test('Brochure DOUBLE_PARALLEL (Gấp 4 song song) builds [W-2.5, W-1.5, W, W] front & mirrored back panels', () => {
  // Choose sheet width 396mm so full panel W = (396 + 4) / 4 = 100mm -> [97.5, 98.5, 100, 100]
  const plan = computeExtendedBookletPlan({
    pagesMeta: makePagesMeta(8, 100, 210),
    bookletStyle: EXTENDED_BOOKLET_STYLES.BROCHURE,
    brochureFoldType: BROCHURE_FOLD_TYPES.DOUBLE_PARALLEL,
    sheetWidthMm: 396,
    sheetHeightMm: 210,
    orientation: 'landscape',
  });

  assert.equal(plan.brochureFoldType, 'doubleParallel');
  assert.equal(plan.sheets.length, 2);
  assert.equal(plan.foldMarksMm.length, 3);

  const front = plan.sheets[0];
  const back = plan.sheets[1];
  assert.deepEqual(front.panelWidthsMm, [97.5, 98.5, 100, 100]);
  assert.deepEqual(back.panelWidthsMm, [100, 100, 98.5, 97.5]);

  const W = front.panelWidthsMm[3];
  assert.equal(front.panelWidthsMm[2], W);
  assert.ok(Math.abs(front.panelWidthsMm[1] - (W - 1.5)) < 0.05);
  assert.ok(Math.abs(front.panelWidthsMm[0] - (W - 2.5)) < 0.05);

  const mirroredFrontFolds = [...front.foldMarksMm].map((x) => 396 - x).reverse();
  assert.deepEqual(back.foldMarksMm, mirroredFrontFolds);
});

test('Spine Milling Allowance (spineMillingMm) clamps to [0, 8] and shifts perfectBound pages outward by 2 * spineMillingMm', () => {
  const baseSpec = {
    pagesMeta: makePagesMeta(16, 148, 210),
    bookletStyle: EXTENDED_BOOKLET_STYLES.PERFECT_BOUND,
    pagesPerSignature: 16,
    sheetWidthMm: 330,
    sheetHeightMm: 240,
    keepOriginalSize: true,
    bookletCreep: 0,
  };

  const plan0 = computeExtendedBookletPlan({ ...baseSpec, spineMillingMm: 0 });
  const plan3 = computeExtendedBookletPlan({ ...baseSpec, spineMillingMm: 3 });
  const planOver = computeExtendedBookletPlan({ ...baseSpec, spineMillingMm: 15 });
  const planNeg = computeExtendedBookletPlan({ ...baseSpec, spineMillingMm: -4 });
  const saddleIgnored = computeExtendedBookletPlan({
    ...baseSpec,
    bookletStyle: EXTENDED_BOOKLET_STYLES.SADDLE_STITCH,
    spineMillingMm: 3,
  });

  assert.equal(plan0.spineMillingMm, 0);
  assert.equal(plan3.spineMillingMm, 3);
  assert.equal(planOver.spineMillingMm, 8, 'Must clamp max spineMillingMm to 8mm');
  assert.equal(planNeg.spineMillingMm, 0, 'Must clamp negative spineMillingMm to 0mm');
  assert.equal(saddleIgnored.spineMillingMm, 0, 'Saddle stitch does not mill the spine');

  const p0Left = plan0.sheets[0].placements[0];
  const p0Right = plan0.sheets[0].placements[1];
  const p3Left = plan3.sheets[0].placements[0];
  const p3Right = plan3.sheets[0].placements[1];

  assert.ok(Math.abs(p3Left.x - (p0Left.x - 3)) < 0.02, 'Left slot shifts left by spineMillingMm');
  assert.ok(Math.abs(p3Right.x - (p0Right.x + 3)) < 0.02, 'Right slot shifts right by spineMillingMm');
  assert.ok(
    Math.abs(p3Right.x - (p3Left.x + p3Left.trimW) - 6) < 0.02,
    'Center milling strip equals 2 * spineMillingMm (6mm)'
  );
  assert.equal(plan3.sheets[0].spineMillingMm, 3);
  assert.equal(plan3.sheets[0].millingZoneMm?.widthMm, 6);
});

test('2-Up Gang Booklet REPEAT_2UP duplicates each spread in top and bottom halves with centerSplitLineMm', () => {
  const plan = computeExtendedBookletPlan({
    pagesMeta: makePagesMeta(16, 148, 210),
    bookletStyle: EXTENDED_BOOKLET_STYLES.SADDLE_STITCH,
    twoUpBookletMode: TWO_UP_BOOKLET_MODES.REPEAT_2UP,
    sheetWidthMm: 330,
    sheetHeightMm: 480,
  });

  assert.equal(plan.twoUpActive, true);
  assert.equal(plan.twoUpMode, 'repeat_2up');
  assert.equal(plan.twoUpCannotFitReason, null);
  assert.deepEqual(plan.centerSplitLineMm, { x1: 0, y1: 240, x2: 330, y2: 240 });
  assert.equal(plan.summary.physicalSheets, 4);
  assert.equal(plan.summary.bookletCopiesPerRun, 2);
  assert.equal(plan.sheets.length, 8);

  const s0Front = plan.sheets[0];
  assert.equal(s0Front.placements.length, 4);
  const topSlots = s0Front.placements.filter((p) => p.y < 240);
  const botSlots = s0Front.placements.filter((p) => p.y >= 240);
  assert.equal(topSlots.length, 2);
  assert.equal(botSlots.length, 2);
  assert.deepEqual(
    topSlots.map((p) => p.pageIndex),
    botSlots.map((p) => p.pageIndex),
    'Repeat 2-Up places identical spread pages in top & bottom halves'
  );
  // Symmetric guillotine centering: top spread y=15, bottom spread y=255
  assert.equal(topSlots[0].y, 15);
  assert.equal(botSlots[0].y, 255);
});

test('2-Up Gang Booklet CUT_STACK_2UP halves physical sheet count and preserves exact sequential stack order (even & odd)', () => {
  // 1. Even single-up sheet count: 32-page perfectBound with 8-page signatures -> 8 single-up sheets -> 4 physical sheets
  const planEven = computeExtendedBookletPlan({
    pagesMeta: makePagesMeta(32, 148, 210),
    bookletStyle: EXTENDED_BOOKLET_STYLES.PERFECT_BOUND,
    pagesPerSignature: 8,
    twoUpBookletMode: TWO_UP_BOOKLET_MODES.CUT_STACK_2UP,
    sheetWidthMm: 330,
    sheetHeightMm: 480,
  });

  assert.equal(planEven.twoUpActive, true);
  assert.equal(planEven.twoUpMode, 'cut_stack_2up');
  assert.equal(planEven.summary.singleUpPhysicalSheets, 8);
  assert.equal(planEven.summary.physicalSheets, 4);
  assert.equal(planEven.sheets.length, 8); // 4 Front + 4 Back

  const frontSheets = planEven.sheets.filter((s) => s.side === 'Front');
  const topPileLogical = frontSheets.map(
    (s) => s.placements.find((p) => p.twoUpSlot === 'top')?.logicalSheet
  );
  const bottomPileLogical = frontSheets.map(
    (s) => s.placements.find((p) => p.twoUpSlot === 'bottom')?.logicalSheet
  );
  // Cutting stack in half and placing top stack onto bottom stack yields [1,2,3,4,5,6,7,8]
  assert.deepEqual([...topPileLogical, ...bottomPileLogical], [1, 2, 3, 4, 5, 6, 7, 8]);

  // 2. Odd single-up sheet count: 12-page saddleStitch -> 3 single-up sheets -> ceil(3/2) = 2 physical sheets
  const planOdd = computeExtendedBookletPlan({
    pagesMeta: makePagesMeta(12, 148, 210),
    bookletStyle: EXTENDED_BOOKLET_STYLES.SADDLE_STITCH,
    twoUpBookletMode: TWO_UP_BOOKLET_MODES.CUT_STACK_2UP,
    sheetWidthMm: 330,
    sheetHeightMm: 480,
  });
  assert.equal(planOdd.twoUpActive, true);
  assert.equal(planOdd.summary.singleUpPhysicalSheets, 3);
  assert.equal(planOdd.summary.physicalSheets, 2);

  const oddFronts = planOdd.sheets.filter((s) => s.side === 'Front');
  const oddTop = oddFronts
    .map((s) => s.placements.find((p) => p.twoUpSlot === 'top')?.logicalSheet)
    .filter(Boolean);
  const oddBot = oddFronts
    .map((s) => s.placements.find((p) => p.twoUpSlot === 'bottom')?.logicalSheet)
    .filter(Boolean);
  assert.deepEqual([...oddTop, ...oddBot], [1, 2, 3]);
  // Last sheet bottom half is cleanly padded blank (only 2 placements on top half)
  assert.equal(oddFronts[1].placements.length, 2);
});

test('2-Up Gang Booklet falls back gracefully to 1-Up with Vietnamese explanation when sheet is too small', () => {
  const planTooSmall = computeExtendedBookletPlan({
    pagesMeta: makePagesMeta(16, 148, 210),
    bookletStyle: EXTENDED_BOOKLET_STYLES.SADDLE_STITCH,
    twoUpBookletMode: TWO_UP_BOOKLET_MODES.REPEAT_2UP,
    paperSize: 'A3', // 420 x 297 cannot fit two 296 x 210 spreads (needs >= 300 x 428 mm)
    orientation: 'landscape',
  });

  assert.equal(planTooSmall.twoUpActive, false);
  assert.equal(planTooSmall.centerSplitLineMm, null);
  assert.ok(
    typeof planTooSmall.twoUpCannotFitReason === 'string' &&
      planTooSmall.twoUpCannotFitReason.includes('428'),
    `Expected Vietnamese minimum sheet explanation, got: ${planTooSmall.twoUpCannotFitReason}`
  );
  // Preserves normal 1-up imposition cleanly
  assert.equal(planTooSmall.summary.physicalSheets, 4);
  assert.equal(planTooSmall.sheets[0].placements.length, 2);
});

test('exportExtendedBookletPdf renders stepped spine collation marks (T1..Tn), milling ticks, and 2-Up split line', async () => {
  const srcBytes = await createSamplePdfBytes(24, 148, 210);

  // 1. 1-Up Perfect Bound (3 signatures of 8 pages) with spineMillingMm = 2.5 and drawSignatureSpineMarks = true
  const outWithMarks = await exportExtendedBookletPdf({
    sourcePdfBytes: srcBytes,
    bookletStyle: EXTENDED_BOOKLET_STYLES.PERFECT_BOUND,
    pagesPerSignature: 8,
    spineMillingMm: 2.5,
    bleedMm: 2,
    drawSignatureSpineMarks: true,
    sheetWidthMm: 330,
    sheetHeightMm: 240,
    keepOriginalSize: true,
  });
  const docWithMarks = await PDFDocument.load(outWithMarks);
  // 24 pages / 4 = 6 physical sheets = 12 PDF sides
  assert.equal(docWithMarks.getPageCount(), 12);

  // Outermost Front sheets of Tép 1, 2, 3 are PDF pages 0, 4, 8
  const p0Stream = extractPageContentText(docWithMarks, 0);
  const p1BackStream = extractPageContentText(docWithMarks, 1);
  const p4Stream = extractPageContentText(docWithMarks, 4);
  const p8Stream = extractPageContentText(docWithMarks, 8);

  // Hex or literal text for T1 (5431), T2 (5432), T3 (5433) + dashed milling ticks
  assert.ok(p0Stream.includes('<5431>') || p0Stream.includes('(T1)'), 'Sig 1 Front must draw T1 label');
  assert.ok(p4Stream.includes('<5432>') || p4Stream.includes('(T2)'), 'Sig 2 Front must draw T2 label');
  assert.ok(p8Stream.includes('<5433>') || p8Stream.includes('(T3)'), 'Sig 3 Front must draw T3 label');
  assert.ok(
    !p1BackStream.includes('<5431>') && !p1BackStream.includes('(T1)'),
    'Back sheet must NOT draw signature spine collation mark'
  );
  assert.ok(p0Stream.includes(' d\n') || p0Stream.includes(' d '), 'Milling dashed tick marks must be drawn');

  // Verify drawSignatureSpineMarks: false suppresses T1..T3 spine labels
  const outNoMarks = await exportExtendedBookletPdf({
    sourcePdfBytes: srcBytes,
    bookletStyle: EXTENDED_BOOKLET_STYLES.PERFECT_BOUND,
    pagesPerSignature: 8,
    spineMillingMm: 2.5,
    drawSignatureSpineMarks: false,
    sheetWidthMm: 330,
    sheetHeightMm: 240,
    keepOriginalSize: true,
  });
  const docNoMarks = await PDFDocument.load(outNoMarks);
  const p0NoMarkStream = extractPageContentText(docNoMarks, 0);
  assert.ok(
    !p0NoMarkStream.includes('<5431>') && !p0NoMarkStream.includes('(T1)'),
    'drawSignatureSpineMarks=false must omit T1 spine mark'
  );

  // 2. 2-Up Cut & Stack PDF export (positional 3-arg signature matching exportImposedPdf)
  const twoUpPlan = computeExtendedBookletPlan({
    pagesMeta: makePagesMeta(24, 148, 210),
    bookletStyle: EXTENDED_BOOKLET_STYLES.PERFECT_BOUND,
    pagesPerSignature: 8,
    spineMillingMm: 2,
    twoUpBookletMode: TWO_UP_BOOKLET_MODES.CUT_STACK_2UP,
    drawSignatureSpineMarks: true,
    sheetWidthMm: 330,
    sheetHeightMm: 480,
  });
  const outTwoUp = await exportExtendedBookletPdf([srcBytes], twoUpPlan, {
    bleedMm: 2,
    spineMillingMm: 2,
    twoUpBookletMode: TWO_UP_BOOKLET_MODES.CUT_STACK_2UP,
    drawSignatureSpineMarks: true,
  });
  const docTwoUp = await PDFDocument.load(outTwoUp);
  // 6 single-up sheets -> 3 physical 2-up sheets -> 6 PDF sides
  assert.equal(docTwoUp.getPageCount(), 6);
  const firstTwoUpPage = docTwoUp.getPage(0);
  assert.ok(Math.abs(firstTwoUpPage.getWidth() / MM_TO_PT - 330) < 0.05);
  assert.ok(Math.abs(firstTwoUpPage.getHeight() / MM_TO_PT - 480) < 0.05);

  const twoUpFront0Stream = extractPageContentText(docTwoUp, 0);
  // Top half of sheet 0 is Sig 1 (sheet 0), Bottom half of sheet 0 is Sig 2 inner or Sig 2/3 -> check dashed center split line `[4.5 3] 0 d`
  assert.ok(
    twoUpFront0Stream.includes('[4.5 3]') || twoUpFront0Stream.includes('4.5 3'),
    '2-Up PDF must render dashed center guillotine split line'
  );
});
