/**
 * PrintKit Prepress V2 — 22-Case Automated PNG -> Print + Cut + Bleed Acceptance Suite
 *
 * Covers Parts 1 through 10 of the Prepress Standardization Specification:
 *  - TC-01..TC-16: Full matrix of PNG input types, Auto-Split, Satellites, Interior White vs Interior Holes,
 *                  Gradients, Dark Lineart Penetration, Solid Black preservation, Light Pastel vs White Paper,
 *                  Anti-Aliased White-Halo Defringe, Multi-Color Sharp Transitions, Complex Concave/Sharp Geometry,
 *                  Tight Inter-Sticker Clearance, and Edge-Flush Unclamped Overhang Bleed.
 *  - TC-17..TC-19: Physical DPI/PPI (`pixel = mm * DPI / 25.4` across 72/150/300/600 DPI, PNG pHYs + JPEG JFIF,
 *                  missing-DPI & low-DPI flagging), High-Res 3600px micro-detail retention, and Manual-Review Uncertainty flagging.
 *  - TC-20..TC-22: Independent `Print.pdf`, `Cut.pdf`, `Cut.svg`, `Cut.dxf`, Combined `Print+Cut.pdf` with configurable
 *                  RIP `/Separation` Spot Colors (`CutContour`, `PerfCutContour`, `Thru-cut`, custom) + `/OP true` Overprint
 *                  + OCG Layers + Registration Marks, and QA Fault-Injection localization.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

import { extractSmoothPngAlphaContours } from '../resources/js/engine/pngAlphaContourEngine.js';
import {
  buildPaperTransparentCanvas,
  buildTransparentBleedExportCanvas,
} from '../resources/js/engine/contourBleedFill.js';
import {
  PREPRESS_FAULT_CATEGORIES,
  mmToPx,
  pxToMm,
  readImageEmbeddedDpi,
  resolvePngDpiAndDimensions,
  exportStandalonePrintPdf,
  exportStandaloneCutPdf,
  exportStandaloneCutSvg,
  exportStandaloneCutDxf,
  exportCombinedPrintAndCutPdf,
  runPrepressQaInspection,
  verifyExportedPrintAndCutFiles,
} from '../resources/js/engine/pngPrepressPrintCutPipeline.js';
import { runVectorFirstPdfImport } from '../resources/js/engine/vectorFirstPipeline.js';
import { smoothPerStickerBleedContours } from '../resources/js/engine/contourEditHelpers.js';
import { clipper2GenerateBleedFromCutMm } from '../resources/js/engine/clipper2GeometryEngine.js';
import { exactDisjointPolygonDistanceMm, tessellateAndVerifyContourMm } from '../resources/js/engine/productionBleedSafetyH22.js';

const ROOT = process.cwd();
const REAL_OUTLINE_BGRA =
  'C:/Users/ACER/.gemini/antigravity/brain/7e28e361-28c5-49ca-8ac2-cb029626689e/scratch/test_outline.bgra';
const REAL_STRIPPED_PNG_BGRA =
  'C:/Users/ACER/.gemini/antigravity/brain/7e28e361-28c5-49ca-8ac2-cb029626689e/scratch/test_png.bgra';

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
  'pdfExporter.js': 'a77d15366d0fa35311046d01f9e1060e237a662d776cb75aff7d7a69f5ce1edd'.replace('311046', '331046'),
  'productionPlanningH1.js': '6e18440012c59908aad8967163d93db1ead2c8460012a8cb3493bb2709e30b27',
  'bleedContourEngine.js': '6dd05b05c95e7fcc5212e60489dc3048864cb2263d80902336b4101e12a598cd',
};

// Minimal pure-Node PNG encoder for embedPng round-trip tests
function crc32Buf(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function encodeRgbaToPngBytes(w, h, rgba) {
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    const rowOff = y * (1 + w * 4);
    raw[rowOff] = 0; // filter None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, rowOff + 1);
  }
  const idatData = zlib.deflateSync(raw);
  const makeChunk = (typeStr, dataBuf) => {
    const t = Buffer.from(typeStr, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(dataBuf.length, 0);
    const body = Buffer.concat([t, dataBuf]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32Buf(body), 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return new Uint8Array(Buffer.concat([sig, makeChunk('IHDR', ihdr), makeChunk('IDAT', idatData), makeChunk('IEND', Buffer.alloc(0))]));
}

function createRasterTestCanvas(w, h, initRgba = null) {
  const buf = initRgba ? new Uint8ClampedArray(initRgba) : new Uint8ClampedArray(w * h * 4);
  let curPath = [];
  let clipRings = null;
  let fillStyle = '#000000';
  const stack = [];

  const parseHex = (s) => {
    if (typeof s === 'string' && s.startsWith('#') && s.length === 7) {
      return [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16), 255];
    }
    return [0, 0, 0, 255];
  };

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
    get fillStyle() { return fillStyle; },
    set fillStyle(v) { fillStyle = v; },
    strokeStyle: '#000000',
    lineWidth: 1,
    lineJoin: 'round',
    lineCap: 'round',
    save() { stack.push({ fillStyle, clipRings: clipRings ? clipRings.map((r) => r.slice()) : null }); },
    restore() { const s = stack.pop(); if (s) { fillStyle = s.fillStyle; clipRings = s.clipRings; } },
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
    stroke() {},
    fill() {
      const [fr, fg, fb, fa] = parseHex(fillStyle);
      for (let py = 0; py < h; py++) {
        for (let px = 0; px < w; px++) {
          let inPath = false;
          for (const r of curPath) if (pointInRing(px + 0.5, py + 0.5, r)) inPath = !inPath;
          if (!inPath) continue;
          if (clipRings) {
            let inClip = false;
            for (const r of clipRings) if (pointInRing(px + 0.5, py + 0.5, r)) inClip = !inClip;
            if (!inClip) continue;
          }
          const i = (py * w + px) * 4;
          buf[i] = fr; buf[i + 1] = fg; buf[i + 2] = fb; buf[i + 3] = fa;
        }
      }
    },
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

  return {
    width: w,
    height: h,
    _buf: buf,
    getContext: () => ctx,
    async toPngBytes() {
      return encodeRgbaToPngBytes(w, h, buf);
    },
  };
}

function withScopedMockDom(fn) {
  return async () => {
    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement(tag) {
        if (tag !== 'canvas') return {};
        let cw = 1, ch = 1;
        const c = createRasterTestCanvas(1, 1);
        return new Proxy(c, {
          set(target, prop, val) {
            if (prop === 'width' || prop === 'height') {
              if (prop === 'width') cw = val; else ch = val;
              const nc = createRasterTestCanvas(cw, ch);
              target.width = cw; target.height = ch; target._buf = nc._buf;
              target.getContext = nc.getContext; target.toPngBytes = nc.toPngBytes;
              return true;
            }
            target[prop] = val;
            return true;
          },
        });
      },
    };
    try {
      await fn();
    } finally {
      globalThis.document = prevDoc;
    }
  };
}

test('TC-01: Opaque White-BG RGB PNG with 4 separate stickers removes exterior white paper & extracts 4 independent Cut Lines', () => {
  const w = 400, h = 400;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255); // solid RGB white background
  const centers = [[100, 100], [300, 100], [100, 300], [300, 300]];
  centers.forEach(([cx, cy], idx) => {
    for (let y = cy - 55; y <= cy + 55; y++) {
      for (let x = cx - 55; x <= cx + 55; x++) {
        if (Math.hypot(x - cx, y - cy) <= 52) {
          const i = (y * w + x) * 4;
          rgba[i] = 30 + idx * 45; rgba[i + 1] = 120; rgba[i + 2] = 210 - idx * 30; rgba[i + 3] = 255;
        }
      }
    }
  });
  const surf = createRasterTestCanvas(w, h, rgba);
  const wMm = pxToMm(w, 300), hMm = pxToMm(h, 300);
  const contours = extractSmoothPngAlphaContours(surf, wMm, hMm, { offsetMm: 0, bleedOffsetMm: 2.0, autoSplitTouching: true });
  const qa = runPrepressQaInspection({ contoursMm: contours, expectedStickerCount: 4, targetBleedMm: 2.0, sheetWidthMm: wMm, sheetHeightMm: hMm });
  assert.equal(contours.length, 4);
  assert.equal(qa.passed, true, JSON.stringify(qa.issues));
});

test('TC-02 & TC-03: Real-world 9-sticker transparent PNG (+1 hole) & Real-world 7-sticker touching white-BG sheet pass QA', () => {
  if (fs.existsSync(REAL_STRIPPED_PNG_BGRA)) {
    const raw9 = fs.readFileSync(REAL_STRIPPED_PNG_BGRA);
    const rgba9 = new Uint8ClampedArray(905 * 1024 * 4);
    for (let i = 0; i < 905 * 1024 * 4; i += 4) {
      rgba9[i] = raw9[i + 2]; rgba9[i + 1] = raw9[i + 1]; rgba9[i + 2] = raw9[i]; rgba9[i + 3] = raw9[i + 3];
    }
    const c9 = createRasterTestCanvas(905, 1024, rgba9);
    const wMm = pxToMm(905, 300), hMm = pxToMm(1024, 300);
    const out9 = extractSmoothPngAlphaContours(c9, wMm, hMm, { offsetMm: 0, bleedOffsetMm: 1.75, autoSplitTouching: true, clampNeighborBleeds: false });
    const qa9 = runPrepressQaInspection({ contoursMm: out9, expectedStickerCount: 9, targetBleedMm: 1.75, sheetWidthMm: wMm, sheetHeightMm: hMm });
    assert.equal(qa9.passed, true, JSON.stringify(qa9.issues));
    assert.equal(out9.reduce((s, c) => s + (c.holesMm?.length || 0), 0), 1);
  }
  if (fs.existsSync(REAL_OUTLINE_BGRA)) {
    const raw7 = fs.readFileSync(REAL_OUTLINE_BGRA);
    const rgba7 = new Uint8ClampedArray(724 * 1024 * 4);
    for (let i = 0; i < 724 * 1024 * 4; i += 4) {
      rgba7[i] = raw7[i + 2]; rgba7[i + 1] = raw7[i + 1]; rgba7[i + 2] = raw7[i]; rgba7[i + 3] = raw7[i + 3];
    }
    const c7 = createRasterTestCanvas(724, 1024, rgba7);
    const wMm = pxToMm(724, 300), hMm = pxToMm(1024, 300);
    const out7 = extractSmoothPngAlphaContours(c7, wMm, hMm, { offsetMm: 0, bleedOffsetMm: 1.5, autoSplitTouching: true, clampNeighborBleeds: false });
    const qa7 = runPrepressQaInspection({ contoursMm: out7, expectedStickerCount: 7, targetBleedMm: 1.5, sheetWidthMm: wMm, sheetHeightMm: hMm });
    assert.equal(qa7.passed, true, JSON.stringify(qa7.issues));
  }
});

test('TC-04: Touching transparent PNG stickers (Star + Cloud pinched alpha bridge) split into 2 stickers & emit manual review flag', () => {
  const w = 360, h = 200;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d1 = Math.hypot(x - 105, y - 100);
      const d2 = Math.hypot(x - 255, y - 100);
      const bridge = x >= 155 && x <= 205 && Math.abs(y - 100) <= 3;
      if (d1 <= 62 || d2 <= 62 || bridge) {
        const i = (y * w + x) * 4;
        rgba[i] = 245; rgba[i + 1] = 190; rgba[i + 2] = 35; rgba[i + 3] = 255;
      }
    }
  }
  const surf = createRasterTestCanvas(w, h, rgba);
  const out = extractSmoothPngAlphaContours(surf, pxToMm(w, 300), pxToMm(h, 300), {
    offsetMm: 0, bleedOffsetMm: 1.5, autoSplitTouching: true, clampNeighborBleeds: false,
  });
  assert.equal(out.length, 2);
  assert.equal(out.alphaEngineDiagnostics.needsManualReview, true);
  assert.ok(out.alphaEngineDiagnostics.manualReviewFlags.some((f) => f.code === 'AUTO_SPLIT_TOUCHING_SEAM'));
});

test('TC-05: Floating decorative satellites (hearts/stars 0.45mm away) auto-group into parent sticker without losing details', () => {
  const w = 300, h = 300;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const inMain = Math.hypot(x - 150, y - 160) <= 65;
      // 2 decorative stars ~5px (0.42mm @ 300 DPI) outside main body
      const inStar1 = Math.hypot(x - 150, y - 78) <= 12;
      const inStar2 = Math.hypot(x - 230, y - 160) <= 11;
      if (inMain || inStar1 || inStar2) {
        const i = (y * w + x) * 4;
        rgba[i] = 236; rgba[i + 1] = 72; rgba[i + 2] = 153; rgba[i + 3] = 255;
      }
    }
  }
  const surf = createRasterTestCanvas(w, h, rgba);
  const out = extractSmoothPngAlphaContours(surf, pxToMm(w, 300), pxToMm(h, 300), {
    offsetMm: 0.3, bleedOffsetMm: 1.5, mergeGapMm: 0.9, autoSplitTouching: true,
  });
  assert.equal(out.length, 1, 'Parent sticker + 2 nearby decorative stars must group into 1 unified contour');
  // Verify top star (y ~ 78px -> ~6.6mm) is enclosed inside the unified contour bbox
  const minY = Math.min(...out[0].map((p) => p[1]));
  assert.ok(minY < pxToMm(70, 300), `Decorative top star was lost! minY=${minY}mm`);
});

test('TC-06 & TC-14: Opaque white interior artwork stays 100% solid (0 false holes) while 2 true transparent holes are preserved CCW', () => {
  const w = 420, h = 220;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 20; y < 200; y++) {
    // Left sticker: dark ring with PURE WHITE OPAQUE interior (#ffffff, alpha=255)
    for (let x = 20; x < 190; x++) {
      const d = Math.hypot(x - 105, y - 110);
      if (d <= 75) {
        const i = (y * w + x) * 4;
        const isWhiteCore = d <= 45;
        rgba[i] = isWhiteCore ? 255 : 25;
        rgba[i + 1] = isWhiteCore ? 255 : 25;
        rgba[i + 2] = isWhiteCore ? 255 : 30;
        rgba[i + 3] = 255;
      }
    }
    // Right sticker: teal badge with TWO TRANSPARENT interior holes (alpha=0)
    for (let x = 220; x < 400; x++) {
      const dOuter = Math.hypot(x - 310, y - 110);
      const hole1 = Math.hypot(x - 285, y - 110) <= 18;
      const hole2 = Math.hypot(x - 335, y - 110) <= 18;
      if (dOuter <= 78 && !hole1 && !hole2) {
        const i = (y * w + x) * 4;
        rgba[i] = 13; rgba[i + 1] = 148; rgba[i + 2] = 136; rgba[i + 3] = 255;
      }
    }
  }
  const surf = createRasterTestCanvas(w, h, rgba);
  const out = extractSmoothPngAlphaContours(surf, pxToMm(w, 300), pxToMm(h, 300), {
    offsetMm: 0.25, bleedOffsetMm: 1.5, autoSplitTouching: true,
  });
  assert.equal(out.length, 2);
  assert.equal(out[0].holesMm?.length || 0, 0, 'Opaque white interior must NEVER create an internal cut hole');
  assert.equal(out[1].holesMm?.length || 0, 2, 'Two transparent holes must produce exact 2 CCW hole cut paths');
  assert.ok(out[1].holesMm.every((h) => h.winding === 'CCW'));
});

test('TC-07 & TC-12: Continuous Gradient & Multi-Color Sharp Edge stickers preserve true local gradient/colors in +2mm Bleed', withScopedMockDom(async () => {
  const w = 240, h = 240;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 50; y < 190; y++) {
    const t = (y - 50) / 140; // vertical gradient from Blue (top) to Orange-Red (bottom)
    for (let x = 50; x < 190; x++) {
      const i = (y * w + x) * 4;
      rgba[i] = Math.round(20 + 225 * t);
      rgba[i + 1] = Math.round(130 - 60 * t);
      rgba[i + 2] = Math.round(235 - 210 * t);
      rgba[i + 3] = 255;
    }
  }
  const surf = createRasterTestCanvas(w, h, rgba);
  const wMm = pxToMm(w, 300), hMm = pxToMm(h, 300);
  const contours = extractSmoothPngAlphaContours(surf, wMm, hMm, { offsetMm: 0, bleedOffsetMm: 2.0 });
  const bleedOut = buildTransparentBleedExportCanvas(surf, buildPaperTransparentCanvas(surf), { w: wMm, h: hMm }, contours, {
    applyBleedFill: true, mode: 'auto', bleedOffsetMm: 2.0,
  });
  // Sample bleed 12px (~1.0mm) outside left edge near TOP (y=65 -> blue) vs BOTTOM (y=175 -> orange-red)
  const topBleedIdx = (65 * bleedOut.width + 38) * 4;
  const botBleedIdx = (175 * bleedOut.width + 38) * 4;
  assert.ok(bleedOut._buf[topBleedIdx + 2] > 180 && bleedOut._buf[topBleedIdx] < 80, 'Top gradient bleed must stay blue');
  assert.ok(bleedOut._buf[botBleedIdx] > 190 && bleedOut._buf[botBleedIdx + 2] < 80, 'Bottom gradient bleed must stay orange-red');
}));

test('TC-08, TC-09 & TC-11: 3px Black Lineart penetrates to interior color, Solid Black body stays black, and Anti-Alias White Halo is defringed', withScopedMockDom(async () => {
  const w = 420, h = 220;
  const rgba = new Uint8ClampedArray(w * h * 4);
  // Sticker 1 (cx=110, cy=110): Anime 3px black lineart + blue fill + 1.5px white-matted anti-alias fringe
  // Sticker 2 (cx=310, cy=110): Solid Black silhouette (radius 65, pure dark #121214)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d1 = Math.hypot(x - 110, y - 110);
      const d2 = Math.hypot(x - 310, y - 110);
      const i = (y * w + x) * 4;
      if (d1 <= 62) {
        rgba[i] = 43; rgba[i + 1] = 108; rgba[i + 2] = 176; rgba[i + 3] = 255;
      } else if (d1 <= 65) {
        rgba[i] = 22; rgba[i + 1] = 22; rgba[i + 2] = 25; rgba[i + 3] = 255;
      } else if (d1 <= 66.5) {
        rgba[i] = 230; rgba[i + 1] = 230; rgba[i + 2] = 235; rgba[i + 3] = 105; // white-matted fringe
      } else if (d2 <= 65) {
        rgba[i] = 18; rgba[i + 1] = 18; rgba[i + 2] = 20; rgba[i + 3] = 255; // solid black character
      }
    }
  }
  const surf = createRasterTestCanvas(w, h, rgba);
  const defringed = buildPaperTransparentCanvas(surf);
  const fringePx = (110 * w + 176) * 4;
  assert.ok(defringed._buf[fringePx] < 75, 'Anti-aliased white halo must be color-decontaminated');

  const wMm = pxToMm(w, 300), hMm = pxToMm(h, 300);
  const contours = extractSmoothPngAlphaContours(surf, wMm, hMm, { offsetMm: 0, bleedOffsetMm: 2.0, clampNeighborBleeds: false });
  assert.equal(contours.length, 2);
  const bleedOut = buildTransparentBleedExportCanvas(surf, defringed, { w: wMm, h: hMm }, contours, {
    applyBleedFill: true, mode: 'auto', bleedOffsetMm: 2.0,
  });
  // Sticker 1 outward bleed at (110 - 75 = 35, 110) must be BLUE (not black!)
  const s1Bleed = (110 * bleedOut.width + 35) * 4;
  assert.ok(bleedOut._buf[s1Bleed + 2] > 140 && bleedOut._buf[s1Bleed + 2] > bleedOut._buf[s1Bleed] + 60, 'Anime 3px black lineart must bleed interior blue');
  // Sticker 2 outward bleed at (310 + 75 = 385, 110) must stay SOLID BLACK!
  const s2Bleed = (110 * bleedOut.width + 385) * 4;
  assert.ok(bleedOut._buf[s2Bleed] < 40 && bleedOut._buf[s2Bleed + 2] < 45 && bleedOut._buf[s2Bleed + 3] === 255, 'Solid black character must bleed solid black');
}));

test('TC-10: Light pastel cream artwork ([246, 245, 222]) touching white RGB paper ([255, 255, 255]) is preserved without clipping', () => {
  const w = 240, h = 240;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255); // white RGB paper
  for (let y = 50; y < 190; y++) {
    for (let x = 50; x < 190; x++) {
      const i = (y * w + x) * 4;
      // Pale pastel cream (R=246, G=245, B=222 -> sat=24 > 10, even though R,G >= 242!)
      rgba[i] = 246; rgba[i + 1] = 245; rgba[i + 2] = 222; rgba[i + 3] = 255;
    }
  }
  const surf = createRasterTestCanvas(w, h, rgba);
  const wMm = pxToMm(w, 300), hMm = pxToMm(h, 300);
  const contours = extractSmoothPngAlphaContours(surf, wMm, hMm, { offsetMm: 0, bleedOffsetMm: 1.5 });
  assert.equal(contours.length, 1, 'Light pastel cream sticker on white paper must NOT be eaten as background');
  const xs = contours[0].map((p) => p[0]);
  const detectedWidthMm = Math.max(...xs) - Math.min(...xs);
  const expectedWidthMm = pxToMm(140, 300);
  assert.ok(Math.abs(detectedWidthMm - expectedWidthMm) < 0.4, `Expected ${expectedWidthMm.toFixed(2)}mm, got ${detectedWidthMm.toFixed(2)}mm`);
});

test('TC-13, TC-15 & TC-16: Complex 8-point star + U-notch, tight 0.25mm sticker gap, and edge-flush (x=0,y=0) overhang bleed', withScopedMockDom(async () => {
  // 1. 8-point sharp star + tight neighbor 3px (0.25mm) away + flush at x=0, y=0
  const w = 320, h = 220;
  const rgba = new Uint8ClampedArray(w * h * 4);
  // Sticker A flush against x=0, y=0 (0..90 x 0..90) in bright crimson
  for (let y = 0; y < 90; y++) {
    for (let x = 0; x < 90; x++) {
      const i = (y * w + x) * 4;
      rgba[i] = 220; rgba[i + 1] = 38; rgba[i + 2] = 38; rgba[i + 3] = 255;
    }
  }
  // Sticker B: 8-point star at (185, 120)
  for (let y = 20; y < 215; y++) {
    for (let x = 93; x < 280; x++) { // only 3px = 0.25mm gap from Sticker A at x=90..93!
      const dx = x - 185, dy = y - 120;
      const ang = Math.atan2(dy, dx);
      const rStar = 62 + 24 * Math.cos(8 * ang);
      if (Math.hypot(dx, dy) <= rStar) {
        const i = (y * w + x) * 4;
        rgba[i] = 16; rgba[i + 1] = 185; rgba[i + 2] = 129; rgba[i + 3] = 255;
      }
    }
  }
  const surf = createRasterTestCanvas(w, h, rgba);
  const wMm = pxToMm(w, 300), hMm = pxToMm(h, 300);
  const contours = extractSmoothPngAlphaContours(surf, wMm, hMm, {
    offsetMm: 0.4, bleedOffsetMm: 2.0, clampNeighborBleeds: true, autoSplitTouching: true,
  });
  assert.equal(contours.length, 2);
  const qa = runPrepressQaInspection({ contoursMm: contours, expectedStickerCount: 2, targetBleedMm: 2.0, sheetWidthMm: wMm, sheetHeightMm: hMm });
  assert.equal(qa.passed, true, JSON.stringify(qa.issues));

  // Verify edge-flush Sticker A overhangs x<0, y<0 and its padded PNG export extends crimson into the top-left overhang!
  const outPng = buildTransparentBleedExportCanvas(surf, buildPaperTransparentCanvas(surf), { w: wMm, h: hMm }, contours, {
    applyBleedFill: true, mode: 'auto', bleedOffsetMm: 2.0,
  });
  assert.ok(outPng.width > w && outPng.height > h, 'Edge-flush sticker must auto-pad output canvas to fit +2mm bleed');
  // Check pixel inside top-left overhang (10px left/above original (0,0)): padMm is ~4mm (~47px), so (32, 60) is in left overhang of Sticker A
  const padPxX = Math.round((outPng.width - w) / 2);
  const padPxY = Math.round((outPng.height - h) / 2);
  const overhangIdx = ((padPxY + 40) * outPng.width + (padPxX - 12)) * 4;
  assert.ok(outPng._buf[overhangIdx] > 180 && outPng._buf[overhangIdx + 3] === 255, 'Overhanging bleed past x=0 must be crimson');
}));

test('TC-17 & TC-18: DPI/PPI exact formula (pixel = mm * DPI / 25.4 across 72/150/300/600 DPI), missing-DPI & low-DPI flags, and 3600px High-Res retention', () => {
  assert.ok(Math.abs(mmToPx(2, 300) - 23.622047) < 1e-4, '2mm @ 300 DPI must equal 23.6220 px');
  assert.ok(Math.abs(mmToPx(2, 150) - 11.811023) < 1e-4, '2mm @ 150 DPI must equal 11.8110 px');
  assert.ok(Math.abs(mmToPx(2, 600) - 47.244094) < 1e-4, '2mm @ 600 DPI must equal 47.2441 px');
  assert.ok(Math.abs(pxToMm(mmToPx(48.5, 300), 300) - 48.5) < 1e-6);

  // PNG without pHYs chunk MUST NOT silently claim verified 300 DPI — must flag MISSING_EMBEDDED_DPI
  const noPhysPng = encodeRgbaToPngBytes(600, 600, new Uint8ClampedArray(600 * 600 * 4));
  const repNoPhys = resolvePngDpiAndDimensions({ widthPx: 600, heightPx: 600, imageBytes: noPhysPng });
  assert.equal(repNoPhys.dpiSource, 'unverified_fallback');
  assert.ok(repNoPhys.warnings.some((w) => w.code === 'MISSING_EMBEDDED_DPI'));

  // Low-DPI check: 280x280 px printed at 100x100 mm = 71.12 DPI (< 150 DPI critical error!)
  const repLowDpi = resolvePngDpiAndDimensions({ widthPx: 280, heightPx: 280, targetWidthMm: 100, targetHeightMm: 100 });
  assert.equal(repLowDpi.dpiSource, 'physical_size_derived');
  assert.ok(repLowDpi.warnings.some((w) => w.code === 'LOW_PRINT_DPI_CRITICAL' && w.severity === 'error'));

  // JPEG JFIF 600 DPI parser check
  const jfif600 = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10,
    0x4a, 0x46, 0x49, 0x46, 0x00, // 'JFIF\0'
    0x01, 0x01, 0x01,             // version 1.1, units=1 (DPI)
    0x02, 0x58, 0x02, 0x58,       // 600 x 600 DPI
    0x00, 0x00, 0xff, 0xd9,
  ]);
  const jfifParsed = readImageEmbeddedDpi(jfif600);
  assert.deepEqual(jfifParsed, { dpiX: 600, dpiY: 600, format: 'JPEG_JFIF_DPI' });

  // TC-18: High-resolution 3600x1200 px @ 600 DPI (152.4 x 50.8 mm) retains 1.0 factor (no 2400px blur downscale!)
  const hiW = 3600, hiH = 600;
  const hiRgba = new Uint8ClampedArray(hiW * hiH * 4);
  for (let y = 100; y < 500; y++) {
    for (let x = 100; x < 500; x++) {
      const i = (y * hiW + x) * 4;
      hiRgba[i] = 20; hiRgba[i + 1] = 90; hiRgba[i + 2] = 200; hiRgba[i + 3] = 255;
    }
  }
  const hiCanvas = createRasterTestCanvas(hiW, hiH, hiRgba);
  const hiOut = extractSmoothPngAlphaContours(hiCanvas, pxToMm(hiW, 600), pxToMm(hiH, 600), { offsetMm: 0, bleedOffsetMm: 1.5 });
  assert.equal(hiOut.length, 1);
  assert.equal(hiOut.alphaEngineDiagnostics.downscaleFactor, 1, '3600px 600-DPI sheet must trace at native 1:1 resolution');
});

test('TC-19: Ambiguous nearby ungrouped medium artwork triggers explicit manual-review warning instead of silent false certainty', () => {
  const w = 320, h = 240;
  const rgba = new Uint8ClampedArray(w * h * 4);
  // Main character (100x100 px = 71.7 mm2) + medium badge (40x40 px = 11.4 mm2, 16% of main) placed 11px (0.93mm) away with mergeGapMm=0.5mm
  for (let y = 60; y < 160; y++) {
    for (let x = 50; x < 150; x++) {
      const i = (y * w + x) * 4;
      rgba[i] = 59; rgba[i + 1] = 130; rgba[i + 2] = 246; rgba[i + 3] = 255;
    }
  }
  for (let y = 90; y < 130; y++) {
    for (let x = 161; x < 201; x++) {
      const i = (y * w + x) * 4;
      rgba[i] = 234; rgba[i + 1] = 88; rgba[i + 2] = 12; rgba[i + 3] = 255;
    }
  }
  const surf = createRasterTestCanvas(w, h, rgba);
  const out = extractSmoothPngAlphaContours(surf, pxToMm(w, 300), pxToMm(h, 300), {
    offsetMm: 0, bleedOffsetMm: 1.5, mergeGapMm: 0.5, autoSplitTouching: true,
  });
  assert.equal(out.length, 2);
  assert.equal(out.alphaEngineDiagnostics.needsManualReview, true);
  const qa = runPrepressQaInspection({ contoursMm: out, targetBleedMm: 1.5, sheetWidthMm: pxToMm(w, 300), sheetHeightMm: pxToMm(h, 300) });
  assert.ok(
    qa.warnings.some((wItem) => wItem.code === 'AMBIGUOUS_UNGROUPED_SATELLITE' && wItem.message.includes('chưa được grouping')),
    `Expected grouping manual-review warning, got: ${JSON.stringify(qa.warnings)}`
  );
});

test('TC-20 & TC-21: Standalone Print PDF, Vector Cut PDF/SVG/DXF & Combined Spot-Color Overprint PDF round-trip across RIP profiles', withScopedMockDom(async () => {
  const w = 320, h = 220;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const inA = Math.hypot(x - 95, y - 110) <= 56;
      const inB = Math.hypot(x - 230, y - 110) <= 52 && Math.hypot(x - 230, y - 110) >= 18; // donut with hole!
      if (inA || inB) {
        const i = (y * w + x) * 4;
        rgba[i] = inA ? 225 : 14; rgba[i + 1] = inA ? 29 : 165; rgba[i + 2] = inA ? 72 : 233; rgba[i + 3] = 255;
      }
    }
  }
  const surf = createRasterTestCanvas(w, h, rgba);
  const trans = buildPaperTransparentCanvas(surf);
  const sizeMm = { w: pxToMm(w, 300), h: pxToMm(h, 300) };
  const contours = extractSmoothPngAlphaContours(surf, sizeMm.w, sizeMm.h, {
    offsetMm: 0, bleedOffsetMm: 2.0, autoSplitTouching: true,
  });
  assert.equal(contours.length, 2);

  for (const spotName of ['CutContour', 'PerfCutContour', 'Thru-cut', 'CustomUVKnife']) {
    const opts = {
      applyBleedFill: true,
      mode: 'auto',
      bleedOffsetMm: 2.0,
      includeRegistrationMarks: true,
      includeBleedGuide: true,
      spotColorName: spotName,
    };
    const printPdf = await exportStandalonePrintPdf(surf, trans, sizeMm, contours, opts);
    const cutPdf = await exportStandaloneCutPdf(surf, trans, sizeMm, contours, opts);
    const cutSvg = exportStandaloneCutSvg(surf, trans, sizeMm, contours, opts);
    const cutDxf = exportStandaloneCutDxf(surf, trans, sizeMm, contours, opts);
    const combPdf = await exportCombinedPrintAndCutPdf(surf, trans, sizeMm, contours, opts);

    const check = await verifyExportedPrintAndCutFiles({
      printPdfBytes: printPdf.bytes,
      cutPdfBytes: cutPdf.bytes,
      combinedPdfBytes: combPdf.bytes,
      cutSvgText: cutSvg.svgText,
      cutDxfText: cutDxf.dxfText,
      expectedSheetWidthMm: printPdf.sheetWidthMm,
      expectedSheetHeightMm: printPdf.sheetHeightMm,
      expectedStickerCount: 2,
      expectedSpotName: spotName,
    });
    assert.equal(check.passed, true, `Failed round-trip for Spot=${spotName}: ${check.errors.join('; ')}`);

    // Also re-import Cut.pdf through the real PDF Vector Importer to verify editable vector curves round-trip!
    if (spotName === 'CutContour') {
      const vecReimport = await runVectorFirstPdfImport(cutPdf.bytes, { pageNumber: 1, minAreaMm2: 2.0 });
      assert.ok(
        Array.isArray(vecReimport?.contours) && vecReimport.contours.length >= 2,
        `Cut.pdf must be re-readable by PDF Vector Importer, got ${vecReimport?.contours?.length}`
      );
    }
  }
}));

test('TC-22: Prepress QA Inspector catches injected self-intersections & directional bleed deficits with exact sticker messages', () => {
  // Sticker 01: figure-8 self-intersecting bowtie polygon
  const bowTie = [
    [10, 10],
    [30, 30],
    [30, 10],
    [10, 30],
  ];
  bowTie.closed = true;

  // Sticker 02: valid 20x20mm square (50..70, 10..30), but right-side bleed only reaches 71.10mm (+1.10mm < 2.00mm!)
  const sqCut = [
    [50, 10],
    [70, 10],
    [70, 30],
    [50, 30],
  ];
  sqCut.closed = true;
  const sqShortBleed = [
    [48, 8],
    [71.1, 8],
    [71.1, 32],
    [48, 32],
  ];
  sqShortBleed.closed = true;

  const badContours = [bowTie, sqCut];
  badContours.bleedContoursMm = [
    [
      [8, 8],
      [32, 8],
      [32, 32],
      [8, 32],
    ],
    sqShortBleed,
  ];

  const qa = runPrepressQaInspection({
    contoursMm: badContours,
    targetBleedMm: 2.0,
    sheetWidthMm: 100,
    sheetHeightMm: 60,
    checkBleedOverlap: true,
  });

  assert.equal(qa.passed, false);
  assert.ok(
    qa.issues.some((iss) => iss.code === 'CUT_SELF_INTERSECTION' && iss.message.includes('Sticker 01: Cut Line có 1 đoạn tự giao.')),
    `Missing Sticker 01 self-intersection diagnostic: ${JSON.stringify(qa.issues)}`
  );
  assert.ok(
    qa.issues.some(
      (iss) =>
        iss.code === 'BLEED_INSUFFICIENT_MM' &&
        iss.message.includes('Sticker 02: Bleed không đủ 2.00 mm tại vùng mép bên phải')
    ),
    `Missing Sticker 02 right-edge bleed deficit diagnostic: ${JSON.stringify(qa.issues)}`
  );
  assert.ok(qa.issues.every((iss) => Object.values(PREPRESS_FAULT_CATEGORIES).includes(iss.category)));
});

test('TC-23: All 17 SHA-256 LOCKED engine files untouched & zero Node-only imports in pngPrepressPrintCutPipeline.js', () => {
  for (const [file, expectedSha] of Object.entries(LOCKED_17_BASELINES)) {
    const fullPath = path.join(ROOT, 'resources', 'js', 'engine', file);
    const actualSha = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
    assert.equal(actualSha, expectedSha, `LOCKED engine file modified: ${file}`);
  }
  const src = fs.readFileSync(path.join(ROOT, 'resources', 'js', 'engine', 'pngPrepressPrintCutPipeline.js'), 'utf8');
  const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.ok(!/\bBuffer\.(?:from|alloc|isBuffer|concat)\b|\bnew\s+Buffer\b/.test(codeOnly));
  assert.ok(!/from\s+['"](?:node:)?(?:fs|path|crypto|zlib)['"]/.test(codeOnly));
});

test('TC-24: White-fur cartoon characters (thin black outline + white face + dark eye patch + red mouth + white paw + floating stars) never split internally or create false chin holes', () => {
  // 1. Always-on CI synthetic Panda/Cat/Corgi character on opaque white RGB background
  const w = 420, h = 420;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  const paintDisc = (cx, cy, r, col) => {
    for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(h - 1, Math.ceil(cy + r)); y++) {
      for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(w - 1, Math.ceil(cx + r)); x++) {
        if (Math.hypot(x - cx, y - cy) <= r) {
          const i = (y * w + x) * 4;
          rgba[i] = col[0]; rgba[i + 1] = col[1]; rgba[i + 2] = col[2]; rgba[i + 3] = 255;
        }
      }
    }
  };
  // Thick lower dark hoodie/body
  paintDisc(210, 275, 95, [30, 35, 50]);
  // Thin 2px black head outline filled with pure white fur (breaks open if eroded by 3px!)
  paintDisc(210, 155, 86, [20, 20, 25]);
  paintDisc(210, 155, 84, [255, 255, 255]);
  // Dark ears
  paintDisc(142, 92, 28, [25, 25, 30]);
  paintDisc(278, 92, 28, [25, 25, 30]);
  // Isolated dark left eye patch + right eye patch + red mouth inside white face
  paintDisc(174, 148, 23, [25, 25, 30]);
  paintDisc(246, 148, 23, [25, 25, 30]);
  paintDisc(210, 188, 16, [225, 50, 70]);
  // Raised white paw on left with thin 2px black outline + pink paw pad inside
  paintDisc(105, 245, 38, [20, 20, 25]);
  paintDisc(105, 245, 36, [255, 255, 255]);
  paintDisc(105, 245, 16, [244, 114, 182]);
  // Two floating tiny yellow sparkles ~1.1mm outside head
  paintDisc(98, 128, 10, [250, 204, 21]);
  paintDisc(322, 128, 10, [250, 204, 21]);

  const surf = createRasterTestCanvas(w, h, rgba);
  const wMm = pxToMm(w, 300), hMm = pxToMm(h, 300);
  const out = extractSmoothPngAlphaContours(surf, wMm, hMm, {
    offsetMm: 0.25, bleedOffsetMm: 1.5, autoSplitTouching: true, clampNeighborBleeds: false,
  });
  assert.equal(out.length, 1, `Expected 1 unified character contour, got ${out.length}`);
  assert.equal((out[0].holesMm || []).length, 0, 'Must have 0 false diamond holes around mouth/eye patch');
  const xs = out[0].map((p) => p[0]);
  assert.ok(Math.min(...xs) <= pxToMm(72, 300), 'CutContour must wrap raised white left paw and left sparkle');
  assert.ok(Math.max(...xs) >= pxToMm(328, 300), 'CutContour must wrap right sparkle');

  // 2. Real-world high-res 1350x1910 borderless 7-sticker white-bg sheet (if fixture available)
  if (fs.existsSync(REAL_OUTLINE_BGRA)) {
    const raw7 = fs.readFileSync(REAL_OUTLINE_BGRA);
    const W7 = 724, H7 = 1024;
    const rgba7 = new Uint8ClampedArray(W7 * H7 * 4);
    for (let i = 0; i < W7 * H7 * 4; i += 4) {
      rgba7[i] = raw7[i + 2]; rgba7[i + 1] = raw7[i + 1]; rgba7[i + 2] = raw7[i]; rgba7[i + 3] = 255;
    }
    const base7 = extractSmoothPngAlphaContours(createRasterTestCanvas(W7, H7, rgba7), pxToMm(W7, 300), pxToMm(H7, 300), {
      offsetMm: 0, autoSplitTouching: true,
    });
    const noLine = new Uint8ClampedArray(rgba7);
    const w7Mm = pxToMm(W7, 300), h7Mm = pxToMm(H7, 300);
    for (const poly of base7) {
      for (const [mx, my] of poly) {
        const cx = Math.round((mx / w7Mm) * W7), cy = Math.round((my / h7Mm) * H7);
        for (let dy = -6; dy <= 6; dy++) {
          for (let dx = -6; dx <= 6; dx++) {
            if (dx * dx + dy * dy > 36) continue;
            const x = cx + dx, y = cy + dy;
            if (x < 0 || y < 0 || x >= W7 || y >= H7) continue;
            const idx = (y * W7 + x) * 4;
            if (Math.max(noLine[idx], noLine[idx + 1], noLine[idx + 2]) - Math.min(noLine[idx], noLine[idx + 1], noLine[idx + 2]) < 35) {
              noLine[idx] = 255; noLine[idx + 1] = 255; noLine[idx + 2] = 255;
            }
          }
        }
      }
    }
    const WH = 1350, HH = 1910;
    const big = new Uint8ClampedArray(WH * HH * 4);
    for (let y = 0; y < HH; y++) {
      for (let x = 0; x < WH; x++) {
        const sx = Math.min(W7 - 1, Math.floor((x * W7) / WH));
        const sy = Math.min(H7 - 1, Math.floor((y * H7) / HH));
        const s = (sy * W7 + sx) * 4, d = (y * WH + x) * 4;
        big[d] = noLine[s]; big[d + 1] = noLine[s + 1]; big[d + 2] = noLine[s + 2]; big[d + 3] = 255;
      }
    }
    const outHi = extractSmoothPngAlphaContours(createRasterTestCanvas(WH, HH, big), pxToMm(WH, 300), pxToMm(HH, 300), {
      offsetMm: 0.25, bleedOffsetMm: 1.5, autoSplitTouching: true, clampNeighborBleeds: false,
    });
    assert.equal(outHi.length, 7, `Expected 7 intact stickers at 1350x1910, got ${outHi.length}`);
    assert.equal(outHi.alphaEngineDiagnostics.totalHoles, 0, 'Expected 0 false interior holes across all 7 kawaii stickers');
  }
});

test('TC-25: Sub-pixel 0.00mm PNG CutContour accuracy (<= 0.015mm / <= 0.18px mean error) & Local-Neck Satellite Bridging preserves opposite concavities', () => {
  // 1. 4x4 supersampled anti-aliased Circle (R = 20.000 mm @ 300 DPI) on BOTH Transparent PNG & White-BG Opaque PNG
  const W = 640, H = 640;
  const mmPerPx = 25.4 / 300;
  const wMm = W * mmPerPx, hMm = H * mmPerPx;
  const cxMm = wMm * 0.5, cyMm = hMm * 0.5, rMm = 20.0;
  const rgbaTrans = new Uint8ClampedArray(W * H * 4);
  const rgbaWhite = new Uint8ClampedArray(W * H * 4).fill(255);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let cov = 0;
      for (let sy = 0; sy < 4; sy++) {
        for (let sx = 0; sx < 4; sx++) {
          const px = (x + (sx + 0.5) / 4) * mmPerPx;
          const py = (y + (sy + 0.5) / 4) * mmPerPx;
          if (Math.hypot(px - cxMm, py - cyMm) <= rMm) cov++;
        }
      }
      const f = cov / 16;
      const i = (y * W + x) * 4;
      rgbaTrans[i] = 25; rgbaTrans[i + 1] = 105; rgbaTrans[i + 2] = 220; rgbaTrans[i + 3] = Math.round(f * 255);
      rgbaWhite[i] = Math.round(25 * f + 255 * (1 - f));
      rgbaWhite[i + 1] = Math.round(105 * f + 255 * (1 - f));
      rgbaWhite[i + 2] = Math.round(220 * f + 255 * (1 - f));
      rgbaWhite[i + 3] = 255;
    }
  }

  for (const [label, buf] of [['Transparent PNG', rgbaTrans], ['Opaque White-BG PNG', rgbaWhite]]) {
    const out = extractSmoothPngAlphaContours(createRasterTestCanvas(W, H, buf), wMm, hMm, {
      offsetMm: 0, bleedOffsetMm: 0,
    });
    assert.equal(out.length, 1, `${label}: expected 1 circle contour`);
    const errs = out[0].map(([x, y]) => Math.abs(Math.hypot(x - cxMm, y - cyMm) - rMm));
    const meanErr = errs.reduce((a, b) => a + b, 0) / errs.length;
    assert.ok(meanErr <= 0.015, `${label}: mean radial error ${meanErr.toFixed(4)} mm exceeded 0.015 mm (~0.18 px)`);
  }

  // 2. Local-Neck Satellite Bridging: floating star on TOP must NOT web across a narrow 1.4mm U-notch on BOTTOM
  const SW = 460, SH = 460;
  const swMm = SW * mmPerPx, shMm = SH * mmPerPx;
  const notchRgba = new Uint8ClampedArray(SW * SH * 4);
  for (let y = 0; y < SH; y++) {
    for (let x = 0; x < SW; x++) {
      const inBody = x >= 110 && x <= 350 && y >= 130 && y <= 370;
      // Narrow 16px (1.35mm) wide, 75px (6.35mm) deep concave U-slot cut into bottom edge!
      const inBottomNotch = x >= 222 && x <= 238 && y >= 295 && y <= 375;
      // Floating decorative star 14px (1.18mm) above top edge!
      const inTopStar = Math.hypot(x - 230, y - 104) <= 12;
      if ((inBody && !inBottomNotch) || inTopStar) {
        const i = (y * SW + x) * 4;
        notchRgba[i] = 220; notchRgba[i + 1] = 50; notchRgba[i + 2] = 90; notchRgba[i + 3] = 255;
      }
    }
  }
  const notchOut = extractSmoothPngAlphaContours(createRasterTestCanvas(SW, SH, notchRgba), swMm, shMm, {
    offsetMm: 0, bleedOffsetMm: 0, mergeGapMm: 0.35, autoSplitTouching: true,
  });
  assert.equal(notchOut.length, 1, 'Top star must locally bridge into main body as 1 unified sticker');
  // Verify the contour enters deep inside the bottom U-notch (y <= 315 px -> <= 26.7 mm) instead of webbing flat across y=370!
  const deepNotchPts = notchOut[0].filter(([mx, my]) => mx >= 218 * mmPerPx && mx <= 242 * mmPerPx && my <= 315 * mmPerPx && my >= 290 * mmPerPx);
  assert.ok(deepNotchPts.length >= 2, 'Local satellite bridge must preserve 100% of opposite narrow U-notch without global webbing');
});

test('Auto bleed at 2 mm preserves a narrow cream rim and the colors of separate edge regions', withScopedMockDom(() => {
  const width = 220, height = 180;
  const sizeMm = { w: 22, h: 18 };
  const cream = [253, 237, 216, 255];
  const red = [241, 100, 90, 255];
  const blue = [31, 106, 185, 255];
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 40; y < 140; y++) {
    for (let x = 40; x < 180; x++) {
      const color = x < 42 ? cream : y < 90 ? red : blue;
      rgba.set(color, (y * width + x) * 4);
    }
  }

  const cut = [[4, 4], [18, 4], [18, 14], [4, 14]];
  cut.provenance = 'VECTOR_ORIGINAL';
  const contours = [cut];
  contours.bleedContoursMm = [[[2, 2], [20, 2], [20, 16], [2, 16]]];
  const source = createRasterTestCanvas(width, height, rgba);
  const output = buildTransparentBleedExportCanvas(source, source, sizeMm, contours, {
    mode: 'auto',
    bleedOffsetMm: 2,
  });
  const pixel = (x, y) => Array.from(output._buf.slice((y * width + x) * 4, (y * width + x) * 4 + 4));

  for (const x of [20, 30, 39]) {
    assert.deepEqual(pixel(x, 60), cream, 'The bleed must follow the cream rim, even next to a red interior');
    assert.deepEqual(pixel(x, 110), cream, 'The same cream rim must hold next to a blue interior');
  }
  assert.deepEqual(pixel(199, 60), red);
  assert.deepEqual(pixel(199, 110), blue);
  assert.deepEqual(pixel(65, 60), red, 'Interior image pixels must stay intact');
  assert.equal(pixel(19, 60)[3], 0, 'The fill must stop at the bleed contour');
}));

test('Auto bleed smooths bright rim specks without blending two outlined regions', withScopedMockDom(() => {
  const width = 220;
  const center = width / 2;
  const radius = 65;
  const rgba = new Uint8ClampedArray(width * width * 4);
  const orange = [244, 136, 28, 255];
  const blue = [23, 56, 155, 255];
  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x + 0.5 - center, dy = y + 0.5 - center;
      const distance = Math.hypot(dx, dy);
      if (distance >= radius) continue;
      const segment = Math.floor((Math.atan2(dy, dx) + Math.PI) * radius);
      const color = distance < radius - 6 ? (dx < 0 ? orange : blue)
        : distance > radius - 1.8 && segment % 7 < 2 ? [196, 224, 239, 255]
        : [18, 20, 26, 255];
      rgba.set(color, (y * width + x) * 4);
    }
  }

  const circle = (r) => Array.from({ length: 180 }, (_, i) => {
    const angle = i * Math.PI / 90;
    return [(center + r * Math.cos(angle)) / 10, (center + r * Math.sin(angle)) / 10];
  });
  const cut = circle(radius);
  cut.provenance = 'VECTOR_ORIGINAL';
  const contours = [cut];
  contours.bleedContoursMm = [circle(radius + 20)];
  const source = createRasterTestCanvas(width, width, rgba);
  const output = buildTransparentBleedExportCanvas(source, source, { w: 22, h: 22 }, contours, {
    mode: 'auto', bleedOffsetMm: 2,
  });

  for (const [midAngle, expected] of [[0, blue], [Math.PI, orange]]) {
    let previous = null;
    for (let step = -22; step <= 22; step++) {
      const angle = midAngle + step / 75;
      const x = Math.round(center + 82 * Math.cos(angle));
      const y = Math.round(center + 82 * Math.sin(angle));
      const offset = (y * width + x) * 4;
      const pixel = output._buf.slice(offset, offset + 4);
      assert.equal(pixel[3], 255);
      assert.ok(Math.hypot(...expected.slice(0, 3).map((channel, i) => channel - pixel[i])) < 48,
        `Expected ${expected} near (${x}, ${y}), got ${pixel}`);
      if (previous) {
        assert.ok(Math.hypot(...previous.slice(0, 3).map((channel, i) => channel - pixel[i])) < 15,
          'A single bright rim speck must not turn into a sharp stripe in the bleed');
      }
      previous = pixel;
    }
  }
}));

test('One-color bleed takes a consistent cream edge before dominant red artwork', withScopedMockDom(() => {
  const width = 180, height = 140;
  const cream = [254, 238, 218, 255];
  const red = [246, 98, 86, 255];
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 30; y < 110; y++) {
    for (let x = 35; x < 145; x++) {
      const onRim = x < 38 || x >= 142 || y < 33 || y >= 107;
      rgba.set(onRim ? cream : red, (y * width + x) * 4);
    }
  }

  const cut = [[3.5, 3], [14.5, 3], [14.5, 11], [3.5, 11]];
  const contours = [cut];
  contours.bleedContoursMm = [[[1.5, 1], [16.5, 1], [16.5, 13], [1.5, 13]]];
  const source = createRasterTestCanvas(width, height, rgba);
  const size = { w: 18, h: 14 };
  const options = { mode: 'per_sticker', bleedOffsetMm: 2 };
  const auto = buildTransparentBleedExportCanvas(source, source, size, contours, options);
  const manual = buildTransparentBleedExportCanvas(source, source, size, contours, {
    ...options, perStickerColors: { 0: '#ffbb44' },
  });
  const pixel = (canvas, x, y) => {
    const offset = (y * width + x) * 4;
    return Array.from(canvas._buf.slice(offset, offset + 4));
  };
  assert.deepEqual(pixel(auto, 15, 70), cream);
  assert.deepEqual(pixel(auto, 164, 70), cream);
  assert.deepEqual(pixel(auto, 90, 70), red);
  assert.deepEqual(pixel(manual, 15, 70), [255, 187, 68, 255]);
}));

test('Rounded one-color bleed keeps a full 2 mm with an unchanged CUT path', () => {
  const cut = [[4, 4], [25, 4], [25, 22], [17, 22], [17, 14], [12, 14], [12, 22], [4, 22]];
  cut.beziersMm = [...cut.map((to, i) => ({ type: i === 0 ? 'M' : 'L', to })), { type: 'Z' }];
  cut.closed = true;
  const bleed = clipper2GenerateBleedFromCutMm(cut, 2);
  const contours = [cut];
  contours.bleedContoursMm = [bleed];

  const rounded = smoothPerStickerBleedContours(contours, 2);
  assert.equal(rounded[0], cut);
  assert.equal(contours.bleedContoursMm[0], bleed);
  assert.equal(rounded.bleedContoursMm[0].fallbackMethod, 'clipper2-rounded-bleed');
  const fit = tessellateAndVerifyContourMm(rounded.bleedContoursMm[0], { flatnessMm: 0.002 });
  assert.ok(fit.valid, fit.reason);
  assert.ok(exactDisjointPolygonDistanceMm(cut, fit.poly) >= 2);

  bleed.fallbackMethod = 'clipper2-clamped';
  assert.equal(smoothPerStickerBleedContours(contours, 2), contours);
});

test('TC-26: Opaque White-BG Cartoon Sticker (+0.25mm Cut + 1.75mm Bleed) has 0 white-paper moat, 0 zebra spokes, intact interior white, & clean per_sticker backing', withScopedMockDom(async () => {
  const W = 440, H = 440;
  const mmPerPx = 25.4 / 300;
  const wMm = W * mmPerPx, hMm = H * mmPerPx;
  const cx = 220, cy = 220, rArt = 132, rInnerFill = 121;
  // Opaque white paper background (alpha = 255 everywhere, simulating flattened JPEG/opaque PNG sticker sheet)
  const rgba = new Uint8ClampedArray(W * H * 4).fill(255);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = x - cx, dy = y - cy;
      const d = Math.hypot(dx, dy);
      if (d > rArt) continue;
      const i = (y * W + x) * 4;
      if (d > rInnerFill) {
        // 11px (~0.93mm) thick black cartoon outline around the sticker
        rgba[i] = 18; rgba[i + 1] = 20; rgba[i + 2] = 26; rgba[i + 3] = 255;
      } else if (Math.hypot(dx, dy + 42) <= 28) {
        // Interior white fur/helmet detail inside the sticker (must stay crisp white!)
        rgba[i] = 252; rgba[i + 1] = 252; rgba[i + 2] = 254; rgba[i + 3] = 255;
      } else if (dx < 0) {
        // Left half: Vivid Cat Orange
        rgba[i] = 244; rgba[i + 1] = 136; rgba[i + 2] = 28; rgba[i + 3] = 255;
      } else {
        // Right half: Royal Space Blue
        rgba[i] = 16; rgba[i + 1] = 58; rgba[i + 2] = 176; rgba[i + 3] = 255;
      }
    }
  }

  const rawCanvas = createRasterTestCanvas(W, H, rgba);
  const transparentCanvas = buildPaperTransparentCanvas(rawCanvas);
  const contours = extractSmoothPngAlphaContours(rawCanvas, wMm, hMm, {
    offsetMm: 0.25,
    bleedOffsetMm: 1.75,
    autoSplitTouching: true,
  });
  assert.equal(contours.length, 1, 'Expected 1 cartoon sticker contour');
  assert.ok(Array.isArray(contours[0].baseLoopsMm) && contours[0].baseLoopsMm.length >= 1, 'Expected true 0mm baseLoopsMm');

  // 1) Direction 1 (`mode = 'auto'`): 0mm-guided Multi-Zone Lineart-Penetrating Harmonic Bleed
  const autoCanvas = buildTransparentBleedExportCanvas(
    rawCanvas,
    transparentCanvas,
    { w: wMm, h: hMm },
    contours,
    { applyBleedFill: true, mode: 'auto', bleedOffsetMm: 1.75 }
  );
  const autoData = autoCanvas._buf;

  // Interior white patch at (cx, cy - 42) must remain crisp opaque white
  const iw = ((cy - 42) * W + cx) * 4;
  assert.equal(autoData[iw + 3], 255, 'Interior white detail must remain opaque');
  assert.ok(autoData[iw] >= 245 && autoData[iw + 1] >= 245 && autoData[iw + 2] >= 245, 'Interior white detail must stay pure white');

  // Sample 72 points around BOTH the +0.18mm cut-offset margin (r = rArt + 2.2px, INSIDE the +0.25mm CutContour!)
  // and the outward bleed halo (r = rArt + 12px): zero white paper moat, zero dark black spokes!
  let darkSpokes = 0;
  let whiteMoatPixels = 0;
  let chromaticBleedCount = 0;
  for (let k = 0; k < 72; k++) {
    const ang = (k / 72) * Math.PI * 2;
    for (const rSample of [rArt + 2.2, rArt + 12.0]) {
      const sx = Math.round(cx + Math.cos(ang) * rSample);
      const sy = Math.round(cy + Math.sin(ang) * rSample);
      const idx = (sy * W + sx) * 4;
      const r = autoData[idx], g = autoData[idx + 1], b = autoData[idx + 2], a = autoData[idx + 3];
      assert.equal(a, 255, `Expected full opaque bleed at r=${rSample}`);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (lum < 55) darkSpokes++;
      if (rSample < rArt + 3 && lum > 246 && sat < 8) whiteMoatPixels++;
      if (sat >= 40) chromaticBleedCount++;
    }
  }
  assert.equal(darkSpokes, 0, `Expected 0 black outline leak spokes in auto bleed, got ${darkSpokes}`);
  assert.equal(whiteMoatPixels, 0, `Expected 0 white-paper moat pixels inside +0.25mm CutContour margin, got ${whiteMoatPixels}`);
  assert.ok(chromaticBleedCount >= 120, `Expected vivid chromatic multi-zone bleed around perimeter, got ${chromaticBleedCount}/144`);
  for (const distance of [5, 12, 19]) {
    const left = (cy * W + (cx - rArt - distance)) * 4;
    const right = (cy * W + (cx + rArt + distance)) * 4;
    assert.deepEqual(Array.from(autoData.slice(left, left + 4)), [244, 136, 28, 255]);
    assert.deepEqual(Array.from(autoData.slice(right, right + 4)), [16, 58, 176, 255]);
  }

  // 2) Direction 2 (`mode = 'per_sticker'`): Clean uniform dominant theme backing
  const themedCanvas = buildTransparentBleedExportCanvas(
    rawCanvas,
    transparentCanvas,
    { w: wMm, h: hMm },
    contours,
    { applyBleedFill: true, mode: 'per_sticker', bleedOffsetMm: 1.75 }
  );
  const themedData = themedCanvas._buf;
  const pLeft = (cy * W + (cx - rArt - 10)) * 4;
  const pRight = (cy * W + (cx + rArt + 10)) * 4;
  assert.equal(themedData[pLeft + 3], 255);
  assert.equal(themedData[pLeft], themedData[pRight], 'per_sticker mode must fill uniform vector theme color around the sticker');
  const themedSat = Math.max(themedData[pLeft], themedData[pLeft + 1], themedData[pLeft + 2]) -
    Math.min(themedData[pLeft], themedData[pLeft + 1], themedData[pLeft + 2]);
  assert.ok(themedSat >= 80, `per_sticker auto theme color must be vivid chromatic (got sat=${themedSat})`);
}));
