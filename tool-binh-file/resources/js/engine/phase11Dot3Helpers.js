/**
 * PrintKit — Phase 11 Đợt 3 Helpers (Pure, testable logic for Section 2 & Đợt 3)
 * Covers:
 *  - Booklet pagination & blank-page proposal (05)
 *  - PDF Resize distortion, Split range validation & Flip/Rotate clarity (07, 08, 13, 16)
 *  - Numbering batch validation & VDP dataset audit (19, 20)
 *  - Quote missing unit-price detection & persistence (22)
 *  - Box 2D/3D validation & ECMA template parameter transfer + undo (23, 24)
 */

/* ----------------------------- 05. Bình Sách ----------------------------- */

export function evaluateBookletPagination({
  totalPages = 0,
  bookletStyle = 'saddleStitch',
  pagesPerSignature = 8,
} = {}) {
  const n = Math.max(0, Math.floor(Number(totalPages) || 0));
  if (n === 0) {
    return {
      totalPages: 0,
      requiredMultiple: 4,
      paddedPages: 0,
      blankPagesNeeded: 0,
      blankPositions: [],
      needsBlankPages: false,
      summary: 'Chưa có trang PDF nguồn.',
    };
  }
  const multiple =
    bookletStyle === 'perfectBound'
      ? Math.max(4, Math.floor(Number(pagesPerSignature) || 8))
      : 4;
  const remainder = n % multiple;
  const blankPagesNeeded = remainder === 0 ? 0 : multiple - remainder;
  const paddedPages = n + blankPagesNeeded;
  const blankPositions = [];
  for (let i = 1; i <= blankPagesNeeded; i++) {
    blankPositions.push(n + i);
  }
  return {
    totalPages: n,
    requiredMultiple: multiple,
    paddedPages,
    blankPagesNeeded,
    blankPositions,
    needsBlankPages: blankPagesNeeded > 0,
    summary:
      blankPagesNeeded > 0
        ? `${n} trang cần thêm ${blankPagesNeeded} trang trắng (vị trí trang ${blankPositions.join(', ')}) để đủ bội số ${multiple} (${paddedPages} trang).`
        : `${n} trang đã đủ bội số ${multiple} — không cần thêm trang trắng.`,
  };
}

/* --------------------- 07/13/16. Tiện ích PDF (FilePrep) ------------------ */

export function analyzePdfResizeRisk({
  srcWmm = 0,
  srcHmm = 0,
  dstWmm = 0,
  dstHmm = 0,
  fitMode = 'fit',
} = {}) {
  const sw = Number(srcWmm) || 0;
  const sh = Number(srcHmm) || 0;
  const dw = Number(dstWmm) || 0;
  const dh = Number(dstHmm) || 0;
  if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) {
    return { valid: false, message: 'Kích thước nguồn hoặc đích không hợp lệ.' };
  }
  const ratioX = dw / sw;
  const ratioY = dh / sh;
  const aspectDiffPct = Math.round(Math.abs(ratioX / ratioY - 1) * 1000) / 10;
  const isBoxOnly = fitMode === 'center100';
  const willDistort = fitMode === 'stretch' && aspectDiffPct > 1;
  const uniformScalePct = Math.round(
    (fitMode === 'fill' ? Math.max(ratioX, ratioY) : Math.min(ratioX, ratioY)) * 1000
  ) / 10;

  return {
    valid: true,
    srcLabel: `${Math.round(sw * 10) / 10} × ${Math.round(sh * 10) / 10} mm`,
    dstLabel: `${Math.round(dw * 10) / 10} × ${Math.round(dh * 10) / 10} mm`,
    scaleXPercent: Math.round(ratioX * 1000) / 10,
    scaleYPercent: Math.round(ratioY * 1000) / 10,
    uniformScalePercent: isBoxOnly ? 100 : uniformScalePct,
    aspectDiffPct,
    isBoxOnly,
    willDistort,
    message: isBoxOnly
      ? `Chỉ đổi khổ giấy sang ${Math.round(dw)}×${Math.round(dh)} mm, giữ nội dung 100% ở giữa.`
      : willDistort
        ? `Cảnh báo méo hình (lệch tỷ lệ ${aspectDiffPct}%: ngang ${Math.round(ratioX * 100)}% / dọc ${Math.round(ratioY * 100)}%). Hãy đổi sang "Vừa khung" hoặc kiểm tra lại đường bế/bleed sau khi đổi tỷ lệ.`
        : `Phóng/thu nội dung ${uniformScalePct}% (${Math.round(sw)}×${Math.round(sh)} → ${Math.round(dw)}×${Math.round(dh)} mm). Nên kiểm tra lại vùng tràn lề và đường bế sau khi áp dụng.`,
  };
}

export function validatePdfSplitRanges({ expr = '', totalPages = 0, baseName = 'document' } = {}) {
  const maxP = Math.max(0, Math.floor(Number(totalPages) || 0));
  const raw = String(expr || '').trim();
  const cleanBase = String(baseName || 'document').replace(/\.pdf$/i, '');
  if (!raw || maxP <= 0) {
    return { ok: false, files: [], errors: ['Chưa nhập khoảng trang cần tách.'], warnings: [] };
  }

  const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
  const files = [];
  const errors = [];
  const warnings = [];
  const seen = new Set();
  const duplicates = new Set();
  const usedNames = new Map();

  for (let i = 0; i < parts.length; i++) {
    const token = parts[i];
    const m = token.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) {
      errors.push(`Khoảng "${token}" không đúng cú pháp (ví dụ: 1-4, 5-8).`);
      continue;
    }
    const from = parseInt(m[1], 10);
    const to = m[2] ? parseInt(m[2], 10) : from;
    if (from < 1 || to < 1 || from > maxP || to > maxP) {
      errors.push(`Khoảng "${token}" vượt phạm vi tài liệu (1–${maxP}).`);
      continue;
    }
    if (from > to) {
      errors.push(`Khoảng "${token}" bị ngược thứ tự (trang đầu > trang cuối).`);
      continue;
    }
    const pages = [];
    for (let p = from; p <= to; p++) {
      pages.push(p);
      if (seen.has(p)) duplicates.add(p);
      seen.add(p);
    }
    let fileName = `${cleanBase}_tr${from}${to > from ? `-${to}` : ''}.pdf`;
    const count = (usedNames.get(fileName) || 0) + 1;
    usedNames.set(fileName, count);
    if (count > 1) {
      fileName = `${cleanBase}_tr${from}${to > from ? `-${to}` : ''}_ban${count}.pdf`;
    }
    files.push({ index: i + 1, range: token, from, to, pageCount: pages.length, fileName });
  }

  if (duplicates.size > 0) {
    warnings.push(`Trang bị trùng giữa các khoảng: ${[...duplicates].sort((a, b) => a - b).join(', ')}.`);
  }
  const missing = [];
  for (let p = 1; p <= maxP; p++) {
    if (!seen.has(p)) missing.push(p);
  }
  if (missing.length > 0 && missing.length < maxP) {
    warnings.push(`Trang chưa nằm trong khoảng tách (${missing.length} trang): ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? '…' : ''}.`);
  }

  return { ok: errors.length === 0 && files.length > 0, files, errors, warnings };
}

export function describeFlipVsRotate({ mode = 'rotate180', priorMirrored = false } = {}) {
  const descriptions = {
    reverse: 'Đảo thứ tự trang (trang cuối lên đầu) — không xoay hay lật nội dung bên trong.',
    rotate180: 'Xoay 180° quanh tâm trang — chữ và ký hiệu giữ đúng chiều đọc, không bị lật ngược gương.',
    mirror: 'Lật gương ngang (Mirror) — chữ/hình sẽ bị đảo trái-phải (chỉ dùng cho in ngược/ép chuyển nhiệt).',
  };
  return {
    description: descriptions[mode] || descriptions.rotate180,
    doubleMirrorWarning:
      mode === 'mirror' && priorMirrored
        ? 'Cảnh báo: công đoạn trước đã áp dụng lật gương — lật thêm lần nữa sẽ trả về chiều ban đầu.'
        : '',
  };
}

/* --------------------- 19/20. Số nhảy & VDP ------------------------------ */

export function validateNumberingBatches(batches = []) {
  const list = Array.isArray(batches) ? batches : [];
  const issues = [];
  const intervals = [];

  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    if (!b || b.mode === 'static') continue;
    const label = b.label || `Lô ${i + 1}`;
    const start = Number(b.start);
    const end = Number(b.end);
    const step = Number(b.step);
    const digits = Math.max(1, Math.floor(Number(b.digits) || 1));

    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      issues.push({ severity: 'error', batchId: b.id, message: `${label}: Số đầu hoặc số cuối không hợp lệ.` });
      continue;
    }
    if (!Number.isFinite(step) || step <= 0) {
      issues.push({ severity: 'error', batchId: b.id, message: `${label}: Bước nhảy phải lớn hơn 0.` });
      continue;
    }
    if (start > end) {
      issues.push({ severity: 'error', batchId: b.id, message: `${label}: Số đầu (${start}) đang lớn hơn số cuối (${end}).` });
      continue;
    }
    const maxForDigits = Math.pow(10, digits) - 1;
    if (end > maxForDigits) {
      issues.push({
        severity: 'warning',
        batchId: b.id,
        message: `${label}: Số cuối (${end}) vượt độ dài ${digits} chữ số (tối đa ${maxForDigits}) — chuỗi số sẽ dài hơn dự kiến.`,
      });
    }
    const key = `${b.prefix || ''}|${b.suffix || ''}`;
    for (const prev of intervals) {
      if (prev.key === key && start <= prev.end && end >= prev.start) {
        issues.push({
          severity: 'warning',
          batchId: b.id,
          message: `${label} (${start}–${end}) bị trùng dãy số với ${prev.label} (${prev.start}–${prev.end}).`,
        });
      }
    }
    intervals.push({ key, label, start, end });
  }

  return {
    ok: !issues.some((it) => it.severity === 'error'),
    issues,
  };
}

export function auditVdpDataset({ rows = [], headers = [], fields = [], maxCharsWarning = 36 } = {}) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const safeHeaders = Array.isArray(headers) ? headers : [];
  const safeFields = Array.isArray(fields) ? fields : [];
  const headerSet = new Set(safeHeaders);
  const missingColumns = [];
  const emptyCells = [];
  const longCells = [];
  const duplicateIds = [];

  for (const f of safeFields) {
    const col = f?.column || f?.field;
    if (col && safeHeaders.length > 0 && !headerSet.has(col)) {
      missingColumns.push(col);
    }
  }

  let shortestIdx = -1;
  let shortestLen = Infinity;
  let longestIdx = -1;
  let longestLen = -1;
  let vietnameseSampleIdx = -1;
  const seenPrimary = new Map();
  const primaryCol = safeHeaders[0] || safeFields[0]?.column || null;

  for (let r = 0; r < safeRows.length; r++) {
    const row = safeRows[r] || {};
    let rowTextLen = 0;
    let hasVietnamese = false;

    const colsToCheck = safeFields.length > 0
      ? safeFields.map((f) => f.column || f.field).filter(Boolean)
      : safeHeaders;

    for (const col of colsToCheck) {
      const val = String(row[col] ?? '').trim();
      rowTextLen += val.length;
      if (!val) {
        emptyCells.push({ rowNum: r + 1, column: col });
      } else {
        if (val.length > maxCharsWarning) {
          longCells.push({ rowNum: r + 1, column: col, length: val.length });
        }
        if (/[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i.test(val)) {
          hasVietnamese = true;
        }
      }
    }

    if (primaryCol) {
      const idVal = String(row[primaryCol] ?? '').trim();
      if (idVal) {
        if (seenPrimary.has(idVal)) {
          duplicateIds.push({ value: idVal, rows: [seenPrimary.get(idVal), r + 1], column: primaryCol });
        } else {
          seenPrimary.set(idVal, r + 1);
        }
      }
    }

    if (rowTextLen < shortestLen) {
      shortestLen = rowTextLen;
      shortestIdx = r;
    }
    if (rowTextLen > longestLen) {
      longestLen = rowTextLen;
      longestIdx = r;
    }
    if (hasVietnamese && vietnameseSampleIdx < 0) {
      vietnameseSampleIdx = r;
    }
  }

  return {
    ok: missingColumns.length === 0,
    missingColumns: [...new Set(missingColumns)],
    emptyCells,
    longCells,
    duplicateIds,
    sampleIndices: {
      shortestIdx,
      longestIdx,
      vietnameseSampleIdx,
    },
  };
}

/* --------------------- 22. Báo giá & Giá thành --------------------------- */

export function evaluateQuoteInputs({
  quoteQty,
  paperCostPerSheet,
  printCostPerSide,
  laminationType = 'none',
  lamCostPerSheet,
} = {}) {
  const missingFields = [];
  const isMissingPrice = (v) => v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) || Number(v) <= 0;

  if (isMissingPrice(quoteQty)) missingFields.push('Số lượng thành phẩm');
  if (isMissingPrice(paperCostPerSheet)) missingFields.push('Đơn giá giấy/tờ');
  if (isMissingPrice(printCostPerSide)) missingFields.push('Đơn giá công in/mặt');
  if (laminationType !== 'none' && isMissingPrice(lamCostPerSheet)) {
    missingFields.push('Đơn giá cán màng/tờ');
  }

  return {
    isComplete: missingFields.length === 0,
    missingFields,
    notice:
      missingFields.length > 0
        ? `Thiếu đơn giá cần nhập: ${missingFields.join(', ')}. Giá thành hiện chưa đầy đủ (không tự coi là 0đ miễn phí).`
        : '',
  };
}

/* ---------------- 23/24. Khuôn Bế 2D/3D & Thư viện ECMA ----------------- */

const TEMPLATE_DISABLED_FIELDS = {
  tray: ['tuckFlap', 'dustFlap'],
  sleeve: ['tuckFlap', 'dustFlap'],
  bag: ['tuckFlap', 'dustFlap'],
};

const FIELD_LABELS_VI = {
  L: 'Chiều dài (L)',
  W: 'Chiều rộng (W)',
  H: 'Chiều cao (H)',
  thickness: 'Độ dày vật liệu',
  glueFlap: 'Tai dán keo',
  tuckFlap: 'Nắp gài',
  dustFlap: 'Tai chống bụi',
};

export function validateBoxDimensions(params = {}, templateId = 'ste') {
  const L = Number(params.L);
  const W = Number(params.W);
  const H = Number(params.H);
  const thickness = Number(params.thickness);
  const glueFlap = Number(params.glueFlap);
  const issues = [];

  if (!(L > 0) || !(W > 0) || !(H > 0)) {
    issues.push({ severity: 'error', field: 'dimensions', message: 'Dài (L), Rộng (W) và Cao (H) phải lớn hơn 0 mm.' });
  }
  if (!(thickness > 0)) {
    issues.push({ severity: 'error', field: 'thickness', message: 'Độ dày vật liệu phải lớn hơn 0 mm.' });
  } else if (L > 0 && W > 0 && H > 0 && thickness >= Math.min(L, W, H) / 4) {
    issues.push({
      severity: 'warning',
      field: 'thickness',
      message: `Độ dày (${thickness} mm) quá lớn so với cạnh nhỏ nhất của hộp — dễ cấn gấp ở mô phỏng 3D.`,
    });
  }
  if (templateId !== 'tray' && Number.isFinite(glueFlap) && glueFlap < 5) {
    issues.push({
      severity: 'warning',
      field: 'glueFlap',
      message: `Tai dán (${glueFlap} mm) nhỏ hơn 5 mm — nên tăng tối thiểu 10–15 mm để dán chắc.`,
    });
  }

  return {
    ok: !issues.some((it) => it.severity === 'error'),
    issues,
  };
}

/**
 * Carry over compatible box parameters when switching ECMA templates, report which
 * fields could not be transferred, and capture a snapshot for 1-click undo back to the
 * previous template + dimensions.
 */
export function transferEcmaTemplateParams({
  prevTemplateId,
  prevParams = {},
  nextTemplateId,
  templates = {},
} = {}) {
  const nextDefaults = templates[nextTemplateId]?.defaults || {};
  const disabledInNext = new Set(TEMPLATE_DISABLED_FIELDS[nextTemplateId] || []);
  const nextParams = { ...nextDefaults };
  const preservedFields = [];
  const droppedFields = [];

  for (const key of Object.keys(prevParams || {})) {
    const val = prevParams[key];
    if (val === undefined || val === null) continue;
    if (disabledInNext.has(key) || !Object.prototype.hasOwnProperty.call(nextDefaults, key)) {
      droppedFields.push(FIELD_LABELS_VI[key] || key);
      continue;
    }
    nextParams[key] = val;
    preservedFields.push(FIELD_LABELS_VI[key] || key);
  }

  return {
    nextParams,
    preservedFields,
    droppedFields,
    undoSnapshot: {
      templateId: prevTemplateId,
      params: { ...prevParams },
    },
    notice:
      droppedFields.length > 0
        ? `Đã giữ kích thước tương thích sang mẫu mới. Trường không áp dụng cho mẫu này: ${droppedFields.join(', ')}.`
        : 'Đã giữ nguyên toàn bộ kích thước tương thích sang mẫu mới.',
  };
}
