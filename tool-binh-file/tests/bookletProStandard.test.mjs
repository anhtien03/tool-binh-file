import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';

import {
  EXTENDED_BOOKLET_STYLES,
  CREEP_DIRECTIONS,
  VALID_SIGNATURE_PAGE_COUNTS,
  computeExtendedBookletPlan,
  applyBookletPageNumbersPdf,
  splitBookletBodyAndCoverPdf,
} from '../resources/js/engine/bookletImpositionExtension.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const pdfEditorSrc = fs.readFileSync(
  path.join(ROOT, 'resources', 'js', 'components', 'PdfEditor.jsx'),
  'utf8'
);

test('Flexible signature sizes include 3-sheet (12p C150), 5-sheet (20p), and 6-sheet (24p) with collation marks', () => {
  assert.deepEqual([...VALID_SIGNATURE_PAGE_COUNTS], [4, 8, 12, 16, 20, 24, 32]);

  const plan72 = computeExtendedBookletPlan({
    pagesMeta: Array.from({ length: 72 }, () => ({ widthMm: 148, heightMm: 210 })),
    bookletStyle: EXTENDED_BOOKLET_STYLES.PERFECT_BOUND,
    pagesPerSignature: 12, // 3 sheets / signature (C150)
    sheetWidthMm: 440,
    sheetHeightMm: 323,
  });

  assert.equal(plan72.signatureCount, 6);
  assert.equal(plan72.summary.physicalSheets, 18);
  assert.equal(plan72.sheets[0].placements[0].pageIndex, 11); // Page 12 on left
  assert.equal(plan72.sheets[0].placements[1].pageIndex, 0);  // Page 1 on right
  assert.ok(plan72.sheets[0].collationMarkMm, 'Outermost front sheet of sig 1 must carry collationMarkMm');
  assert.equal(plan72.sheets[0].collationMarkMm.signatureIndex, 1);
  // Signature 2 outermost front sheet is sheet index 6 (3 physical sheets * 2 sides)
  assert.ok(plan72.sheets[6].collationMarkMm, 'Outermost front sheet of sig 2 must carry collationMarkMm');
  assert.ok(plan72.sheets[6].collationMarkMm.yMm > plan72.sheets[0].collationMarkMm.yMm, 'Collation mark must step down');
});

test('Creep Inward vs Outward shifts opposite directions and warns when total creep > 2mm', () => {
  const base = {
    pagesMeta: Array.from({ length: 48 }, () => ({ widthMm: 148, heightMm: 210 })),
    bookletStyle: EXTENDED_BOOKLET_STYLES.SADDLE_STITCH,
    bookletCreep: 0.25, // 11 * 0.25 = 2.75mm > 2mm
    sheetWidthMm: 420,
    sheetHeightMm: 297,
  };
  const inward = computeExtendedBookletPlan({ ...base, creepDirection: CREEP_DIRECTIONS.INWARD });
  const outward = computeExtendedBookletPlan({ ...base, creepDirection: CREEP_DIRECTIONS.OUTWARD });

  assert.ok(inward.warnings.some((w) => w.includes('Creep') && w.includes('2 mm')));
  const innerSheetIdx = 10; // inner sheet where creepShift > 0
  assert.ok(
    inward.sheets[innerSheetIdx].placements[0].x > outward.sheets[innerSheetIdx].placements[0].x,
    'Inward shifts left page right (+), Outward shifts left page left (-)'
  );
});

test('N-up Book (Offset 8-Up / 16p) rotates top row 180 degrees and keeps bottom row upright', () => {
  const plan = computeExtendedBookletPlan({
    pagesMeta: Array.from({ length: 16 }, () => ({ widthMm: 148, heightMm: 210 })),
    bookletStyle: EXTENDED_BOOKLET_STYLES.NUP_BOOK,
    nupPerSide: 8,
    bindingGutterMm: 2,
    otherGutterMm: 4,
    sheetWidthMm: 700,
    sheetHeightMm: 500,
  });

  assert.equal(plan.summary.physicalSheets, 1);
  assert.equal(plan.sheets.length, 2);
  assert.equal(plan.sheets[0].placements.length, 8);
  const topRow = plan.sheets[0].placements.slice(0, 4);
  const botRow = plan.sheets[0].placements.slice(4, 8);
  assert.ok(topRow.every((p) => p.rotate === 180));
  assert.ok(botRow.every((p) => p.rotate === 0));
  assert.ok(plan.sheets[0].collationMarkMm);
});

test('applyBookletPageNumbersPdf and splitBookletBodyAndCoverPdf work cleanly on real PDFs', async () => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 10; i++) doc.addPage([300, 420]);
  const bytes = await doc.save();

  const numbered = await applyBookletPageNumbersPdf(bytes, {
    startNumber: 1,
    skipFrontPages: 2,
    skipBackPages: 2,
    prefix: 'Trang ',
    position: 'bottomOuter',
  });
  const numDoc = await PDFDocument.load(numbered);
  assert.equal(numDoc.getPageCount(), 10);

  const split = await splitBookletBodyAndCoverPdf(bytes, { coverFrontCount: 2, coverBackCount: 2 });
  assert.equal(split.bodyPageCount, 6);
  assert.equal(split.coverPageCount, 4);
  assert.equal((await PDFDocument.load(split.bodyBytes)).getPageCount(), 6);
  assert.equal((await PDFDocument.load(split.coverBytes)).getPageCount(), 4);
});

test('PdfEditor.jsx wires 12p C150 signatures, N-up Book, Creep Inward/Outward, Auto Page Numbers & Split Body/Cover', () => {
  assert.ok(pdfEditorSrc.includes('3 tờ (12 trang / tép · C150)'));
  assert.ok(pdfEditorSrc.includes('EXTENDED_BOOKLET_STYLES.NUP_BOOK'));
  assert.ok(pdfEditorSrc.includes('CREEP_DIRECTIONS.OUTWARD'));
  assert.ok(pdfEditorSrc.includes('Tự động đánh số trang (UTF-8)'));
  assert.ok(pdfEditorSrc.includes('data-testid="booklet-split-body-cover-btn"'));
});
