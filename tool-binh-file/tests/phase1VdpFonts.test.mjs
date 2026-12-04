/**
 * Phase 1 Item 1 — Vietnamese UTF-8 Fonts for VDP & Numbering
 * Verifies:
 *  - Bundled Vietnamese TTF font binaries exist in public/fonts/ and are valid TrueType files
 *  - normalizeVietnamesePdfText() preserves stacked Vietnamese diacritics & normalizes NFD -> NFC
 *  - embedVietnameseFont() registers @pdf-lib/fontkit, subsets TTF, and renders Vietnamese text into valid PDF bytes
 *  - Graceful fallback to HelveticaBold only when font loading fails
 *  - PrepressToolsStudio.jsx removes toAsciiSafe() and wires Vietnamese font selection + @font-face WYSIWYG
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import {
  DEFAULT_PDF_FONT_KEY,
  PDF_FONT_CATALOG,
  buildPdfFontFaceCss,
  clearFontBytesCache,
  embedVietnameseFont,
  loadFontBytes,
  normalizeVietnamesePdfText,
} from '../resources/js/engine/pdfFontRegistry.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const FONTS_DIR = path.join(ROOT, 'public', 'fonts');
const STUDIO_PATH = path.join(ROOT, 'resources', 'js', 'components', 'PrepressToolsStudio.jsx');

const VIETNAMESE_SAMPLE = 'Nguyễn Văn Ấn — Trưởng phòng Chế bản — ĐẶC BIỆT ế ộ ử ặ đ Đ';

const nodeFsLoader = async (fileName) => {
  return fs.readFileSync(path.join(FONTS_DIR, fileName));
};

test('PDF_FONT_CATALOG lists bundled Vietnamese TTFs that exist as valid binaries in public/fonts/', async () => {
  assert.ok(Array.isArray(PDF_FONT_CATALOG) && PDF_FONT_CATALOG.length >= 4);
  const keys = PDF_FONT_CATALOG.map((f) => f.key);
  assert.ok(keys.includes(DEFAULT_PDF_FONT_KEY));
  assert.ok(keys.includes('roboto-regular'));
  assert.ok(keys.includes('roboto-bold'));
  assert.ok(keys.includes('be-vietnam-pro-regular'));
  assert.ok(keys.includes('be-vietnam-pro-bold'));

  for (const entry of PDF_FONT_CATALOG) {
    const filePath = path.join(FONTS_DIR, entry.file);
    assert.ok(fs.existsSync(filePath), `Missing font file: ${filePath}`);
    const bytes = await loadFontBytes(entry.key, { fsLoader: nodeFsLoader });
    assert.ok(bytes instanceof Uint8Array, `${entry.file} should load as Uint8Array`);
    assert.ok(bytes.byteLength > 50_000, `${entry.file} should be a real non-empty TTF (>50KB), got ${bytes.byteLength}`);
  }
});

test('normalizeVietnamesePdfText preserves stacked Vietnamese diacritics and converts NFD to NFC', () => {
  const nfc = normalizeVietnamesePdfText(VIETNAMESE_SAMPLE);
  assert.equal(nfc, VIETNAMESE_SAMPLE.normalize('NFC'));
  assert.ok(nfc.includes('Nguyễn Văn Ấn'));
  assert.ok(nfc.includes('Trưởng phòng Chế bản'));
  assert.ok(nfc.includes('ĐẶC BIỆT ế ộ ử ặ đ Đ'));

  // Decomposed NFD input should normalize to precomposed NFC without stripping any accents
  const nfdInput = VIETNAMESE_SAMPLE.normalize('NFD');
  assert.notEqual(nfdInput, VIETNAMESE_SAMPLE.normalize('NFC'));
  assert.equal(normalizeVietnamesePdfText(nfdInput), VIETNAMESE_SAMPLE.normalize('NFC'));

  // Null/undefined and line breaks handled cleanly
  assert.equal(normalizeVietnamesePdfText(null), '');
  assert.equal(normalizeVietnamesePdfText(undefined), '');
  assert.equal(normalizeVietnamesePdfText('Số\r\n001'), 'Số 001');
});

test('embedVietnameseFont creates valid PDF with full Vietnamese UTF-8 text for every bundled TTF', async () => {
  clearFontBytesCache();

  for (const entry of PDF_FONT_CATALOG) {
    const pdfDoc = await PDFDocument.create();
    const font = await embedVietnameseFont(pdfDoc, entry.key, { fsLoader: nodeFsLoader });
    assert.ok(font, `Expected embedded PDFFont for ${entry.key}`);
    assert.notEqual(font.name, 'Helvetica-Bold', `Should embed real TTF for ${entry.key}, not fallback`);

    const page = pdfDoc.addPage([595.28, 841.89]);
    const text = normalizeVietnamesePdfText(VIETNAMESE_SAMPLE);
    const measuredWidth = font.widthOfTextAtSize(text, 14);
    assert.ok(measuredWidth > 100, `Expected non-zero text width for ${entry.key}, got ${measuredWidth}`);

    page.drawText(text, {
      x: 40,
      y: 780,
      size: 14,
      font,
    });

    const pdfBytes = await pdfDoc.save();
    assert.ok(pdfBytes instanceof Uint8Array && pdfBytes.byteLength > 2000, `Expected valid PDF bytes for ${entry.key}`);
    const header = new TextDecoder('latin1').decode(pdfBytes.slice(0, 5));
    assert.equal(header, '%PDF-');

    // Verify the generated PDF reloads cleanly and contains embedded composite/subset font markers
    const reloaded = await PDFDocument.load(pdfBytes);
    assert.equal(reloaded.getPageCount(), 1);
    const serializedObjects = reloaded.context
      .enumerateIndirectObjects()
      .map(([, obj]) => String(obj))
      .join('\n');
    assert.ok(
      serializedObjects.includes('/Type0') &&
        serializedObjects.includes('/CIDFontType2') &&
        serializedObjects.includes('/ToUnicode'),
      `Expected embedded Unicode /Type0, /CIDFontType2, and /ToUnicode font structures in PDF for ${entry.key}`
    );
  }
});

test('embedVietnameseFont falls back gracefully to HelveticaBold when font loading fails', async () => {
  const pdfDoc = await PDFDocument.create();
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    const fallbackFont = await embedVietnameseFont(pdfDoc, 'roboto-bold', {
      fsLoader: async () => {
        throw new Error('Simulated missing font');
      },
    });
    assert.equal(fallbackFont.name, 'Helvetica-Bold');
  } finally {
    console.warn = origWarn;
  }
});

test('buildPdfFontFaceCss generates @font-face declarations matching bundled /fonts/*.ttf assets', () => {
  const css = buildPdfFontFaceCss();
  for (const entry of PDF_FONT_CATALOG) {
    assert.ok(css.includes(entry.url), `CSS should reference ${entry.url}`);
    assert.ok(css.includes("format('truetype')"));
  }
  assert.ok(css.includes("font-family: 'PrintKitBeVietnamPro'"));
  assert.ok(css.includes("font-family: 'PrintKitRoboto'"));
});

test('PrepressToolsStudio.jsx removes toAsciiSafe and wires Vietnamese font registry', () => {
  const src = fs.readFileSync(STUDIO_PATH, 'utf8');
  assert.ok(!src.includes('toAsciiSafe'), 'toAsciiSafe() must be removed from PrepressToolsStudio.jsx');
  assert.ok(src.includes('embedVietnameseFont'), 'PrepressToolsStudio.jsx must use embedVietnameseFont');
  assert.ok(src.includes('normalizeVietnamesePdfText'), 'PrepressToolsStudio.jsx must use normalizeVietnamesePdfText');
  assert.ok(src.includes('PDF_FONT_CATALOG'), 'PrepressToolsStudio.jsx must render Vietnamese font selector');
  assert.ok(src.includes('buildPdfFontFaceCss'), 'PrepressToolsStudio.jsx must inject @font-face styles for WYSIWYG preview');
});
