//! Synchronous numerical kernels for the desktop WebView and its compute workers.
//! Each WebAssembly instance owns its own two reusable exchange buffers.
#[cfg(not(target_arch = "wasm32"))]
mod native;
mod nest;
mod route;
mod vector;
#[cfg(not(target_arch = "wasm32"))]
pub use native::dispatch;
#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    thread_local! {
     static FLOATS: RefCell<Vec<f64>> = const {RefCell::new(Vec::new())};
     static WORDS: RefCell<Vec<u32>> = const {RefCell::new(Vec::new())};
    }
    #[no_mangle]
    pub extern "C" fn floats(n: usize) -> *mut f64 {
        FLOATS.with_borrow_mut(|v| {
            v.resize(n, 0.);
            v.as_mut_ptr()
        })
    }
    #[no_mangle]
    pub extern "C" fn words(n: usize) -> *mut u32 {
        WORDS.with_borrow_mut(|v| {
            v.resize(n, 0);
            v.as_mut_ptr()
        })
    }
    #[no_mangle]
    pub extern "C" fn run(op: u32) -> usize {
        FLOATS.with_borrow_mut(|v| {
            let out = match op {
                1 => vector::flatten(v),
                2 => vec![vector::distance(v)],
                3 => WORDS.with_borrow(|w| nest::scan(v, w)),
                4 => route::solve(v),
                5 => nest::mask(v),
                _ => unreachable!(),
            };
            v.clear();
            v.extend_from_slice(&out);
            v.len()
        })
    }
}
type Pt = [f64; 2];
fn pt(d: &[f64]) -> Pt {
    [d[0], d[1]]
}
