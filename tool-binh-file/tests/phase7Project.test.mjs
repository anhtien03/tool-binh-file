import test from 'node:test';
import assert from 'node:assert/strict';
import { archiveStickerPages, restoreStickerPages } from '../resources/js/engine/projectStickerPages.js';
import { packPrintKitProject, unpackPrintKitProject } from '../resources/js/engine/projectArchive.js';
import { createStickerPipelineCache } from '../resources/js/engine/stickerPipelineCache.js';

test('Project archive keeps zero bleed, split SKUs and distinct pages without duplicating shared artwork', async () => {
  const assets = [];
  const first = Uint8Array.of(1,2), second = Uint8Array.of(3,4);
  const pages = [first,first,second].map((bytes,i) => ({
    pageNum:i+1, cleanArtworkBytes:bytes, contoursMm:[{ id:i }], bleedOffsetMm:0,
  }));
  const meta = archiveStickerPages({...pages[0], pages, multiShapeTrueNest:true}, assets);
  const packed = packPrintKitProject({assets, pageEdits:{v1StickerArchive:meta}});
  const project = unpackPrintKitProject(packed);
  assert.equal(project.ok,true);
  assert.equal(project.assets.length,2);
  let decodes=0;
  const {payload} = await restoreStickerPages(project.manifest.pageEdits.v1StickerArchive, project.assets, async () => ({id:++decodes}));
  assert.equal(decodes,2);
  assert.equal(payload.pages[0].cleanArtworkCanvas,payload.pages[1].cleanArtworkCanvas);
  assert.deepEqual(payload.pages[2].cleanArtworkBytes,second);
  assert.equal(payload.pages[2].bleedOffsetMm,0);
  assert.deepEqual(payload.pages.map(p=>p.contoursMm[0].id),[0,1,2]);
  assert.equal(payload.multiShapeTrueNest,true);
});

test('Legacy sticker projects resolve old artwork names and reject missing pages', async () => {
  const bytes = Uint8Array.of(3);
  const meta = {contoursMm:[], bleedOffsetMm:1};
  const {payload} = await restoreStickerPages(meta,[{name:'__v1_clean_artwork.png',bytes}],async () => ({}));
  assert.equal(payload.cleanArtworkBytes,bytes);
  await assert.rejects(restoreStickerPages(meta,[]),/thiếu ảnh/);
});

test('Nesting capacity is shared only for identical inputs and cleared on invalidation', () => {
  const cache = createStickerPipelineCache();
  for (const invalidate of [cache.invalidateLayout, cache.invalidateGeometry]) {
    cache.setInterlock('sheet A', {count:12});
    assert.equal(cache.getInterlock('sheet A').count,12);
    assert.equal(cache.getInterlock('sheet B'),null);
    invalidate();
    assert.equal(cache.getInterlock('sheet A'),null);
  }
});
