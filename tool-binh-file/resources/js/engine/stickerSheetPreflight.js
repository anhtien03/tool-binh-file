import { flattenContourToPointsMm } from './clipper2GeometryEngine.js';
import { applyRigidMatrixMm } from './batchImpositionAdapter.js';
import { exactDisjointPolygonDistanceMm, polygonsInteriorOverlap } from './productionBleedSafetyH22.js';
import { humanizePrintKitMessage } from './humanizePrintKitError.js';

function bounds(poly) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of poly) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return { minX, maxX, minY, maxY };
}

function rectangle(x, y, w, h) {
  const poly = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  return { poly, bounds: bounds(poly) };
}

function sheetContour(localPoints, matrix) {
  if (localPoints.length < 3) return null;
  const poly = localPoints.map((point) => applyRigidMatrixMm(matrix, point));
  return { poly, bounds: bounds(poly) };
}

function focusOf(...items) {
  const b = bounds(items.flatMap(({ bounds: a }) => [[a.minX, a.minY], [a.maxX, a.maxY]]));
  return { xMm: b.minX, yMm: b.minY, wMm: b.maxX - b.minX, hMm: b.maxY - b.minY };
}

function regionFocus(region) {
  if (!region || ![region.minX, region.minY, region.maxX, region.maxY].every(Number.isFinite)) return null;
  return { xMm: region.minX, yMm: region.minY, wMm: region.maxX - region.minX, hMm: region.maxY - region.minY };
}

// A separation along either axis is a lower bound on the Euclidean gap.
function cannotImprove(x, y, gap) {
  return gap && (gap.mm === 0 || x.minX - y.maxX >= gap.mm || y.minX - x.maxX >= gap.mm ||
    x.minY - y.maxY >= gap.mm || y.minY - x.maxY >= gap.mm);
}

function closer(current, a, b, edgeCache, first, second) {
  const x = a.bounds;
  const y = b.bounds;
  if (cannotImprove(x, y, current)) return current;
  if (current && Math.hypot(
    Math.max(0, x.minX - y.maxX, y.minX - x.maxX),
    Math.max(0, x.minY - y.maxY, y.minY - x.maxY),
  ) >= current.mm) return current;
  const mm = polygonsInteriorOverlap(a.poly, x, b.poly, y) ? 0 : exactDisjointPolygonDistanceMm(a.poly, b.poly, edgeCache);
  if (current && !(mm < current.mm)) return current;
  const label = second === undefined ? first : `Tem #${first} và #${second}`;
  return { mm, label, focus: focusOf(a, b) };
}

// Keep the original traversal order so ties select the same pair in the UI.
const GROUP_SIZE = 16;
function groupBounds(placements) {
  const groups = [];
  for (let i = 0; i < placements.length; i++) {
    if (i % GROUP_SIZE === 0) groups.push({ minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
    const box = groups[groups.length - 1];
    for (const shape of [placements[i].cut, placements[i].bleed]) {
      if (!shape) continue;
      const b = shape.bounds;
      box.minX = Math.min(box.minX, b.minX);
      box.minY = Math.min(box.minY, b.minY);
      box.maxX = Math.max(box.maxX, b.maxX);
      box.maxY = Math.max(box.maxY, b.maxY);
    }
  }
  return groups;
}

export function buildStickerSheetPreflight(plan) {
  const batch = plan?.checkpoint?.batchPlan || plan?.rejectedBatch;
  if (!batch?.impositionPlan?.sheets?.length) return [];
  const jobs = new Map((plan.jobs || []).map((job) => [job.jobId, job]));
  const localPointsByJob = new Map();
  return batch.impositionPlan.sheets.map((sheet, sheetIndex) => {
    const placements = sheet.placements.map((placement, index) => {
      const { jobId, rigidMatrixMm } = placement;
      if (!localPointsByJob.has(jobId)) {
        const geometry = jobs.get(jobId)?.productionGeometry;
        // Rotation and translation preserve the 0.01 mm flattening tolerance.
        localPointsByJob.set(jobId, {
          cut: flattenContourToPointsMm(geometry?.cutTargetMm, 0.01),
          bleed: flattenContourToPointsMm(geometry?.bleedTargetMm, 0.01),
        });
      }
      const local = localPointsByJob.get(jobId);
      return {
        ...placement, number: index + 1,
        cut: sheetContour(local.cut, rigidMatrixMm),
        bleed: sheetContour(local.bleed, rigidMatrixMm),
      };
    });
    const byId = new Map(placements.map((placement) => [placement.placementId, placement]));
    const zones = (plan.previewPlan?.sheets?.[sheetIndex]?.quietZoneRectsMm || []).map((zone) => ({
      ...rectangle(zone.x, zone.y, zone.w, zone.h), corner: zone.corner,
    }));
    const groups = groupBounds(placements);
    const edgeCache = new WeakMap();
    let cutGap = null;
    let bleedGap = null;
    let markGap = null;
    const issues = [];
    const outside = [];
    const markHits = [];
    const toleranceMm = 0.01;
    for (let i = 0; i < placements.length; i++) {
      const a = placements[i];
      if (a.cut) {
        const { minX, minY, maxX, maxY } = a.cut.bounds;
        if (minX < -toleranceMm || minY < -toleranceMm ||
            maxX > sheet.widthMm + toleranceMm || maxY > sheet.heightMm + toleranceMm) {
          outside.push({ label: `Tem #${a.number}`, focus: focusOf(a.cut) });
        }
      }
      for (let start = 0; start < i; start += GROUP_SIZE) {
        const box = groups[start / GROUP_SIZE];
        const checkCut = a.cut && !cannotImprove(a.cut.bounds, box, cutGap);
        const checkBleed = a.bleed && !cannotImprove(a.bleed.bounds, box, bleedGap);
        if (!checkCut && !checkBleed) continue;
        const end = Math.min(i, start + GROUP_SIZE);
        for (let j = start; j < end; j++) {
          const b = placements[j];
          if (checkCut && b.cut) cutGap = closer(cutGap, a.cut, b.cut, edgeCache, b.number, a.number);
          if (checkBleed && b.bleed) bleedGap = closer(bleedGap, a.bleed, b.bleed, edgeCache, b.number, a.number);
        }
      }
      const art = a.bleed || a.cut;
      if (art) for (const zone of zones) {
        const label = `Tem #${a.number} · bon ${zone.corner || ''}`.trim();
        markGap = closer(markGap, art, zone, edgeCache, label);
        const hit = polygonsInteriorOverlap(art.poly, art.bounds, zone.poly, zone.bounds) ? art
          : a.cut && a.cut !== art && polygonsInteriorOverlap(a.cut.poly, a.cut.bounds, zone.poly, zone.bounds) ? a.cut : null;
        if (hit) {
          markHits.push({
            label,
            focus: regionFocus({
              minX: Math.max(hit.bounds.minX, zone.bounds.minX), minY: Math.max(hit.bounds.minY, zone.bounds.minY),
              maxX: Math.min(hit.bounds.maxX, zone.bounds.maxX), maxY: Math.min(hit.bounds.maxY, zone.bounds.maxY),
            }),
          });
        }
      }
    }
    if (outside.length) issues.push({
      code: 'CUT_OUTSIDE_SHEET', severity: 'error', title: 'Đường bế vượt mép giấy',
      detail: `${outside.length} tem có đường bế nằm ngoài khổ tờ.`, locations: outside,
    });
    if (markHits.length) issues.push({
      code: 'REG_MARK_INTRUSION', severity: 'error', title: 'Tem lấn vùng đọc bon',
      detail: 'Dời tem hoặc chỉnh vùng bon để máy dò được dấu định vị.', locations: markHits,
    });
    const validation = batch.validation?.templates?.find((item) => item.templateId === sheet.templateId);
    for (const error of validation?.errors || []) {
      const ids = error.pair || [error.sourcePlacementId, error.targetPlacementId, error.placementId];
      const affected = ids.map((id) => byId.get(id)).filter(Boolean);
      const geometry = affected.map(({ cut, bleed }) => cut || bleed).filter(Boolean);
      const location = {
        label: affected.map(({ number }) => `Tem #${number}`).join(' · '),
        focus: regionFocus(error.region) || (geometry.length ? focusOf(...geometry) : null),
      };
      issues.push({
        ...humanizePrintKitMessage(error.message, {
          bleedMm: plan.uiParams?.bleedOutsetMm,
          gutterMm: plan.uiParams?.cutGapMm,
          measuredCutGapMm: cutGap?.mm,
          jobs: plan.jobs,
        }),
        code: error.code, severity: 'error', locations: location.focus ? [location] : [],
      });
    }
    const overlapRegions = (validation?.overlapRegions || []).flatMap(({ pair, areaMm2, region }) => {
      const [a, b] = pair.map((id) => byId.get(id));
      if (!a?.bleed || !b?.bleed) return [];
      return [{ label: `Tem #${a.number} và #${b.number}`, areaMm2, focus: regionFocus(region) || focusOf(a.bleed, b.bleed) }];
    });
    const bleedNotes = [...new Set(placements.map((p) => p.jobId))].flatMap((id) => {
      const job = jobs.get(id);
      const check = job?.validation?.geometryValidation;
      const first = placements.find((p) => p.jobId === id);
      if (!first?.cut || !['WARNING', 'FAIL'].includes(check?.bleedStatus)) return [];
      if (check.bleedStatus === 'WARNING') {
        const targetMm = Number(job?.bleedConfig?.bleedOffsetMm ?? plan.uiParams?.bleedOutsetMm ?? 0);
        const minMm = Number(check.metrics?.minDistMm);
        const underMm = Number(
          check.bleedDiagnostics?.[0]?.underDeviationMm ?? check.metrics?.underDeviationMm ?? 0
        );
        // Ignore harmless concave-pocket fill where bleed is >= target (only warn when bleed is actually thin/deficient)
        if (targetMm > 0 && Number.isFinite(minMm) && minMm >= targetMm - 0.15 && !(underMm > 0.05)) {
          return [];
        }
      }
      return [{
        label: `Tem #${first.number}`,
        focus: focusOf(first.bleed || first.cut),
        minMm: check.metrics?.minDistMm,
        maxMm: check.metrics?.maxDistMm,
      }];
    });
    const overlapCount = validation?.bleedOverlapPairCount || 0;
    const touching = bleedGap && bleedGap.mm < 0.0001;
    if ((overlapCount || touching) && validation?.valid) issues.push({
      code: 'BLEED_OVERLAP_ACCEPTED', severity: 'info', title: 'Bleed chạm ở vùng giấy bỏ',
      count: overlapCount, detail: 'Kiểm tra màu ở mép các tem cạnh nhau.',
      locations: overlapRegions.length ? overlapRegions : touching ? [bleedGap] : [],
    });
    if (bleedNotes.length) issues.push({
      code: 'BLEED_WIDTH', severity: 'warning', title: 'Bleed mỏng hơn mức cài đặt',
      detail: `${bleedNotes.length} mẫu có đoạn bleed mỏng hơn mức cài đặt, dễ lộ mép trắng khi bế.`, locations: bleedNotes,
    });
    return {
      cutGap, bleedGap, markGap, overlapRegions, bleedNotes, overlapCount, issues,
      count: placements.length, sheetIndex, widthMm: sheet.widthMm, heightMm: sheet.heightMm,
    };
  });
}

export function buildStickerPreflightReport(plan) {
  if (!plan) return null;
  const context = { gutterMm: plan.uiParams?.cutGapMm, bleedMm: plan.uiParams?.bleedOutsetMm, jobs: plan.jobs };
  const sheets = buildStickerSheetPreflight(plan);
  const grouped = new Map();
  const append = (issue, sheetIndex) => {
    const key = issue.code === 'GENERIC_MESSAGE' ? `${issue.code}:${issue.detail}` : issue.code;
    const prior = grouped.get(key);
    const locations = (issue.locations || []).map((location) => ({ ...location, sheetIndex }));
    if (prior) {
      prior.locations.push(...locations);
      if (issue.count) prior.count = (prior.count || 0) + issue.count;
      if (prior.severity !== 'error' && issue.severity === 'error') prior.severity = 'error';
      return;
    }
    grouped.set(key, { ...issue, key, locations });
  };
  for (const sheet of sheets) for (const issue of sheet.issues) append(issue, sheet.sheetIndex);
  for (const check of plan.previewPlan?.jobChecks || []) {
    if (check.level !== 'warn') continue;
    if (check.id === 'high_spare_overrun') {
      const reqFromDetail = Number(String(check.detail || '').match(/Đặt\s+(\d+)/i)?.[1]) || 0;
      const reqTotal =
        Number(plan.summary?.requestedTotal) ||
        Number(plan.wasteMetrics?.requestedTotal) ||
        Number(plan.previewPlan?.summary?.totalNeededItems) ||
        reqFromDetail;
      const modelCount = Math.max(1, plan.jobs?.length || plan.previewPlan?.sheets?.length || 1);
      const isDefaultAutoFill =
        Boolean(plan.completeSetFill) ||
        plan.uiParams?.stickerAutoFillSheet === true ||
        (reqTotal > 0 && reqTotal <= modelCount);
      if (isDefaultAutoFill) continue;
      const spareMatch = String(check.title || '').match(/\+(\d+)\s*tem/i);
      const cleanTitle = spareMatch ? `Dư ${spareMatch[1]} tem để lấp đầy tờ` : 'Có tem dư lấp đầy tờ';
      const cleanDetail = String(check.detail || '').replace(
        /Kiểm tra lại số lượng đặt hoặc phương án ghép N-Up\.?/i,
        'Lấp đầy tờ không tốn thêm giấy; có thể ghép nhiều mẫu chung tờ nếu muốn tiết kiệm giấy hơn.'
      );
      append({ code: check.id, severity: 'info', title: cleanTitle, detail: cleanDetail });
      continue;
    }
    if (check.id === 'low_2dao_cut_gap' && (grouped.has('CUT_COLLISION') || grouped.has('CUT_GAP_VIOLATION'))) continue;
    append({ code: check.id, severity: 'warning', title: check.title, detail: check.detail });
  }
  for (const [severity, messages] of [
    ['error', plan.supported ? [] : plan.unsupportedReasons],
    ['warning', plan.warnings],
  ]) {
    for (const raw of new Set(messages || [])) {
      if (severity === 'warning' && /^Boong\s+"[^"]+"\s+được ánh xạ sang bộ boong/i.test(raw)) continue;
      const issue = humanizePrintKitMessage(raw, context);
      if (grouped.has(issue.code)) continue;
      append({ ...issue, severity: severity === 'error' ? 'error' : issue.severity === 'info' ? 'info' : 'warning' });
    }
  }
  if (!plan.supported && ![...grouped.values()].some((issue) => issue.severity === 'error')) {
    append({ code: 'PLAN_UNAVAILABLE', severity: 'error', title: 'Chưa có bài bình để xuất' });
  }
  // Deduplicate cascading errors from the same root cause:
  // If bleed already intrudes into a neighbor CUT (or CUTs collide/violate gap), don't double-count BLEED_STRICT_VIOLATION.
  if (
    grouped.has('BLEED_STRICT_VIOLATION') &&
    (grouped.has('BLEED_INTRUDES_NEIGHBOR_CUT') || grouped.has('CUT_COLLISION') || grouped.has('CUT_GAP_VIOLATION'))
  ) {
    grouped.delete('BLEED_STRICT_VIOLATION');
  }
  const rank = { error: 0, warning: 1, info: 2 };
  const issues = [...grouped.values()].sort((a, b) => rank[a.severity] - rank[b.severity]);
  return { sheets, issues, blocking: issues.some(({ severity }) => severity === 'error') };
}

export function getStickerArtworkDpi(page) {
  const canvas = page?.cleanArtworkCanvas;
  const size = page?.sourceSizeMm;
  if (!(canvas?.width > 0 && canvas?.height > 0 && size?.w > 0 && size?.h > 0)) return null;
  return Math.min(canvas.width / size.w, canvas.height / size.h) * 25.4;
}
