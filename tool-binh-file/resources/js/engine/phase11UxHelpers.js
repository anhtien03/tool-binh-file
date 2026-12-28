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
