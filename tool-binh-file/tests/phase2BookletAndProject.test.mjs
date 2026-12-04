import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';

import {
  EXTENDED_BOOKLET_STYLES,
  BROCHURE_FOLD_TYPES,
  detectCoverFileIndices,
  getDuplexFlipInstruction,
  computeExtendedBookletPlan,
} from '../resources/js/engine/bookletImpositionExtension.js';
import { exportBlankCoverTemplatePdf } from '../resources/js/engine/bookletCoverExtension.js';
import {
  PROJECT_SCHEMA_VERSION,
  parseStoreZip,
  packPrintKitProject,
  unpackPrintKitProject,
} from '../resources/js/engine/projectArchive.js';

const MM_TO_PT = 72 / 25.4;

function makePages(count, widthMm = 148, heightMm = 210) {
  return Array.from({ length: count }, () => ({ widthMm, heightMm }));
}

test('computeExtendedBookletPlan: 32-page signature perfectBound imposition', () => {
  const plan = computeExtendedBookletPlan({
    pagesMeta: makePages(64, 148, 210),
    bookletStyle: EXTENDED_BOOKLET_STYLES.PERFECT_BOUND,
    pagesPerSignature: 32,
    paperSize: 'A3',
    orientation: 'landscape',
  });

  assert.equal(plan.pagesPerSignature, 32);
  assert.equal(plan.signatureCount, 2);
  assert.equal(plan.summary.physicalSheets, 16);
  assert.equal(plan.sheets.length, 32); // 16 Front + 16 Back
  assert.equal(plan.foldMarksMm.length, 1);

  // Signature 1, Sheet 1 Front: [32, 1] -> 0-based [31, 0]
  const sig1Front = plan.sheets[0];
  assert.equal(sig1Front.side, 'Front');
  assert.equal(sig1Front.signatureIndex, 1);
  assert.deepEqual(
    sig1Front.placements.map((p) => p.pageIndex),
    [31, 0]
  );

  // Signature 1, Sheet 1 Back: [2, 31] -> 0-based [1, 30]
  const sig1Back = plan.sheets[1];
  assert.equal(sig1Back.side, 'Back');
  assert.deepEqual(
    sig1Back.placements.map((p) => p.pageIndex),
    [1, 30]
  );

  // Signature 2, Sheet 9 Front (index 16): [64, 33] -> 0-based [63, 32]
  const sig2Front = plan.sheets[16];
  assert.equal(sig2Front.signatureIndex, 2);
  assert.deepEqual(
    sig2Front.placements.map((p) => p.pageIndex),
    [63, 32]
  );
});

test('computeExtendedBookletPlan: wireO top-bound vertical 2-Up stack with punch margin & optional 180° back flip', () => {
  const planNoFlip = computeExtendedBookletPlan({
    pagesMeta: makePages(8, 210, 148),
    bookletStyle: EXTENDED_BOOKLET_STYLES.WIRE_O,
    bookletBinding: 'top',
    paperSize: 'A3',
    orientation: 'portrait',
    punchMarginMm: 9,
    flipBack180: false,
  });

  assert.equal(planNoFlip.punchMarginMm, 9);
  assert.equal(planNoFlip.summary.physicalSheets, 2);
  assert.equal(planNoFlip.sheets.length, 4);

  const front = planNoFlip.sheets[0];
  const back = planNoFlip.sheets[1];
  assert.equal(front.placements.length, 2);
  // Vertical 2-Up stack: same X, second slot is strictly below first slot with >= punchMarginMm gap
  assert.equal(front.placements[0].x, front.placements[1].x);
  assert.ok(front.placements[1].y >= front.placements[0].y + front.placements[0].trimH + 8.99);
  assert.equal(front.punchZonesMm.length, 2);
  assert.equal(front.punchZonesMm[0].height, 9);
  assert.equal(back.placements[0].rotate, 0);

  // Now enable 180° back-side flip
  const planFlip = computeExtendedBookletPlan({
    pagesMeta: makePages(8, 210, 148),
    bookletStyle: EXTENDED_BOOKLET_STYLES.WIRE_O,
    bookletBinding: 'top',
    paperSize: 'A3',
    orientation: 'portrait',
    punchMarginMm: 9,
    flipBack180: true,
  });
  assert.equal(planFlip.sheets[0].placements[0].rotate, 0);
  assert.equal(planFlip.sheets[1].placements[0].rotate, 180);
  assert.equal(planFlip.sheets[1].placements[1].rotate, 180);
});

test('computeExtendedBookletPlan: brochure bifold, trifoldC (-2mm roll-in), trifoldZ, and gatefold (-2mm flaps)', () => {
  // 1. Bifold
  const bifold = computeExtendedBookletPlan({
    pagesMeta: makePages(4, 148.5, 210),
    bookletStyle: EXTENDED_BOOKLET_STYLES.BROCHURE,
    brochureFoldType: BROCHURE_FOLD_TYPES.BIFOLD,
    paperSize: 'A4',
    orientation: 'landscape',
  });
  assert.equal(bifold.sheets.length, 2);
  assert.equal(bifold.foldMarksMm.length, 1);
  assert.equal(bifold.sheets[0].panelWidthsMm.length, 2);
  assert.equal(bifold.sheets[0].panelWidthsMm[0], bifold.sheets[0].panelWidthsMm[1]);

  // 2. Trifold C-fold with exact -2mm roll-in inner panel compensation
  const trifoldC = computeExtendedBookletPlan({
    pagesMeta: makePages(6, 99, 210),
    bookletStyle: EXTENDED_BOOKLET_STYLES.BROCHURE,
    brochureFoldType: BROCHURE_FOLD_TYPES.TRIFOLD_C,
    paperSize: 'A4',
    orientation: 'landscape',
  });
  assert.equal(trifoldC.sheets.length, 2);
  assert.equal(trifoldC.rollInCompMm, 2);
  assert.equal(trifoldC.foldMarksMm.length, 2);

  const [frontW0, frontW1, frontW2] = trifoldC.sheets[0].panelWidthsMm;
  const [backW0, backW1, backW2] = trifoldC.sheets[1].panelWidthsMm;
  // Front left inner flap is strictly 2mm narrower than standard panels
  assert.ok(Math.abs((frontW1 - frontW0) - 2) < 0.05, `Expected 2mm diff, got ${frontW1 - frontW0}`);
  assert.equal(frontW1, frontW2);
  // Back is mirrored so crease lines match back-to-back
  assert.equal(backW0, frontW2);
  assert.equal(backW2, frontW0);
  assert.ok(Math.abs(frontW0 + frontW1 + frontW2 - 297) < 0.1);

  // 3. Trifold Z-fold (3 equal panels, 0mm roll-in)
  const trifoldZ = computeExtendedBookletPlan({
    pagesMeta: makePages(6, 99, 210),
    bookletStyle: EXTENDED_BOOKLET_STYLES.BROCHURE,
    brochureFoldType: BROCHURE_FOLD_TYPES.TRIFOLD_Z,
    paperSize: 'A4',
    orientation: 'landscape',
  });
  assert.equal(trifoldZ.rollInCompMm, 0);
  assert.equal(trifoldZ.foldMarksMm.length, 2);
  assert.equal(trifoldZ.sheets[0].panelWidthsMm[0], trifoldZ.sheets[0].panelWidthsMm[1]);
  assert.equal(trifoldZ.sheets[0].panelWidthsMm[1], trifoldZ.sheets[0].panelWidthsMm[2]);

  // 4. Gatefold (4 panels, 3 fold marks, outer flaps 2mm narrower than center panels)
  const gatefold = computeExtendedBookletPlan({
    pagesMeta: makePages(8, 105, 297),
    bookletStyle: EXTENDED_BOOKLET_STYLES.BROCHURE,
    brochureFoldType: BROCHURE_FOLD_TYPES.GATEFOLD,
    paperSize: 'A3',
    orientation: 'landscape',
  });
  assert.equal(gatefold.rollInCompMm, 2);
  assert.equal(gatefold.foldMarksMm.length, 3);
  const [g0, g1, g2, g3] = gatefold.sheets[0].panelWidthsMm;
  assert.equal(g0, g3);
  assert.equal(g1, g2);
  assert.ok(Math.abs((g1 - g0) - 2) < 0.05, `Expected 2mm gatefold flap diff, got ${g1 - g0}`);
  assert.ok(Math.abs(g0 + g1 + g2 + g3 - 420) < 0.1);
});

test('computeExtendedBookletPlan: zine8 produces slitLineMm center cut and dashed foldLinesMm', () => {
  const plan = computeExtendedBookletPlan({
    pagesMeta: makePages(8, 105, 148),
    bookletStyle: EXTENDED_BOOKLET_STYLES.ZINE_8,
    paperSize: 'A3',
    orientation: 'landscape',
  });

  assert.equal(plan.sheets.length, 1);
  assert.equal(plan.sheets[0].side, 'Simplex');
  assert.equal(plan.sheets[0].placements.length, 8);
  assert.ok(plan.slitLineMm, 'Expected slitLineMm metadata');
  assert.equal(plan.slitLineMm.axis, 'horizontal');
  assert.ok(plan.slitLineMm.x2 > plan.slitLineMm.x1);
  assert.equal(plan.slitLineMm.y1, plan.slitLineMm.y2);

  // 3 vertical folds + 2 outer horizontal folds = 5 dashed fold lines
  assert.equal(plan.foldLinesMm.length, 5);
  assert.equal(plan.foldLinesMm.filter((l) => l.axis === 'vertical').length, 3);
  assert.equal(plan.foldLinesMm.filter((l) => l.axis === 'horizontal').length, 2);
  assert.equal(plan.foldMarksMm.length, 3);
});

test('detectCoverFileIndices matches Vietnamese & English cover filenames non-destructively', () => {
  const files = [
    { name: '01_ruot_sach.pdf' },
    { name: 'Bìa 1.pdf' },
    { name: 'cover_front.pdf' },
    { name: 'feedback_report.pdf' },
    { name: 'uncovered_notes.pdf' },
    { name: 'bia-sau.pdf' },
    { name: 'Back.pdf' },
  ];
  const snapshot = files.map((f) => f.name);
  const res = detectCoverFileIndices(files);

  assert.deepEqual(res.coverFileIndices, [1, 2, 5, 6]);
  assert.deepEqual(res.matchedNames, ['Bìa 1.pdf', 'cover_front.pdf', 'bia-sau.pdf', 'Back.pdf']);
  // Input array was not mutated
  assert.deepEqual(files.map((f) => f.name), snapshot);
});

test('getDuplexFlipInstruction returns accurate Short-Edge / Long-Edge Vietnamese guidance', () => {
  const landscapeLeft = getDuplexFlipInstruction({
    bookletStyle: EXTENDED_BOOKLET_STYLES.SADDLE_STITCH,
    bookletBinding: 'left',
    orientation: 'landscape',
  });
  assert.equal(landscapeLeft.flipEdge, 'short');
  assert.match(landscapeLeft.titleVi, /Lật cạnh ngắn \(Short-Edge\)/);

  const landscapeTop = getDuplexFlipInstruction({
    bookletStyle: EXTENDED_BOOKLET_STYLES.WIRE_O,
    bookletBinding: 'top',
    orientation: 'landscape',
  });
  assert.equal(landscapeTop.flipEdge, 'long');
  assert.match(landscapeTop.titleVi, /Lật cạnh dài \(Long-Edge\)/);

  const portraitLeft = getDuplexFlipInstruction({
    bookletStyle: EXTENDED_BOOKLET_STYLES.PERFECT_BOUND,
    bookletBinding: 'left',
    orientation: 'portrait',
  });
  assert.equal(portraitLeft.flipEdge, 'long');
  assert.match(portraitLeft.titleVi, /Lật cạnh dài \(Long-Edge\)/);

  const portraitTop = getDuplexFlipInstruction({
    bookletStyle: EXTENDED_BOOKLET_STYLES.WIRE_O,
    bookletBinding: 'top',
    orientation: 'portrait',
  });
  assert.equal(portraitTop.flipEdge, 'short');
  assert.match(portraitTop.titleVi, /Lật cạnh ngắn \(Short-Edge\)/);
});

test('exportBlankCoverTemplatePdf produces valid PDF with exact spread width (2*trimW + spine + 2*bleed)', async () => {
  const trimWmm = 148;
  const trimHmm = 210;
  const spineMm = 12.5;
  const bleedMm = 3;
  const hingeOffsetMm = 6;

  const pdfBytes = await exportBlankCoverTemplatePdf({
    trimWmm,
    trimHmm,
    spineMm,
    bleedMm,
    hingeOffsetMm,
  });

  assert.ok(pdfBytes instanceof Uint8Array);
  assert.ok(pdfBytes.byteLength > 500);
  // Valid PDF header
  const header = new TextDecoder().decode(pdfBytes.subarray(0, 5));
  assert.equal(header, '%PDF-');

  const doc = await PDFDocument.load(pdfBytes);
  assert.equal(doc.getPageCount(), 1);

  const page = doc.getPage(0);
  const { width, height } = page.getSize();
  const actualWmm = width / MM_TO_PT;
  const actualHmm = height / MM_TO_PT;

  const expectedSpreadWmm = 2 * trimWmm + spineMm + 2 * bleedMm; // 314.5 mm
  const expectedSpreadHmm = trimHmm + 2 * bleedMm; // 216 mm

  assert.ok(Math.abs(actualWmm - expectedSpreadWmm) < 0.05, `Expected width ${expectedSpreadWmm}mm, got ${actualWmm}mm`);
  assert.ok(Math.abs(actualHmm - expectedSpreadHmm) < 0.05, `Expected height ${expectedSpreadHmm}mm, got ${actualHmm}mm`);

  const trimBox = page.getTrimBox();
  assert.ok(Math.abs(trimBox.width / MM_TO_PT - (2 * trimWmm + spineMm)) < 0.05);
  assert.ok(Math.abs(trimBox.height / MM_TO_PT - trimHmm) < 0.05);
});

test('packPrintKitProject -> unpackPrintKitProject round-trip preserves manifest & binary bytes and excludes PRINT.pdf/CUT.pdf', () => {
  const binaryAsset1 = new Uint8Array(256);
  for (let i = 0; i < 256; i++) binaryAsset1[i] = i;
  const binaryAsset2 = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0xff, 0x00, 0xab]);

  const inputPayload = {
    meta: { projectName: 'Catalogue Xuân 2026', author: 'PrintKit Studio' },
    settings: {
      mode: 'booklet',
      bookletStyle: 'perfectBound',
      pagesPerSignature: 32,
      bleedMm: 3,
    },
    pageEdits: { '0': { rotate: 90 }, '3': { cropTopMm: 2 } },
    runCounts: { 'asset-1': 500 },
    assets: [
      { id: 'asset-1', name: 'ruot-catalogue.pdf', mimeType: 'application/pdf', bytes: binaryAsset1 },
      { id: 'asset-2', name: 'bia-ngoai.pdf', mimeType: 'application/pdf', bytes: binaryAsset2 },
      // Ephemeral export files that MUST be excluded
      { id: 'ephemeral-1', name: 'PRINT.pdf', mimeType: 'application/pdf', bytes: new Uint8Array([1, 2, 3]) },
      { id: 'ephemeral-2', name: 'exports/CUT.pdf', mimeType: 'application/pdf', bytes: new Uint8Array([4, 5, 6]) },
    ],
  };

  const packedBytes = packPrintKitProject(inputPayload);
  assert.ok(packedBytes instanceof Uint8Array);

  // Verify raw store ZIP entries via parseStoreZip
  const rawEntries = parseStoreZip(packedBytes);
  assert.ok(rawEntries.has('manifest.json'));
  assert.ok(rawEntries.has('assets/ruot-catalogue.pdf'));
  assert.ok(rawEntries.has('assets/bia-ngoai.pdf'));
  assert.equal(rawEntries.has('assets/PRINT.pdf'), false);
  assert.equal(rawEntries.has('assets/CUT.pdf'), false);

  // Unpack via unpackPrintKitProject
  const unpacked = unpackPrintKitProject(packedBytes);
  assert.equal(unpacked.ok, true);
  assert.equal(unpacked.error, null);
  assert.equal(unpacked.warnings.length, 0);
  assert.equal(unpacked.manifest.schemaVersion, PROJECT_SCHEMA_VERSION);
  assert.deepEqual(unpacked.manifest.meta, inputPayload.meta);
  assert.deepEqual(unpacked.manifest.settings, inputPayload.settings);
  assert.deepEqual(unpacked.manifest.pageEdits, inputPayload.pageEdits);
  assert.deepEqual(unpacked.manifest.runCounts, inputPayload.runCounts);

  assert.equal(unpacked.assets.length, 2);
  assert.equal(unpacked.assets[0].name, 'ruot-catalogue.pdf');
  assert.deepEqual(Array.from(unpacked.assets[0].bytes), Array.from(binaryAsset1));
  assert.equal(unpacked.assets[1].name, 'bia-ngoai.pdf');
  assert.deepEqual(Array.from(unpacked.assets[1].bytes), Array.from(binaryAsset2));

  // Verify corrupted ZIP is safely rejected
  const corrupted = packedBytes.slice();
  corrupted[45] ^= 0xff; // Flip a byte inside manifest payload -> CRC mismatch
  const failed = unpackPrintKitProject(corrupted);
  assert.equal(failed.ok, false);
  assert.ok(failed.error);
});
