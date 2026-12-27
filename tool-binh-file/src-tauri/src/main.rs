#![windows_subsystem = "windows"]
mod export;
mod license;
mod policy;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::Manager;
static UNTIL: AtomicU64 = AtomicU64::new(0);
static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[tauri::command]
async fn activate(app: tauri::AppHandle, key: String) -> Result<u64, String> {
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

        let until = license::check(&dir, key).inspect_err(|_| UNTIL.store(0, Ordering::Release))?;
        UNTIL.store(until, Ordering::Release);
        Ok::<_, String>(until)
    })
    .await
    .map_err(|e| e.to_string())?
}
fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            activate,
            export::account,
            export::quote_export,
            export::cancel_export,
            export::save_export
        ])
        .setup(|app| {
            let config = &app.config().app.windows[0];
            let _window = tauri::WebviewWindowBuilder::from_config(app, config)?
                .on_web_resource_request(|request, response| {
                    let path = request.uri().path();
                    if !matches!(path, "/" | "/index.html")
                        && UNTIL.load(Ordering::Acquire) <= license::now()
                    {
                        *response = tauri::http::Response::builder()
                            .status(403)
                            .body(std::borrow::Cow::Owned(Vec::new()))
                            .unwrap();
                    }
                    response.headers_mut().insert(
                        "cache-control",
                        tauri::http::HeaderValue::from_static("no-store"),
                    );
                })
                .build()?;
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
