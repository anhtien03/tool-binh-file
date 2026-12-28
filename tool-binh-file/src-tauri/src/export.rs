use crate::{license, Ordering, LOCK, UNTIL};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tauri::{
    ipc::{InvokeBody, Request},
    Manager,
};
use windows_sys::Win32::UI::Controls::Dialogs::*;
type Res<T> = Result<T, String>;
fn root(app: &tauri::AppHandle) -> Res<PathBuf> {
    if UNTIL.load(Ordering::Acquire) <= license::now() {
        return Err("Cần kích hoạt lại.".into());
    }
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    Ok(
        if option_env!("PRINTKIT_API")
            .unwrap_or("")
            .starts_with("https://")
        {
            dir.join(option_env!("PRINTKIT_PUBLIC").unwrap_or(""))
        } else {
            dir
        },
    )
}
fn call(dir: &Path, op: &str, id: &str, feature: &str) -> Res<Value> {
    let (_, a) = license::request(dir, String::new(), op, id, feature)?;
    if a["plan"].is_null() {
        return Err("Máy chủ chưa cập nhật V5.".into());
    }
    if let Some(msg) = a["error"].as_str().filter(|s| !s.is_empty()) {
        return Err(msg.into());
    }
    Ok(a)
}
fn settle(dir: &Path) -> Res<()> {
    let path = dir.join("receipt.json");
    if !path.exists() {
        return Ok(());
    }
    let r: Value = serde_json::from_slice(&fs::read(&path).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    call(
        dir,
        "commit",
        r["id"].as_str().unwrap_or(""),
        r["feature"].as_str().unwrap_or(""),
    )?;
    fs::remove_file(path).map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn account(app: tauri::AppHandle) -> Res<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = LOCK.lock().map_err(|_| "Khởi động lại ứng dụng.")?;
        let dir = root(&app)?;
        settle(&dir)?;
        let mut a = call(&dir, "status", "", "")?;
        a["rights"] = crate::policy::rights(&a);
        Ok::<_, String>(a)
    })
    .await
    .map_err(|e| e.to_string())?
}
fn pick(name: &str) -> Res<PathBuf> {
    let mut buf = [0u16; 4096];
    for (out, c) in buf.iter_mut().take(240).zip(name.encode_utf16()) {
        *out = c;
    }
    let mut ofn: OPENFILENAMEW = unsafe { std::mem::zeroed() };
    ofn.lStructSize = std::mem::size_of_val(&ofn) as u32;
    ofn.lpstrFile = buf.as_mut_ptr();
    ofn.nMaxFile = buf.len() as u32;
    ofn.Flags = OFN_PATHMUSTEXIST | OFN_OVERWRITEPROMPT | OFN_NOCHANGEDIR;
    if unsafe { GetSaveFileNameW(&mut ofn) } == 0 {
        return Err("Đã hủy lưu file.".into());
    }
    Ok(PathBuf::from(String::from_utf16_lossy(
        &buf[..buf.iter().position(|x| *x == 0).unwrap()],
    )))
}
fn write_output(path: &Path, id: &str, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_file_name(format!(".printkit-{id}.tmp"));
    let mut f = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&tmp)?;
    let result = f.write_all(bytes).and_then(|_| f.sync_all());
    drop(f);
    let result = result.and_then(|_| fs::rename(&tmp, path));
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}
struct Pending {
    token: String,
    dir: PathBuf,
    bytes: Vec<u8>,
    name: String,
    code: String,
    license_id: Value,
    cost: i64,
    created: std::time::Instant,
}
static PENDING: std::sync::Mutex<Option<Pending>> = std::sync::Mutex::new(None);
fn take(token: &str) -> Res<Pending> {
    let mut slot = PENDING.lock().map_err(|_| "Lỗi phiên xuất")?;
    if !slot.as_ref().is_some_and(|p| p.token == token) {
        return Err("Phiên xuất không hợp lệ.".into());
    }
    let pending = slot.take().unwrap();
    if pending.created.elapsed().as_secs() > 300 {
        return Err("Báo giá đã hết hạn.".into());
    }
    Ok(pending)
}
#[tauri::command]
pub async fn quote_export(app: tauri::AppHandle, request: Request<'_>) -> Res<Value> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("Thiếu file".into());
    };
    if data.len() < 5 {
        return Err("File trống".into());
    }
    let n = u32::from_le_bytes(data[..4].try_into().unwrap()) as usize;
    if n > 2 * 1024 * 1024 || n + 4 >= data.len() {
        return Err("Dữ liệu không hợp lệ".into());
    }
    let input: crate::policy::Input =
        serde_json::from_slice(&data[4..4 + n]).map_err(|_| "Cấu hình xuất không hợp lệ.")?;
    let bytes = data[n + 4..].to_vec();
    tauri::async_runtime::spawn_blocking(move || -> Res<Value> {
        let code = input.classify(&bytes)?;
        let _lock = LOCK.lock().map_err(|_| "Khởi động lại ứng dụng.")?;
        let dir = root(&app)?;
        settle(&dir)?;
        let a = call(&dir, "status", "", "")?;
        let cost = crate::policy::authorize(&a, &code)?;
        let token = license::random()?;
        let result = json!({"token":token,"cost":cost,"account":a});
        *PENDING.lock().map_err(|_| "Lỗi phiên xuất")? = Some(Pending {
            token,
            dir,
            bytes,
            name: input.name,
            code,
            license_id: a["licenseId"].clone(),
            cost,
            created: std::time::Instant::now(),
        });
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn cancel_export(token: String) -> Res<()> {
    take(&token).map(drop)
}
#[tauri::command]
pub async fn save_export(app: tauri::AppHandle, token: String) -> Res<Value> {
    let p = take(&token)?;
    tauri::async_runtime::spawn_blocking(move || -> Res<Value> {
        let path = pick(&p.name)?;
        let _lock = LOCK.lock().map_err(|_| "Khởi động lại ứng dụng.")?;
        let dir = root(&app)?;
        if dir != p.dir || p.created.elapsed().as_secs() > 300 {
            return Err("Phiên xuất đã hết hạn.".into());
        }
        save_bound(&dir, &path, &p.bytes, &p.code, p.cost, Some(p.license_id))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[test]
fn write_and_fail() {
    let dir = std::env::temp_dir().join(license::random().unwrap());
    fs::create_dir(&dir).unwrap();
    let file = dir.join("test.pdf");
    write_output(&file, "a", b"test").unwrap();
    assert_eq!(fs::read(&file).unwrap(), b"test");
    // Overwriting an existing file must succeed atomically
    write_output(&file, "a2", b"updated-bytes").unwrap();
    assert_eq!(fs::read(&file).unwrap(), b"updated-bytes");
    assert!(write_output(&file.join("no.pdf"), "b", b"fail").is_err());
    fs::remove_file(file).unwrap();
    fs::remove_dir(dir).unwrap();
}

#[cfg(test)]
fn save_to(dir: &Path, path: &Path, bytes: &[u8], feature: &str, quoted: i64) -> Res<Value> {
    save_bound(dir, path, bytes, feature, quoted, None)
}
fn save_bound(
    dir: &Path,
    path: &Path,
    bytes: &[u8],
    feature: &str,
    quoted: i64,
    expected: Option<Value>,
) -> Res<Value> {
    settle(&dir)?;
    let id = license::random()?[..32].to_owned();
    let a = call(&dir, "status", "", "")?;
    let cost = crate::policy::authorize(&a, feature)?;
    if cost != quoted || expected.is_some_and(|v| v != a["licenseId"]) {
        return Err("Gói đã thay đổi. Hãy xuất lại để xác nhận phí.".into());
    }
    // The signed status already authorizes every component of the export.
    // Only metered plans require a server reservation.
    let online = requires_reservation(&a);
    if online {
        let held = call(dir, "reserve", &id, feature)?;
        if held["plan"] != a["plan"] {
            let _ = call(dir, "cancel", &id, feature);
            return Err("Gói đã thay đổi. Hãy xuất lại.".into());
        }
    }
    if let Err(e) = write_output(&path, &id, &bytes) {
        if online {
            let _ = call(&dir, "cancel", &id, feature);
        }
        return Err(format!("Không lưu được file. {e}"));
    }
    if !online {
        return Ok(a);
    }
    let receipt = dir.join("receipt.json");
    let pending = "File đã lưu. Chờ đồng bộ lượt xuất, vui lòng kết nối lại.";
    fs::write(&receipt, json!({"id":id,"feature":feature}).to_string()).map_err(|_| pending)?;
    let updated = call(&dir, "commit", &id, feature).map_err(|_| pending)?;
    let _ = fs::remove_file(receipt);
    Ok(updated)
}

#[test]
#[ignore = "Needs an ephemeral V5 lab key"]
fn lab_metered_write() {
    let dir = std::env::temp_dir().join(license::random().unwrap());
    let key = std::env::var("PRINTKIT_V5_TEST").unwrap();
    license::check(&dir, key).unwrap();
    let status = call(&dir, "status", "", "").unwrap();
    assert_eq!(status["credits"], 20);
    let file = dir.join("demo.svg");
    let bytes = br#"<svg xmlns="http://www.w3.org/2000/svg"/>"#;
    assert!(save_to(&dir, &dir.join("missing/demo.svg"), bytes, "vector", 3).is_err());
    assert_eq!(call(&dir, "status", "", "").unwrap()["available"], 20);
    let result = save_to(&dir, &file, bytes, "contour+vector", 3).unwrap();
    assert_eq!(fs::read(&file).unwrap(), bytes);
    assert_eq!(result["credits"], 17);
    fs::remove_file(file).unwrap();
    fs::remove_file(dir.join("license.bin")).unwrap();
    fs::remove_dir(dir).unwrap();
}

#[test]
#[ignore = "Needs isolated V5 lab credit key and a fixture generated by the desktop policy"]
fn lab_catalog_exports() {
    let dir = std::env::temp_dir().join(license::random().unwrap());
    let key = std::env::var("PRINTKIT_V5_TEST").unwrap();
    let rows = crate::policy::cases();
    license::check(&dir, key).unwrap();
    let mut balance = 120;
    let mut count = 0;
    for (index, row) in rows.iter().enumerate() {
        let Some((input, bytes, fee)) = row else {
            continue;
        };
        let feature = input.classify(bytes).unwrap();
        let file = dir.join(&input.name);
        let result = save_to(&dir, &file, bytes, &feature, *fee).unwrap();
        assert_eq!(fs::read(&file).unwrap(), *bytes);
        balance -= fee;
        assert_eq!(result["credits"], balance, "row {}", index + 1);
        count += 1;
        fs::remove_file(file).unwrap();
        println!("row {} / {} / balance {}", index + 1, feature, balance);
    }
    assert_eq!(balance, 55);
    println!(
        "{} files saved, {} input/preview actions",
        count,
        40 - count
    );
    fs::remove_file(dir.join("license.bin")).unwrap();
    fs::remove_dir(dir).unwrap();
}

#[tauri::command]
pub async fn calculate_quote(app: tauri::AppHandle, values: [f64;9]) -> Res<Value> {
    let a = account(app).await?;
    if a["online"] != true || a["quoteOwner"] != true {
        return Err("Báo giá chỉ dành cho key chính đang trực tuyến.".into());
    }
    let [qty,items,waste,paper,sides,print,lam,finish,profit] = values;
    let net = (qty.max(1.) / items.max(1.)).ceil();
    let sheets = (net * (1. + waste.max(0.) / 100.)).ceil();
    let base = sheets*paper + sheets*sides*print + sheets*lam + finish;
    let sell = (base * (1. + profit.max(0.) / 100.)).round();
    if !sell.is_finite() { return Err("Giá trị quá lớn.".into()); }
    Ok(json!({"netSheets":net,"totalSheetsWithWaste":sheets,"totalPaperCost":sheets*paper,
        "totalPrintCost":sheets*sides*print,"totalLamCost":sheets*lam,"baseCost":base,
        "sellPrice":sell,"unitSellPrice":(sell/qty.max(1.)).round()}))
}

fn requires_reservation(account: &Value) -> bool {
    !matches!(
        account["plan"].as_str(),
        Some("free" | "standard" | "modules" | "pro" | "business" | "legacy")
    )
}

#[test]
fn offline_grants() {
    for plan in ["free", "standard", "modules"] {
        let a = json!({"plan":plan,"online":false,"permissions":{"nest":"allow","stack":"deny"}});
        assert_eq!(crate::policy::authorize(&a, "basic+nest"), Ok(0));
        assert!(!requires_reservation(&a));
        assert!(crate::policy::authorize(&a, "nest+stack").is_err());
    }
    assert!(requires_reservation(&json!({"plan":"trial","permissions":{"nest":"allow"}})));
    assert!(requires_reservation(&json!({"plan":"credit"})));
}
