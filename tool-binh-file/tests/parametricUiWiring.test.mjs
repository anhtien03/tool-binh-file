/**
 * Parametric Dynamic Mark & Safe-Zone Engine — UI Wiring Verification
 * (`PdfEditor.jsx` + `PdfCanvasPreview.jsx`)
 *
 * Verifies:
 *  1. Live exports in `parametricMarkGeometry.js` and `layeredAiExporter.js` match
 *     all imports and usage in `PdfEditor.jsx`.
 *  2. `PdfEditor.jsx` state (`safeZoneCornerStyle`, `graphtecMarginPreset`,
 *     `showSafeZoneOverlay`) and `parametricMarkLayout` useMemo wiring.
 *  3. `PdfEditor.jsx` UI controls:
 *     - Kiểu vùng an toàn (`Vung In`): `Vát chéo 45°`, `Khoét bậc 90°`, `Chữ nhật`
 *       + `Hiển thị khung Vung In (tự ẩn khi xuất)` checkbox.
 *     - Mức lề Graphtec (`graphtec_arms_t2`): `An toàn 22/32` vs `Chuẩn 15/25`.
 *     - Enforce `min={7}` on mark inset (`pontMarginMm`) + live parametric summary badge
 *       with `filterPlacementsBySafeZone`.
 *     - 1-click `Xuất File Cắt sạch (.ai — chỉ Boong + Khuôn bế)` calling
 *       `exportLayeredAiFiles(..., { exportMode: 'cut_only', ... })`.
 *  4. `PdfCanvasPreview.jsx` optional props (`parametricMarkLayout = null`,
 *     `showSafeZoneOverlay = false`), magenta `#ec008c` `Vung In` polygon outline,
 *     high-contrast red-on-black `backingPads` + red marks, and 3 horizontal
 *     `orientationDots` rendering.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import * as parametricMarkGeo from '../resources/js/engine/parametricMarkGeometry.js';
import * as layeredAiExporter from '../resources/js/engine/layeredAiExporter.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const PDF_EDITOR_PATH = path.join(ROOT, 'resources', 'js', 'components', 'PdfEditor.jsx');
const PDF_PREVIEW_PATH = path.join(ROOT, 'resources', 'js', 'components', 'PdfCanvasPreview.jsx');

const pdfEditorSrc = fs.readFileSync(PDF_EDITOR_PATH, 'utf8');
const pdfPreviewSrc = fs.readFileSync(PDF_PREVIEW_PATH, 'utf8');

test('PdfEditor.jsx imports all required parametricMarkGeometry symbols as live exports', () => {
  assert.match(pdfEditorSrc, /from ['"]\.\.\/engine\/parametricMarkGeometry['"]/);

  const requiredSymbols = [
    'SAFE_ZONE_CORNER_STYLES',
    'GRAPHTEC_MARGIN_PRESETS',
    'computeParametricMarkLayout',
    'filterPlacementsBySafeZone',
  ];
  for (const sym of requiredSymbols) {
    assert.ok(pdfEditorSrc.includes(sym), `PdfEditor.jsx must import/use ${sym}`);
    assert.ok(sym in parametricMarkGeo, `parametricMarkGeometry.js must export ${sym}`);
  }

  assert.equal(parametricMarkGeo.SAFE_ZONE_CORNER_STYLES.CHAMFER_45, 'chamfer_45');
  assert.equal(parametricMarkGeo.SAFE_ZONE_CORNER_STYLES.NOTCH_90, 'notch_90');
  assert.equal(parametricMarkGeo.SAFE_ZONE_CORNER_STYLES.RECT, 'rect');
  assert.equal(parametricMarkGeo.GRAPHTEC_MARGIN_PRESETS.STANDARD_SAFE, 'standard_safe');
  assert.equal(parametricMarkGeo.GRAPHTEC_MARGIN_PRESETS.COMPACT_ECONOMY, 'compact_economy');
  assert.equal(typeof parametricMarkGeo.computeParametricMarkLayout, 'function');
  assert.equal(typeof parametricMarkGeo.filterPlacementsBySafeZone, 'function');
  assert.equal(typeof layeredAiExporter.exportLayeredAiFiles, 'function');
});

test('PdfEditor.jsx wires parametric state, useMemo layout, safe-zone selectors, Graphtec margin presets, and cut_only export', () => {
  // State defaults
  assert.ok(
    pdfEditorSrc.includes('const [safeZoneCornerStyle, setSafeZoneCornerStyle] = useState(SAFE_ZONE_CORNER_STYLES.NOTCH_90)'),
    'safeZoneCornerStyle must default to SAFE_ZONE_CORNER_STYLES.NOTCH_90'
  );
  assert.ok(
    pdfEditorSrc.includes('const [graphtecMarginPreset, setGraphtecMarginPreset] = useState(GRAPHTEC_MARGIN_PRESETS.COMPACT_ECONOMY)'),
    'graphtecMarginPreset must default to GRAPHTEC_MARGIN_PRESETS.COMPACT_ECONOMY'
  );
  assert.ok(
    pdfEditorSrc.includes('const [showSafeZoneOverlay, setShowSafeZoneOverlay] = useState(true)'),
    'showSafeZoneOverlay must default to true'
  );

  // useMemo calls computeParametricMarkLayout & filterPlacementsBySafeZone
  assert.ok(pdfEditorSrc.includes('computeParametricMarkLayout({'), 'Must compute parametricMarkLayout via computeParametricMarkLayout');
  assert.ok(pdfEditorSrc.includes('filterPlacementsBySafeZone('), 'Must check corner clashes via filterPlacementsBySafeZone');

  // UI labels & options
  assert.ok(pdfEditorSrc.includes('Kiểu vùng an toàn (Vung In)'), 'Missing safe-zone selector label');
  assert.ok(pdfEditorSrc.includes('Vát chéo 45°'), 'Missing Vát chéo 45° option');
  assert.ok(pdfEditorSrc.includes('Khoét bậc 90°'), 'Missing Khoét bậc 90° option');
  assert.ok(pdfEditorSrc.includes('Hiển thị khung Vung In (tự ẩn khi xuất)'), 'Missing Vung In visibility checkbox');

  // Graphtec margin preset selector
  assert.ok(pdfEditorSrc.includes("sopMachineId === 'graphtec_sop'"), 'Graphtec margin preset must be gated on graphtec_sop');
  assert.ok(pdfEditorSrc.includes('Mức lề Graphtec'), 'Missing Mức lề Graphtec label');
  assert.ok(pdfEditorSrc.includes('An toàn 22/32'), 'Missing An toàn 22/32 standard Graphtec margin option');
  assert.ok(pdfEditorSrc.includes('Chuẩn 15/25'), 'Missing Chuẩn 15/25 compact Graphtec margin option');

  assert.ok(pdfEditorSrc.includes('Gọn 12/20'));
  assert.ok(pdfEditorSrc.includes('onClick={() => applyGraphtecMarginLevel(lv.id)}'));
  // Parametric summary badge + min=7 enforcement
  assert.ok(pdfEditorSrc.includes('data-testid="parametric-mark-summary-badge"'), 'Missing parametric summary badge');
  assert.ok(pdfEditorSrc.includes('Math.max(7, activeMachineProfile?.minMarkInsetMm ?? 7)'), 'Must enforce min 7mm inset');

  // 1-click clean cut-only .ai export button
  assert.ok(pdfEditorSrc.includes('Xuất File Cắt sạch (.ai — chỉ Boong + Khuôn bế)'), 'Missing 1-click cut-only .ai export button');
  assert.ok(pdfEditorSrc.includes("handleDownload('ai_cut_only')"), 'Cut-only button must call handleDownload("ai_cut_only")');
  assert.match(
    pdfEditorSrc,
    /exportLayeredAiFiles\(\{[\s\S]*?orientationDotsCount:\s*3[\s\S]*?exportMode:\s*isCutOnlyAi\s*\?\s*['"]cut_only['"]\s*:\s*['"]full['"][\s\S]*?safePolygonMm[\s\S]*?\}\)/,
    'exportLayeredAiFiles must receive orientationDotsCount: 3, exportMode ("cut_only" | "full"), and safePolygonMm'
  );

  // Props passed to PdfCanvasPreview
  assert.ok(pdfEditorSrc.includes('parametricMarkLayout={mode === \'sticker\' ? parametricMarkLayout : null}'), 'Must pass parametricMarkLayout prop to PdfCanvasPreview');
  assert.ok(pdfEditorSrc.includes('showSafeZoneOverlay={mode === \'sticker\' && showSafeZoneOverlay}'), 'Must pass showSafeZoneOverlay prop to PdfCanvasPreview');
});

test('PdfCanvasPreview.jsx wires optional parametricMarkLayout, magenta #ec008c Vung In polygon, red-on-black pads, and 3 orientation dots', () => {
  // Optional props with backward-compatible defaults
  assert.ok(pdfPreviewSrc.includes('parametricMarkLayout = null'), 'parametricMarkLayout prop must default to null');
  assert.ok(pdfPreviewSrc.includes('showSafeZoneOverlay = false'), 'showSafeZoneOverlay prop must default to false');

  // Safe-zone magenta #ec008c polygon rendering
  assert.ok(pdfPreviewSrc.includes('parametricMarkLayout.safePolygonMm'), 'Must draw safePolygonMm polygon');
  assert.ok(pdfPreviewSrc.includes('#ec008c'), 'Must use thin magenta (#ec008c) stroke for Vung In overlay');

  // High-contrast red-on-black backing pads + red marks
  assert.ok(pdfPreviewSrc.includes("'high_contrast_red_on_black'"), 'Must check high_contrast_red_on_black markColorMode');
  assert.ok(pdfPreviewSrc.includes('parametricMarkLayout.backingPads'), 'Must render black backingPads');

  // 3 horizontal orientation dots
  assert.ok(pdfPreviewSrc.includes('parametricMarkLayout.orientationDots'), 'Must render orientationDots on preview canvas');
});

test('Live contract check: computeParametricMarkLayout + filterPlacementsBySafeZone match PdfEditor.jsx arguments', () => {
  // 1. Sheet L Inward (3 horizontal orientation dots + high-contrast red-on-black backing pads)
  const lInwardLayout = parametricMarkGeo.computeParametricMarkLayout({
    sheetWidthMm: 330,
    sheetHeightMm: 390,
    profileId: 'sheet_l_inward',
    pontType: 'graphtec',
    markInsetMm: 10,
    markSizeMm: 10,
    strokeMm: 1.0,
    quietZoneMm: 4.0,
    cornerStyle: parametricMarkGeo.SAFE_ZONE_CORNER_STYLES.NOTCH_90,
    orientationDotsCount: 3,
    markColorMode: 'high_contrast_red_on_black',
  });

  assert.ok(lInwardLayout, 'computeParametricMarkLayout must return a layout object');
  assert.ok(Array.isArray(lInwardLayout.safePolygonMm) && lInwardLayout.safePolygonMm.length === 12, 'notch_90 safePolygonMm must have 12 vertices');
  assert.ok(Array.isArray(lInwardLayout.orientationDots) && lInwardLayout.orientationDots.length === 3, 'orientationDots must contain 3 dots');
  assert.ok(Array.isArray(lInwardLayout.backingPads) && lInwardLayout.backingPads.length === 4, 'backingPads must contain 4 corner pads');

  // 2. Graphtec Type 2 standard vs compact economy presets + 45° chamfer
  const t2Standard = parametricMarkGeo.computeParametricMarkLayout({
    sheetWidthMm: 330,
    sheetHeightMm: 390,
    profileId: 'graphtec_arms_t2',
    pontType: 'graphtecType2',
    markInsetMm: 10,
    markSizeMm: 10,
    strokeMm: 1.0,
    quietZoneMm: 4.0,
    cornerStyle: parametricMarkGeo.SAFE_ZONE_CORNER_STYLES.CHAMFER_45,
    marginPreset: parametricMarkGeo.GRAPHTEC_MARGIN_PRESETS.STANDARD_SAFE,
  });
  const t2Compact = parametricMarkGeo.computeParametricMarkLayout({
    sheetWidthMm: 330,
    sheetHeightMm: 390,
    profileId: 'graphtec_arms_t2',
    pontType: 'graphtecType2',
    markInsetMm: 10,
    markSizeMm: 10,
    strokeMm: 1.0,
    quietZoneMm: 4.0,
    cornerStyle: parametricMarkGeo.SAFE_ZONE_CORNER_STYLES.CHAMFER_45,
    marginPreset: parametricMarkGeo.GRAPHTEC_MARGIN_PRESETS.COMPACT_ECONOMY,
  });

  assert.equal(t2Standard.safePolygonMm.length, 8, 'chamfer_45 safePolygonMm must be an 8-vertex octagon');
  assert.equal(t2Standard.marginsMm.bottom, 32);
  assert.equal(t2Compact.marginsMm.bottom, 25);

  const samplePlacements = [
    { x: 100, y: 120, w: 50, h: 50 },
    { x: 2, y: 2, w: 20, h: 20 },
  ];
  const filtered = parametricMarkGeo.filterPlacementsBySafeZone(samplePlacements, t2Standard);
  assert.equal(filtered.kept.length, 1);
  assert.equal(filtered.excludedCount, 1);
});
