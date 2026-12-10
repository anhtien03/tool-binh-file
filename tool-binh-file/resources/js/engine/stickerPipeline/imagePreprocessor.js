/**
 * PrintKit Sticker Cutline Pipeline — Stage 1: Image Preprocessing
 *
 * Responsibilities:
 *  1. Read RGBA pixel buffer from an HTMLCanvasElement, OffscreenCanvas, mock canvas,
 *     or raw `{ data, width, height }` ImageData-compatible object without mutating source data.
 *  2. When `Math.max(origW, origH) > maxDim`, perform alpha-weighted bilinear RGBA downscaling
 *     that strictly preserves continuous `0..255` sub-pixel anti-aliased alpha gradients
 *     (never binarizes `alpha >= 24 -> 255`).
 *  3. When `whiteThreshold < 255`, knock out exterior near-white background pixels ONLY via
 *     a 4-border + exterior-transparent-seeded BFS flood-fill (with pastel chroma protection),
 *     keeping 100% of enclosed interior white artwork (e.g. Panda face, Cat chin, Corgi paw) opaque.
 *
 * 100% pure JS — browser, WebWorker, and Node ESM compatible (zero Node-only built-ins or Buffer).
 */

/**
 * Extract raw RGBA pixels from a canvas or `{ data, width, height }` object.
 *
 * @param {HTMLCanvasElement|OffscreenCanvas|{data: ArrayLike<number>, width: number, height: number}} srcCanvas
 * @returns {{ rawData: Uint8ClampedArray|Uint8Array, origW: number, origH: number } | null}
 */
function extractSourceRgba(srcCanvas) {
  if (!srcCanvas) return null;
  const origW = srcCanvas.width | 0;
  const origH = srcCanvas.height | 0;
  if (origW < 4 || origH < 4) return null;

  let rawData = null;
  if (typeof srcCanvas.getContext === 'function') {
    const ctx = srcCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx || typeof ctx.getImageData !== 'function') return null;
    const imgData = ctx.getImageData(0, 0, origW, origH);
    rawData = imgData && imgData.data ? imgData.data : null;
  } else if (srcCanvas.data && srcCanvas.data.length >= origW * origH * 4) {
    rawData = srcCanvas.data;
  }

  if (!rawData || rawData.length < origW * origH * 4) return null;
  return { rawData, origW, origH };
}

/**
 * Bilinearly downscale RGBA while preserving continuous `0..255` sub-pixel alpha
 * and alpha-weighting RGB so transparent `[0,0,0,0]` neighbors never darken edge colors.
 *
 * @param {Uint8ClampedArray|Uint8Array} rawData
 * @param {number} sw
 * @param {number} sh
 * @param {number} dw
 * @param {number} dh
 * @returns {Uint8ClampedArray}
 */
function bilinearDownscaleRgba(rawData, sw, sh, dw, dh) {
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const sy = ((y + 0.5) * sh) / dh - 0.5;
    const y0 = Math.max(0, Math.min(sh - 1, Math.floor(sy)));
    const y1 = Math.max(0, Math.min(sh - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, sy - y0));
    const invFy = 1 - fy;

    for (let x = 0; x < dw; x++) {
      const sx = ((x + 0.5) * sw) / dw - 0.5;
      const x0 = Math.max(0, Math.min(sw - 1, Math.floor(sx)));
      const x1 = Math.max(0, Math.min(sw - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, sx - x0));
      const invFx = 1 - fx;

      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;

      const w00 = invFx * invFy;
      const w10 = fx * invFy;
      const w01 = invFx * fy;
      const w11 = fx * fy;

      const a00 = rawData[i00 + 3];
      const a10 = rawData[i10 + 3];
      const a01 = rawData[i01 + 3];
      const a11 = rawData[i11 + 3];

      const aBlend = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
      const di = (y * dw + x) * 4;
      out[di + 3] = Math.round(aBlend);

      if (aBlend > 1e-3) {
        const aw00 = a00 * w00;
        const aw10 = a10 * w10;
        const aw01 = a01 * w01;
        const aw11 = a11 * w11;
        const invASum = 1 / aBlend;
        out[di] = Math.round(
          (rawData[i00] * aw00 + rawData[i10] * aw10 + rawData[i01] * aw01 + rawData[i11] * aw11) * invASum
        );
        out[di + 1] = Math.round(
          (rawData[i00 + 1] * aw00 + rawData[i10 + 1] * aw10 + rawData[i01 + 1] * aw01 + rawData[i11 + 1] * aw11) * invASum
        );
        out[di + 2] = Math.round(
          (rawData[i00 + 2] * aw00 + rawData[i10 + 2] * aw10 + rawData[i01 + 2] * aw01 + rawData[i11 + 2] * aw11) * invASum
        );
      } else {
        out[di] = Math.round(rawData[i00] * w00 + rawData[i10] * w10 + rawData[i01] * w01 + rawData[i11] * w11);
        out[di + 1] = Math.round(
          rawData[i00 + 1] * w00 + rawData[i10 + 1] * w10 + rawData[i01 + 1] * w01 + rawData[i11 + 1] * w11
        );
        out[di + 2] = Math.round(
          rawData[i00 + 2] * w00 + rawData[i10 + 2] * w10 + rawData[i01 + 2] * w01 + rawData[i11 + 2] * w11
        );
      }
    }
  }
  return out;
}

/**
 * Exterior-seeded 4-connected BFS knockout for near-white background pixels (`whiteThreshold < 255`).
 *
 * Seeds ONLY from the 4 image border edges and traverses through:
 *  - already-transparent exterior pixels (`alpha < 16`), so exterior transparency reaches inner paper margins, and
 *  - background-connected near-white pixels (`r,g,b >= safeThresh` with neutral saturation guard).
 *
 * Never touches enclosed interior white regions (Panda's white face, Cat's white chin, Corgi's white paw).
 *
 * @param {Uint8ClampedArray} rgba - Mutable RGBA copy (`sw * sh * 4`)
 * @param {number} sw
 * @param {number} sh
 * @param {number} whiteThreshold
 */
export function knockoutExteriorNearWhiteRgba(rgba, sw, sh, whiteThreshold) {
  const safeThresh = Math.max(150, Math.min(254, Math.round(Number(whiteThreshold))));
  // Chroma guard scales smoothly with threshold slack while protecting pale cream [246,245,222] (sat=24) near white
  const maxSat = safeThresh >= 240 ? 12 : Math.max(12, Math.round((255 - safeThresh) * 1.1));
  const total = sw * sh;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const trySeed = (p) => {
    if (visited[p]) return;
    const i = p * 4;
    const a = rgba[i + 3];
    if (a < 16) {
      visited[p] = 1;
      queue[tail++] = p;
      return;
    }
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    if (r >= safeThresh && g >= safeThresh && b >= safeThresh) {
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
      if (mx - mn <= maxSat) {
        visited[p] = 2; // 2 = exterior near-white pixel to knock out
        queue[tail++] = p;
      }
    }
  };

  const lastRowOff = (sh - 1) * sw;
  for (let x = 0; x < sw; x++) {
    trySeed(x);
    trySeed(lastRowOff + x);
  }
  for (let y = 1; y < sh - 1; y++) {
    const rowOff = y * sw;
    trySeed(rowOff);
    trySeed(rowOff + sw - 1);
  }

  while (head < tail) {
    const p = queue[head++];
    const cy = (p / sw) | 0;
    const cx = p - cy * sw;
    if (cx > 0) trySeed(p - 1);
    if (cx + 1 < sw) trySeed(p + 1);
    if (cy > 0) trySeed(p - sw);
    if (cy + 1 < sh) trySeed(p + sw);
  }

  for (let p = 0; p < total; p++) {
    if (visited[p] === 2) {
      rgba[p * 4 + 3] = 0;
    }
  }
}

/**
 * Stage 1: Preprocess source sticker image / canvas into a clean continuous-alpha RGBA buffer.
 *
 * @param {HTMLCanvasElement|OffscreenCanvas|{data: ArrayLike<number>, width: number, height: number}} srcCanvas
 * @param {{ maxDim?: number, whiteThreshold?: number }} [opts]
 * @returns {{ rgba: Uint8ClampedArray, sw: number, sh: number, origW: number, origH: number, downscaleFactor: number } | null}
 */
export function preprocessStickerImage(srcCanvas, { maxDim = 4096, whiteThreshold = 255 } = {}) {
  const src = extractSourceRgba(srcCanvas);
  if (!src) return null;

  const { rawData, origW, origH } = src;
  const effMaxDim = Math.max(64, Number(maxDim) > 0 ? Number(maxDim) : 4096);
  const wt = Number.isFinite(Number(whiteThreshold)) ? Number(whiteThreshold) : 255;
  const needsWhiteKnockout = wt < 255;

  let rgba;
  let sw = origW;
  let sh = origH;
  let downscaleFactor = 1;

  if (Math.max(origW, origH) > effMaxDim) {
    const scale = effMaxDim / Math.max(origW, origH);
    sw = Math.max(16, Math.round(origW * scale));
    sh = Math.max(16, Math.round(origH * scale));
    downscaleFactor = Math.round((sw / origW) * 10000) / 10000;
    rgba = bilinearDownscaleRgba(rawData, origW, origH, sw, sh);
  } else if (needsWhiteKnockout) {
    // Clone before mutating so caller's source canvas/ImageData stays pristine
    rgba = new Uint8ClampedArray(origW * origH * 4);
    rgba.set(rawData.subarray ? rawData.subarray(0, origW * origH * 4) : rawData.slice(0, origW * origH * 4));
  } else if (rawData instanceof Uint8ClampedArray && rawData.length === origW * origH * 4) {
    rgba = rawData;
  } else {
    rgba = new Uint8ClampedArray(
      rawData.buffer && rawData.byteLength >= origW * origH * 4
        ? new Uint8ClampedArray(rawData.buffer, rawData.byteOffset || 0, origW * origH * 4)
        : rawData.slice(0, origW * origH * 4)
    );
  }

  if (needsWhiteKnockout) {
    knockoutExteriorNearWhiteRgba(rgba, sw, sh, wt);
  }

  return {
    rgba,
    sw,
    sh,
    origW,
    origH,
    downscaleFactor,
  };
}
