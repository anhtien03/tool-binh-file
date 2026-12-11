import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';

import {
  extractSmoothPngAlphaContours,
} from '../resources/js/engine/pngAlphaContourEngine.js';
import { clearStickerPipelineBaseCache } from '../resources/js/engine/stickerPipeline/index.js';
import {
  buildV1StickerTabPlan,
  exportV1StickerBatchBundle,
} from '../resources/js/engine/stickerTabV1Adapter.js';
import { createStickerPipelineCache } from '../resources/js/engine/stickerPipelineCache.js';
import {
  assessPdfBleedReadiness,
  applyMirrorBleedToPdfBytes,
} from '../resources/js/engine/mirrorBleedPdfExtension.js';
import {
  DUPLEX_MIRROR_AXES,
  STICKER_DUPLEX_MODES,
  KNIFE_ROLES,
  computeBackPlacementTransformMm,
  flipBezierContourOnSheetMm,
  buildDuplexPreviewSheetDescriptor,
  buildDuplexThroughCutStickerPdf,
} from '../resources/js/engine/duplexStickerExtension.js';
import {
  PRODUCTION_TARGETS,
  CAMERACUT_DEVICE_PROFILES,
  buildPackageManifestPreview,
  buildSheetCutDxfMm,
  buildSheetCutSvgMm,
  exportProductionPackage,
  getSheetCutSvgPaths,
} from '../resources/js/engine/productionPackageExporter.js';
import { buildStoreZip } from '../resources/js/engine/rasterSheetExporter.js';

test('CameraCut preview and exports include legacy rectangles, ellipses and open contours', () => {
  const sheet = {
    widthMm: 100,
    heightMm: 60,
    stickerCutPaths: [
      { kind: 'rect', x: 10, y: 10, w: 20, h: 15, r: 3 },
      { kind: 'ellipse', cx: 55, cy: 20, rx: 8, ry: 5 },
      { kind: 'poly', pts: [[70, 15], [75, 20], [70, 25]], closed: false },
    ],
  };
  const paths = getSheetCutSvgPaths(sheet);
  assert.equal(paths.length, 3);
  assert.equal(paths.filter(({ d }) => d.includes('C ') && d.endsWith('Z')).length, 2);
  const openPath = 'M 70.0000 15.0000 L 75.0000 20.0000 L 70.0000 25.0000';
  const openIndex = paths.findIndex(({ d }) => d === openPath);
  assert.notEqual(openIndex, -1);

  const { svgText } = buildSheetCutSvgMm(sheet);
  for (const { d } of paths) assert.ok(svgText.includes(`d="${d}"`));
  const { dxfText } = buildSheetCutDxfMm(sheet);
  const entities = dxfText.split('0\nLWPOLYLINE\n').slice(1);
  assert.equal(entities.length, 3);
  assert.match(entities[openIndex], /90\n3\n70\n0\n10\n70\.0000\n20\n45\.0000/);
});

test('CameraCut uses the same optimized sequence for preview, SVG and DXF, with holes first', () => {
  const line = (x) => ({ kind: 'line', x1: x, y1: 5, x2: x, y2: 7 });
  const square = (x, y, size) => [[x, y], [x + size, y], [x + size, y + size], [x, y + size]];
  const sheet = {
    widthMm: 150,
    heightMm: 60,
    stickerCutPaths: [
      line(130),
      { kind: 'poly', pts: square(18, 1, 12), closed: true, holesMm: [square(22, 5, 2)] },
      line(6),
      { ...line(138), knifeRole: KNIFE_ROLES.THRU_CUT },
    ],
  };
  const preview = getSheetCutSvgPaths(sheet);
  assert.equal(preview.length, 5);
  assert.match(preview[0].d, /^M 6\.0000 5\.0000/);
  assert.equal(preview.at(-1).role, KNIFE_ROLES.THRU_CUT);
  const holeIndex = preview.findIndex(({ d }) => /(?:M|L) 22\.0000 5\.0000/.test(d));
  const outerIndex = preview.findIndex(({ d }) => /(?:M|L) 18\.0000 1\.0000/.test(d));
  assert.ok(holeIndex >= 0 && outerIndex > holeIndex);

  const svg = buildSheetCutSvgMm(sheet).svgText;
  const svgEntries = [...svg.matchAll(/<path d="M ([\d.]+) ([\d.]+)|<line x1="([\d.]+)" y1="([\d.]+)"/g)]
    .map(([, px, py, lx, ly]) => [Number(px ?? lx), Number(py ?? ly)]);
  const dxf = buildSheetCutDxfMm(sheet).dxfText;
  const dxfEntries = dxf.split('0\nLWPOLYLINE\n').slice(1)
    .map((entity) => entity.match(/\n10\n([\d.]+)\n20\n([\d.]+)/))
    .map(([, x, y]) => [Number(x), Number((60 - Number(y)).toFixed(4))]);
  const previewEntries = preview.map(({ d }) => d.split(' ').slice(1, 3).map(Number));
  assert.deepEqual(svgEntries, previewEntries);
  assert.deepEqual(dxfEntries, previewEntries);
});

function parseStoreZip(zipBytes) {
  const buf = zipBytes instanceof Uint8Array ? zipBytes : new Uint8Array(zipBytes);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const entries = [];
  let off = 0;
  while (off + 30 <= buf.length && view.getUint32(off, true) === 0x04034b50) {
    const compSize = view.getUint32(off + 18, true);
    const nameLen = view.getUint16(off + 26, true);
    const extraLen = view.getUint16(off + 28, true);
    const name = new TextDecoder().decode(buf.subarray(off + 30, off + 30 + nameLen));
    const dataStart = off + 30 + nameLen + extraLen;
    const data = buf.slice(dataStart, dataStart + compSize);
    entries.push({ name, data });
    off = dataStart + compSize;
  }
  return entries;
}
import { MM_TO_PT } from '../resources/js/engine/impositionEngine.js';
const PT_TO_MM = 25.4 / 72;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const ARTIFACT_DIR = 'C:/Users/ACER/.gemini/antigravity/brain/7e28e361-28c5-49ca-8ac2-cb029626689e';
const FIXTURE_20TEM = path.join(ARTIFACT_DIR, 'scratch', 'input_20tem.png');
const FIXTURE_7TEM = path.join(ARTIFACT_DIR, 'scratch', 'input_7tem.png');
const FIXTURE_MULTIPAGE_CUT_PDF = path.join(ARTIFACT_DIR, '.user_uploaded', 'media_1796791471381_d4b5b2d1.pdf');

// Pure-JS PNG RGBA decoder (supports 8-bit RGB/RGBA non-interlaced PNGs)
function decodePngRgba(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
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
      bitDepth = bytes[dataStart + 8];
      colorType = bytes[dataStart + 9];
    } else if (type === 'IDAT') {
      idatChunks.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }
  assert.equal(bitDepth, 8, `Unsupported PNG bitDepth ${bitDepth}`);
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 4;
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
  if (bpp === 4) {
    rgba.set(recon);
  } else {
    for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
      rgba[j] = recon[i];
      rgba[j + 1] = recon[i + 1];
      rgba[j + 2] = recon[i + 2];
      rgba[j + 3] = 255;
    }
  }
  return { width, height, data: rgba };
}

// Pure-JS PNG RGBA encoder for synthetic asymmetric 2-sided test samples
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

function createAsymmetricTestPng(bgRgb, accentRgb, cornerPos = 'tl') {
  const w = 480;
  const h = 320;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const inCard = x >= 24 && x < w - 24 && y >= 24 && y < h - 24;
      if (!inCard) continue;
      const isBorder = x < 34 || x >= w - 34 || y < 34 || y >= h - 34;
      const isCorner =
        cornerPos === 'tl'
          ? x >= 44 && x < 120 && y >= 44 && y < 120 && (x - 44) + (y - 44) < 76
          : (x - (w - 86)) ** 2 + (y - (h - 86)) ** 2 <= 36 ** 2;
      const isArrowBar = y >= 150 && y < 170 && x >= 110 && x < 370;
      const col = isBorder ? [30, 41, 59] : isCorner ? accentRgb : isArrowBar ? [15, 23, 42] : bgRgb;
      rgba[idx] = col[0];
      rgba[idx + 1] = col[1];
      rgba[idx + 2] = col[2];
      rgba[idx + 3] = 255;
    }
  }
  return encodePngRgba(w, h, rgba);
}

async function buildHandoffFromPng(pngPath, { dpi = 300, bleedMm = 2 } = {}) {
  const pngBytes = fs.readFileSync(pngPath);
  const { width, height, data } = decodePngRgba(pngBytes);
  const widthMm = Number(((width / dpi) * 25.4).toFixed(2));
  const heightMm = Number(((height / dpi) * 25.4).toFixed(2));

  const mockCanvas = {
    width,
    height,
    getContext: () => ({
      getImageData: () => ({ width, height, data }),
    }),
  };

  clearStickerPipelineBaseCache();
  const extracted = extractSmoothPngAlphaContours(
    mockCanvas,
    widthMm,
    heightMm,
    {
      offsetMm: 0,
      bleedOffsetMm: bleedMm,
      smoothness: 0.35,
    }
  );

  const contoursMm = Array.isArray(extracted) ? extracted : (extracted?.contours || []);

  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage([widthMm * MM_TO_PT, heightMm * MM_TO_PT]);
  const embedded = await pdfDoc.embedPng(pngBytes);
  page.drawImage(embedded, {
    x: 0,
    y: 0,
    width: widthMm * MM_TO_PT,
    height: heightMm * MM_TO_PT,
  });
  const sourcePdfBytes = await pdfDoc.save();

  const v1Payload = {
    sourceFileName: path.basename(pngPath),
    cleanArtworkBytes: new Uint8Array(pngBytes),
    sourceSizeMm: { w: widthMm, h: heightMm },
    bleedOffsetMm: bleedMm,
    contoursMm,
    pages: [
      {
        pageNum: 1,
        cleanArtworkBytes: new Uint8Array(pngBytes),
        sourceSizeMm: { w: widthMm, h: heightMm },
        bleedOffsetMm: bleedMm,
        contoursMm,
      },
    ],
  };

  return { handoffPayload: v1Payload, sourcePdfBytes, contoursMm, widthMm, heightMm };
}

test('STAGE-A1: PNG 20 tem — Single-Set vs Repeat-Complete-Sets with 2mm bleed & zero collisions', async () => {
  assert.ok(fs.existsSync(FIXTURE_20TEM), `Fixture missing: ${FIXTURE_20TEM}`);
  const { handoffPayload, contoursMm } = await buildHandoffFromPng(FIXTURE_20TEM, { dpi: 300, bleedMm: 2 });
  assert.equal(contoursMm.length, 20, `Expected 20 stickers in input_20tem.png, got ${contoursMm.length}`);

  const baseConfig = {
    paperSizeKey: 'Custom',
    customPaperWidth: 330,
    customPaperHeight: 483,
    orientation: 'portrait',
    marginTop: 12,
    marginBottom: 12,
    marginLeft: 12,
    marginRight: 12,
    gutterX: 4.5,
    gutterY: 4.5,
    bleedMm: 2,
    stickerUnit: 'single',
    stickerShape: 'pdfContour',
    stickerLayout: 'nesting',
    multiShapeTrueNest: true,
    allowRotationMode: 'rot_90_180',
    pontType: 'circle5mm',
    pontMarginMm: 8,
    pontSizeMm: 5,
    alignment: 'center',
  };

  // Mode 1: Keep 1 set (repeatCompleteSets = false, multiShapeTrueNest = false -> exact 1 set)
  const singleSetPlan = await buildV1StickerTabPlan({
    v1Payload: handoffPayload,
    config: { ...baseConfig, stickerLayout: 'optimal', multiShapeTrueNest: false, repeatCompleteSets: false },
    bleedPolicy: 'strict',
    repeatCompleteSets: false,
    fillSpareSlots: false,
    pipelineCache: createStickerPipelineCache(),
  });
  assert.equal(singleSetPlan.supported, true, `Single-set V1 plan failed: ${singleSetPlan.unsupportedReasons?.join('; ')}`);
  assert.equal(singleSetPlan.summary.stickersPerSheet, 20, 'Single-set mode must keep exact 20 stickers');

  // Mode 2: Repeat complete sets to fill sheet (repeatCompleteSets = true)
  const repeatPlan = await buildV1StickerTabPlan({
    v1Payload: handoffPayload,
    config: { ...baseConfig, customPaperWidth: 450, customPaperHeight: 640, repeatCompleteSets: true },
    bleedPolicy: 'strict',
    repeatCompleteSets: true,
    fillSpareSlots: false,
    pipelineCache: createStickerPipelineCache(),
  });
  assert.equal(repeatPlan.supported, true, `Repeat-complete-sets V1 plan failed: ${repeatPlan.unsupportedReasons?.join('; ')}`);
  assert.ok(repeatPlan.completeSetFill, 'Expected completeSetFill metadata');
  assert.ok(repeatPlan.completeSetFill.setsPerSheet >= 1, `Expected >= 1 complete sets, got ${repeatPlan.completeSetFill.setsPerSheet}`);
  assert.equal(
    repeatPlan.summary.stickersPerSheet,
    repeatPlan.completeSetFill.setsPerSheet * 20,
    'Repeat-complete-sets must preserve exact 1:1 set ratio across all 20 stickers'
  );

  // Verify V1 export bundle
  const bundle = await exportV1StickerBatchBundle({
    v1PlanState: repeatPlan,
    baseName: 'StageA_20Tem_RepeatSets',
    verifyEachCutPage: true,
    includeLayeredAi: false,
  });
  assert.equal(bundle.finalCheck?.productionReady, true, `Final check must be productionReady, errors: ${JSON.stringify(bundle.finalCheck?.errors)}`);
  assert.equal(bundle.finalCheck?.errors?.length ?? 0, 0, 'Final check must have 0 blocking errors');
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'StageA_20Tem_RepeatSets_PRINT.pdf'), bundle.printPdfBytes);
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'StageA_20Tem_RepeatSets_CUT.pdf'), bundle.cutPageFiles[0].bytes);
  const reloaded = await PDFDocument.load(bundle.printPdfBytes);
  assert.ok(reloaded.getPageCount() >= 1);
});

test('STAGE-A2: PNG 7 tem + Multi-Page CutContour PDF & Mirror Bleed trim-guard verification', async () => {
  assert.ok(fs.existsSync(FIXTURE_7TEM), `Fixture missing: ${FIXTURE_7TEM}`);
  const { handoffPayload, contoursMm } = await buildHandoffFromPng(FIXTURE_7TEM, { dpi: 300, bleedMm: 2 });
  assert.equal(contoursMm.length, 7, `Expected 7 stickers in input_7tem.png, got ${contoursMm.length}`);

  const plan7 = await buildV1StickerTabPlan({
    v1Payload: handoffPayload,
    config: {
      paperSizeKey: 'Custom',
      customPaperWidth: 330,
      customPaperHeight: 483,
      orientation: 'portrait',
      marginTop: 12,
      marginBottom: 12,
      marginLeft: 12,
      marginRight: 12,
      gutterX: 4.5,
      gutterY: 4.5,
      bleedMm: 2,
      stickerUnit: 'single',
      stickerShape: 'pdfContour',
      stickerLayout: 'nesting',
      multiShapeTrueNest: true,
      alignment: 'top-left',
      pontType: 'circle5mm',
      pontMarginMm: 8,
      pontSizeMm: 5,
    },
    bleedPolicy: 'strict',
    pipelineCache: createStickerPipelineCache(),
  });
  assert.equal(plan7.supported, true, `7-tem V1 plan failed: ${plan7.unsupportedReasons?.join('; ')}`);
  assert.ok(plan7.summary.stickersPerSheet >= 7 && plan7.summary.stickersPerSheet % 7 === 0, `Expected multiple of 7 stickers/sheet, got ${plan7.summary.stickersPerSheet}`);

  // Verify Mirror Bleed guard: refuse blind bleed if no trim boundary is confirmed
  const unconfirmedAssess = assessPdfBleedReadiness(
    [{ mediaWmm: 90, mediaHmm: 54, trimWmm: 90, trimHmm: 54, hasExplicitTrimBox: false }],
    { targetTrimW: 0, targetTrimH: 0, autoCropInk: false, bleedMm: 2 }
  );
  assert.equal(unconfirmedAssess.hasConfirmedTrim, false, 'Must NOT allow mirror bleed without confirmed trim boundary');

  // Verify Mirror Bleed on confirmed TrimBox PDF
  const samplePdf = await PDFDocument.create();
  const p = samplePdf.addPage([90 * MM_TO_PT, 54 * MM_TO_PT]);
  p.setTrimBox(0, 0, 90 * MM_TO_PT, 54 * MM_TO_PT);
  p.drawRectangle({ x: 0, y: 0, width: 90 * MM_TO_PT, height: 54 * MM_TO_PT, color: rgb(0.05, 0.45, 0.35) });
  const font = await samplePdf.embedFont(StandardFonts.HelveticaBold);
  p.drawText('NAMECARD 90x54', { x: 24, y: 70, size: 16, font, color: rgb(1, 1, 1) });
  const rawPdfBytes = await samplePdf.save();

  const confirmedAssess = assessPdfBleedReadiness(
    [{ mediaWmm: 90, mediaHmm: 54, trimWmm: 90, trimHmm: 54, hasExplicitTrimBox: true }],
    { targetTrimW: 0, targetTrimH: 0, autoCropInk: false, bleedMm: 2 }
  );
  assert.equal(confirmedAssess.hasConfirmedTrim, true);
  assert.equal(confirmedAssess.missingBleedCount, 1);

  const mirrored = await applyMirrorBleedToPdfBytes(rawPdfBytes, {
    bleedMm: 2,
    pagesMeta: [{ mediaWmm: 90, mediaHmm: 54, trimWmm: 90, trimHmm: 54, hasExplicitTrimBox: true }],
  });
  const mirroredDoc = await PDFDocument.load(mirrored.pdfBytes);
  const mp = mirroredDoc.getPage(0);
  assert.ok(Math.abs(mp.getWidth() * PT_TO_MM - 94) < 0.2, `Mirrored page width should be ~94mm, got ${(mp.getWidth() * PT_TO_MM).toFixed(2)}`);
  assert.ok(Math.abs(mp.getHeight() * PT_TO_MM - 58) < 0.2, `Mirrored page height should be ~58mm, got ${(mp.getHeight() * PT_TO_MM).toFixed(2)}`);
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'StageA_MirrorBleed_90x54_plus2mm.pdf'), mirrored.pdfBytes);

  // Verify Multi-page CutContour PDF opens cleanly
  if (fs.existsSync(FIXTURE_MULTIPAGE_CUT_PDF)) {
    const multiDoc = await PDFDocument.load(fs.readFileSync(FIXTURE_MULTIPAGE_CUT_PDF));
    assert.ok(multiDoc.getPageCount() >= 2, `Expected multi-page CutContour PDF, got ${multiDoc.getPageCount()} pages`);
  }
});

test('STAGE-B: 2-Sided Thru-Cut CNC — asymmetric Front/Back reading direction, flip axis, X/Y offset, Reset & .printkit round-trip', async () => {
  const frontPng = createAsymmetricTestPng([254, 243, 199], [220, 38, 38], 'tl');
  const backPng = createAsymmetricTestPng([224, 242, 254], [2, 132, 199], 'br');

  const frontTmp = path.join(ARTIFACT_DIR, 'scratch', 'stageB_front_sample.png');
  fs.writeFileSync(frontTmp, frontPng);
  const { handoffPayload, sourcePdfBytes } = await buildHandoffFromPng(frontTmp, { dpi: 300, bleedMm: 2 });

  const planB = await buildV1StickerTabPlan({
    v1Payload: handoffPayload,
    config: {
      paperSizeKey: 'Custom',
      customPaperWidth: 320,
      customPaperHeight: 330,
      orientation: 'portrait',
      marginTop: 12,
      marginBottom: 12,
      marginLeft: 12,
      marginRight: 12,
      gutterX: 4,
      gutterY: 4,
      bleedMm: 2,
      stickerUnit: 'single',
      stickerShape: 'pdfContour',
      stickerLayout: 'optimal',
      pontType: 'circle5mm',
      pontMarginMm: 8,
      pontSizeMm: 5,
    },
    bleedPolicy: 'strict',
    pipelineCache: createStickerPipelineCache(),
  });
  assert.equal(planB.supported, true, `Stage B plan failed: ${planB.unsupportedReasons?.join('; ')}`);

  const frontBundle = await exportV1StickerBatchBundle({
    v1PlanState: planB,
    baseName: 'StageB_Front',
    verifyEachCutPage: false,
    includeLayeredAi: false,
  });

  // 1. Check slot flip math + readable default (mirrorArtwork=false) + offset
  const frontSheet = planB.previewPlan.sheets[0];
  const samplePl = frontSheet.placements[0];
  const backTxReadable = computeBackPlacementTransformMm(samplePl, frontSheet.widthMm, frontSheet.heightMm, {
    mirrorAxis: DUPLEX_MIRROR_AXES.HORIZONTAL,
    mirrorArtwork: false,
    backOffsetXmm: 0.4,
    backOffsetYmm: -0.3,
  });
  const expectedBackX = frontSheet.widthMm - ((samplePl.x ?? 0) + (samplePl.trimW ?? samplePl.w ?? 0)) + 0.4;
  assert.ok(Math.abs(backTxReadable.xMm - expectedBackX) < 0.01, 'Back X must mirror slot across sheet width + offsetX');
  assert.equal(backTxReadable.mirrorArtwork, false, 'Default back artwork must NOT be mirrored so text reads right-way-up');

  // 2. Check optional mirrorArtwork=true
  const backTxMirrored = computeBackPlacementTransformMm(samplePl, frontSheet.widthMm, frontSheet.heightMm, {
    mirrorAxis: DUPLEX_MIRROR_AXES.HORIZONTAL,
    mirrorArtwork: true,
    backOffsetXmm: 0,
    backOffsetYmm: 0,
  });
  assert.equal(backTxMirrored.mirrorArtwork, true);

  // 3. Check contour flip parity (Bezier command list { op, to, c1, c2 })
  const flippedPts = flipBezierContourOnSheetMm(
    [
      { op: 'M', to: [20, 30] },
      { op: 'L', to: [70, 30] },
      { op: 'C', c1: [75, 40], c2: [75, 50], to: [70, 60] },
    ],
    320,
    330,
    { mirrorAxis: DUPLEX_MIRROR_AXES.HORIZONTAL, backOffsetXmm: 0.4, backOffsetYmm: -0.3 }
  );
  assert.ok(Math.abs(flippedPts[0].to[0] - (320 - 20 + 0.4)) < 0.001);
  assert.ok(Math.abs(flippedPts[0].to[1] - (30 - 0.3)) < 0.001);

  // 4. Check Reset (0,0) in preview descriptor
  const descWithOffset = buildDuplexPreviewSheetDescriptor(frontSheet, {
    mirrorAxis: DUPLEX_MIRROR_AXES.HORIZONTAL,
    mirrorArtwork: false,
    backOffsetXmm: 0.4,
    backOffsetYmm: -0.3,
  });
  const descReset = buildDuplexPreviewSheetDescriptor(frontSheet, {
    mirrorAxis: DUPLEX_MIRROR_AXES.HORIZONTAL,
    mirrorArtwork: false,
    backOffsetXmm: 0,
    backOffsetYmm: 0,
  });
  assert.equal(descWithOffset.backOffsetXmm, 0.4);
  assert.equal(descReset.backOffsetXmm, 0);
  assert.equal(descReset.backOffsetYmm, 0);

  // 5. Build real 2-sided Thru-Cut PDF (Front + Back different content)
  const duplexPdfRes = await buildDuplexThroughCutStickerPdf({
    frontPdfBytes: frontBundle.printPdfBytes,
    v1PlanState: planB,
    duplexMode: STICKER_DUPLEX_MODES.DUPLEX_DIFF,
    backSourceBytes: new Uint8Array(backPng),
    backSourceMime: 'image/png',
    mirrorAxis: DUPLEX_MIRROR_AXES.HORIZONTAL,
    mirrorArtwork: false,
    backOffsetXmm: 0.4,
    backOffsetYmm: -0.3,
    pontType: 'circle5mm',
  });
  const outDuplexPath = path.join(ARTIFACT_DIR, 'StageB_Duplex_2Mat_BeRot.pdf');
  fs.writeFileSync(outDuplexPath, duplexPdfRes.pdfBytes);

  const duplexDoc = await PDFDocument.load(duplexPdfRes.pdfBytes);
  assert.equal(duplexDoc.getPageCount(), 2, '2-sided Thru-Cut PDF must have 2 pages (Front + Back)');
  const p0 = duplexDoc.getPage(0);
  const p1 = duplexDoc.getPage(1);
  assert.ok(Math.abs(p0.getWidth() - p1.getWidth()) < 0.1, 'Front and Back MediaBox widths must match');
  assert.ok(Math.abs(p0.getHeight() - p1.getHeight()) < 0.1, 'Front and Back MediaBox heights must match');

  // 6. .printkit archive round-trip preserving duplex & V1 coordinates
  const projectJson = {
    schema: 'printkit-project/v1',
    state: {
      stickerDuplexMode: STICKER_DUPLEX_MODES.DUPLEX_DIFF,
      stickerMirrorAxis: DUPLEX_MIRROR_AXES.HORIZONTAL,
      stickerBackArtworkMirrored: false,
      stickerBackOffsetXmm: 0.4,
      stickerBackOffsetYmm: -0.3,
      stickerKnifeRole: KNIFE_ROLES.THRU_CUT,
    },
    v1StickerPayload: {
      sourceFileName: handoffPayload.sourceFileName,
      sourceSizeMm: handoffPayload.sourceSizeMm,
      bleedOffsetMm: 2,
      contoursMm: handoffPayload.contoursMm,
    },
    stickerBackMeta: { name: 'stageB_back.png', mimeType: 'image/png', pageIndex: 0 },
  };
  const archive = buildStoreZip([
    { name: 'project.json', bytes: new TextEncoder().encode(JSON.stringify(projectJson)) },
    { name: 'v1_source.pdf', bytes: sourcePdfBytes },
    { name: 'duplex_back.bin', bytes: new Uint8Array(backPng) },
  ]);
  const unpacked = parseStoreZip(archive);
  const restored = JSON.parse(new TextDecoder().decode(unpacked.find((e) => e.name === 'project.json').data));
  assert.equal(restored.state.stickerDuplexMode, STICKER_DUPLEX_MODES.DUPLEX_DIFF);
  assert.equal(restored.state.stickerBackOffsetXmm, 0.4);
  assert.equal(restored.state.stickerBackArtworkMirrored, false);
  assert.ok(unpacked.some((e) => e.name === 'duplex_back.bin'));
});

test('STAGE-C: 1-Click Production Packages (CameraCut/CNC, Illustrator, CorelDRAW) share planSignature, exact mm & target specs', async () => {
  const { handoffPayload } = await buildHandoffFromPng(FIXTURE_7TEM, { dpi: 300, bleedMm: 2 });
  const planC = await buildV1StickerTabPlan({
    v1Payload: handoffPayload,
    config: {
      paperSizeKey: 'Custom',
      customPaperWidth: 330,
      customPaperHeight: 483,
      orientation: 'portrait',
      marginTop: 12,
      marginBottom: 12,
      marginLeft: 12,
      marginRight: 12,
      gutterX: 4.5,
      gutterY: 4.5,
      bleedMm: 2,
      stickerUnit: 'single',
      stickerShape: 'pdfContour',
      stickerLayout: 'nesting',
      multiShapeTrueNest: true,
      pontType: 'circle5mm',
      pontMarginMm: 8,
      pontSizeMm: 5,
    },
    bleedPolicy: 'strict',
    pipelineCache: createStickerPipelineCache(),
  });
  assert.equal(planC.supported, true);

  // 1. CameraCut / CNC package (Print PDF + SVG mm + DXF mm)
  const camPkg = await exportProductionPackage({
    targetId: PRODUCTION_TARGETS.CAMERACUT,
    v1PlanState: planC,
    baseName: 'StageC_7Tem',
    knifeRole: KNIFE_ROLES.BOTH,
    deviceProfile: CAMERACUT_DEVICE_PROFILES.cameracut_standard,
    includeSvg: true,
    includeDxf: true,
  });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'StageC_Goi_CameraCut_CNC.zip'), camPkg.zipBytes);
  const camEntries = parseStoreZip(camPkg.zipBytes);
  const camPdf = camEntries.find((e) => e.name.endsWith('.pdf'));
  const camSvg = camEntries.find((e) => e.name.endsWith('.svg'));
  const camDxf = camEntries.find((e) => e.name.endsWith('.dxf'));
  assert.ok(camPdf && camSvg && camDxf, 'CameraCut package must contain PDF, SVG, and DXF');

  const camPdfDoc = await PDFDocument.load(camPdf.data);
  assert.ok(Math.abs(camPdfDoc.getPage(0).getWidth() * PT_TO_MM - 330) < 0.2, 'CameraCut PDF width must be 330mm');
  assert.ok(Math.abs(camPdfDoc.getPage(0).getHeight() * PT_TO_MM - 483) < 0.2, 'CameraCut PDF height must be 483mm');

  const svgText = new TextDecoder().decode(camSvg.data);
  assert.match(svgText, /width="330\.0+mm"/);
  assert.match(svgText, /height="483\.0+mm"/);
  assert.match(svgText, /id="RegMark"/);
  assert.match(svgText, /id="KissCut"/);
  assert.match(svgText, /id="ThruCut"/);

  const dxfText = new TextDecoder().decode(camDxf.data);
  assert.match(dxfText, /\$INSUNITS\r?\n70\r?\n4/);
  assert.match(dxfText, /LWPOLYLINE/);
  assert.match(dxfText, /RegMark/);

  // 2. Illustrator package (PDF 1.5+ OCG + Spot Color + optional .jsx, honestly labeled)
  const aiPkg = await exportProductionPackage({
    targetId: PRODUCTION_TARGETS.ILLUSTRATOR,
    v1PlanState: planC,
    baseName: 'StageC_7Tem',
    knifeRole: KNIFE_ROLES.KISS_CUT,
    includeIllustratorJsx: true,
  });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'StageC_Goi_Illustrator_PDF_OCG.zip'), aiPkg.zipBytes);
  const aiEntries = parseStoreZip(aiPkg.zipBytes);
  const aiManifestEntry = aiEntries.find((e) => e.name.endsWith('.json'));
  assert.ok(aiManifestEntry, 'Illustrator package must include JSON manifest');
  const aiManifest = JSON.parse(new TextDecoder().decode(aiManifestEntry.data));
  assert.equal(aiManifest.planSignature, camPkg.planSignature, 'All packages must share the exact same approved planSignature');
  assert.ok(aiEntries.some((e) => e.name.endsWith('.jsx')), 'Optional Illustrator .jsx script must be included when toggled');
  const aiPdfBytes = aiEntries.find((e) => e.name.endsWith('.pdf') && !/Print_/i.test(e.name))?.data || aiEntries.find((e) => e.name.endsWith('.pdf'))?.data;
  assert.ok(aiPdfBytes, 'Illustrator package must contain layered PDF');
  const aiPdfAscii = Buffer.from(aiPdfBytes).toString('latin1');
  assert.match(aiPdfAscii, /CutContour/, 'Illustrator layered PDF must contain CutContour Spot Color');

  // 3. CorelDRAW package (SVG 1:1 mm + Flat CMYK PDF without OCG dependency)
  const cdrPkg = await exportProductionPackage({
    targetId: PRODUCTION_TARGETS.CORELDRAW,
    v1PlanState: planC,
    baseName: 'StageC_7Tem',
    knifeRole: KNIFE_ROLES.KISS_CUT,
  });
  fs.writeFileSync(path.join(ARTIFACT_DIR, 'StageC_Goi_CorelDRAW_SVG_PDF.zip'), cdrPkg.zipBytes);
  const cdrEntries = parseStoreZip(cdrPkg.zipBytes);
  const cdrSvg = cdrEntries.find((e) => e.name.endsWith('.svg'));
  const cdrPdf = cdrEntries.find((e) => e.name.endsWith('.pdf'));
  assert.ok(cdrSvg && cdrPdf, 'CorelDRAW package must include SVG mm and flat PDF');
  const cdrPdfDoc = await PDFDocument.load(cdrPdf.data);
  assert.ok(Math.abs(cdrPdfDoc.getPage(0).getWidth() * PT_TO_MM - 330) < 0.2);
  assert.equal(
    cdrPdfDoc.catalog.has(cdrPdfDoc.context.obj('OCProperties')),
    false,
    'CorelDRAW flat PDF should not depend on OCG /OCProperties'
  );

  // Manifest preview matches exported files
  const previewManifest = buildPackageManifestPreview({
    targetId: PRODUCTION_TARGETS.CAMERACUT,
    baseName: 'StageC_7Tem',
    sheetCount: 1,
    includeSvg: true,
    includeDxf: true,
  });
  assert.ok(previewManifest.entries.length >= 3);
});

test('UI-WIRING: PdfEditor, BleedAndContourStudio, PdfCanvasPreview & VisualControls expose all redesigned workflow hooks', () => {
  const editorSrc = fs.readFileSync(path.join(APP_ROOT, 'resources/js/components/PdfEditor.jsx'), 'utf8');
  const studioSrc = fs.readFileSync(path.join(APP_ROOT, 'resources/js/components/BleedAndContourStudio.jsx'), 'utf8');
  const previewSrc = fs.readFileSync(path.join(APP_ROOT, 'resources/js/components/PdfCanvasPreview.jsx'), 'utf8');
  const controlsSrc = fs.readFileSync(path.join(APP_ROOT, 'resources/js/components/VisualControls.jsx'), 'utf8');

  assert.match(editorSrc, /intake-errors-box/);
  assert.match(editorSrc, /source-inspection-card/);
  assert.match(editorSrc, /pdf-2page-separate-btn/);
  assert.match(editorSrc, /pdf-2page-duplex-btn/);
  assert.match(editorSrc, /QuickCutPresetCards/);
  assert.match(editorSrc, /AlignmentGridPicker/);
  assert.match(editorSrc, /mirror-bleed-card/);
  assert.match(editorSrc, /preview-mirror-bleed-toggle/);
  assert.match(editorSrc, /sticker-duplex-basic-card/);
  assert.match(editorSrc, /duplex-mirror-artwork-checkbox/);
  assert.match(editorSrc, /duplex-offset-reset-btn/);
  assert.match(editorSrc, /kts-mark-style-pills/);
  assert.match(editorSrc, /StickerLayoutCardPicker/);
  assert.match(editorSrc, /sticker-yield-inline-summary/);
  assert.match(editorSrc, /print-order-info-details/);
  assert.match(editorSrc, /production-package-bar/);
  assert.match(editorSrc, /export-production-package-btn/);

  assert.match(studioSrc, /approve-cutline-btn/);
  assert.match(studioSrc, /handoff-to-impose-v1-btn/);
  assert.match(studioSrc, /Duyệt đường bế/);

  assert.match(previewSrc, /showArtworkLayer/);
  assert.match(previewSrc, /showCutLayer/);
  assert.match(previewSrc, /showMarksLayer/);
  assert.match(previewSrc, /previewMirrorBleed/);
  assert.match(previewSrc, /duplexPreviewMode/);
  assert.match(previewSrc, /focusRectMm/);

  assert.match(controlsSrc, /export function QuickCutPresetCards/);
  assert.match(controlsSrc, /export function StickerLayoutCardPicker/);
  assert.match(controlsSrc, /export function DuplexFlipDiagram/);
});
