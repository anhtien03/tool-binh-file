/**
 * PrintKit — Phase 11 UX Flow Regression Tests (Items 1.1, 1.2, 1.3)
 * Verifies:
 *   1.1 Two-page PDF clarity (separate samples vs front/back duplex, no ambiguous quantity)
 *   1.2 Preserving Sticker imposition work across Sticker -> Bleed -> Sticker roundtrips
 *   1.3 Actionable bleed metadata notices (distinguishing undeclared TrimBox/BleedBox from confirmed errors)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  formatPageNumberList,
  describeTwoPagePdfChoice,
  captureStickerReturnSnapshot,
  resolveStickerReturnRestoration,
  formatBleedMetadataNotice,
  buildPreflightLayoutSignature,
  evaluatePreflightStaleness,
  isExportResultStale,
  runSequentialFileExports,
  diffProjectRoundTrip,
} from '../resources/js/engine/phase11UxHelpers.js';
import { packPrintKitProject, unpackPrintKitProject } from '../resources/js/engine/projectArchive.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

test('1.1 describeTwoPagePdfChoice clarifies 100 duplex cards vs 2 separate samples without ambiguity', () => {
  const duplex = describeTwoPagePdfChoice({
    gangItems: [{ frontIndex: 0, backIndex: 1, qty: 100 }],
    totalSheets: 10,
    itemsPerSheet: 10,
    duplexMode: 'workAndTurn',
  });
  assert.equal(duplex.mode, 'duplex');
  assert.match(duplex.headline, /1 mẫu 2 mặt.*100 thành phẩm/);
  assert.match(duplex.detail, /10 tờ in/);

  const separate = describeTwoPagePdfChoice({
    gangItems: [
      { frontIndex: 0, backIndex: null, qty: 100 },
      { frontIndex: 1, backIndex: null, qty: 50 },
    ],
    totalSheets: 15,
    itemsPerSheet: 10,
    duplexMode: 'simplex',
  });
  assert.equal(separate.mode, 'separate');
  assert.match(separate.headline, /Mẫu 1: 100 · Mẫu 2: 50 · Tổng 150 thành phẩm/);
  assert.match(separate.detail, /15 tờ in 1 mặt/);
});

test('1.2 captureStickerReturnSnapshot + resolveStickerReturnRestoration preserves settings and per-SKU counts for same source', () => {
  const snap = captureStickerReturnSnapshot({
    sourceFileName: 'sheet_20_stickers.png',
    paperSizeKey: 'D330x390',
    orientation: 'portrait',
    marginTop: 10,
    marginBottom: 10,
    marginLeft: 10,
    marginRight: 10,
    gutterX: 4.2,
    gutterY: 4.2,
    sopMachineId: 'avitech_sop',
    stickerCutMode: 'kissCut',
    stickerDuplexMode: 'simplex',
    v1RepeatCompleteSets: true,
    v1PageRunCounts: { 1: 8, 2: 8, 3: 12 },
    v1DisabledPageNums: { 2: true },
    activeSheetIndex: 1,
  });

  // Same source returned after editing one sticker's contour -> restore everything
  const restored = resolveStickerReturnRestoration(snap, {
    sourceFileName: 'sheet_20_stickers.png',
    pages: [{ pageNum: 1 }, { pageNum: 2 }, { pageNum: 3 }],
  });
  assert.equal(restored.shouldRestore, true);
  assert.deepEqual(restored.restoredRunCounts, { 1: 8, 2: 8, 3: 12 });
  assert.deepEqual(restored.restoredDisabled, { 2: true });
  assert.equal(restored.settings.paperSizeKey, 'D330x390');
  assert.equal(restored.settings.gutterX, 4.2);
  assert.equal(restored.settings.v1RepeatCompleteSets, true);
  assert.equal(restored.settings.activeSheetIndex, 1);

  // Different source file -> must NOT carry over previous job's quantities or settings
  const diff = resolveStickerReturnRestoration(snap, {
    sourceFileName: 'another_order.png',
    pages: [{ pageNum: 1 }],
  });
  assert.equal(diff.shouldRestore, false);
});

test('1.3 formatBleedMetadataNotice distinguishes undeclared TrimBox/BleedBox from confirmed errors', () => {
  assert.equal(formatPageNumberList([1, 2]), 'Trang 1 và 2');
  assert.equal(formatPageNumberList([1, 2, 3]), 'Trang 1, 2, 3');
  assert.equal(formatPageNumberList([1, 2, 3, 4, 5]), '5 trang (1, 2, 3, 4…)');

  const notice = formatBleedMetadataNotice({ missingPageNums: [1, 2], totalPages: 2 });
  assert.equal(notice.hasNotice, true);
  assert.equal(notice.badge, 'Chưa khai báo tràn lề (2/2 trang)');
  assert.match(notice.message, /Trang 1 và 2 chưa khai báo khung tràn lề/);
  assert.match(notice.message, /Chưa đủ cơ sở kết luận thiếu nền/);
  assert.match(notice.message, /Bù xén/);

  const ok = formatBleedMetadataNotice({ missingPageNums: [], totalPages: 2 });
  assert.equal(ok.hasNotice, false);
});

test('Phase 11 UI wiring is present in PdfEditor.jsx and PrepressToolsStudio.jsx without adding new modes', () => {
  const editor = fs.readFileSync(path.join(rootDir, 'resources/js/components/PdfEditor.jsx'), 'utf8');
  const prepress = fs.readFileSync(path.join(rootDir, 'resources/js/components/PrepressToolsStudio.jsx'), 'utf8');
  assert.match(editor, /describeTwoPagePdfChoice/);
  assert.match(editor, /captureStickerReturnSnapshot/);
  assert.match(editor, /resolveStickerReturnRestoration/);
  assert.match(editor, /formatBleedMetadataNotice/);
  assert.match(editor, /buildPreflightLayoutSignature/);
  assert.match(editor, /isExportResultStale/);
  assert.match(editor, /runSequentialFileExports/);
  assert.match(prepress, /formatBleedMetadataNotice/);
  assert.match(prepress, /evaluatePreflightStaleness/);
});

test('Dot 2.1 Preflight staleness invalidates old results after paper size change and rejects cancelled scans', () => {
  const sigA = buildPreflightLayoutSignature({
    fileName: 'card.pdf',
    fileSize: 4096,
    paperSizeKey: 'D320x480',
    sheetW: 320,
    sheetH: 480,
    orientation: 'portrait',
    duplexMode: 'workAndTurn',
    totalSheets: 10,
  });
  const sigB = buildPreflightLayoutSignature({
    fileName: 'card.pdf',
    fileSize: 4096,
    paperSizeKey: 'D330x390',
    sheetW: 330,
    sheetH: 390,
    orientation: 'portrait',
    duplexMode: 'workAndTurn',
    totalSheets: 12,
  });
  const freshReport = { status: 'complete', layoutSignature: sigA, layoutLabel: 'Khổ 320×480 mm · 10 tờ' };
  assert.equal(evaluatePreflightStaleness(freshReport, { signature: sigA }).isStale, false);
  assert.equal(evaluatePreflightStaleness(freshReport, { signature: sigA }).canConcludePass, true);

  const stale = evaluatePreflightStaleness(freshReport, { signature: sigB, label: 'Khổ 330×390 mm · 12 tờ' });
  assert.equal(stale.state, 'stale');
  assert.equal(stale.isStale, true);
  assert.equal(stale.canConcludePass, false);
  assert.match(stale.message, /cần kiểm tra lại/);

  const cancelled = evaluatePreflightStaleness({ status: 'cancelled', incomplete: true }, { signature: sigA });
  assert.equal(cancelled.state, 'incomplete');
  assert.equal(cancelled.canConcludePass, false);

  assert.equal(isExportResultStale({ previewParitySignature: 'sig-1' }, 'sig-2'), true);
  assert.equal(isExportResultStale({ previewParitySignature: 'sig-2' }, 'sig-2'), false);
});

test('Dot 2.2 Partial export reports created vs failed files when second file fails and succeeds on retry', async () => {
  const items = [
    { fileName: 'DON01_IN.pdf', role: 'print', bytes: Uint8Array.of(1, 2, 3) },
    { fileName: 'DON01_BE.ai', role: 'cut', bytes: Uint8Array.of(4, 5, 6) },
  ];

  // Simulate error on second file (File BẾ)
  const partial = await runSequentialFileExports(
    items,
    async (item, idx) => {
      if (idx === 1) throw new Error('Ổ đĩa đầy hoặc bị chặn ghi');
    },
    { requiredRoles: ['print', 'cut'] }
  );
  assert.equal(partial.complete, false);
  assert.equal(partial.succeeded.length, 1);
  assert.equal(partial.failed.length, 1);
  assert.match(partial.summaryMessage, /DON01_IN\.pdf/);
  assert.match(partial.summaryMessage, /DON01_BE\.ai/);
  assert.match(partial.summaryMessage, /Xuất chưa hoàn tất/);

  // Simulate retry succeeding for both files
  const retry = await runSequentialFileExports(items, async () => {}, { requiredRoles: ['print', 'cut'] });
  assert.equal(retry.complete, true);
  assert.equal(retry.succeeded.length, 2);
  assert.equal(retry.failed.length, 0);

  // Missing cut file in a pair export must never report full completion
  const missingCut = await runSequentialFileExports([items[0]], async () => {}, { requiredRoles: ['print', 'cut'] });
  assert.equal(missingCut.complete, false);
  assert.match(missingCut.summaryMessage, /File BẾ/);
});

test('Dot 2.3 .printkit project archive round-trips source, export config, toolpathPreset and active sheet', () => {
  const beforeSettings = {
    activeStudio: 'sticker',
    paperSizeKey: 'D330x390',
    v1BleedPolicy: 'allow_waste_overlap',
    stickerAutoFillSheet: true,
    stickerQtyInput: '160',
    toolpathPreset: 'fastest',
    exportColorMode: 'CMYK',
    exportCmykProfile: 'FOGRA39',
    exportPreserveK100: true,
    currentSheetIndex: 2,
    v1RepeatCompleteSets: true,
  };
  const packed = packPrintKitProject({
    settings: beforeSettings,
    runCounts: { 1: 8, 2: 8 },
    pageEdits: {
      sourceNames: ['tem_20_mau.pdf'],
      orderIdByPage: { 1: 'ORD-01' },
    },
    assets: [{ name: 'tem_20_mau.pdf', bytes: Uint8Array.of(37, 80, 68, 70), mimeType: 'application/pdf' }],
  });
  const unpacked = unpackPrintKitProject(packed);
  assert.equal(unpacked.ok, true);
  assert.equal(unpacked.assets.length, 1);
  const diff = diffProjectRoundTrip(beforeSettings, unpacked.manifest.settings);
  assert.equal(diff.ok, true);
  assert.deepEqual(unpacked.manifest.runCounts, { 1: 8, 2: 8 });
  assert.deepEqual(unpacked.manifest.pageEdits.sourceNames, ['tem_20_mau.pdf']);
});
