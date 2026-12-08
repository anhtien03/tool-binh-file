/**
 * Shared Workspace Document Cache (RAM-bounded LRU keyed by File signature)
 *
 * Prevents redundant pdf-lib parsing and pdfjs-dist page rendering when the
 * user switches between independent Studios (Imposition, FilePrep, Bleed/Cutline,
 * Prepress Tools) while working on the same PDF/Image file.
 *
 * Memory safety:
 * - Each studio bucket holds at most `maxEntries` recent files (LRU eviction).
 * - Calling `clearWorkspaceDocumentCache()` or `evictWorkspaceDocumentCacheExcept(files)`
 *   immediately releases old buffers, canvases, and dataUrls when a user opens
 *   a new document or closes the active workspace.
 */

const MAX_BYTES_ENTRIES = 6;
const MAX_CANVAS_PREVIEW_ENTRIES = 4;
const MAX_FILE_PREP_ENTRIES = 2;
const MAX_BLEED_STUDIO_ENTRIES = 2;

const fileBytesCache = new Map();
const canvasPreviewCache = new Map();
const filePrepCache = new Map();
const bleedStudioCache = new Map();

function lruGet(map, key) {
  if (!key || !map.has(key)) return null;
  const val = map.get(key);
  map.delete(key);
  map.set(key, val);
  return val;
}

function lruSet(map, key, value, maxEntries) {
  if (!key) return;
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

/**
 * Stable per-File cache key (`name::size::lastModified`).
 * Works identically for browser `File` instances and lightweight mock files in tests.
 */
export function getWorkspaceFileKey(file) {
  if (!file || typeof file !== 'object') return '';
  const name = typeof file.name === 'string' ? file.name : '';
  const size = Number.isFinite(Number(file.size)) ? Number(file.size) : -1;
  const lastModified = Number.isFinite(Number(file.lastModified)) ? Number(file.lastModified) : 0;
  if (!name && size < 0) return '';
  return `${name}::${size}::${lastModified}`;
}

/**
 * Read a File's bytes once and cache the Uint8Array across studios.
 */
export async function getCachedFileBytes(file) {
  if (!file) return null;
  const key = getWorkspaceFileKey(file);
  const hit = lruGet(fileBytesCache, key);
  if (hit) return hit;

  const buf = await file.arrayBuffer();
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (key) {
    lruSet(fileBytesCache, key, bytes, MAX_BYTES_ENTRIES);
  }
  return bytes;
}

export function getCachedCanvasPreviewPages(file) {
  return lruGet(canvasPreviewCache, getWorkspaceFileKey(file));
}

export function setCachedCanvasPreviewPages(file, pages) {
  const key = getWorkspaceFileKey(file);
  if (!key || !Array.isArray(pages)) return;
  lruSet(canvasPreviewCache, key, pages, MAX_CANVAS_PREVIEW_ENTRIES);
}

export function getCachedFilePrepDoc(file) {
  return lruGet(filePrepCache, getWorkspaceFileKey(file));
}

export function setCachedFilePrepDoc(file, docState) {
  const key = getWorkspaceFileKey(file);
  if (!key || !docState) return;
  lruSet(filePrepCache, key, docState, MAX_FILE_PREP_ENTRIES);
}

export function getCachedBleedStudioDoc(file) {
  return lruGet(bleedStudioCache, getWorkspaceFileKey(file));
}

export function setCachedBleedStudioDoc(file, docState) {
  const key = getWorkspaceFileKey(file);
  if (!key || !docState) return;
  lruSet(bleedStudioCache, key, docState, MAX_BLEED_STUDIO_ENTRIES);
}

/**
 * Drop all cached studio documents NOT matching `keepFiles`.
 * Pass an empty array to clear everything.
 */
export function evictWorkspaceDocumentCacheExcept(keepFiles = []) {
  const keepKeys = new Set(
    (Array.isArray(keepFiles) ? keepFiles : [keepFiles])
      .map((f) => getWorkspaceFileKey(f))
      .filter(Boolean)
  );
  for (const map of [fileBytesCache, canvasPreviewCache, filePrepCache, bleedStudioCache]) {
    for (const key of map.keys()) {
      if (!keepKeys.has(key)) {
        map.delete(key);
      }
    }
  }
}

export function clearWorkspaceDocumentCache() {
  fileBytesCache.clear();
  canvasPreviewCache.clear();
  filePrepCache.clear();
  bleedStudioCache.clear();
}

export function getWorkspaceCacheStats() {
  return {
    fileBytes: fileBytesCache.size,
    canvasPreview: canvasPreviewCache.size,
    filePrep: filePrepCache.size,
    bleedStudio: bleedStudioCache.size,
  };
}
