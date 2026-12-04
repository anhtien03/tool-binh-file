/**
 * UX-2 Part B — 3-Zone Workspace Shell, Studio Switcher (Ctrl+K),
 * Progressive Disclosure Inspector ([Cơ bản | Nâng cao]),
 * Unified Export Split Button, Visual Icon Controls, and
 * Task-First Quick-Start Empty State Verification (`PdfEditor.jsx`)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PDF_EDITOR_PATH = path.join(ROOT, 'resources', 'js', 'components', 'PdfEditor.jsx');
const pdfEditorSrc = fs.readFileSync(PDF_EDITOR_PATH, 'utf8');

test('PdfEditor.jsx imports all required UX-2 VisualControls components', () => {
  assert.match(pdfEditorSrc, /from ['"]\.\/VisualControls['"]/);

  const requiredImports = [
    'FlowPatternPicker',
    'BookBindingPicker',
    'MarkShapePicker',
    'SafeZoneCornerPicker',
    'StudioSwitcherMenu',
    'ExportSplitButton',
    'QuickStartEmptyState',
  ];

  for (const sym of requiredImports) {
    assert.ok(pdfEditorSrc.includes(sym), `PdfEditor.jsx must import and use ${sym}`);
  }
});

test('3-Zone Workspace Shell defaults isToolRailCollapsed to true and wires StudioSwitcherMenu + Ctrl+K', () => {
  // Default right tool rail collapsed so canvas gets maximum space on 1366-1440px screens
  assert.ok(
    pdfEditorSrc.includes('const [isToolRailCollapsed, setIsToolRailCollapsed] = useState(true)'),
    'isToolRailCollapsed must default to true for 3-Zone Workspace Shell'
  );

  // Global Ctrl+K / Cmd+K shortcut
  assert.ok(
    pdfEditorSrc.includes('const [studioMenuOpen, setStudioMenuOpen] = useState(false)'),
    'studioMenuOpen state must be defined'
  );
  assert.match(
    pdfEditorSrc,
    /\(e\.ctrlKey \|\| e\.metaKey\) && e\.key\.toLowerCase\(\) === ['"]k['"]/,
    'Global Ctrl+K / Cmd+K shortcut must toggle StudioSwitcherMenu'
  );

  // 5 clean Vietnamese Studio Switcher groups
  const expectedGroups = [
    'Bình Bài In',
    'Chế bản & Đường cắt',
    'Chuẩn hóa File PDF',
    'Bao bì & Dữ liệu',
    'Tiện ích xưởng',
  ];
  for (const grp of expectedGroups) {
    assert.ok(pdfEditorSrc.includes(`title: '${grp}'`), `Missing StudioSwitcherMenu group: ${grp}`);
  }

  // StudioSwitcherMenu mounted in Top Bar with expected props
  assert.match(
    pdfEditorSrc,
    /<StudioSwitcherMenu[\s\S]*?activeStudio=\{activeStudio\}[\s\S]*?activeLabel=\{activeStudioLabel\}[\s\S]*?groups=\{studioSwitcherGroups\}[\s\S]*?openExternal=\{studioMenuOpen\}[\s\S]*?onOpenChange=\{setStudioMenuOpen\}[\s\S]*?onSelectStudio=/,
    'StudioSwitcherMenu must be mounted with all required contract props'
  );
});

test('Progressive Disclosure Inspector wires inspectorTab ([Cơ bản | Nâng cao]) defaulting to basic', () => {
  assert.ok(
    pdfEditorSrc.includes("const [inspectorTab, setInspectorTab] = useState('basic')"),
    'inspectorTab must default to "basic"'
  );
  assert.ok(
    pdfEditorSrc.includes('data-testid="inspector-mode-tabs"'),
    'Inspector must render segmented tabs with data-testid="inspector-mode-tabs"'
  );
  assert.ok(pdfEditorSrc.includes("setInspectorTab('basic')"), 'Must have Cơ bản tab switcher');
  assert.ok(pdfEditorSrc.includes("setInspectorTab('advanced')"), 'Must have Nâng cao tab switcher');
  assert.ok(pdfEditorSrc.includes('Cơ bản'), 'Missing Cơ bản tab label');
  assert.ok(pdfEditorSrc.includes('Nâng cao'), 'Missing Nâng cao tab label');
  assert.ok(
    pdfEditorSrc.includes("inspectorTab === 'advanced'"),
    'Advanced press/telemetry controls must be progressively disclosed via inspectorTab === "advanced"'
  );
});

test('Unified ExportSplitButton is mounted with primary CTA and organized dropdown menu items', () => {
  assert.match(
    pdfEditorSrc,
    /<ExportSplitButton[\s\S]*?primaryLabel=\{[\s\S]*?Xuất File IN[\s\S]*?\}[\s\S]*?onPrimaryClick=\{\(\) => handleDownload\('print'\)\}[\s\S]*?primaryDisabled=\{[\s\S]*?loading=\{[\s\S]*?menuItems=\{\[/,
    'ExportSplitButton must be mounted with primaryLabel, onPrimaryClick, primaryDisabled, loading, and menuItems'
  );
  assert.match(
    pdfEditorSrc,
    /<ExportSplitButton[\s\S]*?Xuất File Cắt sạch \(\.ai — chỉ Boong \+ Khuôn bế\)[\s\S]*?Xuất ảnh PNG\/JPG[\s\S]*?Lưu dự án \(\.printkit\)[\s\S]*?Mở dự án \(\.printkit\)/,
    'ExportSplitButton dropdown must include Cut-Only .ai, PNG/JPG raster, Save .printkit, and Open .printkit'
  );
});

test('Visual Icon Controls are integrated for flowPattern, bookletBinding, pontType, and safeZoneCornerStyle', () => {
  assert.match(
    pdfEditorSrc,
    /<FlowPatternPicker[\s\S]*?value=\{flowPattern\}[\s\S]*?onChange=\{setFlowPattern\}/,
    'FlowPatternPicker must be bound to flowPattern / setFlowPattern'
  );
  assert.match(
    pdfEditorSrc,
    /<BookBindingPicker[\s\S]*?value=\{bookletBinding\}[\s\S]*?onChange=\{setBookletBinding\}[\s\S]*?allowTop=\{bookletStyle === EXTENDED_BOOKLET_STYLES\.WIRE_O\}/,
    'BookBindingPicker must be bound to bookletBinding / setBookletBinding with allowTop for Wire-O'
  );
  assert.match(
    pdfEditorSrc,
    /<MarkShapePicker[\s\S]*?value=\{pontType\}[\s\S]*?onChange=\{/,
    'MarkShapePicker must be bound to pontType'
  );
  assert.match(
    pdfEditorSrc,
    /<SafeZoneCornerPicker[\s\S]*?value=\{safeZoneCornerStyle\}[\s\S]*?onChange=\{setSafeZoneCornerStyle\}/,
    'SafeZoneCornerPicker must be bound to safeZoneCornerStyle / setSafeZoneCornerStyle'
  );
});

test('Task-First QuickStartEmptyState renders when activeStudio === viewer and sourceFiles.length === 0', () => {
  assert.match(
    pdfEditorSrc,
    /sourceFiles\.length === 0 && !isV1StickerActive && \([\s\S]*?activeStudio === 'viewer' \? \([\s\S]*?<QuickStartEmptyState[\s\S]*?onPickTask=\{[\s\S]*?onFilesSelected=\{/,
    'QuickStartEmptyState must render when activeStudio === "viewer" and sourceFiles.length === 0'
  );
});
