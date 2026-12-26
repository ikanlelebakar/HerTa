//! Hybrid Logical Clock helpers for the Rust sync engine.
//!
//! Wire format: `YYYY-MM-DDTHH:MM:SS.mmmZ-000000-<device_id>`.

use std::cmp::Ordering;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedHlc {
    pub ms: i64,
    pub counter: u32,
    pub device_id: String,
}

fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let yoe = year - era * 400;
    let mp = if month > 2 { month - 3 } else { month + 9 } as i64;
    let doy = (153 * mp + 2) / 5 + day as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = mp + if mp < 10 { 3 } else { -9 };
    let year = year + if month <= 2 { 1 } else { 0 };
    (year, month as u32, day as u32)
}

fn is_leap(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

fn days_in_month(year: i64, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap(year) => 29,
        2 => 28,
        _ => 0,
    }
}

fn digits(bytes: &[u8], start: usize, len: usize) -> Result<u32, String> {
    let slice = bytes
        .get(start..start + len)
        .ok_or_else(|| format!("HLC timestamp is truncated at byte {start}"))?;
    let mut value = 0u32;
    for byte in slice {
        if !byte.is_ascii_digit() {
            return Err("HLC timestamp contains a non-digit".to_string());
        }
        value = value * 10 + u32::from(byte - b'0');
    }
    Ok(value)
}

pub fn parse(hlc: &str) -> Result<ParsedHlc, String> {
    let bytes = hlc.as_bytes();
    if bytes.len() < 26 {
        return Err(format!("Invalid HLC '{hlc}': too short"));
    }
    if bytes[4] != b'-' || bytes[7] != b'-' || bytes[10] != b'T'
        || bytes[13] != b':' || bytes[16] != b':' || bytes[19] != b'.'
        || bytes[23] != b'Z'
    {
        return Err(format!("Invalid HLC '{hlc}': timestamp shape mismatch"));
    }
    let year = digits(bytes, 0, 4)? as i64;
    let month = digits(bytes, 5, 2)?;
    let day = digits(bytes, 8, 2)?;
    let hour = digits(bytes, 11, 2)?;
    let minute = digits(bytes, 14, 2)?;
    let second = digits(bytes, 17, 2)?;
    let millis = digits(bytes, 20, 3)?;
    if !(1..=12).contains(&month)
        || day == 0
        || day > days_in_month(year, month)
        || hour > 23
        || minute > 59
        || second > 59
    {
        return Err(format!("Invalid HLC '{hlc}': calendar component out of range"));
    }
    let ms = days_from_civil(year, month, day) * 86_400_000
        + i64::from(hour) * 3_600_000
        + i64::from(minute) * 60_000
        + i64::from(second) * 1_000
        + i64::from(millis);
    Ok(ParsedHlc {
        ms,
        counter: 0,
        device_id: String::new(),
    })
    .and_then(|mut partial| {
        if bytes[24] != b'-' {
            return Err(format!("Invalid HLC '{hlc}': missing counter separator"));
        }
        let rest = hlc
            .get(25..)
            .ok_or_else(|| format!("Invalid HLC '{hlc}': missing counter"))?;
        let dash = rest
            .find('-')
            .ok_or_else(|| format!("Invalid HLC '{hlc}': missing device separator"))?;
        let counter_text = &rest[..dash];
        if counter_text.is_empty()
            || counter_text.len() > 9
            || !counter_text.bytes().all(|byte| byte.is_ascii_digit())
        {
            return Err(format!("Invalid HLC '{hlc}': invalid counter"));
        }
        let counter = counter_text
            .parse::<u32>()
            .map_err(|_| format!("Invalid HLC '{hlc}': counter overflow"))?;
        let device_id = &rest[dash + 1..];
        if device_id.is_empty() {
            return Err(format!("Invalid HLC '{hlc}': empty device id"));
        }
        partial.counter = counter;
        partial.device_id = device_id.to_string();
        Ok(partial)
    })
}

pub fn format(ms: i64, counter: u32, device_id: &str) -> String {
    let days = ms.div_euclid(86_400_000);
    let within = ms.rem_euclid(86_400_000);
    let hour = within / 3_600_000;
    let minute = (within % 3_600_000) / 60_000;
    let second = (within % 60_000) / 1_000;
    let millis = within % 1_000;
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z-{:06}-{device_id}",
        counter
    )
}

pub fn compare(left: &str, right: &str) -> Ordering {
    match (parse(left), parse(right)) {
        (Ok(a), Ok(b)) => a
            .ms
            .cmp(&b.ms)
            .then(a.counter.cmp(&b.counter))
            .then(a.device_id.cmp(&b.device_id)),
        (Ok(_), Err(_)) => Ordering::Greater,
        (Err(_), Ok(_)) => Ordering::Less,
        _ => left.cmp(right),
    }
}

pub fn equal(left: &str, right: &str) -> bool {
    left == right || compare(left, right) == Ordering::Equal
}

/// Receive a remote HLC, advancing strictly past `local_max`, `remote_hlc` and `now_ms`.
pub fn receive(
    local_max: Option<&str>,
    remote_hlc: &str,
    now_ms: i64,
    local_device_id: &str,
) -> String {
    let local = local_max.and_then(|value| parse(value).ok());
    let remote = parse(remote_hlc).ok();
    let local_ms = local.as_ref().map(|value| value.ms);
    let remote_ms = remote.as_ref().map(|value| value.ms);
    let ms = now_ms
        .max(local_ms.unwrap_or(i64::MIN))
        .max(remote_ms.unwrap_or(i64::MIN));
    let counter = match (local_ms == Some(ms), remote_ms == Some(ms)) {
        (true, true) => local
            .as_ref()
            .unwrap()
            .counter
            .max(remote.as_ref().unwrap().counter)
            .saturating_add(1),
        (true, false) => local.as_ref().unwrap().counter.saturating_add(1),
        (false, true) => remote.as_ref().unwrap().counter.saturating_add(1),
        (false, false) => 0,
    };
    format(ms, counter, local_device_id)
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

pub fn iso_from_ms(ms: i64) -> String {
    let days = ms.div_euclid(86_400_000);
    let within = ms.rem_euclid(86_400_000);
    let hour = within / 3_600_000;
    let minute = (within % 3_600_000) / 60_000;
    let second = (within % 60_000) / 1_000;
    let millis = within % 1_000;
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

pub fn now_iso() -> String {
    iso_from_ms(now_ms())
}
