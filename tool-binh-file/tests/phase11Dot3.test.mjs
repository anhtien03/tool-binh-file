/**
 * PrintKit — Phase 11 Đợt 3 Regression Tests
 * Covers normal case, abnormal data case, and cancel/undo case across:
 *   - Booklet pagination (05)
 *   - PDF Resize / Split / Flip-Rotate (07, 13, 16)
 *   - Numbering & VDP audit (19, 20)
 *   - Quote missing unit-price guard (22)
 *   - Box 2D/3D validation & ECMA template transfer + undo (23, 24)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  evaluateBookletPagination,
  analyzePdfResizeRisk,
  validatePdfSplitRanges,
  describeFlipVsRotate,
  validateNumberingBatches,
  auditVdpDataset,
  evaluateQuoteInputs,
  validateBoxDimensions,
  transferEcmaTemplateParams,
} from '../resources/js/engine/phase11Dot3Helpers.js';
import { DIELINE_TEMPLATES } from '../resources/js/engine/dielineEngine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

test('05 Booklet pagination proposes blank pages only when binding requires it', () => {
  // Normal: 16 pages saddle-stitch -> no blank pages needed
  const exact = evaluateBookletPagination({ totalPages: 16, bookletStyle: 'saddleStitch' });
  assert.equal(exact.needsBlankPages, false);
  assert.equal(exact.blankPagesNeeded, 0);

  // Abnormal: 14 pages saddle-stitch -> proposes 2 blank pages at positions 15, 16
  const pad = evaluateBookletPagination({ totalPages: 14, bookletStyle: 'saddleStitch' });
  assert.equal(pad.needsBlankPages, true);
  assert.equal(pad.blankPagesNeeded, 2);
  assert.deepEqual(pad.blankPositions, [15, 16]);
  assert.equal(pad.paddedPages, 16);

  // Empty / cancelled source
  const empty = evaluateBookletPagination({ totalPages: 0 });
  assert.equal(empty.needsBlankPages, false);
  assert.equal(empty.paddedPages, 0);
});

test('07/13/16 PDF Resize distortion, Split range validation, and Flip vs Rotate clarity', () => {
  // Resize: center100 vs stretch distortion
  const boxOnly = analyzePdfResizeRisk({ srcWmm: 90, srcHmm: 54, dstWmm: 100, dstHmm: 60, fitMode: 'center100' });
  assert.equal(boxOnly.isBoxOnly, true);
  assert.equal(boxOnly.willDistort, false);

  const distorted = analyzePdfResizeRisk({ srcWmm: 90, srcHmm: 54, dstWmm: 210, dstHmm: 297, fitMode: 'stretch' });
  assert.equal(distorted.willDistort, true);
  assert.match(distorted.message, /méo hình/);

  // Split: normal, abnormal (reversed + out of range + duplicates + skipped), and empty
  const okSplit = validatePdfSplitRanges({ expr: '1-4, 5-8', totalPages: 8, baseName: 'catalog.pdf' });
  assert.equal(okSplit.ok, true);
  assert.equal(okSplit.files.length, 2);
  assert.equal(okSplit.warnings.length, 0);

  const badSplit = validatePdfSplitRanges({ expr: '1-4, 3-6, 9-12, 8-5', totalPages: 8, baseName: 'catalog.pdf' });
  assert.equal(badSplit.ok, false);
  assert.ok(badSplit.errors.length >= 2);
  assert.ok(badSplit.warnings.some((w) => /trùng/.test(w)));

  // Flip vs Rotate + double-mirror warning
  const rot = describeFlipVsRotate({ mode: 'rotate180', priorMirrored: false });
  assert.match(rot.description, /Xoay 180°/);
  assert.equal(rot.doubleMirrorWarning, '');

  const dblMirror = describeFlipVsRotate({ mode: 'mirror', priorMirrored: true });
  assert.match(dblMirror.doubleMirrorWarning, /lật gương/);
});

test('19/20 Numbering validation and VDP dataset audit catch abnormal data and pick preview samples', () => {
  // Numbering: normal vs reversed range + overlap + digit overflow
  const numOk = validateNumberingBatches([
    { id: 'b1', label: 'Lô 1', mode: 'numbering', start: 1, end: 100, step: 1, digits: 4, prefix: 'A-' },
  ]);
  assert.equal(numOk.ok, true);
  assert.equal(numOk.issues.length, 0);

  const numBad = validateNumberingBatches([
    { id: 'b1', label: 'Lô 1', mode: 'numbering', start: 100, end: 50, step: 1, digits: 3, prefix: 'A-' },
    { id: 'b2', label: 'Lô 2', mode: 'numbering', start: 1, end: 1500, step: 1, digits: 3, prefix: 'B-' },
    { id: 'b3', label: 'Lô 3', mode: 'numbering', start: 1000, end: 1200, step: 1, digits: 4, prefix: 'B-' },
  ]);
  assert.equal(numBad.ok, false);
  assert.ok(numBad.issues.some((i) => /lớn hơn số cuối/.test(i.message)));
  assert.ok(numBad.issues.some((i) => /vượt độ dài/.test(i.message)));
  assert.ok(numBad.issues.some((i) => /trùng dãy số/.test(i.message)));

  // VDP audit: missing column, empty cell, duplicate ID, long text, Vietnamese sample
  const vdp = auditVdpDataset({
    headers: ['Ma', 'HoTen'],
    fields: [{ column: 'Ma' }, { column: 'HoTen' }, { column: 'ChucVu' }],
    rows: [
      { Ma: '01', HoTen: 'An' },
      { Ma: '01', HoTen: 'Nguyễn Hoàng Minh Quân — Trưởng Phòng Thiết Kế Bao Bì Cao Cấp' },
      { Ma: '03', HoTen: '' },
    ],
    maxCharsWarning: 30,
  });
  assert.equal(vdp.ok, false);
  assert.deepEqual(vdp.missingColumns, ['ChucVu']);
  assert.equal(vdp.duplicateIds.length, 1);
  assert.equal(vdp.emptyCells.length >= 1, true);
  assert.equal(vdp.longCells.length, 1);
  assert.equal(vdp.sampleIndices.shortestIdx, 2);
  assert.equal(vdp.sampleIndices.longestIdx, 1);
  assert.equal(vdp.sampleIndices.vietnameseSampleIdx, 1);
});

test('22 Quote detects missing unit prices instead of silently treating them as 0 VND', () => {
  const full = evaluateQuoteInputs({
    quoteQty: 1000,
    paperCostPerSheet: 1800,
    printCostPerSide: 1200,
    laminationType: 'matte',
    lamCostPerSheet: 600,
  });
  assert.equal(full.isComplete, true);

  const missing = evaluateQuoteInputs({
    quoteQty: 1000,
    paperCostPerSheet: 0,
    printCostPerSide: '',
    laminationType: 'gloss',
    lamCostPerSheet: 0,
  });
  assert.equal(missing.isComplete, false);
  assert.deepEqual(missing.missingFields, ['Đơn giá giấy/tờ', 'Đơn giá công in/mặt', 'Đơn giá cán màng/tờ']);
  assert.match(missing.notice, /Thiếu đơn giá/);
});

test('23/24 Box validation and ECMA template switch preserve dimensions and support 1-click undo', () => {
  const badBox = validateBoxDimensions({ L: 0, W: 50, H: 80, thickness: 0.4, glueFlap: 3 }, 'ste');
  assert.equal(badBox.ok, false);
  assert.ok(badBox.issues.some((i) => i.severity === 'error'));
  assert.ok(badBox.issues.some((i) => i.field === 'glueFlap'));

  const prevParams = { ...DIELINE_TEMPLATES.ste.defaults, L: 145, W: 72, H: 195, thickness: 0.45, tuckFlap: 20 };
  const transferred = transferEcmaTemplateParams({
    prevTemplateId: 'ste',
    prevParams,
    nextTemplateId: 'tray',
    templates: DIELINE_TEMPLATES,
  });
  assert.equal(transferred.nextParams.L, 145);
  assert.equal(transferred.nextParams.W, 72);
  assert.equal(transferred.nextParams.H, 195);
  assert.equal(transferred.nextParams.thickness, 0.45);
  assert.ok(transferred.droppedFields.some((f) => /Nắp gài/.test(f)));

  // Undo restores exact previous template + parameters
  assert.equal(transferred.undoSnapshot.templateId, 'ste');
  assert.equal(transferred.undoSnapshot.params.L, 145);
  assert.equal(transferred.undoSnapshot.params.tuckFlap, 20);
});

test('Phase 11 Dot 3 UI wiring is present in PrepressToolsStudio, DielineStudio, FilePrepStudio, QuickGuideStudio, and PdfEditor', () => {
  const prepress = fs.readFileSync(path.join(rootDir, 'resources/js/components/PrepressToolsStudio.jsx'), 'utf8');
  const dieline = fs.readFileSync(path.join(rootDir, 'resources/js/components/DielineStudio.jsx'), 'utf8');
  const filePrep = fs.readFileSync(path.join(rootDir, 'resources/js/components/FilePrepStudio.jsx'), 'utf8');
  const guide = fs.readFileSync(path.join(rootDir, 'resources/js/components/QuickGuideStudio.jsx'), 'utf8');
  const editor = fs.readFileSync(path.join(rootDir, 'resources/js/components/PdfEditor.jsx'), 'utf8');
  assert.match(prepress, /evaluateQuoteInputs/);
  assert.match(prepress, /validateNumberingBatches/);
  assert.match(prepress, /auditVdpDataset/);
  assert.match(dieline, /transferEcmaTemplateParams/);
  assert.match(dieline, /validateBoxDimensions/);
  assert.match(filePrep, /analyzePdfResizeRisk/);
  assert.match(filePrep, /describeFlipVsRotate/);
  assert.match(filePrep, /shuffleHistory/);
  assert.match(guide, /resolveContextualGuideArticle/);
  assert.match(editor, /lastNonGuideStudioRef/);
  assert.match(editor, /Đề xuất trang trắng/);
});
