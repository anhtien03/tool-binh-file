/**
 * PrintKit — Additive Booklet Imposition Extension (Phase 2 Item 5)
 *
 * Strictly additive module that extends booklet imposition without modifying
 * the locked `impositionEngine.js`:
 * - 32-page signature support for Perfect Bound / Smyth-Sewn
 * - Wire-O Top-Bound (2-Up vertical stack + punch margin reserve + optional 180° back flip)
 * - Brochure Fold Layouts (Bifold, Trifold C with -2mm roll-in compensation, Trifold Z, Gatefold with -2mm flap compensation)
 * - Enhanced Zine 8-Page metadata (center slit cut line + dashed fold guide lines)
 * - Cover file auto-detection & Vietnamese duplex flip driver guidance
 */

import { PDFDocument, pushGraphicsState, popGraphicsState, concatTransformationMatrix, rgb } from 'pdf-lib';
import { getSheetDimensionsMm, MM_TO_PT } from './impositionEngine.js';
import { embedVietnameseFont, normalizeVietnamesePdfText } from './pdfFontRegistry.js';

export const BOOKLET_BLEED_MODES = Object.freeze({
  DOCUMENT: 'document',
  AUTO_EXTEND_3EDGE: 'auto_extend_3edge',
  NONE: 'none',
});

export const CREEP_DIRECTIONS = Object.freeze({
  INWARD: 'inward',
  OUTWARD: 'outward',
});

export const VALID_SIGNATURE_PAGE_COUNTS = Object.freeze([4, 8, 12, 16, 20, 24, 32]);

export const EXTENDED_BOOKLET_STYLES = Object.freeze({
  SADDLE_STITCH: 'saddleStitch',
  PERFECT_BOUND: 'perfectBound',
  WIRE_O: 'wireO',
  BROCHURE: 'brochure',
  ZINE_8: 'zine8',
  NUP_BOOK: 'nupBook',
});

export const BROCHURE_FOLD_TYPES = Object.freeze({
  BIFOLD: 'bifold',
  TRIFOLD_C: 'trifoldC',
  TRIFOLD_Z: 'trifoldZ',
  GATEFOLD: 'gatefold',
});

const COVER_FILENAME_REGEX = /(?:^|[\s._\-/\\()])(bia|bìa|cover|front|back)(?=$|[\s._\-/\\()0-9])/i;
const COVER_WORD_BOUNDARY_REGEX = /\b(bia|bìa|cover|front|back)\b/i;

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

/**
 * Non-destructively detect which files in a list look like Cover files
 * (Bìa / Cover / Front / Back).
 *
 * @param {Array<{ name?: string } | string>} files
 * @returns {{ coverFileIndices: number[], matchedNames: string[] }}
 */
export function detectCoverFileIndices(files) {
  if (!Array.isArray(files) || files.length === 0) {
    return { coverFileIndices: [], matchedNames: [] };
  }
  const coverFileIndices = [];
  const matchedNames = [];

  for (let i = 0; i < files.length; i++) {
    const item = files[i];
    const name = typeof item === 'string' ? item : String(item?.name || '');
    if (!name) continue;
    const normalized = name.normalize('NFC');
    if (COVER_WORD_BOUNDARY_REGEX.test(normalized) || COVER_FILENAME_REGEX.test(normalized)) {
      coverFileIndices.push(i);
      matchedNames.push(name);
    }
  }

  return { coverFileIndices, matchedNames };
}

/**
 * Provide clear Vietnamese print-driver duplex flip guidance
 * (`Lật cạnh ngắn (Short-Edge)` vs `Lật cạnh dài (Long-Edge)`).
 *
 * @param {object} [opts]
 * @param {string} [opts.bookletStyle='saddleStitch']
 * @param {'left'|'right'|'top'} [opts.bookletBinding='left']
 * @param {'landscape'|'portrait'} [opts.orientation='landscape']
 * @returns {{ flipEdge: 'short' | 'long', titleVi: string, detailVi: string, icon: string }}
 */
export function getDuplexFlipInstruction({
  bookletStyle = EXTENDED_BOOKLET_STYLES.SADDLE_STITCH,
  bookletBinding = 'left',
  orientation = 'landscape',
} = {}) {
  const style = String(bookletStyle || EXTENDED_BOOKLET_STYLES.SADDLE_STITCH);
  const binding = String(bookletBinding || 'left').toLowerCase();
  const orient = String(orientation || 'landscape').toLowerCase();
  const isLandscape = orient !== 'portrait';

  if (style === EXTENDED_BOOKLET_STYLES.ZINE_8) {
    return {
      flipEdge: 'short',
      titleVi: 'In 1 mặt (Simplex) — Không cần đảo mặt',
      detailVi: 'Zine 8 trang bình trên 1 mặt tờ in (4×2). Nếu máy in bật 2 mặt, hãy tắt Duplex hoặc chọn Lật cạnh ngắn (Short-Edge).',
      icon: 'simplex',
    };
  }

  // Landscape + Left/Right binding -> Short-Edge; Landscape + Top binding -> Long-Edge
  // Portrait  + Left/Right binding -> Long-Edge;  Portrait  + Top binding -> Short-Edge
  let flipEdge;
  if (binding === 'top') {
    flipEdge = isLandscape ? 'long' : 'short';
  } else {
    flipEdge = isLandscape ? 'short' : 'long';
  }

  if (flipEdge === 'short') {
    const context =
      binding === 'top'
        ? 'đóng gáy trên (Top-Bound) trên khổ đứng'
        : 'gáy trái/phải hoặc tờ gấp trên khổ ngang';
    return {
      flipEdge: 'short',
      titleVi: 'Lật cạnh ngắn (Short-Edge)',
      detailVi: `Chọn "Flip on Short Edge / Lật cạnh ngắn" trong driver máy in cho ${context} để mặt sau đứng đúng chiều.`,
      icon: 'flipShort',
    };
  }

  const context =
    binding === 'top'
      ? 'đóng gáy trên (Top-Bound / Lịch lò xo) trên khổ ngang'
      : 'gáy trái/phải trên khổ đứng';
  return {
    flipEdge: 'long',
    titleVi: 'Lật cạnh dài (Long-Edge)',
    detailVi: `Chọn "Flip on Long Edge / Lật cạnh dài" trong driver máy in cho ${context} để mặt sau đứng đúng chiều.`,
    icon: 'flipLong',
  };
}

function normalizeMargins(margins) {
  const m = margins || {};
  return {
    top: Math.max(0, Number(m.top) || 0),
    bottom: Math.max(0, Number(m.bottom) || 0),
    left: Math.max(0, Number(m.left) || 0),
    right: Math.max(0, Number(m.right) || 0),
  };
}

function buildNormalizedPagesMeta(params) {
  if (Array.isArray(params.pagesMeta) && params.pagesMeta.length > 0) {
    return params.pagesMeta.map((p) => ({
      widthMm: Math.max(10, Number(p?.widthMm) || 148),
      heightMm: Math.max(10, Number(p?.heightMm) || 210),
    }));
  }
  const total = Math.max(1, Math.floor(Number(params.totalPages) || 4));
  const w = Math.max(10, Number(params.trimWmm || params.pageWidthMm) || 148);
  const h = Math.max(10, Number(params.trimHmm || params.pageHeightMm) || 210);
  return Array.from({ length: total }, () => ({ widthMm: w, heightMm: h }));
}

function resolveSheetDim(cfg) {
  if (cfg.sheetWidthMm > 0 && cfg.sheetHeightMm > 0) {
    const w = Number(cfg.sheetWidthMm);
    const h = Number(cfg.sheetHeightMm);
    if (cfg.orientation === 'landscape') {
      return { width: Math.max(w, h), height: Math.min(w, h) };
    }
    if (cfg.orientation === 'portrait') {
      return { width: Math.min(w, h), height: Math.max(w, h) };
    }
    return { width: w, height: h };
  }
  return getSheetDimensionsMm(
    cfg.paperSize || 'A3',
    cfg.customW || 320,
    cfg.customH || 430,
    cfg.orientation || 'landscape'
  );
}

/**
 * Compute extended booklet imposition plan compatible with `PdfEditor.jsx`.
 *
 * Accepts either `{ pagesMeta, config }` or flat parameters.
 *
 * @param {object} params
 * @returns {object}
 */
export function computeExtendedBookletPlan(params = {}) {
  const cfg = {
    ...(params.config || {}),
    ...params,
  };

  const pagesMeta = buildNormalizedPagesMeta(cfg);
  const numPages = pagesMeta.length;
  const trimW = pagesMeta[0].widthMm;
  const trimH = pagesMeta[0].heightMm;

  const bookletStyle = cfg.bookletStyle || EXTENDED_BOOKLET_STYLES.SADDLE_STITCH;
  const bookletBinding = cfg.bookletBinding || 'left';
  const brochureFoldType = cfg.brochureFoldType || BROCHURE_FOLD_TYPES.TRIFOLD_C;
  const orientation = cfg.orientation || (bookletStyle === EXTENDED_BOOKLET_STYLES.WIRE_O && bookletBinding === 'top' ? 'portrait' : 'landscape');
  const creepMm = Math.max(0, Number(cfg.bookletCreep) || 0);
  const bleedMm = Math.max(0, Number(cfg.bleedMm) || 0);
  const keepOriginalSize = cfg.keepOriginalSize !== undefined ? Boolean(cfg.keepOriginalSize) : false;
  const validSigSizes = VALID_SIGNATURE_PAGE_COUNTS;
  const pagesPerSignature = validSigSizes.includes(Number(cfg.pagesPerSignature))
    ? Number(cfg.pagesPerSignature)
    : 16;
  const creepDirection = cfg.creepDirection === CREEP_DIRECTIONS.OUTWARD ? CREEP_DIRECTIONS.OUTWARD : CREEP_DIRECTIONS.INWARD;
  const fillLastSaddle = cfg.fillLastSaddle !== undefined ? Boolean(cfg.fillLastSaddle) : true;
  const nupPerSide = Number(cfg.nupPerSide) === 4 ? 4 : 8; // 4-up (8p/sheet) or 8-up (16p/sheet)
  const bindingGutterMm = Math.max(0, Number(cfg.bindingGutterMm ?? 0));
  const otherGutterMm = Math.max(0, Number(cfg.otherGutterMm ?? 3));
  const coverAtEnd = Math.max(0, Math.min(4, parseInt(cfg.coverPagesAtEnd, 10) || 0));
  const punchMarginMm = Math.max(0, Number(cfg.punchMarginMm ?? 9));
  const flipBack180 = Boolean(cfg.flipBack180);

  const sheetDim = resolveSheetDim({ ...cfg, orientation });
  const effMargins = normalizeMargins(cfg.margins);
  const availW = Math.max(10, sheetDim.width - effMargins.left - effMargins.right);
  const availH = Math.max(10, sheetDim.height - effMargins.top - effMargins.bottom);

  const duplexGuide = getDuplexFlipInstruction({
    bookletStyle,
    bookletBinding,
    orientation: sheetDim.width >= sheetDim.height ? 'landscape' : 'portrait',
  });

  const warnings = [];
  const sheets = [];

  const resolveBookletPageIdx = (slotNum1Based, totalPadded) => {
    if (coverAtEnd > 0 && numPages > coverAtEnd && totalPadded > numPages) {
      const blanks = totalPadded - numPages;
      const bodyCount = numPages - coverAtEnd;
      if (slotNum1Based <= bodyCount) return slotNum1Based - 1;
      if (slotNum1Based <= bodyCount + blanks) return -1;
      return numPages - (totalPadded - slotNum1Based) - 1;
    }
    return slotNum1Based <= numPages ? slotNum1Based - 1 : -1;
  };

  // =========================================================================
  // 0. N-UP BOOK (Offset 8-up / 16-up Signature Imposition — Top Row Rotated 180°)
  // =========================================================================
  if (bookletStyle === EXTENDED_BOOKLET_STYLES.NUP_BOOK) {
    const pagesPerSheet = nupPerSide * 2; // 8-up -> 16 pages/sheet; 4-up -> 8 pages/sheet
    const cols = nupPerSide === 8 ? 4 : 2;
    const rows = 2;
    const padded = Math.max(pagesPerSheet, Math.ceil(numPages / pagesPerSheet) * pagesPerSheet);
    const physicalSheets = Math.max(1, padded / pagesPerSheet);

    const totalGutterW = (cols - 1) * bindingGutterMm;
    const totalGutterH = otherGutterMm;
    const cellW = Math.max(10, (availW - totalGutterW) / cols);
    const cellH = Math.max(10, (availH - totalGutterH) / rows);
    const scale = keepOriginalSize
      ? Math.min(1, cellW / trimW, cellH / trimH)
      : Math.min(cellW / trimW, cellH / trimH);
    const drawW = trimW * scale;
    const drawH = trimH * scale;
    const totalW = cols * drawW + totalGutterW;
    const totalH = rows * drawH + totalGutterH;
    const startX = effMargins.left + (availW - totalW) / 2;
    const startY = effMargins.top + (availH - totalH) / 2;

    // Standard 16-page (8-up) & 8-page (4-up) cross-fold signature maps (top row rotated 180°)
    const map16Front = [
      { slot: 5, row: 0, col: 0, rot: 180 },
      { slot: 12, row: 0, col: 1, rot: 180 },
      { slot: 9, row: 0, col: 2, rot: 180 },
      { slot: 8, row: 0, col: 3, rot: 180 },
      { slot: 4, row: 1, col: 0, rot: 0 },
      { slot: 13, row: 1, col: 1, rot: 0 },
      { slot: 16, row: 1, col: 2, rot: 0 },
      { slot: 1, row: 1, col: 3, rot: 0 },
    ];
    const map16Back = [
      { slot: 7, row: 0, col: 0, rot: 180 },
      { slot: 10, row: 0, col: 1, rot: 180 },
      { slot: 11, row: 0, col: 2, rot: 180 },
      { slot: 6, row: 0, col: 3, rot: 180 },
      { slot: 2, row: 1, col: 0, rot: 0 },
      { slot: 15, row: 1, col: 1, rot: 0 },
      { slot: 14, row: 1, col: 2, rot: 0 },
      { slot: 3, row: 1, col: 3, rot: 0 },
    ];
    const map8Front = [
      { slot: 5, row: 0, col: 0, rot: 180 },
      { slot: 4, row: 0, col: 1, rot: 180 },
      { slot: 8, row: 1, col: 0, rot: 0 },
      { slot: 1, row: 1, col: 1, rot: 0 },
    ];
    const map8Back = [
      { slot: 3, row: 0, col: 0, rot: 180 },
      { slot: 6, row: 0, col: 1, rot: 180 },
      { slot: 2, row: 1, col: 0, rot: 0 },
      { slot: 7, row: 1, col: 1, rot: 0 },
    ];

    const frontMap = nupPerSide === 8 ? map16Front : map8Front;
    const backMap = nupPerSide === 8 ? map16Back : map8Back;

    const midY = round2(startY + drawH + otherGutterMm / 2);
    const foldLinesMm = [
      { axis: 'horizontal', x1: round2(startX), y1: midY, x2: round2(startX + totalW), y2: midY, style: 'dashed' },
      ...Array.from({ length: cols - 1 }, (_, i) => {
        const fx = round2(startX + (i + 1) * drawW + i * bindingGutterMm + bindingGutterMm / 2);
        return { axis: 'vertical', x1: fx, y1: round2(startY), x2: fx, y2: round2(startY + totalH), style: 'dashed' };
      }),
    ];

    for (let s = 0; s < physicalSheets; s++) {
      const sigBase = s * pagesPerSheet;
      const collationMarkMm = {
        xMm: round2(startX + totalW / 2),
        yMm: round2(startY + 12 + (s % 16) * 5.5),
        widthMm: 1.5,
        heightMm: 5.0,
        signatureIndex: s + 1,
      };
      const buildNupSide = (slotMap, sideLabel) => {
        const placements = [];
        for (const cell of slotMap) {
          const pageNum1 = sigBase + cell.slot;
          const idx = resolveBookletPageIdx(pageNum1, padded);
          if (idx < 0) continue;
          placements.push({
            pageIndex: idx,
            x: round2(startX + cell.col * (drawW + bindingGutterMm)),
            y: round2(startY + cell.row * (drawH + otherGutterMm)),
            trimW: round2(drawW),
            trimH: round2(drawH),
            rotate: cell.rot,
            scale,
            block: 'primary',
            clipBleed: {
              top: bleedMm * scale,
              bottom: bleedMm * scale,
              left: cell.col === 0 ? bleedMm * scale : 0,
              right: cell.col === cols - 1 ? bleedMm * scale : 0,
            },
          });
        }
        sheets.push({
          index: sheets.length,
          physicalSheet: s + 1,
          signatureIndex: s + 1,
          side: sideLabel,
          placements,
          marks: [],
          foldMarksMm: foldLinesMm.filter((f) => f.axis === 'vertical').map((f) => f.x1),
          foldLinesMm,
          collationMarkMm: sideLabel === 'Front' ? collationMarkMm : null,
          slitLineMm: null,
          slugText: `PrintKit | N-up Book ${nupPerSide}-Up (${pagesPerSheet}p) | Tay ${s + 1}/${physicalSheets} (${sideLabel}) | ${sheetDim.width}x${sheetDim.height}mm`,
        });
      };
      buildNupSide(frontMap, 'Front');
      buildNupSide(backMap, 'Back');
    }

    return {
      bookletStyle,
      bookletBinding,
      nupPerSide,
      pagesPerSignature: pagesPerSheet,
      signatureCount: physicalSheets,
      sheetDim,
      sheets,
      foldMarksMm: foldLinesMm.filter((f) => f.axis === 'vertical').map((f) => f.x1),
      foldLinesMm,
      slitLineMm: null,
      duplexGuide,
      warnings,
      summary: {
        totalSheets: sheets.length,
        physicalSheets,
        signatureCount: physicalSheets,
        pagesPerSignature: pagesPerSheet,
        paddedPages: padded,
        itemsPerSheet: nupPerSide,
        utilizationPct: Math.min(100, round2(((nupPerSide * drawW * drawH) / (sheetDim.width * sheetDim.height)) * 100)),
        trimW: round2(trimW),
        trimH: round2(trimH),
        primaryCount: nupPerSide,
        secondaryCount: 0,
      },
    };
  }

  // =========================================================================
  // 1. ZINE 8-PAGE (1-sided 4×2) with Slit Line & Dashed Fold Guides
  // =========================================================================
  if (bookletStyle === EXTENDED_BOOKLET_STYLES.ZINE_8) {
    const zineChunks = Math.max(1, Math.ceil(numPages / 8));
    const cellW = availW / 4;
    const cellH = availH / 2;
    const scale = keepOriginalSize
      ? Math.min(1, cellW / trimW, cellH / trimH)
      : Math.min(cellW / trimW, cellH / trimH);
    const drawW = trimW * scale;
    const drawH = trimH * scale;
    const startX = effMargins.left + (availW - 4 * drawW) / 2;
    const startY = effMargins.top + (availH - 2 * drawH) / 2;

    const zineOrder = [
      { num: 5, row: 0, col: 0, rot: 180 },
      { num: 4, row: 0, col: 1, rot: 180 },
      { num: 3, row: 0, col: 2, rot: 180 },
      { num: 2, row: 0, col: 3, rot: 180 },
      { num: 6, row: 1, col: 0, rot: 0 },
      { num: 7, row: 1, col: 1, rot: 0 },
      { num: 8, row: 1, col: 2, rot: 0 },
      { num: 1, row: 1, col: 3, rot: 0 },
    ];

    const midY = round2(startY + drawH);
    const slitLineMm = {
      axis: 'horizontal',
      x1: round2(startX + drawW),
      y1: midY,
      x2: round2(startX + 3 * drawW),
      y2: midY,
      label: 'Đường rạch giữa (Slit Cut)',
    };

    const foldLinesMm = [
      // 3 vertical folds across full height
      { axis: 'vertical', x1: round2(startX + drawW), y1: round2(startY), x2: round2(startX + drawW), y2: round2(startY + 2 * drawH), style: 'dashed' },
      { axis: 'vertical', x1: round2(startX + 2 * drawW), y1: round2(startY), x2: round2(startX + 2 * drawW), y2: round2(startY + 2 * drawH), style: 'dashed' },
      { axis: 'vertical', x1: round2(startX + 3 * drawW), y1: round2(startY), x2: round2(startX + 3 * drawW), y2: round2(startY + 2 * drawH), style: 'dashed' },
      // 2 outer horizontal fold segments (left and right of the center slit)
      { axis: 'horizontal', x1: round2(startX), y1: midY, x2: round2(startX + drawW), y2: midY, style: 'dashed' },
      { axis: 'horizontal', x1: round2(startX + 3 * drawW), y1: midY, x2: round2(startX + 4 * drawW), y2: midY, style: 'dashed' },
    ];

    const foldMarksMm = [
      round2(startX + drawW),
      round2(startX + 2 * drawW),
      round2(startX + 3 * drawW),
    ];

    if (numPages % 8 !== 0) {
      warnings.push(`Zine 8 trang dùng bội số 8 trang. File có ${numPages} trang nên sẽ bù ${zineChunks * 8 - numPages} trang trắng.`);
    }

    for (let z = 0; z < zineChunks; z++) {
      const placements = [];
      for (const slot of zineOrder) {
        const pIdx = z * 8 + slot.num - 1;
        if (pIdx < numPages) {
          placements.push({
            pageIndex: pIdx,
            x: round2(startX + slot.col * drawW),
            y: round2(startY + slot.row * drawH),
            trimW: round2(drawW),
            trimH: round2(drawH),
            rotate: slot.rot,
            scale,
            block: 'primary',
            clipBleed: { top: 0, right: 0, bottom: 0, left: 0 },
          });
        }
      }
      sheets.push({
        index: sheets.length,
        physicalSheet: z + 1,
        side: 'Simplex',
        placements,
        marks: [],
        foldMarksMm,
        foldLinesMm,
        slitLineMm,
        slugText: `PrintKit | Zine 8p (4x2) | To ${z + 1}/${zineChunks} | ${sheetDim.width}x${sheetDim.height}mm`,
      });
    }

    return {
      bookletStyle,
      bookletBinding,
      brochureFoldType: null,
      pagesPerSignature: 8,
      sheetDim,
      sheets,
      foldMarksMm,
      foldLinesMm,
      slitLineMm,
      duplexGuide,
      warnings,
      summary: {
        totalSheets: sheets.length,
        physicalSheets: zineChunks,
        itemsPerSheet: 8,
        paddedPages: zineChunks * 8,
        utilizationPct: Math.min(100, round2(((8 * drawW * drawH) / (sheetDim.width * sheetDim.height)) * 100)),
        trimW: round2(trimW),
        trimH: round2(trimH),
        primaryCount: 8,
        secondaryCount: 0,
      },
    };
  }

  // =========================================================================
  // 2. BROCHURE FOLDING (Bifold, Trifold C, Trifold Z, Gatefold)
  // =========================================================================
  if (bookletStyle === EXTENDED_BOOKLET_STYLES.BROCHURE) {
    const foldType = Object.values(BROCHURE_FOLD_TYPES).includes(brochureFoldType)
      ? brochureFoldType
      : BROCHURE_FOLD_TYPES.TRIFOLD_C;

    const flatW = availW;
    const flatH = availH;
    const rollInCompMm =
      foldType === BROCHURE_FOLD_TYPES.TRIFOLD_C || foldType === BROCHURE_FOLD_TYPES.GATEFOLD
        ? Math.max(0, Number(cfg.rollInCompMm ?? 2))
        : 0;

    let frontWidths;
    let backWidths;
    let frontOrder;
    let backOrder;
    let panelsPerSide;

    if (foldType === BROCHURE_FOLD_TYPES.BIFOLD) {
      panelsPerSide = 2;
      const pW = flatW / 2;
      frontWidths = [pW, pW];
      backWidths = [pW, pW];
      frontOrder = [4, 1];
      backOrder = [2, 3];
    } else if (foldType === BROCHURE_FOLD_TYPES.TRIFOLD_C) {
      panelsPerSide = 3;
      // Inner roll-in panel is strictly `rollInCompMm` (default 2mm) narrower than standard panels
      const stdW = (flatW + rollInCompMm) / 3;
      const narrowW = Math.max(10, stdW - rollInCompMm);
      // Outside (Front): [Inner Flap (narrow), Back Cover (std), Front Cover (std)]
      frontWidths = [narrowW, stdW, stdW];
      // Inside (Back): mirrored so crease lines match back-to-back
      backWidths = [stdW, stdW, narrowW];
      frontOrder = [5, 6, 1];
      backOrder = [2, 3, 4];
    } else if (foldType === BROCHURE_FOLD_TYPES.TRIFOLD_Z) {
      panelsPerSide = 3;
      const pW = flatW / 3;
      frontWidths = [pW, pW, pW];
      backWidths = [pW, pW, pW];
      frontOrder = [5, 6, 1];
      backOrder = [2, 3, 4];
    } else {
      // GATEFOLD: 4 panels [outerFlapL, centerL, centerR, outerFlapR]
      // Both outer flaps are `rollInCompMm` (default 2mm) narrower than center panels
      panelsPerSide = 4;
      const centerW = (flatW + 2 * rollInCompMm) / 4;
      const flapW = Math.max(10, centerW - rollInCompMm);
      frontWidths = [flapW, centerW, centerW, flapW];
      backWidths = [flapW, centerW, centerW, flapW];
      frontOrder = [7, 8, 1, 2];
      backOrder = [3, 4, 5, 6];
    }

    const pagesPerBrochure = panelsPerSide * 2;
    const brochureChunks = Math.max(1, Math.ceil(numPages / pagesPerBrochure));
    const startX = effMargins.left;
    const startY = effMargins.top;

    const computeFoldMarksFromWidths = (widths) => {
      const marks = [];
      let acc = startX;
      for (let i = 0; i < widths.length - 1; i++) {
        acc += widths[i];
        marks.push(round2(acc));
      }
      return marks;
    };

    const frontFoldMarks = computeFoldMarksFromWidths(frontWidths);
    const backFoldMarks = computeFoldMarksFromWidths(backWidths);

    const buildFoldLines = (marks) =>
      marks.map((xMm) => ({
        axis: 'vertical',
        x1: xMm,
        y1: round2(startY),
        x2: xMm,
        y2: round2(startY + flatH),
        style: 'dashed',
      }));

    if (numPages % pagesPerBrochure !== 0) {
      warnings.push(
        `Brochure (${foldType}) cần bội số ${pagesPerBrochure} mặt/trang. File hiện có ${numPages} trang.`
      );
    }

    for (let c = 0; c < brochureChunks; c++) {
      const basePage = c * pagesPerBrochure;

      const buildBrochureSide = (order, widths, sideLabel, sideFoldMarks) => {
        const placements = [];
        let cursorX = startX;
        for (let i = 0; i < order.length; i++) {
          const pW = widths[i];
          const pIdx = basePage + order[i] - 1;
          if (pIdx < numPages) {
            const scale = Math.min(pW / trimW, flatH / trimH);
            placements.push({
              pageIndex: pIdx,
              panelNumber: order[i],
              panelIndex: i,
              x: round2(cursorX),
              y: round2(startY),
              trimW: round2(pW),
              trimH: round2(flatH),
              rotate: 0,
              scale,
              block: 'primary',
              clipBleed: {
                top: bleedMm,
                bottom: bleedMm,
                left: i === 0 ? bleedMm : 0,
                right: i === order.length - 1 ? bleedMm : 0,
              },
            });
          }
          cursorX += pW;
        }

        sheets.push({
          index: sheets.length,
          physicalSheet: c + 1,
          side: sideLabel,
          brochureFoldType: foldType,
          panelWidthsMm: widths.map(round2),
          rollInCompMm,
          placements,
          marks: [],
          foldMarksMm: sideFoldMarks,
          foldLinesMm: buildFoldLines(sideFoldMarks),
          slitLineMm: null,
          slugText: `PrintKit | Brochure ${foldType} | To ${c + 1}/${brochureChunks} (${sideLabel}) | ${sheetDim.width}x${sheetDim.height}mm`,
        });
      };

      buildBrochureSide(frontOrder, frontWidths, 'Front', frontFoldMarks);
      buildBrochureSide(backOrder, backWidths, 'Back', backFoldMarks);
    }

    return {
      bookletStyle,
      bookletBinding,
      brochureFoldType: foldType,
      rollInCompMm,
      pagesPerSignature: pagesPerBrochure,
      sheetDim,
      sheets,
      foldMarksMm: frontFoldMarks,
      foldLinesMm: buildFoldLines(frontFoldMarks),
      slitLineMm: null,
      duplexGuide,
      warnings,
      summary: {
        totalSheets: sheets.length,
        physicalSheets: brochureChunks,
        itemsPerSheet: panelsPerSide,
        paddedPages: brochureChunks * pagesPerBrochure,
        utilizationPct: Math.min(100, round2(((flatW * flatH) / (sheetDim.width * sheetDim.height)) * 100)),
        trimW: round2(frontWidths[0]),
        trimH: round2(flatH),
        panelWidthsMm: frontWidths.map(round2),
        rollInCompMm,
        primaryCount: panelsPerSide,
        secondaryCount: 0,
      },
    };
  }

  // =========================================================================
  // 3. WIRE-O TOP-BOUND (2-Up Vertical Stack + Punch Margin + Optional 180° Back Flip)
  // =========================================================================
  if (bookletStyle === EXTENDED_BOOKLET_STYLES.WIRE_O && bookletBinding === 'top') {
    const padded = Math.ceil(numPages / 4) * 4;
    const physicalSheets = Math.max(1, padded / 4);
    const halfAvailH = Math.max(10, (availH - punchMarginMm * 2) / 2);
    const scaleX = availW / trimW;
    const scaleY = halfAvailH / trimH;
    const scale = keepOriginalSize ? Math.min(1, scaleX, scaleY) : Math.min(scaleX, scaleY);
    const drawW = trimW * scale;
    const drawH = trimH * scale;
    const startX = effMargins.left + (availW - drawW) / 2;
    const slotHeightWithPunch = drawH + punchMarginMm;
    const blockStartY = effMargins.top + (availH - slotHeightWithPunch * 2) / 2;
    const topSlotY = blockStartY + punchMarginMm;
    const bottomSlotY = blockStartY + slotHeightWithPunch + punchMarginMm;
    const splitY = round2(blockStartY + slotHeightWithPunch);

    const foldMarksMm = [splitY];
    const foldLinesMm = [
      {
        axis: 'horizontal',
        x1: round2(startX),
        y1: splitY,
        x2: round2(startX + drawW),
        y2: splitY,
        style: 'dashed',
      },
    ];

    for (let k = 0; k < physicalSheets; k++) {
      const K = physicalSheets;
      const fTop = 2 * k + 1;
      const fBottom = 2 * K + 2 * k + 1;
      const bTop = 2 * k + 2;
      const bBottom = 2 * K + 2 * k + 2;

      const buildVerticalSide = (topNum, bottomNum, sideLabel, rotateDeg) => {
        const placements = [];
        const topIdx = resolveBookletPageIdx(topNum, padded);
        const bottomIdx = resolveBookletPageIdx(bottomNum, padded);

        if (topIdx >= 0) {
          placements.push({
            pageIndex: topIdx,
            x: round2(startX),
            y: round2(topSlotY),
            trimW: round2(drawW),
            trimH: round2(drawH),
            rotate: rotateDeg,
            scale,
            block: 'primary',
            punchMarginMm,
            punchEdge: 'top',
            clipBleed: {
              top: 0,
              right: bleedMm * scale,
              bottom: bleedMm * scale,
              left: bleedMm * scale,
            },
          });
        }
        if (bottomIdx >= 0) {
          placements.push({
            pageIndex: bottomIdx,
            x: round2(startX),
            y: round2(bottomSlotY),
            trimW: round2(drawW),
            trimH: round2(drawH),
            rotate: rotateDeg,
            scale,
            block: 'primary',
            punchMarginMm,
            punchEdge: 'top',
            clipBleed: {
              top: 0,
              right: bleedMm * scale,
              bottom: bleedMm * scale,
              left: bleedMm * scale,
            },
          });
        }

        sheets.push({
          index: sheets.length,
          physicalSheet: k + 1,
          side: sideLabel,
          placements,
          marks: [],
          foldMarksMm,
          foldLinesMm,
          slitLineMm: null,
          punchMarginMm,
          punchZonesMm: [
            { x: round2(startX), y: round2(blockStartY), width: round2(drawW), height: round2(punchMarginMm) },
            { x: round2(startX), y: round2(splitY), width: round2(drawW), height: round2(punchMarginMm) },
          ],
          slugText: `PrintKit | Wire-O Top-Bound (Punch ${punchMarginMm}mm) | To ${k + 1}/${physicalSheets} (${sideLabel})`,
        });
      };

      buildVerticalSide(fTop, fBottom, 'Front', 0);
      buildVerticalSide(bTop, bBottom, 'Back', flipBack180 ? 180 : 0);
    }

    return {
      bookletStyle,
      bookletBinding,
      brochureFoldType: null,
      pagesPerSignature: 4,
      punchMarginMm,
      flipBack180,
      sheetDim,
      sheets,
      foldMarksMm,
      foldLinesMm,
      slitLineMm: null,
      duplexGuide,
      warnings,
      summary: {
        totalSheets: sheets.length,
        physicalSheets,
        itemsPerSheet: 2,
        paddedPages: padded,
        punchMarginMm,
        utilizationPct: Math.min(100, round2(((2 * drawW * drawH) / (sheetDim.width * sheetDim.height)) * 100)),
        trimW: round2(trimW),
        trimH: round2(trimH),
        primaryCount: 2,
        secondaryCount: 0,
      },
    };
  }

  // =========================================================================
  // 4. PERFECT BOUND (4/8/12/16/20/24/32p signatures) / SADDLE STITCH / WIRE-O LEFT-RIGHT
  // =========================================================================
  const unitPages = bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND ? pagesPerSignature : 4;
  const padded =
    bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND
      ? (fillLastSaddle ? Math.ceil(numPages / pagesPerSignature) * pagesPerSignature : Math.ceil(numPages / 4) * 4)
      : Math.ceil(numPages / 4) * 4;
  const physicalSheets = Math.max(1, padded / 4);
  const signatureCount =
    bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND
      ? Math.max(1, Math.ceil(padded / pagesPerSignature))
      : 1;

  // Creep > 2mm safety warning
  const maxSheetsInOneSig = bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND
    ? Math.max(1, pagesPerSignature / 4)
    : physicalSheets;
  const totalCreepMm = round2((maxSheetsInOneSig - 1) * creepMm);
  if (totalCreepMm > 2.0 && bookletStyle !== EXTENDED_BOOKLET_STYLES.WIRE_O) {
    warnings.push(
      `Tổng bù đẩy trang Creep = ${totalCreepMm} mm (> 2 mm) — nên chuyển sang May chỉ chia tép nhỏ hơn (vd tép 3 tờ = 12 trang) hoặc Đóng keo gáy.`
    );
  }

  const halfAvailW = availW / 2;
  const scaleX = halfAvailW / trimW;
  const scaleY = availH / trimH;
  const scale = keepOriginalSize ? Math.min(1, scaleX, scaleY) : Math.min(scaleX, scaleY);
  const drawW = trimW * scale;
  const drawH = trimH * scale;
  const spineX = round2(effMargins.left + availW / 2);
  const topY = round2(effMargins.top + (availH - drawH) / 2);

  const foldMarksMm = [spineX];
  const foldLinesMm = [
    {
      axis: 'vertical',
      x1: spineX,
      y1: topY,
      x2: spineX,
      y2: round2(topY + drawH),
      style: 'dashed',
    },
  ];

  if (bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND && numPages % pagesPerSignature !== 0) {
    warnings.push(
      `Đóng keo tép ${pagesPerSignature} trang: tự bù ${padded - numPages} trang trắng thành ${padded} trang (${signatureCount} tép).`
    );
  }

  for (let k = 0; k < physicalSheets; k++) {
    let fLeft;
    let fRight;
    let bLeft;
    let bRight;
    let creepShift = 0;
    let signatureIndex = 1;

    if (bookletStyle === EXTENDED_BOOKLET_STYLES.WIRE_O) {
      const K = physicalSheets;
      fLeft = 2 * k + 1;
      fRight = 2 * K + 2 * k + 1;
      bLeft = 2 * K + 2 * k + 2;
      bRight = 2 * k + 2;
    } else if (bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND) {
      const sheetsPerSig = pagesPerSignature / 4;
      const sigIdx = Math.floor(k / sheetsPerSig);
      const kInSig = k % sheetsPerSig;
      const sigBase = sigIdx * pagesPerSignature;
      signatureIndex = sigIdx + 1;
      fLeft = sigBase + (pagesPerSignature - 2 * kInSig);
      fRight = sigBase + (2 * kInSig + 1);
      bLeft = sigBase + (2 * kInSig + 2);
      bRight = sigBase + (pagesPerSignature - 2 * kInSig - 1);
      creepShift = kInSig * creepMm;
    } else {
      fLeft = padded - 2 * k;
      fRight = 2 * k + 1;
      bLeft = 2 * k + 2;
      bRight = padded - 2 * k - 1;
      creepShift = k * creepMm;
    }

    if (bookletBinding === 'right' && bookletStyle !== EXTENDED_BOOKLET_STYLES.WIRE_O) {
      [fLeft, fRight] = [fRight, fLeft];
      [bLeft, bRight] = [bRight, bLeft];
    }

    const buildSide = (leftNum, rightNum, sideLabel) => {
      const placements = [];
      const leftIdx = resolveBookletPageIdx(leftNum, padded);
      const rightIdx = resolveBookletPageIdx(rightNum, padded);

      const signedCreep = creepDirection === CREEP_DIRECTIONS.OUTWARD ? -creepShift : creepShift;
      if (leftIdx >= 0) {
        placements.push({
          pageIndex: leftIdx,
          x: round2(spineX - drawW + signedCreep),
          y: topY,
          trimW: round2(drawW),
          trimH: round2(drawH),
          rotate: 0,
          scale,
          block: 'primary',
          clipBleed: { top: bleedMm * scale, right: 0, bottom: bleedMm * scale, left: bleedMm * scale },
        });
      }
      if (rightIdx >= 0) {
        placements.push({
          pageIndex: rightIdx,
          x: round2(spineX - signedCreep),
          y: topY,
          trimW: round2(drawW),
          trimH: round2(drawH),
          rotate: 0,
          scale,
          block: 'primary',
          clipBleed: { top: bleedMm * scale, right: bleedMm * scale, bottom: bleedMm * scale, left: 0 },
        });
      }

      const modeLabel =
        bookletStyle === EXTENDED_BOOKLET_STYLES.WIRE_O
          ? 'Wire-O Gay xoan'
          : bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND
          ? `Dong keo Tep ${unitPages}p (Tep ${signatureIndex}/${signatureCount})`
          : 'Bam kim';

      const sheetsPerSigForMark = bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND ? pagesPerSignature / 4 : physicalSheets;
      const isOutermostFrontOfSig =
        sideLabel === 'Front' &&
        signatureCount > 1 &&
        (k % sheetsPerSigForMark === 0);
      const collationMarkMm = isOutermostFrontOfSig
        ? {
            xMm: spineX,
            yMm: round2(topY + 12 + ((signatureIndex - 1) % 16) * 5.5),
            widthMm: 1.5,
            heightMm: 5.0,
            signatureIndex,
          }
        : null;

      sheets.push({
        index: sheets.length,
        physicalSheet: k + 1,
        signatureIndex,
        side: sideLabel,
        creepDirection,
        totalCreepMm,
        placements,
        marks: [],
        foldMarksMm,
        foldLinesMm,
        collationMarkMm,
        slitLineMm: null,
        slugText: `PrintKit | ${modeLabel} | To ${k + 1}/${physicalSheets} (${sideLabel}) | ${sheetDim.width}x${sheetDim.height}mm`,
      });
    };

    buildSide(fLeft, fRight, 'Front');
    buildSide(bLeft, bRight, 'Back');
  }

  return {
    bookletStyle,
    bookletBinding,
    brochureFoldType: null,
    pagesPerSignature: unitPages,
    signatureCount,
    sheetDim,
    sheets,
    foldMarksMm,
    foldLinesMm,
    slitLineMm: null,
    duplexGuide,
    warnings,
    summary: {
      totalSheets: sheets.length,
      physicalSheets,
      signatureCount,
      pagesPerSignature: unitPages,
      paddedPages: padded,
      itemsPerSheet: 2,
      utilizationPct: Math.min(100, round2(((2 * drawW * drawH) / (sheetDim.width * sheetDim.height)) * 100)),
      trimW: round2(trimW),
      trimH: round2(trimH),
      primaryCount: 2,
      secondaryCount: 0,
    },
  };
}

/**
 * Compute per-edge bleed dimensions for a booklet page.
 * Guarantees 0 mm bleed on the spine edge (preventing cross-page color bleed across the fold)
 * while preserving/extending bleedMm on the 3 outer edges (Head, Foot, Fore-edge).
 */
export function computeBookletPageBleedBox({
  trimWmm,
  trimHmm,
  bleedMm = 2,
  spineSide = 'left',
  bleedMode = BOOKLET_BLEED_MODES.DOCUMENT,
  spineMarginMm = 0,
} = {}) {
  const safeTrimW = Math.max(10, Number(trimWmm) || 148);
  const safeTrimH = Math.max(10, Number(trimHmm) || 210);
  const safeSpineMargin = Math.max(0, Number(spineMarginMm) || 0);
  const effectiveBleed = bleedMode === BOOKLET_BLEED_MODES.NONE ? 0 : Math.max(0, Number(bleedMm) || 0);

  const side = String(spineSide || 'left').toLowerCase();
  const leftMm = side === 'left' ? 0 : effectiveBleed;
  const rightMm = side === 'right' ? 0 : effectiveBleed;
  const topMm = side === 'top' ? 0 : effectiveBleed;
  const bottomMm = side === 'bottom' ? 0 : effectiveBleed;

  return {
    bleedMode,
    spineSide: side,
    trimWmm: round2(safeTrimW),
    trimHmm: round2(safeTrimH),
    topMm: round2(topMm),
    bottomMm: round2(bottomMm),
    leftMm: round2(leftMm),
    rightMm: round2(rightMm),
    spineClipMm: 0,
    spineMarginMm: round2(safeSpineMargin),
    bleedWidthMm: round2(safeTrimW + leftMm + rightMm),
    bleedHeightMm: round2(safeTrimH + topMm + bottomMm),
    autoExtendOuter3Edges: bleedMode === BOOKLET_BLEED_MODES.AUTO_EXTEND_3EDGE && effectiveBleed > 0,
  };
}

/**
 * Automatically extend bleed outward on the 3 outer edges (Head, Foot, Fore-edge)
 * of each page in a booklet PDF using crisp vector-mirror edge strips, while keeping
 * the spine edge strictly at 0 mm so left & right pages never bleed onto each other.
 */
export async function applyBooklet3EdgeBleedPdf(
  sourcePdfBytes,
  { bleedMm = 2, binding = 'left', spineMarginMm = 0 } = {}
) {
  const safeBleedMm = Math.max(0, Number(bleedMm) || 0);
  const bytes = sourcePdfBytes instanceof Uint8Array ? sourcePdfBytes : new Uint8Array(sourcePdfBytes);
  if (safeBleedMm <= 0) return bytes;

  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const outDoc = await PDFDocument.create();
  const pageCount = srcDoc.getPageCount();
  const bleedPt = safeBleedMm * MM_TO_PT;
  const bindingNorm = String(binding || 'left').toLowerCase();

  for (let i = 0; i < pageCount; i++) {
    const srcPage = srcDoc.getPage(i);
    const { width: trimW, height: trimH } = srcPage.getSize();
    const isOddPage = i % 2 === 0; // 1-based page 1, 3, 5...

    // Determine which edge is the spine for this page
    let spineSide;
    if (bindingNorm === 'top') {
      spineSide = isOddPage ? 'top' : 'bottom';
    } else if (bindingNorm === 'right') {
      spineSide = isOddPage ? 'right' : 'left';
    } else {
      // Standard left-bound book: odd pages (right-hand) have spine on left; even pages (left-hand) have spine on right
      spineSide = isOddPage ? 'left' : 'right';
    }

    const leftB = spineSide === 'left' ? 0 : bleedPt;
    const rightB = spineSide === 'right' ? 0 : bleedPt;
    const topB = spineSide === 'top' ? 0 : bleedPt;
    const bottomB = spineSide === 'bottom' ? 0 : bleedPt;

    const newW = trimW + leftB + rightB;
    const newH = trimH + topB + bottomB;
    const outPage = outDoc.addPage([newW, newH]);
    const embedded = await outDoc.embedPage(srcPage);

    // Draw mirrored outer bleed strips first (underneath main page)
    // Top mirror
    if (topB > 0) {
      outPage.pushOperators(
        pushGraphicsState(),
        concatTransformationMatrix(1, 0, 0, -1, leftB, bottomB + 2 * trimH)
      );
      outPage.drawPage(embedded, { x: 0, y: 0, width: trimW, height: trimH });
      outPage.pushOperators(popGraphicsState());
    }
    // Bottom mirror
    if (bottomB > 0) {
      outPage.pushOperators(
        pushGraphicsState(),
        concatTransformationMatrix(1, 0, 0, -1, leftB, bottomB)
      );
      outPage.drawPage(embedded, { x: 0, y: 0, width: trimW, height: trimH });
      outPage.pushOperators(popGraphicsState());
    }
    // Left outer mirror (when spine is NOT left)
    if (leftB > 0) {
      outPage.pushOperators(
        pushGraphicsState(),
        concatTransformationMatrix(-1, 0, 0, 1, leftB, bottomB)
      );
      outPage.drawPage(embedded, { x: 0, y: 0, width: trimW, height: trimH });
      outPage.pushOperators(popGraphicsState());
    }
    // Right outer mirror (when spine is NOT right)
    if (rightB > 0) {
      outPage.pushOperators(
        pushGraphicsState(),
        concatTransformationMatrix(-1, 0, 0, 1, leftB + 2 * trimW, bottomB)
      );
      outPage.drawPage(embedded, { x: 0, y: 0, width: trimW, height: trimH });
      outPage.pushOperators(popGraphicsState());
    }

    // Draw crisp original page on top at exact TrimBox origin (leftB, bottomB)
    outPage.drawPage(embedded, { x: leftB, y: bottomB, width: trimW, height: trimH });

    outPage.setTrimBox(leftB, bottomB, trimW, trimH);
    outPage.setBleedBox(0, 0, newW, newH);
  }

  return await outDoc.save();
}

/**
 * Automatically stamp Vietnamese UTF-8 page numbers onto booklet interior pages,
 * skipping cover pages when configured.
 */
export async function applyBookletPageNumbersPdf(
  sourcePdfBytes,
  {
    startNumber = 1,
    skipFrontPages = 0,
    skipBackPages = 0,
    prefix = '',
    position = 'bottomCenter', // 'bottomCenter' | 'bottomOuter'
    fontKey = 'roboto-regular',
    fontSizePt = 9,
    marginMm = 8,
  } = {}
) {
  const bytes = sourcePdfBytes instanceof Uint8Array ? sourcePdfBytes : new Uint8Array(sourcePdfBytes);
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const total = doc.getPageCount();
  const font = await embedVietnameseFont(doc, fontKey);
  const marginPt = Math.max(3, Number(marginMm) || 8) * MM_TO_PT;
  const sizePt = Math.max(6, Math.min(24, Number(fontSizePt) || 9));
  const lastNumberedIdx = total - 1 - Math.max(0, Number(skipBackPages) || 0);

  let seq = Math.max(1, Math.round(Number(startNumber) || 1));
  for (let i = Math.max(0, Number(skipFrontPages) || 0); i <= lastNumberedIdx; i++) {
    const page = doc.getPage(i);
    const { width } = page.getSize();
    const label = normalizeVietnamesePdfText(`${prefix}${seq}`);
    const textW = font.widthOfTextAtSize(label, sizePt);
    const isOddBodyPage = (seq % 2) === 1;

    let x;
    if (position === 'bottomOuter') {
      x = isOddBodyPage ? Math.max(marginPt, width - marginPt - textW) : marginPt;
    } else {
      x = Math.max(marginPt, (width - textW) / 2);
    }

    page.drawText(label, {
      x,
      y: marginPt,
      size: sizePt,
      font,
      color: rgb(0.15, 0.15, 0.15),
    });
    seq++;
  }

  return await doc.save();
}

/**
 * Split a combined book PDF into separate Body (`Ruột.pdf`) and Cover (`Bìa.pdf`) PDFs.
 */
export async function splitBookletBodyAndCoverPdf(
  sourcePdfBytes,
  { coverFrontCount = 2, coverBackCount = 2 } = {}
) {
  const bytes = sourcePdfBytes instanceof Uint8Array ? sourcePdfBytes : new Uint8Array(sourcePdfBytes);
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const total = srcDoc.getPageCount();
  const frontC = Math.max(0, Math.min(total, Number(coverFrontCount) || 0));
  const backC = Math.max(0, Math.min(total - frontC, Number(coverBackCount) || 0));

  const coverIndices = [
    ...Array.from({ length: frontC }, (_, i) => i),
    ...Array.from({ length: backC }, (_, i) => total - backC + i),
  ];
  const coverSet = new Set(coverIndices);
  const bodyIndices = Array.from({ length: total }, (_, i) => i).filter((i) => !coverSet.has(i));

  const bodyDoc = await PDFDocument.create();
  if (bodyIndices.length > 0) {
    const copied = await bodyDoc.copyPages(srcDoc, bodyIndices);
    copied.forEach((p) => bodyDoc.addPage(p));
  }

  const coverDoc = await PDFDocument.create();
  if (coverIndices.length > 0) {
    const copied = await coverDoc.copyPages(srcDoc, coverIndices);
    copied.forEach((p) => coverDoc.addPage(p));
  }

  return {
    bodyBytes: bodyIndices.length > 0 ? await bodyDoc.save() : null,
    coverBytes: coverIndices.length > 0 ? await coverDoc.save() : null,
    bodyPageCount: bodyIndices.length,
    coverPageCount: coverIndices.length,
  };
}
