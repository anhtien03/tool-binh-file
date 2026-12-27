/**
 * Sticker Pipeline V3 — 7-Stage Modular Orchestrator + 0mm Base-Model LRU Cache
 *
 * Pipeline Architecture:
 *  Stage 1 (`imagePreprocessor.js`)      : Continuous-alpha bilinear downscale & exterior-only white BFS knockout
 *  Stage 2 (`backgroundSegmenter.js`)    : Whole-sheet SMask trap guard + Alpha / Opaque-White-BG sub-pixel field
 *  Stage 3 (`objectGrouper.js`)          : 8-CC labeling, safe silhouette touching-split, true-boundary satellite grouping
 *  Stage 4 (`outerContourExtractor.js`)  : Sub-pixel Marching Squares + Parent-Child Hierarchy Tree + Taubin 0mm models
 *  --- [4-Entry WeakMap + Signature LRU Cache Boundary: changing offset/bleed/shape/overrides skips Stages 1–4!] ---
 *  Stage 6 (`offsetAndBleedGenerator.js`): Separated Clipper2 64-bit Offset-First + local satellite bridge + Bleed
 *  Stage 5 (`contourValidator.js`)       : Studio geometry + CW/CCW winding + hole containment + whole-sheet wrapper QA
 *  Stage 7 (`cutlineExporter.js`)        : Studio contract formatter + lazy color-coded Debug Overlay RGBA renderer
 *
 * 100% pure browser/WebWorker/Node JS (zero Node built-ins, zero Buffer).
 */

import {
  preprocessStickerImage,
  knockoutExteriorNearWhiteRgba,
} from './imagePreprocessor.js';
import { segmentStickerBackground } from './backgroundSegmenter.js';
import {
  labelComponents8,
  groupStickerObjects,
} from './objectGrouper.js';
import {
  extractStickerGroupContours,
  buildContourHierarchyTree,
  traceSubPixelIsoLoopsMm,
  regularizePotraceStaircaseMm,
  cornerPreservingTaubinSmoothMm,
  pointInPolygonMm,
  signedAreaMm2,
  computePolyBboxMm,
} from './outerContourExtractor.js';
import {
  validateDetectedAndOffsetContours,
  validateDetectedModelsHierarchy,
} from './contourValidator.js';
import {
  generateOffsetAndBleedFromModels,
  ensureHoleCcw,
  snapContourToGeometricShape,
} from './offsetAndBleedGenerator.js';
import {
  PIPELINE_ENGINE_VERSION,
  formatCutlineStudioOutput,
  renderStickerPipelineDebugRgba,
} from './cutlineExporter.js';

const BASE_MODEL_CACHE_LIMIT = 4;
const canvasRefWeakMap = new WeakMap();
let nextCanvasRefId = 1;
const baseModelLruCache = []; // [{ key, entry }]

function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}

function round4(v) {
  return Math.round(v * 10000) / 10000;
}

function getCanvasObjectId(srcCanvas) {
  if (!srcCanvas || (typeof srcCanvas !== 'object' && typeof srcCanvas !== 'function')) {
    return 0;
  }
  let id = canvasRefWeakMap.get(srcCanvas);
  if (!id) {
    id = nextCanvasRefId++;
    canvasRefWeakMap.set(srcCanvas, id);
  }
  return id;
}

/**
 * Fast O(1) strided FNV-1a fingerprint when raw pixel array (`.data` or `._buf`) is directly exposed
 * (detects in-place pixel buffer edits in < 0.01 ms without calling DOM `getImageData`).
 */
function computeFastBufferFingerprint(srcCanvas) {
  const buf = srcCanvas?.data || srcCanvas?._buf;
  if (!buf || typeof buf.length !== 'number' || buf.length === 0) {
    return srcCanvas?._pipelineRev ?? 'dom';
  }
  const len = buf.length;
  const stride = Math.max(1, Math.floor(len / 1024));
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < len; i += stride) {
    hash ^= buf[i] & 0xff;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  // Always include final alpha byte too
  hash ^= buf[len - 1] & 0xff;
  hash = Math.imul(hash, 16777619) >>> 0;
  return `${len}:${hash.toString(36)}`;
}

function getCachedBaseDetection(cacheKey) {
  for (let i = 0; i < baseModelLruCache.length; i++) {
    if (baseModelLruCache[i].key === cacheKey) {
      const hit = baseModelLruCache.splice(i, 1)[0];
      baseModelLruCache.push(hit);
      return hit.entry;
    }
  }
  return null;
}

function putCachedBaseDetection(cacheKey, entry) {
  for (let i = 0; i < baseModelLruCache.length; i++) {
    if (baseModelLruCache[i].key === cacheKey) {
      baseModelLruCache.splice(i, 1);
      break;
    }
  }
  baseModelLruCache.push({ key: cacheKey, entry });
  while (baseModelLruCache.length > BASE_MODEL_CACHE_LIMIT) {
    baseModelLruCache.shift();
  }
}

export function clearStickerPipelineBaseCache() {
  baseModelLruCache.length = 0;
}

/**
 * Main 7-Stage Sticker Cutline Pipeline Orchestrator.
 */
export function runStickerCutlinePipeline(srcCanvas, pageWmm, pageHmm, opts = {}) {
  const tStart = nowMs();

  const {
    offsetMm = 0,
    bleedOffsetMm = 1.5,
    alphaThreshold = 116,
    whiteThreshold = 255,
    minAreaMm2 = 8.0,
    minHoleAreaMm2 = 4.0,
    mergeGapMm = 0.35,
    shapeMode = 'auto',
    detailMode = 'standard',
    smoothLevel = 1,
    simplifyMm = null,
    cornerAngleDeg = null,
    perStickerOverrides = {},
    maxDim = null,
    clampNeighborBleeds = true,
    autoSplitTouching = false,
    protectMajorStickers = false,
    hasManualBrushErase = false,
    includeDebugSnapshot = false,
    disableBaseCache = false,
  } = opts;

  const swSrc = srcCanvas?.width | 0;
  const shSrc = srcCanvas?.height | 0;
  if (!srcCanvas || swSrc < 4 || shSrc < 4 || !(pageWmm > 0) || !(pageHmm > 0)) {
    const emptyValidation = validateDetectedAndOffsetContours(
      [],
      [],
      pageWmm || 100,
      pageHmm || 100,
      { targetBleedMm: null }
    );
    return formatCutlineStudioOutput({
      cutContours: [],
      bleedContours: [],
      validation: emptyValidation,
      detectedModels: [],
      stageTimingsMs: { totalMs: round3(nowMs() - tStart) },
      cacheHit: false,
    });
  }

  const effectiveMaxDim =
    Number(maxDim) > 0 ? Number(maxDim) : detailMode === 'high' ? 6144 : 4096;
  const iso = Math.max(24, Math.min(230, Number(alphaThreshold) || 116));
  const prepWhiteThreshold = Number.isFinite(Number(whiteThreshold))
    ? Math.max(150, Math.min(255, Math.round(Number(whiteThreshold))))
    : 255;
  const segWhiteThreshold = prepWhiteThreshold < 242 ? prepWhiteThreshold : 242;
  const minOuterAreaMm2 = Math.max(1.0, Number(minAreaMm2) || 8.0);
  const effMinHoleAreaMm2 = Math.max(0.5, Number(minHoleAreaMm2) || 4.0);
  const effMergeGapMm = Math.max(0, Number(mergeGapMm) || 0);
  const effBleedMm = Math.max(0, Number(bleedOffsetMm) || 0);

  const canvasId = getCanvasObjectId(srcCanvas);
  const bufFp = computeFastBufferFingerprint(srcCanvas);
  const cacheKey = [
    canvasId,
    bufFp,
    swSrc,
    shSrc,
    round4(pageWmm),
    round4(pageHmm),
    effectiveMaxDim,
    iso,
    prepWhiteThreshold,
    segWhiteThreshold,
    round4(minOuterAreaMm2),
    round4(effMinHoleAreaMm2),
    round4(effMergeGapMm),
    autoSplitTouching ? 1 : 0,
    protectMajorStickers ? 1 : 0,
    Number(smoothLevel) ?? 1,
    detailMode || 'standard',
    Number.isFinite(Number(cornerAngleDeg)) ? round4(Number(cornerAngleDeg)) : 'auto',
    hasManualBrushErase ? 1 : 0,
  ].join('|');

  let baseEntry = !disableBaseCache ? getCachedBaseDetection(cacheKey) : null;
  let cacheHit = Boolean(baseEntry);
  let tStage1 = 0;
  let tStage2 = 0;
  let tStage3 = 0;
  let tStage4 = 0;

  if (!baseEntry) {
    // Stage 1: Image Preprocessing
    const t1 = nowMs();
    const prep = preprocessStickerImage(srcCanvas, {
      maxDim: effectiveMaxDim,
      whiteThreshold: prepWhiteThreshold,
    });
    tStage1 = nowMs() - t1;

    if (!prep) {
      const emptyValidation = validateDetectedAndOffsetContours([], [], pageWmm, pageHmm, {
        targetBleedMm: null,
      });
      return formatCutlineStudioOutput({
        cutContours: [],
        bleedContours: [],
        validation: emptyValidation,
        detectedModels: [],
        stageTimingsMs: { stage1PreprocessMs: round3(tStage1), totalMs: round3(nowMs() - tStart) },
        cacheHit: false,
      });
    }

    // Stage 2: Background / Alpha Segmentation
    const t2 = nowMs();
    const seg = segmentStickerBackground(prep, {
      pad: 3,
      alphaThreshold: iso,
      whiteThreshold: segWhiteThreshold,
      hasManualBrushErase: Boolean(hasManualBrushErase),
    });
    // Ensure manual red-brush interior erasures (`alpha < 16`) carve out `seg.field` / `seg.binMask` even in OPAQUE_WHITE_BG mode
    if (hasManualBrushErase && seg && !seg.hasTransparency && prep.rgba) {
      const { pw, pad } = seg;
      const { sw, sh, rgba } = prep;
      for (let y = 0; y < sh; y++) {
        const sRow = y * sw;
        const dRow = (y + pad) * pw + pad;
        for (let x = 0; x < sw; x++) {
          if (rgba[(sRow + x) * 4 + 3] < 16) {
            const p = dRow + x;
            seg.field[p] = 0;
            seg.binMask[p] = 0;
          }
        }
      }
    }
    tStage2 = nowMs() - t2;

    // Stage 3: 8-CC Object Grouping & Safe Touching-Split
    const t3 = nowMs();
    const groupRes = groupStickerObjects(seg, prep, pageWmm, pageHmm, {
      minAreaMm2: minOuterAreaMm2,
      mergeGapMm: effMergeGapMm,
      autoSplitTouching: Boolean(autoSplitTouching),
      protectMajorStickers,
    });
    tStage3 = nowMs() - t3;

    // Stage 4: Sub-Pixel Outer Contour Extraction & Parent-Child Hierarchy Tree
    const t4 = nowMs();
    const detectedModels = extractStickerGroupContours(seg, prep, groupRes, pageWmm, pageHmm, {
      minAreaMm2: minOuterAreaMm2,
      minHoleAreaMm2: effMinHoleAreaMm2,
      detailMode,
      smoothLevel,
      cornerAngleDeg,
      hasManualBrushErase: Boolean(hasManualBrushErase),
    });
    const baseHierarchyCheck = validateDetectedModelsHierarchy(detectedModels, pageWmm, pageHmm);
    tStage4 = nowMs() - t4;

    const prepSummary = {
      sw: prep.sw,
      sh: prep.sh,
      origW: prep.origW,
      origH: prep.origH,
      downscaleFactor: prep.downscaleFactor,
    };
    const segSummary = {
      hasTransparency: seg.hasTransparency,
      segmentationMode: seg.segmentationMode,
      borderTransparencyRatio: seg.borderTransparencyRatio,
      bgRgb: seg.bgRgb,
      iso: seg.iso,
      pad: seg.pad,
      pw: seg.pw,
      ph: seg.ph,
    };
    const groupSummary = {
      candidates: groupRes.candidates || [],
      stickerGroups: groupRes.stickerGroups || [],
      droppedOrphanDecorations: groupRes.droppedOrphanDecorations || [],
      manualReviewFlags: groupRes.manualReviewFlags || [],
      autoSplitCount: groupRes.autoSplitCount || 0,
      isPrintedDielineSheet: Boolean(groupRes.isPrintedDielineSheet),
    };
    const debugSnapshot = {
      sw: prep.sw,
      sh: prep.sh,
      pageWmm,
      pageHmm,
      pad: seg.pad,
      pw: seg.pw,
      ph: seg.ph,
      rgba: prep.rgba,
      binMask: seg.binMask,
      isExteriorBg: seg.isExteriorBg,
      labels: groupRes.labels,
      stickerGroups: groupRes.stickerGroups || [],
      detectedModels,
    };

    baseEntry = {
      detectedModels,
      baseHierarchyCheck,
      prepSummary,
      segSummary,
      groupSummary,
      debugSnapshot,
      coldTimingsMs: {
        stage1PreprocessMs: round3(tStage1),
        stage2SegmentMs: round3(tStage2),
        stage3GroupMs: round3(tStage3),
        stage4ExtractMs: round3(tStage4),
      },
    };

    if (!disableBaseCache) {
      putCachedBaseDetection(cacheKey, baseEntry);
    }
  }

  // Stage 6: Separated Clipper2 64-bit Offset & Bleed Generation
  const t6 = nowMs();
  const { cutContours, bleedContours } = generateOffsetAndBleedFromModels(
    baseEntry.detectedModels,
    pageWmm,
    pageHmm,
    {
      offsetMm,
      bleedOffsetMm: effBleedMm,
      mergeGapMm: effMergeGapMm,
      minAreaMm2: minOuterAreaMm2,
      shapeMode,
      detailMode,
      simplifyMm,
      cornerAngleDeg,
      perStickerOverrides,
      clampNeighborBleeds,
      tracedSizePx: { w: baseEntry.prepSummary.sw, h: baseEntry.prepSummary.sh },
    }
  );
  const tStage6 = nowMs() - t6;

  // Stage 5: Independent Contour, Winding, Hole Containment & Whole-Sheet Wrapper Validation
  const t5 = nowMs();
  const validation = validateDetectedAndOffsetContours(
    cutContours,
    bleedContours,
    pageWmm,
    pageHmm,
    {
      targetBleedMm: effBleedMm > 0.05 ? effBleedMm : null,
    }
  );
  const tStage5 = nowMs() - t5;

  // Stage 7: Studio Contract Exporter & Lazy Debug RGBA Renderer
  const t7 = nowMs();
  const stageTimingsMs = {
    stage1PreprocessMs: cacheHit ? 0 : round3(tStage1),
    stage2SegmentMs: cacheHit ? 0 : round3(tStage2),
    stage3GroupMs: cacheHit ? 0 : round3(tStage3),
    stage4ExtractMs: cacheHit ? 0 : round3(tStage4),
    stage5ValidateMs: round3(tStage5),
    stage6OffsetBleedMs: round3(tStage6),
    stage7ExportMs: 0,
    totalMs: 0,
  };

  const out = formatCutlineStudioOutput({
    cutContours,
    bleedContours,
    validation,
    detectedModels: baseEntry.detectedModels,
    prep: baseEntry.prepSummary,
    seg: baseEntry.segSummary,
    groupRes: baseEntry.groupSummary,
    minOuterAreaMm2,
    stageTimingsMs,
    cacheHit,
    includeDebugSnapshot,
    debugSnapshot: baseEntry.debugSnapshot,
  });

  const tNow = nowMs();
  stageTimingsMs.stage7ExportMs = round3(tNow - t7);
  stageTimingsMs.totalMs = round3(tNow - tStart);

  return out;
}

export {
  PIPELINE_ENGINE_VERSION,
  preprocessStickerImage,
  knockoutExteriorNearWhiteRgba,
  segmentStickerBackground,
  labelComponents8,
  groupStickerObjects,
  extractStickerGroupContours,
  buildContourHierarchyTree,
  traceSubPixelIsoLoopsMm,
  regularizePotraceStaircaseMm,
  cornerPreservingTaubinSmoothMm,
  pointInPolygonMm,
  signedAreaMm2,
  computePolyBboxMm,
  validateDetectedAndOffsetContours,
  validateDetectedModelsHierarchy,
  generateOffsetAndBleedFromModels,
  ensureHoleCcw,
  snapContourToGeometricShape,
  formatCutlineStudioOutput,
  renderStickerPipelineDebugRgba,
};
