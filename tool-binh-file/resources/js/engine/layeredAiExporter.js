/**
 * PrintKit V1 — Layered PDF-Compatible `.ai` Exporter (Additive, 0 Locked Files Modified)
 *
 * Exports per-page `.ai` files (PDF 1.5+ with real Optional Content Groups / OCG Layers)
 * so operators opening the file in Adobe Illustrator see clearly separated layers:
 *   1. RegMark  — 4 corner registration marks (Die-Cut 5mm or Graphtec Type 1/2, CMYK K=100%)
 *   2. CutLine  — Original cubic Bézier CUT contours (stroke-only, 0 fill, Spot Color CutContour, ZERO simplify)
 *   3. Crease   — Crease layer structure (when crease paths are present, or clean empty layer)
 *   4. Bleed    — Exact BLEED boundary (+2.0mm) in Cyan hairline dashed stroke for visual inspection
 *   5. Design   — Embedded print artwork page aligned to 0.000mm with CutLine & Bleed
 */

import { PDFDocument, PDFName, PDFString, PDFHexString, PDFArray, PDFDict, PDFRawStream, PDFNumber } from 'pdf-lib';
import { transformContourByRigidMatrixMm } from './cutVectorExporter.js';
import { LAYER_ROLES, MARK_COLOR_MODES } from './machineCompatibilityProfiles.js';
import { optimizeStickerCutLayer, TOOLPATH_PRESETS } from './stickerCutToolpath.js';

export const LAYER_SCHEMES = Object.freeze({
  DEFAULT: 'default',
  GRAPHTEC_VN: 'graphtec_vn',
  AVITECH_VN: 'avitech_vn',
  KTS_VN: 'kts_vn',
});

function encodePdfText(value) {
  const text = String(value ?? '');
  return /[^\x00-\x7F]/.test(text) ? PDFHexString.fromText(text) : PDFString.of(text);
}

const MM_TO_PT = 72 / 25.4;

function fmt(n) {
  return Number(n).toFixed(4);
}

/**
 * Register `/Separation /CutContour /DeviceCMYK` Spot Color in a page's Resources/ColorSpace
 * (CMYK alternate Magenta 0 1 0 0 so Illustrator renders CutContour in crisp magenta).
 */
export function ensureSpotCutContourColorSpace(doc, page, spotName = 'CutContour') {
  const ctx = doc.context;
  const tintFn = ctx.obj({
    FunctionType: 2,
    Domain: [0, 1],
    C0: [0, 0, 0, 0],
    C1: [0, 1, 0, 0], // 100% Magenta alternate for CutContour
    N: 1,
  });
  const tintFnRef = ctx.register(tintFn);
  const sepArr = ctx.obj([
    PDFName.of('Separation'),
    PDFName.of(spotName),
    PDFName.of('DeviceCMYK'),
    tintFnRef,
  ]);
  const sepRef = ctx.register(sepArr);

  const res = page.node.Resources();
  let csDict = res.lookup(PDFName.of('ColorSpace'));
  if (!csDict) {
    csDict = ctx.obj({});
    res.set(PDFName.of('ColorSpace'), csDict);
  }
  csDict.set(PDFName.of('CS_CutContour'), sepRef);
  return 'CS_CutContour';
}

export function registerOcgLayers(doc, page, layerNames, offLayerNames = [], lockedLayerNames = []) {
  const ctx = doc.context;
  const ocgRefs = [];
  const tagByName = {};
  const offSet = new Set(offLayerNames || []);
  const lockedSet = new Set(lockedLayerNames || []);

  const res = page.node.Resources();
  let props = res.lookup(PDFName.of('Properties'));
  if (!props) {
    props = ctx.obj({});
    res.set(PDFName.of('Properties'), props);
  }

  for (let i = 0; i < layerNames.length; i++) {
    const name = layerNames[i];
    const tag = `OC_${i}`;
    const isOff = offSet.has(name);
    const isLocked = lockedSet.has(name);
    const ocgDictObj = {
      Type: PDFName.of('OCG'),
      Name: encodePdfText(name),
    };
    if (isOff) {
      ocgDictObj.Usage = ctx.obj({
        Print: ctx.obj({ PrintState: PDFName.of('OFF') }),
        View: ctx.obj({ ViewState: PDFName.of('OFF') }),
      });
    }
    const ocgDict = ctx.obj(ocgDictObj);
    const ocgRef = ctx.register(ocgDict);
    ocgRefs.push({ name, ref: ocgRef, isOff, isLocked });
    props.set(PDFName.of(tag), ocgRef);
    tagByName[name] = tag;
  }

  const ocgsArr = PDFArray.withContext(ctx);
  const orderArr = PDFArray.withContext(ctx);
  const onArr = PDFArray.withContext(ctx);
  const offArr = PDFArray.withContext(ctx);
  const lockedArr = PDFArray.withContext(ctx);
  for (const item of ocgRefs) {
    ocgsArr.push(item.ref);
    orderArr.push(item.ref);
    if (item.isOff) {
      offArr.push(item.ref);
    } else {
      onArr.push(item.ref);
    }
    if (item.isLocked) {
      lockedArr.push(item.ref);
    }
  }

  const defaultConfigObj = {
    Name: PDFString.of('Default'),
    BaseState: PDFName.of('ON'),
    ON: onArr,
    Order: orderArr,
  };
  if (offArr.size() > 0) {
    defaultConfigObj.OFF = offArr;
  }
  if (lockedArr.size() > 0) {
    defaultConfigObj.Locked = lockedArr;
  }
  const defaultConfig = ctx.obj(defaultConfigObj);

  const ocProps = ctx.obj({
    OCGs: ocgsArr,
    D: defaultConfig,
  });
  doc.catalog.set(PDFName.of('OCProperties'), ocProps);
  return tagByName;
}

function contourToPdfPathOps(beziersMm, sheetHeightMm) {
  if (!Array.isArray(beziersMm) || beziersMm.length < 2) return '';
  const lines = [];
  for (const cmd of beziersMm) {
    if (cmd.type === 'M' && cmd.to) {
      lines.push(`${fmt(cmd.to[0] * MM_TO_PT)} ${fmt((sheetHeightMm - cmd.to[1]) * MM_TO_PT)} m`);
    } else if (cmd.type === 'L' && cmd.to) {
      lines.push(`${fmt(cmd.to[0] * MM_TO_PT)} ${fmt((sheetHeightMm - cmd.to[1]) * MM_TO_PT)} l`);
    } else if (cmd.type === 'C' && cmd.c1 && cmd.c2 && cmd.to) {
      lines.push(
        `${fmt(cmd.c1[0] * MM_TO_PT)} ${fmt((sheetHeightMm - cmd.c1[1]) * MM_TO_PT)} ` +
          `${fmt(cmd.c2[0] * MM_TO_PT)} ${fmt((sheetHeightMm - cmd.c2[1]) * MM_TO_PT)} ` +
          `${fmt(cmd.to[0] * MM_TO_PT)} ${fmt((sheetHeightMm - cmd.to[1]) * MM_TO_PT)} c`
      );
    }
  }
  lines.push('h');
  return lines.join('\n');
}

function buildCirclePathOps(cxPt, cyPt, rPt) {
  const k = rPt * 0.5522847498;
  return [
    `${fmt(cxPt + rPt)} ${fmt(cyPt)} m`,
    `${fmt(cxPt + rPt)} ${fmt(cyPt + k)} ${fmt(cxPt + k)} ${fmt(cyPt + rPt)} ${fmt(cxPt)} ${fmt(cyPt + rPt)} c`,
    `${fmt(cxPt - k)} ${fmt(cyPt + rPt)} ${fmt(cxPt - rPt)} ${fmt(cyPt + k)} ${fmt(cxPt - rPt)} ${fmt(cyPt)} c`,
    `${fmt(cxPt - rPt)} ${fmt(cyPt - k)} ${fmt(cxPt - k)} ${fmt(cyPt - rPt)} ${fmt(cxPt)} ${fmt(cyPt - rPt)} c`,
    `${fmt(cxPt + k)} ${fmt(cyPt - rPt)} ${fmt(cxPt + rPt)} ${fmt(cyPt - k)} ${fmt(cxPt + rPt)} ${fmt(cyPt)} c`,
    'h',
  ].join('\n');
}

function buildRegMarksStreamOps({
  sheetWidthMm,
  sheetHeightMm,
  markInsetMm,
  markSizeMm,
  pontType,
  strokeMm = 1.0,
  orientationDots = false,
  orientationDotsCount = null,
  orientationDotStyle = null,
  layerScheme = LAYER_SCHEMES.DEFAULT,
  markColorMode = MARK_COLOR_MODES.STANDARD_K100,
}) {
  if (!pontType || pontType === 'none') return '';
  const corners = [
    { cx: markInsetMm, cy: markInsetMm, corner: 'TL' },
    { cx: sheetWidthMm - markInsetMm, cy: markInsetMm, corner: 'TR' },
    { cx: markInsetMm, cy: sheetHeightMm - markInsetMm, corner: 'BL' },
    { cx: sheetWidthMm - markInsetMm, cy: sheetHeightMm - markInsetMm, corner: 'BR' },
  ];
  const isHighContrast = markColorMode === MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK;
  const padMarginPt = 2.0 * MM_TO_PT;
  const ops = ['q'];

  const setMarkColor = () => {
    if (isHighContrast) {
      ops.push('0 1 1 0 k', '0 1 1 0 K');
    } else {
      ops.push('0 0 0 1 k', '0 0 0 1 K');
    }
  };

  if (pontType === 'circle5mm' || pontType === 'circleHollow') {
    const rPt = (markSizeMm / 2) * MM_TO_PT;
    if (isHighContrast) {
      ops.push('0 0 0 1 k');
      const padHalfPt = rPt + padMarginPt;
      for (const c of corners) {
        const cxPt = c.cx * MM_TO_PT;
        const cyPt = (sheetHeightMm - c.cy) * MM_TO_PT;
        ops.push(`${fmt(cxPt - padHalfPt)} ${fmt(cyPt - padHalfPt)} ${fmt(padHalfPt * 2)} ${fmt(padHalfPt * 2)} re`, 'f');
      }
    }
    setMarkColor();
    if (pontType === 'circleHollow') ops.push(`${fmt(0.45 * MM_TO_PT)} w`);
    for (const c of corners) {
      const cxPt = c.cx * MM_TO_PT;
      const cyPt = (sheetHeightMm - c.cy) * MM_TO_PT;
      ops.push(buildCirclePathOps(cxPt, cyPt, rPt));
      ops.push(pontType === 'circleHollow' ? 'S' : 'f');
    }
  } else if (pontType === 'square') {
    const sizePt = markSizeMm * MM_TO_PT;
    const halfPt = sizePt / 2;
    if (isHighContrast) {
      ops.push('0 0 0 1 k');
      const padHalfPt = halfPt + padMarginPt;
      for (const c of corners) {
        const cxPt = c.cx * MM_TO_PT;
        const cyPt = (sheetHeightMm - c.cy) * MM_TO_PT;
        ops.push(`${fmt(cxPt - padHalfPt)} ${fmt(cyPt - padHalfPt)} ${fmt(padHalfPt * 2)} ${fmt(padHalfPt * 2)} re`, 'f');
      }
    }
    setMarkColor();
    for (const c of corners) {
      const cxPt = c.cx * MM_TO_PT;
      const cyPt = (sheetHeightMm - c.cy) * MM_TO_PT;
      ops.push(`${fmt(cxPt - halfPt)} ${fmt(cyPt - halfPt)} ${fmt(sizePt)} ${fmt(sizePt)} re`, 'f');
    }
  } else if (pontType === 'graphtec' || pontType === 'graphtecType2') {
    const isType2 = pontType === 'graphtecType2';
    const rawArmMm = Math.max(
      5,
      Math.min(20, markSizeMm >= 5 ? Number(markSizeMm) : Number(markSizeMm) * 1.8)
    );
    const effArmMm = isType2 ? Math.min(rawArmMm, Math.max(3, markInsetMm - 1.2)) : rawArmMm;
    const armPt = effArmMm * MM_TO_PT;
    const resolvedStrokeMm = Number(strokeMm) > 0 ? Number(strokeMm) : 1.0;
    const strokePt = resolvedStrokeMm * MM_TO_PT;
    const resolvedDotStyle =
      orientationDotStyle === 'dash' || orientationDotStyle === 'circle'
        ? orientationDotStyle
        : layerScheme === LAYER_SCHEMES.AVITECH_VN
          ? 'dash'
          : 'circle';
    const useButtCap =
      resolvedDotStyle === 'dash' || layerScheme === LAYER_SCHEMES.AVITECH_VN;
    const resolvedDotCount =
      orientationDotsCount != null
        ? Math.max(0, Math.floor(Number(orientationDotsCount) || 0))
        : typeof orientationDots === 'number'
          ? Math.max(0, Math.floor(orientationDots))
          : orientationDots
            ? 2
            : 0;

    if (isHighContrast) {
      ops.push('0 0 0 1 k');
      for (const c of corners) {
        const cxPt = c.cx * MM_TO_PT;
        const cyPt = (sheetHeightMm - c.cy) * MM_TO_PT;
        const sx = (c.corner.includes('L') ? 1 : -1) * (isType2 ? -1 : 1);
        const syPdf = (c.corner.includes('T') ? -1 : 1) * (isType2 ? -1 : 1);
        let xMin = Math.min(cxPt, cxPt + sx * armPt) - padMarginPt;
        const xMax = Math.max(cxPt, cxPt + sx * armPt) + padMarginPt;
        const yMin = Math.min(cyPt, cyPt + syPdf * armPt) - padMarginPt;
        const yMax = Math.max(cyPt, cyPt + syPdf * armPt) + padMarginPt;
        if (resolvedDotCount > 0 && !isType2 && c.corner === 'BR' && resolvedDotStyle === 'dash') {
          const leftMostDashXPt =
            (c.cx - effArmMm - 2.0 - 0.5 - (resolvedDotCount - 1) * 2.5) * MM_TO_PT;
          xMin = Math.min(xMin, leftMostDashXPt - padMarginPt);
        }
        ops.push(`${fmt(xMin)} ${fmt(yMin)} ${fmt(xMax - xMin)} ${fmt(yMax - yMin)} re`, 'f');
      }
    }

    setMarkColor();
    ops.push(`${fmt(strokePt)} w`, '0 j', useButtCap ? '0 J' : '2 J');
    for (const c of corners) {
      const cxPt = c.cx * MM_TO_PT;
      const cyPt = (sheetHeightMm - c.cy) * MM_TO_PT;
      const sx = (c.corner.includes('L') ? 1 : -1) * (isType2 ? -1 : 1);
      const syPdf = (c.corner.includes('T') ? -1 : 1) * (isType2 ? -1 : 1);
      ops.push(
        `${fmt(cxPt + sx * armPt)} ${fmt(cyPt)} m`,
        `${fmt(cxPt)} ${fmt(cyPt)} l`,
        `${fmt(cxPt)} ${fmt(cyPt + syPdf * armPt)} l`,
        'S'
      );

      // Optional horizontal orientation marks next to bottom-right L-mark (..┘ / ...┘)
      if (resolvedDotCount > 0 && !isType2 && c.corner === 'BR') {
        if (resolvedDotStyle === 'dash') {
          ops.push('0 J', `${fmt(strokePt)} w`);
          const armTipXMm = c.cx - effArmMm;
          for (let d = 0; d < resolvedDotCount; d++) {
            const xRightPt = (armTipXMm - 2.0 - d * 2.5) * MM_TO_PT;
            const xLeftPt = (armTipXMm - 2.5 - d * 2.5) * MM_TO_PT;
            ops.push(`${fmt(xRightPt)} ${fmt(cyPt)} m ${fmt(xLeftPt)} ${fmt(cyPt)} l S`);
          }
        } else {
          const dotRPt = Math.max(0.6, resolvedStrokeMm * 0.75) * MM_TO_PT;
          for (let d = 0; d < resolvedDotCount; d++) {
            const dotX = cxPt - (effArmMm + 2.2 * (d + 1)) * MM_TO_PT;
            ops.push(buildCirclePathOps(dotX, cyPt, dotRPt), 'f');
          }
        }
      }
    }
  }
  ops.push('Q');
  return ops.join('\n');
}

function appendRawContentStream(doc, page, streamStr) {
  const bytes = new TextEncoder().encode(streamStr);
  const stream = PDFRawStream.of(doc.context.obj({ Length: PDFNumber.of(bytes.length) }), bytes);
  const streamRef = doc.context.register(stream);
  // IMPORTANT: Use page.node.get(Contents) (NOT page.node.Contents()) so we preserve indirect PDFRef!
  // PDF spec (ISO 32000-1 §7.3.8.1) forbids direct stream objects inside a /Contents array
  // (Acrobat/Illustrator rejects direct streams with "Expected a dict object").
  const existingRaw = page.node.get(PDFName.of('Contents'));
  if (!existingRaw) {
    page.node.set(PDFName.of('Contents'), streamRef);
  } else {
    const resolved = doc.context.lookup(existingRaw);
    if (resolved instanceof PDFArray) {
      resolved.push(streamRef);
    } else {
      const arr = PDFArray.withContext(doc.context);
      arr.push(existingRaw);
      arr.push(streamRef);
      page.node.set(PDFName.of('Contents'), arr);
    }
  }
}

function resolveLayerSchemeConfig({
  layerScheme,
  exportMode,
  includeBleedOutline,
  includeVungInLayer,
  safePolygonMm,
}) {
  const hasValidSafePolygon = Array.isArray(safePolygonMm) && safePolygonMm.length >= 3;

  if (layerScheme === LAYER_SCHEMES.GRAPHTEC_VN) {
    const saInfoName = 'SA info 0 0';
    const regMarkName = 'SA regmark';
    const cutLineName = 'Khuon Be';
    const designName = 'Noi dung';
    const vungInName = 'Vung In';

    if (exportMode === 'cut_only') {
      return {
        saInfoName,
        regMarkName,
        cutLineName,
        creaseName: null,
        bleedName: null,
        designName: null,
        vungInName: null,
        includeSaInfo: true,
        includeCutLine: true,
        includeCrease: false,
        includeBleed: false,
        includeDesign: false,
        hasVungIn: false,
        layerNames: [saInfoName, regMarkName, cutLineName],
        offLayerNames: [],
        lockedLayerNames: [saInfoName, regMarkName],
      };
    }

    if (exportMode === 'print_only') {
      return {
        saInfoName,
        regMarkName,
        cutLineName: null,
        creaseName: null,
        bleedName: null,
        designName,
        vungInName: null,
        includeSaInfo: true,
        includeCutLine: false,
        includeCrease: false,
        includeBleed: false,
        includeDesign: true,
        hasVungIn: false,
        layerNames: [saInfoName, regMarkName, designName],
        offLayerNames: [],
        lockedLayerNames: [saInfoName, regMarkName],
      };
    }

    // 'full' or 'print_layered_pdf'
    const hasVungIn = hasValidSafePolygon && includeVungInLayer !== false;
    const layerNames = [saInfoName, regMarkName, cutLineName, designName];
    if (hasVungIn) layerNames.push(vungInName);

    const offLayerNames = [];
    if (exportMode === 'print_layered_pdf') offLayerNames.push(cutLineName);
    if (hasVungIn) offLayerNames.push(vungInName);

    const lockedLayerNames = [saInfoName, regMarkName];
    if (hasVungIn) lockedLayerNames.push(vungInName);

    return {
      saInfoName,
      regMarkName,
      cutLineName,
      creaseName: null,
      bleedName: null,
      designName,
      vungInName: hasVungIn ? vungInName : null,
      includeSaInfo: true,
      includeCutLine: true,
      includeCrease: false,
      includeBleed: false,
      includeDesign: true,
      hasVungIn,
      layerNames,
      offLayerNames,
      lockedLayerNames,
    };
  }

  if (layerScheme === LAYER_SCHEMES.AVITECH_VN) {
    const regMarkName = 'Bon';
    const cutLineName = 'khuôn bế';
    const designName = 'NỘI DUNG';

    if (exportMode === 'cut_only') {
      return {
        saInfoName: null,
        regMarkName,
        cutLineName,
        creaseName: null,
        bleedName: null,
        designName: null,
        vungInName: null,
        includeSaInfo: false,
        includeCutLine: true,
        includeCrease: false,
        includeBleed: false,
        includeDesign: false,
        hasVungIn: false,
        layerNames: [regMarkName, cutLineName],
        offLayerNames: [],
        lockedLayerNames: [regMarkName],
      };
    }

    if (exportMode === 'print_only') {
      return {
        saInfoName: null,
        regMarkName,
        cutLineName: null,
        creaseName: null,
        bleedName: null,
        designName,
        vungInName: null,
        includeSaInfo: false,
        includeCutLine: false,
        includeCrease: false,
        includeBleed: false,
        includeDesign: true,
        hasVungIn: false,
        layerNames: [regMarkName, designName],
        offLayerNames: [],
        lockedLayerNames: [regMarkName],
      };
    }

    // 'full' or 'print_layered_pdf'
    const layerNames = [regMarkName, cutLineName, designName];
    const offLayerNames = exportMode === 'print_layered_pdf' ? [cutLineName] : [];
    const lockedLayerNames = [regMarkName];

    return {
      saInfoName: null,
      regMarkName,
      cutLineName,
      creaseName: null,
      bleedName: null,
      designName,
      vungInName: null,
      includeSaInfo: false,
      includeCutLine: true,
      includeCrease: false,
      includeBleed: false,
      includeDesign: true,
      hasVungIn: false,
      layerNames,
      offLayerNames,
      lockedLayerNames,
    };
  }

  if (layerScheme === LAYER_SCHEMES.KTS_VN) {
    const regMarkName = 'bon';
    const cutLineName = 'khuonbe';
    const designName = 'noidung';

    if (exportMode === 'cut_only') {
      return {
        saInfoName: null,
        regMarkName,
        cutLineName,
        creaseName: null,
        bleedName: null,
        designName: null,
        vungInName: null,
        includeSaInfo: false,
        includeCutLine: true,
        includeCrease: false,
        includeBleed: false,
        includeDesign: false,
        hasVungIn: false,
        layerNames: [cutLineName, regMarkName],
        offLayerNames: [],
        lockedLayerNames: [],
      };
    }

    if (exportMode === 'print_only') {
      return {
        saInfoName: null,
        regMarkName,
        cutLineName: null,
        creaseName: null,
        bleedName: null,
        designName,
        vungInName: null,
        includeSaInfo: false,
        includeCutLine: false,
        includeCrease: false,
        includeBleed: false,
        includeDesign: true,
        hasVungIn: false,
        layerNames: [regMarkName, designName],
        offLayerNames: [],
        lockedLayerNames: [],
      };
    }

    // 'full' or 'print_layered_pdf'
    const layerNames = [cutLineName, regMarkName, designName];
    const offLayerNames = exportMode === 'print_layered_pdf' ? [cutLineName] : [];

    return {
      saInfoName: null,
      regMarkName,
      cutLineName,
      creaseName: null,
      bleedName: null,
      designName,
      vungInName: null,
      includeSaInfo: false,
      includeCutLine: true,
      includeCrease: false,
      includeBleed: false,
      includeDesign: true,
      hasVungIn: false,
      layerNames,
      offLayerNames,
      lockedLayerNames: [],
    };
  }

  // 'default' scheme (100% backward compatible)
  const isFullLike = exportMode === 'full' || exportMode === 'print_layered_pdf';
  const includeDesign = isFullLike || exportMode === 'print_only';
  const includeCutLine = isFullLike || exportMode === 'cut_only';
  const includeCrease = isFullLike;
  const includeBleed = isFullLike && Boolean(includeBleedOutline);
  const hasVungIn = isFullLike && Boolean(includeVungInLayer) && hasValidSafePolygon;

  const layerNames = [LAYER_ROLES.REGMARK];
  if (includeCutLine) layerNames.push(LAYER_ROLES.CUTLINE);
  if (includeCrease) layerNames.push(LAYER_ROLES.CREASE);
  if (includeBleed) layerNames.push(LAYER_ROLES.BLEED);
  if (includeDesign) layerNames.push(LAYER_ROLES.DESIGN);
  if (hasVungIn) layerNames.push('Vung In');

  const offLayerNames = [];
  if (exportMode === 'print_layered_pdf' && includeCutLine) {
    offLayerNames.push(LAYER_ROLES.CUTLINE);
  }
  if (hasVungIn) {
    offLayerNames.push('Vung In');
  }

  return {
    saInfoName: null,
    regMarkName: LAYER_ROLES.REGMARK,
    cutLineName: includeCutLine ? LAYER_ROLES.CUTLINE : null,
    creaseName: includeCrease ? LAYER_ROLES.CREASE : null,
    bleedName: includeBleed ? LAYER_ROLES.BLEED : null,
    designName: includeDesign ? LAYER_ROLES.DESIGN : null,
    vungInName: hasVungIn ? 'Vung In' : null,
    includeSaInfo: false,
    includeCutLine,
    includeCrease,
    includeBleed,
    includeDesign,
    hasVungIn,
    layerNames,
    offLayerNames,
    lockedLayerNames: [],
  };
}

/**
 * Export per-page layered `.ai` / `.pdf` files (PDF-compatible with Illustrator OCG layers):
 *   - `layerScheme = 'default'`: RegMark | CutLine | Crease | Bleed | Design | Vung In
 *   - `layerScheme = 'graphtec_vn'`: SA info 0 0 | SA regmark | Khuon Be | Noi dung | Vung In
 *   - `layerScheme = 'avitech_vn'`: Bon | khuôn bế | NỘI DUNG (UTF-16BE Vietnamese OCG names)
 */
export async function exportLayeredAiFiles({
  v1PlanState,
  printPdfBytes,
  pontType = 'graphtec',
  requireSpotCutContour = true,
  spotColorName = 'CutContour',
  includeBleedOutline = false,
  baseFileName = 'tem',
  markStrokeMm = 1.0,
  orientationDots = false,
  orientationDotsCount = null,
  orientationDotStyle = null,
  markColorMode = MARK_COLOR_MODES.STANDARD_K100,
  straightGridCutlines = null,
  safePolygonMm = null,
  includeVungInLayer,
  exportMode = 'full',
  layerScheme = 'default',
  toolpathPreset = 'banded',
} = {}) {
  const imp = v1PlanState?.checkpoint?.batchPlan?.impositionPlan;
  const jobs = v1PlanState?.jobs || [];
  if (!imp || !Array.isArray(imp.sheets) || imp.sheets.length === 0) {
    throw new Error('Không có kế hoạch V1/H.2 hợp lệ để xuất file AI phân lớp.');
  }

  const resolvedLayerScheme =
    layerScheme === LAYER_SCHEMES.GRAPHTEC_VN ||
    layerScheme === LAYER_SCHEMES.AVITECH_VN ||
    layerScheme === LAYER_SCHEMES.KTS_VN
      ? layerScheme
      : LAYER_SCHEMES.DEFAULT;

  const resolvedExportMode =
    exportMode === 'print_only' ||
    exportMode === 'cut_only' ||
    exportMode === 'print_layered_pdf'
      ? exportMode
      : 'full';

  const schemeCfg = resolveLayerSchemeConfig({
    layerScheme: resolvedLayerScheme,
    exportMode: resolvedExportMode,
    includeBleedOutline,
    includeVungInLayer,
    safePolygonMm,
  });

  const {
    saInfoName,
    regMarkName,
    cutLineName,
    creaseName,
    bleedName,
    designName,
    vungInName,
    includeSaInfo,
    includeCutLine,
    includeCrease,
    includeBleed,
    includeDesign,
    hasVungIn,
    layerNames,
    offLayerNames,
    lockedLayerNames,
  } = schemeCfg;

  const resolvedOrientationDotsCount =
    orientationDotsCount != null
      ? Math.max(0, Math.floor(Number(orientationDotsCount) || 0))
      : imp.productionProfile?.orientationDotsCount != null
        ? Math.max(0, Math.floor(Number(imp.productionProfile.orientationDotsCount) || 0))
        : v1PlanState?.uiParams?.orientationDotsCount != null
          ? Math.max(0, Math.floor(Number(v1PlanState.uiParams.orientationDotsCount) || 0))
          : typeof orientationDots === 'number'
            ? Math.max(0, Math.floor(orientationDots))
            : orientationDots
              ? 2
              : resolvedLayerScheme === LAYER_SCHEMES.AVITECH_VN
                ? 2
                : 0;

  const resolvedOrientationDotStyle =
    orientationDotStyle === 'dash' || orientationDotStyle === 'circle'
      ? orientationDotStyle
      : imp.productionProfile?.orientationDotStyle === 'dash' ||
          imp.productionProfile?.orientationDotStyle === 'circle'
        ? imp.productionProfile.orientationDotStyle
        : v1PlanState?.uiParams?.orientationDotStyle === 'dash' ||
            v1PlanState?.uiParams?.orientationDotStyle === 'circle'
          ? v1PlanState.uiParams.orientationDotStyle
          : resolvedLayerScheme === LAYER_SCHEMES.AVITECH_VN
            ? 'dash'
            : 'circle';

  const jobMap = new Map(jobs.map((j) => [j.jobId, j]));
  const safeBase = (baseFileName || 'tem').replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_\-. ]+/g, '_');
  const printSrcDoc = includeDesign && printPdfBytes ? await PDFDocument.load(printPdfBytes) : null;
  const markInsetMm = Number(imp.productionProfile?.markInsetMm ?? v1PlanState?.summary?.markInsetMm ?? 10);
  const markSizeMm = Number(imp.productionProfile?.markSizeMm ?? v1PlanState?.summary?.markSizeMm ?? 5);

  const aiFiles = [];

  for (let sIdx = 0; sIdx < imp.sheets.length; sIdx++) {
    const sheet = imp.sheets[sIdx];
    const wPt = sheet.widthMm * MM_TO_PT;
    const hPt = sheet.heightMm * MM_TO_PT;

    const aiDoc = await PDFDocument.create();
    const page = aiDoc.addPage([wPt, hPt]);
    page.setCropBox(0, 0, wPt, hPt);

    const tagByName = registerOcgLayers(aiDoc, page, layerNames, offLayerNames, lockedLayerNames);
    const spotCsTag =
      includeCutLine && requireSpotCutContour
        ? ensureSpotCutContourColorSpace(aiDoc, page, spotColorName)
        : null;

    // 1. Design Layer (bottom-most artwork from PRINT.pdf embedded at 0,0 -> 0.000mm registration)
    if (includeDesign && designName) {
      if (printSrcDoc && sIdx < printSrcDoc.getPageCount()) {
        const [embeddedPrint] = await aiDoc.embedPages([printSrcDoc.getPage(sIdx)]);
        const xObjName = 'XObj_DesignPage';
        const res = page.node.Resources();
        let xObjDict = res.lookup(PDFName.of('XObject'));
        if (!xObjDict) {
          xObjDict = aiDoc.context.obj({});
          res.set(PDFName.of('XObject'), xObjDict);
        }
        xObjDict.set(PDFName.of(xObjName), embeddedPrint.ref);
        const designOps = [
          `/OC /${tagByName[designName]} BDC`,
          'q',
          `/${xObjName} Do`,
          'Q',
          'EMC',
        ].join('\n');
        appendRawContentStream(aiDoc, page, designOps);
      } else if (resolvedLayerScheme !== LAYER_SCHEMES.DEFAULT) {
        const emptyDesignOps = [
          `/OC /${tagByName[designName]} BDC`,
          'q',
          'Q',
          'EMC',
        ].join('\n');
        appendRawContentStream(aiDoc, page, emptyDesignOps);
      }
    }

    // 2. Optional Bleed Outline Layer
    if (includeBleed && bleedName) {
      const bleedOps = [
        `/OC /${tagByName[bleedName]} BDC`,
        'q',
        '1 0 0 0 K',
        '0.35 w',
        '[2 1.5] 0 d',
      ];
      for (const pl of sheet.placements || []) {
        const job = jobMap.get(pl.jobId);
        const bGeo = job?.productionGeometry?.bleedTargetMm;
        if (!bGeo) continue;
        const bWorld = transformContourByRigidMatrixMm(bGeo, pl.rigidMatrixMm);
        const pathStr = contourToPdfPathOps(bWorld?.beziersMm, sheet.heightMm);
        if (pathStr) bleedOps.push(pathStr, 'S');
      }
      bleedOps.push('Q', 'EMC');
      appendRawContentStream(aiDoc, page, bleedOps.join('\n'));
    }

    // 3. Crease Layer (clean empty layer ready for creasing tools if needed)
    if (includeCrease && creaseName) {
      const creaseOps = [
        `/OC /${tagByName[creaseName]} BDC`,
        'q',
        '0 0.5 1 0 K',
        '0.5 w',
        'Q',
        'EMC',
      ].join('\n');
      appendRawContentStream(aiDoc, page, creaseOps);
    }

    // 4. CutLine Layer (exact original Bézier CUT or 1-dao straight grid cutlines, stroke-only, 0 fill, Spot Color CutContour)
    if (includeCutLine && cutLineName) {
      const cutOps = [
        `/OC /${tagByName[cutLineName]} BDC`,
        'q',
        spotCsTag ? `/${spotCsTag} CS\n1 SCN` : '0 1 0 0 K',
        '0.25 w',
        '[] 0 d',
      ];
      const sheetGridSource =
        sheet.straightGridCutlines ||
        (Array.isArray(straightGridCutlines) && straightGridCutlines[sIdx]?.allLines
          ? straightGridCutlines[sIdx]
          : straightGridCutlines);
      const gridLines = Array.isArray(sheetGridSource)
        ? sheetGridSource
        : Array.isArray(sheetGridSource?.allLines)
          ? sheetGridSource.allLines
          : null;

      const toolpathStart = [markInsetMm, markInsetMm];
      const toolpathOpts = TOOLPATH_PRESETS[toolpathPreset]?.options || TOOLPATH_PRESETS.banded.options;

      if (gridLines && gridLines.length > 0) {
        const lineOps = gridLines.map((ln) => ({
          commands: [
            { type: 'M', to: [ln.x1, ln.y1] },
            { type: 'L', to: [ln.x2, ln.y2] },
          ],
          closed: false,
          requires: [],
          line: true,
        }));
        const orderedLines = optimizeStickerCutLayer(lineOps, toolpathStart, toolpathOpts);
        for (const op of orderedLines) {
          const p0 = op.commands[0]?.to;
          const p1 = op.commands.at(-1)?.to;
          if (!p0 || !p1) continue;
          cutOps.push(
            `${fmt(p0[0] * MM_TO_PT)} ${fmt((sheet.heightMm - p0[1]) * MM_TO_PT)} m`,
            `${fmt(p1[0] * MM_TO_PT)} ${fmt((sheet.heightMm - p1[1]) * MM_TO_PT)} l`,
            'S'
          );
        }
      } else {
        const contourOps = [];
        for (const pl of sheet.placements || []) {
          const job = jobMap.get(pl.jobId);
          const cGeo = job?.productionGeometry?.cutTargetMm;
          if (!cGeo) continue;
          const cWorld = transformContourByRigidMatrixMm(cGeo, pl.rigidMatrixMm);
          if (!Array.isArray(cWorld?.beziersMm) || cWorld.beziersMm.length < 2) continue;
          const firstHole = contourOps.length;
          if (Array.isArray(cGeo.holesMm)) {
            for (const hole of cGeo.holesMm) {
              const hWorld = transformContourByRigidMatrixMm(hole, pl.rigidMatrixMm);
              if (Array.isArray(hWorld?.beziersMm) && hWorld.beziersMm.length >= 2) {
                contourOps.push({ commands: hWorld.beziersMm, closed: true, requires: [] });
              }
            }
          }
          const requires = Array.from({ length: contourOps.length - firstHole }, (_, i) => firstHole + i);
          contourOps.push({ commands: cWorld.beziersMm, closed: true, requires });
        }
        const orderedContours = optimizeStickerCutLayer(contourOps, toolpathStart, toolpathOpts);
        for (const op of orderedContours) {
          const pathStr = contourToPdfPathOps(op.commands, sheet.heightMm);
          if (pathStr) cutOps.push(pathStr, 'S');
        }
      }
      cutOps.push('Q', 'EMC');
      appendRawContentStream(aiDoc, page, cutOps.join('\n'));
    }

    // 4.5. Optional non-printing Vung In safe-zone guide layer (OFF by default in /D)
    if (hasVungIn && vungInName) {
      const polyOps = [
        `/OC /${tagByName[vungInName]} BDC`,
        'q',
        '0 1 0 0 K',
        '0.35 w',
        '[3 2] 0 d',
      ];
      for (let i = 0; i < safePolygonMm.length; i++) {
        const [px, py] = safePolygonMm[i];
        const op = i === 0 ? 'm' : 'l';
        polyOps.push(`${fmt(px * MM_TO_PT)} ${fmt((sheet.heightMm - py) * MM_TO_PT)} ${op}`);
      }
      polyOps.push('h', 'S', 'Q', 'EMC');
      appendRawContentStream(aiDoc, page, polyOps.join('\n'));
    }

    // 5. RegMark Layer (top-most 4 corner marks, Standard K100 or High-Contrast Red-on-Black)
    const resolvedColorMode =
      markColorMode ||
      imp.productionProfile?.markColorMode ||
      v1PlanState?.uiParams?.markColorMode ||
      MARK_COLOR_MODES.STANDARD_K100;
    const markBody = buildRegMarksStreamOps({
      sheetWidthMm: sheet.widthMm,
      sheetHeightMm: sheet.heightMm,
      markInsetMm,
      markSizeMm,
      pontType,
      strokeMm: markStrokeMm,
      orientationDots,
      orientationDotsCount: resolvedOrientationDotsCount,
      orientationDotStyle: resolvedOrientationDotStyle,
      layerScheme: resolvedLayerScheme,
      markColorMode: resolvedColorMode,
    });
    const regOps = [
      `/OC /${tagByName[regMarkName]} BDC`,
      markBody,
      'EMC',
    ].join('\n');
    appendRawContentStream(aiDoc, page, regOps);

    // 6. Optional Graphtec SA info 0 0 locked metadata layer
    if (includeSaInfo && saInfoName) {
      const saInfoOps = [
        `/OC /${tagByName[saInfoName]} BDC`,
        'q',
        'Q',
        'EMC',
      ].join('\n');
      appendRawContentStream(aiDoc, page, saInfoOps);
    }

    let fileName;
    if (resolvedExportMode === 'print_layered_pdf') {
      fileName = `File_In_${safeBase}_TRANG_${sIdx + 1}.pdf`;
    } else {
      const modePrefix =
        resolvedExportMode === 'cut_only'
          ? 'PrintKitV1_CutOnly'
          : resolvedExportMode === 'print_only'
            ? 'PrintKitV1_PrintOnly'
            : 'PrintKitV1_KhuonBe';
      fileName = `${modePrefix}_${safeBase}_TRANG_${sIdx + 1}.ai`;
    }

    const bytes = await aiDoc.save({ useObjectStreams: false });
    aiFiles.push({
      pageNumber: sIdx + 1,
      fileName,
      bytes,
      layers: layerNames,
      offLayers: offLayerNames,
      lockedLayers: lockedLayerNames,
      layerScheme: resolvedLayerScheme,
      exportMode: resolvedExportMode,
      hasSpotCutContour: Boolean(spotCsTag),
      hasVungInLayer: hasVungIn,
      orientationDotsCount: resolvedOrientationDotsCount,
      orientationDotStyle: resolvedOrientationDotStyle,
      placementCount: (sheet.placements || []).length,
    });
  }

  return aiFiles;
}

/**
 * SOP 1-Click Pair Exporter ("Xuất Cặp File Chuẩn Xưởng"):
 *   - `printFiles`: `.pdf` preserving layers with cut layer (`Khuon Be` / `khuôn bế`) & `Vung In` turned `/OFF`
 *   - `cutFiles`: `.ai` deleting artwork (`Noi dung` / `NỘI DUNG`) & `Vung In`, turning cut layer ON with Spot `CutContour`
 */
export async function exportSopPrintAndCutPair(opts = {}) {
  const layerScheme =
    opts.layerScheme === LAYER_SCHEMES.GRAPHTEC_VN ||
    opts.layerScheme === LAYER_SCHEMES.AVITECH_VN ||
    opts.layerScheme === LAYER_SCHEMES.KTS_VN
      ? opts.layerScheme
      : LAYER_SCHEMES.DEFAULT;

  const machineTag =
    layerScheme === LAYER_SCHEMES.GRAPHTEC_VN
      ? 'Graphtec'
      : layerScheme === LAYER_SCHEMES.AVITECH_VN
        ? 'Avitech'
        : 'KTS';

  const safeBase = (opts.baseFileName || 'tem')
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9_\-. ]+/g, '_');

  const resolvedOpts = {
    ...opts,
    layerScheme,
    pontType:
      opts.pontType ||
      (layerScheme === LAYER_SCHEMES.GRAPHTEC_VN ? 'graphtecType2' : 'graphtec'),
    markStrokeMm:
      opts.markStrokeMm ?? (layerScheme === LAYER_SCHEMES.AVITECH_VN ? 0.40 : 1.0),
    orientationDotsCount:
      opts.orientationDotsCount ?? (layerScheme === LAYER_SCHEMES.AVITECH_VN ? 2 : null),
    orientationDotStyle:
      opts.orientationDotStyle ?? (layerScheme === LAYER_SCHEMES.AVITECH_VN ? 'dash' : null),
  };

  const rawPrintFiles = await exportLayeredAiFiles({
    ...resolvedOpts,
    exportMode: 'print_layered_pdf',
    includeVungInLayer: layerScheme === LAYER_SCHEMES.GRAPHTEC_VN,
  });

  const rawCutFiles = await exportLayeredAiFiles({
    ...resolvedOpts,
    exportMode: 'cut_only',
    includeVungInLayer: false,
  });

  const printFiles = rawPrintFiles.map((f, idx) => {
    const p = f.pageNumber ?? idx + 1;
    return {
      ...f,
      fileName: `File_In_${machineTag}_${safeBase}_TRANG_${p}.pdf`,
    };
  });

  const cutFiles = rawCutFiles.map((f, idx) => {
    const p = f.pageNumber ?? idx + 1;
    return {
      ...f,
      fileName: `File_KhuonBe_${machineTag}_${safeBase}_TRANG_${p}.ai`,
    };
  });

  return {
    printFiles,
    cutFiles,
    layerScheme,
  };
}
