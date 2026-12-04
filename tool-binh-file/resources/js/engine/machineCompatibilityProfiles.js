/**
 * PrintKit V1 — Machine Compatibility Profiles (Additive, 0 Locked Files Modified)
 *
 * Defines vendor-neutral Vietnamese Digital Die-Cutter & Graphtec ARMS registration mark
 * profiles, high-contrast mark color modes for reflective/metallic/Kraft substrates,
 * standard production layer roles (RegMark, CutLine, Crease, Bleed, Design),
 * and sensor quiet-zone geometry calculators.
 */

export const LAYER_ROLES = Object.freeze({
  REGMARK: 'RegMark',
  CUTLINE: 'CutLine',
  CREASE: 'Crease',
  BLEED: 'Bleed',
  DESIGN: 'Design',
});

export const MARK_COLOR_MODES = Object.freeze({
  STANDARD_K100: 'standard_k100',
  HIGH_CONTRAST_RED_ON_BLACK: 'high_contrast_red_on_black',
});

export const MARK_COLOR_MODE_META = Object.freeze({
  [MARK_COLOR_MODES.STANDARD_K100]: Object.freeze({
    id: MARK_COLOR_MODES.STANDARD_K100,
    label: 'Tiêu chuẩn (Đen K100)',
    description: 'Boong đen CMYK K=100% tiêu chuẩn cho decal giấy, decal nhựa trắng, decal sữa.',
    markColorCmyk: Object.freeze([0, 0, 0, 1]),
    backingPadCmyk: null,
    backingPadPaddingMm: 0,
  }),
  [MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK]: Object.freeze({
    id: MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK,
    label: 'Tương phản cao (Nền đen – Boong đỏ)',
    description:
      'Nền đen K100 bên dưới boong đỏ (CMYK 0/100/100/0) giúp mắt đọc ARMS/camera bắt boong chính xác trên decal 7 màu, xi bạc bóng, xi vàng, decal Kraft.',
    markColorCmyk: Object.freeze([0, 1, 1, 0]),
    backingPadCmyk: Object.freeze([0, 0, 0, 1]),
    backingPadPaddingMm: 2.0,
  }),
});

export function getMarkColorModeMeta(modeId) {
  return MARK_COLOR_MODE_META[modeId] || MARK_COLOR_MODE_META[MARK_COLOR_MODES.STANDARD_K100];
}

export function listMarkColorModes() {
  return Object.values(MARK_COLOR_MODE_META);
}

const CN_CIRCLE_PROFILE = Object.freeze({
  id: 'cn_circle',
  label: 'Máy bế KTS — Boong tròn (●)',
  compatibleDevices: 'SAGA, Vulcan, iEcho, Skycut, máy bế tờ/phẳng Trung Quốc',
  softwareCompat: Object.freeze(['SagaCut', 'DragonCut', 'CutStudio', 'SignMaster', 'Illustrator (.ai)']),
  pontType: 'circle5mm',
  allowedPontTypes: Object.freeze(['circle5mm', 'circleHollow']),
  markShape: 'dot_solid',
  markSizeMm: 5.0,
  minMarkSizeMm: 4.0,
  maxMarkSizeMm: 8.0,
  strokeMm: 1.0,
  minStrokeMm: 0.3,
  maxStrokeMm: 1.5,
  defaultMarkInsetMm: 10.0,
  minMarkInsetMm: 7.0,
  maxMarkInsetMm: 35.0,
  markColorSpace: 'DeviceCMYK',
  markColorCmyk: Object.freeze([0, 0, 0, 1]),
  defaultMarkColorMode: MARK_COLOR_MODES.STANDARD_K100,
  supportedMarkColorModes: Object.freeze([
    MARK_COLOR_MODES.STANDARD_K100,
    MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK,
  ]),
  quietZoneMm: 4.0,
  safeMarginsMm: Object.freeze({ top: 8, bottom: 8, left: 8, right: 8, cornerChamferMm: 0 }),
  minSheetWidthMm: 100,
  maxSheetWidthMm: 360,
  minSheetHeightMm: 100,
  maxSheetHeightMm: 520,
  defaultSpotCutContour: true,
  spotCutColorName: 'CutContour',
  supportedFormats: Object.freeze(['PDF', 'AI']),
});

const CN_SQUARE_PROFILE = Object.freeze({
  id: 'cn_square',
  label: 'Máy bế KTS — Boong vuông (■)',
  compatibleDevices: 'Máy bế tờ/phẳng Trung Quốc (camera đọc boong vuông)',
  softwareCompat: Object.freeze(['SagaCut', 'DragonCut', 'SignMaster', 'CutStudio', 'Illustrator (.ai)']),
  pontType: 'square',
  allowedPontTypes: Object.freeze(['square']),
  markShape: 'square_solid',
  markSizeMm: 5.0,
  minMarkSizeMm: 4.0,
  maxMarkSizeMm: 8.0,
  strokeMm: 1.0,
  minStrokeMm: 0.3,
  maxStrokeMm: 1.5,
  defaultMarkInsetMm: 10.0,
  minMarkInsetMm: 7.0,
  maxMarkInsetMm: 35.0,
  markColorSpace: 'DeviceCMYK',
  markColorCmyk: Object.freeze([0, 0, 0, 1]),
  defaultMarkColorMode: MARK_COLOR_MODES.STANDARD_K100,
  supportedMarkColorModes: Object.freeze([
    MARK_COLOR_MODES.STANDARD_K100,
    MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK,
  ]),
  quietZoneMm: 4.0,
  safeMarginsMm: Object.freeze({ top: 8, bottom: 8, left: 8, right: 8, cornerChamferMm: 0 }),
  minSheetWidthMm: 100,
  maxSheetWidthMm: 360,
  minSheetHeightMm: 100,
  maxSheetHeightMm: 520,
  defaultSpotCutContour: true,
  spotCutColorName: 'CutContour',
  supportedFormats: Object.freeze(['PDF', 'AI']),
});

const SHEET_L_INWARD_PROFILE = Object.freeze({
  id: 'sheet_l_inward',
  label: 'Máy bế KTS — Boong góc L ôm trong (┌ ┐ └ ┘)',
  compatibleDevices: 'Máy bế tờ camera / Graphtec ARMS Type 1 / Mimaki',
  softwareCompat: Object.freeze(['Cutting Master 4/5', 'Graphtec Pro Studio', 'FineCut', 'Illustrator (.ai)']),
  pontType: 'graphtec',
  allowedPontTypes: Object.freeze(['graphtec']),
  markShape: 'bracket_inward',
  markSizeMm: 10.0,
  minMarkSizeMm: 3.0,
  maxMarkSizeMm: 20.0,
  minArmMm: 5.0,
  maxArmMm: 20.0,
  strokeMm: 1.0,
  minStrokeMm: 0.3,
  maxStrokeMm: 1.5,
  defaultMarkInsetMm: 10.0,
  minMarkInsetMm: 7.0,
  maxMarkInsetMm: 40.0,
  markColorSpace: 'DeviceCMYK',
  markColorCmyk: Object.freeze([0, 0, 0, 1]),
  defaultMarkColorMode: MARK_COLOR_MODES.STANDARD_K100,
  supportedMarkColorModes: Object.freeze([
    MARK_COLOR_MODES.STANDARD_K100,
    MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK,
  ]),
  quietZoneMm: 4.0,
  orientationDots: true,
  orientationDotsCount: 3,
  safeMarginsMm: Object.freeze({ top: 8, bottom: 8, left: 8, right: 8, cornerChamferMm: 0 }),
  minSheetWidthMm: 100,
  maxSheetWidthMm: 610,
  minSheetHeightMm: 100,
  maxSheetHeightMm: 1200,
  defaultSpotCutContour: true,
  spotCutColorName: 'CutContour',
  supportedFormats: Object.freeze(['PDF', 'AI']),
});

const GRAPHTEC_ARMS_T2_PROFILE = Object.freeze({
  id: 'graphtec_arms_t2',
  label: 'Graphtec ARMS — Boong góc L ngược (┘ └ ┐ ┌)',
  compatibleDevices: 'Graphtec CE6000 / CE7000 / FC9000 / F-Mark (Type 2)',
  softwareCompat: Object.freeze(['Cutting Master 4/5', 'Graphtec Pro Studio', 'Illustrator (.ai)']),
  pontType: 'graphtecType2',
  allowedPontTypes: Object.freeze(['graphtecType2']),
  markShape: 'bracket_outward',
  markSizeMm: 10.0,
  minMarkSizeMm: 3.0,
  maxMarkSizeMm: 20.0,
  minArmMm: 5.0,
  maxArmMm: 20.0,
  strokeMm: 1.0,
  minStrokeMm: 0.3,
  maxStrokeMm: 1.5,
  defaultMarkInsetMm: 10.0,
  minMarkInsetMm: 7.0,
  maxMarkInsetMm: 40.0,
  markColorSpace: 'DeviceCMYK',
  markColorCmyk: Object.freeze([0, 0, 0, 1]),
  defaultMarkColorMode: MARK_COLOR_MODES.STANDARD_K100,
  supportedMarkColorModes: Object.freeze([
    MARK_COLOR_MODES.STANDARD_K100,
    MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK,
  ]),
  quietZoneMm: 4.0,
  safeMarginsMm: Object.freeze({ top: 22, bottom: 32, left: 20, right: 20, cornerChamferMm: 12 }),
  compactSafeMarginsMm: Object.freeze({ top: 15, bottom: 25, left: 15, right: 15, cornerChamferMm: 10 }),
  minSheetWidthMm: 100,
  maxSheetWidthMm: 610,
  minSheetHeightMm: 100,
  maxSheetHeightMm: 1200,
  defaultSpotCutContour: true,
  spotCutColorName: 'CutContour',
  supportedFormats: Object.freeze(['PDF', 'AI']),
});

export const MACHINE_PROFILES = Object.freeze({
  // Vendor-neutral Vietnamese primary profiles
  cn_circle: CN_CIRCLE_PROFILE,
  cn_square: CN_SQUARE_PROFILE,
  sheet_l_inward: SHEET_L_INWARD_PROFILE,
  graphtec_arms_t2: GRAPHTEC_ARMS_T2_PROFILE,

  // Backward-compatible legacy profile IDs
  diecut_sheet_5mm: Object.freeze({
    ...CN_CIRCLE_PROFILE,
    id: 'diecut_sheet_5mm',
    canonicalId: 'cn_circle',
    quietZoneMm: 5.0,
  }),
  graphtec_arms_t1: Object.freeze({
    ...SHEET_L_INWARD_PROFILE,
    id: 'graphtec_arms_t1',
    canonicalId: 'sheet_l_inward',
    quietZoneMm: 5.0,
  }),
});

export function getMachineProfile(profileId) {
  if (!profileId || profileId === 'custom') return null;
  return MACHINE_PROFILES[profileId] || null;
}

/**
 * Return the 4 clean vendor-neutral Vietnamese machine profiles for UI dropdowns
 * without duplicate legacy entries.
 */
export function listVisibleMachineProfiles() {
  return [
    MACHINE_PROFILES.cn_circle,
    MACHINE_PROFILES.cn_square,
    MACHINE_PROFILES.sheet_l_inward,
    MACHINE_PROFILES.graphtec_arms_t2,
  ];
}

/**
 * Legacy profile listing (3 V1 entries) preserved for backward compatibility.
 */
export function listMachineProfiles() {
  return [
    MACHINE_PROFILES.diecut_sheet_5mm,
    MACHINE_PROFILES.graphtec_arms_t1,
    MACHINE_PROFILES.graphtec_arms_t2,
  ];
}

/**
 * Infer default machine profile from pontType when user hasn't picked one explicitly.
 */
export function inferMachineProfileFromPontType(pontType) {
  if (pontType === 'circle5mm' || pontType === 'circleHollow') return MACHINE_PROFILES.cn_circle;
  if (pontType === 'square') return MACHINE_PROFILES.cn_square;
  if (pontType === 'graphtecType2') return MACHINE_PROFILES.graphtec_arms_t2;
  if (pontType === 'graphtec') return MACHINE_PROFILES.sheet_l_inward;
  return null;
}

/**
 * Compute the 4 optical sensor quiet-zone rectangles (in top-down mm) around corner marks.
 * No sticker artwork, BLEED, or slug text should intrude into these zones.
 */
export function getMarkQuietZoneRectsMm({
  sheetWidthMm,
  sheetHeightMm,
  markInsetMm = 10,
  markSizeMm = 5,
  quietZoneMm = 5,
}) {
  const half = markSizeMm / 2 + quietZoneMm;
  const corners = [
    { corner: 'TL', cx: markInsetMm, cy: markInsetMm },
    { corner: 'TR', cx: sheetWidthMm - markInsetMm, cy: markInsetMm },
    { corner: 'BL', cx: markInsetMm, cy: sheetHeightMm - markInsetMm },
    { corner: 'BR', cx: sheetWidthMm - markInsetMm, cy: sheetHeightMm - markInsetMm },
  ];
  return corners.map((c) => {
    const x0 = Math.max(0, c.cx - half);
    const y0 = Math.max(0, c.cy - half);
    const x1 = Math.min(sheetWidthMm, c.cx + half);
    const y1 = Math.min(sheetHeightMm, c.cy + half);
    return {
      corner: c.corner,
      markCx: c.cx,
      markCy: c.cy,
      x: x0,
      y: y0,
      w: Math.max(0, x1 - x0),
      h: Math.max(0, y1 - y0),
    };
  });
}
