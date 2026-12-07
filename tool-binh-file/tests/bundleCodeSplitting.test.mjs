/**
 * Vite 8 / Rolldown Vendor Code-Splitting, Lazy 3D Isolation, and Static pdfjs-dist Export Verification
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

import { VENDOR_CODE_SPLITTING_GROUPS as laravelGroups } from '../vite.config.js';
import { VENDOR_CODE_SPLITTING_GROUPS as vercelGroups } from '../vite.vercel.config.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const VITE_CONFIG_PATH = path.join(ROOT, 'vite.config.js');
const VITE_VERCEL_CONFIG_PATH = path.join(ROOT, 'vite.vercel.config.js');
const DIELINE_STUDIO_PATH = path.join(ROOT, 'resources', 'js', 'components', 'DielineStudio.jsx');
const BOX_3D_VIEWER_PATH = path.join(ROOT, 'resources', 'js', 'components', 'Box3DViewer.jsx');
const RASTER_EXPORTER_PATH = path.join(ROOT, 'resources', 'js', 'engine', 'rasterSheetExporter.js');
const MANIFEST_PATH = path.join(ROOT, 'public', 'build', 'manifest.json');

const EXPECTED_VENDOR_NAMES = [
  'vendor-react',
  'vendor-three',
  'vendor-pdfjs',
  'vendor-pdflib',
  'vendor-vdp',
];

function matchVendorGroup(groups, moduleId) {
  const sorted = [...groups].sort((a, b) => (b.priority || 0) - (a.priority || 0));
  for (const group of sorted) {
    if (group.test instanceof RegExp && group.test.test(moduleId)) {
      return group.name;
    }
    if (typeof group.test === 'function' && group.test(moduleId)) {
      return group.name;
    }
    if (typeof group.test === 'string' && moduleId.includes(group.test)) {
      return group.name;
    }
  }
  return null;
}

test('vite.config.js and vite.vercel.config.js both define identical Vite 8 Rolldown codeSplitting vendor groups', () => {
  const viteSrc = fs.readFileSync(VITE_CONFIG_PATH, 'utf8');
  const vercelSrc = fs.readFileSync(VITE_VERCEL_CONFIG_PATH, 'utf8');

  for (const [label, src, groups] of [
    ['vite.config.js', viteSrc, laravelGroups],
    ['vite.vercel.config.js', vercelSrc, vercelGroups],
  ]) {
    assert.match(src, /rolldownOptions\s*:\s*\{/, `${label} must configure build.rolldownOptions`);
    assert.match(src, /codeSplitting\s*:\s*\{/, `${label} must configure output.codeSplitting`);
    assert.ok(Array.isArray(groups), `${label} must export VENDOR_CODE_SPLITTING_GROUPS array`);

    const groupNames = groups.map((g) => g.name);
    for (const expectedName of EXPECTED_VENDOR_NAMES) {
      assert.ok(groupNames.includes(expectedName), `${label} missing vendor chunk group: ${expectedName}`);
    }

    // Verify cross-platform matching (POSIX `/` and Windows `\`)
    for (const sep of ['/', '\\']) {
      const nm = (pkg) => `C:${sep}app${sep}node_modules${sep}${pkg}${sep}index.js`;
      assert.equal(matchVendorGroup(groups, nm('three')), 'vendor-three', `${label} three match (${sep})`);
      assert.equal(matchVendorGroup(groups, nm('pdfjs-dist')), 'vendor-pdfjs', `${label} pdfjs-dist match (${sep})`);
      assert.equal(matchVendorGroup(groups, nm('pdf-lib')), 'vendor-pdflib', `${label} pdf-lib match (${sep})`);
      assert.equal(
        matchVendorGroup(groups, `C:${sep}app${sep}node_modules${sep}@pdf-lib${sep}fontkit${sep}index.js`),
        'vendor-pdflib',
        `${label} @pdf-lib/fontkit match (${sep})`
      );
      assert.equal(matchVendorGroup(groups, nm('qrcode')), 'vendor-vdp', `${label} qrcode match (${sep})`);
      assert.equal(
        matchVendorGroup(groups, nm('read-excel-file')),
        'vendor-vdp',
        `${label} read-excel-file match (${sep})`
      );
      assert.equal(matchVendorGroup(groups, nm('react')), 'vendor-react', `${label} react match (${sep})`);
      assert.equal(matchVendorGroup(groups, nm('react-dom')), 'vendor-react', `${label} react-dom match (${sep})`);
    }
  }
});

test('DielineStudio.jsx lazy-loads Box3DViewer via React.lazy + Suspense, keeps material constants, and has zero #146C53 tokens', () => {
  const dielineSrc = fs.readFileSync(DIELINE_STUDIO_PATH, 'utf8');
  const box3dSrc = fs.readFileSync(BOX_3D_VIEWER_PATH, 'utf8');

  // Must NOT statically import ./Box3DViewer
  assert.doesNotMatch(
    dielineSrc,
    /^\s*import\s+[^;]*from\s+['"]\.\/Box3DViewer(?:\.jsx)?['"]/m,
    'DielineStudio.jsx must not statically import ./Box3DViewer'
  );

  // Must lazy-load Box3DViewer via React.lazy(() => import('./Box3DViewer'))
  assert.match(
    dielineSrc,
    /const\s+Box3DViewer\s*=\s*React\.lazy\(\s*\(\)\s*=>\s*import\(\s*['"]\.\/Box3DViewer['"]\s*\)\s*\)/,
    'DielineStudio.jsx must declare const Box3DViewer = React.lazy(() => import(\'./Box3DViewer\'))'
  );

  // Must wrap <Box3DViewer ... /> inside <React.Suspense fallback={...Đang tải mô hình 3D...}>
  assert.match(
    dielineSrc,
    /<React\.Suspense\s+fallback=\{[\s\S]*?Đang tải mô hình 3D\.\.\.[\s\S]*?\}>[\s\S]*?<Box3DViewer[\s\S]*?\/>[\s\S]*?<\/React\.Suspense>/,
    'DielineStudio.jsx must wrap <Box3DViewer /> inside <React.Suspense> with Vietnamese 3D loading fallback'
  );

  // Both Box3DViewer.jsx and DielineStudio.jsx export/define PAPER_MATERIALS & FINISH_MODES
  assert.match(box3dSrc, /export\s+const\s+PAPER_MATERIALS\s*=\s*\{/);
  assert.match(box3dSrc, /export\s+const\s+FINISH_MODES\s*=\s*\{/);
  assert.match(dielineSrc, /export\s+const\s+PAPER_MATERIALS\s*=\s*\{/);
  assert.match(dielineSrc, /export\s+const\s+FINISH_MODES\s*=\s*\{/);

  for (const key of ['ivory', 'bristol', 'duplex', 'kraft', 'matteBlack']) {
    assert.match(dielineSrc, new RegExp(`\\b${key}\\s*:\\s*\\{`), `PAPER_MATERIALS missing ${key}`);
  }
  for (const mode of ['standard', 'matte', 'gloss', 'foilGold', 'foilSilver']) {
    assert.match(dielineSrc, new RegExp(`\\b${mode}\\s*:\\s*\\{`), `FINISH_MODES missing ${mode}`);
  }

  // Zero legacy #146C53 tokens; unified #087F5B brand green
  assert.doesNotMatch(
    dielineSrc,
    /#146c53/i,
    'DielineStudio.jsx must have zero legacy #146C53 tokens'
  );
  assert.ok(dielineSrc.includes('#087F5B'), 'DielineStudio.jsx must use unified #087F5B token');
});

test('rasterSheetExporter.js uses static top-level pdfjs-dist import (zero dynamic import) and preserves all exports', () => {
  const exporterSrc = fs.readFileSync(RASTER_EXPORTER_PATH, 'utf8');

  assert.match(
    exporterSrc,
    /^\s*import\s+\*\s+as\s+pdfjsLib\s+from\s+['"]pdfjs-dist['"]\s*;/m,
    'rasterSheetExporter.js must statically import * as pdfjsLib from pdfjs-dist at top level'
  );
  assert.doesNotMatch(
    exporterSrc,
    /import\s*\(\s*['"]pdfjs-dist/,
    'rasterSheetExporter.js must not contain dynamic import(\'pdfjs-dist\')'
  );

  // Live ESM export verification
  assert.deepEqual(RASTER_DPI_OPTIONS, [150, 300, 600]);
  assert.equal(typeof estimateRasterMemoryMb, 'function');
  assert.equal(typeof buildStoreZip, 'function');
  assert.equal(typeof exportPdfBytesAsRaster, 'function');
  assert.ok(estimateRasterMemoryMb(297, 420, 300) > 65);
});

test('built Vite manifest isolates vendor-three strictly behind lazy 3D chunks and shrinks entry app chunk', () => {
  assert.ok(fs.existsSync(MANIFEST_PATH), 'public/build/manifest.json must exist after build');
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));

  const appEntry = manifest['resources/js/app.jsx'];
  assert.ok(appEntry && appEntry.isEntry === true, 'resources/js/app.jsx must be the main entry in manifest.json');

  // Verify entry app-*.js file size dropped dramatically from the old 3.55 MB monolith (< 1.1 MB)
  const appAssetPath = path.join(ROOT, 'public', 'build', appEntry.file);
  assert.ok(fs.existsSync(appAssetPath), `Entry asset ${appEntry.file} must exist on disk`);
  const appSizeKb = fs.statSync(appAssetPath).size / 1024;
  assert.ok(
    appSizeKb < 1100,
    `Expected split entry chunk app-*.js < 1100 KiB (was ~3548 kB monolith), got ${appSizeKb.toFixed(2)} KiB`
  );

  // Locate all 5 vendor chunks in manifest
  const manifestEntries = Object.entries(manifest);
  for (const vendorName of EXPECTED_VENDOR_NAMES) {
    const found = manifestEntries.find(([, v]) => v?.name === vendorName || v?.file?.includes(`/${vendorName}-`));
    assert.ok(found, `Manifest must contain emitted chunk for ${vendorName}`);
  }

  // CRITICAL: vendor-three must NEVER be in app.jsx static imports or 2D DielineStudio static imports!
  const appStaticImports = appEntry.imports || [];
  assert.equal(
    appStaticImports.some((imp) => imp.includes('vendor-three')),
    false,
    `app.jsx entry chunk must NOT eagerly import vendor-three (imports: ${appStaticImports.join(', ')})`
  );

  const dielineEntry = manifest['resources/js/components/DielineStudio.jsx'];
  assert.ok(dielineEntry, 'DielineStudio.jsx chunk must exist in manifest');
  assert.equal(
    (dielineEntry.imports || []).some((imp) => imp.includes('vendor-three')),
    false,
    '2D DielineStudio chunk must NOT eagerly import vendor-three before 3D mode is mounted'
  );
  assert.ok(
    (dielineEntry.dynamicImports || []).includes('resources/js/components/Box3DViewer.jsx'),
    'DielineStudio chunk must dynamically import Box3DViewer.jsx'
  );

  // Every chunk that imports vendor-three must be a lazy dynamic entry (Box3DViewer / Book3DViewer)
  const threeKey = manifestEntries.find(([, v]) => v?.name === 'vendor-three')?.[0];
  assert.ok(threeKey, 'vendor-three key must exist in manifest');

  const threeImporters = manifestEntries.filter(([, v]) => (v?.imports || []).includes(threeKey));
  assert.ok(threeImporters.length >= 1, 'At least Box3DViewer must import vendor-three');
  for (const [importerKey, importerVal] of threeImporters) {
    assert.equal(
      importerVal.isDynamicEntry,
      true,
      `Importer of vendor-three (${importerKey}) must be a lazy dynamic entry`
    );
    assert.match(
      importerKey,
      /(?:Box3DViewer|Book3DViewer)\.jsx$/,
      `vendor-three must only be imported by 3D viewer chunks, found: ${importerKey}`
    );
  }
});
