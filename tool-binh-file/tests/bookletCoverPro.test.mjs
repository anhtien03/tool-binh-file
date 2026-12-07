import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { PDFDocument, PDFName, PDFRawStream, rgb } from 'pdf-lib';

import {
  VN_BOOK_PAPER_PRESETS,
  BINDING_GLUE_PRESETS,
  recommendCreepPerSheetMm,
  calculateSpineThicknessMm,
  computeSmythSewnSignatures,
  exportBookletCoverSpreadPdf,
  exportBlankCoverTemplatePdf,
} from '../resources/js/engine/bookletCoverExtension.js';

const MM_TO_PT = 72 / 25.4;
const ROOT = path.resolve(import.meta.dirname, '..');

async function makeCoverSourcePdf(pageCount = 4, wMm = 148, hMm = 210) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    const p = doc.addPage([wMm * MM_TO_PT, hMm * MM_TO_PT]);
    p.drawRectangle({
      x: 8 * MM_TO_PT,
      y: 8 * MM_TO_PT,
      width: (wMm - 16) * MM_TO_PT,
      height: (hMm - 16) * MM_TO_PT,
      color: rgb(0.15 * ((i % 4) + 1), 0.45, 0.35),
    });
  }
  return await doc.save();
}

function decodePdfHexStrings(rawStreamText) {
  const decodedHex = rawStreamText.replace(/<([0-9A-Fa-f]{4,})>/g, (_, hex) => {
    if (hex.length % 2 !== 0) return _;
    return Buffer.from(hex, 'hex').toString('latin1');
  });
  return `${rawStreamText}\n${decodedHex}`;
}

function decodePageContentStream(pdfDoc, pageIndex = 0) {
  const page = pdfDoc.getPage(pageIndex);
  const contentsRef = page.node.get(PDFName.of('Contents'));
  const resolved = pdfDoc.context.lookup(contentsRef);
  const streams = Array.isArray(resolved?.array)
    ? resolved.array.map((r) => pdfDoc.context.lookup(r))
    : [resolved];
  const chunks = [];
  for (const stream of streams) {
    if (stream instanceof PDFRawStream) {
      const raw = Buffer.from(stream.contents);
      try {
        chunks.push(decodePdfHexStrings(zlib.inflateSync(raw).toString('latin1')));
      } catch {
        chunks.push(decodePdfHexStrings(raw.toString('latin1')));
      }
    }
  }
  return chunks.join('\n');
}

test('VN_BOOK_PAPER_PRESETS exports frozen Vietnamese printshop paper catalog with exact calipers', () => {
  assert.ok(Object.isFrozen(VN_BOOK_PAPER_PRESETS), 'VN_BOOK_PAPER_PRESETS array must be frozen');
  assert.equal(VN_BOOK_PAPER_PRESETS.length, 13);

  const expected = [
    ['ford_70', 70, 0.090],
    ['ford_80', 80, 0.105],
    ['ford_100', 100, 0.130],
    ['ford_120', 120, 0.155],
    ['couche_100', 100, 0.085],
    ['couche_120', 120, 0.100],
    ['couche_150', 150, 0.125],
    ['couche_200', 200, 0.175],
    ['couche_250', 250, 0.230],
    ['couche_300', 300, 0.285],
    ['ivory_250', 250, 0.320],
    ['ivory_300', 300, 0.380],
    ['art_120', 120, 0.165],
  ];

  for (const [id, gsm, caliperMm] of expected) {
    const item = VN_BOOK_PAPER_PRESETS.find((p) => p.id === id);
    assert.ok(item, `Missing paper preset ${id}`);
    assert.ok(Object.isFrozen(item), `Preset ${id} object must be frozen`);
    assert.equal(item.gsm, gsm);
    assert.equal(item.caliperMm, caliperMm);
    assert.equal(typeof item.labelVi, 'string');
    assert.ok(item.labelVi.length > 0);
    assert.equal(typeof item.category, 'string');
    assert.ok(item.category.length > 0);
  }
});

test('BINDING_GLUE_PRESETS exports frozen glue allowance presets (EVA, PUR, Sewn+Glue, None)', () => {
  assert.ok(Object.isFrozen(BINDING_GLUE_PRESETS), 'BINDING_GLUE_PRESETS array must be frozen');
  assert.equal(BINDING_GLUE_PRESETS.length, 4);

  const expected = [
    ['eva', 'Keo nhiệt EVA (+0.8 mm)', 0.8],
    ['pur', 'Keo PUR cao cấp (+0.5 mm)', 0.5],
    ['sewn_glue', 'Khâu chỉ + Vào keo (+1.2 mm)', 1.2],
    ['none', 'Không bù keo (0 mm)', 0],
  ];

  for (const [id, labelVi, glueMm] of expected) {
    const item = BINDING_GLUE_PRESETS.find((g) => g.id === id);
    assert.ok(item, `Missing glue preset ${id}`);
    assert.ok(Object.isFrozen(item), `Glue preset ${id} object must be frozen`);
    assert.equal(item.labelVi, labelVi);
    assert.equal(item.glueMm, glueMm);
  }
});

test('computeSmythSewnSignatures accepts all [4, 8, 12, 16, 20, 24, 32] signature sizes', () => {
  // 12-page signatures (3-sheet C150 standard)
  const sig12 = computeSmythSewnSignatures(72, 12);
  assert.equal(sig12.signatureCount, 6);
  assert.equal(sig12.paddedPages, 72);
  assert.equal(sig12.signatures.length, 6);
  assert.deepEqual(sig12.signatures[0], { index: 1, startPage: 1, endPage: 12, collationMarkYmm: 20 });
  assert.deepEqual(sig12.signatures[5], { index: 6, startPage: 61, endPage: 72, collationMarkYmm: 40 });

  // 20-page signatures (5-sheet signature) with partial trailing signature padding
  const sig20 = computeSmythSewnSignatures(50, 20);
  assert.equal(sig20.signatureCount, 3);
  assert.equal(sig20.paddedPages, 60);
  assert.equal(sig20.signatures[2].startPage, 41);
  assert.equal(sig20.signatures[2].endPage, 50);

  // 24-page signatures (6-sheet signature)
  const sig24 = computeSmythSewnSignatures(72, 24);
  assert.equal(sig24.signatureCount, 3);
  assert.equal(sig24.paddedPages, 72);
  assert.equal(sig24.signatures[1].startPage, 25);
  assert.equal(sig24.signatures[1].endPage, 48);

  // Confirm all 7 valid sizes work without falling back to 16
  for (const size of [4, 8, 12, 16, 20, 24, 32]) {
    const res = computeSmythSewnSignatures(size * 2, size);
    assert.equal(res.signatureCount, 2, `Size ${size} must yield 2 signatures for ${size * 2} pages`);
    assert.equal(res.paddedPages, size * 2);
  }

  // Invalid signature size still falls back safely to 16
  const fallback = computeSmythSewnSignatures(32, 14);
  assert.equal(fallback.signatureCount, 2);
  assert.equal(fallback.paddedPages, 32);
});

test('recommendCreepPerSheetMm returns 2x single-sheet caliper rounded to 3 decimals', () => {
  assert.equal(recommendCreepPerSheetMm(0.125), 0.25);  // Couche 150gsm
  assert.equal(recommendCreepPerSheetMm(0.105), 0.21);  // Ford 80gsm
  assert.equal(recommendCreepPerSheetMm(0.085), 0.17);  // Couche 100gsm
  assert.equal(recommendCreepPerSheetMm(0.165), 0.33);  // Art 120gsm
  assert.equal(recommendCreepPerSheetMm(undefined), 0.2);
  assert.equal(recommendCreepPerSheetMm(-0.2), 0);
});

test('calculateSpineThicknessMm resolves paperPresetId & glueType while preserving full backward compatibility', () => {
  // Legacy call signature (backward compatibility)
  const legacy = calculateSpineThicknessMm({
    interiorPageCount: 120,
    paperThicknessMm: 0.1,
    glueAllowanceMm: 0.6,
  });
  assert.equal(legacy.leaves, 60);
  assert.equal(legacy.rawPaperMm, 6);
  assert.equal(legacy.glueMm, 0.6);
  assert.equal(legacy.spineMm, 6.6);
  assert.equal(legacy.caliperMm, 0.1);
  assert.equal(legacy.recommendedCreepMm, 0.2);
  assert.ok(legacy.paperLabelVi.includes('0.100 mm'));

  // Preset lookup: Couche 150gsm (0.125mm) + PUR (+0.5mm) on 200 pages (100 leaves)
  const presetPur = calculateSpineThicknessMm({
    interiorPageCount: 200,
    paperPresetId: 'couche_150',
    glueType: 'pur',
  });
  assert.equal(presetPur.leaves, 100);
  assert.equal(presetPur.caliperMm, 0.125);
  assert.equal(presetPur.rawPaperMm, 12.5);
  assert.equal(presetPur.glueMm, 0.5);
  assert.equal(presetPur.spineMm, 13);
  assert.equal(presetPur.recommendedCreepMm, 0.25);
  assert.equal(presetPur.paperLabelVi, 'Couche 150gsm (0.125 mm)');

  // Preset lookup: Ford 80gsm (0.105mm) + Sewn Glue (+1.2mm) on 320 pages (160 leaves)
  const sewn = calculateSpineThicknessMm({
    interiorPageCount: 320,
    paperPresetId: 'ford_80',
    glueType: 'sewn_glue',
  });
  assert.equal(sewn.leaves, 160);
  assert.equal(sewn.rawPaperMm, 16.8);
  assert.equal(sewn.glueMm, 1.2);
  assert.equal(sewn.spineMm, 18);
  assert.equal(sewn.recommendedCreepMm, 0.21);

  // Zero glue preset ('none') must yield glueMm === 0 (not fallback 0.6)
  const noGlue = calculateSpineThicknessMm({
    interiorPageCount: 100,
    paperPresetId: 'ford_100',
    glueType: 'none',
    glueAllowanceMm: 0.9,
  });
  assert.equal(noGlue.leaves, 50);
  assert.equal(noGlue.rawPaperMm, 6.5);
  assert.equal(noGlue.glueMm, 0);
  assert.equal(noGlue.spineMm, 6.5);

  // Unknown preset IDs fall back to explicit paperThicknessMm & glueAllowanceMm
  const customFallback = calculateSpineThicknessMm({
    interiorPageCount: 100,
    paperThicknessMm: 0.14,
    glueAllowanceMm: 0.75,
    paperPresetId: 'custom',
    glueType: 'custom',
  });
  assert.equal(customFallback.caliperMm, 0.14);
  assert.equal(customFallback.rawPaperMm, 7);
  assert.equal(customFallback.glueMm, 0.75);
  assert.equal(customFallback.spineMm, 7.75);
});

test('exportBookletCoverSpreadPdf supports French Flaps (6 Cyan creases & inward page shift) while preserving 0mm flap behavior', async () => {
  const srcBytes = await makeCoverSourcePdf(4, 148, 210);

  // 1. flapWidthMm = 0 -> 100% identical to classic 4-crease spread
  const noFlap = await exportBookletCoverSpreadPdf({
    sourcePdfBytes: srcBytes,
    frontCoverPageIdx: 0,
    backCoverPageIdx: -1,
    spineMm: 10,
    bleedMm: 3,
    hingeOffsetMm: 6,
    flapWidthMm: 0,
  });
  assert.equal(noFlap.flapWidthMm, 0);
  assert.equal(noFlap.spreadWidthMm, 312); // 148*2 + 10 + 3*2
  assert.equal(noFlap.spreadHeightMm, 216);
  assert.deepEqual(noFlap.creasePositionsMm, [145, 151, 161, 167]);

  // 2. French Flaps: flapWidthMm = 80mm -> 6 creases & shifted cover placements
  const withFlaps = await exportBookletCoverSpreadPdf({
    sourcePdfBytes: srcBytes,
    frontCoverPageIdx: 0,
    backCoverPageIdx: -1,
    spineMm: 10,
    bleedMm: 3,
    hingeOffsetMm: 6,
    flapWidthMm: 80,
    flapTurnInMm: 1.5,
  });

  // Spread width = 148*2 + 10 + 80*2 + 3*2 = 472 mm
  assert.equal(withFlaps.flapWidthMm, 80);
  assert.equal(withFlaps.flapTurnInMm, 1.5);
  assert.equal(withFlaps.spreadWidthMm, 472);
  assert.equal(withFlaps.spreadHeightMm, 216);
  // 6 creases: [3+80=83, 231-6=225, 3+80+148=231, 231+10=241, 241+6=247, 3+80+296+10=389]
  assert.deepEqual(withFlaps.creasePositionsMm, [83, 225, 231, 241, 247, 389]);

  const outDoc = await PDFDocument.load(withFlaps.pdfBytes);
  assert.equal(outDoc.getPageCount(), 1);
  const page = outDoc.getPage(0);
  const { width, height } = page.getSize();
  assert.ok(Math.abs(width / MM_TO_PT - 472) < 0.05);
  assert.ok(Math.abs(height / MM_TO_PT - 216) < 0.05);

  const trimBox = page.getTrimBox();
  assert.ok(Math.abs(trimBox.x / MM_TO_PT - 3) < 0.05);
  assert.ok(Math.abs(trimBox.width / MM_TO_PT - 466) < 0.05); // 148*2 + 10 + 80*2 = 466

  // Verify content stream translates embedded Back Cover to (bleed + flap) = 83mm and Front Cover to (bleed + flap + trimW + spine) = 241mm
  const streamText = decodePageContentStream(outDoc, 0);
  const expectedBackXpt = ((3 + 80) * MM_TO_PT).toFixed(2);
  const expectedFrontXpt = ((3 + 80 + 148 + 10) * MM_TO_PT).toFixed(2);
  assert.ok(
    streamText.includes(expectedBackXpt.slice(0, -1)),
    `Expected Back Cover X translation ~${expectedBackXpt}pt in PDF stream`
  );
  assert.ok(
    streamText.includes(expectedFrontXpt.slice(0, -1)),
    `Expected Front Cover X translation ~${expectedFrontXpt}pt in PDF stream`
  );
});

test('exportBlankCoverTemplatePdf renders French Flap panels (TAI BÌA 4 / TAI BÌA 1), 6 Cyan creases, and preserves Uint8Array return contract', async () => {
  // 1. Standard 0mm flap (backward-compatible Uint8Array + 4 creases)
  const stdBytes = await exportBlankCoverTemplatePdf({
    trimWmm: 148,
    trimHmm: 210,
    spineMm: 12,
    bleedMm: 3,
    hingeOffsetMm: 6,
    flapWidthMm: 0,
  });
  assert.ok(stdBytes instanceof Uint8Array);
  assert.equal(stdBytes.flapWidthMm, 0);
  assert.equal(stdBytes.spreadWidthMm, 314); // 148*2 + 12 + 6
  assert.deepEqual(stdBytes.creasePositionsMm, [145, 151, 163, 169]);

  // 2. French Flaps (75mm) with Helvetica fallback (no fontOptions)
  const flapFallbackBytes = await exportBlankCoverTemplatePdf({
    trimWmm: 148,
    trimHmm: 210,
    spineMm: 12,
    bleedMm: 3,
    hingeOffsetMm: 6,
    flapWidthMm: 75,
    flapTurnInMm: 1.5,
  });
  assert.ok(flapFallbackBytes instanceof Uint8Array);
  assert.equal(flapFallbackBytes.flapWidthMm, 75);
  assert.equal(flapFallbackBytes.flapTurnInMm, 1.5);
  assert.equal(flapFallbackBytes.spreadWidthMm, 464); // 148*2 + 12 + 75*2 + 6
  assert.deepEqual(flapFallbackBytes.creasePositionsMm, [78, 220, 226, 238, 244, 386]);

  const fallbackDoc = await PDFDocument.load(flapFallbackBytes);
  assert.equal(fallbackDoc.getPageCount(), 1);
  const fallbackStream = decodePageContentStream(fallbackDoc, 0);
  assert.ok(
    fallbackStream.includes('TAI BÌA 4') || fallbackStream.includes('TAI BIA 4'),
    'Expected TAI BÌA 4 flap label in template PDF'
  );
  assert.ok(
    fallbackStream.includes('TAI BÌA 1') || fallbackStream.includes('TAI BIA 1'),
    'Expected TAI BÌA 1 flap label in template PDF'
  );
  assert.ok(fallbackStream.includes('Turn-in: -1.5 mm'), 'Expected turn-in compensation note in template PDF');
  assert.ok(fallbackStream.includes('6 Cyan Crease Lines'), 'Expected 6 Cyan Crease Lines summary in template PDF');

  // 3. French Flaps (80mm) with real bundled Vietnamese TrueType font (BeVietnamPro-Bold.ttf)
  const fontLoader = (file) => fs.readFileSync(path.join(ROOT, 'public', 'fonts', file));
  const flapVnBytes = await exportBlankCoverTemplatePdf({
    trimWmm: 148,
    trimHmm: 210,
    spineMm: 12,
    bleedMm: 3,
    hingeOffsetMm: 6,
    flapWidthMm: 80,
    flapTurnInMm: 1.5,
    fontOptions: { fsLoader: fontLoader },
  });
  assert.ok(flapVnBytes instanceof Uint8Array);
  assert.equal(flapVnBytes.flapWidthMm, 80);
  assert.equal(flapVnBytes.spreadWidthMm, 474); // 148*2 + 12 + 80*2 + 6
  const vnDoc = await PDFDocument.load(flapVnBytes);
  assert.equal(vnDoc.getPageCount(), 1);
  const vnTrim = vnDoc.getPage(0).getTrimBox();
  assert.ok(Math.abs(vnTrim.width / MM_TO_PT - 468) < 0.05);
});
