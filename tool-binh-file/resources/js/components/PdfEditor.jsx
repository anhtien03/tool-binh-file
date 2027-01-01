import LicensePanel from './LicensePanel.jsx';
import { archiveStickerPages, restoreStickerPages } from '../engine/projectStickerPages.js';
import { useWorkspaceFocus } from '../hooks/useWorkspaceFocus.js';
import { accessDialog, desktop, saveAnchor, saveBatch, saveFile } from '../engine/desktopExport.js';
import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import PdfCanvasPreview from './PdfCanvasPreview';
import StickerPreflightPanel from './StickerPreflightPanel';
import StickerSampleIntake from './StickerSampleIntake';
import OptimizationProgressCard from './OptimizationProgressCard';
import { buildStickerPreflightReport } from '../engine/stickerSheetPreflight.js';
import {
  describeTwoPagePdfChoice,
  captureStickerReturnSnapshot,
  resolveStickerReturnRestoration,
  formatBleedMetadataNotice,
  buildPreflightLayoutSignature,
  isExportResultStale,
  runSequentialFileExports,
} from '../engine/phase11UxHelpers.js';

const DielineStudio = React.lazy(() => import('./DielineStudio'));
const Book3DViewer = React.lazy(() => import('./Book3DViewer'));
const FilePrepStudio = React.lazy(() => import('./FilePrepStudio'));
const PrepressToolsStudio = React.lazy(() => import('./PrepressToolsStudio'));
const TemplateLibrary = React.lazy(() => import('./TemplateLibrary'));
const BleedAndContourStudio = React.lazy(() => import('./BleedAndContourStudio'));
const QuickGuideStudio = React.lazy(() => import('./QuickGuideStudio'));
import {
  FlowPatternPicker,
  BookBindingPicker,
  AlignmentGridPicker,
  MarkShapePicker,
  SafeZoneCornerPicker,
  StudioSwitcherMenu,
  ExportSplitButton,
  QuickStartEmptyState,
  QuickCutPresetCards,
  StickerLayoutCardPicker,
  DuplexFlipDiagram,
  HoverHelpBadge,
} from './VisualControls';
import { PkIcon, PkShortcutsModal } from './PrintKitUI';
import { humanizePrintKitMessage } from '../engine/humanizePrintKitError';
import { COLOR_TARGET_MODES } from '../engine/pdfColorEngine';
import {
  CMYK_PROFILES,
  convertPdfColorAndImages,
} from '../engine/rasterCmykAndEnhanceEngine';
import {
  clearWorkspaceDocumentCache,
  evictWorkspaceDocumentCacheExcept,
} from '../engine/workspaceDocumentCache';
import { PAPER_SIZES, computeImpositionPlan } from '../engine/impositionEngine';
import { exportImposedPdf, exportStickerPdf, exportStickerCutSvg } from '../engine/pdfExporter';
import {
  buildV1StickerTabPlan,
  exportV1StickerTabOutputs,
  exportV1StickerBatchBundle,
  buildProductionReportV1,
} from '../engine/stickerTabV1Adapter';
import { createStickerPipelineCache } from '../engine/stickerPipelineCache';
import { releaseCheckpointKOutput } from '../engine/checkpointKUiBridge';
import {
  listVisibleMachineProfiles,
  getMachineProfile,
  MARK_COLOR_MODES,
} from '../engine/machineCompatibilityProfiles';
import {
  generateStraightGridCutlines,
  buildStraightGridCutSvg,
  buildExactPontMarkKeepOutBoxes,
  generateDeduplicated1DaoCutlinesFromPlacements,
  computeEnhancedStickerImpositionPlan,
} from '../engine/straightGridCutlineExtension';
import {
  exportLayeredAiFiles,
  exportSopPrintAndCutPair,
} from '../engine/layeredAiExporter';
import {
  SOP_CONSTANTS,
  SOP_MACHINE_IDS,
  SOP_MACHINE_PRESETS,
  DECAL_SUBSTRATE_PRESETS,
  getSopMachinePreset,
  getDecalSubstratePreset,
  resolveSopRules,
  resolveAvitechMarkInsetMm,
  formatProductionFilename,
} from '../engine/digitalDieCutSopEngine';
import {
  SAFE_ZONE_CORNER_STYLES,
  GRAPHTEC_MARGIN_PRESETS,
  computeParametricMarkLayout,
  filterPlacementsBySafeZone,
} from '../engine/parametricMarkGeometry';
import {
  PAIR_VIEW_MODES,
  PARITY_STATUS,
  buildPairThumbnailsModel,
  checkPreviewVsExportParity,
} from '../engine/pairPreviewEngine';
import { ROTATION_MODES, CLUSTER_MODES } from '../engine/smartImpositionPlanner';
import {
  buildDuplexMirrorStickerPdf,
  buildDuplexThroughCutStickerPdf,
  buildDuplexPreviewSheetDescriptor,
  DUPLEX_MIRROR_AXES,
  STICKER_DUPLEX_MODES,
  KNIFE_ROLES,
} from '../engine/duplexStickerExtension';
import {
  assessPdfBleedReadiness,
  applyMirrorBleedToPdfBytes,
} from '../engine/mirrorBleedPdfExtension';
import {
  PRODUCTION_TARGETS,
  PRODUCTION_TARGET_META,
  CAMERACUT_DEVICE_PROFILES,
  buildPackageManifestPreview,
  exportProductionPackage,
} from '../engine/productionPackageExporter';
import {
  QUICK_IMPOSITION_PRESETS,
  splitSheetwisePlatesPdf,
} from '../engine/quickImpositionPresets';
import {
  CARD_FLIP_AXES,
  expandPagesForMultiPart,
  enhanceCommercialCutPlan,
  injectBatchSlipSheetsPdf,
  exportChunkedPdfFiles,
} from '../engine/commercialCutTrimExtension';
import {
  VN_BOOK_PAPER_PRESETS,
  BINDING_GLUE_PRESETS,
  recommendCreepPerSheetMm,
  calculateSpineThicknessMm,
  computeSmythSewnSignatures,
  exportBookletCoverSpreadPdf,
  exportBackToBack180Pdf,
  exportBlankCoverTemplatePdf,
} from '../engine/bookletCoverExtension';
import {
  EXTENDED_BOOKLET_STYLES,
  BROCHURE_FOLD_TYPES,
  BOOKLET_BLEED_MODES,
  CREEP_DIRECTIONS,
  TWO_UP_BOOKLET_MODES,
  computeExtendedBookletPlan,
  exportExtendedBookletPdf,
  computeBookletPageBleedBox,
  applyBooklet3EdgeBleedPdf,
  applyBookletPageNumbersPdf,
  splitBookletBodyAndCoverPdf,
  getDuplexFlipInstruction,
  detectCoverFileIndices,
} from '../engine/bookletImpositionExtension';
import {
  downloadPrintKitProject,
  unpackPrintKitProject,
} from '../engine/projectArchive';
import {
  downloadPresetsJson,
  parsePresetsJsonString,
  mergeImportedPresets,
} from '../engine/presetPortability';
import {
  exportPdfBytesAsRaster,
  RASTER_DPI_OPTIONS,
} from '../engine/rasterSheetExporter';
import {
  cancelActiveComputeWorker,
  isComputeAbortError,
} from '../engine/workerComputeClient';

function StudioSuspenseFallback() {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="studio-suspense-fallback"
      className="flex-1 min-w-0 h-full flex flex-col items-center justify-center gap-2.5 bg-[#F3F5F7] text-[#17212F] select-none"
    >
      <span
        aria-hidden="true"
        className="w-7 h-7 rounded-full border-2 border-[#DDF5EC] border-t-[#087F5B] animate-spin"
      />
      <span className="text-xs font-bold text-[#087F5B]">Đang mở công cụ...</span>
    </div>
  );
}

export default function PdfEditor() {
  // --- Top-Level Navigation ('viewer' | 'library' | 'dieline' | 'namecard' | 'sticker' | 'booklet' | 'bleed' | 'resize' | 'organizer' | 'crop' | 'trimShift' | 'overlay' | 'headerFooter' | 'split' | 'insertPages' | 'pdfOverlay' | 'flipShuffle') ---
  const [activeStudio, selectStudio] = useState('viewer');
  const studioRequest = useRef(0);
  const setActiveStudio = useCallback(async target => {
    const request = ++studioRequest.current;
    if (target !== 'quote') return selectStudio(target);
    const a = desktop && await window.__TAURI_INTERNALS__.invoke('account').catch(() => null);
    if (request !== studioRequest.current) return;
    if (a?.online && a.quoteOwner) selectStudio(target);
    else accessDialog('Báo giá chỉ mở trên PrintKit Desktop với key chính đang trực tuyến.');
  }, []);
  const lastNonGuideStudioRef = useRef('viewer');
  useEffect(() => {
    if (activeStudio && activeStudio !== 'guide') {
      lastNonGuideStudioRef.current = activeStudio;
    }
  }, [activeStudio]);
  const [selectedTemplateId, setSelectedTemplateId] = useState('ste');
  const [toolSearch, setToolSearch] = useState('');
  const [showSettingsPanel, setShowSettingsPanel] = useState(true);
  const [showPagesSidebar, setShowPagesSidebar] = useState(true);
  const [isToolRailCollapsed, setIsToolRailCollapsed] = useState(true);
  const { isFocusMode, toggleFocusMode } = useWorkspaceFocus({
    isToolRailCollapsed, showSettingsPanel, showPagesSidebar,
    setIsToolRailCollapsed, setShowSettingsPanel, setShowPagesSidebar,
  });
  const [studioMenuOpen, setStudioMenuOpen] = useState(false);
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const [inspectorTab, setInspectorTab] = useState('basic'); // 'basic' | 'advanced'
  const inspectorScrollRef = useRef(null);
  const [inspectedPageIndex, setInspectedPageIndex] = useState(null);

  const [exportColorMode, setExportColorMode] = useState(COLOR_TARGET_MODES.CMYK);
  const [exportCmykProfile, setExportCmykProfile] = useState('FOGRA39');
  const [exportPreserveK100, setExportPreserveK100] = useState(true);
  const [showAdvancedColor, setShowAdvancedColor] = useState(false);

  // Global Ctrl+K / Cmd+K shortcut for Studio Switcher Menu
  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setStudioMenuOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Global F1 or ? shortcut for Shortcuts & Help Modal
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'F1') {
        e.preventDefault();
        setShowShortcutsModal((prev) => !prev);
        return;
      }
      if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const tag = (e.target?.tagName || '').toLowerCase();
        const isEditable =
          tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable;
        if (!isEditable) {
          e.preventDefault();
          setShowShortcutsModal((prev) => !prev);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const studioSwitcherGroups = useMemo(
    () => [
      {
        title: 'Bình Bài In',
        items: [
          { id: 'namecard', label: 'Bình Cắt Xén', description: 'Namecard, tờ rơi, voucher N-Up', icon: 'grid' },
          { id: 'sticker', label: 'Bình Tem Bế', description: 'Tem nhãn Decal, Boong & CutContour', icon: 'sticker' },
          { id: 'booklet', label: 'Bình Sách & Tờ gấp', description: 'Đóng ghim, keo gáy, Wire-O, Brochure', icon: 'book' },
        ],
      },
      {
        title: 'Chế bản & Đường cắt',
        items: [
          { id: 'bleed', label: 'Bù xén & Tạo đường cắt', description: 'Ảnh PNG/JPG hoặc PDF: tạo đường bế CutContour & bù tràn lề', icon: 'blade' },
          { id: 'preflight', label: 'Preflight chuẩn in', description: 'Kiểm tra TrimBox, RGB, vùng an toàn', icon: 'preflight' },
        ],
      },
      {
        title: 'Chuẩn hóa File PDF',
        items: [
          { id: 'viewer', label: 'Xem trang PDF gốc', description: 'Kiểm tra trang gốc & TrimBox', icon: 'eye' },
          { id: 'resize', label: 'Co giãn trang (Resize)', description: 'Đổi khổ trang & tự động bù Bleed', icon: 'resize' },
          { id: 'organizer', label: 'Xáo trộn trang', description: 'Kéo thả, xoay, nhân bản & bù trang trắng', icon: 'shuffle' },
          { id: 'crop', label: 'Cắt khổ trang (Crop)', description: 'Tự cắt sát viền trắng (Auto-Trim) hoặc cắt lề 4 cạnh', icon: 'crop' },
          { id: 'trimShift', label: 'Trim & Shift', description: 'Dịch nội dung trang Chẵn / Lẻ chừa gáy', icon: 'shift' },
          { id: 'overlay', label: 'Đóng dấu / Watermark', description: 'Chèn chữ bản quyền, watermark hoặc logo', icon: 'layers' },
          { id: 'headerFooter', label: 'Đánh số trang & Header/Footer', description: 'Chèn số trang, tiêu đề đầu/chân trang PDF', icon: 'hash' },
          { id: 'split', label: 'Tách file PDF (Split)', description: 'Tách theo khoảng trang hoặc chia nhỏ file', icon: 'scissors' },
          { id: 'insertPages', label: 'Chèn / Gộp trang PDF', description: 'Chèn thêm trang từ file PDF khác vào vị trí bất kỳ', icon: 'folder' },
          { id: 'pdfOverlay', label: 'Chồng lớp PDF (Overlay)', description: 'Chồng nền / mẫu biểu PDF (Background / Stamp)', icon: 'layers' },
          { id: 'flipShuffle', label: 'Đảo mặt & Lật trang', description: 'Đảo ngược thứ tự, trộn Chẵn/Lẻ, lật gương', icon: 'shuffle' },
          { id: 'colorManage', label: 'Quản lý màu & Nét mảnh', description: 'Rich Black → K100, CMYK/Grayscale, thay màu Swatch, nâng nét <0.25pt', icon: 'sliders' },
          { id: 'splitSheet', label: 'Tách tờ tem gộp (PDF vector)', description: 'Chỉ dùng cho PDF vector nhiều mẫu: tách thành từng trang lẻ', icon: 'grid' },
        ],
      },
      {
        title: 'Bao bì & Dữ liệu',
        items: [
          { id: 'dieline', label: 'Khuôn Bế 2D & 3D', description: 'Thiết kế khuôn hộp giấy 2D và gập 3D', icon: 'box' },
          { id: 'library', label: 'Thư viện mẫu ECMA', description: 'Chọn nhanh khuôn hộp chuẩn ECMA', icon: 'folder' },
          { id: 'numbering', label: 'Chạy số nhảy', description: 'Đánh số vé, phiếu bảo hành, hóa đơn', icon: 'hash' },
          { id: 'vdp', label: 'Trộn dữ liệu (VDP)', description: 'Đổ Excel/CSV & mã QR Code vector', icon: 'database' },
        ],
      },
      {
        title: 'Tiện ích xưởng',
        items: [
          { id: 'quote', label: 'Báo giá & Giá thành', description: 'Tính nhanh giá vốn & báo giá theo số tờ', icon: 'calculator' },
        ],
      },
    ],
    []
  );

  const activeStudioLabel = useMemo(() => {
    for (const grp of studioSwitcherGroups) {
      const found = grp.items.find((it) => it.id === activeStudio);
      if (found) return found.label;
    }
    return 'Xem trang PDF gốc';
  }, [activeStudio, studioSwitcherGroups]);

  // --- Multi-File & Gang-Run State ---
  const [sourceFiles, setSourceFiles] = useState([]);
  const [pdfPages, setPdfPages] = useState([]);
  const [gangItems, setGangItems] = useState([]);
  const [lastBleedStudioFile, setLastBleedStudioFile] = useState(null);
  const sharedPrepressCacheRef = useRef({ lastFile: null, prepressToolsCache: null });

  useEffect(() => {
    if (sourceFiles[0]?.file) {
      sharedPrepressCacheRef.current.lastFile = sourceFiles[0].file;
      setLastBleedStudioFile(sourceFiles[0].file);
    }
  }, [sourceFiles]);

  // --- PrintKit V1 Authoritative Sticker Handoff State (from BleedAndContourStudio) ---
  const [v1StickerPayload, setV1StickerPayload] = useState(null);
  const [awaitingStickerLayout, setAwaitingStickerLayout] = useState(false);
  const [v1PlanState, setV1PlanState] = useState(null);
  const [v1PlanLoading, setV1PlanLoading] = useState(false);
  const [v1PlanProgressPct, setV1PlanProgressPct] = useState(0);
  const [v1ComputeCanceledMsg, setV1ComputeCanceledMsg] = useState(null);
  const v1ComputeAbortRef = useRef(null);
  const v1ComputeReqIdRef = useRef(0);
  const stickerReturnSnapshotRef = useRef(null);
  const keepCanceledMsgOnceRef = useRef(false);
  const [v1LastExport, setV1LastExport] = useState(null);
  const [v1BleedPolicy, setV1BleedPolicy] = useState('strict');
  const [v1BleedOverlapConfirmed, setV1BleedOverlapConfirmed] = useState(false);
  const [v1BleedOverlapJustification, setV1BleedOverlapJustification] = useState('');
  const [v1MultiShapeTrueNest, setV1MultiShapeTrueNest] = useState(false);
  const [v1MultiNestAllocationMode, setV1MultiNestAllocationMode] = useState('set');
  const [v1PageRunCounts, setV1PageRunCounts] = useState({});
  const [v1DisabledPageNums, setV1DisabledPageNums] = useState({});
  const v1PipelineCacheRef = useRef(null);
  if (!v1PipelineCacheRef.current) {
    v1PipelineCacheRef.current = createStickerPipelineCache();
  }

  // --- Core Imposition Mode (synced cleanly with activeStudio) ---
  const mode = activeStudio === 'booklet' ? 'booklet' : activeStudio === 'sticker' ? 'sticker' : 'grid';
  const [paperSizeKey, setPaperSizeKey] = useState('A3');
  const [customPaperWidth, setCustomPaperWidth] = useState('325');
  const [customPaperHeight, setCustomPaperHeight] = useState('430');
  const [orientation, setOrientation] = useState('landscape');

  // --- PrynX Grid / Guillotine Settings ---
  const [layoutType, setLayoutType] = useState('optimal');
  const [collation, setCollation] = useState('stepAndRepeat');
  const [flowPattern, setFlowPattern] = useState('Z'); // 'Z' | 'S' | 'N'
  const [finishedSizePreset, setFinishedSizePreset] = useState('auto'); // 'auto' | '90x54' | '88x53' | '85x55' | 'custom'
  const [targetTrimW, setTargetTrimW] = useState('');
  const [targetTrimH, setTargetTrimH] = useState('');
  const [stackSplit, setStackSplit] = useState(0);
  const [duplexMode, setDuplexMode] = useState('simplex');
  const [inkingAxis, setInkingAxis] = useState('none');
  const [alignment, setAlignment] = useState('center');
  const [cols, setCols] = useState(4);
  const [rows, setRows] = useState(5);
  const [gutterX, setGutterX] = useState(2);
  const [gutterY, setGutterY] = useState(2);
  const [bleedMm, setBleedMm] = useState(1.5);
  const [keepOriginalSize, setKeepOriginalSize] = useState(true);
  // --- Bình Cắt Xén Pro: Dutch-Cut Duplex, Multi-Part NCR, Batch Slip Sheets & RIP Chunking ---
  const [cutCardFlipAxis, setCutCardFlipAxis] = useState(CARD_FLIP_AXES.HEAD_TO_HEAD);
  const [cutRepeatEachPage, setCutRepeatEachPage] = useState(1);
  const [cutSlipSheetEvery, setCutSlipSheetEvery] = useState(0);
  const [cutChunkMaxPages, setCutChunkMaxPages] = useState(0);
  const [cutWorkshopSlug, setCutWorkshopSlug] = useState('');

  // --- Booklet Settings ---
  const [bookletStyle, setBookletStyle] = useState('saddleStitch');
  const [bookletBinding, setBookletBinding] = useState('left');
  const [brochureFoldType, setBrochureFoldType] = useState(BROCHURE_FOLD_TYPES.TRIFOLD_C);
  const [bookletCreep, setBookletCreep] = useState(0.2);
  const [bookletCreepDirection, setBookletCreepDirection] = useState(CREEP_DIRECTIONS.INWARD);
  const [bookletFillLastSaddle, setBookletFillLastSaddle] = useState(true);
  const [bookletNupPerSide, setBookletNupPerSide] = useState(8);
  const [bookletBindingGutterMm, setBookletBindingGutterMm] = useState(0);
  const [bookletOtherGutterMm, setBookletOtherGutterMm] = useState(3);
  const [bookletAutoPageNumbers, setBookletAutoPageNumbers] = useState(false);
  const [bookletPageNumPrefix, setBookletPageNumPrefix] = useState('');
  const [bookletPageNumPos, setBookletPageNumPos] = useState('bottomCenter');
  const [bookletSpineMarginMm, setBookletSpineMarginMm] = useState(0);
  const [bookletBleedMode, setBookletBleedMode] = useState(BOOKLET_BLEED_MODES.DOCUMENT);
  const [pagesPerSignature, setPagesPerSignature] = useState(16);
  const [coverPagesAtEnd, setCoverPagesAtEnd] = useState(0);
  // Wave 1 Card 15 + Booklet Pro: Paper & Glue Presets, French Flaps, Spine Milling, Collation Marks & 2-Up Gang Booklet
  const [bookletPaperPresetId, setBookletPaperPresetId] = useState('couche_150');
  const [bookletPaperThicknessMm, setBookletPaperThicknessMm] = useState(0.125);
  const [bookletGlueType, setBookletGlueType] = useState('eva');
  const [bookletGlueMm, setBookletGlueMm] = useState(0.8);
  const [bookletFlapWidthMm, setBookletFlapWidthMm] = useState(0);
  const [bookletSpineMillingMm, setBookletSpineMillingMm] = useState(0);
  const [bookletDrawSpineMarks, setBookletDrawSpineMarks] = useState(true);
  const [bookletTwoUpMode, setBookletTwoUpMode] = useState('off');
  const [bookletBackToBack180, setBookletBackToBack180] = useState(false);

  // Wave 1 Card 13 + Stage B: Duplex Through-Cut CNC Sticker (1 mặt / 2 mặt cùng nội dung / 2 mặt khác nội dung)
  const [stickerDuplexMode, setStickerDuplexMode] = useState(STICKER_DUPLEX_MODES.SIMPLEX);
  const stickerDuplexMirror = stickerDuplexMode !== STICKER_DUPLEX_MODES.SIMPLEX;
  const [stickerMirrorAxis, setStickerMirrorAxis] = useState(DUPLEX_MIRROR_AXES.HORIZONTAL);
  const [stickerBackArtworkMirrored, setStickerBackArtworkMirrored] = useState(false); // default false -> back text reads right-way-up
  const [stickerBackOffsetXmm, setStickerBackOffsetXmm] = useState(0);
  const [stickerBackOffsetYmm, setStickerBackOffsetYmm] = useState(0);
  const [stickerBackSource, setStickerBackSource] = useState(null); // { fileName, mimeType, bytes, img, pageIndex }
  const [duplexPreviewMode, setDuplexPreviewMode] = useState('front'); // 'front' | 'back' | 'duplex_overlay' | 'cut_only'
  const [stickerKnifeRole, setStickerKnifeRole] = useState(KNIFE_ROLES.KISS_CUT); // 'kiss_cut' | 'thru_cut' | 'both'
  const [toolpathPreset, setToolpathPreset] = useState('banded'); // 'banded' | 'fastest' | 'original'

  // Stage A & C: Unified Intake Errors, Preview Layer Toggles, Error Zoom, Mirror Bleed & 1-Click Production Package
  const [intakeErrors, setIntakeErrors] = useState([]);
  const [showArtworkLayer, setShowArtworkLayer] = useState(true);
  const [showCutLayer, setShowCutLayer] = useState(true);
  const [showMarksLayer, setShowMarksLayer] = useState(true);
  const [focusRectMm, setFocusRectMm] = useState(null);
  const [activeCutQuickCard, setActiveCutQuickCard] = useState('');
  const [previewMirrorBleed, setPreviewMirrorBleed] = useState(false);
  const [applyMirrorBleedOnExport, setApplyMirrorBleedOnExport] = useState(false);
  const [mirrorBleedMm, setMirrorBleedMm] = useState(2);
  const [productionTarget, setProductionTarget] = useState(PRODUCTION_TARGETS.CAMERACUT);
  const [cameraCutIncludeSvg, setCameraCutIncludeSvg] = useState(true);
  const [cameraCutIncludeDxf, setCameraCutIncludeDxf] = useState(true);
  const [illustratorIncludeJsx, setIllustratorIncludeJsx] = useState(false);
  const [activeMachineChoice, setActiveMachineChoice] = useState('avitech'); // 'graphtec' | 'avitech' | 'cameracut'

  // --- Sticker Die-Cut Settings ('sticker' mode) ---
  const [stickerUnit, setStickerUnit] = useState('single'); // 'single' (Từng tem) | 'sheet' (Nguyên tấm decal)
  const [stickerShape, setStickerShape] = useState('rect'); // 'rect' | 'circle' | 'oval' | 'pdfContour'
  const [cornerRadiusMm, setCornerRadiusMm] = useState(3);
  const [stickerLayout, setStickerLayout] = useState('optimal'); // 'optimal' | 'nesting' | 'honeycomb' | 'simple'
  const [pontType, setPontType] = useState('graphtec'); // 'circle5mm' | 'circleHollow' | 'square' | 'graphtec' | 'graphtecType2' | 'none'
  const [machineProfileId, setMachineProfileId] = useState('sheet_l_inward'); // 'cn_circle' | 'cn_square' | 'sheet_l_inward' | 'graphtec_arms_t2' | 'custom'
  const [markColorMode, setMarkColorMode] = useState(MARK_COLOR_MODES.STANDARD_K100);
  const [safeZoneCornerStyle, setSafeZoneCornerStyle] = useState(SAFE_ZONE_CORNER_STYLES.NOTCH_90);
  const [graphtecMarginPreset, setGraphtecMarginPreset] = useState(GRAPHTEC_MARGIN_PRESETS.COMPACT_ECONOMY);
  const [showSafeZoneOverlay, setShowSafeZoneOverlay] = useState(true);
  const [requireSpotCutContour, setRequireSpotCutContour] = useState(true);
  const [pontMarginMm, setPontMarginMm] = useState(8);
  const [pontSizeMm, setPontSizeMm] = useState(5);
  const [avoidCornerMarks, setAvoidCornerMarks] = useState(true);
  const [singleCut1Dao, setSingleCut1Dao] = useState(false);
  const [straightGridCutlines1Dao, setStraightGridCutlines1Dao] = useState(false);
  // --- Chuẩn Xưởng Bế KTS (Graphtec / Avitech SOP) State ---
  const [sopMachineId, setSopMachineId] = useState('avitech_sop'); // 'graphtec_sop' | 'avitech_sop' | 'custom'
  const [decalSubstrateId, setDecalSubstrateId] = useState('decal_giay');
  const [sopSameBgOrWhiteBg, setSopSameBgOrWhiteBg] = useState(true);
  const [sopHasBorderNearCut, setSopHasBorderNearCut] = useState(false);
  const [sopOrderCode, setSopOrderCode] = useState('');
  const [sopBrandCode, setSopBrandCode] = useState('');
  const [sopPrintSpec, setSopPrintSpec] = useState('4m1s - ktp - 01 copy');
  const [customSlugText, setCustomSlugText] = useState('');
  const [isCustomSlugManual, setIsCustomSlugManual] = useState(false);
  const [splitStickerPreview, setSplitStickerPreview] = useState(false);
  // --- Phase 3: PrynX-style PRINT/CUT Pair Viewer & Overlay Inspection State ---
  const [pairViewMode, setPairViewMode] = useState(PAIR_VIEW_MODES.SIDE_BY_SIDE);
  const [overlayArtworkOpacity, setOverlayArtworkOpacity] = useState(0.72);
  const [overlayCutColor, setOverlayCutColor] = useState('#e11d48');
  const [overlayCutStrokePx, setOverlayCutStrokePx] = useState(1.8);
  const [overlayShowBleed, setOverlayShowBleed] = useState(true);
  const [v1ParityCheck, setV1ParityCheck] = useState(null);
  // --- Phase 4: Smart Sticker Imposition State ---
  const [allowRotationMode, setAllowRotationMode] = useState(ROTATION_MODES.ROT_90_180);
  const [smartClusterMode, setSmartClusterMode] = useState(CLUSTER_MODES.NONE);
  const [selectedImpositionOptionId, setSelectedImpositionOptionId] = useState(null);
  const [v1FillSpareSlots, setV1FillSpareSlots] = useState(true);
  const [v1RepeatCompleteSets, setV1RepeatCompleteSets] = useState(false);
  const [orderIdByPage, setOrderIdByPage] = useState({});
  // --- Phase 1: Raster PNG/JPG Export & Preset JSON Import ---
  const [rasterFormat, setRasterFormat] = useState('png');
  const [rasterDpi, setRasterDpi] = useState(300);
  const [rasterExporting, setRasterExporting] = useState(false);
  const [rasterStatusNote, setRasterStatusNote] = useState('');
  const [v1PresetImportNote, setV1PresetImportNote] = useState('');
  const v1PresetImportRef = useRef(null);
  const [projectStatusNote, setProjectStatusNote] = useState('');
  const projectSavingRef = useRef(false);
  const [autoCropInk, setAutoCropInk] = useState(false);
  const [pageRangeExpr, setPageRangeExpr] = useState('');
  const [stickerAutoFillSheet, setStickerAutoFillSheet] = useState(true);
  const [stickerQtyInput, setStickerQtyInput] = useState('');
  const [showStickerQtyTable, setShowStickerQtyTable] = useState(false);
  const [openStickerSubSection, setOpenStickerSubSection] = useState('pont');
  const [clusterSplit, setClusterSplit] = useState('none'); // 'none' | 'split2H' | 'split2V' | 'split3H'
  const [stickerTrimMarks, setStickerTrimMarks] = useState('none'); // 'none' | 'guillotine'
  const [showPaperGuides, setShowPaperGuides] = useState(false);
  const [showTrimMarkModal, setShowTrimMarkModal] = useState(false);
  const [markThicknessPt, setMarkThicknessPt] = useState(0.25);

  // --- Saved V1 Sticker Presets (localStorage: printkit_v1_sticker_presets) ---
  const V1_PRESETS_KEY = 'printkit_v1_sticker_presets';
  const [v1Presets, setV1Presets] = useState(() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage?.getItem(V1_PRESETS_KEY) : null;
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [selectedV1PresetName, setSelectedV1PresetName] = useState('');
  const [v1PresetNameInput, setV1PresetNameInput] = useState('');

  // --- Margins & Marks ---
  const [marginTop, setMarginTop] = useState(10);
  const [marginBottom, setMarginBottom] = useState(10);
  const [marginLeft, setMarginLeft] = useState(10);
  const [marginRight, setMarginRight] = useState(10);
  const [marginIncludesMarks, setMarginIncludesMarks] = useState(false);

  const [markStyle, setMarkStyle] = useState('western');
  const [markLength, setMarkLength] = useState(5);
  const [markOffset, setMarkOffset] = useState(3);
  const [registrationMarks, setRegistrationMarks] = useState(true);
  const [registrationColor, setRegistrationColor] = useState(false);
  const [showSlugLine, setShowSlugLine] = useState(true);
  const [showBleedOverlay, setShowBleedOverlay] = useState(true);
  const [showSafeArea, setShowSafeArea] = useState(true);
  const [safeInsetMm, setSafeInsetMm] = useState(3);

  // --- UI State ---
  const [currentSheetIndex, setCurrentSheetIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const exporting = loading;
  const [exportingRole, setExportingRole] = useState('print');
  const [exportProgressPct, setExportProgressPct] = useState(0);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(false);
  const [zoom, setZoom] = useState(1.0);
  const [showRulers, setShowRulers] = useState(true);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [showBook3D, setShowBook3D] = useState(false);

  // Smooth progress indicator while heavy vector or raster exports are running
  useEffect(() => {
    if (!exporting && !rasterExporting) {
      setExportProgressPct(0);
      return undefined;
    }
    setExportProgressPct(18);
    const id = setInterval(() => {
      setExportProgressPct((prev) => (prev >= 92 ? 92 : Math.min(92, prev + 8)));
    }, 320);
    return () => clearInterval(id);
  }, [exporting, rasterExporting]);

  // Smooth progress indicator while V1 sticker plan / True-Shape nesting Web Worker is computing
  useEffect(() => {
    if (!v1PlanLoading) {
      setV1PlanProgressPct(0);
      return undefined;
    }
    setV1PlanProgressPct(22);
    const id = setInterval(() => {
      setV1PlanProgressPct((prev) => (prev >= 90 ? 90 : Math.min(90, prev + 9)));
    }, 220);
    return () => clearInterval(id);
  }, [v1PlanLoading]);

  // 1-Click Auto-Fix handler for humanized PrintKit V1/H.2 error & warning cards
  const handlePrintKitAutoFix = useCallback((action) => {
    if (!action?.id) return;
    if (action.id === 'auto_increase_gap') {
      if (Number.isFinite(Number(action.payload?.gapMm))) {
        const nextGap = Math.max(0.5, Math.round(Number(action.payload.gapMm) * 10) / 10);
        setGutterX(nextGap);
        setGutterY(nextGap);
      } else if (Number.isFinite(Number(action.payload?.deltaMm))) {
        const delta = Number(action.payload.deltaMm);
        setGutterX((prev) => Math.max(0.5, Math.round((Number(prev || 0) + delta) * 10) / 10));
        setGutterY((prev) => Math.max(0.5, Math.round((Number(prev || 0) + delta) * 10) / 10));
      }
      setError(null);
    } else if (action.id === 'allow_bleed_overlap' || action.id === 'confirm_bleed_overlap') {
      setV1BleedPolicy('allow_overlap');
      setV1BleedOverlapConfirmed(true);
      setV1BleedOverlapJustification('Người dùng xác nhận tem cùng màu nền ở vùng rác');
      setError(null);
    } else if (action.id === 'auto_extract_all') {
      setActiveStudio('bleed');
      setShowSettingsPanel(true);
    }
  }, []);

  useEffect(() => {
    const preventDefault = (e) => e.preventDefault();
    const onKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === '0') {
        e.preventDefault();
        setZoom(1.0);
      } else if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        setZoom((z) => Math.min(10.0, Math.round((z + 0.25) * 100) / 100));
      } else if ((e.ctrlKey || e.metaKey) && e.key === '-') {
        e.preventDefault();
        setZoom((z) => Math.max(0.35, Math.round((z - 0.25) * 100) / 100));
      }
    };
    window.addEventListener('dragover', preventDefault);
    window.addEventListener('drop', preventDefault);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('dragover', preventDefault);
      window.removeEventListener('drop', preventDefault);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const handleAddFiles = (fileList) => {
    const rawList = Array.from(fileList || []);
    if (rawList.length === 0) return;

    const validPdfs = [];
    const validImages = [];
    const newErrors = [];

    for (const f of rawList) {
      const name = String(f?.name || 'file');
      const lower = name.toLowerCase();
      if (!f || f.size === 0) {
        newErrors.push({
          id: `err-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          fileName: name,
          message: 'File rỗng (0 byte) hoặc không thể đọc.',
        });
        continue;
      }
      const isPdf = f.type === 'application/pdf' || lower.endsWith('.pdf');
      const isImage =
        f.type === 'image/png' ||
        f.type === 'image/jpeg' ||
        lower.endsWith('.png') ||
        lower.endsWith('.jpg') ||
        lower.endsWith('.jpeg');
      if (isPdf) {
        validPdfs.push(f);
      } else if (isImage) {
        validImages.push(f);
      } else {
        newErrors.push({
          id: `err-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          fileName: name,
          message: 'Định dạng chưa hỗ trợ. Vui lòng chọn PDF, PNG hoặc JPG.',
        });
      }
    }

    if (newErrors.length > 0) {
      setIntakeErrors((prev) => [...newErrors, ...prev].slice(0, 6));
    }

    if (validImages.length > 0) {
      const imgFile = validImages[0];
      setLastBleedStudioFile(imgFile);
      setActiveStudio('bleed');
      setShowSettingsPanel(true);
      setError(null);
      setSuccess(false);
      return;
    }

    if (validPdfs.length === 0) return;

    const newEntries = validPdfs.map((file, i) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${i}`,
      file,
    }));
    setSourceFiles((prev) => [...prev, ...newEntries]);
    setError(null);
    setSuccess(false);
  };

  const handleLoadStickerBackFile = async (file) => {
    if (!file) return;
    const name = String(file.name || 'mat-sau');
    const lower = name.toLowerCase();
    if (file.size === 0) {
      setIntakeErrors((prev) => [{ id: `back-${Date.now()}`, fileName: name, message: 'File mặt sau rỗng (0 byte).' }, ...prev].slice(0, 6));
      return;
    }
    const isPdf = file.type === 'application/pdf' || lower.endsWith('.pdf');
    const isImage =
      file.type === 'image/png' ||
      file.type === 'image/jpeg' ||
      lower.endsWith('.png') ||
      lower.endsWith('.jpg') ||
      lower.endsWith('.jpeg');
    if (!isPdf && !isImage) {
      setIntakeErrors((prev) => [{ id: `back-${Date.now()}`, fileName: name, message: 'Mặt sau chỉ nhận PNG, JPG hoặc PDF.' }, ...prev].slice(0, 6));
      return;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let img = null;
      if (isImage) {
        const url = URL.createObjectURL(file);
        img = new Image();
        img.src = url;
        await new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = () => reject(new Error('Không thể giải mã ảnh mặt sau (file bị hỏng).'));
        });
        URL.revokeObjectURL(url);
      }
      setStickerBackSource({
        fileName: name,
        mimeType: isPdf ? 'application/pdf' : file.type || (lower.endsWith('.png') ? 'image/png' : 'image/jpeg'),
        bytes,
        img,
        pageIndex: 0,
      });
      setStickerDuplexMode(STICKER_DUPLEX_MODES.DIFF_CONTENT);
      setError(null);
    } catch (err) {
      setIntakeErrors((prev) => [{ id: `back-${Date.now()}`, fileName: name, message: err?.message || 'Không thể đọc file mặt sau.' }, ...prev].slice(0, 6));
    }
  };

  const handleSelectCutQuickCard = (cardId) => {
    setActiveCutQuickCard(cardId);
    setActiveStudio('namecard');
    setKeepOriginalSize(true);
    setPaperSizeKey('D325x430');
    setOrientation('landscape');
    setMarginTop(8);
    setMarginBottom(8);
    setMarginLeft(8);
    setMarginRight(8);
    setMarkStyle('western');
    if (cardId === 'r2') {
      setLayoutType('manual'); setCols(2); setRows(1); setGutterX(3); setGutterY(3); setFinishedSizePreset('auto'); setTargetTrimW(''); setTargetTrimH('');
    } else if (cardId === 'r4') {
      setLayoutType('manual'); setCols(2); setRows(2); setGutterX(3); setGutterY(3); setFinishedSizePreset('auto'); setTargetTrimW(''); setTargetTrimH('');
    } else if (cardId === 'r8') {
      setLayoutType('manual'); setCols(4); setRows(2); setGutterX(2); setGutterY(2); setFinishedSizePreset('auto'); setTargetTrimW(''); setTargetTrimH('');
    } else if (cardId === 'r16') {
      setLayoutType('manual'); setCols(4); setRows(4); setGutterX(2); setGutterY(2); setFinishedSizePreset('auto'); setTargetTrimW(''); setTargetTrimH('');
    } else if (cardId === 'namecard') {
      applyNamecardPreset('d325_90x54');
    } else if (cardId === 'dutch2m') {
      const dutchPreset = QUICK_IMPOSITION_PRESETS.find((p) => p.id === 'monkey_dutch_namecard_2sided');
      if (dutchPreset) handleApplyQuickPreset(dutchPreset);
    }
  };

  const handlePagesSynced = (flatPages, fileGroups) => {
    setPdfPages(flatPages);
    setCurrentSheetIndex(0);

    if (flatPages.length === 0) {
      setGangItems([]);
      return;
    }

    const nextItems = [];
    let hasAnyTwoSided = false;

    for (const fg of fileGroups) {
      const baseName = fg.fileName.replace(/\.pdf$/i, '');
      if (fg.pageCount === 2) {
        hasAnyTwoSided = true;
        nextItems.push({
          id: `${fg.fileId}-pair`,
          name: baseName,
          frontIndex: fg.startGlobalIdx,
          backIndex: fg.startGlobalIdx + 1,
          quantity: 100,
        });
      } else {
        for (let p = 0; p < fg.pageCount; p++) {
          nextItems.push({
            id: `${fg.fileId}-p${p}`,
            name: fg.pageCount > 1 ? `${baseName} (T${p + 1})` : baseName,
            frontIndex: fg.startGlobalIdx + p,
            backIndex: null,
            quantity: 100,
          });
        }
      }
    }

    setGangItems(nextItems);

    if (hasAnyTwoSided && duplexMode === 'simplex') {
      setDuplexMode('workAndTurn');
    }
    if (nextItems.length > 1 && collation === 'stepAndRepeat') {
      setCollation('sequential');
    }
    if (flatPages.some((p) => p.extractedContours && p.extractedContours.length > 0)) {
      setStickerShape('pdfContour');
    }
  };

  const mergeWithNextItem = (idx) => {
    if (idx < 0 || idx >= gangItems.length - 1) return;
    const cur = gangItems[idx];
    const nxt = gangItems[idx + 1];
    if (cur.backIndex !== null || nxt.backIndex !== null) return;
    const merged = {
      id: `${cur.id}+${nxt.id}`,
      name: `${cur.name} (2 mặt)`,
      frontIndex: cur.frontIndex,
      backIndex: nxt.frontIndex,
      quantity: cur.quantity,
    };
    const nextList = [...gangItems];
    nextList.splice(idx, 2, merged);
    setGangItems(nextList);
    if (duplexMode === 'simplex') setDuplexMode('workAndTurn');
  };

  const splitItem = (idx) => {
    const cur = gangItems[idx];
    if (!cur || cur.backIndex === null) return;
    const a = { id: `${cur.id}-f`, name: `${cur.name} (M1)`, frontIndex: cur.frontIndex, backIndex: null, quantity: cur.quantity };
    const b = { id: `${cur.id}-b`, name: `${cur.name} (M2)`, frontIndex: cur.backIndex, backIndex: null, quantity: cur.quantity };
    const nextList = [...gangItems];
    nextList.splice(idx, 1, a, b);
    setGangItems(nextList);
  };

  const removeGangItem = (idx) => {
    setGangItems((prev) => prev.filter((_, i) => i !== idx));
  };

  const duplicateGangItem = (idx) => {
    setGangItems((prev) => {
      const target = prev[idx];
      if (!target) return prev;
      const copy = { ...target, id: `${target.id}-dup-${Date.now()}` };
      const next = [...prev];
      next.splice(idx + 1, 0, copy);
      return next;
    });
  };

  // Imposio-style Page Range & Multiplier Filter (e.g. "3-15", "1-3, 7", "odd", "even", "3*", "3-15*2")
  const applyPageRangeFilter = (rawExpr = pageRangeExpr) => {
    const expr = (rawExpr || '').trim().toLowerCase();
    if (!expr || pdfPages.length === 0) return;

    const total = pdfPages.length;
    const selectedIndices = [];
    const tokens = expr.split(/[,;]+/).map((t) => t.trim()).filter(Boolean);

    for (const tok of tokens) {
      let part = tok;
      let mult = 1;
      if (tok.includes('*')) {
        const [lhs, rhs] = tok.split('*').map((s) => s.trim());
        // Support both "3*" (page 3 x1 or all x3) and "3-15*2"
        if (lhs && rhs) {
          part = lhs;
          mult = Math.max(1, Math.min(200, parseInt(rhs, 10) || 1));
        } else if (lhs && !rhs) {
          const n = parseInt(lhs, 10);
          if (total === 1 && n > 1) {
            part = '1';
            mult = Math.min(200, n);
          } else {
            part = lhs;
            mult = 2;
          }
        }
      }

      let rangeIndices = [];
      if (part === 'odd' || part === 'le' || part === 'lẻ') {
        for (let p = 1; p <= total; p += 2) rangeIndices.push(p - 1);
      } else if (part === 'even' || part === 'chan' || part === 'chẵn') {
        for (let p = 2; p <= total; p += 2) rangeIndices.push(p - 1);
      } else if (part === 'all' || part === '*') {
        for (let p = 1; p <= total; p++) rangeIndices.push(p - 1);
      } else if (part.includes('-')) {
        const [aStr, bStr] = part.split('-').map((s) => s.trim());
        const a = Math.max(1, parseInt(aStr, 10) || 1);
        const b = Math.min(total, parseInt(bStr, 10) || total);
        const step = a <= b ? 1 : -1;
        for (let p = a; a <= b ? p <= b : p >= b; p += step) {
          if (p >= 1 && p <= total) rangeIndices.push(p - 1);
        }
      } else {
        const p = parseInt(part, 10);
        if (p >= 1 && p <= total) rangeIndices.push(p - 1);
      }

      for (let m = 0; m < mult; m++) {
        selectedIndices.push(...rangeIndices);
      }
    }

    if (selectedIndices.length > 0) {
      setGangItems(
        selectedIndices.map((pIdx, i) => {
          const pg = pdfPages[pIdx];
          const base = (pg?.fileName || 'Trang').replace(/\.pdf$/i, '');
          return {
            id: `filter-${Date.now()}-${i}-${pIdx}`,
            name: `${base} (T${pIdx + 1})`,
            frontIndex: pIdx,
            backIndex: null,
            quantity: 100,
          };
        })
      );
      setCurrentSheetIndex(0);
    }
  };

  const removeSmallMarkPages = () => {
    if (pdfPages.length === 0) return;
    setGangItems((prev) =>
      prev.filter((it) => {
        const pg = pdfPages[it.frontIndex];
        if (!pg) return false;
        const w = autoCropInk && pg.inkBox ? pg.inkBox.trimWmm : pg.trimWmm || pg.mediaWmm;
        const h = autoCropInk && pg.inkBox ? pg.inkBox.trimHmm : pg.trimHmm || pg.mediaHmm;
        return w >= 25 || h >= 25;
      })
    );
    setCurrentSheetIndex(0);
  };

  const resetAllGangPages = () => {
    if (pdfPages.length === 0) return;
    setGangItems(
      pdfPages.map((pg, idx) => ({
        id: `reset-${Date.now()}-${idx}`,
        name: `${(pg.fileName || 'Trang').replace(/\.pdf$/i, '')} (T${idx + 1})`,
        frontIndex: idx,
        backIndex: null,
        quantity: 100,
      }))
    );
    setPageRangeExpr('');
    setCurrentSheetIndex(0);
  };

  const updateItemQuantity = (idx, qty) => {
    setGangItems((prev) =>
      prev.map((it, i) => (i === idx ? { ...it, quantity: Math.max(1, parseInt(qty, 10) || 1) } : it))
    );
  };

  const applyNamecardPreset = (presetKey) => {
    setActiveStudio('namecard');
    setKeepOriginalSize(true);
    setBleedMm(1.5);
    setGutterX(2);
    setGutterY(2);
    setMarginTop(10);
    setMarginBottom(10);
    setMarginLeft(10);
    setMarginRight(10);
    setMarkStyle('western');

    if (presetKey === 'a3_dutch_90x54') {
      setPaperSizeKey('A3');
      setOrientation('landscape');
      setLayoutType('optimal');
      setFinishedSizePreset('90x54');
      setTargetTrimW('90');
      setTargetTrimH('54');
    } else if (presetKey === 'sra3_90x54') {
      setPaperSizeKey('SRA3');
      setOrientation('landscape');
      setLayoutType('optimal');
      setFinishedSizePreset('90x54');
      setTargetTrimW('90');
      setTargetTrimH('54');
    } else if (presetKey === 'd325_90x54') {
      setPaperSizeKey('D325x430');
      setOrientation('landscape');
      setLayoutType('optimal');
      setFinishedSizePreset('90x54');
      setTargetTrimW('90');
      setTargetTrimH('54');
    } else if (presetKey === 'a3_grid_88x53') {
      setPaperSizeKey('A3');
      setOrientation('landscape');
      setLayoutType('simple');
      setFinishedSizePreset('88x53');
      setTargetTrimW('88');
      setTargetTrimH('53');
    }
  };

  const handleFinishedSizePresetChange = (val) => {
    setFinishedSizePreset(val);
    if (val === 'auto') {
      setTargetTrimW('');
      setTargetTrimH('');
    } else if (val === '90x54') {
      setTargetTrimW('90');
      setTargetTrimH('54');
    } else if (val === '88x53') {
      setTargetTrimW('88');
      setTargetTrimH('53');
    } else if (val === '85x55') {
      setTargetTrimW('85');
      setTargetTrimH('55');
    }
  };

  const resetFileDerivedWorkspaceState = useCallback(
    (nextFile = null, { resetTrimOverrides = true } = {}) => {
      v1ComputeReqIdRef.current += 1;
      v1ComputeAbortRef.current?.abort();
      v1ComputeAbortRef.current = null;
      cancelActiveComputeWorker();
      setV1StickerPayload(null);
      setV1PlanState(null);
      setV1PlanLoading(false);
      setV1PlanProgressPct(0);
      setV1ComputeCanceledMsg(null);
      setV1LastExport(null);
      setV1ParityCheck(null);
      setV1PageRunCounts({});
      setOrderIdByPage({});
      setSelectedImpositionOptionId(null);
      v1PipelineCacheRef.current = createStickerPipelineCache();
      sharedPrepressCacheRef.current = {
        lastFile: nextFile || null,
        prepressToolsCache: null,
      };
      if (nextFile) {
        evictWorkspaceDocumentCacheExcept([nextFile]);
      } else {
        clearWorkspaceDocumentCache();
      }
      setPdfPages([]);
      setGangItems([]);
      if (resetTrimOverrides) {
        setFinishedSizePreset('auto');
        setTargetTrimW('');
        setTargetTrimH('');
        setPageRangeExpr('');
        setAutoCropInk(false);
      }
      setError(null);
      setSuccess(false);
    },
    []
  );

  const clearAllFiles = () => {
    resetFileDerivedWorkspaceState(null, { resetTrimOverrides: true });
    setSourceFiles([]);
  };

  const activeMachineProfile = useMemo(
    () => getMachineProfile(machineProfileId),
    [machineProfileId]
  );

  const activeSopPreset = useMemo(
    () => getSopMachinePreset(sopMachineId),
    [sopMachineId]
  );

  const activeDecalPreset = useMemo(
    () => getDecalSubstratePreset(decalSubstrateId),
    [decalSubstrateId]
  );

  const { activeSheetW, activeSheetH } = useMemo(() => {
    let w = 330;
    let h = 390;
    if (paperSizeKey === 'D320x330') {
      w = 320;
      h = 330;
    } else if (paperSizeKey === 'D320x360') {
      w = 320;
      h = 360;
    } else if (paperSizeKey === 'Custom') {
      w = Math.max(10, parseFloat(customPaperWidth) || 320);
      h = Math.max(10, parseFloat(customPaperHeight) || 430);
    } else {
      const preset = PAPER_SIZES[paperSizeKey] || PAPER_SIZES.A3;
      w = preset.width;
      h = preset.height;
    }
    if (orientation === 'landscape') {
      return { activeSheetW: Math.max(w, h), activeSheetH: Math.min(w, h) };
    }
    return { activeSheetW: Math.min(w, h), activeSheetH: Math.max(w, h) };
  }, [paperSizeKey, customPaperWidth, customPaperHeight, orientation]);

  const parametricMarkLayout = useMemo(() => {
    if (mode !== 'sticker' || pontType === 'none') return null;
    if (!(activeSheetW > 0 && activeSheetH > 0)) return null;
    return computeParametricMarkLayout({
      sheetWidthMm: activeSheetW,
      sheetHeightMm: activeSheetH,
      profileId: machineProfileId,
      pontType,
      markInsetMm: pontMarginMm,
      markSizeMm: pontSizeMm,
      strokeMm: sopMachineId === 'avitech_sop' ? 0.40 : activeMachineProfile?.strokeMm ?? 1.0,
      quietZoneMm: activeMachineProfile?.quietZoneMm ?? 4.0,
      cornerStyle: safeZoneCornerStyle,
      marginPreset: graphtecMarginPreset,
      orientationDotsCount:
        sopMachineId === 'avitech_sop'
          ? 2
          : activeMachineProfile?.orientationDotsCount ??
            (activeMachineProfile?.orientationDots ? 3 : undefined),
      orientationDotStyle: sopMachineId === 'avitech_sop' ? 'dash' : undefined,
      markColorMode,
    });
  }, [
    mode,
    pontType,
    activeSheetW,
    activeSheetH,
    machineProfileId,
    pontMarginMm,
    pontSizeMm,
    activeMachineProfile,
    safeZoneCornerStyle,
    graphtecMarginPreset,
    markColorMode,
    sopMachineId,
  ]);

  const isNonOrthogonalStickerLayout =
    stickerLayout === 'honeycomb' || stickerLayout === 'nesting';
  const effectiveSingleCut1Dao =
    !isNonOrthogonalStickerLayout && Boolean(singleCut1Dao);
  const effectiveStraightGrid1Dao =
    !isNonOrthogonalStickerLayout &&
    Boolean(singleCut1Dao) &&
    Boolean(straightGridCutlines1Dao) &&
    Math.max(Number(gutterX) || 0, Number(gutterY) || 0) <= 0.05;

  const handleStickerLayoutChange = useCallback((nextLayout) => {
    v1ComputeReqIdRef.current += 1;
    v1ComputeAbortRef.current?.abort();
    v1ComputeAbortRef.current = null;
    cancelActiveComputeWorker();
    setSelectedImpositionOptionId(null);
    setStickerLayout(nextLayout);
    setV1MultiShapeTrueNest(nextLayout === 'nesting');
    if (nextLayout === 'honeycomb' || nextLayout === 'nesting') {
      setSingleCut1Dao(false);
      setStraightGridCutlines1Dao(false);
      setGutterX((prev) =>
        Number(prev) < SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM
          ? SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM
          : prev
      );
      setGutterY((prev) =>
        Number(prev) < SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM
          ? SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM
          : prev
      );
    }
  }, []);

  const liveConfig = useMemo(
    () => ({
      mode,
      paperSizeKey,
      customPaperWidth,
      customPaperHeight,
      orientation,
      layoutType,
      collation,
      flowPattern,
      targetTrimW: mode === 'grid' && finishedSizePreset !== 'auto' ? Number(targetTrimW) || 0 : 0,
      targetTrimH: mode === 'grid' && finishedSizePreset !== 'auto' ? Number(targetTrimH) || 0 : 0,
      stackSplit,
      duplexMode,
      inkingAxis,
      alignment,
      cols,
      rows,
      gutterX,
      gutterY,
      bleedMm,
      keepOriginalSize,
      bookletStyle,
      bookletBinding,
      brochureFoldType,
      bookletCreep,
      pagesPerSignature,
      coverPagesAtEnd,
      stickerUnit,
      stickerShape,
      cornerRadiusMm,
      stickerLayout,
      allowRotationMode,
      smartClusterMode,
      selectedImpositionOptionId,
      fillSpareSlots: v1FillSpareSlots,
      orderIdByPage,
      pontType,
      machineProfileId,
      markColorMode,
      requireSpotCutContour,
      pontMarginMm,
      pontSizeMm,
      avoidCornerMarks,
      singleCut1Dao: effectiveSingleCut1Dao,
      straightGridCutlines1Dao: effectiveStraightGrid1Dao,
      stickerAutoFillSheet,
      clusterSplit,
      stickerTrimMarks,
      showPaperGuides,
      marginTop,
      marginBottom,
      marginLeft,
      marginRight,
      marginIncludesMarks,
      markStyle,
      markLength,
      markOffset,
      registrationMarks,
      registrationColor,
      showSlugLine,
      safeInsetMm,
      markThicknessPt,
      autoCropInk,
      gangItems,
      safePolygonMm: parametricMarkLayout?.safePolygonMm || null,
      markStrokeMm: sopMachineId === 'avitech_sop' ? 0.40 : (activeMachineProfile?.strokeMm || 1.0),
      orientationDotsCount: sopMachineId === 'avitech_sop' ? 2 : (activeMachineProfile?.orientationDotsCount || 0),
      customSlugText,
    }),
    [
      mode,
      paperSizeKey,
      customPaperWidth,
      customPaperHeight,
      orientation,
      layoutType,
      collation,
      flowPattern,
      finishedSizePreset,
      targetTrimW,
      targetTrimH,
      stackSplit,
      duplexMode,
      inkingAxis,
      alignment,
      cols,
      rows,
      gutterX,
      gutterY,
      bleedMm,
      keepOriginalSize,
      bookletStyle,
      bookletBinding,
      brochureFoldType,
      bookletCreep,
      pagesPerSignature,
      coverPagesAtEnd,
      stickerUnit,
      stickerShape,
      cornerRadiusMm,
      stickerLayout,
      allowRotationMode,
      smartClusterMode,
      selectedImpositionOptionId,
      v1FillSpareSlots,
      orderIdByPage,
      pontType,
      machineProfileId,
      markColorMode,
      requireSpotCutContour,
      pontMarginMm,
      pontSizeMm,
      avoidCornerMarks,
      effectiveSingleCut1Dao,
      effectiveStraightGrid1Dao,
      stickerAutoFillSheet,
      clusterSplit,
      stickerTrimMarks,
      showPaperGuides,
      marginTop,
      marginBottom,
      marginLeft,
      marginRight,
      marginIncludesMarks,
      markStyle,
      markLength,
      markOffset,
      registrationMarks,
      registrationColor,
      showSlugLine,
      safeInsetMm,
      markThicknessPt,
      autoCropInk,
      gangItems,
      parametricMarkLayout,
      sopMachineId,
      activeMachineProfile,
      customSlugText,
    ]
  );

  // Debounce: while the user is typing/changing numbers, wait ~300ms after the last change before re-imposing,
  // but apply discrete mode / layout switches immediately so layout changes & cancel fallbacks have 0ms lag.
  const [config, setConfig] = useState(liveConfig);
  useEffect(() => {
    if (liveConfig === config) return;
    if (
      liveConfig.mode !== config.mode ||
      liveConfig.stickerLayout !== config.stickerLayout ||
      liveConfig.stickerUnit !== config.stickerUnit ||
      liveConfig.paperSizeKey !== config.paperSizeKey ||
      liveConfig.orientation !== config.orientation ||
      liveConfig.layoutType !== config.layoutType ||
      liveConfig.finishedSizePreset !== config.finishedSizePreset ||
      liveConfig.duplexMode !== config.duplexMode ||
      liveConfig.stickerShape !== config.stickerShape
    ) {
      setConfig(liveConfig);
      return undefined;
    }
    const t = setTimeout(() => setConfig(liveConfig), 300);
    return () => clearTimeout(t);
  }, [liveConfig]); // eslint-disable-line react-hooks/exhaustive-deps
  const isRecomputingPlan = liveConfig !== config;

  // Map extra V1 presets D320x330 & D320x360 to Custom dimensions for LOCKED legacy impositionEngine/pdfExporter
  // Also guard direct sticker mode against unsafe legacy honeycomb-on-rect overlap & single-SKU nesting misalignment
  const legacyConfig = useMemo(() => {
    let baseCfg =
      config.paperSizeKey === 'D320x330'
        ? { ...config, paperSizeKey: 'Custom', customPaperWidth: 320, customPaperHeight: 330 }
        : config.paperSizeKey === 'D320x360'
          ? { ...config, paperSizeKey: 'Custom', customPaperWidth: 320, customPaperHeight: 360 }
          : config;
    if (baseCfg.mode === 'sticker') {
      if (baseCfg.stickerLayout === 'honeycomb' && baseCfg.stickerShape === 'rect') {
        baseCfg = { ...baseCfg, stickerLayout: 'optimal' };
      } else if (
        baseCfg.stickerLayout === 'nesting' &&
        (!Array.isArray(baseCfg.gangItems) || baseCfg.gangItems.length <= 1)
      ) {
        baseCfg = { ...baseCfg, stickerLayout: 'optimal' };
      }
    }
    return baseCfg;
  }, [config]);

  const legacyPlan = useMemo(() => {
    if (legacyConfig.mode !== 'grid') {
      return computeEnhancedStickerImpositionPlan(pdfPages, legacyConfig);
    }

    const isDuplexGrid = legacyConfig.duplexMode !== 'simplex';
    const effectiveGridDuplex =
      legacyConfig.duplexMode === 'sheetwise' ? 'workAndTurn' : legacyConfig.duplexMode;
    const gridComputeCfg =
      legacyConfig.duplexMode === 'sheetwise'
        ? { ...legacyConfig, duplexMode: 'workAndTurn' }
        : legacyConfig;

    let rawPlan;
    if (cutRepeatEachPage > 1 && pdfPages.length > 0) {
      let basePages = pdfPages;
      let baseToRealIdx = pdfPages.map((_, idx) => idx);
      if (Array.isArray(gridComputeCfg.gangItems) && gridComputeCfg.gangItems.length > 0) {
        const hasPairedBacks =
          isDuplexGrid &&
          gridComputeCfg.gangItems.some((it) => it.backIndex !== null && it.backIndex !== undefined);
        if (hasPairedBacks) {
          basePages = [];
          baseToRealIdx = [];
          for (const it of gridComputeCfg.gangItems) {
            const fIdx = it.frontIndex;
            const bIdx = it.backIndex !== null && it.backIndex !== undefined ? it.backIndex : it.frontIndex;
            if (pdfPages[fIdx]) {
              basePages.push(pdfPages[fIdx]);
              baseToRealIdx.push(fIdx);
              basePages.push(pdfPages[bIdx] || pdfPages[fIdx]);
              baseToRealIdx.push(pdfPages[bIdx] ? bIdx : fIdx);
            }
          }
        } else {
          basePages = [];
          baseToRealIdx = [];
          for (const it of gridComputeCfg.gangItems) {
            if (pdfPages[it.frontIndex]) {
              basePages.push(pdfPages[it.frontIndex]);
              baseToRealIdx.push(it.frontIndex);
            }
          }
        }
      }

      const { expandedPagesMeta, pageIndexMap } = expandPagesForMultiPart(basePages, {
        repeatEachPage: cutRepeatEachPage,
        isDuplex: isDuplexGrid,
      });
      rawPlan = computeImpositionPlan(expandedPagesMeta, {
        ...gridComputeCfg,
        gangItems: [],
      });
      for (const sh of rawPlan.sheets || []) {
        for (const p of sh.placements || []) {
          const mappedIdx = pageIndexMap[p.pageIndex] ?? p.pageIndex;
          p.pageIndex = baseToRealIdx[mappedIdx] ?? mappedIdx;
        }
      }
    } else {
      rawPlan = computeImpositionPlan(pdfPages, gridComputeCfg);
    }

    return enhanceCommercialCutPlan(rawPlan, {
      duplexMode: effectiveGridDuplex,
      cardFlipAxis: cutCardFlipAxis,
      customWorkshopSlug: showSlugLine ? cutWorkshopSlug : '',
    });
  }, [pdfPages, legacyConfig, cutRepeatEachPage, cutCardFlipAxis, cutWorkshopSlug, showSlugLine]);

  // Phase 2 + Booklet Pro: Additive Booklet Expansion plan (brochure, wireO top, flexible signatures, 2-up, spine milling, spine marks, creep outward, nupBook, zine8)
  const usesExtendedBooklet =
    mode === 'booklet' &&
    (bookletStyle === EXTENDED_BOOKLET_STYLES.BROCHURE ||
      bookletStyle === EXTENDED_BOOKLET_STYLES.NUP_BOOK ||
      (bookletStyle === EXTENDED_BOOKLET_STYLES.WIRE_O && bookletBinding === 'top') ||
      bookletTwoUpMode !== 'off' ||
      (bookletStyle === 'perfectBound' &&
        ([12, 20, 24, 32].includes(Number(pagesPerSignature)) ||
          !bookletFillLastSaddle ||
          bookletSpineMillingMm > 0 ||
          bookletDrawSpineMarks)) ||
      bookletCreepDirection === CREEP_DIRECTIONS.OUTWARD ||
      bookletStyle === EXTENDED_BOOKLET_STYLES.ZINE_8);

  const activeBookletPaperPreset = useMemo(
    () =>
      Array.isArray(VN_BOOK_PAPER_PRESETS)
        ? VN_BOOK_PAPER_PRESETS.find((p) => p.id === bookletPaperPresetId) || null
        : null,
    [bookletPaperPresetId]
  );

  const extendedBookletPlan = useMemo(() => {
    if (!usesExtendedBooklet || pdfPages.length === 0) return null;
    try {
      const sheetW =
        legacyConfig.paperSizeKey === 'Custom'
          ? Number(legacyConfig.customPaperWidth) || 325
          : PAPER_SIZES[legacyConfig.paperSizeKey]?.width || 420;
      const sheetH =
        legacyConfig.paperSizeKey === 'Custom'
          ? Number(legacyConfig.customPaperHeight) || 430
          : PAPER_SIZES[legacyConfig.paperSizeKey]?.height || 297;
      const pagesMeta = pdfPages.map((p) => ({
        widthMm: Number(p?.trimWmm || p?.mediaWmm || 148),
        heightMm: Number(p?.trimHmm || p?.mediaHmm || 210),
      }));
      return computeExtendedBookletPlan({
        pagesMeta,
        bookletStyle,
        bookletBinding,
        brochureFoldType,
        pagesPerSignature,
        creepDirection: bookletCreepDirection,
        fillLastSaddle: bookletFillLastSaddle,
        nupPerSide: bookletNupPerSide,
        bindingGutterMm: bookletBindingGutterMm,
        otherGutterMm: bookletOtherGutterMm,
        twoUpBookletMode: bookletTwoUpMode,
        spineMillingMm: bookletSpineMillingMm,
        spineMarginMm: bookletSpineMarginMm,
        drawSignatureSpineMarks: bookletDrawSpineMarks,
        orientation,
        paperSize: legacyConfig.paperSizeKey,
        customW: Number(legacyConfig.customPaperWidth) || 325,
        customH: Number(legacyConfig.customPaperHeight) || 430,
        sheetWidthMm: orientation === 'landscape' ? Math.max(sheetW, sheetH) : Math.min(sheetW, sheetH),
        sheetHeightMm: orientation === 'landscape' ? Math.min(sheetW, sheetH) : Math.max(sheetW, sheetH),
        bleedMm,
        keepOriginalSize,
        margins: {
          top: marginTop,
          bottom: marginBottom,
          left: marginLeft,
          right: marginRight,
        },
        bookletCreep,
        coverPagesAtEnd,
        flipBack180: bookletBackToBack180,
      });
    } catch {
      return null;
    }
  }, [
    usesExtendedBooklet,
    pdfPages,
    legacyConfig,
    bookletStyle,
    bookletBinding,
    brochureFoldType,
    pagesPerSignature,
    bookletCreepDirection,
    bookletFillLastSaddle,
    bookletNupPerSide,
    bookletBindingGutterMm,
    bookletOtherGutterMm,
    bookletTwoUpMode,
    bookletSpineMillingMm,
    bookletSpineMarginMm,
    bookletDrawSpineMarks,
    orientation,
    bleedMm,
    keepOriginalSize,
    marginTop,
    marginBottom,
    marginLeft,
    marginRight,
    bookletCreep,
    coverPagesAtEnd,
    bookletBackToBack180,
  ]);

  const duplexFlipGuide = useMemo(() => {
    if (mode !== 'booklet') return null;
    try {
      return getDuplexFlipInstruction({
        bookletStyle,
        bookletBinding,
        orientation,
      });
    } catch {
      return null;
    }
  }, [mode, bookletStyle, bookletBinding, orientation]);

  const detectedCoverInfo = useMemo(() => {
    if (mode !== 'booklet' || sourceFiles.length === 0) {
      return { coverFileIndices: [], matchedNames: [] };
    }
    try {
      const filesForDetect = sourceFiles.map((s) => s?.file || s);
      return detectCoverFileIndices(filesForDetect) || { coverFileIndices: [], matchedNames: [] };
    } catch {
      return { coverFileIndices: [], matchedNames: [] };
    }
  }, [mode, sourceFiles]);

  // Authoritative V1/H.2 plan for Bình Tem Bế when handed off from BleedAndContourStudio.
  // Preview and Export ALWAYS share this exact single H.2 plan (NEVER silently falls back to legacy).
  const isV1StickerActive = mode === 'sticker' && Boolean(v1StickerPayload);
  const waitingForStickerLayout = isV1StickerActive && awaitingStickerLayout && Boolean(v1StickerPayload?.samplePdf);
  const handleDownloadSamplePdf = () => {
    const pdf = v1StickerPayload?.samplePdf;
    if (!pdf?.bytes) return;
    if (desktop) {
      // The sample download contains the complete PDF, even when only one page is enabled for imposition.
      const feature = {kind:'samples',count:Math.max(1,v1StickerPayload.pages?.length||0,v1StickerPayload.contoursMm?.length||0),source:v1StickerPayload.billingFeature || 'contour'};
      return saveFile(pdf.name, pdf.bytes, feature).catch(err => setError(err.message));
    }
    const url = URL.createObjectURL(new Blob([pdf.bytes], { type: 'application/pdf' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = pdf.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };
  const handleChooseStickerLayout = (nextCollation) => {
    setCollation(nextCollation);
    setSelectedImpositionOptionId(null);
    setCurrentSheetIndex(0);
    setZoom(1);
    setFocusRectMm(null);
    if (nextCollation === 'stepAndRepeat') {
      setStickerAutoFillSheet(true);
      setV1RepeatCompleteSets(false);
    } else if (v1StickerPayload?.samplePdf) {
      setStickerAutoFillSheet(false);
    }
    if (waitingForStickerLayout) {
      setInspectorTab('basic');
      setShowSettingsPanel(true);
      setAwaitingStickerLayout(false);
    }
  };
  const v1SelectedPages = useMemo(() => {
    if (!v1StickerPayload) return [];
    if (Array.isArray(v1StickerPayload.pages) && v1StickerPayload.pages.length > 0) {
      return v1StickerPayload.pages;
    }
    if (Array.isArray(v1StickerPayload.contoursMm) && v1StickerPayload.contoursMm.length > 0) {
      return [
        {
          pageNum: 1,
          contoursMm: v1StickerPayload.contoursMm,
          sourceSizeMm: v1StickerPayload.sourceSizeMm,
          cleanArtworkCanvas: v1StickerPayload.cleanArtworkCanvas || null,
          bleedOffsetMm: v1StickerPayload.bleedOffsetMm || 0,
        },
      ];
    }
    return [];
  }, [v1StickerPayload]);

  const v1ActivePages = useMemo(() => {
    const enabled = v1SelectedPages.filter((pg) => !v1DisabledPageNums[pg.pageNum]);
    return enabled.length > 0 ? enabled : v1SelectedPages.slice(0, 1);
  }, [v1SelectedPages, v1DisabledPageNums]);

  const effectiveV1StickerPayload = useMemo(() => {
    if (!v1StickerPayload) return null;
    if (!Array.isArray(v1StickerPayload.pages) || v1StickerPayload.pages.length <= 1) {
      return v1StickerPayload;
    }
    if (v1ActivePages.length === v1StickerPayload.pages.length) {
      return v1StickerPayload;
    }
    return {
      ...v1StickerPayload,
      pages: v1ActivePages,
      contoursMm: v1ActivePages.flatMap((pg) => pg.contoursMm || []),
    };
  }, [v1StickerPayload, v1ActivePages]);

  const v1IsSingleContourMode =
    v1ActivePages.length > 0 &&
    v1ActivePages.every((pg) => (pg?.contoursMm?.length || 0) === 1) &&
    stickerUnit !== 'sheet';
  const v1CanRepeatCompleteSets =
    stickerUnit !== 'sheet' &&
    ((v1ActivePages.length === 1 && (v1ActivePages[0]?.contoursMm?.length || 0) > 1) ||
      (v1ActivePages.length > 1 && v1ActivePages.every((pg) => (pg?.contoursMm?.length || 0) === 1)));
  const v1RepeatCompleteSetsActive = v1RepeatCompleteSets && v1CanRepeatCompleteSets;

  // Reset export record only when source payload changes (preserve across config edits so STALE_EXPORT_VS_PREVIEW alerts!)
  useEffect(() => {
    setV1LastExport(null);
    setV1ParityCheck(null);
    setSelectedImpositionOptionId(null);
  }, [v1StickerPayload]);

  const handleCancelV1Compute = useCallback(() => {
    v1ComputeReqIdRef.current += 1;
    v1ComputeAbortRef.current?.abort();
    v1ComputeAbortRef.current = null;
    cancelActiveComputeWorker();
    setV1PlanLoading(false);
    if (v1RepeatCompleteSetsActive) {
      keepCanceledMsgOnceRef.current = true;
      setV1RepeatCompleteSets(false);
      setV1ComputeCanceledMsg('Đã hủy nhân bộ để đầy tờ và quay lại cách xếp trước đó.');
      return;
    }
    setV1ComputeCanceledMsg(
      stickerLayout === 'honeycomb'
        ? 'Đã hủy xếp Tổ Ong — đã chuyển về Xếp tối ưu (Lưới) tức thì.'
        : 'Đã hủy lồng khớp nền — đã chuyển về Xếp tối ưu (Lưới) tức thì.'
    );
    if (stickerLayout === 'nesting' || stickerLayout === 'honeycomb') {
      keepCanceledMsgOnceRef.current = true;
      setSelectedImpositionOptionId(null);
      setStickerLayout('optimal');
    }
  }, [stickerLayout, v1RepeatCompleteSetsActive]);

  useEffect(() => {
    if (!isV1StickerActive || waitingForStickerLayout) {
      v1ComputeReqIdRef.current += 1;
      v1ComputeAbortRef.current?.abort();
      v1ComputeAbortRef.current = null;
      cancelActiveComputeWorker();
      setV1PlanLoading(false);
      setV1ComputeCanceledMsg(null);
      setV1PlanState(null);
      setV1ParityCheck(null);
      return;
    }
    const reqId = ++v1ComputeReqIdRef.current;
    v1ComputeAbortRef.current?.abort();
    cancelActiveComputeWorker();
    const controller = new AbortController();
    v1ComputeAbortRef.current = controller;
    if (keepCanceledMsgOnceRef.current) {
      keepCanceledMsgOnceRef.current = false;
    } else {
      setV1ComputeCanceledMsg(null);
    }
    setV1PlanLoading(true);
    let cancelled = false;
    const isCurrentRun = () =>
      !cancelled &&
      !controller.signal.aborted &&
      v1ComputeAbortRef.current === controller &&
      v1ComputeReqIdRef.current === reqId;

    (async () => {
      try {
        const isSingleContourMode = v1IsSingleContourMode;
        const parsedQty = parseInt((stickerQtyInput || '').trim(), 10);
        const globalRun = !isSingleContourMode && Number.isFinite(parsedQty) && parsedQty >= 1 ? parsedQty : 1;
        const quantityByPage = isSingleContourMode
          ? Object.fromEntries(
              v1ActivePages.map((pg) => [
                pg.pageNum,
                v1PageRunCounts[pg.pageNum] || (Number.isFinite(parsedQty) && parsedQty >= 1 ? parsedQty : 0),
              ])
            )
          : null;
        const runCountByPage = !isSingleContourMode ? v1PageRunCounts : null;

        const res = await buildV1StickerTabPlan({
          v1Payload: effectiveV1StickerPayload,
          config: {
            ...config,
            repeatCompleteSets: v1RepeatCompleteSetsActive,
            multiShapeTrueNest: Boolean(v1MultiShapeTrueNest || stickerLayout === 'nesting'),
            multiNestAllocationMode: v1MultiNestAllocationMode,
            safePolygonMm: parametricMarkLayout?.safePolygonMm || null,
            markStrokeMm: sopMachineId === 'avitech_sop' ? 0.40 : (activeMachineProfile?.strokeMm || 1.0),
            orientationDotsCount: sopMachineId === 'avitech_sop' ? 2 : (activeMachineProfile?.orientationDotsCount || 0),
            customSlugText,
            abortSignal: controller.signal,
            onComputeProgress: (ev) => {
              if (isCurrentRun() && Number.isFinite(Number(ev?.percent))) {
                setV1PlanProgressPct((prev) => Math.max(prev, Number(ev.percent)));
              }
            },
          },
          bleedPolicy: v1BleedPolicy,
          bleedOverlapConfirmed: v1BleedOverlapConfirmed,
          bleedOverlapJustification: v1BleedPolicy === 'allow_overlap' ? v1BleedOverlapJustification : null,
          runCount: globalRun,
          runCountByPage,
          quantityByPage,
          fillSpareSlots: v1FillSpareSlots,
          pipelineCache: v1PipelineCacheRef.current,
        });
        if (isCurrentRun()) {
          setV1PlanState(res);
          setV1PlanLoading(false);
          setError(null);
        }
      } catch (err) {
        if (isComputeAbortError(err) || controller.signal.aborted) {
          if (v1ComputeAbortRef.current === controller && v1ComputeReqIdRef.current === reqId) {
            setV1PlanLoading(false);
          }
          return;
        }
        if (isCurrentRun()) {
          setV1PlanLoading(false);
          setV1PlanState({
            supported: false,
            unsupportedReasons: [err?.message || 'Không thể lập kế hoạch bình tem.'],
            warnings: [],
            checkpoint: null,
            previewPlan: null,
          });
          setError(null);
        }
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    isV1StickerActive,
    waitingForStickerLayout,
    effectiveV1StickerPayload,
    v1ActivePages,
    config,
    v1BleedPolicy,
    v1BleedOverlapConfirmed,
    v1BleedOverlapJustification,
    v1PageRunCounts,
    stickerQtyInput,
    v1FillSpareSlots,
    v1RepeatCompleteSetsActive,
    v1MultiShapeTrueNest,
    v1MultiNestAllocationMode,
  ]);

  const appliedStickerMargins = isV1StickerActive && !v1PlanLoading && v1PlanState?.supported
    ? v1PlanState.effectiveMarginsMm
    : null;
  const stickerMarginsConstrained = appliedStickerMargins && [
    [appliedStickerMargins.top, marginTop], [appliedStickerMargins.bottom, marginBottom],
    [appliedStickerMargins.left, marginLeft], [appliedStickerMargins.right, marginRight],
  ].some(([effective, entered]) => Math.abs(effective - Number(entered)) > 0.01);
  const minStickerBonInsetMm = Math.max(7, activeMachineProfile?.minMarkInsetMm ?? 7);

  const plan = isV1StickerActive
    ? v1PlanState?.previewPlan || {
        mode: 'sticker',
        isV1Authoritative: true,
        sheetWidthMm: 330,
        sheetHeightMm: 390,
        sheetDim: { width: 330, height: 390 },
        sheets: [],
        totalSheets: 0,
        totalPlacements: 0,
        jobChecks: [],
        summary: {
          itemsPerSheet: 0,
          primaryCount: 0,
          secondaryCount: 0,
          utilizationPct: 0,
          ratioSheetsNeeded: 0,
          totalPlacedItems: 0,
          totalNeededItems: 0,
          physicalSheets: 0,
          trimW: 0,
          trimH: 0,
        },
        stats: { pagesPerSheet: 0, totalSheets: 0 },
      }
    : extendedBookletPlan && Array.isArray(extendedBookletPlan.sheets) && extendedBookletPlan.sheets.length > 0
    ? {
        ...legacyPlan,
        ...extendedBookletPlan,
        sheets:
          extendedBookletPlan.twoUpActive && extendedBookletPlan.centerSplitLineMm
            ? extendedBookletPlan.sheets.map((sh) => {
                const splitLine = extendedBookletPlan.centerSplitLineMm;
                const existingFolds = Array.isArray(sh.foldLinesMm) ? sh.foldLinesMm : [];
                const alreadyHasSplit = existingFolds.some(
                  (fl) =>
                    Math.abs((fl.x1 ?? 0) - splitLine.x1) < 0.01 &&
                    Math.abs((fl.y1 ?? 0) - splitLine.y1) < 0.01 &&
                    Math.abs((fl.x2 ?? 0) - splitLine.x2) < 0.01 &&
                    Math.abs((fl.y2 ?? 0) - splitLine.y2) < 0.01
                );
                return alreadyHasSplit
                  ? sh
                  : {
                      ...sh,
                      centerSplitLineMm: splitLine,
                      foldLinesMm: [...existingFolds, splitLine],
                    };
              })
            : extendedBookletPlan.sheets,
        sheetDim: extendedBookletPlan.sheetDim || legacyPlan.sheetDim,
        summary: extendedBookletPlan.summary || legacyPlan.summary,
        stats: extendedBookletPlan.stats || legacyPlan.stats,
      }
    : legacyPlan;

  // Live Preview-vs-Export Parity verification (Phase 3)
  useEffect(() => {
    if (!isV1StickerActive || !v1PlanState || !v1PlanState.supported) {
      setV1ParityCheck(null);
      return;
    }
    let cancelled = false;
    (async () => {
      const parity = await checkPreviewVsExportParity({
        v1PlanState,
        lastExport: v1LastExport,
      });
      if (!cancelled) {
        // If export returned byte-verified parity AND signature still matches, preserve byte-level result
        if (
          v1LastExport?.previewParity &&
          v1LastExport.previewParitySignature === v1PlanState.previewParitySignature
        ) {
          setV1ParityCheck(v1LastExport.previewParity);
        } else {
          setV1ParityCheck(parity);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isV1StickerActive, v1PlanState, v1LastExport]);

  const pairThumbnails = useMemo(() => {
    if (mode !== 'sticker' || !plan?.sheets?.length) return [];
    return buildPairThumbnailsModel(plan, { parityReport: v1ParityCheck });
  }, [mode, plan, v1ParityCheck]);

  const applySopMachinePreset = useCallback(
    (nextSopId) => {
      if (nextSopId === SOP_MACHINE_IDS.GRAPHTEC) {
        const gp = SOP_MACHINE_PRESETS.graphtec_sop;
        setSopMachineId('graphtec_sop');
        setMachineProfileId(gp?.machineProfileId || 'graphtec_arms_t2');
        setPontType(gp?.pontType || 'graphtecType2');
        setPontMarginMm(gp?.markInsetMm ?? 10);
        setPontSizeMm(gp?.markSizeMm ?? 10);
        setGraphtecMarginPreset(GRAPHTEC_MARGIN_PRESETS.COMPACT_ECONOMY);
        setSafeZoneCornerStyle(SAFE_ZONE_CORNER_STYLES.CHAMFER_45);
        setMarginTop(gp?.safeMarginsMm?.top ?? 15);
        setMarginBottom(gp?.safeMarginsMm?.bottom ?? 25);
        setMarginLeft(gp?.safeMarginsMm?.left ?? 15);
        setMarginRight(gp?.safeMarginsMm?.right ?? 15);
        if (getDecalSubstratePreset(decalSubstrateId)?.requiresHighContrastMark) {
          setMarkColorMode(MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK);
        }
      } else if (nextSopId === SOP_MACHINE_IDS.AVITECH) {
        const ap = SOP_MACHINE_PRESETS.avitech_sop;
        const resolvedInsetMm = resolveAvitechMarkInsetMm(activeSheetW, activeSheetH);
        setSopMachineId('avitech_sop');
        setMachineProfileId(ap?.machineProfileId || 'sheet_l_inward');
        setPontType(ap?.pontType || 'graphtec');
        setPontMarginMm(resolvedInsetMm);
        setPontSizeMm(ap?.markSizeMm ?? 5);
        setSafeZoneCornerStyle(SAFE_ZONE_CORNER_STYLES.NOTCH_90);
        setMarkColorMode(MARK_COLOR_MODES.STANDARD_K100);
        setMarginTop(ap?.safeMarginsMm?.top ?? 8);
        setMarginBottom(ap?.safeMarginsMm?.bottom ?? 8);
        setMarginLeft(ap?.safeMarginsMm?.left ?? 8);
        setMarginRight(ap?.safeMarginsMm?.right ?? 8);
      } else {
        setSopMachineId('custom');
      }
    },
    [decalSubstrateId, activeSheetW, activeSheetH]
  );

  const applyGraphtecMarginLevel = useCallback((level) => {
    if (level === 'tight') {
      setGraphtecMarginPreset(GRAPHTEC_MARGIN_PRESETS.COMPACT_ECONOMY);
      setMarginTop(12);
      setMarginBottom(20);
      setMarginLeft(12);
      setMarginRight(12);
    } else if (level === 'safe') {
      setGraphtecMarginPreset(GRAPHTEC_MARGIN_PRESETS.STANDARD_SAFE);
      setMarginTop(22);
      setMarginBottom(32);
      setMarginLeft(20);
      setMarginRight(20);
    } else {
      // 'standard' — Chuẩn xưởng Graphtec (15/15/15/25mm)
      setGraphtecMarginPreset(GRAPHTEC_MARGIN_PRESETS.COMPACT_ECONOMY);
      setMarginTop(15);
      setMarginBottom(25);
      setMarginLeft(15);
      setMarginRight(15);
    }
  }, []);

  const applyMachineChoice = useCallback(
    (choice) => {
      setActiveMachineChoice(choice);
      if (choice === 'graphtec') {
        applySopMachinePreset(SOP_MACHINE_IDS.GRAPHTEC);
        setProductionTarget(PRODUCTION_TARGETS.WORKSHOP_SOP);
      } else if (choice === 'avitech') {
        applySopMachinePreset(SOP_MACHINE_IDS.AVITECH);
        setProductionTarget(PRODUCTION_TARGETS.WORKSHOP_SOP);
      } else if (choice === 'cameracut') {
        setSopMachineId('custom');
        setMachineProfileId('cn_circle');
        setPontType('circle5mm');
        setPontMarginMm(10);
        setPontSizeMm(5);
        setSafeZoneCornerStyle(SAFE_ZONE_CORNER_STYLES.NOTCH_90);
        setMarginTop(10);
        setMarginBottom(10);
        setMarginLeft(10);
        setMarginRight(10);
        setProductionTarget(PRODUCTION_TARGETS.CAMERACUT);
      }
    },
    [applySopMachinePreset]
  );

  const handleDecalSubstrateChange = useCallback(
    (nextDecalId) => {
      setDecalSubstrateId(nextDecalId);
      const preset = getDecalSubstratePreset(nextDecalId);
      if (preset?.requiresGraphtec) {
        applySopMachinePreset('graphtec_sop');
        setMarkColorMode(MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK);
      }
      if (preset?.preferSingleKnife) {
        if (stickerLayout === 'honeycomb' || stickerLayout === 'nesting') {
          v1ComputeReqIdRef.current += 1;
          v1ComputeAbortRef.current?.abort();
          v1ComputeAbortRef.current = null;
          cancelActiveComputeWorker();
          setSelectedImpositionOptionId(null);
          setStickerLayout('optimal');
        }
        setSingleCut1Dao(true);
        setStraightGridCutlines1Dao(true);
        setGutterX(0);
        setGutterY(0);
      }
    },
    [applySopMachinePreset, stickerLayout]
  );

  const parametricSafeZoneStats = useMemo(() => {
    if (!parametricMarkLayout) return null;
    const activeSheet = plan?.sheets?.[currentSheetIndex] || plan?.sheets?.[0];
    const placements = activeSheet?.placements || [];
    if (placements.length === 0) {
      return { total: 0, safeCount: 0, clashingCount: 0, quietZoneClashCount: 0 };
    }
    const normalizedPlacements = placements.map((p) => ({
      ...p,
      w: p.w ?? p.trimW ?? 0,
      h: p.h ?? p.trimH ?? 0,
    }));
    const filtered = filterPlacementsBySafeZone(normalizedPlacements, parametricMarkLayout);
    const safeList = Array.isArray(filtered?.kept) ? filtered.kept : [];
    const clashingCount = Number.isFinite(filtered?.excludedCount)
      ? filtered.excludedCount
      : Array.isArray(filtered?.excluded)
        ? filtered.excluded.length
        : Math.max(0, placements.length - safeList.length);
    const cornerZones = Array.isArray(parametricMarkLayout.cornerExclusionZonesMm)
      ? parametricMarkLayout.cornerExclusionZonesMm
      : [];
    let quietZoneClashCount = 0;
    for (const p of normalizedPlacements) {
      const px0 = Number(p.xMm ?? p.x ?? 0);
      const py0 = Number(p.yMm ?? p.y ?? 0);
      const pw = Number(p.wMm ?? p.w ?? 0);
      const ph = Number(p.hMm ?? p.h ?? 0);
      if (pw > 0 && ph > 0) {
        const px1 = px0 + pw;
        const py1 = py0 + ph;
        const hitsCorner = cornerZones.some(
          (z) => px0 < z.x1Mm && px1 > z.x0Mm && py0 < z.y1Mm && py1 > z.y0Mm
        );
        if (hitsCorner) quietZoneClashCount += 1;
      }
    }
    return {
      total: placements.length,
      safeCount: safeList.length,
      clashingCount,
      quietZoneClashCount,
    };
  }, [parametricMarkLayout, plan, currentSheetIndex]);

  const { activeLabelW, activeLabelH } = useMemo(() => {
    const activeSheet = plan?.sheets?.[currentSheetIndex] || plan?.sheets?.[0];
    const firstPl = activeSheet?.placements?.[0];
    const v1FirstBbox = v1SelectedPages?.[0]?.contoursMm?.[0]?.bboxMm;
    const fp = pdfPages?.[0];
    const w =
      Number(plan?.summary?.trimW) > 0
        ? Number(plan.summary.trimW)
        : Number(firstPl?.trimW || firstPl?.w) > 0
          ? Number(firstPl.trimW || firstPl.w)
          : Number(v1FirstBbox?.w) > 0
            ? Number(v1FirstBbox.w)
            : Number(fp?.trimWmm || fp?.mediaWmm) > 0
              ? Number(fp.trimWmm || fp.mediaWmm)
              : 50;
    const h =
      Number(plan?.summary?.trimH) > 0
        ? Number(plan.summary.trimH)
        : Number(firstPl?.trimH || firstPl?.h) > 0
          ? Number(firstPl.trimH || firstPl.h)
          : Number(v1FirstBbox?.h) > 0
            ? Number(v1FirstBbox.h)
            : Number(fp?.trimHmm || fp?.mediaHmm) > 0
              ? Number(fp.trimHmm || fp.mediaHmm)
              : 50;
    return { activeLabelW: w, activeLabelH: h };
  }, [plan, currentSheetIndex, v1SelectedPages, pdfPages]);

  const parseSopPrintSpecParts = useCallback((rawSpec) => {
    const parts = String(rawSpec || '')
      .split(/\s*-\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) {
      return { printSpec: '4m1s', finishCode: 'ktp', copyLabel: '01 copy' };
    }
    return {
      printSpec: parts[0] || '4m1s',
      finishCode: parts[1] || '',
      copyLabel: parts.slice(2).join(' - ') || '',
    };
  }, []);

  useEffect(() => {
    if (isCustomSlugManual) return;
    const ord = (sopOrderCode || '').trim();
    const brd = (sopBrandCode || '').trim();
    if (!ord && !brd) {
      if (customSlugText !== '') setCustomSlugText('');
      return;
    }
    const specParts = parseSopPrintSpecParts(sopPrintSpec);
    const formattedPrintName = formatProductionFilename({
      orderCode: ord,
      brandCode: brd,
      sheetWidthMm: activeSheetW,
      sheetHeightMm: activeSheetH,
      labelWidthMm: activeLabelW,
      labelHeightMm: activeLabelH,
      printSpec: specParts.printSpec,
      finishCode: specParts.finishCode,
      copyLabel: specParts.copyLabel,
      role: 'print',
    });
    const nextSlug = String(formattedPrintName || '').replace(/\.pdf$/i, '').trim();
    if (nextSlug && nextSlug !== customSlugText) {
      setCustomSlugText(nextSlug);
    }
  }, [
    isCustomSlugManual,
    sopOrderCode,
    sopBrandCode,
    sopPrintSpec,
    activeSheetW,
    activeSheetH,
    activeLabelW,
    activeLabelH,
    customSlugText,
    parseSopPrintSpecParts,
  ]);

  const sopEvaluation = useMemo(() => {
    const labelWidthMm = activeLabelW;
    const labelHeightMm = activeLabelH;
    const activeGutterMm = Math.min(Number(gutterX) || 0, Number(gutterY) || 0);
    const activeBleedMm =
      isV1StickerActive && Number(v1StickerPayload?.bleedOffsetMm ?? v1SelectedPages?.[0]?.bleedOffsetMm) > 0
        ? Number(v1StickerPayload?.bleedOffsetMm ?? v1SelectedPages?.[0]?.bleedOffsetMm)
        : Number(bleedMm) || 0;
    const isRectStraightCut = Boolean(
      !isNonOrthogonalStickerLayout &&
        ((stickerShape === 'rect' && Number(cornerRadiusMm) === 0) || effectiveStraightGrid1Dao)
    );
    return resolveSopRules({
      sopMachineId,
      decalId: decalSubstrateId,
      labelWidthMm,
      labelHeightMm,
      isRectStraightCut,
      sameBgOrWhiteBg: sopSameBgOrWhiteBg,
      hasBorderNearCut: sopHasBorderNearCut,
      singleCut1Dao: effectiveSingleCut1Dao,
      gutterMm: activeGutterMm,
      bleedMm: activeBleedMm,
      markColorMode,
      outsideSafeZoneCount: parametricSafeZoneStats?.clashingCount ?? 0,
      quietZoneClashCount: parametricSafeZoneStats?.quietZoneClashCount ?? 0,
    });
  }, [
    activeLabelW,
    activeLabelH,
    gutterX,
    gutterY,
    isV1StickerActive,
    v1StickerPayload,
    v1SelectedPages,
    bleedMm,
    stickerShape,
    cornerRadiusMm,
    isNonOrthogonalStickerLayout,
    effectiveStraightGrid1Dao,
    sopMachineId,
    decalSubstrateId,
    sopSameBgOrWhiteBg,
    sopHasBorderNearCut,
    effectiveSingleCut1Dao,
    markColorMode,
    parametricSafeZoneStats,
  ]);

  const straightGridSummaries = useMemo(() => {
    if (
      mode !== 'sticker' ||
      isNonOrthogonalStickerLayout ||
      !effectiveSingleCut1Dao ||
      !effectiveStraightGrid1Dao
    ) {
      return [];
    }
    return (plan?.sheets || []).map((activeSheet) => {
      const placements = activeSheet?.placements || [];
      if (placements.length === 0) return null;
      const first = placements[0];
      const cellWmm = Number(first?.trimW) || Number(plan?.summary?.trimW) || 50;
      const cellHmm = Number(first?.trimH) || Number(plan?.summary?.trimH) || 50;
      if (!(cellWmm > 0 && cellHmm > 0)) return null;

      const uniqueX = Array.from(
        new Set(placements.map((p) => Number(Number(p.x || 0).toFixed(2))))
      ).sort((a, b) => a - b);
      const uniqueY = Array.from(
        new Set(placements.map((p) => Number(Number(p.y || 0).toFixed(2))))
      ).sort((a, b) => a - b);
      const originXmm = uniqueX[0] ?? 0;
      const originYmm = uniqueY[0] ?? 0;

      // Strict orthogonal grid verification: never emit straight grid lines if any item is rotated to a different cell size or staggered off-grid!
      const isOrthogonalZeroGutterGrid = placements.every((p) => {
        const pw = Number(p?.trimW) || cellWmm;
        const ph = Number(p?.trimH) || cellHmm;
        if (Math.abs(pw - cellWmm) > 0.25 || Math.abs(ph - cellHmm) > 0.25) {
          return false;
        }
        const colStep = (Number(p.x || 0) - originXmm) / cellWmm;
        const rowStep = (Number(p.y || 0) - originYmm) / cellHmm;
        return (
          Math.abs(colStep - Math.round(colStep)) * cellWmm <= 0.25 &&
          Math.abs(rowStep - Math.round(rowStep)) * cellHmm <= 0.25
        );
      });
      if (!isOrthogonalZeroGutterGrid) {
        // Support mixed 0°+90° Dutch-Cut 1-dao layouts (e.g. 115×70mm -> 10 horiz + 3 vert = 13 items/sheet)
        const exactBoxes =
          config.avoidCornerMarks !== false
            ? buildExactPontMarkKeepOutBoxes(
                activeSheet?.pontMarks || [],
                plan?.sheetDim?.width || 330,
                plan?.sheetDim?.height || 390,
                config.clusterSplit || 'none'
              )
            : [];
        return generateDeduplicated1DaoCutlinesFromPlacements(placements, {
          overcutMm: 1.5,
          sheetWidthMm: plan?.sheetDim?.width || 330,
          sheetHeightMm: plan?.sheetDim?.height || 390,
          cornerBoxes: exactBoxes,
        });
      }

      return generateStraightGridCutlines({
        originXmm,
        originYmm,
        cols: Math.max(1, uniqueX.length),
        rows: Math.max(1, uniqueY.length),
        cellWmm,
        cellHmm,
        overcutMm: 1.5,
      });
    });
  }, [
    mode,
    isNonOrthogonalStickerLayout,
    effectiveSingleCut1Dao,
    effectiveStraightGrid1Dao,
    plan,
    config.avoidCornerMarks,
    config.clusterSplit,
  ]);
  const straightGridSummary = straightGridSummaries[currentSheetIndex] || straightGridSummaries[0] || null;

  const canvasPreviewPlan = useMemo(() => {
    if (!straightGridSummaries.some((summary) => summary?.allLines?.length)) return plan;
    return {
      ...plan,
      sheets: plan.sheets.map((sheet, index) => {
        const lines = straightGridSummaries[index]?.allLines;
        return lines?.length
          ? { ...sheet, stickerCutPaths: lines.map(({ x1, y1, x2, y2 }) => ({ kind: 'line', x1, y1, x2, y2 })) }
          : sheet;
      }),
    };
  }, [plan, straightGridSummaries]);

  const pdfBleedAssessment = useMemo(
    () =>
      assessPdfBleedReadiness(pdfPages, {
        targetTrimW: mode === 'grid' && finishedSizePreset !== 'auto' ? Number(targetTrimW) || 0 : 0,
        targetTrimH: mode === 'grid' && finishedSizePreset !== 'auto' ? Number(targetTrimH) || 0 : 0,
        autoCropInk,
        bleedMm,
      }),
    [pdfPages, mode, finishedSizePreset, targetTrimW, targetTrimH, autoCropInk, bleedMm]
  );

  const activeDeviceProfile = useMemo(() => {
    if (activeMachineChoice === 'graphtec' || sopMachineId === 'graphtec_sop') {
      return CAMERACUT_DEVICE_PROFILES.graphtec_arms;
    }
    if (activeMachineChoice === 'avitech' || sopMachineId === 'avitech_sop') {
      return CAMERACUT_DEVICE_PROFILES.avitech_camera;
    }
    return CAMERACUT_DEVICE_PROFILES.cameracut_standard;
  }, [activeMachineChoice, sopMachineId]);

  const duplexBackDescriptor = useMemo(() => {
    if (mode !== 'sticker' || !stickerDuplexMirror) return null;
    const sheets = canvasPreviewPlan?.sheets || [];
    const activeFront = sheets[Math.min(currentSheetIndex, Math.max(0, sheets.length - 1))] || null;
    if (!activeFront) return null;
    return buildDuplexPreviewSheetDescriptor(activeFront, {
      mirrorAxis: stickerMirrorAxis,
      mirrorArtwork: stickerBackArtworkMirrored,
      backOffsetXmm: stickerBackOffsetXmm,
      backOffsetYmm: stickerBackOffsetYmm,
    });
  }, [
    mode,
    stickerDuplexMirror,
    canvasPreviewPlan,
    currentSheetIndex,
    stickerMirrorAxis,
    stickerBackArtworkMirrored,
    stickerBackOffsetXmm,
    stickerBackOffsetYmm,
  ]);

  const stickerPreflight = useMemo(
    () => isV1StickerActive ? buildStickerPreflightReport(v1PlanState) : null,
    [isV1StickerActive, v1PlanState],
  );
  const isExportSynced =
    !isRecomputingPlan &&
    !waitingForStickerLayout &&
    !v1PlanLoading &&
    !loading &&
    !exporting &&
    !stickerPreflight?.blocking &&
    (isV1StickerActive ? Boolean(v1PlanState?.supported && v1PlanState?.checkpoint) : sourceFiles.length > 0 && plan.sheets.length > 0);

  const packageManifestPreview = useMemo(() => {
    const base = isV1StickerActive
      ? v1StickerPayload?.sourceFileName || 'tem'
      : sourceFiles[0]?.file?.name || 'tem';
    return buildPackageManifestPreview({
      targetId: productionTarget,
      baseName: base,
      sheetCount: Math.max(1, plan?.sheets?.length || 1),
      duplexMode: stickerDuplexMode,
      knifeRole: stickerKnifeRole,
      includeDxf: cameraCutIncludeDxf,
      includeSvg: cameraCutIncludeSvg,
      includeIllustratorJsx: illustratorIncludeJsx,
      deviceProfile: activeDeviceProfile,
    });
  }, [
    isV1StickerActive,
    v1StickerPayload?.sourceFileName,
    sourceFiles,
    productionTarget,
    plan?.sheets?.length,
    stickerDuplexMode,
    stickerKnifeRole,
    cameraCutIncludeDxf,
    cameraCutIncludeSvg,
    illustratorIncludeJsx,
    activeDeviceProfile,
  ]);

  const stickerYieldMetrics = useMemo(() => {
    const perSheet = Math.max(0, Number(v1PlanState?.summary?.stickersPerSheet ?? plan?.summary?.itemsPerSheet) || 0);
    const parsedReq = parseInt((stickerQtyInput || '').trim(), 10);
    const reqTotal = Number.isFinite(parsedReq) && parsedReq > 0 ? parsedReq : 0;
    const sheetsNeeded =
      Number(v1PlanState?.summary?.physicalSheets) ||
      (reqTotal > 0 && perSheet > 0 ? Math.ceil(reqTotal / perSheet) : Math.max(1, plan?.sheets?.length || 1));
    const produced = perSheet * sheetsNeeded;
    const spare = reqTotal > 0 ? Math.max(0, produced - reqTotal) : 0;
    return { perSheet, reqTotal, sheetsNeeded, produced, spare };
  }, [v1PlanState?.summary, plan?.summary?.itemsPerSheet, plan?.sheets?.length, stickerQtyInput]);

  const handleShowPreflightLocation = useCallback(({ focus, sheetIndex, label }, issue) => {
    setInspectedPageIndex(null);
    setCurrentSheetIndex(sheetIndex);
    setDuplexPreviewMode('front');
    setShowCutLayer(true);
    if (issue.code === 'REG_MARK_INTRUSION') setShowMarksLayer(true);
    if (issue.code.startsWith('BLEED') || issue.code === 'REG_MARK_INTRUSION') {
      setShowBleedOverlay(true);
      setOverlayShowBleed(true);
    }
    setFocusRectMm({
      ...focus, sheetIndex, label: label || issue.title,
      kind: issue.severity === 'info' ? 'waste_bleed_info' : issue.severity === 'warning' ? 'gap_short' : 'cut_overlap',
    });
  }, []);

  useEffect(() => { setFocusRectMm(null); }, [canvasPreviewPlan]);

  // Auto-collapse Left Pages Sidebar on narrow viewports so center preview stays prioritized
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onResize = () => {
      if (window.innerWidth < 1120) {
        setShowPagesSidebar(false);
      }
    };
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const exportFeature = (role='print') => {
    const sticker=mode==='sticker'||isV1StickerActive;
    const dims=isV1StickerActive?v1ActivePages.map(p=>[p.sourceSizeMm?.w,p.sourceSizeMm?.h]):pdfPages.map(p=>[p.trimWmm||p.mediaWmm,p.trimHmm||p.mediaHmm]);
    const single=v1ActivePages.length===1&&v1ActivePages[0]?.contoursMm?.length===1;
    const source=v1StickerPayload?.billingFeature;
    return {kind:'impose',single,
      role,sticker,stack:collation==='cutAndStack'&&(mode==='grid'||sticker),
      sources:[...sourceFiles.map(s=>s.file?.billingFeature),
        isV1StickerActive&&source].filter(Boolean),
      dimensions:sticker||mode==='grid'?dims.filter(pair=>pair.every(x=>Number(x)>0)).map(pair=>pair.map(Number)):[],
      nest:(isV1StickerActive&&v1MultiShapeTrueNest)||stickerLayout==='nesting',
      sets:isV1StickerActive&&v1RepeatCompleteSetsActive,
      runs:isV1StickerActive&&v1IsSingleContourMode?v1ActivePages.map(p=>Number(v1PageRunCounts[p.pageNum]||1)):[],
      duplex:stickerDuplexMirror,knife:stickerKnifeRole!==KNIFE_ROLES.KISS_CUT,
      optimized:toolpathPreset!=='original',
      vector:role==='package'&&[PRODUCTION_TARGETS.CAMERACUT,PRODUCTION_TARGETS.CORELDRAW].includes(productionTarget),
    };
  };
  const handleExportProductionPackage = async () => {
    if (!isExportSynced) return;
    if (!isV1StickerActive) {
      await handleDownload('print');
      return;
    }
    setLoading(true);
    setError(null);
    setSuccess(false);
    try {
      const base = (v1StickerPayload?.sourceFileName || 'tem').replace(/\.[^.]+$/, '');
      const resolvedLayerScheme = sopMachineId === 'graphtec_sop' ? 'graphtec_vn' : 'kts_vn';
      const resolvedStrokeMm =
        sopMachineId === 'avitech_sop' ? 0.40 : activeMachineProfile?.strokeMm ?? 1.0;
      const resolvedOrientationDots =
        sopMachineId === 'avitech_sop' ? true : Boolean(activeMachineProfile?.orientationDots);
      const resolvedOrientationDotsCount =
        sopMachineId === 'avitech_sop'
          ? 2
          : activeMachineProfile?.orientationDotsCount ?? (activeMachineProfile?.orientationDots ? 3 : 0);

      const pkg = await exportProductionPackage({
        targetId: productionTarget,
        v1PlanState,
        baseName: base,
        duplexConfig: {
          duplexMode: stickerDuplexMode,
          mirrorAxis: stickerMirrorAxis,
          mirrorArtwork: stickerBackArtworkMirrored,
          backOffsetXmm: stickerBackOffsetXmm,
          backOffsetYmm: stickerBackOffsetYmm,
          backSourceBytes: stickerBackSource?.bytes || null,
          backSourceMime: stickerBackSource?.mimeType || 'image/png',
          backPageIndex: stickerBackSource?.pageIndex || 0,
        },
        knifeRole: stickerKnifeRole,
        toolpathPreset,
        deviceProfile: activeDeviceProfile,
        pontType,
        markColorMode,
        layerScheme: resolvedLayerScheme,
        markStrokeMm: resolvedStrokeMm,
        orientationDots: resolvedOrientationDots,
        orientationDotsCount: resolvedOrientationDotsCount,
        safePolygonMm: parametricMarkLayout?.safePolygonMm || null,
        straightGridCutlines: effectiveStraightGrid1Dao ? straightGridSummary : null,
        toolpathPreset,
        includeDxf: cameraCutIncludeDxf,
        includeSvg: cameraCutIncludeSvg,
        cameraCutSheets: canvasPreviewPlan?.sheets,
        includeIllustratorJsx: illustratorIncludeJsx,
      });

      const blob = new Blob([pkg.zipBytes], { type: 'application/zip' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = pkg.zipFileName;
      document.body.appendChild(a);
      await saveAnchor(a,exportFeature('package'));
      a.remove();
      setTimeout(() => window.URL.revokeObjectURL(url), 15000);

      setV1LastExport({
        status: pkg.bundle?.finalCheck?.status || 'PASS',
        finalCheck: pkg.bundle?.finalCheck || null,
        postExportVerification: pkg.bundle?.postExportVerification || null,
        geometryReport: pkg.bundle?.geometryReport || null,
        machineReport: pkg.bundle?.machineReport || null,
        previewParitySignature: pkg.planSignature || v1PlanState.previewParitySignature || null,
        previewParity: pkg.bundle?.previewParity || null,
        cutSplitCount: pkg.files.length,
        exportKind: `package_${productionTarget}`,
        warnings: pkg.bundle?.finalCheck?.warnings || [],
      });
      setProjectStatusNote(`Đã xuất gói sản xuất ${pkg.zipFileName} (${pkg.files.length} tệp đồng bộ).`);
      setSuccess(true);
    } catch (err) {
      console.error(err);
      setError(err?.message || 'Không thể xuất gói sản xuất.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (plan.sheets.length > 0 && currentSheetIndex >= plan.sheets.length) {
      setCurrentSheetIndex(0);
    }
  }, [plan.sheets.length, currentSheetIndex]);

  const persistV1Presets = (nextList) => {
    setV1Presets(nextList);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(V1_PRESETS_KEY, JSON.stringify(nextList));
      }
    } catch {
      // ignore storage quota errors
    }
  };

  const handleSaveV1Preset = () => {
    const name = (v1PresetNameInput || '').trim();
    if (!name) return;
    const snapshot = {
      name,
      savedAt: new Date().toISOString(),
      settings: {
        paperSizeKey,
        customPaperWidth,
        customPaperHeight,
        orientation,
        marginTop,
        marginBottom,
        marginLeft,
        marginRight,
        marginIncludesMarks,
        gutterX,
        gutterY,
        stickerUnit,
        collation,
        stickerLayout,
        allowRotationMode,
        smartClusterMode,
        fillSpareSlots: v1FillSpareSlots,
        alignment,
        pontType,
        machineProfileId,
        markColorMode,
        pontMarginMm,
        pontSizeMm,
        requireSpotCutContour,
        straightGridCutlines1Dao,
        sopMachineId,
        decalSubstrateId,
        sopSameBgOrWhiteBg,
        sopHasBorderNearCut,
        sopOrderCode,
        sopBrandCode,
        sopPrintSpec,
        customSlugText,
        isCustomSlugManual,
        safeZoneCornerStyle,
        graphtecMarginPreset,
        stickerTrimMarks,
        showPaperGuides,
        showSlugLine,
      },
    };
    const next = [...v1Presets.filter((p) => p.name !== name), snapshot];
    persistV1Presets(next);
    setSelectedV1PresetName(name);
    setV1PresetNameInput('');
  };

  const handleLoadV1Preset = (name) => {
    setSelectedV1PresetName(name);
    const found = v1Presets.find((p) => p.name === name);
    if (!found?.settings) return;
    const s = found.settings;
    if (s.paperSizeKey) setPaperSizeKey(s.paperSizeKey);
    if (s.customPaperWidth !== undefined) setCustomPaperWidth(String(s.customPaperWidth));
    if (s.customPaperHeight !== undefined) setCustomPaperHeight(String(s.customPaperHeight));
    if (s.orientation) setOrientation(s.orientation);
    if (Number.isFinite(Number(s.marginTop))) setMarginTop(Number(s.marginTop));
    if (Number.isFinite(Number(s.marginBottom))) setMarginBottom(Number(s.marginBottom));
    if (Number.isFinite(Number(s.marginLeft))) setMarginLeft(Number(s.marginLeft));
    if (Number.isFinite(Number(s.marginRight))) setMarginRight(Number(s.marginRight));
    if (typeof s.marginIncludesMarks === 'boolean') setMarginIncludesMarks(s.marginIncludesMarks);
    if (Number.isFinite(Number(s.gutterX))) setGutterX(Number(s.gutterX));
    if (Number.isFinite(Number(s.gutterY))) setGutterY(Number(s.gutterY));
    if (s.stickerUnit) setStickerUnit(s.stickerUnit);
    if (s.collation) setCollation(s.collation);
    if (s.stickerLayout) setStickerLayout(s.stickerLayout);
    if (s.allowRotationMode) setAllowRotationMode(s.allowRotationMode);
    if (s.smartClusterMode) setSmartClusterMode(s.smartClusterMode);
    if (typeof s.fillSpareSlots === 'boolean') setV1FillSpareSlots(s.fillSpareSlots);
    setSelectedImpositionOptionId(null);
    if (s.alignment) setAlignment(s.alignment);
    if (s.pontType) setPontType(s.pontType);
    if (s.machineProfileId) setMachineProfileId(s.machineProfileId);
    if (s.markColorMode) setMarkColorMode(s.markColorMode);
    if (Number.isFinite(Number(s.pontMarginMm))) setPontMarginMm(Number(s.pontMarginMm));
    if (Number.isFinite(Number(s.pontSizeMm))) setPontSizeMm(Number(s.pontSizeMm));
    if (typeof s.requireSpotCutContour === 'boolean') setRequireSpotCutContour(s.requireSpotCutContour);
    const loadedLayout = s.stickerLayout || stickerLayout;
    const loadedNonOrthogonal = loadedLayout === 'honeycomb' || loadedLayout === 'nesting';
    if (loadedNonOrthogonal) {
      setSingleCut1Dao(false);
      setStraightGridCutlines1Dao(false);
      if (Number(s.gutterX ?? gutterX) < SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM) {
        setGutterX(SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM);
      }
      if (Number(s.gutterY ?? gutterY) < SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM) {
        setGutterY(SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM);
      }
    } else if (typeof s.straightGridCutlines1Dao === 'boolean') {
      setStraightGridCutlines1Dao(s.straightGridCutlines1Dao);
      if (s.straightGridCutlines1Dao) {
        setSingleCut1Dao(true);
      }
    }
    if (s.sopMachineId) setSopMachineId(s.sopMachineId);
    if (s.decalSubstrateId) setDecalSubstrateId(s.decalSubstrateId);
    if (typeof s.sopSameBgOrWhiteBg === 'boolean') setSopSameBgOrWhiteBg(s.sopSameBgOrWhiteBg);
    if (typeof s.sopHasBorderNearCut === 'boolean') setSopHasBorderNearCut(s.sopHasBorderNearCut);
    if (typeof s.sopOrderCode === 'string') setSopOrderCode(s.sopOrderCode);
    if (typeof s.sopBrandCode === 'string') setSopBrandCode(s.sopBrandCode);
    if (typeof s.sopPrintSpec === 'string') setSopPrintSpec(s.sopPrintSpec);
    if (typeof s.customSlugText === 'string') setCustomSlugText(s.customSlugText);
    if (typeof s.isCustomSlugManual === 'boolean') setIsCustomSlugManual(s.isCustomSlugManual);
    if (s.safeZoneCornerStyle) setSafeZoneCornerStyle(s.safeZoneCornerStyle);
    if (s.graphtecMarginPreset) setGraphtecMarginPreset(s.graphtecMarginPreset);
    if (s.stickerTrimMarks) setStickerTrimMarks(s.stickerTrimMarks);
    if (typeof s.showPaperGuides === 'boolean') setShowPaperGuides(s.showPaperGuides);
    if (typeof s.showSlugLine === 'boolean') setShowSlugLine(s.showSlugLine);
  };

  const handleDeleteV1Preset = () => {
    if (!selectedV1PresetName) return;
    const next = v1Presets.filter((p) => p.name !== selectedV1PresetName);
    persistV1Presets(next);
    setSelectedV1PresetName('');
  };

  const handleExportV1PresetsJson = () => {
    if (v1Presets.length === 0) return;
    Promise.resolve(downloadPresetsJson(v1Presets, 'printkit-presets.json', { source: 'PrintKit' })).catch(err=>setError(err.message));
    setV1PresetImportNote(`Đã xuất ${v1Presets.length} cấu hình mẫu (.json).`);
  };

  const handleImportV1PresetsJson = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parsePresetsJsonString(text);
      if (!parsed.ok) {
        setError(parsed.error || 'File JSON cấu hình mẫu không hợp lệ.');
        return;
      }
      const { merged, addedCount, updatedCount } = mergeImportedPresets(v1Presets, parsed.presets, 'merge');
      persistV1Presets(merged);
      setError(null);
      setV1PresetImportNote(`Đã nhập: +${addedCount} mới, ${updatedCount} cập nhật.`);
    } catch (err) {
      setError(err?.message || 'Không thể đọc file JSON cấu hình mẫu.');
    }
  };

  const handleExportRaster = async () => {
    if (isV1StickerActive && (!v1PlanState?.supported || !v1PlanState?.checkpoint)) {
      setError(v1PlanState?.unsupportedReasons?.[0] || 'Kế hoạch bình tem chưa hợp lệ — không thể xuất ảnh.');
      return;
    }
    if (!isV1StickerActive && (sourceFiles.length === 0 || plan.sheets.length === 0)) {
      setError('Vui lòng chọn ít nhất 1 file PDF trước khi xuất ảnh!');
      return;
    }

    setRasterExporting(true);
    setRasterStatusNote('Đang tạo PDF nguồn...');
    setError(null);
    try {
      let pdfBytes = null;
      let base = 'printkit-sheet';

      if (isV1StickerActive) {
        base = (v1StickerPayload?.sourceFileName || 'tem').replace(/\.[^.]+$/, '');
        const bundle = await exportV1StickerBatchBundle({
          v1PlanState,
          baseName: base,
          verifyEachCutPage: false,
          includeLayeredAi: false,
        });
        pdfBytes = bundle.printPdfBytes;
        if (stickerDuplexMirror) {
          const duplexRes = await buildDuplexThroughCutStickerPdf({
            frontPdfBytes: pdfBytes,
            v1PlanState,
            duplexMode: stickerDuplexMode,
            backSourceBytes: stickerBackSource?.bytes || null,
            backSourceMime: stickerBackSource?.mimeType || 'image/png',
            backPageIndex: stickerBackSource?.pageIndex || 0,
            mirrorAxis: stickerMirrorAxis,
            mirrorArtwork: stickerBackArtworkMirrored,
            backOffsetXmm: stickerBackOffsetXmm,
            backOffsetYmm: stickerBackOffsetYmm,
            pontType,
          });
          pdfBytes = duplexRes.pdfBytes;
        }
      } else {
        const rawBase = sourceFiles.length > 1 ? `GangRun_${sourceFiles.length}files` : sourceFiles[0].file.name;
        base = rawBase.replace(/\.pdf$/i, '');
        if (mode === 'sticker') {
          pdfBytes = await exportStickerPdf(sourceFiles, plan, legacyConfig, 'print');
          if (stickerDuplexMirror) {
            const duplexRes = await buildDuplexMirrorStickerPdf({
              frontPdfBytes: pdfBytes,
              mirrorAxis: stickerMirrorAxis,
            });
            pdfBytes = duplexRes.pdfBytes;
          }
        } else {
          const effectiveConfig =
            duplexMode === 'sheetwise' ? { ...legacyConfig, duplexMode: 'workAndTurn' } : legacyConfig;
          let exportSources = sourceFiles;
          if (
            mode === 'booklet' &&
            bookletBleedMode === BOOKLET_BLEED_MODES.AUTO_EXTEND_3EDGE &&
            bleedMm > 0 &&
            sourceFiles.length > 0
          ) {
            exportSources = await Promise.all(
              sourceFiles.map(async (sf) => {
                const raw = new Uint8Array(await sf.file.arrayBuffer());
                const extended = await applyBooklet3EdgeBleedPdf(raw, {
                  bleedMm,
                  binding: bookletBinding,
                  spineMarginMm: bookletSpineMarginMm,
                });
                return {
                  ...sf,
                  file: new File([extended], sf.file.name, { type: 'application/pdf' }),
                };
              })
            );
          }
          if (mode === 'booklet' && usesExtendedBooklet && extendedBookletPlan && typeof exportExtendedBookletPdf === 'function') {
            const extRes = await exportExtendedBookletPdf({
              sourceFiles: exportSources,
              plan: extendedBookletPlan,
              config: effectiveConfig,
              bleedMm,
              markStyle,
              markLength,
              markOffset,
              markThicknessPt,
              registrationMarks,
              registrationColor,
              showSlugLine,
              twoUpBookletMode: bookletTwoUpMode,
              spineMillingMm: bookletSpineMillingMm,
              drawSignatureSpineMarks: bookletDrawSpineMarks,
            });
            pdfBytes = extRes instanceof Uint8Array ? extRes : extRes?.pdfBytes;
          } else {
            pdfBytes = await exportImposedPdf(exportSources, plan, effectiveConfig);
            if (mode === 'grid' && cutSlipSheetEvery > 0) {
              const rawOrderCode =
                (cutWorkshopSlug || '').split(/\s*-\s*/)[0]?.trim() ||
                base;
              const slipRes = await injectBatchSlipSheetsPdf(pdfBytes, {
                sheetsPerBatch: cutSlipSheetEvery,
                isDuplex: duplexMode !== 'simplex',
                orderCode: rawOrderCode,
                jobTitle: cutWorkshopSlug.trim() || `BÌNH CẮT XÉN — ${base}`,
                repeatParts: cutRepeatEachPage,
                itemsPerSheet: plan?.summary?.itemsPerSheet || 1,
              });
              if (slipRes?.pdfBytes) {
                pdfBytes = slipRes.pdfBytes;
              }
            }
          }
          if (mode === 'booklet' && bookletBackToBack180) {
            const rotRes = await exportBackToBack180Pdf(pdfBytes);
            pdfBytes = rotRes.pdfBytes;
          }
        }
      }

      const res = await exportPdfBytesAsRaster({
        billingFeature: exportFeature(),
        pdfBytes,
        format: rasterFormat,
        dpi: rasterDpi,
        baseName: `${base}_${rasterDpi}dpi`,
        onProgress: ({ currentPage, totalPages }) => {
          setRasterStatusNote(`Đang kết xuất trang ${currentPage}/${totalPages} (${rasterDpi} DPI)...`);
        },
      });
      const warnSuffix = res?.warnings?.length ? ` · ⚠️ ${res.warnings[0]}` : '';
      setRasterStatusNote(`Đã tải ${res.downloadedFileName} (${res.pageCount} trang)${warnSuffix}`);
    } catch (err) {
      console.error(err);
      setError(err?.message || 'Không thể xuất ảnh PNG/JPG.');
      setRasterStatusNote('');
    } finally {
      setRasterExporting(false);
    }
  };

  const handleDownloadProductionReport = async () => {
    if (!v1PlanState) return;
    const report = buildProductionReportV1(v1PlanState, v1LastExport);
    if (!report) return;
    const base = (v1StickerPayload?.sourceFileName || 'tem').replace(/\.[^.]+$/, '');
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `PrintKit_Report_${base}.json`;
    document.body.appendChild(a);
    await saveAnchor(a,{kind:'report'});
    a.remove();
    setTimeout(() => window.URL.revokeObjectURL(url), 5000);
  };

  const handleExportSopPair = async () => {
    if (stickerPreflight?.blocking) return;
    setExportingRole('sop_pair');
    if (!isV1StickerActive) {
      if (sourceFiles.length === 0 || plan.sheets.length === 0) {
        setError('Vui lòng chọn ít nhất 1 file PDF trước khi xuất cặp File In (.PDF) + File Bế (.AI).');
        return;
      }
      setLoading(true);
      setError(null);
      setSuccess(false);
      try {
        const baseName = sourceFiles.length > 1 ? `GangRun_${sourceFiles.length}files` : sourceFiles[0].file.name.replace(/\.pdf$/i, '');
        let printBytes = await exportStickerPdf(sourceFiles, plan, legacyConfig, 'print');
        let printFileName = `FileIn_${baseName}.pdf`;
        if (stickerDuplexMirror) {
          const duplexRes = await buildDuplexMirrorStickerPdf({
            frontPdfBytes: printBytes,
            mirrorAxis: stickerMirrorAxis,
          });
          printBytes = duplexRes.pdfBytes;
          printFileName = `FileIn_2MatLatGuong_${baseName}.pdf`;
        }
        if (exportColorMode !== COLOR_TARGET_MODES.KEEP && printBytes) {
          const colorRes = await convertPdfColorAndImages(printBytes, {
            targetMode: exportColorMode,
            profileId: exportCmykProfile,
            preservePureBlackK100: exportPreserveK100,
          });
          if (colorRes?.pdfBytes) printBytes = colorRes.pdfBytes;
        }
        const cutBytes = await exportStickerPdf(sourceFiles, plan, legacyConfig, 'ai_cut_only');
        const cutFileName = `FileBe_${baseName}.ai`;
        const pairItems = [
          { fileName: printFileName, role: 'print', bytes: printBytes },
          { fileName: cutFileName, role: 'cut', bytes: cutBytes },
        ];
        const outcome = desktop
          ? await runSequentialFileExports(
              pairItems,
              async (_it, idx) => {
                if (idx === 0) await saveBatch(pairItems, exportFeature('pair'));
              },
              { requiredRoles: ['print', 'cut'], abortOnMissingRole: true }
            )
          : await runSequentialFileExports(
              pairItems,
              async (it, idx) => {
                const blob = new Blob([it.bytes], { type: 'application/pdf' });
                const url = window.URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = it.fileName;
                a.rel = 'noopener';
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => window.URL.revokeObjectURL(url), 5000);
                if (idx < pairItems.length - 1) {
                  await new Promise((r) => setTimeout(r, 320));
                }
              },
              { requiredRoles: ['print', 'cut'], abortOnMissingRole: true }
            );
        if (!outcome.complete) {
          setSuccess(false);
          setError(outcome.summaryMessage);
        } else {
          setSuccess(true);
        }
      } catch (err) {
        console.error(err);
        setError(err?.message || 'Xuất cặp File In (.PDF) + File Bế (.AI) thất bại.');
      } finally {
        setLoading(false);
      }
      return;
    }
    if (!v1PlanState?.supported || !v1PlanState?.checkpoint) {
      setError(
        v1PlanState?.unsupportedReasons?.[0] ||
          'Kế hoạch bình tem chưa hợp lệ — không thể xuất cặp File In (.PDF) + Khuôn Bế (.AI).'
      );
      return;
    }
    setLoading(true);
    setError(null);
    setSuccess(false);
    try {
      const base = (v1StickerPayload?.sourceFileName || 'tem').replace(/\.[^.]+$/, '');
      const resolvedLayerScheme = sopMachineId === 'graphtec_sop' ? 'graphtec_vn' : 'kts_vn';
      const resolvedStrokeMm =
        sopMachineId === 'avitech_sop' ? 0.40 : activeMachineProfile?.strokeMm ?? 1.0;
      const resolvedOrientationDots =
        sopMachineId === 'avitech_sop' ? true : Boolean(activeMachineProfile?.orientationDots);
      const resolvedOrientationDotsCount =
        sopMachineId === 'avitech_sop'
          ? 2
          : activeMachineProfile?.orientationDotsCount ??
            (activeMachineProfile?.orientationDots ? 3 : 0);

      const bundle = await exportV1StickerBatchBundle({
        v1PlanState,
        baseName: base,
        verifyEachCutPage: true,
        includeLayeredAi: false,
        markColorMode,
        straightGridCutlines: effectiveStraightGrid1Dao ? straightGridSummary : null,
      });

      let printPdfBytes = bundle.printPdfBytes;
      if (stickerDuplexMirror && printPdfBytes) {
        const duplexRes = await buildDuplexThroughCutStickerPdf({
          frontPdfBytes: printPdfBytes,
          v1PlanState,
          duplexMode: stickerDuplexMode,
          backSourceBytes: stickerBackSource?.bytes || null,
          backSourceMime: stickerBackSource?.mimeType || 'image/png',
          backPageIndex: stickerBackSource?.pageIndex || 0,
          mirrorAxis: stickerMirrorAxis,
          mirrorArtwork: stickerBackArtworkMirrored,
          backOffsetXmm: stickerBackOffsetXmm,
          backOffsetYmm: stickerBackOffsetYmm,
          pontType,
        });
        printPdfBytes = duplexRes.pdfBytes;
      }
      if (exportColorMode !== COLOR_TARGET_MODES.KEEP && printPdfBytes) {
        const colorRes = await convertPdfColorAndImages(printPdfBytes, {
          targetMode: exportColorMode,
          profileId: exportCmykProfile,
          preservePureBlackK100: exportPreserveK100,
        });
        if (colorRes?.pdfBytes) printPdfBytes = colorRes.pdfBytes;
      }

      const pairRes = await exportSopPrintAndCutPair({
        v1PlanState,
        printPdfBytes,
        layerScheme: resolvedLayerScheme,
        pontType:
          sopMachineId === 'graphtec_sop'
            ? 'graphtecType2'
            : pontType || 'graphtec',
        requireSpotCutContour,
        spotColorName: 'CutContour',
        baseFileName: base,
        markColorMode,
        markStrokeMm: resolvedStrokeMm,
        strokeMm: resolvedStrokeMm,
        orientationDots: resolvedOrientationDots,
        orientationDotsCount: resolvedOrientationDotsCount,
        safePolygonMm: parametricMarkLayout?.safePolygonMm || null,
        straightGridCutlines: effectiveStraightGrid1Dao ? straightGridSummary : null,
        toolpathPreset,
      });

      const rawPrintFiles = Array.isArray(pairRes?.printFiles) ? pairRes.printFiles : [];
      const rawCutFiles = Array.isArray(pairRes?.cutFiles) ? pairRes.cutFiles : [];
      const specParts = parseSopPrintSpecParts(sopPrintSpec);
      const formatPairFileName = (pf, role, totalPages, idx) => {
        const sheetObj = v1PlanState?.previewPlan?.sheets?.[idx] || plan?.sheets?.[idx];
        const sw = Number(sheetObj?.widthMm) || activeSheetW;
        const sh = Number(sheetObj?.heightMm) || activeSheetH;
        const formatted = formatProductionFilename({
          orderCode: sopOrderCode.trim(),
          brandCode: sopBrandCode.trim(),
          sheetWidthMm: sw,
          sheetHeightMm: sh,
          labelWidthMm: activeLabelW,
          labelHeightMm: activeLabelH,
          printSpec: specParts.printSpec,
          finishCode: specParts.finishCode,
          copyLabel: specParts.copyLabel,
          role,
        });
        if (!formatted) return pf.fileName;
        if (totalPages > 1) {
          const pageNum = pf.pageNumber || idx + 1;
          return formatted.replace(/(\.(pdf|ai))$/i, ` - TRANG ${pageNum}$1`);
        }
        return formatted;
      };
      const printFiles = rawPrintFiles.map((pf, idx) => ({
        ...pf,
        role: 'print',
        fileName: formatPairFileName(pf, 'print', rawPrintFiles.length, idx),
      }));
      const cutFiles = rawCutFiles.map((cf, idx) => ({
        ...cf,
        role: 'cut',
        fileName: formatPairFileName(cf, 'cut', rawCutFiles.length, idx),
      }));
      const allPairFiles = [...printFiles, ...cutFiles];
      if (allPairFiles.length === 0) {
        throw new Error('Không tạo được cặp File In (.pdf giữ layer) và Khuôn Bế (.ai).');
      }

      const pairLinks = allPairFiles.map((pf, i) => {
        const blob = new Blob([pf.bytes], { type: 'application/pdf' });
        const url = window.URL.createObjectURL(blob);
        return {
          billingFeature: exportFeature('pair'),
          pageNumber: pf.pageNumber || i + 1,
          fileName: pf.fileName,
          role: pf.role,
          bytes: pf.bytes,
          url,
          sizeKb: Math.max(1, Math.round((pf.bytes?.byteLength || 0) / 1024)),
        };
      });

      const exportOutcome = desktop
        ? await runSequentialFileExports(
            allPairFiles,
            async (_pf, idx) => {
              if (idx === 0) await saveBatch(allPairFiles, exportFeature('pair'));
            },
            { requiredRoles: ['print', 'cut'], abortOnMissingRole: true }
          )
        : await runSequentialFileExports(
            pairLinks,
            async (lnk, idx) => {
              const a = document.createElement('a');
              a.href = lnk.url;
              a.download = lnk.fileName;
              a.rel = 'noopener';
              document.body.appendChild(a);
              a.click();
              a.remove();
              if (idx < pairLinks.length - 1) {
                await new Promise((r) => setTimeout(r, 320));
              }
            },
            { requiredRoles: ['print', 'cut'] }
          );

      setV1LastExport({
        status: exportOutcome.complete ? bundle.finalCheck?.status || 'PASS' : 'PARTIAL',
        finalCheck: bundle.finalCheck || null,
        postExportVerification: bundle.postExportVerification || null,
        geometryReport: bundle.geometryReport || null,
        machineReport: bundle.machineReport || null,
        previewParitySignature: bundle.previewParitySignature || v1PlanState.previewParitySignature || null,
        previewParity: bundle.previewParity || null,
        cutSplitCount: cutFiles.length,
        aiDownloadLinks: pairLinks,
        exportKind: 'sop_pair',
        partialFailure: exportOutcome.complete ? null : exportOutcome,
        warnings: bundle.finalCheck?.warnings || [],
      });
      if (!exportOutcome.complete) {
        setSuccess(false);
        setError(exportOutcome.summaryMessage);
      } else {
        setSuccess(true);
      }
    } catch (err) {
      console.error(err);
      setError(err?.message || 'Xuất cặp File Chuẩn Xưởng (.PDF + .AI) bị chặn.');
    } finally {
      setLoading(false);
    }
  };

  const handleDownload = async (stickerRole = 'print') => {
    if (mode === 'sticker' && stickerPreflight?.blocking) return;
    setExportingRole(stickerRole);
    if (isV1StickerActive) {
      if (!v1PlanState?.supported || !v1PlanState?.checkpoint) {
        setError(v1PlanState?.unsupportedReasons?.[0] || 'Kế hoạch bình tem chưa hợp lệ — không thể xuất file.');
        return;
      }
      setLoading(true);
      setError(null);
      setSuccess(false);
      try {
        const base = (v1StickerPayload?.sourceFileName || 'tem').replace(/\.[^.]+$/, '');
        const bundle = await exportV1StickerBatchBundle({
          v1PlanState,
          baseName: base,
          verifyEachCutPage: stickerRole === 'cut' || stickerRole === 'ai' || stickerRole === 'ai_cut_only',
          includeLayeredAi: false,
          markColorMode,
          straightGridCutlines: effectiveStraightGrid1Dao ? straightGridSummary : null,
        });

        if (stickerRole === 'ai' || stickerRole === 'ai_cut_only') {
          const isCutOnlyAi = stickerRole === 'ai_cut_only';
          const aiFiles = await exportLayeredAiFiles({
            v1PlanState,
            printPdfBytes: isCutOnlyAi ? null : bundle.printPdfBytes,
            pontType,
            requireSpotCutContour,
            spotColorName: 'CutContour',
            baseFileName: base,
            markColorMode,
            markStrokeMm: sopMachineId === 'avitech_sop' ? 0.40 : activeMachineProfile?.strokeMm ?? 1.0,
            strokeMm: sopMachineId === 'avitech_sop' ? 0.40 : activeMachineProfile?.strokeMm ?? 1.0,
            orientationDots: sopMachineId === 'avitech_sop' ? true : Boolean(activeMachineProfile?.orientationDots),
            orientationDotsCount: 3,
            ...(sopMachineId === 'avitech_sop' ? { orientationDotsCount: 2, orientationDotStyle: 'dash' } : {}),
            exportMode: isCutOnlyAi ? 'cut_only' : 'full',
            layerScheme: sopMachineId === 'graphtec_sop' ? 'graphtec_vn' : 'kts_vn',
            includeBleedOutline: false,
            safePolygonMm: parametricMarkLayout?.safePolygonMm || null,
            straightGridCutlines: effectiveStraightGrid1Dao ? straightGridSummary : null,
            toolpathPreset,
          });
          if (!aiFiles || aiFiles.length === 0) {
            throw new Error('Không tạo được dữ liệu file .ai phân lớp.');
          }
          const aiLinks = aiFiles.map((af, i) => {
            const blob = new Blob([af.bytes], { type: 'application/pdf' });
            const url = window.URL.createObjectURL(blob);
            return {
              billingFeature: exportFeature('ai'),
              pageNumber: af.pageNumber || i + 1,
              fileName: af.fileName,
              role: 'cut',
              bytes: af.bytes,
              url,
              sizeKb: Math.max(1, Math.round((af.bytes?.byteLength || 0) / 1024)),
            };
          });
          const aiOutcome = desktop
            ? await runSequentialFileExports(aiFiles, async (_af, idx) => {
                if (idx === 0) await saveBatch(aiFiles, exportFeature(stickerRole));
              })
            : await runSequentialFileExports(aiLinks, async (lnk, idx) => {
                const a = document.createElement('a');
                a.href = lnk.url;
                a.download = lnk.fileName;
                a.rel = 'noopener';
                document.body.appendChild(a);
                a.click();
                a.remove();
                if (idx < aiLinks.length - 1) {
                  await new Promise((r) => setTimeout(r, 350));
                }
              });
          setV1LastExport({
            status: aiOutcome.complete ? bundle.finalCheck?.status || 'PASS' : 'PARTIAL',
            finalCheck: bundle.finalCheck || null,
            postExportVerification: bundle.postExportVerification || null,
            geometryReport: bundle.geometryReport || null,
            machineReport: bundle.machineReport || null,
            previewParitySignature: bundle.previewParitySignature || v1PlanState.previewParitySignature || null,
            previewParity: bundle.previewParity || null,
            cutSplitCount: aiFiles.length,
            aiDownloadLinks: aiLinks,
            exportKind: 'ai',
            partialFailure: aiOutcome.complete ? null : aiOutcome,
            warnings: bundle.finalCheck?.warnings || [],
          });
          if (!aiOutcome.complete) {
            setError(aiOutcome.summaryMessage);
            return;
          }
        } else if (stickerRole === 'cut') {
          const cutItems = bundle.cutPageFiles.map((pf) => ({
            ...pf,
            role: 'cut',
            fileName: bundle.cutPageFiles.length > 1 ? pf.fileName : `PrintKitV1_FileBe_${base}.pdf`,
          }));
          const cutOutcome = desktop
            ? await runSequentialFileExports(cutItems, async (_pf, idx) => {
                if (idx === 0) await saveBatch(bundle.cutPageFiles, exportFeature(stickerRole));
              })
            : await runSequentialFileExports(cutItems, async (pf, idx) => {
                const blob = new Blob([pf.bytes], { type: 'application/pdf' });
                const url = window.URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = pf.fileName;
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => window.URL.revokeObjectURL(url), 5000);
                if (idx < cutItems.length - 1) {
                  await new Promise((r) => setTimeout(r, 180));
                }
              });
          setV1LastExport({
            status: cutOutcome.complete ? bundle.finalCheck?.status || 'PASS' : 'PARTIAL',
            finalCheck: bundle.finalCheck || null,
            postExportVerification: bundle.postExportVerification || null,
            geometryReport: bundle.geometryReport || null,
            machineReport: bundle.machineReport || null,
            previewParitySignature: bundle.previewParitySignature || v1PlanState.previewParitySignature || null,
            previewParity: bundle.previewParity || null,
            cutSplitCount: bundle.cutPageFiles.length,
            exportKind: 'cut',
            partialFailure: cutOutcome.complete ? null : cutOutcome,
            warnings: bundle.finalCheck?.warnings || [],
          });
          if (!cutOutcome.complete) {
            setError(cutOutcome.summaryMessage);
            return;
          }
        } else {
          let finalPrintBytes = bundle.printPdfBytes;
          let printFileName = `PrintKitV1_FileIn_${base}.pdf`;
          if (stickerDuplexMirror) {
            const duplexRes = await buildDuplexThroughCutStickerPdf({
              frontPdfBytes: bundle.printPdfBytes,
              v1PlanState,
              duplexMode: stickerDuplexMode,
              backSourceBytes: stickerBackSource?.bytes || null,
              backSourceMime: stickerBackSource?.mimeType || 'image/png',
              backPageIndex: stickerBackSource?.pageIndex || 0,
              mirrorAxis: stickerMirrorAxis,
              mirrorArtwork: stickerBackArtworkMirrored,
              backOffsetXmm: stickerBackOffsetXmm,
              backOffsetYmm: stickerBackOffsetYmm,
              pontType,
            });
            finalPrintBytes = duplexRes.pdfBytes;
            printFileName = `PrintKitV1_FileIn_2Mat_${base}.pdf`;
          }
          if (exportColorMode !== COLOR_TARGET_MODES.KEEP) {
            const colorRes = await convertPdfColorAndImages(finalPrintBytes, {
              targetMode: exportColorMode,
              profileId: exportCmykProfile,
              preservePureBlackK100: exportPreserveK100,
            });
            if (colorRes?.pdfBytes) finalPrintBytes = colorRes.pdfBytes;
          }
          const blob = new Blob([finalPrintBytes], { type: 'application/pdf' });
          const url = window.URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = printFileName;
          document.body.appendChild(a);
          await saveAnchor(a,exportFeature());
          a.remove();
          setTimeout(() => window.URL.revokeObjectURL(url), 5000);
          setV1LastExport({
            status: bundle.finalCheck?.status || 'PASS',
            finalCheck: bundle.finalCheck || null,
            postExportVerification: bundle.postExportVerification || null,
            geometryReport: bundle.geometryReport || null,
            machineReport: bundle.machineReport || null,
            previewParitySignature: bundle.previewParitySignature || v1PlanState.previewParitySignature || null,
            previewParity: bundle.previewParity || null,
            cutSplitCount: 0,
            exportKind: 'print',
            warnings: bundle.finalCheck?.warnings || [],
          });
        }
        setSuccess(true);
      } catch (err) {
        console.error(err);
        setError(err?.message || 'Xuất sản xuất bị chặn.');
      } finally {
        setLoading(false);
      }
      return;
    }

    if (sourceFiles.length === 0 || plan.sheets.length === 0) {
      setError('Vui lòng chọn ít nhất 1 file PDF trước khi xuất!');
      return;
    }

    setLoading(true);
    setError(null);
    setSuccess(false);
    try {
      const baseName = sourceFiles.length > 1 ? `GangRun_${sourceFiles.length}files.pdf` : sourceFiles[0].file.name;
      if (mode === 'sticker') {
        if (stickerRole === 'svg') {
          const activeSheet = plan.sheets[currentSheetIndex] || plan.sheets[0];
          const svg =
            effectiveStraightGrid1Dao && straightGridSummary && activeSheet
              ? buildStraightGridCutSvg({
                  sheetWidthMm: activeSheet.widthMm || plan.sheetDim?.width || plan.sheetWidthMm || 330,
                  sheetHeightMm: activeSheet.heightMm || plan.sheetDim?.height || plan.sheetHeightMm || 390,
                  gridCutlines: straightGridSummary,
                  pontMarks: activeSheet.pontMarks || null,
                })
              : exportStickerCutSvg(plan, currentSheetIndex);
          const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
          const url = window.URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `FileBe_${baseName.replace(/\.pdf$/i, '')}.svg`;
          document.body.appendChild(a);
          await saveAnchor(a,exportFeature('svg'));
          a.remove();
          window.URL.revokeObjectURL(url);
        } else {
          let pdfBytesOutput = await exportStickerPdf(sourceFiles, plan, legacyConfig, stickerRole);
          let outName =
            stickerRole === 'ai_cut_only'
              ? `FileBe_${baseName.replace(/\.pdf$/i, '')}.ai`
              : `${stickerRole === 'cut' ? 'FileBe' : 'FileIn'}_${baseName}`;
          if (stickerRole === 'print' && stickerDuplexMirror) {
            const duplexRes = await buildDuplexMirrorStickerPdf({
              frontPdfBytes: pdfBytesOutput,
              mirrorAxis: stickerMirrorAxis,
            });
            pdfBytesOutput = duplexRes.pdfBytes;
            outName = `FileIn_2MatLatGuong_${baseName}`;
          }
          if (stickerRole === 'print' && exportColorMode !== COLOR_TARGET_MODES.KEEP) {
            const colorRes = await convertPdfColorAndImages(pdfBytesOutput, {
              targetMode: exportColorMode,
              profileId: exportCmykProfile,
              preservePureBlackK100: exportPreserveK100,
            });
            if (colorRes?.pdfBytes) pdfBytesOutput = colorRes.pdfBytes;
          }
          const blob = new Blob([pdfBytesOutput], { type: 'application/pdf' });
          const url = window.URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = outName;
          document.body.appendChild(a);
          await saveAnchor(a,exportFeature(stickerRole));
          a.remove();
          window.URL.revokeObjectURL(url);
        }
      } else {
        const effectiveConfig =
          duplexMode === 'sheetwise' ? { ...legacyConfig, duplexMode: 'workAndTurn' } : legacyConfig;
        let exportSources = sourceFiles;
        if (
          mode === 'grid' &&
          applyMirrorBleedOnExport &&
          pdfBleedAssessment.hasConfirmedTrim &&
          mirrorBleedMm > 0 &&
          sourceFiles.length > 0
        ) {
          exportSources = await Promise.all(
            sourceFiles.map(async (sf) => {
              const rawBytes = new Uint8Array(await sf.file.arrayBuffer());
              const mirrored = await applyMirrorBleedToPdfBytes(rawBytes, {
                bleedMm: mirrorBleedMm,
                pagesMeta: pdfPages,
                config: {
                  targetTrimW: finishedSizePreset !== 'auto' ? Number(targetTrimW) || 0 : 0,
                  targetTrimH: finishedSizePreset !== 'auto' ? Number(targetTrimH) || 0 : 0,
                  autoCropInk,
                },
              });
              return {
                ...sf,
                file: new File([mirrored.pdfBytes], sf.file.name, { type: 'application/pdf' }),
              };
            })
          );
        }
        if (
          mode === 'booklet' &&
          sourceFiles.length > 0 &&
          ((bookletBleedMode === BOOKLET_BLEED_MODES.AUTO_EXTEND_3EDGE && bleedMm > 0) || bookletAutoPageNumbers)
        ) {
          exportSources = await Promise.all(
            sourceFiles.map(async (sf) => {
              let workingBytes = new Uint8Array(await sf.file.arrayBuffer());
              if (bookletAutoPageNumbers) {
                workingBytes = await applyBookletPageNumbersPdf(workingBytes, {
                  startNumber: 1,
                  skipFrontPages: coverPagesAtEnd > 0 ? 2 : 0,
                  skipBackPages: coverPagesAtEnd,
                  prefix: bookletPageNumPrefix,
                  position: bookletPageNumPos,
                });
              }
              if (bookletBleedMode === BOOKLET_BLEED_MODES.AUTO_EXTEND_3EDGE && bleedMm > 0) {
                workingBytes = await applyBooklet3EdgeBleedPdf(workingBytes, {
                  bleedMm,
                  binding: bookletBinding,
                  spineMarginMm: bookletSpineMarginMm,
                });
              }
              return {
                ...sf,
                file: new File([workingBytes], sf.file.name, { type: 'application/pdf' }),
              };
            })
          );
        }
        let pdfBytesOutput;
        if (mode === 'booklet' && usesExtendedBooklet && extendedBookletPlan && typeof exportExtendedBookletPdf === 'function') {
          const extRes = await exportExtendedBookletPdf({
            sourceFiles: exportSources,
            plan: extendedBookletPlan,
            config: effectiveConfig,
            bleedMm,
            markStyle,
            markLength,
            markOffset,
            markThicknessPt,
            registrationMarks,
            registrationColor,
            showSlugLine,
            twoUpBookletMode: bookletTwoUpMode,
            spineMillingMm: bookletSpineMillingMm,
            drawSignatureSpineMarks: bookletDrawSpineMarks,
          });
          pdfBytesOutput = extRes instanceof Uint8Array ? extRes : extRes?.pdfBytes;
        } else {
          pdfBytesOutput = await exportImposedPdf(exportSources, plan, effectiveConfig);
        }
        if (exportColorMode !== COLOR_TARGET_MODES.KEEP && pdfBytesOutput) {
          const colorRes = await convertPdfColorAndImages(pdfBytesOutput, {
            targetMode: exportColorMode,
            profileId: exportCmykProfile,
            preservePureBlackK100: exportPreserveK100,
          });
          if (colorRes?.pdfBytes) pdfBytesOutput = colorRes.pdfBytes;
        }
        if (mode === 'grid' && cutSlipSheetEvery > 0) {
          const stemForSlip = baseName.replace(/\.pdf$/i, '');
          const rawOrderCode =
            (cutWorkshopSlug || '').split(/\s*-\s*/)[0]?.trim() ||
            stemForSlip;
          const slipRes = await injectBatchSlipSheetsPdf(pdfBytesOutput, {
            sheetsPerBatch: cutSlipSheetEvery,
            isDuplex: duplexMode !== 'simplex',
            orderCode: rawOrderCode,
            jobTitle: cutWorkshopSlug.trim() || `BÌNH CẮT XÉN — ${stemForSlip}`,
            repeatParts: cutRepeatEachPage,
            itemsPerSheet: plan?.summary?.itemsPerSheet || 1,
          });
          if (slipRes?.pdfBytes) {
            pdfBytesOutput = slipRes.pdfBytes;
          }
        }
        if (mode === 'grid' && duplexMode === 'sheetwise') {
          const plates = await splitSheetwisePlatesPdf(pdfBytesOutput);
          const pairs = [
            { bytes: plates.plateABytes, name: `Sheetwise_KemA_MatTruoc_${baseName}` },
            { bytes: plates.plateBBytes, name: `Sheetwise_KemB_MatSau_${baseName}` },
          ];
          const downloadItems = [];
          if (cutChunkMaxPages > 0) {
            for (const item of pairs) {
              const plateChunks = await exportChunkedPdfFiles(item.bytes, {
                maxPagesPerChunk: cutChunkMaxPages,
                isDuplex: false,
                baseFileName: item.name.replace(/\.pdf$/i, ''),
              });
              for (const cf of plateChunks) {
                downloadItems.push({ bytes: cf.bytes, name: cf.fileName });
              }
            }
          } else {
            downloadItems.push(...pairs);
          }
          for (let i = 0; i < downloadItems.length; i++) {
            const item = downloadItems[i];
            const blob = new Blob([item.bytes], { type: 'application/pdf' });
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = item.name;
            document.body.appendChild(a);
            if(!desktop)a.click(); else if(i===0)await saveBatch(downloadItems,exportFeature());
            a.remove();
            setTimeout(() => window.URL.revokeObjectURL(url), 5000);
            if (i < downloadItems.length - 1) {
              await new Promise((r) => setTimeout(r, 180));
            }
          }
        } else if (mode === 'grid' && cutChunkMaxPages > 0) {
          const stemName = baseName.replace(/\.pdf$/i, '');
          const chunkFiles = await exportChunkedPdfFiles(pdfBytesOutput, {
            maxPagesPerChunk: cutChunkMaxPages,
            isDuplex: duplexMode !== 'simplex',
            baseFileName: `Imposed_${stemName}`,
          });
          for (let i = 0; i < chunkFiles.length; i++) {
            const cf = chunkFiles[i];
            const blob = new Blob([cf.bytes], { type: 'application/pdf' });
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = cf.fileName;
            document.body.appendChild(a);
            if(!desktop)a.click(); else if(i===0)await saveBatch(chunkFiles,exportFeature());
            a.remove();
            setTimeout(() => window.URL.revokeObjectURL(url), 5000);
            if (i < chunkFiles.length - 1) {
              await new Promise((r) => setTimeout(r, 180));
            }
          }
        } else {
          let outName = `Imposed_${baseName}`;
          if (mode === 'booklet' && bookletBackToBack180) {
            const rotRes = await exportBackToBack180Pdf(pdfBytesOutput);
            pdfBytesOutput = rotRes.pdfBytes;
            outName = `Booklet_DoiLung180_${baseName}`;
          }
          const blob = new Blob([pdfBytesOutput], { type: 'application/pdf' });
          const url = window.URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = outName;
          document.body.appendChild(a);
          await saveAnchor(a,exportFeature());
          a.remove();
          window.URL.revokeObjectURL(url);
        }
      }
      setSuccess(true);
    } catch (err) {
      console.error(err);
      setError(err.message || 'Đã xảy ra lỗi khi xuất file.');
    } finally {
      setLoading(false);
    }
  };

  // Wave 1 Card 14: Apply 1-click Quick Imposition Preset (R4 / Lưới cắt xén)
  const handleApplyQuickPreset = (preset) => {
    const s = preset?.settings;
    if (!s) return;
    setKeepOriginalSize(true);
    if (s.paperSizeKey) setPaperSizeKey(s.paperSizeKey);
    if (s.orientation) setOrientation(s.orientation);
    if (s.layoutType) setLayoutType(s.layoutType);
    if (s.cols != null) setCols(s.cols);
    if (s.rows != null) setRows(s.rows);
    if (s.gutterX != null) setGutterX(s.gutterX);
    if (s.gutterY != null) setGutterY(s.gutterY);
    if (s.bleedMm != null) setBleedMm(s.bleedMm);
    if (s.marginTop != null) setMarginTop(s.marginTop);
    if (s.marginBottom != null) setMarginBottom(s.marginBottom);
    if (s.marginLeft != null) setMarginLeft(s.marginLeft);
    if (s.marginRight != null) setMarginRight(s.marginRight);
    if (s.finishedSizePreset) setFinishedSizePreset(s.finishedSizePreset);
    if (s.targetTrimW != null) setTargetTrimW(s.targetTrimW);
    if (s.targetTrimH != null) setTargetTrimH(s.targetTrimH);
    if (s.collation) setCollation(s.collation);
    if (s.duplexMode) setDuplexMode(s.duplexMode);
    if (s.cutCardFlipAxis === CARD_FLIP_AXES.HEAD_TO_HEAD || s.cutCardFlipAxis === CARD_FLIP_AXES.HEAD_TO_FOOT) {
      setCutCardFlipAxis(s.cutCardFlipAxis);
    }
    if (s.cutRepeatEachPage != null) {
      setCutRepeatEachPage(Math.max(1, Math.min(10, parseInt(s.cutRepeatEachPage, 10) || 1)));
    } else {
      setCutRepeatEachPage(1);
    }
    if (s.cutSlipSheetEvery != null) {
      setCutSlipSheetEvery(Math.max(0, parseInt(s.cutSlipSheetEvery, 10) || 0));
    }
    if (s.cutChunkMaxPages != null) {
      setCutChunkMaxPages(Math.max(0, parseInt(s.cutChunkMaxPages, 10) || 0));
    }
    if (typeof s.cutWorkshopSlug === 'string') {
      setCutWorkshopSlug(s.cutWorkshopSlug);
    }
    setCurrentSheetIndex(0);
  };

  // Wave 1 Card 15 + Booklet Pro: Export 1:1 Perfect Bound Cover Spread PDF (Back + Spine + Front + French Flaps)
  const handleExportBookletCoverSpread = async () => {
    if (!sourceFiles.length) return;
    setLoading(true);
    setError(null);
    try {
      const srcBytes = new Uint8Array(await sourceFiles[0].file.arrayBuffer());
      const interiorPages = Math.max(4, pdfPages.length - 4);
      const { spineMm } = calculateSpineThicknessMm({
        interiorPageCount: interiorPages,
        paperThicknessMm: bookletPaperThicknessMm,
        glueAllowanceMm: bookletGlueMm,
        paperPresetId: bookletPaperPresetId !== 'custom' ? bookletPaperPresetId : undefined,
        glueType: bookletGlueType !== 'custom' ? bookletGlueType : undefined,
      });
      const res = await exportBookletCoverSpreadPdf({
        sourcePdfBytes: srcBytes,
        frontCoverPageIdx: 0,
        backCoverPageIdx: -1,
        spineMm,
        bleedMm: Math.max(2, bleedMm),
        hingeOffsetMm: 6,
        flapWidthMm: bookletFlapWidthMm,
      });
      const blob = new Blob([res.pdfBytes], { type: 'application/pdf' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const base = (sourceFiles[0].file.name || 'book').replace(/\.pdf$/i, '');
      const flapTag = bookletFlapWidthMm > 0 ? `_TaiGap${bookletFlapWidthMm}mm` : '';
      a.download = `SpreadBia_Gay${res.spineMm}mm${flapTag}_${base}.pdf`;
      document.body.appendChild(a);
      await saveAnchor(a,exportFeature());
      a.remove();
      setTimeout(() => window.URL.revokeObjectURL(url), 5000);
      setSuccess(true);
    } catch (err) {
      console.error(err);
      setError(err?.message || 'Không thể tách Spread Bìa.');
    } finally {
      setLoading(false);
    }
  };

  // Phase 2 + Booklet Pro: Download Blank Cover Spine Template PDF (Bìa 4 + Gáy + Bìa 1 + Tay gấp French Flaps)
  const handleDownloadBlankCoverTemplate = async () => {
    setLoading(true);
    setError(null);
    try {
      const trimWmm = Number(firstPage?.trimWmm || firstPage?.mediaWmm || 148);
      const trimHmm = Number(firstPage?.trimHmm || firstPage?.mediaHmm || 210);
      const interiorPages = Math.max(4, pdfPages.length > 4 ? pdfPages.length - 4 : 100);
      const { spineMm } = calculateSpineThicknessMm({
        interiorPageCount: interiorPages,
        paperThicknessMm: bookletPaperThicknessMm,
        glueAllowanceMm: bookletGlueMm,
        paperPresetId: bookletPaperPresetId !== 'custom' ? bookletPaperPresetId : undefined,
        glueType: bookletGlueType !== 'custom' ? bookletGlueType : undefined,
      });
      const res = await exportBlankCoverTemplatePdf({
        trimWmm,
        trimHmm,
        spineMm,
        bleedMm: Math.max(2, Number(bleedMm) || 3),
        hingeOffsetMm: 6,
        flapWidthMm: bookletFlapWidthMm,
      });
      const pdfBytes = res instanceof Uint8Array ? res : res?.pdfBytes;
      if (!pdfBytes || pdfBytes.length === 0) {
        throw new Error('Không tạo được file khung bìa có gáy.');
      }
      const blob = new Blob([pdfBytes], { type: 'application/pdf' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const flapTag = bookletFlapWidthMm > 0 ? `_TaiGap${bookletFlapWidthMm}mm` : '';
      a.download = `KhungBia_Gay${spineMm}mm${flapTag}_${Math.round(trimWmm)}x${Math.round(trimHmm)}.pdf`;
      document.body.appendChild(a);
      await saveAnchor(a,exportFeature());
      a.remove();
      setTimeout(() => window.URL.revokeObjectURL(url), 5000);
      setSuccess(true);
    } catch (err) {
      console.error(err);
      setError(err?.message || 'Không thể tải khung bìa có gáy (PDF).');
    } finally {
      setLoading(false);
    }
  };

  // Booklet Pro: Export Vietnamese Factory Booklet Production Job Ticket PDF (Phieu-Lenh-Binh-Sach.pdf)
  const handleExportBookletJobTicket = async () => {
    setLoading(true);
    setError(null);
    try {
      const fp = pdfPages[0];
      const trimWmm = Number(plan?.summary?.trimW || fp?.trimWmm || fp?.mediaWmm || 148);
      const trimHmm = Number(plan?.summary?.trimH || fp?.trimHmm || fp?.mediaHmm || 210);
      const sheetWmm = Number(plan?.sheetDim?.width || 420);
      const sheetHmm = Number(plan?.sheetDim?.height || 297);
      const paperMeta = PAPER_SIZES[paperSizeKey];
      const sheetLabel =
        paperSizeKey === 'Custom'
          ? `Tùy chỉnh (${sheetWmm} × ${sheetHmm} mm)`
          : `${paperMeta?.label || paperSizeKey} (${sheetWmm} × ${sheetHmm} mm)`;
      const totalPages = Math.max(4, pdfPages.length || 16);
      const interiorPages = bookletStyle === 'perfectBound' ? Math.max(4, totalPages - 4) : totalPages;
      const spineCalc = calculateSpineThicknessMm({
        interiorPageCount: interiorPages,
        paperThicknessMm: bookletPaperThicknessMm,
        glueAllowanceMm: bookletStyle === 'perfectBound' ? bookletGlueMm : 0,
        paperPresetId: bookletPaperPresetId !== 'custom' ? bookletPaperPresetId : undefined,
        glueType:
          bookletStyle === 'perfectBound'
            ? bookletGlueType !== 'custom'
              ? bookletGlueType
              : undefined
            : 'none',
      });
      const activeSheets = Array.isArray(plan?.sheets) ? plan.sheets : [];
      const physicalSheets =
        Number(plan?.summary?.physicalSheets) ||
        Math.max(1, Math.ceil(activeSheets.length / (bookletStyle === 'zine8' ? 1 : 2)));
      const effSigCount =
        Number(plan?.signatureCount || plan?.summary?.signatureCount) ||
        (bookletStyle === 'perfectBound'
          ? computeSmythSewnSignatures(totalPages, pagesPerSignature).signatureCount
          : 1);
      const effPaddedPages =
        Number(plan?.summary?.paddedPages) ||
        (bookletStyle === 'perfectBound'
          ? effSigCount * pagesPerSignature
          : Math.ceil(totalPages / 4) * 4);
      const paperLabelVi = activeBookletPaperPreset
        ? activeBookletPaperPreset.labelVi
        : `Tùy chỉnh (${Number(bookletPaperThicknessMm || 0.1).toFixed(3)} mm)`;

      const { exportBookletJobTicketPdf } = await import('../engine/bookletJobTicketExporter');
      const ticketRes = await exportBookletJobTicketPdf({
        jobTitle: 'Lệnh Bình Sách & Gia Công Sau In',
        sourceFileName: sourceFiles[0]?.file?.name || 'booklet.pdf',
        trimWmm,
        trimHmm,
        sheetWmm,
        sheetHmm,
        sheetLabel,
        bookletStyle,
        bookletBinding,
        totalPages,
        paddedPages: effPaddedPages,
        pagesPerSignature: bookletStyle === 'perfectBound' ? pagesPerSignature : effPaddedPages,
        signatureCount: effSigCount,
        sheetCount: physicalSheets,
        paperLabelVi,
        spineMm: bookletStyle === 'perfectBound' ? spineCalc.spineMm : spineCalc.rawPaperMm,
        flapWidthMm: bookletStyle === 'perfectBound' ? bookletFlapWidthMm : 0,
        bleedMm: bookletBleedMode === BOOKLET_BLEED_MODES.NONE ? 0 : bleedMm,
        creepPerSheetMm: bookletStyle === 'saddleStitch' ? bookletCreep : 0,
        creepDirection: bookletCreepDirection,
        spineMillingMm: bookletStyle === 'perfectBound' ? bookletSpineMillingMm : 0,
        twoUpBookletMode: extendedBookletPlan?.twoUpActive ? bookletTwoUpMode : 'off',
        duplexFlipTitleVi: duplexFlipGuide?.titleVi || 'Lật cạnh ngắn (Short-Edge)',
        sheets: activeSheets,
        notesVi:
          bookletTwoUpMode !== 'off' && extendedBookletPlan?.twoUpCannotFitReason
            ? extendedBookletPlan.twoUpCannotFitReason
            : '',
      });
      const pdfBytes = ticketRes instanceof Uint8Array ? ticketRes : ticketRes?.pdfBytes;
      if (!pdfBytes || pdfBytes.length === 0) {
        throw new Error('Không tạo được Phiếu Lệnh Bình Sách (PDF).');
      }
      const blob = new Blob([pdfBytes], { type: 'application/pdf' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'Phieu-Lenh-Binh-Sach.pdf';
      document.body.appendChild(a);
      await saveAnchor(a,exportFeature());
      a.remove();
      setTimeout(() => window.URL.revokeObjectURL(url), 5000);
      setSuccess(true);
    } catch (err) {
      console.error(err);
      setError(err?.message || 'Không thể xuất Phiếu Lệnh Bình Sách (PDF).');
    } finally {
      setLoading(false);
    }
  };

  // Phase 2: Save / Open .printkit Project Archive (manifest + source PDFs)
  const handleSavePrintKitProject = async () => {
    if (loading || projectSavingRef.current) return;
    projectSavingRef.current = true;
    setLoading(true);
    setError(null);
    try {
      const assets = [];
      for (const entry of sourceFiles) {
        if (!entry?.file) continue;
        const bytes = new Uint8Array(await entry.file.arrayBuffer());
        assets.push({
          // Project archives filter transient PRINT/CUT outputs. Preserve inputs
          // with those names by using a separate archive name and original label.
          name: /^(PRINT|CUT)\.pdf$/i.test(entry.file.name) ? 'input_' + entry.file.name : entry.file.name || 'document.pdf',
          bytes,
          mimeType: entry.file.type || 'application/pdf',
        });
      }
      const v1StickerArchive = archiveStickerPages(v1StickerPayload, assets);
      let stickerBackArchive = null;
      if (stickerBackSource?.bytes) {
        const ext = (stickerBackSource.mimeType || '').includes('pdf') ? 'pdf' : 'png';
        assets.push({
          name: `__v1_back_artwork.${ext}`,
          bytes: stickerBackSource.bytes,
          mimeType: stickerBackSource.mimeType || 'image/png',
        });
        stickerBackArchive = {
          fileName: stickerBackSource.fileName || `back.${ext}`,
          mimeType: stickerBackSource.mimeType || 'image/png',
          pageIndex: stickerBackSource.pageIndex || 0,
        };
      }
      const settings = {
        activeStudio,
        paperSizeKey,
        customPaperWidth,
        customPaperHeight,
        orientation,
        layoutType,
        collation,
        flowPattern,
        finishedSizePreset,
        targetTrimW,
        targetTrimH,
        stackSplit,
        duplexMode,
        inkingAxis,
        alignment,
        cols,
        rows,
        gutterX,
        gutterY,
        bleedMm,
        keepOriginalSize,
        cutCardFlipAxis,
        cutRepeatEachPage,
        cutSlipSheetEvery,
        cutChunkMaxPages,
        cutWorkshopSlug,
        bookletStyle,
        bookletBinding,
        brochureFoldType,
        bookletCreep,
        pagesPerSignature,
        coverPagesAtEnd,
        bookletPaperPresetId,
        bookletPaperThicknessMm,
        bookletGlueType,
        bookletGlueMm,
        bookletFlapWidthMm,
        bookletSpineMillingMm,
        bookletDrawSpineMarks,
        bookletTwoUpMode,
        bookletBackToBack180,
        stickerUnit,
        stickerShape,
        cornerRadiusMm,
        stickerLayout,
        pontType,
        machineProfileId,
        markColorMode,
        requireSpotCutContour,
        pontMarginMm,
        pontSizeMm,
        avoidCornerMarks,
        singleCut1Dao,
        straightGridCutlines1Dao,
        sopMachineId,
        decalSubstrateId,
        sopSameBgOrWhiteBg,
        sopHasBorderNearCut,
        sopOrderCode,
        sopBrandCode,
        sopPrintSpec,
        customSlugText,
        isCustomSlugManual,
        safeZoneCornerStyle,
        graphtecMarginPreset,
        showSafeZoneOverlay,
        allowRotationMode,
        smartClusterMode,
        v1FillSpareSlots,
        marginTop,
        marginBottom,
        marginLeft,
        marginRight,
        marginIncludesMarks,
        markStyle,
        markLength,
        markOffset,
        registrationMarks,
        registrationColor,
        showSlugLine,
        showBleedOverlay,
        showSafeArea,
        safeInsetMm,
        markThicknessPt,
        autoCropInk,
        pageRangeExpr,
        stickerDuplexMode,
        stickerMirrorAxis,
        stickerBackArtworkMirrored,
        stickerBackOffsetXmm,
        stickerBackOffsetYmm,
        stickerKnifeRole,
        v1RepeatCompleteSets,
        v1BleedPolicy,
        stickerAutoFillSheet,
        stickerQtyInput,
        toolpathPreset,
        exportColorMode,
        exportCmykProfile,
        exportPreserveK100,
        currentSheetIndex,
        productionTarget,
        activeMachineChoice,
      };
      const base = (v1StickerPayload?.sourceFileName || sourceFiles[0]?.file?.name || 'printkit-project').replace(/\.[^.]+$/i, '');
      await downloadPrintKitProject(
        {
          settings,
          pageEdits: {
            orderIdByPage,
            sourceNames: sourceFiles.filter(s => s.file).map(s => s.file.name),
            billingByFile: sourceFiles.filter(s=>s.file).map(s=>s.file.billingFeature||null),
            v1StickerArchive,
            v1DisabledPageNums,
            stickerBackArchive,
          },
          runCounts: v1PageRunCounts,
          assets,
          meta: {
            savedAt: new Date().toISOString(),
            activeStudio,
            fileCount: assets.length,
          },
        },
        `${base}.printkit`
      );
      setProjectStatusNote(`Đã lưu dự án ${base}.printkit`);
      setSuccess(false);
    } catch (err) {
      console.error(err);
      setError(err?.message || 'Không thể lưu dự án (.printkit).');
    } finally {
      projectSavingRef.current = false;
      setLoading(false);
    }
  };

  useEffect(() => {
    const saveProject = (event) => {
      if (event.defaultPrevented || event.isComposing || event.altKey ||
          !event.ctrlKey || !event.shiftKey || event.key.toLowerCase() !== 's') return;
      event.preventDefault();
      if (!event.repeat) void handleSavePrintKitProject();
    };
    window.addEventListener('keydown', saveProject);
    return () => window.removeEventListener('keydown', saveProject);
  }, [handleSavePrintKitProject]);

  const handleOpenPrintKitProject = async (file) => {
    if (!file) return;
    setLoading(true);
    setError(null);
    try {
      const zipBytes = new Uint8Array(await file.arrayBuffer());
      const unpacked = unpackPrintKitProject(zipBytes);
      if (!unpacked?.ok) {
        throw new Error(unpacked?.error || 'Tệp dự án .printkit không hợp lệ.');
      }
      // Decode all assets first so a broken archive leaves the current work intact.
      const restoredAssets = unpacked.assets;
      if (restoredAssets.length !== unpacked.manifest.assets?.length) {
        throw new Error('Dự án không đủ tệp nguồn.');
      }
      const edits = unpacked.manifest.pageEdits || {};
      const { payload, artwork } = await restoreStickerPages(edits.v1StickerArchive, restoredAssets);
      const backMeta = edits.stickerBackArchive;
      const backArtAsset = backMeta && restoredAssets.find(asset =>
        asset.name === '__v1_back_artwork.png' || asset.name === '__v1_back_artwork.pdf');
      const pdfAssets = restoredAssets.filter(asset => asset !== backArtAsset && !artwork.has(asset.name));
      let backSource = null;
      if (backMeta) {
        if (!backArtAsset) throw new Error('Dự án thiếu tệp mặt sau.');
        let img = null;
        if (!(backMeta.mimeType || '').includes('pdf')) {
          const url = URL.createObjectURL(new Blob([backArtAsset.bytes], { type: backMeta.mimeType || 'image/png' }));
          try {
            img = new Image();
            img.src = url;
            await img.decode();
          } finally {
            URL.revokeObjectURL(url);
          }
        }
        backSource = { ...backMeta, bytes: backArtAsset.bytes, img };
      }
      resetFileDerivedWorkspaceState(null, { resetTrimOverrides: false });
      const s = unpacked.manifest?.settings || {};
      if (s.activeStudio) setActiveStudio(s.activeStudio);
      if (s.paperSizeKey) setPaperSizeKey(s.paperSizeKey);
      if (s.customPaperWidth != null) setCustomPaperWidth(String(s.customPaperWidth));
      if (s.customPaperHeight != null) setCustomPaperHeight(String(s.customPaperHeight));
      if (s.orientation) setOrientation(s.orientation);
      if (s.layoutType) setLayoutType(s.layoutType);
      if (s.collation) setCollation(s.collation);
      if (s.flowPattern) setFlowPattern(s.flowPattern);
      if (s.finishedSizePreset) setFinishedSizePreset(s.finishedSizePreset);
      if (s.targetTrimW != null) setTargetTrimW(String(s.targetTrimW));
      if (s.targetTrimH != null) setTargetTrimH(String(s.targetTrimH));
      if (s.stackSplit != null) setStackSplit(Number(s.stackSplit) || 0);
      if (s.duplexMode) setDuplexMode(s.duplexMode);
      if (s.inkingAxis) setInkingAxis(s.inkingAxis);
      if (s.alignment) setAlignment(s.alignment);
      if (s.cols != null) setCols(Number(s.cols) || 4);
      if (s.rows != null) setRows(Number(s.rows) || 5);
      if (s.gutterX != null) setGutterX(Number(s.gutterX) || 0);
      if (s.gutterY != null) setGutterY(Number(s.gutterY) || 0);
      if (s.bleedMm != null) setBleedMm(Number(s.bleedMm) || 0);
      if (typeof s.keepOriginalSize === 'boolean') setKeepOriginalSize(s.keepOriginalSize);
      if (s.cutCardFlipAxis === CARD_FLIP_AXES.HEAD_TO_HEAD || s.cutCardFlipAxis === CARD_FLIP_AXES.HEAD_TO_FOOT) {
        setCutCardFlipAxis(s.cutCardFlipAxis);
      }
      if (s.cutRepeatEachPage != null) {
        setCutRepeatEachPage(Math.max(1, Math.min(10, parseInt(s.cutRepeatEachPage, 10) || 1)));
      }
      if (s.cutSlipSheetEvery != null) {
        setCutSlipSheetEvery(Math.max(0, parseInt(s.cutSlipSheetEvery, 10) || 0));
      }
      if (s.cutChunkMaxPages != null) {
        setCutChunkMaxPages(Math.max(0, parseInt(s.cutChunkMaxPages, 10) || 0));
      }
      if (typeof s.cutWorkshopSlug === 'string') {
        setCutWorkshopSlug(s.cutWorkshopSlug);
      }
      if (s.bookletStyle) setBookletStyle(s.bookletStyle);
      if (s.bookletBinding) setBookletBinding(s.bookletBinding);
      if (s.brochureFoldType) setBrochureFoldType(s.brochureFoldType);
      if (s.bookletCreep != null) setBookletCreep(Number(s.bookletCreep) || 0);
      if (s.pagesPerSignature != null) setPagesPerSignature(Number(s.pagesPerSignature) || 8);
      if (s.coverPagesAtEnd != null) setCoverPagesAtEnd(Number(s.coverPagesAtEnd) || 0);
      if (s.bookletPaperPresetId) setBookletPaperPresetId(s.bookletPaperPresetId);
      if (s.bookletPaperThicknessMm != null) setBookletPaperThicknessMm(Number(s.bookletPaperThicknessMm) || 0.1);
      if (s.bookletGlueType) setBookletGlueType(s.bookletGlueType);
      if (s.bookletGlueMm != null) setBookletGlueMm(Number(s.bookletGlueMm) || 0.6);
      if (s.bookletFlapWidthMm != null) setBookletFlapWidthMm(Math.max(0, Math.min(150, Number(s.bookletFlapWidthMm) || 0)));
      if (s.bookletSpineMillingMm != null) setBookletSpineMillingMm(Math.max(0, Math.min(5, Number(s.bookletSpineMillingMm) || 0)));
      if (typeof s.bookletDrawSpineMarks === 'boolean') setBookletDrawSpineMarks(s.bookletDrawSpineMarks);
      if (s.bookletTwoUpMode) setBookletTwoUpMode(s.bookletTwoUpMode);
      if (typeof s.bookletBackToBack180 === 'boolean') setBookletBackToBack180(s.bookletBackToBack180);
      if (s.stickerUnit) setStickerUnit(s.stickerUnit);
      if (s.stickerShape) setStickerShape(s.stickerShape);
      if (s.cornerRadiusMm != null) setCornerRadiusMm(Number(s.cornerRadiusMm) || 0);
      if (s.stickerLayout) setStickerLayout(s.stickerLayout);
      if (s.pontType) setPontType(s.pontType);
      if (s.machineProfileId) setMachineProfileId(s.machineProfileId);
      if (s.markColorMode) setMarkColorMode(s.markColorMode);
      if (typeof s.requireSpotCutContour === 'boolean') setRequireSpotCutContour(s.requireSpotCutContour);
      if (s.pontMarginMm != null) setPontMarginMm(Number(s.pontMarginMm) || 10);
      if (s.pontSizeMm != null) setPontSizeMm(Number(s.pontSizeMm) || 5);
      if (typeof s.avoidCornerMarks === 'boolean') setAvoidCornerMarks(s.avoidCornerMarks);
      const projLayout = s.stickerLayout || stickerLayout;
      const projNonOrthogonal = projLayout === 'honeycomb' || projLayout === 'nesting';
      if (projNonOrthogonal) {
        setSingleCut1Dao(false);
        setStraightGridCutlines1Dao(false);
        if (Number(s.gutterX ?? gutterX) < SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM) {
          setGutterX(SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM);
        }
        if (Number(s.gutterY ?? gutterY) < SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM) {
          setGutterY(SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM);
        }
      } else {
        if (typeof s.singleCut1Dao === 'boolean') setSingleCut1Dao(s.singleCut1Dao);
        if (typeof s.straightGridCutlines1Dao === 'boolean') setStraightGridCutlines1Dao(s.straightGridCutlines1Dao);
      }
      if (s.sopMachineId) setSopMachineId(s.sopMachineId);
      if (s.decalSubstrateId) setDecalSubstrateId(s.decalSubstrateId);
      if (typeof s.sopSameBgOrWhiteBg === 'boolean') setSopSameBgOrWhiteBg(s.sopSameBgOrWhiteBg);
      if (typeof s.sopHasBorderNearCut === 'boolean') setSopHasBorderNearCut(s.sopHasBorderNearCut);
      if (typeof s.sopOrderCode === 'string') setSopOrderCode(s.sopOrderCode);
      if (typeof s.sopBrandCode === 'string') setSopBrandCode(s.sopBrandCode);
      if (typeof s.sopPrintSpec === 'string') setSopPrintSpec(s.sopPrintSpec);
      if (typeof s.customSlugText === 'string') setCustomSlugText(s.customSlugText);
      if (typeof s.isCustomSlugManual === 'boolean') setIsCustomSlugManual(s.isCustomSlugManual);
      if (s.safeZoneCornerStyle) setSafeZoneCornerStyle(s.safeZoneCornerStyle);
      if (s.graphtecMarginPreset) setGraphtecMarginPreset(s.graphtecMarginPreset);
      if (typeof s.showSafeZoneOverlay === 'boolean') setShowSafeZoneOverlay(s.showSafeZoneOverlay);
      if (s.allowRotationMode) setAllowRotationMode(s.allowRotationMode);
      if (s.smartClusterMode) setSmartClusterMode(s.smartClusterMode);
      if (typeof s.v1FillSpareSlots === 'boolean') setV1FillSpareSlots(s.v1FillSpareSlots);
      if (s.marginTop != null) setMarginTop(Number(s.marginTop) || 0);
      if (s.marginBottom != null) setMarginBottom(Number(s.marginBottom) || 0);
      if (s.marginLeft != null) setMarginLeft(Number(s.marginLeft) || 0);
      if (s.marginRight != null) setMarginRight(Number(s.marginRight) || 0);
      if (typeof s.marginIncludesMarks === 'boolean') setMarginIncludesMarks(s.marginIncludesMarks);
      if (s.markStyle) setMarkStyle(s.markStyle);
      if (s.markLength != null) setMarkLength(Number(s.markLength) || 5);
      if (s.markOffset != null) setMarkOffset(Number(s.markOffset) || 3);
      if (typeof s.registrationMarks === 'boolean') setRegistrationMarks(s.registrationMarks);
      if (typeof s.registrationColor === 'boolean') setRegistrationColor(s.registrationColor);
      if (typeof s.showSlugLine === 'boolean') setShowSlugLine(s.showSlugLine);
      if (typeof s.showBleedOverlay === 'boolean') setShowBleedOverlay(s.showBleedOverlay);
      if (typeof s.showSafeArea === 'boolean') setShowSafeArea(s.showSafeArea);
      if (s.safeInsetMm != null) setSafeInsetMm(Number(s.safeInsetMm) || 3);
      if (s.markThicknessPt != null) setMarkThicknessPt(Number(s.markThicknessPt) || 0.25);
      if (typeof s.autoCropInk === 'boolean') setAutoCropInk(s.autoCropInk);
      if (typeof s.pageRangeExpr === 'string') setPageRangeExpr(s.pageRangeExpr);
      if (s.stickerDuplexMode) setStickerDuplexMode(s.stickerDuplexMode);
      if (s.stickerMirrorAxis) setStickerMirrorAxis(s.stickerMirrorAxis);
      if (typeof s.stickerBackArtworkMirrored === 'boolean') setStickerBackArtworkMirrored(s.stickerBackArtworkMirrored);
      if (s.stickerBackOffsetXmm != null) setStickerBackOffsetXmm(Number(s.stickerBackOffsetXmm) || 0);
      if (s.stickerBackOffsetYmm != null) setStickerBackOffsetYmm(Number(s.stickerBackOffsetYmm) || 0);
      if (s.stickerKnifeRole) setStickerKnifeRole(s.stickerKnifeRole);
      if (typeof s.v1RepeatCompleteSets === 'boolean') setV1RepeatCompleteSets(s.v1RepeatCompleteSets);
      if (s.v1BleedPolicy) setV1BleedPolicy(s.v1BleedPolicy);
      if (typeof s.stickerAutoFillSheet === 'boolean') setStickerAutoFillSheet(s.stickerAutoFillSheet);
      if (typeof s.stickerQtyInput === 'string') setStickerQtyInput(s.stickerQtyInput);
      if (s.toolpathPreset) setToolpathPreset(s.toolpathPreset);
      if (s.exportColorMode) setExportColorMode(s.exportColorMode);
      if (s.exportCmykProfile) setExportCmykProfile(s.exportCmykProfile);
      if (typeof s.exportPreserveK100 === 'boolean') setExportPreserveK100(s.exportPreserveK100);
      if (s.productionTarget) setProductionTarget(s.productionTarget);
      if (s.activeMachineChoice) setActiveMachineChoice(s.activeMachineChoice);

      if (unpacked.manifest?.runCounts && typeof unpacked.manifest.runCounts === 'object') {
        setV1PageRunCounts(unpacked.manifest.runCounts);
      }
      if (unpacked.manifest?.pageEdits?.orderIdByPage && typeof unpacked.manifest.pageEdits.orderIdByPage === 'object') {
        setOrderIdByPage(unpacked.manifest.pageEdits.orderIdByPage);
      }

      setV1StickerPayload(payload);
      setV1DisabledPageNums(unpacked.manifest?.pageEdits?.v1DisabledPageNums || {});
      setStickerBackSource(backSource);
      setZoom(1);
      setAwaitingStickerLayout(false);
      if (!pdfAssets.length) setSourceFiles([]);
      if (pdfAssets.length > 0) {
        const rehydrated = pdfAssets.map((asset, idx) => {
          const restoredFile = new File(
            [asset.bytes],
            edits.sourceNames?.[idx] || asset.name || `restored-${idx + 1}.pdf`,
            { type: asset.mimeType || 'application/pdf' }
          );
          restoredFile.billingFeature=unpacked.manifest?.pageEdits?.billingByFile?.[idx];
          return {
            id: `pk-proj-${Date.now()}-${idx}`,
            file: restoredFile,
          };
        });
        setSourceFiles(rehydrated);
      }
      setCurrentSheetIndex(Math.max(0, Number(s.currentSheetIndex) || 0));
      setProjectStatusNote(`Đã mở dự án ${file.name} (${restoredAssets.length} tệp)`);
      setSuccess(false);
    } catch (err) {
      console.error(err);
      setError(err?.message || 'Không thể mở dự án (.printkit).');
    } finally {
      setLoading(false);
    }
  };

  // Reset to Cơ bản whenever switching imposition mode (namecard / sticker / booklet)
  useEffect(() => {
    setInspectorTab('basic');
  }, [mode]);

  // Start each inspector tab at its first setting.
  useEffect(() => {
    if (inspectorScrollRef.current) {
      inspectorScrollRef.current.scrollTop = 0;
    }
  }, [inspectorTab, mode]);

  const firstPage = pdfPages[0];

  return (
    <div className="fixed inset-0 w-full h-full overflow-hidden flex flex-col bg-[#F3F5F7] text-[#17212F] font-sans">
      {/* 1. TOP NAVIGATION BAR (Light Desktop Professional Shell — 52px) */}
      <header className="h-[52px] bg-white border-b border-[#E2E8F0] px-3.5 flex items-center justify-between gap-3 shrink-0 z-30 select-none">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={() => setActiveStudio('viewer')}
            title="PrintKit Professional 2.0 — Về chế độ Xem tài liệu gốc"
            className="flex items-center gap-2 cursor-pointer group shrink-0"
          >
            <img
              src="/printkit_icon.png"
              alt="PrintKit"
              className="w-7 h-7 rounded-md border border-[#E2E8F0] bg-white p-0.5 object-contain"
            />
            <div className="flex items-center gap-1.5">
              <span className="font-bold tracking-tight text-[15px] text-[#17212F]">
                Print<span className="text-[#087F5B]">Kit</span>
              </span>
              <span className="px-1.5 py-0.5 rounded text-[9px] font-bold tracking-wider uppercase bg-[#DDF5EC] text-[#064E3B]">
                {desktop?'Desktop':'PRO'}
              </span>
            </div>
          </button>

          <span className="h-5 w-px bg-[#E2E8F0] hidden sm:block shrink-0" />

          {/* UX-2 Studio Switcher Menu (5 Vietnamese Groups + Ctrl+K) */}
          <StudioSwitcherMenu
            activeStudio={activeStudio}
            activeLabel={activeStudioLabel}
            groups={studioSwitcherGroups}
            openExternal={studioMenuOpen}
            onOpenChange={setStudioMenuOpen}
            onSelectStudio={(studioId) => {
              setActiveStudio(studioId);
              setShowSettingsPanel(studioId !== 'viewer');
              setCurrentSheetIndex(0);
              setStudioMenuOpen(false);
            }}
          />

          <span className="h-5 w-px bg-[#E2E8F0] hidden md:block shrink-0" />

          {/* Active Document Tab Pill */}
          {isV1StickerActive ? (
            <div data-testid="sticker-source-name" title={v1StickerPayload.sourceFileName}
              className="hidden min-w-0 max-w-64 items-center gap-1.5 rounded-md bg-slate-100 px-2 py-1 text-xs text-slate-700 md:flex">
              <span className="truncate font-semibold">{v1StickerPayload.sourceFileName}</span>
              {v1StickerPayload.samplePdf && (
                <button type="button" onClick={handleDownloadSamplePdf} title="Tải PDF từng mẫu"
                  className="shrink-0 font-semibold text-emerald-800 hover:underline">
                  PDF · {v1StickerPayload.samplePdf.pageCount} trang
                </button>
              )}
            </div>
          ) : sourceFiles.length > 0 ? (
            <div className="flex items-center bg-[#F3F5F7] rounded-md border border-[#E2E8F0] overflow-hidden min-w-[120px] max-w-[260px] shrink">
              <button
                onClick={() => {
                  setActiveStudio('viewer');
                  setShowSettingsPanel(false);
                  setInspectedPageIndex(0);
                }}
                title={`Đang mở: ${sourceFiles[0].file.name} (${pdfPages.length > 0 ? `${pdfPages.length} trang` : `${sourceFiles.length} tệp`}) — Bấm để xem trang gốc`}
                className="px-2 py-1 hover:bg-[#E2E8F0]/60 text-xs font-medium text-[#17212F] cursor-pointer flex items-center gap-1.5 min-w-0 flex-1"
              >
                <PkIcon name="file" className="w-3.5 h-3.5 text-[#087F5B] shrink-0" />
                <span className="truncate font-semibold min-w-0">
                  {sourceFiles[0].file.name}
                  {sourceFiles.length > 1 ? ` (+${sourceFiles.length - 1})` : ''}
                </span>
                {pdfPages.length > 0 && (
                  <span className="text-[10px] font-mono text-[#64748B] shrink-0 whitespace-nowrap">({pdfPages.length} tr)</span>
                )}
              </button>
              <button
                onClick={() => {
                  sharedPrepressCacheRef.current = { lastFile: null, prepressToolsCache: null };
                  clearAllFiles();
                  setInspectedPageIndex(null);
                  setActiveStudio('viewer');
                }}
                title="Đóng file đang mở"
                className="px-2 py-1 hover:bg-[#DC4545] text-[#64748B] hover:text-white text-xs font-bold cursor-pointer border-l border-[#E2E8F0] transition-colors shrink-0"
              >
                ×
              </button>
            </div>
          ) : (
            <span className="hidden xl:inline-flex items-center gap-1.5 text-xs text-[#64748B] whitespace-nowrap shrink-0">
              <span className="w-2 h-2 rounded-full bg-[#CBD5E1] shrink-0" />
              <span>Chưa mở tài liệu PDF</span>
            </span>
          )}
        </div>

        {/* Right Primary & Secondary Utility Actions */}
        <div className="flex items-center gap-1.5 shrink-0">
          <label
            title="Mở file PDF, PNG hoặc JPG mới từ máy tính"
            className="h-8 px-2.5 rounded-md bg-white hover:bg-[#F3F5F7] border border-[#CBD5E1] text-xs font-semibold text-[#17212F] cursor-pointer flex items-center gap-1.5 transition-colors shrink-0"
          >
            <PkIcon name="folder" className="w-3.5 h-3.5 text-[#087F5B] shrink-0" />
            <span className="hidden lg:inline whitespace-nowrap">{sourceFiles.length > 0 ? 'Mở file khác' : 'Mở file'}</span>
            <input
              type="file"
              accept=".pdf,application/pdf,.png,.jpg,.jpeg,image/png,image/jpeg,.printkit"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  const list = Array.from(e.target.files);
                  if (list.some(file => /\.printkit$/i.test(file.name))) {
                    e.target.value = '';
                    if (list.length !== 1) setError('Vui lòng mở riêng từng dự án .printkit.');
                    else if (!loading) void handleOpenPrintKitProject(list[0]);
                    return;
                  }
                  const allImages = list.every((f) => /\.(png|jpe?g)$/i.test(f.name) || /^image\/(png|jpeg)$/i.test(f.type));
                  if (!allImages) {
                    resetFileDerivedWorkspaceState(e.target.files[0], { resetTrimOverrides: true });
                    setSourceFiles([]);
                  }
                  handleAddFiles(e.target.files);
                  e.target.value = '';
                }
              }}
            />
          </label>

          {(activeStudio === 'viewer' ||
            activeStudio === 'namecard' ||
            activeStudio === 'sticker' ||
            activeStudio === 'booklet') && !isFocusMode && (
            <button
              onClick={() => setShowPagesSidebar((v) => !v)}
              title={showPagesSidebar ? 'Thu gọn cột Quản lý Trang' : 'Mở cột Quản lý Trang'}
              className={`h-8 px-2 rounded-md border text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors shrink-0 ${
                showPagesSidebar
                  ? 'bg-[#DDF5EC]/60 border-[#087F5B]/30 text-[#064E3B]'
                  : 'bg-white border-[#E2E8F0] text-[#64748B] hover:bg-[#F3F5F7]'
              }`}
            >
              <PkIcon name="panelLeft" className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden 2xl:inline whitespace-nowrap">Trang</span>
            </button>
          )}

          {activeStudio !== 'viewer' && activeStudio !== 'library' && activeStudio !== 'guide' && !isFocusMode && (
            <button
              onClick={() => setShowSettingsPanel((v) => !v)}
              title={showSettingsPanel ? 'Thu gọn bảng thông số' : 'Mở bảng thông số'}
              className={`h-8 px-2 rounded-md border text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors shrink-0 ${
                showSettingsPanel
                  ? 'bg-[#DDF5EC]/60 border-[#087F5B]/30 text-[#064E3B]'
                  : 'bg-white border-[#E2E8F0] text-[#64748B] hover:bg-[#F3F5F7]'
              }`}
            >
              <PkIcon name="sliders" className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden 2xl:inline whitespace-nowrap">Thông số</span>
            </button>
          )}

          <button
            onClick={toggleFocusMode}
            title={isFocusMode ? 'Thoát toàn màn hình (Esc)' : 'Xem toàn màn hình — Ẩn tạm các bảng điều khiển để xem bản vẽ lớn'}
            className={`h-8 px-2 rounded-md border text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors shrink-0 ${
              isFocusMode
                ? 'bg-[#0F172A] border-[#0F172A] text-white shadow-xs'
                : 'bg-white border-[#E2E8F0] text-[#475569] hover:bg-[#F3F5F7] hover:text-[#17212F]'
            }`}
          >
            <PkIcon name="focus" className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden 2xl:inline whitespace-nowrap">
              {isFocusMode ? 'Thoát toàn màn hình' : 'Toàn màn hình'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              const target = activeStudio === 'guide' ? (lastNonGuideStudioRef.current || 'viewer') : 'guide';
              setActiveStudio(target);
              setShowSettingsPanel(target !== 'viewer' && target !== 'library' && target !== 'guide');
            }}
            title="Hướng dẫn nhanh sử dụng PrintKit trong 5 bước"
            className={`h-8 px-2.5 rounded-md border text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors shrink-0 ${
              activeStudio === 'guide'
                ? 'bg-[#DDF5EC] border-[#087F5B] text-[#064E3B] shadow-2xs'
                : 'bg-white border-[#E2E8F0] text-[#475569] hover:bg-[#F3F5F7] hover:text-[#087F5B]'
            }`}
          >
            <PkIcon name="book" className="w-3.5 h-3.5 shrink-0 text-[#087F5B]" />
            <span className="hidden lg:inline whitespace-nowrap">Hướng dẫn</span>
          </button>

          {desktop && <LicensePanel />}
          <button
            type="button"
            onClick={() => setShowShortcutsModal((prev) => !prev)}
            title="Phím tắt & Hướng dẫn (F1 hoặc ?)"
            aria-label="Phím tắt & Hướng dẫn"
            className={`h-8 w-8 rounded-md border text-xs font-bold flex items-center justify-center cursor-pointer transition-colors ${
              showShortcutsModal
                ? 'bg-[#087F5B] border-[#087F5B] text-white shadow-xs'
                : 'bg-white border-[#E2E8F0] text-[#475569] hover:bg-[#F3F5F7] hover:text-[#087F5B]'
            }`}
          >
            ?
          </button>

          {(activeStudio === 'namecard' || activeStudio === 'sticker' || activeStudio === 'booklet') && (
            <button
              onClick={() => handleDownload('print')}
              disabled={!isExportSynced}
              title={
                !isExportSynced
                  ? 'Đang cập nhật bài bình hoặc chưa đủ điều kiện xuất'
                  : mode === 'sticker'
                    ? 'Xuất File IN (.PDF) sạch: chỉ có Artwork + Bleed tràn nền + Boong (không nét đứt bleed, không đường cắt)'
                    : 'Xuất file PDF chuẩn vector để đưa vào máy in'
              }
              className={`h-8 px-3.5 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                !isExportSynced
                  ? 'bg-[#E2E8F0] text-[#94A3B8] cursor-not-allowed'
                  : 'bg-[#087F5B] hover:bg-[#064E3B] text-white shadow-xs'
              }`}
            >
              <PkIcon name="download" className="w-3.5 h-3.5" />
              <span className="whitespace-nowrap">
                {loading
                  ? 'Đang xuất...'
                  : activeStudio === 'booklet'
                  ? 'Xuất PDF Sách'
                  : activeStudio === 'sticker'
                  ? 'Xuất File IN'
                  : 'Xuất PDF In'}
              </span>
            </button>
          )}
        </div>
      </header>

      {projectStatusNote && (
        <div
          role="status"
          className="bg-[#DDF5EC]/75 border-b border-[#087F5B]/25 px-3.5 py-1 flex items-center justify-between gap-2 shrink-0 text-[11px] font-medium text-[#064E3B]"
        >
          <span>{projectStatusNote}</span>
          <button
            type="button"
            onClick={() => setProjectStatusNote('')}
            aria-label="Đóng thông báo dự án"
            className="text-[#087F5B] hover:text-[#064E3B] font-bold leading-none cursor-pointer px-1"
          >
            ×
          </button>
        </div>
      )}

      {/* EDGE-TO-EDGE 4-ZONE DESKTOP SHELL: [LEFT PAGES] | [CENTER WORKSPACE] | [RIGHT SETTINGS] | [FAR-RIGHT TOOLS] */}
      <div className="flex-1 flex min-h-0 min-w-0 overflow-hidden bg-[#F3F5F7]">
        <React.Suspense fallback={<StudioSuspenseFallback />}>
        {activeStudio === 'guide' && (
          <QuickGuideStudio
            contextStudio={lastNonGuideStudioRef.current}
            isDuplexActive={duplexMode !== 'simplex'}
            onClose={() => {
              const target = lastNonGuideStudioRef.current || 'viewer';
              setActiveStudio(target);
              setShowSettingsPanel(target !== 'viewer' && target !== 'library' && target !== 'guide');
            }}
            onOpenStudio={(studioId) => {
              setActiveStudio(studioId);
              setShowSettingsPanel(studioId !== 'viewer' && studioId !== 'library' && studioId !== 'guide');
              setCurrentSheetIndex(0);
            }}
          />
        )}

        {activeStudio === 'library' && (
          <div className="flex-1 min-w-0 h-full overflow-y-auto p-4">
            <TemplateLibrary
              onSelectTemplate={(id) => {
                setSelectedTemplateId(id);
                setActiveStudio('dieline');
              }}
              onOpenImpose={() => {
                setActiveStudio('namecard');
                setShowSettingsPanel(true);
                setCurrentSheetIndex(0);
              }}
              onOpenBooklet={() => {
                setActiveStudio('booklet');
                setShowSettingsPanel(true);
                setCurrentSheetIndex(0);
              }}
            />
          </div>
        )}

        {activeStudio === 'dieline' && (
          <DielineStudio
            templateId={selectedTemplateId}
            onChangeTemplate={(id) => setSelectedTemplateId(id)}
            onOpenLibrary={() => setActiveStudio('library')}
            settingsCollapsed={!showSettingsPanel}
            onToggleSettings={() => setShowSettingsPanel((v) => !v)}
            isFocusMode={isFocusMode}
            onToggleFocusMode={toggleFocusMode}
            onOpenImpose={() => {
              setActiveStudio('namecard');
              setShowSettingsPanel(true);
              setCurrentSheetIndex(0);
            }}
          />
        )}

        {activeStudio === 'bleed' && (
          <BleedAndContourStudio
            initialFile={lastBleedStudioFile || sourceFiles[0]?.file || sharedPrepressCacheRef.current.lastFile || null}
            settingsCollapsed={!showSettingsPanel}
            onToggleSettings={() => setShowSettingsPanel((v) => !v)}
            isFocusMode={isFocusMode}
            onToggleFocusMode={toggleFocusMode}
            onSharedFileChange={(newFile) => {
              if (!newFile) return;
              setLastBleedStudioFile(newFile);
              const isPdfFile =
                newFile.type === 'application/pdf' || newFile.name?.toLowerCase().endsWith('.pdf');
              resetFileDerivedWorkspaceState(isPdfFile ? newFile : null, { resetTrimOverrides: false });
              if (isPdfFile) {
                setSourceFiles([{ id: `bleed-${Date.now()}`, file: newFile }]);
              }
            }}
            onOpenStickerImpose={() => {
              setError(null);
              setActiveStudio('sticker');
              setShowSettingsPanel(true);
              setCurrentSheetIndex(0);
            }}
            onSendV1StickersToImpose={(payload) => {
              v1ComputeReqIdRef.current += 1;
              v1ComputeAbortRef.current?.abort();
              v1ComputeAbortRef.current = null;
              cancelActiveComputeWorker();
              v1PipelineCacheRef.current = createStickerPipelineCache();
              setSelectedImpositionOptionId(null);
              const restoration = resolveStickerReturnRestoration(stickerReturnSnapshotRef.current, payload);
              stickerReturnSnapshotRef.current = null;
              setV1StickerPayload(payload);
              setAwaitingStickerLayout(restoration.shouldRestore ? false : Boolean(payload.samplePdf));
              setV1PlanState(null);
              setZoom(1);
              setFocusRectMm(null);
              setV1LastExport(null);
              if (restoration.shouldRestore) {
                const s = restoration.settings;
                setV1PageRunCounts(restoration.restoredRunCounts);
                setV1DisabledPageNums(restoration.restoredDisabled);
                setShowStickerQtyTable(Object.keys(restoration.restoredRunCounts).length > 1);
                if (s.paperSizeKey) setPaperSizeKey(s.paperSizeKey);
                if (s.customPaperWidth != null) setCustomPaperWidth(s.customPaperWidth);
                if (s.customPaperHeight != null) setCustomPaperHeight(s.customPaperHeight);
                if (s.orientation) setOrientation(s.orientation);
                if (s.marginTop != null) setMarginTop(s.marginTop);
                if (s.marginBottom != null) setMarginBottom(s.marginBottom);
                if (s.marginLeft != null) setMarginLeft(s.marginLeft);
                if (s.marginRight != null) setMarginRight(s.marginRight);
                if (s.gutterX != null) setGutterX(s.gutterX);
                if (s.gutterY != null) setGutterY(s.gutterY);
                if (s.pontMarginMm != null) setPontMarginMm(s.pontMarginMm);
                if (s.pontSizeMm != null) setPontSizeMm(s.pontSizeMm);
                if (s.sopMachineId) setSopMachineId(s.sopMachineId);
                if (s.stickerCutMode) setStickerCutMode(s.stickerCutMode);
                if (s.stickerDuplexMode) setStickerDuplexMode(s.stickerDuplexMode);
                if (s.v1BleedPolicy) setV1BleedPolicy(s.v1BleedPolicy);
                setV1BleedOverlapConfirmed(Boolean(s.v1BleedOverlapConfirmed));
                setV1BleedOverlapJustification(s.v1BleedOverlapJustification || '');
                setV1RepeatCompleteSets(Boolean(s.v1RepeatCompleteSets));
                setStickerAutoFillSheet(Boolean(s.stickerAutoFillSheet));
                if (s.collation) setCollation(s.collation);
                setStickerQtyInput(s.stickerQtyInput || '');
                setActiveStudio('sticker');
                setShowSettingsPanel(true);
                setInspectedPageIndex(null);
                setCurrentSheetIndex(s.activeSheetIndex || 0);
                return;
              }
              setV1DisabledPageNums({});
              setV1RepeatCompleteSets(false);
              const pagesList =
                Array.isArray(payload?.pages) && payload.pages.length > 0
                  ? payload.pages
                  : [{ pageNum: 1, contoursMm: payload?.contoursMm || [] }];
              const isSingleContourHandoff =
                pagesList.length > 0 && pagesList.every((pg) => (pg?.contoursMm?.length || 0) === 1);
              const isSinglePageSingleSkuHandoff = pagesList.length === 1 && isSingleContourHandoff;
              const initRuns = {};
              if (!isSinglePageSingleSkuHandoff) {
                for (const pg of pagesList) {
                  initRuns[pg.pageNum || 1] = 1;
                }
              }
              setV1PageRunCounts(initRuns);
              setShowStickerQtyTable(pagesList.length > 1);
              setStickerQtyInput('');
              setStickerAutoFillSheet(isSinglePageSingleSkuHandoff || collation === 'stepAndRepeat');
              setMarginIncludesMarks(true);
              const is320x330 =
                Math.abs((payload?.sourceSizeMm?.w || 0) - 320) < 3 &&
                Math.abs((payload?.sourceSizeMm?.h || 0) - 330) < 3;
              const is320x360 =
                Math.abs((payload?.sourceSizeMm?.w || 0) - 320) < 3 &&
                Math.abs((payload?.sourceSizeMm?.h || 0) - 360) < 3;
              const applySameSkuGapAndBleedPolicy = (defaultMarginMm) => {
                const effMargin = isSinglePageSingleSkuHandoff ? 8 : defaultMarginMm;
                setMarginTop(effMargin);
                setMarginBottom(effMargin);
                setMarginLeft(effMargin);
                setMarginRight(effMargin);
                const bleedVal = Number(payload?.bleedOffsetMm) || 0;
                const gapMm = isSinglePageSingleSkuHandoff
                  ? 2.0
                  : Math.max(2, Number((bleedVal * 2 + 0.2).toFixed(1)));
                setGutterX(gapMm);
                setGutterY(gapMm);
                if (isSinglePageSingleSkuHandoff && bleedVal * 2 + 0.15 > gapMm) {
                  setV1BleedPolicy('allow_overlap');
                  setV1BleedOverlapConfirmed(true);
                  setV1BleedOverlapJustification(
                    'Cùng 1 mẫu tem lặp lại (Step & Repeat): khe dao ≥ 2mm an toàn, chỉ giao nhẹ vành Bleed cùng màu trong vùng đề-xê'
                  );
                } else {
                  setV1BleedPolicy('strict');
                }
              };
              if (is320x330) {
                setPaperSizeKey('D320x330');
                setCustomPaperWidth('320');
                setCustomPaperHeight('330');
                setOrientation('portrait');
                setMarginTop(12.5);
                setMarginBottom(12.5);
                setMarginLeft(12.5);
                setMarginRight(12.5);
                setPontMarginMm(sopMachineId === 'avitech_sop' ? 7 : 8);
                setPontSizeMm(5);
                const gapMm = isSinglePageSingleSkuHandoff
                  ? 2.4
                  : Math.max(2.4, Number(((Number(payload?.bleedOffsetMm) || 0) * 2 + 0.2).toFixed(1)));
                setGutterX(gapMm);
                setGutterY(gapMm);
                if (isSinglePageSingleSkuHandoff && (payload?.bleedOffsetMm || 0) > 1.1) {
                  setV1BleedPolicy('allow_overlap');
                  setV1BleedOverlapConfirmed(true);
                  setV1BleedOverlapJustification('Các tem dùng cùng màu nền tràn viền, chỉ chồng BLEED trong vùng rác');
                } else {
                  setV1BleedPolicy('strict');
                }
              } else if (is320x360) {
                setPaperSizeKey('D320x360');
                setCustomPaperWidth('320');
                setCustomPaperHeight('360');
                setOrientation('portrait');
                setPontMarginMm(10);
                setPontSizeMm(5);
                applySameSkuGapAndBleedPolicy(12.5);
              } else {
                setPaperSizeKey('D330x390');
                setOrientation('portrait');
                setPontMarginMm(10);
                setPontSizeMm(5);
                applySameSkuGapAndBleedPolicy(14.5);
              }
              const wantFreeformNest =
                payload?.preferredLayout === 'nesting' || Boolean(payload?.multiShapeTrueNest);
              setV1MultiShapeTrueNest(wantFreeformNest);
              setStickerUnit('single');
              setStickerShape('pdfContour');
              setStickerLayout(wantFreeformNest ? 'nesting' : 'optimal');
              if (!isSinglePageSingleSkuHandoff) {
                setV1FillSpareSlots(true);
                setV1BleedOverlapConfirmed(false);
                setV1BleedOverlapJustification('');
              } else if (wantFreeformNest) {
                setGutterX(2.0);
                setGutterY(2.0);
                setV1FillSpareSlots(true);
              }
              if (decalSubstrateId !== 'decal_vo') {
                setSingleCut1Dao(false);
                setStraightGridCutlines1Dao(false);
              }
              setClusterSplit('none');
              setStickerTrimMarks('none');
              setPontType('graphtec');
              setAlignment('center');
              setActiveStudio('sticker');
              setShowSettingsPanel(true);
              setInspectedPageIndex(null);
              setCurrentSheetIndex(0);
            }}
            onSendSplitStickersToImpose={(splitPdfFile, preferredLayout = 'nesting') => {
              resetFileDerivedWorkspaceState(splitPdfFile, { resetTrimOverrides: true });
              setSourceFiles([{ id: `split-${Date.now()}`, file: splitPdfFile }]);
              setPaperSizeKey('D330x390');
              setOrientation('portrait');
              setMarginTop(5);
              setMarginBottom(5);
              setMarginLeft(5);
              setMarginRight(5);
              setGutterX(2);
              setGutterY(2);
              setStickerUnit('single');
              setStickerShape('pdfContour');
              if (preferredLayout === 'honeycomb' || preferredLayout === 'nesting') {
                setSingleCut1Dao(false);
                setStraightGridCutlines1Dao(false);
              }
              setStickerLayout(preferredLayout);
              setCollation('sequential');
              setActiveStudio('sticker');
              setShowSettingsPanel(true);
              setInspectedPageIndex(null);
              setCurrentSheetIndex(0);
            }}
          />
        )}

        {(['headerFooter', 'split', 'insertPages', 'pdfOverlay', 'flipShuffle'].includes(activeStudio) ||
          activeStudio === 'colorManage' ||
          activeStudio === 'splitSheet' ||
          activeStudio === 'organizer' ||
          activeStudio === 'resize' ||
          activeStudio === 'crop' ||
          activeStudio === 'trimShift' ||
          activeStudio === 'overlay') && (
          <FilePrepStudio
            activeTool={activeStudio}
            onToolChange={(nextToolId) => {
              if (nextToolId) setActiveStudio(nextToolId);
            }}
            initialFile={sourceFiles[0]?.file || sharedPrepressCacheRef.current.lastFile || null}
            settingsCollapsed={!showSettingsPanel}
            onToggleSettings={() => setShowSettingsPanel((v) => !v)}
            isFocusMode={isFocusMode}
            onToggleFocusMode={toggleFocusMode}
            onSharedFileChange={(newFile) => {
              if (newFile) {
                resetFileDerivedWorkspaceState(newFile, { resetTrimOverrides: true });
                setSourceFiles([{ id: `prep-src-${Date.now()}`, file: newFile }]);
              }
            }}
            onApplyToWorkspace={(processedFile) => {
              if (!processedFile) return;
              resetFileDerivedWorkspaceState(processedFile, { resetTrimOverrides: true });
              setSourceFiles([{ id: `prep-apply-${Date.now()}`, file: processedFile }]);
              setInspectedPageIndex(0);
              setCurrentSheetIndex(0);
            }}
            onSendToImpose={(processedFile, targetMode) => {
              if (!processedFile) return;
              resetFileDerivedWorkspaceState(processedFile, { resetTrimOverrides: true });
              setSourceFiles([{ id: `prep-${Date.now()}`, file: processedFile }]);
              const normalizedTarget =
                targetMode === 'bleed'
                  ? 'bleed'
                  : targetMode === 'sticker'
                  ? 'sticker'
                  : targetMode === 'booklet'
                  ? 'booklet'
                  : targetMode === 'namecard' || targetMode === 'grid'
                  ? 'namecard'
                  : activeStudio === 'splitSheet'
                  ? 'bleed'
                  : 'namecard';
              if (normalizedTarget === 'sticker') {
                setStickerUnit('single');
                setCollation('sequential');
                if (stickerLayout === 'honeycomb' || stickerLayout === 'nesting') {
                  setSingleCut1Dao(false);
                  setStraightGridCutlines1Dao(false);
                  setGutterX((prev) =>
                    Number(prev) < SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM
                      ? SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM
                      : prev
                  );
                  setGutterY((prev) =>
                    Number(prev) < SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM
                      ? SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM
                      : prev
                  );
                }
              }
              setActiveStudio(normalizedTarget);
              setShowSettingsPanel(true);
              setInspectedPageIndex(null);
              setCurrentSheetIndex(0);
            }}
          />
        )}

        {(activeStudio === 'numbering' ||
          activeStudio === 'vdp' ||
          activeStudio === 'preflight' ||
          activeStudio === 'quote') && (
          <PrepressToolsStudio
            activeTool={activeStudio}
            initialFile={sourceFiles[0]?.file || sharedPrepressCacheRef.current.lastFile || null}
            sharedCacheRef={sharedPrepressCacheRef}
            settingsCollapsed={!showSettingsPanel}
            onToggleSettings={() => setShowSettingsPanel((v) => !v)}
            isFocusMode={isFocusMode}
            onToggleFocusMode={toggleFocusMode}
            onSharedFileChange={(newFile) => {
              if (newFile) {
                resetFileDerivedWorkspaceState(newFile, { resetTrimOverrides: false });
                setSourceFiles([{ id: `pp-${Date.now()}`, file: newFile }]);
              }
            }}
            onSendToImpose={(processedFile, targetMode) => {
              if (!processedFile) return;
              resetFileDerivedWorkspaceState(processedFile, { resetTrimOverrides: true });
              setSourceFiles([{ id: `pp-out-${Date.now()}`, file: processedFile }]);
              const normalizedTarget =
                targetMode === 'bleed' ||
                targetMode === 'sticker' ||
                targetMode === 'booklet' ||
                targetMode === 'namecard'
                  ? targetMode
                  : 'namecard';
              setActiveStudio(normalizedTarget);
              setShowSettingsPanel(true);
              setInspectedPageIndex(null);
              setCurrentSheetIndex(0);
            }}
            imposeSummary={plan?.summary}
            imposeSheetDim={plan?.sheetDim}
            imposeLayoutContext={{
              signature: buildPreflightLayoutSignature({
                fileName: sourceFiles[0]?.file?.name || v1StickerPayload?.sourceFileName || '',
                fileSize: sourceFiles[0]?.file?.size || 0,
                activeStudio,
                paperSizeKey,
                sheetW: plan?.sheetDim?.w ?? activeSheetW,
                sheetH: plan?.sheetDim?.h ?? activeSheetH,
                orientation,
                duplexMode,
                marginTop,
                marginRight,
                marginBottom,
                marginLeft,
                gutterX,
                gutterY,
                totalSheets: plan?.summary?.totalSheets || 0,
              }),
              label: `Khổ ${Math.round(plan?.sheetDim?.w ?? activeSheetW)}×${Math.round(plan?.sheetDim?.h ?? activeSheetH)} mm${plan?.summary?.totalSheets ? ` · ${plan.summary.totalSheets} tờ` : ''}`,
            }}
          />
        )}
        </React.Suspense>

        {(activeStudio === 'viewer' ||
          activeStudio === 'namecard' ||
          activeStudio === 'sticker' ||
          activeStudio === 'booklet') && (
          <>
            {/* 2. LEFT SIDEBAR: PAGES MANAGER (CSS-hidden on collapse/Focus to preserve scroll) */}
            <aside
              className={`${
                waitingForStickerLayout || isFocusMode || !showPagesSidebar
                  ? 'hidden'
                  : 'w-[172px] xl:w-[196px] flex'
              } pk-panel-transition bg-white border-r border-[#E2E8F0] p-2 flex-col gap-2 overflow-hidden h-full shrink-0`}
            >
                <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2">
                  <span className="text-[11px] font-bold text-[#17212F] tracking-wider uppercase">
                    {isV1StickerActive
                      ? `Trang (${v1SelectedPages.length}/${Math.max(pdfPages.length, v1SelectedPages.length)})`
                      : `Trang (${gangItems.length}/${pdfPages.length})`}
                  </span>
                  <button
                    onClick={() => setShowPagesSidebar(false)}
                    title="Thu gọn cột Trang"
                    className="w-5 h-5 rounded hover:bg-[#F3F5F7] text-[#64748B] hover:text-[#17212F] text-xs cursor-pointer flex items-center justify-center"
                  >
                    ×
                  </button>
                </div>

                {isV1StickerActive ? (
                  <div className="flex flex-col gap-1.5 px-2 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-[10px] text-emerald-900 font-semibold">
                    <div>
                      Đang bình {v1SelectedPages.length} trang đã chọn (nguồn: {Math.max(pdfPages.length, v1SelectedPages.length)} trang)
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        stickerReturnSnapshotRef.current = captureStickerReturnSnapshot({
                          sourceFileName: v1StickerPayload?.sourceFileName,
                          paperSizeKey,
                          customPaperWidth,
                          customPaperHeight,
                          orientation,
                          marginTop,
                          marginBottom,
                          marginLeft,
                          marginRight,
                          gutterX,
                          gutterY,
                          pontMarginMm,
                          pontSizeMm,
                          sopMachineId,
                          stickerCutMode,
                          stickerDuplexMode,
                          v1BleedPolicy,
                          v1BleedOverlapConfirmed,
                          v1BleedOverlapJustification,
                          v1RepeatCompleteSets,
                          stickerAutoFillSheet,
                          collation,
                          stickerQtyInput,
                          v1PageRunCounts,
                          v1DisabledPageNums,
                          activeSheetIndex: currentSheetIndex,
                        });
                        setActiveStudio('bleed');
                        setShowSettingsPanel(true);
                      }}
                      className="w-full py-1 px-2 rounded bg-white hover:bg-emerald-100 border border-emerald-300 text-[#064E3B] text-[10.5px] font-bold flex items-center justify-center gap-1 cursor-pointer transition-colors"
                    >
                      <span>← Quay lại Bù xén &amp; Tách tem</span>
                    </button>
                  </div>
                ) : (
                  <>
                    {/* Page range filter box: e.g. 1-3, odd, 3* */}
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        value={pageRangeExpr}
                        onChange={(e) => setPageRangeExpr(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') applyPageRangeFilter();
                        }}
                        placeholder="e.g. 3-15, odd, 3*"
                        className="flex-1 min-w-0 bg-slate-50 border border-slate-300 rounded px-2 py-1 text-[11px] font-mono text-slate-800 focus:outline-none focus:border-[#087F5B]"
                      />
                      <button
                        onClick={() => applyPageRangeFilter()}
                        title="Áp dụng lọc trang (Enter)"
                        className="px-2 py-1 rounded bg-[#087F5B] hover:bg-[#115e48] text-white text-[10px] font-bold cursor-pointer shrink-0"
                      >
                        Lọc
                      </button>
                    </div>

                    {/* Quick Page Prep Icon Toolbar */}
                    <div className="flex items-center justify-between gap-1 bg-slate-50 border border-slate-200/80 rounded-lg px-1.5 py-1">
                      <button
                        onClick={() => setAutoCropInk((v) => !v)}
                        title="Tự động cắt sát vùng mực (Auto-Crop lề trắng)"
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold cursor-pointer ${
                          autoCropInk ? 'bg-[#087F5B] text-white' : 'text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        ✂️ Crop
                      </button>
                      <button
                        onClick={removeSmallMarkPages}
                        title="Loại bỏ dấu bon góc / trang nhỏ hơn 25mm"
                        className="px-1.5 py-0.5 rounded text-[10px] font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 cursor-pointer"
                      >
                        🧹 &lt;25mm
                      </button>
                      <button
                        onClick={() => {
                          resetAllGangPages();
                          setInspectedPageIndex(null);
                        }}
                        title="Khôi phục toàn bộ trang"
                        className="px-1.5 py-0.5 rounded text-[10px] font-semibold text-slate-600 hover:bg-slate-200 cursor-pointer"
                      >
                        ↺ All
                      </button>
                    </div>
                  </>
                )}

                {inspectedPageIndex !== null && (
                  <button
                    onClick={() => setInspectedPageIndex(null)}
                    className="w-full py-1 rounded-lg bg-[#087F5B] text-white text-[11px] font-bold cursor-pointer shadow-xs"
                  >
                    ← Xem Tờ Bình
                  </button>
                )}

                {/* Vertical Page / Pair Thumbnails List */}
                <div className="flex-1 overflow-y-auto flex flex-col gap-2 pr-0.5">
                  {isV1StickerActive && pairThumbnails.length > 0 ? (
                    pairThumbnails.map((pt) => {
                      const isActiveSheet = currentSheetIndex === pt.sheetIndex && inspectedPageIndex === null;
                      const modelPalette = ['#10b981', '#0ea5e9', '#8b5cf6', '#f59e0b', '#ec4899', '#14b8a6'];
                      const parityBadge =
                        pt.parityStatus === PARITY_STATUS.VERIFIED
                          ? { cls: 'bg-emerald-100 text-emerald-800', txt: '✓' }
                          : pt.parityStatus === PARITY_STATUS.MISMATCH
                          ? { cls: 'bg-rose-100 text-rose-700', txt: '⛔' }
                          : pt.parityStatus === PARITY_STATUS.WARNING
                          ? { cls: 'bg-amber-100 text-amber-800', txt: '⚠' }
                          : null;

                      return (
                        <div
                          key={`v1-pair-${pt.sheetIndex}`}
                          onClick={() => {
                            setInspectedPageIndex(null);
                            setCurrentSheetIndex(pt.sheetIndex);
                          }}
                          title={`Bấm để chuyển đồng bộ cặp IN/BẾ Tờ #${pt.sheetNumber} (${pt.placementCount} tem, ×${pt.runCount} tờ)`}
                          className={`group relative rounded-xl p-1.5 border transition-all cursor-pointer flex flex-col items-center ${
                            isActiveSheet
                              ? 'bg-emerald-50/90 border-[#087F5B] ring-2 ring-[#087F5B]/25'
                              : 'bg-slate-100/80 hover:bg-emerald-50/40 border-slate-200 hover:border-[#087F5B]'
                          }`}
                        >
                          <div className="w-full flex items-center justify-between mb-1 px-0.5 gap-1">
                            <span className="text-[10px] font-mono font-bold text-slate-700 truncate">
                              Cặp #{pt.sheetNumber}
                            </span>
                            <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                              {parityBadge && (
                                <span
                                  className={`px-1 rounded text-[9px] font-bold ${parityBadge.cls}`}
                                  title={`Đối chiếu Preview/PDF: ${pt.parityStatus}`}
                                >
                                  {parityBadge.txt}
                                </span>
                              )}
                              <span className="px-1 rounded bg-emerald-100 text-emerald-800 text-[9px] font-bold">
                                ×{pt.runCount}
                              </span>
                            </div>
                          </div>

                          {/* Side-by-side Mini PRINT + Mini CUT Imposed Sheet Pair Thumbnail (1:1 sheet coords) */}
                          <div className="w-full grid grid-cols-2 gap-1">
                            <div className="h-20 bg-[#9ca3af] rounded-md border border-[#087F5B]/70 flex flex-col items-center justify-center p-0.5 overflow-hidden relative">
                              <span className="absolute top-0.5 left-0.5 px-1 rounded bg-[#087F5B]/90 text-white text-[7px] font-extrabold leading-tight">
                                IN
                              </span>
                              <svg
                                viewBox={`0 0 ${pt.widthMm} ${pt.heightMm}`}
                                className="max-w-full max-h-full bg-white shadow-2xs"
                              >
                                {pt.pontMarks.map((pm, mIdx) => (
                                  <circle
                                    key={`pm-in-${mIdx}`}
                                    cx={pm.cx}
                                    cy={pm.cy}
                                    r={Math.max(2.5, (pm.size || 5) / 2)}
                                    fill="#0f172a"
                                  />
                                ))}
                                {pt.cutSvgPaths.length > 0 && pt.cutSvgPaths.length === pt.placementRects.length
                                  ? pt.cutSvgPaths.map((d, rIdx) => {
                                      const rc = pt.placementRects[rIdx];
                                      const pageIdx = rc?.artworkPageIdx || 0;
                                      const bleedHex =
                                        effectiveV1StickerPayload?.pages?.[pageIdx]?.flatBleedColors?.[0] ||
                                        effectiveV1StickerPayload?.flatBleedColors?.[pageIdx] ||
                                        null;
                                      const color = bleedHex || modelPalette[pageIdx % modelPalette.length];
                                      return (
                                        <path
                                          key={rIdx}
                                          d={d}
                                          fill={color}
                                          fillOpacity={bleedHex ? '0.88' : '0.42'}
                                          stroke={bleedHex ? '#64748b' : color}
                                          strokeOpacity={bleedHex ? '0.45' : '0.85'}
                                          strokeWidth={Math.max(0.7, pt.widthMm * 0.0035)}
                                        />
                                      );
                                    })
                                  : pt.placementRects.map((rc, rIdx) => {
                                      const pageIdx = rc.artworkPageIdx || 0;
                                      const bleedHex =
                                        effectiveV1StickerPayload?.pages?.[pageIdx]?.flatBleedColors?.[0] ||
                                        effectiveV1StickerPayload?.flatBleedColors?.[pageIdx] ||
                                        null;
                                      const color = bleedHex || modelPalette[pageIdx % modelPalette.length];
                                      return (
                                        <rect
                                          key={rIdx}
                                          x={rc.x}
                                          y={rc.y}
                                          width={rc.w}
                                          height={rc.h}
                                          fill={color}
                                          fillOpacity={bleedHex ? '0.88' : '0.34'}
                                          stroke={bleedHex ? '#64748b' : color}
                                          strokeWidth={Math.max(0.8, pt.widthMm * 0.004)}
                                        />
                                      );
                                    })}
                              </svg>
                            </div>

                            <div className="h-20 bg-[#9ca3af] rounded-md border border-rose-500/70 flex flex-col items-center justify-center p-0.5 overflow-hidden relative">
                              <span className="absolute top-0.5 left-0.5 px-1 rounded bg-[#DC4545]/90 text-white text-[7px] font-extrabold leading-tight">
                                BẾ
                              </span>
                              <svg
                                viewBox={`0 0 ${pt.widthMm} ${pt.heightMm}`}
                                className="max-w-full max-h-full bg-white shadow-2xs"
                              >
                                {pt.pontMarks.map((pm, mIdx) => (
                                  <circle
                                    key={`m-${mIdx}`}
                                    cx={pm.cx}
                                    cy={pm.cy}
                                    r={Math.max(2.5, (pm.size || 5) / 2)}
                                    fill="#0f172a"
                                  />
                                ))}
                                {pt.cutSvgPaths.map((d, cIdx) => (
                                  <path
                                    key={`c-${cIdx}`}
                                    d={d}
                                    fill="none"
                                    stroke="#e11d48"
                                    strokeWidth={Math.max(1.2, pt.widthMm * 0.006)}
                                  />
                                ))}
                              </svg>
                            </div>
                          </div>

                          <div className="mt-1 flex items-center justify-between w-full px-0.5 gap-1">
                            <span className="text-[9px] font-bold text-[#087F5B] truncate">
                              {pt.placementCount} tem · {pt.cutPathCount} bế
                            </span>
                            <span
                              className={`text-[9px] font-mono font-bold shrink-0 ${
                                pt.overlayStatus === 'PASS'
                                  ? 'text-emerald-700'
                                  : pt.overlayStatus === 'WARNING'
                                  ? 'text-amber-700'
                                  : 'text-rose-600'
                              }`}
                            >
                              Δ{pt.maxOverlayDeltaMm.toFixed(2)}
                            </span>
                          </div>
                          {pt.clusterLabel && (
                            <div className="w-full mt-0.5 px-1 py-0.2 rounded bg-indigo-50 border border-indigo-200 text-[8px] font-semibold text-indigo-800 truncate text-center">
                              {pt.clusterLabel}
                            </div>
                          )}
                        </div>
                      );
                    })
                  ) : isV1StickerActive ? (
                    v1SelectedPages.map((vpg, idx) => {
                      const srcPg = pdfPages[(vpg.pageNum || idx + 1) - 1] || null;
                      const thumbSrc = srcPg?.dataUrl || null;
                      const isActiveSheet = currentSheetIndex === idx && inspectedPageIndex === null;
                      const runCnt = v1PageRunCounts[vpg.pageNum] || 1;
                      const wMm = Number(vpg.sourceSizeMm?.w || 0);
                      const hMm = Number(vpg.sourceSizeMm?.h || 0);

                      return (
                        <div
                          key={`v1-pg-${vpg.pageNum}-${idx}`}
                          onClick={() => {
                            setInspectedPageIndex(null);
                            setCurrentSheetIndex(idx);
                          }}
                          title={`Bấm để xem Tờ ${idx + 1} (Trang gốc ${vpg.pageNum})`}
                          className={`group relative rounded-xl p-1.5 border transition-all cursor-pointer flex flex-col items-center ${
                            isActiveSheet
                              ? 'bg-emerald-50/90 border-[#087F5B] ring-2 ring-[#087F5B]/20'
                              : 'bg-slate-100/80 hover:bg-emerald-50/40 border-slate-200 hover:border-[#087F5B]'
                          }`}
                        >
                          <div className="w-full flex items-center justify-between mb-1 px-0.5">
                            <span className="text-[10px] font-mono font-bold text-slate-700">
                              Trang {vpg.pageNum}
                            </span>
                            <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                              <span className="px-1 rounded bg-emerald-100 text-emerald-800 text-[9px] font-bold">
                                ×{runCnt} tờ
                              </span>
                              {v1SelectedPages.length > 1 && (
                                <button
                                  onClick={() => {
                                    setV1StickerPayload((prev) => {
                                      if (!prev || !Array.isArray(prev.pages) || prev.pages.length <= 1) return prev;
                                      const nextPages = prev.pages.filter((p) => p.pageNum !== vpg.pageNum);
                                      return { ...prev, pages: nextPages };
                                    });
                                    setCurrentSheetIndex((c) => Math.max(0, Math.min(c, v1SelectedPages.length - 2)));
                                  }}
                                  title="Bỏ trang này khỏi phiên bình"
                                  className="px-1 rounded bg-white hover:bg-rose-50 border border-slate-200 text-[10px] font-bold text-rose-600 cursor-pointer"
                                >
                                  ✕
                                </button>
                              )}
                            </div>
                          </div>

                          <div className="w-full h-24 bg-[#9ca3af] rounded-lg border-2 border-[#087F5B]/60 flex items-center justify-center p-1 overflow-hidden">
                            {thumbSrc ? (
                              <img
                                src={thumbSrc}
                                alt={`Trang ${vpg.pageNum}`}
                                className="max-w-full max-h-full object-contain bg-white shadow-xs"
                              />
                            ) : (
                              <div className="text-[10px] font-mono text-white font-bold">
                                Tờ #{idx + 1} · {vpg.contoursMm?.length || 0} tem
                              </div>
                            )}
                          </div>

                          <div className="mt-1 flex items-center justify-between w-full px-0.5">
                            <span className="text-[10px] font-bold text-[#087F5B]">
                              {vpg.contoursMm?.length || 0} tem
                            </span>
                            <span className="text-[10px] font-mono font-semibold text-slate-600">
                              {wMm.toFixed(0)}×{hMm.toFixed(0)}mm
                            </span>
                          </div>
                        </div>
                      );
                    })
                  ) : pdfPages.length === 0 ? (
                    <div className="text-[11px] text-slate-400 text-center py-8 px-2">
                      Tải file PDF để xem danh sách thumbnail từng trang
                    </div>
                  ) : (
                    gangItems.map((item, idx) => {
                      const pIdx = item.frontIndex;
                      const pg = pdfPages[pIdx];
                      if (!pg) return null;
                      const isInspected = inspectedPageIndex === pIdx;
                      const effW = autoCropInk && pg.inkBox ? pg.inkBox.trimWmm : pg.hasExplicitTrimBox ? pg.trimWmm : pg.mediaWmm;
                      const effH = autoCropInk && pg.inkBox ? pg.inkBox.trimHmm : pg.hasExplicitTrimBox ? pg.trimHmm : pg.mediaHmm;

                      return (
                        <div
                          key={item.id}
                          onClick={() => setInspectedPageIndex(isInspected ? null : pIdx)}
                          title="Bấm để phóng to kiểm tra riêng trang này (Bấm lần nữa để quay về tờ bình)"
                          className={`group relative rounded-xl p-1.5 border transition-all cursor-pointer flex flex-col items-center ${
                            isInspected
                              ? 'bg-blue-50/90 border-blue-600 ring-2 ring-blue-500/20'
                              : 'bg-slate-100/80 hover:bg-blue-50/40 border-slate-200 hover:border-blue-400'
                          }`}
                        >
                          {/* Top Quick Action Buttons on Thumbnail */}
                          <div className="w-full flex items-center justify-between mb-1 px-0.5">
                            <span className="text-[10px] font-mono font-bold text-slate-500">
                              Trang {pIdx + 1}
                            </span>
                            <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                              <button
                                onClick={() => duplicateGangItem(idx)}
                                title="Nhân bản trang này (x2)"
                                className="px-1 rounded bg-white hover:bg-emerald-50 border border-slate-200 text-[10px] font-bold text-[#087F5B] cursor-pointer"
                              >
                                +2×
                              </button>
                              <button
                                onClick={() => removeGangItem(idx)}
                                title="Bỏ trang này khỏi bài bình"
                                className="px-1 rounded bg-white hover:bg-rose-50 border border-slate-200 text-[10px] font-bold text-rose-600 cursor-pointer"
                              >
                                ✕
                              </button>
                            </div>
                          </div>

                          {/* Visual Thumbnail Image Box (Imposio style) */}
                          <div className="w-full h-28 bg-[#9ca3af] rounded-lg border-2 border-blue-500/80 flex items-center justify-center p-1.5 overflow-hidden">
                            <img
                              src={pg.dataUrl}
                              alt={`Trang ${pIdx + 1}`}
                              className="max-w-full max-h-full object-contain bg-white shadow-xs"
                            />
                          </div>

                          {/* Bottom Page Index & mm Dimensions */}
                          <div className="mt-1 flex items-center justify-between w-full px-0.5">
                            <span className="text-[11px] font-bold text-blue-700">#{idx + 1}</span>
                            <span className="text-[10px] font-mono font-semibold text-slate-600">
                              {effW.toFixed(1)}×{effH.toFixed(1)}mm
                            </span>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </aside>

            {/* 3. CENTER WORKSPACE: RIBBON TOOLBAR + DARK GRAY PASTEBOARD CANVAS */}
            <main className="flex-1 min-w-0 h-full flex flex-col overflow-hidden bg-[#52565E]">
              {/* WORKSPACE RIBBON TOOLBAR */}
              <div className="min-h-[40px] px-3 py-1 bg-[#F8FAFC] border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 shrink-0 select-none">
                {/* Left: Zoom & View Guides Controls */}
                <div className={waitingForStickerLayout ? 'hidden' : 'flex flex-wrap items-center gap-1.5'}>
                  <div className="flex items-center bg-white border border-[#E2E8F0] rounded-md px-1 py-0.5 text-xs font-mono text-[#64748B]">
                    <button
                      onClick={() =>
                        setZoom((z) => Math.max(0.35, Math.round((z - (z >= 2.0 ? 0.35 : 0.2)) * 100) / 100))
                      }
                      title="Thu nhỏ"
                      className="w-6 h-6 rounded hover:bg-[#F3F5F7] text-[#17212F] flex items-center justify-center cursor-pointer"
                    >
                      −
                    </button>
                    <span className="min-w-[46px] text-center font-bold text-[#087F5B] text-[11px]">
                      {Math.round(zoom * 100)}%
                    </span>
                    <button
                      onClick={() =>
                        setZoom((z) => Math.min(10.0, Math.round((z + (z >= 2.0 ? 0.35 : 0.2)) * 100) / 100))
                      }
                      title="Phóng to"
                      className="w-6 h-6 rounded hover:bg-[#F3F5F7] text-[#17212F] flex items-center justify-center cursor-pointer"
                    >
                      +
                    </button>
                    <span className="h-4 w-px bg-[#E2E8F0] mx-0.5" />
                    <button
                      onClick={() => setZoom(1.0)}
                      title="Vừa khung nhìn (Fit)"
                      className={`px-1.5 py-0.5 rounded text-[11px] font-sans font-semibold cursor-pointer ${
                        Math.abs(zoom - 1.0) < 0.05 ? 'bg-[#DDF5EC] text-[#064E3B]' : 'hover:bg-[#F3F5F7] text-[#475569]'
                      }`}
                    >
                      Fit
                    </button>
                    <button
                      onClick={() => setZoom(2.0)}
                      className={`px-1.5 py-0.5 rounded text-[11px] cursor-pointer ${
                        Math.abs(zoom - 2.0) < 0.05 ? 'bg-[#DDF5EC] text-[#064E3B]' : 'hover:bg-[#F3F5F7] text-[#475569]'
                      }`}
                    >
                      200%
                    </button>
                    <button
                      onClick={() => setZoom(4.0)}
                      className={`px-1.5 py-0.5 rounded text-[11px] cursor-pointer ${
                        Math.abs(zoom - 4.0) < 0.05 ? 'bg-[#DDF5EC] text-[#064E3B]' : 'hover:bg-[#F3F5F7] text-[#475569]'
                      }`}
                    >
                      400%
                    </button>
                  </div>

                  <span className="h-5 w-px bg-[#E2E8F0] mx-0.5" />

                  <button
                    onClick={() => setShowRulers((v) => !v)}
                    title="Bật / Tắt thước đo mm trên bàn vẽ"
                    className={`h-7 px-2 rounded-md border text-[11px] font-semibold flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      showRulers
                        ? 'bg-[#DDF5EC] border-[#087F5B]/30 text-[#064E3B]'
                        : 'bg-white border-[#E2E8F0] text-[#64748B] hover:bg-[#F3F5F7]'
                    }`}
                  >
                    <PkIcon name="ruler" className="w-3.5 h-3.5 shrink-0" />
                    <span className="hidden xl:inline whitespace-nowrap">Thước mm</span>
                  </button>

                  <button
                    type="button"
                    data-testid="layer-toggle-artwork"
                    onClick={() => setShowArtworkLayer((v) => !v)}
                    title="Bật/tắt lớp Artwork (Nội dung in)"
                    className={`h-7 px-2 rounded-md border text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      showArtworkLayer
                        ? 'bg-[#DDF5EC] border-[#087F5B]/30 text-[#064E3B]'
                        : 'bg-white border-[#E2E8F0] text-[#64748B] hover:bg-[#F3F5F7]'
                    }`}
                  >
                    Artwork
                  </button>

                  <button
                    onClick={() => setShowBleedOverlay((v) => !v)}
                    title="Hiển thị đường Tràn lề (Bleed)"
                    className={`h-7 px-2 rounded-md border text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      showBleedOverlay
                        ? 'bg-rose-50 border-rose-200 text-[#DC4545]'
                        : 'bg-white border-[#E2E8F0] text-[#64748B] hover:bg-[#F3F5F7]'
                    }`}
                  >
                    Bleed
                  </button>

                  <button
                    type="button"
                    data-testid="layer-toggle-cut"
                    onClick={() => setShowCutLayer((v) => !v)}
                    title="Bật/tắt lớp đường CUT (Đường bế)"
                    className={`h-7 px-2 rounded-md border text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      showCutLayer
                        ? 'bg-rose-50 border-rose-300 text-rose-800'
                        : 'bg-white border-[#E2E8F0] text-[#64748B] hover:bg-[#F3F5F7]'
                    }`}
                  >
                    CUT
                  </button>

                  <button
                    type="button"
                    data-testid="layer-toggle-marks"
                    onClick={() => setShowMarksLayer((v) => !v)}
                    title="Bật/tắt lớp dấu Bon (Registration / Crop Marks)"
                    className={`h-7 px-2 rounded-md border text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      showMarksLayer
                        ? 'bg-sky-50 border-sky-300 text-sky-900'
                        : 'bg-white border-[#E2E8F0] text-[#64748B] hover:bg-[#F3F5F7]'
                    }`}
                  >
                    Bon
                  </button>

                  <button
                    onClick={() => setShowSafeArea((v) => !v)}
                    title="Hiển thị Vùng an toàn (Safe Zone)"
                    className={`h-7 px-2 rounded-md border text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      showSafeArea
                        ? 'bg-[#DDF5EC] border-[#087F5B]/30 text-[#064E3B]'
                        : 'bg-white border-[#E2E8F0] text-[#64748B] hover:bg-[#F3F5F7]'
                    }`}
                  >
                    Safe
                  </button>

                  {mode === 'sticker' && stickerDuplexMirror && (
                    <div
                      data-testid="duplex-preview-mode-strip"
                      className="flex items-center bg-sky-50 border border-sky-200 rounded-md p-0.5 text-[10.5px] font-semibold shrink-0"
                    >
                      {[
                        { id: 'front', label: 'Mặt trước' },
                        { id: 'back', label: 'Mặt sau' },
                        { id: 'duplex_overlay', label: 'Chồng hai mặt' },
                        { id: 'cut_only', label: 'Đường bế' },
                      ].map((dm) => (
                        <button
                          key={dm.id}
                          type="button"
                          onClick={() => setDuplexPreviewMode(dm.id)}
                          className={`px-2 py-0.5 rounded whitespace-nowrap cursor-pointer transition-colors ${
                            duplexPreviewMode === dm.id
                              ? 'bg-sky-700 text-white'
                              : 'text-sky-900 hover:bg-sky-100'
                          }`}
                        >
                          {dm.label}
                        </button>
                      ))}
                    </div>
                  )}

                  {(isRecomputingPlan || v1PlanLoading) && (
                    <span
                      data-testid="plan-recomputing-pill"
                      className="px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-900 text-[10.5px] font-bold whitespace-nowrap animate-pulse"
                    >
                      Đang cập nhật bài bình...
                    </span>
                  )}

                  {mode === 'sticker' && (
                    <>
                      <span className="h-5 w-px bg-[#E2E8F0] mx-0.5 shrink-0" />
                      <div className="flex items-center bg-white border border-[#E2E8F0] rounded-md p-0.5 text-[11px] font-semibold shrink-0">
                        <button
                          onClick={() => {
                            setPairViewMode(PAIR_VIEW_MODES.SIDE_BY_SIDE);
                            setSplitStickerPreview(true);
                          }}
                          title="Hiển thị PRINT và CUT cạnh nhau đồng bộ (PrynX Pair View)"
                          className={`px-2 py-0.5 rounded whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                            pairViewMode === PAIR_VIEW_MODES.SIDE_BY_SIDE
                              ? 'bg-[#087F5B] text-white'
                              : 'text-[#475569] hover:bg-[#F3F5F7]'
                          }`}
                        >
                          IN | BẾ
                        </button>
                        <button
                          onClick={() => {
                            setPairViewMode(PAIR_VIEW_MODES.OVERLAY);
                            setSplitStickerPreview(false);
                          }}
                          title="Chồng lớp Artwork/CUT để kiểm tra độ lệch"
                          className={`px-2 py-0.5 rounded whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                            pairViewMode === PAIR_VIEW_MODES.OVERLAY
                              ? 'bg-[#DC4545] text-white'
                              : 'text-[#475569] hover:bg-[#F3F5F7]'
                          }`}
                        >
                          Chồng lớp
                        </button>
                        <button
                          onClick={() => {
                            setPairViewMode(PAIR_VIEW_MODES.SINGLE);
                            setSplitStickerPreview(false);
                          }}
                          title="Chỉ xem bài in (ẩn khung bế tách riêng)"
                          className={`px-2 py-0.5 rounded whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                            pairViewMode === PAIR_VIEW_MODES.SINGLE
                              ? 'bg-[#17212F] text-white'
                              : 'text-[#475569] hover:bg-[#F3F5F7]'
                          }`}
                        >
                          Chỉ xem bài in
                        </button>
                      </div>
                      {pairViewMode === PAIR_VIEW_MODES.OVERLAY && (
                        <div className="flex items-center gap-1.5 bg-white border border-rose-200 rounded-md px-2 py-0.5 text-[10px] whitespace-nowrap shrink-0">
                          <span className="text-slate-500 font-semibold whitespace-nowrap">Mờ IN:</span>
                          <input
                            type="range"
                            min="0.15"
                            max="1"
                            step="0.05"
                            value={overlayArtworkOpacity}
                            onChange={(e) => setOverlayArtworkOpacity(parseFloat(e.target.value))}
                            className="w-12 accent-[#DC4545]"
                          />
                          <select
                            value={overlayCutColor}
                            onChange={(e) => setOverlayCutColor(e.target.value)}
                            title="Màu nét CUT tương phản"
                            className="bg-slate-50 border border-slate-200 rounded px-1 py-0.5 text-[10px] font-semibold"
                          >
                            <option value="#e11d48">Đỏ Magenta</option>
                            <option value="#22c55e">Xanh Neon</option>
                            <option value="#eab308">Vàng</option>
                            <option value="#06b6d4">Cyan</option>
                          </select>
                          <label className="flex items-center gap-1 text-slate-600 whitespace-nowrap cursor-pointer">
                            <input
                              type="checkbox"
                              checked={overlayShowBleed}
                              onChange={(e) => setOverlayShowBleed(e.target.checked)}
                              className="accent-[#06b6d4]"
                            />
                            Bleed
                          </label>
                        </div>
                      )}
                    </>
                  )}

                  {mode === 'booklet' && (
                    <button
                      onClick={() => setShowBook3D(true)}
                      disabled={pdfPages.length === 0}
                      title="Xem cuốn sách thành phẩm dạng 3D, lật từng trang"
                      className="h-7 px-2.5 rounded-md bg-[#087F5B] hover:bg-[#064E3B] text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <PkIcon name="cube" className="w-3.5 h-3.5" />
                      <span>Xem Sách 3D</span>
                    </button>
                  )}
                </div>

                {/* Right: Live Imposition / Document Summary Metrics */}
                <div className="flex items-center gap-1.5 text-[11px] font-mono whitespace-nowrap shrink-0">
                  {activeStudio === 'viewer' ? (
                    <span className="px-2 py-0.5 rounded bg-white border border-[#E2E8F0] text-[#475569] font-sans font-medium whitespace-nowrap">
                      Chế độ Xem tài liệu gốc
                    </span>
                  ) : waitingForStickerLayout ? (
                    <span className="rounded bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-800">
                      Chờ chọn cách bình
                    </span>
                  ) : (
                    <>
                      <span className="px-2 py-0.5 rounded bg-[#DDF5EC] text-[#064E3B] font-bold whitespace-nowrap">
                        {isV1StickerActive ? (plan.sheets[currentSheetIndex]?.placements?.length ?? plan.summary.itemsPerSheet) : plan.summary.itemsPerSheet} con/tờ
                        {plan.summary.secondaryCount > 0 && ` (${plan.summary.primaryCount}+${plan.summary.secondaryCount})`}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-white border border-[#E2E8F0] text-[#17212F] font-semibold whitespace-nowrap">
                        {plan.sheetDim.width}×{plan.sheetDim.height}mm · {plan.summary.utilizationPct}%
                      </span>
                      {plan.summary.ratioSheetsNeeded > 0 && (
                        <span className="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 font-bold whitespace-nowrap">
                          In {plan.summary.ratioSheetsNeeded} tờ
                        </span>
                      )}
                      {mode === 'sticker' && (() => {
                        const issues = stickerPreflight?.issues || [];
                        const errCount = issues.filter((i) => i.severity === 'error').length;
                        const warnCount = issues.filter((i) => i.severity === 'warning').length;
                        const infoCount = issues.filter((i) => i.severity === 'info').length;
                        const isBlocked = Boolean(stickerPreflight?.blocking || errCount > 0);
                        return (
                          <span
                            role="status"
                            data-testid="imposition-sync-status"
                            className={`px-2 py-0.5 rounded font-sans text-[10px] font-semibold whitespace-nowrap border ${
                              isRecomputingPlan || v1PlanLoading
                                ? 'bg-sky-50 border-sky-200 text-sky-800'
                                : isBlocked
                                  ? 'bg-rose-50 border-rose-200 text-rose-800'
                                  : warnCount > 0
                                    ? 'bg-amber-50 border-amber-200 text-amber-900'
                                    : infoCount > 0
                                      ? 'bg-sky-50 border-sky-200 text-sky-800'
                                      : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            }`}
                          >
                            {isRecomputingPlan || v1PlanLoading
                              ? 'Đang tính lại…'
                              : isBlocked
                                ? 'Không thể xuất'
                                : warnCount > 0
                                  ? `Cần kiểm tra (${warnCount})`
                                  : infoCount > 0
                                    ? `Lưu ý (${infoCount}) · khe ${Math.min(gutterX, gutterY).toLocaleString('vi-VN', { maximumFractionDigits: 2 })} mm`
                                    : `Sẵn sàng · khe ${Math.min(gutterX, gutterY).toLocaleString('vi-VN', { maximumFractionDigits: 2 })} mm`}
                          </span>
                        );
                      })()}
                    </>
                  )}
                  {isFocusMode && (
                    <button
                      type="button"
                      onClick={toggleFocusMode}
                      title="Thoát chế độ toàn màn hình và khôi phục bảng điều khiển (Esc)"
                      className="h-7 px-2.5 rounded-md bg-[#0F172A] hover:bg-[#1E293B] text-white font-sans text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer shadow-xs transition-colors"
                    >
                      <PkIcon name="close" className="w-3 h-3" />
                      <span>Thoát toàn màn hình (Esc)</span>
                    </button>
                  )}
                  {!isFocusMode && !showSettingsPanel && activeStudio !== 'viewer' && (
                    <button
                      type="button"
                      onClick={() => setShowSettingsPanel(true)}
                      title="Mở lại bảng thông số"
                      className="h-7 px-2.5 rounded-md bg-white hover:bg-[#DDF5EC] border border-[#087F5B]/40 text-[#064E3B] font-sans text-[11px] font-semibold flex items-center gap-1 cursor-pointer shadow-2xs transition-colors"
                    >
                      <PkIcon name="chevronsLeft" className="w-3.5 h-3.5 text-[#087F5B]" />
                      <span>Thông số</span>
                    </button>
                  )}
                </div>
              </div>

              {error && (() => {
                const humanizedTopErr = humanizePrintKitMessage(error, {
                  gutterMm: Math.min(gutterX, gutterY),
                  bleedMm,
                  jobs: v1PlanState?.jobs,
                });
                return (
                  <div className="px-3 py-2 bg-rose-50 border-b border-rose-200 text-rose-900 text-xs shrink-0 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-[#DC4545]">{humanizedTopErr.title}</div>
                      {humanizedTopErr.detail && (
                        <div className="text-[11px] text-rose-800/90 mt-0.5">{humanizedTopErr.detail}</div>
                      )}
                    </div>
                    {Array.isArray(humanizedTopErr.actions) && humanizedTopErr.actions.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {humanizedTopErr.actions.map((act) => (
                          <button
                            key={act.id}
                            type="button"
                            onClick={() => handlePrintKitAutoFix(act)}
                            className="px-2.5 py-1 rounded-md bg-[#087F5B] hover:bg-[#064E3B] text-white text-[11px] font-semibold cursor-pointer shadow-2xs transition-colors"
                          >
                            {act.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}
              {success && (
                <div className="px-3 py-1.5 bg-[#DDF5EC] border-b border-[#087F5B]/20 text-[#064E3B] text-xs font-semibold shrink-0">
                  Đã xuất file PDF vector chuẩn CMYK (giữ nguyên Bleed &amp; Smart Clipping).
                </div>
              )}

              <div
                className="flex-1 min-h-0 min-w-0 w-full relative overflow-hidden"
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingOver(true);
                }}
                onDragLeave={() => setIsDraggingOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDraggingOver(false);
                  if (e.dataTransfer?.files?.length) {
                    handleAddFiles(e.dataTransfer.files);
                  }
                }}
              >
                {sourceFiles.length === 0 && !isV1StickerActive && (
                  activeStudio === 'viewer' ? (
                    <div className="absolute inset-0 z-10 overflow-y-auto bg-[#F3F5F7]">
                      <QuickStartEmptyState
                        onPickTask={(taskId) => {
                          setActiveStudio(taskId);
                          setShowSettingsPanel(taskId !== 'viewer');
                          setCurrentSheetIndex(0);
                        }}
                        onFilesSelected={(files) => {
                          if (files?.length) {
                            handleAddFiles(files);
                          }
                        }}
                      />
                    </div>
                  ) : (
                    <div className="absolute inset-0 z-10 flex items-center justify-center p-6 bg-[#52565E]">
                      <label
                        className={`cursor-pointer bg-white rounded-xl border-2 border-dashed p-9 max-w-[420px] w-full flex flex-col items-center gap-3 text-center shadow-2xl transition-all ${
                          isDraggingOver
                            ? 'border-[#087F5B] bg-[#DDF5EC]/30 scale-[1.01]'
                            : 'border-[#CBD5E1] hover:border-[#087F5B]'
                        }`}
                      >
                        <div className="w-14 h-14 rounded-xl bg-[#DDF5EC] text-[#087F5B] flex items-center justify-center">
                          <PkIcon name="file" className="w-7 h-7" />
                        </div>
                        <div className="flex flex-col gap-1">
                          <h2 className="text-[17px] font-bold text-[#17212F]">Bắt đầu dự án in ấn</h2>
                          <p className="text-xs text-[#64748B] leading-relaxed">
                            Kéo thả file PDF, PNG hoặc JPG vào đây. Ảnh PNG/JPG tự mở bước nhận diện tem + bù xén 2 mm; PDF giữ nguyên vector &amp; CutContour.
                          </p>
                        </div>
                        <span className="mt-1 px-5 py-2.5 rounded-lg bg-[#087F5B] hover:bg-[#064E3B] text-white text-xs font-semibold flex items-center gap-2 shadow-xs transition-colors">
                          <PkIcon name="folder" className="w-4 h-4" />
                          Mở file PDF / PNG / JPG
                        </span>
                        <span className="text-[11px] text-[#94A3B8]">Hỗ trợ PDF vector, CMYK, CutContour &amp; ảnh PNG/JPG tách tem tự động</span>
                        <input
                          type="file"
                          accept=".pdf,application/pdf,.png,.jpg,.jpeg,image/png,image/jpeg"
                          multiple
                          className="hidden"
                          onChange={(e) => {
                            if (e.target.files?.length) {
                              handleAddFiles(e.target.files);
                              e.target.value = '';
                            }
                          }}
                        />
                      </label>
                    </div>
                  )
                )}
                {waitingForStickerLayout ? (
                  <StickerSampleIntake
                    pages={v1SelectedPages}
                    artworkBytes={v1StickerPayload.cleanArtworkBytes}
                    pdf={v1StickerPayload.samplePdf}
                    onDownload={handleDownloadSamplePdf}
                    onChoose={handleChooseStickerLayout}
                  />
                ) : <PdfCanvasPreview
                  sourceFiles={sourceFiles}
                  plan={canvasPreviewPlan}
                  margins={
                    isV1StickerActive && v1PlanState?.effectiveMarginsMm
                      ? v1PlanState.effectiveMarginsMm
                      : { top: marginTop, bottom: marginBottom, left: marginLeft, right: marginRight }
                  }
                  bleedMm={bleedMm}
                  showArtworkLayer={showArtworkLayer}
                  showBleedOverlay={showBleedOverlay}
                  showCutLayer={showCutLayer}
                  showMarksLayer={showMarksLayer}
                  showSafeArea={showSafeArea}
                  showRulers={showRulers}
                  previewMirrorBleed={mode === 'grid' && previewMirrorBleed && pdfBleedAssessment.hasConfirmedTrim}
                  mirrorBleedMm={mirrorBleedMm}
                  focusRectMm={focusRectMm?.sheetIndex === currentSheetIndex ? focusRectMm : null}
                  duplexPreviewMode={mode === 'sticker' && stickerDuplexMirror ? duplexPreviewMode : 'front'}
                  duplexBackDescriptor={mode === 'sticker' && stickerDuplexMirror ? duplexBackDescriptor : null}
                  duplexBackArtwork={mode === 'sticker' && stickerDuplexMirror ? stickerBackSource?.previewCanvas || null : null}
                  knifeRole={mode === 'sticker' ? stickerKnifeRole : 'kiss_cut'}
                  toolpathPreset={toolpathPreset}
                  onToolpathPresetChange={setToolpathPreset}
                  onFileParseError={(fileName, msg) => {
                    setIntakeErrors((prev) => [
                      ...prev.filter((e) => e.name !== fileName),
                      { id: `parse-${Date.now()}`, name: fileName, message: msg },
                    ]);
                  }}
                  safeInsetMm={safeInsetMm}
                  splitStickerPreview={mode === 'sticker' && (splitStickerPreview || pairViewMode === PAIR_VIEW_MODES.SIDE_BY_SIDE)}
                  pairViewMode={mode === 'sticker' ? pairViewMode : PAIR_VIEW_MODES.SINGLE}
                  overlayArtworkOpacity={overlayArtworkOpacity}
                  overlayCutColor={overlayCutColor}
                  overlayCutStrokePx={overlayCutStrokePx}
                  overlayShowBleed={overlayShowBleed}
                  parityCheck={isV1StickerActive ? v1ParityCheck : null}
                  requireSpotCutContour={requireSpotCutContour}
                  autoCropInk={autoCropInk}
                  inspectedPageIndex={
                    activeStudio === 'viewer' ? (inspectedPageIndex !== null ? inspectedPageIndex : 0) : inspectedPageIndex
                  }
                  onExitInspectPage={() => {
                    if (activeStudio === 'viewer') {
                      setActiveStudio('namecard');
                      setShowSettingsPanel(true);
                    }
                    setInspectedPageIndex(null);
                  }}
                  currentSheetIndex={currentSheetIndex}
                  setCurrentSheetIndex={setCurrentSheetIndex}
                  onPagesSynced={handlePagesSynced}
                  zoom={zoom}
                  onZoomChange={setZoom}
                  v1ArtworkInfo={
                    isV1StickerActive && v1StickerPayload?.cleanArtworkCanvas
                      ? {
                          img: v1StickerPayload.cleanArtworkCanvas,
                          mediaWmm: v1StickerPayload.sourceSizeMm.w,
                          mediaHmm: v1StickerPayload.sourceSizeMm.h,
                        }
                      : null
                  }
                  v1ArtworkPages={
                    isV1StickerActive && Array.isArray(effectiveV1StickerPayload?.pages)
                      ? effectiveV1StickerPayload.pages.map((pg) => ({
                          img: pg.cleanArtworkCanvas,
                          mediaWmm: pg.sourceSizeMm.w,
                          mediaHmm: pg.sourceSizeMm.h,
                        }))
                      : null
                  }
                  parametricMarkLayout={mode === 'sticker' ? parametricMarkLayout : null}
                  showSafeZoneOverlay={mode === 'sticker' && showSafeZoneOverlay}
                />}
                <OptimizationProgressCard
                  visible={exporting || rasterExporting}
                  floating={true}
                  title={
                    rasterExporting
                      ? 'Đang render ảnh độ phân giải cao...'
                      : exportingRole === 'ai_cut_only' || exportingRole === 'ai'
                        ? 'Đang xuất File BẾ (.AI) chuẩn vector...'
                        : exportingRole === 'sop_pair'
                          ? 'Đang xuất cặp File IN (.PDF) + File BẾ (.AI)...'
                          : exportingRole === 'cut'
                            ? 'Đang xuất File BẾ (.PDF)...'
                            : 'Đang xuất File IN (.PDF) chuẩn sản xuất...'
                  }
                  subtitle={
                    rasterExporting
                      ? `Đang kết xuất tờ in ${rasterFormat.toUpperCase()} ở độ phân giải ${rasterDpi} DPI — vui lòng chờ giây lát.`
                      : exportingRole === 'ai_cut_only' || exportingRole === 'ai'
                        ? 'Hệ thống đang đóng gói đường bế Spot CutContour và boong định vị.'
                        : exportingRole === 'sop_pair'
                          ? 'Hệ thống đang đóng gói đồng bộ File IN chuẩn CMYK và File BẾ vector.'
                          : 'Hệ thống đang đóng gói dữ liệu vector CMYK, tràn nền và boong định vị.'
                  }
                  percent={exportProgressPct || (rasterExporting ? 68 : 60)}
                />
                <OptimizationProgressCard
                  visible={Boolean(isV1StickerActive && v1PlanLoading && !exporting && !rasterExporting)}
                  floating={true}
                  title={
                    stickerLayout === 'nesting'
                      ? 'Đang lồng khớp hình thật (Web Worker)...'
                      : stickerLayout === 'honeycomb'
                      ? 'Đang xếp Tổ Ong theo đường cong thật...'
                      : 'Đang tối ưu bố cục dàn trang...'
                  }
                  subtitle="Đang tính toán xếp tem trên luồng nền 60fps — bấm Hủy để chuyển về lưới tức thì."
                  percent={v1PlanProgressPct || 35}
                  onCancel={handleCancelV1Compute}
                />
              </div>
              {showBook3D && mode === 'booklet' && (
                <React.Suspense fallback={<StudioSuspenseFallback />}>
                  <Book3DViewer
                    pages={pdfPages}
                    bleedMm={bleedMm}
                    binding={bookletBinding}
                    bookletStyle={bookletStyle}
                    onClose={() => setShowBook3D(false)}
                  />
                </React.Suspense>
              )}
            </main>

            {/* 4A. ACTIVE TOOL SETTINGS DRAWER (Penpot-refined, CSS-hidden on collapse/Focus to preserve scroll & state) */}
            {activeStudio !== 'viewer' && !waitingForStickerLayout && (
              <aside
                className={`${
                  !showSettingsPanel || isFocusMode
                    ? 'hidden'
                    : 'w-[288px] xl:w-[320px] flex'
                } pk-panel-transition bg-white border-l border-[#E2E8F0] flex-col h-full shrink-0 overflow-hidden`}
              >
                {/* Sticky Penpot Inspector Header */}
                <div className="px-3.5 py-2.5 bg-[#F8FAFC] border-b border-[#E2E8F0] flex items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-6 h-6 rounded-md bg-[#DDF5EC] text-[#087F5B] flex items-center justify-center shrink-0">
                      <PkIcon
                        name={mode === 'sticker' ? 'sticker' : mode === 'booklet' ? 'book' : 'grid'}
                        className="w-3.5 h-3.5"
                      />
                    </span>
                    <div className="min-w-0">
                      <div className="text-[11.5px] font-extrabold text-[#17212F] tracking-wide uppercase truncate">
                        {mode === 'sticker' ? 'BÌNH TEM BẾ' : mode === 'booklet' ? 'BÌNH SÁCH & TẠP CHÍ' : 'BÌNH CẮT XÉN'}
                      </div>
                      <div className="text-[10px] text-[#64748B] truncate">
                        {mode === 'sticker'
                          ? 'Tem nhãn · Boong · CutContour'
                          : mode === 'booklet'
                          ? 'Đảo trang đóng ghim / keo gáy'
                          : 'Namecard · Tờ rơi · Voucher'}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => setShowSettingsPanel(false)}
                      title="Thu gọn bảng thông số (»)"
                      className="w-7 h-7 rounded-md bg-white hover:bg-[#DDF5EC] border border-[#E2E8F0] hover:border-[#087F5B]/40 text-[#64748B] hover:text-[#087F5B] flex items-center justify-center cursor-pointer transition-colors"
                    >
                      <PkIcon name="chevronsRight" className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowSettingsPanel(false);
                        setActiveStudio('viewer');
                      }}
                      title="Đóng công cụ này để quay về Xem trang PDF gốc"
                      className="w-7 h-7 rounded-md hover:bg-[#F1F5F9] text-[#64748B] hover:text-[#17212F] flex items-center justify-center cursor-pointer transition-colors"
                    >
                      <PkIcon name="close" className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* UX-2 Progressive Disclosure Inspector Tabs: [ Cơ bản | Nâng cao ] */}
                {(() => {
                  const advancedBadgeCount =
                    mode === 'grid'
                      ? [
                          cutRepeatEachPage > 1,
                          cutSlipSheetEvery > 0,
                          cutChunkMaxPages > 0,
                          Boolean(cutWorkshopSlug && cutWorkshopSlug.trim()),
                          markStyle !== 'western',
                        ].filter(Boolean).length
                      : mode === 'sticker'
                        ? [
                            effectiveSingleCut1Dao,
                            stickerDuplexMirror,
                            markColorMode !== MARK_COLOR_MODES.STANDARD_K100,
                            Boolean(customSlugText && customSlugText.trim()),
                            showPaperGuides,
                          ].filter(Boolean).length
                        : [markStyle !== 'western', !registrationMarks].filter(Boolean).length;
                  return (
                    <div
                      data-testid="inspector-mode-tabs"
                      role="tablist"
                      aria-label="Mức độ hiển thị thông số"
                      className="px-3.5 py-2 bg-white border-b border-[#E2E8F0] shrink-0"
                    >
                      <div className="grid grid-cols-2 p-0.5 rounded-lg bg-[#F1F5F9] border border-[#E2E8F0]">
                        <button
                          type="button"
                          role="tab"
                          aria-selected={inspectorTab === 'basic'}
                          onClick={() => setInspectorTab('basic')}
                          className={`py-1.5 rounded-md text-[11px] font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                            inspectorTab === 'basic'
                              ? 'bg-white text-[#087F5B] shadow-2xs ring-1 ring-[#087F5B]/15'
                              : 'text-[#64748B] hover:text-[#17212F]'
                          }`}
                        >
                          <span>Cơ bản</span>
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={inspectorTab === 'advanced'}
                          onClick={() => setInspectorTab('advanced')}
                          className={`py-1.5 rounded-md text-[11px] font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                            inspectorTab === 'advanced'
                              ? 'bg-white text-[#087F5B] shadow-2xs ring-1 ring-[#087F5B]/15'
                              : 'text-[#64748B] hover:text-[#17212F]'
                          }`}
                        >
                          <span>Nâng cao</span>
                          {advancedBadgeCount > 0 && (
                            <span
                              className={`px-1.5 py-0.2 rounded-full text-[9.5px] font-mono font-extrabold leading-tight ${
                                inspectorTab === 'advanced'
                                  ? 'bg-[#087F5B] text-white'
                                  : 'bg-[#DDF5EC] text-[#064E3B]'
                              }`}
                            >
                              {advancedBadgeCount}
                            </span>
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })()}

                {/* Scrollable Settings Body */}
                <div ref={inspectorScrollRef} className="flex-1 overflow-y-auto p-3.5 flex flex-col gap-3">
            {inspectorTab === 'advanced' && (
              <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-[10.5px]">
                <span className="font-semibold text-[#475569] truncate">
                  {mode === 'sticker'
                    ? 'Boong, Cắt 1 dao, 2 mặt & Xuất ảnh'
                    : mode === 'booklet'
                      ? 'Dấu xén, Báo cáo & Xuất ảnh'
                      : 'Sổ liên, Mẹc bìa, Slug & Dấu xén'}
                </span>
                <button
                  type="button"
                  onClick={() => setInspectorTab('basic')}
                  className="text-[#087F5B] hover:text-[#064E3B] font-bold whitespace-nowrap shrink-0 cursor-pointer"
                >
                  ← Cơ bản
                </button>
              </div>
            )}

            {inspectorTab === 'basic' && (
              <>
            {/* Multi-File Upload & Gang-Run Item List */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800">1. File nguồn</span>
                {pdfPages.length > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-[#E6F4EF] text-[#087F5B] text-[10px] font-mono font-bold">
                    {pdfPages.length} trang
                  </span>
                )}
              </div>

              <div className="relative border border-dashed border-slate-300 hover:border-[#087F5B] rounded-xl p-3 flex flex-col items-center justify-center cursor-pointer bg-[#FAFBF9] transition-colors">
                <input
                  type="file"
                  accept=".pdf,application/pdf,.png,.jpg,.jpeg,image/png,image/jpeg"
                  multiple
                  onChange={(e) => {
                    handleAddFiles(e.target.files);
                    e.target.value = '';
                  }}
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                />
                <span className="text-xs font-semibold text-slate-700 text-center">
                  {sourceFiles.length > 0
                    ? `➕ Thêm PDF / PNG / JPG (${sourceFiles.length} file · ${pdfPages.length} trang)`
                    : '📄 Kéo thả hoặc chọn PDF / PNG / JPG'}
                </span>
                {firstPage && (
                  <span className="text-[11px] text-slate-500 font-mono mt-0.5">
                    Gốc: {firstPage.mediaWmm.toFixed(1)}×{firstPage.mediaHmm.toFixed(1)} → TP: {plan.summary.trimW}×{plan.summary.trimH}mm
                  </span>
                )}
              </div>

              {intakeErrors.length > 0 && (
                <div
                  data-testid="intake-errors-box"
                  className="rounded-lg border border-rose-300 bg-rose-50 p-2 flex flex-col gap-1 text-[10.5px] text-rose-900"
                >
                  {intakeErrors.map((errItem) => (
                    <div key={errItem.id} className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <strong className="break-all">{errItem.name}:</strong> {errItem.message}
                      </div>
                      <button
                        type="button"
                        onClick={() => setIntakeErrors((prev) => prev.filter((x) => x.id !== errItem.id))}
                        className="text-rose-500 hover:text-rose-800 font-bold shrink-0 cursor-pointer"
                        title="Đóng lỗi"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Kiểm tra nguồn thông minh: PDF 2 trang, CutContour hoặc PDF chưa rõ mục đích */}
              {pdfPages.length > 0 && !isV1StickerActive && (() => {
                const missingBleedPages = pdfPages
                  .filter((p) => !p.hasExplicitTrimBox && !p.hasCutContour)
                  .map((p) => p.pageNum);
                const bleedNotice = formatBleedMetadataNotice({
                  missingPageNums: missingBleedPages,
                  missingCount: pdfBleedAssessment.missingBleedCount,
                  totalPages: pdfPages.length,
                });
                const twoPageInfo =
                  pdfPages.length === 2
                    ? describeTwoPagePdfChoice({
                        gangItems,
                        totalSheets: plan?.totalSheets || 0,
                        itemsPerSheet: plan?.stats?.pagesPerSheet || 0,
                        duplexMode,
                      })
                    : null;
                return (
                <div
                  data-testid="source-inspection-card"
                  className="rounded-lg border border-slate-200 bg-white p-2 flex flex-col gap-1.5 text-[10.5px]"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="font-bold text-slate-700">Trạng thái nguồn</span>
                    <span
                      className={`px-1.5 py-0.5 rounded font-bold text-[9.5px] ${
                        pdfPages.some((p) => p.hasCutContour)
                          ? 'bg-emerald-100 text-emerald-800'
                          : bleedNotice.hasNotice
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {pdfPages.some((p) => p.hasCutContour)
                        ? 'Có CutContour vector'
                        : bleedNotice.hasNotice
                          ? bleedNotice.badge
                          : 'PDF chuẩn sẵn sàng'}
                    </span>
                  </div>

                  {!pdfPages.some((p) => p.hasCutContour) && bleedNotice.hasNotice && (
                    <div className="text-[10px] leading-snug text-amber-900 bg-amber-50/90 border border-amber-200 rounded px-2 py-1">
                      {bleedNotice.message}
                    </div>
                  )}

                  {pdfPages.length === 2 && (
                    <div className="flex flex-col gap-1 pt-1 border-t border-slate-100">
                      <span className="text-[10px] text-slate-500 font-semibold">PDF 2 trang — chọn cách hiểu:</span>
                      <div className="grid grid-cols-2 gap-1">
                        <button
                          type="button"
                          data-testid="pdf-2page-separate-btn"
                          onClick={() => {
                            if (gangItems.length === 1 && gangItems[0].backIndex !== null) {
                              splitItem(0);
                            }
                            setDuplexMode('simplex');
                          }}
                          className={`px-2 py-1 rounded border text-[10px] font-bold cursor-pointer ${
                            gangItems.length === 2
                              ? 'bg-[#087F5B] text-white border-[#087F5B]'
                              : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-[#DDF5EC]'
                          }`}
                        >
                          Hai mẫu riêng
                        </button>
                        <button
                          type="button"
                          data-testid="pdf-2page-duplex-btn"
                          onClick={() => {
                            if (gangItems.length === 2 && gangItems[0].backIndex === null) {
                              mergeWithNextItem(0);
                            }
                            if (mode === 'grid' && duplexMode === 'simplex') {
                              setDuplexMode('workAndTurn');
                            }
                          }}
                          className={`px-2 py-1 rounded border text-[10px] font-bold cursor-pointer ${
                            gangItems.length === 1 && gangItems[0]?.backIndex !== null
                              ? 'bg-[#087F5B] text-white border-[#087F5B]'
                              : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-[#DDF5EC]'
                          }`}
                        >
                          Ghép mặt trước/sau
                        </button>
                      </div>
                      {twoPageInfo && (
                        <div className="text-[10px] leading-snug text-slate-600 bg-slate-50 border border-slate-200/80 rounded px-2 py-1">
                          <div className="font-semibold text-slate-800">{twoPageInfo.headline}</div>
                          <div className="mt-0.5">{twoPageInfo.detail}</div>
                        </div>
                      )}
                    </div>
                  )}

                  {pdfPages.some((p) => p.hasCutContour) ? (
                    <button
                      type="button"
                      onClick={() => {
                        setActiveStudio('bleed');
                        setShowSettingsPanel(true);
                      }}
                      className="w-full px-2 py-1 rounded-md bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-emerald-900 font-bold text-[10px] cursor-pointer text-left"
                    >
                      ✓ Giữ đường bế vector gốc → Mở Duyệt đường bế
                    </button>
                  ) : (
                    <div className="grid grid-cols-2 gap-1 pt-1 border-t border-slate-100">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveStudio('namecard');
                          setShowSettingsPanel(true);
                        }}
                        className={`px-2 py-1 rounded border text-[10px] font-bold cursor-pointer ${
                          mode === 'grid'
                            ? 'bg-[#DDF5EC] text-[#064E3B] border-[#087F5B]/40'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        Bình Cắt Xén
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveStudio('bleed');
                          setShowSettingsPanel(true);
                        }}
                        className="px-2 py-1 rounded border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 text-[10px] font-bold cursor-pointer"
                      >
                        Tạo đường bế tem
                      </button>
                    </div>
                  )}
                </div>
                );
              })()}

              {pdfPages.length > 0 && (
                <div className="flex flex-col gap-1.5 bg-slate-50 border border-slate-200 rounded-xl p-2">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={pageRangeExpr}
                      onChange={(e) => setPageRangeExpr(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') applyPageRangeFilter();
                      }}
                      placeholder="Lọc trang: VD 3-15, odd, 3*"
                      className="flex-1 min-w-0 bg-white border border-slate-300 rounded-lg px-2 py-1 text-[11px] font-mono text-slate-800 focus:outline-none focus:border-[#087F5B]"
                    />
                    <button
                      onClick={() => applyPageRangeFilter()}
                      className="px-2.5 py-1 rounded-lg bg-[#087F5B] hover:bg-[#115e48] text-white text-[11px] font-bold cursor-pointer shrink-0"
                    >
                      Lọc
                    </button>
                    {gangItems.length !== pdfPages.length && (
                      <button
                        onClick={resetAllGangPages}
                        title="Lấy lại toàn bộ trang"
                        className="px-2 py-1 rounded-lg bg-slate-200 hover:bg-slate-300 text-slate-700 text-[10px] font-semibold cursor-pointer shrink-0"
                      >
                        Tất cả
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-slate-200/70">
                    <label className="flex items-center gap-1.5 text-[11px] font-semibold text-[#087F5B] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoCropInk}
                        onChange={(e) => setAutoCropInk(e.target.checked)}
                        className="accent-[#087F5B]"
                      />
                      ✂️ Tự cắt sát vùng mực (Auto-Crop)
                    </label>
                    {pdfPages.length > 1 && (
                      <button
                        onClick={removeSmallMarkPages}
                        title="Loại bỏ các trang rác / dấu bon góc nhỏ hơn 25mm"
                        className="px-2 py-0.5 rounded bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 text-[10px] font-semibold cursor-pointer"
                      >
                        🧹 Bỏ bon góc (&lt;25mm)
                      </button>
                    )}
                  </div>
                </div>
              )}

              {gangItems.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span className="font-semibold">Danh sách mẫu ({gangItems.length}):</span>
                    <button onClick={clearAllFiles} className="text-rose-600 hover:underline font-semibold cursor-pointer">
                      Xóa hết
                    </button>
                  </div>
                  <div className="flex flex-col gap-1.5 max-h-44 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50/60 p-1.5">
                  {gangItems.map((item, idx) => {
                    const pgMeta = pdfPages[item.frontIndex];
                    const itemW = pgMeta
                      ? autoCropInk && pgMeta.inkBox
                        ? pgMeta.inkBox.trimWmm
                        : pgMeta.hasExplicitTrimBox
                        ? pgMeta.trimWmm
                        : pgMeta.mediaWmm
                      : 0;
                    const itemH = pgMeta
                      ? autoCropInk && pgMeta.inkBox
                        ? pgMeta.inkBox.trimHmm
                        : pgMeta.hasExplicitTrimBox
                        ? pgMeta.trimHmm
                        : pgMeta.mediaHmm
                      : 0;
                    return (
                    <div
                      key={item.id}
                      className="shrink-0 flex items-center justify-between gap-1.5 bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-[11px]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-semibold text-slate-800" title={item.name}>
                          {idx + 1}. {item.name}
                        </div>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <span
                            className={`px-1.5 rounded text-[10px] font-bold ${
                              item.backIndex !== null
                                ? 'bg-[#E6F4EF] text-[#087F5B]'
                                : 'bg-slate-200/70 text-slate-600'
                            }`}
                          >
                            {item.backIndex !== null ? '2 Mặt' : '1 Mặt'}
                          </span>
                          {itemW > 0 && (
                            <span className="text-[10px] font-mono text-slate-500">
                              {itemW.toFixed(1)}×{itemH.toFixed(1)}mm
                            </span>
                          )}
                          {item.backIndex === null && idx < gangItems.length - 1 && gangItems[idx + 1].backIndex === null && (
                            <button
                              onClick={() => mergeWithNextItem(idx)}
                              className="text-[10px] text-amber-600 font-semibold hover:underline cursor-pointer"
                            >
                              Ghép 2 mặt ↓
                            </button>
                          )}
                          {item.backIndex !== null && (
                            <button
                              onClick={() => splitItem(idx)}
                              className="text-[10px] text-sky-600 font-semibold hover:underline cursor-pointer"
                            >
                              Tách
                            </button>
                          )}
                        </div>
                      </div>
                      {collation === 'ratioStack' && (
                        <input
                          type="number"
                          min="1"
                          value={item.quantity}
                          onChange={(e) => updateItemQuantity(idx, e.target.value)}
                          className="w-14 bg-white border border-slate-300 rounded px-1.5 py-0.5 text-[11px] font-mono text-right text-[#087F5B] font-bold"
                        />
                      )}
                      <button
                        onClick={() => removeGangItem(idx)}
                        className="text-slate-400 hover:text-rose-600 px-1 cursor-pointer"
                      >
                        ✕
                      </button>
                    </div>
                  );
                  })}
                  </div>
                </div>
              )}
            </div>

            {/* Paper & Margins */}
            <div className="flex flex-col gap-2.5 pt-2 border-t border-slate-100">
              <span className="text-xs font-bold text-slate-800">2. Khổ giấy &amp; Lề (mm)</span>
              <div className="grid grid-cols-3 gap-2">
                <select
                  value={paperSizeKey}
                  onChange={(e) => {
                    const nextKey = e.target.value;
                    setPaperSizeKey(nextKey);
                    if (sopMachineId === 'avitech_sop') {
                      const nextW =
                        nextKey === 'D320x330' || nextKey === 'D320x360'
                          ? 320
                          : PAPER_SIZES[nextKey]?.width || activeSheetW;
                      const nextH =
                        nextKey === 'D320x330'
                          ? 330
                          : nextKey === 'D320x360'
                            ? 360
                            : PAPER_SIZES[nextKey]?.height || activeSheetH;
                      setPontMarginMm(resolveAvitechMarkInsetMm(nextW, nextH));
                    }
                  }}
                  className="col-span-2 bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs text-slate-800"
                >
                  <option value="D320x330">320 × 330 mm (Decal 32×33 cm — Khuôn xưởng)</option>
                  <option value="D320x360">320 × 360 mm (Decal 32×36 cm)</option>
                  {Object.keys(PAPER_SIZES).map((k) => (
                    <option key={k} value={k}>
                      {PAPER_SIZES[k].name}
                    </option>
                  ))}
                </select>
                <select
                  value={orientation}
                  onChange={(e) => setOrientation(e.target.value)}
                  className="bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs text-slate-800"
                >
                  <option value="landscape">Ngang</option>
                  <option value="portrait">Đứng</option>
                </select>
              </div>

              {paperSizeKey === 'Custom' && (
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    value={customPaperWidth}
                    onChange={(e) => setCustomPaperWidth(e.target.value)}
                    placeholder="Rộng (mm)"
                    className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                  />
                  <input
                    type="number"
                    value={customPaperHeight}
                    onChange={(e) => setCustomPaperHeight(e.target.value)}
                    placeholder="Cao (mm)"
                    className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                  />
                </div>
              )}

              <div className="grid grid-cols-4 gap-1.5">
                {[
                  ['Trên', marginTop, setMarginTop],
                  ['Dưới', marginBottom, setMarginBottom],
                  ['Trái', marginLeft, setMarginLeft],
                  ['Phải', marginRight, setMarginRight],
                ].map(([label, val, setter]) => (
                  <div key={label} className="flex flex-col gap-0.5">
                    <label className="text-[10px] text-slate-500">{label}</label>
                    <input
                      type="number"
                      min="0"
                      max="200"
                      step="0.5"
                      value={val}
                      onChange={(e) => setter(Math.max(0, parseFloat(e.target.value) || 0))}
                      className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                    />
                  </div>
                ))}
              </div>

              <label className="flex items-center gap-2 text-[11px] text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={marginIncludesMarks}
                  onChange={(e) => setMarginIncludesMarks(e.target.checked)}
                  className="accent-[#087F5B]"
                />
                Lề bao gồm cả bon cắt
              </label>
              {isV1StickerActive && pontType !== 'none' && (
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600">
                  <label htmlFor="v1-basic-bon-inset">Lề đặt bon (mm)</label>
                  <input
                    key={pontMarginMm}
                    id="v1-basic-bon-inset"
                    type="number"
                    min={minStickerBonInsetMm}
                    max="40"
                    step="0.5"
                    defaultValue={pontMarginMm}
                    onBlur={(event) => {
                      const entered = event.currentTarget.valueAsNumber;
                      const inset = Number.isFinite(entered)
                        ? Math.min(40, Math.max(minStickerBonInsetMm, entered))
                        : pontMarginMm;
                      event.currentTarget.value = String(inset);
                      setPontMarginMm(inset);
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter') return;
                      event.preventDefault();
                      event.currentTarget.blur();
                    }}
                    className="w-20 rounded-lg border border-slate-200 bg-white px-2 py-1 font-mono text-xs"
                  />
                </div>
              )}
              {stickerMarginsConstrained && (
                <p className="text-[11px] text-slate-600" data-testid="v1-effective-margin-note">
                  Lề thực dùng (trên/dưới/trái/phải) {[
                    appliedStickerMargins.top, appliedStickerMargins.bottom, appliedStickerMargins.left, appliedStickerMargins.right,
                  ].map((value) => value.toLocaleString('vi-VN', { maximumFractionDigits: 2 })).join(' / ')} mm để chừa vùng đọc bon.
                </p>
              )}
            </div>
              </>
            )}

            {/* Mode Controls */}
            {mode === 'grid' ? (
              <div className={`flex flex-col gap-2.5 ${inspectorTab === 'basic' ? 'pt-2 border-t border-slate-100' : ''}`}>
                {inspectorTab === 'basic' && (
                  <>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-800">3. Chọn kiểu bình cắt xén</span>
                </div>

                {/* Dãy thẻ trực quan R2 / R4 / R8 / R16 / Namecard / Dutch Cut 2 mặt */}
                <QuickCutPresetCards
                  activeId={activeCutQuickCard}
                  onSelect={handleSelectCutQuickCard}
                />

                {/* Quick Namecard Presets */}
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    onClick={() => applyNamecardPreset('a3_dutch_90x54')}
                    className="px-2 py-1.5 rounded-lg bg-[#FAFBF9] hover:bg-[#E6F4EF] border border-slate-200 hover:border-[#087F5B] text-[10px] font-semibold text-slate-700 hover:text-[#087F5B] text-left cursor-pointer"
                  >
                    90×54 · A3 (Dutch Cut)
                  </button>
                  <button
                    onClick={() => applyNamecardPreset('sra3_90x54')}
                    className="px-2 py-1.5 rounded-lg bg-[#FAFBF9] hover:bg-[#E6F4EF] border border-slate-200 hover:border-[#087F5B] text-[10px] font-semibold text-slate-700 hover:text-[#087F5B] text-left cursor-pointer"
                  >
                    90×54 · SRA3 (In nhanh)
                  </button>
                  <button
                    onClick={() => applyNamecardPreset('d325_90x54')}
                    className="px-2 py-1.5 rounded-lg bg-[#FAFBF9] hover:bg-[#E6F4EF] border border-slate-200 hover:border-[#087F5B] text-[10px] font-semibold text-slate-700 hover:text-[#087F5B] text-left cursor-pointer"
                  >
                    90×54 · 325×430mm
                  </button>
                  <button
                    onClick={() => applyNamecardPreset('a3_grid_88x53')}
                    className="px-2 py-1.5 rounded-lg bg-[#FAFBF9] hover:bg-[#E6F4EF] border border-slate-200 hover:border-[#087F5B] text-[10px] font-semibold text-slate-700 hover:text-[#087F5B] text-left cursor-pointer"
                  >
                    88×53 · A3 (Lưới thẳng)
                  </button>
                </div>

                {/* Finished Size Override */}
                <div className="flex flex-col gap-1">
                  <label className="text-[10px] text-slate-500">Kích thước thành phẩm (Trim Size)</label>
                  <div className="grid grid-cols-3 gap-1.5">
                    <select
                      value={finishedSizePreset}
                      onChange={(e) => handleFinishedSizePresetChange(e.target.value)}
                      className="col-span-3 bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs"
                    >
                      <option value="auto">Tự động theo file PDF</option>
                      <option value="90x54">Chuẩn VN · 90 × 54 mm</option>
                      <option value="88x53">Ép gọn · 88 × 53 mm</option>
                      <option value="85x55">Chuẩn EU/ID · 85 × 55 mm</option>
                      <option value="custom">Tùy chỉnh mm...</option>
                    </select>
                    {finishedSizePreset === 'custom' && (
                      <>
                        <input
                          type="number"
                          value={targetTrimW}
                          onChange={(e) => setTargetTrimW(e.target.value)}
                          placeholder="Rộng mm"
                          className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                        />
                        <input
                          type="number"
                          value={targetTrimH}
                          onChange={(e) => setTargetTrimH(e.target.value)}
                          placeholder="Cao mm"
                          className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                        />
                      </>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="flex flex-col gap-1">
                    <label className="text-[10px] text-slate-500">Cách xếp lưới</label>
                    <select
                      value={layoutType}
                      onChange={(e) => setLayoutType(e.target.value)}
                      className="bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs"
                    >
                      <option value="optimal">Tối ưu hỗn hợp (Monkey / Dutch Cut 0°+90°)</option>
                      <option value="simple">Lưới đơn giản</option>
                      <option value="manual">Tùy chỉnh Cột×Hàng</option>
                    </select>
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className="text-[10px] text-slate-500">Cách thức ráp</label>
                    <select
                      value={collation}
                      onChange={(e) => setCollation(e.target.value)}
                      className="bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs"
                    >
                      <option value="stepAndRepeat">Step &amp; Repeat</option>
                      <option value="sequential">N-Up ghép mẫu</option>
                      <option value="repeatPerRow">Mỗi hàng 1 mẫu</option>
                      <option value="repeatPerCol">Mỗi cột 1 mẫu</option>
                      <option value="ratioStack">Ratio Stack (Tỷ lệ)</option>
                      <option value="cutAndStack">Cut &amp; Stack</option>
                    </select>
                  </div>
                </div>

                {plan?.summary?.hasDutchCut && (
                  <div
                    data-testid="dutch-cut-summary-badge"
                    className="rounded-lg bg-[#DDF5EC]/80 border border-[#087F5B]/35 px-2.5 py-1.5 text-[10.5px] font-semibold text-[#064E3B] leading-snug"
                  >
                    {`Dutch Cut: ${plan.summary.primaryCount} con chính + ${plan.summary.secondaryCount} con xoay 90° = ${plan.summary.itemsPerSheet} con/tờ · Tự khớp mặt sau 2 mặt`}
                  </div>
                )}

                {(collation === 'sequential' || collation === 'cutAndStack') && (
                  <div className="flex flex-col gap-1.5">
                    <label className="text-[10px] font-semibold text-slate-500">Thứ tự điền ô (Flow):</label>
                    <FlowPatternPicker
                      value={flowPattern}
                      onChange={setFlowPattern}
                    />
                  </div>
                )}

                {collation === 'cutAndStack' && (
                  <div className="flex items-center justify-between gap-2 bg-slate-50 px-2.5 py-1.5 rounded-lg border border-slate-200">
                    <label className="text-[11px] text-slate-600">Chia cọc xén (tờ/cọc):</label>
                    <input
                      type="number"
                      min="0"
                      value={stackSplit}
                      onChange={(e) => setStackSplit(Math.max(0, parseInt(e.target.value, 10) || 0))}
                      className="w-16 bg-white border border-slate-300 rounded px-2 py-0.5 text-xs font-mono text-right"
                    />
                  </div>
                )}

                {layoutType === 'manual' && (
                  <div className="grid grid-cols-2 gap-2">
                    <div className="flex flex-col gap-0.5">
                      <label className="text-[10px] text-slate-500">Số cột</label>
                      <input
                        type="number"
                        min="1"
                        max="20"
                        value={cols}
                        onChange={(e) => setCols(Math.max(1, parseInt(e.target.value, 10) || 1))}
                        className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                      />
                    </div>
                    <div className="flex flex-col gap-0.5">
                      <label className="text-[10px] text-slate-500">Số hàng</label>
                      <input
                        type="number"
                        min="1"
                        max="20"
                        value={rows}
                        onChange={(e) => setRows(Math.max(1, parseInt(e.target.value, 10) || 1))}
                        className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                      />
                    </div>
                  </div>
                )}

                {/* Wave 1 Card 14: Bình nhanh R4 & Lưới cắt xén 1 chạm */}
                <div className="flex flex-col gap-1.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg p-2">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
                    Bình nhanh R4 &amp; Lưới cắt xén
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {QUICK_IMPOSITION_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        title={preset.description}
                        onClick={() => handleApplyQuickPreset(preset)}
                        className="px-2 py-1.5 rounded-md bg-white hover:bg-[#DDF5EC] border border-[#E2E8F0] hover:border-[#087F5B] text-[10.5px] font-semibold text-[#17212F] hover:text-[#064E3B] text-left truncate transition-colors cursor-pointer"
                      >
                        {preset.shortLabel}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="flex flex-col gap-1 min-w-0">
                    <label className="text-[10px] text-slate-500">Số mặt &amp; Lật gương</label>
                    <select
                      value={duplexMode}
                      onChange={(e) => setDuplexMode(e.target.value)}
                      className="w-full min-w-0 bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-[11px] font-medium"
                    >
                      <option value="simplex">1 Mặt (Simplex)</option>
                      <option value="workAndTurn">2M · Trở nhíp (W&amp;T)</option>
                      <option value="workAndTumble">2M · Trở đít (Tumble)</option>
                      <option value="sheetwise">2M · Sheetwise (2 kẽm)</option>
                    </select>
                  </div>
                  <div className="flex flex-col gap-1 min-w-0">
                    <label className="text-[10px] text-slate-500">Đối đầu 180°</label>
                    <select
                      value={inkingAxis}
                      onChange={(e) => setInkingAxis(e.target.value)}
                      className="w-full min-w-0 bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-[11px] font-medium"
                    >
                      <option value="none">Tắt</option>
                      <option value="row">Theo hàng</option>
                      <option value="col">Theo cột</option>
                    </select>
                  </div>
                </div>

                {duplexMode !== 'simplex' &&
                  pdfPages.length >= 2 &&
                  !gangItems.some((it) => it.backIndex !== null && it.backIndex !== undefined) && (
                    <div className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[10.5px] text-amber-900 leading-snug">
                      Chưa ghép cặp mặt trước/sau — bấm <strong>“Ghép 2 mặt ↓”</strong> ở mục <strong>1. File PDF nguồn</strong> phía trên để kích hoạt tờ Mặt sau.
                    </div>
                  )}

                {duplexMode !== 'simplex' && (
                  <div className="flex flex-col gap-1 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg p-2">
                    <span className="text-[10px] font-bold text-[#475569]">
                      Chiều lật mặt sau thành phẩm
                    </span>
                    <div className="grid grid-cols-2 gap-1">
                      {[
                        { id: CARD_FLIP_AXES.HEAD_TO_HEAD, label: 'Đầu đối đầu (Chuẩn Card)' },
                        { id: CARD_FLIP_AXES.HEAD_TO_FOOT, label: 'Đầu đối chân (Lịch/Thẻ dọc)' },
                      ].map((opt) => {
                        const isActiveAxis = cutCardFlipAxis === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setCutCardFlipAxis(opt.id)}
                            className={`px-2 py-1.5 rounded-md border text-[10px] font-bold transition-colors cursor-pointer ${
                              isActiveAxis
                                ? 'bg-[#087F5B] text-white border-[#087F5B] shadow-2xs'
                                : 'bg-white hover:bg-[#DDF5EC]/60 text-[#17212F] border-[#CBD5E1] hover:border-[#087F5B]/50'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-1 flex-wrap">
                    <span className="text-[10px] font-semibold text-slate-500">Khe cắt (Gutter):</span>
                    <div className="flex items-center gap-1">
                      {[
                        { mm: 0, label: 'Cắt 1 dao (0 mm)' },
                        { mm: 2, label: 'Cắt 2 dao (2 mm)' },
                        { mm: 3, label: '3 mm' },
                      ].map((pill) => {
                        const isGapActive =
                          Math.abs(Number(gutterX) - pill.mm) < 0.05 &&
                          Math.abs(Number(gutterY) - pill.mm) < 0.05;
                        return (
                          <button
                            key={pill.mm}
                            type="button"
                            onClick={() => {
                              setGutterX(pill.mm);
                              setGutterY(pill.mm);
                            }}
                            className={`px-1.5 py-0.5 rounded border text-[9.5px] font-bold transition-colors cursor-pointer ${
                              isGapActive
                                ? 'bg-[#087F5B] text-white border-[#087F5B]'
                                : 'bg-white hover:bg-[#DDF5EC]/60 text-slate-700 border-slate-200 hover:border-[#087F5B]/50'
                            }`}
                          >
                            {pill.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div className="flex flex-col gap-0.5">
                      <label className="text-[10px] text-slate-500">Bleed (mm)</label>
                      <input
                        type="number"
                        min="0"
                        step="0.5"
                        value={bleedMm}
                        onChange={(e) => setBleedMm(Math.max(0, parseFloat(e.target.value) || 0))}
                        className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                      />
                    </div>
                    <div className="flex flex-col gap-0.5">
                      <label className="text-[10px] text-slate-500">Gap X</label>
                      <input
                        type="number"
                        min="0"
                        step="0.5"
                        value={gutterX}
                        onChange={(e) => setGutterX(Math.max(0, parseFloat(e.target.value) || 0))}
                        className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                      />
                    </div>
                    <div className="flex flex-col gap-0.5">
                      <label className="text-[10px] text-slate-500">Gap Y</label>
                      <input
                        type="number"
                        min="0"
                        step="0.5"
                        value={gutterY}
                        onChange={(e) => setGutterY(Math.max(0, parseFloat(e.target.value) || 0))}
                        className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                      />
                    </div>
                  </div>
                </div>

                {/* Căn vị trí bài trên tờ in (3×3 AlignmentGridPicker) */}
                <div className="flex items-center justify-between gap-2 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg px-2.5 py-2">
                  <div className="flex flex-col gap-0.5 min-w-0">
                    <span className="text-[10.5px] font-bold text-[#17212F]">Căn bài trên khổ giấy</span>
                    <span className="text-[9.5px] text-slate-500">Thay đổi phản ánh ngay trên bản xem trước</span>
                  </div>
                  <AlignmentGridPicker value={alignment} onChange={setAlignment} />
                </div>

                {/* Bù tràn lề gương (Mirror Bleed) có preview mép gương trước khi áp dụng */}
                {pdfPages.length > 0 && (
                  <div
                    data-testid="mirror-bleed-card"
                    className={`rounded-lg border p-2.5 flex flex-col gap-1.5 text-[10.5px] ${
                      pdfBleedAssessment.missingBleedCount > 0
                        ? 'border-amber-300 bg-amber-50/70'
                        : 'border-slate-200 bg-slate-50/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="font-bold text-slate-800">Bù tràn lề gương (Mirror Bleed)</span>
                      <span className="font-mono text-[9.5px] font-bold text-[#087F5B]">+{mirrorBleedMm} mm</span>
                    </div>
                    {!pdfBleedAssessment.hasConfirmedTrim ? (
                      <div className="text-[10px] text-amber-900 leading-snug">
                        Chưa xác nhận biên thành phẩm (TrimBox / kích thước thành phẩm / Auto-Crop) — chọn kích thước thành phẩm hoặc bật Auto-Crop trước khi bù tràn lề gương.
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center gap-2">
                          <label className="text-[10px] text-slate-600">Độ rộng tràn lề:</label>
                          <input
                            type="number"
                            min="0.5"
                            max="10"
                            step="0.5"
                            value={mirrorBleedMm}
                            onChange={(e) => setMirrorBleedMm(Math.max(0.5, Math.min(10, parseFloat(e.target.value) || 2)))}
                            className="w-14 bg-white border border-slate-300 rounded px-1.5 py-0.5 text-[11px] font-mono text-right"
                          />
                          <span className="text-[10px] text-slate-500">mm</span>
                        </div>
                        <label className="flex items-center gap-1.5 text-[10.5px] font-semibold text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            data-testid="preview-mirror-bleed-toggle"
                            checked={previewMirrorBleed}
                            onChange={(e) => setPreviewMirrorBleed(e.target.checked)}
                            className="accent-[#087F5B]"
                          />
                          <span>Xem trước mép gương trên bản bình (soi chữ/họa tiết sát mép)</span>
                        </label>
                        <label className="flex items-center gap-1.5 text-[10.5px] font-semibold text-[#064E3B] cursor-pointer">
                          <input
                            type="checkbox"
                            data-testid="apply-mirror-bleed-toggle"
                            checked={applyMirrorBleedOnExport}
                            onChange={(e) => {
                              setApplyMirrorBleedOnExport(e.target.checked);
                              if (e.target.checked && bleedMm < mirrorBleedMm) {
                                setBleedMm(mirrorBleedMm);
                              }
                            }}
                            className="accent-[#087F5B]"
                          />
                          <span>Áp dụng bù tràn lề gương khi xuất PDF</span>
                        </label>
                      </>
                    )}
                  </div>
                )}
                  </>
                )}

                {/* SỔ LIÊN, MẸC BÌA & SLUG XƯỞNG (Tab Nâng cao) */}
                {inspectorTab === 'advanced' && (
                <div
                  data-testid="commercial-cut-pro-card"
                  className="rounded-xl border border-[#087F5B]/30 bg-gradient-to-b from-[#DDF5EC]/50 to-white p-2.5 flex flex-col gap-2 shadow-2xs"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[10.5px] font-extrabold tracking-wide text-[#064E3B] uppercase">
                      SỔ LIÊN, MẸC BÌA &amp; SLUG XƯỞNG
                    </span>
                    {cutRepeatEachPage > 1 && (
                      <span className="px-1.5 py-0.5 rounded bg-[#087F5B] text-white text-[9.5px] font-bold shrink-0">
                        {cutRepeatEachPage} liên
                      </span>
                    )}
                  </div>

                  {/* 1. Số liên lặp mỗi trang (Repeat) */}
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-1">
                      <label
                        className="text-[10px] font-bold text-[#17212F]"
                        title="Nhân lặp mỗi trang (Số liên)"
                      >
                        Số liên lặp mỗi trang (Repeat)
                      </label>
                      <input
                        type="number"
                        min="1"
                        max="10"
                        value={cutRepeatEachPage}
                        title="Nhân lặp mỗi trang (Số liên)"
                        onChange={(e) =>
                          setCutRepeatEachPage(Math.max(1, Math.min(10, parseInt(e.target.value, 10) || 1)))
                        }
                        className="w-12 bg-white border border-[#CBD5E1] rounded px-1.5 py-0.5 text-[10.5px] font-mono font-bold text-right text-[#087F5B]"
                      />
                    </div>
                    <div className="grid grid-cols-4 gap-1">
                      {[1, 2, 3, 4].map((partCount) => (
                        <button
                          key={partCount}
                          type="button"
                          onClick={() => setCutRepeatEachPage(partCount)}
                          className={`py-1 rounded-md border text-[10px] font-bold transition-colors cursor-pointer ${
                            cutRepeatEachPage === partCount
                              ? 'bg-[#087F5B] text-white border-[#087F5B]'
                              : 'bg-white hover:bg-[#DDF5EC]/60 text-slate-700 border-[#CBD5E1] hover:border-[#087F5B]/50'
                          }`}
                        >
                          {partCount} liên
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* 2. Chèn Tờ Mẹc Bìa phân cuốn */}
                  <div className="flex flex-col gap-1 pt-1 border-t border-[#087F5B]/15">
                    <div className="flex items-center justify-between gap-1">
                      <label
                        className="text-[10px] font-bold text-[#17212F]"
                        title="Chèn Tờ Mẹc Bìa phân cuốn (tờ/cuốn)"
                      >
                        Chèn Tờ Mẹc Bìa phân cuốn
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="10"
                        value={cutSlipSheetEvery}
                        title="Chèn Tờ Mẹc Bìa phân cuốn (tờ/cuốn)"
                        onChange={(e) =>
                          setCutSlipSheetEvery(Math.max(0, parseInt(e.target.value, 10) || 0))
                        }
                        className="w-14 bg-white border border-[#CBD5E1] rounded px-1.5 py-0.5 text-[10.5px] font-mono font-bold text-right text-[#087F5B]"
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
                          onClick={() => setCutSlipSheetEvery(opt.val)}
                          className={`py-1 rounded-md border text-[10px] font-bold transition-colors cursor-pointer ${
                            cutSlipSheetEvery === opt.val
                              ? 'bg-[#087F5B] text-white border-[#087F5B]'
                              : 'bg-white hover:bg-[#DDF5EC]/60 text-slate-700 border-[#CBD5E1] hover:border-[#087F5B]/50'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* 3. Chia nhỏ file xuất RIP */}
                  <div className="flex flex-col gap-1 pt-1 border-t border-[#087F5B]/15">
                    <label
                      className="text-[10px] font-bold text-[#17212F]"
                      title="Chia nhỏ file xuất chống treo RIP"
                    >
                      Chia nhỏ file xuất RIP
                    </label>
                    <div className="grid grid-cols-3 gap-1">
                      {[
                        { val: 0, label: '1 file gộp' },
                        { val: 200, label: '200 trang/file' },
                        { val: 500, label: '500 trang/file' },
                      ].map((opt) => (
                        <button
                          key={opt.val}
                          type="button"
                          onClick={() => setCutChunkMaxPages(opt.val)}
                          className={`py-1 rounded-md border text-[10px] font-bold transition-colors cursor-pointer ${
                            cutChunkMaxPages === opt.val
                              ? 'bg-[#087F5B] text-white border-[#087F5B]'
                              : 'bg-white hover:bg-[#DDF5EC]/60 text-slate-700 border-[#CBD5E1] hover:border-[#087F5B]/50'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* 4. Dòng chữ Slug lệnh in trên mép tờ */}
                  <div className="flex flex-col gap-1 pt-1 border-t border-[#087F5B]/15">
                    <div className="flex items-center justify-between gap-1.5">
                      <label className="text-[10px] font-bold text-[#17212F] whitespace-nowrap">
                        Slug lệnh in trên mép tờ
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          const stem = (sourceFiles[0]?.file?.name || '').replace(/\.pdf$/i, '').trim();
                          const sideCode = duplexMode !== 'simplex' ? '4m2s' : '4m1s';
                          const partTag = cutRepeatEachPage > 1 ? ` - ${cutRepeatEachPage} liên` : '';
                          setCutWorkshopSlug(
                            stem
                              ? `${stem} - C300 - ${sideCode}${partTag} - Cán mờ - Cắt TP`
                              : 'L1106.074 - F300 - 4m2s - Cán mờ - Cắt TP'
                          );
                        }}
                        className="px-1.5 py-0.5 rounded bg-[#DDF5EC] hover:bg-[#087F5B] text-[#064E3B] hover:text-white border border-[#087F5B]/35 text-[9.5px] font-bold transition-colors cursor-pointer shrink-0"
                      >
                        + Mẫu lệnh xưởng
                      </button>
                    </div>
                    <input
                      type="text"
                      value={cutWorkshopSlug}
                      onChange={(e) => setCutWorkshopSlug(e.target.value)}
                      placeholder="VD: L1106.074 - F300 - 4m2s - Cán mờ - Cắt TP"
                      className="w-full bg-white border border-[#CBD5E1] focus:border-[#087F5B] focus:outline-none rounded-lg px-2 py-1 text-[11px] font-mono text-[#17212F]"
                    />
                  </div>
                </div>
                )}
              </div>
            ) : mode === 'sticker' ? (
              <div className={`flex flex-col gap-2.5 ${inspectorTab === 'basic' ? 'pt-2 border-t border-slate-100' : ''}`}>
                {inspectorTab === 'basic' && (
                  <>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-800">3. Mặt in, Dao &amp; Máy bế</span>
                  <span className="px-2 py-0.5 rounded-full bg-[#E6F4EF] text-[#087F5B] text-[10px] font-bold">
                    {stickerUnit === 'sheet' ? 'Nguyên tấm decal' : 'Từng tem'}
                  </span>
                </div>

                {/* CHỌN MẶT IN & BẾ RỚT 2 MẶT (NGAY TẠI CƠ BẢN) */}
                <div
                  data-testid="sticker-duplex-basic-card"
                  className="rounded-xl border border-slate-200 bg-white p-2.5 flex flex-col gap-2"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10.5px] font-bold text-slate-800">Số mặt in &amp; chế độ dao</span>
                      <HoverHelpBadge ariaLabel="Giải thích Số mặt in và chế độ dao" widthPx={268}>
                        <span className="block font-bold text-emerald-300 mb-1">Số mặt in:</span>
                        <span className="block">• <b>1 mặt:</b> In decal 1 mặt bình thường.</span>
                        <span className="block">• <b>2 mặt giống:</b> Mặt sau giống hệt mặt trước (tự lật trục).</span>
                        <span className="block mb-1.5">• <b>2 mặt khác:</b> Nạp thêm file mặt sau riêng + bù lệch X/Y.</span>
                        <span className="block font-bold text-emerald-300 mb-1">Chế độ dao bế:</span>
                        <span className="block">• <b>Bế demi:</b> Chỉ cắt lớp mặt decal, giữ lớp đế để bóc dán.</span>
                        <span className="block">• <b>Bế đứt:</b> Cắt xuyên cả đế để tem/thẻ rớt rời từng miếng.</span>
                        <span className="block">• <b>Cả hai dao:</b> Xuất cả 2 lớp dao demi + đứt rời.</span>
                      </HoverHelpBadge>
                    </div>
                    <span className="text-[9.5px] font-mono text-slate-500">
                      {stickerDuplexMode === STICKER_DUPLEX_MODES.SINGLE
                        ? '1 mặt'
                        : stickerDuplexMode === STICKER_DUPLEX_MODES.DUPLEX_SAME
                          ? '2 mặt giống'
                          : '2 mặt khác'}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {[
                      { id: STICKER_DUPLEX_MODES.SINGLE, label: '1 mặt' },
                      { id: STICKER_DUPLEX_MODES.DUPLEX_SAME, label: '2 mặt giống' },
                      { id: STICKER_DUPLEX_MODES.DUPLEX_DIFF, label: '2 mặt khác' },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        data-testid={`duplex-mode-${opt.id}`}
                        onClick={() => {
                          setStickerDuplexMode(opt.id);
                          if (opt.id !== STICKER_DUPLEX_MODES.SINGLE && stickerKnifeRole === KNIFE_ROLES.KISS_CUT) {
                            setStickerKnifeRole(KNIFE_ROLES.THRU_CUT);
                          }
                        }}
                        className={`px-1.5 py-1.5 rounded-lg border text-[10px] font-bold cursor-pointer transition-colors ${
                          stickerDuplexMode === opt.id
                            ? 'bg-[#087F5B] text-white border-[#087F5B]'
                            : 'bg-slate-50 hover:bg-[#DDF5EC]/60 text-slate-700 border-slate-200'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {/* Mapping loại đường dao (Bế demi / Bế đứt / Cả hai dao) */}
                  <div className="grid grid-cols-3 gap-1">
                    {[
                      { id: KNIFE_ROLES.KISS_CUT, label: 'Bế demi' },
                      { id: KNIFE_ROLES.THRU_CUT, label: 'Bế đứt' },
                      { id: KNIFE_ROLES.BOTH, label: 'Cả hai dao' },
                    ].map((kr) => (
                      <button
                        key={kr.id}
                        type="button"
                        data-testid={`knife-role-${kr.id}`}
                        onClick={() => setStickerKnifeRole(kr.id)}
                        className={`px-1.5 py-1 rounded-md border text-[9.5px] font-semibold cursor-pointer transition-colors ${
                          stickerKnifeRole === kr.id
                            ? kr.id === KNIFE_ROLES.THRU_CUT
                              ? 'bg-sky-700 text-white border-sky-700'
                              : 'bg-rose-700 text-white border-rose-700'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {kr.label}
                      </button>
                    ))}
                  </div>

                  {stickerDuplexMirror && (
                    <div className="flex flex-col gap-2 pt-1.5 border-t border-slate-100">
                      {stickerDuplexMode === STICKER_DUPLEX_MODES.DUPLEX_DIFF && (
                        <div className="rounded-lg border border-sky-200 bg-sky-50/70 p-2 flex flex-col gap-1.5">
                          <div className="flex items-center justify-between gap-1 text-[10px]">
                            <span className="font-bold text-sky-900">Cặp file Mặt trước / Mặt sau</span>
                            {stickerBackSource && (
                              <button
                                type="button"
                                onClick={() => setStickerBackSource(null)}
                                className="text-rose-600 font-semibold hover:underline cursor-pointer"
                              >
                                Xóa mặt sau
                              </button>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-700 truncate">
                            <strong>Trước:</strong>{' '}
                            {isV1StickerActive
                              ? v1StickerPayload?.sourceFileName || 'Mẫu tem'
                              : sourceFiles[0]?.file?.name || 'Chưa chọn'}
                          </div>
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-[10px] text-slate-700 truncate">
                              <strong>Sau:</strong> {stickerBackSource ? stickerBackSource.name : 'Chưa nạp file mặt sau'}
                            </span>
                            <label className="px-2 py-1 rounded bg-sky-700 hover:bg-sky-800 text-white text-[10px] font-bold cursor-pointer shrink-0">
                              Chọn file sau
                              <input
                                type="file"
                                accept=".png,.jpg,.jpeg,.pdf,image/png,image/jpeg,application/pdf"
                                className="hidden"
                                onChange={(e) => {
                                  const f = e.target.files?.[0];
                                  if (f) handleLoadStickerBackFile(f);
                                  e.target.value = '';
                                }}
                              />
                            </label>
                          </div>
                        </div>
                      )}

                      <DuplexFlipDiagram
                        mirrorAxis={stickerMirrorAxis}
                        mirrorArtwork={stickerBackArtworkMirrored}
                      />

                      <div className="grid grid-cols-2 gap-1.5 items-center">
                        <span className="text-[10px] font-semibold text-slate-600">Trục lật tờ in:</span>
                        <select
                          data-testid="duplex-mirror-axis-select"
                          value={stickerMirrorAxis}
                          onChange={(e) => setStickerMirrorAxis(e.target.value)}
                          className="bg-white border border-slate-200 rounded-md px-1.5 py-1 text-[10.5px] font-semibold text-slate-800"
                        >
                          <option value={DUPLEX_MIRROR_AXES.HORIZONTAL}>Lật ngang (Trái ↔ Phải)</option>
                          <option value={DUPLEX_MIRROR_AXES.VERTICAL}>Lật dọc (Đầu ↔ Chân)</option>
                        </select>
                      </div>

                      <label className="flex items-center gap-1.5 text-[10px] text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          data-testid="duplex-mirror-artwork-checkbox"
                          checked={stickerBackArtworkMirrored}
                          onChange={(e) => setStickerBackArtworkMirrored(e.target.checked)}
                          className="accent-[#087F5B]"
                        />
                        <span>Phản chiếu artwork mặt sau (mặc định tắt để chữ đọc thuận)</span>
                      </label>

                      <div className="flex items-center gap-1.5">
                        <span className="text-[10px] font-semibold text-slate-600 shrink-0">Bù mặt sau (mm):</span>
                        <input
                          type="number"
                          step="0.1"
                          data-testid="duplex-offset-x-input"
                          value={stickerBackOffsetXmm}
                          onChange={(e) => setStickerBackOffsetXmm(parseFloat(e.target.value) || 0)}
                          title="Bù lệch ngang X mặt sau (mm)"
                          className="w-14 bg-white border border-slate-200 rounded px-1.5 py-0.5 text-[10.5px] font-mono text-right"
                        />
                        <input
                          type="number"
                          step="0.1"
                          data-testid="duplex-offset-y-input"
                          value={stickerBackOffsetYmm}
                          onChange={(e) => setStickerBackOffsetYmm(parseFloat(e.target.value) || 0)}
                          title="Bù lệch dọc Y mặt sau (mm)"
                          className="w-14 bg-white border border-slate-200 rounded px-1.5 py-0.5 text-[10.5px] font-mono text-right"
                        />
                        <button
                          type="button"
                          data-testid="duplex-offset-reset-btn"
                          onClick={() => {
                            setStickerBackOffsetXmm(0);
                            setStickerBackOffsetYmm(0);
                          }}
                          className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 border border-slate-200 text-[10px] font-semibold text-slate-700 cursor-pointer shrink-0"
                        >
                          Đặt lại
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Tóm tắt 1 dòng Máy bế & Boong định vị — chỉnh chi tiết trong Nâng cao */}
                <div
                  data-testid="diecut-sop-summary-card"
                  className="rounded-xl border border-[#087F5B]/30 bg-gradient-to-r from-[#DDF5EC]/55 to-white px-2.5 py-2 flex items-center justify-between gap-2 shadow-2xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] font-extrabold text-[#064E3B] truncate">
                        {sopMachineId === 'graphtec_sop'
                          ? 'Máy Graphtec (ARMS)'
                          : sopMachineId === 'avitech_sop'
                            ? 'Máy KTS (Lợi tem)'
                            : 'Máy bế tùy chỉnh'}
                      </span>
                      {Array.isArray(sopEvaluation.warnings) && sopEvaluation.warnings.length > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[9.5px] font-bold shrink-0">
                          ⚠ {sopEvaluation.warnings.length}
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-slate-600 truncate mt-0.5">
                      {pontType === 'none'
                        ? 'Không boong'
                        : pontType === 'circle5mm'
                          ? 'Boong tròn'
                          : pontType === 'circleHollow'
                            ? 'Boong rỗng'
                            : pontType === 'square'
                              ? 'Boong vuông'
                              : pontType === 'graphtecType2'
                                ? 'Boong L ngược'
                                : 'Boong L ôm trong'}
                      {pontType !== 'none' ? ` ${pontSizeMm}mm · Lùi ${pontMarginMm}mm` : ''}
                      {' · '}
                      {safeZoneCornerStyle === SAFE_ZONE_CORNER_STYLES.CHAMFER_45
                        ? 'Vát 45°'
                        : safeZoneCornerStyle === SAFE_ZONE_CORNER_STYLES.NOTCH_90
                          ? 'Khoét 90°'
                          : 'Chữ nhật'}
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="open-advanced-machine-btn"
                    onClick={() => {
                      setInspectorTab('advanced');
                      setOpenStickerSubSection('pont');
                    }}
                    className="px-2 py-1 rounded-lg bg-white hover:bg-[#DDF5EC] border border-[#087F5B]/40 text-[10.5px] font-bold text-[#087F5B] whitespace-nowrap cursor-pointer shrink-0 transition-colors"
                  >
                    Chỉnh →
                  </button>
                </div>

                {/* ĐƠN VỊ BÌNH: Từng tem vs Nguyên tấm decal */}
                <div className="grid grid-cols-[88px_1fr] items-center gap-2">
                  <label className="text-[11px] font-bold text-slate-600">ĐƠN VỊ BÌNH</label>
                  <select
                    value={stickerUnit}
                    onChange={(e) => {
                      const val = e.target.value;
                      setStickerUnit(val);
                      if (val === 'sheet') {
                        handleStickerLayoutChange('optimal');
                        setStickerTrimMarks('guillotine');
                        if (!isV1StickerActive) {
                          setGutterX(0);
                          setGutterY(0);
                        }
                      } else {
                        handleStickerLayoutChange('nesting');
                        setStickerTrimMarks('none');
                        if (!isV1StickerActive) {
                          setGutterX(2);
                          setGutterY(2);
                        }
                      }
                    }}
                    className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-800"
                  >
                    <option value="single">Từng tem (Bế rời)</option>
                    <option value="sheet">Nguyên tờ decal (Sticker Sheet)</option>
                  </select>
                </div>

                {/* 4. CÁCH BÌNH, KIỂU XẾP VÀ SỐ LƯỢNG */}
                <div className="flex flex-col gap-1.5 pt-1 border-t border-slate-100">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-xs font-bold text-slate-800">4. Cách bình, Kiểu xếp &amp; Số lượng</span>
                    <HoverHelpBadge ariaLabel="Hướng dẫn chọn cách bình và kiểu xếp" widthPx={268}>
                      <span className="block font-bold text-emerald-300 mb-1">Cách bình (nhóm mẫu theo tờ):</span>
                      <span className="block mb-1.5">• <b>Ghép chung tờ</b> / <b>Mỗi tờ một mẫu</b> quyết định mẫu nào nằm trên cùng tờ.</span>
                      <span className="block font-bold text-emerald-300 mb-1">Kiểu xếp (cách dàn tem trong tờ):</span>
                      <span className="block">• <b>Lưới thẳng:</b> Xếp thẳng hàng 0°, dễ cắt/bế 1 dao.</span>
                      <span className="block">• <b>Tự xoay 0–90°:</b> Tự xoay ngang/dọc để được nhiều tem nhất.</span>
                      <span className="block">• <b>Tổ Ong:</b> Xếp so le, tối ưu cho tem tròn / bầu dục.</span>
                      <span className="block">• <b>Lồng ghép:</b> Lồng khít tem dáng tự do vào hốc trống.</span>
                    </HoverHelpBadge>
                  </div>

                  {/* Cách bình */}
                  <div className="grid grid-cols-[88px_1fr] items-center gap-2">
                    <label htmlFor="sticker-collation" className="text-[11px] font-bold text-slate-600">CÁCH BÌNH</label>
                    <select
                      id="sticker-collation"
                      value={
                        collation === 'mixed'
                          ? 'mixed'
                          : collation === 'stepAndRepeat'
                          ? 'stepAndRepeat'
                          : 'sequential'
                      }
                      onChange={(e) => handleChooseStickerLayout(e.target.value)}
                      className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-800"
                    >
                      {isV1StickerActive && (
                        <option value="mixed">Hỗn hợp S&amp;R + N-Up (Thông minh)</option>
                      )}
                      <option value="sequential">Ghép nhiều mẫu chung tờ</option>
                      <option value="stepAndRepeat">Mỗi tờ một mẫu</option>
                    </select>
                  </div>

                  {/* CÁCH THỨC RÁP (Legacy only when ĐƠN VỊ BÌNH = Nguyên tấm decal) */}
                  {!isV1StickerActive && stickerUnit === 'sheet' && (
                    <div className="grid grid-cols-[88px_1fr] items-center gap-2">
                      <label className="text-[11px] font-bold text-slate-600">CÁCH THỨC RÁP</label>
                      <select
                        value={collation}
                        onChange={(e) => setCollation(e.target.value)}
                        className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-800"
                      >
                        <option value="sequential">Xếp lần lượt</option>
                        <option value="cutAndStack">Xếp chồng (Cut &amp; Stack)</option>
                        <option value="ratioStack">Ghép theo tỷ lệ SL</option>
                      </select>
                    </div>
                  )}

                  <StickerLayoutCardPicker
                    value={stickerLayout}
                    onChange={handleStickerLayoutChange}
                    allowNesting={stickerUnit === 'single'}
                  />
                </div>

                {!isV1StickerActive && stickerLayout === 'honeycomb' && stickerShape === 'rect' && (
                  <div className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2 text-[10.5px] text-amber-900 flex flex-col gap-1.5 leading-snug">
                    <span>
                      <strong>Bảo vệ chống cắt chồng tem:</strong> Xếp Tổ Ong chỉ áp dụng cho tem Tròn / Elip. Với dao bế Chữ nhật, hệ thống tự giữ Lưới tối ưu an toàn.
                    </span>
                    <button
                      type="button"
                      onClick={() => setStickerShape('circle')}
                      className="self-start px-2 py-1 rounded bg-[#087F5B] hover:bg-[#06694B] text-white text-[10px] font-bold cursor-pointer"
                    >
                      Đổi Dao bế sang Hình tròn để xếp Tổ Ong
                    </button>
                  </div>
                )}

                {isV1StickerActive &&
                  (stickerLayout === 'honeycomb' || stickerLayout === 'nesting') &&
                  !v1PlanState?.honeycombMeta?.active &&
                  !v1PlanState?.trueShapeInterlockMeta?.active &&
                  !v1PlanLoading && (
                    <div className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[10.5px] text-amber-900 leading-snug">
                      {stickerLayout === 'honeycomb'
                        ? 'Xếp Tổ Ong tối ưu cho mẫu đơn (1 SKU); lô nhiều mẫu đang tự dùng Lưới cụm thông minh để đảm bảo an toàn bế.'
                        : 'Lồng khớp hình thật tối ưu cho mẫu đơn (1 SKU); lô nhiều mẫu đang tự dùng Lưới cụm thông minh để đảm bảo an toàn bế.'}
                    </div>
                  )}

                {v1ComputeCanceledMsg && (
                  <div
                    role="status"
                    data-testid="v1-compute-canceled-banner"
                    className="rounded-lg border border-[#087F5B]/35 bg-[#DDF5EC]/75 px-2.5 py-1.5 text-[10.5px] font-semibold text-[#064E3B] flex items-start justify-between gap-2"
                  >
                    <span>{v1ComputeCanceledMsg}</span>
                    <button
                      type="button"
                      onClick={() => setV1ComputeCanceledMsg(null)}
                      aria-label="Đóng thông báo hủy"
                      className="text-[#087F5B] hover:text-[#064E3B] font-bold leading-none cursor-pointer shrink-0"
                    >
                      ×
                    </button>
                  </div>
                )}

                {v1PlanState?.honeycombMeta?.active && (
                  <div
                    data-testid="honeycomb-v1-yield-badge"
                    className="rounded-lg border border-[#087F5B]/40 bg-[#DDF5EC]/85 px-2.5 py-1.5 text-[10.5px] font-bold text-[#087F5B] leading-snug shadow-2xs"
                  >
                    {`Xếp Tổ Ong: ${v1PlanState.honeycombMeta.count} tem/tờ (${v1PlanState.honeycombMeta.gainCount > 0 ? '+' + v1PlanState.honeycombMeta.gainCount + ' tem / +' + v1PlanState.honeycombMeta.gainPercent + '% so với lưới' : 'so le lục giác'}) · Bước hàng ${Number(v1PlanState.honeycombMeta.rowPitchMm || 0).toFixed(2)} mm · Khe dao ${Number(v1PlanState.honeycombMeta.minCurveClearanceMm || 0).toFixed(2)} mm`}
                  </div>
                )}

                {v1PlanState?.trueShapeInterlockMeta?.active && (() => {
                  const meta = v1PlanState.trueShapeInterlockMeta;
                  return (
                    <div
                      data-testid="trueshape-interlock-yield-badge"
                      className="rounded-lg border border-[#087F5B]/40 bg-[#DDF5EC]/85 px-2.5 py-1.5 text-[10.5px] font-bold text-[#087F5B] leading-snug shadow-2xs"
                    >
                      {`Lồng khớp True-Shape: ${meta.count} tem/tờ (${meta.gainCount > 0 ? '+' + meta.gainCount + ' tem / +' + meta.gainPercent + '% so với lưới' : 'tối ưu'}) · Khe dao nhỏ nhất ${meta.minCurveClearanceMm.toFixed(2)} mm`}
                    </div>
                  );
                })()}

                {/* PHASE 4: SMART ROTATION (0°/90°/180°), CLUSTERING & MULTI-OPTION RANKING */}
                {isV1StickerActive && (
                  <>
                    <div className="grid grid-cols-[88px_1fr] items-center gap-2">
                      <label className="text-[11px] font-bold text-slate-600">XOAY TEM</label>
                      <select
                        value={allowRotationMode}
                        onChange={(e) => {
                          setAllowRotationMode(e.target.value);
                          setSelectedImpositionOptionId(null);
                        }}
                        className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-800"
                      >
                        <option value={ROTATION_MODES.ROT_90_180}>Tự xoay 0° / 90° / 180°</option>
                        <option value={ROTATION_MODES.ROT_90}>Chỉ xoay 0° / 90°</option>
                        <option value={ROTATION_MODES.ROT_180}>Chỉ xoay 0° / 180° (Đảo nhíp)</option>
                        <option value={ROTATION_MODES.NONE}>Khóa 0° (Không xoay)</option>
                      </select>
                    </div>

                    <div className="grid grid-cols-[88px_1fr] items-center gap-2">
                      <label className="text-[11px] font-bold text-slate-600">CHIA CỤM</label>
                      <select
                        value={smartClusterMode}
                        onChange={(e) => {
                          const nextCluster = e.target.value;
                          setSmartClusterMode(nextCluster);
                          setSelectedImpositionOptionId(null);
                          if (nextCluster === CLUSTER_MODES.BY_ORDER) {
                            setShowStickerQtyTable(true);
                          }
                        }}
                        className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-800"
                      >
                        <option value={CLUSTER_MODES.NONE}>Không chia cụm (Tối ưu chung)</option>
                        <option value={CLUSTER_MODES.BY_MODEL}>Chia cụm theo Mẫu (SKU)</option>
                        <option value={CLUSTER_MODES.BY_QUANTITY}>Chia cụm theo Số lượng</option>
                        <option value={CLUSTER_MODES.BY_ORDER}>Chia cụm theo Đơn hàng</option>
                      </select>
                    </div>

                    {collation === 'stepAndRepeat' && v1SelectedPages.length > 1 ? (
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50/80 px-2.5 py-2 text-[10.5px] text-emerald-900 leading-snug">
                        <strong>Mỗi tờ một mẫu.</strong>{' '}
                        {stickerAutoFillSheet
                          ? 'Hệ thống tự động dàn đầy tờ tối ưu theo khổ giấy.'
                          : 'Số tem trên tờ tính theo số lượng đã nhập (tự lấp đầy chỗ trống trên tờ).'}
                      </div>
                    ) : (
                      v1CanRepeatCompleteSets && (
                        <label className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-[11px] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={v1RepeatCompleteSets}
                            onChange={(e) => {
                              setV1RepeatCompleteSets(e.target.checked);
                              setCurrentSheetIndex(0);
                              setZoom(1);
                              setFocusRectMm(null);
                            }}
                            className="mt-0.5 accent-[#087F5B]"
                          />
                          <span>
                            <strong>Nhân trọn bộ nhiều mẫu để đầy 1 tờ</strong>
                            <span className="block text-slate-600">Gộp đủ tất cả mẫu lên cùng 1 tờ theo tỷ lệ 1:1 (so sánh lưới và lồng ghép, giữ khe bleed).</span>
                            {v1RepeatCompleteSetsActive && (isRecomputingPlan || v1PlanLoading) && (
                              <span className="block text-slate-600" role="status">Đang tính lại số bộ vừa trên tờ…</span>
                            )}
                            {v1RepeatCompleteSetsActive && !isRecomputingPlan && !v1PlanLoading && v1PlanState?.completeSetFill && (
                              <>
                                <span
                                  data-testid="complete-set-winner-summary"
                                  className="block font-semibold text-emerald-800"
                                >
                                  {v1PlanState.completeSetFill.methodLabel ||
                                    (v1PlanState.completeSetFill.method === 'strip'
                                      ? 'Xếp theo dải'
                                      : v1PlanState.completeSetFill.method === 'grid'
                                        ? 'Xếp lưới'
                                        : 'True-Nest')}{' '}
                                  · {v1PlanState.completeSetFill.setsPerSheet} bộ/tờ · {v1PlanState.summary.stickersPerSheet} tem
                                </span>
                                {v1PlanState.completeSetFill.candidates && (
                                  <div
                                    data-testid="complete-set-candidates-detail"
                                    className="mt-1 rounded border border-emerald-200/80 bg-white/80 px-2 py-1 text-[10px] text-slate-700 flex flex-col gap-0.5"
                                  >
                                    {['grid', 'strip', 'nesting'].map((mKey) => {
                                      const cand = v1PlanState.completeSetFill.candidates[mKey];
                                      if (!cand) return null;
                                      const isWin = v1PlanState.completeSetFill.method === mKey;
                                      const reason = !cand.passed && cand.reason
                                        ? humanizePrintKitMessage(cand.reason, { jobs: v1PlanState.jobs }).detail
                                        : '';
                                      return (
                                        <div key={mKey} className="flex items-start justify-between gap-1.5">
                                          <span className={isWin ? 'font-bold text-[#064E3B]' : 'text-slate-600'}>
                                            {isWin ? '★ ' : '• '}
                                            {cand.label}:{' '}
                                            {cand.passed
                                              ? `${cand.setsPerSheet} bộ (${cand.stickersPerSheet} tem)`
                                              : `Chưa đạt`}
                                          </span>
                                          {reason && (
                                            <span className="text-[9.5px] text-amber-800 truncate max-w-[155px]" title={reason}>
                                              {reason}
                                            </span>
                                          )}
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                                {(v1PlanState.summary.cutGapXMm > Number(gutterX) + 0.01 || v1PlanState.summary.cutGapYMm > Number(gutterY) + 0.01) && (
                                  <span className="block text-slate-600">
                                    Khe CUT thực dùng {v1PlanState.summary.cutGapXMm.toLocaleString('vi-VN')} × {v1PlanState.summary.cutGapYMm.toLocaleString('vi-VN')} mm để giữ bleed tách nhau.
                                  </span>
                                )}
                                {v1PlanState.completeSetFill.method === 'grid' && v1PlanState.completeSetFill.gridCapacity > 0 && (
                                  <span className="block text-slate-600">
                                    Lưới có {v1PlanState.completeSetFill.gridCapacity} ô. Muốn thêm một bộ cần {v1PlanState.summary.stickersPerSheet + v1PlanState.completeSetFill.sourceCount} ô.
                                  </span>
                                )}
                              </>
                            )}
                          </span>
                        </label>
                      )
                    )}

                    {v1PlanState?.multiShapeNestMeta?.active && (() => {
                      const mn = v1PlanState.multiShapeNestMeta;
                      return (
                        <div className="rounded-xl border border-[#087F5B]/35 bg-[#E6F4EF]/70 p-2.5 flex flex-col gap-2">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-[10.5px] font-extrabold text-[#064E3B] flex items-center gap-1">
                              <span>🔗 LỒNG GHÉP HÌNH THẬT ĐA MẪU</span>
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-[#087F5B] text-white font-mono text-[9.5px] font-bold shrink-0">
                              {mn.utilizationPct}% diện tích thật
                            </span>
                          </div>
                          <div className="text-[10.5px] text-slate-700 leading-snug">
                            Xếp <strong className="text-[#064E3B] font-mono">{mn.placedOnFirstSheet}</strong> tem/tờ (
                            {mn.setsPerFirstSheet > 0 ? `${mn.setsPerFirstSheet} bộ đủ` : `${mn.skuCount} mẫu`}
                            {mn.spareCount > 0 ? ` + ${mn.spareCount} tem chèn hốc trống` : ''}) · {mn.sheetCount} tờ khuôn
                          </div>
                          <div className="grid grid-cols-2 gap-1">
                            <button
                              type="button"
                              onClick={() => setV1MultiNestAllocationMode('set')}
                              className={`py-1 px-1.5 rounded-lg border text-[10px] font-bold cursor-pointer transition-colors ${
                                v1MultiNestAllocationMode === 'set'
                                  ? 'bg-[#087F5B] border-[#087F5B] text-white'
                                  : 'bg-white border-slate-200 text-slate-700 hover:bg-emerald-50'
                              }`}
                            >
                              Theo bộ + Chèn hốc
                            </button>
                            <button
                              type="button"
                              onClick={() => setV1MultiNestAllocationMode('balanced')}
                              className={`py-1 px-1.5 rounded-lg border text-[10px] font-bold cursor-pointer transition-colors ${
                                v1MultiNestAllocationMode === 'balanced'
                                  ? 'bg-[#087F5B] border-[#087F5B] text-white'
                                  : 'bg-white border-slate-200 text-slate-700 hover:bg-emerald-50'
                              }`}
                            >
                              Cân bằng diện tích
                            </button>
                          </div>
                        </div>
                      );
                    })()}

                    {Array.isArray(v1PlanState?.smartOptions) && v1PlanState.smartOptions.length > 0 && (
                      <div className="bg-slate-50 border border-slate-200 rounded-xl p-2 flex flex-col gap-1.5">
                        <div className="flex items-center justify-between gap-1 text-[10px] font-extrabold text-slate-700">
                          <span className="truncate">✨ PHƯƠNG ÁN BÌNH THÔNG MINH ({v1PlanState.smartOptions.length})</span>
                          <span className="font-mono text-[#087F5B] whitespace-nowrap shrink-0">Chọn để áp dụng</span>
                        </div>
                        <div className="flex flex-col gap-1 max-h-44 overflow-y-auto pr-0.5">
                          {v1PlanState.smartOptions.map((opt) => {
                            const isSelected = v1PlanState.selectedOptionId === opt.optionId;
                            return (
                              <button
                                key={opt.optionId}
                                type="button"
                                onClick={() => setSelectedImpositionOptionId(opt.optionId)}
                                className={`w-full text-left rounded-lg px-2 py-1.5 border transition-all cursor-pointer flex flex-col gap-0.5 ${
                                  isSelected
                                    ? 'bg-emerald-50 border-[#087F5B] ring-1 ring-[#087F5B]/30'
                                    : 'bg-white border-slate-200 hover:border-emerald-300'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-1">
                                  <span className="text-[11px] font-bold text-slate-800 truncate">
                                    {opt.label}
                                  </span>
                                  <div className="flex items-center gap-1 shrink-0">
                                    <span className="px-1 rounded bg-slate-100 text-slate-700 font-mono text-[9px] font-bold">
                                      {opt.rotationDegSummary}
                                    </span>
                                    {opt.recommended && (
                                      <span className="px-1 rounded bg-[#087F5B] text-white text-[9px] font-bold">
                                        Tối ưu
                                      </span>
                                    )}
                                  </div>
                                </div>
                                <div className="flex items-center justify-between text-[10px] font-mono text-slate-600">
                                  <span>
                                    <strong className="text-[#064E3B]">{opt.metrics.stickersPerSheet}</strong> tem/tờ ·{' '}
                                    <strong>{opt.metrics.physicalSheetsNeeded}</strong> tờ
                                  </span>
                                  <span>
                                    Hiệu suất <strong className="text-[#087F5B]">{opt.metrics.utilizationPct}%</strong> · Dư{' '}
                                    <strong className="text-amber-700">{opt.metrics.wastePct}%</strong>
                                  </span>
                                </div>
                                {(opt.yieldSummary?.readout || opt.metrics?.yieldReadout) && (
                                  <div className="text-[9.5px] font-semibold text-emerald-800 bg-emerald-50/70 rounded px-1.5 py-0.5 border border-emerald-100">
                                    {opt.yieldSummary?.readout || opt.metrics?.yieldReadout}
                                  </div>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </>
                )}

                {!isV1StickerActive && (
                  <div className="grid grid-cols-[88px_1fr] items-center gap-2">
                    <label className="text-[11px] font-bold text-slate-600">DAO BẾ</label>
                    <select
                      value={stickerShape}
                      onChange={(e) => setStickerShape(e.target.value)}
                      className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-800"
                    >
                      <option value="pdfContour">Theo CutContour PDF</option>
                      <option value="rect">Chữ nhật / Bo góc</option>
                      <option value="circle">Hình tròn</option>
                      <option value="oval">Hình Oval / Elip</option>
                    </select>
                  </div>
                )}

                {/* HỞ TEM (Từng tem: Ngang X & Dọc Y riêng) vs KHOẢNG CÁCH TẤM + BLEED + 👁️ (Nguyên tấm decal) */}
                {stickerUnit === 'single' ? (
                  <div className="grid grid-cols-[88px_1fr] items-center gap-2">
                    <label className="text-[11px] font-bold text-slate-600">HỞ TEM (X/Y)</label>
                    <div className="grid grid-cols-2 gap-1.5">
                      <div className="relative flex items-center">
                        <input
                          type="number"
                          min="0"
                          step="0.2"
                          value={gutterX}
                          title="Khoảng cách ngang giữa các cột tem (mm)"
                          onChange={(e) => setGutterX(Math.max(0, parseFloat(e.target.value) || 0))}
                          className="w-full bg-white border border-slate-200 rounded-lg pl-2 pr-6 py-1.5 text-xs font-mono"
                        />
                        <span className="absolute right-1.5 text-[9px] font-mono text-slate-400">X</span>
                      </div>
                      <div className="relative flex items-center">
                        <input
                          type="number"
                          min="0"
                          step="0.2"
                          value={gutterY}
                          title="Khoảng cách dọc giữa các hàng tem (mm)"
                          onChange={(e) => setGutterY(Math.max(0, parseFloat(e.target.value) || 0))}
                          className="w-full bg-white border border-slate-200 rounded-lg pl-2 pr-6 py-1.5 text-xs font-mono"
                        />
                        <span className="absolute right-1.5 text-[9px] font-mono text-slate-400">Y</span>
                      </div>
                    </div>
                    {isV1StickerActive &&
                      v1BleedPolicy === 'strict' &&
                      (Number(v1StickerPayload?.bleedOffsetMm) || 0) > 0 &&
                      Math.min(Number(gutterX) || 0, Number(gutterY) || 0) <
                        (Number(v1StickerPayload?.bleedOffsetMm) || 0) * 2 && (
                        <div className="col-span-2 text-[9.5px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1 leading-snug">
                          Đang giữ khe an toàn tối thiểu{' '}
                          <strong>{((Number(v1StickerPayload?.bleedOffsetMm) || 0) * 2).toFixed(1)} mm</strong> (2×bleed).
                          {!v1RepeatCompleteSetsActive && (
                            <button type="button"
                              onClick={() => { setInspectorTab('advanced'); setOpenStickerSubSection('pont'); }}
                              className="ml-1 font-semibold underline">
                              Cài đặt khe bleed
                            </button>
                          )}
                        </div>
                      )}
                  </div>
                ) : (
                  <div className="grid grid-cols-[88px_1fr] items-center gap-2">
                    <label className="text-[10px] font-bold text-slate-600 leading-tight">KHOẢNG CÁCH TẤM</label>
                    <div className="grid grid-cols-[1fr_1fr_auto] items-center gap-1.5">
                      <div className="relative flex items-center">
                        <input
                          type="number"
                          min="0"
                          step="0.5"
                          value={gutterX}
                          onChange={(e) => {
                            const v = Math.max(0, parseFloat(e.target.value) || 0);
                            setGutterX(v);
                            setGutterY(v);
                          }}
                          title="Khoảng cách giữa các tấm decal (mm)"
                          className="w-full bg-white border border-slate-200 rounded-lg pl-2 pr-7 py-1.5 text-xs font-mono"
                        />
                        <span className="absolute right-1.5 text-[9px] font-mono text-slate-400">MM</span>
                      </div>
                      <div className="relative flex items-center">
                        <input
                          type="number"
                          min="0"
                          step="0.5"
                          value={bleedMm}
                          onChange={(e) => setBleedMm(Math.max(0, parseFloat(e.target.value) || 0))}
                          title="Tràn lề Bleed (mm)"
                          className="w-full bg-white border border-slate-200 rounded-lg pl-2 pr-7 py-1.5 text-xs font-mono"
                        />
                        <span className="absolute right-1.5 text-[9px] font-mono text-slate-400">Bleed</span>
                      </div>
                      <button
                        onClick={() => setShowBleedOverlay((v) => !v)}
                        title="Bật/Tắt xem trước đường Tràn lề (Bleed)"
                        className={`p-1.5 rounded-lg border text-xs cursor-pointer ${
                          showBleedOverlay
                            ? 'bg-indigo-50 border-indigo-400 text-indigo-700'
                            : 'bg-white border-slate-200 text-slate-400'
                        }`}
                      >
                        👁️
                      </button>
                    </div>
                  </div>
                )}

                {/* SL MỖI LOẠI / SỐ TẤM DECAL (with ⌄ drawer toggle + live yield readout) */}
                <div className="flex flex-col gap-1">
                <div className="grid grid-cols-[88px_1fr] items-center gap-2">
                  <label className="text-[11px] font-bold text-slate-600">
                    {isV1StickerActive
                      ? v1IsSingleContourMode
                        ? 'SL MỖI LOẠI'
                        : 'SỐ TỜ / TRANG'
                      : stickerUnit === 'sheet'
                      ? 'SỐ TẤM DECAL'
                      : 'SL MỖI LOẠI'}
                  </label>
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      value={stickerQtyInput}
                      onChange={(e) => {
                        const val = e.target.value;
                        setStickerQtyInput(val);
                        const trimmed = val.trim();
                        if (!trimmed || trimmed === '0') {
                          setStickerAutoFillSheet(true);
                          if (isV1StickerActive) {
                            if (v1IsSingleContourMode) {
                              setV1PageRunCounts({});
                            } else {
                              const resetRuns = {};
                              for (const pg of v1SelectedPages) resetRuns[pg.pageNum] = 1;
                              setV1PageRunCounts(resetRuns);
                            }
                          }
                        } else {
                          const n = parseInt(trimmed, 10);
                          if (n > 0) {
                            setStickerAutoFillSheet(false);
                            if (isV1StickerActive) {
                              const nextRuns = {};
                              for (const pg of v1SelectedPages) nextRuns[pg.pageNum] = n;
                              setV1PageRunCounts(nextRuns);
                            } else {
                              setGangItems((prev) => prev.map((it) => ({ ...it, quantity: n })));
                            }
                          }
                        }
                      }}
                      placeholder={isV1StickerActive ? 'Mặc định: 1 tờ/trang' : 'Trống = Tự lấp đầy tờ'}
                      className="flex-1 min-w-0 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-800"
                    />
                    <button
                      onClick={() => setShowStickerQtyTable((v) => !v)}
                      title="Mở bảng chỉnh số lượng riêng từng mẫu / từng trang"
                      className="px-2 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 text-xs cursor-pointer shrink-0"
                    >
                      {showStickerQtyTable ? '⌃' : '⌄'}
                    </button>
                  </div>
                </div>
                {stickerYieldMetrics.perSheet > 0 && (
                  <div
                    data-testid="sticker-yield-inline-summary"
                    className="flex items-center justify-between gap-1.5 text-[10px] font-mono bg-[#F8FAFC] border border-slate-200 rounded-md px-2 py-1 text-slate-700"
                  >
                    <span>
                      <strong className="text-[#087F5B]">{stickerYieldMetrics.perSheet}</strong> tem/tờ
                    </span>
                    <span>
                      In <strong>{stickerYieldMetrics.sheetsNeeded}</strong> tờ
                    </span>
                    <span>
                      Dư <strong className={stickerYieldMetrics.spare > 0 ? 'text-amber-700' : 'text-slate-500'}>{stickerYieldMetrics.spare}</strong> tem
                    </span>
                  </div>
                )}
                </div>

                {showStickerQtyTable && isV1StickerActive && v1SelectedPages.length > 0 && (
                  <div
                    data-testid="v1-per-sticker-sku-list"
                    className="bg-slate-50 border border-slate-200 rounded-xl p-2 flex flex-col gap-1.5"
                  >
                    <div className="flex items-center justify-between gap-1.5 text-[10px] text-slate-600 font-semibold">
                      <span>
                        {v1IsSingleContourMode
                          ? `Từng mẫu tem (${v1ActivePages.length}/${v1SelectedPages.length} bật):`
                          : `Số tờ từng trang (${v1SelectedPages.length} trang):`}
                      </span>
                      <span className="font-mono text-[#087F5B]">
                        Tổng: {plan.summary?.physicalSheets || v1ActivePages.length} tờ
                      </span>
                    </div>
                    {v1SelectedPages.length > 1 && (
                      <div className="grid grid-cols-2 gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            setCollation('stepAndRepeat');
                            setStickerAutoFillSheet(true);
                            setV1RepeatCompleteSets(false);
                            setSelectedImpositionOptionId(null);
                          }}
                          className={`px-1.5 py-1 rounded border text-[9.5px] font-bold cursor-pointer transition-colors ${
                            collation === 'stepAndRepeat'
                              ? 'bg-[#087F5B] text-white border-[#087F5B]'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-[#DDF5EC]'
                          }`}
                        >
                          1 mẫu/tờ (S&amp;R)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCollation('sequential');
                            setSelectedImpositionOptionId(null);
                          }}
                          className={`px-1.5 py-1 rounded border text-[9.5px] font-bold cursor-pointer transition-colors ${
                            collation !== 'stepAndRepeat'
                              ? 'bg-[#087F5B] text-white border-[#087F5B]'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-[#DDF5EC]'
                          }`}
                        >
                          Trộn nhiều mẫu (N-Up)
                        </button>
                      </div>
                    )}
                    <div className="flex flex-col gap-1 max-h-48 overflow-y-auto pr-0.5">
                    {v1SelectedPages.map((vpg, idx) => {
                      const isDisabled = Boolean(v1DisabledPageNums[vpg.pageNum]);
                      const firstBbox = vpg.contoursMm?.[0]?.bboxMm;
                      const dimLabel =
                        firstBbox && firstBbox.w > 0 && firstBbox.h > 0
                          ? `${Number(firstBbox.w).toFixed(0)}×${Number(firstBbox.h).toFixed(0)}mm`
                          : `${vpg.contoursMm?.length || 0} tem`;
                      const curVal = v1PageRunCounts[vpg.pageNum] ?? 1;
                      return (
                      <div
                        key={`v1-qty-${vpg.pageNum}`}
                        className={`flex items-center justify-between gap-1 text-[11px] rounded-lg px-1.5 py-1 border ${
                          isDisabled
                            ? 'bg-slate-100/80 border-slate-200 text-slate-400'
                            : 'bg-white border-slate-200 text-slate-700'
                        }`}
                      >
                        {v1SelectedPages.length > 1 && (
                          <input
                            type="checkbox"
                            checked={!isDisabled}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setV1DisabledPageNums((prev) => {
                                const next = { ...prev, [vpg.pageNum]: !checked };
                                const remaining = v1SelectedPages.filter((p) => !next[p.pageNum]).length;
                                return remaining >= 1 ? next : prev;
                              });
                            }}
                            title={isDisabled ? 'Bật lại mẫu tem này' : 'Tạm ẩn mẫu tem này khỏi bài bình'}
                            className="accent-[#087F5B] shrink-0 cursor-pointer"
                          />
                        )}
                        <span className="truncate font-semibold flex-1 min-w-0">
                          {vpg.label || `Tem #${idx + 1}`}{' '}
                          <span className="text-[9.5px] font-mono text-slate-400 font-normal">({dimLabel})</span>
                        </span>
                        {smartClusterMode === CLUSTER_MODES.BY_ORDER && (
                          <input
                            type="text"
                            value={orderIdByPage[vpg.pageNum] ?? 'DON-01'}
                            onChange={(e) => {
                              const val = e.target.value;
                              setOrderIdByPage((prev) => ({ ...prev, [vpg.pageNum]: val }));
                            }}
                            title="Mã đơn hàng để chia cụm sản xuất"
                            placeholder="DON-01"
                            className="w-14 bg-white border border-indigo-300 rounded px-1 py-0.5 text-[10px] font-mono font-bold text-indigo-800"
                          />
                        )}
                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            disabled={isDisabled || curVal <= 1}
                            onClick={() => {
                              setStickerAutoFillSheet(false);
                              setV1PageRunCounts((prev) => ({
                                ...prev,
                                [vpg.pageNum]: Math.max(1, (prev[vpg.pageNum] ?? 1) - 1),
                              }));
                            }}
                            className="w-5 h-5 rounded border border-slate-200 bg-slate-50 hover:bg-slate-200 text-slate-700 font-bold text-xs flex items-center justify-center cursor-pointer disabled:opacity-35"
                          >
                            −
                          </button>
                          <input
                            type="number"
                            min="1"
                            disabled={isDisabled}
                            value={curVal}
                            onChange={(e) => {
                              const n = Math.max(1, parseInt(e.target.value, 10) || 1);
                              setStickerAutoFillSheet(false);
                              setV1PageRunCounts((prev) => ({ ...prev, [vpg.pageNum]: n }));
                            }}
                            className="w-11 bg-white border border-slate-300 rounded px-1 py-0.5 text-[11px] font-mono text-center font-bold text-[#087F5B]"
                          />
                          <button
                            type="button"
                            disabled={isDisabled}
                            onClick={() => {
                              setStickerAutoFillSheet(false);
                              setV1PageRunCounts((prev) => ({
                                ...prev,
                                [vpg.pageNum]: (prev[vpg.pageNum] ?? 1) + 1,
                              }));
                            }}
                            className="w-5 h-5 rounded border border-slate-200 bg-slate-50 hover:bg-slate-200 text-slate-700 font-bold text-xs flex items-center justify-center cursor-pointer disabled:opacity-35"
                          >
                            +
                          </button>
                        </div>
                      </div>
                      );
                    })}
                    </div>
                  </div>
                )}

                {showStickerQtyTable && !isV1StickerActive && gangItems.length > 0 && (
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-2 flex flex-col gap-1.5 max-h-36 overflow-y-auto">
                    <div className="flex items-center justify-between text-[10px] text-slate-500 font-semibold">
                      <span>Số lượng in từng mẫu:</span>
                      <label className="flex items-center gap-1 text-[#087F5B] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={stickerAutoFillSheet}
                          onChange={(e) => setStickerAutoFillSheet(e.target.checked)}
                          className="accent-[#087F5B]"
                        />
                        Tự lấp đầy khoảng trống cuối tờ
                      </label>
                    </div>
                    {gangItems.map((it, idx) => (
                      <div key={it.id} className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="truncate text-slate-700 font-medium">
                          #{idx + 1}. {it.name}
                        </span>
                        <input
                          type="number"
                          min="1"
                          value={it.quantity}
                          onChange={(e) => updateItemQuantity(idx, e.target.value)}
                          className="w-16 bg-white border border-slate-300 rounded px-1.5 py-0.5 text-[11px] font-mono text-right font-bold text-[#087F5B]"
                        />
                      </div>
                    ))}
                  </div>
                )}

                {stickerShape === 'rect' && (
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-[11px] text-slate-600">Bo góc tem (mm):</label>
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      value={cornerRadiusMm}
                      onChange={(e) => setCornerRadiusMm(Math.max(0, parseFloat(e.target.value) || 0))}
                      className="w-16 bg-white border border-slate-200 rounded px-2 py-0.5 text-xs font-mono text-right"
                    />
                  </div>
                )}
                  </>
                )}

                {/* Tab Nâng cao — hiển thị trực tiếp 3 nhóm chuyên sâu (không lồng thêm nút mở rộng thừa) */}
                {inspectorTab === 'advanced' && (
                  <div className="flex flex-col gap-2.5 bg-slate-50/70 border border-slate-200/90 rounded-xl p-2.5">
                    {/* Sub-accordion 1: 🎯 MÁY BẾ & BOONG ĐỊNH VỊ (1 luồng duy nhất) */}
                    <div data-testid="diecut-sop-card" className="bg-white border border-slate-200 rounded-xl p-2 flex flex-col gap-2">
                      <button
                        onClick={() =>
                          setOpenStickerSubSection((s) => (s === 'pont' ? null : 'pont'))
                        }
                        className="w-full flex items-center justify-between text-[11px] font-extrabold text-indigo-900 cursor-pointer"
                      >
                        <span>🎯 MÁY BẾ &amp; BOONG ĐỊNH VỊ</span>
                        <span>{openStickerSubSection === 'pont' ? '⌄' : '›'}</span>
                      </button>
                      {openStickerSubSection === 'pont' && (
                        <div className="flex flex-col gap-2.5 pt-1.5 border-t border-slate-100">
                          {/* Bước 1: Chọn hệ máy bế */}
                          <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between gap-1.5">
                              <label className="text-[10px] font-bold text-slate-500 uppercase">1. Hệ máy bế</label>
                              <span className="px-1.5 py-0.5 rounded bg-[#DDF5EC] text-[#064E3B] text-[9.5px] font-bold">
                                {sopMachineId === 'graphtec_sop' ? 'Graphtec' : sopMachineId === 'avitech_sop' ? 'Máy KTS' : 'Tùy chỉnh'}
                              </span>
                            </div>
                            <div className="grid grid-cols-1 gap-1.5">
                              <button
                                type="button"
                                data-testid="sop-btn-avitech"
                                onClick={() => applyMachineChoice('avitech')}
                                className={`w-full px-2.5 py-1.5 rounded-lg border text-left transition-all cursor-pointer flex items-center justify-between gap-1.5 ${
                                  sopMachineId === 'avitech_sop'
                                    ? 'bg-[#087F5B] text-white border-[#087F5B] shadow-2xs'
                                    : 'bg-white hover:bg-[#DDF5EC]/60 text-slate-800 border-slate-200 hover:border-[#087F5B]/50'
                                }`}
                              >
                                <div className="min-w-0">
                                  <div className="text-[11px] font-bold leading-tight">Máy KTS (Lợi tem)</div>
                                  <div className={`text-[9.5px] leading-tight mt-0.5 ${sopMachineId === 'avitech_sop' ? 'text-white/85' : 'text-slate-500'}`}>
                                    Lề 8/8/8/8mm · Vùng in {Math.max(0, Math.round(activeSheetW - 16))}×{Math.max(0, Math.round(activeSheetH - 16))}mm
                                  </div>
                                </div>
                                <span className={`text-[9.5px] font-mono px-1.5 py-0.5 rounded whitespace-nowrap shrink-0 ${sopMachineId === 'avitech_sop' ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'}`}>
                                  Khoét 90°
                                </span>
                              </button>
                              <button
                                type="button"
                                data-testid="sop-btn-graphtec"
                                onClick={() => applyMachineChoice('graphtec')}
                                className={`w-full px-2.5 py-1.5 rounded-lg border text-left transition-all cursor-pointer flex items-center justify-between gap-1.5 ${
                                  sopMachineId === 'graphtec_sop'
                                    ? 'bg-[#087F5B] text-white border-[#087F5B] shadow-2xs'
                                    : 'bg-white hover:bg-[#DDF5EC]/60 text-slate-800 border-slate-200 hover:border-[#087F5B]/50'
                                }`}
                              >
                                <div className="min-w-0">
                                  <div className="text-[11px] font-bold leading-tight">Máy Graphtec (ARMS)</div>
                                  <div className={`text-[9.5px] leading-tight mt-0.5 ${sopMachineId === 'graphtec_sop' ? 'text-white/85' : 'text-slate-500'}`}>
                                    Lề 15/15/15/25mm · Vùng in {Math.max(0, Math.round(activeSheetW - 30))}×{Math.max(0, Math.round(activeSheetH - 40))}mm
                                  </div>
                                </div>
                                <span className={`text-[9.5px] font-mono px-1.5 py-0.5 rounded whitespace-nowrap shrink-0 ${sopMachineId === 'graphtec_sop' ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'}`}>
                                  5 layer
                                </span>
                              </button>
                            </div>
                            {sopMachineId === 'graphtec_sop' && (
                              <div
                                data-testid="graphtec-margin-level-pills"
                                className="flex flex-col gap-1 bg-slate-50 border border-[#087F5B]/20 rounded-lg px-2 py-1.5"
                              >
                                <span className="text-[10px] font-bold text-slate-600">Mức lề Graphtec (Trên/Đáy):</span>
                                <div className="grid grid-cols-3 gap-1">
                                  {[
                                    { id: 'tight', top: 12, bottom: 20, label: 'Gọn 12/20' },
                                    { id: 'standard', top: 15, bottom: 25, label: 'Chuẩn 15/25' },
                                    { id: 'safe', top: 22, bottom: 32, label: 'An toàn 22/32' },
                                  ].map((lv) => {
                                    const isLvActive =
                                      Math.abs(Number(marginTop) - lv.top) < 0.5 &&
                                      Math.abs(Number(marginBottom) - lv.bottom) < 0.5;
                                    return (
                                      <button
                                        key={lv.id}
                                        type="button"
                                        data-testid={`graphtec-margin-pill-${lv.id}`}
                                        onClick={() => applyGraphtecMarginLevel(lv.id)}
                                        className={`px-1 py-1 rounded text-[9.5px] font-mono font-bold whitespace-nowrap text-center border transition-colors cursor-pointer ${
                                          isLvActive
                                            ? 'bg-[#087F5B] text-white border-[#087F5B]'
                                            : 'bg-white hover:bg-[#DDF5EC]/70 text-slate-700 border-slate-200 hover:border-[#087F5B]/50'
                                        }`}
                                      >
                                        {lv.label}
                                      </button>
                                    );
                                  })}
                                </div>
                                <div className="text-[9.5px] leading-snug text-amber-800 bg-amber-50/90 border border-amber-200/80 rounded px-1.5 py-1">
                                  Vùng in thực tế: <span className="font-mono font-bold">{Math.max(0, Math.round(activeSheetW - Number(marginLeft) - Number(marginRight)))}×{Math.max(0, Math.round(activeSheetH - Number(marginTop) - Number(marginBottom)))}mm</span> (chừa đáy {marginBottom}mm kẹp bánh tỳ).
                                </div>
                              </div>
                            )}
                          </div>

                          {/* Bước 2: Boong định vị (1 nơi chỉnh duy nhất) */}
                          <div className="flex flex-col gap-1.5 pt-1 border-t border-slate-100">
                            <label className="text-[10px] font-bold text-slate-500 uppercase">2. Boong định vị</label>
                            <MarkShapePicker
                              value={pontType}
                              onChange={(nextPont) => {
                                setPontType(nextPont);
                                const nextProfileId =
                                  nextPont === 'circle5mm' || nextPont === 'circleHollow'
                                    ? 'cn_circle'
                                    : nextPont === 'square'
                                      ? 'cn_square'
                                      : nextPont === 'graphtec'
                                        ? 'sheet_l_inward'
                                        : nextPont === 'graphtecType2'
                                          ? 'graphtec_arms_t2'
                                          : 'custom';
                                setMachineProfileId(nextProfileId);
                                const prof = getMachineProfile(nextProfileId);
                                if (prof) {
                                  setPontSizeMm(prof.markSizeMm);
                                  setPontMarginMm(Math.max(prof.minMarkInsetMm ?? 7, prof.defaultMarkInsetMm ?? 10));
                                }
                              }}
                            />
                            {(pontType === 'graphtec' || pontType === 'graphtecType2') && (
                              <button
                                type="button"
                                onClick={() => {
                                  const nextPont = pontType === 'graphtec' ? 'graphtecType2' : 'graphtec';
                                  setPontType(nextPont);
                                  setMachineProfileId(nextPont === 'graphtecType2' ? 'graphtec_arms_t2' : 'sheet_l_inward');
                                }}
                                className="mt-0.5 px-2 py-1 rounded-lg bg-slate-100 hover:bg-emerald-50 border border-slate-200 hover:border-emerald-300 text-[10px] font-bold text-slate-700 hover:text-emerald-800 cursor-pointer transition-colors"
                              >
                                ⇄ Lật hướng boong ({pontType === 'graphtec' ? 'sang Type 2: ┘ └ ┐ ┌' : 'sang Type 1: ┌ ┐ └ ┘'})
                              </button>
                            )}
                          </div>
                          {activeMachineProfile && (
                            <div
                              data-testid="machine-profile-info-badge"
                              className="rounded-lg bg-slate-50 border border-slate-200 px-2 py-1.5 text-[10px] text-slate-600 flex flex-col gap-0.5"
                            >
                              <div>
                                <span className="font-bold text-slate-700">Nét boong:</span>{' '}
                                <span className="font-mono font-semibold">{activeMachineProfile.strokeMm ?? 1}mm</span>
                                {' · '}
                                <span className="font-bold text-slate-700">Lề đặt tối thiểu:</span>{' '}
                                <span className="font-mono font-semibold">{activeMachineProfile.minMarkInsetMm ?? 7}mm</span>
                                {' (mặc định '}
                                <span className="font-mono">{activeMachineProfile.defaultMarkInsetMm ?? 10}mm</span>)
                              </div>
                              {activeMachineProfile.safeMarginsMm && (() => {
                                const liveM = parametricMarkLayout?.marginsMm || activeMachineProfile.safeMarginsMm;
                                return (
                                  <div>
                                    <span className="font-bold text-slate-700">Vùng an toàn:</span>{' '}
                                    {liveM.left === liveM.right
                                      ? `Trái/Phải ${liveM.left}mm`
                                      : `Trái ${liveM.left}mm · Phải ${liveM.right}mm`}
                                    {` · Trên ${liveM.top}mm · Dưới ${liveM.bottom}mm`}
                                    {safeZoneCornerStyle === SAFE_ZONE_CORNER_STYLES.CHAMFER_45 && activeMachineProfile.safeMarginsMm.cornerChamferMm > 0 ? ' (vát góc 45°)' : ''}
                                  </div>
                                );
                              })()}
                            </div>
                          )}
                          <div className="flex flex-col gap-1">
                            <label className="text-[10px] font-bold text-slate-500">Màu boong theo chất liệu decal</label>
                            <select
                              value={markColorMode}
                              onChange={(e) => setMarkColorMode(e.target.value)}
                              className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-semibold"
                            >
                              <option value={MARK_COLOR_MODES.STANDARD_K100}>Tiêu chuẩn (Đen K100)</option>
                              <option value={MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK}>
                                Tương phản cao (Nền đen – Boong đỏ — decal 7 màu / xi / Kraft)
                              </option>
                            </select>
                          </div>
                          {isV1StickerActive && (
                            <label className="flex items-start gap-2 text-[11px] text-slate-700 cursor-pointer leading-snug">
                              <input
                                type="checkbox"
                                className="accent-[#087F5B] mt-0.5 shrink-0"
                                checked={requireSpotCutContour}
                                onChange={(e) => setRequireSpotCutContour(e.target.checked)}
                              />
                              <span>
                                Xuất Spot Color <span className="font-mono font-bold text-rose-700">CutContour</span> trên đường bế
                              </span>
                            </label>
                          )}
                          <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between gap-1">
                              <label className="text-[10px] font-bold text-slate-500">
                                Kiểu vùng an toàn (Vung In)
                              </label>
                              <span className="text-[10px] font-semibold text-[#087F5B]">
                                {safeZoneCornerStyle === SAFE_ZONE_CORNER_STYLES.CHAMFER_45
                                  ? 'Vát chéo 45°'
                                  : safeZoneCornerStyle === SAFE_ZONE_CORNER_STYLES.NOTCH_90
                                  ? 'Khoét bậc 90°'
                                  : 'Chữ nhật'}
                              </span>
                            </div>
                            <SafeZoneCornerPicker
                              value={safeZoneCornerStyle}
                              onChange={setSafeZoneCornerStyle}
                            />
                            <label className="flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer mt-0.5">
                              <input
                                type="checkbox"
                                className="accent-[#ec008c]"
                                checked={showSafeZoneOverlay}
                                onChange={(e) => setShowSafeZoneOverlay(e.target.checked)}
                              />
                              Hiển thị khung Vung In (tự ẩn khi xuất)
                            </label>
                          </div>
                          {parametricMarkLayout && (
                            <div
                              data-testid="parametric-mark-summary-badge"
                              className="rounded-lg bg-pink-50/70 border border-pink-200 px-2 py-1.5 text-[10px] text-slate-700 flex flex-col gap-0.5"
                            >
                              <div>
                                <span className="font-bold text-pink-900">Tham số boong động:</span>{' '}
                                <span className="font-mono">
                                  L/R {parametricMarkLayout.marginsMm?.left ?? parametricMarkLayout.safeMarginsMm?.left ?? 10}mm
                                  {' · '}T {parametricMarkLayout.marginsMm?.top ?? parametricMarkLayout.safeMarginsMm?.top ?? 10}mm
                                  {' · '}B {parametricMarkLayout.marginsMm?.bottom ?? parametricMarkLayout.safeMarginsMm?.bottom ?? 10}mm
                                </span>
                              </div>
                              <div>
                                <span className="font-mono">
                                  Nét {parametricMarkLayout.strokeMm ?? 1} mm · Quiet zone ≥ {parametricMarkLayout.quietZoneMm ?? 4} mm
                                </span>
                                {parametricSafeZoneStats && parametricSafeZoneStats.total > 0 && (
                                  <span
                                    className={
                                      parametricSafeZoneStats.clashingCount > 0
                                        ? ' ml-1.5 font-bold text-rose-700'
                                        : ' ml-1.5 font-semibold text-emerald-700'
                                    }
                                  >
                                    {parametricSafeZoneStats.clashingCount > 0
                                      ? `· ⚠️ ${parametricSafeZoneStats.clashingCount} tem chạm góc boong`
                                      : '· ✓ 0 tem chạm góc boong'}
                                  </span>
                                )}
                              </div>
                            </div>
                          )}
                          {sopMachineId === 'avitech_sop' && (
                            <div
                              data-testid="avitech-inset-pills"
                              className="flex flex-col gap-1 bg-slate-50 border border-[#087F5B]/20 rounded-lg px-2 py-1.5"
                            >
                              <span className="text-[10px] font-bold text-slate-600">Chọn nhanh lùi boong Máy KTS:</span>
                              <div className="grid grid-cols-3 gap-1">
                                {[
                                  { mm: 7, label: '7mm (32×33)' },
                                  { mm: 8, label: '8mm' },
                                  { mm: 10, label: '10mm (32×36)' },
                                ].map((pill) => {
                                  const isActive = Math.abs(Number(pontMarginMm) - pill.mm) < 0.05;
                                  return (
                                    <button
                                      key={pill.mm}
                                      type="button"
                                      data-testid={`avitech-inset-pill-${pill.mm}`}
                                      onClick={() => setPontMarginMm(pill.mm)}
                                      className={`px-1 py-1 rounded text-[9.5px] font-mono font-bold whitespace-nowrap text-center border transition-colors cursor-pointer ${
                                        isActive
                                          ? 'bg-[#087F5B] text-white border-[#087F5B]'
                                          : 'bg-white hover:bg-[#DDF5EC]/70 text-slate-700 border-slate-200 hover:border-[#087F5B]/50'
                                      }`}
                                    >
                                      {pill.label}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                          <div className="grid grid-cols-2 gap-2">
                            <div className="flex flex-col gap-0.5">
                              <label className="text-[10px] text-slate-500">Lề đặt boong (mm)</label>
                              <input
                                type="number"
                                min={Math.max(7, activeMachineProfile?.minMarkInsetMm ?? 7)}
                                value={pontMarginMm}
                                onChange={(e) =>
                                  setPontMarginMm(
                                    Math.max(
                                      7,
                                      activeMachineProfile?.minMarkInsetMm ?? 7,
                                      parseFloat(e.target.value) || 10
                                    )
                                  )
                                }
                                className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                              />
                            </div>
                            <div className="flex flex-col gap-0.5">
                              <label className="text-[10px] text-slate-500">Kích thước boong (mm)</label>
                              <input
                                type="number"
                                min="3"
                                max="15"
                                value={pontSizeMm}
                                onChange={(e) => setPontSizeMm(Math.max(3, parseFloat(e.target.value) || 5))}
                                className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                              />
                            </div>
                          </div>
                          {!isV1StickerActive && (
                            <label className="flex items-center gap-2 text-[11px] text-slate-600 cursor-pointer">
                              <input
                                type="checkbox"
                                className="accent-[#087F5B]"
                                checked={avoidCornerMarks}
                                onChange={(e) => setAvoidCornerMarks(e.target.checked)}
                              />
                              Tránh vùng góc boong (nhét thêm tem dải giữa)
                            </label>
                          )}
                          {isV1StickerActive && (
                            <label className="flex items-start gap-2 border-t border-slate-100 pt-1.5 text-[11px] text-slate-700">
                              <input
                                type="checkbox"
                                className="mt-0.5 accent-[#087F5B]"
                                checked={!v1RepeatCompleteSetsActive && v1BleedPolicy === 'allow_overlap'}
                                disabled={v1RepeatCompleteSetsActive}
                                onChange={(event) => {
                                  const allow = event.target.checked;
                                  setV1BleedPolicy(allow ? 'allow_overlap' : 'strict');
                                  setV1BleedOverlapConfirmed(allow);
                                  setV1BleedOverlapJustification(allow ? 'Người dùng cho phép bleed chạm ở giấy bỏ' : '');
                                }}
                              />
                              <span>
                                Cho phép bleed chạm ở vùng giấy bỏ
                                {v1RepeatCompleteSetsActive && (
                                  <span className="block text-[10px] text-slate-500">Nhân bộ đang giữ khe bleed riêng.</span>
                                )}
                                {!v1RepeatCompleteSetsActive && !v1PlanLoading &&
                                  v1BleedPolicy === 'strict' && v1PlanState?.uiParams?.bleedPolicy === 'allow_overlap' && (
                                    <span className="block text-[10px] text-slate-500">Kiểu xếp hiện tại đã cho phép bleed giao nhẹ ở giấy bỏ.</span>
                                  )}
                              </span>
                            </label>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Sub-accordion 2: 🏷️ THÔNG TIN LỆNH IN & SLUG (gộp Slug, Thanh canh giấy, Chất liệu Decal, Checklist & Mã đơn) */}
                    <div data-testid="print-order-info-details" className="bg-white border border-slate-200 rounded-xl p-2 flex flex-col gap-2">
                      <button
                        onClick={() =>
                          setOpenStickerSubSection((s) => (s === 'report' ? null : 'report'))
                        }
                        className="w-full flex items-center justify-between text-[11px] font-extrabold text-indigo-900 cursor-pointer"
                      >
                        <span>🏷️ THÔNG TIN LỆNH IN &amp; SLUG</span>
                        <span>{openStickerSubSection === 'report' ? '⌄' : '›'}</span>
                      </button>
                      {openStickerSubSection === 'report' && (
                        <div className="flex flex-col gap-2 pt-1.5 border-t border-slate-100 text-[11px] text-slate-600">
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              className="accent-[#087F5B]"
                              checked={showSlugLine}
                              onChange={(e) => setShowSlugLine(e.target.checked)}
                            />
                            In dòng thông tin bài in (Slug Line) {isV1StickerActive ? 'ở đỉnh giữa tờ' : 'ở chân tờ'}
                          </label>
                          {isV1StickerActive && (
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input
                                type="checkbox"
                                className="accent-[#087F5B]"
                                checked={showPaperGuides}
                                onChange={(e) => setShowPaperGuides(e.target.checked)}
                              />
                              Thanh canh giấy (Paper Guides) ở 4 mép tờ
                            </label>
                          )}
                          <div className="flex flex-col gap-1.5 pt-1.5 border-t border-slate-100">
                            <div className="flex items-center justify-between gap-1.5">
                              <label className="text-[10.5px] font-bold text-slate-700">Chất liệu Decal</label>
                              <span
                                data-testid="sop-label-area-pill"
                                className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold ${
                                  sopMachineId === 'avitech_sop' &&
                                  sopEvaluation.labelAreaCm2 < SOP_CONSTANTS.AVITECH_MIN_AREA_CM2
                                    ? 'bg-amber-100 text-amber-900 border border-amber-300'
                                    : 'bg-[#DDF5EC] text-[#064E3B]'
                                }`}
                              >
                                Diện tích nhãn: {sopEvaluation.labelAreaCm2} cm²
                              </span>
                            </div>
                            <select
                              data-testid="sop-decal-select"
                              value={decalSubstrateId}
                              onChange={(e) => handleDecalSubstrateChange(e.target.value)}
                              className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs font-semibold text-slate-800"
                            >
                              {DECAL_SUBSTRATE_PRESETS.map((dec) => (
                                <option key={dec.id} value={dec.id}>
                                  {dec.labelVi}
                                </option>
                              ))}
                            </select>
                            {activeDecalPreset?.requiresWhiteUnderbaseHint && (
                              <div className="text-[10px] text-sky-900 bg-sky-50 border border-sky-200 rounded-md px-2 py-1">
                                💡 <strong>{activeDecalPreset.labelVi}:</strong> Lưu ý kiểm tra lớp lót mực trắng (White Underbase) cho vùng thiết kế cần giữ màu chuẩn.
                              </div>
                            )}
                            <label className="flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer">
                              <input
                                type="checkbox"
                                className="accent-[#087F5B]"
                                checked={sopHasBorderNearCut}
                                onChange={(e) => setSopHasBorderNearCut(e.target.checked)}
                              />
                              <span>Nhãn có viền sát đường bế</span>
                            </label>
                            {(singleCut1Dao || stickerShape === 'rect') && (
                              <label className="flex items-center gap-2 text-[11px] text-slate-700 cursor-pointer">
                                <input
                                  type="checkbox"
                                  className="accent-[#087F5B]"
                                  checked={sopSameBgOrWhiteBg}
                                  onChange={(e) => setSopSameBgOrWhiteBg(e.target.checked)}
                                />
                                <span>Cùng 1 màu nền / nền trắng</span>
                              </label>
                            )}
                          </div>

                          {Array.isArray(sopEvaluation.warnings) && sopEvaluation.warnings.length > 0 && (
                            <div
                              data-testid="sop-warnings-box"
                              className="rounded-lg border border-amber-300 bg-amber-50/95 p-2 flex flex-col gap-1.5 text-[10.5px] text-amber-950"
                            >
                              {sopEvaluation.warnings.map((w, wIdx) => {
                                const msgText =
                                  typeof w === 'string'
                                    ? w
                                    : w?.messageVi || w?.message || w?.detailVi || String(w);
                                return (
                                  <div key={w?.code || `sop-warn-${wIdx}`} className="flex items-start gap-1.5 leading-snug">
                                    <span className="font-bold text-amber-700 shrink-0">⚠</span>
                                    <span className="font-medium">{msgText}</span>
                                  </div>
                                );
                              })}
                              <div className="flex flex-wrap gap-1.5 pt-0.5">
                                {sopMachineId === 'avitech_sop' &&
                                  (sopEvaluation.labelAreaCm2 < SOP_CONSTANTS.AVITECH_MIN_AREA_CM2 ||
                                    sopHasBorderNearCut ||
                                    sopEvaluation.mustForceGraphtec) && (
                                    <button
                                      type="button"
                                      data-testid="sop-autofix-graphtec-btn"
                                      onClick={() => {
                                        applySopMachinePreset('graphtec_sop');
                                        if (sopEvaluation.mustForceHighContrastMark) {
                                          setMarkColorMode(MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK);
                                        }
                                      }}
                                      className="px-2.5 py-1 rounded-md bg-[#087F5B] hover:bg-[#064E3B] text-white text-[10.5px] font-bold cursor-pointer shadow-2xs transition-colors"
                                    >
                                      Chuyển sang Máy Graphtec
                                    </button>
                                  )}
                                {sopEvaluation.mustForceHighContrastMark &&
                                  markColorMode !== MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK && (
                                    <button
                                      type="button"
                                      onClick={() => setMarkColorMode(MARK_COLOR_MODES.HIGH_CONTRAST_RED_ON_BLACK)}
                                      className="px-2.5 py-1 rounded-md bg-[#087F5B] hover:bg-[#064E3B] text-white text-[10.5px] font-bold cursor-pointer shadow-2xs transition-colors"
                                    >
                                      Bật Nền đen – Boong đỏ
                                    </button>
                                  )}
                                {!singleCut1Dao &&
                                  Math.min(Number(gutterX) || 0, Number(gutterY) || 0) <
                                    SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM && (
                                    <button
                                      type="button"
                                      data-testid="sop-autofix-gutter-btn"
                                      onClick={() => {
                                        setGutterX(SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM);
                                        setGutterY(SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM);
                                      }}
                                      className="px-2.5 py-1 rounded-md bg-amber-600 hover:bg-amber-700 text-white text-[10.5px] font-bold cursor-pointer shadow-2xs transition-colors"
                                    >
                                      Đặt khe 2 dao = 2 mm
                                    </button>
                                  )}
                                {decalSubstrateId === 'decal_vo' && !effectiveSingleCut1Dao && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (stickerLayout === 'honeycomb' || stickerLayout === 'nesting') {
                                        handleStickerLayoutChange('optimal');
                                      }
                                      setSingleCut1Dao(true);
                                      setStraightGridCutlines1Dao(true);
                                      setGutterX(0);
                                      setGutterY(0);
                                    }}
                                    className="px-2.5 py-1 rounded-md bg-[#087F5B] hover:bg-[#064E3B] text-white text-[10.5px] font-bold cursor-pointer shadow-2xs transition-colors"
                                  >
                                    Bật bế 1 dao (khe 0 mm)
                                  </button>
                                )}
                                {effectiveSingleCut1Dao && !sopSameBgOrWhiteBg && decalSubstrateId !== 'decal_vo' && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSingleCut1Dao(false);
                                      setStraightGridCutlines1Dao(false);
                                      setGutterX(SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM);
                                      setGutterY(SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM);
                                    }}
                                    className="px-2.5 py-1 rounded-md bg-amber-600 hover:bg-amber-700 text-white text-[10.5px] font-bold cursor-pointer shadow-2xs transition-colors"
                                  >
                                    Chuyển sang 2 dao (khe 2 mm)
                                  </button>
                                )}
                              </div>
                            </div>
                          )}

                          {Array.isArray(sopEvaluation.checklist) && sopEvaluation.checklist.length > 0 && (
                            <div
                              data-testid="sop-5point-checklist"
                              className="rounded-lg border border-slate-200 bg-slate-50/80 p-2 flex flex-col gap-1"
                            >
                              <div className="text-[10px] font-extrabold text-slate-600 uppercase tracking-wide">
                                Checklist 5 Điểm Chuẩn Bế KTS
                              </div>
                              {sopEvaluation.checklist.map((item) => {
                                const icon =
                                  item.status === 'pass' ? '✓' : item.status === 'fail' ? '✕' : '⚠';
                                const toneCls =
                                  item.status === 'pass'
                                    ? 'text-[#087F5B] bg-[#DDF5EC]'
                                    : item.status === 'fail'
                                      ? 'text-rose-700 bg-rose-100'
                                      : 'text-amber-700 bg-amber-100';
                                return (
                                  <div
                                    key={item.id}
                                    title={item.detailVi || ''}
                                    className="flex items-center justify-between gap-1.5 text-[10.5px] py-0.5"
                                  >
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      <span
                                        className={`w-4 h-4 rounded-full font-extrabold text-[9.5px] flex items-center justify-center shrink-0 ${toneCls}`}
                                      >
                                        {icon}
                                      </span>
                                      <span className="text-slate-700 font-medium truncate">
                                        {item.labelVi}
                                      </span>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          <div
                            data-testid="sop-order-slug-box"
                            className="rounded-lg border border-slate-200 bg-slate-50/80 p-2 flex flex-col gap-1.5"
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-[10px] font-extrabold text-[#064E3B] uppercase tracking-wide">
                                Mã đơn &amp; Slug chuẩn xưởng
                              </span>
                              {customSlugText && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSopOrderCode('');
                                    setSopBrandCode('');
                                    setCustomSlugText('');
                                    setIsCustomSlugManual(false);
                                  }}
                                  className="text-[9.5px] font-semibold text-slate-400 hover:text-rose-600 cursor-pointer"
                                >
                                  Xóa
                                </button>
                              )}
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                              <input
                                type="text"
                                data-testid="sop-order-code-input"
                                value={sopOrderCode}
                                onChange={(e) => setSopOrderCode(e.target.value)}
                                placeholder="Mã đơn (VD: L2809.036)"
                                className="bg-white border border-slate-200 rounded-md px-2 py-1 text-[11px] font-mono text-slate-800 focus:outline-none focus:border-[#087F5B]"
                              />
                              <input
                                type="text"
                                data-testid="sop-brand-code-input"
                                value={sopBrandCode}
                                onChange={(e) => setSopBrandCode(e.target.value)}
                                placeholder="Mã KH (VD: NMST)"
                                className="bg-white border border-slate-200 rounded-md px-2 py-1 text-[11px] font-mono text-slate-800 focus:outline-none focus:border-[#087F5B]"
                              />
                            </div>
                            <input
                              type="text"
                              data-testid="sop-print-spec-input"
                              value={sopPrintSpec}
                              onChange={(e) => setSopPrintSpec(e.target.value)}
                              placeholder="Quy cách in (4m1s - ktp - 01 copy)"
                              className="bg-white border border-slate-200 rounded-md px-2 py-1 text-[11px] font-mono text-slate-700 focus:outline-none focus:border-[#087F5B]"
                            />
                            <input
                              type="text"
                              data-testid="sop-custom-slug-input"
                              value={customSlugText}
                              onChange={(e) => {
                                const val = e.target.value;
                                setCustomSlugText(val);
                                setIsCustomSlugManual(Boolean(val.trim()));
                              }}
                              placeholder="Slug in trên tờ (tự điền theo Mã đơn / Mã KH)..."
                              className="bg-white border border-slate-200 rounded-md px-2 py-1 text-[10.5px] font-mono text-[#087F5B] font-semibold focus:outline-none focus:border-[#087F5B]"
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Sub-accordion 3: 💾 XUẤT & LƯU FILE */}
                    <div className="bg-white border border-slate-200 rounded-xl p-2 flex flex-col gap-2">
                      <button
                        onClick={() =>
                          setOpenStickerSubSection((s) => (s === 'export' ? null : 'export'))
                        }
                        className="w-full flex items-center justify-between text-[11px] font-extrabold text-indigo-900 cursor-pointer"
                      >
                        <span>💾 XUẤT &amp; LƯU FILE</span>
                        <span>{openStickerSubSection === 'export' ? '⌄' : '›'}</span>
                      </button>
                      {openStickerSubSection === 'export' && (
                        <div className="flex flex-col gap-1.5 pt-1 border-t border-slate-100 text-[11px] text-slate-600">
                          <label className="flex items-center gap-2 font-semibold text-[#087F5B] cursor-pointer">
                            <input
                              type="checkbox"
                              className="accent-[#087F5B]"
                              checked={splitStickerPreview}
                              onChange={(e) => setSplitStickerPreview(e.target.checked)}
                            />
                            Tách xem song song Bài In + Khuôn Bế
                          </label>
                          {(stickerShape === 'rect' || isV1StickerActive) && (
                            <>
                              <label
                                className={`flex items-center gap-2 ${
                                  isNonOrthogonalStickerLayout
                                    ? 'opacity-60 cursor-not-allowed'
                                    : 'cursor-pointer'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  className="accent-[#087F5B]"
                                  disabled={isNonOrthogonalStickerLayout}
                                  checked={effectiveSingleCut1Dao}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    setSingleCut1Dao(checked);
                                    if (!checked) {
                                      setStraightGridCutlines1Dao(false);
                                      setGutterX((prev) =>
                                        Number(prev) < SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM
                                          ? SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM
                                          : prev
                                      );
                                      setGutterY((prev) =>
                                        Number(prev) < SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM
                                          ? SOP_CONSTANTS.MIN_TWO_KNIFE_GUTTER_MM
                                          : prev
                                      );
                                    }
                                  }}
                                />
                                Cắt 1 dao (Gộp nét trùng khi Gap = 0)
                              </label>
                              {isNonOrthogonalStickerLayout ? (
                                <div
                                  data-testid="straight-grid-1dao-disabled-hint"
                                  className="flex flex-col gap-1 rounded-md border border-amber-200 bg-amber-50/90 px-2 py-1.5 text-[10px] text-amber-900 leading-snug"
                                >
                                  <span>
                                    Bế 1 dao kẻ lưới thẳng chỉ dùng cho Lưới thẳng hàng; Tổ ong &amp; Lồng khớp bế rời từng con (2 dao ≥ 2mm)
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      handleStickerLayoutChange('optimal');
                                      setSingleCut1Dao(true);
                                      setStraightGridCutlines1Dao(true);
                                      setGutterX(0);
                                      setGutterY(0);
                                    }}
                                    className="self-start px-2 py-0.5 rounded bg-[#087F5B] hover:bg-[#064E3B] text-white font-bold cursor-pointer transition-colors"
                                  >
                                    Chuyển sang Lưới thẳng hàng (1 dao)
                                  </button>
                                </div>
                              ) : (
                                effectiveSingleCut1Dao && (
                                  <div className="flex flex-col gap-1 pl-4 border-l-2 border-emerald-200">
                                    <label className="flex items-center gap-2 cursor-pointer text-[11px] font-medium text-slate-700">
                                      <input
                                        type="checkbox"
                                        className="accent-[#087F5B]"
                                        checked={effectiveStraightGrid1Dao}
                                        onChange={(e) => {
                                          const checked = e.target.checked;
                                          setStraightGridCutlines1Dao(checked);
                                          if (checked) {
                                            setSingleCut1Dao(true);
                                            setGutterX(0);
                                            setGutterY(0);
                                          }
                                        }}
                                      />
                                      Kẻ lưới đường thẳng liên tục (1 dao — decal vỡ / tem vuông)
                                    </label>
                                    {effectiveStraightGrid1Dao && straightGridSummary && (
                                      <div
                                        data-testid="straight-grid-1dao-summary"
                                        className="text-[10px] font-mono bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-md px-2 py-1"
                                      >
                                        Lưới 1 dao: {straightGridSummary.segmentCount} đường thẳng liên tục (
                                        {straightGridSummary.verticalLines.length} dọc +{' '}
                                        {straightGridSummary.horizontalLines.length} ngang) · Giảm{' '}
                                        {straightGridSummary.savedDoubleCutEdges} nét cắt đúp
                                      </div>
                                    )}
                                  </div>
                                )
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {/* CÁCH CHIA CỤM (Cluster Splitting for long sheets) */}
                    {!isV1StickerActive && (
                      <div className="flex flex-col gap-1">
                        <label className="text-[10px] font-bold text-slate-600">CÁCH CHIA CỤM (CHỐNG LỆCH MÁY BẾ)</label>
                        <select
                          value={clusterSplit}
                          onChange={(e) => setClusterSplit(e.target.value)}
                          className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-800"
                        >
                          <option value="none">Không chia cụm (4 boong góc tờ)</option>
                          <option value="split2H">Chia 2 cụm Ngang (8 boong — Nửa trên &amp; Nửa dưới)</option>
                          <option value="split2V">Chia 2 cụm Dọc (8 boong — Trái &amp; Phải)</option>
                          <option value="split3H">Chia 3 cụm Ngang (12 boong — Khổ dài)</option>
                        </select>
                      </div>
                    )}

                    {/* CANH KHỐI SAU KHI XẾP */}
                    <div className="flex flex-col gap-1">
                      <label className="text-[10px] font-bold text-slate-600">CANH KHỐI SAU KHI XẾP</label>
                      <select
                        value={alignment}
                        onChange={(e) => setAlignment(e.target.value)}
                        className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-800"
                      >
                        <option value="center">Canh Giữa trung tâm</option>
                        <option value="top">Canh Đỉnh trên (Nhíp trên)</option>
                        <option value="bottom">Canh Đáy dưới (Nhíp dưới)</option>
                      </select>
                    </div>

                    {/* DẤU XÉN (TRIM MARKS) + Button ⚙️ to open Modal */}
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center justify-between">
                        <label className="text-[10px] font-bold text-slate-600">DẤU XÉN (TRIM MARKS)</label>
                        {!isV1StickerActive && (
                          <button
                            onClick={() => setShowTrimMarkModal(true)}
                            title="Tuỳ chỉnh kiểu và kích thước Dấu Xén"
                            className="text-xs text-slate-500 hover:text-[#087F5B] cursor-pointer font-bold px-1"
                          >
                            ⚙️ Tuỳ chỉnh
                          </button>
                        )}
                      </div>
                      <select
                        value={stickerTrimMarks}
                        onChange={(e) => setStickerTrimMarks(e.target.value)}
                        className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-800"
                      >
                        <option value="none">Không đánh dấu xén (Chỉ dùng Boong bế)</option>
                        <option value="guillotine">Xén thành phẩm (dao thẳng / Guillotine)</option>
                      </select>
                    </div>

                    {/* LƯU / TẢI / XÓA CẤU HÌNH MẪU V1 */}
                    {isV1StickerActive && (
                      <div className="bg-white border border-slate-200 rounded-xl p-2 flex flex-col gap-1.5">
                        <span className="text-[10px] font-extrabold text-slate-700">💾 CẤU HÌNH MẪU (PRESET)</span>
                        <div className="flex items-center gap-1">
                          <select
                            value={selectedV1PresetName}
                            onChange={(e) => handleLoadV1Preset(e.target.value)}
                            className="flex-1 min-w-0 bg-white border border-slate-200 rounded-lg px-2 py-1 text-[11px] text-slate-800"
                          >
                            <option value="">-- Chọn cấu hình mẫu ({v1Presets.length}) --</option>
                            {v1Presets.map((pr) => (
                              <option key={pr.name} value={pr.name}>
                                {pr.name}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={!selectedV1PresetName}
                            onClick={handleDeleteV1Preset}
                            title="Xóa cấu hình mẫu đang chọn"
                            className="px-2 py-1 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-[10px] font-bold cursor-pointer disabled:opacity-40 shrink-0"
                          >
                            🗑️ Xóa
                          </button>
                        </div>
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            value={v1PresetNameInput}
                            onChange={(e) => setV1PresetNameInput(e.target.value)}
                            placeholder="Tên cấu hình mẫu mới..."
                            className="flex-1 min-w-0 bg-white border border-slate-200 rounded-lg px-2 py-1 text-[11px] text-slate-800"
                          />
                          <button
                            type="button"
                            disabled={!v1PresetNameInput.trim()}
                            onClick={handleSaveV1Preset}
                            className="px-2 py-1 rounded-lg bg-[#087F5B] hover:bg-[#0f5440] text-white text-[10px] font-bold cursor-pointer disabled:opacity-40 shrink-0"
                          >
                            Lưu mẫu
                          </button>
                        </div>
                        <div className="flex items-center gap-1 pt-1 border-t border-slate-100">
                          <input
                            ref={v1PresetImportRef}
                            type="file"
                            accept=".json,application/json"
                            onChange={handleImportV1PresetsJson}
                            className="hidden"
                          />
                          <button
                            type="button"
                            disabled={v1Presets.length === 0}
                            onClick={handleExportV1PresetsJson}
                            title="Xuất tất cả cấu hình mẫu ra file .json"
                            className="flex-1 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-[10px] font-bold cursor-pointer disabled:opacity-40"
                          >
                            ⬇️ Xuất .json
                          </button>
                          <button
                            type="button"
                            onClick={() => v1PresetImportRef.current?.click()}
                            title="Nhập cấu hình mẫu từ file .json"
                            className="flex-1 py-1 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-[#064E3B] text-[10px] font-bold cursor-pointer"
                          >
                            ⬆️ Nhập .json
                          </button>
                        </div>
                        {v1PresetImportNote && (
                          <div className="text-[9.5px] font-semibold text-emerald-700">{v1PresetImportNote}</div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Color-Coded Pastel Mini-Map Preview Card (Tab Cơ bản) */}
                {inspectorTab === 'basic' && plan.sheets.length > 0 && (
                  <div className="rounded-2xl border border-slate-200 bg-[#FAFBF9] p-3 flex flex-col items-center gap-2 mt-1">
                    {stickerUnit === 'sheet' ? (
                      <div className="text-center flex flex-col gap-0.5 text-[11px]">
                        <div className="font-semibold text-slate-700">
                          {plan.sheets.length} bố cục · Đã xếp{' '}
                          <span className="font-bold text-[#087F5B]">
                            {plan.summary.totalPlacedItems || plan.summary.itemsPerSheet}/
                            {Math.max(plan.summary.totalNeededItems || 1, plan.summary.totalPlacedItems || 1)}
                          </span>{' '}
                          tem
                        </div>
                        <div className="text-slate-600">
                          Đã xếp: <strong className="text-slate-900">{plan.summary.itemsPerSheet}</strong> tem/tờ · Cần in:{' '}
                          <strong className="text-indigo-700">{plan.summary.physicalSheets}</strong> tờ
                        </div>
                        <div className="text-slate-600">
                          Tem thành phẩm:{' '}
                          <strong className="text-[#087F5B] font-mono">
                            {plan.summary.trimW.toFixed(1)} × {plan.summary.trimH.toFixed(1)} mm
                          </strong>
                        </div>
                      </div>
                    ) : (
                      <div className="text-xs font-semibold text-slate-700">
                        Sức chứa:{' '}
                        <strong className="text-slate-950 font-extrabold">
                          {plan.sheets[Math.min(currentSheetIndex, plan.sheets.length - 1)]?.placements?.length ||
                            plan.summary.itemsPerSheet}
                        </strong>{' '}
                        tem/tờ
                        {isRecomputingPlan && <span className="ml-1.5 text-violet-600 animate-pulse">⏳ đang tính lại...</span>}
                      </div>
                    )}

                    {plan.sheets.length > 1 && (
                      <div className="flex items-center gap-2 text-[11px] font-semibold text-slate-700">
                        <button
                          disabled={currentSheetIndex <= 0}
                          onClick={() => setCurrentSheetIndex((i) => Math.max(0, i - 1))}
                          className="px-2 py-0.5 rounded border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                        >
                          ◀
                        </button>
                        <span>
                          {stickerUnit === 'sheet'
                            ? `Bố cục ${currentSheetIndex + 1}/${plan.sheets.length} · In 1 tờ`
                            : `tờ ${currentSheetIndex + 1} / ${plan.sheets.length}`}
                        </span>
                        <button
                          disabled={currentSheetIndex >= plan.sheets.length - 1}
                          onClick={() => setCurrentSheetIndex((i) => Math.min(plan.sheets.length - 1, i + 1))}
                          className="px-2 py-0.5 rounded border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                        >
                          ▶
                        </button>
                      </div>
                    )}

                    {/* Mini-Map SVG with Pastel Color per Design Index */}
                    {(() => {
                      const curSheet =
                        plan.sheets[Math.min(currentSheetIndex, Math.max(0, plan.sheets.length - 1))];
                      if (!curSheet) return null;
                      const pastelPalettes = [
                        { fill: '#dbeafe', stroke: '#3b82f6', text: '#1d4ed8' },
                        { fill: '#d1fae5', stroke: '#10b981', text: '#047857' },
                        { fill: '#fce7f3', stroke: '#ec4899', text: '#be185d' },
                        { fill: '#fef3c7', stroke: '#f59e0b', text: '#b45309' },
                        { fill: '#ede9fe', stroke: '#8b5cf6', text: '#6d28d9' },
                        { fill: '#ffedd5', stroke: '#f97316', text: '#c2410c' },
                        { fill: '#cffafe', stroke: '#06b6d4', text: '#0e7490' },
                        { fill: '#fae8ff', stroke: '#d946ef', text: '#a21caf' },
                      ];
                      return (
                        <svg
                          viewBox={`-6 -6 ${plan.sheetDim.width + 12} ${plan.sheetDim.height + 12}`}
                          className="w-36 h-44 bg-white rounded-lg border border-slate-200 shadow-2xs"
                        >
                          <rect
                            x="0"
                            y="0"
                            width={plan.sheetDim.width}
                            height={plan.sheetDim.height}
                            fill="#ffffff"
                            stroke="#94a3b8"
                            strokeWidth="2"
                            strokeDasharray="6 4"
                          />
                          {curSheet.placements.map((p, pIdx) => {
                            const pal = pastelPalettes[p.pageIndex % pastelPalettes.length];
                            const srcMeta = pdfPages[p.pageIndex];
                            const contours = srcMeta?.extractedContours || [];
                            if (stickerUnit === 'single' && stickerShape === 'pdfContour' && contours.length > 0) {
                              const effW = srcMeta.hasExplicitTrimBox ? srcMeta.trimWmm : srcMeta.mediaWmm;
                              const effH = srcMeta.hasExplicitTrimBox ? srcMeta.trimHmm : srcMeta.mediaHmm;
                              const offL = srcMeta.hasExplicitTrimBox ? srcMeta.trimOffsetLeftMm || 0 : 0;
                              const offT = srcMeta.hasExplicitTrimBox ? srcMeta.trimOffsetTopMm || 0 : 0;
                              const rot = ((p.rotate % 360) + 360) % 360;
                              const isRot90 = rot === 90 || rot === 270;
                              const sx = (isRot90 ? p.trimH : p.trimW) / Math.max(1, effW);
                              const sy = (isRot90 ? p.trimW : p.trimH) / Math.max(1, effH);
                              const ptsStr = contours[0].ptsMm
                                .filter((_, i) => i % 3 === 0)
                                .map(([mx, my]) => {
                                  const ux = (mx - offL) * sx;
                                  const uy = (my - offT) * sy;
                                  let gx = p.x + ux;
                                  let gy = p.y + uy;
                                  if (rot === 90) {
                                    gx = p.x + uy;
                                    gy = p.y + p.trimH - ux;
                                  } else if (rot === 180) {
                                    gx = p.x + p.trimW - ux;
                                    gy = p.y + p.trimH - uy;
                                  } else if (rot === 270) {
                                    gx = p.x + p.trimW - uy;
                                    gy = p.y + ux;
                                  }
                                  return `${gx.toFixed(1)},${gy.toFixed(1)}`;
                                })
                                .join(' ');
                              return (
                                <g key={pIdx}>
                                  <polygon
                                    points={ptsStr}
                                    fill={pal.fill}
                                    stroke={pal.stroke}
                                    strokeWidth="2.2"
                                  />
                                  <text
                                    x={p.x + p.trimW / 2}
                                    y={p.y + p.trimH / 2}
                                    textAnchor="middle"
                                    dominantBaseline="central"
                                    fill={pal.text}
                                    fontSize={Math.max(11, Math.min(22, Math.min(p.trimW, p.trimH) * 0.32))}
                                    fontWeight="bold"
                                  >
                                    {p.pageIndex + 1}
                                  </text>
                                </g>
                              );
                            }
                            return (
                              <g key={pIdx}>
                                <rect
                                  x={p.x}
                                  y={p.y}
                                  width={p.trimW}
                                  height={p.trimH}
                                  rx={stickerShape === 'circle' ? Math.min(p.trimW, p.trimH) / 2 : 3}
                                  fill={pal.fill}
                                  stroke={pal.stroke}
                                  strokeWidth="2"
                                />
                                <text
                                  x={p.x + p.trimW / 2}
                                  y={p.y + p.trimH / 2}
                                  textAnchor="middle"
                                  dominantBaseline="central"
                                  fill={pal.text}
                                  fontSize={Math.max(11, Math.min(22, Math.min(p.trimW, p.trimH) * 0.32))}
                                  fontWeight="bold"
                                >
                                  {p.pageIndex + 1}
                                </text>
                              </g>
                            );
                          })}
                          {(curSheet.pontMarks || []).map((pm, mIdx) => (
                            <circle
                              key={`pm-${mIdx}`}
                              cx={pm.cx}
                              cy={pm.cy}
                              r={Math.max(4, pm.size)}
                              fill="#e11d48"
                            />
                          ))}
                        </svg>
                      );
                    })()}
                  </div>
                )}
              </div>
            ) : inspectorTab === 'basic' ? (
              <div className="flex flex-col gap-2.5 pt-2 border-t border-slate-100">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-800">3. Cấu hình Bình Sách</span>
                  <button
                    onClick={() => setShowBook3D(true)}
                    disabled={pdfPages.length === 0}
                    className="px-2.5 py-1 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-[11px] font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-xs"
                    title="Mở cuốn sách 3D để lật kiểm tra thứ tự trang & gáy đóng sách"
                  >
                    🧊 Xem Sách 3D
                  </button>
                </div>
                {detectedCoverInfo.coverFileIndices.length > 0 && (
                  <div
                    data-testid="booklet-cover-detect-badge"
                    className="flex items-start gap-1.5 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 text-[11px] text-amber-900"
                  >
                    <span className="font-bold shrink-0">Bìa tự nhận diện:</span>
                    <span className="leading-snug">
                      {detectedCoverInfo.matchedNames?.length
                        ? detectedCoverInfo.matchedNames.join(', ')
                        : detectedCoverInfo.coverFileIndices
                            .map((i) => sourceFiles[i]?.file?.name || `File #${i + 1}`)
                            .join(', ')}{' '}
                      <span className="text-amber-700">(giữ nguyên thứ tự trang)</span>
                    </span>
                  </div>
                )}

                <div className="flex flex-col gap-2">
                  <select
                    value={bookletStyle}
                    onChange={(e) => {
                      const nextStyle = e.target.value;
                      setBookletStyle(nextStyle);
                      if (nextStyle === EXTENDED_BOOKLET_STYLES.WIRE_O && bookletBinding === 'right') {
                        setBookletBinding('left');
                      } else if (nextStyle !== EXTENDED_BOOKLET_STYLES.WIRE_O && bookletBinding === 'top') {
                        setBookletBinding('left');
                      }
                    }}
                    className="bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs font-semibold text-slate-800"
                  >
                    <option value={EXTENDED_BOOKLET_STYLES.SADDLE_STITCH}>Bấm kim giữa</option>
                    <option value={EXTENDED_BOOKLET_STYLES.PERFECT_BOUND}>Đóng keo gáy / May chỉ</option>
                    <option value={EXTENDED_BOOKLET_STYLES.WIRE_O}>Gáy xoắn (Wire-O)</option>
                    <option value={EXTENDED_BOOKLET_STYLES.NUP_BOOK}>Bình tay sách Offset (N-up Book 8/16p)</option>
                    <option value={EXTENDED_BOOKLET_STYLES.BROCHURE}>Tờ gấp (Brochure)</option>
                    <option value={EXTENDED_BOOKLET_STYLES.ZINE_8}>Zine 8 trang</option>
                  </select>
                  {(() => {
                    const srcPages = plan?.summary?.totalSourcePages || pdfPages.length || 0;
                    if (srcPages <= 0) return null;
                    const mult = bookletStyle === EXTENDED_BOOKLET_STYLES.PERFECT_BOUND ? Math.max(4, Number(pagesPerSignature) || 8) : 4;
                    const rem = srcPages % mult;
                    const blanks = rem === 0 ? 0 : mult - rem;
                    const positions = Array.from({ length: blanks }, (_, i) => srcPages + i + 1);
                    return (
                      <div className={`rounded-lg border px-2 py-1.5 text-[10px] leading-snug ${blanks > 0 ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-emerald-200 bg-emerald-50/70 text-emerald-900'}`}>
                        {blanks > 0
                          ? `Đề xuất trang trắng: ${srcPages} trang cần thêm ${blanks} trang trắng (vị trí trang ${positions.join(', ')}) để đủ bội số ${mult} (${srcPages + blanks} trang).`
                          : `${srcPages} trang đã đủ bội số ${mult} — không cần thêm trang trắng.`}
                      </div>
                    );
                  })()}
                  {bookletStyle !== EXTENDED_BOOKLET_STYLES.ZINE_8 && bookletStyle !== EXTENDED_BOOKLET_STYLES.BROCHURE && (
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center justify-between text-[10px]">
                        <span className="font-semibold text-slate-500">Hướng mở / gáy sách:</span>
                        <span className="font-bold text-[#087F5B]">
                          {bookletStyle === EXTENDED_BOOKLET_STYLES.WIRE_O
                            ? bookletBinding === 'top'
                              ? 'Gáy trên (Lịch)'
                              : 'Gáy trái'
                            : bookletBinding === 'right'
                            ? 'Mở Phải'
                            : 'Mở Trái'}
                        </span>
                      </div>
                      <BookBindingPicker
                        value={bookletBinding}
                        onChange={setBookletBinding}
                        allowTop={bookletStyle === EXTENDED_BOOKLET_STYLES.WIRE_O}
                      />
                    </div>
                  )}
                </div>

                {bookletStyle === EXTENDED_BOOKLET_STYLES.NUP_BOOK && (
                  <div
                    data-testid="booklet-nup-controls"
                    className="flex flex-col gap-2 bg-[#F8FAFC] p-2.5 rounded-lg border border-[#E2E8F0]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-[11px] font-semibold text-[#17212F]">Tay sách Offset:</label>
                      <select
                        value={bookletNupPerSide}
                        onChange={(e) => setBookletNupPerSide(Number(e.target.value))}
                        className="bg-white border border-[#CBD5E1] rounded px-2 py-0.5 text-xs font-mono font-bold text-[#087F5B]"
                      >
                        <option value={8}>8-Up (16 trang / tờ)</option>
                        <option value={4}>4-Up (8 trang / tờ)</option>
                      </select>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="flex flex-col gap-0.5">
                        <label className="text-[10px] text-slate-500">Rãnh gáy (mm)</label>
                        <input
                          type="number"
                          min="0"
                          step="0.5"
                          value={bookletBindingGutterMm}
                          onChange={(e) => setBookletBindingGutterMm(Math.max(0, parseFloat(e.target.value) || 0))}
                          className="bg-white border border-slate-200 rounded px-2 py-1 text-xs font-mono"
                        />
                      </div>
                      <div className="flex flex-col gap-0.5">
                        <label className="text-[10px] text-slate-500">Rãnh xén đầu (mm)</label>
                        <input
                          type="number"
                          min="0"
                          step="0.5"
                          value={bookletOtherGutterMm}
                          onChange={(e) => setBookletOtherGutterMm(Math.max(0, parseFloat(e.target.value) || 0))}
                          className="bg-white border border-slate-200 rounded px-2 py-1 text-xs font-mono"
                        />
                      </div>
                    </div>
                    <div className="text-[10px] text-[#064E3B] bg-[#DDF5EC]/60 rounded px-2 py-1">
                      Hàng trên tự xoay ngược đầu <strong>180°</strong> cho máy gấp chữ thập 2–3 lần + dấu bắt tép gáy.
                    </div>
                  </div>
                )}

                {bookletStyle === EXTENDED_BOOKLET_STYLES.BROCHURE && (
                  <div className="flex flex-col gap-1.5 bg-[#F8FAFC] p-2.5 rounded-lg border border-[#E2E8F0]">
                    <label className="text-[11px] font-semibold text-[#17212F]">Kiểu gấp tờ gấp (Brochure):</label>
                    <select
                      value={brochureFoldType}
                      onChange={(e) => setBrochureFoldType(e.target.value)}
                      className="bg-white border border-[#CBD5E1] rounded-md px-2 py-1.5 text-xs font-semibold text-[#17212F]"
                    >
                      <option value={BROCHURE_FOLD_TYPES.BIFOLD}>Gấp 2</option>
                      <option value={BROCHURE_FOLD_TYPES.TRIFOLD_C}>Gấp 3 kiểu C</option>
                      <option value={BROCHURE_FOLD_TYPES.TRIFOLD_Z}>Gấp 3 kiểu Z</option>
                      <option value={BROCHURE_FOLD_TYPES.GATEFOLD}>Gấp cửa sổ / Gatefold</option>
                      <option value={BROCHURE_FOLD_TYPES.ROLL_4 || 'roll4'}>Gấp 4 cuộn (Roll-4 -2/-4mm)</option>
                      <option value={BROCHURE_FOLD_TYPES.DOUBLE_PARALLEL || 'doubleParallel'}>Gấp 4 song song (Double Parallel)</option>
                    </select>
                    {(brochureFoldType === BROCHURE_FOLD_TYPES.TRIFOLD_C ||
                      brochureFoldType === BROCHURE_FOLD_TYPES.GATEFOLD) && (
                      <div className="text-[10px] text-[#064E3B] bg-[#DDF5EC]/60 border border-[#087F5B]/25 rounded px-2 py-1">
                        Tự động bù -2mm cánh gấp trong để gấp không bị cấn giấy.
                      </div>
                    )}
                    {brochureFoldType === (BROCHURE_FOLD_TYPES.ROLL_4 || 'roll4') && (
                      <div className="text-[10px] text-[#064E3B] bg-[#DDF5EC]/60 border border-[#087F5B]/25 rounded px-2 py-1">
                        Tự động bù lùi -2mm / -4mm cho 2 cánh cuộn trong để gấp phẳng phiu.
                      </div>
                    )}
                    {brochureFoldType === (BROCHURE_FOLD_TYPES.DOUBLE_PARALLEL || 'doubleParallel') && (
                      <div className="text-[10px] text-[#064E3B] bg-[#DDF5EC]/60 border border-[#087F5B]/25 rounded px-2 py-1">
                        Tự động bù cánh gấp đôi song song để tránh phồng mép giấy.
                      </div>
                    )}
                  </div>
                )}

                {duplexFlipGuide && (
                  <div
                    data-testid="duplex-flip-instruction"
                    className="flex flex-col gap-0.5 bg-[#EFF6FF] border border-[#BFDBFE] rounded-lg px-2.5 py-2 text-[11px] text-[#1E3A8A]"
                  >
                    <div className="font-bold flex items-center gap-1.5">
                      <span>{duplexFlipGuide.icon === 'flipLong' ? '↕' : duplexFlipGuide.icon === 'simplex' ? '📄' : '↔'}</span>
                      <span>Hướng dẫn lật giấy in 2 mặt: {duplexFlipGuide.titleVi}</span>
                    </div>
                    {duplexFlipGuide.detailVi && (
                      <div className="text-[10.5px] text-[#1E40AF]/90 leading-snug">
                        {duplexFlipGuide.detailVi}
                      </div>
                    )}
                  </div>
                )}

                {/* Định lượng giấy ruột chuẩn xưởng Việt Nam */}
                {(bookletStyle === 'saddleStitch' || bookletStyle === 'perfectBound') && (
                  <div
                    data-testid="booklet-paper-preset-card"
                    className="flex flex-col gap-1.5 bg-[#F8FAFC] p-2.5 rounded-lg border border-[#E2E8F0]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-[11px] font-semibold text-[#17212F]">Định lượng giấy ruột:</label>
                      <span className="text-[10px] font-mono font-bold text-[#087F5B]">
                        {bookletPaperThicknessMm} mm/tờ
                      </span>
                    </div>
                    <select
                      data-testid="booklet-paper-preset-select"
                      value={bookletPaperPresetId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setBookletPaperPresetId(nextId);
                        if (nextId !== 'custom' && Array.isArray(VN_BOOK_PAPER_PRESETS)) {
                          const found = VN_BOOK_PAPER_PRESETS.find((p) => p.id === nextId);
                          if (found) {
                            setBookletPaperThicknessMm(found.caliperMm);
                          }
                        }
                      }}
                      className="bg-white border border-[#CBD5E1] rounded-md px-2 py-1.5 text-xs font-semibold text-[#17212F]"
                    >
                      {Array.isArray(VN_BOOK_PAPER_PRESETS) &&
                        VN_BOOK_PAPER_PRESETS.map((preset) => (
                          <option key={preset.id} value={preset.id}>
                            {preset.labelVi}
                          </option>
                        ))}
                      <option value="custom">Tùy chỉnh độ dày giấy (nhập mm)...</option>
                    </select>
                    {bookletPaperPresetId === 'custom' && (
                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <label className="text-[10.5px] text-slate-600">Độ dày 1 tờ giấy (mm):</label>
                        <input
                          type="number"
                          min="0.04"
                          max="0.6"
                          step="0.005"
                          value={bookletPaperThicknessMm}
                          onChange={(e) =>
                            setBookletPaperThicknessMm(Math.max(0.04, parseFloat(e.target.value) || 0.1))
                          }
                          className="w-24 bg-white border border-[#CBD5E1] rounded px-2 py-1 text-xs font-mono text-right"
                        />
                      </div>
                    )}
                    {bookletStyle === 'saddleStitch' && (
                      <button
                        type="button"
                        data-testid="booklet-auto-creep-btn"
                        onClick={() => setBookletCreep(recommendCreepPerSheetMm(bookletPaperThicknessMm))}
                        className="w-full py-1 px-2 rounded-md bg-[#DDF5EC]/80 hover:bg-[#DDF5EC] border border-[#087F5B]/35 text-[#064E3B] text-[10.5px] font-bold cursor-pointer transition-colors"
                      >
                        {`Tự tính Creep (${recommendCreepPerSheetMm(bookletPaperThicknessMm)} mm)`}
                      </button>
                    )}
                  </div>
                )}

                {/* Ghép đôi 2 cuốn/tờ (2-Up Gang Booklet) cho Ghim giữa & Keo gáy */}
                {(bookletStyle === 'saddleStitch' || bookletStyle === 'perfectBound') && (
                  <div
                    data-testid="booklet-twoup-card"
                    className="flex flex-col gap-1.5 bg-[#F8FAFC] p-2.5 rounded-lg border border-[#E2E8F0]"
                  >
                    <label className="text-[11px] font-semibold text-[#17212F]">
                      Ghép đôi 2 cuốn/tờ (2-Up Tiết kiệm 50% giấy):
                    </label>
                    <select
                      data-testid="booklet-twoup-select"
                      value={bookletTwoUpMode}
                      onChange={(e) => setBookletTwoUpMode(e.target.value)}
                      className="bg-white border border-[#CBD5E1] rounded-md px-2 py-1.5 text-xs font-semibold text-[#17212F]"
                    >
                      <option value={TWO_UP_BOOKLET_MODES?.OFF || 'off'}>Tắt (1 cuốn / tờ chuẩn)</option>
                      <option value={TWO_UP_BOOKLET_MODES?.REPEAT_2UP || 'repeat_2up'}>
                        Nhân đôi 2 cuốn giống nhau / tờ (Repeat 2-Up)
                      </option>
                      <option value={TWO_UP_BOOKLET_MODES?.CUT_STACK_2UP || 'cut_stack_2up'}>
                        Cắt chồng đúng thứ tự tép (Cut &amp; Stack 2-Up)
                      </option>
                    </select>
                    {extendedBookletPlan?.twoUpActive && (
                      <div
                        data-testid="booklet-twoup-active-badge"
                        className="flex flex-col gap-1 rounded-md bg-[#DDF5EC] border border-[#087F5B]/35 px-2 py-1.5 text-[10.5px] text-[#064E3B]"
                      >
                        <div className="font-bold flex items-center justify-between gap-1">
                          <span>✓ Đang ghép 2-Up chuẩn xưởng</span>
                          <span className="font-mono font-extrabold text-[#087F5B]">
                            {extendedBookletPlan.summary?.physicalSheets ??
                              Math.max(1, Math.ceil((extendedBookletPlan.sheets?.length || 0) / 2))}{' '}
                            tờ in
                          </span>
                        </div>
                        {extendedBookletPlan.centerSplitLineMm && (
                          <div
                            data-testid="booklet-center-split-indicator"
                            className="pt-1 border-t border-dashed border-[#087F5B]/60 flex items-center justify-between text-[10px] font-mono text-[#064E3B]"
                          >
                            <span>✂ Đường xả đôi giữa tờ:</span>
                            <span>Y = {extendedBookletPlan.centerSplitLineMm.y1} mm</span>
                          </div>
                        )}
                      </div>
                    )}
                    {bookletTwoUpMode !== 'off' && extendedBookletPlan?.twoUpCannotFitReason && (
                      <div
                        data-testid="booklet-twoup-fallback-hint"
                        className="rounded-md bg-amber-50 border border-amber-200 px-2 py-1.5 text-[10.5px] text-amber-900 leading-snug"
                      >
                        ⚠ {extendedBookletPlan.twoUpCannotFitReason}
                      </div>
                    )}
                  </div>
                )}

                {bookletStyle === 'perfectBound' && (() => {
                  const sigInfo = computeSmythSewnSignatures(Math.max(4, pdfPages.length), pagesPerSignature);
                  const spineInfo = calculateSpineThicknessMm({
                    interiorPageCount: Math.max(4, pdfPages.length - 4),
                    paperThicknessMm: bookletPaperThicknessMm,
                    glueAllowanceMm: bookletGlueMm,
                    paperPresetId: bookletPaperPresetId !== 'custom' ? bookletPaperPresetId : undefined,
                    glueType: bookletGlueType !== 'custom' ? bookletGlueType : undefined,
                  });
                  const coverTrimW = Number(firstPage?.trimWmm || firstPage?.mediaWmm || 148);
                  const coverTrimH = Number(firstPage?.trimHmm || firstPage?.mediaHmm || 210);
                  const coverBleed = Math.max(2, Number(bleedMm) || 3);
                  const totalCoverTrimWidthMm = Number(
                    (coverTrimW * 2 + spineInfo.spineMm + bookletFlapWidthMm * 2).toFixed(2)
                  );
                  const totalCoverSpreadWidthMm = Number(
                    (totalCoverTrimWidthMm + coverBleed * 2).toFixed(2)
                  );
                  const totalCoverSpreadHeightMm = Number((coverTrimH + coverBleed * 2).toFixed(2));
                  return (
                    <div className="flex flex-col gap-2 bg-[#F8FAFC] p-2.5 rounded-lg border border-[#E2E8F0]">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-[11px] font-semibold text-[#17212F]">Khâu chỉ chia tép:</label>
                        <select
                          value={pagesPerSignature}
                          onChange={(e) => setPagesPerSignature(Number(e.target.value))}
                          className="bg-white border border-[#CBD5E1] rounded px-2 py-0.5 text-xs font-mono font-bold text-[#087F5B]"
                        >
                          <option value={4}>1 tờ (4 trang / tép)</option>
                          <option value={8}>2 tờ (8 trang / tép)</option>
                          <option value={12}>3 tờ (12 trang / tép · C150)</option>
                          <option value={16}>4 tờ (16 trang / tép)</option>
                          <option value={20}>5 tờ (20 trang / tép)</option>
                          <option value={24}>6 tờ (24 trang / tép)</option>
                          <option value={32}>8 tờ (32 trang / tép)</option>
                        </select>
                      </div>
                      <label className="flex items-center justify-between gap-2 text-[10.5px] text-slate-600 cursor-pointer">
                        <span>Đệm trang trắng cho đủ tép cuối (Fill last saddle)</span>
                        <input
                          type="checkbox"
                          className="accent-[#087F5B]"
                          checked={bookletFillLastSaddle}
                          onChange={(e) => setBookletFillLastSaddle(e.target.checked)}
                        />
                      </label>
                      <label className="flex items-center justify-between gap-2 text-[10.5px] text-slate-700 font-semibold cursor-pointer">
                        <span>In vạch đen bậc thang kiểm tép ở gáy</span>
                        <input
                          type="checkbox"
                          data-testid="booklet-draw-spine-marks-checkbox"
                          className="accent-[#087F5B]"
                          checked={bookletDrawSpineMarks}
                          onChange={(e) => setBookletDrawSpineMarks(e.target.checked)}
                        />
                      </label>
                      <div className="text-[10px] font-mono text-[#64748B]">
                        Tổng: <b className="text-[#17212F]">{sigInfo.signatureCount} tép</b> ({sigInfo.paddedPages} trang) · Có dấu bắt tay gáy
                      </div>
                      <div className="flex flex-col gap-1 pt-1.5 border-t border-[#E2E8F0]">
                        <label className="text-[10px] font-semibold text-[#64748B]">Loại keo vào bìa:</label>
                        <select
                          data-testid="booklet-glue-preset-select"
                          value={bookletGlueType}
                          onChange={(e) => {
                            const nextGlue = e.target.value;
                            setBookletGlueType(nextGlue);
                            if (nextGlue !== 'custom' && Array.isArray(BINDING_GLUE_PRESETS)) {
                              const found = BINDING_GLUE_PRESETS.find((g) => g.id === nextGlue);
                              if (found) {
                                setBookletGlueMm(found.glueMm);
                              }
                            }
                          }}
                          className="bg-white border border-[#CBD5E1] rounded px-2 py-1 text-xs font-semibold text-[#17212F]"
                        >
                          {Array.isArray(BINDING_GLUE_PRESETS) &&
                            BINDING_GLUE_PRESETS.map((g) => (
                              <option key={g.id} value={g.id}>
                                {g.labelVi}
                              </option>
                            ))}
                          <option value="custom">Tùy chỉnh bù keo (mm)...</option>
                        </select>
                      </div>
                      <div className="grid grid-cols-3 gap-1.5 items-end">
                        <div className="flex flex-col gap-0.5">
                          <label className="text-[10px] text-[#64748B]">Độ dày tờ (mm)</label>
                          <input
                            type="number"
                            min="0.04"
                            max="0.6"
                            step="0.005"
                            value={bookletPaperThicknessMm}
                            onChange={(e) => {
                              setBookletPaperPresetId('custom');
                              setBookletPaperThicknessMm(Math.max(0.04, parseFloat(e.target.value) || 0.1));
                            }}
                            className="bg-white border border-[#CBD5E1] rounded px-2 py-1 text-xs font-mono"
                          />
                        </div>
                        <div className="flex flex-col gap-0.5">
                          <label className="text-[10px] text-[#64748B]">Cộng keo (mm)</label>
                          <input
                            type="number"
                            min="0"
                            max="3"
                            step="0.1"
                            value={bookletGlueMm}
                            onChange={(e) => {
                              setBookletGlueType('custom');
                              setBookletGlueMm(Math.max(0, parseFloat(e.target.value) || 0));
                            }}
                            className="bg-white border border-[#CBD5E1] rounded px-2 py-1 text-xs font-mono"
                          />
                        </div>
                        <div className="flex flex-col gap-0.5">
                          <label className="text-[10px] text-[#64748B]" title="Phay gáy keo (Milling mm)">
                            Phay gáy keo (Milling mm)
                          </label>
                          <input
                            type="number"
                            data-testid="booklet-spine-milling-input"
                            min="0"
                            max="5"
                            step="0.5"
                            value={bookletSpineMillingMm}
                            onChange={(e) =>
                              setBookletSpineMillingMm(
                                Math.min(5, Math.max(0, parseFloat(e.target.value) || 0))
                              )
                            }
                            className="bg-white border border-[#CBD5E1] rounded px-2 py-1 text-xs font-mono"
                          />
                        </div>
                      </div>

                      {/* Tay gấp bìa (French Flaps mm) */}
                      <div className="flex flex-col gap-1.5 pt-1.5 border-t border-[#E2E8F0]">
                        <div className="flex items-center justify-between gap-2">
                          <label className="text-[10.5px] font-semibold text-[#17212F]">
                            Tay gấp bìa (French Flaps mm)
                          </label>
                          <input
                            type="number"
                            data-testid="booklet-flap-width-input"
                            min="0"
                            max="150"
                            step="1"
                            value={bookletFlapWidthMm}
                            onChange={(e) =>
                              setBookletFlapWidthMm(
                                Math.min(150, Math.max(0, parseFloat(e.target.value) || 0))
                              )
                            }
                            className="w-16 bg-white border border-[#CBD5E1] rounded px-1.5 py-0.5 text-xs font-mono text-right"
                          />
                        </div>
                        <div className="grid grid-cols-4 gap-1">
                          {[0, 70, 80, 100].map((flapVal) => (
                            <button
                              key={flapVal}
                              type="button"
                              onClick={() => setBookletFlapWidthMm(flapVal)}
                              className={`py-1 rounded text-[10px] font-mono font-bold border cursor-pointer transition-colors ${
                                Number(bookletFlapWidthMm) === flapVal
                                  ? 'bg-[#087F5B] text-white border-[#087F5B]'
                                  : 'bg-white text-slate-700 border-[#CBD5E1] hover:border-[#087F5B]/50'
                              }`}
                            >
                              {flapVal} mm
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex flex-col gap-0.5 text-[11px] bg-[#DDF5EC]/60 border border-[#087F5B]/30 rounded px-2 py-1.5">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-[#064E3B]">Độ dày gáy dự kiến:</span>
                          <span className="font-mono font-extrabold text-[#087F5B]">{spineInfo.spineMm} mm</span>
                        </div>
                        <div
                          data-testid="booklet-total-cover-spread-width"
                          className="flex items-center justify-between gap-2 text-[10px] text-[#064E3B]/90"
                        >
                          <span className="min-w-0">
                            Khổ trải bìa tổng{bookletFlapWidthMm > 0 ? ` (gồm 2 tai ${bookletFlapWidthMm}mm)` : ''}:
                          </span>
                          <span className="font-mono font-bold whitespace-nowrap shrink-0">
                            {totalCoverSpreadWidthMm} × {totalCoverSpreadHeightMm} mm
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={loading || sourceFiles.length === 0}
                        onClick={handleExportBookletCoverSpread}
                        className="w-full py-1.5 px-2.5 rounded-md bg-white hover:bg-[#DDF5EC] border border-[#087F5B] text-[#064E3B] text-[11px] font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 transition-colors"
                      >
                        <PkIcon name="book" className="w-3.5 h-3.5 text-[#087F5B]" />
                        <span>
                          {bookletFlapWidthMm > 0
                            ? `Xuất riêng Spread Bìa (6 đường cấn · Tai ${bookletFlapWidthMm}mm)`
                            : 'Xuất riêng Spread Bìa (4 đường cấn)'}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={loading}
                        onClick={handleDownloadBlankCoverTemplate}
                        className="w-full py-1.5 px-2.5 rounded-md bg-[#F8FAFC] hover:bg-[#E2E8F0]/70 border border-[#CBD5E1] text-[#17212F] text-[11px] font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 transition-colors"
                      >
                        <PkIcon name="download" className="w-3.5 h-3.5 text-[#087F5B]" />
                        <span>Tải khung bìa có gáy (PDF)</span>
                      </button>
                    </div>
                  );
                })()}

                {(bookletStyle === 'saddleStitch' || bookletStyle === 'perfectBound') && (
                  <label className="flex items-center justify-between gap-2 text-[11px] text-[#475569] cursor-pointer">
                    <span>Dán đối lưng 180° (xoay mặt sau 180°)</span>
                    <input
                      type="checkbox"
                      className="accent-[#087F5B]"
                      checked={bookletBackToBack180}
                      onChange={(e) => setBookletBackToBack180(e.target.checked)}
                    />
                  </label>
                )}

                {/* LỀ & BÙ GÁY — Trimto-style compact 1-row control + 3-edge bleed mode */}
                <div
                  data-testid="booklet-bleed-spine-card"
                  className="bg-slate-50/80 border border-slate-200 rounded-xl p-2 flex flex-col gap-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-extrabold uppercase tracking-wide text-slate-600">
                      Lề &amp; Bù gáy
                    </span>
                    <span className="text-[9.5px] font-mono text-slate-500">
                      Cạnh gáy: 0mm bleed
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    {/* Lề xén bleed + Eye toggle */}
                    <div className="flex flex-col gap-0.5">
                      <label className="text-[10px] text-slate-500 font-semibold">Lề xén bleed</label>
                      <div className="flex items-center gap-1">
                        <div className="relative flex-1">
                          <input
                            type="number"
                            min="0"
                            step="0.5"
                            disabled={bookletBleedMode === BOOKLET_BLEED_MODES.NONE}
                            value={bookletBleedMode === BOOKLET_BLEED_MODES.NONE ? 0 : bleedMm}
                            onChange={(e) => setBleedMm(Math.max(0, parseFloat(e.target.value) || 0))}
                            className="w-full bg-white border border-slate-200 rounded-lg pl-2 pr-7 py-1 text-xs font-mono disabled:bg-slate-100 disabled:text-slate-400"
                          />
                          <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 pointer-events-none">
                            mm
                          </span>
                        </div>
                        <button
                          type="button"
                          data-testid="booklet-bleed-eye-toggle"
                          onClick={() => setShowBleedOverlay((v) => !v)}
                          title={showBleedOverlay ? 'Ẩn đường Bleed trên bản xem trước' : 'Hiện đường Bleed trên bản xem trước'}
                          className={`p-1.5 rounded-lg border transition-colors cursor-pointer shrink-0 ${
                            showBleedOverlay
                              ? 'bg-[#DDF5EC] border-[#087F5B]/40 text-[#087F5B]'
                              : 'bg-white border-slate-200 text-slate-400 hover:text-slate-600'
                          }`}
                        >
                          <PkIcon name="eye" className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Lề gáy (Keo gáy / Lò xo / Brochure) hoặc Bù đẩy trang Creep (Ghim giữa) */}
                    {bookletStyle === 'saddleStitch' ? (
                      <div className="flex flex-col gap-0.5">
                        <label className="text-[10px] text-slate-500 font-semibold">Bù đẩy trang (Creep)</label>
                        <div className="relative">
                          <input
                            type="number"
                            min="0"
                            max="5"
                            step="0.05"
                            value={bookletCreep}
                            onChange={(e) => setBookletCreep(Math.min(5, Math.max(0, parseFloat(e.target.value) || 0)))}
                            className="w-full bg-white border border-slate-200 rounded-lg pl-2 pr-8 py-1 text-xs font-mono"
                          />
                          <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 pointer-events-none">
                            mm
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-0.5">
                        <label
                          className="text-[10px] text-slate-500 font-semibold"
                          title="Keo gáy: chừa 3–5mm phay gáy · Lò xo: chừa 8–10mm đục lỗ"
                        >
                          Lề gáy
                        </label>
                        <div className="relative">
                          <input
                            type="number"
                            min="0"
                            step="0.5"
                            disabled={bookletStyle === 'zine8'}
                            value={bookletSpineMarginMm}
                            onChange={(e) => setBookletSpineMarginMm(Math.max(0, parseFloat(e.target.value) || 0))}
                            className="w-full bg-white border border-slate-200 rounded-lg pl-2 pr-7 py-1 text-xs font-mono disabled:bg-slate-100 disabled:text-slate-400"
                          />
                          <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 pointer-events-none">
                            mm
                          </span>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Chiều đẩy Creep (Ghim giữa) */}
                  {bookletStyle === 'saddleStitch' && (
                    <div className="flex items-center justify-between gap-2 text-[10px]">
                      <span className="text-slate-500 font-semibold">Chiều đẩy Creep:</span>
                      <div className="grid grid-cols-2 gap-1 w-36">
                        {[
                          { id: CREEP_DIRECTIONS.INWARD, label: 'Vào gáy' },
                          { id: CREEP_DIRECTIONS.OUTWARD, label: 'Ra ngoài' },
                        ].map((dir) => (
                          <button
                            key={dir.id}
                            type="button"
                            onClick={() => setBookletCreepDirection(dir.id)}
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold border cursor-pointer transition-colors ${
                              bookletCreepDirection === dir.id
                                ? 'bg-[#DDF5EC] text-[#064E3B] border-[#087F5B]/45'
                                : 'bg-white text-slate-600 border-slate-200 hover:border-emerald-300'
                            }`}
                          >
                            {dir.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* 3-way Booklet Bleed Mode selector */}
                  <div className="grid grid-cols-3 gap-1">
                    {[
                      { id: BOOKLET_BLEED_MODES.DOCUMENT, label: 'Theo file gốc' },
                      { id: BOOKLET_BLEED_MODES.AUTO_EXTEND_3EDGE, label: 'Tự tràn 3 mép' },
                      { id: BOOKLET_BLEED_MODES.NONE, label: 'Tắt bleed' },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setBookletBleedMode(opt.id)}
                        className={`px-1.5 py-1 rounded-md text-[10px] font-bold border transition-colors cursor-pointer ${
                          bookletBleedMode === opt.id
                            ? 'bg-[#087F5B] text-white border-[#087F5B]'
                            : 'bg-white text-slate-600 border-slate-200 hover:border-emerald-300'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {bookletBleedMode === BOOKLET_BLEED_MODES.AUTO_EXTEND_3EDGE && bleedMm > 0 && (
                    <div className="text-[10px] text-[#064E3B] bg-[#DDF5EC]/70 border border-[#087F5B]/25 rounded-md px-2 py-1">
                      Tự lật gương tràn nền ra thêm <strong>+{bleedMm} mm</strong> ở 3 cạnh ngoài (Trên/Dưới/Ngoài) · Cạnh gáy tự động giữ <strong>0 mm</strong>.
                    </div>
                  )}

                  {/* Creep > 2mm safety warning */}
                  {bookletStyle === 'saddleStitch' && pdfPages.length > 4 && Math.max(0, (Math.ceil(pdfPages.length / 4) - 1) * bookletCreep) > 2 && (
                    <div className="text-[10px] text-amber-900 bg-amber-50 border border-amber-200 rounded-md px-2 py-1">
                      ⚠ Tổng Creep = <strong>{((Math.ceil(pdfPages.length / 4) - 1) * bookletCreep).toFixed(2)} mm</strong> (&gt; 2 mm) — nên chuyển sang <strong>May chỉ chia tép</strong> hoặc <strong>Keo gáy</strong>.
                    </div>
                  )}
                </div>

                {/* Tự động đánh số trang + Xuất tách 2 file Ruột & Bìa */}
                <div className="bg-slate-50/80 border border-slate-200 rounded-xl p-2 flex flex-col gap-1.5">
                  <label className="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-700 cursor-pointer">
                    <span>Tự động đánh số trang (UTF-8)</span>
                    <input
                      type="checkbox"
                      className="accent-[#087F5B]"
                      checked={bookletAutoPageNumbers}
                      onChange={(e) => setBookletAutoPageNumbers(e.target.checked)}
                    />
                  </label>
                  {bookletAutoPageNumbers && (
                    <div className="grid grid-cols-2 gap-1.5">
                      <input
                        type="text"
                        value={bookletPageNumPrefix}
                        onChange={(e) => setBookletPageNumPrefix(e.target.value)}
                        placeholder='Tiền tố (vd "Trang ")'
                        className="bg-white border border-slate-200 rounded px-2 py-1 text-[11px]"
                      />
                      <select
                        value={bookletPageNumPos}
                        onChange={(e) => setBookletPageNumPos(e.target.value)}
                        className="bg-white border border-slate-200 rounded px-1.5 py-1 text-[11px]"
                      >
                        <option value="bottomCenter">Giữa chân trang</option>
                        <option value="bottomOuter">Góc ngoài đối xứng</option>
                      </select>
                    </div>
                  )}
                  {sourceFiles.length > 0 && pdfPages.length >= 6 && (
                    <button
                      type="button"
                      data-testid="booklet-split-body-cover-btn"
                      onClick={async () => {
                        try {
                          const raw = new Uint8Array(await sourceFiles[0].file.arrayBuffer());
                          const { bodyBytes, coverBytes } = await splitBookletBodyAndCoverPdf(raw, {
                            coverFrontCount: 2,
                            coverBackCount: 2,
                          });
                          const stem = (sourceFiles[0].file.name || 'book').replace(/\.pdf$/i, '');
                          const triggerDl = (bytes, name) => {
                            if (!bytes) return;
                            const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
                            const a = document.createElement('a');
                            a.href = url;
                            a.download = name;
                            document.body.appendChild(a);
                            if(!desktop)a.click();
                            a.remove();
                            setTimeout(() => URL.revokeObjectURL(url), 4000);
                          };
                          if(desktop)await saveBatch([{name:stem+'_Ruot.pdf',bytes:bodyBytes},{name:stem+'_Bia.pdf',bytes:coverBytes}],exportFeature());
                          triggerDl(bodyBytes, `${stem}_Ruot.pdf`);
                          triggerDl(coverBytes, `${stem}_Bia.pdf`);
                        } catch (e) {
                          setError(`Lỗi tách Ruột & Bìa: ${e.message}`);
                        }
                      }}
                      className="w-full mt-0.5 py-1.5 px-2 rounded-lg bg-white hover:bg-[#DDF5EC]/60 border border-[#087F5B]/35 text-[#064E3B] text-[11px] font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <PkIcon name="download" className="w-3.5 h-3.5 text-[#087F5B]" />
                      <span>Xuất tách 2 file Ruột.pdf &amp; Bìa.pdf</span>
                    </button>
                  )}
                </div>

                {(bookletStyle === 'saddleStitch' || bookletStyle === 'perfectBound') && (
                  <label className="flex items-center justify-between gap-2 text-[11px] text-slate-600 cursor-pointer">
                    <span>Giữ 2 trang bìa sau ở cuối sách</span>
                    <input
                      type="checkbox"
                      className="accent-[#087F5B]"
                      checked={coverPagesAtEnd > 0}
                      onChange={(e) => setCoverPagesAtEnd(e.target.checked ? 2 : 0)}
                    />
                  </label>
                )}
              </div>
            ) : null}

            {inspectorTab === 'basic' && (
              <button
                type="button"
                onClick={() => setInspectorTab('advanced')}
                className="w-full mt-1 px-3 py-2 rounded-xl border border-dashed border-[#CBD5E1] hover:border-[#087F5B] bg-[#F8FAFC] hover:bg-[#DDF5EC]/50 text-[11px] font-semibold text-[#475569] hover:text-[#064E3B] flex items-center justify-between gap-2 cursor-pointer transition-colors"
              >
                <span>
                  {mode === 'sticker'
                    ? '⚙️ Chỉnh Boong, Cắt 1 dao, 2 mặt & Xuất ảnh'
                    : mode === 'booklet'
                      ? '⚙️ Chỉnh Dấu xén, Báo cáo & Xuất ảnh'
                      : '⚙️ Sổ liên, Mẹc bìa, Slug, Dấu xén & Xuất ảnh'}
                </span>
                <span className="font-bold shrink-0">Nâng cao →</span>
              </button>
            )}

            {/* Marks & Job Checks (Progressive Disclosure: Nâng cao tab) */}
            {inspectorTab === 'advanced' && (
              <>
            <div className="flex flex-col gap-2 pt-2 border-t border-slate-100">
              {mode !== 'sticker' ? (
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-800">4. Dấu xén &amp; Báo cáo</span>
                  <button
                    onClick={() => setShowTrimMarkModal(true)}
                    className="text-[11px] font-semibold text-[#087F5B] hover:underline cursor-pointer"
                  >
                    ⚙️ Tuỳ chỉnh Dấu Xén
                  </button>
                </div>
              ) : (
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-800">4. Tùy chọn hiển thị &amp; Báo cáo</span>
                </div>
              )}
              <div className="grid grid-cols-[1.45fr_1fr_1fr] gap-2">
                <select
                  value={markStyle}
                  onChange={(e) => setMarkStyle(e.target.value)}
                  className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs"
                >
                  <option value="western">Bon 1 vạch</option>
                  <option value="tonbo">Tonbo Nhật</option>
                  <option value="none">Tắt bon</option>
                </select>
                <input
                  type="number"
                  min="1"
                  value={markLength}
                  onChange={(e) => setMarkLength(Math.max(1, parseFloat(e.target.value) || 5))}
                  title="Chiều dài bon (mm)"
                  className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                />
                <input
                  type="number"
                  min="0.5"
                  step="0.5"
                  value={markOffset}
                  onChange={(e) => setMarkOffset(Math.max(0.5, parseFloat(e.target.value) || 3))}
                  title="Khoảng cách bon (mm)"
                  className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                />
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-[11px] text-slate-600">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" className="accent-[#087F5B]" checked={registrationMarks} onChange={(e) => setRegistrationMarks(e.target.checked)} />
                  Ốc chồng màu
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" className="accent-[#087F5B]" checked={registrationColor} onChange={(e) => setRegistrationColor(e.target.checked)} />
                  Registration 4 màu
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" className="accent-[#087F5B]" checked={showSlugLine} onChange={(e) => setShowSlugLine(e.target.checked)} />
                  Slug chân tờ
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" className="accent-[#087F5B]" checked={showBleedOverlay} onChange={(e) => setShowBleedOverlay(e.target.checked)} />
                  Soi Bleed đỏ
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" className="accent-[#087F5B]" checked={showSafeArea} onChange={(e) => setShowSafeArea(e.target.checked)} />
                  Vùng an toàn
                </label>
                <div className="flex items-center gap-1">
                  <span className="text-[10px] text-slate-500">Safe (mm):</span>
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    value={safeInsetMm}
                    onChange={(e) => setSafeInsetMm(Math.max(0, parseFloat(e.target.value) || 0))}
                    className="w-12 bg-white border border-slate-200 rounded px-1.5 py-0.5 text-[11px] font-mono"
                  />
                </div>
              </div>
            </div>

                {/* Job Checks Section (compact inside Settings Panel) */}
                {!isV1StickerActive && plan.jobChecks && plan.jobChecks.length > 0 && (
                  <div className="pt-2 border-t border-slate-100 flex flex-col gap-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        KIỂM TRA BÀI (JOB CHECKS)
                      </span>
                      {(() => {
                        const warnCount = plan.jobChecks.filter((c) => c.level !== 'ok').length;
                        return (
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              warnCount === 0
                                ? 'bg-[#E6F4EF] text-[#087F5B]'
                                : 'bg-amber-50 text-amber-700 border border-amber-200'
                            }`}
                          >
                            {warnCount === 0 ? 'Đạt chuẩn' : `${warnCount} lưu ý`}
                          </span>
                        );
                      })()}
                    </div>
                    <div className="flex flex-col gap-1 max-h-36 overflow-y-auto pr-0.5">
                      {plan.jobChecks.map((chk) => (
                        <div
                          key={chk.id}
                          className={`rounded-lg px-2 py-1.5 border text-[10px] ${
                            chk.level === 'error'
                              ? 'bg-rose-50 border-rose-200 text-rose-800'
                              : chk.level === 'warn'
                              ? 'bg-amber-50/70 border-amber-200 text-amber-900'
                              : 'bg-[#FAFBF9] border-slate-200 text-slate-700'
                          }`}
                        >
                          <div className="font-bold">{chk.title}</div>
                          <div className="opacity-80 mt-0.5">{chk.detail}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}

                {/* Export Buttons */}
                              </button>
                            )}
                          </div>
                        )}

                        {/* Ghép đôi 2 cuốn/tờ (2-Up Gang Booklet) cho Ghim giữa & Keo gáy */}
                        {(bookletStyle === 'saddleStitch' || bookletStyle === 'perfectBound') && (
                          <div
                            data-testid="booklet-twoup-card"
                            className="flex flex-col gap-1.5 bg-[#F8FAFC] p-2.5 rounded-lg border border-[#E2E8F0]"
                          >
                            <label className="text-[11px] font-semibold text-[#17212F]">
                              Ghép đôi 2 cuốn/tờ (2-Up Tiết kiệm 50% giấy):
                            </label>
                            <select
                              data-testid="booklet-twoup-select"
                              value={bookletTwoUpMode}
                              onChange={(e) => setBookletTwoUpMode(e.target.value)}
                              className="bg-white border border-[#CBD5E1] rounded-md px-2 py-1.5 text-xs font-semibold text-[#17212F]"
                            >
                              <option value={TWO_UP_BOOKLET_MODES?.OFF || 'off'}>Tắt (1 cuốn / tờ chuẩn)</option>
                              <option value={TWO_UP_BOOKLET_MODES?.REPEAT_2UP || 'repeat_2up'}>
                                Nhân đôi 2 cuốn giống nhau / tờ (Repeat 2-Up)
                              </option>
                              <option value={TWO_UP_BOOKLET_MODES?.CUT_STACK_2UP || 'cut_stack_2up'}>
                                Cắt chồng đúng thứ tự tép (Cut &amp; Stack 2-Up)
                              </option>
                            </select>
                            {extendedBookletPlan?.twoUpActive && (
                              <div
                                data-testid="booklet-twoup-active-badge"
                                className="flex flex-col gap-1 rounded-md bg-[#DDF5EC] border border-[#087F5B]/35 px-2 py-1.5 text-[10.5px] text-[#064E3B]"
                              >
                                <div className="font-bold flex items-center justify-between gap-1">
                                  <span>✓ Đang ghép 2-Up chuẩn xưởng</span>
                                  <span className="font-mono font-extrabold text-[#087F5B]">
                                    {extendedBookletPlan.summary?.physicalSheets ??
                                      Math.max(1, Math.ceil((extendedBookletPlan.sheets?.length || 0) / 2))}{' '}
                                    tờ in
                                  </span>
                                </div>
                                {extendedBookletPlan.centerSplitLineMm && (
                                  <div
                                    data-testid="booklet-center-split-indicator"
                                    className="pt-1 border-t border-dashed border-[#087F5B]/60 flex items-center justify-between text-[10px] font-mono text-[#064E3B]"
                                  >
                                    <span>✂ Đường xả đôi giữa tờ:</span>
                                    <span>Y = {extendedBookletPlan.centerSplitLineMm.y1} mm</span>
                                  </div>
                                )}
                              </div>
                            )}
                            {bookletTwoUpMode !== 'off' && extendedBookletPlan?.twoUpCannotFitReason && (
                              <div
                                data-testid="booklet-twoup-fallback-hint"
                                className="rounded-md bg-amber-50 border border-amber-200 px-2 py-1.5 text-[10.5px] text-amber-900 leading-snug"
                              >
                                ⚠ {extendedBookletPlan.twoUpCannotFitReason}
                              </div>
                            )}
                          </div>
                        )}

                        {bookletStyle === 'perfectBound' && (() => {
                          const sigInfo = computeSmythSewnSignatures(Math.max(4, pdfPages.length), pagesPerSignature);
                          const spineInfo = calculateSpineThicknessMm({
                            interiorPageCount: Math.max(4, pdfPages.length - 4),
                            paperThicknessMm: bookletPaperThicknessMm,
                            glueAllowanceMm: bookletGlueMm,
                            paperPresetId: bookletPaperPresetId !== 'custom' ? bookletPaperPresetId : undefined,
                            glueType: bookletGlueType !== 'custom' ? bookletGlueType : undefined,
                          });
                          const coverTrimW = Number(firstPage?.trimWmm || firstPage?.mediaWmm || 148);
                          const coverTrimH = Number(firstPage?.trimHmm || firstPage?.mediaHmm || 210);
                          const coverBleed = Math.max(2, Number(bleedMm) || 3);
                          const totalCoverTrimWidthMm = Number(
                            (coverTrimW * 2 + spineInfo.spineMm + bookletFlapWidthMm * 2).toFixed(2)
                          );
                          const totalCoverSpreadWidthMm = Number(
                            (totalCoverTrimWidthMm + coverBleed * 2).toFixed(2)
                          );
                          const totalCoverSpreadHeightMm = Number((coverTrimH + coverBleed * 2).toFixed(2));
                          return (
                            <div className="flex flex-col gap-2 bg-[#F8FAFC] p-2.5 rounded-lg border border-[#E2E8F0]">
                              <div className="flex items-center justify-between gap-2">
                                <label className="text-[11px] font-semibold text-[#17212F]">Khâu chỉ chia tép:</label>
                                <select
                                  value={pagesPerSignature}
                                  onChange={(e) => setPagesPerSignature(Number(e.target.value))}
                                  className="bg-white border border-[#CBD5E1] rounded px-2 py-0.5 text-xs font-mono font-bold text-[#087F5B]"
                                >
                                  <option value={4}>1 tờ (4 trang / tép)</option>
                                  <option value={8}>2 tờ (8 trang / tép)</option>
                                  <option value={12}>3 tờ (12 trang / tép · C150)</option>
                                  <option value={16}>4 tờ (16 trang / tép)</option>
                                  <option value={20}>5 tờ (20 trang / tép)</option>
                                  <option value={24}>6 tờ (24 trang / tép)</option>
                                  <option value={32}>8 tờ (32 trang / tép)</option>
                                </select>
                              </div>
                              <label className="flex items-center justify-between gap-2 text-[10.5px] text-slate-600 cursor-pointer">
                                <span>Đệm trang trắng cho đủ tép cuối (Fill last saddle)</span>
                                <input
                                  type="checkbox"
                                  className="accent-[#087F5B]"
                                  checked={bookletFillLastSaddle}
                                  onChange={(e) => setBookletFillLastSaddle(e.target.checked)}
                                />
                              </label>
                              <label className="flex items-center justify-between gap-2 text-[10.5px] text-slate-700 font-semibold cursor-pointer">
                                <span>In vạch đen bậc thang kiểm tép ở gáy</span>
                                <input
                                  type="checkbox"
                                  data-testid="booklet-draw-spine-marks-checkbox"
                                  className="accent-[#087F5B]"
                                  checked={bookletDrawSpineMarks}
                                  onChange={(e) => setBookletDrawSpineMarks(e.target.checked)}
                                />
                              </label>
                              <div className="text-[10px] font-mono text-[#64748B]">
                                Tổng: <b className="text-[#17212F]">{sigInfo.signatureCount} tép</b> ({sigInfo.paddedPages} trang) · Có dấu bắt tay gáy
                              </div>
                              <div className="flex flex-col gap-1 pt-1.5 border-t border-[#E2E8F0]">
                                <label className="text-[10px] font-semibold text-[#64748B]">Loại keo vào bìa:</label>
                                <select
                                  data-testid="booklet-glue-preset-select"
                                  value={bookletGlueType}
                                  onChange={(e) => {
                                    const nextGlue = e.target.value;
                                    setBookletGlueType(nextGlue);
                                    if (nextGlue !== 'custom' && Array.isArray(BINDING_GLUE_PRESETS)) {
                                      const found = BINDING_GLUE_PRESETS.find((g) => g.id === nextGlue);
                                      if (found) {
                                        setBookletGlueMm(found.glueMm);
                                      }
                                    }
                                  }}
                                  className="bg-white border border-[#CBD5E1] rounded px-2 py-1 text-xs font-semibold text-[#17212F]"
                                >
                                  {Array.isArray(BINDING_GLUE_PRESETS) &&
                                    BINDING_GLUE_PRESETS.map((g) => (
                                      <option key={g.id} value={g.id}>
                                        {g.labelVi}
                                      </option>
                                    ))}
                                  <option value="custom">Tùy chỉnh bù keo (mm)...</option>
                                </select>
                              </div>
                              <div className="grid grid-cols-3 gap-1.5 items-end">
                                <div className="flex flex-col gap-0.5">
                                  <label className="text-[10px] text-[#64748B]">Độ dày tờ (mm)</label>
                                  <input
                                    type="number"
                                    min="0.04"
                                    max="0.6"
                                    step="0.005"
                                    value={bookletPaperThicknessMm}
                                    onChange={(e) => {
                                      setBookletPaperPresetId('custom');
                                      setBookletPaperThicknessMm(Math.max(0.04, parseFloat(e.target.value) || 0.1));
                                    }}
                                    className="bg-white border border-[#CBD5E1] rounded px-2 py-1 text-xs font-mono"
                                  />
                                </div>
                                <div className="flex flex-col gap-0.5">
                                  <label className="text-[10px] text-[#64748B]">Cộng keo (mm)</label>
                                  <input
                                    type="number"
                                    min="0"
                                    max="3"
                                    step="0.1"
                                    value={bookletGlueMm}
                                    onChange={(e) => {
                                      setBookletGlueType('custom');
                                      setBookletGlueMm(Math.max(0, parseFloat(e.target.value) || 0));
                                    }}
                                    className="bg-white border border-[#CBD5E1] rounded px-2 py-1 text-xs font-mono"
                                  />
                                </div>
                                <div className="flex flex-col gap-0.5">
                                  <label className="text-[10px] text-[#64748B]" title="Phay gáy keo (Milling mm)">
                                    Phay gáy keo (Milling mm)
                                  </label>
                                  <input
                                    type="number"
                                    data-testid="booklet-spine-milling-input"
                                    min="0"
                                    max="5"
                                    step="0.5"
                                    value={bookletSpineMillingMm}
                                    onChange={(e) =>
                                      setBookletSpineMillingMm(
                                        Math.min(5, Math.max(0, parseFloat(e.target.value) || 0))
                                      )
                                    }
                                    className="bg-white border border-[#CBD5E1] rounded px-2 py-1 text-xs font-mono"
                                  />
                                </div>
                              </div>

                              {/* Tay gấp bìa (French Flaps mm) */}
                              <div className="flex flex-col gap-1.5 pt-1.5 border-t border-[#E2E8F0]">
                                <div className="flex items-center justify-between gap-2">
                                  <label className="text-[10.5px] font-semibold text-[#17212F]">
                                    Tay gấp bìa (French Flaps mm)
                                  </label>
                                  <input
                                    type="number"
                                    data-testid="booklet-flap-width-input"
                                    min="0"
                                    max="150"
                                    step="1"
                                    value={bookletFlapWidthMm}
                                    onChange={(e) =>
                                      setBookletFlapWidthMm(
                                        Math.min(150, Math.max(0, parseFloat(e.target.value) || 0))
                                      )
                                    }
                                    className="w-16 bg-white border border-[#CBD5E1] rounded px-1.5 py-0.5 text-xs font-mono text-right"
                                  />
                                </div>
                                <div className="grid grid-cols-4 gap-1">
                                  {[0, 70, 80, 100].map((flapVal) => (
                                    <button
                                      key={flapVal}
                                      type="button"
                                      onClick={() => setBookletFlapWidthMm(flapVal)}
                                      className={`py-1 rounded text-[10px] font-mono font-bold border cursor-pointer transition-colors ${Number(bookletFlapWidthMm) === flapVal
                                        ? 'bg-[#087F5B] text-white border-[#087F5B]'
                                        : 'bg-white text-slate-700 border-[#CBD5E1] hover:border-[#087F5B]/50'
                                        }`}
                                    >
                                      {flapVal} mm
                                    </button>
                                  ))}
                                </div>
                              </div>

                              <div className="flex flex-col gap-0.5 text-[11px] bg-[#DDF5EC]/60 border border-[#087F5B]/30 rounded px-2 py-1.5">
                                <div className="flex items-center justify-between">
                                  <span className="font-semibold text-[#064E3B]">Độ dày gáy dự kiến:</span>
                                  <span className="font-mono font-extrabold text-[#087F5B]">{spineInfo.spineMm} mm</span>
                                </div>
                                <div
                                  data-testid="booklet-total-cover-spread-width"
                                  className="flex items-center justify-between gap-2 text-[10px] text-[#064E3B]/90"
                                >
                                  <span className="min-w-0">
                                    Khổ trải bìa tổng{bookletFlapWidthMm > 0 ? ` (gồm 2 tai ${bookletFlapWidthMm}mm)` : ''}:
                                  </span>
                                  <span className="font-mono font-bold whitespace-nowrap shrink-0">
                                    {totalCoverSpreadWidthMm} × {totalCoverSpreadHeightMm} mm
                                  </span>
                                </div>
                              </div>
                              <button
                                type="button"
                                disabled={loading || sourceFiles.length === 0}
                                onClick={handleExportBookletCoverSpread}
                                className="w-full py-1.5 px-2.5 rounded-md bg-white hover:bg-[#DDF5EC] border border-[#087F5B] text-[#064E3B] text-[11px] font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 transition-colors"
                              >
                                <PkIcon name="book" className="w-3.5 h-3.5 text-[#087F5B]" />
                                <span>
                                  {bookletFlapWidthMm > 0
                                    ? `Xuất riêng Spread Bìa (6 đường cấn · Tai ${bookletFlapWidthMm}mm)`
                                    : 'Xuất riêng Spread Bìa (4 đường cấn)'}
                                </span>
                              </button>
                              <button
                                type="button"
                                disabled={loading}
                                onClick={handleDownloadBlankCoverTemplate}
                                className="w-full py-1.5 px-2.5 rounded-md bg-[#F8FAFC] hover:bg-[#E2E8F0]/70 border border-[#CBD5E1] text-[#17212F] text-[11px] font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 transition-colors"
                              >
                                <PkIcon name="download" className="w-3.5 h-3.5 text-[#087F5B]" />
                                <span>Tải khung bìa có gáy (PDF)</span>
                              </button>
                            </div>
                          );
                        })()}

                        {(bookletStyle === 'saddleStitch' || bookletStyle === 'perfectBound') && (
                          <label className="flex items-center justify-between gap-2 text-[11px] text-[#475569] cursor-pointer">
                            <span>Dán đối lưng 180° (xoay mặt sau 180°)</span>
                            <input
                              type="checkbox"
                              className="accent-[#087F5B]"
                              checked={bookletBackToBack180}
                              onChange={(e) => setBookletBackToBack180(e.target.checked)}
                            />
                          </label>
                        )}

                        {/* LỀ & BÙ GÁY — Trimto-style compact 1-row control + 3-edge bleed mode */}
                        <div
                          data-testid="booklet-bleed-spine-card"
                          className="bg-slate-50/80 border border-slate-200 rounded-xl p-2 flex flex-col gap-2"
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-extrabold uppercase tracking-wide text-slate-600">
                              Lề &amp; Bù gáy
                            </span>
                            <span className="text-[9.5px] font-mono text-slate-500">
                              Cạnh gáy: 0mm bleed
                            </span>
                          </div>

                          <div className="grid grid-cols-2 gap-2">
                            {/* Lề xén bleed + Eye toggle */}
                            <div className="flex flex-col gap-0.5">
                              <label className="text-[10px] text-slate-500 font-semibold">Lề xén bleed</label>
                              <div className="flex items-center gap-1">
                                <div className="relative flex-1">
                                  <input
                                    type="number"
                                    min="0"
                                    step="0.5"
                                    disabled={bookletBleedMode === BOOKLET_BLEED_MODES.NONE}
                                    value={bookletBleedMode === BOOKLET_BLEED_MODES.NONE ? 0 : bleedMm}
                                    onChange={(e) => setBleedMm(Math.max(0, parseFloat(e.target.value) || 0))}
                                    className="w-full bg-white border border-slate-200 rounded-lg pl-2 pr-7 py-1 text-xs font-mono disabled:bg-slate-100 disabled:text-slate-400"
                                  />
                                  <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 pointer-events-none">
                                    mm
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  data-testid="booklet-bleed-eye-toggle"
                                  onClick={() => setShowBleedOverlay((v) => !v)}
                                  title={showBleedOverlay ? 'Ẩn đường Bleed trên bản xem trước' : 'Hiện đường Bleed trên bản xem trước'}
                                  className={`p-1.5 rounded-lg border transition-colors cursor-pointer shrink-0 ${showBleedOverlay
                                    ? 'bg-[#DDF5EC] border-[#087F5B]/40 text-[#087F5B]'
                                    : 'bg-white border-slate-200 text-slate-400 hover:text-slate-600'
                                    }`}
                                >
                                  <PkIcon name="eye" className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>

                            {/* Lề gáy (Keo gáy / Lò xo / Brochure) hoặc Bù đẩy trang Creep (Ghim giữa) */}
                            {bookletStyle === 'saddleStitch' ? (
                              <div className="flex flex-col gap-0.5">
                                <label className="text-[10px] text-slate-500 font-semibold">Bù đẩy trang (Creep)</label>
                                <div className="relative">
                                  <input
                                    type="number"
                                    min="0"
                                    max="5"
                                    step="0.05"
                                    value={bookletCreep}
                                    onChange={(e) => setBookletCreep(Math.min(5, Math.max(0, parseFloat(e.target.value) || 0)))}
                                    className="w-full bg-white border border-slate-200 rounded-lg pl-2 pr-8 py-1 text-xs font-mono"
                                  />
                                  <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 pointer-events-none">
                                    mm
                                  </span>
                                </div>
                              </div>
                            ) : (
                              <div className="flex flex-col gap-0.5">
                                <label
                                  className="text-[10px] text-slate-500 font-semibold"
                                  title="Keo gáy: chừa 3–5mm phay gáy · Lò xo: chừa 8–10mm đục lỗ"
                                >
                                  Lề gáy
                                </label>
                                <div className="relative">
                                  <input
                                    type="number"
                                    min="0"
                                    step="0.5"
                                    disabled={bookletStyle === 'zine8'}
                                    value={bookletSpineMarginMm}
                                    onChange={(e) => setBookletSpineMarginMm(Math.max(0, parseFloat(e.target.value) || 0))}
                                    className="w-full bg-white border border-slate-200 rounded-lg pl-2 pr-7 py-1 text-xs font-mono disabled:bg-slate-100 disabled:text-slate-400"
                                  />
                                  <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 pointer-events-none">
                                    mm
                                  </span>
                                </div>
                              </div>
                            )}
                          </div>

                          {/* Chiều đẩy Creep (Ghim giữa) */}
                          {bookletStyle === 'saddleStitch' && (
                            <div className="flex items-center justify-between gap-2 text-[10px]">
                              <span className="text-slate-500 font-semibold">Chiều đẩy Creep:</span>
                              <div className="grid grid-cols-2 gap-1 w-36">
                                {[
                                  { id: CREEP_DIRECTIONS.INWARD, label: 'Vào gáy' },
                                  { id: CREEP_DIRECTIONS.OUTWARD, label: 'Ra ngoài' },
                                ].map((dir) => (
                                  <button
                                    key={dir.id}
                                    type="button"
                                    onClick={() => setBookletCreepDirection(dir.id)}
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold border cursor-pointer transition-colors ${bookletCreepDirection === dir.id
                                      ? 'bg-[#DDF5EC] text-[#064E3B] border-[#087F5B]/45'
                                      : 'bg-white text-slate-600 border-slate-200 hover:border-emerald-300'
                                      }`}
                                  >
                                    {dir.label}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}

                          {/* 3-way Booklet Bleed Mode selector */}
                          <div className="grid grid-cols-3 gap-1">
                            {[
                              { id: BOOKLET_BLEED_MODES.DOCUMENT, label: 'Theo file gốc' },
                              { id: BOOKLET_BLEED_MODES.AUTO_EXTEND_3EDGE, label: 'Tự tràn 3 mép' },
                              { id: BOOKLET_BLEED_MODES.NONE, label: 'Tắt bleed' },
                            ].map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => setBookletBleedMode(opt.id)}
                                className={`px-1.5 py-1 rounded-md text-[10px] font-bold border transition-colors cursor-pointer ${bookletBleedMode === opt.id
                                  ? 'bg-[#087F5B] text-white border-[#087F5B]'
                                  : 'bg-white text-slate-600 border-slate-200 hover:border-emerald-300'
                                  }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>

                          {bookletBleedMode === BOOKLET_BLEED_MODES.AUTO_EXTEND_3EDGE && bleedMm > 0 && (
                            <div className="text-[10px] text-[#064E3B] bg-[#DDF5EC]/70 border border-[#087F5B]/25 rounded-md px-2 py-1">
                              Tự lật gương tràn nền ra thêm <strong>+{bleedMm} mm</strong> ở 3 cạnh ngoài (Trên/Dưới/Ngoài) · Cạnh gáy tự động giữ <strong>0 mm</strong>.
                            </div>
                          )}

                          {/* Creep > 2mm safety warning */}
                          {bookletStyle === 'saddleStitch' && pdfPages.length > 4 && Math.max(0, (Math.ceil(pdfPages.length / 4) - 1) * bookletCreep) > 2 && (
                            <div className="text-[10px] text-amber-900 bg-amber-50 border border-amber-200 rounded-md px-2 py-1">
                              ⚠ Tổng Creep = <strong>{((Math.ceil(pdfPages.length / 4) - 1) * bookletCreep).toFixed(2)} mm</strong> (&gt; 2 mm) — nên chuyển sang <strong>May chỉ chia tép</strong> hoặc <strong>Keo gáy</strong>.
                            </div>
                          )}
                        </div>

                        {/* Tự động đánh số trang + Xuất tách 2 file Ruột & Bìa */}
                        <div className="bg-slate-50/80 border border-slate-200 rounded-xl p-2 flex flex-col gap-1.5">
                          <label className="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-700 cursor-pointer">
                            <span>Tự động đánh số trang (UTF-8)</span>
                            <input
                              type="checkbox"
                              className="accent-[#087F5B]"
                              checked={bookletAutoPageNumbers}
                              onChange={(e) => setBookletAutoPageNumbers(e.target.checked)}
                            />
                          </label>
                          {bookletAutoPageNumbers && (
                            <div className="grid grid-cols-2 gap-1.5">
                              <input
                                type="text"
                                value={bookletPageNumPrefix}
                                onChange={(e) => setBookletPageNumPrefix(e.target.value)}
                                placeholder='Tiền tố (vd "Trang ")'
                                className="bg-white border border-slate-200 rounded px-2 py-1 text-[11px]"
                              />
                              <select
                                value={bookletPageNumPos}
                                onChange={(e) => setBookletPageNumPos(e.target.value)}
                                className="bg-white border border-slate-200 rounded px-1.5 py-1 text-[11px]"
                              >
                                <option value="bottomCenter">Giữa chân trang</option>
                                <option value="bottomOuter">Góc ngoài đối xứng</option>
                              </select>
                            </div>
                          )}
                          {sourceFiles.length > 0 && pdfPages.length >= 6 && (
                            <button
                              type="button"
                              data-testid="booklet-split-body-cover-btn"
                              onClick={async () => {
                                try {
                                  const raw = new Uint8Array(await sourceFiles[0].file.arrayBuffer());
                                  const { bodyBytes, coverBytes } = await splitBookletBodyAndCoverPdf(raw, {
                                    coverFrontCount: 2,
                                    coverBackCount: 2,
                                  });
                                  const stem = (sourceFiles[0].file.name || 'book').replace(/\.pdf$/i, '');
                                  const triggerDl = (bytes, name) => {
                                    if (!bytes) return;
                                    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
                                    const a = document.createElement('a');
                                    a.href = url;
                                    a.download = name;
                                    document.body.appendChild(a);
                                    if (!desktop) a.click();
                                    a.remove();
                                    setTimeout(() => URL.revokeObjectURL(url), 4000);
                                  };
                                  if (desktop) await saveBatch([{ name: stem + '_Ruot.pdf', bytes: bodyBytes }, { name: stem + '_Bia.pdf', bytes: coverBytes }], exportFeature());
                                  triggerDl(bodyBytes, `${stem}_Ruot.pdf`);
                                  triggerDl(coverBytes, `${stem}_Bia.pdf`);
                                } catch (e) {
                                  setError(`Lỗi tách Ruột & Bìa: ${e.message}`);
                                }
                              }}
                              className="w-full mt-0.5 py-1.5 px-2 rounded-lg bg-white hover:bg-[#DDF5EC]/60 border border-[#087F5B]/35 text-[#064E3B] text-[11px] font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                            >
                              <PkIcon name="download" className="w-3.5 h-3.5 text-[#087F5B]" />
                              <span>Xuất tách 2 file Ruột.pdf &amp; Bìa.pdf</span>
                            </button>
                          )}
                        </div>

                        {(bookletStyle === 'saddleStitch' || bookletStyle === 'perfectBound') && (
                          <label className="flex items-center justify-between gap-2 text-[11px] text-slate-600 cursor-pointer">
                            <span>Giữ 2 trang bìa sau ở cuối sách</span>
                            <input
                              type="checkbox"
                              className="accent-[#087F5B]"
                              checked={coverPagesAtEnd > 0}
                              onChange={(e) => setCoverPagesAtEnd(e.target.checked ? 2 : 0)}
                            />
                          </label>
                        )}
                      </div>
                    ) : null}

                    {inspectorTab === 'basic' && (
                      <button
                        type="button"
                        onClick={() => setInspectorTab('advanced')}
                        className="w-full mt-1 px-3 py-2 rounded-xl border border-dashed border-[#CBD5E1] hover:border-[#087F5B] bg-[#F8FAFC] hover:bg-[#DDF5EC]/50 text-[11px] font-semibold text-[#475569] hover:text-[#064E3B] flex items-center justify-between gap-2 cursor-pointer transition-colors"
                      >
                        <span>
                          {mode === 'sticker'
                            ? '⚙️ Chỉnh Boong, Cắt 1 dao, 2 mặt & Xuất ảnh'
                            : mode === 'booklet'
                              ? '⚙️ Chỉnh Dấu xén, Báo cáo & Xuất ảnh'
                              : '⚙️ Sổ liên, Mẹc bìa, Slug, Dấu xén & Xuất ảnh'}
                        </span>
                        <span className="font-bold shrink-0">Nâng cao →</span>
                      </button>
                    )}

                    {/* Marks & Job Checks (Progressive Disclosure: Nâng cao tab) */}
                    {inspectorTab === 'advanced' && (
                      <>
                        <div className="flex flex-col gap-2 pt-2 border-t border-slate-100">
                          {mode !== 'sticker' ? (
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-bold text-slate-800">4. Dấu xén &amp; Báo cáo</span>
                              <button
                                onClick={() => setShowTrimMarkModal(true)}
                                className="text-[11px] font-semibold text-[#087F5B] hover:underline cursor-pointer"
                              >
                                ⚙️ Tuỳ chỉnh Dấu Xén
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-bold text-slate-800">4. Tùy chọn hiển thị &amp; Báo cáo</span>
                            </div>
                          )}
                          <div className="grid grid-cols-[1.45fr_1fr_1fr] gap-2">
                            <select
                              value={markStyle}
                              onChange={(e) => setMarkStyle(e.target.value)}
                              className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs"
                            >
                              <option value="western">Bon 1 vạch</option>
                              <option value="tonbo">Tonbo Nhật</option>
                              <option value="none">Tắt bon</option>
                            </select>
                            <input
                              type="number"
                              min="1"
                              value={markLength}
                              onChange={(e) => setMarkLength(Math.max(1, parseFloat(e.target.value) || 5))}
                              title="Chiều dài bon (mm)"
                              className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                            />
                            <input
                              type="number"
                              min="0.5"
                              step="0.5"
                              value={markOffset}
                              onChange={(e) => setMarkOffset(Math.max(0.5, parseFloat(e.target.value) || 3))}
                              title="Khoảng cách bon (mm)"
                              className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono"
                            />
                          </div>
                          <div className="grid grid-cols-2 gap-1.5 text-[11px] text-slate-600">
                            <label className="flex items-center gap-1.5 cursor-pointer">
                              <input type="checkbox" className="accent-[#087F5B]" checked={registrationMarks} onChange={(e) => setRegistrationMarks(e.target.checked)} />
                              Ốc chồng màu
                            </label>
                            <label className="flex items-center gap-1.5 cursor-pointer">
                              <input type="checkbox" className="accent-[#087F5B]" checked={registrationColor} onChange={(e) => setRegistrationColor(e.target.checked)} />
                              Registration 4 màu
                            </label>
                            <label className="flex items-center gap-1.5 cursor-pointer">
                              <input type="checkbox" className="accent-[#087F5B]" checked={showSlugLine} onChange={(e) => setShowSlugLine(e.target.checked)} />
                              Slug chân tờ
                            </label>
                            <label className="flex items-center gap-1.5 cursor-pointer">
                              <input type="checkbox" className="accent-[#087F5B]" checked={showBleedOverlay} onChange={(e) => setShowBleedOverlay(e.target.checked)} />
                              Soi Bleed đỏ
                            </label>
                            <label className="flex items-center gap-1.5 cursor-pointer">
                              <input type="checkbox" className="accent-[#087F5B]" checked={showSafeArea} onChange={(e) => setShowSafeArea(e.target.checked)} />
                              Vùng an toàn
                            </label>
                            <div className="flex items-center gap-1">
                              <span className="text-[10px] text-slate-500">Safe (mm):</span>
                              <input
                                type="number"
                                min="0"
                                step="0.5"
                                value={safeInsetMm}
                                onChange={(e) => setSafeInsetMm(Math.max(0, parseFloat(e.target.value) || 0))}
                                className="w-12 bg-white border border-slate-200 rounded px-1.5 py-0.5 text-[11px] font-mono"
                              />
                            </div>
                          </div>
                        </div>

                        {/* Job Checks Section (compact inside Settings Panel) */}
                        {!isV1StickerActive && plan.jobChecks && plan.jobChecks.length > 0 && (
                          <div className="pt-2 border-t border-slate-100 flex flex-col gap-1.5">
                            <div className="flex items-center justify-between">
                              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                                KIỂM TRA BÀI (JOB CHECKS)
                              </span>
                              {(() => {
                                const warnCount = plan.jobChecks.filter((c) => c.level !== 'ok').length;
                                return (
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${warnCount === 0
                                      ? 'bg-[#E6F4EF] text-[#087F5B]'
                                      : 'bg-amber-50 text-amber-700 border border-amber-200'
                                      }`}
                                  >
                                    {warnCount === 0 ? 'Đạt chuẩn' : `${warnCount} lưu ý`}
                                  </span>
                                );
                              })()}
                            </div>
                            <div className="flex flex-col gap-1 max-h-36 overflow-y-auto pr-0.5">
                              {plan.jobChecks.map((chk) => (
                                <div
                                  key={chk.id}
                                  className={`rounded-lg px-2 py-1.5 border text-[10px] ${chk.level === 'error'
                                    ? 'bg-rose-50 border-rose-200 text-rose-800'
                                    : chk.level === 'warn'
                                      ? 'bg-amber-50/70 border-amber-200 text-amber-900'
                                      : 'bg-[#FAFBF9] border-slate-200 text-slate-700'
                                    }`}
                                >
                                  <div className="font-bold">{chk.title}</div>
                                  <div className="opacity-80 mt-0.5">{chk.detail}</div>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    )}

                    {/* Export Buttons */}
                    <div className="flex flex-col gap-2 pt-2 border-t border-slate-100">
                      {inspectorTab === 'advanced' && (
                        <>
                          {mode === 'sticker' ? (
                            <>
                              {isV1StickerActive && (
                                <>
                                  {Array.isArray(v1LastExport?.aiDownloadLinks) && v1LastExport.aiDownloadLinks.length > 0 && (
                                    <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 p-2 flex flex-col gap-1.5 text-[10px]">
                                      <div className="font-bold text-indigo-900">
                                        📥 File AI đã tạo ({v1LastExport.aiDownloadLinks.length} trang) — bấm nếu trình duyệt chặn tải tự động:
                                      </div>
                                      <div className="flex flex-wrap gap-1">
                                        {v1LastExport.aiDownloadLinks.map((lnk) => (
                                          <button
                                            key={lnk.fileName}
                                            type="button"
                                            onClick={async () => {
                                              try {
                                                if (desktop) return saveFile(lnk.fileName, lnk.bytes, lnk.billingFeature || exportFeature('ai')).catch(() => { });
                                                if (typeof window.showSaveFilePicker === 'function' && lnk.bytes) {
                                                  const handle = await window.showSaveFilePicker({
                                                    suggestedName: lnk.fileName,
                                                    types: [
                                                      {
                                                        description: 'Adobe Illustrator (.ai)',
                                                        accept: { 'application/pdf': ['.ai'] },
                                                      },
                                                    ],
                                                  });
                                                  const writable = await handle.createWritable();
                                                  await writable.write(lnk.bytes);
                                                  await writable.close();
                                                  return;
                                                }
                                              } catch (pickErr) {
                                                if (pickErr?.name === 'AbortError') return;
                                              }
                                  : v1LastExport?.machineReport || v1PlanState?.machineReport;
                                const badgeCls = (st) =>
                                        st === 'PASS'
                                        ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                                        : st === 'WARNING'
                                        ? 'bg-amber-100 text-amber-800 border-amber-300'
                                        : 'bg-rose-100 text-rose-800 border-rose-300';
                                        return (
                                        <>
                                          <div className="flex items-center justify-between gap-1">
                                            <span className="font-bold text-slate-700">Hình học CUT/BLEED:</span>
                                            <span className={`px-1.5 py-0.5 rounded border font-extrabold whitespace-nowrap shrink-0 ${badgeCls(geo?.status)}`}>
                                              {geo?.status || '—'}
                                            </span>
                                          </div>
                                          <div className="flex items-center justify-between gap-1">
                                            <span className="font-bold text-slate-700">Tương thích máy ({mac?.profileLabel}):</span>
                                            <span className={`px-1.5 py-0.5 rounded border font-extrabold whitespace-nowrap shrink-0 ${badgeCls(mac?.status)}`}>
                                              {mac?.status || '—'}
                                            </span>
                                          </div>
                                          {mac?.blockers?.length > 0 && (
                                            <div className="text-rose-700 font-semibold leading-snug pt-0.5 border-t border-slate-200">
                                              ⛔ {mac.blockers[0].message}
                                            </div>
                                          )}
                                          {mac?.blockers?.length === 0 && mac?.warnings?.length > 0 && (
                                            <div className="text-amber-800 leading-snug pt-0.5 border-t border-slate-200">
                                              ⚠️ {mac.warnings[0].message}
                                            </div>
                                          )}
                                        </>
                                        );
                              })()}
                                      </div>
                          )}
                                    </>
                                  )}
                                </>
                              ) : null}

                              {/* Phase 1: Raster PNG/JPG Export (150 / 300 / 600 DPI) */}
                              <div className="rounded-lg border border-slate-200 bg-slate-50/90 p-2 flex flex-col gap-1.5">
                                <div className="flex items-center justify-between text-[10px] font-extrabold text-slate-700">
                                  <span>🖼️ Xuất ảnh PNG/JPG</span>
                                  <span className="font-mono text-slate-500">{rasterDpi} DPI</span>
                                </div>
                                <div className="flex items-center gap-1">
                                  <select
                                    value={rasterFormat}
                                    onChange={(e) => setRasterFormat(e.target.value)}
                                    className="bg-white border border-slate-200 rounded px-1.5 py-1 text-[10.5px] font-bold text-slate-800"
                                  >
                                    <option value="png">PNG</option>
                                    <option value="jpg">JPG</option>
                                  </select>
                                  <select
                                    value={rasterDpi}
                                    onChange={(e) => setRasterDpi(Number(e.target.value))}
                                    className="bg-white border border-slate-200 rounded px-1.5 py-1 text-[10.5px] font-mono font-bold text-slate-800"
                                  >
                                    {RASTER_DPI_OPTIONS.map((dpiOpt) => (
                                      <option key={dpiOpt} value={dpiOpt}>
                                        {dpiOpt} DPI
                                      </option>
                                    ))}
                                  </select>
                                  <button
                                    type="button"
                                    onClick={handleExportRaster}
                                    disabled={
                                      loading ||
                                      rasterExporting ||
                                      (isV1StickerActive ? !v1PlanState?.supported || !v1PlanState?.checkpoint : sourceFiles.length === 0)
                                    }
                                    className="flex-1 py-1 px-2 rounded bg-slate-800 hover:bg-slate-900 text-white text-[10.5px] font-bold cursor-pointer disabled:opacity-40 truncate"
                                  >
                                    {rasterExporting ? 'Đang xuất...' : `Xuất ${rasterFormat.toUpperCase()}`}
                                  </button>
                                </div>
                                {rasterStatusNote && (
                                  <div className="text-[9.5px] text-slate-600 leading-snug">{rasterStatusNote}</div>
                                )}
                              </div>
                              {mode === 'sticker' && isV1StickerActive && (
                                <div
                                  data-testid="production-package-bar"
                                  className="rounded-lg border border-[#087F5B]/25 bg-[#F8FAFC] p-2 flex flex-col gap-1.5"
                                >
                                  <div className="flex items-center justify-between gap-1.5">
                                    <span className="text-[10px] font-extrabold text-[#064E3B] uppercase">
                                      Gói xuất nâng cao (.ZIP)
                                    </span>
                                    <select
                                      data-testid="production-target-select"
                                      value={productionTarget}
                                      onChange={(e) => setProductionTarget(e.target.value)}
                                      className="bg-white border border-slate-300 rounded px-1.5 py-0.5 text-[10.5px] font-bold text-slate-800"
                                    >
                                      {Object.values(PRODUCTION_TARGET_META).map((meta) => (
                                        <option key={meta.id} value={meta.id}>
                                          {meta.shortLabel}
                                        </option>
                                      ))}
                                    </select>
                                  </div>

                                  {productionTarget === PRODUCTION_TARGETS.CAMERACUT && (
                                    <div className="flex items-center gap-3 text-[10px] text-slate-700">
                                      <label className="flex items-center gap-1 cursor-pointer">
                                        <input
                                          type="checkbox"
                                          checked={cameraCutIncludeSvg}
                                          onChange={(e) => setCameraCutIncludeSvg(e.target.checked)}
                                          className="accent-[#087F5B]"
                                        />
                                        SVG chuẩn mm
                                      </label>
                                      <label className="flex items-center gap-1 cursor-pointer">
                                        <input
                                          type="checkbox"
                                          checked={cameraCutIncludeDxf}
                                          onChange={(e) => setCameraCutIncludeDxf(e.target.checked)}
                                          className="accent-[#087F5B]"
                                        />
                                        DXF chuẩn mm
                                      </label>
                                    </div>
                                  )}

                                  {productionTarget === PRODUCTION_TARGETS.ILLUSTRATOR && (
                                    <label className="flex items-center gap-1.5 text-[10px] text-slate-700 cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={illustratorIncludeJsx}
                                        onChange={(e) => setIllustratorIncludeJsx(e.target.checked)}
                                        className="accent-[#087F5B]"
                                      />
                                      Kèm script mở nhanh Illustrator (.jsx — nâng cao)
                                    </label>
                                  )}

                                  <div
                                    data-testid="production-package-manifest"
                                    className="text-[9.5px] text-slate-600 bg-white border border-slate-200 rounded px-2 py-1 flex flex-col gap-0.5 max-h-16 overflow-y-auto"
                                  >
                                    <div className="font-semibold text-slate-700">
                                      Gồm {packageManifestPreview.entries.length} tệp đồng bộ:
                                    </div>
                                    {packageManifestPreview.entries.map((entry) => (
                                      <div key={entry.name} className="truncate font-mono text-[9px]">
                                        • {entry.name} — <span className="font-sans text-slate-500">{entry.role}</span>
                                      </div>
                                    ))}
                                  </div>

                                  <button
                                    type="button"
                                    data-testid="export-production-package-btn"
                                    onClick={handleExportProductionPackage}
                                    disabled={!isExportSynced}
                                    className={`w-full py-1.5 px-3 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${!isExportSynced
                                      ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                                      : 'bg-slate-800 hover:bg-slate-900 text-white shadow-xs'
                                      }`}
                                  >
                                    <PkIcon name="download" className="w-3.5 h-3.5 shrink-0" />
                                    <span>
                                      {!isExportSynced
                                        ? isRecomputingPlan || v1PlanLoading
                                          ? 'Đang đồng bộ bài bình...'
                                          : 'Chưa đủ điều kiện xuất'
                                        : `Xuất gói ZIP (${PRODUCTION_TARGET_META[productionTarget]?.shortLabel || 'ZIP'})`}
                                    </span>
                                  </button>
                                </div>
                              )}
                            </>
                          )}
                        </div>
                    </div>

                    {/* STICKY BOTTOM EXPORT BAR (always visible without scrolling; dropdown opens upward) */}
                    <div className="shrink-0 bg-white border-t border-[#E2E8F0] px-3.5 py-2.5 flex flex-col gap-2 shadow-[0_-4px_12px_rgba(15,23,42,0.06)]">
                      {mode === 'sticker' && isV1StickerActive && (
                        <StickerPreflightPanel
                          report={stickerPreflight}
                          pending={isRecomputingPlan || v1PlanLoading}
                          sheetIndex={currentSheetIndex}
                          onShowLocation={handleShowPreflightLocation}
                          onFix={handlePrintKitAutoFix}
                        />
                      )}
                      {mode === 'sticker' && (
                        <button
                          type="button"
                          data-testid="export-cut-ai-btn"
                          onClick={() => handleDownload('ai_cut_only')}
                          disabled={!isExportSynced}
                          title="Xuất File BẾ (.AI) đường cắt chuẩn vector Spot CutContour + Boong (không artwork, không nét bleed)"
                          className="w-full py-2 px-3 rounded-lg bg-white hover:bg-[#FDF2F8] border border-[#DB2777] text-[#9D174D] text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shadow-2xs"
                        >
                          <PkIcon name="blade" className="w-3.5 h-3.5 shrink-0 text-[#DB2777]" />
                          <span>Xuất File BẾ (.AI)</span>
                        </button>
                      )}

                      {/* Compact 3-line Print Color Mode (RGB/PNG -> DeviceCMYK + K100) */}
                      <div className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-2 flex flex-col gap-1.5">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
                            Hệ màu in PDF
                          </span>
                          <button
                            type="button"
                            onClick={() => setShowAdvancedColor((v) => !v)}
                            className="text-[10px] font-semibold text-[#087F5B] hover:underline cursor-pointer"
                          >
                            {showAdvancedColor ? 'Ẩn cấu hình ▴' : 'Cấu hình ▾'}
                          </button>
                        </div>
                        <div className="grid grid-cols-3 gap-1 p-0.5 rounded-md bg-white border border-[#E2E8F0]">
                          {[
                            { id: COLOR_TARGET_MODES.KEEP, label: 'Màu gốc' },
                            { id: COLOR_TARGET_MODES.CMYK, label: 'CMYK chuẩn' },
                            { id: COLOR_TARGET_MODES.GRAYSCALE, label: 'Đen trắng' },
                          ].map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => setExportColorMode(opt.id)}
                              className={`py-1 px-1.5 rounded text-[10.5px] font-bold transition-colors cursor-pointer ${exportColorMode === opt.id
                                ? 'bg-[#087F5B] text-white shadow-2xs'
                                : 'text-[#475569] hover:bg-[#F1F5F9]'
                                }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                        {exportColorMode !== COLOR_TARGET_MODES.KEEP && (
                          <div className="flex items-center justify-between gap-2 text-[10px]">
                            <label className="flex items-center gap-1.5 font-semibold text-[#334155] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={exportPreserveK100}
                                onChange={(e) => setExportPreserveK100(e.target.checked)}
                                className="accent-[#087F5B]"
                              />
                              <span>Ép đen thuần K=100%</span>
                            </label>
                            <span className="font-mono text-[9.5px] text-[#087F5B] font-bold shrink-0">
                              {exportColorMode === COLOR_TARGET_MODES.GRAYSCALE
                                ? 'Gray K100'
                                : `${exportCmykProfile} · ≤300%`}
                            </span>
                          </div>
                        )}
                        {showAdvancedColor && exportColorMode === COLOR_TARGET_MODES.CMYK && (
                          <select
                            value={exportCmykProfile}
                            onChange={(e) => setExportCmykProfile(e.target.value)}
                            className="w-full h-7 bg-white border border-[#CBD5E1] rounded px-2 text-[10.5px] font-semibold text-[#17212F]"
                          >
                            {Object.values(CMYK_PROFILES).map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.label}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>

                      {/* UX-2 Unified Export Split Button (1 Primary #087F5B CTA + Compact Drop-Up Menu) */}
                      <ExportSplitButton
                        dropUp
                        fullWidth
                        primaryLabel={
                          loading
                            ? 'Đang xuất...'
                            : !isExportSynced && (isRecomputingPlan || v1PlanLoading)
                              ? 'Đang cập nhật...'
                              : mode === 'booklet'
                                ? 'Xuất PDF Sách'
                                : 'Xuất File IN (.PDF)'
                        }
                        onPrimaryClick={() => handleDownload('print')}
                        primaryDisabled={!isExportSynced}
                        loading={loading || exporting}
                        menuItems={[
                          ...(mode === 'sticker'
                            ? [
                              {
                                id: 'sop_pair_export',
                                label: 'Xuất cả cặp (File In .PDF + File Bế .AI)',
                                disabled: !isExportSynced || !isV1StickerActive,
                                onClick: handleExportSopPair,
                              },
                              {
                                id: 'ai_cut_only',
                                label: 'Xuất File Cắt sạch (.ai — chỉ Boong + Khuôn bế)',
                                disabled: !isExportSynced,
                                onClick: () => handleDownload('ai_cut_only'),
                              },
                            ]
                            : []),
                          ...(mode === 'booklet'
                            ? [
                              {
                                id: 'booklet_job_ticket',
                                label: 'Xuất Phiếu Lệnh Bình Sách (Job Ticket PDF)',
                                disabled: loading || sourceFiles.length === 0,
                                onClick: handleExportBookletJobTicket,
                              },
                            ]
                            : []),
                          {
                            id: 'raster_export',
                            label: `Xuất ảnh PNG/JPG (${rasterFormat.toUpperCase()} · ${rasterDpi} DPI)`,
                            disabled:
                              loading ||
                              rasterExporting ||
                              (isV1StickerActive
                                ? !v1PlanState?.supported || !v1PlanState?.checkpoint
                                : sourceFiles.length === 0),
                            onClick: handleExportRaster,
                          },
                        ]}
                      />

                      {mode === 'booklet' && (
                        <button
                          type="button"
                          data-testid="booklet-job-ticket-btn"
                          disabled={loading || sourceFiles.length === 0}
                          onClick={handleExportBookletJobTicket}
                          className="w-full py-1.5 px-2.5 rounded-lg bg-white hover:bg-[#DDF5EC] border border-[#087F5B] text-[#064E3B] text-[11px] font-bold flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed transition-colors shadow-2xs"
                        >
                          <PkIcon name="file" className="w-3.5 h-3.5 shrink-0 text-[#087F5B]" />
                          <span>Xuất Phiếu Lệnh Bình Sách (PDF)</span>
                        </button>
                      )}
                    </div>
                </aside>
              )}
            </>
          )}

        {/* 4B. FAR-RIGHT MODULE TOOLS DOCK (PrynX-style collapsible: 208-232px expanded <-> 52px icon rail) */}
        <aside
          className={`${isFocusMode
            ? 'hidden'
            : isToolRailCollapsed
              ? 'w-[52px] px-1.5 py-2'
              : 'w-[208px] xl:w-[232px] p-2'
            } pk-panel-transition bg-white border-l border-[#E2E8F0] flex flex-col gap-2 shrink-0 h-full overflow-y-auto select-none`}
        >
          {/* Top Collapse / Search Header */}
          {isToolRailCollapsed ? (
            <button
              type="button"
              onClick={() => setIsToolRailCollapsed(false)}
              title="Mở rộng menu công cụ"
              className="w-9 h-8 mx-auto rounded-md bg-[#F8FAFC] hover:bg-[#DDF5EC] border border-[#E2E8F0] hover:border-[#087F5B]/40 text-[#475569] hover:text-[#087F5B] flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              <PkIcon name="chevronsLeft" className="w-4 h-4" />
            </button>
          ) : (
            <div className="flex items-center gap-1.5 shrink-0">
              <div className="relative flex-1 min-w-0">
                <PkIcon name="search" className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={toolSearch}
                  onChange={(e) => setToolSearch(e.target.value)}
                  placeholder="Tìm công cụ..."
                  className="w-full h-8 bg-[#F3F5F7] border border-[#E2E8F0] focus:bg-white focus:border-[#087F5B] focus:outline-none rounded-md pl-8 pr-2 text-xs text-[#17212F] placeholder:text-[#94A3B8]"
                />
              </div>
              <button
                type="button"
                onClick={() => setIsToolRailCollapsed(true)}
                title="Thu gọn menu công cụ (»)"
                className="w-8 h-8 rounded-md bg-[#F8FAFC] hover:bg-[#DDF5EC] border border-[#E2E8F0] hover:border-[#087F5B]/40 text-[#64748B] hover:text-[#087F5B] flex items-center justify-center transition-colors cursor-pointer shrink-0"
              >
                <PkIcon name="chevronsRight" className="w-4 h-4" />
              </button>
            </div>
          )}

          {[
            {
              group: 'BÀN LÀM VIỆC',
              items: [
                {
                  id: 'viewer',
                  label: 'Xem trang PDF gốc',
                  icon: 'eye',
                  badge: 'Gốc',
                  tip: 'Kiểm tra từng trang PDF gốc, kích thước và TrimBox',
                },
                {
                  id: 'guide',
                  label: 'Hướng dẫn nhanh',
                  icon: 'book',
                  badge: '5 bước',
                  tip: 'Hướng dẫn sử dụng PrintKit nhanh trong 5 bước cho từng khu làm việc',
                },
              ],
            },
            {
              group: 'BÌNH BÀI IN',
              items: [
                {
                  id: 'namecard',
                  label: 'Bình Cắt Xén',
                  icon: 'grid',
                  badge: 'N-Up',
                  tip: 'Xếp tối ưu Namecard, Tờ rơi, Voucher (Dutch Cut, 2 mặt)',
                },
                {
                  id: 'sticker',
                  label: 'Bình Tem Bế',
                  icon: 'sticker',
                  badge: 'Boong',
                  tip: 'Lồng ghép 1:1 tem nhãn Decal + Boong định vị máy cắt',
                },
                {
                  id: 'booklet',
                  label: 'Bình Sách & Tạp chí',
                  icon: 'book',
                  badge: '3D',
                  tip: 'Đảo trang đóng ghim, keo gáy, Wire-O, Zine + Xem 3D',
                },
              ],
            },
            {
              group: 'CHUẨN HÓA & ĐƯỜNG CẮT',
              items: [
                {
                  id: 'bleed',
                  label: 'Bù xén - Tạo đường cắt',
                  icon: 'blade',
                  badge: 'Trace',
                  tip: 'Tách nhiều tem 300 DPI, tạo CutContour & Bleed Bézier',
                },
              ],
            },
            {
              group: 'XỬ LÝ FILE (FILE PREP)',
              items: [
                {
                  id: 'resize',
                  label: 'Co giãn trang (Resize)',
                  icon: 'resize',
                  badge: 'PRO',
                  tip: 'Đổi khổ trang PDF hàng loạt và tự động thêm Bleed',
                },
                {
                  id: 'organizer',
                  label: 'Xáo trộn trang',
                  icon: 'shuffle',
                  badge: 'Pages',
                  tip: 'Kéo thả đổi vị trí, xoay, nhân bản và bù trang trắng',
                },
                {
                  id: 'crop',
                  label: 'Cắt khổ trang (Crop)',
                  icon: 'crop',
                  badge: 'Crop',
                  tip: 'Cắt bỏ lề thừa, bon cũ theo 4 cạnh hoặc vùng mực',
                },
                {
                  id: 'trimShift',
                  label: 'Trim & Shift',
                  icon: 'shift',
                  badge: 'PRO',
                  tip: 'Dịch chuyển nội dung trang Chẵn / Lẻ để chừa lề gáy',
                },
                {
                  id: 'overlay',
                  label: 'Đóng dấu / Watermark',
                  icon: 'layers',
                  badge: 'Logo',
                  tip: 'Chèn chữ bản quyền, watermark mờ hoặc logo thương hiệu lên trang PDF',
                },
                {
                  id: 'headerFooter',
                  label: 'Đánh số trang & Header/Footer',
                  icon: 'hash',
                  badge: 'PDF',
                  tip: 'Chèn số trang, tiêu đề đầu/chân trang PDF',
                },
                {
                  id: 'split',
                  label: 'Tách file PDF (Split)',
                  icon: 'scissors',
                  badge: 'Split',
                  tip: 'Tách theo khoảng trang hoặc chia nhỏ file PDF',
                },
                {
                  id: 'insertPages',
                  label: 'Chèn / Gộp trang PDF',
                  icon: 'layers',
                  badge: 'Merge',
                  tip: 'Chèn thêm trang từ file PDF khác vào vị trí bất kỳ',
                },
                {
                  id: 'pdfOverlay',
                  label: 'Chồng lớp PDF (Overlay)',
                  icon: 'layers',
                  badge: 'Stamp',
                  tip: 'Chồng nền / mẫu biểu PDF (Background / Stamp)',
                },
                {
                  id: 'flipShuffle',
                  label: 'Đảo mặt & Lật trang',
                  icon: 'shuffle',
                  badge: 'Flip',
                  tip: 'Đảo ngược thứ tự, trộn Chẵn/Lẻ, lật gương trang PDF',
                },
                {
                  id: 'splitSheet',
                  label: 'Tách tờ tem gộp',
                  icon: 'scissors',
                  badge: 'Tem',
                  tip: 'Tách trang bày nhiều mẫu tem thành từng mẫu lẻ vector',
                },
                {
                  id: 'colorManage',
                  label: 'Quản lý màu & Nét mảnh',
                  icon: 'layers',
                  badge: 'CMYK',
                  tip: 'Rich Black → K100, CMYK/Grayscale, thay màu Swatch & sửa nét < 0.25pt',
                },
              ],
            },
            {
              group: 'DỮ LIỆU & KIỂM TRA',
              items: [
                {
                  id: 'numbering',
                  label: 'Chạy số nhảy',
                  icon: 'hash',
                  badge: 'PRO',
                  tip: 'Đánh số vé, phiếu bảo hành, hóa đơn & xếp Cut & Stack',
                },
                {
                  id: 'vdp',
                  label: 'Trộn dữ liệu (VDP)',
                  icon: 'database',
                  badge: 'PRO',
                  tip: 'Đổ danh sách Excel/CSV & mã QR Code vector lên mẫu PDF',
                },
                {
                  id: 'preflight',
                  label: 'Preflight chuẩn in',
                  icon: 'preflight',
                  badge: 'PRO',
                  tip: 'Kiểm tra kích thước, TrimBox, RGB và vùng an toàn mép cắt',
                },
                {
                  id: 'quote',
                  label: 'Báo giá & Giá thành',
                  icon: 'calculator',
                  badge: 'PRO',
                  tip: 'Tính nhanh giá vốn & báo giá in dựa trên số tờ bình',
                },
              ],
            },
            {
              group: 'KHUÔN BẾ BAO BÌ',
              items: [
                {
                  id: 'dieline',
                  label: 'Khuôn Bế 2D & 3D',
                  icon: 'box',
                  badge: '3D',
                  tip: 'Thiết kế khuôn hộp giấy 2D và gập mô phỏng 3D',
                },
                {
                  id: 'library',
                  label: 'Thư viện mẫu ECMA',
                  icon: 'layers',
                  badge: '5 mẫu',
                  tip: 'Chọn nhanh khuôn hộp chuẩn ngành bao bì ECMA',
                },
              ],
            },
          ].map((grp, grpIdx) => {
            const q = isToolRailCollapsed ? '' : toolSearch.trim().toLowerCase();
            const visibleItems = grp.items.filter(
              (it) => !q || it.label.toLowerCase().includes(q) || it.badge.toLowerCase().includes(q)
            );
            if (visibleItems.length === 0) return null;
            if (isToolRailCollapsed) {
              return (
                <div
                  key={grp.group}
                  className={`flex flex-col items-center gap-1 ${grpIdx > 0 ? 'pt-1.5 border-t border-[#E2E8F0]' : ''}`}
                >
                  {visibleItems.map((tool) => {
                    const active = activeStudio === tool.id;
                    return (
                      <button
                        key={tool.id}
                        type="button"
                        title={`${tool.label} — ${tool.tip}`}
                        aria-label={tool.label}
                        onClick={() => {
                          setActiveStudio(tool.id);
                          setShowSettingsPanel(tool.id !== 'viewer');
                          setCurrentSheetIndex(0);
                        }}
                        className={`w-9 h-9 rounded-lg border flex items-center justify-center transition-colors cursor-pointer ${active
                          ? 'bg-[#DDF5EC] border-[#087F5B]/45 text-[#087F5B] shadow-2xs'
                          : 'bg-transparent border-transparent hover:bg-[#F3F5F7] text-[#64748B] hover:text-[#17212F]'
                          }`}
                      >
                        <PkIcon name={tool.icon} className="w-4 h-4 shrink-0" />
                      </button>
                    );
                  })}
                </div>
              );
            }
            return (
              <div key={grp.group} className="flex flex-col gap-0.5">
                <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-[#64748B]">
                  {grp.group}
                </div>
                {visibleItems.map((tool) => {
                  const active = activeStudio === tool.id;
                  return (
                    <button
                      key={tool.id}
                      type="button"
                      title={tool.tip}
                      onClick={() => {
                        setActiveStudio(tool.id);
                        setShowSettingsPanel(tool.id !== 'viewer');
                        setCurrentSheetIndex(0);
                      }}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-md border text-left transition-colors cursor-pointer ${active
                        ? 'bg-[#DDF5EC] border-[#087F5B]/35 text-[#064E3B]'
                        : 'bg-transparent border-transparent hover:bg-[#F3F5F7] text-[#17212F]'
                        }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <PkIcon
                          name={tool.icon}
                          className={`w-4 h-4 shrink-0 ${active ? 'text-[#087F5B]' : 'text-[#64748B]'}`}
                        />
                        <span className="text-[12.5px] font-medium truncate">{tool.label}</span>
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9px] font-bold shrink-0 ${active
                          ? 'bg-[#087F5B] text-white'
                          : tool.badge === 'PRO'
                            ? 'bg-amber-50 text-amber-700 border border-amber-200/80'
                            : 'bg-[#F3F5F7] text-[#64748B]'
                          }`}
                      >
                        {tool.badge}
                      </span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </aside>
      </div>

      {/* Popup Modal: Tuỳ chỉnh Dấu Xén (Exact Image 6 UX) */}
      {showTrimMarkModal && (
        <div
          onClick={() => setShowTrimMarkModal(false)}
          className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-2xs flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-2xl p-5 flex flex-col gap-4"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
              <h3 className="text-sm font-extrabold text-slate-900">Tuỳ chỉnh Dấu Xén</h3>
              <button
                onClick={() => setShowTrimMarkModal(false)}
                className="w-7 h-7 rounded-lg hover:bg-slate-100 text-slate-400 hover:text-slate-700 text-base cursor-pointer"
              >
                ×
              </button>
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-xs font-bold text-slate-700">Kiểu Dấu Xén</span>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  onClick={() => setMarkStyle('western')}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${markStyle === 'western'
                    ? 'bg-indigo-50/70 border-indigo-600 ring-2 ring-indigo-500/15'
                    : 'bg-white border-slate-200 hover:bg-slate-50'
                    }`}
                >
                  <div className="text-xs font-bold text-slate-900">Tiêu chuẩn</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Nét đơn ở góc (Western)</div>
                </button>
                <button
                  onClick={() => setMarkStyle('tonbo')}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${markStyle === 'tonbo'
                    ? 'bg-indigo-50/70 border-indigo-600 ring-2 ring-indigo-500/15'
                    : 'bg-white border-slate-200 hover:bg-slate-50'
                    }`}
                >
                  <div className="text-xs font-bold text-slate-900">Nét đôi (Nhật)</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Trim + Bleed (トンボ)</div>
                </button>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-xs font-bold text-slate-700">Kích Thước Dấu Xén (mm)</span>
              <div className="grid grid-cols-3 gap-2.5">
                <div className="flex flex-col gap-1">
                  <label className="text-[11px] text-slate-500">Khoảng cách tới bài</label>
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    value={markOffset}
                    onChange={(e) => setMarkOffset(Math.max(0, parseFloat(e.target.value) || 1))}
                    className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-[11px] text-slate-500">Độ dài dấu</label>
                  <input
                    type="number"
                    min="1"
                    step="0.5"
                    value={markLength}
                    onChange={(e) => setMarkLength(Math.max(1, parseFloat(e.target.value) || 2))}
                    className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-[11px] text-slate-500">Độ dày nét (pt)</label>
                  <input
                    type="number"
                    min="0.1"
                    max="2"
                    step="0.05"
                    value={markThicknessPt}
                    onChange={(e) => setMarkThicknessPt(Math.max(0.1, parseFloat(e.target.value) || 0.25))}
                    className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between pt-3 border-t border-slate-100">
              <button
                onClick={() => {
                  setMarkStyle('western');
                  setMarkOffset(1);
                  setMarkLength(2);
                  setMarkThicknessPt(0.25);
                }}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                Khôi phục mặc định
              </button>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setShowTrimMarkModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-bold text-slate-700 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  onClick={() => {
                    if (mode === 'sticker' && stickerTrimMarks === 'none') {
                      setStickerTrimMarks('guillotine');
                    }
                    setShowTrimMarkModal(false);
                  }}
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold cursor-pointer shadow-xs"
                >
                  Áp dụng
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <PkShortcutsModal open={showShortcutsModal} onClose={() => setShowShortcutsModal(false)} />
    </div>
  );
}
