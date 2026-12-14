import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStickerPreflightReport } from '../resources/js/engine/stickerSheetPreflight.js';
import { evaluateProductionBleedSafetyH22 } from '../resources/js/engine/productionBleedSafetyH22.js';

const rect = (x, y, w, h) => ({
  closed: true,
  beziersMm: [
    { type: 'M', to: [x, y] }, { type: 'L', to: [x + w, y] },
    { type: 'L', to: [x + w, y + h] }, { type: 'L', to: [x, y + h] }, { type: 'Z' },
  ],
});

function checkSheet(secondX, quietZoneRectsMm = []) {
  const jobId = 'sticker';
  const job = {
    jobId,
    productionGeometry: {
      cutTargetMm: rect(0, 0, 16, 16),
      bleedTargetMm: rect(-2, -2, 20, 20),
    },
  };
  const sheet = {
    widthMm: 100, heightMm: 80, templateId: 'sheet',
    placements: [20, secondX].map((x, index) => ({
      jobId, placementId: `p${index + 1}`, rigidMatrixMm: [1, 0, 0, 1, x, 25],
    })),
  };
  const validation = evaluateProductionBleedSafetyH22({
    templateId: sheet.templateId, sheet, jobMap: new Map([[jobId, job]]),
    bleedPolicy: 'allow_overlap', bleedOverlapConfirmed: true, bleedOverlapJustification: 'Vùng giấy bỏ',
  });
  const batch = { impositionPlan: { sheets: [sheet] }, validation: { valid: validation.valid, templates: [validation] } };
  return buildStickerPreflightReport({
    supported: validation.valid,
    ...(validation.valid ? { checkpoint: { batchPlan: batch } } : { rejectedBatch: batch }),
    warnings: validation.warnings,
    unsupportedReasons: validation.valid ? [] : [validation.errors[0].message],
    jobs: [job], previewPlan: { sheets: [{ quietZoneRectsMm }] },
  });
}

test('bleed in the waste area gives one reminder at the overlap and leaves export available', () => {
  const report = checkSheet(39);
  assert.equal(report.blocking, false);
  assert.equal(report.issues.length, 1);
  const [issue] = report.issues;
  assert.equal(issue.severity, 'info');
  assert.deepEqual(issue.locations[0].focus, { xMm: 37, yMm: 23, wMm: 1, hMm: 20 });
  assert.equal(issue.locations[0].sheetIndex, 0);
});

test('unsafe bleed and cut spacing retain exact locations on the rejected sheet', () => {
  const report = checkSheet(37);
  assert.equal(report.blocking, true);
  assert.ok(report.issues.some(({ code, locations }) => code === 'CUT_GAP_VIOLATION' && locations.length === 1));
  assert.ok(report.issues.some(({ code, locations }) => code === 'BLEED_INTRUDES_NEIGHBOR_CUT' && locations.every(({ focus }) => focus.wMm <= 1)));
  assert.equal(report.issues.some(({ code }) => code === 'BLEED_OVERLAP_ACCEPTED'), false);
});

test('intrusion into a registration mark zone blocks export and points at the hit', () => {
  const report = checkSheet(48, [{ x: 17, y: 22, w: 4, h: 4, corner: 'TL' }]);
  assert.equal(report.blocking, true);
  const issue = report.issues.find(({ code }) => code === 'REG_MARK_INTRUSION');
  assert.deepEqual(issue.locations[0].focus, { xMm: 18, yMm: 23, wMm: 3, hMm: 3 });
});

test('repeated samples use their own rotation and report the source sample number in job messages', () => {
  const jobId = 'P2-JOB-abcd-2-ef1234';
  const jobs = [
    { jobId: 'P1-JOB-abcd-1-ef1234' },
    { jobId, productionGeometry: { cutTargetMm: rect(0, 0, 16, 8) } },
  ];
  const sheet = {
    widthMm: 80, heightMm: 60,
    placements: [
      { jobId, placementId: 'p1', rigidMatrixMm: [1, 0, 0, 1, 10, 10] },
      { jobId, placementId: 'p2', rigidMatrixMm: [0, 1, -1, 0, 40, 10] },
    ],
  };
  const report = buildStickerPreflightReport({
    supported: true,
    jobs,
    checkpoint: { batchPlan: { impositionPlan: { sheets: [sheet] } } },
    warnings: [`Job ${jobId} không đạt kiểm định hình học`],
  });
  assert.equal(report.sheets[0].cutGap.mm, 6);
  assert.deepEqual(report.sheets[0].cutGap.focus, { xMm: 10, yMm: 10, wMm: 30, hMm: 16 });
  assert.equal(report.issues[0].detail, 'Mẫu #2 không đạt kiểm định hình học');
  assert.match(report.issues[0].raw, /P2-JOB-/);
});

test('BLEED_WIDTH ignores harmless concave pocket fill (min >= target) and only warns when bleed is deficient', () => {
  const mkPlan = (minDistMm, maxDistMm, underDeviationMm = 0) => ({
    supported: true,
    uiParams: { bleedOutsetMm: 2 },
    jobs: [
      {
        jobId: 'J1',
        bleedConfig: { bleedOffsetMm: 2 },
        productionGeometry: { cutTargetMm: rect(0, 0, 20, 20), bleedTargetMm: rect(-2, -2, 24, 24) },
        validation: {
          geometryValidation: {
            bleedStatus: 'WARNING',
            metrics: { minDistMm, maxDistMm, underDeviationMm },
          },
        },
      },
    ],
    checkpoint: {
      batchPlan: {
        impositionPlan: {
          sheets: [
            { widthMm: 80, heightMm: 80, placements: [{ jobId: 'J1', placementId: 'p1', rigidMatrixMm: [1, 0, 0, 1, 20, 20] }] },
          ],
        },
      },
    },
  });

  // Concave pocket fill (e.g. scalloped Bakery sticker): minDistMm=2.0, maxDistMm=2.55 -> no warning
  const okReport = buildStickerPreflightReport(mkPlan(2.0, 2.55, 0));
  assert.equal(okReport.issues.some((i) => i.code === 'BLEED_WIDTH'), false);

  // Genuinely thin bleed: minDistMm=1.45 < 1.85 -> must warn
  const thinReport = buildStickerPreflightReport(mkPlan(1.45, 2.0, 0.55));
  assert.equal(thinReport.issues.some((i) => i.code === 'BLEED_WIDTH'), true);
});

test('high_spare_overrun is hidden on auto-fill/default qty and shown as calm info when explicit order qty is entered', () => {
  const mkJobCheckPlan = ({ requestedTotal, stickerAutoFillSheet = false }) => ({
    supported: true,
    uiParams: { stickerAutoFillSheet },
    jobs: [{ jobId: 'J1' }, { jobId: 'J2' }],
    summary: { requestedTotal },
    checkpoint: { batchPlan: { impositionPlan: { sheets: [] } } },
    previewPlan: {
      jobChecks: [
        {
          id: 'high_spare_overrun',
          level: 'warn',
          title: 'Nhãn dự phòng / dư cao (+2954 tem, +14770%)',
          detail: 'Đặt 20 → In 2974 (+2954 nhãn dự phòng). Kiểm tra lại số lượng đặt hoặc phương án ghép N-Up.',
        },
      ],
    },
  });

  // Auto-fill or default 1-per-model -> hidden
  assert.equal(buildStickerPreflightReport(mkJobCheckPlan({ requestedTotal: 2, stickerAutoFillSheet: false })).issues.length, 0);
  assert.equal(buildStickerPreflightReport(mkJobCheckPlan({ requestedTotal: 100, stickerAutoFillSheet: true })).issues.length, 0);

  // Explicit order quantity (50 > 2 models, not auto-fill) -> calm info reminder without +14770%
  const explicitReport = buildStickerPreflightReport(mkJobCheckPlan({ requestedTotal: 50, stickerAutoFillSheet: false }));
  assert.equal(explicitReport.issues.length, 1);
  assert.equal(explicitReport.issues[0].severity, 'info');
  assert.doesNotMatch(explicitReport.issues[0].title, /%/);
});
