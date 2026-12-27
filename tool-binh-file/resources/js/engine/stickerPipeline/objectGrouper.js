/**
 * PrintKit Sticker Cutline Pipeline — Stage 3: Object Grouping & Safe Touching-Split
 *
 * Responsibilities:
 *  1. 8-Connected Component Labeling (`labelComponents8`) so 1px diagonal strokes never fragment.
 *  2. Safe Touching-Split (strictly opt-in via `autoSplitTouching === true`):
 *     - When `autoSplitTouching === false`: NEVER run any split (`autoSplitCount = 0`, `isPrintedDielineSheet = false`).
 *     - When `autoSplitTouching === true`:
 *       (a) Strict Printed-Dieline-Sheet Detector (`!seg.hasTransparency`): verifies outer thin dark border
 *           (`<= 4px`) backed inward by a continuous bright white moat (`lum >= 225, sat <= 24`), cost-weighted
 *           geodesic watershed (`O(W*H)` Dial bucket queue) snapping seams onto touching printed outlines,
 *           and `O(W*H)` flat typed-array region adjacency contraction requiring dual white-moat + dark-dieline
 *           sandwich invariants (`isPrintedDielineSheet = true`).
 *       (b) Otherwise (transparent PNGs OR borderless white-bg characters like Panda, Cat, Corgi):
 *           Fills interior holes of each component's entire silhouette first (`fillInteriorHolesBin`) so
 *           white faces/chins/paws stay 100% solid single silhouettes, then runs a fast `O(W*H)` 2-pass
 *           Chamfer Distance Transform to split ONLY genuine narrow pinch-bridges between full-sized stickers
 *           (e.g. `Star + Cloud`).
 *  3. Satellite Ornament Grouping via True Boundary Euclidean Distance:
 *     - Uses a flat typed-array Spatial Hash Grid over actual component boundary pixels (not coarse AABB!).
 *     - Protects against major-to-major fusion when `autoSplitTouching || autoSplitCount > 0`.
 *     - Captures decorative ornaments (`<= 6%` of parent area) with adaptive radius up to `5.5 mm`
 *       (e.g. Cat's `3.38 mm` star on A4) subject to 2nd-nearest major ambiguity check (`d1 <= d2 * 0.62`).
 *  4. Transitive Row-Band Clustering for natural top-to-bottom, left-to-right reading order (`groupId = 0..N-1`).
 *
 * 100% pure JS — browser, WebWorker, and Node ESM compatible (zero Node-only built-ins or Buffer).
 */

/**
 * Ultra-fast 2-Pass Scanline 8-Connected Component Labeling with Union-Find (`O(W*H)` streaming, 0 BFS queues).
 * Ensures 1px diagonal strokes stay connected as a single component while preserving OS zero pages on background rows.
 *
 * @param {Uint8Array} mask
 * @param {number} pw
 * @param {number} ph
 * @returns {{ labels: Int32Array, comps: Array<{ label: number, area: number, minX: number, maxX: number, minY: number, maxY: number, cx: number, cy: number }> }}
 */
export function labelComponents8(mask, pw, ph) {
  const total = pw * ph;
  const labels = new Int32Array(total);
  if (pw <= 0 || ph <= 0) return { labels, comps: [] };

  let cap = Math.max(256, Math.min(65536, ((pw + ph) * 2) | 0));
  let ufParent = new Int32Array(cap);
  let provArea = new Int32Array(cap);
  let provMinX = new Int32Array(cap);
  let provMaxX = new Int32Array(cap);
  let provMinY = new Int32Array(cap);
  let provMaxY = new Int32Array(cap);
  let provSumX = new Float64Array(cap);
  let provSumY = new Float64Array(cap);

  const growProv = () => {
    const nextCap = cap * 2;
    const growI32 = (src) => {
      const dst = new Int32Array(nextCap);
      dst.set(src);
      return dst;
    };
    const growF64 = (src) => {
      const dst = new Float64Array(nextCap);
      dst.set(src);
      return dst;
    };
    ufParent = growI32(ufParent);
    provArea = growI32(provArea);
    provMinX = growI32(provMinX);
    provMaxX = growI32(provMaxX);
    provMinY = growI32(provMinY);
    provMaxY = growI32(provMaxY);
    provSumX = growF64(provSumX);
    provSumY = growF64(provSumY);
    cap = nextCap;
  };

  const ufFind = (x) => {
    let r = x;
    while (ufParent[r] !== r) r = ufParent[r];
    let c = x;
    while (c !== r) {
      const nxt = ufParent[c];
      ufParent[c] = r;
      c = nxt;
    }
    return r;
  };

  const ufUnite = (a, b) => {
    let ra = a;
    while (ufParent[ra] !== ra) ra = ufParent[ra];
    let rb = b;
    while (ufParent[rb] !== rb) rb = ufParent[rb];
    if (ra === rb) return ra;
    if (ra < rb) {
      ufParent[rb] = ra;
      return ra;
    }
    ufParent[ra] = rb;
    return rb;
  };

  const rowMinX = new Int32Array(ph).fill(-1);
  const rowMaxX = new Int32Array(ph).fill(-1);
  let nextProv = 0;

  for (let y = 0; y < ph; y++) {
    const rowOff = y * pw;
    const hasU = y > 0;
    let rMin = -1;
    let rMax = -1;

    for (let x = 0; x < pw; x++) {
      const p = rowOff + x;
      if (!mask[p]) continue;

      if (rMin === -1) rMin = x;
      rMax = x;

      const left = x > 0 ? labels[p - 1] : 0;
      let lbl = 0;

      if (left > 0) {
        // `p - 1` is already 8-adjacent to `ul` and `up`; only `ur` can introduce an unmerged branch!
        lbl = left;
        if (hasU && x + 1 < pw) {
          const ur = labels[p - pw + 1];
          if (ur > 0 && ur !== lbl) lbl = ufUnite(lbl, ur);
        }
      } else {
        const up = hasU ? labels[p - pw] : 0;
        if (up > 0) {
          // `up` is already 4-adjacent to `ul` and `ur` on row `y - 1`!
          lbl = up;
        } else {
          const ul = hasU && x > 0 ? labels[p - pw - 1] : 0;
          const ur = hasU && x + 1 < pw ? labels[p - pw + 1] : 0;
          if (ul > 0) {
            lbl = ul;
            if (ur > 0 && ur !== lbl) lbl = ufUnite(lbl, ur);
          } else if (ur > 0) {
            lbl = ur;
          } else {
            nextProv++;
            if (nextProv >= cap) growProv();
            lbl = nextProv;
            ufParent[lbl] = lbl;
            provMinX[lbl] = x;
            provMaxX[lbl] = x;
            provMinY[lbl] = y;
            provMaxY[lbl] = y;
          }
        }
      }

      labels[p] = lbl;
      provArea[lbl]++;
      provSumX[lbl] += x;
      provSumY[lbl] += y;
      if (x < provMinX[lbl]) provMinX[lbl] = x;
      if (x > provMaxX[lbl]) provMaxX[lbl] = x;
      if (y > provMaxY[lbl]) provMaxY[lbl] = y;
    }

    if (rMin !== -1) {
      rowMinX[y] = rMin;
      rowMaxX[y] = rMax;
    }
  }

  if (nextProv === 0) {
    return { labels, comps: [] };
  }

  // Merge provisional run stats into canonical roots and build compact 1..K remapping table
  const remap = new Int32Array(nextProv + 1);
  const comps = [];
  let needRelabelPass = false;

  for (let id = 1; id <= nextProv; id++) {
    const r = ufFind(id);
    if (r !== id) {
      needRelabelPass = true;
      provArea[r] += provArea[id];
      provSumX[r] += provSumX[id];
      provSumY[r] += provSumY[id];
      if (provMinX[id] < provMinX[r]) provMinX[r] = provMinX[id];
      if (provMaxX[id] > provMaxX[r]) provMaxX[r] = provMaxX[id];
      if (provMinY[id] < provMinY[r]) provMinY[r] = provMinY[id];
      if (provMaxY[id] > provMaxY[r]) provMaxY[r] = provMaxY[id];
    }
  }

  let finalCount = 0;
  for (let id = 1; id <= nextProv; id++) {
    const r = ufFind(id);
    if (r === id) {
      finalCount++;
      remap[id] = finalCount;
      if (finalCount !== id) needRelabelPass = true;
      const area = provArea[id];
      comps.push({
        label: finalCount,
        area,
        minX: provMinX[id],
        maxX: provMaxX[id],
        minY: provMinY[id],
        maxY: provMaxY[id],
        cx: provSumX[id] / area,
        cy: provSumY[id] / area,
      });
    } else {
      remap[id] = remap[r];
    }
  }

  if (needRelabelPass) {
    for (let y = 0; y < ph; y++) {
      const x0 = rowMinX[y];
      if (x0 === -1) continue;
      const x1 = rowMaxX[y];
      const rowOff = y * pw;
      for (let x = x0; x <= x1; x++) {
        const p = rowOff + x;
        const v = labels[p];
        if (v > 0) labels[p] = remap[v];
      }
    }
  }

  return { labels, comps };
}

/**
 * Fill all enclosed interior holes of a binary mask via exterior 4-connected BFS from the grid perimeter.
 *
 * @param {Uint8Array} mask
 * @param {number} w
 * @param {number} h
 * @returns {Uint8Array}
 */
function fillInteriorHolesBin(mask, w, h) {
  const total = w * h;
  const ext = new Uint8Array(total);
  const q = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const push = (p) => {
    if (!ext[p] && !mask[p]) {
      ext[p] = 1;
      q[tail++] = p;
    }
  };

  const bot = (h - 1) * w;
  for (let x = 0; x < w; x++) {
    push(x);
    push(bot + x);
  }
  for (let y = 1; y < h - 1; y++) {
    const r = y * w;
    push(r);
    push(r + w - 1);
  }

  while (head < tail) {
    const p = q[head++];
    const y = (p / w) | 0;
    const x = p - y * w;
    if (x > 0) push(p - 1);
    if (x + 1 < w) push(p + 1);
    if (y > 0) push(p - w);
    if (y + 1 < h) push(p + w);
  }

  const out = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    out[i] = ext[i] ? 0 : 1;
  }
  return out;
}

function erodeBinMask8(mask, w, h, rad) {
  let cur = mask;
  for (let step = 0; step < rad; step++) {
    const nxt = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        if (
          cur[i] &&
          cur[i - 1] && cur[i + 1] && cur[i - w] && cur[i + w] &&
          cur[i - w - 1] && cur[i - w + 1] && cur[i + w - 1] && cur[i + w + 1]
        ) {
          nxt[i] = 1;
        }
      }
    }
    cur = nxt;
  }
  return cur;
}

function dilateBinMask8(mask, w, h, rad) {
  let cur = mask;
  for (let step = 0; step < rad; step++) {
    const nxt = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        if (
          cur[i] ||
          cur[i - 1] || cur[i + 1] || cur[i - w] || cur[i + w] ||
          cur[i - w - 1] || cur[i - w + 1] || cur[i + w - 1] || cur[i + w + 1]
        ) {
          nxt[i] = 1;
        }
      }
    }
    cur = nxt;
  }
  return cur;
}

/**
 * Attempt Branch (a): Strict Printed-Dieline-Sheet Split on a single opaque-background foreground component.
 *
 * Verifies:
 *  1. Outer perimeter touching `isExteriorBg` has a thin dark printed border (`<= 4px`) backed immediately
 *     inward (`2..7 px`) by a continuous bright white moat (`lum >= 225, sat <= 24`).
 *  2. Encloses `>= 2` non-nested major sticker artwork cores.
 *  3. Cost-weighted geodesic watershed (`O(cw*ch)` Dial bucket queue: white moat = 1, dark dieline = 6)
 *     snaps parting seams directly onto touching printed outlines.
 *  4. Single-pass `O(cw*ch)` flat typed-array adjacency extraction + `O(K^2)` contraction merges all
 *     internal features/text lacking a `[White Moat A | Dark Printed Dieline | White Moat B]` sandwich,
 *     and rejects any split where bboxes overlap `> 50%` or single-neighbor shared seam `> 34%` of perimeter.
 *
 * Returns `{ splitRegionsCount, seamGlobalIndices }` if genuine printed-dieline split succeeded, or `null`.
 */
function tryPrintedDielineComponentSplit({
  comp,
  initLabels,
  isExteriorBg,
  rgba,
  sw,
  sh,
  pw,
  pad,
  minStickerAreaPx,
}) {
  const cw = comp.maxX - comp.minX + 1;
  const ch = comp.maxY - comp.minY + 1;
  if (cw < 24 || ch < 24) return null;

  const lw = cw + 2;
  const lh = ch + 2;
  const lTotal = lw * lh;

  // Classify local pixel RGB on demand:
  //   pxType: 0 = outside/unclassified, 1 = bright white moat (lum >= 225, sat <= 24),
  //           2 = dark/colored ink (lum <= 214 || sat >= 28), 3 = soft transition
  const inComp = new Uint8Array(lTotal);
  const pxType = new Uint8Array(lTotal);
  const MAX_RIM_DIST = 8;
  const extDist = new Uint8Array(lTotal);
  const bfsQ = new Int32Array(lTotal);
  let bHead = 0;
  let bTail = 0;

  const classifyLocalPixel = (lp, lx, ly) => {
    const ix = comp.minX + lx - pad;
    const iy = comp.minY + ly - pad;
    if (ix >= 0 && iy >= 0 && ix < sw && iy < sh) {
      const si = (iy * sw + ix) * 4;
      const r = rgba[si];
      const g = rgba[si + 1];
      const b = rgba[si + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
      const sat = mx - mn;
      if (lum >= 225 && sat <= 24) return 1;
      if (lum <= 214 || sat >= 28) return 2;
    }
    return 3;
  };

  for (let ly = 0; ly < ch; ly++) {
    const gy = comp.minY + ly;
    const gRow = gy * pw;
    const lRow = (ly + 1) * lw + 1;

    for (let lx = 0; lx < cw; lx++) {
      const gx = comp.minX + lx;
      const gIdx = gRow + gx;
      if (initLabels[gIdx] !== comp.label) continue;

      const lp = lRow + lx;
      inComp[lp] = 1;

      if (
        isExteriorBg[gIdx - 1] ||
        isExteriorBg[gIdx + 1] ||
        isExteriorBg[gIdx - pw] ||
        isExteriorBg[gIdx + pw]
      ) {
        extDist[lp] = 1;
        bfsQ[bTail++] = lp;
      }
    }
  }

  if (bTail < 16) return null;

  // Step 1: Bounded exterior-distance BFS up to 8 px inward from `isExteriorBg`
  // Only classifies RGB on the ~8px outer rim first so non-dieline components exit in < 0.2ms!
  let rim12Total = 0;
  let rim12Dark = 0;
  const bandTotal = new Int32Array(MAX_RIM_DIST + 1);
  const bandMoat = new Int32Array(MAX_RIM_DIST + 1);

  while (bHead < bTail) {
    const p = bfsQ[bHead++];
    const d = extDist[p];
    const py = (p / lw) | 0;
    const px = p - py * lw;
    const t = classifyLocalPixel(p, px - 1, py - 1);
    pxType[p] = t;

    bandTotal[d]++;
    if (t === 1) bandMoat[d]++;
    if (d <= 2) {
      rim12Total++;
      if (t === 2 || t === 3) rim12Dark++;
    }
    if (d >= MAX_RIM_DIST) continue;

    const nd = d + 1;
    const n0 = p - 1;
    const n1 = p + 1;
    const n2 = p - lw;
    const n3 = p + lw;
    if (inComp[n0] && !extDist[n0]) { extDist[n0] = nd; bfsQ[bTail++] = n0; }
    if (inComp[n1] && !extDist[n1]) { extDist[n1] = nd; bfsQ[bTail++] = n1; }
    if (inComp[n2] && !extDist[n2]) { extDist[n2] = nd; bfsQ[bTail++] = n2; }
    if (inComp[n3] && !extDist[n3]) { extDist[n3] = nd; bfsQ[bTail++] = n3; }
  }

  const darkRimRatio = rim12Total > 0 ? rim12Dark / rim12Total : 0;
  let bestMoatBandRatio = 0;
  let moatPeakDist = 3;
  for (let d = 2; d <= 7; d++) {
    if (bandTotal[d] >= 12) {
      const r = bandMoat[d] / bandTotal[d];
      if (r > bestMoatBandRatio) {
        bestMoatBandRatio = r;
        moatPeakDist = d;
      }
    }
  }

  // Invariant 1: Must have a genuine visible outer printed border backed immediately by a continuous white moat!
  if (darkRimRatio < 0.48 || bestMoatBandRatio < 0.44) {
    return null;
  }

  // Classify remaining interior pixels now that Invariant 1 passed
  for (let ly = 0; ly < ch; ly++) {
    const lRow = (ly + 1) * lw + 1;
    for (let lx = 0; lx < cw; lx++) {
      const lp = lRow + lx;
      if (inComp[lp] && pxType[lp] === 0) {
        pxType[lp] = classifyLocalPixel(lp, lx, ly);
      }
    }
  }

  // Step 2: Extract interior sticker artwork cores (excluding the outer thin printed border <= min(4, moatPeakDist - 1))
  const outerBorderThickness = Math.max(1, Math.min(4, moatPeakDist - 1));
  const strongInk = new Uint8Array(lTotal);
  for (let p = 0; p < lTotal; p++) {
    if (inComp[p] && pxType[p] === 2) {
      const ed = extDist[p];
      if (ed === 0 || ed > outerBorderThickness) {
        strongInk[p] = 1;
      }
    }
  }

  const rErode = Math.max(2, Math.min(3, Math.round(Math.min(sw, sh) / 360)));
  const erodedInk = erodeBinMask8(strongInk, lw, lh, rErode);
  const dilatedInk = dilateBinMask8(erodedInk, lw, lh, rErode + 1);
  // Clip dilated cores strictly inside `inComp` and off the 1px outer border before filling enclosed core holes
  for (let p = 0; p < lTotal; p++) {
    if (!inComp[p] || extDist[p] === 1) dilatedInk[p] = 0;
  }
  const coreMask = fillInteriorHolesBin(dilatedInk, lw, lh);
  for (let p = 0; p < lTotal; p++) {
    if (!inComp[p]) coreMask[p] = 0;
  }

  const { labels: coreLabels, comps: coreComps } = labelComponents8(coreMask, lw, lh);
  if (coreComps.length < 2) return null;

  coreComps.sort((a, b) => b.area - a.area);
  const refArea = coreComps[Math.min(2, coreComps.length - 1)].area;
  const minMajorCore = Math.max(Math.round(minStickerAreaPx * 1.15), Math.round(refArea * 0.14));
  const majorCores = [];
  for (let i = 0; i < coreComps.length && majorCores.length < 254; i++) {
    if (coreComps[i].area >= minMajorCore) {
      majorCores.push(coreComps[i]);
    }
  }
  if (majorCores.length < 2) return null;

  const numSeeds = majorCores.length;
  const coreIdToSeed = new Int32Array(coreComps.length + 2);
  for (let i = 0; i < numSeeds; i++) {
    coreIdToSeed[majorCores[i].label] = i + 1;
  }

  // Step 3: Cost-weighted O(lTotal) Geodesic Watershed via flat linked-list Dial buckets
  // White moat cost = 1, soft transition = 2, dark dieline = 6 -> snaps region boundaries right onto touching outlines!
  const INF_COST = 0x3fffffff;
  const owner = new Int32Array(lTotal);
  const dist = new Int32Array(lTotal).fill(INF_COST);
  const maxPossibleCost = (lw + lh) * 6 + 16;
  const bucketHead = new Int32Array(maxPossibleCost).fill(-1);
  const nextInBucket = new Int32Array(lTotal).fill(-1);

  for (let p = 0; p < lTotal; p++) {
    if (!inComp[p]) continue;
    const sid = coreIdToSeed[coreLabels[p]];
    if (sid > 0) {
      owner[p] = sid;
      dist[p] = 0;
      nextInBucket[p] = bucketHead[0];
      bucketHead[0] = p;
    }
  }

  let maxReachedCost = 0;
  for (let curCost = 0; curCost <= maxReachedCost; curCost++) {
    let p = bucketHead[curCost];
    while (p !== -1) {
      const nxtP = nextInBucket[p];
      if (dist[p] === curCost) {
        const sid = owner[p];
        const n0 = p - 1;
        const n1 = p + 1;
        const n2 = p - lw;
        const n3 = p + lw;

        if (inComp[n0]) {
          const step0 = pxType[n0] === 1 ? 1 : pxType[n0] === 2 ? 6 : 2;
          const nd0 = curCost + step0;
          if (nd0 < dist[n0] && nd0 < maxPossibleCost) {
            dist[n0] = nd0;
            owner[n0] = sid;
            nextInBucket[n0] = bucketHead[nd0];
            bucketHead[nd0] = n0;
            if (nd0 > maxReachedCost) maxReachedCost = nd0;
          }
        }
        if (inComp[n1]) {
          const step1 = pxType[n1] === 1 ? 1 : pxType[n1] === 2 ? 6 : 2;
          const nd1 = curCost + step1;
          if (nd1 < dist[n1] && nd1 < maxPossibleCost) {
            dist[n1] = nd1;
            owner[n1] = sid;
            nextInBucket[n1] = bucketHead[nd1];
            bucketHead[nd1] = n1;
            if (nd1 > maxReachedCost) maxReachedCost = nd1;
          }
        }
        if (inComp[n2]) {
          const step2 = pxType[n2] === 1 ? 1 : pxType[n2] === 2 ? 6 : 2;
          const nd2 = curCost + step2;
          if (nd2 < dist[n2] && nd2 < maxPossibleCost) {
            dist[n2] = nd2;
            owner[n2] = sid;
            nextInBucket[n2] = bucketHead[nd2];
            bucketHead[nd2] = n2;
            if (nd2 > maxReachedCost) maxReachedCost = nd2;
          }
        }
        if (inComp[n3]) {
          const step3 = pxType[n3] === 1 ? 1 : pxType[n3] === 2 ? 6 : 2;
          const nd3 = curCost + step3;
          if (nd3 < dist[n3] && nd3 < maxPossibleCost) {
            dist[n3] = nd3;
            owner[n3] = sid;
            nextInBucket[n3] = bucketHead[nd3];
            bucketHead[nd3] = n3;
            if (nd3 > maxReachedCost) maxReachedCost = nd3;
          }
        }
      }
      p = nxtP;
    }
  }

  // Catch any 8-connected diagonal corner pixel of `inComp` left unreached by 4-connected watershed
  for (let p = 0; p < lTotal; p++) {
    if (!inComp[p] || owner[p] > 0) continue;
    const nbs = [p - lw - 1, p - lw + 1, p + lw - 1, p + lw + 1, p - 1, p + 1, p - lw, p + lw];
    for (let k = 0; k < 8; k++) {
      if (owner[nbs[k]] > 0) {
        owner[p] = owner[nbs[k]];
        break;
      }
    }
  }

  // Step 4: Single-pass O(cw*ch) flat typed-array region statistics & seam sandwich analysis (ZERO `new Set()`!)
  const stride = numSeeds + 1;
  const regArea = new Int32Array(stride);
  const regMinX = new Int32Array(stride).fill(lw);
  const regMaxX = new Int32Array(stride).fill(-1);
  const regMinY = new Int32Array(stride).fill(lh);
  const regMaxY = new Int32Array(stride).fill(-1);
  const regExtPerim = new Int32Array(stride);
  const regOuterMoatHits = new Int32Array(stride);
  const regTotalSeam = new Int32Array(stride);
  const seamMat = new Int32Array(stride * stride);
  const darkSeamMat = new Int32Array(stride * stride);
  const moatFlankMat = new Int32Array(stride * stride);
  const seenNbs = new Int32Array(8);

  for (let ly = 1; ly <= ch; ly++) {
    const lRow = ly * lw;
    for (let lx = 1; lx <= cw; lx++) {
      const p = lRow + lx;
      const o = owner[p];
      if (o <= 0) continue;

      regArea[o]++;
      if (lx < regMinX[o]) regMinX[o] = lx;
      if (lx > regMaxX[o]) regMaxX[o] = lx;
      if (ly < regMinY[o]) regMinY[o] = ly;
      if (ly > regMaxY[o]) regMaxY[o] = ly;

      let touchesExt = false;
      let seenLen = 0;

      for (let dy = -1; dy <= 1; dy++) {
        const nr = (ly + dy) * lw;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const np = nr + (lx + dx);
          if (!inComp[np]) {
            touchesExt = true;
          } else {
            const no = owner[np];
            if (no > 0 && no !== o) {
              let dup = false;
              for (let s = 0; s < seenLen; s++) {
                if (seenNbs[s] === no) {
                  dup = true;
                  break;
                }
              }
              if (!dup) seenNbs[seenLen++] = no;
            }
          }
        }
      }

      if (touchesExt) {
        regExtPerim[o]++;
        // Check within +-5 px inward for white moat pixel belonging to `o`
        let hasOuterMoat = false;
        const y0 = ly > 5 ? ly - 5 : 1;
        const y1 = ly + 5 <= ch ? ly + 5 : ch;
        const x0 = lx > 5 ? lx - 5 : 1;
        const x1 = lx + 5 <= cw ? lx + 5 : cw;
        for (let wy = y0; wy <= y1 && !hasOuterMoat; wy += 2) {
          const wr = wy * lw;
          for (let wx = x0; wx <= x1; wx += 2) {
            const wp = wr + wx;
            if (owner[wp] === o && pxType[wp] === 1) {
              hasOuterMoat = true;
              break;
            }
          }
        }
        if (hasOuterMoat) regOuterMoatHits[o]++;
      }

      if (seenLen > 0) {
        regTotalSeam[o]++;

        // Only at seam pixels (~O(perimeter)): check +-2px for dark printed dieline & +-6px for own white moat
        let hasDarkLine = pxType[p] === 2 || pxType[p] === 3;
        if (!hasDarkLine) {
          const dy0 = ly > 2 ? ly - 2 : 1;
          const dy1 = ly + 2 <= ch ? ly + 2 : ch;
          const dx0 = lx > 2 ? lx - 2 : 1;
          const dx1 = lx + 2 <= cw ? lx + 2 : cw;
          for (let wy = dy0; wy <= dy1 && !hasDarkLine; wy++) {
            const wr = wy * lw;
            for (let wx = dx0; wx <= dx1; wx++) {
              const t = pxType[wr + wx];
              if (t === 2) {
                hasDarkLine = true;
                break;
              }
            }
          }
        }

        let hasOwnWhiteMoat = pxType[p] === 1;
        if (!hasOwnWhiteMoat) {
          const my0 = ly > 6 ? ly - 6 : 1;
          const my1 = ly + 6 <= ch ? ly + 6 : ch;
          const mx0 = lx > 6 ? lx - 6 : 1;
          const mx1 = lx + 6 <= cw ? lx + 6 : cw;
          for (let wy = my0; wy <= my1 && !hasOwnWhiteMoat; wy += 2) {
            const wr = wy * lw;
            for (let wx = mx0; wx <= mx1; wx += 2) {
              const wp = wr + wx;
              if (owner[wp] === o && pxType[wp] === 1) {
                hasOwnWhiteMoat = true;
                break;
              }
            }
          }
        }

        const rowBase = o * stride;
        for (let s = 0; s < seenLen; s++) {
          const no = seenNbs[s];
          const cell = rowBase + no;
          seamMat[cell]++;
          if (hasDarkLine) darkSeamMat[cell]++;
          if (hasOwnWhiteMoat) moatFlankMat[cell]++;
        }
      }
    }
  }

  // Step 5: O(K^2) Region Adjacency Graph Contraction (zero pixel re-scans!)
  const active = new Uint8Array(stride);
  const regMap = new Int32Array(stride);
  let activeCount = 0;
  for (let id = 1; id <= numSeeds; id++) {
    if (regArea[id] > 0) {
      active[id] = 1;
      regMap[id] = id;
      activeCount++;
    }
  }

  const findReg = (x) => {
    let r = x;
    while (regMap[r] !== r) r = regMap[r];
    let c = x;
    while (c !== r) {
      const nxt = regMap[c];
      regMap[c] = r;
      c = nxt;
    }
    return r;
  };

  let changed = true;
  while (changed && activeCount >= 2) {
    changed = false;
    // Order active regions ascending by area so small internal features merge into their parent first
    const order = [];
    for (let id = 1; id <= numSeeds; id++) {
      if (active[id]) order.push(id);
    }
    order.sort((a, b) => regArea[a] - regArea[b]);

    let mergeFrom = 0;
    let mergeInto = 0;

    for (let idx = 0; idx < order.length; idx++) {
      const a = order[idx];
      const aBase = a * stride;
      let maxNb = 0;
      let maxSeam = 0;
      let sumSeam = 0;
      for (let b = 1; b <= numSeeds; b++) {
        if (b === a || !active[b]) continue;
        const sc = seamMat[aBase + b];
        if (sc > 0) {
          sumSeam += sc;
          if (sc > maxSeam) {
            maxSeam = sc;
            maxNb = b;
          }
        }
      }
      if (maxNb === 0) continue;

      const effTotalSeam = Math.max(maxSeam, Math.min(sumSeam, regTotalSeam[a]));
      const totalPerim = Math.max(1, regExtPerim[a] + effTotalSeam);
      const boxAreaA = Math.max(1, (regMaxX[a] - regMinX[a] + 1) * (regMaxY[a] - regMinY[a] + 1));

      // 1. Landlocked / nearly-landlocked interior feature
      if (regExtPerim[a] <= Math.max(3, totalPerim * 0.16)) {
        mergeFrom = a;
        mergeInto = maxNb;
        break;
      }

      // 2. Region lacks outer white moat along its exterior boundary (e.g. Panda's black ear, Snowman's hat)
      if (regExtPerim[a] >= 16 && regOuterMoatHits[a] / regExtPerim[a] < 0.30) {
        mergeFrom = a;
        mergeInto = maxNb;
        break;
      }

      for (let b = 1; b <= numSeeds; b++) {
        if (b === a || !active[b]) continue;
        const seamAB = seamMat[aBase + b];
        if (seamAB <= 0) continue;

        const seamBA = Math.max(1, seamMat[b * stride + a]);
        const singleWrapRatioA = seamAB / totalPerim;
        const effTotalSeamB = Math.max(seamBA, regTotalSeam[b]);
        const totalPerimB = Math.max(1, regExtPerim[b] + effTotalSeamB);
        const singleWrapRatioB = seamBA / totalPerimB;

        const ix0 = Math.max(regMinX[a], regMinX[b]);
        const iy0 = Math.max(regMinY[a], regMinY[b]);
        const ix1 = Math.min(regMaxX[a], regMaxX[b]);
        const iy1 = Math.min(regMaxY[a], regMaxY[b]);
        const boxAreaB = Math.max(1, (regMaxX[b] - regMinX[b] + 1) * (regMaxY[b] - regMinY[b] + 1));
        const interArea = ix1 >= ix0 && iy1 >= iy0 ? (ix1 - ix0 + 1) * (iy1 - iy0 + 1) : 0;
        const bboxOverlapRatio = interArea / Math.min(boxAreaA, boxAreaB);

        const darkRatioAB = darkSeamMat[aBase + b] / seamAB;
        const moatFlankA = moatFlankMat[aBase + b] / seamAB;
        const moatFlankB = moatFlankMat[b * stride + a] / seamBA;

        const smallerArea = Math.min(regArea[a], regArea[b]);
        const largerArea = Math.max(regArea[a], regArea[b]);

        const isTooSmallPart = smallerArea < Math.max(minStickerAreaPx * 1.8, largerArea * 0.16);
        const isWrappedFeature = singleWrapRatioA > 0.34 || singleWrapRatioB > 0.34;
        const isNestedBbox = bboxOverlapRatio > 0.50;
        // Strict Sandwich Check: BOTH sides must flank the seam with a white moat AND a dark dieline must run along the seam!
        const lacksPrintedDielineSandwich =
          darkRatioAB < 0.32 || moatFlankA < 0.25 || moatFlankB < 0.25;

        if (isTooSmallPart || isWrappedFeature || isNestedBbox || lacksPrintedDielineSandwich) {
          if (regArea[a] <= regArea[b]) {
            mergeFrom = a;
            mergeInto = b;
          } else {
            mergeFrom = b;
            mergeInto = a;
          }
          break;
        }
      }
      if (mergeFrom > 0) break;
    }

    if (mergeFrom > 0 && mergeInto > 0) {
      // Contract `mergeFrom` into `mergeInto` in O(K)
      const f = mergeFrom;
      const t = mergeInto;
      regArea[t] += regArea[f];
      if (regMinX[f] < regMinX[t]) regMinX[t] = regMinX[f];
      if (regMaxX[f] > regMaxX[t]) regMaxX[t] = regMaxX[f];
      if (regMinY[f] < regMinY[t]) regMinY[t] = regMinY[f];
      if (regMaxY[f] > regMaxY[t]) regMaxY[t] = regMaxY[f];
      regExtPerim[t] += regExtPerim[f];
      regOuterMoatHits[t] += regOuterMoatHits[f];
      regTotalSeam[t] = Math.max(
        0,
        regTotalSeam[t] + regTotalSeam[f] - seamMat[t * stride + f] - seamMat[f * stride + t]
      );

      seamMat[t * stride + f] = 0;
      seamMat[f * stride + t] = 0;
      darkSeamMat[t * stride + f] = 0;
      darkSeamMat[f * stride + t] = 0;
      moatFlankMat[t * stride + f] = 0;
      moatFlankMat[f * stride + t] = 0;

      for (let c = 1; c <= numSeeds; c++) {
        if (c === t || c === f || !active[c]) continue;
        seamMat[t * stride + c] += seamMat[f * stride + c];
        seamMat[c * stride + t] += seamMat[c * stride + f];
        darkSeamMat[t * stride + c] += darkSeamMat[f * stride + c];
        darkSeamMat[c * stride + t] += darkSeamMat[c * stride + f];
        moatFlankMat[t * stride + c] += moatFlankMat[f * stride + c];
        moatFlankMat[c * stride + t] += moatFlankMat[c * stride + f];
      }

      active[f] = 0;
      regMap[f] = t;
      activeCount--;
      changed = true;
    }
  }

  if (activeCount < 2) return null;

  // Final check: every surviving region must meet outer white moat & minimum sticker area requirements
  for (let id = 1; id <= numSeeds; id++) {
    if (!active[id]) continue;
    if (regArea[id] < minStickerAreaPx * 1.5) return null;
    if (regExtPerim[id] >= 20 && regOuterMoatHits[id] / regExtPerim[id] < 0.28) return null;
  }

  // Resolve flat lookup table `finalId[1..numSeeds]` and collect 8-separating parting seam pixels in 1 scan
  const finalId = new Int32Array(stride);
  for (let id = 1; id <= numSeeds; id++) {
    finalId[id] = findReg(id);
  }

  const seamGlobalIndices = [];
  for (let ly = 1; ly <= ch; ly++) {
    const lRow = ly * lw;
    const gRow = (comp.minY + ly - 1) * pw + comp.minX;
    for (let lx = 1; lx <= cw; lx++) {
      const p = lRow + lx;
      const fo = finalId[owner[p]];
      if (fo <= 0) continue;

      let touchesOther = false;
      for (let dy = -1; dy <= 1 && !touchesOther; dy++) {
        const nr = (ly + dy) * lw;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nfo = finalId[owner[nr + lx + dx]];
          if (nfo > 0 && nfo !== fo) {
            touchesOther = true;
            break;
          }
        }
      }
      if (touchesOther) {
        seamGlobalIndices.push(gRow + (lx - 1));
      }
    }
  }

  if (seamGlobalIndices.length === 0) return null;
  return {
    splitRegionsCount: activeCount,
    seamGlobalIndices,
  };
}

/**
 * Attempt Branch (b): Solid-Silhouette Chamfer Distance-Transform Pinch Split.
 *
 * Works identically on transparent PNGs AND borderless opaque white-background stickers:
 *  1. Fills ALL interior holes of the component's entire silhouette (`fillInteriorHolesBin`) first —
 *     so Panda's white face + eyes, Cat's white chin + mouth, and Corgi's white paw + pads are 100% solid!
 *  2. Runs 2-pass O(W*H) Chamfer (3,4) Distance Transform on the solid silhouette.
 *  3. Detects full-sized islands separated by genuine narrow pinch-bridges:
 *     - `pinchThresh = Math.max(10, Math.round(maxDt * 0.32))`
 *     - each island `>= Math.max(36, bigArea * 0.22)`
 *     - `localPeak >= pinchThresh * 2.0`
 *     - non-nested bboxes (`overlap <= 0.45`)
 *     - narrow parting seam (`seamPx <= 0.48 * Math.sqrt(minArea)`)
 *  4. Runs region adjacency merge in O(W*H) flat typed arrays (ZERO `new Set()` per pixel!).
 */
/**
 * Fast coarse preview check on large silhouettes (`max(cw, ch) > 220`):
 * Downsamples by `step = 2` or `3` (`4x..9x` fewer pixels) and checks with intentionally relaxed
 * thresholds (`area >= 0.14 * bigArea`, `localPeak >= 1.6 * pinchThresh`) whether `>= 2` pinch-separated
 * islands could possibly exist. Rejects 99.9% of single large stickers on A4 300 DPI in `< 0.3 ms`
 * while delegating any potential multi-island hit to the exact 1:1 full-resolution splitter.
 */
function hasCoarsePinchCandidateIslands(comp, initLabels, pw) {
  const cw = comp.maxX - comp.minX + 1;
  const ch = comp.maxY - comp.minY + 1;
  const step = Math.max(cw, ch) > 520 ? 3 : 2;
  const sw2 = Math.ceil(cw / step);
  const sh2 = Math.ceil(ch / step);
  const lw = sw2 + 2;
  const lh = sh2 + 2;
  const lTotal = lw * lh;
  const loc = new Uint8Array(lTotal);

  for (let sy = 0; sy < sh2; sy++) {
    const gy = Math.min(comp.maxY, comp.minY + sy * step);
    const row = gy * pw;
    const lRow = (sy + 1) * lw + 1;
    for (let sx = 0; sx < sw2; sx++) {
      const gx = Math.min(comp.maxX, comp.minX + sx * step);
      if (initLabels[row + gx] === comp.label) {
        loc[lRow + sx] = 1;
      }
    }
  }

  const solid = fillInteriorHolesBin(loc, lw, lh);
  const dt = new Int32Array(lTotal);
  for (let p = 0; p < lTotal; p++) dt[p] = solid[p] ? 30000 : 0;

  for (let y = 1; y < lh - 1; y++) {
    const r = y * lw;
    for (let x = 1; x < lw - 1; x++) {
      const p = r + x;
      if (!dt[p]) continue;
      let v = dt[p];
      if (dt[p - 1] + 3 < v) v = dt[p - 1] + 3;
      if (dt[p - lw] + 3 < v) v = dt[p - lw] + 3;
      if (dt[p - lw - 1] + 4 < v) v = dt[p - lw - 1] + 4;
      if (dt[p - lw + 1] + 4 < v) v = dt[p - lw + 1] + 4;
      dt[p] = v;
    }
  }
  let maxDt = 0;
  for (let y = lh - 2; y >= 1; y--) {
    const r = y * lw;
    for (let x = lw - 2; x >= 1; x--) {
      const p = r + x;
      if (!dt[p]) continue;
      let v = dt[p];
      if (dt[p + 1] + 3 < v) v = dt[p + 1] + 3;
      if (dt[p + lw] + 3 < v) v = dt[p + lw] + 3;
      if (dt[p + lw + 1] + 4 < v) v = dt[p + lw + 1] + 4;
      if (dt[p + lw - 1] + 4 < v) v = dt[p + lw - 1] + 4;
      dt[p] = v;
      if (v > maxDt) maxDt = v;
    }
  }

  if (maxDt < Math.floor(24 / step)) return false;
  const pinchThresh = Math.max(4, Math.round(maxDt * 0.30));
  const eroded = new Uint8Array(lTotal);
  for (let p = 0; p < lTotal; p++) {
    if (dt[p] > pinchThresh) eroded[p] = 1;
  }

  const { labels: eLabels, comps: eComps } = labelComponents8(eroded, lw, lh);
  if (eComps.length < 2) return false;
  eComps.sort((a, b) => b.area - a.area);
  const bigArea = eComps[0].area;
  const minArea = Math.max(4, bigArea * 0.14);
  const minPeak = pinchThresh * 1.6;

  let count = 0;
  for (let i = 0; i < eComps.length; i++) {
    const ic = eComps[i];
    if (ic.area < minArea) continue;
    let peak = 0;
    for (let y = ic.minY; y <= ic.maxY; y++) {
      const r = y * lw;
      for (let x = ic.minX; x <= ic.maxX; x++) {
        if (eLabels[r + x] === ic.label && dt[r + x] > peak) peak = dt[r + x];
      }
    }
    if (peak >= minPeak) {
      count++;
      if (count >= 2) return true;
    }
  }
  return false;
}

function trySilhouettePinchComponentSplit({
  comp,
  initLabels,
  pw,
  minStickerAreaPx,
}) {
  const cw = comp.maxX - comp.minX + 1;
  const ch = comp.maxY - comp.minY + 1;
  if (cw < 20 || ch < 20) return null;
  if ((cw > 220 || ch > 220) && !hasCoarsePinchCandidateIslands(comp, initLabels, pw)) {
    return null;
  }

  const lw = cw + 2;
  const lh = ch + 2;
  const lTotal = lw * lh;
  const loc = new Uint8Array(lTotal);

  for (let y = comp.minY; y <= comp.maxY; y++) {
    const row = y * pw;
    const lRow = (y - comp.minY + 1) * lw + 1;
    for (let x = comp.minX; x <= comp.maxX; x++) {
      if (initLabels[row + x] === comp.label) {
        loc[lRow + (x - comp.minX)] = 1;
      }
    }
  }

  // Fill ALL interior holes of the entire silhouette so internal white faces/eyes/mouths never cause false splits
  const solidLoc = fillInteriorHolesBin(loc, lw, lh);

  // 2-pass Chamfer (3, 4) Distance Transform in O(lw * lh)
  const INF_D = 30000;
  const dt = new Int32Array(lTotal);
  for (let p = 0; p < lTotal; p++) {
    dt[p] = solidLoc[p] ? INF_D : 0;
  }

  for (let y = 1; y < lh - 1; y++) {
    const r = y * lw;
    for (let x = 1; x < lw - 1; x++) {
      const p = r + x;
      if (!dt[p]) continue;
      let v = dt[p];
      const dL = dt[p - 1] + 3;
      const dU = dt[p - lw] + 3;
      const dUL = dt[p - lw - 1] + 4;
      const dUR = dt[p - lw + 1] + 4;
      if (dL < v) v = dL;
      if (dU < v) v = dU;
      if (dUL < v) v = dUL;
      if (dUR < v) v = dUR;
      dt[p] = v;
    }
  }

  let maxDt = 0;
  for (let y = lh - 2; y >= 1; y--) {
    const r = y * lw;
    for (let x = lw - 2; x >= 1; x--) {
      const p = r + x;
      if (!dt[p]) continue;
      let v = dt[p];
      const dR = dt[p + 1] + 3;
      const dD = dt[p + lw] + 3;
      const dDR = dt[p + lw + 1] + 4;
      const dDL = dt[p + lw - 1] + 4;
      if (dR < v) v = dR;
      if (dD < v) v = dD;
      if (dDR < v) v = dDR;
      if (dDL < v) v = dDL;
      dt[p] = v;
      if (v > maxDt) maxDt = v;
    }
  }

  const pinchThresh = Math.max(10, Math.round(maxDt * 0.32));
  if (maxDt < 30) return null;

  const eroded = new Uint8Array(lTotal);
  for (let p = 0; p < lTotal; p++) {
    if (dt[p] > pinchThresh) eroded[p] = 1;
  }

  const { labels: eLabels, comps: eComps } = labelComponents8(eroded, lw, lh);
  if (eComps.length < 2) return null;

  eComps.sort((a, b) => b.area - a.area);
  const bigArea = eComps[0].area;
  const minIslandArea = Math.max(36, bigArea * 0.22);
  const minLocalPeak = pinchThresh * 2.0;

  const validIslands = [];
  for (let i = 0; i < eComps.length && validIslands.length < 128; i++) {
    const ic = eComps[i];
    if (ic.area < minIslandArea) continue;
    let localPeak = 0;
    for (let y = ic.minY; y <= ic.maxY; y++) {
      const r = y * lw;
      for (let x = ic.minX; x <= ic.maxX; x++) {
        const p = r + x;
        if (eLabels[p] === ic.label && dt[p] > localPeak) {
          localPeak = dt[p];
        }
      }
    }
    if (localPeak >= minLocalPeak) {
      validIslands.push(ic);
    }
  }

  if (validIslands.length < 2) return null;

  const numSeeds = validIslands.length;
  const eLabelToSeed = new Int32Array(eComps.length + 2);
  for (let i = 0; i < numSeeds; i++) {
    eLabelToSeed[validIslands[i].label] = i + 1;
  }

  // BFS expansion from eroded core seeds across `solidLoc` so the pinch waist splits cleanly at its midpoint
  const owner = new Int32Array(lTotal);
  const q = new Int32Array(lTotal);
  let head = 0;
  let tail = 0;

  for (let p = 0; p < lTotal; p++) {
    const sid = eLabelToSeed[eLabels[p]];
    if (sid > 0 && solidLoc[p]) {
      owner[p] = sid;
      q[tail++] = p;
    }
  }

  while (head < tail) {
    const p = q[head++];
    const sid = owner[p];
    const n0 = p - 1;
    const n1 = p + 1;
    const n2 = p - lw;
    const n3 = p + lw;
    if (solidLoc[n0] && !owner[n0]) { owner[n0] = sid; q[tail++] = n0; }
    if (solidLoc[n1] && !owner[n1]) { owner[n1] = sid; q[tail++] = n1; }
    if (solidLoc[n2] && !owner[n2]) { owner[n2] = sid; q[tail++] = n2; }
    if (solidLoc[n3] && !owner[n3]) { owner[n3] = sid; q[tail++] = n3; }
  }

  for (let p = 0; p < lTotal; p++) {
    if (!solidLoc[p] || owner[p] > 0) continue;
    const nbs = [p - lw - 1, p - lw + 1, p + lw - 1, p + lw + 1];
    for (let k = 0; k < 4; k++) {
      if (owner[nbs[k]] > 0) {
        owner[p] = owner[nbs[k]];
        break;
      }
    }
  }

  // Single-pass O(cw*ch) flat typed-array region adjacency statistics (ZERO `new Set()`!)
  const stride = numSeeds + 1;
  const regArea = new Int32Array(stride);
  const regMinX = new Int32Array(stride).fill(lw);
  const regMaxX = new Int32Array(stride).fill(-1);
  const regMinY = new Int32Array(stride).fill(lh);
  const regMaxY = new Int32Array(stride).fill(-1);
  const regExtPerim = new Int32Array(stride);
  const regTotalSeam = new Int32Array(stride);
  const seamMat = new Int32Array(stride * stride);
  const seenNbs = new Int32Array(8);

  for (let ly = 1; ly <= ch; ly++) {
    const lRow = ly * lw;
    for (let lx = 1; lx <= cw; lx++) {
      const p = lRow + lx;
      if (!solidLoc[p]) continue;
      const o = owner[p];
      if (o <= 0) continue;

      regArea[o]++;
      if (lx < regMinX[o]) regMinX[o] = lx;
      if (lx > regMaxX[o]) regMaxX[o] = lx;
      if (ly < regMinY[o]) regMinY[o] = ly;
      if (ly > regMaxY[o]) regMaxY[o] = ly;

      let touchesExt = false;
      let seenLen = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const nr = (ly + dy) * lw;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const np = nr + lx + dx;
          if (!solidLoc[np]) {
            touchesExt = true;
          } else {
            const no = owner[np];
            if (no > 0 && no !== o) {
              let dup = false;
              for (let s = 0; s < seenLen; s++) {
                if (seenNbs[s] === no) {
                  dup = true;
                  break;
                }
              }
              if (!dup) seenNbs[seenLen++] = no;
            }
          }
        }
      }

      if (touchesExt) regExtPerim[o]++;
      if (seenLen > 0) {
        regTotalSeam[o]++;
        const rowBase = o * stride;
        for (let s = 0; s < seenLen; s++) {
          seamMat[rowBase + seenNbs[s]]++;
        }
      }
    }
  }

  // O(K^2) Region Contraction enforcing strict non-nested bbox (<= 0.45) & narrow pinch seam (<= 0.48 * sqrt(minArea))
  const active = new Uint8Array(stride);
  const regMap = new Int32Array(stride);
  let activeCount = 0;
  for (let id = 1; id <= numSeeds; id++) {
    if (regArea[id] > 0) {
      active[id] = 1;
      regMap[id] = id;
      activeCount++;
    }
  }

  const findReg = (x) => {
    let r = x;
    while (regMap[r] !== r) r = regMap[r];
    let c = x;
    while (c !== r) {
      const nxt = regMap[c];
      regMap[c] = r;
      c = nxt;
    }
    return r;
  };

  let changed = true;
  while (changed && activeCount >= 2) {
    changed = false;
    const order = [];
    for (let id = 1; id <= numSeeds; id++) {
      if (active[id]) order.push(id);
    }
    order.sort((a, b) => regArea[a] - regArea[b]);

    let mergeFrom = 0;
    let mergeInto = 0;

    for (let idx = 0; idx < order.length; idx++) {
      const a = order[idx];
      const aBase = a * stride;
      let maxNb = 0;
      let maxSeam = 0;
      let sumSeam = 0;
      for (let b = 1; b <= numSeeds; b++) {
        if (b === a || !active[b]) continue;
        const sc = seamMat[aBase + b];
        if (sc > 0) {
          sumSeam += sc;
          if (sc > maxSeam) {
            maxSeam = sc;
            maxNb = b;
          }
        }
      }
      if (maxNb === 0) continue;

      const effTotalSeam = Math.max(maxSeam, Math.min(sumSeam, regTotalSeam[a]));
      const totalPerim = Math.max(1, regExtPerim[a] + effTotalSeam);
      const boxAreaA = Math.max(1, (regMaxX[a] - regMinX[a] + 1) * (regMaxY[a] - regMinY[a] + 1));

      if (regExtPerim[a] <= Math.max(3, totalPerim * 0.16)) {
        mergeFrom = a;
        mergeInto = maxNb;
        break;
      }

      for (let b = 1; b <= numSeeds; b++) {
        if (b === a || !active[b]) continue;
        const seamAB = seamMat[aBase + b];
        if (seamAB <= 0) continue;

        const seamBA = Math.max(1, seamMat[b * stride + a]);
        const seamPx = Math.min(seamAB, seamBA);
        const minArea = Math.min(regArea[a], regArea[b]);
        const maxArea = Math.max(regArea[a], regArea[b]);

        const singleWrapRatio = seamAB / totalPerim;
        const ix0 = Math.max(regMinX[a], regMinX[b]);
        const iy0 = Math.max(regMinY[a], regMinY[b]);
        const ix1 = Math.min(regMaxX[a], regMaxX[b]);
        const iy1 = Math.min(regMaxY[a], regMaxY[b]);
        const boxAreaB = Math.max(1, (regMaxX[b] - regMinX[b] + 1) * (regMaxY[b] - regMinY[b] + 1));
        const interArea = ix1 >= ix0 && iy1 >= iy0 ? (ix1 - ix0 + 1) * (iy1 - iy0 + 1) : 0;
        const bboxOverlap = interArea / Math.min(boxAreaA, boxAreaB);

        const isTooSmallPart = minArea < Math.max(minStickerAreaPx * 2.0, maxArea * 0.22);
        const isWrappedFeature = singleWrapRatio > 0.34;
        const isNestedBbox = bboxOverlap > 0.45;
        const isWideNonPinchSeam = seamPx > 0.48 * Math.sqrt(Math.max(1, minArea));

        if (isTooSmallPart || isWrappedFeature || isNestedBbox || isWideNonPinchSeam) {
          if (regArea[a] <= regArea[b]) {
            mergeFrom = a;
            mergeInto = b;
          } else {
            mergeFrom = b;
            mergeInto = a;
          }
          break;
        }
      }
      if (mergeFrom > 0) break;
    }

    if (mergeFrom > 0 && mergeInto > 0) {
      const f = mergeFrom;
      const t = mergeInto;
      regArea[t] += regArea[f];
      if (regMinX[f] < regMinX[t]) regMinX[t] = regMinX[f];
      if (regMaxX[f] > regMaxX[t]) regMaxX[t] = regMaxX[f];
      if (regMinY[f] < regMinY[t]) regMinY[t] = regMinY[f];
      if (regMaxY[f] > regMaxY[t]) regMaxY[t] = regMaxY[f];
      regExtPerim[t] += regExtPerim[f];
      regTotalSeam[t] = Math.max(
        0,
        regTotalSeam[t] + regTotalSeam[f] - seamMat[t * stride + f] - seamMat[f * stride + t]
      );
      seamMat[t * stride + f] = 0;
      seamMat[f * stride + t] = 0;
      for (let c = 1; c <= numSeeds; c++) {
        if (c === t || c === f || !active[c]) continue;
        seamMat[t * stride + c] += seamMat[f * stride + c];
        seamMat[c * stride + t] += seamMat[c * stride + f];
      }
      active[f] = 0;
      regMap[f] = t;
      activeCount--;
      changed = true;
    }
  }

  if (activeCount < 2) return null;

  const finalId = new Int32Array(stride);
  for (let id = 1; id <= numSeeds; id++) {
    finalId[id] = findReg(id);
  }

  const seamGlobalIndices = [];
  for (let ly = 1; ly <= ch; ly++) {
    const lRow = ly * lw;
    const gRow = (comp.minY + ly - 1) * pw + comp.minX;
    for (let lx = 1; lx <= cw; lx++) {
      const p = lRow + lx;
      if (!loc[p]) continue;
      const fo = finalId[owner[p]];
      if (fo <= 0) continue;

      let touchesOther = false;
      for (let dy = -1; dy <= 1 && !touchesOther; dy++) {
        const nr = (ly + dy) * lw;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nfo = finalId[owner[nr + lx + dx]];
          if (nfo > 0 && nfo !== fo) {
            touchesOther = true;
            break;
          }
        }
      }
      if (touchesOther) {
        seamGlobalIndices.push(gRow + (lx - 1));
      }
    }
  }

  if (seamGlobalIndices.length === 0) return null;
  return {
    splitRegionsCount: activeCount,
    seamGlobalIndices,
  };
}

/**
 * Build a flat typed-array Spatial Hash Grid of true component boundary pixels in physical `mm` coordinates.
 * Enables exact Euclidean boundary-to-boundary distance queries in `< 2 ms` on A4 300 DPI.
 */
function buildCandidateBoundarySpatialIndex(
  candidates,
  labels,
  binMask,
  pw,
  pad,
  mmPerPxX,
  mmPerPxY,
  pageWmm,
  pageHmm,
  cellMm = 2.0
) {
  const numCands = candidates.length;
  const candPtStart = new Int32Array(numCands);
  const candPtEnd = new Int32Array(numCands);
  const candMinXmm = new Float32Array(numCands);
  const candMaxXmm = new Float32Array(numCands);
  const candMinYmm = new Float32Array(numCands);
  const candMaxYmm = new Float32Array(numCands);

  // Estimate upper bound on boundary pixels (cap preallocation cleanly and grow only if needed)
  let estCap = 1024;
  for (let i = 0; i < numCands; i++) {
    const c = candidates[i];
    estCap += ((c.maxX - c.minX + 1) + (c.maxY - c.minY + 1)) * 4;
  }

  let ptXmm = new Float32Array(estCap);
  let ptYmm = new Float32Array(estCap);
  let ptCand = new Int32Array(estCap);
  let totalPts = 0;

  const ensureCap = (need) => {
    if (need <= ptXmm.length) return;
    const nextCap = Math.max(need, ptXmm.length * 2);
    const nx = new Float32Array(nextCap);
    const ny = new Float32Array(nextCap);
    const nc = new Int32Array(nextCap);
    nx.set(ptXmm);
    ny.set(ptYmm);
    nc.set(ptCand);
    ptXmm = nx;
    ptYmm = ny;
    ptCand = nc;
  };

  for (let ci = 0; ci < numCands; ci++) {
    const c = candidates[ci];
    const targetLbl = c.label;
    candPtStart[ci] = totalPts;
    candMinXmm[ci] = (c.minX - pad + 0.5) * mmPerPxX;
    candMaxXmm[ci] = (c.maxX - pad + 0.5) * mmPerPxX;
    candMinYmm[ci] = (c.minY - pad + 0.5) * mmPerPxY;
    candMaxYmm[ci] = (c.maxY - pad + 0.5) * mmPerPxY;

    for (let y = c.minY; y <= c.maxY; y++) {
      const row = y * pw;
      const ymm = (y - pad + 0.5) * mmPerPxY;
      for (let x = c.minX; x <= c.maxX; x++) {
        const p = row + x;
        if ((binMask[p - 1] & binMask[p + 1] & binMask[p - pw] & binMask[p + pw]) !== 0) continue;
        if (labels[p] !== targetLbl) continue;
        if (totalPts >= ptXmm.length) ensureCap(totalPts + 4096);
        ptXmm[totalPts] = (x - pad + 0.5) * mmPerPxX;
        ptYmm[totalPts] = ymm;
        ptCand[totalPts] = ci;
        totalPts++;
      }
    }
    candPtEnd[ci] = totalPts;
  }

  const invCellMm = 1 / cellMm;
  const gridCols = Math.max(4, Math.ceil(pageWmm * invCellMm) + 4);
  const gridRows = Math.max(4, Math.ceil(pageHmm * invCellMm) + 4);
  const cellHead = new Int32Array(gridCols * gridRows).fill(-1);
  const ptNext = new Int32Array(totalPts);

  for (let p = 0; p < totalPts; p++) {
    const gx = Math.max(0, Math.min(gridCols - 1, ((ptXmm[p] * invCellMm) | 0) + 1));
    const gy = Math.max(0, Math.min(gridRows - 1, ((ptYmm[p] * invCellMm) | 0) + 1));
    const cellIdx = gy * gridCols + gx;
    ptNext[p] = cellHead[cellIdx];
    cellHead[cellIdx] = p;
  }

  /**
   * Compute exact shortest Euclidean distance in mm between boundary pixels of `candA` and `candB`,
   * returning `Infinity` if true boundary distance exceeds `maxSearchMm`.
   */
  function queryTrueBoundaryGapMm(candA, candB, maxSearchMm) {
    // Fast AABB lower-bound prune
    const dxBox = Math.max(0, candMinXmm[candA] - candMaxXmm[candB], candMinXmm[candB] - candMaxXmm[candA]);
    const dyBox = Math.max(0, candMinYmm[candA] - candMaxYmm[candB], candMinYmm[candB] - candMaxYmm[candA]);
    const aabbSq = dxBox * dxBox + dyBox * dyBox;
    const maxSq = maxSearchMm * maxSearchMm;
    if (aabbSq > maxSq) return Infinity;

    const countA = candPtEnd[candA] - candPtStart[candA];
    const countB = candPtEnd[candB] - candPtStart[candB];
    if (countA === 0 || countB === 0) return Math.sqrt(aabbSq);

    const sm = countA <= countB ? candA : candB;
    const lg = countA <= countB ? candB : candA;
    const smStart = candPtStart[sm];
    const smEnd = candPtEnd[sm];
    const lgStart = candPtStart[lg];
    const lgEnd = candPtEnd[lg];
    const lgCount = lgEnd - lgStart;

    const lgMinX = candMinXmm[lg];
    const lgMaxX = candMaxXmm[lg];
    const lgMinY = candMinYmm[lg];
    const lgMaxY = candMaxYmm[lg];

    let bestSq = maxSq;
    let found = false;

    if (lgCount <= 180) {
      // Cache-hot direct scan on tiny contiguous slice
      for (let pa = smStart; pa < smEnd; pa++) {
        const ax = ptXmm[pa];
        const ay = ptYmm[pa];
        const bxDx = ax < lgMinX ? lgMinX - ax : ax > lgMaxX ? ax - lgMaxX : 0;
        const bxDy = ay < lgMinY ? lgMinY - ay : ay > lgMaxY ? ay - lgMaxY : 0;
        if (bxDx * bxDx + bxDy * bxDy > bestSq) continue;

        for (let pb = lgStart; pb < lgEnd; pb++) {
          const dx = ax - ptXmm[pb];
          const dy = ay - ptYmm[pb];
          const dSq = dx * dx + dy * dy;
          if (dSq <= bestSq) {
            bestSq = dSq;
            found = true;
          }
        }
      }
      return found ? Math.sqrt(bestSq) : Infinity;
    }

    // Spatial Hash Grid query for large components
    for (let pa = smStart; pa < smEnd; pa++) {
      const ax = ptXmm[pa];
      const ay = ptYmm[pa];
      const bxDx = ax < lgMinX ? lgMinX - ax : ax > lgMaxX ? ax - lgMaxX : 0;
      const bxDy = ay < lgMinY ? lgMinY - ay : ay > lgMaxY ? ay - lgMaxY : 0;
      if (bxDx * bxDx + bxDy * bxDy > bestSq) continue;

      const rad = Math.sqrt(bestSq);
      const gx0 = Math.max(0, Math.min(gridCols - 1, (((ax - rad) * invCellMm) | 0) + 1));
      const gx1 = Math.max(0, Math.min(gridCols - 1, (((ax + rad) * invCellMm) | 0) + 1));
      const gy0 = Math.max(0, Math.min(gridRows - 1, (((ay - rad) * invCellMm) | 0) + 1));
      const gy1 = Math.max(0, Math.min(gridRows - 1, (((ay + rad) * invCellMm) | 0) + 1));

      for (let gy = gy0; gy <= gy1; gy++) {
        const gRow = gy * gridCols;
        for (let gx = gx0; gx <= gx1; gx++) {
          let pb = cellHead[gRow + gx];
          while (pb !== -1) {
            if (ptCand[pb] === lg) {
              const dx = ax - ptXmm[pb];
              const dy = ay - ptYmm[pb];
              const dSq = dx * dx + dy * dy;
              if (dSq <= bestSq) {
                bestSq = dSq;
                found = true;
              }
            }
            pb = ptNext[pb];
          }
        }
      }
    }

    return found ? Math.sqrt(bestSq) : Infinity;
  }

  return { queryTrueBoundaryGapMm };
}

/**
 * Sort `stickerGroups` using Transitive Row-Band Clustering:
 *  - Groups stickers into horizontal row bands when vertical overlap `>= 35%` of smaller height
 *    (with band-span guard so a 2-row-tall giant sticker cannot collapse two separate rows).
 *  - Sorts bands ascending by `meanY`, and within each band ascending by `minX`.
 *  - Assigns `groupId = 0 .. stickerGroups.length - 1`.
 */
function sortStickerGroupsByRowBands(stickerGroups) {
  const n = stickerGroups.length;
  if (n === 0) return stickerGroups;
  if (n === 1) {
    stickerGroups[0].groupId = 0;
    return stickerGroups;
  }

  // Initial vertical sweep order by center Y
  const byCy = stickerGroups.slice().sort((a, b) => {
    const cyA = (a.minY + a.maxY) * 0.5;
    const cyB = (b.minY + b.maxY) * 0.5;
    return cyA !== cyB ? cyA - cyB : a.minX - b.minX;
  });

  const bands = [];
  for (let i = 0; i < byCy.length; i++) {
    const g = byCy[i];
    const gh = Math.max(1, g.maxY - g.minY);
    const gCy = (g.minY + g.maxY) * 0.5;

    let bestBand = null;
    let bestOverlapRatio = -1;

    for (let bIdx = 0; bIdx < bands.length; bIdx++) {
      const band = bands[bIdx];
      // Check band representative vertical interval [avgMinY, avgMaxY] to prevent 2-row giant collapsing rows
      const avgMinY = band.sumMinY / band.items.length;
      const avgMaxY = band.sumMaxY / band.items.length;
      const avgH = Math.max(1, avgMaxY - avgMinY);
      const bandOverlap = Math.min(g.maxY, avgMaxY) - Math.max(g.minY, avgMinY);
      const bandRatio = bandOverlap / Math.min(gh, avgH);
      if (bandRatio < 0.35) continue;

      // Confirm transitive >= 35% vertical overlap with at least one member of the band
      let maxMemberRatio = 0;
      for (let m = 0; m < band.items.length; m++) {
        const item = band.items[m];
        const ih = Math.max(1, item.maxY - item.minY);
        const ov = Math.min(g.maxY, item.maxY) - Math.max(g.minY, item.minY);
        const r = ov / Math.min(gh, ih);
        if (r > maxMemberRatio) maxMemberRatio = r;
      }

      if (maxMemberRatio >= 0.35 && bandRatio > bestOverlapRatio) {
        bestOverlapRatio = bandRatio;
        bestBand = band;
      }
    }

    if (bestBand) {
      bestBand.items.push(g);
      bestBand.sumCy += gCy;
      bestBand.sumMinY += g.minY;
      bestBand.sumMaxY += g.maxY;
      bestBand.meanY = bestBand.sumCy / bestBand.items.length;
    } else {
      bands.push({
        items: [g],
        sumCy: gCy,
        sumMinY: g.minY,
        sumMaxY: g.maxY,
        meanY: gCy,
      });
    }
  }

  bands.sort((a, b) => (a.meanY !== b.meanY ? a.meanY - b.meanY : a.items[0].minX - b.items[0].minX));

  const sorted = [];
  for (let bIdx = 0; bIdx < bands.length; bIdx++) {
    const items = bands[bIdx].items;
    items.sort((a, b) => (a.minX !== b.minX ? a.minX - b.minX : a.minY - b.minY));
    for (let k = 0; k < items.length; k++) {
      const grp = items[k];
      grp.groupId = sorted.length;
      sorted.push(grp);
    }
  }
  return sorted;
}

/**
 * Stage 3: Label 8-connected components, optionally split touching stickers safely,
 * group decorative satellites via true Euclidean boundary distance, and sort in reading order.
 *
 * @param {object} seg - Output from Stage 2 `segmentStickerBackground`
 * @param {object} prep - Output from Stage 1 `preprocessStickerImage`
 * @param {number} pageWmm
 * @param {number} pageHmm
 * @param {{ minAreaMm2?: number, mergeGapMm?: number, autoSplitTouching?: boolean }} [opts]
 */
export function groupStickerObjects(
  seg,
  prep,
  pageWmm,
  pageHmm,
  { minAreaMm2 = 8.0, mergeGapMm = 0.35, autoSplitTouching = false, protectMajorStickers = false } = {}
) {
  const { binMask, field, isExteriorBg, pw, ph, pad, hasTransparency } = seg;
  const { rgba, sw, sh } = prep;

  const mmPerPxX = pageWmm / sw;
  const mmPerPxY = pageHmm / sh;
  const pxAreaMm2 = mmPerPxX * mmPerPxY;
  const minOuterAreaMm2 = Math.max(1.0, Number(minAreaMm2) || 8.0);
  const minStickerAreaPx = Math.max(30, Math.round(minOuterAreaMm2 / Math.max(1e-6, pxAreaMm2)));

  let autoSplitCount = 0;
  let isPrintedDielineSheet = false;

  // Label initial 8-connected foreground components ONCE; re-run ONLY if `autoSplitTouching` actually carves seams!
  let labeled = labelComponents8(binMask, pw, ph);

  // Safe Touching-Split: strictly NEVER runs when `autoSplitTouching === false`!
  if (autoSplitTouching === true) {
    const initLabels = labeled.labels;
    const initComps = labeled.comps;
    const minSplittablePx = Math.max(120, Math.round(minStickerAreaPx * 1.8));

    for (let cIdx = 0; cIdx < initComps.length; cIdx++) {
      const comp = initComps[cIdx];
      if (comp.area < minSplittablePx) continue;

      let splitRes = null;
      if (!hasTransparency) {
        splitRes = tryPrintedDielineComponentSplit({
          comp,
          initLabels,
          isExteriorBg,
          rgba,
          sw,
          sh,
          pw,
          pad,
          minStickerAreaPx,
        });
        if (splitRes && splitRes.splitRegionsCount >= 2) {
          isPrintedDielineSheet = true;
        }
      }

      // Otherwise (transparent PNGs OR borderless white-bg characters/sheets without printed die-lines):
      // Fill interior holes of entire silhouette and split ONLY genuine narrow pinch-bridges!
      if (!splitRes) {
        splitRes = trySilhouettePinchComponentSplit({
          comp,
          initLabels,
          pw,
          minStickerAreaPx,
        });
      }

      if (splitRes && splitRes.splitRegionsCount >= 2 && splitRes.seamGlobalIndices.length > 0) {
        autoSplitCount += splitRes.splitRegionsCount - 1;
        const seams = splitRes.seamGlobalIndices;
        for (let s = 0; s < seams.length; s++) {
          const gp = seams[s];
          binMask[gp] = 0;
          field[gp] = 0;
        }
      }
    }

    if (autoSplitCount > 0) {
      labeled = labelComponents8(binMask, pw, ph);
    }
  }

  const { labels, comps } = labeled;
  const minSatelliteAreaMm2 = Math.max(0.5, minOuterAreaMm2 * 0.12);
  const candidates = [];
  for (let i = 0; i < comps.length; i++) {
    const c = comps[i];
    const areaMm2 = c.area * pxAreaMm2;
    if (areaMm2 >= minSatelliteAreaMm2) {
      candidates.push({ ...c, areaMm2 });
    }
  }

  if (candidates.length === 0) {
    return {
      labels,
      comps,
      candidates: [],
      stickerGroups: [],
      labelToGroupId: new Int32Array(comps.length + 1).fill(-1),
      droppedOrphanDecorations: [],
      manualReviewFlags: [],
      autoSplitCount,
      isPrintedDielineSheet,
    };
  }

  const effMergeGapMm = Math.max(0, Number(mergeGapMm) || 0);
  const numCands = candidates.length;
  const parent = new Int32Array(numCands);
  const groupAreaMm2 = new Float64Array(numCands);
  let maxCandAreaMm2 = 0;

  for (let i = 0; i < numCands; i++) {
    parent[i] = i;
    const a = candidates[i].areaMm2;
    groupAreaMm2[i] = a;
    if (a > maxCandAreaMm2) maxCandAreaMm2 = a;
  }

  const majorStickerFloorMm2 = Math.max(minOuterAreaMm2 * 1.35, maxCandAreaMm2 * 0.08);
  const candIsMajor = new Uint8Array(numCands);
  const groupHasMajor = new Uint8Array(numCands);
  const majorIndices = [];
  for (let i = 0; i < numCands; i++) {
    if (groupAreaMm2[i] >= majorStickerFloorMm2) {
      candIsMajor[i] = 1;
      groupHasMajor[i] = 1;
      majorIndices.push(i);
    }
  }

  const find = (x) => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let c = x;
    while (c !== r) {
      const nxt = parent[c];
      parent[c] = r;
      c = nxt;
    }
    return r;
  };

  const splitGuardActive = Boolean(protectMajorStickers || autoSplitTouching || autoSplitCount > 0);
  const unite = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return false;
    if (splitGuardActive && groupHasMajor[ra] && groupHasMajor[rb]) {
      return false;
    }
    parent[rb] = ra;
    groupAreaMm2[ra] += groupAreaMm2[rb];
    if (groupHasMajor[rb]) groupHasMajor[ra] = 1;
    return true;
  };

  // Build Spatial Hash Grid over true boundary pixels for exact Euclidean boundary gap queries
  // Note: When caller explicitly passes `mergeGapMm: 0` (`effMergeGapMm <= 0.02`), skip all satellite merging!
  const spatial =
    numCands > 1
      ? buildCandidateBoundarySpatialIndex(
          candidates,
          labels,
          binMask,
          pw,
          pad,
          mmPerPxX,
          mmPerPxY,
          pageWmm,
          pageHmm,
          2.0
        )
      : null;

  const groupMaxBridgeMm = new Float64Array(numCands);

  if (effMergeGapMm > 0.02 && numCands > 1 && spatial) {
    // Precompute each minor/ornament candidate's nearest & 2nd-nearest major sticker true boundary distances
    // so ambiguous mid-gap ornaments between two major stickers are NEVER blindly guessed!
    const nearestMajorDist = new Float64Array(numCands).fill(Infinity);
    const secondNearestMajorDist = new Float64Array(numCands).fill(Infinity);

    if (majorIndices.length >= 2) {
      const maxMajorProbeMm = Math.max(effMergeGapMm * 2.5, 9.5);
      for (let i = 0; i < numCands; i++) {
        if (candIsMajor[i]) continue;
        let d1 = Infinity;
        let d2 = Infinity;
        for (let m = 0; m < majorIndices.length; m++) {
          const mj = majorIndices[m];
          const d = spatial.queryTrueBoundaryGapMm(i, mj, Math.min(maxMajorProbeMm, d2));
          if (d < d1) {
            d2 = d1;
            d1 = d;
          } else if (d < d2) {
            d2 = d;
          }
        }
        nearestMajorDist[i] = d1;
        secondNearestMajorDist[i] = d2;
      }
    }

    const pairs = [];
    for (let i = 0; i < numCands; i++) {
      const a = candidates[i];
      const aMm2 = a.areaMm2;
      for (let j = i + 1; j < numCands; j++) {
        const b = candidates[j];
        const bMm2 = b.areaMm2;

        if (splitGuardActive && candIsMajor[i] && candIsMajor[j]) continue;

        const smArea = aMm2 <= bMm2 ? aMm2 : bMm2;
        const lgArea = aMm2 <= bMm2 ? bMm2 : aMm2;
        const smIdx = aMm2 <= bMm2 ? i : j;
        const lgIdx = aMm2 <= bMm2 ? j : i;
        const smCand = candidates[smIdx];
        const lgCand = candidates[lgIdx];
        const smW = smCand.maxX - smCand.minX + 1;
        const smH = smCand.maxY - smCand.minY + 1;
        const minSpanPx = smW < smH ? smW : smH;

        // Adaptive decorative ornament capture (stars, hearts, speed-lines, crescent swooshes around parent character)
        const isDecorativeOrnament =
          smArea <= lgArea * 0.06 &&
          smArea >= Math.max(0.8, minOuterAreaMm2 * 0.10) &&
          minSpanPx >= 2;

        const parentEquivDiamMm = 2 * Math.sqrt(lgArea / Math.PI);
        const allowedGapMm = isDecorativeOrnament
          ? Math.max(effMergeGapMm, Math.min(5.5, 0.09 * parentEquivDiamMm))
          : effMergeGapMm;

        if (allowedGapMm <= 0.02) continue;

        const trueBoundaryGapMm = spatial.queryTrueBoundaryGapMm(i, j, allowedGapMm);
        if (trueBoundaryGapMm > allowedGapMm) continue;

        // If 2nd-nearest major sticker exists, require unambiguous proximity (`0.65`, or `0.85` when ornament sits inside parent's BBox pocket!)
        if (isDecorativeOrnament && majorIndices.length >= 2 && !candIsMajor[smIdx]) {
          const d2 = secondNearestMajorDist[smIdx];
          if (d2 < Infinity) {
            const padPx = Math.round(2.0 / Math.max(1e-4, mmPerPxX));
            const ovX = Math.max(0, Math.min(smCand.maxX, lgCand.maxX + padPx) - Math.max(smCand.minX, lgCand.minX - padPx) + 1);
            const ovY = Math.max(0, Math.min(smCand.maxY, lgCand.maxY + padPx) - Math.max(smCand.minY, lgCand.minY - padPx) + 1);
            const smBoxArea = Math.max(1, smW * smH);
            const inParentPocket = (ovX * ovY) / smBoxArea >= 0.35;
            const maxAmbigRatio = inParentPocket ? 0.86 : 0.65;
            if (trueBoundaryGapMm > d2 * maxAmbigRatio) {
              continue;
            }
          }
        }

        pairs.push({
          i,
          j,
          trueBoundaryGapMm,
          allowedGapMm,
          isDecorativeOrnament,
        });
      }
    }

    pairs.sort((p, q) => p.trueBoundaryGapMm - q.trueBoundaryGapMm);

    for (let k = 0; k < pairs.length; k++) {
      const { i, j, trueBoundaryGapMm } = pairs[k];
      const ra = find(i);
      const rb = find(j);
      if (ra === rb) continue;

      const smallerGrpMm2 = Math.min(groupAreaMm2[ra], groupAreaMm2[rb]);
      const largerGrpMm2 = Math.max(groupAreaMm2[ra], groupAreaMm2[rb]);
      if (splitGuardActive && smallerGrpMm2 >= Math.max(minOuterAreaMm2 * 1.35, largerGrpMm2 * 0.10)) {
        continue;
      }

      const prevMaxBridge = Math.max(groupMaxBridgeMm[ra], groupMaxBridgeMm[rb]);
      if (unite(ra, rb)) {
        const root = find(ra);
        const neededBridge = Math.max(trueBoundaryGapMm + 0.85, effMergeGapMm * 1.45);
        groupMaxBridgeMm[root] = Math.max(prevMaxBridge, neededBridge);
      }
    }
  }

  // Collect grouped stickers (dropping tiny unattached dust < minOuterAreaMm2)
  const groupMap = new Map();
  for (let i = 0; i < numCands; i++) {
    const root = find(i);
    let arr = groupMap.get(root);
    if (!arr) {
      arr = [];
      groupMap.set(root, arr);
    }
    arr.push({ candIdx: i, comp: candidates[i] });
  }

  const rawStickerGroups = [];
  const droppedOrphanDecorations = [];

  for (const [rootIdx, entries] of groupMap.entries()) {
    // Sort components inside each group descending by area so `comps[0]` is always the primary outer body
    entries.sort((a, b) => b.comp.area - a.comp.area);
    const grpComps = new Array(entries.length);
    const grpCandIndices = new Array(entries.length);
    let totalAreaPx = 0;
    let totalAreaMm2 = 0;
    let minX = pw;
    let maxX = 0;
    let minY = ph;
    let maxY = 0;

    for (let k = 0; k < entries.length; k++) {
      const c = entries[k].comp;
      grpComps[k] = c;
      grpCandIndices[k] = entries[k].candIdx;
      totalAreaPx += c.area;
      totalAreaMm2 += c.areaMm2;
      if (c.minX < minX) minX = c.minX;
      if (c.maxX > maxX) maxX = c.maxX;
      if (c.minY < minY) minY = c.minY;
      if (c.maxY > maxY) maxY = c.maxY;
    }

    if (totalAreaMm2 < minOuterAreaMm2) {
      if (totalAreaMm2 >= Math.max(1.0, minOuterAreaMm2 * 0.16)) {
        droppedOrphanDecorations.push({
          areaMm2: Math.round(totalAreaMm2 * 100) / 100,
          centerMm: [
            Math.round((((minX + maxX) * 0.5 - pad) * mmPerPxX) * 100) / 100,
            Math.round((((minY + maxY) * 0.5 - pad) * mmPerPxY) * 100) / 100,
          ],
        });
      }
      continue;
    }

    const maxBridgeGapMm = groupMaxBridgeMm[rootIdx] || 0;
    const minXmm = (minX - pad) * mmPerPxX;
    const maxXmm = (maxX - pad + 1) * mmPerPxX;
    const minYmm = (minY - pad) * mmPerPxY;
    const maxYmm = (maxY - pad + 1) * mmPerPxY;

    rawStickerGroups.push({
      groupId: 0,
      comps: grpComps,
      primaryComp: grpComps[0],
      componentLabels: grpComps.map((c) => c.label),
      _candIndices: grpCandIndices,
      totalAreaPx,
      totalAreaMm2,
      areaMm2: totalAreaMm2,
      minX,
      maxX,
      minY,
      maxY,
      bboxMm: {
        minX: minXmm,
        minY: minYmm,
        maxX: maxXmm,
        maxY: maxYmm,
        widthMm: maxXmm - minXmm,
        heightMm: maxYmm - minYmm,
      },
      maxBridgeGapMm,
      bridgeGapMm: maxBridgeGapMm,
    });
  }

  // Sort in reading order with Transitive Row-Band Clustering and assign `groupId = 0..N-1`
  const stickerGroups = sortStickerGroupsByRowBands(rawStickerGroups);

  const labelToGroupId = new Int32Array(comps.length + 1).fill(-1);
  for (let gIdx = 0; gIdx < stickerGroups.length; gIdx++) {
    const grp = stickerGroups[gIdx];
    for (let k = 0; k < grp.comps.length; k++) {
      labelToGroupId[grp.comps[k].label] = grp.groupId;
    }
  }

  // Build manual review flags for uncertain / ambiguous cases
  const manualReviewFlags = [];
  if (autoSplitCount > 0) {
    manualReviewFlags.push({
      code: 'AUTO_SPLIT_TOUCHING_SEAM',
      severity: 'review',
      message: `Đã tự động tách ${autoSplitCount} vùng tem bị dính/chạm nhau — cần kiểm tra xác nhận đường cắt tại khe tách.`,
    });
  }

  const maxAmbigGapMm = Math.max(2.2, effMergeGapMm * 2.5);
  for (let i = 0; i < stickerGroups.length; i++) {
    const ga = stickerGroups[i];
    for (let j = i + 1; j < stickerGroups.length; j++) {
      const gb = stickerGroups[j];
      const smaller = Math.min(ga.totalAreaMm2, gb.totalAreaMm2);
      const larger = Math.max(ga.totalAreaMm2, gb.totalAreaMm2);
      if (smaller > larger * 0.28) continue;

      const dxBoxMm = Math.max(0, ga.minX - gb.maxX, gb.minX - ga.maxX) * mmPerPxX;
      const dyBoxMm = Math.max(0, ga.minY - gb.maxY, gb.minY - ga.maxY) * mmPerPxY;
      if (Math.hypot(dxBoxMm, dyBoxMm) > maxAmbigGapMm) continue;

      // Measure true boundary Euclidean distance between group ga and group gb
      let gapMm = Infinity;
      if (spatial) {
        for (let ca = 0; ca < ga._candIndices.length; ca++) {
          for (let cb = 0; cb < gb._candIndices.length; cb++) {
            const d = spatial.queryTrueBoundaryGapMm(
              ga._candIndices[ca],
              gb._candIndices[cb],
              Math.min(maxAmbigGapMm, gapMm)
            );
            if (d < gapMm) gapMm = d;
          }
        }
      } else {
        gapMm = Math.hypot(dxBoxMm, dyBoxMm);
      }

      if (gapMm > effMergeGapMm && gapMm <= maxAmbigGapMm) {
        const sA = String(i + 1).padStart(2, '0');
        const sB = String(j + 1).padStart(2, '0');
        manualReviewFlags.push({
          code: 'AMBIGUOUS_UNGROUPED_SATELLITE',
          severity: 'review',
          stickerIndices: [i + 1, j + 1],
          gapMm: Math.round(gapMm * 100) / 100,
          message: `Sticker ${sA} & Sticker ${sB}: Hai vùng artwork cách nhau ${gapMm.toFixed(2)} mm bị tách thành hai đối tượng nhưng chưa được grouping — cần kiểm tra thủ công.`,
        });
      }
    }
  }

  for (let d = 0; d < droppedOrphanDecorations.length; d++) {
    const drop = droppedOrphanDecorations[d];
    manualReviewFlags.push({
      code: 'DROPPED_SMALL_ISLAND_CHECK',
      severity: 'review',
      areaMm2: drop.areaMm2,
      centerMm: drop.centerMm,
      message: `Chi tiết nhỏ rời (${drop.areaMm2} mm² tại x=${drop.centerMm[0]} mm, y=${drop.centerMm[1]} mm) nhỏ hơn ngưỡng tem độc lập (${minOuterAreaMm2} mm²) và nằm xa tem chính — cần kiểm tra thủ công.`,
    });
  }

  // Strip internal temporary helper `_candIndices` for clean public output
  for (let i = 0; i < stickerGroups.length; i++) {
    delete stickerGroups[i]._candIndices;
  }

  return {
    labels,
    comps,
    candidates,
    stickerGroups,
    labelToGroupId,
    droppedOrphanDecorations,
    manualReviewFlags,
    autoSplitCount,
    isPrintedDielineSheet,
  };
}
