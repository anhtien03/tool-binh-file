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

  // 4b. Contour geometry / DPI messages (friendly everyday Vietnamese)
  const contourFriendly = humanizeContourValidationIssue(raw);
  if (contourFriendly && contourFriendly.matched) {
    return {
      title: contourFriendly.title,
      detail: contourFriendly.text,
      severity: contourFriendly.severity,
      code: contourFriendly.code,
      raw,
      actions: [],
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

/**
 * Translate a raw contour/QA validation string (e.g. "Tem #14: CUT suy biến",
 * "dist(first,last) > 1e-4", "pHYs DPI", "tự giao", "chồng lấn") into plain,
 * non-jargon Vietnamese understood by any user or print operator.
 */
export function humanizeContourValidationIssue(rawMessage) {
  const raw = String(rawMessage || '').trim();
  if (!raw) {
    return { matched: false, key: '', stickerNum: null, title: '', text: '', actionKind: null, severity: 'info', code: 'EMPTY' };
  }

  const stickerMatch = raw.match(/(?:Tem|Sticker)\s*#?(\d+)/i);
  const stickerNum = stickerMatch ? Number(stickerMatch[1]) : null;
  const label = stickerNum ? `Mảnh/Tem #${stickerNum}` : 'Một chi tiết nhỏ';

  if (/pHYs\s*DPI|MISSING_EMBEDDED_DPI/i.test(raw)) {
    return {
      matched: true,
      key: 'dpi_default',
      stickerNum: null,
      title: 'Đang tính khổ in theo chuẩn 300 DPI',
      text: 'Ảnh chưa lưu sẵn khổ giấy — hệ thống đang tính theo chuẩn 300 DPI (bạn có thể đổi Rộng/Cao mm nếu muốn in cỡ khác).',
      actionKind: null,
      severity: 'info',
      code: 'MISSING_EMBEDDED_DPI',
      hideFromAlertBanner: true,
    };
  }

  if (/LOW_PRINT_DPI|DPI\s+thấp|<\s*150\s*DPI/i.test(raw)) {
    return {
      matched: true,
      key: 'low_dpi',
      stickerNum: null,
      title: 'Ảnh hơi thấp độ phân giải so với khổ in',
      text: 'Ảnh có thể hơi mờ nếu in khổ quá lớn — nên kiểm tra lại kích thước in (mm) hoặc dùng ảnh nét hơn.',
      actionKind: null,
      severity: 'warning',
      code: 'LOW_PRINT_DPI',
    };
  }

  if (/suy\s*biến|<\s*3\s*điểm|NaN\/Infinity/i.test(raw)) {
    return {
      matched: true,
      key: `degenerate_${stickerNum ?? 'any'}`,
      stickerNum,
      title: `${label} quá nhỏ, không thể bế cắt`,
      text: `${label} là chấm/nét quá bé (không đủ diện tích cho lưỡi dao bế). Bạn có thể bấm ẩn bỏ mảnh này hoặc tăng nhẹ thanh Lọc rác.`,
      actionKind: stickerNum ? 'hide_sticker' : 'increase_min_area',
      severity: 'warning',
      code: 'DEGENERATE_FRAGMENT',
    };
  }

  if (/không\s+khép\s+kín|dist\(first,\s*last\)|closed\s*!==\s*true/i.test(raw)) {
    return {
      matched: true,
      key: `unclosed_${stickerNum ?? 'any'}`,
      stickerNum,
      title: `Đường cắt ${stickerNum ? `Tem #${stickerNum}` : ''} đang bị hở nét`,
      text: `${stickerNum ? `Tem #${stickerNum}` : 'Một đường cắt'} là nét rời chưa khép kín vòng nên máy bế không cắt rời được. Hãy ẩn bỏ nếu là nét thừa.`,
      actionKind: stickerNum ? 'hide_sticker' : null,
      severity: 'warning',
      code: 'OPEN_CONTOUR',
    };
  }

  if (/tự\s*giao|self-intersection/i.test(raw)) {
    return {
      matched: true,
      key: `self_intersect_${stickerNum ?? 'any'}`,
      stickerNum,
      title: `Đường cắt ${stickerNum ? `Tem #${stickerNum}` : ''} bị xoắn nhẹ ở góc hẹp`,
      text: `${stickerNum ? `Tem #${stickerNum}` : 'Một đường cắt'} có góc nhọn gấp khúc làm nét cắt tự bắt chéo — hãy giảm nhẹ độ Bo góc hoặc Offset đường CẮT.`,
      actionKind: stickerNum ? 'select_sticker' : null,
      severity: 'warning',
      code: 'SELF_INTERSECTION',
    };
  }

  const pairMatch = raw.match(/#?(\d+)\s*(?:và|&|-|,|với)\s*(?:Tem\s*)?#?(\d+)/i);
  if (/va\s*chạm|chồng\s*lấn|chạm\s*nhau|cắt\s*nhau|overlap|collision/i.test(raw)) {
    const pairLabel = pairMatch ? `Tem #${pairMatch[1]} và Tem #${pairMatch[2]}` : 'Hai tem nằm sát nhau';
    return {
      matched: true,
      key: pairMatch ? `collision_${pairMatch[1]}_${pairMatch[2]}` : 'collision_any',
      stickerNum: pairMatch ? Number(pairMatch[1]) : stickerNum,
      title: `${pairLabel} có đường cắt chạm nhau`,
      text: `${pairLabel} đặt quá sát nên đường cắt chạm nhau — hãy giảm nhẹ Offset đường CẮT hoặc dùng nút Tách từng tem.`,
      actionKind: 'reduce_offset',
      severity: 'warning',
      code: 'CONTOUR_COLLISION',
    };
  }

  return {
    matched: false,
    key: raw,
    stickerNum,
    title: 'Lưu ý kiểm tra đường cắt',
    text: stripInternalPrintKitTokens(raw).replace(/^Cảnh báo hình học:\s*/i, ''),
    actionKind: stickerNum ? 'select_sticker' : null,
    severity: 'warning',
    code: 'OTHER_CONTOUR_ISSUE',
  };
}

/**
 * Deduplicate multiple raw engine errors that refer to the same sticker/root cause
 * (for example when a degenerate fragment emits 3 separate raw errors at once)
 * and return clean, friendly items ready for UI display + 1-click fix buttons.
 */
export function dedupeAndHumanizeContourErrors(rawErrors = []) {
  if (!Array.isArray(rawErrors) || rawErrors.length === 0) return [];
  const byStickerOrKey = new Map();
  for (const msg of rawErrors) {
    const item = humanizeContourValidationIssue(msg);
    if (item.hideFromAlertBanner) continue;
    const dedupeKey = item.stickerNum != null ? `sticker_${item.stickerNum}` : item.key;
    const existing = byStickerOrKey.get(dedupeKey);
    // Prefer 'DEGENERATE_FRAGMENT' description when both degenerate + unclosed fire on the same fragment
    if (!existing || (item.code === 'DEGENERATE_FRAGMENT' && existing.code !== 'DEGENERATE_FRAGMENT')) {
      byStickerOrKey.set(dedupeKey, item);
    }
  }
  return Array.from(byStickerOrKey.values());
}
