import { PDFDocument, cmyk, degrees } from 'pdf-lib';
import { embedVietnameseFont, normalizeVietnamesePdfText } from './pdfFontRegistry.js';

const MM_TO_PT = 72 / 25.4;

/**
 * Realistic Vietnamese commercial printshop paper stocks with empirical single-sheet caliper (mm).
 */
export const VN_BOOK_PAPER_PRESETS = Object.freeze([
  Object.freeze({ id: 'ford_70', labelVi: 'Ford 70gsm (0.090 mm)', gsm: 70, category: 'ford', caliperMm: 0.090 }),
  Object.freeze({ id: 'ford_80', labelVi: 'Ford 80gsm (0.105 mm)', gsm: 80, category: 'ford', caliperMm: 0.105 }),
  Object.freeze({ id: 'ford_100', labelVi: 'Ford 100gsm (0.130 mm)', gsm: 100, category: 'ford', caliperMm: 0.130 }),
  Object.freeze({ id: 'ford_120', labelVi: 'Ford 120gsm (0.155 mm)', gsm: 120, category: 'ford', caliperMm: 0.155 }),
  Object.freeze({ id: 'couche_100', labelVi: 'Couche 100gsm (0.085 mm)', gsm: 100, category: 'couche', caliperMm: 0.085 }),
  Object.freeze({ id: 'couche_120', labelVi: 'Couche 120gsm (0.100 mm)', gsm: 120, category: 'couche', caliperMm: 0.100 }),
  Object.freeze({ id: 'couche_150', labelVi: 'Couche 150gsm (0.125 mm)', gsm: 150, category: 'couche', caliperMm: 0.125 }),
  Object.freeze({ id: 'couche_200', labelVi: 'Couche 200gsm (0.175 mm)', gsm: 200, category: 'couche', caliperMm: 0.175 }),
  Object.freeze({ id: 'couche_250', labelVi: 'Couche 250gsm (0.230 mm)', gsm: 250, category: 'couche', caliperMm: 0.230 }),
  Object.freeze({ id: 'couche_300', labelVi: 'Couche 300gsm (0.285 mm)', gsm: 300, category: 'couche', caliperMm: 0.285 }),
  Object.freeze({ id: 'ivory_250', labelVi: 'Ivory 250gsm (0.320 mm)', gsm: 250, category: 'ivory', caliperMm: 0.320 }),
  Object.freeze({ id: 'ivory_300', labelVi: 'Ivory 300gsm (0.380 mm)', gsm: 300, category: 'ivory', caliperMm: 0.380 }),
  Object.freeze({ id: 'art_120', labelVi: 'Mỹ thuật 120gsm (0.165 mm)', gsm: 120, category: 'art', caliperMm: 0.165 }),
]);

/**
 * Standard Vietnamese bindery glue & sewing spine allowances (mm).
 */
export const BINDING_GLUE_PRESETS = Object.freeze([
  Object.freeze({ id: 'eva', labelVi: 'Keo nhiệt EVA (+0.8 mm)', glueMm: 0.8 }),
  Object.freeze({ id: 'pur', labelVi: 'Keo PUR cao cấp (+0.5 mm)', glueMm: 0.5 }),
  Object.freeze({ id: 'sewn_glue', labelVi: 'Khâu chỉ + Vào keo (+1.2 mm)', glueMm: 1.2 }),
  Object.freeze({ id: 'none', labelVi: 'Không bù keo (0 mm)', glueMm: 0 }),
]);

/**
 * Recommend creep compensation per nested folded sheet (mm).
 * Each nested folded sheet wraps around the inner stack on both sides, adding ~2x single-sheet caliper.
 *
 * @param {number} paperThicknessMm Single-sheet caliper in mm
 * @returns {number}
 */
export function recommendCreepPerSheetMm(paperThicknessMm) {
  return Number((Math.max(0, Number(paperThicknessMm) || 0.1) * 2).toFixed(3));
}

/**
 * Calculate exact spine thickness (mm) for Perfect Bound / Smyth-Sewn books.
 *
 * @param {object} opts
 * @param {number} opts.interiorPageCount Total interior pages (e.g. 120)
 * @param {number} [opts.paperThicknessMm=0.1] Single sheet caliper in mm (e.g. Ford 80gsm ≈ 0.105mm, Couche 150gsm ≈ 0.125mm)
 * @param {number} [opts.glueAllowanceMm=0.6] Hot-melt / PUR glue & cover fold allowance (mm)
 * @param {string} [opts.paperPresetId] Optional ID from VN_BOOK_PAPER_PRESETS
 * @param {string} [opts.glueType] Optional ID from BINDING_GLUE_PRESETS
 * @returns {{ leaves: number, rawPaperMm: number, glueMm: number, spineMm: number, caliperMm: number, recommendedCreepMm: number, paperLabelVi: string }}
 */
export function calculateSpineThicknessMm({
  interiorPageCount,
  paperThicknessMm = 0.1,
  glueAllowanceMm = 0.6,
  paperPresetId,
  glueType,
} = {}) {
  const pages = Math.max(2, Math.floor(Number(interiorPageCount) || 2));
  const leaves = Math.ceil(pages / 2);

  const matchedPaper = paperPresetId
    ? VN_BOOK_PAPER_PRESETS.find((preset) => preset.id === paperPresetId)
    : null;
  const matchedGlue = glueType
    ? BINDING_GLUE_PRESETS.find((preset) => preset.id === glueType)
    : null;

  const caliper = matchedPaper
    ? matchedPaper.caliperMm
    : Math.max(0.04, Number(paperThicknessMm) || 0.1);
  const glue = matchedGlue
    ? Math.max(0, Number(matchedGlue.glueMm))
    : Math.max(0, Number(glueAllowanceMm) || 0);

  const rawPaperMm = Number((leaves * caliper).toFixed(2));
  const glueMm = Number(glue.toFixed(2));
  const spineMm = Number((rawPaperMm + glue).toFixed(2));
  const recommendedCreepMm = recommendCreepPerSheetMm(caliper);
  const paperLabelVi = matchedPaper
    ? matchedPaper.labelVi
    : `Tùy chỉnh (${caliper.toFixed(3)} mm)`;

  return {
    leaves,
    rawPaperMm,
    glueMm,
    spineMm,
    caliperMm: caliper,
    recommendedCreepMm,
    paperLabelVi,
  };
}

/**
 * Compute Smyth-Sewn (Khâu chỉ chia tép) signatures with stepping collation marks
 * along the spine so bindery operators can verify signature order at a glance.
 *
 * @param {number} totalPages
 * @param {4|8|12|16|20|24|32} [pagesPerSignature=16]
 * @returns {{ signatureCount: number, paddedPages: number, signatures: Array<{ index: number, startPage: number, endPage: number, collationMarkYmm: number }> }}
 */
export function computeSmythSewnSignatures(totalPages, pagesPerSignature = 16) {
  const validSizes = [4, 8, 12, 16, 20, 24, 32];
  const pps = validSizes.includes(Number(pagesPerSignature)) ? Number(pagesPerSignature) : 16;
  const pages = Math.max(4, Math.floor(Number(totalPages) || 4));
  const signatureCount = Math.ceil(pages / pps);
  const paddedPages = signatureCount * pps;
  const signatures = [];
  for (let i = 0; i < signatureCount; i++) {
    signatures.push({
      index: i + 1,
      startPage: i * pps + 1,
      endPage: Math.min((i + 1) * pps, pages),
      // Step collation mark 4mm down per signature (wrapping every 25 signatures)
      collationMarkYmm: 20 + (i % 25) * 4,
    });
  }
  return { signatureCount, paddedPages, signatures };
}

/**
 * Export a 1:1 Production Cover Spread PDF (Back Cover + Spine + Front Cover,
 * plus optional French Flaps: Tai Bìa 4 on left & Tai Bìa 1 on right)
 * with 4 or 6 Cyan dashed crease/score lines and exact Bleed margins.
 *
 * @param {object} opts
 * @param {Uint8Array} opts.sourcePdfBytes
 * @param {number} [opts.frontCoverPageIdx=0] 0-based page index for Front Cover (Bìa 1)
 * @param {number} [opts.backCoverPageIdx=-1] 0-based page index for Back Cover (Bìa 4; -1 = last page)
 * @param {number} opts.spineMm Calculated spine width in mm
 * @param {number} [opts.bleedMm=3] Outer bleed in mm
 * @param {number} [opts.hingeOffsetMm=6] Side hinge crease distance from spine (mm)
 * @param {number} [opts.flapWidthMm=0] French flap width per side in mm (0 = no flaps)
 * @param {number} [opts.flapTurnInMm=1.5] Outer fold turn-in compensation note (mm)
 * @returns {Promise<{ pdfBytes: Uint8Array, spreadWidthMm: number, spreadHeightMm: number, spineMm: number, flapWidthMm: number, flapTurnInMm: number, creasePositionsMm: number[] }>}
 */
export async function exportBookletCoverSpreadPdf({
  sourcePdfBytes,
  frontCoverPageIdx = 0,
  backCoverPageIdx = -1,
  spineMm = 8,
  bleedMm = 3,
  hingeOffsetMm = 6,
  flapWidthMm = 0,
  flapTurnInMm = 1.5,
}) {
  if (!sourcePdfBytes || sourcePdfBytes.length === 0) {
    throw new Error('Thiếu file PDF nguồn để tách Spread Bìa.');
  }
  const srcDoc = await PDFDocument.load(sourcePdfBytes);
  const count = srcDoc.getPageCount();
  const fIdx = Math.max(0, Math.min(count - 1, Number(frontCoverPageIdx) || 0));
  const bIdx =
    backCoverPageIdx < 0
      ? Math.max(0, count - 1)
      : Math.max(0, Math.min(count - 1, Number(backCoverPageIdx)));

  const frontPage = srcDoc.getPage(fIdx);
  const { width: pageWpt, height: pageHpt } = frontPage.getSize();
  const pageWmm = pageWpt / MM_TO_PT;
  const pageHmm = pageHpt / MM_TO_PT;

  const spine = Math.max(1, Number(spineMm) || 5);
  const bleed = Math.max(0, Number(bleedMm) || 0);
  const hinge = Math.max(0, Number(hingeOffsetMm) || 0);
  const flapRaw = Number(flapWidthMm);
  const flap = Number.isFinite(flapRaw) && flapRaw > 0 ? Number(flapRaw.toFixed(2)) : 0;
  const hasFlaps = flap > 0;
  const turnInRaw = Number(flapTurnInMm);
  const turnIn = Number.isFinite(turnInRaw) && turnInRaw >= 0 ? Number(turnInRaw.toFixed(2)) : 1.5;

  const totalTrimWidthMm = hasFlaps
    ? pageWmm * 2 + spine + flap * 2
    : pageWmm * 2 + spine;
  const spreadWidthMm = Number((totalTrimWidthMm + bleed * 2).toFixed(2));
  const spreadHeightMm = Number((pageHmm + bleed * 2).toFixed(2));

  const outDoc = await PDFDocument.create();
  const spreadPage = outDoc.addPage([spreadWidthMm * MM_TO_PT, spreadHeightMm * MM_TO_PT]);

  const [embBack, embFront] = await outDoc.embedPdf(srcDoc, [bIdx, fIdx]);

  // Draw Back Cover (shifted inward by flap when French Flaps are active) and Front Cover
  spreadPage.drawPage(embBack, {
    x: (bleed + flap) * MM_TO_PT,
    y: bleed * MM_TO_PT,
    width: pageWpt,
    height: pageHpt,
  });
  spreadPage.drawPage(embFront, {
    x: (bleed + flap + pageWmm + spine) * MM_TO_PT,
    y: bleed * MM_TO_PT,
    width: pageWpt,
    height: pageHpt,
  });

  // Set accurate TrimBox (excluding outer bleed) and BleedBox
  spreadPage.setTrimBox(
    bleed * MM_TO_PT,
    bleed * MM_TO_PT,
    totalTrimWidthMm * MM_TO_PT,
    pageHmm * MM_TO_PT
  );
  spreadPage.setBleedBox(0, 0, spreadWidthMm * MM_TO_PT, spreadHeightMm * MM_TO_PT);

  // Draw 4 (standard) or 6 (French Flap) Cyan dashed crease/score tick marks outside trim area
  const spineLeftMm = bleed + flap + pageWmm;
  const spineRightMm = bleed + flap + pageWmm + spine;
  const creasePositionsMm = hasFlaps
    ? [
        Number((bleed + flap).toFixed(2)),
        Number((spineLeftMm - hinge).toFixed(2)),
        Number(spineLeftMm.toFixed(2)),
        Number(spineRightMm.toFixed(2)),
        Number((spineRightMm + hinge).toFixed(2)),
        Number((bleed + flap + pageWmm * 2 + spine).toFixed(2)),
      ]
    : [
        Number((spineLeftMm - hinge).toFixed(2)),
        Number(spineLeftMm.toFixed(2)),
        Number(spineRightMm.toFixed(2)),
        Number((spineRightMm + hinge).toFixed(2)),
      ];

  const tickLenPt = Math.max(2.5, bleed) * MM_TO_PT;
  const totalHpt = spreadHeightMm * MM_TO_PT;
  const cyanCmyk = cmyk(1, 0, 0, 0);

  for (const xMm of creasePositionsMm) {
    const xPt = xMm * MM_TO_PT;
    // Bottom crease tick
    spreadPage.drawLine({
      start: { x: xPt, y: 0 },
      end: { x: xPt, y: tickLenPt },
      thickness: 0.4,
      color: cyanCmyk,
      dashArray: [2, 1.5],
    });
    // Top crease tick
    spreadPage.drawLine({
      start: { x: xPt, y: totalHpt - tickLenPt },
      end: { x: xPt, y: totalHpt },
      thickness: 0.4,
      color: cyanCmyk,
      dashArray: [2, 1.5],
    });
  }

  return {
    pdfBytes: await outDoc.save(),
    spreadWidthMm,
    spreadHeightMm,
    spineMm: spine,
    flapWidthMm: flap,
    flapTurnInMm: hasFlaps ? turnIn : 0,
    creasePositionsMm,
  };
}

/**
 * Apply Back-to-Back 180° rotation (Dán đối lưng 180° / Layflat) to every even/back sheet
 * of an imposed PDF so opposing pages align head-to-head when folded & glued back-to-back.
 *
 * @param {Uint8Array} imposedPdfBytes
 * @returns {Promise<{ pdfBytes: Uint8Array, pageCount: number, rotatedPages: number[] }>}
 */
export async function exportBackToBack180Pdf(imposedPdfBytes) {
  if (!imposedPdfBytes || imposedPdfBytes.length === 0) {
    throw new Error('Thiếu dữ liệu PDF để áp dụng Dán đối lưng 180°.');
  }
  const doc = await PDFDocument.load(imposedPdfBytes);
  const count = doc.getPageCount();
  const rotatedPages = [];

  for (let i = 0; i < count; i++) {
    if (i % 2 === 1) {
      const page = doc.getPage(i);
      const curAngle = page.getRotation().angle || 0;
      page.setRotation(degrees((curAngle + 180) % 360));
      rotatedPages.push(i + 1);
    }
  }

  return {
    pdfBytes: await doc.save(),
    pageCount: count,
    rotatedPages,
  };
}

function drawSafeLabel(page, font, textVi, textAscii, options) {
  const normalizedVi = normalizeVietnamesePdfText(textVi);
  try {
    const w = font.widthOfTextAtSize(normalizedVi, options.size);
    const x = options.centered ? options.x - w / 2 : options.x;
    page.drawText(normalizedVi, { ...options, x });
  } catch {
    const w = font.widthOfTextAtSize(textAscii, options.size);
    const x = options.centered ? options.x - w / 2 : options.x;
    page.drawText(textAscii, { ...options, x });
  }
}

/**
 * Generate a 1:1 Blank Cover + Spine Template PDF for graphic designers.
 * Shows Back Cover (Bìa 4), Spine (Gáy), Front Cover (Bìa 1), optional French Flaps
 * (Tai Bìa 4 & Tai Bìa 1), Bleed box, 4 or 6 Cyan dashed crease lines,
 * and clear mm dimension labels.
 *
 * @param {object} opts
 * @param {number} opts.trimWmm Single cover page trim width in mm (e.g. 148 for A5)
 * @param {number} opts.trimHmm Single cover page trim height in mm (e.g. 210 for A5)
 * @param {number} opts.spineMm Calculated spine thickness in mm (e.g. 12)
 * @param {number} [opts.bleedMm=3] Outer bleed in mm
 * @param {number} [opts.hingeOffsetMm=6] Side hinge crease distance from spine in mm
 * @param {number} [opts.flapWidthMm=0] Optional French flap width per side in mm (0 = no flaps)
 * @param {number} [opts.flapTurnInMm=1.5] Outer fold turn-in compensation note in mm
 * @param {string} [opts.fontKey] Optional pdfFontRegistry key
 * @param {object} [opts.fontOptions] Optional loader options for embedVietnameseFont
 * @returns {Promise<Uint8Array>} Print-ready blank cover template PDF bytes (with non-enumerable spread/flap metadata attached)
 */
export async function exportBlankCoverTemplatePdf({
  trimWmm,
  trimHmm,
  spineMm,
  bleedMm = 3,
  hingeOffsetMm = 6,
  flapWidthMm = 0,
  flapTurnInMm = 1.5,
  fontKey,
  fontOptions,
} = {}) {
  const trimW = Math.max(20, Number(trimWmm) || 148);
  const trimH = Math.max(20, Number(trimHmm) || 210);
  const spine = Math.max(1, Number(spineMm) || 8);
  const bleed = Math.max(0, Number(bleedMm) || 0);
  const hinge = Math.max(0, Number(hingeOffsetMm) || 0);
  const flapRaw = Number(flapWidthMm);
  const flap = Number.isFinite(flapRaw) && flapRaw > 0 ? Number(flapRaw.toFixed(2)) : 0;
  const hasFlaps = flap > 0;
  const turnInRaw = Number(flapTurnInMm);
  const turnIn = Number.isFinite(turnInRaw) && turnInRaw >= 0 ? Number(turnInRaw.toFixed(2)) : 1.5;

  const totalTrimWidthMm = hasFlaps
    ? Number((trimW * 2 + spine + flap * 2).toFixed(2))
    : Number((trimW * 2 + spine).toFixed(2));
  const spreadWidthMm = Number((totalTrimWidthMm + bleed * 2).toFixed(2));
  const spreadHeightMm = Number((trimH + bleed * 2).toFixed(2));

  const spreadWpt = spreadWidthMm * MM_TO_PT;
  const spreadHpt = spreadHeightMm * MM_TO_PT;
  const bleedPt = bleed * MM_TO_PT;
  const flapPt = flap * MM_TO_PT;
  const trimWpt = trimW * MM_TO_PT;
  const trimHpt = trimH * MM_TO_PT;
  const spinePt = spine * MM_TO_PT;

  const outDoc = await PDFDocument.create();
  const page = outDoc.addPage([spreadWpt, spreadHpt]);

  // Set accurate TrimBox and BleedBox
  page.setTrimBox(bleedPt, bleedPt, totalTrimWidthMm * MM_TO_PT, trimHpt);
  page.setBleedBox(0, 0, spreadWpt, spreadHpt);

  const font = await embedVietnameseFont(outDoc, fontKey, fontOptions);

  const cyanCmyk = cmyk(1, 0, 0, 0);
  const magentaCmyk = cmyk(0, 0.85, 0.2, 0);
  const darkCmyk = cmyk(0, 0, 0, 0.85);
  const mutedCmyk = cmyk(0, 0, 0, 0.55);
  const spineFillCmyk = cmyk(0.08, 0, 0.04, 0.02);
  const panelFillCmyk = cmyk(0, 0, 0, 0.03);
  const flapFillCmyk = cmyk(0.05, 0.01, 0.08, 0.02);

  // 1. Light panel fills (optional Left Flap, Back Cover, Spine, Front Cover, optional Right Flap)
  if (hasFlaps) {
    page.drawRectangle({
      x: bleedPt,
      y: bleedPt,
      width: flapPt,
      height: trimHpt,
      color: flapFillCmyk,
    });
    page.drawRectangle({
      x: bleedPt + flapPt + trimWpt + spinePt + trimWpt,
      y: bleedPt,
      width: flapPt,
      height: trimHpt,
      color: flapFillCmyk,
    });
  }
  page.drawRectangle({
    x: bleedPt + flapPt,
    y: bleedPt,
    width: trimWpt,
    height: trimHpt,
    color: panelFillCmyk,
  });
  page.drawRectangle({
    x: bleedPt + flapPt + trimWpt,
    y: bleedPt,
    width: spinePt,
    height: trimHpt,
    color: spineFillCmyk,
  });
  page.drawRectangle({
    x: bleedPt + flapPt + trimWpt + spinePt,
    y: bleedPt,
    width: trimWpt,
    height: trimHpt,
    color: panelFillCmyk,
  });

  // 2. Bleed box outline (outer dashed magenta)
  if (bleed > 0) {
    page.drawRectangle({
      x: 0.5,
      y: 0.5,
      width: spreadWpt - 1,
      height: spreadHpt - 1,
      borderColor: magentaCmyk,
      borderWidth: 0.6,
      borderDashArray: [4, 2],
    });
  }

  // 3. Trim box outline (solid black)
  page.drawRectangle({
    x: bleedPt,
    y: bleedPt,
    width: totalTrimWidthMm * MM_TO_PT,
    height: trimHpt,
    borderColor: darkCmyk,
    borderWidth: 0.8,
  });

  // 4. Four (standard) or Six (French Flap) Cyan dashed crease lines
  const spineLeftMm = bleed + flap + trimW;
  const spineRightMm = bleed + flap + trimW + spine;
  const creasePositionsMm = hasFlaps
    ? [
        Number((bleed + flap).toFixed(2)),
        Number((spineLeftMm - hinge).toFixed(2)),
        Number(spineLeftMm.toFixed(2)),
        Number(spineRightMm.toFixed(2)),
        Number((spineRightMm + hinge).toFixed(2)),
        Number((bleed + flap + trimW * 2 + spine).toFixed(2)),
      ]
    : [
        Number((spineLeftMm - hinge).toFixed(2)),
        Number(spineLeftMm.toFixed(2)),
        Number(spineRightMm.toFixed(2)),
        Number((spineRightMm + hinge).toFixed(2)),
      ];

  for (let i = 0; i < creasePositionsMm.length; i++) {
    const xPt = creasePositionsMm[i] * MM_TO_PT;
    const isSpineEdge = hasFlaps ? i === 2 || i === 3 : i === 1 || i === 2;
    const isFlapEdge = hasFlaps && (i === 0 || i === 5);
    page.drawLine({
      start: { x: xPt, y: 0 },
      end: { x: xPt, y: spreadHpt },
      thickness: isSpineEdge || isFlapEdge ? 0.8 : 0.5,
      color: cyanCmyk,
      dashArray: isSpineEdge ? [4, 2] : isFlapEdge ? [5, 2] : [2, 2],
    });
  }

  // 5. Clear panel & mm dimension labels
  const centerY = bleedPt + trimHpt * 0.54;
  const subY = bleedPt + trimHpt * 0.46;
  const backCenterX = bleedPt + flapPt + trimWpt / 2;
  const spineCenterX = bleedPt + flapPt + trimWpt + spinePt / 2;
  const frontCenterX = bleedPt + flapPt + trimWpt + spinePt + trimWpt / 2;

  const titleSize = Math.min(18, Math.max(10, trimW * 0.1));
  const subSize = Math.min(11, Math.max(7.5, trimW * 0.065));

  // Optional French Flap panels (Tai Bìa 4 on left, Tai Bìa 1 on right)
  if (hasFlaps) {
    const leftFlapCenterX = bleedPt + flapPt / 2;
    const rightFlapCenterX = bleedPt + flapPt + trimWpt * 2 + spinePt + flapPt / 2;
    const flapTitleSize = Math.min(13, Math.max(6.5, flap * 0.14));
    const flapSubSize = Math.min(9.5, Math.max(5.5, flap * 0.1));
    const noteY = subY - flapSubSize * 1.5;

    const leftTitleVi = flap >= 55 ? 'TAI BÌA 4 (FLAP)' : 'TAI BÌA 4';
    const leftTitleAscii = flap >= 55 ? 'TAI BIA 4 (FLAP)' : 'TAI BIA 4';
    const rightTitleVi = flap >= 55 ? 'TAI BÌA 1 (FLAP)' : 'TAI BÌA 1';
    const rightTitleAscii = flap >= 55 ? 'TAI BIA 1 (FLAP)' : 'TAI BIA 1';

    drawSafeLabel(page, font, leftTitleVi, leftTitleAscii, {
      x: leftFlapCenterX,
      y: centerY,
      size: flapTitleSize,
      font,
      color: darkCmyk,
      centered: true,
    });
    drawSafeLabel(page, font, `${flap} × ${trimH} mm`, `${flap} x ${trimH} mm`, {
      x: leftFlapCenterX,
      y: subY,
      size: flapSubSize,
      font,
      color: mutedCmyk,
      centered: true,
    });

    drawSafeLabel(page, font, rightTitleVi, rightTitleAscii, {
      x: rightFlapCenterX,
      y: centerY,
      size: flapTitleSize,
      font,
      color: darkCmyk,
      centered: true,
    });
    drawSafeLabel(page, font, `${flap} × ${trimH} mm`, `${flap} x ${trimH} mm`, {
      x: rightFlapCenterX,
      y: subY,
      size: flapSubSize,
      font,
      color: mutedCmyk,
      centered: true,
    });

    if (turnIn > 0) {
      const turnInSize = Math.max(5, flapSubSize * 0.85);
      drawSafeLabel(page, font, `Bù gấp mép: -${turnIn} mm`, `Turn-in: -${turnIn} mm`, {
        x: leftFlapCenterX,
        y: noteY,
        size: turnInSize,
        font,
        color: cyanCmyk,
        centered: true,
      });
      drawSafeLabel(page, font, `Bù gấp mép: -${turnIn} mm`, `Turn-in: -${turnIn} mm`, {
        x: rightFlapCenterX,
        y: noteY,
        size: turnInSize,
        font,
        color: cyanCmyk,
        centered: true,
      });
    }
  }

  // Back Cover (Bìa 4)
  drawSafeLabel(page, font, 'BÌA 4 (BACK COVER)', 'BIA 4 (BACK COVER)', {
    x: backCenterX,
    y: centerY,
    size: titleSize,
    font,
    color: darkCmyk,
    centered: true,
  });
  drawSafeLabel(page, font, `${trimW} × ${trimH} mm`, `${trimW} x ${trimH} mm`, {
    x: backCenterX,
    y: subY,
    size: subSize,
    font,
    color: mutedCmyk,
    centered: true,
  });

  // Front Cover (Bìa 1)
  drawSafeLabel(page, font, 'BÌA 1 (FRONT COVER)', 'BIA 1 (FRONT COVER)', {
    x: frontCenterX,
    y: centerY,
    size: titleSize,
    font,
    color: darkCmyk,
    centered: true,
  });
  drawSafeLabel(page, font, `${trimW} × ${trimH} mm`, `${trimW} x ${trimH} mm`, {
    x: frontCenterX,
    y: subY,
    size: subSize,
    font,
    color: mutedCmyk,
    centered: true,
  });

  // Spine (Gáy) — rotated 90° vertically along spine center
  const spineFontSize = Math.min(10, Math.max(6, spine * 0.65));
  drawSafeLabel(page, font, `GÁY (SPINE) ${spine} mm`, `GAY (SPINE) ${spine} mm`, {
    x: spineCenterX + spineFontSize * 0.35,
    y: bleedPt + trimHpt * 0.38,
    size: spineFontSize,
    font,
    color: cyanCmyk,
    rotate: degrees(90),
    centered: false,
  });

  // Header & Footer summary dimensions
  const flapInfoVi = hasFlaps ? ` · Tai gấp: 2 × ${flap} mm (bù gấp ${turnIn} mm)` : '';
  const flapInfoAscii = hasFlaps ? ` | Flaps: 2 x ${flap} mm (turn-in ${turnIn} mm)` : '';
  const headerTextVi = `KHỔ TRẢI BÌA: ${spreadWidthMm} × ${spreadHeightMm} mm (Trim: ${totalTrimWidthMm} × ${trimH} mm · Gáy: ${spine} mm${flapInfoVi} · Bleed: ${bleed} mm · Cấn bản lề: ${hinge} mm)`;
  const headerTextAscii = `COVER SPREAD: ${spreadWidthMm} x ${spreadHeightMm} mm (Trim: ${totalTrimWidthMm} x ${trimH} mm | Spine: ${spine} mm${flapInfoAscii} | Bleed: ${bleed} mm | Hinge: ${hinge} mm)`;
  drawSafeLabel(page, font, headerTextVi, headerTextAscii, {
    x: spreadWpt / 2,
    y: bleedPt + trimHpt - 14,
    size: 7.5,
    font,
    color: darkCmyk,
    centered: true,
  });

  const creaseCount = creasePositionsMm.length;
  const footerTextVi = `${creaseCount} đường cấn Cyan (X mm): ${creasePositionsMm.join(' / ')} mm`;
  const footerTextAscii = `${creaseCount} Cyan Crease Lines (X mm): ${creasePositionsMm.join(' / ')} mm`;
  drawSafeLabel(page, font, footerTextVi, footerTextAscii, {
    x: spreadWpt / 2,
    y: bleedPt + 8,
    size: 7.5,
    font,
    color: cyanCmyk,
    centered: true,
  });

  const pdfBytes = await outDoc.save();
  Object.defineProperties(pdfBytes, {
    pdfBytes: { value: pdfBytes, enumerable: false },
    spreadWidthMm: { value: spreadWidthMm, enumerable: false },
    spreadHeightMm: { value: spreadHeightMm, enumerable: false },
    spineMm: { value: spine, enumerable: false },
    flapWidthMm: { value: flap, enumerable: false },
    flapTurnInMm: { value: hasFlaps ? turnIn : 0, enumerable: false },
    creasePositionsMm: { value: creasePositionsMm, enumerable: false },
  });
  return pdfBytes;
}
