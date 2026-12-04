/**
 * PrintKit V1 — 1-Dao Straight Grid Cutline Extension (Additive, 0 Locked Files Modified)
 *
 * Generates continuous straight-line grid cut paths (1-dao / single-pass cutting)
 * for square, rectangular, and fragile-decal (tem vỡ / tem bể) sheet layouts.
 * Emits (cols + 1) continuous vertical lines + (rows + 1) continuous horizontal lines
 * with configurable corner overcut, completely eliminating double-cut overlapping edges.
 */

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

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${sw}mm" height="${sh}mm" viewBox="0 0 ${sw} ${sh}">`,
    `  <g id="CutLine" fill="none" stroke="${strokeColor}" stroke-width="${roundMm(strokeWidthMm)}" stroke-linecap="butt">`,
    lineTags,
    `  </g>`,
    `</svg>`,
  ].join('\n');
}
