// Both boards and all 32 alignments of the CUT and BLEED masks share a word buffer.
struct Mask<'a> {
    width: usize,
    height: usize,
    pad: i32,
    words: &'a [u32],
    offset: [usize; 32],
}
impl<'a> Mask<'a> {
    fn read(w: &mut &'a [u32]) -> Self {
        let (width, height, pad) = (w[0] as usize, w[1] as usize, w[2] as i32);
        let mut next = 3;
        let offset = std::array::from_fn(|i| {
            let start = next;
            next += height * (width + i).div_ceil(32);
            start
        });
        let (words, rest) = w.split_at(next);
        *w = rest;
        Self {
            width,
            height,
            pad,
            words,
            offset,
        }
    }
    fn hit(&self, board: &[u32], stride: usize, x: i32, y: i32) -> bool {
        let (x, y) = (x - self.pad, y - self.pad);
        let rows = board.len() / stride;
        if x < 0 || y < 0 || y + self.height as i32 > rows as i32 {
            let n = self.width.div_ceil(32);
            for dy in 0..self.height {
                for dx in 0..n {
                    let mut bits = self.words[self.offset[0] + dy * n + dx];
                    while bits != 0 {
                        let col = (x + (32 * dx + bits.trailing_zeros() as usize) as i32) as usize;
                        let row = (y + dy as i32) as usize;
                        if row >= rows
                            || col >= stride * 32
                            || board[row * stride + col / 32] & (1 << (col % 32)) != 0
                        {
                            return true;
                        }
                        bits &= bits - 1;
                    }
                }
            }
            return false;
        }
        let shift = x as usize % 32;
        let n = (self.width + shift).div_ceil(32);
        let left = x as usize / 32;
        if left + n > stride {
            return true;
        }
        let mut a = y as usize * stride + left;
        let mut b = self.offset[shift];
        for _ in 0..self.height {
            for k in 0..n {
                if board[a + k] & self.words[b + k] != 0 {
                    return true;
                }
            }
            a += stride;
            b += n;
        }
        false
    }
}
pub fn scan(d: &[f64], w: &[u32]) -> Vec<f64> {
    let [stride, rows, minx, miny, maxx, maxy, step, cell, bw, bh, sheet, center] =
        *d.first_chunk::<12>().unwrap();
    let stride = stride as usize;
    let n = stride * rows as usize;
    let (cuts, w) = w.split_at(n);
    let (bleeds, mut rest) = w.split_at(n);
    let cut = Mask::read(&mut rest);
    let bleed = Mask::read(&mut rest);
    let free = |x, y| !cut.hit(cuts, stride, x, y) && !bleed.hit(bleeds, stride, x, y);
    let mut best: Vec<[f64; 3]> = Vec::with_capacity(5);
    let mut first = f64::INFINITY;
    let left = center == 0.;
    for gy in (miny as i32..=maxy as i32).step_by(step as usize) {
        let base = gy as f64 * cell;
        if left && best.len() >= 2 && base + bh * 0.22 > best.last().unwrap()[2] {
            break;
        }
        for gx in (minx as i32..=maxx as i32).step_by(step as usize) {
            if !free(gx, gy) {
                continue;
            }
            let mut x = gx;
            let mut y = gy;
            if step > 1. {
                if y > miny as i32 && free(x, y - 1) {
                    y -= 1
                }
                if x > minx as i32 && free(x - 1, y) {
                    x -= 1
                }
            }
            let (x, y) = (x as f64 * cell, y as f64 * cell);
            let score = if left {
                y + bh * 0.22 + x * 0.14
            } else {
                y + bh * 0.25 + (x + bw * 0.5 - sheet * 0.5).abs() * 0.14
            };
            let pos = best.partition_point(|c| c[2] <= score);
            if pos < 4 {
                best.insert(pos, [x, y, score]);
                best.truncate(4)
            }
            first = first.min(y);
            if left {
                break;
            }
        }
        if left && base > first + 6. {
            break;
        }
    }
    best.into_iter().flatten().collect()
}

// Scanline fill plus edge sampling to preserve sub-cell tips. Dilation uses
// the nearest occupied row in each column, then a radius-limited row pass.
pub fn mask(d: &[f64]) -> Vec<f64> {
    let [w, h, pad, cell, dilate] = *d.first_chunk::<5>().unwrap();
    let (w, h) = (w as usize, h as usize);
    let poly: Vec<_> = d[5..].chunks_exact(2).map(crate::pt).collect();
    let mut raw = vec![0.; w * h];
    if poly.len() < 3 {
        return raw;
    }
    let origin = -pad * cell;
    let mut xs = Vec::new();
    let edges = || poly.iter().zip(poly.iter().cycle().skip(1));
    for y in 0..h {
        let ym = origin + (y as f64 + 0.5) * cell;
        xs.clear();
        for (&[x1, y1], &[x2, y2]) in edges() {
            if (y1 <= ym) != (y2 <= ym) {
                xs.push(x1 + (ym - y1) * (x2 - x1) / (y2 - y1))
            }
        }
        xs.sort_unstable_by(f64::total_cmp);
        for pair in xs.chunks_exact(2) {
            let l = ((pair[0] - origin) / cell).floor() as usize;
            let r = (((pair[1] - origin) / cell).ceil() as usize).min(w - 1);
            if l <= r {
                raw[y * w + l..=y * w + r].fill(1.)
            }
        }
    }
    for (&[a, b], &[c, e]) in edges() {
        let steps = (((c - a).hypot(e - b) / (cell * 0.5)).ceil() as usize).max(1);
        for i in 0..=steps {
            let u = i as f64 / steps as f64;
            let x = ((a + (c - a) * u - origin) / cell).floor() as isize as usize;
            let y = ((b + (e - b) * u - origin) / cell).floor() as isize as usize;
            if x < w && y < h {
                raw[y * w + x] = 1.
            }
        }
    }
    if dilate <= 0.0001 {
        return raw;
    }
    let radius = dilate / cell;
    let r = radius.floor() as usize;
    let mut g = vec![f64::INFINITY; w * h];
    for i in 0..w * h {
        if raw[i] > 0. {
            g[i] = 0.
        } else if i >= w {
            g[i] = g[i - w] + 1.
        }
    }
    for i in (0..w * (h - 1)).rev() {
        g[i] = g[i].min(g[i + w] + 1.)
    }
    for (line, out) in g.chunks_exact(w).zip(raw.chunks_exact_mut(w)) {
        for (x, v) in out.iter_mut().enumerate() {
            if (x.saturating_sub(r)..=(x + r).min(w - 1)).any(|j| {
                let dx = x.abs_diff(j) as f64;
                dx * dx + line[j] * line[j] <= radius * radius
            }) {
                *v = 1.
            }
        }
    }
    raw
}
