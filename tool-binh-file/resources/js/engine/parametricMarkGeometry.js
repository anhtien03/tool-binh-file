/**
 * PrintKit V1 — Parametric Dynamic Registration Mark & Safe-Zone Engine
 * (Additive module, 0 Locked Files Modified)
 *
 * Dynamically computes registration mark anchors, bounding boxes, high-contrast
 * backing pads, 3-dot orientation marks (...┘), optical sensor exclusion zones,
 * and safe printable polygons (chamfer_45, notch_90, rect) for ANY sheet size
 * (sheetWidthMm × sheetHeightMm) in Y-down sheet millimeter coordinates.
 */

import {
  MARK_COLOR_MODES,
  MARK_COLOR_MODE_META,
  getMachineProfile,
  inferMachineProfileFromPontType,
} from './machineCompatibilityProfiles.js';

export const MIN_MARK_INSET_MM = 7.0;
export const DEFAULT_MARK_INSET_MM = 10.0;
export const DEFAULT_MARK_STROKE_MM = 1.0;
export const MIN_QUIET_ZONE_MM = 4.0;

export const SAFE_ZONE_CORNER_STYLES = Object.freeze({
  CHAMFER_45: 'chamfer_45',
  NOTCH_90: 'notch_90',
  RECT: 'rect',
});

export const ORIENTATION_DOT_STYLES = Object.freeze({
  CIRCLE: 'circle',
  DASH: 'dash',
});

export const GRAPHTEC_MARGIN_PRESETS = Object.freeze({
  STANDARD_SAFE: 'standard_safe',
  COMPACT_ECONOMY: 'compact_economy',
});

export const GRAPHTEC_MARGIN_PRESET_META = Object.freeze({
  [GRAPHTEC_MARGIN_PRESETS.STANDARD_SAFE]: Object.freeze({
    id: GRAPHTEC_MARGIN_PRESETS.STANDARD_SAFE,
    top: 22,
    bottom: 32,
    left: 20,
    right: 20,
    cornerChamferMm: 12,
    label: 'Tiêu chuẩn (20 / 22 / 32 mm)',
  }),
  [GRAPHTEC_MARGIN_PRESETS.COMPACT_ECONOMY]: Object.freeze({
    id: GRAPHTEC_MARGIN_PRESETS.COMPACT_ECONOMY,
    top: 15,
    bottom: 25,
    left: 15,
    right: 15,
    cornerChamferMm: 10,
    label: 'Gọn tiết kiệm giấy (15 / 15 / 25 mm)',
  }),
});

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function resolveProfile(profileId, pontType) {
  const byId = getMachineProfile(profileId);
  if (byId) return byId;
  const byPont = inferMachineProfileFromPontType(pontType);
  if (byPont) return byPont;
  return getMachineProfile('cn_circle');
}

function computeCornerMarks({
  sheetWidthMm,
  sheetHeightMm,
  pontType,
  markInsetMm,
  markSizeMm,
}) {
  const corners = [
    { key: 'topLeft', corner: 'TL', anchorXMm: markInsetMm, anchorYMm: markInsetMm },
    { key: 'topRight', corner: 'TR', anchorXMm: sheetWidthMm - markInsetMm, anchorYMm: markInsetMm },
    { key: 'bottomLeft', corner: 'BL', anchorXMm: markInsetMm, anchorYMm: sheetHeightMm - markInsetMm },
    {
      key: 'bottomRight',
      corner: 'BR',
      anchorXMm: sheetWidthMm - markInsetMm,
      anchorYMm: sheetHeightMm - markInsetMm,
    },
  ];

  const isLMark = pontType === 'graphtec' || pontType === 'graphtecType2';
  const isType2 = pontType === 'graphtecType2';
  const rawArmMm = Math.max(
    5,
    Math.min(20, markSizeMm >= 5 ? Number(markSizeMm) : Number(markSizeMm) * 1.8)
  );
  const effArmMm = isType2 ? Math.min(rawArmMm, Math.max(3, markInsetMm - 1.2)) : rawArmMm;

  const marks = {};

  for (const c of corners) {
    if (isLMark) {
      const sx = (c.corner.includes('L') ? 1 : -1) * (isType2 ? -1 : 1);
      const sy = (c.corner.includes('T') ? 1 : -1) * (isType2 ? -1 : 1);
      const x0 = Math.min(c.anchorXMm, c.anchorXMm + sx * effArmMm);
      const x1 = Math.max(c.anchorXMm, c.anchorXMm + sx * effArmMm);
      const y0 = Math.min(c.anchorYMm, c.anchorYMm + sy * effArmMm);
      const y1 = Math.max(c.anchorYMm, c.anchorYMm + sy * effArmMm);

      marks[c.key] = {
        corner: c.corner,
        anchorXMm: round4(c.anchorXMm),
        anchorYMm: round4(c.anchorYMm),
        cxMm: round4(c.anchorXMm),
        cyMm: round4(c.anchorYMm),
        xMm: round4(x0),
        yMm: round4(y0),
        wMm: round4(x1 - x0),
        hMm: round4(y1 - y0),
        armMm: round4(effArmMm),
        sx,
        sy,
      };
    } else {
      const half = markSizeMm / 2;
      marks[c.key] = {
        corner: c.corner,
        anchorXMm: round4(c.anchorXMm),
        anchorYMm: round4(c.anchorYMm),
        cxMm: round4(c.anchorXMm),
        cyMm: round4(c.anchorYMm),
        xMm: round4(c.anchorXMm - half),
        yMm: round4(c.anchorYMm - half),
        wMm: round4(markSizeMm),
        hMm: round4(markSizeMm),
      };
    }
  }

  return marks;
}

function buildSafePolygonMm({
  sheetWidthMm,
  sheetHeightMm,
  marginsMm,
  cornerExclusionZonesMm,
  cornerStyle,
}) {
  const leftX = clamp(marginsMm.left, 0, sheetWidthMm / 2 - 1);
  const rightX = clamp(sheetWidthMm - marginsMm.right, sheetWidthMm / 2 + 1, sheetWidthMm);
  const topY = clamp(marginsMm.top, 0, sheetHeightMm / 2 - 1);
  const bottomY = clamp(sheetHeightMm - marginsMm.bottom, sheetHeightMm / 2 + 1, sheetHeightMm);

  const availW = Math.max(2, rightX - leftX);
  const availH = Math.max(2, bottomY - topY);

  const byCorner = Object.fromEntries(cornerExclusionZonesMm.map((z) => [z.corner, z]));
  const tl = byCorner.TL;
  const tr = byCorner.TR;
  const bl = byCorner.BL;
  const br = byCorner.BR;

  if (cornerStyle === SAFE_ZONE_CORNER_STYLES.RECT) {
    const rx0 = round4(clamp(Math.max(leftX, tl.x1Mm, bl.x1Mm), 0, sheetWidthMm / 2 - 0.5));
    const rx1 = round4(clamp(Math.min(rightX, tr.x0Mm, br.x0Mm), sheetWidthMm / 2 + 0.5, sheetWidthMm));
    const ry0 = round4(clamp(Math.max(topY, tl.y1Mm, tr.y1Mm), 0, sheetHeightMm / 2 - 0.5));
    const ry1 = round4(clamp(Math.min(bottomY, bl.y0Mm, br.y0Mm), sheetHeightMm / 2 + 0.5, sheetHeightMm));
    return [
      [rx0, ry0],
      [rx1, ry0],
      [rx1, ry1],
      [rx0, ry1],
    ];
  }

  const nxTL = Math.max(0, tl.x1Mm - leftX);
  const nyTL = Math.max(0, tl.y1Mm - topY);
  const nxTR = Math.max(0, rightX - tr.x0Mm);
  const nyTR = Math.max(0, tr.y1Mm - topY);
  const nxBR = Math.max(0, rightX - br.x0Mm);
  const nyBR = Math.max(0, bottomY - br.y0Mm);
  const nxBL = Math.max(0, bl.x1Mm - leftX);
  const nyBL = Math.max(0, bottomY - bl.y0Mm);

  const baseCorner = Math.max(marginsMm.cornerChamferMm || 0, 4);

  if (cornerStyle === SAFE_ZONE_CORNER_STYLES.NOTCH_90) {
    const maxWx = availW * 0.45;
    const maxWy = availH * 0.45;

    const wxTL = round4(clamp(Math.max(nxTL, baseCorner), 1, maxWx));
    const wyTL = round4(clamp(Math.max(nyTL, baseCorner), 1, maxWy));
    const wxTR = round4(clamp(Math.max(nxTR, baseCorner), 1, maxWx));
    const wyTR = round4(clamp(Math.max(nyTR, baseCorner), 1, maxWy));
    const wxBR = round4(clamp(Math.max(nxBR, baseCorner), 1, maxWx));
    const wyBR = round4(clamp(Math.max(nyBR, baseCorner), 1, maxWy));
    const wxBL = round4(clamp(Math.max(nxBL, baseCorner), 1, maxWx));
    const wyBL = round4(clamp(Math.max(nyBL, baseCorner), 1, maxWy));

    return [
      [round4(leftX + wxTL), round4(topY)],
      [round4(rightX - wxTR), round4(topY)],
      [round4(rightX - wxTR), round4(topY + wyTR)],
      [round4(rightX), round4(topY + wyTR)],
      [round4(rightX), round4(bottomY - wyBR)],
      [round4(rightX - wxBR), round4(bottomY - wyBR)],
      [round4(rightX - wxBR), round4(bottomY)],
      [round4(leftX + wxBL), round4(bottomY)],
      [round4(leftX + wxBL), round4(bottomY - wyBL)],
      [round4(leftX), round4(bottomY - wyBL)],
      [round4(leftX), round4(topY + wyTL)],
      [round4(leftX + wxTL), round4(topY + wyTL)],
    ];
  }

  // Default: chamfer_45 (8-vertex octagon with 45° diagonal chamfers)
  const maxC = Math.min(availW, availH) * 0.45;
  const cTL = round4(clamp(Math.max(nxTL + nyTL, baseCorner), 1, maxC));
  const cTR = round4(clamp(Math.max(nxTR + nyTR, baseCorner), 1, maxC));
  const cBR = round4(clamp(Math.max(nxBR + nyBR, baseCorner), 1, maxC));
  const cBL = round4(clamp(Math.max(nxBL + nyBL, baseCorner), 1, maxC));

  return [
    [round4(leftX + cTL), round4(topY)],
    [round4(rightX - cTR), round4(topY)],
    [round4(rightX), round4(topY + cTR)],
    [round4(rightX), round4(bottomY - cBR)],
    [round4(rightX - cBR), round4(bottomY)],
    [round4(leftX + cBL), round4(bottomY)],
    [round4(leftX), round4(bottomY - cBL)],
    [round4(leftX), round4(topY + cTL)],
  ];
}

/**
 * Compute full parametric registration mark layout, orientation dots, backing pads,
 * corner exclusion zones, and safe printable polygon for ANY sheet size.
 */
export function computeParametricMarkLayout({
  sheetWidthMm,
  sheetHeightMm,
  profileId = 'cn_circle',
  pontType,
  markInsetMm = DEFAULT_MARK_INSET_MM,
  markSizeMm,
  strokeMm = DEFAULT_MARK_STROKE_MM,
  quietZoneMm = MIN_QUIET_ZONE_MM,
  cornerStyle = SAFE_ZONE_CORNER_STYLES.CHAMFER_45,
  marginPreset = GRAPHTEC_MARGIN_PRESETS.STANDARD_SAFE,
  orientationDotsCount,
  orientationDotStyle,
  layerScheme,
  markColorMode = MARK_COLOR_MODES.STANDARD_K100,
} = {}) {
  const warnings = [];

  const resolvedW = Number(sheetWidthMm) > 0 ? Number(sheetWidthMm) : 320;
  const resolvedH = Number(sheetHeightMm) > 0 ? Number(sheetHeightMm) : 430;

  const profile = resolveProfile(profileId, pontType);
  const resolvedProfileId = profile?.id || profileId || 'cn_circle';
  const resolvedPontType = pontType || profile?.pontType || 'circle5mm';

  // Clamp markInsetMm >= 7.0
  const rawInset = Number(markInsetMm);
  let resolvedInsetMm = Number.isFinite(rawInset) ? rawInset : DEFAULT_MARK_INSET_MM;
  if (resolvedInsetMm < MIN_MARK_INSET_MM) {
    warnings.push(
      `Khoảng cách lề boong (${resolvedInsetMm} mm) nhỏ hơn mức tối thiểu ${MIN_MARK_INSET_MM} mm; đã tự động nâng lên ${MIN_MARK_INSET_MM} mm.`
    );
    resolvedInsetMm = MIN_MARK_INSET_MM;
  }

  // Resolve markSizeMm from profile when omitted
  const rawSize = Number(markSizeMm);
  const resolvedMarkSizeMm =
    Number.isFinite(rawSize) && rawSize > 0
      ? rawSize
      : Number(profile?.markSizeMm) > 0
        ? Number(profile.markSizeMm)
        : resolvedPontType === 'graphtec' || resolvedPontType === 'graphtecType2'
          ? 10.0
          : 5.0;

  // Resolve strokeMm (default 1.0)
  const rawStroke = Number(strokeMm);
  const resolvedStrokeMm = Number.isFinite(rawStroke) && rawStroke > 0 ? rawStroke : DEFAULT_MARK_STROKE_MM;

  // Clamp quietZoneMm >= 4.0
  const rawQuietZone = Number(quietZoneMm);
  let resolvedQuietZoneMm = Number.isFinite(rawQuietZone) ? rawQuietZone : MIN_QUIET_ZONE_MM;
  if (resolvedQuietZoneMm < MIN_QUIET_ZONE_MM) {
    warnings.push(
      `Vùng trống cảm biến (${resolvedQuietZoneMm} mm) nhỏ hơn mức tối thiểu ${MIN_QUIET_ZONE_MM} mm; đã tự động nâng lên ${MIN_QUIET_ZONE_MM} mm.`
    );
    resolvedQuietZoneMm = MIN_QUIET_ZONE_MM;
  }

  const resolvedCornerStyle = Object.values(SAFE_ZONE_CORNER_STYLES).includes(cornerStyle)
    ? cornerStyle
    : SAFE_ZONE_CORNER_STYLES.CHAMFER_45;

  const resolvedMarginPreset = Object.values(GRAPHTEC_MARGIN_PRESETS).includes(marginPreset)
    ? marginPreset
    : GRAPHTEC_MARGIN_PRESETS.STANDARD_SAFE;

  const resolvedMarkColorMode = Object.values(MARK_COLOR_MODES).includes(markColorMode)
    ? markColorMode
    : MARK_COLOR_MODES.STANDARD_K100;

  // Resolve marginsMm
  const isGraphtecT2 =
    resolvedProfileId === 'graphtec_arms_t2' || resolvedPontType === 'graphtecType2';
  const presetMeta = GRAPHTEC_MARGIN_PRESET_META[resolvedMarginPreset];
  const marginsMm = isGraphtecT2
    ? {
        top: presetMeta.top,
        bottom: presetMeta.bottom,
        left: presetMeta.left,
        right: presetMeta.right,
        cornerChamferMm: presetMeta.cornerChamferMm,
      }
    : {
        top: profile?.safeMarginsMm?.top ?? 8,
        bottom: profile?.safeMarginsMm?.bottom ?? 8,
        left: profile?.safeMarginsMm?.left ?? 8,
        right: profile?.safeMarginsMm?.right ?? 8,
        cornerChamferMm: profile?.safeMarginsMm?.cornerChamferMm ?? 0,
      };

  // Compute 4 corner marks
  const marks = computeCornerMarks({
    sheetWidthMm: resolvedW,
    sheetHeightMm: resolvedH,
    pontType: resolvedPontType,
    markInsetMm: resolvedInsetMm,
    markSizeMm: resolvedMarkSizeMm,
  });

  // High-contrast red-on-black backing pads
  const backingPads = [];
  if (resolvedMarkColorMode === MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK) {
    const padMargin =
      MARK_COLOR_MODE_META[MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK].backingPadPaddingMm || 2.0;
    for (const m of [marks.topLeft, marks.topRight, marks.bottomLeft, marks.bottomRight]) {
      const x0 = clamp(m.xMm - padMargin, 0, resolvedW);
      const y0 = clamp(m.yMm - padMargin, 0, resolvedH);
      const x1 = clamp(m.xMm + m.wMm + padMargin, 0, resolvedW);
      const y1 = clamp(m.yMm + m.hMm + padMargin, 0, resolvedH);
      backingPads.push({
        corner: m.corner,
        xMm: round4(x0),
        yMm: round4(y0),
        wMm: round4(Math.max(0, x1 - x0)),
        hMm: round4(Math.max(0, y1 - y0)),
      });
    }
  }

  // 3 horizontal orientation dots (...┘) to the left of bottomRight L-mark
  const isSheetLInward =
    resolvedProfileId === 'sheet_l_inward' ||
    profile?.canonicalId === 'sheet_l_inward' ||
    Boolean(profile?.orientationDots);
  const resolvedDotsCount =
    orientationDotsCount != null
      ? Math.max(0, Math.floor(Number(orientationDotsCount) || 0))
      : isSheetLInward && resolvedPontType !== 'graphtecType2'
        ? Number(profile?.orientationDotsCount ?? 3)
        : 0;

  const resolvedDotStyle =
    orientationDotStyle === ORIENTATION_DOT_STYLES.DASH ||
    orientationDotStyle === ORIENTATION_DOT_STYLES.CIRCLE
      ? orientationDotStyle
      : layerScheme === 'avitech_vn' || (resolvedDotsCount === 2 && resolvedStrokeMm <= 0.6)
        ? ORIENTATION_DOT_STYLES.DASH
        : ORIENTATION_DOT_STYLES.CIRCLE;

  const orientationDots = [];
  if (resolvedDotsCount > 0 && resolvedPontType !== 'graphtecType2') {
    const br = marks.bottomRight;
    if (resolvedDotStyle === ORIENTATION_DOT_STYLES.DASH) {
      const armLengthMm = Number.isFinite(br.armMm) ? br.armMm : br.anchorXMm - br.xMm;
      const armTipX = br.anchorXMm - armLengthMm;
      const dashW = 0.5;
      const dashH = round4(resolvedStrokeMm);
      const eqRadiusMm = round4(Math.max(dashW / 2, dashH / 2));
      for (let d = 0; d < resolvedDotsCount; d++) {
        const xRightMm = round4(armTipX - 2.0 - d * 2.5);
        const xLeftMm = round4(xRightMm - dashW);
        const cxMm = round4(armTipX - 2.25 - d * 2.5);
        const cyMm = round4(br.anchorYMm);
        const yTopMm = round4(cyMm - dashH / 2);
        orientationDots.push({
          kind: 'dash',
          cxMm,
          cyMm,
          xMm: xLeftMm,
          yMm: yTopMm,
          x0Mm: xLeftMm,
          x1Mm: xRightMm,
          wMm: dashW,
          hMm: dashH,
          strokeMm: dashH,
          radiusMm: eqRadiusMm,
          rMm: eqRadiusMm,
        });
      }
    } else {
      const dotRadiusMm = round4(Math.max(0.6, resolvedStrokeMm * 0.75));
      const dotStepMm = 2.2;
      for (let i = 0; i < resolvedDotsCount; i++) {
        const cxMm = round4(br.xMm - dotStepMm * (i + 1));
        const cyMm = round4(br.anchorYMm);
        orientationDots.push({
          kind: 'circle',
          cxMm,
          cyMm,
          radiusMm: dotRadiusMm,
          rMm: dotRadiusMm,
        });
      }
    }
  }

  // Compute corner exclusion zones (mark bbox + quietZoneMm; BR includes orientation dots)
  const cornerExclusionZonesMm = [marks.topLeft, marks.topRight, marks.bottomLeft, marks.bottomRight].map(
    (m) => {
      let minX = m.xMm;
      let minY = m.yMm;
      let maxX = m.xMm + m.wMm;
      let maxY = m.yMm + m.hMm;

      if (m.corner === 'BR' && orientationDots.length > 0) {
        for (const dot of orientationDots) {
          if (dot.kind === 'dash' && dot.wMm != null && dot.hMm != null) {
            minX = Math.min(minX, dot.xMm);
            minY = Math.min(minY, dot.yMm);
            maxX = Math.max(maxX, dot.xMm + dot.wMm);
            maxY = Math.max(maxY, dot.yMm + dot.hMm);
          } else {
            minX = Math.min(minX, dot.cxMm - dot.radiusMm);
            minY = Math.min(minY, dot.cyMm - dot.radiusMm);
            maxX = Math.max(maxX, dot.cxMm + dot.radiusMm);
            maxY = Math.max(maxY, dot.cyMm + dot.radiusMm);
          }
        }
      }

      const x0Mm = round4(clamp(minX - resolvedQuietZoneMm, 0, resolvedW));
      const y0Mm = round4(clamp(minY - resolvedQuietZoneMm, 0, resolvedH));
      const x1Mm = round4(clamp(maxX + resolvedQuietZoneMm, 0, resolvedW));
      const y1Mm = round4(clamp(maxY + resolvedQuietZoneMm, 0, resolvedH));

      return {
        corner: m.corner,
        x0Mm,
        y0Mm,
        x1Mm,
        y1Mm,
        xMm: x0Mm,
        yMm: y0Mm,
        wMm: round4(Math.max(0, x1Mm - x0Mm)),
        hMm: round4(Math.max(0, y1Mm - y0Mm)),
      };
    }
  );

  // Compute safe printable polygon
  const safePolygonMm = buildSafePolygonMm({
    sheetWidthMm: resolvedW,
    sheetHeightMm: resolvedH,
    marginsMm,
    cornerExclusionZonesMm,
    cornerStyle: resolvedCornerStyle,
  });

  return {
    sheetWidthMm: resolvedW,
    sheetHeightMm: resolvedH,
    profileId: resolvedProfileId,
    pontType: resolvedPontType,
    markInsetMm: resolvedInsetMm,
    markSizeMm: resolvedMarkSizeMm,
    strokeMm: resolvedStrokeMm,
    quietZoneMm: resolvedQuietZoneMm,
    cornerStyle: resolvedCornerStyle,
    marginPreset: resolvedMarginPreset,
    markColorMode: resolvedMarkColorMode,
    marginsMm,
    marks,
    backingPads,
    orientationDotStyle: resolvedDotStyle,
    orientationDots,
    safePolygonMm,
    cornerExclusionZonesMm,
    warnings,
  };
}

function isPointOnSegment(px, py, x1, y1, x2, y2, eps = 1e-6) {
  const minX = Math.min(x1, x2) - eps;
  const maxX = Math.max(x1, x2) + eps;
  const minY = Math.min(y1, y2) - eps;
  const maxY = Math.max(y1, y2) + eps;
  if (px < minX || px > maxX || py < minY || py > maxY) return false;

  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= eps * eps) {
    return Math.hypot(px - x1, py - y1) <= eps;
  }
  const cross = Math.abs((px - x1) * dy - (py - y1) * dx);
  return cross / Math.sqrt(lenSq) <= eps;
}

/**
 * Ray-casting point-in-polygon check (inclusive of polygon edges & vertices).
 */
export function isPointInsidePolygon(x, y, polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return false;
  const n = polygon.length;

  // On-edge inclusive check
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [x1, y1] = polygon[j];
    const [x2, y2] = polygon[i];
    if (isPointOnSegment(x, y, x1, y1, x2, y2)) return true;
  }

  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    const intersects = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * Check whether all 4 corners of rectMm ({ x, y, w, h } or { xMm, yMm, wMm, hMm })
 * lie inside safePolygonMm.
 */
export function isRectInsideSafePolygon(rectMm, safePolygonMm) {
  if (!rectMm || !Array.isArray(safePolygonMm) || safePolygonMm.length < 3) {
    return { inside: false, outsideCorners: ['TL', 'TR', 'BR', 'BL'] };
  }
  const x = Number(rectMm.xMm ?? rectMm.x ?? 0);
  const y = Number(rectMm.yMm ?? rectMm.y ?? 0);
  const w = Number(rectMm.wMm ?? rectMm.w ?? 0);
  const h = Number(rectMm.hMm ?? rectMm.h ?? 0);

  const corners = [
    { name: 'TL', px: x, py: y },
    { name: 'TR', px: x + w, py: y },
    { name: 'BR', px: x + w, py: y + h },
    { name: 'BL', px: x, py: y + h },
  ];

  const outsideCorners = [];
  for (const c of corners) {
    if (!isPointInsidePolygon(c.px, c.py, safePolygonMm)) {
      outsideCorners.push(c.name);
    }
  }
  return {
    inside: outsideCorners.length === 0,
    outsideCorners,
  };
}

function extractPlacementRectMm(pl) {
  if (!pl || typeof pl !== 'object') return null;
  if (pl.xMm != null && pl.yMm != null && pl.wMm != null && pl.hMm != null) {
    return { x: Number(pl.xMm), y: Number(pl.yMm), w: Number(pl.wMm), h: Number(pl.hMm) };
  }
  if (pl.x != null && pl.y != null && pl.w != null && pl.h != null) {
    return { x: Number(pl.x), y: Number(pl.y), w: Number(pl.w), h: Number(pl.h) };
  }
  if (Array.isArray(pl.rigidMatrixMm) && pl.rigidMatrixMm.length >= 6 && pl.targetSizeMm) {
    return {
      x: Number(pl.rigidMatrixMm[4]),
      y: Number(pl.rigidMatrixMm[5]),
      w: Number(pl.targetSizeMm.w),
      h: Number(pl.targetSizeMm.h),
    };
  }
  return null;
}

/**
 * Filter a list of sticker placements against a parametric layout's safePolygonMm.
 * Keeps edge-middle stickers inside the safe zone and excludes corner-clashing stickers.
 */
export function filterPlacementsBySafeZone(placements, layout) {
  const safePolygonMm = Array.isArray(layout) ? layout : layout?.safePolygonMm || [];
  const kept = [];
  const excluded = [];
  const warnings = [];

  if (!Array.isArray(placements) || placements.length === 0) {
    return { kept, excluded, excludedCount: 0, warnings };
  }

  for (let i = 0; i < placements.length; i++) {
    const pl = placements[i];
    const rect = extractPlacementRectMm(pl);
    if (!rect) {
      excluded.push({ ...pl, outsideCorners: ['TL', 'TR', 'BR', 'BL'] });
      warnings.push(`Tem #${i + 1} thiếu tọa độ hợp lệ nên bị loại khỏi vùng an toàn.`);
      continue;
    }
    const check = isRectInsideSafePolygon(rect, safePolygonMm);
    if (check.inside) {
      kept.push(pl);
    } else {
      excluded.push({ ...pl, outsideCorners: check.outsideCorners });
      warnings.push(
        `Tem #${i + 1} (${round4(rect.x)}, ${round4(rect.y)} mm) chạm vùng cấm boong ở góc ${check.outsideCorners.join(', ')}.`
      );
    }
  }

  return {
    kept,
    excluded,
    excludedCount: excluded.length,
    warnings,
  };
}
