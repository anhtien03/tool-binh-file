import {desktop,saveFile} from './desktopExport.js';
/**
 * PrintKit — `.printkit` Project Archive Engine (Phase 2 Item 6a)
 *
 * Zero extra npm dependencies:
 * - Reuses `buildStoreZip` from `./rasterSheetExporter.js` for store-mode ZIP packing
 * - Implements pure-JS `parseStoreZip` with IEEE CRC-32 integrity verification
 * - Strictly excludes ephemeral export outputs (`PRINT.pdf`, `CUT.pdf`)
 */

import { buildStoreZip } from './rasterSheetExporter.js';

export const PROJECT_SCHEMA_VERSION = 1;

const MANIFEST_ENTRY_NAME = 'manifest.json';
const EPHEMERAL_FILE_PATTERN = /(?:^|[\\/])(PRINT|CUT)\.pdf$/i;

// Precompute IEEE 802.3 CRC-32 lookup table for ZIP integrity verification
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

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input);
  }
  throw new TypeError('ZIP data must be a Uint8Array, ArrayBufferView, or ArrayBuffer.');
}

function sanitizeAssetFilename(rawName, fallbackIndex) {
  const base = String(rawName || `asset-${fallbackIndex + 1}.bin`)
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    .trim()
    .replace(/[<>:"|?*\x00-\x1f]+/g, '_');
  return base || `asset-${fallbackIndex + 1}.bin`;
}

function isEphemeralExportName(name) {
  const s = String(name || '').trim();
  if (!s) return false;
  return EPHEMERAL_FILE_PATTERN.test(s) || /^ephemeral[\\/]/i.test(s);
}

/**
 * Pure-JS parser for store-mode (compression method 0) ZIP archives.
 * Verifies EOCD, Central Directory, Local File Header, and CRC-32 checksums.
 *
 * @param {Uint8Array|ArrayBuffer|ArrayBufferView} zipBytes
 * @returns {Map<string, Uint8Array>}
 */
export function parseStoreZip(zipBytes) {
  const bytes = toUint8Array(zipBytes);
  if (bytes.byteLength < 22) {
    throw new Error('Invalid ZIP archive: file is too small.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8');

  // 1. Locate End of Central Directory (EOCD) signature 0x06054b50 from the end
  const minEocdOffset = Math.max(0, bytes.byteLength - 65557);
  let eocdOffset = -1;
  for (let i = bytes.byteLength - 22; i >= minEocdOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP archive: End of Central Directory not found.');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const centralDirSize = view.getUint32(eocdOffset + 12, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);

  if (centralDirOffset + centralDirSize > bytes.byteLength) {
    throw new Error('Invalid ZIP archive: Central Directory exceeds file bounds.');
  }

  // 2. Walk Central Directory entries
  const entries = new Map();
  let cdCursor = centralDirOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (cdCursor + 46 > bytes.byteLength || view.getUint32(cdCursor, true) !== 0x02014b50) {
      throw new Error(`Invalid ZIP archive: corrupt Central Directory entry at index ${i}.`);
    }

    const compressionMethod = view.getUint16(cdCursor + 10, true);
    if (compressionMethod !== 0) {
      throw new Error(`Unsupported ZIP compression method ${compressionMethod}; only store (0) is supported.`);
    }

    const expectedCrc = view.getUint32(cdCursor + 16, true);
    const compressedSize = view.getUint32(cdCursor + 20, true);
    const uncompressedSize = view.getUint32(cdCursor + 24, true);
    const nameLen = view.getUint16(cdCursor + 28, true);
    const extraLen = view.getUint16(cdCursor + 30, true);
    const commentLen = view.getUint16(cdCursor + 32, true);
    const localHeaderOffset = view.getUint32(cdCursor + 42, true);

    if (compressedSize !== uncompressedSize) {
      throw new Error('Invalid store ZIP entry: compressed and uncompressed sizes differ.');
    }

    const nameStart = cdCursor + 46;
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
    cdCursor = nameStart + nameLen + extraLen + commentLen;

    // 3. Validate Local File Header and slice payload
    if (
      localHeaderOffset + 30 > bytes.byteLength ||
      view.getUint32(localHeaderOffset, true) !== 0x04034b50
    ) {
      throw new Error(`Invalid ZIP archive: corrupt Local File Header for "${name}".`);
    }

    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + uncompressedSize;

    if (dataEnd > bytes.byteLength) {
      throw new Error(`Invalid ZIP archive: entry "${name}" payload truncated.`);
    }

    const payload = bytes.slice(dataStart, dataEnd);
    const actualCrc = computeCrc32(payload);
    if (actualCrc !== expectedCrc) {
      throw new Error(`CRC-32 mismatch for ZIP entry "${name}".`);
    }

    entries.set(name, payload);
  }

  return entries;
}

/**
 * Pack a PrintKit project into a `.printkit` store-mode ZIP archive containing
 * `manifest.json` + `assets/<name>`, strictly excluding ephemeral `PRINT.pdf` / `CUT.pdf`.
 *
 * @param {object} [payload]
 * @param {object} [payload.settings={}]
 * @param {object} [payload.pageEdits={}]
 * @param {object} [payload.runCounts={}]
 * @param {Array<{ id?: string, name: string, mimeType?: string, bytes: Uint8Array|ArrayBuffer }>} [payload.assets=[]]
 * @param {object} [payload.meta={}]
 * @returns {Uint8Array}
 */
export function packPrintKitProject({
  settings = {},
  pageEdits = {},
  runCounts = {},
  assets = [],
  meta = {},
} = {}) {
  const encoder = new TextEncoder();
  const assetList = Array.isArray(assets) ? assets : [];
  const usedPaths = new Set();
  const manifestAssets = [];
  const zipEntries = [];

  for (let i = 0; i < assetList.length; i++) {
    const asset = assetList[i];
    if (!asset || !asset.bytes) continue;

    const rawName = String(asset.name || `asset-${i + 1}.bin`);
    // Strictly exclude ephemeral export artifacts (PRINT.pdf / CUT.pdf)
    if (isEphemeralExportName(rawName)) {
      continue;
    }

    const safeFileName = sanitizeAssetFilename(rawName, i);
    let archivePath = `assets/${safeFileName}`;
    let dup = 2;
    while (usedPaths.has(archivePath)) {
      const dotIdx = safeFileName.lastIndexOf('.');
      const stem = dotIdx > 0 ? safeFileName.slice(0, dotIdx) : safeFileName;
      const ext = dotIdx > 0 ? safeFileName.slice(dotIdx) : '';
      archivePath = `assets/${stem}_${dup}${ext}`;
      dup++;
    }
    usedPaths.add(archivePath);

    const bytes = toUint8Array(asset.bytes);
    manifestAssets.push({
      id: asset.id || `asset-${manifestAssets.length + 1}`,
      name: rawName,
      path: archivePath,
      mimeType: asset.mimeType || 'application/octet-stream',
      size: bytes.byteLength,
    });

    zipEntries.push({
      name: archivePath,
      bytes,
    });
  }

  const manifest = {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    format: 'printkit-project',
    createdAt: new Date().toISOString(),
    meta: meta && typeof meta === 'object' ? meta : {},
    settings: settings && typeof settings === 'object' ? settings : {},
    pageEdits: pageEdits && typeof pageEdits === 'object' ? pageEdits : {},
    runCounts: runCounts && typeof runCounts === 'object' ? runCounts : {},
    assets: manifestAssets,
  };

  const manifestBytes = encoder.encode(JSON.stringify(manifest, null, 2));

  return buildStoreZip([
    { name: MANIFEST_ENTRY_NAME, bytes: manifestBytes },
    ...zipEntries,
  ]);
}

/**
 * Unpack a `.printkit` archive back into manifest + binary assets.
 *
 * @param {Uint8Array|ArrayBuffer|ArrayBufferView} zipBytes
 * @returns {{ ok: boolean, manifest: object|null, assets: Array<object>, warnings: string[], error: string|null }}
 */
export function unpackPrintKitProject(zipBytes) {
  const warnings = [];
  let entryMap;
  try {
    entryMap = parseStoreZip(zipBytes);
  } catch (err) {
    return {
      ok: false,
      manifest: null,
      assets: [],
      warnings,
      error: err?.message || 'Không thể giải nén file dự án .printkit.',
    };
  }

  const manifestBytes = entryMap.get(MANIFEST_ENTRY_NAME);
  if (!manifestBytes) {
    return {
      ok: false,
      manifest: null,
      assets: [],
      warnings,
      error: 'File .printkit thiếu manifest.json.',
    };
  }

  let manifest;
  try {
    const decoder = new TextDecoder('utf-8');
    manifest = JSON.parse(decoder.decode(manifestBytes));
  } catch (err) {
    return {
      ok: false,
      manifest: null,
      assets: [],
      warnings,
      error: `manifest.json không hợp lệ: ${err?.message || 'JSON parse error'}`,
    };
  }

  if (!manifest || typeof manifest !== 'object') {
    return {
      ok: false,
      manifest: null,
      assets: [],
      warnings,
      error: 'Nội dung manifest.json không đúng định dạng đối tượng.',
    };
  }

  if (typeof manifest.schemaVersion !== 'number' || manifest.schemaVersion < 1) {
    warnings.push('Thiếu schemaVersion hợp lệ trong manifest.json; áp dụng mặc định v1.');
  } else if (manifest.schemaVersion > PROJECT_SCHEMA_VERSION) {
    warnings.push(
      `File .printkit dùng schema v${manifest.schemaVersion} mới hơn phiên bản hiện tại (v${PROJECT_SCHEMA_VERSION}).`
    );
  }

  const assets = [];
  const listedAssets = Array.isArray(manifest.assets) ? manifest.assets : [];
  for (const item of listedAssets) {
    const path = String(item?.path || '');
    if (!path || isEphemeralExportName(path)) continue;
    const bytes = entryMap.get(path);
    if (!bytes) {
      warnings.push(`Thiếu tệp tài nguyên "${path}" trong gói .printkit.`);
      continue;
    }
    assets.push({
      id: item.id || path,
      name: item.name || path.replace(/^assets\//, ''),
      path,
      mimeType: item.mimeType || 'application/octet-stream',
      size: bytes.byteLength,
      bytes,
    });
  }

  return {
    ok: true,
    manifest,
    assets,
    warnings,
    error: null,
  };
}

/**
 * Trigger browser download of a `.printkit` project archive.
 * Accepts either packed `Uint8Array` bytes or a raw project payload object.
 *
 * @param {Uint8Array|object} payload
 * @param {string} [filename='project.printkit']
 * @returns {Uint8Array}
 */
export function downloadPrintKitProject(payload, filename = 'project.printkit') {
  const bytes =
    payload instanceof Uint8Array || ArrayBuffer.isView(payload) || payload instanceof ArrayBuffer
      ? toUint8Array(payload)
      : packPrintKitProject(payload || {});

  const safeName = String(filename || 'project.printkit').trim().endsWith('.printkit')
    ? String(filename).trim()
    : `${String(filename || 'project').trim()}.printkit`;

  if(desktop)return saveFile(safeName,bytes,{kind:'project'});
  if (typeof document !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const blob = new Blob([bytes], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return bytes;
}
