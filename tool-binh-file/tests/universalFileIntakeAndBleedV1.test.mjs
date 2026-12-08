import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PDFDocument } from '../node_modules/pdf-lib/dist/pdf-lib.esm.js';
import { extractPdfVectorContours } from '../resources/js/engine/pdfVectorContourImporter.js';
import { runVectorFirstPdfImport, resolveVectorFirstContours } from '../resources/js/engine/vectorFirstPipeline.js';
import {
  extractStickerContoursFromImage,
  precisionBleedFromCut,
  offsetPolygonAndFitBezierMm,
  validateContoursGeometry,
} from '../resources/js/engine/bleedContourEngine.js';
import {
  buildBleedFilledExportCanvas,
  buildNeighborIsolatedStickerPatchCanvas,
} from '../resources/js/engine/contourBleedFill.js';
import { buildV1StickerTabPlan, exportV1StickerBatchBundle } from '../resources/js/engine/stickerTabV1Adapter.js';
import { createStickerPipelineCache } from '../resources/js/engine/stickerPipelineCache.js';
import { MM_TO_PT } from '../resources/js/engine/impositionEngine.js';
import {
  computeEnhancedStickerImpositionPlan,
  buildStraightGridCutSvg,
} from '../resources/js/engine/straightGridCutlineExtension.js';
import {
  buildContourFromTrimBoxMm,
  resolvePairwiseContourCollisionsMm,
} from '../resources/js/engine/contourEditHelpers.js';

// Headless 2D canvas shim for Node tests (with multi-subpath even-odd fill & clip stack)
function makeMockCanvas(w = 64, h = 64, initRgba = null) {
  let width = w;
  let height = h;
  let buf = initRgba ? new Uint8ClampedArray(initRgba) : new Uint8ClampedArray(w * h * 4);
  let subpaths = [];
  let curPath = [];
  let fillRgb = [255, 255, 255, 255];
  let compOp = 'source-over';
  let clipMask = null;
  const stateStack = [];

  const parseCol = (val) => {
    if (typeof val !== 'string') return [255, 255, 255, 255];
    const mRgb = val.match(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/i);
    if (mRgb) return [Number(mRgb[1]), Number(mRgb[2]), Number(mRgb[3]), 255];
    const mHex = val.match(/^#([0-9a-f]{6})$/i);
    if (mHex) {
      const n = parseInt(mHex[1], 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
    }
    return [255, 255, 255, 255];
  };

  const buildEvenOddMask = () => {
    const allSubs = curPath.length >= 3 ? [...subpaths, curPath] : subpaths;
    const mask = new Uint8Array(width * height);
    if (!allSubs.length) return mask;
    for (let py = 0; py < height; py++) {
      const sy = py + 0.5;
      const xs = [];
      for (const sp of allSubs) {
        if (sp.length < 3) continue;
        for (let i = 0, j = sp.length - 1; i < sp.length; j = i++) {
          const [xi, yi] = sp[i];
          const [xj, yj] = sp[j];
          if ((yi > sy) !== (yj > sy)) {
            xs.push(xi + ((sy - yi) * (xj - xi)) / (yj - yi));
          }
        }
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const xStart = Math.max(0, Math.floor(xs[k]));
        const xEnd = Math.min(width - 1, Math.ceil(xs[k + 1]));
        for (let px = xStart; px <= xEnd; px++) {
          mask[py * width + px] = 1;
        }
      }
    }
    return mask;
  };

  const ctx = {
    lineJoin: 'round',
    lineCap: 'round',
    lineWidth: 1,
    set globalCompositeOperation(v) { compOp = v || 'source-over'; },
    get globalCompositeOperation() { return compOp; },
    set fillStyle(v) { fillRgb = parseCol(v); },
    set strokeStyle(v) { fillRgb = parseCol(v); },
    save() {
      stateStack.push({
        compOp,
        fillRgb: [...fillRgb],
        clipMask: clipMask ? new Uint8Array(clipMask) : null,
      });
    },
    restore() {
      const prev = stateStack.pop();
      if (prev) {
        compOp = prev.compOp;
        fillRgb = prev.fillRgb;
        clipMask = prev.clipMask;
      } else {
        compOp = 'source-over';
        clipMask = null;
      }
    },
    clip() {
      const nextMask = buildEvenOddMask();
      if (clipMask) {
        for (let i = 0; i < clipMask.length; i++) clipMask[i] &= nextMask[i];
      } else {
        clipMask = nextMask;
      }
    },
    clearRect() { buf.fill(0); },
    beginPath() { subpaths = []; curPath = []; },
    moveTo(x, y) {
      if (curPath.length >= 3) subpaths.push(curPath);
      curPath = [[x, y]];
    },
    lineTo(x, y) { curPath.push([x, y]); },
    bezierCurveTo(c1x, c1y, c2x, c2y, x, y) {
      const prev = curPath[curPath.length - 1] || [x, y];
      for (let s = 1; s <= 12; s++) {
        const t = s / 12;
        const mt = 1 - t;
        curPath.push([
          mt * mt * mt * prev[0] + 3 * mt * mt * t * c1x + 3 * mt * t * t * c2x + t * t * t * x,
          mt * mt * mt * prev[1] + 3 * mt * mt * t * c1y + 3 * mt * t * t * c2y + t * t * t * y,
        ]);
      }
    },
    closePath() {
      if (curPath.length >= 3) {
        subpaths.push(curPath);
        curPath = [];
      }
    },
    stroke() {},
    fill() {
      const mask = buildEvenOddMask();
      for (let p = 0; p < mask.length; p++) {
        if (!mask[p]) continue;
        if (clipMask && !clipMask[p]) continue;
        const idx = p * 4;
        if (compOp === 'destination-out') {
          buf[idx + 3] = 0;
        } else if (compOp === 'destination-over') {
          if (buf[idx + 3] === 0) {
            buf[idx] = fillRgb[0];
            buf[idx + 1] = fillRgb[1];
            buf[idx + 2] = fillRgb[2];
            buf[idx + 3] = 255;
          }
        } else {
          buf[idx] = fillRgb[0];
          buf[idx + 1] = fillRgb[1];
          buf[idx + 2] = fillRgb[2];
          buf[idx + 3] = 255;
        }
      }
    },
    drawImage(src, sx = 0, sy = 0, sw = null, sh = null, dx = null, dy = null, dw = null, dh = null) {
      if (!src || !src._getBuf) return;
      const sBuf = src._getBuf();
      if (dx === null) {
        const ox = Math.round(sx);
        const oy = Math.round(sy);
        const tw = sw !== null ? Math.round(sw) : src.width;
        const th = sh !== null ? Math.round(sh) : src.height;
        for (let y = 0; y < th; y++) {
          const ty = y + oy;
          if (ty < 0 || ty >= height) continue;
          const srcY = Math.min(src.height - 1, Math.floor(((y + 0.5) * src.height) / th));
          for (let x = 0; x < tw; x++) {
            const tx = x + ox;
            if (tx < 0 || tx >= width) continue;
            if (clipMask && !clipMask[ty * width + tx]) continue;
            const srcX = Math.min(src.width - 1, Math.floor(((x + 0.5) * src.width) / tw));
            const si = (srcY * src.width + srcX) * 4;
            const ti = (ty * width + tx) * 4;
            if (sBuf[si + 3] > 0) {
              buf[ti] = sBuf[si];
              buf[ti + 1] = sBuf[si + 1];
              buf[ti + 2] = sBuf[si + 2];
              buf[ti + 3] = sBuf[si + 3];
            }
          }
        }
      } else {
        const tw = Math.round(dw);
        const th = Math.round(dh);
        const ox = Math.round(dx);
        const oy = Math.round(dy);
        for (let y = 0; y < th; y++) {
          const ty = y + oy;
          if (ty < 0 || ty >= height) continue;
          const srcY = Math.min(src.height - 1, Math.max(0, Math.floor(sy + ((y + 0.5) * sh) / th)));
          for (let x = 0; x < tw; x++) {
            const tx = x + ox;
            if (tx < 0 || tx >= width) continue;
            if (clipMask && !clipMask[ty * width + tx]) continue;
            const srcX = Math.min(src.width - 1, Math.max(0, Math.floor(sx + ((x + 0.5) * sw) / tw)));
            const si = (srcY * src.width + srcX) * 4;
            const ti = (ty * width + tx) * 4;
            buf[ti] = sBuf[si];
            buf[ti + 1] = sBuf[si + 1];
            buf[ti + 2] = sBuf[si + 2];
            buf[ti + 3] = sBuf[si + 3];
          }
        }
      }
    },
    getImageData(_x, _y, gw, gh) { return { data: buf, width: gw, height: gh }; },
    putImageData(im) { buf = new Uint8ClampedArray(im.data); },
  };

  return {
    get width() { return width; },
    set width(v) { width = v; buf = new Uint8ClampedArray(width * height * 4); clipMask = null; },
    get height() { return height; },
    set height(v) { height = v; buf = new Uint8ClampedArray(width * height * 4); clipMask = null; },
    getContext: () => ctx,
    _getBuf: () => buf,
  };
}

if (typeof globalThis.document === 'undefined') {
  globalThis.document = {
    createElement(tag) {
      if (tag === 'canvas') return makeMockCanvas();
      throw new Error(`Unsupported tag: ${tag}`);
    },
  };
}

const TINY_PNG_BYTES = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR42mP8z/C/ngEJMJIuAA+UBf3326+sAAAAAElFTkSuQmCC',
    'base64'
  )
);

const USER_TEST_AI =
  'C:/Users/ACER/.gemini/antigravity/brain/7e28e361-28c5-49ca-8ac2-cb029626689e/.user_uploaded/media_1796738460677_64b8738e.ai';

test('UFI-01: Real 测试文件.ai extracts all 9/9 heterogeneous vector die-lines (Spot + CMYK strokes + ClipGroup hangtags + CompoundPath diamond hole) & exports PRINT.pdf + CUT.pdf', async () => {
  if (!fs.existsSync(USER_TEST_AI)) return;
  const aiBytes = fs.readFileSync(USER_TEST_AI);

  const raw = await extractPdfVectorContours(new Uint8Array(aiBytes), { pageNumber: 1 });
  assert.equal(raw.status, 'OK');
  assert.equal(raw.selectionMode, 'SMART_VECTOR_SET_PLANNER');
  assert.equal(raw.contours.length, 9, `Expected all 9 items from 测试文件.ai, got ${raw.contours.length}`);

  // Verify Item #6 (76x76mm chamfered square) preserves its inner diamond hole!
  const itemWithHole = raw.contours.find((c) => Math.abs(c.boundsMm.w - 76.0151) < 0.2);
  assert.ok(itemWithHole, 'Expected 76x76mm chamfered square item');
  assert.equal(itemWithHole.holesMm.length, 1, 'Expected 1 inner diamond hole on 76x76mm compound die-line');

  // Verify all 3 T-shaped sock hangtags (73x153mm ClipGroup dies) were extracted cleanly
  const hangtags = raw.contours.filter((c) => Math.abs(c.boundsMm.w - 73) < 0.5 && Math.abs(c.boundsMm.h - 153) < 0.5);
  assert.equal(hangtags.length, 3, 'Expected all 3 T-shaped ClipGroup sock hangtags');

  // Run full Vector-First -> Multi-Shape True-Nest -> Atomic PRINT.pdf + CUT.pdf export!
  const vf = await runVectorFirstPdfImport(new Uint8Array(aiBytes), { pageNumber: 1 });
  const resolved = resolveVectorFirstContours(vf, { offsetMm: 0, bleedOffsetMm: 1.5, shapeMode: 'auto' });
  assert.equal(resolved.mode, 'VECTOR_ORIGINAL');
  assert.equal(resolved.contoursMm.length, 9);
  assert.ok(resolved.contoursMm.some((c) => Array.isArray(c.holesMm) && c.holesMm.length === 1));

  const plan = await buildV1StickerTabPlan({
    v1Payload: {
      cleanArtworkBytes: TINY_PNG_BYTES,
      sourceSizeMm: { w: raw.pageWidthMm, h: raw.pageHeightMm },
      contoursMm: resolved.contoursMm,
      bleedOffsetMm: 1.5,
      sourceFileName: '测试文件.ai',
    },
    config: {
      paperSizeKey: 'custom',
      customWidth: 330,
      customHeight: 483,
      orientation: 'portrait',
      marginTop: 8,
      marginBottom: 8,
      marginLeft: 8,
      marginRight: 8,
      gutterX: 2.0,
      gutterY: 2.0,
      stickerUnit: 'single',
      stickerShape: 'pdfContour',
      stickerLayout: 'nesting',
      multiShapeTrueNest: true,
      pontType: 'graphtecType2',
      machineProfileId: 'graphtec_arms_t2',
    },
    bleedPolicy: 'strict',
    fillSpareSlots: true,
    pipelineCache: createStickerPipelineCache(),
  });

  assert.equal(plan.supported, true, `Expected plan.supported=true, got ${JSON.stringify(plan.unsupportedReasons)}`);
  assert.ok(plan.multiShapeNestMeta?.active);

  const bundle = await exportV1StickerBatchBundle({
    v1PlanState: plan,
    baseName: 'Test_AI_9Items',
    verifyEachCutPage: true,
  });

  assert.equal(bundle.finalCheck.productionReady, true);
  assert.equal(bundle.postExportVerification.passed, true);
  assert.equal(bundle.postExportVerification.errors.length, 0);
  assert.ok(
    bundle.cutPageFiles.some((cf) => (cf.holeContourCount || 0) >= 1),
    'Expected inner diamond hole die-cut contour stamped into exported CUT_TRANG PDF'
  );
  assert.equal(bundle.machineReport.status, 'PASS');
  const printDoc = await PDFDocument.load(bundle.printPdfBytes);
  assert.ok(printDoc.getPageCount() >= 1);
});

test('UFI-02: Fake-PNG 2-tone checkerboard BG, Multi-Label Voronoi zero-collision at +2.2mm offset, and Same-Line Word Clustering', () => {
  const W = 400, H = 300;
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const checker = (((x >> 3) + (y >> 3)) & 1) === 0 ? 255 : 204;
      const i = (y * W + x) * 4;
      rgba[i] = checker; rgba[i + 1] = checker; rgba[i + 2] = checker; rgba[i + 3] = 255;
    }
  }
  const fillBox = (x0, y0, x1, y1, r, g, b) => {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * W + x) * 4;
        rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = 255;
      }
    }
  };

  // Sticker 1 (x=40..120, y=32..112 = 20x20mm) with pure-white interior highlight (x=60..100, y=52..92)
  fillBox(40, 32, 120, 112, 200, 30, 50);
  fillBox(60, 52, 100, 92, 255, 255, 255);

  // Sticker 2 only 8px (2.0mm) to the right (x=128..208, y=32..112 = 20x20mm)
  fillBox(128, 32, 208, 112, 25, 110, 210);

  // Bottom word line: 4 detached equal-sized glyph blocks (each 18x32px = 4.5x8.0mm, gap=6px = 1.5mm)
  for (let g = 0; g < 4; g++) {
    const gx = 50 + g * 24;
    fillBox(gx, 200, gx + 18, 232, 20, 20, 25);
  }

  const canvas = makeMockCanvas(W, H, rgba);
  const contours = extractStickerContoursFromImage(canvas, 100, 75, {
    offsetMm: 2.2,
    bleedOffsetMm: 1.0,
    minAreaMm2: 8.0,
    mergeGapMm: 0.2,
    ignoreCornerMarks: false,
  });

  assert.equal(contours.length, 3, `Expected 3 contours (2 close squares + 1 grouped word), got ${contours.length}`);
  assert.equal(
    contours.validation.collisions.length,
    0,
    `Expected 0 CUT collisions at +2.2mm offset via Multi-Label Voronoi, got ${JSON.stringify(contours.validation.collisions)}`
  );
});

test('UFI-03: Neighbor ink isolation completely removes intruding neighbor ink from crowded sticker bleed patch', () => {
  const W = 200, H = 100;
  const rgba = new Uint8ClampedArray(W * H * 4);
  rgba.fill(255);
  for (let y = 20; y < 80; y++) {
    for (let x = 20; x < 80; x++) {
      const i = (y * W + x) * 4;
      rgba[i] = 220; rgba[i + 1] = 20; rgba[i + 2] = 20; rgba[i + 3] = 255;
    }
    for (let x = 85; x < 145; x++) {
      const i = (y * W + x) * 4;
      rgba[i] = 10; rgba[i + 1] = 200; rgba[i + 2] = 30; rgba[i + 3] = 255;
    }
  }
  const sheetCanvas = makeMockCanvas(W, H, rgba);
  const cutA = [[5, 5], [20, 5], [20, 20], [5, 20]];
  const cutB = [[21.25, 5], [36.25, 5], [36.25, 20], [21.25, 20]];
  const contoursMm = [cutA, cutB];
  contoursMm.bleedContoursMm = [
    [[3, 3], [22, 3], [22, 22], [3, 22]],
    [[19.25, 3], [38.25, 3], [38.25, 22], [19.25, 22]],
  ];

  cutA.holesMm = [[[9, 9], [15, 9], [15, 15], [9, 15]]];
  const filled = buildBleedFilledExportCanvas(sheetCanvas, null, { w: 50, h: 25 }, contoursMm, { mode: 'auto' });
  assert.equal(filled.width, W);

  const isoA = buildNeighborIsolatedStickerPatchCanvas(sheetCanvas, { w: 50, h: 25 }, contoursMm, 0, 2.0);
  assert.ok(isoA && isoA.canvas, 'Expected isolated patch canvas when neighbor intrudes into bleed pad');

  const patchBuf = isoA.canvas._getBuf();
  let greenLeakPixels = 0;
  for (let i = 0; i < patchBuf.length; i += 4) {
    if (patchBuf[i + 3] > 50 && patchBuf[i + 1] > 150 && patchBuf[i] < 80) {
      greenLeakPixels++;
    }
  }
  assert.equal(greenLeakPixels, 0, `Expected 0 green neighbor pixels leaked into Sticker A patch, got ${greenLeakPixels}`);
});

test('UFI-04: Pure-JS DOM-free EDT bleed & Tier-2 concave miter cleanup produce 0 self-intersections on narrow concave shapes', () => {
  // Narrow concave U-notch (notch width = 1.2mm < 2 * 1.5mm bleed) where naive miter offset always self-intersects!
  const concaveShape = [
    [10, 10],
    [22, 10],
    [22, 20],
    [23.2, 20],
    [23.2, 10],
    [35, 10],
    [35, 40],
    [10, 40],
  ];

  const savedDoc = globalThis.document;
  try {
    globalThis.document = undefined;
    const bTier1 = precisionBleedFromCut(concaveShape, 1.5);
    const v1 = validateContoursGeometry([concaveShape], [bTier1], 100, 100, { targetBleedMm: 1.5 });
    assert.equal(v1.geometryValid, true, `Expected DOM-free Tier-1 EDT bleed valid, got ${JSON.stringify(v1.errors)}`);
    assert.equal(v1.bleedSelfIntersections, 0);

    const bTier2 = offsetPolygonAndFitBezierMm(concaveShape, 1.5);
    const v2 = validateContoursGeometry([concaveShape], [bTier2], 100, 100, { targetBleedMm: 1.5 });
    assert.equal(v2.geometryValid, true, `Expected Tier-2 concave cleanup valid, got ${JSON.stringify(v2.errors)}`);
    assert.equal(v2.bleedSelfIntersections, 0);
  } finally {
    globalThis.document = savedDoc;
  }
});

test('UFI-05: Avitech shop standard L2409.064 — 115x70mm Dutch-Cut (13/sheet, T-junction safe overcut) & 50x90mm (24/sheet with avoidCornerMarks=true)', () => {
  // 1) 115x70 mm on 330x390 mm, margins=15, 1-dao, Avitech 5mm L-marks @ 10mm
  const plan115 = computeEnhancedStickerImpositionPlan([{ width: 115 * MM_TO_PT, height: 70 * MM_TO_PT }], {
    mode: 'sticker',
    paperSizeKey: 'D330x390',
    orientation: 'portrait',
    marginTop: 15,
    marginBottom: 15,
    marginLeft: 15,
    marginRight: 15,
    gutterX: 0,
    gutterY: 0,
    stickerShape: 'rect',
    stickerLayout: 'optimal',
    singleCut1Dao: true,
    straightGridCutlines1Dao: true,
    pontType: 'graphtec',
    pontMarginMm: 10,
    pontSizeMm: 5,
    avoidCornerMarks: true,
  });
  const sh115 = plan115.sheets[0];
  assert.equal(sh115.placements.length, 13, `Expected 13 items/sheet (10 horiz + 3 vert), got ${sh115.placements.length}`);
  assert.equal(sh115.stickerCutPaths.length, 13, 'Expected 13 deduplicated 1-dao straight cutlines');

  // Verify T-junction stop at x=245 on y=90 (must NOT slice past 245 into rotated right block!) & outer overcut 13.5mm
  const lineY90 = sh115.stickerCutPaths.find((cp) => cp.kind === 'line' && Math.abs(cp.y1 - 90) < 0.05 && Math.abs(cp.y2 - 90) < 0.05);
  assert.ok(lineY90, 'Expected horizontal cutline at y=90mm');
  assert.equal(lineY90.x1, 13.5, 'Expected 1.5mm outer-left overcut to 13.5mm');
  assert.equal(lineY90.x2, 245, 'Expected exact T-junction stop at x=245mm without cutting into rotated block');

  // Verify y=135 line in right rotated block stops at x=245 on left and overcuts to 316.5 on right
  const lineY135 = sh115.stickerCutPaths.find((cp) => cp.kind === 'line' && Math.abs(cp.y1 - 135) < 0.05 && Math.abs(cp.y2 - 135) < 0.05);
  assert.ok(lineY135, 'Expected horizontal cutline at y=135mm');
  assert.equal(lineY135.x1, 245, 'Expected exact T-junction stop at x=245mm');
  assert.equal(lineY135.x2, 316.5, 'Expected 1.5mm outer-right overcut to 316.5mm');

  // 2) 50x90 mm on 330x390 mm, margins=15, 1-dao, Avitech 5mm L-marks @ 10mm WITH avoidCornerMarks=true
  const plan50 = computeEnhancedStickerImpositionPlan([{ width: 50 * MM_TO_PT, height: 90 * MM_TO_PT }], {
    mode: 'sticker',
    paperSizeKey: 'D330x390',
    orientation: 'portrait',
    marginTop: 15,
    marginBottom: 15,
    marginLeft: 15,
    marginRight: 15,
    gutterX: 0,
    gutterY: 0,
    stickerShape: 'rect',
    stickerLayout: 'optimal',
    singleCut1Dao: true,
    straightGridCutlines1Dao: true,
    pontType: 'graphtec',
    pontMarginMm: 10,
    pontSizeMm: 5,
    avoidCornerMarks: true,
  });
  const sh50 = plan50.sheets[0];
  assert.equal(sh50.placements.length, 24, `Expected full 6x4 = 24 items/sheet at [15..315, 15..375], got ${sh50.placements.length}`);

  // Interior horizontal line y=105 overcuts to [13.5, 316.5], while outer line y=15 does NOT overcut into [10..15] corner L-marks
  const lineY105 = sh50.stickerCutPaths.find((cp) => cp.kind === 'line' && Math.abs(cp.y1 - 105) < 0.05 && Math.abs(cp.y2 - 105) < 0.05);
  assert.ok(lineY105);
  assert.equal(lineY105.x1, 13.5);
  assert.equal(lineY105.x2, 316.5);

  const lineY15 = sh50.stickerCutPaths.find((cp) => cp.kind === 'line' && Math.abs(cp.y1 - 15) < 0.05 && Math.abs(cp.y2 - 15) < 0.05);
  assert.ok(lineY15);
  assert.equal(lineY15.x1, 15, 'Top outer cutline at y=15 must not overcut into (10,15) corner L-mark');
  assert.equal(lineY15.x2, 315, 'Top outer cutline at y=15 must not overcut into (320,15) corner L-mark');

  // Verify 1-dao SVG exporter uses exact 5mm L-mark arm (10 -> 15) instead of hardcoded 10mm
  const svg50 = buildStraightGridCutSvg({
    sheetWidthMm: plan50.sheetDim.width,
    sheetHeightMm: plan50.sheetDim.height,
    gridCutlines: sh50.stickerCutPaths.map((cp) => ({ x1: cp.x1, y1: cp.y1, x2: cp.x2, y2: cp.y2 })),
    pontMarks: sh50.pontMarks,
  });
  assert.ok(svg50.includes('M 15 10 L 10 10 L 10 15'), 'Expected exact 5mm Avitech L-mark arm in exported SVG');
});

test('UFI-06: Single-label Xén vuông góc (54x43mm PAGE_RECT_TRIM -> 1 clean rect) & swallowed forced-rect box collision cleanup (0 collisions)', () => {
  // 1) "Xén vuông góc" on a 54x43mm single-label PDF without separate TrimBox produces 1 clean 54x43mm CUT + 1.5mm BLEED
  const rectContours = buildContourFromTrimBoxMm(
    {
      hasExplicitTrimBox: true,
      hasExistingBleed: false,
      existingBleedMm: { top: 0, right: 0, bottom: 0, left: 0, min: 0 },
      pageWidthMm: 54,
      pageHeightMm: 43,
      trimRectMm: { x: 0, y: 0, w: 54, h: 43 },
    },
    { offsetMm: 0, extraBleedMm: 1.5 }
  );
  assert.equal(rectContours.length, 1);
  assert.equal(rectContours.bleedContoursMm.length, 1);
  assert.deepEqual(rectContours.validation.collisions, []);
  assert.equal(rectContours.validation.selfIntersections, 0);
  const vRect = validateContoursGeometry(rectContours, rectContours.bleedContoursMm, 54, 43, { targetBleedMm: 1.5 });
  assert.equal(vRect.collisions.length, 0);
  assert.equal(vRect.errors.length, 0);

  // 2) Even if user forces "Tách nhiều tem" + "Ép Chữ nhật" on multi-paragraph text where Box #3 pokes out 0.7mm
  //    on the right while 98% of Box #3 is swallowed inside Box #2, resolvePairwiseContourCollisionsMm absorbs Box #3
  //    cleanly with ZERO CUT collisions!
  const box1 = [[11, 2], [43, 2], [43, 7.2], [11, 7.2]];
  const box2 = [[3.5, 6.8], [49.5, 6.8], [49.5, 40.5], [3.5, 40.5]];
  const box3 = [[16, 24.5], [50.2, 24.5], [50.2, 33], [16, 33]];
  const raw3 = [box1, box2, box3];
  raw3.bleedContoursMm = [
    [[9.5, 0.5], [44.5, 0.5], [44.5, 8.7], [9.5, 8.7]],
    [[2, 5.3], [51, 5.3], [51, 42], [2, 42]],
    [[14.5, 23], [51.7, 23], [51.7, 34.5], [14.5, 34.5]],
  ];
  const resolved = resolvePairwiseContourCollisionsMm(raw3, {
    totalWidthMm: 54,
    totalHeightMm: 43,
    bleedOffsetMm: 1.5,
  });
  assert.equal(
    resolved.validation.collisions.length,
    0,
    `Expected 0 CUT collisions after resolving swallowed forced-rect boxes, got ${JSON.stringify(resolved.validation.collisions)}`
  );
  assert.equal(resolved.validation.errors.length, 0, `Expected 0 validation errors, got ${JSON.stringify(resolved.validation.errors)}`);
});

test('UFI-07: Single-SKU 54x43mm CutContour V1 handoff automatically Dutch-Cuts (0° + 90° "nhảy tem" -> 45/sheet) in both optimal & nesting modes and passes FinalValidator + CUT.pdf geometry audit', async () => {
  const tinyPng = Uint8Array.from(
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64')
  );
  const contoursMm = buildContourFromTrimBoxMm({
    trimRectMm: { x: 5, y: 5, w: 54, h: 43 },
    bleedRectMm: { x: 3.5, y: 3.5, w: 57, h: 46 },
    hasExistingBleed: true,
  });

  const payload = {
    sourceFileName: '52_copy_cutcontour.pdf',
    sourceSizeMm: { w: 64, h: 53 },
    bleedOffsetMm: 1.5,
    cleanArtworkBytes: tinyPng,
    contoursMm,
    pages: [
      {
        pageNum: 1,
        sourceSizeMm: { w: 64, h: 53 },
        bleedOffsetMm: 1.5,
        cleanArtworkBytes: tinyPng,
        contoursMm,
      },
    ],
  };

  for (const layoutMode of ['optimal', 'nesting']) {
    const planState = await buildV1StickerTabPlan({
      v1Payload: payload,
      config: {
        mode: 'sticker',
        paperSizeKey: 'D330x390',
        orientation: 'portrait',
        marginTop: 8,
        marginBottom: 8,
        marginLeft: 8,
        marginRight: 8,
        gutterX: 2.0,
        gutterY: 2.0,
        stickerUnit: 'single',
        stickerShape: 'pdfContour',
        stickerLayout: layoutMode,
        pontType: 'graphtec',
        pontMarginMm: 10,
        pontSizeMm: 5,
        stickerAutoFillSheet: true,
      },
      bleedPolicy: 'allow_overlap',
      bleedOverlapConfirmed: true,
      bleedOverlapJustification: 'Cùng 1 mẫu tem lặp lại (Step & Repeat): khe dao ≥ 2mm an toàn',
      runCount: 1,
      quantityByPage: { 1: 0 },
      pipelineCache: createStickerPipelineCache(),
    });

    assert.equal(planState.supported, true, `Expected ${layoutMode} supported, got ${JSON.stringify(planState.unsupportedReasons)}`);
    const sh0 = planState.previewPlan.sheets[0];
    assert.equal(sh0.placements.length, 45, `Expected 45 Dutch-Cut stickers/sheet in ${layoutMode} (up from 36), got ${sh0.placements.length}`);
    const rots = new Set(sh0.placements.map((p) => p.rotationDeg ?? p.rotate ?? 0));
    assert.ok(rots.has(0) && rots.has(90), `Expected mixed 0° + 90° Dutch-Cut rotations in ${layoutMode}, got ${JSON.stringify([...rots])}`);

    // Verify exact 54x43mm customer dimensions preserved (ZERO shrinkage to 51x40mm!)
    const p0 = sh0.placements.find((p) => (p.rotationDeg ?? p.rotate ?? 0) === 0);
    assert.ok(Math.abs((p0.trimW ?? p0.targetSizeMm?.w ?? 0) - 54) < 0.05);
    assert.ok(Math.abs((p0.trimH ?? p0.targetSizeMm?.h ?? 0) - 43) < 0.05);

    const bundle = await exportV1StickerBatchBundle({
      v1PlanState: planState,
      baseName: `52_copy_${layoutMode}`,
      verifyEachCutPage: true,
    });
    assert.equal(bundle.finalCheck.productionReady, true);
    assert.equal(bundle.postExportVerification.status, 'PASS');
    assert.equal(bundle.cutPageFiles[0].placementCount, 45);
    assert.equal(bundle.cutPageFiles[0].verification.metrics.cutCollisions, 0);
    assert.equal(bundle.cutPageFiles[0].verification.metrics.segmentMismatches, 0);
  }
});
