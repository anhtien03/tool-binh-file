/**
 * Vietnamese Quick-Print Ticket, NCR Multi-Part Invoice Book, Slip Sheet & Chunked RIP Export Tests
 * (`PrepressToolsStudio.jsx`)
 *
 * Verifies:
 *  1. Dual ticket numbering (`numSecondEnabled`, stub + body coordinates & font size) + WYSIWYG & PDF export
 *  2. Dashed perforation line (`numPerfEnabled`, `vertical | horizontal`, `dashArray: [3, 2]`, `0.5 pt`)
 *  3. Multi-part carbonless repeat (`numRepeatParts`, `vdpRepeatParts`, NCR pre-collated Cut & Stack alignment)
 *  4. Batch book slip sheet (`numSheetsPerBook`, `numOrderCode`, Vietnamese amber `TỜ MẸC BÌA` / `CUỐN 01..N`)
 *  5. Chunked RIP export (`exportChunkSizePages = 0 | 200 | 500` -> `_Phan_01.pdf`, `_Phan_02.pdf`, ...)
 *  6. Strict brand hygiene: zero legacy `#146C53` tokens; unified `#087F5B`
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { PDFDocument, degrees, cmyk, pushGraphicsState, popGraphicsState, concatTransformationMatrix, rgb } from 'pdf-lib';
import { MM_TO_PT } from '../resources/js/engine/impositionEngine.js';
import { encodeQrMatrix, QR_QUIET_ZONE_MODULES, parseTabularData, expandNumberingBatches } from '../resources/js/engine/vdpEngine.js';
import {
  DEFAULT_PDF_FONT_KEY,
  embedVietnameseFont,
  normalizeVietnamesePdfText,
} from '../resources/js/engine/pdfFontRegistry.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const FONTS_DIR = path.join(ROOT, 'public', 'fonts');
const STUDIO_PATH = path.join(ROOT, 'resources', 'js', 'components', 'PrepressToolsStudio.jsx');

const studioSrc = fs.readFileSync(STUDIO_PATH, 'utf8');

const nodeFsLoader = async (fileName) => {
  return fs.readFileSync(path.join(FONTS_DIR, fileName));
};

function decodeAllPdfStreams(pdfDoc) {
  const chunks = [];
  for (const [, obj] of pdfDoc.context.enumerateIndirectObjects()) {
    if (obj && obj.contents instanceof Uint8Array) {
      try {
        chunks.push(zlib.inflateSync(obj.contents).toString('latin1'));
      } catch {
        chunks.push(Buffer.from(obj.contents).toString('latin1'));
      }
    }
  }
  return chunks.join('\n');
}

import {planRanges, templatePage, stackGrid} from '../resources/js/engine/vdpRanges.js';

function loadStudioPureHelpers() {
  const startTag = '// @pure-vdp-ncr-helpers-start';
  const endTag = '// @pure-vdp-ncr-helpers-end';
  const startIdx = studioSrc.indexOf(startTag);
  const endIdx = studioSrc.indexOf(endTag);
  assert.ok(startIdx !== -1 && endIdx > startIdx, 'PrepressToolsStudio.jsx must contain @pure-vdp-ncr-helpers block');

  const helperCode = studioSrc.slice(startIdx + startTag.length, endIdx);
  const factory = new Function(
    'deps',
    `
    const { PDFDocument, rgb, cmyk, pushGraphicsState, popGraphicsState, concatTransformationMatrix, MM_TO_PT, normalizeVietnamesePdfText, stackGrid } = deps;
    ${helperCode}
    return {
      expandRecordsForMultiPart,
      computeMultiPartCutStackSheetCount,
      drawCutAndStack,
      createTemplateLoader,
      drawTicketPerforationOnPdfPage,
      drawBookSlipSheetOnPdfDoc,
      createRipWriter,
    };
    `
  );
  return factory({ PDFDocument, rgb, cmyk, pushGraphicsState, popGraphicsState, concatTransformationMatrix, MM_TO_PT, normalizeVietnamesePdfText, stackGrid });
}

test('Numbering keeps all batches above 10,000 and never silently truncates a limited export', () => {
  const batches = [{ start: 1, end: 6000 }, { start: 6001, end: 12000 }, { mode: 'static', staticCount: 3 }];
  const { items } = expandNumberingBatches(batches);
  assert.equal(items.length, 12003);
  assert.equal(items[11999].value, 12000);
  assert.equal(items.at(-1).mode, 'static');
  assert.throws(() => expandNumberingBatches(batches, { maxTotal: 10000 }), RangeError);
  assert.throws(() => expandNumberingBatches([{ start: 5, end: 1 }]), RangeError);
});

test('Cut & Stack recovers every serial on the correct artwork after collating 50 sheets', async () => {
  const {drawCutAndStack, expandRecordsForMultiPart, createTemplateLoader} = loadStudioPureHelpers();
  const source = await PDFDocument.create();
  const outDoc = await PDFDocument.create();
  for (const id of ['A','B']) source.addPage([155*MM_TO_PT,75*MM_TO_PT]).drawText(id);
  const {rows} = planRanges([{page:0,from:'001',to:'304'},{page:1,from:'001',to:'296'}],2);
  const load = createTemplateLoader(outDoc,source.getPages());
  const stacks = Array.from({length:12},()=>[]);
  let count = 0;
  await drawCutAndStack({
    outDoc, repeatParts:1, sheet:{width:330,height:480}, gutterMm:2,
    entries:expandRecordsForMultiPart(rows,1),
    getTemplate:row=>load(row[templatePage]),
    drawOverlay:(_,entry)=>stacks[count++ % 12].push(entry.item),
  });
  assert.equal(outDoc.getPageCount(),50);
  assert.deepEqual(stacks.flat(),rows);
  assert.equal(stacks[6][3].STT,'304');
  assert.equal(stacks[6][4].STT,'001');
});

test('Cut & Stack preserves template sizes, row order and NCR sets across size changes', async () => {
  const { drawCutAndStack, expandRecordsForMultiPart, createTemplateLoader } = loadStudioPureHelpers();
  const source = await PDFDocument.create();
  const outDoc = await PDFDocument.create();
  for (const [w, h] of [[105, 50], [65, 90], [350, 460]]) {
    const page = source.addPage([w * MM_TO_PT, h * MM_TO_PT]);
    page.drawText('Test');
  }
  source.getPage(1).setRotation(degrees(90));
  const getTemplate = createTemplateLoader(outDoc, source.getPages());
  const rows = [...Array(17).fill(0), 1, 0];
  const order = [];
  const params = {
    outDoc, repeatParts: 2, sheet: { width: 330, height: 480 }, gutterMm: 2,
    entries: expandRecordsForMultiPart(rows, 2),
    getTemplate,
    drawOverlay(page, entry, width, height, localX, localY, {x,y,w,h}) {
      assert.equal(width, (entry.item === 0 ? 105 : 90) * MM_TO_PT);
      assert.equal(height, (entry.item === 0 ? 50 : 65) * MM_TO_PT);
      assert.equal(w*h, width*height);
      assert.ok(x >= 8 * MM_TO_PT && y >= 8 * MM_TO_PT);
      assert.ok(x + w <= page.getWidth() - 8 * MM_TO_PT);
      assert.ok(y + h <= page.getHeight() - 8 * MM_TO_PT);
      order.push(entry.logicalIndex);
    },
  };
  await drawCutAndStack(params);
  assert.equal(outDoc.getPageCount(), 6);
  assert.deepEqual(order.slice(0, 9), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(order.slice(-4), [17, 17, 18, 18]);
  assert.deepEqual(order.sort((a, b) => a - b), params.entries.map(entry => entry.logicalIndex));
  const reloaded = await PDFDocument.load(await outDoc.save());
  assert.equal(reloaded.getPageCount(), 6);
  await assert.rejects(drawCutAndStack({
    ...params, entries: expandRecordsForMultiPart([0, 2], 2),
  }), /Trang 3 .*vượt vùng in/);
  assert.equal(outDoc.getPageCount(), 6);
});

test('PrepressToolsStudio.jsx has zero legacy #146C53 tokens and uses unified #087F5B', () => {
  assert.doesNotMatch(
    studioSrc,
    /#146c53/i,
    'PrepressToolsStudio.jsx must not contain any legacy #146C53 hex token'
  );
  assert.ok(
    studioSrc.includes('#087F5B'),
    'PrepressToolsStudio.jsx must use unified #087F5B emerald brand color'
  );
});

test('PrepressToolsStudio.jsx wires dual ticket numbering (numSecondEnabled) and perforation line (numPerfEnabled) on both Preview and PDF export', () => {
  // Exact state declarations & defaults
  assert.ok(
    studioSrc.includes('const [numSecondEnabled, setNumSecondEnabled] = useState(false)'),
    'numSecondEnabled must default to false'
  );
  assert.ok(
    studioSrc.includes('const [numSecondXmm, setNumSecondXmm] = useState(55)'),
    'numSecondXmm must default to 55'
  );
  assert.ok(
    studioSrc.includes('const [numSecondYmm, setNumSecondYmm] = useState(12)'),
    'numSecondYmm must default to 12'
  );
  assert.ok(
    studioSrc.includes('const [numSecondFontPt, setNumSecondFontPt] = useState(12)'),
    'numSecondFontPt must default to 12'
  );
  assert.ok(
    studioSrc.includes('const [numPerfEnabled, setNumPerfEnabled] = useState(false)'),
    'numPerfEnabled must default to false'
  );
  assert.ok(
    studioSrc.includes("const [numPerfAxis, setNumPerfAxis] = useState('vertical')"),
    "numPerfAxis must default to 'vertical'"
  );
  assert.ok(
    studioSrc.includes('const [numPerfPosMm, setNumPerfPosMm] = useState(42)'),
    'numPerfPosMm must default to 42'
  );

  // Required Vietnamese UI labels
  assert.ok(
    studioSrc.includes('In kèm số thứ 2 (Cuống vé / Liên lưu)'),
    'Must render Vietnamese label for 2nd ticket number'
  );
  assert.ok(
    studioSrc.includes('Kẻ đường cấn răng cưa (Perforation nét đứt)'),
    'Must render Vietnamese label for dashed perforation line'
  );

  // Live WYSIWYG Preview overlays
  assert.ok(
    studioSrc.includes('data-testid="numbering-second-preview"'),
    'Live preview must render 2nd number overlay when numSecondEnabled is true'
  );
  assert.ok(
    studioSrc.includes('data-testid="numbering-perforation-preview"'),
    'Live preview must render dashed perforation overlay when numPerfEnabled is true'
  );

  // PDF export vector dashed line parameters
  assert.match(
    studioSrc,
    /dashArray:\s*\[\s*3\s*,\s*2\s*\]/,
    'Perforation PDF export must draw dashed stroke with dashArray: [3, 2]'
  );
  assert.match(
    studioSrc,
    /thickness:\s*0\.5\b/,
    'Perforation PDF export must use 0.5 pt stroke thickness'
  );
});

test('PrepressToolsStudio.jsx wires multi-part NCR repeat, Tờ Mẹc Bìa slip sheet, and chunked RIP export UI', () => {
  assert.ok(
    studioSrc.includes('const [numRepeatParts, setNumRepeatParts] = useState(1)'),
    'numRepeatParts must default to 1'
  );
  assert.ok(
    studioSrc.includes('const [vdpRepeatParts, setVdpRepeatParts] = useState(1)'),
    'vdpRepeatParts must default to 1'
  );
  assert.ok(
    studioSrc.includes('const [numSheetsPerBook, setNumSheetsPerBook] = useState(0)'),
    'numSheetsPerBook must default to 0 (off)'
  );
  assert.ok(
    studioSrc.includes("const [numOrderCode, setNumOrderCode] = useState('')"),
    'numOrderCode must default to empty string'
  );
  assert.ok(
    studioSrc.includes('const [exportChunkSizePages, setExportChunkSizePages] = useState(0)'),
    'exportChunkSizePages must default to 0'
  );

  // Quick pills & Vietnamese workshop labels
  assert.ok(studioSrc.includes('{parts} liên'), 'Must render quick multi-part pills (1..5 liên)');
  assert.ok(studioSrc.includes('50 tờ/cuốn'), 'Must render 50 tờ/cuốn quick pill');
  assert.ok(studioSrc.includes('100 tờ/cuốn'), 'Must render 100 tờ/cuốn quick pill');
  assert.ok(studioSrc.includes('L2809 - Phiếu Thu 2 Liên'), 'Must include workshop order code placeholder');
  assert.ok(studioSrc.includes('TỜ MẸC BÌA'), 'Must draw Vietnamese TỜ MẸC BÌA slip sheet header');

  // Chunked RIP options
  assert.ok(studioSrc.includes('Xuất 1 file gộp'), 'Must offer Xuất 1 file gộp option');
  assert.ok(studioSrc.includes('Tách 200 tờ/file'), 'Must offer Tách 200 tờ/file option');
  assert.ok(studioSrc.includes('Tách 500 tờ/file'), 'Must offer Tách 500 tờ/file option');
  assert.ok(studioSrc.includes('_Phan_'), 'Chunked RIP export must suffix part files with _Phan_XX.pdf');
});

test('expandRecordsForMultiPart + Cut & Stack keeps consecutive NCR sets (00001, 00001...) and sheet color alignment across stacks', () => {
  const { expandRecordsForMultiPart, computeMultiPartCutStackSheetCount } = loadStudioPureHelpers();

  // 5 logical numbers x 3 liên (White / Pink / Yellow) imposed 2-up (perSheet = 2)
  const logicalNumbers = [1, 2, 3, 4, 5];
  const repeatParts = 3;
  const perSheet = 2;

  const expanded = expandRecordsForMultiPart(logicalNumbers, repeatParts);
  assert.equal(expanded.length, 15);
  assert.deepEqual(
    expanded.slice(0, 6).map((e) => e.item),
    [1, 1, 1, 2, 2, 2],
    'Each number must repeat consecutively repeatParts times before Cut & Stack'
  );

  const numSheets = computeMultiPartCutStackSheetCount(logicalNumbers.length, perSheet, repeatParts);
  // ceil(5 / 2) = 3 sets per stack * 3 liên = 9 press sheets (divisible by 3!)
  assert.equal(numSheets, 9);
  assert.equal(numSheets % repeatParts, 0, 'Sheet count must be a multiple of repeatParts so NCR paper colors stay synced');

  // Simulate cutting & stacking: Stack 0 (slot 0) and Stack 1 (slot 1)
  const stack0 = [];
  const stack1 = [];
  for (let s = 0; s < numSheets; s++) {
    const expectedPartIndex = s % repeatParts;
    const idx0 = 0 * numSheets + s;
    const idx1 = 1 * numSheets + s;
    if (idx0 < expanded.length) {
      assert.equal(expanded[idx0].partIndex, expectedPartIndex, `Sheet ${s} slot 0 must match NCR tray color ${expectedPartIndex}`);
      stack0.push(expanded[idx0].item);
    }
    if (idx1 < expanded.length) {
      assert.equal(expanded[idx1].partIndex, expectedPartIndex, `Sheet ${s} slot 1 must match NCR tray color ${expectedPartIndex}`);
      stack1.push(expanded[idx1].item);
    }
  }

  assert.deepEqual(stack0, [1, 1, 1, 2, 2, 2, 3, 3, 3], 'Stack 0 must yield complete 3-part sets 1..3 ready to pad');
  assert.deepEqual(stack1, [4, 4, 4, 5, 5, 5], 'Stack 1 must yield complete 3-part sets 4..5 without splitting set 3');
});

test('drawTicketPerforationOnPdfPage emits 0.5pt dashed [3, 2] vector line for vertical and horizontal ticket stubs', async () => {
  const { drawTicketPerforationOnPdfPage } = loadStudioPureHelpers();
  const doc = await PDFDocument.create();
  const page = doc.addPage([200 * MM_TO_PT, 90 * MM_TO_PT]);

  drawTicketPerforationOnPdfPage(page, {
    originX: 0,
    originY: 0,
    itemWpt: 200 * MM_TO_PT,
    itemHpt: 90 * MM_TO_PT,
    axis: 'vertical',
    posMm: 42,
  });
  drawTicketPerforationOnPdfPage(page, {
    originX: 0,
    originY: 0,
    itemWpt: 200 * MM_TO_PT,
    itemHpt: 90 * MM_TO_PT,
    axis: 'horizontal',
    posMm: 25,
  });

  const saved = await doc.save();
  const reloaded = await PDFDocument.load(saved);
  const streamOps = decodeAllPdfStreams(reloaded);
  assert.match(streamOps, /\[\s*3\s+2\s*\]\s*0\s+d/, 'PDF content stream must contain [3 2] 0 d dash pattern operator');
  assert.match(streamOps, /\b0\.5\s+w\b/, 'PDF content stream must contain 0.5 w line width operator');
});

test('drawBookSlipSheetOnPdfDoc inserts amber Vietnamese Tờ Mẹc Bìa before every numSheetsPerBook batch', async () => {
  const { drawBookSlipSheetOnPdfDoc } = loadStudioPureHelpers();
  const doc = await PDFDocument.create();
  const font = await embedVietnameseFont(doc, DEFAULT_PDF_FONT_KEY, { fsLoader: nodeFsLoader });

  const totalSheets = 120;
  const sheetsPerBook = 50;
  const totalBooks = Math.ceil(totalSheets / sheetsPerBook); // 3 books
  const pageWpt = 330 * MM_TO_PT;
  const pageHpt = 480 * MM_TO_PT;

  for (let s = 0; s < totalSheets; s++) {
    if (s % sheetsPerBook === 0) {
      const bookIndex = Math.floor(s / sheetsPerBook) + 1;
      const sheetStart = s + 1;
      const sheetEnd = Math.min(totalSheets, s + sheetsPerBook);
      drawBookSlipSheetOnPdfDoc(doc, font, {
        pageWpt,
        pageHpt,
        bookIndex,
        totalBooks,
        sheetStart,
        sheetEnd,
        totalSheets,
        rangeStartText: `No. ${String(sheetStart).padStart(5, '0')}`,
        rangeEndText: `No. ${String(sheetEnd).padStart(5, '0')}`,
        repeatParts: 2,
        perSheet: 4,
        orderCode: 'L2809 - Phiếu Thu 2 Liên',
      });
    }
    doc.addPage([pageWpt, pageHpt]);
  }

  // 120 press sheets + 3 inserted Tờ Mẹc Bìa pages (before sheet 1, 51, 101) = 123 pages
  assert.equal(doc.getPageCount(), 123);

  const pdfBytes = await doc.save();
  const reloaded = await PDFDocument.load(pdfBytes);
  assert.equal(reloaded.getPageCount(), 123);

  const streamOps = decodeAllPdfStreams(reloaded);
  // Amber header fill color rgb(0.96, 0.62, 0.04) + embedded Vietnamese font text operators
  assert.match(streamOps, /0\.96\s+0\.62\s+0\.04\s+rg/, 'Slip sheet must draw high-visibility amber header rectangle');
  assert.match(streamOps, /\/BeVietnamPro-Bold-[0-9]+\s+[0-9.]+\s+Tf/, 'Slip sheet must render Vietnamese UTF-8 text with embedded TTF');
});

test('createRipWriter keeps 1 file when under threshold and splits into _Phan_01..N.pdf when exceeding exportChunkSizePages', async () => {
  const { createRipWriter } = loadStudioPureHelpers();
  async function render(limit, progress) {
    const writer = await createRipWriter(limit, async () => ({}), progress);
    for (let i = 0; i < 450; i++) {
      const {outDoc} = await writer.nextPage();
      const p = outDoc.addPage([200, 100]);
      p.drawRectangle({ x: 10, y: 10, width: 20, height: 20, color: rgb(0.1, 0.4, 0.3) });
    }
    return writer.finish('SoNhay_VeXe.pdf');
  }
  const singleResult = await render(0);
  assert.equal(singleResult.length, 1);
  assert.equal(singleResult[0].fileName, 'SoNhay_VeXe.pdf');
  const loadedSingle = await PDFDocument.load(singleResult[0].bytes);
  assert.equal(loadedSingle.getPageCount(), 450);

  // 2. Chunked at 200 sheets/file -> 3 valid part PDFs (200 + 200 + 50)
  const progressEvents = [];
  const chunkedResult = await render(200, ev => progressEvents.push(ev));

  assert.equal(chunkedResult.length, 3);
  assert.equal(progressEvents.length, 3);

  assert.equal(chunkedResult[0].fileName, 'SoNhay_VeXe_Phan_01.pdf');
  assert.equal(chunkedResult[0].startPage, 1);
  assert.equal(chunkedResult[0].endPage, 200);

  assert.equal(chunkedResult[1].fileName, 'SoNhay_VeXe_Phan_02.pdf');
  assert.equal(chunkedResult[1].startPage, 201);
  assert.equal(chunkedResult[1].endPage, 400);

  assert.equal(chunkedResult[2].fileName, 'SoNhay_VeXe_Phan_03.pdf');
  assert.equal(chunkedResult[2].startPage, 401);
  assert.equal(chunkedResult[2].endPage, 450);

  const p1 = await PDFDocument.load(chunkedResult[0].bytes);
  const p2 = await PDFDocument.load(chunkedResult[1].bytes);
  const p3 = await PDFDocument.load(chunkedResult[2].bytes);
  assert.equal(p1.getPageCount(), 200);
  assert.equal(p2.getPageCount(), 200);
  assert.equal(p3.getPageCount(), 50);
});

test('5,000 BIBs retain global Cut & Stack order across 200-page PDF boundaries', async () => {
  const {createRipWriter, createTemplateLoader, drawCutAndStack, expandRecordsForMultiPart} = loadStudioPureHelpers();
  const source = await PDFDocument.create();
  source.addPage([140 * MM_TO_PT, 200 * MM_TO_PT]).drawText('BIB');
  let peak = 0;
  const writer = await createRipWriter(200, async doc => ({
    font: await doc.embedFont('Helvetica'),
    load: createTemplateLoader(doc, source.getPages()),
  }));
  const {items} = expandNumberingBatches([{start:1,end:5000,pad:4}]);
  await drawCutAndStack({
    writer, repeatParts:1, sheet:{width:330,height:480}, gutterMm:2,
    entries:expandRecordsForMultiPart(items,1),
    getTemplate: rec=>writer.context.load(rec.pageIndex),
    drawOverlay(page,entry,w,h,x,y) {
      peak = Math.max(peak, writer.doc.getPageCount());
      page.drawText(entry.item.formattedText,{font:writer.context.font,x,y});
    },
  });
  const parts=await writer.finish('BIB.pdf');
  assert.equal(peak,200);
  assert.deepEqual(parts.map(p=>p.endPage-p.startPage+1),[200,200,200,200,200,200,50]);
  const stacks=[[],[],[],[]];
  for (const part of parts) {
    const doc=await PDFDocument.load(part.bytes);
    for(const page of doc.getPages()) {
      const stream=page.node.Contents().lookup(0);
      const ops=zlib.inflateSync(stream.contents).toString('latin1');
      assert.equal((ops.match(/ Do\b/g)||[]).length,4);
      const codes=[...ops.matchAll(/<([A-Fa-f0-9]+)> Tj/g)];
      assert.equal(codes.length,4);
      codes.forEach(([,hex],i)=>stacks[i].push(Buffer.from(hex,'hex').toString()));
    }
  }
  assert.deepEqual(stacks.flat(),Array.from({length:5000},(_,i)=>String(i+1).padStart(4,'0')));
});

test('VDP keeps untrusted headers as plain data fields',()=>{
 const {rows}=parseTabularData('__proto__,constructor,name\nA,B,C');
 assert.equal(Object.getPrototypeOf(rows[0]),Object.prototype);
 assert.equal(rows[0].__proto__,'A');
 assert.equal(rows[0].constructor,'B');
});

test('QR PDF run merging preserves every dark module and the quiet zone',()=>{
  const source=studioSrc.slice(studioSrc.indexOf('  const drawQrOnPdfPage ='),studioSrc.indexOf('  // Export VDP PDF'));
  const draw=new Function('encodeQrMatrix','QR_QUIET_ZONE_MODULES','MM_TO_PT','rgb','hexToPdfColor','pureBlackCmyk',source+';return drawQrOnPdfPage')(encodeQrMatrix,QR_QUIET_ZONE_MODULES,MM_TO_PT,rgb,()=>null,true);
  for(const value of ['BIB-0001','5000 · Nguyễn Văn An · 42 km']){
    const matrix=encodeQrMatrix(value);
    const q=QR_QUIET_ZONE_MODULES, size=matrix.length+2*q;
    const rectangles=[];
    draw({drawRectangle:r=>rectangles.push(r)},value,0,size,size/MM_TO_PT,'#000000');
    const actual=matrix.map(row=>row.map(()=>0));
    rectangles.shift();
    for(const {x,y,width} of rectangles){
      const row=Math.round(size-y-1)-q;
      for(let i=0;i<Math.round(width);i++)actual[row][Math.round(x)-q+i]++;
    }
    assert.deepEqual(actual,matrix);
    assert.ok(rectangles.length < matrix.flat().filter(Boolean).length);
  }
});

test('100 VDP cards rotate together, four centered sheets, marks and proof preserve stack order',async()=>{
  const {drawCutAndStack,expandRecordsForMultiPart}=loadStudioPureHelpers();
  const entries=expandRecordsForMultiPart(Array.from({length:100},(_,i)=>i+1),1);
  async function run(proof,marks=true) {
    const outDoc=await PDFDocument.create(), slots=[];
    await drawCutAndStack({
      outDoc, proof, marks, entries, repeatParts:1, sheet:{width:330,height:480},gutterMm:2,
      getTemplate:async()=>({width:90*MM_TO_PT,height:55*MM_TO_PT}),
      drawOverlay(page,entry,width,height,x,y,box) {
        assert.equal(x,0);
        assert.equal(y,0);
        slots.push([entry.item,...Object.values(box).map(v=>Number((v/MM_TO_PT).toFixed(3)))]);
      }
    });
    const pages=outDoc.getPages();
    for(const page of pages){
      const ops=zlib.inflateSync(page.node.Contents().lookup(0).getContents()).toString('latin1');
      assert.equal((ops.match(/^S$/gm)||[]).length,marks?40:0);
      assert.equal((ops.match(/^0 -1 1 0 /gm)||[]).length,25);
    }
    assert.equal(pages.length,proof?1:4);
    return slots;
  }
  const actual=await run(null);
  assert.deepEqual(actual[0],[1,23.5,379,55,90]);
  assert.deepEqual(actual[24],[97,251.5,11,55,90]);
  const proof={index:3};
  assert.deepEqual(await run(proof,false),actual.slice(75));
  assert.deepEqual(proof,{index:3,cols:5,rows:5,angle:90,total:4,printed:25});
  for(let i=0;i<100;i++) assert.equal(actual[i%4*25+Math.floor(i/4)][0],i+1);
});
