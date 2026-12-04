/**
 * PrintKit — PDF Snake Power Utilities Engine (UX-3 Part A)
 *
 * Pure vector PDF utilities built on `pdf-lib`:
 * - 9-point anchor grid (`ANCHOR_LOCATIONS`)
 * - Page expression parser (`parsePageExpression`)
 * - PDF Snake Shuffle expression parser (`parseShuffleExpression`)
 * - Vietnamese UTF-8 Header/Footer/Slug stamper (`applyHeaderFooterSlug`)
 * - Chunk-based PDF splitter with store-mode ZIP packaging (`splitPdfByChunkSize`)
 * - Periodic / interval page inserter (`insertPagesInterval`)
 * - Vector PDF overlay (`overlayPdfVector`)
 * - Vector CTM page flipper (`flipPdfPages`)
 * - Shuffle reorder/duplicate/rotate engine (`applyShuffleToPdf`)
 */

import {
  PDFDocument,
  degrees,
  rgb,
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
} from 'pdf-lib';
import {
  embedVietnameseFont,
  normalizeVietnamesePdfText,
} from './pdfFontRegistry.js';
import { buildStoreZip } from './rasterSheetExporter.js';

const MM_TO_PT = 72 / 25.4;

export const ANCHOR_LOCATIONS = Object.freeze({
  TOP_LEFT: 'topLeft',
  TOP_CENTER: 'topCenter',
  TOP_RIGHT: 'topRight',
  MID_LEFT: 'midLeft',
  CENTER: 'center',
  MID_RIGHT: 'midRight',
  BOTTOM_LEFT: 'bottomLeft',
  BOTTOM_CENTER: 'bottomCenter',
  BOTTOM_RIGHT: 'bottomRight',
});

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

function flipLocationHorizontal(location) {
  switch (location) {
    case ANCHOR_LOCATIONS.TOP_LEFT:
      return ANCHOR_LOCATIONS.TOP_RIGHT;
    case ANCHOR_LOCATIONS.TOP_RIGHT:
      return ANCHOR_LOCATIONS.TOP_LEFT;
    case ANCHOR_LOCATIONS.MID_LEFT:
      return ANCHOR_LOCATIONS.MID_RIGHT;
    case ANCHOR_LOCATIONS.MID_RIGHT:
      return ANCHOR_LOCATIONS.MID_LEFT;
    case ANCHOR_LOCATIONS.BOTTOM_LEFT:
      return ANCHOR_LOCATIONS.BOTTOM_RIGHT;
    case ANCHOR_LOCATIONS.BOTTOM_RIGHT:
      return ANCHOR_LOCATIONS.BOTTOM_LEFT;
    default:
      return location;
  }
}

function computeAnchorPosition(location, pageW, pageH, boxW, boxH, padXPt, padYPt) {
  const loc = String(location || ANCHOR_LOCATIONS.CENTER);
  let x;
  let y;

  if (
    loc === ANCHOR_LOCATIONS.TOP_LEFT ||
    loc === ANCHOR_LOCATIONS.MID_LEFT ||
    loc === ANCHOR_LOCATIONS.BOTTOM_LEFT
  ) {
    x = padXPt;
  } else if (
    loc === ANCHOR_LOCATIONS.TOP_RIGHT ||
    loc === ANCHOR_LOCATIONS.MID_RIGHT ||
    loc === ANCHOR_LOCATIONS.BOTTOM_RIGHT
  ) {
    x = pageW - padXPt - boxW;
  } else {
    x = (pageW - boxW) / 2;
  }

  if (
    loc === ANCHOR_LOCATIONS.BOTTOM_LEFT ||
    loc === ANCHOR_LOCATIONS.BOTTOM_CENTER ||
    loc === ANCHOR_LOCATIONS.BOTTOM_RIGHT
  ) {
    y = padYPt;
  } else if (
    loc === ANCHOR_LOCATIONS.TOP_LEFT ||
    loc === ANCHOR_LOCATIONS.TOP_CENTER ||
    loc === ANCHOR_LOCATIONS.TOP_RIGHT
  ) {
    y = pageH - padYPt - boxH;
  } else {
    y = (pageH - boxH) / 2;
  }

  return { x, y };
}

function formatTimestamp(date = new Date()) {
  const pad2 = (v) => String(v).padStart(2, '0');
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function matchesParity(oneBasedPage, parity) {
  if (!parity) return true;
  if (parity === 'odd') return oneBasedPage % 2 === 1;
  if (parity === 'even') return oneBasedPage % 2 === 0;
  return true;
}

/**
 * Parse a single range/keyword clause into an ordered list of 0-based page indices.
 * Used by both `parsePageExpression` (deduped+sorted) and `parseShuffleExpression` (order-preserving).
 */
function expandPageClause(rawClause, totalPages) {
  const clause = String(rawClause || '').trim().toLowerCase();
  if (!clause || totalPages <= 0) return [];

  const tokens = clause.split(/\s+/);
  let parity = null;
  let specTokens = tokens;

  if (tokens.length >= 2) {
    const last = tokens[tokens.length - 1];
    if (last === 'odd' || last === 'even') {
      parity = last;
      specTokens = tokens.slice(0, -1);
    }
  }

  const spec = specTokens.join('');

  if (spec === 'all') {
    const out = [];
    for (let p = 1; p <= totalPages; p++) {
      if (matchesParity(p, parity)) out.push(p - 1);
    }
    return out;
  }

  if (spec === 'odd' || spec === 'even') {
    const effectiveParity = parity || spec;
    const out = [];
    for (let p = 1; p <= totalPages; p++) {
      if (matchesParity(p, effectiveParity)) out.push(p - 1);
    }
    return out;
  }

  // Range: "A-B", "A-", "-B"
  const rangeMatch = spec.match(/^(\d*)-(\d*)$/);
  if (rangeMatch && (rangeMatch[1] !== '' || rangeMatch[2] !== '')) {
    const hasStart = rangeMatch[1] !== '';
    const hasEnd = rangeMatch[2] !== '';
    const start = hasStart ? parseInt(rangeMatch[1], 10) : 1;
    const end = hasEnd ? parseInt(rangeMatch[2], 10) : totalPages;

    const out = [];
    if (!hasEnd) {
      // Open-ended "10-"
      const from = Math.max(1, start);
      for (let p = from; p <= totalPages; p++) {
        if (matchesParity(p, parity)) out.push(p - 1);
      }
      return out;
    }

    if (!hasStart) {
      // Open-start "-5"
      const to = Math.min(totalPages, end);
      for (let p = 1; p <= to; p++) {
        if (matchesParity(p, parity)) out.push(p - 1);
      }
      return out;
    }

    if (start <= end) {
      const from = Math.max(1, start);
      const to = Math.min(totalPages, end);
      for (let p = from; p <= to; p++) {
        if (matchesParity(p, parity)) out.push(p - 1);
      }
    } else {
      // Descending range e.g. "5-1"
      const from = Math.min(totalPages, start);
      const to = Math.max(1, end);
      for (let p = from; p >= to; p--) {
        if (matchesParity(p, parity)) out.push(p - 1);
      }
    }
    return out;
  }

  // Single 1-based page number
  const singleMatch = spec.match(/^(\d+)$/);
  if (singleMatch) {
    const p = parseInt(singleMatch[1], 10);
    if (p >= 1 && p <= totalPages && matchesParity(p, parity)) {
      return [p - 1];
    }
  }

  return [];
}

/**
 * Parse a PDF Snake page expression into sorted unique 0-based page indices.
 *
 * Supports: 'all', 'odd', 'even', '1-5', '3, 10, 15', '10-15 even', '10-15 odd', '1-', '10- odd'.
 *
 * @param {string} expr
 * @param {number} totalPages
 * @returns {number[]}
 */
export function parsePageExpression(expr, totalPages) {
  const n = Number.isFinite(Number(totalPages)) ? Math.floor(Number(totalPages)) : 0;
  if (n <= 0) return [];

  const trimmed = expr === null || expr === undefined ? '' : String(expr).trim();
  if (!trimmed) {
    return Array.from({ length: n }, (_, i) => i);
  }

  const indexSet = new Set();
  const clauses = trimmed.split(/[,;]+/);
  for (const rawClause of clauses) {
    const expanded = expandPageClause(rawClause, n);
    for (const idx of expanded) {
      if (idx >= 0 && idx < n) {
        indexSet.add(idx);
      }
    }
  }

  return Array.from(indexSet).sort((a, b) => a - b);
}

/**
 * Parse a PDF Snake Shuffle expression into an ordered plan of `{ pageIndex, rotateDeg }`.
 *
 * Supports:
 * - Ranges: `1-5`, `5-1`, `1-`, `all`, `odd`, `even`
 * - Multipliers: `3* all`, `2* 1-3`
 * - Rotation prefixes: `>` (+90° CW), `^` (180°), `<` (-90° CCW), e.g. `1-3, >4, ^5`
 *
 * @param {string} expr
 * @param {number} totalPages
 * @returns {Array<{ pageIndex: number, rotateDeg: number }>}
 */
export function parseShuffleExpression(expr, totalPages) {
  const n = Number.isFinite(Number(totalPages)) ? Math.floor(Number(totalPages)) : 0;
  if (n <= 0) return [];

  const trimmed = expr === null || expr === undefined ? '' : String(expr).trim();
  if (!trimmed) {
    return Array.from({ length: n }, (_, pageIndex) => ({ pageIndex, rotateDeg: 0 }));
  }

  const plan = [];
  const clauses = trimmed.split(/[,;]+/);

  for (const rawClause of clauses) {
    let clause = rawClause.trim();
    if (!clause) continue;

    let repeatCount = 1;
    let rotateDeg = 0;

    // Allow optional leading rotation symbols before or after multiplier
    const consumeRotationPrefix = (str) => {
      let s = str.trim();
      let deg = 0;
      while (s.length > 0 && (s[0] === '>' || s[0] === '^' || s[0] === '<')) {
        const ch = s[0];
        if (ch === '>') deg += 90;
        else if (ch === '^') deg += 180;
        else if (ch === '<') deg -= 90;
        s = s.slice(1).trim();
      }
      return { rest: s, deg };
    };

    const preRot = consumeRotationPrefix(clause);
    rotateDeg += preRot.deg;
    clause = preRot.rest;

    const multMatch = clause.match(/^(\d+)\s*\*\s*(.+)$/);
    if (multMatch) {
      repeatCount = Math.max(0, parseInt(multMatch[1], 10));
      clause = multMatch[2].trim();
    }

    const postRot = consumeRotationPrefix(clause);
    rotateDeg += postRot.deg;
    clause = postRot.rest;

    if (repeatCount <= 0 || !clause) continue;

    const expanded = expandPageClause(clause, n);
    if (expanded.length === 0) continue;

    for (let r = 0; r < repeatCount; r++) {
      for (const pageIndex of expanded) {
        plan.push({ pageIndex, rotateDeg });
      }
    }
  }

  return plan;
}

/**
 * Stamp Vietnamese UTF-8 Header / Footer / Slug text onto targeted pages of a PDF.
 *
 * Supported template variables:
 * `[page-number]`, `[page-count]`, `[sheet-number]`, `[sheet-count]`, `[file-name]`, `[timestamp]`.
 *
 * @param {Uint8Array|ArrayBuffer} pdfBytes
 * @param {object} [options]
 * @returns {Promise<Uint8Array>}
 */
export async function applyHeaderFooterSlug(
  pdfBytes,
  {
    template = '[file-name] - Trang [page-number]/[page-count]',
    fontKey = 'roboto-regular',
    fontSizePt = 8,
    location = ANCHOR_LOCATIONS.TOP_CENTER,
    rotateDeg = 0,
    marginMm = 5,
    pagesExpr = 'all',
    alternateOddEven = false,
    fileName = 'document.pdf',
    sheetCount,
    fontOptions,
  } = {}
) {
  const doc = await PDFDocument.load(toUint8Array(pdfBytes));
  const totalPages = doc.getPageCount();
  if (totalPages === 0) {
    return await doc.save();
  }

  const targetIndices = parsePageExpression(pagesExpr, totalPages);
  if (targetIndices.length === 0) {
    return await doc.save();
  }

  const font = await embedVietnameseFont(doc, fontKey, fontOptions || {});
  const safeFontSize = Math.max(1, Number(fontSizePt) || 8);
  const safeMarginPt = Math.max(0, Number(marginMm) || 0) * MM_TO_PT;
  const safeRotateDeg = Number(rotateDeg) || 0;
  const resolvedSheetCount =
    Number.isFinite(Number(sheetCount)) && Number(sheetCount) > 0
      ? Math.floor(Number(sheetCount))
      : totalPages;
  const resolvedFileName = String(fileName || 'document.pdf');
  const timestampStr = formatTimestamp(new Date());

  const rad = (safeRotateDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  for (const pageIndex of targetIndices) {
    const page = doc.getPage(pageIndex);
    const { width, height } = page.getSize();
    const pageNumber = pageIndex + 1;
    const sheetNumber = Math.min(pageNumber, resolvedSheetCount);

    const rawText = String(template ?? '')
      .replace(/\[page-number\]/gi, String(pageNumber))
      .replace(/\[page-count\]/gi, String(totalPages))
      .replace(/\[sheet-number\]/gi, String(sheetNumber))
      .replace(/\[sheet-count\]/gi, String(resolvedSheetCount))
      .replace(/\[file-name\]/gi, resolvedFileName)
      .replace(/\[timestamp\]/gi, timestampStr);

    const text = normalizeVietnamesePdfText(rawText).trim();
    if (!text) continue;

    const effectiveLocation =
      alternateOddEven && pageNumber % 2 === 0
        ? flipLocationHorizontal(location)
        : location;

    const textW = font.widthOfTextAtSize(text, safeFontSize);
    const textH = font.heightAtSize(safeFontSize, { descender: false });
    const { x, y } = computeAnchorPosition(
      effectiveLocation,
      width,
      height,
      textW,
      textH,
      safeMarginPt,
      safeMarginPt
    );

    let drawX = x;
    let drawY = y;
    if (safeRotateDeg !== 0) {
      const cx = x + textW / 2;
      const cy = y + textH / 2;
      drawX = cx - (textW / 2) * cosA + (textH / 2) * sinA;
      drawY = cy - (textW / 2) * sinA - (textH / 2) * cosA;
    }

    page.drawText(text, {
      x: drawX,
      y: drawY,
      size: safeFontSize,
      font,
      color: rgb(0, 0, 0),
      rotate: degrees(safeRotateDeg),
    });
  }

  return await doc.save();
}

/**
 * Split a PDF into parts of at most `chunkSize` pages each.
 * Packages all parts into a store-mode ZIP via `buildStoreZip` when `parts.length > 1`.
 *
 * @param {Uint8Array|ArrayBuffer} pdfBytes
 * @param {object} [options]
 * @returns {Promise<{ totalPages: number, chunkSize: number, parts: Array<{ name: string, startPage: number, endPage: number, pageCount: number, bytes: Uint8Array }>, zipBytes: Uint8Array | null }>}
 */
export async function splitPdfByChunkSize(
  pdfBytes,
  { chunkSize = 2000, baseName = 'document' } = {}
) {
  const srcDoc = await PDFDocument.load(toUint8Array(pdfBytes));
  const totalPages = srcDoc.getPageCount();
  const safeChunkSize = Math.max(1, Math.floor(Number(chunkSize) || 2000));
  const cleanBase =
    String(baseName || 'document')
      .trim()
      .replace(/\.pdf$/i, '')
      .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_') || 'document';

  const parts = [];
  let partIdx = 1;

  for (let startIdx = 0; startIdx < totalPages; startIdx += safeChunkSize) {
    const endIdx = Math.min(totalPages, startIdx + safeChunkSize);
    const pageIndices = [];
    for (let i = startIdx; i < endIdx; i++) {
      pageIndices.push(i);
    }

    const partDoc = await PDFDocument.create();
    const copied = await partDoc.copyPages(srcDoc, pageIndices);
    for (const p of copied) {
      partDoc.addPage(p);
    }

    const bytes = await partDoc.save();
    const startPage = startIdx + 1;
    const endPage = endIdx;
    parts.push({
      name: `${cleanBase}_part${partIdx}_p${startPage}-${endPage}.pdf`,
      startPage,
      endPage,
      pageCount: endIdx - startIdx,
      bytes,
    });
    partIdx++;
  }

  const zipBytes =
    parts.length > 1
      ? buildStoreZip(parts.map((part) => ({ name: part.name, bytes: part.bytes })))
      : null;

  return {
    totalPages,
    chunkSize: safeChunkSize,
    parts,
    zipBytes,
  };
}

/**
 * Insert selected pages from `insertPdfBytes` into `basePdfBytes` at `insertBeforePage` (1-based),
 * optionally repeating after every `repeatEveryPages` base pages.
 *
 * Example: `insertBeforePage: 2, repeatEveryPages: 1` interleaves a back-side PDF after every front page.
 *
 * @param {Uint8Array|ArrayBuffer} basePdfBytes
 * @param {Uint8Array|ArrayBuffer} insertPdfBytes
 * @param {object} [options]
 * @returns {Promise<{ pdfBytes: Uint8Array, totalPages: number, insertedCount: number }>}
 */
export async function insertPagesInterval(
  basePdfBytes,
  insertPdfBytes,
  { insertPagesExpr = 'all', insertBeforePage = 1, repeatEveryPages = 0 } = {}
) {
  const baseDoc = await PDFDocument.load(toUint8Array(basePdfBytes));
  const insertDoc = await PDFDocument.load(toUint8Array(insertPdfBytes));

  const baseCount = baseDoc.getPageCount();
  const insertTotal = insertDoc.getPageCount();
  const insertIndices = parsePageExpression(insertPagesExpr, insertTotal);

  const outDoc = await PDFDocument.create();

  if (insertIndices.length === 0) {
    if (baseCount > 0) {
      const copiedBase = await outDoc.copyPages(
        baseDoc,
        Array.from({ length: baseCount }, (_, i) => i)
      );
      for (const p of copiedBase) outDoc.addPage(p);
    }
    return {
      pdfBytes: await outDoc.save(),
      totalPages: baseCount,
      insertedCount: 0,
    };
  }

  const startSlot = Math.max(
    1,
    Math.min(baseCount + 1, Math.floor(Number(insertBeforePage) || 1))
  );
  const step = Math.max(0, Math.floor(Number(repeatEveryPages) || 0));

  // Build set of 1-based base page slots before which insertion happens.
  // Slot `baseCount + 1` means append after the last base page.
  const insertSlots = new Set();
  if (baseCount === 0) {
    insertSlots.add(1);
  } else if (step <= 0) {
    insertSlots.add(startSlot);
  } else {
    const maxSlot = startSlot === 1 ? baseCount : baseCount + 1;
    for (let slot = startSlot; slot <= maxSlot; slot += step) {
      insertSlots.add(slot);
    }
  }

  let insertedCount = 0;

  const appendInsertedPages = async () => {
    const copiedInsert = await outDoc.copyPages(insertDoc, insertIndices);
    for (const p of copiedInsert) {
      outDoc.addPage(p);
      insertedCount++;
    }
  };

  for (let i = 0; i < baseCount; i++) {
    const slot = i + 1;
    if (insertSlots.has(slot)) {
      await appendInsertedPages();
    }
    const [basePage] = await outDoc.copyPages(baseDoc, [i]);
    outDoc.addPage(basePage);
  }

  if (insertSlots.has(baseCount + 1)) {
    await appendInsertedPages();
  }

  const pdfBytes = await outDoc.save();
  return {
    pdfBytes,
    totalPages: outDoc.getPageCount(),
    insertedCount,
  };
}

/**
 * Overlay pages from `overlayPdfBytes` onto targeted pages of `basePdfBytes` as crisp vector XObjects.
 *
 * @param {Uint8Array|ArrayBuffer} basePdfBytes
 * @param {Uint8Array|ArrayBuffer} overlayPdfBytes
 * @param {object} [options]
 * @returns {Promise<Uint8Array>}
 */
export async function overlayPdfVector(
  basePdfBytes,
  overlayPdfBytes,
  {
    pagesExpr = 'all',
    repeat = true,
    opacity = 1.0,
    location = ANCHOR_LOCATIONS.CENTER,
    paddingXmm = 0,
    paddingYmm = 0,
  } = {}
) {
  const baseDoc = await PDFDocument.load(toUint8Array(basePdfBytes));
  const overlayDoc = await PDFDocument.load(toUint8Array(overlayPdfBytes));

  const baseCount = baseDoc.getPageCount();
  const overlayCount = overlayDoc.getPageCount();
  if (baseCount === 0 || overlayCount === 0) {
    return await baseDoc.save();
  }

  const targetIndices = parsePageExpression(pagesExpr, baseCount);
  if (targetIndices.length === 0) {
    return await baseDoc.save();
  }

  const overlayIndices = Array.from({ length: overlayCount }, (_, i) => i);
  const embeddedOverlays = await baseDoc.embedPdf(overlayDoc, overlayIndices);

  const safeOpacity = Math.min(
    1,
    Math.max(0, Number.isFinite(Number(opacity)) ? Number(opacity) : 1.0)
  );
  const padXPt = (Number(paddingXmm) || 0) * MM_TO_PT;
  const padYPt = (Number(paddingYmm) || 0) * MM_TO_PT;

  for (let i = 0; i < targetIndices.length; i++) {
    if (!repeat && i >= overlayCount) break;
    const overlayIdx = repeat ? i % overlayCount : i;
    const embedded = embeddedOverlays[overlayIdx];
    const page = baseDoc.getPage(targetIndices[i]);
    const { width: pageW, height: pageH } = page.getSize();

    const { x, y } = computeAnchorPosition(
      location,
      pageW,
      pageH,
      embedded.width,
      embedded.height,
      padXPt,
      padYPt
    );

    page.drawPage(embedded, {
      x,
      y,
      opacity: safeOpacity,
    });
  }

  return await baseDoc.save();
}

/**
 * Mirror targeted PDF pages horizontally or vertically using vector PDF CTM transforms
 * (`-1 0 0 1 width 0 cm` for horizontal, `1 0 0 -1 0 height cm` for vertical).
 *
 * @param {Uint8Array|ArrayBuffer} pdfBytes
 * @param {object} [options]
 * @returns {Promise<Uint8Array>}
 */
export async function flipPdfPages(
  pdfBytes,
  { pagesExpr = 'even', axis = 'horizontal' } = {}
) {
  const srcDoc = await PDFDocument.load(toUint8Array(pdfBytes));
  const totalPages = srcDoc.getPageCount();
  if (totalPages === 0) {
    return await srcDoc.save();
  }

  const targetSet = new Set(parsePageExpression(pagesExpr, totalPages));
  if (targetSet.size === 0) {
    return await srcDoc.save();
  }

  const isVertical = String(axis || 'horizontal').toLowerCase() === 'vertical';
  const outDoc = await PDFDocument.create();

  for (let i = 0; i < totalPages; i++) {
    if (!targetSet.has(i)) {
      const [copied] = await outDoc.copyPages(srcDoc, [i]);
      outDoc.addPage(copied);
      continue;
    }

    const srcPage = srcDoc.getPage(i);
    const { width, height } = srcPage.getSize();
    const [embedded] = await outDoc.embedPdf(srcDoc, [i]);
    const newPage = outDoc.addPage([width, height]);

    const srcRot = srcPage.getRotation().angle || 0;
    if (srcRot !== 0) {
      newPage.setRotation(degrees(srcRot));
    }

    newPage.pushOperators(
      pushGraphicsState(),
      isVertical
        ? concatTransformationMatrix(1, 0, 0, -1, 0, height)
        : concatTransformationMatrix(-1, 0, 0, 1, width, 0)
    );
    newPage.drawPage(embedded, { x: 0, y: 0, width, height });
    newPage.pushOperators(popGraphicsState());
  }

  return await outDoc.save();
}

/**
 * Reorder, duplicate, and rotate PDF pages according to a PDF Snake Shuffle expression.
 *
 * @param {Uint8Array|ArrayBuffer} pdfBytes
 * @param {string} shuffleExpr
 * @returns {Promise<{ pdfBytes: Uint8Array, pageCount: number, plan: Array<{ pageIndex: number, rotateDeg: number }> }>}
 */
export async function applyShuffleToPdf(pdfBytes, shuffleExpr) {
  const srcDoc = await PDFDocument.load(toUint8Array(pdfBytes));
  const totalPages = srcDoc.getPageCount();
  const plan = parseShuffleExpression(shuffleExpr, totalPages);

  const outDoc = await PDFDocument.create();

  if (plan.length > 0) {
    const indices = plan.map((entry) => entry.pageIndex);
    const copiedPages = await outDoc.copyPages(srcDoc, indices);

    for (let i = 0; i < copiedPages.length; i++) {
      const page = copiedPages[i];
      const delta = plan[i].rotateDeg;
      if (delta !== 0) {
        const currentAngle = page.getRotation().angle || 0;
        const nextAngle = (((currentAngle + delta) % 360) + 360) % 360;
        page.setRotation(degrees(nextAngle));
      }
      outDoc.addPage(page);
    }
  }

  const outBytes = await outDoc.save();
  return {
    pdfBytes: outBytes,
    pageCount: plan.length,
    plan,
  };
}
