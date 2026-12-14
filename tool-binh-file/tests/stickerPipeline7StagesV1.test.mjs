/**
 * PrintKit V3 — 7-Stage Sticker Cutline Pipeline Acceptance & Regression Suite
 *
 * Covers:
 *  - SP7-01: 7-stage module architecture, 0 Node-only imports / 0 Buffer., rollback switch, 17/17 LOCKED SHA-256
 *  - SP7-02: Mandatory 7-Sticker A4 White-BG Borderless Sheet (autoSplitTouching: false & true)
 *  - SP7-03: Mandatory 7-Sticker A4 Transparent RGBA Sheet (0 false holes, 3.4 mm star merged)
 *  - SP7-04: 7-Sticker Touching Printed-Dieline + Closed White Moat Sheet (isPrintedDielineSheet === true -> 7)
 *  - SP7-05: Opaque White A4 RGBA SMask Trap (OPAQUE_WHITE_BG, wholeSheetWrapperDetected === false)
 *  - SP7-06: Hierarchy & Hole Policy (White-BG solid vs hasManualBrushErase vs Transparent Donut + depth=2 island)
 *  - SP7-07: Separated Stage 6 Offset Matrix ({-0.5, 0, +0.5, +1.5, +2.5} mm), <25ms cached, perStickerOverrides compIdx stability, Debug RGBA
 *  - SP7-08: Real 7-sticker disk fixtures (fabrika_1055x1491.rgba & test_outline.bgra when readable)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  extractSmoothPngAlphaContours,
  clearStickerPipelineBaseCache,
  PIPELINE_ENGINE_VERSION,
  PNG_ALPHA_LEGACY_ENGINE_VERSION,
  renderStickerPipelineDebugRgba,
} from '../resources/js/engine/pngAlphaContourEngine.js';
import { runPrepressQaInspection } from '../resources/js/engine/pngPrepressPrintCutPipeline.js';
import { repairRasterCubicLoops } from '../resources/js/engine/stickerPipeline/offsetAndBleedGenerator.js';
import { validateDetectedAndOffsetContours } from '../resources/js/engine/stickerPipeline/contourValidator.js';
import { validateContoursGeometry } from '../resources/js/engine/bleedContourEngine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const ENGINE_DIR = path.join(ROOT, 'resources', 'js', 'engine');
const PIPELINE_DIR = path.join(ENGINE_DIR, 'stickerPipeline');

function tracedCut(commands) {
  return Object.assign(commands.slice(1).map(cmd => cmd.to), {
    beziersMm: commands, closed: true, provenance: 'PNG_ALPHA_CLIPPER2',
  });
}

test('Star #19: remove a small cubic loop while preserving anchors and neighboring commands', () => {
  const start = [96.3247, 67.5318];
  const cut = tracedCut([
    { type: 'M', to: start },
    { type: 'C', c1: [97.4393, 69.1316], c2: [96.0385, 67.0123], to: [97.1046, 68.6652] },
    { type: 'L', to: [94, 69] },
    { type: 'L', to: start },
  ]);
  assert.equal(validateDetectedAndOffsetContours([cut]).selfIntersections, 1);
  const fixed = repairRasterCubicLoops(cut);
  assert.equal(validateDetectedAndOffsetContours([fixed]).selfIntersections, 0);
  assert.deepEqual(fixed.beziersMm.map(cmd => cmd.to), cut.beziersMm.map(cmd => cmd.to));
  assert.deepEqual(fixed.beziersMm.slice(2), cut.beziersMm.slice(2));
  assert.equal(repairRasterCubicLoops(fixed), fixed);
});

test('A narrow raster turn is rechecked without hiding genuine crossings', () => {
  const cut = tracedCut([
    { type: 'M', to: [7.4639, 9.2022] },
    { type: 'C', c1: [8.5465, 9.519], c2: [9.9155, 9.701], to: [10.0708, 8.1218] },
    { type: 'L', to: [10.0657, 8.1632] },
    { type: 'C', c1: [10.111, 7.1439], c2: [10.21, 6.1362], to: [10.4549, 5.1443] },
    { type: 'L', to: [14, 5] },
    { type: 'L', to: [14, 12] },
    { type: 'L', to: [7.4639, 9.2022] },
  ]);
  assert.equal(validateContoursGeometry([cut]).selfIntersections, 1);
  assert.equal(validateDetectedAndOffsetContours([cut]).selfIntersections, 0);
  const crossed = tracedCut([[1, 1], [9, 9], [1, 9], [8, 1], [1, 1]].map((to, i) => ({ type: i ? 'L' : 'M', to })));
  assert.equal(repairRasterCubicLoops(crossed), crossed);
  assert.equal(validateDetectedAndOffsetContours([crossed]).selfIntersections, 1);
});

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

// --- Pure-JS RGBA Raster Drawing Helpers ---
function createCanvasBuffer(w, h, bgRgba = [255, 255, 255, 255]) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    data[o] = bgRgba[0];
    data[o + 1] = bgRgba[1];
    data[o + 2] = bgRgba[2];
    data[o + 3] = bgRgba[3];
  }
  return { width: w, height: h, data };
}

function setPixel(buf, x, y, rgba) {
  const xi = Math.round(x);
  const yi = Math.round(y);
  if (xi < 0 || xi >= buf.width || yi < 0 || yi >= buf.height) return;
  const o = (yi * buf.width + xi) * 4;
  buf.data[o] = rgba[0];
  buf.data[o + 1] = rgba[1];
  buf.data[o + 2] = rgba[2];
  buf.data[o + 3] = rgba[3];
}

function fillRectPx(buf, x0, y0, w, h, rgba) {
  const sx = Math.max(0, Math.floor(x0));
  const sy = Math.max(0, Math.floor(y0));
  const ex = Math.min(buf.width, Math.ceil(x0 + w));
  const ey = Math.min(buf.height, Math.ceil(y0 + h));
  for (let y = sy; y < ey; y++) {
    for (let x = sx; x < ex; x++) {
      const o = (y * buf.width + x) * 4;
      buf.data[o] = rgba[0];
      buf.data[o + 1] = rgba[1];
      buf.data[o + 2] = rgba[2];
      buf.data[o + 3] = rgba[3];
    }
  }
}

function fillCirclePx(buf, cx, cy, r, rgba) {
  const sx = Math.max(0, Math.floor(cx - r - 1));
  const sy = Math.max(0, Math.floor(cy - r - 1));
  const ex = Math.min(buf.width - 1, Math.ceil(cx + r + 1));
  const ey = Math.min(buf.height - 1, Math.ceil(cy + r + 1));
  const r2 = r * r;
  for (let y = sy; y <= ey; y++) {
    const dy = y - cy;
    for (let x = sx; x <= ex; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= r2) {
        const o = (y * buf.width + x) * 4;
        buf.data[o] = rgba[0];
        buf.data[o + 1] = rgba[1];
        buf.data[o + 2] = rgba[2];
        buf.data[o + 3] = rgba[3];
      }
    }
  }
}

function fillEllipsePx(buf, cx, cy, rx, ry, rgba) {
  const sx = Math.max(0, Math.floor(cx - rx - 1));
  const sy = Math.max(0, Math.floor(cy - ry - 1));
  const ex = Math.min(buf.width - 1, Math.ceil(cx + rx + 1));
  const ey = Math.min(buf.height - 1, Math.ceil(cy + ry + 1));
  for (let y = sy; y <= ey; y++) {
    const ny = (y - cy) / ry;
    for (let x = sx; x <= ex; x++) {
      const nx = (x - cx) / rx;
      if (nx * nx + ny * ny <= 1.0) {
        const o = (y * buf.width + x) * 4;
        buf.data[o] = rgba[0];
        buf.data[o + 1] = rgba[1];
        buf.data[o + 2] = rgba[2];
        buf.data[o + 3] = rgba[3];
      }
    }
  }
}

function strokeEllipsePx(buf, cx, cy, rx, ry, thick, rgba) {
  const outerRx = rx + thick * 0.5;
  const outerRy = ry + thick * 0.5;
  const innerRx = Math.max(1, rx - thick * 0.5);
  const innerRy = Math.max(1, ry - thick * 0.5);
  const sx = Math.max(0, Math.floor(cx - outerRx - 1));
  const sy = Math.max(0, Math.floor(cy - outerRy - 1));
  const ex = Math.min(buf.width - 1, Math.ceil(cx + outerRx + 1));
  const ey = Math.min(buf.height - 1, Math.ceil(cy + outerRy + 1));
  for (let y = sy; y <= ey; y++) {
    const dy = y - cy;
    for (let x = sx; x <= ex; x++) {
      const dx = x - cx;
      const dOut = (dx * dx) / (outerRx * outerRx) + (dy * dy) / (outerRy * outerRy);
      const dIn = (dx * dx) / (innerRx * innerRx) + (dy * dy) / (innerRy * innerRy);
      if (dOut <= 1.0 && dIn >= 1.0) {
        const o = (y * buf.width + x) * 4;
        buf.data[o] = rgba[0];
        buf.data[o + 1] = rgba[1];
        buf.data[o + 2] = rgba[2];
        buf.data[o + 3] = rgba[3];
      }
    }
  }
}

function drawThickLinePx(buf, x0, y0, x1, y1, radius, rgba) {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    fillCirclePx(buf, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, radius, rgba);
  }
}

function fillStarPx(buf, cx, cy, rOuter, rInner, rgba) {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? rOuter : rInner;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  const sx = Math.max(0, Math.floor(cx - rOuter - 1));
  const sy = Math.max(0, Math.floor(cy - rOuter - 1));
  const ex = Math.min(buf.width - 1, Math.ceil(cx + rOuter + 1));
  const ey = Math.min(buf.height - 1, Math.ceil(cy + rOuter + 1));
  for (let y = sy; y <= ey; y++) {
    for (let x = sx; x <= ex; x++) {
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const xi = pts[i][0], yi = pts[i][1];
        const xj = pts[j][0], yj = pts[j][1];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
          inside = !inside;
        }
      }
      if (inside) setPixel(buf, x, y, rgba);
    }
  }
}

function contourBboxMm(poly) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of poly) {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
  }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

function signedAreaMm2(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p0 = poly[i];
    const p1 = poly[(i + 1) % poly.length];
    a += p0[0] * p1[1] - p1[0] * p0[1];
  }
  return a * 0.5;
}

/**
 * Build the mandatory 7-Sticker A4 sheet (210 x 297 mm at pxPerMm = 3 -> 630 x 891 px):
 *  Row 1: 1. Mèo (Cat + white chin + red mouth + floating star at 3.4 mm), 2. Phi hành gia (Astronaut)
 *  Row 2: 3. Trà sữa (Milk Tea + straw), 4. Gấu trúc (Panda thin-outlined white face + dark eyes + bamboo), 5. Túi Phúc (Lucky Bag)
 *  Row 3: 6. Xe thể thao (Sports Car + flag), 7. Corgi (white raised paw + pink pads + 2 hearts)
 */
export function buildSevenStickerA4Sheet({ transparent = false, pxPerMm = 3 } = {}) {
  const pageWmm = 210;
  const pageHmm = 297;
  const w = Math.round(pageWmm * pxPerMm);
  const h = Math.round(pageHmm * pxPerMm);
  const bg = transparent ? [0, 0, 0, 0] : [255, 255, 255, 255];
  const buf = createCanvasBuffer(w, h, bg);
  const mm = (v) => v * pxPerMm;

  const INK = [28, 28, 34, 255];
  const WHITE = [255, 255, 255, 255];

  // 1. Mèo (Cat): center (52, 52) mm, body + orange head + white chin + red mouth + floating star at exact 3.4 mm gap
  fillEllipsePx(buf, mm(52), mm(68), mm(20), mm(18), [245, 166, 72, 255]); // body
  fillCirclePx(buf, mm(52), mm(45), mm(20), [245, 166, 72, 255]); // head
  // ears
  fillCirclePx(buf, mm(37), mm(30), mm(7), [235, 145, 55, 255]);
  fillCirclePx(buf, mm(67), mm(30), mm(7), [235, 145, 55, 255]);
  // enclosed white chin + red mouth + dark outline around chin
  fillEllipsePx(buf, mm(52), mm(53), mm(12), mm(8), WHITE);
  strokeEllipsePx(buf, mm(52), mm(53), mm(12), mm(8), mm(1.1), [180, 100, 35, 255]);
  fillCirclePx(buf, mm(52), mm(54), mm(3), [225, 60, 75, 255]); // red mouth
  fillCirclePx(buf, mm(45), mm(42), mm(2.5), INK); // eyes
  fillCirclePx(buf, mm(59), mm(42), mm(2.5), INK);
  // floating star at exact 3.4 mm true boundary gap to the right of Cat head (head right edge = 72 mm -> star left edge = 75.4 mm -> cx = 79.4, r = 4.0)
  fillStarPx(buf, mm(79.4), mm(45), mm(4.0), mm(2.0), [250, 204, 21, 255]);

  // 2. Phi hành gia (Astronaut): center (152, 52) mm — helmet + wide shoulders/backpack + suit
  fillRectPx(buf, mm(134), mm(48), mm(36), mm(24), [148, 163, 184, 255]); // backpack & shoulders
  fillEllipsePx(buf, mm(152), mm(68), mm(18), mm(20), [225, 232, 240, 255]); // suit
  strokeEllipsePx(buf, mm(152), mm(68), mm(18), mm(20), mm(1.5), [51, 65, 85, 255]);
  fillCirclePx(buf, mm(152), mm(45), mm(19), [241, 245, 249, 255]); // helmet
  strokeEllipsePx(buf, mm(152), mm(45), mm(19), mm(19), mm(1.6), [51, 65, 85, 255]);
  fillEllipsePx(buf, mm(152), mm(45), mm(13), mm(10), [30, 58, 138, 255]); // dark blue visor

  // 3. Trà sữa (Milk Tea + straw): center (40, 148) mm
  drawThickLinePx(buf, mm(43), mm(112), mm(40), mm(132), mm(2.6), [236, 72, 153, 255]); // pink straw
  fillRectPx(buf, mm(22), mm(130), mm(36), mm(44), [217, 179, 130, 255]); // cup
  fillRectPx(buf, mm(20), mm(127), mm(40), mm(5), [168, 85, 247, 255]); // lid
  fillCirclePx(buf, mm(30), mm(167), mm(3), [45, 30, 20, 255]); // pearls
  fillCirclePx(buf, mm(40), mm(168), mm(3), [45, 30, 20, 255]);
  fillCirclePx(buf, mm(50), mm(167), mm(3), [45, 30, 20, 255]);

  // 4. Gấu trúc (Panda): center (105, 148) mm — thin dark-outlined white face + dark eye patches + ears + body + bamboo
  fillEllipsePx(buf, mm(105), mm(168), mm(18), mm(16), WHITE); // white belly
  strokeEllipsePx(buf, mm(105), mm(168), mm(18), mm(16), mm(1.4), INK);
  fillCirclePx(buf, mm(90), mm(126), mm(7.5), INK); // left black ear
  fillCirclePx(buf, mm(120), mm(126), mm(7.5), INK); // right black ear
  fillCirclePx(buf, mm(105), mm(142), mm(19), WHITE); // white head
  strokeEllipsePx(buf, mm(105), mm(142), mm(19), mm(19), mm(1.3), INK); // thin dark outline around white face
  fillEllipsePx(buf, mm(97), mm(141), mm(5.2), mm(4.2), INK); // left dark eye patch
  fillEllipsePx(buf, mm(113), mm(141), mm(5.2), mm(4.2), INK); // right dark eye patch
  fillCirclePx(buf, mm(105), mm(147), mm(2.5), INK); // nose
  drawThickLinePx(buf, mm(122), mm(174), mm(128), mm(134), mm(2.6), [22, 163, 74, 255]); // bamboo stalk

  // 5. Túi Phúc (Lucky Bag): center (168, 150) mm
  fillEllipsePx(buf, mm(168), mm(158), mm(21), mm(22), [220, 38, 38, 255]); // red pouch
  fillRectPx(buf, mm(158), mm(133), mm(20), mm(6), [245, 158, 11, 255]); // gold drawstring
  fillEllipsePx(buf, mm(168), mm(127), mm(12), mm(7), [220, 38, 38, 255]); // flared top
  fillCirclePx(buf, mm(168), mm(158), mm(9), [254, 240, 138, 255]); // gold medallion

  // 6. Xe thể thao (Sports Car + flag): center (56, 242) mm
  fillRectPx(buf, mm(22), mm(238), mm(68), mm(18), [239, 68, 68, 255]); // chassis
  fillEllipsePx(buf, mm(54), mm(236), mm(22), mm(11), [220, 38, 38, 255]); // roof
  fillEllipsePx(buf, mm(54), mm(236), mm(14), mm(6), [186, 230, 253, 255]); // windshield
  fillCirclePx(buf, mm(36), mm(256), mm(8), INK); // left wheel
  fillCirclePx(buf, mm(76), mm(256), mm(8), INK); // right wheel
  drawThickLinePx(buf, mm(80), mm(238), mm(85), mm(220), mm(1.4), INK); // flagpole
  fillRectPx(buf, mm(85), mm(220), mm(10), mm(7), [30, 41, 59, 255]); // flag

  // 7. Corgi: center (152, 242) mm — golden body + white raised paw + pink pads + 2 floating hearts
  fillEllipsePx(buf, mm(152), mm(252), mm(22), mm(18), [234, 154, 65, 255]); // body
  fillCirclePx(buf, mm(152), mm(231), mm(17), [234, 154, 65, 255]); // head
  fillCirclePx(buf, mm(139), mm(216), mm(6.5), [217, 119, 6, 255]); // ears
  fillCirclePx(buf, mm(165), mm(216), mm(6.5), [217, 119, 6, 255]);
  // white raised paw + pink pads (enclosed by thin outline)
  fillCirclePx(buf, mm(130), mm(240), mm(9), WHITE);
  strokeEllipsePx(buf, mm(130), mm(240), mm(9), mm(9), mm(1.3), [180, 100, 35, 255]);
  fillCirclePx(buf, mm(130), mm(241), mm(3), [244, 114, 182, 255]); // pink main pad
  fillCirclePx(buf, mm(127), mm(236), mm(1.4), [244, 114, 182, 255]); // toe pad
  fillCirclePx(buf, mm(133), mm(236), mm(1.4), [244, 114, 182, 255]); // toe pad
  // 2 floating hearts within 2.5 mm of Corgi head
  fillCirclePx(buf, mm(173.5), mm(222), mm(3.2), [244, 63, 94, 255]);
  fillCirclePx(buf, mm(176.0), mm(232), mm(2.8), [251, 113, 133, 255]);

  return { canvas: buf, pageWmm, pageHmm };
}

test('SP7-01: 7-stage module architecture, 0 Node-only imports / 0 Buffer., rollback switch & 17/17 LOCKED SHA-256', () => {
  const requiredModules = [
    'imagePreprocessor.js',
    'backgroundSegmenter.js',
    'objectGrouper.js',
    'outerContourExtractor.js',
    'contourValidator.js',
    'offsetAndBleedGenerator.js',
    'cutlineExporter.js',
    'index.js',
  ];
  for (const mod of requiredModules) {
    const full = path.join(PIPELINE_DIR, mod);
    assert.ok(fs.existsSync(full), `Missing pipeline module: ${mod}`);
  }

  const browserFiles = [
    ...requiredModules.map((m) => path.join(PIPELINE_DIR, m)),
    path.join(ENGINE_DIR, 'pngAlphaContourEngine.js'),
    path.join(ENGINE_DIR, 'contourEditHelpers.js'),
    path.join(ENGINE_DIR, 'pngPrepressPrintCutPipeline.js'),
  ];
  const forbiddenImportRe = /from\s+['"](?:node:)?(?:fs|path|crypto|zlib)['"]/;
  const forbiddenBufferRe = /\bBuffer\./;
  for (const f of browserFiles) {
    const src = fs.readFileSync(f, 'utf8');
    assert.equal(forbiddenImportRe.test(src), false, `Node-only import found in ${path.basename(f)}`);
    assert.equal(forbiddenBufferRe.test(src), false, `Buffer. usage found in ${path.basename(f)}`);
  }

  // Verify rollback switch (`useLegacyPngAlphaEngine: true`) vs default V3 pipeline
  const mini = createCanvasBuffer(160, 160, [0, 0, 0, 0]);
  fillCirclePx(mini, 80, 80, 48, [16, 185, 129, 255]);
  clearStickerPipelineBaseCache();
  const v3Res = extractSmoothPngAlphaContours(mini, 50, 50, { offsetMm: 1.0, bleedOffsetMm: 1.5 });
  const legacyRes = extractSmoothPngAlphaContours(mini, 50, 50, {
    offsetMm: 1.0,
    bleedOffsetMm: 1.5,
    useLegacyPngAlphaEngine: true,
  });
  assert.equal(v3Res.alphaEngineDiagnostics.version, PIPELINE_ENGINE_VERSION);
  assert.equal(legacyRes.alphaEngineDiagnostics.version, PNG_ALPHA_LEGACY_ENGINE_VERSION);
  assert.equal(v3Res.length, 1);
  assert.equal(legacyRes.length, 1);

  // Verify 17/17 LOCKED engine files SHA-256 unchanged
  for (const [file, expectedHash] of Object.entries(LOCKED_17)) {
    const actualHash = crypto.createHash('sha256').update(fs.readFileSync(path.join(ENGINE_DIR, file))).digest('hex');
    assert.equal(actualHash, expectedHash, `LOCKED file modified: ${file}`);
  }
});

test('SP7-02: Mandatory 7-Sticker A4 White-BG Borderless Sheet (autoSplitTouching false & true)', () => {
  const { canvas, pageWmm, pageHmm } = buildSevenStickerA4Sheet({ transparent: false, pxPerMm: 3 });

  for (const autoSplitTouching of [false, true]) {
    clearStickerPipelineBaseCache();
    const res = extractSmoothPngAlphaContours(canvas, pageWmm, pageHmm, {
      offsetMm: 1.5,
      bleedOffsetMm: 1.5,
      mergeGapMm: 0.35,
      autoSplitTouching,
    });

    assert.equal(res.length, 7, `Expected 7 stickers (autoSplitTouching=${autoSplitTouching}), got ${res.length}`);
    assert.equal(res.alphaEngineDiagnostics.segmentationMode, 'OPAQUE_WHITE_BG');
    assert.equal(res.alphaEngineDiagnostics.isPrintedDielineSheet, false);
    assert.equal(res.alphaEngineDiagnostics.totalHoles, 0, 'White-BG borderless sheet must have 0 false holes');

    // Verify #1 Mèo (index 0): 0 chin hole + merges 3.4 mm floating star (right edge reaches >= 82 mm)
    const catBox = contourBboxMm(res[0]);
    assert.equal(res[0].holesMm?.length || 0, 0, '#1 Cat must have 0 chin holes');
    assert.ok(catBox.maxX >= 82.0, `#1 Cat must merge 3.4mm star (expected maxX >= 82mm, got ${catBox.maxX.toFixed(2)})`);

    // Verify #4 Gấu trúc (index 3): wraps full head + ears + body + bamboo (w >= 40mm, h >= 58mm, 0 eye-only loops)
    const pandaBox = contourBboxMm(res[3]);
    assert.ok(pandaBox.w >= 40 && pandaBox.h >= 58, `#4 Panda must wrap full silhouette (got ${pandaBox.w.toFixed(1)}x${pandaBox.h.toFixed(1)}mm)`);

    // Verify #7 Corgi (index 6): wraps full white raised paw (minX <= 122) + 2 hearts (maxX >= 177)
    const corgiBox = contourBboxMm(res[6]);
    assert.ok(corgiBox.minX <= 122.0, `#7 Corgi must wrap white raised paw (got minX=${corgiBox.minX.toFixed(2)})`);
    assert.ok(corgiBox.maxX >= 177.0, `#7 Corgi must merge 2 hearts (got maxX=${corgiBox.maxX.toFixed(2)})`);
  }
});

test('SP7-03: Mandatory 7-Sticker A4 Transparent RGBA Sheet (7 contours, 0 false holes, 3.4 mm star merged)', () => {
  const { canvas, pageWmm, pageHmm } = buildSevenStickerA4Sheet({ transparent: true, pxPerMm: 3 });
  clearStickerPipelineBaseCache();
  const res = extractSmoothPngAlphaContours(canvas, pageWmm, pageHmm, {
    offsetMm: 1.5,
    bleedOffsetMm: 1.5,
    mergeGapMm: 0.35,
    autoSplitTouching: false,
  });

  assert.equal(res.length, 7, `Expected 7 transparent stickers, got ${res.length}`);
  assert.equal(res.alphaEngineDiagnostics.segmentationMode, 'ALPHA_CHANNEL');
  assert.equal(res.alphaEngineDiagnostics.hasTransparency, true);
  assert.equal(res.alphaEngineDiagnostics.totalHoles, 0);
  const catBox = contourBboxMm(res[0]);
  assert.ok(catBox.maxX >= 82.0, `Transparent #1 Cat must merge 3.4mm star (maxX=${catBox.maxX.toFixed(2)})`);
});

test('SP7-04: 7-Sticker Touching Printed-Dieline + Closed White Moat Sheet splits into exact 7', () => {
  const pageWmm = 210;
  const pageHmm = 297;
  const pxPerMm = 3;
  const buf = createCanvasBuffer(pageWmm * pxPerMm, pageHmm * pxPerMm, [255, 255, 255, 255]);
  const mm = (v) => v * pxPerMm;

  // 7 stickers arranged in 3 rows (2 + 3 + 2) whose 2px dark outer printed die-lines touch adjacent neighbors,
  // each backed inward by a 4mm closed white moat enclosing a colorful artwork core.
  const centers = [
    [68, 66], [134, 66],
    [42, 148], [105, 148], [168, 148],
    [68, 230], [134, 230],
  ];
  const palette = [
    [239, 68, 68, 255], [59, 130, 246, 255], [16, 185, 129, 255],
    [245, 158, 11, 255], [139, 92, 246, 255], [236, 72, 153, 255], [20, 184, 166, 255],
  ];
  const outerR = 34; // centers are 63-66mm apart -> outerR=34mm creates overlapping/touching dark borders
  // First draw all dark outer outlines + white moats so the moats stay clean inside each outline
  for (const [cx, cy] of centers) {
    fillCirclePx(buf, mm(cx), mm(cy), mm(outerR), [22, 22, 26, 255]);
  }
  for (const [cx, cy] of centers) {
    fillCirclePx(buf, mm(cx), mm(cy), mm(outerR - 0.8), [255, 255, 255, 255]);
  }
  // Re-stroke thin 1.5px dark border ring around each moat so shared seams have dark printed die-lines
  for (const [cx, cy] of centers) {
    strokeEllipsePx(buf, mm(cx), mm(cy), mm(outerR - 0.4), mm(outerR - 0.4), 1.8, [22, 22, 26, 255]);
  }
  // Draw colorful artwork cores separated from the dark outline by a >= 5mm white moat
  centers.forEach(([cx, cy], idx) => {
    fillCirclePx(buf, mm(cx), mm(cy), mm(22), palette[idx]);
  });

  clearStickerPipelineBaseCache();
  const res = extractSmoothPngAlphaContours(buf, pageWmm, pageHmm, {
    offsetMm: 0,
    bleedOffsetMm: 1.5,
    autoSplitTouching: true,
  });

  assert.equal(res.alphaEngineDiagnostics.isPrintedDielineSheet, true, 'Must detect printed-dieline sheet');
  assert.equal(res.length, 7, `Expected 7 split stickers on printed-dieline sheet, got ${res.length}`);
});

test('SP7-05: Opaque White A4 RGBA SMask Trap -> OPAQUE_WHITE_BG, wholeSheetWrapperDetected=false, extracts 3 stickers', () => {
  const pageWmm = 210;
  const pageHmm = 297;
  const pxPerMm = 2;
  const buf = createCanvasBuffer(pageWmm * pxPerMm, pageHmm * pxPerMm, [255, 255, 255, 255]);
  const mm = (v) => v * pxPerMm;

  // Draw 3 stickers inside
  fillCirclePx(buf, mm(55), mm(80), mm(24), [239, 68, 68, 255]);
  fillCirclePx(buf, mm(150), mm(80), mm(24), [59, 130, 246, 255]);
  fillCirclePx(buf, mm(105), mm(190), mm(28), [16, 185, 129, 255]);

  // Inject 36 isolated semi-transparent interior pixels (SMask trap) while 4 edges stay solid opaque white
  for (let i = 0; i < 36; i++) {
    setPixel(buf, mm(45) + (i % 6) * 2, mm(75) + Math.floor(i / 6) * 2, [239, 68, 68, 60]);
  }

  clearStickerPipelineBaseCache();
  const res = extractSmoothPngAlphaContours(buf, pageWmm, pageHmm, { offsetMm: 1.0, bleedOffsetMm: 1.5 });
  assert.equal(res.alphaEngineDiagnostics.segmentationMode, 'OPAQUE_WHITE_BG');
  assert.equal(res.alphaEngineDiagnostics.hasTransparency, false);
  assert.equal(res.validation?.wholeSheetWrapperDetected, false);
  assert.equal(res.length, 3, `Expected 3 individual stickers, got ${res.length}`);

  // Also verify QA inspection catches a true whole-sheet wrapper even when candidateRegionCount <= 1
  const fakeWholeSheet = [
    [
      [1, 1],
      [pageWmm - 1, 1],
      [pageWmm - 1, pageHmm - 1],
      [1, pageHmm - 1],
    ],
  ];
  fakeWholeSheet.alphaEngineDiagnostics = { candidateRegionCount: 1 };
  const qa = runPrepressQaInspection({
    contoursMm: fakeWholeSheet,
    bleedContoursMm: fakeWholeSheet,
    sheetWidthMm: pageWmm,
    sheetHeightMm: pageHmm,
  });
  assert.ok(
    qa.issues.some((iss) => iss.code === 'WHOLE_SHEET_CUT_WRAPPER'),
    'QA must flag WHOLE_SHEET_CUT_WRAPPER even when candidateRegionCount <= 1'
  );
});

test('SP7-06: Hierarchy & Hole Policy (White-BG Solid vs Manual Brush Erase vs Transparent Donut + depth=2 island)', () => {
  // (a) White-BG ring with enclosed white center -> 0 holes normally; 1 verified CCW hole when hasManualBrushErase=true
  const whiteRing = createCanvasBuffer(300, 300, [255, 255, 255, 255]);
  fillCirclePx(whiteRing, 150, 150, 105, [37, 99, 235, 255]);
  fillCirclePx(whiteRing, 150, 150, 50, [255, 255, 255, 255]); // enclosed white
  clearStickerPipelineBaseCache();
  const solidRes = extractSmoothPngAlphaContours(whiteRing, 100, 100, { offsetMm: 0.5, bleedOffsetMm: 1.5 });
  assert.equal(solidRes.length, 1);
  assert.equal(solidRes[0].holesMm?.length || 0, 0, 'Opaque white-BG must stay 100% solid (0 holes)');

  // Now punch alpha=0 in the enclosed white center simulating manual red erase brush
  const brushedRing = createCanvasBuffer(300, 300, [255, 255, 255, 255]);
  fillCirclePx(brushedRing, 150, 150, 105, [37, 99, 235, 255]);
  fillCirclePx(brushedRing, 150, 150, 48, [255, 255, 255, 0]); // manual brush erase -> alpha=0
  clearStickerPipelineBaseCache();
  const brushedRes = extractSmoothPngAlphaContours(brushedRing, 100, 100, {
    offsetMm: 0.5,
    bleedOffsetMm: 1.5,
    hasManualBrushErase: true,
  });
  assert.equal(brushedRes.length, 1);
  assert.equal(brushedRes[0].holesMm?.length || 0, 1, 'Manual brush erase on white-BG must extract 1 verified CCW hole');
  assert.ok(signedAreaMm2(brushedRes[0].holesMm[0]) < 0, 'Hole winding must be CCW (signedArea < 0)');

  // (b) Transparent PNG Donut with a depth=2 solid island inside a depth=1 transparent ring
  const donut = createCanvasBuffer(360, 360, [0, 0, 0, 0]);
  fillCirclePx(donut, 180, 180, 145, [16, 185, 129, 255]); // depth=0 outer ring
  fillCirclePx(donut, 180, 180, 95, [0, 0, 0, 0]); // depth=1 transparent ring hole
  fillCirclePx(donut, 180, 180, 42, [245, 158, 11, 255]); // depth=2 solid island >= minOuterAreaMm2
  clearStickerPipelineBaseCache();
  const donutRes = extractSmoothPngAlphaContours(donut, 120, 120, { offsetMm: 0.5, bleedOffsetMm: 1.0 });
  assert.equal(donutRes.length, 2, `Donut + depth=2 island must yield 2 outer contours (got ${donutRes.length})`);
  const outerRing = donutRes.find((c) => (c.holesMm?.length || 0) === 1);
  const innerIsland = donutRes.find((c) => (c.holesMm?.length || 0) === 0);
  assert.ok(outerRing, 'Outer donut ring must preserve its verified CCW ring hole');
  assert.ok(innerIsland, 'depth=2 solid island inside transparent ring must be promoted to an independent outer model');
  assert.ok(signedAreaMm2(outerRing) > 0, 'Outer loop must be CW (signedArea > 0)');
  assert.ok(signedAreaMm2(outerRing.holesMm[0]) < 0, 'Verified ring hole must be CCW (signedArea < 0)');
});

test('SP7-07: Separated Stage 6 Offset Matrix ({-0.5, 0, +0.5, +1.5, +2.5} mm), <25ms cache, compIdx stability & Debug RGBA', () => {
  const { canvas, pageWmm, pageHmm } = buildSevenStickerA4Sheet({ transparent: false, pxPerMm: 3 });
  clearStickerPipelineBaseCache();

  // Warm Stages 1-4 cache
  const warm = extractSmoothPngAlphaContours(canvas, pageWmm, pageHmm, {
    offsetMm: 0,
    bleedOffsetMm: 1.5,
    mergeGapMm: 0.35,
  });
  assert.equal(warm.length, 7);

  const offsets = [-0.5, 0, 0.5, 1.5, 2.5];
  for (const offsetMm of offsets) {
    const t0 = performance.now();
    const res = extractSmoothPngAlphaContours(canvas, pageWmm, pageHmm, {
      offsetMm,
      bleedOffsetMm: 1.5,
      mergeGapMm: 0.35,
    });
    const dt = performance.now() - t0;
    const st = res.alphaEngineDiagnostics.stageTimingsMs;
    assert.equal(res.length, 7, `offsetMm=${offsetMm} must return 7 contours`);
    assert.equal(res.validation.selfIntersections, 0, `offsetMm=${offsetMm} must have 0 selfIntersections`);
    assert.equal(res.validation.collisions.length, 0, `offsetMm=${offsetMm} must have 0 collisions`);
    assert.equal(st.stage1PreprocessMs, 0, `offsetMm=${offsetMm} must hit LRU cache (Stage 1 = 0ms)`);
    assert.equal(st.stage2SegmentMs, 0, `offsetMm=${offsetMm} must hit LRU cache (Stage 2 = 0ms)`);
    assert.equal(st.stage3GroupMs, 0, `offsetMm=${offsetMm} must hit LRU cache (Stage 3 = 0ms)`);
    assert.equal(st.stage4ExtractMs, 0, `offsetMm=${offsetMm} must hit LRU cache (Stage 4 = 0ms)`);
    assert.ok(st.stage6OffsetBleedMs / res.length < 25, `Cached Stage 6 per-sticker time for offsetMm=${offsetMm} was ${(st.stage6OffsetBleedMs / res.length).toFixed(2)}ms (expected < 25ms/sticker)`);
  }

  // Standalone single-sticker warm cached Stage 6 must run < 25 ms total
  const singleBuf = createCanvasBuffer(240, 240, [0, 0, 0, 0]);
  fillCirclePx(singleBuf, 120, 120, 75, [16, 185, 129, 255]);
  extractSmoothPngAlphaContours(singleBuf, 80, 80, { offsetMm: 0, bleedOffsetMm: 1.5 });
  const tSingle = performance.now();
  const singleCached = extractSmoothPngAlphaContours(singleBuf, 80, 80, { offsetMm: 1.5, bleedOffsetMm: 1.5 });
  const dtSingle = performance.now() - tSingle;
  assert.equal(singleCached.length, 1);
  assert.ok(dtSingle < 25, `Single-sticker warm cached Stage 6 took ${dtSingle.toFixed(2)}ms (expected < 25ms)`);

  // Verify perStickerOverrides: { 1: { hidden: true } } keeps compIdx of #3..#7 strictly stable
  const hiddenRes = extractSmoothPngAlphaContours(canvas, pageWmm, pageHmm, {
    offsetMm: 1.5,
    bleedOffsetMm: 1.5,
    mergeGapMm: 0.35,
    perStickerOverrides: { 1: { hidden: true } },
  });
  assert.equal(hiddenRes.length, 6);
  const compIds = hiddenRes.map((c) => c.compIdx);
  assert.deepEqual(compIds, [0, 2, 3, 4, 5, 6], `Expected stable compIdx [0,2,3,4,5,6], got ${JSON.stringify(compIds)}`);

  // Verify lazy Stage 7 Debug Overlay RGBA renderer
  assert.equal(typeof warm.alphaEngineDiagnostics.getDebugOverlayRgba, 'function');
  const debugRgba = warm.alphaEngineDiagnostics.getDebugOverlayRgba();
  assert.ok(debugRgba instanceof Uint8ClampedArray);
  assert.equal(debugRgba.length, canvas.width * canvas.height * 4);
  let nonZeroAlpha = 0;
  for (let i = 3; i < debugRgba.length; i += 4) {
    if (debugRgba[i] > 0) nonZeroAlpha++;
  }
  assert.ok(nonZeroAlpha > 1000, 'Debug RGBA must contain rendered mask and contour pixels');
  assert.equal(renderStickerPipelineDebugRgba(null).length, 0);
});

test('SP7-08: Real 7-sticker disk fixtures (fabrika_1055x1491.rgba & test_outline.bgra when readable)', (t) => {
  const scratchDir = 'C:/Users/ACER/.gemini/antigravity/brain/7e28e361-28c5-49ca-8ac2-cb029626689e/scratch';
  const fabrikaPath = path.join(scratchDir, 'fabrika_1055x1491.rgba');
  const outlinePath = path.join(scratchDir, 'test_outline.bgra');

  let canReadFabrika = false;
  try {
    fs.accessSync(fabrikaPath, fs.constants.R_OK);
    canReadFabrika = true;
  } catch {
    canReadFabrika = false;
  }

  if (!canReadFabrika) {
    t.diagnostic('External coordinator scratch fixtures not readable in sandbox — synthetic 7-sticker A4 suite covered in SP7-02..SP7-04.');
    return;
  }

  const raw = fs.readFileSync(fabrikaPath);
  const fabCanvas = { width: 1055, height: 1491, data: new Uint8ClampedArray(raw.buffer, raw.byteOffset, raw.byteLength) };
  clearStickerPipelineBaseCache();
  const fabRes = extractSmoothPngAlphaContours(fabCanvas, 210, 297, {
    offsetMm: 1.5,
    bleedOffsetMm: 1.5,
    autoSplitTouching: true,
  });
  assert.equal(fabRes.length, 7, `fabrika_1055x1491.rgba must extract 7/7 stickers (got ${fabRes.length})`);

  let canReadOutline = false;
  try {
    fs.accessSync(outlinePath, fs.constants.R_OK);
    canReadOutline = true;
  } catch {
    canReadOutline = false;
  }
  if (canReadOutline) {
    const rawO = fs.readFileSync(outlinePath);
    const [ow, oh] = rawO.length === 724 * 1024 * 4 ? [724, 1024] : [1055, 1491];
    const rgbaO = new Uint8ClampedArray(ow * oh * 4);
    for (let i = 0; i < ow * oh * 4; i += 4) {
      rgbaO[i] = rawO[i + 2];
      rgbaO[i + 1] = rawO[i + 1];
      rgbaO[i + 2] = rawO[i];
      rgbaO[i + 3] = rawO[i + 3];
    }
    const outlineCanvas = { width: ow, height: oh, data: rgbaO };
    clearStickerPipelineBaseCache();
    const outRes = extractSmoothPngAlphaContours(outlineCanvas, (ow / 300) * 25.4, (oh / 300) * 25.4, {
      offsetMm: 0,
      bleedOffsetMm: 1.5,
      autoSplitTouching: true,
    });
    assert.equal(outRes.alphaEngineDiagnostics.isPrintedDielineSheet, true);
    assert.equal(outRes.length, 7, `test_outline.bgra must split into 7 stickers (got ${outRes.length})`);
  }
});

test('SP7-09: Potrace/Illustrator-grade Black Silhouette -> Low-Node Smooth Bezier & Tilted Staircase Regularization', () => {
  // 1. Raster circle (R = 22mm at 4 px/mm) + 1.5mm offset -> minimal sweeping G1 Bezier nodes (<= 16 cmds) & zero shrinkage
  const W = 280;
  const H = 280;
  const pxPerMm = 4;
  const pageWmm = W / pxPerMm;
  const pageHmm = H / pxPerMm;
  const circleBuf = createCanvasBuffer(W, H, [0, 0, 0, 0]);
  fillCirclePx(circleBuf, 140, 140, 22 * pxPerMm, [30, 64, 175, 255]);

  clearStickerPipelineBaseCache();
  const cRes = extractSmoothPngAlphaContours(circleBuf, pageWmm, pageHmm, {
    offsetMm: 1.5,
    bleedOffsetMm: 1.5,
    simplifyMm: 0.18,
    cornerAngleDeg: 130, // Studio UI interior-angle convention (130° interior -> 50° deflection)
  });

  assert.equal(cRes.length, 1);
  assert.equal(cRes.validation.selfIntersections, 0);
  const cBox = contourBboxMm(cRes[0]);
  // Expected diameter = (22 + 1.5) * 2 = 47.0 mm (within sub-pixel tolerance <= 0.35 mm)
  assert.ok(Math.abs(cBox.w - 47.0) <= 0.35 && Math.abs(cBox.h - 47.0) <= 0.35, `Expected ~47.0mm circle cutline, got ${cBox.w.toFixed(2)}x${cBox.h.toFixed(2)}mm`);
  assert.ok(
    cRes[0].beziersMm.length <= 16,
    `Expected Illustrator-grade minimal Bezier anchor count (<= 16) on raster circle, got ${cRes[0].beziersMm.length}`
  );

  // 2. Tilted trapezoid / boba-cup silhouette with angled straight walls -> Potrace staircase regularizer eliminates pixel ripples
  const cupBuf = createCanvasBuffer(W, H, [0, 0, 0, 0]);
  for (let y = 56; y <= 224; y++) {
    const t = (y - 56) / (224 - 56);
    const xL = Math.round(84 + t * (108 - 84));
    const xR = Math.round(196 + t * (172 - 196));
    for (let x = xL; x <= xR; x++) {
      setPixel(cupBuf, x, y, [245, 158, 11, 255]);
    }
  }
  clearStickerPipelineBaseCache();
  const cupRes = extractSmoothPngAlphaContours(cupBuf, pageWmm, pageHmm, {
    offsetMm: 1.5,
    bleedOffsetMm: 1.5,
    simplifyMm: 0.18,
    cornerAngleDeg: 130,
  });
  assert.equal(cupRes.length, 1);
  assert.equal(cupRes.validation.selfIntersections, 0);
  const lineCount = cupRes[0].beziersMm.filter((cmd) => cmd.type === 'L').length;
  assert.ok(lineCount >= 4, `Expected >= 4 crisp straight 'L' segments on tilted cup walls, got ${lineCount}`);
  assert.ok(
    cupRes[0].beziersMm.length <= 22,
    `Expected clean low-node rounded trapezoid (<= 22 cmds, zero staircase bloat), got ${cupRes[0].beziersMm.length}`
  );
});
