import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStickerSheetPreflight } from '../resources/js/engine/stickerSheetPreflight.js';
import { makeSheet } from './phase9Sheet.mjs';

test('Preflight keeps first tied gap and mark intrusion across placement groups', () => {
  const [r] = buildStickerSheetPreflight(makeSheet(560));
  assert.equal(r.cutGap.mm, 4);
  assert.equal(r.bleedGap.mm, 2);
  assert.equal(r.cutGap.label, 'Tem #1 và #2');
  assert.equal(r.markGap.mm, 0);
  assert.ok(r.issues.some(i => i.code === 'REG_MARK_INTRUSION'));
});

test('Preflight respects rotated cross-group collision and edits between checks', () => {
  const plan = makeSheet(50);
  const items = plan.checkpoint.batchPlan.impositionPlan.sheets[0].placements;
  const saved = items[49].rigidMatrixMm;
  items[49].rigidMatrixMm = [0,1,-1,0,11,10];
  const [r] = buildStickerSheetPreflight(plan);
  assert.equal(r.cutGap.mm, 0);
  assert.equal(r.cutGap.label, 'Tem #1 và #50');
  items[49].rigidMatrixMm = saved;
  delete plan.jobs[0].productionGeometry.bleedTargetMm;
  const [after] = buildStickerSheetPreflight(plan);
  assert.equal(after.bleedGap, null);
  assert.equal(after.cutGap.mm, 4);
});

test('Preflight checks cut and bleed independently for missing and touching shapes', () => {
  const plan = makeSheet(40);
  delete plan.jobs[0].productionGeometry.cutTargetMm;
  plan.checkpoint.batchPlan.impositionPlan.sheets[0].placements[39].rigidMatrixMm = [1,0,0,1,10,20];
  const [r] = buildStickerSheetPreflight(plan);
  assert.equal(r.cutGap, null);
  assert.equal(r.bleedGap.mm, 0);
  assert.equal(r.bleedGap.label, 'Tem #1 và #40');
});
