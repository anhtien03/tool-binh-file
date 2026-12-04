import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  humanizePrintKitMessage,
  formatFriendlyStatusBadge,
} from '../resources/js/engine/humanizePrintKitError.js';

const ROOT = path.resolve(import.meta.dirname, '..');

test('humanizePrintKitMessage handles strict BLEED clearance violated / BLEED_STRICT_VIOLATION', () => {
  const res1 = humanizePrintKitMessage(
    'strict BLEED clearance violated between TPL-STICKER-V1-P1::JOB-001#1 and #2',
    { bleedMm: 1.5, gutterMm: 2 }
  );
  assert.equal(res1.title, 'Vùng tràn nền giữa các tem đang chạm nhau');
  assert.equal(
    res1.detail,
    'Khe hở hiện tại nhỏ hơn tổng tràn nền 2 bên (3 mm). Bạn có thể tự tăng khe bế hoặc cho phép dùng chung tràn nền ở vùng rác.'
  );
  assert.equal(res1.severity, 'error');
  assert.equal(res1.code, 'BLEED_STRICT_VIOLATION');
  assert.match(res1.raw, /strict BLEED clearance violated/);
  assert.deepEqual(res1.actions, [
    { id: 'auto_increase_gap', label: 'Tự tăng khe bế lên 3 mm', payload: { gapMm: 3 } },
    { id: 'allow_bleed_overlap', label: 'Cho phép chồng tràn nền vùng rác', payload: {} },
  ]);

  // Custom bleedMm = 2.25 -> neededGapMm = 4.5
  const res2 = humanizePrintKitMessage('BLEED_STRICT_VIOLATION', { bleedMm: 2.25 });
  assert.equal(res2.actions[0].payload.gapMm, 4.5);
  assert.equal(res2.actions[0].label, 'Tự tăng khe bế lên 4.5 mm');

  // Minimum clamp to 2 mm when bleedMm is very small (e.g. 0.5 -> 1.0 -> clamped to 2)
  const res3 = humanizePrintKitMessage('BLEED_STRICT_VIOLATION', { bleedMm: 0.5 });
  assert.equal(res3.actions[0].payload.gapMm, 2);
});

test('humanizePrintKitMessage handles BLEED_OVERLAP_UNVERIFIED / POLICY_NOT_CONFIRMED', () => {
  for (const raw of ['BLEED_OVERLAP_UNVERIFIED: user confirmation needed', 'POLICY_NOT_CONFIRMED']) {
    const res = humanizePrintKitMessage(raw);
    assert.equal(res.title, 'Cần xác nhận tem cùng màu nền');
    assert.equal(
      res.detail,
      'Xác nhận các tem có cùng nền để cho phép vùng tràn nền chạm nhau tại phần giấy bỏ.'
    );
    assert.equal(res.severity, 'warning');
    assert.equal(res.raw, raw);
    assert.deepEqual(res.actions, [
      { id: 'confirm_bleed_overlap', label: 'Xác nhận cùng màu nền & tiếp tục', payload: {} },
    ]);
  }
});

test('humanizePrintKitMessage handles intrudes into CUT interior / CUT_COLLISION', () => {
  for (const raw of [
    'TPL-STICKER-V1-P1::JOB-001#1 bleed intrudes into CUT interior of #2',
    'CUT_COLLISION detected on sheet 1',
  ]) {
    const res = humanizePrintKitMessage(raw);
    assert.equal(res.title, 'Tràn nền hoặc đường cắt đang lấn sang tem kế bên');
    assert.equal(res.detail, 'In ngay có thể bị lem màu sang tem cạnh. Hãy tăng khe bế an toàn.');
    assert.equal(res.severity, 'error');
    assert.equal(res.raw, raw);
    assert.deepEqual(res.actions, [
      { id: 'auto_increase_gap', label: 'Tăng khe bế an toàn (+1.5 mm)', payload: { deltaMm: 1.5 } },
    ]);
  }
});

test('humanizePrintKitMessage handles BLEED Ready / Bóc tách tất cả', () => {
  for (const raw of [
    'Chưa có trang nào đạt BLEED Ready. Hãy bấm "Bóc tách tất cả (4 trang)".',
    'Trang 2 chưa đạt BLEED Ready',
    'Vui lòng bấm Bóc tách tất cả trước khi tiếp tục',
  ]) {
    const res = humanizePrintKitMessage(raw);
    assert.equal(res.title, 'Cần bóc tách đường bế trước khi dàn trang');
    assert.equal(res.detail, 'Một số trang chưa có đường bế vector sẵn sàng.');
    assert.equal(res.severity, 'warning');
    assert.equal(res.raw, raw);
    assert.deepEqual(res.actions, [
      { id: 'auto_extract_all', label: 'Tự động bóc tách & chuyển ngay', payload: {} },
    ]);
  }
});

test('humanizePrintKitMessage fallback strips internal template/job tokens and preserves raw', () => {
  const raw = 'Cảnh báo lệch biên tại TPL-STICKER-V1-P1::JOB-001#1 thuộc TPL-STICKER-V1-P1';
  const res = humanizePrintKitMessage(raw);
  assert.equal(res.raw, raw);
  assert.ok(res.detail.includes('Tem #1'), `expected Tem #1 in detail: ${res.detail}`);
  assert.ok(res.detail.includes('Bài in'), `expected Bài in in detail: ${res.detail}`);
  assert.equal(res.detail.includes('TPL-STICKER-V1-P1'), false);
  assert.equal(res.detail.includes('JOB-001'), false);
  assert.ok(['error', 'warning', 'info'].includes(res.severity));
  assert.deepEqual(res.actions, []);
});

test('formatFriendlyStatusBadge maps PASS/READY, WARNING, BLOCK/ERROR accurately', () => {
  for (const st of ['PASS', 'READY', 'pass', 'ready']) {
    assert.deepEqual(formatFriendlyStatusBadge(st), {
      label: 'Chuẩn bế chính xác',
      sublabel: 'Đường cắt khớp 100% với bản xem trước',
      tone: 'success',
    });
  }

  assert.deepEqual(formatFriendlyStatusBadge('WARNING'), {
    label: 'Sẵn sàng xuất (có lưu ý)',
    sublabel: 'Kiểm tra nhanh cảnh báo bên dưới trước khi in',
    tone: 'warning',
  });

  for (const st of ['BLOCK', 'ERROR', 'block', 'error']) {
    assert.deepEqual(formatFriendlyStatusBadge(st), {
      label: 'Cần điều chỉnh thông số',
      sublabel: 'Chọn nút sửa nhanh bên dưới để tiếp tục',
      tone: 'error',
    });
  }
});

test('OptimizationProgressCard.jsx and app.css implement progress card & shimmer CSS contracts', () => {
  const cardSrc = fs.readFileSync(
    path.join(ROOT, 'resources/js/components/OptimizationProgressCard.jsx'),
    'utf8'
  );
  assert.match(cardSrc, /export default function OptimizationProgressCard\(/);
  assert.ok(cardSrc.includes('bg-blue-50/95'));
  assert.ok(cardSrc.includes('border-blue-200'));
  assert.ok(cardSrc.includes('shadow-lg'));
  assert.ok(cardSrc.includes('animate-spin'));
  assert.ok(cardSrc.includes('tabular-nums'));
  assert.ok(cardSrc.includes('pk-shimmer-bar'));
  assert.ok(cardSrc.includes('Hủy'));
  assert.ok(cardSrc.includes('Đang tối ưu bố cục dàn trang...'));

  const cssSrc = fs.readFileSync(path.join(ROOT, 'resources/css/app.css'), 'utf8');
  assert.match(cssSrc, /@keyframes\s+pk-shimmer\b/);
  assert.match(cssSrc, /\.pk-shimmer-bar\b/);
});

test('BleedAndContourStudio.jsx uses non-blocking OptimizationProgressCard and hides raw telemetry behind Chi tiết kỹ thuật', () => {
  const studioSrc = fs.readFileSync(
    path.join(ROOT, 'resources/js/components/BleedAndContourStudio.jsx'),
    'utf8'
  );
  assert.ok(studioSrc.includes("import OptimizationProgressCard from './OptimizationProgressCard'"));
  assert.ok(studioSrc.includes('<OptimizationProgressCard'));
  assert.equal(
    studioSrc.includes('fixed inset-0 z-50'),
    false,
    'Fullscreen blocking fixed inset-0 overlay must be removed'
  );
  assert.equal(
    studioSrc.includes('? Math.max(12, loadPct) : 92'),
    false,
    'Hardcoded 92% freeze must be removed'
  );
  assert.ok(studioSrc.includes('Đang đọc file & tách nền'));
  assert.ok(studioSrc.includes('Đang dò đường bế vector'));
  assert.ok(studioSrc.includes('Đang tạo bù xén an toàn'));
  assert.ok(studioSrc.includes('<details'));
  assert.ok(studioSrc.includes('Chi tiết kỹ thuật'));
  assert.equal(
    studioSrc.includes('BLEED Ready)'),
    false,
    'Raw "BLEED Ready)" operator label should be replaced with friendly Vietnamese'
  );
});
