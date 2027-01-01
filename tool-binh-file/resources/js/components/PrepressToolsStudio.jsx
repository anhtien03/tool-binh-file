import { desktop, saveBatch } from '../engine/desktopExport.js';
import { numberingFeature } from '../engine/exportPolicy.mjs';
import { evaluatePreflightStaleness, formatBleedMetadataNotice } from '../engine/phase11UxHelpers.js';
import {
  evaluateQuoteInputs,
  validateNumberingBatches,
  auditVdpDataset,
} from '../engine/phase11Dot3Helpers.js';
import { planRanges, detectBlankPairs, sampleInk, templatePage, stackGrid } from '../engine/vdpRanges';
import { embedReference, readNumberReference } from '../engine/vdpReference';
import VdpRangePanel from './VdpRangePanel';
import DigitPreview from './DigitPreview';
import { useVdpLayouts } from '../hooks/useVdpLayouts';
import { summarizeRanges } from '../engine/vdpRanges';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PDFDocument, degrees, rgb, cmyk, pushGraphicsState, popGraphicsState, concatTransformationMatrix } from 'pdf-lib';
import { MM_TO_PT, PAPER_SIZES } from '../engine/impositionEngine';
import {
  DEFAULT_PDF_FONT_KEY,
  PDF_FONT_CATALOG,
  buildPdfFontFaceCss,
  embedVietnameseFont,
  getAllPdfFonts,
  getPdfFontMeta,
  hexToPdfColor,
  normalizeVietnamesePdfText,
  registerCustomPdfFont,
} from '../engine/pdfFontRegistry';
import {
  QR_QUIET_ZONE_MODULES,
  buildWidestNumberSample,
  computeAlignedTextX,
  computePdfBaselineYFromTop,
  decodeTabularText,
  encodeBarcode1D,
  encodeQrMatrix,
  expandNumberingBatches,
  fitTextSizeToMaxWidth,
  formatSequentialNumber,
  parseExcelFile,
  parseTabularData,
  renderVdpTemplate,
  resolveVdpTemplatePageIndex,
} from '../engine/vdpEngine';
import { useDragPan } from '../hooks/useDragPan';
import { PkIcon, PkUploadDropzone } from './PrintKitUI';
import { getCachedFileBytes } from '../engine/workspaceDocumentCache';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const SAMPLE_CSV = `MaThe,HoTen,ChucVu,LinkQR
PK-001,Nguyễn Văn Ấn,Trưởng phòng Chế bản,https://printkit.vn/id/PK-001
PK-002,Trần Thị Bình,Thiết kế Đồ họa,https://printkit.vn/id/PK-002
PK-003,Lê Hoàng Minh,Kỹ thuật Máy bế,https://printkit.vn/id/PK-003
PK-004,Phạm Quốc Cường,Điều hành Sản xuất,https://printkit.vn/id/PK-004`;

function hexToPdfRgb(hex) {
  const clean = String(hex || '#dc2626').replace('#', '');
  const r = parseInt(clean.slice(0, 2) || 'dc', 16) / 255;
  const g = parseInt(clean.slice(2, 4) || '26', 16) / 255;
  const b = parseInt(clean.slice(4, 6) || '26', 16) / 255;
  return rgb(r, g, b);
}

// @pure-vdp-ncr-helpers-start
function expandRecordsForMultiPart(items, repeatParts = 1) {
  const parts = Math.min(5, Math.max(1, parseInt(repeatParts, 10) || 1));
  const list = Array.isArray(items) ? items : [];
  const expanded = [];
  for (let idx = 0; idx < list.length; idx++) {
    for (let p = 0; p < parts; p++) {
      expanded.push({
        item: list[idx],
        logicalIndex: idx,
        partIndex: p,
        totalParts: parts,
      });
    }
  }
  return expanded;
}

function computeMultiPartCutStackSheetCount(logicalCount, perSheet, repeatParts = 1) {
  const safeLogical = Math.max(0, parseInt(logicalCount, 10) || 0);
  const safePerSheet = Math.max(1, parseInt(perSheet, 10) || 1);
  const parts = Math.min(5, Math.max(1, parseInt(repeatParts, 10) || 1));
  if (safeLogical === 0) return 0;
  // Align press sheets to a multiple of `parts` so pre-collated NCR carbonless colors never invert across stacks
  return Math.ceil(safeLogical / safePerSheet) * parts;
}

function drawTicketPerforationOnPdfPage(pg, { originX = 0, originY = 0, itemWpt, itemHpt, axis = 'vertical', posMm = 42 }) {
  const rawOffsetPt = Math.max(0, Number(posMm) || 0) * MM_TO_PT;
  if (axis === 'horizontal') {
    const clampedPt = Math.min(itemHpt, rawOffsetPt);
    const yPt = originY + itemHpt - clampedPt;
    pg.drawLine({
      start: { x: originX, y: yPt },
      end: { x: originX + itemWpt, y: yPt },
      thickness: 0.5,
      color: rgb(0.25, 0.28, 0.33),
      dashArray: [3, 2],
    });
  } else {
    const clampedPt = Math.min(itemWpt, rawOffsetPt);
    const xPt = originX + clampedPt;
    pg.drawLine({
      start: { x: xPt, y: originY },
      end: { x: xPt, y: originY + itemHpt },
      thickness: 0.5,
      color: rgb(0.25, 0.28, 0.33),
      dashArray: [3, 2],
    });
  }
}

function drawBookSlipSheetOnPdfDoc(
  outDoc,
  font,
  {
    pageWpt,
    pageHpt,
    bookIndex,
    totalBooks,
    sheetStart,
    sheetEnd,
    totalSheets,
    rangeStartText,
    rangeEndText,
    repeatParts = 1,
    perSheet = 1,
    orderCode = '',
  }
) {
  const slipPage = outDoc.addPage([pageWpt, pageHpt]);
  const minDim = Math.max(40, Math.min(pageWpt, pageHpt));
  const pad = Math.max(6, Math.min(24, minDim * 0.055));
  const innerW = Math.max(20, pageWpt - pad * 2);
  const innerH = Math.max(20, pageHpt - pad * 2);

  // Warm cream sheet backing + high-visibility amber border & header banner
  slipPage.drawRectangle({
    x: 0,
    y: 0,
    width: pageWpt,
    height: pageHpt,
    color: rgb(1, 0.985, 0.92),
  });
  slipPage.drawRectangle({
    x: pad,
    y: pad,
    width: innerW,
    height: innerH,
    borderColor: rgb(0.85, 0.47, 0.02),
    borderWidth: Math.max(1, Math.min(2.5, minDim * 0.006)),
    color: rgb(1, 0.99, 0.95),
  });

  const headerH = Math.max(24, Math.min(92, innerH * 0.28));
  const headerBottomY = pageHpt - pad - headerH;
  slipPage.drawRectangle({
    x: pad,
    y: headerBottomY,
    width: innerW,
    height: headerH,
    color: rgb(0.96, 0.62, 0.04),
  });

  const textPadX = pad + Math.max(5, Math.min(18, innerW * 0.035));
  const maxTextW = Math.max(16, innerW - (textPadX - pad) * 2);

  const drawFittedLine = (rawStr, targetPt, yPt, colorRgb) => {
    const clean = normalizeVietnamesePdfText(rawStr);
    if (!clean) return;
    let sz = Math.max(4.5, targetPt);
    const measured = font.widthOfTextAtSize(clean, sz);
    if (measured > maxTextW && measured > 0) {
      sz = Math.max(4, sz * (maxTextW / measured));
    }
    slipPage.drawText(clean, {
      x: textPadX,
      y: yPt,
      size: sz,
      font,
      color: colorRgb,
    });
  };

  const subHeaderPt = Math.max(5.5, Math.min(13, headerH * 0.19));
  const bookTitlePt = Math.max(9, Math.min(30, headerH * 0.42));
  const bookLabel = `CUỐN ${String(bookIndex).padStart(2, '0')} / ${String(totalBooks).padStart(2, '0')}`;

  drawFittedLine('TỜ MẸC BÌA PHÂN CUỐN — XƯỞNG GIA CÔNG', subHeaderPt, pageHpt - pad - subHeaderPt * 1.35, rgb(0.28, 0.11, 0.01));
  drawFittedLine(bookLabel, bookTitlePt, headerBottomY + Math.max(4, headerH * 0.16), rgb(0.1, 0.05, 0));

  const bodyAreaH = Math.max(16, headerBottomY - pad);
  const cleanOrder = String(orderCode || '').trim();
  const sheetsInBook = Math.max(1, sheetEnd - sheetStart + 1);
  const parts = Math.max(1, parseInt(repeatParts, 10) || 1);
  const setsNote = parts > 1 ? ` (${Math.ceil(sheetsInBook / parts)} bộ × ${parts} liên)` : ' (1 bản/số)';
  const layoutNote = perSheet > 1 ? ` · Bình ${perSheet} con/tờ (Cut & Stack)` : '';

  const lines = [
    `Mã đơn / Lệnh in: ${cleanOrder || 'Phiếu đóng cuốn xưởng'}`,
    `Dãy số / Bản ghi: ${rangeStartText} -> ${rangeEndText}`,
    `Phạm vi tờ: Tờ ${sheetStart} - ${sheetEnd} / ${totalSheets} tờ (${sheetsInBook} tờ/cuốn · Tổng ${totalBooks} cuốn)`,
    `Quy cách liên: ${parts} liên${setsNote}${layoutNote}`,
  ];

  const lineStep = Math.min(26, bodyAreaH / (lines.length + 0.8));
  const bodyPt = Math.max(5.5, Math.min(14, lineStep * 0.58));
  let curY = headerBottomY - lineStep * 0.95;

  for (let i = 0; i < lines.length; i++) {
    if (curY < pad + 3) break;
    drawFittedLine(lines[i], bodyPt, curY, i === 0 ? rgb(0.03, 0.31, 0.23) : rgb(0.12, 0.16, 0.22));
    curY -= lineStep;
  }

  return slipPage;
}

// Keep one editable PDF at a time. The existing download / licensed ZIP
// flow receives only finalized bytes, with a single authorization per job.
async function createRipWriter(limit, init, progress) {
  const parts = [];
  let current;
  let startPage = 1;
  async function open() {
    const outDoc = await PDFDocument.create();
    current = { outDoc, ...await init(outDoc) };
  }
  async function flush() {
    const n = current.outDoc.getPageCount();
    if (!n) throw new RangeError('Không có trang để xuất.');
    progress?.('Đang đóng gói PDF phần ' + (parts.length + 1) + '…');
    const bytes = await current.outDoc.save({ addDefaultPage: false });
    parts.push({ bytes, startPage, endPage: startPage + n - 1 });
    startPage += n;
    current = null;
  }
  await open();
  return {
    async nextPage() {
      if (limit > 0 && current.outDoc.getPageCount() >= limit) {
        await flush();
        await open();
      }
      return current;
    },
    get context() { return current; },
    get doc() { return current.outDoc; },
    async finish(name) {
      await flush();
      const stem = name.replace(/\.pdf$/i, '');
      return parts.map((part, i) => ({
        ...part, partIndex: i + 1, totalParts: parts.length,
        fileName: parts.length === 1 ? name : stem + '_Phan_' + String(i+1).padStart(2,'0') + '.pdf',
      }));
    },
  };
}

function createTemplateLoader(outDoc, srcPages) {
  const cache = new Map();
  return async (pageIndex) => {
    if (cache.has(pageIndex)) return cache.get(pageIndex);
    const page = srcPages[pageIndex];
    if (!page) throw new RangeError(`Không tìm thấy trang phôi ${pageIndex + 1}. Kiểm tra lại mẫu đã chọn.`);
    const { x, y, width, height } = page.getMediaBox();
    const box = { left: x, bottom: y, right: x + width, top: y + height };
    // PDF page rotation is not inherited when embedding a page as a Form XObject.
    const angle = ((page.getRotation().angle % 360) + 360) % 360;
    const matrix = {
      0: [1, 0, 0, 1, -x, -y],
      90: [0, -1, 1, 0, -y, box.right],
      180: [-1, 0, 0, -1, box.right, box.top],
      270: [0, 1, -1, 0, box.top, -x],
    }[angle];
    if (!matrix) throw new RangeError(`Trang ${pageIndex + 1} có góc xoay PDF không hợp lệ.`);
    let embedded = null;
    if (page.node?.Contents?.()) {
      try {
        embedded = await outDoc.embedPage(page, box, matrix);
      } catch (err) {
        if (!/missing Contents/i.test(String(err?.message || ''))) throw err;
      }
    }
    const swap = angle === 90 || angle === 270;
    const entry = { embedded, pageIndex, width: swap ? height : width, height: swap ? width : height };
    cache.set(pageIndex, entry);
    return entry;
  };
}

// Consecutive templates with the same page size share a stack. Restart the
// cutting grid when the size changes so stack order still follows the input.
// Paired trim marks outside the entire stack. Shared edges get only one mark.
function drawStackMarks(page, left, bottom, cols, rows, w, h, gap) {
  const edges = (n, size) => {
    const offsets = [0];
    for (let i=0; i<n; i++) {
      if (gap && i) offsets.push(i*(size+gap));
      offsets.push(i*(size+gap)+size);
    }
    return offsets;
  };
  const xs=edges(cols,w), ys=edges(rows,h);
  const ink = cmyk(0,0,0,1);
  const line = (x,y,dx,dy) => page.drawLine({
    start:{x:x+dx*MM_TO_PT,y:y+dy*MM_TO_PT},
    end:{x:x+dx*5*MM_TO_PT,y:y+dy*5*MM_TO_PT}, thickness:0.25, color:ink,
  });
  for (const x of xs) {
    line(left+x,bottom,0,-1);
    line(left+x,bottom+ys.at(-1),0,1);
  }
  for (const y of ys) {
    line(left,bottom+y,-1,0);
    line(left+xs.at(-1),bottom+y,1,0);
  }
}

async function drawCutAndStack({
  outDoc, font, entries, repeatParts, sheet, gutterMm, sheetsPerBook, orderCode,
  getTemplate, drawOverlay, describe, onProgress, writer, marks = true, proof = null,
}) {
  const sheetWpt = sheet.width * MM_TO_PT;
  const sheetHpt = sheet.height * MM_TO_PT;
  const gap = Math.max(0, Number(gutterMm) || 0) * MM_TO_PT;
  const runs = [];
  for (let i = 0; i < entries.length; i += repeatParts) {
    const { width, height, pageIndex } = await getTemplate(entries[i].item);
    let run = runs.at(-1);
    if (!run || run.width !== width || run.height !== height) {
      const {cols, rows, rotated} = stackGrid(width/MM_TO_PT, height/MM_TO_PT, sheet, gutterMm);
      if (!(width > 0 && height > 0 && cols >= 1 && rows >= 1)) {
        throw new RangeError(`Trang ${pageIndex + 1} (${(width / MM_TO_PT).toFixed(2)} × ${(height / MM_TO_PT).toFixed(2)} mm) vượt vùng in ${sheet.width - 16} × ${sheet.height - 16} mm. Chọn khổ giấy lớn hơn.`);
      }
      run = { start: i, count: 0, width, height, cols, rows, rotated };
      runs.push(run);
    }
    run.count++;
  }

  let printed = 0, sheetIndex = 0;
  for (const { start, count, width, height, cols, rows, rotated } of runs) {
    const perSheet = cols * rows;
    const numSheets = computeMultiPartCutStackSheetCount(count, perSheet, repeatParts);
    // Use a common cutting grid even when the last stack is incomplete.
    const w = rotated ? height : width, h = rotated ? width : height;
    const slots = Math.ceil(count * repeatParts / numSheets);
    const usedCols = Math.min(cols, slots), usedRows = Math.ceil(slots / usedCols);
    const left = (sheetWpt - usedCols * w - (usedCols - 1) * gap) / 2;
    const bottom = (sheetHpt - usedRows * h - (usedRows - 1) * gap) / 2;
    const length = count * repeatParts;
    for (let s = 0; s < numSheets; s++) {
      if (proof && sheetIndex++ !== proof.index) continue;
      if (proof) Object.assign(proof,{cols:usedCols,rows:usedRows,angle:rotated?90:0});
      if (!proof && sheetsPerBook > 0 && s % sheetsPerBook === 0) {
        const sheetEnd = Math.min(numSheets, s + sheetsPerBook);
        const lastStack = Math.floor((length - 1 - s) / numSheets);
        const lastIndex = Math.min(length - 1, lastStack * numSheets + sheetEnd - 1);
        if (writer) ({ outDoc, font } = await writer.nextPage());
        drawBookSlipSheetOnPdfDoc(outDoc, font, {
          pageWpt: sheetWpt, pageHpt: sheetHpt,
          bookIndex: Math.floor(s / sheetsPerBook) + 1,
          totalBooks: Math.ceil(numSheets / sheetsPerBook),
          sheetStart: s + 1, sheetEnd, totalSheets: numSheets,
          rangeStartText: describe(entries[start + s]),
          rangeEndText: describe(entries[start + lastIndex]),
          repeatParts, perSheet, orderCode,
        });
      }
      if (writer) ({ outDoc, font } = await writer.nextPage());
      const page = outDoc.addPage([sheetWpt, sheetHpt]);
      if (marks) drawStackMarks(page,left,bottom,usedCols,usedRows,w,h,gap);
      for (let slot = 0; slot < slots; slot++) {
        const offset = slot * numSheets + s;
        if (offset >= length) break;
        const entry = entries[start + offset];
        const { embedded } = await getTemplate(entry.item);
        const x = left + (slot % usedCols) * (w + gap);
        const y = bottom + (usedRows - 1 - Math.floor(slot / usedCols)) * (h + gap);
        // Rotate the entire item including barcode, numbering and perforation.
        if (rotated) page.pushOperators(pushGraphicsState(), concatTransformationMatrix(0,-1,1,0,x,y+h));
        const origin = rotated ? {x:0,y:0} : {x,y};
        if (embedded) page.drawPage(embedded, origin);
        drawOverlay(page, entry, width, height, origin.x, origin.y, {x,y,w,h});
        if (rotated) page.pushOperators(popGraphicsState());
        printed++;
        if (printed % 100 === 0) {
          onProgress?.(`Đang bình Cut & Stack… ${printed}/${entries.length} bản`);
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      }
    }
  }
  if (proof) {
    if (!printed) throw new RangeError('Không có tờ này để xem trước.');
    Object.assign(proof,{total:sheetIndex, printed});
    return;
  }
  if (printed !== entries.length) throw new Error(`Chỉ bình được ${printed}/${entries.length} bản.`);
}

// @pure-vdp-ncr-helpers-end

export default function PrepressToolsStudio({
  activeTool = 'numbering',
  initialFile,
  sharedCacheRef = null,
  onSharedFileChange,
  onSendToImpose,
  imposeSummary,
  imposeSheetDim,
  imposeLayoutContext = null,
  settingsCollapsed = false,
  onToggleSettings,
  isFocusMode = false,
  onToggleFocusMode,
}) {
  const [sourceFile, setSourceFile] = useState(null);
  const [pdfBytes, setPdfBytes] = useState(null);
  const [pageInfo, setPageInfo] = useState(null); // { widthMm, heightMm, dataUrl, numPages, pages: [{ widthMm, heightMm, dataUrl }] }
  const [loading, setLoading] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [error, setError] = useState(null);
  const [stackMarks, setStackMarks] = useState(true);
  const [sheetProof, setSheetProof] = useState(null);
  const [zoom, setZoom] = useState(1.0);
  const [customFontsVersion, setCustomFontsVersion] = useState(0);
  const [pureBlackCmyk, setPureBlackCmyk] = useState(true);

  // 1. Multi-batch Numbering state (supports multiple template pages + static unnumbered batches)
  const [numBatches, setNumBatches] = useState([
    {
      id: 'batch-1',
      label: 'Lô 1',
      mode: 'numbering', // 'numbering' | 'static'
      pageIndex: 0,
      prefix: 'No. ',
      suffix: '',
      start: 1,
      end: 100,
      pad: 5,
      step: 1,
      staticCount: 6,
      xMm: 15,
      yMm: 12,
      fontPt: 14,
      align: 'left', // 'left' | 'center' | 'right'
      maxWidthMm: 0, // 0 = không giới hạn (auto-fit khi > 0)
      color: '#dc2626',
      rotate: 0,
    },
  ]);
  const [activeNumBatchId, setActiveNumBatchId] = useState('batch-1');
  const [numPreviewSampleMode, setNumPreviewSampleMode] = useState('first'); // 'first' | 'widest' | 'last'
  const [numFontKey, setNumFontKey] = useState(DEFAULT_PDF_FONT_KEY);
  const [numCutAndStack, setNumCutAndStack] = useState(false);
  const [numSheetKey, setNumSheetKey] = useState('D330x480');
  const [numGutterMm, setNumGutterMm] = useState(2);
  const [numBarcodeSymbology, setNumBarcodeSymbology] = useState('none'); // 'none' | 'code128' | 'ean13' | 'code39'
  const [numBarWidthMm, setNumBarWidthMm] = useState(36);
  const [numBarHeightMm, setNumBarHeightMm] = useState(12);
  const [numBarShowText, setNumBarShowText] = useState(true);
  // Dual ticket numbering (stub + body) & dashed perforation line
  const [numSecondEnabled, setNumSecondEnabled] = useState(false);
  const [numSecondXmm, setNumSecondXmm] = useState(55);
  const [numSecondYmm, setNumSecondYmm] = useState(12);
  const [numSecondFontPt, setNumSecondFontPt] = useState(12);
  const [numPlaceTarget, setNumPlaceTarget] = useState('first'); // 'first' | 'second'
  const [numPerfEnabled, setNumPerfEnabled] = useState(false);
  const [numPerfAxis, setNumPerfAxis] = useState('vertical'); // 'vertical' | 'horizontal'
  const [numPerfPosMm, setNumPerfPosMm] = useState(42);
  // Multi-part carbonless forms (NCR) & book slip sheets + chunked RIP export
  const [numRepeatParts, setNumRepeatParts] = useState(1);
  const [numSheetsPerBook, setNumSheetsPerBook] = useState(0);
  const [numOrderCode, setNumOrderCode] = useState('');
  const [exportChunkSizePages, setExportChunkSizePages] = useState(0); // 0 | 200 | 500

  // 2. VDP state (multi-template page mapping for Race BIB / Multi-design)
  const [vdpRawText, setVdpRawText] = useState(SAMPLE_CSV);
  const [vdpImportedData, setVdpImportedData] = useState(null); // { fileName, headers, rows } | null
  const [vdpPreviewRow, setVdpPreviewRow] = useState(0);
  const [normalFont, setNormalFont] = useState(DEFAULT_PDF_FONT_KEY);
  const [vdpDefaultPageIndex, setVdpDefaultPageIndex] = useState(0);
  const [vdpPageColumn, setVdpPageColumn] = useState('');
  const [vdpPageMap, setVdpPageMap] = useState({});
  const [vdpCutAndStack, setVdpCutAndStack] = useState(false);
  const [vdpSheetKey, setVdpSheetKey] = useState('D330x480');
  const [vdpGutterMm, setVdpGutterMm] = useState(2);
  const [vdpRepeatParts, setVdpRepeatParts] = useState(1);
  const [ranges, setRanges] = useState(null);
  const [useList, setUseList] = useState(false);
  const [listName,setListName] = useState('');
  const [rangeIndex, setRangeIndex] = useState(0);
  const savedRanges = useRef(null);
  const [normalFields, setNormalFields] = useState([
    { id: 'f1', type: 'text', col: 'HoTen', template: '', xMm: 14, yMm: 18, fontSizePt: 13, align: 'left', maxWidthMm: 0, color: '#17212F', qrSizeMm: 18 },
    { id: 'f2', type: 'text', col: 'MaThe', template: '', xMm: 14, yMm: 28, fontSizePt: 10, align: 'left', maxWidthMm: 0, color: '#087F5B', qrSizeMm: 18 },
    { id: 'f3', type: 'qr', col: 'LinkQR', template: '', xMm: 78, yMm: 14, fontSizePt: 11, align: 'left', maxWidthMm: 0, color: '#17212F', qrSizeMm: 18 },
  ]);
  const [activeVdpFieldId, setActiveVdpFieldId] = useState('f1');
  const initialVdpFields = useRef(normalFields);
  const selectedPage = ranges?.[rangeIndex]?.page ?? 0;
  const layout = useVdpLayouts(pdfBytes, selectedPage, initialVdpFields.current[0], setError);
  const {reference,face} = layout.current;
  const [vdpFields,setVdpFields] = ranges ? [layout.current.fields,layout.setFields] : [normalFields,setNormalFields];
  const vdpFontKey = ranges ? layout.current.fontKey : normalFont;
  const setVdpFontKey = ranges ? layout.selectFont : setNormalFont;
  useEffect(() => {
    setRanges(null);
    savedRanges.current = null;
    setRangeIndex(0);
    setVdpPreviewRow(0);
  }, [pdfBytes]);

  // 3. Preflight report state (persisted in sharedCacheRef to detect layout staleness across studio switches)
  const [preflightReport, setPreflightReport] = useState(
    () => sharedCacheRef?.current?.lastPreflightReport || null
  );
  const [preflightScanTick, setPreflightScanTick] = useState(0);
  const preflightStaleness = useMemo(
    () => evaluatePreflightStaleness(preflightReport, imposeLayoutContext),
    [preflightReport, imposeLayoutContext]
  );
  const panViewport = useDragPan();

  // 4. Print Quote state (persisted in sharedCacheRef so entered unit prices survive re-imposition)
  const savedQuote = sharedCacheRef?.current?.quoteRates || {};
  const [quoteQty, setQuoteQty] = useState(() => savedQuote.quoteQty ?? 1000);
  const [paperCostPerSheet, setPaperCostPerSheet] = useState(() => savedQuote.paperCostPerSheet ?? 1800);
  const [printCostPerSide, setPrintCostPerSide] = useState(() => savedQuote.printCostPerSide ?? 1200);
  const [laminationType, setLaminationType] = useState(() => savedQuote.laminationType ?? 'matte'); // 'none' | 'matte' | 'gloss'
  const [lamCostPerSheet, setLamCostPerSheet] = useState(() => savedQuote.lamCostPerSheet ?? 600);
  const [finishingCost, setFinishingCost] = useState(() => savedQuote.finishingCost ?? 80000);
  const [wastePct, setWastePct] = useState(() => savedQuote.wastePct ?? 5);
  const [profitPct, setProfitPct] = useState(() => savedQuote.profitPct ?? 30);
  const [duplexSides, setDuplexSides] = useState(() => savedQuote.duplexSides ?? 2);
  const [copiedQuote, setCopiedQuote] = useState(false);

  useEffect(() => {
    if (!sharedCacheRef?.current) return;
    sharedCacheRef.current.quoteRates = {
      quoteQty,
      paperCostPerSheet,
      printCostPerSide,
      laminationType,
      lamCostPerSheet,
      finishingCost,
      wastePct,
      profitPct,
      duplexSides,
    };
  }, [sharedCacheRef, quoteQty, paperCostPerSheet, printCostPerSide, laminationType, lamCostPerSheet, finishingCost, wastePct, profitPct, duplexSides]);

  const canvasPreviewRef = useRef(null);
  const pdfjsDocRef = useRef(null);
  const dragSuppressClickRef = useRef(false);

  const availableFonts = useMemo(() => getAllPdfFonts(), [customFontsVersion]);
  const numFontMeta = useMemo(() => getPdfFontMeta(numFontKey), [numFontKey, customFontsVersion]);
  const vdpFontMeta = useMemo(() => getPdfFontMeta(vdpFontKey), [vdpFontKey, customFontsVersion]);

  const activeNumBatch = useMemo(
    () => numBatches.find((b) => b.id === activeNumBatchId) || numBatches[0],
    [numBatches, activeNumBatchId]
  );

  const updateActiveNumBatch = (patch) => {
    const targetId = activeNumBatch?.id;
    if (!targetId) return;
    setNumBatches((prev) => prev.map((b) => (b.id === targetId ? { ...b, ...patch } : b)));
  };

  const syncPositionToAllNumberingBatches = () => {
    if (!activeNumBatch) return;
    const { xMm, yMm, fontPt, align, maxWidthMm, color, rotate } = activeNumBatch;
    setNumBatches((prev) =>
      prev.map((b) =>
        b.mode === 'numbering'
          ? { ...b, xMm, yMm, fontPt, align, maxWidthMm, color, rotate }
          : b
      )
    );
  };

  const handleAddNumBatch = (mode = 'numbering') => {
    const nextIdx = numBatches.length + 1;
    const totalPages = pageInfo?.numPages || 1;
    const base = activeNumBatch || numBatches[0];
    const nextPageIdx =
      mode === 'numbering' && totalPages > 1
        ? Math.min(totalPages - 1, (base?.pageIndex ?? 0) + 1)
        : (base?.pageIndex ?? 0);
    const id = `batch-${Date.now()}-${nextIdx}`;
    const newBatch = {
      id,
      label: mode === 'static' ? `Không số #${nextIdx}` : `Lô ${nextIdx}`,
      mode,
      pageIndex: nextPageIdx,
      prefix: base?.prefix ?? '',
      suffix: base?.suffix ?? '',
      start: 1,
      end: 100,
      pad: base?.pad ?? 3,
      step: base?.step ?? 1,
      staticCount: 6,
      xMm: base?.xMm ?? 15,
      yMm: base?.yMm ?? 12,
      fontPt: base?.fontPt ?? 14,
      align: base?.align ?? 'left',
      maxWidthMm: base?.maxWidthMm ?? 0,
      color: base?.color ?? '#17212F',
      rotate: base?.rotate ?? 0,
    };
    setNumBatches((prev) => [...prev, newBatch]);
    setActiveNumBatchId(id);
  };

  const handleCustomFontUpload = async (file, target = 'numbering') => {
    if (!file) return;
    setError(null);
    try {
      const buf = await file.arrayBuffer();
      const meta = await registerCustomPdfFont({ name: file.name, bytes: new Uint8Array(buf) });
      setCustomFontsVersion((v) => v + 1);
      if (target === 'vdp') {
        await setVdpFontKey(meta.key);
      } else {
        setNumFontKey(meta.key);
      }
    } catch (e) {
      setError(e?.message || 'Không thể nạp font .TTF / .OTF này.');
    }
  };

  const sourceTable = useMemo(
    () => (vdpImportedData ? { headers: vdpImportedData.headers, rows: vdpImportedData.rows } : parseTabularData(vdpRawText)),
    [vdpImportedData, vdpRawText]
  );

  const pairs = useMemo(() => activeTool === 'vdp' ? detectBlankPairs(pageInfo?.pages.slice(0,24) || []) : [], [pageInfo, activeTool]);
  const rangePlan = useMemo(() => ranges && planRanges(ranges, pageInfo?.numPages, useList ? sourceTable : null),
    [ranges, pageInfo, useList, sourceTable]);
  const parsedVdp = ranges ? {headers: ['STT'], rows: rangePlan.rows} : sourceTable;
  const summary = useMemo(()=>ranges && summarizeRanges(rangePlan, pageInfo, vdpCutAndStack ? PAPER_SIZES[vdpSheetKey] : null,
    vdpGutterMm, vdpRepeatParts, numSheetsPerBook),[ranges,rangePlan,pageInfo,vdpCutAndStack,vdpSheetKey,vdpGutterMm,vdpRepeatParts,numSheetsPerBook]);
  const unsafePage = ranges?.find(r=>pairs.some(([,sample])=>sample===r.page));
  const rangeError = ranges && (layout.measuring ? 'Đang căn số theo mẫu…' : unsafePage ?
    'Trang '+(unsafePage.page+1)+' đã có số. Chọn phôi trống để tránh in chồng.' : rangePlan.error || summary.error);
  const previewRange = index => {
    setRangeIndex(Math.max(0,rangePlan.offsets.findLastIndex(offset=>offset<=index)));
    setVdpPreviewRow(index);
    setActiveVdpFieldId('serial');
  };
  const changeRanges = (next,index=0) => {
    layout.setCompare(false);
    if (!next) {
      savedRanges.current={ranges,rangeIndex,row:vdpPreviewRow};
      setRanges(null);
      setVdpPreviewRow(0);
      setActiveVdpFieldId(normalFields[0]?.id);
      return;
    }
    const i=Math.min(index,next.length-1);
    setRanges(next);
    setRangeIndex(i);
    setVdpPreviewRow(next.slice(0,i).reduce((n,r)=>n+Math.max(0,Number(r.to)-Number(r.from)+1),0));
    setActiveVdpFieldId('serial');
  };
  const startRanges = () => {
    const saved = savedRanges.current;
    if (saved) {
      setRanges(saved.ranges);
      setRangeIndex(saved.rangeIndex);
      setVdpPreviewRow(saved.row);
      setActiveVdpFieldId('serial');
      return;
    }
    const pages = pairs.length ? pairs.map(([p]) => p).sort((a,b) => a-b) : [0];
    const key = sourceTable.headers.find(h => /^stt$/i.test(h)) ?? sourceTable.headers[0];
    const list = sourceTable.rows.map(row => String(row[key]).trim());
    const numeric = list.length > 0 && list.every(n => /^\d+$/.test(n));
    setUseList(numeric);
    if (numeric) list.sort((a,b) => Number(a)-Number(b));
    setRanges(pages.map(page => ({page, from: numeric ? list[0] : '001', to: numeric ? list.at(-1) : '100'})));
    setRangeIndex(0);
    setActiveVdpFieldId('serial');
    setVdpPreviewRow(0);
    layout.measure(pdfjsDocRef.current,pageInfo.pages,pairs);
    setVdpCutAndStack(true);
  };
  const applyReference = async file => {
    setLoading(true);
    setError(null);
    try {
      const { reference: nextReference, ...style } = await readNumberReference(file, pdfjsLib, pageInfo.pages[selectedPage] || pageInfo);
      layout.setReference(nextReference,{...style,stretch:1,align:'left',maxWidthMm:0});
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };
  const vdpUniquePageValues = useMemo(() => {
    if (!vdpPageColumn || !parsedVdp.rows.length) return [];
    const seen = new Set();
    const vals = [];
    for (const row of parsedVdp.rows) {
      const v = String(row?.[vdpPageColumn] ?? '').trim();
      if (!v || seen.has(v)) continue;
      seen.add(v);
      vals.push(v);
      if (vals.length >= 16) break;
    }
    return vals;
  }, [vdpPageColumn, parsedVdp.rows]);

  const totalNumBatchCount = useMemo(() => {
    let total = 0;
    for (const b of numBatches) {
      if (b.mode === 'static') {
        total += Math.max(0, parseInt(b.staticCount, 10) || 0);
      } else {
        const s = Number(b.start);
        const e = Number(b.end);
        const st = Math.max(1, parseInt(b.step, 10) || 1);
        total += Math.max(0, Math.floor((e - s) / st) + 1);
      }
    }
    return total;
  }, [numBatches]);

  const resolveVdpFieldValue = (field, row, rowIndex) => {
    const tpl = String(field.template || '').trim();
    if (tpl) {
      return renderVdpTemplate(tpl, row, rowIndex, { start: 1, step: 1, pad: 0 });
    }
    if (field.col && row && Object.hasOwn(row, field.col)) return String(row[field.col] ?? '');
    return field.col ? renderVdpTemplate(`{{${field.col}}}`, row, rowIndex) : '';
  };

  const handleVdpDataFileUpload = async (file) => {
    if (!file) return;
    setError(null);
    try {
      if (file.size > 32 * 1024 * 1024) {
        setError('File dữ liệu vượt 32 MB. Hãy chia nhỏ danh sách để nhập.');
        return;
      }
      const isExcel =
        /\.xlsx$/i.test(file.name) ||
        file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      const rawText = isExcel ? '' : decodeTabularText(new Uint8Array(await file.arrayBuffer()));
      const parsed = isExcel ? await parseExcelFile(file) : parseTabularData(rawText);
      if (!parsed.headers.length || !parsed.rows.length) {
        setError('Tệp cần có tiêu đề cột và ít nhất một dòng dữ liệu.');
        return;
      }
      setListName(file.name);
      setVdpImportedData(isExcel ? { fileName: file.name, ...parsed } : null);
      if (!isExcel) setVdpRawText(rawText);
      if (ranges) {
        setUseList(true);
        return;
      }
      setVdpPreviewRow(0);
      if (vdpFields === initialVdpFields.current && parsed.headers.length === 1) {
        setVdpFields([{ ...vdpFields[0], col: parsed.headers[0] }]);
        setActiveVdpFieldId(vdpFields[0].id);
      } else if (isExcel) {
        setVdpFields(prev => prev.map((field, i) => parsed.headers.includes(field.col)
          ? field
          : { ...field, col: parsed.headers[Math.min(i, parsed.headers.length - 1)] }));
      }
    } catch {
      setError('Không thể đọc file dữ liệu VDP (.xlsx / .csv).');
    }
  };

  // Inject @font-face declarations for bundled Vietnamese TTF fonts so live preview matches exported PDF (WYSIWYG)
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const styleId = 'printkit-pdf-fonts-css';
    if (!document.getElementById(styleId)) {
      const styleEl = document.createElement('style');
      styleEl.id = styleId;
      styleEl.textContent = buildPdfFontFaceCss();
      document.head.appendChild(styleEl);
    }
  }, []);

  const renderPdfPagePreview = async (pdf, pageNum, maxDimPx = 850) => {
    const pg = await pdf.getPage(pageNum);
    const vp1 = pg.getViewport({ scale: 1.0 });
    const wMm = Math.round((vp1.width / MM_TO_PT) * 10) / 10;
    const hMm = Math.round((vp1.height / MM_TO_PT) * 10) / 10;
    const scale = Math.min(2.0, maxDimPx / Math.max(1, vp1.width, vp1.height));
    const vp = pg.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width);
    c.height = Math.round(vp.height);
    await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    return {
      widthMm: wMm,
      heightMm: hMm,
      ink: pageNum <= 24 ? sampleInk(c) : null,
      exactWidth: vp1.width / MM_TO_PT, exactHeight: vp1.height / MM_TO_PT,
      dataUrl: c.toDataURL('image/jpeg', 0.9),
    };
  };

  const handleUpload = async (file, notifyParent = true) => {
    if (!file) return;
    setLoading(true);
    setError(null);
    setSourceFile(file);
    if (notifyParent && onSharedFileChange) onSharedFileChange(file);
    try {
      const bytes = await getCachedFileBytes(file);
      setPdfBytes(bytes);
      const isLocal = window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost';
      const pdf = await pdfjsLib.getDocument({
        data: bytes.slice(),
        cMapUrl: isLocal ? '/cmaps/' : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/cmaps/',
        cMapPacked: true,
        standardFontDataUrl: isLocal
          ? '/standard_fonts/'
          : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/standard_fonts/',
      }).promise;
      pdfjsDocRef.current = pdf;

      const pages = [];
      const upfrontCount = Math.min(pdf.numPages, 24);
      for (let p = 1; p <= upfrontCount; p++) {
        pages.push(await renderPdfPagePreview(pdf, p, p === 1 ? 900 : 760));
      }
      const p1Meta = pages[0];
      const nextPageInfo = {
        widthMm: p1Meta.widthMm,
        heightMm: p1Meta.heightMm,
        dataUrl: p1Meta.dataUrl,
        numPages: pdf.numPages,
        pages,
      };
      setPageInfo(nextPageInfo);
      if (sharedCacheRef?.current) {
        sharedCacheRef.current.lastFile = file;
        sharedCacheRef.current.prepressToolsCache = {
          file,
          pdfBytes: bytes,
          pageInfo: nextPageInfo,
        };
      }
      setNumBatches((prev) =>
        prev.map((b, idx) =>
          idx === 0
            ? {
                ...b,
                pageIndex: Math.min(b.pageIndex || 0, Math.max(0, pdf.numPages - 1)),
                xMm: Math.max(4, Math.round(p1Meta.widthMm * 0.65)),
                yMm: Math.max(6, Math.round(p1Meta.heightMm * 0.2)),
              }
            : { ...b, pageIndex: Math.min(b.pageIndex || 0, Math.max(0, pdf.numPages - 1)) }
        )
      );
      setVdpDefaultPageIndex((prev) => Math.min(prev, Math.max(0, pdf.numPages - 1)));
    } catch (e) {
      setError('Không thể đọc file PDF này.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const targetFile = initialFile || sharedCacheRef?.current?.lastFile || null;
    if (targetFile && targetFile !== sourceFile) {
      const cached = sharedCacheRef?.current?.prepressToolsCache;
      if (cached && cached.file === targetFile && cached.pdfBytes && cached.pageInfo) {
        setSourceFile(targetFile);
        pdfjsDocRef.current = null;
        setPdfBytes(cached.pdfBytes);
        setPageInfo(cached.pageInfo);
      } else {
        handleUpload(targetFile, false);
      }
    }
  }, [initialFile]); // eslint-disable-line react-hooks/exhaustive-deps

  // Run Preflight automatically when entering Preflight tool with a PDF loaded or when manually re-triggered
  useEffect(() => {
    if (activeTool !== 'preflight' || !pdfBytes) return;
    let cancelled = false;
    let completed = false;
    const scanSignature = imposeLayoutContext?.signature || '';
    const scanLayoutLabel = imposeLayoutContext?.label || '';
    const runScan = async () => {
      setLoading(true);
      setProgressText('Đang kiểm tra Preflight từng trang...');
      try {
        const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
        const pages = doc.getPages();
        const isLocal = window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost';
        const pdf = await pdfjsLib.getDocument({
          data: pdfBytes.slice(),
          cMapUrl: isLocal ? '/cmaps/' : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/cmaps/',
          cMapPacked: true,
        }).promise;

        const pageResults = [];
        const baseW = pages[0]?.getMediaBox().width || 0;
        const baseH = pages[0]?.getMediaBox().height || 0;
        let hasRgb = false;
        let hasCmyk = false;
        let missingTrimCount = 0;
        let sizeMismatchCount = 0;
        let lowEdgeSafeCount = 0;

        for (let i = 0; i < pages.length; i++) {
          if (cancelled) return;
          const p = pages[i];
          const mb = p.getMediaBox();
          let hasTrim = false;
          try {
            const tb = p.getTrimBox();
            if (tb && (Math.abs(tb.width - mb.width) > 0.5 || Math.abs(tb.height - mb.height) > 0.5)) {
              hasTrim = true;
            }
          } catch {
            // ignore
          }
          if (!hasTrim) missingTrimCount++;
          if (Math.abs(mb.width - baseW) > 1.5 || Math.abs(mb.height - baseH) > 1.5) {
            sizeMismatchCount++;
          }

          // Inspect raw stream operators for RGB vs CMYK color operators
          let pageColorSpace = 'CMYK / Chuẩn';
          try {
            const rawBytes = p.node?.Contents?.()?.asUint8Array?.();
            if (rawBytes) {
              const txt = new TextDecoder('latin1').decode(rawBytes.slice(0, 60000));
              if (/\s(rg|RG)\b/.test(txt)) {
                hasRgb = true;
                pageColorSpace = 'Có RGB (cần chuyển CMYK)';
              } else if (/\s(k|K)\b/.test(txt)) {
                hasCmyk = true;
              }
            }
          } catch {
            // ignore stream parse
          }

          // Check ink near edge (< 2.5mm) via rasterized sample
          let edgeRisk = false;
          try {
            const jp = await pdf.getPage(i + 1);
            const vp = jp.getViewport({ scale: 0.75 });
            const c = document.createElement('canvas');
            c.width = Math.max(20, Math.round(vp.width));
            c.height = Math.max(20, Math.round(vp.height));
            await jp.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
            const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
            const wMm = mb.width / MM_TO_PT;
            const px25 = Math.max(2, Math.round((2.5 / Math.max(1, wMm)) * c.width));
            let darkBorderHits = 0;
            for (let x = 0; x < c.width; x += 3) {
              const idxTop = (px25 * c.width + x) * 4;
              if (d[idxTop] < 210 || d[idxTop + 1] < 210 || d[idxTop + 2] < 210) darkBorderHits++;
            }
            if (darkBorderHits > c.width * 0.08 && !hasTrim) {
              edgeRisk = true;
              lowEdgeSafeCount++;
            }
          } catch {
            // ignore
          }

          pageResults.push({
            pageNum: i + 1,
            wMm: Math.round((mb.width / MM_TO_PT) * 10) / 10,
            hMm: Math.round((mb.height / MM_TO_PT) * 10) / 10,
            hasTrim,
            colorSpace: pageColorSpace,
            edgeRisk,
          });
        }

        if (!cancelled) {
          completed = true;
          const nextReport = {
            status: 'complete',
            layoutSignature: scanSignature,
            layoutLabel: scanLayoutLabel,
            checkedAt: Date.now(),
            totalPages: pages.length,
            hasRgb,
            hasCmyk,
            missingTrimCount,
            sizeMismatchCount,
            lowEdgeSafeCount,
            pageResults,
          };
          setPreflightReport(nextReport);
          if (sharedCacheRef?.current) {
            sharedCacheRef.current.lastPreflightReport = nextReport;
          }
        }
      } catch (e) {
        if (!cancelled) {
          const errReport = {
            status: 'error',
            errorMessage: e?.message || 'Không thể đọc tệp PDF',
            layoutSignature: scanSignature,
            layoutLabel: scanLayoutLabel,
            checkedAt: Date.now(),
            totalPages: pageInfo?.numPages || 0,
            hasRgb: false,
            hasCmyk: false,
            missingTrimCount: 0,
            sizeMismatchCount: 0,
            lowEdgeSafeCount: 0,
            pageResults: [],
          };
          setPreflightReport(errReport);
          if (sharedCacheRef?.current) {
            sharedCacheRef.current.lastPreflightReport = errReport;
          }
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
          setProgressText('');
        }
      }
    };
    runScan();
    return () => {
      cancelled = true;
      if (!completed && sharedCacheRef?.current) {
        sharedCacheRef.current.lastPreflightReport = {
          ...(sharedCacheRef.current.lastPreflightReport || {}),
          status: 'cancelled',
          incomplete: true,
        };
      }
    };
  }, [activeTool, pdfBytes, preflightScanTick]);

  const formatBatchPreviewText = (batch, sampleMode = 'first') => {
    if (!batch || batch.mode === 'static') return '';
    const start = Number(batch.start);
    const step = Math.max(1, Number(batch.step) || 1);
    const end = start + Math.floor(Math.max(0, batch.end - start) / step) * step;
    const pad = Math.max(1, parseInt(batch.pad, 10) || 1);
    const prefix = batch.prefix || '';
    const suffix = batch.suffix || '';
    if (sampleMode === 'widest') {
      return buildWidestNumberSample({ prefix, suffix, start, end, pad });
    }
    const targetVal = sampleMode === 'last' ? end : start;
    return formatSequentialNumber(targetVal, { prefix, suffix, pad });
  };

  // Helper to draw crisp vector 1D barcode onto a pdf-lib page (top-left anchored at xPt, yTopPt)
  const drawBarcodeOnPdfPage = (pg, value, symbology, xPt, yTopPt, widthMm, heightMm, colorHex, showText, font) => {
    const bc = encodeBarcode1D(value, symbology);
    const wPt = Math.max(12, Number(widthMm) || 36) * MM_TO_PT;
    const hPt = Math.max(5, Number(heightMm) || 12) * MM_TO_PT;
    const textHpt = showText ? Math.max(6, Math.min(9.5, hPt * 0.28)) : 0;
    const barsHpt = Math.max(4, hPt - (showText ? textHpt + 2 : 0));
    const qzPt = Math.min(wPt * 0.08, 2.5 * MM_TO_PT);
    const innerW = Math.max(4, wPt - qzPt * 2);
    const modW = innerW / Math.max(1, bc.totalCols);
    const barColor = hexToPdfColor(colorHex || '#000000', { pureBlackCmyk });

    // White quiet-zone backing for reliable scanning
    pg.drawRectangle({
      x: xPt,
      y: yTopPt - hPt,
      width: wPt,
      height: hPt,
      color: rgb(1, 1, 1),
    });

    for (const [startCol, runCols] of bc.runs) {
      pg.drawRectangle({
        x: xPt + qzPt + startCol * modW,
        y: yTopPt - barsHpt,
        width: runCols * modW,
        height: barsHpt,
        color: barColor,
      });
    }

    if (showText && font) {
      const label = normalizeVietnamesePdfText(bc.text);
      const txtW = font.widthOfTextAtSize(label, textHpt);
      pg.drawText(label, {
        x: xPt + Math.max(qzPt, (wPt - txtW) / 2),
        y: yTopPt - hPt + 1.5,
        size: textHpt,
        font,
        color: barColor,
      });
    }
  };

  const triggerSequentialChunkDownloads = async (chunks,feature) => {
    if(desktop)return saveBatch(chunks,feature);
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      if (chunks.length > 1) {
        setProgressText(`Đang tải phần ${chunk.partIndex}/${chunk.totalParts}: ${chunk.fileName}...`);
      }
      const blob = new Blob([chunk.bytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = chunk.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      if (i + 1 < chunks.length) {
        await new Promise((resolve) => setTimeout(resolve, 120));
      }
    }
  };

  const drawAlignedTextTopAnchored = (
    pg,
    font,
    rawText,
    { originY = 0, itemHpt = 0, xPt, yFromTopPt, fontSizePt, maxWidthMm = 0, align = 'left', colorHex = '#000000', rotateDeg = 0, digitFace, stretch = 1 }
  ) => {
    const txt = normalizeVietnamesePdfText(rawText);
    if (!txt) return;
    const maxWpt = Number(maxWidthMm) > 0 ? Number(maxWidthMm) * MM_TO_PT / stretch : 0;
    const fittedSize = fitTextSizeToMaxWidth(
      txt,
      (s, sz) => font.widthOfTextAtSize(s, sz),
      Math.max(4, Number(fontSizePt) || 12),
      maxWpt
    );
    const textW = font.widthOfTextAtSize(txt, fittedSize)*stretch;
    // pdf-lib subtracts unscaled descender units for non-1000 UPM fonts.
    const capH = digitFace ? fittedSize * digitFace.ascent / digitFace.unitsPerEm : typeof font.heightAtSize === 'function'
      ? font.heightAtSize(fittedSize, { descender: false })
      : fittedSize * 0.72;
    const drawX = computeAlignedTextX(xPt, textW, align);
    const drawY = computePdfBaselineYFromTop(originY, itemHpt, yFromTopPt, capH);
    if (stretch !== 1) pg.pushOperators(pushGraphicsState(),concatTransformationMatrix(stretch,0,0,1,drawX*(1-stretch),0));
    pg.drawText(txt, {
      x: drawX,
      y: drawY,
      size: fittedSize,
      font,
      color: hexToPdfColor(colorHex, { pureBlackCmyk }),
      rotate: degrees(Number(rotateDeg) || 0),
    });
    if (stretch !== 1) pg.pushOperators(popGraphicsState());
  };

  // Render one production sheet through the same PDF writer, without saving or billing.
  const showProof = async (writer, proof) => {
    const task = pdfjsLib.getDocument({data:await writer.doc.save({addDefaultPage:false})});
    try {
      const pdf = await task.promise;
      const pg = await pdf.getPage(1);
      const viewport = pg.getViewport({scale:1.6});
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await pg.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
      setSheetProof({...proof, image:canvas.toDataURL('image/png')});
    } finally {
      await task.destroy();
    }
  };

  // Export Numbering PDF (Multi-batch + Multi-template page + Static copies + Cut & Stack + Split-batch + Send-to-Impose)
  const handleExportNumbering = async (exportModeArg = 'merged', proof = null) => {
    if (!pdfBytes || !pageInfo) return;
    const exportMode =
      exportModeArg === true ? 'impose' : exportModeArg === false ? 'merged' : String(exportModeArg || 'merged');
    const sendToImpose = exportMode === 'impose';
    const splitByBatch = exportMode === 'split-batch';

    setError(null);
    setLoading(true);
    setProgressText('Đang tạo các trang đánh số nhảy...');
    try {
      const srcDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
      const srcPages = srcDoc.getPages();
      const repeatParts = Math.min(5, Math.max(1, parseInt(numRepeatParts, 10) || 1));
      const sheetsPerBook = !sendToImpose && !splitByBatch ? Math.max(0, parseInt(numSheetsPerBook, 10) || 0) : 0;
      const base = (sourceFile?.name || 'Numbering').replace(/\.pdf$/i, '');

      const drawBatchRecordOverlay = (targetPage, font, rec, itemWpt, itemHpt, originX, originY) => {
        if (numPerfEnabled) {
          drawTicketPerforationOnPdfPage(targetPage, {
            originX,
            originY,
            itemWpt,
            itemHpt,
            axis: numPerfAxis,
            posMm: numPerfPosMm,
          });
        }
        if (rec.mode === 'static' || !rec.formattedText) return;

        const b = rec.batch;
        const xPt = originX + (Number(b.xMm) || 0) * MM_TO_PT;
        const yFromTopPt = (Number(b.yMm) || 0) * MM_TO_PT;
        const yTopPt = originY + itemHpt - yFromTopPt;

        if (numBarcodeSymbology !== 'none') {
          drawBarcodeOnPdfPage(
            targetPage,
            rec.formattedText,
            numBarcodeSymbology,
            xPt,
            yTopPt,
            numBarWidthMm,
            numBarHeightMm,
            b.color,
            numBarShowText,
            font
          );
        } else {
          drawAlignedTextTopAnchored(targetPage, font, rec.formattedText, {
            originY,
            itemHpt,
            xPt,
            yFromTopPt,
            fontSizePt: b.fontPt,
            maxWidthMm: b.maxWidthMm,
            align: b.align || 'left',
            colorHex: b.color || '#000000',
            rotateDeg: b.rotate || 0,
          });
        }

        if (numSecondEnabled) {
          drawAlignedTextTopAnchored(targetPage, font, rec.formattedText, {
            originY,
            itemHpt,
            xPt: originX + (Number(numSecondXmm) || 0) * MM_TO_PT,
            yFromTopPt: (Number(numSecondYmm) || 0) * MM_TO_PT,
            fontSizePt: Math.max(5, Number(numSecondFontPt) || 12),
            maxWidthMm: 0,
            align: b.align || 'left',
            colorHex: b.color || '#000000',
            rotateDeg: b.rotate || 0,
          });
        }
      };

      const buildPdfForBatches = async (batchesList, allowCutAndStack) => {
        const writer = await createRipWriter(sendToImpose || splitByBatch ? 0 : exportChunkSizePages, async outDoc => ({
          font: await embedVietnameseFont(outDoc, numFontKey),
          load: createTemplateLoader(outDoc, srcPages),
        }), setProgressText);
        const getEmbeddedForPage = index => writer.context.load(index);
        const { items: baseRecords } = expandNumberingBatches(batchesList, {
          totalPages: srcPages.length,
        });
        if (baseRecords.length === 0) return writer;
        const expandedRecords = expandRecordsForMultiPart(baseRecords, repeatParts);

        if (allowCutAndStack && numCutAndStack && !sendToImpose) {
          await drawCutAndStack({
            writer, entries: expandedRecords, repeatParts, marks:stackMarks, proof,
            sheet: PAPER_SIZES[numSheetKey] || PAPER_SIZES.D330x480,
            gutterMm: numGutterMm, sheetsPerBook, orderCode: numOrderCode,
            getTemplate: (record) => getEmbeddedForPage(record.pageIndex),
            drawOverlay: (page, entry, width, height, x, y) =>
              drawBatchRecordOverlay(page, writer.context.font, entry.item, width, height, x, y),
            describe: (entry) => entry.item.formattedText || entry.item.batchLabel,
            onProgress: setProgressText,
          });
        } else {
          const totalTickets = expandedRecords.length;
          const totalBooks = sheetsPerBook > 0 ? Math.ceil(totalTickets / sheetsPerBook) : 0;

          for (let i = 0; i < totalTickets; i++) {
            const rec = expandedRecords[i].item;
            let { outDoc, font } = await writer.nextPage();
            let meta = await getEmbeddedForPage(rec.pageIndex);
            if (sheetsPerBook > 0 && i % sheetsPerBook === 0) {
              const bookIndex = Math.floor(i / sheetsPerBook) + 1;
              const sheetStart = i + 1;
              const sheetEnd = Math.min(totalTickets, i + sheetsPerBook);
              drawBookSlipSheetOnPdfDoc(outDoc, font, {
                pageWpt: meta.width,
                pageHpt: meta.height,
                bookIndex,
                totalBooks,
                sheetStart,
                sheetEnd,
                totalSheets: totalTickets,
                rangeStartText: expandedRecords[i]?.item?.formattedText || expandedRecords[i]?.item?.batchLabel || '',
                rangeEndText: expandedRecords[sheetEnd - 1]?.item?.formattedText || expandedRecords[sheetEnd - 1]?.item?.batchLabel || '',
                repeatParts,
                perSheet: 1,
                orderCode: numOrderCode,
              });
              ({ outDoc, font } = await writer.nextPage());
              meta = await getEmbeddedForPage(rec.pageIndex);
            }

            const pg = outDoc.addPage([meta.width, meta.height]);
            if (meta.embedded) pg.drawPage(meta.embedded);
            drawBatchRecordOverlay(pg, font, rec, meta.width, meta.height, 0, 0);

            if ((i + 1) % 80 === 0 && i + 1 < totalTickets) {
              setProgressText(`Đang tạo trang số nhảy... (${i + 1}/${totalTickets} tờ)`);
              await new Promise((resolve) => setTimeout(resolve, 0));
            }
          }
        }
        return writer;
      };

      if (splitByBatch) {
        const batchDownloads = [];
        for (let bi = 0; bi < numBatches.length; bi++) {
          const b = numBatches[bi];
          setProgressText(`Đang xuất Lô ${bi + 1}/${numBatches.length} (${b.label})...`);
          const { doc } = await buildPdfForBatches([b], true);
          if (doc.getPageCount() === 0) continue;
          const safeLabel = String(b.label || `Lo_${bi + 1}`).replace(/[^\w\-]+/g, '_');
          const rangeTag =
            b.mode === 'static'
              ? `KhongSo_${b.staticCount}ban`
              : `${formatSequentialNumber(b.start, b)}-${formatSequentialNumber(b.end, b)}`.replace(/[^\w\-]+/g, '');
          const bytes = await doc.save();
          batchDownloads.push({
            partIndex: bi + 1,
            totalParts: numBatches.length,
            fileName: `${base}_${safeLabel}_${rangeTag}.pdf`,
            bytes,
          });
        }
        await triggerSequentialChunkDownloads(batchDownloads,numberingFeature(numBatches.length,numCutAndStack));
      } else {
        const writer = await buildPdfForBatches(numBatches, true);
        if (proof) return await showProof(writer, proof);
        const outName = `${numCutAndStack && !sendToImpose ? 'CutStack_' : 'SoNhay_'}${base}.pdf`;

        if (sendToImpose && onSendToImpose) {
          const outBytes = await writer.doc.save();
          onSendToImpose(Object.assign(new File([outBytes], outName, { type: 'application/pdf' }),{billingFeature:numberingFeature(numBatches.length)}));
        } else {
          const chunks = await writer.finish(outName);
          await triggerSequentialChunkDownloads(chunks,numberingFeature(numBatches.length,numCutAndStack));
        }
      }
    } catch (e) {
      setError(e instanceof RangeError ? e.message : 'Lỗi khi xuất file chạy số nhảy.');
    } finally {
      setLoading(false);
      setProgressText('');
    }
  };

  // Helper to draw crisp vector QR Code with ISO 4-module quiet zone onto a pdf-lib page
  const drawQrOnPdfPage = (pg, val, xPt, yTopPt, qrSizeMm, colorHex) => {
    const mat = encodeQrMatrix(val);
    const n = mat.length;
    const qz = QR_QUIET_ZONE_MODULES;
    const totalMods = n + qz * 2;
    const qrPt = Math.max(6, Number(qrSizeMm) || 16) * MM_TO_PT;
    const cell = qrPt / totalMods;
    // ISO/IEC 18004 4-module white quiet-zone backing
    pg.drawRectangle({
      x: xPt,
      y: yTopPt - qrPt,
      width: qrPt,
      height: qrPt,
      color: rgb(1, 1, 1),
    });
    const qrColor = hexToPdfColor(colorHex || '#17212F', { pureBlackCmyk });
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (mat[r][c] === 1) {
          // Draw each contiguous dark run once, preserving the original outer overlap.
          const start = c;
          while (c + 1 < n && mat[r][c + 1] === 1) c++;
          pg.drawRectangle({
            x: xPt + (start + qz) * cell,
            y: yTopPt - (r + qz + 1) * cell,
            width: (c - start + 1) * cell + 0.05,
            height: cell + 0.05,
            color: qrColor,
          });
        }
      }
    }
  };

  // Export VDP PDF (Multi-template page switching per Excel row + Auto-fit + Align + Pure Black 100% K + Cut & Stack)
  const handleExportVdp = async (sendToImpose = false, proof = null) => {
    if (!pdfBytes || rangeError || parsedVdp.rows.length === 0) return;
    setError(null);
    const repeatParts = Math.min(5, Math.max(1, parseInt(vdpRepeatParts, 10) || 1));
    const totalExpanded = parsedVdp.rows.length * repeatParts;
    const sheetsPerBook = !sendToImpose ? Math.max(0, parseInt(numSheetsPerBook, 10) || 0) : 0;
    const CHUNK_SIZE = 25;

    setLoading(true);
    setProgressText(`Đang trộn 0/${totalExpanded} bản ghi dữ liệu...`);
    try {
      const expandedRows = expandRecordsForMultiPart(parsedVdp.rows, repeatParts);
      const srcDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
      const srcPages = srcDoc.getPages();
      const writer = await createRipWriter(sendToImpose ? 0 : exportChunkSizePages, async outDoc => {
        const font = await embedVietnameseFont(outDoc, normalFont);
        const profiles = new Map();
        const fonts = new Map([[normalFont,font]]);
        for (const {page} of ranges || []) {
          if (profiles.has(page)) continue;
          const profile = layout.layouts[page];
          const key = profile?.fontKey || 'roboto-regular';
          if (!fonts.has(key)) fonts.set(key,await embedVietnameseFont(outDoc,key));
          const digitFont = profile?.reference ? await embedReference(outDoc,profile.reference.data) : fonts.get(key);
          profiles.set(page,{digitFont,face:profile?.face,fields:profile?.fields || [{...initialVdpFields.current[0],id:'serial',col:'STT',color:'#000000'}]});
        }
        return { font, profiles, load: createTemplateLoader(outDoc, srcPages) };
      }, setProgressText);
      const getEmbeddedVdpPage = index => writer.context.load(index);
      const firstHeader = parsedVdp.headers[0] || '';

      const getRowTemplate = (row) => getEmbeddedVdpPage(row[templatePage] ?? resolveVdpTemplatePageIndex(row, {
        pageColumn: vdpPageColumn,
        pageMap: vdpPageMap,
        defaultPageIndex: vdpDefaultPageIndex,
        totalPages: srcPages.length,
      }));

      const describeVdpEntry = (entry) => {
        if (!entry) return '';
        const keyVal = firstHeader && entry.item?.[firstHeader] ? String(entry.item[firstHeader]) : '';
        return keyVal ? `#${entry.logicalIndex + 1} (${keyVal})` : `Dòng #${entry.logicalIndex + 1}`;
      };

      const drawVdpRowFields = (pg, row, rowIndex, originX, originY, itemHpt) => {
        const { profiles, font } = writer.context;
        const profile = profiles.get(row[templatePage]);
        const digitFont = profile?.digitFont || font;
        for (const f of profile?.fields || vdpFields) {
          const val = resolveVdpFieldValue(f, row, rowIndex);
          if (!val) continue;
          const xPt = originX + f.xMm * MM_TO_PT;
          const yTopPt = originY + itemHpt - f.yMm * MM_TO_PT;

          if (f.type === 'qr') {
            drawQrOnPdfPage(pg, val, xPt, yTopPt, f.qrSizeMm, f.color);
          } else if (f.type === 'barcode') {
            drawBarcodeOnPdfPage(
              pg,
              val,
              f.barcodeSymbology || 'code128',
              xPt,
              yTopPt,
              f.barWidthMm || 38,
              f.barHeightMm || 12,
              f.color || '#000000',
              f.showText !== false,
              font
            );
          } else {
            drawAlignedTextTopAnchored(pg, f.id === 'serial' ? digitFont : font, val, {
              digitFace: f.id === 'serial' ? profile?.face : undefined,
              stretch: f.stretch || 1,
              originY,
              itemHpt,
              xPt,
              yFromTopPt: f.yMm * MM_TO_PT,
              fontSizePt: Math.max(5, Number(f.fontSizePt) || 11),
              maxWidthMm: f.maxWidthMm || 0,
              align: f.align || 'left',
              colorHex: f.color || '#17212F',
              rotateDeg: 0,
            });
          }
        }
      };

      if (vdpCutAndStack && !sendToImpose) {
        await drawCutAndStack({
          writer, entries: expandedRows, repeatParts, marks:stackMarks, proof,
          sheet: PAPER_SIZES[vdpSheetKey] || PAPER_SIZES.D330x480,
          gutterMm: vdpGutterMm, sheetsPerBook, orderCode: numOrderCode,
          getTemplate: getRowTemplate,
          drawOverlay: (page, entry, width, height, x, y) =>
            drawVdpRowFields(page, entry.item, entry.logicalIndex, x, y, height),
          describe: describeVdpEntry,
          onProgress: setProgressText,
        });
      } else {
        const totalBooks = sheetsPerBook > 0 ? Math.ceil(totalExpanded / sheetsPerBook) : 0;
        for (let i = 0; i < totalExpanded; i++) {
          const entry = expandedRows[i];
          let { outDoc, font } = await writer.nextPage();
          let meta = await getRowTemplate(entry.item);

          if (sheetsPerBook > 0 && i % sheetsPerBook === 0) {
            const bookIndex = Math.floor(i / sheetsPerBook) + 1;
            const sheetStart = i + 1;
            const sheetEnd = Math.min(totalExpanded, i + sheetsPerBook);
            drawBookSlipSheetOnPdfDoc(outDoc, font, {
              pageWpt: meta.width,
              pageHpt: meta.height,
              bookIndex,
              totalBooks,
              sheetStart,
              sheetEnd,
              totalSheets: totalExpanded,
              rangeStartText: describeVdpEntry(expandedRows[i]),
              rangeEndText: describeVdpEntry(expandedRows[sheetEnd - 1]),
              repeatParts,
              perSheet: 1,
              orderCode: numOrderCode,
            });
            ({ outDoc, font } = await writer.nextPage());
            meta = await getRowTemplate(entry.item);
          }

          const pg = outDoc.addPage([meta.width, meta.height]);
          if (meta.embedded) pg.drawPage(meta.embedded);
          drawVdpRowFields(pg, entry.item, entry.logicalIndex, 0, 0, meta.height);

          if ((i + 1) % CHUNK_SIZE === 0 && i + 1 < totalExpanded) {
            setProgressText(`Đang trộn VDP... (${i + 1}/${totalExpanded} bản)`);
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
        }
      }

      if (proof) return await showProof(writer, proof);
      setProgressText('Đang đóng gói file PDF...');
      const base = (sourceFile?.name || 'VDP').replace(/\.pdf$/i, '');
      const outName = `${vdpCutAndStack && !sendToImpose ? 'CutStack_VDP_' : 'VDP_'}${base}.pdf`;
      if (sendToImpose && onSendToImpose) {
        const outBytes = await writer.doc.save();
        onSendToImpose(Object.assign(new File([outBytes], outName, { type: 'application/pdf' }),{billingFeature:numberingFeature(2)}));
      } else {
        const chunks = await writer.finish(outName);
        await triggerSequentialChunkDownloads(chunks,numberingFeature(2,vdpCutAndStack));
      }
    } catch (e) {
      setError(e instanceof RangeError ? e.message : 'Lỗi khi xuất file trộn dữ liệu VDP.');
    } finally {
      setLoading(false);
      setProgressText('');
    }
  };

  const quoteValidation = useMemo(
    () =>
      evaluateQuoteInputs({
        quoteQty,
        paperCostPerSheet,
        printCostPerSide,
        laminationType,
        lamCostPerSheet,
      }),
    [quoteQty, paperCostPerSheet, printCostPerSide, laminationType, lamCostPerSheet]
  );
  const numberingValidation = useMemo(() => validateNumberingBatches(numBatches), [numBatches]);
  const vdpAudit = useMemo(
    () =>
      auditVdpDataset({
        rows: parsedVdp.rows,
        headers: parsedVdp.headers,
        fields: vdpFields,
      }),
    [parsedVdp.rows, parsedVdp.headers, vdpFields]
  );

  // Quote math
  const itemsPerSheet = Math.max(1, imposeSummary?.itemsPerSheet || 20);
  const quoteInput = JSON.stringify([quoteQty,itemsPerSheet,wastePct,paperCostPerSheet,duplexSides,printCostPerSide,laminationType==='none'?0:lamCostPerSheet,finishingCost,profitPct].map(Number));
  const [calculation, setCalculation] = useState(null);
  useEffect(() => {
    setCalculation(null);
    if (activeTool !== 'quote') return;
    let valid = true;
    const timer = setTimeout(async () => {
      try {
        const data = await window.__TAURI_INTERNALS__.invoke('calculate_quote',{values:JSON.parse(quoteInput)});
        if (valid) setCalculation({quoteInput,data});
      } catch {
        if (valid) setCalculation({quoteInput,error:'Kiểm tra kết nối và quyền Báo giá của key chính.'});
      }
    },350);
    return () => { valid=false; clearTimeout(timer); };
  },[quoteInput,activeTool]);
  const resultQuote = calculation?.quoteInput===quoteInput ? calculation.data : null;
  const {netSheets,totalSheetsWithWaste,totalPaperCost,totalPrintCost,totalLamCost,baseCost,sellPrice,unitSellPrice} = resultQuote || {};

  const formatVnd = (n) => `${Math.round(n).toLocaleString('vi-VN')} đ`;

  const safeVdpPreviewIdx = Math.min(vdpPreviewRow, Math.max(0, parsedVdp.rows.length - 1));
  const currentVdpPreviewRow = parsedVdp.rows[safeVdpPreviewIdx] || (ranges ? {[templatePage]:selectedPage, STT:ranges[rangeIndex]?.from} : {});

  const activePreviewPageIndex = useMemo(() => {
    const total = pageInfo?.numPages || 1;
    if (activeTool === 'numbering') {
      return Math.min(total - 1, Math.max(0, parseInt(activeNumBatch?.pageIndex, 10) || 0));
    }
    if (activeTool === 'vdp') {
      return currentVdpPreviewRow[templatePage] ?? resolveVdpTemplatePageIndex(currentVdpPreviewRow, {
        pageColumn: vdpPageColumn,
        pageMap: vdpPageMap,
        defaultPageIndex: vdpDefaultPageIndex,
        totalPages: total,
      });
    }
    return 0;
  }, [activeTool, pageInfo, activeNumBatch, currentVdpPreviewRow, vdpPageColumn, vdpPageMap, vdpDefaultPageIndex]);

  // Lazy-render PDF pages beyond the initial 24 upfront cache if user picks a higher page
  useEffect(() => {
    let cancelled = false;
    if (!pageInfo || !pdfjsDocRef.current) return;
    if (pageInfo.pages && pageInfo.pages[activePreviewPageIndex]) return;
    if (activePreviewPageIndex < 0 || activePreviewPageIndex >= pageInfo.numPages) return;
    (async () => {
      try {
        const rendered = await renderPdfPagePreview(pdfjsDocRef.current, activePreviewPageIndex + 1, 760);
        if (cancelled) return;
        setPageInfo((prev) => {
          if (!prev) return prev;
          const nextPages = [...(prev.pages || [])];
          nextPages[activePreviewPageIndex] = rendered;
          return { ...prev, pages: nextPages };
        });
      } catch (e) {
        console.warn('Lazy PDF page preview failed:', e);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activePreviewPageIndex, pageInfo]);

  const activePageMeta = useMemo(() => {
    if (!pageInfo) return null;
    return pageInfo.pages?.[activePreviewPageIndex] || pageInfo;
  }, [pageInfo, activePreviewPageIndex]);

  const computePreviewFittedFontPx = (text, fontPt, maxWidthMm, scale, fontMeta) => {
    const basePx = Math.max(6, (Math.max(4, Number(fontPt) || 12) / MM_TO_PT) * scale);
    const maxWpx = Number(maxWidthMm) > 0 ? Number(maxWidthMm) * scale : 0;
    if (!maxWpx || !text || typeof document === 'undefined') return basePx;
    try {
      const c = document.createElement('canvas');
      const ctx = c.getContext('2d');
      if (!ctx) return basePx;
      ctx.font = `${fontMeta?.weight || 400} ${basePx}px ${fontMeta?.cssFamily || 'sans-serif'}`;
      const measured = ctx.measureText(text).width;
      if (measured <= maxWpx || measured <= 0) return basePx;
      return Math.max(6, basePx * (maxWpx / measured));
    } catch {
      return basePx;
    }
  };

  const startDragOverlay = (e, onMoveMm) => {
    if (!activePageMeta || !canvasPreviewRef.current) return;
    e.stopPropagation();
    e.preventDefault();
    const rect = canvasPreviewRef.current.getBoundingClientRect();
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    let moved = false;

    const handleMove = (ev) => {
      const dxPx = ev.clientX - startClientX;
      const dyPx = ev.clientY - startClientY;
      if (!moved && Math.hypot(dxPx, dyPx) < 2) return;
      moved = true;
      const nextXmm = Math.round((((ev.clientX - rect.left) / Math.max(1, rect.width)) * activePageMeta.widthMm) * 10) / 10;
      const nextYmm = Math.round((((ev.clientY - rect.top) / Math.max(1, rect.height)) * activePageMeta.heightMm) * 10) / 10;
      onMoveMm(
        Math.max(0, Math.min(activePageMeta.widthMm, nextXmm)),
        Math.max(0, Math.min(activePageMeta.heightMm, nextYmm))
      );
    };

    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      if (moved) {
        dragSuppressClickRef.current = true;
        setTimeout(() => {
          dragSuppressClickRef.current = false;
        }, 60);
      }
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  const handleCanvasClickPlace = (e) => {
    if (dragSuppressClickRef.current) return;
    if (!activePageMeta) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const clickXmm = Math.round((((e.clientX - rect.left) / Math.max(1, rect.width)) * activePageMeta.widthMm) * 10) / 10;
    const clickYmm = Math.round((((e.clientY - rect.top) / Math.max(1, rect.height)) * activePageMeta.heightMm) * 10) / 10;
    if (activeTool === 'numbering') {
      if (activeNumBatch?.mode === 'static') return;
      if (numSecondEnabled && numPlaceTarget === 'second') {
        setNumSecondXmm(clickXmm);
        setNumSecondYmm(clickYmm);
      } else {
        updateActiveNumBatch({ xMm: clickXmm, yMm: clickYmm });
      }
    } else if (activeTool === 'vdp') {
      setVdpFields((prev) =>
        prev.map((f) => (f.id === activeVdpFieldId ? { ...f, xMm: clickXmm, yMm: clickYmm } : f))
      );
    }
  };

  const previewStack = index => activeTool === 'vdp'
    ? handleExportVdp(false,{index}) : handleExportNumbering('merged',{index});
  const stackControls = <>
    <label className="col-span-2 flex items-center gap-2">
      <input type="checkbox" checked={stackMarks} onChange={e=>setStackMarks(e.target.checked)} />
      Dấu xén ngoài lưới
    </label>
    <button type="button" className="col-span-2 rounded-md border border-emerald-600 p-2 font-semibold text-emerald-800 disabled:opacity-50"
      disabled={loading || !pdfBytes || (activeTool==='vdp' && (!!rangeError || !parsedVdp.rows.length))}
      onClick={()=>previewStack(0)}>Xem trước tờ bình</button>
  </>;

  return (
    <div className="flex flex-1 min-w-0 h-full overflow-hidden">
      {sheetProof && <div role="dialog" aria-modal="true" aria-label="Xem trước tờ bình"
        className="fixed inset-0 z-[9999] flex flex-col items-center bg-slate-800 p-3 gap-3"
        onKeyDown={e=>{if(e.key==='Escape' && !loading) setSheetProof(null)}}>
        <div className="flex flex-wrap items-center justify-center gap-4 text-sm text-white">
          <button disabled={loading || !sheetProof.index} className="disabled:opacity-30" onClick={()=>previewStack(sheetProof.index-1)}>← Trước</button>
          <span>Tờ {sheetProof.index+1}/{sheetProof.total} · {sheetProof.printed} bản · {sheetProof.cols} × {sheetProof.rows} · {sheetProof.angle}°</span>
          <button disabled={loading || sheetProof.index+1>=sheetProof.total} className="disabled:opacity-30" onClick={()=>previewStack(sheetProof.index+1)}>Sau →</button>
          <button autoFocus disabled={loading} className="rounded bg-white text-slate-800 px-3 py-1" onClick={()=>setSheetProof(null)}>Đóng</button>
        </div>
        {loading && <span className="text-white">Đang dựng tờ…</span>}
        {error && <span className="text-amber-200">{error}</span>}
        <img className="min-h-0 max-w-full flex-1 object-contain" alt="Tờ in Cut & Stack" src={sheetProof.image}/>
        <span className="text-xs text-slate-200">Chỉ hiển thị tờ sản phẩm, bỏ qua tờ chèn.</span>
      </div>}
      {/* LEFT: WORKSPACE VIEW */}
      <main className="flex-1 min-w-0 bg-[#52565E] flex flex-col overflow-hidden">
        <div className="min-h-[40px] px-3 py-1 bg-[#F8FAFC] border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 shrink-0 select-none">
          <div className="flex items-center gap-2 text-xs">
            <span className="px-2 py-0.5 rounded bg-[#DDF5EC] text-[#064E3B] font-bold">
              {activeTool === 'numbering'
                ? 'CHẠY SỐ NHẢY TỰ ĐỘNG'
                : activeTool === 'vdp'
                ? 'TRỘN DỮ LIỆU BIẾN ĐỔI (EXCEL / QR)'
                : activeTool === 'preflight'
                ? 'KIỂM TRA LỖI FILE IN (PREFLIGHT)'
                : 'BÁO GIÁ & GIÁ THÀNH IN'}
            </span>
            {pageInfo && activePageMeta && (
              <span className="px-2 py-0.5 rounded bg-white border border-[#E2E8F0] text-[#17212F] font-mono font-semibold">
                {activePageMeta.widthMm} × {activePageMeta.heightMm} mm · Trang {activePreviewPageIndex + 1}/{pageInfo.numPages}
              </span>
            )}
            {activeTool === 'numbering' && pageInfo && pageInfo.numPages > 1 && activeNumBatch && (
              <div className="flex items-center gap-1 text-[11px]">
                <span className="text-[#64748B] font-semibold">Phôi:</span>
                <select
                  value={activeNumBatch.pageIndex}
                  onChange={(e) => updateActiveNumBatch({ pageIndex: Number(e.target.value) || 0 })}
                  className="bg-white border border-[#E2E8F0] rounded px-1.5 py-0.5 text-[11px] font-semibold text-[#17212F]"
                >
                  {Array.from({ length: pageInfo.numPages }, (_, idx) => (
                    <option key={idx} value={idx}>
                      Trang {idx + 1}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {activeTool === 'numbering' && pageInfo && activeNumBatch?.mode !== 'static' && (
              <div className="hidden lg:flex items-center rounded border border-[#E2E8F0] bg-white overflow-hidden text-[10.5px] font-semibold">
                {[
                  { id: 'first', label: 'Số đầu' },
                  { id: 'widest', label: 'Rộng nhất (888)' },
                  { id: 'last', label: 'Số cuối' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setNumPreviewSampleMode(opt.id)}
                    className={`px-2 py-0.5 cursor-pointer transition-colors ${
                      numPreviewSampleMode === opt.id
                        ? 'bg-[#087F5B] text-white'
                        : 'text-[#475569] hover:bg-[#F3F5F7]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {(activeTool === 'numbering' || activeTool === 'vdp') && pageInfo && (
              <div className="flex items-center gap-1.5 text-xs font-mono">
                <span className="text-[11px] font-sans text-[#64748B] hidden md:inline">
                  Kéo thả trực tiếp hoặc bấm để đặt
                </span>
                <button
                  onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.2) * 100) / 100))}
                  className="w-6 h-6 rounded bg-white border border-[#E2E8F0] hover:bg-[#F3F5F7] cursor-pointer"
                >
                  −
                </button>
                <span className="min-w-[42px] text-center font-bold text-[#087F5B]">{Math.round(zoom * 100)}%</span>
                <button
                  onClick={() => setZoom((z) => Math.min(4, Math.round((z + 0.2) * 100) / 100))}
                  className="w-6 h-6 rounded bg-white border border-[#E2E8F0] hover:bg-[#F3F5F7] cursor-pointer"
                >
                  +
                </button>
              </div>
            )}
            {isFocusMode && typeof onToggleFocusMode === 'function' && (
              <button
                type="button"
                onClick={onToggleFocusMode}
                title="Thoát chế độ toàn màn hình và khôi phục bảng điều khiển (Esc)"
                className="h-7 px-2.5 rounded-md bg-[#0F172A] hover:bg-[#1E293B] text-white text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer shadow-xs transition-colors"
              >
                <PkIcon name="close" className="w-3 h-3" />
                <span>Thoát toàn màn hình (Esc)</span>
              </button>
            )}
            {!isFocusMode && settingsCollapsed && typeof onToggleSettings === 'function' && (
              <button
                type="button"
                onClick={onToggleSettings}
                title="Mở lại bảng thông số"
                className="h-7 px-2.5 rounded-md bg-white hover:bg-[#DDF5EC] border border-[#087F5B]/40 text-[#064E3B] text-[11px] font-semibold flex items-center gap-1 cursor-pointer shadow-2xs transition-colors"
              >
                <PkIcon name="chevronsLeft" className="w-3.5 h-3.5 text-[#087F5B]" />
                <span>Thông số</span>
              </button>
            )}
          </div>
        </div>

        {error && <div className="px-3 py-1.5 bg-rose-50 border-b border-rose-200 text-[#DC4545] text-xs">{error}</div>}

        <div
          ref={panViewport.ref}
          onMouseDown={panViewport.onMouseDown}
          className={`relative flex-1 overflow-auto p-6 flex bg-[#52565E] select-none ${
            panViewport.isPanning ? 'cursor-grabbing' : 'cursor-grab'
          }`}
        >
          {loading && (
            <div className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-2xs flex items-center justify-center p-4">
              <div className="bg-white rounded-xl border border-[#E2E8F0] shadow-2xl px-6 py-5 flex items-center gap-3">
                <div className="w-6 h-6 rounded-full border-3 border-[#087F5B] border-t-transparent animate-spin" />
                <span className="text-xs font-bold text-[#17212F]">{progressText || 'Đang xử lý...'}</span>
              </div>
            </div>
          )}

          {activeTool === 'quote' ? !resultQuote ? <p className="p-6">{calculation?.error || 'Đang tính báo giá…'}</p> : (
            /* PRINT QUOTE DASHBOARD CARD ON PASTEBOARD */
            <div className="m-auto w-full max-w-2xl bg-white rounded-xl border border-[#E2E8F0] shadow-2xl p-6 flex flex-col gap-5 shrink-0">
              <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
                <div>
                  <h2 className="text-base font-bold text-[#17212F]">Bảng Dự Toán Giá Thành &amp; Báo Giá In</h2>
                  <p className="text-xs text-[#64748B]">
                    {imposeSummary?.itemsPerSheet
                      ? `Tự động đồng bộ từ kết quả bình bài (${itemsPerSheet} con/tờ · Khổ ${imposeSheetDim ? `${imposeSheetDim.width}×${imposeSheetDim.height}mm` : '330×480mm'})`
                      : `Mẫu ước tính mặc định (${itemsPerSheet} con/tờ · Khổ ${imposeSheetDim ? `${imposeSheetDim.width}×${imposeSheetDim.height}mm` : '330×480mm'} — tự cập nhật khi bình bài)`}
                  </p>
                </div>
                <span className="px-2.5 py-1 rounded-md bg-[#DDF5EC] text-[#064E3B] text-xs font-mono font-bold">
                  {totalSheetsWithWaste} tờ (gồm {wastePct}% bù hao)
                </span>
              </div>
              {!quoteValidation.isComplete && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  ⚠️ {quoteValidation.notice}
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 rounded-lg bg-[#F3F5F7] border border-[#E2E8F0]">
                  <div className="text-[11px] text-[#64748B]">Giấy thực tế</div>
                  <div className="text-sm font-bold text-[#17212F] font-mono mt-0.5">{netSheets} tờ</div>
                </div>
                <div className="p-3 rounded-lg bg-[#F3F5F7] border border-[#E2E8F0]">
                  <div className="text-[11px] text-[#64748B]">Tổng giấy + bù hao</div>
                  <div className="text-sm font-bold text-[#087F5B] font-mono mt-0.5">{totalSheetsWithWaste} tờ</div>
                </div>
                <div className="p-3 rounded-lg bg-[#F3F5F7] border border-[#E2E8F0]">
                  <div className="text-[11px] text-[#64748B]">Tổng giá vốn</div>
                  <div className="text-sm font-bold text-[#17212F] font-mono mt-0.5">{formatVnd(baseCost)}</div>
                </div>
                <div className="p-3 rounded-lg bg-[#DDF5EC] border border-[#087F5B]/30">
                  <div className="text-[11px] text-[#064E3B] font-semibold">Đơn giá bán / sp</div>
                  <div className="text-sm font-extrabold text-[#064E3B] font-mono mt-0.5">{formatVnd(unitSellPrice)}</div>
                </div>
              </div>

              <div className="border border-[#E2E8F0] rounded-lg overflow-hidden text-xs">
                <div className="grid grid-cols-3 bg-[#F8FAFC] px-3.5 py-2 font-bold text-[#475569] border-b border-[#E2E8F0]">
                  <span>Hạng mục chi phí</span>
                  <span className="text-right">Đơn giá / SL</span>
                  <span className="text-right">Thành tiền</span>
                </div>
                <div className="divide-y divide-[#E2E8F0]">
                  <div className="grid grid-cols-3 px-3.5 py-2">
                    <span>Tiền giấy in</span>
                    <span className="text-right font-mono text-[#64748B]">{totalSheetsWithWaste.toLocaleString('vi-VN')} × {paperCostPerSheet.toLocaleString('vi-VN')}</span>
                    <span className="text-right font-mono font-semibold">{formatVnd(totalPaperCost)}</span>
                  </div>
                  <div className="grid grid-cols-3 px-3.5 py-2">
                    <span>Công in ({duplexSides} mặt)</span>
                    <span className="text-right font-mono text-[#64748B]">{(totalSheetsWithWaste * duplexSides).toLocaleString('vi-VN')} lượt × {printCostPerSide.toLocaleString('vi-VN')}</span>
                    <span className="text-right font-mono font-semibold">{formatVnd(totalPrintCost)}</span>
                  </div>
                  <div className="grid grid-cols-3 px-3.5 py-2">
                    <span>Cán màng ({laminationType === 'none' ? 'Không' : laminationType === 'matte' ? 'Mờ' : 'Bóng'})</span>
                    <span className="text-right font-mono text-[#64748B]">{laminationType === 'none' ? '0' : `${totalSheetsWithWaste.toLocaleString('vi-VN')} × ${lamCostPerSheet.toLocaleString('vi-VN')}`}</span>
                    <span className="text-right font-mono font-semibold">{formatVnd(totalLamCost)}</span>
                  </div>
                  <div className="grid grid-cols-3 px-3.5 py-2">
                    <span>Gia công (Xén / Bế / Đóng cuốn)</span>
                    <span className="text-right font-mono text-[#64748B]">Trọn gói</span>
                    <span className="text-right font-mono font-semibold">{formatVnd(finishingCost)}</span>
                  </div>
                  <div className="grid grid-cols-3 px-3.5 py-2.5 bg-[#F8FAFC] font-bold text-sm">
                    <span className="text-[#064E3B]">TỔNG GIÁ BÁN ({quoteQty.toLocaleString('vi-VN')} sp)</span>
                    <span className="text-right font-mono text-xs text-[#64748B] self-center">Lãi {profitPct}%</span>
                    <span className="text-right font-mono text-[#087F5B]">{formatVnd(sellPrice)}</span>
                  </div>
                </div>
              </div>
            </div>
          ) : !pageInfo ? (
            <div className="m-auto w-full max-w-md">
              <PkUploadDropzone
                accept=".pdf,application/pdf"
                multiple={false}
                title={`Mở file PDF để chạy ${activeTool === 'preflight' ? 'Preflight' : activeTool === 'vdp' ? 'VDP' : 'Số nhảy'}`}
                subtitle="Kéo thả file PDF vào đây hoặc chọn từ máy tính. File dùng chung sẽ tự động đồng bộ giữa các studio."
                onFilesSelected={(files) => {
                  const file = Array.isArray(files) ? files[0] : files?.[0];
                  if (file) handleUpload(file);
                }}
              />
            </div>
          ) : activeTool === 'preflight' ? (
            /* PREFLIGHT REPORT CARDS */
            <div className="m-auto w-full max-w-3xl bg-white rounded-xl border border-[#E2E8F0] shadow-2xl p-5 flex flex-col gap-4 shrink-0">
              <div className="flex items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3">
                <div>
                  <h2 className="text-sm font-bold text-[#17212F]">Báo cáo Kiểm tra File In (Preflight)</h2>
                  <p className="text-xs text-[#64748B]">
                    {sourceFile?.name} · {preflightReport?.totalPages || pageInfo.numPages} trang
                    {preflightReport?.layoutLabel ? ` · ${preflightReport.layoutLabel}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPreflightScanTick((t) => t + 1)}
                  disabled={loading || !pdfBytes}
                  className="px-2.5 py-1.5 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[11px] font-semibold text-[#1E293B] disabled:opacity-50 cursor-pointer shrink-0"
                >
                  {loading ? 'Đang kiểm tra…' : 'Kiểm tra lại'}
                </button>
              </div>
              {preflightStaleness.isStale && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 flex items-center justify-between gap-2">
                  <span>⚠️ {preflightStaleness.message}</span>
                </div>
              )}
              {preflightReport && (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                    <div className={`p-3 rounded-lg border ${preflightStaleness.isStale ? 'bg-amber-50 border-amber-200 text-amber-800' : preflightReport.sizeMismatchCount > 0 ? 'bg-rose-50 border-rose-200 text-[#DC4545]' : 'bg-[#DDF5EC] border-[#087F5B]/30 text-[#064E3B]'}`}>
                      <div className="font-bold">{preflightStaleness.isStale ? 'Cần kiểm tra lại' : preflightReport.sizeMismatchCount === 0 ? 'Đạt' : 'Cảnh báo'}</div>
                      <div className="text-[11px] mt-0.5">Đồng nhất khổ ({preflightReport.sizeMismatchCount} lệch)</div>
                    </div>
                    {(() => {
                      const missingTrimPages = (preflightReport.pageResults || [])
                        .filter((pr) => !pr.hasTrim)
                        .map((pr) => pr.pageNum);
                      const bleedNote = formatBleedMetadataNotice({
                        missingPageNums: missingTrimPages,
                        missingCount: preflightReport.missingTrimCount,
                        totalPages: preflightReport.totalPages,
                      });
                      return (
                        <div className={`p-3 rounded-lg border ${preflightStaleness.isStale || preflightReport.missingTrimCount > 0 ? 'bg-amber-50 border-amber-200 text-amber-800' : 'bg-[#DDF5EC] border-[#087F5B]/30 text-[#064E3B]'}`}>
                          <div className="font-bold">{preflightStaleness.isStale ? 'Cần kiểm tra lại' : preflightReport.missingTrimCount === 0 ? 'Đạt' : 'Chưa khai báo TrimBox'}</div>
                          <div className="text-[11px] mt-0.5">
                            {preflightReport.missingTrimCount === 0
                              ? 'Đủ thông tin khung cắt'
                              : bleedNote.message}
                          </div>
                        </div>
                      );
                    })()}
                    <div className={`p-3 rounded-lg border ${preflightStaleness.isStale || preflightReport.hasRgb ? 'bg-amber-50 border-amber-200 text-amber-800' : 'bg-[#DDF5EC] border-[#087F5B]/30 text-[#064E3B]'}`}>
                      <div className="font-bold">{preflightStaleness.isStale ? 'Cần kiểm tra lại' : preflightReport.hasRgb ? 'Có hệ màu RGB' : 'Chưa phát hiện RGB vector'}</div>
                      <div className="text-[11px] mt-0.5">{preflightReport.hasRgb ? 'Nên kiểm tra lại màu in' : 'Không phát hiện RGB vector'}</div>
                    </div>
                    <div className={`p-3 rounded-lg border ${preflightStaleness.isStale ? 'bg-amber-50 border-amber-200 text-amber-800' : preflightReport.lowEdgeSafeCount > 0 ? 'bg-rose-50 border-rose-200 text-[#DC4545]' : 'bg-[#DDF5EC] border-[#087F5B]/30 text-[#064E3B]'}`}>
                      <div className="font-bold">{preflightStaleness.isStale ? 'Cần kiểm tra lại' : preflightReport.lowEdgeSafeCount === 0 ? 'An toàn' : 'Sát mép cắt'}</div>
                      <div className="text-[11px] mt-0.5">{preflightReport.lowEdgeSafeCount} trang có chi tiết sát lề</div>
                    </div>
                  </div>
                  <div className="max-h-[380px] overflow-y-auto border border-[#E2E8F0] rounded-lg text-xs">
                    <table className="w-full text-left">
                      <thead className="bg-[#F8FAFC] text-[#475569] border-b border-[#E2E8F0] sticky top-0">
                        <tr>
                          <th className="px-3 py-2">Trang</th>
                          <th className="px-3 py-2">Kích thước</th>
                          <th className="px-3 py-2">TrimBox / Bleed</th>
                          <th className="px-3 py-2">Hệ màu</th>
                          <th className="px-3 py-2">Vùng an toàn</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0]">
                        {preflightReport.pageResults.map((pr) => (
                          <tr key={pr.pageNum} className="hover:bg-[#F3F5F7]">
                            <td className="px-3 py-1.5 font-mono font-bold">#{pr.pageNum}</td>
                            <td className="px-3 py-1.5 font-mono">{pr.wMm} × {pr.hMm} mm</td>
                            <td className="px-3 py-1.5">{pr.hasTrim ? <span className="text-[#087F5B] font-semibold">Có TrimBox</span> : <span className="text-amber-600">Chưa có</span>}</td>
                            <td className="px-3 py-1.5">{pr.colorSpace}</td>
                            <td className="px-3 py-1.5">{pr.edgeRisk ? <span className="text-[#DC4545] font-semibold">Sát mép (&lt;2.5mm)</span> : <span className="text-[#087F5B]">Ổn định</span>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          ) : (
            /* INTERACTIVE PAGE PREVIEW FOR NUMBERING & VDP */
            (() => {
              const curPage = activePageMeta || pageInfo;
              const scale = (440 / Math.max(curPage.widthMm, curPage.heightMm)) * zoom;
              const wPx = Math.round(curPage.widthMm * scale);
              const hPx = Math.round(curPage.heightMm * scale);
              const previewRow = currentVdpPreviewRow;
              const curBatch = activeNumBatch || numBatches[0];
              const numSampleText = formatBatchPreviewText(curBatch, numPreviewSampleMode);
              const numAlign = curBatch?.align || 'left';
              const numAlignTranslateX = numAlign === 'center' ? '-50%' : numAlign === 'right' ? '-100%' : '0';
              const numTransformOrigin = numAlign === 'center' ? 'center top' : numAlign === 'right' ? 'right top' : 'left top';

              return (
                <div
                  ref={canvasPreviewRef}
                  onClick={handleCanvasClickPlace}
                  className="m-auto relative bg-white cursor-crosshair select-none shrink-0"
                  style={{ width: wPx, height: hPx, boxShadow: '0 14px 36px rgba(0,0,0,0.4)' }}
                >
                  <img src={curPage.dataUrl} alt={`Trang phôi ${activePreviewPageIndex + 1}`} className="w-full h-full block pointer-events-none" />

                  {activeTool === 'numbering' && curBatch?.mode === 'static' && (
                    <div className="absolute top-2 left-2 px-2 py-1 rounded bg-slate-900/80 text-white text-[10.5px] font-semibold pointer-events-none">
                      Lô in tĩnh không số · Giữ nguyên phôi Trang {activePreviewPageIndex + 1} ({curBatch.staticCount} bản)
                    </div>
                  )}

                  {activeTool === 'numbering' && numPerfEnabled && (
                    numPerfAxis === 'horizontal' ? (
                      <div
                        data-testid="numbering-perforation-preview"
                        className="absolute left-0 right-0 pointer-events-none"
                        style={{
                          top: `${Math.min(curPage.heightMm, Math.max(0, Number(numPerfPosMm) || 0)) * scale}px`,
                          borderTop: '1.5px dashed #334155',
                        }}
                      >
                        <span className="absolute left-1.5 -top-4 px-1 py-0.5 rounded bg-slate-800/80 text-white text-[9px] font-mono leading-none">
                          Cấn ngang {numPerfPosMm}mm
                        </span>
                      </div>
                    ) : (
                      <div
                        data-testid="numbering-perforation-preview"
                        className="absolute top-0 bottom-0 pointer-events-none"
                        style={{
                          left: `${Math.min(curPage.widthMm, Math.max(0, Number(numPerfPosMm) || 0)) * scale}px`,
                          borderLeft: '1.5px dashed #334155',
                        }}
                      >
                        <span className="absolute bottom-1.5 left-1 px-1.5 py-0.5 rounded bg-slate-800/85 text-white text-[9px] font-mono leading-none whitespace-nowrap">
                          Cấn dọc {numPerfPosMm}mm
                        </span>
                      </div>
                    )
                  )}

                  {activeTool === 'numbering' &&
                    curBatch &&
                    curBatch.mode !== 'static' &&
                    (numBarcodeSymbology !== 'none' ? (
                      (() => {
                        const bc = encodeBarcode1D(numSampleText, numBarcodeSymbology);
                        const bW = Math.max(40, (Number(numBarWidthMm) || 36) * scale);
                        const bH = Math.max(18, (Number(numBarHeightMm) || 12) * scale);
                        const txtH = numBarShowText ? Math.max(9, Math.min(13, bH * 0.28)) : 0;
                        const barsH = Math.max(8, bH - txtH - 4);
                        return (
                          <div
                            onPointerDown={(e) =>
                              startDragOverlay(e, (nx, ny) => updateActiveNumBatch({ xMm: nx, yMm: ny }))
                            }
                            onClick={(e) => e.stopPropagation()}
                            className="absolute bg-white border border-dashed border-[#087F5B] flex flex-col items-center justify-between px-1 py-0.5 cursor-move"
                            style={{ left: `${curBatch.xMm * scale}px`, top: `${curBatch.yMm * scale}px`, width: bW, height: bH }}
                          >
                            <svg width="100%" height={barsH} viewBox={`0 0 ${bc.totalCols} 10`} preserveAspectRatio="none">
                              {bc.runs.map(([sx, sw], idx) => (
                                <rect key={idx} x={sx} y={0} width={sw} height={10} fill={curBatch.color || '#000000'} />
                              ))}
                            </svg>
                            {numBarShowText && (
                              <span
                                className="leading-none truncate max-w-full"
                                style={{
                                  fontSize: `${txtH}px`,
                                  color: curBatch.color || '#000000',
                                  fontFamily: numFontMeta.cssFamily,
                                  fontWeight: numFontMeta.weight,
                                }}
                              >
                                {bc.text}
                              </span>
                            )}
                          </div>
                        );
                      })()
                    ) : (
                      (() => {
                        const fittedPx = computePreviewFittedFontPx(
                          numSampleText,
                          curBatch.fontPt,
                          curBatch.maxWidthMm,
                          scale,
                          numFontMeta
                        );
                        const hasMaxBox = Number(curBatch.maxWidthMm) > 0;
                        return (
                          <>
                            {hasMaxBox && (
                              <div
                                className="absolute pointer-events-none border border-dotted border-sky-500/70 bg-sky-100/15"
                                style={{
                                  left: `${curBatch.xMm * scale}px`,
                                  top: `${curBatch.yMm * scale}px`,
                                  width: `${curBatch.maxWidthMm * scale}px`,
                                  height: `${Math.max(12, fittedPx * 1.1)}px`,
                                  transform: `translateX(${numAlignTranslateX})`,
                                }}
                              />
                            )}
                            <div
                              onPointerDown={(e) =>
                                startDragOverlay(e, (nx, ny) => updateActiveNumBatch({ xMm: nx, yMm: ny }))
                              }
                              onClick={(e) => e.stopPropagation()}
                              title="Kéo thả để di chuyển vị trí số nhảy"
                              className="absolute whitespace-nowrap border border-dashed border-[#087F5B] bg-white/60 px-0.5 cursor-move"
                              style={{
                                left: `${curBatch.xMm * scale}px`,
                                top: `${curBatch.yMm * scale}px`,
                                fontSize: `${fittedPx}px`,
                                lineHeight: 1,
                                color: curBatch.color,
                                fontFamily: numFontMeta.cssFamily,
                                fontWeight: numFontMeta.weight,
                                transform: `translateX(${numAlignTranslateX}) rotate(${-(Number(curBatch.rotate) || 0)}deg)`,
                                transformOrigin: numTransformOrigin,
                              }}
                            >
                              {numSampleText}
                            </div>
                          </>
                        );
                      })()
                    ))}

                  {activeTool === 'numbering' && curBatch?.mode !== 'static' && numSecondEnabled && (
                    <div
                      data-testid="numbering-second-preview"
                      onPointerDown={(e) =>
                        startDragOverlay(e, (nx, ny) => {
                          setNumSecondXmm(nx);
                          setNumSecondYmm(ny);
                        })
                      }
                      onClick={(e) => e.stopPropagation()}
                      className="absolute whitespace-nowrap border border-dashed border-amber-600 bg-amber-50/80 px-0.5 cursor-move"
                      style={{
                        left: `${(Number(numSecondXmm) || 0) * scale}px`,
                        top: `${(Number(numSecondYmm) || 0) * scale}px`,
                        fontSize: `${Math.max(8, ((Number(numSecondFontPt) || 12) / MM_TO_PT) * scale)}px`,
                        lineHeight: 1,
                        color: curBatch.color,
                        fontFamily: numFontMeta.cssFamily,
                        fontWeight: numFontMeta.weight,
                        transform: `translateX(${numAlignTranslateX}) rotate(${-(Number(curBatch.rotate) || 0)}deg)`,
                        transformOrigin: numTransformOrigin,
                      }}
                    >
                      {numSampleText}
                    </div>
                  )}

                  {activeTool === 'vdp' && ranges && layout.compare && layout.current.sample != null &&
                    <img src={pageInfo.pages[layout.current.sample].dataUrl} alt="Mẫu đối chiếu" className="absolute inset-0 w-full h-full opacity-40 pointer-events-none"/>}
                  {activeTool === 'vdp' && !(ranges && (rangePlan.error || pairs.some(([,sample])=>sample===selectedPage) || layout.measuring)) &&
                    vdpFields.map((f) => {
                      const renderedVal = resolveVdpFieldValue(f, previewRow, safeVdpPreviewIdx);
                      const val = renderedVal || (f.template ? f.template : `[${f.col}]`);
                      const isSel = f.id === activeVdpFieldId;
                      const onDragField = (e) => {
                        setActiveVdpFieldId(f.id);
                        startDragOverlay(e, (nx, ny) => {
                          setVdpFields((prev) => prev.map((x) => (x.id === f.id ? { ...x, xMm: nx, yMm: ny } : x)));
                        });
                      };
                      if (f.type === 'barcode') {
                        const bc = encodeBarcode1D(val, f.barcodeSymbology || 'code128');
                        const bW = Math.max(40, (Number(f.barWidthMm) || 38) * scale);
                        const bH = Math.max(18, (Number(f.barHeightMm) || 12) * scale);
                        const showTxt = f.showText !== false;
                        const txtH = showTxt ? Math.max(9, Math.min(13, bH * 0.28)) : 0;
                        const barsH = Math.max(8, bH - txtH - 4);
                        return (
                          <div
                            key={f.id}
                            onPointerDown={onDragField}
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveVdpFieldId(f.id);
                            }}
                            className={`absolute bg-white flex flex-col items-center justify-between px-1 py-0.5 cursor-move ${
                              isSel ? 'ring-2 ring-[#087F5B]' : 'ring-1 ring-slate-300'
                            }`}
                            style={{ left: `${f.xMm * scale}px`, top: `${f.yMm * scale}px`, width: bW, height: bH }}
                          >
                            <svg width="100%" height={barsH} viewBox={`0 0 ${bc.totalCols} 10`} preserveAspectRatio="none">
                              {bc.runs.map(([sx, sw], idx) => (
                                <rect key={idx} x={sx} y={0} width={sw} height={10} fill={f.color || '#000000'} />
                              ))}
                            </svg>
                            {showTxt && (
                              <span
                                className="leading-none truncate max-w-full"
                                style={{
                                  fontSize: `${txtH}px`,
                                  color: f.color || '#000000',
                                  fontFamily: vdpFontMeta.cssFamily,
                                  fontWeight: vdpFontMeta.weight,
                                }}
                              >
                                {bc.text}
                              </span>
                            )}
                          </div>
                        );
                      }
                      if (f.type === 'qr') {
                        const mat = encodeQrMatrix(val);
                        const qrPx = Math.max(18, f.qrSizeMm * scale);
                        const qz = QR_QUIET_ZONE_MODULES;
                        const totalMods = mat.length + qz * 2;
                        return (
                          <div
                            key={f.id}
                            onPointerDown={onDragField}
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveVdpFieldId(f.id);
                            }}
                            className={`absolute bg-white cursor-move ${isSel ? 'ring-2 ring-[#087F5B]' : 'ring-1 ring-slate-300'}`}
                            style={{ left: `${f.xMm * scale}px`, top: `${f.yMm * scale}px`, width: qrPx, height: qrPx }}
                          >
                            <svg width="100%" height="100%" viewBox={`0 0 ${totalMods} ${totalMods}`}>
                              <rect x={0} y={0} width={totalMods} height={totalMods} fill="#ffffff" />
                              {mat.map((row, r) =>
                                row.map((v, c) =>
                                  v === 1 ? (
                                    <rect
                                      key={`${r}-${c}`}
                                      x={c + qz}
                                      y={r + qz}
                                      width={1}
                                      height={1}
                                      fill={f.color || '#17212F'}
                                    />
                                  ) : null
                                )
                              )}
                            </svg>
                          </div>
                        );
                      }
                      const fAlign = f.align || 'left';
                      const fTranslateX = fAlign === 'center' ? '-50%' : fAlign === 'right' ? '-100%' : '0';
                      const fittedPx = computePreviewFittedFontPx(val, f.fontSizePt, f.maxWidthMm, scale, vdpFontMeta);
                      return (
                        <React.Fragment key={f.id}>
                          {Number(f.maxWidthMm) > 0 && isSel && (
                            <div
                              className="absolute pointer-events-none border border-dotted border-sky-500/70 bg-sky-100/15"
                              style={{
                                left: `${f.xMm * scale}px`,
                                top: `${f.yMm * scale}px`,
                                width: `${f.maxWidthMm * scale}px`,
                                height: `${Math.max(12, fittedPx * 1.1)}px`,
                                transform: `translateX(${fTranslateX})`,
                              }}
                            />
                          )}
                          <div
                            onPointerDown={onDragField}
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveVdpFieldId(f.id);
                            }}
                            className={`absolute whitespace-nowrap cursor-move ${
                              isSel ? 'ring-2 ring-[#087F5B] bg-[#DDF5EC]/50' : 'border border-dashed border-slate-400 bg-white/60'
                            }`}
                            style={{
                              left: `${f.xMm * scale}px`,
                              top: `${f.yMm * scale}px`,
                              fontSize: `${fittedPx}px`,
                              lineHeight: 1,
                              color: f.color || '#17212F',
                              fontFamily: vdpFontMeta.cssFamily,
                              fontWeight: vdpFontMeta.weight,
                              transform: `translateX(${fTranslateX})`,
                            }}
                          >
                            {face && f.id === 'serial' && /^\d+$/.test(val)
                              ? <DigitPreview stretch={f.stretch || 1} face={face} value={val} size={f.fontSizePt * scale / MM_TO_PT} max={f.maxWidthMm * scale}/>
                              : val}
                          </div>
                        </React.Fragment>
                      );
                    })}
                </div>
              );
            })()
          )}
        </div>
      </main>

      {/* RIGHT: SETTINGS PANEL (CSS-hidden on collapse/Focus) */}
      <aside
        className={`${
          settingsCollapsed || isFocusMode
            ? 'hidden'
            : 'w-[288px] xl:w-[320px] flex'
        } pk-panel-transition bg-white border-l border-[#E2E8F0] p-3.5 flex-col gap-3 overflow-y-auto h-full shrink-0`}
      >
        <div className="flex items-start justify-between gap-2 border-b border-[#E2E8F0] pb-2">
          <div className="min-w-0">
            <div className="text-[11.5px] font-extrabold text-[#17212F] uppercase truncate">
              {activeTool === 'numbering'
                ? 'Chạy số nhảy tự động'
                : activeTool === 'vdp'
                ? 'Trộn dữ liệu biến đổi (VDP)'
                : activeTool === 'preflight'
                ? 'Preflight chuẩn in'
                : 'Báo giá & Giá thành in'}
            </div>
            <div className="text-[11px] text-[#64748B] mt-0.5">
              {activeTool === 'numbering'
                ? 'Đánh số vé, phiếu bảo hành, hóa đơn & xếp Cut & Stack'
                : activeTool === 'vdp'
                ? 'Đổ danh sách Excel/CSV & mã QR Code vector lên mẫu PDF'
                : activeTool === 'preflight'
                ? 'Quét lỗi kích thước, TrimBox, RGB và vùng an toàn mép cắt'
                : 'Tính nhanh giá vốn & đơn giá bán dựa trên số tờ bình'}
            </div>
          </div>
          {typeof onToggleSettings === 'function' && (
            <button
              type="button"
              onClick={onToggleSettings}
              title="Thu gọn bảng thông số (»)"
              className="w-7 h-7 rounded-md bg-[#F8FAFC] hover:bg-[#DDF5EC] border border-[#E2E8F0] hover:border-[#087F5B]/40 text-[#64748B] hover:text-[#087F5B] flex items-center justify-center cursor-pointer transition-colors shrink-0"
            >
              <PkIcon name="chevronsRight" className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {activeTool === 'numbering' && activeNumBatch && (
          <>
            {numberingValidation.issues.length > 0 && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900 space-y-0.5">
                {numberingValidation.issues.slice(0, 3).map((iss, i) => (
                  <div key={i}>⚠️ {iss.message}</div>
                ))}
              </div>
            )}
            {/* Multi-batch list card (supports multiple templates & static unnumbered copies in one job) */}
            <div className="flex flex-col gap-1.5 p-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs">
              <div className="flex items-center justify-between gap-1">
                <span className="font-bold text-[#17212F]">Danh sách Lô ({numBatches.length})</span>
                <span className="px-1.5 py-0.5 rounded bg-[#DDF5EC] text-[#064E3B] font-mono text-[10px] font-bold">
                  Tổng {totalNumBatchCount} tem
                </span>
              </div>
              <div className="flex flex-col gap-1 max-h-32 overflow-y-auto">
                {numBatches.map((b, idx) => {
                  const isActive = b.id === activeNumBatch.id;
                  const count =
                    b.mode === 'static'
                      ? Math.max(0, parseInt(b.staticCount, 10) || 0)
                      : Math.max(0, Math.floor((b.end - b.start) / Math.max(1, b.step)) + 1);
                  const summary =
                    b.mode === 'static'
                      ? `Không số ×${count}`
                      : `${formatSequentialNumber(b.start, b)}–${formatSequentialNumber(b.end, b)} (${count})`;
                  return (
                    <div
                      key={b.id}
                      onClick={() => setActiveNumBatchId(b.id)}
                      className={`flex items-center justify-between gap-1.5 px-2 py-1 rounded border cursor-pointer text-[11px] transition-colors ${
                        isActive
                          ? 'bg-[#DDF5EC]/70 border-[#087F5B] text-[#064E3B] font-semibold'
                          : 'bg-white border-[#E2E8F0] text-[#475569] hover:bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0 truncate">
                        <span className="font-bold">{b.label || `Lô ${idx + 1}`}</span>
                        <span className="text-[10px] text-[#64748B] ml-1 font-mono">
                          · Tr.{b.pageIndex + 1} · {summary}
                        </span>
                      </div>
                      {numBatches.length > 1 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setNumBatches((prev) => {
                              const next = prev.filter((x) => x.id !== b.id);
                              if (activeNumBatch.id === b.id && next[0]) setActiveNumBatchId(next[0].id);
                              return next;
                            });
                          }}
                          title="Xóa lô này"
                          className="text-rose-500 hover:text-rose-700 font-bold px-1 cursor-pointer shrink-0"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="grid grid-cols-2 gap-1 pt-0.5">
                <button
                  type="button"
                  onClick={() => handleAddNumBatch('numbering')}
                  className="py-1 rounded bg-[#DDF5EC] hover:bg-[#c5ecde] text-[#064E3B] text-[10.5px] font-bold cursor-pointer"
                >
                  + Thêm lô số nhảy
                </button>
                <button
                  type="button"
                  onClick={() => handleAddNumBatch('static')}
                  className="py-1 rounded bg-white hover:bg-slate-100 border border-[#E2E8F0] text-[#17212F] text-[10.5px] font-bold cursor-pointer"
                >
                  + Bản không số
                </button>
              </div>
            </div>

            {/* Active Batch Mode & Template Page */}
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div>
                <label className="text-[10px] text-[#64748B]">Tên lô</label>
                <input
                  type="text"
                  value={activeNumBatch.label}
                  onChange={(e) => updateActiveNumBatch({ label: e.target.value })}
                  className="w-full border border-[#E2E8F0] rounded-md px-2 py-1 text-xs"
                />
              </div>
              <div>
                <label className="text-[10px] text-[#64748B]">Trang phôi PDF</label>
                <select
                  value={activeNumBatch.pageIndex}
                  onChange={(e) => updateActiveNumBatch({ pageIndex: Number(e.target.value) || 0 })}
                  className="w-full border border-[#E2E8F0] rounded-md px-2 py-1 text-xs bg-white font-semibold"
                >
                  {Array.from({ length: Math.max(1, pageInfo?.numPages || 1) }, (_, idx) => (
                    <option key={idx} value={idx}>
                      Trang {idx + 1}
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-span-2 grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() => updateActiveNumBatch({ mode: 'numbering' })}
                  className={`py-1 rounded border text-[11px] font-semibold cursor-pointer ${
                    activeNumBatch.mode !== 'static'
                      ? 'bg-[#087F5B] border-[#087F5B] text-white'
                      : 'bg-white border-[#E2E8F0] text-[#475569]'
                  }`}
                >
                  Chạy số nhảy
                </button>
                <button
                  type="button"
                  onClick={() => updateActiveNumBatch({ mode: 'static' })}
                  className={`py-1 rounded border text-[11px] font-semibold cursor-pointer ${
                    activeNumBatch.mode === 'static'
                      ? 'bg-[#17212F] border-[#17212F] text-white'
                      : 'bg-white border-[#E2E8F0] text-[#475569]'
                  }`}
                >
                  In tĩnh (Không số)
                </button>
              </div>
            </div>

            {activeNumBatch.mode === 'static' ? (
              <div className="p-2.5 rounded-lg bg-slate-50 border border-[#E2E8F0] text-xs flex flex-col gap-1.5">
                <label className="text-[10.5px] font-semibold text-[#17212F]">Số bản in tĩnh (giữ nguyên phôi Trang {activeNumBatch.pageIndex + 1})</label>
                <input
                  type="number"
                  min="1"
                  value={activeNumBatch.staticCount}
                  onChange={(e) => updateActiveNumBatch({ staticCount: Math.max(1, parseInt(e.target.value, 10) || 1) })}
                  className="w-full bg-white border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs"
                />
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <label className="text-[10px] text-[#64748B]">Tiền tố</label>
                  <input type="text" value={activeNumBatch.prefix} onChange={(e) => updateActiveNumBatch({ prefix: e.target.value })} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
                </div>
                <div>
                  <label className="text-[10px] text-[#64748B]">Hậu tố</label>
                  <input type="text" value={activeNumBatch.suffix} onChange={(e) => updateActiveNumBatch({ suffix: e.target.value })} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
                </div>
                <div>
                  <label className="text-[10px] text-[#64748B]">Từ số</label>
                  <input type="number" value={activeNumBatch.start} onChange={(e) => updateActiveNumBatch({ start: parseInt(e.target.value, 10) || 0 })} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
                </div>
                <div>
                  <label className="text-[10px] text-[#64748B]">Đến số</label>
                  <input type="number" value={activeNumBatch.end} onChange={(e) => updateActiveNumBatch({ end: parseInt(e.target.value, 10) || 0 })} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
                </div>
                <div>
                  <label className="text-[10px] text-[#64748B]">Số chữ số (đệm 0)</label>
                  <input type="number" min="1" max="10" value={activeNumBatch.pad} onChange={(e) => updateActiveNumBatch({ pad: parseInt(e.target.value, 10) || 1 })} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
                </div>
                <div>
                  <label className="text-[10px] text-[#64748B]">Bước nhảy</label>
                  <input type="number" min="1" value={activeNumBatch.step} onChange={(e) => updateActiveNumBatch({ step: parseInt(e.target.value, 10) || 1 })} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
                </div>
                <div>
                  <label className="text-[10px] text-[#64748B]">Tọa độ X (mm)</label>
                  <input type="number" step="0.5" value={activeNumBatch.xMm} onChange={(e) => updateActiveNumBatch({ xMm: parseFloat(e.target.value) || 0 })} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
                </div>
                <div>
                  <label className="text-[10px] text-[#64748B]">Tọa độ Y (mm)</label>
                  <input type="number" step="0.5" value={activeNumBatch.yMm} onChange={(e) => updateActiveNumBatch({ yMm: parseFloat(e.target.value) || 0 })} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
                </div>
                <div>
                  <label className="text-[10px] text-[#64748B]">Cỡ chữ (pt · tối đa 300)</label>
                  <input type="number" min="6" max="300" value={activeNumBatch.fontPt} onChange={(e) => updateActiveNumBatch({ fontPt: Math.min(300, Math.max(4, parseFloat(e.target.value) || 12)) })} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
                </div>
                <div>
                  <label className="text-[10px] text-[#64748B]">Khung tối đa (mm · Auto-fit)</label>
                  <input type="number" min="0" step="1" value={activeNumBatch.maxWidthMm || 0} onChange={(e) => updateActiveNumBatch({ maxWidthMm: Math.max(0, parseFloat(e.target.value) || 0) })} title="0 = Không giới hạn; >0 = Tự thu nhỏ cỡ chữ để không tràn khung" className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
                </div>
                <div>
                  <label className="text-[10px] text-[#64748B]">Căn lề</label>
                  <div className="grid grid-cols-3 gap-1">
                    {[
                      { id: 'left', label: 'Trái' },
                      { id: 'center', label: 'Giữa' },
                      { id: 'right', label: 'Phải' },
                    ].map((al) => (
                      <button
                        key={al.id}
                        type="button"
                        onClick={() => updateActiveNumBatch({ align: al.id })}
                        className={`py-1 rounded border text-[10.5px] font-semibold cursor-pointer ${
                          (activeNumBatch.align || 'left') === al.id
                            ? 'bg-[#DDF5EC] border-[#087F5B] text-[#064E3B]'
                            : 'bg-white border-[#E2E8F0] text-[#64748B]'
                        }`}
                      >
                        {al.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="text-[10px] text-[#64748B]">Màu &amp; Xoay</label>
                  <div className="flex gap-1">
                    <input type="color" value={activeNumBatch.color} onChange={(e) => updateActiveNumBatch({ color: e.target.value })} className="w-9 h-8 border border-[#E2E8F0] rounded-md cursor-pointer" />
                    <select value={activeNumBatch.rotate} onChange={(e) => updateActiveNumBatch({ rotate: Number(e.target.value) })} className="flex-1 border border-[#E2E8F0] rounded-md px-1 text-xs">
                      <option value={0}>0°</option>
                      <option value={90}>90°</option>
                      <option value={180}>180°</option>
                      <option value={270}>270°</option>
                    </select>
                  </div>
                </div>
                {numBatches.filter((b) => b.mode === 'numbering').length > 1 && (
                  <div className="col-span-2">
                    <button
                      type="button"
                      onClick={syncPositionToAllNumberingBatches}
                      className="w-full py-1 rounded bg-slate-100 hover:bg-slate-200 border border-[#E2E8F0] text-[#17212F] text-[10.5px] font-semibold cursor-pointer"
                    >
                      Đồng bộ vị trí, cỡ chữ &amp; căn lề sang các lô số nhảy khác
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Shared Font & Pure Black 100% K */}
            <div className="flex flex-col gap-1.5 p-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[10.5px] font-semibold text-[#17212F]">Font chữ (UTF-8 / Nhúng chuẩn RIP)</label>
                <label className="text-[10.5px] font-bold text-[#087F5B] hover:underline cursor-pointer shrink-0">
                  + Nạp .TTF/.OTF
                  <input
                    type="file"
                    accept=".ttf,.otf"
                    className="hidden"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) await handleCustomFontUpload(f, 'numbering');
                    }}
                  />
                </label>
              </div>
              <select
                value={numFontKey}
                onChange={(e) => setNumFontKey(e.target.value)}
                className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 text-xs bg-white"
              >
                {availableFonts.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label}
                  </option>
                ))}
              </select>
              <label className="flex items-center justify-between gap-2 text-[11px] text-[#475569] cursor-pointer pt-0.5">
                <span>Xuất màu đen đơn 100% K (CMYK) chống nhòe</span>
                <input type="checkbox" checked={pureBlackCmyk} onChange={(e) => setPureBlackCmyk(e.target.checked)} />
              </label>
            </div>

            <div className="flex flex-col gap-1.5 p-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#17212F]">Định dạng Barcode 1D</span>
                <select
                  value={numBarcodeSymbology}
                  onChange={(e) => {
                    const v = e.target.value;
                    setNumBarcodeSymbology(v);
                    if (v !== 'none' && activeNumBatch.color === '#dc2626') updateActiveNumBatch({ color: '#000000' });
                  }}
                  className="border border-[#E2E8F0] bg-white rounded-md px-2 py-1 text-xs font-semibold"
                >
                  <option value="none">Chỉ chữ số</option>
                  <option value="code128">Code 128 (Phổ biến)</option>
                  <option value="ean13">EAN-13 (13 số)</option>
                  <option value="code39">Code 39</option>
                </select>
              </div>
              {numBarcodeSymbology !== 'none' && (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[10px] text-[#64748B]">Rộng mã (mm)</label>
                      <input type="number" min="12" value={numBarWidthMm} onChange={(e) => setNumBarWidthMm(parseFloat(e.target.value) || 36)} className="w-full bg-white border border-[#E2E8F0] rounded-md px-2 py-1 font-mono text-xs" />
                    </div>
                    <div>
                      <label className="text-[10px] text-[#64748B]">Cao mã (mm)</label>
                      <input type="number" min="5" value={numBarHeightMm} onChange={(e) => setNumBarHeightMm(parseFloat(e.target.value) || 12)} className="w-full bg-white border border-[#E2E8F0] rounded-md px-2 py-1 font-mono text-xs" />
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-[11px] text-[#475569] cursor-pointer">
                    <input type="checkbox" checked={numBarShowText} onChange={(e) => setNumBarShowText(e.target.checked)} />
                    Hiện dãy số bên dưới mã vạch
                  </label>
                </>
              )}
            </div>

            <label className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-[#F3F5F7] border border-[#E2E8F0] text-xs cursor-pointer">
              <span className="font-semibold text-[#17212F]">Bình chồng cắt (Cut &amp; Stack)</span>
              <input type="checkbox" checked={numCutAndStack} onChange={(e) => setNumCutAndStack(e.target.checked)} />
            </label>

            {numCutAndStack && (
              <div className="grid grid-cols-2 gap-2 text-xs">
                <p className="col-span-2 text-slate-600">Tự xoay 0° / 90° và căn giữa. Đổi khổ phôi sẽ sang tờ mới.</p>
                {stackControls}
                <select value={numSheetKey} onChange={(e) => setNumSheetKey(e.target.value)} className="border border-[#E2E8F0] rounded-md px-2 py-1.5 text-xs">
                  <option value="D330x480">330 × 480 mm</option>
                  <option value="SRA3">SRA3 (320 × 450)</option>
                  <option value="A3">A3 (297 × 420)</option>
                </select>
                <input type="number" min="0" step="0.5" value={numGutterMm} onChange={(e) => setNumGutterMm(parseFloat(e.target.value) || 0)} placeholder="Hở (mm)" className="border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
              </div>
            )}

            {/* 1. Dual Ticket Numbering (Cuống vé + Thân vé) & Perforation Line */}
            <div className="flex flex-col gap-2 p-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs">
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span className="font-semibold text-[#17212F]">In kèm số thứ 2 (Cuống vé / Liên lưu)</span>
                <input
                  type="checkbox"
                  checked={numSecondEnabled}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setNumSecondEnabled(checked);
                    setNumPlaceTarget(checked ? 'second' : 'first');
                  }}
                />
              </label>

              {numSecondEnabled && (
                <>
                  <div className="grid grid-cols-2 gap-1 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setNumPlaceTarget('first')}
                      className={`py-1 rounded border font-semibold cursor-pointer ${
                        numPlaceTarget === 'first'
                          ? 'bg-[#DDF5EC] border-[#087F5B] text-[#064E3B]'
                          : 'bg-white border-[#E2E8F0] text-[#64748B]'
                      }`}
                    >
                      Click đặt Số 1
                    </button>
                    <button
                      type="button"
                      onClick={() => setNumPlaceTarget('second')}
                      className={`py-1 rounded border font-semibold cursor-pointer ${
                        numPlaceTarget === 'second'
                          ? 'bg-amber-50 border-amber-500 text-amber-900'
                          : 'bg-white border-[#E2E8F0] text-[#64748B]'
                      }`}
                    >
                      Click đặt Số 2
                    </button>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    <div>
                      <label className="text-[10px] text-[#64748B]">X2 (mm)</label>
                      <input
                        type="number"
                        step="0.5"
                        value={numSecondXmm}
                        onChange={(e) => setNumSecondXmm(parseFloat(e.target.value) || 0)}
                        className="w-full bg-white border border-[#E2E8F0] rounded-md px-1.5 py-1 font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-[#64748B]">Y2 (mm)</label>
                      <input
                        type="number"
                        step="0.5"
                        value={numSecondYmm}
                        onChange={(e) => setNumSecondYmm(parseFloat(e.target.value) || 0)}
                        className="w-full bg-white border border-[#E2E8F0] rounded-md px-1.5 py-1 font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-[#64748B]">Cỡ 2 (pt)</label>
                      <input
                        type="number"
                        min="5"
                        max="300"
                        value={numSecondFontPt}
                        onChange={(e) => setNumSecondFontPt(parseFloat(e.target.value) || 12)}
                        className="w-full bg-white border border-[#E2E8F0] rounded-md px-1.5 py-1 font-mono text-xs"
                      />
                    </div>
                  </div>
                </>
              )}

              <div className="border-t border-[#E2E8F0] pt-2 flex flex-col gap-1.5">
                <label className="flex items-center justify-between gap-2 cursor-pointer">
                  <span className="font-semibold text-[#17212F]">Kẻ đường cấn răng cưa (Perforation nét đứt)</span>
                  <input
                    type="checkbox"
                    checked={numPerfEnabled}
                    onChange={(e) => setNumPerfEnabled(e.target.checked)}
                  />
                </label>

                {numPerfEnabled && (
                  <div className="grid grid-cols-[1fr_92px] gap-1.5 items-center">
                    <select
                      value={numPerfAxis}
                      onChange={(e) => setNumPerfAxis(e.target.value)}
                      className="min-w-0 bg-white border border-[#E2E8F0] rounded-md px-2 py-1 text-xs"
                    >
                      <option value="vertical">Cấn dọc (Từ trái)</option>
                      <option value="horizontal">Cấn ngang (Từ trên)</option>
                    </select>
                    <div className="flex items-center gap-1 shrink-0">
                      <input
                        type="number"
                        min="0"
                        step="0.5"
                        value={numPerfPosMm}
                        onChange={(e) => setNumPerfPosMm(parseFloat(e.target.value) || 0)}
                        className="w-full min-w-0 bg-white border border-[#E2E8F0] rounded-md px-1.5 py-1 font-mono text-xs"
                        title="Vị trí đường cấn (mm)"
                      />
                      <span className="text-[10px] text-[#64748B] font-mono whitespace-nowrap shrink-0">mm</span>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* 2. Multi-Part Carbonless Forms (Biểu mẫu / Vé nhiều liên) & Slip Sheet (Tờ Mẹc Bìa) */}
            <div className="flex flex-col gap-2 p-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[#17212F]">Biểu mẫu / Vé nhiều liên (NCR)</span>
                <span className="text-[10px] font-mono font-bold text-[#087F5B]">{numRepeatParts} liên/bộ</span>
              </div>
              <div className="grid grid-cols-5 gap-1">
                {[1, 2, 3, 4, 5].map((parts) => (
                  <button
                    key={parts}
                    type="button"
                    onClick={() => setNumRepeatParts(parts)}
                    className={`py-1 rounded border text-[11px] font-semibold cursor-pointer transition-colors ${
                      numRepeatParts === parts
                        ? 'bg-[#087F5B] border-[#087F5B] text-white'
                        : 'bg-white border-[#E2E8F0] text-[#475569] hover:bg-[#DDF5EC]/50'
                    }`}
                  >
                    {parts} liên
                  </button>
                ))}
              </div>

              <div className="border-t border-[#E2E8F0] pt-2 flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#17212F]">Đóng cuốn &amp; Chèn Tờ Mẹc Bìa</span>
                  <input
                    type="number"
                    min="0"
                    step="10"
                    value={numSheetsPerBook}
                    onChange={(e) => setNumSheetsPerBook(Math.max(0, parseInt(e.target.value, 10) || 0))}
                    className="w-16 bg-white border border-[#E2E8F0] rounded px-1.5 py-0.5 font-mono text-[11px] text-right"
                    title="Số tờ mỗi cuốn (0 = Tắt)"
                  />
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {[
                    { val: 0, label: 'Tắt' },
                    { val: 50, label: '50 tờ/cuốn' },
                    { val: 100, label: '100 tờ/cuốn' },
                  ].map((opt) => (
                    <button
                      key={opt.val}
                      type="button"
                      onClick={() => setNumSheetsPerBook(opt.val)}
                      className={`py-1 rounded border text-[10.5px] font-semibold cursor-pointer transition-colors ${
                        numSheetsPerBook === opt.val
                          ? 'bg-amber-500 border-amber-600 text-slate-950'
                          : 'bg-white border-[#E2E8F0] text-[#475569] hover:bg-amber-50'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {numSheetsPerBook > 0 && (
                  <input
                    type="text"
                    value={numOrderCode}
                    onChange={(e) => setNumOrderCode(e.target.value)}
                    placeholder="VD: L2809 - Phiếu Thu 2 Liên"
                    className="w-full bg-white border border-[#E2E8F0] rounded-md px-2 py-1 text-[11px]"
                  />
                )}
              </div>
            </div>

            {/* 3. Chunked RIP Export */}
            <div className="flex flex-col gap-1 text-xs">
              <label className="text-[10px] font-semibold text-[#64748B]">Chia nhỏ file xuất chống treo máy RIP</label>
              <select
                value={exportChunkSizePages}
                onChange={(e) => setExportChunkSizePages(Number(e.target.value) || 0)}
                className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 text-xs bg-white font-semibold text-[#17212F]"
              >
                <option value={0}>Xuất 1 file gộp</option>
                <option value={200}>Tách 200 tờ/file</option>
                <option value={500}>Tách 500 tờ/file</option>
              </select>
            </div>

            <div className="sticky -bottom-3.5 -mx-3.5 px-3.5 py-2.5 mt-auto bg-white border-t border-[#E2E8F0] shadow-[0_-4px_12px_rgba(15,23,42,0.05)] flex flex-col gap-1.5 z-10">
              <button onClick={() => handleExportNumbering('impose')} disabled={loading || !pdfBytes} className="w-full py-2 rounded-lg bg-[#087F5B] hover:bg-[#064E3B] text-white text-xs font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
                Áp dụng &amp; Đưa sang Bình Bài ({totalNumBatchCount} tem)
              </button>
              <button onClick={() => handleExportNumbering('merged')} disabled={loading || !pdfBytes} className="w-full py-2 rounded-lg bg-[#17212F] hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
                Xuất PDF Số Nhảy {numCutAndStack ? '(Cut & Stack)' : `Gộp (${totalNumBatchCount})`}
              </button>
              {numBatches.length > 1 && (
                <button onClick={() => handleExportNumbering('split-batch')} disabled={loading || !pdfBytes} className="w-full py-1.5 rounded-lg bg-white hover:bg-slate-50 border border-[#CBD5E1] text-[#17212F] text-[11px] font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
                  Xuất tách riêng từng Lô ({numBatches.length} file PDF)
                </button>
              )}
            </div>
          </>
        )}

        {activeTool === 'vdp' && (
          <>
            <VdpRangePanel info={pageInfo} pairs={pairs} ranges={ranges} start={startRanges}
              upload={handleVdpDataFileUpload} sourceName={listName} update={changeRanges} active={rangeIndex} summary={summary} error={rangeError} layout={layout}
              plan={rangePlan} useList={useList} setUseList={setUseList} preview={previewRange}
              index={safeVdpPreviewIdx} applyReference={applyReference} stack={vdpCutAndStack}/>
            {!ranges && <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-bold text-[#17212F]">Dữ liệu Excel / CSV ({parsedVdp.rows.length} dòng)</label>
                <label className="text-[11px] font-semibold text-[#087F5B] hover:underline cursor-pointer">
                  + Nạp .XLSX / .CSV
                  <input
                    type="file"
                    accept=".xlsx,.csv,.txt"
                    className="hidden"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) await handleVdpDataFileUpload(f);
                    }}
                  />
                </label>
              </div>
              {!ranges && parsedVdp.rows.length > 0 && (
                <div className="flex flex-col gap-1">
                  {(vdpAudit.missingColumns.length > 0 || vdpAudit.emptyCells.length > 0 || vdpAudit.duplicateIds.length > 0 || vdpAudit.longCells.length > 0) && (
                    <div className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[10px] text-amber-900 space-y-0.5">
                      {vdpAudit.missingColumns.length > 0 && (
                        <div>⚠️ Thiếu cột dữ liệu: {vdpAudit.missingColumns.join(', ')}</div>
                      )}
                      {vdpAudit.emptyCells.length > 0 && (
                        <div>⚠️ {vdpAudit.emptyCells.length} ô trống (vd: dòng {vdpAudit.emptyCells[0].rowNum} · cột {vdpAudit.emptyCells[0].column})</div>
                      )}
                      {vdpAudit.duplicateIds.length > 0 && (
                        <div>⚠️ Trùng mã "{vdpAudit.duplicateIds[0].value}" ở dòng {vdpAudit.duplicateIds[0].rows.join(' & ')}</div>
                      )}
                      {vdpAudit.longCells.length > 0 && (
                        <div>⚠️ {vdpAudit.longCells.length} chuỗi dài có nguy cơ tràn khung (vd: dòng {vdpAudit.longCells[0].rowNum})</div>
                      )}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-1 text-[10px]">
                    {vdpAudit.sampleIndices.shortestIdx >= 0 && (
                      <button type="button" onClick={() => setVdpPreviewRow(vdpAudit.sampleIndices.shortestIdx)} className="px-1.5 py-0.5 rounded border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#334155] cursor-pointer">
                        Mẫu ngắn nhất (#{vdpAudit.sampleIndices.shortestIdx + 1})
                      </button>
                    )}
                    {vdpAudit.sampleIndices.longestIdx >= 0 && (
                      <button type="button" onClick={() => setVdpPreviewRow(vdpAudit.sampleIndices.longestIdx)} className="px-1.5 py-0.5 rounded border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#334155] cursor-pointer">
                        Mẫu dài nhất (#{vdpAudit.sampleIndices.longestIdx + 1})
                      </button>
                    )}
                    {vdpAudit.sampleIndices.vietnameseSampleIdx >= 0 && (
                      <button type="button" onClick={() => setVdpPreviewRow(vdpAudit.sampleIndices.vietnameseSampleIdx)} className="px-1.5 py-0.5 rounded border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#334155] cursor-pointer">
                        Có dấu TV (#{vdpAudit.sampleIndices.vietnameseSampleIdx + 1})
                      </button>
                    )}
                  </div>
                </div>
              )}
              {vdpImportedData ? (
                <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md bg-[#DDF5EC] border border-[#087F5B]/30 text-[11px]">
                  <div className="min-w-0">
                    <div className="font-bold text-[#064E3B] truncate">{vdpImportedData.fileName}</div>
                    <div className="text-[10px] text-[#064E3B]/80">
                      {vdpImportedData.rows.length} dòng · {vdpImportedData.headers.length} cột
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {setListName('');setVdpImportedData(null);}}
                    className="px-2 py-1 rounded bg-white border border-[#087F5B]/30 text-[#064E3B] text-[10px] font-semibold cursor-pointer shrink-0"
                  >
                    Nhập tay
                  </button>
                </div>
              ) : (
                <textarea
                  rows={4}
                  value={vdpRawText}
                  onChange={(e) => {setListName('');setVdpRawText(e.target.value);}}
                  className="w-full border border-[#E2E8F0] rounded-md p-2 text-[11px] font-mono bg-[#F8FAFC]"
                />
              )}
            </div>}

            {!ranges && parsedVdp.rows.length > 0 && (
              <div className="flex items-center justify-between bg-[#F3F5F7] px-2.5 py-1.5 rounded-md text-xs">
                <span className="text-[#64748B]">Xem trước dòng:</span>
                <div className="flex items-center gap-1.5 font-mono">
                  <button onClick={() => setVdpPreviewRow((r) => Math.max(0, r - 1))} className="px-2 py-0.5 bg-white border border-[#E2E8F0] rounded cursor-pointer">‹</button>
                  <span className="font-bold text-[#087F5B]">{safeVdpPreviewIdx + 1}/{parsedVdp.rows.length}</span>
                  <button onClick={() => setVdpPreviewRow((r) => Math.min(parsedVdp.rows.length - 1, r + 1))} className="px-2 py-0.5 bg-white border border-[#E2E8F0] rounded cursor-pointer">›</button>
                </div>
              </div>
            )}

            {/* Multi-template PDF page switching by Excel column (BIB chạy bộ / Đa mẫu) */}
            {!ranges && pageInfo && pageInfo.numPages > 1 && (
              <div className="flex flex-col gap-1.5 p-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs">
                <div className="flex items-center justify-between gap-1">
                  <span className="font-bold text-[#17212F]">Đổi phôi nền theo cột Excel (BIB / Đa mẫu)</span>
                  <span className="text-[10px] font-mono text-[#087F5B] font-bold">{pageInfo.numPages} phôi</span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <div>
                    <label className="text-[9.5px] text-[#64748B]">Phôi mặc định</label>
                    <select
                      value={vdpDefaultPageIndex}
                      onChange={(e) => setVdpDefaultPageIndex(Number(e.target.value) || 0)}
                      className="w-full border border-[#E2E8F0] rounded px-1.5 py-1 text-[11px] bg-white"
                    >
                      {Array.from({ length: pageInfo.numPages }, (_, idx) => (
                        <option key={idx} value={idx}>
                          Trang {idx + 1}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[9.5px] text-[#64748B]">Cột chọn phôi</label>
                    <select
                      value={vdpPageColumn}
                      onChange={(e) => {
                        const col = e.target.value;
                        setVdpPageColumn(col);
                        if (col) {
                          const nextMap = {};
                          const seen = [];
                          for (const r of parsedVdp.rows) {
                            const val = String(r?.[col] ?? '').trim();
                            if (val && !seen.includes(val)) seen.push(val);
                            if (seen.length >= 16) break;
                          }
                          seen.forEach((val, idx) => {
                            nextMap[val] = resolveVdpTemplatePageIndex({ [col]: val }, {
                              pageColumn: col,
                              totalPages: pageInfo.numPages,
                              defaultPageIndex: idx % pageInfo.numPages,
                            });
                          });
                          setVdpPageMap(nextMap);
                        }
                      }}
                      className="w-full border border-[#E2E8F0] rounded px-1.5 py-1 text-[11px] bg-white"
                    >
                      <option value="">Không dùng (1 phôi)</option>
                      {parsedVdp.headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                {vdpPageColumn && vdpUniquePageValues.length > 0 && (
                  <div className="flex flex-col gap-1 pt-1 border-t border-[#E2E8F0] max-h-28 overflow-y-auto">
                    {vdpUniquePageValues.map((val) => (
                      <div key={val} className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="truncate font-mono text-[#17212F] font-semibold" title={val}>
                          {val}
                        </span>
                        <select
                          value={resolveVdpTemplatePageIndex({ [vdpPageColumn]: val }, {
                            pageColumn: vdpPageColumn,
                            pageMap: vdpPageMap,
                            defaultPageIndex: vdpDefaultPageIndex,
                            totalPages: pageInfo.numPages,
                          })}
                          onChange={(e) =>
                            setVdpPageMap((prev) => ({ ...prev, [val]: Number(e.target.value) || 0 }))
                          }
                          className="border border-[#E2E8F0] rounded px-1.5 py-0.5 text-[10.5px] bg-white shrink-0"
                        >
                          {Array.from({ length: pageInfo.numPages }, (_, idx) => (
                            <option key={idx} value={idx}>
                              Trang {idx + 1}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-col gap-1.5 p-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[10.5px] font-semibold text-[#17212F]">Font chữ (UTF-8 / Nhúng chuẩn RIP)</label>
                <label className="text-[10.5px] font-bold text-[#087F5B] hover:underline cursor-pointer shrink-0">
                  + Nạp .TTF/.OTF
                  <input
                    type="file"
                    accept=".ttf,.otf"
                    className="hidden"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) await handleCustomFontUpload(f, 'vdp');
                    }}
                  />
                </label>
              </div>
              <select
                value={ranges && reference ? 'reference' : vdpFontKey}
                onChange={(e) => setVdpFontKey(e.target.value)}
                className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 text-xs bg-white"
              >
                {ranges && reference && <option value="reference">{reference.name} · Số theo PDF</option>}
                {availableFonts.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label}
                  </option>
                ))}
              </select>
              <label className="flex items-center justify-between gap-2 text-[11px] text-[#475569] cursor-pointer pt-0.5">
                <span>Xuất màu đen đơn 100% K (CMYK) chống nhòe</span>
                <input type="checkbox" checked={pureBlackCmyk} onChange={(e) => setPureBlackCmyk(e.target.checked)} />
              </label>
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-xs font-bold text-[#17212F] whitespace-nowrap truncate min-w-0">Trường dữ liệu</span>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  onClick={() => {
                    const id = `f-${Date.now()}`;
                    setVdpFields((p) => [...p, { id, type: 'text', col: parsedVdp.headers[0] || '', template: '', xMm: 20, yMm: 20, fontSizePt: 11, align: 'left', maxWidthMm: 0, color: '#17212F', qrSizeMm: 16 }]);
                    setActiveVdpFieldId(id);
                  }}
                  className="px-2 py-1 rounded bg-[#DDF5EC] text-[#064E3B] text-[10px] font-bold whitespace-nowrap shrink-0 cursor-pointer"
                >
                  + Chữ
                </button>
                <button
                  onClick={() => {
                    const id = `qr-${Date.now()}`;
                    setVdpFields((p) => [...p, { id, type: 'qr', col: parsedVdp.headers[parsedVdp.headers.length - 1] || '', template: '', xMm: 50, yMm: 15, fontSizePt: 11, align: 'left', maxWidthMm: 0, color: '#17212F', qrSizeMm: 16 }]);
                    setActiveVdpFieldId(id);
                  }}
                  className="px-2 py-1 rounded bg-[#F3F5F7] border border-[#E2E8F0] text-[#17212F] text-[10px] font-bold whitespace-nowrap shrink-0 cursor-pointer"
                >
                  + QR
                </button>
                <button
                  onClick={() => {
                    const id = `bar-${Date.now()}`;
                    setVdpFields((p) => [
                      ...p,
                      {
                        id,
                        type: 'barcode',
                        col: parsedVdp.headers[0] || '',
                        template: '',
                        xMm: 15,
                        yMm: 36,
                        barcodeSymbology: 'code128',
                        barWidthMm: 38,
                        barHeightMm: 12,
                        showText: true,
                        color: '#000000',
                      },
                    ]);
                    setActiveVdpFieldId(id);
                  }}
                  className="px-2 py-1 rounded bg-[#17212F] text-white text-[10px] font-bold whitespace-nowrap shrink-0 cursor-pointer"
                >
                  + Barcode
                </button>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              {vdpFields.map((f) => {
                const active = f.id === activeVdpFieldId;
                return (
                  <div
                    key={f.id}
                    onClick={() => setActiveVdpFieldId(f.id)}
                    className={`p-2 rounded-lg border text-xs cursor-pointer flex flex-col gap-1.5 ${
                      active ? 'border-[#087F5B] bg-[#DDF5EC]/30' : 'border-[#E2E8F0] bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 text-[10px] font-bold">
                        {f.type === 'qr' ? 'QR' : f.type === 'barcode' ? 'BAR' : 'TEXT'}
                      </span>
                      <select
                        value={f.col}
                        onChange={(e) => setVdpFields((p) => p.map((x) => (x.id === f.id ? { ...x, col: e.target.value } : x)))}
                        className="flex-1 border border-[#E2E8F0] rounded px-1.5 py-0.5 text-xs bg-white"
                      >
                        {parsedVdp.headers.map((h) => (
                          <option key={h} value={h}>{h}</option>
                        ))}
                      </select>
                      <button hidden={f.id === 'serial'}
                        onClick={(e) => {
                          e.stopPropagation();
                          setVdpFields((p) => p.filter((x) => x.id !== f.id));
                        }}
                        className="text-rose-500 font-bold px-1 cursor-pointer"
                      >
                        ×
                      </button>
                    </div>
                    {active && (
                      <>
                        <div className="grid grid-cols-3 gap-1.5 text-[11px] font-mono">
                          <label className="flex flex-col gap-0.5">
                            <span className="text-[9px] font-sans text-[#64748B]">X (mm)</span>
                            <input type="number" step="0.5" value={Number(f.xMm.toFixed(3))} onChange={(e) => setVdpFields((p) => p.map((x) => (x.id === f.id ? { ...x, xMm: parseFloat(e.target.value) || 0 } : x)))} className="w-full border border-[#E2E8F0] rounded px-1.5 py-0.5 bg-white" title="X mm" />
                          </label>
                          <label className="flex flex-col gap-0.5">
                            <span className="text-[9px] font-sans text-[#64748B]">Y (mm)</span>
                            <input type="number" step="0.5" value={Number(f.yMm.toFixed(3))} onChange={(e) => setVdpFields((p) => p.map((x) => (x.id === f.id ? { ...x, yMm: parseFloat(e.target.value) || 0 } : x)))} className="w-full border border-[#E2E8F0] rounded px-1.5 py-0.5 bg-white" title="Y mm" />
                          </label>
                          {f.type === 'qr' ? (
                            <label className="flex flex-col gap-0.5">
                              <span className="text-[9px] font-sans text-[#64748B]">Cỡ QR (mm)</span>
                              <input type="number" min="6" step="0.5" value={f.qrSizeMm} onChange={(e) => setVdpFields((p) => p.map((x) => (x.id === f.id ? { ...x, qrSizeMm: parseFloat(e.target.value) || 12 } : x)))} className="w-full border border-[#E2E8F0] rounded px-1.5 py-0.5 bg-white" title="Cỡ QR mm" />
                            </label>
                          ) : f.type === 'barcode' ? (
                            <label className="flex flex-col gap-0.5">
                              <span className="text-[9px] font-sans text-[#64748B]">Rộng (mm)</span>
                              <input type="number" min="12" step="0.5" value={f.barWidthMm || 38} onChange={(e) => setVdpFields((p) => p.map((x) => (x.id === f.id ? { ...x, barWidthMm: parseFloat(e.target.value) || 38 } : x)))} className="w-full border border-[#E2E8F0] rounded px-1.5 py-0.5 bg-white" title="Rộng mã mm" />
                            </label>
                          ) : (
                            <label className="flex flex-col gap-0.5">
                              <span className="text-[9px] font-sans text-[#64748B]">Cỡ chữ (pt)</span>
                              <input type="number" min="5" max="300" step="0.5" value={Number(f.fontSizePt.toFixed(3))} onChange={(e) => setVdpFields((p) => p.map((x) => (x.id === f.id ? { ...x, fontSizePt: Math.min(300, Math.max(4, parseFloat(e.target.value) || 10)) } : x)))} className="w-full border border-[#E2E8F0] rounded px-1.5 py-0.5 bg-white" title="Cỡ chữ pt (tối đa 300pt)" />
                            </label>
                          )}
                        </div>
                        {f.type === 'text' && (
                          <div className="grid grid-cols-[1fr_76px_34px] gap-1.5 items-end text-[11px]">
                            <div className="flex flex-col gap-0.5">
                              <span className="text-[9px] text-[#64748B]">Căn lề</span>
                              <div className="grid grid-cols-3 gap-0.5">
                                {[
                                  { id: 'left', label: 'T' },
                                  { id: 'center', label: 'G' },
                                  { id: 'right', label: 'P' },
                                ].map((al) => (
                                  <button
                                    key={al.id}
                                    type="button"
                                    onClick={() => setVdpFields((p) => p.map((x) => (x.id === f.id ? { ...x, align: al.id } : x)))}
                                    title={al.id === 'left' ? 'Căn trái' : al.id === 'center' ? 'Căn giữa' : 'Căn phải'}
                                    className={`py-0.5 rounded border text-[10px] font-bold cursor-pointer ${
                                      (f.align || 'left') === al.id
                                        ? 'bg-[#087F5B] border-[#087F5B] text-white'
                                        : 'bg-white border-[#E2E8F0] text-[#64748B]'
                                    }`}
                                  >
                                    {al.label}
                                  </button>
                                ))}
                              </div>
                            </div>
                            <label className="flex flex-col gap-0.5 font-mono">
                              <span className="text-[9px] font-sans text-[#64748B]">Khung (mm)</span>
                              <input
                                type="number"
                                min="0"
                                step="1"
                                value={f.maxWidthMm || 0}
                                onChange={(e) => setVdpFields((p) => p.map((x) => (x.id === f.id ? { ...x, maxWidthMm: Math.max(0, parseFloat(e.target.value) || 0) } : x)))}
                                title="Khung tối đa mm (Auto-fit thu nhỏ chữ nếu dài)"
                                className="w-full border border-[#E2E8F0] rounded px-1.5 py-0.5 bg-white"
                              />
                            </label>
                            <label className="flex flex-col gap-0.5">
                              <span className="text-[9px] text-[#64748B]">Màu</span>
                              <input
                                type="color"
                                value={f.color || '#17212F'}
                                onChange={(e) => setVdpFields((p) => p.map((x) => (x.id === f.id ? { ...x, color: e.target.value } : x)))}
                                className="w-8 h-6 border border-[#E2E8F0] rounded cursor-pointer bg-white"
                              />
                            </label>
                          </div>
                        )}
                        <div className="flex flex-col gap-0.5">
                          <label className="text-[10px] text-[#64748B]">Mẫu ghép (tuỳ chọn, để trống = cột đã chọn)</label>
                          <input
                            type="text"
                            disabled={f.id === 'serial'} value={f.template || ''}
                            onChange={(e) => setVdpFields((p) => p.map((x) => (x.id === f.id ? { ...x, template: e.target.value } : x)))}
                            placeholder={`VD: {{stt}} - {{${f.col || 'HoTen'}}}`}
                            className="w-full border border-[#E2E8F0] rounded px-1.5 py-1 text-[11px] font-mono bg-white"
                          />
                        </div>
                        {f.type === 'barcode' && (
                          <div className="flex flex-col gap-1.5 pt-1 border-t border-slate-200/70">
                            <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                              <select
                                value={f.barcodeSymbology || 'code128'}
                                onChange={(e) => setVdpFields((p) => p.map((x) => (x.id === f.id ? { ...x, barcodeSymbology: e.target.value } : x)))}
                                className="border border-[#E2E8F0] rounded px-1.5 py-0.5 bg-white"
                              >
                                <option value="code128">Code 128</option>
                                <option value="ean13">EAN-13</option>
                                <option value="code39">Code 39</option>
                              </select>
                              <input
                                type="number"
                                min="5"
                                value={f.barHeightMm || 12}
                                onChange={(e) => setVdpFields((p) => p.map((x) => (x.id === f.id ? { ...x, barHeightMm: parseFloat(e.target.value) || 12 } : x)))}
                                className="border border-[#E2E8F0] rounded px-1.5 py-0.5 bg-white font-mono"
                                title="Cao mã mm"
                              />
                            </div>
                            <label className="flex items-center gap-1.5 text-[11px] text-[#475569] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={f.showText !== false}
                                onChange={(e) => setVdpFields((p) => p.map((x) => (x.id === f.id ? { ...x, showText: e.target.checked } : x)))}
                              />
                              Hiện chữ dưới mã vạch
                            </label>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>

            <label className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-[#F3F5F7] border border-[#E2E8F0] text-xs cursor-pointer">
              <span className="font-semibold text-[#17212F]">Xếp theo chồng (Cut &amp; Stack)</span>
              <input type="checkbox" checked={vdpCutAndStack} onChange={(e) => setVdpCutAndStack(e.target.checked)} />
            </label>

            {vdpCutAndStack && (
              <div className="grid grid-cols-2 gap-2 text-xs">
                <p className="col-span-2 text-slate-600">Tự xoay 0° / 90° và căn giữa. Đổi khổ phôi sẽ sang tờ mới.</p>
                {stackControls}
                <select value={vdpSheetKey} onChange={(e) => setVdpSheetKey(e.target.value)} className="border border-[#E2E8F0] rounded-md px-2 py-1.5 text-xs">
                  <option value="D330x480">330 × 480 mm</option>
                  <option value="SRA3">SRA3 (320 × 450)</option>
                  <option value="A3">A3 (297 × 420)</option>
                </select>
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  value={vdpGutterMm}
                  onChange={(e) => setVdpGutterMm(parseFloat(e.target.value) || 0)}
                  placeholder="Hở (mm)"
                  className="border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs"
                />
              </div>
            )}

            <details className="text-xs">
            <summary className="cursor-pointer py-2 font-semibold">Nâng cao · Liên NCR, tờ chèn và chia file</summary>
            <div className="flex flex-col gap-2 p-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[#17212F]">Số liên lặp mỗi dòng (NCR)</span>
                <span className="text-[10px] font-mono font-bold text-[#087F5B]">{vdpRepeatParts} liên</span>
              </div>
              <div className="grid grid-cols-5 gap-1">
                {[1, 2, 3, 4, 5].map((parts) => (
                  <button
                    key={parts}
                    type="button"
                    onClick={() => setVdpRepeatParts(parts)}
                    className={`py-1 rounded border text-[11px] font-semibold cursor-pointer transition-colors ${
                      vdpRepeatParts === parts
                        ? 'bg-[#087F5B] border-[#087F5B] text-white'
                        : 'bg-white border-[#E2E8F0] text-[#475569] hover:bg-[#DDF5EC]/50'
                    }`}
                  >
                    {parts} liên
                  </button>
                ))}
              </div>

              <div className="border-t border-[#E2E8F0] pt-2 flex flex-col gap-1.5">
                <span className="font-semibold text-[#17212F]">Đóng cuốn &amp; Chèn Tờ Mẹc Bìa</span>
                <div className="grid grid-cols-3 gap-1">
                  {[
                    { val: 0, label: 'Tắt' },
                    { val: 50, label: '50 tờ/cuốn' },
                    { val: 100, label: '100 tờ/cuốn' },
                  ].map((opt) => (
                    <button
                      key={opt.val}
                      type="button"
                      onClick={() => setNumSheetsPerBook(opt.val)}
                      className={`py-1 rounded border text-[10.5px] font-semibold cursor-pointer transition-colors ${
                        numSheetsPerBook === opt.val
                          ? 'bg-amber-500 border-amber-600 text-slate-950'
                          : 'bg-white border-[#E2E8F0] text-[#475569] hover:bg-amber-50'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {numSheetsPerBook > 0 && (
                  <input
                    type="text"
                    value={numOrderCode}
                    onChange={(e) => setNumOrderCode(e.target.value)}
                    placeholder="VD: L2809 - Phiếu Thu 2 Liên"
                    className="w-full bg-white border border-[#E2E8F0] rounded-md px-2 py-1 text-[11px]"
                  />
                )}
              </div>
            </div>

            <div className="flex flex-col gap-1 text-xs">
              <label className="text-[10px] font-semibold text-[#64748B]">Chia nhỏ file xuất chống treo máy RIP</label>
              <select
                value={exportChunkSizePages}
                onChange={(e) => setExportChunkSizePages(Number(e.target.value) || 0)}
                className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 text-xs bg-white font-semibold text-[#17212F]"
              >
                <option value={0}>Xuất 1 file gộp</option>
                <option value={200}>Tách 200 tờ/file</option>
                <option value={500}>Tách 500 tờ/file</option>
              </select>
            </div>

            </details>
            <div className="sticky -bottom-3.5 -mx-3.5 px-3.5 py-2.5 mt-auto bg-white border-t border-slate-200 after:absolute after:top-full after:inset-x-0 after:h-3 after:bg-white shadow-[0_-4px_12px_rgba(15,23,42,0.05)] flex flex-col gap-1.5 z-10 text-xs">
              {ranges && (rangeError ? <p role="alert" className="text-rose-700">{rangeError}</p> :
                <strong>{parsedVdp.rows.length*vdpRepeatParts} tem · {summary.sheets} tờ in{summary.inserts>0 && ' + '+summary.inserts+' tờ chèn = '+summary.total+' trang PDF'}</strong>)}
              <button onClick={() => handleExportVdp(false)} disabled={loading || !pdfBytes || !!rangeError || !parsedVdp.rows.length} className="w-full py-2.5 rounded-lg bg-[#087F5B] hover:bg-[#064E3B] text-white font-semibold cursor-pointer disabled:opacity-40">
                Xuất PDF VDP {vdpCutAndStack ? '(Cut & Stack)' : '('+parsedVdp.rows.length*vdpRepeatParts+' trang)'}
              </button>
              <button onClick={() => handleExportVdp(true)} disabled={loading || !pdfBytes || !!rangeError || !parsedVdp.rows.length} className="text-slate-700 cursor-pointer disabled:opacity-40">
                Chuyển từng tem sang Bình Bài
              </button>
            </div>
          </>
        )}

        {activeTool === 'preflight' && (
          <div className="flex flex-col gap-2.5 text-xs text-[#64748B]">
            <p>Công cụ tự động kiểm tra:</p>
            <ul className="list-disc pl-4 space-y-1">
              <li>Kích thước đồng nhất giữa các trang</li>
              <li>Tình trạng thiếu TrimBox / Bleed</li>
              <li>Phát hiện màu RGB trong lệnh vẽ PDF</li>
              <li>Chi tiết đồ họa quá sát mép cắt (&lt;2.5 mm)</li>
            </ul>
            <label className="mt-2 w-full py-2 rounded-lg bg-[#087F5B] hover:bg-[#064E3B] text-white text-xs font-semibold text-center cursor-pointer">
              Chọn file PDF khác để kiểm tra
              <input type="file" accept=".pdf,application/pdf" className="hidden" onChange={(e) => handleUpload(e.target.files?.[0])} />
            </label>
          </div>
        )}

        {activeTool === 'quote' && (
          <>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div>
                <label className="text-[10px] text-[#64748B]">Số lượng cần in (SP)</label>
                <input type="number" min="1" value={quoteQty} onChange={(e) => setQuoteQty(Math.max(1, parseInt(e.target.value, 10) || 1))} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono font-bold" />
              </div>
              <div>
                <label className="text-[10px] text-[#64748B]">Số mặt in</label>
                <select value={duplexSides} onChange={(e) => setDuplexSides(Number(e.target.value))} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5">
                  <option value={1}>1 Mặt</option>
                  <option value={2}>2 Mặt</option>
                </select>
              </div>
              <div>
                <label className="text-[10px] text-[#64748B]">Giá giấy (đ/tờ)</label>
                <input type="number" step="100" value={paperCostPerSheet} onChange={(e) => setPaperCostPerSheet(Math.max(0, parseInt(e.target.value, 10) || 0))} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono" />
              </div>
              <div>
                <label className="text-[10px] text-[#64748B]">Công in (đ/mặt)</label>
                <input type="number" step="100" value={printCostPerSide} onChange={(e) => setPrintCostPerSide(Math.max(0, parseInt(e.target.value, 10) || 0))} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono" />
              </div>
              <div>
                <label className="text-[10px] text-[#64748B]">Cán màng</label>
                <select value={laminationType} onChange={(e) => setLaminationType(e.target.value)} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5">
                  <option value="none">Không cán</option>
                  <option value="matte">Cán mờ</option>
                  <option value="gloss">Cán bóng</option>
                </select>
              </div>
              <div>
                <label className="text-[10px] text-[#64748B]">Giá cán (đ/tờ)</label>
                <input type="number" step="100" disabled={laminationType === 'none'} value={lamCostPerSheet} onChange={(e) => setLamCostPerSheet(Math.max(0, parseInt(e.target.value, 10) || 0))} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono disabled:bg-slate-50" />
              </div>
              <div>
                <label className="text-[10px] text-[#64748B]">Gia công (Xén/Bế)</label>
                <input type="number" step="10000" value={finishingCost} onChange={(e) => setFinishingCost(Math.max(0, parseInt(e.target.value, 10) || 0))} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono" />
              </div>
              <div>
                <label className="text-[10px] text-[#64748B]">Bù hao (%) / Lãi (%)</label>
                <div className="flex gap-1">
                  <input type="number" min="0" value={wastePct} onChange={(e) => setWastePct(Math.max(0, parseFloat(e.target.value) || 0))} className="w-1/2 border border-[#E2E8F0] rounded-md px-1.5 py-1.5 font-mono" />
                  <input type="number" min="0" value={profitPct} onChange={(e) => setProfitPct(Math.max(0, parseFloat(e.target.value) || 0))} className="w-1/2 border border-[#E2E8F0] rounded-md px-1.5 py-1.5 font-mono" />
                </div>
              </div>
            </div>

            <div className="mt-auto pt-3 border-t border-[#E2E8F0]">
              <button disabled={!resultQuote}
                onClick={() => {
                  const msg = `BÁO GIÁ IN ẤN (PrintKit)\n- Số lượng: ${quoteQty.toLocaleString('vi-VN')} sp (${itemsPerSheet} con/tờ)\n- Tổng tiền: ${formatVnd(sellPrice)} (${formatVnd(unitSellPrice)}/sp)`;
                  navigator.clipboard?.writeText(msg);
                  setCopiedQuote(true);
                  setTimeout(() => setCopiedQuote(false), 2000);
                }}
                className="w-full py-2.5 rounded-lg bg-[#087F5B] hover:bg-[#064E3B] text-white text-xs font-semibold cursor-pointer"
              >
                {copiedQuote ? 'Đã sao chép báo giá!' : 'Sao chép báo giá gửi khách'}
              </button>
            </div>
          </>
        )}
      </aside>
    </div>
  );
}
