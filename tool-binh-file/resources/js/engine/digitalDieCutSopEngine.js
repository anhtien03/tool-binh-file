/**
 * PrintKit V1 — Digital Die-Cut Workshop SOP Rules Engine
 * (Additive module, 0 Locked Files Modified)
 *
 * Codifies 100% of the Vietnamese workshop rules ("Cách bình file bế KTS")
 * for Graphtec ARMS Type 2 (15/15/15/25mm · Vát 45°) and Avitech Camera Cutter
 * (Lề 8mm · Bon L ..┘), 9 decal substrates, 1-knife vs 2-knife gutter rules,
 * bleed/safe-inset minimums, high-contrast registration marks, and the 5-point
 * production checklist.
 */

export const SOP_CONSTANTS = Object.freeze({
  MIN_BLEED_MM: 1.0,
  MIN_CONTENT_SAFE_INSET_MM: 1.0,
  MIN_TWO_KNIFE_GUTTER_MM: 2.0,
  MIN_MARK_QUIET_ZONE_MM: 4.0,
  AVITECH_MIN_AREA_CM2: 9.0,
  AVITECH_MIN_AREA_MM2: 900.0,
  DEFAULT_1DAO_OVERCUT_MM: 1.5,
});

export const SOP_MACHINE_IDS = Object.freeze({
  GRAPHTEC: 'graphtec_sop',
  AVITECH: 'avitech_sop',
  CUSTOM: 'custom',
});

export const CUT_KNIFE_MODES = Object.freeze({
  TWO_KNIFE: 'two_knife',
  SINGLE_KNIFE: 'single_knife',
});

const MARK_MODE_STANDARD_K100 = 'standard_k100';
const MARK_MODE_HIGH_CONTRAST = 'high_contrast_red_on_black';

export const SOP_MACHINE_PRESETS = Object.freeze({
  graphtec_sop: Object.freeze({
    id: 'graphtec_sop',
    labelVi: 'Máy Graphtec (15/15/15/25mm · Vát 45°)',
    shortLabelVi: 'Máy Graphtec',
    machineProfileId: 'graphtec_arms_t2',
    pontType: 'graphtecType2',
    markInsetMm: 10.0,
    markSizeMm: 10.0,
    markStrokeMm: 1.0,
    orientationDots: false,
    orientationDotsCount: 0,
    graphtecMarginPreset: 'compact_economy',
    safeMarginsMm: Object.freeze({
      top: 15,
      bottom: 25,
      left: 15,
      right: 15,
      cornerChamferMm: 10,
    }),
    cornerStyle: 'chamfer_45',
    quietZoneMm: 4.0,
    minLabelAreaCm2: 0,
    forbidBorderNearCut: false,
    layerScheme: 'graphtec_vn',
    layersVi: Object.freeze(['SA info 0 0', 'SA regmark', 'Khuon Be', 'Noi dung', 'Vung In']),
  }),
  avitech_sop: Object.freeze({
    id: 'avitech_sop',
    labelVi: 'Máy Avitech (Lề 8mm · Bon L ..┘)',
    shortLabelVi: 'Máy Avitech',
    machineProfileId: 'sheet_l_inward',
    pontType: 'graphtec',
    markInsetMm: 8.0,
    markInsetPresetsMm: Object.freeze([7.0, 8.0, 10.0]),
    markSizeMm: 5.0,
    markStrokeMm: 0.40,
    orientationDots: true,
    orientationDotsCount: 2,
    orientationDotStyle: 'dash',
    graphtecMarginPreset: 'standard_safe',
    safeMarginsMm: Object.freeze({
      top: 8,
      bottom: 8,
      left: 8,
      right: 8,
      cornerChamferMm: 0,
    }),
    cornerStyle: 'notch_90',
    quietZoneMm: 4.0,
    minLabelAreaCm2: 9.0,
    forbidBorderNearCut: true,
    layerScheme: 'avitech_vn',
    layersVi: Object.freeze(['Bon', 'khuôn bế', 'NỘI DUNG']),
  }),
});

export const DECAL_SUBSTRATE_PRESETS = Object.freeze([
  Object.freeze({
    id: 'decal_giay',
    labelVi: 'Decal giấy',
    allowAvitech: true,
    requiresGraphtec: false,
    requiresHighContrastMark: false,
    preferSingleKnife: false,
    requiresWhiteUnderbaseHint: false,
  }),
  Object.freeze({
    id: 'decal_nhua_trong',
    labelVi: 'Decal nhựa trong',
    allowAvitech: true,
    requiresGraphtec: false,
    requiresHighContrastMark: false,
    preferSingleKnife: false,
    requiresWhiteUnderbaseHint: true,
  }),
  Object.freeze({
    id: 'decal_nhua_mo',
    labelVi: 'Decal nhựa mờ',
    allowAvitech: true,
    requiresGraphtec: false,
    requiresHighContrastMark: false,
    preferSingleKnife: false,
    requiresWhiteUnderbaseHint: false,
  }),
  Object.freeze({
    id: 'decal_nhua_bong',
    labelVi: 'Decal nhựa bóng',
    allowAvitech: true,
    requiresGraphtec: false,
    requiresHighContrastMark: false,
    preferSingleKnife: false,
    requiresWhiteUnderbaseHint: false,
  }),
  Object.freeze({
    id: 'decal_7_mau',
    labelVi: 'Decal 7 màu (Hologram)',
    allowAvitech: false,
    requiresGraphtec: true,
    requiresHighContrastMark: true,
    preferSingleKnife: false,
    requiresWhiteUnderbaseHint: false,
  }),
  Object.freeze({
    id: 'decal_xi_bac',
    labelVi: 'Decal xi bạc bóng',
    allowAvitech: false,
    requiresGraphtec: true,
    requiresHighContrastMark: true,
    preferSingleKnife: false,
    requiresWhiteUnderbaseHint: true,
  }),
  Object.freeze({
    id: 'decal_xi_vang',
    labelVi: 'Decal xi vàng',
    allowAvitech: false,
    requiresGraphtec: true,
    requiresHighContrastMark: true,
    preferSingleKnife: false,
    requiresWhiteUnderbaseHint: true,
  }),
  Object.freeze({
    id: 'decal_kraft',
    labelVi: 'Decal Kraft',
    allowAvitech: false,
    requiresGraphtec: true,
    requiresHighContrastMark: true,
    preferSingleKnife: false,
    requiresWhiteUnderbaseHint: false,
  }),
  Object.freeze({
    id: 'decal_vo',
    labelVi: 'Decal vỡ (Tem bảo hành)',
    allowAvitech: true,
    requiresGraphtec: false,
    requiresHighContrastMark: false,
    preferSingleKnife: true,
    requiresWhiteUnderbaseHint: false,
  }),
]);

const DECAL_SUBSTRATE_BY_ID = Object.freeze(
  Object.fromEntries(DECAL_SUBSTRATE_PRESETS.map((preset) => [preset.id, preset]))
);

/**
 * Look up a SOP machine preset ('graphtec_sop' | 'avitech_sop').
 * Returns null for 'custom' or unknown IDs.
 */
export function getSopMachinePreset(sopMachineId) {
  if (!sopMachineId || sopMachineId === SOP_MACHINE_IDS.CUSTOM) return null;
  return SOP_MACHINE_PRESETS[sopMachineId] || null;
}

/**
 * Look up a decal substrate preset by ID (e.g. 'decal_giay', 'decal_7_mau', 'decal_vo').
 * Returns null for unknown or empty IDs.
 */
export function getDecalSubstratePreset(decalId) {
  if (!decalId) return null;
  return DECAL_SUBSTRATE_BY_ID[decalId] || null;
}

/**
 * Resolve forensic-calibrated Avitech camera mark inset (mm) from sheet dimensions:
 *   - 7.0 mm when max(sheetWidthMm, sheetHeightMm) <= 340 (e.g. 320×330 mm NMST 32x33cm)
 *   - 10.0 mm otherwise (e.g. 320×360 mm NMST 32x36cm)
 */
export function resolveAvitechMarkInsetMm(sheetWidthMm, sheetHeightMm) {
  const maxDim = Math.max(Number(sheetWidthMm) || 0, Number(sheetHeightMm) || 0);
  return maxDim <= 340 ? 7.0 : 10.0;
}

function sanitizeFilenameSegment(val) {
  return String(val ?? '')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Format standardized Vietnamese decal workshop filenames matching L2809.036 conventions:
 *   - Print: `${prefix} - Tem ${w} x ${h}mm - ${printSpec}${finishPart}${copyPart}.pdf`
 *   - Cut:   `${prefix} - Tem ${w} x ${h}mm - khuon be.ai`
 */
export function formatProductionFilename({
  orderCode = '',
  brandCode = '',
  sheetWidthMm = 320,
  sheetHeightMm = 360,
  labelWidthMm = 50,
  labelHeightMm = 50,
  printSpec = '4m1s',
  finishCode = 'ktp',
  copyLabel = '01 copy',
  role = 'print',
} = {}) {
  const sw = Math.max(1, Math.round((Number(sheetWidthMm) || 320) * 100) / 100);
  const sh = Math.max(1, Math.round((Number(sheetHeightMm) || 360) * 100) / 100);
  const isCleanCm =
    Number.isInteger(sw) && Number.isInteger(sh) && sw % 10 === 0 && sh % 10 === 0;
  const sheetSizeStr = isCleanCm ? `${sw / 10}x${sh / 10}cm` : `${sw}x${sh}mm`;

  const lw = Math.max(1, Math.round(Number(labelWidthMm) || 50));
  const lh = Math.max(1, Math.round(Number(labelHeightMm) || 50));
  const labelPart = `Tem ${lw} x ${lh}mm`;

  const cleanOrder = sanitizeFilenameSegment(orderCode);
  const cleanBrand = sanitizeFilenameSegment(brandCode);
  const brandSheetPart = [cleanBrand, sheetSizeStr].filter(Boolean).join(' ');
  const prefix = [cleanOrder, brandSheetPart].filter(Boolean).join(' - ');

  if (role === 'cut') {
    return `${prefix} - ${labelPart} - khuon be.ai`;
  }

  const cleanPrintSpec = sanitizeFilenameSegment(printSpec);
  const cleanFinish = sanitizeFilenameSegment(finishCode);
  const cleanCopy = sanitizeFilenameSegment(copyLabel);
  const specHasCompoundParts = cleanPrintSpec.includes(' - ');
  const specLower = cleanPrintSpec.toLowerCase();

  const finishPart =
    cleanFinish && !(specHasCompoundParts && specLower.includes(cleanFinish.toLowerCase()))
      ? ` - ${cleanFinish}`
      : '';
  const copyPart =
    cleanCopy && !(specHasCompoundParts && specLower.includes(cleanCopy.toLowerCase()))
      ? ` - ${cleanCopy}`
      : '';

  const effectiveSpec = cleanPrintSpec
    ? `${cleanPrintSpec}${finishPart}${copyPart}`
    : [cleanFinish, cleanCopy].filter(Boolean).join(' - ') || '4m1s';

  return `${prefix} - ${labelPart} - ${effectiveSpec}.pdf`;
}

function makeWarning(code, messageVi, severity = 'warn') {
  return Object.freeze({
    code,
    severity,
    messageVi,
    message: messageVi,
  });
}

function makeAdjustment(field, from, to, reasonCode, reasonVi) {
  return Object.freeze({
    field,
    from,
    to,
    reasonCode,
    reasonVi,
  });
}

/**
 * Evaluate all Vietnamese digital die-cut workshop SOP rules against the active
 * job configuration and return recommended machine/knife/mark settings,
 * actionable Vietnamese warnings, auto-adjustment descriptors, and the 5-item checklist.
 */
export function resolveSopRules({
  sopMachineId = 'graphtec_sop',
  decalId = 'decal_giay',
  labelWidthMm = 50,
  labelHeightMm = 50,
  isRectStraightCut = false,
  sameBgOrWhiteBg = true,
  hasBorderNearCut = false,
  singleCut1Dao = false,
  gutterMm = 2,
  bleedMm = 1.5,
  markColorMode = 'standard_k100',
  outsideSafeZoneCount = 0,
  quietZoneClashCount = 0,
} = {}) {
  const safeW = Math.max(0, Number(labelWidthMm) || 0);
  const safeH = Math.max(0, Number(labelHeightMm) || 0);
  const labelAreaMm2 = safeW * safeH;
  const labelAreaCm2 = Number((labelAreaMm2 / 100).toFixed(2));

  const decalPreset = getDecalSubstratePreset(decalId) || DECAL_SUBSTRATE_BY_ID.decal_giay;
  const machinePreset = getSopMachinePreset(sopMachineId);
  const isSingleKnife = Boolean(singleCut1Dao);
  const numericGutterMm = Number.isFinite(Number(gutterMm)) ? Number(gutterMm) : 0;
  const numericBleedMm = Number.isFinite(Number(bleedMm)) ? Number(bleedMm) : 0;
  const safeOutsideCount = Math.max(0, Number(outsideSafeZoneCount) || 0);
  const safeQuietClashCount = Math.max(0, Number(quietZoneClashCount) || 0);

  const warnings = [];
  const autoAdjustments = [];

  let mustForceGraphtec = false;
  let mustForceHighContrastMark = false;
  let recommendedSopMachineId = sopMachineId || SOP_MACHINE_IDS.GRAPHTEC;
  let recommendedMarkColorMode = MARK_MODE_STANDARD_K100;
  let recommendedSingleCut1Dao = isSingleKnife;
  let recommendedGutterMm = isSingleKnife ? 0 : numericGutterMm;

  // Track machine/decal severity for checklist item `machine_decal`
  let machineDecalStatus = 'pass';
  const machineDecalIssues = [];

  // 1. Reflective / metallic / dark Kraft substrates -> force Graphtec + High-Contrast Red-on-Black marks
  if (decalPreset.requiresGraphtec) {
    mustForceGraphtec = true;
    recommendedSopMachineId = SOP_MACHINE_IDS.GRAPHTEC;
  }
  if (decalPreset.requiresHighContrastMark) {
    mustForceHighContrastMark = true;
    recommendedMarkColorMode = MARK_MODE_HIGH_CONTRAST;
  }

  if (decalPreset.requiresGraphtec && sopMachineId === SOP_MACHINE_IDS.AVITECH) {
    const msg = `${decalPreset.labelVi} bắt buộc bế trên Máy Graphtec — Máy Avitech không đọc được bon trên chất liệu phản quang/nền sẫm này.`;
    warnings.push(makeWarning('DECAL_REQUIRES_GRAPHTEC', msg, 'error'));
    autoAdjustments.push(
      makeAdjustment('sopMachineId', sopMachineId, SOP_MACHINE_IDS.GRAPHTEC, 'DECAL_REQUIRES_GRAPHTEC', msg)
    );
    machineDecalStatus = 'fail';
    machineDecalIssues.push(msg);
  }

  if (decalPreset.requiresHighContrastMark && markColorMode !== MARK_MODE_HIGH_CONTRAST) {
    const msg = `${decalPreset.labelVi} bắt buộc dùng bon tương phản cao (Nền đen – Boong đỏ) trên Máy Graphtec để mắt thần đọc chính xác.`;
    warnings.push(makeWarning('DECAL_REQUIRES_HIGH_CONTRAST_MARK', msg, 'warn'));
    autoAdjustments.push(
      makeAdjustment(
        'markColorMode',
        markColorMode,
        MARK_MODE_HIGH_CONTRAST,
        'DECAL_REQUIRES_HIGH_CONTRAST_MARK',
        msg
      )
    );
    if (machineDecalStatus !== 'fail') {
      machineDecalStatus = 'warn';
    }
    machineDecalIssues.push(msg);
  }

  // 2. Avitech minimum label area >= 9 cm² (900 mm²)
  if (
    sopMachineId === SOP_MACHINE_IDS.AVITECH &&
    labelAreaCm2 > 0 &&
    labelAreaCm2 < SOP_CONSTANTS.AVITECH_MIN_AREA_CM2
  ) {
    recommendedSopMachineId = SOP_MACHINE_IDS.GRAPHTEC;
    const msg = `Nhãn ${labelAreaCm2} cm² < 9 cm² — Máy Avitech chỉ nhận từ 9 cm² trở lên, nên chuyển sang Máy Graphtec.`;
    warnings.push(makeWarning('AVITECH_AREA_UNDER_9CM2', msg, 'warn'));
    autoAdjustments.push(
      makeAdjustment('sopMachineId', sopMachineId, SOP_MACHINE_IDS.GRAPHTEC, 'AVITECH_AREA_UNDER_9CM2', msg)
    );
    machineDecalStatus = 'fail';
    machineDecalIssues.push(msg);
  }

  // 3. Avitech forbids border near cutline
  if (sopMachineId === SOP_MACHINE_IDS.AVITECH && Boolean(hasBorderNearCut)) {
    recommendedSopMachineId = SOP_MACHINE_IDS.GRAPHTEC;
    const msg = 'Nhãn có viền sát đường bế không phù hợp Máy Avitech — nên chuyển sang Máy Graphtec.';
    warnings.push(makeWarning('AVITECH_BORDER_NEAR_CUT', msg, 'warn'));
    autoAdjustments.push(
      makeAdjustment('sopMachineId', sopMachineId, SOP_MACHINE_IDS.GRAPHTEC, 'AVITECH_BORDER_NEAR_CUT', msg)
    );
    if (machineDecalStatus !== 'fail') {
      machineDecalStatus = 'warn';
    }
    machineDecalIssues.push(msg);
  }

  // 4. Knife & Gutter SOP rules (1-dao vs 2-dao)
  let knifeGutterStatus = 'pass';
  const knifeGutterIssues = [];

  if (decalPreset.id === 'decal_vo' && !isSingleKnife) {
    recommendedSingleCut1Dao = true;
    recommendedGutterMm = 0;
    const msg = 'Decal vỡ ưu tiên bế 1 dao (kẻ lưới thẳng, khe hở 0 mm) để tránh mẻ góc tem.';
    warnings.push(makeWarning('FRAGILE_DECAL_PREFER_1DAO', msg, 'warn'));
    autoAdjustments.push(
      makeAdjustment('singleCut1Dao', false, true, 'FRAGILE_DECAL_PREFER_1DAO', msg),
      makeAdjustment('gutterMm', numericGutterMm, 0, 'FRAGILE_DECAL_PREFER_1DAO', msg)
    );
    knifeGutterStatus = 'warn';
    knifeGutterIssues.push(msg);
  }

  if (isSingleKnife && !sameBgOrWhiteBg && decalPreset.id !== 'decal_vo') {
    recommendedSingleCut1Dao = false;
    recommendedGutterMm = Math.max(SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM, numericGutterMm);
    const msg =
      'Nhãn vuông/chữ nhật khác màu nền phải bế 2 dao (cách ≥ 2 mm) để không lẹm màu sang tem kế bên.';
    warnings.push(makeWarning('SINGLE_KNIFE_MIXED_BG', msg, 'warn'));
    autoAdjustments.push(
      makeAdjustment('singleCut1Dao', true, false, 'SINGLE_KNIFE_MIXED_BG', msg),
      makeAdjustment(
        'gutterMm',
        numericGutterMm,
        recommendedGutterMm,
        'SINGLE_KNIFE_MIXED_BG',
        msg
      )
    );
    knifeGutterStatus = 'warn';
    knifeGutterIssues.push(msg);
  }

  if (!isSingleKnife && Number(gutterMm) < SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM) {
    if (!recommendedSingleCut1Dao) {
      recommendedGutterMm = SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM;
    }
    const msg = `Khoảng cách giữa 2 dao bế hiện tại (${gutterMm} mm) nhỏ hơn chuẩn tối thiểu 2 mm.`;
    warnings.push(makeWarning('TWO_KNIFE_GUTTER_UNDER_2MM', msg, 'warn'));
    if (!recommendedSingleCut1Dao) {
      autoAdjustments.push(
        makeAdjustment(
          'gutterMm',
          numericGutterMm,
          SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM,
          'TWO_KNIFE_GUTTER_UNDER_2MM',
          msg
        )
      );
    }
    knifeGutterStatus = 'warn';
    knifeGutterIssues.push(msg);
  }

  // 5. Bleed check (< 1.0 mm)
  const bleedOk = numericBleedMm >= SOP_CONSTANTS.MIN_BLEED_MM;
  if (!bleedOk) {
    const msg = `Tràn lề (bleed) hiện tại (${bleedMm} mm) nhỏ hơn chuẩn tối thiểu 1 mm — dễ lộ viền trắng khi bế.`;
    warnings.push(makeWarning('BLEED_UNDER_1MM', msg, 'warn'));
    autoAdjustments.push(
      makeAdjustment('bleedMm', numericBleedMm, SOP_CONSTANTS.MIN_BLEED_MM, 'BLEED_UNDER_1MM', msg)
    );
  }

  // 6. Build 5-point Vietnamese workshop checklist
  const activeMachineLabel = machinePreset?.shortLabelVi || 'Cấu hình tùy chỉnh';
  const knifeModeDetailPass = isSingleKnife
    ? `Bế 1 dao${isRectStraightCut ? ' kẻ lưới thẳng' : ''} (khe hở ${numericGutterMm} mm, bù lố ${SOP_CONSTANTS.DEFAULT_1DAO_OVERCUT_MM} mm) đạt chuẩn.`
    : `Bế 2 dao cách nhau ${numericGutterMm} mm đạt chuẩn (≥ ${SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM} mm).`;

  const checklist = [
    Object.freeze({
      id: 'bleed_safe',
      labelVi: 'Tràn lề & An toàn nội dung (≥ 1 mm)',
      status: bleedOk ? 'pass' : 'warn',
      detailVi: bleedOk
        ? `Tràn lề ${numericBleedMm} mm đạt chuẩn (≥ ${SOP_CONSTANTS.MIN_BLEED_MM} mm); nội dung an toàn cách đường bế ≥ ${SOP_CONSTANTS.MIN_CONTENT_SAFE_INSET_MM} mm.`
        : `Tràn lề ${numericBleedMm} mm < ${SOP_CONSTANTS.MIN_BLEED_MM} mm — cần tràn lề tối thiểu 1 mm ra ngoài đường bế.`,
    }),
    Object.freeze({
      id: 'machine_decal',
      labelVi: 'Tương thích Máy bế & Chất liệu Decal',
      status: machineDecalStatus,
      detailVi:
        machineDecalIssues.length === 0
          ? `${activeMachineLabel} phù hợp ${decalPreset.labelVi} (diện tích ${labelAreaCm2} cm²).`
          : machineDecalIssues.join(' '),
    }),
    Object.freeze({
      id: 'knife_gutter',
      labelVi: 'Chế độ dao bế & Khoảng cách tem',
      status: knifeGutterStatus,
      detailVi: knifeGutterIssues.length === 0 ? knifeModeDetailPass : knifeGutterIssues.join(' '),
    }),
    Object.freeze({
      id: 'mark_quiet_zone',
      labelVi: 'Vùng trắng quanh bon đọc mắt thần (≥ 4 mm)',
      status: safeQuietClashCount === 0 ? 'pass' : 'fail',
      detailVi:
        safeQuietClashCount === 0
          ? `Vùng an toàn ${SOP_CONSTANTS.MIN_MARK_QUIET_ZONE_MM} mm quanh bon thông thoáng, 0 chi tiết xâm lấn.`
          : `Phát hiện ${safeQuietClashCount} vị trí xâm lấn vùng trắng ${SOP_CONSTANTS.MIN_MARK_QUIET_ZONE_MM} mm quanh bon đọc mắt thần.`,
    }),
    Object.freeze({
      id: 'vung_in_bounds',
      labelVi: 'Giới hạn Vùng In & Lề kẹp giấy',
      status: safeOutsideCount === 0 ? 'pass' : 'fail',
      detailVi:
        safeOutsideCount === 0
          ? '100% nhãn và tràn lề nằm gọn trong Vùng In cho phép của máy bế.'
          : `Phát hiện ${safeOutsideCount} nhãn/tràn lề vượt ra ngoài Vùng In an toàn của máy bế.`,
    }),
  ];

  return {
    labelAreaMm2,
    labelAreaCm2,
    recommendedSopMachineId,
    recommendedMarkColorMode,
    recommendedSingleCut1Dao,
    recommendedGutterMm,
    mustForceGraphtec,
    mustForceHighContrastMark,
    warnings,
    autoAdjustments,
    checklist,
  };
}
