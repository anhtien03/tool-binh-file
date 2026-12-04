/**
 * Phase 2 Item 6b — UI Wiring & Integration Contract Verification (`PdfEditor.jsx`)
 *
 * Verifies:
 *  1. All Phase 2 imports in `PdfEditor.jsx` match exact live exports in:
 *     - `bookletImpositionExtension.js`
 *     - `bookletCoverExtension.js`
 *     - `projectArchive.js`
 *  2. Booklet Expansion UI controls, labels, handlers, and live engine contracts:
 *     - Brochure style (`Tờ gấp (Brochure)`) + 4 fold types (`Gấp 2`, `Gấp 3 kiểu C`, `Gấp 3 kiểu Z`, `Gấp cửa sổ / Gatefold`)
 *     - Wire-O `bookletBinding` enabled (`Gáy trái`, `Gáy trên (Lịch)`)
 *     - `Tải khung bìa có gáy (PDF)` calling `exportBlankCoverTemplatePdf({ trimWmm, trimHmm, spineMm, bleedMm })`
 *     - `Hướng dẫn lật giấy in 2 mặt` banner using `getDuplexFlipInstruction(...)`
 *     - Non-destructive `bia`/`cover` auto-detect badge using `detectCoverFileIndices(...)`
 *  3. `.printkit` Project Save/Load toolbar controls and archive round-trip contract
 *  4. Non-breaking 2-Step Guided Workflow bar (`Bước 1: Chế bản` → `Bước 2: Bình trang`)
 *     while preserving all existing `activeStudio` IDs, sidebar navigation, and `v1StickerPayload` handoff.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import * as bookletExt from '../resources/js/engine/bookletImpositionExtension.js';
import * as bookletCover from '../resources/js/engine/bookletCoverExtension.js';
import * as projectArchive from '../resources/js/engine/projectArchive.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const PDF_EDITOR_PATH = path.join(ROOT, 'resources', 'js', 'components', 'PdfEditor.jsx');
const pdfEditorSrc = fs.readFileSync(PDF_EDITOR_PATH, 'utf8');

test('PdfEditor.jsx imports all required Phase 2 symbols and every symbol exists as a live export', () => {
  const expectedBookletExtImports = [
    'EXTENDED_BOOKLET_STYLES',
    'BROCHURE_FOLD_TYPES',
    'computeExtendedBookletPlan',
    'getDuplexFlipInstruction',
    'detectCoverFileIndices',
  ];
  assert.match(pdfEditorSrc, /from ['"]\.\.\/engine\/bookletImpositionExtension['"]/);
  for (const sym of expectedBookletExtImports) {
    assert.ok(pdfEditorSrc.includes(sym), `PdfEditor.jsx must reference ${sym}`);
    assert.ok(sym in bookletExt, `bookletImpositionExtension.js must export ${sym}`);
  }

  assert.match(pdfEditorSrc, /from ['"]\.\.\/engine\/bookletCoverExtension['"]/);
  assert.ok(pdfEditorSrc.includes('exportBlankCoverTemplatePdf'), 'PdfEditor.jsx must import exportBlankCoverTemplatePdf');
  assert.equal(typeof bookletCover.exportBlankCoverTemplatePdf, 'function');

  assert.match(pdfEditorSrc, /from ['"]\.\.\/engine\/projectArchive['"]/);
  assert.ok(pdfEditorSrc.includes('downloadPrintKitProject'), 'PdfEditor.jsx must import downloadPrintKitProject');
  assert.ok(pdfEditorSrc.includes('unpackPrintKitProject'), 'PdfEditor.jsx must import unpackPrintKitProject');
  assert.equal(typeof projectArchive.downloadPrintKitProject, 'function');
  assert.equal(typeof projectArchive.unpackPrintKitProject, 'function');
});

test('PdfEditor.jsx wires Booklet Expansion UI: Brochure folds, Wire-O top binding, Blank Cover PDF, Duplex banner, Cover detect badge', () => {
  // Brochure style & 4 fold types
  assert.ok(pdfEditorSrc.includes('Tờ gấp (Brochure)'), 'Missing Brochure style option label');
  assert.ok(pdfEditorSrc.includes('EXTENDED_BOOKLET_STYLES.BROCHURE'), 'Missing EXTENDED_BOOKLET_STYLES.BROCHURE');
  assert.ok(pdfEditorSrc.includes('Gấp 2'), 'Missing Gấp 2 fold option');
  assert.ok(pdfEditorSrc.includes('Gấp 3 kiểu C'), 'Missing Gấp 3 kiểu C fold option');
  assert.ok(pdfEditorSrc.includes('Gấp 3 kiểu Z'), 'Missing Gấp 3 kiểu Z fold option');
  assert.ok(pdfEditorSrc.includes('Gấp cửa sổ / Gatefold'), 'Missing Gatefold option');
  assert.ok(pdfEditorSrc.includes('BROCHURE_FOLD_TYPES.BIFOLD'));
  assert.ok(pdfEditorSrc.includes('BROCHURE_FOLD_TYPES.TRIFOLD_C'));
  assert.ok(pdfEditorSrc.includes('BROCHURE_FOLD_TYPES.TRIFOLD_Z'));
  assert.ok(pdfEditorSrc.includes('BROCHURE_FOLD_TYPES.GATEFOLD'));

  // Wire-O binding enabled (NOT disabled when bookletStyle === 'wireO')
  assert.ok(pdfEditorSrc.includes('Gáy trái'), 'Missing Wire-O Gáy trái label');
  assert.ok(pdfEditorSrc.includes('Gáy trên (Lịch)'), 'Missing Wire-O Gáy trên (Lịch) label');
  assert.doesNotMatch(
    pdfEditorSrc,
    /value=\{bookletBinding\}[\s\S]{0,200}disabled=\{bookletStyle === 'wireO'/,
    'bookletBinding must NOT be disabled for wireO'
  );

  // Blank cover spine template button
  assert.ok(pdfEditorSrc.includes('Tải khung bìa có gáy (PDF)'), 'Missing blank cover template button');
  assert.match(pdfEditorSrc, /exportBlankCoverTemplatePdf\(\{[\s\S]*?trimWmm[\s\S]*?trimHmm[\s\S]*?spineMm[\s\S]*?bleedMm/);

  // Duplex flip instruction banner
  assert.ok(pdfEditorSrc.includes('Hướng dẫn lật giấy in 2 mặt'), 'Missing duplex flip instruction banner');
  assert.ok(pdfEditorSrc.includes('getDuplexFlipInstruction('), 'Must call getDuplexFlipInstruction');

  // Non-destructive cover file auto-detect badge
  assert.ok(pdfEditorSrc.includes('detectCoverFileIndices('), 'Must call detectCoverFileIndices');
  assert.ok(pdfEditorSrc.includes('booklet-cover-detect-badge'), 'Missing cover detect badge');
  assert.ok(pdfEditorSrc.includes('giữ nguyên thứ tự trang'), 'Cover badge must indicate non-destructive order');
});

test('Booklet Expansion live integration contract matches PdfEditor.jsx call arguments', async () => {
  // 1. computeExtendedBookletPlan with the exact parameter shape passed by PdfEditor.jsx
  const brochurePlan = bookletExt.computeExtendedBookletPlan({
    pagesMeta: Array.from({ length: 6 }, () => ({ widthMm: 99, heightMm: 210 })),
    bookletStyle: bookletExt.EXTENDED_BOOKLET_STYLES.BROCHURE,
    bookletBinding: 'left',
    brochureFoldType: bookletExt.BROCHURE_FOLD_TYPES.TRIFOLD_C,
    pagesPerSignature: 8,
    orientation: 'landscape',
    paperSize: 'A4',
    sheetWidthMm: 297,
    sheetHeightMm: 210,
    bleedMm: 2,
    margins: { top: 5, bottom: 5, left: 5, right: 5 },
    bookletCreep: 0,
    coverPagesAtEnd: 0,
    flipBack180: false,
  });
  assert.ok(Array.isArray(brochurePlan.sheets) && brochurePlan.sheets.length >= 2);
  assert.ok(Array.isArray(brochurePlan.foldMarksMm) && brochurePlan.foldMarksMm.length >= 2);
  assert.ok(brochurePlan.duplexGuide?.titleVi);

  // 2. Wire-O Top-Bound
  const wireOPlan = bookletExt.computeExtendedBookletPlan({
    pagesMeta: Array.from({ length: 4 }, () => ({ widthMm: 148, heightMm: 210 })),
    bookletStyle: bookletExt.EXTENDED_BOOKLET_STYLES.WIRE_O,
    bookletBinding: 'top',
    orientation: 'portrait',
    paperSize: 'A3',
    sheetWidthMm: 297,
    sheetHeightMm: 420,
    bleedMm: 2,
    margins: { top: 10, bottom: 10, left: 10, right: 10 },
  });
  assert.ok(Array.isArray(wireOPlan.sheets) && wireOPlan.sheets.length >= 2);

  // 3. detectCoverFileIndices with unwrapped sourceFiles (matching PdfEditor.jsx mapping)
  const mockSourceFiles = [
    { id: '1', file: { name: 'ruot-sach-120tr.pdf' } },
    { id: '2', file: { name: 'bia-sach-A5.pdf' } },
  ];
  const detected = bookletExt.detectCoverFileIndices(mockSourceFiles.map((s) => s.file));
  assert.deepEqual(detected.coverFileIndices, [1]);
  assert.deepEqual(detected.matchedNames, ['bia-sach-A5.pdf']);

  // 4. getDuplexFlipInstruction
  const flipGuide = bookletExt.getDuplexFlipInstruction({
    bookletStyle: bookletExt.EXTENDED_BOOKLET_STYLES.WIRE_O,
    bookletBinding: 'top',
    orientation: 'landscape',
  });
  assert.equal(flipGuide.flipEdge, 'long');
  assert.ok(flipGuide.titleVi.length > 0);

  // 5. exportBlankCoverTemplatePdf returns valid PDF Uint8Array
  const coverPdfBytes = await bookletCover.exportBlankCoverTemplatePdf({
    trimWmm: 148,
    trimHmm: 210,
    spineMm: 12,
    bleedMm: 3,
  });
  assert.ok(coverPdfBytes instanceof Uint8Array);
  assert.equal(new TextDecoder().decode(coverPdfBytes.subarray(0, 5)), '%PDF-');
});

test('PdfEditor.jsx wires .printkit Project Save/Load toolbar controls and round-trip contract', () => {
  assert.ok(pdfEditorSrc.includes('Lưu dự án (.printkit)'), 'Missing Save .printkit button');
  assert.ok(pdfEditorSrc.includes('Mở dự án (.printkit)'), 'Missing Open .printkit control');
  assert.ok(pdfEditorSrc.includes('accept=".printkit,application/zip"'), 'Missing .printkit file input accept');
  assert.ok(pdfEditorSrc.includes('downloadPrintKitProject('), 'Must call downloadPrintKitProject');
  assert.ok(pdfEditorSrc.includes('unpackPrintKitProject('), 'Must call unpackPrintKitProject');

  // Round-trip contract check matching PdfEditor.jsx payload shape
  const samplePdf = new TextEncoder().encode('%PDF-1.4\n%%EOF\n');
  const packed = projectArchive.packPrintKitProject({
    settings: {
      activeStudio: 'booklet',
      bookletStyle: 'brochure',
      brochureFoldType: 'trifoldC',
      paperSizeKey: 'A3',
      bleedMm: 2,
    },
    pageEdits: { orderIdByPage: { 1: 'ORD-01' } },
    runCounts: { 1: 50 },
    assets: [{ name: 'catalog.pdf', bytes: samplePdf, mimeType: 'application/pdf' }],
    meta: { savedAt: '2026-12-04T00:00:00.000Z', activeStudio: 'booklet', fileCount: 1 },
  });
  const unpacked = projectArchive.unpackPrintKitProject(packed);
  assert.equal(unpacked.ok, true);
  assert.equal(unpacked.manifest.settings.bookletStyle, 'brochure');
  assert.equal(unpacked.manifest.settings.brochureFoldType, 'trifoldC');
  assert.equal(unpacked.assets.length, 1);
  assert.equal(unpacked.assets[0].name, 'catalog.pdf');
  assert.deepEqual(unpacked.assets[0].bytes, samplePdf);
});

test('PdfEditor.jsx renders non-breaking 2-Step Guided Workflow bar and preserves existing studios & V1 handoff', () => {
  assert.ok(pdfEditorSrc.includes('data-testid="guided-workflow-bar"'), 'Missing guided-workflow-bar');
  assert.ok(pdfEditorSrc.includes('Bước 1: Chế bản'), 'Missing Bước 1: Chế bản label');
  assert.ok(pdfEditorSrc.includes('Bước 2: Bình trang'), 'Missing Bước 2: Bình trang label');

  const step1Ids = ['bleed', 'organizer', 'resize', 'crop', 'trimShift', 'numbering', 'vdp', 'preflight'];
  const step2Ids = ['namecard', 'sticker', 'booklet', 'dieline', 'library', 'quote'];

  for (const id of [...step1Ids, ...step2Ids]) {
    assert.match(pdfEditorSrc, new RegExp(`id:\\s*'${id}'`), `Missing studio id '${id}'`);
  }

  // Non-breaking preservation checks
  assert.ok(pdfEditorSrc.includes('onSendV1StickersToImpose'), 'v1StickerPayload handoff must remain intact');
  assert.ok(pdfEditorSrc.includes('v1StickerPayload'), 'v1StickerPayload state must remain intact');
  assert.ok(pdfEditorSrc.includes('buildV1StickerTabPlan'), 'V1 sticker plan builder must remain intact');
  assert.ok(pdfEditorSrc.includes('XỬ LÝ FILE (FILE PREP)'), 'Existing sidebar navigation must remain intact');
  assert.ok(pdfEditorSrc.includes('KHUÔN BẾ BAO BÌ'), 'Existing sidebar navigation must remain intact');
});
