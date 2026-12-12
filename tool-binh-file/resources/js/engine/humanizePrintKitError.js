/**
 * Humanizes technical PrintKit engine errors, preflight warnings, and status codes
 * into friendly Vietnamese operator copy with one-click recovery actions,
 * while preserving the raw technical message for collapsible diagnostics.
 */

function fmtMmVi(value, maxFrac = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  return `${n.toLocaleString('vi-VN', { maximumFractionDigits: maxFrac })} mm`;
}

function stripInternalPrintKitTokens(text, jobs) {
  if (!text) return '';
  return String(text)
    .replace(/\bTPL-[A-Z0-9_-]+::[A-Z0-9_-]+#(\d+)\b/g, 'Tem #$1')
    .replace(/\b(?:Job\s+)?(?:P\d+-)?JOB-[A-Z0-9_-]+#(\d+)\b/gi, 'Tem #$1')
    .replace(/\b(?:Job\s+)?((?:P\d+-)?JOB-[A-Z0-9_-]+)\b/gi, (_, jobId) => {
      const index = jobs?.findIndex((job) => job.jobId === jobId) ?? -1;
      const sampleNumber = index >= 0 ? index + 1 : Number(jobId.match(/^JOB-(\d+)$/i)?.[1]);
      return sampleNumber > 0 ? `Mẫu #${sampleNumber}` : 'Một mẫu nguồn';
    })
    .replace(/\bTPL-[A-Z0-9_-]+::[A-Z0-9_-]+\b/g, 'Bài in')
    .replace(/\bTPL-[A-Z0-9_-]+\b/g, 'Bài in')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Convert a raw PrintKit technical message into an operator-friendly structure.
 *
 * @param {string|Error|unknown} rawMessage
 * @param {{ gutterMm?: number, bleedMm?: number, jobs?: Array<{ jobId: string }> }} [context]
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
    const measuredGap = Number.isFinite(Number(context?.measuredCutGapMm))
      ? `Khe bế đo được ${fmtMmVi(context.measuredCutGapMm)}, `
      : '';
    return {
      title: 'Vùng tràn nền giữa các tem đang chạm nhau',
      detail: `${measuredGap}nhỏ hơn tổng tràn nền hai bên (${fmtMmVi(neededGapMm)}). Hãy tăng khe bế hoặc cho phép dùng chung tràn nền ở vùng giấy bỏ.`,
      severity: 'error',
      code: 'BLEED_STRICT_VIOLATION',
      raw,
      actions: [
        {
          id: 'auto_increase_gap',
          label: `Tự tăng khe bế lên ${fmtMmVi(neededGapMm)}`,
          payload: { gapMm: neededGapMm },
        },
        {
          id: 'allow_bleed_overlap',
          label: 'Cho phép chồng tràn nền vùng giấy bỏ',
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
      title: 'Đã cho phép chồng bleed ở vùng giấy bỏ',
      detail: `${pairText} có phần bleed giao nhau trong vùng giấy bỏ${areaText}. Khe đường bế đạt yêu cầu. Màu nền chưa được đối chiếu tự động.`,
      severity: 'info',
      code: 'BLEED_OVERLAP_ACCEPTED',
      raw,
      actions: [],
    };
  }

  // 3. Cutting clearance and artwork intrusion are production errors.
  const isCutGapViolation = /CUT_GAP_VIOLATION|CUT[–-]CUT\s+gap.*<\s*required/i.test(raw);
  const isBleedIntrusion = /intrudes\s+into\s+CUT\s+interior|BLEED_INTRUDES_NEIGHBOR_CUT/i.test(raw);
  if (isCutGapViolation || isBleedIntrusion || /CUT_COLLISION|CUT(?:[–-]CUT|\s+contours).*\b(?:overlap|intersect|touch|collide)/i.test(raw)) {
    const gap = raw.match(/gap\s+([\d.]+)\s*mm\s*<\s*required\s+([\d.]+)\s*mm/i);
    const measuredMm = gap ? Number(gap[1]) : Number(context?.measuredCutGapMm);
    const requiredMm = gap ? Number(gap[2]) : Number(context?.bleedMm || context?.gutterMm || 0);
    let detail;
    if (gap) {
      detail = `Khe bế đo được ${fmtMmVi(measuredMm)}, yêu cầu tối thiểu ${fmtMmVi(requiredMm)}.`;
    } else if (isBleedIntrusion) {
      detail =
        Number.isFinite(measuredMm) && requiredMm > 0
          ? `Khe bế đo được ${fmtMmVi(measuredMm)}, nhỏ hơn bề rộng bleed ${fmtMmVi(requiredMm)} nên màu tem bên cạnh lấn vào thành phẩm.`
          : 'Phần màu bleed của tem bên cạnh lấn vào thành phẩm sau khi bế. Hãy tăng khe bế.';
    } else {
      detail = 'Hai đường bế đang chạm hoặc giao nhau. Hãy tăng khoảng cách giữa hai tem trước khi xuất file.';
    }
    return {
      title: isCutGapViolation ? 'Hai đường bế quá sát nhau' : isBleedIntrusion ? 'Bleed lấn vào thành phẩm tem bên cạnh' : 'Hai đường bế giao nhau',
      detail,
      severity: 'error',
      code: isCutGapViolation ? 'CUT_GAP_VIOLATION' : isBleedIntrusion ? 'BLEED_INTRUDES_NEIGHBOR_CUT' : 'CUT_COLLISION',
      raw,
      actions: [
        {
          id: 'auto_increase_gap',
          label: `Tăng khe bế an toàn (+${fmtMmVi(1.5)})`,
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
  const cleaned = stripInternalPrintKitTokens(raw, context.jobs);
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
  const label = stickerNum ? `tem #${stickerNum}` : 'một tem';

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
      title: `Đường viền của ${label} chưa hợp lệ`,
      text: 'Tool chưa tạo được một vòng viền sử dụng được. Hãy xem vị trí để phân biệt tem thật với mảnh thừa.',
      actionKind: stickerNum ? 'select_sticker' : null,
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
      text: 'Đường bế đang hở, nên máy bế chưa thể cắt rời tem. Xem vị trí đường hở để kiểm tra.',
      actionKind: stickerNum ? 'select_sticker' : null,
      severity: 'warning',
      code: 'OPEN_CONTOUR',
    };
  }

  if (/tự\s*giao|self-intersection/i.test(raw)) {
    const isBleed = /\bBLEED\b/i.test(raw) && !/\bCUT\b/i.test(raw);
    return {
      matched: true,
      key: `${isBleed ? 'bleed' : 'cut'}_self_intersect_${stickerNum ?? 'any'}`,
      stickerNum,
      title: `Đường ${isBleed ? 'tràn nền' : 'bế'} của ${label} tự cắt chéo`,
      text: isBleed
        ? 'Các đoạn viền tràn nền giao nhau. Xem vị trí giao nhau trên lớp Bleed.'
        : 'Các đoạn đường bế giao nhau. Xem vị trí giao nhau trên lớp Cut Line.',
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
