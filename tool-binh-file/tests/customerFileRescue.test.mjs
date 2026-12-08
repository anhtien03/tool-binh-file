import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  PDFDocument,
  PDFName,
  PDFArray,
  PDFRawStream,
  decodePDFRawStream,
  degrees,
  rgb,
} from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

import {
  MM_TO_PT,
  detectInkBoundingBoxFromRgba,
  applyAutoTrimBoxesToPdf,
  detectDistinctStickerIslandsFromRgba,
  exportSplitStickerSheetPdf,
} from '../resources/js/engine/customerFileRescueEngine.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const FILE_PREP_PATH = path.join(ROOT, 'resources', 'js', 'components', 'FilePrepStudio.jsx');
const ENGINE_PATH = path.join(ROOT, 'resources', 'js', 'engine', 'customerFileRescueEngine.js');

function createRgbaBuffer(width, height, [r, g, b, a] = [255, 255, 255, 255]) {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const off = i * 4;
    buf[off] = r;
    buf[off + 1] = g;
    buf[off + 2] = b;
    buf[off + 3] = a;
  }
  return buf;
}

function fillRectPx(buf, width, height, x0, y0, w, h, [r, g, b, a] = [20, 30, 40, 255]) {
  const xStart = Math.max(0, Math.floor(x0));
  const yStart = Math.max(0, Math.floor(y0));
  const xEnd = Math.min(width, Math.floor(x0 + w));
  const yEnd = Math.min(height, Math.floor(y0 + h));
  for (let y = yStart; y < yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      const off = (y * width + x) * 4;
      buf[off] = r;
      buf[off + 1] = g;
      buf[off + 2] = b;
      buf[off + 3] = a;
    }
  }
}

function fillRotatedRectPx(
  buf,
  width,
  height,
  cxPx,
  cyPx,
  halfW,
  halfH,
  ccwAngleDeg,
  rgba = [15, 110, 80, 255]
) {
  // Positive ccwAngleDeg in PDF (Y-up) corresponds to -ccwAngleDeg in screen Y-down
  const radScreen = (-ccwAngleDeg * Math.PI) / 180;
  const cosA = Math.cos(radScreen);
  const sinA = Math.sin(radScreen);
  const bound = Math.ceil(Math.hypot(halfW, halfH)) + 2;
  for (
    let y = Math.max(0, Math.floor(cyPx - bound));
    y <= Math.min(height - 1, Math.ceil(cyPx + bound));
    y++
  ) {
    for (
      let x = Math.max(0, Math.floor(cxPx - bound));
      x <= Math.min(width - 1, Math.ceil(cxPx + bound));
      x++
    ) {
      const dx = x + 0.5 - cxPx;
      const dy = y + 0.5 - cyPx;
      const ux = dx * cosA + dy * sinA;
      const uy = -dx * sinA + dy * cosA;
      if (Math.abs(ux) <= halfW && Math.abs(uy) <= halfH) {
        const off = (y * width + x) * 4;
        buf[off] = rgba[0];
        buf[off + 1] = rgba[1];
        buf[off + 2] = rgba[2];
        buf[off + 3] = rgba[3];
      }
    }
  }
}

/* ============================================================================
 * Pure-Node `pdfjs-dist` Software Vector Rasterizer (Full CTM + Form XObject
 * `/Matrix` & `/BBox` Clipping + Page `CropBox ∩ MediaBox` & `/Rotate` Replay!)
 * ============================================================================ */
function multiplyMatrix2d(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMatrix2d(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function parseHexOrRgb(col) {
  if (typeof col === 'string' && col.startsWith('#')) {
    const clean = col.slice(1);
    const full =
      clean.length === 3
        ? clean
            .split('')
            .map((c) => c + c)
            .join('')
        : clean;
    return [
      parseInt(full.slice(0, 2), 16) || 0,
      parseInt(full.slice(2, 4), 16) || 0,
      parseInt(full.slice(4, 6), 16) || 0,
    ];
  }
  if (Array.isArray(col) && col.length >= 3) {
    const scale = col[0] <= 1 && col[1] <= 1 && col[2] <= 1 ? 255 : 1;
    return [
      Math.round(col[0] * scale),
      Math.round(col[1] * scale),
      Math.round(col[2] * scale),
    ];
  }
  return [20, 30, 40];
}

// Clip arbitrary polygon against a convex polygon (Sutherland-Hodgman)
function clipPolygonByConvex(subjectPoly, clipPoly) {
  if (subjectPoly.length < 3 || clipPoly.length < 3) return [];
  // Determine winding sign of clipPoly
  let signedArea2 = 0;
  for (let i = 0; i < clipPoly.length; i++) {
    const a = clipPoly[i];
    const b = clipPoly[(i + 1) % clipPoly.length];
    signedArea2 += a[0] * b[1] - b[0] * a[1];
  }
  const orient = signedArea2 >= 0 ? 1 : -1;

  let output = subjectPoly;
  for (let i = 0; i < clipPoly.length; i++) {
    const edgeA = clipPoly[i];
    const edgeB = clipPoly[(i + 1) % clipPoly.length];
    const ex = edgeB[0] - edgeA[0];
    const ey = edgeB[1] - edgeA[1];
    const inside = (pt) => orient * (ex * (pt[1] - edgeA[1]) - ey * (pt[0] - edgeA[0])) >= -1e-7;
    const intersect = (p1, p2) => {
      const dx = p2[0] - p1[0];
      const dy = p2[1] - p1[1];
      const denom = ex * dy - ey * dx;
      if (Math.abs(denom) < 1e-12) return p1;
      const t = (ex * (edgeA[1] - p1[1]) - ey * (edgeA[0] - p1[0])) / denom;
      return [p1[0] + t * dx, p1[1] + t * dy];
    };

    const input = output;
    output = [];
    if (input.length === 0) break;
    let prev = input[input.length - 1];
    let prevIn = inside(prev);
    for (const curr of input) {
      const currIn = inside(curr);
      if (currIn) {
        if (!prevIn) output.push(intersect(prev, curr));
        output.push(curr);
      } else if (prevIn) {
        output.push(intersect(prev, curr));
      }
      prev = curr;
      prevIn = currIn;
    }
  }
  return output;
}

function pointInPolygon(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const hit = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

function rasterizePolygonRgba(buf, width, height, poly, [r, g, b]) {
  if (poly.length < 3) return;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (const [x, y] of poly) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const x0 = Math.max(0, Math.floor(minX));
  const y0 = Math.max(0, Math.floor(minY));
  const x1 = Math.min(width - 1, Math.ceil(maxX));
  const y1 = Math.min(height - 1, Math.ceil(maxY));
  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      if (pointInPolygon(px + 0.5, py + 0.5, poly)) {
        const off = (py * width + px) * 4;
        buf[off] = r;
        buf[off + 1] = g;
        buf[off + 2] = b;
        buf[off + 3] = 255;
      }
    }
  }
}

/**
 * Render a PDF page using `pdfjs-dist` (`getViewport` + `getOperatorList`),
 * honoring `CropBox ∩ MediaBox`, `/Rotate`, Form XObject `/Matrix`, and `/BBox` clipping.
 */
async function renderPdfPageViaPdfJs(pdfBytes, pageNum = 1, pxPerMm = 2.0) {
  const scale = pxPerMm / MM_TO_PT;
  const loadingTask = pdfjsLib.getDocument({ data: Uint8Array.from(pdfBytes) });
  const pdf = await loadingTask.promise;
  try {
    const page = await pdf.getPage(pageNum);
    const vp1 = page.getViewport({ scale: 1.0 });
    const vp = page.getViewport({ scale });
    const width = Math.max(1, Math.round(vp.width));
    const height = Math.max(1, Math.round(vp.height));
    const pageWidthMm = Math.round((vp1.width / MM_TO_PT) * 100) / 100;
    const pageHeightMm = Math.round((vp1.height / MM_TO_PT) * 100) / 100;
    const data = createRgbaBuffer(width, height, [255, 255, 255, 255]);

    const ops = await page.getOperatorList();
    const { OPS } = pdfjsLib;

    let state = {
      ctm: Array.from(vp.transform),
      fillRgb: [0, 0, 0],
      clipPolys: [
        [
          [0, 0],
          [width, 0],
          [width, height],
          [0, height],
        ],
      ],
    };
    const stack = [];
    const pushState = () => {
      stack.push({
        ctm: state.ctm.slice(),
        fillRgb: state.fillRgb.slice(),
        clipPolys: state.clipPolys.slice(),
      });
    };
    const popState = () => {
      if (stack.length > 0) state = stack.pop();
    };

    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i];
      const args = ops.argsArray[i];

      if (fn === OPS.save) {
        pushState();
      } else if (fn === OPS.restore) {
        popState();
      } else if (fn === OPS.transform) {
        state.ctm = multiplyMatrix2d(state.ctm, Array.from(args));
      } else if (fn === OPS.setFillRGBColor) {
        state.fillRgb = parseHexOrRgb(args[0]);
      } else if (fn === OPS.paintFormXObjectBegin) {
        pushState();
        const [matrix, bbox] = args;
        if (matrix && matrix.length === 6) {
          state.ctm = multiplyMatrix2d(state.ctm, Array.from(matrix));
        }
        if (bbox && bbox.length === 4) {
          const [bx0, by0, bx1, by1] = Array.from(bbox);
          const minBx = Math.min(bx0, bx1);
          const maxBx = Math.max(bx0, bx1);
          const minBy = Math.min(by0, by1);
          const maxBy = Math.max(by0, by1);
          const formClipPoly = [
            applyMatrix2d(state.ctm, minBx, minBy),
            applyMatrix2d(state.ctm, maxBx, minBy),
            applyMatrix2d(state.ctm, maxBx, maxBy),
            applyMatrix2d(state.ctm, minBx, maxBy),
          ];
          state.clipPolys = [...state.clipPolys, formClipPoly];
        }
      } else if (fn === OPS.paintFormXObjectEnd) {
        popState();
      } else if (fn === OPS.constructPath) {
        const paintOp = args[0];
        const drawBuf = args[1]?.[0];
        if (!drawBuf) continue;

        const subpaths = [];
        let curPoly = [];
        let k = 0;
        const arr = Array.from(drawBuf);
        while (k < arr.length) {
          const cmd = arr[k++];
          if (cmd === 0) {
            if (curPoly.length >= 3) subpaths.push(curPoly);
            curPoly = [applyMatrix2d(state.ctm, arr[k], arr[k + 1])];
            k += 2;
          } else if (cmd === 1) {
            curPoly.push(applyMatrix2d(state.ctm, arr[k], arr[k + 1]));
            k += 2;
          } else if (cmd === 2) {
            curPoly.push(applyMatrix2d(state.ctm, arr[k + 4], arr[k + 5]));
            k += 6;
          } else if (cmd === 3) {
            curPoly.push(applyMatrix2d(state.ctm, arr[k + 2], arr[k + 3]));
            k += 4;
          } else if (cmd === 4) {
            if (curPoly.length >= 3) subpaths.push(curPoly);
            curPoly = [];
          } else {
            break;
          }
        }
        if (curPoly.length >= 3) subpaths.push(curPoly);

        const isFill =
          paintOp === OPS.fill ||
          paintOp === OPS.eoFill ||
          paintOp === OPS.fillStroke ||
          paintOp === OPS.eoFillStroke ||
          paintOp === OPS.closeFillStroke ||
          paintOp === OPS.closeEOFillStroke;

        if (isFill) {
          for (const poly of subpaths) {
            let clipped = poly;
            for (const cp of state.clipPolys) {
              clipped = clipPolygonByConvex(clipped, cp);
              if (clipped.length < 3) break;
            }
            if (clipped.length >= 3) {
              rasterizePolygonRgba(data, width, height, clipped, state.fillRgb);
            }
          }
        }
      }
    }

    return {
      data,
      width,
      height,
      pageWidthMm,
      pageHeightMm,
    };
  } finally {
    if (typeof pdf.destroy === 'function') {
      await pdf.destroy();
    } else if (typeof loadingTask.destroy === 'function') {
      await loadingTask.destroy();
    }
  }
}

function decodePageContentStreamText(pdfDoc, page) {
  const contentsRef = page.node.get(PDFName.of('Contents'));
  if (!contentsRef) return '';
  const cObj = pdfDoc.context.lookup(contentsRef);
  const decodeOne = (s) =>
    s instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(s).decode()).toString('utf8') : '';
  if (cObj instanceof PDFArray) {
    const parts = [];
    for (let i = 0; i < cObj.size(); i++) {
      parts.push(decodeOne(pdfDoc.context.lookup(cObj.get(i))));
    }
    return parts.join('\n');
  }
  return decodeOne(cObj);
}

test('CFR-01: detectInkBoundingBoxFromRgba measures exact mm margins on 200x300 buffer and ignores 1px corner dust', () => {
  const width = 200;
  const height = 300;
  const data = createRgbaBuffer(width, height, [255, 255, 255, 255]);

  // Isolated 1px corner dust speck at (0, 0) and (199, 299) -> must be ignored!
  fillRectPx(data, width, height, 0, 0, 1, 1, [0, 0, 0, 255]);
  fillRectPx(data, width, height, 199, 299, 1, 1, [10, 10, 10, 255]);

  // Dark artwork rectangle: x in [24..164), y in [35..245) on 200x300 mm page (1 px = 1 mm)
  fillRectPx(data, width, height, 24, 35, 140, 210, [18, 25, 38, 255]);

  const tight = detectInkBoundingBoxFromRgba({
    data,
    width,
    height,
    pageWidthMm: 200,
    pageHeightMm: 300,
    marginPaddingMm: 0,
  });

  assert.equal(tight.found, true);
  assert.equal(tight.xMm, 24);
  assert.equal(tight.yMm, 35);
  assert.equal(tight.widthMm, 140);
  assert.equal(tight.heightMm, 210);
  assert.equal(tight.trimLeftMm, 24);
  assert.equal(tight.trimRightMm, 36);
  assert.equal(tight.trimTopMm, 35);
  assert.equal(tight.trimBottomMm, 55);

  // With marginPaddingMm = 3 mm -> expands outward by 3mm on each side
  const padded = detectInkBoundingBoxFromRgba({
    data,
    width,
    height,
    pageWidthMm: 200,
    pageHeightMm: 300,
    marginPaddingMm: 3,
  });

  assert.equal(padded.found, true);
  assert.equal(padded.xMm, 21);
  assert.equal(padded.yMm, 32);
  assert.equal(padded.widthMm, 146);
  assert.equal(padded.heightMm, 216);
  assert.equal(padded.trimLeftMm, 21);
  assert.equal(padded.trimRightMm, 33);
  assert.equal(padded.trimTopMm, 32);
  assert.equal(padded.trimBottomMm, 52);

  // Also supports transparent background & light paper background [246, 244, 238, 255]
  const paper = createRgbaBuffer(100, 100, [246, 244, 238, 255]);
  fillRectPx(paper, 100, 100, 10, 20, 50, 60, [200, 40, 40, 255]);
  const paperBox = detectInkBoundingBoxFromRgba({
    data: paper,
    width: 100,
    height: 100,
    pageWidthMm: 100,
    pageHeightMm: 100,
  });
  assert.equal(paperBox.found, true);
  assert.equal(paperBox.xMm, 10);
  assert.equal(paperBox.yMm, 20);
  assert.equal(paperBox.widthMm, 50);
  assert.equal(paperBox.heightMm, 60);
});

test('CFR-02: detectDistinctStickerIslandsFromRgba merges multi-letter sub-parts (<1mm), keeps >=5mm stickers separate, and ignores 1px noise', () => {
  // 400 x 400 px representing a 200 x 200 mm sheet (2 px = 1 mm)
  const width = 400;
  const height = 400;
  const pageWidthMm = 200;
  const pageHeightMm = 200;
  const data = createRgbaBuffer(width, height, [255, 255, 255, 255]);

  // Sticker #1 (Top-Left): main graphic [20..80, 20..60] mm + 3 detached letter blocks 1.0 mm (2px) below [61..68] mm
  fillRectPx(data, width, height, 40, 40, 120, 80, [20, 90, 60, 255]);
  fillRectPx(data, width, height, 40, 122, 36, 14, [20, 20, 20, 255]);
  fillRectPx(data, width, height, 80, 122, 36, 14, [20, 20, 20, 255]);
  fillRectPx(data, width, height, 120, 122, 40, 14, [20, 20, 20, 255]);

  // Sticker #2 (Top-Right): separated by 5.0 mm (10px) horizontally from Sticker #1!
  fillRectPx(data, width, height, 170, 40, 120, 96, [200, 45, 55, 255]);

  // Sticker #3 (Bottom-Left): square 50x50mm
  fillRectPx(data, width, height, 40, 160, 100, 100, [35, 80, 190, 255]);

  // Sticker #4 (Bottom-Right): multi-part badge x=[90..150] mm, y=[85..125] mm
  fillRectPx(data, width, height, 180, 170, 120, 38, [140, 40, 160, 255]);
  fillRectPx(data, width, height, 180, 210, 120, 40, [140, 40, 160, 255]);

  // Noise 1: Tiny 1px noise speck at (360, 360) -> must be ignored!
  fillRectPx(data, width, height, 360, 360, 1, 1, [0, 0, 0, 255]);
  // Noise 2: Tiny 3mm x 2mm dust mark (< minStickerSizeMm = 8.0mm) at (350, 320) -> must be ignored!
  fillRectPx(data, width, height, 350, 320, 6, 4, [0, 0, 0, 255]);

  const islands = detectDistinctStickerIslandsFromRgba({
    data,
    width,
    height,
    pageWidthMm,
    pageHeightMm,
    minGapMm: 2.5,
    minStickerSizeMm: 8.0,
    paddingMm: 1.5,
  });

  assert.equal(islands.length, 4, `Expected exact 4 sticker islands, got ${islands.length}`);
  assert.deepEqual(
    islands.map((it) => it.label),
    ['#1', '#2', '#3', '#4']
  );

  assert.equal(islands[0].xMm, 20);
  assert.equal(islands[0].yMm, 20);
  assert.equal(islands[0].widthMm, 60);
  assert.equal(islands[0].heightMm, 48);
  assert.equal(islands[0].selected, true);

  assert.equal(islands[1].xMm, 85);
  assert.equal(islands[1].yMm, 20);
  assert.equal(islands[1].widthMm, 60);
  assert.equal(islands[1].heightMm, 48);
  assert.equal(islands[1].paddedBoxMm.xMm, 83.5);
  assert.equal(islands[1].paddedBoxMm.widthMm, 63);

  assert.equal(islands[2].widthMm, 50);
  assert.equal(islands[2].heightMm, 50);
  assert.equal(islands[2].estimatedTiltDeg, 0);

  assert.equal(islands[3].xMm, 90);
  assert.equal(islands[3].yMm, 85);
  assert.equal(islands[3].widthMm, 60);
  assert.equal(islands[3].heightMm, 40);
});

test('CFR-03: applyAutoTrimBoxesToPdf & exportSplitStickerSheetPdf preserve pure vector content and set exact MediaBox & TrimBox', async () => {
  const a4Wmm = 210;
  const a4Hmm = 297;
  const srcDoc = await PDFDocument.create();
  const page = srcDoc.addPage([a4Wmm * MM_TO_PT, a4Hmm * MM_TO_PT]);

  const stickerSpecsTopDown = [
    { xMm: 20, yMm: 25, widthMm: 60, heightMm: 40, color: rgb(0.05, 0.5, 0.36) },
    { xMm: 100, yMm: 25, widthMm: 70, heightMm: 40, color: rgb(0.85, 0.2, 0.2) },
    { xMm: 20, yMm: 90, widthMm: 55, heightMm: 45, color: rgb(0.15, 0.35, 0.8) },
    { xMm: 100, yMm: 90, widthMm: 70, heightMm: 45, color: rgb(0.6, 0.25, 0.7) },
  ];

  for (const s of stickerSpecsTopDown) {
    const xPt = s.xMm * MM_TO_PT;
    const yPt = (a4Hmm - (s.yMm + s.heightMm)) * MM_TO_PT;
    page.drawRectangle({
      x: xPt,
      y: yPt,
      width: s.widthMm * MM_TO_PT,
      height: s.heightMm * MM_TO_PT,
      color: s.color,
    });
  }

  const srcBytes = await srcDoc.save();

  const rgbaW = 420;
  const rgbaH = 594;
  const rgba = createRgbaBuffer(rgbaW, rgbaH, [255, 255, 255, 255]);
  for (const s of stickerSpecsTopDown) {
    fillRectPx(rgba, rgbaW, rgbaH, s.xMm * 2, s.yMm * 2, s.widthMm * 2, s.heightMm * 2, [20, 40, 60, 255]);
  }

  const detectedInkBox = detectInkBoundingBoxFromRgba({
    data: rgba,
    width: rgbaW,
    height: rgbaH,
    pageWidthMm: a4Wmm,
    pageHeightMm: a4Hmm,
    marginPaddingMm: 0,
  });
  assert.equal(detectedInkBox.found, true);
  assert.equal(detectedInkBox.widthMm, 150);
  assert.equal(detectedInkBox.heightMm, 110);
  assert.equal(detectedInkBox.trimTopMm, 25);
  assert.equal(detectedInkBox.trimBottomMm, 162);
  assert.equal(detectedInkBox.trimLeftMm, 20);
  assert.equal(detectedInkBox.trimRightMm, 40);

  const trimRes = await applyAutoTrimBoxesToPdf(srcBytes, [detectedInkBox], { setMediaBox: true });
  assert.equal(trimRes.trimmedPageCount, 1);
  assert.equal(trimRes.pageSizesMm.length, 1);
  assert.equal(trimRes.pageSizesMm[0].widthMm, 150);
  assert.equal(trimRes.pageSizesMm[0].heightMm, 110);

  const trimmedDoc = await PDFDocument.load(trimRes.pdfBytes);
  assert.equal(trimmedDoc.getPageCount(), 1);
  const trimmedPage = trimmedDoc.getPage(0);
  const tMb = trimmedPage.getMediaBox();
  const tTb = trimmedPage.getTrimBox();
  assert.ok(Math.abs(tMb.width / MM_TO_PT - 150) < 0.05);
  assert.ok(Math.abs(tMb.height / MM_TO_PT - 110) < 0.05);
  assert.ok(Math.abs(tTb.width / MM_TO_PT - 150) < 0.05);
  assert.ok(Math.abs(tTb.height / MM_TO_PT - 110) < 0.05);

  const paddingMm = 1.5;
  const islands = detectDistinctStickerIslandsFromRgba({
    data: rgba,
    width: rgbaW,
    height: rgbaH,
    pageWidthMm: a4Wmm,
    pageHeightMm: a4Hmm,
    minGapMm: 2.5,
    minStickerSizeMm: 8.0,
    paddingMm,
  });
  assert.equal(islands.length, 4);

  const splitRes = await exportSplitStickerSheetPdf(srcBytes, islands, {
    pageIndex: 0,
    autoStraighten: false,
  });
  assert.equal(splitRes.stickerPageCount, 4);
  assert.equal(splitRes.items.length, 4);

  const splitDoc = await PDFDocument.load(splitRes.pdfBytes);
  assert.equal(splitDoc.getPageCount(), 4);

  for (let i = 0; i < 4; i++) {
    const spec = stickerSpecsTopDown[i];
    const outPage = splitDoc.getPage(i);
    const mb = outPage.getMediaBox();
    const tb = outPage.getTrimBox();

    const expectedMediaW = spec.widthMm + paddingMm * 2;
    const expectedMediaH = spec.heightMm + paddingMm * 2;
    assert.ok(
      Math.abs(mb.width / MM_TO_PT - expectedMediaW) < 0.05,
      `Page ${i + 1} MediaBox width mismatch`
    );
    assert.ok(
      Math.abs(mb.height / MM_TO_PT - expectedMediaH) < 0.05,
      `Page ${i + 1} MediaBox height mismatch`
    );

    assert.ok(Math.abs(tb.x / MM_TO_PT - paddingMm) < 0.05);
    assert.ok(Math.abs(tb.y / MM_TO_PT - paddingMm) < 0.05);
    assert.ok(Math.abs(tb.width / MM_TO_PT - spec.widthMm) < 0.05);
    assert.ok(Math.abs(tb.height / MM_TO_PT - spec.heightMm) < 0.05);

    const resources = outPage.node.lookup(PDFName.of('Resources'));
    const xObjects = resources?.lookup(PDFName.of('XObject'));
    assert.ok(xObjects, `Expected embedded vector Form XObject on split page ${i + 1}`);
  }
});

test('CFR-04: PCA tilt angle detection & autoStraighten rotation work accurately on tilted sticker', async () => {
  const width = 400;
  const height = 400;
  const data = createRgbaBuffer(width, height, [255, 255, 255, 255]);

  // Draw an elongated 80x24 px (40x12 mm) sticker rotated +16° CCW
  fillRotatedRectPx(data, width, height, 200, 200, 40, 12, 16);

  const islands = detectDistinctStickerIslandsFromRgba({
    data,
    width,
    height,
    pageWidthMm: 200,
    pageHeightMm: 200,
    minGapMm: 2.5,
    minStickerSizeMm: 8.0,
    paddingMm: 2.0,
  });

  assert.equal(islands.length, 1);
  assert.ok(
    Math.abs(islands[0].estimatedTiltDeg - 16) <= 1.5,
    `Expected ~+16° tilt, got ${islands[0].estimatedTiltDeg}°`
  );
  assert.ok(
    Math.abs(islands[0].orientedBoxMm.widthMm - 40) <= 1.2,
    `Expected OBB width ~40mm, got ${islands[0].orientedBoxMm.widthMm}mm`
  );
  assert.ok(
    Math.abs(islands[0].orientedBoxMm.heightMm - 12) <= 1.2,
    `Expected OBB height ~12mm, got ${islands[0].orientedBoxMm.heightMm}mm`
  );

  const doc = await PDFDocument.create();
  const p = doc.addPage([200 * MM_TO_PT, 200 * MM_TO_PT]);
  p.drawRectangle({ x: 80 * MM_TO_PT, y: 90 * MM_TO_PT, width: 40 * MM_TO_PT, height: 12 * MM_TO_PT });
  const pdfBytes = await doc.save();

  const straightened = await exportSplitStickerSheetPdf(pdfBytes, islands, {
    pageIndex: 0,
    autoStraighten: true,
  });
  assert.equal(straightened.stickerPageCount, 1);
  assert.equal(straightened.items[0].tiltCorrectedDeg, -islands[0].estimatedTiltDeg);
});

test('CFR-05: FilePrepStudio.jsx wires auto-trim-detect-btn, multi-page controls, ignoreEdgeMarginMm pills, split-sheet-panel, and zero #146C53 tokens', async () => {
  const filePrepSrc = fs.readFileSync(FILE_PREP_PATH, 'utf8');
  const engineSrc = fs.readFileSync(ENGINE_PATH, 'utf8');

  // Strict brand color compliance
  assert.equal(filePrepSrc.includes('#146C53'), false, 'FilePrepStudio.jsx must not contain #146C53');
  assert.equal(filePrepSrc.toLowerCase().includes('#146c53'), false);
  assert.equal(engineSrc.toLowerCase().includes('#146c53'), false);
  assert.ok(filePrepSrc.includes('#087F5B'), 'FilePrepStudio.jsx must use #087F5B');

  // Auto-Trim wiring + multi-page independent Auto-Trim + ignoreEdgeMarginMm quick pills
  assert.ok(filePrepSrc.includes('data-testid="auto-trim-detect-btn"'));
  assert.ok(filePrepSrc.includes('data-testid="auto-trim-all-pages-btn"'));
  assert.ok(filePrepSrc.includes('Auto-Trim tất cả các trang'));
  assert.ok(filePrepSrc.includes('Tự động cắt sát viền trắng (1-Click Auto-Trim)'));
  assert.ok(filePrepSrc.includes('Bỏ qua bon cắt cũ sát mép (mm)'));
  assert.ok(filePrepSrc.includes('Tắt (0)'));
  assert.ok(filePrepSrc.includes('5 mm'));
  assert.ok(filePrepSrc.includes('10 mm'));
  assert.ok(filePrepSrc.includes('15 mm'));
  assert.ok(filePrepSrc.includes('detectInkBoundingBoxFromRgba('));
  assert.ok(filePrepSrc.includes('applyAutoTrimBoxesToPdf('));

  // Split Sticker Sheet sub-tab, multi-page toggle & panel wiring
  assert.ok(filePrepSrc.includes("id: 'splitSheet'"));
  assert.ok(filePrepSrc.includes("shortLabel: 'Tách tờ tem'"));
  assert.ok(filePrepSrc.includes('data-testid="split-sheet-panel"'));
  assert.ok(filePrepSrc.includes('data-testid="split-all-pages-toggle"'));
  assert.ok(filePrepSrc.includes('Tách toàn bộ các trang'));
  assert.ok(filePrepSrc.includes('detectDistinctStickerIslandsFromRgba('));
  assert.ok(filePrepSrc.includes('exportSplitStickerSheetPdf('));
  assert.ok(filePrepSrc.includes('Tự nắn thẳng tem bị nghiêng'));
  assert.ok(filePrepSrc.includes('onSendToImpose(f, targetMode)'));

  // 1:1 live import/export parity between FilePrepStudio.jsx and customerFileRescueEngine.js
  const importMatch = filePrepSrc.match(
    /import\s+\{([^}]*)\}\s+from\s+['"]\.\.\/engine\/customerFileRescueEngine['"]/
  );
  assert.ok(importMatch, 'FilePrepStudio.jsx must import from ../engine/customerFileRescueEngine');
  const importedSymbols = importMatch[1]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const liveMod = await import(pathToFileURL(ENGINE_PATH).href);
  for (const sym of importedSymbols) {
    assert.ok(sym in liveMod, `customerFileRescueEngine.js missing export: ${sym}`);
    assert.equal(typeof liveMod[sym], 'function');
  }
});

test('CFR-06 (AUDIT #1): Decoded Form XObject /BBox & /Matrix + pdfjs-dist rendered pixel verification prove ALL 4 split pages (#1..#4) and 15° autoStraighten NEVER render blank or shifted', async () => {
  // Part A: 4 stickers including #4 far in bottom-right at (125, 220) mm on A4 (210 x 297 mm)
  const a4Wmm = 210;
  const a4Hmm = 297;
  const srcDoc = await PDFDocument.create();
  const srcPage = srcDoc.addPage([a4Wmm * MM_TO_PT, a4Hmm * MM_TO_PT]);

  const specs = [
    { xMm: 15, yMm: 20, widthMm: 50, heightMm: 36, color: rgb(0.03, 0.5, 0.36) },
    { xMm: 120, yMm: 22, widthMm: 64, heightMm: 38, color: rgb(0.86, 0.18, 0.22) },
    { xMm: 18, yMm: 215, widthMm: 54, heightMm: 44, color: rgb(0.12, 0.38, 0.84) },
    { xMm: 125, yMm: 220, widthMm: 66, heightMm: 50, color: rgb(0.58, 0.2, 0.72) }, // Far bottom-right!
  ];

  for (const s of specs) {
    srcPage.drawRectangle({
      x: s.xMm * MM_TO_PT,
      y: (a4Hmm - (s.yMm + s.heightMm)) * MM_TO_PT,
      width: s.widthMm * MM_TO_PT,
      height: s.heightMm * MM_TO_PT,
      color: s.color,
    });
  }
  const srcBytes = await srcDoc.save();

  // Render source PDF with pdfjs-dist -> detect islands -> split!
  const renderedSrc = await renderPdfPageViaPdfJs(srcBytes, 1, 2.5);
  const paddingMm = 2.0;
  const islands = detectDistinctStickerIslandsFromRgba({
    ...renderedSrc,
    minGapMm: 3.0,
    minStickerSizeMm: 8.0,
    paddingMm,
  });
  assert.equal(islands.length, 4, 'Must detect all 4 stickers from pdfjs-rendered source page');

  const splitRes = await exportSplitStickerSheetPdf(srcBytes, islands, {
    pageIndex: 0,
    autoStraighten: false,
  });
  assert.equal(splitRes.stickerPageCount, 4);

  const checkDoc = await PDFDocument.load(splitRes.pdfBytes);
  for (let i = 0; i < 4; i++) {
    const spec = specs[i];
    const outPage = checkDoc.getPage(i);
    const streamTxt = decodePageContentStreamText(checkDoc, outPage);
    assert.ok(streamTxt.includes('Do'), `Split page #${i + 1} must invoke Form XObject via Do`);

    // Inspect Form XObject /BBox and /Matrix directly
    const xobjs = outPage.node.Resources().lookup(PDFName.of('XObject'));
    let checkedXObj = false;
    for (const [, ref] of xobjs.entries()) {
      const xo = checkDoc.context.lookup(ref);
      const bboxArr = xo.dict.lookup(PDFName.of('BBox'));
      const matArr = xo.dict.lookup(PDFName.of('Matrix'));
      assert.ok(bboxArr && matArr, `Form XObject on page #${i + 1} must define /BBox and /Matrix`);
      const bb = Array.from({ length: 4 }, (_, k) => bboxArr.get(k).asNumber());
      const mat = Array.from({ length: 6 }, (_, k) => matArr.get(k).asNumber());
      // Matrix MUST shift (-bb[0], -bb[1]) so Form Space [left..right]x[bottom..top] lands at [0..W]x[0..H]!
      assert.ok(
        Math.abs(mat[4] - -bb[0]) < 1e-3 && Math.abs(mat[5] - -bb[1]) < 1e-3,
        `Page #${i + 1} Form XObject /Matrix [${mat.join(', ')}] failed to translate -BBox origin [${bb[0]}, ${bb[1]}]`
      );
      checkedXObj = true;
    }
    assert.ok(checkedXObj);

    // Render output split page #(i+1) through pdfjs-dist and verify actual vector ink pixels!
    const renderedOut = await renderPdfPageViaPdfJs(splitRes.pdfBytes, i + 1, 2.5);
    const inkOnSplitPage = detectInkBoundingBoxFromRgba({
      ...renderedOut,
      marginPaddingMm: 0,
    });
    assert.equal(
      inkOnSplitPage.found,
      true,
      `CRITICAL: Split page #${i + 1} rendered BLANK WHITE (ink clipped out of page)!`
    );
    assert.ok(
      Math.abs(inkOnSplitPage.xMm - paddingMm) <= 0.8,
      `Split page #${i + 1} ink xMm expected ~${paddingMm}mm, got ${inkOnSplitPage.xMm}mm`
    );
    assert.ok(
      Math.abs(inkOnSplitPage.yMm - paddingMm) <= 0.8,
      `Split page #${i + 1} ink yMm expected ~${paddingMm}mm, got ${inkOnSplitPage.yMm}mm`
    );
    assert.ok(
      Math.abs(inkOnSplitPage.widthMm - spec.widthMm) <= 1.0,
      `Split page #${i + 1} ink width expected ~${spec.widthMm}mm, got ${inkOnSplitPage.widthMm}mm`
    );
    assert.ok(
      Math.abs(inkOnSplitPage.heightMm - spec.heightMm) <= 1.0,
      `Split page #${i + 1} ink height expected ~${spec.heightMm}mm, got ${inkOnSplitPage.heightMm}mm`
    );
  }

  // Part B: 15° CCW tilted vector sticker far from origin at center (140, 190) mm with autoStraighten: true!
  const tiltDoc = await PDFDocument.create();
  const tiltPage = tiltDoc.addPage([a4Wmm * MM_TO_PT, a4Hmm * MM_TO_PT]);
  const stickerWmm = 48;
  const stickerHmm = 14;
  const tiltAngleDeg = 15;
  const centerPdfXpt = 140 * MM_TO_PT;
  const centerPdfYpt = (a4Hmm - 190) * MM_TO_PT;
  const rad = (tiltAngleDeg * Math.PI) / 180;
  const halfWpt = (stickerWmm * MM_TO_PT) / 2;
  const halfHpt = (stickerHmm * MM_TO_PT) / 2;
  // Lower-left corner before rotation around origin so rectangle center sits at (centerPdfXpt, centerPdfYpt)
  const rectXpt = centerPdfXpt - (halfWpt * Math.cos(rad) - halfHpt * Math.sin(rad));
  const rectYpt = centerPdfYpt - (halfWpt * Math.sin(rad) + halfHpt * Math.cos(rad));
  tiltPage.drawRectangle({
    x: rectXpt,
    y: rectYpt,
    width: stickerWmm * MM_TO_PT,
    height: stickerHmm * MM_TO_PT,
    rotate: degrees(tiltAngleDeg),
    color: rgb(0.05, 0.5, 0.36),
  });
  const tiltPdfBytes = await tiltDoc.save();

  const renderedTiltSrc = await renderPdfPageViaPdfJs(tiltPdfBytes, 1, 3.0);
  const tiltPadMm = 2.0;
  const tiltedIslands = detectDistinctStickerIslandsFromRgba({
    ...renderedTiltSrc,
    minGapMm: 2.5,
    minStickerSizeMm: 8.0,
    paddingMm: tiltPadMm,
  });
  assert.equal(tiltedIslands.length, 1);
  assert.ok(
    Math.abs(tiltedIslands[0].estimatedTiltDeg - 15) <= 1.5,
    `Expected ~+15° tilt, got ${tiltedIslands[0].estimatedTiltDeg}°`
  );

  const straightSplit = await exportSplitStickerSheetPdf(tiltPdfBytes, tiltedIslands, {
    pageIndex: 0,
    autoStraighten: true,
  });
  assert.equal(straightSplit.stickerPageCount, 1);

  // Output page must be sized to straightened OBB (~52 x 18 mm), NOT bloated un-straightened AABB!
  assert.ok(
    Math.abs(straightSplit.items[0].trimWidthMm - stickerWmm) <= 1.2,
    `Expected straightened trimWidth ~${stickerWmm}mm, got ${straightSplit.items[0].trimWidthMm}mm`
  );
  assert.ok(
    Math.abs(straightSplit.items[0].trimHeightMm - stickerHmm) <= 1.2,
    `Expected straightened trimHeight ~${stickerHmm}mm, got ${straightSplit.items[0].trimHeightMm}mm`
  );

  const renderedStraightOut = await renderPdfPageViaPdfJs(straightSplit.pdfBytes, 1, 3.0);
  const straightInk = detectInkBoundingBoxFromRgba({
    ...renderedStraightOut,
    marginPaddingMm: 0,
  });
  assert.equal(straightInk.found, true, 'Straightened 15° sticker page must NOT render blank!');
  assert.ok(
    Math.abs(straightInk.xMm - tiltPadMm) <= 1.0 && Math.abs(straightInk.yMm - tiltPadMm) <= 1.0,
    `Straightened ink must sit centered at padding (${tiltPadMm}, ${tiltPadMm})mm, got (${straightInk.xMm}, ${straightInk.yMm})mm`
  );
  assert.ok(
    Math.abs(straightInk.widthMm - stickerWmm) <= 1.2 &&
      Math.abs(straightInk.heightMm - stickerHmm) <= 1.2,
    `Straightened rendered ink must be ~${stickerWmm}x${stickerHmm}mm, got ${straightInk.widthMm}x${straightInk.heightMm}mm`
  );
});

test('CFR-07 (AUDIT #2): Negative MediaBox [-20, -30, 600, 800], CropBox != MediaBox, and /Rotate (90°, 180°, 270°) work accurately in applyAutoTrimBoxesToPdf & exportSplitStickerSheetPdf', async () => {
  // Test all 4 rotations (0°, 90°, 180°, 270°) on a page with negative MediaBox [-20, -30, 600, 800]
  // and smaller active CropBox [10, 20, 500, 700]!
  for (const rotDeg of [0, 90, 180, 270]) {
    const doc = await PDFDocument.create();
    const p = doc.addPage([600, 800]);
    p.setMediaBox(-20, -30, 600, 800);
    p.setCropBox(10, 20, 500, 700);
    p.setRotation(degrees(rotDeg));

    // Draw two distinct vector stickers inside visible CropBox [10..510] x [20..720] in raw PDF pts:
    // Raw Sticker A: x=[70..210] (140pt = 49.39mm), y=[120..220] (100pt = 35.28mm)
    // Raw Sticker B: x=[280..420] (140pt = 49.39mm), y=[420..560] (140pt = 49.39mm)
    p.drawRectangle({ x: 70, y: 120, width: 140, height: 100, color: rgb(0.85, 0.2, 0.2) });
    p.drawRectangle({ x: 280, y: 420, width: 140, height: 140, color: rgb(0.1, 0.45, 0.8) });
    // Decoy rectangle OUTSIDE CropBox (at x=-15, y=-25 inside MediaBox but outside CropBox) -> invisible!
    p.drawRectangle({ x: -15, y: -25, width: 15, height: 15, color: rgb(0, 0, 0) });

    const srcBytes = await doc.save();

    // 1. Render via pdfjs-dist (which displays rotated CropBox) -> Auto-Trim!
    const rendered = await renderPdfPageViaPdfJs(srcBytes, 1, 2.0);
    const inkBox = detectInkBoundingBoxFromRgba({
      ...rendered,
      marginPaddingMm: 0,
    });
    assert.equal(inkBox.found, true);

    // Combined raw bounds: x=[70..420] -> 350pt (123.47mm), y=[120..560] -> 440pt (155.22mm)
    const expectedViewWmm = (rotDeg === 90 || rotDeg === 270 ? 440 : 350) / MM_TO_PT;
    const expectedViewHmm = (rotDeg === 90 || rotDeg === 270 ? 350 : 440) / MM_TO_PT;

    const trimmed = await applyAutoTrimBoxesToPdf(srcBytes, [inkBox], { setMediaBox: true });
    assert.ok(
      Math.abs(trimmed.pageSizesMm[0].widthMm - expectedViewWmm) <= 1.0,
      `rot=${rotDeg}: Auto-Trim width expected ~${expectedViewWmm.toFixed(1)}mm, got ${trimmed.pageSizesMm[0].widthMm}mm`
    );
    assert.ok(
      Math.abs(trimmed.pageSizesMm[0].heightMm - expectedViewHmm) <= 1.0,
      `rot=${rotDeg}: Auto-Trim height expected ~${expectedViewHmm.toFixed(1)}mm, got ${trimmed.pageSizesMm[0].heightMm}mm`
    );

    // Re-render trimmed PDF with pdfjs-dist: ink must fill 100% of trimmed page (0mm dead margins)!
    const renderedTrimmed = await renderPdfPageViaPdfJs(trimmed.pdfBytes, 1, 2.0);
    const verifyTrimInk = detectInkBoundingBoxFromRgba({ ...renderedTrimmed, marginPaddingMm: 0 });
    assert.equal(verifyTrimInk.found, true, `rot=${rotDeg}: Trimmed page rendered blank!`);
    assert.ok(
      verifyTrimInk.trimTopMm <= 0.8 &&
        verifyTrimInk.trimBottomMm <= 0.8 &&
        verifyTrimInk.trimLeftMm <= 0.8 &&
        verifyTrimInk.trimRightMm <= 0.8,
      `rot=${rotDeg}: Trimmed page still has leftover margins: ${JSON.stringify(verifyTrimInk)}`
    );

    // 2. Split Sticker Sheet on the same negative-MediaBox + CropBox + /Rotate page!
    const padMm = 2.0;
    const islands = detectDistinctStickerIslandsFromRgba({
      ...rendered,
      minGapMm: 3.0,
      minStickerSizeMm: 8.0,
      paddingMm: padMm,
    });
    assert.equal(islands.length, 2, `rot=${rotDeg}: Expected 2 islands, got ${islands.length}`);

    const split = await exportSplitStickerSheetPdf(srcBytes, islands, {
      pageIndex: 0,
      autoStraighten: false,
    });
    assert.equal(split.stickerPageCount, 2);

    for (let sIdx = 0; sIdx < 2; sIdx++) {
      const renderedSticker = await renderPdfPageViaPdfJs(split.pdfBytes, sIdx + 1, 2.0);
      const stickerInk = detectInkBoundingBoxFromRgba({ ...renderedSticker, marginPaddingMm: 0 });
      assert.equal(
        stickerInk.found,
        true,
        `rot=${rotDeg}: Split sticker #${sIdx + 1} rendered blank!`
      );
      assert.ok(
        Math.abs(stickerInk.xMm - padMm) <= 0.9 && Math.abs(stickerInk.yMm - padMm) <= 0.9,
        `rot=${rotDeg}: Split sticker #${sIdx + 1} shifted! Ink at (${stickerInk.xMm}, ${stickerInk.yMm})mm instead of (${padMm}, ${padMm})mm`
      );
      assert.ok(
        Math.abs(stickerInk.widthMm - islands[sIdx].widthMm) <= 1.0 &&
          Math.abs(stickerInk.heightMm - islands[sIdx].heightMm) <= 1.0,
        `rot=${rotDeg}: Split sticker #${sIdx + 1} distorted! Expected ${islands[sIdx].widthMm}x${islands[sIdx].heightMm}mm, got ${stickerInk.widthMm}x${stickerInk.heightMm}mm`
      );
    }
  }
});

test('CFR-08 (AUDIT #3): ignoreEdgeMarginMm strips old printer corner crop marks, registration marks, and border slugs in Auto-Trim & Split Sheet', () => {
  // A4 sheet (210 x 297 mm) at 2 px/mm (420 x 594 px)
  const pageWidthMm = 210;
  const pageHeightMm = 297;
  const width = 420;
  const height = 594;
  const data = createRgbaBuffer(width, height, [255, 255, 255, 255]);

  // Old printer L-crop marks at all 4 outer corners (within 8 mm of edges)
  fillRectPx(data, width, height, 4, 14, 10, 1, [0, 0, 0, 255]);
  fillRectPx(data, width, height, 14, 4, 1, 10, [0, 0, 0, 255]);
  fillRectPx(data, width, height, width - 14, 14, 10, 1, [0, 0, 0, 255]);
  fillRectPx(data, width, height, width - 15, 4, 1, 10, [0, 0, 0, 255]);
  fillRectPx(data, width, height, 4, height - 15, 10, 1, [0, 0, 0, 255]);
  fillRectPx(data, width, height, 14, height - 14, 1, 10, [0, 0, 0, 255]);
  fillRectPx(data, width, height, width - 14, height - 15, 10, 1, [0, 0, 0, 255]);
  fillRectPx(data, width, height, width - 15, height - 14, 1, 10, [0, 0, 0, 255]);

  // Old printer filename/color-bar slug (50 x 4 mm) at top border y = [3..7] mm (inside 10mm border!)
  fillRectPx(data, width, height, 160, 6, 100, 8, [30, 30, 30, 255]);

  // Actual customer design: 90 x 54 mm namecard centered at x = [60..150] mm, y = [120..174] mm
  fillRectPx(data, width, height, 120, 240, 180, 108, [12, 115, 82, 255]);

  // Without ignoreEdgeMarginMm (0 mm): hits outer crop marks (xMm = 2 mm, yMm = 2 mm)
  const naiveBox = detectInkBoundingBoxFromRgba({
    data,
    width,
    height,
    pageWidthMm,
    pageHeightMm,
    ignoreEdgeMarginMm: 0,
  });
  assert.equal(naiveBox.xMm, 2);
  assert.equal(naiveBox.yMm, 2);

  // With ignoreEdgeMarginMm = 10 mm: strips all 4 corner crop marks + top border slug and locks onto 90x54mm card!
  const cleanBox = detectInkBoundingBoxFromRgba({
    data,
    width,
    height,
    pageWidthMm,
    pageHeightMm,
    ignoreEdgeMarginMm: 10,
  });
  assert.equal(cleanBox.found, true);
  assert.equal(cleanBox.xMm, 60);
  assert.equal(cleanBox.yMm, 120);
  assert.equal(cleanBox.widthMm, 90);
  assert.equal(cleanBox.heightMm, 54);

  // Split Sticker Sheet: naive scan sees 2 islands (top slug + namecard), ignoreEdgeMarginMm=10 sees exact 1 island!
  const naiveIslands = detectDistinctStickerIslandsFromRgba({
    data,
    width,
    height,
    pageWidthMm,
    pageHeightMm,
    ignoreEdgeMarginMm: 0,
  });
  assert.equal(naiveIslands.length, 2);

  const cleanIslands = detectDistinctStickerIslandsFromRgba({
    data,
    width,
    height,
    pageWidthMm,
    pageHeightMm,
    ignoreEdgeMarginMm: 10,
  });
  assert.equal(cleanIslands.length, 1);
  assert.equal(cleanIslands[0].widthMm, 90);
  assert.equal(cleanIslands[0].heightMm, 54);
});

test('CFR-09 (AUDIT #4): Multi-page independent Auto-Trim (4 shifted pages) & multi-page composite Split Sticker Sheet (3 pages -> 7 stickers)', async () => {
  // Part A: 4-page PDF with artwork at completely DIFFERENT positions and sizes per page
  const multiTrimDoc = await PDFDocument.create();
  const pageConfigs = [
    // Page 1: top-left 80 x 50 mm
    { xMm: 12, yMm: 15, wMm: 80, hMm: 50, rot: 0 },
    // Page 2: far bottom-right 110 x 60 mm (would be 100% chopped if Page 1's crop box were reused!)
    { xMm: 85, yMm: 210, wMm: 110, hMm: 60, rot: 0 },
    // Page 3: centered 90 x 54 mm
    { xMm: 60, yMm: 120, wMm: 90, hMm: 54, rot: 0 },
    // Page 4: /Rotate 90 landscape page with 120 x 70 mm artwork
    { xMm: 90, yMm: 75, wMm: 120, hMm: 70, rot: 90 },
  ];

  for (const cfg of pageConfigs) {
    const pg = multiTrimDoc.addPage([210 * MM_TO_PT, 297 * MM_TO_PT]);
    if (cfg.rot === 90) {
      pg.setRotation(degrees(90));
      // For /Rotate 90 on [0,0,595.28,841.89]: vx = Y, vy = X
      pg.drawRectangle({
        x: cfg.yMm * MM_TO_PT,
        y: cfg.xMm * MM_TO_PT,
        width: cfg.hMm * MM_TO_PT,
        height: cfg.wMm * MM_TO_PT,
        color: rgb(0.1, 0.5, 0.35),
      });
    } else {
      pg.drawRectangle({
        x: cfg.xMm * MM_TO_PT,
        y: (297 - (cfg.yMm + cfg.hMm)) * MM_TO_PT,
        width: cfg.wMm * MM_TO_PT,
        height: cfg.hMm * MM_TO_PT,
        color: rgb(0.1, 0.5, 0.35),
      });
    }
  }
  const multiTrimBytes = await multiTrimDoc.save();

  // Detect each page independently via pdfjs-dist render
  const perPageBoxes = [];
  for (let pIdx = 0; pIdx < 4; pIdx++) {
    const r = await renderPdfPageViaPdfJs(multiTrimBytes, pIdx + 1, 2.0);
    const box = detectInkBoundingBoxFromRgba({ ...r, marginPaddingMm: 0 });
    assert.equal(box.found, true);
    perPageBoxes.push({ ...box, pageIndex: pIdx });
  }

  const trimmedMulti = await applyAutoTrimBoxesToPdf(multiTrimBytes, perPageBoxes, {
    setMediaBox: true,
  });
  assert.equal(trimmedMulti.trimmedPageCount, 4);

  for (let pIdx = 0; pIdx < 4; pIdx++) {
    const expected = pageConfigs[pIdx];
    assert.ok(
      Math.abs(trimmedMulti.pageSizesMm[pIdx].widthMm - expected.wMm) <= 0.8 &&
        Math.abs(trimmedMulti.pageSizesMm[pIdx].heightMm - expected.hMm) <= 0.8,
      `Page ${pIdx + 1} independent trim size mismatch: expected ${expected.wMm}x${expected.hMm}mm, got ${trimmedMulti.pageSizesMm[pIdx].widthMm}x${trimmedMulti.pageSizesMm[pIdx].heightMm}mm`
    );
    const rOut = await renderPdfPageViaPdfJs(trimmedMulti.pdfBytes, pIdx + 1, 2.0);
    const outInk = detectInkBoundingBoxFromRgba({ ...rOut, marginPaddingMm: 0 });
    assert.equal(outInk.found, true, `Trimmed page ${pIdx + 1} must retain 100% of its ink!`);
    assert.ok(
      Math.abs(outInk.widthMm - expected.wMm) <= 1.0 &&
        Math.abs(outInk.heightMm - expected.hMm) <= 1.0
    );
  }

  // Part B: 3-page composite sticker PDF (Page 1: 2 stickers, Page 2: 3 stickers, Page 3: 2 stickers = 7 total)
  const compDoc = await PDFDocument.create();
  const compLayout = [
    [
      { xMm: 20, yMm: 30, wMm: 50, hMm: 35 },
      { xMm: 110, yMm: 30, wMm: 60, hMm: 40 },
    ],
    [
      { xMm: 15, yMm: 25, wMm: 45, hMm: 45 },
      { xMm: 80, yMm: 25, wMm: 45, hMm: 45 },
      { xMm: 145, yMm: 25, wMm: 45, hMm: 45 },
    ],
    [
      { xMm: 30, yMm: 180, wMm: 70, hMm: 50 },
      { xMm: 120, yMm: 180, wMm: 65, hMm: 50 },
    ],
  ];

  for (const pageStickers of compLayout) {
    const pg = compDoc.addPage([210 * MM_TO_PT, 297 * MM_TO_PT]);
    for (const s of pageStickers) {
      pg.drawRectangle({
        x: s.xMm * MM_TO_PT,
        y: (297 - (s.yMm + s.hMm)) * MM_TO_PT,
        width: s.wMm * MM_TO_PT,
        height: s.hMm * MM_TO_PT,
        color: rgb(0.2, 0.35, 0.75),
      });
    }
  }
  const compBytes = await compDoc.save();

  const allIslands = [];
  for (let pIdx = 0; pIdx < 3; pIdx++) {
    const r = await renderPdfPageViaPdfJs(compBytes, pIdx + 1, 2.0);
    const pageIslands = detectDistinctStickerIslandsFromRgba({
      ...r,
      minGapMm: 2.5,
      minStickerSizeMm: 8.0,
      paddingMm: 1.5,
      pageIndex: pIdx,
    });
    assert.equal(pageIslands.length, compLayout[pIdx].length);
    allIslands.push(...pageIslands);
  }
  assert.equal(allIslands.length, 7);

  const multiSplitRes = await exportSplitStickerSheetPdf(compBytes, allIslands, {
    autoStraighten: false,
  });
  assert.equal(multiSplitRes.stickerPageCount, 7);
  assert.deepEqual(
    multiSplitRes.items.map((it) => it.sourcePageNum),
    [1, 1, 2, 2, 2, 3, 3]
  );

  for (let k = 0; k < 7; k++) {
    const rSplit = await renderPdfPageViaPdfJs(multiSplitRes.pdfBytes, k + 1, 2.0);
    const ink = detectInkBoundingBoxFromRgba({ ...rSplit, marginPaddingMm: 0 });
    assert.equal(ink.found, true, `Multi-page split sticker #${k + 1} rendered blank!`);
    assert.ok(Math.abs(ink.xMm - 1.5) <= 0.8 && Math.abs(ink.yMm - 1.5) <= 0.8);
  }
});

test('CFR-10: Extreme compound stress test — 38° tilted 60x14mm sticker (obbW > aabbW) with asymmetric edge-clipped padBox on /Rotate 90 + negative MediaBox [-20, -30, 600, 800], plus trimOnly bleed preservation', async () => {
  const doc = await PDFDocument.create();
  const p = doc.addPage([600, 800]);
  p.setMediaBox(-20, -30, 600, 800);
  p.setRotation(degrees(90)); // Viewer sees 800 x 600 pt (282.22 x 211.67 mm)

  // Place a 60 x 14 mm sticker tilted +38° CCW in viewer space, with left AABB edge ~0.6 mm from viewer left edge!
  // Viewer center: vxMm = 28.6 mm (so left AABB edge is 28.6 - 55.9/2 = 0.65 mm -> clips left pad against 0!), vyMm = 90 mm.
  // For /Rotate 90 on MediaBox [-20, -30, 600, 800]:
  // vxPt = rawY - (-30), vyPt = rawX - (-20) => rawX = -20 + vyPt, rawY = -30 + vxPt.
  // Also +38° CCW in viewer space corresponds to +38° + 90° = +128° CCW in raw unrotated PDF space!
  const wMm = 60;
  const hMm = 14;
  const viewerTiltCcwDeg = 38;
  const rawAngleDeg = 90 + viewerTiltCcwDeg;
  const rawRad = (rawAngleDeg * Math.PI) / 180;

  const rawCx = -20 + 90 * MM_TO_PT;
  const rawCy = -30 + 28.6 * MM_TO_PT;
  const halfWpt = (wMm * MM_TO_PT) / 2;
  const halfHpt = (hMm * MM_TO_PT) / 2;
  const rx = rawCx - (halfWpt * Math.cos(rawRad) - halfHpt * Math.sin(rawRad));
  const ry = rawCy - (halfWpt * Math.sin(rawRad) + halfHpt * Math.cos(rawRad));

  p.drawRectangle({
    x: rx,
    y: ry,
    width: wMm * MM_TO_PT,
    height: hMm * MM_TO_PT,
    rotate: degrees(rawAngleDeg),
    color: rgb(0.03, 0.5, 0.36),
  });
  const srcBytes = await doc.save();

  const renderedSrc = await renderPdfPageViaPdfJs(srcBytes, 1, 2.5);
  const padMm = 2.0;
  const islands = detectDistinctStickerIslandsFromRgba({
    ...renderedSrc,
    minGapMm: 2.5,
    minStickerSizeMm: 8.0,
    paddingMm: padMm,
  });
  assert.equal(islands.length, 1);
  // Confirm AABB width (~55.9mm) is smaller than true OBB width (~60mm) AND left pad was edge-clipped (< 1mm)!
  assert.ok(islands[0].widthMm < 57.5, `Expected AABB width < 57.5mm at 38°, got ${islands[0].widthMm}mm`);
  assert.ok(islands[0].xMm - islands[0].paddedBoxMm.xMm < 1.0, 'Expected asymmetric edge-clipped left padding');

  const split = await exportSplitStickerSheetPdf(srcBytes, islands, {
    pageIndex: 0,
    autoStraighten: true,
  });
  assert.equal(split.stickerPageCount, 1);
  assert.ok(
    Math.abs(split.items[0].trimWidthMm - wMm) <= 1.4 &&
      Math.abs(split.items[0].trimHeightMm - hMm) <= 1.4,
    `Expected straightened trim ~60x14mm (no tip clipping!), got ${split.items[0].trimWidthMm}x${split.items[0].trimHeightMm}mm`
  );

  const renderedOut = await renderPdfPageViaPdfJs(split.pdfBytes, 1, 2.5);
  const outInk = detectInkBoundingBoxFromRgba({ ...renderedOut, marginPaddingMm: 0 });
  assert.equal(outInk.found, true);
  assert.ok(
    Math.abs(outInk.xMm - padMm) <= 1.0 && Math.abs(outInk.yMm - padMm) <= 1.0,
    `Asymmetric-pad straightened sticker shifted! Ink at (${outInk.xMm}, ${outInk.yMm})mm instead of (${padMm}, ${padMm})mm`
  );
  assert.ok(
    Math.abs(outInk.widthMm - wMm) <= 1.5 && Math.abs(outInk.heightMm - hMm) <= 1.5,
    `Straightened tips clipped! Expected ~60x14mm, got ${outInk.widthMm}x${outInk.heightMm}mm`
  );

  // Also verify setMediaBox: false ('trimOnly') preserves outer MediaBox/BleedBox while setting exact TrimBox
  const inkBox = detectInkBoundingBoxFromRgba({ ...renderedSrc, marginPaddingMm: 0 });
  const trimOnlyRes = await applyAutoTrimBoxesToPdf(srcBytes, [inkBox], { setMediaBox: false });
  const trimOnlyDoc = await PDFDocument.load(trimOnlyRes.pdfBytes);
  const tp = trimOnlyDoc.getPage(0);
  assert.equal(tp.getMediaBox().width, 600);
  assert.equal(tp.getMediaBox().height, 800);
  assert.ok(Math.abs(tp.getTrimBox().width / MM_TO_PT - islands[0].heightMm) <= 1.0);
  assert.ok(Math.abs(tp.getTrimBox().height / MM_TO_PT - islands[0].widthMm) <= 1.0);
});
