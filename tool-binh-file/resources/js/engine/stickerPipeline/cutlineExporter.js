/**
 * Sticker Pipeline V3 — Stage 7: Studio Contract Exporter & Debug Visualization RGBA Renderer
 *
 * Responsibilities:
 *  1. `formatCutlineStudioOutput(...)`: formats the exact Studio-compatible contour array `out`
 *     with `out.bleedContoursMm`, `out.validation`, `out.provenance = 'PNG_ALPHA_CLIPPER2'`,
 *     `out.detectedModels`, and `out.alphaEngineDiagnostics` (`version: '3.0.0-pipeline7'`,
 *     `stageTimingsMs`, `segmentationMode`, `isPrintedDielineSheet`, `getDebugOverlayRgba`, etc.).
 *  2. `renderStickerPipelineDebugRgba(debugSnapshot)`: renders a `Uint8ClampedArray (sw * sh * 4)`
 *     color-coded visualization of the intermediate Segmentation Mask + 8-CC Grouped Sticker IDs
 *     (distinct jewel tints per `groupId`, dark exterior background mask, cyan 0mm base outer loops,
 *     yellow verified holes) for the Studio `Alpha Mask` toggle and diagnostic inspection.
 *
 * 100% pure browser/WebWorker/Node JS (zero Node built-ins, zero Buffer).
 */

export const PIPELINE_ENGINE_VERSION = '3.0.0-pipeline7';

const JEWEL_PALETTE = [
  [16, 185, 129],  // Emerald
  [59, 130, 246],  // Royal Blue
  [236, 72, 153],  // Rose Magenta
  [245, 158, 11],  // Amber Gold
  [139, 92, 246],  // Violet
  [20, 184, 166],  // Teal
  [239, 68, 68],   // Coral Red
  [99, 102, 241],  // Indigo
  [132, 204, 22],  // Lime
  [249, 115, 22],  // Vivid Orange
  [217, 70, 239],  // Fuchsia
  [14, 165, 233],  // Sky Cyan
];

function drawDebugPolylinePx(buf, sw, sh, loopMm, pageWmm, pageHmm, r, g, b) {
  if (!Array.isArray(loopMm) || loopMm.length < 2 || !(pageWmm > 0) || !(pageHmm > 0)) return;
  const scaleX = sw / pageWmm;
  const scaleY = sh / pageHmm;
  const n = loopMm.length;

  const plotThickPx = (px, py) => {
    for (let dy = 0; dy <= 1; dy++) {
      const yy = py + dy;
      if (yy < 0 || yy >= sh) continue;
      const row = yy * sw;
      for (let dx = 0; dx <= 1; dx++) {
        const xx = px + dx;
        if (xx < 0 || xx >= sw) continue;
        const di = (row + xx) * 4;
        buf[di] = r;
        buf[di + 1] = g;
        buf[di + 2] = b;
        buf[di + 3] = 255;
      }
    }
  };

  for (let i = 0; i < n; i++) {
    const p0 = loopMm[i];
    const p1 = loopMm[(i + 1) % n];
    let x0 = Math.round(p0[0] * scaleX - 0.5);
    let y0 = Math.round(p0[1] * scaleY - 0.5);
    const x1 = Math.round(p1[0] * scaleX - 0.5);
    const y1 = Math.round(p1[1] * scaleY - 0.5);

    const dx = Math.abs(x1 - x0);
    const sx = x0 < x1 ? 1 : -1;
    const dy = -Math.abs(y1 - y0);
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    let guard = dx - dy + 4;

    while (guard-- > 0) {
      plotThickPx(x0, y0);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x0 += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y0 += sy;
      }
    }
  }
}

/**
 * Render a color-coded `Uint8ClampedArray (sw * sh * 4)` visualization of:
 *  - Dark exterior background mask (`#0f172a`)
 *  - Interior transparent hole regions (subtle dark indigo checker)
 *  - 8-CC grouped sticker IDs (distinct translucent jewel tints per `groupId`)
 *  - Cyan 0mm base outer loops (`primaryOuterMm` + `satelliteOutersMm`)
 *  - Yellow 0mm verified CCW interior holes (`verifiedHolesMm`)
 */
export function renderStickerPipelineDebugRgba(debugSnapshot) {
  if (!debugSnapshot) return new Uint8ClampedArray(0);
  const sw = debugSnapshot.sw | 0;
  const sh = debugSnapshot.sh | 0;
  if (sw <= 0 || sh <= 0) return new Uint8ClampedArray(0);

  const out = new Uint8ClampedArray(sw * sh * 4);
  const {
    rgba = null,
    pad = 3,
    pw = sw + 6,
    binMask = null,
    isExteriorBg = null,
    labels = null,
    stickerGroups = [],
    detectedModels = [],
    pageWmm = 100,
    pageHmm = 100,
  } = debugSnapshot;

  // Map 8-CC component label -> stable sticker groupId
  let maxCompLabel = 0;
  for (let g = 0; g < stickerGroups.length; g++) {
    const comps = stickerGroups[g]?.comps || [];
    for (let c = 0; c < comps.length; c++) {
      if (comps[c].label > maxCompLabel) maxCompLabel = comps[c].label;
    }
  }
  const labelToGroupId = new Int32Array(maxCompLabel + 1).fill(-1);
  for (let g = 0; g < stickerGroups.length; g++) {
    const gid = Number.isInteger(stickerGroups[g]?.groupId) ? stickerGroups[g].groupId : g;
    const comps = stickerGroups[g]?.comps || [];
    for (let c = 0; c < comps.length; c++) {
      const lbl = comps[c].label;
      if (lbl > 0 && lbl <= maxCompLabel) {
        labelToGroupId[lbl] = gid;
      }
    }
  }

  for (let y = 0; y < sh; y++) {
    const pRow = (y + pad) * pw + pad;
    const sRow = y * sw;
    for (let x = 0; x < sw; x++) {
      const p = pRow + x;
      const si = (sRow + x) * 4;
      const lbl = labels ? labels[p] : 0;
      const gid = lbl > 0 && lbl <= maxCompLabel ? labelToGroupId[lbl] : -1;

      if (gid >= 0) {
        const tint = JEWEL_PALETTE[gid % JEWEL_PALETTE.length];
        let lum = 225;
        if (rgba && si + 3 < rgba.length) {
          lum = 0.299 * rgba[si] + 0.587 * rgba[si + 1] + 0.114 * rgba[si + 2];
        }
        const artMix = 0.30 * lum + 24;
        out[si] = Math.min(255, Math.round(tint[0] * 0.68 + artMix));
        out[si + 1] = Math.min(255, Math.round(tint[1] * 0.68 + artMix));
        out[si + 2] = Math.min(255, Math.round(tint[2] * 0.68 + artMix));
        out[si + 3] = 255;
      } else if (binMask && binMask[p]) {
        // Foreground dust / orphan island excluded from final stickerGroups
        out[si] = 168;
        out[si + 1] = 92;
        out[si + 2] = 86;
        out[si + 3] = 255;
      } else if (!isExteriorBg || isExteriorBg[p]) {
        // Verified exterior background
        out[si] = 15;
        out[si + 1] = 23;
        out[si + 2] = 42;
        out[si + 3] = 255;
      } else {
        // Enclosed non-exterior pocket / transparent interior hole
        const checker = (((x >> 3) ^ (y >> 3)) & 1) * 14;
        out[si] = 28 + checker;
        out[si + 1] = 38 + checker;
        out[si + 2] = 68 + checker;
        out[si + 3] = 255;
      }
    }
  }

  // Overlay 0mm base outer loops in bright Cyan and verified interior holes in bright Yellow
  for (let m = 0; m < detectedModels.length; m++) {
    const model = detectedModels[m];
    if (!model) continue;
    if (model.primaryOuterMm) {
      drawDebugPolylinePx(out, sw, sh, model.primaryOuterMm, pageWmm, pageHmm, 0, 245, 255);
    }
    const sats = model.satelliteOutersMm || [];
    for (let s = 0; s < sats.length; s++) {
      drawDebugPolylinePx(out, sw, sh, sats[s], pageWmm, pageHmm, 0, 245, 255);
    }
    const holes = model.verifiedHolesMm || [];
    for (let h = 0; h < holes.length; h++) {
      drawDebugPolylinePx(out, sw, sh, holes[h], pageWmm, pageHmm, 255, 230, 0);
    }
  }

  // Attach convenience ImageData-like properties onto the Uint8ClampedArray for seamless Studio/test rendering
  out.width = sw;
  out.height = sh;
  out.data = out;
  return out;
}

function normalizeManualReviewFlags(rawFlags, autoSplitCount, droppedOrphans, minOuterAreaMm2 = 8.0) {
  const flags = [];
  const seenCodes = new Set();

  if (Array.isArray(rawFlags)) {
    for (let i = 0; i < rawFlags.length; i++) {
      const f = rawFlags[i];
      if (!f || typeof f !== 'object') continue;
      const code = f.code || 'MANUAL_REVIEW_REQUIRED';
      seenCodes.add(code);
      let message = f.message;
      if (!message) {
        if (code === 'AUTO_SPLIT_TOUCHING_SEAM') {
          message = `Đã tự động tách ${autoSplitCount || 1} vùng tem bị dính/chạm nhau — cần kiểm tra xác nhận đường cắt tại khe tách.`;
        } else if (code === 'AMBIGUOUS_UNGROUPED_SATELLITE') {
          const [iA = 1, iB = 2] = Array.isArray(f.stickerIndices) ? f.stickerIndices : [1, 2];
          const sA = String(iA).padStart(2, '0');
          const sB = String(iB).padStart(2, '0');
          const gStr = Number.isFinite(f.gapMm) ? Number(f.gapMm).toFixed(2) : '1.00';
          message = `Sticker ${sA} & Sticker ${sB}: Hai vùng artwork cách nhau ${gStr} mm bị tách thành hai đối tượng nhưng chưa được grouping — cần kiểm tra thủ công.`;
        } else if (code === 'DROPPED_SMALL_ISLAND_CHECK') {
          message = `Chi tiết nhỏ rời (${f.areaMm2 ?? '?'} mm²) nhỏ hơn ngưỡng tem độc lập (${minOuterAreaMm2} mm²) và nằm xa tem chính — cần kiểm tra thủ công.`;
        } else {
          message = code;
        }
      } else if (code === 'AMBIGUOUS_UNGROUPED_SATELLITE' && !message.includes('chưa được grouping')) {
        message = `${message} (chưa được grouping — cần kiểm tra thủ công)`;
      }
      flags.push({
        severity: 'review',
        ...f,
        code,
        message,
      });
    }
  }

  if (autoSplitCount > 0 && !seenCodes.has('AUTO_SPLIT_TOUCHING_SEAM')) {
    flags.push({
      code: 'AUTO_SPLIT_TOUCHING_SEAM',
      severity: 'review',
      message: `Đã tự động tách ${autoSplitCount} vùng tem bị dính/chạm nhau — cần kiểm tra xác nhận đường cắt tại khe tách.`,
    });
  }

  if (Array.isArray(droppedOrphans) && droppedOrphans.length > 0 && !seenCodes.has('DROPPED_SMALL_ISLAND_CHECK')) {
    for (let i = 0; i < droppedOrphans.length; i++) {
      const drop = droppedOrphans[i];
      flags.push({
        code: 'DROPPED_SMALL_ISLAND_CHECK',
        severity: 'review',
        areaMm2: drop.areaMm2,
        centerMm: drop.centerMm,
        message: `Chi tiết nhỏ rời (${drop.areaMm2} mm² tại x=${drop.centerMm?.[0] ?? 0} mm, y=${drop.centerMm?.[1] ?? 0} mm) nhỏ hơn ngưỡng tem độc lập (${minOuterAreaMm2} mm²) và nằm xa tem chính — cần kiểm tra thủ công.`,
      });
    }
  }

  return flags;
}

/**
 * Stage 7 Entry Point:
 * Assemble the Studio-contract array `out` with full diagnostics and lazy RGBA debug overlay generator.
 */
export function formatCutlineStudioOutput({
  cutContours = [],
  bleedContours = [],
  validation = null,
  detectedModels = [],
  prep = null,
  seg = null,
  groupRes = null,
  minOuterAreaMm2 = 8.0,
  stageTimingsMs = {},
  cacheHit = false,
  includeDebugSnapshot = false,
  debugSnapshot = null,
} = {}) {
  const out = Array.isArray(cutContours) ? [...cutContours] : [];
  out.bleedContoursMm = Array.isArray(bleedContours) ? bleedContours : [];
  out.validation = validation;
  out.provenance = 'PNG_ALPHA_CLIPPER2';
  out.detectedModels = Array.isArray(detectedModels) ? detectedModels : [];
  const baseMarkers = Array.isArray(cutContours?.draftInspectionMarkers)
    ? [...cutContours.draftInspectionMarkers]
    : [];

  const sw = prep?.sw || debugSnapshot?.sw || 0;
  const sh = prep?.sh || debugSnapshot?.sh || 0;
  const origW = prep?.origW || sw;
  const origH = prep?.origH || sh;
  const downscaleFactor =
    Number.isFinite(prep?.downscaleFactor) && prep.downscaleFactor > 0
      ? prep.downscaleFactor
      : origW > 0
      ? Math.round((sw / origW) * 10000) / 10000
      : 1;

  const hasTransparency = Boolean(seg?.hasTransparency);
  const segmentationMode =
    seg?.segmentationMode || (hasTransparency ? 'ALPHA_CHANNEL' : 'OPAQUE_WHITE_BG');
  const isPrintedDielineSheet = Boolean(groupRes?.isPrintedDielineSheet);
  const autoSplitCount = Number(groupRes?.autoSplitCount) || 0;
  const droppedOrphanDecorations = Array.isArray(groupRes?.droppedOrphanDecorations)
    ? groupRes.droppedOrphanDecorations
    : [];
  const candidateRegionCount = Array.isArray(groupRes?.candidates)
    ? groupRes.candidates.length
    : Array.isArray(groupRes?.stickerGroups)
    ? groupRes.stickerGroups.length
    : 0;

  const manualReviewFlags = normalizeManualReviewFlags(
    groupRes?.manualReviewFlags,
    autoSplitCount,
    droppedOrphanDecorations,
    minOuterAreaMm2
  );

  let memoDebugRgba = null;
  const getDebugOverlayRgba = debugSnapshot
    ? () => {
        if (!memoDebugRgba) {
          memoDebugRgba = renderStickerPipelineDebugRgba(debugSnapshot);
        }
        return memoDebugRgba;
      }
    : null;

  const diagnostics = {
    version: PIPELINE_ENGINE_VERSION,
    nativeSizePx: { w: origW, h: origH },
    tracedSizePx: { w: sw, h: sh },
    downscaleFactor,
    hasTransparency,
    segmentationMode,
    isPrintedDielineSheet,
    candidateRegionCount,
    extractedCount: out.length,
    autoSplitCount,
    droppedOrphanDecorations,
    needsManualReview: manualReviewFlags.length > 0,
    manualReviewFlags,
    totalHoles: out.reduce((acc, c) => acc + (c?.holesMm?.length || 0), 0),
    cacheHit: Boolean(cacheHit),
    stageTimingsMs,
  };

  if (getDebugOverlayRgba) {
    diagnostics.getDebugOverlayRgba = getDebugOverlayRgba;
  }
  if (includeDebugSnapshot && debugSnapshot) {
    diagnostics.debugSnapshot = debugSnapshot;
    diagnostics.debugOverlayRgba = getDebugOverlayRgba ? getDebugOverlayRgba() : null;
  }

  for (const drop of droppedOrphanDecorations) {
    if (Array.isArray(drop?.centerMm) && drop.centerMm.length >= 2) {
      baseMarkers.push({
        type: 'DETACHED_ISLAND',
        stickerIndex: -1,
        stickerNum: null,
        xMm: drop.centerMm[0],
        yMm: drop.centerMm[1],
        areaMm2: drop.areaMm2,
        message: `Mảnh rời (${drop.areaMm2} mm²)`,
      });
    }
  }
  out.draftInspectionMarkers = baseMarkers;
  diagnostics.draftInspectionMarkers = baseMarkers;
  out.alphaEngineDiagnostics = diagnostics;
  return out;
}
