import test from 'node:test';
import assert from 'node:assert/strict';
import {
  optimizeStickerCutLayer,
  optimizeStickerCutLayerWithStats,
  estimateStickerRapidSeconds,
  TOOLPATH_PRESETS,
} from '../resources/js/engine/stickerCutToolpath.js';
import {
  getSheetCutSvgPaths,
  buildSheetCutSvgMm,
  buildSheetCutDxfMm,
} from '../resources/js/engine/productionPackageExporter.js';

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

test('160-sticker sheet with collinear Y-bands completes fast (< 500 ms) in both banded & fastest presets', () => {
  const paths = [];
  for (let r = 0; r < 16; r++) {
    for (let c = 0; c < 10; c++) {
      // Exact same Y per row — previously triggered O(R^3) hang in buildNeighbors
      paths.push(makeRectPath(15 + c * 30, 15 + r * 22, 24, 18));
    }
  }
  assert.equal(paths.length, 160);
  for (const presetKey of ['banded', 'fastest']) {
    const t0 = performance.now();
    const res = optimizeStickerCutLayerWithStats(paths, [10, 10], TOOLPATH_PRESETS[presetKey].options);
    const elapsedMs = performance.now() - t0;
    assert.equal(res.paths.length, 160);
    assert.ok(
      elapsedMs < 500,
      `[${presetKey}] 160 stickers took ${elapsedMs.toFixed(1)} ms (must be < 500 ms)`
    );
  }
});

test('Preview, CameraCut SVG, and DXF stay 100% synced for original vs banded toolpathPreset', () => {
  const sheet = {
    widthMm: 200,
    heightMm: 100,
    pontMarks: [{ cx: 5, cy: 5, size: 5, type: 'circle5mm' }],
    stickerCutPaths: [
      {
        kind: 'poly',
        closed: true,
        beziersMm: makeRectPath(130, 20, 20, 20).commands,
      },
      {
        kind: 'poly',
        closed: true,
        beziersMm: makeRectPath(6, 20, 20, 20).commands,
      },
    ],
  };

  // Original preset: must preserve X=130 -> X=6 across Preview, SVG, and DXF
  const prevOrig = getSheetCutSvgPaths(sheet, 'kiss_cut', 'original');
  const svgOrig = buildSheetCutSvgMm(sheet, { knifeRole: 'kiss_cut', toolpathPreset: 'original' }).svgText;
  const dxfOrig = buildSheetCutDxfMm(sheet, { knifeRole: 'kiss_cut', toolpathPreset: 'original' }).dxfText;
  assert.match(prevOrig[0].d, /^M 130\.0000 /);
  assert.ok(svgOrig.indexOf('M 130.0000') < svgOrig.indexOf('M 6.0000'), 'SVG original must keep X=130 before X=6');
  assert.ok(dxfOrig.indexOf('130.0000') < dxfOrig.indexOf('6.0000'), 'DXF original must keep X=130 before X=6');

  // Banded preset: must optimize to X=6 -> X=130 across Preview, SVG, and DXF
  const prevBand = getSheetCutSvgPaths(sheet, 'kiss_cut', 'banded');
  const svgBand = buildSheetCutSvgMm(sheet, { knifeRole: 'kiss_cut', toolpathPreset: 'banded' }).svgText;
  const dxfBand = buildSheetCutDxfMm(sheet, { knifeRole: 'kiss_cut', toolpathPreset: 'banded' }).dxfText;
  assert.match(prevBand[0].d, /^M (6|26)\.0000 /);
  assert.ok(svgBand.indexOf('20.0000') < svgBand.indexOf('130.0000'), 'SVG banded must cut X=6 sticker before X=130');
  assert.ok(dxfBand.indexOf('6.0000') < dxfBand.indexOf('130.0000'), 'DXF banded must cut X=6 sticker before X=130');
});
