use super::{pt, Pt};
#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
extern "C" {
    fn clock_ms() -> f64;
}
#[cfg(not(target_arch = "wasm32"))]
fn now() -> f64 {
    static START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    START
        .get_or_init(std::time::Instant::now)
        .elapsed()
        .as_secs_f64()
        * 1000.
}
#[cfg(target_arch = "wasm32")]
fn now() -> f64 {
    unsafe { clock_ms() }
}
#[derive(Clone, Copy, Default)]
struct Entry {
    start: Pt,
    end: Pt,
    enter: Pt,
    exit: Pt,
    penalty: f64,
}
struct Job {
    opts: Vec<Entry>,
    deps: Vec<usize>,
    neighbors: Vec<usize>,
}
struct Solver<'a> {
    jobs: Vec<Job>,
    start: Entry,
    m: &'a [f64],
}
struct Route {
    order: Vec<usize>,
    indices: Vec<usize>,
    seconds: f64,
}
fn time(d: f64, v: f64, a: f64) -> f64 {
    if d <= 1e-9 {
        0.
    } else if d <= v * v / a {
        2. * (d / a).sqrt()
    } else {
        d / v + v / a
    }
}
impl Solver<'_> {
    fn cost(&self, a: Entry, b: Entry) -> f64 {
        let m = self.m;
        let dx = b.start[0] - a.end[0];
        let dy = b.start[1] - a.end[1];
        let mut t = if m[0] > 0. {
            time(dx.hypot(dy), m[1], m[3])
        } else {
            time(dx.abs(), m[1], m[3]).max(time(dy.abs(), m[2], m[4]))
        };
        if t > 0. {
            t += m[5]
        }
        if m[6] > 0. && a.exit != [0., 0.] {
            let [u, v] = a.exit;
            let [x, y] = b.enter;
            t += (u * y - v * x).atan2(u * x + v * y).abs() * m[6];
        }
        let feed = if m[7] == 0. { dx } else { dy } * m[8];
        if feed < 0. && m[9] > 0. {
            t -= feed * m[9]
        }
        t + b.penalty
    }
    fn greedy(&self) -> Vec<usize> {
        let n = self.jobs.len();
        let mut seen = vec![false; n];
        let mut order: Vec<usize> = Vec::with_capacity(n);
        let mut entry = self.start;
        while order.len() < n {
            let mut best = (f64::INFINITY, n, entry);
            let scan = |j: usize, best: &mut (f64, usize, Entry)| {
                let job = &self.jobs[j];
                if seen[j] || job.deps.iter().any(|&k| !seen[k]) {
                    return;
                }
                for &opt in &job.opts {
                    let c = self.cost(entry, opt);
                    if c < best.0 {
                        *best = (c, j, opt)
                    }
                }
            };
            if let Some(&i) = order.last() {
                for &j in &self.jobs[i].neighbors {
                    scan(j, &mut best)
                }
            }
            if best.1 == n {
                for j in 0..n {
                    scan(j, &mut best)
                }
            }
            if best.1 == n {
                return Vec::new();
            }
            seen[best.1] = true;
            order.push(best.1);
            entry = best.2;
        }
        order
    }
    // Dynamic programming chooses the entry point and direction for each path.
    fn choose(&self, order: Vec<usize>) -> Route {
        let mut prev = std::slice::from_ref(&self.start);
        let mut costs = vec![0.];
        let mut parents = Vec::new();
        for &j in &order {
            let opts = &self.jobs[j].opts;
            let mut next = vec![f64::INFINITY; opts.len()];
            let mut back = vec![0; opts.len()];
            for (i, &o) in opts.iter().enumerate() {
                for (k, &p) in prev.iter().enumerate() {
                    let c = costs[k] + self.cost(p, o);
                    if c < next[i] {
                        next[i] = c;
                        back[i] = k
                    }
                }
            }
            parents.push(back);
            prev = opts;
            costs = next;
        }
        let mut k = 0;
        for i in 1..costs.len() {
            if costs[i] < costs[k] {
                k = i
            }
        }
        let seconds = costs[k];
        let mut indices = vec![0; order.len()];
        for i in (0..order.len()).rev() {
            indices[i] = k;
            k = parents[i][k]
        }
        Route {
            order,
            indices,
            seconds,
        }
    }
    fn search(&self, route: &Route, deadline: f64) -> Vec<usize> {
        let mut order = route.order.clone();
        let n = order.len();
        let mut entries = vec![self.start; n];
        for (i, &j) in order.iter().enumerate() {
            entries[j] = self.jobs[j].opts[route.indices[i]]
        }
        let mut pos = vec![0; n];
        let mut fw = vec![0.; n];
        let mut rev = vec![0.; n];
        let rebuild = |ord: &[usize], pos: &mut [usize], fw: &mut [f64], rev: &mut [f64]| {
            for (i, &j) in ord.iter().enumerate() {
                pos[j] = i;
                if i > 0 {
                    let (a, b) = (entries[ord[i - 1]], entries[j]);
                    fw[i] = fw[i - 1] + self.cost(a, b);
                    rev[i] = rev[i - 1] + self.cost(b, a);
                }
            }
        };
        let valid = |ord: &[usize]| {
            let mut seen = vec![false; n];
            for &j in ord {
                if self.jobs[j].deps.iter().any(|&b| !seen[b]) {
                    return false;
                }
                seen[j] = true;
            }
            true
        };
        // Index n represents the incoming position when used on the left, and the
        // uncharged end of the path when used on the right.
        let c = |a: usize, b: usize, ord: &[usize]| {
            if b >= n {
                0.
            } else {
                self.cost(
                    if a >= n { self.start } else { entries[ord[a]] },
                    entries[ord[b]],
                )
            }
        };
        rebuild(&order, &mut pos, &mut fw, &mut rev);
        loop {
            let mut improved = false;
            for i in 0..n {
                if now() >= deadline {
                    return order;
                }
                for &near in &self.jobs[order[i.saturating_sub(1)]].neighbors {
                    let q = pos[near];
                    let (a, b) = if q > i {
                        (i, q)
                    } else if q + 2 < i {
                        (q + 1, i - 1)
                    } else {
                        continue;
                    };
                    let l = a.wrapping_sub(1);
                    let r = b + 1;
                    let cost = |x, y| c(x, y, &order);
                    let delta = cost(l, b) - cost(l, a) + cost(a, r) - cost(b, r)
                        + (rev[b] - rev[a])
                        - (fw[b] - fw[a]);
                    if delta < -1e-7 {
                        order[a..=b].reverse();
                        if valid(&order) {
                            rebuild(&order, &mut pos, &mut fw, &mut rev);
                            improved = true;
                            break;
                        }
                        order[a..=b].reverse();
                    }
                }
                'moves: for len in 1..=3.min(n - i) {
                    for &near in &self.jobs[order[i]].neighbors {
                        let q = pos[near];
                        for dest in [q, q + 1] {
                            if dest >= i && dest <= i + len {
                                continue;
                            }
                            let a = i.wrapping_sub(1);
                            let b = i + len;
                            let x = dest.wrapping_sub(1);
                            let cost = |p, q| c(p, q, &order);
                            let delta = cost(a, b) - cost(a, i) - cost(b - 1, b)
                                + cost(x, i)
                                + cost(b - 1, dest)
                                - cost(x, dest);
                            if delta < -1e-7 {
                                let mut trial = order.clone();
                                if dest < i {
                                    trial[dest..b].rotate_right(len)
                                } else {
                                    trial[i..dest].rotate_left(len)
                                }
                                if valid(&trial) {
                                    order = trial;
                                    rebuild(&order, &mut pos, &mut fw, &mut rev);
                                    improved = true;
                                    break 'moves;
                                }
                            }
                        }
                    }
                }
            }
            if !improved {
                return order;
            }
        }
    }
}
pub fn solve(d: &[f64]) -> Vec<f64> {
    let n = d[12] as usize;
    let deadline = now() + d[13];
    let mut jobs = Vec::with_capacity(n);
    let mut data = &d[14..];
    for _ in 0..n {
        let (count, req, k) = (data[0] as usize, data[1] as usize, data[2] as usize);
        data = &data[3..];
        let deps = data[..req].iter().map(|x| *x as usize).collect::<Vec<_>>();
        if deps.iter().any(|&i| i >= n) || count == 0 {
            return vec![];
        }
        let neighbors = data[req..req + k].iter().map(|x| *x as usize).collect();
        data = &data[req + k..];
        let opts = data[..count * 9]
            .chunks_exact(9)
            .map(|v| Entry {
                start: pt(v),
                end: pt(&v[2..]),
                enter: pt(&v[4..]),
                exit: pt(&v[6..]),
                penalty: v[8],
            })
            .collect();
        jobs.push(Job {
            deps,
            neighbors,
            opts,
        });
        data = &data[count * 9..];
    }
    let s = Solver {
        jobs,
        start: Entry {
            end: pt(&d[10..]),
            ..Default::default()
        },
        m: d,
    };
    let greedy = s.greedy();
    if greedy.len() != n {
        return Vec::new();
    }
    let mut best: Option<Route> = None;
    for (idx, order) in [(0, (0..n).collect::<Vec<_>>()), (1, greedy)] {
        if idx == 0
            && s.jobs
                .iter()
                .enumerate()
                .any(|(j, o)| o.deps.iter().any(|&b| b >= j))
        {
            continue;
        }
        let t = now();
        let stop = t + (deadline - t).max(0.) / (2 - idx) as f64;
        let mut cur = s.choose(order);
        for _ in 0..8 {
            if now() >= stop {
                break;
            }
            let next = s.choose(s.search(&cur, stop));
            if next.seconds >= cur.seconds - 1e-9 {
                break;
            }
            cur = next;
        }
        if best.as_ref().is_none_or(|x| cur.seconds < x.seconds) {
            best = Some(cur)
        }
    }
    let r = best.unwrap();
    let mut out = vec![r.seconds];
    for (j, k) in r.order.into_iter().zip(r.indices) {
        out.extend([j as f64, k as f64])
    }
    out
}
