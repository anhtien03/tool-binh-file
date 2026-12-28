import test from 'node:test';
import assert from 'node:assert/strict';
import { getCachedFileBytes, clearWorkspaceDocumentCache, evictWorkspaceDocumentCacheExcept, getWorkspaceCacheStats } from '../resources/js/engine/workspaceDocumentCache.js';
import { scanPreviewInk } from '../resources/js/engine/scanPreviewInk.js';

test('Parallel studio requests share a single read and recover from failure', async () => {
  clearWorkspaceDocumentCache();
  let calls = 0;
  const file = { name: 'x', size: 1, async arrayBuffer() {
    if (++calls === 1) throw Error('read failed');
    return Uint8Array.of(42);
  }};
  await assert.rejects(getCachedFileBytes(file), /read failed/);
  const results = await Promise.all(Array.from({length: 8}, () => getCachedFileBytes(file)));
  assert.equal(calls, 2);
  assert.ok(results.every(bytes => bytes === results[0] && bytes[0] === 42));
});

test('Late reads cannot overwrite a new workspace, even after selective eviction', async () => {
  for (const reset of [clearWorkspaceDocumentCache, evictWorkspaceDocumentCacheExcept]) {
    clearWorkspaceDocumentCache();
    const pending = [];
    const file = { name: 'file', arrayBuffer: () => new Promise(resolve => pending.push(resolve)) };
    const old = getCachedFileBytes(file);
    reset();
    const fresh = getCachedFileBytes(file);
    pending[1](Uint8Array.of(2));
    await fresh;
    pending[0](Uint8Array.of(1));
    assert.equal((await old)[0], 1);
    assert.equal((await getCachedFileBytes(file))[0], 2);
  }
});

test('Raw cache respects backing buffer budget even for small views', async () => {
  clearWorkspaceDocumentCache();
  for (const name of ['a', 'b']) {
    await getCachedFileBytes({ name, arrayBuffer: () => new Uint8Array(new ArrayBuffer(65 * 1024 ** 2), 0, 1) });
  }
  assert.equal(getWorkspaceCacheStats().fileBytes, 1);
  clearWorkspaceDocumentCache();
});

test('Banded scan matches full-page sampling on odd dimensions and threshold pixels', () => {
  const w = 2049, h = 1537;
  const pixels = new Uint8ClampedArray(w*h*4);
  const ctx = { getImageData(x, y, width, height) {
    assert.equal(x, 0);
    assert.equal(width, w);
    assert.ok(w*height*4 <= 4194304);
    return {data: pixels.slice(y*w*4, (y+height)*w*4)};
  }};
  assert.deepEqual(scanPreviewInk(ctx,w,h), {minX:w,minY:h,maxX:-1,maxY:-1});
  for (const [x,y,c,a] of [[0,0,243,25],[2,2,244,26],[1,1,0,255],[6,508,243,26],[2048,510,0,255],[10,1536,0,255]]) {
    pixels.set([c,255,255,a], (y*w+x)*4);
  }
  assert.deepEqual(scanPreviewInk(ctx,w,h), {minX:6,minY:508,maxX:2048,maxY:1536});
});
