use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;
type Res<T> = Result<T, String>;
const BAD: &str = "Cấu hình xuất không hợp lệ.";

fn rule(code: &str) -> Res<(i64, &'static str)> {
    Ok(match code {
        "basic" => (0, ""),
        "contour" => (2, "contour"),
        "mixed" => (2, "grid"),
        "split" | "individual" => (2, "bleed"),
        "png2k" => (2, "model"),
        "quantity" | "sets" | "nest" => (3, "sticker"),
        "duplex" => (3, "duplex"),
        "knife" | "vector" | "route" => (3, "vector"),
        "stack" | "vdp" => (3, "vdp"),
        "png4k" => (3, "model"),
        "model" => (5, "model"),
        "dieline" => (5, "dieline"),
        _ => return Err(BAD.into()),
    })
}

pub fn authorize(a: &Value, code: &str) -> Res<i64> {
    if crate::updates::required(a) { return Err("Cần cập nhật PrintKit trước khi xuất file.".into()); }
    let plan = a["plan"].as_str().ok_or(BAD)?;
    let mut cost = 0;
    for f in code.split('+') {
        let (rate, module) = rule(f)?;
        match a["permissions"][f].as_str() {
            Some("deny") => return Err("Admin đã khóa chức năng này cho key của bạn.".into()),
            Some("allow") if plan != "trial" => continue,
            _ => {}
        }
        cost = cost.max(rate);
        match plan {
            "pro" | "business" | "legacy" => {}
            "standard" if f == "contour" || rate == 0 => {}
            "free" if rate == 0 => {}
            "standard" | "free" => {
                return Err(if f == "mixed" {
                    "Hãy tách tờ theo kích thước hoặc dùng Pro."
                } else {
                    "Cần gói Pro hoặc quyền riêng để xuất chức năng này."
                }
                .into())
            }
            "modules" => {
                if rate > 0
                    && !a["modules"]
                        .as_array()
                        .is_some_and(|ms| ms.iter().any(|x| x == module))
                {
                    return Err("Gói mua lẻ chưa bao gồm chức năng này.".into());
                }
            }
            "trial" => {
                if a["left"].as_u64().unwrap_or(0) == 0 {
                    return Err("Đã dùng hết 5 lượt hôm nay. Đặt lại lúc 0 giờ Việt Nam.".into());
                }
            }
            "credit" => {
                let balance = a["available"].as_i64().ok_or(BAD)?;
                if balance < rate {
                    return Err(format!("Cần {rate} Credit. Số dư khả dụng {balance}."));
                }
            }
            _ => return Err(BAD.into()),
        }
    }
    Ok(if plan == "credit" { cost } else { 0 })
}

pub fn rights(a: &Value) -> Value {
    let catalog: Vec<(String, Option<String>)> =
        serde_json::from_str(include_str!("catalog.json")).expect("V5 catalog");
    Value::Array(
        catalog
            .into_iter()
            .map(|(name, c)| {
                let Some(code) = c else {
                    return json!([name, "Miễn phí", 0]);
                };
                let state = match (a["plan"].as_str(), code.as_str()) {
                    _ if a["permissions"][&code] == "deny" => "Đã khóa",
                    _ if authorize(a, &code).is_ok() => "Được dùng",
                    (Some("standard"), "split") => "1 mẫu/lần",
                    (Some("standard"), "mixed") => "Tách tờ",
                    (Some("credit"), _) => "Thiếu Credit",
                    (Some("trial"), _) => "Hết lượt",
                    _ => "Ngoài gói",
                };
                json!([name, state, rule(&code).expect("catalog code").0])
            })
            .collect(),
    )
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Job {
    Document,
    Project,
    Settings,
    Report,
    Dieline,
    Model,
    Artwork {
        size: u32,
    },
    Numbering {
        count: u32,
        stack: bool,
    },
    Contour {
        original: bool,
        fill: bool,
        individual: bool,
        split: bool,
        vector: bool,
        thru: bool,
    },
    Impose {
        sources: Vec<Value>,
        role: String,
        sticker: bool,
        stack: bool,
        dimensions: Vec<[f64; 2]>,
        runs: Vec<u32>,
        nest: bool,
        sets: bool,
        duplex: bool,
        knife: bool,
        optimized: bool,
        vector: bool,
        single: bool,
    },
    Samples {
        count: u32,
        source: Value,
    },
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Input {
    pub name: String,
    job: Job,
}
type Codes = BTreeSet<String>;
fn source(v: &Value, single: bool, out: &mut Codes) -> Res<()> {
    // V5 projects may contain a legacy origin instead of a structured source.
    if let Some(old) = v.as_str() {
        for code in old.split('+') {
            rule(code)?;
            out.insert(
                if single && code == "split" {
                    "contour"
                } else {
                    code
                }
                .into(),
            );
        }
        return Ok(());
    }
    let job: Job = serde_json::from_value(v.clone()).map_err(|_| BAD)?;
    if !matches!(job, Job::Contour { .. } | Job::Numbering { .. }) {
        return Err(BAD.into());
    }
    job.collect(out, single)
}
impl Job {
    fn collect(&self, out: &mut Codes, one: bool) -> Res<()> {
        use Job::*;
        let mut add = |test: bool, f: &str| {
            if test {
                out.insert(f.into());
            }
        };
        match self {
            Document | Project | Report | Settings => {}
            Dieline => add(true, "dieline"),
            Model => add(true, "model"),
            Artwork { size } => {
                if !matches!(*size, 2048 | 4096) {
                    return Err(BAD.into());
                }
                add(true, if *size == 4096 { "png4k" } else { "png2k" })
            }
            Numbering { count, stack } => {
                if *count == 0 {
                    return Err(BAD.into());
                }
                add(*count > 1, "vdp");
                add(*stack, "stack")
            }
            Contour {
                original,
                fill,
                individual,
                split,
                vector,
                thru,
            } => {
                add(
                    !original || (*fill && (!individual || one)) || (*split && one),
                    "contour",
                );
                add(*fill && *individual && !one, "individual");
                add(*split && !one, "split");
                add(*vector, "vector");
                add(*thru, "knife");
            }
            Samples { count, source: v } => {
                if *count == 0 {
                    return Err(BAD.into());
                }
                add(*count > 1, "split");
                source(v, *count == 1, out)?
            }
            Impose {
                sources,
                role,
                sticker,
                stack,
                dimensions,
                runs,
                nest,
                sets,
                duplex,
                knife,
                optimized,
                vector,
                single,
            } => {
                if !matches!(
                    role.as_str(),
                    "print" | "cut" | "ai" | "ai_cut_only" | "pair" | "package" | "svg"
                ) {
                    return Err(BAD.into());
                }
                let dims = dimensions
                    .iter()
                    .map(|p| p.map(|n| (n * 100.).round() as i64))
                    .collect::<BTreeSet<_>>();
                if dims.iter().flatten().any(|n| *n <= 0) {
                    return Err(BAD.into());
                }
                add(dims.len() > 1, "mixed");
                add(*stack, "stack");
                add(*vector || role == "svg", "vector");
                if *sticker {
                    add(*nest, "nest");
                    add(*sets, "sets");
                    add(runs.windows(2).any(|p| p[0] != p[1]), "quantity");
                    add(*duplex, "duplex");
                    add(*knife, "knife");
                    add(
                        *optimized
                            && matches!(role.as_str(), "ai" | "ai_cut_only" | "pair" | "package"),
                        "route",
                    );
                }
                for v in sources {
                    source(v, *single, out)?
                }
            }
        }
        Ok(())
    }
}

// PrintKit emits STORE archives with explicit sizes, no data descriptors.
fn inspect_archive(mut data: &[u8], project: bool, codes: &mut Codes) -> Res<()> {
    let mut manifest = false;
    let mut count = 0;
    while data.starts_with(b"PK\x03\x04") {
        let header = data.get(..30).ok_or(BAD)?;
        let word = |i: usize| u16::from_le_bytes([header[i], header[i + 1]]) as usize;
        if word(8) != 0 || word(6) & 9 != 0 {
            return Err(BAD.into());
        }
        let size = u32::from_le_bytes(header[18..22].try_into().unwrap()) as usize;
        let name = std::str::from_utf8(data.get(30..30 + word(26)).ok_or(BAD)?)
            .map_err(|_| BAD)?
            .to_ascii_lowercase();
        let start = 30 + word(26) + word(28);
        let body = data.get(start..start + size).ok_or(BAD)?;
        if project && name == "manifest.json" {
            manifest = serde_json::from_slice::<Value>(body)
                .is_ok_and(|v| v["format"] == "printkit-project");
        }
        if !project && (name.ends_with(".svg") || name.ends_with(".dxf")) {
            codes.insert("vector".into());
        }
        data = &data[start + size..];
        count += 1;
    }
    if count == 0 || !data.starts_with(b"PK\x01\x02") || (project && !manifest) {
        return Err(BAD.into());
    }
    Ok(())
}
impl Input {
    pub fn classify(&self, data: &[u8]) -> Res<String> {
        let mut codes = Codes::new();
        self.job.collect(&mut codes, false)?;
        let ext = self
            .name
            .rsplit_once('.')
            .ok_or(BAD)?
            .1
            .to_ascii_lowercase();
        if data.is_empty() || self.name.contains(['/', '\\', '\0', ':']) {
            return Err(BAD.into());
        }
        let pdf = data.starts_with(b"%PDF-");
        let zip = data.starts_with(b"PK\x03\x04");
        let png = data.starts_with(b"\x89PNG\r\n\x1a\n") && data.len() >= 24;
        let svg = String::from_utf8_lossy(&data[..data.len().min(1024)]).contains("<svg");
        let valid = match &self.job {
            Job::Settings | Job::Report => {
                ext == "json" && serde_json::from_slice::<Value>(data).is_ok()
            }
            Job::Project => ext == "printkit" && zip,
            Job::Model => ext == "glb" && data.starts_with(b"glTF"),
            Job::Artwork { size } => {
                png && ext == "png"
                    && u32::from_be_bytes(data[16..20].try_into().unwrap())
                        .max(u32::from_be_bytes(data[20..24].try_into().unwrap()))
                        == *size
            }
            Job::Dieline => (ext == "pdf" && pdf) || (ext == "svg" && svg),
            Job::Numbering { .. } | Job::Document => (ext == "pdf" && pdf) || (ext == "zip" && zip),
            Job::Samples { .. } => ext == "pdf" && pdf,
            Job::Contour { .. } | Job::Impose { .. } => match ext.as_str() {
                "pdf" | "ai" => pdf,
                "png" => png,
                "zip" => zip,
                "jpg" | "jpeg" => data.starts_with(&[255, 216]),
                "svg" | "dxf" => {
                    codes.insert("vector".into());
                    if ext == "svg" {
                        svg
                    } else {
                        data.windows(7).take(1024).any(|w| w == b"SECTION")
                    }
                }
                _ => false,
            },
        };
        if !valid {
            return Err("Định dạng file không khớp với tác vụ xuất.".into());
        }
        if zip {
            inspect_archive(data, matches!(self.job, Job::Project), &mut codes)?;
        }
        codes.remove("basic");
        Ok(if codes.is_empty() {
            "basic".into()
        } else {
            codes.into_iter().collect::<Vec<_>>().join("+")
        })
    }
}

#[cfg(test)]
pub fn cases() -> Vec<Option<(Input, Vec<u8>, i64)>> {
    let cases: Vec<Option<Input>> = serde_json::from_str(include_str!("cases.json")).unwrap();
    let expected: Value =
        serde_json::from_str(include_str!("../../licensing/cloud/v5.fixture.json")).unwrap();
    assert_eq!(cases.len(), 40);
    cases
        .into_iter()
        .enumerate()
        .map(|(i, c)| {
            c.map(|input| {
                let data = match &input.job {
                    Job::Model => b"glTF".to_vec(),
                    Job::Artwork { size } => {
                        let mut b = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
                        b.extend(size.to_be_bytes());
                        b.extend(size.to_be_bytes());
                        b
                    }
                    _ if input.name.ends_with(".svg") => b"<svg/>".to_vec(),
                    _ => b"%PDF-1.7\n%%EOF".to_vec(),
                };
                (input, data, expected[i][1].as_i64().unwrap())
            })
        })
        .collect()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_plans() {
        let expected: Value =
            serde_json::from_str(include_str!("../../licensing/cloud/v5.fixture.json")).unwrap();
        let mut total = 0;
        for plan in [
            "free", "credit", "standard", "trial", "modules", "business", "pro",
        ] {
            let a = json!({"plan":plan,"available":120,"left":5,"modules":[]});
            let rows = rights(&a);
            assert_eq!(rows.as_array().unwrap().len(), 40);
            for (i, case) in cases().into_iter().enumerate() {
                assert_eq!(rows[i][2], expected[i][1]);
                let Some((input, data, fee)) = case else {
                    assert_eq!(rows[i][1], "Miễn phí");
                    continue;
                };
                let f = input.classify(&data).unwrap();
                let allowed = fee == 0
                    || matches!(plan, "trial" | "business" | "pro" | "credit")
                    || plan == "standard" && expected[i][2] == "Có";
                let amount = authorize(&a, &f);
                assert_eq!(amount.is_ok(), allowed, "{plan} row {}", i + 1);
                if allowed {
                    assert_eq!(amount.unwrap(), if plan == "credit" { fee } else { 0 });
                }
                if plan == "credit" {
                    total += fee;
                }
            }
        }
        assert_eq!(total, 65);
    }
    #[test]
    fn reject_invalid_jobs() {
        assert!(serde_json::from_str::<Input>(r#"{"name":"f.pdf","feature":"basic"}"#).is_err());
        let i: Input =
            serde_json::from_value(json!({"name":"x.svg","job":{"kind":"document"}})).unwrap();
        assert!(i.classify(b"<svg/>").is_err());
        assert!(authorize(&json!({"plan":"pro"}), "invalid").is_err());
        assert!(authorize(&json!({"plan":"trial","left":0}), "basic").is_err());
        assert!(authorize(&json!({"plan":"credit","available":2}), "nest").is_err());
        assert_eq!(
            authorize(
                &json!({"plan":"credit","available":3}),
                "nest+split+contour"
            )
            .unwrap(),
            3
        );
        assert!(authorize(&json!({"plan":"modules","modules":["bleed"]}), "split+nest").is_err());
    }
}

#[test]
fn overrides() {
    assert!(authorize(&json!({"plan":"pro","permissions":{"nest":"deny"}}),"basic+nest").is_err());
    assert_eq!(authorize(&json!({"plan":"free","permissions":{"nest":"allow"}}),"basic+nest"),Ok(0));
    assert!(authorize(&json!({"plan":"trial","left":0,"permissions":{"nest":"allow"}}),"nest").is_err());
}
