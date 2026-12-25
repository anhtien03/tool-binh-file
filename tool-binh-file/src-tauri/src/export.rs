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
        call(&dir, "status", "", "")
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
#[tauri::command]
pub async fn save_export(app: tauri::AppHandle, request: Request<'_>) -> Res<Value> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("Thiếu file".into());
    };
    if data.len() < 5 {
        return Err("File trống".into());
    }
    let n = u32::from_le_bytes(data[..4].try_into().unwrap()) as usize;
    if n > 4096 || n + 4 >= data.len() {
        return Err("Dữ liệu không hợp lệ".into());
    }
    let meta: Value = serde_json::from_slice(&data[4..4 + n]).map_err(|e| e.to_string())?;
    let bytes = data[n + 4..].to_vec();
    tauri::async_runtime::spawn_blocking(move || -> Res<Value> {
        let feature = meta["feature"].as_str().ok_or("Thiếu loại xuất")?;
        let name = meta["name"].as_str().ok_or("Thiếu tên file")?;
        let path = pick(name)?;
        let _lock = LOCK.lock().map_err(|_| "Khởi động lại ứng dụng.")?;
        let dir = root(&app)?;
        save_to(&dir, &path, &bytes, feature)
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

fn save_to(dir: &Path, path: &Path, bytes: &[u8], feature: &str) -> Res<Value> {
    settle(&dir)?;
    let id = license::random()?[..32].to_owned();
    let a = call(&dir, "status", "", "")?;
    let plan = a["plan"].as_str().unwrap_or("");
    let online = !matches!(plan, "pro" | "business" | "legacy")
        && !(plan == "standard" && matches!(feature, "basic" | "contour"))
        && !(matches!(plan, "free" | "credit" | "modules") && feature == "basic");
    if online {
        call(&dir, "reserve", &id, feature)?;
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
    assert!(save_to(&dir, &dir.join("missing/demo.svg"), bytes, "vector").is_err());
    assert_eq!(call(&dir, "status", "", "").unwrap()["available"], 20);
    let result = save_to(&dir, &file, bytes, "contour+vector").unwrap();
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
    let rows:Value=serde_json::from_str(&std::env::var("PRINTKIT_V5_CASES").unwrap()).unwrap();
    let rows=rows.as_array().unwrap();
    assert_eq!(rows.len(),40);
    license::check(&dir,key).unwrap();
    let mut balance=120;
    let mut count=0;
    for (index,row) in rows.iter().enumerate(){
        let Some(feature)=row[0].as_str() else { continue };
        let file=dir.join(format!("{}.svg",index+1));
        let bytes=br#"<svg xmlns="http://www.w3.org/2000/svg"/>"#;
        let result=save_to(&dir,&file,bytes,feature).unwrap();
        assert_eq!(fs::read(&file).unwrap(),bytes);
        balance-=row[1].as_i64().unwrap();
        assert_eq!(result["credits"],balance,"row {}",index+1);
        count+=1;
        fs::remove_file(file).unwrap();
        println!("row {} / {} / balance {}",index+1,feature,balance);
    }
    assert_eq!(balance,55);
    println!("{} files saved, {} input/preview actions",count,40-count);
    fs::remove_file(dir.join("license.bin")).unwrap();
    fs::remove_dir(dir).unwrap();
}
