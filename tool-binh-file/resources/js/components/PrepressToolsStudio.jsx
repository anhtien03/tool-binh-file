import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PDFDocument, degrees, rgb } from 'pdf-lib';
import { MM_TO_PT, PAPER_SIZES } from '../engine/impositionEngine';
import {
  DEFAULT_PDF_FONT_KEY,
  PDF_FONT_CATALOG,
  buildPdfFontFaceCss,
  embedVietnameseFont,
  getPdfFontMeta,
  normalizeVietnamesePdfText,
} from '../engine/pdfFontRegistry';
import {
  QR_QUIET_ZONE_MODULES,
  encodeBarcode1D,
  encodeQrMatrix,
  parseExcelFile,
  parseTabularData,
  renderVdpTemplate,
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

async function splitPdfDocIntoRipChunks(outDoc, { chunkSizePages = 0, baseFileName = 'Output.pdf', onProgress } = {}) {
  const totalPages = outDoc.getPageCount();
  const maxChunk = Math.max(0, parseInt(chunkSizePages, 10) || 0);
  const cleanStem = String(baseFileName || 'Output.pdf').replace(/\.pdf$/i, '');

  if (maxChunk <= 0 || totalPages <= maxChunk) {
    const bytes = await outDoc.save();
    return [
      {
        partIndex: 1,
        totalParts: 1,
        startPage: 1,
        endPage: totalPages,
        fileName: `${cleanStem}.pdf`,
        bytes,
      },
    ];
  }

  const totalParts = Math.ceil(totalPages / maxChunk);
  const chunks = [];
  for (let p = 0; p < totalParts; p++) {
    const startIdx = p * maxChunk;
    const endIdx = Math.min(totalPages, startIdx + maxChunk);
    const indices = [];
    for (let i = startIdx; i < endIdx; i++) indices.push(i);

    const partTag = String(p + 1).padStart(2, '0');
    const fileName = `${cleanStem}_Phan_${partTag}.pdf`;
    if (typeof onProgress === 'function') {
      onProgress({
        partIndex: p + 1,
        totalParts,
        startPage: startIdx + 1,
        endPage: endIdx,
        fileName,
      });
    }

    const partDoc = await PDFDocument.create();
    const copiedPages = await partDoc.copyPages(outDoc, indices);
    for (const pg of copiedPages) {
      partDoc.addPage(pg);
    }
    const bytes = await partDoc.save();
    chunks.push({
      partIndex: p + 1,
      totalParts,
      startPage: startIdx + 1,
      endPage: endIdx,
      fileName,
      bytes,
    });
  }
  return chunks;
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
  settingsCollapsed = false,
  onToggleSettings,
  isFocusMode = false,
  onToggleFocusMode,
}) {
  const [sourceFile, setSourceFile] = useState(null);
  const [pdfBytes, setPdfBytes] = useState(null);
  const [pageInfo, setPageInfo] = useState(null); // { widthMm, heightMm, dataUrl, numPages, pagesMeta }
  const [loading, setLoading] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [error, setError] = useState(null);
  const [zoom, setZoom] = useState(1.0);

  // 1. Numbering state
  const [numPrefix, setNumPrefix] = useState('No. ');
  const [numStart, setNumStart] = useState(1);
  const [numEnd, setNumEnd] = useState(100);
  const [numPad, setNumPad] = useState(5);
  const [numSuffix, setNumSuffix] = useState('');
  const [numStep, setNumStep] = useState(1);
  const [numFontPt, setNumFontPt] = useState(14);
  const [numFontKey, setNumFontKey] = useState(DEFAULT_PDF_FONT_KEY);
  const [numColor, setNumColor] = useState('#dc2626');
  const [numRotate, setNumRotate] = useState(0);
  const [numXmm, setNumXmm] = useState(15);
  const [numYmm, setNumYmm] = useState(12);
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

  // 2. VDP state
  const [vdpRawText, setVdpRawText] = useState(SAMPLE_CSV);
  const [vdpImportedData, setVdpImportedData] = useState(null); // { fileName, headers, rows } | null
  const [vdpPreviewRow, setVdpPreviewRow] = useState(0);
  const [vdpFontKey, setVdpFontKey] = useState(DEFAULT_PDF_FONT_KEY);
  const [vdpCutAndStack, setVdpCutAndStack] = useState(false);
  const [vdpSheetKey, setVdpSheetKey] = useState('D330x480');
  const [vdpGutterMm, setVdpGutterMm] = useState(2);
  const [vdpRepeatParts, setVdpRepeatParts] = useState(1);
  const [vdpFields, setVdpFields] = useState([
    { id: 'f1', type: 'text', col: 'HoTen', template: '', xMm: 14, yMm: 18, fontSizePt: 13, color: '#17212F', qrSizeMm: 18 },
    { id: 'f2', type: 'text', col: 'MaThe', template: '', xMm: 14, yMm: 28, fontSizePt: 10, color: '#087F5B', qrSizeMm: 18 },
    { id: 'f3', type: 'qr', col: 'LinkQR', template: '', xMm: 78, yMm: 14, fontSizePt: 11, color: '#17212F', qrSizeMm: 18 },
  ]);
  const [activeVdpFieldId, setActiveVdpFieldId] = useState('f1');

  // 3. Preflight report state
  const [preflightReport, setPreflightReport] = useState(null);
  const panViewport = useDragPan();

  // 4. Print Quote state
  const [quoteQty, setQuoteQty] = useState(1000);
  const [paperCostPerSheet, setPaperCostPerSheet] = useState(1800);
  const [printCostPerSide, setPrintCostPerSide] = useState(1200);
  const [laminationType, setLaminationType] = useState('matte'); // 'none' | 'matte' | 'gloss'
  const [lamCostPerSheet, setLamCostPerSheet] = useState(600);
  const [finishingCost, setFinishingCost] = useState(80000);
  const [wastePct, setWastePct] = useState(5);
  const [profitPct, setProfitPct] = useState(30);
  const [duplexSides, setDuplexSides] = useState(2);
  const [copiedQuote, setCopiedQuote] = useState(false);

  const canvasPreviewRef = useRef(null);

  const parsedVdp = useMemo(
    () => (vdpImportedData ? { headers: vdpImportedData.headers, rows: vdpImportedData.rows } : parseTabularData(vdpRawText)),
    [vdpImportedData, vdpRawText]
  );
  const numFontMeta = useMemo(() => getPdfFontMeta(numFontKey), [numFontKey]);
  const vdpFontMeta = useMemo(() => getPdfFontMeta(vdpFontKey), [vdpFontKey]);

  const resolveVdpFieldValue = (field, row, rowIndex) => {
    const tpl = String(field.template || '').trim();
    if (tpl) {
      return renderVdpTemplate(tpl, row, rowIndex, { start: 1, step: 1, pad: 0 });
    }
    return field.col ? renderVdpTemplate(`{{${field.col}}}`, row, rowIndex, { start: 1, step: 1, pad: 0 }) : '';
  };

  const handleVdpDataFileUpload = async (file) => {
    if (!file) return;
    setError(null);
    try {
      const isExcel =
        /\.xlsx$/i.test(file.name) ||
        file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      if (isExcel) {
        const parsed = await parseExcelFile(file);
        if (parsed.headers.length === 0) {
          setError('File Excel không có dữ liệu hợp lệ ở sheet đầu tiên.');
          return;
        }
        setVdpImportedData({ fileName: file.name, ...parsed });
        setVdpPreviewRow(0);
        setVdpFields((prev) =>
          prev.map((f, idx) =>
            parsed.headers.includes(f.col)
              ? f
              : { ...f, col: parsed.headers[Math.min(idx, parsed.headers.length - 1)] || '' }
          )
        );
      } else {
        setVdpImportedData(null);
        setVdpRawText(await file.text());
        setVdpPreviewRow(0);
      }
    } catch (e) {
      console.error(e);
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
        cMapUrl: isLocal ? '/cmaps/' : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.0.227/cmaps/',
        cMapPacked: true,
        standardFontDataUrl: isLocal
          ? '/standard_fonts/'
          : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.0.227/standard_fonts/',
      }).promise;

      const p1 = await pdf.getPage(1);
      const vp1 = p1.getViewport({ scale: 1.0 });
      const wMm = Math.round((vp1.width / MM_TO_PT) * 10) / 10;
      const hMm = Math.round((vp1.height / MM_TO_PT) * 10) / 10;
      const scale = Math.min(2.0, 900 / Math.max(1, vp1.width, vp1.height));
      const vp = p1.getViewport({ scale });
      const c = document.createElement('canvas');
      c.width = Math.round(vp.width);
      c.height = Math.round(vp.height);
      await p1.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;

      const nextPageInfo = {
        widthMm: wMm,
        heightMm: hMm,
        dataUrl: c.toDataURL('image/jpeg', 0.9),
        numPages: pdf.numPages,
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
      setNumXmm(Math.max(4, Math.round(wMm * 0.65)));
      setNumYmm(Math.max(6, Math.round(hMm * 0.2)));
    } catch (e) {
      console.error(e);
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
        setPdfBytes(cached.pdfBytes);
        setPageInfo(cached.pageInfo);
      } else {
        handleUpload(targetFile, false);
      }
    }
  }, [initialFile]); // eslint-disable-line react-hooks/exhaustive-deps

  // Run Preflight automatically when entering Preflight tool with a PDF loaded
  useEffect(() => {
    if (activeTool !== 'preflight' || !pdfBytes) return;
    let cancelled = false;
    const runScan = async () => {
      setLoading(true);
      setProgressText('Đang kiểm tra Preflight từng trang...');
      try {
        const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
        const pages = doc.getPages();
        const isLocal = window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost';
        const pdf = await pdfjsLib.getDocument({
          data: pdfBytes.slice(),
          cMapUrl: isLocal ? '/cmaps/' : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.0.227/cmaps/',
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
          setPreflightReport({
            totalPages: pages.length,
            hasRgb,
            hasCmyk,
            missingTrimCount,
            sizeMismatchCount,
            lowEdgeSafeCount,
            pageResults,
          });
        }
      } catch (e) {
        console.error(e);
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
    };
  }, [activeTool, pdfBytes]);

  const formatNumberStr = (val) => {
    const absStr = String(Math.abs(val)).padStart(Math.max(1, Number(numPad) || 1), '0');
    return `${numPrefix}${val < 0 ? '-' : ''}${absStr}${numSuffix}`;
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
    const barColor = hexToPdfRgb(colorHex || '#000000');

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

  const triggerSequentialChunkDownloads = async (chunks) => {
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

  // Export Numbering PDF (Sequential pages OR Cut & Stack imposed sheets, with dual number, perforation, NCR multi-part, slip sheet, and RIP chunking)
  const handleExportNumbering = async (sendToImpose = false) => {
    if (!pdfBytes || !pageInfo) return;
    setLoading(true);
    setProgressText('Đang tạo các trang đánh số nhảy...');
    try {
      const srcDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
      const outDoc = await PDFDocument.create();
      const font = await embedVietnameseFont(outDoc, numFontKey);
      const step = Math.max(1, parseInt(numStep, 10) || 1);
      const start = parseInt(numStart, 10) || 1;
      const end = Math.max(start, parseInt(numEnd, 10) || start);
      const baseNumbers = [];
      for (let n = start; n <= end && baseNumbers.length < 5000; n += step) {
        baseNumbers.push(n);
      }
      const repeatParts = Math.min(5, Math.max(1, parseInt(numRepeatParts, 10) || 1));
      const expandedNumbers = expandRecordsForMultiPart(baseNumbers, repeatParts);
      const sheetsPerBook = !sendToImpose ? Math.max(0, parseInt(numSheetsPerBook, 10) || 0) : 0;

      const [srcPage0] = srcDoc.getPages();
      const { width: sw, height: sh } = srcPage0.getSize();
      const fontSize = Math.max(6, Number(numFontPt) || 12);
      const secondFontSize = Math.max(5, Number(numSecondFontPt) || 12);
      const textColor = hexToPdfRgb(numColor);
      const rotateDeg = degrees(Number(numRotate) || 0);

      const drawTicketOverlays = (targetPage, numberVal, originX, originY) => {
        if (numPerfEnabled) {
          drawTicketPerforationOnPdfPage(targetPage, {
            originX,
            originY,
            itemWpt: sw,
            itemHpt: sh,
            axis: numPerfAxis,
            posMm: numPerfPosMm,
          });
        }

        const txt = normalizeVietnamesePdfText(formatNumberStr(numberVal));
        if (numBarcodeSymbology !== 'none') {
          drawBarcodeOnPdfPage(
            targetPage,
            txt,
            numBarcodeSymbology,
            originX + numXmm * MM_TO_PT,
            originY + sh - numYmm * MM_TO_PT,
            numBarWidthMm,
            numBarHeightMm,
            numColor,
            numBarShowText,
            font
          );
        } else {
          targetPage.drawText(txt, {
            x: originX + numXmm * MM_TO_PT,
            y: originY + sh - numYmm * MM_TO_PT,
            size: fontSize,
            font,
            color: textColor,
            rotate: rotateDeg,
          });
        }

        if (numSecondEnabled) {
          targetPage.drawText(txt, {
            x: originX + (Number(numSecondXmm) || 0) * MM_TO_PT,
            y: originY + sh - (Number(numSecondYmm) || 0) * MM_TO_PT,
            size: secondFontSize,
            font,
            color: textColor,
            rotate: rotateDeg,
          });
        }
      };

      if (numCutAndStack && !sendToImpose) {
        // Cut & Stack imposition onto selected press sheet
        const sheetInfo = PAPER_SIZES[numSheetKey] || PAPER_SIZES.D330x480;
        const sheetWpt = sheetInfo.width * MM_TO_PT;
        const sheetHpt = sheetInfo.height * MM_TO_PT;
        const marginPt = 8 * MM_TO_PT;
        const gapPt = Math.max(0, Number(numGutterMm) || 0) * MM_TO_PT;
        const cols = Math.max(1, Math.floor((sheetWpt - 2 * marginPt + gapPt) / (sw + gapPt)));
        const rows = Math.max(1, Math.floor((sheetHpt - 2 * marginPt + gapPt) / (sh + gapPt)));
        const perSheet = cols * rows;
        const numSheets = computeMultiPartCutStackSheetCount(baseNumbers.length, perSheet, repeatParts);
        const totalBooks = sheetsPerBook > 0 ? Math.ceil(numSheets / sheetsPerBook) : 0;
        const embedded0 = await outDoc.embedPage(srcPage0);

        const blockW = cols * sw + (cols - 1) * gapPt;
        const blockH = rows * sh + (rows - 1) * gapPt;
        const ox = (sheetWpt - blockW) / 2;
        const oyTop = (sheetHpt + blockH) / 2;

        for (let s = 0; s < numSheets; s++) {
          if (sheetsPerBook > 0 && s % sheetsPerBook === 0) {
            const bookIndex = Math.floor(s / sheetsPerBook) + 1;
            const sheetStart = s + 1;
            const sheetEnd = Math.min(numSheets, s + sheetsPerBook);
            const firstEntry = expandedNumbers[Math.min(expandedNumbers.length - 1, s)];
            const lastEntry = expandedNumbers[Math.min(expandedNumbers.length - 1, sheetEnd - 1)];
            drawBookSlipSheetOnPdfDoc(outDoc, font, {
              pageWpt: sheetWpt,
              pageHpt: sheetHpt,
              bookIndex,
              totalBooks,
              sheetStart,
              sheetEnd,
              totalSheets: numSheets,
              rangeStartText: firstEntry ? formatNumberStr(firstEntry.item) : '',
              rangeEndText: lastEntry ? formatNumberStr(lastEntry.item) : '',
              repeatParts,
              perSheet,
              orderCode: numOrderCode,
            });
          }

          const sheetPage = outDoc.addPage([sheetWpt, sheetHpt]);
          for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
              const slotIdx = r * cols + c;
              // Cut & Stack index: slot k on sheet s gets index (slotIdx * numSheets + s)
              const itemIdx = slotIdx * numSheets + s;
              if (itemIdx >= expandedNumbers.length) continue;

              const px = ox + c * (sw + gapPt);
              const py = oyTop - (r + 1) * sh - r * gapPt;
              sheetPage.drawPage(embedded0, { x: px, y: py, width: sw, height: sh });
              drawTicketOverlays(sheetPage, expandedNumbers[itemIdx].item, px, py);
            }
          }

          if ((s + 1) % 40 === 0 && s + 1 < numSheets) {
            setProgressText(`Đang dàn trang Cut & Stack... (${s + 1}/${numSheets} tờ)`);
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
        }
      } else {
        // One PDF page per ticket (expanded for multi-part NCR)
        const embedded0 = await outDoc.embedPage(srcPage0);
        const totalTickets = expandedNumbers.length;
        const totalBooks = sheetsPerBook > 0 ? Math.ceil(totalTickets / sheetsPerBook) : 0;

        for (let i = 0; i < totalTickets; i++) {
          if (sheetsPerBook > 0 && i % sheetsPerBook === 0) {
            const bookIndex = Math.floor(i / sheetsPerBook) + 1;
            const sheetStart = i + 1;
            const sheetEnd = Math.min(totalTickets, i + sheetsPerBook);
            drawBookSlipSheetOnPdfDoc(outDoc, font, {
              pageWpt: sw,
              pageHpt: sh,
              bookIndex,
              totalBooks,
              sheetStart,
              sheetEnd,
              totalSheets: totalTickets,
              rangeStartText: formatNumberStr(expandedNumbers[i].item),
              rangeEndText: formatNumberStr(expandedNumbers[sheetEnd - 1].item),
              repeatParts,
              perSheet: 1,
              orderCode: numOrderCode,
            });
          }

          const pg = outDoc.addPage([sw, sh]);
          pg.drawPage(embedded0, { x: 0, y: 0, width: sw, height: sh });
          drawTicketOverlays(pg, expandedNumbers[i].item, 0, 0);

          if ((i + 1) % 80 === 0 && i + 1 < totalTickets) {
            setProgressText(`Đang tạo trang số nhảy... (${i + 1}/${totalTickets} tờ)`);
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
        }
      }

      const base = (sourceFile?.name || 'Numbering').replace(/\.pdf$/i, '');
      const outName = `${numCutAndStack && !sendToImpose ? 'CutStack_' : 'SoNhay_'}${base}.pdf`;

      if (sendToImpose && onSendToImpose) {
        const outBytes = await outDoc.save();
        onSendToImpose(new File([outBytes], outName, { type: 'application/pdf' }));
      } else {
        const chunks = await splitPdfDocIntoRipChunks(outDoc, {
          chunkSizePages: exportChunkSizePages,
          baseFileName: outName,
          onProgress: ({ partIndex, totalParts, fileName }) => {
            setProgressText(`Đang tách file RIP phần ${partIndex}/${totalParts} (${fileName})...`);
          },
        });
        await triggerSequentialChunkDownloads(chunks);
      }
    } catch (e) {
      console.error(e);
      setError('Lỗi khi xuất file chạy số nhảy.');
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
    const qrColor = hexToPdfRgb(colorHex || '#17212F');
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (mat[r][c] === 1) {
          pg.drawRectangle({
            x: xPt + (c + qz) * cell,
            y: yTopPt - (r + qz + 1) * cell,
            width: cell + 0.05,
            height: cell + 0.05,
            color: qrColor,
          });
        }
      }
    }
  };

  // Export VDP PDF (Sequential pages OR Cut & Stack imposed sheets, supporting multi-part NCR repeat, slip sheets, and RIP chunking)
  const handleExportVdp = async (sendToImpose = false) => {
    if (!pdfBytes || parsedVdp.rows.length === 0) return;
    const rowsToProcess = parsedVdp.rows.slice(0, 2000);
    const repeatParts = Math.min(5, Math.max(1, parseInt(vdpRepeatParts, 10) || 1));
    const expandedRows = expandRecordsForMultiPart(rowsToProcess, repeatParts);
    const totalExpanded = expandedRows.length;
    const sheetsPerBook = !sendToImpose ? Math.max(0, parseInt(numSheetsPerBook, 10) || 0) : 0;
    const CHUNK_SIZE = 25;

    setLoading(true);
    setProgressText(`Đang trộn 0/${totalExpanded} bản ghi dữ liệu...`);
    try {
      const srcDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
      const outDoc = await PDFDocument.create();
      const font = await embedVietnameseFont(outDoc, vdpFontKey);
      const [srcPage0] = srcDoc.getPages();
      const { width: sw, height: sh } = srcPage0.getSize();
      const embedded0 = await outDoc.embedPage(srcPage0);
      const firstHeader = parsedVdp.headers[0] || '';

      const describeVdpEntry = (entry) => {
        if (!entry) return '';
        const keyVal = firstHeader && entry.item?.[firstHeader] ? String(entry.item[firstHeader]) : '';
        return keyVal ? `#${entry.logicalIndex + 1} (${keyVal})` : `Dòng #${entry.logicalIndex + 1}`;
      };

      const drawVdpRowFields = (pg, row, rowIndex, originX, originY) => {
        for (const f of vdpFields) {
          const val = resolveVdpFieldValue(f, row, rowIndex);
          if (!val) continue;
          const xPt = originX + f.xMm * MM_TO_PT;
          const yTopPt = originY + sh - f.yMm * MM_TO_PT;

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
            pg.drawText(normalizeVietnamesePdfText(val), {
              x: xPt,
              y: yTopPt,
              size: Math.max(5, Number(f.fontSizePt) || 11),
              font,
              color: hexToPdfRgb(f.color || '#17212F'),
            });
          }
        }
      };

      if (vdpCutAndStack && !sendToImpose) {
        // Cut & Stack imposition onto selected press sheet
        const sheetInfo = PAPER_SIZES[vdpSheetKey] || PAPER_SIZES.D330x480;
        const sheetWpt = sheetInfo.width * MM_TO_PT;
        const sheetHpt = sheetInfo.height * MM_TO_PT;
        const marginPt = 8 * MM_TO_PT;
        const gapPt = Math.max(0, Number(vdpGutterMm) || 0) * MM_TO_PT;
        const cols = Math.max(1, Math.floor((sheetWpt - 2 * marginPt + gapPt) / (sw + gapPt)));
        const rows = Math.max(1, Math.floor((sheetHpt - 2 * marginPt + gapPt) / (sh + gapPt)));
        const perSheet = cols * rows;
        const numSheets = computeMultiPartCutStackSheetCount(rowsToProcess.length, perSheet, repeatParts);
        const totalBooks = sheetsPerBook > 0 ? Math.ceil(numSheets / sheetsPerBook) : 0;

        const blockW = cols * sw + (cols - 1) * gapPt;
        const blockH = rows * sh + (rows - 1) * gapPt;
        const ox = (sheetWpt - blockW) / 2;
        const oyTop = (sheetHpt + blockH) / 2;

        let processedCount = 0;
        for (let s = 0; s < numSheets; s++) {
          if (sheetsPerBook > 0 && s % sheetsPerBook === 0) {
            const bookIndex = Math.floor(s / sheetsPerBook) + 1;
            const sheetStart = s + 1;
            const sheetEnd = Math.min(numSheets, s + sheetsPerBook);
            const firstEntry = expandedRows[Math.min(expandedRows.length - 1, s)];
            const lastEntry = expandedRows[Math.min(expandedRows.length - 1, sheetEnd - 1)];
            drawBookSlipSheetOnPdfDoc(outDoc, font, {
              pageWpt: sheetWpt,
              pageHpt: sheetHpt,
              bookIndex,
              totalBooks,
              sheetStart,
              sheetEnd,
              totalSheets: numSheets,
              rangeStartText: describeVdpEntry(firstEntry),
              rangeEndText: describeVdpEntry(lastEntry),
              repeatParts,
              perSheet,
              orderCode: numOrderCode,
            });
          }

          const sheetPage = outDoc.addPage([sheetWpt, sheetHpt]);
          for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
              const slotIdx = r * cols + c;
              // Cut & Stack index: slot k on sheet s gets index (slotIdx * numSheets + s)
              const itemIdx = slotIdx * numSheets + s;
              if (itemIdx >= totalExpanded) continue;

              const entry = expandedRows[itemIdx];
              const px = ox + c * (sw + gapPt);
              const py = oyTop - (r + 1) * sh - r * gapPt;
              sheetPage.drawPage(embedded0, { x: px, y: py, width: sw, height: sh });
              drawVdpRowFields(sheetPage, entry.item, entry.logicalIndex, px, py);

              processedCount++;
              if (processedCount % CHUNK_SIZE === 0) {
                setProgressText(`Đang trộn Cut & Stack... (${processedCount}/${totalExpanded} bản)`);
                await new Promise((resolve) => setTimeout(resolve, 0));
              }
            }
          }
        }
      } else {
        const totalBooks = sheetsPerBook > 0 ? Math.ceil(totalExpanded / sheetsPerBook) : 0;
        for (let i = 0; i < totalExpanded; i++) {
          if (sheetsPerBook > 0 && i % sheetsPerBook === 0) {
            const bookIndex = Math.floor(i / sheetsPerBook) + 1;
            const sheetStart = i + 1;
            const sheetEnd = Math.min(totalExpanded, i + sheetsPerBook);
            drawBookSlipSheetOnPdfDoc(outDoc, font, {
              pageWpt: sw,
              pageHpt: sh,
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
          }

          const entry = expandedRows[i];
          const pg = outDoc.addPage([sw, sh]);
          pg.drawPage(embedded0, { x: 0, y: 0, width: sw, height: sh });
          drawVdpRowFields(pg, entry.item, entry.logicalIndex, 0, 0);

          if ((i + 1) % CHUNK_SIZE === 0 && i + 1 < totalExpanded) {
            setProgressText(`Đang trộn VDP... (${i + 1}/${totalExpanded} bản)`);
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
        }
      }

      setProgressText('Đang đóng gói file PDF...');
      const base = (sourceFile?.name || 'VDP').replace(/\.pdf$/i, '');
      const outName = `${vdpCutAndStack && !sendToImpose ? 'CutStack_VDP_' : 'VDP_'}${base}.pdf`;
      if (sendToImpose && onSendToImpose) {
        const outBytes = await outDoc.save();
        onSendToImpose(new File([outBytes], outName, { type: 'application/pdf' }));
      } else {
        const chunks = await splitPdfDocIntoRipChunks(outDoc, {
          chunkSizePages: exportChunkSizePages,
          baseFileName: outName,
          onProgress: ({ partIndex, totalParts, fileName }) => {
            setProgressText(`Đang tách file RIP phần ${partIndex}/${totalParts} (${fileName})...`);
          },
        });
        await triggerSequentialChunkDownloads(chunks);
      }
    } catch (e) {
      console.error(e);
      setError('Lỗi khi xuất file trộn dữ liệu VDP.');
    } finally {
      setLoading(false);
      setProgressText('');
    }
  };

  // Quote math
  const itemsPerSheet = Math.max(1, imposeSummary?.itemsPerSheet || 20);
  const netSheets = Math.ceil(Math.max(1, quoteQty) / itemsPerSheet);
  const totalSheetsWithWaste = Math.ceil(netSheets * (1 + Math.max(0, wastePct) / 100));
  const totalPaperCost = totalSheetsWithWaste * paperCostPerSheet;
  const totalPrintCost = totalSheetsWithWaste * duplexSides * printCostPerSide;
  const totalLamCost = laminationType === 'none' ? 0 : totalSheetsWithWaste * lamCostPerSheet;
  const baseCost = totalPaperCost + totalPrintCost + totalLamCost + finishingCost;
  const sellPrice = Math.round(baseCost * (1 + Math.max(0, profitPct) / 100));
  const unitSellPrice = Math.round(sellPrice / Math.max(1, quoteQty));

  const formatVnd = (n) => `${Math.round(n).toLocaleString('vi-VN')} đ`;

  const handleCanvasClickPlace = (e) => {
    if (!pageInfo) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const clickXmm = Math.round((((e.clientX - rect.left) / Math.max(1, rect.width)) * pageInfo.widthMm) * 10) / 10;
    const clickYmm = Math.round((((e.clientY - rect.top) / Math.max(1, rect.height)) * pageInfo.heightMm) * 10) / 10;
    if (activeTool === 'numbering') {
      if (numSecondEnabled && numPlaceTarget === 'second') {
        setNumSecondXmm(clickXmm);
        setNumSecondYmm(clickYmm);
      } else {
        setNumXmm(clickXmm);
        setNumYmm(clickYmm);
      }
    } else if (activeTool === 'vdp') {
      setVdpFields((prev) =>
        prev.map((f) => (f.id === activeVdpFieldId ? { ...f, xMm: clickXmm, yMm: clickYmm } : f))
      );
    }
  };

  return (
    <div className="flex flex-1 min-w-0 h-full overflow-hidden">
      {/* LEFT: WORKSPACE VIEW */}
      <main className="flex-1 min-w-0 bg-[#52565E] flex flex-col overflow-hidden">
        <div className="min-h-[40px] px-3 py-1 bg-[#F8FAFC] border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 shrink-0 select-none">
          <div className="flex items-center gap-2 text-xs">
            <span className="px-2 py-0.5 rounded bg-[#DDF5EC] text-[#064E3B] font-bold">
              {activeTool === 'numbering'
                ? 'CHẠY SỐ NHẢY (NUMBERING)'
                : activeTool === 'vdp'
                ? 'TRỘN DỮ LIỆU VDP (EXCEL / QR)'
                : activeTool === 'preflight'
                ? 'PREFLIGHT KIỂM TRA LỖI FILE IN'
                : 'BÁO GIÁ & GIÁ THÀNH IN'}
            </span>
            {pageInfo && (
              <span className="px-2 py-0.5 rounded bg-white border border-[#E2E8F0] text-[#17212F] font-mono font-semibold">
                {pageInfo.widthMm} × {pageInfo.heightMm} mm · {pageInfo.numPages} trang
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {(activeTool === 'numbering' || activeTool === 'vdp') && pageInfo && (
              <div className="flex items-center gap-1.5 text-xs font-mono">
                <span className="text-[11px] font-sans text-[#64748B] hidden md:inline">
                  Bấm lên bản vẽ để đặt vị trí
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
                title="Thoát Focus Mode và khôi phục bảng điều khiển (Esc)"
                className="h-7 px-2.5 rounded-md bg-[#0F172A] hover:bg-[#1E293B] text-white text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer shadow-xs transition-colors"
              >
                <PkIcon name="close" className="w-3 h-3" />
                <span>Thoát Focus (Esc)</span>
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

          {activeTool === 'quote' ? (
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
              <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
                <div>
                  <h2 className="text-sm font-bold text-[#17212F]">Báo cáo Kiểm tra File In (Preflight)</h2>
                  <p className="text-xs text-[#64748B]">{sourceFile?.name} · {preflightReport?.totalPages || pageInfo.numPages} trang</p>
                </div>
              </div>
              {preflightReport && (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                    <div className={`p-3 rounded-lg border ${preflightReport.sizeMismatchCount > 0 ? 'bg-rose-50 border-rose-200 text-[#DC4545]' : 'bg-[#DDF5EC] border-[#087F5B]/30 text-[#064E3B]'}`}>
                      <div className="font-bold">{preflightReport.sizeMismatchCount === 0 ? 'Đạt' : 'Cảnh báo'}</div>
                      <div className="text-[11px] mt-0.5">Đồng nhất khổ ({preflightReport.sizeMismatchCount} lệch)</div>
                    </div>
                    <div className={`p-3 rounded-lg border ${preflightReport.missingTrimCount > 0 ? 'bg-amber-50 border-amber-200 text-amber-800' : 'bg-[#DDF5EC] border-[#087F5B]/30 text-[#064E3B]'}`}>
                      <div className="font-bold">{preflightReport.missingTrimCount === 0 ? 'Đạt' : 'Thiếu TrimBox'}</div>
                      <div className="text-[11px] mt-0.5">{preflightReport.missingTrimCount}/{preflightReport.totalPages} trang chưa có Bleed</div>
                    </div>
                    <div className={`p-3 rounded-lg border ${preflightReport.hasRgb ? 'bg-amber-50 border-amber-200 text-amber-800' : 'bg-[#DDF5EC] border-[#087F5B]/30 text-[#064E3B]'}`}>
                      <div className="font-bold">{preflightReport.hasRgb ? 'Có hệ màu RGB' : 'Chưa phát hiện RGB vector'}</div>
                      <div className="text-[11px] mt-0.5">{preflightReport.hasRgb ? 'Nên kiểm tra lại màu in' : 'Không phát hiện RGB vector'}</div>
                    </div>
                    <div className={`p-3 rounded-lg border ${preflightReport.lowEdgeSafeCount > 0 ? 'bg-rose-50 border-rose-200 text-[#DC4545]' : 'bg-[#DDF5EC] border-[#087F5B]/30 text-[#064E3B]'}`}>
                      <div className="font-bold">{preflightReport.lowEdgeSafeCount === 0 ? 'An toàn' : 'Sát mép cắt'}</div>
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
              const scale = (440 / Math.max(pageInfo.widthMm, pageInfo.heightMm)) * zoom;
              const wPx = Math.round(pageInfo.widthMm * scale);
              const hPx = Math.round(pageInfo.heightMm * scale);
              const safePreviewIdx = Math.min(vdpPreviewRow, Math.max(0, parsedVdp.rows.length - 1));
              const previewRow = parsedVdp.rows[safePreviewIdx] || {};

              return (
                <div
                  ref={canvasPreviewRef}
                  onClick={handleCanvasClickPlace}
                  className="m-auto relative bg-white cursor-crosshair select-none shrink-0"
                  style={{ width: wPx, height: hPx, boxShadow: '0 14px 36px rgba(0,0,0,0.4)' }}
                >
                  <img src={pageInfo.dataUrl} alt="Mẫu PDF" className="w-full h-full block pointer-events-none" />

                  {activeTool === 'numbering' && numPerfEnabled && (
                    numPerfAxis === 'horizontal' ? (
                      <div
                        data-testid="numbering-perforation-preview"
                        className="absolute left-0 right-0 pointer-events-none"
                        style={{
                          top: `${Math.min(pageInfo.heightMm, Math.max(0, Number(numPerfPosMm) || 0)) * scale}px`,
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
                          left: `${Math.min(pageInfo.widthMm, Math.max(0, Number(numPerfPosMm) || 0)) * scale}px`,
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
                    (numBarcodeSymbology !== 'none' ? (
                      (() => {
                        const bc = encodeBarcode1D(formatNumberStr(numStart), numBarcodeSymbology);
                        const bW = Math.max(40, (Number(numBarWidthMm) || 36) * scale);
                        const bH = Math.max(18, (Number(numBarHeightMm) || 12) * scale);
                        const txtH = numBarShowText ? Math.max(9, Math.min(13, bH * 0.28)) : 0;
                        const barsH = Math.max(8, bH - txtH - 4);
                        return (
                          <div
                            className="absolute bg-white pointer-events-none border border-dashed border-[#087F5B] flex flex-col items-center justify-between px-1 py-0.5"
                            style={{ left: `${numXmm * scale}px`, top: `${numYmm * scale}px`, width: bW, height: bH }}
                          >
                            <svg width="100%" height={barsH} viewBox={`0 0 ${bc.totalCols} 10`} preserveAspectRatio="none">
                              {bc.runs.map(([sx, sw], idx) => (
                                <rect key={idx} x={sx} y={0} width={sw} height={10} fill={numColor || '#000000'} />
                              ))}
                            </svg>
                            {numBarShowText && (
                              <span
                                className="leading-none truncate max-w-full"
                                style={{
                                  fontSize: `${txtH}px`,
                                  color: numColor || '#000000',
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
                      <div
                        className="absolute whitespace-nowrap pointer-events-none border border-dashed border-[#087F5B] bg-white/75 px-1"
                        style={{
                          left: `${numXmm * scale}px`,
                          top: `${numYmm * scale}px`,
                          fontSize: `${Math.max(8, (numFontPt / MM_TO_PT) * scale)}px`,
                          color: numColor,
                          fontFamily: numFontMeta.cssFamily,
                          fontWeight: numFontMeta.weight,
                          transform: `translateY(-85%) rotate(${-numRotate}deg)`,
                          transformOrigin: 'left bottom',
                        }}
                      >
                        {formatNumberStr(numStart)}
                      </div>
                    ))}

                  {activeTool === 'numbering' && numSecondEnabled && (
                    <div
                      data-testid="numbering-second-preview"
                      className="absolute whitespace-nowrap pointer-events-none border border-dashed border-amber-600 bg-amber-50/80 px-1"
                      style={{
                        left: `${(Number(numSecondXmm) || 0) * scale}px`,
                        top: `${(Number(numSecondYmm) || 0) * scale}px`,
                        fontSize: `${Math.max(8, ((Number(numSecondFontPt) || 12) / MM_TO_PT) * scale)}px`,
                        color: numColor,
                        fontFamily: numFontMeta.cssFamily,
                        fontWeight: numFontMeta.weight,
                        transform: `translateY(-85%) rotate(${-numRotate}deg)`,
                        transformOrigin: 'left bottom',
                      }}
                    >
                      {formatNumberStr(numStart)}
                    </div>
                  )}

                  {activeTool === 'vdp' &&
                    vdpFields.map((f) => {
                      const renderedVal = resolveVdpFieldValue(f, previewRow, safePreviewIdx);
                      const val = renderedVal || (f.template ? f.template : `[${f.col}]`);
                      const isSel = f.id === activeVdpFieldId;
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
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveVdpFieldId(f.id);
                            }}
                            className={`absolute bg-white flex flex-col items-center justify-between px-1 py-0.5 cursor-pointer ${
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
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveVdpFieldId(f.id);
                            }}
                            className={`absolute bg-white cursor-pointer ${isSel ? 'ring-2 ring-[#087F5B]' : 'ring-1 ring-slate-300'}`}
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
                      return (
                        <div
                          key={f.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            setActiveVdpFieldId(f.id);
                          }}
                          className={`absolute whitespace-nowrap px-1 cursor-pointer ${
                            isSel ? 'ring-2 ring-[#087F5B] bg-[#DDF5EC]/60' : 'border border-dashed border-slate-400 bg-white/70'
                          }`}
                          style={{
                            left: `${f.xMm * scale}px`,
                            top: `${f.yMm * scale}px`,
                            fontSize: `${Math.max(8, (f.fontSizePt / MM_TO_PT) * scale)}px`,
                            color: f.color || '#17212F',
                            fontFamily: vdpFontMeta.cssFamily,
                            fontWeight: vdpFontMeta.weight,
                            transform: 'translateY(-85%)',
                          }}
                        >
                          {val}
                        </div>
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

        {activeTool === 'numbering' && (
          <>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div>
                <label className="text-[10px] text-[#64748B]">Tiền tố</label>
                <input type="text" value={numPrefix} onChange={(e) => setNumPrefix(e.target.value)} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
              </div>
              <div>
                <label className="text-[10px] text-[#64748B]">Hậu tố</label>
                <input type="text" value={numSuffix} onChange={(e) => setNumSuffix(e.target.value)} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
              </div>
              <div>
                <label className="text-[10px] text-[#64748B]">Từ số</label>
                <input type="number" value={numStart} onChange={(e) => setNumStart(parseInt(e.target.value, 10) || 1)} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
              </div>
              <div>
                <label className="text-[10px] text-[#64748B]">Đến số</label>
                <input type="number" value={numEnd} onChange={(e) => setNumEnd(parseInt(e.target.value, 10) || 1)} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
              </div>
              <div>
                <label className="text-[10px] text-[#64748B]">Số chữ số (đệm 0)</label>
                <input type="number" min="1" max="10" value={numPad} onChange={(e) => setNumPad(parseInt(e.target.value, 10) || 1)} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
              </div>
              <div>
                <label className="text-[10px] text-[#64748B]">Bước nhảy</label>
                <input type="number" min="1" value={numStep} onChange={(e) => setNumStep(parseInt(e.target.value, 10) || 1)} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
              </div>
              <div>
                <label className="text-[10px] text-[#64748B]">Tọa độ X (mm)</label>
                <input type="number" step="0.5" value={numXmm} onChange={(e) => setNumXmm(parseFloat(e.target.value) || 0)} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
              </div>
              <div>
                <label className="text-[10px] text-[#64748B]">Tọa độ Y (mm)</label>
                <input type="number" step="0.5" value={numYmm} onChange={(e) => setNumYmm(parseFloat(e.target.value) || 0)} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
              </div>
              <div>
                <label className="text-[10px] text-[#64748B]">Cỡ chữ (pt)</label>
                <input type="number" min="6" max="72" value={numFontPt} onChange={(e) => setNumFontPt(parseFloat(e.target.value) || 12)} className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 font-mono text-xs" />
              </div>
              <div>
                <label className="text-[10px] text-[#64748B]">Màu &amp; Xoay</label>
                <div className="flex gap-1">
                  <input type="color" value={numColor} onChange={(e) => setNumColor(e.target.value)} className="w-9 h-8 border border-[#E2E8F0] rounded-md cursor-pointer" />
                  <select value={numRotate} onChange={(e) => setNumRotate(Number(e.target.value))} className="flex-1 border border-[#E2E8F0] rounded-md px-1 text-xs">
                    <option value={0}>0°</option>
                    <option value={90}>90°</option>
                    <option value={180}>180°</option>
                    <option value={270}>270°</option>
                  </select>
                </div>
              </div>
              <div className="col-span-2">
                <label className="text-[10px] text-[#64748B]">Font chữ tiếng Việt (UTF-8)</label>
                <select
                  value={numFontKey}
                  onChange={(e) => setNumFontKey(e.target.value)}
                  className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 text-xs bg-white"
                >
                  {PDF_FONT_CATALOG.map((item) => (
                    <option key={item.key} value={item.key}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-col gap-1.5 p-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#17212F]">Định dạng Barcode 1D</span>
                <select
                  value={numBarcodeSymbology}
                  onChange={(e) => {
                    const v = e.target.value;
                    setNumBarcodeSymbology(v);
                    if (v !== 'none' && numColor === '#dc2626') setNumColor('#000000');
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
                        max="72"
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

            <div className="sticky -bottom-3.5 -mx-3.5 px-3.5 py-2.5 mt-auto bg-white border-t border-[#E2E8F0] shadow-[0_-4px_12px_rgba(15,23,42,0.05)] flex flex-col gap-2 z-10">
              <button onClick={() => handleExportNumbering(true)} disabled={loading || !pdfBytes} className="w-full py-2 rounded-lg bg-[#087F5B] hover:bg-[#064E3B] text-white text-xs font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
                Áp dụng &amp; Đưa sang Bình Bài
              </button>
              <button onClick={() => handleExportNumbering(false)} disabled={loading || !pdfBytes} className="w-full py-2 rounded-lg bg-[#17212F] hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
                Xuất PDF Số Nhảy {numCutAndStack ? '(Cut & Stack)' : ''}
              </button>
            </div>
          </>
        )}

        {activeTool === 'vdp' && (
          <>
            <div className="flex flex-col gap-1">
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
                    onClick={() => setVdpImportedData(null)}
                    className="px-2 py-1 rounded bg-white border border-[#087F5B]/30 text-[#064E3B] text-[10px] font-semibold cursor-pointer shrink-0"
                  >
                    Nhập tay
                  </button>
                </div>
              ) : (
                <textarea
                  rows={4}
                  value={vdpRawText}
                  onChange={(e) => setVdpRawText(e.target.value)}
                  className="w-full border border-[#E2E8F0] rounded-md p-2 text-[11px] font-mono bg-[#F8FAFC]"
                />
              )}
            </div>

            {parsedVdp.rows.length > 0 && (
              <div className="flex items-center justify-between bg-[#F3F5F7] px-2.5 py-1.5 rounded-md text-xs">
                <span className="text-[#64748B]">Xem trước dòng:</span>
                <div className="flex items-center gap-1.5 font-mono">
                  <button onClick={() => setVdpPreviewRow((r) => Math.max(0, r - 1))} className="px-2 py-0.5 bg-white border border-[#E2E8F0] rounded cursor-pointer">‹</button>
                  <span className="font-bold text-[#087F5B]">{vdpPreviewRow + 1}/{parsedVdp.rows.length}</span>
                  <button onClick={() => setVdpPreviewRow((r) => Math.min(parsedVdp.rows.length - 1, r + 1))} className="px-2 py-0.5 bg-white border border-[#E2E8F0] rounded cursor-pointer">›</button>
                </div>
              </div>
            )}

            <div className="flex flex-col gap-1">
              <label className="text-[10px] text-[#64748B] font-semibold">Font chữ tiếng Việt (UTF-8)</label>
              <select
                value={vdpFontKey}
                onChange={(e) => setVdpFontKey(e.target.value)}
                className="w-full border border-[#E2E8F0] rounded-md px-2 py-1.5 text-xs bg-white"
              >
                {PDF_FONT_CATALOG.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-xs font-bold text-[#17212F] whitespace-nowrap truncate min-w-0">Trường dữ liệu</span>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  onClick={() => {
                    const id = `f-${Date.now()}`;
                    setVdpFields((p) => [...p, { id, type: 'text', col: parsedVdp.headers[0] || '', template: '', xMm: 20, yMm: 20, fontSizePt: 11, color: '#17212F', qrSizeMm: 16 }]);
                    setActiveVdpFieldId(id);
                  }}
                  className="px-2 py-1 rounded bg-[#DDF5EC] text-[#064E3B] text-[10px] font-bold whitespace-nowrap shrink-0 cursor-pointer"
                >
                  + Chữ
                </button>
                <button
                  onClick={() => {
                    const id = `qr-${Date.now()}`;
                    setVdpFields((p) => [...p, { id, type: 'qr', col: parsedVdp.headers[parsedVdp.headers.length - 1] || '', template: '', xMm: 50, yMm: 15, fontSizePt: 11, color: '#17212F', qrSizeMm: 16 }]);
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
                      <button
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
                            <input type="number" step="0.5" value={f.xMm} onChange={(e) => setVdpFields((p) => p.map((x) => (x.id === f.id ? { ...x, xMm: parseFloat(e.target.value) || 0 } : x)))} className="w-full border border-[#E2E8F0] rounded px-1.5 py-0.5 bg-white" title="X mm" />
                          </label>
                          <label className="flex flex-col gap-0.5">
                            <span className="text-[9px] font-sans text-[#64748B]">Y (mm)</span>
                            <input type="number" step="0.5" value={f.yMm} onChange={(e) => setVdpFields((p) => p.map((x) => (x.id === f.id ? { ...x, yMm: parseFloat(e.target.value) || 0 } : x)))} className="w-full border border-[#E2E8F0] rounded px-1.5 py-0.5 bg-white" title="Y mm" />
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
                              <input type="number" min="5" step="0.5" value={f.fontSizePt} onChange={(e) => setVdpFields((p) => p.map((x) => (x.id === f.id ? { ...x, fontSizePt: parseFloat(e.target.value) || 10 } : x)))} className="w-full border border-[#E2E8F0] rounded px-1.5 py-0.5 bg-white" title="Cỡ chữ pt" />
                            </label>
                          )}
                        </div>
                        <div className="flex flex-col gap-0.5">
                          <label className="text-[10px] text-[#64748B]">Mẫu ghép (tuỳ chọn, để trống = cột đã chọn)</label>
                          <input
                            type="text"
                            value={f.template || ''}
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

            {/* VDP Multi-part NCR & Slip Sheet + Chunked RIP Export */}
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

            <div className="mt-auto pt-3 border-t border-[#E2E8F0] flex flex-col gap-2">
              <button onClick={() => handleExportVdp(true)} disabled={loading || !pdfBytes || parsedVdp.rows.length === 0} className="w-full py-2.5 rounded-lg bg-[#087F5B] hover:bg-[#064E3B] text-white text-xs font-semibold cursor-pointer disabled:opacity-40">
                Trộn &amp; Đưa sang Bình Bài
              </button>
              <button onClick={() => handleExportVdp(false)} disabled={loading || !pdfBytes || parsedVdp.rows.length === 0} className="w-full py-2 rounded-lg bg-[#17212F] hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-40">
                Xuất PDF VDP {vdpCutAndStack ? '(Cut & Stack)' : `(${parsedVdp.rows.length * vdpRepeatParts} trang)`}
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
              <button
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
