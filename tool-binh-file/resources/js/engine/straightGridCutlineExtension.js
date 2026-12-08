/**
 * PrintKit V1 — 1-Dao Straight Grid Cutline Extension (Additive, 0 Locked Files Modified)
 *
 * Generates continuous straight-line grid cut paths (1-dao / single-pass cutting)
 * for square, rectangular, and fragile-decal (tem vỡ / tem bể) sheet layouts.
 * Emits (cols + 1) continuous vertical lines + (rows + 1) continuous horizontal lines
 * with configurable corner overcut, completely eliminating double-cut overlapping edges.
 */

import { computeImpositionPlan } from './impositionEngine.js';

function roundMm(v) {
  return Number(Number(v).toFixed(4));
}

/**
 * Generate 1-dao continuous straight grid cutlines with corner overcut.
 *
 * @param {object} params
 * @param {number} params.originXmm - Top-left X of the sticker grid (mm)
 * @param {number} params.originYmm - Top-left Y of the sticker grid (mm)
 * @param {number} params.cols - Number of columns (>= 1)
 * @param {number} params.rows - Number of rows (>= 1)
 * @param {number} params.cellWmm - Width of each sticker cell (mm, > 0)
 * @param {number} params.cellHmm - Height of each sticker cell (mm, > 0)
 * @param {number} [params.overcutMm=1.5] - Extension past grid edges at each end (mm)
 * @returns {{
 *   verticalLines: Array<{x1:number,y1:number,x2:number,y2:number,orientation:'vertical',index:number}>,
 *   horizontalLines: Array<{x1:number,y1:number,x2:number,y2:number,orientation:'horizontal',index:number}>,
 *   allLines: Array<{x1:number,y1:number,x2:number,y2:number,orientation:string,index:number}>,
 *   segmentCount: number,
 *   savedDoubleCutEdges: number
 * }}
 */
export function generateStraightGridCutlines({
  originXmm = 0,
  originYmm = 0,
  cols,
  rows,
  cellWmm,
  cellHmm,
  overcutMm = 1.5,
} = {}) {
  const c = Math.max(0, Math.floor(Number(cols) || 0));
  const r = Math.max(0, Math.floor(Number(rows) || 0));
  const cw = Number(cellWmm) || 0;
  const ch = Number(cellHmm) || 0;
  const ox = Number(originXmm) || 0;
  const oy = Number(originYmm) || 0;
  const oc = Math.max(0, Number(overcutMm) || 0);

  if (c < 1 || r < 1 || cw <= 0 || ch <= 0) {
    return {
      verticalLines: [],
      horizontalLines: [],
      allLines: [],
      segmentCount: 0,
      savedDoubleCutEdges: 0,
    };
  }

  const totalW = c * cw;
  const totalH = r * ch;

  const verticalLines = [];
  for (let i = 0; i <= c; i++) {
    const x = roundMm(ox + i * cw);
    verticalLines.push({
      x1: x,
      y1: roundMm(oy - oc),
      x2: x,
      y2: roundMm(oy + totalH + oc),
      orientation: 'vertical',
      index: i,
    });
  }

  const horizontalLines = [];
  for (let j = 0; j <= r; j++) {
    const y = roundMm(oy + j * ch);
    horizontalLines.push({
      x1: roundMm(ox - oc),
      y1: y,
      x2: roundMm(ox + totalW + oc),
      y2: y,
      orientation: 'horizontal',
      index: j,
    });
  }

  const allLines = [...verticalLines, ...horizontalLines];
  const savedDoubleCutEdges = (c - 1) * r + c * (r - 1);

  return {
    verticalLines,
    horizontalLines,
    allLines,
    segmentCount: allLines.length,
    savedDoubleCutEdges,
  };
}

/**
 * Build a standalone SVG representation of 1-dao straight grid cutlines (in mm coordinates).
 *
 * @param {object} params
 * @param {number} params.sheetWidthMm
 * @param {number} params.sheetHeightMm
 * @param {object|Array} params.gridCutlines - Output of generateStraightGridCutlines() or line array
 * @param {string} [params.strokeColor='#ec008c']
 * @param {number} [params.strokeWidthMm=0.25]
 * @returns {string}
 */
export function buildStraightGridCutSvg({
  sheetWidthMm,
  sheetHeightMm,
  gridCutlines,
  pontMarks = null,
  strokeColor = '#ec008c',
  strokeWidthMm = 0.25,
} = {}) {
  const sw = roundMm(sheetWidthMm || 0);
  const sh = roundMm(sheetHeightMm || 0);
  const lines = Array.isArray(gridCutlines)
    ? gridCutlines
    : Array.isArray(gridCutlines?.allLines)
      ? gridCutlines.allLines
      : [];

  const lineTags = lines
    .map(
      (ln) =>
        `    <line x1="${roundMm(ln.x1)}" y1="${roundMm(ln.y1)}" x2="${roundMm(ln.x2)}" y2="${roundMm(ln.y2)}" />`
    )
    .join('\n');

  const marksBlock =
    Array.isArray(pontMarks) && pontMarks.length > 0
      ? [
          `  <g id="Marks_Model_">`,
          ...pontMarks.map((pm) => {
            const sizeMm = Math.max(3, Number(pm.size) || 5);
            if (pm.type === 'circle5mm') return `    <circle cx="${pm.cx}" cy="${pm.cy}" r="${sizeMm / 2}" fill="#000000" />`;
            if (pm.type === 'circleHollow') return `    <circle cx="${pm.cx}" cy="${pm.cy}" r="${sizeMm / 2}" fill="none" stroke="#000000" stroke-width="0.3" />`;
            if (pm.type === 'square') return `    <rect x="${pm.cx - sizeMm / 2}" y="${pm.cy - sizeMm / 2}" width="${sizeMm}" height="${sizeMm}" fill="#000000" />`;
            const isType2 = pm.type === 'graphtecType2';
            const arm = Math.max(5, Math.min(20, sizeMm >= 5 ? sizeMm : sizeMm * 1.8));
            const sx = (pm.corner.includes('L') ? 1 : -1) * (isType2 ? -1 : 1);
            const sy = (pm.corner.includes('T') ? 1 : -1) * (isType2 ? -1 : 1);
            return `    <path d="M ${roundMm(pm.cx + sx * arm)} ${roundMm(pm.cy)} L ${roundMm(pm.cx)} ${roundMm(pm.cy)} L ${roundMm(pm.cx)} ${roundMm(pm.cy + sy * arm)}" fill="none" stroke="#000000" stroke-width="0.4" />`;
          }),
          `  </g>`,
        ]
      : [];

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${sw}mm" height="${sh}mm" viewBox="0 0 ${sw} ${sh}">`,
    ...marksBlock,
    `  <g id="CutLine" fill="none" stroke="${strokeColor}" stroke-width="${roundMm(strokeWidthMm)}" stroke-linecap="butt">`,
    lineTags,
    `  </g>`,
    `</svg>`,
  ].join('\n');
}

/**
 * Build exact physical keep-out boxes (mm) for corner registration marks + cluster split seams.
 * Fixes double-padded corner boxes so standard 15mm-margin grids (e.g. 50×90mm -> 6×4 = 24/sheet on 330×390mm
 * with Avitech 5×5mm L-marks at 10..15mm) keep all 4 corner items while strictly blocking true mark overlap.
 */
export function buildExactPontMarkKeepOutBoxes(
  pontMarks = [],
  sheetWidthMm = 330,
  sheetHeightMm = 390,
  clusterSplit = 'none'
) {
  const boxes = [];
  for (const pm of pontMarks || []) {
    const sizeMm = Math.max(3, Number(pm.size) || 5);
    const pontMargin = Math.min(
      pm.cx,
      pm.cy,
      Math.max(0, sheetWidthMm - pm.cx),
      Math.max(0, sheetHeightMm - pm.cy)
    );
    if (pm.type === 'graphtec' || pm.type === 'graphtecType2') {
      const isType2 = pm.type === 'graphtecType2';
      const armMm = Math.max(5, Math.min(20, sizeMm >= 5 ? sizeMm : sizeMm * 1.8));
      const sx = (pm.corner.includes('L') ? 1 : -1) * (isType2 ? -1 : 1);
      const sy = (pm.corner.includes('T') ? 1 : -1) * (isType2 ? -1 : 1);
      const ax = pm.cx + sx * armMm;
      const ay = pm.cy + sy * armMm;
      const minX = Math.min(pm.cx, ax);
      const maxX = Math.max(pm.cx, ax);
      const minY = Math.min(pm.cy, ay);
      const maxY = Math.max(pm.cy, ay);
      const nearLeft = minX <= pontMargin + armMm + 1;
      const nearRight = maxX >= sheetWidthMm - (pontMargin + armMm + 1);
      const nearTop = minY <= pontMargin + armMm + 1;
      const nearBottom = maxY >= sheetHeightMm - (pontMargin + armMm + 1);
      const inwardPad = isType2 ? 1.45 : -0.05;
      boxes.push({
        x1: nearLeft ? 0 : Math.max(0, minX - inwardPad),
        y1: nearTop ? 0 : Math.max(0, minY - inwardPad),
        x2: nearRight ? sheetWidthMm : Math.min(sheetWidthMm, maxX + inwardPad),
        y2: nearBottom ? sheetHeightMm : Math.min(sheetHeightMm, maxY + inwardPad),
      });
    } else {
      const pad = sizeMm / 2 + 1.95;
      boxes.push({
        x1: Math.max(0, pm.cx - pad),
        y1: Math.max(0, pm.cy - pad),
        x2: Math.min(sheetWidthMm, pm.cx + pad),
        y2: Math.min(sheetHeightMm, pm.cy + pad),
      });
    }
  }

  if (clusterSplit === 'split2H') {
    const midY = sheetHeightMm / 2;
    boxes.push({ x1: 0, y1: midY - 2, x2: sheetWidthMm, y2: midY + 2 });
  } else if (clusterSplit === 'split2V') {
    const midX = sheetWidthMm / 2;
    boxes.push({ x1: midX - 2, y1: 0, x2: midX + 2, y2: sheetHeightMm });
  } else if (clusterSplit === 'split3H') {
    const h1 = sheetHeightMm / 3;
    const h2 = (sheetHeightMm * 2) / 3;
    boxes.push({ x1: 0, y1: h1 - 2, x2: sheetWidthMm, y2: h1 + 2 });
    boxes.push({ x1: 0, y1: h2 - 2, x2: sheetWidthMm, y2: h2 + 2 });
  }
  return boxes;
}

/**
 * Deduplicate shared straight 1-dao grid cutlines for BOTH uniform grids AND mixed 0°+90° Dutch-Cut grids
 * (e.g. 115×70mm -> 10 horizontal + 3 vertical = 13 items/sheet on 330×390mm).
 * Extends outer endpoints by `overcutMm` while stopping strictly at internal T-junctions and clear of corner marks.
 */
export function generateDeduplicated1DaoCutlinesFromPlacements(
  placements = [],
  {
    overcutMm = 1.5,
    sheetWidthMm = Infinity,
    sheetHeightMm = Infinity,
    cornerBoxes = [],
  } = {}
) {
  const horiz = new Map();
  const vert = new Map();

  const addSeg = (map, coord, a, b) => {
    const key = Math.round(coord * 20);
    if (!map.has(key)) map.set(key, { coord: roundMm(coord), intervals: [] });
    map.get(key).intervals.push([Math.min(a, b), Math.max(a, b)]);
  };

  for (const p of placements) {
    const x1 = Number(p.x) || 0;
    const x2 = x1 + (Number(p.trimW) || 0);
    const y1 = Number(p.y) || 0;
    const y2 = y1 + (Number(p.trimH) || 0);
    addSeg(horiz, y1, x1, x2);
    addSeg(horiz, y2, x1, x2);
    addSeg(vert, x1, y1, y2);
    addSeg(vert, x2, y1, y2);
  }

  const mergeIntervals = (intervals) => {
    if (!intervals.length) return [];
    const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
    const out = [[sorted[0][0], sorted[0][1]]];
    for (let i = 1; i < sorted.length; i++) {
      const prev = out[out.length - 1];
      const cur = sorted[i];
      if (cur[0] <= prev[1] + 0.05) {
        prev[1] = Math.max(prev[1], cur[1]);
      } else {
        out.push([cur[0], cur[1]]);
      }
    }
    return out;
  };

  const oc = Math.max(0, Number(overcutMm) || 0);
  const canExtendHoriz = (y, xStart, xEnd) => {
    const xa = Math.min(xStart, xEnd);
    const xb = Math.max(xStart, xEnd);
    if (xb - xa < 1e-4) return false;
    for (const p of placements) {
      const px1 = Number(p.x) || 0;
      const px2 = px1 + (Number(p.trimW) || 0);
      const py1 = Number(p.y) || 0;
      const py2 = py1 + (Number(p.trimH) || 0);
      if (xa < px2 - 0.05 && xb > px1 + 0.05 && y > py1 - 0.05 && y < py2 + 0.05) {
        return false;
      }
    }
    for (const kb of cornerBoxes) {
      if (xa < kb.x2 + 0.45 && xb > kb.x1 - 0.45 && y > kb.y1 - 0.45 && y < kb.y2 + 0.45) {
        return false;
      }
    }
    return true;
  };

  const canExtendVert = (x, yStart, yEnd) => {
    const ya = Math.min(yStart, yEnd);
    const yb = Math.max(yStart, yEnd);
    if (yb - ya < 1e-4) return false;
    for (const p of placements) {
      const px1 = Number(p.x) || 0;
      const px2 = px1 + (Number(p.trimW) || 0);
      const py1 = Number(p.y) || 0;
      const py2 = py1 + (Number(p.trimH) || 0);
      if (ya < py2 - 0.05 && yb > py1 + 0.05 && x > px1 - 0.05 && x < px2 + 0.05) {
        return false;
      }
    }
    for (const kb of cornerBoxes) {
      if (ya < kb.y2 + 0.45 && yb > kb.y1 - 0.45 && x > kb.x1 - 0.45 && x < kb.x2 + 0.45) {
        return false;
      }
    }
    return true;
  };

  const horizontalLines = [];
  const verticalLines = [];
  const stickerCutPaths = [];

  for (const { coord, intervals } of horiz.values()) {
    for (const [rawA, rawB] of mergeIntervals(intervals)) {
      let x1 = roundMm(rawA);
      let x2 = roundMm(rawB);
      if (oc > 0) {
        const candL = Math.max(1.0, rawA - oc);
        if (candL < rawA && canExtendHoriz(coord, candL, rawA - 0.05)) x1 = roundMm(candL);
        const candR = Number.isFinite(sheetWidthMm) ? Math.min(sheetWidthMm - 1.0, rawB + oc) : rawB + oc;
        if (candR > rawB && canExtendHoriz(coord, rawB + 0.05, candR)) x2 = roundMm(candR);
      }
      horizontalLines.push({ x1, y1: coord, x2, y2: coord, orientation: 'horizontal', index: horizontalLines.length });
      stickerCutPaths.push({ kind: 'line', x1, y1: coord, x2, y2: coord });
    }
  }

  for (const { coord, intervals } of vert.values()) {
    for (const [rawA, rawB] of mergeIntervals(intervals)) {
      let y1 = roundMm(rawA);
      let y2 = roundMm(rawB);
      if (oc > 0) {
        const candT = Math.max(1.0, rawA - oc);
        if (candT < rawA && canExtendVert(coord, candT, rawA - 0.05)) y1 = roundMm(candT);
        const candB = Number.isFinite(sheetHeightMm) ? Math.min(sheetHeightMm - 1.0, rawB + oc) : rawB + oc;
        if (candB > rawB && canExtendVert(coord, rawB + 0.05, candB)) y2 = roundMm(candB);
      }
      verticalLines.push({ x1: coord, y1, x2: coord, y2, orientation: 'vertical', index: verticalLines.length });
      stickerCutPaths.push({ kind: 'line', x1: coord, y1, x2: coord, y2 });
    }
  }

  const allLines = [...verticalLines, ...horizontalLines];
  return {
    verticalLines,
    horizontalLines,
    allLines,
    stickerCutPaths,
    segmentCount: allLines.length,
    savedDoubleCutEdges: Math.max(0, placements.length * 4 - allLines.length),
  };
}

/**
 * Additive wrapper around LOCKED computeImpositionPlan (0 locked files touched):
 *  1) Applies exact physical L-mark keep-out bounds so standard 15mm-margin sheets (e.g. 50×90mm -> 24/sheet)
 *     preserve all 4 corner items when avoidCornerMarks is enabled.
 *  2) Enhances 1-dao rectangular & Dutch-Cut grids with T-junction-safe & mark-safe outer overcut (1.5mm).
 */
export function computeEnhancedStickerImpositionPlan(pagesMeta, config = {}, computePlanFn = computeImpositionPlan) {
  if (!config || config.mode !== 'sticker') {
    return computePlanFn(pagesMeta, config);
  }

  const pontType = config.pontType || 'circle5mm';
  const avoidCornerMarks = config.avoidCornerMarks !== false && pontType !== 'none';
  const stickerLayout = config.stickerLayout || 'optimal';
  const isOrthogonalLayout = stickerLayout !== 'nesting' && stickerLayout !== 'honeycomb';
  const stickerShape = config.stickerShape || 'rect';
  const cornerRadius = Math.max(0, Number(config.cornerRadiusMm) || 0);
  const gX = Math.max(0, Number(config.gutterX) || 0);
  const gY = Math.max(0, Number(config.gutterY) || 0);
  const is1DaoRect = Boolean(config.singleCut1Dao) && stickerShape === 'rect' && cornerRadius === 0 && gX <= 0.05 && gY <= 0.05;

  let plan = computePlanFn(pagesMeta, config);
  if (!plan?.sheets?.length) return plan;

  const sw = plan.sheetDim?.width || 330;
  const sh = plan.sheetDim?.height || 390;

  // Recover falsely-dropped corner items on orthogonal grids using exact physical mark bounds
  if (avoidCornerMarks && isOrthogonalLayout) {
    const unmaskedPlan = computePlanFn(pagesMeta, { ...config, avoidCornerMarks: false });
    if (unmaskedPlan?.sheets?.length) {
      const exactBoxes = buildExactPontMarkKeepOutBoxes(
        unmaskedPlan.sheets[0]?.pontMarks || plan.sheets[0]?.pontMarks || [],
        sw,
        sh,
        config.clusterSplit || 'none'
      );
      const hitsExact = (p) => {
        for (const kb of exactBoxes) {
          if (p.x < kb.x2 && p.x + p.trimW > kb.x1 && p.y < kb.y2 && p.y + p.trimH > kb.y1) return true;
        }
        return false;
      };
      const filteredSheets = unmaskedPlan.sheets.map((sheet) => {
        const kept = (sheet.placements || []).filter((p) => !hitsExact(p));
        const updatedSlug = sheet.slugText
          ? sheet.slugText.replace(/\d+\s+tem\/to/, `${kept.length} tem/to`)
          : sheet.slugText;
        return {
          ...sheet,
          placements: kept,
          slugText: updatedSlug,
        };
      });
      if ((filteredSheets[0]?.placements?.length || 0) >= (plan.sheets[0]?.placements?.length || 0)) {
        const itemsPerSheet = filteredSheets[0]?.placements?.length || 0;
        const totalPlacedItems = filteredSheets.reduce((acc, s) => acc + s.placements.length, 0);
        const usedArea = (filteredSheets[0]?.placements || []).reduce((acc, s) => acc + s.trimW * s.trimH, 0);
        plan = {
          ...unmaskedPlan,
          sheets: filteredSheets,
          summary: {
            ...unmaskedPlan.summary,
            itemsPerSheet,
            totalPlacedItems,
            primaryCount: itemsPerSheet,
            utilizationPct: Math.min(100, Math.round((usedArea / Math.max(1, sw * sh)) * 1000) / 10),
          },
        };
      }
    }
  }

  // Upgrade 1-dao straight cutlines with T-junction-safe & mark-safe outer overcut
  if (is1DaoRect) {
    const exactBoxes = avoidCornerMarks
      ? buildExactPontMarkKeepOutBoxes(plan.sheets[0]?.pontMarks || [], sw, sh, config.clusterSplit || 'none')
      : [];
    const wantOvercut = config.straightGridCutlines1Dao !== false;
    const resolvedOvercutMm = wantOvercut
      ? Number.isFinite(Number(config.overcutMm)) && Number(config.overcutMm) >= 0
        ? Number(config.overcutMm)
        : 1.5
      : 0;
    const updatedSheets = plan.sheets.map((sheet) => {
      const dedup = generateDeduplicated1DaoCutlinesFromPlacements(sheet.placements || [], {
        overcutMm: resolvedOvercutMm,
        sheetWidthMm: sw,
        sheetHeightMm: sh,
        cornerBoxes: exactBoxes,
      });
      return {
        ...sheet,
        stickerCutPaths: dedup.stickerCutPaths,
      };
    });
    plan = {
      ...plan,
      sheets: updatedSheets,
      summary: {
        ...plan.summary,
        cutPathCount: updatedSheets[0]?.stickerCutPaths?.length || 0,
      },
    };
  } else if (avoidCornerMarks && isOrthogonalLayout) {
    // Re-sync 2-dao individual cut paths if placements count changed
    plan = {
      ...plan,
      sheets: plan.sheets.map((sheet) => ({
        ...sheet,
        stickerCutPaths: (sheet.placements || []).map((p) =>
          stickerShape === 'circle' || stickerShape === 'oval'
            ? { kind: 'ellipse', cx: p.x + p.trimW / 2, cy: p.y + p.trimH / 2, rx: p.trimW / 2, ry: p.trimH / 2 }
            : { kind: 'rect', x: p.x, y: p.y, w: p.trimW, h: p.trimH, r: cornerRadius }
        ),
      })),
    };
  }

  return plan;
}
