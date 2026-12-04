/**
 * UX-3 Part A — PDF Snake Power Utilities Engine Unit Tests
 *
 * Verifies all exports of `resources/js/engine/pdfSnakeUtilities.js`:
 *  1. ANCHOR_LOCATIONS (9-point frozen map)
 *  2. parsePageExpression
 *  3. parseShuffleExpression
 *  4. applyHeaderFooterSlug (Vietnamese UTF-8 TTF + variable tokens + alternateOddEven)
 *  5. splitPdfByChunkSize (5-page split by chunk 2 + valid store-mode ZIP)
 *  6. insertPagesInterval (periodic interleaving + single insertion)
 *  7. overlayPdfVector (vector XObject overlay + anchor + opacity + pagesExpr)
 *  8. flipPdfPages (horizontal & vertical vector CTM mirror `-1 0 0 1 w 0 cm` / `1 0 0 -1 0 h cm`)
 *  9. applyShuffleToPdf (`2* 1-2, ^3` + `>` + `<` reorder/duplicate/rotate)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { PDFDocument, PDFName, PDFRawStream, PDFArray, rgb } from 'pdf-lib';
import {
  ANCHOR_LOCATIONS,
  parsePageExpression,
  parseShuffleExpression,
  applyHeaderFooterSlug,
  splitPdfByChunkSize,
  insertPagesInterval,
  overlayPdfVector,
  flipPdfPages,
  applyShuffleToPdf,
} from '../resources/js/engine/pdfSnakeUtilities.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const FONTS_DIR = path.join(ROOT, 'public', 'fonts');

const nodeFsLoader = async (fileName) => {
  return fs.readFileSync(path.join(FONTS_DIR, fileName));
};

/**
 * Helper: build a real N-page PDF with distinct page widths so page order/identity
 * can be verified unambiguously after splitting, inserting, flipping, or shuffling.
 */
async function createDistinctPagesPdf(pageSpecs) {
  const doc = await PDFDocument.create();
  for (const spec of pageSpecs) {
    const page = doc.addPage([spec.w, spec.h]);
    page.drawRectangle({
      x: 10,
      y: 10,
      width: Math.max(10, spec.w - 20),
      height: Math.max(10, spec.h - 20),
      borderColor: rgb(0.1, 0.2, 0.8),
      borderWidth: 1,
    });
  }
  return await doc.save();
}

/**
 * Helper: extract decoded content stream text from a pdf-lib page.
 */
function extractPageContentStreamText(doc, pageIndex) {
  const page = doc.getPage(pageIndex);
  const contents = page.node.get(PDFName.of('Contents'));
  if (!contents) return '';

  const collectStream = (refOrObj) => {
    const obj = doc.context.lookup(refOrObj);
    if (obj instanceof PDFRawStream) {
      const raw = obj.getContents();
      const filter = obj.dict.get(PDFName.of('Filter'));
      if (filter && String(filter).includes('FlateDecode')) {
        return zlib.inflateSync(Buffer.from(raw)).toString('latin1');
      }
      return Buffer.from(raw).toString('latin1');
    }
    if (obj instanceof PDFArray) {
      let combined = '';
      for (let i = 0; i < obj.size(); i++) {
        combined += '\n' + collectStream(obj.get(i));
      }
      return combined;
    }
    return '';
  };

  return collectStream(contents);
}

test('ANCHOR_LOCATIONS exposes all 9 frozen anchor keys', () => {
  assert.equal(Object.isFrozen(ANCHOR_LOCATIONS), true);
  assert.deepEqual(ANCHOR_LOCATIONS, {
    TOP_LEFT: 'topLeft',
    TOP_CENTER: 'topCenter',
    TOP_RIGHT: 'topRight',
    MID_LEFT: 'midLeft',
    CENTER: 'center',
    MID_RIGHT: 'midRight',
    BOTTOM_LEFT: 'bottomLeft',
    BOTTOM_CENTER: 'bottomCenter',
    BOTTOM_RIGHT: 'bottomRight',
  });
});

test('parsePageExpression handles all PDF Snake page expressions cleanly', () => {
  assert.deepEqual(parsePageExpression('all', 5), [0, 1, 2, 3, 4]);
  assert.deepEqual(parsePageExpression('odd', 5), [0, 2, 4]);
  assert.deepEqual(parsePageExpression('even', 5), [1, 3]);
  assert.deepEqual(parsePageExpression('1-5', 10), [0, 1, 2, 3, 4]);
  assert.deepEqual(parsePageExpression('3, 10, 15', 20), [2, 9, 14]);
  assert.deepEqual(parsePageExpression('10-15 even', 20), [9, 11, 13]);
  assert.deepEqual(parsePageExpression('10-15 odd', 20), [10, 12, 14]);
  assert.deepEqual(parsePageExpression('1-', 5), [0, 1, 2, 3, 4]);
  assert.deepEqual(parsePageExpression('10- odd', 15), [10, 12, 14]);
  // Clamping, deduplication, and sorting
  assert.deepEqual(parsePageExpression('5, 2, 2, 99, 1-3', 6), [0, 1, 2, 4]);
  assert.deepEqual(parsePageExpression('10-', 5), []);
  assert.deepEqual(parsePageExpression('all', 0), []);
});

test('parseShuffleExpression handles ranges, multipliers, and rotation prefixes', () => {
  assert.deepEqual(parseShuffleExpression('1-3, >4, ^5', 5), [
    { pageIndex: 0, rotateDeg: 0 },
    { pageIndex: 1, rotateDeg: 0 },
    { pageIndex: 2, rotateDeg: 0 },
    { pageIndex: 3, rotateDeg: 90 },
    { pageIndex: 4, rotateDeg: 180 },
  ]);

  assert.deepEqual(parseShuffleExpression('2* 1-2, ^3', 3), [
    { pageIndex: 0, rotateDeg: 0 },
    { pageIndex: 1, rotateDeg: 0 },
    { pageIndex: 0, rotateDeg: 0 },
    { pageIndex: 1, rotateDeg: 0 },
    { pageIndex: 2, rotateDeg: 180 },
  ]);

  assert.deepEqual(parseShuffleExpression('3* all', 2), [
    { pageIndex: 0, rotateDeg: 0 },
    { pageIndex: 1, rotateDeg: 0 },
    { pageIndex: 0, rotateDeg: 0 },
    { pageIndex: 1, rotateDeg: 0 },
    { pageIndex: 0, rotateDeg: 0 },
    { pageIndex: 1, rotateDeg: 0 },
  ]);

  assert.deepEqual(parseShuffleExpression('<2, 3-1', 3), [
    { pageIndex: 1, rotateDeg: -90 },
    { pageIndex: 2, rotateDeg: 0 },
    { pageIndex: 1, rotateDeg: 0 },
    { pageIndex: 0, rotateDeg: 0 },
  ]);
});

test('applyHeaderFooterSlug stamps Vietnamese UTF-8 text with template variables and alternateOddEven', async () => {
  const baseBytes = await createDistinctPagesPdf([
    { w: 595, h: 842 },
    { w: 595, h: 842 },
    { w: 595, h: 842 },
  ]);

  const stampedBytes = await applyHeaderFooterSlug(baseBytes, {
    template:
      'Chế bản [file-name] — Trang [page-number]/[page-count] (Tờ [sheet-number]/[sheet-count]) — [timestamp]',
    fontKey: 'roboto-regular',
    fontSizePt: 9,
    location: ANCHOR_LOCATIONS.TOP_LEFT,
    rotateDeg: 0,
    marginMm: 6,
    pagesExpr: 'all',
    alternateOddEven: true,
    fileName: 'Đơn-hàng-ĐẶC-BIỆT.pdf',
    sheetCount: 3,
    fontOptions: { fsLoader: nodeFsLoader },
  });

  assert.ok(stampedBytes instanceof Uint8Array);
  assert.ok(stampedBytes.byteLength > baseBytes.byteLength);

  const loaded = await PDFDocument.load(stampedBytes);
  assert.equal(loaded.getPageCount(), 3);

  // Verify every targeted page received text drawing operators (BT ... Tj/TJ ... ET)
  for (let i = 0; i < 3; i++) {
    const stream = extractPageContentStreamText(loaded, i);
    assert.ok(stream.includes('BT') && stream.includes('ET'), `Page ${i + 1} should contain stamped text operators`);
  }

  // Verify odd/even horizontal flip placed page 2 text near right edge vs page 1 near left edge
  const streamP1 = extractPageContentStreamText(loaded, 0);
  const streamP2 = extractPageContentStreamText(loaded, 1);
  const tmMatch1 = streamP1.match(/1 0 0 1 ([\d.]+) ([\d.]+) Tm/);
  const tmMatch2 = streamP2.match(/1 0 0 1 ([\d.]+) ([\d.]+) Tm/);
  assert.ok(tmMatch1 && tmMatch2, 'Expected text matrix Tm on pages 1 and 2');
  const x1 = parseFloat(tmMatch1[1]);
  const x2 = parseFloat(tmMatch2[1]);
  assert.ok(x1 < 50, `Page 1 topLeft x should be near left margin, got ${x1}`);
  assert.ok(x2 > x1 + 50, `Page 2 flipped to topRight should have larger x (${x2}) than page 1 (${x1})`);
});

test('splitPdfByChunkSize splits a 5-page PDF into chunks of 2 and builds a valid store-mode ZIP', async () => {
  const srcBytes = await createDistinctPagesPdf([
    { w: 200, h: 300 },
    { w: 210, h: 300 },
    { w: 220, h: 300 },
    { w: 230, h: 300 },
    { w: 240, h: 300 },
  ]);

  const result = await splitPdfByChunkSize(srcBytes, {
    chunkSize: 2,
    baseName: 'TemNhan.pdf',
  });

  assert.equal(result.totalPages, 5);
  assert.equal(result.chunkSize, 2);
  assert.equal(result.parts.length, 3);
  assert.deepEqual(
    result.parts.map((p) => ({
      startPage: p.startPage,
      endPage: p.endPage,
      pageCount: p.pageCount,
    })),
    [
      { startPage: 1, endPage: 2, pageCount: 2 },
      { startPage: 3, endPage: 4, pageCount: 2 },
      { startPage: 5, endPage: 5, pageCount: 1 },
    ]
  );

  // Verify each part is a valid PDF with exact page count and original page widths
  const expectedWidths = [[200, 210], [220, 230], [240]];
  for (let i = 0; i < result.parts.length; i++) {
    const partDoc = await PDFDocument.load(result.parts[i].bytes);
    assert.equal(partDoc.getPageCount(), expectedWidths[i].length);
    for (let j = 0; j < expectedWidths[i].length; j++) {
      assert.equal(partDoc.getPage(j).getSize().width, expectedWidths[i][j]);
    }
  }

  // Verify ZIP binary structure (Local File Header + EOCD with 3 entries)
  assert.ok(result.zipBytes instanceof Uint8Array);
  const view = new DataView(
    result.zipBytes.buffer,
    result.zipBytes.byteOffset,
    result.zipBytes.byteLength
  );
  assert.equal(view.getUint32(0, true), 0x04034b50, 'ZIP should start with PK local file header');
  const eocdOffset = result.zipBytes.byteLength - 22;
  assert.equal(view.getUint32(eocdOffset, true), 0x06054b50, 'ZIP should end with EOCD record');
  assert.equal(view.getUint16(eocdOffset + 10, true), 3, 'ZIP EOCD should report 3 entries');

  // Single-part split should return zipBytes === null
  const single = await splitPdfByChunkSize(srcBytes, { chunkSize: 10, baseName: 'AllInOne' });
  assert.equal(single.parts.length, 1);
  assert.equal(single.zipBytes, null);
});

test('insertPagesInterval interleaves back-side PDF after every front page and supports single insertion', async () => {
  const frontBytes = await createDistinctPagesPdf([
    { w: 300, h: 400 },
    { w: 310, h: 400 },
    { w: 320, h: 400 },
  ]);
  const backBytes = await createDistinctPagesPdf([{ w: 500, h: 400 }]);

  // Interleave back page after every front page: insertBeforePage: 2, repeatEveryPages: 1
  const interleaved = await insertPagesInterval(frontBytes, backBytes, {
    insertPagesExpr: 'all',
    insertBeforePage: 2,
    repeatEveryPages: 1,
  });

  assert.equal(interleaved.totalPages, 6);
  assert.equal(interleaved.insertedCount, 3);
  const docInterleaved = await PDFDocument.load(interleaved.pdfBytes);
  const widths = Array.from({ length: docInterleaved.getPageCount() }, (_, i) =>
    docInterleaved.getPage(i).getSize().width
  );
  assert.deepEqual(widths, [300, 500, 310, 500, 320, 500]);

  // Single insertion before page 1 (repeatEveryPages: 0)
  const prepended = await insertPagesInterval(frontBytes, backBytes, {
    insertPagesExpr: '1',
    insertBeforePage: 1,
    repeatEveryPages: 0,
  });
  assert.equal(prepended.totalPages, 4);
  assert.equal(prepended.insertedCount, 1);
  const docPrepended = await PDFDocument.load(prepended.pdfBytes);
  const prependedWidths = Array.from({ length: docPrepended.getPageCount() }, (_, i) =>
    docPrepended.getPage(i).getSize().width
  );
  assert.deepEqual(prependedWidths, [500, 300, 310, 320]);
});

test('overlayPdfVector embeds vector XObject overlay onto targeted pages with anchor and opacity', async () => {
  const baseBytes = await createDistinctPagesPdf([
    { w: 595, h: 842 },
    { w: 595, h: 842 },
    { w: 595, h: 842 },
  ]);
  const overlayBytes = await createDistinctPagesPdf([{ w: 120, h: 60 }]);

  const outBytes = await overlayPdfVector(baseBytes, overlayBytes, {
    pagesExpr: 'odd',
    repeat: true,
    opacity: 0.5,
    location: ANCHOR_LOCATIONS.BOTTOM_RIGHT,
    paddingXmm: 10,
    paddingYmm: 10,
  });

  assert.ok(outBytes instanceof Uint8Array);
  const outDoc = await PDFDocument.load(outBytes);
  assert.equal(outDoc.getPageCount(), 3);

  // Odd pages (index 0 and 2) should invoke an XObject (`Do`), even page (index 1) should not
  const stream0 = extractPageContentStreamText(outDoc, 0);
  const stream1 = extractPageContentStreamText(outDoc, 1);
  const stream2 = extractPageContentStreamText(outDoc, 2);

  assert.ok(stream0.includes(' Do'), 'Page 1 (odd) should draw embedded vector overlay XObject');
  assert.ok(!stream1.includes(' Do'), 'Page 2 (even) should NOT be overlaid when pagesExpr="odd"');
  assert.ok(stream2.includes(' Do'), 'Page 3 (odd) should draw embedded vector overlay XObject');
});

test('flipPdfPages mirrors targeted pages with exact vector CTM matrix (horizontal and vertical)', async () => {
  const srcBytes = await createDistinctPagesPdf([
    { w: 400, h: 600 },
    { w: 400, h: 600 },
  ]);

  // Horizontal flip on even pages (page 2 only)
  const hFlippedBytes = await flipPdfPages(srcBytes, {
    pagesExpr: 'even',
    axis: 'horizontal',
  });
  const hDoc = await PDFDocument.load(hFlippedBytes);
  assert.equal(hDoc.getPageCount(), 2);

  const hStream1 = extractPageContentStreamText(hDoc, 0);
  const hStream2 = extractPageContentStreamText(hDoc, 1);
  assert.ok(!hStream1.includes('-1 0 0 1 400 0 cm'), 'Page 1 (odd) should stay unflipped');
  assert.ok(
    hStream2.includes('-1 0 0 1 400 0 cm'),
    `Page 2 (even) should contain horizontal mirror CTM "-1 0 0 1 400 0 cm", got:\n${hStream2}`
  );
  assert.ok(hStream2.includes(' Do'), 'Flipped page should draw embedded vector XObject');

  // Vertical flip on all pages
  const vFlippedBytes = await flipPdfPages(srcBytes, {
    pagesExpr: 'all',
    axis: 'vertical',
  });
  const vDoc = await PDFDocument.load(vFlippedBytes);
  const vStream1 = extractPageContentStreamText(vDoc, 0);
  assert.ok(
    vStream1.includes('1 0 0 -1 0 600 cm'),
    `Page 1 should contain vertical mirror CTM "1 0 0 -1 0 600 cm", got:\n${vStream1}`
  );
});

test('applyShuffleToPdf executes "2* 1-2, ^3" and rotation prefixes (> and <) cleanly', async () => {
  const srcBytes = await createDistinctPagesPdf([
    { w: 200, h: 300 },
    { w: 250, h: 300 },
    { w: 300, h: 300 },
  ]);

  const shuffled = await applyShuffleToPdf(srcBytes, '2* 1-2, ^3');
  assert.equal(shuffled.pageCount, 5);
  assert.equal(shuffled.plan.length, 5);

  const outDoc = await PDFDocument.load(shuffled.pdfBytes);
  assert.equal(outDoc.getPageCount(), 5);

  const widths = Array.from({ length: 5 }, (_, i) => outDoc.getPage(i).getSize().width);
  const rotations = Array.from({ length: 5 }, (_, i) => outDoc.getPage(i).getRotation().angle);

  assert.deepEqual(widths, [200, 250, 200, 250, 300]);
  assert.deepEqual(rotations, [0, 0, 0, 0, 180]);

  // Also verify > (+90° CW) and < (-90° CCW -> 270°)
  const rotated = await applyShuffleToPdf(srcBytes, '>1, <2');
  assert.equal(rotated.pageCount, 2);
  const rotDoc = await PDFDocument.load(rotated.pdfBytes);
  assert.equal(rotDoc.getPage(0).getRotation().angle, 90);
  assert.equal(rotDoc.getPage(1).getRotation().angle, 270);
});
