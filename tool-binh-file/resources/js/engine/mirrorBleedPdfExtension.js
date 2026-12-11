/**
 * PrintKit V1 — Mirror Bleed & Source Trim Inspector (Additive, 0 Locked Files Modified)
 *
 * - Assesses whether PDF pages have a determined trim boundary (explicit TrimBox,
 *   user-specified trim dimensions, or Auto-Crop ink box) before synthesizing bleed.
 * - Generates true 4-edge + 4-corner vector-mirrored PDF bleed around confirmed trim boundaries
 *   so text/logos stay untouched inside TrimBox while edges extend cleanly outward.
 */

import {
  PDFDocument,
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
  rectangle,
  clip,
  endPath,
} from 'pdf-lib';

const MM_TO_PT = 72 / 25.4;

/**
 * Inspect PDF pages to report whether trim boundary is confirmed and which pages lack bleed.
 * Never authorizes blind mirror bleed when trim boundary is undetermined.
 */
export function assessPdfBleedReadiness(pagesMeta = [], config = {}) {
  const safePages = Array.isArray(pagesMeta) ? pagesMeta : [];
  if (safePages.length === 0) {
    return {
      totalPages: 0,
      hasConfirmedTrim: false,
      trimSourceLabel: 'Chưa có trang PDF',
      missingBleedPageIndices: [],
      hasCutContourPages: [],
      canGenerateMirrorBleed: false,
      reasonVi: 'Vui lòng nạp file PDF trước khi kiểm tra tràn lề.',
    };
  }

  const hasForcedTrim = Number(config?.targetTrimW) > 0 && Number(config?.targetTrimH) > 0;
  const autoCropInk = Boolean(config?.autoCropInk);
  const declaredBleedMm = Math.max(0, Number(config?.bleedMm) || 0);

  const missingBleedPageIndices = [];
  const hasCutContourPages = [];
  let confirmedTrimCount = 0;

  for (let i = 0; i < safePages.length; i++) {
    const pg = safePages[i] || {};
    const hasInkTrim = Boolean(autoCropInk && pg.inkBox && pg.inkBox.trimWmm > 2 && pg.inkBox.trimHmm > 2);
    const hasExplicitTrim = Boolean(pg.hasExplicitTrimBox);
    const pageTrimConfirmed = hasExplicitTrim || hasForcedTrim || hasInkTrim;
    if (pageTrimConfirmed) confirmedTrimCount++;

    if (Array.isArray(pg.extractedContours) && pg.extractedContours.length > 0) {
      hasCutContourPages.push(i);
    }

    const existingLeft = hasInkTrim
      ? Number(pg.inkBox.offsetLeftMm) || 0
      : hasExplicitTrim
        ? Number(pg.trimOffsetLeftMm) || 0
        : 0;
    const existingTop = hasInkTrim
      ? Number(pg.inkBox.offsetTopMm) || 0
      : hasExplicitTrim
        ? Number(pg.trimOffsetTopMm) || 0
        : 0;
    const existingBottom = hasInkTrim
      ? Number(pg.inkBox.offsetBottomMm) || 0
      : hasExplicitTrim
        ? Number(pg.trimOffsetBottomMm) || 0
        : 0;
    const minExistingBleed = Math.min(existingLeft, existingTop, existingBottom);

    if (!hasExplicitTrim || minExistingBleed < 0.4) {
      missingBleedPageIndices.push(i);
    }
  }

  const hasConfirmedTrim = confirmedTrimCount === safePages.length;
  const trimSourceLabel = safePages.every((p) => p?.hasExplicitTrimBox)
    ? 'TrimBox gốc trong PDF'
    : hasForcedTrim
      ? `Thành phẩm cài đặt (${Number(config.targetTrimW)}×${Number(config.targetTrimH)} mm)`
      : autoCropInk && hasConfirmedTrim
        ? 'Auto-Crop vùng mực'
        : declaredBleedMm > 0
          ? `Khổ PDF trừ bleed khai báo (${declaredBleedMm} mm)`
          : 'Chưa xác định biên thành phẩm (TrimBox = MediaBox)';

  const canGenerateMirrorBleed = hasConfirmedTrim && missingBleedPageIndices.length > 0;
  const reasonVi = !hasConfirmedTrim
    ? 'Chưa xác định biên thành phẩm (PDF không có TrimBox riêng). Hãy chọn kích thước thành phẩm hoặc bật Auto-Crop trước khi bù tràn lề gương.'
    : missingBleedPageIndices.length === 0
      ? 'Tất cả trang đã có sẵn vùng tràn lề quanh TrimBox.'
      : `Phát hiện ${missingBleedPageIndices.length}/${safePages.length} trang thiếu tràn lề (đã xác định biên thành phẩm).`;

  return {
    totalPages: safePages.length,
    hasConfirmedTrim,
    trimSourceLabel,
    missingBleedPageIndices,
    missingBleedCount: missingBleedPageIndices.length,
    hasCutContourPages,
    canGenerateMirrorBleed,
    reasonVi,
  };
}

/**
 * Resolve confirmed trim box inside source page PDF points (Y-up bottom-left origin).
 * Returns null if trim boundary is NOT confirmed and `allowWholeMediaAsTrim` is false.
 */
function resolveConfirmedPageTrimBoxPt(srcPage, meta, config, allowWholeMediaAsTrim = false) {
  const mb = srcPage.getMediaBox();
  const pageRot = ((srcPage.getRotation()?.angle || 0) % 360 + 360) % 360;
  const swap = pageRot === 90 || pageRot === 270;
  const mediaWpt = swap ? mb.height : mb.width;
  const mediaHpt = swap ? mb.width : mb.height;

  if (config?.autoCropInk && meta?.inkBox && meta.inkBox.trimWmm > 2 && meta.inkBox.trimHmm > 2) {
    const xPt = (Number(meta.inkBox.offsetLeftMm) || 0) * MM_TO_PT;
    const yPt = (Number(meta.inkBox.offsetBottomMm) || 0) * MM_TO_PT;
    const wPt = Math.min(mediaWpt - xPt, (Number(meta.inkBox.trimWmm) || 10) * MM_TO_PT);
    const hPt = Math.min(mediaHpt - yPt, (Number(meta.inkBox.trimHmm) || 10) * MM_TO_PT);
    if (wPt > 2 && hPt > 2) {
      return { confirmed: true, x: xPt, y: yPt, width: wPt, height: hPt, mediaWpt, mediaHpt };
    }
  }

  try {
    const tb = srcPage.getTrimBox();
    const hasExplicitTrimEntry = Boolean(
      meta?.hasExplicitTrimBox || srcPage.node?.get?.(PDFName.of('TrimBox'))
    );
    if (
      tb &&
      tb.width > 2 &&
      tb.height > 2 &&
      (hasExplicitTrimEntry ||
        Math.abs(tb.width - mb.width) > 0.5 ||
        Math.abs(tb.height - mb.height) > 0.5)
    ) {
      return {
        confirmed: true,
        x: Math.max(0, tb.x - mb.x),
        y: Math.max(0, tb.y - mb.y),
        width: tb.width,
        height: tb.height,
        mediaWpt: mb.width,
        mediaHpt: mb.height,
      };
    }
  } catch {
    // ignore missing TrimBox
  }

  const forcedW = Number(config?.targetTrimW) || 0;
  const forcedH = Number(config?.targetTrimH) || 0;
  if (forcedW > 0 && forcedH > 0) {
    const tW = Math.min(mediaWpt, forcedW * MM_TO_PT);
    const tH = Math.min(mediaHpt, forcedH * MM_TO_PT);
    return {
      confirmed: true,
      x: Math.max(0, (mediaWpt - tW) / 2),
      y: Math.max(0, (mediaHpt - tH) / 2),
      width: tW,
      height: tH,
      mediaWpt,
      mediaHpt,
    };
  }

  if (allowWholeMediaAsTrim) {
    return {
      confirmed: true,
      x: 0,
      y: 0,
      width: mb.width,
      height: mb.height,
      mediaWpt: mb.width,
      mediaHpt: mb.height,
    };
  }

  return { confirmed: false, x: 0, y: 0, width: mb.width, height: mb.height, mediaWpt: mb.width, mediaHpt: mb.height };
}

/**
 * Extend 4 outer edges + 4 corners of PDF pages using crisp vector mirror reflections,
 * ONLY when each page's trim boundary is confirmed (or `allowWholeMediaAsTrim` is passed).
 *
 * Output pages set exact `TrimBox(bleedPt, bleedPt, trimW, trimH)` and `BleedBox(0, 0, newW, newH)`
 * so LOCKED `exportImposedPdf` preserves full bleed around TrimBox at 1:1 vector fidelity.
 */
export async function applyMirrorBleedToPdfBytes(
  sourcePdfBytes,
  {
    bleedMm = 2,
    pagesMeta = [],
    config = {},
    allowWholeMediaAsTrim = false,
  } = {}
) {
  const safeBleedMm = Math.max(0, Number(bleedMm) || 0);
  const bytes = sourcePdfBytes instanceof Uint8Array ? sourcePdfBytes : new Uint8Array(sourcePdfBytes);
  if (safeBleedMm <= 0) return { pdfBytes: bytes, extendedPages: 0, skippedPages: [] };

  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const outDoc = await PDFDocument.create();
  const pageCount = srcDoc.getPageCount();
  const bleedPt = safeBleedMm * MM_TO_PT;
  let extendedPages = 0;
  const skippedPages = [];

  for (let i = 0; i < pageCount; i++) {
    const srcPage = srcDoc.getPage(i);
    const meta = pagesMeta[i] || null;
    const trimInfo = resolveConfirmedPageTrimBoxPt(srcPage, meta, config, allowWholeMediaAsTrim);

    if (!trimInfo.confirmed) {
      const [copied] = await outDoc.copyPages(srcDoc, [i]);
      outDoc.addPage(copied);
      skippedPages.push(i + 1);
      continue;
    }

    const trimW = trimInfo.width;
    const trimH = trimInfo.height;
    const offX = trimInfo.x;
    const offY = trimInfo.y;
    const fullW = trimInfo.mediaWpt;
    const fullH = trimInfo.mediaHpt;

    const newW = trimW + 2 * bleedPt;
    const newH = trimH + 2 * bleedPt;
    const outPage = outDoc.addPage([newW, newH]);
    const embedded = await outDoc.embedPage(srcPage);

    // Helper: draw reflected or un-reflected source page clipped cleanly to a target strip rect
    const drawTrimmedTile = (clipRect, ctm) => {
      outPage.pushOperators(
        pushGraphicsState(),
        rectangle(clipRect.x, clipRect.y, clipRect.w, clipRect.h),
        clip(),
        endPath(),
        concatTransformationMatrix(ctm[0], ctm[1], ctm[2], ctm[3], ctm[4], ctm[5])
      );
      outPage.drawPage(embedded, { x: 0, y: 0, width: fullW, height: fullH });
      outPage.pushOperators(popGraphicsState());
    };

    const tx = bleedPt - offX;
    const ty = bleedPt - offY;

    // 4 edges (mirrored seamlessly along each TrimBox edge)
    // Top mirror: y' = bleedPt + trimH + (bleedPt + trimH - y_base) = 2*(bleedPt + trimH) - y_base
    drawTrimmedTile(
      { x: bleedPt, y: bleedPt + trimH, w: trimW, h: bleedPt },
      [1, 0, 0, -1, tx, bleedPt + 2 * trimH + offY]
    );
    // Bottom mirror: y' = bleedPt - (y_base - bleedPt) = 2*bleedPt - y_base
    drawTrimmedTile(
      { x: bleedPt, y: 0, w: trimW, h: bleedPt },
      [1, 0, 0, -1, tx, bleedPt + offY]
    );
    // Left mirror: x' = 2*bleedPt - x_base
    drawTrimmedTile(
      { x: 0, y: bleedPt, w: bleedPt, h: trimH },
      [-1, 0, 0, 1, bleedPt + offX, ty]
    );
    // Right mirror: x' = 2*(bleedPt + trimW) - x_base
    drawTrimmedTile(
      { x: bleedPt + trimW, y: bleedPt, w: bleedPt, h: trimH },
      [-1, 0, 0, 1, bleedPt + 2 * trimW + offX, ty]
    );

    // 4 corners (mirrored both X and Y so corner bleed matches adjoining edges)
    drawTrimmedTile(
      { x: 0, y: bleedPt + trimH, w: bleedPt, h: bleedPt },
      [-1, 0, 0, -1, bleedPt + offX, bleedPt + 2 * trimH + offY]
    );
    drawTrimmedTile(
      { x: bleedPt + trimW, y: bleedPt + trimH, w: bleedPt, h: bleedPt },
      [-1, 0, 0, -1, bleedPt + 2 * trimW + offX, bleedPt + 2 * trimH + offY]
    );
    drawTrimmedTile(
      { x: 0, y: 0, w: bleedPt, h: bleedPt },
      [-1, 0, 0, -1, bleedPt + offX, bleedPt + offY]
    );
    drawTrimmedTile(
      { x: bleedPt + trimW, y: 0, w: bleedPt, h: bleedPt },
      [-1, 0, 0, -1, bleedPt + 2 * trimW + offX, bleedPt + offY]
    );

    // Crisp original TrimBox on top
    drawTrimmedTile(
      { x: bleedPt, y: bleedPt, w: trimW, h: trimH },
      [1, 0, 0, 1, tx, ty]
    );

    outPage.setMediaBox(0, 0, newW, newH);
    outPage.setCropBox(0, 0, newW, newH);
    outPage.setTrimBox(bleedPt, bleedPt, trimW, trimH);
    outPage.setBleedBox(0, 0, newW, newH);
    extendedPages++;
  }

  return {
    pdfBytes: await outDoc.save(),
    extendedPages,
    skippedPages,
  };
}
