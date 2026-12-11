import test from 'node:test';
import assert from 'node:assert/strict';
import {
  optimizeStickerCutLayer,
  optimizeStickerCutLayerWithStats,
  estimateStickerRapidSeconds,
  TOOLPATH_PRESETS,
} from '../resources/js/engine/stickerCutToolpath.js';

function makeRectPath(x, y, w, h, requires = [], meta = {}) {
  return {
    ...meta,
    closed: true,
    requires,
    commands: [
      { type: 'M', to: [x, y] },
      { type: 'L', to: [x + w, y] },
      { type: 'L', to: [x + w, y + h] },
      { type: 'L', to: [x, y + h] },
      { type: 'L', to: [x, y] },
    ],
  };
}

test('v1 API compatibility: estimateStickerRapidSeconds & optimizeStickerCutLayer', () => {
  assert.ok(estimateStickerRapidSeconds(10) > 0);
  const paths = [makeRectPath(100, 100, 30, 30), makeRectPath(10, 10, 30, 30)];
  const out = optimizeStickerCutLayer(paths, [0, 0]);
  assert.equal(out.length, 2);
  // Closer sticker (10,10) should be cut before (100,100)
  assert.ok(out[0].commands[0].to[0] <= 40.001, 'Closer sticker must be cut first');
});

test('1-Dao open grid lines use 2-way zig-zag to slash rapid travel > 50%', () => {
  const lines = [];
  for (let i = 0; i < 10; i++) {
    const y = 20 + i * 25;
    lines.push({
      id: i,
      closed: false,
      requires: [],
      line: true,
      commands: [
        { type: 'M', to: [15, y] },
        { type: 'L', to: [305, y] },
      ],
    });
  }
  const uni = optimizeStickerCutLayerWithStats(lines, [15, 20], { allowReverseOpen: false, timeBudgetMs: 80 });
  const zig = optimizeStickerCutLayerWithStats(lines, [15, 20], { allowReverseOpen: true, timeBudgetMs: 80 });
  assert.ok(
    zig.travelMm < uni.travelMm * 0.4,
    `Zig-zag travel (${zig.travelMm.toFixed(1)}mm) should be <40% of unidirectional (${uni.travelMm.toFixed(1)}mm)`
  );
  assert.ok(zig.savedPercent > 40, `Expected >40% travel time saved, got ${zig.savedPercent.toFixed(1)}%`);
});

test('Holes-before-outer constraint (requires) holds in both fastest and banded presets', () => {
  const ops = [];
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 3; col++) {
      const x = 20 + col * 80;
      const y = 20 + row * 70;
      const holeIdx = ops.length;
      ops.push(makeRectPath(x + 15, y + 15, 10, 10, [], { tag: `hole_${row}_${col}` }));
      ops.push(makeRectPath(x, y, 40, 40, [holeIdx], { tag: `outer_${row}_${col}` }));
    }
  }
  for (const presetKey of ['fastest', 'banded']) {
    const res = optimizeStickerCutLayerWithStats(ops, [10, 10], TOOLPATH_PRESETS[presetKey].options);
    assert.equal(res.paths.length, ops.length);
    const seen = new Set();
    for (const p of res.paths) {
      if (p.tag.startsWith('outer_')) {
        const holeTag = p.tag.replace('outer_', 'hole_');
        assert.ok(seen.has(holeTag), `[${presetKey}] ${holeTag} must be cut before ${p.tag}`);
      }
      seen.add(p.tag);
    }
  }
});

test('Y-Band preset dramatically reduces back-feed (reverse Y travel) on scrambled sticker grid', () => {
  const scrambled = [];
  // Intentionally jump top-to-bottom repeatedly
  const coords = [
    [20, 260], [80, 20], [140, 260], [200, 20], [260, 260],
    [20, 140], [80, 200], [140, 80], [200, 200], [260, 80],
    [20, 20], [80, 140], [140, 20], [200, 140], [260, 20],
  ];
  for (const [x, y] of coords) {
    scrambled.push(makeRectPath(x, y, 35, 35));
  }
  const banded = optimizeStickerCutLayerWithStats(scrambled, [10, 10], TOOLPATH_PRESETS.banded.options);
  assert.ok(
    banded.backFeedMm < banded.baselineBackFeedMm * 0.35,
    `Banded backFeedMm (${banded.backFeedMm.toFixed(1)}) should be much smaller than baseline (${banded.baselineBackFeedMm.toFixed(1)})`
  );
  assert.ok(banded.travelMm < banded.baselineTravelMm * 0.5, 'Banded travelMm should cut >50% vs scrambled');
});
