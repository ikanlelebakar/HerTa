//! Sync delta packet and conflict wire contracts.

use serde::{Deserialize, Serialize};

use super::hlc;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncDeltaOp {
    #[serde(alias = "op_id")]
    pub op_id: String,
    #[serde(alias = "table_name")]
    pub table_name: String,
    #[serde(alias = "record_id")]
    pub record_id: String,
    pub operation: String,
    #[serde(alias = "payload_json")]
    pub payload_json: String,
    #[serde(alias = "hlc_timestamp")]
    pub hlc_timestamp: String,
    #[serde(alias = "device_id")]
    pub device_id: String,
    #[serde(alias = "created_at")]
    pub created_at: String,
    #[serde(default, alias = "base_hlc")]
    pub base_hlc: Option<String>,
    #[serde(default, alias = "batch_id")]
    pub batch_id: Option<String>,
    #[serde(default, alias = "supersedes_hlcs_json")]
    pub supersedes_hlcs_json: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncDeltaPacket {
    #[serde(default = "default_format_version", alias = "format_version")]
    pub format_version: u32,
    #[serde(alias = "packet_id")]
    pub packet_id: String,
    #[serde(alias = "source_device_id")]
    pub source_device_id: String,
    #[serde(alias = "created_at")]
    pub created_at: String,
    #[serde(default, alias = "from_hlc")]
    pub from_hlc: Option<String>,
    #[serde(default, alias = "to_hlc")]
    pub to_hlc: Option<String>,
    #[serde(default)]
    pub ops: Vec<SyncDeltaOp>,
}

fn default_format_version() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ApplyDeltaReport {
    #[serde(alias = "applied_count")]
    pub applied_count: usize,
    #[serde(alias = "skipped_count")]
    pub skipped_count: usize,
    #[serde(alias = "auto_merged_count")]
    pub auto_merged_count: usize,
    #[serde(alias = "conflicts_opened")]
    pub conflicts_opened: usize,
    #[serde(alias = "open_conflict_count")]
    pub open_conflict_count: usize,
    #[serde(alias = "latest_hlc")]
    pub latest_hlc: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SyncConflictChoice {
    KeepLocal,
    KeepRemote,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncConflictRecord {
    pub id: String,
    #[serde(alias = "entity_type")]
    pub entity_type: String,
    #[serde(alias = "table_name")]
    pub table_name: String,
    #[serde(alias = "record_id")]
    pub record_id: String,
    #[serde(alias = "local_hlc")]
    pub local_hlc: String,
    #[serde(alias = "remote_hlc")]
    pub remote_hlc: String,
    #[serde(alias = "remote_device_id")]
    pub remote_device_id: String,
    #[serde(alias = "local_payload_json")]
    pub local_payload_json: String,
    #[serde(alias = "remote_payload_json")]
    pub remote_payload_json: String,
    pub status: String,
    #[serde(alias = "created_at")]
    pub created_at: String,
    #[serde(default, alias = "resolved_at")]
    pub resolved_at: Option<String>,
}

pub fn packet_bounds(ops: &[SyncDeltaOp], created_at: String, source_device_id: String) -> SyncDeltaPacket {
    let mut from_hlc: Option<String> = None;
    let mut to_hlc: Option<String> = None;
    for op in ops {
        match &from_hlc {
            Some(current) if hlc::compare(&op.hlc_timestamp, current) != std::cmp::Ordering::Less => {}
            _ => from_hlc = Some(op.hlc_timestamp.clone()),
        }
        match &to_hlc {
            Some(current) if hlc::compare(&op.hlc_timestamp, current) != std::cmp::Ordering::Greater => {}
            _ => to_hlc = Some(op.hlc_timestamp.clone()),
        }
    }
    SyncDeltaPacket {
        format_version: 1,
        packet_id: format!("pkt-{}", new_batch_id()),
        source_device_id,
        created_at,
        from_hlc,
        to_hlc,
        ops: ops.to_vec(),
    }
}

static UUID_SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Deterministic-shape RFC 4122-like identifier without an external rand dependency.
pub fn new_batch_id() -> String {
    let now = hlc::now_ms() as u128;
    let sequence = UUID_SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed) as u128;
    let pid = std::process::id() as u128;
    let mixed = now
        .wrapping_mul(0x9E37_79B9_7F4A_7C15)
        .wrapping_add(sequence.wrapping_mul(0xBF58_476D_1CE4_E5B9))
        .wrapping_add(pid);
    let high = mixed as u64;
    let low = (mixed >> 64) as u64 ^ (now as u64);
    format!(
        "{:08x}-{:04x}-4{:03x}-{:04x}-{:012x}",
        (high >> 32) as u32,
        (high >> 16) as u16,
        high & 0x0fff,
        ((low >> 48) as u16 & 0x3fff) | 0x8000,
        low & 0x0000_ffff_ffff_ffff
    )
}
