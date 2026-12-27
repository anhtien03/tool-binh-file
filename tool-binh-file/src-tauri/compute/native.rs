use super::{nest, route, vector};
// LE header [operation, float count], followed by f64 input and optional u32 masks.
pub fn dispatch(bytes: &[u8]) -> Option<Vec<f64>> {
    if bytes.len() < 8 || bytes.len() > 64 * 1024 * 1024 {
        return None;
    }
    let op = u32::from_le_bytes(bytes[..4].try_into().ok()?);
    let n = u32::from_le_bytes(bytes[4..8].try_into().ok()?) as usize;
    let end = 8 + n * 8;
    let d: Vec<_> = bytes
        .get(8..end)?
        .chunks_exact(8)
        .map(|b| f64::from_le_bytes(b.try_into().unwrap()))
        .collect();
    if d.iter().any(|x| !x.is_finite() || x.abs() > 1e10) || (op != 3 && end != bytes.len()) {
        return None;
    }
    let integer = |x: f64| x >= 1. && x <= 16384. && x.fract() == 0.;
    match op {
        1 if n % 7 == 1 && n <= 140001 => Some(vector::flatten(&d)),
        2 if n >= 2
            && n % 2 == 0
            && d[0] >= 0.
            && d[0] * 2. <= (n - 2) as f64
            && d[0] * ((n - 2) as f64 / 2. - d[0]) < 5e7 =>
        {
            Some(vec![vector::distance(&d).min(f64::MAX)])
        }
        3 if n == 12
            && integer(d[0])
            && integer(d[1])
            && integer(d[6])
            && d[2..6].iter().all(|&x| (0.0..=524288.).contains(&x)) =>
        {
            if (d[4] - d[2]).max(0.) * (d[5] - d[3]).max(0.) > 5e7 {
                return None;
            }
            let words: Vec<_> = bytes[end..]
                .chunks_exact(4)
                .map(|b| u32::from_le_bytes(b.try_into().unwrap()))
                .collect();
            let mut i = 2 * d[0] as usize * d[1] as usize;
            for _ in 0..2 {
                let h = words.get(i..i + 3)?;
                if h.iter().any(|&x| x > 32768) || h[0] == 0 || h[1] == 0 {
                    return None;
                }
                i += 3 + (h[0] as usize + 31) * h[1] as usize;
            }
            if i != words.len() || bytes.len() % 4 != 0 {
                return None;
            }
            Some(nest::scan(&d, &words))
        }
        4 if n >= 14 && integer(d[12]) && d[13] <= 60000. => {
            let jobs = d[12] as usize;
            let mut i = 14;
            for _ in 0..jobs {
                let hdr = d.get(i..i + 3)?;
                if !integer(hdr[0])
                    || hdr[0] > 512.
                    || hdr[1..]
                        .iter()
                        .any(|&x| x < 0. || x > jobs as f64 || x.fract() != 0.)
                {
                    return None;
                }
                i += 3;
                let j = i + hdr[1] as usize + hdr[2] as usize;
                if d.get(i..j)?
                    .iter()
                    .any(|&x| x < 0. || x >= jobs as f64 || x.fract() != 0.)
                {
                    return None;
                }
                i = j + 9 * hdr[0] as usize;
            }
            if i != n {
                return None;
            }
            Some(route::solve(&d))
        }
        5 if n >= 5
            && n % 2 == 1
            && integer(d[0])
            && integer(d[1])
            && d[0] * d[1] <= 8e6
            && d[3] > 0.
            && d[4] >= 0.
            && d[4] / d[3] <= 4096.
            && d[5..].iter().all(|x| x.abs() / d[3] <= 32768.) =>
        {
            Some(nest::mask(&d))
        }
        _ => None,
    }
}
#[test]
fn rejects_bad_frames() {
    assert!(dispatch(&[]).is_none());
    assert!(dispatch(&[4, 0, 0, 0, 255, 255, 255, 255]).is_none());
    assert!(dispatch(&[3, 0, 0, 0, 0, 0, 0, 0]).is_none());
}
