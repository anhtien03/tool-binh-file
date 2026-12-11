const ENTRY_COUNT = 16;
const RAPID_MM_PER_SECOND = 300;
const RAPID_ACCEL_MM_PER_SECOND_SQUARED = 2500;

export function estimateStickerRapidSeconds(distance) {
  return distance <= RAPID_MM_PER_SECOND ** 2 / RAPID_ACCEL_MM_PER_SECOND_SQUARED
    ? 2 * Math.sqrt(distance / RAPID_ACCEL_MM_PER_SECOND_SQUARED)
    : distance / RAPID_MM_PER_SECOND + RAPID_MM_PER_SECOND / RAPID_ACCEL_MM_PER_SECOND_SQUARED;
}

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const rapid = (a, b) => estimateStickerRapidSeconds(distance(a, b));
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

function splitSegment(from, cmd, t) {
  if (cmd.type !== 'C') {
    const to = mix(from, cmd.to, t);
    return [{ type: 'L', to }, cmd];
  }
  const a = mix(from, cmd.c1, t);
  const b = mix(cmd.c1, cmd.c2, t);
  const c = mix(cmd.c2, cmd.to, t);
  const d = mix(a, b, t);
  const e = mix(b, c, t);
  const to = mix(d, e, t);
  return [{ type: 'C', c1: a, c2: d, to }, { ...cmd, c1: e, c2: c }];
}

function entryOptions({ commands, closed }) {
  const start = commands[0].to;
  const end = commands.at(-1).to;
  if (!closed) return [{ start, end }];
  const options = [{ start, end: start }];
  const segments = commands.slice(1);
  if (distance(end, start) > 1e-9) segments.push({ type: 'L', to: start });
  const samples = [];
  let length = 0;
  let from = start;
  for (const [index, cmd] of segments.entries()) {
    const steps = cmd.type === 'C' ? 8 : 1;
    let prev = from;
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      const to = step === steps ? cmd.to : splitSegment(from, cmd, t)[0].to;
      const size = distance(prev, to);
      if (size > 1e-9) samples.push({ length, size, from, cmd, index, step, steps });
      length += size;
      prev = to;
    }
    from = cmd.to;
  }
  let sampleIndex = 0;
  for (let i = 1; i < ENTRY_COUNT && length > 1e-9; i++) {
    const target = length * i / ENTRY_COUNT;
    while (sampleIndex < samples.length - 1 && target > samples[sampleIndex].length + samples[sampleIndex].size) sampleIndex++;
    const sample = samples[sampleIndex];
    const { from, cmd, index, step, steps } = sample;
    const t = (step - 1 + (target - sample.length) / sample.size) / steps;
    const [first, last] = splitSegment(from, cmd, t);
    options.push({
      start: first.to,
      end: first.to,
      rotate: () => [
        { type: 'M', to: first.to },
        ...(t < 1 - 1e-9 ? [last] : []),
        ...segments.slice(index + 1),
        ...segments.slice(0, index),
        ...(t > 1e-9 ? [first] : []),
      ],
    });
  }
  return options;
}

function nearestRoute(jobs, start) {
  const visited = new Uint8Array(jobs.length);
  const route = [];
  let position = start;
  while (route.length < jobs.length) {
    let bestIndex = -1;
    let bestOption = null;
    let bestDistance = Infinity;
    for (const [index, job] of jobs.entries()) {
      if (visited[index] || job.requires.some((before) => !visited[before])) continue;
      for (const option of job.options) {
        const dx = position[0] - option.start[0];
        const dy = position[1] - option.start[1];
        const squared = dx * dx + dy * dy;
        if (squared >= bestDistance) continue;
        bestIndex = index;
        bestOption = option;
        bestDistance = squared;
      }
    }
    route.push(bestIndex);
    visited[bestIndex] = 1;
    position = bestOption.end;
  }
  return route;
}

function chooseEntries(jobs, order, start) {
  let prior = [{ end: start }];
  let costs = [0];
  const parents = [];
  for (const index of order) {
    const options = jobs[index].options;
    const previous = new Uint8Array(options.length);
    const next = options.map((option, i) => {
      let best = Infinity;
      for (const [j, from] of prior.entries()) {
        const cost = costs[j] + rapid(from.end, option.start);
        if (cost >= best) continue;
        best = cost;
        previous[i] = j;
      }
      return best;
    });
    parents.push(previous);
    prior = options;
    costs = next;
  }
  let entry = costs.indexOf(Math.min(...costs));
  const seconds = costs[entry];
  const options = new Array(order.length);
  for (let i = order.length - 1; i >= 0; i--) {
    options[i] = jobs[order[i]].options[entry];
    entry = parents[i][entry];
  }
  return { order, options, seconds };
}

function improveOrder(jobs, route, start) {
  const order = [...route.order];
  const entries = [...route.options];
  const n = order.length;
  const limits = new Int32Array(n);
  const position = new Int32Array(n);
  const reverseDelta = new Float64Array(n);
  const limit = Math.min(36, Math.max(2, Math.floor(900000 / (n * n))));
  for (let pass = 0; pass < limit; pass++) {
    limits.fill(n);
    for (let i = 0; i < n; i++) position[order[i]] = i;
    for (let i = 0; i < n; i++) {
      for (const before of jobs[order[i]].requires) limits[position[before]] = Math.min(limits[position[before]], i);
      if (i > 0) {
        const a = entries[i - 1];
        const b = entries[i];
        reverseDelta[i] = reverseDelta[i - 1] + rapid(b.end, a.start) - rapid(a.end, b.start);
      }
    }
    for (let i = n - 2; i >= 0; i--) limits[i] = Math.min(limits[i], limits[i + 1]);

    let best = -1e-8;
    let first = -1;
    let last = -1;
    for (let i = 0; i < n - 1; i++) {
      const previous = i === 0 ? start : entries[i - 1].end;
      const oldEntry = rapid(previous, entries[i].start);
      for (let j = i + 1; j < limits[i]; j++) {
        const next = entries[j + 1];
        const exitDelta = next ? rapid(entries[i].end, next.start) - rapid(entries[j].end, next.start) : 0;
        const delta = rapid(previous, entries[j].start) - oldEntry + exitDelta + reverseDelta[j] - reverseDelta[i];
        if (delta >= best) continue;
        best = delta;
        first = i;
        last = j;
      }
    }
    if (first < 0) break;
    for (let a = first, b = last; a < b; a++, b--) {
      [entries[a], entries[b]] = [entries[b], entries[a]];
      [order[a], order[b]] = [order[b], order[a]];
    }
  }
  return order;
}

/** Jobs arrive in valid source order. Dependencies reference earlier jobs in the same layer. */
export function optimizeStickerCutLayer(paths, start) {
  if (paths.length < 2) return paths;
  const jobs = paths.map((path) => ({ ...path, options: entryOptions(path) }));
  const originalOrder = paths.map((_, i) => i);
  let best = chooseEntries(jobs, originalOrder, start);
  for (const seed of [best, chooseEntries(jobs, nearestRoute(jobs, start), start)]) {
    let current = seed;
    for (let pass = 0; pass < 5; pass++) {
      const order = improveOrder(jobs, current, start);
      const next = chooseEntries(jobs, order, start);
      if (next.seconds >= current.seconds - 1e-8) break;
      current = next;
    }
    if (current.seconds < best.seconds) best = current;
  }
  return best.order.map((index, i) => {
    const path = paths[index];
    const option = best.options[i];
    return option.rotate ? { ...path, commands: option.rotate() } : path;
  });
}
