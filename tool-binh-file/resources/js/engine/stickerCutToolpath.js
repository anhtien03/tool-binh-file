import {useRust,rustSolve} from './rustCompute.js';
/**
 * PrintKit — stickerCutToolpath v2
 *
 * Tối ưu thứ tự + điểm vào dao + chiều cắt cho 1 lớp dao (KissCut hoặc ThruCut).
 * Tương thích 100% API v1: optimizeStickerCutLayer(paths, start) vẫn chạy bình thường.
 *
 * Cải tiến so với v1:
 *  1. Mô hình máy theo từng trục motor độc lập (t = max(tx, ty)) + thời gian nhấc/hạ dao.
 *  2. Phạt kéo giấy lùi (roll/sheet-feed cutter Graphtec/KTS) với `feedSign` hỗ trợ cả 2 chiều nạp giấy.
 *  3. Chia băng (band) theo trục kéo giấy: cắt xong băng này mới sang băng sau, vẫn giữ lỗ trước viền.
 *  4. Đường hở (bế 1 dao / lưới thẳng) được cắt 2 chiều → chạy zig-zag, giảm 60–80% nhấc dao.
 *  5. Điểm vào dao thông minh: ưu tiên góc gãy vừa phải (35°–115°), tránh mũi quá nhọn trên dao xoay (drag-knife).
 *  6. Dao tangential / oscillating (máy bế phẳng CNC): tính thêm thời gian xoay dao.
 *  7. Local search 2-opt + Or-opt (dời cụm 1–3 tem) dùng lưới láng giềng KNN, có ngân sách thời gian (ms).
 *  8. Tách riêng số liệu vật lý thật (`travelSeconds`, `travelMm`, `backFeedMm`) với hàm mục tiêu tối ưu.
 */

const now = () => globalThis.performance?.now?.() ?? Date.now();
const EPS = 1e-9;

export const DEFAULT_CUT_MACHINE = Object.freeze({
  mode: 'axis', // 'axis' = mỗi trục motor riêng (plotter thực tế); 'vector' = như v1
  vMax: [300, 300], // mm/s theo X, Y
  accel: [2500, 2500], // mm/s²
  liftSec: 0.04, // nhấc + hạ dao mỗi lần chạy không
  feedAxis: 1, // trục kéo giấy trong hệ toạ độ tờ (0 = X, 1 = Y)
  feedSign: 1, // +1: tiến theo chiều dương (SVG Y-down: trên→dưới), -1: ngược lại
  backFeedSecPerMm: 0, // phạt mỗi mm kéo giấy lùi (Graphtec/KTS: 0.002–0.01)
  knifeRotateSecPerRad: 0, // > 0 cho dao tangential/oscillating
});

export const DEFAULT_TOOLPATH_OPTIONS = Object.freeze({
  entrySamples: 12, // số điểm vào rải đều theo chu vi (ngoài các góc)
  maxCorners: 16, // giới hạn số góc làm điểm vào
  cornerDeg: 35, // góc đổi hướng >= giá trị này được coi là góc
  maxCornerDeg: 115, // với dao xoay (drag-knife), góc đổi hướng > 115° (mũi quá nhọn) bị phạt nhẹ để tránh xước mũi
  minEntrySpacingMm: 0.5,
  midEntryPenaltySec: 0.015, // phạt vào dao giữa đoạn trơn (drag knife để lại khấc)
  acuteCornerPenaltySec: 0.008, // phạt nhẹ mũi quá nhọn khi dùng drag-knife
  allowReverseOpen: true, // cho phép cắt đường hở theo 2 chiều (zig-zag)
  allowReverseClosed: false, // giữ chiều cắt kín đồng nhất trừ khi bật
  bandMm: 0, // > 0: chia băng theo trục kéo giấy
  neighbors: 10,
  timeBudgetMs: 120, // ngân sách tối ưu cho mỗi lớp
});

export const TOOLPATH_PRESETS = Object.freeze({
  banded: Object.freeze({
    id: 'banded',
    label: 'Chống lệch giấy (Theo dải Y)',
    description: 'Cắt từng dải ngang 60 mm từ trên xuống dưới, hạn chế kéo giấy lùi gây trượt/lệch đường bế.',
    options: Object.freeze({
      bandMm: 60,
      timeBudgetMs: 90,
      machine: Object.freeze({ backFeedSecPerMm: 0.004 }),
    }),
  }),
  fastest: Object.freeze({
    id: 'fastest',
    label: 'Nhanh nhất (Toàn tờ)',
    description: 'Tối ưu 2-Opt + Or-Opt toàn bộ tờ giấy để quãng đường nhấc dao ngắn nhất (phù hợp máy bế phẳng hút chân không).',
    options: Object.freeze({
      bandMm: 0,
      timeBudgetMs: 120,
      machine: Object.freeze({ backFeedSecPerMm: 0 }),
    }),
  }),
  original: Object.freeze({
    id: 'original',
    label: 'Thứ tự gốc (Chưa tối ưu)',
    description: 'Giữ nguyên thứ tự tem thô ban đầu để đối chiếu mức độ tiết kiệm sau khi tối ưu.',
    options: Object.freeze({
      skipOptimize: true,
    }),
  }),
});

/* ----------------------------- Mô hình thời gian ----------------------------- */

function axisTime(d, v, a) {
  if (d <= EPS) return 0;
  return d <= (v * v) / a ? 2 * Math.sqrt(d / a) : d / v + v / a;
}

/** Giữ nguyên API v1. */
export function estimateStickerRapidSeconds(distanceMm, v = 300, a = 2500) {
  return axisTime(distanceMm, v, a);
}

const pair = (x) => (Array.isArray(x) ? x : [x, x]);

function makePhysicalTravel(m) {
  const [vx, vy] = pair(m.vMax);
  const [ax, ay] = pair(m.accel);
  return (from, to) => {
    const dx = to.start[0] - from.end[0];
    const dy = to.start[1] - from.end[1];
    let t =
      m.mode === 'vector'
        ? axisTime(Math.hypot(dx, dy), vx, ax)
        : Math.max(axisTime(Math.abs(dx), vx, ax), axisTime(Math.abs(dy), vy, ay));
    if (t > 0) t += m.liftSec;
    if (m.knifeRotateSecPerRad > 0 && from.endTan && to.startTan) {
      t += angleBetween(from.endTan, to.startTan) * m.knifeRotateSecPerRad;
    }
    return t;
  };
}

function makeCost(m) {
  const physical = makePhysicalTravel(m);
  const feedSign = m.feedSign === -1 ? -1 : 1;
  return (from, to) => {
    let t = physical(from, to);
    const deltaFeed = (m.feedAxis === 0 ? to.start[0] - from.end[0] : to.start[1] - from.end[1]) * feedSign;
    if (deltaFeed < 0 && m.backFeedSecPerMm > 0) {
      t += -deltaFeed * m.backFeedSecPerMm;
    }
    return t + (to.penalty || 0);
  };
}

/* ------------------------------- Hình học ------------------------------------ */

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const neg = (v) => [-v[0], -v[1]];

function nonZero(...vs) {
  for (const v of vs) if (Math.hypot(v[0], v[1]) > EPS) return v;
  return [1, 0];
}

function angleBetween(a, b) {
  return Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]));
}

function startTan(from, cmd) {
  return cmd.type === 'C'
    ? nonZero(sub(cmd.c1, from), sub(cmd.c2, from), sub(cmd.to, from))
    : nonZero(sub(cmd.to, from));
}

function endTan(from, cmd) {
  return cmd.type === 'C'
    ? nonZero(sub(cmd.to, cmd.c2), sub(cmd.to, cmd.c1), sub(cmd.to, from))
    : nonZero(sub(cmd.to, from));
}

function tanAt(from, cmd, t) {
  if (cmd.type !== 'C') return nonZero(sub(cmd.to, from));
  const u = 1 - t;
  const d = (i) =>
    3 * (u * u * (cmd.c1[i] - from[i]) + 2 * u * t * (cmd.c2[i] - cmd.c1[i]) + t * t * (cmd.to[i] - cmd.c2[i]));
  return nonZero([d(0), d(1)], sub(cmd.to, from));
}

function splitSegment(from, cmd, t) {
  if (cmd.type !== 'C') return [{ type: 'L', to: mix(from, cmd.to, t) }, cmd];
  const a = mix(from, cmd.c1, t);
  const b = mix(cmd.c1, cmd.c2, t);
  const c = mix(cmd.c2, cmd.to, t);
  const d = mix(a, b, t);
  const e = mix(b, c, t);
  const to = mix(d, e, t);
  return [{ type: 'C', c1: a, c2: d, to }, { ...cmd, c1: e, c2: c }];
}

function reverseCommands(cmds) {
  const out = [{ type: 'M', to: cmds.at(-1).to }];
  for (let i = cmds.length - 1; i >= 1; i--) {
    const c = cmds[i];
    const to = cmds[i - 1].to;
    out.push(c.type === 'C' ? { ...c, c1: c.c2, c2: c.c1, to } : { ...c, to });
  }
  return out;
}

function rotateClosed(from, segs, k, t) {
  if (t <= EPS) return [{ type: 'M', to: from[k] }, ...segs.slice(k), ...segs.slice(0, k)];
  const [first, last] = splitSegment(from[k], segs[k], t);
  return [{ type: 'M', to: first.to }, last, ...segs.slice(k + 1), ...segs.slice(0, k), first];
}

/* ---------------------------- Ứng viên điểm vào ------------------------------ */

function buildOptions(path, cfg) {
  const cmds = path.commands;
  const segs = cmds.slice(1);
  const p0 = cmds[0].to;

  if (!path.closed || segs.length === 0) {
    if (segs.length === 0) {
      return [{ start: p0, end: p0, startTan: [1, 0], endTan: [1, 0], penalty: 0, build: () => cmds }];
    }
    const fwd = {
      start: p0,
      end: segs.at(-1).to,
      startTan: startTan(p0, segs[0]),
      endTan: endTan(cmds.at(-2).to, segs.at(-1)),
      penalty: 0,
      build: () => cmds,
    };
    if (!cfg.allowReverseOpen) return [fwd];
    return [
      fwd,
      {
        start: fwd.end,
        end: p0,
        startTan: neg(fwd.endTan),
        endTan: neg(fwd.startTan),
        penalty: 0,
        build: () => reverseCommands(cmds),
      },
    ];
  }

  if (distance(segs.at(-1).to, p0) > EPS) segs.push({ type: 'L', to: p0 });
  const n = segs.length;
  const from = [p0];
  for (const s of segs) from.push(s.to); // from[k] = điểm đầu đoạn k
  const prevOf = (k) => (k - 1 + n) % n;
  const cornerAngle = (k) => angleBetween(endTan(from[prevOf(k)], segs[prevOf(k)]), startTan(from[k], segs[k]));
  const cornerRad = (cfg.cornerDeg * Math.PI) / 180;
  const maxCornerRad = (cfg.maxCornerDeg * Math.PI) / 180;
  const isTangential = (cfg.machine?.knifeRotateSecPerRad || 0) > 0;

  const cornerPenalty = (ang) => {
    if (ang < cornerRad) return cfg.midEntryPenaltySec;
    if (!isTangential && ang > maxCornerRad) return cfg.acuteCornerPenaltySec;
    return 0;
  };

  const candidates = [];
  const addCandidate = (k, t, penalty) => {
    if (t >= 1 - 1e-6) { k = (k + 1) % n; t = 0; }
    const pt = t <= EPS ? from[k] : splitSegment(from[k], segs[k], t)[0].to;
    if (candidates.some((c) => distance(c.pt, pt) < cfg.minEntrySpacingMm)) return;
    candidates.push({ seg: k, t, penalty, pt });
  };

  // 1) Điểm đầu gốc luôn là ứng viên đầu tiên (baseline = v1).
  addCandidate(0, 0, cornerPenalty(cornerAngle(0)));
  // 2) Các góc gãy rõ (ưu tiên góc vuông/gãy vừa phải để không xước mũi quá nhọn trên dao xoay).
  const corners = [];
  for (let k = 1; k < n; k++) {
    const ang = cornerAngle(k);
    if (ang >= cornerRad) corners.push([k, ang, cornerPenalty(ang)]);
  }
  corners
    .sort((a, b) => (a[2] !== b[2] ? a[2] - b[2] : b[1] - a[1]))
    .slice(0, cfg.maxCorners)
    .forEach(([k, , pen]) => addCandidate(k, 0, pen));
  // 3) Rải đều theo chu vi.
  let total = 0;
  const segLen = segs.map((s, k) => {
    const steps = s.type === 'C' ? 8 : 1;
    const acc = [0];
    let prev = from[k];
    for (let st = 1; st <= steps; st++) {
      const p = st === steps ? s.to : splitSegment(from[k], s, st / steps)[0].to;
      acc.push(acc.at(-1) + distance(prev, p));
      prev = p;
    }
    const base = total;
    total += acc.at(-1);
    return { base, acc, steps };
  });
  for (let m = 1; m < cfg.entrySamples && total > EPS; m++) {
    const target = (total * m) / cfg.entrySamples;
    let k = segLen.findIndex((s) => target <= s.base + s.acc.at(-1) + 1e-12);
    if (k < 0) k = n - 1;
    const s = segLen[k];
    const local = target - s.base;
    let st = 1;
    while (st < s.steps && local > s.acc[st]) st++;
    const span = s.acc[st] - s.acc[st - 1];
    addCandidate(k, (st - 1 + (span > 1e-12 ? (local - s.acc[st - 1]) / span : 0)) / s.steps, cfg.midEntryPenaltySec);
  }

  const dirs = cfg.allowReverseClosed ? [1, -1] : [1];
  const options = [];
  for (const c of candidates) {
    const outT = c.t <= EPS ? startTan(from[c.seg], segs[c.seg]) : tanAt(from[c.seg], segs[c.seg], c.t);
    const inT = c.t <= EPS ? endTan(from[prevOf(c.seg)], segs[prevOf(c.seg)]) : outT;
    for (const dir of dirs) {
      options.push({
        start: c.pt,
        end: c.pt,
        penalty: c.penalty,
        startTan: dir > 0 ? outT : neg(inT),
        endTan: dir > 0 ? inT : neg(outT),
        build: () => {
          const r = rotateClosed(from, segs, c.seg, c.t);
          return dir > 0 ? r : reverseCommands(r);
        },
      });
    }
  }
  return options;
}

function repPoint(job) {
  let x = 0;
  let y = 0;
  for (const o of job.options) { x += o.start[0]; y += o.start[1]; }
  return [x / job.options.length, y / job.options.length];
}

/* ------------------------------ Láng giềng KNN ------------------------------- */

function buildNeighbors(points, k) {
  const n = points.length;
  k = Math.min(k, n - 1);
  if (k <= 0) return points.map(() => []);

  // Fast exact O(n²) path for typical sticker sheets & bands (n <= 256 takes < 0.5 ms, immune to collinearity)
  if (n <= 256) {
    return points.map((p, i) => {
      const dists = [];
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const dx = p[0] - points[j][0];
        const dy = p[1] - points[j][1];
        dists.push([j, dx * dx + dy * dy]);
      }
      dists.sort((a, b) => a[1] - b[1]);
      return dists.slice(0, k).map(([j]) => j);
    });
  }

  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of points) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  const spanX = x1 - x0;
  const spanY = y1 - y0;
  // Use max(spanX, spanY) so collinear/thin bands never collapse cell size to ~0
  const maxSpan = Math.max(spanX, spanY, 1);
  const cell = Math.max(1e-3, (maxSpan / Math.sqrt(n)) * 1.5);
  const key = (gx, gy) => gx * 1e6 + gy;
  const cellOf = ([x, y]) => [Math.floor((x - x0) / cell), Math.floor((y - y0) / cell)];
  const grid = new Map();
  points.forEach((p, i) => {
    const kk = key(...cellOf(p));
    if (!grid.has(kk)) grid.set(kk, []);
    grid.get(kk).push(i);
  });
  const maxR = Math.min(64, Math.ceil(maxSpan / cell) + 1);
  return points.map((p, i) => {
    const [gx, gy] = cellOf(p);
    const found = [];
    const visitCell = (cx, cy) => {
      const bucket = grid.get(key(cx, cy));
      if (!bucket) return;
      for (const j of bucket) if (j !== i) found.push(j);
    };
    visitCell(gx, gy);
    for (let r = 1; r <= maxR; r++) {
      // Scan ONLY the 4 perimeter edges of ring r (O(r) instead of O(r²))
      for (let dx = -r; dx <= r; dx++) {
        visitCell(gx + dx, gy - r);
        visitCell(gx + dx, gy + r);
      }
      for (let dy = -r + 1; dy <= r - 1; dy++) {
        visitCell(gx - r, gy + dy);
        visitCell(gx + r, gy + dy);
      }
      if (found.length >= k) break;
    }
    if (found.length < k) {
      // Fallback for extreme outliers beyond 64 grid cells
      for (let j = 0; j < n; j++) if (j !== i) found.push(j);
    }
    return found
      .map((j) => [j, distance(p, points[j])])
      .sort((a, b) => a[1] - b[1])
      .slice(0, k)
      .map(([j]) => j);
  });
}

/* -------------------------------- Lời giải ----------------------------------- */

function greedyOrder(jobs, startNode, cost, nbrs) {
  const n = jobs.length;
  const visited = new Uint8Array(n);
  const order = [];
  let node = startNode;
  let last = -1;
  while (order.length < n) {
    let bestJ = -1, bestOpt = null, bestC = Infinity;
    const scan = (j) => {
      if (visited[j] || jobs[j].requires.some((b) => !visited[b])) return;
      for (const opt of jobs[j].options) {
        const c = cost(node, opt);
        if (c < bestC) { bestC = c; bestJ = j; bestOpt = opt; }
      }
    };
    if (last >= 0) nbrs[last].forEach(scan);
    if (bestJ < 0) for (let j = 0; j < n; j++) scan(j);
    if (bestJ < 0) throw new Error('Phụ thuộc lỗ/viền bị vòng lặp — không thể sắp thứ tự cắt.');
    visited[bestJ] = 1;
    order.push(bestJ);
    node = bestOpt;
    last = bestJ;
  }
  return order;
}

/** DP (Viterbi) chọn điểm vào tối ưu cho một thứ tự cố định. */
function chooseEntries(jobs, order, startNode, cost) {
  let prior = [startNode];
  let costs = [0];
  const parents = [];
  for (const j of order) {
    const opts = jobs[j].options;
    const par = new Uint16Array(opts.length);
    const next = opts.map((opt, i) => {
      let best = Infinity;
      for (let k = 0; k < prior.length; k++) {
        const c = costs[k] + cost(prior[k], opt);
        if (c < best) { best = c; par[i] = k; }
      }
      return best;
    });
    parents.push(par);
    prior = opts;
    costs = next;
  }
  let k = 0;
  for (let i = 1; i < costs.length; i++) if (costs[i] < costs[k]) k = i;
  const seconds = costs[k];
  const options = new Array(order.length);
  for (let i = order.length - 1; i >= 0; i--) {
    options[i] = jobs[order[i]].options[k];
    k = parents[i][k];
  }
  return { order: [...order], options, seconds };
}

/** 2-opt + Or-opt với danh sách láng giềng, first-improvement, có kiểm tra ràng buộc lỗ-trước-viền. */
function localSearch(jobs, route, startNode, cost, nbrs, dependents, deadline) {
  const ord = [...route.order];
  const ent = [...route.options];
  const n = ord.length;
  const pos = new Int32Array(jobs.length);
  const fwd = new Float64Array(n);
  const rev = new Float64Array(n);
  const rebuild = () => {
    for (let i = 0; i < n; i++) pos[ord[i]] = i;
    for (let i = 1; i < n; i++) {
      fwd[i] = fwd[i - 1] + cost(ent[i - 1], ent[i]);
      rev[i] = rev[i - 1] + cost(ent[i], ent[i - 1]);
    }
  };
  const node = (i) => (i < 0 ? startNode : ent[i]);
  const at = (i) => (i < n ? ent[i] : null);
  const c = (a, b) => (a && b ? cost(a, b) : 0);
  const TOL = 1e-7;

  const twoOptDelta = (i, j) =>
    c(node(i - 1), ent[j]) - c(node(i - 1), ent[i]) +
    c(ent[i], at(j + 1)) - c(ent[j], at(j + 1)) +
    (rev[j] - rev[i]) - (fwd[j] - fwd[i]);
  const twoOptValid = (i, j) => {
    for (let m = i; m <= j; m++) for (const b of jobs[ord[m]].requires) if (pos[b] >= i) return false;
    return true;
  };
  const reverse = (a, b) => {
    for (; a < b; a++, b--) {
      [ord[a], ord[b]] = [ord[b], ord[a]];
      [ent[a], ent[b]] = [ent[b], ent[a]];
    }
  };

  const orDelta = (i, L, p) => {
    const a = node(i - 1), s = ent[i], e = ent[i + L - 1], b = at(i + L);
    const x = node(p), y = at(p + 1);
    return c(a, b) - c(a, s) - c(e, b) + c(x, s) + c(e, y) - c(x, y);
  };
  const orValid = (i, L, p) => {
    for (let m = i; m < i + L; m++) {
      const J = ord[m];
      if (p >= i + L) {
        for (const d of dependents[J]) if (pos[d] >= i + L && pos[d] <= p) return false;
      } else {
        for (const b of jobs[J].requires) if (pos[b] > p && pos[b] < i) return false;
      }
    }
    return true;
  };
  const orApply = (i, L, p) => {
    const bo = ord.splice(i, L);
    const be = ent.splice(i, L);
    const ins = p >= i + L ? p - L + 1 : p + 1;
    ord.splice(ins, 0, ...bo);
    ent.splice(ins, 0, ...be);
  };

  rebuild();
  let improved = true;
  while (improved && now() < deadline) {
    improved = false;
    for (let i = 0; i < n && now() < deadline; i++) {
      // 2-opt
      for (const nb of nbrs[ord[Math.max(0, i - 1)]]) {
        const q = pos[nb];
        let a = -1, b = -1;
        if (q > i) { a = i; b = q; } else if (q + 1 < i - 1) { a = q + 1; b = i - 1; }
        if (a >= 0 && twoOptDelta(a, b) < -TOL && twoOptValid(a, b)) {
          reverse(a, b); rebuild(); improved = true;
          break;
        }
      }
      // Or-opt: dời khối 1–3 job tới cạnh láng giềng
      let moved = false;
      for (let L = 1; L <= 3 && i + L <= n && !moved; L++) {
        for (const nb of nbrs[ord[i]]) {
          const q = pos[nb];
          for (const p of [q - 1, q]) {
            if (p >= i - 1 && p < i + L) continue;
            if (orDelta(i, L, p) < -TOL && orValid(i, L, p)) {
              orApply(i, L, p); rebuild(); improved = true; moved = true;
              break;
            }
          }
          if (moved) break;
        }
      }
    }
  }
  return ord;
}

function solve(jobs, start, cost, cfg, deadline) {
  const startNode = { end: start };
  const identity = jobs.map((_, i) => i);
  if (jobs.length === 1) return chooseEntries(jobs, identity, startNode, cost);
  const nbrs = buildNeighbors(jobs.map(repPoint), cfg.neighbors);
  if (useRust) return rustSolve(jobs,start,cfg,nbrs,deadline);
  const dependents = jobs.map(() => []);
  jobs.forEach((job, i) => job.requires.forEach((b) => dependents[b].push(i)));
  const seeds = [identity, greedyOrder(jobs, startNode, cost, nbrs)];
  let best = null;
  seeds.forEach((seed, s) => {
    const seedDeadline = now() + Math.max(0, deadline - now()) / (seeds.length - s);
    let cur = chooseEntries(jobs, seed, startNode, cost);
    for (let round = 0; round < 8 && now() < seedDeadline; round++) {
      const order = localSearch(jobs, cur, startNode, cost, nbrs, dependents, seedDeadline);
      const next = chooseEntries(jobs, order, startNode, cost);
      if (next.seconds >= cur.seconds - 1e-9) break;
      cur = next;
    }
    if (!best || cur.seconds < best.seconds) best = cur;
  });
  return best;
}

const toPicks = (r) => r.order.map((j, i) => [j, r.options[i]]);

/** Chia băng theo trục kéo giấy; lỗ luôn rơi vào băng <= băng của viền chứa nó. */
function solveBanded(jobs, start, cost, cfg, deadline) {
  const f = cfg.machine.feedAxis;
  const feedSign = cfg.machine.feedSign === -1 ? -1 : 1;
  const band = jobs.map((job) => Math.floor((repPoint(job)[f] * feedSign) / cfg.bandMm));
  for (let i = jobs.length - 1; i >= 0; i--) for (const b of jobs[i].requires) band[b] = Math.min(band[b], band[i]);
  const groups = new Map();
  band.forEach((b, i) => {
    if (!groups.has(b)) groups.set(b, []);
    groups.get(b).push(i);
  });
  const picks = [];
  let position = start;
  let remaining = jobs.length;
  for (const kb of [...groups.keys()].sort((a, b) => a - b)) {
    const idx = groups.get(kb);
    const local = new Map(idx.map((g, l) => [g, l]));
    const sub = idx.map((g) => ({
      options: jobs[g].options,
      requires: jobs[g].requires.filter((b) => local.has(b)).map((b) => local.get(b)),
    }));
    const bandDeadline = now() + (Math.max(0, deadline - now()) * idx.length) / remaining;
    const r = solve(sub, position, cost, cfg, bandDeadline);
    r.order.forEach((l, i) => picks.push([idx[l], r.options[i]]));
    position = r.options.at(-1).end;
    remaining -= idx.length;
  }
  return picks;
}

function measureChainMetrics(list, start, machine, costFn, physicalFn) {
  const feedSign = machine.feedSign === -1 ? -1 : 1;
  let prev = { end: start };
  let objectiveSeconds = 0;
  let travelSeconds = 0;
  let travelMm = 0;
  let backFeedMm = 0;
  let lifts = 0;
  for (const opt of list) {
    const d = distance(prev.end, opt.start);
    objectiveSeconds += costFn(prev, opt);
    travelSeconds += physicalFn(prev, opt);
    travelMm += d;
    if (d > 1e-4) lifts += 1;
    const deltaFeed = (machine.feedAxis === 0 ? opt.start[0] - prev.end[0] : opt.start[1] - prev.end[1]) * feedSign;
    if (deltaFeed < 0) backFeedMm += -deltaFeed;
    prev = opt;
  }
  return { objectiveSeconds, travelSeconds, travelMm, backFeedMm, lifts };
}

/* --------------------------------- API ---------------------------------------- */

/**
 * @param paths   [{ commands, closed, requires, line, ... }] — requires trỏ tới job đứng trước trong cùng lớp
 * @param start   [x, y] mm — vị trí dao khi bắt đầu lớp
 * @param options Partial<DEFAULT_TOOLPATH_OPTIONS> & { machine?: Partial<DEFAULT_CUT_MACHINE>, skipOptimize?: boolean }
 * @returns { paths, seconds, baselineSeconds, travelSeconds, baselineTravelSeconds, travelMm, baselineTravelMm, backFeedMm, baselineBackFeedMm, lifts, savedPercent }
 */
export function optimizeStickerCutLayerWithStats(paths, start = [0, 0], options = {}) {
  if (!paths?.length) {
    return {
      paths: paths || [],
      seconds: 0,
      baselineSeconds: 0,
      travelSeconds: 0,
      baselineTravelSeconds: 0,
      travelMm: 0,
      baselineTravelMm: 0,
      backFeedMm: 0,
      baselineBackFeedMm: 0,
      lifts: 0,
      savedPercent: 0,
    };
  }
  const machine = { ...DEFAULT_CUT_MACHINE, ...(options.machine || {}) };
  const cfg = { ...DEFAULT_TOOLPATH_OPTIONS, ...options, machine };
  const cost = makeCost(machine);
  const physical = makePhysicalTravel(machine);
  const jobs = paths.map((p) => ({ requires: p.requires || [], options: buildOptions(p, cfg) }));

  const baselineOpts = jobs.map((job) => job.options[0]);
  const baseMetrics = measureChainMetrics(baselineOpts, start, machine, cost, physical);

  if (options.skipOptimize) {
    return {
      paths: paths.map((p) => ({ ...p })),
      seconds: baseMetrics.travelSeconds,
      baselineSeconds: baseMetrics.travelSeconds,
      travelSeconds: baseMetrics.travelSeconds,
      baselineTravelSeconds: baseMetrics.travelSeconds,
      travelMm: baseMetrics.travelMm,
      baselineTravelMm: baseMetrics.travelMm,
      backFeedMm: baseMetrics.backFeedMm,
      baselineBackFeedMm: baseMetrics.backFeedMm,
      lifts: baseMetrics.lifts,
      savedPercent: 0,
    };
  }

  const deadline = now() + cfg.timeBudgetMs;
  const picks =
    cfg.bandMm > 0
      ? solveBanded(jobs, start, cost, cfg, deadline)
      : toPicks(solve(jobs, start, cost, cfg, deadline));
  const optMetrics = measureChainMetrics(
    picks.map(([, o]) => o),
    start,
    machine,
    cost,
    physical
  );
  const savedPercent =
    baseMetrics.travelSeconds > EPS
      ? Math.max(0, ((baseMetrics.travelSeconds - optMetrics.travelSeconds) / baseMetrics.travelSeconds) * 100)
      : 0;

  return {
    paths: picks.map(([j, opt]) => ({ ...paths[j], commands: opt.build() })),
    seconds: optMetrics.travelSeconds,
    baselineSeconds: baseMetrics.travelSeconds,
    travelSeconds: optMetrics.travelSeconds,
    baselineTravelSeconds: baseMetrics.travelSeconds,
    travelMm: optMetrics.travelMm,
    baselineTravelMm: baseMetrics.travelMm,
    backFeedMm: optMetrics.backFeedMm,
    baselineBackFeedMm: baseMetrics.backFeedMm,
    lifts: optMetrics.lifts,
    savedPercent,
  };
}

/** Giữ nguyên chữ ký v1 (thêm tham số options tùy chọn). */
export function optimizeStickerCutLayer(paths, start = [0, 0], options = {}) {
  return optimizeStickerCutLayerWithStats(paths, start, options).paths;
}
