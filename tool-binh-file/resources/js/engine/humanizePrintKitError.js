/**
 * Humanizes technical PrintKit engine errors, preflight warnings, and status codes
 * into friendly Vietnamese operator copy with one-click recovery actions,
 * while preserving the raw technical message for collapsible diagnostics.
 */

function stripInternalPrintKitTokens(text) {
  if (!text) return '';
  return String(text)
    .replace(/\bTPL-[A-Z0-9_-]+::[A-Z0-9_-]+#(\d+)\b/g, 'Tem #$1')
    .replace(/\bJOB-[A-Z0-9_-]+#(\d+)\b/g, 'Tem #$1')
    .replace(/\bTPL-[A-Z0-9_-]+::[A-Z0-9_-]+\b/g, 'Bài in')
    .replace(/\bTPL-[A-Z0-9_-]+\b/g, 'Bài in')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Convert a raw PrintKit technical message into an operator-friendly structure.
 *
 * @param {string|Error|unknown} rawMessage
 * @param {{ gutterMm?: number, bleedMm?: number }} [context]
 * @returns {{
 *   title: string,
 *   detail: string,
 *   severity: 'error' | 'warning' | 'info',
 *   code: string,
 *   raw: string,
 *   actions: Array<{ id: string, label: string, payload: Record<string, any> }>
 * }}
 */
export function humanizePrintKitMessage(rawMessage, context = {}) {
  const raw =
    typeof rawMessage === 'string'
      ? rawMessage
      : rawMessage && typeof rawMessage === 'object' && 'message' in rawMessage
        ? String(rawMessage.message || '')
        : String(rawMessage ?? '');

  // 1. Strict BLEED clearance violated
  if (/strict\s+BLEED\s+clearance\s+violated|BLEED_STRICT_VIOLATION/i.test(raw)) {
    const neededGapMm = Math.max(2, Math.round(Number(context?.bleedMm || 1.5) * 2 * 10) / 10);
    return {
      title: 'Vùng tràn nền giữa các tem đang chạm nhau',
      detail: `Khe hở hiện tại nhỏ hơn tổng tràn nền 2 bên (${neededGapMm} mm). Bạn có thể tự tăng khe bế hoặc cho phép dùng chung tràn nền ở vùng rác.`,
      severity: 'error',
      code: 'BLEED_STRICT_VIOLATION',
      raw,
      actions: [
        {
          id: 'auto_increase_gap',
          label: `Tự tăng khe bế lên ${neededGapMm} mm`,
          payload: { gapMm: neededGapMm },
        },
        {
          id: 'allow_bleed_overlap',
          label: 'Cho phép chồng tràn nền vùng rác',
          payload: {},
        },
      ],
    };
  }

  // 2. Bleed overlap policy not confirmed
  if (/BLEED_OVERLAP_UNVERIFIED|POLICY_NOT_CONFIRMED/i.test(raw)) {
    return {
      title: 'Cần xác nhận tem cùng màu nền',
      detail: 'Xác nhận các tem có cùng nền để cho phép vùng tràn nền chạm nhau tại phần giấy bỏ.',
      severity: 'warning',
      code: 'BLEED_OVERLAP_UNVERIFIED',
      raw,
      actions: [
        {
          id: 'confirm_bleed_overlap',
          label: 'Xác nhận cùng màu nền & tiếp tục',
          payload: {},
        },
      ],
    };
  }

  // 2b. Bleed overlap accepted under color-unverified policy (informational Vietnamese warning)
  if (/POLICY_ACCEPTED_COLOR_UNVERIFIED|GEOMETRY_SAFE_COLOR_UNVERIFIED/i.test(raw)) {
    const pairMatch = raw.match(/(\d+)\s+BLEED\s+overlap\s+pair/i);
    const areaMatch = raw.match(/\(([\d.]+)\s*mm²\)/i);
    const pairText = pairMatch ? `${pairMatch[1]} cặp tem` : 'một số cặp tem';
    const areaText = areaMatch ? ` (${Number(areaMatch[1]).toFixed(2)} mm²)` : '';
    return {
      title: 'Vùng tràn nền giao nhau nhẹ trong mức an toàn',
      detail: `${pairText} có phần tràn nền (bleed) chạm nhẹ ở vùng giấy bỏ${areaText}. Đường bế vẫn an toàn; kiểm tra nhanh màu nền các tem kế nhau trước khi in.`,
      severity: 'warning',
      code: 'BLEED_OVERLAP_ACCEPTED',
      raw,
      actions: [],
    };
  }

  // 3. Bleed or cut intrudes into neighbor CUT interior
  if (/intrudes\s+into\s+CUT\s+interior|CUT_COLLISION/i.test(raw)) {
    return {
      title: 'Tràn nền hoặc đường cắt đang lấn sang tem kế bên',
      detail: 'In ngay có thể bị lem màu sang tem cạnh. Hãy tăng khe bế an toàn.',
      severity: 'error',
      code: 'CUT_COLLISION',
      raw,
      actions: [
        {
          id: 'auto_increase_gap',
          label: 'Tăng khe bế an toàn (+1.5 mm)',
          payload: { deltaMm: 1.5 },
        },
      ],
    };
  }

  // 4. Multi-page PDF pages not yet extracted / BLEED Ready
  if (/BLEED\s*Ready|Bóc tách tất cả/i.test(raw)) {
    return {
      title: 'Cần bóc tách đường bế trước khi dàn trang',
      detail: 'Một số trang chưa có đường bế vector sẵn sàng.',
      severity: 'warning',
      code: 'PAGES_NOT_EXTRACTED',
      raw,
      actions: [
        {
          id: 'auto_extract_all',
          label: 'Tự động bóc tách & chuyển ngay',
          payload: {},
        },
      ],
    };
  }

  // 5. Fallback: strip internal template/job IDs while keeping raw intact
  const cleaned = stripInternalPrintKitTokens(raw);
  const isErrorLike = /\b(error|block|blocked|failed|fatal|invalid)\b|lỗi|không thể/i.test(raw);

  return {
    title: cleaned ? 'Cần kiểm tra lại thông số in' : 'Thông báo hệ thống',
    detail: cleaned || 'Vui lòng kiểm tra lại cấu hình hiện tại.',
    severity: !cleaned ? 'info' : isErrorLike ? 'error' : 'warning',
    code: 'GENERIC_MESSAGE',
    raw,
    actions: [],
  };
}

/**
 * Format an internal validation/preflight status into a friendly Vietnamese badge.
 *
 * @param {string} status
 * @param {Record<string, any>} [metrics]
 * @returns {{ label: string, sublabel: string, tone: 'success' | 'warning' | 'error' }}
 */
export function formatFriendlyStatusBadge(status, metrics = {}) {
  const norm = String(status || '').trim().toUpperCase();

  if (norm === 'PASS' || norm === 'READY') {
    return {
      label: 'Chuẩn bế chính xác',
      sublabel: 'Đường cắt khớp 100% với bản xem trước',
      tone: 'success',
    };
  }

  if (norm === 'WARNING') {
    return {
      label: 'Sẵn sàng xuất (có lưu ý)',
      sublabel: 'Kiểm tra nhanh cảnh báo bên dưới trước khi in',
      tone: 'warning',
    };
  }

  if (norm === 'BLOCK' || norm === 'ERROR') {
    return {
      label: 'Cần điều chỉnh thông số',
      sublabel: 'Chọn nút sửa nhanh bên dưới để tiếp tục',
      tone: 'error',
    };
  }

  return {
    label: 'Đang kiểm tra thông số',
    sublabel: 'Hệ thống đang xác thực dữ liệu dàn trang',
    tone: 'warning',
  };
}
