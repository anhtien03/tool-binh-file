/**
 * PrintKit Architecture V1 — Off-Thread Compute Web Worker (Vite ES Module Worker)
 *
 * Moves CPU-intensive 2D curve-to-curve True-Shape Monkey Interlock packing and
 * PDF vector color/hairline stream analysis off the browser main UI thread,
 * keeping 60fps UI responsiveness and enabling instant OS-thread termination via `worker.terminate()`.
 */

import { packTrueShapeInterlock } from '../engine/trueShapeInterlockPacker.js';
import { packHoneycombV1 } from '../engine/honeycombStickerPacker.js';
import { packMultiShapeTrueNest } from '../engine/multiShapeTrueNestPacker.js';
import { analyzePdfColorsAndStrokes } from '../engine/pdfColorEngine.js';

export const PRINTKIT_WORKER_TASKS = Object.freeze({
  PACK_TRUESHAPE_INTERLOCK: 'PACK_TRUESHAPE_INTERLOCK',
  PACK_HONEYCOMB_V1: 'PACK_HONEYCOMB_V1',
  PACK_MULTISHAPE_TRUENEST: 'PACK_MULTISHAPE_TRUENEST',
  ANALYZE_PDF_COLORS: 'ANALYZE_PDF_COLORS',
});

/**
 * Core worker message processor (exported for deterministic testing as well as bound to `self.onmessage`).
 */
export async function processWorkerComputeMessage(data, post = (msg) => self.postMessage(msg)) {
  const { id, task, payload } = data || {};
  try {
    if (task === PRINTKIT_WORKER_TASKS.PACK_TRUESHAPE_INTERLOCK) {
      post({
        id,
        type: 'progress',
        phase: 'Đang lồng khớp đường cong 2D đa góc (0°/90°/180°/270°)...',
        percent: 35,
      });
      const result = packTrueShapeInterlock(payload || {});
      post({ id, type: 'result', result });
      return;
    }

    if (task === PRINTKIT_WORKER_TASKS.PACK_HONEYCOMB_V1) {
      post({
        id,
        type: 'progress',
        phase: 'Đang xếp Tổ Ong (Honeycomb V1) theo đường cong thật...',
        percent: 35,
      });
      const result = packHoneycombV1(payload || {});
      post({ id, type: 'result', result });
      return;
    }

    if (task === PRINTKIT_WORKER_TASKS.PACK_MULTISHAPE_TRUENEST) {
      post({
        id,
        type: 'progress',
        phase: 'Đang khởi tạo lưới Bitboard 2 lớp (CUT + BLEED) & vùng an toàn boong...',
        percent: 18,
      });
      const result = packMultiShapeTrueNest({
        ...(payload || {}),
        onProgress: (ev) => {
          post({
            id,
            type: 'progress',
            phase: ev?.phase || 'Đang lồng ghép tự do đa mẫu...',
            percent: ev?.percent ?? 60,
          });
        },
      });
      post({ id, type: 'result', result });
      return;
    }

    if (task === PRINTKIT_WORKER_TASKS.ANALYZE_PDF_COLORS) {
      post({
        id,
        type: 'progress',
        phase: 'Đang phân tích hệ màu Vector & nét mảnh PDF...',
        percent: 30,
      });
      const result = await analyzePdfColorsAndStrokes(payload?.pdfBytes, payload?.options || {});
      post({ id, type: 'result', result });
      return;
    }

    const unknownErr = new Error(`Tác vụ Web Worker không được hỗ trợ: ${String(task)}`);
    unknownErr.code = 'UNKNOWN_WORKER_TASK';
    throw unknownErr;
  } catch (err) {
    post({
      id,
      type: 'error',
      message: err?.message || String(err),
      code: err?.code || null,
    });
  }
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  self.onmessage = async (event) => {
    const { id, task, payload } = event.data || {};
    await processWorkerComputeMessage({ id, task, payload }, (msg) => self.postMessage(msg));
  };
}
