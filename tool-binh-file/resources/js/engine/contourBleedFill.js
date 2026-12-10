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
import {
  clipper2BooleanContoursMm,
  clipper2ContoursOverlapMm,
  clipper2GenerateBleedFromCutMm,
  clipper2OffsetContourMm,
  flattenContourToPointsMm,
} from './clipper2GeometryEngine.js';
import { exactDisjointPolygonDistanceMm, tessellateAndVerifyContourMm } from './productionBleedSafetyH22.js';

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

function rgbToHexStr(r, g, b) {
  const cr = Math.max(0, Math.min(255, Math.round(r)));
  const cg = Math.max(0, Math.min(255, Math.round(g)));
  const cb = Math.max(0, Math.min(255, Math.round(b)));
  return `#${cr.toString(16).padStart(2, '0')}${cg.toString(16).padStart(2, '0')}${cb.toString(16).padStart(2, '0')}`;
}

function parseHexToRgbTuple(hex, fallback = [255, 255, 255]) {
  if (typeof hex !== 'string') return fallback;
  const s = hex.trim();
  const m6 = s.match(/^#([0-9a-f]{6})$/i);
  if (m6) {
    const n = parseInt(m6[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const m3 = s.match(/^#([0-9a-f]{3})$/i);
  if (m3) {
    const h = m3[1];
    return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16)];
  }
  const mRgb = s.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i);
  if (mRgb) {
    return [Number(mRgb[1]) & 255, Number(mRgb[2]) & 255, Number(mRgb[3]) & 255];
  }
  return fallback;
}

/**
 * Resolve the true 0mm artwork silhouette loops (`outerLoopsMm` + `holeLoopsMm`) for a sticker
 * from Stage 4/6 `baseLoopsMm` or `contoursMm.detectedModels` when available.
 * Eliminates 100% of exterior white paper inside `+offsetMm` margins and star/heart bridge pockets!
 */
function resolveTrueZeroLoopsMm(cutPolyMm, allContoursMm = null, stickerIndex = -1) {
  if (Array.isArray(cutPolyMm?.baseLoopsMm) && cutPolyMm.baseLoopsMm.length > 0) {
    const validOuters = cutPolyMm.baseLoopsMm.filter((r) => Array.isArray(r) && r.length >= 3);
    if (validOuters.length > 0) {
      const validHoles = Array.isArray(cutPolyMm.baseHolesMm)
        ? cutPolyMm.baseHolesMm.filter((h) => Array.isArray(h) && h.length >= 3)
        : Array.isArray(cutPolyMm.holesMm)
          ? cutPolyMm.holesMm.filter((h) => Array.isArray(h) && h.length >= 3)
          : [];
      return { outerLoopsMm: validOuters, holeLoopsMm: validHoles, hasTrueZeroModel: true };
    }
  }

  const models = Array.isArray(allContoursMm?.detectedModels) ? allContoursMm.detectedModels : null;
  if (models && models.length > 0) {
    const mergedIds = Array.isArray(cutPolyMm?.mergedFrom) && cutPolyMm.mergedFrom.length > 0
      ? new Set(cutPolyMm.mergedFrom)
      : null;
    const targetGroupId = cutPolyMm?.groupId ?? cutPolyMm?.compIdx;
    const matchedModels = [];
    for (let m = 0; m < models.length; m++) {
      const mdl = models[m];
      if (!mdl || !Array.isArray(mdl.primaryOuterMm) || mdl.primaryOuterMm.length < 3) continue;
      const gId = mdl.groupId ?? m;
      if (mergedIds ? mergedIds.has(gId) : targetGroupId !== undefined && gId === targetGroupId) {
        matchedModels.push(mdl);
      }
    }
    if (matchedModels.length === 0 && stickerIndex >= 0 && models.length === allContoursMm.length && models[stickerIndex]?.primaryOuterMm?.length >= 3) {
      matchedModels.push(models[stickerIndex]);
    }
    if (matchedModels.length > 0) {
      const outers = [];
      const holes = [];
      for (const mdl of matchedModels) {
        outers.push(mdl.primaryOuterMm);
        if (Array.isArray(mdl.satelliteOutersMm)) {
          for (const sat of mdl.satelliteOutersMm) {
            if (Array.isArray(sat) && sat.length >= 3) outers.push(sat);
          }
        }
        if (Array.isArray(mdl.verifiedHolesMm)) {
          for (const hLoop of mdl.verifiedHolesMm) {
            if (Array.isArray(hLoop) && hLoop.length >= 3) holes.push(hLoop);
          }
        }
      }
      return { outerLoopsMm: outers, holeLoopsMm: holes, hasTrueZeroModel: true };
    }
  }

  const fallbackOuters = Array.isArray(cutPolyMm) && cutPolyMm.length >= 3 ? [cutPolyMm] : [];
  const fallbackHoles = Array.isArray(cutPolyMm?.holesMm)
    ? cutPolyMm.holesMm.filter((h) => Array.isArray(h) && h.length >= 3)
    : [];
  return { outerLoopsMm: fallbackOuters, holeLoopsMm: fallbackHoles, hasTrueZeroModel: false };
}

/**
 * Sample the perimeter colors right at the true 0mm artwork (or CUT) boundary & apply 7-tap tangential Gaussian smoothing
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

  // Always sample inward from the true 0mm primary silhouette when available (never from an outward +offsetMm loop floating in white paper!)
  const probePolyMm =
    Array.isArray(cutPolyMm?.baseLoopsMm) && Array.isArray(cutPolyMm.baseLoopsMm[0]) && cutPolyMm.baseLoopsMm[0].length >= 3
      ? cutPolyMm.baseLoopsMm[0]
      : cutPolyMm;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of probePolyMm) {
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

  const ctx = sourceCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { isWhiteBorder: false, medianColor: fallbackHex, ringPoints: [], ringColors: [] };
  }
  const data = ctx.getImageData(bx0, by0, bw, bh).data;
  const ringPoints = resampleClosedPolyMm(probePolyMm, Math.min(220, Math.max(72, probePolyMm.length)));
  const { nx, ny } = computeInwardNormalsMm(ringPoints);
  const m = ringPoints.length;

  const onePxMm = 1 / Math.max(1, Math.min(pxPerMmX, pxPerMmY));
  const isVectorDie = cutPolyMm?.provenance === 'VECTOR_ORIGINAL' || cutPolyMm?.provenance === 'VECTOR_TRANSFORMED';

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

    let picked = null;
    let firstOpaqueIdx = -1;
    let firstOpaqueRgb = null;
    let sawDarkHairlineAtEdge = false;
    let sawWhiteBehindEdge = false;
    let whiteStepsConfirmed = 0;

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
          whiteStepsConfirmed++;
          continue;
        }
        if (isDarkHairlinePx) {
          sawDarkHairlineAtEdge = true;
          continue;
        }
        picked = [r, g, b];
        break;
      } else if (whiteStepsConfirmed > 0) {
        if (isWhitePx) {
          whiteStepsConfirmed++;
          if (whiteStepsConfirmed >= 2) {
            sawWhiteBehindEdge = true;
            break;
          }
        } else {
          picked = [r, g, b];
          break;
        }
      } else if (sawDarkHairlineAtEdge) {
        if (isWhitePx) {
          whiteStepsConfirmed++;
          if (whiteStepsConfirmed >= 2 || di === nearRimDepths.length - 1) {
            sawWhiteBehindEdge = true;
            break;
          }
          continue;
        }
        if (!isDarkHairlinePx) {
          picked = [r, g, b];
          break;
        }
      }
    }

    if (!sawWhiteBehindEdge && whiteStepsConfirmed >= 1 && !picked) {
      sawWhiteBehindEdge = true;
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
  if (
    totalValid === 0 ||
    whiteCount / totalValid >= 0.82 ||
    (deepValidHits > 0 && deepWhiteMoatHits / deepValidHits >= 0.82)
  ) {
    return { isWhiteBorder: true, medianColor: '#ffffff', ringPoints, ringColors: [] };
  }

  const sampledColors = rawRgb.slice();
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
    ringColors[i] = rgbToHexStr(sr / denom, sg / denom, sb / denom);
  }

  let medianColor = '#ffffff';
  if (whiteCount >= coloredCount) {
    medianColor = '#ffffff';
  } else if (rs.length > 0) {
    rs.sort((a, b) => a - b);
    gs.sort((a, b) => a - b);
    bs.sort((a, b) => a - b);
    const mid = Math.floor(rs.length / 2);
    medianColor = rgbToHexStr(rs[mid], gs[mid], bs[mid]);
  }

  return { isWhiteBorder: false, medianColor, ringPoints, ringColors, sampledColors, normals: { nx, ny } };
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
 * Scanline fill one or more outer rings (with optional holes via even-odd parity) into a 0/1 mask of size `bw x bh`.
 */
function rasterizeMultiRingsMaskLocal(outerPtsList, holePtsList, bw, bh) {
  const mask = new Uint8Array(bw * bh);
  const rings = [...(outerPtsList || []), ...(holePtsList || [])].filter((r) => r && r.length >= 3);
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

function rasterizeContourMaskLocal(outerPts, holePtsList, bw, bh) {
  return rasterizeMultiRingsMaskLocal(outerPts ? [outerPts] : [], holePtsList, bw, bh);
}

/**
 * Exact 2-pass Felzenszwalb-Huttenlocher 2D squared Euclidean distance transform to a 0/1 `seedMask` in O(bw * bh).
 */
function computeUnsignedDistSqToMask(seedMask, bw, bh) {
  const total = bw * bh;
  const INF = 1e12;
  const colDist2 = new Float64Array(total);
  let anySeed = false;

  for (let x = 0; x < bw; x++) {
    let lastSeedY = -1;
    for (let y = 0; y < bh; y++) {
      const p = y * bw + x;
      if (seedMask[p]) {
        anySeed = true;
        lastSeedY = y;
        colDist2[p] = 0;
      } else if (lastSeedY >= 0) {
        const dy = y - lastSeedY;
        colDist2[p] = dy * dy;
      } else {
        colDist2[p] = INF;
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
        if (d2 < colDist2[p]) colDist2[p] = d2;
      }
    }
  }

  const outDistSq = new Float32Array(total);
  if (!anySeed) {
    outDistSq.fill(INF);
    return outDistSq;
  }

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
        if (s <= z[k]) k--;
        else break;
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = INF;
    }
    if (k < 0) {
      for (let x = 0; x < bw; x++) outDistSq[row + x] = INF;
      continue;
    }
    let idx = 0;
    for (let x = 0; x < bw; x++) {
      while (z[idx + 1] < x) idx++;
      const sx = v[idx];
      const dx = x - sx;
      outDistSq[row + x] = dx * dx + colDist2[row + sx];
    }
  }
  return outDistSq;
}

/**
 * Exact 2-pass Felzenszwalb-Huttenlocher 2D Nearest-Seed Euclidean Voronoi extension.
 * Given an RGBA buffer (`bw x bh`) and a 0/1 `seedMask`, fills EVERY pixel `(x, y)` in `outRgba`
 * with the EXACT RGB color of the closest seed pixel in 2D Euclidean distance in O(bw * bh) time.
 * Produces crisp per-pixel multi-color bleed extension (zero 6mm stair-steps, zero radial gaps)
 * for BOTH outward bleed AND inward hole bleed simultaneously!
 */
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

function isDarkOutlineRgb(r, g, b) {
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
  const saturation = Math.max(r, g, b) - Math.min(r, g, b);
  return (luminance < 60 && saturation <= 22) || (luminance < 36 && saturation <= 46);
}

function sampleBehindOutline(source, artworkMask, edge, width, height, inward, pxPerMm) {
  const x = edge % width;
  const y = Math.floor(edge / width);
  const [dx, dy] = inward;
  const limit = Math.max(4, Math.ceil(1.5 * pxPerMm));
  const confirmationDepth = Math.max(2, Math.round(0.32 * pxPerMm));
  const edgeOffset = edge * 4;
  let sawOutline = isDarkOutlineRgb(source[edgeOffset], source[edgeOffset + 1], source[edgeOffset + 2]);
  let firstFill = -1;

  for (let depth = 1; depth <= limit + confirmationDepth; depth++) {
    const sx = Math.round(x + dx * depth);
    const sy = Math.round(y + dy * depth);
    if (sx < 0 || sx >= width || sy < 0 || sy >= height) break;
    const sample = sy * width + sx;
    if (!artworkMask[sample]) break;
    const offset = sample * 4;
    const r = source[offset], g = source[offset + 1], b = source[offset + 2];
    if (isDarkOutlineRgb(r, g, b)) {
      sawOutline = true;
      firstFill = -1;
      continue;
    }
    if (firstFill < 0 && depth > limit) break;
    if (firstFill < 0) firstFill = depth;
    if (depth - firstFill >= confirmationDepth) return sawOutline ? sample : -1;
  }
  return -1;
}

/**
 * Build a local per-pixel Multi-Zone Harmonic & Structure-Tensor Bleed RGBA canvas for a single sticker's ROI:
 *  1) True 0mm Silhouette Seed Mask (`resolveTrueZeroLoopsMm`): excludes 100% of exterior white paper inside
 *     `+offsetMm` margins, concave valleys, and floating star/heart bridge pockets while preserving 100% of
 *     interior white artwork (Panda face, Astronaut helmet, Cat paws & text).
 *  2) Neighbor Sticker Voronoi Midline Ownership (`neighborMask` + `neighborDistSq`): prevents neighbor ink leaks
 *     and stops outward bleed cleanly at the exact geometric Voronoi bisector between neighboring stickers on shared sheets.
 *  3) 3-Ray Normal Fan Cartoon Outline Penetration + Geodesic Rim Bridging + Multi-Shell Harmonic Diffusion:
 *     penetrates up to ~1.45mm dark comic outlines into each local region's true interior color (orange fur, royal-blue
 *     galaxy, green bamboo, gold ingots, red hearts, yellow stars) and diffuses smoothly without radial barcode rays,
 *     while keeping pure solid-black silhouettes (`TC-09`) 100% solid black and geometric 45° stripes razor-sharp.
 *  4) White-Paper Un-Matting on the 1-2px 0mm artwork edge: converts `alpha * Ink + (1 - alpha) * WhitePaper` into
 *     `alpha * Ink + (1 - alpha) * BleedColor` so zero gray/white JPEG halo ever appears at the artwork-to-bleed junction.
 */
function buildPerPixelBleedPatchCanvas(
  rawCanvas,
  cutPolyMm,
  clipPolyMm,
  sizeMm,
  {
    isVectorDie = false,
    maxReachMm = null,
    transparentCanvas = null,
    allContoursMm = null,
    stickerIndex = -1,
    bleedDepthMm = 1.75,
  } = {}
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

  let transData = null;
  if (
    transparentCanvas &&
    transparentCanvas !== rawCanvas &&
    transparentCanvas.width === w &&
    transparentCanvas.height === h &&
    typeof transparentCanvas.getContext === 'function'
  ) {
    const tCtx = transparentCanvas.getContext('2d', { willReadFrequently: true });
    if (tCtx) {
      const tRect = tCtx.getImageData(ix0, iy0, iw, ih).data;
      transData = new Uint8ClampedArray(total * 4);
      for (let y = 0; y < ih; y++) {
        const srcStart = y * iw * 4;
        const dstStart = ((y + offY) * bw + offX) * 4;
        transData.set(tRect.subarray(srcStart, srcStart + iw * 4), dstStart);
      }
    }
  }

  // Resolve true 0mm artwork silhouette (`outerLoopsMm` + `holeLoopsMm`) vs outer `cutPolyMm`
  const trueZero = resolveTrueZeroLoopsMm(cutPolyMm, allContoursMm, stickerIndex);
  const zeroOutersLocal = trueZero.outerLoopsMm.map((r) => flattenPolyToLocalPx(r, bx0, by0, pxPerMmX, pxPerMmY));
  const zeroHolesLocal = trueZero.holeLoopsMm.map((hp) => flattenPolyToLocalPx(hp, bx0, by0, pxPerMmX, pxPerMmY));
  const artMask = rasterizeMultiRingsMaskLocal(zeroOutersLocal, zeroHolesLocal, bw, bh);

  const holeOnlyMask =
    zeroHolesLocal.length > 0 ? rasterizeMultiRingsMaskLocal(zeroHolesLocal, [], bw, bh) : null;

  // Rasterize neighbor stickers' 0mm silhouettes inside ROI so neighbor ink NEVER leaks and shared sheets clip at Voronoi midline
  let neighborMask = null;
  let hasNeighbors = false;
  if (Array.isArray(allContoursMm) && allContoursMm.length > 1 && stickerIndex >= 0) {
    const nbOuters = [];
    const nbHoles = [];
    const roiMinXmm = bx0 / pxPerMmX - 0.5;
    const roiMaxXmm = bx1 / pxPerMmX + 0.5;
    const roiMinYmm = by0 / pxPerMmY - 0.5;
    const roiMaxYmm = by1 / pxPerMmY + 0.5;
    for (let j = 0; j < allContoursMm.length; j++) {
      if (j === stickerIndex) continue;
      const nbCut = allContoursMm[j];
      if (!Array.isArray(nbCut) || nbCut.length < 3) continue;
      let nx0 = Infinity, ny0 = Infinity, nx1 = -Infinity, ny1 = -Infinity;
      for (const [x, y] of nbCut) {
        if (x < nx0) nx0 = x;
        if (y < ny0) ny0 = y;
        if (x > nx1) nx1 = x;
        if (y > ny1) ny1 = y;
      }
      if (nx1 < roiMinXmm || nx0 > roiMaxXmm || ny1 < roiMinYmm || ny0 > roiMaxYmm) continue;
      const nbZero = resolveTrueZeroLoopsMm(nbCut, allContoursMm, j);
      for (const r of nbZero.outerLoopsMm) nbOuters.push(flattenPolyToLocalPx(r, bx0, by0, pxPerMmX, pxPerMmY));
      for (const hp of nbZero.holeLoopsMm) nbHoles.push(flattenPolyToLocalPx(hp, bx0, by0, pxPerMmX, pxPerMmY));
    }
    if (nbOuters.length > 0) {
      neighborMask = rasterizeMultiRingsMaskLocal(nbOuters, nbHoles, bw, bh);
      for (let p = 0; p < total; p++) {
        if (neighborMask[p]) {
          hasNeighbors = true;
          artMask[p] = 0;
        }
      }
    }
  }

  let hasAlphaPixels = false;
  const rawTotal = iw * ih;
  const aStride = Math.max(1, Math.floor(rawTotal / 2000));
  for (let p = 0; p < rawTotal; p += aStride) {
    if (rawRect[p * 4 + 3] < 200) {
      hasAlphaPixels = true;
      break;
    }
  }

  // Build foreground seed mask strictly inside 0mm `artMask` (excluding exterior paper fringes!)
  const fgMask = new Uint8Array(total);
  let fgCount = 0;
  for (let y = offY; y < offY + ih; y++) {
    const row = y * bw;
    for (let x = offX; x < offX + iw; x++) {
      const p = row + x;
      if (!artMask[p]) continue;
      const i4 = p * 4;
      const a = srcData[i4 + 3];
      if (hasAlphaPixels) {
        if (a < 215) continue;
      } else if (!trueZero.hasTrueZeroModel && transData) {
        if (transData[i4 + 3] < 180) continue;
      } else {
        // True 0mm silhouette on opaque white-BG image: strip any residual white paper pixel right on the 1px sub-pixel boundary
        const touchesOut =
          x === 0 ||
          x + 1 === bw ||
          y === 0 ||
          y + 1 === bh ||
          !artMask[p - 1] ||
          !artMask[p + 1] ||
          !artMask[p - bw] ||
          !artMask[p + bw];
        if (touchesOut) {
          const r = srcData[i4], g = srcData[i4 + 1], b = srcData[i4 + 2];
          const sat = Math.max(r, g, b) - Math.min(r, g, b);
          if ((transData && transData[i4 + 3] === 0) || (r >= 238 && g >= 238 && b >= 238 && sat <= 14)) {
            continue;
          }
        }
      }
      fgMask[p] = 1;
      fgCount++;
    }
  }
  if (fgCount < 9) return null;

  // Erode inward by 1-2px (or ~0.35mm on vector die-lines) so anti-alias halo / die stroke is excluded from seeds,
  // preserving flush canvas-border pixels (`TC-16`) AND rescuing thin <=4px colored speed-lines/star-tips!
  const erodePasses = isVectorDie
    ? Math.max(2, Math.min(5, Math.round(0.35 * pxPerMm)))
    : pxPerMm >= 8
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

  // Thin-feature rescue: ensure thin 2-3px colored ornaments (e.g. Sports Car red speed streaks) never erode to 0 seeds
  for (let y = Math.max(2, offY); y < Math.min(bh - 2, offY + ih); y++) {
    const row = y * bw;
    for (let x = Math.max(2, offX); x < Math.min(bw - 2, offX + iw); x++) {
      const p = row + x;
      if (!fgMask[p] || curSeed[p]) continue;
      let hasNearSeed = false;
      for (let dy = -2; dy <= 2 && !hasNearSeed; dy++) {
        const nr = (y + dy) * bw;
        for (let dx = -2; dx <= 2; dx++) {
          if (curSeed[nr + x + dx]) {
            hasNearSeed = true;
            break;
          }
        }
      }
      if (!hasNearSeed) {
        const i4 = p * 4;
        const r = srcData[i4], g = srcData[i4 + 1], b = srcData[i4 + 2], a = srcData[i4 + 3];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const sat = Math.max(r, g, b) - Math.min(r, g, b);
        if (a >= 200 && !(lum >= 225 && sat <= 22)) {
          curSeed[p] = 1;
        }
      }
    }
  }

  // Initialize `seedRgba` using white-defringed `transData` RGB on transparent PNG edges where available
  const seedRgba = new Uint8ClampedArray(srcData);
  if (hasAlphaPixels && transData) {
    for (let p = 0; p < total; p++) {
      if (!curSeed[p]) continue;
      const i4 = p * 4;
      if (transData[i4 + 3] >= 180) {
        seedRgba[i4] = transData[i4];
        seedRgba[i4 + 1] = transData[i4 + 1];
        seedRgba[i4 + 2] = transData[i4 + 2];
      }
    }
  }

  // Build 2-pass smoothed indicator field of `curSeed` so central differences yield noise-free inward unit normals `(ux, uy)`
  let smoothSeed = new Float32Array(total);
  for (let p = 0; p < total; p++) smoothSeed[p] = curSeed[p] ? 1.0 : 0.0;
  for (let pass = 0; pass < 2; pass++) {
    const nxt = new Float32Array(total);
    for (let y = 1; y < bh - 1; y++) {
      const r0 = (y - 1) * bw, r1 = y * bw, r2 = (y + 1) * bw;
      for (let x = 1; x < bw - 1; x++) {
        nxt[r1 + x] =
          (smoothSeed[r0 + x - 1] + 2 * smoothSeed[r0 + x] + smoothSeed[r0 + x + 1] +
            2 * smoothSeed[r1 + x - 1] + 4 * smoothSeed[r1 + x] + 2 * smoothSeed[r1 + x + 1] +
            smoothSeed[r2 + x - 1] + 2 * smoothSeed[r2 + x] + smoothSeed[r2 + x + 1]) *
          0.0625;
      }
    }
    smoothSeed = nxt;
  }

  const getInwardNormalAt = (x, y) => {
    const xm = Math.max(0, x - 2), xp = Math.min(bw - 1, x + 2);
    const ym = Math.max(0, y - 2), yp = Math.min(bh - 1, y + 2);
    let gx = smoothSeed[y * bw + xp] - smoothSeed[y * bw + xm];
    let gy = smoothSeed[yp * bw + x] - smoothSeed[ym * bw + x];
    let len = Math.hypot(gx, gy);
    if (len < 1e-4) {
      const xm1 = Math.max(0, x - 1), xp1 = Math.min(bw - 1, x + 1);
      const ym1 = Math.max(0, y - 1), yp1 = Math.min(bh - 1, y + 1);
      gx = smoothSeed[y * bw + xp1] - smoothSeed[y * bw + xm1];
      gy = smoothSeed[yp1 * bw + x] - smoothSeed[ym1 * bw + x];
      len = Math.hypot(gx, gy) || 1;
    }
    return [gx / len, gy / len];
  };

  // Identify 2px outer rim band (`rimBand`) of `curSeed`
  const outerRim1Px = new Uint8Array(total);
  const rimBand = new Uint8Array(total);
  const rimIndices = [];
  for (let y = 1; y < bh - 1; y++) {
    const row = y * bw;
    for (let x = 1; x < bw - 1; x++) {
      const p = row + x;
      if (!curSeed[p]) continue;
      if (!curSeed[p - 1] || !curSeed[p + 1] || !curSeed[p - bw] || !curSeed[p + bw]) {
        outerRim1Px[p] = 1;
        rimBand[p] = 1;
        rimIndices.push(p);
      }
    }
  }
  for (let idx = 0; idx < rimIndices.length; idx++) {
    const p = rimIndices[idx];
    const nbrs = [p - 1, p + 1, p - bw, p + bw];
    for (let k = 0; k < 4; k++) {
      const np = nbrs[k];
      if (np >= 0 && np < total && curSeed[np] && !rimBand[np]) {
        rimBand[np] = 1;
      }
    }
  }

  const allRimList = [];
  for (let p = 0; p < total; p++) {
    if (rimBand[p]) allRimList.push(p);
  }

  // 1) Check true all-around White-Bordered Die-Cut Sticker (`>= 78%` of ENTIRE perimeter has continuous white moat)
  let whiteBorderConfirmed = 0;
  for (let idx = 0; idx < rimIndices.length; idx++) {
    const p = rimIndices[idx];
    const x = p % bw;
    const y = (p - x) / bw;
    const i4 = p * 4;
    const r = seedRgba[i4], g = seedRgba[i4 + 1], b = seedRgba[i4 + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    const [ux, uy] = getInwardNormalAt(x, y);

    const checkWhiteAtDepth = (dPx) => {
      const sx = Math.round(x + ux * dPx);
      const sy = Math.round(y + uy * dPx);
      if (sx < 0 || sy < 0 || sx >= bw || sy >= bh || !curSeed[sy * bw + sx]) return false;
      const ni = (sy * bw + sx) * 4;
      const nr = seedRgba[ni], ng = seedRgba[ni + 1], nb = seedRgba[ni + 2];
      return nr >= 234 && ng >= 234 && nb >= 234 && Math.max(nr, ng, nb) - Math.min(nr, ng, nb) <= 18;
    };

    if (r >= 234 && g >= 234 && b >= 234 && sat <= 18 && checkWhiteAtDepth(2.5)) {
      whiteBorderConfirmed++;
    } else if (lum < 185 && sat <= 36 && checkWhiteAtDepth(3.0) && checkWhiteAtDepth(5.5)) {
      whiteBorderConfirmed++;
    }
  }

  const isTrueWhiteBorderSticker =
    rimIndices.length >= 20 && whiteBorderConfirmed / rimIndices.length >= 0.78;

  let isCartoonOutlined = false;

  if (isTrueWhiteBorderSticker) {
    for (let idx = 0; idx < allRimList.length; idx++) {
      const p = allRimList[idx];
      const i4 = p * 4;
      const r = seedRgba[i4], g = seedRgba[i4 + 1], b = seedRgba[i4 + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (lum < 235 && sat <= 36) {
        seedRgba[i4] = 255;
        seedRgba[i4 + 1] = 255;
        seedRgba[i4 + 2] = 255;
      }
    }
  } else if (allRimList.length >= 12) {
    // 2) Multi-Zone Cartoon Dark-Lineart Penetration (3-Ray Fan up to ~2.35mm) + Full-Perimeter Harmonic Bridging
    const maxOutlinePx = Math.max(8, Math.min(34, Math.round(2.35 * pxPerMm)));
    const SIN26 = 0.438371;
    const COS26 = 0.898794;

    // rimState: 0 = unresolved dark outline/shadow, 1 = white fur/lid/square zone, 2 = resolved chromatic color
    const rimState = new Uint8Array(total);
    const rimR = new Float32Array(total);
    const rimG = new Float32Array(total);
    const rimB = new Float32Array(total);

    let darkRimCount = 0;
    let chromaticHits = 0;

    for (let idx = 0; idx < allRimList.length; idx++) {
      const p = allRimList[idx];
      const x = p % bw;
      const y = (p - x) / bw;
      const i4 = p * 4;
      const r = seedRgba[i4], g = seedRgba[i4 + 1], b = seedRgba[i4 + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);

      const isAchromaticDarkOrGray = sat < 28 && lum < 212;
      const isDarkOutline = (lum < 84 && sat <= 46) || (lum < 52 && sat <= 65) || isAchromaticDarkOrGray;
      if (!isDarkOutline) {
        if (lum >= 212 && sat < 26) {
          // Neutral white touching rim directly (e.g. white fur or checkered-flag white square) -> harmonize via state 1
          rimState[p] = 1;
          rimR[p] = 246;
          rimG[p] = 247;
          rimB[p] = 250;
        } else {
          rimState[p] = 2;
          rimR[p] = r;
          rimG[p] = g;
          rimB[p] = b;
        }
        continue;
      }

      if (lum < 84) darkRimCount++;
      const [ux, uy] = getInwardNormalAt(x, y);
      const fan = [
        [ux, uy],
        [ux * COS26 - uy * SIN26, ux * SIN26 + uy * COS26],
        [ux * COS26 + uy * SIN26, -ux * SIN26 + uy * COS26],
      ];

      let bestScore = -1;
      let bestCol = null;
      let sawWhiteFurBehind = false;

      for (let f = 0; f < 3; f++) {
        const rx = fan[f][0];
        const ry = fan[f][1];
        for (let d = 1.5; d <= maxOutlinePx; d += 1.0) {
          const sx = Math.round(x + rx * d);
          const sy = Math.round(y + ry * d);
          if (sx < 0 || sy < 0 || sx >= bw || sy >= bh) break;
          const np = sy * bw + sx;
          if (!curSeed[np]) break;
          const ni = np * 4;
          const nr = seedRgba[ni], ng = seedRgba[ni + 1], nb = seedRgba[ni + 2];
          const nLum = 0.299 * nr + 0.587 * ng + 0.114 * nb;
          const nSat = Math.max(nr, ng, nb) - Math.min(nr, ng, nb);

          const isChromaticFill =
            (nSat >= 32 && nLum >= 30) ||
            (nLum >= 135 && nSat >= 22);

          if (isChromaticFill) {
            // Step 1.25px deeper if still inside curSeed & non-dark so we skip dark-to-color anti-aliasing
            let pr = nr, pg = ng, pb = nb, pSat = nSat;
            const dx2 = Math.round(x + rx * (d + 1.25));
            const dy2 = Math.round(y + ry * (d + 1.25));
            if (dx2 >= 0 && dy2 >= 0 && dx2 < bw && dy2 < bh && curSeed[dy2 * bw + dx2]) {
              const ni2 = (dy2 * bw + dx2) * 4;
              const nr2 = seedRgba[ni2], ng2 = seedRgba[ni2 + 1], nb2 = seedRgba[ni2 + 2];
              const nLum2 = 0.299 * nr2 + 0.587 * ng2 + 0.114 * nb2;
              const nSat2 = Math.max(nr2, ng2, nb2) - Math.min(nr2, ng2, nb2);
              if (nLum2 >= 34 && (nSat2 >= 14 || nLum2 >= nLum)) {
                pr = nr2;
                pg = ng2;
                pb = nb2;
                pSat = nSat2;
              }
            }
            const rayBias = f === 0 ? 1.12 : 1.0;
            const score = ((pSat + 35) / (1 + d * 0.18)) * rayBias;
            if (score > bestScore) {
              bestScore = score;
              bestCol = [pr, pg, pb];
            }
            break;
          }

          if (nLum >= 216 && nSat < 18 && d <= Math.min(16, maxOutlinePx * 0.82)) {
            // Confirm white fur/lid is at least ~1.5px thick (not a 1px specular speck)
            const wx2 = Math.round(x + rx * (d + 1.5));
            const wy2 = Math.round(y + ry * (d + 1.5));
            if (wx2 >= 0 && wy2 >= 0 && wx2 < bw && wy2 < bh && curSeed[wy2 * bw + wx2]) {
              const wi2 = (wy2 * bw + wx2) * 4;
              const wl2 = 0.299 * seedRgba[wi2] + 0.587 * seedRgba[wi2 + 1] + 0.114 * seedRgba[wi2 + 2];
              if (wl2 >= 205) sawWhiteFurBehind = true;
            }
            break;
          }
        }
      }

      if (bestCol) {
        rimState[p] = 2;
        rimR[p] = bestCol[0];
        rimG[p] = bestCol[1];
        rimB[p] = bestCol[2];
        chromaticHits++;
      } else if (sawWhiteFurBehind) {
        rimState[p] = 1;
        rimR[p] = 246;
        rimG[p] = 247;
        rimB[p] = 250;
      } else {
        rimR[p] = r;
        rimG[p] = g;
        rimB[p] = b;
      }
    }

    // Strict comic-outlined detection: true cartoon outlines hide interior chromatic regions behind dark lineart
    // (`>= 18%` of dark rim pixels), whereas solid black silhouettes (`TC-09`) and Black Penguin (`< 5%`) stay false.
    isCartoonOutlined = chromaticHits >= Math.max(8, darkRimCount * 0.18);

    if (isCartoonOutlined) {
      // Full-Perimeter Geodesic Harmonic Bridging along `rimBand`:
      // Propagates nearest chromatic anchors across thick dark shadows (bumper shadow, hoodie folds, ear tips)
      // and white-fur/checkered-flag segments so ZERO jet-black vs stark-white radial zebra spokes remain!
      const bridgePasses = Math.max(160, Math.min(440, Math.round(25.0 * pxPerMm)));
      const diffusedChromatic = new Uint8Array(total);
      const diffR = new Float32Array(total);
      const diffG = new Float32Array(total);
      const diffB = new Float32Array(total);
      let meanCr = 0, meanCg = 0, meanCb = 0, chromSeedCount = 0;

      for (let idx = 0; idx < allRimList.length; idx++) {
        const p = allRimList[idx];
        if (rimState[p] === 2) {
          diffusedChromatic[p] = 1;
          diffR[p] = rimR[p];
          diffG[p] = rimG[p];
          diffB[p] = rimB[p];
          meanCr += rimR[p];
          meanCg += rimG[p];
          meanCb += rimB[p];
          chromSeedCount++;
        }
      }
      if (chromSeedCount > 0) {
        meanCr /= chromSeedCount;
        meanCg /= chromSeedCount;
        meanCb /= chromSeedCount;
      } else {
        meanCr = 238;
        meanCg = 240;
        meanCb = 244;
      }

      const nearFadeStartPx = Math.max(18, 3.0 * pxPerMm);
      const nearFadeSpanPx = Math.max(36, 9.5 * pxPerMm);

      for (let pass = 0; pass < bridgePasses; pass++) {
        const newlyFilled = [];
        for (let idx = 0; idx < allRimList.length; idx++) {
          const p = allRimList[idx];
          if (diffusedChromatic[p]) continue;
          const x = p % bw;
          const y = (p - x) / bw;
          let sr = 0, sg = 0, sb = 0, cnt = 0;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = y + dy;
            if (ny < 0 || ny >= bh) continue;
            const nRow = ny * bw;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const nx = x + dx;
              if (nx < 0 || nx >= bw) continue;
              const np = nRow + nx;
              if (rimBand[np] && diffusedChromatic[np]) {
                sr += diffR[np];
                sg += diffG[np];
                sb += diffB[np];
                cnt++;
              }
            }
          }
          if (cnt > 0) {
            newlyFilled.push([p, sr / cnt, sg / cnt, sb / cnt, pass]);
          }
        }
        if (newlyFilled.length === 0) break;
        for (let k = 0; k < newlyFilled.length; k++) {
          const [p, nr, ng, nb, distStep] = newlyFilled[k];
          diffusedChromatic[p] = 1;
          diffR[p] = nr;
          diffG[p] = ng;
          diffB[p] = nb;

          // Within ~3mm of chromatic art: 100% pure bridged chromatic color.
          // Far inside pure B&W zones (e.g. Panda ears/forehead, checkered flag tip): converge both black & white
          // smoothly to a unified soft pastel pearl tint so zero dark-vs-white wedges occur.
          const farPearlMix = Math.min(0.68, Math.max(0, (distStep - nearFadeStartPx) / nearFadeSpanPx));
          const cr = nr * (1 - farPearlMix) + 236 * farPearlMix;
          const cg = ng * (1 - farPearlMix) + 239 * farPearlMix;
          const cb = nb * (1 - farPearlMix) + 244 * farPearlMix;

          if (rimState[p] === 0) {
            rimR[p] = cr;
            rimG[p] = cg;
            rimB[p] = cb;
            rimState[p] = 2;
          } else if (rimState[p] === 1) {
            const wChrom = Math.max(0.30, 0.68 * Math.exp(-distStep / Math.max(14, 2.8 * pxPerMm)));
            rimR[p] = cr * wChrom + 246 * (1 - wChrom);
            rimG[p] = cg * wChrom + 248 * (1 - wChrom);
            rimB[p] = cb * wChrom + 251 * (1 - wChrom);
          }
        }
      }

      // Fallback for any disconnected rim island without direct chromatic contact
      for (let idx = 0; idx < allRimList.length; idx++) {
        const p = allRimList[idx];
        if (!diffusedChromatic[p]) {
          const w = rimState[p] === 1 ? 0.35 : 0.75;
          rimR[p] = meanCr * w + 244 * (1 - w);
          rimG[p] = meanCg * w + 246 * (1 - w);
          rimB[p] = meanCb * w + 250 * (1 - w);
        }
      }

      // Tangential Graph Smoothing along `rimBand` (22 passes): creates silky continuous perimeter color transitions
      let curR = rimR;
      let curG = rimG;
      let curB = rimB;
      for (let pass = 0; pass < 22; pass++) {
        const nxtR = new Float32Array(curR);
        const nxtG = new Float32Array(curG);
        const nxtB = new Float32Array(curB);
        for (let idx = 0; idx < allRimList.length; idx++) {
          const p = allRimList[idx];
          const x = p % bw;
          const y = (p - x) / bw;
          let sr = curR[p] * 2, sg = curG[p] * 2, sb = curB[p] * 2, wAcc = 2;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = y + dy;
            if (ny < 0 || ny >= bh) continue;
            const nRow = ny * bw;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const nx = x + dx;
              if (nx < 0 || nx >= bw) continue;
              const np = nRow + nx;
              if (!rimBand[np]) continue;
              sr += curR[np];
              sg += curG[np];
              sb += curB[np];
              wAcc += 1;
            }
          }
          nxtR[p] = sr / wAcc;
          nxtG[p] = sg / wAcc;
          nxtB[p] = sb / wAcc;
        }
        curR = nxtR;
        curG = nxtG;
        curB = nxtB;
      }

      for (let idx = 0; idx < allRimList.length; idx++) {
        const p = allRimList[idx];
        const i4 = p * 4;
        seedRgba[i4] = Math.round(curR[p]);
        seedRgba[i4 + 1] = Math.round(curG[p]);
        seedRgba[i4 + 2] = Math.round(curB[p]);
      }
    }
  }

  // 3x3 median rim denoiser for non-cartoon geometric/photo stickers (removes isolated 1px anti-alias specks)
  const denoisedSrc = new Uint8ClampedArray(seedRgba);
  if (!isCartoonOutlined) {
    const rBuf = new Uint8Array(9);
    const gBuf = new Uint8Array(9);
    const bBuf = new Uint8Array(9);
    for (let idx = 0; idx < rimIndices.length; idx++) {
      const p = rimIndices[idx];
      const x = p % bw;
      const y = (p - x) / bw;
      if (x < 1 || y < 1 || x + 1 >= bw || y + 1 >= bh) continue;
      let cnt = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const nr = (y + dy) * bw;
        for (let dx = -1; dx <= 1; dx++) {
          const np = nr + x + dx;
          if (!curSeed[np]) continue;
          const ni = np * 4;
          rBuf[cnt] = seedRgba[ni];
          gBuf[cnt] = seedRgba[ni + 1];
          bBuf[cnt] = seedRgba[ni + 2];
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
  const nearestIdx = new Int32Array(total);
  nearestIdx.fill(-1);
  const extendedRgba = computeNearestSeedBleedRgba(denoisedSrc, curSeed, bw, bh, distSq, nearestIdx);

  const neighborDistSq =
    hasNeighbors && neighborMask ? computeUnsignedDistSqToMask(neighborMask, bw, bh) : null;

  const distField = new Float32Array(total);
  for (let p = 0; p < total; p++) {
    distField[p] = curSeed[p] ? 0 : Math.sqrt(distSq[p]);
  }

  const maxAlphaPx =
    Number.isFinite(Number(maxReachMm)) && Number(maxReachMm) > 0
      ? Number(maxReachMm) * pxPerMm
      : Infinity;
  const maxHoleBleedPx = Math.max(0.8, Number(bleedDepthMm) || 1.5) * pxPerMm;

  if (!isCartoonOutlined && !isTrueWhiteBorderSticker) {
    // Structure-Tensor Entry-Rim Directional Bleed Extrapolation for crisp geometric stripes & multi-color borders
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

    const strictInner = new Uint8Array(total);
    for (let y = 1; y < bh - 1; y++) {
      const row = y * bw;
      for (let x = 1; x < bw - 1; x++) {
        const p = row + x;
        if (
          curSeed[p] &&
          curSeed[p - 1] && curSeed[p + 1] && curSeed[p - bw] && curSeed[p + bw] &&
          curSeed[p - bw - 1] && curSeed[p - bw + 1] && curSeed[p + bw - 1] && curSeed[p + bw + 1]
        ) {
          strictInner[p] = 1;
        }
      }
    }

    const gxx = new Float32Array(total);
    const gyy = new Float32Array(total);
    const gxy = new Float32Array(total);
    for (let y = 2; y < bh - 2; y++) {
      const row = y * bw;
      for (let x = 2; x < bw - 2; x++) {
        const p = row + x;
        if (!strictInner[p]) continue;
        const iL = (p - 1) * 4, iR = (p + 1) * 4;
        const iU = (p - bw) * 4, iD = (p + bw) * 4;
        const rx = (denoisedSrc[iR] - denoisedSrc[iL]) * 0.5;
        const gx = (denoisedSrc[iR + 1] - denoisedSrc[iL + 1]) * 0.5;
        const bx = (denoisedSrc[iR + 2] - denoisedSrc[iL + 2]) * 0.5;
        const ry = (denoisedSrc[iD] - denoisedSrc[iU]) * 0.5;
        const gy = (denoisedSrc[iD + 1] - denoisedSrc[iU + 1]) * 0.5;
        const by = (denoisedSrc[iD + 2] - denoisedSrc[iU + 2]) * 0.5;
        gxx[p] = rx * rx + gx * gx + bx * bx;
        gyy[p] = ry * ry + gy * gy + by * by;
        gxy[p] = rx * ry + gx * gy + bx * by;
      }
    }

    const tensorWin = Math.max(5, Math.min(9, Math.round(pxPerMm * 0.65)));
    const sampleBilinearSeedRgb = (fx, fy, fallbackR, fallbackG, fallbackB) => {
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      if (x0 < 0 || y0 < 0 || x0 + 1 >= bw || y0 + 1 >= bh) return [fallbackR, fallbackG, fallbackB];
      const p00 = y0 * bw + x0, p10 = p00 + 1, p01 = p00 + bw, p11 = p01 + 1;
      if (!curSeed[p00] || !curSeed[p10] || !curSeed[p01] || !curSeed[p11]) {
        const rx = Math.min(bw - 1, Math.max(0, Math.round(fx)));
        const ry = Math.min(bh - 1, Math.max(0, Math.round(fy)));
        const rp = ry * bw + rx;
        if (!curSeed[rp]) return [fallbackR, fallbackG, fallbackB];
        const i4 = rp * 4;
        return [denoisedSrc[i4], denoisedSrc[i4 + 1], denoisedSrc[i4 + 2]];
      }
      const tx = fx - x0, ty = fy - y0;
      const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
      const i00 = p00 * 4, i10 = p10 * 4, i01 = p01 * 4, i11 = p11 * 4;
      return [
        Math.round(denoisedSrc[i00] * w00 + denoisedSrc[i10] * w10 + denoisedSrc[i01] * w01 + denoisedSrc[i11] * w11),
        Math.round(denoisedSrc[i00 + 1] * w00 + denoisedSrc[i10 + 1] * w10 + denoisedSrc[i01 + 1] * w01 + denoisedSrc[i11 + 1] * w11),
        Math.round(denoisedSrc[i00 + 2] * w00 + denoisedSrc[i10 + 2] * w10 + denoisedSrc[i01 + 2] * w01 + denoisedSrc[i11 + 2] * w11),
      ];
    };

    for (let y = 0; y < bh; y++) {
      const row = y * bw;
      for (let x = 0; x < bw; x++) {
        const p = row + x;
        if (curSeed[p]) continue;
        const d = distField[p];
        const dst4 = p * 4;
        if (d > maxAlphaPx + 1.0) {
          extendedRgba[dst4 + 3] = 0;
          continue;
        }
        const sp = nearestIdx[p];
        if (sp >= 0 && d >= 0.85) {
          const sx = sp % bw;
          const sy = (sp - sx) / bw;
          const s4 = sp * 4;
          const br = denoisedSrc[s4], bg = denoisedSrc[s4 + 1], bb = denoisedSrc[s4 + 2];

          let rimContrastSq = 0;
          let minRimR = br, maxRimR = br, minRimG = bg, maxRimG = bg, minRimB = bb, maxRimB = bb;
          const ry0 = Math.max(1, sy - 6), ry1 = Math.min(bh - 2, sy + 6);
          const rx0 = Math.max(1, sx - 6), rx1 = Math.min(bw - 2, sx + 6);
          for (let ny = ry0; ny <= ry1; ny += 2) {
            const nRow = ny * bw;
            for (let nx = rx0; nx <= rx1; nx += 2) {
              const np = nRow + nx;
              if (!outerRim1Px[np]) continue;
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

          if (rimContrastSq > 26 * 26) {
            const xm = Math.max(0, x - 2), xp = Math.min(bw - 1, x + 2);
            const ym = Math.max(0, y - 2), yp = Math.min(bh - 1, y + 2);
            const gx = -(smoothDist[row + xp] - smoothDist[row + xm]);
            const gy = -(smoothDist[yp * bw + x] - smoothDist[ym * bw + x]);
            const gLen = Math.hypot(gx, gy);
            const ux = gLen > 1e-3 ? gx / gLen : (sx - x) / d;
            const uy = gLen > 1e-3 ? gy / gLen : (sy - y) / d;

            let jxx = 0, jyy = 0, jxy = 0, jSamples = 0;
            const ty0 = Math.max(2, sy - tensorWin), ty1 = Math.min(bh - 3, sy + tensorWin);
            const tx0 = Math.max(2, sx - tensorWin), tx1 = Math.min(bw - 3, sx + tensorWin);
            for (let ny = ty0; ny <= ty1; ny++) {
              const nRow = ny * bw;
              for (let nx = tx0; nx <= tx1; nx++) {
                const np = nRow + nx;
                if (!strictInner[np]) continue;
                jxx += gxx[np];
                jyy += gyy[np];
                jxy += gxy[np];
                jSamples++;
              }
            }

            let rayX = ux, rayY = uy;
            if (jSamples >= 4) {
              const tr = jxx + jyy;
              const detDiff = Math.hypot(jxx - jyy, 2 * jxy);
              const lambda1 = 0.5 * (tr + detDiff);
              const coherence = detDiff / (tr + 120 * jSamples);
              if (lambda1 > 80 * jSamples && coherence >= 0.20) {
                const phi = 0.5 * Math.atan2(2 * jxy, jxx - jyy);
                let wx = -Math.sin(phi);
                let wy = Math.cos(phi);
                let dotIn = wx * ux + wy * uy;
                if (dotIn < 0) { wx = -wx; wy = -wy; dotIn = -dotIn; }
                if (dotIn >= 0.30) {
                  rayX = wx;
                  rayY = wy;
                } else {
                  const mix = dotIn / 0.30;
                  const mx = wx * mix + ux * (1 - mix);
                  const my = wy * mix + uy * (1 - mix);
                  const mLen = Math.hypot(mx, my) || 1;
                  rayX = mx / mLen;
                  rayY = my / mLen;
                }
              }
            }

            const maxRayDist = Math.min(Math.max(bw, bh), d * 3.6 + 6);
            const startT = Math.max(0.75, d * 0.7);
            let hitFound = false;
            let pr = br, pg = bg, pb = bb;
            for (let t = startT; t <= maxRayDist; t += 0.75) {
              const fx = x + rayX * t;
              const fy = y + rayY * t;
              const ix = Math.round(fx), iy = Math.round(fy);
              if (ix < 0 || iy < 0 || ix >= bw || iy >= bh) break;
              if (curSeed[iy * bw + ix]) {
                const dxDeep = fx + rayX * 1.25;
                const dyDeep = fy + rayY * 1.25;
                const ixD = Math.round(dxDeep), iyD = Math.round(dyDeep);
                const useDeep = ixD >= 0 && iyD >= 0 && ixD < bw && iyD < bh && curSeed[iyD * bw + ixD];
                const [qr, qg, qb] = sampleBilinearSeedRgb(useDeep ? dxDeep : fx, useDeep ? dyDeep : fy, br, bg, bb);
                if (
                  qr >= minRimR - 28 && qr <= maxRimR + 28 &&
                  qg >= minRimG - 28 && qg <= maxRimG + 28 &&
                  qb >= minRimB - 28 && qb <= maxRimB + 28
                ) {
                  pr = qr; pg = qg; pb = qb;
                }
                hitFound = true;
                break;
              }
            }
            if (!hitFound) {
              const fx = x + ux * (d + 1.25);
              const fy = y + uy * (d + 1.25);
              [pr, pg, pb] = sampleBilinearSeedRgb(fx, fy, br, bg, bb);
            }
            extendedRgba[dst4] = pr;
            extendedRgba[dst4 + 1] = pg;
            extendedRgba[dst4 + 2] = pb;
          }
        }
      }
    }

    // 1-Pass Edge-Preserving Bilateral Anti-Alias for geometric edges
    const snap = new Uint8ClampedArray(extendedRgba);
    for (let y = 1; y < bh - 1; y++) {
      const row = y * bw;
      for (let x = 1; x < bw - 1; x++) {
        const p = row + x;
        if (curSeed[p]) continue;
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
            if (dr * dr + dg * dg + db * db <= 32 * 32) {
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
  } else if (isCartoonOutlined) {
    // Keep the existing outline reconstruction where the original edge is antialiased or ambiguous.
    // A confirmed fill directly behind the outline provides a better local anchor before smoothing.
    const originalEdgeIdx = new Int32Array(total);
    computeNearestSeedBleedRgba(srcData, fgMask, bw, bh, null, originalEdgeIdx);
    const outlineFillByEdge = new Map();
    for (let p = 0; p < total; p++) {
      if (artMask[p] || neighborMask?.[p]) continue;
      const edge = originalEdgeIdx[p];
      const edgeOffset = edge * 4;
      const r = srcData[edgeOffset], g = srcData[edgeOffset + 1], b = srcData[edgeOffset + 2];
      if (!isDarkOutlineRgb(r, g, b) && 0.299 * r + 0.587 * g + 0.114 * b < 175) continue;

      let fill = outlineFillByEdge.get(edge);
      if (fill === undefined) {
        const x = edge % bw;
        const y = Math.floor(edge / bw);
        let dx = 0, dy = 0;
        const left = Math.max(0, x - 2), right = Math.min(bw - 1, x + 2);
        const top = Math.max(0, y - 2), bottom = Math.min(bh - 1, y + 2);
        for (let row = top; row <= bottom; row++) {
          dx += artMask[row * bw + right] - artMask[row * bw + left];
        }
        for (let col = left; col <= right; col++) {
          dy += artMask[bottom * bw + col] - artMask[top * bw + col];
        }
        const length = Math.hypot(dx, dy);
        const inward = length > 0 ? [dx / length, dy / length] : getInwardNormalAt(x, y);
        fill = sampleBehindOutline(srcData, fgMask, edge, bw, bh, inward, pxPerMm);
        outlineFillByEdge.set(edge, fill);
      }
      if (fill < 0) continue;
      const i4 = p * 4;
      const fillOffset = fill * 4;
      extendedRgba[i4] = srcData[fillOffset];
      extendedRgba[i4 + 1] = srcData[fillOffset + 1];
      extendedRgba[i4 + 2] = srcData[fillOffset + 2];
    }

    // Wide-Radius 2-Pass Separable Harmonic Shell Diffusion across outward bleed (`!curSeed` + harmonized `rimBand` only,
    // strictly excluding unharmonized interior lineart deeper inside `curSeed`!). Eliminates 100% of Voronoi radial rays.
    const blurRad = Math.max(3, Math.min(14, Math.round(0.8 * pxPerMm)));
    const validBleedSample = new Uint8Array(total);
    let srBuf = new Float32Array(total);
    let sgBuf = new Float32Array(total);
    let sbBuf = new Float32Array(total);
    for (let p = 0; p < total; p++) {
      const i4 = p * 4;
      if (!neighborMask?.[p] && ((!curSeed[p] && extendedRgba[i4 + 3] >= 128) || rimBand[p])) {
        validBleedSample[p] = 1;
        srBuf[p] = extendedRgba[i4];
        sgBuf[p] = extendedRgba[i4 + 1];
        sbBuf[p] = extendedRgba[i4 + 2];
      }
    }

    const tmpR = new Float32Array(total);
    const tmpG = new Float32Array(total);
    const tmpB = new Float32Array(total);

    for (let pass = 0; pass < 2; pass++) {
      // Horizontal pass over validBleedSample
      for (let y = 0; y < bh; y++) {
        const row = y * bw;
        for (let x = 0; x < bw; x++) {
          const p = row + x;
          if (!validBleedSample[p]) continue;
          const x0 = Math.max(0, x - blurRad);
          const x1 = Math.min(bw - 1, x + blurRad);
          let rAcc = 0, gAcc = 0, bAcc = 0, cnt = 0;
          for (let xx = x0; xx <= x1; xx++) {
            const np = row + xx;
            if (!validBleedSample[np]) continue;
            rAcc += srBuf[np];
            gAcc += sgBuf[np];
            bAcc += sbBuf[np];
            cnt++;
          }
          if (cnt > 0) {
            tmpR[p] = rAcc / cnt;
            tmpG[p] = gAcc / cnt;
            tmpB[p] = bAcc / cnt;
          }
        }
      }
      // Vertical pass over validBleedSample
      for (let y = 0; y < bh; y++) {
        const row = y * bw;
        const y0 = Math.max(0, y - blurRad);
        const y1 = Math.min(bh - 1, y + blurRad);
        for (let x = 0; x < bw; x++) {
          const p = row + x;
          if (!validBleedSample[p]) continue;
          let rAcc = 0, gAcc = 0, bAcc = 0, cnt = 0;
          for (let yy = y0; yy <= y1; yy++) {
            const np = yy * bw + x;
            if (!validBleedSample[np]) continue;
            rAcc += tmpR[np];
            gAcc += tmpG[np];
            bAcc += tmpB[np];
            cnt++;
          }
          if (cnt > 0 && !curSeed[p]) {
            srBuf[p] = rAcc / cnt;
            sgBuf[p] = gAcc / cnt;
            sbBuf[p] = bAcc / cnt;
          }
        }
      }
    }

    for (let p = 0; p < total; p++) {
      if (curSeed[p] || !validBleedSample[p]) continue;
      const i4 = p * 4;
      const mix = Math.min(1, distField[p] / 1.65);
      extendedRgba[i4] = Math.round(extendedRgba[i4] * (1 - mix) + srBuf[p] * mix);
      extendedRgba[i4 + 1] = Math.round(extendedRgba[i4 + 1] * (1 - mix) + sgBuf[p] * mix);
      extendedRgba[i4 + 2] = Math.round(extendedRgba[i4 + 2] * (1 - mix) + sbBuf[p] * mix);
    }
  }

  // Keep narrow printed borders on geometric stickers even when the inner image has strong contrast.
  if (!isCartoonOutlined && !isTrueWhiteBorderSticker) {
    const originalEdgeRgba = computeNearestSeedBleedRgba(srcData, fgMask, bw, bh);
    for (let p = 0; p < total; p++) {
      if (artMask[p]) continue;
      const i4 = p * 4;
      extendedRgba[i4] = originalEdgeRgba[i4];
      extendedRgba[i4 + 1] = originalEdgeRgba[i4 + 1];
      extendedRgba[i4 + 2] = originalEdgeRgba[i4 + 2];
    }
  }

  // Final Unified 3-Zone Composite inside `extendedRgba`:
  //  - Zone 1 (`curSeed`): 100% authentic original `srcData` (`rawCanvas`) preserving all interior white details & crisp linework.
  //  - Zone 2 (`artMask && !curSeed`, 1-2px 0mm rim): un-mattes white paper directly onto underlying Bleed RGB (0% white JPEG halo!).
  //  - Zone 3 (`!artMask`, outward bleed + offset margin + star pockets + inward hole collar): smooth Bleed RGB clipped at Voronoi midline!
  for (let p = 0; p < total; p++) {
    const i4 = p * 4;
    if (curSeed[p]) {
      extendedRgba[i4] = srcData[i4];
      extendedRgba[i4 + 1] = srcData[i4 + 1];
      extendedRgba[i4 + 2] = srcData[i4 + 2];
      extendedRgba[i4 + 3] = 255;
      continue;
    }

    const d = distField[p];
    const br = extendedRgba[i4];
    const bg = extendedRgba[i4 + 1];
    const bb = extendedRgba[i4 + 2];

    if (artMask[p]) {
      if (hasAlphaPixels) {
        const srcA = srcData[i4 + 3] / 255;
        const tr = transData ? transData[i4] : srcData[i4];
        const tg = transData ? transData[i4 + 1] : srcData[i4 + 1];
        const tb = transData ? transData[i4 + 2] : srcData[i4 + 2];
        extendedRgba[i4] = Math.round(tr * srcA + br * (1 - srcA));
        extendedRgba[i4 + 1] = Math.round(tg * srcA + bg * (1 - srcA));
        extendedRgba[i4 + 2] = Math.round(tb * srcA + bb * (1 - srcA));
        extendedRgba[i4 + 3] = d <= maxAlphaPx ? 255 : srcData[i4 + 3];
      } else {
        const sr = srcData[i4], sg = srcData[i4 + 1], sb = srcData[i4 + 2];
        const sLum = 0.299 * sr + 0.587 * sg + 0.114 * sb;
        const sSat = Math.max(sr, sg, sb) - Math.min(sr, sg, sb);
        const sp = nearestIdx[p];
        if (sp >= 0) {
          const sp4 = sp * 4;
          const ir = srcData[sp4], ig = srcData[sp4 + 1], ib = srcData[sp4 + 2];
          const iLum = 0.299 * ir + 0.587 * ig + 0.114 * ib;
          if (sr >= 234 && sg >= 234 && sb >= 234 && sSat <= 18 && iLum < 205) {
            extendedRgba[i4] = br;
            extendedRgba[i4 + 1] = bg;
            extendedRgba[i4 + 2] = bb;
          } else if (sLum > iLum + 10 && sLum > 135 && sSat <= 34) {
            // Convert `alphaInk * Ink + (1 - alphaInk) * WhitePaper` -> `alphaInk * Ink + (1 - alphaInk) * BleedRGB`
            const alphaInk = Math.max(0, Math.min(1, (248 - sLum) / Math.max(16, 248 - iLum)));
            extendedRgba[i4] = Math.round(ir * alphaInk + br * (1 - alphaInk));
            extendedRgba[i4 + 1] = Math.round(ig * alphaInk + bg * (1 - alphaInk));
            extendedRgba[i4 + 2] = Math.round(ib * alphaInk + bb * (1 - alphaInk));
          } else {
            extendedRgba[i4] = sr;
            extendedRgba[i4 + 1] = sg;
            extendedRgba[i4 + 2] = sb;
          }
        } else {
          extendedRgba[i4] = sr;
          extendedRgba[i4 + 1] = sg;
          extendedRgba[i4 + 2] = sb;
        }
        extendedRgba[i4 + 3] = 255;
      }
      continue;
    }

    // Exterior bleed zone or interior transparent hole (`!artMask[p]`)
    const effLimPx = holeOnlyMask && holeOnlyMask[p] ? Math.min(maxAlphaPx, maxHoleBleedPx) : maxAlphaPx;
    if (d > effLimPx + 1.0) {
      extendedRgba[i4 + 3] = 0;
      continue;
    }
    if (d > effLimPx) {
      extendedRgba[i4 + 3] = Math.round(255 * Math.max(0, 1 - (d - effLimPx)));
    }
    if (neighborDistSq && (neighborMask[p] || neighborDistSq[p] + 0.85 < distSq[p])) {
      extendedRgba[i4 + 3] = 0;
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
 * Paint a sticker's bleed contour zone cleanly.
 * Returns `true` when the unified 3-zone Tier-1 patch already composited BOTH outward bleed AND clean 0mm interior artwork!
 */
function paintStickerBleedZone(
  ctx,
  rawCanvas,
  cutPolyMm,
  bPoly,
  sizeMm,
  padMm,
  scaleX,
  scaleY,
  {
    mode,
    solidColorHex,
    safetyStrokePx = 0,
    transparentCanvas = null,
    allContoursMm = null,
    stickerIndex = -1,
    bleedDepthMm = 1.75,
  }
) {
  if (!bPoly || bPoly.invalid || bPoly.length < 3) return false;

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
    return false;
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
    return false;
  }

  // Tier 1: Unified 3-Zone 0mm-Guided Multi-Zone Harmonic & Structure-Tensor Bleed Patch
  const isVectorDie = cutPolyMm?.provenance === 'VECTOR_ORIGINAL' || cutPolyMm?.provenance === 'VECTOR_TRANSFORMED';
  const patch = buildPerPixelBleedPatchCanvas(rawCanvas, cutPolyMm, bPoly, sizeMm, {
    isVectorDie,
    transparentCanvas,
    allContoursMm,
    stickerIndex,
    bleedDepthMm,
  });
  if (patch) {
    ctx.save();
    if (traceContourPathOnCtx(ctx, bPoly, padMm, scaleX, scaleY)) {
      if (!Array.isArray(allContoursMm) || allContoursMm.length <= 1) {
        ctx.fillStyle = baseColor;
        ctx.fill();
        if (safetyStrokePx > 0) {
          ctx.strokeStyle = baseColor;
          ctx.lineWidth = safetyStrokePx;
          ctx.stroke();
        }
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
    return true;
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
  return false;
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

              function traceRingSubpathOnCtx(ctx, ring, padMm, scaleX, scaleY) {
                if (!Array.isArray(ring) || ring.length < 3) return false;
                if (Array.isArray(ring.beziersMm) && ring.beziersMm.length >= 2) {
                  for (const cmd of ring.beziersMm) {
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
                  for (let i = 0; i < ring.length; i++) {
                    const vx = (padMm + ring[i][0]) * scaleX;
                    const vy = (padMm + ring[i][1]) * scaleY;
                    if (i === 0) ctx.moveTo(vx, vy);
                    else ctx.lineTo(vx, vy);
                  }
                }
                ctx.closePath();
                return true;
              }

              /**
               * Trace a sticker's true 0mm artwork loops (`outerLoopsMm` minus `holeLoopsMm`) onto `ctx`
               * so fallback compositing NEVER pastes opaque white paper into `+offsetMm` margins or star pockets!
               */
              function traceTrueZeroArtworkOnCtx(ctx, cutPoly, allContoursMm, stickerIndex, padMm, scaleX, scaleY) {
                const zero = resolveTrueZeroLoopsMm(cutPoly, allContoursMm, stickerIndex);
                if (!zero.outerLoopsMm.length) return null;
                ctx.beginPath();
                let count = 0;
                for (const r of zero.outerLoopsMm) {
                  if (traceRingSubpathOnCtx(ctx, r, padMm, scaleX, scaleY)) count++;
                }
                for (const hLoop of zero.holeLoopsMm) {
                  if (traceRingSubpathOnCtx(ctx, hLoop, padMm, scaleX, scaleY)) count++;
                }
                if (count === 0) return null;
                return zero.holeLoopsMm.length > 0 || zero.outerLoopsMm.length > 1 ? 'evenodd' : 'nonzero';
              }

              function compositeFallbackStickerArtwork(
                ctx,
                rawCanvas,
                transparentCanvas,
                cutPoly,
                allContoursMm,
                stickerIndex,
                padMm,
                scaleX,
                scaleY,
                x0,
                y0,
                w0,
                h0
              ) {
                if (!rawCanvas || !cutPoly || cutPoly.invalid || cutPoly.length < 3) return;
                ctx.save();
                const rule = traceTrueZeroArtworkOnCtx(ctx, cutPoly, allContoursMm, stickerIndex, padMm, scaleX, scaleY);
                if (rule) {
                  ctx.clip(rule);
                  ctx.drawImage(rawCanvas, x0, y0, w0, h0);
                  if (transparentCanvas && transparentCanvas !== rawCanvas) {
                    ctx.drawImage(transparentCanvas, x0, y0, w0, h0);
                  }
                }
                ctx.restore();
              }

              /**
               * Sample the dominant non-white artwork background color of a single sticker as `#rrggbb` hex.
               * Samples strictly inside the true 0mm artwork loops (`baseLoopsMm`) when available so exterior white paper never dilutes sampling!
               */
              export function sampleStickerDominantArtColor(sourceCanvas, cutPolyMm, totalWmm, totalHmm, fallbackHex = '#ffffff') {
                if (!sourceCanvas || !Array.isArray(cutPolyMm) || cutPolyMm.length < 3 || !(totalWmm > 0) || !(totalHmm > 0)) {
                  return fallbackHex;
                }
                const w = sourceCanvas.width;
                const h = sourceCanvas.height;
                const pxPerMmX = w / totalWmm;
                const pxPerMmY = h / totalHmm;

                const trueZero = resolveTrueZeroLoopsMm(cutPolyMm);
                const sampleOuters = trueZero.outerLoopsMm.length > 0 ? trueZero.outerLoopsMm : [cutPolyMm];

                let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                for (const ring of sampleOuters) {
                  for (const [x, y] of ring) {
                    if (x < minX) minX = x;
                    if (y < minY) minY = y;
                    if (x > maxX) maxX = x;
                    if (y > maxY) maxY = y;
                  }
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

                const outersLocal = sampleOuters.map((r) => flattenPolyToLocalPx(r, bx0, by0, pxPerMmX, pxPerMmY));
                const holesLocal = trueZero.holeLoopsMm.map((hp) => flattenPolyToLocalPx(hp, bx0, by0, pxPerMmX, pxPerMmY));
                const insideMask = rasterizeMultiRingsMaskLocal(outersLocal, holesLocal, bw, bh);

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
                    if (lum >= 226 && sat <= 24) continue;
                    if ((lum < 48 && sat <= 28) || (lum < 76 && sat < 36)) {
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
                    const wt = 1.0 + Math.pow(Math.min(sat, 132) / 50, 1.35) * 1.85;
                    entry.weight += wt;
                    entry.count += 1;
                    entry.sr += r;
                    entry.sg += g;
                    entry.sb += b;
                  }
                }

                if (bins.size > 0 && (colorTotal >= darkCount * 0.18 || darkCount < 12)) {
                  let best = null;
                  for (const entry of bins.values()) {
                    if (!best || entry.weight > best.weight) best = entry;
                  }
                  if (best && best.count > 0) {
                    return rgbToHexStr(best.sr / best.count, best.sg / best.count, best.sb / best.count);
                  }
                }
                if (darkCount > 0) {
                  return rgbToHexStr(darkR / darkCount, darkG / darkCount, darkB / darkCount);
                }
                return fallbackHex;
              }

              /** Prefer a consistent perimeter color; use the artwork palette when the edge varies. */
              export function sampleStickerBleedColor(sourceCanvas, cutPolyMm, totalWmm, totalHmm, fallbackHex = '#ffffff') {
                const rim = analyzeStickerRimColors(sourceCanvas, cutPolyMm, totalWmm, totalHmm, fallbackHex);
                if (!rim.isWhiteBorder && rim.medianColor !== '#ffffff' && rim.sampledColors?.length >= 12) {
                  const [r, g, b] = parseHexToRgbTuple(rim.medianColor);
                  if (!isDarkOutlineRgb(r, g, b)) {
                    const matching = rim.sampledColors.filter((color) => color &&
                      (color[0] - r) ** 2 + (color[1] - g) ** 2 + (color[2] - b) ** 2 <= 36 ** 2);
                    if (matching.length >= rim.sampledColors.length * 0.66) return rim.medianColor;
                  }
                }
                return sampleStickerDominantArtColor(sourceCanvas, cutPolyMm, totalWmm, totalHmm, fallbackHex);
              }

              /** Resolve a manual override before sampling the sticker's bleed color (with cluster-level color harmonization for identical Master Dies). */
              export function resolvePerStickerHex(rawCanvas, cutPolyMm, idx, sizeMm, perStickerColors, fallbackHex, allContoursMm = null) {
                const cIdx = cutPolyMm?.compIdx !== undefined ? cutPolyMm.compIdx : idx;
                const override = perStickerColors?.[cIdx] || perStickerColors?.[idx];
                if (typeof override === 'string' && override.startsWith('#') && override.length >= 4) {
                  return override;
                }
                const ownHex = sampleStickerBleedColor(rawCanvas, cutPolyMm, sizeMm.w, sizeMm.h, fallbackHex || '#ffffff');
                const clusterId = cutPolyMm?.canonicalShape?.masterClusterId;
                if (clusterId && Array.isArray(allContoursMm) && allContoursMm.length > 1) {
                  const [r0, g0, b0] = parseHexToRgbTuple(ownHex, [255, 255, 255]);
                  const peers = [];
                  for (let j = 0; j < allContoursMm.length; j++) {
                    const peer = allContoursMm[j];
                    if (!peer || peer.canonicalShape?.masterClusterId !== clusterId) continue;
                    const pHex = sampleStickerBleedColor(rawCanvas, peer, sizeMm.w, sizeMm.h, fallbackHex || '#ffffff');
                    const [pr, pg, pb] = parseHexToRgbTuple(pHex, [255, 255, 255]);
                    if (Math.max(Math.abs(pr - r0), Math.abs(pg - g0), Math.abs(pb - b0)) <= 18) {
                      peers.push([pr, pg, pb]);
                    }
                  }
                  if (peers.length >= 2) {
                    const med = (ch) => {
                      const arr = peers.map((t) => t[ch]).sort((a, b) => a - b);
                      return arr[Math.floor(arr.length / 2)];
                    };
                    return rgbToHexStr(med(0), med(1), med(2));
                  }
                }
                return ownHex;
              }

              /**
               * Build a 0mm-guided `per_sticker` vector-themed composite patch:
               *  - Fills 100% of exterior bleed, `+offsetMm` margin, and star/heart bridge pockets with crisp anti-aliased vector `bgHex`
               *    (clipped cleanly at the Voronoi midline against neighboring stickers on shared sheets, with ZERO 1-bit `ctx.clip()` staircasing!).
               *  - Preserves 100% of interior white artwork (Astronaut helmet, Panda face, Cat paws & `GOOD` text) inside 0mm `artMask`.
               *  - Adaptively un-mattes exterior-connected neutral white halo (1-4px measured halo band) directly onto `bgHex`.
               */
              function buildStickerThemedBackingPatch(
                rawCanvas,
                transparentCanvas,
                cutPolyMm,
                clipPolyMm,
                sizeMm,
                bgHex,
                { allContoursMm = null, stickerIndex = -1, bleedDepthMm = 1.75, artworkOnly = false } = {}
              ) {
                if (!rawCanvas || !Array.isArray(cutPolyMm) || cutPolyMm.length < 3 || typeof document === 'undefined') return null;
                const trueZero = resolveTrueZeroLoopsMm(cutPolyMm, allContoursMm, stickerIndex);
                if (!trueZero.hasTrueZeroModel) {
                  return null;
                }

                const w = rawCanvas.width;
                const h = rawCanvas.height;
                const pxPerMmX = w / Math.max(0.1, sizeMm.w);
                const pxPerMmY = h / Math.max(0.1, sizeMm.h);
                const pxPerMm = (pxPerMmX + pxPerMmY) * 0.5;
                const [bgR, bgG, bgB] = parseHexToRgbTuple(bgHex, [255, 255, 255]);

                let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                for (const [x, y] of (clipPolyMm || cutPolyMm)) {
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

                const padPx = 3;
                const bx0 = Math.floor(minX * pxPerMmX) - padPx;
                const by0 = Math.floor(minY * pxPerMmY) - padPx;
                const bx1 = Math.ceil(maxX * pxPerMmX) + padPx;
                const by1 = Math.ceil(maxY * pxPerMmY) + padPx;
                const bw = bx1 - bx0 + 1;
                const bh = by1 - by0 + 1;
                if (bw < 4 || bh < 4 || bw * bh > 6_500_000) return null;

                const srcCtx = rawCanvas.getContext('2d', { willReadFrequently: true });
                if (!srcCtx) return null;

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

                let transData = null;
                if (
                  transparentCanvas &&
                  transparentCanvas !== rawCanvas &&
                  transparentCanvas.width === w &&
                  transparentCanvas.height === h &&
                  typeof transparentCanvas.getContext === 'function'
                ) {
                  const tCtx = transparentCanvas.getContext('2d', { willReadFrequently: true });
                  if (tCtx) {
                    const tRect = tCtx.getImageData(ix0, iy0, iw, ih).data;
                    transData = new Uint8ClampedArray(total * 4);
                    for (let y = 0; y < ih; y++) {
                      const srcStart = y * iw * 4;
                      const dstStart = ((y + offY) * bw + offX) * 4;
                      transData.set(tRect.subarray(srcStart, srcStart + iw * 4), dstStart);
                    }
                  }
                }

                const zeroOutersLocal = trueZero.outerLoopsMm.map((r) => flattenPolyToLocalPx(r, bx0, by0, pxPerMmX, pxPerMmY));
                const zeroHolesLocal = trueZero.holeLoopsMm.map((hp) => flattenPolyToLocalPx(hp, bx0, by0, pxPerMmX, pxPerMmY));
                const artMask = rasterizeMultiRingsMaskLocal(zeroOutersLocal, zeroHolesLocal, bw, bh);
                const holeOnlyMask =
                  zeroHolesLocal.length > 0 ? rasterizeMultiRingsMaskLocal(zeroHolesLocal, [], bw, bh) : null;

                let neighborMask = null;
                let hasNeighbors = false;
                if (Array.isArray(allContoursMm) && allContoursMm.length > 1 && stickerIndex >= 0) {
                  const nbOuters = [];
                  const nbHoles = [];
                  const roiMinXmm = bx0 / pxPerMmX - 0.5;
                  const roiMaxXmm = bx1 / pxPerMmX + 0.5;
                  const roiMinYmm = by0 / pxPerMmY - 0.5;
                  const roiMaxYmm = by1 / pxPerMmY + 0.5;
                  for (let j = 0; j < allContoursMm.length; j++) {
                    if (j === stickerIndex) continue;
                    const nbCut = allContoursMm[j];
                    if (!Array.isArray(nbCut) || nbCut.length < 3) continue;
                    let nx0 = Infinity, ny0 = Infinity, nx1 = -Infinity, ny1 = -Infinity;
                    for (const [x, y] of nbCut) {
                      if (x < nx0) nx0 = x;
                      if (y < ny0) ny0 = y;
                      if (x > nx1) nx1 = x;
                      if (y > ny1) ny1 = y;
                    }
                    if (nx1 < roiMinXmm || nx0 > roiMaxXmm || ny1 < roiMinYmm || ny0 > roiMaxYmm) continue;
                    const nbZero = resolveTrueZeroLoopsMm(nbCut, allContoursMm, j);
                    for (const r of nbZero.outerLoopsMm) nbOuters.push(flattenPolyToLocalPx(r, bx0, by0, pxPerMmX, pxPerMmY));
                    for (const hp of nbZero.holeLoopsMm) nbHoles.push(flattenPolyToLocalPx(hp, bx0, by0, pxPerMmX, pxPerMmY));
                  }
                  if (nbOuters.length > 0) {
                    neighborMask = rasterizeMultiRingsMaskLocal(nbOuters, nbHoles, bw, bh);
                    for (let p = 0; p < total; p++) {
                      if (neighborMask[p]) {
                        hasNeighbors = true;
                        artMask[p] = 0;
                      }
                    }
                  }
                }

                let hasAlphaPixels = false;
                const rawTotal = iw * ih;
                const aStride = Math.max(1, Math.floor(rawTotal / 2000));
                for (let p = 0; p < rawTotal; p += aStride) {
                  if (rawRect[p * 4 + 3] < 200) {
                    hasAlphaPixels = true;
                    break;
                  }
                }

                // Adaptive Exterior-Connected Neutral Halo Detection (1..4 px measured width based on pxPerMm):
                // Only enters neutral bright anti-aliased edge pixels (or semi-transparent RGBA fringe) connected to !artMask
                // that sit directly in front of darker/chromatic ink, leaving enclosed interior white 100% untouched.
                const maxHaloPx = Math.max(2, Math.min(4, Math.round(0.32 * pxPerMm)));
                const strongInk = new Uint8Array(total);
                for (let y = offY; y < offY + ih; y++) {
                  const row = y * bw;
                  for (let x = offX; x < offX + iw; x++) {
                    const p = row + x;
                    if (!artMask[p]) continue;
                    const i4 = p * 4;
                    if (hasAlphaPixels && srcData[i4 + 3] < 175) continue;
                    const sr = srcData[i4], sg = srcData[i4 + 1], sb = srcData[i4 + 2];
                    const sLum = 0.299 * sr + 0.587 * sg + 0.114 * sb;
                    const sSat = Math.max(sr, sg, sb) - Math.min(sr, sg, sb);
                    if (sLum < 132 || sSat >= 34) strongInk[p] = 1;
                  }
                }

                const hasStrongInkWithin = (cx, cy, rad) => {
                  const xMin = Math.max(offX, cx - rad);
                  const xMax = Math.min(offX + iw - 1, cx + rad);
                  const yMin = Math.max(offY, cy - rad);
                  const yMax = Math.min(offY + ih - 1, cy + rad);
                  for (let ny = yMin; ny <= yMax; ny++) {
                    const nRow = ny * bw;
                    for (let nx = xMin; nx <= xMax; nx++) {
                      if (strongInk[nRow + nx]) return true;
                    }
                  }
                  return false;
                };

                const canEnterHalo = (p, x, y, step) => {
                  const i4 = p * 4;
                  if (hasAlphaPixels) {
                    if (srcData[i4 + 3] < 246) return true;
                    if (step <= 2) {
                      const sr = srcData[i4], sg = srcData[i4 + 1], sb = srcData[i4 + 2];
                      const sSat = Math.max(sr, sg, sb) - Math.min(sr, sg, sb);
                      if (sr >= 232 && sg >= 232 && sb >= 232 && sSat <= 24 && hasStrongInkWithin(x, y, maxHaloPx)) {
                        return true;
                      }
                    }
                    return false;
                  }
                  const sr = srcData[i4], sg = srcData[i4 + 1], sb = srcData[i4 + 2];
                  const sLum = 0.299 * sr + 0.587 * sg + 0.114 * sb;
                  const sSat = Math.max(sr, sg, sb) - Math.min(sr, sg, sb);
                  if (sLum >= 138 && sSat <= 34) {
                    if (step === 1) return true;
                    if (step <= maxHaloPx && hasStrongInkWithin(x, y, maxHaloPx)) return true;
                  }
                  return false;
                };

                const haloDist = new Uint8Array(total);
                const haloQueue = new Int32Array(total);
                let hHead = 0;
                let hTail = 0;

                for (let y = offY; y < offY + ih; y++) {
                  const row = y * bw;
                  const atTop = y === offY && iy0 === 0;
                  const atBot = y === offY + ih - 1 && iy1 === h - 1;
                  for (let x = offX; x < offX + iw; x++) {
                    const p = row + x;
                    if (!artMask[p]) continue;
                    const atLeft = x === offX && ix0 === 0;
                    const atRight = x === offX + iw - 1 && ix1 === w - 1;
                    const okL = atLeft || (x > 0 && artMask[p - 1]);
                    const okR = atRight || (x + 1 < bw && artMask[p + 1]);
                    const okU = atTop || (y > 0 && artMask[p - bw]);
                    const okD = atBot || (y + 1 < bh && artMask[p + bw]);
                    if (!(okL && okR && okU && okD) && canEnterHalo(p, x, y, 1)) {
                      haloDist[p] = 1;
                      haloQueue[hTail++] = p;
                    }
                  }
                }

                while (hHead < hTail) {
                  const p = haloQueue[hHead++];
                  const step = haloDist[p];
                  if (step >= maxHaloPx) continue;
                  const x = p % bw;
                  const y = (p - x) / bw;
                  for (let dy = -1; dy <= 1; dy++) {
                    const ny = y + dy;
                    if (ny < offY || ny >= offY + ih) continue;
                    const nRow = ny * bw;
                    for (let dx = -1; dx <= 1; dx++) {
                      if (dx === 0 && dy === 0) continue;
                      const nx = x + dx;
                      if (nx < offX || nx >= offX + iw) continue;
                      const np = nRow + nx;
                      if (!artMask[np] || haloDist[np] !== 0) continue;
                      if (canEnterHalo(np, nx, ny, step + 1)) {
                        haloDist[np] = step + 1;
                        haloQueue[hTail++] = np;
                      }
                    }
                  }
                }

                const curSeed = new Uint8Array(total);
                for (let p = 0; p < total; p++) {
                  if (artMask[p] && haloDist[p] === 0 && srcData[p * 4 + 3] >= 246) {
                    curSeed[p] = 1;
                  }
                }

                // Rasterize outer bleed polygon (bPoly / clipPolyMm) with anti-aliased Canvas2D vector fill
                // so the outer bleed edge has smooth 256-level sub-pixel anti-aliasing instead of 1-bit ctx.clip()!
                const patchCanvas = document.createElement('canvas');
                patchCanvas.width = bw;
                patchCanvas.height = bh;
                const pCtx = patchCanvas.getContext('2d', { willReadFrequently: true });
                if (!pCtx || typeof pCtx.createImageData !== 'function' || typeof pCtx.putImageData !== 'function') {
                  return null;
                }

                const outerBleedPoly = clipPolyMm && !clipPolyMm.invalid && clipPolyMm.length >= 3 ? clipPolyMm : cutPolyMm;
                let bPolyAlpha = null;
                if (
                  typeof pCtx.getImageData === 'function' &&
                  typeof pCtx.beginPath === 'function' &&
                  typeof pCtx.fill === 'function'
                ) {
                  if (typeof pCtx.clearRect === 'function') pCtx.clearRect(0, 0, bw, bh);
                  pCtx.beginPath();
                  let tracedLocal = false;
                  if (Array.isArray(outerBleedPoly.beziersMm) && outerBleedPoly.beziersMm.length >= 2 && typeof pCtx.bezierCurveTo === 'function') {
                    for (const cmd of outerBleedPoly.beziersMm) {
                      if (cmd.type === 'M' && cmd.to) {
                        pCtx.moveTo(cmd.to[0] * pxPerMmX - bx0, cmd.to[1] * pxPerMmY - by0);
                        tracedLocal = true;
                      } else if (cmd.type === 'L' && cmd.to) {
                        pCtx.lineTo(cmd.to[0] * pxPerMmX - bx0, cmd.to[1] * pxPerMmY - by0);
                        tracedLocal = true;
                      } else if (cmd.type === 'C' && cmd.c1 && cmd.c2 && cmd.to) {
                        pCtx.bezierCurveTo(
                          cmd.c1[0] * pxPerMmX - bx0,
                          cmd.c1[1] * pxPerMmY - by0,
                          cmd.c2[0] * pxPerMmX - bx0,
                          cmd.c2[1] * pxPerMmY - by0,
                          cmd.to[0] * pxPerMmX - bx0,
                          cmd.to[1] * pxPerMmY - by0
                        );
                        tracedLocal = true;
                      }
                    }
                  } else if (outerBleedPoly.length >= 3) {
                    for (let k = 0; k < outerBleedPoly.length; k++) {
                      const lx = outerBleedPoly[k][0] * pxPerMmX - bx0;
                      const ly = outerBleedPoly[k][1] * pxPerMmY - by0;
                      if (k === 0) pCtx.moveTo(lx, ly);
                      else pCtx.lineTo(lx, ly);
                    }
                    tracedLocal = true;
                  }
                  if (tracedLocal) {
                    if (typeof pCtx.closePath === 'function') pCtx.closePath();
                    pCtx.fillStyle = bgHex || '#ffffff';
                    pCtx.fill();
                  }
                  const aaData = pCtx.getImageData(0, 0, bw, bh).data;
                  let anyCoverage = false;
                  for (let p = 0; p < total; p += Math.max(1, Math.floor(total / 512))) {
                    if (aaData[p * 4 + 3] > 0) {
                      anyCoverage = true;
                      break;
                    }
                  }
                  if (anyCoverage) {
                    bPolyAlpha = new Uint8Array(total);
                    for (let p = 0; p < total; p++) {
                      bPolyAlpha[p] = aaData[p * 4 + 3];
                    }
                  }
                }
                if (!bPolyAlpha) {
                  const bLocal = flattenPolyToLocalPx(outerBleedPoly, bx0, by0, pxPerMmX, pxPerMmY);
                  const bFallback = rasterizeMultiRingsMaskLocal([bLocal], [], bw, bh);
                  bPolyAlpha = new Uint8Array(total);
                  for (let p = 0; p < total; p++) bPolyAlpha[p] = bFallback[p] ? 255 : 0;
                }

                const selfDistSq = computeUnsignedDistSqToMask(artMask, bw, bh);
                const neighborDistSq =
                  hasNeighbors && neighborMask ? computeUnsignedDistSqToMask(neighborMask, bw, bh) : null;
                const maxHoleBleedSq = (Math.max(0.8, Number(bleedDepthMm) || 1.5) * pxPerMm) ** 2;

                const outRgba = new Uint8ClampedArray(total * 4);
                for (let p = 0; p < total; p++) {
                  const i4 = p * 4;
                  const covA = bPolyAlpha[p];
                  if (covA === 0) {
                    outRgba[i4 + 3] = 0;
                    continue;
                  }
                  if (curSeed[p]) {
                    outRgba[i4] = srcData[i4];
                    outRgba[i4 + 1] = srcData[i4 + 1];
                    outRgba[i4 + 2] = srcData[i4 + 2];
                    outRgba[i4 + 3] = covA;
                  } else if (artMask[p]) {
                    if (srcData[i4 + 3] < 246) {
                      const sa = srcData[i4 + 3] / 255;
                      const tr = transData ? transData[i4] : srcData[i4];
                      const tg = transData ? transData[i4 + 1] : srcData[i4 + 1];
                      const tb = transData ? transData[i4 + 2] : srcData[i4 + 2];
                      if (artworkOnly) {
                        outRgba[i4] = Math.round(tr * sa + bgR * (1 - sa));
                        outRgba[i4 + 1] = Math.round(tg * sa + bgG * (1 - sa));
                        outRgba[i4 + 2] = Math.round(tb * sa + bgB * (1 - sa));
                        outRgba[i4 + 3] = Math.min(covA, Math.max(srcData[i4 + 3], haloDist[p] >= 2 ? 255 : Math.round(sa * 255)));
                      } else {
                        outRgba[i4] = Math.round(tr * sa + bgR * (1 - sa));
                        outRgba[i4 + 1] = Math.round(tg * sa + bgG * (1 - sa));
                        outRgba[i4 + 2] = Math.round(tb * sa + bgB * (1 - sa));
                        outRgba[i4 + 3] = covA;
                      }
                    } else {
                      const sr = srcData[i4], sg = srcData[i4 + 1], sb = srcData[i4 + 2];
                      const sLum = 0.299 * sr + 0.587 * sg + 0.114 * sb;
                      const sSat = Math.max(sr, sg, sb) - Math.min(sr, sg, sb);
                      if (sLum >= 138 && sSat <= 34) {
                        // Exact white-matte removal (Photoshop Remove White Matte model) onto bgHex:
                        const minCh = Math.min(sr, sg, sb);
                        const maxCh = Math.max(sr, sg, sb);
                        const paperLvl = Math.max(244, maxCh);
                        const alphaInk = Math.max(0, Math.min(1, (244 - minCh) / 224));
                        if (alphaInk <= 0.01) {
                          outRgba[i4] = bgR;
                          outRgba[i4 + 1] = bgG;
                          outRgba[i4 + 2] = bgB;
                          outRgba[i4 + 3] = artworkOnly ? 0 : covA;
                        } else {
                          const invA = 1 - alphaInk;
                          const ir = Math.max(0, Math.min(255, (sr - paperLvl * invA) / alphaInk));
                          const ig = Math.max(0, Math.min(255, (sg - paperLvl * invA) / alphaInk));
                          const ib = Math.max(0, Math.min(255, (sb - paperLvl * invA) / alphaInk));
                          outRgba[i4] = Math.round(ir * alphaInk + bgR * invA);
                          outRgba[i4 + 1] = Math.round(ig * alphaInk + bgG * invA);
                          outRgba[i4 + 2] = Math.round(ib * alphaInk + bgB * invA);
                          outRgba[i4 + 3] = covA;
                        }
                      } else {
                        outRgba[i4] = sr;
                        outRgba[i4 + 1] = sg;
                        outRgba[i4 + 2] = sb;
                        outRgba[i4 + 3] = covA;
                      }
                    }
                  } else {
                    if (artworkOnly) {
                      if (holeOnlyMask && holeOnlyMask[p] && selfDistSq[p] <= maxHoleBleedSq) {
                        outRgba[i4] = bgR;
                        outRgba[i4 + 1] = bgG;
                        outRgba[i4 + 2] = bgB;
                        outRgba[i4 + 3] = covA;
                      } else {
                        outRgba[i4 + 3] = 0;
                      }
                      continue;
                    }
                    if (holeOnlyMask && holeOnlyMask[p] && selfDistSq[p] > maxHoleBleedSq) {
                      outRgba[i4 + 3] = 0;
                      continue;
                    }
                    if (neighborDistSq && (neighborMask[p] || neighborDistSq[p] + 0.85 < selfDistSq[p])) {
                      outRgba[i4 + 3] = 0;
                      continue;
                    }
                    outRgba[i4] = bgR;
                    outRgba[i4 + 1] = bgG;
                    outRgba[i4 + 2] = bgB;
                    outRgba[i4 + 3] = covA;
                  }
                }

                const pImg = pCtx.createImageData(bw, bh);
                pImg.data.set(outRgba);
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
               * Legacy fallback for `per_sticker` mode when `hasTrueZeroModel === false` (e.g. raw PDF vector without `detectedModels`).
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
                      moat[np] = 1;
                      queue[tail++] = np;
                    }
                  };
                  if (x > 0) tryPush(p - 1);
                  if (x + 1 < bw) tryPush(p + 1);
                  if (y > 0) tryPush(p - bw);
                  if (y + 1 < bh) tryPush(p + bw);
                }

                for (let p = 0; p < total; p++) {
                  if (moat[p]) data[p * 4 + 3] = 0;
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

              function paintPerStickerThemedZone(
                ctx,
                rawCanvas,
                transparentCanvas,
                cutPoly,
                bPoly,
                idx,
                sizeMm,
                padMm,
                scaleX,
                scaleY,
                { perStickerColors, solidColorHex, allContoursMm = null, safetyStrokePx = 0, x0 = 0, y0 = 0, w0 = 0, h0 = 0 }
              ) {
                if (!cutPoly || cutPoly.invalid || cutPoly.length < 3) return;
                const colHex = resolvePerStickerHex(rawCanvas, cutPoly, idx, sizeMm, perStickerColors, solidColorHex, allContoursMm);
                const themedPatch = buildStickerThemedBackingPatch(rawCanvas, transparentCanvas, cutPoly, bPoly, sizeMm, colHex, {
                  allContoursMm,
                  stickerIndex: allContoursMm ? idx : -1,
                });
                if (themedPatch) {
                  // Draw directly WITHOUT 1-bit ctx.clip() so the anti-aliased Cubic Bézier vector outer boundary of bPoly stays silky smooth!
                  ctx.drawImage(
                    themedPatch.canvas,
                    (padMm + themedPatch.xMm) * scaleX,
                    (padMm + themedPatch.yMm) * scaleY,
                    themedPatch.wMm * scaleX,
                    themedPatch.hMm * scaleY
                  );
                  return;
                }

                ctx.save();
                if (traceContourPathOnCtx(ctx, bPoly, padMm, scaleX, scaleY)) {
                  ctx.fillStyle = colHex;
                  ctx.fill();
                  if (safetyStrokePx > 0) {
                    ctx.strokeStyle = colHex;
                    ctx.lineWidth = safetyStrokePx;
                    ctx.stroke();
                  }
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
                    ctx.drawImage(transparentCanvas || rawCanvas, x0, y0, w0, h0);
                  }
                }
                ctx.restore();
              }

              /**
               * Draw bleed-filled stickers onto a preview canvas context, preserving 100% original interior inside 0mm artwork
               * and seamlessly filling `0mm -> CutContour -> BleedContour` without white paper gaps or neighbor overlaps.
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
                  for (let i = 0; i < contoursMm.length; i++) {
                    const cutPoly = contoursMm[i];
                    const bPoly = bleedList[i] && !bleedList[i].invalid ? bleedList[i] : cutPoly;
                    paintPerStickerThemedZone(ctx, rawCanvas, transparentCanvas, cutPoly, bPoly, i, sizeMm, padMm, scale, scale, {
                      perStickerColors,
                      solidColorHex,
                      allContoursMm: contoursMm,
                      safetyStrokePx: 0,
                      x0,
                      y0,
                      w0,
                      h0,
                    });
                  }
                  return;
                }

                const paintedFullFlags = new Array(contoursMm.length).fill(false);
                ctx.save();
                for (let i = 0; i < bleedList.length; i++) {
                  paintedFullFlags[i] = paintStickerBleedZone(ctx, rawCanvas, contoursMm[i], bleedList[i], sizeMm, padMm, scale, scale, {
                    mode,
                    solidColorHex,
                    safetyStrokePx: 0,
                    transparentCanvas,
                    allContoursMm: contoursMm,
                    stickerIndex: i,
                  });
                }
                ctx.restore();

                for (let i = 0; i < contoursMm.length; i++) {
                  if (paintedFullFlags[i]) continue;
                  compositeFallbackStickerArtwork(
                    ctx,
                    rawCanvas,
                    transparentCanvas,
                    contoursMm[i],
                    contoursMm,
                    i,
                    padMm,
                    scale,
                    scale,
                    x0,
                    y0,
                    w0,
                    h0
                  );
                  paintStickerHoleInwardBleed(ctx, rawCanvas, contoursMm[i], sizeMm, padMm, scale, scale, {
                    mode,
                    solidColorHex,
                  });
                }
              }

              /**
               * Build a full-resolution bleed-filled composite canvas (same dimensions as `rawCanvas`)
               * so exported PDFs include the actual filled bleed color underneath the sticker artwork
               * while preserving 100% of original interior pixels inside every 0mm sticker silhouette.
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
                    paintPerStickerThemedZone(ctx, rawCanvas, transparentCanvas, cutPoly, bPoly, i, sizeMm, 0, scaleX, scaleY, {
                      perStickerColors,
                      solidColorHex,
                      allContoursMm: contoursMm,
                      safetyStrokePx: 0.7 * scaleX,
                      x0: 0,
                      y0: 0,
                      w0: out.width,
                      h0: out.height,
                    });
                  }
                  return out;
                }

                const paintedFullFlags = new Array(contoursMm.length).fill(false);
                for (let i = 0; i < bleedList.length; i++) {
                  paintedFullFlags[i] = paintStickerBleedZone(ctx, rawCanvas, contoursMm[i], bleedList[i], sizeMm, 0, scaleX, scaleY, {
                    mode,
                    solidColorHex,
                    safetyStrokePx: 0.7 * scaleX,
                    transparentCanvas,
                    allContoursMm: contoursMm,
                    stickerIndex: i,
                  });
                }

                for (let i = 0; i < contoursMm.length; i++) {
                  if (paintedFullFlags[i]) continue;
                  compositeFallbackStickerArtwork(
                    ctx,
                    rawCanvas,
                    transparentCanvas,
                    contoursMm[i],
                    contoursMm,
                    i,
                    0,
                    scaleX,
                    scaleY,
                    0,
                    0,
                    out.width,
                    out.height
                  );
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
                if (Array.isArray(poly.baseLoopsMm) && poly.baseLoopsMm.length > 0) {
                  shifted.baseLoopsMm = poly.baseLoopsMm.map((r) => shiftSingleContourMm(r, dxMm, dyMm));
                }
                if (Array.isArray(poly.baseHolesMm) && poly.baseHolesMm.length > 0) {
                  shifted.baseHolesMm = poly.baseHolesMm.map((h) => shiftSingleContourMm(h, dxMm, dyMm));
                }
                if (poly.isHole !== undefined) shifted.isHole = poly.isHole;
                if (poly.closed !== undefined) shifted.closed = poly.closed;
                if (poly.compIdx !== undefined) shifted.compIdx = poly.compIdx;
                if (poly.groupId !== undefined) shifted.groupId = poly.groupId;
                if (poly.provenance !== undefined) shifted.provenance = poly.provenance;
                if (poly.cornerCount !== undefined) shifted.cornerCount = poly.cornerCount;
                if (poly.winding !== undefined) shifted.winding = poly.winding;
                if (poly.sourceMeta !== undefined) shifted.sourceMeta = poly.sourceMeta;
                if (poly.mergedFrom !== undefined) shifted.mergedFrom = poly.mergedFrom;
                if (poly.splitByNegativeOffset !== undefined) shifted.splitByNegativeOffset = poly.splitByNegativeOffset;
                if (poly.canonicalShape && typeof poly.canonicalShape === 'object') {
                  shifted.canonicalShape = {
                    ...poly.canonicalShape,
                    cxMm: Number.isFinite(poly.canonicalShape.cxMm) ? poly.canonicalShape.cxMm + dxMm : poly.canonicalShape.cxMm,
                    cyMm: Number.isFinite(poly.canonicalShape.cyMm) ? poly.canonicalShape.cyMm + dyMm : poly.canonicalShape.cyMm,
                  };
                }
                return shifted;
              }

              /**
               * Prepare a clean bleed-filled canvas + shifted contoursMm for V1 Imposition Handoff.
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
                      paintPerStickerThemedZone(ctx, rawCanvas, transparentCanvas, cutPoly, bPoly, i, sizeMm, padMm, scaleX, scaleY, {
                        perStickerColors,
                        solidColorHex,
                        allContoursMm: contoursMm,
                        safetyStrokePx: 0.7 * scaleX,
                        x0,
                        y0,
                        w0: rawCanvas.width,
                        h0: rawCanvas.height,
                      });
                    }
                  } else {
                    const paintedFullFlags = new Array(contoursMm.length).fill(false);
                    for (let i = 0; i < bleedList.length; i++) {
                      paintedFullFlags[i] = paintStickerBleedZone(ctx, rawCanvas, contoursMm[i], bleedList[i], sizeMm, padMm, scaleX, scaleY, {
                        mode,
                        solidColorHex,
                        safetyStrokePx: 0.7 * scaleX,
                        transparentCanvas,
                        allContoursMm: contoursMm,
                        stickerIndex: i,
                        bleedDepthMm: bleedOffsetMm || 1.5,
                      });
                    }
                    for (let i = 0; i < contoursMm.length; i++) {
                      if (paintedFullFlags[i]) continue;
                      compositeFallbackStickerArtwork(
                        ctx,
                        rawCanvas,
                        transparentCanvas,
                        contoursMm[i],
                        contoursMm,
                        i,
                        padMm,
                        scaleX,
                        scaleY,
                        x0,
                        y0,
                        rawCanvas.width,
                        rawCanvas.height
                      );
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
                if (contoursMm.alphaEngineDiagnostics !== undefined) {
                  shiftedContours.alphaEngineDiagnostics = contoursMm.alphaEngineDiagnostics;
                }
                if (Array.isArray(contoursMm.draftInspectionMarkers)) {
                  shiftedContours.draftInspectionMarkers = contoursMm.draftInspectionMarkers.map((mk) => ({
                    ...mk,
                    pointMm: Array.isArray(mk.pointMm) ? [mk.pointMm[0] + padMm, mk.pointMm[1] + padMm] : mk.pointMm,
                  }));
                }

                return {
                  canvas: out,
                  sizeMm: { w: newWmm, h: newHmm },
                  contoursMm: shiftedContours,
                  padMm,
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
                bleedPadMm = 2.0,
                flatFillHex = null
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
                for (let j = 0; !flatFillHex && j < contoursMm.length; j++) {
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
                if (!flatFillHex && intrudingNeighbors.length === 0) return null;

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

                // Flat bleed is clipped to its final vector envelope by the imposition exporter.
                if (flatFillHex) {
                  pCtx.fillStyle = flatFillHex;
                  pCtx.fillRect(0, 0, pw, ph);
                } else {
                  pCtx.drawImage(cleanSheetCanvas, patchX0 * scaleX, patchY0 * scaleY,
                    patchWmm * scaleX, patchHmm * scaleY, 0, 0, pw, ph);
                }

                // 2. Erase every intruding neighbor's CUT interior and fill with target sticker's own outward bleed zone!
                const bleedPoly = contoursMm.bleedContoursMm?.[targetIndex] || targetCut;
                const fillCol = flatFillHex || sampleStickerEdgeColor(cleanSheetCanvas, targetCut, sourceSizeMm.w, sourceSizeMm.h, '#ffffff');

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

              function resolveIsolatedRasterBleed(cut, originalBleed, targetMm) {
                if (cut?.provenance !== 'PNG_ALPHA_CLIPPER2' || !originalBleed || !(targetMm > 0.05)) return originalBleed;
                const tessellation = { flatnessMm: 0.003 };
                const base = tessellateAndVerifyContourMm(cut, tessellation);
                const original = tessellateAndVerifyContourMm(originalBleed, tessellation);
                if (!base.valid || (original.valid && exactDisjointPolygonDistanceMm(base.poly, original.poly) >= targetMm)) {
                  return originalBleed;
                }

                for (const marginMm of [0.02, 0.04]) {
                  const precise = clipper2GenerateBleedFromCutMm(cut, targetMm + marginMm, {
                    flatnessMm: 0.002, arcToleranceMm: 0.003, maxBezierErrorMm: 0.006, cornerAngleDeg: 125, offsetHoles: false,
                  });
                  const fitted = tessellateAndVerifyContourMm(precise, tessellation);
                  if (fitted.valid && exactDisjointPolygonDistanceMm(base.poly, fitted.poly) >= targetMm + 0.003) {
                    precise.holesMm = originalBleed.holesMm ?? precise.holesMm;
                    return precise;
                  }
                }
                return originalBleed;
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
                  bleedOffsetMm = null,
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
                  const pts = flattenContourToPointsMm(poly, 0.001);
                  for (const p of pts) {
                    if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
                    if (p[0] < minX) minX = p[0];
                    if (p[0] > maxX) maxX = p[0];
                    if (p[1] < minY) minY = p[1];
                    if (p[1] > maxY) maxY = p[1];
                  }
                  return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY, valid: Number.isFinite(minX) && maxX > minX && maxY > minY };
                };

                const doc = await PDFDocument.create();
                const magentaCut = cmyk(0, 1, 0, 0);
                const cyanBleed = cmyk(1, 0, 0, 0);

                for (let idx = 0; idx < contoursMm.length; idx++) {
                  const poly = contoursMm[idx];
                  if (!poly || (poly.length < 3 && !poly.beziersMm?.length)) continue;
                  const tracedBleed = bleedList[idx] && !bleedList[idx].invalid ? bleedList[idx] : null;
                  const bleedPoly = resolveIsolatedRasterBleed(poly, tracedBleed, Number(bleedOffsetMm));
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

                    // 1. Paint isolated Bleed ONLY for this single sticker (zero neighbor Voronoi clipping -> 100% full 360° bleed!)
                    if (applyBleedFill && mode === 'per_sticker' && localBleed) {
                      ctx.save();
                      ctx.translate(dxMm * scaleX, dyMm * scaleY);
                      paintPerStickerThemedZone(
                        ctx,
                        rawCanvas,
                        null,
                        poly,
                        bleedPoly,
                        idx,
                        { w: totalWidthMm, h: totalHeightMm },
                        0,
                        scaleX,
                        scaleY,
                        {
                          perStickerColors,
                          solidColorHex,
                          allContoursMm: null,
                          safetyStrokePx: 0.4 * scaleX,
                          x0: 0,
                          y0: 0,
                          w0: totalWidthMm * scaleX,
                          h0: totalHeightMm * scaleY,
                        }
                      );
                      ctx.restore();
                    } else {
                      let paintedFull = false;
                      if (applyBleedFill && mode !== 'off' && localBleed) {
                        ctx.save();
                        ctx.translate(dxMm * scaleX, dyMm * scaleY);
                        paintedFull = paintStickerBleedZone(
                          ctx,
                          rawCanvas,
                          poly,
                          bleedPoly,
                          { w: totalWidthMm, h: totalHeightMm },
                          0,
                          scaleX,
                          scaleY,
                          {
                            mode,
                            solidColorHex,
                            safetyStrokePx: 0.4 * scaleX,
                            allContoursMm: null,
                            stickerIndex: -1,
                            bleedDepthMm: pad || 1.5,
                          }
                        );
                        ctx.restore();
                      }

                      // 2. Fallback composite strictly clipped to true 0mm artwork (or localCut when no 0mm model)
                      if (!paintedFull) {
                        compositeFallbackStickerArtwork(
                          ctx,
                          rawCanvas,
                          null,
                          localCut,
                          null,
                          -1,
                          0,
                          scaleX,
                          scaleY,
                          dxMm * scaleX,
                          dyMm * scaleY,
                          totalWidthMm * scaleX,
                          totalHeightMm * scaleY
                        );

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
                // For `per_sticker` vector-AA bleed mode, `padded.canvas` ALREADY has pure alpha=0 outside all bPoly
                // contours with smooth 256-level anti-aliased vector edges — skip 1-bit `ctx.clip()` so zero staircasing is introduced!
                const src = padded.canvas;
                if (!src || typeof document === 'undefined') return src;
                if (effectiveFill && mode === 'per_sticker') {
                  return src;
                }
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

              /**
               * Build a transparent `0 mm` artwork-only sheet canvas + pure Vector Cubic Bézier Bleed polygons (`vectorBleedItems`)
               * so PDF exports (`exportStandalonePrintPdf`, `exportCombinedPrintAndCutPdf`) keep the `+2 mm` flat bleed layer
               * as 100% infinite-resolution Vector Paths underneath crisp decontaminated raster artwork!
               */
              export function buildArtworkOnlySheetCanvasAndVectorBleeds(
                rawCanvas,
                transparentCanvas,
                sourceSizeMm,
                sourceContoursMm,
                {
                  padMm = 0,
                  paddedSizeMm = null,
                  shiftedContoursMm = null,
                  mode = 'per_sticker',
                  solidColorHex = '#ffffff',
                  perStickerColors = null,
                  bleedOffsetMm = 2.0,
                } = {}
              ) {
                if (!rawCanvas || !Array.isArray(sourceContoursMm) || sourceContoursMm.length === 0) {
                  return { artworkOnlyCanvas: null, vectorBleedItems: [] };
                }
                const sContours = Array.isArray(shiftedContoursMm) && shiftedContoursMm.length === sourceContoursMm.length
                  ? shiftedContoursMm
                  : sourceContoursMm.map((c) => shiftSingleContourMm(c, padMm, padMm));
                const srcBleeds = Array.isArray(sourceContoursMm.bleedContoursMm) ? sourceContoursMm.bleedContoursMm : [];
                const sBleeds = Array.isArray(sContours.bleedContoursMm) && sContours.bleedContoursMm.length > 0
                  ? sContours.bleedContoursMm
                  : srcBleeds.map((b) => shiftSingleContourMm(b, padMm, padMm));

                const targetSizeMm = paddedSizeMm || {
                  w: sourceSizeMm.w + padMm * 2,
                  h: sourceSizeMm.h + padMm * 2,
                };
                const scaleX = rawCanvas.width / Math.max(0.1, sourceSizeMm.w);
                const scaleY = rawCanvas.height / Math.max(0.1, sourceSizeMm.h);

                const vectorBleedItems = [];
                const inwardBleedMm = Math.max(0, Number(bleedOffsetMm) || 0);

                for (let i = 0; i < sourceContoursMm.length; i++) {
                  const cutPoly = sourceContoursMm[i];
                  const sCut = sContours[i];
                  const sBleed = sBleeds[i] && !sBleeds[i].invalid ? sBleeds[i] : sCut;
                  if (!sBleed || sBleed.length < 3) continue;

                  const colHex =
                    mode === 'solid'
                      ? solidColorHex || '#ffffff'
                      : resolvePerStickerHex(rawCanvas, cutPoly, i, sourceSizeMm, perStickerColors, solidColorHex, sourceContoursMm);

                  // Subtract any overlapping neighbor's CUT polygon on unspread sheets so vector bleed never intrudes under neighbor edges
                  const overlappingNeighborCuts = [];
                  for (let j = 0; j < sContours.length; j++) {
                    if (j === i) continue;
                    const nbCut = sContours[j];
                    if (!Array.isArray(nbCut) || nbCut.length < 3) continue;
                    if (clipper2ContoursOverlapMm(sBleed, nbCut, { minAreaMm2: 0.005 }).overlaps) {
                      overlappingNeighborCuts.push(nbCut);
                    }
                  }
                  const polygonsMm =
                    overlappingNeighborCuts.length > 0
                      ? clipper2BooleanContoursMm([sBleed], overlappingNeighborCuts, 'difference')
                      : [sBleed];

                  const punchHolesMm = [];
                  if (Array.isArray(sCut?.holesMm) && sCut.holesMm.length > 0) {
                    if (inwardBleedMm <= 0.01) {
                      for (const hPoly of sCut.holesMm) {
                        if (hPoly && hPoly.length >= 3) punchHolesMm.push(hPoly);
                      }
                    } else {
                      for (const hPoly of sCut.holesMm) {
                        if (!hPoly || hPoly.length < 3) continue;
                        const eroded = clipper2OffsetContourMm(hPoly, -inwardBleedMm, { offsetHoles: false });
                        if (eroded && eroded.length >= 3) {
                          punchHolesMm.push(eroded);
                          if (Array.isArray(eroded.islands)) {
                            for (const isl of eroded.islands) {
                              if (isl && isl.length >= 3) punchHolesMm.push(isl);
                            }
                          }
                        }
                      }
                    }
                  }

                  vectorBleedItems.push({
                    stickerIndex: i,
                    colorHex: colHex,
                    polygonsMm: polygonsMm.filter((p) => Array.isArray(p) && p.length >= 3),
                    punchHolesMm,
                  });
                }

                let artworkOnlyCanvas = null;
                if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
                  const candidate = document.createElement('canvas');
                  candidate.width = Math.max(16, Math.round(targetSizeMm.w * scaleX));
                  candidate.height = Math.max(16, Math.round(targetSizeMm.h * scaleY));
                  const aCtx = candidate.getContext('2d');
                  if (aCtx && typeof aCtx.clearRect === 'function' && typeof aCtx.drawImage === 'function') {
                    aCtx.clearRect(0, 0, candidate.width, candidate.height);
                    let drewAny = false;
                    for (let i = 0; i < sourceContoursMm.length; i++) {
                      const cutPoly = sourceContoursMm[i];
                      if (!cutPoly || cutPoly.invalid || cutPoly.length < 3) continue;
                      const bPoly = srcBleeds[i] && !srcBleeds[i].invalid ? srcBleeds[i] : cutPoly;
                      const colHex =
                        mode === 'solid'
                          ? solidColorHex || '#ffffff'
                          : resolvePerStickerHex(rawCanvas, cutPoly, i, sourceSizeMm, perStickerColors, solidColorHex, sourceContoursMm);
                      const artPatch = buildStickerThemedBackingPatch(
                        rawCanvas,
                        transparentCanvas,
                        cutPoly,
                        bPoly,
                        sourceSizeMm,
                        colHex,
                        {
                          allContoursMm: sourceContoursMm,
                          stickerIndex: i,
                          bleedDepthMm: bleedOffsetMm || 1.75,
                          artworkOnly: true,
                        }
                      );
                      if (artPatch) {
                        aCtx.drawImage(
                          artPatch.canvas,
                          (padMm + artPatch.xMm) * scaleX,
                          (padMm + artPatch.yMm) * scaleY,
                          artPatch.wMm * scaleX,
                          artPatch.hMm * scaleY
                        );
                        drewAny = true;
                      } else {
                        const fallbackPatch = buildStickerMoatKnockedOutPatch(rawCanvas, cutPoly, sourceSizeMm);
                        if (fallbackPatch) {
                          aCtx.save();
                          const rule = traceCutMinusHolesOnCtx(aCtx, cutPoly, padMm, scaleX, scaleY);
                          if (rule) {
                            aCtx.clip(rule);
                            aCtx.drawImage(
                              fallbackPatch.canvas,
                              (padMm + fallbackPatch.xMm) * scaleX,
                              (padMm + fallbackPatch.yMm) * scaleY,
                              fallbackPatch.wMm * scaleX,
                              fallbackPatch.hMm * scaleY
                            );
                            drewAny = true;
                          }
                          aCtx.restore();
                        }
                      }
                    }
                    if (drewAny) {
                      artworkOnlyCanvas = candidate;
                    }
                  }
                }

                return { artworkOnlyCanvas, vectorBleedItems };
              }
