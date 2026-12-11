/**
 * PrintKit V1 — 1-Click Production Package Exporter (Additive, 0 Locked Files Modified)
 *
 * Exports unified, coordinate-locked production packages from ONE approved imposition plan:
 *  - CameraCut / CNC: PRINT.pdf (with RegMarks) + CUT.svg (1:1 mm) + CUT.dxf ($INSUNITS=4 mm)
 *    with device-profiled layer/group separation: RegMark, KissCut, ThruCut.
 *  - Adobe Illustrator: Layered PDF 1.5+ (OCG Layers + Spot Color CutContour / Thru-cut)
 *    using existing `layeredAiExporter.js`, accurately labeled as PDF-layered compatible
 *    (never falsely claiming native PGF .ai binary), plus optional `.jsx` opener script.
 *  - CorelDRAW: 1:1 mm SVG + flattened CMYK PDF without OCG dependency so Corel imports
 *    cleanly without dropping hidden layers.
 *  - Workshop SOP: Existing `exportSopPrintAndCutPair` (Graphtec / Avitech).
 *
 * All files in a single package share the exact sheet size, origin, sticker coordinates,
 * registration marks, duplex transforms, and approved plan revision.
 */

import { PDFDocument } from 'pdf-lib';
import { buildStoreZip } from './rasterSheetExporter.js';
import { exportV1StickerBatchBundle } from './stickerTabV1Adapter.js';
import { exportLayeredAiFiles, exportSopPrintAndCutPair } from './layeredAiExporter.js';
import { buildExactEllipseContourMm, buildExactRoundedRectContourMm } from './stickerPipeline/canonicalShapeFitter.js';
import { optimizeStickerCutLayerWithStats, TOOLPATH_PRESETS } from './stickerCutToolpath.js';
import {
  STICKER_DUPLEX_MODES,
  KNIFE_ROLES,
  DUPLEX_MIRROR_AXES,
  buildDuplexThroughCutStickerPdf,
} from './duplexStickerExtension.js';

export const PRODUCTION_TARGETS = Object.freeze({
  CAMERACUT: 'cameracut',
  ILLUSTRATOR: 'illustrator',
  CORELDRAW: 'coreldraw',
  WORKSHOP_SOP: 'workshop_sop',
});

export const PRODUCTION_TARGET_META = Object.freeze([
  Object.freeze({
    id: PRODUCTION_TARGETS.CAMERACUT,
    label: 'CameraCut / CNC',
    shortLabel: 'CameraCut / CNC',
    description: 'PDF in có boong + SVG/DXF chuẩn mm tách lớp RegMark, KissCut, ThruCut',
    formats: Object.freeze(['PDF', 'SVG', 'DXF']),
  }),
  Object.freeze({
    id: PRODUCTION_TARGETS.ILLUSTRATOR,
    label: 'Adobe Illustrator (PDF phân lớp)',
    shortLabel: 'Illustrator',
    description: 'PDF 1.5+ phân lớp OCG + Spot Color (tương thích mở trên AI; tùy chọn script .jsx)',
    formats: Object.freeze(['PDF phân lớp', 'JSX (tùy chọn)']),
  }),
  Object.freeze({
    id: PRODUCTION_TARGETS.CORELDRAW,
    label: 'CorelDRAW (SVG mm + PDF phẳng)',
    shortLabel: 'CorelDRAW',
    description: 'SVG chuẩn 1:1 mm + PDF phẳng không phụ thuộc OCG, nhập chuẩn vào CorelDRAW',
    formats: Object.freeze(['SVG', 'PDF']),
  }),
  Object.freeze({
    id: PRODUCTION_TARGETS.WORKSHOP_SOP,
    label: 'Chuẩn Xưởng (Graphtec / Avitech)',
    shortLabel: 'Chuẩn Xưởng',
    description: 'Cặp File In (.pdf giữ layer) + Khuôn Bế (.ai tương thích PDF OCG)',
    formats: Object.freeze(['PDF', 'AI (PDF-OCG)']),
  }),
]);

export const CAMERACUT_DEVICE_PROFILES = Object.freeze({
  cameracut_standard: Object.freeze({
    id: 'cameracut_standard',
    label: 'CameraCut / CNC chuẩn (RegMark · KissCut · ThruCut)',
    regMarkLayer: 'RegMark',
    kissCutLayer: 'KissCut',
    thruCutLayer: 'ThruCut',
    kissSpotName: 'CutContour',
    thruSpotName: 'Thru-cut',
    pontType: 'circle5mm',
    markSizeMm: 5,
    markInsetMm: 10,
    dxfUnits: 4, // AutoCAD Millimeters ($INSUNITS = 4)
    svgUnits: 'mm',
    originNote: 'SVG: Top-Left (0,0) Y-down mm · DXF: Bottom-Left (0,0) Y-up mm',
  }),
  graphtec_arms: Object.freeze({
    id: 'graphtec_arms',
    label: 'Graphtec ARMS (SA regmark · Khuon Be · ThruCut)',
    regMarkLayer: 'SA regmark',
    kissCutLayer: 'KissCut',
    thruCutLayer: 'ThruCut',
    kissSpotName: 'CutContour',
    thruSpotName: 'PerfCutContour',
    pontType: 'graphtecType2',
    markSizeMm: 10,
    markInsetMm: 10,
    dxfUnits: 4,
    svgUnits: 'mm',
    originNote: 'SVG: Top-Left (0,0) Y-down mm · DXF: Bottom-Left (0,0) Y-up mm',
  }),
  avitech_camera: Object.freeze({
    id: 'avitech_camera',
    label: 'Avitech Camera (Bon · KissCut · ThruCut)',
    regMarkLayer: 'Bon',
    kissCutLayer: 'KissCut',
    thruCutLayer: 'ThruCut',
    kissSpotName: 'CutContour',
    thruSpotName: 'Thru-cut',
    pontType: 'graphtec',
    markSizeMm: 5,
    markInsetMm: 8,
    dxfUnits: 4,
    svgUnits: 'mm',
    originNote: 'SVG: Top-Left (0,0) Y-down mm · DXF: Bottom-Left (0,0) Y-up mm',
  }),
});

function sanitizeStem(raw) {
  return (
    String(raw || 'printkit_job')
      .replace(/\.[^.]+$/, '')
      .replace(/[^a-zA-Z0-9_\-.]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'printkit_job'
  );
}

function fmt4(v) {
  return Number.isFinite(v) ? Number(v).toFixed(4) : '0.0000';
}

const UNIT_CIRCLE_CUT_COMMANDS = buildExactEllipseContourMm(0, 0, 1).beziersMm;

function beziersToSvgD(beziersMm, closed = true) {
  if (!Array.isArray(beziersMm) || beziersMm.length < 2) return '';
  const parts = [];
  for (const cmd of beziersMm) {
    if (cmd.type === 'M' && cmd.to) {
      parts.push(`M ${fmt4(cmd.to[0])} ${fmt4(cmd.to[1])}`);
    } else if (cmd.type === 'L' && cmd.to) {
      parts.push(`L ${fmt4(cmd.to[0])} ${fmt4(cmd.to[1])}`);
    } else if (cmd.type === 'C' && cmd.c1 && cmd.c2 && cmd.to) {
      parts.push(
        `C ${fmt4(cmd.c1[0])} ${fmt4(cmd.c1[1])}, ${fmt4(cmd.c2[0])} ${fmt4(cmd.c2[1])}, ${fmt4(cmd.to[0])} ${fmt4(cmd.to[1])}`
      );
    }
  }
  if (closed) parts.push('Z');
  return parts.join(' ');
}

function sampleBeziersToPolylineMm(beziersMm, samplesPerCurve = 12) {
  if (!Array.isArray(beziersMm) || beziersMm.length < 2) return [];
  const pts = [];
  let cur = [0, 0];
  for (const cmd of beziersMm) {
    if (cmd.type === 'M' && cmd.to) {
      cur = [Number(cmd.to[0]) || 0, Number(cmd.to[1]) || 0];
      pts.push(cur);
    } else if (cmd.type === 'L' && cmd.to) {
      cur = [Number(cmd.to[0]) || 0, Number(cmd.to[1]) || 0];
      pts.push(cur);
    } else if (cmd.type === 'C' && cmd.c1 && cmd.c2 && cmd.to) {
      const [x0, y0] = cur;
      const [x1, y1] = cmd.c1;
      const [x2, y2] = cmd.c2;
      const [x3, y3] = cmd.to;
      for (let s = 1; s <= samplesPerCurve; s++) {
        const t = s / samplesPerCurve;
        const u = 1 - t;
        const x = u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3;
        const y = u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3;
        pts.push([x, y]);
      }
      cur = [x3, y3];
    }
  }
  return pts;
}

/**
 * Resolve each cut path on a preview sheet into KissCut and/or ThruCut layers based on `knifeRole`.
 */
function classifySheetCutPaths(sheet, knifeRole = KNIFE_ROLES.KISS_CUT) {
  const cutPaths = Array.isArray(sheet?.stickerCutPaths) ? sheet.stickerCutPaths : [];
  const kissCutPaths = [];
  const thruCutPaths = [];

  for (let i = 0; i < cutPaths.length; i++) {
    const cp = normalizeSheetCutPath(cutPaths[i]);
    if (!cp) continue;
    const explicitRole = cp.knifeRole || null;
    if (explicitRole === KNIFE_ROLES.THRU_CUT || knifeRole === KNIFE_ROLES.THRU_CUT) {
      thruCutPaths.push(cp);
    } else if (knifeRole === KNIFE_ROLES.BOTH) {
      // In combined mode: outer contour is KissCut + optional outer bleed/sheet or hole separation
      kissCutPaths.push(cp);
      const bp = sheet?.stickerBleedPaths?.[i];
      if (bp?.beziersMm) {
        thruCutPaths.push({ ...bp, closed: true });
      }
    } else {
      kissCutPaths.push(cp);
    }
  }

  return { kissCutPaths, thruCutPaths };
}

function normalizeSheetCutPath(path) {
  if (!path || path.kind === 'line' || Array.isArray(path.beziersMm)) return path;
  if (path.kind === 'poly' && path.pts?.length >= 2) {
    return {
      ...path,
      beziersMm: path.pts.map((to, index) => ({ type: index === 0 ? 'M' : 'L', to })),
      closed: Boolean(path.closed),
    };
  }
  if (path.kind === 'rect' && path.w > 0 && path.h > 0) {
    const { x, y, w, h, r } = path;
    // The fitter assumes at least 1 mm. Scale small shapes up first so their export stays 1:1.
    const scale = Math.max(1, 1 / w, 1 / h);
    const contour = buildExactRoundedRectContourMm(w * scale / 2, h * scale / 2, w * scale, h * scale, (r || 0) * scale);
    return { ...path, closed: true, beziersMm: mapCutCommands(contour.beziersMm, ([px, py]) => [x + px / scale, y + py / scale]) };
  }
  if (path.kind === 'ellipse' && path.rx > 0 && path.ry > 0) {
    const { cx, cy, rx, ry } = path;
    return { ...path, closed: true, beziersMm: mapCutCommands(UNIT_CIRCLE_CUT_COMMANDS, ([x, y]) => [cx + x * rx, cy + y * ry]) };
  }
  return path;
}

function mapCutCommands(commands, mapPoint) {
  return commands.map((cmd) => cmd.type === 'C'
    ? { type: 'C', to: mapPoint(cmd.to), c1: mapPoint(cmd.c1), c2: mapPoint(cmd.c2) }
    : { type: cmd.type, to: mapPoint(cmd.to) }
  );
}

export function getSheetCutSvgPaths(sheet, knifeRole, preset = 'banded') {
  return getSheetCutToolpath(sheet, knifeRole, preset).layers.flatMap(({ role, color, paths }) =>
    paths.map(({ commands, closed }) => ({ role, color, d: beziersToSvgD(commands, closed) }))
  );
}

export function getSheetCutSvgPathsWithStats(sheet, knifeRole, preset = 'banded') {
  const tp = getSheetCutToolpath(sheet, knifeRole, preset);
  const paths = tp.layers.flatMap(({ role, color, paths: layerPaths }) =>
    layerPaths.map(({ commands, closed }) => ({ role, color, d: beziersToSvgD(commands, closed) }))
  );
  return { paths, stats: tp.stats, preset: tp.preset };
}

const cutToolpathCache = new WeakMap();

export function getSheetCutToolpath(sheet, knifeRole = KNIFE_ROLES.KISS_CUT, preset = 'banded') {
  const presetKey = TOOLPATH_PRESETS[preset] ? preset : 'banded';
  const cacheKey = `${knifeRole}:${presetKey}`;
  const cached = sheet && cutToolpathCache.get(sheet);
  if (cached?.has(cacheKey)) return cached.get(cacheKey);

  const presetOpts = TOOLPATH_PRESETS[presetKey]?.options || {};
  const { kissCutPaths, thruCutPaths } = classifySheetCutPaths(sheet, knifeRole);
  const mark = sheet?.pontMarks?.find(({ cx, cy }) => Number.isFinite(cx) && Number.isFinite(cy));
  const origin = mark ? [mark.cx, mark.cy] : [0, 0];
  let position = origin;
  const agg = {
    travelSeconds: 0,
    baselineTravelSeconds: 0,
    travelMm: 0,
    baselineTravelMm: 0,
    backFeedMm: 0,
    baselineBackFeedMm: 0,
    lifts: 0,
    savedPercent: 0,
  };
  const layers = [
    [KNIFE_ROLES.KISS_CUT, '#e11d48', kissCutPaths],
    [KNIFE_ROLES.THRU_CUT, '#0284c7', thruCutPaths],
  ].map(([role, color, contours]) => {
    const operations = [];
    for (const contour of contours) {
      if (contour.kind === 'line') {
        appendCutSubpaths(operations, [
          { type: 'M', to: [contour.x1, contour.y1] },
          { type: 'L', to: [contour.x2, contour.y2] },
        ], false, [], true);
      } else if (Array.isArray(contour.beziersMm) && contour.beziersMm.length >= 2) {
        const firstHole = operations.length;
        for (const hole of contour.holesMm || []) {
          appendCutSubpaths(operations, normalizeSheetCutPath(
            Array.isArray(hole) ? { kind: 'poly', pts: hole, beziersMm: hole.beziersMm, closed: true } : hole
          )?.beziersMm, true);
        }
        const requires = Array.from({ length: operations.length - firstHole }, (_, i) => firstHole + i);
        appendCutSubpaths(operations, contour.beziersMm, contour.closed !== false, requires);
      }
    }
    const opt = optimizeStickerCutLayerWithStats(operations, position, presetOpts);
    const paths = opt.paths;
    agg.travelSeconds += opt.travelSeconds;
    agg.baselineTravelSeconds += opt.baselineTravelSeconds;
    agg.travelMm += opt.travelMm;
    agg.baselineTravelMm += opt.baselineTravelMm;
    agg.backFeedMm += opt.backFeedMm;
    agg.baselineBackFeedMm += opt.baselineBackFeedMm;
    agg.lifts += opt.lifts;
    const last = paths.at(-1);
    if (last) position = (last.closed ? last.commands[0] : last.commands.at(-1)).to;
    return { role, color, paths };
  });
  agg.savedPercent =
    agg.baselineTravelSeconds > 1e-9
      ? Math.max(0, ((agg.baselineTravelSeconds - agg.travelSeconds) / agg.baselineTravelSeconds) * 100)
      : 0;
  const result = {
    origin,
    preset: presetKey,
    layers,
    stats: agg,
    kissCount: kissCutPaths.length,
    thruCount: thruCutPaths.length,
  };
  if (sheet) {
    const cache = cached || new Map();
    cache.set(cacheKey, result);
    if (!cached) cutToolpathCache.set(sheet, cache);
  }
  return result;
}

function appendCutSubpaths(operations, commands, closed, requires = [], line = false) {
  let subpath = [];
  for (const cmd of commands || []) {
    if (cmd.type === 'M') {
      if (subpath.length >= 2) operations.push({ commands: subpath, closed: false, requires, line });
      subpath = [cmd];
    } else if (subpath.length && cmd.type === 'Z') {
      if (subpath.length >= 2) operations.push({ commands: subpath, closed: true, requires, line });
      subpath = [];
    } else if (subpath.length && (cmd.type === 'L' || cmd.type === 'C')) {
      subpath.push(cmd);
    }
  }
  if (subpath.length >= 2) operations.push({ commands: subpath, closed, requires, line });
}

/**
 * Build a 1:1 millimeter SVG cut file with exact separated groups (`RegMark`, `KissCut`, `ThruCut`).
 * Compatible with CameraCut, CorelDRAW, Illustrator, LightBurn, SignMaster, and Cutting Master.
 */
export function buildSheetCutSvgMm(
  sheet,
  {
    deviceProfile = CAMERACUT_DEVICE_PROFILES.cameracut_standard,
    knifeRole = KNIFE_ROLES.KISS_CUT,
    toolpathPreset = 'banded',
  } = {}
) {
  const W = Number(sheet?.widthMm || sheet?.sheetWidthMm) || 330;
  const H = Number(sheet?.heightMm || sheet?.sheetHeightMm) || 390;
  const regLayer = deviceProfile.regMarkLayer || 'RegMark';
  const kissLayer = deviceProfile.kissCutLayer || 'KissCut';
  const thruLayer = deviceProfile.thruCutLayer || 'ThruCut';
  const { layers: cutLayers, kissCount, thruCount } = getSheetCutToolpath(sheet, knifeRole, toolpathPreset);

  const lines = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmt4(W)}mm" height="${fmt4(H)}mm" viewBox="0 0 ${fmt4(W)} ${fmt4(H)}">`,
    `  <!-- PrintKit V1 1:1 mm Vector Cut · Origin: Top-Left (0,0) Y-down · Profile: ${deviceProfile.id} -->`,
  ];

  // 1. RegMark group
  lines.push(`  <g id="${regLayer}" data-layer="${regLayer}" fill="#000000" stroke="#000000" stroke-width="0.4">`);
  for (const pm of sheet?.pontMarks || []) {
    const cx = Number(pm.cx) || 0;
    const cy = Number(pm.cy) || 0;
    const size = Number(pm.size) || 5;
    if (pm.type === 'circle5mm' || pm.type === 'circleHollow') {
      lines.push(
        `    <circle cx="${fmt4(cx)}" cy="${fmt4(cy)}" r="${fmt4(size / 2)}" fill="${pm.type === 'circle5mm' ? '#000000' : 'none'}" stroke="${pm.type === 'circleHollow' ? '#000000' : 'none'}" />`
      );
    } else if (pm.type === 'square') {
      lines.push(
        `    <rect x="${fmt4(cx - size / 2)}" y="${fmt4(cy - size / 2)}" width="${fmt4(size)}" height="${fmt4(size)}" fill="#000000" stroke="none" />`
      );
    } else if (pm.type === 'graphtec' || pm.type === 'graphtecType2') {
      const isType2 = pm.type === 'graphtecType2';
      const arm = Math.max(5, Math.min(20, size >= 5 ? size : size * 1.8));
      const sx = (String(pm.corner || '').includes('L') ? 1 : -1) * (isType2 ? -1 : 1);
      const sy = (String(pm.corner || '').includes('T') ? 1 : -1) * (isType2 ? -1 : 1);
      lines.push(
        `    <path d="M ${fmt4(cx + sx * arm)} ${fmt4(cy)} L ${fmt4(cx)} ${fmt4(cy)} L ${fmt4(cx)} ${fmt4(cy + sy * arm)}" fill="none" stroke="#000000" stroke-width="0.6" />`
      );
    }
  }
  lines.push(`  </g>`);

  const emitCutGroup = (groupId, { color, paths }) => {
    lines.push(`  <g id="${groupId}" data-layer="${groupId}" fill="none" stroke="${color}" stroke-width="0.2">`);
    for (const { commands, closed, line } of paths) {
      if (line) {
        const [x1, y1, x2, y2] = commands.flatMap((cmd) => cmd.to.map(fmt4));
        lines.push(`    <line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" />`);
      } else {
        lines.push(`    <path d="${beziersToSvgD(commands, closed)}" />`);
      }
    }
    lines.push(`  </g>`);
  };

  emitCutGroup(kissLayer, cutLayers[0]);
  emitCutGroup(thruLayer, cutLayers[1]);

  lines.push(`</svg>`);
  const svgText = `${lines.join('\n')}\n`;
  return {
    svgText,
    bytes: new TextEncoder().encode(svgText),
    widthMm: W,
    heightMm: H,
    kissCount,
    thruCount,
    regMarkCount: (sheet?.pontMarks || []).length,
    layers: [regLayer, kissLayer, thruLayer],
  };
}

/**
 * Build a 1:1 millimeter AutoCAD R2000 DXF (`$INSUNITS = 4`, origin Bottom-Left Y-up)
 * with explicit TABLE LAYER definitions for `RegMark`, `KissCut`, and `ThruCut`.
 */
export function buildSheetCutDxfMm(
  sheet,
  {
    deviceProfile = CAMERACUT_DEVICE_PROFILES.cameracut_standard,
    knifeRole = KNIFE_ROLES.KISS_CUT,
    toolpathPreset = 'banded',
  } = {}
) {
  const W = Number(sheet?.widthMm || sheet?.sheetWidthMm) || 330;
  const H = Number(sheet?.heightMm || sheet?.sheetHeightMm) || 390;
  const regLayer = deviceProfile.regMarkLayer || 'RegMark';
  const kissLayer = deviceProfile.kissCutLayer || 'KissCut';
  const thruLayer = deviceProfile.thruCutLayer || 'ThruCut';
  const { layers: cutLayers, kissCount, thruCount } = getSheetCutToolpath(sheet, knifeRole, toolpathPreset);

  const out = [
    '0', 'SECTION',
    '2', 'HEADER',
    '9', '$ACADVER', '1', 'AC1015',
    '9', '$INSUNITS', '70', '4',
    '9', '$EXTMIN', '10', '0.0000', '20', '0.0000', '30', '0.0000',
    '9', '$EXTMAX', '10', fmt4(W), '20', fmt4(H), '30', '0.0000',
    '0', 'ENDSEC',
    '0', 'SECTION',
    '2', 'TABLES',
    '0', 'TABLE', '2', 'LAYER', '70', '3',
    '0', 'LAYER', '2', regLayer, '70', '0', '62', '7', '6', 'CONTINUOUS',
    '0', 'LAYER', '2', kissLayer, '70', '0', '62', '6', '6', 'CONTINUOUS',
    '0', 'LAYER', '2', thruLayer, '70', '0', '62', '5', '6', 'CONTINUOUS',
    '0', 'ENDTAB',
    '0', 'ENDSEC',
    '0', 'SECTION',
    '2', 'ENTITIES',
  ];

  const pushPolyline = (layerName, pts, closed = true) => {
    if (!Array.isArray(pts) || pts.length < 2) return;
    out.push('0', 'LWPOLYLINE', '8', layerName, '90', String(pts.length), '70', closed ? '1' : '0');
    for (const [x, y] of pts) {
      out.push('10', fmt4(x), '20', fmt4(H - y)); // Convert top-down mm -> DXF Bottom-Left Y-up mm
    }
  };

  // 1. Registration marks
  for (const pm of sheet?.pontMarks || []) {
    const cx = Number(pm.cx) || 0;
    const cy = Number(pm.cy) || 0;
    const size = Number(pm.size) || 5;
    if (pm.type === 'circle5mm' || pm.type === 'circleHollow') {
      out.push('0', 'CIRCLE', '8', regLayer, '10', fmt4(cx), '20', fmt4(H - cy), '40', fmt4(size / 2));
    } else if (pm.type === 'square') {
      const r = size / 2;
      pushPolyline(regLayer, [[cx - r, cy - r], [cx + r, cy - r], [cx + r, cy + r], [cx - r, cy + r]], true);
    } else if (pm.type === 'graphtec' || pm.type === 'graphtecType2') {
      const isType2 = pm.type === 'graphtecType2';
      const arm = Math.max(5, Math.min(20, size >= 5 ? size : size * 1.8));
      const sx = (String(pm.corner || '').includes('L') ? 1 : -1) * (isType2 ? -1 : 1);
      const sy = (String(pm.corner || '').includes('T') ? 1 : -1) * (isType2 ? -1 : 1);
      pushPolyline(regLayer, [[cx + sx * arm, cy], [cx, cy], [cx, cy + sy * arm]], false);
    }
  }

  const emitPaths = (layerName, { paths }) => {
    for (const { commands, closed } of paths) {
      pushPolyline(layerName, sampleBeziersToPolylineMm(commands), closed);
    }
  };

  emitPaths(kissLayer, cutLayers[0]);
  emitPaths(thruLayer, cutLayers[1]);

  out.push('0', 'ENDSEC', '0', 'EOF');
  const dxfText = `${out.join('\n')}\n`;
  return {
    dxfText,
    bytes: new TextEncoder().encode(dxfText),
    widthMm: W,
    heightMm: H,
    kissCount,
    thruCount,
    regMarkCount: (sheet?.pontMarks || []).length,
    layers: [regLayer, kissLayer, thruLayer],
  };
}

/**
 * Optional Adobe Illustrator ExtendScript (.jsx) opener helper (advanced option).
 */
export function buildIllustratorOpenerJsx({ layeredFileNames = [] } = {}) {
  const namesJson = JSON.stringify(layeredFileNames);
  const script = [
    '// PrintKit V1 — Optional Adobe Illustrator Helper Script (.jsx)',
    '// Run via File > Scripts > Other Script... after extracting the production package.',
    '(function () {',
    '  var folder = File($.fileName).parent;',
    `  var targetFiles = ${namesJson};`,
    '  for (var i = 0; i < targetFiles.length; i++) {',
    '    var f = new File(folder.fsName + "/" + targetFiles[i]);',
    '    if (f.exists) { app.open(f); }',
    '  }',
    '})();',
    '',
  ].join('\n');
  return {
    fileName: 'Mo_Nhanh_Illustrator.jsx',
    script,
    bytes: new TextEncoder().encode(script),
  };
}

/**
 * Preview the exact manifest of files that will be included in the production package
 * BEFORE the operator clicks "Xuất gói sản xuất".
 */
export function buildPackageManifestPreview({
  targetId = PRODUCTION_TARGETS.CAMERACUT,
  baseName = 'tem',
  sheetCount = 1,
  duplexMode = STICKER_DUPLEX_MODES.SIMPLEX,
  knifeRole = KNIFE_ROLES.KISS_CUT,
  includeDxf = true,
  includeSvg = true,
  includeIllustratorJsx = false,
  deviceProfile = CAMERACUT_DEVICE_PROFILES.cameracut_standard,
} = {}) {
  const stem = sanitizeStem(baseName);
  const nSheets = Math.max(1, Number(sheetCount) || 1);
  const isDuplex = duplexMode !== STICKER_DUPLEX_MODES.SIMPLEX;
  const sideTag = isDuplex ? '_2Mat' : '';
  const knifeTag =
    knifeRole === KNIFE_ROLES.THRU_CUT
      ? 'ThruCut (Bế rớt)'
      : knifeRole === KNIFE_ROLES.BOTH
        ? 'KissCut + ThruCut'
        : 'KissCut (CutContour)';

  const entries = [];
  if (targetId === PRODUCTION_TARGETS.CAMERACUT) {
    entries.push({
      fileName: `PRINT_${stem}${sideTag}.pdf`,
      format: 'PDF',
      roleVi: isDuplex ? 'File In 2 mặt + Boong' : 'File In + Boong',
      detailVi: `${nSheets} khuôn · ${isDuplex ? `${nSheets * 2} trang (Trước/Sau)` : `${nSheets} trang`}`,
    });
    for (let s = 1; s <= nSheets; s++) {
      const suffix = nSheets > 1 ? `_T${s}` : '';
      if (includeSvg) {
        entries.push({
          fileName: `CUT_CameraCut_${stem}${suffix}.svg`,
          format: 'SVG 1:1 mm',
          roleVi: `Khuôn cắt SVG (${knifeTag})`,
          detailVi: `Nhóm: ${deviceProfile.regMarkLayer}, ${deviceProfile.kissCutLayer}, ${deviceProfile.thruCutLayer}`,
        });
      }
      if (includeDxf) {
        entries.push({
          fileName: `CUT_CameraCut_${stem}${suffix}.dxf`,
          format: 'DXF R2000 (mm)',
          roleVi: `Khuôn cắt CNC DXF (${knifeTag})`,
          detailVi: `$INSUNITS=4 mm · Layer: ${deviceProfile.regMarkLayer}, ${deviceProfile.kissCutLayer}, ${deviceProfile.thruCutLayer}`,
        });
      }
    }
  } else if (targetId === PRODUCTION_TARGETS.ILLUSTRATOR) {
    for (let s = 1; s <= nSheets; s++) {
      const suffix = nSheets > 1 ? `_T${s}` : '';
      entries.push({
        fileName: `PrintKit_Illustrator_Layered_${stem}${sideTag}${suffix}.pdf`,
        format: 'PDF 1.5+ OCG (Tương thích AI)',
        roleVi: 'PDF phân lớp + Spot Color',
        detailVi: `Không phải AI binary native · Giữ lớp OCG + Spot ${knifeTag}`,
      });
    }
    if (includeIllustratorJsx) {
      entries.push({
        fileName: 'Mo_Nhanh_Illustrator.jsx',
        format: 'JSX Script',
        roleVi: 'Script mở nhanh trong Illustrator',
        detailVi: 'Mở toàn bộ file PDF phân lớp trong cùng thư mục gói',
      });
    }
  } else if (targetId === PRODUCTION_TARGETS.CORELDRAW) {
    entries.push({
      fileName: `PRINT_Corel_${stem}${sideTag}.pdf`,
      format: 'PDF phẳng (không OCG)',
      roleVi: isDuplex ? 'File In 2 mặt tương thích CorelDRAW' : 'File In tương thích CorelDRAW',
      detailVi: 'Không phụ thuộc Optional Content Groups (OCG)',
    });
    for (let s = 1; s <= nSheets; s++) {
      const suffix = nSheets > 1 ? `_T${s}` : '';
      entries.push({
        fileName: `CUT_Corel_${stem}${suffix}.svg`,
        format: 'SVG 1:1 mm',
        roleVi: `Đường cắt CorelDRAW (${knifeTag})`,
        detailVi: 'Đúng kích thước mm, nhóm RegMark / KissCut / ThruCut',
      });
    }
  } else {
    for (let s = 1; s <= nSheets; s++) {
      const suffix = nSheets > 1 ? `_TRANG_${s}` : '';
      entries.push({
        fileName: `File_In_${stem}${sideTag}${suffix}.pdf`,
        format: 'PDF giữ layer',
        roleVi: 'File In chuẩn xưởng (tắt Khuon Be)',
        detailVi: 'Theo hồ sơ Graphtec / Avitech',
      });
      entries.push({
        fileName: `File_KhuonBe_${stem}${suffix}.ai`,
        format: 'AI (PDF-OCG)',
        roleVi: 'File Khuôn Bế chuẩn xưởng',
        detailVi: 'Chỉ giữ Boong + Đường bế Spot Color',
      });
    }
  }

  return {
    targetId,
    zipFileName: `Goi_SanXuat_${targetId}_${stem}${sideTag}.zip`,
    entries,
    sheetCount: nSheets,
    isDuplex,
    knifeRole,
  };
}

/**
 * Strip /OCProperties from a PDF so CorelDRAW imports all visible artwork + marks
 * cleanly without depending on PDF 1.5 Optional Content Groups.
 */
async function ensureCorelFlatPdf(pdfBytes) {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  return await doc.save({ useObjectStreams: false });
}

/**
 * Export a complete, coordinate-consistent 1-click Production Package (ZIP + individual files).
 */
export async function exportProductionPackage({
  targetId = PRODUCTION_TARGETS.CAMERACUT,
  v1PlanState,
  baseName = 'tem',
  duplexConfig = {},
  knifeRole = KNIFE_ROLES.KISS_CUT,
  toolpathPreset = 'banded',
  deviceProfile = CAMERACUT_DEVICE_PROFILES.cameracut_standard,
  pontType = 'graphtec',
  markColorMode = 'standard_k100',
  layerScheme = 'graphtec_vn',
  markStrokeMm = null,
  orientationDots = false,
  orientationDotsCount = 0,
  safePolygonMm = null,
  straightGridCutlines = null,
  cameraCutSheets = null,
  includeDxf = true,
  includeSvg = true,
  includeIllustratorJsx = false,
} = {}) {
  if (!v1PlanState?.supported || !v1PlanState?.checkpoint) {
    throw new Error('Kế hoạch bình tem V1 chưa đồng bộ hoặc chưa hợp lệ — không thể xuất gói sản xuất.');
  }

  const stem = sanitizeStem(baseName);
  const duplexMode = duplexConfig?.duplexMode || STICKER_DUPLEX_MODES.SIMPLEX;
  const isDuplex = duplexMode !== STICKER_DUPLEX_MODES.SIMPLEX;
  const sideTag = isDuplex ? '_2Mat' : '';

  const bundle = await exportV1StickerBatchBundle({
    v1PlanState,
    baseName: stem,
    verifyEachCutPage: true,
    includeLayeredAi: false,
    markColorMode,
    straightGridCutlines,
  });

  let printPdfBytes = bundle.printPdfBytes;
  if (isDuplex && printPdfBytes) {
    const duplexRes = await buildDuplexThroughCutStickerPdf({
      frontPdfBytes: printPdfBytes,
      v1PlanState,
      duplexMode,
      backSourceBytes: duplexConfig.backSourceBytes || null,
      backSourceMime: duplexConfig.backSourceMime || 'image/png',
      backPageIndex: duplexConfig.backPageIndex || 0,
      mirrorAxis: duplexConfig.mirrorAxis || DUPLEX_MIRROR_AXES.HORIZONTAL,
      mirrorArtwork: Boolean(duplexConfig.mirrorArtwork),
      backOffsetXmm: Number(duplexConfig.backOffsetXmm) || 0,
      backOffsetYmm: Number(duplexConfig.backOffsetYmm) || 0,
      pontType,
    });
    printPdfBytes = duplexRes.pdfBytes;
  }

  const previewSheets = v1PlanState.previewPlan?.sheets || [];
  const files = [];

  if (targetId === PRODUCTION_TARGETS.CAMERACUT) {
    files.push({
      fileName: `PRINT_${stem}${sideTag}.pdf`,
      mimeType: 'application/pdf',
      bytes: printPdfBytes,
    });
    for (let sIdx = 0; sIdx < previewSheets.length; sIdx++) {
      const sh = cameraCutSheets?.[sIdx] || previewSheets[sIdx];
      const suffix = previewSheets.length > 1 ? `_T${sIdx + 1}` : '';
      if (includeSvg) {
        const svgRes = buildSheetCutSvgMm(sh, { deviceProfile, knifeRole, toolpathPreset });
        files.push({
          fileName: `CUT_CameraCut_${stem}${suffix}.svg`,
          mimeType: 'image/svg+xml',
          bytes: svgRes.bytes,
          meta: { widthMm: svgRes.widthMm, heightMm: svgRes.heightMm, layers: svgRes.layers },
        });
      }
      if (includeDxf) {
        const dxfRes = buildSheetCutDxfMm(sh, { deviceProfile, knifeRole, toolpathPreset });
        files.push({
          fileName: `CUT_CameraCut_${stem}${suffix}.dxf`,
          mimeType: 'application/dxf',
          bytes: dxfRes.bytes,
          meta: { widthMm: dxfRes.widthMm, heightMm: dxfRes.heightMm, layers: dxfRes.layers },
        });
      }
    }
  } else if (targetId === PRODUCTION_TARGETS.ILLUSTRATOR) {
    const spotName =
      knifeRole === KNIFE_ROLES.THRU_CUT
        ? deviceProfile.thruSpotName || 'Thru-cut'
        : deviceProfile.kissSpotName || 'CutContour';
    const layered = await exportLayeredAiFiles({
      v1PlanState,
      printPdfBytes,
      pontType,
      requireSpotCutContour: true,
      spotColorName: spotName,
      baseFileName: stem,
      markColorMode,
      markStrokeMm,
      strokeMm: markStrokeMm,
      orientationDots,
      orientationDotsCount,
      exportMode: 'full',
      safePolygonMm,
      straightGridCutlines,
      toolpathPreset,
    });
    const layeredNames = [];
    for (let i = 0; i < layered.length; i++) {
      const lf = layered[i];
      const suffix = layered.length > 1 ? `_T${i + 1}` : '';
      const fname = `PrintKit_Illustrator_Layered_${stem}${sideTag}${suffix}.pdf`;
      layeredNames.push(fname);
      files.push({
        fileName: fname,
        mimeType: 'application/pdf',
        bytes: lf.bytes,
        meta: { layers: lf.layers, hasSpotCutContour: lf.hasSpotCutContour, formatNote: 'PDF 1.5+ OCG (AI-compatible, non-native PGF)' },
      });
    }
    if (includeIllustratorJsx) {
      const jsx = buildIllustratorOpenerJsx({ layeredFileNames: layeredNames });
      files.push({
        fileName: jsx.fileName,
        mimeType: 'application/javascript',
        bytes: jsx.bytes,
      });
    }
  } else if (targetId === PRODUCTION_TARGETS.CORELDRAW) {
    const flatPrintBytes = await ensureCorelFlatPdf(printPdfBytes);
    files.push({
      fileName: `PRINT_Corel_${stem}${sideTag}.pdf`,
      mimeType: 'application/pdf',
      bytes: flatPrintBytes,
      meta: { ocgFree: true },
    });
    for (let sIdx = 0; sIdx < previewSheets.length; sIdx++) {
      const sh = previewSheets[sIdx];
      const suffix = previewSheets.length > 1 ? `_T${sIdx + 1}` : '';
      const svgRes = buildSheetCutSvgMm(sh, { deviceProfile, knifeRole, toolpathPreset });
      files.push({
        fileName: `CUT_Corel_${stem}${suffix}.svg`,
        mimeType: 'image/svg+xml',
        bytes: svgRes.bytes,
        meta: { widthMm: svgRes.widthMm, heightMm: svgRes.heightMm, layers: svgRes.layers },
      });
    }
  } else {
    const pairRes = await exportSopPrintAndCutPair({
      v1PlanState,
      printPdfBytes,
      layerScheme,
      pontType,
      requireSpotCutContour: true,
      spotColorName: knifeRole === KNIFE_ROLES.THRU_CUT ? 'Thru-cut' : 'CutContour',
      baseFileName: stem,
      markColorMode,
      markStrokeMm,
      strokeMm: markStrokeMm,
      orientationDots,
      orientationDotsCount,
      safePolygonMm,
      straightGridCutlines,
      toolpathPreset,
    });
    for (const pf of pairRes.printFiles || []) {
      files.push({ fileName: pf.fileName, mimeType: 'application/pdf', bytes: pf.bytes });
    }
    for (const cf of pairRes.cutFiles || []) {
      files.push({ fileName: cf.fileName, mimeType: 'application/pdf', bytes: cf.bytes });
    }
  }

  const manifestPayload = {
    schema: 'printkit-production-package/v1',
    targetId,
    targetLabel: PRODUCTION_TARGET_META[targetId]?.label || targetId,
    formatDisclosure:
      targetId === PRODUCTION_TARGETS.ILLUSTRATOR
        ? 'PDF 1.5+ OCG layered & Spot Color (AI-compatible; not native PGF binary .ai)'
        : PRODUCTION_TARGET_META[targetId]?.summary || '',
    planSignature: v1PlanState.previewParitySignature || null,
    knifeRole,
    duplexMode: duplexConfig?.duplexMode || STICKER_DUPLEX_MODES.SINGLE,
    generatedAt: new Date().toISOString(),
    files: files.map((f) => ({ fileName: f.fileName, mimeType: f.mimeType, byteLength: f.bytes?.byteLength || 0 })),
  };
  files.push({
    fileName: 'manifest.json',
    mimeType: 'application/json',
    bytes: new TextEncoder().encode(JSON.stringify(manifestPayload, null, 2)),
  });

  const zipBytes = buildStoreZip(
    files.map((f) => ({
      name: f.fileName,
      bytes: f.bytes,
    }))
  );

  return {
    targetId,
    zipFileName: `Goi_SanXuat_${targetId}_${stem}${sideTag}.zip`,
    zipBytes,
    files,
    bundle,
    planSignature: v1PlanState.previewParitySignature || null,
  };
}
