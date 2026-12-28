/**
 * PrintKit Architecture V1 — Cancellable Off-Thread Compute Client
 *
 * Features:
 *  - Lazy singleton Vite ES Module Web Worker in browser (`typeof Worker === 'function'`).
 *  - Instant physical CPU cancellation via `worker.terminate()` when `AbortSignal` aborts or
 *    `cancelActiveComputeWorker()` is invoked — zero main-thread freeze, zero runaway CPU!
 *  - Seamless in-process async fallback in Node.js (`node --test` where `typeof Worker === 'undefined'`)
 *    or if Worker instantiation is blocked by environment restrictions, producing 100% identical results.
 */

import { analyzePdfColorsAndStrokes } from './pdfColorEngine.js';

export const WORKER_TASKS = Object.freeze({
  PACK_TRUESHAPE_INTERLOCK: 'PACK_TRUESHAPE_INTERLOCK',
  PACK_HONEYCOMB_V1: 'PACK_HONEYCOMB_V1',
  PACK_MULTISHAPE_TRUENEST: 'PACK_MULTISHAPE_TRUENEST',
  ANALYZE_PDF_COLORS: 'ANALYZE_PDF_COLORS',
});

let activeWorker = null;
let activeWorkerFactory = null;
let nextRequestId = 0;
const pendingRequests = new Map();
let terminatedCount = 0;
let completedCount = 0;

/**
 * Create a standardized cancellation Error (`AbortError`, `isCanceled = true`).
 */
export function createComputeAbortError(
  message = 'Đã hủy tác vụ tính toán theo yêu cầu người dùng.'
) {
  const err = new Error(message);
  err.name = 'AbortError';
  err.code = 'COMPUTE_ABORTED';
  err.isCanceled = true;
  return err;
}

/**
 * Detect whether an error represents a user/controller compute cancellation.
 */
export function isComputeAbortError(err) {
  return Boolean(
    err &&
      (err.name === 'AbortError' ||
        err.isCanceled === true ||
        err.code === 'COMPUTE_ABORTED')
  );
}

function createDefaultBrowserWorker() {
  return new Worker(
    new URL('../workers/printkitCompute.worker.js', import.meta.url),
    { type: 'module' }
  );
}

/**
 * Immediately terminate the active background Web Worker OS thread and reject all in-flight tasks
 * with an `AbortError`. Safe to call even when no worker is active.
 */
export function cancelActiveComputeWorker(reason = 'Đã hủy tác vụ tính toán.') {
  const hadActiveWorker = activeWorker !== null;

  if (activeWorker) {
    const workerToTerminate = activeWorker;
    activeWorker = null;
    activeWorkerFactory = null;
    workerToTerminate.onmessage = null;
    workerToTerminate.onerror = null;
    try {
      workerToTerminate.terminate();
    } catch (_) {
      // Ignore errors if worker was already closing
    }
    terminatedCount += 1;
  }

  if (pendingRequests.size > 0) {
    const inflight = Array.from(pendingRequests.values());
    pendingRequests.clear();
    const abortErr = createComputeAbortError(reason);
    for (const req of inflight) {
      req.reject(abortErr);
    }
  }

  return hadActiveWorker;
}

function attachWorkerHandlers(worker) {
  worker.onmessage = (event) => {
    const data = event?.data || {};
    const { id, type } = data;
    const req = pendingRequests.get(id);
    if (!req) return;

    if (type === 'progress') {
      if (typeof req.onProgress === 'function') {
        req.onProgress({
          id,
          type: 'progress',
          phase: data.phase || '',
          percent: Number.isFinite(Number(data.percent)) ? Number(data.percent) : null,
        });
      }
      return;
    }

    if (type === 'result') {
      pendingRequests.delete(id);
      completedCount += 1;
      req.resolve(data.result);
      return;
    }

    if (type === 'error') {
      pendingRequests.delete(id);
      const err = new Error(data.message || 'Lỗi tính toán trong Web Worker.');
      if (data.code) err.code = data.code;
      if (data.code === 'COMPUTE_ABORTED') {
        err.name = 'AbortError';
        err.isCanceled = true;
      }
      req.reject(err);
    }
  };

  worker.onerror = (event) => {
    const message =
      event?.message ||
      event?.error?.message ||
      'Web Worker gặp lỗi không xác định.';
    const err = new Error(message);
    if (activeWorker === worker) {
      activeWorker = null;
      activeWorkerFactory = null;
    }
    try {
      worker.terminate();
    } catch (_) {
      // Ignore
    }
    if (pendingRequests.size > 0) {
      const inflight = Array.from(pendingRequests.values());
      pendingRequests.clear();
      for (const req of inflight) {
        req.reject(err);
      }
    }
  };
}

function getOrSpawnWorker(customFactory = null) {
  const factory =
    typeof customFactory === 'function'
      ? customFactory
      : typeof Worker === 'function'
      ? createDefaultBrowserWorker
      : null;
  if (!factory) return null;

  if (activeWorker && activeWorkerFactory === factory) {
    return activeWorker;
  }

  // Detach previous idle worker when a custom mock factory changes across tests
  if (activeWorker && pendingRequests.size === 0 && activeWorkerFactory !== factory) {
    const prev = activeWorker;
    const prevWasDefault = activeWorkerFactory === createDefaultBrowserWorker;
    activeWorker = null;
    activeWorkerFactory = null;
    prev.onmessage = null;
    prev.onerror = null;
    if (prevWasDefault) {
      try {
        prev.terminate();
      } catch (_) {
        // Ignore
      }
    }
  }

  if (!activeWorker) {
    const spawned = factory();
    if (!spawned || typeof spawned.postMessage !== 'function') {
      throw new Error('workerFactory did not return a valid Worker-like object.');
    }
    attachWorkerHandlers(spawned);
    activeWorker = spawned;
    activeWorkerFactory = factory;
  }

  return activeWorker;
}

async function executeFallbackInProcess(task, payload, onProgress, signal) {
  if (task === WORKER_TASKS.PACK_TRUESHAPE_INTERLOCK) {
    if (typeof onProgress === 'function') {
      onProgress({
        id: null,
        type: 'progress',
        phase: 'Đang lồng khớp đường cong 2D đa góc (0°/90°/180°/270°)...',
        percent: 35,
      });
    }
    const { packTrueShapeInterlock } = await import('./trueShapeInterlockPacker.js');
    if (signal?.aborted) throw createComputeAbortError();
    return packTrueShapeInterlock(payload || {});
  }

  if (task === WORKER_TASKS.PACK_HONEYCOMB_V1) {
    if (typeof onProgress === 'function') {
      onProgress({
        id: null,
        type: 'progress',
        phase: 'Đang xếp Tổ Ong (Honeycomb V1) theo đường cong thật...',
        percent: 35,
      });
    }
    const { packHoneycombV1 } = await import('./honeycombStickerPacker.js');
    if (signal?.aborted) throw createComputeAbortError();
    return packHoneycombV1(payload || {});
  }

  if (task === WORKER_TASKS.PACK_MULTISHAPE_TRUENEST) {
    const { packMultiShapeTrueNest } = await import('./multiShapeTrueNestPacker.js');
    if (signal?.aborted) throw createComputeAbortError();
    return packMultiShapeTrueNest({
      ...(payload || {}),
      onProgress: (ev) => {
        if (typeof onProgress === 'function') {
          onProgress({
            id: null,
            type: 'progress',
            phase: ev?.phase || 'Đang lồng ghép tự do đa mẫu...',
            percent: ev?.percent ?? 60,
          });
        }
      },
    });
  }

  if (task === WORKER_TASKS.ANALYZE_PDF_COLORS) {
    if (typeof onProgress === 'function') {
      onProgress({
        id: null,
        type: 'progress',
        phase: 'Đang phân tích hệ màu Vector & nét mảnh PDF...',
        percent: 30,
      });
    }
    return analyzePdfColorsAndStrokes(payload?.pdfBytes, payload?.options || {});
  }

  const err = new Error(`Tác vụ tính toán không hợp lệ: ${String(task)}`);
  err.code = 'UNKNOWN_WORKER_TASK';
  throw err;
}

/**
 * Run a compute task inside the singleton Web Worker (with instant OS-thread termination on abort),
 * falling back cleanly to in-process execution when `Worker` is unavailable (e.g. Node.js tests).
 */
export async function runWorkerTask(
  task,
  payload,
  { signal = null, onProgress = null, preferWorker = true, workerFactory = null } = {}
) {
  if (signal?.aborted) {
    throw createComputeAbortError();
  }

  let worker = null;
  const shouldUseWorker = Boolean(
    preferWorker && (typeof workerFactory === 'function' || typeof Worker === 'function')
  );
  if (shouldUseWorker) {
    try {
      worker = getOrSpawnWorker(workerFactory);
    } catch (_) {
      worker = null;
    }
  }

  if (worker) {
    let onAbort = null;
    try {
      return await new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(createComputeAbortError());
          return;
        }

        const reqId = ++nextRequestId;
        pendingRequests.set(reqId, {
          id: reqId,
          task,
          resolve,
          reject,
          onProgress: typeof onProgress === 'function' ? onProgress : null,
        });

        if (signal && typeof signal.addEventListener === 'function') {
          onAbort = () => {
            // A completed request may still have its listener until the next microtask.
            if (!pendingRequests.has(reqId)) return;
            cancelActiveComputeWorker('Đã hủy tác vụ tính toán theo yêu cầu người dùng.');
          };
          signal.addEventListener('abort', onAbort, { once: true });
        }

        try {
          worker.postMessage({ id: reqId, task, payload });
        } catch (postErr) {
          pendingRequests.delete(reqId);
          reject(postErr);
        }
      });
    } finally {
      if (signal && onAbort && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
    }
  }

  // Fallback path (Node.js `typeof Worker === 'undefined'` or `preferWorker === false`)
  await Promise.resolve();
  if (signal?.aborted) {
    throw createComputeAbortError();
  }
  const result = await executeFallbackInProcess(task, payload, onProgress, signal);
  if (signal?.aborted) {
    throw createComputeAbortError();
  }
  completedCount += 1;
  return result;
}

/**
 * Off-thread async wrapper for `packTrueShapeInterlock`.
 */
export function runTrueShapeInterlockAsync(params, options = {}) {
  return runWorkerTask(WORKER_TASKS.PACK_TRUESHAPE_INTERLOCK, params, options);
}

/**
 * Off-thread async wrapper for `packHoneycombV1`.
 */
export function runHoneycombPackAsync(params, options = {}) {
  return runWorkerTask(WORKER_TASKS.PACK_HONEYCOMB_V1, params, options);
}

/**
 * Off-thread async wrapper for `packMultiShapeTrueNest`.
 */
export function runMultiShapeTrueNestAsync(params, options = {}) {
  return runWorkerTask(WORKER_TASKS.PACK_MULTISHAPE_TRUENEST, params, options);
}

/**
 * Off-thread async wrapper for `analyzePdfColorsAndStrokes`.
 */
export function runPdfColorAnalysisAsync(pdfBytes, colorOpts = {}, options = {}) {
  return runWorkerTask(
    WORKER_TASKS.ANALYZE_PDF_COLORS,
    { pdfBytes, options: colorOpts },
    options
  );
}

/**
 * Telemetry snapshot for diagnostics and tests.
 */
export function getWorkerClientStats() {
  return {
    hasBrowserWorkerSupport: typeof Worker === 'function',
    workerActive: activeWorker !== null,
    pendingCount: pendingRequests.size,
    terminatedCount,
    completedCount,
  };
}
