use ed25519_dalek::{Signature, VerifyingKey};
use serde_json::{json, Value};
use std::{
    fs,
    path::Path,
    ptr::{null, null_mut},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB},
};

type Result<T> = std::result::Result<T, &'static str>;
const BAD: &str = "Giấy phép không hợp lệ hoặc đã hết hạn.";
const IO: &str = "Không thể lưu hoặc đọc giấy phép Windows.";
const CLOCK_ERROR: &str =
    "Đồng hồ máy không khớp. Hãy đồng bộ giờ Windows và kết nối Internet để xác thực lại.";
const DAY: u64 = 86400;
static ANCHOR: std::sync::Mutex<Option<(u64, std::time::Instant)>> = std::sync::Mutex::new(None);
fn wall() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

// Monotonic time continues advancing when Windows wall time is set back.
pub fn now() -> u64 {
    let anchor = ANCHOR.lock().unwrap_or_else(|e| e.into_inner());
    wall().max(
        anchor
            .as_ref()
            .map_or(0, |(t, s)| t.saturating_add(s.elapsed().as_secs())),
    )
}
fn offline_time(local: u64, last: u64, running: u64) -> Result<u64> {
    let floor = last.max(running);
    if local.saturating_add(120) < floor {
        return Err(CLOCK_ERROR);
    }
    Ok(floor.max(local))
}
fn protect(data: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    if data.is_empty() || data.len() > 16384 {
        return Err(IO);
    }
    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len() as _,
        pbData: data.as_ptr() as _,
    };
    let mut out = CRYPT_INTEGER_BLOB::default();
    // DPAPI owns the output buffer until LocalFree. No machine-wide scope.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(&input, null(), null(), null(), null(), 1, &mut out)
        } else {
            CryptUnprotectData(&input, null_mut(), null(), null(), null(), 1, &mut out)
        };
        if ok == 0 || out.pbData.is_null() {
            return Err(IO);
        }
        let copy = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData.cast());
        Ok(copy)
    }
}
pub fn random() -> Result<String> {
    let mut b = [0; 32];
    getrandom::fill(&mut b).map_err(|_| IO)?;
    Ok(hex::encode(b))
}
fn verify(token: &Value, pk: &str, device: &str, nonce: Option<&str>, time: u64) -> Result<u64> {
    let body = token["body"].as_str().ok_or(BAD)?;
    let key: [u8; 32] = hex::decode(pk)
        .map_err(|_| BAD)?
        .try_into()
        .map_err(|_| BAD)?;
    let sig = hex::decode(token["sig"].as_str().ok_or(BAD)?).map_err(|_| BAD)?;
    VerifyingKey::from_bytes(&key)
        .map_err(|_| BAD)?
        .verify_strict(
            body.as_bytes(),
            &Signature::from_slice(&sig).map_err(|_| BAD)?,
        )
        .map_err(|_| BAD)?;
    let claims: Value = serde_json::from_str(body).map_err(|_| BAD)?;
    let issued = claims["issued"].as_u64().ok_or(BAD)?;
    let until = claims["until"].as_u64().ok_or(BAD)?;
    let days = claims["account"]["offlineDays"].as_u64().unwrap_or(7);
    if days > 30 || until > claims["account"]["expiry"].as_u64().unwrap_or(u64::MAX) {
        return Err(BAD);
    }
    if nonce.is_none() && days == 0 {
        return Err("Gói này yêu cầu kết nối Internet.");
    }
    if nonce.is_some() && issued.abs_diff(time) > 120 {
        return Err(CLOCK_ERROR);
    }
    if nonce.is_none() && issued > time.saturating_add(120) {
        return Err(CLOCK_ERROR);
    }
    if claims["product"] != "PrintKit"
        || claims["device"] != device
        || nonce.is_some_and(|n| claims["nonce"] != n)
        || until <= time
        || until <= issued
        || until - issued > (if days == 0 { 300 } else { days * DAY })
    {
        return Err(BAD);
    }
    Ok(until)
}
#[cfg(test)]
pub fn check(dir: &Path, input: String) -> Result<u64> {
    request(dir, input, "status", "", "").map(|x| x.0)
}

pub fn request(
    dir: &Path,
    input: String,
    op: &str,
    id: &str,
    feature: &str,
) -> Result<(u64, Value)> {
    let url = option_env!("PRINTKIT_API").unwrap_or("");
    if !(url.starts_with("https://")
        || cfg!(debug_assertions) && url == "http://127.0.0.1:47831/activate")
    {
        return Err("Chưa cấu hình máy chủ bản quyền.");
    }
    let pk = option_env!("PRINTKIT_PUBLIC").ok_or(BAD)?;
    fs::create_dir_all(dir).map_err(|_| IO)?;
    let file = dir.join("license.bin");
    let old: Value = fs::read(&file)
        .ok()
        .and_then(|b| protect(&b, false).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let device = match old["device"].as_str() {
        Some(s) => s.to_owned(),
        None => random()?,
    };
    let auto = input.is_empty();
    let key = if auto {
        old["key"]
            .as_str()
            .ok_or("Nhập key để kích hoạt lần đầu.")?
    } else {
        input.trim()
    };
    if key.len() != 44 || !key.starts_with("PKT-") {
        return Err(BAD);
    }
    let nonce = random()?;
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(8)))
        .max_redirects(0)
        .build();
    let response = ureq::Agent::new_with_config(config)
        .post(url)
        .header("Content-Type", "application/json")
        .send(json!({"appVersion":env!("CARGO_PKG_VERSION"),"leaseVersion":2,"key":key,"device":device,"nonce":nonce,"operation":op,"ref":id,"feature":feature}).to_string());
    let (token, online) = match response {
        Ok(mut r) if r.status() == 200 => {
            let bytes = r
                .body_mut()
                .with_config()
                .limit(8192)
                .read_to_vec()
                .map_err(|_| BAD)?;
            (
                serde_json::from_slice::<Value>(&bytes).map_err(|_| BAD)?,
                true,
            )
        }
        Err(ureq::Error::StatusCode(403)) => {
            if old["key"] == key {
                fs::remove_file(&file).map_err(|_| IO)?;
            }
            return Err("Key bị thu hồi, hết hạn, không đúng hoặc đã đủ số máy.");
        }
        Err(_) if op == "status" && auto => (old["token"].clone(), false),
        _ => return Err("Không kết nối được máy chủ kích hoạt."),
    };
    let time = if online {
        wall()
    } else {
        offline_time(wall(), old["last"].as_u64().ok_or(BAD)?, now())?
    };
    let until = verify(&token, pk, &device, online.then_some(nonce.as_str()), time)?;
    let claims: Value =
        serde_json::from_str(token["body"].as_str().ok_or(BAD)?).map_err(|_| BAD)?;
    let issued = claims["issued"].as_u64().ok_or(BAD)?;
    let effective = if online { issued } else { time.max(issued) };
    if effective >= until {
        return Err(BAD);
    }
    {
        let mut anchor = ANCHOR.lock().map_err(|_| BAD)?;
        if online || anchor.is_none() {
            *anchor = Some((effective, std::time::Instant::now()))
        }
    }
    if op == "status" {
        let cache = json!({"key":key,"device":device,"token":token,"last":effective});
        let tmp = dir.join("license.tmp");
        fs::write(&tmp, protect(cache.to_string().as_bytes(), true)?).map_err(|_| IO)?;
        fs::rename(tmp, file).map_err(|_| IO)?;
    }
    let a = &claims["account"];
    if op != "status" && (a["operation"] != op || a["ref"] != id) {
        return Err("Máy chủ chưa hỗ trợ Credit V5.");
    }
    let mut account = a.clone();
    if account.is_object() {
        if account["plan"] == "credit" { account["plan"] = json!("free"); }
        account["version"] = json!(env!("CARGO_PKG_VERSION"));
        account["online"] = json!(online);
        account["verifiedAt"] = json!(issued);
        account["offlineUntil"] = json!(until);
        account["licenseId"] = claims["id"].clone();
    }
    Ok((until, account))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};
    #[test]
    fn lease_boundaries() {
        let key = SigningKey::from_bytes(&[17; 32]);
        let pk = hex::encode(key.verifying_key().as_bytes());
        let body = json!({"issued":100,"until":500,"product":"PrintKit","device":"a","nonce":"n"})
            .to_string();
        let sig = hex::encode(key.sign(body.as_bytes()).to_bytes());
        let mut t = json!({"body":body,"sig":sig});
        assert_eq!(verify(&t, &pk, "a", Some("n"), 200), Ok(500));
        assert!(verify(&t, &pk, "b", None, 200).is_err());
        assert!(verify(&t, &pk, "a", Some("x"), 200).is_err());
        assert!(verify(&t, &pk, "a", None, 500).is_err());
        t["body"] = Value::String(body.replace("500", "600"));
        assert!(verify(&t, &pk, "a", None, 200).is_err());
    }
    #[test]
    fn offline_stops_at_key_expiry_or_seven_days() {
        let key = SigningKey::from_bytes(&[23; 32]);
        let pk = hex::encode(key.verifying_key().as_bytes());
        let issued = 1_800_000_000u64;
        let day = 86_400u64;
        for (days, valid_days) in [(2, 2), (30, 7)] {
            let until = issued + valid_days * day;
            let body = json!({"product":"PrintKit","device":"test","nonce":"online",
                "issued":issued,"until":until,"account":{"expiry":issued+days*day}})
            .to_string();
            let sig = hex::encode(key.sign(body.as_bytes()).to_bytes());
            let t = json!({"body":body,"sig":sig});
            assert_eq!(verify(&t, &pk, "test", Some("online"), issued), Ok(until));
            assert_eq!(verify(&t, &pk, "test", None, until - 1), Ok(until));
            assert!(verify(&t, &pk, "test", None, until).is_err());
            assert!(verify(&t, &pk, "test", None, until + day).is_err());
        }
    }
    #[test]
    fn rollback_and_signed_limits() {
        assert_eq!(offline_time(800, 1000, 700), Err(CLOCK_ERROR));
        assert_eq!(offline_time(990, 1000, 1050), Ok(1050));
        assert_eq!(offline_time(1000, 999, 1121), Err(CLOCK_ERROR));
        let key = SigningKey::from_bytes(&[31; 32]);
        let pk = hex::encode(key.verifying_key().as_bytes());
        for (days, span, valid) in [
            (0, 300, true),
            (1, 86401, false),
            (30, 2592000, true),
            (31, 86400, false),
        ] {
            let body=json!({"issued":500,"until":500+span,"device":"a","product":"PrintKit","nonce":"n","account":{"offlineDays":days,"expiry":500+span}}).to_string();
            let sig = hex::encode(key.sign(body.as_bytes()).to_bytes());
            let t = json!({"body":body,"sig":sig});
            assert_eq!(verify(&t, &pk, "a", Some("n"), 500).is_ok(), valid);
            assert_eq!(verify(&t, &pk, "a", None, 501).is_ok(), valid && days > 0);
            assert!(verify(&t, &pk, "a", Some("n"), 300).is_err());
        }
    }
    #[test]
    fn windows_cache() {
        let mut b = protect(b"test", true).unwrap();
        assert_eq!(protect(&b, false).unwrap(), b"test");
        let last = b.len() - 1;
        b[last] ^= 1;
        assert!(protect(&b, false).is_err());
    }
}
