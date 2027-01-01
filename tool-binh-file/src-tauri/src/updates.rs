use serde_json::Value;
use std::{
    fs::{self, OpenOptions},
    io::{Read, Write},
    path::Path,
    process::Command,
    sync::atomic::{AtomicI32, Ordering},
    time::Duration,
};
static PROGRESS: AtomicI32 = AtomicI32::new(-1);
const INVALID: &str = "Không thể xác minh bản cập nhật. Bản hiện tại vẫn được giữ.";
const IO: &str = "Không ghi được file. Kiểm tra quyền ghi và dung lượng thư mục ứng dụng.";

fn version(s: &str) -> Option<[u32; 3]> {
    let mut parts = s.split('.');
    let mut out = [0; 3];
    for n in &mut out {
        let part = parts.next()?;
        *n = part.parse().ok()?;
        if part != n.to_string() {
            return None;
        }
    }
    parts.next().is_none().then_some(out)
}
pub fn required(a: &Value) -> bool {
    let minimum = a["release"]["minimum"].as_str().and_then(version);
    minimum > version(env!("CARGO_PKG_VERSION"))
}
fn eligible(v: &str, a: &Value) -> bool {
    a["online"] == true
        && a["release"]["version"] == v
        && version(v) > version(env!("CARGO_PKG_VERSION"))
}
fn validate(bytes: &[u8], v: &str) -> bool {
    bytes.len() > 64
        && bytes[..bytes.len() - 64].ends_with(format!("PrintKit-Desktop/{v}\n").as_bytes())
        && crate::verify_bytes(bytes)
}
fn download(v: &str) -> Result<Vec<u8>, String> {
    let url=format!("https://github.com/anhtien03/tool-binh-file/releases/download/v{v}/PrintKit-Desktop-V{v}.exe");
    let config = ureq::Agent::config_builder()
        .https_only(true)
        .timeout_global(Some(Duration::from_secs(300)))
        .build();
    let response = ureq::Agent::new_with_config(config)
        .get(url.as_str())
        .call()
        .map_err(|_| "Không tải được phiên bản này từ GitHub Releases.")?;
    let size = response
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok()?.parse::<usize>().ok())
        .unwrap_or(0);
    let mut reader = response.into_body().into_reader();
    let mut bytes = Vec::new();
    let mut chunk = [0; 65536];
    loop {
        let n = reader
            .read(&mut chunk)
            .map_err(|_| "Tải bị gián đoạn. Hãy thử lại.")?;
        if n == 0 {
            break;
        }
        if bytes.len() + n > 256 * 1024 * 1024 {
            return Err(INVALID.into());
        }
        bytes.extend_from_slice(&chunk[..n]);
        if size > 0 {
            PROGRESS.store((bytes.len() * 100 / size).min(99) as i32, Ordering::Relaxed);
        }
    }
    Ok(bytes)
}
fn swap(
    exe: &Path,
    staged: &Path,
    backup: &Path,
    launch: impl FnOnce() -> bool,
) -> Result<(), String> {
    if backup.exists() {
        return Err(IO.into());
    }
    fs::rename(exe, backup).map_err(|_| IO)?;
    if fs::rename(staged, exe).is_err() {
        fs::rename(backup, exe).map_err(|_| format!("Mở lại bản cũ tại {}", backup.display()))?;
        return Err(IO.into());
    }
    if !launch() {
        fs::rename(exe, staged)
            .and_then(|_| fs::rename(backup, exe))
            .map_err(|_| format!("Mở lại bản cũ tại {}", backup.display()))?;
        return Err("Không khởi động được bản mới. Đã khôi phục bản cũ.".into());
    }
    Ok(())
}
#[tauri::command]
pub fn confirm_update_healthy() {
    if let Ok(exe) = std::env::current_exe() {
        cleanup_backups_in(&exe, 1);
    }
}
fn cleanup_backups_in(exe: &Path, keep_latest_backups: usize) {
    let Some(dir) = exe.parent() else {
        return;
    };
    let Some(stem) = exe.file_stem().and_then(|s| s.to_str()) else {
        return;
    };
    let prefix = format!("{stem}.");
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut backups: Vec<(std::time::SystemTime, std::path::PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path == exe || !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !name.starts_with(&prefix) {
            continue;
        }
        if name.ends_with(".tmp.exe") {
            let _ = fs::remove_file(path);
        } else if name.ends_with(".bak") {
            let modified = entry
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            backups.push((modified, path));
        }
    }
    backups.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    for (_, old_bak) in backups.into_iter().skip(keep_latest_backups) {
        let _ = fs::remove_file(old_bak);
    }
}
#[tauri::command]
pub fn update_progress() -> i32 {
    PROGRESS.load(Ordering::Relaxed)
}
struct Guard;
impl Drop for Guard {
    fn drop(&mut self) {
        PROGRESS.store(-1, Ordering::Relaxed);
    }
}
#[tauri::command]
pub async fn install_update(app: tauri::AppHandle, target: String) -> Result<(), String> {
    PROGRESS
        .compare_exchange(-1, 0, Ordering::Relaxed, Ordering::Relaxed)
        .map_err(|_| "Đang cập nhật.")?;
    let _guard = Guard;
    let a = crate::export::account(app.clone()).await?;
    if !eligible(&target, &a) {
        return Err("Hãy kết nối mạng và kiểm tra lại phiên bản.".into());
    }
    let v = target.clone();
    let bytes = tauri::async_runtime::spawn_blocking(move || download(&v))
        .await
        .map_err(|_| INVALID)??;
    if !validate(&bytes, &target) {
        return Err(INVALID.into());
    }
    let a = crate::export::account(app.clone()).await?;
    if !eligible(&target, &a) {
        return Err("Bản phát hành đã thay đổi.".into());
    }
    let exe = std::env::current_exe().map_err(|_| IO)?;
    let id = crate::license::random()?;
    let staged = exe.with_extension(format!("{id}.tmp.exe"));
    let backup = exe.with_extension(format!("{}.{}.bak", env!("CARGO_PKG_VERSION"), &id[..8]));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&staged)
        .map_err(|_| IO)?;
    let written = file.write_all(&bytes).and_then(|_| file.sync_all());
    drop(file);
    let result = if written.is_err()
        || !fs::read(&staged).is_ok_and(|b| b == bytes)
        || !Command::new(&staged)
            .arg("--verify-release")
            .status()
            .is_ok_and(|s| s.success())
    {
        Err(INVALID.into())
    } else {
        swap(&exe, &staged, &backup, || {
            Command::new(&exe).spawn().is_ok()
        })
    };
    if result.is_err() {
        let _ = fs::remove_file(staged);
    }
    result?;
    app.exit(0);
    Ok(())
}
#[test]
fn checks() {
    let a = serde_json::json!({"online":true,"release":{"version":"6.0.0","minimum":"5.7.0"}});
    assert!(required(&a) && eligible("6.0.0", &a));
    assert!(!eligible("5.5.1", &a));
    assert!(!validate(&[0; 100], "6.0.0"));
    for bad in ["../6", "1.2", "1.2.3.4", "01.02.03"] {
        assert!(version(bad).is_none())
    }
}
#[test]
fn rollback() {
    let dir = std::env::temp_dir().join(crate::license::random().unwrap());
    fs::create_dir(&dir).unwrap();
    let (e, s, b) = (dir.join("old"), dir.join("new"), dir.join("backup"));
    fs::write(&e, b"old").unwrap();
    fs::write(&s, b"new").unwrap();
    assert!(swap(&e, &s, &b, || false).is_err());
    assert_eq!(fs::read(&e).unwrap(), b"old");
    swap(&e, &s, &b, || true).unwrap();
    assert_eq!(fs::read(&e).unwrap(), b"new");
    fs::remove_file(e).unwrap();
    fs::remove_file(b).unwrap();
    fs::remove_dir(dir).unwrap();
}
#[test]
fn cleanup_removes_stale_backups_only() {
    let dir = std::env::temp_dir().join(crate::license::random().unwrap());
    fs::create_dir(&dir).unwrap();
    let exe = dir.join("PrintKit-Desktop.exe");
    let older_bak = dir.join("PrintKit-Desktop.5.6.0.aaaa1111.bak");
    let newer_bak = dir.join("PrintKit-Desktop.5.6.1.ffff9999.bak");
    let stale_tmp = dir.join("PrintKit-Desktop.deadbeef.tmp.exe");
    let unrelated = dir.join("customer-job.bak");
    fs::write(&exe, b"exe").unwrap();
    fs::write(&older_bak, b"old1").unwrap();
    std::thread::sleep(std::time::Duration::from_millis(25));
    fs::write(&newer_bak, b"old2").unwrap();
    fs::write(&stale_tmp, b"tmp").unwrap();
    fs::write(&unrelated, b"keep").unwrap();
    cleanup_backups_in(&exe, 1);
    assert!(exe.exists());
    assert!(newer_bak.exists(), "Must keep at least 1 newest backup for rollback");
    assert!(!older_bak.exists(), "Older backup beyond keep_latest=1 should be removed");
    assert!(!stale_tmp.exists(), "Incomplete .tmp.exe download should be removed");
    assert!(unrelated.exists());
    let _ = fs::remove_dir_all(&dir);
}
