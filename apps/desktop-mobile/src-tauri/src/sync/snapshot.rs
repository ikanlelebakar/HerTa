//! Encrypted snapshot export/apply and compaction planning (transport-agnostic).

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value as JsonValue};

use crate::db::commands;
use crate::db::schema_allowlist::{find_table, is_device_local, TableSpec, TABLES};

use super::engine;
use super::hlc;
use super::packet::{self, ApplyDeltaReport, SyncDeltaOp, SyncDeltaPacket};

pub const SNAPSHOT_FORMAT_VERSION: u32 = 1;
pub const SNAPSHOT_MARKER_TABLE: &str = "__snapshot_marker__";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SyncSnapshotPacket {
    #[serde(default = "default_format_version", alias = "formatVersion")]
    pub format_version: u32,
    #[serde(alias = "snapshotId")]
    pub snapshot_id: String,
    #[serde(alias = "sourceDeviceId")]
    pub source_device_id: String,
    #[serde(alias = "createdAt")]
    pub created_at: String,
    #[serde(default, alias = "maxHlc")]
    pub max_hlc: Option<String>,
    #[serde(default, alias = "includedOpIds")]
    pub included_op_ids: Vec<String>,
    #[serde(default)]
    pub tables: BTreeMap<String, Vec<JsonValue>>,
}

fn default_format_version() -> u32 {
    SNAPSHOT_FORMAT_VERSION
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ApplySnapshotReport {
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
    #[serde(default, alias = "mode")]
    pub mode: String,
}

fn is_tombstone(row: &Map<String, JsonValue>) -> bool {
    match row.get("deleted_at") {
        None | Some(JsonValue::Null) => false,
        Some(JsonValue::String(text)) => !text.is_empty(),
        Some(_) => true,
    }
}

fn row_string(row: &Map<String, JsonValue>, key: &str) -> Option<String> {
    row.get(key)
        .and_then(JsonValue::as_str)
        .filter(|text| !text.trim().is_empty())
        .map(str::to_string)
}

fn partition_tables(
    snapshot: &SyncSnapshotPacket,
) -> Result<Vec<(&'static TableSpec, Vec<Map<String, JsonValue>>)>, String> {
    let mut resolved: Vec<(&'static TableSpec, Vec<Map<String, JsonValue>>)> = Vec::new();
    let mut seen: BTreeSet<&'static str> = BTreeSet::new();
    for (name, rows) in &snapshot.tables {
        let Some(spec) = find_table(name) else {
            return Err(format!("Snapshot contains unknown table '{name}'"));
        };
        if is_device_local(spec) {
            return Err(format!(
                "Snapshot contains device-local table '{}'",
                spec.domain
            ));
        }
        if !seen.insert(spec.sql) {
            return Err(format!("Snapshot contains duplicate table '{}'", spec.domain));
        }
        let mut parsed = Vec::with_capacity(rows.len());
        for value in rows {
            let JsonValue::Object(row) = value else {
                return Err(format!(
                    "Snapshot table '{}' rows must be JSON objects",
                    spec.domain
                ));
            };
            parsed.push(row.clone());
        }
        resolved.push((spec, parsed));
    }
    Ok(resolved)
}

fn upsert_metadata(connection: &Connection, key: &str, value: &str) -> Result<(), String> {
    let spec = find_table("syncMetadata")
        .or_else(|| find_table("sync_metadata"))
        .ok_or_else(|| "sync_metadata table is missing from schema allowlist".to_string())?;
    let mut row = Map::new();
    row.insert("key".to_string(), JsonValue::String(key.to_string()));
    row.insert("value".to_string(), JsonValue::String(value.to_string()));
    commands::upsert_row(connection, spec, &row)
}

fn insert_included_markers(
    connection: &Connection,
    snapshot: &SyncSnapshotPacket,
) -> Result<(), String> {
    let spec = find_table("crdtOplog")
        .or_else(|| find_table("crdt_oplog"))
        .ok_or_else(|| "crdt_oplog table is missing from schema allowlist".to_string())?;
    let marker_hlc = snapshot
        .max_hlc
        .clone()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| snapshot.created_at.clone());
    let sql = "INSERT OR IGNORE INTO \"crdt_oplog\" \
               (\"op_id\", \"table_name\", \"record_id\", \"operation\", \"payload_json\", \
                \"hlc_timestamp\", \"device_id\", \"is_synced\", \"created_at\", \"base_hlc\", \
                \"batch_id\", \"supersedes_hlcs_json\") \
               VALUES (?1, ?2, ?3, 'UPSERT', '{}', ?4, ?5, 1, ?6, NULL, ?7, NULL)";
    let mut statement = connection
        .prepare(sql)
        .map_err(|error| format!("Failed to prepare snapshot marker insert: {error}"))?;
    let _ = spec;
    for op_id in &snapshot.included_op_ids {
        if op_id.trim().is_empty() {
            continue;
        }
        statement
            .execute(rusqlite::params![
                op_id,
                SNAPSHOT_MARKER_TABLE,
                snapshot.snapshot_id,
                marker_hlc,
                snapshot.source_device_id,
                snapshot.created_at,
                snapshot.snapshot_id,
            ])
            .map_err(|error| format!("Failed to insert snapshot marker '{op_id}': {error}"))?;
    }
    Ok(())
}

fn advance_hlc_floor(
    connection: &Connection,
    snapshot: &SyncSnapshotPacket,
    local_device: &str,
) -> Result<String, String> {
    let local_max = engine::local_max_hlc(connection)?;
    let remote = snapshot
        .max_hlc
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("");
    let floor = hlc::receive(
        local_max.as_deref(),
        remote,
        hlc::now_ms(),
        local_device,
    );
    upsert_metadata(connection, "hlc_floor", &floor)?;
    Ok(floor)
}

pub fn export_snapshot(connection: &Connection) -> Result<SyncSnapshotPacket, String> {
    let transaction = connection
        .unchecked_transaction()
        .map_err(|error| format!("Failed to begin snapshot export transaction: {error}"))?;
    let source_device_id = engine::local_device_id(&transaction)?;
    let mut tables: BTreeMap<String, Vec<JsonValue>> = BTreeMap::new();
    for spec in TABLES {
        if is_device_local(spec) {
            continue;
        }
        let rows = commands::select_all_rows(&transaction, spec)?;
        tables.insert(
            spec.sql.to_string(),
            rows.into_iter().map(JsonValue::Object).collect(),
        );
    }
    let included_op_ids: Vec<String> = {
        let mut statement = transaction
            .prepare("SELECT \"op_id\" FROM \"crdt_oplog\" ORDER BY \"op_id\"")
            .map_err(|error| format!("Failed to prepare snapshot oplog query: {error}"))?;
        let rows = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|error| format!("Failed to query snapshot oplog ids: {error}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("Failed to read snapshot oplog ids: {error}"))?
    };
    let max_hlc = engine::local_max_hlc(&transaction)?;
    let snapshot = SyncSnapshotPacket {
        format_version: SNAPSHOT_FORMAT_VERSION,
        snapshot_id: format!("snap-{}", packet::new_batch_id()),
        source_device_id,
        created_at: hlc::now_iso(),
        max_hlc,
        included_op_ids,
        tables,
    };
    transaction
        .commit()
        .map_err(|error| format!("Failed to commit snapshot export transaction: {error}"))?;
    Ok(snapshot)
}

fn apply_fresh_snapshot(
    transaction: &Connection,
    snapshot: &SyncSnapshotPacket,
    resolved: &[(&'static TableSpec, Vec<Map<String, JsonValue>>)],
) -> Result<ApplySnapshotReport, String> {
    for spec in TABLES {
        if is_device_local(spec) {
            continue;
        }
        let sql = format!("DELETE FROM {}", commands::quote(spec.sql));
        transaction
            .execute(&sql, [])
            .map_err(|error| format!("Failed to clear {} for snapshot: {error}", spec.domain))?;
    }
    let mut inserted = 0usize;
    for (spec, rows) in resolved {
        for row in rows {
            commands::upsert_row(transaction, spec, row)?;
            inserted += 1;
        }
    }
    insert_included_markers(transaction, snapshot)?;
    upsert_metadata(transaction, "schema_seeded_v1", "true")?;
    let local_device = engine::local_device_id(transaction)?;
    let floor = advance_hlc_floor(transaction, snapshot, &local_device)?;
    Ok(ApplySnapshotReport {
        applied_count: inserted,
        skipped_count: 0,
        auto_merged_count: inserted,
        conflicts_opened: 0,
        open_conflict_count: 0,
        latest_hlc: Some(floor),
        mode: "FRESH".to_string(),
    })
}

fn build_snapshot_delta_packet(
    snapshot: &SyncSnapshotPacket,
    resolved: &[(&'static TableSpec, Vec<Map<String, JsonValue>>)],
) -> Result<SyncDeltaPacket, String> {
    let fallback_hlc = snapshot
        .max_hlc
        .clone()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| snapshot.created_at.clone());
    let mut ops: Vec<SyncDeltaOp> = Vec::new();
    for (spec, rows) in resolved {
        for row in rows {
            let Some(record_id) = row_string(row, spec.pk) else {
                return Err(format!(
                    "Snapshot row in '{}' is missing primary key '{}'",
                    spec.domain, spec.pk
                ));
            };
            let operation = if is_tombstone(row) { "DELETE" } else { "UPSERT" };
            let hlc_timestamp = row_string(row, "hlc_timestamp").unwrap_or_else(|| fallback_hlc.clone());
            let device_id = row_string(row, "device_id")
                .unwrap_or_else(|| snapshot.source_device_id.clone());
            let payload_json = serde_json::to_string(&JsonValue::Object(row.clone()))
                .map_err(|error| format!("Failed to serialize snapshot row: {error}"))?;
            ops.push(SyncDeltaOp {
                op_id: format!(
                    "snapshot-{}-{}-{}",
                    snapshot.snapshot_id, spec.sql, record_id
                ),
                table_name: spec.sql.to_string(),
                record_id,
                operation: operation.to_string(),
                payload_json,
                hlc_timestamp,
                device_id,
                created_at: snapshot.created_at.clone(),
                base_hlc: None,
                batch_id: Some(snapshot.snapshot_id.clone()),
                supersedes_hlcs_json: None,
            });
        }
    }
    Ok(SyncDeltaPacket {
        format_version: 1,
        packet_id: format!("pkt-{}", snapshot.snapshot_id),
        source_device_id: snapshot.source_device_id.clone(),
        created_at: snapshot.created_at.clone(),
        from_hlc: snapshot.max_hlc.clone(),
        to_hlc: snapshot.max_hlc.clone(),
        ops,
    })
}

fn apply_merge_snapshot(
    transaction: &Connection,
    snapshot: &SyncSnapshotPacket,
    resolved: &[(&'static TableSpec, Vec<Map<String, JsonValue>>)],
) -> Result<ApplySnapshotReport, String> {
    let packet = build_snapshot_delta_packet(snapshot, resolved)?;
    let delta_report: ApplyDeltaReport = engine::apply_delta_in_tx(transaction, &packet)?;
    insert_included_markers(transaction, snapshot)?;
    upsert_metadata(transaction, "schema_seeded_v1", "true")?;
    let local_device = engine::local_device_id(transaction)?;
    let floor = advance_hlc_floor(transaction, snapshot, &local_device)?;
    let latest = match delta_report.latest_hlc {
        Some(current) if hlc::compare(&current, &floor) == std::cmp::Ordering::Greater => {
            Some(current)
        }
        _ => Some(floor),
    };
    Ok(ApplySnapshotReport {
        applied_count: delta_report.applied_count,
        skipped_count: delta_report.skipped_count,
        auto_merged_count: delta_report.auto_merged_count,
        conflicts_opened: delta_report.conflicts_opened,
        open_conflict_count: delta_report.open_conflict_count,
        latest_hlc: latest,
        mode: "MERGE".to_string(),
    })
}

pub fn apply_snapshot(
    connection: &Connection,
    snapshot: &SyncSnapshotPacket,
) -> Result<ApplySnapshotReport, String> {
    if snapshot.format_version != SNAPSHOT_FORMAT_VERSION {
        return Err(format!(
            "Unsupported snapshot format version {}",
            snapshot.format_version
        ));
    }
    let resolved = partition_tables(snapshot)?;
    let transaction = connection
        .unchecked_transaction()
        .map_err(|error| format!("Failed to begin apply-snapshot transaction: {error}"))?;
    transaction
        .execute_batch("PRAGMA defer_foreign_keys = ON;")
        .map_err(|error| format!("Failed to defer foreign keys: {error}"))?;
    let oplog_count: i64 = transaction
        .query_row("SELECT COUNT(*) FROM \"crdt_oplog\"", [], |row| row.get(0))
        .map_err(|error| format!("Failed to count crdt_oplog rows: {error}"))?;
    let open_conflicts: i64 = transaction
        .query_row(
            "SELECT COUNT(*) FROM \"sync_conflicts\" WHERE \"status\" = 'OPEN'",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("Failed to count open sync conflicts: {error}"))?;
    let fresh = oplog_count == 0 && open_conflicts == 0;
    let report = if fresh {
        apply_fresh_snapshot(&transaction, snapshot, &resolved)?
    } else {
        apply_merge_snapshot(&transaction, snapshot, &resolved)?
    };
    transaction
        .commit()
        .map_err(|error| format!("Failed to commit apply-snapshot transaction: {error}"))?;
    Ok(report)
}
