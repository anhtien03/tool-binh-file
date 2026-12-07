/**
 * PrintKit Architecture V1 — Off-Thread Web Worker & Instant Cancellation Tests
 *
 * Verifies:
 *  - `printkitCompute.worker.js` + `workerComputeClient.js` async message protocol & progress events
 *  - Real `AbortController.abort()` mid-flight terminates active worker OS thread immediately
 *    (`worker.terminate()` called synchronously, `terminatedCount === 1`, `isComputeAbortError(err) === true`)
 *  - Node.js fallback (`typeof Worker === 'undefined'`) produces 100% identical `packTrueShapeInterlock`
 *    placements (Pair 6 `182×152` T-hanger on `320×360` -> `4` items, `+100%` vs 2 grid)
 *  - `runPdfColorAnalysisAsync` works via both worker protocol and Node fallback
 *  - `buildV1StickerTabPlan` with `stickerLayout: 'nesting'` supports `config.onComputeProgress`
 *    and propagates `AbortError` cleanly (`isComputeAbortError(err) === true`) without wrapping as production failure
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, rgb } from 'pdf-lib';

import { processWorkerComputeMessage } from '../resources/js/workers/printkitCompute.worker.js';
import {
  createComputeAbortError,
  isComputeAbortError,
  cancelActiveComputeWorker,
  runTrueShapeInterlockAsync,
  runPdfColorAnalysisAsync,
  getWorkerClientStats,
} from '../resources/js/engine/workerComputeClient.js';
import { packTrueShapeInterlock } from '../resources/js/engine/trueShapeInterlockPacker.js';
import {
  computeParametricMarkLayout,
  SAFE_ZONE_CORNER_STYLES,
} from '../resources/js/engine/parametricMarkGeometry.js';
import { getMarkQuietZoneRectsMm } from '../resources/js/engine/machineCompatibilityProfiles.js';
import { buildV1StickerTabPlan } from '../resources/js/engine/stickerTabV1Adapter.js';

const TINY_PNG_BYTES = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAACXBIWXMAAAsTAAALEwEAmpwYAAAAFklEQVR4nGP8z8DAwMDAwMSABRgZGAARJgEB5vN28QAAAABJRU5ErkJggg==',
    'base64'
  )
);

function makeMockCanvas(initW = 0, initH = 0) {
  return {
    _w: initW,
    _h: initH,
    _data: new Uint8ClampedArray(initW * initH * 4),
    get width() {
      return this._w;
    },
    set width(v) {
      this._w = Math.max(0, v | 0);
      this._data = new Uint8ClampedArray(this._w * this._h * 4);
    },
    get height() {
      return this._h;
    },
    set height(v) {
      this._h = Math.max(0, v | 0);
      this._data = new Uint8ClampedArray(this._w * this._h * 4);
    },
    getContext() {
      const self = this;
      let pts = [];
      let cur = [0, 0];
      return {
        fillStyle: '#000',
        clearRect() {
          self._data.fill(0);
        },
        getImageData(x, y, w, h) {
          return { data: self._data, width: w, height: h };
        },
        beginPath() {
          pts = [];
        },
        moveTo(x, y) {
          cur = [x, y];
          pts.push(cur);
        },
        lineTo(x, y) {
          cur = [x, y];
          pts.push(cur);
        },
        bezierCurveTo(c1x, c1y, c2x, c2y, x, y) {
          const [p0x, p0y] = cur;
          for (let s = 1; s <= 12; s++) {
            const t = s / 12;
            const u = 1 - t;
            pts.push([
              u * u * u * p0x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x,
              u * u * u * p0y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * y,
            ]);
          }
          cur = [x, y];
        },
        closePath() {},
        fill() {
          const w = self._w;
          const h = self._h;
          const n = pts.length;
          if (n < 3) return;
          let minY = h;
          let maxY = 0;
          for (let i = 0; i < n; i++) {
            if (pts[i][1] < minY) minY = pts[i][1];
            if (pts[i][1] > maxY) maxY = pts[i][1];
          }
          const yStart = Math.max(0, Math.floor(minY));
          const yEnd = Math.min(h - 1, Math.ceil(maxY));
          for (let y = yStart; y <= yEnd; y++) {
            const py = y + 0.5;
            const xs = [];
            for (let i = 0, j = n - 1; i < n; j = i++) {
              const yi = pts[i][1];
              const yj = pts[j][1];
              if (yi > py !== yj > py) {
                xs.push(((pts[j][0] - pts[i][0]) * (py - yi)) / (yj - yi) + pts[i][0]);
              }
            }
            xs.sort((a, b) => a - b);
            for (let k = 0; k + 1 < xs.length; k += 2) {
              const x0 = Math.max(0, Math.floor(xs[k]));
              const x1 = Math.min(w - 1, Math.floor(xs[k + 1]));
              for (let x = x0; x <= x1; x++) {
                self._data[(y * w + x) * 4 + 3] = 255;
              }
            }
          }
        },
      };
    },
  };
}

if (typeof globalThis.document === 'undefined') {
  globalThis.document = {
    createElement(tag) {
      if (tag === 'canvas') return makeMockCanvas(64, 64);
      return {};
    },
  };
}

function appendArcBeziersCW(cmds, cx, cy, r, a0, a1) {
  const total = a1 - a0;
  const segs = Math.max(1, Math.ceil(Math.abs(total) / (Math.PI / 2)));
  const dTheta = total / segs;
  const k = (4 / 3) * Math.tan(dTheta / 4);

  for (let s = 0; s < segs; s++) {
    const t0 = a0 + s * dTheta;
    const t1 = t0 + dTheta;
    const cos0 = Math.cos(t0);
    const sin0 = Math.sin(t0);
    const cos1 = Math.cos(t1);
    const sin1 = Math.sin(t1);
    const x0 = cx + r * cos0;
    const y0 = cy + r * sin0;
    const x3 = cx + r * cos1;
    const y3 = cy + r * sin1;
    const c1 = [x0 - k * r * sin0, y0 + k * r * cos0];
    const c2 = [x3 + k * r * sin1, y3 - k * r * cos1];
    cmds.push({ type: 'C', c1, c2, to: [x3, y3] });
  }
}

function buildTTagBezierContour({
  w,
  h,
  baseH,
  neckW,
  headDiam,
  cornerR = 2.0,
  outsetMm = 0,
}) {
  const b = outsetMm;
  const cx = w * 0.5;
  const R = headDiam * 0.5 + b;
  const cyHead = headDiam * 0.5;
  const halfNeck = neckW * 0.5 + b;
  const yJoin = cyHead + Math.sqrt(Math.max(0.01, R * R - halfNeck * halfNeck));
  const yBaseTop = h - baseH - b;
  const xMin = -b;
  const xMax = w + b;
  const yMax = h + b;
  const r = Math.max(0.2, cornerR + b);

  let aStart = Math.atan2(yJoin - cyHead, -halfNeck);
  if (aStart < 0) aStart += Math.PI * 2;
  let aEnd = Math.atan2(yJoin - cyHead, halfNeck);
  if (aEnd <= aStart) aEnd += Math.PI * 2;

  const cmds = [];
  cmds.push({ type: 'M', to: [cx - halfNeck, yBaseTop] });
  cmds.push({ type: 'L', to: [cx - halfNeck, yJoin] });
  appendArcBeziersCW(cmds, cx, cyHead, R, aStart, aEnd);
  cmds.push({ type: 'L', to: [cx + halfNeck, yBaseTop] });
  cmds.push({ type: 'L', to: [xMax - r, yBaseTop] });
  appendArcBeziersCW(cmds, xMax - r, yBaseTop + r, r, -Math.PI / 2, 0);
  cmds.push({ type: 'L', to: [xMax, yMax - r] });
  appendArcBeziersCW(cmds, xMax - r, yMax - r, r, 0, Math.PI / 2);
  cmds.push({ type: 'L', to: [xMin + r, yMax] });
  appendArcBeziersCW(cmds, xMin + r, yMax - r, r, Math.PI / 2, Math.PI);
  cmds.push({ type: 'L', to: [xMin, yBaseTop + r] });
  appendArcBeziersCW(cmds, xMin + r, yBaseTop + r, r, Math.PI, (3 * Math.PI) / 2);
  cmds.push({ type: 'L', to: [cx - halfNeck, yBaseTop] });

  return { beziersMm: cmds, closed: true };
}

function buildPair6InterlockParams() {
  const w = 182;
  const h = 152;
  const bleedOutsetMm = 2.0;
  const cutContour = buildTTagBezierContour({
    w,
    h,
    baseH: 50,
    neckW: 40,
    headDiam: 48,
    cornerR: 2.0,
    outsetMm: 0,
  });
  const bleedContour = buildTTagBezierContour({
    w,
    h,
    baseH: 50,
    neckW: 40,
    headDiam: 48,
    cornerR: 2.0,
    outsetMm: bleedOutsetMm,
  });
  const sheetWidthMm = 320;
  const sheetHeightMm = 360;
  const paramLayout = computeParametricMarkLayout({
    sheetWidthMm,
    sheetHeightMm,
    profileId: 'sheet_l_inward',
    pontType: 'graphtec',
    markInsetMm: 10,
    markSizeMm: 5,
    strokeMm: 0.4,
    quietZoneMm: 4,
    cornerStyle: SAFE_ZONE_CORNER_STYLES.NOTCH_90,
  });
  const quietZoneRectsMm = getMarkQuietZoneRectsMm({
    sheetWidthMm,
    sheetHeightMm,
    markInsetMm: 10,
    markSizeMm: 5,
    quietZoneMm: 4,
  });

  return {
    contourMm: cutContour,
    bleedContourMm: bleedContour,
    targetSizeMm: { w, h },
    sheetWidthMm,
    sheetHeightMm,
    cutGapMm: 2.0,
    bleedOutsetMm,
    safePolygonMm: paramLayout.safePolygonMm,
    marginsMm: { top: 6, right: 6, bottom: 6, left: 6 },
    quietZoneRectsMm,
    allowSameJobBleedOverlap: true,
  };
}

test('WOC-01: Async mock workerFactory executes printkitCompute.worker protocol + progress events & mid-flight AbortController terminates worker immediately', async () => {
  const params = buildPair6InterlockParams();
  const progressEvents = [];
  let createdWorkers = 0;

  const asyncWorkerFactory = () => {
    createdWorkers += 1;
    let closed = false;
    const mockWorker = {
      onmessage: null,
      onerror: null,
      terminateCalls: 0,
      postMessage(msg) {
        setTimeout(() => {
          if (closed) return;
          processWorkerComputeMessage(msg, (reply) => {
            if (!closed && typeof mockWorker.onmessage === 'function') {
              mockWorker.onmessage({ data: reply });
            }
          });
        }, 5);
      },
      terminate() {
        closed = true;
        this.terminateCalls += 1;
      },
    };
    return mockWorker;
  };

  const workerRes = await runTrueShapeInterlockAsync(params, {
    workerFactory: asyncWorkerFactory,
    onProgress: (ev) => progressEvents.push(ev),
  });

  assert.equal(createdWorkers, 1);
  assert.equal(workerRes.count, 4, 'Pair 6 off-thread worker must pack 4 interlocked T-hangers');
  assert.equal(progressEvents.length, 1);
  assert.equal(progressEvents[0].type, 'progress');
  assert.equal(progressEvents[0].percent, 35);
  assert.match(progressEvents[0].phase, /2D đa góc/);

  // Now launch a slow worker task and abort mid-flight via AbortController.abort()
  let slowWorkerInstance = null;
  let pendingTimer = null;
  const slowWorkerFactory = () => {
    slowWorkerInstance = {
      onmessage: null,
      onerror: null,
      terminateCalls: 0,
      postMessage(msg) {
        pendingTimer = setTimeout(() => {
          if (typeof slowWorkerInstance.onmessage === 'function') {
            slowWorkerInstance.onmessage({ data: { id: msg.id, type: 'result', result: { count: 4 } } });
          }
        }, 5000);
      },
      terminate() {
        this.terminateCalls += 1;
        if (pendingTimer) {
          clearTimeout(pendingTimer);
          pendingTimer = null;
        }
      },
    };
    return slowWorkerInstance;
  };

  const statsBeforeAbort = getWorkerClientStats();
  assert.equal(statsBeforeAbort.terminatedCount, 0);

  const ac = new AbortController();
  const inflightPromise = runTrueShapeInterlockAsync(params, {
    signal: ac.signal,
    workerFactory: slowWorkerFactory,
  });

  assert.equal(getWorkerClientStats().workerActive, true);
  assert.equal(getWorkerClientStats().pendingCount, 1);

  // Trigger real user abort mid-flight!
  ac.abort();

  // Verify synchronous OS-thread termination right inside abort()
  assert.equal(slowWorkerInstance.terminateCalls, 1, 'worker.terminate() must be called immediately upon abort()');
  const statsAfterAbort = getWorkerClientStats();
  assert.equal(statsAfterAbort.terminatedCount, 1, 'terminatedCount must be 1');
  assert.equal(statsAfterAbort.workerActive, false);
  assert.equal(statsAfterAbort.pendingCount, 0);

  await assert.rejects(
    inflightPromise,
    (err) => {
      assert.equal(isComputeAbortError(err), true);
      assert.equal(err.name, 'AbortError');
      assert.equal(err.isCanceled, true);
      return true;
    }
  );
});

test('WOC-02: Node.js fallback (typeof Worker === "undefined") produces 100% identical Pair 6 (182x152 -> 4 items) placements', async () => {
  assert.equal(typeof Worker, 'undefined', 'Node test runtime has no global browser Worker');

  const params = buildPair6InterlockParams();
  const directSync = packTrueShapeInterlock(params);
  const fallbackProgress = [];
  const asyncFallback = await runTrueShapeInterlockAsync(params, {
    onProgress: (p) => fallbackProgress.push(p),
  });

  assert.equal(directSync.count, 4);
  assert.equal(asyncFallback.count, 4);
  assert.deepEqual(asyncFallback.placements, directSync.placements);
  assert.equal(asyncFallback.strategyUsed, directSync.strategyUsed);
  assert.equal(asyncFallback.minCurveClearanceMm, directSync.minCurveClearanceMm);
  assert.equal(fallbackProgress.length, 1);
});

test('WOC-03: runPdfColorAnalysisAsync works off-thread via worker protocol and in Node fallback', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  page.drawRectangle({
    x: 20,
    y: 20,
    width: 100,
    height: 80,
    color: rgb(0.05, 0.05, 0.05), // rich black RGB
    borderColor: rgb(0.9, 0.1, 0.2),
    borderWidth: 0.15, // hairline < 0.25pt
  });
  const pdfBytes = await doc.save();

  const mockFactory = () => {
    const w = {
      onmessage: null,
      onerror: null,
      postMessage(msg) {
        queueMicrotask(() => {
          processWorkerComputeMessage(msg, (reply) => {
            w.onmessage?.({ data: reply });
          });
        });
      },
      terminate() {},
    };
    return w;
  };

  const viaWorker = await runPdfColorAnalysisAsync(pdfBytes, { hairlineMinPt: 0.25 }, { workerFactory: mockFactory });
  const viaFallback = await runPdfColorAnalysisAsync(pdfBytes, { hairlineMinPt: 0.25 }, { preferWorker: false });

  assert.equal(viaWorker.pageCount, 1);
  assert.ok(viaWorker.richBlackCount >= 1);
  assert.ok(viaWorker.hairlineCount >= 1);
  assert.deepEqual(viaFallback, viaWorker);

  // Ensure worker stays clean/inactive after explicit cancel check
  cancelActiveComputeWorker();
});

test('WOC-04: buildV1StickerTabPlan with stickerLayout="nesting" supports onComputeProgress and rejects cleanly with AbortError when canceled', async () => {
  const w = 182;
  const h = 152;
  const cutContour = buildTTagBezierContour({
    w,
    h,
    baseH: 50,
    neckW: 40,
    headDiam: 48,
    cornerR: 2.0,
    outsetMm: 0,
  });

  const v1Payload = {
    sourceFileName: 'pair6_t_hanger.pdf',
    cleanArtworkBytes: TINY_PNG_BYTES,
    sourceSizeMm: { w, h },
    contoursMm: [cutContour],
    bleedOffsetMm: 2.0,
    contourProvenance: { badge: 'V1-VECTOR' },
  };

  const baseConfig = {
    paperSizeKey: 'D320x360',
    orientation: 'portrait',
    stickerLayout: 'nesting',
    pontType: 'graphtec',
    pontMarginMm: 10,
    pontSizeMm: 5,
    marginTop: 6,
    marginRight: 6,
    marginBottom: 6,
    marginLeft: 6,
    gutterX: 2,
    gutterY: 2,
  };

  // 1. Pre-aborted AbortController rejects cleanly with isComputeAbortError(err) === true
  const preAborted = new AbortController();
  preAborted.abort();

  await assert.rejects(
    buildV1StickerTabPlan({
      v1Payload,
      config: {
        ...baseConfig,
        abortSignal: preAborted.signal,
      },
    }),
    (err) => {
      assert.equal(isComputeAbortError(err), true);
      return true;
    }
  );

  // 2. Mid-flight AbortController during off-thread nesting inside buildV1StickerTabPlan rejects cleanly
  const midFlightAc = new AbortController();
  let midWorkerTerminated = false;
  let midTimer = null;
  const midFlightFactory = () => ({
    onmessage: null,
    onerror: null,
    postMessage() {
      midTimer = setTimeout(() => {}, 5000);
      queueMicrotask(() => midFlightAc.abort());
    },
    terminate() {
      midWorkerTerminated = true;
      if (midTimer) clearTimeout(midTimer);
    },
  });

  await assert.rejects(
    buildV1StickerTabPlan({
      v1Payload,
      config: {
        ...baseConfig,
        abortSignal: midFlightAc.signal,
        workerFactory: midFlightFactory,
      },
    }),
    (err) => {
      assert.equal(isComputeAbortError(err), true);
      return true;
    }
  );
  assert.equal(midWorkerTerminated, true, 'buildV1StickerTabPlan abort must terminate worker immediately');

  // 3. Normal un-aborted buildV1StickerTabPlan succeeds with 4 interlocked stickers & emits compute progress
  const progressLog = [];
  const plan = await buildV1StickerTabPlan({
    v1Payload,
    config: {
      ...baseConfig,
      onComputeProgress: (ev) => progressLog.push(ev),
    },
  });

  assert.equal(plan.supported, true);
  assert.equal(plan.trueShapeInterlockMeta?.active, true);
  assert.equal(plan.trueShapeInterlockMeta?.count, 4);
  assert.equal(plan.summary.stickersPerSheet, 4);
  assert.equal(progressLog.length, 1);
  assert.equal(isComputeAbortError(createComputeAbortError()), true);
});
