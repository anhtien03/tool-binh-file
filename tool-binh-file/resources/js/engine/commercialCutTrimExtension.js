import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { MM_TO_PT } from './impositionEngine.js';
import {
  DEFAULT_PDF_FONT_KEY,
  embedVietnameseFont,
  normalizeVietnamesePdfText,
} from './pdfFontRegistry.js';

/**
 * Finished-card back-side flip orientation modes for 2-sided commercial guillotine jobs:
 * - HEAD_TO_HEAD ('head_to_head'): Standard business card / postcard left-to-right flip (Đầu đối đầu).
 * - HEAD_TO_FOOT ('head_to_foot'): Desk calendar / vertical tent-card / notepad top-over-bottom flip (Đầu đối chân, +180°).
 */
export const CARD_FLIP_AXES = Object.freeze({
  HEAD_TO_HEAD: 'head_to_head',
  HEAD_TO_FOOT: 'head_to_foot',
});

function round3(val) {
  return Math.round((Number(val) || 0) * 1000) / 1000;
}

/**
 * Convert arbitrary Vietnamese / Unicode text into clean WinAnsi / ASCII-safe text
 * so StandardFonts.Helvetica / HelveticaBold never throw encoding errors.
 */
export function stripVietnameseAscii(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[—–]/g, '-')
    .replace(/→/g, '->')
    .replace(/←/g, '<-')
    .replace(/[×✕]/g, 'x')
    .replace(/•/g, '*')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function canFontEncodeSample(font, sample) {
  if (!font || typeof font.encodeText !== 'function') return false;
  try {
    font.encodeText(sample);
    return true;
  } catch {
    return false;
  }
}

function formatSafePdfText(text, unicodeSupported) {
  const normalized = normalizeVietnamesePdfText(text);
  return unicodeSupported ? normalized : stripVietnameseAscii(normalized);
}

/**
 * Expand logical `pagesMeta` for multi-part carbonless books / tickets (`K = 2..10` liên)
 * WITHOUT duplicating PDF bytes in memory.
 *
 * - When `repeatEachPage <= 1`, returns `{ expandedPagesMeta: pagesMeta, pageIndexMap: pagesMeta.map((_, i) => i) }`.
 * - When `repeatEachPage > 1`:
 *   - Simplex (`!isDuplex`): repeats each page `i` consecutively `K` times (`[0, 0, ..., 1, 1, ...]`)
 *     so `cutAndStack` and `sequential` produce ready-to-pad `K`-part sets down each stack.
 *   - Duplex (`isDuplex`): repeats each `(front = 2p, back = 2p + 1)` pair `K` times (`[0, 1, 0, 1, ..., 2, 3, 2, 3, ...]`).
 */
export function expandPagesForMultiPart(pagesMeta, { repeatEachPage = 1, isDuplex = false } = {}) {
  const safeMeta = Array.isArray(pagesMeta) ? pagesMeta : [];
  const K = Math.max(1, Math.min(50, Math.floor(Number(repeatEachPage) || 1)));

  if (K <= 1 || safeMeta.length === 0) {
    return {
      expandedPagesMeta: safeMeta,
      pageIndexMap: safeMeta.map((_, i) => i),
    };
  }

  const expandedPagesMeta = [];
  const pageIndexMap = [];

  if (!isDuplex) {
    for (let i = 0; i < safeMeta.length; i++) {
      for (let r = 0; r < K; r++) {
        const expandedIdx = expandedPagesMeta.length;
        pageIndexMap.push(i);
        expandedPagesMeta.push({
          ...safeMeta[i],
          originalPageIndex: i,
          partCopyIndex: r + 1,
          expandedPageIndex: expandedIdx,
        });
      }
    }
  } else {
    const pairCount = Math.ceil(safeMeta.length / 2);
    for (let p = 0; p < pairCount; p++) {
      const frontIdx = p * 2;
      const backIdx = p * 2 + 1;
      const hasBack = backIdx < safeMeta.length;

      for (let r = 0; r < K; r++) {
        const expFrontIdx = expandedPagesMeta.length;
        pageIndexMap.push(frontIdx);
        expandedPagesMeta.push({
          ...safeMeta[frontIdx],
          originalPageIndex: frontIdx,
          partCopyIndex: r + 1,
          expandedPageIndex: expFrontIdx,
        });

        if (hasBack) {
          const expBackIdx = expandedPagesMeta.length;
          pageIndexMap.push(backIdx);
          expandedPagesMeta.push({
            ...safeMeta[backIdx],
            originalPageIndex: backIdx,
            partCopyIndex: r + 1,
            expandedPageIndex: expBackIdx,
          });
        } else {
          // Odd trailing page without a back side: insert synthetic blank back (-1) so pair parity stays aligned
          const expBackIdx = expandedPagesMeta.length;
          pageIndexMap.push(-1);
          expandedPagesMeta.push({
            ...safeMeta[frontIdx],
            originalPageIndex: -1,
            isSyntheticBlankBack: true,
            partCopyIndex: r + 1,
            expandedPageIndex: expBackIdx,
          });
        }
      }
    }
  }

  return { expandedPagesMeta, pageIndexMap };
}

/**
 * Remap every placement's `pageIndex` in an imposition `plan` back through `pageIndexMap`
 * so `exportImposedPdf` and `PdfCanvasPreview` index directly into the original `sourceFiles` / `pages`
 * without duplicating any PDF bytes in RAM.
 */
export function remapPlanPageIndices(plan, pageIndexMap) {
  if (!plan || !Array.isArray(plan.sheets) || !Array.isArray(pageIndexMap) || pageIndexMap.length === 0) {
    return plan;
  }

  return {
    ...plan,
    sheets: plan.sheets.map((sheet) => ({
      ...sheet,
      placements: (sheet.placements || [])
        .map((p) => {
          const mappedIdx =
            p.pageIndex >= 0 && p.pageIndex < pageIndexMap.length ? pageIndexMap[p.pageIndex] : p.pageIndex;
          if (mappedIdx === undefined || mappedIdx === null || mappedIdx < 0) return null;
          return {
            ...p,
            expandedPageIndex: p.pageIndex,
            pageIndex: mappedIdx,
          };
        })
        .filter(Boolean),
    })),
  };
}

/**
 * Pure mathematical helper computing exact Back-side placement rotation (CCW degrees in `pdfExporter.js` & `PdfCanvasPreview.jsx`)
 * for all `frontRotateDeg` in `[0, 90, 180, 270]`, across both `workAndTurn` and `workAndTumble` press flips
 * and both `head_to_head` (long_edge / standard card turn) and `head_to_foot` (short_edge / calendar turn).
 *
 * Coordinate convention in `pdfExporter.js` (`degrees(rot)` CCW) & `PdfCanvasPreview.jsx` (`ctx.rotate(-rot)`):
 * - `0°`:   Card head (`+v`) points UP (`-Y` sheet)
 * - `90°`:  Card head (`+v`) points LEFT (`-X` sheet)
 * - `180°`: Card head (`+v`) points DOWN (`+Y` sheet)
 * - `270°`: Card head (`+v`) points RIGHT (`+X` sheet)
 *
 * Under `workAndTurn` (`X -> sheetW - X`, horizontal flip):
 *   UP -> UP (`0 -> 0`), LEFT -> RIGHT (`90 -> 270`), DOWN -> DOWN (`180 -> 180`), RIGHT -> LEFT (`270 -> 90`)
 *   => `(360 - frontRot) % 360`.
 * Under `workAndTumble` (`Y -> sheetH - Y`, vertical flip):
 *   UP -> DOWN (`0 -> 180`), LEFT -> LEFT (`90 -> 90`), DOWN -> UP (`180 -> 0`), RIGHT -> RIGHT (`270 -> 270`)
 *   => `(540 - frontRot) % 360` (`(180 - frontRot + 360) % 360`).
 * When `cardFlipAxis` is `'head_to_foot'` (or `'short_edge'`), adds `180°`.
 */
export function computeBackPlacementRotation(
  frontRotateDeg,
  duplexMode = 'workAndTurn',
  cardFlipAxis = CARD_FLIP_AXES.HEAD_TO_HEAD
) {
  const normFront = (((Math.round(Number(frontRotateDeg) || 0) % 360) + 360) % 360);
  if (duplexMode === 'simplex') return normFront;

  const isHeadToFoot = cardFlipAxis === CARD_FLIP_AXES.HEAD_TO_FOOT || cardFlipAxis === 'short_edge';
  const flipOffset = isHeadToFoot ? 180 : 0;

  const headToHeadBackRot =
    duplexMode === 'workAndTumble' ? (540 - normFront) % 360 : (360 - normFront) % 360;

  return (headToHeadBackRot + flipOffset) % 360;
}

/**
 * Inspect a sheet's placements for a 2-stage Monkey / Dutch-Cut layout (both `0°/180°` and `90°/270°` blocks)
 * and locate the separating 1st-stage straight guillotine cut line (`Nhát dao 1`).
 */
export function computeDutchCutSplitLineMm(placements, sheetWidthMm, sheetHeightMm) {
  if (!Array.isArray(placements) || placements.length < 2) return null;

  const group0 = [];
  const group90 = [];

  let allMaxX = 0;
  let allMaxY = 0;

  for (const p of placements) {
    if (!p) continue;
    const normRot = (((Math.round(Number(p.rotate) || 0) % 360) + 360) % 360);
    const x1 = Number(p.x) || 0;
    const y1 = Number(p.y) || 0;
    const x2 = x1 + (Number(p.trimW) || 0);
    const y2 = y1 + (Number(p.trimH) || 0);
    if (x2 > allMaxX) allMaxX = x2;
    if (y2 > allMaxY) allMaxY = y2;

    if (normRot % 180 === 0) {
      group0.push({ x1, y1, x2, y2 });
    } else if (normRot % 180 === 90) {
      group90.push({ x1, y1, x2, y2 });
    }
  }

  if (group0.length === 0 || group90.length === 0) return null;

  const bbox = (arr) => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const r of arr) {
      if (r.x1 < minX) minX = r.x1;
      if (r.y1 < minY) minY = r.y1;
      if (r.x2 > maxX) maxX = r.x2;
      if (r.y2 > maxY) maxY = r.y2;
    }
    return { minX, minY, maxX, maxY };
  };

  const b0 = bbox(group0);
  const b90 = bbox(group90);
  const sheetW = Number(sheetWidthMm) > 0 ? Number(sheetWidthMm) : allMaxX;
  const sheetH = Number(sheetHeightMm) > 0 ? Number(sheetHeightMm) : allMaxY;
  const EPS = 0.05;

  let vCandidate = null;
  if (b0.maxX <= b90.minX + EPS) {
    const posMm = round3((b0.maxX + b90.minX) / 2);
    vCandidate = {
      gap: b90.minX - b0.maxX,
      line: {
        active: true,
        axis: 'vertical',
        posMm,
        x1: posMm,
        y1: 0,
        x2: posMm,
        y2: round3(sheetH),
        labelVi: 'NHÁT DAO 1 (Tách khối xoay 90°)',
      },
    };
  } else if (b90.maxX <= b0.minX + EPS) {
    const posMm = round3((b90.maxX + b0.minX) / 2);
    vCandidate = {
      gap: b0.minX - b90.maxX,
      line: {
        active: true,
        axis: 'vertical',
        posMm,
        x1: posMm,
        y1: 0,
        x2: posMm,
        y2: round3(sheetH),
        labelVi: 'NHÁT DAO 1 (Tách khối xoay 90°)',
      },
    };
  }

  let hCandidate = null;
  if (b0.maxY <= b90.minY + EPS) {
    const posMm = round3((b0.maxY + b90.minY) / 2);
    hCandidate = {
      gap: b90.minY - b0.maxY,
      line: {
        active: true,
        axis: 'horizontal',
        posMm,
        x1: 0,
        y1: posMm,
        x2: round3(sheetW),
        y2: posMm,
        labelVi: 'NHÁT DAO 1 (Tách khối xoay 90°)',
      },
    };
  } else if (b90.maxY <= b0.minY + EPS) {
    const posMm = round3((b90.maxY + b0.minY) / 2);
    hCandidate = {
      gap: b0.minY - b90.maxY,
      line: {
        active: true,
        axis: 'horizontal',
        posMm,
        x1: 0,
        y1: posMm,
        x2: round3(sheetW),
        y2: posMm,
        labelVi: 'NHÁT DAO 1 (Tách khối xoay 90°)',
      },
    };
  }

  if (vCandidate && hCandidate) {
    return vCandidate.gap >= hCandidate.gap ? vCandidate.line : hCandidate.line;
  }
  if (vCandidate) return vCandidate.line;
  if (hCandidate) return hCandidate.line;
  return null;
}

/**
 * Non-destructively enhance `basePlan` returned by `computeImpositionPlan`:
 * 1. Fixes duplex Back-side rotations (`workAndTurn` & `workAndTumble`) on mixed `0° + 90°` Dutch-Cut sheets
 *    and supports `cardFlipAxis` (`'head_to_head'` | `'head_to_foot'`).
 * 2. Computes and attaches `sheet.dutchSplitLineMm` onto every sheet and sets `plan.summary.hasDutchCut`.
 * 3. Formats `sheet.workshopSlugVi` and ASCII-safe `sheet.slugText` when `config.customWorkshopSlug` is non-empty.
 */
export function enhanceCommercialCutPlan(basePlan, config = {}) {
  if (!basePlan || !Array.isArray(basePlan.sheets)) return basePlan;

  const sheetW = Number(basePlan.sheetDim?.width) || 0;
  const sheetH = Number(basePlan.sheetDim?.height) || 0;
  const duplexMode = config.duplexMode || 'workAndTurn';
  const cardFlipAxis = config.cardFlipAxis || CARD_FLIP_AXES.HEAD_TO_HEAD;
  const fixDutchCutDuplex = config.fixDutchCutDuplex !== false;
  const customSlug = typeof config.customWorkshopSlug === 'string' ? config.customWorkshopSlug.trim() : '';

  const frontByPhysicalSheet = new Map();
  for (const s of basePlan.sheets) {
    if (s && s.side === 'Front') {
      frontByPhysicalSheet.set(s.physicalSheet, s);
    }
  }

  const totalPhysical =
    basePlan.summary?.physicalSheets ||
    basePlan.summary?.totalSheets ||
    Math.max(1, frontByPhysicalSheet.size || basePlan.sheets.length);

  const enhancedSheets = basePlan.sheets.map((sheet) => {
    const clonedPlacements = (sheet.placements || []).map((p) => ({
      ...p,
      clipBleed: p.clipBleed ? { ...p.clipBleed } : { top: 0, right: 0, bottom: 0, left: 0 },
    }));

    if (fixDutchCutDuplex && sheet.side === 'Back' && duplexMode !== 'simplex') {
      const frontSheet = frontByPhysicalSheet.get(sheet.physicalSheet);
      if (frontSheet && Array.isArray(frontSheet.placements)) {
        const usedFrontIndices = new Set();
        const matchesMirroredSlot = (bp, fp) => {
          const expX = duplexMode === 'workAndTumble' ? fp.x : sheetW - (fp.x + fp.trimW);
          const expY = duplexMode === 'workAndTumble' ? sheetH - (fp.y + fp.trimH) : fp.y;
          return (
            Math.abs(bp.x - expX) <= 0.15 &&
            Math.abs(bp.y - expY) <= 0.15 &&
            Math.abs(bp.trimW - fp.trimW) <= 0.15 &&
            Math.abs(bp.trimH - fp.trimH) <= 0.15
          );
        };

        for (let bIdx = 0; bIdx < clonedPlacements.length; bIdx++) {
          const bp = clonedPlacements[bIdx];
          let matchedIdx = -1;

          if (
            bIdx < frontSheet.placements.length &&
            !usedFrontIndices.has(bIdx) &&
            matchesMirroredSlot(bp, frontSheet.placements[bIdx])
          ) {
            matchedIdx = bIdx;
          } else {
            for (let fIdx = 0; fIdx < frontSheet.placements.length; fIdx++) {
              if (!usedFrontIndices.has(fIdx) && matchesMirroredSlot(bp, frontSheet.placements[fIdx])) {
                matchedIdx = fIdx;
                break;
              }
            }
          }

          if (matchedIdx >= 0) {
            usedFrontIndices.add(matchedIdx);
            const fp = frontSheet.placements[matchedIdx];
            bp.rotate = computeBackPlacementRotation(fp.rotate, duplexMode, cardFlipAxis);
            if (fp.clipBleed) {
              if (duplexMode === 'workAndTumble') {
                bp.clipBleed = {
                  top: fp.clipBleed.bottom,
                  bottom: fp.clipBleed.top,
                  left: fp.clipBleed.left,
                  right: fp.clipBleed.right,
                };
              } else {
                bp.clipBleed = {
                  top: fp.clipBleed.top,
                  bottom: fp.clipBleed.bottom,
                  left: fp.clipBleed.right,
                  right: fp.clipBleed.left,
                };
              }
            }
          }
        }
      }
    }

    const dutchSplitLineMm = computeDutchCutSplitLineMm(clonedPlacements, sheetW, sheetH);

    let workshopSlugVi = sheet.workshopSlugVi || '';
    let slugText = sheet.slugText || '';

    if (customSlug.length > 0) {
      const physNum = sheet.physicalSheet || (Number(sheet.index) || 0) + 1;
      const sideVi =
        sheet.side === 'Front' ? 'Mặt Trước' : sheet.side === 'Back' ? 'Mặt Sau' : '1 Mặt';
      workshopSlugVi = `${normalizeVietnamesePdfText(customSlug)} | Tờ ${physNum}/${totalPhysical} (${sideVi}) | ${clonedPlacements.length} con/tờ`;
      slugText = stripVietnameseAscii(workshopSlugVi);
    }

    return {
      ...sheet,
      placements: clonedPlacements,
      dutchSplitLineMm,
      workshopSlugVi,
      slugText,
    };
  });

  const hasDutchCut = Boolean(
    basePlan.summary?.primaryCount > 0 && basePlan.summary?.secondaryCount > 0
  );

  return {
    ...basePlan,
    sheets: enhancedSheets,
    summary: {
      ...(basePlan.summary || {}),
      hasDutchCut,
    },
  };
}

/**
 * Insert full-sheet bold amber/yellow Batch Slip Sheets (`TỜ MẸC BÌA`) before every batch
 * of `sheetsPerBatch` physical sheets.
 *
 * When `isDuplex` is `true`, each Slip Sheet also receives a labeled Back page (`2` PDF pages per slip sheet)
 * so duplex Front/Back parity NEVER shifts across batches!
 */
export async function injectBatchSlipSheetsPdf(
  imposedPdfBytes,
  {
    sheetsPerBatch = 50,
    isDuplex = false,
    orderCode = '',
    jobTitle = 'PHIẾU PHÂN CUỐN / MẸC BÌA',
    repeatParts = 1,
    itemsPerSheet = 1,
    fontKey = DEFAULT_PDF_FONT_KEY,
    fontOptions = {},
    timestamp = '',
  } = {}
) {
  if (!imposedPdfBytes || imposedPdfBytes.byteLength === 0) {
    throw new Error('Thiếu dữ liệu PDF bình bài để chèn Tờ Mẹc Bìa.');
  }

  const inputBytes =
    imposedPdfBytes instanceof Uint8Array ? imposedPdfBytes : new Uint8Array(imposedPdfBytes);
  const srcDoc = await PDFDocument.load(inputBytes, { ignoreEncryption: true });
  const srcPageCount = srcDoc.getPageCount();
  const batchSheets = Math.floor(Number(sheetsPerBatch) || 0);

  if (batchSheets <= 0 || srcPageCount === 0) {
    return {
      pdfBytes: inputBytes,
      batchCount: srcPageCount > 0 ? 1 : 0,
      slipSheetsInserted: 0,
      totalPages: srcPageCount,
    };
  }

  const pagesPerStep = isDuplex ? batchSheets * 2 : batchSheets;
  const totalPhysicalSheets = isDuplex ? Math.ceil(srcPageCount / 2) : srcPageCount;
  const batchCount = Math.ceil(srcPageCount / pagesPerStep);

  const outDoc = await PDFDocument.create();
  const boldFont = await embedVietnameseFont(outDoc, fontKey || DEFAULT_PDF_FONT_KEY, fontOptions);
  const unicodeOk = canFontEncodeSample(boldFont, 'TỜ MẸC BÌA — CUỐN → Đ ố ệ');
  const regularFont = unicodeOk
    ? await embedVietnameseFont(outDoc, 'be-vietnam-pro-regular', fontOptions)
    : await outDoc.embedFont(StandardFonts.Helvetica);
  const regularUnicodeOk = canFontEncodeSample(regularFont, 'Tờ in → liên cuốn');

  const firstPage = srcDoc.getPage(0);
  const { width: pageW, height: pageH } = firstPage.getSize();

  // Colors: Amber #f59e0b, Dark Slate #0f172a, Cream #fffbeb, Slate #475569, White #ffffff
  const amber = rgb(245 / 255, 158 / 255, 11 / 255);
  const amberLight = rgb(255 / 255, 251 / 255, 235 / 255);
  const slateDark = rgb(15 / 255, 23 / 255, 42 / 255);
  const slateMid = rgb(71 / 255, 85 / 255, 105 / 255);
  const white = rgb(1, 1, 1);

  const tsString =
    timestamp ||
    new Date().toISOString().replace('T', ' ').slice(0, 19);
  const safeParts = Math.max(1, Math.floor(Number(repeatParts) || 1));
  const safeItemsPerSheet = Math.max(1, Math.floor(Number(itemsPerSheet) || 1));

  for (let b = 0; b < batchCount; b++) {
    const startPageIdx = b * pagesPerStep;
    const endPageIdxExcl = Math.min(srcPageCount, startPageIdx + pagesPerStep);
    const startSheet = b * batchSheets + 1;
    const endSheet = Math.min(totalPhysicalSheets, (b + 1) * batchSheets);
    const sheetsInBatch = Math.max(1, endSheet - startSheet + 1);
    const batchNumStr = String(b + 1).padStart(2, '0');
    const batchTotalStr = String(batchCount).padStart(2, '0');

    // 1. Insert Slip Sheet FRONT page
    const slipFront = outDoc.addPage([pageW, pageH]);
    const marginPt = Math.min(20 * MM_TO_PT, Math.min(pageW, pageH) * 0.06);
    const boxX = marginPt;
    const boxY = marginPt;
    const boxW = Math.max(40, pageW - 2 * marginPt);
    const boxH = Math.max(40, pageH - 2 * marginPt);
    const headerH = Math.min(34 * MM_TO_PT, boxH * 0.24);

    // Warm cream card & bold #f59e0b border
    slipFront.drawRectangle({
      x: boxX,
      y: boxY,
      width: boxW,
      height: boxH,
      color: amberLight,
      borderColor: amber,
      borderWidth: 4,
    });

    // Bold #f59e0b Amber Header Band
    slipFront.drawRectangle({
      x: boxX,
      y: boxY + boxH - headerH,
      width: boxW,
      height: headerH,
      color: amber,
    });

    const padX = boxX + Math.min(14 * MM_TO_PT, boxW * 0.06);
    const titleSize = Math.max(14, Math.min(26, headerH * 0.36));
    const subTitleSize = Math.max(9, Math.min(13, headerH * 0.18));

    slipFront.drawText(
      formatSafePdfText(`TỜ MẸC BÌA — CUỐN ${batchNumStr} / ${batchTotalStr}`, unicodeOk),
      {
        x: padX,
        y: boxY + boxH - headerH * 0.52,
        size: titleSize,
        font: boldFont,
        color: slateDark,
      }
    );

    slipFront.drawText(
      formatSafePdfText(jobTitle || 'PHIẾU PHÂN CUỐN / MẸC BÌA', unicodeOk),
      {
        x: padX,
        y: boxY + boxH - headerH * 0.82,
        size: subTitleSize,
        font: boldFont,
        color: white,
      }
    );

    // Body specification rows
    const rows = [
      ['Mã đơn / Lệnh in:', orderCode ? String(orderCode).trim() : 'Mặc định (Chưa nhập mã đơn)'],
      [
        'Phạm vi tờ in:',
        `Tờ in ${startSheet} → ${endSheet} (${sheetsInBatch} tờ / Tổng ${totalPhysicalSheets} tờ)`,
      ],
      ['Quy cách số liên:', `${safeParts} liên (${isDuplex ? 'In 2 mặt' : 'In 1 mặt'})`],
      [
        'Sản lượng cuốn này:',
        `${safeItemsPerSheet} con/tờ × ${sheetsInBatch} tờ = ${safeItemsPerSheet * sheetsInBatch} tờ thành phẩm`,
      ],
      ['Thời gian xuất file:', tsString],
    ];

    const bodyTopY = boxY + boxH - headerH - Math.min(18 * MM_TO_PT, boxH * 0.08);
    const rowStepY = Math.min(16 * MM_TO_PT, Math.max(18, (boxH - headerH) / (rows.length + 1.5)));
    const labelSize = Math.max(9, Math.min(13, rowStepY * 0.32));
    const valSize = Math.max(11, Math.min(16, rowStepY * 0.42));

    rows.forEach(([label, value], idx) => {
      const yPos = bodyTopY - idx * rowStepY;
      if (yPos < boxY + 14) return;
      slipFront.drawText(formatSafePdfText(label, regularUnicodeOk), {
        x: padX,
        y: yPos,
        size: labelSize,
        font: regularFont,
        color: slateMid,
      });
      slipFront.drawText(formatSafePdfText(value, unicodeOk), {
        x: padX,
        y: yPos - valSize * 1.15,
        size: valSize,
        font: boldFont,
        color: slateDark,
      });
    });

    // 2. If Duplex, insert Slip Sheet BACK page so Front/Back parity NEVER shifts!
    if (isDuplex) {
      const slipBack = outDoc.addPage([pageW, pageH]);
      slipBack.drawRectangle({
        x: boxX,
        y: boxY,
        width: boxW,
        height: boxH,
        color: white,
        borderColor: amber,
        borderWidth: 2,
      });
      slipBack.drawText(
        formatSafePdfText(
          `MẶT SAU TỜ MẸC BÌA — CUỐN ${batchNumStr} / ${batchTotalStr} (Giữ chẵn mặt in 2 mặt)`,
          unicodeOk
        ),
        {
          x: padX,
          y: pageH / 2,
          size: Math.max(11, Math.min(16, titleSize * 0.7)),
          font: boldFont,
          color: slateMid,
        }
      );
    }

    // 3. Copy batch pages from imposed PDF
    const pageIndicesToCopy = [];
    for (let p = startPageIdx; p < endPageIdxExcl; p++) {
      pageIndicesToCopy.push(p);
    }
    const copiedPages = await outDoc.copyPages(srcDoc, pageIndicesToCopy);
    for (const cp of copiedPages) {
      outDoc.addPage(cp);
    }
  }

  const outBytes = await outDoc.save();
  return {
    pdfBytes: outBytes,
    batchCount,
    slipSheetsInserted: batchCount,
    totalPages: outDoc.getPageCount(),
  };
}

/**
 * Split an imposed PDF into RIP-safe chunked PDF files.
 * When `isDuplex` is `true`, `maxPagesPerChunk` is rounded to an even positive integer (`>= 2`)
 * so Front/Back pairs of a physical duplex sheet are NEVER split across two chunk files.
 *
 * @param {Uint8Array} pdfBytes
 * @param {{ maxPagesPerChunk?: number, isDuplex?: boolean, baseFileName?: string }} [options]
 * @returns {Promise<Array<{ partIndex: number, totalParts: number, startPage: number, endPage: number, fileName: string, bytes: Uint8Array }>>}
 */
export async function exportChunkedPdfFiles(
  pdfBytes,
  { maxPagesPerChunk = 500, isDuplex = false, baseFileName = 'Binh_Cat_Xen' } = {}
) {
  if (!pdfBytes || pdfBytes.byteLength === 0) {
    throw new Error('Thiếu dữ liệu PDF để chia nhỏ file RIP.');
  }

  const inputBytes = pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes);
  const srcDoc = await PDFDocument.load(inputBytes, { ignoreEncryption: true });
  const totalPages = srcDoc.getPageCount();
  if (totalPages === 0) return [];

  const cleanBase =
    String(baseFileName || 'Binh_Cat_Xen')
      .trim()
      .replace(/\.pdf$/i, '')
      .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_') || 'Binh_Cat_Xen';

  const rawMax = Math.floor(Number(maxPagesPerChunk) || 0);
  if (rawMax <= 0) {
    return [
      {
        partIndex: 1,
        totalParts: 1,
        startPage: 1,
        endPage: totalPages,
        fileName: `${cleanBase}.pdf`,
        bytes: inputBytes,
      },
    ];
  }

  // Round to an even number (>= 2) when duplex so Front/Back pairs never split across files
  const effectiveMaxPages = isDuplex
    ? rawMax <= 2
      ? 2
      : rawMax - (rawMax % 2)
    : Math.max(1, rawMax);

  if (totalPages <= effectiveMaxPages) {
    return [
      {
        partIndex: 1,
        totalParts: 1,
        startPage: 1,
        endPage: totalPages,
        fileName: `${cleanBase}.pdf`,
        bytes: inputBytes,
      },
    ];
  }

  const totalParts = Math.ceil(totalPages / effectiveMaxPages);
  const padWidth = Math.max(2, String(totalParts).length);
  const chunks = [];

  for (let c = 0; c < totalParts; c++) {
    const startIdx = c * effectiveMaxPages;
    const endIdxExcl = Math.min(totalPages, startIdx + effectiveMaxPages);
    const partDoc = await PDFDocument.create();
    const indices = [];
    for (let i = startIdx; i < endIdxExcl; i++) indices.push(i);
    const copied = await partDoc.copyPages(srcDoc, indices);
    for (const cp of copied) partDoc.addPage(cp);

    const partIndex = c + 1;
    const partStr = String(partIndex).padStart(padWidth, '0');
    chunks.push({
      partIndex,
      totalParts,
      startPage: startIdx + 1,
      endPage: endIdxExcl,
      fileName: `${cleanBase}_Phan_${partStr}.pdf`,
      bytes: await partDoc.save(),
    });
  }

  return chunks;
}
