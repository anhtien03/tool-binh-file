import { saveAnchor } from '../engine/desktopExport.js';
import { contourFeature } from '../engine/exportPolicy.mjs';
import React, { useState, useEffect, useRef, useMemo } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import { PkIcon } from './PrintKitUI';
import OptimizationProgressCard from './OptimizationProgressCard';
import {
  humanizePrintKitMessage,
  humanizeContourValidationIssue,
  dedupeAndHumanizeContourErrors,
} from '../engine/humanizePrintKitError.js';
import {
  getCachedFileBytes,
  getCachedBleedStudioDoc,
  setCachedBleedStudioDoc,
} from '../engine/workspaceDocumentCache.js';
import {
  buildPaperTransparentCanvas,
  drawContourBleedFillPreview,
  buildBleedFilledExportCanvas,
  buildPaddedHandoffCanvasAndContours,
  buildTransparentBleedExportCanvas,
  exportIsolatedSplitStickersPdf,
  sampleStickerBleedColor,
  resolvePerStickerHex,
} from '../engine/contourBleedFill.js';
import {
  contourToBezierNodesMm,
  bezierNodesToContourMm,
  moveBezierAnchorMm,
  moveBezierHandleMm,
  addBezierAnchorAtSegmentMm,
  deleteBezierAnchorMm,
  toggleBezierAnchorTypeMm,
  hitTestBezierEditorMm,
  projectPointOntoBezierNodesMm,
  previewContourSpanSelectionMm,
  replaceContourSpanWithCurveMm,
  applyBooleanRegionToContoursMm,
  splitContoursByVectorCurveMm,
  serializeApprovedCustomCut,
  applyApprovedCustomCutsToContours,
} from '../engine/bezierPathEditor.js';
import {
  fitCanonicalRoundedRectMm,
  applyMasterCutToCongruentCopiesMm,
} from '../engine/stickerPipeline/canonicalShapeFitter.js';
import {
  auditSheetCutAndBleedClearanceMm,
  spreadStickersWithBleedClearance,
} from '../engine/stickerSheetLayoutEngine.js';
import { MM_TO_PT } from '../engine/impositionEngine.js';
import {
  extractStickerContoursFromImage,
  extractPdfImagePlacementsMm,
  exportBleedExtendedPdf,
  exportContourTracedPdf,
  exportSplitStickersPdf,
  TARGET_PRINT_DPI,
} from '../engine/bleedContourEngine.js';
import {
  runVectorFirstPdfImport,
  resolveVectorFirstContours,
  unionOverlappingVectorRootsWithClipper2,
  CONTOUR_PROVENANCE,
} from '../engine/vectorFirstPipeline.js';
import {
  extractPrintedOutlineContoursFromCanvas,
  erasePrintedOutlineAlongContoursOnCanvas,
} from '../engine/outlineContourExtractor.js';
import { extractSmoothPngAlphaContours } from '../engine/pngAlphaContourEngine.js';
import {
  CUT_SPOT_COLOR_PRESETS,
  resolvePngDpiAndDimensions,
  buildSheetRegistrationMarksMm,
  exportStandalonePrintPdf,
  exportStandaloneCutPdf,
  exportStandaloneCutSvg,
  exportStandaloneCutDxf,
  exportCombinedPrintAndCutPdf,
  runPrepressQaInspection,
} from '../engine/pngPrepressPrintCutPipeline.js';
import {
  PAGE_STAGE,
  PAGE_STAGE_META,
  computeFileSignature,
  computeBleedSettingsSignature,
  createInitialPageStates,
  validatePageOwnership,
  getEffectivePageStage,
  partitionPagesForHandoff,
} from '../engine/studioMultiPageState.js';
import {
  DIELINE_MODES,
  DIELINE_MODE_OPTIONS,
  MANUAL_EDIT_TOOLS,
  mapSliderControlsToTracerParams,
  preprocessCanvasForTracing,
  applyCornerRoundingMm,
  mergeSelectedContours,
  resolveDielineModeContours,
  extractPdfTrimBleedBoxesMm,
  buildContourFromTrimBoxMm,
  resolvePairwiseContourCollisionsMm,
  hitTestStickerAtMm,
  splitContoursByKnifeStrokesMm,
  upgradeRasterBleedsWithClipper2,
  smoothPerStickerBleedContours,
  pruneAndHealStudioContours,
  attachRasterInteriorHolesMm,
  readPngPhysicalDpi,
  detectTransparentArtworkCanvas,
} from '../engine/contourEditHelpers.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';

export default function BleedAndContourStudio({
  initialFile,
  onSharedFileChange,
  onOpenStickerImpose,
  onSendSplitStickersToImpose,
  onSendV1StickersToImpose,
  settingsCollapsed = false,
  onToggleSettings,
  isFocusMode = false,
  onToggleFocusMode,
}) {
  const [subMode, setSubMode] = useState('contour'); // 'contour' | 'bleed'
  const [sourceFile, setSourceFile] = useState(null);
  const [sourceType, setSourceType] = useState('image');
  const [renderedCanvas, setRenderedCanvas] = useState(null);
  const [sizeMm, setSizeMm] = useState({ w: 150, h: 150 });
  const [sizeDraft, setSizeDraft] = useState({ w: null, h: null });
  const [lockSizeAspect, setLockSizeAspect] = useState(true);
  const [actualDpi, setActualDpi] = useState(TARGET_PRINT_DPI);
  const [loading, setLoading] = useState(false);
  const [loadPct, setLoadPct] = useState(0);
  const [loadStage, setLoadStage] = useState('');
  const [isTracing, setIsTracing] = useState(false);
  const [error, setError] = useState(null);

  // Contour Tracer Options (5-Step Pipeline: Alpha Cut + Corner-Preserving Bézier + Bleed Offset + Geometry Validation)
  const [shapeMode, setShapeMode] = useState('auto'); // 'auto' | 'circle' | 'oval' | 'rect'
  const [detailMode, setDetailMode] = useState('standard'); // 'standard' | 'high'
  const [offsetMm, setOffsetMm] = useState(0.5); // CutContour offset from artwork edge (mm)
  const [bleedOffsetMm, setBleedOffsetMm] = useState(2); // Outward Bleed offset from CutContour (mm)
  const [showBleedContour, setShowBleedContour] = useState(true);
  const [contourBleedFillMode, setContourBleedFillMode] = useState('per_sticker');
  const [contourBleedColorHex, setContourBleedColorHex] = useState('#f2ead3');
  const [perStickerBleedColors, setPerStickerBleedColors] = useState({}); // { [compIdx]: '#rrggbb' }
  const roundStickerBleeds = (contours, widthMm = bleedOffsetMm) =>
    contourBleedFillMode === 'per_sticker' && showBleedContour
      ? smoothPerStickerBleedContours(contours, widthMm)
      : contours;

  const transparentArtworkCanvas = useMemo(() => {
    if (!renderedCanvas) return null;
    try {
      return buildPaperTransparentCanvas(renderedCanvas);
    } catch {
      return renderedCanvas;
    }
  }, [renderedCanvas]);
  const [showAdvancedTrace, setShowAdvancedTrace] = useState(false);
  const [dielineMode, setDielineMode] = useState(DIELINE_MODES.ORIGINAL);
  const [alphaThreshold, setAlphaThreshold] = useState(116);
  const [autoSplitTouching, setAutoSplitTouching] = useState(true);
  const [previewBackdrop, setPreviewBackdrop] = useState('checker'); // 'checker' | 'white'
  const [dpiReport, setDpiReport] = useState(null);
  const [cutSpotPreset, setCutSpotPreset] = useState('CutContour');
  const [customSpotName, setCustomSpotName] = useState('CutContour');
  const [includeRegMarksOnExport, setIncludeRegMarksOnExport] = useState(false);
  const [previewLayers, setPreviewLayers] = useState({
    artwork: true,
    alphaMask: false,
    bleed: true,
    cutLine: true,
    regMarks: false,
    dieCutSim: false,
  });
  const [stripPrintedOutlineOnPrint, setStripPrintedOutlineOnPrint] = useState(true);
  const [includeOutlineSatellites, setIncludeOutlineSatellites] = useState(false);
  const [confirmedClipper2Union, setConfirmedClipper2Union] = useState(false);
  const [shadowRemovalMode, setShadowRemovalMode] = useState('keep');
  const [antiAliasPct, setAntiAliasPct] = useState(50);
  const [fidelityPct, setFidelityPct] = useState(50);
  const [cornerRadiusMm, setCornerRadiusMm] = useState(0);
  const [manualEditTool, setManualEditTool] = useState(MANUAL_EDIT_TOOLS.NONE);
  const [brushRadiusMm, setBrushRadiusMm] = useState(2.5);
  const [whiteBgThreshold, setWhiteBgThreshold] = useState(255); // 255 = tắt, 200..254 = ngưỡng xóa nền trắng thủ công
  const [manualMaskRevision, setManualMaskRevision] = useState(0);
  const [brushStrokeCount, setBrushStrokeCount] = useState(0);
  const [splitStrokesMm, setSplitStrokesMm] = useState([]);
  const [mergedGroups, setMergedGroups] = useState([]);
  const [selectedStickerIndices, setSelectedStickerIndices] = useState([]);
  const [approvedCustomCuts, setApprovedCustomCuts] = useState({}); // { [compIdx]: serializedCut | serializedCut[] }

  // Auto-purge legacy v1 localStorage cut caches that lacked canvas/sheet coordinate-frame validation
  useEffect(() => {
    try {
      if (typeof localStorage === 'undefined') return;
      const staleKeys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('pk_approved_cuts_v1_')) staleKeys.push(k);
      }
      for (const k of staleKeys) localStorage.removeItem(k);
    } catch {
      // Ignore storage access errors
    }
  }, []);
  const [bezierDraft, setBezierDraft] = useState(null); // { compIdx, nodes, selectedAnchorIdx, baseContour }
  const [spanReplaceDraft, setSpanReplaceDraft] = useState(null); // { compIdx, pointAMm, pointBMm, preferLongArc, drawnCurveMm, previewContour }
  const [regionBoolDraft, setRegionBoolDraft] = useState(null); // { mode: 'union'|'difference', compIdx, pointsMm, previewContours }
  const [vectorSplitDraft, setVectorSplitDraft] = useState(null); // { pointsMm, result }
  const [undoDepth, setUndoDepth] = useState(0);
  const manualMaskCanvasRef = useRef(null);
  const brushUndoStackRef = useRef([]);
  const editHistoryRef = useRef([]);
  const activeSplitStrokeRef = useRef(null);
  const vectorDragRef = useRef({ active: false, kind: null, anchorIdx: -1, pointsMm: [] });
  const brushStrokeRef = useRef({ active: false, lastX: 0, lastY: 0, lastPrevX: 0, lastPrevY: 0 });
  const isBrushToolActive =
    manualEditTool === MANUAL_EDIT_TOOLS.ERASE_SHADOW ||
    manualEditTool === MANUAL_EDIT_TOOLS.KEEP_REGION ||
    manualEditTool === MANUAL_EDIT_TOOLS.SPLIT_STICKER;
  const isVectorPathToolActive =
    manualEditTool === MANUAL_EDIT_TOOLS.EDIT_BEZIER ||
    manualEditTool === MANUAL_EDIT_TOOLS.REPLACE_SPAN ||
    manualEditTool === MANUAL_EDIT_TOOLS.ADD_REGION ||
    manualEditTool === MANUAL_EDIT_TOOLS.SUBTRACT_REGION ||
    manualEditTool === MANUAL_EDIT_TOOLS.VECTOR_SPLIT;
  const [cornerAngleDeg, setCornerAngleDeg] = useState(130); // Preserve sharp corners <= 130°
  const [smoothLevel, setSmoothLevel] = useState(1);
  const [simplifyMm, setSimplifyMm] = useState(0.18); // ~0.45px equivalent
  const [minAreaMm2, setMinAreaMm2] = useState(8.0);
  const [mergeGapMm, setMergeGapMm] = useState(0.35); // Intra-sticker detail merge gap (mm)
  const [cleanPrintedOutlines, setCleanPrintedOutlines] = useState(true); // Auto-remove broken 1px gray outlines & merge close satellites
  const [ignoreCornerMarks, setIgnoreCornerMarks] = useState(true);
  const [contoursMm, setContoursMm] = useState([]);
  const [approvedContourSig, setApprovedContourSig] = useState('');

  const currentContourApprovalSig = useMemo(() => {
    const count = Array.isArray(contoursMm) ? contoursMm.length : 0;
    const firstPt = count > 0 && contoursMm[0]?.[0] ? `${Number(contoursMm[0][0][0] || 0).toFixed(2)},${Number(contoursMm[0][0][1] || 0).toFixed(2)}` : 'none';
    return `${sourceFile?.name || ''}|${count}|${Number(sizeMm.w || 0).toFixed(2)}x${Number(sizeMm.h || 0).toFixed(2)}|${Number(bleedOffsetMm || 0).toFixed(2)}|${showBleedContour ? 1 : 0}|${firstPt}|${manualMaskRevision}`;
  }, [sourceFile?.name, contoursMm, sizeMm.w, sizeMm.h, bleedOffsetMm, showBleedContour, manualMaskRevision]);
  const isContourApproved = Boolean(approvedContourSig && approvedContourSig === currentContourApprovalSig && contoursMm.length > 0);

  // Sample a bleed color for each sticker unless a manual color is set.
  const resolvedPerStickerColors = useMemo(() => {
    if (contourBleedFillMode !== 'per_sticker' || !renderedCanvas || !Array.isArray(contoursMm) || contoursMm.length === 0) {
      return perStickerBleedColors;
    }
    const map = {};
    for (let i = 0; i < contoursMm.length; i++) {
      const poly = contoursMm[i];
      const key = poly?.compIdx !== undefined ? poly.compIdx : i;
      const custom = perStickerBleedColors?.[key];
      if (typeof custom === 'string' && custom.startsWith('#') && custom.length >= 4) {
        map[key] = custom;
      } else {
        try {
          map[key] = resolvePerStickerHex(renderedCanvas, poly, i, sizeMm, perStickerBleedColors, contourBleedColorHex, contoursMm);
        } catch {
          map[key] = contourBleedColorHex;
        }
      }
    }
    return map;
  }, [contourBleedFillMode, renderedCanvas, contoursMm, sizeMm.w, sizeMm.h, perStickerBleedColors, contourBleedColorHex]);

  // Non-destructive print artwork canvas: when Printed-Outline mode is active and outline stripping
  // is enabled, erase the 1px printed die-line along the traced CUT loop BEFORE bleed fill & export
  // so bleed fills with pure clean edge color (e.g. #ffffff) instead of dark gray outline artifacts.
  const printArtworkCanvas = useMemo(() => {
    if (!renderedCanvas) return null;
    const isOpaquePrintedDielineSheet =
      dielineMode === DIELINE_MODES.PNG_ALPHA &&
      contoursMm?.alphaEngineDiagnostics?.isPrintedDielineSheet === true;
    if (
      subMode === 'contour' &&
      (dielineMode === DIELINE_MODES.PRINTED_OUTLINE || isOpaquePrintedDielineSheet) &&
      stripPrintedOutlineOnPrint &&
      Array.isArray(contoursMm) &&
      contoursMm.length > 0
    ) {
      try {
        return erasePrintedOutlineAlongContoursOnCanvas(renderedCanvas, contoursMm, sizeMm.w, sizeMm.h, {
          inwardBandMm: isOpaquePrintedDielineSheet ? 0.38 : 0.65,
          outwardBandMm: isOpaquePrintedDielineSheet ? 0.45 : 0.9,
          fillRgb: [255, 255, 255],
        });
      } catch {
        return renderedCanvas;
      }
    }
    return renderedCanvas;
  }, [renderedCanvas, subMode, dielineMode, stripPrintedOutlineOnPrint, contoursMm, sizeMm.w, sizeMm.h]);

  const effectiveTransparentArtworkCanvas = useMemo(() => {
    if (!printArtworkCanvas) return null;
    if (printArtworkCanvas === renderedCanvas) return transparentArtworkCanvas;
    try {
      return buildPaperTransparentCanvas(printArtworkCanvas);
    } catch {
      return printArtworkCanvas;
    }
  }, [printArtworkCanvas, renderedCanvas, transparentArtworkCanvas]);
  const [imagePlacementsMm, setImagePlacementsMm] = useState([]);
  const [vectorImportResult, setVectorImportResult] = useState(null);
  const [pdfTrimBleedInfo, setPdfTrimBleedInfo] = useState(null);
  const [forceRasterFallback, setForceRasterFallback] = useState(false);
  const [contourProvenance, setContourProvenance] = useState({
    provenance: CONTOUR_PROVENANCE.RASTER_DERIVED,
    badgeLabel: 'RASTER — STANDARD',
    badgeTone: 'slate',
    selectionMode: null,
    fallbackReason: null,
    warnings: [],
    requiresUserConfirmation: false,
  });
  const [inputMode, setInputMode] = useState('multi'); // 'single' (PDF/PNG đã có biên) | 'multi' (Tách nhiều tem)
  const [settingsOpen, setSettingsOpen] = useState(true);
  const [bleedCompleted, setBleedCompleted] = useState(false);
  const [handoffPageExpr, setHandoffPageExpr] = useState(''); // '' = trang hiện tại | 'all' | '1-7' | '1,3,5'
  const [selectedStickerIdx, setSelectedStickerIdx] = useState(null); // null = All stickers, or 0..K-1 = specific sticker
  const [perStickerOverrides, setPerStickerOverrides] = useState({}); // { [compIdx]: { shapeMode, offsetMm, hidden } }

  // 4-Edge Bleed Extension Options
  const [bleedAllMm, setBleedAllMm] = useState(2.0);
  const [bleedEdges, setBleedEdges] = useState({ top: true, bottom: true, left: true, right: true });
  const [fillMode, setFillMode] = useState('mirror'); // 'mirror' | 'stretch' | 'solid'
  const [solidColorHex, setSolidColorHex] = useState('#ffffff');

  // Zoom, Pan & Multi-Page PDF navigation
  const [zoom, setZoom] = useState(1.0);
  const [isPanning, setIsPanning] = useState(false);
  const [activePdfPage, setActivePdfPage] = useState(1);
  const [totalPdfPages, setTotalPdfPages] = useState(1);
  const pdfBytesRef = useRef(null);
  const pdfFileSigRef = useRef('');
  const pdfPageCacheRef = useRef(new Map());
  const batchCancelRef = useRef(false);
  const [pageStates, setPageStates] = useState({});
  const [batchProgress, setBatchProgress] = useState(null); // { current, total, pageNum, stageText }
  const [handoffWarning, setHandoffWarning] = useState('');
  const viewportRef = useRef(null);
  const panStateRef = useRef({ active: false, startX: 0, startY: 0, scrollLeft: 0, scrollTop: 0 });
  const previewCanvasRef = useRef(null);

  const currentBleedSig = useMemo(
    () =>
      computeBleedSettingsSignature({
        offsetMm,
        bleedOffsetMm,
        showBleedContour,
        contourBleedFillMode,
        contourBleedColorHex:
          contourBleedFillMode === 'per_sticker'
            ? JSON.stringify(perStickerBleedColors)
            : contourBleedColorHex,
        shapeMode,
      }),
    [offsetMm, bleedOffsetMm, showBleedContour, contourBleedFillMode, contourBleedColorHex, perStickerBleedColors, shapeMode]
  );

  const updatePageStateRecord = (pNum, patch) => {
    setPageStates((prev) => {
      const existing = prev[pNum] || {
        pageNum: pNum,
        fileSignature: pdfFileSigRef.current,
        stage: PAGE_STAGE.PDF_LOADED,
        hasPreview: false,
        hasCut: false,
        hasBleed: false,
        contourCount: 0,
        bleedSignature: null,
        errorMessage: null,
      };
      return {
        ...prev,
        [pNum]: { ...existing, ...patch },
      };
    });
  };

  const renderPdfPageAt = async (bytes, pageNum, fileSigOverride = null) => {
    const activeSig = fileSigOverride || pdfFileSigRef.current;
    const cached = pdfPageCacheRef.current.get(pageNum);
    if (cached && cached.bytesRef === bytes && cached.fileSignature === activeSig) {
      setTotalPdfPages(cached.totalPages);
      setActivePdfPage(pageNum);
      setSizeMm({ w: cached.wMm, h: cached.hMm });
      setActualDpi(cached.actualDpi);
      setImagePlacementsMm(cached.placements);
      setVectorImportResult(cached.vecRes);
      setPdfTrimBleedInfo(cached.trimBleedInfo || null);
      setForceRasterFallback(false);
      setConfirmedClipper2Union(false);
      if (cached.vecRes?.status === 'OK') {
        setOffsetMm(0);
        setShapeMode('auto');
        setPerStickerOverrides({});
      }
      setLoadPct(100);
      setRenderedCanvas(cached.canvas);
      return;
    }

    setLoadPct(18);
    setLoadStage('Đang giải mã cấu trúc trang PDF...');
    await new Promise((r) => setTimeout(r, 0));
    const isLocalDesktop = window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost';
    const pdf = await pdfjsLib.getDocument({
      data: bytes.slice(),
      cMapUrl: isLocalDesktop ? '/cmaps/' : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.0.227/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: isLocalDesktop
        ? '/standard_fonts/'
        : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.0.227/standard_fonts/',
    }).promise;
    // Strip trailing degenerate Illustrator micro-artboards (< 3 x 3 mm = 8.5 pt, e.g. 3x3pt stray Page 2 in `.ai` files)
    let usableNumPages = pdf.numPages;
    while (usableNumPages > 1) {
      try {
        const tailPg = await pdf.getPage(usableNumPages);
        const tvp = tailPg.getViewport({ scale: 1.0 });
        if (tvp.width < 8.5 || tvp.height < 8.5) {
          usableNumPages--;
        } else {
          break;
        }
      } catch {
        break;
      }
    }
    setTotalPdfPages(usableNumPages);
    setPageStates((prev) => {
      if (Object.keys(prev).length === usableNumPages && prev[1]?.fileSignature === activeSig) return prev;
      return createInitialPageStates(usableNumPages, activeSig);
    });
    const safePage = Math.max(1, Math.min(usableNumPages, pageNum));
    setActivePdfPage(safePage);
    const page = await pdf.getPage(safePage);
    const vp1 = page.getViewport({ scale: 1.0 });
    const wMm = Math.round((vp1.width / MM_TO_PT) * 100) / 100;
    const hMm = Math.round((vp1.height / MM_TO_PT) * 100) / 100;
    setSizeMm({ w: wMm, h: hMm });

    // Render at true 300 DPI (300 / 72 = 4.1667x scale), safely capped at 4800px max dimension
    const scale300 = TARGET_PRINT_DPI / 72;
    const maxSafeScale = 4800 / Math.max(1, vp1.width, vp1.height);
    const renderScale = Math.min(scale300, maxSafeScale);
    const pageDpi = Math.round(renderScale * 72);
    setActualDpi(pageDpi);

    setLoadPct(52);
    setLoadStage(`Đang kết xuất trang ${safePage}/${usableNumPages} ở độ phân giải ${pageDpi} DPI...`);
    await new Promise((r) => setTimeout(r, 0));

    const vp = page.getViewport({ scale: renderScale });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width);
    c.height = Math.round(vp.height);
    // Pass transparent background so PDFs without a full-page white rect preserve their native vector/SMask Alpha channel!
    await page.render({ canvasContext: c.getContext('2d', { willReadFrequently: true }), viewport: vp, background: 'rgba(0,0,0,0)' }).promise;
    updatePageStateRecord(safePage, {
      fileSignature: activeSig,
      stage: PAGE_STAGE.PREVIEW_READY,
      hasPreview: true,
      errorMessage: null,
    });

    setLoadPct(85);
    setLoadStage('Đang kiểm tra vector gốc & trích xuất tọa độ đối tượng...');
    await new Promise((r) => setTimeout(r, 0));
    const placements = await extractPdfImagePlacementsMm(bytes, safePage);
    setImagePlacementsMm(placements);
    const trimBleedInfo = await extractPdfTrimBleedBoxesMm(bytes, safePage);
    setPdfTrimBleedInfo(trimBleedInfo);

    let vecRes = null;
    try {
      vecRes = await runVectorFirstPdfImport(bytes, { pageNumber: safePage, minAreaMm2 });
      const own = validatePageOwnership({
        expectedPageNum: safePage,
        expectedFileSignature: activeSig,
        actualFileSignature: activeSig,
        vecRes,
      });
      if (!own.ok) throw new Error(own.reason);
    } catch (vecErr) {
      vecRes = {
        status: 'FALLBACK_TO_RASTER',
        provenance: CONTOUR_PROVENANCE.RASTER_DERIVED,
        pageNumber: safePage,
        contours: [],
        warnings: [`Không thể phân tích luồng vector PDF (${vecErr?.message || 'lỗi định dạng'}) — chuyển sang Raster Fallback`],
        reasons: ['VECTOR_IMPORT_ERROR'],
      };
    }
    setVectorImportResult(vecRes);
    setForceRasterFallback(false);
    if (vecRes?.status === 'OK' && Array.isArray(vecRes.contours) && vecRes.contours.length > 0) {
      // Preserve 100% VECTOR_ORIGINAL by defaulting offset to 0mm on valid vector PDFs
      setOffsetMm(0);
      setShapeMode('auto');
      setPerStickerOverrides({});
      updatePageStateRecord(safePage, {
        fileSignature: activeSig,
        stage: PAGE_STAGE.CUT_READY,
        hasPreview: true,
        hasCut: true,
        contourCount: vecRes.contours.length,
        errorMessage: null,
      });
    } else {
      updatePageStateRecord(safePage, {
        fileSignature: activeSig,
        stage: PAGE_STAGE.NO_CUT,
        hasPreview: true,
        hasCut: false,
        hasBleed: false,
        contourCount: 0,
        errorMessage: vecRes?.warnings?.[0] || 'Trang không có đường bế vector hợp lệ',
      });
    }

    pdfPageCacheRef.current.set(safePage, {
      bytesRef: bytes,
      fileSignature: activeSig,
      totalPages: usableNumPages,
      canvas: c,
      wMm,
      hMm,
      actualDpi: pageDpi,
      placements,
      vecRes,
      trimBleedInfo,
      bleedArtifact: null,
    });

    setLoadPct(100);
    setRenderedCanvas(c);
  };

  const runBatchProcessPages = async (pagesToRun = null) => {
    if (sourceType !== 'pdf' || !pdfBytesRef.current || totalPdfPages <= 1) return;
    const bytes = pdfBytesRef.current;
    const activeSig = pdfFileSigRef.current;
    const applyBleedFill = showBleedContour && bleedOffsetMm > 0 && contourBleedFillMode !== 'off';
    const effBleedMm = showBleedContour ? bleedOffsetMm : 0;
    const targetList =
      Array.isArray(pagesToRun) && pagesToRun.length > 0
        ? pagesToRun
        : Array.from({ length: totalPdfPages }, (_, i) => i + 1);

    batchCancelRef.current = false;
    setError('');
    setHandoffWarning('');
    setLoading(true);

    try {
      const isLocalDesktop = window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost';
      let pdfDoc = null;
      const ensurePdfDoc = async () => {
        if (!pdfDoc) {
          pdfDoc = await pdfjsLib.getDocument({
            data: bytes.slice(),
            cMapUrl: isLocalDesktop ? '/cmaps/' : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.0.227/cmaps/',
            cMapPacked: true,
            standardFontDataUrl: isLocalDesktop
              ? '/standard_fonts/'
              : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.0.227/standard_fonts/',
          }).promise;
        }
        return pdfDoc;
      };

      for (let idx = 0; idx < targetList.length; idx++) {
        if (batchCancelRef.current) break;
        const pNum = targetList[idx];
        const existingRec = pageStates[pNum];
        const existingStage = getEffectivePageStage(existingRec, currentBleedSig);
        const existingCache = pdfPageCacheRef.current.get(pNum);

        // Already BLEED_READY for current settings & valid cache -> skip
        if (
          existingStage === PAGE_STAGE.BLEED_READY &&
          existingCache?.fileSignature === activeSig &&
          existingCache?.bleedArtifact?.bleedSignature === currentBleedSig
        ) {
          setBatchProgress({
            current: idx + 1,
            total: targetList.length,
            pageNum: pNum,
            stageText: `Trang ${pNum} đã sẵn sàng (dùng cache)`,
          });
          continue;
        }

        setBatchProgress({
          current: idx + 1,
          total: targetList.length,
          pageNum: pNum,
          stageText:
            existingStage === PAGE_STAGE.CUT_READY
              ? `Đang tạo bù xén an toàn trang ${pNum}/${targetList.length}...`
              : `Đang dò đường bế vector trang ${pNum}/${targetList.length}...`,
        });
        await new Promise((r) => setTimeout(r, 0));

        let cachedPg = existingCache && existingCache.fileSignature === activeSig ? existingCache : null;
        if (!cachedPg || !cachedPg.canvas || !cachedPg.vecRes) {
          try {
            const doc = await ensurePdfDoc();
            const pdfPage = await doc.getPage(pNum);
            const vp1 = pdfPage.getViewport({ scale: 1.0 });
            const pgWmm = vp1.width / MM_TO_PT;
            const pgHmm = vp1.height / MM_TO_PT;
            const scale300 = TARGET_PRINT_DPI / 72;
            const maxSafeScale = 4800 / Math.max(1, vp1.width, vp1.height);
            const renderScale = Math.min(scale300, maxSafeScale);
            const vp = pdfPage.getViewport({ scale: renderScale });
            const pgCanvas = document.createElement('canvas');
            pgCanvas.width = Math.round(vp.width);
            pgCanvas.height = Math.round(vp.height);
            await pdfPage.render({
              canvasContext: pgCanvas.getContext('2d', { willReadFrequently: true }),
              viewport: vp,
              background: 'rgba(0,0,0,0)',
            }).promise;

            updatePageStateRecord(pNum, {
              fileSignature: activeSig,
              stage: PAGE_STAGE.PREVIEW_READY,
              hasPreview: true,
              errorMessage: null,
            });

            const vecRes = await runVectorFirstPdfImport(bytes, { pageNumber: pNum, minAreaMm2 });
            const own = validatePageOwnership({
              expectedPageNum: pNum,
              expectedFileSignature: activeSig,
              actualFileSignature: activeSig,
              vecRes,
            });
            if (!own.ok) throw new Error(own.reason);

            cachedPg = {
              bytesRef: bytes,
              fileSignature: activeSig,
              totalPages: doc.numPages,
              canvas: pgCanvas,
              wMm: pgWmm,
              hMm: pgHmm,
              actualDpi: Math.round(renderScale * 72),
              placements: [],
              vecRes,
              bleedArtifact: null,
            };
            pdfPageCacheRef.current.set(pNum, cachedPg);
          } catch (pgErr) {
            updatePageStateRecord(pNum, {
              fileSignature: activeSig,
              stage: PAGE_STAGE.ERROR,
              hasCut: false,
              hasBleed: false,
              contourCount: 0,
              errorMessage: pgErr?.message || `Lỗi bóc tách trang ${pNum}`,
            });
            continue;
          }
        }

        // Resolve CUT & BLEED strictly from this page's own vecRes
        const ownCheck = validatePageOwnership({
          expectedPageNum: pNum,
          expectedFileSignature: activeSig,
          actualFileSignature: cachedPg.fileSignature,
          vecRes: cachedPg.vecRes,
        });
        if (!ownCheck.ok) {
          updatePageStateRecord(pNum, {
            fileSignature: activeSig,
            stage: PAGE_STAGE.ERROR,
            hasCut: false,
            hasBleed: false,
            errorMessage: ownCheck.reason,
          });
          continue;
        }

        let resolved = resolveVectorFirstContours(cachedPg.vecRes, {
          offsetMm,
          bleedOffsetMm: applyBleedFill ? effBleedMm : 0,
          shapeMode,
          pageWidthMm: cachedPg.vecRes?.pageWidthMm || cachedPg.wMm,
          pageHeightMm: cachedPg.vecRes?.pageHeightMm || cachedPg.hMm,
        });

        // Full multi-page fallback chain: Vector -> TrimBox -> Printed-Outline / Raster + Clipper2 Bleed
        if (!resolved.contoursMm || resolved.contoursMm.length === 0) {
          let fallbackContours = null;
          let fallbackProvenance = CONTOUR_PROVENANCE.RASTER_DERIVED;

          // Tier 2: Explicit PDF TrimBox / single-label rectangular trim
          let pgTrimInfo = cachedPg.trimBleedInfo;
          if (!pgTrimInfo) {
            try {
              pgTrimInfo = await extractPdfTrimBleedBoxesMm(bytes, pNum);
              cachedPg.trimBleedInfo = pgTrimInfo;
            } catch {
              pgTrimInfo = null;
            }
          }
          if (
            inputMode === 'single' &&
            (pgTrimInfo?.hasExplicitTrimBox || shapeMode === 'rect')
          ) {
            const effTrim = pgTrimInfo?.hasExplicitTrimBox
              ? pgTrimInfo
              : {
                hasExplicitTrimBox: true,
                hasExistingBleed: false,
                existingBleedMm: { top: 0, right: 0, bottom: 0, left: 0, min: 0 },
                pageWidthMm: cachedPg.wMm,
                pageHeightMm: cachedPg.hMm,
                trimRectMm: { x: 0, y: 0, w: cachedPg.wMm, h: cachedPg.hMm },
              };
            fallbackContours = buildContourFromTrimBoxMm(effTrim, {
              offsetMm,
              extraBleedMm: applyBleedFill ? effBleedMm : 0,
            });
            fallbackProvenance = CONTOUR_PROVENANCE.VECTOR_ORIGINAL;
          }

          // Tier 3: Printed-Outline or Raster trace + exact Clipper2 Bleed
          if ((!fallbackContours || fallbackContours.length === 0) && cachedPg.canvas) {
            if (dielineMode === DIELINE_MODES.PRINTED_OUTLINE) {
              fallbackContours = extractPrintedOutlineContoursFromCanvas(
                cachedPg.canvas,
                cachedPg.wMm,
                cachedPg.hMm,
                {
                  offsetMm,
                  bleedOffsetMm: applyBleedFill ? effBleedMm : 0,
                  includeExternalSatellites: includeOutlineSatellites,
                  minAreaMm2,
                }
              );
              fallbackContours.provenance = CONTOUR_PROVENANCE.RASTER_DERIVED;
            } else {
              const pgTraceCanvas = preprocessCanvasForTracing(cachedPg.canvas, {
                shadowRemovalMode,
                forcePngAlpha: dielineMode === DIELINE_MODES.PNG_ALPHA,
                whiteThreshold: whiteBgThreshold,
                cleanPrintedOutlines,
              });
              const tracedPg = extractStickerContoursFromImage(
                pgTraceCanvas,
                cachedPg.wMm,
                cachedPg.hMm,
                {
                  offsetMm,
                  bleedOffsetMm: 0,
                  smoothLevel,
                  simplifyMm,
                  cornerAngleDeg,
                  minAreaMm2,
                  mergeGapMm,
                  shapeMode,
                  detailMode,
                  ignoreCornerMarks,
                }
              );
              attachRasterInteriorHolesMm(cachedPg.canvas, tracedPg, cachedPg.wMm, cachedPg.hMm, {
                offsetMm,
              });
              upgradeRasterBleedsWithClipper2(
                tracedPg,
                cachedPg.wMm,
                cachedPg.hMm,
                applyBleedFill ? effBleedMm : 0
              );
              tracedPg.provenance = CONTOUR_PROVENANCE.RASTER_DERIVED;
              fallbackContours = tracedPg;
            }
          }

          if (fallbackContours && fallbackContours.length > 0) {
            resolved = {
              mode: 'FALLBACK_RESOLVED',
              provenance: fallbackProvenance,
              contoursMm: fallbackContours,
            };
          }
        }

        if (!resolved.contoursMm || resolved.contoursMm.length === 0) {
          updatePageStateRecord(pNum, {
            fileSignature: activeSig,
            stage: PAGE_STAGE.NO_CUT,
            hasPreview: true,
            hasCut: false,
            hasBleed: false,
            contourCount: 0,
            bleedSignature: null,
            errorMessage: 'Không tìm thấy đường bế vector hoặc raster hợp lệ',
          });
          continue;
        }

        resolved.contoursMm = roundStickerBleeds(resolved.contoursMm, effBleedMm);
        updatePageStateRecord(pNum, {
          fileSignature: activeSig,
          stage: PAGE_STAGE.CUT_READY,
          hasPreview: true,
          hasCut: true,
          contourCount: resolved.contoursMm.length,
          errorMessage: null,
        });

        const basePgCanvas =
          dielineMode === DIELINE_MODES.PRINTED_OUTLINE && stripPrintedOutlineOnPrint
            ? erasePrintedOutlineAlongContoursOnCanvas(
              cachedPg.canvas,
              resolved.contoursMm,
              cachedPg.wMm,
              cachedPg.hMm,
              { inwardBandMm: 0.65, outwardBandMm: 0.9, fillRgb: [255, 255, 255] }
            )
            : cachedPg.canvas;
        const cleanPgCanvas = applyBleedFill
          ? buildBleedFilledExportCanvas(
            basePgCanvas,
            buildPaperTransparentCanvas(basePgCanvas),
            { w: cachedPg.wMm, h: cachedPg.hMm },
            resolved.contoursMm,
            { mode: contourBleedFillMode, solidColorHex: contourBleedColorHex, perStickerColors: perStickerBleedColors }
          )
          : basePgCanvas;
        const pgBlob = await new Promise((resolve) => cleanPgCanvas.toBlob(resolve, 'image/png'));
        if (!pgBlob) {
          updatePageStateRecord(pNum, {
            fileSignature: activeSig,
            stage: PAGE_STAGE.ERROR,
            hasBleed: false,
            errorMessage: `Không thể tạo ảnh BLEED cho trang ${pNum}`,
          });
          continue;
        }
        const pgBytes = new Uint8Array(await pgBlob.arrayBuffer());
        cachedPg.bleedArtifact = {
          pageNum: pNum,
          bleedSignature: currentBleedSig,
          cleanArtworkCanvas: cleanPgCanvas,
          cleanArtworkBytes: pgBytes,
          sourceSizeMm: { w: cachedPg.wMm, h: cachedPg.hMm },
          contoursMm: resolved.contoursMm,
          bleedOffsetMm: effBleedMm,
          contourProvenance: resolved.provenance,
        };
        pdfPageCacheRef.current.set(pNum, cachedPg);

        updatePageStateRecord(pNum, {
          fileSignature: activeSig,
          stage: PAGE_STAGE.BLEED_READY,
          hasPreview: true,
          hasCut: true,
          hasBleed: true,
          contourCount: resolved.contoursMm.length,
          bleedSignature: currentBleedSig,
          errorMessage: null,
        });
      }
    } finally {
      setBatchProgress(null);
      setLoading(false);
    }
  };

  const handleUpload = async (file, notifyParent = true) => {
    if (!file) return;
    setSourceFile(file);
    if (notifyParent && onSharedFileChange) {
      onSharedFileChange(file);
    }
    setError(null);

    // Fast path (0ms): restore 300 DPI page cache + vector extraction + contours from shared workspace cache
    const cachedBleed = getCachedBleedStudioDoc(file);
    // Clear the previous document before restoring only this file’s own edits.
    manualMaskCanvasRef.current = null;
    brushUndoStackRef.current = [];
    editHistoryRef.current = [];
    setUndoDepth(0);
    setBrushStrokeCount(0);
    setManualMaskRevision(0);
    setSplitStrokesMm([]);
    setMergedGroups([]);
    setSelectedStickerIndices([]);
    setPerStickerOverrides({});
    setPerStickerBleedColors({});
    setApprovedCustomCuts({});
    setBezierDraft(null);
    setSpanReplaceDraft(null);
    setRegionBoolDraft(null);
    setVectorSplitDraft(null);

    setBleedCompleted(false);
    setApprovedContourSig('');
    const imageDefaults = () => {
      setInputMode('multi');
      setAutoSplitTouching(true);
      setMergeGapMm(0.35);
      setDielineMode(DIELINE_MODES.PNG_ALPHA);
      setOffsetMm(0);
      setBleedOffsetMm(2);
      setShowBleedContour(true);
      setContourBleedFillMode('per_sticker');
      setContourBleedColorHex('#f2ead3');
      setCornerRadiusMm(0);
      setAlphaThreshold(116);
      setMinAreaMm2(8);
      setDetailMode('standard');
      setSmoothLevel(1);
      setSimplifyMm(0.18);
      setCornerAngleDeg(130);
      setShapeMode('auto');
      setShadowRemovalMode('keep');
      setWhiteBgThreshold(255);
    };
    const restoreSavedStudioEdits = (saved) => {
      if (!saved) return;
      if (saved.simplifyMm !== undefined) setSimplifyMm(saved.simplifyMm);
      if (saved.cornerAngleDeg !== undefined) setCornerAngleDeg(saved.cornerAngleDeg);
      if (saved.shapeMode !== undefined) setShapeMode(saved.shapeMode);
      if (saved.shadowRemovalMode !== undefined) setShadowRemovalMode(saved.shadowRemovalMode);
      if (saved.whiteBgThreshold !== undefined) setWhiteBgThreshold(saved.whiteBgThreshold);
      if (saved.inputMode) setInputMode(saved.inputMode);
      if (saved.dielineMode) setDielineMode(saved.dielineMode);
      if (saved.alphaThreshold !== undefined) setAlphaThreshold(saved.alphaThreshold);
      if (saved.autoSplitTouching !== undefined) setAutoSplitTouching(saved.autoSplitTouching);
      if (saved.detailMode) setDetailMode(saved.detailMode);
      if (saved.smoothLevel !== undefined) setSmoothLevel(saved.smoothLevel);
      if (saved.offsetMm !== undefined) setOffsetMm(saved.offsetMm);
      if (saved.bleedOffsetMm !== undefined) setBleedOffsetMm(saved.bleedOffsetMm);
      if (saved.showBleedContour !== undefined) setShowBleedContour(saved.showBleedContour);
      if (saved.contourBleedFillMode) {
        // Older documents used `auto` for the now explicitly named region-per-color mode.
        setContourBleedFillMode(saved.contourBleedFillMode === 'auto' ? 'per_sticker' : saved.contourBleedFillMode);
      }
      if (saved.contourBleedColorHex) setContourBleedColorHex(saved.contourBleedColorHex);
      if (saved.cornerRadiusMm !== undefined) setCornerRadiusMm(saved.cornerRadiusMm);
      if (saved.minAreaMm2 !== undefined) setMinAreaMm2(saved.minAreaMm2);
      if (saved.mergeGapMm !== undefined) setMergeGapMm(saved.mergeGapMm);
      if (saved.cleanPrintedOutlines !== undefined) setCleanPrintedOutlines(saved.cleanPrintedOutlines);
      if (Array.isArray(saved.mergedGroups)) setMergedGroups(saved.mergedGroups);
      if (Array.isArray(saved.splitStrokesMm)) setSplitStrokesMm(saved.splitStrokesMm);
      if (saved.perStickerOverrides) setPerStickerOverrides(saved.perStickerOverrides);
      if (saved.perStickerBleedColors) setPerStickerBleedColors(saved.perStickerBleedColors);
      if (
        saved.approvedCustomCuts &&
        typeof saved.approvedCustomCuts === 'object' &&
        (!saved.approvedCutsFrame ||
          !cachedBleed?.canvas ||
          (saved.approvedCutsFrame.canvasW === cachedBleed.canvas.width &&
            saved.approvedCutsFrame.canvasH === cachedBleed.canvas.height &&
            Math.abs(saved.approvedCutsFrame.sizeW - (saved.sizeMm?.w ?? cachedBleed.sizeMm?.w ?? 0)) <= 0.15 &&
            Math.abs(saved.approvedCutsFrame.sizeH - (saved.sizeMm?.h ?? cachedBleed.sizeMm?.h ?? 0)) <= 0.15))
      ) {
        setApprovedCustomCuts(saved.approvedCustomCuts);
      } else {
        setApprovedCustomCuts({});
      }
      if (saved.manualMaskCanvas) {
        const cloned = document.createElement('canvas');
        cloned.width = saved.manualMaskCanvas.width;
        cloned.height = saved.manualMaskCanvas.height;
        cloned.getContext('2d').drawImage(saved.manualMaskCanvas, 0, 0);
        manualMaskCanvasRef.current = cloned;
        setBrushStrokeCount(saved.brushStrokeCount || 0);
        setManualMaskRevision((r) => r + 1);
      }
    };
    if (cachedBleed) {
      if (cachedBleed.sourceType === 'pdf' && cachedBleed.bytes && cachedBleed.pageCache instanceof Map) {
        setSourceType('pdf');
        pdfPageCacheRef.current = cachedBleed.pageCache;
        pdfFileSigRef.current = cachedBleed.fileSig || '';
        pdfBytesRef.current = cachedBleed.bytes;
        setPageStates(cachedBleed.pageStates || {});
        setHandoffWarning('');
        const targetPage = Math.max(1, Number(cachedBleed.activePdfPage) || 1);
        if (cachedBleed.pageCache.has(targetPage)) {
          await renderPdfPageAt(cachedBleed.bytes, targetPage, cachedBleed.fileSig);
          restoreSavedStudioEdits(cachedBleed.savedStudioState);
          return;
        }
      } else if (cachedBleed.sourceType === 'image' && cachedBleed.canvas) {
        setSourceType('image');
        pdfPageCacheRef.current = new Map();
        pdfFileSigRef.current = '';
        pdfBytesRef.current = null;
        setPageStates({});
        setHandoffWarning('');
        setVectorImportResult(null);
        setForceRasterFallback(false);
        setConfirmedClipper2Union(false);
        imageDefaults();
        setImagePlacementsMm([]);
        setTotalPdfPages(1);
        setActivePdfPage(1);
        setSizeMm(cachedBleed.savedStudioState?.sizeMm || cachedBleed.sizeMm || { w: 100, h: 100 });
        setActualDpi(cachedBleed.actualDpi || TARGET_PRINT_DPI);
        setRenderedCanvas(cachedBleed.canvas);
        restoreSavedStudioEdits(cachedBleed.savedStudioState);
        return;
      }
    }

    const tryRestoreFrameVerifiedCustomCuts = (fileObj, canvasW, canvasH, targetSizeMm) => {
      try {
        if (typeof localStorage === 'undefined' || !fileObj?.name) return;
        localStorage.removeItem(`pk_approved_cuts_v1_${fileObj.name}_${fileObj.size}`);
        const storageKey = `pk_approved_cuts_v2_${fileObj.name}_${fileObj.size}`;
        const rawSaved = localStorage.getItem(storageKey);
        if (!rawSaved) return;
        const payload = JSON.parse(rawSaved);
        if (
          payload &&
          payload.version === 2 &&
          payload.cuts &&
          typeof payload.cuts === 'object' &&
          payload.canvasW === canvasW &&
          payload.canvasH === canvasH &&
          Math.abs(Number(payload.sizeW) - Number(targetSizeMm.w)) <= 0.15 &&
          Math.abs(Number(payload.sizeH) - Number(targetSizeMm.h)) <= 0.15
        ) {
          setApprovedCustomCuts(payload.cuts);
        } else {
          // Mismatched coordinate frame (e.g. saved after Dàn Bài spread vs freshly uploaded raw PNG) -> discard stale frame!
          localStorage.removeItem(storageKey);
        }
      } catch {
        // Ignore storage quota/JSON errors
      }
    };

    setLoading(true);
    try {
      const lowerName = (file.name || '').toLowerCase();
      if (file.type === 'application/pdf' || lowerName.endsWith('.pdf') || lowerName.endsWith('.ai')) {
        setSourceType('pdf');
        setDielineMode(DIELINE_MODES.ORIGINAL);
        const bytes = await getCachedFileBytes(file);
        const fileSig = computeFileSignature(bytes, file.name);
        const sharedPageMap = new Map();
        pdfPageCacheRef.current = sharedPageMap;
        pdfFileSigRef.current = fileSig;
        pdfBytesRef.current = bytes;
        setPageStates({});
        setHandoffWarning('');
        await renderPdfPageAt(bytes, 1, fileSig);
        const firstEntry = sharedPageMap.get(1);
        setCachedBleedStudioDoc(file, {
          sourceType: 'pdf',
          bytes,
          fileSig,
          activePdfPage: 1,
          pageCache: sharedPageMap,
          pageStates: firstEntry?.totalPages ? createInitialPageStates(firstEntry.totalPages, fileSig) : {},
        });
      } else {
        setSourceType('image');
        pdfPageCacheRef.current = new Map();
        pdfFileSigRef.current = '';
        pdfBytesRef.current = null;
        setPageStates({});
        setHandoffWarning('');
        setVectorImportResult(null);
        setForceRasterFallback(false);
        setConfirmedClipper2Union(false);
        setOffsetMm(0.5);
        setImagePlacementsMm([]);
        setTotalPdfPages(1);
        setActivePdfPage(1);
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.src = url;
        await new Promise((res) => {
          img.onload = res;
          img.onerror = res;
        });
        // Resolve physical DPI & dimensions explicitly (never silently assume 300 DPI without tagging dpiSource!)
        let imgBytes = null;
        try {
          imgBytes = await getCachedFileBytes(file);
        } catch {
          imgBytes = null;
        }
        const resolvedDpiInfo = resolvePngDpiAndDimensions({
          widthPx: img.width,
          heightPx: img.height,
          imageBytes: imgBytes,
          fallbackDpi: TARGET_PRINT_DPI,
        });
        const dpiX = Math.round(resolvedDpiInfo.dpiX);
        const wMm = Math.round(resolvedDpiInfo.widthMm * 1000) / 1000;
        const hMm = Math.round(resolvedDpiInfo.heightMm * 1000) / 1000;
        const resolvedSize = { w: Math.max(10, wMm), h: Math.max(10, hMm) };
        setSizeMm(resolvedSize);
        setActualDpi(dpiX);
        setDpiReport(resolvedDpiInfo);
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        c.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0);
        // Cut-ready transparent PNGs AND multi-sticker white-bg sheets auto-activate flagship PNG_ALPHA smooth vector + Auto-Split mode + 0mm exact Cut Line + 2mm default bleed!
        imageDefaults();
        setRenderedCanvas(c);
        tryRestoreFrameVerifiedCustomCuts(file, c.width, c.height, resolvedSize);
        setCachedBleedStudioDoc(file, {
          sourceType: 'image',
          canvas: c,
          sizeMm: resolvedSize,
          actualDpi: dpiX,
        });
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      console.error(err);
      setError(err?.message || 'Không thể đọc file này. Vui lòng thử file PDF/PNG khác.');
    } finally {
      setLoading(false);
    }
  };

  // Auto-load workspace shared file if user switches to Bleed studio without having to re-upload
  useEffect(() => {
    if (initialFile && initialFile !== sourceFile) {
      handleUpload(initialFile, false);
    }
  }, [initialFile]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep shared workspace Bleed cache in sync with active page, user sizeMm, and manual edits (Split/Merge/Brush)
  useEffect(() => {
    if (!sourceFile) return;
    const cachedBleed = getCachedBleedStudioDoc(sourceFile);
    if (!cachedBleed) return;
    if (sourceType === 'pdf' && cachedBleed.sourceType === 'pdf') {
      cachedBleed.activePdfPage = activePdfPage;
      cachedBleed.pageStates = pageStates;
    }
    if (sourceType === 'image' && cachedBleed.sourceType === 'image') {
      if (renderedCanvas) cachedBleed.canvas = renderedCanvas;
      cachedBleed.sizeMm = sizeMm;
    }
    const currentCutsFrame = renderedCanvas
      ? {
          canvasW: renderedCanvas.width,
          canvasH: renderedCanvas.height,
          sizeW: Math.round(Number(sizeMm.w || 0) * 100) / 100,
          sizeH: Math.round(Number(sizeMm.h || 0) * 100) / 100,
        }
      : null;
    cachedBleed.savedStudioState = {
      sizeMm,
      simplifyMm,
      cornerAngleDeg,
      shapeMode,
      shadowRemovalMode,
      whiteBgThreshold,
      inputMode,
      dielineMode,
      alphaThreshold,
      autoSplitTouching,
      detailMode,
      smoothLevel,
      offsetMm,
      bleedOffsetMm,
      showBleedContour,
      contourBleedFillMode,
      contourBleedColorHex,
      cornerRadiusMm,
      minAreaMm2,
      mergeGapMm,
      cleanPrintedOutlines,
      mergedGroups,
      splitStrokesMm,
      perStickerOverrides,
      perStickerBleedColors,
      approvedCustomCuts,
      approvedCutsFrame: currentCutsFrame,
      manualMaskCanvas: manualMaskCanvasRef.current,
      brushStrokeCount,
    };
    try {
      if (sourceFile?.name && typeof localStorage !== 'undefined' && currentCutsFrame) {
        localStorage.removeItem(`pk_approved_cuts_v1_${sourceFile.name}_${sourceFile.size}`);
        const storageKey = `pk_approved_cuts_v2_${sourceFile.name}_${sourceFile.size}`;
        if (approvedCustomCuts && Object.keys(approvedCustomCuts).length > 0) {
          localStorage.setItem(
            storageKey,
            JSON.stringify({
              version: 2,
              ...currentCutsFrame,
              cuts: approvedCustomCuts,
            })
          );
        } else {
          localStorage.removeItem(storageKey);
        }
      }
    } catch {
      // Ignore localStorage quota errors
    }
  }, [
    sourceFile,
    sourceType,
    renderedCanvas,
    activePdfPage,
    pageStates,
    sizeMm,
    simplifyMm,
    cornerAngleDeg,
    shapeMode,
    shadowRemovalMode,
    whiteBgThreshold,
    inputMode,
    dielineMode,
    alphaThreshold,
    autoSplitTouching,
    detailMode,
    smoothLevel,
    offsetMm,
    bleedOffsetMm,
    showBleedContour,
    contourBleedFillMode,
    contourBleedColorHex,
    cornerRadiusMm,
    minAreaMm2,
    mergeGapMm,
    cleanPrintedOutlines,
    mergedGroups,
    splitStrokesMm,
    perStickerOverrides,
    perStickerBleedColors,
    approvedCustomCuts,
    manualMaskRevision,
    brushStrokeCount,
  ]);

  // Re-trace contours asynchronously with stale-run cancellation so UI never shows outdated results
  const applyPostContourEdits = (baseContours, { preserveOriginalVector = false } = {}) => {
    if (!Array.isArray(baseContours)) return baseContours;
    let cur = baseContours;

    if (!preserveOriginalVector && Array.isArray(splitStrokesMm) && splitStrokesMm.length > 0) {
      cur = splitContoursByKnifeStrokesMm(cur, splitStrokesMm, {
        totalWidthMm: sizeMm.w,
        totalHeightMm: sizeMm.h,
        bleedOffsetMm: showBleedContour ? bleedOffsetMm : 0,
        minPieceAreaMm2: Math.max(3.0, minAreaMm2 * 0.45),
        simplifyMm,
        cornerAngleDeg,
        smoothLevel,
        detailMode,
      });
    }

    if (Array.isArray(mergedGroups) && mergedGroups.length > 0) {
      for (const grp of mergedGroups) {
        cur = mergeSelectedContours(cur, grp, {
          totalWidthMm: sizeMm.w,
          totalHeightMm: sizeMm.h,
          bleedOffsetMm: showBleedContour ? bleedOffsetMm : 0,
          simplifyMm,
          cornerAngleDeg,
        });
      }
    }

    if (cornerRadiusMm > 0.01 && (!preserveOriginalVector || (Array.isArray(mergedGroups) && mergedGroups.length > 0))) {
      const rounded = cur.map((poly) => applyCornerRoundingMm(poly, cornerRadiusMm));
      if (cur.bleedContoursMm !== undefined) rounded.bleedContoursMm = cur.bleedContoursMm;
      if (cur.bleedReport !== undefined) rounded.bleedReport = cur.bleedReport;
      if (cur.provenance !== undefined) rounded.provenance = cur.provenance;
      if (cur.groupingReport !== undefined) rounded.groupingReport = cur.groupingReport;
      if (cur.validation !== undefined) rounded.validation = cur.validation;
      if (cur.fromPdfTrimBox !== undefined) rounded.fromPdfTrimBox = cur.fromPdfTrimBox;
      if (cur.hasExistingBleed !== undefined) rounded.hasExistingBleed = cur.hasExistingBleed;
      if (cur.rawOutlineLoopsMm !== undefined) rounded.rawOutlineLoopsMm = cur.rawOutlineLoopsMm;
      if (cur.printedOutlineMaskInfo !== undefined) rounded.printedOutlineMaskInfo = cur.printedOutlineMaskInfo;
      if (cur.alphaEngineDiagnostics !== undefined) rounded.alphaEngineDiagnostics = cur.alphaEngineDiagnostics;
      if (cur.detectedModels !== undefined) rounded.detectedModels = cur.detectedModels;
      cur = rounded;
    }

    // PNG_ALPHA & PRINTED_OUTLINE already resolve neighbor Cut overlaps in exact 64-bit Clipper2 vector space;
    // never degrade them via the legacy bitmap collision re-tracer!
    const skipCollisionReTrace =
      dielineMode === DIELINE_MODES.PNG_ALPHA || dielineMode === DIELINE_MODES.PRINTED_OUTLINE;
    if (!preserveOriginalVector && !skipCollisionReTrace && cur.length >= 2) {
      cur = resolvePairwiseContourCollisionsMm(cur, {
        totalWidthMm: sizeMm.w,
        totalHeightMm: sizeMm.h,
        bleedOffsetMm: showBleedContour ? bleedOffsetMm : 0,
        simplifyMm,
        cornerAngleDeg,
        smoothLevel,
        detailMode,
      });
    }

    if (baseContours?.alphaEngineDiagnostics !== undefined && cur && cur.alphaEngineDiagnostics === undefined) {
      cur.alphaEngineDiagnostics = baseContours.alphaEngineDiagnostics;
    }
    if (baseContours?.detectedModels !== undefined && cur && cur.detectedModels === undefined) {
      cur.detectedModels = baseContours.detectedModels;
    }

    if (baseContours?.rawOutlineLoopsMm !== undefined && cur && cur.rawOutlineLoopsMm === undefined) {
      cur.rawOutlineLoopsMm = baseContours.rawOutlineLoopsMm;
    }
    if (baseContours?.printedOutlineMaskInfo !== undefined && cur && cur.printedOutlineMaskInfo === undefined) {
      cur.printedOutlineMaskInfo = baseContours.printedOutlineMaskInfo;
    }

    if (dielineMode !== DIELINE_MODES.ORIGINAL && dielineMode !== DIELINE_MODES.PNG_ALPHA) {
      cur = resolveDielineModeContours(cur, dielineMode, showBleedContour ? bleedOffsetMm : 0);
    }

    // Fallback canonical Rounded-Rectangle snap for non-PNG_ALPHA modes when user explicitly selects `rounded_rect`
    if (Array.isArray(cur) && cur.length > 0 && dielineMode !== DIELINE_MODES.PNG_ALPHA) {
      let anyRoundedSnap = false;
      const snappedList = cur.map((poly, idx) => {
        const cIdx = poly?.compIdx !== undefined ? poly.compIdx : idx;
        const effShape =
          perStickerOverrides?.[cIdx]?.shapeMode && perStickerOverrides[cIdx].shapeMode !== 'default'
            ? perStickerOverrides[cIdx].shapeMode
            : shapeMode;
        if (effShape === 'rounded_rect' && poly?.canonicalShape?.type !== 'rounded_rect') {
          const fitted = fitCanonicalRoundedRectMm(poly);
          if (fitted?.contour) {
            anyRoundedSnap = true;
            return fitted.contour;
          }
        }
        return poly;
      });
      if (anyRoundedSnap) {
        for (const key of Object.keys(cur)) {
          if (!/^\d+$/.test(key)) snappedList[key] = cur[key];
        }
        upgradeRasterBleedsWithClipper2(snappedList, sizeMm.w, sizeMm.h, showBleedContour ? bleedOffsetMm : 0, {
          clampNeighborBleeds: inputMode !== 'multi',
        });
        cur = snappedList;
      }
    }

    // Re-apply finalized/approved custom Bezier CUT paths (from Sửa đường bế, Thay đoạn viền, Thêm/Bớt vùng, Chia tem vector, hoặc Khuôn mẫu chung)
    // and regenerate `+bleedOffsetMm` Round vector bleed directly from the approved CUT!
    if (approvedCustomCuts && Object.keys(approvedCustomCuts).length > 0) {
      cur = applyApprovedCustomCutsToContours(cur, approvedCustomCuts, {
        bleedOffsetMm: showBleedContour ? bleedOffsetMm : 0,
        clampNeighborBleeds: false,
      });
    }

    cur = pruneAndHealStudioContours(cur, {
      minFragmentAreaMm2: preserveOriginalVector ? 0.01 : 0.05,
      totalWidthMm: sizeMm.w,
      totalHeightMm: sizeMm.h,
      targetBleedMm: showBleedContour ? bleedOffsetMm : null,
    });

    return roundStickerBleeds(cur);
  };

  const traceSeqRef = useRef(0);
  useEffect(() => {
    const runSeq = ++traceSeqRef.current;
    if (!renderedCanvas || subMode !== 'contour') {
      setContoursMm([]);
      setIsTracing(false);
      return;
    }
    // Debounce: while user drags a slider, only re-trace after they pause (~250ms) instead of on every tick
    setIsTracing(true);
    const timer = setTimeout(() => {
      if (runSeq !== traceSeqRef.current) return;
      try {
        // Prepress "PDF/PNG đã có biên" OR Single-Label Rectangular Trim ("Có biên sẵn" + "Xén vuông góc")
        if (
          inputMode === 'single' &&
          ((sourceType === 'pdf' &&
            pdfTrimBleedInfo?.hasExplicitTrimBox &&
            vectorImportResult?.selectionMode !== 'EXPLICIT_CUT_LAYER') ||
            shapeMode === 'rect') &&
          !forceRasterFallback
        ) {
          const useExplicitPdfTrim = Boolean(sourceType === 'pdf' && pdfTrimBleedInfo?.hasExplicitTrimBox);
          const effectiveTrimInfo = useExplicitPdfTrim
            ? pdfTrimBleedInfo
            : {
              hasExplicitTrimBox: true,
              hasExistingBleed: false,
              existingBleedMm: { top: 0, right: 0, bottom: 0, left: 0, min: 0 },
              pageWidthMm: sizeMm.w,
              pageHeightMm: sizeMm.h,
              trimRectMm: { x: 0, y: 0, w: sizeMm.w, h: sizeMm.h },
            };
          const trimContours = buildContourFromTrimBoxMm(effectiveTrimInfo, {
            offsetMm,
            extraBleedMm: showBleedContour ? bleedOffsetMm : 0,
          });
          const finalContours = applyPostContourEdits(trimContours, {
            preserveOriginalVector: cornerRadiusMm <= 0.01 && mergedGroups.length === 0,
          });
          setContoursMm(finalContours);
          const hasBuiltInBleed = Boolean(effectiveTrimInfo.hasExistingBleed);
          const bMin = effectiveTrimInfo.existingBleedMm?.min || 0;
          setContourProvenance({
            provenance: CONTOUR_PROVENANCE.VECTOR_ORIGINAL,
            badgeLabel: useExplicitPdfTrim
              ? hasBuiltInBleed
                ? `PDF TRIMBOX — CÓ SẴN BLEED (+${bMin.toFixed(1)}mm)`
                : 'PDF TRIMBOX — ĐÃ CÓ BIÊN'
              : `KHUNG XÉN VUÔNG GÓC (${Number(sizeMm.w).toFixed(1)}×${Number(sizeMm.h).toFixed(1)}mm)`,
            badgeTone: 'emerald',
            selectionMode: useExplicitPdfTrim ? 'PDF_TRIMBOX' : 'PAGE_RECT_TRIM',
            fallbackReason: null,
            warnings: [],
            requiresUserConfirmation: false,
          });
          setError('');

          const activeSig = pdfFileSigRef.current;
          const cachedActive = pdfPageCacheRef.current.get(activePdfPage);
          if (activeSig && cachedActive && cachedActive.fileSignature === activeSig) {
            // Preserve designer's existing bleed pixels untouched (no double-bleed fill!)
            const effBleedNow = hasBuiltInBleed ? bMin : showBleedContour ? bleedOffsetMm : 0;
            const needExtraFill = !hasBuiltInBleed && showBleedContour && bleedOffsetMm > 0 && contourBleedFillMode !== 'off';
            const paddedPg = !hasBuiltInBleed
              ? buildPaddedHandoffCanvasAndContours(
                cachedActive.canvas,
                buildPaperTransparentCanvas(cachedActive.canvas),
                { w: cachedActive.wMm, h: cachedActive.hMm },
                finalContours,
                {
                  applyBleedFill: needExtraFill,
                  mode: contourBleedFillMode,
                  solidColorHex: contourBleedColorHex,
                  perStickerColors: resolvedPerStickerColors,
                  bleedOffsetMm: effBleedNow,
                }
              )
              : {
                canvas: cachedActive.canvas,
                sizeMm: { w: cachedActive.wMm, h: cachedActive.hMm },
                contoursMm: finalContours,
              };
            paddedPg.canvas.toBlob(async (pgBlob) => {
              if (runSeq !== traceSeqRef.current || !pgBlob) return;
              const pgBytes = new Uint8Array(await pgBlob.arrayBuffer());
              if (runSeq !== traceSeqRef.current) return;
              cachedActive.bleedArtifact = {
                pageNum: activePdfPage,
                bleedSignature: currentBleedSig,
                cleanArtworkCanvas: paddedPg.canvas,
                cleanArtworkBytes: pgBytes,
                sourceSizeMm: paddedPg.sizeMm,
                contoursMm: paddedPg.contoursMm,
                bleedOffsetMm: effBleedNow,
                contourProvenance: CONTOUR_PROVENANCE.VECTOR_ORIGINAL,
              };
              pdfPageCacheRef.current.set(activePdfPage, cachedActive);
              updatePageStateRecord(activePdfPage, {
                fileSignature: activeSig,
                stage: PAGE_STAGE.BLEED_READY,
                hasPreview: true,
                hasCut: true,
                hasBleed: true,
                contourCount: finalContours.length,
                bleedSignature: currentBleedSig,
                errorMessage: null,
              });
            }, 'image/png');
          }
          return;
        }

        // Strict mode separation: "PDF/PNG đã có biên" MUST NOT silently split a multi-sticker PDF
        // that has neither an explicit CutContour layer nor an explicit TrimBox/BleedBox!
        if (
          sourceType === 'pdf' &&
          inputMode === 'single' &&
          !pdfTrimBleedInfo?.hasExplicitTrimBox &&
          vectorImportResult?.selectionMode !== 'EXPLICIT_CUT_LAYER' &&
          !forceRasterFallback
        ) {
          const detectedLooseCount = Array.isArray(vectorImportResult?.contours)
            ? vectorImportResult.contours.length
            : 0;
          setContoursMm([]);
          setContourProvenance({
            provenance: CONTOUR_PROVENANCE.VECTOR_IMPORT_REJECTED,
            badgeLabel: 'CHƯA CÓ BIÊN SẴN (TRIMBOX / CUTCONTOUR)',
            badgeTone: 'amber',
            selectionMode: 'SINGLE_MODE_NO_BOUNDARY',
            fallbackReason:
              detectedLooseCount > 1
                ? `PDF chưa có TrimBox/Bleed hay layer CutContour sẵn (phát hiện ${detectedLooseCount} tem rời).`
                : 'PDF chưa có TrimBox/Bleed hay layer CutContour sẵn.',
            warnings: [],
            requiresUserConfirmation: false,
          });
          setError('');
          return;
        }

        // Flagship Mode: "Theo biên trong suốt PNG" (Sub-Pixel Alpha -> Taubin Smooth -> Clipper2 -> G1 Schneider Beziers)
        if (dielineMode === DIELINE_MODES.PNG_ALPHA) {
          const hasManualMaskOrShadow =
            Boolean(manualMaskCanvasRef.current && brushStrokeCount > 0) ||
            shadowRemovalMode !== 'keep';
          const alphaInputCanvas = hasManualMaskOrShadow
            ? preprocessCanvasForTracing(renderedCanvas, {
              shadowRemovalMode,
              forcePngAlpha: true,
              manualMaskCanvas: manualMaskCanvasRef.current,
              whiteThreshold: whiteBgThreshold,
              cleanPrintedOutlines: false,
            })
            : renderedCanvas;
          const alphaTraced = extractSmoothPngAlphaContours(alphaInputCanvas, sizeMm.w, sizeMm.h, {
            offsetMm,
            bleedOffsetMm: showBleedContour ? bleedOffsetMm : 0,
            alphaThreshold,
            minAreaMm2,
            mergeGapMm,
            shapeMode,
            detailMode,
            smoothLevel,
            simplifyMm,
            cornerAngleDeg,
            perStickerOverrides,
            clampNeighborBleeds: inputMode !== 'multi',
            protectMajorStickers: inputMode === 'multi',
            autoSplitTouching: autoSplitTouching && inputMode === 'multi',
          });
          if (runSeq !== traceSeqRef.current) return;
          alphaTraced.provenance = CONTOUR_PROVENANCE.RASTER_DERIVED;
          const finalAlpha = applyPostContourEdits(alphaTraced, { preserveOriginalVector: false });
          setContoursMm(finalAlpha);
          const holeCount = finalAlpha.reduce((acc, c) => acc + (c?.holesMm?.length || 0), 0);
          const autoSplitCnt = Number(alphaTraced?.alphaEngineDiagnostics?.autoSplitCount || 0);
          setContourProvenance({
            provenance: CONTOUR_PROVENANCE.RASTER_DERIVED,
            badgeLabel:
              autoSplitCnt > 0
                ? `QUÉT PNG — TỰ TÁCH ${finalAlpha.length} TEM`
                : holeCount > 0
                  ? `PNG ALPHA — CLIPPER2 SMOOTH (${holeCount} lỗ)`
                  : 'PNG ALPHA — CLIPPER2 SMOOTH',
            badgeTone: 'emerald',
            selectionMode: 'PNG_ALPHA_CLIPPER2',
            fallbackReason: null,
            warnings: [],
            requiresUserConfirmation: false,
            canClipper2Union: false,
          });
          setError('');
          return;
        }

        // Printed-Outline Mode (legacy fallback if triggered programmatically)
        if (dielineMode === DIELINE_MODES.PRINTED_OUTLINE) {
          const outlined = extractPrintedOutlineContoursFromCanvas(
            renderedCanvas,
            sizeMm.w,
            sizeMm.h,
            {
              offsetMm,
              bleedOffsetMm: showBleedContour ? bleedOffsetMm : 0,
              includeExternalSatellites: includeOutlineSatellites,
              minAreaMm2,
            }
          );
          if (runSeq !== traceSeqRef.current) return;
          outlined.provenance = CONTOUR_PROVENANCE.RASTER_DERIVED;
          const finalOutlined = applyPostContourEdits(outlined, { preserveOriginalVector: false });
          setContoursMm(finalOutlined);
          setContourProvenance({
            provenance: CONTOUR_PROVENANCE.RASTER_DERIVED,
            badgeLabel: 'VIỀN CÓ SẴN — CLIPPER2',
            badgeTone: 'emerald',
            selectionMode: 'PRINTED_OUTLINE_CLIPPER2',
            fallbackReason: null,
            warnings: [],
            requiresUserConfirmation: false,
            canClipper2Union: false,
          });
          setError('');
          return;
        }

        // Vector First Pipeline for PDFs (Points A, B, C, E)
        let vectorSkippedInnerOrnament = false;
        if (sourceType === 'pdf' && vectorImportResult && !forceRasterFallback) {
          let resolved = resolveVectorFirstContours(vectorImportResult, {
            offsetMm,
            bleedOffsetMm: showBleedContour ? bleedOffsetMm : 0,
            shapeMode,
            pageWidthMm: sizeMm.w,
            pageHeightMm: sizeMm.h,
            perStickerOverrides,
          });
          if (
            resolved.mode === 'REJECTED' &&
            vectorImportResult?.source === 'AMBIGUOUS_OVERLAPPING_ROOTS' &&
            confirmedClipper2Union
          ) {
            resolved = unionOverlappingVectorRootsWithClipper2(vectorImportResult, {
              offsetMm,
              bleedOffsetMm: showBleedContour ? bleedOffsetMm : 0,
              pageWidthMm: sizeMm.w,
              pageHeightMm: sizeMm.h,
            });
          }
          if (runSeq !== traceSeqRef.current) return;

          // Guard against PDFs without an explicit CutContour layer where inner vector ornaments
          // (e.g. small circular cap artwork inside a raster/compound bottle label) cover only a tiny
          // fraction (< 35%) of the actual ink area on the sheet.
          let looksLikeInnerVectorOrnamentsOnly = false;
          if (
            (resolved.mode === 'VECTOR_ORIGINAL' || resolved.mode === 'VECTOR_TRANSFORMED') &&
            vectorImportResult?.selectionMode !== 'EXPLICIT_CUT_LAYER' &&
            vectorImportResult?.selectionMode !== 'SMART_VECTOR_SET_PLANNER' &&
            resolved.selectionMode !== 'CLIPPER2_UNION_CONFIRMED' &&
            Array.isArray(resolved.contoursMm) &&
            resolved.contoursMm.length > 0 &&
            renderedCanvas
          ) {
            try {
              const ctx = renderedCanvas.getContext('2d', { willReadFrequently: true });
              if (ctx && renderedCanvas.width > 16 && renderedCanvas.height > 16) {
                const { width: cw, height: ch } = renderedCanvas;
                const imgData = ctx.getImageData(0, 0, cw, ch).data;
                const stride = Math.max(4, Math.floor(Math.min(cw, ch) / 160));
                let inkSamples = 0;
                let totalSamples = 0;
                for (let py = 0; py < ch; py += stride) {
                  for (let px = 0; px < cw; px += stride) {
                    const i4 = (py * cw + px) * 4;
                    totalSamples += 1;
                    if (
                      imgData[i4 + 3] > 20 &&
                      (imgData[i4] < 242 || imgData[i4 + 1] < 242 || imgData[i4 + 2] < 242)
                    ) {
                      inkSamples += 1;
                    }
                  }
                }
                const sheetAreaMm2 = Math.max(1, sizeMm.w * sizeMm.h);
                const estimatedInkAreaMm2 = totalSamples > 0 ? (inkSamples / totalSamples) * sheetAreaMm2 : 0;
                const vectorAreaMm2 = resolved.contoursMm.reduce((acc, c) => {
                  const pts = Array.isArray(c?.cutMm)
                    ? c.cutMm
                    : Array.isArray(c?.ptsMm)
                      ? c.ptsMm
                      : Array.isArray(c)
                        ? c
                        : null;
                  if (pts && pts.length >= 2) {
                    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
                    for (const pt of pts) {
                      const px = Number(pt?.[0]);
                      const py = Number(pt?.[1]);
                      if (Number.isFinite(px) && Number.isFinite(py)) {
                        if (px < minX) minX = px;
                        if (px > maxX) maxX = px;
                        if (py < minY) minY = py;
                        if (py > maxY) maxY = py;
                      }
                    }
                    if (maxX > minX && maxY > minY) {
                      return acc + (maxX - minX) * (maxY - minY);
                    }
                  }
                  const bw = Number(c?.bboxMm?.w ?? c?.widthMm ?? 0);
                  const bh = Number(c?.bboxMm?.h ?? c?.heightMm ?? 0);
                  return acc + Math.max(0, bw * bh);
                }, 0);
                if (estimatedInkAreaMm2 > 400 && vectorAreaMm2 > 0 && vectorAreaMm2 < estimatedInkAreaMm2 * 0.35) {
                  looksLikeInnerVectorOrnamentsOnly = true;
                  vectorSkippedInnerOrnament = true;
                }
              }
            } catch {
              // ignore sampling errors
            }
          }

          if (
            !looksLikeInnerVectorOrnamentsOnly &&
            (resolved.mode === 'VECTOR_ORIGINAL' || resolved.mode === 'VECTOR_TRANSFORMED')
          ) {
            const finalVecContours =
              resolved.mode === 'VECTOR_ORIGINAL' &&
                cornerRadiusMm <= 0.01 &&
                mergedGroups.length === 0 &&
                dielineMode === DIELINE_MODES.ORIGINAL
                ? roundStickerBleeds(
                  pruneAndHealStudioContours(resolved.contoursMm, {
                    minFragmentAreaMm2: 0.01,
                    totalWidthMm: sizeMm.w,
                    totalHeightMm: sizeMm.h,
                    targetBleedMm: showBleedContour ? bleedOffsetMm : null,
                  })
                )
                : applyPostContourEdits(resolved.contoursMm, {
                  preserveOriginalVector: resolved.mode === 'VECTOR_ORIGINAL',
                });
            setContoursMm(finalVecContours);
            setContourProvenance({
              provenance: resolved.provenance,
              badgeLabel:
                resolved.selectionMode === 'CLIPPER2_UNION_CONFIRMED'
                  ? 'PDF VECTOR — CLIPPER2 UNION'
                  : resolved.mode === 'VECTOR_ORIGINAL'
                    ? 'PDF VECTOR — ORIGINAL'
                    : `PDF VECTOR — TRANSFORMED (${offsetMm > 0 ? '+' : ''}${offsetMm}mm)`,
              badgeTone: resolved.mode === 'VECTOR_ORIGINAL' ? 'emerald' : 'sky',
              selectionMode: resolved.selectionMode,
              fallbackReason: null,
              warnings: resolved.warnings || [],
              requiresUserConfirmation: false,
              canClipper2Union: false,
            });
            setError('');
            // Mark active page BLEED_READY for current settings and cache its bleed artifact
            const activeSig = pdfFileSigRef.current;
            const cachedActive = pdfPageCacheRef.current.get(activePdfPage);
            if (
              activeSig &&
              cachedActive &&
              cachedActive.fileSignature === activeSig &&
              cachedActive.vecRes?.pageNumber === activePdfPage
            ) {
              const applyBleedFillNow = showBleedContour && bleedOffsetMm > 0 && contourBleedFillMode !== 'off';
              const effBleedNow = showBleedContour ? bleedOffsetMm : 0;
              const cleanPgCanvas = applyBleedFillNow
                ? buildBleedFilledExportCanvas(
                  cachedActive.canvas,
                  buildPaperTransparentCanvas(cachedActive.canvas),
                  { w: cachedActive.wMm, h: cachedActive.hMm },
                  finalVecContours,
                  { mode: contourBleedFillMode, solidColorHex: contourBleedColorHex, perStickerColors: resolvedPerStickerColors }
                )
                : cachedActive.canvas;
              cleanPgCanvas.toBlob(async (pgBlob) => {
                if (runSeq !== traceSeqRef.current || !pgBlob) return;
                const pgBytes = new Uint8Array(await pgBlob.arrayBuffer());
                if (runSeq !== traceSeqRef.current) return;
                cachedActive.bleedArtifact = {
                  pageNum: activePdfPage,
                  bleedSignature: currentBleedSig,
                  cleanArtworkCanvas: cleanPgCanvas,
                  cleanArtworkBytes: pgBytes,
                  sourceSizeMm: { w: cachedActive.wMm, h: cachedActive.hMm },
                  contoursMm: finalVecContours,
                  bleedOffsetMm: effBleedNow,
                  contourProvenance: resolved.provenance,
                };
                pdfPageCacheRef.current.set(activePdfPage, cachedActive);
                updatePageStateRecord(activePdfPage, {
                  fileSignature: activeSig,
                  stage: PAGE_STAGE.BLEED_READY,
                  hasPreview: true,
                  hasCut: true,
                  hasBleed: true,
                  contourCount: finalVecContours.length,
                  bleedSignature: currentBleedSig,
                  errorMessage: null,
                });
              }, 'image/png');
            }
            return;
          }

          if (resolved.mode === 'REJECTED' || resolved.mode === 'CONFIRM_RASTER_FOR_TRANSFORM') {
            // Points A & B: Do NOT silently drop vector, guess CUT, or leave stale exportable contours
            const canClipper2Union =
              resolved.mode === 'REJECTED' &&
              vectorImportResult?.source === 'AMBIGUOUS_OVERLAPPING_ROOTS';
            setContoursMm([]);
            setContourProvenance({
              provenance: resolved.provenance,
              badgeLabel:
                resolved.mode === 'REJECTED'
                  ? 'VECTOR IMPORT REJECTED'
                  : 'CẦN XÁC NHẬN RASTER',
              badgeTone: 'rose',
              selectionMode: resolved.selectionMode,
              fallbackReason: (resolved.reasons || []).join(', ') || null,
              warnings: resolved.warnings || [],
              requiresUserConfirmation: true,
              confirmationKind: resolved.mode,
              canClipper2Union,
            });
            setError(resolved.warnings?.[0] || 'Cần xác nhận nguồn đường bế.');
            return;
          }
          // Otherwise resolved.mode === 'FALLBACK_RASTER' (e.g. raster-only PDF) -> fall through to raster tracer
        }

        const traceInputCanvas = preprocessCanvasForTracing(renderedCanvas, {
          shadowRemovalMode,
          forcePngAlpha: dielineMode === DIELINE_MODES.PNG_ALPHA,
          manualMaskCanvas: manualMaskCanvasRef.current,
          whiteThreshold: whiteBgThreshold,
          cleanPrintedOutlines,
        });
        const traced = extractStickerContoursFromImage(traceInputCanvas, sizeMm.w, sizeMm.h, {
          offsetMm,
          bleedOffsetMm: 0,
          smoothLevel,
          simplifyMm,
          cornerAngleDeg,
          minAreaMm2,
          mergeGapMm,
          shapeMode,
          detailMode,
          ignoreCornerMarks,
          imagePlacementsMm,
          perStickerOverrides,
        });
        if (runSeq !== traceSeqRef.current) return;
        attachRasterInteriorHolesMm(renderedCanvas, traced, sizeMm.w, sizeMm.h, {
          offsetMm,
        });
        upgradeRasterBleedsWithClipper2(
          traced,
          sizeMm.w,
          sizeMm.h,
          showBleedContour ? bleedOffsetMm : 0,
          { clampNeighborBleeds: inputMode !== 'multi' }
        );
        traced.provenance = CONTOUR_PROVENANCE.RASTER_DERIVED;
        const finalTraced = applyPostContourEdits(traced, { preserveOriginalVector: false });
        setContoursMm(finalTraced);

        const isPdfFallback = sourceType === 'pdf';
        const fallbackReason = isPdfFallback
          ? vectorSkippedInnerOrnament
            ? 'AUTO_RASTER_INNER_VECTOR_ORNAMENTS'
            : forceRasterFallback
              ? (vectorImportResult?.reasons?.join(', ') || 'USER_CONFIRMED_RASTER_FALLBACK')
              : (vectorImportResult?.reasons?.join(', ') || 'NO_VECTOR_CONTOURS')
          : null;
        setContourProvenance({
          provenance: CONTOUR_PROVENANCE.RASTER_DERIVED,
          badgeLabel: isPdfFallback
            ? 'RASTER FALLBACK'
            : detailMode === 'high'
              ? 'RASTER — HIGH DETAIL'
              : 'RASTER — STANDARD',
          badgeTone: isPdfFallback ? 'amber' : 'indigo',
          selectionMode: null,
          fallbackReason,
          warnings: isPdfFallback ? (vectorImportResult?.warnings || []) : [],
          requiresUserConfirmation: false,
        });

        setError('');
      } catch (err) {
        if (runSeq !== traceSeqRef.current) return;
        console.error(err);
        // Keep last valid contours displayed and explicitly warn user it's the previous valid result
        setError(`Lỗi khi dò đường bế (${err?.message || 'không xác định'}). Đang giữ kết quả hợp lệ trước đó.`);
      } finally {
        if (runSeq === traceSeqRef.current) setIsTracing(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [
    renderedCanvas,
    subMode,
    sourceType,
    vectorImportResult,
    forceRasterFallback,
    sizeMm.w,
    sizeMm.h,
    offsetMm,
    bleedOffsetMm,
    showBleedContour,
    cornerAngleDeg,
    smoothLevel,
    simplifyMm,
    minAreaMm2,
    mergeGapMm,
    cleanPrintedOutlines,
    shapeMode,
    detailMode,
    ignoreCornerMarks,
    imagePlacementsMm,
    perStickerOverrides,
    contourBleedFillMode,
    shadowRemovalMode,
    dielineMode,
    alphaThreshold,
    autoSplitTouching,
    includeOutlineSatellites,
    confirmedClipper2Union,
    manualMaskRevision,
    whiteBgThreshold,
    contourBleedColorHex,
    currentBleedSig,
    activePdfPage,
    inputMode,
    pdfTrimBleedInfo,
    cornerRadiusMm,
    mergedGroups,
    splitStrokesMm,
    approvedCustomCuts,
  ]);

  // Draw live preview canvas
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const maxBox = Math.round(720 * zoom);
    let ratio = window.devicePixelRatio || 2;
    const padMm = subMode === 'contour' ? Math.max(4, offsetMm + 3) : bleedAllMm + 2;
    const totalW = sizeMm.w + padMm * 2;
    const totalH = sizeMm.h + padMm * 2;
    const scale = Math.min(maxBox / totalW, maxBox / totalH);

    const viewW = Math.round(totalW * scale);
    const viewH = Math.round(totalH * scale);
    // Cap backing-store size: at 1000% zoom x DPR 2 the canvas would be ~14000px (500MB+ RAM) and freeze the browser
    const MAX_SIDE = 8192;
    const MAX_AREA = 16_000_000;
    ratio = Math.min(ratio, MAX_SIDE / Math.max(1, viewW), MAX_SIDE / Math.max(1, viewH), Math.sqrt(MAX_AREA / Math.max(1, viewW * viewH)));
    canvas.width = Math.max(1, Math.floor(viewW * ratio));
    canvas.height = Math.max(1, Math.floor(viewH * ratio));
    canvas.style.width = `${viewW}px`;
    canvas.style.height = `${viewH}px`;

    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, viewW, viewH);

    if (!renderedCanvas) {
      ctx.fillStyle = '#64748b';
      ctx.font = '14px Inter, system-ui';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Tải ảnh PNG sticker hoặc PDF để dò đường bế / bù xén', viewW / 2, viewH / 2);
      return;
    }

    const x0 = padMm * scale;
    const y0 = padMm * scale;
    const w0 = sizeMm.w * scale;
    const h0 = sizeMm.h * scale;

    if (subMode === 'bleed') {
      // Draw Bleed preview around center
      const bL = bleedEdges.left ? bleedAllMm * scale : 0;
      const bR = bleedEdges.right ? bleedAllMm * scale : 0;
      const bT = bleedEdges.top ? bleedAllMm * scale : 0;
      const bB = bleedEdges.bottom ? bleedAllMm * scale : 0;

      if (fillMode === 'solid') {
        ctx.fillStyle = solidColorHex;
        ctx.fillRect(x0 - bL, y0 - bT, w0 + bL + bR, h0 + bT + bB);
      } else {
        const sw = renderedCanvas.width;
        const sh = renderedCanvas.height;
        if (fillMode === 'mirror') {
          if (bL > 0) {
            ctx.save();
            ctx.translate(x0, y0);
            ctx.scale(-1, 1);
            ctx.drawImage(renderedCanvas, 0, 0, Math.min(sw, 40), sh, 0, 0, bL, h0);
            ctx.restore();
          }
          if (bR > 0) {
            ctx.save();
            ctx.translate(x0 + w0 + bR, y0);
            ctx.scale(-1, 1);
            ctx.drawImage(renderedCanvas, Math.max(0, sw - 40), 0, Math.min(sw, 40), sh, 0, 0, bR, h0);
            ctx.restore();
          }
          if (bT > 0) {
            ctx.save();
            ctx.translate(x0, y0);
            ctx.scale(1, -1);
            ctx.drawImage(renderedCanvas, 0, 0, sw, Math.min(sh, 40), 0, 0, w0, bT);
            ctx.restore();
          }
          if (bB > 0) {
            ctx.save();
            ctx.translate(x0, y0 + h0 + bB);
            ctx.scale(1, -1);
            ctx.drawImage(renderedCanvas, 0, Math.max(0, sh - 40), sw, Math.min(sh, 40), 0, 0, w0, bB);
            ctx.restore();
          }
        } else {
          if (bL > 0) ctx.drawImage(renderedCanvas, 0, 0, 2, sh, x0 - bL, y0, bL, h0);
          if (bR > 0) ctx.drawImage(renderedCanvas, sw - 2, 0, 2, sh, x0 + w0, y0, bR, h0);
          if (bT > 0) ctx.drawImage(renderedCanvas, 0, 0, sw, 2, x0, y0 - bT, w0, bT);
          if (bB > 0) ctx.drawImage(renderedCanvas, 0, sh - 2, sw, 2, x0, y0 + h0, w0, bB);
        }
      }

      ctx.drawImage(renderedCanvas, x0, y0, w0, h0);

      // TrimBox blue & BleedBox red dashed
      ctx.strokeStyle = '#1d4ed8';
      ctx.lineWidth = 1.1;
      ctx.strokeRect(x0, y0, w0, h0);
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.1;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(x0 - bL, y0 - bT, w0 + bL + bR, h0 + bT + bB);
      ctx.setLineDash([]);
    } else {
      // Contour mode with full Layer Toggles (Artwork, Alpha Mask, Bleed, Cut Line, Registration Marks, Die-Cut Simulation)
      const drawContourPathOnly = (poly) => {
        if (!poly || poly.length < 2) return;
        if (poly.beziersMm && poly.beziersMm.length >= 2) {
          for (const cmd of poly.beziersMm) {
            if (cmd.type === 'M') ctx.moveTo((padMm + cmd.to[0]) * scale, (padMm + cmd.to[1]) * scale);
            else if (cmd.type === 'L') ctx.lineTo((padMm + cmd.to[0]) * scale, (padMm + cmd.to[1]) * scale);
            else if (cmd.type === 'C') {
              ctx.bezierCurveTo(
                (padMm + cmd.c1[0]) * scale,
                (padMm + cmd.c1[1]) * scale,
                (padMm + cmd.c2[0]) * scale,
                (padMm + cmd.c2[1]) * scale,
                (padMm + cmd.to[0]) * scale,
                (padMm + cmd.to[1]) * scale
              );
            }
          }
        } else {
          poly.forEach(([px, py], i) => {
            const vx = (padMm + px) * scale;
            const vy = (padMm + py) * scale;
            if (i === 0) ctx.moveTo(vx, vy);
            else ctx.lineTo(vx, vy);
          });
        }
        ctx.closePath();
      };

      const effectiveFillMode =
        previewLayers.bleed && showBleedContour && bleedOffsetMm > 0 ? contourBleedFillMode : 'off';

      if (previewLayers.alphaMask) {
        // Illustrator-style Solid Black Silhouette Mode: crisp white artboard + true 0mm solid black silhouette (#0f172a)
        ctx.save();
        ctx.fillStyle = '#e2e8f0';
        ctx.fillRect(0, 0, viewW, viewH);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(padMm * scale, padMm * scale, sizeMm.w * scale, sizeMm.h * scale);
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1;
        ctx.strokeRect(padMm * scale, padMm * scale, sizeMm.w * scale, sizeMm.h * scale);

        ctx.fillStyle = '#0f172a';
        const baseModels = Array.isArray(contoursMm?.detectedModels) && contoursMm.detectedModels.length > 0
          ? contoursMm.detectedModels
          : null;
        if (baseModels) {
          for (const model of baseModels) {
            const ov = perStickerOverrides?.[model.groupId];
            if (ov?.hidden) continue;
            ctx.beginPath();
            if (Array.isArray(model.primaryOuterMm)) drawContourPathOnly(model.primaryOuterMm);
            if (Array.isArray(model.satelliteOutersMm)) {
              for (const sat of model.satelliteOutersMm) drawContourPathOnly(sat);
            }
            if (Array.isArray(model.verifiedHolesMm)) {
              for (const hPoly of model.verifiedHolesMm) drawContourPathOnly(hPoly);
            }
            ctx.fill('evenodd');
          }
        } else {
          for (const poly of contoursMm) {
            ctx.beginPath();
            drawContourPathOnly(poly);
            if (Array.isArray(poly?.holesMm)) {
              for (const hPoly of poly.holesMm) drawContourPathOnly(hPoly);
            }
            ctx.fill('evenodd');
          }
        }
        ctx.restore();
      } else if (previewLayers.dieCutSim) {
        // Post-Cut Finished Product Simulation: dark backing + strictly clipped inside CutContour (exposes any 0.1mm white rim!)
        ctx.save();
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(0, 0, viewW, viewH);
        for (let idx = 0; idx < contoursMm.length; idx++) {
          const poly = contoursMm[idx];
          ctx.save();
          ctx.beginPath();
          drawContourPathOnly(poly);
          if (Array.isArray(poly?.holesMm)) {
            for (const hPoly of poly.holesMm) drawContourPathOnly(hPoly);
          }
          ctx.clip('evenodd');
          drawContourBleedFillPreview(ctx, {
            rawCanvas: printArtworkCanvas || renderedCanvas,
            transparentCanvas: effectiveTransparentArtworkCanvas || transparentArtworkCanvas,
            sizeMm,
            contoursMm,
            padMm,
            scale,
            mode: showBleedContour && bleedOffsetMm > 0 ? contourBleedFillMode : 'off',
            solidColorHex: contourBleedColorHex,
            perStickerColors: resolvedPerStickerColors,
          });
          ctx.restore();
        }
        ctx.restore();
      } else if (previewLayers.artwork || previewLayers.bleed) {
        if (previewLayers.artwork) {
          drawContourBleedFillPreview(ctx, {
            rawCanvas: printArtworkCanvas || renderedCanvas,
            transparentCanvas: effectiveTransparentArtworkCanvas || transparentArtworkCanvas,
            sizeMm,
            contoursMm,
            padMm,
            scale,
            mode: effectiveFillMode,
            solidColorHex: contourBleedColorHex,
            perStickerColors: resolvedPerStickerColors,
          });
        } else if (effectiveFillMode !== 'off') {
          // Bleed-only inspection (artwork hidden): draw bleed composite then punch out interior CutContour
          drawContourBleedFillPreview(ctx, {
            rawCanvas: printArtworkCanvas || renderedCanvas,
            transparentCanvas: effectiveTransparentArtworkCanvas || transparentArtworkCanvas,
            sizeMm,
            contoursMm,
            padMm,
            scale,
            mode: effectiveFillMode,
            solidColorHex: contourBleedColorHex,
            perStickerColors: resolvedPerStickerColors,
          });
          ctx.save();
          ctx.globalCompositeOperation = 'destination-out';
          for (const poly of contoursMm) {
            ctx.beginPath();
            drawContourPathOnly(poly);
            if (Array.isArray(poly?.holesMm)) {
              for (const hPoly of poly.holesMm) drawContourPathOnly(hPoly);
            }
            ctx.fill('evenodd');
          }
          ctx.restore();
        }
      }

      const drawContourLoop = (poly, strokeColor, lineW, dashed = false) => {
        if (!poly || poly.length < 2) return;
        ctx.save();
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = lineW;
        if (dashed) ctx.setLineDash([4, 2.5]);
        ctx.beginPath();
        drawContourPathOnly(poly);
        ctx.stroke();
        ctx.restore();
      };

      const bleedList = contoursMm?.bleedContoursMm || [];
      if (previewLayers.bleed && !previewLayers.dieCutSim && showBleedContour && bleedList.length > 0) {
        for (const bPoly of bleedList) {
          if (!bPoly || bPoly.invalid) continue;
          drawContourLoop(bPoly, 'rgba(2, 132, 199, 0.55)', 1.0, true);
        }
      }

      if (previewLayers.regMarks || includeRegMarksOnExport) {
        const marks = buildSheetRegistrationMarksMm(totalW, totalH, { marginMm: 1.5, markSizeMm: 3.0 });
        ctx.save();
        ctx.fillStyle = previewLayers.dieCutSim ? '#f8fafc' : '#0f172a';
        for (const m of marks) {
          ctx.fillRect(m.xMm * scale, m.yMm * scale, m.sizeMm * scale, m.sizeMm * scale);
        }
        ctx.restore();
      }

      if (previewLayers.cutLine && !previewLayers.dieCutSim) {
        for (let idx = 0; idx < contoursMm.length; idx++) {
          const poly = contoursMm[idx];
          const cIdx = poly.compIdx !== undefined ? poly.compIdx : idx;
          const isMergePicked =
            manualEditTool === MANUAL_EDIT_TOOLS.MERGE_STICKER && selectedStickerIndices.includes(cIdx);
          const isSelected =
            isMergePicked ||
            (selectedStickerIdx !== null && (poly.compIdx === selectedStickerIdx || idx === selectedStickerIdx));
          drawContourLoop(
            poly,
            isMergePicked ? '#7c3aed' : isSelected ? '#7c3aed' : '#db2777',
            isMergePicked ? 2.8 : isSelected ? 2.6 : 1.65,
            false
          );
          if (Array.isArray(poly?.holesMm) && poly.holesMm.length > 0) {
            for (const holePoly of poly.holesMm) {
              drawContourLoop(
                holePoly,
                isMergePicked ? '#7c3aed' : isSelected ? '#7c3aed' : '#db2777',
                isMergePicked ? 2.4 : isSelected ? 2.2 : 1.5,
                false
              );
            }
          }

          // Draw sticker number badge (#1, #2, ...) at centroid of each sticker so user can click/identify each sticker
          if (poly && poly.length >= 3) {
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (const [x, y] of poly) {
              if (x < minX) minX = x;
              if (y < minY) minY = y;
              if (x > maxX) maxX = x;
              if (y > maxY) maxY = y;
            }
            const cxPx = (padMm + (minX + maxX) / 2) * scale;
            const cyPx = (padMm + (minY + maxY) / 2) * scale;
            const STICKER_ACCENT_PALETTE = [
              '#087F5B',
              '#0284C7',
              '#D97706',
              '#7C3AED',
              '#E11D48',
              '#0D9488',
              '#4F46E5',
            ];
            const badgeAccent = STICKER_ACCENT_PALETTE[idx % STICKER_ACCENT_PALETTE.length];
            ctx.save();
            ctx.fillStyle = isMergePicked
              ? 'rgba(124, 58, 237, 0.96)'
              : isSelected
                ? 'rgba(124, 58, 237, 0.92)'
                : 'rgba(15, 23, 42, 0.82)';
            ctx.strokeStyle = isMergePicked || isSelected ? '#ffffff' : badgeAccent;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(cxPx, cyPx, isMergePicked ? 12.5 : isSelected ? 11.5 : 10, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold 10px Inter, system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(isMergePicked ? `#${idx + 1}✓` : `#${idx + 1}`, cxPx, cyPx);
            ctx.restore();
          }

          // In Black Silhouette (alphaMask) mode, draw Illustrator-style square Bezier Anchor Points (■) so user can inspect node density & smoothness
          if (previewLayers.alphaMask && Array.isArray(poly?.beziersMm) && poly.beziersMm.length >= 2) {
            ctx.save();
            const halfNode = zoom >= 2 ? 2.6 : 2.1;
            ctx.fillStyle = '#ffffff';
            ctx.strokeStyle = isSelected ? '#7c3aed' : '#db2777';
            ctx.lineWidth = 1.35;
            const drawAnchorsForCmds = (cmds) => {
              for (let c = 0; c < cmds.length - 1; c++) {
                const pt = cmds[c]?.to;
                if (!pt) continue;
                const nx = (padMm + pt[0]) * scale;
                const ny = (padMm + pt[1]) * scale;
                ctx.fillRect(nx - halfNode, ny - halfNode, halfNode * 2, halfNode * 2);
                ctx.strokeRect(nx - halfNode, ny - halfNode, halfNode * 2, halfNode * 2);
              }
            };
            drawAnchorsForCmds(poly.beziersMm);
            if (Array.isArray(poly?.holesMm)) {
              for (const hPoly of poly.holesMm) {
                if (Array.isArray(hPoly?.beziersMm)) drawAnchorsForCmds(hPoly.beziersMm);
              }
            }
            ctx.restore();
          }
        }
      }
    }
    // Show translucent manual brush mask overlay while a brush tool is active so user sees exact painted areas across zoom/re-trace
    if (
      subMode === 'contour' &&
      isBrushToolActive &&
      manualMaskCanvasRef.current &&
      brushStrokeCount > 0
    ) {
      ctx.save();
      ctx.globalAlpha = 0.28;
      ctx.drawImage(manualMaskCanvasRef.current, x0, y0, w0, h0);
      ctx.restore();
    }

    // Illustrator-style Prepress Overlays: Draft Inspection Markers, Touching-Bleed Pair Pins, & Live Vector Path Previews
    if (subMode === 'contour' && !previewLayers.dieCutSim) {
      // 1. Draft CUT inspection warnings (narrow necks, self-intersections, detached islands)
      const draftMarkers = Array.isArray(contoursMm?.draftInspectionMarkers)
        ? contoursMm.draftInspectionMarkers
        : [];
      if (draftMarkers.length > 0) {
        ctx.save();
        for (const mk of draftMarkers.slice(0, 12)) {
          if (!Array.isArray(mk?.pointMm)) continue;
          const mx = (padMm + mk.pointMm[0]) * scale;
          const my = (padMm + mk.pointMm[1]) * scale;
          ctx.fillStyle = mk.severity === 'error' ? 'rgba(225, 29, 72, 0.92)' : 'rgba(217, 119, 6, 0.92)';
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(mx, my, 6.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#ffffff';
          ctx.font = 'bold 9px Inter, system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('!', mx, my);
        }
        ctx.restore();
      }

      // 2. Touching / under-4mm Bleed Clearance Pair indicators on fixed sheets
      if (
        showBleedContour &&
        bleedOffsetMm > 0 &&
        contoursMm.length > 1
      ) {
        const pairAudit = auditSheetCutAndBleedClearanceMm(contoursMm, {
          bleedOffsetMm,
          minBleedGapMm: 0.1,
          sheetWidthMm: sizeMm.w,
          sheetHeightMm: sizeMm.h,
        });
        if (pairAudit.insufficientPairs.length > 0) {
          ctx.save();
          for (const pr of pairAudit.insufficientPairs.slice(0, 12)) {
            if (Array.isArray(pr.pAMm) && Array.isArray(pr.pBMm)) {
              ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
              ctx.lineWidth = 1.5;
              ctx.setLineDash([3, 2]);
              ctx.beginPath();
              ctx.moveTo((padMm + pr.pAMm[0]) * scale, (padMm + pr.pAMm[1]) * scale);
              ctx.lineTo((padMm + pr.pBMm[0]) * scale, (padMm + pr.pBMm[1]) * scale);
              ctx.stroke();
              ctx.setLineDash([]);
            }
            if (Array.isArray(pr.TouchMidpointMm)) {
              const mx = (padMm + pr.TouchMidpointMm[0]) * scale;
              const my = (padMm + pr.TouchMidpointMm[1]) * scale;
              const tag = `${pr.cutDistanceMm.toFixed(1)}mm`;
              ctx.font = 'bold 9px Inter, system-ui, sans-serif';
              const tw = ctx.measureText(tag).width + 8;
              ctx.fillStyle = 'rgba(180, 83, 9, 0.92)';
              ctx.strokeStyle = '#ffffff';
              ctx.lineWidth = 1.2;
              ctx.beginPath();
              ctx.roundRect(mx - tw / 2, my - 7, tw, 14, 4);
              ctx.fill();
              ctx.stroke();
              ctx.fillStyle = '#ffffff';
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(tag, mx, my);
            }
          }
          ctx.restore();
        }
      }

      const tracePreviewPoly = (poly, strokeHex, lineW = 2.4, dashed = false, fillRgba = null) => {
        if (!poly || poly.length < 2) return;
        ctx.save();
        ctx.beginPath();
        if (Array.isArray(poly.beziersMm) && poly.beziersMm.length >= 2) {
          for (const cmd of poly.beziersMm) {
            if (cmd.type === 'M' && cmd.to) ctx.moveTo((padMm + cmd.to[0]) * scale, (padMm + cmd.to[1]) * scale);
            else if (cmd.type === 'L' && cmd.to) ctx.lineTo((padMm + cmd.to[0]) * scale, (padMm + cmd.to[1]) * scale);
            else if (cmd.type === 'C' && cmd.c1 && cmd.c2 && cmd.to) {
              ctx.bezierCurveTo(
                (padMm + cmd.c1[0]) * scale,
                (padMm + cmd.c1[1]) * scale,
                (padMm + cmd.c2[0]) * scale,
                (padMm + cmd.c2[1]) * scale,
                (padMm + cmd.to[0]) * scale,
                (padMm + cmd.to[1]) * scale
              );
            }
          }
        } else {
          poly.forEach(([px, py], i) => {
            const vx = (padMm + px) * scale;
            const vy = (padMm + py) * scale;
            if (i === 0) ctx.moveTo(vx, vy);
            else ctx.lineTo(vx, vy);
          });
        }
        ctx.closePath();
        if (fillRgba) {
          ctx.fillStyle = fillRgba;
          ctx.fill();
        }
        if (dashed) ctx.setLineDash([5, 3]);
        ctx.strokeStyle = strokeHex;
        ctx.lineWidth = lineW;
        ctx.stroke();
        ctx.restore();
      };

      // 3. Direct Bezier Anchor & Tangent Handle Editor (`EDIT_BEZIER`)
      if (manualEditTool === MANUAL_EDIT_TOOLS.EDIT_BEZIER && bezierDraft?.nodes?.length >= 3) {
        const previewPoly = bezierNodesToContourMm(bezierDraft.nodes, bezierDraft.baseContour);
        if (previewPoly) {
          tracePreviewPoly(previewPoly, '#059669', 2.5, false, 'rgba(16, 185, 129, 0.08)');
        }
        ctx.save();
        for (let i = 0; i < bezierDraft.nodes.length; i++) {
          const nd = bezierDraft.nodes[i];
          const isSelNode = i === bezierDraft.selectedAnchorIdx;
          const ax = (padMm + nd.x) * scale;
          const ay = (padMm + nd.y) * scale;
          const ix = (padMm + nd.inX) * scale;
          const iy = (padMm + nd.inY) * scale;
          const ox = (padMm + nd.outX) * scale;
          const oy = (padMm + nd.outY) * scale;

          if (isSelNode || zoom >= 1.6) {
            ctx.strokeStyle = isSelNode ? '#2563eb' : 'rgba(37, 99, 235, 0.55)';
            ctx.lineWidth = 1.2;
            if (Math.hypot(ix - ax, iy - ay) > 1.5) {
              ctx.beginPath();
              ctx.moveTo(ax, ay);
              ctx.lineTo(ix, iy);
              ctx.stroke();
              ctx.fillStyle = '#2563eb';
              ctx.beginPath();
              ctx.arc(ix, iy, 3.3, 0, Math.PI * 2);
              ctx.fill();
            }
            if (Math.hypot(ox - ax, oy - ay) > 1.5) {
              ctx.beginPath();
              ctx.moveTo(ax, ay);
              ctx.lineTo(ox, oy);
              ctx.stroke();
              ctx.fillStyle = '#2563eb';
              ctx.beginPath();
              ctx.arc(ox, oy, 3.3, 0, Math.PI * 2);
              ctx.fill();
            }
          }

          const hs = isSelNode ? 4.2 : 3.2;
          ctx.fillStyle = isSelNode ? '#7c3aed' : nd.nodeType === 'smooth' ? '#ffffff' : '#fef08a';
          ctx.strokeStyle = isSelNode ? '#ffffff' : '#7c3aed';
          ctx.lineWidth = 1.6;
          ctx.fillRect(ax - hs, ay - hs, hs * 2, hs * 2);
          ctx.strokeRect(ax - hs, ay - hs, hs * 2, hs * 2);
        }
        ctx.restore();
      }

      // 4. Priority Span Replacement Overlay (`REPLACE_SPAN` — "Thay đoạn viền")
      if (manualEditTool === MANUAL_EDIT_TOOLS.REPLACE_SPAN && spanReplaceDraft) {
        const targetPoly = contoursMm.find((p, idx) => (p.compIdx ?? idx) === spanReplaceDraft.compIdx);
        if (targetPoly && spanReplaceDraft.pointAMm && spanReplaceDraft.pointBMm) {
          const spanInfo = previewContourSpanSelectionMm(
            targetPoly,
            spanReplaceDraft.pointAMm,
            spanReplaceDraft.pointBMm,
            { preferLongerSpan: Boolean(spanReplaceDraft.preferLongArc) }
          );
          if (spanInfo?.replacedSpanPolylineMm?.length >= 2) {
            ctx.save();
            ctx.strokeStyle = '#f59e0b';
            ctx.lineWidth = 3.2;
            ctx.setLineDash([5, 3]);
            ctx.beginPath();
            spanInfo.replacedSpanPolylineMm.forEach(([px, py], i) => {
              const vx = (padMm + px) * scale;
              const vy = (padMm + py) * scale;
              if (i === 0) ctx.moveTo(vx, vy);
              else ctx.lineTo(vx, vy);
            });
            ctx.stroke();
            ctx.restore();
          }
        }
        if (spanReplaceDraft.previewContour) {
          tracePreviewPoly(spanReplaceDraft.previewContour, '#059669', 2.6, false, 'rgba(16, 185, 129, 0.10)');
        } else if (spanReplaceDraft.drawnCurveMm?.length >= 2) {
          ctx.save();
          ctx.strokeStyle = '#059669';
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          spanReplaceDraft.drawnCurveMm.forEach(([px, py], i) => {
            const vx = (padMm + px) * scale;
            const vy = (padMm + py) * scale;
            if (i === 0) ctx.moveTo(vx, vy);
            else ctx.lineTo(vx, vy);
          });
          ctx.stroke();
          ctx.restore();
        }
        for (const [lbl, ptMm] of [['A', spanReplaceDraft.pointAMm], ['B', spanReplaceDraft.pointBMm]]) {
          if (!ptMm) continue;
          const px = (padMm + ptMm[0]) * scale;
          const py = (padMm + ptMm[1]) * scale;
          ctx.save();
          ctx.fillStyle = lbl === 'A' ? '#0284c7' : '#d97706';
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(px, py, 6, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#ffffff';
          ctx.font = 'bold 9px Inter, system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(lbl, px, py);
          ctx.restore();
        }
      }

      // 5. Boolean Add / Subtract Region Overlay (`ADD_REGION` / `SUBTRACT_REGION`)
      if (
        (manualEditTool === MANUAL_EDIT_TOOLS.ADD_REGION ||
          manualEditTool === MANUAL_EDIT_TOOLS.SUBTRACT_REGION) &&
        regionBoolDraft
      ) {
        const isSub = manualEditTool === MANUAL_EDIT_TOOLS.SUBTRACT_REGION;
        if (Array.isArray(regionBoolDraft.previewContours)) {
          for (const pPoly of regionBoolDraft.previewContours) {
            tracePreviewPoly(
              pPoly,
              isSub ? '#e11d48' : '#059669',
              2.5,
              false,
              isSub ? 'rgba(225, 29, 72, 0.08)' : 'rgba(16, 185, 129, 0.10)'
            );
          }
        } else if (regionBoolDraft.pointsMm?.length >= 2) {
          tracePreviewPoly(
            regionBoolDraft.pointsMm,
            isSub ? '#e11d48' : '#059669',
            2.0,
            true,
            isSub ? 'rgba(225, 29, 72, 0.14)' : 'rgba(16, 185, 129, 0.14)'
          );
        }
      }

      // 6. Vector Curve Split Overlay (`VECTOR_SPLIT` — "Chia tem theo đường vẽ")
      if (manualEditTool === MANUAL_EDIT_TOOLS.VECTOR_SPLIT && vectorSplitDraft) {
        if (vectorSplitDraft.pointsMm?.length >= 2) {
          ctx.save();
          ctx.strokeStyle = '#0284c7';
          ctx.lineWidth = 2.4;
          ctx.setLineDash([5, 3]);
          ctx.beginPath();
          vectorSplitDraft.pointsMm.forEach(([px, py], i) => {
            const vx = (padMm + px) * scale;
            const vy = (padMm + py) * scale;
            if (i === 0) ctx.moveTo(vx, vy);
            else ctx.lineTo(vx, vy);
          });
          ctx.stroke();
          ctx.restore();
        }
        if (vectorSplitDraft.result?.ok && Array.isArray(vectorSplitDraft.result.contours)) {
          vectorSplitDraft.result.contours.forEach((pPoly, pIdx) => {
            tracePreviewPoly(
              pPoly,
              pIdx % 2 === 0 ? '#059669' : '#0284c7',
              2.6,
              false,
              pIdx % 2 === 0 ? 'rgba(16, 185, 129, 0.10)' : 'rgba(2, 132, 199, 0.10)'
            );
          });
        } else if (Array.isArray(vectorSplitDraft.result?.diagnosticPointsMm)) {
          for (const dp of vectorSplitDraft.result.diagnosticPointsMm) {
            const dx = (padMm + dp[0]) * scale;
            const dy = (padMm + dp[1]) * scale;
            ctx.save();
            ctx.fillStyle = '#e11d48';
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(dx, dy, 7, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.restore();
          }
        }
      }
    }
  }, [renderedCanvas, printArtworkCanvas, transparentArtworkCanvas, effectiveTransparentArtworkCanvas, subMode, sizeMm, offsetMm, bleedOffsetMm, showBleedContour, contourBleedFillMode, contourBleedColorHex, resolvedPerStickerColors, contoursMm, bleedAllMm, bleedEdges, fillMode, solidColorHex, zoom, selectedStickerIdx, manualEditTool, selectedStickerIndices, isBrushToolActive, brushStrokeCount, previewLayers, includeRegMarksOnExport, bezierDraft, spanReplaceDraft, regionBoolDraft, vectorSplitDraft]);

  // Direct Mouse Wheel Zoom (up to 1000%)
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    // Coalesce wheel ticks into 1 zoom update per animation frame (touchpads fire 60-120 wheel events/sec)
    let pendingTicks = 0;
    let rafId = 0;
    const handleWheel = (e) => {
      e.preventDefault();
      pendingTicks += e.deltaY < 0 ? 1 : -1;
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        const ticks = Math.max(-3, Math.min(3, pendingTicks));
        pendingTicks = 0;
        rafId = 0;
        if (!ticks) return;
        setZoom((prev) => {
          let z = prev;
          for (let i = 0; i < Math.abs(ticks); i++) {
            const step = z >= 2.5 ? 0.35 : z >= 1.5 ? 0.22 : 0.15;
            z += ticks > 0 ? step : -step;
          }
          return Math.round(Math.min(10.0, Math.max(0.35, z)) * 100) / 100;
        });
      });
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', handleWheel);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, []);

  const ensureManualMaskCanvas = () => {
    if (!renderedCanvas) return null;
    if (
      !manualMaskCanvasRef.current ||
      manualMaskCanvasRef.current.width !== renderedCanvas.width ||
      manualMaskCanvasRef.current.height !== renderedCanvas.height
    ) {
      const m = document.createElement('canvas');
      m.width = renderedCanvas.width;
      m.height = renderedCanvas.height;
      manualMaskCanvasRef.current = m;
    }
    return manualMaskCanvasRef.current;
  };

  const pushEditUndoSnapshot = ({ includeSheetSnap = false } = {}) => {
    let maskSnap = null;
    if (manualMaskCanvasRef.current) {
      maskSnap = document.createElement('canvas');
      maskSnap.width = manualMaskCanvasRef.current.width;
      maskSnap.height = manualMaskCanvasRef.current.height;
      maskSnap.getContext('2d').drawImage(manualMaskCanvasRef.current, 0, 0);
    }
    let sheetCanvasSnap = null;
    let sheetSizeMmSnap = null;
    if (includeSheetSnap && renderedCanvas) {
      sheetCanvasSnap = document.createElement('canvas');
      sheetCanvasSnap.width = renderedCanvas.width;
      sheetCanvasSnap.height = renderedCanvas.height;
      sheetCanvasSnap.getContext('2d').drawImage(renderedCanvas, 0, 0);
      sheetSizeMmSnap = { ...sizeMm };
    }
    const entry = {
      maskSnap,
      sheetCanvasSnap,
      sheetSizeMmSnap,
      brushStrokeCount,
      splitStrokesMm: splitStrokesMm.map((s) => ({
        radiusMm: s.radiusMm,
        pointsMm: s.pointsMm.map(([x, y]) => [x, y]),
      })),
      mergedGroups: mergedGroups.map((g) => [...g]),
      perStickerOverrides: JSON.parse(JSON.stringify(perStickerOverrides || {})),
      approvedCustomCuts: JSON.parse(JSON.stringify(approvedCustomCuts || {})),
    };
    editHistoryRef.current = [...editHistoryRef.current.slice(-19), entry];
    setUndoDepth(editHistoryRef.current.length);
  };

  const handleUndoLastEdit = () => {
    if (editHistoryRef.current.length === 0) return false;
    const snap = editHistoryRef.current.pop();
    setUndoDepth(editHistoryRef.current.length);
    if (snap.sheetCanvasSnap && snap.sheetSizeMmSnap) {
      setRenderedCanvas(snap.sheetCanvasSnap);
      setSizeMm(snap.sheetSizeMmSnap);
    }
    if (snap.maskSnap && renderedCanvas) {
      const m = ensureManualMaskCanvas();
      if (m) {
        const ctx = m.getContext('2d', { willReadFrequently: true });
        ctx.clearRect(0, 0, m.width, m.height);
        ctx.drawImage(snap.maskSnap, 0, 0);
      }
    } else {
      manualMaskCanvasRef.current = null;
    }
    setBrushStrokeCount(snap.brushStrokeCount || 0);
    setSplitStrokesMm(snap.splitStrokesMm || []);
    setMergedGroups(snap.mergedGroups || []);
    setPerStickerOverrides(snap.perStickerOverrides || {});
    setApprovedCustomCuts(snap.approvedCustomCuts || {});
    setBezierDraft(null);
    setSpanReplaceDraft(null);
    setRegionBoolDraft(null);
    setVectorSplitDraft(null);
    setSelectedStickerIndices([]);
    setManualMaskRevision((r) => r + 1);
    return true;
  };

  // Support Ctrl+Z / Cmd+Z keyboard shortcut + Delete/Backspace to remove selected Bezier anchor
  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = String(e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
        if (editHistoryRef.current.length > 0) {
          e.preventDefault();
          handleUndoLastEdit();
        }
        return;
      }
      if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        manualEditTool === MANUAL_EDIT_TOOLS.EDIT_BEZIER &&
        bezierDraft &&
        bezierDraft.selectedAnchorIdx !== null &&
        bezierDraft.nodes?.length > 3
      ) {
        e.preventDefault();
        setBezierDraft((prev) => {
          if (!prev || prev.selectedAnchorIdx === null || prev.nodes.length <= 3) return prev;
          const nextNodes = deleteBezierAnchorMm(prev.nodes, prev.selectedAnchorIdx);
          return {
            ...prev,
            nodes: nextNodes,
            selectedAnchorIdx: Math.min(prev.selectedAnchorIdx, nextNodes.length - 1),
          };
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const clientPointToSheetMm = (clientX, clientY) => {
    const prevCanvas = previewCanvasRef.current;
    if (!prevCanvas) return null;
    const rect = prevCanvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const padMm = subMode === 'contour' ? Math.max(4, offsetMm + 3) : bleedAllMm + 2;
    const totalW = sizeMm.w + padMm * 2;
    const totalH = sizeMm.h + padMm * 2;
    const u = (clientX - rect.left) / rect.width;
    const v = (clientY - rect.top) / rect.height;
    return {
      xMm: u * totalW - padMm,
      yMm: v * totalH - padMm,
      u,
      v,
      padMm,
      totalW,
    };
  };

  const paintBrushAtClientPoint = (clientX, clientY, isStart) => {
    const prevCanvas = previewCanvasRef.current;
    const maskCanvas = ensureManualMaskCanvas();
    if (!prevCanvas || !maskCanvas || !renderedCanvas) return;
    const rect = prevCanvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const pt = clientPointToSheetMm(clientX, clientY);
    if (!pt) return;

    const mx = (pt.xMm / Math.max(1, sizeMm.w)) * maskCanvas.width;
    const my = (pt.yMm / Math.max(1, sizeMm.h)) * maskCanvas.height;
    const pxPerMm = maskCanvas.width / Math.max(1, sizeMm.w);
    const effectiveRadiusMm =
      manualEditTool === MANUAL_EDIT_TOOLS.SPLIT_STICKER ? Math.min(brushRadiusMm, 2.0) : brushRadiusMm;
    const radiusPx = Math.max(1.5, effectiveRadiusMm * pxPerMm);
    const color =
      manualEditTool === MANUAL_EDIT_TOOLS.ERASE_SHADOW
        ? '#ef4444'
        : manualEditTool === MANUAL_EDIT_TOOLS.SPLIT_STICKER
          ? '#2563eb'
          : '#22c55e';

    const mCtx = maskCanvas.getContext('2d', { willReadFrequently: true });
    mCtx.save();
    mCtx.strokeStyle = color;
    mCtx.fillStyle = color;
    mCtx.lineWidth = radiusPx * 2;
    mCtx.lineCap = 'round';
    mCtx.lineJoin = 'round';
    if (isStart) {
      mCtx.beginPath();
      mCtx.arc(mx, my, radiusPx, 0, Math.PI * 2);
      mCtx.fill();
    } else {
      mCtx.beginPath();
      mCtx.moveTo(brushStrokeRef.current.lastX, brushStrokeRef.current.lastY);
      mCtx.lineTo(mx, my);
      mCtx.stroke();
    }
    mCtx.restore();

    // Live translucent visual feedback directly on preview canvas
    if (manualEditTool === MANUAL_EDIT_TOOLS.SPLIT_STICKER) {
      if (isStart || !activeSplitStrokeRef.current) {
        activeSplitStrokeRef.current = {
          radiusMm: effectiveRadiusMm,
          pointsMm: [[pt.xMm, pt.yMm]],
        };
      } else {
        const pts = activeSplitStrokeRef.current.pointsMm;
        const lastPt = pts[pts.length - 1];
        if (!lastPt || Math.hypot(pt.xMm - lastPt[0], pt.yMm - lastPt[1]) >= 0.2) {
          pts.push([pt.xMm, pt.yMm]);
        }
      }
    }

    // Live smooth continuous stroke feedback directly on preview canvas:
    // Reset transform to identity (1:1 backing-store pixels) because the preview render effect leaves
    // `ctx.setTransform(ratio, 0, 0, ratio, 0, 0)` active — without resetting, coordinates & radius
    // get double-scaled by `ratio^2` (flying off-cursor on HiDPI displays and at high zoom!).
    const pCtx = prevCanvas.getContext('2d', { willReadFrequently: true });
    if (pCtx) {
      const px = pt.u * prevCanvas.width;
      const py = pt.v * prevCanvas.height;
      const prevRadius = Math.max(1.5, effectiveRadiusMm * (prevCanvas.width / Math.max(1, pt.totalW)));
      pCtx.save();
      pCtx.setTransform(1, 0, 0, 1, 0, 0);
      pCtx.globalAlpha = 0.48;
      pCtx.fillStyle = color;
      pCtx.strokeStyle = color;
      pCtx.lineWidth = prevRadius * 2;
      pCtx.lineCap = 'round';
      pCtx.lineJoin = 'round';
      if (isStart) {
        pCtx.beginPath();
        pCtx.arc(px, py, prevRadius, 0, Math.PI * 2);
        pCtx.fill();
      } else {
        pCtx.beginPath();
        pCtx.moveTo(brushStrokeRef.current.lastPrevX, brushStrokeRef.current.lastPrevY);
        pCtx.lineTo(px, py);
        pCtx.stroke();
      }
      pCtx.restore();
      brushStrokeRef.current.lastPrevX = px;
      brushStrokeRef.current.lastPrevY = py;
    }

    brushStrokeRef.current.lastX = mx;
    brushStrokeRef.current.lastY = my;
  };

  const handleCanvasPointerDown = (e) => {
    if (e.button !== 0 || !renderedCanvas) return;

    // Click-to-select stickers directly on canvas when in "Gộp với tem" mode
    if (manualEditTool === MANUAL_EDIT_TOOLS.MERGE_STICKER) {
      e.stopPropagation();
      e.preventDefault();
      const pt = clientPointToSheetMm(e.clientX, e.clientY);
      if (pt && Array.isArray(contoursMm) && contoursMm.length > 0) {
        const hit = hitTestStickerAtMm(contoursMm, pt.xMm, pt.yMm, 2.5);
        if (hit) {
          const targetId = hit.compIdx;
          setSelectedStickerIndices((prev) =>
            prev.includes(targetId) ? prev.filter((id) => id !== targetId) : [...prev, targetId]
          );
        }
      }
      return;
    }

    // Illustrator-style Direct Bezier Path Editing, Span Replacement, Boolean Region & Vector Curve Split
    if (isVectorPathToolActive) {
      e.stopPropagation();
      e.preventDefault();
      const pt = clientPointToSheetMm(e.clientX, e.clientY);
      if (!pt || !Array.isArray(contoursMm) || contoursMm.length === 0) return;

      // Tool A: Direct Bezier Node & Handle Editor (`Sửa đường bế`)
      if (manualEditTool === MANUAL_EDIT_TOOLS.EDIT_BEZIER) {
        if (bezierDraft?.nodes?.length >= 3) {
          const hitRadMm = Math.max(0.75, 2.2 / Math.max(0.5, zoom));
          const hit = hitTestBezierEditorMm(
            bezierDraft.nodes,
            pt.xMm,
            pt.yMm,
            hitRadMm,
            bezierDraft.selectedAnchorIdx
          );
          if (hit?.kind === 'handle') {
            vectorDragRef.current = {
              active: true,
              kind: 'bezier_handle',
              anchorIdx: hit.nodeIdx,
              which: hit.which,
            };
            e.currentTarget.setPointerCapture?.(e.pointerId);
            return;
          }
          if (hit?.kind === 'anchor') {
            if (e.altKey) {
              setBezierDraft((prev) =>
                prev
                  ? {
                      ...prev,
                      selectedAnchorIdx: hit.nodeIdx,
                      nodes: toggleBezierAnchorTypeMm(prev.nodes, hit.nodeIdx),
                    }
                  : prev
              );
              return;
            }
            setBezierDraft((prev) => (prev ? { ...prev, selectedAnchorIdx: hit.nodeIdx } : prev));
            vectorDragRef.current = {
              active: true,
              kind: 'bezier_anchor',
              anchorIdx: hit.nodeIdx,
            };
            e.currentTarget.setPointerCapture?.(e.pointerId);
            return;
          }
          if (hit?.kind === 'segment') {
            const nextNodes = addBezierAnchorAtSegmentMm(bezierDraft.nodes, hit.segIdx, hit.t);
            const newIdx = hit.segIdx + 1;
            setBezierDraft((prev) =>
              prev ? { ...prev, nodes: nextNodes, selectedAnchorIdx: newIdx } : prev
            );
            vectorDragRef.current = {
              active: true,
              kind: 'bezier_anchor',
              anchorIdx: newIdx,
            };
            e.currentTarget.setPointerCapture?.(e.pointerId);
            return;
          }
        }
        // Pick sticker to edit
        const stickerHit = hitTestStickerAtMm(contoursMm, pt.xMm, pt.yMm, 3.0);
        if (stickerHit) {
          const targetPoly = contoursMm[stickerHit.index];
          const compIdx = stickerHit.compIdx;
          setSelectedStickerIdx(compIdx);
          setBezierDraft({
            compIdx,
            nodes: contourToBezierNodesMm(targetPoly),
            selectedAnchorIdx: 0,
            baseContour: targetPoly,
          });
        }
        return;
      }

      // Tool B: Priority Span Replacer (`Thay đoạn viền`)
      if (manualEditTool === MANUAL_EDIT_TOOLS.REPLACE_SPAN) {
        let activeCompIdx = spanReplaceDraft?.compIdx ?? selectedStickerIdx;
        let targetPoly =
          activeCompIdx !== null
            ? contoursMm.find((p, idx) => (p.compIdx ?? idx) === activeCompIdx)
            : null;
        if (!targetPoly) {
          const hit = hitTestStickerAtMm(contoursMm, pt.xMm, pt.yMm, 3.5);
          if (hit) {
            targetPoly = contoursMm[hit.index];
            activeCompIdx = hit.compIdx;
            setSelectedStickerIdx(activeCompIdx);
          } else {
            targetPoly = contoursMm[0];
            activeCompIdx = targetPoly.compIdx ?? 0;
            setSelectedStickerIdx(activeCompIdx);
          }
        }
        const nodes = contourToBezierNodesMm(targetPoly);
        const snapped = projectPointOntoBezierNodesMm(nodes, pt.xMm, pt.yMm);
        const snapPt = snapped ? [snapped.x, snapped.y] : [pt.xMm, pt.yMm];

        if (!spanReplaceDraft || spanReplaceDraft.compIdx !== activeCompIdx || !spanReplaceDraft.pointAMm) {
          setSpanReplaceDraft({
            compIdx: activeCompIdx,
            pointAMm: snapPt,
            pointBMm: null,
            preferLongArc: false,
            drawnCurveMm: [],
            previewContour: null,
          });
          return;
        }
        if (!spanReplaceDraft.pointBMm) {
          setSpanReplaceDraft((prev) => ({
            ...prev,
            pointBMm: snapPt,
            drawnCurveMm: [],
            previewContour: null,
          }));
          return;
        }
        // Both A and B already picked -> drag draws the replacement curve!
        vectorDragRef.current = {
          active: true,
          kind: 'replace_span_draw',
          pointsMm: [[pt.xMm, pt.yMm]],
        };
        setSpanReplaceDraft((prev) => ({
          ...prev,
          drawnCurveMm: [[pt.xMm, pt.yMm]],
          previewContour: null,
        }));
        e.currentTarget.setPointerCapture?.(e.pointerId);
        return;
      }

      // Tool C: Boolean Add / Subtract Region (`Thêm vùng bế` / `Bớt vùng bế`)
      if (
        manualEditTool === MANUAL_EDIT_TOOLS.ADD_REGION ||
        manualEditTool === MANUAL_EDIT_TOOLS.SUBTRACT_REGION
      ) {
        const mode = manualEditTool === MANUAL_EDIT_TOOLS.SUBTRACT_REGION ? 'subtract' : 'add';
        vectorDragRef.current = {
          active: true,
          kind: 'region_bool',
          mode,
          pointsMm: [[pt.xMm, pt.yMm]],
        };
        setRegionBoolDraft({
          mode,
          compIdx: selectedStickerIdx,
          pointsMm: [[pt.xMm, pt.yMm]],
          previewContours: null,
          errorReason: null,
        });
        e.currentTarget.setPointerCapture?.(e.pointerId);
        return;
      }

      // Tool D: Vector Line / Curve Split (`Chia tem theo đường vẽ`)
      if (manualEditTool === MANUAL_EDIT_TOOLS.VECTOR_SPLIT) {
        vectorDragRef.current = {
          active: true,
          kind: 'vector_split',
          pointsMm: [[pt.xMm, pt.yMm]],
        };
        setVectorSplitDraft({
          pointsMm: [[pt.xMm, pt.yMm]],
          result: null,
        });
        e.currentTarget.setPointerCapture?.(e.pointerId);
        return;
      }
    }

    if (!isBrushToolActive) return;
    e.stopPropagation();
    e.preventDefault();
    pushEditUndoSnapshot();
    ensureManualMaskCanvas();
    brushStrokeRef.current.active = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    paintBrushAtClientPoint(e.clientX, e.clientY, true);
  };

  const handleCanvasPointerMove = (e) => {
    if (vectorDragRef.current.active && isVectorPathToolActive) {
      e.stopPropagation();
      const pt = clientPointToSheetMm(e.clientX, e.clientY);
      if (!pt) return;
      const drag = vectorDragRef.current;

      if (drag.kind === 'bezier_anchor') {
        setBezierDraft((prev) =>
          prev
            ? {
                ...prev,
                nodes: moveBezierAnchorMm(prev.nodes, drag.anchorIdx, pt.xMm, pt.yMm),
              }
            : prev
        );
        return;
      }
      if (drag.kind === 'bezier_handle') {
        setBezierDraft((prev) =>
          prev
            ? {
                ...prev,
                nodes: moveBezierHandleMm(prev.nodes, drag.anchorIdx, drag.which, pt.xMm, pt.yMm, {
                  breakSymmetry: Boolean(e.altKey),
                }),
              }
            : prev
        );
        return;
      }
      if (
        drag.kind === 'replace_span_draw' ||
        drag.kind === 'region_bool' ||
        drag.kind === 'vector_split'
      ) {
        const pts = drag.pointsMm;
        const last = pts[pts.length - 1];
        if (e.shiftKey && drag.kind === 'vector_split' && pts.length >= 1) {
          // Hold Shift -> crisp straight vector cutting line from start point to current cursor!
          const linePts = [pts[0], [pt.xMm, pt.yMm]];
          drag.pointsMm = linePts;
          setVectorSplitDraft({ pointsMm: linePts, result: null });
          return;
        }
        if (!last || Math.hypot(pt.xMm - last[0], pt.yMm - last[1]) >= 0.18) {
          pts.push([pt.xMm, pt.yMm]);
          if (drag.kind === 'replace_span_draw') {
            setSpanReplaceDraft((prev) => (prev ? { ...prev, drawnCurveMm: [...pts] } : prev));
          } else if (drag.kind === 'region_bool') {
            setRegionBoolDraft((prev) => (prev ? { ...prev, pointsMm: [...pts] } : prev));
          } else if (drag.kind === 'vector_split') {
            setVectorSplitDraft({ pointsMm: [...pts], result: null });
          }
        }
      }
      return;
    }

    if (!brushStrokeRef.current.active || !isBrushToolActive) return;
    e.stopPropagation();
    paintBrushAtClientPoint(e.clientX, e.clientY, false);
  };

  const handleCanvasPointerUp = (e) => {
    if (vectorDragRef.current.active) {
      e.stopPropagation();
      const drag = vectorDragRef.current;
      vectorDragRef.current = { active: false, kind: null, anchorIdx: -1, pointsMm: [] };
      e.currentTarget.releasePointerCapture?.(e.pointerId);

      if (drag.kind === 'replace_span_draw' && drag.pointsMm.length >= 2) {
        setSpanReplaceDraft((prev) => {
          if (!prev || !prev.pointAMm || !prev.pointBMm) return prev;
          const targetPoly = contoursMm.find((p, idx) => (p.compIdx ?? idx) === prev.compIdx);
          if (!targetPoly) return prev;
          const preview = replaceContourSpanWithCurveMm(
            targetPoly,
            prev.pointAMm,
            prev.pointBMm,
            drag.pointsMm,
            { preferLongerSpan: Boolean(prev.preferLongArc), smoothTangentJoin: true }
          );
          return { ...prev, drawnCurveMm: [...drag.pointsMm], previewContour: preview };
        });
      } else if (drag.kind === 'region_bool' && drag.pointsMm.length >= 3) {
        const targetIdx =
          selectedStickerIdx !== null
            ? contoursMm.findIndex((p, idx) => (p.compIdx ?? idx) === selectedStickerIdx)
            : null;
        const boolRes = applyBooleanRegionToContoursMm(contoursMm, drag.pointsMm, {
          mode: drag.mode,
          targetStickerIdx: targetIdx !== null && targetIdx >= 0 ? targetIdx : null,
          bleedOffsetMm: showBleedContour ? bleedOffsetMm : 0,
          totalWidthMm: sizeMm.w,
          totalHeightMm: sizeMm.h,
          minPieceAreaMm2: Math.max(1.0, minAreaMm2 * 0.25),
        });
        setRegionBoolDraft((prev) =>
          prev
            ? {
                ...prev,
                pointsMm: [...drag.pointsMm],
                previewContours: boolRes.ok ? boolRes.contours : null,
                modifiedIndices: boolRes.modifiedIndices || [],
                errorReason: boolRes.ok ? null : boolRes.reason,
              }
            : prev
        );
      } else if (drag.kind === 'vector_split' && drag.pointsMm.length >= 2) {
        const splitRes = splitContoursByVectorCurveMm(contoursMm, drag.pointsMm, {
          minPieceAreaMm2: Math.max(2.5, minAreaMm2 * 0.4),
          bleedOffsetMm: showBleedContour ? bleedOffsetMm : 0,
          totalWidthMm: sizeMm.w,
          totalHeightMm: sizeMm.h,
        });
        setVectorSplitDraft({
          pointsMm: [...drag.pointsMm],
          result: splitRes,
        });
      }
      return;
    }

    if (!brushStrokeRef.current.active) return;
    e.stopPropagation();
    brushStrokeRef.current.active = false;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    if (manualEditTool === MANUAL_EDIT_TOOLS.SPLIT_STICKER && activeSplitStrokeRef.current) {
      const stroke = activeSplitStrokeRef.current;
      activeSplitStrokeRef.current = null;
      if (stroke.pointsMm.length >= 2) {
        setSplitStrokesMm((prev) => [...prev, stroke]);
      }
    }
    setBrushStrokeCount((c) => c + 1);
    setManualMaskRevision((r) => r + 1);
  };

  const handleUndoBrushStroke = () => {
    handleUndoLastEdit();
  };

  const handleMouseDown = (e) => {
    if (isBrushToolActive || isVectorPathToolActive || manualEditTool === MANUAL_EDIT_TOOLS.MERGE_STICKER) return;
    if (e.button !== 0 || !viewportRef.current) return;
    panStateRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: viewportRef.current.scrollLeft,
      scrollTop: viewportRef.current.scrollTop,
    };
    setIsPanning(true);
  };

  const handleMouseMove = (e) => {
    if (!panStateRef.current.active || !viewportRef.current) return;
    viewportRef.current.scrollLeft = panStateRef.current.scrollLeft - (e.clientX - panStateRef.current.startX);
    viewportRef.current.scrollTop = panStateRef.current.scrollTop - (e.clientY - panStateRef.current.startY);
  };

  const stopPanning = () => {
    if (panStateRef.current.active) {
      panStateRef.current.active = false;
      setIsPanning(false);
    }
  };

  const resolvedSpotConfig = useMemo(() => {
    if (cutSpotPreset === 'CUSTOM') {
      return {
        spotName: (customSpotName || 'CutContour').trim() || 'CutContour',
        cmyk: [0, 1, 0, 0],
        svgHex: '#EC008C',
      };
    }
    return (
      CUT_SPOT_COLOR_PRESETS.find((p) => p.id === cutSpotPreset) || {
        spotName: 'CutContour',
        cmyk: [0, 1, 0, 0],
        svgHex: '#EC008C',
      }
    );
  }, [cutSpotPreset, customSpotName]);

  const sheetClearanceAudit = useMemo(() => {
    if (subMode !== 'contour' || !renderedCanvas || contoursMm.length <= 1) return null;
    return auditSheetCutAndBleedClearanceMm(contoursMm, {
      bleedOffsetMm: showBleedContour ? bleedOffsetMm : 0,
      minBleedGapMm: 0.2,
      sheetWidthMm: sizeMm.w,
      sheetHeightMm: sizeMm.h,
    });
  }, [subMode, renderedCanvas, contoursMm, showBleedContour, bleedOffsetMm, sizeMm.w, sizeMm.h]);

  const handleSpreadSheetWithBleedClearance = () => {
    if (!renderedCanvas || contoursMm.length <= 1) return;
    const effBleed = showBleedContour && bleedOffsetMm > 0 ? bleedOffsetMm : 2.0;
    pushEditUndoSnapshot({ includeSheetSnap: true });
    const spread = spreadStickersWithBleedClearance(
      renderedCanvas,
      effectiveTransparentArtworkCanvas || transparentArtworkCanvas,
      sizeMm,
      contoursMm,
      {
        bleedOffsetMm: effBleed,
        minBleedGapMm: 0.6,
        sheetMarginMm: effBleed + 1.5,
      }
    );
    if (spread?.canvas && spread?.sizeMm && Array.isArray(spread?.contoursMm)) {
      // Only carry over stickers that ACTUALLY had user-edited custom Bezier CUT paths before spreading;
      // let untouched stickers trace 1:1 directly from `spread.canvas` so artwork & contours never drift out of frame!
      const prevCustomKeys = Object.keys(approvedCustomCuts || {});
      const nextApproved = {};
      if (prevCustomKeys.length > 0) {
        spread.contoursMm.forEach((poly, idx) => {
          const key = poly.compIdx !== undefined ? poly.compIdx : idx;
          if (approvedCustomCuts[key]) {
            const ser = serializeApprovedCustomCut(poly);
            if (ser) nextApproved[key] = ser;
          }
        });
      }
      manualMaskCanvasRef.current = null;
      setBrushStrokeCount(0);
      setSplitStrokesMm([]);
      setMergedGroups([]);
      setApprovedCustomCuts(nextApproved);
      setSizeDraft({ w: null, h: null });
      setSizeMm(spread.sizeMm);
      setRenderedCanvas(spread.canvas);
    }
  };

  const prepressQaReport = useMemo(() => {
    if (subMode !== 'contour' || !renderedCanvas || contoursMm.length === 0) return null;
    return runPrepressQaInspection({
      contoursMm,
      targetOffsetMm: offsetMm,
      targetBleedMm: showBleedContour ? bleedOffsetMm : 0,
      sheetWidthMm: sizeMm.w,
      sheetHeightMm: sizeMm.h,
      dpiReport,
      checkBleedOverlap: inputMode !== 'multi',
    });
  }, [subMode, renderedCanvas, contoursMm, offsetMm, showBleedContour, bleedOffsetMm, sizeMm.w, sizeMm.h, dpiReport, inputMode]);

  const originalVector = sourceType==='pdf' && contourProvenance.provenance===CONTOUR_PROVENANCE.VECTOR_ORIGINAL &&
    !['PAGE_RECT_TRIM','PDF_TRIMBOX'].includes(contourProvenance.selectionMode) && !manualMaskRevision && !Object.keys(perStickerOverrides).length;
  const bleedFeature = contourFeature({
    original:originalVector,
    fill:subMode==='bleed'||(showBleedContour&&bleedOffsetMm>0&&contourBleedFillMode!=='off'),
    individual:subMode==='contour'&&contoursMm.length>1&&(contourBleedFillMode==='edge_regions'||
      (contourBleedFillMode==='per_sticker'&&Object.values(perStickerBleedColors).some(Boolean))),
  });
  const triggerBlobDownload = async (bytesOrBlob, mimeType, fileName) => {
    const blob = bytesOrBlob instanceof Blob ? bytesOrBlob : new Blob([bytesOrBlob], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    const cutOnly=/^Cut_|^FileBe_/.test(fileName);
    await saveAnchor(a,cutOnly?contourFeature({original:originalVector,vector:/[.](svg|dxf)$/i.test(fileName),thru:/perfcut|thru/i.test(resolvedSpotConfig.spotName)}):bleedFeature);
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleExportStandalonePrintOrCut = async (kind) => {
    if (!renderedCanvas || contoursMm.length === 0 || isTracing) return;
    setLoading(true);
    setError('');
    try {
      const baseExportCanvas = printArtworkCanvas || renderedCanvas;
      const baseExportTransparent = effectiveTransparentArtworkCanvas || transparentArtworkCanvas;
      const applyBleedFill = showBleedContour && bleedOffsetMm > 0 && contourBleedFillMode !== 'off';
      const base = (sourceFile?.name || 'stickers').replace(/\.(pdf|png|jpg|jpeg|webp|ai)$/i, '');
      const commonOpts = {
        applyBleedFill,
        mode: contourBleedFillMode,
        solidColorHex: contourBleedColorHex,
        perStickerColors: resolvedPerStickerColors,
        bleedOffsetMm: showBleedContour ? bleedOffsetMm : 0,
        includeRegistrationMarks: includeRegMarksOnExport,
        spotColorName: resolvedSpotConfig.spotName,
        spotCmykFallback: resolvedSpotConfig.cmyk,
        strokeHex: resolvedSpotConfig.svgHex,
      };
      if (kind === 'PRINT_PDF') {
        const res = await exportStandalonePrintPdf(baseExportCanvas, baseExportTransparent, sizeMm, contoursMm, commonOpts);
        await triggerBlobDownload(res.bytes, 'application/pdf', `FileIn_${base}.pdf`);
      } else if (kind === 'CUT_AI') {
        const res = await exportStandaloneCutPdf(baseExportCanvas, baseExportTransparent, sizeMm, contoursMm, commonOpts);
        await triggerBlobDownload(res.bytes, 'application/pdf', `FileBe_${resolvedSpotConfig.spotName}_${base}.ai`);
      } else if (kind === 'CUT_PDF') {
        const res = await exportStandaloneCutPdf(baseExportCanvas, baseExportTransparent, sizeMm, contoursMm, commonOpts);
        await triggerBlobDownload(res.bytes, 'application/pdf', `Cut_${resolvedSpotConfig.spotName}_${base}.pdf`);
      } else if (kind === 'CUT_SVG') {
        const res = exportStandaloneCutSvg(baseExportCanvas, baseExportTransparent, sizeMm, contoursMm, commonOpts);
        await triggerBlobDownload(res.bytes, 'image/svg+xml', `Cut_${resolvedSpotConfig.spotName}_${base}.svg`);
      } else if (kind === 'CUT_DXF') {
        const res = exportStandaloneCutDxf(baseExportCanvas, baseExportTransparent, sizeMm, contoursMm, commonOpts);
        await triggerBlobDownload(res.bytes, 'application/dxf', `Cut_${resolvedSpotConfig.spotName}_${base}.dxf`);
      }
    } catch (err) {
      setError(err?.message || 'Lỗi khi xuất file Print / Cut độc lập.');
    } finally {
      setLoading(false);
    }
  };

  const handleExportPdf = async () => {
    if (!renderedCanvas) return;
    setLoading(true);
    try {
      let bytes;
      if (subMode === 'contour') {
        const padExport = Math.max(5, Math.max(0, offsetMm) + (showBleedContour ? Math.max(0, bleedOffsetMm) : 0) + 3);
        const baseExportCanvas = printArtworkCanvas || renderedCanvas;
        const baseExportTransparent = effectiveTransparentArtworkCanvas || transparentArtworkCanvas;
        const applyBleedFill = showBleedContour && bleedOffsetMm > 0 && contourBleedFillMode !== 'off';
        const forceRasterSource = applyBleedFill || baseExportCanvas !== renderedCanvas;
        if (sourceType === 'image' || forceRasterSource) {
          // Full Prepress Combined PDF: padded overhanging bleed + OCG Layers + /Separation Spot Color + Overprint (/OP true)!
          const combined = await exportCombinedPrintAndCutPdf(
            baseExportCanvas,
            baseExportTransparent,
            sizeMm,
            contoursMm,
            {
              applyBleedFill,
              mode: contourBleedFillMode,
              solidColorHex: contourBleedColorHex,
              perStickerColors: resolvedPerStickerColors,
              bleedOffsetMm: showBleedContour ? bleedOffsetMm : 0,
              includeBleedGuide: false,
              includeRegistrationMarks: includeRegMarksOnExport,
              spotColorName: resolvedSpotConfig.spotName,
              spotCmykFallback: resolvedSpotConfig.cmyk,
            }
          );
          bytes = combined.bytes;
        } else {
          bytes = await exportContourTracedPdf(baseExportCanvas, sizeMm.w, sizeMm.h, contoursMm, padExport, {
            sourceType,
            sourceFile,
            activePdfPage,
            includeBleedContour: false,
          });
        }
      } else {
        bytes = await exportBleedExtendedPdf({
          sourceType,
          sourceFile,
          renderedCanvas,
          trimWmm: sizeMm.w,
          trimHmm: sizeMm.h,
          bleedEdges: {
            top: bleedEdges.top ? bleedAllMm : 0,
            bottom: bleedEdges.bottom ? bleedAllMm : 0,
            left: bleedEdges.left ? bleedAllMm : 0,
            right: bleedEdges.right ? bleedAllMm : 0,
          },
          fillMode,
          solidColorHex,
        });
      }
      const blob = new Blob([bytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const base = (sourceFile?.name || 'file').replace(/\.(pdf|png|jpg|jpeg|webp)$/i, '');
      a.download = subMode === 'contour' ? `CutContour_${base}.pdf` : `Bleed_${base}.pdf`;
      document.body.appendChild(a);
      await saveAnchor(a,bleedFeature);
      a.remove();
      URL.revokeObjectURL(url);
    } finally {
      setLoading(false);
    }
  };

  const handleExportTransparentPng = async () => {
    if (!renderedCanvas || isTracing) return;
    setLoading(true);
    setError('');
    try {
      const baseExportCanvas = printArtworkCanvas || renderedCanvas;
      const baseExportTransparent = effectiveTransparentArtworkCanvas || transparentArtworkCanvas;
      const applyBleedFill = subMode === 'contour' && showBleedContour && bleedOffsetMm > 0 && contourBleedFillMode !== 'off';
      const pngCanvas =
        subMode === 'contour' && contoursMm.length > 0
          ? buildTransparentBleedExportCanvas(
            baseExportCanvas,
            baseExportTransparent,
            sizeMm,
            contoursMm,
            {
              applyBleedFill,
              mode: contourBleedFillMode,
              solidColorHex: contourBleedColorHex,
              perStickerColors: resolvedPerStickerColors,
              bleedOffsetMm: showBleedContour ? bleedOffsetMm : 0,
            }
          )
          : baseExportTransparent || baseExportCanvas;
      const blob = await new Promise((resolve) => pngCanvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Không thể xuất ảnh PNG.');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const base = (sourceFile?.name || 'stickers').replace(/\.(pdf|png|jpg|jpeg|webp)$/i, '');
      a.download = `Bleed_${base}.png`;
      document.body.appendChild(a);
      await saveAnchor(a,bleedFeature);
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err?.message || 'Lỗi khi xuất PNG tràn nền.');
    } finally {
      setLoading(false);
    }
  };

  const handleSplitExport = async (sendToImpose = false, preferredLayout = 'nesting') => {
    if (!renderedCanvas || contoursMm.length === 0 || isTracing) return;
    setLoading(true);
    setError('');
    try {
      const padMm = showBleedContour ? Math.max(0.5, bleedOffsetMm) : 1.5;
      let bytes;
      let outName;
      const base = (sourceFile?.name || 'stickers').replace(/\.(pdf|png|jpg|jpeg|webp)$/i, '');

      const baseExportCanvas = printArtworkCanvas || renderedCanvas;
      const baseExportTransparent = effectiveTransparentArtworkCanvas || transparentArtworkCanvas;
      const applyBleedFill = showBleedContour && bleedOffsetMm > 0 && contourBleedFillMode !== 'off';
      const exportCanvas = applyBleedFill
        ? buildBleedFilledExportCanvas(baseExportCanvas, baseExportTransparent, sizeMm, contoursMm, {
          mode: contourBleedFillMode,
          solidColorHex: contourBleedColorHex,
          perStickerColors: resolvedPerStickerColors,
        })
        : baseExportCanvas;
      const forceRasterSource = applyBleedFill || baseExportCanvas !== renderedCanvas;

      if (inputMode === 'single' || contoursMm.length === 1) {
        bytes = await exportContourTracedPdf(exportCanvas, sizeMm.w, sizeMm.h, contoursMm, padMm + Math.max(1, offsetMm), {
          sourceType: forceRasterSource ? 'image' : sourceType,
          sourceFile,
          activePdfPage,
          includeBleedContour: showBleedContour && bleedOffsetMm > 0,
        });
        outName = `CutContour_${base}.pdf`;
      } else {
        bytes = await exportIsolatedSplitStickersPdf(baseExportCanvas, sizeMm.w, sizeMm.h, contoursMm, padMm, {
          applyBleedFill,
          mode: contourBleedFillMode,
          bleedOffsetMm: showBleedContour ? bleedOffsetMm : 0,
          solidColorHex: contourBleedColorHex,
          perStickerColors: resolvedPerStickerColors,
        });
        outName = `Tach_${contoursMm.length}Tem_${base}.pdf`;
      }

      if (sendToImpose && onSendSplitStickersToImpose) {
        const fileObj = new File([bytes], outName, { type: 'application/pdf' });
        onSendSplitStickersToImpose(Object.assign(fileObj,{billingFeature:{...bleedFeature,split:inputMode!=='single'&&contoursMm.length>1}}), preferredLayout);
        return;
      }

      const blob = new Blob([bytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = outName;
      document.body.appendChild(a);
      await saveAnchor(a, {...bleedFeature,split:inputMode !== 'single' && contoursMm.length > 1});
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error(err);
      setError(err?.message || 'Không thể xuất file PDF sản xuất.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-1 min-w-0 h-full overflow-hidden">
      {/* LEFT: CENTER DARK PASTEBOARD CANVAS */}
      <main className="flex-1 min-w-0 bg-[#52565E] flex flex-col justify-between overflow-hidden">
        <div className="w-full min-h-[40px] px-3 py-1 bg-[#F8FAFC] border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 text-xs font-mono flex-wrap">
            <span className="px-2 py-0.5 rounded bg-[#DDF5EC] text-[#064E3B] font-bold">
              {subMode === 'contour' ? `${contoursMm.length} tem nhận diện` : `Bleed +${bleedAllMm}mm`}
            </span>
            {subMode === 'contour' && renderedCanvas && (() => {
              const friendlyBadgeLabel =
                contourProvenance.provenance === CONTOUR_PROVENANCE.VECTOR_ORIGINAL
                  ? 'Vector gốc chuẩn'
                  : contourProvenance.provenance === CONTOUR_PROVENANCE.VECTOR_TRANSFORMED
                    ? `Vector đã chỉnh (${offsetMm > 0 ? '+' : ''}${offsetMm}mm)`
                    : contourProvenance.provenance === CONTOUR_PROVENANCE.VECTOR_IMPORT_REJECTED
                      ? 'Cần kiểm tra đường bế'
                      : 'Dò biên tự động';
              return (
                <span
                  title={
                    contourProvenance.fallbackReason
                      ? `${contourProvenance.badgeLabel} · ${contourProvenance.provenance} · ${contourProvenance.fallbackReason} · ${actualDpi} DPI`
                      : `${contourProvenance.badgeLabel} · ${contourProvenance.provenance}${contourProvenance.selectionMode ? ` (${contourProvenance.selectionMode})` : ''} · ${actualDpi} DPI`
                  }
                  className={`px-2 py-0.5 rounded font-bold text-[10px] border ${contourProvenance.badgeTone === 'emerald'
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                    : contourProvenance.badgeTone === 'sky'
                      ? 'bg-sky-50 border-sky-300 text-sky-800'
                      : contourProvenance.badgeTone === 'amber'
                        ? 'bg-amber-50 border-amber-300 text-amber-800'
                        : contourProvenance.badgeTone === 'rose'
                          ? 'bg-rose-50 border-rose-300 text-rose-800'
                          : 'bg-indigo-50 border-indigo-200 text-indigo-800'
                    }`}
                >
                  {friendlyBadgeLabel}
                </span>
              );
            })()}
            <span className="px-2 py-0.5 rounded bg-white border border-[#E2E8F0] text-[#17212F] font-semibold whitespace-nowrap">
              {Number(sizeMm.w).toFixed(1)} × {Number(sizeMm.h).toFixed(1)} mm
            </span>
            {sourceType === 'pdf' && totalPdfPages > 1 && (
              <div className="flex items-center gap-1.5 bg-white border border-[#E2E8F0] rounded px-1.5 py-0.5">
                <button
                  disabled={activePdfPage <= 1 || loading}
                  onClick={() => pdfBytesRef.current && renderPdfPageAt(pdfBytesRef.current, activePdfPage - 1)}
                  className="px-1 hover:text-[#087F5B] disabled:opacity-30 cursor-pointer font-bold"
                >
                  ‹
                </button>
                <span className="text-[11px] font-bold text-[#17212F]">
                  Trang {activePdfPage}/{totalPdfPages}
                </span>
                <button
                  disabled={activePdfPage >= totalPdfPages || loading}
                  onClick={() => pdfBytesRef.current && renderPdfPageAt(pdfBytesRef.current, activePdfPage + 1)}
                  className="px-1 hover:text-[#087F5B] disabled:opacity-30 cursor-pointer font-bold"
                >
                  ›
                </button>
                {(() => {
                  const st = getEffectivePageStage(pageStates[activePdfPage], currentBleedSig);
                  const meta = PAGE_STAGE_META[st] || PAGE_STAGE_META[PAGE_STAGE.PDF_LOADED];
                  const cls =
                    meta.tone === 'emerald'
                      ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                      : meta.tone === 'amber'
                        ? 'bg-amber-100 text-amber-800 border-amber-300'
                        : meta.tone === 'sky'
                          ? 'bg-sky-100 text-sky-800 border-sky-300'
                          : meta.tone === 'rose'
                            ? 'bg-rose-100 text-rose-800 border-rose-300'
                            : 'bg-slate-100 text-slate-600 border-slate-300';
                  return (
                    <span className={`px-1.5 py-0.2 rounded border text-[10px] font-bold ${cls}`}>
                      {meta.label}
                    </span>
                  );
                })()}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <div className="flex items-center gap-1 bg-white border border-[#E2E8F0] rounded-md px-1.5 py-0.5 text-xs font-mono text-[#64748B]">
              <button onClick={() => setZoom(1.0)} className="px-1.5 hover:text-[#087F5B] font-sans font-semibold cursor-pointer">
                Vừa khung
              </button>
              <button onClick={() => setZoom(2.0)} className="px-1.5 hover:text-[#087F5B] text-[11px] cursor-pointer">
                200%
              </button>
              <button onClick={() => setZoom(4.0)} className="px-1.5 hover:text-[#087F5B] text-[11px] cursor-pointer">
                400%
              </button>
              <button
                onClick={() => setZoom((z) => Math.max(0.35, Math.round((z - (z >= 2.0 ? 0.35 : 0.2)) * 100) / 100))}
                className="px-1.5 hover:text-[#17212F] cursor-pointer"
              >
                −
              </button>
              <span className="min-w-[44px] text-center font-bold text-[#087F5B]">{Math.round(zoom * 100)}%</span>
              <button
                onClick={() => setZoom((z) => Math.min(10.0, Math.round((z + (z >= 2.0 ? 0.35 : 0.2)) * 100) / 100))}
                className="px-1.5 hover:text-[#17212F] cursor-pointer"
              >
                +
              </button>
            </div>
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
                title="Mở lại bảng thông số Bù Xén"
                className="h-7 px-2.5 rounded-md bg-white hover:bg-[#DDF5EC] border border-[#087F5B]/40 text-[#064E3B] text-[11px] font-semibold flex items-center gap-1 cursor-pointer shadow-2xs transition-colors"
              >
                <PkIcon name="chevronsLeft" className="w-3.5 h-3.5 text-[#087F5B]" />
                <span>Thông số</span>
              </button>
            )}
          </div>
        </div>

        <div
          ref={viewportRef}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={stopPanning}
          onMouseLeave={stopPanning}
          title="Cuộn chuột để Zoom (tối đa 1000%) · Kéo chuột trái để di chuyển"
          className={`relative flex-1 w-full flex overflow-auto p-6 select-none bg-[#52565E] ${isPanning ? 'cursor-grabbing' : 'cursor-grab'
            }`}
        >
          {(loading || isTracing) && (() => {
            const progressTitle = batchProgress
              ? batchProgress.stageText || 'Đang tạo bù xén an toàn'
              : loading
                ? loadPct < 45
                  ? 'Đang đọc file & tách nền'
                  : loadPct < 80
                    ? 'Đang dò đường bế vector'
                    : 'Đang tạo bù xén an toàn'
                : 'Đang dò đường bế vector';
            const progressSubtitle = batchProgress
              ? `Đang xử lý trang ${batchProgress.current}/${batchProgress.total} – vui lòng chờ giây lát.`
              : loading
                ? loadStage || 'Hệ thống đang chuẩn bị dữ liệu in sắc nét 300 DPI – vui lòng chờ giây lát.'
                : 'Đang tạo bù xén an toàn và tối ưu đường cắt theo hình gốc.';
            const progressPercent = batchProgress
              ? Math.round((batchProgress.current / Math.max(1, batchProgress.total)) * 100)
              : loading
                ? Math.max(12, loadPct)
                : 68;
            return (
              <OptimizationProgressCard
                visible
                floating
                title={progressTitle}
                subtitle={progressSubtitle}
                percent={progressPercent}
                onCancel={
                  batchProgress
                    ? () => {
                      batchCancelRef.current = true;
                    }
                    : isTracing
                      ? () => {
                        traceSeqRef.current += 1;
                        setIsTracing(false);
                      }
                      : null
                }
              />
            );
          })()}
          <div className="m-auto shrink-0">
            <canvas
              ref={previewCanvasRef}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              onPointerCancel={handleCanvasPointerUp}
              className={`block ${previewBackdrop === 'white' || subMode !== 'contour' ? 'bg-white' : ''} ${isBrushToolActive || isVectorPathToolActive
                ? 'cursor-crosshair touch-none'
                : manualEditTool === MANUAL_EDIT_TOOLS.MERGE_STICKER
                  ? 'cursor-pointer'
                  : ''
                }`}
              style={{
                boxShadow: '0 14px 36px rgba(0,0,0,0.4)',
                ...(previewBackdrop === 'checker' && subMode === 'contour'
                  ? {
                    backgroundColor: '#ffffff',
                    backgroundImage:
                      'conic-gradient(#e2e8f0 90deg, #ffffff 90deg 180deg, #e2e8f0 180deg 270deg, #ffffff 270deg)',
                    backgroundSize: '16px 16px',
                  }
                  : {}),
              }}
            />
          </div>
        </div>
        <div className="h-8 px-3 bg-white border-t border-[#E2E8F0] flex items-center justify-between gap-4 text-[11px] text-[#64748B] shrink-0">
          <div className="flex items-center gap-4">
            {subMode === 'contour' ? (
              <>
                <span className="flex items-center gap-1.5">
                  <span className="w-3.5 border-t-2 border-pink-600 inline-block" /> CutContour (Magenta)
                </span>
                {showBleedContour && bleedOffsetMm > 0 && (
                  <span className="flex items-center gap-1.5">
                    <span className="w-3.5 border-t-2 border-dashed border-sky-600 inline-block" /> BleedContour (Cyan)
                  </span>
                )}
                <span className="font-mono text-[#475569]">· {actualDpi} DPI</span>
                {isTracing && <span className="text-[#087F5B] font-semibold animate-pulse">Đang dò lại...</span>}
              </>
            ) : (
              <>
                <span className="flex items-center gap-1.5">
                  <span className="w-3.5 border-t border-blue-700 inline-block" /> Khung thành phẩm (Trim)
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-3.5 border-t border-dashed border-[#DC4545] inline-block" /> Khung tràn lề (Bleed)
                </span>
              </>
            )}
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {subMode === 'contour' && renderedCanvas && (
              <>
                {[
                  { key: 'artwork', label: 'Ảnh gốc' },
                  { key: 'alphaMask', label: 'Bóng đen (AI)' },
                  { key: 'bleed', label: 'Tràn lề (Bleed)' },
                  { key: 'cutLine', label: 'Đường bế (Cut)' },
                  { key: 'regMarks', label: 'Boong' },
                  { key: 'dieCutSim', label: '✂️ Sau cắt' },
                ].map((lyr) => {
                  const active = Boolean(previewLayers[lyr.key]);
                  return (
                    <button
                      key={lyr.key}
                      type="button"
                      onClick={() =>
                        setPreviewLayers((prev) => {
                          if (lyr.key === 'alphaMask') {
                            return { ...prev, alphaMask: !prev.alphaMask, dieCutSim: false };
                          }
                          if (lyr.key === 'dieCutSim') {
                            return { ...prev, dieCutSim: !prev.dieCutSim, alphaMask: false };
                          }
                          return { ...prev, [lyr.key]: !prev[lyr.key], alphaMask: false, dieCutSim: false };
                        })
                      }
                      className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold cursor-pointer transition-colors ${active
                        ? 'bg-[#0F172A] border-[#0F172A] text-white'
                        : 'bg-white border-[#CBD5E1] text-[#64748B] hover:bg-[#F8FAFC]'
                        }`}
                    >
                      {lyr.label}
                    </button>
                  );
                })}
              </>
            )}
            {subMode === 'contour' && (
              <button
                type="button"
                onClick={() => setPreviewBackdrop((prev) => (prev === 'checker' ? 'white' : 'checker'))}
                className={`px-2 py-0.5 rounded border text-[10.5px] font-semibold cursor-pointer transition-colors ${previewBackdrop === 'checker'
                  ? 'bg-[#DDF5EC] border-[#087F5B] text-[#064E3B]'
                  : 'bg-[#F8FAFC] border-[#CBD5E1] text-[#475569] hover:bg-[#F1F5F9]'
                  }`}
                title="Đổi nền Caro trong suốt / nền giấy trắng để kiểm tra lộ viền trắng"
              >
                {previewBackdrop === 'checker' ? '🏁 Nền Caro' : '⬜ Nền Trắng'}
              </button>
            )}
          </div>
        </div>
      </main>

      {/* MIDDLE-RIGHT: PENPOT-REFINED SETTINGS & STICKY EXPORT PANEL (CSS-hidden on collapse to preserve scroll & state) */}
      <aside
        className={`${settingsCollapsed || isFocusMode
          ? 'hidden'
          : 'w-[288px] xl:w-[320px] flex'
          } pk-panel-transition bg-white border-l border-[#E2E8F0] flex-col h-full shrink-0 overflow-hidden`}
      >
        {/* Sticky Inspector Header */}
        <div className="px-3.5 py-2.5 bg-[#F8FAFC] border-b border-[#E2E8F0] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-6 h-6 rounded-md bg-[#DDF5EC] text-[#087F5B] flex items-center justify-center shrink-0">
              <PkIcon name="blade" className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0">
              <div className="text-[11.5px] font-extrabold text-[#17212F] tracking-wide truncate">
                BÙ XÉN &amp; ĐƯỜNG BẾ
              </div>
              <div className="text-[10px] font-mono text-[#64748B] truncate">
                {sourceFile ? `${(sourceFile.size / (1024 * 1024)).toFixed(2)} MB` : `${sizeMm.w}×${sizeMm.h} mm`}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={handleExportPdf}
              disabled={!renderedCanvas || loading}
              title="Lưu / Xuất nhanh PDF"
              className="w-7 h-7 rounded-md hover:bg-[#DDF5EC] text-[#64748B] hover:text-[#087F5B] disabled:opacity-30 flex items-center justify-center cursor-pointer transition-colors"
            >
              <PkIcon name="save" className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                if (handleUndoLastEdit()) return;
                const isValidVecPdf = sourceType === 'pdf' && vectorImportResult?.status === 'OK';
                const isTransImg = sourceType === 'image' && renderedCanvas && detectTransparentArtworkCanvas(renderedCanvas);
                setOffsetMm(isValidVecPdf || isTransImg ? 0 : 0.5);
                setShapeMode('auto');
                setPerStickerOverrides({});
                setForceRasterFallback(false);
                setConfirmedClipper2Union(false);
                setBleedOffsetMm(1.5);
                setCornerAngleDeg(130);
                setSmoothLevel(1);
                setSimplifyMm(0.18);
                setMergeGapMm(0.35);
                setCornerRadiusMm(0);
                setManualEditTool(MANUAL_EDIT_TOOLS.NONE);
                manualMaskCanvasRef.current = null;
                brushUndoStackRef.current = [];
                editHistoryRef.current = [];
                setUndoDepth(0);
                setBrushStrokeCount(0);
                setSplitStrokesMm([]);
                setMergedGroups([]);
                setSelectedStickerIndices([]);
                setManualMaskRevision((r) => r + 1);
                setBleedCompleted(false);
                setSettingsOpen(true);
              }}
              title={
                undoDepth > 0
                  ? `Quay lại bước vừa sửa (${undoDepth} bước · Ctrl+Z)`
                  : 'Khôi phục thông số mặc định'
              }
              className={`h-7 px-1.5 rounded-md flex items-center justify-center gap-1 cursor-pointer transition-colors ${undoDepth > 0
                ? 'bg-amber-50 border border-amber-300 text-amber-800 hover:bg-amber-100 font-bold text-[10px]'
                : 'hover:bg-amber-50 text-[#64748B] hover:text-amber-600 w-7'
                }`}
            >
              <PkIcon name="undo" className="w-3.5 h-3.5 shrink-0" />
              {undoDepth > 0 && <span>{undoDepth}</span>}
            </button>
            {typeof onToggleSettings === 'function' && (
              <button
                type="button"
                onClick={onToggleSettings}
                title="Thu gọn bảng thông số (»)"
                className="w-7 h-7 rounded-md bg-white hover:bg-[#DDF5EC] border border-[#E2E8F0] hover:border-[#087F5B]/40 text-[#64748B] hover:text-[#087F5B] flex items-center justify-center cursor-pointer transition-colors"
              >
                <PkIcon name="chevronsRight" className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Inspector Body */}
        <div className="flex-1 overflow-y-auto p-3.5 flex flex-col gap-3">
          {/* Row 1: Segmented Input Mode (PDF/PNG đã có biên vs Tách nhiều tem) */}
          <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#F1F5F9] border border-[#E2E8F0]">
            <button
              type="button"
              onClick={() => {
                setInputMode('single');
                setMergeGapMm(2.5);
                setBleedCompleted(false);
              }}
              title="Dùng cho file PDF đã chừa sẵn tràn lề (TrimBox + Bleed 2–3 mm) hoặc PNG 1 tem đã tách nền rõ. Giữ nguyên tràn lề gốc, không bù đúp."
              className={`py-1.5 px-2 rounded-md text-[11px] font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${inputMode === 'single'
                ? 'bg-white border border-[#087F5B]/40 text-[#064E3B] shadow-2xs'
                : 'border border-transparent text-[#64748B] hover:text-[#17212F]'
                }`}
            >
              <PkIcon name="file" className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Có biên sẵn</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setInputMode('multi');
                setAutoSplitTouching(true);
                setMergeGapMm(0.35);
                setBleedCompleted(false);
              }}
              title="Dùng khi 1 trang chứa nhiều tem cần tách riêng từng tem để tạo đường bế và bù xén."
              className={`py-1.5 px-2 rounded-md text-[11px] font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${inputMode === 'multi'
                ? 'bg-white border border-[#087F5B]/40 text-[#064E3B] shadow-2xs'
                : 'border border-transparent text-[#64748B] hover:text-[#17212F]'
                }`}
            >
              <PkIcon name="layers" className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Tách nhiều tem</span>
            </button>
          </div>

          {sourceType === 'pdf' && inputMode === 'single' && contourProvenance.selectionMode === 'SINGLE_MODE_NO_BOUNDARY' && (
            <div className="rounded-xl bg-amber-50 border border-amber-300 px-2.5 py-2 text-[10px] text-amber-950 flex flex-col gap-1.5">
              <div className="leading-snug">
                <span className="font-bold">⚠️ File PDF này chưa có biên sẵn</span> (không có <span className="font-mono">TrimBox/Bleed</span> và không có layer <span className="font-mono">CutContour</span>).
                {contourProvenance.fallbackReason ? ` ${contourProvenance.fallbackReason}` : ''}
              </div>
              <button
                type="button"
                onClick={() => {
                  setSubMode('contour');
                  setShapeMode('rect');
                  setInputMode('single');
                  setOffsetMm(0);
                  setBleedCompleted(false);
                }}
                className="w-full py-1.5 px-2 rounded-lg bg-[#087F5B] hover:bg-[#064E3B] text-white text-[11px] font-bold cursor-pointer"
              >
                🔲 Dùng khổ trang {Number(sizeMm.w).toFixed(1)}×{Number(sizeMm.h).toFixed(1)} mm làm khung cắt vuông góc (1 tem)
              </button>
              <button
                type="button"
                onClick={() => {
                  setInputMode('multi');
                  setMergeGapMm(0.35);
                  setBleedCompleted(false);
                }}
                className="w-full py-1.5 px-2 rounded-lg bg-white hover:bg-emerald-50 border border-[#146C53] text-[#146C53] text-[11px] font-bold cursor-pointer"
              >
                🥞 Chuyển sang "Tách nhiều tem" để tự bóc đường cắt
              </button>
            </div>
          )}

          {sourceType === 'pdf' && pdfTrimBleedInfo?.hasExplicitTrimBox && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-2.5 py-2 text-[10px] text-emerald-900 flex items-center justify-between gap-2">
              <div className="leading-snug">
                <span className="font-bold">📐 Phát hiện PDF có sẵn TrimBox</span>{' '}
                ({pdfTrimBleedInfo.trimRectMm.w.toFixed(1)}×{pdfTrimBleedInfo.trimRectMm.h.toFixed(1)}mm
                {pdfTrimBleedInfo.hasExistingBleed ? `, Bleed +${pdfTrimBleedInfo.existingBleedMm.min.toFixed(1)}mm` : ''})
                {inputMode === 'single' ? ' — đang giữ nguyên tràn lề gốc, không bù đúp.' : '.'}
              </div>
              {inputMode !== 'single' && (
                <button
                  type="button"
                  onClick={() => {
                    setInputMode('single');
                    setMergeGapMm(2.5);
                    setBleedCompleted(false);
                  }}
                  className="px-2 py-1 rounded-lg bg-[#146C53] text-white font-bold shrink-0 cursor-pointer"
                >
                  Dùng TrimBox
                </button>
              )}
            </div>
          )}

          {/* Row 2: Output Cut Type Cards (Bế tem nhãn vs Xén vuông góc) */}
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => {
                setSubMode('contour');
                setShapeMode('auto');
                setBleedCompleted(false);
              }}
              className={`py-1.5 px-2.5 rounded-lg border text-[11px] font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${subMode === 'contour' && shapeMode !== 'rect'
                ? 'bg-[#DDF5EC] border-[#087F5B] text-[#064E3B] shadow-2xs'
                : 'bg-white border-[#E2E8F0] text-[#475569] hover:bg-[#F8FAFC]'
                }`}
            >
              <PkIcon name="scissors" className="w-3.5 h-3.5 shrink-0" />
              <span>Bế tem nhãn</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSubMode('contour');
                setShapeMode('rect');
                setInputMode('single');
                setOffsetMm(0);
                setBleedCompleted(false);
              }}
              title="Dùng đúng khung chữ nhật khổ trang (VD: tem phụ 54×43mm, danh thiếp, nhãn hộp) làm đường cắt vuông góc + bù xén 4 cạnh."
              className={`py-1.5 px-2.5 rounded-lg border text-[11px] font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${subMode === 'bleed' || shapeMode === 'rect'
                ? 'bg-[#DDF5EC] border-[#087F5B] text-[#064E3B] shadow-2xs'
                : 'bg-white border-[#E2E8F0] text-[#475569] hover:bg-[#F8FAFC]'
                }`}
            >
              <PkIcon name="crop" className="w-3.5 h-3.5 shrink-0" />
              <span>Xén vuông góc</span>
            </button>
          </div>

          {/* File Upload */}
          <div className="relative border border-dashed border-[#CBD5E1] hover:border-[#087F5B] rounded-lg p-2.5 text-center cursor-pointer bg-[#F8FAFC] hover:bg-[#DDF5EC]/20 transition-colors">
            <input
              type="file"
              accept=".png,.jpg,.jpeg,.webp,.pdf,.ai"
              onChange={(e) => {
                handleUpload(e.target.files[0]);
                setBleedCompleted(false);
                setSettingsOpen(true);
                e.target.value = '';
              }}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
            />
            <div className="text-xs font-semibold text-[#17212F] truncate flex items-center justify-center gap-1.5">
              <PkIcon name={sourceFile ? 'file' : 'upload'} className="w-3.5 h-3.5 text-[#087F5B] shrink-0" />
              <span className="truncate">
                {loading ? 'Đang xử lý file...' : sourceFile ? sourceFile.name : 'Chọn ảnh PNG sticker hoặc file PDF'}
              </span>
            </div>
            {renderedCanvas && (
              <div className="text-[10.5px] font-mono text-[#64748B] mt-0.5">
                {Number(sizeMm.w).toFixed(1)} × {Number(sizeMm.h).toFixed(1)} mm · {contoursMm.length} tem
              </div>
            )}
          </div>
          {error && (() => {
            const friendlyErr = humanizePrintKitMessage(error, { bleedMm: bleedOffsetMm });
            const isWarn = friendlyErr.severity === 'warning';
            return (
              <div className={`p-2.5 rounded-lg border text-[11px] flex flex-col gap-1.5 ${isWarn ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-rose-50 border-rose-200 text-rose-800'}`}>
                <div className="font-bold">⚠️ {friendlyErr.title}</div>
                <div className="leading-snug">{friendlyErr.detail}</div>
                {friendlyErr.actions.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {friendlyErr.actions.map((act) => (
                      <button
                        key={act.id}
                        type="button"
                        onClick={() => {
                          if (act.id === 'auto_extract_all' && totalPdfPages > 1) {
                            runBatchProcessPages(Array.from({ length: totalPdfPages }, (_, i) => i + 1));
                          }
                        }}
                        className="px-2 py-1 rounded-md bg-[#087F5B] hover:bg-[#064E3B] text-white text-[10.5px] font-bold cursor-pointer"
                      >
                        {act.label}
                      </button>
                    ))}
                  </div>
                )}
                {friendlyErr.raw && (
                  <details className="pt-1 border-t border-current/15 text-[10px]">
                    <summary className="cursor-pointer font-semibold opacity-75 hover:opacity-100 select-none">
                      Chi tiết kỹ thuật
                    </summary>
                    <div className="mt-1 font-mono text-[10px] break-words opacity-85">
                      {friendlyErr.raw}
                    </div>
                  </details>
                )}
              </div>
            );
          })()}

          {/* Provenance & Confirmation Banner (Points A, B, E) */}
          {subMode === 'contour' && renderedCanvas && (contourProvenance.requiresUserConfirmation || contourProvenance.fallbackReason || forceRasterFallback) && (
            <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-[11px] flex flex-col gap-1.5">
              <div className="font-bold flex items-center justify-between gap-1">
                <span>
                  {contourProvenance.requiresUserConfirmation
                    ? 'Cần xác nhận cách dò đường bế'
                    : forceRasterFallback
                      ? 'Đang dò đường bế từ hình ảnh'
                      : 'Đang dùng chế độ dò biên tự động'}
                </span>
              </div>
              {contourProvenance.requiresUserConfirmation && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {contourProvenance.canClipper2Union && (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmedClipper2Union(true);
                        setForceRasterFallback(false);
                      }}
                      className="px-2 py-1 rounded-lg bg-sky-700 hover:bg-sky-800 text-white text-[10px] font-bold cursor-pointer"
                    >
                      Gộp vector chồng nhau (Clipper2 Union)
                    </button>
                  )}
                  {contourProvenance.confirmationKind === 'CONFIRM_RASTER_FOR_TRANSFORM' && (
                    <button
                      type="button"
                      onClick={() => {
                        setOffsetMm(0);
                        setShapeMode('auto');
                        setPerStickerOverrides({});
                        setForceRasterFallback(false);
                        setConfirmedClipper2Union(false);
                      }}
                      className="px-2 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[10px] font-bold cursor-pointer"
                    >
                      Giữ đường bế vector gốc (Offset 0)
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setDetailMode('high');
                      setForceRasterFallback(true);
                    }}
                    className="px-2 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[10px] font-bold cursor-pointer"
                  >
                    Dò lại chi tiết cao từ ảnh
                  </button>
                </div>
              )}
              {forceRasterFallback && vectorImportResult?.status === 'OK' && (
                <button
                  type="button"
                  onClick={() => {
                    setOffsetMm(0);
                    setShapeMode('auto');
                    setPerStickerOverrides({});
                    setForceRasterFallback(false);
                    setConfirmedClipper2Union(false);
                  }}
                  className="self-start px-2 py-1 rounded-lg bg-white border border-emerald-400 text-emerald-800 text-[10px] font-bold cursor-pointer"
                >
                  ↩ Quay lại đường bế vector gốc
                </button>
              )}
              <details className="pt-1 border-t border-amber-200/80 text-[10px] text-amber-900">
                <summary className="cursor-pointer font-semibold opacity-80 hover:opacity-100 select-none">
                  Chi tiết kỹ thuật
                </summary>
                <div className="mt-1 font-mono text-[10px] leading-relaxed">
                  <div>Nguồn: {contourProvenance.badgeLabel} ({contourProvenance.provenance})</div>
                  {contourProvenance.fallbackReason && (
                    <div>Mã lý do: {contourProvenance.fallbackReason} · Render: {actualDpi} DPI</div>
                  )}
                </div>
              </details>
            </div>
          )}

          {/* UNIFIED 1-STOP CARD: XEM VÀ CHỈNH ĐƯỜNG BẾ & BÙ XÉN (Penpot Inspector Style) */}
          {subMode === 'contour' && renderedCanvas && (
            <div className="pk-inspector-card flex flex-col gap-3">
              <div className="flex items-center justify-between gap-1.5 pb-1.5 border-b border-[#F1F5F9]">
                <span className="pk-section-label">Đường bế &amp; Bù xén</span>
                <span className="px-2 py-0.5 rounded-full bg-[#DDF5EC] text-[#064E3B] text-[10px] font-mono font-bold shrink-0 whitespace-nowrap">
                  {contoursMm.length} tem
                </span>
              </div>

              {/* 1-Click Smart PNG Scan & Auto-Split Action */}
              {sourceType === 'image' && (
                <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-gradient-to-r from-[#ECFDF5] to-[#F0F9FF] border border-[#6EE7B7]">
                  <button
                    type="button"
                    onClick={() => {
                      setInputMode('multi');
                      setDielineMode(DIELINE_MODES.PNG_ALPHA);
                      setAutoSplitTouching(true);
                      setMergeGapMm(0.35);
                      setShowBleedContour(true);
                      if (bleedOffsetMm <= 0) setBleedOffsetMm(1.5);
                      if (contourBleedFillMode === 'off') setContourBleedFillMode('per_sticker');
                      setOffsetMm(0);
                      setManualMaskRevision((r) => r + 1);
                    }}
                    className="h-8 px-2.5 rounded-md bg-[#087F5B] hover:bg-[#064E3B] text-white text-[11px] font-bold flex items-center justify-center gap-1.5 shadow-xs transition-colors cursor-pointer"
                  >
                    <span>🔍 Quét PNG &amp; Tự động tách từng tem</span>
                  </button>
                  <label className="flex items-center justify-between gap-2 text-[10.5px] text-[#064E3B] font-medium cursor-pointer select-none px-0.5">
                    <span>Tự động tách tem bị dính / nền trắng (Auto Split)</span>
                    <input
                      type="checkbox"
                      checked={autoSplitTouching}
                      onChange={(e) => setAutoSplitTouching(e.target.checked)}
                      className="accent-[#087F5B] cursor-pointer"
                    />
                  </label>
                </div>
              )}

              {/* 4-Mode Dieline Selector (PNG Alpha Pro Flagship) */}
              <div className="flex flex-col gap-1.5">
                <label className="text-[10.5px] font-semibold text-[#64748B]">Chế độ đường cắt (Dieline)</label>
                <div className="grid grid-cols-2 gap-1.5">
                  {DIELINE_MODE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setDielineMode(opt.id);
                        if (opt.id === DIELINE_MODES.PNG_ALPHA && renderedCanvas && detectTransparentArtworkCanvas(renderedCanvas) && Math.abs(offsetMm - 0.5) < 0.01) {
                          setOffsetMm(0);
                        }
                      }}
                      className={`px-2 py-1.5 rounded-md border text-[10.5px] font-semibold text-left transition-all cursor-pointer ${dielineMode === opt.id
                        ? 'bg-[#DDF5EC] border-[#087F5B] text-[#064E3B]'
                        : 'bg-white border-[#E2E8F0] text-[#475569] hover:bg-[#F8FAFC]'
                        }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {dielineMode === DIELINE_MODES.PNG_ALPHA && (
                  <div className="mt-1 p-2 rounded-lg bg-[#F0FDF9] border border-[#99F6E4] flex flex-col gap-1 text-[10.5px] text-[#064E3B]">
                    <div className="flex items-center justify-between font-semibold">
                      <span>Lọc viền bóng mờ Alpha</span>
                      <span className="font-mono text-[10px]">{Math.round((alphaThreshold / 255) * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min="24"
                      max="210"
                      step="4"
                      value={alphaThreshold}
                      onChange={(e) => setAlphaThreshold(Number(e.target.value))}
                      className="w-full accent-[#087F5B] cursor-pointer h-1.5"
                    />
                    <div className="text-[9.5px] text-[#0F766E] leading-snug">
                      Sub-pixel Marching Squares + Clipper2 Bézier mượt · tự cắt lỗ trong suốt &amp; cô lập từng tem khi tách.
                    </div>
                  </div>
                )}
              </div>

              {/* Compact 1-row Shape + Detail Mode */}
              <div className={`grid gap-2 ${shapeMode === 'auto' ? 'grid-cols-2' : 'grid-cols-1'}`}>
                <div className="flex flex-col gap-1">
                  <label className="text-[10.5px] font-medium text-[#64748B]">Hình dáng bế</label>
                  <select
                    value={shapeMode}
                    onChange={(e) => setShapeMode(e.target.value)}
                    className="h-8 bg-white border border-[#CBD5E1] focus:border-[#087F5B] rounded-md px-2 text-[11px] font-semibold text-[#17212F]"
                  >
                    <option value="auto">Tự do (Freeform)</option>
                    <option value="rounded_rect">Chữ nhật bo góc chuẩn</option>
                    <option value="circle">Ép Tròn chuẩn</option>
                    <option value="oval">Ép Oval / Elip</option>
                    <option value="rect">Ép Chữ nhật</option>
                  </select>
                </div>
                {shapeMode === 'auto' && (
                  <div className="flex flex-col gap-1">
                    <label className="text-[10.5px] font-medium text-[#64748B]">Độ chi tiết</label>
                    <select
                      value={detailMode}
                      onChange={(e) => setDetailMode(e.target.value)}
                      className="h-8 bg-white border border-[#CBD5E1] focus:border-[#087F5B] rounded-md px-2 text-[11px] font-semibold text-[#17212F]"
                    >
                      <option value="standard">Tiêu chuẩn</option>
                      <option value="high">High Detail (Cánh hoa)</option>
                    </select>
                  </div>
                )}
              </div>

              {/* Offset đường CẮT (Magenta CUT Semantic) */}
              <div className="flex flex-col gap-1 pt-2 border-t border-[#F1F5F9]">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-[#17212F] font-semibold flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-[#DB2777] inline-block" />
                    Offset đường CẮT
                  </span>
                  <span className="pk-mm-badge-cut">{offsetMm > 0 ? `+${offsetMm}` : offsetMm} mm</span>
                </div>
                <input
                  type="range"
                  min="-1.5"
                  max="5"
                  step="0.25"
                  value={offsetMm}
                  onChange={(e) => setOffsetMm(parseFloat(e.target.value))}
                  className="w-full accent-[#DB2777]"
                />
              </div>

              {/* Offset đường BÙ XÉN (Cyan BLEED Semantic) */}
              <div className="flex flex-col gap-1.5 pt-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label className="flex items-center gap-1.5 text-[#17212F] font-semibold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showBleedContour}
                      onChange={(e) => setShowBleedContour(e.target.checked)}
                      className="accent-[#0284C7] rounded"
                    />
                    <span className="w-2 h-2 rounded-full bg-[#0284C7] inline-block" />
                    <span>Bù xén (Bleed)</span>
                  </label>
                  <span className="pk-mm-badge-bleed">
                    {showBleedContour ? `+${bleedOffsetMm} mm` : 'Tắt (0 mm)'}
                  </span>
                </div>
                {showBleedContour && (
                  <>
                    <input
                      type="range"
                      min="0"
                      max="5"
                      step="0.25"
                      value={bleedOffsetMm}
                      onChange={(e) => setBleedOffsetMm(parseFloat(e.target.value))}
                      className="w-full accent-[#0284C7]"
                    />
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[10.5px] text-[#64748B]">Tô màu tràn viền:</span>
                      <div className="flex items-center gap-1">
                        <select
                          aria-label="Tô màu tràn viền"
                          value={contourBleedFillMode}
                          onChange={(e) => setContourBleedFillMode(e.target.value)}
                          className="h-7 bg-white border border-[#CBD5E1] rounded-md px-1.5 text-[10.5px] font-medium text-[#17212F]"
                        >
                          <option value="per_sticker">Nền thông minh · 1 màu mỗi tem</option>
                          <option value="edge_regions">Theo từng vùng màu ở mép</option>
                          <option value="solid">Màu tự chọn (chung)</option>
                          <option value="off">Chỉ nét đứt</option>
                        </select>
                        {contourBleedFillMode === 'solid' && (
                          <input
                            type="color"
                            value={contourBleedColorHex}
                            onChange={(e) => setContourBleedColorHex(e.target.value)}
                            className="w-6 h-6 rounded border border-[#CBD5E1] cursor-pointer"
                            title="Chọn màu tràn viền"
                          />
                        )}
                      </div>
                    </div>
                    {contourBleedFillMode === 'per_sticker' && contoursMm.length > 0 && (
                      <div className="p-2 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] flex flex-col gap-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] font-semibold text-[#475569]">
                            Màu nền &amp; bù xén từng tem ({contoursMm.length} tem)
                          </span>
                          {Object.keys(perStickerBleedColors).length > 0 && (
                            <button
                              type="button"
                              onClick={() => setPerStickerBleedColors({})}
                              className="text-[9.5px] font-semibold text-[#0284C7] hover:underline cursor-pointer"
                            >
                              ↺ Tự động
                            </button>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                          {contoursMm.map((poly, idx) => {
                            const cKey = poly?.compIdx !== undefined ? poly.compIdx : idx;
                            const hex = resolvedPerStickerColors[cKey] || '#ffffff';
                            return (
                              <label
                                key={cKey}
                                className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-white border border-[#CBD5E1] text-[10px] font-mono text-[#334155] cursor-pointer hover:border-[#087F5B]"
                                title={`Đổi màu nền + bù xén cho Tem #${idx + 1} (${hex})`}
                              >
                                <span>#{idx + 1}</span>
                                <input
                                  type="color"
                                  value={hex}
                                  onChange={(e) =>
                                    setPerStickerBleedColors((prev) => ({ ...prev, [cKey]: e.target.value }))
                                  }
                                  className="w-4 h-4 rounded border-0 p-0 cursor-pointer bg-transparent"
                                />
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* Collapsible Advanced Edge Sliders (Khử bóng, Khử răng cưa, Bám sát, Bo cong, Lọc rác) */}
              <button
                type="button"
                onClick={() => setShowAdvancedTrace((v) => !v)}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-md bg-[#F8FAFC] hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[11px] font-semibold text-[#475569] cursor-pointer transition-colors"
              >
                <span className="flex items-center gap-1.5">
                  <PkIcon name="sliders" className="w-3.5 h-3.5 text-[#087F5B]" />
                  <span>Tinh chỉnh nâng cao (Khử bóng · Bo · Lọc rác)</span>
                </span>
                <PkIcon name={showAdvancedTrace ? 'chevronUp' : 'chevronDown'} className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
              </button>

              {showAdvancedTrace && (
                <div className="flex flex-col gap-2 pt-1 pl-0.5">
                  <div className="flex flex-col gap-1">
                    <span className="text-[10px] font-semibold text-slate-500">Khử bóng</span>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setShadowRemovalMode('keep')}
                        className={`py-1 rounded-lg border text-[10px] font-bold transition-all cursor-pointer ${shadowRemovalMode === 'keep'
                          ? 'bg-purple-50 border-purple-500 text-purple-700'
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}
                      >
                        Giữ nguyên
                      </button>
                      <button
                        type="button"
                        onClick={() => setShadowRemovalMode('auto')}
                        className={`py-1 rounded-lg border text-[10px] font-bold transition-all cursor-pointer ${shadowRemovalMode === 'auto'
                          ? 'bg-purple-50 border-purple-500 text-purple-700'
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}
                      >
                        Tự động
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-col gap-0.5">
                    <div className="flex justify-between text-[10px]">
                      <span className="text-slate-700 font-medium">Khử răng cưa</span>
                      <span className="font-mono font-bold text-purple-700">{antiAliasPct}%</span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="100"
                      step="5"
                      value={antiAliasPct}
                      onChange={(e) => {
                        const v = parseInt(e.target.value, 10);
                        setAntiAliasPct(v);
                        setSmoothLevel(Math.round((v / 100) * 3));
                      }}
                      className="w-full accent-purple-600"
                    />
                    <div className="flex justify-between text-[9px] text-slate-400">
                      <span>Giữ nguyên biên</span>
                      <span>Mượt hơn</span>
                    </div>
                  </div>

                  <div className="flex flex-col gap-0.5">
                    <div className="flex justify-between text-[10px]">
                      <span className="text-slate-700 font-medium">Bám sát hình gốc</span>
                      <span className="font-mono font-bold text-purple-700">{fidelityPct}%</span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="100"
                      step="5"
                      value={fidelityPct}
                      onChange={(e) => {
                        const v = parseInt(e.target.value, 10);
                        setFidelityPct(v);
                        const mapped = mapSliderControlsToTracerParams({ antiAliasPct, fidelityPct: v, minAreaMm2 });
                        setSimplifyMm(mapped.simplifyMm);
                        setCornerAngleDeg(mapped.cornerAngleDeg);
                      }}
                      className="w-full accent-purple-600"
                    />
                    <div className="flex justify-between text-[9px] text-slate-400">
                      <span>Mượt hơn</span>
                      <span>Bám sát</span>
                    </div>
                  </div>

                  <div className="flex flex-col gap-0.5">
                    <div className="flex justify-between text-[10px]">
                      <span className="text-slate-700 font-medium">Độ bo cong</span>
                      <span className="font-mono font-bold text-purple-700">{Number(cornerRadiusMm).toFixed(2)} mm</span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="5"
                      step="0.25"
                      value={cornerRadiusMm}
                      onChange={(e) => setCornerRadiusMm(parseFloat(e.target.value))}
                      className="w-full accent-purple-600"
                    />
                    <div className="flex justify-between text-[9px] text-slate-400">
                      <span>Ít bo (giữ vector gốc)</span>
                      <span>Bo tròn</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div className="flex flex-col gap-0.5">
                      <div className="flex justify-between text-[10px]">
                        <span className="text-slate-700 font-medium">Lọc rác</span>
                        <span className="font-mono font-bold text-purple-700">{Number(minAreaMm2).toFixed(1)} mm²</span>
                      </div>
                      <input
                        type="range"
                        min="0.5"
                        max="10"
                        step="0.5"
                        value={Math.min(10, Math.max(0.5, minAreaMm2))}
                        onChange={(e) => setMinAreaMm2(parseFloat(e.target.value))}
                        className="w-full accent-purple-600"
                      />
                    </div>
                    <div className="flex flex-col gap-0.5">
                      <label className="text-[10px] text-slate-600 font-medium" title="Gộp các chữ/chi tiết rời nằm gần nhau vào cùng 1 tem (mm)">
                        Gộp chữ rời (mm)
                      </label>
                      <input
                        type="number"
                        min="0"
                        max="8"
                        step="0.25"
                        value={mergeGapMm}
                        onChange={(e) => setMergeGapMm(Math.max(0, parseFloat(e.target.value) || 0))}
                        className="bg-white border border-slate-200 rounded-lg px-2 py-0.5 text-[11px] font-mono"
                      />
                    </div>
                  </div>
                  <label
                    className="flex items-center gap-1.5 text-[10px] text-slate-700 font-medium cursor-pointer select-none pt-0.5"
                    title="Tự động xóa nét cắt xám mảnh đứt khúc vẽ sẵn trên ảnh JPG và gộp sao/trái tim/bóng thoại rời vào thân tem chính"
                  >
                    <input
                      type="checkbox"
                      checked={cleanPrintedOutlines}
                      onChange={(e) => setCleanPrintedOutlines(e.target.checked)}
                      className="rounded accent-[#087F5B]"
                    />
                    <span>Tự lọc nét cắt rác &amp; gộp chi tiết rời (chuẩn AI)</span>
                  </label>
                </div>
              )}

              <div className="text-[10px] text-slate-400 pt-0.5 border-t border-slate-100">
                Đường màu tím là đường bế sẽ xuất.
              </div>
            </div>
          )}

          {/* ILLUSTRATOR-STYLE DIRECT BEZIER PATH EDITOR, VECTOR SPLIT & BLEED CLEARANCE SPREAD CARD */}
          {subMode === 'contour' && renderedCanvas && contoursMm.length > 0 && (
            <div className="rounded-2xl border border-emerald-200 bg-white p-3 flex flex-col gap-2 shadow-2xs">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-extrabold text-[#064E3B] tracking-wide">
                  SỬA ĐƯỜNG BẾ BÉZIER &amp; DÀN BÀI
                </span>
                {Object.keys(approvedCustomCuts).length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      pushEditUndoSnapshot();
                      setApprovedCustomCuts({});
                      setBezierDraft(null);
                      setSpanReplaceDraft(null);
                      setRegionBoolDraft(null);
                      setVectorSplitDraft(null);
                    }}
                    className="text-[10px] font-bold text-rose-600 hover:underline cursor-pointer"
                  >
                    ↺ Bỏ path đã chốt ({Object.keys(approvedCustomCuts).length})
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {[
                  { id: MANUAL_EDIT_TOOLS.EDIT_BEZIER, label: '✒️ Sửa đường bế' },
                  { id: MANUAL_EDIT_TOOLS.REPLACE_SPAN, label: '〰️ Thay đoạn viền' },
                  { id: MANUAL_EDIT_TOOLS.ADD_REGION, label: '➕ Thêm vùng bế' },
                  { id: MANUAL_EDIT_TOOLS.SUBTRACT_REGION, label: '➖ Bớt vùng bế' },
                  { id: MANUAL_EDIT_TOOLS.VECTOR_SPLIT, label: '✂️ Chia tem theo đường vẽ' },
                ].map((tool, tIdx) => {
                  const active = manualEditTool === tool.id;
                  return (
                    <button
                      key={tool.id}
                      type="button"
                      onClick={() => {
                        const nextTool = active ? MANUAL_EDIT_TOOLS.NONE : tool.id;
                        setManualEditTool(nextTool);
                        setBezierDraft(null);
                        setSpanReplaceDraft(null);
                        setRegionBoolDraft(null);
                        setVectorSplitDraft(null);
                        if (nextTool === MANUAL_EDIT_TOOLS.EDIT_BEZIER && contoursMm.length > 0) {
                          const targetPoly =
                            (selectedStickerIdx !== null &&
                              contoursMm.find((p, i) => (p.compIdx ?? i) === selectedStickerIdx)) ||
                            contoursMm[0];
                          const cIdx = targetPoly.compIdx ?? 0;
                          setSelectedStickerIdx(cIdx);
                          setBezierDraft({
                            compIdx: cIdx,
                            nodes: contourToBezierNodesMm(targetPoly),
                            selectedAnchorIdx: 0,
                            baseContour: targetPoly,
                          });
                        }
                      }}
                      className={`${tIdx === 4 ? 'col-span-2 ' : ''}py-1.5 px-2 rounded-lg border text-[10.5px] font-bold transition-all cursor-pointer ${active
                        ? 'bg-[#ECFDF5] border-[#087F5B] text-[#064E3B] shadow-2xs'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                    >
                      {tool.label}
                    </button>
                  );
                })}
              </div>

              {/* Active Panel: Direct Bezier Node & Handle Editor */}
              {manualEditTool === MANUAL_EDIT_TOOLS.EDIT_BEZIER && (
                <div className="flex flex-col gap-1.5 bg-[#F0FDF4] border border-emerald-200 rounded-lg p-2 text-[10px] text-emerald-950">
                  <div className="leading-snug">
                    Click tem để chọn · Kéo <b>điểm neo (■)</b> hoặc <b>tay nắm (●)</b> · Click lên đường cong để thêm điểm · <b>Alt+Click</b> điểm để đổi Góc ↔ Mượt ({bezierDraft?.nodes?.length || 0} điểm).
                  </div>
                  {bezierDraft && (
                    <div className="flex flex-wrap gap-1">
                      <button
                        type="button"
                        disabled={bezierDraft.selectedAnchorIdx === null}
                        onClick={() =>
                          setBezierDraft((prev) =>
                            prev && prev.selectedAnchorIdx !== null
                              ? {
                                  ...prev,
                                  nodes: toggleBezierAnchorTypeMm(prev.nodes, prev.selectedAnchorIdx),
                                }
                              : prev
                          )
                        }
                        className="px-2 py-0.5 rounded bg-white border border-emerald-300 text-emerald-900 font-semibold cursor-pointer"
                      >
                        ⇄ Điểm góc ↔ Điểm mượt
                      </button>
                      <button
                        type="button"
                        disabled={bezierDraft.selectedAnchorIdx === null || bezierDraft.nodes.length <= 3}
                        onClick={() =>
                          setBezierDraft((prev) => {
                            if (!prev || prev.selectedAnchorIdx === null || prev.nodes.length <= 3) return prev;
                            const nextNodes = deleteBezierAnchorMm(prev.nodes, prev.selectedAnchorIdx);
                            return {
                              ...prev,
                              nodes: nextNodes,
                              selectedAnchorIdx: Math.min(prev.selectedAnchorIdx, nextNodes.length - 1),
                            };
                          })
                        }
                        className="px-2 py-0.5 rounded bg-white border border-rose-300 text-rose-700 font-semibold cursor-pointer disabled:opacity-40"
                      >
                        ✕ Xóa điểm neo
                      </button>
                      <div className="w-full flex gap-1.5 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            const updated = bezierNodesToContourMm(bezierDraft.nodes, bezierDraft.baseContour);
                            const ser = serializeApprovedCustomCut(updated);
                            if (ser) {
                              pushEditUndoSnapshot();
                              setApprovedCustomCuts((prev) => ({ ...prev, [bezierDraft.compIdx]: ser }));
                            }
                            setBezierDraft(null);
                            setManualEditTool(MANUAL_EDIT_TOOLS.NONE);
                          }}
                          className="flex-1 py-1 rounded bg-[#087F5B] hover:bg-[#064E3B] text-white font-bold cursor-pointer"
                        >
                          ✓ Chốt &amp; Lưu CUT
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setBezierDraft(null);
                            setManualEditTool(MANUAL_EDIT_TOOLS.NONE);
                          }}
                          className="px-2.5 py-1 rounded bg-white border border-slate-300 text-slate-600 font-bold cursor-pointer"
                        >
                          Huỷ
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Active Panel: Priority Span Replacement ("Thay đoạn viền") */}
              {manualEditTool === MANUAL_EDIT_TOOLS.REPLACE_SPAN && (
                <div className="flex flex-col gap-1.5 bg-amber-50/70 border border-amber-200 rounded-lg p-2 text-[10px] text-amber-950">
                  <div className="leading-snug">
                    {!spanReplaceDraft?.pointAMm
                      ? 'Bước 1/3: Click chọn điểm đầu (A) trên nét CUT cần thay.'
                      : !spanReplaceDraft?.pointBMm
                        ? 'Bước 2/3: Click chọn điểm cuối (B) trên nét CUT (đoạn cam đứt nét sẽ được thay).'
                        : 'Bước 3/3: Kéo chuột vẽ cung mới nối từ A sang B (tự bắt dính 2 đầu & khớp tiếp tuyến êm).'}
                  </div>
                  {spanReplaceDraft?.pointAMm && spanReplaceDraft?.pointBMm && (
                    <div className="flex flex-wrap gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          setSpanReplaceDraft((prev) => {
                            if (!prev) return prev;
                            const nextLong = !prev.preferLongArc;
                            const targetPoly = contoursMm.find((p, idx) => (p.compIdx ?? idx) === prev.compIdx);
                            const preview =
                              targetPoly && prev.drawnCurveMm?.length >= 2
                                ? replaceContourSpanWithCurveMm(
                                    targetPoly,
                                    prev.pointAMm,
                                    prev.pointBMm,
                                    prev.drawnCurveMm,
                                    { preferLongerSpan: nextLong, smoothTangentJoin: true }
                                  )
                                : null;
                            return { ...prev, preferLongArc: nextLong, previewContour: preview };
                          })
                        }
                        className="px-2 py-0.5 rounded bg-white border border-amber-300 text-amber-900 font-semibold cursor-pointer"
                      >
                        ⇄ Đổi phía đoạn thay
                      </button>
                      <button
                        type="button"
                        onClick={() => setSpanReplaceDraft(null)}
                        className="px-2 py-0.5 rounded bg-white border border-slate-300 text-slate-700 font-semibold cursor-pointer"
                      >
                        Chọn lại A–B
                      </button>
                      {spanReplaceDraft.previewContour && (
                        <div className="w-full flex gap-1.5 pt-1">
                          <button
                            type="button"
                            onClick={() => {
                              const ser = serializeApprovedCustomCut(spanReplaceDraft.previewContour);
                              if (ser) {
                                pushEditUndoSnapshot();
                                setApprovedCustomCuts((prev) => ({
                                  ...prev,
                                  [spanReplaceDraft.compIdx]: ser,
                                }));
                              }
                              setSpanReplaceDraft(null);
                              setManualEditTool(MANUAL_EDIT_TOOLS.NONE);
                            }}
                            className="flex-1 py-1 rounded bg-[#087F5B] hover:bg-[#064E3B] text-white font-bold cursor-pointer"
                          >
                            ✓ Áp dụng đoạn mới
                          </button>
                          <button
                            type="button"
                            onClick={() => setSpanReplaceDraft(null)}
                            className="px-2.5 py-1 rounded bg-white border border-slate-300 text-slate-600 font-bold cursor-pointer"
                          >
                            Huỷ
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Active Panel: Boolean Add / Subtract Region */}
              {(manualEditTool === MANUAL_EDIT_TOOLS.ADD_REGION ||
                manualEditTool === MANUAL_EDIT_TOOLS.SUBTRACT_REGION) && (
                <div className="flex flex-col gap-1.5 bg-sky-50/70 border border-sky-200 rounded-lg p-2 text-[10px] text-sky-950">
                  <div className="leading-snug">
                    {manualEditTool === MANUAL_EDIT_TOOLS.ADD_REGION
                      ? 'Khoanh một vùng kín trên ảnh để HỢP (Pathfinder Unite) mở rộng đường bế.'
                      : 'Khoanh một vùng kín cắt qua nét bế để TRỪ (Pathfinder Minus Front) bớt vùng bế.'}
                  </div>
                  {regionBoolDraft?.errorReason && (
                    <div className="text-rose-700 font-semibold">{regionBoolDraft.errorReason}</div>
                  )}
                  {regionBoolDraft?.previewContours && (
                    <div className="flex gap-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          pushEditUndoSnapshot();
                          const nextMap = { ...approvedCustomCuts };
                          const groupedByOrig = new Map();
                          regionBoolDraft.previewContours.forEach((poly, idx) => {
                            const origIdx =
                              regionBoolDraft.modifiedIndices?.length === 1
                                ? regionBoolDraft.modifiedIndices[0]
                                : idx;
                            const origPoly = contoursMm[origIdx] || poly;
                            const key = origPoly.compIdx !== undefined ? origPoly.compIdx : origIdx;
                            if (
                              !regionBoolDraft.modifiedIndices ||
                              regionBoolDraft.modifiedIndices.includes(origIdx)
                            ) {
                              const ser = serializeApprovedCustomCut(poly);
                              if (ser) {
                                if (!groupedByOrig.has(key)) groupedByOrig.set(key, []);
                                groupedByOrig.get(key).push(ser);
                              }
                            }
                          });
                          for (const [k, list] of groupedByOrig.entries()) {
                            nextMap[k] = list.length === 1 ? list[0] : list;
                          }
                          setApprovedCustomCuts(nextMap);
                          setRegionBoolDraft(null);
                        }}
                        className="flex-1 py-1 rounded bg-[#087F5B] hover:bg-[#064E3B] text-white font-bold cursor-pointer"
                      >
                        ✓ Áp dụng vùng bế
                      </button>
                      <button
                        type="button"
                        onClick={() => setRegionBoolDraft(null)}
                        className="px-2.5 py-1 rounded bg-white border border-slate-300 text-slate-600 font-bold cursor-pointer"
                      >
                        Huỷ
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Active Panel: Vector Curve Split ("Chia tem theo đường vẽ") */}
              {manualEditTool === MANUAL_EDIT_TOOLS.VECTOR_SPLIT && (
                <div className="flex flex-col gap-1.5 bg-sky-50/80 border border-sky-200 rounded-lg p-2 text-[10px] text-sky-950">
                  <div className="leading-snug">
                    Vẽ đường cong (hoặc giữ <b>Shift + kéo chuột</b> để kẻ đường thẳng) xuyên qua nét CUT để chia thành 2 đường bế khép kín.
                  </div>
                  {vectorSplitDraft?.result && !vectorSplitDraft.result.ok && (
                    <div className="p-1.5 rounded bg-rose-50 border border-rose-200 text-rose-800 font-semibold leading-snug">
                      ⚠️ {vectorSplitDraft.result.reason}
                    </div>
                  )}
                  {vectorSplitDraft?.result?.ok && (
                    <div className="flex flex-col gap-1">
                      <div className="text-emerald-800 font-bold">
                        ✓ Xem trước: Tách thành {vectorSplitDraft.result.piecesCreated} đường bế kín hợp lệ (tổng {vectorSplitDraft.result.contours.length} tem).
                      </div>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            const splitRes = vectorSplitDraft.result;
                            if (Array.isArray(splitRes?.pieces) && splitRes.pieces.length >= 2) {
                              const byParent = new Map();
                              for (const pc of splitRes.pieces) {
                                const pKey = pc.parentCompIdx;
                                if (pKey === undefined || pKey === null) continue;
                                const ser = serializeApprovedCustomCut(pc);
                                if (!ser) continue;
                                if (!byParent.has(pKey)) byParent.set(pKey, []);
                                byParent.get(pKey).push(ser);
                              }
                              if (byParent.size > 0) {
                                pushEditUndoSnapshot();
                                setApprovedCustomCuts((prev) => {
                                  const next = { ...prev };
                                  for (const [k, list] of byParent.entries()) {
                                    if (list.length >= 2) next[k] = list;
                                  }
                                  return next;
                                });
                              }
                            }
                            setVectorSplitDraft(null);
                          }}
                          className="flex-1 py-1 rounded bg-[#087F5B] hover:bg-[#064E3B] text-white font-bold cursor-pointer"
                        >
                          ✓ Áp dụng chia tem
                        </button>
                        <button
                          type="button"
                          onClick={() => setVectorSplitDraft(null)}
                          className="px-2.5 py-1 rounded bg-white border border-slate-300 text-slate-600 font-bold cursor-pointer"
                        >
                          Huỷ
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Sheet Bleed Clearance & Auto-Spread Dàn Bài (> 4 mm for 2 mm Bleed) */}
              {contoursMm.length > 1 && showBleedContour && bleedOffsetMm > 0 && sheetClearanceAudit && (
                <div
                  className={`p-2 rounded-lg border flex flex-col gap-1.5 text-[10px] ${
                    sheetClearanceAudit.insufficientPairs.length > 0
                      ? 'bg-amber-50/80 border-amber-300 text-amber-950'
                      : 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                  }`}
                >
                  <div className="flex items-center justify-between font-bold">
                    <span>
                      {sheetClearanceAudit.insufficientPairs.length > 0
                        ? `⚠️ ${sheetClearanceAudit.insufficientPairs.length} cặp tem cách nhau < ${(bleedOffsetMm * 2).toFixed(1)} mm`
                        : `✓ Tất cả cặp tem đều cách > ${(bleedOffsetMm * 2).toFixed(1)} mm`}
                    </span>
                    <span className="font-mono">
                      Min: {Number.isFinite(sheetClearanceAudit.minPairCutDistMm) ? `${sheetClearanceAudit.minPairCutDistMm.toFixed(2)} mm` : '—'}
                    </span>
                  </div>
                  {sheetClearanceAudit.insufficientPairs.length > 0 && (
                    <>
                      <div className="text-[9.5px] leading-snug opacity-90">
                        Cặp sát nhất:{' '}
                        {sheetClearanceAudit.insufficientPairs
                          .slice(0, 3)
                          .map((p) => `#${p.stickerA}–#${p.stickerB} (${p.cutDistanceMm.toFixed(2)} mm)`)
                          .join(', ')}
                        . Bấm dàn bài để dời các đường CUT cách nhau &gt; {(bleedOffsetMm * 2).toFixed(1)} mm (giữ 100% cỡ thành phẩm).
                      </div>
                      <button
                        type="button"
                        onClick={handleSpreadSheetWithBleedClearance}
                        className="w-full py-1.5 px-2 rounded-md bg-[#087F5B] hover:bg-[#064E3B] text-white text-[10.5px] font-bold cursor-pointer shadow-2xs"
                      >
                        📐 Dàn bài đủ khe Bleed (&gt; {(bleedOffsetMm * 2).toFixed(1)} mm)
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {/* SỬA NHANH VÙNG TEM Card (Matching reference screenshot #2) */}
          {subMode === 'contour' && renderedCanvas && (
            <div className="rounded-2xl border border-slate-200 bg-white p-3 flex flex-col gap-2 shadow-2xs">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-extrabold text-slate-800 tracking-wide">SỬA NHANH VÙNG TEM</span>
                <div className="flex items-center gap-2">
                  {undoDepth > 0 && (
                    <button
                      type="button"
                      onClick={handleUndoLastEdit}
                      title="Quay lại bước tách/gộp/vẽ vừa làm (Ctrl+Z)"
                      className="px-1.5 py-0.5 rounded bg-amber-50 hover:bg-amber-100 border border-amber-300 text-[10px] font-bold text-amber-800 cursor-pointer"
                    >
                      ↩ Quay lại ({undoDepth})
                    </button>
                  )}
                  {(brushStrokeCount > 0 || splitStrokesMm.length > 0 || mergedGroups.length > 0 || manualEditTool !== MANUAL_EDIT_TOOLS.NONE) && (
                    <button
                      type="button"
                      onClick={() => {
                        pushEditUndoSnapshot();
                        setManualEditTool(MANUAL_EDIT_TOOLS.NONE);
                        manualMaskCanvasRef.current = null;
                        brushUndoStackRef.current = [];
                        setBrushStrokeCount(0);
                        setSplitStrokesMm([]);
                        setMergedGroups([]);
                        setSelectedStickerIndices([]);
                        setManualMaskRevision((r) => r + 1);
                      }}
                      className="text-[10px] font-bold text-rose-600 hover:underline cursor-pointer"
                    >
                      Xóa hết
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {[
                  { id: MANUAL_EDIT_TOOLS.ERASE_SHADOW, label: 'Xóa bóng' },
                  { id: MANUAL_EDIT_TOOLS.KEEP_REGION, label: 'Giữ lại' },
                  { id: MANUAL_EDIT_TOOLS.MERGE_STICKER, label: 'Gộp với tem' },
                  { id: MANUAL_EDIT_TOOLS.SPLIT_STICKER, label: '✂️ Tách tem' },
                ].map((tool) => {
                  const active = manualEditTool === tool.id;
                  return (
                    <button
                      key={tool.id}
                      type="button"
                      onClick={() => setManualEditTool(active ? MANUAL_EDIT_TOOLS.NONE : tool.id)}
                      className={`py-1.5 px-1.5 rounded-lg border text-[11px] font-bold transition-all cursor-pointer ${active
                        ? tool.id === MANUAL_EDIT_TOOLS.SPLIT_STICKER
                          ? 'bg-blue-50 border-blue-500 text-blue-700 shadow-2xs'
                          : 'bg-purple-50 border-purple-500 text-purple-700 shadow-2xs'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                        }`}
                    >
                      {tool.label}
                    </button>
                  );
                })}
              </div>

              {isBrushToolActive && (
                <div className="flex flex-col gap-1 bg-purple-50/60 border border-purple-200 rounded-lg p-2">
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="font-semibold text-purple-800">
                      {manualEditTool === MANUAL_EDIT_TOOLS.ERASE_SHADOW
                        ? '🖌️ Quét đỏ lên vùng bóng cần loại bỏ'
                        : manualEditTool === MANUAL_EDIT_TOOLS.SPLIT_STICKER
                          ? '✂️ Kéo nét xanh dương cắt ngang chỗ 2 tem dính nhau'
                          : '🖌️ Quét xanh lên vùng chi tiết cần giữ lại'}
                    </span>
                    <span className="font-mono font-bold text-purple-700">
                      {manualEditTool === MANUAL_EDIT_TOOLS.SPLIT_STICKER ? Math.min(brushRadiusMm, 2.0) : brushRadiusMm} mm
                    </span>
                  </div>
                  <input
                    type="range"
                    min="0.5"
                    max="10"
                    step="0.5"
                    value={brushRadiusMm}
                    onChange={(e) => setBrushRadiusMm(parseFloat(e.target.value))}
                    className="w-full accent-[#087F5B]"
                  />
                  <div className="flex items-center justify-between gap-1.5 pt-0.5">
                    <button
                      type="button"
                      disabled={undoDepth === 0}
                      onClick={handleUndoBrushStroke}
                      className="px-2 py-0.5 rounded bg-white border border-[#CBD5E1] hover:border-[#087F5B] text-[10px] font-semibold text-[#17212F] disabled:opacity-40 cursor-pointer"
                    >
                      ↩ Hoàn tác nét vừa vẽ
                    </button>
                    <span className="text-[10px] font-mono text-[#64748B]">
                      {brushStrokeCount > 0 ? `Đã vẽ ${brushStrokeCount} nét` : 'Kéo chuột cắt xuyên qua tem'}
                    </span>
                  </div>
                </div>
              )}

              {/* White Background Threshold Slider (Card 12) */}
              <div className="flex flex-col gap-1 pt-1.5 border-t border-[#F1F5F9]">
                <div className="flex items-center justify-between text-[10.5px]">
                  <span className="font-semibold text-[#475569]">Ngưỡng xóa nền trắng</span>
                  <span className="font-mono font-bold text-[#087F5B]">
                    {whiteBgThreshold >= 255 ? 'Tự động' : `≥ ${whiteBgThreshold}`}
                  </span>
                </div>
                <input
                  type="range"
                  min="200"
                  max="255"
                  step="1"
                  value={whiteBgThreshold}
                  onChange={(e) => setWhiteBgThreshold(parseInt(e.target.value, 10))}
                  className="w-full accent-[#087F5B]"
                />
              </div>

              {manualEditTool === MANUAL_EDIT_TOOLS.MERGE_STICKER && (
                <div className="flex flex-col gap-2 bg-purple-50/60 border border-purple-200 rounded-lg p-2">
                  <div className="text-[10px] text-purple-800 font-medium leading-snug">
                    Click trực tiếp vào các tem trên ảnh (hoặc bấm số bên dưới) để chọn 2+ tem cần gộp ({selectedStickerIndices.length} đang chọn):
                  </div>
                  {contoursMm.length > 1 && (
                    <div className="flex flex-wrap gap-1 max-h-20 overflow-y-auto">
                      {contoursMm.map((poly, idx) => {
                        const cIdx = poly.compIdx !== undefined ? poly.compIdx : idx;
                        const picked = selectedStickerIndices.includes(cIdx);
                        return (
                          <button
                            key={`merge-chip-${cIdx}-${idx}`}
                            type="button"
                            onClick={() =>
                              setSelectedStickerIndices((prev) =>
                                prev.includes(cIdx) ? prev.filter((id) => id !== cIdx) : [...prev, cIdx]
                              )
                            }
                            className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold cursor-pointer transition-colors ${picked
                              ? 'bg-purple-600 text-white shadow-2xs'
                              : 'bg-white border border-purple-200 text-slate-700 hover:bg-purple-100'
                              }`}
                          >
                            #{idx + 1}{picked ? ' ✓' : ''}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={selectedStickerIndices.length < 2}
                      onClick={() => {
                        if (selectedStickerIndices.length < 2) return;
                        pushEditUndoSnapshot();
                        setMergedGroups((prev) => [...prev, [...selectedStickerIndices]]);
                        setSelectedStickerIndices([]);
                      }}
                      className="flex-1 py-1 px-2 rounded-lg bg-purple-600 hover:bg-purple-700 disabled:bg-slate-200 disabled:text-slate-400 text-white text-[10px] font-bold cursor-pointer"
                    >
                      🔗 Gộp {selectedStickerIndices.length} tem đã chọn
                    </button>
                    {selectedStickerIndices.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSelectedStickerIndices([])}
                        className="py-1 px-2 rounded-lg bg-white border border-slate-300 text-slate-600 text-[10px] font-bold cursor-pointer"
                      >
                        Bỏ chọn
                      </button>
                    )}
                    {mergedGroups.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          pushEditUndoSnapshot();
                          setMergedGroups([]);
                        }}
                        className="py-1 px-2 rounded-lg bg-white border border-rose-300 text-rose-600 text-[10px] font-bold cursor-pointer"
                      >
                        Hủy gộp ({mergedGroups.length})
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Accordion Header: THIẾT LẬP BÙ XÉN (Xem lại / chỉnh sửa ⌄) */}
          <button
            onClick={() => setSettingsOpen((v) => !v)}
            className="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-xs font-bold text-slate-800 cursor-pointer"
          >
            <span>THIẾT LẬP BÙ XÉN</span>
            <span className="text-[11px] font-semibold text-slate-500">
              {settingsOpen ? 'Thu gọn ⌃' : 'Xem lại / chỉnh sửa ⌄'}
            </span>
          </button>

          {settingsOpen && (
            <div className="flex flex-col gap-3 px-0.5">
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-bold text-slate-600">
                    Kích thước toàn khổ file (mm) &amp; DPI
                  </span>
                  <button
                    type="button"
                    onClick={() => setLockSizeAspect((v) => !v)}
                    className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold transition-colors ${lockSizeAspect
                      ? 'bg-[#E6F4EF] border-[#087F5B]/30 text-[#087F5B]'
                      : 'bg-slate-50 border-slate-200 text-slate-500'
                      }`}
                    title="Khóa tỉ lệ ngang/dọc theo ảnh gốc khi đổi kích thước khổ"
                  >
                    {lockSizeAspect ? '🔒 Khóa tỉ lệ' : '🔓 Tự do'}
                  </button>
                </div>
                {sourceType === 'image' && renderedCanvas && (
                  <div className="flex flex-col gap-1 p-2 rounded-lg bg-slate-50 border border-slate-200 text-[10px]">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="font-semibold text-slate-700">
                        DPI / PPI ({renderedCanvas.width}×{renderedCanvas.height} px):
                      </span>
                      <div className="flex items-center gap-1">
                        {[150, 300, 600].map((presetDpi) => (
                          <button
                            key={presetDpi}
                            type="button"
                            onClick={() => {
                              const info = resolvePngDpiAndDimensions({
                                widthPx: renderedCanvas.width,
                                heightPx: renderedCanvas.height,
                                userDpi: presetDpi,
                              });
                              setActualDpi(presetDpi);
                              setDpiReport(info);
                              setSizeMm({
                                w: Math.max(10, Math.round(info.widthMm * 10) / 10),
                                h: Math.max(10, Math.round(info.heightMm * 10) / 10),
                              });
                            }}
                            className={`px-1.5 py-0.5 rounded border font-mono font-bold cursor-pointer ${Math.abs(actualDpi - presetDpi) <= 2
                              ? 'bg-[#087F5B] border-[#087F5B] text-white'
                              : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-100'
                              }`}
                          >
                            {presetDpi}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="text-[9.5px] text-slate-500 leading-snug">
                      {dpiReport?.dpiSource === 'embedded_metadata'
                        ? `✓ Khổ ảnh gốc theo chuẩn ${actualDpi} DPI`
                        : dpiReport?.dpiSource === 'user_explicit'
                          ? `✓ Đang tính theo ${actualDpi} DPI (${Number(sizeMm.w).toFixed(1)}×${Number(sizeMm.h).toFixed(1)} mm)`
                          : `Đang tính khổ mặc định ${Number(sizeMm.w).toFixed(1)}×${Number(sizeMm.h).toFixed(1)} mm (${actualDpi} DPI) — đổi Rộng/Cao bên dưới nếu muốn in cỡ khác`}
                    </div>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <div className="flex flex-col gap-0.5">
                    <label className="text-[10px] text-slate-500">Rộng khổ (mm)</label>
                    <input
                      type="number"
                      min="10"
                      max="5000"
                      step="0.1"
                      value={sizeDraft.w !== null ? sizeDraft.w : Math.round(Number(sizeMm.w || 10) * 100) / 100}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setSizeDraft((d) => ({ ...d, w: raw }));
                        const parsed = parseFloat(raw);
                        if (Number.isFinite(parsed) && parsed >= 10 && parsed <= 5000) {
                          setSizeMm((s) => {
                            const ratio = renderedCanvas && renderedCanvas.width > 0
                              ? renderedCanvas.height / renderedCanvas.width
                              : (s.h || 1) / Math.max(1, s.w || 1);
                            const nextH = lockSizeAspect ? Math.max(10, Math.min(5000, Math.round(parsed * ratio * 10) / 10)) : s.h;
                            return { ...s, w: Math.round(parsed * 100) / 100, h: nextH };
                          });
                        }
                      }}
                      onBlur={() => {
                        if (sizeDraft.w !== null) {
                          const parsed = parseFloat(sizeDraft.w);
                          const clamped = Number.isFinite(parsed) ? Math.max(10, Math.min(5000, Math.round(parsed * 100) / 100)) : sizeMm.w;
                          setSizeMm((s) => {
                            const ratio = renderedCanvas && renderedCanvas.width > 0
                              ? renderedCanvas.height / renderedCanvas.width
                              : (s.h || 1) / Math.max(1, s.w || 1);
                            const nextH = lockSizeAspect ? Math.max(10, Math.min(5000, Math.round(clamped * ratio * 10) / 10)) : s.h;
                            return { ...s, w: clamped, h: nextH };
                          });
                        }
                        setSizeDraft({ w: null, h: null });
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur();
                      }}
                      className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                    />
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <label className="text-[10px] text-slate-500">Cao khổ (mm)</label>
                    <input
                      type="number"
                      min="10"
                      max="5000"
                      step="0.1"
                      value={sizeDraft.h !== null ? sizeDraft.h : Math.round(Number(sizeMm.h || 10) * 100) / 100}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setSizeDraft((d) => ({ ...d, h: raw }));
                        const parsed = parseFloat(raw);
                        if (Number.isFinite(parsed) && parsed >= 10 && parsed <= 5000) {
                          setSizeMm((s) => {
                            const ratio = renderedCanvas && renderedCanvas.height > 0
                              ? renderedCanvas.width / renderedCanvas.height
                              : (s.w || 1) / Math.max(1, s.h || 1);
                            const nextW = lockSizeAspect ? Math.max(10, Math.min(5000, Math.round(parsed * ratio * 10) / 10)) : s.w;
                            return { ...s, w: nextW, h: Math.round(parsed * 100) / 100 };
                          });
                        }
                      }}
                      onBlur={() => {
                        if (sizeDraft.h !== null) {
                          const parsed = parseFloat(sizeDraft.h);
                          const clamped = Number.isFinite(parsed) ? Math.max(10, Math.min(5000, Math.round(parsed * 100) / 100)) : sizeMm.h;
                          setSizeMm((s) => {
                            const ratio = renderedCanvas && renderedCanvas.height > 0
                              ? renderedCanvas.width / renderedCanvas.height
                              : (s.w || 1) / Math.max(1, s.h || 1);
                            const nextW = lockSizeAspect ? Math.max(10, Math.min(5000, Math.round(clamped * ratio * 10) / 10)) : s.w;
                            return { ...s, w: nextW, h: clamped };
                          });
                        }
                        setSizeDraft({ w: null, h: null });
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur();
                      }}
                      className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                    />
                  </div>
                </div>
                <div className="flex items-center gap-1 flex-wrap">
                  <span className="text-[9px] text-slate-400">Khổ nhanh:</span>
                  {[
                    { label: 'A5 (148×210)', w: 148, h: 210 },
                    { label: 'A4 (210×297)', w: 210, h: 297 },
                    { label: 'A3 (297×420)', w: 297, h: 420 },
                  ].map((p) => {
                    const isLandscape = renderedCanvas && renderedCanvas.width > renderedCanvas.height;
                    const pw = isLandscape ? p.h : p.w;
                    const ph = isLandscape ? p.w : p.h;
                    return (
                      <button
                        key={p.label}
                        type="button"
                        onClick={() => {
                          setSizeDraft({ w: null, h: null });
                          setSizeMm({ w: pw, h: ph });
                        }}
                        className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-[#E6F4EF] hover:text-[#087F5B] text-[9px] font-semibold text-slate-600 transition-colors"
                      >
                        {p.label.split(' ')[0]}
                      </button>
                    );
                  })}
                </div>
              </div>

              {subMode === 'contour' ? (
                <div className="flex flex-col gap-3 pt-2 border-t border-slate-100">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-800 whitespace-nowrap">Chỉnh đường bế (CutContour)</span>
                    {renderedCanvas && (
                      <span className="px-2 py-0.5 rounded-full bg-[#E6F4EF] text-[#087F5B] text-[10px] font-bold whitespace-nowrap shrink-0">
                        Đã nhận diện {contoursMm.length} tem
                      </span>
                    )}
                  </div>

                  {/* Per-Sticker Selector Chips: Chỉnh chung Tất cả vs Chỉnh riêng từng tem (#1..#N) */}
                  {contoursMm.length > 1 && (
                    <div className="flex flex-col gap-1.5 bg-slate-50 border border-slate-200 rounded-xl p-2">
                      <div className="flex items-center justify-between text-[10px]">
                        <span className="font-bold text-slate-600">CHỌN TEM ĐỂ CHỈNH RIÊNG:</span>
                        {Object.keys(perStickerOverrides).length > 0 && (
                          <button
                            onClick={() => {
                              setPerStickerOverrides({});
                              setSelectedStickerIdx(null);
                            }}
                            className="text-rose-600 hover:underline font-semibold cursor-pointer"
                          >
                            Reset riêng
                          </button>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1 max-h-20 overflow-y-auto">
                        <button
                          onClick={() => setSelectedStickerIdx(null)}
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-bold cursor-pointer ${selectedStickerIdx === null
                            ? 'bg-[#146C53] text-white'
                            : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                            }`}
                        >
                          Tất cả ({contoursMm.length})
                        </button>
                        {contoursMm.map((poly, idx) => {
                          const cIdx = poly.compIdx !== undefined ? poly.compIdx : idx;
                          const hasOvr = Boolean(perStickerOverrides[cIdx]);
                          const isSel = selectedStickerIdx === cIdx;
                          return (
                            <button
                              key={cIdx}
                              onClick={() => setSelectedStickerIdx(isSel ? null : cIdx)}
                              className={`px-2 py-0.5 rounded-lg text-[10px] font-mono font-bold cursor-pointer ${isSel
                                ? 'bg-purple-600 text-white shadow-2xs'
                                : hasOvr
                                  ? 'bg-purple-50 border border-purple-300 text-purple-700'
                                  : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                                }`}
                            >
                              #{idx + 1}
                            </button>
                          );
                        })}
                      </div>

                      {selectedStickerIdx !== null && (
                        <div className="mt-1 pt-1.5 border-t border-purple-200/80 bg-purple-50/60 rounded-lg p-2 flex flex-col gap-2">
                          <div className="flex items-center justify-between">
                            <span className="text-[11px] font-extrabold text-purple-800">
                              🎯 Đang chỉnh riêng Tem #{contoursMm.findIndex((p, i) => (p.compIdx ?? i) === selectedStickerIdx) + 1}
                            </span>
                            <button
                              onClick={() => {
                                pushEditUndoSnapshot();
                                setPerStickerOverrides((prev) => ({
                                  ...prev,
                                  [selectedStickerIdx]: { ...(prev[selectedStickerIdx] || {}), hidden: true },
                                }));
                                setSelectedStickerIdx(null);
                              }}
                              className="px-2 py-0.5 rounded bg-rose-100 hover:bg-rose-200 text-rose-700 text-[10px] font-bold cursor-pointer"
                            >
                              🗑️ Ẩn tem này
                            </button>
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            <div className="flex flex-col gap-0.5">
                              <label className="text-[10px] text-purple-700 font-semibold">Khung riêng tem này</label>
                              <select
                                value={perStickerOverrides[selectedStickerIdx]?.shapeMode || 'default'}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setPerStickerOverrides((prev) => ({
                                    ...prev,
                                    [selectedStickerIdx]: { ...(prev[selectedStickerIdx] || {}), shapeMode: val },
                                  }));
                                }}
                                className="bg-white border border-purple-300 rounded-lg px-2 py-1 text-[11px] font-semibold text-slate-800"
                              >
                                <option value="default">Theo mặc định chung</option>
                                <option value="auto">Tự do (Freeform)</option>
                                <option value="rounded_rect">Chữ nhật bo góc chuẩn</option>
                                <option value="rect">Chữ nhật vuông</option>
                                <option value="circle">Hình tròn</option>
                                <option value="oval">Hình Oval</option>
                              </select>
                            </div>
                            <div className="flex flex-col gap-0.5">
                              <label className="text-[10px] text-purple-700 font-semibold">Offset riêng (mm)</label>
                              <input
                                type="number"
                                min="-1.5"
                                max="6"
                                step="0.25"
                                placeholder={`${offsetMm}`}
                                value={
                                  perStickerOverrides[selectedStickerIdx]?.offsetMm !== undefined
                                    ? perStickerOverrides[selectedStickerIdx].offsetMm
                                    : ''
                                }
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setPerStickerOverrides((prev) => ({
                                    ...prev,
                                    [selectedStickerIdx]: {
                                      ...(prev[selectedStickerIdx] || {}),
                                      offsetMm: val === '' ? undefined : parseFloat(val),
                                    },
                                  }));
                                }}
                                className="bg-white border border-purple-300 rounded-lg px-2 py-1 text-[11px] font-mono text-slate-800"
                              />
                            </div>
                          </div>
                          {contoursMm.length > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                const masterIdx = contoursMm.findIndex(
                                  (p, i) => (p.compIdx ?? i) === selectedStickerIdx
                                );
                                if (masterIdx < 0) return;
                                const stamped = applyMasterCutToCongruentCopiesMm(contoursMm, masterIdx, {
                                  sizeToleranceMm: 1.2,
                                });
                                if (stamped.appliedIndices.length > 0) {
                                  pushEditUndoSnapshot();
                                  const nextApproved = { ...approvedCustomCuts };
                                  for (const idx of [masterIdx, ...stamped.appliedIndices]) {
                                    const poly = stamped.contours[idx];
                                    const key = poly?.compIdx !== undefined ? poly.compIdx : idx;
                                    const ser = serializeApprovedCustomCut(poly);
                                    if (ser) nextApproved[key] = ser;
                                  }
                                  setApprovedCustomCuts(nextApproved);
                                }
                              }}
                              className="w-full py-1 px-2 rounded-lg bg-white hover:bg-purple-100 border border-purple-300 text-purple-800 text-[10px] font-bold cursor-pointer"
                            >
                              📐 Áp dụng khuôn này cho các bản sao cùng mẫu
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Controls unified above in CHỈNH ĐƯỜNG BẾ & BÙ XÉN — keep only geometry verification below */}

                  {contoursMm.validation && contoursMm.length > 0 && (() => {
                    const v = contoursMm.validation;
                    const ps = v.precisionSummary;
                    const geomOk = v.geometryValid !== undefined ? v.geometryValid : v.valid;
                    const tolOk = v.offsetWithinTolerance !== undefined ? v.offsetWithinTolerance : true;
                    const isCrowdedMultiSheet = geomOk && !tolOk && contoursMm.length > 1;
                    const prodReady =
                      (v.productionReady !== undefined ? v.productionReady : (geomOk && tolOk)) ||
                      isCrowdedMultiSheet;
                    const bleedActive = Boolean(showBleedContour && ps?.enabled);
                    const failedList = ps?.failedStickers || v.offsetToleranceIssues || [];
                    const friendlyIssues = !geomOk ? dedupeAndHumanizeContourErrors(v.errors || []) : [];

                    const cardClass = prodReady
                      ? 'bg-[#E6F4EF]/70 border-emerald-300 text-[#112A24]'
                      : geomOk && !tolOk
                        ? 'bg-amber-50 border-amber-300 text-amber-950'
                        : 'bg-rose-50 border-rose-300 text-rose-950';
                    const headerTitle = prodReady
                      ? '✓ Đường cắt & tràn nền sẵn sàng'
                      : geomOk && !tolOk
                        ? '⚠ Phần tràn nền sát mép giấy hơi hẹp'
                        : `⚠️ Có ${friendlyIssues.length || 1} cảnh báo đường viền`;
                    const operatorSummary = prodReady
                      ? isCrowdedMultiSheet
                        ? `Đã nhận diện ${v.stickerCount} tem. Các chỗ tem nằm sát nhau sẽ tự bung đủ ${Number(bleedOffsetMm).toFixed(2)} mm tràn nền khi Tách trang hoặc Chuyển sang Bình Tem.`
                        : `Đã sẵn sàng sản xuất (${v.stickerCount} tem khớp biên, không chồng lấn).`
                      : geomOk && !tolOk
                        ? `Hình đang nằm sát mép ảnh gốc nên tràn nền mỏng hơn mức ${Number(bleedOffsetMm).toFixed(2)} mm.`
                        : 'Bấm xem vị trí để kiểm tra đường bế hoặc đường tràn nền được báo.';

                    return (
                      <div className={`rounded-xl p-2.5 border text-[11px] flex flex-col gap-1.5 ${cardClass}`}>
                        <div className="font-bold flex items-center justify-between gap-2">
                          <span>{headerTitle}</span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/80 font-bold text-slate-700 shrink-0">
                            {v.stickerCount} tem
                          </span>
                        </div>
                        <div className="text-[11px] leading-snug opacity-90">
                          {operatorSummary}
                        </div>

                        {!geomOk && friendlyIssues.length > 0 && (
                          <div className="flex flex-col gap-1.5 pt-0.5">
                            {friendlyIssues.slice(0, 3).map((issue, idx) => {
                              const sIdx = issue.stickerNum != null ? issue.stickerNum - 1 : -1;
                              const targetPoly = sIdx >= 0 && sIdx < contoursMm.length ? contoursMm[sIdx] : null;
                              const targetComp = targetPoly?.compIdx !== undefined ? targetPoly.compIdx : sIdx;
                              return (
                                <div key={issue.key || idx} className="bg-white/85 rounded-lg p-2 border border-rose-200 flex flex-col gap-1 text-[10.5px] text-slate-800">
                                  <div className="font-bold text-rose-900">{issue.title}</div>
                                  <div className="text-[10px] text-slate-600 leading-snug">{issue.text}</div>
                                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                                    {targetPoly && targetComp >= 0 && (
                                      <button
                                        type="button"
                                        onClick={() => setSelectedStickerIdx(targetComp)}
                                        className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-800 text-[10px] font-bold cursor-pointer"
                                      >
                                        Xem vị trí #{issue.stickerNum}
                                      </button>
                                    )}
                                    {targetPoly && targetComp >= 0 && (issue.actionKind === 'hide_sticker' || issue.code === 'DEGENERATE_FRAGMENT' || issue.code === 'OPEN_CONTOUR') && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setPerStickerOverrides((prev) => ({
                                            ...prev,
                                            [targetComp]: { ...(prev[targetComp] || {}), hidden: true },
                                          }));
                                          if (selectedStickerIdx === targetComp) setSelectedStickerIdx(null);
                                        }}
                                        className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-bold cursor-pointer"
                                      >
                                        Ẩn bỏ mảnh #{issue.stickerNum}
                                      </button>
                                    )}
                                    {issue.actionKind === 'reduce_offset' && offsetMm > 0 && (
                                      <button
                                        type="button"
                                        onClick={() => setOffsetMm((prev) => Math.max(0, Math.round((prev - 0.25) * 100) / 100))}
                                        className="px-2 py-0.5 rounded bg-[#087F5B] hover:bg-[#064E3B] text-white text-[10px] font-bold cursor-pointer"
                                      >
                                        Giảm Offset cắt (-0.25 mm)
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        <details className="pt-1 border-t border-current/15 text-[10px]">
                          <summary className="cursor-pointer font-semibold opacity-80 hover:opacity-100 select-none">
                            Chi tiết kỹ thuật
                          </summary>
                          <div className="mt-1.5 flex flex-col gap-1.5">
                            {prodReady ? (
                              <>
                                <div className="font-mono text-[10px] text-slate-700 leading-relaxed">
                                  • Độ phân giải: {actualDpi} DPI
                                  <br />• {v.closedCount}/{v.stickerCount} đường cắt khép kín
                                  {bleedActive ? (
                                    <>
                                      <br />• {v.bleedPathCount}/{v.stickerCount} đường tràn nền khép kín
                                    </>
                                  ) : null}
                                  <br />• Tự giao: {(v.selfIntersections || 0) + (v.bleedSelfIntersections || 0)} · Chạm nhau:{' '}
                                  {(v.collisions?.length || 0) === 0 ? '0' : `${v.collisions.length} cặp`}
                                </div>

                                {bleedActive && ps && (
                                  <div className="pt-1 border-t border-emerald-200/80 font-mono text-[10px] text-slate-700 leading-relaxed">
                                    <div className="font-sans font-bold text-[10px] text-[#146C53] mb-0.5">
                                      Độ rộng tràn nền ({ps.passedCount}/{ps.totalCount} tem đủ độ rộng trên tờ gốc):
                                    </div>
                                    • Cài đặt: +{Number(ps.targetMm).toFixed(2)} mm
                                    <br />• Nhỏ nhất trên tờ gốc: {ps.minDistMm != null ? Number(ps.minDistMm).toFixed(2) : '—'} mm · TB:{' '}
                                    {ps.avgDistMm != null ? Number(ps.avgDistMm).toFixed(2) : '—'} mm
                                  </div>
                                )}
                              </>
                            ) : geomOk && !tolOk ? (
                              <>
                                <div className="font-mono text-[10px] text-amber-900 font-semibold">
                                  Độ rộng tràn nền nhỏ nhất: {ps?.minDistMm != null ? Number(ps.minDistMm).toFixed(2) : '—'} / {Number(ps?.targetMm ?? bleedOffsetMm).toFixed(2)} mm · {actualDpi} DPI
                                </div>
                                {failedList.length > 0 && (
                                  <div className="flex flex-col gap-1 bg-white/75 rounded-lg p-1.5 border border-amber-200 font-mono text-[10px] text-amber-950">
                                    {failedList.slice(0, 4).map((item) => (
                                      <div key={item.sticker} className="leading-snug">
                                        <span className="font-bold">Tem #{item.sticker}</span>: Cần {Number(item.targetMm).toFixed(2)} mm · Hiện tại{' '}
                                        <span className="font-bold text-rose-700">{Number(item.minDistMm).toFixed(2)} mm</span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </>
                            ) : (
                              <>
                                <div className="font-mono text-[10px] text-rose-900 leading-relaxed">
                                  • Độ phân giải: {actualDpi} DPI · {v.closedCount}/{v.stickerCount} đường cắt khép kín
                                  <br />• Tự giao: {(v.selfIntersections || 0) + (v.bleedSelfIntersections || 0)} · Chạm nhau:{' '}
                                  {(v.collisions?.length || 0) === 0 ? '0' : `${v.collisions.length} cặp`}
                                </div>
                                {v.errors?.length > 0 && (
                                  <div className="bg-white/75 rounded-lg p-1.5 border border-rose-200 font-mono text-[9.5px] text-rose-900 leading-snug">
                                    {v.errors.slice(0, 3).map((msg, i) => (
                                      <div key={i}>• {msg}</div>
                                    ))}
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        </details>
                      </div>
                    );
                  })()}

                  <label className="flex items-center gap-2 text-[11px] text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      className="accent-[#146C53]"
                      checked={ignoreCornerMarks}
                      onChange={(e) => setIgnoreCornerMarks(e.target.checked)}
                    />
                    Bỏ qua 4 boong góc khi dò tem
                  </label>
                </div>
              ) : (
                <div className="flex flex-col gap-3 pt-2 border-t border-slate-100">
                  <span className="text-xs font-bold text-slate-800">Thiết lập bù tràn lề 4 cạnh</span>
                  <div className="flex flex-col gap-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-slate-600">Độ rộng bù xén (Bleed)</span>
                      <span className="font-mono font-bold text-[#146C53]">{bleedAllMm} mm</span>
                    </div>
                    <input
                      type="range"
                      min="0.5"
                      max="6"
                      step="0.5"
                      value={bleedAllMm}
                      onChange={(e) => setBleedAllMm(parseFloat(e.target.value))}
                      className="w-full accent-[#146C53]"
                    />
                  </div>

                  <div className="grid grid-cols-4 gap-1.5 text-[11px]">
                    {[
                      ['top', '↑ Trên'],
                      ['bottom', '↓ Dưới'],
                      ['left', '← Trái'],
                      ['right', '→ Phải'],
                    ].map(([k, lbl]) => (
                      <button
                        key={k}
                        onClick={() => setBleedEdges((prev) => ({ ...prev, [k]: !prev[k] }))}
                        className={`py-1.5 rounded-lg border font-semibold cursor-pointer ${bleedEdges[k]
                          ? 'bg-[#E6F4EF] border-[#146C53] text-[#146C53]'
                          : 'bg-slate-50 border-slate-200 text-slate-400'
                          }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-col gap-1">
                    <label className="text-[10px] text-slate-500">Thuật toán bù mép</label>
                    <select
                      value={fillMode}
                      onChange={(e) => setFillMode(e.target.value)}
                      className="bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs font-semibold"
                    >
                      <option value="mirror">Phản chiếu mép (Mirror — Đẹp nhất cho ảnh)</option>
                      <option value="stretch">Kéo giãn mép (Edge Stretch)</option>
                      <option value="solid">Đổ màu trơn</option>
                    </select>
                  </div>

                  {fillMode === 'solid' && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-600">Màu nền bù:</span>
                      <input
                        type="color"
                        value={solidColorHex}
                        onChange={(e) => setSolidColorHex(e.target.value)}
                        className="w-10 h-7 rounded border border-slate-200 cursor-pointer"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Phase 2 Green Handoff Card: Nguồn nhận diện -> Duyệt đường bế -> Bình tem V1 */}
          {renderedCanvas && contoursMm.length > 0 && !contourProvenance.requiresUserConfirmation && (
            <div className="rounded-2xl border border-emerald-200 bg-[#E6F4EF]/55 p-3 flex flex-col gap-2.5 mt-1">
              <div className="flex items-start gap-2">
                <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${isContourApproved ? 'bg-[#087F5B] text-white' : 'bg-emerald-100 text-[#146C53]'}`}>
                  ✓
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-bold text-[#146C53]">
                    {isContourApproved
                      ? `Đã duyệt đường bế (${contoursMm.length} tem)`
                      : `Đã nhận diện ${contoursMm.length} tem · Bleed ${showBleedContour ? Number(bleedOffsetMm).toFixed(1) : '0.0'} mm`}
                  </div>
                  <div className="text-[10.5px] font-mono text-slate-600 mt-0.5">
                    {Number(sizeMm.w || 0).toFixed(1)}×{Number(sizeMm.h || 0).toFixed(1)} mm · {actualDpi} DPI
                    {dpiReport?.source === 'embedded_phys' ? ' (DPI gốc)' : ' (DPI tạm tính)'}
                  </div>
                </div>
              </div>

              {!isContourApproved && (
                <button
                  type="button"
                  data-testid="approve-cutline-btn"
                  onClick={() => setApprovedContourSig(currentContourApprovalSig)}
                  disabled={loading || contoursMm.length === 0}
                  className="w-full py-2 px-3 rounded-xl bg-[#087F5B] hover:bg-[#064E3B] text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shadow-xs transition-colors"
                >
                  <span>✓ Duyệt đường bế ({contoursMm.length} tem · Bleed {showBleedContour ? Number(bleedOffsetMm).toFixed(1) : '0'} mm)</span>
                </button>
              )}

              {sourceType === 'pdf' && totalPdfPages > 1 && (() => {
                const allPageNums = Array.from({ length: totalPdfPages }, (_, i) => i + 1);
                const counts = { ready: 0, cutOnly: 0, loaded: 0, invalid: 0 };
                for (const p of allPageNums) {
                  const st = getEffectivePageStage(pageStates[p], currentBleedSig);
                  if (st === PAGE_STAGE.BLEED_READY) counts.ready++;
                  else if (st === PAGE_STAGE.CUT_READY) counts.cutOnly++;
                  else if (st === PAGE_STAGE.NO_CUT || st === PAGE_STAGE.ERROR) counts.invalid++;
                  else counts.loaded++;
                }
                const needBatchCount = counts.loaded + counts.cutOnly;
                const batchBtnLabel =
                  counts.loaded === 0 && counts.cutOnly > 0
                    ? `Cập nhật bù xén (${counts.cutOnly} trang)`
                    : `Bóc tách tất cả (${totalPdfPages} trang)`;
                return (
                  <div className="flex flex-col gap-2 text-[11px] bg-white/90 border border-emerald-200 rounded-lg px-2.5 py-2">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="font-bold text-slate-700">
                        Trạng thái từng trang ({counts.ready}/{totalPdfPages} trang sẵn sàng)
                      </span>
                      {batchProgress ? (
                        <button
                          type="button"
                          onClick={() => { batchCancelRef.current = true; }}
                          className="px-2 py-0.5 rounded bg-rose-100 hover:bg-rose-200 text-rose-800 text-[10px] font-bold cursor-pointer"
                        >
                          Dừng
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={loading || needBatchCount === 0}
                          onClick={() => runBatchProcessPages(allPageNums)}
                          className="px-2 py-0.5 rounded bg-[#146C53] hover:bg-[#0f5440] disabled:bg-slate-200 disabled:text-slate-500 text-white text-[10px] font-bold cursor-pointer"
                        >
                          {needBatchCount === 0 ? 'Đã bóc đủ' : batchBtnLabel}
                        </button>
                      )}
                    </div>

                    {batchProgress && (
                      <div className="flex flex-col gap-1">
                        <div className="flex justify-between text-[10px] text-emerald-800 font-semibold">
                          <span>{batchProgress.stageText}</span>
                          <span>{batchProgress.current}/{batchProgress.total}</span>
                        </div>
                        <div className="w-full h-1.5 bg-emerald-100 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-[#146C53] transition-all"
                            style={{ width: `${Math.round((batchProgress.current / Math.max(1, batchProgress.total)) * 100)}%` }}
                          />
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-4 gap-1">
                      {allPageNums.map((p) => {
                        const rec = pageStates[p];
                        const st = getEffectivePageStage(rec, currentBleedSig);
                        const meta = PAGE_STAGE_META[st] || PAGE_STAGE_META[PAGE_STAGE.PDF_LOADED];
                        const isActive = p === activePdfPage;
                        const pillCls =
                          meta.tone === 'emerald'
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                            : meta.tone === 'amber'
                              ? 'bg-amber-50 border-amber-300 text-amber-800'
                              : meta.tone === 'sky'
                                ? 'bg-sky-50 border-sky-300 text-sky-800'
                                : meta.tone === 'rose'
                                  ? 'bg-rose-50 border-rose-300 text-rose-700'
                                  : 'bg-slate-50 border-slate-200 text-slate-500';
                        return (
                          <button
                            key={p}
                            type="button"
                            disabled={loading}
                            title={`Trang ${p}: ${meta.label}${rec?.contourCount ? ` (${rec.contourCount} tem)` : ''}${rec?.errorMessage ? ` — ${rec.errorMessage}` : ''}`}
                            onClick={() => pdfBytesRef.current && renderPdfPageAt(pdfBytesRef.current, p)}
                            className={`px-1.5 py-1 rounded border text-[10px] text-left transition-all cursor-pointer ${pillCls} ${isActive ? 'ring-2 ring-[#146C53] font-bold' : ''}`}
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-bold">T{p}</span>
                              {rec?.contourCount > 0 && <span className="text-[9px] opacity-80">{rec.contourCount}</span>}
                            </div>
                            <div className="text-[9px] truncate">{meta.shortLabel}</div>
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-slate-100">
                      <span className="font-semibold text-slate-700">Trang chuyển (1–{totalPdfPages}):</span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setHandoffPageExpr(String(activePdfPage))}
                          className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-semibold cursor-pointer"
                        >
                          Trang {activePdfPage}
                        </button>
                        <button
                          type="button"
                          onClick={() => setHandoffPageExpr(`1-${totalPdfPages}`)}
                          className="px-1.5 py-0.5 rounded bg-emerald-100 hover:bg-emerald-200 text-emerald-800 text-[10px] font-bold cursor-pointer"
                        >
                          Tất cả
                        </button>
                      </div>
                    </div>
                    <input
                      type="text"
                      value={handoffPageExpr}
                      onChange={(e) => setHandoffPageExpr(e.target.value)}
                      placeholder={`VD: 1-7, 1,3,5 (để trống = trang ${activePdfPage})`}
                      className="w-full bg-white border border-slate-200 rounded px-2 py-1 text-[11px] font-mono text-slate-800 focus:outline-none focus:border-[#146C53]"
                    />

                    {handoffWarning && (
                      <div className="rounded bg-amber-50 border border-amber-300 px-2 py-1.5 text-[10px] text-amber-900 leading-snug">
                        <span className="font-bold">Cảnh báo trang chưa xử lý / bỏ qua:</span> {handoffWarning}
                      </div>
                    )}
                  </div>
                );
              })()}

              {(() => {
                const triggerV1Handoff = async (useFreeformNest = false) => {
                  if (!renderedCanvas || contoursMm.length === 0) return;
                  setLoading(true);
                  setError('');
                  setHandoffWarning('');
                  try {
                    const applyBleedFill = showBleedContour && bleedOffsetMm > 0 && contourBleedFillMode !== 'off';
                    const effBleedMm = showBleedContour ? bleedOffsetMm : 0;

                    // Parse flexible page expression: '', 'all', '1', '1-7', '1,3,5-7'
                    const parsePageExpr = (expr, maxP, curP) => {
                      const raw = String(expr || '').trim().toLowerCase();
                      if (!raw) return [curP];
                      if (raw === 'all' || raw === '*') return Array.from({ length: maxP }, (_, i) => i + 1);
                      const set = new Set();
                      for (const part of raw.split(/[,;\s]+/).filter(Boolean)) {
                        const range = part.match(/^(\d+)\s*-\s*(\d+)$/);
                        if (range) {
                          const a = Math.max(1, Math.min(maxP, parseInt(range[1], 10)));
                          const b = Math.max(1, Math.min(maxP, parseInt(range[2], 10)));
                          const lo = Math.min(a, b), hi = Math.max(a, b);
                          for (let p = lo; p <= hi; p++) set.add(p);
                        } else if (/^\d+$/.test(part)) {
                          const p = parseInt(part, 10);
                          if (p >= 1 && p <= maxP) set.add(p);
                        }
                      }
                      const arr = Array.from(set).sort((a, b) => a - b);
                      if (arr.length === 0) throw new Error(`Dải trang "${expr}" không hợp lệ (chỉ nhận từ 1 đến ${maxP}).`);
                      return arr;
                    };

                    const targetPages =
                      sourceType === 'pdf' && totalPdfPages > 1
                        ? parsePageExpr(handoffPageExpr, totalPdfPages, activePdfPage)
                        : [activePdfPage];

                    if (
                      sourceType === 'pdf' &&
                      totalPdfPages > 1 &&
                      (targetPages.length > 1 || targetPages[0] !== activePdfPage) &&
                      pdfBytesRef.current &&
                      typeof onSendV1StickersToImpose === 'function'
                    ) {
                      const part = partitionPagesForHandoff({
                        targetPages,
                        pageStates,
                        pageCacheMap: pdfPageCacheRef.current,
                        currentBleedSignature: currentBleedSig,
                        fileSignature: pdfFileSigRef.current,
                      });

                      if (part.warningMessage) {
                        setHandoffWarning(part.warningMessage);
                      }

                      if (part.readyPages.length === 0) {
                        throw new Error(
                          `Chưa có trang nào trong dải [${targetPages.join(', ')}] đạt BLEED Ready. Hãy bấm "Bóc tách tất cả (${totalPdfPages} trang)" trước khi chuyển sang Bình Tem.`
                        );
                      }

                      onSendV1StickersToImpose({billingFeature:{...bleedFeature,split:inputMode!=='single'&&contoursMm.length>1},
                        pages: part.readyPages,
                        cleanArtworkCanvas: part.readyPages[0].cleanArtworkCanvas,
                        cleanArtworkBytes: part.readyPages[0].cleanArtworkBytes,
                        sourceSizeMm: part.readyPages[0].sourceSizeMm,
                        contoursMm: part.readyPages[0].contoursMm,
                        bleedOffsetMm: effBleedMm,
                        contourProvenance: part.readyPages[0].contourProvenance,
                        sourceFileName: sourceFile?.name || 'tem',
                        handoffWarning: part.warningMessage || null,
                        preferredLayout: useFreeformNest ? 'nesting' : 'optimal',
                        multiShapeTrueNest: useFreeformNest,
                      });
                      return;
                    }

                    const paddedHandoff = buildPaddedHandoffCanvasAndContours(
                      printArtworkCanvas || renderedCanvas,
                      effectiveTransparentArtworkCanvas || transparentArtworkCanvas,
                      sizeMm,
                      contoursMm,
                      {
                        applyBleedFill,
                        mode: contourBleedFillMode,
                        solidColorHex: contourBleedColorHex,
                        perStickerColors: resolvedPerStickerColors,
                        bleedOffsetMm: effBleedMm,
                      }
                    );
                    const blob = await new Promise((resolve) => paddedHandoff.canvas.toBlob(resolve, 'image/png'));
                    if (!blob) throw new Error('Không thể xuất PNG artwork sạch để chuyển sang Bình Tem.');
                    const cleanArtworkBytes = new Uint8Array(await blob.arrayBuffer());
                    const samplePdf = sourceType === 'image' && typeof onSendV1StickersToImpose === 'function'
                      ? {
                          name: `MauTem_${(sourceFile?.name || 'tem').replace(/\.[^.]+$/, '')}.pdf`,
                          pageCount: contoursMm.length,
                          bytes: await exportIsolatedSplitStickersPdf(
                            printArtworkCanvas || renderedCanvas,
                            sizeMm.w, sizeMm.h, contoursMm, effBleedMm,
                            {
                              applyBleedFill,
                              mode: contourBleedFillMode,
                              bleedOffsetMm: effBleedMm,
                              solidColorHex: contourBleedColorHex,
                              perStickerColors: resolvedPerStickerColors,
                              requireAllPages: true,
                            },
                          ),
                        }
                      : null;
                    const splitSkuPages =
                      paddedHandoff.contoursMm.length > 1
                        ? paddedHandoff.contoursMm.map((ct, idx) => ({
                            pageNum: idx + 1,
                            label: `Tem #${idx + 1}`,
                            cleanArtworkCanvas: paddedHandoff.canvas,
                            cleanArtworkBytes,
                            sourceSizeMm: paddedHandoff.sizeMm,
                            contoursMm: [ct],
                            flatBleedColors:
                              applyBleedFill &&
                              contourBleedFillMode === 'per_sticker' &&
                              Array.isArray(resolvedPerStickerColors) &&
                              resolvedPerStickerColors[idx]
                                ? [resolvedPerStickerColors[idx]]
                                : null,
                            bleedOffsetMm: effBleedMm,
                          }))
                        : null;
                    if (typeof onSendV1StickersToImpose === 'function') {
                      onSendV1StickersToImpose({billingFeature:{...bleedFeature,split:inputMode!=='single'&&contoursMm.length>1},
                        cleanArtworkCanvas: paddedHandoff.canvas,
                        cleanArtworkBytes,
                        sourceSizeMm: paddedHandoff.sizeMm,
                        contoursMm: paddedHandoff.contoursMm,
                        ...(splitSkuPages ? { pages: splitSkuPages, splitFromSingleSheet: true } : {}),
                        flatBleedColors: applyBleedFill && contourBleedFillMode === 'per_sticker' ? resolvedPerStickerColors : null,
                        bleedOffsetMm: effBleedMm,
                        contourProvenance,
                        sourceFileName: sourceFile?.name || 'tem',
                        samplePdf,
                        preferredLayout: useFreeformNest ? 'nesting' : 'optimal',
                        multiShapeTrueNest: useFreeformNest,
                      });
                    } else {
                      throw new Error('Không tìm thấy luồng Bình Tem Bế.');
                    }
                  } catch (err) {
                    console.error(err);
                    setError(err?.message || 'Không thể chuyển dữ liệu sang Bình Tem Bế.');
                  } finally {
                    setLoading(false);
                  }
                };

                return (
                  <>
                    <button
                      type="button"
                      data-testid="handoff-to-impose-v1-btn"
                      onClick={() => triggerV1Handoff(false)}
                      disabled={loading || contoursMm.length === 0}
                      className={`w-full p-2.5 rounded-xl border flex items-center justify-between gap-2 text-left transition-all cursor-pointer shadow-2xs ${
                        isContourApproved
                          ? 'bg-[#087F5B] hover:bg-[#064E3B] border-[#087F5B] text-white'
                          : 'bg-white hover:bg-emerald-50/60 border-slate-200 hover:border-[#146C53] text-slate-800'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="text-lg shrink-0">✂️</span>
                        <div className="min-w-0">
                          <div className={`text-xs font-bold ${isContourApproved ? 'text-white' : 'text-slate-800'}`}>
                            Chuyển sang Bình Tem Bế
                          </div>
                          <div className={`text-[11px] truncate ${isContourApproved ? 'text-emerald-100' : 'text-slate-500'}`}>
                            {sourceType === 'image' ? 'Tạo PDF từng mẫu rồi chọn cách bình' : 'Mang theo ảnh in, bleed và đường bế vector'}
                          </div>
                        </div>
                      </div>
                    </button>

                    {sourceType === 'pdf' && <button
                      type="button"
                      onClick={() => triggerV1Handoff(true)}
                      disabled={loading || contoursMm.length === 0}
                      title="Tự động xoay & nhét các tem nhỏ chui vào hốc lõm của tem lớn trên lưới Bitboard 2 lớp (CUT + BLEED), bảo toàn 100% đường Bézier gốc"
                      className="w-full p-2.5 rounded-xl bg-white hover:bg-[#E6F4EF] border border-[#087F5B]/40 hover:border-[#087F5B] flex items-center justify-between gap-2 text-left transition-all cursor-pointer shadow-2xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="text-lg shrink-0">🔗</span>
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-[#064E3B]">Bình lồng ghép tự do</div>
                          <div className="text-[11px] text-slate-600 truncate">Lồng khít đa mẫu True-Shape · Nhét hốc trống tối ưu giấy</div>
                        </div>
                      </div>
                      <span className="px-1.5 py-0.5 rounded bg-[#087F5B] text-white text-[9px] font-extrabold whitespace-nowrap shrink-0">
                        TRUE-NEST
                      </span>
                    </button>}
                  </>
                );
              })()}

              {!settingsOpen && (
                <button
                  onClick={() => setSettingsOpen(true)}
                  className="text-[11px] font-semibold text-slate-500 hover:text-[#087F5B] text-center pt-0.5 cursor-pointer"
                >
                  Quay lại chỉnh sửa bù xén
                </button>
              )}
            </div>
          )}
        </div>

        {/* Sticky Bottom Export Bar (always reachable regardless of panel scroll) */}
        <div className="shrink-0 bg-[#F8FAFC] border-t border-[#E2E8F0] p-3 flex flex-col gap-2">
          {subMode === 'contour' ? (
            <div className="flex flex-col gap-2">
              {prepressQaReport && (() => {
                // Hide routine missing-pHYs notice (already shown calmly in Size box) and avoid repeating
                // contour geometry / crowded-sheet bleed messages already handled in the main status card above.
                const hasMainGeomAlert =
                  contoursMm.validation &&
                  (contoursMm.validation.geometryValid === false || contoursMm.validation.valid === false);
                const visibleWarnings = (prepressQaReport.warnings || []).filter(
                  (w) =>
                    w?.code !== 'MISSING_EMBEDDED_DPI' &&
                    !(contoursMm.length > 1 && /Bleed|bù xén|tràn nền/i.test(w?.message || ''))
                );
                const visibleIssues = hasMainGeomAlert
                  ? []
                  : (prepressQaReport.issues || []).filter(
                    (it) => !(contoursMm.length > 1 && /Bleed\s+không\s+đủ|BLEED_DEFICIT/i.test(`${it?.code || ''} ${it?.message || ''}`))
                  );
                const itemsToShow = visibleIssues.length > 0 ? visibleIssues : visibleWarnings;
                if (itemsToShow.length === 0) return null;
                return (
                  <div className={`p-1.5 rounded-md border text-[10px] leading-snug ${visibleIssues.length > 0
                    ? 'bg-rose-50 border-rose-200 text-rose-800'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
                    }`}>
                    <div className="font-bold">
                      {visibleIssues.length > 0 ? '⚠️ Lưu ý trước khi xuất file:' : '💡 Gợi ý chất lượng in:'}
                    </div>
                    {itemsToShow.slice(0, 2).map((item, idx) => {
                      const friendly = humanizeContourValidationIssue(item.message);
                      const displayMsg = friendly.matched ? friendly.text : friendly.text || item.message;
                      return (
                        <div key={idx} className="leading-snug">
                          • {displayMsg}
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
              <div className="flex items-center justify-between gap-1.5 text-[10px]">
                <select
                  value={cutSpotPreset}
                  onChange={(e) => setCutSpotPreset(e.target.value)}
                  className="h-7 flex-1 bg-white border border-[#CBD5E1] rounded px-1.5 text-[10px] font-semibold text-[#17212F]"
                  title="Cấu hình tên Spot Color đường cắt theo máy cắt / phần mềm RIP"
                >
                  {CUT_SPOT_COLOR_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      Spot: {p.spotName}
                    </option>
                  ))}
                  <option value="CUSTOM">Spot: Tùy chỉnh tên...</option>
                </select>
                {cutSpotPreset === 'CUSTOM' && (
                  <input
                    type="text"
                    value={customSpotName}
                    onChange={(e) => setCustomSpotName(e.target.value)}
                    placeholder="Tên Spot RIP"
                    className="h-7 w-24 bg-white border border-[#CBD5E1] rounded px-1.5 text-[10px] font-mono"
                  />
                )}
                <label className="flex items-center gap-1 text-[10px] font-semibold text-[#475569] cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={includeRegMarksOnExport}
                    onChange={(e) => setIncludeRegMarksOnExport(e.target.checked)}
                    className="accent-[#087F5B]"
                  />
                  <span>Boong</span>
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => handleExportStandalonePrintOrCut('PRINT_PDF')}
                  disabled={loading || !renderedCanvas || contoursMm.length === 0}
                  className={`h-9 px-2.5 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${loading || !renderedCanvas || contoursMm.length === 0
                    ? 'bg-[#E2E8F0] text-[#94A3B8] cursor-not-allowed'
                    : 'bg-[#087F5B] hover:bg-[#064E3B] text-white shadow-xs'
                    }`}
                  title="File in PDF sạch: chỉ có Artwork + Bleed tràn nền, không có nét đứt xanh bleed và đường cắt"
                >
                  <PkIcon name="download" className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{loading ? 'Đang xử lý...' : 'Tải File IN (.PDF)'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleExportStandalonePrintOrCut('CUT_AI')}
                  disabled={loading || !renderedCanvas || contoursMm.length === 0}
                  className="h-9 px-2.5 rounded-lg bg-white hover:bg-[#FDF2F8] border border-[#DB2777] text-[#9D174D] text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  title="File bế .AI thuần vector đường cắt chuẩn Spot Color (khớp 1:1 mm với File In)"
                >
                  <PkIcon name="blade" className="w-3.5 h-3.5 shrink-0 text-[#DB2777]" />
                  <span className="truncate">Tải File BẾ (.AI)</span>
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleExportPdf}
              disabled={loading || !renderedCanvas}
              className={`h-9 px-2.5 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${loading || !renderedCanvas
                ? 'bg-[#E2E8F0] text-[#94A3B8] cursor-not-allowed'
                : 'bg-[#087F5B] hover:bg-[#064E3B] text-white shadow-xs'
                }`}
            >
              <PkIcon name="download" className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{loading ? 'Đang xử lý...' : 'Tải File IN (.PDF)'}</span>
            </button>
          )}
        </div>
      </aside>
    </div>
  );
}
