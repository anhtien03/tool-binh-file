import {desktop,saveFile} from './desktopExport.js';
/**
 * PrintKit — Preset JSON Import/Export & Merge Portability
 *
 * Schema-versioned JSON envelope for backing up, sharing, validating,
 * sanitizing, and merging PrintKit imposition / sticker presets.
 */

export const PRESET_SCHEMA_VERSION = 1;

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_PRESET_NAME_LEN = 120;
const MAX_SETTINGS_KEYS = 200;

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isSafePrimitive(value) {
  if (value === null) return true;
  const t = typeof value;
  if (t === 'string' || t === 'boolean') return true;
  if (t === 'number') return Number.isFinite(value);
  return false;
}

function sanitizeSettingsObject(rawSettings, warnings, presetLabel) {
  const clean = Object.create(null);
  let strippedCount = 0;
  let keyCount = 0;

  for (const key of Object.keys(rawSettings)) {
    if (UNSAFE_KEYS.has(key)) {
      strippedCount++;
      continue;
    }
    if (keyCount >= MAX_SETTINGS_KEYS) {
      strippedCount++;
      continue;
    }
    const val = rawSettings[key];
    if (isSafePrimitive(val)) {
      clean[key] = val;
      keyCount++;
    } else if (Array.isArray(val) && val.every(isSafePrimitive)) {
      clean[key] = [...val];
      keyCount++;
    } else {
      strippedCount++;
    }
  }

  if (strippedCount > 0 && Array.isArray(warnings)) {
    warnings.push(`Preset "${presetLabel}": stripped ${strippedCount} unsafe or unsupported setting field(s).`);
  }

  return { ...clean };
}

function sanitizePresetRecord(rawPreset, index, warnings) {
  if (!isPlainObject(rawPreset)) {
    warnings?.push(`Preset at index ${index} is not an object and was skipped.`);
    return null;
  }

  const rawName = typeof rawPreset.name === 'string' ? rawPreset.name.trim() : '';
  if (!rawName) {
    warnings?.push(`Preset at index ${index} is missing a valid name and was skipped.`);
    return null;
  }

  const name = rawName.length > MAX_PRESET_NAME_LEN
    ? rawName.slice(0, MAX_PRESET_NAME_LEN)
    : rawName;

  if (!isPlainObject(rawPreset.settings)) {
    warnings?.push(`Preset "${name}" is missing a valid settings object and was skipped.`);
    return null;
  }

  const extraTopLevelKeys = Object.keys(rawPreset).filter(
    (k) => k !== 'name' && k !== 'savedAt' && k !== 'settings'
  );
  if (extraTopLevelKeys.length > 0 && Array.isArray(warnings)) {
    warnings.push(`Preset "${name}": stripped ${extraTopLevelKeys.length} unrecognized top-level field(s).`);
  }

  const savedAt = typeof rawPreset.savedAt === 'string' && rawPreset.savedAt.trim()
    ? rawPreset.savedAt.trim()
    : new Date().toISOString();

  const settings = sanitizeSettingsObject(rawPreset.settings, warnings, name);

  return {
    name,
    savedAt,
    settings,
  };
}

function sanitizeMeta(meta) {
  if (!isPlainObject(meta)) return {};
  const clean = {};
  for (const key of Object.keys(meta)) {
    if (UNSAFE_KEYS.has(key)) continue;
    if (isSafePrimitive(meta[key])) {
      clean[key] = meta[key];
    }
  }
  return clean;
}

/**
 * Serialize presets into a versioned JSON string.
 *
 * @param {Array<{ name: string, savedAt?: string, settings: Record<string, any> }>} presets
 * @param {Record<string, any>} [meta={}]
 * @returns {string}
 */
export function exportPresetsToJsonString(presets, meta = {}) {
  const list = Array.isArray(presets) ? presets : [];
  const sanitized = [];
  for (let i = 0; i < list.length; i++) {
    const clean = sanitizePresetRecord(list[i], i, null);
    if (clean) sanitized.push(clean);
  }

  const payload = {
    schemaVersion: PRESET_SCHEMA_VERSION,
    app: 'PrintKit',
    exportedAt: new Date().toISOString(),
    meta: sanitizeMeta(meta),
    presets: sanitized,
  };

  return JSON.stringify(payload, null, 2);
}

/**
 * Trigger a browser download of presets as a `.json` file.
 *
 * @param {Array} presets
 * @param {string} [filename='printkit-presets.json']
 * @param {Record<string, any>} [meta={}]
 * @returns {{ filename: string, json: string, count: number }}
 */
export function downloadPresetsJson(presets, filename = 'printkit-presets.json', meta = {}) {
  const safeFilename = typeof filename === 'string' && filename.trim()
    ? (filename.trim().endsWith('.json') ? filename.trim() : `${filename.trim()}.json`)
    : 'printkit-presets.json';

  const json = exportPresetsToJsonString(presets, meta);
  if(desktop)return saveFile(safeFilename,new Blob([json]),{kind:'settings'});
  const count = Array.isArray(presets) ? presets.length : 0;

  if (typeof document !== 'undefined' && typeof URL !== 'undefined') {
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = safeFilename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  return { filename: safeFilename, json, count };
}

/**
 * Parse and validate an imported preset JSON string, stripping unsafe fields.
 *
 * @param {string} jsonText
 * @returns {{ ok: boolean, presets: Array, warnings: string[], error: string | null }}
 */
export function parsePresetsJsonString(jsonText) {
  if (typeof jsonText !== 'string' || !jsonText.trim()) {
    return {
      ok: false,
      presets: [],
      warnings: [],
      error: 'Input JSON text is empty or not a string.',
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return {
      ok: false,
      presets: [],
      warnings: [],
      error: `Invalid JSON syntax: ${err?.message || 'parse failed'}`,
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      presets: [],
      warnings: [],
      error: 'Preset file root must be a JSON object.',
    };
  }

  if (parsed.schemaVersion !== PRESET_SCHEMA_VERSION) {
    return {
      ok: false,
      presets: [],
      warnings: [],
      error: `Unsupported or missing schemaVersion (expected ${PRESET_SCHEMA_VERSION}, got ${String(parsed.schemaVersion)}).`,
    };
  }

  if (!Array.isArray(parsed.presets)) {
    return {
      ok: false,
      presets: [],
      warnings: [],
      error: 'Preset file is missing a valid "presets" array.',
    };
  }

  const warnings = [];
  const byName = new Map();

  for (let i = 0; i < parsed.presets.length; i++) {
    const clean = sanitizePresetRecord(parsed.presets[i], i, warnings);
    if (!clean) continue;
    if (byName.has(clean.name)) {
      warnings.push(`Duplicate preset "${clean.name}" found in import; keeping the latest entry.`);
    }
    byName.set(clean.name, clean);
  }

  const validPresets = Array.from(byName.values());
  if (parsed.presets.length > 0 && validPresets.length === 0) {
    return {
      ok: false,
      presets: [],
      warnings,
      error: 'No valid preset records were found in the imported file.',
    };
  }

  return {
    ok: true,
    presets: validPresets,
    warnings,
    error: null,
  };
}

/**
 * Merge imported presets into existing presets.
 *
 * @param {Array} existingPresets
 * @param {Array} importedPresets
 * @param {'merge'|'replace'} [mode='merge']
 * @returns {{ merged: Array, addedCount: number, updatedCount: number }}
 */
export function mergeImportedPresets(existingPresets, importedPresets, mode = 'merge') {
  const existing = Array.isArray(existingPresets) ? existingPresets : [];
  const imported = Array.isArray(importedPresets) ? importedPresets : [];

  const existingNames = new Set(
    existing.filter((p) => p && typeof p.name === 'string').map((p) => p.name)
  );

  let addedCount = 0;
  let updatedCount = 0;

  if (mode === 'replace') {
    const dedup = new Map();
    for (let i = 0; i < imported.length; i++) {
      const clean = sanitizePresetRecord(imported[i], i, null);
      if (!clean) continue;
      if (!dedup.has(clean.name)) {
        if (existingNames.has(clean.name)) {
          updatedCount++;
        } else {
          addedCount++;
        }
      }
      dedup.set(clean.name, clean);
    }
    return {
      merged: Array.from(dedup.values()),
      addedCount,
      updatedCount,
    };
  }

  // Default: 'merge' — preserve existing presets and update/append imported ones by name
  const merged = existing.map((p) => ({ ...p, settings: p?.settings ? { ...p.settings } : {} }));
  const indexByName = new Map();
  merged.forEach((p, idx) => {
    if (p && typeof p.name === 'string') {
      indexByName.set(p.name, idx);
    }
  });

  for (let i = 0; i < imported.length; i++) {
    const clean = sanitizePresetRecord(imported[i], i, null);
    if (!clean) continue;
    if (indexByName.has(clean.name)) {
      merged[indexByName.get(clean.name)] = clean;
      updatedCount++;
    } else {
      indexByName.set(clean.name, merged.length);
      merged.push(clean);
      addedCount++;
    }
  }

  return {
    merged,
    addedCount,
    updatedCount,
  };
}
