import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { PDFDocument } from 'pdf-lib';

import { extractSmoothPngAlphaContours } from '../resources/js/engine/pngAlphaContourEngine.js';
import { clearStickerPipelineBaseCache } from '../resources/js/engine/stickerPipeline/index.js';
import {
  buildV1StickerTabPlan,
  exportV1StickerBatchBundle,
} from '../resources/js/engine/stickerTabV1Adapter.js';
import { createStickerPipelineCache } from '../resources/js/engine/stickerPipelineCache.js';
import { buildStickerPreflightReport } from '../resources/js/engine/stickerSheetPreflight.js';
import { buildRigidMatrixMm, applyRigidMatrixMm } from '../resources/js/engine/batchImpositionAdapter.js';
import { sampleLocalContourToPolygonMm, polygonMinDistanceMm } from '../resources/js/engine/trueShapeInterlockPacker.js';
import { computeParametricMarkLayout, SAFE_ZONE_CORNER_STYLES } from '../resources/js/engine/parametricMarkGeometry.js';

const ARTIFACT_DIR = 'C:/Users/ACER/.gemini/antigravity/brain/7e28e361-28c5-49ca-8ac2-cb029626689e';
const FIXTURE_20TEM = process.env.PRINTKIT_20_PNG || path.join(ARTIFACT_DIR, 'scratch', 'input_20tem.png');
const PT_TO_MM = 25.4 / 72;

function decodePngRgba(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idatChunks = [];
  while (offset + 8 <= bytes.length) {
    const len = view.getUint32(offset, false);
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (type === 'IHDR') {
      width = view.getUint32(dataStart, false);
      height = view.getUint32(dataStart + 4, false);
      colorType = bytes[dataStart + 9];
    } else if (type === 'IDAT') {
      idatChunks.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') break;
    offset = dataEnd + 4;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  const recon = new Uint8Array(height * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const srcOff = y * (stride + 1) + 1;
    const dstOff = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? recon[dstOff + x - bpp] : 0;
      const b = y > 0 ? recon[dstOff - stride + x] : 0;
      const c = x >= bpp && y > 0 ? recon[dstOff - stride + x - bpp] : 0;
      const v = raw[srcOff + x];
      let out = v;
      if (f === 1) out = (v + a) & 0xff;
      else if (f === 2) out = (v + b) & 0xff;
      else if (f === 3) out = (v + ((a + b) >> 1)) & 0xff;
      else if (f === 4) out = (v + paeth(a, b, c)) & 0xff;
      recon[dstOff + x] = out;
    }
  }
  const rgba = new Uint8ClampedArray(width * height * 4);
  if (bpp === 4) rgba.set(recon);
  else {
    for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
      rgba[j] = recon[i];
      rgba[j + 1] = recon[i + 1];
      rgba[j + 2] = recon[i + 2];
      rgba[j + 3] = 255;
    }
  }
  return { width, height, data: rgba };
}

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function encodePngRgba(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (1 + width * 4) + 1);
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function drawLineRgba(rgba, w, h, x0, y0, x1, y1, col, thickness = 1) {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
  for (let s = 0; s <= steps; s++) {
    const px = Math.round(x0 + ((x1 - x0) * s) / steps);
    const py = Math.round(y0 + ((y1 - y0) * s) / steps);
    for (let dy = -thickness; dy <= thickness; dy++) {
      for (let dx = -thickness; dx <= thickness; dx++) {
        const nx = px + dx;
        const ny = py + dy;
        if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
          const idx = (ny * w + nx) * 4;
          rgba[idx] = col[0];
          rgba[idx + 1] = col[1];
          rgba[idx + 2] = col[2];
          rgba[idx + 3] = 255;
        }
      }
    }
  }
}

function renderSheetPreviewPng(plan, sheetWmm, sheetHmm, { markInsetMm = 10, markSizeMm = 5, scale = 3 } = {}) {
  const w = Math.round(sheetWmm * scale);
  const h = Math.round(sheetHmm * scale);
  const rgba = new Uint8ClampedArray(w * h * 4);
  rgba.fill(255);

  // Sheet border
  drawLineRgba(rgba, w, h, 1, 1, w - 2, 1, [148, 163, 184], 1);
  drawLineRgba(rgba, w, h, w - 2, 1, w - 2, h - 2, [148, 163, 184], 1);
  drawLineRgba(rgba, w, h, w - 2, h - 2, 1, h - 2, [148, 163, 184], 1);
  drawLineRgba(rgba, w, h, 1, h - 2, 1, 1, [148, 163, 184], 1);

  // 4 corner circle registration marks (5mm @ 10mm inset)
  const rPx = (markSizeMm / 2) * scale;
  const corners = [
    [markInsetMm * scale, markInsetMm * scale],
    [(sheetWmm - markInsetMm) * scale, markInsetMm * scale],
    [markInsetMm * scale, (sheetHmm - markInsetMm) * scale],
    [(sheetWmm - markInsetMm) * scale, (sheetHmm - markInsetMm) * scale],
  ];
  for (const [cx, cy] of corners) {
    for (let y = Math.floor(cy - rPx); y <= Math.ceil(cy + rPx); y++) {
      for (let x = Math.floor(cx - rPx); x <= Math.ceil(cx + rPx); x++) {
        if (x >= 0 && x < w && y >= 0 && y < h && (x - cx) ** 2 + (y - cy) ** 2 <= rPx ** 2) {
          const idx = (y * w + x) * 4;
          rgba[idx] = 15;
          rgba[idx + 1] = 23;
          rgba[idx + 2] = 42;
          rgba[idx + 3] = 255;
        }
      }
    }
  }

  // Draw BLEED (cyan) and CUT (magenta) contours directly from previewPlan sheet-mm paths
  const pvSheet = plan.previewPlan?.sheets?.[0];
  const cutPaths = pvSheet?.stickerCutPaths || [];
  const bleedPaths = pvSheet?.stickerBleedPaths || [];
  for (const bp of bleedPaths) {
    const pts = sampleLocalContourToPolygonMm({ beziersMm: bp.beziersMm || bp.commands || bp }, null, 0.25);
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      drawLineRgba(rgba, w, h, a[0] * scale, a[1] * scale, b[0] * scale, b[1] * scale, [6, 182, 212], 0);
    }
  }
  for (const cp of cutPaths) {
    const pts = sampleLocalContourToPolygonMm({ beziersMm: cp.beziersMm || cp.commands || cp }, null, 0.25);
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      drawLineRgba(rgba, w, h, a[0] * scale, a[1] * scale, b[0] * scale, b[1] * scale, [225, 29, 72], 0);
    }
  }

  return encodePngRgba(w, h, rgba);
}

function makeRectContourMm(x0, y0, w, h) {
  return {
    closed: true,
    subpaths: [
      {
        closed: true,
        commands: [
          { type: 'M', to: [x0, y0] },
          { type: 'L', to: [x0 + w, y0] },
          { type: 'L', to: [x0 + w, y0 + h] },
          { type: 'L', to: [x0, y0 + h] },
          { type: 'Z' },
        ],
      },
    ],
    beziersMm: [
      { type: 'M', to: [x0, y0] },
      { type: 'L', to: [x0 + w, y0] },
      { type: 'L', to: [x0 + w, y0 + h] },
      { type: 'L', to: [x0, y0 + h] },
      { type: 'Z' },
    ],
    bboxMm: { minX: x0, minY: y0, maxX: x0 + w, maxY: y0 + h, w, h },
  };
}

test('ACCEPTANCE-20TEM: 330x390mm, margin 10mm, circle5mm@10mm, bleed 2mm, CUT>=4.2mm, BLEED>=0.2mm -> Strip-DP >= 8 sets (160+) vs Grid 7 sets (140)', async () => {
  assert.ok(fs.existsSync(FIXTURE_20TEM), `Missing fixture: ${FIXTURE_20TEM}`);
  const pngBytes = fs.readFileSync(FIXTURE_20TEM);
  const { width, height, data } = decodePngRgba(pngBytes);
  const dpi = 300;
  const widthMm = Number(((width / dpi) * 25.4).toFixed(2));
  const heightMm = Number(((height / dpi) * 25.4).toFixed(2));

  const mockCanvas = {
    width,
    height,
    getContext: () => ({ getImageData: () => ({ width, height, data }) }),
  };

  clearStickerPipelineBaseCache();
  const contoursMm = extractSmoothPngAlphaContours(mockCanvas, widthMm, heightMm, {
    offsetMm: 0,
    bleedOffsetMm: 2.0,
    smoothness: 0.35,
  });
  assert.equal(contoursMm.length, 20, `Expected 20 contours, got ${contoursMm.length}`);

  const v1Payload = {
    sourceFileName: '76a94615-5b74-4dba-9941-a5b0d741ba45.png',
    cleanArtworkBytes: new Uint8Array(pngBytes),
    sourceSizeMm: { w: widthMm, h: heightMm },
    bleedOffsetMm: 2.0,
    contoursMm,
  };

  const t0 = performance.now();
  const plan = await buildV1StickerTabPlan({
    v1Payload,
    config: {
      paperSizeKey: 'D330x390',
      orientation: 'portrait',
      marginTop: 10,
      marginBottom: 10,
      marginLeft: 10,
      marginRight: 10,
      marginIncludesMarks: true,
      gutterX: 4.2,
      gutterY: 4.2,
      bleedMm: 2.0,
      stickerUnit: 'single',
      stickerShape: 'pdfContour',
      stickerLayout: 'optimal',
      allowRotationMode: 'rot_90_180',
      pontType: 'circle5mm',
      machineProfileId: 'cn_circle',
      pontMarginMm: 10,
      pontSizeMm: 5,
      safeZoneCornerStyle: SAFE_ZONE_CORNER_STYLES.NOTCH_90,
      repeatCompleteSets: true,
    },
    bleedPolicy: 'strict',
    fillSpareSlots: false,
    pipelineCache: createStickerPipelineCache(),
  });
  const totalElapsedMs = Math.round((performance.now() - t0) * 10) / 10;

  assert.equal(plan.supported, true, `Plan failed: ${JSON.stringify(plan.unsupportedReasons)}`);
  assert.ok(plan.completeSetFill, 'Expected completeSetFill summary');

  const csf = plan.completeSetFill;
  console.log('[ACCEPTANCE-20TEM] Winner:', csf.methodLabel, '| sets:', csf.setsPerSheet, '| stickers:', plan.summary.stickersPerSheet, '| elapsedMs:', totalElapsedMs);
  console.log('[ACCEPTANCE-20TEM] Candidates:', JSON.stringify(csf.candidates));

  // Verify benchmarks: Grid = 7 sets (140), Strip-DP >= 8 sets (160)
  assert.equal(csf.gridSets, 7, `Expected Grid baseline = 7 sets (140 stickers), got ${csf.gridSets}`);
  assert.ok(csf.stripSets >= 8, `Expected Strip-DP >= 8 sets (>=160 stickers), got ${csf.stripSets}`);
  assert.ok(csf.setsPerSheet >= 8, `Expected winning setsPerSheet >= 8, got ${csf.setsPerSheet}`);
  assert.ok(plan.summary.stickersPerSheet >= 160, `Expected >= 160 stickers, got ${plan.summary.stickersPerSheet}`);
  const preflight = buildStickerPreflightReport(plan);
  assert.equal(preflight.blocking, false, JSON.stringify(preflight.issues));
  assert.equal(preflight.sheets[0].count, plan.summary.stickersPerSheet);
  assert.ok(preflight.sheets[0].cutGap.mm >= 4.18);
  assert.ok(preflight.sheets[0].bleedGap.mm >= 0.18);
  console.log('[PREFLIGHT-20TEM]', preflight.sheets[0].count, 'tem,',
    preflight.issues.filter((issue) => issue.severity === 'error').length, 'lỗi,',
    preflight.issues.length, 'cảnh báo/lưu ý');

  // Verify EQUAL copy count for all 20 source stickers
  const placements = plan.checkpoint.batchPlan.impositionPlan.sheets[0].placements;
  const countsByJob = new Map();
  for (const pl of placements) {
    countsByJob.set(pl.jobId, (countsByJob.get(pl.jobId) || 0) + 1);
  }
  assert.equal(countsByJob.size, 20, 'All 20 source stickers must be present');
  for (const [jid, cnt] of countsByJob.entries()) {
    assert.equal(cnt, csf.setsPerSheet, `Sticker ${jid} must appear exactly ${csf.setsPerSheet} times, got ${cnt}`);
  }

  // Measure actual minimum CUT–CUT and BLEED–BLEED distances across ALL neighbor pairs (including row boundaries!)
  const pvSheet = plan.previewPlan?.sheets?.[0];
  const cutPaths = pvSheet?.stickerCutPaths || [];
  const bleedPaths = pvSheet?.stickerBleedPaths || [];
  assert.equal(cutPaths.length, placements.length, 'Preview must carry exact 1:1 CUT path per placement');
  assert.equal(bleedPaths.length, placements.length, 'Preview must carry exact 1:1 BLEED path per placement');

  assert.ok(csf.candidates.nesting.setsPerSheet >= 1, 'True-Nest must accept explicit bleed beyond trim');
  if (process.env.PRINTKIT_COMPARE_160) {
    if (process.env.PRINTKIT_NEST_EXPORT) assert.equal(csf.methodLabel,'True-Nest');
    const { benchmark } = await import('./compare160.mjs');
    await benchmark(placements, cutPaths);
  }
  const geoSheet = plan.geometryReport?.sheets?.[0] || plan.geometryReport || {};
  const polys = cutPaths.map((cp, pi) => {
    const bp = bleedPaths[pi];
    const cut = sampleLocalContourToPolygonMm({ beziersMm: cp.beziersMm || cp.commands || cp }, null, 0.12);
    const bleed = sampleLocalContourToPolygonMm({ beziersMm: bp.beziersMm || bp.commands || bp }, null, 0.12);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of bleed) {
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
    }
    return { cut, bleed, bb: { minX, minY, maxX, maxY }, yCenter: (minY + maxY) * 0.5, xCenter: (minX + maxX) * 0.5 };
  });

  // Verify registration mark quiet zone clearance
  const markLayout = computeParametricMarkLayout({
    sheetWidthMm: 330,
    sheetHeightMm: 390,
    pontType: 'circle5mm',
    machineProfileId: 'cn_circle',
    markInsetMm: 10,
    markSizeMm: 5,
    marginsMm: { top: 10, right: 10, bottom: 10, left: 10 },
    cornerStyle: SAFE_ZONE_CORNER_STYLES.NOTCH_90,
    quietZoneMm: 4,
  });
  for (let i = 0; i < polys.length; i++) {
    const b = polys[i].bb;
    for (const z of markLayout.cornerExclusionZonesMm) {
      const overlapsZone = b.minX < z.x1Mm - 0.01 && b.maxX > z.x0Mm + 0.01 && b.minY < z.y1Mm - 0.01 && b.maxY > z.y0Mm + 0.01;
      assert.equal(overlapsZone, false, `Placement #${i} bleed box (${b.minX.toFixed(2)},${b.minY.toFixed(2)})..(${b.maxX.toFixed(2)},${b.maxY.toFixed(2)}) overlaps corner mark quiet zone ${z.corner} (${z.x0Mm},${z.y0Mm})..(${z.x1Mm},${z.y1Mm})`);
    }
  }

  let minCutGapMm = Infinity;
  let minBleedGapMm = Infinity;
  let minRowBoundaryCutGapMm = Infinity;
  let minRowBoundaryBleedGapMm = Infinity;
  let rowBoundaryPairCount = 0;

  for (let i = 0; i < polys.length; i++) {
    for (let j = i + 1; j < polys.length; j++) {
      const a = polys[i].bb;
      const b = polys[j].bb;
      if (a.maxX + 12 < b.minX || b.maxX + 12 < a.minX || a.maxY + 12 < b.minY || b.maxY + 12 < a.minY) continue;
      const dCut = polygonMinDistanceMm(polys[i].cut, polys[j].cut);
      const dBleed = polygonMinDistanceMm(polys[i].bleed, polys[j].bleed);
      if (dCut < minCutGapMm) minCutGapMm = dCut;
      if (dBleed < minBleedGapMm) minBleedGapMm = dBleed;
      // Row-boundary pair check (different rows: vertical separation > 8 mm and horizontal overlap)
      const horizClose = Math.abs(polys[i].xCenter - polys[j].xCenter) < 28;
      if (horizClose && Math.abs(polys[i].yCenter - polys[j].yCenter) > 8) {
        rowBoundaryPairCount += 1;
        if (dCut < minRowBoundaryCutGapMm) minRowBoundaryCutGapMm = dCut;
        if (dBleed < minRowBoundaryBleedGapMm) minRowBoundaryBleedGapMm = dBleed;
      }
    }
  }

  console.log(
    `[ACCEPTANCE-20TEM] GeometryStatus=${plan.summary?.geometryStatus} | Direct minCutGap=${minCutGapMm.toFixed(3)}mm | minBleedGap=${minBleedGapMm.toFixed(3)}mm | rowBoundaryPairs=${rowBoundaryPairCount} rowBoundaryCut=${minRowBoundaryCutGapMm.toFixed(3)}mm rowBoundaryBleed=${minRowBoundaryBleedGapMm.toFixed(3)}mm`
  );
  assert.ok(rowBoundaryPairCount > 0, 'Must verify at least 1 cross-row boundary pair');
  assert.ok(minCutGapMm >= 4.2 - 0.02, `CUT–CUT gap must be >= 4.2 mm, got ${minCutGapMm.toFixed(3)} mm`);
  assert.ok(minBleedGapMm >= 0.2 - 0.02, `BLEED–BLEED gap must be >= 0.2 mm, got ${minBleedGapMm.toFixed(3)} mm`);
  assert.ok(minRowBoundaryCutGapMm >= 4.2 - 0.02, `Row-boundary CUT gap must be >= 4.2 mm, got ${minRowBoundaryCutGapMm.toFixed(3)} mm`);
  assert.ok(minRowBoundaryBleedGapMm >= 0.2 - 0.02, `Row-boundary BLEED gap must be >= 0.2 mm, got ${minRowBoundaryBleedGapMm.toFixed(3)} mm`);

  // Export PRINT PDF (with marks), CUT PDF, and Preview PNG
  const bundle = await exportV1StickerBatchBundle({
    v1PlanState: plan,
    baseName: 'StripDP_20Tem_330x390',
    verifyEachCutPage: true,
    includeLayeredAi: false,
  });
  assert.equal(bundle.finalCheck?.productionReady, true, `Export check failed: ${JSON.stringify(bundle.finalCheck?.errors)}`);

  const previewPng = renderSheetPreviewPng(plan, 330, 390, { markInsetMm: 10, markSizeMm: 5, scale: 3 });
  assert.ok(previewPng.byteLength > 0);
  const outputDir = process.env.PRINTKIT_STRIP_ARTIFACT_DIR;
  if (outputDir) {
    fs.writeFileSync(path.join(outputDir, 'StripDP_20Tem_330x390_PRINT.pdf'), bundle.printPdfBytes);
    fs.writeFileSync(path.join(outputDir, 'StripDP_20Tem_330x390_CUT.pdf'), bundle.cutPageFiles[0].bytes);
    fs.writeFileSync(path.join(outputDir, 'StripDP_20Tem_330x390_PREVIEW.png'), previewPng);
  }

  const loadedPrint = await PDFDocument.load(bundle.printPdfBytes);
  const loadedCut = await PDFDocument.load(bundle.cutPageFiles[0].bytes);
  assert.ok(Math.abs(loadedPrint.getPage(0).getWidth() * PT_TO_MM - 330) < 0.2);
  assert.ok(Math.abs(loadedPrint.getPage(0).getHeight() * PT_TO_MM - 390) < 0.2);
  assert.equal(loadedCut.getPageCount(), 1);
  console.log('[ACCEPTANCE-20TEM] Warnings:', JSON.stringify(plan.warnings || []));
});

test('TIE-BREAK & FALLBACK: Uniform equal-size stickers prefer Grid over Strip-DP when sets are equal', async () => {
  // Draw 4 identical 50x50mm colored squares onto a 120x120mm (300px) PNG -> extract contours via real pipeline
  const wPx = 300;
  const hPx = 300;
  const rgba = new Uint8ClampedArray(wPx * hPx * 4);
  const paintSq = (x0, y0, s, col) => {
    for (let y = y0; y < y0 + s; y++) {
      for (let x = x0; x < x0 + s; x++) {
        const idx = (y * wPx + x) * 4;
        rgba[idx] = col[0]; rgba[idx + 1] = col[1]; rgba[idx + 2] = col[2]; rgba[idx + 3] = 255;
      }
    }
  };
  paintSq(15, 15, 115, [239, 68, 68]);
  paintSq(170, 15, 115, [16, 185, 129]);
  paintSq(15, 170, 115, [59, 130, 246]);
  paintSq(170, 170, 115, [245, 158, 11]);
  const sqPng = encodePngRgba(wPx, hPx, rgba);
  clearStickerPipelineBaseCache();
  const contoursMm = extractSmoothPngAlphaContours(
    { width: wPx, height: hPx, getContext: () => ({ getImageData: () => ({ width: wPx, height: hPx, data: rgba }) }) },
    120,
    120,
    { offsetMm: 0, bleedOffsetMm: 1.5, smoothness: 0.2 }
  );
  assert.equal(contoursMm.length, 4, `Expected 4 uniform squares, got ${contoursMm.length}`);

  const plan = await buildV1StickerTabPlan({
    v1Payload: {
      sourceFileName: 'Uniform_4Squares.png',
      cleanArtworkBytes: new Uint8Array(sqPng),
      sourceSizeMm: { w: 120, h: 120 },
      bleedOffsetMm: 1.5,
      contoursMm,
    },
    config: {
      paperSizeKey: 'D330x390',
      orientation: 'portrait',
      marginTop: 12,
      marginBottom: 12,
      marginLeft: 12,
      marginRight: 12,
      gutterX: 3.5,
      gutterY: 3.5,
      bleedMm: 1.5,
      stickerUnit: 'single',
      stickerShape: 'pdfContour',
      stickerLayout: 'optimal',
      pontType: 'circle5mm',
      pontMarginMm: 10,
      pontSizeMm: 5,
      repeatCompleteSets: true,
    },
    bleedPolicy: 'strict',
    fillSpareSlots: false,
    pipelineCache: createStickerPipelineCache(),
  });

  assert.equal(plan.supported, true);
  assert.ok(plan.completeSetFill.gridSets >= 1);
  assert.equal(
    plan.completeSetFill.method,
    'grid',
    `When Grid (${plan.completeSetFill.gridSets} sets) >= Strip-DP (${plan.completeSetFill.stripSets} sets), tool must choose 'grid', got '${plan.completeSetFill.method}'`
  );
});
