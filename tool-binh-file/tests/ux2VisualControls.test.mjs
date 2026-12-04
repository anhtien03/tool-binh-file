import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const VISUAL_CONTROLS_PATH = path.join(ROOT, 'resources/js/components/VisualControls.jsx');
const src = fs.readFileSync(VISUAL_CONTROLS_PATH, 'utf8');

const REQUIRED_EXPORTS = [
  'FlowPatternPicker',
  'BookBindingPicker',
  'AlignmentGridPicker',
  'MarkShapePicker',
  'SafeZoneCornerPicker',
  'StudioSwitcherMenu',
  'ExportSplitButton',
  'QuickStartEmptyState',
];

test('VisualControls.jsx exports all 8 required named components and imports PkIcon', () => {
  assert.match(src, /import\s+React\b.*from\s+['"]react['"]/);
  assert.match(src, /import\s+\{\s*PkIcon\s*\}\s+from\s+['"]\.\/PrintKitUI['"]/);

  for (const name of REQUIRED_EXPORTS) {
    const re = new RegExp(`export\\s+function\\s+${name}\\s*\\(`);
    assert.match(src, re, `Missing named export: ${name}`);
  }

  // Uses PrintKit emerald primary accent consistently
  assert.ok(src.includes('#087F5B'), 'Expected PrintKit emerald #087F5B accent');
});

test('FlowPatternPicker provides Z, S, N visual SVG buttons with Vietnamese labels', () => {
  assert.ok(src.includes("id: 'Z'") && src.includes("label: 'Chữ Z'"));
  assert.ok(src.includes("id: 'S'") && src.includes("label: 'Chữ S'"));
  assert.ok(src.includes("id: 'N'") && src.includes("label: 'Chữ N'"));
  assert.ok(src.includes('1→2→3→4'));
  assert.match(src, /<svg\s+viewBox=/);
});

test('BookBindingPicker provides left, right, and allowTop top SVG options', () => {
  assert.match(src, /export function BookBindingPicker\(\{\s*value\s*=\s*'left',\s*onChange,\s*allowTop\s*=\s*true\s*\}\)/);
  assert.ok(src.includes("id: 'left'") && src.includes('Mở trái') && src.includes('2→3'));
  assert.ok(src.includes("id: 'right'") && src.includes('Mở phải') && src.includes('3←2'));
  assert.ok(src.includes("id: 'top'") && src.includes('Gáy trên / Lịch') && src.includes('2↓3'));
});

test('AlignmentGridPicker provides 3x3 visual anchor grid with alias support', () => {
  assert.ok(src.includes('topLeft') && src.includes('topCenter') && src.includes('bottomLeft'));
  assert.ok(src.includes("id: 'center'") && src.includes('Canh giữa trung tâm'));
  assert.ok(src.includes('grid-cols-3'));
});

test('MarkShapePicker provides all 6 registration mark SVG options', () => {
  assert.ok(src.includes("id: 'circle5mm'") && src.includes('● Tròn'));
  assert.ok(src.includes("id: 'circleHollow'") && src.includes('○ Rỗng'));
  assert.ok(src.includes("id: 'square'") && src.includes('■ Vuông'));
  assert.ok(src.includes("id: 'graphtec'") && src.includes('┌┐ L ôm trong'));
  assert.ok(src.includes("id: 'graphtecType2'") && src.includes('┘└ L ngược'));
  assert.ok(src.includes("id: 'none'") && src.includes('Không'));
});

test('SafeZoneCornerPicker provides chamfer_45, notch_90, and rect SVG options', () => {
  assert.ok(src.includes("id: 'chamfer_45'") && src.includes('Vát 45°'));
  assert.ok(src.includes("id: 'notch_90'") && src.includes('Khoét 90°'));
  assert.ok(src.includes("id: 'rect'") && src.includes('Chữ nhật'));
});

test('StudioSwitcherMenu includes Ctrl+K hint, instant search, Escape/click-outside, and 5 groups', () => {
  assert.ok(src.includes('Ctrl+K'));
  assert.ok(src.includes('Tìm công cụ...'));
  assert.ok(src.includes("e.key === 'Escape'"));
  assert.ok(src.includes("addEventListener('mousedown'"));
  assert.ok(src.includes('openExternal') && src.includes('onOpenChange'));

  const expectedGroups = [
    'Bình Bài In',
    'Chế bản & Đường cắt',
    'Chuẩn hóa File PDF',
    'Bao bì & Dữ liệu',
    'Tiện ích xưởng',
  ];
  for (const group of expectedGroups) {
    assert.ok(src.includes(group), `Missing studio group: ${group}`);
  }
});

test('ExportSplitButton supports primary action, loading/disabled state, and dropdown menuItems', () => {
  assert.ok(src.includes("primaryLabel = 'Xuất File IN'"));
  assert.ok(src.includes('onPrimaryClick'));
  assert.ok(src.includes('primaryDisabled = false'));
  assert.ok(src.includes('loading = false'));
  assert.ok(src.includes('menuItems = []'));
  assert.ok(src.includes('item.divider'));
  assert.ok(src.includes('item.sublabel'));
});

test('QuickStartEmptyState provides drag-and-drop upload zone and 4 quick-start cards', () => {
  assert.ok(src.includes('onPickTask') && src.includes('onFilesSelected'));
  assert.ok(src.includes('onDragOver') && src.includes('onDrop'));
  assert.ok(src.includes('accept=".pdf,application/pdf,image/*"'));

  const expectedCards = [
    ['namecard', 'Bình Cắt Xén / Namecard / Tờ rơi'],
    ['sticker', 'Bình Tem Bế Tự Động'],
    ['booklet', 'Bình Sách, Catalog & Tờ gấp 3D'],
    ['dieline', 'Thiết Kế Khuôn Hộp Bao Bì 3D'],
  ];
  for (const [id, title] of expectedCards) {
    assert.ok(src.includes(`id: '${id}'`), `Missing quick-start card id: ${id}`);
    assert.ok(src.includes(title), `Missing quick-start card title: ${title}`);
  }
});

test('VisualControls.jsx contains multiple crisp SVG visual icons and balanced JSX structure', () => {
  const svgMatches = src.match(/<svg\b/g) || [];
  assert.ok(svgMatches.length >= 15, `Expected at least 15 SVG icons, found ${svgMatches.length}`);

  const openSvgs = (src.match(/<svg\b/g) || []).length;
  const closeSvgs = (src.match(/<\/svg>/g) || []).length;
  assert.equal(openSvgs, closeSvgs, 'Mismatched <svg> / </svg> tags');
});
