import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  getWorkspaceFileKey,
  getCachedFileBytes,
  getCachedCanvasPreviewPages,
  setCachedCanvasPreviewPages,
  getCachedFilePrepDoc,
  setCachedFilePrepDoc,
  getCachedBleedStudioDoc,
  setCachedBleedStudioDoc,
  evictWorkspaceDocumentCacheExcept,
  clearWorkspaceDocumentCache,
  getWorkspaceCacheStats,
} from '../resources/js/engine/workspaceDocumentCache.js';

function makeMockFile(name, payloadBytes, lastModified = 1700000000000) {
  let reads = 0;
  const u8 = payloadBytes instanceof Uint8Array ? payloadBytes : new Uint8Array(payloadBytes);
  return {
    name,
    size: u8.byteLength,
    lastModified,
    get readCount() {
      return reads;
    },
    async arrayBuffer() {
      reads += 1;
      return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
    },
  };
}

test('WDC-01: getCachedFileBytes reads disk once per file signature and reuses Uint8Array across studios', async () => {
  clearWorkspaceDocumentCache();
  const f1 = makeMockFile('tem-a.pdf', [1, 2, 3, 4], 1001);
  const f1Copy = makeMockFile('tem-a.pdf', [1, 2, 3, 4], 1001);
  const f2 = makeMockFile('tem-a.pdf', [1, 2, 3, 4], 2002); // newer timestamp

  const b1 = await getCachedFileBytes(f1);
  const b2 = await getCachedFileBytes(f1Copy);
  const b3 = await getCachedFileBytes(f2);

  assert.equal(f1.readCount, 1);
  assert.equal(f1Copy.readCount, 0, 'Same file signature must hit RAM cache without re-reading arrayBuffer()');
  assert.equal(f2.readCount, 1, 'Different lastModified must read fresh bytes');
  assert.equal(b1, b2);
  assert.notEqual(b1, b3);
  assert.equal(getWorkspaceFileKey(f1), 'tem-a.pdf::4::1001');
  clearWorkspaceDocumentCache();
});

test('WDC-02: Per-studio caches (CanvasPreview, FilePrep, Bleed) hydrate instantly and enforce bounded LRU + eviction', () => {
  clearWorkspaceDocumentCache();
  const f1 = makeMockFile('a.pdf', [10, 20], 100);
  const f2 = makeMockFile('b.pdf', [30, 40], 200);
  const f3 = makeMockFile('c.pdf', [50, 60], 300);

  setCachedCanvasPreviewPages(f1, [{ localPageNumber: 1 }]);
  setCachedFilePrepDoc(f1, { pdfBytes: new Uint8Array([10, 20]), rawPages: [{ origIndex: 0 }] });
  setCachedBleedStudioDoc(f1, { sourceType: 'pdf', activePdfPage: 1, pageCache: new Map() });

  assert.equal(getCachedCanvasPreviewPages(f1)?.length, 1);
  assert.equal(getCachedFilePrepDoc(f1)?.rawPages?.length, 1);
  assert.equal(getCachedBleedStudioDoc(f1)?.activePdfPage, 1);

  // Bounded LRU for FilePrep (max 2) & BleedStudio (max 2)
  setCachedFilePrepDoc(f2, { pdfBytes: new Uint8Array([30, 40]), rawPages: [{ origIndex: 0 }] });
  setCachedFilePrepDoc(f3, { pdfBytes: new Uint8Array([50, 60]), rawPages: [{ origIndex: 0 }] });
  assert.equal(getCachedFilePrepDoc(f1), null, 'Oldest FilePrep entry must evict when exceeding LRU cap (2)');
  assert.ok(getCachedFilePrepDoc(f2));
  assert.ok(getCachedFilePrepDoc(f3));

  // Selective eviction keeps only the active replacement file
  evictWorkspaceDocumentCacheExcept([f3]);
  assert.equal(getCachedFilePrepDoc(f2), null);
  assert.ok(getCachedFilePrepDoc(f3));
  assert.equal(getCachedCanvasPreviewPages(f1), null);
  assert.equal(getCachedBleedStudioDoc(f1), null);

  clearWorkspaceDocumentCache();
  assert.deepEqual(getWorkspaceCacheStats(), {
    fileBytes: 0,
    canvasPreview: 0,
    filePrep: 0,
    bleedStudio: 0,
  });
});

test('WDC-03: All studio components and PdfEditor wire workspaceDocumentCache for 0ms studio switching and cleanup', () => {
  const root = path.resolve(import.meta.dirname, '..', 'resources', 'js', 'components');
  const canvasSrc = fs.readFileSync(path.join(root, 'PdfCanvasPreview.jsx'), 'utf8');
  const filePrepSrc = fs.readFileSync(path.join(root, 'FilePrepStudio.jsx'), 'utf8');
  const bleedSrc = fs.readFileSync(path.join(root, 'BleedAndContourStudio.jsx'), 'utf8');
  const prepressSrc = fs.readFileSync(path.join(root, 'PrepressToolsStudio.jsx'), 'utf8');
  const editorSrc = fs.readFileSync(path.join(root, 'PdfEditor.jsx'), 'utf8');

  assert.ok(canvasSrc.includes('getCachedCanvasPreviewPages(') && canvasSrc.includes('setCachedCanvasPreviewPages('));
  assert.ok(filePrepSrc.includes('getCachedFilePrepDoc(') && filePrepSrc.includes('setCachedFilePrepDoc('));
  assert.ok(bleedSrc.includes('getCachedBleedStudioDoc(') && bleedSrc.includes('setCachedBleedStudioDoc('));
  assert.ok(prepressSrc.includes('getCachedFileBytes('));
  assert.ok(editorSrc.includes('clearWorkspaceDocumentCache(') && editorSrc.includes('evictWorkspaceDocumentCacheExcept('));
});
