/**
 * Phase 1 Item 3 — Raster PNG/JPG DPI Export, Preset JSON Portability, and PWA Packaging Tests
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  RASTER_DPI_OPTIONS,
  estimateRasterMemoryMb,
  buildStoreZip,
  exportPdfBytesAsRaster,
} from '../resources/js/engine/rasterSheetExporter.js';

import {
  PRESET_SCHEMA_VERSION,
  exportPresetsToJsonString,
  downloadPresetsJson,
  parsePresetsJsonString,
  mergeImportedPresets,
} from '../resources/js/engine/presetPortability.js';

const ROOT = path.resolve(import.meta.dirname, '..');

test('RASTER_DPI_OPTIONS exposes standard print DPI tiers [150, 300, 600]', () => {
  assert.deepEqual(RASTER_DPI_OPTIONS, [150, 300, 600]);
  assert.equal(typeof exportPdfBytesAsRaster, 'function');
});

test('estimateRasterMemoryMb computes RGBA MiB accurately and handles invalid inputs', () => {
  assert.equal(estimateRasterMemoryMb(0, 420, 300), 0);
  assert.equal(estimateRasterMemoryMb(297, -10, 300), 0);
  assert.equal(estimateRasterMemoryMb(297, 420, 0), 0);
  assert.equal(estimateRasterMemoryMb(NaN, 420, 300), 0);

  // A3 (297 x 420 mm) at 300 DPI: ~3508 x 4961 x 4 bytes ≈ 66.39 MB
  const a3At300 = estimateRasterMemoryMb(297, 420, 300);
  assert.ok(a3At300 > 65 && a3At300 < 68, `Expected A3@300DPI ~66.4 MB, got ${a3At300}`);

  // A3 at 600 DPI: ~4x 300 DPI ≈ 265.5 MB (> 200 MB warning threshold)
  const a3At600 = estimateRasterMemoryMb(297, 420, 600);
  assert.ok(a3At600 > 260 && a3At600 < 270, `Expected A3@600DPI ~265.5 MB, got ${a3At600}`);
  assert.ok(a3At600 > 200, 'A3 at 600 DPI should exceed 200 MB warning threshold');
});

test('buildStoreZip produces a valid store-mode ZIP archive with PK headers, entries, and EOCD', () => {
  const payloadA = new TextEncoder().encode('PrintKit sheet page 1 content');
  const payloadB = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

  const zipBytes = buildStoreZip([
    { name: 'sheet_page-01_300dpi.txt', bytes: payloadA },
    { name: 'sheet_page-02_300dpi.png', bytes: payloadB },
  ]);

  assert.ok(zipBytes instanceof Uint8Array);
  assert.ok(zipBytes.length > payloadA.length + payloadB.length + 22);

  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);

  // Verify Local File Header 1 signature: PK\x03\x04
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint16(8, true), 0, 'Compression method must be 0 (store)');

  // Walk both local entries and verify exact names & payloads
  const decoder = new TextDecoder();
  let offset = 0;
  const extracted = [];

  for (let i = 0; i < 2; i++) {
    assert.equal(view.getUint32(offset, true), 0x04034b50);
    const compSize = view.getUint32(offset + 18, true);
    const uncompSize = view.getUint32(offset + 22, true);
    assert.equal(compSize, uncompSize);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const name = decoder.decode(zipBytes.subarray(nameStart, nameStart + nameLen));
    const dataStart = nameStart + nameLen + extraLen;
    const data = zipBytes.subarray(dataStart, dataStart + compSize);
    extracted.push({ name, data });
    offset = dataStart + compSize;
  }

  assert.equal(extracted[0].name, 'sheet_page-01_300dpi.txt');
  assert.deepEqual(extracted[0].data, payloadA);
  assert.equal(extracted[1].name, 'sheet_page-02_300dpi.png');
  assert.deepEqual(extracted[1].data, payloadB);

  // Verify Central Directory signature at current offset: PK\x01\x02
  assert.equal(view.getUint32(offset, true), 0x02014b50);

  // Verify EOCD signature at end of archive: PK\x05\x06
  const eocdOffset = zipBytes.length - 22;
  assert.equal(view.getUint32(eocdOffset, true), 0x06054b50);
  assert.equal(view.getUint16(eocdOffset + 8, true), 2);
  assert.equal(view.getUint16(eocdOffset + 10, true), 2);
  assert.equal(view.getUint32(eocdOffset + 16, true), offset);
});

test('exportPresetsToJsonString and parsePresetsJsonString round-trip valid presets cleanly', () => {
  const samplePresets = [
    {
      name: 'Decal A3 3mm',
      savedAt: '2026-01-15T10:00:00.000Z',
      settings: {
        paperSizeKey: 'A3',
        marginTop: 10,
        marginIncludesMarks: true,
        gutterX: 3,
        gutterY: 3,
        stickerLayout: 'optimal',
      },
    },
    {
      name: 'D320x330 CutContour',
      savedAt: '2026-01-16T12:30:00.000Z',
      settings: {
        paperSizeKey: 'D320x330',
        requireSpotCutContour: true,
        showSlugLine: true,
      },
    },
  ];

  const json = exportPresetsToJsonString(samplePresets, { source: 'unit-test' });
  const raw = JSON.parse(json);
  assert.equal(raw.schemaVersion, PRESET_SCHEMA_VERSION);
  assert.equal(raw.app, 'PrintKit');
  assert.equal(raw.meta.source, 'unit-test');
  assert.equal(raw.presets.length, 2);

  const parsed = parsePresetsJsonString(json);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.error, null);
  assert.equal(parsed.warnings.length, 0);
  assert.equal(parsed.presets.length, 2);
  assert.equal(parsed.presets[0].name, 'Decal A3 3mm');
  assert.equal(parsed.presets[0].settings.paperSizeKey, 'A3');
  assert.equal(parsed.presets[1].name, 'D320x330 CutContour');

  // downloadPresetsJson works safely in Node (no DOM)
  const dl = downloadPresetsJson(samplePresets, 'my-presets');
  assert.equal(dl.filename, 'my-presets.json');
  assert.equal(dl.count, 2);
});

test('parsePresetsJsonString rejects malformed inputs and strips unsafe fields', () => {
  // Malformed JSON
  const badSyntax = parsePresetsJsonString('{not-valid-json');
  assert.equal(badSyntax.ok, false);
  assert.ok(badSyntax.error);

  // Empty string
  const emptyRes = parsePresetsJsonString('   ');
  assert.equal(emptyRes.ok, false);

  // Wrong schemaVersion
  const badSchema = parsePresetsJsonString(JSON.stringify({ schemaVersion: 99, presets: [] }));
  assert.equal(badSchema.ok, false);
  assert.match(badSchema.error, /schemaVersion/i);

  // Missing presets array
  const noArray = parsePresetsJsonString(JSON.stringify({ schemaVersion: 1, presets: {} }));
  assert.equal(noArray.ok, false);

  // Prototype pollution & unsafe fields stripped with warnings
  const unsafeJson = `{
    "schemaVersion": 1,
    "presets": [
      {
        "name": "Safe Preset",
        "savedAt": "2026-01-01T00:00:00.000Z",
        "evilTopLevel": "drop-me",
        "settings": {
          "paperSizeKey": "SRA3",
          "__proto__": { "polluted": true },
          "constructor": "bad",
          "nestedBad": { "a": 1 },
          "gutterX": 4
        }
      },
      { "name": "", "settings": {} },
      {
        "name": "Safe Preset",
        "settings": { "paperSizeKey": "A3", "gutterX": 2 }
      }
    ]
  }`;

  const res = parsePresetsJsonString(unsafeJson);
  assert.equal(res.ok, true);
  assert.equal(res.presets.length, 1);
  assert.equal(res.presets[0].name, 'Safe Preset');
  assert.equal(res.presets[0].settings.paperSizeKey, 'A3');
  assert.equal(res.presets[0].settings.gutterX, 2);
  assert.equal(({}).polluted, undefined, 'Object.prototype must not be polluted');
  assert.equal('evilTopLevel' in res.presets[0], false);
  assert.equal('nestedBad' in res.presets[0].settings, false);
  assert.ok(res.warnings.length >= 2, 'Expected warnings for stripped fields / skipped / duplicate');
});

test('mergeImportedPresets supports merge and replace modes with accurate counts', () => {
  const existing = [
    { name: 'A3 Standard', savedAt: '2026-01-01T00:00:00Z', settings: { paperSizeKey: 'A3', gutterX: 2 } },
    { name: 'SRA3 Card', savedAt: '2026-01-02T00:00:00Z', settings: { paperSizeKey: 'SRA3', gutterX: 3 } },
  ];
  const imported = [
    { name: 'SRA3 Card', savedAt: '2026-02-01T00:00:00Z', settings: { paperSizeKey: 'SRA3', gutterX: 5 } },
    { name: 'D320x330 Roll', savedAt: '2026-02-02T00:00:00Z', settings: { paperSizeKey: 'D320x330', gutterX: 4 } },
  ];

  const mergedRes = mergeImportedPresets(existing, imported, 'merge');
  assert.equal(mergedRes.addedCount, 1);
  assert.equal(mergedRes.updatedCount, 1);
  assert.equal(mergedRes.merged.length, 3);
  assert.equal(mergedRes.merged[0].name, 'A3 Standard');
  assert.equal(mergedRes.merged[1].settings.gutterX, 5);
  assert.equal(mergedRes.merged[2].name, 'D320x330 Roll');

  const replacedRes = mergeImportedPresets(existing, imported, 'replace');
  assert.equal(replacedRes.addedCount, 1);
  assert.equal(replacedRes.updatedCount, 1);
  assert.equal(replacedRes.merged.length, 2);
  assert.deepEqual(replacedRes.merged.map((p) => p.name), ['SRA3 Card', 'D320x330 Roll']);
});

test('PWA manifest.webmanifest, icons, sw.js, welcome.blade.php, and app.jsx are valid', () => {
  // 1. manifest.webmanifest
  const manifestPath = path.join(ROOT, 'public', 'manifest.webmanifest');
  assert.ok(fs.existsSync(manifestPath), 'public/manifest.webmanifest must exist');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.name, 'PrintKit — Bình trang & Chế bản');
  assert.equal(manifest.short_name, 'PrintKit');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.theme_color, '#0f172a');
  assert.equal(manifest.background_color, '#0f172a');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
  assert.ok(manifest.icons.some((i) => i.sizes === '192x192' && i.src === '/icon-192.png'));
  assert.ok(manifest.icons.some((i) => i.sizes === '512x512' && i.src === '/icon-512.png'));

  // 2. Icons exist and have valid PNG magic header
  const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (const iconName of ['icon-192.png', 'icon-512.png']) {
    const iconPath = path.join(ROOT, 'public', iconName);
    assert.ok(fs.existsSync(iconPath), `public/${iconName} must exist`);
    const buf = fs.readFileSync(iconPath);
    assert.ok(buf.length > 100, `public/${iconName} should be non-empty`);
    assert.deepEqual(buf.subarray(0, 8), pngMagic, `public/${iconName} must have PNG header`);
  }

  // 3. Service worker sw.js exists, parses as valid JS, and implements caching strategies
  const swPath = path.join(ROOT, 'public', 'sw.js');
  assert.ok(fs.existsSync(swPath), 'public/sw.js must exist');
  const swSource = fs.readFileSync(swPath, 'utf8');
  assert.doesNotThrow(() => new Function(swSource), 'sw.js must be valid JavaScript');
  assert.match(swSource, /\/api\//, 'sw.js must handle /api/* Network-Only');
  assert.match(swSource, /\/build\//, 'sw.js must handle /build/* Cache-First');
  assert.match(swSource, /\/fonts\//, 'sw.js must handle /fonts/* Cache-First');
  assert.match(swSource, /\/pdf\.worker\.mjs/, 'sw.js must handle /pdf.worker.mjs Cache-First');
  assert.match(swSource, /request\.mode\s*===\s*'navigate'/, 'sw.js must handle HTML navigation Network-First');

  // 4. welcome.blade.php includes manifest link and theme-color meta
  const bladeSource = fs.readFileSync(path.join(ROOT, 'resources', 'views', 'welcome.blade.php'), 'utf8');
  assert.match(bladeSource, /<link\s+rel="manifest"\s+href="\/manifest\.webmanifest"/);
  assert.match(bladeSource, /<meta\s+name="theme-color"\s+content="#0f172a"/);

  // 5. app.jsx registers /sw.js in production
  const appSource = fs.readFileSync(path.join(ROOT, 'resources', 'js', 'app.jsx'), 'utf8');
  assert.match(appSource, /import\.meta\.env\.PROD/);
  assert.match(appSource, /'serviceWorker'\s+in\s+navigator/);
  assert.match(appSource, /register\('\/sw\.js'\)/);
});
