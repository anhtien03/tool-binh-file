import { saveAnchor } from '../engine/desktopExport.js';
import React, { useState, useEffect, useRef } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PDFDocument, degrees, rgb } from 'pdf-lib';
import { MM_TO_PT } from '../engine/impositionEngine';
import { analyzePdfResizeRisk, describeFlipVsRotate } from '../engine/phase11Dot3Helpers.js';
import {
  DEFAULT_PDF_FONT_KEY,
  PDF_FONT_CATALOG,
  embedVietnameseFont,
  normalizeVietnamesePdfText,
} from '../engine/pdfFontRegistry';
import { PkIcon, PkUploadDropzone, PkZoomBar } from './PrintKitUI';
import {
  getCachedFileBytes,
  getCachedFilePrepDoc,
  setCachedFilePrepDoc,
} from '../engine/workspaceDocumentCache';
import {
  ANCHOR_LOCATIONS,
  parsePageExpression,
  parseShuffleExpression,
  applyHeaderFooterSlug,
  splitPdfByChunkSize,
  insertPagesInterval,
  overlayPdfVector,
  flipPdfPages,
  applyShuffleToPdf,
} from '../engine/pdfSnakeUtilities';
import {
  COLOR_TARGET_MODES,
  DEFAULT_HAIRLINE_MIN_PT,
  analyzePdfColorsAndStrokes,
  transformPdfColorsAndStrokes,
} from '../engine/pdfColorEngine';
import {
  detectInkBoundingBoxFromRgba,
  applyAutoTrimBoxesToPdf,
  detectDistinctStickerIslandsFromRgba,
  exportSplitStickerSheetPdf,
} from '../engine/customerFileRescueEngine';

function hexToPdfRgb(hex) {
  const clean = String(hex || '#DC2626').replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0').slice(0, 6);
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  return rgb(r / 255, g / 255, b / 255);
}

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const RESIZE_PRESETS = [
  { key: 'A4', label: 'A4 (210 × 297 mm)', w: 210, h: 297 },
  { key: 'A5', label: 'A5 (148 × 210 mm)', w: 148, h: 210 },
  { key: 'A6', label: 'A6 (105 × 148 mm)', w: 105, h: 148 },
  { key: 'A3', label: 'A3 (297 × 420 mm)', w: 297, h: 420 },
  { key: 'SRA3', label: 'SRA3 (320 × 450 mm)', w: 320, h: 450 },
  { key: 'Namecard', label: 'Namecard (90 × 54 mm)', w: 90, h: 54 },
  { key: 'DL', label: 'Voucher DL (210 × 99 mm)', w: 210, h: 99 },
  { key: 'Square150', label: 'Vuông (150 × 150 mm)', w: 150, h: 150 },
  { key: 'Custom', label: 'Tùy chỉnh (W × H mm)...', w: 210, h: 297 },
];

const FILEPREP_SUBTABS = [
  {
    id: 'organizer',
    shortLabel: 'Xáo trộn',
    badge: 'XÁO TRỘN & SẮP XẾP TRANG',
    title: 'XÁO TRỘN & SẮP XẾP TRANG',
    subtitle: 'Kéo thả đổi thứ tự, xoay, nhân bản, chèn trang trắng',
  },
  {
    id: 'resize',
    shortLabel: 'Co giãn',
    badge: 'CO GIÃN TRANG (RESIZE PDF)',
    title: 'CO GIÃN TRANG (RESIZE)',
    subtitle: 'Đổi khổ trang PDF hàng loạt & tự động thêm Bleed',
  },
  {
    id: 'crop',
    shortLabel: 'Cắt lề',
    badge: 'CẮT KHỔ TRANG (CROP PDF)',
    title: 'CẮT KHỔ TRANG (CROP)',
    subtitle: 'Cắt bỏ lề thừa / bon cắt cũ theo 4 cạnh hoặc vùng mực',
  },
  {
    id: 'splitSheet',
    shortLabel: 'Tách tờ tem',
    badge: 'TÁCH TỜ TEM GỘP (SPLIT STICKER SHEET)',
    title: 'TÁCH TỜ TEM GỘP (PDF VECTOR)',
    subtitle: 'Tách PDF vector nhiều mẫu thành từng trang lẻ (dùng Bù xén & Tạo đường cắt nếu là ảnh PNG/JPG hoặc cần tạo đường bế)',
  },
  {
    id: 'trimShift',
    shortLabel: 'Dịch gáy',
    badge: 'TRIM & SHIFT (DỊCH LỀ CHẴN / LẺ)',
    title: 'TRIM & SHIFT (DỊCH LỀ)',
    subtitle: 'Dịch chuyển nội dung trang Chẵn / Lẻ để chừa gáy đóng sách',
  },
  {
    id: 'overlay',
    shortLabel: 'Watermark',
    badge: 'WATERMARK / CHỮ & LOGO',
    title: 'WATERMARK / CHỮ & LOGO',
    subtitle: 'Đóng dấu chữ tiếng Việt UTF-8 hoặc chèn Logo lên trang PDF',
  },
  {
    id: 'headerFooter',
    shortLabel: 'Mã lệnh in',
    badge: 'MÃ LỆNH IN (HEADER / FOOTER)',
    title: 'MÃ LỆNH IN (HEADER / FOOTER)',
    subtitle: 'Gắn biến số trang, tên file, số tờ in theo lưới neo 9 điểm',
  },
  {
    id: 'split',
    shortLabel: 'Tách cụm',
    badge: 'TÁCH PDF THEO CỤM (SPLIT)',
    title: 'TÁCH PDF THEO CỤM (SPLIT)',
    subtitle: 'Chia file PDF lớn thành nhiều phần cố định & tải gói ZIP',
  },
  {
    id: 'insertPages',
    shortLabel: 'Chèn trang',
    badge: 'CHÈN TRANG CHU KỲ (INSERT PAGES)',
    title: 'CHÈN TRANG CHU KỲ (INSERT)',
    subtitle: 'Chèn file PDF thứ 2 xen kẽ hoặc lặp theo chu kỳ trang',
  },
  {
    id: 'pdfOverlay',
    shortLabel: 'Chồng Vector',
    badge: 'CHỒNG FILE PDF VECTOR (OVERLAY)',
    title: 'CHỒNG FILE PDF VECTOR',
    subtitle: 'Đè lớp PDF vector (khung, nền, dấu) giữ nguyên độ nét 100%',
  },
  {
    id: 'flipShuffle',
    shortLabel: 'Lật & Shuffle',
    badge: 'LẬT GƯƠNG & SHUFFLE NHANH',
    title: 'LẬT GƯƠNG & SHUFFLE NHANH',
    subtitle: 'Lật gương vector trang Chẵn/Lẻ hoặc sắp xếp nhanh theo biểu thức',
  },
  {
    id: 'colorManage',
    shortLabel: 'Màu & Nét',
    badge: 'QUẢN LÝ MÀU & NÉT MẢNH',
    title: 'QUẢN LÝ MÀU & NÉT MẢNH',
    subtitle: 'Rich Black → K100, chuyển CMYK/Grayscale, thay màu Swatch & sửa nét mảnh < 0.25pt',
  },
];

const ANCHOR_GRID_CELLS = [
  { key: ANCHOR_LOCATIONS.TOP_LEFT, label: 'Trên Trái', dot: '↖' },
  { key: ANCHOR_LOCATIONS.TOP_CENTER, label: 'Trên Giữa', dot: '↑' },
  { key: ANCHOR_LOCATIONS.TOP_RIGHT, label: 'Trên Phải', dot: '↗' },
  { key: ANCHOR_LOCATIONS.MID_LEFT, label: 'Giữa Trái', dot: '←' },
  { key: ANCHOR_LOCATIONS.CENTER, label: 'Chính Giữa', dot: '•' },
  { key: ANCHOR_LOCATIONS.MID_RIGHT, label: 'Giữa Phải', dot: '→' },
  { key: ANCHOR_LOCATIONS.BOTTOM_LEFT, label: 'Dưới Trái', dot: '↙' },
  { key: ANCHOR_LOCATIONS.BOTTOM_CENTER, label: 'Dưới Giữa', dot: '↓' },
  { key: ANCHOR_LOCATIONS.BOTTOM_RIGHT, label: 'Dưới Phải', dot: '↘' },
];

const HEADER_FOOTER_CHIPS = [
  { token: '[page-number]', label: '[page-number]' },
  { token: '[page-count]', label: '[page-count]' },
  { token: '[sheet-number]', label: '[sheet-number]' },
  { token: '[file-name]', label: '[file-name]' },
];

function mirrorAnchorHorizontal(loc) {
  if (loc === ANCHOR_LOCATIONS.TOP_LEFT) return ANCHOR_LOCATIONS.TOP_RIGHT;
  if (loc === ANCHOR_LOCATIONS.TOP_RIGHT) return ANCHOR_LOCATIONS.TOP_LEFT;
  if (loc === ANCHOR_LOCATIONS.MID_LEFT) return ANCHOR_LOCATIONS.MID_RIGHT;
  if (loc === ANCHOR_LOCATIONS.MID_RIGHT) return ANCHOR_LOCATIONS.MID_LEFT;
  if (loc === ANCHOR_LOCATIONS.BOTTOM_LEFT) return ANCHOR_LOCATIONS.BOTTOM_RIGHT;
  if (loc === ANCHOR_LOCATIONS.BOTTOM_RIGHT) return ANCHOR_LOCATIONS.BOTTOM_LEFT;
  return loc;
}

function getAnchorPreviewStyle(location, padXpx = 12, padYpx = 12) {
  const style = { position: 'absolute' };
  const isTop =
    location === ANCHOR_LOCATIONS.TOP_LEFT ||
    location === ANCHOR_LOCATIONS.TOP_CENTER ||
    location === ANCHOR_LOCATIONS.TOP_RIGHT;
  const isBottom =
    location === ANCHOR_LOCATIONS.BOTTOM_LEFT ||
    location === ANCHOR_LOCATIONS.BOTTOM_CENTER ||
    location === ANCHOR_LOCATIONS.BOTTOM_RIGHT;
  const isLeft =
    location === ANCHOR_LOCATIONS.TOP_LEFT ||
    location === ANCHOR_LOCATIONS.MID_LEFT ||
    location === ANCHOR_LOCATIONS.BOTTOM_LEFT;
  const isRight =
    location === ANCHOR_LOCATIONS.TOP_RIGHT ||
    location === ANCHOR_LOCATIONS.MID_RIGHT ||
    location === ANCHOR_LOCATIONS.BOTTOM_RIGHT;

  let tx = '0%';
  let ty = '0%';
  if (isTop) {
    style.top = `${padYpx}px`;
  } else if (isBottom) {
    style.bottom = `${padYpx}px`;
  } else {
    style.top = '50%';
    ty = '-50%';
  }

  if (isLeft) {
    style.left = `${padXpx}px`;
  } else if (isRight) {
    style.right = `${padXpx}px`;
  } else {
    style.left = '50%';
    tx = '-50%';
  }

  if (tx !== '0%' || ty !== '0%') {
    style.transform = `translate(${tx}, ${ty})`;
  }
  return style;
}

export default function FilePrepStudio({
  activeTool = 'organizer',
  onToolChange,
  initialFile,
  onSharedFileChange,
  onApplyToWorkspace,
  onSendToImpose,
  settingsCollapsed = false,
  onToggleSettings,
  isFocusMode = false,
  onToggleFocusMode,
}) {
  const [currentTool, setCurrentTool] = useState(activeTool || 'organizer');
  const [sourceFile, setSourceFile] = useState(null);
  const [pdfBytes, setPdfBytes] = useState(null);
  const [rawPages, setRawPages] = useState([]); // [{ origIndex, widthMm, heightMm, dataUrl, inkCropMm }]
  const [loading, setLoading] = useState(false);
  const [loadPct, setLoadPct] = useState(0);
  const [loadText, setLoadText] = useState('');
  const [error, setError] = useState(null);
  const [activePageIdx, setActivePageIdx] = useState(0);
  const [zoom, setZoom] = useState(1.0);

  useEffect(() => {
    if (activeTool) {
      setCurrentTool(activeTool);
    }
  }, [activeTool]);

  const handleSelectTool = (toolId) => {
    setCurrentTool(toolId);
    setError(null);
    if (typeof onToolChange === 'function') {
      onToolChange(toolId);
    }
  };

  const currentTabMeta =
    FILEPREP_SUBTABS.find((t) => t.id === currentTool) || FILEPREP_SUBTABS[0];

  // 1. Page Organizer state: ordered array of items { id, origIndex, isBlank, rotate: 0|90|180|270, wMm, hMm }
  const [organizedPages, setOrganizedPages] = useState([]);
  const [dragIdx, setDragIdx] = useState(null);

  // 2. Resize state
  const [resizePreset, setResizePreset] = useState('A4');
  const [targetWmm, setTargetWmm] = useState(210);
  const [targetHmm, setTargetHmm] = useState(297);
  const [resizeOrientation, setResizeOrientation] = useState('portrait'); // 'portrait' | 'landscape' | 'auto'
  const [resizeFitMode, setResizeFitMode] = useState('fit'); // 'fit' (vừa trang giữ tỷ lệ) | 'fill' (tràn trang) | 'stretch' (kéo giãn) | 'center100' (giữ 100% đặt giữa)
  const [addBleedMm, setAddBleedMm] = useState(0);
  const [resizeScope, setResizeScope] = useState('all'); // 'all' | 'current'

  // 3. Crop state (mm inset from 4 sides) + 1-Click Auto-Trim White Margin rescue
  const [cropTopMm, setCropTopMm] = useState(0);
  const [cropBottomMm, setCropBottomMm] = useState(0);
  const [cropLeftMm, setCropLeftMm] = useState(0);
  const [cropRightMm, setCropRightMm] = useState(0);
  const [cropBoxTarget, setCropBoxTarget] = useState('both'); // 'both' (MediaBox + TrimBox) | 'trimOnly' (chỉ gán TrimBox, giữ Bleed ngoài)
  const [cropScope, setCropScope] = useState('all'); // 'all' | 'current' | 'odd' | 'even'
  const [autoTrimPaddingMm, setAutoTrimPaddingMm] = useState(0);
  const [autoTrimIgnoreEdgeMm, setAutoTrimIgnoreEdgeMm] = useState(0);
  const [autoTrimSyncAllPages, setAutoTrimSyncAllPages] = useState(true);
  const [autoTrimDetecting, setAutoTrimDetecting] = useState(false);
  const [autoTrimSummary, setAutoTrimSummary] = useState(null);
  const [autoTrimPageBoxes, setAutoTrimPageBoxes] = useState(null);

  // 3B. Split Composite Sticker Sheet state ('splitSheet')
  const [splitMinGapMm, setSplitMinGapMm] = useState(2.5);
  const [splitPaddingMm, setSplitPaddingMm] = useState(1.5);
  const [splitMinSizeMm, setSplitMinSizeMm] = useState(8);
  const [splitIgnoreEdgeMm, setSplitIgnoreEdgeMm] = useState(0);
  const [splitAutoStraighten, setSplitAutoStraighten] = useState(false);
  const [splitAllPages, setSplitAllPages] = useState(false);
  const [splitIslands, setSplitIslands] = useState([]);
  const [splitScanning, setSplitScanning] = useState(false);
  const pageRgbaCacheRef = useRef({ pdfBytes: null, pages: new Map() });

  // 4. Trim & Shift state
  const [oddShiftX, setOddShiftX] = useState(0);
  const [oddShiftY, setOddShiftY] = useState(0);
  const [evenShiftX, setEvenShiftX] = useState(0);
  const [evenShiftY, setEvenShiftY] = useState(0);
  const [mirrorEvenShiftX, setMirrorEvenShiftX] = useState(true); // Tự động đối xứng gáy cho trang chẵn (-oddShiftX)
  const [shiftScalePct, setShiftScalePct] = useState(100);
  const [trimFinalWmm, setTrimFinalWmm] = useState(0); // 0 = keep current page size
  const [trimFinalHmm, setTrimFinalHmm] = useState(0);

  // 5. Watermark / Text & Logo Overlay state ('overlay')
  const [overlayText, setOverlayText] = useState('BẢN DUYỆT MẪU — KHÔNG IN');
  const [overlayFontKey, setOverlayFontKey] = useState(DEFAULT_PDF_FONT_KEY);
  const [overlayFontSize, setOverlayFontSize] = useState(36);
  const [overlayOpacity, setOverlayOpacity] = useState(0.25);
  const [overlayAngle, setOverlayAngle] = useState(-35);
  const [overlayColor, setOverlayColor] = useState('#DC2626');
  const [overlayLayout, setOverlayLayout] = useState('center'); // 'center' | 'tile' | 'header' | 'footer'
  const [overlayScope, setOverlayScope] = useState('all'); // 'all' | 'current' | 'odd' | 'even'
  const [overlayLogoBytes, setOverlayLogoBytes] = useState(null);
  const [overlayLogoType, setOverlayLogoType] = useState(null); // 'png' | 'jpg'
  const [overlayLogoPreviewUrl, setOverlayLogoPreviewUrl] = useState(null);
  const [overlayLogoName, setOverlayLogoName] = useState('');
  const [overlayLogoPosition, setOverlayLogoPosition] = useState('top-right'); // 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center'
  const [overlayLogoWidthMm, setOverlayLogoWidthMm] = useState(28);
  const [overlayLogoOpacity, setOverlayLogoOpacity] = useState(0.85);

  // 6. Header / Footer Slug state ('headerFooter')
  const [hfTemplate, setHfTemplate] = useState('[file-name] - Trang [page-number]/[page-count]');
  const [hfFontKey, setHfFontKey] = useState(DEFAULT_PDF_FONT_KEY);
  const [hfFontSizePt, setHfFontSizePt] = useState(9);
  const [hfLocation, setHfLocation] = useState(ANCHOR_LOCATIONS.TOP_CENTER);
  const [hfRotateDeg, setHfRotateDeg] = useState(0);
  const [hfMarginMm, setHfMarginMm] = useState(5);
  const [hfPagesExpr, setHfPagesExpr] = useState('all');
  const [hfAlternateOddEven, setHfAlternateOddEven] = useState(false);

  // 7. Split PDF by Chunk Size state ('split')
  const [splitChunkSize, setSplitChunkSize] = useState(2000);

  // 8. Insert Pages Interval state ('insertPages')
  const [insertFileName, setInsertFileName] = useState('');
  const [insertPdfBytes, setInsertPdfBytes] = useState(null);
  const [insertPageCount, setInsertPageCount] = useState(0);
  const [insertPagesExpr, setInsertPagesExpr] = useState('all');
  const [insertBeforePage, setInsertBeforePage] = useState(1);
  const [repeatEveryPages, setRepeatEveryPages] = useState(0);

  // 9. Vector PDF Overlay state ('pdfOverlay')
  const [vectorOverlayFileName, setVectorOverlayFileName] = useState('');
  const [vectorOverlayBytes, setVectorOverlayBytes] = useState(null);
  const [vectorOverlayPageCount, setVectorOverlayPageCount] = useState(0);
  const [vectorOverlayPagesExpr, setVectorOverlayPagesExpr] = useState('all');
  const [vectorOverlayRepeat, setVectorOverlayRepeat] = useState(true);
  const [vectorOverlayOpacity, setVectorOverlayOpacity] = useState(1.0);
  const [vectorOverlayLocation, setVectorOverlayLocation] = useState(ANCHOR_LOCATIONS.CENTER);
  const [vectorOverlayPadXmm, setVectorOverlayPadXmm] = useState(0);
  const [vectorOverlayPadYmm, setVectorOverlayPadYmm] = useState(0);

  // 10. Flip & Shuffle state ('flipShuffle')
  const [flipShuffleMode, setFlipShuffleMode] = useState('flip'); // 'flip' | 'shuffle'
  const [flipPagesExpr, setFlipPagesExpr] = useState('even');
  const [flipAxis, setFlipAxis] = useState('horizontal'); // 'horizontal' | 'vertical'
  const [shuffleExpr, setShuffleExpr] = useState('1-5, 3* all, >2, ^4');
  const [shuffleHistory, setShuffleHistory] = useState([]);

  // 11. Color Management & Hairline Preflight state ('colorManage')
  const [colorAnalysis, setColorAnalysis] = useState(null);
  const [colorRichBlackToK100, setColorRichBlackToK100] = useState(true);
  const [colorTargetMode, setColorTargetMode] = useState(COLOR_TARGET_MODES.KEEP);
  const [colorFixHairlines, setColorFixHairlines] = useState(true);
  const [colorHairlineMinPt, setColorHairlineMinPt] = useState(DEFAULT_HAIRLINE_MIN_PT);
  const [colorSwatchRemap, setColorSwatchRemap] = useState({});

  const renderPdfPagesToRgba = async (bytes, pageIndices, targetDpi = 135) => {
    const isLocalDesktop =
      typeof window !== 'undefined' &&
      (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost');
    const pdf = await pdfjsLib.getDocument({
      data: bytes.slice(),
      cMapUrl: isLocalDesktop ? '/cmaps/' : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: isLocalDesktop
        ? '/standard_fonts/'
        : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/standard_fonts/',
    }).promise;

    try {
      const results = [];
      for (const pageIdx of pageIndices) {
        const safeNum = Math.max(1, Math.min(pdf.numPages, pageIdx + 1));
        const page = await pdf.getPage(safeNum);
        const vp1 = page.getViewport({ scale: 1.0 });
        const pageWidthMm = Math.round((vp1.width / MM_TO_PT) * 100) / 100;
        const pageHeightMm = Math.round((vp1.height / MM_TO_PT) * 100) / 100;
        const rawScale = targetDpi / 72;
        const scale = Math.min(rawScale, 2000 / Math.max(1, vp1.width, vp1.height));
        const vp = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        results.push({
          pageIndex: safeNum - 1,
          data: imgData.data,
          width: canvas.width,
          height: canvas.height,
          pageWidthMm,
          pageHeightMm,
        });
      }
      return results;
    } finally {
      if (typeof pdf.destroy === 'function') {
        try {
          await pdf.destroy();
        } catch {
          // ignore cleanup error
        }
      }
    }
  };

  const ensureRenderedRgbaPages = async (bytes, pageIndices, forceRender = false) => {
    let cache = pageRgbaCacheRef.current;
    if (forceRender || !cache || cache.pdfBytes !== bytes) {
      cache = { pdfBytes: bytes, pages: new Map() };
      pageRgbaCacheRef.current = cache;
    }
    const missing = pageIndices.filter((idx) => !cache.pages.has(idx));
    if (missing.length > 0) {
      const freshlyRendered = await renderPdfPagesToRgba(bytes, missing, 135);
      for (const item of freshlyRendered) {
        cache.pages.set(item.pageIndex, item);
      }
    }
    return pageIndices.map((idx) => cache.pages.get(idx)).filter(Boolean);
  };

  const handleAutoTrimDetect = async (opts = null) => {
    if (!pdfBytes || rawPages.length === 0) return;
    const isNumericArg = typeof opts === 'number';
    const overridePaddingMm = isNumericArg ? opts : opts?.paddingMm ?? null;
    const overrideIgnoreEdgeMm =
      !isNumericArg && opts && opts.ignoreEdgeMarginMm !== undefined
        ? opts.ignoreEdgeMarginMm
        : null;
    const forceAllPages = !isNumericArg && opts?.forceAllPages === true;

    const padVal = Math.max(
      0,
      Number(overridePaddingMm !== null ? overridePaddingMm : autoTrimPaddingMm) ?? 0
    );
    const ignoreEdgeVal = Math.max(
      0,
      Number(overrideIgnoreEdgeMm !== null ? overrideIgnoreEdgeMm : autoTrimIgnoreEdgeMm) ?? 0
    );
    if (forceAllPages) {
      setAutoTrimSyncAllPages(true);
      setCropScope('all');
    }

    setAutoTrimDetecting(true);
    setError(null);
    try {
      const safeActiveIdx = Math.min(activePageIdx, Math.max(0, rawPages.length - 1));
      const scanAll =
        rawPages.length > 1 &&
        (forceAllPages || (autoTrimSyncAllPages && cropScope === 'all'));
      const indicesToScan = scanAll
        ? rawPages.map((_, idx) => idx)
        : [safeActiveIdx];
      const rendered = await ensureRenderedRgbaPages(pdfBytes, indicesToScan, false);

      const perPage = new Array(rawPages.length).fill(null);
      let activeBox = null;
      for (const item of rendered) {
        const box = detectInkBoundingBoxFromRgba({
          data: item.data,
          width: item.width,
          height: item.height,
          pageWidthMm: item.pageWidthMm,
          pageHeightMm: item.pageHeightMm,
          marginPaddingMm: padVal,
          ignoreEdgeMarginMm: ignoreEdgeVal,
        });
        const enriched = { ...box, pageIndex: item.pageIndex };
        perPage[item.pageIndex] = enriched;
        if (item.pageIndex === safeActiveIdx || !activeBox) {
          activeBox = enriched;
        }
      }

      if (activeBox && activeBox.found) {
        setCropTopMm(activeBox.trimTopMm);
        setCropBottomMm(activeBox.trimBottomMm);
        setCropLeftMm(activeBox.trimLeftMm);
        setCropRightMm(activeBox.trimRightMm);
        setAutoTrimSummary(activeBox);
        setAutoTrimPageBoxes(scanAll ? perPage : null);
      } else {
        setAutoTrimSummary(activeBox);
        setAutoTrimPageBoxes(scanAll ? perPage : null);
      }
    } catch (e) {
      console.error(e);
      setError('Không thể quét vùng mực tự động trên trang PDF này.');
    } finally {
      setAutoTrimDetecting(false);
    }
  };

  // Sync displayed 4-edge crop margins & preview when stepping through pages in multi-page Auto-Trim mode
  useEffect(() => {
    if (!autoTrimPageBoxes || rawPages.length <= 1) return;
    const safeIdx = Math.min(activePageIdx, Math.max(0, rawPages.length - 1));
    const pageBox = autoTrimPageBoxes[safeIdx];
    if (pageBox && pageBox.found) {
      setCropTopMm(pageBox.trimTopMm);
      setCropBottomMm(pageBox.trimBottomMm);
      setCropLeftMm(pageBox.trimLeftMm);
      setCropRightMm(pageBox.trimRightMm);
      setAutoTrimSummary(pageBox);
    }
  }, [activePageIdx, autoTrimPageBoxes, rawPages.length]);

  const computeSplitIslandsForPages = (renderedPages) => {
    const isMulti = rawPages.length > 1;
    const combined = [];
    for (const pg of renderedPages) {
      const detected = detectDistinctStickerIslandsFromRgba({
        data: pg.data,
        width: pg.width,
        height: pg.height,
        pageWidthMm: pg.pageWidthMm,
        pageHeightMm: pg.pageHeightMm,
        minGapMm: Math.max(0.5, Number(splitMinGapMm) || 2.5),
        minStickerSizeMm: Math.max(1, Number(splitMinSizeMm) || 8),
        paddingMm: Math.max(0, Number(splitPaddingMm) ?? 1.5),
        ignoreEdgeMarginMm: Math.max(0, Number(splitIgnoreEdgeMm) || 0),
        pageIndex: pg.pageIndex,
      });
      for (const item of detected) {
        combined.push({
          ...item,
          displayLabel: isMulti ? `T${pg.pageIndex + 1} ${item.label}` : item.label,
        });
      }
    }
    return combined;
  };

  const runSplitSheetScan = async (forceRender = false) => {
    if (!pdfBytes || rawPages.length === 0) return;
    const targetIdx = Math.min(activePageIdx, Math.max(0, rawPages.length - 1));
    const indicesToScan =
      splitAllPages && rawPages.length > 1
        ? rawPages.map((_, idx) => idx)
        : [targetIdx];
    setSplitScanning(true);
    setError(null);
    try {
      const rendered = await ensureRenderedRgbaPages(pdfBytes, indicesToScan, forceRender);
      setSplitIslands(computeSplitIslandsForPages(rendered));
    } catch (e) {
      console.error(e);
      setError('Không thể quét tách mẫu tem trên trang PDF này.');
    } finally {
      setSplitScanning(false);
    }
  };

  useEffect(() => {
    if (currentTool !== 'splitSheet' || !pdfBytes || rawPages.length === 0) return;
    let cancelled = false;
    (async () => {
      const targetIdx = Math.min(activePageIdx, Math.max(0, rawPages.length - 1));
      const indicesToScan =
        splitAllPages && rawPages.length > 1
          ? rawPages.map((_, idx) => idx)
          : [targetIdx];
      setSplitScanning(true);
      try {
        const rendered = await ensureRenderedRgbaPages(pdfBytes, indicesToScan, false);
        if (!cancelled) {
          setSplitIslands(computeSplitIslandsForPages(rendered));
        }
      } catch (e) {
        console.error(e);
      } finally {
        if (!cancelled) setSplitScanning(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    currentTool,
    pdfBytes,
    rawPages.length,
    splitAllPages ? -1 : activePageIdx,
    splitAllPages,
    splitMinGapMm,
    splitMinSizeMm,
    splitPaddingMm,
    splitIgnoreEdgeMm,
  ]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (currentTool !== 'colorManage' || !pdfBytes) return;
    let cancelled = false;
    analyzePdfColorsAndStrokes(pdfBytes, { hairlineMinPt: colorHairlineMinPt })
      .then((res) => {
        if (!cancelled) setColorAnalysis(res);
      })
      .catch(() => {
        if (!cancelled) setColorAnalysis(null);
      });
    return () => {
      cancelled = true;
    };
  }, [currentTool, pdfBytes, colorHairlineMinPt]);

  const viewportRef = useRef(null);

  useEffect(() => {
    if (mirrorEvenShiftX) {
      setEvenShiftX(-oddShiftX);
    }
  }, [oddShiftX, mirrorEvenShiftX]);

  // Mouse wheel zoom
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e) => {
      e.preventDefault();
      setZoom((prev) => {
        const step = prev >= 2 ? 0.25 : 0.15;
        return Math.round(Math.min(6, Math.max(0.4, prev + (e.deltaY < 0 ? step : -step))) * 100) / 100;
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const detectInkCropMm = (canvas, wMm, hMm) => {
    const ctx = canvas.getContext('2d');
    const { width, height } = canvas;
    const data = ctx.getImageData(0, 0, width, height).data;
    let minX = width, minY = height, maxX = 0, maxY = 0, found = false;
    for (let y = 2; y < height - 2; y += 2) {
      for (let x = 2; x < width - 2; x += 2) {
        const i = (y * width + x) * 4;
        if (data[i + 3] > 25 && (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245)) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
          found = true;
        }
      }
    }
    if (!found || maxX <= minX || maxY <= minY) {
      return { top: 0, bottom: 0, left: 0, right: 0 };
    }
    return {
      left: Math.max(0, Math.round(((minX / width) * wMm) * 10) / 10),
      top: Math.max(0, Math.round(((minY / height) * hMm) * 10) / 10),
      right: Math.max(0, Math.round((((width - maxX) / width) * wMm) * 10) / 10),
      bottom: Math.max(0, Math.round((((height - maxY) / height) * hMm) * 10) / 10),
    };
  };

  const handleUpload = async (file, notifyParent = true) => {
    if (!file) return;
    setError(null);
    setSourceFile(file);
    if (notifyParent && onSharedFileChange) {
      onSharedFileChange(file);
    }

    // Fast path (0ms): hydrate directly from shared workspace cache when switching back to FilePrep
    const cachedDoc = getCachedFilePrepDoc(file);
    if (cachedDoc && cachedDoc.pdfBytes && Array.isArray(cachedDoc.rawPages) && cachedDoc.rawPages.length > 0) {
      setPdfBytes(cachedDoc.pdfBytes);
      setRawPages(cachedDoc.rawPages);
      setOrganizedPages(
        cachedDoc.rawPages.map((pg, idx) => ({
          id: `pg-${idx}-${Date.now()}`,
          origIndex: pg.origIndex,
          isBlank: false,
          rotate: 0,
          wMm: pg.widthMm,
          hMm: pg.heightMm,
        }))
      );
      setActivePageIdx(0);
      setAutoTrimSummary(null);
      setAutoTrimPageBoxes(null);
      setSplitIslands([]);
      setSplitAllPages(false);
      pageRgbaCacheRef.current = { pdfBytes: cachedDoc.pdfBytes, pages: new Map() };
      if (cachedDoc.rawPages[0]) {
        setTrimFinalWmm(cachedDoc.rawPages[0].widthMm);
        setTrimFinalHmm(cachedDoc.rawPages[0].heightMm);
      }
      return;
    }

    setLoading(true);
    try {
      const bytes = await getCachedFileBytes(file);
      setPdfBytes(bytes);
      const isLocalDesktop = window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost';
      const pdf = await pdfjsLib.getDocument({
        data: bytes.slice(),
        cMapUrl: isLocalDesktop ? '/cmaps/' : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/cmaps/',
        cMapPacked: true,
        standardFontDataUrl: isLocalDesktop
          ? '/standard_fonts/'
          : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/standard_fonts/',
      }).promise;
      const loaded = [];
      for (let p = 1; p <= pdf.numPages; p++) {
        setLoadPct(Math.round((p / pdf.numPages) * 100));
        setLoadText(`Đang đọc trang ${p} / ${pdf.numPages}...`);
        await new Promise((r) => setTimeout(r, 0));
        const page = await pdf.getPage(p);
        const vp1 = page.getViewport({ scale: 1.0 });
        const wMm = Math.round((vp1.width / MM_TO_PT) * 10) / 10;
        const hMm = Math.round((vp1.height / MM_TO_PT) * 10) / 10;
        const scale = Math.min(1.8, 900 / Math.max(1, vp1.width, vp1.height));
        const vp = page.getViewport({ scale });
        const c = document.createElement('canvas');
        c.width = Math.round(vp.width);
        c.height = Math.round(vp.height);
        await page.render({ canvasContext: c.getContext('2d', { willReadFrequently: true }), viewport: vp }).promise;
        const inkCropMm = detectInkCropMm(c, wMm, hMm);
        loaded.push({
          origIndex: p - 1,
          widthMm: wMm,
          heightMm: hMm,
          dataUrl: c.toDataURL('image/jpeg', 0.88),
          inkCropMm,
        });
      }
      setCachedFilePrepDoc(file, { pdfBytes: bytes, rawPages: loaded });
      setRawPages(loaded);
      setOrganizedPages(
        loaded.map((pg, idx) => ({
          id: `pg-${idx}-${Date.now()}`,
          origIndex: pg.origIndex,
          isBlank: false,
          rotate: 0,
          wMm: pg.widthMm,
          hMm: pg.heightMm,
        }))
      );
      setActivePageIdx(0);
      setAutoTrimSummary(null);
      setAutoTrimPageBoxes(null);
      setSplitIslands([]);
      setSplitAllPages(false);
      pageRgbaCacheRef.current = { pdfBytes: bytes, pages: new Map() };
      if (loaded[0]) {
        setTrimFinalWmm(loaded[0].widthMm);
        setTrimFinalHmm(loaded[0].heightMm);
      }
    } catch (e) {
      console.error(e);
      setError('Không thể đọc file PDF này. Vui lòng kiểm tra lại file.');
    } finally {
      setLoading(false);
    }
  };

  // Auto-load workspace shared file when switching between tools
  useEffect(() => {
    if (initialFile && initialFile !== sourceFile) {
      handleUpload(initialFile, false);
    }
  }, [initialFile]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSecondaryPdfUpload = async (file, kind) => {
    if (!file) return;
    setError(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
      const count = doc.getPageCount();
      if (kind === 'insert') {
        setInsertPdfBytes(bytes);
        setInsertFileName(file.name);
        setInsertPageCount(count);
      } else if (kind === 'overlay') {
        setVectorOverlayBytes(bytes);
        setVectorOverlayFileName(file.name);
        setVectorOverlayPageCount(count);
      }
    } catch (e) {
      console.error(e);
      setError('Không thể đọc file PDF phụ. Vui lòng kiểm tra lại định dạng PDF.');
    }
  };

  // Build output PDF according to currentTool
  const buildProcessedPdfBytes = async () => {
    if (!pdfBytes || rawPages.length === 0) return null;

    if (currentTool === 'headerFooter') {
      return await applyHeaderFooterSlug(pdfBytes, {
        template: hfTemplate,
        fontKey: hfFontKey,
        fontSizePt: Math.max(4, Math.min(72, Number(hfFontSizePt) || 9)),
        location: hfLocation,
        rotateDeg: Number(hfRotateDeg) || 0,
        marginMm: Math.max(0, Number(hfMarginMm) || 5),
        pagesExpr: hfPagesExpr || 'all',
        alternateOddEven: hfAlternateOddEven,
        fileName: sourceFile?.name || 'document.pdf',
      });
    }

    if (currentTool === 'insertPages') {
      if (!insertPdfBytes) {
        throw new Error('Vui lòng chọn file PDF thứ 2 cần chèn trước khi thực hiện.');
      }
      const res = await insertPagesInterval(pdfBytes, insertPdfBytes, {
        insertPagesExpr: insertPagesExpr || 'all',
        insertBeforePage: Math.max(1, parseInt(insertBeforePage, 10) || 1),
        repeatEveryPages: Math.max(0, parseInt(repeatEveryPages, 10) || 0),
      });
      return res.pdfBytes;
    }

    if (currentTool === 'pdfOverlay') {
      if (!vectorOverlayBytes) {
        throw new Error('Vui lòng chọn file PDF Vector cần chồng lớp trước khi thực hiện.');
      }
      return await overlayPdfVector(pdfBytes, vectorOverlayBytes, {
        pagesExpr: vectorOverlayPagesExpr || 'all',
        repeat: vectorOverlayRepeat,
        opacity: Math.max(0.05, Math.min(1, Number(vectorOverlayOpacity) || 1)),
        location: vectorOverlayLocation,
        paddingXmm: Number(vectorOverlayPadXmm) || 0,
        paddingYmm: Number(vectorOverlayPadYmm) || 0,
      });
    }

    if (currentTool === 'flipShuffle') {
      if (flipShuffleMode === 'flip') {
        return await flipPdfPages(pdfBytes, {
          pagesExpr: flipPagesExpr || 'even',
          axis: flipAxis,
        });
      }
      const res = await applyShuffleToPdf(pdfBytes, shuffleExpr || 'all');
      return res.pdfBytes;
    }

    if (currentTool === 'colorManage') {
      const res = await transformPdfColorsAndStrokes(pdfBytes, {
        richBlackToK100: colorRichBlackToK100,
        colorMode: colorTargetMode,
        swatchMap: colorSwatchRemap,
        fixHairlines: colorFixHairlines,
        hairlineMinPt: colorHairlineMinPt,
      });
      return res.pdfBytes;
    }

    if (currentTool === 'splitSheet') {
      const selectedIslands = splitIslands.filter((it) => it && it.selected !== false);
      if (selectedIslands.length === 0) {
        throw new Error('Vui lòng chọn ít nhất 1 mẫu tem để tách trang PDF vector.');
      }
      const res = await exportSplitStickerSheetPdf(pdfBytes, selectedIslands, {
        pageIndex: Math.min(activePageIdx, Math.max(0, rawPages.length - 1)),
        autoStraighten: splitAutoStraighten,
      });
      return res.pdfBytes;
    }

    if (currentTool === 'crop') {
      const perPageSpecs = rawPages.map((_, i) => {
        const applyHere =
          cropScope === 'all' ||
          (cropScope === 'current' && i === activePageIdx) ||
          (cropScope === 'odd' && (i + 1) % 2 === 1) ||
          (cropScope === 'even' && (i + 1) % 2 === 0);
        if (!applyHere) return null;
        if (autoTrimPageBoxes && autoTrimPageBoxes[i]?.found) {
          return autoTrimPageBoxes[i];
        }
        return {
          trimTopMm: Math.max(0, Number(cropTopMm) || 0),
          trimBottomMm: Math.max(0, Number(cropBottomMm) || 0),
          trimLeftMm: Math.max(0, Number(cropLeftMm) || 0),
          trimRightMm: Math.max(0, Number(cropRightMm) || 0),
        };
      });
      const res = await applyAutoTrimBoxesToPdf(pdfBytes, perPageSpecs, {
        setMediaBox: cropBoxTarget !== 'trimOnly',
      });
      return res.pdfBytes;
    }

    const srcDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
    const outDoc = await PDFDocument.create();

    if (currentTool === 'organizer') {
      for (const item of organizedPages) {
        if (item.isBlank) {
          outDoc.addPage([item.wMm * MM_TO_PT, item.hMm * MM_TO_PT]);
        } else {
          const [copied] = await outDoc.copyPages(srcDoc, [item.origIndex]);
          const curRot = copied.getRotation().angle || 0;
          copied.setRotation(degrees((curRot + item.rotate) % 360));
          outDoc.addPage(copied);
        }
      }
    } else if (currentTool === 'resize') {
      const srcPages = srcDoc.getPages();
      for (let i = 0; i < srcPages.length; i++) {
        const shouldResize = resizeScope === 'all' || i === activePageIdx;
        if (!shouldResize) {
          const [copied] = await outDoc.copyPages(srcDoc, [i]);
          outDoc.addPage(copied);
          continue;
        }
        const sp = srcPages[i];
        const { width: sw, height: sh } = sp.getSize();
        let twMm = Math.max(10, Number(targetWmm) || 210);
        let thMm = Math.max(10, Number(targetHmm) || 297);
        if (resizeOrientation === 'landscape' && twMm < thMm) [twMm, thMm] = [thMm, twMm];
        else if (resizeOrientation === 'portrait' && twMm > thMm) [twMm, thMm] = [thMm, twMm];
        else if (resizeOrientation === 'auto') {
          const srcIsLand = sw > sh;
          if ((srcIsLand && twMm < thMm) || (!srcIsLand && twMm > thMm)) [twMm, thMm] = [thMm, twMm];
        }

        const bleedPt = Math.max(0, Number(addBleedMm) || 0) * MM_TO_PT;
        const trimWpt = twMm * MM_TO_PT;
        const trimHpt = thMm * MM_TO_PT;
        const mediaWpt = trimWpt + bleedPt * 2;
        const mediaHpt = trimHpt + bleedPt * 2;

        const newPage = outDoc.addPage([mediaWpt, mediaHpt]);
        if (bleedPt > 0) {
          newPage.setTrimBox(bleedPt, bleedPt, trimWpt, trimHpt);
          newPage.setBleedBox(0, 0, mediaWpt, mediaHpt);
        }

        const embedded = await outDoc.embedPage(sp);
        let drawW = trimWpt;
        let drawH = trimHpt;
        let dx = bleedPt;
        let dy = bleedPt;

        if (resizeFitMode === 'fit') {
          const s = Math.min(trimWpt / sw, trimHpt / sh);
          drawW = sw * s;
          drawH = sh * s;
          dx = bleedPt + (trimWpt - drawW) / 2;
          dy = bleedPt + (trimHpt - drawH) / 2;
        } else if (resizeFitMode === 'fill') {
          const s = Math.max(mediaWpt / sw, mediaHpt / sh);
          drawW = sw * s;
          drawH = sh * s;
          dx = (mediaWpt - drawW) / 2;
          dy = (mediaHpt - drawH) / 2;
        } else if (resizeFitMode === 'center100') {
          drawW = sw;
          drawH = sh;
          dx = bleedPt + (trimWpt - sw) / 2;
          dy = bleedPt + (trimHpt - sh) / 2;
        } else {
          // stretch to full media
          drawW = mediaWpt;
          drawH = mediaHpt;
          dx = 0;
          dy = 0;
        }
        newPage.drawPage(embedded, { x: dx, y: dy, width: drawW, height: drawH });
      }
    } else if (currentTool === 'trimShift') {
      const srcPages = srcDoc.getPages();
      const scaleFactor = Math.max(0.1, (Number(shiftScalePct) || 100) / 100);
      for (let i = 0; i < srcPages.length; i++) {
        const sp = srcPages[i];
        const { width: sw, height: sh } = sp.getSize();
        const isOdd = (i + 1) % 2 === 1;
        const sxPt = (isOdd ? Number(oddShiftX) || 0 : Number(evenShiftX) || 0) * MM_TO_PT;
        const syPt = (isOdd ? Number(oddShiftY) || 0 : Number(evenShiftY) || 0) * MM_TO_PT;

        const outWpt = Number(trimFinalWmm) > 5 ? Number(trimFinalWmm) * MM_TO_PT : sw;
        const outHpt = Number(trimFinalHmm) > 5 ? Number(trimFinalHmm) * MM_TO_PT : sh;
        const newPage = outDoc.addPage([outWpt, outHpt]);
        const embedded = await outDoc.embedPage(sp);
        const drawW = sw * scaleFactor;
        const drawH = sh * scaleFactor;
        const dx = (outWpt - drawW) / 2 + sxPt;
        const dy = (outHpt - drawH) / 2 + syPt;
        newPage.drawPage(embedded, { x: dx, y: dy, width: drawW, height: drawH });
      }
    } else if (currentTool === 'overlay') {
      const srcPages = srcDoc.getPages();
      const safeText = normalizeVietnamesePdfText(overlayText).trim();
      const font = safeText ? await embedVietnameseFont(outDoc, overlayFontKey) : null;
      const textColor = hexToPdfRgb(overlayColor);
      const fontSizePt = Math.max(6, Math.min(200, Number(overlayFontSize) || 36));
      const textOpacity = Math.max(0.05, Math.min(1, Number(overlayOpacity) || 0.25));
      const angleDeg = Number(overlayAngle) || 0;

      let embeddedLogo = null;
      if (overlayLogoBytes && overlayLogoType) {
        embeddedLogo =
          overlayLogoType === 'png'
            ? await outDoc.embedPng(overlayLogoBytes)
            : await outDoc.embedJpg(overlayLogoBytes);
      }

      for (let i = 0; i < srcPages.length; i++) {
        const [copied] = await outDoc.copyPages(srcDoc, [i]);
        const applyHere =
          overlayScope === 'all' ||
          (overlayScope === 'current' && i === activePageIdx) ||
          (overlayScope === 'odd' && (i + 1) % 2 === 1) ||
          (overlayScope === 'even' && (i + 1) % 2 === 0);

        if (applyHere) {
          const { width: pw, height: ph } = copied.getSize();

          if (font && safeText) {
            const textW = font.widthOfTextAtSize(safeText, fontSizePt);
            const rad = (angleDeg * Math.PI) / 180;
            const drawCenteredAt = (cx, cy, rotDeg) => {
              const r = (rotDeg * Math.PI) / 180;
              const dx = (textW / 2) * Math.cos(r) - (fontSizePt / 3) * Math.sin(r);
              const dy = (textW / 2) * Math.sin(r) + (fontSizePt / 3) * Math.cos(r);
              copied.drawText(safeText, {
                x: cx - dx,
                y: cy - dy,
                size: fontSizePt,
                font,
                color: textColor,
                opacity: textOpacity,
                rotate: degrees(rotDeg),
              });
            };

            if (overlayLayout === 'tile') {
              const cols = 3;
              const rows = 3;
              for (let rIdx = 0; rIdx < rows; rIdx++) {
                for (let cIdx = 0; cIdx < cols; cIdx++) {
                  const cx = ((cIdx + 0.5) / cols) * pw;
                  const cy = ((rIdx + 0.5) / rows) * ph;
                  drawCenteredAt(cx, cy, angleDeg);
                }
              }
            } else if (overlayLayout === 'header') {
              copied.drawText(safeText, {
                x: Math.max(12, (pw - textW) / 2),
                y: ph - Math.max(18, fontSizePt + 10),
                size: fontSizePt,
                font,
                color: textColor,
                opacity: textOpacity,
              });
            } else if (overlayLayout === 'footer') {
              copied.drawText(safeText, {
                x: Math.max(12, (pw - textW) / 2),
                y: Math.max(12, 10),
                size: fontSizePt,
                font,
                color: textColor,
                opacity: textOpacity,
              });
            } else {
              // center diagonal
              const dx = (textW / 2) * Math.cos(rad) - (fontSizePt / 3) * Math.sin(rad);
              const dy = (textW / 2) * Math.sin(rad) + (fontSizePt / 3) * Math.cos(rad);
              copied.drawText(safeText, {
                x: pw / 2 - dx,
                y: ph / 2 - dy,
                size: fontSizePt,
                font,
                color: textColor,
                opacity: textOpacity,
                rotate: degrees(angleDeg),
              });
            }
          }

          if (embeddedLogo) {
            const logoWpt = Math.max(6, Number(overlayLogoWidthMm) || 28) * MM_TO_PT;
            const aspect = embeddedLogo.height / Math.max(1, embeddedLogo.width);
            const logoHpt = logoWpt * aspect;
            const padPt = 10 * MM_TO_PT;
            let lx = pw - logoWpt - padPt;
            let ly = ph - logoHpt - padPt;
            if (overlayLogoPosition === 'top-left') {
              lx = padPt;
              ly = ph - logoHpt - padPt;
            } else if (overlayLogoPosition === 'bottom-left') {
              lx = padPt;
              ly = padPt;
            } else if (overlayLogoPosition === 'bottom-right') {
              lx = pw - logoWpt - padPt;
              ly = padPt;
            } else if (overlayLogoPosition === 'center') {
              lx = (pw - logoWpt) / 2;
              ly = (ph - logoHpt) / 2;
            }
            copied.drawImage(embeddedLogo, {
              x: lx,
              y: ly,
              width: logoWpt,
              height: logoHpt,
              opacity: Math.max(0.05, Math.min(1, Number(overlayLogoOpacity) || 0.85)),
            });
          }
        }
        outDoc.addPage(copied);
      }
    }

    return await outDoc.save();
  };

  const handleExportOrImpose = async (action = 'download', targetMode = undefined) => {
    if (!pdfBytes) return;
    setLoading(true);
    setError(null);
    try {
      const base = (sourceFile?.name || 'file').replace(/\.pdf$/i, '');

      if (currentTool === 'split') {
        const safeChunk = Math.max(1, parseInt(splitChunkSize, 10) || 2000);
        const splitRes = await splitPdfByChunkSize(pdfBytes, {
          chunkSize: safeChunk,
          baseName: base,
        });
        if (!splitRes || !splitRes.parts || splitRes.parts.length === 0) return;

        if (action === 'apply' && onApplyToWorkspace) {
          const firstPart = splitRes.parts[0];
          const f = new File([firstPart.bytes], firstPart.name, { type: 'application/pdf' });
          await handleUpload(f, false);
          onApplyToWorkspace(f);
        } else if ((action === 'impose' || action === true) && onSendToImpose) {
          const firstPart = splitRes.parts[0];
          const f = new File([firstPart.bytes], firstPart.name, { type: 'application/pdf' });
          onSendToImpose(f);
        } else if (splitRes.zipBytes && splitRes.parts.length > 1) {
          const blob = new Blob([splitRes.zipBytes], { type: 'application/zip' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `Tach_${safeChunk}tr_${base}.zip`;
          document.body.appendChild(a);
          await saveAnchor(a,{kind:'document'});
          a.remove();
          URL.revokeObjectURL(url);
        } else {
          const onlyPart = splitRes.parts[0];
          const blob = new Blob([onlyPart.bytes], { type: 'application/pdf' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = onlyPart.name || `Tach_${base}.pdf`;
          document.body.appendChild(a);
          await saveAnchor(a,{kind:'document'});
          a.remove();
          URL.revokeObjectURL(url);
        }
        return;
      }

      const outBytes = await buildProcessedPdfBytes();
      if (!outBytes) return;
      const prefix =
        currentTool === 'organizer'
          ? 'XaoTrang'
          : currentTool === 'resize'
          ? `Resize_${targetWmm}x${targetHmm}mm`
          : currentTool === 'crop'
          ? 'Crop'
          : currentTool === 'splitSheet'
          ? `TachTem_${splitIslands.filter((it) => it && it.selected !== false).length}trang`
          : currentTool === 'colorManage'
          ? 'ChuanMau'
          : currentTool === 'overlay'
          ? 'Watermark'
          : currentTool === 'headerFooter'
          ? 'MaLenhIn'
          : currentTool === 'insertPages'
          ? 'ChenTrang'
          : currentTool === 'pdfOverlay'
          ? 'ChongVector'
          : currentTool === 'flipShuffle'
          ? flipShuffleMode === 'flip'
            ? 'LatGuong'
            : 'Shuffle'
          : 'TrimShift';
      const outName = `${prefix}_${base}.pdf`;
      const f = new File([outBytes], outName, { type: 'application/pdf' });

      if (action === 'apply' && onApplyToWorkspace) {
        await handleUpload(f, false);
        onApplyToWorkspace(f);
      } else if ((action === 'impose' || action === true) && onSendToImpose) {
        if (targetMode !== undefined) {
          onSendToImpose(f, targetMode);
        } else {
          onSendToImpose(f);
        }
      } else {
        const blob = new Blob([outBytes], { type: 'application/pdf' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = outName;
        document.body.appendChild(a);
        await saveAnchor(a,{kind:'document'});
        a.remove();
        URL.revokeObjectURL(url);
      }
    } catch (e) {
      console.error(e);
      setError(e?.message || 'Lỗi khi xuất file PDF đã xử lý.');
    } finally {
      setLoading(false);
    }
  };

  const curPage = rawPages[Math.min(activePageIdx, Math.max(0, rawPages.length - 1))] || null;
  const selectedSplitCount = splitIslands.filter((it) => it && it.selected !== false).length;

  // Organizer helper actions
  const rotateItem = (idx, deltaDeg = 90) => {
    setOrganizedPages((prev) =>
      prev.map((it, i) => (i === idx ? { ...it, rotate: (it.rotate + deltaDeg + 360) % 360 } : it))
    );
  };
  const duplicateItem = (idx) => {
    setOrganizedPages((prev) => {
      const target = prev[idx];
      if (!target) return prev;
      const copy = { ...target, id: `dup-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` };
      const next = [...prev];
      next.splice(idx + 1, 0, copy);
      return next;
    });
  };
  const insertBlankAfter = (idx) => {
    const ref = curPage || { widthMm: 210, heightMm: 297 };
    setOrganizedPages((prev) => {
      const blank = {
        id: `blank-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        origIndex: -1,
        isBlank: true,
        rotate: 0,
        wMm: ref.widthMm,
        hMm: ref.heightMm,
      };
      const next = [...prev];
      next.splice(idx + 1, 0, blank);
      return next;
    });
  };
  const deleteItem = (idx) => {
    setOrganizedPages((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx)));
  };

  return (
    <div className="flex flex-1 min-w-0 h-full overflow-hidden">
      {/* 1. LEFT: VISUAL WORKSPACE / DARK PASTEBOARD PREVIEW */}
      <main className="flex-1 min-w-0 bg-[#52565E] flex flex-col overflow-hidden">
        {/* Compact internal sub-tab switcher bar across all FilePrep & PDF Snake tools */}
        <div className="px-3 py-1.5 bg-white border-b border-[#E2E8F0] flex items-center gap-1 overflow-x-auto shrink-0">
          {FILEPREP_SUBTABS.map((tab) => {
            const isActive = currentTool === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleSelectTool(tab.id)}
                className={`px-2 py-1 rounded-md text-[10.5px] font-bold whitespace-nowrap transition-colors cursor-pointer shrink-0 ${
                  isActive
                    ? 'bg-[#087F5B] text-white shadow-2xs'
                    : 'bg-[#F8FAFC] text-[#475569] hover:bg-[#E6F4EF] hover:text-[#087F5B] border border-[#E2E8F0]'
                }`}
              >
                {tab.shortLabel}
              </button>
            );
          })}
        </div>

        <div className="min-h-[40px] px-3 py-1 bg-[#F8FAFC] border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="px-2 py-0.5 rounded bg-[#DDF5EC] text-[#064E3B] font-bold">
              {currentTabMeta.badge}
            </span>
            {curPage && (
              <span className="px-2 py-0.5 rounded bg-white border border-[#E2E8F0] text-[#17212F] font-mono font-semibold">
                Gốc: {curPage.widthMm} × {curPage.heightMm} mm · {rawPages.length} trang
              </span>
            )}
          </div>

          {currentTool !== 'organizer' && rawPages.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setActivePageIdx((p) => Math.max(0, p - 1))}
                  disabled={activePageIdx <= 0}
                  className="px-2 py-0.5 rounded bg-white border border-[#E2E8F0] hover:bg-[#F3F5F7] disabled:opacity-40 cursor-pointer"
                >
                  ‹
                </button>
                <span className="font-bold text-[#17212F]">
                  Trang {activePageIdx + 1}/{rawPages.length} ({(activePageIdx + 1) % 2 === 1 ? 'Lẻ' : 'Chẵn'})
                </span>
                <button
                  type="button"
                  onClick={() => setActivePageIdx((p) => Math.min(rawPages.length - 1, p + 1))}
                  disabled={activePageIdx >= rawPages.length - 1}
                  className="px-2 py-0.5 rounded bg-white border border-[#E2E8F0] hover:bg-[#F3F5F7] disabled:opacity-40 cursor-pointer"
                >
                  ›
                </button>
              </div>
              <PkZoomBar
                zoom={zoom}
                onZoomChange={setZoom}
                onFit={() => setZoom(1.0)}
                min={0.4}
                max={4}
              />
            </div>
          )}
          <div className="flex items-center gap-1.5">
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

        {error && <div className="mx-3 mt-2 p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">{error}</div>}

        <div
          ref={viewportRef}
          className="relative flex-1 overflow-auto p-6 flex bg-[#52565E]"
        >
          {loading && (
            <div className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-2xs flex items-center justify-center p-4">
              <div className="w-full max-w-sm bg-white rounded-2xl border border-slate-200 shadow-2xl p-5 flex flex-col items-center gap-3 text-center">
                <div className="relative w-12 h-12 flex items-center justify-center">
                  <div className="absolute inset-0 rounded-full border-4 border-emerald-100" />
                  <div className="absolute inset-0 rounded-full border-4 border-[#087F5B] border-t-transparent animate-spin" />
                  <span className="text-[11px] font-extrabold font-mono text-[#087F5B]">{Math.max(8, loadPct)}%</span>
                </div>
                <div className="text-xs font-extrabold text-slate-800">
                  {loadText || 'Đang xử lý file PDF...'}
                </div>
                <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-[#087F5B] to-emerald-400 transition-all duration-150 rounded-full"
                    style={{ width: `${Math.max(10, loadPct)}%` }}
                  />
                </div>
              </div>
            </div>
          )}
          {rawPages.length === 0 ? (
            <div className="m-auto w-full max-w-lg">
              <PkUploadDropzone
                accept=".pdf,application/pdf"
                title={loading ? 'Đang đọc file PDF...' : 'Thả file PDF vào đây hoặc bấm chọn'}
                subtitle="Hỗ trợ Xáo trộn, Co giãn, Cắt lề, Dịch gáy, Mã lệnh in, Tách cụm, Chèn trang, Chồng PDF Vector & Lật gương"
                onFilesSelected={(files) => handleUpload(files?.[0])}
              />
            </div>
          ) : currentTool === 'organizer' ? (
            /* GRID OF DRAGGABLE PAGE CARDS */
            <div className="w-full self-start grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3.5">
              {organizedPages.map((item, idx) => {
                const srcPg = !item.isBlank ? rawPages[item.origIndex] : null;
                return (
                  <div
                    key={item.id}
                    draggable
                    onDragStart={() => setDragIdx(idx)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (dragIdx === null || dragIdx === idx) return;
                      setOrganizedPages((prev) => {
                        const next = [...prev];
                        const [moved] = next.splice(dragIdx, 1);
                        next.splice(idx, 0, moved);
                        return next;
                      });
                      setDragIdx(null);
                    }}
                    className={`bg-white rounded-xl border-2 p-2.5 flex flex-col items-center gap-2 shadow-xs transition-all cursor-grab ${
                      dragIdx === idx ? 'border-violet-500 opacity-60' : 'border-slate-200 hover:border-[#087F5B]'
                    }`}
                  >
                    <div className="w-full flex items-center justify-between text-[11px] font-bold text-slate-700">
                      <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-[#087F5B]">#{idx + 1}</span>
                      <span className="text-[10px] font-mono text-slate-400">
                        {item.isBlank ? 'Trang trắng' : `Gốc T${item.origIndex + 1}`}
                        {item.rotate > 0 ? ` · ${item.rotate}°` : ''}
                      </span>
                    </div>

                    <div className="w-full h-36 bg-slate-100 rounded-lg border border-slate-200 flex items-center justify-center overflow-hidden p-1.5">
                      {item.isBlank ? (
                        <span className="text-xs italic text-slate-400">(Trang trắng {item.wMm}×{item.hMm}mm)</span>
                      ) : (
                        <img
                          src={srcPg?.dataUrl}
                          alt={`Trang ${idx + 1}`}
                          style={{ transform: `rotate(${item.rotate}deg)` }}
                          className="max-w-full max-h-full object-contain bg-white shadow-2xs transition-transform"
                        />
                      )}
                    </div>

                    <div className="w-full grid grid-cols-4 gap-1 pt-1 border-t border-slate-100">
                      <button
                        onClick={() => rotateItem(idx, 90)}
                        title="Xoay 90°"
                        className="py-1 rounded bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700 cursor-pointer"
                      >
                        ↻
                      </button>
                      <button
                        onClick={() => duplicateItem(idx)}
                        title="Nhân bản trang này"
                        className="py-1 rounded bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700 cursor-pointer"
                      >
                        ⧉
                      </button>
                      <button
                        onClick={() => insertBlankAfter(idx)}
                        title="Chèn trang trắng vào sau"
                        className="py-1 rounded bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700 cursor-pointer"
                      >
                        ＋⬜
                      </button>
                      <button
                        onClick={() => deleteItem(idx)}
                        title="Xóa trang này"
                        className="py-1 rounded bg-rose-50 hover:bg-rose-100 text-xs font-bold text-rose-600 cursor-pointer"
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            /* LIVE SINGLE-PAGE VISUAL SIMULATION FOR RESIZE / CROP / TRIM & SHIFT */
            curPage && (() => {
              const basePxPerMm = (440 / Math.max(curPage.widthMm, curPage.heightMm)) * zoom;

              if (currentTool === 'resize') {
                let tw = Math.max(10, Number(targetWmm) || 210);
                let th = Math.max(10, Number(targetHmm) || 297);
                if (resizeOrientation === 'landscape' && tw < th) [tw, th] = [th, tw];
                else if (resizeOrientation === 'portrait' && tw > th) [tw, th] = [th, tw];
                else if (resizeOrientation === 'auto') {
                  const isLand = curPage.widthMm > curPage.heightMm;
                  if ((isLand && tw < th) || (!isLand && tw > th)) [tw, th] = [th, tw];
                }
                const bleed = Math.max(0, Number(addBleedMm) || 0);
                const totalW = tw + bleed * 2;
                const totalH = th + bleed * 2;
                const scale = (440 / Math.max(totalW, totalH)) * zoom;

                let drawW = tw * scale;
                let drawH = th * scale;
                let leftPx = bleed * scale;
                let topPx = bleed * scale;
                if (resizeFitMode === 'fit') {
                  const s = Math.min(tw / curPage.widthMm, th / curPage.heightMm);
                  drawW = curPage.widthMm * s * scale;
                  drawH = curPage.heightMm * s * scale;
                  leftPx = bleed * scale + (tw * scale - drawW) / 2;
                  topPx = bleed * scale + (th * scale - drawH) / 2;
                } else if (resizeFitMode === 'fill') {
                  const s = Math.max(totalW / curPage.widthMm, totalH / curPage.heightMm);
                  drawW = curPage.widthMm * s * scale;
                  drawH = curPage.heightMm * s * scale;
                  leftPx = (totalW * scale - drawW) / 2;
                  topPx = (totalH * scale - drawH) / 2;
                } else if (resizeFitMode === 'center100') {
                  drawW = curPage.widthMm * scale;
                  drawH = curPage.heightMm * scale;
                  leftPx = bleed * scale + (tw * scale - drawW) / 2;
                  topPx = bleed * scale + (th * scale - drawH) / 2;
                } else {
                  drawW = totalW * scale;
                  drawH = totalH * scale;
                  leftPx = 0;
                  topPx = 0;
                }

                return (
                  <div
                    className="m-auto relative bg-white shadow-xl overflow-hidden border border-slate-400 shrink-0"
                    style={{ width: Math.round(totalW * scale), height: Math.round(totalH * scale) }}
                  >
                    <img
                      src={curPage.dataUrl}
                      alt="Resize preview"
                      style={{ position: 'absolute', left: leftPx, top: topPx, width: drawW, height: drawH }}
                    />
                    {/* TrimBox Blue Line */}
                    <div
                      className="absolute border-2 border-blue-600 pointer-events-none"
                      style={{
                        left: bleed * scale,
                        top: bleed * scale,
                        width: tw * scale,
                        height: th * scale,
                      }}
                    />
                    {bleed > 0 && (
                      <div className="absolute inset-0 border-2 border-dashed border-rose-500 pointer-events-none" />
                    )}
                    <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-slate-900/80 text-white text-[11px] font-mono">
                      Khổ mới: {tw} × {th} mm {bleed > 0 ? `(+${bleed}mm Bleed)` : ''}
                    </div>
                  </div>
                );
              }

              if (currentTool === 'crop') {
                const wPx = Math.round(curPage.widthMm * basePxPerMm);
                const hPx = Math.round(curPage.heightMm * basePxPerMm);
                const safeIdx = Math.min(activePageIdx, Math.max(0, rawPages.length - 1));
                const activePerPageBox = autoTrimPageBoxes?.[safeIdx]?.found
                  ? autoTrimPageBoxes[safeIdx]
                  : null;
                const effLeftMm = activePerPageBox ? activePerPageBox.trimLeftMm : Number(cropLeftMm) || 0;
                const effRightMm = activePerPageBox ? activePerPageBox.trimRightMm : Number(cropRightMm) || 0;
                const effTopMm = activePerPageBox ? activePerPageBox.trimTopMm : Number(cropTopMm) || 0;
                const effBottomMm = activePerPageBox ? activePerPageBox.trimBottomMm : Number(cropBottomMm) || 0;

                const cL = Math.min(curPage.widthMm * 0.45, Math.max(0, effLeftMm)) * basePxPerMm;
                const cR = Math.min(curPage.widthMm * 0.45, Math.max(0, effRightMm)) * basePxPerMm;
                const cT = Math.min(curPage.heightMm * 0.45, Math.max(0, effTopMm)) * basePxPerMm;
                const cB = Math.min(curPage.heightMm * 0.45, Math.max(0, effBottomMm)) * basePxPerMm;
                const croppedW = Math.max(1, curPage.widthMm - effLeftMm - effRightMm);
                const croppedH = Math.max(1, curPage.heightMm - effTopMm - effBottomMm);
                const ignorePxX =
                  autoTrimIgnoreEdgeMm > 0
                    ? Math.min(curPage.widthMm * 0.42, autoTrimIgnoreEdgeMm) * basePxPerMm
                    : 0;
                const ignorePxY =
                  autoTrimIgnoreEdgeMm > 0
                    ? Math.min(curPage.heightMm * 0.42, autoTrimIgnoreEdgeMm) * basePxPerMm
                    : 0;

                return (
                  <div className="m-auto relative bg-white shadow-xl border border-slate-400 shrink-0" style={{ width: wPx, height: hPx }}>
                    <img src={curPage.dataUrl} alt="Crop preview" className="w-full h-full block" />
                    {autoTrimIgnoreEdgeMm > 0 && (
                      <div
                        className="absolute border border-dashed border-amber-400/85 pointer-events-none"
                        style={{
                          left: ignorePxX,
                          top: ignorePxY,
                          right: ignorePxX,
                          bottom: ignorePxY,
                        }}
                      />
                    )}
                    {/* Dark shaded mask outside crop region */}
                    <div className="absolute top-0 left-0 right-0 bg-slate-900/45 pointer-events-none" style={{ height: cT }} />
                    <div className="absolute bottom-0 left-0 right-0 bg-slate-900/45 pointer-events-none" style={{ height: cB }} />
                    <div
                      className="absolute left-0 bg-slate-900/45 pointer-events-none"
                      style={{ top: cT, bottom: cB, width: cL }}
                    />
                    <div
                      className="absolute right-0 bg-slate-900/45 pointer-events-none"
                      style={{ top: cT, bottom: cB, width: cR }}
                    />
                    {/* Active Crop rectangle */}
                    <div
                      className="absolute border-2 border-dashed border-rose-600 pointer-events-none"
                      style={{ left: cL, top: cT, right: cR, bottom: cB }}
                    />
                    <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-rose-600 text-white text-[11px] font-mono font-bold">
                      {activePerPageBox
                        ? `Trang ${safeIdx + 1} (Độc lập): ${croppedW.toFixed(1)} × ${croppedH.toFixed(1)} mm`
                        : `Sau cắt: ${croppedW.toFixed(1)} × ${croppedH.toFixed(1)} mm`}
                    </div>
                  </div>
                );
              }

              if (currentTool === 'splitSheet') {
                const wPx = Math.round(curPage.widthMm * basePxPerMm);
                const hPx = Math.round(curPage.heightMm * basePxPerMm);
                const safeIdx = Math.min(activePageIdx, Math.max(0, rawPages.length - 1));
                const visiblePageIslands = splitIslands.filter(
                  (it) => (it.pageIndex ?? safeIdx) === safeIdx
                );
                const ignorePxX =
                  splitIgnoreEdgeMm > 0
                    ? Math.min(curPage.widthMm * 0.42, splitIgnoreEdgeMm) * basePxPerMm
                    : 0;
                const ignorePxY =
                  splitIgnoreEdgeMm > 0
                    ? Math.min(curPage.heightMm * 0.42, splitIgnoreEdgeMm) * basePxPerMm
                    : 0;

                return (
                  <div className="m-auto flex flex-col items-center gap-2.5 shrink-0 select-none">
                    <div
                      className="relative bg-white shadow-xl border border-slate-400"
                      style={{ width: wPx, height: hPx }}
                    >
                      <img src={curPage.dataUrl} alt="Split sticker sheet preview" className="w-full h-full block" />
                      {splitIgnoreEdgeMm > 0 && (
                        <div
                          className="absolute border border-dashed border-amber-400/90 pointer-events-none"
                          style={{
                            left: ignorePxX,
                            top: ignorePxY,
                            right: ignorePxX,
                            bottom: ignorePxY,
                          }}
                        />
                      )}
                      {visiblePageIslands.map((island) => {
                        const isSel = island.selected !== false;
                        const padBox = island.paddedBoxMm || island;
                        const padLeftPx = padBox.xMm * basePxPerMm;
                        const padTopPx = padBox.yMm * basePxPerMm;
                        const padWpx = padBox.widthMm * basePxPerMm;
                        const padHpx = padBox.heightMm * basePxPerMm;

                        const tightLeftPx = island.xMm * basePxPerMm;
                        const tightTopPx = island.yMm * basePxPerMm;
                        const tightWpx = island.widthMm * basePxPerMm;
                        const tightHpx = island.heightMm * basePxPerMm;
                        const alignRight = tightLeftPx > wPx * 0.55;
                        const placeInsideTop = tightTopPx < 22;

                        return (
                          <React.Fragment key={island.id}>
                            {isSel && (
                              <div
                                className="absolute border border-dashed border-[#087F5B]/65 pointer-events-none rounded-xs"
                                style={{
                                  left: padLeftPx,
                                  top: padTopPx,
                                  width: padWpx,
                                  height: padHpx,
                                }}
                              />
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                setSplitIslands((prev) =>
                                  prev.map((it) =>
                                    it.id === island.id ? { ...it, selected: it.selected === false } : it
                                  )
                                )
                              }
                              title={`${island.displayLabel || island.label}: ${island.widthMm.toFixed(1)} × ${island.heightMm.toFixed(1)} mm — Bấm để chọn / bỏ chọn`}
                              className={`absolute transition-all cursor-pointer rounded-xs ${
                                isSel
                                  ? 'border-2 border-[#087F5B] bg-[#087F5B]/10 hover:bg-[#087F5B]/20'
                                  : 'border border-dashed border-slate-400 bg-slate-500/15 opacity-55 hover:opacity-85'
                              }`}
                              style={{
                                left: tightLeftPx,
                                top: tightTopPx,
                                width: tightWpx,
                                height: tightHpx,
                              }}
                            >
                              <span
                                className={`absolute ${placeInsideTop ? 'top-0.5' : '-top-5'} ${alignRight ? 'right-0' : 'left-0'} max-w-[170px] truncate px-1.5 py-0.5 rounded text-[10px] font-mono font-extrabold whitespace-nowrap shadow-xs z-10 ${
                                  isSel ? 'bg-[#087F5B] text-white' : 'bg-slate-600 text-white'
                                }`}
                              >
                                {island.displayLabel || island.label} · {island.widthMm.toFixed(1)}×{island.heightMm.toFixed(1)}mm
                                {Math.abs(island.estimatedTiltDeg || 0) >= 1.5
                                  ? ` · ${island.estimatedTiltDeg > 0 ? '+' : ''}${island.estimatedTiltDeg}°`
                                  : ''}
                              </span>
                            </button>
                          </React.Fragment>
                        );
                      })}
                    </div>
                    <div className="px-3 py-1 rounded-full bg-[#087F5B] text-white text-[11px] font-mono font-bold shadow whitespace-nowrap">
                      {splitScanning
                        ? 'Đang quét nhận diện mẫu tem...'
                        : splitAllPages && rawPages.length > 1
                        ? `Trang ${safeIdx + 1}/${rawPages.length}: ${visiblePageIslands.length} tem · Toàn bộ ${rawPages.length} trang: ${selectedSplitCount}/${splitIslands.length} trang vector`
                        : `Đã phát hiện ${splitIslands.length} tem · Chọn xuất ${selectedSplitCount} trang vector`}
                    </div>
                  </div>
                );
              }

              if (currentTool === 'overlay') {
                const wPx = Math.round(curPage.widthMm * basePxPerMm);
                const hPx = Math.round(curPage.heightMm * basePxPerMm);
                const ptToPx = (basePxPerMm / MM_TO_PT);
                const previewFontPx = Math.max(8, (Number(overlayFontSize) || 36) * ptToPx);
                const logoWpx = Math.max(12, (Number(overlayLogoWidthMm) || 28) * basePxPerMm);
                const padPx = 10 * basePxPerMm;
                const logoPosStyle =
                  overlayLogoPosition === 'top-left'
                    ? { top: padPx, left: padPx }
                    : overlayLogoPosition === 'bottom-left'
                    ? { bottom: padPx, left: padPx }
                    : overlayLogoPosition === 'bottom-right'
                    ? { bottom: padPx, right: padPx }
                    : overlayLogoPosition === 'center'
                    ? { top: '50%', left: '50%', transform: 'translate(-50%, -50%)' }
                    : { top: padPx, right: padPx };

                return (
                  <div
                    className="m-auto relative bg-white shadow-xl overflow-hidden border border-slate-400 shrink-0"
                    style={{ width: wPx, height: hPx }}
                  >
                    <img src={curPage.dataUrl} alt="Overlay preview" className="w-full h-full block" />
                    {overlayText.trim() && overlayLayout === 'center' && (
                      <div
                        className="absolute inset-0 flex items-center justify-center pointer-events-none select-none"
                        style={{ opacity: overlayOpacity }}
                      >
                        <span
                          className="font-bold whitespace-nowrap"
                          style={{
                            color: overlayColor,
                            fontSize: `${previewFontPx}px`,
                            transform: `rotate(${-overlayAngle}deg)`,
                          }}
                        >
                          {overlayText}
                        </span>
                      </div>
                    )}
                    {overlayText.trim() && overlayLayout === 'tile' && (
                      <div
                        className="absolute inset-0 grid grid-cols-3 grid-rows-3 pointer-events-none select-none"
                        style={{ opacity: overlayOpacity }}
                      >
                        {Array.from({ length: 9 }).map((_, idx) => (
                          <div key={idx} className="flex items-center justify-center overflow-hidden">
                            <span
                              className="font-bold whitespace-nowrap"
                              style={{
                                color: overlayColor,
                                fontSize: `${previewFontPx * 0.75}px`,
                                transform: `rotate(${-overlayAngle}deg)`,
                              }}
                            >
                              {overlayText}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                    {overlayText.trim() && (overlayLayout === 'header' || overlayLayout === 'footer') && (
                      <div
                        className={`absolute inset-x-0 flex justify-center pointer-events-none select-none ${
                          overlayLayout === 'header' ? 'top-3' : 'bottom-3'
                        }`}
                        style={{ opacity: overlayOpacity }}
                      >
                        <span
                          className="font-bold whitespace-nowrap"
                          style={{ color: overlayColor, fontSize: `${previewFontPx}px` }}
                        >
                          {overlayText}
                        </span>
                      </div>
                    )}
                    {overlayLogoPreviewUrl && (
                      <img
                        src={overlayLogoPreviewUrl}
                        alt="Logo overlay"
                        className="absolute pointer-events-none select-none"
                        style={{
                          ...logoPosStyle,
                          width: logoWpx,
                          opacity: overlayLogoOpacity,
                        }}
                      />
                    )}
                    <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-slate-900/80 text-white text-[11px] font-mono">
                      Watermark · {Math.round(overlayOpacity * 100)}% · {overlayAngle}°
                    </div>
                  </div>
                );
              }

              if (currentTool === 'headerFooter') {
                const wPx = Math.round(curPage.widthMm * basePxPerMm);
                const hPx = Math.round(curPage.heightMm * basePxPerMm);
                const ptToPx = basePxPerMm / MM_TO_PT;
                const previewFontPx = Math.max(8, (Number(hfFontSizePt) || 9) * ptToPx);
                const marginPx = Math.max(4, (Number(hfMarginMm) || 5) * basePxPerMm);
                const pageNum = activePageIdx + 1;
                const isEven = pageNum % 2 === 0;
                const effLoc = hfAlternateOddEven && isEven ? mirrorAnchorHorizontal(hfLocation) : hfLocation;
                const matchedIndices = parsePageExpression(hfPagesExpr || 'all', rawPages.length);
                const isTargeted = matchedIndices.includes(activePageIdx);
                const previewText = String(hfTemplate || '')
                  .replaceAll('[page-number]', String(pageNum))
                  .replaceAll('[page-count]', String(rawPages.length))
                  .replaceAll('[sheet-number]', String(Math.ceil(pageNum / 2)))
                  .replaceAll('[sheet-count]', String(Math.ceil(rawPages.length / 2)))
                  .replaceAll('[file-name]', sourceFile?.name || 'document.pdf')
                  .replaceAll('[timestamp]', new Date().toISOString().slice(0, 16).replace('T', ' '));
                const anchorStyle = getAnchorPreviewStyle(effLoc, marginPx, marginPx);

                return (
                  <div
                    className="m-auto relative bg-white shadow-xl overflow-hidden border border-slate-400 shrink-0"
                    style={{ width: wPx, height: hPx }}
                  >
                    <img src={curPage.dataUrl} alt="Header/Footer preview" className="w-full h-full block" />
                    {isTargeted && previewText.trim() && (
                      <div
                        className="pointer-events-none select-none px-1.5 py-0.5 rounded bg-emerald-50/85 border border-[#087F5B]/40 text-[#0F172A] font-semibold whitespace-nowrap"
                        style={{
                          ...anchorStyle,
                          fontSize: `${previewFontPx}px`,
                          transform: `${anchorStyle.transform || ''} rotate(${-Number(hfRotateDeg || 0)}deg)`.trim(),
                        }}
                      >
                        {previewText}
                      </div>
                    )}
                    <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-slate-900/80 text-white text-[11px] font-mono">
                      Mã lệnh in · {isTargeted ? (ANCHOR_GRID_CELLS.find((c) => c.key === effLoc)?.label || effLoc) : 'Bỏ qua trang này'} · {matchedIndices.length}/{rawPages.length} trang
                    </div>
                  </div>
                );
              }

              if (currentTool === 'split') {
                const wPx = Math.round(curPage.widthMm * basePxPerMm);
                const hPx = Math.round(curPage.heightMm * basePxPerMm);
                const safeChunk = Math.max(1, parseInt(splitChunkSize, 10) || 2000);
                const totalParts = Math.max(1, Math.ceil(rawPages.length / safeChunk));
                const curPart = Math.floor(activePageIdx / safeChunk) + 1;

                return (
                  <div
                    className="m-auto relative bg-white shadow-xl overflow-hidden border border-slate-400 shrink-0"
                    style={{ width: wPx, height: hPx }}
                  >
                    <img src={curPage.dataUrl} alt="Split preview" className="w-full h-full block" />
                    <div className="absolute top-2 left-2 px-2.5 py-1 rounded-lg bg-[#087F5B] text-white text-xs font-bold shadow">
                      Phần {curPart} / {totalParts} (Cụm {safeChunk} trang)
                    </div>
                    <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-slate-900/80 text-white text-[11px] font-mono">
                      Tổng {rawPages.length} trang → {totalParts} file {totalParts > 1 ? '(ZIP)' : '(PDF)'}
                    </div>
                  </div>
                );
              }

              if (currentTool === 'insertPages') {
                const wPx = Math.round(curPage.widthMm * basePxPerMm);
                const hPx = Math.round(curPage.heightMm * basePxPerMm);
                return (
                  <div
                    className="m-auto relative bg-white shadow-xl overflow-hidden border border-slate-400 shrink-0"
                    style={{ width: wPx, height: hPx }}
                  >
                    <img src={curPage.dataUrl} alt="Insert pages preview" className="w-full h-full block" />
                    <div className="absolute top-2 left-2 px-2.5 py-1 rounded-lg bg-[#087F5B] text-white text-xs font-bold shadow">
                      {insertPdfBytes
                        ? `Chèn "${insertFileName}" (${insertPageCount} tr) trước trang ${insertBeforePage}${
                            repeatEveryPages > 0 ? ` · Lặp mỗi ${repeatEveryPages} tr` : ''
                          }`
                        : 'Chưa chọn file PDF thứ 2 để chèn'}
                    </div>
                  </div>
                );
              }

              if (currentTool === 'pdfOverlay') {
                const wPx = Math.round(curPage.widthMm * basePxPerMm);
                const hPx = Math.round(curPage.heightMm * basePxPerMm);
                const matched = parsePageExpression(vectorOverlayPagesExpr || 'all', rawPages.length);
                const isTargeted = matched.includes(activePageIdx);
                const anchorStyle = getAnchorPreviewStyle(
                  vectorOverlayLocation,
                  Math.max(4, Math.abs(Number(vectorOverlayPadXmm) || 0) * basePxPerMm),
                  Math.max(4, Math.abs(Number(vectorOverlayPadYmm) || 0) * basePxPerMm)
                );
                return (
                  <div
                    className="m-auto relative bg-white shadow-xl overflow-hidden border border-slate-400 shrink-0"
                    style={{ width: wPx, height: hPx }}
                  >
                    <img src={curPage.dataUrl} alt="PDF Vector Overlay preview" className="w-full h-full block" />
                    {isTargeted && (
                      <div
                        className="pointer-events-none px-2.5 py-1.5 rounded-lg border-2 border-dashed border-[#087F5B] bg-[#DDF5EC]/75 text-[#064E3B] text-[11px] font-bold shadow-xs"
                        style={{ ...anchorStyle, opacity: vectorOverlayOpacity }}
                      >
                        {vectorOverlayFileName
                          ? `Vector: ${vectorOverlayFileName}`
                          : 'Vị trí chồng PDF Vector'}
                      </div>
                    )}
                    <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-slate-900/80 text-white text-[11px] font-mono">
                      Chồng Vector · {Math.round(vectorOverlayOpacity * 100)}% · {matched.length}/{rawPages.length} trang
                    </div>
                  </div>
                );
              }

              if (currentTool === 'flipShuffle') {
                const wPx = Math.round(curPage.widthMm * basePxPerMm);
                const hPx = Math.round(curPage.heightMm * basePxPerMm);
                const flipTargets = parsePageExpression(flipPagesExpr || 'even', rawPages.length);
                const willFlip = flipShuffleMode === 'flip' && flipTargets.includes(activePageIdx);
                const flipTransform = willFlip
                  ? flipAxis === 'vertical'
                    ? 'scaleY(-1)'
                    : 'scaleX(-1)'
                  : undefined;
                const shufflePlan =
                  flipShuffleMode === 'shuffle'
                    ? parseShuffleExpression(shuffleExpr || 'all', rawPages.length)
                    : [];

                return (
                  <div
                    className="m-auto relative bg-white shadow-xl overflow-hidden border border-slate-400 shrink-0"
                    style={{ width: wPx, height: hPx }}
                  >
                    <img
                      src={curPage.dataUrl}
                      alt="Flip & Shuffle preview"
                      className="w-full h-full block transition-transform"
                      style={flipTransform ? { transform: flipTransform } : undefined}
                    />
                    <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-slate-900/80 text-white text-[11px] font-mono">
                      {flipShuffleMode === 'flip'
                        ? willFlip
                          ? `Lật gương ${flipAxis === 'vertical' ? 'Dọc' : 'Ngang'} (${flipTargets.length} trang)`
                          : `Giữ nguyên trang #${activePageIdx + 1}`
                        : `Shuffle: ${shufflePlan.length} trang đầu ra`}
                    </div>
                  </div>
                );
              }

              if (currentTool === 'colorManage') {
                const wPx = Math.round(curPage.widthMm * basePxPerMm);
                const hPx = Math.round(curPage.heightMm * basePxPerMm);
                return (
                  <div
                    className="m-auto relative bg-white shadow-xl overflow-hidden border border-slate-400 shrink-0"
                    style={{ width: wPx, height: hPx }}
                  >
                    <img src={curPage.dataUrl} alt="Color management preview" className="w-full h-full block" />
                    <div className="absolute bottom-2 right-2 px-2.5 py-0.5 rounded bg-slate-900/85 text-white text-[11px] font-mono whitespace-nowrap">
                      Quản lý màu &amp; Nét mảnh · Trang {activePageIdx + 1}/{rawPages.length}
                    </div>
                  </div>
                );
              }

              // Trim & Shift preview
              const isOdd = (activePageIdx + 1) % 2 === 1;
              const sxMm = isOdd ? Number(oddShiftX) || 0 : Number(evenShiftX) || 0;
              const syMm = isOdd ? Number(oddShiftY) || 0 : Number(evenShiftY) || 0;
              const outW = Number(trimFinalWmm) > 5 ? Number(trimFinalWmm) : curPage.widthMm;
              const outH = Number(trimFinalHmm) > 5 ? Number(trimFinalHmm) : curPage.heightMm;
              const scale = (440 / Math.max(outW, outH)) * zoom;
              const sFactor = Math.max(0.1, (Number(shiftScalePct) || 100) / 100);
              const drawW = curPage.widthMm * sFactor * scale;
              const drawH = curPage.heightMm * sFactor * scale;
              const leftPx = (outW * scale - drawW) / 2 + sxMm * scale;
              const topPx = (outH * scale - drawH) / 2 - syMm * scale;

              return (
                <div
                  className="m-auto relative bg-white shadow-xl overflow-hidden border-2 border-blue-600 shrink-0"
                  style={{ width: Math.round(outW * scale), height: Math.round(outH * scale) }}
                >
                  <img
                    src={curPage.dataUrl}
                    alt="Trim & Shift preview"
                    style={{ position: 'absolute', left: leftPx, top: topPx, width: drawW, height: drawH }}
                  />
                  {/* Center Crosshair Guide */}
                  <div className="absolute inset-y-0 left-1/2 border-l border-dashed border-emerald-500/60 pointer-events-none" />
                  <div className="absolute inset-x-0 top-1/2 border-t border-dashed border-emerald-500/60 pointer-events-none" />
                  <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded bg-slate-900/80 text-white text-[11px] font-mono">
                    Trang {isOdd ? 'LẺ' : 'CHẴN'} · Dịch X: {sxMm > 0 ? `+${sxMm}` : sxMm}mm, Y: {syMm > 0 ? `+${syMm}` : syMm}mm
                  </div>
                </div>
              );
            })()
          )}
        </div>
      </main>

      {/* 2. MIDDLE-RIGHT: SETTINGS PANEL FOR CURRENT FILE PREP TOOL (CSS-hidden on collapse/Focus) */}
      <aside
        className={`${
          settingsCollapsed || isFocusMode
            ? 'hidden'
            : 'w-[288px] xl:w-[320px] flex'
        } pk-panel-transition bg-white border-l border-[#E2E8F0] flex-col overflow-hidden h-full shrink-0`}
      >
        <div className="flex-1 min-h-0 overflow-y-auto p-3.5 flex flex-col gap-3">
        <div className="flex items-start justify-between gap-2 border-b border-[#E2E8F0] pb-2">
          <div className="min-w-0">
            <div className="text-[11.5px] font-extrabold text-[#17212F] uppercase truncate">
              {currentTabMeta.title}
            </div>
            <div className="text-[10px] text-[#64748B] mt-0.5">
              {currentTabMeta.subtitle}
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

        {/* File Upload box */}
        <PkUploadDropzone
          compact
          accept=".pdf,application/pdf"
          title={sourceFile ? `${sourceFile.name} (${rawPages.length} trang)` : 'Thả hoặc chọn file PDF nguồn'}
          onFilesSelected={(files) => handleUpload(files?.[0])}
        />

        {/* TOOL-SPECIFIC CONTROLS */}
        {currentTool === 'organizer' && (
          <div className="flex flex-col gap-2.5">
            <span className="text-xs font-bold text-slate-800">Thao tác hàng loạt ({organizedPages.length} trang)</span>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => setOrganizedPages((prev) => [...prev].reverse())}
                disabled={organizedPages.length < 2}
                className="px-2.5 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-40"
              >
                ⇅ Đảo ngược thứ tự
              </button>
              <button
                onClick={() =>
                  setOrganizedPages((prev) => prev.map((it) => ({ ...it, rotate: (it.rotate + 90) % 360 })))
                }
                disabled={organizedPages.length === 0}
                className="px-2.5 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-40"
              >
                ↻ Xoay tất cả 90°
              </button>
              <button
                onClick={() => setOrganizedPages((prev) => prev.filter((_, i) => (i + 1) % 2 === 1))}
                disabled={organizedPages.length < 2}
                className="px-2.5 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-40"
              >
                1,3,5 Giữ trang Lẻ
              </button>
              <button
                onClick={() => setOrganizedPages((prev) => prev.filter((_, i) => (i + 1) % 2 === 0))}
                disabled={organizedPages.length < 2}
                className="px-2.5 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-40"
              >
                2,4,6 Giữ trang Chẵn
              </button>
              <button
                onClick={() => {
                  // Pad to multiple of 4 with blank pages for saddle-stitch booklet
                  const rem = organizedPages.length % 4;
                  if (rem === 0) return;
                  const need = 4 - rem;
                  const ref = curPage || { widthMm: 210, heightMm: 297 };
                  const blanks = Array.from({ length: need }, (_, k) => ({
                    id: `pad4-${Date.now()}-${k}`,
                    origIndex: -1,
                    isBlank: true,
                    rotate: 0,
                    wMm: ref.widthMm,
                    hMm: ref.heightMm,
                  }));
                  setOrganizedPages((prev) => [...prev, ...blanks]);
                }}
                disabled={organizedPages.length === 0}
                className="col-span-2 px-2.5 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-xs font-bold text-[#087F5B] cursor-pointer disabled:opacity-40"
              >
                📖 Tự bù trang trắng cho chẵn bội số 4 (Đóng sách)
              </button>
              <button
                onClick={() =>
                  setOrganizedPages(
                    rawPages.map((pg, idx) => ({
                      id: `pg-reset-${idx}-${Date.now()}`,
                      origIndex: pg.origIndex,
                      isBlank: false,
                      rotate: 0,
                      wMm: pg.widthMm,
                      hMm: pg.heightMm,
                    }))
                  )
                }
                disabled={rawPages.length === 0}
                className="col-span-2 px-2.5 py-1.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-[11px] font-semibold text-slate-500 cursor-pointer disabled:opacity-40"
              >
                ↺ Khôi phục thứ tự gốc ban đầu
              </button>
            </div>
          </div>
        )}

        {currentTool === 'resize' && (
          <div className="flex flex-col gap-2.5">
            <span className="text-xs font-bold text-slate-800">1. Chọn khổ thành phẩm mới</span>
            <select
              value={resizePreset}
              onChange={(e) => {
                const k = e.target.value;
                setResizePreset(k);
                const found = RESIZE_PRESETS.find((p) => p.key === k);
                if (found && k !== 'Custom') {
                  setTargetWmm(found.w);
                  setTargetHmm(found.h);
                }
              }}
              className="bg-white border border-slate-200 rounded-xl px-2.5 py-2 text-xs font-semibold text-slate-800"
            >
              {RESIZE_PRESETS.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.label}
                </option>
              ))}
            </select>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] text-slate-500">Rộng W (mm)</label>
                <input
                  type="number"
                  value={targetWmm}
                  onChange={(e) => {
                    setResizePreset('Custom');
                    setTargetWmm(Math.max(10, parseFloat(e.target.value) || 10));
                  }}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono font-bold"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500">Cao H (mm)</label>
                <input
                  type="number"
                  value={targetHmm}
                  onChange={(e) => {
                    setResizePreset('Custom');
                    setTargetHmm(Math.max(10, parseFloat(e.target.value) || 10));
                  }}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono font-bold"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] text-slate-500">Hướng xoay trang</label>
                <select
                  value={resizeOrientation}
                  onChange={(e) => setResizeOrientation(e.target.value)}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs"
                >
                  <option value="auto">Tự theo trang gốc</option>
                  <option value="portrait">Ép Dọc (Portrait)</option>
                  <option value="landscape">Ép Ngang (Landscape)</option>
                </select>
              </div>
              <div>
                <label className="text-[10px] text-slate-500">Thêm lề Bleed (mm)</label>
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  value={addBleedMm}
                  onChange={(e) => setAddBleedMm(Math.max(0, parseFloat(e.target.value) || 0))}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
            </div>

            <span className="text-xs font-bold text-slate-800 pt-1">2. Chế độ co giãn nội dung</span>
            <select
              value={resizeFitMode}
              onChange={(e) => setResizeFitMode(e.target.value)}
              className="bg-white border border-slate-200 rounded-xl px-2.5 py-2 text-xs font-semibold text-slate-800"
            >
              <option value="fit">Vừa khổ mới (Giữ tỷ lệ, không mất nội dung)</option>
              <option value="fill">Lấp đầy khổ mới (Giữ tỷ lệ, tràn kín lề)</option>
              <option value="stretch">Kéo giãn 2 chiều (Ép khít W × H)</option>
              <option value="center100">Giữ nguyên tỷ lệ 100% (Đặt giữa khổ mới)</option>
            </select>
            {rawPages[activePageIdx] && (() => {
              const risk = analyzePdfResizeRisk({
                srcWmm: rawPages[activePageIdx].widthMm,
                srcHmm: rawPages[activePageIdx].heightMm,
                dstWmm: targetWmm,
                dstHmm: targetHmm,
                fitMode: resizeFitMode,
              });
              if (!risk.valid) return null;
              return (
                <div className={`rounded-lg border px-2.5 py-1.5 text-[10px] leading-snug ${risk.willDistort ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-slate-200 bg-slate-50 text-slate-700'}`}>
                  {risk.willDistort ? '⚠️ ' : 'ℹ️ '}{risk.message}
                </div>
              );
            })()}

            <div className="flex items-center justify-between text-xs pt-1">
              <span className="text-slate-600">Áp dụng cho:</span>
              <select
                value={resizeScope}
                onChange={(e) => setResizeScope(e.target.value)}
                className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-semibold"
              >
                <option value="all">Toàn bộ các trang</option>
                <option value="current">Chỉ trang đang xem (#{activePageIdx + 1})</option>
              </select>
            </div>
          </div>
        )}

        {currentTool === 'crop' && (
          <div className="flex flex-col gap-2.5">
            {/* 1-CLICK AUTO-TRIM WHITE MARGIN RESCUE CARD */}
            <div className="rounded-xl bg-[#E6F4EF]/75 border border-[#087F5B]/35 p-2.5 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11.5px] font-extrabold text-[#064E3B]">
                  Tự động cắt sát viền trắng (1-Click Auto-Trim)
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <label className="text-[10.5px] font-semibold text-[#064E3B]">
                  Chừa lề quanh vùng mực (mm)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  value={autoTrimPaddingMm}
                  onChange={(e) => setAutoTrimPaddingMm(Math.max(0, parseFloat(e.target.value) || 0))}
                  className="w-16 bg-white border border-[#087F5B]/40 rounded-lg px-2 py-1 text-xs font-mono font-bold text-[#087F5B] text-right"
                />
              </div>

              <div className="grid grid-cols-4 gap-1">
                {[0, 1, 2, 3].map((pad) => (
                  <button
                    key={pad}
                    type="button"
                    onClick={() => {
                      setAutoTrimPaddingMm(pad);
                      if (pdfBytes && rawPages.length > 0) {
                        handleAutoTrimDetect({ paddingMm: pad });
                      }
                    }}
                    className={`py-1 rounded-lg text-[10.5px] font-mono font-bold border cursor-pointer transition-colors ${
                      Number(autoTrimPaddingMm) === pad
                        ? 'bg-[#087F5B] text-white border-[#087F5B]'
                        : 'bg-white text-[#064E3B] border-[#087F5B]/25 hover:bg-[#DDF5EC]'
                    }`}
                  >
                    {pad} mm
                  </button>
                ))}
              </div>

              {/* Ignore old printer corner crop marks (`ignoreEdgeMarginMm`) */}
              <div className="pt-1 border-t border-[#087F5B]/15 flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[10.5px] font-semibold text-[#064E3B]">
                    Bỏ qua bon cắt cũ sát mép (mm)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="80"
                    step="1"
                    value={autoTrimIgnoreEdgeMm}
                    onChange={(e) =>
                      setAutoTrimIgnoreEdgeMm(Math.max(0, parseFloat(e.target.value) || 0))
                    }
                    className="w-16 bg-white border border-[#087F5B]/40 rounded-lg px-2 py-1 text-xs font-mono font-bold text-[#087F5B] text-right"
                  />
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {[
                    { val: 0, label: 'Tắt (0)' },
                    { val: 5, label: '5 mm' },
                    { val: 10, label: '10 mm' },
                    { val: 15, label: '15 mm' },
                  ].map((pill) => (
                    <button
                      key={pill.val}
                      type="button"
                      onClick={() => {
                        setAutoTrimIgnoreEdgeMm(pill.val);
                        if (pdfBytes && rawPages.length > 0) {
                          handleAutoTrimDetect({ ignoreEdgeMarginMm: pill.val });
                        }
                      }}
                      className={`py-1 rounded-lg text-[10px] font-mono font-bold border cursor-pointer transition-colors ${
                        Number(autoTrimIgnoreEdgeMm) === pill.val
                          ? 'bg-[#087F5B] text-white border-[#087F5B]'
                          : 'bg-white text-[#064E3B] border-[#087F5B]/25 hover:bg-[#DDF5EC]'
                      }`}
                    >
                      {pill.label}
                    </button>
                  ))}
                </div>
              </div>

              {rawPages.length > 1 && (
                <label className="flex items-center justify-between gap-2 text-[10.5px] font-semibold text-[#064E3B] cursor-pointer">
                  <span>Áp dụng đồng bộ tất cả trang (Quét độc lập)</span>
                  <input
                    type="checkbox"
                    checked={autoTrimSyncAllPages}
                    onChange={(e) => {
                      setAutoTrimSyncAllPages(e.target.checked);
                      if (e.target.checked) setCropScope('all');
                      else setAutoTrimPageBoxes(null);
                    }}
                    className="accent-[#087F5B]"
                  />
                </label>
              )}

              <button
                type="button"
                data-testid="auto-trim-detect-btn"
                onClick={() => handleAutoTrimDetect()}
                disabled={!pdfBytes || rawPages.length === 0 || autoTrimDetecting}
                className="w-full py-2 px-2.5 rounded-xl bg-[#087F5B] hover:bg-[#06694B] text-white text-xs font-bold cursor-pointer disabled:opacity-40 shadow-2xs transition-colors"
              >
                {autoTrimDetecting
                  ? 'Đang quét vùng mực...'
                  : rawPages.length > 1 && !autoTrimSyncAllPages
                  ? `✨ Quét vùng mực trang #${activePageIdx + 1}`
                  : '✨ Quét vùng mực tự động'}
              </button>

              {rawPages.length > 1 && (
                <button
                  type="button"
                  data-testid="auto-trim-all-pages-btn"
                  onClick={() => handleAutoTrimDetect({ forceAllPages: true })}
                  disabled={!pdfBytes || rawPages.length === 0 || autoTrimDetecting}
                  className="w-full py-1.5 px-2.5 rounded-xl bg-white hover:bg-[#DDF5EC] border border-[#087F5B] text-[#087F5B] text-[11px] font-extrabold cursor-pointer disabled:opacity-40 transition-colors"
                >
                  {`✨ Auto-Trim tất cả các trang (${rawPages.length} trang độc lập)`}
                </button>
              )}

              {autoTrimSummary?.found && (
                <div className="rounded-lg bg-white border border-[#087F5B]/30 px-2 py-1.5 text-[10.5px] font-mono font-semibold text-[#064E3B] leading-snug">
                  {autoTrimPageBoxes && rawPages.length > 1
                    ? `Đã quét độc lập ${autoTrimPageBoxes.filter((b) => b?.found).length}/${rawPages.length} trang · Trang #${activePageIdx + 1}: ${autoTrimSummary.widthMm} × ${autoTrimSummary.heightMm} mm (T:${autoTrimSummary.trimTopMm} · D:${autoTrimSummary.trimBottomMm} · Tr:${autoTrimSummary.trimLeftMm} · P:${autoTrimSummary.trimRightMm} mm)`
                    : `Đã phát hiện vùng mực: ${autoTrimSummary.widthMm} × ${autoTrimSummary.heightMm} mm (cắt bỏ T:${autoTrimSummary.trimTopMm} · D:${autoTrimSummary.trimBottomMm} · Tr:${autoTrimSummary.trimLeftMm} · P:${autoTrimSummary.trimRightMm} mm)`}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-800 whitespace-nowrap">1. Lề cắt bỏ 4 cạnh (mm)</span>
              <button
                type="button"
                onClick={() => {
                  setAutoTrimPageBoxes(null);
                  setAutoTrimSummary(null);
                  setCropTopMm(0);
                  setCropBottomMm(0);
                  setCropLeftMm(0);
                  setCropRightMm(0);
                }}
                disabled={!curPage}
                className="px-2 py-0.5 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-600 text-[10.5px] font-semibold whitespace-nowrap cursor-pointer disabled:opacity-40 shrink-0"
              >
                Đặt lại 0
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] text-slate-500">Cắt Trên (mm)</label>
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  value={cropTopMm}
                  onChange={(e) => {
                    setAutoTrimPageBoxes(null);
                    setCropTopMm(Math.max(0, parseFloat(e.target.value) || 0));
                  }}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500">Cắt Dưới (mm)</label>
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  value={cropBottomMm}
                  onChange={(e) => {
                    setAutoTrimPageBoxes(null);
                    setCropBottomMm(Math.max(0, parseFloat(e.target.value) || 0));
                  }}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500">Cắt Trái (mm)</label>
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  value={cropLeftMm}
                  onChange={(e) => {
                    setAutoTrimPageBoxes(null);
                    setCropLeftMm(Math.max(0, parseFloat(e.target.value) || 0));
                  }}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500">Cắt Phải (mm)</label>
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  value={cropRightMm}
                  onChange={(e) => {
                    setAutoTrimPageBoxes(null);
                    setCropRightMm(Math.max(0, parseFloat(e.target.value) || 0));
                  }}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {[0, 2, 3, 5, 10].map((v) => (
                <button
                  key={v}
                  onClick={() => {
                    setAutoTrimPageBoxes(null);
                    setCropTopMm(v);
                    setCropBottomMm(v);
                    setCropLeftMm(v);
                    setCropRightMm(v);
                  }}
                  className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-mono font-semibold text-slate-700 cursor-pointer"
                >
                  4 cạnh = {v}mm
                </button>
              ))}
            </div>

            <span className="text-xs font-bold text-slate-800 pt-1">2. Kiểu áp dụng hộp PDF</span>
            <select
              value={cropBoxTarget}
              onChange={(e) => setCropBoxTarget(e.target.value)}
              className="bg-white border border-slate-200 rounded-xl px-2.5 py-2 text-xs font-semibold text-slate-800"
            >
              <option value="both">Cắt thật (Thu nhỏ cả MediaBox &amp; TrimBox)</option>
              <option value="trimOnly">Chỉ gán TrimBox (Giữ phần ngoài làm Bleed)</option>
            </select>

            <div className="flex items-center justify-between text-xs pt-1">
              <span className="text-slate-600">Phạm vi trang:</span>
              <select
                value={cropScope}
                onChange={(e) => setCropScope(e.target.value)}
                className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-semibold"
              >
                <option value="all">Tất cả các trang</option>
                <option value="odd">Chỉ trang Lẻ (1, 3, 5...)</option>
                <option value="even">Chỉ trang Chẵn (2, 4, 6...)</option>
                <option value="current">Chỉ trang đang xem (#{activePageIdx + 1})</option>
              </select>
            </div>
          </div>
        )}

        {currentTool === 'splitSheet' && (
          <div data-testid="split-sheet-panel" className="flex flex-col gap-2.5">
            {rawPages.length > 1 && (
              <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 p-2.5 flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10.5px] font-bold text-slate-700">Trang nguồn cần tách:</span>
                  <select
                    value={Math.min(activePageIdx, rawPages.length - 1)}
                    onChange={(e) => setActivePageIdx(Number(e.target.value) || 0)}
                    className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono font-bold text-[#087F5B]"
                  >
                    {rawPages.map((pg, idx) => (
                      <option key={pg.origIndex} value={idx}>
                        {`Trang ${idx + 1}/${rawPages.length} (${pg.widthMm}×${pg.heightMm}mm)`}
                      </option>
                    ))}
                  </select>
                </div>

                <label className="flex items-center justify-between gap-2 text-[11px] font-bold text-[#064E3B] bg-[#E6F4EF]/80 px-2.5 py-1.5 rounded-lg border border-[#087F5B]/30 cursor-pointer">
                  <span>{`Tách toàn bộ các trang (${rawPages.length} trang)`}</span>
                  <input
                    type="checkbox"
                    data-testid="split-all-pages-toggle"
                    checked={splitAllPages}
                    onChange={(e) => setSplitAllPages(e.target.checked)}
                    className="accent-[#087F5B]"
                  />
                </label>
              </div>
            )}

            <div className="rounded-xl bg-[#E6F4EF]/75 border border-[#087F5B]/30 p-2.5 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11.5px] font-extrabold text-[#064E3B]">
                  Thông số nhận diện &amp; tách tem
                </span>
                <button
                  type="button"
                  onClick={() => runSplitSheetScan(true)}
                  disabled={!pdfBytes || rawPages.length === 0 || splitScanning}
                  className="px-2.5 py-1 rounded-lg bg-[#087F5B] hover:bg-[#06694B] text-white text-[11px] font-bold cursor-pointer disabled:opacity-40 shadow-2xs"
                >
                  {splitScanning ? 'Đang quét...' : '↻ Quét lại'}
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[10.5px] font-semibold text-slate-700">
                    Khoảng hở tách mẫu (mm)
                  </label>
                  <input
                    type="number"
                    min="0.5"
                    max="50"
                    step="0.5"
                    value={splitMinGapMm}
                    onChange={(e) => setSplitMinGapMm(Math.max(0.5, parseFloat(e.target.value) || 2.5))}
                    className="w-20 bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono font-bold text-[#087F5B] text-right"
                  />
                </div>

                <div className="flex items-center justify-between gap-2">
                  <label className="text-[10.5px] font-semibold text-slate-700">
                    Lề bù Bleed quanh mỗi tem (mm)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="20"
                    step="0.5"
                    value={splitPaddingMm}
                    onChange={(e) => setSplitPaddingMm(Math.max(0, parseFloat(e.target.value) ?? 1.5))}
                    className="w-20 bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono font-bold text-slate-800 text-right"
                  />
                </div>

                <div className="flex items-center justify-between gap-2">
                  <label className="text-[10.5px] font-semibold text-slate-700">
                    Kích thước tem tối thiểu (mm)
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="200"
                    step="1"
                    value={splitMinSizeMm}
                    onChange={(e) => setSplitMinSizeMm(Math.max(1, parseFloat(e.target.value) || 8))}
                    className="w-20 bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono font-bold text-slate-800 text-right"
                  />
                </div>

                {/* Ignore old printer corner crop marks (`ignoreEdgeMarginMm`) */}
                <div className="pt-1.5 border-t border-[#087F5B]/15 flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-[10.5px] font-semibold text-[#064E3B]">
                      Bỏ qua bon cắt cũ sát mép (mm)
                    </label>
                    <input
                      type="number"
                      min="0"
                      max="80"
                      step="1"
                      value={splitIgnoreEdgeMm}
                      onChange={(e) =>
                        setSplitIgnoreEdgeMm(Math.max(0, parseFloat(e.target.value) || 0))
                      }
                      className="w-20 bg-white border border-[#087F5B]/35 rounded-lg px-2 py-1 text-xs font-mono font-bold text-[#087F5B] text-right"
                    />
                  </div>
                  <div className="grid grid-cols-4 gap-1">
                    {[
                      { val: 0, label: 'Tắt (0)' },
                      { val: 5, label: '5 mm' },
                      { val: 10, label: '10 mm' },
                      { val: 15, label: '15 mm' },
                    ].map((pill) => (
                      <button
                        key={pill.val}
                        type="button"
                        onClick={() => setSplitIgnoreEdgeMm(pill.val)}
                        className={`py-1 rounded-lg text-[10px] font-mono font-bold border cursor-pointer transition-colors ${
                          Number(splitIgnoreEdgeMm) === pill.val
                            ? 'bg-[#087F5B] text-white border-[#087F5B]'
                            : 'bg-white text-[#064E3B] border-[#087F5B]/25 hover:bg-[#DDF5EC]'
                        }`}
                      >
                        {pill.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <label className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[#064E3B] bg-white px-2.5 py-1.5 rounded-lg border border-[#087F5B]/25 cursor-pointer">
                <span>Tự nắn thẳng tem bị nghiêng</span>
                <input
                  type="checkbox"
                  checked={splitAutoStraighten}
                  onChange={(e) => setSplitAutoStraighten(e.target.checked)}
                  className="accent-[#087F5B]"
                />
              </label>
            </div>

            <div className="rounded-xl bg-white border border-slate-200 p-2.5 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-extrabold text-slate-800">
                  Danh sách mẫu tem ({selectedSplitCount}/{splitIslands.length})
                </span>
                {splitIslands.length > 0 && (
                  <div className="flex items-center gap-1.5 text-[10.5px] font-bold">
                    <button
                      type="button"
                      onClick={() =>
                        setSplitIslands((prev) => prev.map((it) => ({ ...it, selected: true })))
                      }
                      className="text-[#087F5B] hover:underline cursor-pointer"
                    >
                      Chọn tất cả
                    </button>
                    <span className="text-slate-300">|</span>
                    <button
                      type="button"
                      onClick={() =>
                        setSplitIslands((prev) => prev.map((it) => ({ ...it, selected: false })))
                      }
                      className="text-slate-500 hover:text-rose-600 hover:underline cursor-pointer"
                    >
                      Bỏ chọn
                    </button>
                  </div>
                )}
              </div>

              {splitIslands.length === 0 ? (
                <div className="text-[11px] text-slate-400 py-2 text-center">
                  {!pdfBytes
                    ? 'Tải tờ PDF gộp nhiều mẫu tem để tự động nhận diện...'
                    : splitScanning
                    ? 'Đang quét tách các cụm mẫu tem trên trang...'
                    : 'Không tìm thấy mẫu tem rời nào thỏa điều kiện kích thước.'}
                </div>
              ) : (
                <div className="flex flex-col gap-1 max-h-56 overflow-y-auto pr-0.5">
                  {splitIslands.map((island) => {
                    const isSel = island.selected !== false;
                    return (
                      <label
                        key={island.id}
                        className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg border text-[11px] cursor-pointer transition-colors ${
                          isSel
                            ? 'bg-[#E6F4EF]/65 border-[#087F5B]/35 text-[#064E3B]'
                            : 'bg-slate-50 border-slate-200 text-slate-400'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={isSel}
                            onChange={(e) =>
                              setSplitIslands((prev) =>
                                prev.map((it) =>
                                  it.id === island.id ? { ...it, selected: e.target.checked } : it
                                )
                              )
                            }
                            className="accent-[#087F5B] shrink-0"
                          />
                          <span className="font-mono font-bold truncate">
                            {`${island.displayLabel || island.label}: ${island.widthMm.toFixed(1)} × ${island.heightMm.toFixed(1)} mm`}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0 text-[10px] font-mono">
                          {Math.abs(island.estimatedTiltDeg || 0) >= 1.5 && (
                            <span className="px-1 py-0.5 rounded bg-amber-100 text-amber-800 font-bold">
                              {island.estimatedTiltDeg > 0 ? '+' : ''}
                              {island.estimatedTiltDeg}°
                            </span>
                          )}
                          <span className="text-slate-500">{island.areaCm2}cm²</span>
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}

              <div className="text-[10px] text-[#064E3B] bg-[#DDF5EC]/60 rounded-lg px-2 py-1.5 leading-snug">
                Xuất <strong>100% Vector gốc</strong> qua <code>embedPage(clipBox)</code> — giữ nguyên độ nét chữ nhỏ, mã vạch &amp; màu CMYK/Spot.
              </div>
            </div>
          </div>
        )}

        {currentTool === 'trimShift' && (
          <div className="flex flex-col gap-2.5">
            <span className="text-xs font-bold text-slate-800">1. Dịch chuyển trang LẺ (1, 3, 5...)</span>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] text-slate-500">Dịch Ngang X (mm)</label>
                <input
                  type="number"
                  step="0.5"
                  value={oddShiftX}
                  onChange={(e) => setOddShiftX(parseFloat(e.target.value) || 0)}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono font-bold text-[#087F5B]"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500">Dịch Dọc Y (mm)</label>
                <input
                  type="number"
                  step="0.5"
                  value={oddShiftY}
                  onChange={(e) => setOddShiftY(parseFloat(e.target.value) || 0)}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
            </div>

            <label className="flex items-center justify-between gap-2 text-[11px] text-slate-700 bg-emerald-50/70 px-2.5 py-1.5 rounded-lg border border-emerald-200 cursor-pointer">
              <span>Tự động đảo ngược X cho trang Chẵn (Chừa gáy sách)</span>
              <input
                type="checkbox"
                checked={mirrorEvenShiftX}
                onChange={(e) => setMirrorEvenShiftX(e.target.checked)}
                className="accent-[#087F5B]"
              />
            </label>

            <span className="text-xs font-bold text-slate-800">2. Dịch chuyển trang CHẴN (2, 4, 6...)</span>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] text-slate-500">Dịch Ngang X (mm)</label>
                <input
                  type="number"
                  step="0.5"
                  disabled={mirrorEvenShiftX}
                  value={evenShiftX}
                  onChange={(e) => setEvenShiftX(parseFloat(e.target.value) || 0)}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono disabled:bg-slate-50"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500">Dịch Dọc Y (mm)</label>
                <input
                  type="number"
                  step="0.5"
                  value={evenShiftY}
                  onChange={(e) => setEvenShiftY(parseFloat(e.target.value) || 0)}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
            </div>

            <span className="text-xs font-bold text-slate-800 pt-1">3. Co giãn &amp; Khổ Trim đích</span>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="text-[10px] text-slate-500">Tỷ lệ (%)</label>
                <input
                  type="number"
                  min="20"
                  max="300"
                  value={shiftScalePct}
                  onChange={(e) => setShiftScalePct(parseFloat(e.target.value) || 100)}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500">Trim W (mm)</label>
                <input
                  type="number"
                  value={trimFinalWmm}
                  onChange={(e) => setTrimFinalWmm(Math.max(0, parseFloat(e.target.value) || 0))}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500">Trim H (mm)</label>
                <input
                  type="number"
                  value={trimFinalHmm}
                  onChange={(e) => setTrimFinalHmm(Math.max(0, parseFloat(e.target.value) || 0))}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs font-mono"
                />
              </div>
            </div>
          </div>
        )}

        {currentTool === 'overlay' && (
          <div className="flex flex-col gap-2.5">
            <span className="text-xs font-bold text-slate-800">1. Chữ đóng dấu (Watermark UTF-8)</span>
            <input
              type="text"
              value={overlayText}
              onChange={(e) => setOverlayText(e.target.value)}
              placeholder="Nhập chữ đóng dấu (hỗ trợ tiếng Việt)..."
              className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-800"
            />

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] text-slate-500">Font tiếng Việt</label>
                <select
                  value={overlayFontKey}
                  onChange={(e) => setOverlayFontKey(e.target.value)}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs"
                >
                  {PDF_FONT_CATALOG.map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[10px] text-slate-500">Bố cục đóng dấu</label>
                <select
                  value={overlayLayout}
                  onChange={(e) => setOverlayLayout(e.target.value)}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs"
                >
                  <option value="center">Chéo giữa trang</option>
                  <option value="tile">Lặp lưới 3×3</option>
                  <option value="header">Tiêu đề trên (Header)</option>
                  <option value="footer">Chân trang (Footer)</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="text-[10px] text-slate-500">Cỡ chữ (pt)</label>
                <input
                  type="number"
                  min="6"
                  max="200"
                  value={overlayFontSize}
                  onChange={(e) => setOverlayFontSize(Math.max(6, parseFloat(e.target.value) || 12))}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500">Góc xoay (°)</label>
                <input
                  type="number"
                  min="-90"
                  max="90"
                  value={overlayAngle}
                  onChange={(e) => setOverlayAngle(parseFloat(e.target.value) || 0)}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500">Độ mờ ({Math.round(overlayOpacity * 100)}%)</label>
                <input
                  type="range"
                  min="0.05"
                  max="1"
                  step="0.05"
                  value={overlayOpacity}
                  onChange={(e) => setOverlayOpacity(parseFloat(e.target.value) || 0.25)}
                  className="w-full accent-[#087F5B] mt-2"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-600">Màu chữ:</span>
              <div className="flex items-center gap-1.5">
                {['#DC2626', '#475569', '#0F172A', '#087F5B', '#2563EB'].map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => setOverlayColor(hex)}
                    className={`w-5 h-5 rounded-full border cursor-pointer ${
                      overlayColor === hex ? 'ring-2 ring-offset-1 ring-[#087F5B] border-white' : 'border-slate-300'
                    }`}
                    style={{ backgroundColor: hex }}
                  />
                ))}
                <input
                  type="color"
                  value={overlayColor}
                  onChange={(e) => setOverlayColor(e.target.value)}
                  className="w-6 h-6 p-0 border-0 bg-transparent cursor-pointer"
                />
              </div>
            </div>

            <span className="text-xs font-bold text-slate-800 pt-1">2. Chèn Logo (PNG / JPG — Tùy chọn)</span>
            <label className="w-full cursor-pointer rounded-lg border border-dashed border-slate-300 hover:border-[#087F5B] bg-slate-50 px-2.5 py-2 text-center text-[11px] font-semibold text-slate-700">
              {overlayLogoName ? `🖼️ ${overlayLogoName}` : '+ Chọn ảnh Logo (PNG / JPG)'}
              <input
                type="file"
                accept="image/png,image/jpeg,.png,.jpg,.jpeg"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const buf = new Uint8Array(await file.arrayBuffer());
                  const isPng = file.type === 'image/png' || /\.png$/i.test(file.name);
                  setOverlayLogoBytes(buf);
                  setOverlayLogoType(isPng ? 'png' : 'jpg');
                  setOverlayLogoName(file.name);
                  if (overlayLogoPreviewUrl) URL.revokeObjectURL(overlayLogoPreviewUrl);
                  setOverlayLogoPreviewUrl(URL.createObjectURL(file));
                }}
              />
            </label>

            {overlayLogoBytes && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] text-slate-500">Vị trí Logo</label>
                  <select
                    value={overlayLogoPosition}
                    onChange={(e) => setOverlayLogoPosition(e.target.value)}
                    className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs"
                  >
                    <option value="top-right">Góc trên Phải</option>
                    <option value="top-left">Góc trên Trái</option>
                    <option value="bottom-right">Góc dưới Phải</option>
                    <option value="bottom-left">Góc dưới Trái</option>
                    <option value="center">Chính giữa</option>
                  </select>
                </div>
                <div>
                  <label className="text-[10px] text-slate-500">Rộng Logo (mm)</label>
                  <input
                    type="number"
                    min="6"
                    max="200"
                    value={overlayLogoWidthMm}
                    onChange={(e) => setOverlayLogoWidthMm(Math.max(6, parseFloat(e.target.value) || 28))}
                    className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs font-mono"
                  />
                </div>
                <div className="col-span-2 flex items-center justify-between gap-2">
                  <span className="text-[10px] text-slate-500">Độ rõ Logo ({Math.round(overlayLogoOpacity * 100)}%)</span>
                  <button
                    type="button"
                    onClick={() => {
                      setOverlayLogoBytes(null);
                      setOverlayLogoType(null);
                      setOverlayLogoName('');
                      if (overlayLogoPreviewUrl) URL.revokeObjectURL(overlayLogoPreviewUrl);
                      setOverlayLogoPreviewUrl(null);
                    }}
                    className="text-[11px] text-rose-600 hover:underline cursor-pointer"
                  >
                    Xóa Logo
                  </button>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between text-xs pt-1">
              <span className="text-slate-600">Phạm vi trang:</span>
              <select
                value={overlayScope}
                onChange={(e) => setOverlayScope(e.target.value)}
                className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-semibold"
              >
                <option value="all">Tất cả các trang</option>
                <option value="odd">Chỉ trang Lẻ (1, 3, 5...)</option>
                <option value="even">Chỉ trang Chẵn (2, 4, 6...)</option>
                <option value="current">Chỉ trang đang xem (#{activePageIdx + 1})</option>
              </select>
            </div>
          </div>
        )}

        {currentTool === 'headerFooter' && (
          <div className="flex flex-col gap-2.5">
            <span className="text-xs font-bold text-slate-800">1. Mẫu chữ Mã lệnh in (Header / Footer)</span>
            <input
              type="text"
              value={hfTemplate}
              onChange={(e) => setHfTemplate(e.target.value)}
              placeholder="[file-name] - Trang [page-number]/[page-count]"
              className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-800"
            />
            <div className="flex flex-wrap gap-1">
              {HEADER_FOOTER_CHIPS.map((chip) => (
                <button
                  key={chip.token}
                  type="button"
                  onClick={() =>
                    setHfTemplate((prev) => (prev ? `${prev} ${chip.token}` : chip.token))
                  }
                  className="px-2 py-0.5 rounded-md bg-[#E6F4EF] hover:bg-[#DDF5EC] border border-[#087F5B]/30 text-[10.5px] font-mono font-bold text-[#087F5B] cursor-pointer"
                >
                  + {chip.label}
                </button>
              ))}
            </div>

            <span className="text-xs font-bold text-slate-800 pt-1">2. Vị trí neo 9 điểm</span>
            <div className="grid grid-cols-3 gap-1.5 bg-[#F8FAFC] p-2 rounded-xl border border-slate-200">
              {ANCHOR_GRID_CELLS.map((cell) => {
                const active = hfLocation === cell.key;
                return (
                  <button
                    key={cell.key}
                    type="button"
                    title={cell.label}
                    onClick={() => setHfLocation(cell.key)}
                    className={`py-1.5 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#087F5B] text-white shadow-2xs'
                        : 'bg-white border border-slate-200 text-slate-600 hover:border-[#087F5B] hover:text-[#087F5B]'
                    }`}
                  >
                    {cell.dot} {cell.label.split(' ')[0]}
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] text-slate-500">Font tiếng Việt</label>
                <select
                  value={hfFontKey}
                  onChange={(e) => setHfFontKey(e.target.value)}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs"
                >
                  {PDF_FONT_CATALOG.map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[10px] text-slate-500">Cỡ chữ (pt)</label>
                <input
                  type="number"
                  min="4"
                  max="72"
                  value={hfFontSizePt}
                  onChange={(e) => setHfFontSizePt(Math.max(4, parseFloat(e.target.value) || 9))}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500">Lề cách mép (mm)</label>
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  value={hfMarginMm}
                  onChange={(e) => setHfMarginMm(Math.max(0, parseFloat(e.target.value) || 0))}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500">Góc xoay (°)</label>
                <input
                  type="number"
                  step="90"
                  value={hfRotateDeg}
                  onChange={(e) => setHfRotateDeg(parseFloat(e.target.value) || 0)}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
            </div>

            <label className="flex items-center justify-between gap-2 text-[11px] text-slate-700 bg-[#E6F4EF]/60 px-2.5 py-1.5 rounded-lg border border-[#087F5B]/25 cursor-pointer">
              <span>Đảo Trái ↔ Phải cho trang Chẵn</span>
              <input
                type="checkbox"
                checked={hfAlternateOddEven}
                onChange={(e) => setHfAlternateOddEven(e.target.checked)}
                className="accent-[#087F5B]"
              />
            </label>

            <div>
              <label className="text-[10px] text-slate-500">
                Phạm vi trang ({parsePageExpression(hfPagesExpr || 'all', rawPages.length).length}/{rawPages.length} trang)
              </label>
              <input
                type="text"
                value={hfPagesExpr}
                onChange={(e) => setHfPagesExpr(e.target.value)}
                placeholder="all, odd, even, 1-5, 10-15 even"
                className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
              />
            </div>
          </div>
        )}

        {currentTool === 'split' && (() => {
          const safeChunk = Math.max(1, parseInt(splitChunkSize, 10) || 2000);
          const partCount = rawPages.length > 0 ? Math.ceil(rawPages.length / safeChunk) : 0;
          const previewParts = Array.from({ length: Math.min(partCount, 6) }, (_, idx) => {
            const startPage = idx * safeChunk + 1;
            const endPage = Math.min(rawPages.length, (idx + 1) * safeChunk);
            return { idx: idx + 1, startPage, endPage, count: endPage - startPage + 1 };
          });
          return (
            <div className="flex flex-col gap-2.5">
              <span className="text-xs font-bold text-slate-800">1. Số trang mỗi cụm (Chunk Size)</span>
              <input
                type="number"
                min="1"
                value={splitChunkSize}
                onChange={(e) => setSplitChunkSize(Math.max(1, parseInt(e.target.value, 10) || 1))}
                className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono font-bold text-[#087F5B]"
              />
              <div className="flex flex-wrap gap-1.5">
                {[50, 100, 500, 1000, 2000].map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setSplitChunkSize(v)}
                    className={`px-2 py-1 rounded-lg text-[11px] font-mono font-semibold cursor-pointer ${
                      splitChunkSize === v
                        ? 'bg-[#087F5B] text-white'
                        : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                    }`}
                  >
                    {v} tr
                  </button>
                ))}
              </div>

              <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 p-3 flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-xs font-bold text-[#17212F]">
                  <span>Dự kiến tách thành:</span>
                  <span className="px-2 py-0.5 rounded bg-[#DDF5EC] text-[#087F5B] font-mono">
                    {partCount} phần {partCount > 1 ? '(ZIP)' : '(PDF)'}
                  </span>
                </div>
                {previewParts.map((pt) => (
                  <div key={pt.idx} className="text-[11px] font-mono text-slate-600 flex justify-between">
                    <span>Phần #{pt.idx}</span>
                    <span>
                      Trang {pt.startPage}–{pt.endPage} ({pt.count} tr)
                    </span>
                  </div>
                ))}
                {partCount > 6 && (
                  <div className="text-[10px] text-slate-400 italic">
                    ... và {partCount - 6} phần tiếp theo
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        {currentTool === 'insertPages' && (
          <div className="flex flex-col gap-2.5">
            <span className="text-xs font-bold text-slate-800">1. File PDF thứ 2 cần chèn</span>
            <PkUploadDropzone
              compact
              accept=".pdf,application/pdf"
              title={
                insertFileName
                  ? `${insertFileName} (${insertPageCount} trang)`
                  : 'Thả hoặc chọn file PDF cần chèn'
              }
              onFilesSelected={(files) => handleSecondaryPdfUpload(files?.[0], 'insert')}
            />

            <div>
              <label className="text-[10px] text-slate-500">Trang lấy từ file chèn (VD: all, 1-3, 5)</label>
              <input
                type="text"
                value={insertPagesExpr}
                onChange={(e) => setInsertPagesExpr(e.target.value)}
                placeholder="all, 1, 1-2, odd..."
                className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] text-slate-500">Chèn trước trang #</label>
                <input
                  type="number"
                  min="1"
                  value={insertBeforePage}
                  onChange={(e) => setInsertBeforePage(Math.max(1, parseInt(e.target.value, 10) || 1))}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono font-bold text-[#087F5B]"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500">Lặp sau mỗi (trang)</label>
                <input
                  type="number"
                  min="0"
                  value={repeatEveryPages}
                  onChange={(e) => setRepeatEveryPages(Math.max(0, parseInt(e.target.value, 10) || 0))}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setInsertBeforePage(2);
                setRepeatEveryPages(1);
              }}
              className="px-2.5 py-1.5 rounded-lg bg-[#E6F4EF] hover:bg-[#DDF5EC] border border-[#087F5B]/30 text-[11px] font-bold text-[#087F5B] cursor-pointer"
            >
              Mẹo: Xen kẽ mặt sau vào sau mỗi trang (Trước T2 · Lặp 1)
            </button>
          </div>
        )}

        {currentTool === 'pdfOverlay' && (
          <div className="flex flex-col gap-2.5">
            <span className="text-xs font-bold text-slate-800">1. File PDF Vector chồng lớp (Overlay)</span>
            <PkUploadDropzone
              compact
              accept=".pdf,application/pdf"
              title={
                vectorOverlayFileName
                  ? `${vectorOverlayFileName} (${vectorOverlayPageCount} trang)`
                  : 'Thả hoặc chọn file PDF Vector'
              }
              onFilesSelected={(files) => handleSecondaryPdfUpload(files?.[0], 'overlay')}
            />

            <div>
              <label className="text-[10px] text-slate-500">
                Trang áp dụng ({parsePageExpression(vectorOverlayPagesExpr || 'all', rawPages.length).length}/{rawPages.length} trang)
              </label>
              <input
                type="text"
                value={vectorOverlayPagesExpr}
                onChange={(e) => setVectorOverlayPagesExpr(e.target.value)}
                placeholder="all, 1-3, odd, even"
                className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
              />
              <div className="flex flex-wrap gap-1 mt-1">
                {['all', '1-3', 'odd', 'even'].map((expr) => (
                  <button
                    key={expr}
                    type="button"
                    onClick={() => setVectorOverlayPagesExpr(expr)}
                    className={`px-2 py-0.5 rounded text-[10.5px] font-mono font-semibold cursor-pointer ${
                      vectorOverlayPagesExpr === expr
                        ? 'bg-[#087F5B] text-white'
                        : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                    }`}
                  >
                    {expr}
                  </button>
                ))}
              </div>
            </div>

            <label className="flex items-center justify-between gap-2 text-[11px] text-slate-700 bg-[#E6F4EF]/60 px-2.5 py-1.5 rounded-lg border border-[#087F5B]/25 cursor-pointer">
              <span>Lặp lại file Overlay nếu ít trang hơn</span>
              <input
                type="checkbox"
                checked={vectorOverlayRepeat}
                onChange={(e) => setVectorOverlayRepeat(e.target.checked)}
                className="accent-[#087F5B]"
              />
            </label>
            {vectorOverlayPageCount === 1 && rawPages.length > 1 && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[10px] text-slate-700 leading-snug">
                {vectorOverlayRepeat
                  ? `Nguồn chồng lớp có 1 trang — sẽ lặp cho toàn bộ ${rawPages.length} trang, giữ tỷ lệ 1:1 (không tự co giãn lớp khuôn).`
                  : 'Nguồn chồng lớp có 1 trang — chỉ ghép 1 lần vào trang đầu tiên, giữ tỷ lệ 1:1 (không tự co giãn lớp khuôn).'}
              </div>
            )}

            <div>
              <label className="text-[10px] text-slate-500">
                Độ mờ Overlay ({Math.round(vectorOverlayOpacity * 100)}%)
              </label>
              <input
                type="range"
                min="0.05"
                max="1"
                step="0.05"
                value={vectorOverlayOpacity}
                onChange={(e) => setVectorOverlayOpacity(parseFloat(e.target.value) || 1)}
                className="w-full accent-[#087F5B]"
              />
            </div>

            <span className="text-xs font-bold text-slate-800">2. Neo 9 điểm &amp; Lệch lề (mm)</span>
            <div className="grid grid-cols-3 gap-1.5 bg-[#F8FAFC] p-2 rounded-xl border border-slate-200">
              {ANCHOR_GRID_CELLS.map((cell) => {
                const active = vectorOverlayLocation === cell.key;
                return (
                  <button
                    key={cell.key}
                    type="button"
                    title={cell.label}
                    onClick={() => setVectorOverlayLocation(cell.key)}
                    className={`py-1.5 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#087F5B] text-white shadow-2xs'
                        : 'bg-white border border-slate-200 text-slate-600 hover:border-[#087F5B] hover:text-[#087F5B]'
                    }`}
                  >
                    {cell.dot} {cell.label.split(' ')[0]}
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] text-slate-500">Padding X (mm)</label>
                <input
                  type="number"
                  step="0.5"
                  value={vectorOverlayPadXmm}
                  onChange={(e) => setVectorOverlayPadXmm(parseFloat(e.target.value) || 0)}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-500">Padding Y (mm)</label>
                <input
                  type="number"
                  step="0.5"
                  value={vectorOverlayPadYmm}
                  onChange={(e) => setVectorOverlayPadYmm(parseFloat(e.target.value) || 0)}
                  className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
            </div>
          </div>
        )}

        {currentTool === 'flipShuffle' && (() => {
          const shufflePlan = parseShuffleExpression(shuffleExpr || 'all', rawPages.length);
          return (
            <div className="flex flex-col gap-2.5">
              <div className="grid grid-cols-2 gap-1.5 bg-[#F1F5F9] p-1 rounded-xl">
                <button
                  type="button"
                  onClick={() => setFlipShuffleMode('flip')}
                  className={`py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                    flipShuffleMode === 'flip'
                      ? 'bg-[#087F5B] text-white shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Lật gương (Flip)
                </button>
                <button
                  type="button"
                  onClick={() => setFlipShuffleMode('shuffle')}
                  className={`py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                    flipShuffleMode === 'shuffle'
                      ? 'bg-[#087F5B] text-white shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Shuffle nhanh
                </button>
              </div>

              {flipShuffleMode === 'flip' ? (
                <div className="flex flex-col gap-2.5">
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[10px] text-amber-900 leading-snug">
                    ℹ️ {describeFlipVsRotate({ mode: 'mirror' }).description}
                  </div>
                  <div>
                    <label className="text-[10px] text-slate-500">
                      Trang cần lật ({parsePageExpression(flipPagesExpr || 'even', rawPages.length).length}/{rawPages.length} trang)
                    </label>
                    <input
                      type="text"
                      value={flipPagesExpr}
                      onChange={(e) => setFlipPagesExpr(e.target.value)}
                      placeholder="even, odd, all, 1-4"
                      className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                    />
                    <div className="flex gap-1.5 mt-1">
                      {['even', 'odd', 'all'].map((expr) => (
                        <button
                          key={expr}
                          type="button"
                          onClick={() => setFlipPagesExpr(expr)}
                          className={`px-2 py-0.5 rounded text-[11px] font-mono font-semibold cursor-pointer ${
                            flipPagesExpr === expr
                              ? 'bg-[#087F5B] text-white'
                              : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                          }`}
                        >
                          {expr}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="text-[10px] text-slate-500">Trục lật gương Vector</label>
                    <div className="grid grid-cols-2 gap-1.5 mt-1">
                      <button
                        type="button"
                        onClick={() => setFlipAxis('horizontal')}
                        className={`py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                          flipAxis === 'horizontal'
                            ? 'bg-[#DDF5EC] border-[#087F5B] text-[#087F5B]'
                            : 'bg-white border-slate-200 text-slate-600'
                        }`}
                      >
                        ⇄ Lật Ngang
                      </button>
                      <button
                        type="button"
                        onClick={() => setFlipAxis('vertical')}
                        className={`py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                          flipAxis === 'vertical'
                            ? 'bg-[#DDF5EC] border-[#087F5B] text-[#087F5B]'
                            : 'bg-white border-slate-200 text-slate-600'
                        }`}
                      >
                        ⇅ Lật Dọc
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <div>
                    <div className="flex items-center justify-between gap-1">
                      <label className="text-[10px] text-slate-500">Biểu thức Shuffle (PDF Snake syntax)</label>
                      {shuffleHistory.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            const prev = shuffleHistory[shuffleHistory.length - 1];
                            setShuffleHistory((h) => h.slice(0, -1));
                            setShuffleExpr(prev);
                          }}
                          className="text-[10px] font-semibold text-[#087F5B] hover:underline cursor-pointer"
                        >
                          ↩ Hoàn tác
                        </button>
                      )}
                    </div>
                    <input
                      type="text"
                      value={shuffleExpr}
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        setShuffleHistory((h) => (h[h.length - 1] === shuffleExpr ? h : [...h.slice(-9), shuffleExpr]));
                        setShuffleExpr(nextVal);
                      }}
                      placeholder="1-5, 3* all, >2, ^4"
                      className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono font-bold text-[#087F5B]"
                    />
                  </div>
                  <div className="text-[10.5px] text-slate-500 leading-relaxed bg-[#F8FAFC] p-2 rounded-lg border border-slate-200">
                    Cú pháp: <code className="font-mono font-bold">1-5</code> (dải),{' '}
                    <code className="font-mono font-bold">3* all</code> (lặp 3 lần),{' '}
                    <code className="font-mono font-bold">&gt;2</code> (+90°),{' '}
                    <code className="font-mono font-bold">^4</code> (180°),{' '}
                    <code className="font-mono font-bold">&lt;3</code> (-90°).
                  </div>
                  <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 p-2.5">
                    <div className="text-[11px] font-bold text-slate-700 mb-1">
                      Kết quả dự kiến: {shufflePlan.length} trang
                    </div>
                    <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
                      {shufflePlan.slice(0, 24).map((step, i) => (
                        <span
                          key={`${step.pageIndex}-${step.rotateDeg}-${i}`}
                          className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-mono text-slate-700"
                        >
                          T{step.pageIndex + 1}
                          {step.rotateDeg ? ` ${step.rotateDeg}°` : ''}
                        </span>
                      ))}
                      {shufflePlan.length > 24 && (
                        <span className="text-[10px] text-slate-400">+{shufflePlan.length - 24} nữa</span>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {/* 11. COLOR MANAGEMENT & HAIRLINE PREFLIGHT PANEL */}
        {currentTool === 'colorManage' && (
          <div data-testid="color-manage-panel" className="flex flex-col gap-3">
            {/* Live Color & Hairline Audit Summary */}
            <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 p-2.5 flex flex-col gap-1.5">
              <div className="text-[11px] font-extrabold text-slate-800">
                Kiểm tra Màu &amp; Nét mảnh ({colorAnalysis?.pageCount || rawPages.length} trang)
              </div>
              {colorAnalysis ? (
                <div className="grid grid-cols-3 gap-1.5 text-center">
                  <div className="bg-white rounded-lg p-1.5 border border-slate-200">
                    <div className={`text-sm font-mono font-extrabold ${colorAnalysis.richBlackCount > 0 ? 'text-amber-600' : 'text-[#087F5B]'}`}>
                      {colorAnalysis.richBlackCount}
                    </div>
                    <div className="text-[9.5px] text-slate-500">Đen pha (Rich Black)</div>
                  </div>
                  <div className="bg-white rounded-lg p-1.5 border border-slate-200">
                    <div className={`text-sm font-mono font-extrabold ${colorAnalysis.rgbOpCount > 0 ? 'text-amber-600' : 'text-[#087F5B]'}`}>
                      {colorAnalysis.rgbOpCount}
                    </div>
                    <div className="text-[9.5px] text-slate-500">Màu RGB vector</div>
                  </div>
                  <div className="bg-white rounded-lg p-1.5 border border-slate-200">
                    <div className={`text-sm font-mono font-extrabold ${colorAnalysis.hairlineCount > 0 ? 'text-rose-600' : 'text-[#087F5B]'}`}>
                      {colorAnalysis.hairlineCount}
                    </div>
                    <div className="text-[9.5px] text-slate-500">Nét &lt; {colorHairlineMinPt}pt</div>
                  </div>
                </div>
              ) : (
                <div className="text-[11px] text-slate-400">Tải file PDF để tự động quét màu &amp; nét mảnh...</div>
              )}
              <div className="text-[10px] text-[#064E3B] bg-[#DDF5EC]/60 rounded px-2 py-1">
                Bảo toàn 100% màu pha <strong>Spot CutContour</strong> — không làm hỏng đường bế.
              </div>
            </div>

            {/* 1-Click Prepress Color Switches */}
            <div className="flex flex-col gap-2 bg-white rounded-xl border border-slate-200 p-2.5">
              <label className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                <span>Đen pha (Rich Black) → K100</span>
                <input
                  type="checkbox"
                  className="accent-[#087F5B]"
                  checked={colorRichBlackToK100}
                  onChange={(e) => setColorRichBlackToK100(e.target.checked)}
                />
              </label>

              <div className="flex flex-col gap-1">
                <span className="text-[10.5px] font-semibold text-slate-500">Hệ màu đích (Vector):</span>
                <div className="grid grid-cols-3 gap-1">
                  {[
                    { id: COLOR_TARGET_MODES.KEEP, label: 'Màu gốc' },
                    { id: COLOR_TARGET_MODES.CMYK, label: 'CMYK' },
                    { id: COLOR_TARGET_MODES.GRAYSCALE, label: 'Thang xám' },
                  ].map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setColorTargetMode(m.id)}
                      className={`py-1 px-1.5 rounded-lg text-[11px] font-bold border cursor-pointer transition-colors ${
                        colorTargetMode === m.id
                          ? 'bg-[#087F5B] text-white border-[#087F5B]'
                          : 'bg-slate-50 text-slate-600 border-slate-200 hover:border-emerald-300'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
                <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    className="accent-[#087F5B]"
                    checked={colorFixHairlines}
                    onChange={(e) => setColorFixHairlines(e.target.checked)}
                  />
                  <span>Nâng nét mảnh tối thiểu</span>
                </label>
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    min="0.1"
                    max="1"
                    step="0.05"
                    value={colorHairlineMinPt}
                    onChange={(e) => setColorHairlineMinPt(Math.max(0.1, parseFloat(e.target.value) || 0.25))}
                    className="w-16 bg-slate-50 border border-slate-200 rounded px-1.5 py-0.5 text-xs font-mono text-right"
                  />
                  <span className="text-[10px] text-slate-500">pt</span>
                </div>
              </div>
            </div>

            {/* Interactive Swatch Remap */}
            {colorAnalysis?.swatches?.length > 0 && (
              <div className="flex flex-col gap-1.5 bg-white rounded-xl border border-slate-200 p-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-slate-800">
                    Thay màu trực tiếp ({colorAnalysis.swatches.length} màu)
                  </span>
                  {Object.keys(colorSwatchRemap).length > 0 && (
                    <button
                      type="button"
                      onClick={() => setColorSwatchRemap({})}
                      className="text-[10px] font-semibold text-rose-600 hover:underline cursor-pointer"
                    >
                      Đặt lại
                    </button>
                  )}
                </div>
                <div className="flex flex-col gap-1 max-h-36 overflow-y-auto pr-0.5">
                  {colorAnalysis.swatches.slice(0, 20).map((sw) => {
                    const mappedHex = colorSwatchRemap[sw.hex] || sw.hex;
                    const isChanged = mappedHex !== sw.hex;
                    return (
                      <div
                        key={sw.key}
                        className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-slate-50 border border-slate-100 text-[10.5px]"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="w-4 h-4 rounded border border-slate-300 shrink-0"
                            style={{ backgroundColor: sw.hex }}
                          />
                          <span className="font-mono font-bold text-slate-700">{sw.hex}</span>
                          <span className="text-[9.5px] px-1 rounded bg-white border border-slate-200 text-slate-500">
                            {sw.space}
                          </span>
                          {sw.isRichBlack && (
                            <span className="text-[9px] px-1 rounded bg-amber-100 text-amber-800 font-bold">
                              Rich Black
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {isChanged && <span className="text-[9.5px] text-[#087F5B] font-bold">→</span>}
                          <input
                            type="color"
                            value={mappedHex}
                            title={`Đổi màu ${sw.hex}`}
                            onChange={(e) =>
                              setColorSwatchRemap((prev) => ({ ...prev, [sw.hex]: e.target.value.toLowerCase() }))
                            }
                            className="w-6 h-5 p-0 border-0 bg-transparent cursor-pointer"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        </div>

        {/* STICKY ACTION BUTTONS */}
        <div className="shrink-0 bg-white px-3.5 py-2.5 border-t border-slate-200 shadow-[0_-4px_12px_rgba(15,23,42,0.05)] flex flex-col gap-1.5">
          {(() => {
            const missingSecondaryPdf =
              (currentTool === 'insertPages' && !insertPdfBytes) ||
              (currentTool === 'pdfOverlay' && !vectorOverlayBytes);
            const commonDisabled =
              loading ||
              !pdfBytes ||
              missingSecondaryPdf ||
              (currentTool === 'splitSheet' && selectedSplitCount === 0);
            return (
              <>
                <button
                  onClick={() => handleExportOrImpose('apply')}
                  disabled={commonDisabled}
                  className="w-full py-2 rounded-xl bg-[#087F5B] hover:bg-[#06694B] text-white text-xs font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-xs"
                >
                  ✅ Áp dụng lên File đang mở (Làm tiếp công cụ khác)
                </button>
                <button
                  onClick={() =>
                    handleExportOrImpose('impose', currentTool === 'splitSheet' ? 'sticker' : undefined)
                  }
                  disabled={commonDisabled}
                  className="w-full py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-xs"
                >
                  {currentTool === 'splitSheet'
                    ? '🚀 Đẩy sang Bình Bài / Tạo Đường Cắt'
                    : '🚀 Áp dụng & Đưa sang Bình Bài In'}
                </button>
                {currentTool === 'splitSheet' && (
                  <button
                    type="button"
                    onClick={() => handleExportOrImpose('impose', 'bleed')}
                    disabled={loading || !pdfBytes || selectedSplitCount === 0}
                    className="w-full py-1.5 rounded-xl bg-[#E6F4EF] hover:bg-[#DDF5EC] border border-[#087F5B]/40 text-[#064E3B] text-xs font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {`✂️ Đẩy sang Bù xén & Tạo Đường Cắt (${selectedSplitCount} tem)`}
                  </button>
                )}
                <button
                  onClick={() => handleExportOrImpose('download')}
                  disabled={commonDisabled}
                  className="w-full py-2 rounded-lg bg-[#17212F] hover:bg-slate-800 text-white text-xs font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {loading
                    ? 'Đang xử lý PDF...'
                    : missingSecondaryPdf
                    ? 'Chọn file PDF phụ ở trên trước khi xử lý'
                    : currentTool === 'splitSheet'
                    ? `Tải xuống PDF đã tách (${selectedSplitCount} trang)`
                    : currentTool === 'split' && rawPages.length > Math.max(1, parseInt(splitChunkSize, 10) || 2000)
                    ? `Tải Gói ZIP (${Math.ceil(rawPages.length / Math.max(1, parseInt(splitChunkSize, 10) || 2000))} file PDF)`
                    : 'Tải File PDF Đã Xử Lý'}
                </button>
              </>
            );
          })()}
        </div>
      </aside>
    </div>
  );
}
