//! Deterministic remote file names and snapshot compaction planning.

use serde::{Deserialize, Serialize};

pub const VAULT_FILENAME: &str = "vault.json";
pub const DEFAULT_COMPACTION_THRESHOLD: usize = 50;
const ENCRYPTED_SUFFIX: &str = ".herta.enc";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CompactionPlan {
    pub should_compact: bool,
    pub latest_snapshot: Option<String>,
    pub delta_count: usize,
    pub deletion_candidates: Vec<String>,
    pub new_snapshot_required: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedFile {
    pub(crate) timestamp: String,
    pub(crate) name: String,
}

fn sanitize_component(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '.' {
                ch
            } else {
                '-'
            }
        })
        .collect();
    if cleaned.trim_matches('-').is_empty() {
        "unknown".to_string()
    } else {
        cleaned
    }
}

/// Convert an ISO timestamp to `YYYYMMDDTHHMMSSZ` for compact deterministic names.
pub fn compact_timestamp(iso: &str) -> String {
    let digits: Vec<char> = iso.chars().filter(|ch| ch.is_ascii_digit()).collect();
    if digits.len() >= 14 {
        let part = |start: usize, end: usize| -> String { digits[start..end].iter().collect() };
        format!(
            "{}{}{}T{}{}{}Z",
            part(0, 4),
            part(4, 6),
            part(6, 8),
            part(8, 10),
            part(10, 12),
            part(12, 14)
        )
    } else {
        let cleaned: String = iso.chars().filter(|ch| ch.is_ascii_alphanumeric()).collect();
        if cleaned.is_empty() {
            "19700101T000000Z".to_string()
        } else {
            cleaned
        }
    }
}

pub fn short_device_id(device_id: &str) -> String {
    let cleaned: String = device_id
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .take(8)
        .collect::<String>()
        .to_ascii_lowercase();
    if cleaned.is_empty() {
        "device".to_string()
    } else {
        cleaned
    }
}

pub fn snapshot_filename(created_at: &str, snapshot_id: &str) -> String {
    format!(
        "snapshot_{}_{}{}",
        compact_timestamp(created_at),
        sanitize_component(snapshot_id),
        ENCRYPTED_SUFFIX
    )
}

pub fn delta_filename(created_at: &str, source_device_id: &str, packet_id: &str) -> String {
    format!(
        "delta_{}_{}_{}{}",
        compact_timestamp(created_at),
        short_device_id(source_device_id),
        sanitize_component(packet_id),
        ENCRYPTED_SUFFIX
    )
}

fn parse_remote_file(name: &str) -> Option<ParsedFile> {
    if !name.ends_with(ENCRYPTED_SUFFIX) {
        return None;
    }
    if let Some(rest) = name
        .strip_prefix("snapshot_")
        .and_then(|value| value.strip_suffix(ENCRYPTED_SUFFIX))
    {
        let (timestamp, snapshot_id) = rest.split_once('_')?;
        if timestamp.is_empty()
            || snapshot_id.is_empty()
            || !timestamp.chars().all(|ch| ch.is_ascii_alphanumeric())
        {
            return None;
        }
        return Some(ParsedFile {
            timestamp: timestamp.to_string(),
            name: name.to_string(),
        });
    }
    if let Some(rest) = name
        .strip_prefix("delta_")
        .and_then(|value| value.strip_suffix(ENCRYPTED_SUFFIX))
    {
        let mut parts = rest.splitn(3, '_');
        let timestamp = parts.next()?;
        let device = parts.next()?;
        let packet_id = parts.next()?;
        if timestamp.is_empty()
            || device.is_empty()
            || packet_id.is_empty()
            || !timestamp.chars().all(|ch| ch.is_ascii_alphanumeric())
        {
            return None;
        }
        return Some(ParsedFile {
            timestamp: timestamp.to_string(),
            name: name.to_string(),
        });
    }
    None
}

pub(crate) fn classify_remote_files<S: AsRef<str>>(
    remote_files: &[S],
) -> (Vec<ParsedFile>, Vec<ParsedFile>) {
    let mut snapshots: Vec<ParsedFile> = Vec::new();
    let mut deltas: Vec<ParsedFile> = Vec::new();
    for file in remote_files {
        let name = file.as_ref();
        let Some(parsed) = parse_remote_file(name) else {
            continue;
        };
        if name.starts_with("snapshot_") {
            snapshots.push(parsed);
        } else if name.starts_with("delta_") {
            deltas.push(parsed);
        }
    }
    snapshots.sort_by(|left, right| {
        left.timestamp
            .cmp(&right.timestamp)
            .then_with(|| left.name.cmp(&right.name))
    });
    deltas.sort_by(|left, right| {
        left.timestamp
            .cmp(&right.timestamp)
            .then_with(|| left.name.cmp(&right.name))
    });
    (snapshots, deltas)
}

/// Decide whether remote delta files should be compacted into a fresh snapshot.
///
/// `deletion_candidates` lists only deltas superseded by the latest known
/// snapshot. Callers must upload and verify a fresh snapshot before deleting
/// them.
pub fn plan_compaction<S: AsRef<str>>(remote_files: &[S], threshold: usize) -> CompactionPlan {
    let (snapshots, deltas) = classify_remote_files(remote_files);
    let latest_snapshot = snapshots.last().cloned();
    let delta_count = deltas.len();
    let should_compact = threshold > 0 && delta_count >= threshold;
    let mut deletion_candidates = Vec::new();
    if should_compact {
        if let Some(latest) = &latest_snapshot {
            for delta in &deltas {
                if delta.timestamp <= latest.timestamp {
                    deletion_candidates.push(delta.name.clone());
                }
            }
        }
    }
    CompactionPlan {
        should_compact,
        latest_snapshot: latest_snapshot.map(|snapshot| snapshot.name),
        delta_count,
        deletion_candidates,
        new_snapshot_required: should_compact,
    }
}

pub fn plan_compaction_default<S: AsRef<str>>(remote_files: &[S]) -> CompactionPlan {
    plan_compaction(remote_files, DEFAULT_COMPACTION_THRESHOLD)
}
