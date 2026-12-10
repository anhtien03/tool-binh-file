/**
 * PrintKit Sticker Cutline Pipeline — Stage 2: Background & Alpha Segmentation
 *
 * Responsibilities:
 *  1. Defeat the RGBA / PDF SMask whole-sheet rectangle trap:
 *     Inspect both the 2px perimeter strip and exterior-border-connected transparent area.
 *     Activate `ALPHA_CHANNEL` mode ONLY when genuine background/hole transparency exists;
 *     if all 4 edges are solid opaque white with only tiny isolated semi-transparent pixels inside
 *     artwork gradients/shadows, automatically route to `OPAQUE_WHITE_BG` so an A4 page is never
 *     wrapped in a single giant rectangle.
 *  2. `ALPHA_CHANNEL` mode:
 *     Pad by `pad` (default 3), smooth with isotropic 3x3 binomial kernel `[1,2,1; 2,4,2; 1,2,1]/16`
 *     (zero edge bias), threshold `binMask[p] = field[p] >= iso ? 1 : 0`, and compute `isExteriorBg`
 *     via 4-connected BFS from the padded border where `field < iso`.
 *  3. `OPAQUE_WHITE_BG` mode:
 *     Sample background paper RGB from corners/edges, run exterior 4-connected BFS with chroma guard
 *     (`sat <= 10`, preserving pale cream `[246,245,222]` on `[255,255,255]` paper) + local Sobel
 *     gradient guard so flood-fill never leaks across soft edges into enclosed white fur, then build
 *     a two-pass local-contrast sub-pixel coverage field smoothed with `[1,2,1; 2,4,2; 1,2,1]/16`.
 *     All enclosed white regions (Panda's white face, Cat's white chin, Corgi's white paw) remain
 *     `isExteriorBg = 0`, `field = 255`, `binMask = 1`.
 *
 * 100% pure JS — browser, WebWorker, and Node ESM compatible (zero Node-only built-ins or Buffer).
 */

let sharedSegScratchQueue = new Int32Array(0);
let sharedSegRawBuf = new Uint8Array(0);
function getScratchQueue(minLen) {
  if (sharedSegScratchQueue.length < minLen) {
    sharedSegScratchQueue = new Int32Array(minLen);
  }
  return sharedSegScratchQueue;
}
function getScratchRawBuf(minLen) {
  if (sharedSegRawBuf.length < minLen) {
    sharedSegRawBuf = new Uint8Array(minLen);
  }
  return sharedSegRawBuf;
}

/**
 * Apply isotropic 3x3 binomial filter `[1,2,1; 2,4,2; 1,2,1] / 16` for zero-bias sub-pixel anti-aliasing,
 * simultaneously populating `binMask` (`field[p] >= iso ? 1 : 0`) in a single cache-hot pass.
 * Never writes `0` to `field[p]`, preserving OS copy-on-write zero pages on empty background regions!
 *
 * @param {Uint8Array} raw
 * @param {Uint8Array|null} rowActive
 * @param {number} pw
 * @param {number} ph
 * @param {number} iso
 * @returns {{ field: Float32Array, binMask: Uint8Array, maskRowActive: Uint8Array }}
 */
function smoothFieldAndThresholdBinomial3x3(raw, rowActive, pw, ph, iso, exteriorBgMask = null) {
  const total = pw * ph;
  const field = new Float32Array(total);
  const binMask = new Uint8Array(total);
  const maskRowActive = new Uint8Array(ph);
  const iso16 = iso * 16;
  const maxExtVal = Math.max(0, iso - 0.5);

  for (let y = 1; y < ph - 1; y++) {
    if (rowActive && (rowActive[y - 1] | rowActive[y] | rowActive[y + 1]) === 0) {
      continue;
    }
    const row = y * pw;
    const rUp = row - pw;
    const rDn = row + pw;
    let hasFgOnRow = 0;
    for (let x = 1; x < pw - 1; x++) {
      const sum16 =
        raw[rUp + x - 1] + (raw[rUp + x] << 1) + raw[rUp + x + 1] +
        (raw[row + x - 1] << 1) + (raw[row + x] << 2) + (raw[row + x + 1] << 1) +
        raw[rDn + x - 1] + (raw[rDn + x] << 1) + raw[rDn + x + 1];
      if (sum16 === 0) continue;
      const p = row + x;
      if (exteriorBgMask && exteriorBgMask[p]) {
        // Never allow 3x3 binomial smoothing across concave U-bends to flip a confirmed exterior paper pixel into foreground!
        const val = sum16 * 0.0625;
        field[p] = val < maxExtVal ? val : maxExtVal;
        continue;
      }
      field[p] = sum16 * 0.0625;
      if (sum16 >= iso16) {
        binMask[p] = 1;
        hasFgOnRow = 1;
      }
    }
    if (hasFgOnRow) maskRowActive[y] = 1;
  }
  return { field, binMask, maskRowActive };
}

/**
 * Sample background paper RGB from the 4 corners and perimeter edge checkpoints (median of light neutral samples).
 *
 * @param {Uint8ClampedArray} rgba
 * @param {number} sw
 * @param {number} sh
 * @returns {[number, number, number]}
 */
function samplePaperBackgroundRgb(rgba, sw, sh) {
  const sampleCoords = [
    [0, 0],
    [sw - 1, 0],
    [0, sh - 1],
    [sw - 1, sh - 1],
    [Math.min(sw - 1, 1), Math.min(sh - 1, 1)],
    [Math.max(0, sw - 2), Math.min(sh - 1, 1)],
    [Math.min(sw - 1, 1), Math.max(0, sh - 2)],
    [Math.max(0, sw - 2), Math.max(0, sh - 2)],
  ];
  for (let k = 1; k <= 4; k++) {
    const tx = Math.floor((sw * k) / 5);
    const ty = Math.floor((sh * k) / 5);
    sampleCoords.push([tx, 0], [tx, sh - 1], [0, ty], [sw - 1, ty]);
  }

  const rs = [];
  const gs = [];
  const bs = [];
  for (let s = 0; s < sampleCoords.length; s++) {
    const cx = sampleCoords[s][0];
    const cy = sampleCoords[s][1];
    const ci = (cy * sw + cx) * 4;
    const a = rgba[ci + 3];
    const r = rgba[ci];
    const g = rgba[ci + 1];
    const b = rgba[ci + 2];
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    if (a >= 200 && r >= 222 && g >= 222 && b >= 222 && sat <= 18) {
      rs.push(r);
      gs.push(g);
      bs.push(b);
    }
  }

  if (rs.length === 0) return [255, 255, 255];
  rs.sort((a, b) => a - b);
  gs.sort((a, b) => a - b);
  bs.sort((a, b) => a - b);
  const mid = rs.length >> 1;
  return [rs[mid], gs[mid], bs[mid]];
}

/**
 * Analyze image transparency topology to defeat the RGBA / PDF SMask whole-sheet rectangle trap.
 *
 * @param {Uint8ClampedArray} rgba
 * @param {number} sw
 * @param {number} sh
 * @param {number} iso
 */
function analyzeTransparencyTopology(rgba, sw, sh, iso) {
  const totalPx = sw * sh;

  // Inspect 2px thick perimeter border strip FIRST (only ~0.2% of pixels!)
  let borderTotal = 0;
  let borderTransparent = 0;
  let borderOpaqueWhite = 0;

  const inspectBorderPixel = (x, y) => {
    borderTotal++;
    const i = (y * sw + x) * 4;
    const a = rgba[i + 3];
    if (a < iso) {
      borderTransparent++;
      return;
    }
    if (a >= 250) {
      const r = rgba[i];
      const g = rgba[i + 1];
      const b = rgba[i + 2];
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
      if (r >= 235 && g >= 235 && b >= 235 && mx - mn <= 16) {
        borderOpaqueWhite++;
      }
    }
  };

  const strip = Math.min(2, Math.floor(Math.min(sw, sh) / 2));
  for (let y = 0; y < strip; y++) {
    for (let x = 0; x < sw; x++) {
      inspectBorderPixel(x, y);
      if (sh - 1 - y > y) inspectBorderPixel(x, sh - 1 - y);
    }
  }
  for (let y = strip; y < sh - strip; y++) {
    for (let x = 0; x < strip; x++) {
      inspectBorderPixel(x, y);
      if (sw - 1 - x > x) inspectBorderPixel(sw - 1 - x, y);
    }
  }

  const borderTransparencyRatio = borderTotal > 0 ? borderTransparent / borderTotal : 0;
  const borderOpaqueWhiteRatio = borderTotal > 0 ? borderOpaqueWhite / borderTotal : 0;

  // Instant O(perimeter) fast path: if 2px perimeter strip itself already has >= 16 transparent pixels
  // AND >= 8% border transparency, it is guaranteed ALPHA_CHANNEL without scanning 35MB of interior RGBA!
  if (borderTransparent >= 16 && borderTransparencyRatio >= 0.08) {
    return {
      transparentCount: borderTransparent,
      borderTransparencyRatio,
      extTransparentRatio: borderTransparencyRatio,
      hasTransparency: true,
    };
  }

  let transparentCount = 0;
  for (let p = 0; p < totalPx; p++) {
    if (rgba[p * 4 + 3] < iso) transparentCount++;
  }

  if (transparentCount < 16) {
    return {
      transparentCount,
      borderTransparencyRatio,
      extTransparentRatio: 0,
      hasTransparency: false,
    };
  }

  // Check 4 corners for genuine corner transparency
  const cornerIdxs = [
    0,
    (sw - 1) * 4,
    (sh - 1) * sw * 4,
    ((sh - 1) * sw + (sw - 1)) * 4,
  ];
  let cornersTransparentCount = 0;
  for (let c = 0; c < 4; c++) {
    if (rgba[cornerIdxs[c] + 3] < iso) cornersTransparentCount++;
  }

  if (borderTransparencyRatio >= 0.08) {
    return {
      transparentCount,
      borderTransparencyRatio,
      extTransparentRatio: borderTransparencyRatio,
      hasTransparency: true,
    };
  }

  // Otherwise (borderTransparencyRatio < 0.08 while transparentCount >= 16):
  // Measure exact exterior-border-connected transparent coverage via 4-connected BFS from the image perimeter.
  const visited = new Uint8Array(totalPx);
  const queue = new Int32Array(totalPx);
  let head = 0;
  let tail = 0;

  const trySeed = (p) => {
    if (!visited[p] && rgba[p * 4 + 3] < iso) {
      visited[p] = 1;
      queue[tail++] = p;
    }
  };

  const botOff = (sh - 1) * sw;
  for (let x = 0; x < sw; x++) {
    trySeed(x);
    trySeed(botOff + x);
  }
  for (let y = 1; y < sh - 1; y++) {
    const rOff = y * sw;
    trySeed(rOff);
    trySeed(rOff + sw - 1);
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

  const extTransparentCount = tail;
  const extTransparentRatio = extTransparentCount / totalPx;
  const interiorHoleCount = transparentCount - extTransparentCount;
  const hasInteriorHoleWithTransparentCorners = cornersTransparentCount >= 1 && interiorHoleCount >= 16;
  const hasTransparentCorners = cornersTransparentCount >= 3;

  // Hard guard against the opaque-white SMask page trap:
  // If all 4 image edges are solid opaque white and exterior-connected transparency is negligible,
  // isolated interior semi-transparent pixels MUST NOT trigger ALPHA_CHANNEL whole-page wrapping!
  const allEdgesOpaqueWhite =
    borderOpaqueWhiteRatio >= 0.88 &&
    borderTransparencyRatio < 0.04 &&
    extTransparentRatio < 0.02 &&
    cornersTransparentCount === 0;

  const hasTransparency =
    !allEdgesOpaqueWhite &&
    transparentCount >= 16 &&
    (borderTransparencyRatio >= 0.08 ||
      extTransparentRatio >= 0.03 ||
      hasInteriorHoleWithTransparentCorners ||
      hasTransparentCorners);

  return {
    transparentCount,
    borderTransparencyRatio,
    extTransparentRatio,
    hasTransparency,
  };
}

/**
 * Compute local 3x3 Sobel luminance gradient magnitude (`0..255` normalized scale) at pixel `(x, y)`.
 *
 * @param {Uint8ClampedArray} rgba
 * @param {number} sw
 * @param {number} sh
 * @param {number} x
 * @param {number} y
 * @returns {number}
 */
function localSobelGradientMag(rgba, sw, sh, x, y) {
  const x0 = x > 0 ? x - 1 : 0;
  const x2 = x + 1 < sw ? x + 1 : sw - 1;
  const y0 = y > 0 ? y - 1 : 0;
  const y2 = y + 1 < sh ? y + 1 : sh - 1;

  const lumAt = (px, py) => {
    const i = (py * sw + px) * 4;
    return 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  };

  const l00 = lumAt(x0, y0);
  const l10 = lumAt(x, y0);
  const l20 = lumAt(x2, y0);
  const l01 = lumAt(x0, y);
  const l21 = lumAt(x2, y);
  const l02 = lumAt(x0, y2);
  const l12 = lumAt(x, y2);
  const l22 = lumAt(x2, y2);

  const gx = (l20 + 2 * l21 + l22) - (l00 + 2 * l01 + l02);
  const gy = (l02 + 2 * l12 + l22) - (l00 + 2 * l10 + l20);
  return Math.hypot(gx, gy) * 0.25;
}

/**
 * Stage 2: Segment foreground sticker field, binary mask, and exterior background mask.
 *
 * @param {{ rgba: Uint8ClampedArray, sw: number, sh: number }} prep
 * @param {{ pad?: number, alphaThreshold?: number, whiteThreshold?: number }} [opts]
 */
export function segmentStickerBackground(
  prep,
  { pad = 3, alphaThreshold = 116, whiteThreshold = 242, hasManualBrushErase = false } = {}
) {
  const { rgba, sw, sh } = prep;
  const effPad = Math.max(2, Math.round(Number(pad) || 3));
  const pw = sw + effPad * 2;
  const ph = sh + effPad * 2;
  const totalPadded = pw * ph;
  const iso = Math.max(24, Math.min(230, Number(alphaThreshold) || 116));
  const effWhiteThreshold = Math.max(160, Math.min(254, Number(whiteThreshold) || 242));

  const topo = analyzeTransparencyTopology(rgba, sw, sh, iso);
  const hasTransparency = topo.hasTransparency;
  const segmentationMode = hasTransparency ? 'ALPHA_CHANNEL' : 'OPAQUE_WHITE_BG';
  const borderTransparencyRatio = Math.round(topo.borderTransparencyRatio * 10000) / 10000;

  if (hasTransparency) {
    const raw = getScratchRawBuf(totalPadded);
    raw.fill(0, 0, totalPadded);
    const rowActive = new Uint8Array(ph);

    for (let y = 0; y < sh; y++) {
      const srcRow = y * sw;
      const dstY = y + effPad;
      const dstRow = dstY * pw + effPad;
      let nonZero = 0;
      for (let x = 0; x < sw; x++) {
        const a = rgba[(srcRow + x) * 4 + 3];
        if (a !== 0) {
          raw[dstRow + x] = a;
          nonZero = 1;
        }
      }
      if (nonZero) rowActive[dstY] = 1;
    }

    const { field, binMask, maskRowActive } = smoothFieldAndThresholdBinomial3x3(raw, rowActive, pw, ph, iso);

    // Exterior background flood from padded border where field < iso (!binMask[p]).
    // Empty rows fill via native SIMD `.fill(1)` in O(1); active rows use forward/backward sweep + frontier BFS!
    const isExteriorBg = new Uint8Array(totalPadded);
    isExteriorBg.fill(1, 0, pw);
    isExteriorBg.fill(1, (ph - 1) * pw, totalPadded);
    for (let y = 1; y < ph - 1; y++) {
      const rOff = y * pw;
      if (!maskRowActive[y]) {
        isExteriorBg.fill(1, rOff, rOff + pw);
        continue;
      }
      isExteriorBg[rOff] = 1;
      isExteriorBg[rOff + pw - 1] = 1;
      for (let x = 1; x < pw - 1; x++) {
        const p = rOff + x;
        if (!binMask[p] && (isExteriorBg[p - 1] || isExteriorBg[p - pw])) {
          isExteriorBg[p] = 1;
        }
      }
    }

    const queue = getScratchQueue(totalPadded);
    let head = 0;
    let tail = 0;

    for (let y = ph - 2; y >= 1; y--) {
      if (!maskRowActive[y] && !maskRowActive[y - 1] && !maskRowActive[y + 1]) {
        continue;
      }
      const rOff = y * pw;
      for (let x = pw - 2; x >= 1; x--) {
        const p = rOff + x;
        if (binMask[p]) continue;
        if (!isExteriorBg[p]) {
          if (isExteriorBg[p + 1] || isExteriorBg[p + pw]) {
            isExteriorBg[p] = 1;
          } else {
            continue;
          }
        }
        if (
          (!isExteriorBg[p - 1] && !binMask[p - 1]) ||
          (!isExteriorBg[p - pw] && !binMask[p - pw]) ||
          (!isExteriorBg[p + 1] && !binMask[p + 1]) ||
          (!isExteriorBg[p + pw] && !binMask[p + pw])
        ) {
          queue[tail++] = p;
        }
      }
    }

    while (head < tail) {
      const p = queue[head++];
      const n0 = p - 1;
      if (!isExteriorBg[n0] && !binMask[n0]) { isExteriorBg[n0] = 1; queue[tail++] = n0; }
      const n1 = p + 1;
      if (!isExteriorBg[n1] && !binMask[n1]) { isExteriorBg[n1] = 1; queue[tail++] = n1; }
      const n2 = p - pw;
      if (!isExteriorBg[n2] && !binMask[n2]) { isExteriorBg[n2] = 1; queue[tail++] = n2; }
      const n3 = p + pw;
      if (!isExteriorBg[n3] && !binMask[n3]) { isExteriorBg[n3] = 1; queue[tail++] = n3; }
    }

    return {
      field,
      binMask,
      isExteriorBg,
      pw,
      ph,
      pad: effPad,
      iso,
      hasTransparency: true,
      segmentationMode,
      borderTransparencyRatio,
      bgRgb: [255, 255, 255],
    };
  }

  // OPAQUE_WHITE_BG mode
  const bgRgb = samplePaperBackgroundRgb(rgba, sw, sh);
  const bgR = bgRgb[0];
  const bgG = bgRgb[1];
  const bgB = bgRgb[2];
  const maxBgDist = Math.max(8, 255 - effWhiteThreshold + 3);
  const maxBgDistSq = maxBgDist * maxBgDist;

  // Pre-classify exterior paper candidates in a sequential L1-cache row scan (zero `(p / pw)` divisions!),
  // then run Forward/Backward scanline propagation + residual frontier BFS for 100% exact 4-connected flood-fill!
  const paperCand = getScratchRawBuf(totalPadded);
  paperCand.fill(1, 0, totalPadded);

  for (let iy = 0; iy < sh; iy++) {
    const srcRow = iy * sw;
    const dstRow = (iy + effPad) * pw + effPad;
    for (let ix = 0; ix < sw; ix++) {
      const idx = (srcRow + ix) * 4;
      const a = rgba[idx + 3];
      if (a < 64) continue; // remains paperCand = 1

      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      // Fast exact-background shortcut (pure flat paper pixel -> dSq = 0 <= 30.25, sat <= 10)
      if (r === bgR && g === bgG && b === bgB) continue;

      if (r < effWhiteThreshold || g < effWhiteThreshold || b < effWhiteThreshold) {
        paperCand[dstRow + ix] = 0;
        continue;
      }

      const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
      if (mx - mn > 10) {
        paperCand[dstRow + ix] = 0;
        continue;
      }

      const dr = r - bgR;
      const dg = g - bgG;
      const db = b - bgB;
      const dSq = dr * dr + dg * dg + db * db;
      if (dSq > maxBgDistSq) {
        paperCand[dstRow + ix] = 0;
      } else if (dSq > 30.25 && localSobelGradientMag(rgba, sw, sh, ix, iy) >= 16) {
        paperCand[dstRow + ix] = 0;
      }
    }
  }

  const isExteriorBg = new Uint8Array(totalPadded);
  isExteriorBg.fill(1, 0, pw);
  isExteriorBg.fill(1, (ph - 1) * pw, totalPadded);
  for (let y = 1; y < ph - 1; y++) {
    const rOff = y * pw;
    isExteriorBg[rOff] = 1;
    isExteriorBg[rOff + pw - 1] = 1;
    for (let x = 1; x < pw - 1; x++) {
      const p = rOff + x;
      if (paperCand[p] && (isExteriorBg[p - 1] || isExteriorBg[p - pw])) {
        isExteriorBg[p] = 1;
      }
    }
  }

  const queue = getScratchQueue(totalPadded);
  let head = 0;
  let tail = 0;

  for (let y = ph - 2; y >= 1; y--) {
    const rOff = y * pw;
    for (let x = pw - 2; x >= 1; x--) {
      const p = rOff + x;
      if (!paperCand[p]) continue;
      if (!isExteriorBg[p]) {
        if (isExteriorBg[p + 1] || isExteriorBg[p + pw]) {
          isExteriorBg[p] = 1;
        } else {
          continue;
        }
      }
      if (
        (!isExteriorBg[p - 1] && paperCand[p - 1]) ||
        (!isExteriorBg[p - pw] && paperCand[p - pw]) ||
        (!isExteriorBg[p + 1] && paperCand[p + 1]) ||
        (!isExteriorBg[p + pw] && paperCand[p + pw])
      ) {
        queue[tail++] = p;
      }
    }
  }

  while (head < tail) {
    const p = queue[head++];
    const n0 = p - 1;
    if (!isExteriorBg[n0] && paperCand[n0]) { isExteriorBg[n0] = 1; queue[tail++] = n0; }
    const n1 = p + 1;
    if (!isExteriorBg[n1] && paperCand[n1]) { isExteriorBg[n1] = 1; queue[tail++] = n1; }
    const n2 = p - pw;
    if (!isExteriorBg[n2] && paperCand[n2]) { isExteriorBg[n2] = 1; queue[tail++] = n2; }
    const n3 = p + pw;
    if (!isExteriorBg[n3] && paperCand[n3]) { isExteriorBg[n3] = 1; queue[tail++] = n3; }
  }

  // Surgical Narrow White-Paper Slot Opener (strictly 4-connected so 1-px diagonal black strokes are NEVER crossed!):
  // Opens small trapped exterior white-paper bays (e.g. Car lightning slot under rear wheel & Panda bamboo leaf armpits)
  // that were pinched at a 1-px Sobel halo mouth, WITHOUT ever entering printed-dieline moats or interior white character fur.
  const openedBay = new Uint8Array(totalPadded);
  {
    const maxBayAreaPx = Math.max(750, Math.min(1600, Math.round(sw * sh * 0.0009)));
    const bayCand = new Uint8Array(totalPadded);
    for (let iy = 0; iy < sh; iy++) {
      const srcRow = iy * sw;
      const dstRow = (iy + effPad) * pw + effPad;
      for (let ix = 0; ix < sw; ix++) {
        const p = dstRow + ix;
        if (isExteriorBg[p]) continue;
        const idx = (srcRow + ix) * 4;
        if (rgba[idx + 3] < 64) continue;
        const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
        if (r < effWhiteThreshold || g < effWhiteThreshold || b < effWhiteThreshold) continue;
        const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
        const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
        if (mx - mn > 10) continue;
        const dr = r - bgR, dg = g - bgG, db = b - bgB;
        if (dr * dr + dg * dg + db * db <= maxBgDistSq) {
          bayCand[p] = 1;
        }
      }
    }

    const bayVisited = new Uint8Array(totalPadded);
    const compPixels = [];
    const nOff4 = [-1, 1, -pw, pw];
    const nDx4 = [-1, 1, 0, 0];
    const nDy4 = [0, 0, -1, 1];

    for (let iy = 1; iy < sh - 1; iy++) {
      const dstRow = (iy + effPad) * pw + effPad;
      for (let ix = 1; ix < sw - 1; ix++) {
        const seedP = dstRow + ix;
        if (!bayCand[seedP] || bayVisited[seedP]) continue;
        // Must start from a pixel directly 4-adjacent to confirmed exterior background (1-px pinched slot mouth!)
        if (
          !isExteriorBg[seedP - 1] &&
          !isExteriorBg[seedP + 1] &&
          !isExteriorBg[seedP - pw] &&
          !isExteriorBg[seedP + pw]
        ) {
          continue;
        }

        compPixels.length = 0;
        bayVisited[seedP] = 1;
        compPixels.push(seedP);
        let bHead = 0;
        let overflowed = false;
        let extMouthContacts = 0;
        let inkRimSamples = 0;
        let solidInkBehindCount = 0;

        while (bHead < compPixels.length) {
          const p = compPixels[bHead++];
          const py = (p / pw) | 0;
          const px = p - py * pw;
          let pTouchesExt = false;
          for (let dir = 0; dir < 4; dir++) {
            const q = p + nOff4[dir];
            if (isExteriorBg[q]) {
              pTouchesExt = true;
            } else if (bayCand[q]) {
              if (!bayVisited[q]) {
                bayVisited[q] = 1;
                compPixels.push(q);
                if (compPixels.length > maxBayAreaPx) {
                  overflowed = true;
                }
              }
            } else if (!overflowed) {
              // Non-white 4-neighbor boundary: verify thick dark/chromatic sticker ink 2 AND 4 px behind it!
              const dx = nDx4[dir];
              const dy = nDy4[dir];
              const sx2 = px + dx * 2 - effPad;
              const sy2 = py + dy * 2 - effPad;
              const sx4 = px + dx * 4 - effPad;
              const sy4 = py + dy * 4 - effPad;
              if (sx4 >= 0 && sx4 < sw && sy4 >= 0 && sy4 < sh && sx2 >= 0 && sx2 < sw && sy2 >= 0 && sy2 < sh) {
                const gp2 = (sy2 + effPad) * pw + (sx2 + effPad);
                const gp4 = (sy4 + effPad) * pw + (sx4 + effPad);
                if (!isExteriorBg[gp2] && !isExteriorBg[gp4]) {
                  inkRimSamples++;
                  const si2 = (sy2 * sw + sx2) * 4;
                  const si4 = (sy4 * sw + sx4) * 4;
                  const mx2 = Math.max(rgba[si2], rgba[si2 + 1], rgba[si2 + 2]);
                  const mn2 = Math.min(rgba[si2], rgba[si2 + 1], rgba[si2 + 2]);
                  const mx4 = Math.max(rgba[si4], rgba[si4 + 1], rgba[si4 + 2]);
                  const mn4 = Math.min(rgba[si4], rgba[si4 + 1], rgba[si4 + 2]);
                  if ((mx2 < 185 || mx2 - mn2 >= 28) && (mx4 < 205 || mx4 - mn4 >= 28)) {
                    solidInkBehindCount++;
                  }
                }
              }
            }
          }
          if (pTouchesExt) extMouthContacts++;
        }

        // Reject wide outer perimeter strips (mouth > 6 px); true narrow slots have a narrow pinched mouth (1..6 px)!
        const solidRatio = inkRimSamples > 0 ? solidInkBehindCount / inkRimSamples : 0;
        if (
          !overflowed &&
          compPixels.length >= 6 &&
          compPixels.length <= maxBayAreaPx &&
          extMouthContacts >= 1 &&
          extMouthContacts <= Math.max(6, Math.round(Math.sqrt(compPixels.length) * 0.45)) &&
          inkRimSamples >= 8 &&
          solidRatio >= 0.72
        ) {
          for (let k = 0; k < compPixels.length; k++) {
            const bp = compPixels[k];
            isExteriorBg[bp] = 1;
            openedBay[bp] = 1;
          }
        }
      }
    }
  }

  // Two-pass local-contrast sub-pixel coverage field:
  // Enclosed interior pixels (including Panda's white face, Cat's white chin, Corgi's white paw)
  // have isExteriorBg = 0 and touchesBgMask = 0 -> raw = 255 -> field = 255 -> binMask = 1.
  const touchesBgMask = new Uint8Array(totalPadded);
  for (let y = 0; y < sh; y++) {
    const dstRow = (y + effPad) * pw + effPad;
    for (let x = 0; x < sw; x++) {
      const p = dstRow + x;
      if (!isExteriorBg[p] && (isExteriorBg[p - 1] || isExteriorBg[p + 1] || isExteriorBg[p - pw] || isExteriorBg[p + pw])) {
        touchesBgMask[p] = 1;
      }
    }
  }

  const raw = getScratchRawBuf(totalPadded);
  raw.fill(0, 0, totalPadded);
  const rowActive = new Uint8Array(ph);
  for (let y = 0; y < sh; y++) {
    const dstY = y + effPad;
    const dstRow = dstY * pw + effPad;
    const srcRow = y * sw;
    let nonZero = 0;
    for (let x = 0; x < sw; x++) {
      const p = dstRow + x;
      const pxAlpha = rgba[(srcRow + x) * 4 + 3];
      if (isExteriorBg[p] || (hasManualBrushErase && pxAlpha < 16)) {
        continue;
      }
      nonZero = 1;
      if (!touchesBgMask[p]) {
        raw[p] = hasManualBrushErase && pxAlpha < 250 ? pxAlpha : 255;
      } else {
        const i = (srcRow + x) * 4;
        const dr = rgba[i] - bgR;
        const dg = rgba[i + 1] - bgG;
        const db = rgba[i + 2] - bgB;
        const dBg = Math.sqrt(dr * dr + dg * dg + db * db);

        let maxInDist = dBg;
        const yMin = y >= 2 ? y - 2 : 0;
        const yMax = y + 2 < sh ? y + 2 : sh - 1;
        const xMin = x >= 2 ? x - 2 : 0;
        const xMax = x + 2 < sw ? x + 2 : sw - 1;
        for (let ny = yMin; ny <= yMax; ny++) {
          const nDstRow = (ny + effPad) * pw + effPad;
          const nSrcRow = ny * sw;
          for (let nx = xMin; nx <= xMax; nx++) {
            const np = nDstRow + nx;
            if (isExteriorBg[np]) continue;
            const ni = (nSrcRow + nx) * 4;
            const idr = rgba[ni] - bgR;
            const idg = rgba[ni + 1] - bgG;
            const idb = rgba[ni + 2] - bgB;
            const idDist = Math.sqrt(idr * idr + idg * idg + idb * idb);
            if (!touchesBgMask[np]) {
              if (idDist > maxInDist) maxInDist = idDist;
            } else if (idDist * 0.9 > maxInDist) {
              maxInDist = idDist * 0.9;
            }
          }
        }
        const denom = Math.max(18, maxInDist);
        const cov = Math.max(0, Math.min(255, (dBg / denom) * 255));
        raw[p] = Math.round(hasManualBrushErase && pxAlpha < 250 ? (cov * pxAlpha) / 255 : cov);
      }
    }
    if (nonZero) rowActive[dstY] = 1;
  }

  const { field, binMask } = smoothFieldAndThresholdBinomial3x3(raw, rowActive, pw, ph, iso, openedBay);

  return {
    field,
    binMask,
    isExteriorBg,
    pw,
    ph,
    pad: effPad,
    iso,
    hasTransparency: false,
    segmentationMode,
    borderTransparencyRatio,
    bgRgb,
  };
}
