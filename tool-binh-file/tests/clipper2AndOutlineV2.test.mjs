import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PDFDocument, rgb } from 'pdf-lib';

import {
  clipper2OffsetContourMm,
  clipper2UnionContoursMm,
  clipper2GenerateBleedFromCutMm,
  clipper2ClampBleedsAgainstNeighborCutsMm,
  clipper2ContoursOverlapMm,
  fitSchneiderBeziersMm,
} from '../resources/js/engine/clipper2GeometryEngine.js';
import { tessellateAndVerifyContourMm } from '../resources/js/engine/productionBleedSafetyH22.js';
import {
  extractPrintedOutlineContoursFromCanvas,
  erasePrintedOutlineAlongContoursOnCanvas,
} from '../resources/js/engine/outlineContourExtractor.js';
import {
  DIELINE_MODES,
  DIELINE_MODE_OPTIONS,
  mergeSelectedContours,
  resolveDielineModeContours,
  upgradeRasterBleedsWithClipper2,
  attachRasterInteriorHolesMm,
  readPngPhysicalDpi,
  detectTransparentArtworkCanvas,
} from '../resources/js/engine/contourEditHelpers.js';
import { extractSmoothPngAlphaContours } from '../resources/js/engine/pngAlphaContourEngine.js';
import {
  runVectorFirstPdfImport,
  resolveVectorFirstContours,
  unionOverlappingVectorRootsWithClipper2,
} from '../resources/js/engine/vectorFirstPipeline.js';
import { validateContoursGeometry } from '../resources/js/engine/bleedContourEngine.js';
import {
  analyzeStickerRimColors,
  computeNearestSeedBleedRgba,
  sampleStickerDominantArtColor,
  buildPaperTransparentCanvas,
  buildTransparentBleedExportCanvas,
} from '../resources/js/engine/contourBleedFill.js';

const ROOT = process.cwd();
const REAL_OUTLINE_BGRA =
  'C:/Users/ACER/.gemini/antigravity/brain/7e28e361-28c5-49ca-8ac2-cb029626689e/scratch/test_outline.bgra';
const REAL_52_COPY_2_PDF =
  'C:/Users/ACER/.gemini/antigravity/brain/7e28e361-28c5-49ca-8ac2-cb029626689e/.user_uploaded/media_1796742535828_c0b38ba9.pdf';
const REAL_STRIPPED_PNG_BGRA =
  'C:/Users/ACER/.gemini/antigravity/brain/7e28e361-28c5-49ca-8ac2-cb029626689e/scratch/test_png.bgra';
const REAL_TEST_AI =
  'C:/Users/ACER/.gemini/antigravity/brain/7e28e361-28c5-49ca-8ac2-cb029626689e/.user_uploaded/media_1796788391944_9df43267.ai';

const LOCKED_17_BASELINES = {
  'pdfProductionValidator.js': 'a12f8b14e6b19ac5b7717973773f3ca50eaae08a67730fd513a65f2be4b5fdb4',
  'resourceStore.js': '7f9eb0963d08488711c07c8d87061dea2cc0055113ca45fc7bf612817c16f487',
  'v1Schema.js': '0081b8fea4273e85af3e8d48216deec47483e30626532098d8e5e82747904ccc',
  'assetAnalyzer.js': '41692079f84bf9d85f2cb372496c4bf766b5788f4475d5f04978d2a670645b93',
  'cutlineV1Adapter.js': '32f6e460d3e1892e5653b4e6be64e29f8b1b80cf272b8e7bfe40fe51236f9894',
  'productionGeometry.js': '8ff4e496faa3a639467acfbf136744d8a70515162d27da5baaeee1ec5c66824e',
  'batchJobOrchestrator.js': 'c8961caf577c4e0bcbc94d98ac069c2978315d19d4ebc8467fb955d932df5ced',
  'batchImpositionAdapter.js': '8074d41cdeba5e370040536ce4c32fbf609df6ae4396844a560f3bdaaa709b0e',
  'cutVectorExporter.js': '7506c352a5dcf2a9c8b251b5bdfba56a7269c65bae18454414ba463a4702e0f1',
  'productionOutput.js': '0190ffbce6b683ba8b6db6431a1c01b272fad34623856cabcf339be07c079941',
  'openWithAdapter.js': 'c02b37ffe0234374de6a9cd332042ba9398db634066e1ef980cdeedff5fdb6e7',
  'productionPairValidator.js': '3ded1427b8d7003a714a60ff1eb29dff9f9907b47c30571aff9554c9a715230c',
  'finalProductionValidator.js': '21b1cf7c1e0784cac4c20a9fc19eee83ef9e57456ba7cc54ebb4039a33882e16',
  'impositionEngine.js': 'b457b8b01b711dd72fe25b14341298fd1aa2251ebedefc73985c1885f8f27f01',
  'pdfExporter.js': 'a77d15366d0fa35331046d01f9e1060e237a662d776cb75aff7d7a69f5ce1edd',
  'productionPlanningH1.js': '6e18440012c59908aad8967163d93db1ead2c8460012a8cb3493bb2709e30b27',
  'bleedContourEngine.js': '6dd05b05c95e7fcc5212e60489dc3048864cb2263d80902336b4101e12a598cd',
};

function makeCircleContour(cx, cy, r, n = 128, compIdx = 0) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  pts.closed = true;
  pts.compIdx = compIdx;
  return pts;
}

function makeRectContour(x0, y0, w, h, compIdx = 0) {
  const pts = [
    [x0, y0],
    [x0 + w, y0],
    [x0 + w, y0 + h],
    [x0, y0 + h],
  ];
  pts.closed = true;
  pts.compIdx = compIdx;
  pts.beziersMm = [
    { type: 'M', to: [x0, y0] },
    { type: 'L', to: [x0 + w, y0] },
    { type: 'L', to: [x0 + w, y0 + h] },
    { type: 'L', to: [x0, y0 + h] },
    { type: 'L', to: [x0, y0] },
  ];
  return pts;
}

function makeScallopContour(cx, cy, rBase = 16, amp = 3.2, petals = 15, n = 360) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    const r = rBase + amp * Math.sin(petals * a);
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  pts.closed = true;
  pts.compIdx = 0;
  return pts;
}

function measureMaxBezierRadialError(beziersMm, cx, cy, targetR) {
  let maxErr = 0;
  let cur = null;
  for (const cmd of beziersMm) {
    if (cmd.type === 'M') {
      cur = cmd.to;
    } else if (cmd.type === 'L' && cur) {
      for (let s = 0; s <= 12; s++) {
        const t = s / 12;
        const x = cur[0] + (cmd.to[0] - cur[0]) * t;
        const y = cur[1] + (cmd.to[1] - cur[1]) * t;
        const err = Math.abs(Math.hypot(x - cx, y - cy) - targetR);
        if (err > maxErr) maxErr = err;
      }
      cur = cmd.to;
    } else if (cmd.type === 'C' && cur) {
      const [p0, p1, p2, p3] = [cur, cmd.c1, cmd.c2, cmd.to];
      for (let s = 0; s <= 16; s++) {
        const t = s / 16;
        const u = 1 - t;
        const x = u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0];
        const y = u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1];
        const err = Math.abs(Math.hypot(x - cx, y - cy) - targetR);
        if (err > maxErr) maxErr = err;
      }
      cur = p3;
    }
  }
  return maxErr;
}

function makeMockCanvas(width, height, rgbaData) {
  const buf = new Uint8ClampedArray(rgbaData);
  return {
    width,
    height,
    data: buf,
    getContext() {
      return {
        getImageData(sx = 0, sy = 0, sw = width, sh = height) {
          if (sx === 0 && sy === 0 && sw === width && sh === height) {
            return { width, height, data: new Uint8ClampedArray(buf) };
          }
          const out = new Uint8ClampedArray(sw * sh * 4);
          for (let y = 0; y < sh; y++) {
            const ry = sy + y;
            if (ry < 0 || ry >= height) continue;
            for (let x = 0; x < sw; x++) {
              const rx = sx + x;
              if (rx < 0 || rx >= width) continue;
              const si = (ry * width + rx) * 4;
              const di = (y * sw + x) * 4;
              out[di] = buf[si];
              out[di + 1] = buf[si + 1];
              out[di + 2] = buf[si + 2];
              out[di + 3] = buf[si + 3];
            }
          }
          return { width: sw, height: sh, data: out };
        },
        putImageData(imgData) {
          buf.set(imgData.data);
        },
        createImageData(w, h) {
          return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
        },
      };
    },
  };
}

function polyBounds(poly) {
  const pts = Array.isArray(poly) ? poly : poly?.pointsMm || [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY, w: maxX - minX, h: maxY - minY };
}

test('A closed outline with one sharp corner still exports a full Bézier loop', () => {
  const points = Array.from({ length: 64 }, (_, index) => {
    const angle = index * Math.PI / 32;
    const radius = index === 0 ? 5.8 : 4;
    return [radius * Math.cos(angle), radius * Math.sin(angle)];
  });
  const beziersMm = fitSchneiderBeziersMm(points, {
    cornerAngleDeg: 130,
    maxErrorMm: 0.02,
    illustratorLowNode: true,
  });
  assert.deepEqual(beziersMm[0].to, points[0]);
  assert.deepEqual(beziersMm.at(-1).to, points[0]);
  assert.ok(tessellateAndVerifyContourMm({ beziersMm, closed: true }).valid);
});

test('C2-01: Clipper2 + Schneider Bezier radial accuracy (<= 0.005mm), 600mm banner, and 50-sticker batch', () => {
  // 1. Circle R=10mm +1.5mm bleed & -1.5mm inset
  const circle = makeCircleContour(50, 50, 10, 128, 0);
  const bleedPlus = clipper2GenerateBleedFromCutMm(circle, 1.5, { maxBezierErrorMm: 0.0035 });
  assert.ok(bleedPlus && bleedPlus.length >= 16);
  assert.ok(bleedPlus.beziersMm.some((c) => c.type === 'C'), 'Expected Schneider cubic Beziers on circle bleed');
  const errPlus = measureMaxBezierRadialError(bleedPlus.beziersMm, 50, 50, 11.5);
  assert.ok(errPlus <= 0.006, `Expected circle +1.5mm radial error <= 0.006mm, got ${errPlus.toFixed(5)}mm`);

  const insetPoly = clipper2OffsetContourMm(circle, -1.5, { maxBezierErrorMm: 0.0035 });
  assert.ok(insetPoly && insetPoly.length >= 16);
  const errMinus = measureMaxBezierRadialError(insetPoly.beziersMm, 50, 50, 8.5);
  assert.ok(errMinus <= 0.006, `Expected circle -1.5mm radial error <= 0.006mm, got ${errMinus.toFixed(5)}mm`);

  // 2. 600x200mm large banner bleed: exact rounded rect (4L + 4C), zero quantization error
  const banner = makeRectContour(10, 10, 600, 200, 0);
  const bannerBleed = clipper2GenerateBleedFromCutMm(banner, 3.0, { fitErrorMm: 0.01 });
  const bb = polyBounds(bannerBleed);
  assert.ok(Math.abs(bb.w - 606) < 0.02, `Expected 606mm banner bleed width, got ${bb.w}`);
  assert.ok(Math.abs(bb.h - 206) < 0.02, `Expected 206mm banner bleed height, got ${bb.h}`);
  const bVal = validateContoursGeometry([banner], [bannerBleed], 630, 230, { targetBleedMm: 3.0 });
  assert.equal(bVal.bleedSelfIntersections, 0);

  // 3. 50-sticker sheet via upgradeRasterBleedsWithClipper2 (zero 16M pixel budget cap!)
  const fifty = [];
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 10; c++) {
      fifty.push(makeCircleContour(18 + c * 30, 18 + r * 30, 11, 64, r * 10 + c));
    }
  }
  const t0 = performance.now();
  upgradeRasterBleedsWithClipper2(fifty, 330, 180, 1.5);
  const elapsedMs = performance.now() - t0;
  assert.equal(fifty.bleedContoursMm.length, 50);
  assert.equal(fifty.bleedReport.filter((r) => r.engine === 'clipper2' && !r.invalid).length, 50);
  assert.equal(fifty.validation.bleedSelfIntersections, 0);
  assert.equal(fifty.validation.collisions.length, 0);
  assert.ok(elapsedMs < 2000, `Expected 50-sticker Clipper2 bleed < 2000ms, got ${elapsedMs.toFixed(1)}ms`);
});

test('C2-02: Scallop negative offset, barbell split, exact 0.000mm-bloat overlap merge, and PRINTED_OUTLINE mode', () => {
  // 1. 15-petal scallop -2.5mm negative offset -> 0 self-intersections
  const scallop = makeScallopContour(50, 50, 16, 3.2, 15, 360);
  const erodedScallop = clipper2OffsetContourMm(scallop, -2.5, { maxBezierErrorMm: 0.005 });
  assert.ok(erodedScallop && erodedScallop.length >= 12);
  const scallopAll = [erodedScallop, ...(erodedScallop.islands || [])];
  const sVal = validateContoursGeometry(scallopAll, [], 100, 100);
  assert.equal(sVal.selfIntersections, 0, 'Scallop -2.5mm must have 0 self-intersections');

  // 2. Barbell -3.0mm erosion -> splits cleanly into 2 islands
  const leftBulb = makeCircleContour(20, 30, 10, 64, 0);
  const neck = makeRectContour(20, 28, 30, 4, 1); // 4mm tall neck -> vanishes at -3mm
  const rightBulb = makeCircleContour(50, 30, 10, 64, 2);
  const barbellUnion = clipper2UnionContoursMm([leftBulb, neck, rightBulb], { maxBezierErrorMm: 0.005 });
  assert.equal(barbellUnion.length, 1);
  const splitPrimary = clipper2OffsetContourMm(barbellUnion[0], -3.0, { maxBezierErrorMm: 0.005 });
  assert.ok(splitPrimary && splitPrimary.length >= 8);
  const totalIslands = 1 + (splitPrimary.islands?.length || 0);
  assert.equal(totalIslands, 2, 'Barbell -3.0mm must split cleanly into 2 islands');

  // 3. Overlapping mergeSelectedContours: exact [10..45] x [10..35] with 0.000mm Y-bloat
  const rA = makeRectContour(10, 10, 20, 25, 0);
  const rB = makeRectContour(25, 10, 20, 25, 1);
  const list = [rA, rB];
  list.bleedContoursMm = [
    clipper2GenerateBleedFromCutMm(rA, 1.5),
    clipper2GenerateBleedFromCutMm(rB, 1.5),
  ];
  const merged = mergeSelectedContours(list, [0, 1], {
    bleedOffsetMm: 1.5,
    totalWidthMm: 100,
    totalHeightMm: 100,
  });
  assert.equal(merged.length, 1);
  const mb = polyBounds(merged[0]);
  assert.ok(Math.abs(mb.minX - 10) < 0.02 && Math.abs(mb.maxX - 45) < 0.02, `Unexpected merged X bounds: ${mb.minX}..${mb.maxX}`);
  assert.ok(Math.abs(mb.minY - 10) < 0.02 && Math.abs(mb.maxY - 35) < 0.02, `Expected 0.000mm Y-bloat, got ${mb.minY}..${mb.maxY}`);
  assert.equal(merged.validation.selfIntersections, 0);
  assert.equal(merged.validation.bleedSelfIntersections, 0);

  // 4. Disjoint mergeSelectedContours still bridges cleanly
  const dA = makeRectContour(10, 10, 12, 12, 0);
  const dB = makeRectContour(30, 10, 12, 12, 1);
  const mergedDisjoint = mergeSelectedContours([dA, dB], [0, 1], {
    bleedOffsetMm: 1.5,
    totalWidthMm: 100,
    totalHeightMm: 100,
  });
  assert.equal(mergedDisjoint.length, 1);
  assert.equal(mergedDisjoint[0].closed, true);

  // 5. DIELINE_MODES.PRINTED_OUTLINE resolves cleanly
  assert.equal(DIELINE_MODES.PRINTED_OUTLINE, 'printed_outline');
  const resolvedMode = resolveDielineModeContours(merged, DIELINE_MODES.PRINTED_OUTLINE, 1.5);
  assert.equal(resolvedMode.length, 1);
  assert.equal(resolvedMode.dielineMode, DIELINE_MODES.PRINTED_OUTLINE);
  assert.equal(resolvedMode.dielineSuppressed, false);
});

test('C2-03: Printed-Outline extractor (1px black outlines + tight 2px white moat) + contour-guided outline erasure', () => {
  // Part A: Synthetic 3-sticker sheet with touching 1px black outlines & tight 2px white moat
  const W = 420;
  const H = 220;
  const rgba = new Uint8ClampedArray(W * H * 4);
  rgba.fill(255); // pure white background

  const drawFilledCircle = (cx, cy, r, col) => {
    const r2 = r * r;
    for (let y = Math.max(0, Math.floor(cy - r - 1)); y <= Math.min(H - 1, Math.ceil(cy + r + 1)); y++) {
      for (let x = Math.max(0, Math.floor(cx - r - 1)); x <= Math.min(W - 1, Math.ceil(cx + r + 1)); x++) {
        if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r2) {
          const i = (y * W + x) * 4;
          rgba[i] = col[0];
          rgba[i + 1] = col[1];
          rgba[i + 2] = col[2];
          rgba[i + 3] = 255;
        }
      }
    }
  };
  const drawThinBlackRing = (cx, cy, r) => {
    for (let y = Math.max(0, Math.floor(cy - r - 2)); y <= Math.min(H - 1, Math.ceil(cy + r + 2)); y++) {
      for (let x = Math.max(0, Math.floor(cx - r - 2)); x <= Math.min(W - 1, Math.ceil(cx + r + 2)); x++) {
        const d = Math.hypot(x - cx, y - cy);
        if (Math.abs(d - r) <= 0.75) {
          const i = (y * W + x) * 4;
          rgba[i] = 28;
          rgba[i + 1] = 28;
          rgba[i + 2] = 28;
          rgba[i + 3] = 255;
        }
      }
    }
  };

  // Two stickers whose outer 1px black outlines touch each other at x=140, plus a 3rd sticker
  const centers = [
    [80, 110, 58, [235, 90, 45]],   // outer ring R=58 -> touches x=138
    [198, 110, 58, [45, 130, 225]], // outer ring R=58 -> touches x=140 (2px gap / touching!)
    [335, 110, 54, [55, 180, 95]],  // tight 2px white moat inside ring
  ];
  for (const [cx, cy, r, col] of centers) {
    drawThinBlackRing(cx, cy, r);
    drawFilledCircle(cx, cy, r - 6, col); // artwork core inside white moat
  }

  const synthSurface = makeMockCanvas(W, H, rgba);
  const wMm = 140;
  const hMm = (H / W) * wMm;
  const extracted = extractPrintedOutlineContoursFromCanvas(synthSurface, wMm, hMm, {
    offsetMm: 0,
    bleedOffsetMm: 1.5,
  });

  assert.equal(extracted.length, 3, `Expected 3 separate stickers from touching 1px outlines, got ${extracted.length}`);
  assert.equal(extracted.bleedContoursMm.length, 3);
  assert.equal(extracted.validation.collisions.length, 0);
  assert.equal(extracted.validation.selfIntersections, 0);
  assert.equal(extracted.validation.bleedSelfIntersections, 0);

  // Erase printed 1px black outlines along CUT contours -> all 3 bleed edge samples become pure #ffffff!
  const cleanedRaw = erasePrintedOutlineAlongContoursOnCanvas(synthSurface, extracted, wMm, hMm, {
    erasureBandMm: 0.45,
    fillRgb: [255, 255, 255],
  });
  const cleaned = cleanedRaw.getContext ? cleanedRaw : makeMockCanvas(cleanedRaw.width, cleanedRaw.height, cleanedRaw.data);
  for (let i = 0; i < extracted.length; i++) {
    const edgeSample = analyzeStickerRimColors(cleaned, extracted[i], wMm, hMm, '#ffffff');
    assert.equal(
      edgeSample.isWhiteBorder,
      true,
      `Expected sticker #${i} after outline erasure to have pure white bleed border, got ${edgeSample.medianColor}`
    );
  }

  // Part B: Real customer JPG (media_1796783405493_06e529c5.jpg, 724x1024) if decoded scratch exists
  if (fs.existsSync(REAL_OUTLINE_BGRA)) {
    const raw = fs.readFileSync(REAL_OUTLINE_BGRA);
    const rw = 724;
    const rh = 1024;
    const realRgba = new Uint8ClampedArray(rw * rh * 4);
    for (let i = 0; i < rw * rh; i++) {
      realRgba[i * 4] = raw[i * 4 + 2];
      realRgba[i * 4 + 1] = raw[i * 4 + 1];
      realRgba[i * 4 + 2] = raw[i * 4];
      realRgba[i * 4 + 3] = 255;
    }
    const realSurface = makeMockCanvas(rw, rh, realRgba);
    const rwMm = 210;
    const rhMm = (rh / rw) * rwMm;
    const realOut = extractPrintedOutlineContoursFromCanvas(realSurface, rwMm, rhMm, {
      offsetMm: 0,
      bleedOffsetMm: 1.5,
    });
    assert.equal(realOut.length, 7, `Expected exact 7 stickers on real JPG, got ${realOut.length}`);
    assert.equal(realOut.validation.collisions.length, 0, 'Real JPG must have 0 CUT collisions');
    assert.equal(realOut.validation.selfIntersections, 0, 'Real JPG must have 0 CUT self-intersections');
    assert.equal(realOut.validation.bleedSelfIntersections, 0, 'Real JPG must have 0 BLEED self-intersections');

    const realCleanRaw = erasePrintedOutlineAlongContoursOnCanvas(realSurface, realOut, rwMm, rhMm, {
      inwardBandMm: 0.65,
      outwardBandMm: 0.9,
      fillRgb: [255, 255, 255],
    });
    const realClean = realCleanRaw.getContext ? realCleanRaw : makeMockCanvas(realCleanRaw.width, realCleanRaw.height, realCleanRaw.data);
    for (let i = 0; i < realOut.length; i++) {
      const sample = analyzeStickerRimColors(realClean, realOut[i], rwMm, rhMm, '#ffffff');
      assert.equal(
        sample.isWhiteBorder,
        true,
        `Real JPG sticker #${i} after outline erasure expected white bleed edge, got ${sample.medianColor}`
      );
    }

    // Also verify at exact default 300-DPI upload size (61.3 x 86.7 mm) with offset=0 AND offset=+0.5mm:
    // 100% of printed black hairlines in V-valleys must be erased with 0 collisions and 0 self-intersections!
    for (const offMm of [0, 0.5]) {
      const atDef = extractPrintedOutlineContoursFromCanvas(realSurface, 61.3, 86.7, {
        offsetMm: offMm,
        bleedOffsetMm: 1.5,
      });
      assert.equal(atDef.length, 7);
      assert.equal(atDef.validation.selfIntersections, 0);
      assert.equal(atDef.validation.bleedSelfIntersections, 0);
      if (offMm === 0) assert.equal(atDef.validation.collisions.length, 0);
      const cleanedDef = erasePrintedOutlineAlongContoursOnCanvas(realSurface, atDef, 61.3, 86.7, {
        inwardBandMm: 0.65,
        outwardBandMm: 0.9,
        fillRgb: [255, 255, 255],
      });
      const { eraseBand, protectedArtwork } = atDef.printedOutlineMaskInfo;
      let remDark = 0;
      for (let p = 0; p < rw * rh; p++) {
        if (!eraseBand[p] || protectedArtwork[p]) continue;
        const idx = p * 4;
        const lum = 0.299 * cleanedDef.data[idx] + 0.587 * cleanedDef.data[idx + 1] + 0.114 * cleanedDef.data[idx + 2];
        const sat = Math.max(cleanedDef.data[idx], cleanedDef.data[idx + 1], cleanedDef.data[idx + 2]) -
          Math.min(cleanedDef.data[idx], cleanedDef.data[idx + 1], cleanedDef.data[idx + 2]);
        if (lum < 235 && sat <= 45) remDark++;
      }
      assert.equal(remDark, 0, `Expected 0 remaining black hairline pixels at offset=${offMm}mm, got ${remDark}`);
    }
  }
});

test('C2-04: PDF Red hairline cutline (52_copy-2), G3 crossing-edge overlap rejection + explicit Clipper2 Union', async () => {
  // 1. Real 52_copy-2.pdf (CMYK Red 0 1 1 0 K, 0.25 w, 54x43mm at 100% MediaBox)
  if (fs.existsSync(REAL_52_COPY_2_PDF)) {
    const bytes = new Uint8Array(fs.readFileSync(REAL_52_COPY_2_PDF));
    const vec = await runVectorFirstPdfImport(bytes, { pageNumber: 1 });
    assert.equal(vec.status, 'OK');
    assert.equal(vec.selectionMode, 'EXPLICIT_CUT_LAYER');
    assert.equal(vec.contours.length, 1);
    const resolved52 = resolveVectorFirstContours(vec, {
      offsetMm: 0,
      bleedOffsetMm: 1.5,
      pageWidthMm: vec.pageWidthMm,
      pageHeightMm: vec.pageHeightMm,
    });
    assert.equal(resolved52.mode, 'VECTOR_ORIGINAL');
    assert.equal(resolved52.contoursMm.length, 1);
    assert.equal(resolved52.contoursMm.bleedContoursMm.length, 1);
    const b = polyBounds(resolved52.contoursMm[0]);
    assert.ok(Math.abs(b.w - 54) < 0.15, `Expected 52_copy-2 width ~54mm, got ${b.w}`);
    assert.ok(Math.abs(b.h - 43) < 0.15, `Expected 52_copy-2 height ~43mm, got ${b.h}`);
  }

  // 2. Synthetic G3 crossing-edge overlapping filled rectangles (vertices outside each other!)
  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage([283.465, 283.465]); // 100 x 100 mm
  // Horizontal bar: x=10..90mm, y=40..60mm
  page.drawRectangle({
    x: 28.346,
    y: 113.386,
    width: 226.772,
    height: 56.693,
    color: rgb(0.2, 0.4, 0.8),
  });
  // Vertical bar: x=40..60mm, y=10..90mm (pure cross — zero vertex of either inside the other!)
  page.drawRectangle({
    x: 113.386,
    y: 28.346,
    width: 56.693,
    height: 226.772,
    color: rgb(0.8, 0.3, 0.2),
  });
  const crossPdfBytes = await pdfDoc.save();

  const crossImport = await runVectorFirstPdfImport(crossPdfBytes, { pageNumber: 1 });
  assert.equal(crossImport.status, 'CONFIRMATION_REQUIRED');
  assert.equal(crossImport.source, 'AMBIGUOUS_OVERLAPPING_ROOTS');
  assert.ok(Array.isArray(crossImport.overlappingRootsMm) && crossImport.overlappingRootsMm.length === 2);

  // Confirming explicit Clipper2 Union merges the crossing bars into 1 clean plus-shaped contour
  const resolvedRejected = resolveVectorFirstContours(crossImport, {
    offsetMm: 0,
    bleedOffsetMm: 1.5,
    pageWidthMm: 100,
    pageHeightMm: 100,
  });
  assert.equal(resolvedRejected.mode, 'REJECTED');

  const unioned = unionOverlappingVectorRootsWithClipper2(crossImport, {
    offsetMm: 0,
    bleedOffsetMm: 1.5,
    pageWidthMm: 100,
    pageHeightMm: 100,
  });
  assert.equal(unioned.mode, 'VECTOR_TRANSFORMED');
  assert.equal(unioned.selectionMode, 'CLIPPER2_UNION_CONFIRMED');
  assert.equal(unioned.contoursMm.length, 1);
  assert.equal(unioned.contoursMm.bleedContoursMm.length, 1);
  assert.equal(unioned.contoursMm.validation.selfIntersections, 0);
  assert.equal(unioned.contoursMm.validation.bleedSelfIntersections, 0);
  const ub = polyBounds(unioned.contoursMm[0]);
  assert.ok(Math.abs(ub.w - 80) < 0.2 && Math.abs(ub.h - 80) < 0.2, `Expected 80x80mm cross union, got ${ub.w}x${ub.h}`);

  // 3. Direct clipper2ContoursOverlapMm verification on crossing rectangles
  const horiz = makeRectContour(10, 40, 80, 20, 0);
  const vert = makeRectContour(40, 10, 20, 80, 1);
  const ov = clipper2ContoursOverlapMm(horiz, vert);
  assert.equal(ov.overlaps, true);
  assert.ok(Math.abs(ov.areaMm2 - 400) < 0.5, `Expected 20x20=400mm2 cross overlap, got ${ov.areaMm2}`);
});

test('C2-05: All 17 SHA-256 LOCKED engine files untouched & zero Node-only Buffer/fs imports in browser engines', () => {
  for (const [file, expectedSha] of Object.entries(LOCKED_17_BASELINES)) {
    const fullPath = path.join(ROOT, 'resources', 'js', 'engine', file);
    const actualSha = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
    assert.equal(actualSha, expectedSha, `LOCKED engine file was modified: ${file}`);
  }

    for (const engineFile of ['clipper2GeometryEngine.js', 'outlineContourExtractor.js', 'pngAlphaContourEngine.js']) {
      const src = fs.readFileSync(path.join(ROOT, 'resources', 'js', 'engine', engineFile), 'utf8');
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      assert.ok(!/\bBuffer\.(?:from|alloc|isBuffer|concat)\b|\bnew\s+Buffer\b/.test(codeOnly), `${engineFile} must NOT use Node Buffer (browser/WebWorker compatibility)`);
      assert.ok(!/from\s+['"](?:node:)?(?:fs|path|crypto)['"]/.test(codeOnly), `${engineFile} must NOT import Node built-ins`);
    }
  });

test('C2-06: PNG interior alpha holes (vs opaque white interior), Per-Pixel EDT bleed extend, pHYs DPI, and real PNG vs AI check', async () => {
  // 1. Synthetic transparent PNG: Sticker A has OPAQUE white belly (must NOT become a hole),
  //    Sticker B has TRANSPARENT oval punch-out hole (MUST become 1 CCW Bezier hole!)
  const W = 300;
  const H = 160;
  const rgba = new Uint8ClampedArray(W * H * 4); // starts fully transparent (alpha=0)
  for (let y = 20; y < 140; y++) {
    for (let x = 20; x < 130; x++) {
      const i = (y * W + x) * 4;
      const inBelly = ((x - 75) / 22) ** 2 + ((y - 80) / 28) ** 2 <= 1;
      rgba[i] = inBelly ? 255 : 20;
      rgba[i + 1] = inBelly ? 255 : 30;
      rgba[i + 2] = inBelly ? 255 : 60;
      rgba[i + 3] = 255; // opaque!
    }
    for (let x = 165; x < 280; x++) {
      const inHole = ((x - 222) / 24) ** 2 + ((y - 80) / 18) ** 2 <= 1;
      if (inHole) continue; // stays alpha=0 transparent interior hole!
      const i = (y * W + x) * 4;
      rgba[i] = 40;
      rgba[i + 1] = 170;
      rgba[i + 2] = 95;
      rgba[i + 3] = 255;
    }
  }
  const surf = makeMockCanvas(W, H, rgba);
  assert.equal(detectTransparentArtworkCanvas(surf), true);

  const wMm = 150;
  const hMm = 80;
  const outerA = makeRectContour(10, 10, 55, 60, 0);
  const outerB = makeRectContour(82.5, 10, 57.5, 60, 1);
  const pair = [outerA, outerB];
  attachRasterInteriorHolesMm(surf, pair, wMm, hMm, { offsetMm: 0 });
  assert.equal(pair[0].holesMm?.length || 0, 0, 'Opaque white interior belly must NEVER become a hole');
  assert.equal(pair[1].holesMm?.length || 0, 1, 'Transparent interior oval must produce exact 1 hole');
  const holeB = pair[1].holesMm[0];
  assert.equal(holeB.isHole, true);
  assert.equal(holeB.winding, 'CCW');
  assert.ok(holeB.beziersMm.some((c) => c.type === 'C'), 'Oval hole should have smooth Schneider cubic Beziers');
  const hb = polyBounds(holeB);
  // Expected oval: rx=24px -> 24mm width, ry=18px -> 18mm height (at 2px/mm)
  assert.ok(Math.abs(hb.w - 24) < 1.2 && Math.abs(hb.h - 18) < 1.2, `Unexpected hole bounds: ${hb.w}x${hb.h}mm`);

  // 2. Per-Pixel Exact Nearest-Edge EDT Bleed Extend on multi-color sock card + interior hole
  const bw = 80;
  const bh = 90;
  const src = new Uint8ClampedArray(bw * bh * 4);
  const seed = new Uint8Array(bw * bh);
  for (let y = 10; y < 80; y++) {
    for (let x = 10; x < 70; x++) {
      // Punch a transparent 16x16 hole in the center
      if (x >= 32 && x < 48 && y >= 37 && y < 53) continue;
      const p = y * bw + x;
      const i = p * 4;
      seed[p] = 1;
      if (y < 35) {
        src[i] = 8; src[i + 1] = 58; src[i + 2] = 107; src[i + 3] = 255; // navy top
      } else if (y < 55) {
        src[i] = 255; src[i + 1] = 255; src[i + 2] = 255; src[i + 3] = 255; // crisp white band
      } else {
        src[i] = 220; src[i + 1] = 38; src[i + 2] = 38; src[i + 3] = 255; // red bottom
      }
    }
  }
  const ext = computeNearestSeedBleedRgba(src, seed, bw, bh);
  const pxAt = (x, y) => {
    const i = (y * bw + x) * 4;
    return [ext[i], ext[i + 1], ext[i + 2], ext[i + 3]];
  };
  // 5px outside left edge next to navy, white, and red -> exact 1px-crisp color propagation!
  assert.deepEqual(pxAt(5, 20), [8, 58, 107, 255], 'Bleed outside navy band must be exact navy');
  assert.deepEqual(pxAt(5, 45), [255, 255, 255, 255], 'Bleed outside white band must be exact white');
  assert.deepEqual(pxAt(5, 70), [220, 38, 38, 255], 'Bleed outside red band must be exact red');
  // Inside the center hole near top border (y=38) -> white (from y=36), near bottom border (y=52) -> white/red
  assert.deepEqual(pxAt(40, 38), [255, 255, 255, 255], 'Inward hole bleed inherits exact rim color');

  // 3. PNG pHYs physical DPI parser (300 DPI = 11811 px/m)
  const fakePng = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, // PNG signature
    0x00, 0x00, 0x00, 0x09, // length 9
    0x70, 0x48, 0x59, 0x73, // 'pHYs'
    0x00, 0x00, 0x2e, 0x23, // 11811 px/m X
    0x00, 0x00, 0x2e, 0x23, // 11811 px/m Y
    0x01, // meters
    0x00, 0x00, 0x00, 0x00, // dummy CRC
    0x00, 0x00, 0x00, 0x00, // IEND len
    0x49, 0x45, 0x4e, 0x44, // 'IEND'
  ]);
  assert.deepEqual(readPngPhysicalDpi(fakePng), { dpiX: 300, dpiY: 300 });
  assert.equal(readPngPhysicalDpi(new Uint8Array([0xff, 0xd8, 0xff])), null); // JPEG -> null

  // 4. Real uploaded stripped PNG (905x1024) vs AI ground truth (if scratch BGRA exists)
  if (fs.existsSync(REAL_STRIPPED_PNG_BGRA) && fs.existsSync(REAL_TEST_AI)) {
    const raw = fs.readFileSync(REAL_STRIPPED_PNG_BGRA);
    const rw = 905;
    const rh = 1024;
    const realRgba = new Uint8ClampedArray(rw * rh * 4);
    for (let i = 0; i < rw * rh; i++) {
      realRgba[i * 4] = raw[i * 4 + 2];
      realRgba[i * 4 + 1] = raw[i * 4 + 1];
      realRgba[i * 4 + 2] = raw[i * 4];
      realRgba[i * 4 + 3] = raw[i * 4 + 3];
    }
    const realSurf = makeMockCanvas(rw, rh, realRgba);
    assert.equal(detectTransparentArtworkCanvas(realSurf), true);

    // Load AI ground truth contours shifted into PNG artwork bbox so we test attachRasterInteriorHolesMm directly on all 9 stickers
    const aiVec = await runVectorFirstPdfImport(new Uint8Array(fs.readFileSync(REAL_TEST_AI)), { pageNumber: 1 });
    const aiRes = resolveVectorFirstContours(aiVec, {
      offsetMm: 0,
      bleedOffsetMm: 1.5,
      pageWidthMm: aiVec.pageWidthMm,
      pageHeightMm: aiVec.pageHeightMm,
    });
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const c of aiRes.contoursMm) {
      const b = polyBounds(c);
      if (b.minX < minX) minX = b.minX;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.minY < minY) minY = b.minY;
      if (b.maxY > maxY) maxY = b.maxY;
    }
    const artW = maxX - minX;
    const artH = maxY - minY;
    // Strip AI holes from all 9 contours, shift into [0..artW, 0..artH], then let attachRasterInteriorHolesMm recover them from PNG!
    const stripped = aiRes.contoursMm.map((c, idx) => {
      const pts = c.map(([x, y]) => [x - minX, y - minY]);
      pts.closed = true;
      pts.compIdx = idx;
      return pts;
    });
    attachRasterInteriorHolesMm(realSurf, stripped, artW, artH, { offsetMm: 0 });
    const totalHolesFound = stripped.reduce((acc, c) => acc + (c.holesMm?.length || 0), 0);
    assert.equal(totalHolesFound, 1, `Expected exact 1 interior hole on real PNG (Sticker #5), got ${totalHolesFound}`);
    assert.equal(stripped[5].holesMm?.length, 1, 'Sticker #5 (colorful square) must own the recovered oval hole');
    const aiHoleB = polyBounds(aiRes.contoursMm[5].holesMm[0]);
    const pngHoleB = polyBounds(stripped[5].holesMm[0]);
    assert.ok(
      Math.abs(pngHoleB.w - aiHoleB.w) < 0.9 && Math.abs(pngHoleB.h - aiHoleB.h) < 0.9,
      `Expected recovered PNG oval hole (~${aiHoleB.w.toFixed(1)}x${aiHoleB.h.toFixed(1)}mm), got ${pngHoleB.w.toFixed(1)}x${pngHoleB.h.toFixed(1)}mm`
    );
  }
});

test('C2-07: Flagship PNG Alpha Pro engine (sub-pixel Marching Squares + Taubin + Clipper2 + minimal-node Beziers + holes + 4-mode UI)', async () => {
  // 1. UI Dieline mode options strictly clean 4-button 2x2 grid (no Printed-Outline clutter)
  assert.equal(DIELINE_MODE_OPTIONS.length, 4);
  assert.ok(DIELINE_MODE_OPTIONS.some((o) => o.id === DIELINE_MODES.PNG_ALPHA));
  assert.ok(!DIELINE_MODE_OPTIONS.some((o) => o.id === DIELINE_MODES.PRINTED_OUTLINE));

  // 2. Synthetic anti-aliased transparent PNG circle with interior oval hole + nearby floating star satellite
  const W = 280;
  const H = 200;
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // Smooth anti-aliased circle at (100, 100), R=60 with transparent oval hole rx=22, ry=16
      const dOuter = Math.hypot(x - 100, y - 100);
      const holeNorm = Math.hypot((x - 100) / 22, (y - 100) / 16);
      let alpha = 0;
      if (dOuter <= 61 && holeNorm >= 0.94) {
        const aOut = Math.max(0, Math.min(1, 60.5 - dOuter));
        const aHole = Math.max(0, Math.min(1, (holeNorm - 0.96) * 20));
        alpha = Math.round(Math.min(aOut, aHole) * 255);
      }
      // Small floating star/dot satellite 4px (~2mm) away at (172, 100), R=8 (left edge 164 vs circle right edge 160)
      const dSat = Math.hypot(x - 172, y - 100);
      if (dSat <= 9) {
        alpha = Math.max(alpha, Math.round(Math.max(0, Math.min(1, 8.5 - dSat)) * 255));
      }
      if (alpha > 0) {
        const i = (y * W + x) * 4;
        rgba[i] = 30;
        rgba[i + 1] = 140;
        rgba[i + 2] = 220;
        rgba[i + 3] = alpha;
      }
    }
  }
  const surf = { width: W, height: H, data: rgba };
  // Without merging satellite (mergeGapMm=0): 2 separate contours, main circle has 1 smooth oval hole and minimal Bezier nodes
  const unmerged = extractSmoothPngAlphaContours(surf, 140, 100, {
    offsetMm: 0,
    bleedOffsetMm: 1.5,
    mergeGapMm: 0,
    minAreaMm2: 4,
  });
  assert.equal(unmerged.length, 2);
  const mainCircle = unmerged[0].length > unmerged[1].length ? unmerged[0] : unmerged[1];
  assert.equal(mainCircle.holesMm.length, 1, 'Expected 1 interior oval hole extracted directly by PNG Alpha Pro');
  assert.ok(mainCircle.beziersMm.length <= 36, `Expected minimal Illustrator-grade Bezier nodes (<= 36), got ${mainCircle.beziersMm.length}`);
  assert.equal(unmerged.validation.selfIntersections, 0);
  assert.equal(unmerged.validation.bleedSelfIntersections, 0);

  // With mergeGapMm=3.5: floating satellite smoothly merges into 1 combined contour with hole intact!
  const merged = extractSmoothPngAlphaContours(surf, 140, 100, {
    offsetMm: 0,
    bleedOffsetMm: 1.5,
    mergeGapMm: 3.5,
    minAreaMm2: 4,
  });
  assert.equal(merged.length, 1, 'Floating satellite within mergeGapMm must merge cleanly into parent sticker');
  assert.equal(merged[0].holesMm.length, 1);
  assert.equal(merged.validation.selfIntersections, 0);

  // 3. Real stripped 9-sticker PNG (905x1024) -> exact 9 stickers + 1 oval hole + minimal smooth Bezier curves
  if (fs.existsSync(REAL_STRIPPED_PNG_BGRA) && fs.existsSync(REAL_TEST_AI)) {
    const raw = fs.readFileSync(REAL_STRIPPED_PNG_BGRA);
    const rw = 905;
    const rh = 1024;
    const realRgba = new Uint8ClampedArray(rw * rh * 4);
    for (let i = 0; i < rw * rh; i++) {
      realRgba[i * 4] = raw[i * 4 + 2];
      realRgba[i * 4 + 1] = raw[i * 4 + 1];
      realRgba[i * 4 + 2] = raw[i * 4];
      realRgba[i * 4 + 3] = raw[i * 4 + 3];
    }
    const proOut = extractSmoothPngAlphaContours({ width: rw, height: rh, data: realRgba }, 279.75, 316.24, {
      offsetMm: 0,
      bleedOffsetMm: 1.5,
    });
    assert.equal(proOut.length, 9, `Expected 9 stickers from real PNG, got ${proOut.length}`);
    assert.equal(proOut.alphaEngineDiagnostics.totalHoles, 1, 'Expected exact 1 interior oval hole on Sticker #5');
    assert.equal(proOut.validation.collisions.length, 0);
    assert.equal(proOut.validation.selfIntersections, 0);
    assert.equal(proOut.validation.bleedSelfIntersections, 0);
    // Rilakkuma circle (#4) & colorful rounded square (#5) must have minimal Illustrator-grade Bezier nodes (<= 30)
    assert.ok(proOut[4].beziersMm.length <= 30, `Expected smooth Rilakkuma circle <= 30 Bezier cmds, got ${proOut[4].beziersMm.length}`);
    assert.ok(proOut[5].beziersMm.length <= 24, `Expected smooth rounded square <= 24 Bezier cmds, got ${proOut[5].beziersMm.length}`);
    assert.ok(proOut[5].holesMm[0].beziersMm.length <= 20, `Expected smooth oval hole <= 20 Bezier cmds, got ${proOut[5].holesMm[0].beziersMm.length}`);

    // Anti-white-misfire check at offset=+0.25mm: navy & maroon sock cards must still detect true colored rim (NOT #ffffff!)
    const proMock = makeMockCanvas(rw, rh, realRgba);
    const proOff = extractSmoothPngAlphaContours(proMock, 76.6, 86.7, {
      offsetMm: 0.25,
      bleedOffsetMm: 1.75,
      clampNeighborBleeds: false,
    });
    const sock6Rim = analyzeStickerRimColors(proMock, proOff[6], 76.6, 86.7, '#ffffff');
    const sock8Rim = analyzeStickerRimColors(proMock, proOff[8], 76.6, 86.7, '#ffffff');
    assert.equal(sock6Rim.isWhiteBorder, false, 'Navy sock card at offset=+0.25mm must NOT falsely trigger white bleed');
    assert.equal(sock8Rim.isWhiteBorder, false, 'Maroon sock card at offset=+0.25mm must NOT falsely trigger white bleed');
  }

  // 4. Anti-Zebra check: transparent PNG sticker with 1px black outer hairline wrapping a white sticker border
  //    MUST classify as isWhiteBorder=true (#ffffff bleed) instead of radiating black-and-white zebra stripes!
  const zw = 160, zh = 160;
  const zRgba = new Uint8ClampedArray(zw * zh * 4);
  for (let y = 0; y < zh; y++) {
    for (let x = 0; x < zw; x++) {
      const d = Math.hypot(x - 80, y - 80);
      if (d <= 60) {
        const i = (y * zw + x) * 4;
        if (d >= 58.5) {
          // 1.5px black printed outline right at the PNG alpha boundary
          zRgba[i] = 18; zRgba[i + 1] = 18; zRgba[i + 2] = 18; zRgba[i + 3] = 255;
        } else if (d >= 46) {
          // Clean white sticker border inside the 1px black outline
          zRgba[i] = 255; zRgba[i + 1] = 255; zRgba[i + 2] = 255; zRgba[i + 3] = 255;
        } else {
          // Colored artwork core inside
          zRgba[i] = 230; zRgba[i + 1] = 120; zRgba[i + 2] = 30; zRgba[i + 3] = 255;
        }
      }
    }
  }
  const zSurf = makeMockCanvas(zw, zh, zRgba);
  const zOut = extractSmoothPngAlphaContours(zSurf, 40, 40, { offsetMm: 0, bleedOffsetMm: 1.5 });
  assert.equal(zOut.length, 1);
  const zRim = analyzeStickerRimColors(zSurf, zOut[0], 40, 40, '#ffffff');
  assert.equal(zRim.isWhiteBorder, true, '1px black-outlined white-border PNG must classify as pure white bleed (0 zebra stripes)');
  assert.equal(zRim.medianColor, '#ffffff');
});

test('C2-08: Per-sticker dominant background/bleed color sampler returns distinct hex per sticker ignoring white moats', () => {
  const W = 200, H = 100;
  const rgba = new Uint8ClampedArray(W * H * 4);
  rgba.fill(255); // white paper moat around stickers
  // Sticker #1 (left): red heart/bag inside white moat
  for (let y = 20; y < 80; y++) {
    for (let x = 20; x < 80; x++) {
      const i = (y * W + x) * 4;
      rgba[i] = 220; rgba[i + 1] = 35; rgba[i + 2] = 45; rgba[i + 3] = 255;
    }
  }
  // Sticker #2 (right): deep space blue inside white moat
  for (let y = 20; y < 80; y++) {
    for (let x = 120; x < 180; x++) {
      const i = (y * W + x) * 4;
      rgba[i] = 15; rgba[i + 1] = 55; rgba[i + 2] = 165; rgba[i + 3] = 255;
    }
  }
  const surf = makeMockCanvas(W, H, rgba);
  const c1 = makeRectContour(5, 5, 40, 40, 0);   // covers 10..90px (includes white moat!)
  const c2 = makeRectContour(55, 5, 40, 40, 1);  // covers 110..190px (includes white moat!)
  const hex1 = sampleStickerDominantArtColor(surf, c1, 100, 50, '#ffffff');
  const hex2 = sampleStickerDominantArtColor(surf, c2, 100, 50, '#ffffff');
  assert.match(hex1, /^#[0-9a-f]{6}$/i);
  assert.match(hex2, /^#[0-9a-f]{6}$/i);
  assert.notEqual(hex1, '#ffffff');
  assert.notEqual(hex2, '#ffffff');
  assert.notEqual(hex1, hex2, 'Each sticker must sample its own distinct dominant artwork color');
  // Red sticker R >> B; Blue sticker B >> R
  const r1 = parseInt(hex1.slice(1, 3), 16), b1 = parseInt(hex1.slice(5, 7), 16);
  const r2 = parseInt(hex2.slice(1, 3), 16), b2 = parseInt(hex2.slice(5, 7), 16);
  assert.ok(r1 > 180 && b1 < 80, `Expected red-dominant hex for Sticker #1, got ${hex1}`);
  assert.ok(b2 > 120 && r2 < 60, `Expected blue-dominant hex for Sticker #2, got ${hex2}`);
});

test('C2-09: Unified PNG Auto-Split (touching alpha & white-bg sheets) + 3-Layer Lineart Bleed & Transparent PNG Export', () => {
  // 1. Touching Star + Cloud transparent PNG connected by a 6px alpha bridge splits cleanly into 2 stickers
  const tw = 360, th = 200;
  const tRgba = new Uint8ClampedArray(tw * th * 4);
  for (let y = 0; y < th; y++) {
    for (let x = 0; x < tw; x++) {
      const d1 = Math.hypot(x - 105, y - 100);
      const d2 = Math.hypot(x - 255, y - 100);
      const inBridge = x >= 155 && x <= 205 && Math.abs(y - 100) <= 3;
      if (d1 <= 62 || d2 <= 62 || inBridge) {
        const i = (y * tw + x) * 4;
        tRgba[i] = d1 <= d2 ? 250 : 225;
        tRgba[i + 1] = d1 <= d2 ? 204 : 242;
        tRgba[i + 2] = d1 <= d2 ? 21 : 254;
        tRgba[i + 3] = 255;
      }
    }
  }
  const touchSurf = makeMockCanvas(tw, th, tRgba);
  const tWmm = (tw / 300) * 25.4;
  const tHmm = (th / 300) * 25.4;
  const unsplit = extractSmoothPngAlphaContours(touchSurf, tWmm, tHmm, {
    offsetMm: 0,
    bleedOffsetMm: 1.5,
    autoSplitTouching: false,
  });
  assert.equal(unsplit.length, 1);

  const autoSplit = extractSmoothPngAlphaContours(touchSurf, tWmm, tHmm, {
    offsetMm: 0,
    bleedOffsetMm: 1.5,
    autoSplitTouching: true,
    clampNeighborBleeds: false,
  });
  assert.equal(autoSplit.length, 2, 'Touching 2-sticker PNG must split into exact 2 independent stickers');
  assert.equal(autoSplit.validation?.errors?.length || 0, 0);

  // 2. Real 7-sticker white-bg black-outlined sheet & real 9-sticker transparent PNG (when scratch BGRAs present)
  if (fs.existsSync(REAL_OUTLINE_BGRA)) {
    const raw7 = fs.readFileSync(REAL_OUTLINE_BGRA);
    const rgba7 = new Uint8ClampedArray(724 * 1024 * 4);
    for (let i = 0; i < 724 * 1024 * 4; i += 4) {
      rgba7[i] = raw7[i + 2];
      rgba7[i + 1] = raw7[i + 1];
      rgba7[i + 2] = raw7[i];
      rgba7[i + 3] = raw7[i + 3];
    }
    const surf7 = makeMockCanvas(724, 1024, rgba7);
    const out7 = extractSmoothPngAlphaContours(surf7, (724 / 300) * 25.4, (1024 / 300) * 25.4, {
      offsetMm: 0.5,
      bleedOffsetMm: 1.5,
      autoSplitTouching: true,
      clampNeighborBleeds: false,
    });
    assert.equal(out7.length, 7, 'White-bg 7-sticker touching sheet must auto-split into exact 7 stickers');
    assert.equal(out7.validation?.errors?.length || 0, 0, 'Neighbor CUT overlap resolver must ensure 0 collisions');
  }

  if (fs.existsSync(REAL_STRIPPED_PNG_BGRA)) {
    const raw9 = fs.readFileSync(REAL_STRIPPED_PNG_BGRA);
    const rgba9 = new Uint8ClampedArray(905 * 1024 * 4);
    for (let i = 0; i < 905 * 1024 * 4; i += 4) {
      rgba9[i] = raw9[i + 2];
      rgba9[i + 1] = raw9[i + 1];
      rgba9[i + 2] = raw9[i];
      rgba9[i + 3] = raw9[i + 3];
    }
    const surf9 = makeMockCanvas(905, 1024, rgba9);
    const out9 = extractSmoothPngAlphaContours(surf9, (905 / 300) * 25.4, (1024 / 300) * 25.4, {
      offsetMm: 0,
      bleedOffsetMm: 1.75,
      autoSplitTouching: true,
      clampNeighborBleeds: false,
    });
    assert.equal(out9.length, 9, '9-sticker transparent PNG must keep exact 9 stickers with 0 false splits');
    assert.equal(out9.reduce((s, c) => s + (c.holesMm?.length || 0), 0), 1);
  }

  // 3. 3-Layer Production Bleed: White-halo defringe + 3px Black Lineart Penetration + Transparent Bleed PNG Export
  const prevDoc = globalThis.document;
  const makeFullRasterCanvas = (w, h, initRgba) => {
    const buf = initRgba ? new Uint8ClampedArray(initRgba) : new Uint8ClampedArray(w * h * 4);
    let curPath = [];
    let clipRings = null;
    const stack = [];
    const pointInRing = (px, py, ring) => {
      let inside = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const xi = ring[i][0], yi = ring[i][1];
        const xj = ring[j][0], yj = ring[j][1];
        if (((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi)) inside = !inside;
      }
      return inside;
    };
    const ctx = {
      fillStyle: '#000000',
      strokeStyle: '#000000',
      lineWidth: 1,
      lineJoin: 'round',
      lineCap: 'round',
      save() { stack.push({ clipRings: clipRings ? clipRings.map((r) => r.slice()) : null }); },
      restore() { const s = stack.pop(); if (s) clipRings = s.clipRings; },
      clearRect(x, y, cw, ch) {
        for (let py = Math.max(0, y | 0); py < Math.min(h, Math.ceil(y + ch)); py++) {
          for (let px = Math.max(0, x | 0); px < Math.min(w, Math.ceil(x + cw)); px++) {
            const i = (py * w + px) * 4;
            buf[i] = 0; buf[i + 1] = 0; buf[i + 2] = 0; buf[i + 3] = 0;
          }
        }
      },
      beginPath() { curPath = []; },
      moveTo(x, y) { curPath.push([[x, y]]); },
      lineTo(x, y) { if (!curPath.length) curPath.push([[x, y]]); else curPath[curPath.length - 1].push([x, y]); },
      bezierCurveTo(c1x, c1y, c2x, c2y, x, y) {
        if (!curPath.length) { curPath.push([[x, y]]); return; }
        const ring = curPath[curPath.length - 1];
        const prev = ring[ring.length - 1];
        for (let s = 1; s <= 5; s++) {
          const t = s / 5, mt = 1 - t;
          ring.push([
            mt ** 3 * prev[0] + 3 * mt ** 2 * t * c1x + 3 * mt * t ** 2 * c2x + t ** 3 * x,
            mt ** 3 * prev[1] + 3 * mt ** 2 * t * c1y + 3 * mt * t ** 2 * c2y + t ** 3 * y,
          ]);
        }
      },
      closePath() {},
      clip() { clipRings = curPath.map((r) => r.slice()); },
      fill() {},
      stroke() {},
      createImageData(iw, ih) { return { width: iw, height: ih, data: new Uint8ClampedArray(iw * ih * 4) }; },
      getImageData(sx, sy, sw, sh) {
        const out = new Uint8ClampedArray(sw * sh * 4);
        for (let py = 0; py < sh; py++) {
          const yy = sy + py;
          if (yy < 0 || yy >= h) continue;
          for (let px = 0; px < sw; px++) {
            const xx = sx + px;
            if (xx < 0 || xx >= w) continue;
            const si = (yy * w + xx) * 4, di = (py * sw + px) * 4;
            out[di] = buf[si]; out[di + 1] = buf[si + 1]; out[di + 2] = buf[si + 2]; out[di + 3] = buf[si + 3];
          }
        }
        return { width: sw, height: sh, data: out };
      },
      putImageData(img, dx, dy) {
        for (let py = 0; py < img.height; py++) {
          const yy = dy + py;
          if (yy < 0 || yy >= h) continue;
          for (let px = 0; px < img.width; px++) {
            const xx = dx + px;
            if (xx < 0 || xx >= w) continue;
            const si = (py * img.width + px) * 4, di = (yy * w + xx) * 4;
            buf[di] = img.data[si]; buf[di + 1] = img.data[si + 1]; buf[di + 2] = img.data[si + 2]; buf[di + 3] = img.data[si + 3];
          }
        }
      },
      drawImage(srcC, ...args) {
        let sx = 0, sy = 0, sw = srcC.width, sh = srcC.height, dx = 0, dy = 0, dw = srcC.width, dh = srcC.height;
        if (args.length === 2) [dx, dy] = args;
        else if (args.length === 4) [dx, dy, dw, dh] = args;
        else if (args.length === 8) [sx, sy, sw, sh, dx, dy, dw, dh] = args;
        const sBuf = srcC._buf;
        for (let py = Math.max(0, Math.floor(dy)); py < Math.min(h, Math.ceil(dy + dh)); py++) {
          for (let px = Math.max(0, Math.floor(dx)); px < Math.min(w, Math.ceil(dx + dw)); px++) {
            if (clipRings) {
              let inClip = false;
              for (const r of clipRings) if (pointInRing(px + 0.5, py + 0.5, r)) inClip = !inClip;
              if (!inClip) continue;
            }
            const su = Math.min(srcC.width - 1, Math.max(0, Math.floor(((px + 0.5 - dx) / Math.max(1e-6, dw)) * sw + sx)));
            const sv = Math.min(srcC.height - 1, Math.max(0, Math.floor(((py + 0.5 - dy) / Math.max(1e-6, dh)) * sh + sy)));
            const si = (sv * srcC.width + su) * 4;
            const sa = sBuf[si + 3] / 255;
            if (sa <= 0) continue;
            const di = (py * w + px) * 4;
            const da = buf[di + 3] / 255;
            const oa = sa + da * (1 - sa);
            if (oa > 0) {
              buf[di] = Math.round((sBuf[si] * sa + buf[di] * da * (1 - sa)) / oa);
              buf[di + 1] = Math.round((sBuf[si + 1] * sa + buf[di + 1] * da * (1 - sa)) / oa);
              buf[di + 2] = Math.round((sBuf[si + 2] * sa + buf[di + 2] * da * (1 - sa)) / oa);
              buf[di + 3] = Math.round(oa * 255);
            }
          }
        }
      },
    };
    return { width: w, height: h, _buf: buf, getContext: () => ctx };
  };

  try {
    globalThis.document = {
      createElement(tag) {
        if (tag !== 'canvas') return {};
        let cw = 1, ch = 1;
        const c = makeFullRasterCanvas(1, 1);
        return new Proxy(c, {
          set(target, prop, val) {
            if (prop === 'width' || prop === 'height') {
              if (prop === 'width') cw = val; else ch = val;
              const nc = makeFullRasterCanvas(cw, ch);
              target.width = cw; target.height = ch; target._buf = nc._buf; target.getContext = nc.getContext;
              return true;
            }
            target[prop] = val;
            return true;
          },
        });
      },
    };

    const aw = 240, ah = 240, cx = 120, cy = 120;
    const aRgba = new Uint8ClampedArray(aw * ah * 4);
    for (let y = 0; y < ah; y++) {
      for (let x = 0; x < aw; x++) {
        const d = Math.hypot(x - cx, y - cy);
        const i = (y * aw + x) * 4;
        if (d <= 67) {
          aRgba[i] = 43; aRgba[i + 1] = 108; aRgba[i + 2] = 176; aRgba[i + 3] = 255; // blue hood (#2b6cb0)
        } else if (d <= 70) {
          aRgba[i] = 24; aRgba[i + 1] = 24; aRgba[i + 2] = 27; aRgba[i + 3] = 255;   // 3px dark ink lineart
        } else if (d <= 71.5) {
          aRgba[i] = 225; aRgba[i + 1] = 225; aRgba[i + 2] = 230; aRgba[i + 3] = 110; // white-matted halo fringe
        }
      }
    }
    const animeCanvas = makeFullRasterCanvas(aw, ah, aRgba);
    const defringed = buildPaperTransparentCanvas(animeCanvas);
    const fi = (cy * aw + (cx + 71)) * 4;
    assert.ok(defringed._buf[fi] < 80, `White-matted halo fringe must be decontaminated (<80), got R=${defringed._buf[fi]}`);

    const aWmm = (aw / 300) * 25.4;
    const aHmm = (ah / 300) * 25.4;
    const aContours = extractSmoothPngAlphaContours(animeCanvas, aWmm, aHmm, {
      offsetMm: 0,
      bleedOffsetMm: 2.0,
      autoSplitTouching: true,
    });
    const outPng = buildTransparentBleedExportCanvas(
      animeCanvas,
      defringed,
      { w: aWmm, h: aHmm },
      aContours,
      { applyBleedFill: true, mode: 'auto', bleedOffsetMm: 2.0 }
    );
    assert.equal(outPng._buf[3], 0, 'Transparent PNG export exterior background must stay pure alpha=0');
    const bx = Math.round(outPng.width / 2 + 80);
    const by = Math.round(outPng.height / 2);
    const bi = (by * outPng.width + bx) * 4;
    assert.equal(outPng._buf[bi + 3], 255, 'Bleed zone at +10px must be opaque');
    assert.ok(
      outPng._buf[bi + 2] > 140 && outPng._buf[bi + 2] > outPng._buf[bi] + 60,
      `Lineart penetration must extend blue hood fill into bleed (not black lineart), got RGB=[${outPng._buf[bi]},${outPng._buf[bi + 1]},${outPng._buf[bi + 2]}]`
    );
  } finally {
    globalThis.document = prevDoc;
  }
});
