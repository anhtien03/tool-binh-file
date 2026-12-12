/**
 * UX-1 Part B — Editor Wiring & Vietnamese Canvas Legend Verification
 * (`PdfEditor.jsx` + `PdfCanvasPreview.jsx`)
 *
 * Verifies:
 *  1. Imports & live parity with `humanizePrintKitError.js` and `OptimizationProgressCard.jsx`.
 *  2. `PdfEditor.jsx` wires:
 *     - Friendly status header via `formatFriendlyStatusBadge(...)`.
 *     - Humanized error/warning cards via `humanizePrintKitMessage(...)` with
 *       1-Click Auto-Fix actions (`auto_increase_gap`, `allow_bleed_overlap` / `confirm_bleed_overlap`).
 *     - Collapsible `<details><summary>Chi tiết kỹ thuật</summary>...</details>` for raw telemetry.
 *     - `'overlay'` (`Đóng dấu / Watermark`) button in both `Bước 1: Chế bản` quick bar and
 *       the studio navigation rail, mounting `<FilePrepStudio activeTool={activeStudio} ... />`.
 *     - Floating `<OptimizationProgressCard />` on heavy export (`exporting || rasterExporting`)
 *       with Vietnamese copy (`Đang xuất file in chuẩn sản xuất...` / `Đang render ảnh độ phân giải cao...`).
 *  3. `PdfCanvasPreview.jsx` renders the full plain Vietnamese Canvas legend bar
 *     (`Đường cắt (CutContour)`, `Tràn nền (Bleed)`, `Vùng in an toàn`, `Vùng trống mắt đọc boong`, `Lề an toàn`).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import * as humanizeMod from '../resources/js/engine/humanizePrintKitError.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const PDF_EDITOR_PATH = path.join(ROOT, 'resources', 'js', 'components', 'PdfEditor.jsx');
const PDF_PREVIEW_PATH = path.join(ROOT, 'resources', 'js', 'components', 'PdfCanvasPreview.jsx');
const PROGRESS_CARD_PATH = path.join(ROOT, 'resources', 'js', 'components', 'OptimizationProgressCard.jsx');

const pdfEditorSrc = fs.readFileSync(PDF_EDITOR_PATH, 'utf8');
const pdfPreviewSrc = fs.readFileSync(PDF_PREVIEW_PATH, 'utf8');
const progressCardSrc = fs.readFileSync(PROGRESS_CARD_PATH, 'utf8');

test('Live parity with humanizePrintKitError.js and OptimizationProgressCard.jsx', () => {
  assert.match(pdfEditorSrc, /from ['"]\.\.\/engine\/humanizePrintKitError['"]/);
  assert.match(pdfEditorSrc, /from ['"]\.\/OptimizationProgressCard['"]/);

  assert.equal(typeof humanizeMod.humanizePrintKitMessage, 'function');
  assert.equal(typeof humanizeMod.formatFriendlyStatusBadge, 'function');

  // Verify OptimizationProgressCard.jsx default export and expected props
  assert.match(progressCardSrc, /export default function OptimizationProgressCard\(/);
  for (const prop of ['visible', 'title', 'subtitle', 'percent', 'floating']) {
    assert.ok(progressCardSrc.includes(prop), `OptimizationProgressCard.jsx must accept prop: ${prop}`);
  }

  // Live contract test matching PdfEditor.jsx calls
  const badgePass = humanizeMod.formatFriendlyStatusBadge('PASS', { stickersPerSheet: 24, physicalSheets: 5 });
  assert.equal(badgePass.tone, 'success');
  assert.ok(badgePass.label.includes('Chuẩn bế chính xác'));

  const strictBleed = humanizeMod.humanizePrintKitMessage(
    'Template TPL-STICKER-V1-P1: strict BLEED clearance violated (0mm < 0mm) between TPL-STICKER-V1-P1::JOB-001#1 and TPL-STICKER-V1-P1::JOB-002#1',
    { gutterMm: 2, bleedMm: 1.5 }
  );
  assert.equal(strictBleed.severity, 'error');
  assert.ok(Array.isArray(strictBleed.actions) && strictBleed.actions.length >= 2);
  const gapAction = strictBleed.actions.find((a) => a.id === 'auto_increase_gap');
  const overlapAction = strictBleed.actions.find((a) => a.id === 'allow_bleed_overlap');
  assert.ok(gapAction, 'strict BLEED violation must offer auto_increase_gap action');
  assert.equal(gapAction.payload?.gapMm, 3);
  assert.ok(overlapAction, 'strict BLEED violation must offer allow_bleed_overlap action');

  const unverified = humanizeMod.humanizePrintKitMessage('BLEED_OVERLAP_UNVERIFIED: POLICY_NOT_CONFIRMED', {
    gutterMm: 2,
    bleedMm: 1.5,
  });
  assert.ok(
    unverified.actions.some((a) => a.id === 'confirm_bleed_overlap'),
    'BLEED_OVERLAP_UNVERIFIED must offer confirm_bleed_overlap action'
  );
});

test('PdfEditor.jsx wires 1-Click Auto-Fix actions, StickerPreflightPanel, and collapsible Chi tiết kỹ thuật', () => {
  assert.ok(pdfEditorSrc.includes('StickerPreflightPanel'), 'Must mount StickerPreflightPanel');
  assert.ok(pdfEditorSrc.includes('buildStickerPreflightReport('), 'Must compute buildStickerPreflightReport');

  // 1-Click Auto-Fix handler actions
  assert.ok(pdfEditorSrc.includes("action.id === 'auto_increase_gap'"), 'Must handle auto_increase_gap action');
  assert.ok(pdfEditorSrc.includes('action.payload?.gapMm'), 'Must support gapMm payload');
  assert.ok(pdfEditorSrc.includes('action.payload?.deltaMm'), 'Must support deltaMm payload');
  assert.ok(pdfEditorSrc.includes("action.id === 'allow_bleed_overlap'"), 'Must handle allow_bleed_overlap action');
  assert.ok(pdfEditorSrc.includes("action.id === 'confirm_bleed_overlap'"), 'Must handle confirm_bleed_overlap action');
  assert.ok(
    pdfEditorSrc.includes("setV1BleedPolicy('allow_overlap')"),
    'Auto-fix must set v1BleedPolicy to allow_overlap'
  );
  assert.ok(
    pdfEditorSrc.includes('setV1BleedOverlapConfirmed(true)'),
    'Auto-fix must set v1BleedOverlapConfirmed to true'
  );
  assert.ok(
    pdfEditorSrc.includes("setV1BleedOverlapJustification('Người dùng xác nhận tem cùng màu nền ở vùng rác')"),
    'Auto-fix must set Vietnamese v1BleedOverlapJustification'
  );

  // Collapsible StickerPreflightPanel replaces legacy raw telemetry block
  assert.match(
    pdfEditorSrc,
    /<StickerPreflightPanel[\s\S]*?report=\{stickerPreflight\}[\s\S]*?onShowLocation=\{handleShowPreflightLocation\}[\s\S]*?onFix=\{handlePrintKitAutoFix\}/,
    'PdfEditor.jsx must mount StickerPreflightPanel with report, onShowLocation, and onFix={handlePrintKitAutoFix}'
  );
});

test('PdfEditor.jsx wires overlay (Đóng dấu / Watermark) in StudioSwitcher, studio rail, and FilePrepStudio mount', () => {
  // 1. In StudioSwitcherMenu (Chuẩn hóa File PDF)
  assert.match(
    pdfEditorSrc,
    /title:\s*'Chuẩn hóa File PDF'[\s\S]*?id:\s*'overlay'[\s\S]*?label:\s*'Đóng dấu \/ Watermark'/,
    'StudioSwitcherMenu must include overlay (Đóng dấu / Watermark)'
  );

  // 2. In studio navigation rail (XỬ LÝ FILE)
  assert.match(
    pdfEditorSrc,
    /group:\s*'XỬ LÝ FILE \(FILE PREP\)'[\s\S]*?id:\s*'overlay'[\s\S]*?label:\s*'Đóng dấu \/ Watermark'/,
    'Studio navigation rail must include overlay (Đóng dấu / Watermark)'
  );

  // 3. FilePrepStudio mount condition includes activeStudio === 'overlay'
  assert.match(
    pdfEditorSrc,
    /activeStudio === 'trimShift' \|\|\s*activeStudio === 'overlay'\) && \(\s*<FilePrepStudio\s+activeTool=\{activeStudio\}/,
    'activeStudio === "overlay" must mount <FilePrepStudio activeTool={activeStudio} ... />'
  );
});

test('PdfEditor.jsx renders floating OptimizationProgressCard during vector and raster exports', () => {
  assert.match(
    pdfEditorSrc,
    /<OptimizationProgressCard[\s\S]*?visible=\{exporting \|\| rasterExporting\}[\s\S]*?floating=\{true\}/,
    'Must render floating <OptimizationProgressCard /> when exporting || rasterExporting'
  );
  assert.ok(
    pdfEditorSrc.includes('Đang xuất file in chuẩn sản xuất...'),
    'Must show Vietnamese vector export copy'
  );
  assert.ok(
    pdfEditorSrc.includes('Đang render ảnh độ phân giải cao...'),
    'Must show Vietnamese raster export copy'
  );
});

test('PdfCanvasPreview.jsx renders full plain Vietnamese Canvas legend bar', () => {
  assert.ok(pdfPreviewSrc.includes('Đường cắt (CutContour)'), 'Legend must include Đường cắt (CutContour)');
  assert.ok(pdfPreviewSrc.includes('#e11d48'), 'CutContour legend swatch must use #e11d48');

  assert.ok(pdfPreviewSrc.includes('Tràn nền (Bleed)'), 'Legend must include Tràn nền (Bleed)');
  assert.ok(pdfPreviewSrc.includes('#06b6d4'), 'Bleed legend swatch must use cyan/sky dashed');

  assert.ok(
    pdfPreviewSrc.includes('Vùng in an toàn (tự ẩn khi xuất)'),
    'Legend must include Vùng in an toàn (tự ẩn khi xuất)'
  );
  assert.ok(pdfPreviewSrc.includes('#ec008c'), 'Vùng in an toàn swatch must use #ec008c');

  assert.ok(
    pdfPreviewSrc.includes('Vùng trống mắt đọc boong'),
    'Legend must include Vùng trống mắt đọc boong'
  );
  assert.ok(pdfPreviewSrc.includes('border-amber-500'), 'Quiet zone swatch must use amber dashed');

  assert.ok(pdfPreviewSrc.includes('Lề an toàn ('), 'Legend must include Lề an toàn (3mm)');

  // Ensure legacy English-only legend items were replaced
  assert.doesNotMatch(pdfPreviewSrc, /\/> Bleed\s*<\/span>/, 'Legacy English-only Bleed legend must be replaced');
  assert.doesNotMatch(pdfPreviewSrc, /\/> Trim\s*<\/span>/, 'Legacy English-only Trim legend must be replaced');
  assert.doesNotMatch(pdfPreviewSrc, /\/> Safe \(\{safeInsetMm\}mm\)/, 'Legacy English-only Safe legend must be replaced');
});
