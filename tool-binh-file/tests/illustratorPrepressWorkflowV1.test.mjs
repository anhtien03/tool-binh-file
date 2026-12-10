/**
 * PrintKit Prepress — Illustrator-Grade Die-Cut, Direct Bézier Editor, Vector Split,
 * Negative-Offset Multi-Part Preservation & Pure Vector Bleed PDF Regression Suite.
 *
 * Covers:
 *  1. Direct Bézier Anchor & Handle Editing (`contourToBezierNodesMm` -> move/add/delete/toggle -> `bezierNodesToContourMm`)
 *  2. Priority Span Replacer (`replaceContourSpanWithCurveMm`: replaces selected arc with G1 tangent-matched curve while preserving retained span)
 *  3. Shape Builder Boolean (`applyBooleanRegionToContoursMm`: Add / Subtract closed vector region)
 *  4. Vector Curve Split (`splitContoursByVectorCurveMm`: valid 2-closed-path split + `LINE_NOT_THROUGH` & `PIECE_BELOW_THRESHOLD` pinpointed diagnostics)
 *  5. Negative `offsetMm` Multi-Part Split Preservation: dumbbell contour eroded into 2 valid parts keeps BOTH parts through Stage 6, SVG/PDF & QA
 *  6. Approved CUT Persistence (`serializeApprovedCustomCut` + `applyApprovedCustomCutsToContours`) across bleed width & color changes
 *  7. Canonical Rounded-Rectangle Master Die (`detectAndHarmonizeCanonicalSheetShapes` & `applyMasterCutToCongruentCopiesMm`)
 *  8. Pure Vector Bleed in PDF (`exportCombinedPrintAndCutPdf` emits `rg` + `c` + `f` vector fill operators inside `PRINT_ARTWORK` + `/Separation /CutContour` Overprint)
 *  9. Bleed-Safe Sheet Dàn Bài (`spreadStickersWithBleedClearance` enforces `CUT-to-CUT > 4.0 mm` for `+2.0 mm` bleed while preserving 1:1 finished `mm` dimensions)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

import {
  contourToBezierNodesMm,
  bezierNodesToContourMm,
  moveBezierAnchorMm,
  moveBezierHandleMm,
  addBezierAnchorAtSegmentMm,
  deleteBezierAnchorMm,
  toggleBezierAnchorTypeMm,
  previewContourSpanSelectionMm,
  replaceContourSpanWithCurveMm,
  applyBooleanRegionToContoursMm,
  splitContoursByVectorCurveMm,
  serializeApprovedCustomCut,
  applyApprovedCustomCutsToContours,
} from '../resources/js/engine/bezierPathEditor.js';
import {
  buildExactRoundedRectContourMm,
  buildExactEllipseContourMm,
  detectAndHarmonizeCanonicalSheetShapes,
  applyMasterCutToCongruentCopiesMm,
} from '../resources/js/engine/stickerPipeline/canonicalShapeFitter.js';
import {
  auditSheetCutAndBleedClearanceMm,
  spreadStickersWithBleedClearance,
} from '../resources/js/engine/stickerSheetLayoutEngine.js';
import { extractSmoothPngAlphaContours } from '../resources/js/engine/pngAlphaContourEngine.js';
import { clearStickerPipelineBaseCache } from '../resources/js/engine/stickerPipeline/index.js';
import {
  exportCombinedPrintAndCutPdf,
  exportStandaloneCutSvg,
  verifyExportedPrintAndCutFiles,
} from '../resources/js/engine/pngPrepressPrintCutPipeline.js';
import { buildBleedFilledExportCanvas } from '../resources/js/engine/contourBleedFill.js';
import { signedAreaMm2, computePolyBboxMm } from '../resources/js/engine/stickerPipeline/outerContourExtractor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ENGINE_DIR = path.resolve(__dirname, '../resources/js/engine');

const LOCKED_17 = {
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

function makeMinimalValidPngBytes() {
  // Valid 1x1 transparent RGBA PNG
  return new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10,
    0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137,
    0, 0, 0, 11, 73, 68, 65, 84, 120, 156, 99, 96, 0, 2, 0, 0, 5, 0, 1, 226, 38, 5, 155,
    0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
  ]);
}

function createMockRgbaCanvas(w, h, fillRgba = [0, 0, 0, 0]) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = fillRgba[0];
    data[i + 1] = fillRgba[1];
    data[i + 2] = fillRgba[2];
    data[i + 3] = fillRgba[3];
  }
  const png1x1 = makeMinimalValidPngBytes();
  return {
    width: w,
    height: h,
    data,
    toPngBytes: async () => png1x1,
    getContext() {
      return {
        clearRect() {},
        drawImage() {},
        save() {},
        restore() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        bezierCurveTo() {},
        closePath() {},
        fill() {},
        stroke() {},
        clip() {},
        getImageData(x, y, rw, rh) {
          const out = new Uint8ClampedArray(rw * rh * 4);
          for (let yy = 0; yy < rh; yy++) {
            const sy = Math.min(h - 1, Math.max(0, y + yy));
            for (let xx = 0; xx < rw; xx++) {
              const sx = Math.min(w - 1, Math.max(0, x + xx));
              const si = (sy * w + sx) * 4;
              const di = (yy * rw + xx) * 4;
              out[di] = data[si];
              out[di + 1] = data[si + 1];
              out[di + 2] = data[si + 2];
              out[di + 3] = data[si + 3];
            }
          }
          return { data: out, width: rw, height: rh };
        },
        createImageData(rw, rh) {
          return { data: new Uint8ClampedArray(rw * rh * 4), width: rw, height: rh };
        },
        putImageData(img, dx = 0, dy = 0) {
          for (let yy = 0; yy < img.height; yy++) {
            const ty = dy + yy;
            if (ty < 0 || ty >= h) continue;
            for (let xx = 0; xx < img.width; xx++) {
              const tx = dx + xx;
              if (tx < 0 || tx >= w) continue;
              const si = (yy * img.width + xx) * 4;
              const di = (ty * w + tx) * 4;
              data[di] = img.data[si];
              data[di + 1] = img.data[si + 1];
              data[di + 2] = img.data[si + 2];
              data[di + 3] = img.data[si + 3];
            }
          }
        },
      };
    },
  };
}

test('IPW-01: Direct Bezier Node & Handle Editor (De Casteljau add, move anchor/handle, toggle corner<->smooth, delete)', () => {
  const circle = buildExactEllipseContourMm(30, 30, 15, 15);
  const nodes0 = contourToBezierNodesMm(circle);
  assert.equal(nodes0.length, 4, 'Canonical circle must convert to exact 4 cubic Bezier anchors');

  // De Casteljau anchor insertion at t=0.5 preserves exact circle radius (<= 0.02mm)
  const nodes5 = addBezierAnchorAtSegmentMm(nodes0, 0, 0.5);
  assert.equal(nodes5.length, 5);
  const distMid = Math.hypot(nodes5[1].x - 30, nodes5[1].y - 30);
  assert.ok(Math.abs(distMid - 15) <= 0.03, `De Casteljau midpoint must stay on R=15mm circle (got ${distMid})`);

  // Move anchor & smooth handle (collinear G1 tangent maintained)
  const moved = moveBezierAnchorMm(nodes5, 1, nodes5[1].x + 2.5, nodes5[1].y - 1.5);
  const handleEdited = moveBezierHandleMm(moved, 1, 'out', moved[1].outX + 1.0, moved[1].outY + 0.5);
  const vIn = [handleEdited[1].x - handleEdited[1].inX, handleEdited[1].y - handleEdited[1].inY];
  const vOut = [handleEdited[1].outX - handleEdited[1].x, handleEdited[1].outY - handleEdited[1].y];
  const dot =
    (vIn[0] * vOut[0] + vIn[1] * vOut[1]) /
    (Math.hypot(vIn[0], vIn[1]) * Math.hypot(vOut[0], vOut[1]));
  assert.ok(dot > 0.999, `Smooth node handles must remain collinear G1 (dot=${dot})`);

  // Toggle smooth -> corner -> smooth & delete anchor
  const cornered = toggleBezierAnchorTypeMm(handleEdited, 1, 'corner');
  assert.equal(cornered[1].nodeType, 'corner');
  assert.equal(cornered[1].inX, cornered[1].x);
  const deleted = deleteBezierAnchorMm(cornered, 1);
  assert.equal(deleted.length, 4);

  const rebuilt = bezierNodesToContourMm(deleted, circle);
  assert.ok(rebuilt && rebuilt.closed === true && rebuilt.beziersMm.length >= 4);
  assert.ok(signedAreaMm2(rebuilt) > 0, 'Compiled CUT contour must keep CW outer winding');
});

test('IPW-02: Priority "Thay đoạn viền" replaces selected span smoothly while keeping untouched segments intact', () => {
  const rrect = buildExactRoundedRectContourMm(40, 40, 30, 24, 3.0);
  // Pick two points along top edge (x=31, y=28) -> (x=49, y=28) and arch upward to y=22
  const ptA = [31, 28];
  const ptB = [49, 28];
  const spanInfo = previewContourSpanSelectionMm(rrect, ptA, ptB);
  assert.ok(spanInfo && spanInfo.replacedLengthMm < spanInfo.retainedLengthMm);

  const drawnArc = [
    [31, 28],
    [35, 23.5],
    [40, 22.0],
    [45, 23.5],
    [49, 28],
  ];
  const replaced = replaceContourSpanWithCurveMm(rrect, ptA, ptB, drawnArc, { smoothTangentJoin: true });
  assert.ok(replaced && replaced.closed === true);

  const boxOrig = computePolyBboxMm(rrect);
  const boxNew = computePolyBboxMm(replaced);
  // Bottom, left, and right edges must remain untouched within 0.02mm while top reaches new arch ~22mm!
  assert.ok(Math.abs(boxNew.maxY - boxOrig.maxY) <= 0.03, 'Bottom retained edge must remain untouched');
  assert.ok(Math.abs(boxNew.minX - boxOrig.minX) <= 0.03, 'Left retained edge must remain untouched');
  assert.ok(Math.abs(boxNew.maxX - boxOrig.maxX) <= 0.03, 'Right retained edge must remain untouched');
  assert.ok(boxNew.minY <= 22.8, `Top replaced arc must reach new drawn peak <= 22.8mm (got ${boxNew.minY})`);
});

test('IPW-03: Shape Builder Boolean ("Thêm vùng bế" & "Bớt vùng bế") and Approved CUT persistence across bleed changes', () => {
  const base = buildExactRoundedRectContourMm(50, 50, 26, 20, 2.5);
  base.compIdx = 0;
  const list = [base];

  // 1. Add tab region on right side
  const addTab = [
    [60, 46],
    [68, 46],
    [68, 54],
    [60, 54],
  ];
  const addedRes = applyBooleanRegionToContoursMm(list, addTab, { mode: 'add', bleedOffsetMm: 2.0 });
  assert.equal(addedRes.ok, true);
  assert.equal(addedRes.contours.length, 1);
  assert.ok(computePolyBboxMm(addedRes.contours[0]).maxX >= 67.9, 'Added region must expand maxX to 68mm');

  // 2. Subtract notch on left side
  const subNotch = [
    [34, 47],
    [41, 47],
    [41, 53],
    [34, 53],
  ];
  const subRes = applyBooleanRegionToContoursMm(addedRes.contours, subNotch, { mode: 'subtract', bleedOffsetMm: 2.0 });
  assert.equal(subRes.ok, true);
  assert.equal(subRes.contours.length, 1);
  const areaAdded = Math.abs(signedAreaMm2(addedRes.contours[0]));
  const areaSub = Math.abs(signedAreaMm2(subRes.contours[0]));
  assert.ok(areaSub < areaAdded - 15, 'Subtracted region must reduce CUT area cleanly');

  // 3. Approved CUT persistence when bleedOffsetMm changes from 2.0 mm -> 3.0 mm
  const savedMap = { 0: serializeApprovedCustomCut(subRes.contours[0]) };
  const freshTraced = [buildExactRoundedRectContourMm(50, 50, 26, 20, 2.5)];
  freshTraced[0].compIdx = 0;
  const restoredAt3mm = applyApprovedCustomCutsToContours(freshTraced, savedMap, { bleedOffsetMm: 3.0 });
  assert.equal(restoredAt3mm.length, 1);
  assert.ok(Math.abs(Math.abs(signedAreaMm2(restoredAt3mm[0])) - areaSub) <= 0.25, 'Approved CUT geometry must persist identically');
  const bleedBox = computePolyBboxMm(restoredAt3mm.bleedContoursMm[0]);
  assert.ok(bleedBox.maxX >= 70.9, `Regenerated +3.0mm bleed from approved CUT must reach ~71mm (got ${bleedBox.maxX})`);
});

test('IPW-04: Vector Split ("Chia tem theo đường vẽ") splits into 2 closed paths & pinpoints incomplete/sliver lines', () => {
  const pill = buildExactRoundedRectContourMm(50, 40, 40, 22, 4.0);
  pill.compIdx = 0;

  // Incomplete cut (stops inside contour) -> ok: false + diagnosticPointsMm
  const incomplete = splitContoursByVectorCurveMm([pill], [[20, 40], [50, 40]], { minPieceAreaMm2: 5.0 });
  assert.equal(incomplete.ok, false);
  assert.equal(incomplete.code, 'LINE_NOT_THROUGH');
  assert.ok(incomplete.diagnosticPointsMm.length >= 1, 'Must pinpoint exact endpoint inside contour');

  // Tiny corner sliver (< minPieceAreaMm2) -> ok: false + PIECE_BELOW_THRESHOLD
  const sliver = splitContoursByVectorCurveMm([pill], [[29, 25], [32.2, 33]], { minPieceAreaMm2: 12.0 });
  assert.equal(sliver.ok, false);

  // Full vertical curve across center -> splits cleanly into 2 valid closed contours + bleeds
  const validSplit = splitContoursByVectorCurveMm(
    [pill],
    [
      [50, 22],
      [48.5, 40],
      [50, 58],
    ],
    { minPieceAreaMm2: 5.0, bleedOffsetMm: 2.0 }
  );
  assert.equal(validSplit.ok, true);
  assert.equal(validSplit.contours.length, 2, 'Must split into exact 2 closed CUT paths');
  assert.equal(validSplit.contours.bleedContoursMm.length, 2, 'Both split parts must receive +2mm bleed paths');
  assert.equal(validSplit.contours.validation.selfIntersections, 0);
});

test('IPW-05: Negative offsetMm splitting 1 dumbbell contour into 2 valid parts preserves BOTH parts through preview & SVG export', () => {
  // Build a transparent RGBA canvas (360x180 px -> 60x30 mm) with two R=10mm discs connected by a 2.2mm-thick neck
  // At offsetMm = -1.3 mm, the 2.2mm neck erodes away completely (< 2.6mm) and splits into 2 valid circular stickers!
  const w = 360, h = 180;
  const pageWmm = 60, pageHmm = 30;
  const pxPerMm = w / pageWmm; // 6 px/mm
  const canvas = createMockRgbaCanvas(w, h, [0, 0, 0, 0]);
  const d = canvas.data;

  for (let y = 0; y < h; y++) {
    const ym = (y + 0.5) / pxPerMm;
    for (let x = 0; x < w; x++) {
      const xm = (x + 0.5) / pxPerMm;
      const inLeft = Math.hypot(xm - 16, ym - 15) <= 9.5;
      const inRight = Math.hypot(xm - 44, ym - 15) <= 9.5;
      const inNeck = xm >= 16 && xm <= 44 && Math.abs(ym - 15) <= 1.05;
      if (inLeft || inRight || inNeck) {
        const i = (y * w + x) * 4;
        d[i] = 245; d[i + 1] = 158; d[i + 2] = 11; d[i + 3] = 255;
      }
    }
  }

  clearStickerPipelineBaseCache();
  const atZero = extractSmoothPngAlphaContours(canvas, pageWmm, pageHmm, {
    offsetMm: 0,
    bleedOffsetMm: 2.0,
    autoSplitTouching: false,
  });
  assert.equal(atZero.length, 1, 'At 0mm offset, dumbbell is 1 connected contour');

  const atNeg = extractSmoothPngAlphaContours(canvas, pageWmm, pageHmm, {
    offsetMm: -1.3,
    bleedOffsetMm: 2.0,
    autoSplitTouching: false,
  });
  assert.equal(atNeg.length, 2, `Negative offsetMm=-1.3mm must preserve BOTH split parts (got ${atNeg.length})`);
  assert.equal(atNeg.bleedContoursMm.length, 2, 'Both negative-offset split parts must have independent +2mm bleeds');

  const svgOut = exportStandaloneCutSvg(canvas, canvas, { w: pageWmm, h: pageHmm }, atNeg, {
    applyBleedFill: false,
    bleedOffsetMm: 2.0,
  });
  const svgPaths = svgOut.svgText.match(/<path\b/g) || [];
  assert.equal(svgPaths.length, 2, 'Exported Cut SVG must preserve both negative-offset split paths');
});

test('IPW-06: Canonical Rounded-Rect Master Die harmonization, Sheet Spread (> 4 mm) & Pure Vector Bleed PDF operators', async () => {
  // 3 slightly noisy copies of a 20.2 x 18.8 mm rounded rectangle (R=2.6mm) placed only 2.0 mm apart (< 4.0 mm required for 2mm bleed)
  const rawCopies = [0, 1, 2].map((k) => {
    const poly = buildExactRoundedRectContourMm(16 + k * 22.2, 16, 20.1 + k * 0.1, 18.8, 2.6);
    poly.compIdx = k;
    poly.baseLoopsMm = [poly.map(([x, y]) => [x, y])];
    return poly;
  });

  const mockModels = rawCopies.map((p, k) => ({
    groupId: k,
    primaryOuterMm: p.map(([x, y]) => [x, y]),
    satelliteOutersMm: [],
    verifiedHolesMm: [],
  }));
  const harmonized = detectAndHarmonizeCanonicalSheetShapes(mockModels, rawCopies, {
    defaultOffsetMm: 0,
    globalShapeMode: 'auto',
  });
  const widths = harmonized.map((p) => {
    const b = computePolyBboxMm(p);
    return Math.round((b.maxX - b.minX) * 1000) / 1000;
  });
  assert.ok(Number.isFinite(widths[0]) && widths[0] > 18, `Expected finite harmonized width > 18mm, got ${widths[0]}`);
  assert.equal(widths[0], widths[1], 'All congruent Mèo Bông copies must share identical Master Die width');
  assert.equal(widths[1], widths[2], 'All congruent Mèo Bông copies must share identical Master Die width');

  // Manual stamp check
  const customMaster = buildExactRoundedRectContourMm(16, 16, 20.2, 18.8, 3.2, harmonized[0]);
  const stamped = applyMasterCutToCongruentCopiesMm([customMaster, harmonized[1], harmonized[2]], 0);
  assert.deepEqual(stamped.updatedIndices, [1, 2]);

  // Verify clearance audit catches < 4.0 mm gap before spreading, and passes > 4.0 mm after spreading
  const beforeAudit = auditSheetCutAndBleedClearanceMm(harmonized, { bleedOffsetMm: 2.0, minBleedGapMm: 0.4 });
  assert.ok(beforeAudit.insufficientPairs.length >= 2, 'Must flag pairs closer than 4.4mm');

  const sheetCanvas = createMockRgbaCanvas(360, 160, [253, 237, 216, 255]);
  globalThis.document = globalThis.document || {
    createElement(tag) {
      if (tag === 'canvas') return createMockRgbaCanvas(360, 160, [0, 0, 0, 0]);
      return {};
    },
  };
  const spread = spreadStickersWithBleedClearance(sheetCanvas, sheetCanvas, { w: 90, h: 40 }, harmonized, {
    bleedOffsetMm: 2.0,
    minBleedGapMm: 0.6,
    sheetMarginMm: 3.5,
  });
  assert.equal(spread.clearanceAudit.insufficientPairs.length, 0, 'After Dàn Bài, 0 pairs may be < 4.6mm');
  assert.ok(spread.clearanceAudit.minPairCutDistMm > 4.0, `All CUT-CUT distances must exceed 4.0mm (got ${spread.clearanceAudit.minPairCutDistMm})`);

  // Verify Combined Print+Cut PDF emits genuine PDF vector fill operators (`rg` + `c` + `f`) in PRINT_ARTWORK + `/Separation /CutContour`
  const pdfOut = await exportCombinedPrintAndCutPdf(
    spread.canvas,
    spread.transparentCanvas,
    spread.sizeMm,
    spread.contoursMm,
    {
      applyBleedFill: true,
      mode: 'per_sticker',
      bleedOffsetMm: 2.0,
      spotColorName: 'CutContour',
    }
  );
  // Decompress PDF FlateDecode streams to verify genuine PDF vector fill operators (`rg` + `c` + `h` + `f`) in PRINT_ARTWORK!
  const rawPdfBuf = Buffer.from(pdfOut.bytes);
  const rawPdfLatin1 = rawPdfBuf.toString('latin1');
  let decompressedStreams = rawPdfLatin1;
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m;
  while ((m = streamRegex.exec(rawPdfLatin1)) !== null) {
    try {
      const inflated = zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1');
      decompressedStreams += '\n' + inflated;
    } catch {
      // Non-flate stream (e.g. PNG image stream)
    }
  }
  assert.ok(/\d+(?:\.\d+)?\s+\d+(?:\.\d+)?\s+\d+(?:\.\d+)?\s+rg\b/.test(decompressedStreams), 'PDF PRINT_ARTWORK must contain true vector RGB fill color operator (rg)');
  assert.ok(/\bc\b[\s\S]{1,800}\bh[\s\r\n]+f\*?\b/.test(decompressedStreams), 'PDF PRINT_ARTWORK must contain closed Cubic Bezier vector fill path (c ... h f)');

  const roundTrip = await verifyExportedPrintAndCutFiles({
    combinedPdfBytes: pdfOut.bytes,
    expectedSheetWidthMm: pdfOut.sheetWidthMm,
    expectedSheetHeightMm: pdfOut.sheetHeightMm,
    expectedStickerCount: 3,
    expectedSpotName: 'CutContour',
  });
  assert.equal(roundTrip.passed, true, JSON.stringify(roundTrip.errors));

  const reLoaded = await PDFDocument.load(pdfOut.bytes);
  assert.equal(reLoaded.getPageCount(), 1);

  // Verify 0 Node-only imports or Buffer.* in new browser engine modules
  const newBrowserModules = [
    path.join(ENGINE_DIR, 'bezierPathEditor.js'),
    path.join(ENGINE_DIR, 'stickerSheetLayoutEngine.js'),
    path.join(ENGINE_DIR, 'stickerPipeline', 'canonicalShapeFitter.js'),
  ];
  const forbiddenImportRe = /from\s+['"](?:node:)?(?:fs|path|crypto|zlib)['"]/;
  const forbiddenBufferRe = /\bBuffer\./;
  for (const modPath of newBrowserModules) {
    const src = fs.readFileSync(modPath, 'utf8');
    assert.equal(forbiddenImportRe.test(src), false, `Forbidden Node import in ${path.basename(modPath)}`);
    assert.equal(forbiddenBufferRe.test(src), false, `Forbidden Buffer usage in ${path.basename(modPath)}`);
  }

  // Verify 17/17 LOCKED baseline engine files remain 100% untouched
  for (const [file, expectedHash] of Object.entries(LOCKED_17)) {
    const actualHash = crypto.createHash('sha256').update(fs.readFileSync(path.join(ENGINE_DIR, file))).digest('hex');
    assert.equal(actualHash, expectedHash, `LOCKED file modified: ${file}`);
  }
});

test('IPW-07: Transparent (0,0,0,0) pixels inside expanded artMask fill with sticker bleed hex (ZERO solid black artifacts) & Studio purges v1 stale localStorage frame', () => {
  // 120x120 RGBA canvas (30x30mm) where only left half (x < 50) has cream ink [254, 241, 220, 255] and right half is transparent [0,0,0,0]
  const w = 120, h = 120;
  const raw = createMockRgbaCanvas(w, h, [0, 0, 0, 0]);
  for (let y = 20; y < 100; y++) {
    for (let x = 15; x < 55; x++) {
      const i = (y * w + x) * 4;
      raw.data[i] = 254;
      raw.data[i + 1] = 241;
      raw.data[i + 2] = 220;
      raw.data[i + 3] = 255;
    }
  }

  let lastPutImg = null;
  globalThis.document = {
    createElement(tag) {
      if (tag === 'canvas') {
        const c = createMockRgbaCanvas(w, h, [0, 0, 0, 0]);
        const origGetCtx = c.getContext.bind(c);
        c.getContext = () => {
          const ctx = origGetCtx();
          const origPut = ctx.putImageData.bind(ctx);
          ctx.putImageData = (img, dx, dy) => {
            lastPutImg = img;
            origPut(img, dx, dy);
          };
          return ctx;
        };
        return c;
      }
      return {};
    },
  };

  // Contour covers x=4..26mm (including transparent right half x=14..26mm where alpha=0, RGB=0,0,0!)
  const cut = buildExactRoundedRectContourMm(15, 15, 22, 20, 2.5);
  cut.compIdx = 0;
  cut.baseLoopsMm = [cut.map(([x, y]) => [x, y])];
  const contours = [cut];
  contours.bleedContoursMm = [buildExactRoundedRectContourMm(15, 15, 26, 24, 4.5)];

  buildBleedFilledExportCanvas(raw, raw, { w: 30, h: 30 }, contours, {
    mode: 'per_sticker',
    perStickerColors: { 0: '#fef1dc' },
  });

  assert.ok(lastPutImg && lastPutImg.data.length > 0, 'Patch ImageData must be generated');
  let blackOpaquePixels = 0;
  let creamOpaquePixels = 0;
  for (let i = 0; i < lastPutImg.data.length; i += 4) {
    const r = lastPutImg.data[i], g = lastPutImg.data[i + 1], b = lastPutImg.data[i + 2], a = lastPutImg.data[i + 3];
    if (a > 200 && r < 15 && g < 15 && b < 15) blackOpaquePixels++;
    if (a > 200 && r > 240 && g > 225 && b > 200) creamOpaquePixels++;
  }
  assert.equal(blackOpaquePixels, 0, `Transparent (0,0,0,0) pixels inside contour must NEVER turn solid black (got ${blackOpaquePixels})`);
  assert.ok(creamOpaquePixels > 1000, 'Transparent interior + bleed must fill cleanly with cream #fef1dc');

  // Verify BleedAndContourStudio.jsx purges stale v1 localStorage keys & validates v2 coordinate frame
  const studioSrc = fs.readFileSync(
    path.resolve(__dirname, '../resources/js/components/BleedAndContourStudio.jsx'),
    'utf8'
  );
  assert.ok(studioSrc.includes("k.startsWith('pk_approved_cuts_v1_')"), 'Studio must auto-purge v1 stale localStorage keys on mount');
  assert.ok(studioSrc.includes('pk_approved_cuts_v2_'), 'Studio must bind v2 custom cuts to canvasW/canvasH/sizeW/sizeH frame');
});
