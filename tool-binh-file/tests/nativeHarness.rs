#[path = "../src-tauri/compute/lib.rs"]
mod compute;
use std::io::{Read, Write};
fn main() {
    let mut input = std::io::stdin().lock();
    let mut output = std::io::stdout().lock();
    let mut len = [0; 4];
    while input.read_exact(&mut len).is_ok() {
        let mut packet = vec![0; u32::from_le_bytes(len) as usize];
        input.read_exact(&mut packet).unwrap();
        let out = compute::dispatch(&packet).expect("invalid native frame");
        output.write_all(&(out.len() as u32).to_le_bytes()).unwrap();
        for x in out {
            output.write_all(&x.to_le_bytes()).unwrap()
        }
        output.flush().unwrap();
    }
}
