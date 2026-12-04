/**
 * Cutter Profiles & Workshop Specs — UI Wiring Verification (`PdfEditor.jsx`)
 *
 * Verifies:
 *  1. Live exports in `machineCompatibilityProfiles.js`, `straightGridCutlineExtension.js`,
 *     and `layeredAiExporter.js` match all imports in `PdfEditor.jsx`.
 *  2. Machine Profile dropdown uses `listVisibleMachineProfiles()` (4 clean vendor-neutral
 *     Vietnamese profiles + `Tùy chỉnh`), while `getMachineProfile()` resolves legacy IDs.
 *  3. `square` (`Boong vuông ■`) option in `pontType`, auto-apply of `defaultMarkInsetMm` /
 *     `minMarkInsetMm` / `markSizeMm`, and compact profile info badge (`strokeMm`, `Vùng an toàn`).
 *  4. `Màu boong theo chất liệu decal` (`markColorMode` state + `MARK_COLOR_MODES`) wired
 *     to `exportLayeredAiFiles` / V1 export options.
 *  5. `Kẻ lưới đường thẳng liên tục (1 dao — decal vỡ / tem vuông)` (`straightGridCutlines1Dao`)
 *     wired under `singleCut1Dao` to `generateStraightGridCutlines` & `buildStraightGridCutSvg`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import * as machineProfiles from '../resources/js/engine/machineCompatibilityProfiles.js';
import * as straightGridExt from '../resources/js/engine/straightGridCutlineExtension.js';
import * as layeredAiExporter from '../resources/js/engine/layeredAiExporter.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const PDF_EDITOR_PATH = path.join(ROOT, 'resources', 'js', 'components', 'PdfEditor.jsx');
const pdfEditorSrc = fs.readFileSync(PDF_EDITOR_PATH, 'utf8');

test('PdfEditor.jsx imports all required cutter profile, mark color, and 1-dao grid symbols as live exports', () => {
  assert.match(pdfEditorSrc, /from ['"]\.\.\/engine\/machineCompatibilityProfiles['"]/);
  for (const sym of ['listVisibleMachineProfiles', 'getMachineProfile', 'MARK_COLOR_MODES']) {
    assert.ok(pdfEditorSrc.includes(sym), `PdfEditor.jsx must import/use ${sym}`);
    assert.ok(sym in machineProfiles, `machineCompatibilityProfiles.js must export ${sym}`);
  }

  assert.match(pdfEditorSrc, /from ['"]\.\.\/engine\/straightGridCutlineExtension['"]/);
  for (const sym of ['generateStraightGridCutlines', 'buildStraightGridCutSvg']) {
    assert.ok(pdfEditorSrc.includes(sym), `PdfEditor.jsx must import/use ${sym}`);
    assert.equal(typeof straightGridExt[sym], 'function', `straightGridCutlineExtension.js must export function ${sym}`);
  }

  assert.match(pdfEditorSrc, /from ['"]\.\.\/engine\/layeredAiExporter['"]/);
  assert.ok(pdfEditorSrc.includes('exportLayeredAiFiles'), 'PdfEditor.jsx must import exportLayeredAiFiles');
  assert.equal(typeof layeredAiExporter.exportLayeredAiFiles, 'function');
});

test('Machine Profile dropdown uses listVisibleMachineProfiles() with 4 Vietnamese profiles + legacy fallback', () => {
  assert.ok(pdfEditorSrc.includes('listVisibleMachineProfiles().map('), 'Dropdown must iterate listVisibleMachineProfiles()');
  assert.ok(!pdfEditorSrc.includes('listMachineProfiles('), 'Dropdown must not use old listMachineProfiles()');
  assert.ok(pdfEditorSrc.includes('<option value="custom">Tùy chỉnh</option>'), 'Dropdown must include Tùy chỉnh option');

  const visible = machineProfiles.listVisibleMachineProfiles();
  assert.equal(visible.length, 4, 'listVisibleMachineProfiles() must return 4 visible profiles');
  const ids = visible.map((p) => p.id);
  assert.deepEqual(ids, ['cn_circle', 'cn_square', 'sheet_l_inward', 'graphtec_arms_t2']);

  // Verify legacy IDs still resolve cleanly through getMachineProfile()
  for (const legacyId of ['diecut_sheet_5mm', 'graphtec_arms_t1', 'graphtec_arms_t2']) {
    const resolved = machineProfiles.getMachineProfile(legacyId);
    assert.ok(resolved && resolved.id, `Legacy profile ID ${legacyId} must resolve cleanly`);
  }

  // Verify Graphtec Type 2 safeMarginsMm matches badge expectations
  const t2 = machineProfiles.getMachineProfile('graphtec_arms_t2');
  assert.equal(t2.markSizeMm, 10);
  assert.equal(t2.strokeMm, 1);
  assert.equal(t2.safeMarginsMm.left, 20);
  assert.equal(t2.safeMarginsMm.right, 20);
  assert.equal(t2.safeMarginsMm.top, 22);
  assert.equal(t2.safeMarginsMm.bottom, 32);
  assert.ok(t2.safeMarginsMm.cornerChamferMm > 0);
});

test('PdfEditor.jsx wires square pontType, profile auto-apply, and compact stroke/safe-margin badge', () => {
  assert.ok(pdfEditorSrc.includes('<option value="square">Boong vuông ■</option>'), 'Missing square pontType option');
  assert.ok(pdfEditorSrc.includes("nextPont === 'square'"), 'Missing square pontType -> cn_square mapping');
  assert.ok(pdfEditorSrc.includes('setPontSizeMm(prof.markSizeMm)'), 'Profile change must auto-apply markSizeMm');
  assert.ok(
    pdfEditorSrc.includes('setPontMarginMm(Math.max(prof.minMarkInsetMm ?? 7, prof.defaultMarkInsetMm ?? 10))'),
    'Profile change must auto-apply defaultMarkInsetMm with minMarkInsetMm floor'
  );
  assert.ok(pdfEditorSrc.includes('data-testid="machine-profile-info-badge"'), 'Missing compact profile info badge');
  assert.ok(pdfEditorSrc.includes('activeMachineProfile.strokeMm'), 'Badge must display strokeMm');
  assert.ok(pdfEditorSrc.includes('Vùng an toàn:'), 'Badge must display Vùng an toàn');
  assert.ok(pdfEditorSrc.includes('vát góc 45°'), 'Badge must display 45° corner chamfer note for Graphtec Type 2');
});

test('PdfEditor.jsx wires Màu boong theo chất liệu decal (markColorMode) into state and export options', () => {
  assert.equal(machineProfiles.MARK_COLOR_MODES.STANDARD_K100, 'standard_k100');
  assert.equal(machineProfiles.MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK, 'high_contrast_red_on_black');

  assert.ok(
    pdfEditorSrc.includes('const [markColorMode, setMarkColorMode] = useState(MARK_COLOR_MODES.STANDARD_K100)'),
    'markColorMode state must default to MARK_COLOR_MODES.STANDARD_K100'
  );
  assert.ok(pdfEditorSrc.includes('Màu boong theo chất liệu decal'), 'Missing Màu boong theo chất liệu decal label');
  assert.ok(pdfEditorSrc.includes('Tiêu chuẩn (Đen K100)'), 'Missing standard K100 option');
  assert.ok(
    pdfEditorSrc.includes('Tương phản cao (Nền đen – Boong đỏ — decal 7 màu / xi / Kraft)'),
    'Missing high contrast red-on-black option'
  );
  assert.match(
    pdfEditorSrc,
    /exportLayeredAiFiles\(\{[\s\S]*?markColorMode[\s\S]*?\}\)/,
    'markColorMode must be passed into exportLayeredAiFiles'
  );
  assert.match(
    pdfEditorSrc,
    /exportV1StickerBatchBundle\(\{[\s\S]*?markColorMode[\s\S]*?\}\)/,
    'markColorMode must be passed into V1 export options'
  );
});

test('PdfEditor.jsx wires 1-Dao straight grid cutlines checkbox, summary badge, and live extension contract', () => {
  assert.ok(
    pdfEditorSrc.includes('const [straightGridCutlines1Dao, setStraightGridCutlines1Dao] = useState(false)'),
    'Missing straightGridCutlines1Dao state'
  );
  assert.ok(
    pdfEditorSrc.includes('Kẻ lưới đường thẳng liên tục (1 dao — decal vỡ / tem vuông)'),
    'Missing 1-Dao straight grid checkbox label'
  );
  assert.ok(pdfEditorSrc.includes('data-testid="straight-grid-1dao-summary"'), 'Missing 1-Dao summary badge');
  assert.ok(pdfEditorSrc.includes('generateStraightGridCutlines({'), 'Must call generateStraightGridCutlines');
  assert.ok(pdfEditorSrc.includes('buildStraightGridCutSvg({'), 'Must call buildStraightGridCutSvg for SVG export');
  assert.match(
    pdfEditorSrc,
    /exportLayeredAiFiles\(\{[\s\S]*?straightGridCutlines:/,
    'straightGridCutlines must be passed into exportLayeredAiFiles'
  );

  // Live contract test matching PdfEditor.jsx arguments
  const grid = straightGridExt.generateStraightGridCutlines({
    originXmm: 15,
    originYmm: 20,
    cols: 4,
    rows: 5,
    cellWmm: 50,
    cellHmm: 40,
    overcutMm: 1.5,
  });
  assert.equal(grid.verticalLines.length, 5);
  assert.equal(grid.horizontalLines.length, 6);
  assert.equal(grid.segmentCount, 11);
  assert.ok(grid.savedDoubleCutEdges > 0);

  const svg = straightGridExt.buildStraightGridCutSvg({
    sheetWidthMm: 330,
    sheetHeightMm: 390,
    gridCutlines: grid,
  });
  assert.ok(typeof svg === 'string' && svg.includes('<svg') && svg.includes('<line'));
});
