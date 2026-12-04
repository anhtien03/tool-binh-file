import fontkit from '@pdf-lib/fontkit';
import { StandardFonts } from 'pdf-lib';

/**
 * Bundled Vietnamese-capable TrueType fonts served from /public/fonts/.
 * All fonts cover full Latin Extended Additional (Vietnamese stacked diacritics + đ/Đ).
 */
export const DEFAULT_PDF_FONT_KEY = 'be-vietnam-pro-bold';

export const PDF_FONT_CATALOG = [
  {
    key: 'be-vietnam-pro-bold',
    label: 'Be Vietnam Pro — Đậm (Bold)',
    family: 'Be Vietnam Pro',
    cssFamily: "'PrintKitBeVietnamPro', 'Be Vietnam Pro', sans-serif",
    weight: 700,
    style: 'normal',
    file: 'BeVietnamPro-Bold.ttf',
    url: '/fonts/BeVietnamPro-Bold.ttf',
  },
  {
    key: 'be-vietnam-pro-regular',
    label: 'Be Vietnam Pro — Thường (Regular)',
    family: 'Be Vietnam Pro',
    cssFamily: "'PrintKitBeVietnamPro', 'Be Vietnam Pro', sans-serif",
    weight: 400,
    style: 'normal',
    file: 'BeVietnamPro-Regular.ttf',
    url: '/fonts/BeVietnamPro-Regular.ttf',
  },
  {
    key: 'roboto-bold',
    label: 'Roboto — Đậm (Bold)',
    family: 'Roboto',
    cssFamily: "'PrintKitRoboto', 'Roboto', sans-serif",
    weight: 700,
    style: 'normal',
    file: 'Roboto-Bold.ttf',
    url: '/fonts/Roboto-Bold.ttf',
  },
  {
    key: 'roboto-regular',
    label: 'Roboto — Thường (Regular)',
    family: 'Roboto',
    cssFamily: "'PrintKitRoboto', 'Roboto', sans-serif",
    weight: 400,
    style: 'normal',
    file: 'Roboto-Regular.ttf',
    url: '/fonts/Roboto-Regular.ttf',
  },
];

const fontBytesCache = new Map();

/**
 * Resolve a catalog entry by key, falling back to DEFAULT_PDF_FONT_KEY.
 */
export function getPdfFontMeta(fontKey) {
  return (
    PDF_FONT_CATALOG.find((item) => item.key === fontKey) ||
    PDF_FONT_CATALOG.find((item) => item.key === DEFAULT_PDF_FONT_KEY) ||
    PDF_FONT_CATALOG[0]
  );
}

/**
 * Normalize Vietnamese text to NFC (precomposed Unicode) while preserving all
 * Vietnamese diacritics (ế, ộ, ử, ặ, đ, Đ, etc.) and punctuation.
 */
export function normalizeVietnamesePdfText(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .normalize('NFC')
    .replace(/\r\n?/g, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

/**
 * Validate TrueType / OpenType binary header bytes so HTML 404 responses are rejected.
 */
function isValidTtfOrOtfBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 12) return false;
  const b0 = bytes[0];
  const b1 = bytes[1];
  const b2 = bytes[2];
  const b3 = bytes[3];
  const isTtf = b0 === 0x00 && b1 === 0x01 && b2 === 0x00 && b3 === 0x00;
  const isTrue = b0 === 0x74 && b1 === 0x72 && b2 === 0x75 && b3 === 0x65; // 'true'
  const isOtto = b0 === 0x4f && b1 === 0x54 && b2 === 0x54 && b3 === 0x4f; // 'OTTO'
  return isTtf || isTrue || isOtto;
}

/**
 * Load TTF font bytes for the requested catalog key.
 * - Browser: fetches `${baseUrl}/fonts/<file>` with in-memory caching.
 * - Node/tests: accepts `fsLoader(fileName, meta)` returning Buffer/Uint8Array/ArrayBuffer,
 *   or `fontBytes` directly.
 */
export async function loadFontBytes(fontKey, { baseUrl = '', fsLoader, fontBytes } = {}) {
  const meta = getPdfFontMeta(fontKey);

  if (fontBytes) {
    const arr = fontBytes instanceof Uint8Array ? fontBytes : new Uint8Array(fontBytes);
    if (!isValidTtfOrOtfBytes(arr)) {
      throw new Error(`Invalid TTF/OTF buffer provided for ${meta.key}`);
    }
    return arr;
  }

  if (typeof fsLoader === 'function') {
    const loaded = await fsLoader(meta.file, meta);
    const arr = loaded instanceof Uint8Array ? loaded : new Uint8Array(loaded);
    if (!isValidTtfOrOtfBytes(arr)) {
      throw new Error(`Invalid TTF/OTF bytes returned by fsLoader for ${meta.file}`);
    }
    return arr;
  }

  const normalizedBase = String(baseUrl || '').replace(/\/+$/, '');
  const url = `${normalizedBase}${meta.url}`;
  const cacheKey = `${meta.key}::${url}`;

  if (fontBytesCache.has(cacheKey)) {
    return fontBytesCache.get(cacheKey);
  }

  if (typeof fetch !== 'function') {
    throw new Error(`fetch() is unavailable and no fsLoader was provided for ${meta.file}`);
  }

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch font ${url}: HTTP ${res.status}`);
  }

  const buf = await res.arrayBuffer();
  const arr = new Uint8Array(buf);
  if (!isValidTtfOrOtfBytes(arr)) {
    throw new Error(`Fetched asset ${url} is not a valid TrueType/OpenType font`);
  }

  fontBytesCache.set(cacheKey, arr);
  return arr;
}

/**
 * Register @pdf-lib/fontkit on `pdfDoc` and embed the selected Vietnamese TTF font
 * with `{ subset: true }`. Falls back to StandardFonts.HelveticaBold only if font
 * loading or embedding fails.
 */
export async function embedVietnameseFont(pdfDoc, fontKey = DEFAULT_PDF_FONT_KEY, options = {}) {
  try {
    pdfDoc.registerFontkit(fontkit);
    const bytes = await loadFontBytes(fontKey, options);
    return await pdfDoc.embedFont(bytes, { subset: true });
  } catch (err) {
    console.warn(`[pdfFontRegistry] Failed to embed "${fontKey}", falling back to HelveticaBold:`, err);
    return await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  }
}

/**
 * Generate @font-face CSS declarations for the bundled TTF fonts so browser live
 * previews match exported PDF typography (WYSIWYG).
 */
export function buildPdfFontFaceCss(baseUrl = '') {
  const normalizedBase = String(baseUrl || '').replace(/\/+$/, '');
  return PDF_FONT_CATALOG.map((item) => {
    const familyAlias = item.family === 'Roboto' ? 'PrintKitRoboto' : 'PrintKitBeVietnamPro';
    return `@font-face {
  font-family: '${familyAlias}';
  src: url('${normalizedBase}${item.url}') format('truetype');
  font-weight: ${item.weight};
  font-style: ${item.style};
  font-display: swap;
}`;
  }).join('\n');
}

/**
 * Clear the in-memory font byte cache (primarily for tests).
 */
export function clearFontBytesCache() {
  fontBytesCache.clear();
}
