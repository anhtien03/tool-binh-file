/**
 * PrintKit — Contour Bleed Color Fill / Edge-Extend Helper (Additive UI/Preview & Export Helper)
 *
 * Fills the outward BLEED contour zone (Layer 3 equivalent) with each sticker's actual outer-rim
 * color (auto-sampled inward from the artwork edge) or a user-selected solid color, then composites
 * the sticker artwork cleanly on top with exterior white paper knocked out via edge flood-fill.
 *
 * ZERO edits to any LOCKED engine file.
 */

import { PDFDocument, cmyk, pushGraphicsState, popGraphicsState, moveTo, lineTo, appendBezierCurve, closePath, stroke, setStrokingColor, setLineWidth } from 'pdf-lib';

const SPLIT_MM_TO_PT = 72 / 25.4;
const SPLIT_PX_PER_MM_300DPI = 300 / 25.4;

export function traceContourPathOnCtx(ctx, poly, padMm, scaleX, scaleY = scaleX) {
  if (!poly || poly.length < 2) return false;
  ctx.beginPath();
  if (poly.beziersMm && poly.beziersMm.length >= 2) {
    for (const cmd of poly.beziersMm) {
      if (cmd.type === 'M' && cmd.to) {
        ctx.moveTo((padMm + cmd.to[0]) * scaleX, (padMm + cmd.to[1]) * scaleY);
      } else if (cmd.type === 'L' && cmd.to) {
        ctx.lineTo((padMm + cmd.to[0]) * scaleX, (padMm + cmd.to[1]) * scaleY);
      } else if (cmd.type === 'C' && cmd.c1 && cmd.c2 && cmd.to) {
        ctx.bezierCurveTo(
          (padMm + cmd.c1[0]) * scaleX,
          (padMm + cmd.c1[1]) * scaleY,
          (padMm + cmd.c2[0]) * scaleX,
          (padMm + cmd.c2[1]) * scaleY,
          (padMm + cmd.to[0]) * scaleX,
          (padMm + cmd.to[1]) * scaleY
        );
      }
    }
  } else {
    for (let i = 0; i < poly.length; i++) {
      const vx = (padMm + poly[i][0]) * scaleX;
      const vy = (padMm + poly[i][1]) * scaleY;
      if (i === 0) ctx.moveTo(vx, vy);
      else ctx.lineTo(vx, vy);
    }
  }
  ctx.closePath();
  return true;
}

/**
 * Create a copy of `sourceCanvas` where exterior near-white paper background pixels
 * (4-connected from the canvas borders) are made transparent (alpha = 0), while interior
 * white design elements inside stickers remain 100% opaque.
 */
export function buildPaperTransparentCanvas(sourceCanvas, whiteThreshold = 242) {
  if (!sourceCanvas || !sourceCanvas.width || !sourceCanvas.height) return sourceCanvas;
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  const srcCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
  const imgData = srcCtx.getImageData(0, 0, w, h);
  const d = imgData.data;

  // Transparent PNG branch: perform 2px Color-Decontamination / White-Halo Defringe along semi-transparent edges
  // so white-matted anti-alias fringes (from Photoshop/Canva/Remove.bg) NEVER leave a white seam along the Cut Line!
  const corners = [0, (w - 1) * 4, (h - 1) * w * 4, (h * w - 1) * 4];
  if (corners.every((idx) => d[idx + 3] < 200)) {
    if (typeof document === 'undefined') return sourceCanvas;
    let changed = false;
    const orig = new Uint8ClampedArray(d);
    for (let y = 2; y < h - 2; y++) {
      const row = y * w;
      for (let x = 2; x < w - 2; x++) {
        const p = row + x;
        const i = p * 4;
        const a = orig[i + 3];
        if (a === 0 || a >= 250) continue;
        // Strip ultra-faint ghost dust (< 18 alpha) outside stickers
        if (a < 18) {
          d[i + 3] = 0;
          changed = true;
          continue;
        }
        // Only decontaminate pixels bordering lower-alpha exterior
        const touchesExt =
          orig[i - 4 + 3] < 140 ||
          orig[i + 4 + 3] < 140 ||
          orig[(p - w) * 4 + 3] < 140 ||
          orig[(p + w) * 4 + 3] < 140;
        if (!touchesExt) continue;

        const lum = 0.299 * orig[i] + 0.587 * orig[i + 1] + 0.114 * orig[i + 2];
        // Find nearest fully-opaque interior pixel within 2px radius
        let bestInIdx = -1;
        let minLum = lum;
        for (let dy = -2; dy <= 2; dy++) {
          const nr = (y + dy) * w;
          for (let dx = -2; dx <= 2; dx++) {
            const ni = (nr + x + dx) * 4;
            if (orig[ni + 3] < 245) continue;
            const nLum = 0.299 * orig[ni] + 0.587 * orig[ni + 1] + 0.114 * orig[ni + 2];
            if (nLum < minLum) {
              minLum = nLum;
              bestInIdx = ni;
            }
          }
        }
        // Replace white-contaminated edge RGB with pure interior artwork RGB while keeping smooth anti-alias alpha!
        if (bestInIdx >= 0 && lum - minLum > 14) {
          d[i] = orig[bestInIdx];
          d[i + 1] = orig[bestInIdx + 1];
          d[i + 2] = orig[bestInIdx + 2];
          changed = true;
        }
      }
    }
    if (!changed) return sourceCanvas;
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const outCtx = out.getContext('2d');
    if (!outCtx || typeof outCtx.putImageData !== 'function') return sourceCanvas;
    outCtx.putImageData(imgData, 0, 0);
    return out;
  }

  const isNearWhite = (pIdx) => {
    const i = pIdx * 4;
    return d[i + 3] < 30 || (d[i] >= whiteThreshold && d[i + 1] >= whiteThreshold && d[i + 2] >= whiteThreshold);
  };

  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;

  const trySeed = (x, y) => {
    const p = y * w + x;
    if (!visited[p] && isNearWhite(p)) {
      visited[p] = 1;
      queue[tail++] = p;
    }
  };

  for (let x = 0; x < w; x++) {
    trySeed(x, 0);
    trySeed(x, h - 1);
  }
  for (let y = 1; y < h - 1; y++) {
    trySeed(0, y);
    trySeed(w - 1, y);
  }

  while (head < tail) {
    const p = queue[head++];
    const x = p % w;
    const y = (p - x) / w;
    if (x > 0) {
      const np = p - 1;
      if (!visited[np] && isNearWhite(np)) { visited[np] = 1; queue[tail++] = np; }
    }
    if (x + 1 < w) {
      const np = p + 1;
      if (!visited[np] && isNearWhite(np)) { visited[np] = 1; queue[tail++] = np; }
    }
    if (y > 0) {
      const np = p - w;
      if (!visited[np] && isNearWhite(np)) { visited[np] = 1; queue[tail++] = np; }
    }
    if (y + 1 < h) {
      const np = p + w;
      if (!visited[np] && isNearWhite(np)) { visited[np] = 1; queue[tail++] = np; }
    }
  }

  // Knock out exterior paper
  for (let p = 0; p < w * h; p++) {
    if (visited[p]) {
      d[p * 4 + 3] = 0;
    }
  }

  // Smart 3-pass 8-connected anti-alias / WebP white-fringe removal along the exterior paper boundary:
  // Compares each border pixel's luminance against its inward artwork neighbor (3px away from paper)
  // so dark stickers (e.g. dark green) lose 100% of their bright white-blended halo even in deep
  // concave valleys, while light stickers (e.g. cream) are never over-eroded.
  let curMask = visited;
  for (let pass = 0; pass < 3; pass++) {
    const nextMask = new Uint8Array(curMask);
    for (let y = 3; y < h - 3; y++) {
      for (let x = 3; x < w - 3; x++) {
        const p = y * w + x;
        if (curMask[p]) continue;
        const nL = curMask[p - 1], nR = curMask[p + 1], nU = curMask[p - w], nD = curMask[p + w];
        const nUL = curMask[p - w - 1], nUR = curMask[p - w + 1], nDL = curMask[p + w - 1], nDR = curMask[p + w + 1];
        if (!nL && !nR && !nU && !nD && !nUL && !nUR && !nDL && !nDR) continue;

        const i = p * 4;
        const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

        // Probe 3px inward away from exterior paper (using 8-neighbor gradient direction)
        const gx = (nL || nUL || nDL ? 1 : 0) - (nR || nUR || nDR ? 1 : 0);
        const gy = (nU || nUL || nUR ? 1 : 0) - (nD || nDL || nDR ? 1 : 0);
        const ip = (y + gy * 3) * w + (x + gx * 3);
        const ii = ip * 4;
        const inLum = curMask[ip] ? lum : 0.299 * d[ii] + 0.587 * d[ii + 1] + 0.114 * d[ii + 2];

        const lumDiff = lum - inLum;
        if ((d[i] > 230 && d[i + 1] > 230 && d[i + 2] > 230) || lumDiff > 18) {
          d[i + 3] = 0;
          nextMask[p] = 1;
        } else if (lumDiff > 7) {
          const factor = Math.max(0, Math.min(1, 1 - (lumDiff - 7) / 12));
          d[i + 3] = Math.round(d[i + 3] * factor);
        }
      }
    }
    curMask = nextMask;
  }

  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  out.getContext('2d').putImageData(imgData, 0, 0);
  return out;
}

function signedPolyAreaMm(poly) {
  let a = 0;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  }
  return a * 0.5;
}

/**
 * Compute inward unit normals at each vertex of a closed 2D polygon (Canvas Y-down coordinates).
 * For Y-down: signedPolyArea > 0 means clockwise (CW), so inward normal of edge (dx, dy) is (-dy, dx).
 */
function computeInwardNormalsMm(poly) {
  const n = poly.length;
  const sgn = signedPolyAreaMm(poly) >= 0 ? 1 : -1;
  const ex = new Float64Array(n);
  const ey = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const L = Math.hypot(dx, dy) || 1;
    ex[i] = (sgn * -dy) / L;
    ey[i] = (sgn * dx) / L;
  }
  const nx = new Float64Array(n);
  const ny = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const p = (i - 1 + n) % n;
    const vx = ex[p] + ex[i];
    const vy = ey[p] + ey[i];
    const L = Math.hypot(vx, vy) || 1;
    nx[i] = vx / L;
    ny[i] = vy / L;
  }
  return { nx, ny };
}

function resampleClosedPolyMm(poly, targetCount = 160) {
  if (!poly || poly.length < 3) return poly || [];
  const n = poly.length;
  const cum = [0];
  let total = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    total += Math.hypot(b[0] - a[0], b[1] - a[1]);
    cum.push(total);
  }
  if (total < 1e-3) return poly;
  const m = Math.max(48, Math.min(260, Math.round(targetCount)));
  const out = [];
  let k = 0;
  for (let i = 0; i < m; i++) {
    const s = (total * i) / m;
    while (k < n - 1 && cum[k + 1] <= s) k++;
    const p = poly[k];
    const q = poly[(k + 1) % n];
    const seg = cum[k + 1] - cum[k];
    const t = seg > 1e-9 ? (s - cum[k]) / seg : 0;
    out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
  }
  return out;
}

/**
 * Sample the perimeter colors right at the CUT boundary & apply 7-tap tangential Gaussian smoothing
 * so hair/photo details extend smoothly without barcode/zebra spokes, and white-margin segments extend pure white.
 */
export function analyzeStickerRimColors(sourceCanvas, cutPolyMm, totalWmm, totalHmm, fallbackHex = '#ffffff') {
  if (!sourceCanvas || !cutPolyMm || cutPolyMm.length < 3 || !totalWmm || !totalHmm) {
    return { isWhiteBorder: false, medianColor: fallbackHex, ringPoints: [], ringColors: [] };
  }
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  const pxPerMmX = w / totalWmm;
  const pxPerMmY = h / totalHmm;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of cutPolyMm) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }

  const bx0 = Math.max(0, Math.floor(minX * pxPerMmX) - 2);
  const by0 = Math.max(0, Math.floor(minY * pxPerMmY) - 2);
  const bx1 = Math.min(w - 1, Math.ceil(maxX * pxPerMmX) + 2);
  const by1 = Math.min(h - 1, Math.ceil(maxY * pxPerMmY) + 2);
  const bw = bx1 - bx0 + 1;
  const bh = by1 - by0 + 1;
  if (bw <= 0 || bh <= 0) {
    return { isWhiteBorder: false, medianColor: fallbackHex, ringPoints: [], ringColors: [] };
  }

  const data = sourceCanvas.getContext('2d', { willReadFrequently: true }).getImageData(bx0, by0, bw, bh).data;
  const ringPoints = resampleClosedPolyMm(cutPolyMm, Math.min(220, Math.max(72, cutPolyMm.length)));
  const { nx, ny } = computeInwardNormalsMm(ringPoints);
  const m = ringPoints.length;

  // Probe inside CUT boundary:
  // - For VECTOR_ORIGINAL die-lines (e.g. Illustrator `.ai`/`.pdf` where the stroked die-line itself is rendered at 0..0.25mm on rawCanvas),
  //   probe at [0.38, 0.62, 0.95, 1.35] mm inside CUT (like `sampleNearDie` in `com.bleedkit.irregular`) so we never sample the die-line stroke ink!
  // - For RASTER_DERIVED contours: probe strictly near CUT (1px .. ~0.35mm inside CUT) so intentional white die-cut borders stay white.
  const onePxMm = 1 / Math.max(1, Math.min(pxPerMmX, pxPerMmY));
  const isVectorDie = cutPolyMm?.provenance === 'VECTOR_ORIGINAL' || cutPolyMm?.provenance === 'VECTOR_TRANSFORMED';

  // Smart depth probing:
  // - Skip thin 1-2px dark/gray hairlines or transparent offset gaps at the very edge when detecting
  //   whether a sticker actually has a white interior border (e.g. PNG with 1px black outline wrapping a white sticker margin!)
  //   OR genuine edge-to-edge color artwork (e.g. 9-sticker sock cards / penguins even at offset=+0.25mm).
  const nearRimDepths = isVectorDie
    ? [Math.max(0.36, onePxMm * 2.2), Math.max(0.62, onePxMm * 3.6), Math.max(0.95, onePxMm * 5.2), Math.max(1.35, onePxMm * 7.5)]
    : [
      Math.max(0.05, onePxMm * 1.0),
      Math.max(0.14, onePxMm * 2.2),
      Math.max(0.28, onePxMm * 3.8),
      Math.max(0.48, onePxMm * 6.0),
      Math.max(0.75, onePxMm * 9.0),
    ];

  const rawRgb = new Array(m).fill(null);
  let whiteCount = 0;
  let coloredCount = 0;
  let deepWhiteMoatHits = 0;
  let deepValidHits = 0;
  const rs = [], gs = [], bs = [];

  for (let i = 0; i < m; i++) {
    const [px, py] = ringPoints[i];
    const inx = nx[i];
    const iny = ny[i];

    // 1. Find the first opaque pixel along the inward normal (tolerating offset>0 transparent gap)
    //    AND check 2..5px deeper behind any 1-2px dark outer hairline to detect white-bordered stickers!
    let picked = null;
    let firstOpaqueIdx = -1;
    let firstOpaqueRgb = null;
    let sawDarkHairlineAtEdge = false;
    let sawWhiteBehindEdge = false;

    for (let di = 0; di < nearRimDepths.length; di++) {
      const dMm = nearRimDepths[di];
      const sx = Math.round((px + inx * dMm) * pxPerMmX) - bx0;
      const sy = Math.round((py + iny * dMm) * pxPerMmY) - by0;
      if (sx < 0 || sy < 0 || sx >= bw || sy >= bh) continue;
      const idx = (sy * bw + sx) * 4;
      const r = data[idx], g = data[idx + 1], b = data[idx + 2], a = data[idx + 3];
      if (a < 180) continue;

      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const isWhitePx = r >= 234 && g >= 234 && b >= 234 && sat <= 18;
      const isDarkHairlinePx = lum < 175 && sat <= 32;

      if (firstOpaqueIdx < 0) {
        firstOpaqueIdx = di;
        firstOpaqueRgb = [r, g, b];
        if (isWhitePx) {
          sawWhiteBehindEdge = true;
          break;
        }
        if (isDarkHairlinePx) {
          sawDarkHairlineAtEdge = true;
          continue; // keep probing 1-2 steps deeper to see if white sticker border lies behind this 1px black line!
        }
        picked = [r, g, b];
        break;
      } else if (sawDarkHairlineAtEdge) {
        if (isWhitePx) {
          sawWhiteBehindEdge = true;
          break;
        }
        // Still dark or real colored artwork behind the dark edge -> not a white moat
        if (!isDarkHairlinePx) {
          picked = [r, g, b];
          break;
        }
      }
    }

    if (firstOpaqueIdx >= 0) {
      deepValidHits++;
      if (sawWhiteBehindEdge) deepWhiteMoatHits++;
    }

    if (!picked && firstOpaqueRgb && !sawWhiteBehindEdge) {
      picked = firstOpaqueRgb;
    }

    if (sawWhiteBehindEdge) {
      rawRgb[i] = [255, 255, 255];
      whiteCount++;
    } else if (picked) {
      rawRgb[i] = picked;
      coloredCount++;
      rs.push(picked[0]);
      gs.push(picked[1]);
      bs.push(picked[2]);
    }
  }

  const totalValid = whiteCount + coloredCount;
  // Detect genuine all-around white-bordered die-cut stickers (>= 82% white rim behind any 1-2px outer hairline),
  // while ensuring characters with partial white hair + colored clothes (e.g. 30% white hair, 70% blue hood) get colored bleed!
  if (
    totalValid === 0 ||
    whiteCount / totalValid >= 0.82 ||
    (deepValidHits > 0 && deepWhiteMoatHits / deepValidHits >= 0.82)
  ) {
    return { isWhiteBorder: true, medianColor: '#ffffff', ringPoints, ringColors: [] };
  }

  // Fill any missing sample from nearest neighbor
  for (let i = 0; i < m; i++) {
    if (rawRgb[i]) continue;
    for (let k = 1; k < m; k++) {
      const aCol = rawRgb[(i - k + m) % m];
      const bCol = rawRgb[(i + k) % m];
      if (aCol) { rawRgb[i] = aCol; break; }
      if (bCol) { rawRgb[i] = bCol; break; }
    }
    if (!rawRgb[i]) rawRgb[i] = [255, 255, 255];
  }

  // Edge-preserving bilateral tangential smoothing along perimeter:
  // Smooths jagged raster noise within each color run while keeping sharp multi-color transitions (|dRGB| > 80) crisp!
  const weights = [1, 3, 6, 7, 6, 3, 1];
  const ringColors = new Array(m);
  for (let i = 0; i < m; i++) {
    const center = rawRgb[i];
    let sr = 0, sg = 0, sb = 0, wAcc = 0;
    for (let k = -3; k <= 3; k++) {
      const c = rawRgb[(i + k + m) % m];
      const diff = Math.abs(c[0] - center[0]) + Math.abs(c[1] - center[1]) + Math.abs(c[2] - center[2]);
      if (k !== 0 && diff > 80) continue;
      const wt = weights[k + 3];
      sr += c[0] * wt;
      sg += c[1] * wt;
      sb += c[2] * wt;
      wAcc += wt;
    }
    const denom = Math.max(1, wAcc);
    ringColors[i] = `rgb(${Math.round(sr / denom)}, ${Math.round(sg / denom)}, ${Math.round(sb / denom)})`;
  }

  let medianColor = '#ffffff';
  if (whiteCount >= coloredCount) {
    medianColor = '#ffffff';
  } else if (rs.length > 0) {
    rs.sort((a, b) => a - b);
    gs.sort((a, b) => a - b);
    bs.sort((a, b) => a - b);
    const mid = Math.floor(rs.length / 2);
    medianColor = `rgb(${rs[mid]}, ${gs[mid]}, ${bs[mid]})`;
  }

  return { isWhiteBorder: false, medianColor, ringPoints, ringColors, normals: { nx, ny } };
}

/**
 * Sample the dominant/median outer rim color of a sticker (white-border aware).
 */
export function sampleStickerEdgeColor(sourceCanvas, cutPolyMm, totalWmm, totalHmm, fallbackHex = '#ffffff') {
  return analyzeStickerRimColors(sourceCanvas, cutPolyMm, totalWmm, totalHmm, fallbackHex).medianColor;
}

/**
 * Flatten a studio contour (sampling cubic Beziers if present) into dense pixel coordinates inside an ROI.
 */
function flattenPolyToLocalPx(poly, bx0, by0, pxPerMmX, pxPerMmY) {
  const pts = [];
  if (Array.isArray(poly?.beziersMm) && poly.beziersMm.length >= 2) {
    let cur = null;
    for (const cmd of poly.beziersMm) {
      if (cmd.type === 'M' && cmd.to) {
        cur = cmd.to;
        pts.push([cur[0] * pxPerMmX - bx0, cur[1] * pxPerMmY - by0]);
      } else if (cmd.type === 'L' && cmd.to) {
        cur = cmd.to;
        pts.push([cur[0] * pxPerMmX - bx0, cur[1] * pxPerMmY - by0]);
      } else if (cmd.type === 'C' && cur && cmd.c1 && cmd.c2 && cmd.to) {
        const [p0, p1, p2, p3] = [cur, cmd.c1, cmd.c2, cmd.to];
        const steps = 8;
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          const u = 1 - t;
          const x = u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0];
          const y = u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1];
          pts.push([x * pxPerMmX - bx0, y * pxPerMmY - by0]);
        }
        cur = p3;
      }
    }
    if (pts.length >= 3) return pts;
  }
  if (Array.isArray(poly)) {
    for (const p of poly) {
      if (Array.isArray(p) && p.length >= 2) {
        pts.push([p[0] * pxPerMmX - bx0, p[1] * pxPerMmY - by0]);
      }
    }
  }
  return pts;
}

/**
 * Scanline fill a polygon (with optional holes via even-odd parity) into a 0/1 mask of size `bw x bh`.
 */
function rasterizeContourMaskLocal(outerPts, holePtsList, bw, bh) {
  const mask = new Uint8Array(bw * bh);
  const rings = [outerPts, ...(holePtsList || [])].filter((r) => r && r.length >= 3);
  if (rings.length === 0) return mask;
  const xs = [];
  for (let y = 0; y < bh; y++) {
    const sy = y + 0.5;
    xs.length = 0;
    for (const ring of rings) {
      const n = ring.length;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const yi = ring[i][1];
        const yj = ring[j][1];
        if ((yi > sy) !== (yj > sy)) {
          const xInt = ring[i][0] + ((sy - yi) * (ring[j][0] - ring[i][0])) / (yj - yi);
          xs.push(xInt);
        }
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    const row = y * bw;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xStart = Math.max(0, Math.ceil(xs[k] - 0.5));
      const xEnd = Math.min(bw - 1, Math.floor(xs[k + 1] - 0.5));
      for (let x = xStart; x <= xEnd; x++) {
        mask[row + x] = 1;
      }
    }
  }
  return mask;
}

/**
 * Exact 2-pass Felzenszwalb-Huttenlocher 2D Nearest-Seed Euclidean Voronoi extension.
 * Given an RGBA buffer (`bw x bh`) and a 0/1 `seedMask`, fills EVERY pixel `(x, y)` in `outRgba`
 * with the EXACT RGB color of the closest seed pixel in 2D Euclidean distance in O(bw * bh) time.
 * Produces crisp per-pixel multi-color bleed extension (zero 6mm stair-steps, zero radial gaps)
 * for BOTH outward bleed AND inward hole bleed simultaneously!
 */
export function computeNearestSeedBleedRgba(srcRgba, seedMask, bw, bh, outDistSq = null) {
  export function computeNearestSeedBleedRgba(srcRgba, seedMask, bw, bh, outDistSq = null, outNearestIdx = null) {
    const total = bw * bh;
    const INF = 1e12;
    const colDist2 = new Float64Array(total);
    const colNearY = new Int32Array(total);
    colNearY.fill(-1);

    // Pass 1: exact 1D nearest seed along every column (forward + backward scan)
    for (let x = 0; x < bw; x++) {
      let lastSeedY = -1;
      for (let y = 0; y < bh; y++) {
        const p = y * bw + x;
        if (seedMask[p]) {
          lastSeedY = y;
          colDist2[p] = 0;
          colNearY[p] = y;
        } else if (lastSeedY >= 0) {
          const dy = y - lastSeedY;
          colDist2[p] = dy * dy;
          colNearY[p] = lastSeedY;
        } else {
          colDist2[p] = INF;
          colNearY[p] = -1;
        }
      }
      let nextSeedY = -1;
      for (let y = bh - 1; y >= 0; y--) {
        const p = y * bw + x;
        if (seedMask[p]) {
          nextSeedY = y;
        } else if (nextSeedY >= 0) {
          const dy = nextSeedY - y;
          const d2 = dy * dy;
          if (d2 < colDist2[p]) {
            colDist2[p] = d2;
            colNearY[p] = nextSeedY;
          }
        }
      }
    }

    // Pass 2: exact 1D parabola lower envelope along every row returning argmin column `q`
    const outRgba = new Uint8ClampedArray(total * 4);
    const v = new Int32Array(bw);
    const z = new Float64Array(bw + 1);

    for (let y = 0; y < bh; y++) {
      const row = y * bw;
      let k = -1;
      for (let q = 0; q < bw; q++) {
        const fq = colDist2[row + q];
        if (fq >= INF * 0.5) continue;
        if (k < 0) {
          k = 0;
          v[0] = q;
          z[0] = -INF;
          z[1] = INF;
          continue;
        }
        let s = 0;
        while (k >= 0) {
          const vk = v[k];
          const fvk = colDist2[row + vk];
          s = ((fq + q * q) - (fvk + vk * vk)) / (2 * (q - vk));
          if (s <= z[k]) {
            k--;
          } else {
            break;
          }
        }
        k++;
        v[k] = q;
        z[k] = s;
        z[k + 1] = INF;
      }

      if (k < 0) continue; // entire row had no reachable seeds
      let idx = 0;
      for (let x = 0; x < bw; x++) {
        while (z[idx + 1] < x) idx++;
        const sx = v[idx];
        const sy = colNearY[row + sx];
        if (sy < 0) continue;
        if (outDistSq) {
          const dx = x - sx;
          outDistSq[row + x] = dx * dx + colDist2[row + sx];
        }
        if (outNearestIdx) {
          outNearestIdx[row + x] = sy * bw + sx;
        }
        const si = (sy * bw + sx) * 4;
        const di = (row + x) * 4;
        outRgba[di] = srcRgba[si];
        outRgba[di + 1] = srcRgba[si + 1];
        outRgba[di + 2] = srcRgba[si + 2];
        outRgba[di + 3] = 255;
      }
    }

    return outRgba;
  }

  /**
   * Build a local per-pixel Nearest-Edge Extended RGBA canvas for a single sticker's ROI.
   *  - Uses UNCLAMPED ROI bounds so stickers sitting flush against the image border (x<0, y<0, x>W, y>H)
   *    still extend their exact true edge colors all the way across the bleed margin!
   *  - Erodes inward by 1-2px (or ~0.35mm on vector die-lines) AND applies an Anti-Zebra rim filter
   *    so 1px anti-alias fringes or isolated dark hairline specks NEVER project barcode/zebra stripes outward!
   */
  function buildPerPixelBleedPatchCanvas(rawCanvas, cutPolyMm, clipPolyMm, sizeMm, { isVectorDie = false } = {}) {
    function buildPerPixelBleedPatchCanvas(
      rawCanvas,
      cutPolyMm,
      clipPolyMm,
      sizeMm,
      { isVectorDie = false, maxReachMm = null } = {}
    ) {
      if (!rawCanvas || !cutPolyMm || !clipPolyMm || typeof document === 'undefined') return null;
      const w = rawCanvas.width;
      const h = rawCanvas.height;
      const pxPerMmX = w / Math.max(0.1, sizeMm.w);
      const pxPerMmY = h / Math.max(0.1, sizeMm.h);
      const pxPerMm = (pxPerMmX + pxPerMmY) * 0.5;

      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const [x, y] of clipPolyMm) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      for (const [x, y] of cutPolyMm) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return null;

      // UNCLAMPED local ROI so bleed extending beyond canvas edges (x<0, y<0, x>=w, y>=h) gets exact per-pixel color!
      const padPx = 4;
      const bx0 = Math.floor(minX * pxPerMmX) - padPx;
      const by0 = Math.floor(minY * pxPerMmY) - padPx;
      const bx1 = Math.ceil(maxX * pxPerMmX) + padPx;
      const by1 = Math.ceil(maxY * pxPerMmY) + padPx;
      const bw = bx1 - bx0 + 1;
      const bh = by1 - by0 + 1;
      if (bw < 4 || bh < 4 || bw * bh > 6_500_000) return null;

      const srcCtx = rawCanvas.getContext('2d', { willReadFrequently: true });
      if (!srcCtx) return null;

      // Copy intersecting sub-rectangle from rawCanvas into unclamped srcData (out-of-bounds pixels stay alpha=0)
      const ix0 = Math.max(0, bx0);
      const iy0 = Math.max(0, by0);
      const ix1 = Math.min(w - 1, bx1);
      const iy1 = Math.min(h - 1, by1);
      const iw = ix1 - ix0 + 1;
      const ih = iy1 - iy0 + 1;
      if (iw < 2 || ih < 2) return null;

      const total = bw * bh;
      const srcData = new Uint8ClampedArray(total * 4);
      const rawRect = srcCtx.getImageData(ix0, iy0, iw, ih).data;
      const offX = ix0 - bx0;
      const offY = iy0 - by0;
      for (let y = 0; y < ih; y++) {
        const srcStart = y * iw * 4;
        const dstStart = ((y + offY) * bw + offX) * 4;
        srcData.set(rawRect.subarray(srcStart, srcStart + iw * 4), dstStart);
      }

      const outerLocal = flattenPolyToLocalPx(cutPolyMm, bx0, by0, pxPerMmX, pxPerMmY);
      const holesLocal = Array.isArray(cutPolyMm.holesMm)
        ? cutPolyMm.holesMm.map((hp) => flattenPolyToLocalPx(hp, bx0, by0, pxPerMmX, pxPerMmY))
        : [];
      const insideMask = rasterizeContourMaskLocal(outerLocal, holesLocal, bw, bh);

      // Determine whether the source image inside rawCanvas uses alpha transparency
      let hasAlphaPixels = false;
      const rawTotal = iw * ih;
      const aStride = Math.max(1, Math.floor(rawTotal / 2000));
      for (let p = 0; p < rawTotal; p += aStride) {
        if (rawRect[p * 4 + 3] < 200) {
          hasAlphaPixels = true;
          break;
        }
      }

      // Build foreground seed mask strictly inside CUT (minus holes) AND inside actual image bounds & opaque artwork
      const fgMask = new Uint8Array(total);
      let fgCount = 0;
      for (let y = offY; y < offY + ih; y++) {
        const row = y * bw;
        for (let x = offX; x < offX + iw; x++) {
          const p = row + x;
          if (!insideMask[p]) continue;
          const a = srcData[p * 4 + 3];
          if (hasAlphaPixels && a < 225) continue;
          fgMask[p] = 1;
          fgCount++;
        }
      }
      if (fgCount < 9) return null;

      // Erode inward by 1-2px (or ~0.35mm on vector die-lines) so anti-alias halo / die stroke is excluded from seeds
      // Note: NEVER erode across the image border (x=offX, x=offX+iw-1, y=offY, y=offY+ih-1) when artwork sits flush at canvas edge!
      const erodePasses = isVectorDie
        ? Math.max(2, Math.min(5, Math.round(0.35 * pxPerMm)))
        : pxPerMm >= 9
          ? 2
          : 1;
      let curSeed = fgMask;
      for (let pass = 0; pass < erodePasses; pass++) {
        const next = new Uint8Array(total);
        let kept = 0;
        for (let y = offY; y < offY + ih; y++) {
          const row = y * bw;
          const atTopEdge = y === offY && iy0 === 0;
          const atBotEdge = y === offY + ih - 1 && iy1 === h - 1;
          for (let x = offX; x < offX + iw; x++) {
            const p = row + x;
            if (!curSeed[p]) continue;
            const atLeftEdge = x === offX && ix0 === 0;
            const atRightEdge = x === offX + iw - 1 && ix1 === w - 1;
            const okL = atLeftEdge || (x > 0 && curSeed[p - 1]);
            const okR = atRightEdge || (x + 1 < bw && curSeed[p + 1]);
            const okU = atTopEdge || (y > 0 && curSeed[p - bw]);
            const okD = atBotEdge || (y + 1 < bh && curSeed[p + bw]);
            if (okL && okR && okU && okD) {
              next[p] = 1;
              kept++;
            }
          }
        }
        if (kept < Math.max(9, fgCount * 0.08)) break;
        curSeed = next;
      }

      // Smart Outer-Rim Classification & Dark-Lineart / Cut-Hairline Penetration:
      //  1) Measure `whiteMoatRatio` in `outerRimBand`: if >= 58% of the outer rim inside CUT is clean white moat
      //     (e.g. white-bordered die-cut stickers wrapped by a 1-2px dark printed cut-guide hairline like the 7-sticker sheet),
      //     strip ALL outer dark hairline pixels that sit in front of white moat so bleed is 100% pure clean white (0 black-white zebra stripes!).
      //  2) Otherwise (full-bleed colored/dark characters like Penguins, Gawr Gura, Rilakkuma, Sock Cards):
      //     ONLY penetrate 1-4px dark ink lineart (`lum < 72 && sat <= 36`) when CHROMATIC colored fill (`nSat >= 34`, NEVER neutral white
      //     eyes/cheeks `nLum > 225 && nSat < 28`!) lies right behind it — eliminating black outline streaks on anime hoods while
      //     preventing white eye-patches from shooting white horns through dark heads (e.g. Black Penguin)!
      const probeRad = Math.max(3, Math.min(7, Math.round(0.55 * pxPerMm)));
      const outerRimBand = new Uint8Array(total);
      {
        let inner = curSeed;
        for (let s = 0; s < probeRad; s++) {
          const nxt = new Uint8Array(total);
          for (let y = offY + 1; y < offY + ih - 1; y++) {
            const row = y * bw;
            for (let x = offX + 1; x < offX + iw - 1; x++) {
              const p = row + x;
              if (inner[p] && inner[p - 1] && inner[p + 1] && inner[p - bw] && inner[p + bw]) nxt[p] = 1;
            }
          }
          inner = nxt;
        }
        for (let p = 0; p < total; p++) {
          if (curSeed[p] && !inner[p]) outerRimBand[p] = 1;
        }
      }

      let rimNonDarkTotal = 0;
      let rimPureWhiteCount = 0;
      for (let p = 0; p < total; p++) {
        if (!outerRimBand[p]) continue;
        const di = p * 4;
        const r = srcData[di], g = srcData[di + 1], b = srcData[di + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const sat = Math.max(r, g, b) - Math.min(r, g, b);
        if (lum >= 165 || sat >= 30) {
          rimNonDarkTotal++;
          if (lum >= 230 && sat <= 22) rimPureWhiteCount++;
        }
      }
      const isWhiteMoatSticker = rimNonDarkTotal >= 20 && rimPureWhiteCount / rimNonDarkTotal >= 0.58;

      const lineartFilteredSeed = new Uint8Array(curSeed);
      let lineartStripped = 0;
      let keptAfterLineart = 0;
      for (let y = offY; y < offY + ih; y++) {
        const row = y * bw;
        for (let x = offX; x < offX + iw; x++) {
          const p = row + x;
          if (!curSeed[p]) continue;
          if (!outerRimBand[p]) {
            keptAfterLineart++;
            continue;
          }
          const di = p * 4;
          const r = srcData[di], g = srcData[di + 1], b = srcData[di + 2];
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const sat = Math.max(r, g, b) - Math.min(r, g, b);

          if (isWhiteMoatSticker && lum < 185 && sat <= 36) {
            let whiteBehind = 0;
            const yMin = Math.max(offY, y - probeRad);
            const yMax = Math.min(offY + ih - 1, y + probeRad);
            const xMin = Math.max(offX, x - probeRad);
            const xMax = Math.min(offX + iw - 1, x + probeRad);
            for (let ny = yMin; ny <= yMax && whiteBehind < 3; ny += 2) {
              const nRow = ny * bw;
              for (let nx = xMin; nx <= xMax; nx += 2) {
                const np = nRow + nx;
                if (!curSeed[np]) continue;
                const ni = np * 4;
                const nr = srcData[ni], ng = srcData[ni + 1], nb = srcData[ni + 2];
                const nLum = 0.299 * nr + 0.587 * ng + 0.114 * nb;
                const nSat = Math.max(nr, ng, nb) - Math.min(nr, ng, nb);
                if (nLum >= 230 && nSat <= 22) {
                  whiteBehind++;
                  if (whiteBehind >= 3) break;
                }
              }
            }
            if (whiteBehind >= 3) {
              lineartFilteredSeed[p] = 0;
              lineartStripped++;
              continue;
            }
          } else if (!isWhiteMoatSticker && lum < 72 && sat <= 36) {
            let coloredBehind = 0;
            const yMin = Math.max(offY, y - probeRad);
            const yMax = Math.min(offY + ih - 1, y + probeRad);
            const xMin = Math.max(offX, x - probeRad);
            const xMax = Math.min(offX + iw - 1, x + probeRad);
            for (let ny = yMin; ny <= yMax && coloredBehind < 3; ny += 2) {
              const nRow = ny * bw;
              for (let nx = xMin; nx <= xMax; nx += 2) {
                const np = nRow + nx;
                if (!curSeed[np]) continue;
                const ni = np * 4;
                const nr = srcData[ni], ng = srcData[ni + 1], nb = srcData[ni + 2];
                const nLum = 0.299 * nr + 0.587 * ng + 0.114 * nb;
                const nSat = Math.max(nr, ng, nb) - Math.min(nr, ng, nb);
                if (nSat >= 34 && !(nLum > 232 && nSat < 26)) {
                  coloredBehind++;
                  if (coloredBehind >= 3) break;
                }
              }
            }
            if (coloredBehind >= 3) {
              lineartFilteredSeed[p] = 0;
              lineartStripped++;
              continue;
            }
          }
          keptAfterLineart++;
        }
      }
      if (lineartStripped > 0 && keptAfterLineart >= Math.max(12, fgCount * 0.08)) {
        curSeed = lineartFilteredSeed;
      }

      // Anti-Zebra Seed Rim Denoiser:
      // Clean 1px isolated dark/mixed rim outliers on the outer boundary of `curSeed` using a 3x3 interior-seed median
      // (only on pixels that sit on the exposed rim of curSeed — preserves crisp real multi-color edges > 2px wide
      // while preventing 1px leftover dark/anti-alias specks from projecting long barcode stripes into bleed!)
      const denoisedSrc = new Uint8ClampedArray(srcData);
      const rBuf = new Uint8Array(9);
      const gBuf = new Uint8Array(9);
      const bBuf = new Uint8Array(9);
      for (let y = offY + 1; y < offY + ih - 1; y++) {
        const row = y * bw;
        for (let x = offX + 1; x < offX + iw - 1; x++) {
          const p = row + x;
          if (!curSeed[p]) continue;
          if (curSeed[p - 1] && curSeed[p + 1] && curSeed[p - bw] && curSeed[p + bw]) continue;
          let cnt = 0;
          for (let dy = -1; dy <= 1; dy++) {
            const nr = (y + dy) * bw;
            for (let dx = -1; dx <= 1; dx++) {
              const np = nr + x + dx;
              if (!curSeed[np]) continue;
              const ni = np * 4;
              rBuf[cnt] = srcData[ni];
              gBuf[cnt] = srcData[ni + 1];
              bBuf[cnt] = srcData[ni + 2];
              cnt++;
            }
          }
          if (cnt >= 3) {
            for (let a = 1; a < cnt; a++) {
              const kr = rBuf[a], kg = gBuf[a], kb = bBuf[a];
              let b = a - 1;
              while (b >= 0 && rBuf[b] > kr) { rBuf[b + 1] = rBuf[b]; b--; }
              rBuf[b + 1] = kr;
              b = a - 1;
              while (b >= 0 && gBuf[b] > kg) { gBuf[b + 1] = gBuf[b]; b--; }
              gBuf[b + 1] = kg;
              b = a - 1;
              while (b >= 0 && bBuf[b] > kb) { bBuf[b + 1] = bBuf[b]; b--; }
              bBuf[b + 1] = kb;
            }
            const mid = cnt >> 1;
            const di = p * 4;
            denoisedSrc[di] = rBuf[mid];
            denoisedSrc[di + 1] = gBuf[mid];
            denoisedSrc[di + 2] = bBuf[mid];
          }
        }
      }

      const distSq = new Float32Array(total);
      let extendedRgba = computeNearestSeedBleedRgba(denoisedSrc, curSeed, bw, bh, distSq);
      const nearestIdx = new Int32Array(total);
      nearestIdx.fill(-1);
      let extendedRgba = computeNearestSeedBleedRgba(denoisedSrc, curSeed, bw, bh, distSq, nearestIdx);

      // Harmonic Distance-Proportional Bleed Diffusion (Laplace Relaxation ∇²C = 0 in the outward bleed collar):
      //  - Locks 100% of interior artwork (`insideMask[p]`) AND the 1.25px contact rim right under Cut Line (`d <= 1.25`)
      //    as exact Dirichlet boundary conditions so there is ZERO seam or color shift at the cut edge.
      //  - Smoothly relaxes high-frequency radial barcode spokes / striped patterns (e.g. Rilakkuma zebra waves,
      //    Santa Envelope stripes, textured illustrations) proportionally to outward distance `d` from Cut Line,
      //    while keeping uniform colored edges (navy/maroon sock cards, anime hoods, solid black characters) 100% pure!
      // 2D Smooth-SDF Coherent Normal-Reflection Bleed (Illustrator / Photoshop Prepress Grade):
      //  1) On uniform solid-color rim segments (e.g. Penguin wings/hats, Sock Card navy/maroon edges, flat geometric sides
      //     where local boundary palette variance <= 30), keeps the exact crisp solid rim color `(br, bg, bb)` with ZERO
      //     inward marching — guaranteeing 0% hair scratches and 0% leakage from interior text/eyes/bellies!
      //  2) On multi-color / patterned rim segments (e.g. Rilakkuma wavy zebra stripes, Envelope diagonal airmail stripes,
      //     Pastel Blob curves), reflects across a C1-smooth Signed Distance Field normal `p_mirror = p + 2 * d * grad(-d)`
      //     with bilinear RGB sampling + local rim-palette coherency guard — producing crisp, scratch-free 2D pattern continuation!
      //  3) When `maxReachMm` is set (inward hole bleed collar), keeps pixels deeper than `maxReachMm` at `alpha = 0`
      //     so interior die-cut holes remain genuinely OPEN transparent holes!
      {
        const bleedIdxList = [];
        const blendWeight = new Float32Array(total);
        const distField = new Float32Array(total);
        for (let p = 0; p < total; p++) {
          distField[p] = curSeed[p] ? 0 : Math.sqrt(distSq[p]);
        }
        // Smooth the scalar distance field slightly (3x3 Gaussian) so central-difference normals `grad(d)` have ZERO integer staircase jitter!
        const smoothDist = new Float32Array(total);
        for (let y = 0; y < bh; y++) {
          const y0 = Math.max(0, y - 1) * bw;
          const y1 = y * bw;
          const y2 = Math.min(bh - 1, y + 1) * bw;
          for (let x = 0; x < bw; x++) {
            const x0 = Math.max(0, x - 1);
            const x2 = Math.min(bw - 1, x + 1);
            smoothDist[y1 + x] =
              (distField[y0 + x0] + 2 * distField[y0 + x] + distField[y0 + x2] +
                2 * distField[y1 + x0] + 4 * distField[y1 + x] + 2 * distField[y1 + x2] +
                distField[y2 + x0] + 2 * distField[y2 + x] + distField[y2 + x2]) *
              0.0625;
          }
        }

        // Mark boundary-rim pixels of `curSeed` and measure local 9x9 boundary-rim color contrast
        // so solid-color edges (Penguin wings, Sock Card borders) never march inward toward white bellies/text!
        const isRimSeed = new Uint8Array(total);
        for (let y = 1; y < bh - 1; y++) {
          const row = y * bw;
          for (let x = 1; x < bw - 1; x++) {
            const p = row + x;
            if (insideMask[p] || curSeed[p]) continue;
            const d = Math.sqrt(distSq[p]);
            if (d <= 1.25) continue;
            bleedIdxList.push(p);
            blendWeight[p] = Math.min(0.92, (d - 1.25) / 3.8);
            if (!curSeed[p]) continue;
            if (!curSeed[p - 1] || !curSeed[p + 1] || !curSeed[p - bw] || !curSeed[p + bw]) {
              isRimSeed[p] = 1;
            }
          }
        }

        if (bleedIdxList.length > 0) {
          const fR = new Float32Array(total);
          const fG = new Float32Array(total);
          const fB = new Float32Array(total);
          for (let p = 0; p < total; p++) {
            const i4 = p * 4;
            fR[p] = extendedRgba[i4];
            fG[p] = extendedRgba[i4 + 1];
            fB[p] = extendedRgba[i4 + 2];
            const maxMirrorPx = Math.max(4, Math.round(pxPerMm * 2.0));
            const maxAlphaPx =
              Number.isFinite(Number(maxReachMm)) && Number(maxReachMm) > 0
                ? Number(maxReachMm) * pxPerMm
                : Infinity;

            const sampleBilinearSeedRgb = (fx, fy, fallbackR, fallbackG, fallbackB) => {
              const x0 = Math.floor(fx);
              const y0 = Math.floor(fy);
              if (x0 < 0 || y0 < 0 || x0 + 1 >= bw || y0 + 1 >= bh) {
                return [fallbackR, fallbackG, fallbackB];
              }
              const p00 = y0 * bw + x0;
              const p10 = p00 + 1;
              const p01 = p00 + bw;
              const p11 = p01 + 1;
              if (!curSeed[p00] || !curSeed[p10] || !curSeed[p01] || !curSeed[p11]) {
                const rx = Math.min(bw - 1, Math.max(0, Math.round(fx)));
                const ry = Math.min(bh - 1, Math.max(0, Math.round(fy)));
                const rp = ry * bw + rx;
                if (!curSeed[rp]) return [fallbackR, fallbackG, fallbackB];
                const i4 = rp * 4;
                return [denoisedSrc[i4], denoisedSrc[i4 + 1], denoisedSrc[i4 + 2]];
              }
              const tx = fx - x0;
              const ty = fy - y0;
              const w00 = (1 - tx) * (1 - ty);
              const w10 = tx * (1 - ty);
              const w01 = (1 - tx) * ty;
              const w11 = tx * ty;
              const i00 = p00 * 4, i10 = p10 * 4, i01 = p01 * 4, i11 = p11 * 4;
              return [
                Math.round(denoisedSrc[i00] * w00 + denoisedSrc[i10] * w10 + denoisedSrc[i01] * w01 + denoisedSrc[i11] * w11),
                Math.round(denoisedSrc[i00 + 1] * w00 + denoisedSrc[i10 + 1] * w10 + denoisedSrc[i01 + 1] * w01 + denoisedSrc[i11 + 1] * w11),
                Math.round(denoisedSrc[i00 + 2] * w00 + denoisedSrc[i10 + 2] * w10 + denoisedSrc[i01 + 2] * w01 + denoisedSrc[i11 + 2] * w11),
              ];
            };

            const relaxPasses = Math.max(12, Math.min(28, Math.round(pxPerMm * 1.9)));
            const nBleed = bleedIdxList.length;
            for (let pass = 0; pass < relaxPasses; pass++) {
              for (let k = 0; k < nBleed; k++) {
                const p = bleedIdxList[k];
                const w = blendWeight[p];
                const pUp = p - bw;
                const pDn = p + bw;
                const avgR =
                  (2 * (fR[p - 1] + fR[p + 1] + fR[pUp] + fR[pDn]) +
                    (fR[pUp - 1] + fR[pUp + 1] + fR[pDn - 1] + fR[pDn + 1])) *
                  (1 / 12);
                const avgG =
                  (2 * (fG[p - 1] + fG[p + 1] + fG[pUp] + fG[pDn]) +
                    (fG[pUp - 1] + fG[pUp + 1] + fG[pDn - 1] + fG[pDn + 1])) *
                  (1 / 12);
                const avgB =
                  (2 * (fB[p - 1] + fB[p + 1] + fB[pUp] + fB[pDn]) +
                    (fB[pUp - 1] + fB[pUp + 1] + fB[pDn - 1] + fB[pDn + 1])) *
                  (1 / 12);
                fR[p] += (avgR - fR[p]) * w;
                fG[p] += (avgG - fG[p]) * w;
                fB[p] += (avgB - fB[p]) * w;
                for (let y = 0; y < bh; y++) {
                  const row = y * bw;
                  for (let x = 0; x < bw; x++) {
                    const p = row + x;
                    if (insideMask[p] || curSeed[p]) continue;
                    const d = distField[p];
                    const dst4 = p * 4;

                    if (d > maxAlphaPx + 1.0) {
                      extendedRgba[dst4 + 3] = 0;
                      continue;
                    }

                    const sp = nearestIdx[p];
                    if (sp >= 0 && d >= 1.2) {
                      const sx = sp % bw;
                      const sy = (sp - sx) / bw;
                      const s4 = sp * 4;
                      const br = denoisedSrc[s4];
                      const bg = denoisedSrc[s4 + 1];
                      const bb = denoisedSrc[s4 + 2];

                      // Check local boundary-rim palette contrast in a ±6px window around `(sx, sy)`:
                      // If the rim around `(sx, sy)` is a uniform solid color (`rimContrastSq <= 30^2`), keep crisp `(br, bg, bb)`!
                      let rimContrastSq = 0;
                      let minRimR = br, maxRimR = br, minRimG = bg, maxRimG = bg, minRimB = bb, maxRimB = bb;
                      const ry0 = Math.max(1, sy - 6), ry1 = Math.min(bh - 2, sy + 6);
                      const rx0 = Math.max(1, sx - 6), rx1 = Math.min(bw - 2, sx + 6);
                      for (let ny = ry0; ny <= ry1; ny += 2) {
                        const nRow = ny * bw;
                        for (let nx = rx0; nx <= rx1; nx += 2) {
                          const np = nRow + nx;
                          if (!isRimSeed[np]) continue;
                          const n4 = np * 4;
                          const nr = denoisedSrc[n4], ng = denoisedSrc[n4 + 1], nb = denoisedSrc[n4 + 2];
                          if (nr < minRimR) minRimR = nr;
                          if (nr > maxRimR) maxRimR = nr;
                          if (ng < minRimG) minRimG = ng;
                          if (ng > maxRimG) maxRimG = ng;
                          if (nb < minRimB) minRimB = nb;
                          if (nb > maxRimB) maxRimB = nb;
                          const diffSq = (nr - br) * (nr - br) + (ng - bg) * (ng - bg) + (nb - bb) * (nb - bb);
                          if (diffSq > rimContrastSq) rimContrastSq = diffSq;
                        }
                      }

                      if (rimContrastSq > 30 * 30) {
                        // Smooth inward normal from smoothed distance field (falls back to (sx-x, sy-y) right at image edge)
                        const xm = Math.max(0, x - 2), xp = Math.min(bw - 1, x + 2);
                        const ym = Math.max(0, y - 2), yp = Math.min(bh - 1, y + 2);
                        let gx = -(smoothDist[row + xp] - smoothDist[row + xm]);
                        let gy = -(smoothDist[yp * bw + x] - smoothDist[ym * bw + x]);
                        const gLen = Math.hypot(gx, gy);
                        let ux, uy;
                        if (gLen > 1e-3) {
                          ux = gx / gLen;
                          uy = gy / gLen;
                        } else {
                          ux = (sx - x) / d;
                          uy = (sy - y) / d;
                        }

                        // March smoothly inward from the smooth boundary projection `p_proj = (x + ux * d, y + uy * d)`
                        const bProjX = x + ux * d;
                        const bProjY = y + uy * d;
                        let pr = br, pg = bg, pb = bb;
                        const maxT = Math.min(maxMirrorPx, d);
                        const padPalette = 28;
                        for (let t = 1; t <= maxT; t += 1) {
                          const fx = bProjX + ux * t;
                          const fy = bProjY + uy * t;
                          const ix = Math.round(fx), iy = Math.round(fy);
                          if (ix < 0 || iy < 0 || ix >= bw || iy >= bh || !curSeed[iy * bw + ix]) break;
                          const [qr, qg, qb] = sampleBilinearSeedRgb(fx, fy, pr, pg, pb);
                          const dStepSq = (qr - pr) * (qr - pr) + (qg - pg) * (qg - pg) + (qb - pb) * (qb - pb);
                          // Step & Palette Coherency Guard: stop immediately before sharp interior strokes/kanji/notches
                          // (`dStep > 72`) AND keep reflected pixel within the local rim palette (±24 tolerance)!
                          if (
                            dStepSq > 72 * 72 ||
                            qr < minRimR - 24 || qr > maxRimR + 24 ||
                            qg < minRimG - 24 || qg > maxRimG + 24 ||
                            qb < minRimB - 24 || qb > maxRimB + 24
                          ) {
                            break;
                          }
                          pr = qr;
                          pg = qg;
                          pb = qb;
                        }
                        extendedRgba[dst4] = pr;
                        extendedRgba[dst4 + 1] = pg;
                        extendedRgba[dst4 + 2] = pb;
                      } else {
                        extendedRgba[dst4] = br;
                        extendedRgba[dst4 + 1] = bg;
                        extendedRgba[dst4 + 2] = bb;
                      }
                    }

                    if (d > maxAlphaPx) {
                      extendedRgba[dst4 + 3] = Math.round(255 * Math.max(0, 1 - (d - maxAlphaPx)));
                    }
                  }
                }

                for (let k = 0; k < nBleed; k++) {
                  const p = bleedIdxList[k];
                  const i4 = p * 4;
                  extendedRgba[i4] = Math.round(fR[p]);
                  extendedRgba[i4 + 1] = Math.round(fG[p]);
                  extendedRgba[i4 + 2] = Math.round(fB[p]);
                  // 1-Pass Edge-Preserving Bilateral Anti-Alias (blends micro-pixel steps within ΔRGB <= 34;
                  // NEVER blurs across distinct color boundaries like Red/Green hat, Yellow/Black feet, or Geometric blocks!)
                  const snap = new Uint8ClampedArray(extendedRgba);
                  for (let y = 1; y < bh - 1; y++) {
                    const row = y * bw;
                    for (let x = 1; x < bw - 1; x++) {
                      const p = row + x;
                      if (insideMask[p] || curSeed[p]) continue;
                      const c4 = p * 4;
                      if (snap[c4 + 3] === 0) continue;
                      const cr = snap[c4], cg = snap[c4 + 1], cb = snap[c4 + 2];
                      let sr = cr * 3, sg = cg * 3, sb = cb * 3, wSum = 3;
                      for (let dy = -1; dy <= 1; dy++) {
                        const nr = (y + dy) * bw;
                        for (let dx = -1; dx <= 1; dx++) {
                          if (dx === 0 && dy === 0) continue;
                          const np = nr + x + dx;
                          const n4 = np * 4;
                          if (snap[n4 + 3] < 200) continue;
                          const dr = snap[n4] - cr, dg = snap[n4 + 1] - cg, db = snap[n4 + 2] - cb;
                          if (dr * dr + dg * dg + db * db <= 34 * 34) {
                            sr += snap[n4];
                            sg += snap[n4 + 1];
                            sb += snap[n4 + 2];
                            wSum += 1;
                          }
                        }
                      }
                      extendedRgba[c4] = Math.round(sr / wSum);
                      extendedRgba[c4 + 1] = Math.round(sg / wSum);
                      extendedRgba[c4 + 2] = Math.round(sb / wSum);
                    }
                  }
                }
                const patchCanvas = document.createElement('canvas');
                patchCanvas.width = bw;
                patchCanvas.height = bh;
                const pCtx = patchCanvas.getContext('2d');
                if (!pCtx || typeof pCtx.createImageData !== 'function' || typeof pCtx.putImageData !== 'function') {
                  return null;
                }
                const pImg = pCtx.createImageData(bw, bh);
                pImg.data.set(extendedRgba);
                pCtx.putImageData(pImg, 0, 0);

                return {
                  canvas: patchCanvas,
                  xMm: bx0 / pxPerMmX,
                  yMm: by0 / pxPerMmY,
                  wMm: bw / pxPerMmX,
                  hMm: bh / pxPerMmY,
                };
              }

              /**
               * Paint a sticker's bleed contour zone cleanly:
               * - Solid / White-Border stickers: single crisp solid fill
               * - Multi-color / Mixed-edge stickers: Per-pixel Exact 2D Nearest-Edge EDT bleed extend clipped strictly to bPoly
               *   (falls back to smoothed radial perimeter bands only when ROI exceeds 6.5M pixels or DOM canvas unavailable)
               */
              function paintStickerBleedZone(ctx, rawCanvas, cutPolyMm, bPoly, sizeMm, padMm, scaleX, scaleY, { mode, solidColorHex, safetyStrokePx = 0 }) {
                if (!bPoly || bPoly.invalid || bPoly.length < 3) return;

                if (mode === 'solid' || !cutPolyMm || cutPolyMm.length < 3) {
                  ctx.fillStyle = solidColorHex;
                  if (traceContourPathOnCtx(ctx, bPoly, padMm, scaleX, scaleY)) {
                    ctx.fill();
                    if (safetyStrokePx > 0) {
                      ctx.strokeStyle = solidColorHex;
                      ctx.lineWidth = safetyStrokePx;
                      ctx.stroke();
                    }
                  }
                  return;
                }

                const analysis = analyzeStickerRimColors(rawCanvas, cutPolyMm, sizeMm.w, sizeMm.h, solidColorHex);
                const baseColor = analysis.medianColor || solidColorHex;

                if (analysis.isWhiteBorder || !analysis.ringColors || analysis.ringColors.length < 4) {
                  ctx.fillStyle = baseColor;
                  if (traceContourPathOnCtx(ctx, bPoly, padMm, scaleX, scaleY)) {
                    ctx.fill();
                    if (safetyStrokePx > 0) {
                      ctx.strokeStyle = baseColor;
                      ctx.lineWidth = safetyStrokePx;
                      ctx.stroke();
                    }
                  }
                  return;
                }

                // Tier 1: Exact Per-Pixel Nearest-Edge Voronoi Bleed Extend (crisp 1px transitions on multi-color edges!)
                const isVectorDie = cutPolyMm?.provenance === 'VECTOR_ORIGINAL' || cutPolyMm?.provenance === 'VECTOR_TRANSFORMED';
                const patch = buildPerPixelBleedPatchCanvas(rawCanvas, cutPolyMm, bPoly, sizeMm, { isVectorDie });
                if (patch) {
                  ctx.save();
                  if (traceContourPathOnCtx(ctx, bPoly, padMm, scaleX, scaleY)) {
                    ctx.fillStyle = baseColor;
                    ctx.fill();
                    if (safetyStrokePx > 0) {
                      ctx.strokeStyle = baseColor;
                      ctx.lineWidth = safetyStrokePx;
                      ctx.stroke();
                    }
                    ctx.clip();
                    ctx.drawImage(
                      patch.canvas,
                      (padMm + patch.xMm) * scaleX,
                      (padMm + patch.yMm) * scaleY,
                      patch.wMm * scaleX,
                      patch.hMm * scaleY
                    );
                  }
                  ctx.restore();
                  return;
                }

                // Tier 2 fallback: base fill + smoothed radial strips clipped strictly to bPoly
                ctx.save();
                if (traceContourPathOnCtx(ctx, bPoly, padMm, scaleX, scaleY)) {
                  ctx.fillStyle = baseColor;
                  ctx.fill();
                  if (safetyStrokePx > 0) {
                    ctx.strokeStyle = baseColor;
                    ctx.lineWidth = safetyStrokePx;
                    ctx.stroke();
                  }
                  ctx.clip();

                  const P = analysis.ringPoints;
                  const cols = analysis.ringColors;
                  const { nx, ny } = analysis.normals;
                  const m = P.length;

                  let cMinX = Infinity, cMaxX = -Infinity, cMinY = Infinity, cMaxY = -Infinity;
                  for (const [x, y] of cutPolyMm) {
                    if (x < cMinX) cMinX = x; if (x > cMaxX) cMaxX = x;
                    if (y < cMinY) cMinY = y; if (y > cMaxY) cMaxY = y;
                  }
                  let bMinX = Infinity, bMaxX = -Infinity, bMinY = Infinity, bMaxY = -Infinity;
                  for (const [x, y] of bPoly) {
                    if (x < bMinX) bMinX = x; if (x > bMaxX) bMaxX = x;
                    if (y < bMinY) bMinY = y; if (y > bMaxY) bMaxY = y;
                  }
                  const reachMm = Math.max(3.5, Math.max(cMinX - bMinX, bMaxX - cMaxX, cMinY - bMinY, bMaxY - cMaxY) * 1.6 + 1.5);

                  for (let i = 0; i < m; i++) {
                    const col = cols[i];
                    if (!col) continue;
                    const j = (i + 1) % m;
                    const p0x = P[i][0] + nx[i] * 0.20;
                    const p0y = P[i][1] + ny[i] * 0.20;
                    const p1x = P[j][0] + nx[j] * 0.20;
                    const p1y = P[j][1] + ny[j] * 0.20;
                    const o0x = P[i][0] - nx[i] * reachMm;
                    const o0y = P[i][1] - ny[i] * reachMm;
                    const o1x = P[j][0] - nx[j] * reachMm;
                    const o1y = P[j][1] - ny[j] * reachMm;

                    ctx.fillStyle = col;
                    ctx.strokeStyle = col;
                    ctx.lineWidth = Math.max(1.2, 0.24 * scaleX);
                    ctx.beginPath();
                    ctx.moveTo((padMm + p0x) * scaleX, (padMm + p0y) * scaleY);
                    ctx.lineTo((padMm + p1x) * scaleX, (padMm + p1y) * scaleY);
                    ctx.lineTo((padMm + o1x) * scaleX, (padMm + o1y) * scaleY);
                    ctx.lineTo((padMm + o0x) * scaleX, (padMm + o0y) * scaleY);
                    ctx.closePath();
                    ctx.fill();
                    ctx.stroke();
                  }
                }
                ctx.restore();
              }

              /**
               * Paint inward bleed inside interior die-cut holes (`cutPolyMm.holesMm`):
               * Uses exact Per-Pixel Nearest-Edge Voronoi extension (Tier 1) from the surrounding sticker body
               * inward into every punched hole, clipped strictly to the hole ring (with radial fallback).
               */
              function paintStickerHoleInwardBleed(ctx, rawCanvas, cutPolyMm, sizeMm, padMm, scaleX, scaleY, { mode, solidColorHex, bleedDepthMm = 1.5 }) {
                const holes = cutPolyMm?.holesMm;
                if (!Array.isArray(holes) || holes.length === 0 || !rawCanvas) return;
                const w = rawCanvas.width;
                const h = rawCanvas.height;
                if (w < 4 || h < 4) return;
                const pxPerMmX = w / Math.max(1, sizeMm.w);
                const pxPerMmY = h / Math.max(1, sizeMm.h);
                const srcCtx = rawCanvas.getContext('2d', { willReadFrequently: true });
                if (!srcCtx) return;

                // Tier 1: Exact Per-Pixel Nearest-Edge Voronoi extension into all interior holes (mode !== 'solid')
                const isVectorDie = cutPolyMm?.provenance === 'VECTOR_ORIGINAL' || cutPolyMm?.provenance === 'VECTOR_TRANSFORMED';
                const effHoleBleedMm = Math.max(0.8, Number(bleedDepthMm) || 1.5);
                const holePatch =
                  mode !== 'solid'
                    ? buildPerPixelBleedPatchCanvas(rawCanvas, cutPolyMm, cutPolyMm, sizeMm, { isVectorDie })
                      ? buildPerPixelBleedPatchCanvas(rawCanvas, cutPolyMm, cutPolyMm, sizeMm, {
                        isVectorDie,
                        maxReachMm: effHoleBleedMm,
                      })
                      : null;

                for (const holePoly of holes) {
                  if (!holePoly || holePoly.length < 3) continue;
                  // 1. Punch out any bottom-layer `bPoly` solid/bleed fill inside `holePoly` so the interior hole starts 100% open transparent!
                  ctx.save();
                  if (traceContourPathOnCtx(ctx, holePoly, padMm, scaleX, scaleY)) {
                    ctx.globalCompositeOperation = 'destination-out';
                    ctx.fillStyle = '#000000';
                    ctx.fill();
                  }
                  ctx.restore();

                  // 2. Paint ONLY the `bleedDepthMm` (1.5mm) inward bleed collar around the hole rim, keeping the hole center 100% transparent!
                  ctx.save();
                  if (traceContourPathOnCtx(ctx, holePoly, padMm, scaleX, scaleY)) {
                    ctx.clip();
                    if (mode === 'solid') {
                      ctx.strokeStyle = solidColorHex;
                      ctx.lineWidth = Math.max(2, bleedDepthMm * 2 * scaleX);
                      traceContourPathOnCtx(ctx, holePoly, padMm, scaleX, scaleY);
                      ctx.stroke();
                      ctx.restore();
                      continue;
                    }

                    if (holePatch) {
                      // Paint crisp per-pixel inward bleed along an inner band of depth `bleedDepthMm` inside the hole
                      // (leaving the center of very large holes clean white/transparent if desired, or filled up to bleedDepthMm)
                      ctx.drawImage(
                        holePatch.canvas,
                        (padMm + holePatch.xMm) * scaleX,
                        (padMm + holePatch.yMm) * scaleY,
                        holePatch.wMm * scaleX,
                        holePatch.hMm * scaleY
                      );
                      ctx.restore();
                      continue;
                    }

                    const P = resampleClosedPolyMm(holePoly, Math.min(140, Math.max(48, holePoly.length)));
                    const { nx: inHoleNx, ny: inHoleNy } = computeInwardNormalsMm(P);
                    const m = P.length;
                    const reachInMm = Math.max(1.2, Number(bleedDepthMm) || 1.5);
                    const probeOutDepths = [0.42, 0.75, 1.15];

                    let hMinX = Infinity, hMinY = Infinity, hMaxX = -Infinity, hMaxY = -Infinity;
                    for (const [hx, hy] of P) {
                      if (hx < hMinX) hMinX = hx;
                      if (hy < hMinY) hMinY = hy;
                      if (hx > hMaxX) hMaxX = hx;
                      if (hy > hMaxY) hMaxY = hy;
                    }
                    const bx0 = Math.max(0, Math.floor((hMinX - 2.5) * pxPerMmX));
                    const by0 = Math.max(0, Math.floor((hMinY - 2.5) * pxPerMmY));
                    const bx1 = Math.min(w - 1, Math.ceil((hMaxX + 2.5) * pxPerMmX));
                    const by1 = Math.min(h - 1, Math.ceil((hMaxY + 2.5) * pxPerMmY));
                    const bw = bx1 - bx0 + 1;
                    const bh = by1 - by0 + 1;
                    if (bw > 0 && bh > 0) {
                      const data = srcCtx.getImageData(bx0, by0, bw, bh).data;
                      const holeCols = new Array(m).fill(solidColorHex);
                      for (let i = 0; i < m; i++) {
                        const [px, py] = P[i];
                        // Reverse normal (-inHoleNx, -inHoleNy) points OUT of the hole = INTO the printed sticker body!
                        const matNx = -inHoleNx[i];
                        const matNy = -inHoleNy[i];
                        for (const dMm of probeOutDepths) {
                          const sx = Math.round((px + matNx * dMm) * pxPerMmX) - bx0;
                          const sy = Math.round((py + matNy * dMm) * pxPerMmY) - by0;
                          if (sx < 0 || sy < 0 || sx >= bw || sy >= bh) continue;
                          const idx = (sy * bw + sx) * 4;
                          if (data[idx + 3] >= 180) {
                            holeCols[i] = `rgb(${data[idx]}, ${data[idx + 1]}, ${data[idx + 2]})`;
                            break;
                          }
                        }
                      }
                      for (let i = 0; i < m; i++) {
                        const j = (i + 1) % m;
                        const col = holeCols[i];
                        const p0x = P[i][0] - inHoleNx[i] * 0.15;
                        const p0y = P[i][1] - inHoleNy[i] * 0.15;
                        const p1x = P[j][0] - inHoleNx[j] * 0.15;
                        const p1y = P[j][1] - inHoleNy[j] * 0.15;
                        const i0x = P[i][0] + inHoleNx[i] * reachInMm;
                        const i0y = P[i][1] + inHoleNy[i] * reachInMm;
                        const i1x = P[j][0] + inHoleNx[j] * reachInMm;
                        const i1y = P[j][1] + inHoleNy[j] * reachInMm;
                        ctx.fillStyle = col;
                        ctx.strokeStyle = col;
                        ctx.lineWidth = Math.max(1.1, 0.22 * scaleX);
                        ctx.beginPath();
                        ctx.moveTo((padMm + p0x) * scaleX, (padMm + p0y) * scaleY);
                        ctx.lineTo((padMm + p1x) * scaleX, (padMm + p1y) * scaleY);
                        ctx.lineTo((padMm + i1x) * scaleX, (padMm + i1y) * scaleY);
                        ctx.lineTo((padMm + i0x) * scaleX, (padMm + i0y) * scaleY);
                        ctx.closePath();
                        ctx.fill();
                        ctx.stroke();
                      }
                    }
                  }
                  ctx.restore();
                }
              }

              function traceCutMinusHolesOnCtx(ctx, cutPoly, padMm, scaleX, scaleY) {
                if (!traceContourPathOnCtx(ctx, cutPoly, padMm, scaleX, scaleY)) return false;
                const holes = cutPoly?.holesMm;
                if (Array.isArray(holes) && holes.length > 0) {
                  for (const hPoly of holes) {
                    if (!hPoly || hPoly.length < 3) continue;
                    if (hPoly.beziersMm && hPoly.beziersMm.length >= 2) {
                      for (const cmd of hPoly.beziersMm) {
                        if (cmd.type === 'M' && cmd.to) ctx.moveTo((padMm + cmd.to[0]) * scaleX, (padMm + cmd.to[1]) * scaleY);
                        else if (cmd.type === 'L' && cmd.to) ctx.lineTo((padMm + cmd.to[0]) * scaleX, (padMm + cmd.to[1]) * scaleY);
                        else if (cmd.type === 'C' && cmd.c1 && cmd.c2 && cmd.to) {
                          ctx.bezierCurveTo(
                            (padMm + cmd.c1[0]) * scaleX,
                            (padMm + cmd.c1[1]) * scaleY,
                            (padMm + cmd.c2[0]) * scaleX,
                            (padMm + cmd.c2[1]) * scaleY,
                            (padMm + cmd.to[0]) * scaleX,
                            (padMm + cmd.to[1]) * scaleY
                          );
                        }
                      }
                    } else {
                      hPoly.forEach(([px, py], idx) => {
                        const vx = (padMm + px) * scaleX;
                        const vy = (padMm + py) * scaleY;
                        if (idx === 0) ctx.moveTo(vx, vy);
                        else ctx.lineTo(vx, vy);
                      });
                    }
                    ctx.closePath();
                  }
                  return 'evenodd';
                }
                return 'nonzero';
              }

              /**
               * Restore 100% authentic original artwork (including interior white background inside logos/text/hair gaps!)
               * strictly inside every CUT contour (excluding punched `holesMm` so inward hole bleed stays intact!).
               */
              function compositeOriginalInsideCutContours(ctx, rawCanvas, contoursMm, padMm, scaleX, scaleY, x0, y0, w0, h0) {
                if (!rawCanvas || !Array.isArray(contoursMm) || contoursMm.length === 0) return;
                for (let i = 0; i < contoursMm.length; i++) {
                  const cutPoly = contoursMm[i];
                  if (!cutPoly || cutPoly.invalid || cutPoly.length < 3) continue;
                  ctx.save();
                  const rule = traceCutMinusHolesOnCtx(ctx, cutPoly, padMm, scaleX, scaleY);
                  if (rule) {
                    ctx.clip(rule);
                    ctx.drawImage(rawCanvas, x0, y0, w0, h0);
                  }
                  ctx.restore();
                }
              }

              /**
               * Sample the dominant non-white artwork background color of a single sticker as `#rrggbb` hex.
               * Skips transparent pixels, white paper borders, and thin black outlines (falling back to dark charcoal
               * only when the sticker itself is predominantly black, e.g. Black Penguin).
               */
              export function sampleStickerDominantArtColor(sourceCanvas, cutPolyMm, totalWmm, totalHmm, fallbackHex = '#ffffff') {
                if (!sourceCanvas || !Array.isArray(cutPolyMm) || cutPolyMm.length < 3 || !(totalWmm > 0) || !(totalHmm > 0)) {
                  return fallbackHex;
                }
                const w = sourceCanvas.width;
                const h = sourceCanvas.height;
                const pxPerMmX = w / totalWmm;
                const pxPerMmY = h / totalHmm;

                let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                for (const [x, y] of cutPolyMm) {
                  if (x < minX) minX = x;
                  if (y < minY) minY = y;
                  if (x > maxX) maxX = x;
                  if (y > maxY) maxY = y;
                }
                const bx0 = Math.max(0, Math.floor(minX * pxPerMmX));
                const by0 = Math.max(0, Math.floor(minY * pxPerMmY));
                const bx1 = Math.min(w - 1, Math.ceil(maxX * pxPerMmX));
                const by1 = Math.min(h - 1, Math.ceil(maxY * pxPerMmY));
                const bw = bx1 - bx0 + 1;
                const bh = by1 - by0 + 1;
                if (bw < 3 || bh < 3) return fallbackHex;

                const ctx = sourceCanvas.getContext('2d', { willReadFrequently: true });
                if (!ctx) return fallbackHex;
                const data = ctx.getImageData(bx0, by0, bw, bh).data;

                const outerLocal = flattenPolyToLocalPx(cutPolyMm, bx0, by0, pxPerMmX, pxPerMmY);
                const holesLocal = Array.isArray(cutPolyMm.holesMm)
                  ? cutPolyMm.holesMm.map((hp) => flattenPolyToLocalPx(hp, bx0, by0, pxPerMmX, pxPerMmY))
                  : [];
                const insideMask = rasterizeContourMaskLocal(outerLocal, holesLocal, bw, bh);

                const stride = Math.max(1, Math.round(Math.max(bw, bh) / 110));
                const bins = new Map();
                let darkCount = 0;
                let darkR = 0, darkG = 0, darkB = 0;
                let colorTotal = 0;

                for (let y = 0; y < bh; y += stride) {
                  const row = y * bw;
                  for (let x = 0; x < bw; x += stride) {
                    if (!insideMask[row + x]) continue;
                    const idx = (row + x) * 4;
                    const r = data[idx], g = data[idx + 1], b = data[idx + 2], a = data[idx + 3];
                    if (a < 185) continue;
                    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
                    const sat = Math.max(r, g, b) - Math.min(r, g, b);
                    // Skip near-white paper border / interior white highlights
                    if (lum >= 230 && sat <= 24) continue;
                    // Track near-black outlines separately so outlines don't overpower colored stickers
                    if (lum < 42 && sat <= 20) {
                      darkCount++;
                      darkR += r;
                      darkG += g;
                      darkB += b;
                      continue;
                    }
                    colorTotal++;
                    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
                    let entry = bins.get(key);
                    if (!entry) {
                      entry = { weight: 0, count: 0, sr: 0, sg: 0, sb: 0 };
                      bins.set(key, entry);
                    }
                    // Slightly boost saturated mid-tone artwork colors so the sticker's signature color wins cleanly
                    const wt = 1.0 + (sat / 96) * 0.85;
                    entry.weight += wt;
                    entry.count += 1;
                    entry.sr += r;
                    entry.sg += g;
                    entry.sb += b;
                  }
                }

                const toHex = (r, g, b) =>
                  `#${Math.max(0, Math.min(255, Math.round(r))).toString(16).padStart(2, '0')}${Math.max(0, Math.min(255, Math.round(g))).toString(16).padStart(2, '0')}${Math.max(0, Math.min(255, Math.round(b))).toString(16).padStart(2, '0')}`;

                if (bins.size > 0 && (colorTotal >= darkCount * 0.35 || darkCount < 10)) {
                  let best = null;
                  for (const entry of bins.values()) {
                    if (!best || entry.weight > best.weight) best = entry;
                  }
                  if (best && best.count > 0) {
                    return toHex(best.sr / best.count, best.sg / best.count, best.sb / best.count);
                  }
                }
                if (darkCount > 0) {
                  return toHex(darkR / darkCount, darkG / darkCount, darkB / darkCount);
                }
                return fallbackHex;
              }

              /**
               * Resolve a single sticker's per-sticker background/bleed hex color (user override -> auto dominant art color).
               */
              function resolvePerStickerHex(rawCanvas, cutPolyMm, idx, sizeMm, perStickerColors, fallbackHex) {
                const cIdx = cutPolyMm?.compIdx !== undefined ? cutPolyMm.compIdx : idx;
                const override = perStickerColors?.[cIdx] || perStickerColors?.[idx];
                if (typeof override === 'string' && override.startsWith('#') && override.length >= 4) {
                  return override;
                }
                return sampleStickerDominantArtColor(rawCanvas, cutPolyMm, sizeMm.w, sizeMm.h, fallbackHex || '#ffffff');
              }

              /**
               * Build a local artwork patch for `per_sticker` mode where ONLY the exterior white paper moat
               * (4-connected from the sticker's CUT boundary, plus any 1px dark outer hairline right on the moat edge)
               * is knocked out to transparent alpha=0, while 100% of INTERIOR WHITE artwork (Astronaut helmet/suit,
               * Panda face, Cat paws & text, checkered flag squares) stays 100% opaque white!
               */
              function buildStickerMoatKnockedOutPatch(rawCanvas, cutPolyMm, sizeMm) {
                if (!rawCanvas || !Array.isArray(cutPolyMm) || cutPolyMm.length < 3 || typeof document === 'undefined') return null;
                const w = rawCanvas.width;
                const h = rawCanvas.height;
                const pxPerMmX = w / Math.max(0.1, sizeMm.w);
                const pxPerMmY = h / Math.max(0.1, sizeMm.h);

                let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                for (const [x, y] of cutPolyMm) {
                  if (x < minX) minX = x;
                  if (y < minY) minY = y;
                  if (x > maxX) maxX = x;
                  if (y > maxY) maxY = y;
                }
                const padPx = 2;
                const bx0 = Math.max(0, Math.floor(minX * pxPerMmX) - padPx);
                const by0 = Math.max(0, Math.floor(minY * pxPerMmY) - padPx);
                const bx1 = Math.min(w - 1, Math.ceil(maxX * pxPerMmX) + padPx);
                const by1 = Math.min(h - 1, Math.ceil(maxY * pxPerMmY) + padPx);
                const bw = bx1 - bx0 + 1;
                const bh = by1 - by0 + 1;
                if (bw < 4 || bh < 4 || bw * bh > 6_500_000) return null;

                const srcCtx = rawCanvas.getContext('2d', { willReadFrequently: true });
                if (!srcCtx) return null;
                const data = new Uint8ClampedArray(srcCtx.getImageData(bx0, by0, bw, bh).data);

                const outerLocal = flattenPolyToLocalPx(cutPolyMm, bx0, by0, pxPerMmX, pxPerMmY);
                const holesLocal = Array.isArray(cutPolyMm.holesMm)
                  ? cutPolyMm.holesMm.map((hp) => flattenPolyToLocalPx(hp, bx0, by0, pxPerMmX, pxPerMmY))
                  : [];
                const insideMask = rasterizeContourMaskLocal(outerLocal, holesLocal, bw, bh);

                const total = bw * bh;
                const isMoatWhite = (p) => {
                  const i = p * 4;
                  const a = data[i + 3];
                  if (a < 40) return true;
                  const r = data[i], g = data[i + 1], b = data[i + 2];
                  const sat = Math.max(r, g, b) - Math.min(r, g, b);
                  return r >= 228 && g >= 228 && b >= 228 && sat <= 24;
                };
                const isOuterHairline = (p) => {
                  const i = p * 4;
                  const r = data[i], g = data[i + 1], b = data[i + 2];
                  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
                  const sat = Math.max(r, g, b) - Math.min(r, g, b);
                  return lum < 185 && sat <= 30;
                };

                // Flood-fill exterior paper moat strictly from pixels OUTSIDE `insideMask` (stepping across at most 2px dark outer hairline)
                const moat = new Uint8Array(total);
                const queue = new Int32Array(total);
                let head = 0;
                let tail = 0;

                for (let y = 0; y < bh; y++) {
                  const row = y * bw;
                  for (let x = 0; x < bw; x++) {
                    const p = row + x;
                    if (!insideMask[p]) {
                      moat[p] = 1;
                      queue[tail++] = p;
                    }
                  }
                }

                // First allow crossing a 1-2px printed outer black hairline right on the CUT boundary into an interior white moat
                const boundarySeed = new Uint8Array(total);
                for (let y = 1; y < bh - 1; y++) {
                  const row = y * bw;
                  for (let x = 1; x < bw - 1; x++) {
                    const p = row + x;
                    if (!insideMask[p]) continue;
                    const touchesOut = !insideMask[p - 1] || !insideMask[p + 1] || !insideMask[p - bw] || !insideMask[p + bw];
                    if (!touchesOut) continue;
                    if (isMoatWhite(p)) {
                      moat[p] = 1;
                      queue[tail++] = p;
                    } else if (isOuterHairline(p)) {
                      // Check if clean white moat lies 1..3px inward behind this 1px dark outer hairline
                      let hasWhiteBehind = false;
                      for (let dy = -3; dy <= 3 && !hasWhiteBehind; dy++) {
                        const ny = y + dy;
                        if (ny < 0 || ny >= bh) continue;
                        for (let dx = -3; dx <= 3; dx++) {
                          const nx = x + dx;
                          if (nx < 0 || nx >= bw) continue;
                          const np = ny * bw + nx;
                          if (insideMask[np] && isMoatWhite(np)) {
                            hasWhiteBehind = true;
                            break;
                          }
                        }
                      }
                      if (hasWhiteBehind) {
                        boundarySeed[p] = 1;
                        moat[p] = 1;
                        queue[tail++] = p;
                      }
                    }
                  }
                }

                while (head < tail) {
                  const p = queue[head++];
                  const x = p % bw;
                  const y = (p - x) / bw;
                  const tryPush = (np) => {
                    if (moat[np]) return;
                    if (isMoatWhite(np)) {
                      moat[np] = 1;
                      queue[tail++] = np;
                    } else if (boundarySeed[p] && isOuterHairline(np)) {
                      // Allow stepping 1 more pixel across a 2px diagonal hairline into the moat
                      moat[np] = 1;
                      queue[tail++] = np;
                    }
                  };
                  if (x > 0) tryPush(p - 1);
                  if (x + 1 < bw) tryPush(p + 1);
                  if (y > 0) tryPush(p - bw);
                  if (y + 1 < bh) tryPush(p + bw);
                }

                // Knock out exterior moat pixels & feather 1px white anti-alias fringe bordering the moat
                for (let p = 0; p < total; p++) {
                  if (moat[p]) {
                    data[p * 4 + 3] = 0;
                  }
                }
                for (let y = 1; y < bh - 1; y++) {
                  const row = y * bw;
                  for (let x = 1; x < bw - 1; x++) {
                    const p = row + x;
                    if (moat[p]) continue;
                    if (!moat[p - 1] && !moat[p + 1] && !moat[p - bw] && !moat[p + bw]) continue;
                    const i = p * 4;
                    const r = data[i], g = data[i + 1], b = data[i + 2];
                    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
                    const sat = Math.max(r, g, b) - Math.min(r, g, b);
                    if (lum > 205 && sat < 28) {
                      data[i + 3] = Math.round(data[i + 3] * Math.max(0, (230 - lum) / 25));
                    }
                  }
                }

                const patchCanvas = document.createElement('canvas');
                patchCanvas.width = bw;
                patchCanvas.height = bh;
                const pCtx = patchCanvas.getContext('2d');
                if (!pCtx || typeof pCtx.createImageData !== 'function' || typeof pCtx.putImageData !== 'function') {
                  return null;
                }
                const pImg = pCtx.createImageData(bw, bh);
                pImg.data.set(data);
                pCtx.putImageData(pImg, 0, 0);

                return {
                  canvas: patchCanvas,
                  xMm: bx0 / pxPerMmX,
                  yMm: by0 / pxPerMmY,
                  wMm: bw / pxPerMmX,
                  hMm: bh / pxPerMmY,
                };
              }

              /**
               * Draw bleed-filled stickers onto a preview canvas context, keeping 100% original interior inside CUT.
               */
              export function drawContourBleedFillPreview(
                ctx,
                {
                  rawCanvas,
                  transparentCanvas,
                  sizeMm,
                  contoursMm,
                  padMm,
                  scale,
                  mode = 'auto',
                  solidColorHex = '#f2ead3',
                  perStickerColors = null,
                }
              ) {
                const x0 = padMm * scale;
                const y0 = padMm * scale;
                const w0 = sizeMm.w * scale;
                const h0 = sizeMm.h * scale;
                const bleedList = contoursMm?.bleedContoursMm || [];

                if (mode === 'off' || bleedList.length === 0) {
                  ctx.drawImage(transparentCanvas || rawCanvas, x0, y0, w0, h0);
                  return;
                }

                if (mode === 'per_sticker') {
                  // Per-sticker themed background + bleed: each sticker gets its own dominant/chosen background color
                  // filling seamlessly across CUT + BLEED while exterior white moat is knocked out & interior whites stay pure white!
                  for (let i = 0; i < contoursMm.length; i++) {
                    const cutPoly = contoursMm[i];
                    const bPoly = bleedList[i] && !bleedList[i].invalid ? bleedList[i] : cutPoly;
                    if (!cutPoly || cutPoly.invalid || cutPoly.length < 3) continue;
                    const colHex = resolvePerStickerHex(rawCanvas, cutPoly, i, sizeMm, perStickerColors, solidColorHex);
                    ctx.save();
                    if (traceContourPathOnCtx(ctx, bPoly, padMm, scale, scale)) {
                      ctx.fillStyle = colHex;
                      ctx.fill();
                    }
                    ctx.restore();

                    const patch = buildStickerMoatKnockedOutPatch(rawCanvas, cutPoly, sizeMm);
                    ctx.save();
                    const rule = traceCutMinusHolesOnCtx(ctx, cutPoly, padMm, scale, scale);
                    if (rule) {
                      ctx.clip(rule);
                      if (patch) {
                        ctx.drawImage(
                          patch.canvas,
                          (padMm + patch.xMm) * scale,
                          (padMm + patch.yMm) * scale,
                          patch.wMm * scale,
                          patch.hMm * scale
                        );
                      } else {
                        ctx.drawImage(transparentCanvas || rawCanvas, x0, y0, w0, h0);
                      }
                    }
                    ctx.restore();
                  }
                  return;
                }

                // 1. Fill each sticker's outward BLEED zone on the bottom layer
                ctx.save();
                for (let i = 0; i < bleedList.length; i++) {
                  paintStickerBleedZone(ctx, rawCanvas, contoursMm[i], bleedList[i], sizeMm, padMm, scale, scale, {
                    mode,
                    solidColorHex,
                    safetyStrokePx: 0,
                  });
                }
                ctx.restore();

                // 2. Restore 100% original pixels (including white spaces inside logos/text!) strictly inside CUT contours
                compositeOriginalInsideCutContours(ctx, rawCanvas, contoursMm, padMm, scale, scale, x0, y0, w0, h0);

                // 3. Composite exterior-paper-knocked-out artwork on top & paint inward hole bleed on compound die-cuts
                ctx.drawImage(transparentCanvas || rawCanvas, x0, y0, w0, h0);
                for (let i = 0; i < contoursMm.length; i++) {
                  paintStickerHoleInwardBleed(ctx, rawCanvas, contoursMm[i], sizeMm, padMm, scale, scale, {
                    mode,
                    solidColorHex,
                  });
                }
              }

              /**
               * Build a full-resolution bleed-filled composite canvas (same dimensions as `rawCanvas`)
               * so exported PDFs include the actual filled bleed color underneath the sticker artwork
               * while preserving 100% of original interior pixels inside every CUT contour.
               */
              export function buildBleedFilledExportCanvas(
                rawCanvas,
                transparentCanvas,
                sizeMm,
                contoursMm,
                { mode = 'auto', solidColorHex = '#f2ead3', perStickerColors = null } = {}
              ) {
                const bleedList = contoursMm?.bleedContoursMm || [];
                if (!rawCanvas || mode === 'off' || bleedList.length === 0) return rawCanvas;

                const out = document.createElement('canvas');
                out.width = rawCanvas.width;
                out.height = rawCanvas.height;
                const ctx = out.getContext('2d');
                ctx.clearRect(0, 0, out.width, out.height);

                const scaleX = out.width / sizeMm.w;
                const scaleY = out.height / sizeMm.h;

                ctx.lineJoin = 'round';
                ctx.lineCap = 'round';

                if (mode === 'per_sticker') {
                  for (let i = 0; i < contoursMm.length; i++) {
                    const cutPoly = contoursMm[i];
                    const bPoly = bleedList[i] && !bleedList[i].invalid ? bleedList[i] : cutPoly;
                    if (!cutPoly || cutPoly.invalid || cutPoly.length < 3) continue;
                    const colHex = resolvePerStickerHex(rawCanvas, cutPoly, i, sizeMm, perStickerColors, solidColorHex);
                    ctx.save();
                    if (traceContourPathOnCtx(ctx, bPoly, 0, scaleX, scaleY)) {
                      ctx.fillStyle = colHex;
                      ctx.fill();
                      ctx.strokeStyle = colHex;
                      ctx.lineWidth = 0.7 * scaleX;
                      ctx.stroke();
                    }
                    ctx.restore();

                    const patch = buildStickerMoatKnockedOutPatch(rawCanvas, cutPoly, sizeMm);
                    ctx.save();
                    const rule = traceCutMinusHolesOnCtx(ctx, cutPoly, 0, scaleX, scaleY);
                    if (rule) {
                      ctx.clip(rule);
                      if (patch) {
                        ctx.drawImage(
                          patch.canvas,
                          patch.xMm * scaleX,
                          patch.yMm * scaleY,
                          patch.wMm * scaleX,
                          patch.hMm * scaleY
                        );
                      } else {
                        ctx.drawImage(transparentCanvas || rawCanvas, 0, 0, out.width, out.height);
                      }
                    }
                    ctx.restore();
                  }
                  return out;
                }

                for (let i = 0; i < bleedList.length; i++) {
                  paintStickerBleedZone(ctx, rawCanvas, contoursMm[i], bleedList[i], sizeMm, 0, scaleX, scaleY, {
                    mode,
                    solidColorHex,
                    safetyStrokePx: 0.7 * scaleX,
                  });
                }

                // Restore 100% original pixels strictly inside CUT contours so logos/text never get dark bleed inside
                compositeOriginalInsideCutContours(ctx, rawCanvas, contoursMm, 0, scaleX, scaleY, 0, 0, out.width, out.height);

                ctx.drawImage(transparentCanvas || rawCanvas, 0, 0, out.width, out.height);
                for (let i = 0; i < contoursMm.length; i++) {
                  paintStickerHoleInwardBleed(ctx, rawCanvas, contoursMm[i], sizeMm, 0, scaleX, scaleY, {
                    mode,
                    solidColorHex,
                  });
                }
                return out;
              }

              function shiftSingleContourMm(poly, dxMm, dyMm) {
                if (!Array.isArray(poly)) return poly;
                const shifted = poly.map(([x, y]) => [x + dxMm, y + dyMm]);
                if (Array.isArray(poly.beziersMm)) {
                  shifted.beziersMm = poly.beziersMm.map((cmd) => {
                    if (cmd.type === 'M' || cmd.type === 'L') {
                      return { type: cmd.type, to: [cmd.to[0] + dxMm, cmd.to[1] + dyMm] };
                    }
                    if (cmd.type === 'C') {
                      return {
                        type: 'C',
                        c1: [cmd.c1[0] + dxMm, cmd.c1[1] + dyMm],
                        c2: [cmd.c2[0] + dxMm, cmd.c2[1] + dyMm],
                        to: [cmd.to[0] + dxMm, cmd.to[1] + dyMm],
                      };
                    }
                    return { ...cmd };
                  });
                }
                if (Array.isArray(poly.holesMm) && poly.holesMm.length > 0) {
                  shifted.holesMm = poly.holesMm.map((h) => shiftSingleContourMm(h, dxMm, dyMm));
                }
                if (poly.isHole !== undefined) shifted.isHole = poly.isHole;
                if (poly.closed !== undefined) shifted.closed = poly.closed;
                if (poly.compIdx !== undefined) shifted.compIdx = poly.compIdx;
                if (poly.provenance !== undefined) shifted.provenance = poly.provenance;
                if (poly.cornerCount !== undefined) shifted.cornerCount = poly.cornerCount;
                if (poly.winding !== undefined) shifted.winding = poly.winding;
                if (poly.sourceMeta !== undefined) shifted.sourceMeta = poly.sourceMeta;
                if (poly.mergedFrom !== undefined) shifted.mergedFrom = poly.mergedFrom;
                return shifted;
              }

              /**
               * Prepare a clean bleed-filled canvas + shifted contoursMm for V1 Imposition Handoff.
               * When any sticker sits flush against the edge of the source image (so its +offsetMm CUT or +bleedOffsetMm BLEED
               * extends < 0 or > sizeMm.w/h), adds a minimal outer margin `padMm` so 100% of outward bleed is painted
               * and `cropBoxMm` in `buildStudioStickerJobsV1` never clamps at 0 (preserving 0.0000mm 1:1 PRINT/CUT alignment).
               * When all contours already lie strictly inside `[0..sizeMm.w, 0..sizeMm.h]`, `padMm === 0` (zero change).
               */
              export function buildPaddedHandoffCanvasAndContours(
                rawCanvas,
                transparentCanvas,
                sizeMm,
                contoursMm,
                { applyBleedFill = true, mode = 'auto', solidColorHex = '#ffffff', perStickerColors = null, bleedOffsetMm = 0 } = {}
              ) {
                if (!rawCanvas || !Array.isArray(contoursMm) || contoursMm.length === 0) {
                  return { canvas: rawCanvas, sizeMm, contoursMm };
                }

                const bleedList = Array.isArray(contoursMm.bleedContoursMm) ? contoursMm.bleedContoursMm : [];
                let minX = 0;
                let minY = 0;
                let maxX = sizeMm.w;
                let maxY = sizeMm.h;

                const scanRing = (poly) => {
                  if (!Array.isArray(poly)) return;
                  for (const pt of poly) {
                    if (!Array.isArray(pt)) continue;
                    if (pt[0] < minX) minX = pt[0];
                    if (pt[1] < minY) minY = pt[1];
                    if (pt[0] > maxX) maxX = pt[0];
                    if (pt[1] > maxY) maxY = pt[1];
                  }
                };
                for (const c of contoursMm) scanRing(c);
                for (const b of bleedList) scanRing(b);

                const overhangMm = Math.max(0, -minX, -minY, maxX - sizeMm.w, maxY - sizeMm.h);
                if (overhangMm <= 0.05) {
                  const clean = applyBleedFill
                    ? buildBleedFilledExportCanvas(rawCanvas, transparentCanvas, sizeMm, contoursMm, { mode, solidColorHex, perStickerColors })
                    : rawCanvas;
                  return { canvas: clean, sizeMm: { w: sizeMm.w, h: sizeMm.h }, contoursMm };
                }

                const padMm = Math.ceil(overhangMm + Math.max(0.5, Number(bleedOffsetMm) || 0) + 0.5);
                const scaleX = rawCanvas.width / Math.max(1, sizeMm.w);
                const scaleY = rawCanvas.height / Math.max(1, sizeMm.h);
                const newWmm = sizeMm.w + padMm * 2;
                const newHmm = sizeMm.h + padMm * 2;

                const out = document.createElement('canvas');
                out.width = Math.max(16, Math.round(newWmm * scaleX));
                out.height = Math.max(16, Math.round(newHmm * scaleY));
                const ctx = out.getContext('2d');
                ctx.clearRect(0, 0, out.width, out.height);

                const x0 = padMm * scaleX;
                const y0 = padMm * scaleY;

                if (applyBleedFill && mode !== 'off' && bleedList.length > 0) {
                  ctx.lineJoin = 'round';
                  ctx.lineCap = 'round';
                  if (mode === 'per_sticker') {
                    for (let i = 0; i < contoursMm.length; i++) {
                      const cutPoly = contoursMm[i];
                      const bPoly = bleedList[i] && !bleedList[i].invalid ? bleedList[i] : cutPoly;
                      if (!cutPoly || cutPoly.invalid || cutPoly.length < 3) continue;
                      const colHex = resolvePerStickerHex(rawCanvas, cutPoly, i, sizeMm, perStickerColors, solidColorHex);
                      ctx.save();
                      if (traceContourPathOnCtx(ctx, bPoly, padMm, scaleX, scaleY)) {
                        ctx.fillStyle = colHex;
                        ctx.fill();
                        ctx.strokeStyle = colHex;
                        ctx.lineWidth = 0.7 * scaleX;
                        ctx.stroke();
                      }
                      ctx.restore();

                      const patch = buildStickerMoatKnockedOutPatch(rawCanvas, cutPoly, sizeMm);
                      ctx.save();
                      const rule = traceCutMinusHolesOnCtx(ctx, cutPoly, padMm, scaleX, scaleY);
                      if (rule) {
                        ctx.clip(rule);
                        if (patch) {
                          ctx.drawImage(
                            patch.canvas,
                            (padMm + patch.xMm) * scaleX,
                            (padMm + patch.yMm) * scaleY,
                            patch.wMm * scaleX,
                            patch.hMm * scaleY
                          );
                        } else {
                          ctx.drawImage(transparentCanvas || rawCanvas, x0, y0, rawCanvas.width, rawCanvas.height);
                        }
                      }
                      ctx.restore();
                    }
                  } else {
                    for (let i = 0; i < bleedList.length; i++) {
                      paintStickerBleedZone(ctx, rawCanvas, contoursMm[i], bleedList[i], sizeMm, padMm, scaleX, scaleY, {
                        mode,
                        solidColorHex,
                        safetyStrokePx: 0.7 * scaleX,
                      });
                    }
                    compositeOriginalInsideCutContours(
                      ctx,
                      rawCanvas,
                      contoursMm,
                      padMm,
                      scaleX,
                      scaleY,
                      x0,
                      y0,
                      rawCanvas.width,
                      rawCanvas.height
                    );
                    ctx.drawImage(transparentCanvas || rawCanvas, x0, y0, rawCanvas.width, rawCanvas.height);
                    for (let i = 0; i < contoursMm.length; i++) {
                      paintStickerHoleInwardBleed(ctx, rawCanvas, contoursMm[i], sizeMm, padMm, scaleX, scaleY, {
                        mode,
                        solidColorHex,
                        bleedDepthMm: bleedOffsetMm || 1.5,
                      });
                    }
                  }
                } else {
                  ctx.drawImage(rawCanvas, x0, y0, rawCanvas.width, rawCanvas.height);
                }

                const shiftedContours = contoursMm.map((c) => shiftSingleContourMm(c, padMm, padMm));
                if (bleedList.length > 0) {
                  shiftedContours.bleedContoursMm = bleedList.map((b) => shiftSingleContourMm(b, padMm, padMm));
                }
                if (contoursMm.bleedReport !== undefined) shiftedContours.bleedReport = contoursMm.bleedReport;
                if (contoursMm.provenance !== undefined) shiftedContours.provenance = contoursMm.provenance;
                if (contoursMm.validation !== undefined) shiftedContours.validation = contoursMm.validation;
                if (contoursMm.groupingReport !== undefined) shiftedContours.groupingReport = contoursMm.groupingReport;

                return {
                  canvas: out,
                  sizeMm: { w: newWmm, h: newHmm },
                  contoursMm: shiftedContours,
                };
              }

              /**
               * Build an isolated neighbor-free RGBA patch canvas for a single sticker `targetIndex` on a crowded sheet.
               * Masks out 100% of neighbor `j !== targetIndex` CUT polygons and replaces those masked pixels with
               * `targetIndex`'s own outward rim bleed color so neighbor ink NEVER leaks into `targetIndex`'s bleed zone!
               */
              export function buildNeighborIsolatedStickerPatchCanvas(
                cleanSheetCanvas,
                sourceSizeMm,
                contoursMm,
                targetIndex,
                bleedPadMm = 2.0
              ) {
                if (!cleanSheetCanvas || !Array.isArray(contoursMm) || !contoursMm[targetIndex]) return null;
                const targetCut = contoursMm[targetIndex];
                let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                for (const [x, y] of targetCut) {
                  if (x < minX) minX = x;
                  if (y < minY) minY = y;
                  if (x > maxX) maxX = x;
                  if (y > maxY) maxY = y;
                }
                if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null;

                const cutW = maxX - minX;
                const cutH = maxY - minY;
                const pad = Math.max(1.0, Number(bleedPadMm) || 1.5) + 1.5;
                const patchX0 = Math.max(0, minX - pad);
                const patchY0 = Math.max(0, minY - pad);
                const patchX1 = Math.min(sourceSizeMm.w, maxX + pad);
                const patchY1 = Math.min(sourceSizeMm.h, maxY + pad);
                const patchWmm = patchX1 - patchX0;
                const patchHmm = patchY1 - patchY0;
                if (patchWmm <= 0.05 || patchHmm <= 0.05) return null;

                // Check whether any neighbor `j !== targetIndex` actually intrudes into [patchX0..patchX1, patchY0..patchY1]
                const intrudingNeighbors = [];
                for (let j = 0; j < contoursMm.length; j++) {
                  if (j === targetIndex) continue;
                  const nb = contoursMm[j];
                  if (!Array.isArray(nb) || nb.length < 3) continue;
                  let nx0 = Infinity, ny0 = Infinity, nx1 = -Infinity, ny1 = -Infinity;
                  for (const [x, y] of nb) {
                    if (x < nx0) nx0 = x;
                    if (y < ny0) ny0 = y;
                    if (x > nx1) nx1 = x;
                    if (y > ny1) ny1 = y;
                  }
                  if (!(nx1 < patchX0 || nx0 > patchX1 || ny1 < patchY0 || ny0 > patchY1)) {
                    intrudingNeighbors.push(nb);
                  }
                }
                if (intrudingNeighbors.length === 0) return null;

                const scaleX = cleanSheetCanvas.width / Math.max(1, sourceSizeMm.w);
                const scaleY = cleanSheetCanvas.height / Math.max(1, sourceSizeMm.h);
                const pw = Math.max(8, Math.round(patchWmm * scaleX));
                const ph = Math.max(8, Math.round(patchHmm * scaleY));

                const patchCanvas = document.createElement('canvas');
                patchCanvas.width = pw;
                patchCanvas.height = ph;
                const pCtx = patchCanvas.getContext('2d');
                if (!pCtx) return null;

                const effScaleX = pw / patchWmm;
                const effScaleY = ph / patchHmm;

                // 1. Copy the patch region from cleanSheetCanvas
                pCtx.drawImage(
                  cleanSheetCanvas,
                  patchX0 * scaleX,
                  patchY0 * scaleY,
                  patchWmm * scaleX,
                  patchHmm * scaleY,
                  0,
                  0,
                  pw,
                  ph
                );

                // 2. Erase every intruding neighbor's CUT interior and fill with target sticker's own outward bleed zone!
                const bleedPoly = contoursMm.bleedContoursMm?.[targetIndex] || targetCut;
                const fillCol = sampleStickerEdgeColor(cleanSheetCanvas, targetCut, sourceSizeMm.w, sourceSizeMm.h, '#ffffff');

                // Apply exact coordinate transform (-patchX0, -patchY0) to erase neighbor interiors & repaint target bleed
                for (const nb of intrudingNeighbors) {
                  const shiftedNb = shiftSingleContourMm(nb, -patchX0, -patchY0);
                  pCtx.save();
                  pCtx.globalCompositeOperation = 'destination-out';
                  if (traceContourPathOnCtx(pCtx, shiftedNb, 0, effScaleX, effScaleY)) {
                    pCtx.fill();
                    pCtx.lineWidth = Math.max(2.0, 0.45 * effScaleX);
                    pCtx.stroke();
                  }
                  pCtx.restore();

                  // Repaint target sticker's bleed color underneath the knocked-out neighbor region
                  pCtx.save();
                  pCtx.globalCompositeOperation = 'destination-over';
                  const shiftedBleed = shiftSingleContourMm(bleedPoly, -patchX0, -patchY0);
                  if (traceContourPathOnCtx(pCtx, shiftedBleed, 0, effScaleX, effScaleY)) {
                    pCtx.fillStyle = fillCol;
                    pCtx.fill();
                  }
                  pCtx.restore();
                }

                // 3. Re-assert 100% of target sticker's own CUT interior on top so target sticker itself is untouched
                const shiftedTarget = shiftSingleContourMm(targetCut, -patchX0, -patchY0);
                pCtx.save();
                const rule = traceCutMinusHolesOnCtx(pCtx, shiftedTarget, 0, effScaleX, effScaleY);
                if (rule) {
                  pCtx.clip(rule);
                  pCtx.drawImage(
                    cleanSheetCanvas,
                    patchX0 * scaleX,
                    patchY0 * scaleY,
                    patchWmm * scaleX,
                    patchHmm * scaleY,
                    0,
                    0,
                    pw,
                    ph
                  );
                }
                pCtx.restore();

                return {
                  canvas: patchCanvas,
                  naturalSizeMm: { w: patchWmm, h: patchHmm },
                  cropBoxMm: {
                    x: Math.max(0, minX - patchX0),
                    y: Math.max(0, minY - patchY0),
                    w: Math.min(cutW, patchWmm - Math.max(0, minX - patchX0)),
                    h: Math.min(cutH, patchHmm - Math.max(0, minY - patchY0)),
                  },
                };
              }

              function drawBezierLoopOnPdfPage(page, poly, toPdfPt, { color, thicknessPt = 0.3 }) {
                if (!poly) return;
                const ops = [pushGraphicsState(), setStrokingColor(color), setLineWidth(thicknessPt)];
                if (Array.isArray(poly.beziersMm) && poly.beziersMm.length >= 2) {
                  let started = false;
                  for (const cmd of poly.beziersMm) {
                    if (cmd.type === 'M' && cmd.to) {
                      const [x, y] = toPdfPt(cmd.to[0], cmd.to[1]);
                      ops.push(moveTo(x, y));
                      started = true;
                    } else if (cmd.type === 'L' && cmd.to) {
                      const [x, y] = toPdfPt(cmd.to[0], cmd.to[1]);
                      ops.push(started ? lineTo(x, y) : moveTo(x, y));
                      started = true;
                    } else if (cmd.type === 'C' && cmd.c1 && cmd.c2 && cmd.to) {
                      const [x1, y1] = toPdfPt(cmd.c1[0], cmd.c1[1]);
                      const [x2, y2] = toPdfPt(cmd.c2[0], cmd.c2[1]);
                      const [x3, y3] = toPdfPt(cmd.to[0], cmd.to[1]);
                      ops.push(appendBezierCurve(x1, y1, x2, y2, x3, y3));
                    }
                  }
                  if (!started) return;
                } else if (Array.isArray(poly) && poly.length >= 3) {
                  const [sx, sy] = toPdfPt(poly[0][0], poly[0][1]);
                  ops.push(moveTo(sx, sy));
                  for (let i = 1; i < poly.length; i++) {
                    const [x, y] = toPdfPt(poly[i][0], poly[i][1]);
                    ops.push(lineTo(x, y));
                  }
                } else {
                  return;
                }
                ops.push(closePath(), stroke(), popGraphicsState());
                page.pushOperators(...ops);
              }

              /**
               * Neighbor-Isolated Multi-Page Split Sticker PDF Exporter:
               * Exports 1 clean production page per sticker (`Tach_NTem_*.pdf`) where EVERY page contains:
               *  - ZERO pixels from neighboring stickers (strictly clips original artwork to target sticker's CUT minus holes!)
               *  - Exact Per-Pixel Nearest-Edge EDT Bleed painted cleanly inside the target sticker's BLEED zone (and inward into holes!)
               *  - Exact closed Cubic Bézier `CutContour` (CMYK Magenta) for BOTH outer contour AND interior `holesMm`
               *  - Optional `BleedContour` (CMYK Cyan) + exact TrimBox / BleedBox / CropBox!
               */
              export async function exportIsolatedSplitStickersPdf(
                rawCanvas,
                totalWidthMm,
                totalHeightMm,
                contoursMm,
                bleedPadMm = 1.5,
                {
                  applyBleedFill = true,
                  mode = 'auto',
                  solidColorHex = '#ffffff',
                  perStickerColors = null,
                  includeBleedContour = true,
                } = {}
              ) {
                if (!rawCanvas || !Array.isArray(contoursMm) || contoursMm.length === 0) {
                  throw new Error('exportIsolatedSplitStickersPdf: Không có tem nào để xuất PDF');
                }

                const pad = Math.max(0, Number(bleedPadMm) || 0);
                const bleedList = Array.isArray(contoursMm.bleedContoursMm) ? contoursMm.bleedContoursMm : [];
                const guard = 0.1;
                const pxPerMmX = rawCanvas.width / Math.max(1, totalWidthMm);
                const pxPerMmY = rawCanvas.height / Math.max(1, totalHeightMm);

                const boundsOf = (poly) => {
                  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
                  const pts = Array.isArray(poly) ? poly : [];
                  for (const p of pts) {
                    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
                    if (p[0] < minX) minX = p[0];
                    if (p[0] > maxX) maxX = p[0];
                    if (p[1] < minY) minY = p[1];
                    if (p[1] > maxY) maxY = p[1];
                  }
                  if (Array.isArray(poly?.beziersMm)) {
                    for (const cmd of poly.beziersMm) {
                      for (const pt of [cmd.to, cmd.c1, cmd.c2]) {
                        if (!pt) continue;
                        if (pt[0] < minX) minX = pt[0];
                        if (pt[0] > maxX) maxX = pt[0];
                        if (pt[1] < minY) minY = pt[1];
                        if (pt[1] > maxY) maxY = pt[1];
                      }
                    }
                  }
                  return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY, valid: Number.isFinite(minX) && maxX > minX && maxY > minY };
                };

                const doc = await PDFDocument.create();
                const magentaCut = cmyk(0, 1, 0, 0);
                const cyanBleed = cmyk(1, 0, 0, 0);

                for (let idx = 0; idx < contoursMm.length; idx++) {
                  const poly = contoursMm[idx];
                  if (!poly || (poly.length < 3 && !poly.beziersMm?.length)) continue;
                  const bleedPoly = bleedList[idx] && !bleedList[idx].invalid ? bleedList[idx] : null;
                  const clipPoly = bleedPoly || poly;
                  const cutB = boundsOf(poly);
                  const clipB = boundsOf(clipPoly);
                  if (!cutB.valid || !clipB.valid) continue;

                  const minX = Math.min(cutB.minX - pad, clipB.minX) - guard;
                  const minY = Math.min(cutB.minY - pad, clipB.minY) - guard;
                  const pageWmm = Math.max(cutB.maxX + pad, clipB.maxX) + guard - minX;
                  const pageHmm = Math.max(cutB.maxY + pad, clipB.maxY) + guard - minY;
                  const trimW = cutB.width;
                  const trimH = cutB.height;
                  const trimXmm = Math.max(0, cutB.minX - minX);
                  const trimYBottomMm = Math.max(0, minY + pageHmm - cutB.maxY);

                  const targetPxPerMmX = Math.max(pxPerMmX, SPLIT_PX_PER_MM_300DPI);
                  const targetPxPerMmY = Math.max(pxPerMmY, SPLIT_PX_PER_MM_300DPI);
                  const cropPxW = Math.max(8, Math.round(pageWmm * targetPxPerMmX));
                  const cropPxH = Math.max(8, Math.round(pageHmm * targetPxPerMmY));

                  const offscreen = document.createElement('canvas');
                  offscreen.width = cropPxW;
                  offscreen.height = cropPxH;

                  let pngBytes;
                  try {
                    const ctx = offscreen.getContext('2d');
                    ctx.clearRect(0, 0, cropPxW, cropPxH);

                    const scaleX = cropPxW / pageWmm;
                    const scaleY = cropPxH / pageHmm;
                    const dxMm = -minX;
                    const dyMm = -minY;

                    // Shift this sticker's CUT & BLEED into local page coords (0..pageWmm, 0..pageHmm)
                    const localCut = shiftSingleContourMm(poly, dxMm, dyMm);
                    const localBleed = bleedPoly ? shiftSingleContourMm(bleedPoly, dxMm, dyMm) : null;

                    // 1. Paint isolated Bleed ONLY for this sticker (zero neighbor pixels!)
                    if (applyBleedFill && mode === 'per_sticker' && localBleed) {
                      const colHex = resolvePerStickerHex(rawCanvas, poly, idx, { w: totalWidthMm, h: totalHeightMm }, perStickerColors, solidColorHex);
                      ctx.save();
                      if (traceContourPathOnCtx(ctx, localBleed, 0, scaleX, scaleY)) {
                        ctx.fillStyle = colHex;
                        ctx.fill();
                        ctx.strokeStyle = colHex;
                        ctx.lineWidth = 0.4 * scaleX;
                        ctx.stroke();
                      }
                      ctx.restore();

                      const patch = buildStickerMoatKnockedOutPatch(rawCanvas, poly, { w: totalWidthMm, h: totalHeightMm });
                      ctx.save();
                      const rule = traceCutMinusHolesOnCtx(ctx, localCut, 0, scaleX, scaleY);
                      if (rule) {
                        ctx.clip(rule);
                        if (patch) {
                          ctx.drawImage(
                            patch.canvas,
                            (dxMm + patch.xMm) * scaleX,
                            (dyMm + patch.yMm) * scaleY,
                            patch.wMm * scaleX,
                            patch.hMm * scaleY
                          );
                        } else {
                          ctx.drawImage(rawCanvas, dxMm * scaleX, dyMm * scaleY, totalWidthMm * scaleX, totalHeightMm * scaleY);
                        }
                      }
                      ctx.restore();
                    } else {
                      if (applyBleedFill && mode !== 'off' && localBleed) {
                        ctx.save();
                        ctx.translate(dxMm * scaleX, dyMm * scaleY);
                        paintStickerBleedZone(ctx, rawCanvas, poly, bleedPoly, { w: totalWidthMm, h: totalHeightMm }, 0, scaleX, scaleY, {
                          mode,
                          solidColorHex,
                          safetyStrokePx: 0.4 * scaleX,
                        });
                        ctx.restore();
                      }

                      // 2. Composite ONLY this sticker's authentic artwork strictly clipped to its own CUT minus holes!
                      ctx.save();
                      const rule = traceCutMinusHolesOnCtx(ctx, localCut, 0, scaleX, scaleY);
                      if (rule) {
                        ctx.clip(rule);
                        ctx.drawImage(
                          rawCanvas,
                          dxMm * scaleX,
                          dyMm * scaleY,
                          totalWidthMm * scaleX,
                          totalHeightMm * scaleY
                        );
                      }
                      ctx.restore();

                      // 3. Paint inward hole bleed for any punched interior holes (e.g. oval hole in Sticker #5)
                      if (applyBleedFill && mode !== 'off' && Array.isArray(poly.holesMm) && poly.holesMm.length > 0) {
                        ctx.save();
                        ctx.translate(dxMm * scaleX, dyMm * scaleY);
                        paintStickerHoleInwardBleed(ctx, rawCanvas, poly, { w: totalWidthMm, h: totalHeightMm }, 0, scaleX, scaleY, {
                          mode,
                          solidColorHex,
                        });
                        ctx.restore();
                      }
                    }

                    const blob = await new Promise((res) => offscreen.toBlob(res, 'image/png'));
                    pngBytes = new Uint8Array(await blob.arrayBuffer());
                  } finally {
                    offscreen.width = 0;
                    offscreen.height = 0;
                  }

                  const pageWPt = pageWmm * SPLIT_MM_TO_PT;
                  const pageHPt = pageHmm * SPLIT_MM_TO_PT;
                  const page = doc.addPage([pageWPt, pageHPt]);
                  page.setCropBox(0, 0, pageWPt, pageHPt);
                  page.setBleedBox(0, 0, pageWPt, pageHPt);
                  page.setTrimBox(trimXmm * SPLIT_MM_TO_PT, trimYBottomMm * SPLIT_MM_TO_PT, trimW * SPLIT_MM_TO_PT, trimH * SPLIT_MM_TO_PT);

                  const img = await doc.embedPng(pngBytes);
                  page.drawImage(img, { x: 0, y: 0, width: pageWPt, height: pageHPt });

                  const toLocalPdfPt = (xMm, yMm) => [(xMm - minX) * SPLIT_MM_TO_PT, pageHPt - (yMm - minY) * SPLIT_MM_TO_PT];

                  if (includeBleedContour && bleedPoly) {
                    drawBezierLoopOnPdfPage(page, bleedPoly, toLocalPdfPt, { color: cyanBleed, thicknessPt: 0.25 });
                  }
                  drawBezierLoopOnPdfPage(page, poly, toLocalPdfPt, { color: magentaCut, thicknessPt: 0.3 });
                  if (Array.isArray(poly.holesMm) && poly.holesMm.length > 0) {
                    for (const hPoly of poly.holesMm) {
                      drawBezierLoopOnPdfPage(page, hPoly, toLocalPdfPt, { color: magentaCut, thicknessPt: 0.3 });
                    }
                  }
                }

                return await doc.save();
              }

              /**
               * Build a high-resolution Transparent-Background PNG Export Canvas (Step 4: "PNG chất lượng cao, không nền"):
               *  - Auto-pads outer margins if any sticker's bleed overhangs the source image edge so 0% of bleed is clipped.
               *  - Keeps exterior background 100% transparent (`alpha = 0`) — zero white paper background, zero vector stroke lines!
               *  - Composites each sticker's filled 1-3mm Bleed + defringed crisp original artwork strictly inside its contour.
               */
              export function buildTransparentBleedExportCanvas(
                rawCanvas,
                transparentCanvas,
                sizeMm,
                contoursMm,
                {
                  applyBleedFill = true,
                  mode = 'auto',
                  solidColorHex = '#ffffff',
                  perStickerColors = null,
                  bleedOffsetMm = 1.5,
                } = {}
              ) {
                if (!rawCanvas || !Array.isArray(contoursMm) || contoursMm.length === 0) {
                  return transparentCanvas || rawCanvas;
                }

                const effectiveFill = Boolean(applyBleedFill && mode !== 'off');
                const padded = buildPaddedHandoffCanvasAndContours(
                  effectiveFill ? rawCanvas : (transparentCanvas || rawCanvas),
                  transparentCanvas,
                  sizeMm,
                  contoursMm,
                  {
                    applyBleedFill: effectiveFill,
                    mode,
                    solidColorHex,
                    perStickerColors,
                    bleedOffsetMm,
                  }
                );
                // Mask out any residual pixels outside all BLEED (or CUT when bleed is off) contours so background is 100% pure alpha=0!
                const src = padded.canvas;
                if (!src || typeof document === 'undefined') return src;
                const out = document.createElement('canvas');
                out.width = src.width;
                out.height = src.height;
                const ctx = out.getContext('2d');
                if (!ctx) return src;
                ctx.clearRect(0, 0, out.width, out.height);

                const scaleX = out.width / Math.max(0.1, padded.sizeMm.w);
                const scaleY = out.height / Math.max(0.1, padded.sizeMm.h);
                const pContours = padded.contoursMm;
                const pBleeds = Array.isArray(pContours?.bleedContoursMm) ? pContours.bleedContoursMm : [];

                for (let i = 0; i < pContours.length; i++) {
                  const cutPoly = pContours[i];
                  const outerClip =
                    effectiveFill && pBleeds[i] && !pBleeds[i].invalid
                      ? pBleeds[i]
                      : cutPoly;
                  if (!outerClip || outerClip.length < 3) continue;
                  ctx.save();
                  const rule =
                    !effectiveFill && Array.isArray(cutPoly?.holesMm) && cutPoly.holesMm.length > 0
                      ? traceCutMinusHolesOnCtx(ctx, cutPoly, 0, scaleX, scaleY)
                      : traceContourPathOnCtx(ctx, outerClip, 0, scaleX, scaleY)
                        ? 'nonzero'
                        : null;
                  if (rule) {
                    ctx.clip(rule);
                    ctx.drawImage(src, 0, 0);
                  }
                  ctx.restore();
                }
                return out;
              }
