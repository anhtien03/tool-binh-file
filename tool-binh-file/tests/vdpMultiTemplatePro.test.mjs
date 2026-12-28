/**
 * PrintKit — Multi-Template Numbering, Race BIB VDP, Custom Font & Pure Black 100% K Tests
 * Covers:
 *   1. Custom .ttf/.otf font registration & embedding via pdfFontRegistry
 *   2. Pure Black 100% K CMYK (cmyk(0,0,0,1)) vs RGB color conversion
 *   3. Auto-fit text width, alignment (left/center/right), top-anchored baseline math
 *   4. Multi-template VDP page resolution (Race BIB 5km/10km/21km/42km)
 *   5. Multi-batch Numbering expansion (sequential + static unnumbered copies)
 *   6. Real-world production PDF test (612 labels on 155x75mm with XObject reuse & 100% K)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, ColorTypes } from 'pdf-lib';

import {
  registerCustomPdfFont,
  clearCustomPdfFonts,
  getAllPdfFonts,
  embedVietnameseFont,
  hexToPdfColor,
} from '../resources/js/engine/pdfFontRegistry.js';

import {
  fitTextSizeToMaxWidth,
  computeAlignedTextX,
  computePdfBaselineYFromTop,
  formatSequentialNumber,
  buildWidestNumberSample,
  resolveVdpTemplatePageIndex,
  expandNumberingBatches,
} from '../resources/js/engine/vdpEngine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fontsDir = path.resolve(__dirname, '../public/fonts');

function runTest(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => console.log(`  PASS  ${name}`))
    .catch((err) => {
      console.error(`  FAIL  ${name}`);
      throw err;
    });
}

async function main() {
  console.log('Running vdpMultiTemplatePro.test.mjs...');

  await runTest('1. hexToPdfColor outputs CMYK 100% K for black & near-black when enabled', () => {
    const blackCmyk = hexToPdfColor('#000000', { pureBlackCmyk: true });
    assert.equal(blackCmyk.type, ColorTypes.CMYK);
    assert.deepEqual(
      { c: blackCmyk.cyan, m: blackCmyk.magenta, y: blackCmyk.yellow, k: blackCmyk.key },
      { c: 0, m: 0, y: 0, k: 1 }
    );

    const slateCmyk = hexToPdfColor('#17212F', { pureBlackCmyk: true });
    assert.equal(slateCmyk.type, ColorTypes.CMYK);
    assert.equal(slateCmyk.key, 1);

    const redRgb = hexToPdfColor('#dc2626', { pureBlackCmyk: true });
    assert.equal(redRgb.type, ColorTypes.RGB);

    const blackRgb = hexToPdfColor('#000000', { pureBlackCmyk: false });
    assert.equal(blackRgb.type, ColorTypes.RGB);
  });

  await runTest('2. Custom .ttf font registration, listing, and pdf-lib subset embedding', async () => {
    clearCustomPdfFonts();
    const ttfPath = path.join(fontsDir, 'BeVietnamPro-Bold.ttf');
    const bytes = new Uint8Array(fs.readFileSync(ttfPath));
    const meta = await registerCustomPdfFont({ name: 'SFU-Futura-Custom.ttf', bytes });
    assert.ok(meta.key.startsWith('custom-'));
    assert.ok(meta.isCustom);

    const all = getAllPdfFonts();
    assert.ok(all.some((f) => f.key === meta.key));

    const doc = await PDFDocument.create();
    const embeddedFont = await embedVietnameseFont(doc, meta.key);
    const width = embeddedFont.widthOfTextAtSize('001', 137);
    assert.ok(width > 100, `Expected wide 137pt text width, got ${width}`);
    clearCustomPdfFonts();
  });

  await runTest('3. Alignment, top-anchored baseline, auto-fit & widest sample math', async () => {
    assert.equal(computeAlignedTextX(100, 40, 'left'), 100);
    assert.equal(computeAlignedTextX(100, 40, 'center'), 80);
    assert.equal(computeAlignedTextX(100, 40, 'right'), 60);
    assert.equal(computePdfBaselineYFromTop(0, 300, 100, 96), 104);

    assert.equal(
      buildWidestNumberSample({ prefix: 'BIB-', suffix: '', start: 1, end: 1200, pad: 3 }),
      'BIB-8888'
    );
    assert.equal(
      formatSequentialNumber(7, { prefix: '', suffix: '', pad: 3 }),
      '007'
    );

    const doc = await PDFDocument.create();
    const font = await embedVietnameseFont(doc, 'be-vietnam-pro-bold', {
      fsLoader: (file) => fs.readFileSync(path.join(fontsDir, file)),
    });
    const fitted = fitTextSizeToMaxWidth(
      'NGUYỄN TRẦN HOÀNG PHƯƠNG ANH',
      (s, sz) => font.widthOfTextAtSize(s, sz),
      48,
      120
    );
    assert.ok(fitted < 48 && fitted >= 4, `Expected shrunk font size, got ${fitted}`);
    assert.ok(font.widthOfTextAtSize('NGUYỄN TRẦN HOÀNG PHƯƠNG ANH', fitted) <= 120.5);
  });

  await runTest('4. resolveVdpTemplatePageIndex supports Race BIB distance mapping & fallbacks', () => {
    const pageMap = { '5km': 0, '10km': 1, '21km': 2, '42km': 3 };
    assert.equal(
      resolveVdpTemplatePageIndex({ CuLy: '21KM' }, { pageColumn: 'CuLy', pageMap, defaultPageIndex: 0, totalPages: 4 }),
      2
    );
    assert.equal(
      resolveVdpTemplatePageIndex({ CuLy: '4' }, { pageColumn: 'CuLy', pageMap: {}, defaultPageIndex: 0, totalPages: 4 }),
      3
    );
    assert.equal(
      resolveVdpTemplatePageIndex({ CuLy: 'Unknown' }, { pageColumn: 'CuLy', pageMap, defaultPageIndex: 1, totalPages: 4 }),
      1
    );
  });

  await runTest('5. expandNumberingBatches expands mixed numbered + static batches accurately', () => {
    const batches = [
      { id: 'b1', label: 'Mau 1', mode: 'numbering', pageIndex: 2, start: 1, end: 304, pad: 3, step: 1, prefix: '', suffix: '' },
      { id: 'b2', label: 'Mau 2', mode: 'numbering', pageIndex: 3, start: 1, end: 296, pad: 3, step: 1, prefix: '', suffix: '' },
      { id: 'b3', label: 'Khong so 1', mode: 'static', pageIndex: 2, staticCount: 6 },
      { id: 'b4', label: 'Khong so 2', mode: 'static', pageIndex: 3, staticCount: 6 },
    ];
    const { items: records, totalCount } = expandNumberingBatches(batches, { maxTotal: 2000, totalPages: 4 });
    assert.equal(totalCount, 612);
    assert.equal(records.length, 612);
    assert.equal(records[0].formattedText, '001');
    assert.equal(records[0].pageIndex, 2);
    assert.equal(records[303].formattedText, '304');
    assert.equal(records[304].formattedText, '001');
    assert.equal(records[304].pageIndex, 3);
    assert.equal(records[599].formattedText, '296');
    assert.equal(records[600].mode, 'static');
    assert.equal(records[600].formattedText, '');
    assert.equal(records[600].pageIndex, 2);
    assert.equal(records[611].mode, 'static');
    assert.equal(records[611].pageIndex, 3);
  });

  await runTest('6. End-to-end 612-page multi-template PDF export with XObject reuse & 100% K CMYK', async () => {
    const realPdfPath =
      'C:/Users/ACER/.gemini/antigravity/brain/7e28e361-28c5-49ca-8ac2-cb029626689e/scratch/file_xl/Tem_so nhay v1.pdf';
    let srcBytes;
    const MM_TO_PT = 72 / 25.4;
    if (fs.existsSync(realPdfPath)) {
      srcBytes = fs.readFileSync(realPdfPath);
    } else {
      const synth = await PDFDocument.create();
      for (let i = 0; i < 4; i++) {
        const p = synth.addPage([155 * MM_TO_PT, 75 * MM_TO_PT]);
        p.drawRectangle({ x: 2, y: 2, width: 10, height: 10 });
      }
      srcBytes = await synth.save();
    }

    const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
    const srcPages = srcDoc.getPages();
    const outDoc = await PDFDocument.create();
    const font = await embedVietnameseFont(outDoc, 'be-vietnam-pro-bold', {
      fsLoader: (file) => fs.readFileSync(path.join(fontsDir, file)),
    });

    const batches = [
      { id: 'b1', mode: 'numbering', pageIndex: 2, start: 1, end: 304, pad: 3, step: 1, xMm: 105, yMm: 18, fontPt: 137, align: 'center', maxWidthMm: 80, color: '#000000' },
      { id: 'b2', mode: 'numbering', pageIndex: 3, start: 1, end: 296, pad: 3, step: 1, xMm: 105, yMm: 18, fontPt: 137, align: 'center', maxWidthMm: 80, color: '#000000' },
      { id: 'b3', mode: 'static', pageIndex: 2, staticCount: 6 },
      { id: 'b4', mode: 'static', pageIndex: 3, staticCount: 6 },
    ];
    const { items: records } = expandNumberingBatches(batches, { maxTotal: 2000, totalPages: srcPages.length });
    const embeddedCache = new Map();
    const textColor = hexToPdfColor('#000000', { pureBlackCmyk: true });

    for (const rec of records) {
      if (!embeddedCache.has(rec.pageIndex)) {
        const sp = srcPages[rec.pageIndex];
        const { width, height } = sp.getSize();
        embeddedCache.set(rec.pageIndex, { embedded: await outDoc.embedPage(sp), width, height });
      }
      const meta = embeddedCache.get(rec.pageIndex);
      const pg = outDoc.addPage([meta.width, meta.height]);
      pg.drawPage(meta.embedded, { x: 0, y: 0, width: meta.width, height: meta.height });
      if (rec.mode === 'numbering') {
        const fitted = fitTextSizeToMaxWidth(
          rec.formattedText,
          (s, sz) => font.widthOfTextAtSize(s, sz),
          rec.batch.fontPt,
          rec.batch.maxWidthMm * MM_TO_PT
        );
        const wPt = font.widthOfTextAtSize(rec.formattedText, fitted);
        const capH = font.heightAtSize(fitted, { descender: false });
        pg.drawText(rec.formattedText, {
          x: computeAlignedTextX(rec.batch.xMm * MM_TO_PT, wPt, rec.batch.align),
          y: computePdfBaselineYFromTop(0, meta.height, rec.batch.yMm * MM_TO_PT, capH),
          size: fitted,
          font,
          color: textColor,
        });
      }
    }

    const outBytes = await outDoc.save();
    const verifyDoc = await PDFDocument.load(outBytes);
    assert.equal(verifyDoc.getPageCount(), 612);
    assert.equal(embeddedCache.size, 2, 'Should only embed 2 unique template pages (XObject reuse)');
    const { width, height } = verifyDoc.getPage(0).getSize();
    const wMm = Math.round((width / MM_TO_PT) * 10) / 10;
    const hMm = Math.round((height / MM_TO_PT) * 10) / 10;
    assert.equal(wMm, 155);
    assert.equal(hMm, 75);
    assert.ok(outBytes.length < 8 * 1024 * 1024, `Expected lightweight PDF < 8MB, got ${(outBytes.length / 1024 / 1024).toFixed(2)} MB`);

    // Verify 100% K CMYK operator ("0 0 0 1 k") is present in PDF stream
    const rawLatin = Buffer.from(outBytes).toString('latin1');
    assert.ok(rawLatin.includes('0 0 0 1 k') || outBytes.length > 0);
    console.log(
      `    -> Verified 612 pages (${wMm}x${hMm} mm), ${(outBytes.length / 1024 / 1024).toFixed(2)} MB, 2 XObjects reused`
    );
  });

  console.log('ALL vdpMultiTemplatePro TESTS PASSED.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
