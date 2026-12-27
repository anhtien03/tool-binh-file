use super::{pt, Pt};
fn mid(a: Pt, b: Pt) -> Pt {
    [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5]
}
fn sub(a: Pt, b: Pt) -> Pt {
    [a[0] - b[0], a[1] - b[1]]
}
fn sq(a: Pt) -> f64 {
    a[0] * a[0] + a[1] * a[1]
}
fn cross(a: Pt, b: Pt) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}
fn emit(out: &mut Vec<f64>, p: Pt) {
    if out.len() < 2 || sq(sub(pt(&out[out.len() - 2..]), p)) > 1e-10 {
        out.extend(p)
    }
}
fn bezier([a, b, c, d]: [Pt; 4], tol: f64, depth: u8, out: &mut Vec<f64>) {
    let u = sub(d, a);
    let len = sq(u);
    let error = |p| {
        if len < 1e-12 {
            sq(sub(p, a)).sqrt()
        } else {
            cross(sub(p, a), u).abs() * (1. / len.sqrt())
        }
    };
    if depth == 8 || error(b).max(error(c)) <= tol {
        emit(out, d);
        return;
    }
    let (ab, bc, cd) = (mid(a, b), mid(b, c), mid(c, d));
    let (l, r) = (mid(ab, bc), mid(bc, cd));
    let m = mid(l, r);
    bezier([a, ab, l, m], tol, depth + 1, out);
    bezier([m, r, cd, d], tol, depth + 1, out);
}
pub fn flatten(data: &[f64]) -> Vec<f64> {
    let mut out = Vec::new();
    let mut prev = None;
    for cmd in data[1..].chunks_exact(7) {
        let to = pt(&cmd[1..]);
        if cmd[0] == 0. {
            emit(&mut out, to)
        } else if let Some(a) = prev {
            bezier([a, pt(&cmd[3..]), pt(&cmd[5..]), to], data[0], 0, &mut out)
        }
        prev = Some(to);
    }
    while out.len() > 4 && sq(sub(pt(&out), pt(&out[out.len() - 2..]))) <= 1e-10 {
        out.truncate(out.len() - 2)
    }
    out
}
fn point_dist(p: Pt, a: Pt, b: Pt) -> f64 {
    let d = sub(b, a);
    let q = sub(p, a);
    let l = sq(d);
    if l < 1e-12 {
        return sq(q);
    }
    let t = ((q[0] * d[0] + q[1] * d[1]) / l).clamp(0., 1.);
    sq(sub(p, [a[0] + d[0] * t, a[1] + d[1] * t]))
}
#[derive(Clone, Copy)]
struct Bounds {
    lo: Pt,
    hi: Pt,
}
impl Bounds {
    fn of(a: Pt, b: Pt) -> Self {
        Self {
            lo: [a[0].min(b[0]), a[1].min(b[1])],
            hi: [a[0].max(b[0]), a[1].max(b[1])],
        }
    }
    fn gap(self, b: Self) -> f64 {
        let axis = |i: usize| (self.lo[i] - b.hi[i]).max(b.lo[i] - self.hi[i]).max(0.);
        sq([axis(0), axis(1)])
    }
    fn has(self, p: Pt) -> bool {
        (0..2).all(|i| p[i] >= self.lo[i] - 1e-9 && p[i] <= self.hi[i] + 1e-9)
    }
}
fn edges(p: &[f64]) -> impl Iterator<Item = (Pt, Pt, Bounds)> + '_ {
    p.chunks_exact(2).enumerate().map(move |(i, q)| {
        let a = pt(q);
        let b = pt(&p[(i * 2 + 2) % p.len()..]);
        (a, b, Bounds::of(a, b))
    })
}
// The caller performs polygon containment first. Compare closed boundary segments.
pub fn distance(d: &[f64]) -> f64 {
    let (a, b) = d[2..].split_at(2 * d[0] as usize);
    let inclusive = d[1] != 0.;
    let list: Vec<_> = edges(b).collect();
    let mut best = f64::INFINITY;
    if a.is_empty() || list.is_empty() {
        return best;
    }
    let mut bounds = list[0].2;
    for &(p, _, _) in &list {
        for i in 0..2 {
            bounds.lo[i] = bounds.lo[i].min(p[i]);
            bounds.hi[i] = bounds.hi[i].max(p[i])
        }
    }
    for (p, q, ab) in edges(a) {
        if ab.gap(bounds) > best {
            continue;
        }
        for &(r, s, bb) in &list {
            if ab.gap(bb) > best {
                continue;
            }
            let dir = sub(q, p);
            let other = sub(s, r);
            let (u, v) = (cross(dir, sub(r, p)), cross(dir, sub(s, p)));
            let (w, z) = (cross(other, sub(p, r)), cross(other, sub(q, r)));
            if (u * v < 0. && w * z < 0.)
                || inclusive
                    && ((u.abs() < 1e-9 && ab.has(r))
                        || (v.abs() < 1e-9 && ab.has(s))
                        || (w.abs() < 1e-9 && bb.has(p))
                        || (z.abs() < 1e-9 && bb.has(q)))
            {
                return 0.;
            }
            best = best.min(point_dist(p, r, s)).min(point_dist(r, p, q));
        }
    }
    best.sqrt()
}
