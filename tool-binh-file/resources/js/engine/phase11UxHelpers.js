/**
 * PrintKit — Phase 11 UX Helpers (Pure, testable logic for 1.1, 1.2, 1.3)
 * - 1.1: Two-page PDF interpretation clarity (separate samples vs front/back duplex)
 * - 1.2: Preserving sticker imposition work across Sticker -> Bleed -> Sticker roundtrips
 * - 1.3: Actionable bleed metadata notices (distinguishing undeclared BleedBox/TrimBox from confirmed geometry errors)
 */

/**
 * Format a compact Vietnamese page-number list, e.g.:
 * [1] -> "Trang 1"
 * [1, 2] -> "Trang 1 và 2"
 * [1, 2, 3] -> "Trang 1, 2, 3"
 * [1, 2, 3, 4, 5] -> "5 trang (1, 2, 3, 4…)"
 */
export function formatPageNumberList(pageNums = [], maxExplicit = 4) {
  const unique = [...new Set((pageNums || []).map((n) => Number(n)).filter((n) => Number.isFinite(n) && n >= 1))].sort(
    (a, b) => a - b
  );
  if (unique.length === 0) return '';
  if (unique.length === 1) return `Trang ${unique[0]}`;
  if (unique.length === 2) return `Trang ${unique[0]} và ${unique[1]}`;
  if (unique.length <= maxExplicit) return `Trang ${unique.join(', ')}`;
  return `${unique.length} trang (${unique.slice(0, maxExplicit).join(', ')}…)`;
}

/**
 * Phase 11 — 1.1: Describe the exact production effect of a 2-page PDF choice
 * ("Hai mẫu riêng" vs "Ghép mặt trước/sau") without altering paper/margin/machine settings.
 */
export function describeTwoPagePdfChoice({
  gangItems = [],
  totalSheets = 0,
  itemsPerSheet = 0,
  duplexMode = 'simplex',
} = {}) {
  const isPaired = gangItems.length === 1 && gangItems[0]?.backIndex !== null && gangItems[0]?.backIndex !== undefined;
  const safeSheets = Math.max(0, Number(totalSheets) || 0);
  const safePerSheet = Math.max(0, Number(itemsPerSheet) || 0);

  if (isPaired) {
    const qty = Math.max(1, Number(gangItems[0]?.qty) || 1);
    const duplexLabel =
      duplexMode === 'workAndTurn'
        ? 'trở tay ngang'
        : duplexMode === 'workAndTumble'
          ? 'trở đầu đuôi'
          : duplexMode === 'sheetwise'
            ? '2 mặt riêng'
            : '2 mặt';
    return {
      mode: 'duplex',
      headline: `1 mẫu 2 mặt (Trang 1 trước · Trang 2 sau) · ${qty} thành phẩm`,
      detail:
        safeSheets > 0
          ? `Dự kiến ${safeSheets} tờ in (${duplexLabel}${safePerSheet > 0 ? ` · ${safePerSheet} con/tờ` : ''}). Đổi số lượng ở ô mẫu để tính đúng số thành phẩm.`
          : `Đang ghép 2 mặt (${duplexLabel}). Giữ nguyên khổ giấy, lề và cấu hình máy hiện tại.`,
    };
  }

  const q1 = Math.max(1, Number(gangItems[0]?.qty) || 1);
  const q2 = Math.max(1, Number(gangItems[1]?.qty) || 1);
  return {
    mode: 'separate',
    headline: `2 mẫu riêng (Mẫu 1: ${q1} · Mẫu 2: ${q2} · Tổng ${q1 + q2} thành phẩm)`,
    detail:
      safeSheets > 0
        ? `Dự kiến ${safeSheets} tờ in 1 mặt${safePerSheet > 0 ? ` (${safePerSheet} con/tờ)` : ''}. Chỉnh riêng số lượng từng mẫu để không nhầm tổng số lượng.`
        : 'Hai trang đang tách thành 2 mẫu độc lập. Hãy đặt số lượng riêng cho từng mẫu.',
  };
}

/**
 * Phase 11 — 1.2: Capture the current Sticker imposition session before jumping back
 * to Bleed & Contour Studio so returning preserves settings and per-SKU quantities.
 */
export function captureStickerReturnSnapshot(state = {}) {
  return {
    capturedAt: Date.now(),
    sourceFileName: String(state.sourceFileName || '').trim(),
    paperSizeKey: state.paperSizeKey,
    customPaperWidth: state.customPaperWidth,
    customPaperHeight: state.customPaperHeight,
    orientation: state.orientation,
    marginTop: state.marginTop,
    marginBottom: state.marginBottom,
    marginLeft: state.marginLeft,
    marginRight: state.marginRight,
    gutterX: state.gutterX,
    gutterY: state.gutterY,
    pontMarginMm: state.pontMarginMm,
    pontSizeMm: state.pontSizeMm,
    sopMachineId: state.sopMachineId,
    stickerCutMode: state.stickerCutMode,
    stickerDuplexMode: state.stickerDuplexMode,
    v1BleedPolicy: state.v1BleedPolicy,
    v1BleedOverlapConfirmed: Boolean(state.v1BleedOverlapConfirmed),
    v1BleedOverlapJustification: state.v1BleedOverlapJustification || '',
    v1RepeatCompleteSets: Boolean(state.v1RepeatCompleteSets),
    stickerAutoFillSheet: Boolean(state.stickerAutoFillSheet),
    collation: state.collation,
    stickerQtyInput: state.stickerQtyInput || '',
    v1PageRunCounts: { ...(state.v1PageRunCounts || {}) },
    v1DisabledPageNums: { ...(state.v1DisabledPageNums || {}) },
    activeSheetIndex: Math.max(0, Number(state.activeSheetIndex) || 0),
  };
}

/**
 * Determine if a returned payload from Bleed & Contour Studio belongs to the same
 * source job as the saved snapshot, and reconcile per-page run counts without losing
 * user settings or duplicating pages.
 */
export function resolveStickerReturnRestoration(snapshot, nextPayload) {
  if (!snapshot || !nextPayload) return { shouldRestore: false };
  const snapName = String(snapshot.sourceFileName || '').trim().toLowerCase();
  const nextName = String(nextPayload.sourceFileName || '').trim().toLowerCase();
  if (!snapName || !nextName || snapName !== nextName) {
    return { shouldRestore: false };
  }

  const pagesList =
    Array.isArray(nextPayload.pages) && nextPayload.pages.length > 0
      ? nextPayload.pages
      : [{ pageNum: 1, contoursMm: nextPayload.contoursMm || [] }];

  const restoredRunCounts = {};
  const restoredDisabled = {};
  for (const pg of pagesList) {
    const pNum = pg.pageNum || 1;
    if (Object.prototype.hasOwnProperty.call(snapshot.v1PageRunCounts || {}, pNum)) {
      restoredRunCounts[pNum] = snapshot.v1PageRunCounts[pNum];
    } else if (pagesList.length > 1) {
      restoredRunCounts[pNum] = 1;
    }
    if (snapshot.v1DisabledPageNums?.[pNum]) {
      restoredDisabled[pNum] = true;
    }
  }

  return {
    shouldRestore: true,
    restoredRunCounts,
    restoredDisabled,
    settings: {
      paperSizeKey: snapshot.paperSizeKey,
      customPaperWidth: snapshot.customPaperWidth,
      customPaperHeight: snapshot.customPaperHeight,
      orientation: snapshot.orientation,
      marginTop: snapshot.marginTop,
      marginBottom: snapshot.marginBottom,
      marginLeft: snapshot.marginLeft,
      marginRight: snapshot.marginRight,
      gutterX: snapshot.gutterX,
      gutterY: snapshot.gutterY,
      pontMarginMm: snapshot.pontMarginMm,
      pontSizeMm: snapshot.pontSizeMm,
      sopMachineId: snapshot.sopMachineId,
      stickerCutMode: snapshot.stickerCutMode,
      stickerDuplexMode: snapshot.stickerDuplexMode,
      v1BleedPolicy: snapshot.v1BleedPolicy,
      v1BleedOverlapConfirmed: snapshot.v1BleedOverlapConfirmed,
      v1BleedOverlapJustification: snapshot.v1BleedOverlapJustification,
      v1RepeatCompleteSets: snapshot.v1RepeatCompleteSets,
      stickerAutoFillSheet: snapshot.stickerAutoFillSheet,
      collation: snapshot.collation,
      stickerQtyInput: snapshot.stickerQtyInput,
      activeSheetIndex: snapshot.activeSheetIndex,
    },
  };
}

/**
 * Phase 11 — 1.3: Build an actionable Vietnamese notice when a PDF lacks explicit
 * TrimBox/BleedBox metadata (distinguishing undeclared PDF boxes from confirmed geometry errors).
 */
export function formatBleedMetadataNotice({ missingPageNums = [], missingCount = 0, totalPages = 0 } = {}) {
  const count = missingPageNums.length > 0 ? missingPageNums.length : Math.max(0, Number(missingCount) || 0);
  const total = Math.max(count, Number(totalPages) || 0);
  if (count <= 0) {
    return {
      hasNotice: false,
      badge: 'Đã khai báo vùng tràn lề',
      message: '',
    };
  }
  const where =
    missingPageNums.length > 0 ? formatPageNumberList(missingPageNums) : `${count}/${total} trang`;
  return {
    hasNotice: true,
    badge: `Chưa khai báo tràn lề (${count}/${total} trang)`,
    message: `${where} chưa khai báo khung tràn lề (TrimBox/BleedBox). Chưa đủ cơ sở kết luận thiếu nền — hãy kiểm tra mép cắt trong Bù xén trước khi xuất.`,
  };
}

/**
 * Phase 11 — Đợt 2: Build a deterministic layout signature so Preflight knows when
 * paper size, margins, gutters, duplex mode, or source file changed after an inspection.
 */
export function buildPreflightLayoutSignature(ctx = {}) {
  const num = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : '');
  return [
    String(ctx.fileName || '').trim(),
    num(ctx.fileSize),
    String(ctx.activeStudio || ''),
    String(ctx.paperSizeKey || ''),
    num(ctx.sheetW),
    num(ctx.sheetH),
    String(ctx.orientation || ''),
    String(ctx.duplexMode || ''),
    num(ctx.marginTop),
    num(ctx.marginRight),
    num(ctx.marginBottom),
    num(ctx.marginLeft),
    num(ctx.gutterX),
    num(ctx.gutterY),
    num(ctx.totalSheets),
  ].join('|');
}

/**
 * Evaluate whether a Preflight report matches the current layout version and completed cleanly.
 * Never allows reporting "Đạt" if the scan was cancelled, errored, or belongs to an older layout.
 */
export function evaluatePreflightStaleness(report, currentContext = {}) {
  if (!report) {
    return { state: 'none', isStale: false, canConcludePass: false, message: '' };
  }
  if (report.status === 'cancelled' || report.status === 'error' || report.incomplete) {
    return {
      state: 'incomplete',
      isStale: true,
      canConcludePass: false,
      message:
        report.status === 'error'
          ? `Bước kiểm tra gặp lỗi (${report.errorMessage || 'không rõ nguyên nhân'}) — chưa thể kết luận đạt chuẩn. Hãy chạy kiểm tra lại.`
          : 'Bước kiểm tra chưa hoàn tất hoặc đã bị hủy — chưa thể kết luận đạt chuẩn. Hãy chạy kiểm tra lại.',
    };
  }
  const currentSig = currentContext?.signature || '';
  if (report.layoutSignature && currentSig && report.layoutSignature !== currentSig) {
    const prevLabel = report.layoutLabel ? ` (${report.layoutLabel})` : '';
    const nextLabel = currentContext?.label ? ` → ${currentContext.label}` : '';
    return {
      state: 'stale',
      isStale: true,
      canConcludePass: false,
      message: `Khổ giấy hoặc thông số bố cục đã thay đổi${prevLabel}${nextLabel}. Kết quả cũ cần kiểm tra lại để khớp bản xem trước mới.`,
    };
  }
  return { state: 'fresh', isStale: false, canConcludePass: true, message: '' };
}

/**
 * Determine whether the last Sticker export snapshot belongs to an outdated layout signature.
 */
export function isExportResultStale(lastExport, currentSignature) {
  if (!lastExport || !currentSignature) return false;
  if (!lastExport.previewParitySignature) return false;
  return lastExport.previewParitySignature !== currentSignature;
}

/**
 * Format a clear Vietnamese report for partial or failed multi-file exports.
 * Never claims full completion when only some files succeeded.
 */
export function formatPartialExportSummary({ succeeded = [], failed = [], pending = [] } = {}) {
  const total = succeeded.length + failed.length + pending.length;
  if (failed.length === 0 && pending.length === 0) {
    return {
      complete: true,
      message: `Đã xuất đầy đủ ${succeeded.length}/${total} tệp.`,
    };
  }
  const parts = [];
  if (succeeded.length > 0) {
    parts.push(`Đã tạo (${succeeded.length}): ${succeeded.map((f) => f.fileName).join(', ')}`);
  }
  if (failed.length > 0) {
    const failDesc = failed
      .map((f) => `${f.fileName}${f.reason ? ` (${f.reason})` : ''}`)
      .join(', ');
    parts.push(`Thất bại (${failed.length}): ${failDesc}`);
  }
  if (pending.length > 0) {
    parts.push(`Chưa tạo (${pending.length}): ${pending.map((f) => f.fileName).join(', ')}`);
  }
  return {
    complete: false,
    message: `Xuất chưa hoàn tất (${succeeded.length}/${total} tệp). ${parts.join('. ')}. Vui lòng kiểm tra và thử xuất lại.`,
  };
}

/**
 * Execute sequential file deliveries and report exact succeeded / failed / pending files.
 * Also enforces required roles (e.g. ['print', 'cut']) so a pair export never reports success
 * if only the print file was produced.
 */
export async function runSequentialFileExports(
  items = [],
  deliverFn,
  { requiredRoles = [], continueOnError = false, abortOnMissingRole = false } = {}
) {
  const succeeded = [];
  const failed = [];
  const pending = [];

  for (const role of requiredRoles) {
    const hasRole = items.some((it) => it?.role === role && it?.bytes?.byteLength > 0);
    if (!hasRole) {
      failed.push({
        fileName: role === 'cut' ? 'File BẾ (.AI)' : role === 'print' ? 'File IN (.PDF)' : `Tệp ${role}`,
        role,
        reason: role === 'cut' ? 'Không tạo được dữ liệu khuôn bế' : 'Không tạo được dữ liệu file xuất',
      });
    }
  }

  let aborted = abortOnMissingRole && failed.length > 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (aborted) {
      pending.push({ fileName: item.fileName, role: item.role || 'file' });
      continue;
    }
    try {
      if (!item?.bytes?.byteLength) {
        throw new Error('Dữ liệu tệp trống');
      }
      await deliverFn(item, i);
      succeeded.push({ fileName: item.fileName, role: item.role || 'file' });
    } catch (err) {
      failed.push({
        fileName: item?.fileName || `Tệp #${i + 1}`,
        role: item?.role || 'file',
        reason: err?.message || 'Lỗi khi lưu tệp',
      });
      if (!continueOnError) {
        aborted = true;
      }
    }
  }

  const summary = formatPartialExportSummary({ succeeded, failed, pending });
  return {
    complete: summary.complete,
    succeeded,
    failed,
    pending,
    summaryMessage: summary.message,
  };
}

/**
 * Compare critical settings/data before saving and after reopening a .printkit project archive.
 */
export function diffProjectRoundTrip(before = {}, after = {}, keys = null) {
  const checkKeys = Array.isArray(keys) && keys.length > 0
    ? keys
    : [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])];
  const mismatches = [];
  for (const key of checkKeys) {
    const a = before?.[key];
    const b = after?.[key];
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      mismatches.push({ key, before: a, after: b });
    }
  }
  return { ok: mismatches.length === 0, mismatches };
}
