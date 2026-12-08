/**
 * PrintKit — Customer File Rescue Engine
 *
 * Pure JS (100% Node-testable) + pure vector `pdf-lib` rescue utilities:
 * 1. `detectInkBoundingBoxFromRgba`: Multi-point perimeter background detection +
 *    optional outer border crop-mark masking (`ignoreEdgeMarginMm`) + isolated 1px
 *    corner-dust filtering + tight top-down `mm` ink bounds & trim margins.
 * 2. `applyAutoTrimBoxesToPdf`: Pure vector PDF cropping (`MediaBox`, `CropBox`,
 *    `TrimBox`, `BleedBox`) honoring effective `CropBox ∩ MediaBox`, negative origins,
 *    and page `/Rotate` (`0°, 90°, 180°, 270°`) without rasterizing artwork.
 * 3. `detectDistinctStickerIslandsFromRgba`: Morphological Euclidean disk dilation +
 *    connected-component labeling + un-dilated tight foreground recovery +
 *    2D covariance/PCA tilt angle & Oriented Bounding Box (`orientedBoxMm`) +
 *    outer border crop-mark masking (`ignoreEdgeMarginMm`) + reading-order sorting.
 * 4. `exportSplitStickerSheetPdf`: Pure vector multi-page sticker splitter via
 *    `outDoc.embedPage(srcPage, clipBox, matrix)` supporting multi-page source islands,
 *    non-zero `MediaBox`/`CropBox`, `/Rotate` (`0°, 90°, 180°, 270°`), per-sticker
 *    `TrimBox`, and exact OBB-centered tilt straightening.
 */

import { PDFDocument, PDFName, degrees } from 'pdf-lib';

export const MM_TO_PT = 72 / 25.4;

function roundMm(val) {
  const n = Number(val) || 0;
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

function roundDeg(val) {
  const n = Number(val) || 0;
  const r = Math.round(n * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
}

function toUint8Array(data) {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  throw new TypeError('PDF bytes must be a Uint8Array or ArrayBuffer.');
}

function normalizeRawRect(rect) {
  const x0 = Number(rect?.x) || 0;
  const y0 = Number(rect?.y) || 0;
  const w = Number(rect?.width) || 0;
  const h = Number(rect?.height) || 0;
  const minX = w >= 0 ? x0 : x0 + w;
  const minY = h >= 0 ? y0 : y0 + h;
  return {
    x: minX,
    y: minY,
    width: Math.abs(w),
    height: Math.abs(h),
  };
}

/**
 * Compute the effective visible PDF page box (`CropBox ∩ MediaBox`, falling back
 * to `MediaBox`) in raw unrotated PDF points, matching ISO 32000-1 & `pdfjsLib` `page.view`.
 */
export function getEffectivePageVisibleBox(page) {
  const mb = normalizeRawRect(page.getMediaBox());
  const cb = normalizeRawRect(page.getCropBox());
  const x0 = Math.max(mb.x, cb.x);
  const y0 = Math.max(mb.y, cb.y);
  const x1 = Math.min(mb.x + mb.width, cb.x + cb.width);
  const y1 = Math.min(mb.y + mb.height, cb.y + cb.height);
  if (x1 > x0 + 0.5 && y1 > y0 + 0.5) {
    return {
      x: x0,
      y: y0,
      width: x1 - x0,
      height: y1 - y0,
    };
  }
  return cb.width > 0.5 && cb.height > 0.5 ? cb : mb;
}

/**
 * Normalize a PDF page's `/Rotate` entry (clockwise viewer degrees) to `0 | 90 | 180 | 270`.
 */
export function getNormalizedPageRotationDeg(page) {
  const raw = Number(page.getRotation()?.angle) || 0;
  const snapped = Math.round(raw / 90) * 90;
  return ((snapped % 360) + 360) % 360;
}

/**
 * Map a top-down viewer rectangle `(vxPt, vyPt, vwPt, vhPt)` (in rotated viewer points)
 * back to raw unrotated PDF user-space `{ left, bottom, right, top, x, y, width, height }`.
 */
export function mapViewportRectPtToRawPdfBox(visibleBox, rotateDeg, vxPt, vyPt, vwPt, vhPt) {
  const xMin = visibleBox.x;
  const yMin = visibleBox.y;
  const xMax = visibleBox.x + visibleBox.width;
  const yMax = visibleBox.y + visibleBox.height;

  let left;
  let right;
  let bottom;
  let top;

  if (rotateDeg === 90) {
    left = xMin + vyPt;
    right = xMin + vyPt + vhPt;
    bottom = yMin + vxPt;
    top = yMin + vxPt + vwPt;
  } else if (rotateDeg === 180) {
    left = xMax - (vxPt + vwPt);
    right = xMax - vxPt;
    bottom = yMin + vyPt;
    top = yMin + vyPt + vhPt;
  } else if (rotateDeg === 270) {
    left = xMax - (vyPt + vhPt);
    right = xMax - vyPt;
    bottom = yMax - (vxPt + vwPt);
    top = yMax - vxPt;
  } else {
    left = xMin + vxPt;
    right = xMin + vxPt + vwPt;
    top = yMax - vyPt;
    bottom = yMax - (vyPt + vhPt);
  }

  return {
    left,
    bottom,
    right,
    top,
    x: left,
    y: bottom,
    width: Math.max(0.5, right - left),
    height: Math.max(0.5, top - bottom),
  };
}

/**
 * Map a single top-down viewer point `(vxPt, vyPt)` (in rotated viewer points)
 * back to raw unrotated PDF user-space `{ x, y }`.
 */
export function mapViewportPointPtToRawPdfPoint(visibleBox, rotateDeg, vxPt, vyPt) {
  const xMin = visibleBox.x;
  const yMin = visibleBox.y;
  const xMax = visibleBox.x + visibleBox.width;
  const yMax = visibleBox.y + visibleBox.height;

  if (rotateDeg === 90) {
    return { x: xMin + vyPt, y: yMin + vxPt };
  }
  if (rotateDeg === 180) {
    return { x: xMax - vxPt, y: yMin + vyPt };
  }
  if (rotateDeg === 270) {
    return { x: xMax - vyPt, y: yMax - vxPt };
  }
  return { x: xMin + vxPt, y: yMax - vyPt };
}

/**
 * Sample 24 perimeter pixels (4 corners + 5 fractions along each of the 4 borders)
 * to determine the page background model cleanly even when corner crop marks or
 * center registration targets sit on the outer border:
 * - Transparent (`a < alphaThreshold`)
 * - Pure white `[255, 255, 255]` or light solid paper `[r >= 240, g >= 240, b >= 235]`
 * - Fallback to pure white `[255, 255, 255]` when border pixels contain dark artwork.
 */
export function samplePerimeterBackground(
  data,
  width,
  height,
  { alphaThreshold = 8 } = {}
) {
  const maxX = Math.max(0, width - 1);
  const maxY = Math.max(0, height - 1);
  const fracs = [0.15, 0.35, 0.5, 0.65, 0.85];

  const sampleCoords = [
    [0, 0],
    [maxX, 0],
    [0, maxY],
    [maxX, maxY],
  ];
  for (const f of fracs) {
    const fx = Math.min(maxX, Math.max(0, Math.round(maxX * f)));
    const fy = Math.min(maxY, Math.max(0, Math.round(maxY * f)));
    sampleCoords.push([fx, 0], [fx, maxY], [0, fy], [maxX, fy]);
  }

  let transparentCount = 0;
  const lightSamples = [];

  for (const [sx, sy] of sampleCoords) {
    const idx = (sy * width + sx) * 4;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const a = data[idx + 3];

    if (a < alphaThreshold) {
      transparentCount += 1;
    } else if (r >= 240 && g >= 240 && b >= 235) {
      lightSamples.push([r, g, b]);
    }
  }

  if (transparentCount >= Math.ceil(sampleCoords.length * 0.5) && lightSamples.length === 0) {
    return {
      mode: 'transparent',
      bgR: 255,
      bgG: 255,
      bgB: 255,
    };
  }

  if (lightSamples.length > 0) {
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    for (const [r, g, b] of lightSamples) {
      sumR += r;
      sumG += g;
      sumB += b;
    }
    const n = lightSamples.length;
    return {
      mode: 'solid',
      bgR: Math.round(sumR / n),
      bgG: Math.round(sumG / n),
      bgB: Math.round(sumB / n),
    };
  }

  // Border itself has dark artwork -> fall back to pure white [255, 255, 255]
  return {
    mode: 'solid',
    bgR: 255,
    bgG: 255,
    bgB: 255,
  };
}

/**
 * Mask out foreground pixels within `ignoreEdgeMarginMm` of the 4 outer sheet edges
 * so old printer crop marks (`bon cắt cũ`), registration targets, or border slugs
 * are ignored during Auto-Trim and Split Sticker Sheet scanning.
 * Clamped to at most 42% of page width/height per side so small pages are never wiped out.
 */
function applyOuterEdgeIgnoreMask(fgMask, wPx, hPx, pwMm, phMm, ignoreEdgeMarginMm) {
  const rawIgnore = Math.max(0, Number(ignoreEdgeMarginMm) || 0);
  if (rawIgnore <= 0 || wPx <= 2 || hPx <= 2) return;

  const effIgnoreXmm = Math.min(rawIgnore, pwMm * 0.42);
  const effIgnoreYmm = Math.min(rawIgnore, phMm * 0.42);
  const cutXpx = Math.min(Math.floor((wPx - 1) * 0.45), Math.max(0, Math.round((effIgnoreXmm / pwMm) * wPx)));
  const cutYpx = Math.min(Math.floor((hPx - 1) * 0.45), Math.max(0, Math.round((effIgnoreYmm / phMm) * hPx)));

  if (cutYpx > 0) {
    fgMask.fill(0, 0, cutYpx * wPx);
    fgMask.fill(0, (hPx - cutYpx) * wPx, hPx * wPx);
  }
  if (cutXpx > 0) {
    const yStart = cutYpx;
    const yEnd = hPx - cutYpx;
    for (let y = yStart; y < yEnd; y++) {
      const rowOff = y * wPx;
      fgMask.fill(0, rowOff, rowOff + cutXpx);
      fgMask.fill(0, rowOff + wPx - cutXpx, rowOff + wPx);
    }
  }
}

/**
 * Build a binary foreground mask (`Uint8Array` of 0/1) from an RGBA buffer,
 * optionally removing isolated 1px singletons (0 8-connected neighbors).
 */
function buildForegroundMask(
  data,
  width,
  height,
  { tolerance = 14, alphaThreshold = 8, filterIsolated1px = true } = {}
) {
  const nPx = width * height;
  const rawFg = new Uint8Array(nPx);
  const bg = samplePerimeterBackground(data, width, height, { alphaThreshold });
  const tol = Math.max(0, Number(tolerance) ?? 14);
  const aThresh = Math.max(1, Number(alphaThreshold) ?? 8);

  if (bg.mode === 'transparent') {
    for (let p = 0; p < nPx; p++) {
      if (data[p * 4 + 3] >= aThresh) {
        rawFg[p] = 1;
      }
    }
  } else {
    const { bgR, bgG, bgB } = bg;
    for (let p = 0; p < nPx; p++) {
      const i = p * 4;
      const a = data[i + 3];
      if (a < aThresh) continue;

      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];

      let dr = Math.abs(r - bgR);
      let dg = Math.abs(g - bgG);
      let db = Math.abs(b - bgB);
      if (a < 255) {
        const scale = a / 255;
        dr *= scale;
        dg *= scale;
        db *= scale;
      }
      if (dr > tol || dg > tol || db > tol) {
        rawFg[p] = 1;
      }
    }
  }

  if (!filterIsolated1px || width < 3 || height < 3) {
    return rawFg;
  }

  // Filter isolated 1px dust (pixels with zero 8-connected foreground neighbors)
  const cleanFg = new Uint8Array(nPx);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(height - 1, y + 1);
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const p = rowOff + x;
      if (rawFg[p] === 0) continue;

      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(width - 1, x + 1);
      let hasNeighbor = false;
      for (let ny = y0; ny <= y1 && !hasNeighbor; ny++) {
        const nRow = ny * width;
        for (let nx = x0; nx <= x1; nx++) {
          if (nx === x && ny === y) continue;
          if (rawFg[nRow + nx] === 1) {
            hasNeighbor = true;
            break;
          }
        }
      }
      if (hasNeighbor) {
        cleanFg[p] = 1;
      }
    }
  }
  return cleanFg;
}

/**
 * 1. Detect tight ink bounding box & 4-edge trim margins (in top-down mm) from RGBA buffer.
 */
export function detectInkBoundingBoxFromRgba({
  data,
  width,
  height,
  pageWidthMm,
  pageHeightMm,
  tolerance = 14,
  alphaThreshold = 8,
  marginPaddingMm = 0,
  ignoreEdgeMarginMm = 0,
  ignoreBorderMarksMm = 0,
} = {}) {
  const wPx = Math.max(0, Math.floor(Number(width) || 0));
  const hPx = Math.max(0, Math.floor(Number(height) || 0));
  const pwMm = Math.max(0.1, Number(pageWidthMm) || 0);
  const phMm = Math.max(0.1, Number(pageHeightMm) || 0);

  if (!data || wPx === 0 || hPx === 0 || data.length < wPx * hPx * 4) {
    return {
      found: false,
      xMm: 0,
      yMm: 0,
      widthMm: roundMm(pwMm),
      heightMm: roundMm(phMm),
      trimTopMm: 0,
      trimBottomMm: 0,
      trimLeftMm: 0,
      trimRightMm: 0,
    };
  }

  const fg = buildForegroundMask(data, wPx, hPx, {
    tolerance,
    alphaThreshold,
    filterIsolated1px: true,
  });

  const effIgnoreEdgeMm = Math.max(
    0,
    Number(ignoreEdgeMarginMm) || Number(ignoreBorderMarksMm) || 0
  );
  if (effIgnoreEdgeMm > 0) {
    applyOuterEdgeIgnoreMask(fg, wPx, hPx, pwMm, phMm, effIgnoreEdgeMm);
  }

  let minX = wPx;
  let minY = hPx;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < hPx; y++) {
    const rowOff = y * wPx;
    for (let x = 0; x < wPx; x++) {
      if (fg[rowOff + x] === 1) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return {
      found: false,
      xMm: 0,
      yMm: 0,
      widthMm: roundMm(pwMm),
      heightMm: roundMm(phMm),
      trimTopMm: 0,
      trimBottomMm: 0,
      trimLeftMm: 0,
      trimRightMm: 0,
    };
  }

  const padMm = Math.max(0, Number(marginPaddingMm) || 0);
  const rawLeftMm = (minX / wPx) * pwMm;
  const rawTopMm = (minY / hPx) * phMm;
  const rawRightMm = ((maxX + 1) / wPx) * pwMm;
  const rawBottomMm = ((maxY + 1) / hPx) * phMm;

  const leftMm = Math.max(0, Math.min(pwMm, rawLeftMm - padMm));
  const topMm = Math.max(0, Math.min(phMm, rawTopMm - padMm));
  const rightMm = Math.max(leftMm, Math.min(pwMm, rawRightMm + padMm));
  const bottomMm = Math.max(topMm, Math.min(phMm, rawBottomMm + padMm));

  return {
    found: true,
    xMm: roundMm(leftMm),
    yMm: roundMm(topMm),
    widthMm: roundMm(rightMm - leftMm),
    heightMm: roundMm(bottomMm - topMm),
    trimTopMm: roundMm(topMm),
    trimBottomMm: roundMm(Math.max(0, phMm - bottomMm)),
    trimLeftMm: roundMm(leftMm),
    trimRightMm: roundMm(Math.max(0, pwMm - rightMm)),
  };
}

function isBoxOrMarginsSpec(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  return (
    'trimTopMm' in obj ||
    'trimBottomMm' in obj ||
    'trimLeftMm' in obj ||
    'trimRightMm' in obj ||
    'cropTopMm' in obj ||
    'cropBottomMm' in obj ||
    'cropLeftMm' in obj ||
    'cropRightMm' in obj ||
    'top' in obj ||
    'bottom' in obj ||
    'left' in obj ||
    'right' in obj ||
    ('widthMm' in obj && 'heightMm' in obj)
  );
}

function normalizeCropBoxForPage(spec, visibleBox, rotateDeg) {
  if (!spec || spec.found === false) return null;

  const isSideways = rotateDeg === 90 || rotateDeg === 270;
  const viewWpt = isSideways ? visibleBox.height : visibleBox.width;
  const viewHpt = isSideways ? visibleBox.width : visibleBox.height;

  let vxPt = 0;
  let vyPt = 0;
  let vwPt = viewWpt;
  let vhPt = viewHpt;

  const hasExplicitTrimMargins =
    'trimTopMm' in spec ||
    'trimBottomMm' in spec ||
    'trimLeftMm' in spec ||
    'trimRightMm' in spec ||
    'cropTopMm' in spec ||
    'cropBottomMm' in spec ||
    'cropLeftMm' in spec ||
    'cropRightMm' in spec ||
    'top' in spec ||
    'bottom' in spec ||
    'left' in spec ||
    'right' in spec;

  if (hasExplicitTrimMargins) {
    const tMm = Math.max(0, Number(spec.trimTopMm ?? spec.cropTopMm ?? spec.top) || 0);
    const bMm = Math.max(0, Number(spec.trimBottomMm ?? spec.cropBottomMm ?? spec.bottom) || 0);
    const lMm = Math.max(0, Number(spec.trimLeftMm ?? spec.cropLeftMm ?? spec.left) || 0);
    const rMm = Math.max(0, Number(spec.trimRightMm ?? spec.cropRightMm ?? spec.right) || 0);

    const lPt = lMm * MM_TO_PT;
    const rPt = rMm * MM_TO_PT;
    const tPt = tMm * MM_TO_PT;
    const bPt = bMm * MM_TO_PT;

    vwPt = Math.max(1 * MM_TO_PT, viewWpt - lPt - rPt);
    vhPt = Math.max(1 * MM_TO_PT, viewHpt - tPt - bPt);
    vxPt = Math.min(lPt, Math.max(0, viewWpt - vwPt));
    vyPt = Math.min(tPt, Math.max(0, viewHpt - vhPt));
  } else if ('widthMm' in spec && 'heightMm' in spec) {
    const xPt = Math.max(0, Number(spec.xMm) || 0) * MM_TO_PT;
    const yTopPt = Math.max(0, Number(spec.yMm) || 0) * MM_TO_PT;
    const wPt = Math.max(1 * MM_TO_PT, (Number(spec.widthMm) || 1) * MM_TO_PT);
    const hPt = Math.max(1 * MM_TO_PT, (Number(spec.heightMm) || 1) * MM_TO_PT);

    vwPt = Math.min(viewWpt, wPt);
    vhPt = Math.min(viewHpt, hPt);
    vxPt = Math.min(xPt, Math.max(0, viewWpt - vwPt));
    vyPt = Math.min(yTopPt, Math.max(0, viewHpt - vhPt));
  } else {
    return null;
  }

  const rawRect = mapViewportRectPtToRawPdfBox(visibleBox, rotateDeg, vxPt, vyPt, vwPt, vhPt);
  return {
    x: rawRect.x,
    y: rawRect.y,
    width: rawRect.width,
    height: rawRect.height,
  };
}

/**
 * 2. Crop targeted PDF pages in pure vector (`CropBox`, `TrimBox`, `BleedBox`, and
 *    optional `MediaBox`) honoring effective `CropBox ∩ MediaBox`, negative origins,
 *    and page `/Rotate` (`0°, 90°, 180°, 270°`) without rasterizing artwork.
 */
export async function applyAutoTrimBoxesToPdf(
  pdfBytes,
  pageCropMarginsOrBoxes,
  { setMediaBox = true } = {}
) {
  const bytes = toUint8Array(pdfBytes);
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const pageCount = pages.length;

  const perPageSpecs = new Array(pageCount).fill(null);

  if (Array.isArray(pageCropMarginsOrBoxes)) {
    for (let i = 0; i < pageCropMarginsOrBoxes.length; i++) {
      const item = pageCropMarginsOrBoxes[i];
      if (!item) continue;
      if (typeof item.pageIndex === 'number') {
        if (item.pageIndex >= 0 && item.pageIndex < pageCount) {
          perPageSpecs[item.pageIndex] = item;
        }
      } else if (typeof item.pageNum === 'number') {
        const idx = item.pageNum - 1;
        if (idx >= 0 && idx < pageCount) {
          perPageSpecs[idx] = item;
        }
      } else if (i < pageCount) {
        perPageSpecs[i] = item;
      }
    }
  } else if (pageCropMarginsOrBoxes instanceof Map) {
    for (const [k, val] of pageCropMarginsOrBoxes.entries()) {
      const idx = Number(k);
      if (Number.isInteger(idx) && idx >= 0 && idx < pageCount) {
        perPageSpecs[idx] = val;
      }
    }
  } else if (isBoxOrMarginsSpec(pageCropMarginsOrBoxes)) {
    if (typeof pageCropMarginsOrBoxes.pageIndex === 'number') {
      const idx = pageCropMarginsOrBoxes.pageIndex;
      if (idx >= 0 && idx < pageCount) perPageSpecs[idx] = pageCropMarginsOrBoxes;
    } else if (Array.isArray(pageCropMarginsOrBoxes.pageIndices)) {
      for (const idx of pageCropMarginsOrBoxes.pageIndices) {
        if (idx >= 0 && idx < pageCount) perPageSpecs[idx] = pageCropMarginsOrBoxes;
      }
    } else {
      for (let i = 0; i < pageCount; i++) {
        perPageSpecs[i] = pageCropMarginsOrBoxes;
      }
    }
  } else if (pageCropMarginsOrBoxes && typeof pageCropMarginsOrBoxes === 'object') {
    for (const [k, val] of Object.entries(pageCropMarginsOrBoxes)) {
      const idx = Number(k);
      if (Number.isInteger(idx) && idx >= 0 && idx < pageCount) {
        perPageSpecs[idx] = val;
      }
    }
  }

  let trimmedPageCount = 0;
  const pageSizesMm = [];

  for (let i = 0; i < pageCount; i++) {
    const page = pages[i];
    const visibleBox = getEffectivePageVisibleBox(page);
    const rotateDeg = getNormalizedPageRotationDeg(page);
    const cropRect = normalizeCropBoxForPage(perPageSpecs[i], visibleBox, rotateDeg);

    if (cropRect) {
      page.setTrimBox(cropRect.x, cropRect.y, cropRect.width, cropRect.height);
      if (setMediaBox === true) {
        page.setMediaBox(cropRect.x, cropRect.y, cropRect.width, cropRect.height);
        page.setCropBox(cropRect.x, cropRect.y, cropRect.width, cropRect.height);
        page.setBleedBox(cropRect.x, cropRect.y, cropRect.width, cropRect.height);
        if (page.node.get(PDFName.of('ArtBox'))) {
          page.setArtBox(cropRect.x, cropRect.y, cropRect.width, cropRect.height);
        }
      } else {
        // 'trimOnly': preserve outer bleed in MediaBox/CropBox/BleedBox while setting exact TrimBox
        page.setBleedBox(visibleBox.x, visibleBox.y, visibleBox.width, visibleBox.height);
      }
      trimmedPageCount += 1;
    }

    const activeBox =
      setMediaBox === true ? getEffectivePageVisibleBox(page) : normalizeRawRect(page.getTrimBox());
    const isSideways = rotateDeg === 90 || rotateDeg === 270;
    const viewWpt = isSideways ? activeBox.height : activeBox.width;
    const viewHpt = isSideways ? activeBox.width : activeBox.height;

    pageSizesMm.push({
      pageNum: i + 1,
      widthMm: roundMm(viewWpt / MM_TO_PT),
      heightMm: roundMm(viewHpt / MM_TO_PT),
    });
  }

  const outBytes = await doc.save();
  return {
    pdfBytes: outBytes,
    trimmedPageCount,
    pageSizesMm,
  };
}

/**
 * Exact morphological Euclidean disk dilation of a binary foreground mask
 * using O(1) row prefix-sum queries per disk chord `dy in [-radius..radius]`.
 */
function dilateMaskDisk(fgMask, width, height, radiusPx) {
  const r = Math.max(1, Math.floor(radiusPx));
  const stride = width + 1;
  const rowPrefix = new Int32Array(height * stride);

  for (let y = 0; y < height; y++) {
    const srcOff = y * width;
    const dstOff = y * stride;
    let acc = 0;
    for (let x = 0; x < width; x++) {
      acc += fgMask[srcOff + x];
      rowPrefix[dstOff + x + 1] = acc;
    }
  }

  const chordHalfSpan = new Int32Array(2 * r + 1);
  for (let dy = -r; dy <= r; dy++) {
    chordHalfSpan[dy + r] = Math.floor(Math.sqrt(r * r - dy * dy));
  }

  const dilated = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const dyMin = Math.max(-r, -y);
    const dyMax = Math.min(r, height - 1 - y);
    const outOff = y * width;

    for (let x = 0; x < width; x++) {
      let hit = 0;
      // Check dy = 0 first for fastest early-exit on dense interiors
      {
        const rx0 = chordHalfSpan[r];
        const x0 = x - rx0 < 0 ? 0 : x - rx0;
        const x1 = x + rx0 + 1 > width ? width : x + rx0 + 1;
        const pOff = y * stride;
        if (rowPrefix[pOff + x1] - rowPrefix[pOff + x0] > 0) {
          dilated[outOff + x] = 1;
          continue;
        }
      }
      for (let dy = dyMin; dy <= dyMax; dy++) {
        if (dy === 0) continue;
        const rx = chordHalfSpan[dy + r];
        const x0 = x - rx < 0 ? 0 : x - rx;
        const x1 = x + rx + 1 > width ? width : x + rx + 1;
        const pOff = (y + dy) * stride;
        if (rowPrefix[pOff + x1] - rowPrefix[pOff + x0] > 0) {
          hit = 1;
          break;
        }
      }
      if (hit) dilated[outOff + x] = 1;
    }
  }
  return dilated;
}

/**
 * Estimate principal axis tilt angle in degrees (`[-45, 45]`) AND exact Oriented Bounding Box
 * (`orientedBoxMm`) via 2D covariance / PCA on true un-dilated foreground pixels in physical `mm`
 * coordinates (PDF CCW sign convention: positive `estimatedTiltDeg` means rotated CCW in PDF,
 * so rotating by `-estimatedTiltDeg` straightens the island back to axis-aligned `0°` or `90°`).
 */
function analyzeIslandOrientationAndObb(
  fgPixels,
  fgStart,
  fgEnd,
  width,
  pxPerMmX,
  pxPerMmY,
  fallbackBox
) {
  const count = fgEnd - fgStart;
  if (count < 6) {
    return {
      estimatedTiltDeg: 0,
      orientedBoxMm: {
        centerXmm: roundMm(fallbackBox.leftMm + fallbackBox.widthMm * 0.5),
        centerYmm: roundMm(fallbackBox.topMm + fallbackBox.heightMm * 0.5),
        widthMm: roundMm(fallbackBox.widthMm),
        heightMm: roundMm(fallbackBox.heightMm),
      },
    };
  }

  let sumX = 0;
  let sumY = 0;
  for (let k = fgStart; k < fgEnd; k++) {
    const p = fgPixels[k];
    const py = Math.floor(p / width);
    const px = p - py * width;
    sumX += (px + 0.5) / pxPerMmX;
    sumY += (py + 0.5) / pxPerMmY;
  }
  const meanX = sumX / count;
  const meanY = sumY / count;

  let cxx = 0;
  let cyy = 0;
  let cxy = 0;
  for (let k = fgStart; k < fgEnd; k++) {
    const p = fgPixels[k];
    const py = Math.floor(p / width);
    const px = p - py * width;
    const dx = (px + 0.5) / pxPerMmX - meanX;
    const dyDown = (py + 0.5) / pxPerMmY - meanY;
    cxx += dx * dx;
    cyy += dyDown * dyDown;
    cxy += dx * dyDown;
  }
  cxx /= count;
  cyy /= count;
  cxy /= count;

  const trace = cxx + cyy;
  const halfDiff = Math.hypot((cxx - cyy) * 0.5, cxy);
  const lambda1 = trace * 0.5 + halfDiff;
  const lambda2 = Math.max(0, trace * 0.5 - halfDiff);
  const ratio = lambda2 > 1e-9 ? lambda1 / lambda2 : lambda1 > 1e-9 ? Infinity : 1;

  let estimatedTiltDeg = 0;
  if (ratio >= 1.25) {
    // Upward Y (-dyDown -> -cxy) so positive angle matches PDF CCW degrees()
    let thetaDeg = (0.5 * Math.atan2(-2 * cxy, cxx - cyy) * 180) / Math.PI;
    if (thetaDeg > 45) thetaDeg -= 90;
    else if (thetaDeg < -45) thetaDeg += 90;
    if (Math.abs(thetaDeg) >= 1.2) {
      estimatedTiltDeg = roundDeg(thetaDeg);
    }
  }

  if (estimatedTiltDeg === 0) {
    return {
      estimatedTiltDeg: 0,
      orientedBoxMm: {
        centerXmm: roundMm(fallbackBox.leftMm + fallbackBox.widthMm * 0.5),
        centerYmm: roundMm(fallbackBox.topMm + fallbackBox.heightMm * 0.5),
        widthMm: roundMm(fallbackBox.widthMm),
        heightMm: roundMm(fallbackBox.heightMm),
      },
    };
  }

  // Project foreground pixel centers onto the straightened (horizontal, vertical top-down) axes
  const rad = (estimatedTiltDeg * Math.PI) / 180;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);

  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;

  for (let k = fgStart; k < fgEnd; k++) {
    const p = fgPixels[k];
    const py = Math.floor(p / width);
    const px = p - py * width;
    const dx = (px + 0.5) / pxPerMmX - meanX;
    const dyDown = (py + 0.5) / pxPerMmY - meanY;
    const u = dx * cosR - dyDown * sinR;
    const v = dx * sinR + dyDown * cosR;
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }

  const halfPxU = 0.5 * (Math.abs(cosR) / pxPerMmX + Math.abs(sinR) / pxPerMmY);
  const halfPxV = 0.5 * (Math.abs(sinR) / pxPerMmX + Math.abs(cosR) / pxPerMmY);
  const obbWidthMm = Math.max(0.5, uMax - uMin + 2 * halfPxU);
  const obbHeightMm = Math.max(0.5, vMax - vMin + 2 * halfPxV);
  const uMid = (uMin + uMax) * 0.5;
  const vMid = (vMin + vMax) * 0.5;

  const centerXmm = meanX + uMid * cosR + vMid * sinR;
  const centerYmm = meanY - uMid * sinR + vMid * cosR;

  return {
    estimatedTiltDeg,
    orientedBoxMm: {
      centerXmm: roundMm(centerXmm),
      centerYmm: roundMm(centerYmm),
      widthMm: roundMm(obbWidthMm),
      heightMm: roundMm(obbHeightMm),
    },
  };
}

/**
 * 3. Detect distinct sticker islands on a composite sheet from an RGBA buffer.
 */
export function detectDistinctStickerIslandsFromRgba({
  data,
  width,
  height,
  pageWidthMm,
  pageHeightMm,
  minGapMm = 2.5,
  minStickerSizeMm = 8.0,
  paddingMm = 1.5,
  tolerance = 14,
  alphaThreshold = 8,
  ignoreEdgeMarginMm = 0,
  ignoreBorderMarksMm = 0,
  pageIndex,
} = {}) {
  const wPx = Math.max(0, Math.floor(Number(width) || 0));
  const hPx = Math.max(0, Math.floor(Number(height) || 0));
  const pwMm = Math.max(0.1, Number(pageWidthMm) || 0);
  const phMm = Math.max(0.1, Number(pageHeightMm) || 0);

  if (!data || wPx === 0 || hPx === 0 || data.length < wPx * hPx * 4) {
    return [];
  }

  const gapMm = Math.max(0.2, Number(minGapMm) || 2.5);
  const minSizeMm = Math.max(0.5, Number(minStickerSizeMm) || 8.0);
  const padMm = Math.max(0, Number(paddingMm) ?? 1.5);
  const minAreaMm2 = minSizeMm * minSizeMm * 0.35;

  const pxPerMmX = wPx / pwMm;
  const pxPerMmY = hPx / phMm;
  const minPxPerMm = Math.min(pxPerMmX, pxPerMmY);

  // 1. Binary foreground mask (isolated 1px dust pre-filtered)
  const fgMask = buildForegroundMask(data, wPx, hPx, {
    tolerance,
    alphaThreshold,
    filterIsolated1px: true,
  });

  // 1b. Optional outer border crop-mark masking (`ignoreEdgeMarginMm`)
  const effIgnoreEdgeMm = Math.max(
    0,
    Number(ignoreEdgeMarginMm) || Number(ignoreBorderMarksMm) || 0
  );
  if (effIgnoreEdgeMm > 0) {
    applyOuterEdgeIgnoreMask(fgMask, wPx, hPx, pwMm, phMm, effIgnoreEdgeMm);
  }

  // 2. Morphological dilation to merge letters/sub-parts within a sticker
  //    while keeping stickers separated by >= minGapMm disconnected
  const dilateRadiusPx = Math.max(1, Math.floor(gapMm * minPxPerMm * 0.42));
  const dilated = dilateMaskDisk(fgMask, wPx, hPx, dilateRadiusPx);

  // 3. Fast BFS connected-component labeling + un-dilated tight foreground recovery
  const nPx = wPx * hPx;
  const visited = new Uint8Array(nPx);
  const queue = new Int32Array(nPx);
  const fgCollector = new Int32Array(nPx);
  let fgCursor = 0;

  const rawIslands = [];

  for (let start = 0; start < nPx; start++) {
    if (dilated[start] === 0 || visited[start] === 1) continue;

    let qHead = 0;
    let qTail = 0;
    visited[start] = 1;
    queue[qTail++] = start;

    let fgMinX = wPx;
    let fgMinY = hPx;
    let fgMaxX = -1;
    let fgMaxY = -1;
    const fgStart = fgCursor;

    while (qHead < qTail) {
      const cur = queue[qHead++];
      const cy = Math.floor(cur / wPx);
      const cx = cur - cy * wPx;

      if (fgMask[cur] === 1) {
        fgCollector[fgCursor++] = cur;
        if (cx < fgMinX) fgMinX = cx;
        if (cy < fgMinY) fgMinY = cy;
        if (cx > fgMaxX) fgMaxX = cx;
        if (cy > fgMaxY) fgMaxY = cy;
      }

      // 8-connected neighbors on dilated mask
      const y0 = cy > 0 ? cy - 1 : 0;
      const y1 = cy + 1 < hPx ? cy + 1 : hPx - 1;
      const x0 = cx > 0 ? cx - 1 : 0;
      const x1 = cx + 1 < wPx ? cx + 1 : wPx - 1;

      for (let ny = y0; ny <= y1; ny++) {
        const rowOff = ny * wPx;
        for (let nx = x0; nx <= x1; nx++) {
          const np = rowOff + nx;
          if (visited[np] === 0 && dilated[np] === 1) {
            visited[np] = 1;
            queue[qTail++] = np;
          }
        }
      }
    }

    const fgEnd = fgCursor;
    if (fgMaxX < fgMinX || fgMaxY < fgMinY || fgEnd <= fgStart) continue;

    const leftMm = (fgMinX / wPx) * pwMm;
    const rightMm = ((fgMaxX + 1) / wPx) * pwMm;
    const topMm = (fgMinY / hPx) * phMm;
    const bottomMm = ((fgMaxY + 1) / hPx) * phMm;
    const widthMm = rightMm - leftMm;
    const heightMm = bottomMm - topMm;
    const areaMm2 = widthMm * heightMm;

    // 4. Filter out dust / crop-marks smaller than minStickerSizeMm
    if ((widthMm < minSizeMm && heightMm < minSizeMm) || areaMm2 < minAreaMm2) {
      continue;
    }

    const { estimatedTiltDeg, orientedBoxMm } = analyzeIslandOrientationAndObb(
      fgCollector,
      fgStart,
      fgEnd,
      wPx,
      pxPerMmX,
      pxPerMmY,
      { leftMm, topMm, widthMm, heightMm }
    );

    rawIslands.push({
      leftMm,
      topMm,
      rightMm,
      bottomMm,
      widthMm,
      heightMm,
      pLeftMm: Math.max(0, leftMm - padMm),
      pTopMm: Math.max(0, topMm - padMm),
      pRightMm: Math.min(pwMm, rightMm + padMm),
      pBottomMm: Math.min(phMm, bottomMm + padMm),
      estimatedTiltDeg,
      orientedBoxMm,
      paddingMm: padMm,
    });
  }

  // 5. Clip padded boxes halfway whenever two padded boxes would touch/overlap
  for (let i = 0; i < rawIslands.length; i++) {
    const a = rawIslands[i];
    for (let j = i + 1; j < rawIslands.length; j++) {
      const b = rawIslands[j];
      const overlapX = a.pLeftMm < b.pRightMm && a.pRightMm > b.pLeftMm;
      const overlapY = a.pTopMm < b.pBottomMm && a.pBottomMm > b.pTopMm;
      if (!overlapX || !overlapY) continue;

      const sepRight = a.rightMm <= b.leftMm;
      const sepLeft = b.rightMm <= a.leftMm;
      const sepDown = a.bottomMm <= b.topMm;
      const sepUp = b.bottomMm <= a.topMm;

      const gapX = sepRight ? b.leftMm - a.rightMm : sepLeft ? a.leftMm - b.rightMm : -1;
      const gapY = sepDown ? b.topMm - a.bottomMm : sepUp ? a.topMm - b.bottomMm : -1;

      if (gapX >= 0 && gapX >= gapY) {
        if (sepRight) {
          const midX = (a.rightMm + b.leftMm) * 0.5;
          a.pRightMm = Math.min(a.pRightMm, midX);
          b.pLeftMm = Math.max(b.pLeftMm, midX);
        } else {
          const midX = (b.rightMm + a.leftMm) * 0.5;
          b.pRightMm = Math.min(b.pRightMm, midX);
          a.pLeftMm = Math.max(a.pLeftMm, midX);
        }
      } else if (gapY >= 0) {
        if (sepDown) {
          const midY = (a.bottomMm + b.topMm) * 0.5;
          a.pBottomMm = Math.min(a.pBottomMm, midY);
          b.pTopMm = Math.max(b.pTopMm, midY);
        } else {
          const midY = (b.bottomMm + a.topMm) * 0.5;
          b.pBottomMm = Math.min(b.pBottomMm, midY);
          a.pTopMm = Math.max(a.pTopMm, midY);
        }
      }
    }
  }

  // 6. Sort in reading order: row bands top-to-bottom, then left-to-right
  rawIslands.sort((a, b) => a.topMm + a.heightMm * 0.5 - (b.topMm + b.heightMm * 0.5));
  const rowBands = [];
  for (const item of rawIslands) {
    const cy = item.topMm + item.heightMm * 0.5;
    let placedBand = null;
    for (const band of rowBands) {
      const tolY = Math.max(4.0, Math.min(band.avgHeightMm, item.heightMm) * 0.55);
      if (Math.abs(cy - band.avgCy) <= tolY) {
        placedBand = band;
        break;
      }
    }
    if (placedBand) {
      const n = placedBand.items.length;
      placedBand.avgCy = (placedBand.avgCy * n + cy) / (n + 1);
      placedBand.avgHeightMm = (placedBand.avgHeightMm * n + item.heightMm) / (n + 1);
      placedBand.items.push(item);
    } else {
      rowBands.push({
        avgCy: cy,
        avgHeightMm: item.heightMm,
        items: [item],
      });
    }
  }

  rowBands.sort((a, b) => a.avgCy - b.avgCy);
  const ordered = [];
  for (const band of rowBands) {
    band.items.sort((a, b) => a.leftMm - b.leftMm);
    for (const item of band.items) {
      ordered.push(item);
    }
  }

  const hasExplicitPageIdx = Number.isInteger(pageIndex) && pageIndex >= 0;

  return ordered.map((item, idx) => {
    const num = idx + 1;
    const xMm = roundMm(item.leftMm);
    const yMm = roundMm(item.topMm);
    const widthMm = roundMm(item.widthMm);
    const heightMm = roundMm(item.heightMm);
    const pxMm = roundMm(item.pLeftMm);
    const pyMm = roundMm(item.pTopMm);
    const pwBoxMm = roundMm(Math.max(0.5, item.pRightMm - item.pLeftMm));
    const phBoxMm = roundMm(Math.max(0.5, item.pBottomMm - item.pTopMm));
    const areaCm2 = Number(((item.widthMm * item.heightMm) / 100).toFixed(2));

    const out = {
      id: hasExplicitPageIdx ? `p${pageIndex + 1}-sticker-${num}` : `sticker-${num}`,
      index: num,
      label: `#${num}`,
      xMm,
      yMm,
      widthMm,
      heightMm,
      paddedBoxMm: {
        xMm: pxMm,
        yMm: pyMm,
        widthMm: pwBoxMm,
        heightMm: phBoxMm,
      },
      orientedBoxMm: item.orientedBoxMm,
      paddingMm: roundMm(item.paddingMm),
      areaCm2,
      estimatedTiltDeg: item.estimatedTiltDeg,
      selected: true,
    };
    if (hasExplicitPageIdx) {
      out.pageIndex = pageIndex;
    }
    return out;
  });
}

/**
 * 4. Export each selected sticker island from a composite sheet (single-page or multi-page)
 *    into its own clean upright vector PDF page via `outDoc.embedPage(srcPage, clipBox, matrix)`.
 */
export async function exportSplitStickerSheetPdf(
  pdfBytes,
  islands,
  { pageIndex = 0, autoStraighten = false } = {}
) {
  const bytes = toUint8Array(pdfBytes);
  const selectedIslands = Array.isArray(islands)
    ? islands.filter((it) => it && it.selected !== false)
    : [];

  if (selectedIslands.length === 0) {
    throw new Error('Không có mẫu tem nào được chọn để tách trang PDF.');
  }

  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const totalPages = srcDoc.getPageCount();
  const defaultPageIdx = Math.max(0, Math.min(totalPages - 1, Math.floor(Number(pageIndex) || 0)));

  const outDoc = await PDFDocument.create();
  const items = [];

  for (let i = 0; i < selectedIslands.length; i++) {
    const island = selectedIslands[i];
    const rawPageIdx =
      island.pageIndex !== undefined && island.pageIndex !== null
        ? Number(island.pageIndex)
        : defaultPageIdx;
    const itemPageIdx = Math.max(0, Math.min(totalPages - 1, Math.floor(rawPageIdx || 0)));
    const srcPage = srcDoc.getPage(itemPageIdx);
    const visibleBox = getEffectivePageVisibleBox(srcPage);
    const pageRotDeg = getNormalizedPageRotationDeg(srcPage);

    const tightXmm = Number(island.xMm) || 0;
    const tightYmm = Number(island.yMm) || 0;
    const tightWmm = Math.max(0.5, Number(island.widthMm) || 1);
    const tightHmm = Math.max(0.5, Number(island.heightMm) || 1);

    const padBox = island.paddedBoxMm || {
      xMm: tightXmm,
      yMm: tightYmm,
      widthMm: tightWmm,
      heightMm: tightHmm,
    };
    const pxMm = Number(padBox.xMm ?? tightXmm);
    const pyMm = Number(padBox.yMm ?? tightYmm);
    const pwMm = Math.max(0.5, Number(padBox.widthMm) || tightWmm);
    const phMm = Math.max(0.5, Number(padBox.heightMm) || tightHmm);

    // Map top-down viewer padded clip rectangle (mm) into raw unrotated PDF points
    const rawClip = mapViewportRectPtToRawPdfBox(
      visibleBox,
      pageRotDeg,
      pxMm * MM_TO_PT,
      pyMm * MM_TO_PT,
      pwMm * MM_TO_PT,
      phMm * MM_TO_PT
    );

    // Guarantee empty pages without /Contents do not crash embedPage
    if (!srcPage.node.Contents()) {
      srcPage.drawRectangle({ x: rawClip.left, y: rawClip.bottom, width: 0, height: 0, opacity: 0 });
    }

    // Explicitly supply both /BBox and /Matrix [1, 0, 0, 1, -left, -bottom] so the clipped
    // Form XObject's lower-left corner is always shifted to (0, 0) in XObject output space.
    const embedded = await outDoc.embedPage(
      srcPage,
      {
        left: rawClip.left,
        bottom: rawClip.bottom,
        right: rawClip.right,
        top: rawClip.top,
      },
      [1, 0, 0, 1, -rawClip.left, -rawClip.bottom]
    );

    const rawTilt = Number(island.estimatedTiltDeg) || 0;
    const shouldStraighten = Boolean(autoStraighten && Math.abs(rawTilt) >= 1.5);
    const tiltCorrectedDeg = shouldStraighten ? roundDeg(-rawTilt) : 0;

    let outWmm = pwMm;
    let outHmm = phMm;
    let outTrimWmm = tightWmm;
    let outTrimHmm = tightHmm;
    let trimXpt = Math.max(0, (tightXmm - pxMm) * MM_TO_PT);
    let trimYpt = Math.max(0, (pyMm + phMm - (tightYmm + tightHmm)) * MM_TO_PT);
    let pivotXmm = pxMm + pwMm * 0.5;
    let pivotYmm = pyMm + phMm * 0.5;

    if (shouldStraighten) {
      const obb = island.orientedBoxMm;
      outTrimWmm = Math.max(0.5, Number(obb?.widthMm) || tightWmm);
      outTrimHmm = Math.max(0.5, Number(obb?.heightMm) || tightHmm);
      const effPadMm =
        island.paddingMm !== undefined
          ? Math.max(0, Number(island.paddingMm) || 0)
          : Math.max(0, (pwMm - tightWmm + (phMm - tightHmm)) * 0.25);
      outWmm = outTrimWmm + effPadMm * 2;
      outHmm = outTrimHmm + effPadMm * 2;
      trimXpt = effPadMm * MM_TO_PT;
      trimYpt = effPadMm * MM_TO_PT;
      pivotXmm =
        obb?.centerXmm !== undefined ? Number(obb.centerXmm) : tightXmm + tightWmm * 0.5;
      pivotYmm =
        obb?.centerYmm !== undefined ? Number(obb.centerYmm) : tightYmm + tightHmm * 0.5;
    }

    const pageWpt = outWmm * MM_TO_PT;
    const pageHpt = outHmm * MM_TO_PT;
    const newPage = outDoc.addPage([pageWpt, pageHpt]);
    newPage.setCropBox(0, 0, pageWpt, pageHpt);
    newPage.setBleedBox(0, 0, pageWpt, pageHpt);

    const safeTrimXpt = Math.max(0, Math.min(pageWpt, trimXpt));
    const safeTrimYpt = Math.max(0, Math.min(pageHpt, trimYpt));
    const trimWpt = Math.max(0.5, Math.min(pageWpt - safeTrimXpt, outTrimWmm * MM_TO_PT));
    const trimHpt = Math.max(0.5, Math.min(pageHpt - safeTrimYpt, outTrimHmm * MM_TO_PT));
    newPage.setTrimBox(safeTrimXpt, safeTrimYpt, trimWpt, trimHpt);

    // Compensate for source page /Rotate (CW viewer angle -> CCW PDF angle) + tilt straightening
    // at strict 1:1 physical scale (xScale: 1, yScale: 1) around exact raw pivot point!
    const baseRotDeg =
      pageRotDeg === 90 ? -90 : pageRotDeg === 180 ? 180 : pageRotDeg === 270 ? 90 : 0;
    const totalRotDeg = baseRotDeg + tiltCorrectedDeg;
    const rad = (totalRotDeg * Math.PI) / 180;
    const cosA = Math.cos(rad);
    const sinA = Math.sin(rad);

    const rawPivot = mapViewportPointPtToRawPdfPoint(
      visibleBox,
      pageRotDeg,
      pivotXmm * MM_TO_PT,
      pivotYmm * MM_TO_PT
    );
    const localCxPt = rawPivot.x - rawClip.left;
    const localCyPt = rawPivot.y - rawClip.bottom;

    const drawX = pageWpt * 0.5 - (localCxPt * cosA - localCyPt * sinA);
    const drawY = pageHpt * 0.5 - (localCxPt * sinA + localCyPt * cosA);

    newPage.drawPage(embedded, {
      x: drawX,
      y: drawY,
      xScale: 1,
      yScale: 1,
      rotate: degrees(totalRotDeg),
    });

    items.push({
      pageNum: i + 1,
      sourcePageIndex: itemPageIdx,
      sourcePageNum: itemPageIdx + 1,
      widthMm: roundMm(outWmm),
      heightMm: roundMm(outHmm),
      trimWidthMm: roundMm(outTrimWmm),
      trimHeightMm: roundMm(outTrimHmm),
      tiltCorrectedDeg,
    });
  }

  const outBytes = await outDoc.save();
  return {
    pdfBytes: outBytes,
    stickerPageCount: items.length,
    items,
  };
}
