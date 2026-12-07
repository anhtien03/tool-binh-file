import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SOP_CONSTANTS,
  SOP_MACHINE_IDS,
  CUT_KNIFE_MODES,
  SOP_MACHINE_PRESETS,
  DECAL_SUBSTRATE_PRESETS,
  getSopMachinePreset,
  getDecalSubstratePreset,
  resolveSopRules,
} from '../resources/js/engine/digitalDieCutSopEngine.js';

test('SOP-01: Constants, machine IDs, cut knife modes, and presets are frozen and match workshop specs', () => {
  assert.ok(Object.isFrozen(SOP_CONSTANTS));
  assert.deepEqual(SOP_CONSTANTS, {
    MIN_BLEED_MM: 1.0,
    MIN_CONTENT_SAFE_INSET_MM: 1.0,
    MIN_TWO_KNIFE_GUTTER_MM: 2.0,
    MIN_MARK_QUIET_ZONE_MM: 4.0,
    AVITECH_MIN_AREA_CM2: 9.0,
    AVITECH_MIN_AREA_MM2: 900.0,
    DEFAULT_1DAO_OVERCUT_MM: 1.5,
  });

  assert.ok(Object.isFrozen(SOP_MACHINE_IDS));
  assert.deepEqual(SOP_MACHINE_IDS, {
    GRAPHTEC: 'graphtec_sop',
    AVITECH: 'avitech_sop',
    CUSTOM: 'custom',
  });

  assert.ok(Object.isFrozen(CUT_KNIFE_MODES));
  assert.deepEqual(CUT_KNIFE_MODES, {
    TWO_KNIFE: 'two_knife',
    SINGLE_KNIFE: 'single_knife',
  });

  assert.ok(Object.isFrozen(SOP_MACHINE_PRESETS));
  const graphtec = getSopMachinePreset('graphtec_sop');
  const avitech = getSopMachinePreset('avitech_sop');
  assert.equal(getSopMachinePreset('custom'), null);
  assert.equal(getSopMachinePreset('unknown_machine'), null);
  assert.equal(getSopMachinePreset(''), null);

  assert.ok(Object.isFrozen(graphtec));
  assert.ok(Object.isFrozen(graphtec.safeMarginsMm));
  assert.ok(Object.isFrozen(graphtec.layersVi));
  assert.equal(graphtec.machineProfileId, 'graphtec_arms_t2');
  assert.equal(graphtec.pontType, 'graphtecType2');
  assert.equal(graphtec.markInsetMm, 10.0);
  assert.equal(graphtec.markSizeMm, 10.0);
  assert.equal(graphtec.markStrokeMm, 1.0);
  assert.equal(graphtec.orientationDots, false);
  assert.equal(graphtec.orientationDotsCount, 0);
  assert.equal(graphtec.graphtecMarginPreset, 'compact_economy');
  assert.deepEqual(graphtec.safeMarginsMm, {
    top: 15,
    bottom: 25,
    left: 15,
    right: 15,
    cornerChamferMm: 10,
  });
  assert.equal(graphtec.cornerStyle, 'chamfer_45');
  assert.equal(graphtec.quietZoneMm, 4.0);
  assert.equal(graphtec.minLabelAreaCm2, 0);
  assert.equal(graphtec.forbidBorderNearCut, false);
  assert.equal(graphtec.layerScheme, 'graphtec_vn');
  assert.deepEqual(graphtec.layersVi, ['SA info 0 0', 'SA regmark', 'Khuon Be', 'Noi dung', 'Vung In']);

  assert.ok(Object.isFrozen(avitech));
  assert.ok(Object.isFrozen(avitech.safeMarginsMm));
  assert.ok(Object.isFrozen(avitech.layersVi));
  assert.equal(avitech.machineProfileId, 'sheet_l_inward');
  assert.equal(avitech.pontType, 'graphtec');
  assert.equal(avitech.markInsetMm, 8.0);
  assert.deepEqual(avitech.markInsetPresetsMm, [7.0, 8.0, 10.0]);
  assert.equal(avitech.markSizeMm, 5.0);
  assert.equal(avitech.markStrokeMm, 0.40);
  assert.equal(avitech.orientationDots, true);
  assert.equal(avitech.orientationDotsCount, 2);
  assert.equal(avitech.orientationDotStyle, 'dash');
  assert.deepEqual(avitech.safeMarginsMm, {
    top: 8,
    bottom: 8,
    left: 8,
    right: 8,
    cornerChamferMm: 0,
  });
  assert.equal(avitech.cornerStyle, 'notch_90');
  assert.equal(avitech.quietZoneMm, 4.0);
  assert.equal(avitech.minLabelAreaCm2, 9.0);
  assert.equal(avitech.forbidBorderNearCut, true);
  assert.equal(avitech.layerScheme, 'avitech_vn');
  assert.deepEqual(avitech.layersVi, ['Bon', 'khuôn bế', 'NỘI DUNG']);
});

test('SOP-02: All 9 Vietnamese decal substrate presets are frozen and resolve via getDecalSubstratePreset', () => {
  assert.ok(Object.isFrozen(DECAL_SUBSTRATE_PRESETS));
  assert.equal(DECAL_SUBSTRATE_PRESETS.length, 9);

  const expectedIds = [
    'decal_giay',
    'decal_nhua_trong',
    'decal_nhua_mo',
    'decal_nhua_bong',
    'decal_7_mau',
    'decal_xi_bac',
    'decal_xi_vang',
    'decal_kraft',
    'decal_vo',
  ];
  assert.deepEqual(
    DECAL_SUBSTRATE_PRESETS.map((d) => d.id),
    expectedIds
  );

  for (const preset of DECAL_SUBSTRATE_PRESETS) {
    assert.ok(Object.isFrozen(preset), `${preset.id} should be frozen`);
    assert.equal(getDecalSubstratePreset(preset.id), preset);
  }

  assert.equal(getDecalSubstratePreset('non_existent'), null);
  assert.equal(getDecalSubstratePreset(null), null);

  // White underbase hints on transparent, silver, and gold metallic decals
  assert.equal(getDecalSubstratePreset('decal_nhua_trong').requiresWhiteUnderbaseHint, true);
  assert.equal(getDecalSubstratePreset('decal_xi_bac').requiresWhiteUnderbaseHint, true);
  assert.equal(getDecalSubstratePreset('decal_xi_vang').requiresWhiteUnderbaseHint, true);
  assert.equal(getDecalSubstratePreset('decal_giay').requiresWhiteUnderbaseHint, false);

  // Standard substrates allowed on Avitech
  for (const id of ['decal_giay', 'decal_nhua_trong', 'decal_nhua_mo', 'decal_nhua_bong', 'decal_vo']) {
    const p = getDecalSubstratePreset(id);
    assert.equal(p.allowAvitech, true, `${id} allowAvitech`);
    assert.equal(p.requiresGraphtec, false, `${id} requiresGraphtec`);
    assert.equal(p.requiresHighContrastMark, false, `${id} requiresHighContrastMark`);
  }
});

test('SOP-03: 7 màu, xi bạc, xi vàng, and Kraft force Graphtec + red-on-black high-contrast marks', () => {
  const specialIds = ['decal_7_mau', 'decal_xi_bac', 'decal_xi_vang', 'decal_kraft'];

  for (const decalId of specialIds) {
    // 1) Wrong machine (Avitech) + wrong mark mode (standard_k100) -> 2 warnings + fail machine_decal
    const badBoth = resolveSopRules({
      sopMachineId: 'avitech_sop',
      decalId,
      labelWidthMm: 50,
      labelHeightMm: 50,
      markColorMode: 'standard_k100',
    });
    assert.equal(badBoth.mustForceGraphtec, true, `${decalId} mustForceGraphtec`);
    assert.equal(badBoth.mustForceHighContrastMark, true, `${decalId} mustForceHighContrastMark`);
    assert.equal(badBoth.recommendedSopMachineId, 'graphtec_sop');
    assert.equal(badBoth.recommendedMarkColorMode, 'high_contrast_red_on_black');
    assert.ok(
      badBoth.warnings.some((w) => w.code === 'DECAL_REQUIRES_GRAPHTEC'),
      `${decalId} should warn when on Avitech`
    );
    assert.ok(
      badBoth.warnings.some((w) => w.code === 'DECAL_REQUIRES_HIGH_CONTRAST_MARK'),
      `${decalId} should warn when markColorMode !== high_contrast_red_on_black`
    );
    const mcItemBad = badBoth.checklist.find((c) => c.id === 'machine_decal');
    assert.equal(mcItemBad.status, 'fail');

    // 2) Correct machine (Graphtec) but standard_k100 mark -> warns about high-contrast mark
    const missingRedMark = resolveSopRules({
      sopMachineId: 'graphtec_sop',
      decalId,
      labelWidthMm: 50,
      labelHeightMm: 50,
      markColorMode: 'standard_k100',
    });
    assert.equal(missingRedMark.warnings.length, 1);
    assert.equal(missingRedMark.warnings[0].code, 'DECAL_REQUIRES_HIGH_CONTRAST_MARK');
    assert.equal(
      missingRedMark.checklist.find((c) => c.id === 'machine_decal').status,
      'warn'
    );

    // 3) Graphtec + high_contrast_red_on_black -> 0 warnings, all 5 checklist items pass
    const compliant = resolveSopRules({
      sopMachineId: 'graphtec_sop',
      decalId,
      labelWidthMm: 50,
      labelHeightMm: 50,
      markColorMode: 'high_contrast_red_on_black',
    });
    assert.equal(compliant.warnings.length, 0, `${decalId} compliant warnings`);
    assert.ok(compliant.checklist.every((c) => c.status === 'pass'));
  }
});

test('SOP-04: Avitech < 9 cm² area threshold and border-near-cut rejection rules', () => {
  // 25 x 30 mm = 750 mm² = 7.5 cm² < 9 cm² -> warn AVITECH_AREA_UNDER_9CM2 & recommend Graphtec
  const smallOnAvitech = resolveSopRules({
    sopMachineId: 'avitech_sop',
    decalId: 'decal_giay',
    labelWidthMm: 25,
    labelHeightMm: 30,
  });
  assert.equal(smallOnAvitech.labelAreaMm2, 750);
  assert.equal(smallOnAvitech.labelAreaCm2, 7.5);
  assert.equal(smallOnAvitech.recommendedSopMachineId, 'graphtec_sop');
  const areaWarn = smallOnAvitech.warnings.find((w) => w.code === 'AVITECH_AREA_UNDER_9CM2');
  assert.ok(areaWarn);
  assert.equal(
    areaWarn.messageVi,
    'Nhãn 7.5 cm² < 9 cm² — Máy Avitech chỉ nhận từ 9 cm² trở lên, nên chuyển sang Máy Graphtec.'
  );
  assert.equal(
    smallOnAvitech.checklist.find((c) => c.id === 'machine_decal').status,
    'fail'
  );

  // Exact boundary 30 x 30 mm = 900 mm² = 9 cm² -> allowed on Avitech!
  const exact9Cm2 = resolveSopRules({
    sopMachineId: 'avitech_sop',
    decalId: 'decal_nhua_bong',
    labelWidthMm: 30,
    labelHeightMm: 30,
  });
  assert.equal(exact9Cm2.labelAreaMm2, 900);
  assert.equal(exact9Cm2.labelAreaCm2, 9);
  assert.equal(exact9Cm2.recommendedSopMachineId, 'avitech_sop');
  assert.equal(exact9Cm2.warnings.length, 0);
  assert.ok(exact9Cm2.checklist.every((c) => c.status === 'pass'));

  // Small label (20 x 20 mm = 4 cm²) on Graphtec -> completely allowed
  const smallOnGraphtec = resolveSopRules({
    sopMachineId: 'graphtec_sop',
    decalId: 'decal_nhua_mo',
    labelWidthMm: 20,
    labelHeightMm: 20,
  });
  assert.equal(smallOnGraphtec.labelAreaCm2, 4);
  assert.equal(smallOnGraphtec.warnings.length, 0);

  // Border near cut on Avitech -> warn AVITECH_BORDER_NEAR_CUT & recommend Graphtec
  const borderOnAvitech = resolveSopRules({
    sopMachineId: 'avitech_sop',
    decalId: 'decal_nhua_trong',
    labelWidthMm: 40,
    labelHeightMm: 40,
    hasBorderNearCut: true,
  });
  assert.equal(borderOnAvitech.recommendedSopMachineId, 'graphtec_sop');
  const borderWarn = borderOnAvitech.warnings.find((w) => w.code === 'AVITECH_BORDER_NEAR_CUT');
  assert.ok(borderWarn);
  assert.equal(
    borderWarn.messageVi,
    'Nhãn có viền sát đường bế không phù hợp Máy Avitech — nên chuyển sang Máy Graphtec.'
  );
  assert.equal(
    borderOnAvitech.checklist.find((c) => c.id === 'machine_decal').status,
    'warn'
  );

  // Border near cut on Graphtec -> allowed with 0 warnings
  const borderOnGraphtec = resolveSopRules({
    sopMachineId: 'graphtec_sop',
    decalId: 'decal_giay',
    labelWidthMm: 40,
    labelHeightMm: 40,
    hasBorderNearCut: true,
  });
  assert.equal(borderOnGraphtec.warnings.length, 0);
});

test('SOP-05: Fragile decal_vo 1-dao preference, mixed-bg 1-dao restriction, and 2-dao >= 2mm gutter rule', () => {
  // 1) decal_vo in 2-dao mode -> warns FRAGILE_DECAL_PREFER_1DAO, recommends 1-dao & 0mm gutter
  const fragile2Dao = resolveSopRules({
    sopMachineId: 'graphtec_sop',
    decalId: 'decal_vo',
    singleCut1Dao: false,
    gutterMm: 2,
  });
  assert.equal(fragile2Dao.recommendedSingleCut1Dao, true);
  assert.equal(fragile2Dao.recommendedGutterMm, 0);
  const fragileWarn = fragile2Dao.warnings.find((w) => w.code === 'FRAGILE_DECAL_PREFER_1DAO');
  assert.ok(fragileWarn);
  assert.equal(
    fragileWarn.messageVi,
    'Decal vỡ ưu tiên bế 1 dao (kẻ lưới thẳng, khe hở 0 mm) để tránh mẻ góc tem.'
  );
  assert.equal(
    fragile2Dao.checklist.find((c) => c.id === 'knife_gutter').status,
    'warn'
  );

  // 2) decal_vo in 1-dao mode (even with sameBgOrWhiteBg = false) -> passes without SINGLE_KNIFE_MIXED_BG
  const fragile1Dao = resolveSopRules({
    sopMachineId: 'avitech_sop',
    decalId: 'decal_vo',
    labelWidthMm: 30,
    labelHeightMm: 35,
    singleCut1Dao: true,
    sameBgOrWhiteBg: false,
    gutterMm: 0,
  });
  assert.equal(fragile1Dao.warnings.length, 0);
  assert.equal(fragile1Dao.recommendedSingleCut1Dao, true);
  assert.equal(fragile1Dao.recommendedGutterMm, 0);
  assert.ok(fragile1Dao.checklist.every((c) => c.status === 'pass'));

  // 3) Normal decal in 1-dao mode with mixed background -> warns SINGLE_KNIFE_MIXED_BG
  const mixedBg1Dao = resolveSopRules({
    sopMachineId: 'graphtec_sop',
    decalId: 'decal_giay',
    isRectStraightCut: true,
    singleCut1Dao: true,
    sameBgOrWhiteBg: false,
    gutterMm: 0,
  });
  assert.equal(mixedBg1Dao.recommendedSingleCut1Dao, false);
  assert.equal(mixedBg1Dao.recommendedGutterMm, 2.0);
  const mixedWarn = mixedBg1Dao.warnings.find((w) => w.code === 'SINGLE_KNIFE_MIXED_BG');
  assert.ok(mixedWarn);
  assert.equal(
    mixedWarn.messageVi,
    'Nhãn vuông/chữ nhật khác màu nền phải bế 2 dao (cách ≥ 2 mm) để không lẹm màu sang tem kế bên.'
  );
  assert.equal(
    mixedBg1Dao.checklist.find((c) => c.id === 'knife_gutter').status,
    'warn'
  );

  // 4) 2-dao mode with gutter < 2.0 mm -> warns TWO_KNIFE_GUTTER_UNDER_2MM, recommends 2.0 mm
  const tightGutter = resolveSopRules({
    sopMachineId: 'graphtec_sop',
    decalId: 'decal_nhua_mo',
    singleCut1Dao: false,
    gutterMm: 1.2,
  });
  assert.equal(tightGutter.recommendedGutterMm, 2.0);
  const gutterWarn = tightGutter.warnings.find((w) => w.code === 'TWO_KNIFE_GUTTER_UNDER_2MM');
  assert.ok(gutterWarn);
  assert.equal(
    gutterWarn.messageVi,
    'Khoảng cách giữa 2 dao bế hiện tại (1.2 mm) nhỏ hơn chuẩn tối thiểu 2 mm.'
  );
  assert.equal(
    tightGutter.checklist.find((c) => c.id === 'knife_gutter').status,
    'warn'
  );
});

test('SOP-06: 5-point production checklist covers bleed, machine/decal, knife/gutter, quiet zone, and Vung In bounds', () => {
  // Default zero-argument invocation passes all 5 checks
  const def = resolveSopRules();
  assert.equal(def.checklist.length, 5);
  assert.deepEqual(
    def.checklist.map((c) => c.id),
    ['bleed_safe', 'machine_decal', 'knife_gutter', 'mark_quiet_zone', 'vung_in_bounds']
  );
  assert.ok(def.checklist.every((c) => c.status === 'pass' && c.labelVi && c.detailVi));

  // Degraded invocation triggers warn/fail across all 5 checklist rows
  const degraded = resolveSopRules({
    sopMachineId: 'avitech_sop',
    decalId: 'decal_7_mau',
    labelWidthMm: 20,
    labelHeightMm: 20,
    singleCut1Dao: false,
    gutterMm: 0.5,
    bleedMm: 0.5,
    markColorMode: 'standard_k100',
    quietZoneClashCount: 2,
    outsideSafeZoneCount: 4,
  });

  const byId = Object.fromEntries(degraded.checklist.map((c) => [c.id, c]));
  assert.equal(byId.bleed_safe.status, 'warn');
  assert.equal(byId.machine_decal.status, 'fail');
  assert.equal(byId.knife_gutter.status, 'warn');
  assert.equal(byId.mark_quiet_zone.status, 'fail');
  assert.equal(byId.vung_in_bounds.status, 'fail');
  assert.ok(degraded.autoAdjustments.length >= 3);
});
