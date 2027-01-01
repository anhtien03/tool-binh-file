import {desktop,saveFile} from './desktopExport.js';
/**
 * PrintKit — Raster Sheet Exporter (PNG / JPG at configurable DPI)
 *
 * Zero extra npm dependencies:
 * - Uses existing `pdfjs-dist` to render 1 page at a time at `scale = dpi / 72`
 * - Immediately frees canvas memory (`canvas.width = 0; canvas.height = 0`) after each page
 * - Uses a pure-JS store-mode ZIP builder with IEEE CRC32 for multi-page downloads
 */

import 'data:text/javascript,globalThis.DOMMatrix??=class{constructor(){this.a=1;this.b=0;this.c=0;this.d=1;this.e=0;this.f=0;}};';
import * as pdfjsLib from 'pdfjs-dist';

export const RASTER_DPI_OPTIONS = [150, 300, 600];

const MM_PER_INCH = 25.4;
const PT_PER_INCH = 72;
const HIGH_MEMORY_WARNING_MB = 200;

/**
 * Estimate raw RGBA bitmap memory (in MiB) for a sheet of size (widthMm x heightMm) at a given DPI.
 *
 * @param {number} widthMm
 * @param {number} heightMm
 * @param {number} dpi
 * @returns {number} Estimated RGBA memory in MiB (rounded to 2 decimal places)
 */
export function estimateRasterMemoryMb(widthMm, heightMm, dpi) {
  const w = Number(widthMm);
  const h = Number(heightMm);
  const d = Number(dpi);
  if (!Number.isFinite(w) || !Number.isFinite(h) || !Number.isFinite(d) || w <= 0 || h <= 0 || d <= 0) {
    return 0;
  }
  const pxW = Math.ceil((w / MM_PER_INCH) * d);
  const pxH = Math.ceil((h / MM_PER_INCH) * d);
  const bytes = pxW * pxH * 4; // 4 bytes per pixel (RGBA)
  const mb = bytes / (1024 * 1024);
  return Math.round(mb * 100) / 100;
}

// Precompute IEEE 802.3 CRC-32 lookup table
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toUint8Array(data) {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  throw new TypeError('ZIP entry bytes must be a Uint8Array or ArrayBuffer.');
}

function getDosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Build a valid store-mode (uncompressed, method 0) ZIP archive with CRC32 checksums.
 *
 * @param {Array<{ name: string, bytes: Uint8Array }>} entries
 * @returns {Uint8Array}
 */
export function buildStoreZip(entries = []) {
  if (!Array.isArray(entries)) {
    throw new TypeError('entries must be an array.');
  }

  const encoder = new TextEncoder();
  const { dosTime, dosDate } = getDosDateTime();

  const prepared = entries.map((entry, idx) => {
    const rawName = typeof entry?.name === 'string' && entry.name.trim()
      ? entry.name.trim().replace(/^\/+/, '')
      : `file-${idx + 1}.bin`;
    const nameBytes = encoder.encode(rawName);
    const dataBytes = toUint8Array(entry?.bytes);
    const crc = computeCrc32(dataBytes);
    return { nameBytes, dataBytes, crc, offset: 0 };
  });

  // Calculate total size
  let localSectionSize = 0;
  let centralDirSize = 0;
  for (const item of prepared) {
    item.offset = localSectionSize;
    localSectionSize += 30 + item.nameBytes.length + item.dataBytes.length;
    centralDirSize += 46 + item.nameBytes.length;
  }

  const totalSize = localSectionSize + centralDirSize + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  // 1. Write Local File Headers + File Data
  let cursor = 0;
  for (const item of prepared) {
    view.setUint32(cursor, 0x04034b50, true); // Local file header signature
    view.setUint16(cursor + 4, 20, true); // Version needed to extract (2.0)
    view.setUint16(cursor + 6, 0x0800, true); // UTF-8 filename flag
    view.setUint16(cursor + 8, 0, true); // Compression method: 0 (store)
    view.setUint16(cursor + 10, dosTime, true);
    view.setUint16(cursor + 12, dosDate, true);
    view.setUint32(cursor + 14, item.crc, true);
    view.setUint32(cursor + 18, item.dataBytes.length, true); // Compressed size
    view.setUint32(cursor + 22, item.dataBytes.length, true); // Uncompressed size
    view.setUint16(cursor + 26, item.nameBytes.length, true); // Filename length
    view.setUint16(cursor + 28, 0, true); // Extra field length
    cursor += 30;

    out.set(item.nameBytes, cursor);
    cursor += item.nameBytes.length;

    out.set(item.dataBytes, cursor);
    cursor += item.dataBytes.length;
  }

  // 2. Write Central Directory Headers
  const centralDirOffset = cursor;
  for (const item of prepared) {
    view.setUint32(cursor, 0x02014b50, true); // Central directory signature
    view.setUint16(cursor + 4, 20, true); // Version made by
    view.setUint16(cursor + 6, 20, true); // Version needed to extract
    view.setUint16(cursor + 8, 0x0800, true); // UTF-8 filename flag
    view.setUint16(cursor + 10, 0, true); // Compression method: 0 (store)
    view.setUint16(cursor + 12, dosTime, true);
    view.setUint16(cursor + 14, dosDate, true);
    view.setUint32(cursor + 16, item.crc, true);
    view.setUint32(cursor + 20, item.dataBytes.length, true);
    view.setUint32(cursor + 24, item.dataBytes.length, true);
    view.setUint16(cursor + 28, item.nameBytes.length, true);
    view.setUint16(cursor + 30, 0, true); // Extra field length
    view.setUint16(cursor + 32, 0, true); // File comment length
    view.setUint16(cursor + 34, 0, true); // Disk number start
    view.setUint16(cursor + 36, 0, true); // Internal file attributes
    view.setUint32(cursor + 38, 0, true); // External file attributes
    view.setUint32(cursor + 42, item.offset, true); // Relative offset of local header
    cursor += 46;

    out.set(item.nameBytes, cursor);
    cursor += item.nameBytes.length;
  }

  // 3. Write End of Central Directory Record (EOCD)
  view.setUint32(cursor, 0x06054b50, true); // EOCD signature
  view.setUint16(cursor + 4, 0, true); // Number of this disk
  view.setUint16(cursor + 6, 0, true); // Disk where central directory starts
  view.setUint16(cursor + 8, prepared.length, true); // Entries on this disk
  view.setUint16(cursor + 10, prepared.length, true); // Total entries
  view.setUint32(cursor + 12, centralDirSize, true); // Size of central directory
  view.setUint32(cursor + 16, centralDirOffset, true); // Offset of start of central directory
  view.setUint16(cursor + 20, 0, true); // Comment length

  return out;
}

function sanitizeBaseName(baseName) {
  const cleaned = String(baseName || 'printkit-sheet')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/\s+/g, '-')
    .replace(/\.+$/, '');
  return cleaned || 'printkit-sheet';
}

function canvasToBytes(canvas, mimeType, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error(`Failed to encode raster canvas as ${mimeType}.`));
          return;
        }
        blob.arrayBuffer().then((buf) => resolve(new Uint8Array(buf)), reject);
      },
      mimeType,
      quality
    );
  });
}

async function triggerBrowserDownload(bytes, filename, mimeType, feature) {
  if(desktop)return saveFile(filename,bytes,feature);
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    return;
  }
  const blob = new Blob([bytes], { type: mimeType });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/**
 * Render PDF bytes to PNG/JPG raster image(s) at the specified DPI and trigger download.
 * - Single page: downloads `.png` or `.jpg` directly.
 * - Multi-page: packages all rendered pages into a store-mode `.zip` via `buildStoreZip`.
 *
 * @param {object} options
 * @param {Uint8Array|ArrayBuffer} options.pdfBytes
 * @param {'png'|'jpg'|'jpeg'} [options.format='png']
 * @param {number} [options.dpi=300]
 * @param {number} [options.jpegQuality=0.92]
 * @param {string} [options.baseName='printkit-sheet']
 * @param {(progress: { currentPage: number, totalPages: number, percent: number }) => void} [options.onProgress]
 * @returns {Promise<{ pageCount: number, downloadedFileName: string, format: 'png'|'jpg', dpi: number, warnings: string[] }>}
 */
export async function exportPdfBytesAsRaster({
  billingFeature={kind:'document'},
  pdfBytes,
  format = 'png',
  dpi = 300,
  jpegQuality = 0.92,
  baseName = 'printkit-sheet',
  onProgress,
} = {}) {
  if (!pdfBytes) {
    throw new Error('pdfBytes is required for raster export.');
  }

  const rawBytes = toUint8Array(pdfBytes);
  // Clone bytes so pdfjs-dist worker transfer never detaches the caller's buffer
  const pdfDataCopy = new Uint8Array(rawBytes.length);
  pdfDataCopy.set(rawBytes);

  const normalizedFormat = String(format).toLowerCase() === 'jpg' || String(format).toLowerCase() === 'jpeg'
    ? 'jpg'
    : 'png';
  const mimeType = normalizedFormat === 'jpg' ? 'image/jpeg' : 'image/png';
  const safeDpi = Number.isFinite(Number(dpi)) && Number(dpi) > 0 ? Number(dpi) : 300;
  const safeQuality = Math.min(1, Math.max(0.1, Number.isFinite(Number(jpegQuality)) ? Number(jpegQuality) : 0.92));
  const safeBaseName = sanitizeBaseName(baseName);
  const scale = safeDpi / PT_PER_INCH;

  if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';
  }

  const isLocalHost = typeof window !== 'undefined'
    && (window.location?.hostname === 'localhost' || window.location?.hostname === '127.0.0.1');

  const loadingTask = pdfjsLib.getDocument({
    data: pdfDataCopy,
    cMapUrl: isLocalHost ? '/cmaps/' : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: isLocalHost
      ? '/standard_fonts/'
      : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/standard_fonts/',
  });

  const pdfDoc = await loadingTask.promise;
  const pageCount = pdfDoc.numPages;
  const warnings = [];
  const renderedPages = [];

  try {
    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      const canvas = document.createElement('canvas');

      try {
        const baseViewport = page.getViewport({ scale: 1 });
        const widthMm = (baseViewport.width / PT_PER_INCH) * MM_PER_INCH;
        const heightMm = (baseViewport.height / PT_PER_INCH) * MM_PER_INCH;
        const estimatedMb = estimateRasterMemoryMb(widthMm, heightMm, safeDpi);

        if (estimatedMb > HIGH_MEMORY_WARNING_MB) {
          warnings.push(
            `Trang ${pageNum}: kích thước ${Math.round(widthMm)}×${Math.round(heightMm)} mm ở ${safeDpi} DPI ước tính dùng ~${estimatedMb.toFixed(1)} MB RGBA (> ${HIGH_MEMORY_WARNING_MB} MB).`
          );
        }

        const renderViewport = page.getViewport({ scale });
        canvas.width = Math.max(1, Math.round(renderViewport.width));
        canvas.height = Math.max(1, Math.round(renderViewport.height));

        const ctx = canvas.getContext('2d', { alpha: normalizedFormat === 'png' });
        if (!ctx) {
          throw new Error(`Unable to acquire 2D canvas context for page ${pageNum}.`);
        }

        if (normalizedFormat === 'jpg') {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }

        await page.render({ canvasContext: ctx, viewport: renderViewport }).promise;
        const imageBytes = await canvasToBytes(
          canvas,
          mimeType,
          normalizedFormat === 'jpg' ? safeQuality : undefined
        );

        renderedPages.push({
          pageNum,
          bytes: imageBytes,
        });
      } finally {
        // Release GPU/RAM backing store immediately after each page to prevent OOM
        canvas.width = 0;
        canvas.height = 0;
        if (typeof page.cleanup === 'function') {
          page.cleanup();
        }
      }

      if (typeof onProgress === 'function') {
        onProgress({
          currentPage: pageNum,
          totalPages: pageCount,
          percent: Math.round((pageNum / pageCount) * 100),
        });
      }
    }
  } finally {
    await pdfDoc.destroy();
  }

  let downloadedFileName;
  if (renderedPages.length === 1) {
    downloadedFileName = `${safeBaseName}_${safeDpi}dpi.${normalizedFormat}`;
    await triggerBrowserDownload(renderedPages[0].bytes, downloadedFileName, mimeType,billingFeature);
  } else {
    const padWidth = Math.max(2, String(pageCount).length);
    const zipEntries = renderedPages.map(({ pageNum, bytes }) => ({
      name: `${safeBaseName}_page-${String(pageNum).padStart(padWidth, '0')}_${safeDpi}dpi.${normalizedFormat}`,
      bytes,
    }));
    const zipBytes = buildStoreZip(zipEntries);
    downloadedFileName = `${safeBaseName}_${safeDpi}dpi_${pageCount}pages.zip`;
    await triggerBrowserDownload(zipBytes, downloadedFileName, 'application/zip',billingFeature);
  }

  return {
    pageCount,
    downloadedFileName,
    format: normalizedFormat,
    dpi: safeDpi,
    warnings,
  };
}
