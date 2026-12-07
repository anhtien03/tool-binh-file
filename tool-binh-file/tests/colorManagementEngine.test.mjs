import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  PDFDocument,
  PDFName,
  PDFArray,
  PDFRawStream,
  decodePDFRawStream,
  rgb,
  cmyk,
  pushGraphicsState,
  popGraphicsState,
  setLineWidth,
  moveTo,
  lineTo,
  stroke,
} from 'pdf-lib';

import {
  COLOR_TARGET_MODES,
  analyzePdfColorsAndStrokes,
  transformPdfColorsAndStrokes,
} from '../resources/js/engine/pdfColorEngine.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const filePrepSrc = fs.readFileSync(
  path.join(ROOT, 'resources', 'js', 'components', 'FilePrepStudio.jsx'),
  'utf8'
);
const pdfEditorSrc = fs.readFileSync(
  path.join(ROOT, 'resources', 'js', 'components', 'PdfEditor.jsx'),
  'utf8'
);

async function buildSamplePdf() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  // RGB red rectangle (#ff0000)
  page.drawRectangle({ x: 10, y: 10, width: 80, height: 80, color: rgb(1, 0, 0) });
  // RGB rich black (#050505)
  page.drawRectangle({ x: 100, y: 10, width: 80, height: 80, color: rgb(0.02, 0.02, 0.02) });
  // 4-color CMYK rich black (0.6 0.5 0.5 0.9)
  page.drawRectangle({ x: 190, y: 10, width: 80, height: 80, color: cmyk(0.6, 0.5, 0.5, 0.9) });
  // Hairline stroke (0.1 pt < 0.25 pt)
  page.pushOperators(
    pushGraphicsState(),
    setLineWidth(0.1),
    moveTo(10, 150),
    lineTo(200, 150),
    stroke(),
    popGraphicsState()
  );
  return await doc.save();
}

function getDecodedPageText(doc, pageIdx = 0) {
  const page = doc.getPage(pageIdx);
  const contents = page.node.get(PDFName.of('Contents'));
  const resolved = doc.context.lookup(contents);
  const decodeOne = (stream) => {
    try {
      return new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode());
    } catch {
      return new TextDecoder('latin1').decode(stream.getContents());
    }
  };
  if (resolved instanceof PDFRawStream) {
    return decodeOne(resolved);
  }
  if (resolved instanceof PDFArray) {
    let acc = '';
    for (let i = 0; i < resolved.size(); i++) {
      const item = doc.context.lookup(resolved.get(i));
      if (item instanceof PDFRawStream) acc += '\n' + decodeOne(item);
    }
    return acc;
  }
  return '';
}

test('analyzePdfColorsAndStrokes detects RGB, Rich Black (RGB & CMYK), Hairlines, and Swatches', async () => {
  const bytes = await buildSamplePdf();
  const report = await analyzePdfColorsAndStrokes(bytes, { hairlineMinPt: 0.25 });

  assert.equal(report.pageCount, 1);
  assert.ok(report.rgbOpCount >= 2, 'Must detect RGB operators');
  assert.ok(report.cmykOpCount >= 1, 'Must detect CMYK operators');
  assert.ok(report.richBlackCount >= 2, 'Must detect both RGB & 4-color CMYK Rich Black');
  assert.equal(report.hairlineCount, 1, 'Must detect 0.1pt hairline stroke');
  assert.ok(report.swatches.some((s) => s.hex === '#ff0000' && s.space === 'RGB'));
  assert.ok(report.swatches.some((s) => s.isRichBlack === true));
});

test('transformPdfColorsAndStrokes converts Rich Black -> K100, RGB -> CMYK, remaps swatch, and fixes hairlines', async () => {
  const bytes = await buildSamplePdf();
  const { pdfBytes, stats } = await transformPdfColorsAndStrokes(bytes, {
    richBlackToK100: true,
    colorMode: COLOR_TARGET_MODES.CMYK,
    swatchMap: { '#ff0000': '#0055ff' },
    fixHairlines: true,
    hairlineMinPt: 0.25,
  });

  assert.ok(stats.richBlackConverted >= 2);
  assert.equal(stats.swatchesRemapped, 1);
  assert.equal(stats.hairlinesFixed, 1);

  const outDoc = await PDFDocument.load(pdfBytes);
  const streamText = getDecodedPageText(outDoc, 0);
  assert.ok(streamText.includes('0 0 0 1 k'), 'Rich black must be converted to pure K100');
  assert.ok(streamText.includes('0.25 w'), '0.1pt hairline must be bumped to 0.25 w');
  assert.ok(!streamText.includes('0.1 w'), '0.1 w should no longer remain');

  // Re-analyze output: zero RGB ops, zero Rich Black, zero hairlines!
  const after = await analyzePdfColorsAndStrokes(pdfBytes, { hairlineMinPt: 0.25 });
  assert.equal(after.rgbOpCount, 0);
  assert.equal(after.richBlackCount, 0);
  assert.equal(after.hairlineCount, 0);
});

test('transformPdfColorsAndStrokes supports Grayscale conversion cleanly', async () => {
  const bytes = await buildSamplePdf();
  const { pdfBytes } = await transformPdfColorsAndStrokes(bytes, {
    richBlackToK100: false,
    colorMode: COLOR_TARGET_MODES.GRAYSCALE,
  });

  const after = await analyzePdfColorsAndStrokes(pdfBytes);
  assert.equal(after.rgbOpCount, 0);
  assert.equal(after.cmykOpCount, 0);
  assert.ok(after.grayOpCount >= 3);
});

test('FilePrepStudio.jsx and PdfEditor.jsx wire colorManage tab and controls', () => {
  assert.ok(filePrepSrc.includes("id: 'colorManage'"));
  assert.ok(filePrepSrc.includes('analyzePdfColorsAndStrokes'));
  assert.ok(filePrepSrc.includes('transformPdfColorsAndStrokes'));
  assert.ok(filePrepSrc.includes('data-testid="color-manage-panel"'));
  assert.ok(pdfEditorSrc.includes("id: 'colorManage'"));
  assert.ok(pdfEditorSrc.includes("'colorManage'"));
});
