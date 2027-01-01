#![windows_subsystem = "windows"]
#[path = "../compute/lib.rs"]
mod compute;
mod export;
mod updates;
fn verified_release() -> bool {
    std::env::current_exe().and_then(std::fs::read).is_ok_and(|bytes| verify_bytes(&bytes))
}
fn verify_bytes(bytes: &[u8]) -> bool {
    use ed25519_dalek::{Signature, VerifyingKey};
    let Some(key) = option_env!("PRINTKIT_RELEASE_PUBLIC") else {
        return cfg!(debug_assertions);
    };
    let Some((body, sig)) = bytes.split_at_checked(bytes.len().saturating_sub(64)) else {
        return false;
    };
    let Ok(sig) = Signature::from_slice(sig) else {
        return false;
    };
    let mut public = [0u8; 32];
    if hex::decode_to_slice(key, &mut public).is_err() {
        return false;
    }
    VerifyingKey::from_bytes(&public).is_ok_and(|k| k.verify_strict(body, &sig).is_ok())
}
mod license;
mod policy;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::Manager;
static UNTIL: AtomicU64 = AtomicU64::new(0);
static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[tauri::command]
async fn activate(app: tauri::AppHandle, key: String) -> Result<serde_json::Value, String> {
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    let dir = if option_env!("PRINTKIT_API").is_some_and(|url| url.starts_with("https://")) {
        dir.join(option_env!("PRINTKIT_PUBLIC").unwrap_or("unconfigured"))
    } else {
        dir
    };
    #[cfg(debug_assertions)]
    let (dir, key) = if std::env::args().any(|a| a == "--smoke-test") {
        (
            dir.join("test-only"),
            std::env::var("PRINTKIT_TEST_KEY").unwrap_or(key),
        )
    } else {
        (dir, key)
    };
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = LOCK.lock().map_err(|_| "Vui lòng khởi động lại.")?;

        let (until, mut account) = license::request(&dir, key, "status", "", "")
            .inspect_err(|_| UNTIL.store(0, Ordering::Release))?;
        account["rights"] = policy::rights(&account);
        UNTIL.store(until, Ordering::Release);
        Ok::<_, String>(serde_json::json!({"until":until,"account":account,"now":license::now()}))
    })
    .await
    .map_err(|e| e.to_string())?
}
fn main() {
    if !verified_release() {
        std::process::exit(53)
    }
    if std::env::args().any(|x| x == "--verify-release") {
        return;
    }
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            activate,
            updates::update_progress,
            updates::install_update,
            updates::confirm_update_healthy,
            export::account,
            export::calculate_quote,
            export::quote_export,
            export::cancel_export,
            export::save_export
        ])
        .setup(|app| {
            let config = &app.config().app.windows[0];
            let probe = std::env::args().any(|a| a == "--test-native-bridge");
            let _window = tauri::WebviewWindowBuilder::from_config(app, config)?
                .on_document_title_changed(move |window, title| {
                    if probe {
                        let _ = window.set_title(&title);
                    }
                })
                .on_web_resource_request(move |request, response| {
                    let path = request.uri().path();
                    if probe && matches!(path, "/" | "/index.html") {
                        *response = tauri::http::Response::builder()
                            .header("content-type", "text/html")
                            .body(std::borrow::Cow::Borrowed(
                                include_bytes!("probe.html").as_slice(),
                            ))
                            .unwrap();
                    } else if !matches!(path, "/" | "/index.html")
                        && !(probe
                            && path == "/compute.bin"
                            && request.body()
                                == &[
                                    1u32, 8, 0, 0, 0, 0, 0, 1072693248, 0, 1073741824, 0, 0, 0, 0,
                                    0, 0, 0, 0,
                                ]
                                .iter()
                                .flat_map(|x| x.to_le_bytes())
                                .collect::<Vec<_>>())
                        && UNTIL.load(Ordering::Acquire) <= license::now()
                    {
                        *response = tauri::http::Response::builder()
                            .status(403)
                            .body(std::borrow::Cow::Owned(Vec::new()))
                            .unwrap();
                    } else if path == "/compute.bin" {
                        let result = if request.method() == "POST"
                            && request
                                .headers()
                                .get("x-printkit")
                                .is_some_and(|v| v == "53")
                        {
                            compute::dispatch(request.body())
                                .and_then(|out| serde_json::to_vec(&out).ok())
                        } else {
                            None
                        };
                        *response = tauri::http::Response::builder()
                            .status(if result.is_some() { 200 } else { 400 })
                            .header("content-type", "application/json")
                            .body(std::borrow::Cow::Owned(result.unwrap_or_default()))
                            .unwrap();
                    }
                    response.headers_mut().insert(
                        "cache-control",
                        tauri::http::HeaderValue::from_static("no-store"),
                    );
                })
                .build()?;
            if probe {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    for _ in 0..100 {
                        std::thread::sleep(std::time::Duration::from_millis(150));
                        match _window.title().as_deref() {
                            Ok("native-ok") => {
                                handle.exit(0);
                                return;
                            }
                            Ok("native-main-error") => {
                                handle.exit(54);
                                return;
                            }
                            Ok("native-worker-error") => {
                                handle.exit(55);
                                return;
                            }
                            _ => {}
                        }
                    }
                    handle.exit(56);
                });
                return Ok(());
            }
            #[cfg(debug_assertions)]
            if std::env::args().any(|a| a == "--smoke-test") {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(4));
                    let ok = _window.url().is_ok_and(|url| url.path() == "/app.html")
                        && UNTIL.load(Ordering::Acquire) > license::now();
                    handle.exit(if ok { 0 } else { 3 });
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("PrintKit failed to start");
}
