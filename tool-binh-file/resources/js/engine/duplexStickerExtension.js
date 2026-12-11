import {
  PDFDocument,
  PDFName,
  PDFArray,
  PDFNumber,
  StandardFonts,
  cmyk,
  rgb,
  degrees,
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
} from 'pdf-lib';

const MM_TO_PT = 72 / 25.4;

export const STICKER_DUPLEX_MODES = Object.freeze({
  SIMPLEX: 'simplex',
  SINGLE: 'simplex',
  SAME_CONTENT: 'duplex_same',
  DUPLEX_SAME: 'duplex_same',
  DIFF_CONTENT: 'duplex_diff',
  DUPLEX_DIFF: 'duplex_diff',
});

export const KNIFE_ROLES = Object.freeze({
  KISS_CUT: 'kiss_cut',
  THRU_CUT: 'thru_cut',
  BOTH: 'both',
});

export const DUPLEX_MIRROR_AXES = {
  HORIZONTAL: 'horizontal', // Lật gương ngang (trở tay kê trái ↔ phải)
  VERTICAL: 'vertical',     // Lật dọc (trở đầu ↔ chân / Tumble)
};

function r4(v) {
  return Number.isFinite(v) ? Math.round(v * 10000) / 10000 : 0;
}

/**
 * Compute exact back-sheet slot position, upright-readable rotation, and optional artwork mirror
 * for a placement when flipping the printed sheet along `mirrorAxis`.
 *
 * Key prepress rule:
 *  - Sheet flip transforms WHERE each sticker lands on the back of the paper.
 *  - Artwork reflection (`mirrorArtwork`) is a separate flag (default `false`) so text on
 *    the back stays readable left-to-right after physical sheet flipping.
 */
export function computeBackPlacementTransformMm(
  placement,
  sheetWidthMm,
  sheetHeightMm,
  {
    mirrorAxis = DUPLEX_MIRROR_AXES.HORIZONTAL,
    mirrorArtwork = false,
    backOffsetXmm = 0,
    backOffsetYmm = 0,
  } = {}
) {
  const W = Number(sheetWidthMm) || 0;
  const H = Number(sheetHeightMm) || 0;
  const x = Number(placement?.xMm ?? placement?.x) || 0;
  const y = Number(placement?.yMm ?? placement?.y) || 0;
  const w = Number(placement?.wMm ?? placement?.trimW) || 0;
  const h = Number(placement?.hMm ?? placement?.trimH) || 0;
  const dx = Number(backOffsetXmm) || 0;
  const dy = Number(backOffsetYmm) || 0;
  const rawRot = ((Math.round(Number(placement?.rotationDeg ?? placement?.rotate ?? 0)) % 360) + 360) % 360;
  const normRot = [0, 90, 180, 270].reduce((best, cand) =>
    Math.abs(cand - rawRot) < Math.abs(best - rawRot) ? cand : best
  , 0);

  const isVerticalFlip = mirrorAxis === DUPLEX_MIRROR_AXES.VERTICAL;
  const xMm = r4((isVerticalFlip ? x : W - x - w) + dx);
  const yMm = r4((isVerticalFlip ? H - y - h : y) + dy);

  let backRotationDeg = normRot;
  if (!mirrorArtwork) {
    if (isVerticalFlip) {
      if (normRot === 0 || normRot === 180) backRotationDeg = (normRot + 180) % 360;
    } else {
      if (normRot === 90 || normRot === 270) backRotationDeg = (normRot + 180) % 360;
    }
  }

  return {
    xMm,
    yMm,
    wMm: r4(w),
    hMm: r4(h),
    frontRotationDeg: normRot,
    backRotationDeg,
    mirrorArtwork: Boolean(mirrorArtwork),
    mirrorAxis: isVerticalFlip ? DUPLEX_MIRROR_AXES.VERTICAL : DUPLEX_MIRROR_AXES.HORIZONTAL,
    backOffsetXmm: r4(dx),
    backOffsetYmm: r4(dy),
  };
}

/**
 * Mirror a vector Bezier contour path across the sheet axis (+ optional micro registration shift)
 * in top-down millimeter coordinates so back preview and back cut clips match 1:1.
 */
export function flipBezierContourOnSheetMm(
  beziersMm,
  sheetWidthMm,
  sheetHeightMm,
  {
    mirrorAxis = DUPLEX_MIRROR_AXES.HORIZONTAL,
    backOffsetXmm = 0,
    backOffsetYmm = 0,
  } = {}
) {
  if (!Array.isArray(beziersMm)) return null;
  const W = Number(sheetWidthMm) || 0;
  const H = Number(sheetHeightMm) || 0;
  const dx = Number(backOffsetXmm) || 0;
  const dy = Number(backOffsetYmm) || 0;
  const isVert = mirrorAxis === DUPLEX_MIRROR_AXES.VERTICAL;
  const mapPt = (pt) => [
    r4((isVert ? pt[0] : W - pt[0]) + dx),
    r4((isVert ? H - pt[1] : pt[1]) + dy),
  ];
  return beziersMm.map((cmd) => {
    if (!cmd) return cmd;
    const out = { ...cmd };
    if (cmd.to) out.to = mapPt(cmd.to);
    if (cmd.c1) out.c1 = mapPt(cmd.c1);
    if (cmd.c2) out.c2 = mapPt(cmd.c2);
    return out;
  });
}

/**
 * Compute exact mirrored coordinates for every sticker placement on the back sheet.
 * Guarantees 0.0000 mm symmetry error between Front and Back for die-cut pass-through.
 *
 * @param {Array<{xMm:number, yMm:number, wMm:number, hMm:number, rotationDeg?:number}>} placements
 * @param {number} sheetWidthMm
 * @param {number} sheetHeightMm
 * @param {'horizontal'|'vertical'} mirrorAxis
 */
export function mirrorPlacementsForBackSheet(
  placements,
  sheetWidthMm,
  sheetHeightMm,
  mirrorAxis = DUPLEX_MIRROR_AXES.HORIZONTAL
) {
  if (!Array.isArray(placements)) return [];
  const W = Number(sheetWidthMm) || 0;
  const H = Number(sheetHeightMm) || 0;
  return placements.map((p) => {
    const x = Number(p.xMm) || 0;
    const y = Number(p.yMm) || 0;
    const w = Number(p.wMm) || 0;
    const h = Number(p.hMm) || 0;
    if (mirrorAxis === DUPLEX_MIRROR_AXES.VERTICAL) {
      return {
        ...p,
        xMm: Number(x.toFixed(4)),
        yMm: Number((H - y - h).toFixed(4)),
        mirrored: true,
        mirrorAxis,
      };
    }
    return {
      ...p,
      xMm: Number((W - x - w).toFixed(4)),
      yMm: Number(y.toFixed(4)),
      mirrored: true,
      mirrorAxis,
    };
  });
}

/**
 * Build a production 2-sided (Front + Mirrored Back) PDF from an already-imposed Front Print PDF
 * (and optional Back Print PDF; if backPdfBytes is omitted, mirrors each Front sheet as its Back).
 *
 * Uses exact PDF CTM reflection matrix (`-1 0 0 1 W 0 cm` for horizontal mirror,
 * `1 0 0 -1 0 H cm` for vertical mirror) so vector artwork, registration marks, and sticker positions
 * align to ≤ 0.0001 mm with the Front CutContour sheet.
 *
 * @param {object} opts
 * @param {Uint8Array} opts.frontPdfBytes
 * @param {Uint8Array|null} [opts.backPdfBytes]
 * @param {'horizontal'|'vertical'} [opts.mirrorAxis='horizontal']
 * @param {number} [opts.backOffsetXmm=0] Optional press registration micro-shift X (mm)
 * @param {number} [opts.backOffsetYmm=0] Optional press registration micro-shift Y (mm)
 * @returns {Promise<{ pdfBytes: Uint8Array, pageCount: number, pairs: number, mirrorAxis: string }>}
 */
export async function buildDuplexMirrorStickerPdf({
  frontPdfBytes,
  backPdfBytes = null,
  mirrorAxis = DUPLEX_MIRROR_AXES.HORIZONTAL,
  backOffsetXmm = 0,
  backOffsetYmm = 0,
}) {
  if (!frontPdfBytes || frontPdfBytes.length === 0) {
    throw new Error('Thiếu dữ liệu PDF mặt trước để tạo bản bình 2 mặt lật gương.');
  }

  const frontDoc = await PDFDocument.load(frontPdfBytes);
  const backDoc = backPdfBytes && backPdfBytes.length > 0
    ? await PDFDocument.load(backPdfBytes)
    : frontDoc;

  const outDoc = await PDFDocument.create();
  const frontCount = frontDoc.getPageCount();
  const backCount = backDoc.getPageCount();
  const dxPt = (Number(backOffsetXmm) || 0) * MM_TO_PT;
  const dyPt = (Number(backOffsetYmm) || 0) * MM_TO_PT;

  for (let i = 0; i < frontCount; i++) {
    // 1. Copy Front page verbatim
    const [copiedFront] = await outDoc.copyPages(frontDoc, [i]);
    const { width, height } = copiedFront.getSize();
    outDoc.addPage(copiedFront);

    // 2. Embed corresponding Back page as Form XObject and apply exact mirror CTM
    const backIdx = Math.min(i, backCount - 1);
    const [embeddedBack] = await outDoc.embedPdf(backDoc, [backIdx]);
    const backPage = outDoc.addPage([width, height]);

    const xObjName = `BackMirror_${i + 1}`;
    backPage.node.setXObject(PDFName.of(xObjName), embeddedBack.ref);

    // Build exact reflection CTM around sheet dimensions
    const ctm =
      mirrorAxis === DUPLEX_MIRROR_AXES.VERTICAL
        ? `1 0 0 -1 ${dxPt.toFixed(4)} ${(height + dyPt).toFixed(4)} cm`
        : `-1 0 0 1 ${(width + dxPt).toFixed(4)} ${dyPt.toFixed(4)} cm`;

    const streamStr = `q\n${ctm}\n/${xObjName} Do\nQ\n`;
    const stream = outDoc.context.flateStream(streamStr);
    const streamRef = outDoc.context.register(stream);
    const contentsArr = PDFArray.withContext(outDoc.context);
    contentsArr.push(streamRef);
    backPage.node.set(PDFName.of('Contents'), contentsArr);

    // Preserve MediaBox / TrimBox parity
    backPage.setMediaBox(0, 0, width, height);
    const frontTrim = copiedFront.node.get(PDFName.of('TrimBox'));
    if (frontTrim instanceof PDFArray && frontTrim.size() === 4) {
      const nums = [0, 1, 2, 3].map((k) => {
        const v = frontTrim.get(k);
        return v instanceof PDFNumber ? v.asNumber() : 0;
      });
      backPage.setTrimBox(nums[0], nums[1], nums[2] - nums[0], nums[3] - nums[1]);
    }
  }

  const pdfBytes = await outDoc.save();
  return {
    pdfBytes,
    pageCount: outDoc.getPageCount(),
    pairs: frontCount,
    mirrorAxis,
  };
}

function formatNum(n) {
  return Number(n).toFixed(4);
}

function buildClipOpsFromBeziersMm(beziersMm, sheetHeightMm) {
  if (!Array.isArray(beziersMm) || beziersMm.length < 2) return '';
  const ops = [];
  for (const cmd of beziersMm) {
    if (cmd.type === 'M' && cmd.to) {
      ops.push(`${formatNum(cmd.to[0] * MM_TO_PT)} ${formatNum((sheetHeightMm - cmd.to[1]) * MM_TO_PT)} m`);
    } else if (cmd.type === 'L' && cmd.to) {
      ops.push(`${formatNum(cmd.to[0] * MM_TO_PT)} ${formatNum((sheetHeightMm - cmd.to[1]) * MM_TO_PT)} l`);
    } else if (cmd.type === 'C' && cmd.c1 && cmd.c2 && cmd.to) {
      ops.push(
        `${formatNum(cmd.c1[0] * MM_TO_PT)} ${formatNum((sheetHeightMm - cmd.c1[1]) * MM_TO_PT)} ` +
          `${formatNum(cmd.c2[0] * MM_TO_PT)} ${formatNum((sheetHeightMm - cmd.c2[1]) * MM_TO_PT)} ` +
          `${formatNum(cmd.to[0] * MM_TO_PT)} ${formatNum((sheetHeightMm - cmd.to[1]) * MM_TO_PT)} c`
      );
    }
  }
  ops.push('h W n');
  return ops.join('\n');
}

function stampBackRegistrationMarks(page, frontSheet, { mirrorAxis, backOffsetXmm, backOffsetYmm, pontType }) {
  const marks = Array.isArray(frontSheet?.pontMarks) ? frontSheet.pontMarks : [];
  if (!marks.length || pontType === 'none') return;
  const W = Number(frontSheet?.widthMm) || 330;
  const H = Number(frontSheet?.heightMm) || 390;
  const isVert = mirrorAxis === DUPLEX_MIRROR_AXES.VERTICAL;
  const dx = Number(backOffsetXmm) || 0;
  const dy = Number(backOffsetYmm) || 0;
  const black = cmyk(0, 0, 0, 1);

  for (const pm of marks) {
    const cxMm = (isVert ? pm.cx : W - pm.cx) + dx;
    const cyMm = (isVert ? H - pm.cy : pm.cy) + dy;
    const cxPt = cxMm * MM_TO_PT;
    const cyPt = (H - cyMm) * MM_TO_PT;
    const sizeMm = Number(pm.size) || 5;
    const armMm = Math.max(5, Math.min(20, sizeMm >= 5 ? sizeMm : sizeMm * 1.8));
    const armPt = armMm * MM_TO_PT;
    const strokePt = 0.6 * MM_TO_PT;

    if (pm.type === 'circle5mm' || pm.type === 'circleHollow') {
      page.drawCircle({
        x: cxPt,
        y: cyPt,
        size: (sizeMm / 2) * MM_TO_PT,
        color: pm.type === 'circle5mm' ? black : undefined,
        borderColor: pm.type === 'circleHollow' ? black : undefined,
        borderWidth: pm.type === 'circleHollow' ? 1.0 : 0,
      });
    } else if (pm.type === 'square') {
      const sPt = sizeMm * MM_TO_PT;
      page.drawRectangle({
        x: cxPt - sPt / 2,
        y: cyPt - sPt / 2,
        width: sPt,
        height: sPt,
        color: black,
      });
    } else if (pm.type === 'graphtec' || pm.type === 'graphtecType2') {
      const isType2 = pm.type === 'graphtecType2';
      const origLeft = String(pm.corner || '').includes('L');
      const origTop = String(pm.corner || '').includes('T');
      const backLeft = isVert ? origLeft : !origLeft;
      const backTop = isVert ? !origTop : origTop;
      const sx = (backLeft ? 1 : -1) * (isType2 ? -1 : 1);
      const syPdf = (backTop ? -1 : 1) * (isType2 ? -1 : 1);
      page.drawLine({
        start: { x: cxPt, y: cyPt },
        end: { x: cxPt + sx * armPt, y: cyPt },
        thickness: strokePt,
        color: black,
      });
      page.drawLine({
        start: { x: cxPt, y: cyPt },
        end: { x: cxPt, y: cyPt + syPdf * armPt },
        thickness: strokePt,
        color: black,
      });
    }
  }
}

/**
 * Build a preview sheet descriptor for the Back side (and Cut silhouette) matching the
 * exact transform math used by `buildDuplexThroughCutStickerPdf` (1:1 Preview <-> Export).
 */
export function buildDuplexPreviewSheetDescriptor(
  frontSheet,
  {
    mirrorAxis = DUPLEX_MIRROR_AXES.HORIZONTAL,
    mirrorArtwork = false,
    backOffsetXmm = 0,
    backOffsetYmm = 0,
  } = {}
) {
  if (!frontSheet) return null;
  const W = Number(frontSheet.widthMm || frontSheet.sheetWidthMm) || 330;
  const H = Number(frontSheet.heightMm || frontSheet.sheetHeightMm) || 390;
  const isVert = mirrorAxis === DUPLEX_MIRROR_AXES.VERTICAL;
  const dx = Number(backOffsetXmm) || 0;
  const dy = Number(backOffsetYmm) || 0;

  const placements = (frontSheet.placements || []).map((pl) => {
    const tf = computeBackPlacementTransformMm(pl, W, H, {
      mirrorAxis,
      mirrorArtwork,
      backOffsetXmm: dx,
      backOffsetYmm: dy,
    });
    const flippedBleedBeziers = flipBezierContourOnSheetMm(pl.bleedBeziersMm, W, H, {
      mirrorAxis,
      backOffsetXmm: dx,
      backOffsetYmm: dy,
    });
    return {
      ...pl,
      x: tf.xMm,
      y: tf.yMm,
      xMm: tf.xMm,
      yMm: tf.yMm,
      rotate: tf.backRotationDeg,
      rotationDeg: tf.backRotationDeg,
      frontRotationDeg: tf.frontRotationDeg,
      mirrorArtwork: tf.mirrorArtwork,
      mirrorAxis: tf.mirrorAxis,
      bleedBeziersMm: flippedBleedBeziers || pl.bleedBeziersMm,
      isBackSide: true,
    };
  });

  const stickerCutPaths = (frontSheet.stickerCutPaths || []).map((cp) =>
    cp?.beziersMm
      ? {
          ...cp,
          beziersMm: flipBezierContourOnSheetMm(cp.beziersMm, W, H, {
            mirrorAxis,
            backOffsetXmm: dx,
            backOffsetYmm: dy,
          }),
          holesMm: Array.isArray(cp.holesMm)
            ? cp.holesMm.map((hl) => ({
                ...hl,
                beziersMm: flipBezierContourOnSheetMm(hl.beziersMm, W, H, {
                  mirrorAxis,
                  backOffsetXmm: dx,
                  backOffsetYmm: dy,
                }),
              }))
            : cp.holesMm,
        }
      : cp
  );

  const stickerBleedPaths = (frontSheet.stickerBleedPaths || []).map((bp) =>
    bp?.beziersMm
      ? {
          ...bp,
          beziersMm: flipBezierContourOnSheetMm(bp.beziersMm, W, H, {
            mirrorAxis,
            backOffsetXmm: dx,
            backOffsetYmm: dy,
          }),
        }
      : bp
  );

  const pontMarks = (frontSheet.pontMarks || []).map((pm) => {
    const origLeft = String(pm.corner || '').includes('L');
    const origTop = String(pm.corner || '').includes('T');
    const backLeft = isVert ? origLeft : !origLeft;
    const backTop = isVert ? !origTop : origTop;
    return {
      ...pm,
      cx: r4((isVert ? pm.cx : W - pm.cx) + dx),
      cy: r4((isVert ? H - pm.cy : pm.cy) + dy),
      corner: `${backTop ? 'T' : 'B'}${backLeft ? 'L' : 'R'}`,
    };
  });

  return {
    ...frontSheet,
    side: 'Back',
    mirrorAxis,
    mirrorArtwork: Boolean(mirrorArtwork),
    backOffsetXmm: dx,
    backOffsetYmm: dy,
    placements,
    stickerCutPaths,
    stickerBleedPaths,
    pontMarks,
  };
}

/**
 * Build a 2-sided Front + Back PDF for through-cut CNC stickers (`Bế rớt 2 mặt`).
 * Supports:
 *  - `duplex_same`: Back uses same design as Front (readable right-way-up by default, or mirrored if `mirrorArtwork=true`).
 *  - `duplex_diff`: Back uses a distinct PDF page or PNG/JPG artwork placed inside every flipped contour slot.
 *  - Independent sheet-flip slot placement (`horizontal` | `vertical`) + `backOffsetXmm`/`backOffsetYmm` micro-registration shift.
 */
export async function buildDuplexThroughCutStickerPdf({
  frontPdfBytes,
  v1PlanState = null,
  duplexMode = STICKER_DUPLEX_MODES.SAME_CONTENT,
  backSourceBytes = null,
  backSourceMime = 'image/png',
  backPageIndex = 0,
  mirrorAxis = DUPLEX_MIRROR_AXES.HORIZONTAL,
  mirrorArtwork = false,
  backOffsetXmm = 0,
  backOffsetYmm = 0,
  pontType = 'graphtec',
} = {}) {
  if (!frontPdfBytes || frontPdfBytes.length === 0) {
    throw new Error('Thiếu dữ liệu PDF mặt trước để tạo bài bình 2 mặt.');
  }

  const previewSheets = v1PlanState?.previewPlan?.sheets || [];
  const wantsDiff = duplexMode === STICKER_DUPLEX_MODES.DIFF_CONTENT && backSourceBytes && backSourceBytes.length > 0;

  // Fast exact path: same-content + mirrorArtwork=true -> direct sheet CTM reflection
  // Convert top-down UI Y offset (+down) into PDF Y-up offset (-dy) so Preview <-> PDF match 1:1
  if (!wantsDiff && mirrorArtwork) {
    return buildDuplexMirrorStickerPdf({
      frontPdfBytes,
      mirrorAxis,
      backOffsetXmm,
      backOffsetYmm: -(Number(backOffsetYmm) || 0),
    });
  }

  const frontDoc = await PDFDocument.load(frontPdfBytes);
  const outDoc = await PDFDocument.create();
  const frontCount = frontDoc.getPageCount();
  const helvetica = await outDoc.embedFont(StandardFonts.Helvetica);

  // Embed distinct Back artwork or fallback to Front sheet artwork slots
  let embeddedBackImage = null;
  let embeddedBackPdfPage = null;
  if (wantsDiff) {
    const mime = String(backSourceMime || '').toLowerCase();
    if (mime.includes('pdf')) {
      const bDoc = await PDFDocument.load(backSourceBytes, { ignoreEncryption: true });
      const idx = Math.max(0, Math.min(bDoc.getPageCount() - 1, Number(backPageIndex) || 0));
      const [ep] = await outDoc.embedPdf(bDoc, [idx]);
      embeddedBackPdfPage = ep;
    } else if (mime.includes('jpeg') || mime.includes('jpg')) {
      embeddedBackImage = await outDoc.embedJpg(backSourceBytes);
    } else {
      embeddedBackImage = await outDoc.embedPng(backSourceBytes);
    }
  }

  // Also resolve per-job fallback raster assets from ResourceStore (used when same-content + readable text)
  const store = v1PlanState?.resourceStore || null;
  const jobsById = new Map((v1PlanState?.jobs || []).map((j) => [j.jobId, j]));
  const embeddedByAssetId = new Map();
  if (!wantsDiff && store) {
    for (const j of jobsById.values()) {
      const aid = j?.origin?.sourceAssetId;
      if (!aid || embeddedByAssetId.has(aid) || !store.has(aid)) continue;
      const bytes = new Uint8Array(await store.getBlob(aid).arrayBuffer());
      const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
      const img = isPng ? await outDoc.embedPng(bytes) : await outDoc.embedJpg(bytes);
      embeddedByAssetId.set(aid, img);
    }
  }

  for (let i = 0; i < frontCount; i++) {
    const [copiedFront] = await outDoc.copyPages(frontDoc, [i]);
    const { width: sheetWPt, height: sheetHPt } = copiedFront.getSize();
    outDoc.addPage(copiedFront);

    const frontSheet = previewSheets[i] || null;
    if (!frontSheet || !Array.isArray(frontSheet.placements) || frontSheet.placements.length === 0) {
      // Fallback: full-page reflection if no placement geometry available
      const [emb] = await outDoc.embedPdf(frontDoc, [i]);
      const backPg = outDoc.addPage([sheetWPt, sheetHPt]);
      const dxPt = (Number(backOffsetXmm) || 0) * MM_TO_PT;
      const dyPt = (Number(backOffsetYmm) || 0) * MM_TO_PT;
      const ctm =
        mirrorAxis === DUPLEX_MIRROR_AXES.VERTICAL
          ? [1, 0, 0, -1, dxPt, sheetHPt - dyPt]
          : [-1, 0, 0, 1, sheetWPt + dxPt, -dyPt];
      backPg.pushOperators(pushGraphicsState(), concatTransformationMatrix(...ctm));
      backPg.drawPage(emb, { x: 0, y: 0, width: sheetWPt, height: sheetHPt });
      backPg.pushOperators(popGraphicsState());
      continue;
    }

    const backDesc = buildDuplexPreviewSheetDescriptor(frontSheet, {
      mirrorAxis,
      mirrorArtwork,
      backOffsetXmm,
      backOffsetYmm,
    });
    const sheetWmm = Number(frontSheet.widthMm) || sheetWPt / MM_TO_PT;
    const sheetHmm = Number(frontSheet.heightMm) || sheetHPt / MM_TO_PT;
    const backPage = outDoc.addPage([sheetWPt, sheetHPt]);
    backPage.drawRectangle({ x: 0, y: 0, width: sheetWPt, height: sheetHPt, color: rgb(1, 1, 1) });

    for (let pIdx = 0; pIdx < frontSheet.placements.length; pIdx++) {
      const fPl = frontSheet.placements[pIdx];
      const bPl = backDesc.placements[pIdx];
      const cxPt = (bPl.xMm + bPl.trimW / 2) * MM_TO_PT;
      const cyPt = (sheetHmm - (bPl.yMm + bPl.trimH / 2)) * MM_TO_PT;
      const rotDeg = bPl.rotationDeg;
      const isSwap = rotDeg === 90 || rotDeg === 270;
      const drawWpt = (isSwap ? bPl.trimH : bPl.trimW) * MM_TO_PT;
      const drawHpt = (isSwap ? bPl.trimW : bPl.trimH) * MM_TO_PT;
      const bleedPad = Math.max(0, Number(fPl?.clipBleed?.left) || 2) * MM_TO_PT;

      // Clip to exact flipped contour bleed boundary so neighboring stickers never overlap
      const clipStr = buildClipOpsFromBeziersMm(bPl.bleedBeziersMm, sheetHmm);
      if (clipStr) {
        const stream = outDoc.context.flateStream(`q\n${clipStr}\n`);
        const ref = outDoc.context.register(stream);
        const existing = backPage.node.get(PDFName.of('Contents'));
        if (existing instanceof PDFArray) existing.push(ref);
        else {
          const arr = PDFArray.withContext(outDoc.context);
          if (existing) arr.push(existing);
          arr.push(ref);
          backPage.node.set(PDFName.of('Contents'), arr);
        }
      } else {
        backPage.pushOperators(pushGraphicsState());
      }

      const rad = (-rotDeg * Math.PI) / 180;
      const cosR = Math.cos(rad);
      const sinR = Math.sin(rad);
      backPage.pushOperators(
        concatTransformationMatrix(1, 0, 0, 1, cxPt, cyPt),
        ...(mirrorArtwork
          ? mirrorAxis === DUPLEX_MIRROR_AXES.VERTICAL
            ? [concatTransformationMatrix(1, 0, 0, -1, 0, 0)]
            : [concatTransformationMatrix(-1, 0, 0, 1, 0, 0)]
          : []),
        concatTransformationMatrix(cosR, sinR, -sinR, cosR, 0, 0)
      );

      if (embeddedBackPdfPage) {
        const boxW = drawWpt + bleedPad * 2;
        const boxH = drawHpt + bleedPad * 2;
        backPage.drawPage(embeddedBackPdfPage, {
          x: -boxW / 2,
          y: -boxH / 2,
          width: boxW,
          height: boxH,
        });
      } else if (embeddedBackImage) {
        const boxW = drawWpt + bleedPad * 2;
        const boxH = drawHpt + bleedPad * 2;
        backPage.drawImage(embeddedBackImage, {
          x: -boxW / 2,
          y: -boxH / 2,
          width: boxW,
          height: boxH,
        });
      } else {
        const job = jobsById.get(fPl.jobId);
        const aid = job?.origin?.sourceAssetId;
        const embImg = aid ? embeddedByAssetId.get(aid) : null;
        const assetWmm = Number(job?.origin?.sourceSizeMm?.w) || bPl.trimW;
        const assetHmm = Number(job?.origin?.sourceSizeMm?.h) || bPl.trimH;
        const crop = job?.artworkRef?.cropBoxMm || { x: 0, y: 0, w: assetWmm, h: assetHmm };
        const scaleX = drawWpt / Math.max(0.1, crop.w * MM_TO_PT);
        const scaleY = drawHpt / Math.max(0.1, crop.h * MM_TO_PT);
        const fullWpt = assetWmm * MM_TO_PT * scaleX;
        const fullHpt = assetHmm * MM_TO_PT * scaleY;
        const centerInAssetX = (crop.x + crop.w / 2) * MM_TO_PT * scaleX;
        const centerInAssetY = (assetHmm - (crop.y + crop.h / 2)) * MM_TO_PT * scaleY;
        if (embImg) {
          backPage.drawImage(embImg, {
            x: -centerInAssetX,
            y: -centerInAssetY,
            width: fullWpt,
            height: fullHpt,
          });
        }
      }

      if (clipStr) {
        const endStream = outDoc.context.flateStream('Q\n');
        const endRef = outDoc.context.register(endStream);
        const existing = backPage.node.get(PDFName.of('Contents'));
        if (existing instanceof PDFArray) existing.push(endRef);
      } else {
        backPage.pushOperators(popGraphicsState());
      }
    }

    stampBackRegistrationMarks(backPage, frontSheet, {
      mirrorAxis,
      backOffsetXmm,
      backOffsetYmm,
      pontType,
    });

    const axisLabel = mirrorAxis === DUPLEX_MIRROR_AXES.VERTICAL ? 'Lat Doc (Dau-Chan)' : 'Lat Ngang (Trai-Phai)';
    const readLabel = mirrorArtwork ? 'Phan chieu' : 'Doc thuan';
    backPage.drawText(
      `MAT SAU #${i + 1} | ${axisLabel} | ${readLabel} | Bu X:${(Number(backOffsetXmm) || 0).toFixed(2)} Y:${(Number(backOffsetYmm) || 0).toFixed(2)}mm`,
      {
        x: 12 * MM_TO_PT,
        y: 4 * MM_TO_PT,
        size: 6.5,
        font: helvetica,
        color: cmyk(0, 0, 0, 0.75),
      }
    );

    backPage.setMediaBox(0, 0, sheetWPt, sheetHPt);
    backPage.setCropBox(0, 0, sheetWPt, sheetHPt);
    backPage.setTrimBox(0, 0, sheetWPt, sheetHPt);
  }

  const pdfBytes = await outDoc.save();
  return {
    pdfBytes,
    pageCount: outDoc.getPageCount(),
    pairs: frontCount,
    mirrorAxis,
    mirrorArtwork: Boolean(mirrorArtwork),
    backOffsetXmm: Number(backOffsetXmm) || 0,
    backOffsetYmm: Number(backOffsetYmm) || 0,
  };
}
