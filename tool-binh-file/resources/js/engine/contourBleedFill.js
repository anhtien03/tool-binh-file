/**
 * PrintKit — Contour Bleed Color Fill / Edge-Extend Helper (Additive UI/Preview & Export Helper)
 *
 * Fills the outward BLEED contour zone (Layer 3 equivalent) with each sticker's actual outer-rim
 * color (auto-sampled inward from the artwork edge) or a user-selected solid color, then composites
 * the sticker artwork cleanly on top with exterior white paper knocked out via edge flood-fill.
 *
 * ZERO edits to any LOCKED engine file.
 */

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

  // Fast check: if corners are already transparent (e.g. PNG with alpha), return as-is
  const corners = [0, (w - 1) * 4, (h - 1) * w * 4, (h * w - 1) * 4];
  if (corners.every((idx) => d[idx + 3] < 200)) {
    return sourceCanvas;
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
 * Sample the perimeter colors & detect whether a sticker is white-bordered vs full-bleed colored.
 * Uses true inward polygon normals (works accurately on concave shapes like cars/astronauts).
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

  // Phase 1: Check immediate inner rim (0.12..0.55mm inside CUT) for white-border sticker detection
  const rimDepths = [0.12, 0.30, 0.55];
  let rimWhiteHits = 0;
  let rimColoredHits = 0;
  for (let i = 0; i < m; i += 2) {
    const [px, py] = ringPoints[i];
    const inx = nx[i];
    const iny = ny[i];
    let hitColored = false;
    let hitWhite = false;
    for (const dMm of rimDepths) {
      const sx = Math.round((px + inx * dMm) * pxPerMmX) - bx0;
      const sy = Math.round((py + iny * dMm) * pxPerMmY) - by0;
      if (sx < 0 || sy < 0 || sx >= bw || sy >= bh) continue;
      const idx = (sy * bw + sx) * 4;
      const r = data[idx], g = data[idx + 1], b = data[idx + 2], a = data[idx + 3];
      if (a < 35 || (r >= 236 && g >= 236 && b >= 236)) {
        hitWhite = true;
      } else if (a >= 200) {
        hitColored = true;
        break;
      }
    }
    if (hitColored) rimColoredHits++;
    else if (hitWhite) rimWhiteHits++;
  }

  const totalRim = rimWhiteHits + rimColoredHits;
  if (totalRim > 0 && rimWhiteHits / totalRim >= 0.58) {
    return { isWhiteBorder: true, medianColor: '#ffffff', ringPoints, ringColors: [] };
  }

  // Phase 2: Full-bleed colored artwork — sample multi-color perimeter along inward normals
  const maxProbeMm = Math.max(1.2, Math.min(3.0, Math.min(maxX - minX, maxY - minY) * 0.18));
  const probeSteps = [0.15, 0.35, 0.65, 1.05, 1.55, maxProbeMm];
  const ringColors = new Array(m).fill(null);
  const rs = [], gs = [], bs = [];

  for (let i = 0; i < m; i++) {
    const [px, py] = ringPoints[i];
    const inx = nx[i];
    const iny = ny[i];
    for (const dMm of probeSteps) {
      const sx = Math.round((px + inx * dMm) * pxPerMmX) - bx0;
      const sy = Math.round((py + iny * dMm) * pxPerMmY) - by0;
      if (sx < 0 || sy < 0 || sx >= bw || sy >= bh) continue;
      const idx = (sy * bw + sx) * 4;
      const r = data[idx], g = data[idx + 1], b = data[idx + 2], a = data[idx + 3];
      if (a >= 200 && !(r >= 242 && g >= 242 && b >= 242)) {
        ringColors[i] = `rgb(${r}, ${g}, ${b})`;
        rs.push(r);
        gs.push(g);
        bs.push(b);
        break;
      }
    }
  }

  if (rs.length === 0) {
    return { isWhiteBorder: true, medianColor: fallbackHex, ringPoints, ringColors: [] };
  }

  // Fill any missing perimeter samples from nearest valid neighbor (same idea as host.jsx fillNearest)
  for (let i = 0; i < m; i++) {
    if (ringColors[i]) continue;
    for (let k = 1; k < m; k++) {
      const aCol = ringColors[(i - k + m) % m];
      const bCol = ringColors[(i + k) % m];
      if (aCol) { ringColors[i] = aCol; break; }
      if (bCol) { ringColors[i] = bCol; break; }
    }
  }

  rs.sort((a, b) => a - b);
  gs.sort((a, b) => a - b);
  bs.sort((a, b) => a - b);
  const mid = Math.floor(rs.length / 2);
  const medianColor = `rgb(${rs[mid]}, ${gs[mid]}, ${bs[mid]})`;

  return { isWhiteBorder: false, medianColor, ringPoints, ringColors, normals: { nx, ny } };
}

/**
 * Sample the dominant/median outer rim color of a sticker (white-border aware).
 */
export function sampleStickerEdgeColor(sourceCanvas, cutPolyMm, totalWmm, totalHmm, fallbackHex = '#ffffff') {
  return analyzeStickerRimColors(sourceCanvas, cutPolyMm, totalWmm, totalHmm, fallbackHex).medianColor;
}

/**
 * Paint a sticker's bleed contour zone cleanly:
 * - Solid / White-Border stickers: single crisp solid fill
 * - Multi-color full-bleed stickers: radial perimeter color-band strips clipped strictly inside bPoly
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

  // White-border sticker: crisp pure-white bleed (never muddy dark outline halo)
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

  // Multi-color full-bleed artwork: base fill + radial color-band strips clipped strictly to bPoly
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

    // Estimate max outward bleed reach from bbox delta (+ generous safety margin, clipped cleanly by bPoly!)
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

    // Draw radial strips outward (-nx, -ny) from slightly inside cutPoly (0.25mm) out to reachMm
    for (let i = 0; i < m; i++) {
      const col = cols[i];
      if (!col) continue;
      const j = (i + 1) % m;
      const p0x = P[i][0] + nx[i] * 0.25;
      const p0y = P[i][1] + ny[i] * 0.25;
      const p1x = P[j][0] + nx[j] * 0.25;
      const p1y = P[j][1] + ny[j] * 0.25;
      const o0x = P[i][0] - nx[i] * reachMm;
      const o0y = P[i][1] - ny[i] * reachMm;
      const o1x = P[j][0] - nx[j] * reachMm;
      const o1y = P[j][1] - ny[j] * reachMm;

      ctx.fillStyle = col;
      ctx.strokeStyle = col;
      ctx.lineWidth = Math.max(1.2, 0.22 * scaleX);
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
 * Draw bleed-filled stickers onto a preview canvas context, compositing transparent artwork on top.
 */
export function drawContourBleedFillPreview(
  ctx,
  { rawCanvas, transparentCanvas, sizeMm, contoursMm, padMm, scale, mode = 'auto', solidColorHex = '#f2ead3' }
) {
  const x0 = padMm * scale;
  const y0 = padMm * scale;
  const w0 = sizeMm.w * scale;
  const h0 = sizeMm.h * scale;
  const bleedList = contoursMm?.bleedContoursMm || [];

  if (mode === 'off' || bleedList.length === 0) {
    ctx.drawImage(rawCanvas, x0, y0, w0, h0);
    return;
  }

  // 1. Fill each sticker's BLEED contour on the bottom layer (white-border aware & multi-color perimeter)
  ctx.save();
  for (let i = 0; i < bleedList.length; i++) {
    paintStickerBleedZone(ctx, rawCanvas, contoursMm[i], bleedList[i], sizeMm, padMm, scale, scale, {
      mode,
      solidColorHex,
      safetyStrokePx: 0,
    });
  }
  ctx.restore();

  // 2. Composite exterior-paper-knocked-out artwork cleanly on top of the bleed fill
  ctx.drawImage(transparentCanvas || rawCanvas, x0, y0, w0, h0);
}

/**
 * Build a full-resolution bleed-filled composite canvas (same dimensions as `rawCanvas`)
 * so exported PDFs include the actual filled bleed color underneath the sticker artwork.
 */
export function buildBleedFilledExportCanvas(
  rawCanvas,
  transparentCanvas,
  sizeMm,
  contoursMm,
  { mode = 'auto', solidColorHex = '#f2ead3' } = {}
) {
  const bleedList = contoursMm?.bleedContoursMm || [];
  if (!rawCanvas || mode === 'off' || bleedList.length === 0) return rawCanvas;

  const out = document.createElement('canvas');
  out.width = rawCanvas.width;
  out.height = rawCanvas.height;
  const ctx = out.getContext('2d');
  // Keep exterior background 100% TRANSPARENT (alpha = 0) so overlapping BLEED clips
  // in V1/H.2 PRINT.pdf NEVER paint opaque white pixels over a neighboring sticker's bleed!
  ctx.clearRect(0, 0, out.width, out.height);

  const scaleX = out.width / sizeMm.w;
  const scaleY = out.height / sizeMm.h;

  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (let i = 0; i < bleedList.length; i++) {
    paintStickerBleedZone(ctx, rawCanvas, contoursMm[i], bleedList[i], sizeMm, 0, scaleX, scaleY, {
      mode,
      solidColorHex,
      // Slight 0.35mm safety stroke ensures zero sub-pixel white gap between studio bleed fill & H.2 bleedTargetMm clip
      safetyStrokePx: 0.7 * scaleX,
    });
  }

  ctx.drawImage(transparentCanvas || rawCanvas, 0, 0, out.width, out.height);
  return out;
}
