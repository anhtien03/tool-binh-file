/**
 * UX-3 Part C — Workspace Cohesion, Shortcuts/Help Modal,
 * Studio Switcher PDF Snake Routing, Shared File Persistence,
 * and Unified #087F5B Brand Polish Verification
 * (`PdfEditor.jsx` + `PrepressToolsStudio.jsx`)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PDF_EDITOR_PATH = path.join(ROOT, 'resources', 'js', 'components', 'PdfEditor.jsx');
const PREPRESS_STUDIO_PATH = path.join(ROOT, 'resources', 'js', 'components', 'PrepressToolsStudio.jsx');

const pdfEditorSrc = fs.readFileSync(PDF_EDITOR_PATH, 'utf8');
const prepressStudioSrc = fs.readFileSync(PREPRESS_STUDIO_PATH, 'utf8');

const PDF_SNAKE_TOOLS = ['headerFooter', 'split', 'insertPages', 'pdfOverlay', 'flipShuffle'];

test('PdfEditor.jsx imports and renders PkShortcutsModal with Top Bar [?] button and F1 / ? shortcuts', () => {
  assert.match(
    pdfEditorSrc,
    /import\s*\{[^}]*\bPkShortcutsModal\b[^}]*\}\s*from\s*['"]\.\/PrintKitUI['"]/,
    'PdfEditor.jsx must import PkShortcutsModal from ./PrintKitUI'
  );
  assert.ok(
    pdfEditorSrc.includes('const [showShortcutsModal, setShowShortcutsModal] = useState(false)'),
    'PdfEditor.jsx must declare showShortcutsModal state'
  );
  assert.match(
    pdfEditorSrc,
    /e\.key === ['"]F1['"]/,
    'PdfEditor.jsx must wire F1 keyboard shortcut to toggle PkShortcutsModal'
  );
  assert.match(
    pdfEditorSrc,
    /e\.key === ['"]\?['"]/,
    'PdfEditor.jsx must wire ? keyboard shortcut (outside inputs) to toggle PkShortcutsModal'
  );
  assert.ok(
    pdfEditorSrc.includes('Phím tắt & Hướng dẫn'),
    'PdfEditor.jsx Top Bar must include the [?] Phím tắt & Hướng dẫn button'
  );
  assert.match(
    pdfEditorSrc,
    /<PkShortcutsModal[\s\S]*?open=\{showShortcutsModal\}[\s\S]*?onClose=\{\(\) => setShowShortcutsModal\(false\)\}/,
    'PdfEditor.jsx must render <PkShortcutsModal open={showShortcutsModal} onClose={() => setShowShortcutsModal(false)} />'
  );
});

test('PdfEditor.jsx adds all 5 PDF Snake tools to StudioSwitcherMenu Chuẩn hóa File PDF and routes them to FilePrepStudio', () => {
  const groupMatch = pdfEditorSrc.match(
    /title:\s*'Chuẩn hóa File PDF'[\s\S]*?items:\s*\[([\s\S]*?)\]/
  );
  assert.ok(groupMatch, 'StudioSwitcherMenu must contain the "Chuẩn hóa File PDF" group');

  for (const toolId of PDF_SNAKE_TOOLS) {
    assert.ok(
      groupMatch[1].includes(`id: '${toolId}'`),
      `Chuẩn hóa File PDF group must include PDF Snake tool id: ${toolId}`
    );
  }

  // Verify routing to <FilePrepStudio activeTool={activeStudio} ... />
  assert.match(
    pdfEditorSrc,
    /\['headerFooter',\s*'split',\s*'insertPages',\s*'pdfOverlay',\s*'flipShuffle'\]\.includes\(activeStudio\)[\s\S]*?<FilePrepStudio\s+activeTool=\{activeStudio\}/,
    'All 5 PDF Snake tool IDs must route to <FilePrepStudio activeTool={activeStudio} ... />'
  );
});

test('PdfEditor.jsx preserves shared prepress file state across studio switches via sharedPrepressCacheRef', () => {
  assert.ok(
    pdfEditorSrc.includes('const sharedPrepressCacheRef = useRef('),
    'PdfEditor.jsx must maintain sharedPrepressCacheRef across studio switches'
  );
  assert.match(
    pdfEditorSrc,
    /<FilePrepStudio[\s\S]*?initialFile=\{sourceFiles\[0\]\?\.file \|\| sharedPrepressCacheRef\.current\.lastFile \|\| null\}/,
    'FilePrepStudio must receive persisted initialFile fallback from sharedPrepressCacheRef'
  );
  assert.match(
    pdfEditorSrc,
    /<PrepressToolsStudio[\s\S]*?initialFile=\{sourceFiles\[0\]\?\.file \|\| sharedPrepressCacheRef\.current\.lastFile \|\| null\}[\s\S]*?sharedCacheRef=\{sharedPrepressCacheRef\}/,
    'PrepressToolsStudio must receive persisted initialFile fallback and sharedCacheRef'
  );
});

test('PdfEditor.jsx has zero legacy #146C53 hex tokens and uses #087F5B', () => {
  assert.doesNotMatch(
    pdfEditorSrc,
    /#146c53/i,
    'PdfEditor.jsx must not contain any legacy #146C53 hex tokens'
  );
  assert.ok(
    pdfEditorSrc.includes('#087F5B'),
    'PdfEditor.jsx must use the unified #087F5B brand green token'
  );
});

test('PrepressToolsStudio.jsx imports and uses PkUploadDropzone and has zero legacy #146C53 hex tokens', () => {
  assert.match(
    prepressStudioSrc,
    /import\s*\{[^}]*\bPkUploadDropzone\b[^}]*\}\s*from\s*['"]\.\/PrintKitUI['"]/,
    'PrepressToolsStudio.jsx must import PkUploadDropzone from ./PrintKitUI'
  );
  assert.match(
    prepressStudioSrc,
    /<PkUploadDropzone[\s\S]*?accept="\.pdf,application\/pdf"[\s\S]*?onFilesSelected=/,
    'PrepressToolsStudio.jsx must render <PkUploadDropzone accept=".pdf,application/pdf" ... onFilesSelected={...} /> when no PDF is loaded'
  );
  assert.ok(
    prepressStudioSrc.includes('accept=".xlsx,.csv,.txt"'),
    'PrepressToolsStudio.jsx must preserve VDP .xlsx,.csv,.txt file input'
  );
  assert.doesNotMatch(
    prepressStudioSrc,
    /#146c53/i,
    'PrepressToolsStudio.jsx must not contain any legacy #146C53 hex tokens'
  );
});
