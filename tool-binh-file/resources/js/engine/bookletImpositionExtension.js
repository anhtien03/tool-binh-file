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

import {
  PDFDocument,
  StandardFonts,
  cmyk,
  degrees,
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
  rectangle,
  clip,
  endPath,
  rgb,
} from 'pdf-lib';
import { getSheetDimensionsMm, generateSheetMarks, MM_TO_PT } from './impositionEngine.js';
import { embedVietnameseFont, normalizeVietnamesePdfText } from './pdfFontRegistry.js';

export const TWO_UP_BOOKLET_MODES = Object.freeze({
  OFF: 'off',
  REPEAT_2UP: 'repeat_2up',
  CUT_STACK_2UP: 'cut_stack_2up',
});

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
  ROLL_4: 'roll4',
  DOUBLE_PARALLEL: 'doubleParallel',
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

  const rawTwoUpMode = String(cfg.twoUpBookletMode ?? cfg.twoUpMode ?? TWO_UP_BOOKLET_MODES.OFF);
  const twoUpMode = Object.values(TWO_UP_BOOKLET_MODES).includes(rawTwoUpMode)
    ? rawTwoUpMode
    : TWO_UP_BOOKLET_MODES.OFF;
  const clampedSpineMillingMm = Math.max(0, Math.min(8, Number(cfg.spineMillingMm) || 0));
  const spineMillingMm =
    bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND ? round2(clampedSpineMillingMm) : 0;
  const spineMarginMm = Math.max(0, Number(cfg.spineMarginMm) || 0);
  const drawSignatureSpineMarks =
    cfg.drawSignatureSpineMarks !== undefined ? Boolean(cfg.drawSignatureSpineMarks) : true;

  const sheetDim = resolveSheetDim({ ...cfg, orientation });
  const effMargins = normalizeMargins(cfg.margins);
  const availW = Math.max(10, sheetDim.width - effMargins.left - effMargins.right);
  const availH = Math.max(10, sheetDim.height - effMargins.top - effMargins.bottom);

  const buildMarksForSheet = (placements, dim = sheetDim) =>
    generateSheetMarks(placements, dim.width, dim.height, {
      markStyle: cfg.markStyle || 'western',
      markLength: cfg.markLength ?? 5,
      markOffset: cfg.markOffset ?? 3,
      bleedMm,
      registrationMarks: Boolean(cfg.registrationMarks),
    });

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
          marks: buildMarksForSheet(placements),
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
      spineMillingMm: 0,
      drawSignatureSpineMarks,
      twoUpActive: false,
      twoUpMode,
      twoUpBookletMode: twoUpMode,
      twoUpCannotFitReason:
        twoUpMode !== TWO_UP_BOOKLET_MODES.OFF
          ? 'Chế độ ghép 2 cuốn/tờ (2-Up) chỉ áp dụng cho Đóng ghim lồng và Đóng keo gáy.'
          : null,
      centerSplitLineMm: null,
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
        marks: buildMarksForSheet(placements),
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
      spineMillingMm: 0,
      drawSignatureSpineMarks,
      twoUpActive: false,
      twoUpMode,
      twoUpBookletMode: twoUpMode,
      twoUpCannotFitReason:
        twoUpMode !== TWO_UP_BOOKLET_MODES.OFF
          ? 'Chế độ ghép 2 cuốn/tờ (2-Up) chỉ áp dụng cho Đóng ghim lồng và Đóng keo gáy.'
          : null,
      centerSplitLineMm: null,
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
  // 2. BROCHURE FOLDING (Bifold, Trifold C, Trifold Z, Gatefold, Roll-4, Double Parallel)
  // =========================================================================
  if (bookletStyle === EXTENDED_BOOKLET_STYLES.BROCHURE) {
    const foldType = Object.values(BROCHURE_FOLD_TYPES).includes(brochureFoldType)
      ? brochureFoldType
      : BROCHURE_FOLD_TYPES.TRIFOLD_C;

    const flatW = availW;
    const flatH = availH;
    let rollInCompMm =
      foldType === BROCHURE_FOLD_TYPES.TRIFOLD_C || foldType === BROCHURE_FOLD_TYPES.GATEFOLD
        ? Math.max(0, Number(cfg.rollInCompMm ?? 2))
        : foldType === BROCHURE_FOLD_TYPES.ROLL_4
        ? 2
        : foldType === BROCHURE_FOLD_TYPES.DOUBLE_PARALLEL
        ? 1.5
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
    } else if (foldType === BROCHURE_FOLD_TYPES.ROLL_4) {
      // ROLL_4 (Gấp 4 cuộn): outer 2 panels full width W, panel 3 = W - 2mm, inner tuck panel 4 = W - 4mm
      panelsPerSide = 4;
      const fullW = (flatW + 6) / 4;
      const panel3W = Math.max(10, fullW - 2);
      const panel4W = Math.max(10, fullW - 4);
      // Outside (Front): [Tuck Panel 4 (W-4), Roll Panel 3 (W-2), Back Cover (W), Front Cover (W)]
      frontWidths = [panel4W, panel3W, fullW, fullW];
      // Inside (Back): mirrored horizontally so all 3 crease lines align back-to-back
      backWidths = [fullW, fullW, panel3W, panel4W];
      frontOrder = [6, 7, 8, 1];
      backOrder = [2, 3, 4, 5];
    } else if (foldType === BROCHURE_FOLD_TYPES.DOUBLE_PARALLEL) {
      // DOUBLE_PARALLEL (Gấp 4 song song): outer 2 panels W, inner 2 panels W - 1.5mm and W - 2.5mm
      panelsPerSide = 4;
      const fullW = (flatW + 4) / 4;
      const inner1W = Math.max(10, fullW - 1.5);
      const inner2W = Math.max(10, fullW - 2.5);
      // Outside (Front): [Innermost Panel (W-2.5), Inner Panel (W-1.5), Back Cover (W), Front Cover (W)]
      frontWidths = [inner2W, inner1W, fullW, fullW];
      // Inside (Back): mirrored horizontally so all 3 crease lines align back-to-back
      backWidths = [fullW, fullW, inner1W, inner2W];
      frontOrder = [6, 7, 8, 1];
      backOrder = [2, 3, 4, 5];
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
          marks: buildMarksForSheet(placements),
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
      backFoldMarksMm: backFoldMarks,
      foldLinesMm: buildFoldLines(frontFoldMarks),
      backFoldLinesMm: buildFoldLines(backFoldMarks),
      slitLineMm: null,
      spineMillingMm: 0,
      drawSignatureSpineMarks,
      twoUpActive: false,
      twoUpMode,
      twoUpBookletMode: twoUpMode,
      twoUpCannotFitReason:
        twoUpMode !== TWO_UP_BOOKLET_MODES.OFF
          ? 'Chế độ ghép 2 cuốn/tờ (2-Up) chỉ áp dụng cho Đóng ghim lồng và Đóng keo gáy.'
          : null,
      centerSplitLineMm: null,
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
        fullPanelWidthMm: round2(Math.max(...frontWidths)),
        panelWidthsMm: frontWidths.map(round2),
        backPanelWidthsMm: backWidths.map(round2),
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
          marks: buildMarksForSheet(placements),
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
      spineMillingMm: 0,
      drawSignatureSpineMarks,
      twoUpActive: false,
      twoUpMode,
      twoUpBookletMode: twoUpMode,
      twoUpCannotFitReason:
        twoUpMode !== TWO_UP_BOOKLET_MODES.OFF
          ? 'Chế độ ghép 2 cuốn/tờ (2-Up) chỉ áp dụng cho Đóng ghim lồng và Đóng keo gáy.'
          : null,
      centerSplitLineMm: null,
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
  //    + Spine Milling Allowance (0..8mm) + 2-Up Gang Booklet (repeat_2up / cut_stack_2up)
  // =========================================================================
  const unitPages = bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND ? pagesPerSignature : 4;
  const padded =
    bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND
      ? (fillLastSaddle ? Math.ceil(numPages / pagesPerSignature) * pagesPerSignature : Math.ceil(numPages / 4) * 4)
      : Math.ceil(numPages / 4) * 4;
  const singleUpPhysicalSheets = Math.max(1, padded / 4);
  const signatureCount =
    bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND
      ? Math.max(1, Math.ceil(padded / pagesPerSignature))
      : 1;

  // Creep > 2mm safety warning
  const maxSheetsInOneSig = bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND
    ? Math.max(1, pagesPerSignature / 4)
    : singleUpPhysicalSheets;
  const totalCreepMm = round2((maxSheetsInOneSig - 1) * creepMm);
  if (totalCreepMm > 2.0 && bookletStyle !== EXTENDED_BOOKLET_STYLES.WIRE_O) {
    warnings.push(
      `Tổng bù đẩy trang Creep = ${totalCreepMm} mm (> 2 mm) — nên chuyển sang May chỉ chia tép nhỏ hơn (vd tép 3 tờ = 12 trang) hoặc Đóng keo gáy.`
    );
  }

  if (bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND && numPages % pagesPerSignature !== 0) {
    warnings.push(
      `Đóng keo tép ${pagesPerSignature} trang: tự bù ${padded - numPages} trang trắng thành ${padded} trang (${signatureCount} tép).`
    );
  }

  // Precompute all logical single-up spreads (0 .. singleUpPhysicalSheets - 1)
  const sheetsPerSigForMark =
    bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND ? pagesPerSignature / 4 : singleUpPhysicalSheets;
  const logicalSpreads = [];
  for (let k = 0; k < singleUpPhysicalSheets; k++) {
    let fLeft;
    let fRight;
    let bLeft;
    let bRight;
    let creepShift = 0;
    let signatureIndex = 1;

    if (bookletStyle === EXTENDED_BOOKLET_STYLES.WIRE_O) {
      const K = singleUpPhysicalSheets;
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

    logicalSpreads.push({
      k,
      signatureIndex,
      isOutermostOfSig: k % sheetsPerSigForMark === 0,
      fLeft,
      fRight,
      bLeft,
      bRight,
      creepShift,
    });
  }

  const spineHalfOffset = spineMarginMm + spineMillingMm;

  // Evaluate 2-Up Gang Booklet feasibility (for saddleStitch and perfectBound)
  const supportsTwoUp =
    bookletStyle === EXTENDED_BOOKLET_STYLES.SADDLE_STITCH ||
    bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND;
  const reqSpreadW = round2(2 * trimW + 2 * spineHalfOffset);
  const reqSpreadH = round2(trimH);
  const minTwoUpWidthMm = round2(reqSpreadW + 4);
  const minTwoUpHeightMm = round2(2 * reqSpreadH + 8);
  const fitsTwoUpDim = (w, h) => w + 0.01 >= minTwoUpWidthMm && h + 0.01 >= minTwoUpHeightMm;

  let activeSheetDim = sheetDim;
  let activeDuplexGuide = duplexGuide;
  let twoUpActive = false;
  let twoUpCannotFitReason = null;
  let centerSplitLineMm = null;

  if (twoUpMode !== TWO_UP_BOOKLET_MODES.OFF) {
    if (!supportsTwoUp) {
      twoUpCannotFitReason =
        'Chế độ ghép 2 cuốn/tờ (2-Up) chỉ áp dụng cho Đóng ghim lồng (Saddle Stitch) và Đóng keo gáy (Perfect Bound).';
      warnings.push(twoUpCannotFitReason);
    } else if (fitsTwoUpDim(sheetDim.width, sheetDim.height)) {
      twoUpActive = true;
    } else if (!cfg.lockOrientation && fitsTwoUpDim(sheetDim.height, sheetDim.width)) {
      activeSheetDim = { width: sheetDim.height, height: sheetDim.width };
      activeDuplexGuide = getDuplexFlipInstruction({
        bookletStyle,
        bookletBinding,
        orientation: activeSheetDim.width >= activeSheetDim.height ? 'landscape' : 'portrait',
      });
      twoUpActive = true;
    } else {
      twoUpCannotFitReason = `Khổ giấy hiện tại (${round2(sheetDim.width)} × ${round2(sheetDim.height)} mm) quá nhỏ để ghép 2 cuốn/tờ — cần khổ tối thiểu ${minTwoUpWidthMm} × ${minTwoUpHeightMm} mm (chiều cao >= 2 × ${reqSpreadH} + 8 mm). Đã giữ bình 1 cuốn/tờ.`;
      warnings.push(twoUpCannotFitReason);
    }
  }

  const computeCollationMark = (sigIdx, slotTopYMm, slotDrawHMm, centerXMm, twoUpSlot = 'single') => {
    const stepPitchMm = 7.0;
    const usableTrackMm = Math.max(7.0, slotDrawHMm - 22);
    const maxSteps = Math.max(1, Math.floor(usableTrackMm / stepPitchMm));
    const yMm = round2(slotTopYMm + 10 + ((sigIdx - 1) % maxSteps) * stepPitchMm);
    return {
      xMm: centerXMm,
      yMm,
      widthMm: 2.5,
      heightMm: 7.0,
      signatureIndex: sigIdx,
      label: `T${sigIdx}`,
      spreadTopYMm: round2(slotTopYMm),
      spreadBottomYMm: round2(slotTopYMm + slotDrawHMm),
      twoUpSlot,
    };
  };

  if (twoUpActive) {
    const sheetWmm = activeSheetDim.width;
    const sheetHmm = activeSheetDim.height;
    const halfH = sheetHmm / 2;
    centerSplitLineMm = {
      x1: 0,
      y1: round2(halfH),
      x2: round2(sheetWmm),
      y2: round2(halfH),
    };

    const scale = 1;
    const drawW = trimW;
    const drawH = trimH;
    const spineX = round2(sheetWmm / 2);
    const topSlotY = round2((halfH - drawH) / 2);
    const bottomSlotY = round2(halfH + (halfH - drawH) / 2);
    const centerHalfGap = Math.max(0, round2(halfH - (topSlotY + drawH)));
    const centerEdgeBleed = round2(Math.min(bleedMm, centerHalfGap));
    const innerSpineBleed = spineMillingMm > 0 ? round2(Math.min(bleedMm, spineMillingMm)) : 0;

    const pairList =
      twoUpMode === TWO_UP_BOOKLET_MODES.REPEAT_2UP
        ? logicalSpreads.map((sp) => ({ top: sp, bottom: sp }))
        : Array.from({ length: Math.ceil(singleUpPhysicalSheets / 2) }, (_, p) => ({
            top: logicalSpreads[p],
            bottom: logicalSpreads[Math.ceil(singleUpPhysicalSheets / 2) + p] || null,
          }));

    const physicalSheets = pairList.length;
    const foldMarksMm = [spineX];

    for (let p = 0; p < physicalSheets; p++) {
      const pair = pairList[p];

      const buildTwoUpSide = (sideLabel) => {
        const placements = [];
        const foldLinesMm = [];
        const millingZonesMm = [];
        const collationMarksMm = [];

        const appendSpreadSlot = (sp, slotY, twoUpSlot) => {
          if (!sp) return;
          const leftNum = sideLabel === 'Front' ? sp.fLeft : sp.bLeft;
          const rightNum = sideLabel === 'Front' ? sp.fRight : sp.bRight;
          const leftIdx = resolveBookletPageIdx(leftNum, padded);
          const rightIdx = resolveBookletPageIdx(rightNum, padded);
          const signedCreep = creepDirection === CREEP_DIRECTIONS.OUTWARD ? -sp.creepShift : sp.creepShift;

          const topBleed = twoUpSlot === 'bottom' ? centerEdgeBleed : bleedMm;
          const bottomBleed = twoUpSlot === 'top' ? centerEdgeBleed : bleedMm;

          if (leftIdx >= 0) {
            placements.push({
              pageIndex: leftIdx,
              x: round2(spineX - drawW - spineHalfOffset + signedCreep),
              y: slotY,
              trimW: round2(drawW),
              trimH: round2(drawH),
              rotate: 0,
              scale,
              block: 'primary',
              twoUpSlot,
              logicalSheet: sp.k + 1,
              signatureIndex: sp.signatureIndex,
              clipBleed: {
                top: topBleed,
                right: innerSpineBleed,
                bottom: bottomBleed,
                left: bleedMm,
              },
            });
          }
          if (rightIdx >= 0) {
            placements.push({
              pageIndex: rightIdx,
              x: round2(spineX + spineHalfOffset - signedCreep),
              y: slotY,
              trimW: round2(drawW),
              trimH: round2(drawH),
              rotate: 0,
              scale,
              block: 'primary',
              twoUpSlot,
              logicalSheet: sp.k + 1,
              signatureIndex: sp.signatureIndex,
              clipBleed: {
                top: topBleed,
                right: bleedMm,
                bottom: bottomBleed,
                left: innerSpineBleed,
              },
            });
          }

          foldLinesMm.push({
            axis: 'vertical',
            x1: spineX,
            y1: slotY,
            x2: spineX,
            y2: round2(slotY + drawH),
            style: 'dashed',
          });

          if (spineMillingMm > 0) {
            millingZonesMm.push({
              centerXMm: spineX,
              leftXMm: round2(spineX - spineMillingMm),
              rightXMm: round2(spineX + spineMillingMm),
              widthMm: round2(2 * spineMillingMm),
              topYMm: slotY,
              bottomYMm: round2(slotY + drawH),
              twoUpSlot,
            });
          }

          if (
            sideLabel === 'Front' &&
            sp.isOutermostOfSig &&
            bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND &&
            drawSignatureSpineMarks
          ) {
            collationMarksMm.push(
              computeCollationMark(sp.signatureIndex, slotY, drawH, spineX, twoUpSlot)
            );
          }
        };

        appendSpreadSlot(pair.top, topSlotY, 'top');
        appendSpreadSlot(pair.bottom, bottomSlotY, 'bottom');

        const modeTag =
          twoUpMode === TWO_UP_BOOKLET_MODES.CUT_STACK_2UP ? '2-Up Cut&Stack' : '2-Up Repeat';
        const styleTag =
          bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND
            ? `Dong keo Tep ${unitPages}p`
            : 'Bam kim';

        sheets.push({
          index: sheets.length,
          physicalSheet: p + 1,
          signatureIndex: pair.top.signatureIndex,
          bottomSignatureIndex: pair.bottom ? pair.bottom.signatureIndex : null,
          side: sideLabel,
          twoUpActive: true,
          twoUpMode,
          centerSplitLineMm,
          spineMillingMm,
          spineMarginMm: round2(spineMarginMm),
          millingZoneMm: millingZonesMm[0] || null,
          millingZonesMm,
          creepDirection,
          totalCreepMm,
          placements,
          marks: buildMarksForSheet(placements, activeSheetDim),
          foldMarksMm,
          foldLinesMm,
          collationMarkMm: collationMarksMm[0] || null,
          collationMarksMm,
          slitLineMm: null,
          slugText: `PrintKit | ${styleTag} (${modeTag}) | To ${p + 1}/${physicalSheets} (${sideLabel}) | ${sheetWmm}x${sheetHmm}mm`,
        });
      };

      buildTwoUpSide('Front');
      buildTwoUpSide('Back');
    }

    const placedPagesPerSide = 4;
    const totalFormArea = placedPagesPerSide * drawW * drawH;
    return {
      bookletStyle,
      bookletBinding,
      brochureFoldType: null,
      pagesPerSignature: unitPages,
      signatureCount,
      spineMillingMm,
      spineMarginMm: round2(spineMarginMm),
      drawSignatureSpineMarks,
      twoUpActive: true,
      twoUpMode,
      twoUpBookletMode: twoUpMode,
      twoUpCannotFitReason: null,
      centerSplitLineMm,
      sheetDim: activeSheetDim,
      sheets,
      foldMarksMm,
      foldLinesMm: sheets[0]?.foldLinesMm || [],
      slitLineMm: null,
      duplexGuide: activeDuplexGuide,
      warnings,
      summary: {
        totalSheets: sheets.length,
        physicalSheets,
        singleUpPhysicalSheets,
        bookletCopiesPerRun: twoUpMode === TWO_UP_BOOKLET_MODES.REPEAT_2UP ? 2 : 1,
        signatureCount,
        pagesPerSignature: unitPages,
        paddedPages: padded,
        spineMillingMm,
        twoUpActive: true,
        twoUpMode,
        itemsPerSheet: 4,
        utilizationPct: Math.min(100, round2((totalFormArea / (sheetWmm * sheetHmm)) * 100)),
        trimW: round2(trimW),
        trimH: round2(trimH),
        primaryCount: 4,
        secondaryCount: 0,
      },
    };
  }

  // Standard 1-Up Saddle Stitch / Perfect Bound / Wire-O Left-Right
  const physicalSheets = singleUpPhysicalSheets;
  const halfAvailW = availW / 2;
  const scaleX = halfAvailW / trimW;
  const scaleY = availH / trimH;
  const scale = keepOriginalSize ? Math.min(1, scaleX, scaleY) : Math.min(scaleX, scaleY);
  const drawW = trimW * scale;
  const drawH = trimH * scale;
  const spineX = round2(effMargins.left + availW / 2);
  const topY = round2(effMargins.top + (availH - drawH) / 2);
  const innerSpineBleed = spineMillingMm > 0 ? round2(Math.min(bleedMm * scale, spineMillingMm)) : 0;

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

  const singleMillingZoneMm =
    spineMillingMm > 0
      ? {
          centerXMm: spineX,
          leftXMm: round2(spineX - spineMillingMm),
          rightXMm: round2(spineX + spineMillingMm),
          widthMm: round2(2 * spineMillingMm),
          topYMm: topY,
          bottomYMm: round2(topY + drawH),
          twoUpSlot: 'single',
        }
      : null;

  for (let k = 0; k < physicalSheets; k++) {
    const sp = logicalSpreads[k];
    const { fLeft, fRight, bLeft, bRight, creepShift, signatureIndex } = sp;

    const buildSide = (leftNum, rightNum, sideLabel) => {
      const placements = [];
      const leftIdx = resolveBookletPageIdx(leftNum, padded);
      const rightIdx = resolveBookletPageIdx(rightNum, padded);

      const signedCreep = creepDirection === CREEP_DIRECTIONS.OUTWARD ? -creepShift : creepShift;
      if (leftIdx >= 0) {
        placements.push({
          pageIndex: leftIdx,
          x: round2(spineX - drawW - spineHalfOffset + signedCreep),
          y: topY,
          trimW: round2(drawW),
          trimH: round2(drawH),
          rotate: 0,
          scale,
          block: 'primary',
          clipBleed: {
            top: bleedMm * scale,
            right: innerSpineBleed,
            bottom: bleedMm * scale,
            left: bleedMm * scale,
          },
        });
      }
      if (rightIdx >= 0) {
        placements.push({
          pageIndex: rightIdx,
          x: round2(spineX + spineHalfOffset - signedCreep),
          y: topY,
          trimW: round2(drawW),
          trimH: round2(drawH),
          rotate: 0,
          scale,
          block: 'primary',
          clipBleed: {
            top: bleedMm * scale,
            right: bleedMm * scale,
            bottom: bleedMm * scale,
            left: innerSpineBleed,
          },
        });
      }

      const modeLabel =
        bookletStyle === EXTENDED_BOOKLET_STYLES.WIRE_O
          ? 'Wire-O Gay xoan'
          : bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND
          ? `Dong keo Tep ${unitPages}p (Tep ${signatureIndex}/${signatureCount})`
          : 'Bam kim';

      const shouldEmitCollationMark =
        sideLabel === 'Front' &&
        sp.isOutermostOfSig &&
        bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND &&
        drawSignatureSpineMarks;
      const collationMarkMm = shouldEmitCollationMark
        ? computeCollationMark(signatureIndex, topY, drawH, spineX, 'single')
        : null;

      sheets.push({
        index: sheets.length,
        physicalSheet: k + 1,
        signatureIndex,
        side: sideLabel,
        twoUpActive: false,
        twoUpMode,
        centerSplitLineMm: null,
        spineMillingMm,
        spineMarginMm: round2(spineMarginMm),
        millingZoneMm: singleMillingZoneMm,
        millingZonesMm: singleMillingZoneMm ? [singleMillingZoneMm] : [],
        creepDirection,
        totalCreepMm,
        placements,
        marks: buildMarksForSheet(placements),
        foldMarksMm,
        foldLinesMm,
        collationMarkMm,
        collationMarksMm: collationMarkMm ? [collationMarkMm] : [],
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
    spineMillingMm,
    spineMarginMm: round2(spineMarginMm),
    drawSignatureSpineMarks,
    twoUpActive: false,
    twoUpMode,
    twoUpBookletMode: twoUpMode,
    twoUpCannotFitReason,
    centerSplitLineMm: null,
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
      singleUpPhysicalSheets,
      bookletCopiesPerRun: 1,
      signatureCount,
      pagesPerSignature: unitPages,
      paddedPages: padded,
      spineMillingMm,
      twoUpActive: false,
      twoUpMode,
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

function extractBookletSourceBox(srcPage, declaredBleedMm) {
  const rawMedia = srcPage.getMediaBox();
  let mediaBox = rawMedia;
  try {
    const cb = srcPage.getCropBox();
    if (
      cb &&
      cb.width > 0 &&
      cb.height > 0 &&
      (cb.width < rawMedia.width - 0.5 || cb.height < rawMedia.height - 0.5)
    ) {
      mediaBox = cb;
    }
  } catch {
    // fallback to MediaBox
  }

  let trimBox = mediaBox;
  let hasExplicitTrim = false;
  try {
    const tb = srcPage.getTrimBox();
    if (
      tb &&
      tb.width > 0 &&
      tb.height > 0 &&
      (Math.abs(tb.width - mediaBox.width) > 0.5 || Math.abs(tb.height - mediaBox.height) > 0.5)
    ) {
      trimBox = tb;
      hasExplicitTrim = true;
    }
  } catch {
    // fallback to MediaBox/CropBox
  }

  const bleedPt = Math.max(0, Number(declaredBleedMm) || 0) * MM_TO_PT;
  if (
    !hasExplicitTrim &&
    bleedPt > 0 &&
    mediaBox.width > 2 * bleedPt &&
    mediaBox.height > 2 * bleedPt
  ) {
    trimBox = {
      x: mediaBox.x + bleedPt,
      y: mediaBox.y + bleedPt,
      width: mediaBox.width - 2 * bleedPt,
      height: mediaBox.height - 2 * bleedPt,
    };
  }

  return {
    mediaW: mediaBox.width,
    mediaH: mediaBox.height,
    trimW: trimBox.width,
    trimH: trimBox.height,
    trimOffsetX: trimBox.x - mediaBox.x,
    trimOffsetY: trimBox.y - mediaBox.y,
  };
}

function computeBookletDrawPageOpts(placement, boxInfo, sheetHeightPt) {
  const trimXPt = placement.x * MM_TO_PT;
  const trimYPt = sheetHeightPt - (placement.y + placement.trimH) * MM_TO_PT;
  const rot = (((Number(placement.rotate) || 0) % 360) + 360) % 360;
  const isRotated90 = rot === 90 || rot === 270;
  const targetUnrotW = (isRotated90 ? placement.trimH : placement.trimW) * MM_TO_PT;
  const targetUnrotH = (isRotated90 ? placement.trimW : placement.trimH) * MM_TO_PT;

  const customBox = placement.srcTrimBoxMm;
  const srcTrimWPt = customBox ? customBox.trimW * MM_TO_PT : boxInfo.trimW;
  const srcTrimHPt = customBox ? customBox.trimH * MM_TO_PT : boxInfo.trimH;
  const srcOffXPt = customBox ? customBox.offsetLeft * MM_TO_PT : boxInfo.trimOffsetX;
  const srcOffYPt = customBox ? customBox.offsetBottom * MM_TO_PT : boxInfo.trimOffsetY;

  const sx = targetUnrotW / Math.max(0.001, srcTrimWPt);
  const sy = targetUnrotH / Math.max(0.001, srcTrimHPt);

  const drawW = boxInfo.mediaW * sx;
  const drawH = boxInfo.mediaH * sy;
  const offX = srcOffXPt * sx;
  const offY = srcOffYPt * sy;

  if (rot === 90) {
    return {
      x: trimXPt + targetUnrotH + offY,
      y: trimYPt - offX,
      width: drawW,
      height: drawH,
      rotate: degrees(90),
    };
  }
  if (rot === 180) {
    return {
      x: trimXPt + targetUnrotW + offX,
      y: trimYPt + targetUnrotH + offY,
      width: drawW,
      height: drawH,
      rotate: degrees(180),
    };
  }
  if (rot === 270) {
    return {
      x: trimXPt - offY,
      y: trimYPt + targetUnrotW + offX,
      width: drawW,
      height: drawH,
      rotate: degrees(270),
    };
  }
  return {
    x: trimXPt - offX,
    y: trimYPt - offY,
    width: drawW,
    height: drawH,
    rotate: degrees(0),
  };
}

async function normalizePdfSourcesToBytesList(sourceInput) {
  if (!sourceInput) return [];
  const items = Array.isArray(sourceInput) ? sourceInput : [sourceInput];
  const out = [];
  for (const item of items) {
    if (!item) continue;
    if (item instanceof Uint8Array) {
      out.push(item);
    } else if (item instanceof ArrayBuffer) {
      out.push(new Uint8Array(item));
    } else if (ArrayBuffer.isView(item)) {
      out.push(new Uint8Array(item.buffer, item.byteOffset, item.byteLength));
    } else if (typeof item.arrayBuffer === 'function') {
      out.push(new Uint8Array(await item.arrayBuffer()));
    } else if (item.file && typeof item.file.arrayBuffer === 'function') {
      out.push(new Uint8Array(await item.file.arrayBuffer()));
    } else if (item.bytes || item.pdfBytes || item.sourcePdfBytes) {
      const b = item.bytes || item.pdfBytes || item.sourcePdfBytes;
      out.push(b instanceof Uint8Array ? b : new Uint8Array(b));
    }
  }
  return out;
}

function toAsciiSlug(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^\x20-\x7E]/g, ' ');
}

/**
 * Export Zero-Rasterization Vector Booklet PDF with Factory Pro Bindery Marks:
 * - Spine Milling / Grind-Off Zone tick marks (`spineMillingMm` clamped to `[0, 8]`)
 * - 2-Up Gang Booklet center guillotine split dashed line (`twoUpBookletMode`)
 * - Physical stepped black signature collation blocks (`2.5 × 7 mm`) + `T1, T2...` labels (`drawSignatureSpineMarks`)
 *
 * Accepts:
 *  1) Single options object: `exportExtendedBookletPdf({ sourcePdfBytes | sourceFiles, plan?, ...config })`
 *  2) Positional 3-arg (`exportImposedPdf`-compatible): `exportExtendedBookletPdf(sourceFiles, plan, config)`
 *  3) Positional 2-arg: `exportExtendedBookletPdf(sourcePdfBytesOrFiles, config)`
 *
 * @returns {Promise<Uint8Array>}
 */
export async function exportExtendedBookletPdf(arg1, arg2, arg3) {
  let rawSources = null;
  let providedPlan = null;
  let opts = {};

  const isBinaryOrArrayOrBlob =
    arg1 instanceof Uint8Array ||
    arg1 instanceof ArrayBuffer ||
    ArrayBuffer.isView(arg1) ||
    Array.isArray(arg1) ||
    (arg1 && typeof arg1.arrayBuffer === 'function') ||
    (arg1 && arg1.file && typeof arg1.file.arrayBuffer === 'function');

  if (isBinaryOrArrayOrBlob) {
    rawSources = arg1;
    if (arg2 && Array.isArray(arg2.sheets) && arg2.sheetDim) {
      providedPlan = arg2;
      opts = { ...(arg3 || {}) };
    } else {
      opts = { ...(arg2 || {}) };
      providedPlan = opts.plan || null;
    }
  } else if (arg1 && typeof arg1 === 'object') {
    opts = { ...arg1 };
    rawSources =
      opts.sourcePdfBytes ||
      opts.pdfBytes ||
      opts.sourceFiles ||
      opts.files ||
      opts.file ||
      null;
    providedPlan = opts.plan || null;
  }

  const bytesList = await normalizePdfSourcesToBytesList(rawSources);
  if (bytesList.length === 0) {
    throw new Error('Không tìm thấy dữ liệu PDF nguồn để xuất bình sách.');
  }

  const declaredBleedMm = Math.max(0, Number(opts.bleedMm ?? providedPlan?.bleedMm) || 0);
  const destDoc = await PDFDocument.create();
  const srcBoxes = [];
  const embeddedPages = [];
  const inferredPagesMeta = [];

  for (const pdfBytes of bytesList) {
    const srcDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
    const srcPages = srcDoc.getPages();
    for (const sp of srcPages) {
      const box = extractBookletSourceBox(sp, declaredBleedMm);
      srcBoxes.push(box);
      inferredPagesMeta.push({
        widthMm: round2(box.trimW / MM_TO_PT),
        heightMm: round2(box.trimH / MM_TO_PT),
      });
    }
    const embedded = await destDoc.embedPages(srcPages);
    embedded.forEach((ep) => embeddedPages.push(ep));
  }

  // Use provided extended plan, or compute/recompute if missing or legacy
  let plan = providedPlan;
  const needsRecomputeFromLegacy =
    !plan ||
    !Array.isArray(plan.sheets) ||
    !plan.sheetDim ||
    (plan.twoUpMode === undefined &&
      ((opts.twoUpBookletMode && opts.twoUpBookletMode !== TWO_UP_BOOKLET_MODES.OFF) ||
        Number(opts.spineMillingMm) > 0 ||
        opts.bookletStyle));
  if (needsRecomputeFromLegacy) {
    plan = computeExtendedBookletPlan({
      pagesMeta: inferredPagesMeta,
      ...opts,
    });
  }

  const helvetica = await destDoc.embedFont(StandardFonts.Helvetica);
  const helveticaBold = await destDoc.embedFont(StandardFonts.HelveticaBold);

  const sheetWmm = Number(plan.sheetDim.width);
  const sheetHmm = Number(plan.sheetDim.height);
  const sheetWPt = sheetWmm * MM_TO_PT;
  const sheetHPt = sheetHmm * MM_TO_PT;

  const registrationColor = Boolean(opts.registrationColor);
  const markColor = registrationColor ? cmyk(1, 1, 1, 1) : cmyk(0, 0, 0, 1);
  const subtleMarkColor = registrationColor ? cmyk(0.7, 0.7, 0.7, 0.7) : cmyk(0, 0, 0, 0.72);
  const markThickness = Math.max(0.15, Number(opts.markThicknessPt) || 0.25);

  const effectiveStyle = plan.bookletStyle || opts.bookletStyle || EXTENDED_BOOKLET_STYLES.SADDLE_STITCH;
  const rawSpineMilling =
    opts.spineMillingMm !== undefined ? Number(opts.spineMillingMm) : Number(plan.spineMillingMm);
  const effectiveSpineMillingMm =
    effectiveStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND
      ? round2(Math.max(0, Math.min(8, Number(rawSpineMilling) || 0)))
      : 0;
  const drawSignatureSpineMarks =
    opts.drawSignatureSpineMarks !== undefined
      ? Boolean(opts.drawSignatureSpineMarks)
      : plan.drawSignatureSpineMarks !== undefined
      ? Boolean(plan.drawSignatureSpineMarks)
      : true;
  const showSlugLine = opts.showSlugLine !== undefined ? Boolean(opts.showSlugLine) : true;

  for (const sheet of plan.sheets) {
    const destPage = destDoc.addPage([sheetWPt, sheetHPt]);

    // 1. Draw all vector placements with Smart Bleed Clipping
    for (const p of sheet.placements || []) {
      const embedded = embeddedPages[p.pageIndex];
      const boxInfo = srcBoxes[p.pageIndex];
      if (!embedded || !boxInfo) continue;

      const cb = p.clipBleed || { top: 0, right: 0, bottom: 0, left: 0 };
      const trimXPt = p.x * MM_TO_PT;
      const trimYPt = sheetHPt - (p.y + p.trimH) * MM_TO_PT;
      const trimWPt = p.trimW * MM_TO_PT;
      const trimHPt = p.trimH * MM_TO_PT;

      const clipX = trimXPt - (cb.left || 0) * MM_TO_PT;
      const clipY = trimYPt - (cb.bottom || 0) * MM_TO_PT;
      const clipW = trimWPt + ((cb.left || 0) + (cb.right || 0)) * MM_TO_PT;
      const clipH = trimHPt + ((cb.top || 0) + (cb.bottom || 0)) * MM_TO_PT;

      destPage.pushOperators(
        pushGraphicsState(),
        rectangle(clipX, clipY, clipW, clipH),
        clip(),
        endPath()
      );
      const drawOpts = computeBookletDrawPageOpts(p, boxInfo, sheetHPt);
      destPage.drawPage(embedded, drawOpts);
      destPage.pushOperators(popGraphicsState());
    }

    // 2. Draw CMYK Crop Marks & Registration Targets
    const markLines = Array.isArray(sheet.marks?.lines) ? sheet.marks.lines : [];
    for (const line of markLines) {
      destPage.drawLine({
        start: { x: line.x1 * MM_TO_PT, y: sheetHPt - line.y1 * MM_TO_PT },
        end: { x: line.x2 * MM_TO_PT, y: sheetHPt - line.y2 * MM_TO_PT },
        thickness: markThickness,
        color: markColor,
      });
    }

    const registrations = Array.isArray(sheet.marks?.registrations) ? sheet.marks.registrations : [];
    for (const reg of registrations) {
      const cx = reg.cx * MM_TO_PT;
      const cy = sheetHPt - reg.cy * MM_TO_PT;
      const r = reg.radius * MM_TO_PT;
      const half = (reg.crossLen / 2) * MM_TO_PT;
      destPage.drawCircle({
        x: cx,
        y: cy,
        size: r,
        borderColor: markColor,
        borderWidth: markThickness,
      });
      destPage.drawLine({
        start: { x: cx - half, y: cy },
        end: { x: cx + half, y: cy },
        thickness: markThickness,
        color: markColor,
      });
      destPage.drawLine({
        start: { x: cx, y: cy - half },
        end: { x: cx, y: cy + half },
        thickness: markThickness,
        color: markColor,
      });
    }

    // 3. Draw Spine Milling Zone Tick Marks in top & bottom trim margins (perfectBound + spineMillingMm > 0)
    if (effectiveSpineMillingMm > 0) {
      const zones =
        Array.isArray(sheet.millingZonesMm) && sheet.millingZonesMm.length > 0
          ? sheet.millingZonesMm
          : sheet.millingZoneMm
          ? [sheet.millingZoneMm]
          : (sheet.foldLinesMm || [])
              .filter((fl) => fl.axis === 'vertical')
              .map((fl) => ({
                centerXMm: fl.x1,
                leftXMm: round2(fl.x1 - effectiveSpineMillingMm),
                rightXMm: round2(fl.x1 + effectiveSpineMillingMm),
                widthMm: round2(2 * effectiveSpineMillingMm),
                topYMm: Math.min(fl.y1, fl.y2),
                bottomYMm: Math.max(fl.y1, fl.y2),
              }));

      for (const mz of zones) {
        const leftXPt = mz.leftXMm * MM_TO_PT;
        const rightXPt = mz.rightXMm * MM_TO_PT;
        const centerXPt = mz.centerXMm * MM_TO_PT;

        // Top margin tick zone (strictly outside top trim + bleed)
        const topClearEdgeMm = Math.max(0.5, mz.topYMm - Math.max(1.0, declaredBleedMm + 0.8));
        const topOuterMm = Math.max(0.3, topClearEdgeMm - 3.2);
        if (topClearEdgeMm > topOuterMm + 0.4) {
          const yInnerPt = sheetHPt - topClearEdgeMm * MM_TO_PT;
          const yOuterPt = sheetHPt - topOuterMm * MM_TO_PT;
          for (const xPt of [leftXPt, rightXPt]) {
            destPage.drawLine({
              start: { x: xPt, y: yInnerPt },
              end: { x: xPt, y: yOuterPt },
              thickness: 0.35,
              dashArray: [1.5, 1.1],
              color: subtleMarkColor,
            });
          }
          destPage.drawLine({
            start: { x: centerXPt, y: yInnerPt },
            end: { x: centerXPt, y: yOuterPt },
            thickness: 0.25,
            color: subtleMarkColor,
          });
          destPage.drawLine({
            start: { x: leftXPt, y: yOuterPt },
            end: { x: rightXPt, y: yOuterPt },
            thickness: 0.3,
            color: subtleMarkColor,
          });
        }

        // Bottom margin tick zone (strictly outside bottom trim + bleed)
        const botClearEdgeMm = Math.min(
          sheetHmm - 0.5,
          mz.bottomYMm + Math.max(1.0, declaredBleedMm + 0.8)
        );
        const botOuterMm = Math.min(sheetHmm - 0.3, botClearEdgeMm + 3.2);
        if (botOuterMm > botClearEdgeMm + 0.4) {
          const yInnerPt = sheetHPt - botClearEdgeMm * MM_TO_PT;
          const yOuterPt = sheetHPt - botOuterMm * MM_TO_PT;
          for (const xPt of [leftXPt, rightXPt]) {
            destPage.drawLine({
              start: { x: xPt, y: yInnerPt },
              end: { x: xPt, y: yOuterPt },
              thickness: 0.35,
              dashArray: [1.5, 1.1],
              color: subtleMarkColor,
            });
          }
          destPage.drawLine({
            start: { x: centerXPt, y: yInnerPt },
            end: { x: centerXPt, y: yOuterPt },
            thickness: 0.25,
            color: subtleMarkColor,
          });
          destPage.drawLine({
            start: { x: leftXPt, y: yOuterPt },
            end: { x: rightXPt, y: yOuterPt },
            thickness: 0.3,
            color: subtleMarkColor,
          });
        }
      }
    }

    // 4. Draw 2-Up Center Guillotine Split Line / Ticks at y = sheetHmm / 2 (outside trim boxes)
    const splitLine = sheet.centerSplitLineMm || (plan.twoUpActive ? plan.centerSplitLineMm : null);
    if ((plan.twoUpActive || sheet.twoUpActive) && splitLine) {
      const splitYMm = Number(splitLine.y1);
      const splitYPt = sheetHPt - splitYMm * MM_TO_PT;

      // Determine any horizontal ranges occupied by trim+bleed boxes crossing splitYMm
      const blockedIntervals = (sheet.placements || [])
        .map((pl) => {
          const cb = pl.clipBleed || { top: 0, right: 0, bottom: 0, left: 0 };
          const yMin = pl.y - (cb.top || 0) - 0.5;
          const yMax = pl.y + pl.trimH + (cb.bottom || 0) + 0.5;
          if (splitYMm >= yMin && splitYMm <= yMax) {
            return [
              Math.max(0, pl.x - (cb.left || 0) - 1.0),
              Math.min(sheetWmm, pl.x + pl.trimW + (cb.right || 0) + 1.0),
            ];
          }
          return null;
        })
        .filter(Boolean)
        .sort((a, b) => a[0] - b[0]);

      if (blockedIntervals.length === 0) {
        // Full center gutter is clear of all trim/bleed boxes — draw dashed guillotine line + edge ticks
        destPage.drawLine({
          start: { x: 0, y: splitYPt },
          end: { x: sheetWPt, y: splitYPt },
          thickness: 0.45,
          dashArray: [4.5, 3.0],
          color: subtleMarkColor,
        });
      } else {
        let cursorMm = 0;
        for (const [bStart, bEnd] of blockedIntervals) {
          if (bStart > cursorMm + 1.0) {
            destPage.drawLine({
              start: { x: cursorMm * MM_TO_PT, y: splitYPt },
              end: { x: bStart * MM_TO_PT, y: splitYPt },
              thickness: 0.45,
              dashArray: [4.5, 3.0],
              color: subtleMarkColor,
            });
          }
          cursorMm = Math.max(cursorMm, bEnd);
        }
        if (sheetWmm > cursorMm + 1.0) {
          destPage.drawLine({
            start: { x: cursorMm * MM_TO_PT, y: splitYPt },
            end: { x: sheetWPt, y: splitYPt },
            thickness: 0.45,
            dashArray: [4.5, 3.0],
            color: subtleMarkColor,
          });
        }
      }

      // Crisp solid outer guillotine registration ticks at left & right sheet edges
      const edgeTickPt = Math.min(6 * MM_TO_PT, sheetWPt * 0.08);
      destPage.drawLine({
        start: { x: 0, y: splitYPt },
        end: { x: edgeTickPt, y: splitYPt },
        thickness: 0.65,
        color: markColor,
      });
      destPage.drawLine({
        start: { x: sheetWPt - edgeTickPt, y: splitYPt },
        end: { x: sheetWPt, y: splitYPt },
        thickness: 0.65,
        color: markColor,
      });
    }

    // 5. Draw Physical Stepped Signature Collation Marks (`2.5mm x 7mm` solid black block + `T1, T2...`)
    if (
      drawSignatureSpineMarks &&
      effectiveStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND &&
      sheet.side === 'Front'
    ) {
      const collationList =
        Array.isArray(sheet.collationMarksMm) && sheet.collationMarksMm.length > 0
          ? sheet.collationMarksMm
          : sheet.collationMarkMm
          ? [sheet.collationMarkMm]
          : [];

      for (const cm of collationList) {
        const sigNum = Math.max(1, Number(cm.signatureIndex) || Number(sheet.signatureIndex) || 1);
        const wMm = Math.max(1.5, Number(cm.widthMm) || 2.5);
        const hMm = Math.max(4.0, Number(cm.heightMm) || 7.0);
        const centerXMm = Number(cm.xMm) || sheetWmm / 2;
        const spreadTopMm = Number.isFinite(cm.spreadTopYMm) ? cm.spreadTopYMm : 0;
        const spreadBotMm = Number.isFinite(cm.spreadBottomYMm) ? cm.spreadBottomYMm : sheetHmm;

        const minSafeYMm = Math.max(1.5, spreadTopMm + 2.0);
        const maxSafeYMm = Math.max(minSafeYMm, Math.min(sheetHmm - hMm - 1.5, spreadBotMm - hMm - 2.0));
        const clampedYMm = Math.min(maxSafeYMm, Math.max(minSafeYMm, Number(cm.yMm) || minSafeYMm));

        const rectXPt = (centerXMm - wMm / 2) * MM_TO_PT;
        const rectYPt = sheetHPt - (clampedYMm + hMm) * MM_TO_PT;
        const rectWPt = wMm * MM_TO_PT;
        const rectHPt = hMm * MM_TO_PT;

        // Solid K100 black stepped collation block on the spine fold centerline
        destPage.drawRectangle({
          x: rectXPt,
          y: rectYPt,
          width: rectWPt,
          height: rectHPt,
          color: cmyk(0, 0, 0, 1),
        });

        // Signature number label `T1`, `T2`, ... in the top spine margin (outside page content)
        const sigLabel = cm.label ? String(cm.label) : `T${sigNum}`;
        const labelFontSize = 6.2;
        const labelWidthPt = helveticaBold.widthOfTextAtSize(sigLabel, labelFontSize);
        const desiredTopMarginYMm = spreadTopMm - Math.max(0.8, declaredBleedMm) - 1.4;
        let labelBaselineYPt;
        if (desiredTopMarginYMm >= 2.2) {
          labelBaselineYPt = sheetHPt - desiredTopMarginYMm * MM_TO_PT;
        } else {
          // If top margin is tight (< 2.2mm), place cleanly in the head spine fold gutter near top
          labelBaselineYPt = Math.min(sheetHPt - 7.5, rectYPt + rectHPt + 2.0);
        }

        destPage.drawText(sigLabel, {
          x: centerXMm * MM_TO_PT - labelWidthPt / 2,
          y: Math.max(4, Math.min(sheetHPt - 7, labelBaselineYPt)),
          size: labelFontSize,
          font: helveticaBold,
          color: cmyk(0, 0, 0, 1),
        });
      }
    }

    // 6. Draw Zine 8-Page center slit cut line if applicable
    if (sheet.slitLineMm) {
      destPage.drawLine({
        start: { x: sheet.slitLineMm.x1 * MM_TO_PT, y: sheetHPt - sheet.slitLineMm.y1 * MM_TO_PT },
        end: { x: sheet.slitLineMm.x2 * MM_TO_PT, y: sheetHPt - sheet.slitLineMm.y2 * MM_TO_PT },
        thickness: 0.6,
        dashArray: [5, 2.5],
        color: markColor,
      });
    }

    // 7. Draw Slug Line along bottom edge
    if (showSlugLine && sheet.slugText) {
      destPage.drawText(toAsciiSlug(sheet.slugText), {
        x: 6 * MM_TO_PT,
        y: 2.5 * MM_TO_PT,
        size: 6.5,
        font: helvetica,
        color: cmyk(0, 0, 0, 1),
      });
    }
  }

  return await destDoc.save();
}
