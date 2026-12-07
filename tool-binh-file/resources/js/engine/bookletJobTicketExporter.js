/**
 * PrintKit — Factory Production Booklet Job Ticket PDF Exporter
 * (`PHIẾU LỆNH BÌNH SÁCH & SƠ ĐỒ GẤP TÉP`)
 *
 * Additive engine module generating an A4 portrait (210 × 297 mm) print-ready
 * Vietnamese factory job ticket with:
 * - Brand emerald (#087F5B) header bar
 * - 2-column technical specification grid & highlighted duplex flip banner
 * - Vector visual signature collation (stepped spine marks) & 3-edge trim / 2-Up split diagram
 * - Auto-paginating Sheet-by-Sheet Front / Back page imposition table
 * - Prepress / Press / Bindery QA sign-off boxes
 */

import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { embedVietnameseFont, normalizeVietnamesePdfText } from './pdfFontRegistry.js';

export const MM_TO_PT = 72 / 25.4;
export const BOOKLET_JOB_TICKET_A4_MM = Object.freeze({
  widthMm: 210,
  heightMm: 297,
});

// Brand & UI Palette (Strict #087F5B Emerald theme)
const COLORS = Object.freeze({
  emerald: rgb(8 / 255, 127 / 255, 91 / 255),      // #087F5B
  emeraldDark: rgb(6 / 255, 95 / 255, 70 / 255),   // #065F46
  emeraldSoft: rgb(230 / 255, 252 / 255, 245 / 255), // #E6FCF5
  emeraldMint: rgb(195 / 255, 250 / 255, 232 / 255), // #C3FAE8
  amberBg: rgb(255 / 255, 249 / 255, 219 / 255),   // #FFF9DB
  amberBorder: rgb(217 / 255, 119 / 255, 6 / 255), // #D97706
  amberText: rgb(146 / 255, 64 / 255, 14 / 255),   // #92400E
  magentaCut: rgb(214 / 255, 51 / 255, 108 / 255), // #D6336C
  cyanTrim: rgb(11 / 255, 114 / 255, 133 / 255),   // #0B7285
  slate900: rgb(15 / 255, 23 / 255, 42 / 255),
  slate700: rgb(51 / 255, 65 / 255, 85 / 255),
  slate500: rgb(100 / 255, 116 / 255, 139 / 255),
  slate300: rgb(203 / 255, 213 / 255, 225 / 255),
  slate200: rgb(226 / 255, 232 / 255, 240 / 255),
  slate100: rgb(241 / 255, 245 / 255, 249 / 255),
  slate50: rgb(248 / 255, 250 / 255, 252 / 255),
  white: rgb(1, 1, 1),
  blackMark: rgb(17 / 255, 24 / 255, 39 / 255),
});

function mm(val) {
  return Number(val) * MM_TO_PT;
}

function fmtMm(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0';
  const rounded = Math.round(n * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

/**
 * Convert Vietnamese UTF-8 and typographic punctuation to safe printable ASCII
 * when `embedVietnameseFont` falls back to WinAnsi StandardFonts in offline Node tests.
 */
export function toAsciiFallback(str) {
  const norm = normalizeVietnamesePdfText(str);
  return norm
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[×✕]/g, 'x')
    .replace(/[—–−]/g, '-')
    .replace(/[•·]/g, '|')
    .replace(/→/g, '->')
    .replace(/↻/g, 'R')
    .replace(/…/g, '...')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\x20-\x7E]/g, '');
}

function canFontEncodeVietnamese(font) {
  try {
    font.encodeText('PHIẾU LỆNH BÌNH SÁCH — Đóng gáy × 100%');
    return true;
  } catch {
    return false;
  }
}

function prepareTextForFont(text, font, unicodeSupported) {
  const normalized = normalizeVietnamesePdfText(text);
  if (!unicodeSupported) {
    return toAsciiFallback(normalized);
  }
  try {
    font.encodeText(normalized);
    return normalized;
  } catch {
    // Strip only unsupported symbols (e.g. emojis) while keeping Vietnamese glyphs if possible
    let filtered = '';
    for (const ch of normalized) {
      try {
        font.encodeText(ch);
        filtered += ch;
      } catch {
        filtered += toAsciiFallback(ch);
      }
    }
    try {
      font.encodeText(filtered);
      return filtered;
    } catch {
      return toAsciiFallback(normalized);
    }
  }
}

function fitTextToWidth(rawText, font, sizePt, maxWidthMm, unicodeSupported) {
  const prepared = prepareTextForFont(rawText, font, unicodeSupported);
  const maxWidthPt = mm(maxWidthMm);
  if (maxWidthPt <= 0) return '';
  if (font.widthOfTextAtSize(prepared, sizePt) <= maxWidthPt) {
    return prepared;
  }
  const ellipsis = '...';
  let lo = 0;
  let hi = prepared.length;
  let best = ellipsis;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = `${prepared.slice(0, mid).trimEnd()}${ellipsis}`;
    if (font.widthOfTextAtSize(candidate, sizePt) <= maxWidthPt) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

/**
 * Humanize booklet binding style keys into factory-standard Vietnamese terminology.
 */
export function humanizeBookletStyleVi(bookletStyle) {
  switch (String(bookletStyle || 'saddleStitch')) {
    case 'saddleStitch':
      return 'Đóng kim lồng (Saddle-Stitch)';
    case 'perfectBound':
      return 'Đóng keo nhiệt / Khâu chỉ tép (Perfect Bound)';
    case 'wireO':
      return 'Đóng lò xo / Gáy xoắn (Wire-O)';
    case 'brochure':
      return 'Tờ gấp Brochure (Folded Brochure)';
    case 'zine8':
      return 'Zine 8 trang 1 mặt (4×2 Slit & Fold)';
    case 'nupBook':
      return 'Bình sách N-Up Offset (Gấp chữ thập)';
    default:
      return String(bookletStyle);
  }
}

export function humanizeBookletBindingVi(bookletBinding) {
  const b = String(bookletBinding || 'left').toLowerCase();
  if (b === 'right') return 'Gáy phải';
  if (b === 'top') return 'Gáy trên';
  return 'Gáy trái';
}

export function humanizeTwoUpModeVi(twoUpBookletMode) {
  const mode = String(twoUpBookletMode || 'off');
  if (!mode || mode === 'off' || mode === 'none') return '';
  if (mode === 'repeat_2up') return '2-Up Lặp đôi (2 cuốn/tờ — Cắt ngang)';
  if (mode === 'cut_stack_2up') return '2-Up Cắt chồng (Cut & Stack 2 cuốn/tờ)';
  return `2-Up (${mode})`;
}

function formatPlacementItem(item) {
  if (typeof item === 'number') {
    return item > 0 ? String(item) : 'Trống';
  }
  if (typeof item === 'string') {
    return item.trim() || 'Trống';
  }
  if (item && typeof item === 'object') {
    let pageNum = null;
    if (typeof item.pageNumber === 'number') {
      pageNum = item.pageNumber;
    } else if (typeof item.page === 'number') {
      pageNum = item.page;
    } else if (typeof item.pageIndex === 'number') {
      pageNum = item.pageIndex >= 0 ? item.pageIndex + 1 : 0;
    }
    if (pageNum === null) return '?';
    if (pageNum <= 0) return 'Trống';
    const rotSuffix = Number(item.rotate) === 180 ? ' (180°)' : '';
    return `${pageNum}${rotSuffix}`;
  }
  return 'Trống';
}

function formatSidePagesLabel(source) {
  if (source === null || source === undefined) return '—';
  if (typeof source === 'string') {
    return source.trim() || '—';
  }
  if (typeof source === 'number') {
    return source > 0 ? `Tr. ${source}` : 'Trang trắng (Bù)';
  }
  if (Array.isArray(source)) {
    if (source.length === 0) return 'Trang trắng (Bù)';
    const labels = source.map(formatPlacementItem);
    if (labels.length === 2) {
      return `Tr. ${labels[0]}  |  Tr. ${labels[1]}`;
    }
    if (labels.length === 4) {
      return `Tr. ${labels[0]} | ${labels[1]}  •  Tr. ${labels[2]} | ${labels[3]}`;
    }
    return `Tr. ${labels.join(' | ')}`;
  }
  return '—';
}

function synthesizeFallbackSheetRows({
  sheetCount,
  totalPages,
  paddedPages,
  pagesPerSignature,
  bookletStyle,
  bookletBinding,
}) {
  const count = Math.max(0, Math.floor(Number(sheetCount) || 0));
  if (count === 0) return [];

  const total = Math.max(1, Math.floor(Number(totalPages) || 16));
  const padded = Math.max(total, Math.floor(Number(paddedPages) || Math.ceil(total / 4) * 4));
  const pps = Math.max(4, Math.floor(Number(pagesPerSignature) || 16));
  const sheetsPerSig = Math.max(1, Math.round(pps / 4));
  const isRight = String(bookletBinding || 'left').toLowerCase() === 'right';
  const rows = [];

  const slotLabel = (n) => (n >= 1 && n <= total ? n : 0);

  for (let k = 0; k < count; k++) {
    let fLeft;
    let fRight;
    let bLeft;
    let bRight;
    let sigIdx = 1;

    if (bookletStyle === 'perfectBound') {
      const sIdx = Math.floor(k / sheetsPerSig);
      const kInSig = k % sheetsPerSig;
      const sigBase = sIdx * pps;
      sigIdx = sIdx + 1;
      fLeft = sigBase + (pps - 2 * kInSig);
      fRight = sigBase + (2 * kInSig + 1);
      bLeft = sigBase + (2 * kInSig + 2);
      bRight = sigBase + (pps - 2 * kInSig - 1);
    } else if (bookletStyle === 'wireO') {
      fLeft = 2 * k + 1;
      fRight = 2 * count + 2 * k + 1;
      bLeft = 2 * count + 2 * k + 2;
      bRight = 2 * k + 2;
    } else {
      fLeft = padded - 2 * k;
      fRight = 2 * k + 1;
      bLeft = 2 * k + 2;
      bRight = padded - 2 * k - 1;
    }

    if (isRight && bookletStyle !== 'wireO') {
      [fLeft, fRight] = [fRight, fLeft];
      [bLeft, bRight] = [bRight, bLeft];
    }

    const isSimplex = bookletStyle === 'zine8';
    rows.push({
      sheetNumber: k + 1,
      signatureIndex: sigIdx,
      frontLabel: isSimplex
        ? formatSidePagesLabel(Array.from({ length: 8 }, (_, i) => slotLabel(k * 8 + i + 1)))
        : formatSidePagesLabel([slotLabel(fLeft), slotLabel(fRight)]),
      backLabel: isSimplex
        ? 'In 1 mặt (Simplex)'
        : formatSidePagesLabel([slotLabel(bLeft), slotLabel(bRight)]),
      hasCollationMark: k % sheetsPerSig === 0,
    });
  }

  return rows;
}

/**
 * Normalize `sheets` array (accepting either raw `plan.sheets` Front/Back side items
 * from `impositionEngine` / `bookletImpositionExtension`, or pre-grouped physical
 * sheet descriptors) into clean physical sheet rows for the Job Ticket table.
 */
export function normalizeJobTicketSheets(sheets, fallbackSpec = {}) {
  if (!Array.isArray(sheets) || sheets.length === 0) {
    return synthesizeFallbackSheetRows(fallbackSpec);
  }

  const pps = Math.max(4, Math.floor(Number(fallbackSpec.pagesPerSignature) || 16));
  const sheetsPerSig = Math.max(1, Math.round(pps / 4));
  const isPerfect = fallbackSpec.bookletStyle === 'perfectBound';

  const hasSideObjects = sheets.some(
    (s) => s && typeof s === 'object' && typeof s.side === 'string'
  );

  if (hasSideObjects) {
    const groupedMap = new Map();
    let autoSheetCounter = 0;

    for (let i = 0; i < sheets.length; i++) {
      const item = sheets[i] || {};
      const sideRaw = String(item.side || 'Front').trim().toLowerCase();
      const isBack = sideRaw === 'back' || sideRaw === 'mặt sau' || sideRaw === 'mat sau';
      const isSimplex = sideRaw === 'simplex' || sideRaw === '1 mặt';

      let physNum = Number(item.physicalSheet ?? item.sheetNumber);
      if (!Number.isFinite(physNum) || physNum <= 0) {
        if (!isBack || autoSheetCounter === 0) autoSheetCounter += 1;
        physNum = autoSheetCounter;
      }

      if (!groupedMap.has(physNum)) {
        const defaultSig = isPerfect ? Math.floor((physNum - 1) / sheetsPerSig) + 1 : 1;
        groupedMap.set(physNum, {
          sheetNumber: physNum,
          signatureIndex: Number(item.signatureIndex ?? item.signature) || defaultSig,
          frontLabel: '—',
          backLabel: isSimplex ? 'In 1 mặt (Simplex)' : '—',
          hasCollationMark: Boolean(item.collationMarkMm),
        });
      }

      const entry = groupedMap.get(physNum);
      if (item.signatureIndex) {
        entry.signatureIndex = Number(item.signatureIndex);
      }
      if (item.collationMarkMm) {
        entry.hasCollationMark = true;
      }

      const label = formatSidePagesLabel(
        item.placements ?? item.pages ?? item.frontPages ?? item.backPages
      );
      if (isBack) {
        entry.backLabel = label;
      } else {
        entry.frontLabel = label;
        if (isSimplex) {
          entry.backLabel = 'In 1 mặt (Simplex)';
        }
      }
    }

    return Array.from(groupedMap.values());
  }

  // Pre-grouped physical sheet rows
  return sheets.map((item, idx) => {
    const sheetNumber = Number(item?.sheetNumber ?? item?.physicalSheet ?? item?.sheet) || idx + 1;
    const defaultSig = isPerfect ? Math.floor((sheetNumber - 1) / sheetsPerSig) + 1 : 1;
    const signatureIndex =
      Number(item?.signatureIndex ?? item?.signature ?? item?.tep) || defaultSig;

    const frontSource =
      item?.frontPages ??
      item?.front ??
      item?.pagesFront ??
      item?.frontPlacements ??
      item?.placements;
    const backSource =
      item?.backPages ?? item?.back ?? item?.pagesBack ?? item?.backPlacements;

    return {
      sheetNumber,
      signatureIndex,
      frontLabel: formatSidePagesLabel(frontSource),
      backLabel:
        backSource !== undefined
          ? formatSidePagesLabel(backSource)
          : fallbackSpec.bookletStyle === 'zine8'
          ? 'In 1 mặt (Simplex)'
          : '—',
      hasCollationMark: Boolean(
        item?.hasCollationMark ?? item?.collationMarkMm ?? (sheetNumber - 1) % sheetsPerSig === 0
      ),
    };
  });
}

function formatVietnameseDate(dateInput) {
  const d = dateInput instanceof Date && !Number.isNaN(dateInput.getTime()) ? dateInput : new Date();
  const pad2 = (n) => String(n).padStart(2, '0');
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

// Top-down coordinate drawing helpers (A4 Portrait: 210 × 297 mm)
function drawRectTop(page, xMm, topMm, wMm, hMm, opts = {}) {
  const yPt = mm(BOOKLET_JOB_TICKET_A4_MM.heightMm - topMm - hMm);
  page.drawRectangle({
    x: mm(xMm),
    y: yPt,
    width: mm(wMm),
    height: mm(hMm),
    ...opts,
  });
}

function drawLineTop(page, x1Mm, top1Mm, x2Mm, top2Mm, opts = {}) {
  page.drawLine({
    start: { x: mm(x1Mm), y: mm(BOOKLET_JOB_TICKET_A4_MM.heightMm - top1Mm) },
    end: { x: mm(x2Mm), y: mm(BOOKLET_JOB_TICKET_A4_MM.heightMm - top2Mm) },
    ...opts,
  });
}

function drawTextTop(page, rawText, xMm, baselineTopMm, {
  font,
  size = 8.5,
  color = COLORS.slate900,
  maxWidthMm = 180,
  align = 'left',
  unicodeSupported = true,
} = {}) {
  const fitted = fitTextToWidth(rawText, font, size, maxWidthMm, unicodeSupported);
  if (!fitted) return;
  const textWidthPt = font.widthOfTextAtSize(fitted, size);
  let xPt = mm(xMm);
  if (align === 'center') {
    xPt -= textWidthPt / 2;
  } else if (align === 'right') {
    xPt -= textWidthPt;
  }
  const yPt = mm(BOOKLET_JOB_TICKET_A4_MM.heightMm - baselineTopMm);
  page.drawText(fitted, {
    x: xPt,
    y: yPt,
    size,
    font,
    color,
  });
}

function drawVisualCollationAndTrimDiagram(page, topMm, {
  fontBold,
  fontRegular,
  unicodeSupported,
  signatureCount,
  pagesPerSignature,
  trimWmm,
  trimHmm,
  sheetWmm,
  sheetHmm,
  bleedMm,
  spineMm,
  flapWidthMm,
  spineMillingMm,
  twoUpBookletMode,
  bookletStyle,
}) {
  const sectionH = 48;
  // Section title bar
  drawRectTop(page, 10, topMm, 2.2, 5.2, { color: COLORS.emerald });
  drawTextTop(
    page,
    'SƠ ĐỒ KIỂM TÉP BẬC THANG & TAY KÊ XÉN (SIGNATURE COLLATION & TRIM DIAGRAM)',
    14,
    topMm + 4.1,
    { font: fontBold, size: 8.2, color: COLORS.emeraldDark, maxWidthMm: 184, unicodeSupported }
  );

  const boxTop = topMm + 6.5;
  const boxH = sectionH - 6.5; // 41.5 mm
  drawRectTop(page, 10, boxTop, 190, boxH, {
    color: COLORS.slate50,
    borderColor: COLORS.slate300,
    borderWidth: 0.7,
  });

  // Vertical divider between Collation Ladder (Left) and Sheet Trim / Tay Ke (Right)
  drawLineTop(page, 107, boxTop + 2.5, 107, boxTop + boxH - 2.5, {
    thickness: 0.6,
    color: COLORS.slate300,
    dashArray: [2, 2],
  });

  // =========================================================================
  // LEFT PANEL (x: 13..104): Stepped Black Spine Marks (Tép 1..N)
  // =========================================================================
  const sigTotal = Math.max(1, Math.floor(Number(signatureCount) || 1));
  const shownSigs = Math.min(8, sigTotal);
  drawTextTop(
    page,
    `1. Vạch Đen Bậc Thang Kiểm Tép Ở Gáy (${sigTotal} tép × ${pagesPerSignature} tr)`,
    13,
    boxTop + 4.8,
    { font: fontBold, size: 7.4, color: COLORS.slate900, maxWidthMm: 91, unicodeSupported }
  );

  const stackX = 28;
  const stackTop = boxTop + 7.2;
  const stackW = 54;
  const stackH = 26.5;

  // Spine block outline
  drawRectTop(page, stackX, stackTop, stackW, stackH, {
    color: COLORS.white,
    borderColor: COLORS.slate700,
    borderWidth: 0.8,
  });

  const rowH = stackH / shownSigs;
  const markW = Math.min(7.5, Math.max(3.2, (stackW - 10) / Math.max(2, shownSigs)));

  for (let i = 0; i < shownSigs; i++) {
    const rTop = stackTop + i * rowH;
    const isEllipsisLast = sigTotal > shownSigs && i === shownSigs - 1;
    const displaySigNum = isEllipsisLast ? sigTotal : i + 1;

    if (i > 0) {
      drawLineTop(page, stackX, rTop, stackX + stackW, rTop, {
        thickness: 0.4,
        color: COLORS.slate200,
      });
    }

    // Label Tép 1..N on left
    drawTextTop(
      page,
      isEllipsisLast ? `..Tép ${displaySigNum}` : `Tép ${displaySigNum}`,
      stackX - 2,
      rTop + rowH / 2 + 1.1,
      {
        font: fontBold,
        size: shownSigs > 6 ? 5.8 : 6.4,
        color: COLORS.slate700,
        maxWidthMm: 14,
        align: 'right',
        unicodeSupported,
      }
    );

    // Stepped black collation mark along the folded spine
    const markX = stackX + 4 + i * ((stackW - 8 - markW) / Math.max(1, shownSigs - 1));
    drawRectTop(page, markX, rTop + 0.35, markW, Math.max(1.2, rowH - 0.7), {
      color: COLORS.blackMark,
    });
  }

  // Spine Milling Zone indicator if spineMillingMm > 0
  if (Number(spineMillingMm) > 0) {
    drawLineTop(page, stackX + 2.2, stackTop, stackX + 2.2, stackTop + stackH, {
      thickness: 0.9,
      color: COLORS.magentaCut,
      dashArray: [2, 1.5],
    });
    drawTextTop(
      page,
      `Phay gáy -${fmtMm(spineMillingMm)}mm`,
      stackX + stackW + 2,
      stackTop + 5,
      { font: fontBold, size: 6.2, color: COLORS.magentaCut, maxWidthMm: 21, unicodeSupported }
    );
  }

  // French Flap indicator if flapWidthMm > 0
  if (Number(flapWidthMm) > 0) {
    drawRectTop(page, stackX + stackW + 2, stackTop + 9, 18, 9, {
      color: COLORS.emeraldSoft,
      borderColor: COLORS.emerald,
      borderWidth: 0.6,
    });
    drawTextTop(page, 'Tay gấp bìa', stackX + stackW + 11, stackTop + 12.8, {
      font: fontBold,
      size: 5.6,
      color: COLORS.emeraldDark,
      maxWidthMm: 17,
      align: 'center',
      unicodeSupported,
    });
    drawTextTop(page, `${fmtMm(flapWidthMm)} mm`, stackX + stackW + 11, stackTop + 16.5, {
      font: fontBold,
      size: 6.0,
      color: COLORS.emerald,
      maxWidthMm: 17,
      align: 'center',
      unicodeSupported,
    });
  } else {
    // Spine thickness badge
    const spineBadge =
      Number(spineMm) > 0 ? `Gáy: ${fmtMm(spineMm)} mm` : bookletStyle === 'saddleStitch' ? 'Gáy bấm kim' : 'Gáy thành phẩm';
    drawTextTop(page, spineBadge, stackX + stackW + 2, stackTop + 14, {
      font: fontBold,
      size: 6.2,
      color: COLORS.emeraldDark,
      maxWidthMm: 21,
      unicodeSupported,
    });
  }

  drawTextTop(
    page,
    'Kiểm tra dải vạch đen liền bậc thang từ Tép 1 -> Tép cuối trước khi vào bìa/keo.',
    13,
    boxTop + boxH - 2.6,
    { font: fontRegular, size: 6.2, color: COLORS.slate500, maxWidthMm: 91, unicodeSupported }
  );

  // =========================================================================
  // RIGHT PANEL (x: 110..197): Sheet Layout, Spine Edge, 3 Outer Trim Edges & 2-Up Split
  // =========================================================================
  const twoUpActive = Boolean(twoUpBookletMode && twoUpBookletMode !== 'off' && twoUpBookletMode !== 'none');
  drawTextTop(
    page,
    twoUpActive
      ? '2. Sơ Đồ Tờ In, Tay Kê, 3 Cạnh Xén & Cắt Đôi 2-Up'
      : '2. Sơ Đồ Tờ In, Gáy Gấp, 3 Cạnh Xén & Tay Kê Nhíp',
    110,
    boxTop + 4.8,
    { font: fontBold, size: 7.4, color: COLORS.slate900, maxWidthMm: 87, unicodeSupported }
  );

  // Aspect-fit press sheet inside max area (58 x 25 mm)
  const rawSw = Math.max(100, Number(sheetWmm) || 330);
  const rawSh = Math.max(100, Number(sheetHmm) || 480);
  // Display landscape sheet horizontally so left/right booklet spread is intuitive
  const dispRatio = Math.max(rawSw, rawSh) / Math.min(rawSw, rawSh);
  const maxSheetDrawH = 24.5;
  const maxSheetDrawW = 48;
  let drawSw = Math.min(maxSheetDrawW, maxSheetDrawH * Math.min(1.85, dispRatio));
  let drawSh = drawSw / Math.min(1.85, Math.max(1.2, dispRatio));
  if (drawSh > maxSheetDrawH) {
    drawSh = maxSheetDrawH;
    drawSw = drawSh * 1.45;
  }

  const sheetX = 114;
  const sheetTop = boxTop + 8;

  // Outer press sheet
  drawRectTop(page, sheetX, sheetTop, drawSw, drawSh, {
    color: COLORS.white,
    borderColor: COLORS.slate500,
    borderWidth: 0.8,
  });

  // Inner imposed trim spread (inset by margins)
  const padX = 4.2;
  const padY = 3.2;
  const trimBoxX = sheetX + padX;
  const trimBoxTop = sheetTop + padY;
  const trimBoxW = drawSw - padX * 2;
  const trimBoxH = drawSh - padY * 2;

  // Bleed halo
  if (Number(bleedMm) > 0) {
    drawRectTop(page, trimBoxX - 1.1, trimBoxTop - 1.1, trimBoxW + 2.2, trimBoxH + 2.2, {
      borderColor: COLORS.amberBorder,
      borderWidth: 0.45,
      borderDashArray: [1.5, 1.5],
    });
  }

  // Trim spread rectangle (3 outer trim edges per side, spine at center)
  drawRectTop(page, trimBoxX, trimBoxTop, trimBoxW, trimBoxH, {
    color: COLORS.emeraldSoft,
    borderColor: COLORS.cyanTrim,
    borderWidth: 0.75,
  });

  // Center Spine Fold Line
  const spineCenterX = trimBoxX + trimBoxW / 2;
  drawLineTop(page, spineCenterX, sheetTop + 1, spineCenterX, sheetTop + drawSh - 1, {
    thickness: 1.1,
    color: COLORS.emerald,
    dashArray: [2.5, 1.5],
  });

  // Corner crop marks
  const cm = 2.0;
  // Top-left
  drawLineTop(page, trimBoxX - cm, trimBoxTop, trimBoxX - 0.5, trimBoxTop, { thickness: 0.5, color: COLORS.slate900 });
  drawLineTop(page, trimBoxX, trimBoxTop - cm, trimBoxX, trimBoxTop - 0.5, { thickness: 0.5, color: COLORS.slate900 });
  // Top-right
  drawLineTop(page, trimBoxX + trimBoxW + 0.5, trimBoxTop, trimBoxX + trimBoxW + cm, trimBoxTop, { thickness: 0.5, color: COLORS.slate900 });
  drawLineTop(page, trimBoxX + trimBoxW, trimBoxTop - cm, trimBoxX + trimBoxW, trimBoxTop - 0.5, { thickness: 0.5, color: COLORS.slate900 });
  // Bottom-left
  drawLineTop(page, trimBoxX - cm, trimBoxTop + trimBoxH, trimBoxX - 0.5, trimBoxTop + trimBoxH, { thickness: 0.5, color: COLORS.slate900 });
  drawLineTop(page, trimBoxX, trimBoxTop + trimBoxH + 0.5, trimBoxX, trimBoxTop + trimBoxH + cm, { thickness: 0.5, color: COLORS.slate900 });
  // Bottom-right
  drawLineTop(page, trimBoxX + trimBoxW + 0.5, trimBoxTop + trimBoxH, trimBoxX + trimBoxW + cm, trimBoxTop + trimBoxH, { thickness: 0.5, color: COLORS.slate900 });
  drawLineTop(page, trimBoxX + trimBoxW, trimBoxTop + trimBoxH + 0.5, trimBoxX + trimBoxW, trimBoxTop + trimBoxH + cm, { thickness: 0.5, color: COLORS.slate900 });

  // Center horizontal split cut line if 2-Up mode is active
  if (twoUpActive) {
    const splitMidTop = sheetTop + drawSh / 2;
    drawLineTop(page, sheetX - 1.5, splitMidTop, sheetX + drawSw + 1.5, splitMidTop, {
      thickness: 1.1,
      color: COLORS.magentaCut,
      dashArray: [3, 1.5],
    });
    drawTextTop(page, '2-UP A', trimBoxX + trimBoxW / 4, trimBoxTop + trimBoxH * 0.28 + 1, {
      font: fontBold,
      size: 5.5,
      color: COLORS.emeraldDark,
      maxWidthMm: 16,
      align: 'center',
      unicodeSupported,
    });
    drawTextTop(page, '2-UP B', trimBoxX + trimBoxW / 4, trimBoxTop + trimBoxH * 0.75 + 1, {
      font: fontBold,
      size: 5.5,
      color: COLORS.emeraldDark,
      maxWidthMm: 16,
      align: 'center',
      unicodeSupported,
    });
  } else {
    drawTextTop(page, 'Tr.Chẵn', trimBoxX + trimBoxW * 0.25, trimBoxTop + trimBoxH / 2 + 1.2, {
      font: fontBold,
      size: 5.8,
      color: COLORS.emeraldDark,
      maxWidthMm: 16,
      align: 'center',
      unicodeSupported,
    });
    drawTextTop(page, 'Tr.Lẻ', trimBoxX + trimBoxW * 0.75, trimBoxTop + trimBoxH / 2 + 1.2, {
      font: fontBold,
      size: 5.8,
      color: COLORS.emeraldDark,
      maxWidthMm: 16,
      align: 'center',
      unicodeSupported,
    });
  }

  // Gripper / Tay kê bar at bottom edge of sheet
  drawRectTop(page, sheetX + drawSw * 0.3, sheetTop + drawSh - 1.3, drawSw * 0.4, 1.3, {
    color: COLORS.slate900,
  });

  // Legend / Callouts to the right of the sheet illustration
  const legX = sheetX + drawSw + 3.5;
  const legMaxW = Math.max(20, 197 - legX);
  drawTextTop(page, `• Gáy gấp giữa (Không xén)`, legX, sheetTop + 4.5, {
    font: fontBold,
    size: 6.1,
    color: COLORS.emeraldDark,
    maxWidthMm: legMaxW,
    unicodeSupported,
  });
  drawTextTop(page, `• Xén 3 cạnh ngoài (${fmtMm(trimWmm)}×${fmtMm(trimHmm)})`, legX, sheetTop + 9.5, {
    font: fontRegular,
    size: 6.0,
    color: COLORS.cyanTrim,
    maxWidthMm: legMaxW,
    unicodeSupported,
  });
  drawTextTop(page, `• Tràn lề Bleed: ${fmtMm(bleedMm)} mm`, legX, sheetTop + 14.5, {
    font: fontRegular,
    size: 6.0,
    color: COLORS.amberText,
    maxWidthMm: legMaxW,
    unicodeSupported,
  });
  if (twoUpActive) {
    drawTextTop(page, `• Cắt đôi giữa tờ (2-Up)`, legX, sheetTop + 19.5, {
      font: fontBold,
      size: 6.1,
      color: COLORS.magentaCut,
      maxWidthMm: legMaxW,
      unicodeSupported,
    });
  } else {
    drawTextTop(page, `• Đáy đen: Cạnh Tay Kê Nhíp`, legX, sheetTop + 19.5, {
      font: fontRegular,
      size: 6.0,
      color: COLORS.slate700,
      maxWidthMm: legMaxW,
      unicodeSupported,
    });
  }

  drawTextTop(
    page,
    'Tay kê chuẩn đặt cố định khi trở giấy để mặt trước/sau chồng khít bon cắt.',
    110,
    boxTop + boxH - 2.6,
    { font: fontRegular, size: 6.2, color: COLORS.slate500, maxWidthMm: 87, unicodeSupported }
  );
}

function drawSheetTableHeader(page, topMm, { fontBold, unicodeSupported }) {
  const h = 7.0;
  drawRectTop(page, 10, topMm, 190, h, {
    color: COLORS.emerald,
  });

  // Column x offsets:
  // Col 1 (Tờ #): 10..30 (20mm)
  // Col 2 (Tép #): 30..52 (22mm)
  // Col 3 (Mặt Trước): 52..112 (60mm)
  // Col 4 (Mặt Sau): 112..172 (60mm)
  // Col 5 (Kiểm / Ghi chú): 172..200 (28mm)
  const baseline = topMm + 4.7;
  drawTextTop(page, 'TỜ IN #', 20, baseline, {
    font: fontBold,
    size: 7.4,
    color: COLORS.white,
    maxWidthMm: 18,
    align: 'center',
    unicodeSupported,
  });
  drawTextTop(page, 'TÉP #', 41, baseline, {
    font: fontBold,
    size: 7.4,
    color: COLORS.white,
    maxWidthMm: 20,
    align: 'center',
    unicodeSupported,
  });
  drawTextTop(page, 'MẶT TRƯỚC (FRONT PAGES)', 55, baseline, {
    font: fontBold,
    size: 7.4,
    color: COLORS.white,
    maxWidthMm: 55,
    unicodeSupported,
  });
  drawTextTop(page, 'MẶT SAU (BACK PAGES)', 115, baseline, {
    font: fontBold,
    size: 7.4,
    color: COLORS.white,
    maxWidthMm: 55,
    unicodeSupported,
  });
  drawTextTop(page, 'KIỂM TÉP', 186, baseline, {
    font: fontBold,
    size: 7.4,
    color: COLORS.white,
    maxWidthMm: 25,
    align: 'center',
    unicodeSupported,
  });

  return topMm + h;
}

function drawSheetTableRow(page, topMm, rowH, row, rowIndex, {
  fontBold,
  fontRegular,
  unicodeSupported,
  twoUpActive,
}) {
  const bg = rowIndex % 2 === 0 ? COLORS.white : COLORS.slate50;
  drawRectTop(page, 10, topMm, 190, rowH, {
    color: bg,
    borderColor: COLORS.slate200,
    borderWidth: 0.45,
  });

  // Column dividers
  for (const xDiv of [30, 52, 112, 172]) {
    drawLineTop(page, xDiv, topMm, xDiv, topMm + rowH, {
      thickness: 0.4,
      color: COLORS.slate200,
    });
  }

  const baseline = topMm + rowH * 0.68;
  drawTextTop(page, `Tờ ${row.sheetNumber}`, 20, baseline, {
    font: fontBold,
    size: 7.5,
    color: COLORS.slate900,
    maxWidthMm: 18,
    align: 'center',
    unicodeSupported,
  });
  drawTextTop(page, `Tép ${row.signatureIndex}`, 41, baseline, {
    font: fontBold,
    size: 7.3,
    color: COLORS.emeraldDark,
    maxWidthMm: 20,
    align: 'center',
    unicodeSupported,
  });
  drawTextTop(page, row.frontLabel, 55, baseline, {
    font: fontRegular,
    size: 7.4,
    color: COLORS.slate900,
    maxWidthMm: 55,
    unicodeSupported,
  });
  drawTextTop(page, row.backLabel, 115, baseline, {
    font: fontRegular,
    size: 7.4,
    color: COLORS.slate700,
    maxWidthMm: 55,
    unicodeSupported,
  });

  const qaBadge = twoUpActive
    ? '[  ] 2-Up'
    : row.hasCollationMark
    ? `[  ] Bìa tép`
    : '[  ] OK';
  drawTextTop(page, qaBadge, 186, baseline, {
    font: fontRegular,
    size: 6.8,
    color: COLORS.slate500,
    maxWidthMm: 26,
    align: 'center',
    unicodeSupported,
  });
}

function drawSignOffFooterBoxes(page, topMm, { fontBold, fontRegular, unicodeSupported }) {
  const boxes = [
    {
      title: '1. CHẾ BẢN (PREPRESS)',
      hint: 'Kiểm bình trang, bleed, vạch tép',
    },
    {
      title: '2. THỢ IN (PRESS OPERATOR)',
      hint: 'Kiểm tay kê, đúng chiều trở giấy',
    },
    {
      title: '3. GIA CÔNG ĐÓNG SÁCH (BINDERY)',
      hint: 'Kiểm bậc thang tép, keo/kim, xén 3 mặt',
    },
  ];

  const boxW = 61.3;
  const gap = 3.05;
  const boxH = 24;

  for (let i = 0; i < boxes.length; i++) {
    const bx = 10 + i * (boxW + gap);
    drawRectTop(page, bx, topMm, boxW, boxH, {
      color: COLORS.white,
      borderColor: COLORS.slate300,
      borderWidth: 0.7,
    });
    drawRectTop(page, bx, topMm, boxW, 5.6, {
      color: COLORS.emeraldSoft,
    });
    drawLineTop(page, bx, topMm + 5.6, bx + boxW, topMm + 5.6, {
      thickness: 0.5,
      color: COLORS.emeraldMint,
    });

    drawTextTop(page, boxes[i].title, bx + 2.5, topMm + 4.0, {
      font: fontBold,
      size: 6.9,
      color: COLORS.emeraldDark,
      maxWidthMm: boxW - 5,
      unicodeSupported,
    });
    drawTextTop(page, boxes[i].hint, bx + 2.5, topMm + 9.3, {
      font: fontRegular,
      size: 6.0,
      color: COLORS.slate500,
      maxWidthMm: boxW - 5,
      unicodeSupported,
    });
    drawLineTop(page, bx + 3, topMm + boxH - 4.2, bx + boxW - 3, topMm + boxH - 4.2, {
      thickness: 0.4,
      color: COLORS.slate300,
      dashArray: [1.5, 1.5],
    });
    drawTextTop(page, 'Ký & ghi rõ họ tên / Giờ bàn giao', bx + boxW / 2, topMm + boxH - 1.4, {
      font: fontRegular,
      size: 5.6,
      color: COLORS.slate500,
      maxWidthMm: boxW - 4,
      align: 'center',
      unicodeSupported,
    });
  }
}

/**
 * Generate a Vietnamese Factory Production Booklet Job Ticket PDF (`Uint8Array`, A4 Portrait).
 *
 * @param {object} [spec]
 * @returns {Promise<Uint8Array>}
 */
export async function exportBookletJobTicketPdf(spec = {}) {
  const {
    jobTitle = 'Lệnh Bình Sách & Gia Công Sau In',
    sourceFileName = 'booklet.pdf',
    trimWmm = 148,
    trimHmm = 210,
    sheetWmm = 330,
    sheetHmm = 480,
    sheetLabel = `${fmtMm(sheetWmm)} × ${fmtMm(sheetHmm)} mm`,
    bookletStyle = 'saddleStitch',
    bookletBinding = 'left',
    totalPages = 16,
    paddedPages = 16,
    pagesPerSignature = 16,
    signatureCount = 1,
    sheetCount = 4,
    paperLabelVi = 'Couche 150gsm (0.125 mm)',
    spineMm = 0,
    flapWidthMm = 0,
    bleedMm = 3,
    creepPerSheetMm = 0,
    creepDirection = 'inward',
    spineMillingMm = 0,
    twoUpBookletMode = 'off',
    duplexFlipTitleVi = 'Lật cạnh ngắn (Short-Edge)',
    sheets = [],
    notesVi = '',
    fontKey,
    fontOptions,
  } = spec || {};

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(normalizeVietnamesePdfText(`PHIẾU LỆNH BÌNH SÁCH — ${jobTitle}`));
  pdfDoc.setSubject(normalizeVietnamesePdfText(`Phiếu lệnh bình sách & sơ đồ gấp tép: ${sourceFileName}`));
  pdfDoc.setCreator('PrintKit Studio');
  pdfDoc.setProducer('PrintKit Booklet Job Ticket Exporter');

  const boldKey = fontKey || 'be-vietnam-pro-bold';
  const regularKey = String(boldKey).startsWith('roboto')
    ? 'roboto-regular'
    : 'be-vietnam-pro-regular';

  const fontBold = await embedVietnameseFont(pdfDoc, boldKey, fontOptions);
  const unicodeSupported = canFontEncodeVietnamese(fontBold);
  let fontRegular;
  if (unicodeSupported) {
    const candidateReg = await embedVietnameseFont(pdfDoc, regularKey, fontOptions);
    fontRegular = canFontEncodeVietnamese(candidateReg) ? candidateReg : fontBold;
  } else {
    fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  }

  const pageWidthPt = mm(BOOKLET_JOB_TICKET_A4_MM.widthMm);
  const pageHeightPt = mm(BOOKLET_JOB_TICKET_A4_MM.heightMm);
  const dateText = formatVietnameseDate(spec?.createdAt);

  const normalizedRows = normalizeJobTicketSheets(sheets, {
    sheetCount,
    totalPages,
    paddedPages,
    pagesPerSignature,
    signatureCount,
    bookletStyle,
    bookletBinding,
  });

  const effectiveSheetCount =
    Number(sheetCount) > 0 ? Number(sheetCount) : Math.max(1, normalizedRows.length);
  const twoUpLabelVi = humanizeTwoUpModeVi(twoUpBookletMode);
  const twoUpActive = Boolean(twoUpLabelVi);
  const styleLabelVi = humanizeBookletStyleVi(bookletStyle);
  const bindingLabelVi = humanizeBookletBindingVi(bookletBinding);
  const blankPagesCount = Math.max(0, Number(paddedPages) - Number(totalPages));

  const trimW = Number(trimWmm) || 148;
  const trimH = Number(trimHmm) || 210;
  const spine = Math.max(0, Number(spineMm) || 0);
  const flap = Math.max(0, Number(flapWidthMm) || 0);
  const bleed = Math.max(0, Number(bleedMm) || 0);
  const creep = Math.max(0, Number(creepPerSheetMm) || 0);
  const milling = Math.max(0, Number(spineMillingMm) || 0);

  const coverFlatTrimW = Math.round((trimW * 2 + spine + flap * 2) * 100) / 100;
  const spineAndCoverParts = [
    spine > 0 ? `Gáy ${fmtMm(spine)} mm` : 'Gáy 0 mm (Gấp lồng)',
  ];
  if (flap > 0) {
    spineAndCoverParts.push(`Tay gấp ${fmtMm(flap)}×2 mm`);
  }
  spineAndCoverParts.push(`Trải bìa ${fmtMm(coverFlatTrimW)}×${fmtMm(trimH)} mm`);
  const spineAndCoverText = spineAndCoverParts.join(' | ');

  const creepDirVi = creepDirection === 'outward' ? 'ra ngoài' : 'vào trong';
  const bleedCreepMillingText = [
    `Bleed ${fmtMm(bleed)} mm`,
    creep > 0 ? `Creep ${fmtMm(creep)} mm/tờ (${creepDirVi})` : 'Creep 0 mm',
    milling > 0 ? `Phay gáy keo ${fmtMm(milling)} mm` : 'Phay gáy 0 mm',
  ].join(' | ');

  // =========================================================================
  // PAGE 1: Header + Duplex Callout + 2-Col Spec Grid + Visual Diagram + Table
  // =========================================================================
  const page1 = pdfDoc.addPage([pageWidthPt, pageHeightPt]);

  // 1. Brand Header Bar (#087F5B Emerald)
  drawRectTop(page1, 10, 8, 190, 20.5, { color: COLORS.emerald });
  drawRectTop(page1, 10, 27.3, 190, 1.2, { color: COLORS.emeraldDark });

  drawTextTop(
    page1,
    'PRINTKIT FACTORY PRO  •  PHIẾU LỆNH BÌNH SÁCH & SƠ ĐỒ GẤP TÉP',
    14,
    13.2,
    { font: fontBold, size: 7.4, color: COLORS.emeraldMint, maxWidthMm: 132, unicodeSupported }
  );
  drawTextTop(page1, jobTitle, 14, 19.6, {
    font: fontBold,
    size: 12.2,
    color: COLORS.white,
    maxWidthMm: 132,
    unicodeSupported,
  });
  drawTextTop(page1, `File nguồn: ${sourceFileName}`, 14, 24.9, {
    font: fontRegular,
    size: 8.0,
    color: COLORS.emeraldSoft,
    maxWidthMm: 132,
    unicodeSupported,
  });
  drawTextTop(page1, `Ngày lệnh: ${dateText}`, 196, 13.5, {
    font: fontRegular,
    size: 7.4,
    color: COLORS.emeraldSoft,
    maxWidthMm: 52,
    align: 'right',
    unicodeSupported,
  });

  // 2. Highlighted Press Operator Duplex Flip Banner + Sheet Count Summary Badge
  drawRectTop(page1, 10, 30.5, 122, 9.5, {
    color: COLORS.amberBg,
    borderColor: COLORS.amberBorder,
    borderWidth: 0.9,
  });
  drawRectTop(page1, 10, 30.5, 3.0, 9.5, { color: COLORS.amberBorder });
  drawTextTop(
    page1,
    `[!] HƯỚNG IN ĐẢO MẶT: ${duplexFlipTitleVi}`,
    15.5,
    36.6,
    { font: fontBold, size: 8.4, color: COLORS.amberText, maxWidthMm: 114, unicodeSupported }
  );

  drawRectTop(page1, 135, 30.5, 65, 9.5, {
    color: COLORS.emeraldSoft,
    borderColor: COLORS.emerald,
    borderWidth: 0.8,
  });
  const quickBadgeText = twoUpActive
    ? `TỔNG: ${effectiveSheetCount} TỜ IN (2-UP GHÉP ĐÔI)`
    : `TỔNG: ${effectiveSheetCount} TỜ IN • ${signatureCount} TÉP`;
  drawTextTop(page1, quickBadgeText, 167.5, 36.6, {
    font: fontBold,
    size: 7.8,
    color: COLORS.emeraldDark,
    maxWidthMm: 61,
    align: 'center',
    unicodeSupported,
  });

  // 3. Structured 2-Column Technical Specification Grid (5 rows × 2 cols)
  const specPairs = [
    [
      {
        label: 'Khổ thành phẩm (Trim Size)',
        value: `${fmtMm(trimW)} × ${fmtMm(trimH)} mm (${bindingLabelVi})`,
      },
      {
        label: 'Khổ giấy in (Press Sheet)',
        value: String(sheetLabel || `${fmtMm(sheetWmm)} × ${fmtMm(sheetHmm)} mm`),
      },
    ],
    [
      {
        label: 'Kiểu đóng sách (Binding Style)',
        value: styleLabelVi,
      },
      {
        label: 'Định lượng giấy ruột (Paper Stock)',
        value: String(paperLabelVi || 'Couche 150gsm (0.125 mm)'),
      },
    ],
    [
      {
        label: 'Số trang gốc / Bù trắng',
        value:
          blankPagesCount > 0
            ? `${totalPages} trang gốc / ${paddedPages} trang bình (+${blankPagesCount} trang trắng)`
            : `${totalPages} trang gốc / ${paddedPages} trang bình (Không bù trắng)`,
      },
      {
        label: 'Quy cách chia tép (Signatures)',
        value: `${signatureCount} tép × ${pagesPerSignature} trang/tép`,
      },
    ],
    [
      {
        label: 'Độ dày gáy & Khổ trải bìa',
        value: spineAndCoverText,
      },
      {
        label: 'Tổng số tờ in & Chế độ ghép',
        value: twoUpActive
          ? `${effectiveSheetCount} tờ in — ${twoUpLabelVi}`
          : `${effectiveSheetCount} tờ in (Chế độ 1-Up tiêu chuẩn)`,
      },
    ],
    [
      {
        label: 'Hướng in đảo mặt (Duplex Driver)',
        value: String(duplexFlipTitleVi || 'Lật cạnh ngắn (Short-Edge)'),
        highlight: true,
      },
      {
        label: 'Thông số bù xén & Phay gáy',
        value: bleedCreepMillingText,
      },
    ],
  ];

  const gridStartTop = 42.0;
  const cellH = 9.4;
  const colW = 93.5;
  const colGap = 3.0;

  for (let r = 0; r < specPairs.length; r++) {
    const rTop = gridStartTop + r * (cellH + 0.8);
    for (let c = 0; c < 2; c++) {
      const cell = specPairs[r][c];
      const cx = 10 + c * (colW + colGap);
      drawRectTop(page1, cx, rTop, colW, cellH, {
        color: cell.highlight ? COLORS.amberBg : COLORS.white,
        borderColor: cell.highlight ? COLORS.amberBorder : COLORS.slate300,
        borderWidth: cell.highlight ? 0.7 : 0.55,
      });
      drawTextTop(page1, cell.label, cx + 2.8, rTop + 3.6, {
        font: fontRegular,
        size: 6.3,
        color: cell.highlight ? COLORS.amberText : COLORS.slate500,
        maxWidthMm: colW - 5.6,
        unicodeSupported,
      });
      drawTextTop(page1, cell.value, cx + 2.8, rTop + 7.7, {
        font: fontBold,
        size: 7.4,
        color: cell.highlight ? COLORS.amberText : COLORS.slate900,
        maxWidthMm: colW - 5.6,
        unicodeSupported,
      });
    }
  }

  let cursorTop = gridStartTop + specPairs.length * (cellH + 0.8) + 1.0; // ~94 mm

  // Optional factory notes strip
  const cleanNotes = String(notesVi || '').trim();
  if (cleanNotes.length > 0) {
    drawRectTop(page1, 10, cursorTop, 190, 7.6, {
      color: COLORS.emeraldSoft,
      borderColor: COLORS.emeraldMint,
      borderWidth: 0.6,
    });
    drawTextTop(page1, `GHI CHÚ XƯỞNG: ${cleanNotes}`, 13, cursorTop + 5.1, {
      font: fontBold,
      size: 7.2,
      color: COLORS.emeraldDark,
      maxWidthMm: 184,
      unicodeSupported,
    });
    cursorTop += 9.2;
  }

  // 4. Visual Signature Collation & Trim Diagram (48 mm height)
  drawVisualCollationAndTrimDiagram(page1, cursorTop, {
    fontBold,
    fontRegular,
    unicodeSupported,
    signatureCount,
    pagesPerSignature,
    trimWmm: trimW,
    trimHmm: trimH,
    sheetWmm,
    sheetHmm,
    bleedMm: bleed,
    spineMm: spine,
    flapWidthMm: flap,
    spineMillingMm: milling,
    twoUpBookletMode,
    bookletStyle,
  });

  cursorTop += 50.0;

  // 5. Sheet-by-Sheet Front / Back Page Table with Auto-Pagination
  drawRectTop(page1, 10, cursorTop, 2.2, 5.2, { color: COLORS.emerald });
  drawTextTop(
    page1,
    `BẢNG THỨ TỰ TRANG THEO TỜ IN (${normalizedRows.length} TỜ VẬT LÝ)`,
    14,
    cursorTop + 4.1,
    { font: fontBold, size: 8.2, color: COLORS.emeraldDark, maxWidthMm: 184, unicodeSupported }
  );

  let rowCursorTop = drawSheetTableHeader(page1, cursorTop + 6.4, {
    fontBold,
    unicodeSupported,
  });

  const rowH = 6.4;
  const signOffTopMm = 259.0; // Sign-off boxes occupy 259..283 mm
  const singlePageBottomLimit = signOffTopMm - 2.5; // 256.5 mm
  const multiPageBottomLimit = 280.5; // When overflowing onto Page 2+, fill down to 280.5 mm

  const maxRowsWithSignOffOnPage1 = Math.max(
    1,
    Math.floor((singlePageBottomLimit - rowCursorTop) / rowH)
  );

  const displayRows =
    normalizedRows.length > 0
      ? normalizedRows
      : [
          {
            sheetNumber: 1,
            signatureIndex: 1,
            frontLabel: 'Chưa có danh sách tờ in',
            backLabel: '—',
            hasCollationMark: false,
          },
        ];

  if (displayRows.length <= maxRowsWithSignOffOnPage1) {
    // Everything fits cleanly on Page 1 alongside Sign-Off Footer Boxes!
    for (let i = 0; i < displayRows.length; i++) {
      drawSheetTableRow(page1, rowCursorTop, rowH, displayRows[i], i, {
        fontBold,
        fontRegular,
        unicodeSupported,
        twoUpActive,
      });
      rowCursorTop += rowH;
    }
    drawSignOffFooterBoxes(page1, signOffTopMm, {
      fontBold,
      fontRegular,
      unicodeSupported,
    });
  } else {
    // Multi-page auto-pagination onto Page 2+
    const page1Capacity = Math.max(1, Math.floor((multiPageBottomLimit - rowCursorTop) / rowH));
    let idx = 0;
    for (; idx < Math.min(displayRows.length, page1Capacity); idx++) {
      drawSheetTableRow(page1, rowCursorTop, rowH, displayRows[idx], idx, {
        fontBold,
        fontRegular,
        unicodeSupported,
        twoUpActive,
      });
      rowCursorTop += rowH;
    }
    drawTextTop(
      page1,
      `Xem tiếp danh sách tờ in ở trang sau (Còn ${displayRows.length - idx} tờ)...`,
      199,
      284.2,
      {
        font: fontBold,
        size: 6.8,
        color: COLORS.emeraldDark,
        maxWidthMm: 120,
        align: 'right',
        unicodeSupported,
      }
    );

    while (idx < displayRows.length) {
      const contPage = pdfDoc.addPage([pageWidthPt, pageHeightPt]);

      // Continuation page compact emerald header
      drawRectTop(contPage, 10, 8, 190, 12.5, { color: COLORS.emerald });
      drawTextTop(
        contPage,
        `PHIẾU LỆNH BÌNH SÁCH — BẢNG TỜ IN (TIẾP THEO)  |  ${sourceFileName}`,
        14,
        15.6,
        { font: fontBold, size: 8.6, color: COLORS.white, maxWidthMm: 145, unicodeSupported }
      );

      let contRowTop = drawSheetTableHeader(contPage, 22.5, {
        fontBold,
        unicodeSupported,
      });

      const remaining = displayRows.length - idx;
      const maxWithSignOff = Math.floor((singlePageBottomLimit - contRowTop) / rowH);
      const maxFullPage = Math.floor((multiPageBottomLimit - contRowTop) / rowH);

      if (remaining <= maxWithSignOff) {
        for (; idx < displayRows.length; idx++) {
          drawSheetTableRow(contPage, contRowTop, rowH, displayRows[idx], idx, {
            fontBold,
            fontRegular,
            unicodeSupported,
            twoUpActive,
          });
          contRowTop += rowH;
        }
        drawSignOffFooterBoxes(contPage, signOffTopMm, {
          fontBold,
          fontRegular,
          unicodeSupported,
        });
      } else {
        // Reserve at least 1 row for the final page if remaining fits full page but leaves no room for Sign-Off boxes
        const rowsThisPage =
          remaining <= maxFullPage ? maxWithSignOff : maxFullPage;
        const limitIdx = Math.min(displayRows.length, idx + rowsThisPage);
        for (; idx < limitIdx; idx++) {
          drawSheetTableRow(contPage, contRowTop, rowH, displayRows[idx], idx, {
            fontBold,
            fontRegular,
            unicodeSupported,
            twoUpActive,
          });
          contRowTop += rowH;
        }
        if (idx < displayRows.length) {
          drawTextTop(
            contPage,
            `Xem tiếp trang sau (Còn ${displayRows.length - idx} tờ)...`,
            199,
            284.2,
            {
              font: fontBold,
              size: 6.8,
              color: COLORS.emeraldDark,
              maxWidthMm: 120,
              align: 'right',
              unicodeSupported,
            }
          );
        }
      }
    }
  }

  // Stamp page numbers ("Trang X / N") & bottom factory footer across all pages
  const allPages = pdfDoc.getPages();
  const totalPdfPages = allPages.length;
  for (let p = 0; p < totalPdfPages; p++) {
    const pg = allPages[p];
    const headerPageY = p === 0 ? 24.8 : 15.6;
    drawTextTop(pg, `Trang ${p + 1} / ${totalPdfPages}`, 196, headerPageY, {
      font: fontBold,
      size: 7.8,
      color: COLORS.white,
      maxWidthMm: 35,
      align: 'right',
      unicodeSupported,
    });

    drawLineTop(pg, 10, 286.2, 200, 286.2, {
      thickness: 0.45,
      color: COLORS.slate300,
    });
    drawTextTop(
      pg,
      `PrintKit Factory Job Ticket  •  ${sourceFileName}  •  ${styleLabelVi}  •  Đảo mặt: ${duplexFlipTitleVi}`,
      10,
      290.2,
      {
        font: fontRegular,
        size: 6.4,
        color: COLORS.slate500,
        maxWidthMm: 155,
        unicodeSupported,
      }
    );
    drawTextTop(pg, `Trang ${p + 1}/${totalPdfPages}`, 200, 290.2, {
      font: fontBold,
      size: 6.6,
      color: COLORS.slate700,
      maxWidthMm: 30,
      align: 'right',
      unicodeSupported,
    });
  }

  return await pdfDoc.save();
}
