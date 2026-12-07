import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { PDFDocument, PDFRawStream, PDFArray } from 'pdf-lib';

import {
  exportBookletJobTicketPdf,
  humanizeBookletStyleVi,
  humanizeTwoUpModeVi,
  normalizeJobTicketSheets,
  toAsciiFallback,
  BOOKLET_JOB_TICKET_A4_MM,
  MM_TO_PT,
} from '../resources/js/engine/bookletJobTicketExporter.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const FONTS_DIR = path.join(ROOT, 'public', 'fonts');

function createLocalFontOptions() {
  return {
    fsLoader: async (fileName) => fs.readFileSync(path.join(FONTS_DIR, fileName)),
  };
}

/**
 * Extract decoded raw PDF content stream text across all pages of a loaded PDFDocument
 * to verify non-empty vector/text operators and rendered metadata tokens.
 */
function extractPageStreams(pdfDoc) {
  return pdfDoc.getPages().map((page) => {
    const contents = page.node.Contents();
    assert.ok(contents, 'Expected page to have a Contents entry');

    const streams = [];
    if (contents instanceof PDFArray) {
      for (let i = 0; i < contents.size(); i++) {
        const ref = contents.get(i);
        const looked = pdfDoc.context.lookup(ref);
        if (looked instanceof PDFRawStream) streams.push(looked);
      }
    } else {
      const looked = pdfDoc.context.lookup(contents);
      if (looked instanceof PDFRawStream) streams.push(looked);
    }

    let combined = '';
    for (const st of streams) {
      const bytes = st.getContents();
      try {
        combined += zlib.inflateSync(Buffer.from(bytes)).toString('latin1');
      } catch {
        combined += Buffer.from(bytes).toString('latin1');
      }
    }
    return combined;
  });
}

function decodePdfHexAndLiteralStrings(streamText) {
  // Decode <HEX> strings emitted by pdf-lib StandardFont drawText calls
  const hexDecoded = streamText.replace(/<([0-9A-Fa-f]+)>/g, (_, hex) => {
    let out = '';
    for (let i = 0; i < hex.length; i += 2) {
      const code = parseInt(hex.slice(i, i + 2), 16);
      if (code >= 32 && code <= 126) out += String.fromCharCode(code);
    }
    return out;
  });
  return hexDecoded;
}

test('Single-page Job Ticket PDF renders A4 portrait with default contract and safe offline ASCII fallback', async () => {
  const pdfBytes = await exportBookletJobTicketPdf();
  assert.ok(pdfBytes instanceof Uint8Array, 'Must return Uint8Array');
  assert.ok(pdfBytes.byteLength > 2500, `Expected substantial PDF output, got ${pdfBytes.byteLength} bytes`);

  const doc = await PDFDocument.load(pdfBytes);
  assert.equal(doc.getPageCount(), 1, 'Default 4-sheet 16-page ticket must fit cleanly on 1 A4 page');

  const page = doc.getPage(0);
  const { width, height } = page.getSize();
  assert.ok(
    Math.abs(width - BOOKLET_JOB_TICKET_A4_MM.widthMm * MM_TO_PT) < 0.5,
    `Expected A4 width 210mm, got ${width / MM_TO_PT}mm`
  );
  assert.ok(
    Math.abs(height - BOOKLET_JOB_TICKET_A4_MM.heightMm * MM_TO_PT) < 0.5,
    `Expected A4 height 297mm, got ${height / MM_TO_PT}mm`
  );

  const [rawStream] = extractPageStreams(doc);
  assert.ok(rawStream.length > 1000, 'Page 1 content stream must be non-empty');

  const readable = decodePdfHexAndLiteralStrings(rawStream);
  // Check brand emerald color #087F5B -> rgb(8/255, 127/255, 91/255) ≈ 0.031 0.498 0.357 rg
  assert.match(rawStream, /0\.031\d*\s+0\.498\d*\s+0\.356\d*\s+rg/, 'Must draw brand #087F5B emerald header');
  // Check key sections in rendered page text
  assert.ok(readable.includes('PHIEU LENH BINH SACH'), 'Must render main Vietnamese factory header');
  assert.ok(readable.includes('booklet.pdf'), 'Must render source file name');
  assert.ok(readable.includes('Short-Edge'), 'Must highlight Duplex Short-Edge instruction');
  assert.ok(readable.includes('PREPRESS') && readable.includes('PRESS') && readable.includes('BINDERY'), 'Must render all 3 sign-off boxes');
  assert.ok(readable.includes('To 1') && readable.includes('To 4'), 'Must render synthesized sheets 1..4');
});

test('Multi-page auto-pagination cleanly paginates 40 physical sheets onto Page 2+ with valid A4 pages', async () => {
  const sheets40 = Array.from({ length: 40 }, (_, i) => {
    const sig = Math.floor(i / 4) + 1;
    const kInSig = i % 4;
    const base = (sig - 1) * 16;
    return {
      sheetNumber: i + 1,
      signatureIndex: sig,
      frontPages: [base + 16 - 2 * kInSig, base + 2 * kInSig + 1],
      backPages: [base + 2 * kInSig + 2, base + 16 - 2 * kInSig - 1],
    };
  });

  const pdfBytes = await exportBookletJobTicketPdf({
    jobTitle: 'Catalog Nội Thất 160 Trang — Khâu Chỉ 10 Tép',
    sourceFileName: 'catalog-160p.pdf',
    bookletStyle: 'perfectBound',
    totalPages: 160,
    paddedPages: 160,
    pagesPerSignature: 16,
    signatureCount: 10,
    sheetCount: 40,
    spineMm: 10.6,
    sheets: sheets40,
  });

  const doc = await PDFDocument.load(pdfBytes);
  const pageCount = doc.getPageCount();
  assert.ok(pageCount >= 2, `Expected 40 sheets to auto-paginate onto >= 2 pages, got ${pageCount}`);

  const streams = extractPageStreams(doc);
  for (let p = 0; p < pageCount; p++) {
    const { width, height } = doc.getPage(p).getSize();
    assert.ok(Math.abs(width - 210 * MM_TO_PT) < 0.5);
    assert.ok(Math.abs(height - 297 * MM_TO_PT) < 0.5);
    assert.ok(streams[p].length > 500, `Page ${p + 1} must have non-empty drawing content`);
  }

  const page1Text = decodePdfHexAndLiteralStrings(streams[0]);
  const lastPageText = decodePdfHexAndLiteralStrings(streams[pageCount - 1]);

  assert.ok(page1Text.includes('To 1'), 'Page 1 must start at Sheet 1');
  assert.ok(page1Text.includes(`Trang 1 / ${pageCount}`), 'Page 1 must display accurate total page count');
  assert.ok(lastPageText.includes('To 40'), 'Final page must render up through Sheet 40');
  assert.ok(lastPageText.includes('Tep 10'), 'Final page must show Signature 10');
  assert.ok(
    lastPageText.includes('PREPRESS') && lastPageText.includes('BINDERY'),
    'Final page must include QA sign-off boxes without colliding with table rows'
  );
});

test('French Flap + 2-Up Mode + Spine Milling + Long-Edge Duplex metadata and diagram vectors render accurately', async () => {
  // Also test Front/Back side objects format (as produced by computeImpositionPlan / computeExtendedBookletPlan)
  const rawSideSheets = [];
  for (let s = 1; s <= 6; s++) {
    rawSideSheets.push({
      physicalSheet: s,
      signatureIndex: Math.ceil(s / 3),
      side: 'Front',
      placements: [{ pageIndex: 23 }, { pageIndex: 0 }, { pageIndex: 23 }, { pageIndex: 0 }],
      collationMarkMm: s % 3 === 1 ? { xMm: 165, yMm: 20, signatureIndex: Math.ceil(s / 3) } : null,
    });
    rawSideSheets.push({
      physicalSheet: s,
      signatureIndex: Math.ceil(s / 3),
      side: 'Back',
      placements: [{ pageIndex: 1 }, { pageIndex: 22 }, { pageIndex: 1 }, { pageIndex: 22 }],
    });
  }

  const pdfBytes = await exportBookletJobTicketPdf({
    jobTitle: 'Sách Nghệ Thuật Bìa Tay Gấp 2-Up',
    sourceFileName: 'artbook-flap-2up.pdf',
    trimWmm: 148,
    trimHmm: 210,
    sheetWmm: 330,
    sheetHmm: 480,
    sheetLabel: '330 × 480 mm (SRA3+)',
    bookletStyle: 'perfectBound',
    bookletBinding: 'left',
    totalPages: 46,
    paddedPages: 48,
    pagesPerSignature: 24,
    signatureCount: 2,
    sheetCount: 6,
    paperLabelVi: 'Ford Kem 100gsm (0.13 mm)',
    spineMm: 6.8,
    flapWidthMm: 80,
    bleedMm: 3,
    creepPerSheetMm: 0.15,
    creepDirection: 'outward',
    spineMillingMm: 2.5,
    twoUpBookletMode: 'repeat_2up',
    duplexFlipTitleVi: 'Lật cạnh dài (Long-Edge)',
    notesVi: 'Cán mờ bìa ngoài, phay gáy 2.5mm dùng keo PUR chống bung trang.',
    sheets: rawSideSheets,
  });

  const doc = await PDFDocument.load(pdfBytes);
  assert.equal(doc.getPageCount(), 1, '6 physical sheets (12 sides) must group into 6 rows on 1 page');

  const [rawStream] = extractPageStreams(doc);
  const readable = decodePdfHexAndLiteralStrings(rawStream);

  // Flat cover trim width = 148*2 + 6.8 + 80*2 = 462.8 mm
  assert.ok(readable.includes('Tay gap 80x2 mm'), 'Must render French Flap 80x2 mm metadata');
  assert.ok(readable.includes('462.8x210 mm'), 'Must calculate and display total flat cover spread width including flaps');
  assert.ok(readable.includes('2-UP') || readable.includes('2-Up'), 'Must highlight 2-Up mode in badge, spec grid, and diagram');
  assert.ok(readable.includes('Phay gay keo 2.5 mm') && readable.includes('-2.5mm'), 'Must render spineMillingMm in spec grid and spine diagram');
  assert.ok(readable.includes('Creep 0.15 mm/to (ra ngoai)'), 'Must render creep value and outward direction');
  assert.ok(readable.includes('Long-Edge'), 'Must highlight Long-Edge duplex instruction');
  assert.ok(readable.includes('+2 trang trang'), 'Must show +2 padded blank pages');
  assert.ok(readable.includes('keo PUR'), 'Must render factory notesVi strip');
});

test('Embeds real bundled Vietnamese TTF fonts cleanly via fontOptions.fsLoader and humanizes all 6 booklet styles', async () => {
  for (const style of ['saddleStitch', 'perfectBound', 'wireO', 'brochure', 'zine8', 'nupBook']) {
    const label = humanizeBookletStyleVi(style);
    assert.ok(label.length > 5 && label !== style, `Expected Vietnamese label for ${style}, got ${label}`);
  }
  assert.match(humanizeTwoUpModeVi('cut_stack_2up'), /Cut & Stack/);
  assert.equal(humanizeTwoUpModeVi('off'), '');
  assert.equal(toAsciiFallback('Đóng gáy × 330 — Tép 1'), 'Dong gay x 330 - Tep 1');

  const normalized = normalizeJobTicketSheets([], {
    sheetCount: 2,
    totalPages: 7,
    paddedPages: 8,
    bookletStyle: 'saddleStitch',
  });
  assert.equal(normalized.length, 2);
  assert.match(normalized[0].frontLabel, /Trống/); // Page 8 is padded blank when totalPages=7

  const pdfBytes = await exportBookletJobTicketPdf({
    jobTitle: 'Phiếu Lệnh Tiếng Việt Đầy Đủ Dấu (UTF-8)',
    sourceFileName: 'sach-tieng-viet.pdf',
    bookletStyle: 'wireO',
    bookletBinding: 'top',
    fontKey: 'be-vietnam-pro-bold',
    fontOptions: createLocalFontOptions(),
  });

  const doc = await PDFDocument.load(pdfBytes);
  assert.equal(doc.getPageCount(), 1);
  const [stream] = extractPageStreams(doc);
  assert.ok(stream.length > 1000, 'Embedded Vietnamese TTF PDF stream must be valid and non-empty');

  // Guard: ensure exporter source never uses legacy #146C53
  const exporterSrc = fs.readFileSync(
    path.join(ROOT, 'resources', 'js', 'engine', 'bookletJobTicketExporter.js'),
    'utf8'
  );
  assert.ok(!exporterSrc.toUpperCase().includes('146C53'), 'Must never contain legacy #146C53');
});

test('Handles 80 raw Front/Back plan.sheets sides (40 physical sheets), 180-deg rotated N-Up slots, and Zine Simplex', async () => {
  const rawSides80 = [];
  for (let s = 1; s <= 40; s++) {
    const sig = Math.ceil(s / 4);
    rawSides80.push({
      physicalSheet: s,
      signatureIndex: sig,
      side: 'Front',
      placements: [
        { pageIndex: s * 4 - 1, rotate: 180 },
        { pageIndex: s * 4 - 4, rotate: 0 },
      ],
    });
    rawSides80.push({
      physicalSheet: s,
      signatureIndex: sig,
      side: 'Back',
      placements: [
        { pageIndex: s * 4 - 3, rotate: 0 },
        { pageIndex: s * 4 - 2, rotate: 0 },
      ],
    });
  }

  const pdfBytes = await exportBookletJobTicketPdf({
    jobTitle: 'Tuyển Tập Sách Khổ Lớn Ghép 2-Up Cắt Chồng — Kiểm Định Chuỗi Tên Rất Dài Không Tràn Khung',
    sourceFileName: 'very-long-production-booklet-filename-160-pages-offset-print-ready-v2.pdf',
    bookletStyle: 'nupBook',
    twoUpBookletMode: 'cut_stack_2up',
    totalPages: 160,
    paddedPages: 160,
    pagesPerSignature: 16,
    signatureCount: 10,
    sheetCount: 40,
    sheets: rawSides80,
  });

  const doc = await PDFDocument.load(pdfBytes);
  assert.equal(doc.getPageCount(), 2, '80 Front/Back sides must group into 40 physical sheet rows across 2 A4 pages');

  const zineBytes = await exportBookletJobTicketPdf({
    bookletStyle: 'zine8',
    totalPages: 8,
    paddedPages: 8,
    sheetCount: 1,
    duplexFlipTitleVi: 'In 1 mặt (Simplex) — Không cần đảo mặt',
    sheets: [
      {
        physicalSheet: 1,
        side: 'Simplex',
        placements: Array.from({ length: 8 }, (_, idx) => ({ pageIndex: idx, rotate: idx < 4 ? 180 : 0 })),
      },
    ],
  });
  const zineDoc = await PDFDocument.load(zineBytes);
  assert.equal(zineDoc.getPageCount(), 1);
  const [zineStream] = extractPageStreams(zineDoc);
  assert.ok(decodePdfHexAndLiteralStrings(zineStream).includes('Simplex'));
});

