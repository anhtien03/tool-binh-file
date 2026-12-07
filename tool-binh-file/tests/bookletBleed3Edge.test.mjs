import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';

import {
  BOOKLET_BLEED_MODES,
  computeBookletPageBleedBox,
  applyBooklet3EdgeBleedPdf,
} from '../resources/js/engine/bookletImpositionExtension.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const pdfEditorSrc = fs.readFileSync(
  path.join(ROOT, 'resources', 'js', 'components', 'PdfEditor.jsx'),
  'utf8'
);

test('computeBookletPageBleedBox enforces 0mm bleed on spine edge and extends 3 outer edges', () => {
  const oddRightHand = computeBookletPageBleedBox({
    trimWmm: 148,
    trimHmm: 210,
    bleedMm: 2,
    spineSide: 'left',
    bleedMode: BOOKLET_BLEED_MODES.AUTO_EXTEND_3EDGE,
    spineMarginMm: 4,
  });
  assert.equal(oddRightHand.leftMm, 0);
  assert.equal(oddRightHand.rightMm, 2);
  assert.equal(oddRightHand.topMm, 2);
  assert.equal(oddRightHand.bottomMm, 2);
  assert.equal(oddRightHand.bleedWidthMm, 150);
  assert.equal(oddRightHand.bleedHeightMm, 214);
  assert.equal(oddRightHand.autoExtendOuter3Edges, true);

  const noneBox = computeBookletPageBleedBox({
    trimWmm: 148,
    trimHmm: 210,
    bleedMm: 3,
    spineSide: 'right',
    bleedMode: BOOKLET_BLEED_MODES.NONE,
  });
  assert.equal(noneBox.leftMm, 0);
  assert.equal(noneBox.rightMm, 0);
  assert.equal(noneBox.topMm, 0);
  assert.equal(noneBox.bottomMm, 0);
});

test('applyBooklet3EdgeBleedPdf extends 3 outer edges by bleedMm while keeping spine at 0mm', async () => {
  const doc = await PDFDocument.create();
  const p1 = doc.addPage([200, 300]);
  p1.drawRectangle({ x: 0, y: 0, width: 200, height: 300, color: rgb(0.1, 0.5, 0.3) });
  const p2 = doc.addPage([200, 300]);
  p2.drawRectangle({ x: 0, y: 0, width: 200, height: 300, color: rgb(0.2, 0.3, 0.7) });
  const srcBytes = await doc.save();

  const outBytes = await applyBooklet3EdgeBleedPdf(srcBytes, { bleedMm: 2, binding: 'left' });
  const outDoc = await PDFDocument.load(outBytes);
  assert.equal(outDoc.getPageCount(), 2);

  const bleedPt = (2 * 72) / 25.4;
  const op1 = outDoc.getPage(0); // Odd page -> spine on left (0), right/top/bottom extended
  assert.ok(Math.abs(op1.getWidth() - (200 + bleedPt)) < 0.05);
  assert.ok(Math.abs(op1.getHeight() - (300 + 2 * bleedPt)) < 0.05);
  assert.ok(Math.abs(op1.getTrimBox().x - 0) < 0.05);

  const op2 = outDoc.getPage(1); // Even page -> spine on right (0), left/top/bottom extended
  assert.ok(Math.abs(op2.getWidth() - (200 + bleedPt)) < 0.05);
  assert.ok(Math.abs(op2.getHeight() - (300 + 2 * bleedPt)) < 0.05);
  assert.ok(Math.abs(op2.getTrimBox().x - bleedPt) < 0.05);
});

test('PdfEditor.jsx wires Trimto-style Lề & Bù gáy card, eye toggle, and 3-edge auto bleed', () => {
  assert.ok(pdfEditorSrc.includes('data-testid="booklet-bleed-spine-card"'));
  assert.ok(pdfEditorSrc.includes('data-testid="booklet-bleed-eye-toggle"'));
  assert.ok(pdfEditorSrc.includes('Lề xén bleed'));
  assert.ok(pdfEditorSrc.includes('Lề gáy'));
  assert.ok(pdfEditorSrc.includes('Tự tràn 3 mép'));
  assert.ok(pdfEditorSrc.includes('applyBooklet3EdgeBleedPdf('));
});
