import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const PRINTKIT_UI_PATH = path.join(ROOT, 'resources/js/components/PrintKitUI.jsx');
const FILE_PREP_PATH = path.join(ROOT, 'resources/js/components/FilePrepStudio.jsx');
const PDF_SNAKE_UTILS_PATH = path.join(ROOT, 'resources/js/engine/pdfSnakeUtilities.js');

const printKitSrc = fs.readFileSync(PRINTKIT_UI_PATH, 'utf8');
const filePrepSrc = fs.readFileSync(FILE_PREP_PATH, 'utf8');

test('PrintKitUI.jsx exports PkUploadDropzone, PkZoomBar, and PkShortcutsModal with #087F5B design system', () => {
  assert.match(printKitSrc, /export\s+function\s+PkUploadDropzone\s*\(/);
  assert.match(printKitSrc, /export\s+function\s+PkZoomBar\s*\(/);
  assert.match(printKitSrc, /export\s+function\s+PkShortcutsModal\s*\(/);

  // Unified emerald #087F5B, zero legacy #146C53
  assert.ok(printKitSrc.includes('#087F5B'), 'Expected #087F5B primary emerald token in PrintKitUI.jsx');
  assert.equal(printKitSrc.includes('#146C53'), false, 'Found legacy #146C53 token in PrintKitUI.jsx');
});

test('PkUploadDropzone supports drag-and-drop, click-to-browse, compact mode, and expected props', () => {
  assert.ok(printKitSrc.includes("accept = '.pdf,application/pdf'"));
  assert.ok(printKitSrc.includes('multiple = false'));
  assert.ok(printKitSrc.includes("title = 'Thả file PDF vào đây hoặc bấm chọn'"));
  assert.ok(printKitSrc.includes("subtitle = 'Hỗ trợ kéo-thả trực tiếp, xử lý cục bộ trên trình duyệt'"));
  assert.ok(printKitSrc.includes('onFilesSelected'));
  assert.ok(printKitSrc.includes('compact = false'));
  assert.ok(printKitSrc.includes('onDragOver'));
  assert.ok(printKitSrc.includes('onDrop'));
  assert.ok(printKitSrc.includes('focus-within:ring-2 focus-within:ring-[#087F5B]'));
});

test('PkZoomBar supports zoom, onZoomChange, onFit, min, max, extraActions, and Vừa khung', () => {
  assert.ok(printKitSrc.includes('zoom, onZoomChange, onFit, min = 0.4, max = 4, extraActions = null'));
  assert.ok(printKitSrc.includes('Vừa khung'));
  assert.ok(printKitSrc.includes('{Math.round(safeZoom * 100)}%'));
});

test('PkShortcutsModal provides Vietnamese shortcuts and print tips', () => {
  assert.ok(printKitSrc.includes('open, onClose'));
  assert.ok(printKitSrc.includes('Ctrl+K'));
  assert.ok(printKitSrc.includes('Space'));
  assert.ok(printKitSrc.includes('Ctrl+0'));
  assert.ok(printKitSrc.includes('Escape'));
  assert.ok(printKitSrc.includes('Actual Size (100%)'));
  assert.ok(printKitSrc.includes('File In') && printKitSrc.includes('File Cắt sạch'));
});

test('FilePrepStudio.jsx adopts PkUploadDropzone & PkZoomBar and eliminates #146C53', () => {
  assert.match(
    filePrepSrc,
    /import\s+\{\s*PkIcon,\s*PkUploadDropzone,\s*PkZoomBar\s*\}\s+from\s+['"]\.\/PrintKitUI['"]/
  );
  assert.ok(filePrepSrc.includes('<PkUploadDropzone'), 'Expected <PkUploadDropzone /> usage in FilePrepStudio.jsx');
  assert.ok(filePrepSrc.includes('<PkZoomBar'), 'Expected <PkZoomBar /> usage in FilePrepStudio.jsx');
  assert.equal(filePrepSrc.includes('#146C53'), false, 'Found legacy #146C53 token in FilePrepStudio.jsx');
  assert.ok(filePrepSrc.includes('#087F5B'), 'Expected unified #087F5B token in FilePrepStudio.jsx');
});

test('FilePrepStudio.jsx wires internal sub-tab switcher and all 5 new PDF Snake modes', () => {
  const allModes = [
    'organizer',
    'resize',
    'crop',
    'trimShift',
    'overlay',
    'headerFooter',
    'split',
    'insertPages',
    'pdfOverlay',
    'flipShuffle',
  ];
  for (const mode of allModes) {
    assert.ok(filePrepSrc.includes(`id: '${mode}'`), `Missing sub-tab definition for mode: ${mode}`);
  }

  // Mode 1: headerFooter
  assert.ok(filePrepSrc.includes("currentTool === 'headerFooter'"));
  assert.ok(filePrepSrc.includes('[page-number]'));
  assert.ok(filePrepSrc.includes('[page-count]'));
  assert.ok(filePrepSrc.includes('[sheet-number]'));
  assert.ok(filePrepSrc.includes('[file-name]'));
  assert.ok(filePrepSrc.includes('applyHeaderFooterSlug('));
  assert.ok(filePrepSrc.includes('alternateOddEven'));

  // Mode 2: split
  assert.ok(filePrepSrc.includes("currentTool === 'split'"));
  assert.ok(filePrepSrc.includes('splitPdfByChunkSize('));
  assert.ok(filePrepSrc.includes('2000'));

  // Mode 3: insertPages
  assert.ok(filePrepSrc.includes("currentTool === 'insertPages'"));
  assert.ok(filePrepSrc.includes('insertPagesInterval('));
  assert.ok(filePrepSrc.includes('insertBeforePage'));
  assert.ok(filePrepSrc.includes('repeatEveryPages'));

  // Mode 4: pdfOverlay
  assert.ok(filePrepSrc.includes("currentTool === 'pdfOverlay'"));
  assert.ok(filePrepSrc.includes('overlayPdfVector('));
  assert.ok(filePrepSrc.includes('paddingXmm'));
  assert.ok(filePrepSrc.includes('paddingYmm'));

  // Mode 5: flipShuffle
  assert.ok(filePrepSrc.includes("currentTool === 'flipShuffle'"));
  assert.ok(filePrepSrc.includes('flipPdfPages('));
  assert.ok(filePrepSrc.includes('applyShuffleToPdf('));
  assert.ok(filePrepSrc.includes('parseShuffleExpression('));
});

test('FilePrepStudio.jsx imports match live exports of pdfSnakeUtilities.js 1:1', async () => {
  const expectedImports = [
    'ANCHOR_LOCATIONS',
    'parsePageExpression',
    'parseShuffleExpression',
    'applyHeaderFooterSlug',
    'splitPdfByChunkSize',
    'insertPagesInterval',
    'overlayPdfVector',
    'flipPdfPages',
    'applyShuffleToPdf',
  ];

  const importBlockMatch = filePrepSrc.match(
    /import\s+\{([^}]*)\}\s+from\s+['"]\.\.\/engine\/pdfSnakeUtilities['"]/
  );
  assert.ok(importBlockMatch, 'FilePrepStudio.jsx must import from ../engine/pdfSnakeUtilities');

  const importedNames = importBlockMatch[1]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const sym of expectedImports) {
    assert.ok(importedNames.includes(sym), `FilePrepStudio.jsx missing import: ${sym}`);
  }

  // Verify live module parity when pdfSnakeUtilities.js is present
  assert.ok(
    fs.existsSync(PDF_SNAKE_UTILS_PATH),
    `Expected ${PDF_SNAKE_UTILS_PATH} to exist for live export parity check`
  );
  const mod = await import(pathToFileURL(PDF_SNAKE_UTILS_PATH).href);
  for (const sym of importedNames) {
    assert.ok(sym in mod, `pdfSnakeUtilities.js is missing live export: ${sym}`);
  }
  assert.equal(mod.ANCHOR_LOCATIONS.TOP_CENTER, 'topCenter');
  assert.equal(mod.ANCHOR_LOCATIONS.CENTER, 'center');
  assert.equal(typeof mod.parsePageExpression, 'function');
  assert.equal(typeof mod.parseShuffleExpression, 'function');
  assert.equal(typeof mod.applyHeaderFooterSlug, 'function');
  assert.equal(typeof mod.splitPdfByChunkSize, 'function');
  assert.equal(typeof mod.insertPagesInterval, 'function');
  assert.equal(typeof mod.overlayPdfVector, 'function');
  assert.equal(typeof mod.flipPdfPages, 'function');
  assert.equal(typeof mod.applyShuffleToPdf, 'function');
});
