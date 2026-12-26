//! Hybrid conflict-resolution sync engine (Stage 3B-1).
//!
//! Pure local delta logic: export unsynced `crdt_oplog` rows as a versioned
//! packet, merge incoming packets with per-record and transaction-bundle
//! grouping, and resolve conflicts without ping-pong. Cloud transport and
//! encryption belong to later stages; this module never touches the network.

use std::cmp::Ordering;
use std::collections::BTreeMap;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value as JsonValue};

use crate::db::commands;
use crate::db::schema_allowlist::{
    find_table, is_allowed_column, is_device_local, TableSpec, TABLES,
};

use super::hlc;
use super::packet::{
    self, ApplyDeltaReport, SyncConflictChoice, SyncConflictRecord, SyncDeltaOp, SyncDeltaPacket,
};

const BUNDLE_TABLES: [&str; 3] = ["transactions", "journal_entries", "asset_trades"];

struct RemoteWrite {
    spec: &'static TableSpec,
    record_id: String,
    operation: String,
    payload: Map<String, JsonValue>,
    hlc: String,
    device_id: String,
    base_hlc: Option<String>,
    supersedes: Vec<String>,
}

enum WriteEvaluation {
    Apply { row: Map<String, JsonValue> },
    Skip,
    Conflict {
        local_row: Map<String, JsonValue>,
        remote_full: Map<String, JsonValue>,
    },
}

struct FreshRow {
    table_name: String,
    record_id: String,
    operation: String,
    payload_json: String,
    base_hlc: Option<String>,
}

struct ConflictInsert<'a> {
    entity_type: &'a str,
    table_name: &'a str,
    record_id: &'a str,
    local_hlc: &'a str,
    remote_hlc: &'a str,
    remote_device_id: &'a str,
    local_payload_json: &'a str,
    remote_payload_json: &'a str,
}

fn canonicalize_value(value: &JsonValue) -> JsonValue {
    match value {
        JsonValue::Object(map) => {
            let sorted: BTreeMap<&str, JsonValue> = map
                .iter()
                .map(|(key, inner)| (key.as_str(), canonicalize_value(inner)))
                .collect();
            let mut ordered = Map::new();
            for (key, inner) in sorted {
                ordered.insert(key.to_string(), inner);
            }
            JsonValue::Object(ordered)
        }
        JsonValue::Array(items) => {
            JsonValue::Array(items.iter().map(canonicalize_value).collect())
        }
        other => other.clone(),
    }
}

fn payload_fingerprint(map: &Map<String, JsonValue>) -> String {
    let mut filtered: BTreeMap<String, JsonValue> = BTreeMap::new();
    for (key, value) in map {
        if key == "hlc_timestamp" || key == "device_id" || value.is_null() {
            continue;
        }
        filtered.insert(key.clone(), canonicalize_value(value));
    }
    serde_json::to_string(&filtered).unwrap_or_default()
}

fn canonical_json_string(map: &Map<String, JsonValue>) -> String {
    serde_json::to_string(&canonicalize_value(&JsonValue::Object(map.clone())))
        .unwrap_or_else(|_| "{}".to_string())
}

fn parse_payload_json(payload: &str) -> Result<Map<String, JsonValue>, String> {
    let value: JsonValue =
        serde_json::from_str(payload).map_err(|error| format!("Invalid JSON payload: {error}"))?;
    match value {
        JsonValue::Object(map) => Ok(map),
        _ => Err("Sync payload must be a JSON object".to_string()),
    }
}

fn parse_supersedes(raw: Option<&str>) -> Result<Vec<String>, String> {
    let Some(text) = raw.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(Vec::new());
    };
    serde_json::from_str::<Vec<String>>(text)
        .map_err(|error| format!("Invalid supersedes_hlcs_json: {error}"))
}

fn normalize_operation(raw: &str) -> Result<String, String> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "UPSERT" => Ok("UPSERT".to_string()),
        "DELETE" => Ok("DELETE".to_string()),
        other => Err(format!("Unsupported sync operation '{other}'")),
    }
}

fn normalize_delete_payload(payload: &mut Map<String, JsonValue>, operation: &str, hlc: &str) {
    if operation == "DELETE" && !is_tombstone(payload) {
        payload.insert(
            "deleted_at".to_string(),
            JsonValue::String(hlc.to_string()),
        );
    }
}

fn is_tombstone(row: &Map<String, JsonValue>) -> bool {
    match row.get("deleted_at") {
        None | Some(JsonValue::Null) => false,
        Some(JsonValue::String(text)) => !text.is_empty(),
        Some(_) => true,
    }
}

fn sanitize_row(
    spec: &TableSpec,
    mut row: Map<String, JsonValue>,
) -> Map<String, JsonValue> {
    row.retain(|column, _| is_allowed_column(spec, column));
    row
}

fn set_row_meta(
    row: &mut Map<String, JsonValue>,
    spec: &TableSpec,
    record_id: &str,
    hlc_timestamp: &str,
    device_id: &str,
) {
    row.insert(
        spec.pk.to_string(),
        JsonValue::String(record_id.to_string()),
    );
    if is_allowed_column(spec, "hlc_timestamp") {
        row.insert(
            "hlc_timestamp".to_string(),
            JsonValue::String(hlc_timestamp.to_string()),
        );
    }
    if is_allowed_column(spec, "device_id") {
        row.insert(
            "device_id".to_string(),
            JsonValue::String(device_id.to_string()),
        );
    }
}

fn apply_write_meta(
    row: &mut Map<String, JsonValue>,
    spec: &TableSpec,
    record_id: &str,
    write: &RemoteWrite,
) {
    set_row_meta(row, spec, record_id, &write.hlc, &write.device_id);
}

fn row_string(map: &Map<String, JsonValue>, key: &str) -> Option<String> {
    map.get(key)
        .and_then(JsonValue::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

fn row_hlc(map: &Map<String, JsonValue>) -> Option<String> {
    row_string(map, "hlc_timestamp")
}

fn combine_max(current: Option<String>, candidate: &str) -> Option<String> {
    if candidate.trim().is_empty() {
        return current;
    }
    match current {
        Some(existing) if hlc::compare(&existing, candidate) != Ordering::Less => Some(existing),
        _ => Some(candidate.to_string()),
    }
}

pub(crate) fn local_device_id(connection: &Connection) -> Result<String, String> {
    let value: Option<Option<String>> = connection
        .query_row(
            "SELECT \"value\" FROM \"sync_metadata\" WHERE \"key\" = 'device_id' LIMIT 1",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("Failed to read local device id: {error}"))?;
    Ok(value
        .flatten()
        .filter(|text| !text.trim().is_empty())
        .unwrap_or_else(|| "local-device".to_string()))
}

/// Highest HLC visible in any CRDT table or the local oplog.
pub(crate) fn local_max_hlc(connection: &Connection) -> Result<Option<String>, String> {
    let mut highest: Option<String> = None;
    for spec in TABLES {
        if is_device_local(spec) || !is_allowed_column(spec, "hlc_timestamp") {
            continue;
        }
        let sql = format!(
            "SELECT \"hlc_timestamp\" FROM {} WHERE \"hlc_timestamp\" IS NOT NULL AND \"hlc_timestamp\" <> ''",
            commands::quote(spec.sql)
        );
        let mut statement = connection
            .prepare(&sql)
            .map_err(|error| format!("Failed to prepare HLC scan for {}: {error}", spec.domain))?;
        let mut rows = statement
            .query([])
            .map_err(|error| format!("Failed to scan HLC for {}: {error}", spec.domain))?;
        while let Some(db_row) = rows
            .next()
            .map_err(|error| format!("Failed to read HLC for {}: {error}", spec.domain))?
        {
            let value: Option<String> = db_row.get(0).ok();
            if let Some(text) = value {
                highest = combine_max(highest, &text);
            }
        }
    }
    let oplog_sql = "SELECT \"hlc_timestamp\" FROM \"crdt_oplog\" WHERE \"hlc_timestamp\" IS NOT NULL AND \"hlc_timestamp\" <> ''";
    let mut statement = connection
        .prepare(oplog_sql)
        .map_err(|error| format!("Failed to prepare oplog HLC scan: {error}"))?;
    let mut rows = statement
        .query([])
        .map_err(|error| format!("Failed to scan oplog HLC: {error}"))?;
    while let Some(db_row) = rows
        .next()
        .map_err(|error| format!("Failed to read oplog HLC: {error}"))?
    {
        let value: Option<String> = db_row.get(0).ok();
        if let Some(text) = value {
            highest = combine_max(highest, &text);
        }
    }
    let floor = connection
        .query_row(
            "SELECT \"value\" FROM \"sync_metadata\" WHERE \"key\" = 'hlc_floor' LIMIT 1",
            [],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(|error| format!("Failed to read HLC floor: {error}"))?;
    if let Some(Some(value)) = floor {
        if !value.trim().is_empty() {
            highest = combine_max(highest, &value);
        }
    }
    Ok(highest)
}

fn oplog_contains(connection: &Connection, op_id: &str) -> Result<bool, String> {
    let existing: Option<i64> = connection
        .query_row(
            "SELECT 1 FROM \"crdt_oplog\" WHERE \"op_id\" = ?1 LIMIT 1",
            [op_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| format!("Failed to query crdt_oplog: {error}"))?;
    Ok(existing.is_some())
}

fn load_pending_ops(connection: &Connection) -> Result<Vec<SyncDeltaOp>, String> {
    let mut statement = connection
        .prepare(
            "SELECT \"op_id\", \"table_name\", \"record_id\", \"operation\", \"payload_json\", \
                    \"hlc_timestamp\", \"device_id\", \"created_at\", \"base_hlc\", \"batch_id\", \
                    \"supersedes_hlcs_json\" \
             FROM \"crdt_oplog\" WHERE \"is_synced\" = 0 ORDER BY \"hlc_timestamp\", \"op_id\"",
        )
        .map_err(|error| format!("Failed to prepare pending oplog query: {error}"))?;
    let mut rows = statement
        .query([])
        .map_err(|error| format!("Failed to query pending oplog: {error}"))?;
    let mut ops = Vec::new();
    while let Some(row) = rows
        .next()
        .map_err(|error| format!("Failed to read pending oplog row: {error}"))?
    {
        let text = |index: usize| -> Result<String, String> {
            let value: Option<String> = row
                .get(index)
                .map_err(|error| format!("Failed to read oplog column {index}: {error}"))?;
            Ok(value.unwrap_or_default())
        };
        let optional = |index: usize| -> Result<Option<String>, String> {
            let value: Option<String> = row
                .get(index)
                .map_err(|error| format!("Failed to read oplog column {index}: {error}"))?;
            Ok(value.filter(|entry| !entry.is_empty()))
        };
        ops.push(SyncDeltaOp {
            op_id: text(0)?,
            table_name: text(1)?,
            record_id: text(2)?,
            operation: text(3)?,
            payload_json: text(4)?,
            hlc_timestamp: text(5)?,
            device_id: text(6)?,
            created_at: text(7)?,
            base_hlc: optional(8)?,
            batch_id: optional(9)?,
            supersedes_hlcs_json: optional(10)?,
        });
    }
    Ok(ops)
}

/// Export unsynced delta ops. Device-local tables are never exported.
pub fn export_delta(
    connection: &Connection,
    mark_synced: bool,
) -> Result<Option<SyncDeltaPacket>, String> {
    let transaction = connection
        .unchecked_transaction()
        .map_err(|error| format!("Failed to begin delta export transaction: {error}"))?;
    let source_device_id = local_device_id(&transaction)?;
    let mut ops = Vec::new();
    for op in load_pending_ops(&transaction)? {
        let Some(spec) = find_table(&op.table_name) else {
            continue;
        };
        if is_device_local(spec) {
            continue;
        }
        ops.push(op);
    }
    if ops.is_empty() {
        let _ = transaction.rollback();
        return Ok(None);
    }
    if mark_synced {
        let mut update = transaction
            .prepare("UPDATE \"crdt_oplog\" SET \"is_synced\" = 1 WHERE \"op_id\" = ?1 AND \"is_synced\" = 0")
            .map_err(|error| format!("Failed to prepare oplog sync update: {error}"))?;
        for op in &ops {
            update
                .execute([op.op_id.as_str()])
                .map_err(|error| format!("Failed to mark op '{}' synced: {error}", op.op_id))?;
        }
    }
    let packet = packet::packet_bounds(&ops, hlc::now_iso(), source_device_id);
    transaction
        .commit()
        .map_err(|error| format!("Failed to commit delta export transaction: {error}"))?;
    Ok(Some(packet))
}

/// Mark the supplied oplog rows as synced, returning the changed row count.
pub fn mark_delta_synced<I, S>(connection: &Connection, op_ids: I) -> Result<usize, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let transaction = connection
        .unchecked_transaction()
        .map_err(|error| format!("Failed to begin mark-synced transaction: {error}"))?;
    let mut updated = 0usize;
    {
        let mut statement = transaction
            .prepare("UPDATE \"crdt_oplog\" SET \"is_synced\" = 1 WHERE \"op_id\" = ?1 AND \"is_synced\" = 0")
            .map_err(|error| format!("Failed to prepare mark-synced update: {error}"))?;
        for op_id in op_ids {
            updated += statement
                .execute([op_id.as_ref()])
                .map_err(|error| format!("Failed to mark op '{}' synced: {error}", op_id.as_ref()))?;
        }
    }
    transaction
        .commit()
        .map_err(|error| format!("Failed to commit mark-synced transaction: {error}"))?;
    Ok(updated)
}

fn sanitize_bundle_table(sql: &str) -> bool {
    BUNDLE_TABLES.contains(&sql)
}

fn bundle_transaction_id(write: &RemoteWrite) -> String {
    if write.spec.sql == "transactions" {
        return write.record_id.clone();
    }
    row_string(&write.payload, "transaction_id").unwrap_or_else(|| write.record_id.clone())
}

fn build_full_remote_row(
    spec: &TableSpec,
    record_id: &str,
    local: Option<&Map<String, JsonValue>>,
    write: &RemoteWrite,
) -> Map<String, JsonValue> {
    let mut merged = local.cloned().unwrap_or_default();
    for (key, value) in &write.payload {
        merged.insert(key.clone(), value.clone());
    }
    let mut row = sanitize_row(spec, merged);
    apply_write_meta(&mut row, spec, record_id, write);
    if write.operation == "DELETE" {
        if !is_tombstone(&row) {
            row.insert(
                "deleted_at".to_string(),
                JsonValue::String(write.hlc.clone()),
            );
        }
    } else if !write.payload.contains_key("deleted_at") {
        row.insert("deleted_at".to_string(), JsonValue::Null);
    }
    row
}

/// Close open conflicts already settled by a remote resolution op. Resolution
/// writes carry the superseded HLCs; a peer that transiently opened the same
/// conflict while replaying stale deltas must not keep it in the inbox.
fn close_resolved_conflicts(connection: &Connection, write: &RemoteWrite) -> Result<(), String> {
    if write.supersedes.is_empty() {
        return Ok(());
    }
    let conflict_table = if write.spec.sql == "transactions" {
        Some("transactions")
    } else if sanitize_bundle_table(write.spec.sql) {
        None
    } else {
        Some(write.spec.sql)
    };
    let Some(table_name) = conflict_table else {
        return Ok(());
    };
    let resolved_at = hlc::now_iso();
    for superseded in &write.supersedes {
        connection
            .execute(
                "UPDATE \"sync_conflicts\" SET \"status\" = 'RESOLVED_REMOTE', \"resolved_at\" = ?1 \
                 WHERE \"status\" = 'OPEN' AND \"table_name\" = ?2 AND \"record_id\" = ?3 \
                   AND (\"local_hlc\" = ?4 OR \"remote_hlc\" = ?4)",
                params![resolved_at.as_str(), table_name, write.record_id.as_str(), superseded.as_str()],
            )
            .map_err(|error| format!("Failed to close resolved remote conflict: {error}"))?;
    }
    Ok(())
}

fn evaluate_write(
    connection: &Connection,
    write: &RemoteWrite,
) -> Result<WriteEvaluation, String> {
    let local = commands::select_row(connection, write.spec, &write.record_id)?;
    let remote_full =
        build_full_remote_row(write.spec, &write.record_id, local.as_ref(), write);
    let Some(local_row) = local else {
        return Ok(WriteEvaluation::Apply { row: remote_full });
    };

    let local_hlc = row_hlc(&local_row);
    if payload_fingerprint(&local_row) == payload_fingerprint(&remote_full) {
        if let Some(current) = local_hlc.as_deref() {
            if hlc::compare(&write.hlc, current) != Ordering::Greater {
                return Ok(WriteEvaluation::Skip);
            }
        }
        return Ok(WriteEvaluation::Apply { row: remote_full });
    }

    let base_matches = match (
        write.base_hlc.as_deref(),
        local_hlc.as_deref(),
    ) {
        (Some(base), Some(current)) => hlc::equal(base, current),
        _ => false,
    };
    let supersedes_local = local_hlc
        .as_deref()
        .map(|current| {
            write
                .supersedes
                .iter()
                .any(|candidate| hlc::equal(candidate, current))
        })
        .unwrap_or(false);
    if base_matches || supersedes_local {
        return Ok(WriteEvaluation::Apply { row: remote_full });
    }

    Ok(WriteEvaluation::Conflict {
        local_row,
        remote_full,
    })
}

fn find_existing_conflict(
    connection: &Connection,
    table_name: &str,
    record_id: &str,
    remote_hlc: &str,
    remote_device_id: &str,
) -> Result<Option<String>, String> {
    connection
        .query_row(
            "SELECT \"id\" FROM \"sync_conflicts\" \
             WHERE \"table_name\" = ?1 AND \"record_id\" = ?2 \
               AND \"remote_hlc\" = ?3 AND \"remote_device_id\" = ?4 \
             ORDER BY \"created_at\", \"id\" LIMIT 1",
            params![table_name, record_id, remote_hlc, remote_device_id],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| format!("Failed to query existing sync conflict: {error}"))
}

fn insert_conflict(connection: &Connection, conflict: &ConflictInsert<'_>) -> Result<(), String> {
    let spec = find_table("syncConflicts")
        .ok_or_else(|| "sync_conflicts table is missing from schema allowlist".to_string())?;
    let id = format!("conflict-{}", packet::new_batch_id());
    let created_at = hlc::now_iso();
    let mut row = Map::new();
    row.insert("id".to_string(), JsonValue::String(id));
    row.insert(
        "entity_type".to_string(),
        JsonValue::String(conflict.entity_type.to_string()),
    );
    row.insert(
        "table_name".to_string(),
        JsonValue::String(conflict.table_name.to_string()),
    );
    row.insert(
        "record_id".to_string(),
        JsonValue::String(conflict.record_id.to_string()),
    );
    row.insert(
        "local_hlc".to_string(),
        JsonValue::String(conflict.local_hlc.to_string()),
    );
    row.insert(
        "remote_hlc".to_string(),
        JsonValue::String(conflict.remote_hlc.to_string()),
    );
    row.insert(
        "remote_device_id".to_string(),
        JsonValue::String(conflict.remote_device_id.to_string()),
    );
    row.insert(
        "local_payload_json".to_string(),
        JsonValue::String(conflict.local_payload_json.to_string()),
    );
    row.insert(
        "remote_payload_json".to_string(),
        JsonValue::String(conflict.remote_payload_json.to_string()),
    );
    row.insert("status".to_string(), JsonValue::String("OPEN".to_string()));
    row.insert("created_at".to_string(), JsonValue::String(created_at));
    row.insert("resolved_at".to_string(), JsonValue::Null);
    commands::upsert_row(connection, spec, &row)
}

fn sort_rows_by_pk(rows: &mut [Map<String, JsonValue>], pk: &str) {
    rows.sort_by(|left, right| {
        row_string(left, pk)
            .unwrap_or_default()
            .cmp(&row_string(right, pk).unwrap_or_default())
    });
}

fn bundle_value(
    transaction: Option<Map<String, JsonValue>>,
    entries: Vec<Map<String, JsonValue>>,
    trades: Vec<Map<String, JsonValue>>,
) -> (JsonValue, Option<String>) {
    let mut max_hlc: Option<String> = None;
    if let Some(row) = transaction.as_ref() {
        if let Some(value) = row_hlc(row) {
            max_hlc = combine_max(max_hlc, &value);
        }
    }
    for row in entries.iter().chain(trades.iter()) {
        if let Some(value) = row_hlc(row) {
            max_hlc = combine_max(max_hlc, &value);
        }
    }
    let mut object = Map::new();
    object.insert(
        "transaction".to_string(),
        transaction
            .map(JsonValue::Object)
            .unwrap_or(JsonValue::Null),
    );
    object.insert(
        "journalEntries".to_string(),
        JsonValue::Array(entries.into_iter().map(JsonValue::Object).collect()),
    );
    object.insert(
        "assetTrades".to_string(),
        JsonValue::Array(trades.into_iter().map(JsonValue::Object).collect()),
    );
    (JsonValue::Object(object), max_hlc)
}

fn load_local_bundle(
    connection: &Connection,
    transaction_id: &str,
) -> Result<(JsonValue, Option<String>), String> {
    let tx_spec = find_table("transactions")
        .ok_or_else(|| "transactions table missing from allowlist".to_string())?;
    let je_spec = find_table("journal_entries")
        .ok_or_else(|| "journal_entries table missing from allowlist".to_string())?;
    let at_spec = find_table("asset_trades")
        .ok_or_else(|| "asset_trades table missing from allowlist".to_string())?;
    let transaction = commands::select_row(connection, tx_spec, transaction_id)?;
    let mut entries =
        commands::select_rows_where_eq(connection, je_spec, "transaction_id", transaction_id)?;
    let mut trades =
        commands::select_rows_where_eq(connection, at_spec, "transaction_id", transaction_id)?;
    sort_rows_by_pk(&mut entries, "id");
    sort_rows_by_pk(&mut trades, "id");
    Ok(bundle_value(transaction, entries, trades))
}

fn build_remote_bundle(
    connection: &Connection,
    writes: &[RemoteWrite],
) -> Result<JsonValue, String> {
    let mut transaction: Option<Map<String, JsonValue>> = None;
    let mut entries = Vec::new();
    let mut trades = Vec::new();
    for write in writes {
        let local = commands::select_row(connection, write.spec, &write.record_id)?;
        let remote = build_full_remote_row(
            write.spec,
            &write.record_id,
            local.as_ref(),
            write,
        );
        match write.spec.sql {
            "transactions" => transaction = Some(remote),
            "journal_entries" => entries.push(remote),
            "asset_trades" => trades.push(remote),
            _ => {}
        }
    }
    sort_rows_by_pk(&mut entries, "id");
    sort_rows_by_pk(&mut trades, "id");
    Ok(bundle_value(transaction, entries, trades).0)
}

/// Merge an incoming delta packet atomically, grouping transaction bundles.
pub fn apply_delta(
    connection: &Connection,
    packet: &SyncDeltaPacket,
) -> Result<ApplyDeltaReport, String> {
    let transaction = connection
        .unchecked_transaction()
        .map_err(|error| format!("Failed to begin apply-delta transaction: {error}"))?;
    let report = apply_delta_in_tx(&transaction, packet)?;
    transaction
        .commit()
        .map_err(|error| format!("Failed to commit apply-delta transaction: {error}"))?;
    Ok(report)
}

/// Apply delta rows inside an existing transaction (shared with snapshot merge).
pub(crate) fn apply_delta_in_tx(
    connection: &Connection,
    packet: &SyncDeltaPacket,
) -> Result<ApplyDeltaReport, String> {
    let transaction = connection;
    transaction
        .execute_batch("PRAGMA defer_foreign_keys = ON;")
        .map_err(|error| format!("Failed to defer foreign keys: {error}"))?;
    let local_device = local_device_id(transaction)?;

    let mut skipped_count = 0usize;
    let mut applied_count = 0usize;
    let mut auto_merged_count = 0usize;
    let mut conflicts_opened = 0usize;
    let mut latest_hlc: Option<String> = None;

    let mut grouped: BTreeMap<(String, String), Vec<(SyncDeltaOp, &'static TableSpec, Map<String, JsonValue>)>> =
        BTreeMap::new();
    for op in &packet.ops {
        let Some(spec) = find_table(&op.table_name) else {
            skipped_count += 1;
            continue;
        };
        if is_device_local(spec) {
            skipped_count += 1;
            continue;
        }
        latest_hlc = combine_max(latest_hlc, &op.hlc_timestamp);
        if op.device_id == local_device || oplog_contains(&transaction, &op.op_id)? {
            skipped_count += 1;
            continue;
        }
        let operation = normalize_operation(&op.operation)?;
        let mut payload = parse_payload_json(&op.payload_json)
            .map_err(|error| format!("Invalid payload for op '{}': {error}", op.op_id))?;
        normalize_delete_payload(&mut payload, &operation, &op.hlc_timestamp);
        set_row_meta(
            &mut payload,
            spec,
            &op.record_id,
            &op.hlc_timestamp,
            &op.device_id,
        );
        let mut normalized_op = op.clone();
        normalized_op.operation = operation;
        grouped
            .entry((spec.sql.to_string(), op.record_id.clone()))
            .or_default()
            .push((normalized_op, spec, payload));
    }

    let mut writes: Vec<RemoteWrite> = Vec::new();
    for (_key, mut entries) in grouped {
        entries.sort_by(|left, right| {
            hlc::compare(&left.0.hlc_timestamp, &right.0.hlc_timestamp)
        });
        let Some((last_op, last_spec, last_payload)) = entries.last() else {
            continue;
        };
        let mut supersedes: Vec<String> = Vec::new();
        for (op, _, _) in &entries {
            for candidate in parse_supersedes(op.supersedes_hlcs_json.as_deref())? {
                if !supersedes
                    .iter()
                    .any(|existing| hlc::equal(existing, &candidate))
                {
                    supersedes.push(candidate);
                }
            }
        }
        let base_hlc = entries
            .first()
            .and_then(|(op, _, _)| op.base_hlc.clone())
            .filter(|value| !value.trim().is_empty());
        let mut payload = last_payload.clone();
        let operation = if last_op.operation == "DELETE" || is_tombstone(&payload) {
            "DELETE"
        } else {
            "UPSERT"
        };
        normalize_delete_payload(&mut payload, operation, &last_op.hlc_timestamp);
        set_row_meta(
            &mut payload,
            last_spec,
            &last_op.record_id,
            &last_op.hlc_timestamp,
            &last_op.device_id,
        );
        writes.push(RemoteWrite {
            spec: last_spec,
            record_id: last_op.record_id.clone(),
            operation: operation.to_string(),
            payload,
            hlc: last_op.hlc_timestamp.clone(),
            device_id: last_op.device_id.clone(),
            base_hlc,
            supersedes,
        });
    }

    let mut record_writes: Vec<RemoteWrite> = Vec::new();
    let mut bundle_writes: BTreeMap<String, Vec<RemoteWrite>> = BTreeMap::new();
    for write in writes {
        if sanitize_bundle_table(write.spec.sql) {
            let tx_id = bundle_transaction_id(&write);
            bundle_writes.entry(tx_id).or_default().push(write);
        } else {
            record_writes.push(write);
        }
    }

    for write in &record_writes {
        match evaluate_write(&transaction, write)? {
            WriteEvaluation::Apply { row } => {
                commands::upsert_row(&transaction, write.spec, &row)?;
                close_resolved_conflicts(&transaction, write)?;
                applied_count += 1;
                auto_merged_count += 1;
            }
            WriteEvaluation::Skip => {
                skipped_count += 1;
            }
            WriteEvaluation::Conflict {
                local_row,
                remote_full,
            } => {
                if find_existing_conflict(
                    &transaction,
                    write.spec.sql,
                    &write.record_id,
                    &write.hlc,
                    &write.device_id,
                )?
                .is_some()
                {
                    skipped_count += 1;
                } else {
                    let local_payload = canonical_json_string(&local_row);
                    let remote_payload = canonical_json_string(&remote_full);
                    let local_hlc = row_hlc(&local_row).unwrap_or_default();
                    insert_conflict(
                        &transaction,
                        &ConflictInsert {
                            entity_type: "RECORD",
                            table_name: write.spec.sql,
                            record_id: &write.record_id,
                            local_hlc: &local_hlc,
                            remote_hlc: &write.hlc,
                            remote_device_id: &write.device_id,
                            local_payload_json: &local_payload,
                            remote_payload_json: &remote_payload,
                        },
                    )?;
                    conflicts_opened += 1;
                }
            }
        }
    }

    for (transaction_id, bundle) in &bundle_writes {
        let mut has_conflict = false;
        let mut evaluations = Vec::with_capacity(bundle.len());
        for write in bundle {
            let evaluation = evaluate_write(&transaction, write)?;
            if matches!(evaluation, WriteEvaluation::Conflict { .. }) {
                has_conflict = true;
            }
            evaluations.push(evaluation);
        }
        if has_conflict {
            let max_write = bundle
                .iter()
                .max_by(|left, right| hlc::compare(&left.hlc, &right.hlc))
                .ok_or_else(|| "Empty transaction bundle".to_string())?;
            let remote_hlc = max_write.hlc.clone();
            let remote_device_id = max_write.device_id.clone();
            if find_existing_conflict(
                &transaction,
                "transactions",
                transaction_id,
                &remote_hlc,
                &remote_device_id,
            )?
            .is_some()
            {
                skipped_count += bundle.len();
                continue;
            }
            let (local_bundle, local_hlc) = load_local_bundle(&transaction, transaction_id)?;
            let remote_bundle = build_remote_bundle(&transaction, bundle)?;
            let local_payload = canonical_json_string(
                local_bundle
                    .as_object()
                    .ok_or_else(|| "Local bundle is not an object".to_string())?,
            );
            let remote_payload = canonical_json_string(
                remote_bundle
                    .as_object()
                    .ok_or_else(|| "Remote bundle is not an object".to_string())?,
            );
            let local_hlc = local_hlc.unwrap_or_default();
            insert_conflict(
                &transaction,
                &ConflictInsert {
                    entity_type: "TRANSACTION_BUNDLE",
                    table_name: "transactions",
                    record_id: transaction_id,
                    local_hlc: &local_hlc,
                    remote_hlc: &remote_hlc,
                    remote_device_id: &remote_device_id,
                    local_payload_json: &local_payload,
                    remote_payload_json: &remote_payload,
                },
            )?;
            conflicts_opened += 1;
            continue;
        }
        for (write, evaluation) in bundle.iter().zip(evaluations.into_iter()) {
            match evaluation {
                WriteEvaluation::Apply { row } => {
                    commands::upsert_row(&transaction, write.spec, &row)?;
                    close_resolved_conflicts(&transaction, write)?;
                    applied_count += 1;
                    auto_merged_count += 1;
                }
                WriteEvaluation::Skip => {
                    skipped_count += 1;
                }
                WriteEvaluation::Conflict { .. } => {
                    unreachable!("Conflict handled by bundle branch");
                }
            }
        }
    }

    let open_conflict_count: i64 = transaction
        .query_row(
            "SELECT COUNT(*) FROM \"sync_conflicts\" WHERE \"status\" = 'OPEN'",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("Failed to count open sync conflicts: {error}"))?;
    let local_highest = local_max_hlc(&transaction)?;
    let latest = match latest_hlc {
        Some(value) => combine_max(local_highest, &value),
        None => local_highest,
    };
    Ok(ApplyDeltaReport {
        applied_count,
        skipped_count,
        auto_merged_count,
        conflicts_opened,
        open_conflict_count: open_conflict_count.max(0) as usize,
        latest_hlc: latest,
    })
}

fn conflict_from_row(row: &Map<String, JsonValue>) -> SyncConflictRecord {
    let text = |key: &str| -> String { row_string(row, key).unwrap_or_default() };
    let optional = |key: &str| -> Option<String> { row_string(row, key) };
    SyncConflictRecord {
        id: text("id"),
        entity_type: text("entity_type"),
        table_name: text("table_name"),
        record_id: text("record_id"),
        local_hlc: text("local_hlc"),
        remote_hlc: text("remote_hlc"),
        remote_device_id: text("remote_device_id"),
        local_payload_json: text("local_payload_json"),
        remote_payload_json: text("remote_payload_json"),
        status: text("status"),
        created_at: text("created_at"),
        resolved_at: optional("resolved_at"),
    }
}

/// List sync conflicts, optionally filtered by status.
pub fn list_conflicts(
    connection: &Connection,
    status_filter: Option<&str>,
) -> Result<Vec<SyncConflictRecord>, String> {
    let spec = find_table("syncConflicts")
        .ok_or_else(|| "sync_conflicts table is missing from schema allowlist".to_string())?;
    let filter = status_filter
        .map(str::trim)
        .filter(|value| !value.is_empty() && !value.eq_ignore_ascii_case("ALL"));
    let rows = match filter {
        Some(status) => commands::select_rows_where_eq(connection, spec, "status", status)?,
        None => commands::select_all_rows(connection, spec)?,
    };
    let mut conflicts: Vec<SyncConflictRecord> =
        rows.iter().map(conflict_from_row).collect();
    conflicts.sort_by(|left, right| {
        left.created_at
            .cmp(&right.created_at)
            .then_with(|| left.id.cmp(&right.id))
    });
    Ok(conflicts)
}

fn fresh_to_oplog(
    connection: &Connection,
    fresh: &FreshRow,
    fresh_hlc: &str,
    device_id: &str,
    batch_id: &str,
    supersedes_json: &str,
    resolved_at: &str,
    index: usize,
) -> Result<(), String> {
    let spec = find_table("crdtOplog")
        .ok_or_else(|| "crdt_oplog table is missing from schema allowlist".to_string())?;
    let mut row = Map::new();
    row.insert(
        "op_id".to_string(),
        JsonValue::String(format!("op-{fresh_hlc}-{index}")),
    );
    row.insert(
        "table_name".to_string(),
        JsonValue::String(fresh.table_name.clone()),
    );
    row.insert(
        "record_id".to_string(),
        JsonValue::String(fresh.record_id.clone()),
    );
    row.insert(
        "operation".to_string(),
        JsonValue::String(fresh.operation.clone()),
    );
    row.insert(
        "payload_json".to_string(),
        JsonValue::String(fresh.payload_json.clone()),
    );
    row.insert(
        "hlc_timestamp".to_string(),
        JsonValue::String(fresh_hlc.to_string()),
    );
    row.insert(
        "device_id".to_string(),
        JsonValue::String(device_id.to_string()),
    );
    row.insert("is_synced".to_string(), json!(0));
    row.insert(
        "created_at".to_string(),
        JsonValue::String(resolved_at.to_string()),
    );
    row.insert(
        "base_hlc".to_string(),
        fresh
            .base_hlc
            .clone()
            .map(JsonValue::String)
            .unwrap_or(JsonValue::Null),
    );
    row.insert(
        "batch_id".to_string(),
        JsonValue::String(batch_id.to_string()),
    );
    row.insert(
        "supersedes_hlcs_json".to_string(),
        JsonValue::String(supersedes_json.to_string()),
    );
    commands::upsert_row(connection, spec, &row)
}

fn apply_winner_record(
    connection: &Connection,
    spec: &TableSpec,
    record_id: &str,
    winner_payload: &Map<String, JsonValue>,
    fresh_hlc: &str,
    device_id: &str,
) -> Result<FreshRow, String> {
    let existing = commands::select_row(connection, spec, record_id)?;
    let base_hlc = existing.as_ref().and_then(row_hlc);
    let mut merged = existing.clone().unwrap_or_default();
    for (key, value) in winner_payload {
        merged.insert(key.clone(), value.clone());
    }
    let mut row = sanitize_row(spec, merged);
    set_row_meta(&mut row, spec, record_id, fresh_hlc, device_id);
    commands::upsert_row(connection, spec, &row)?;
    let stored = commands::select_row(connection, spec, record_id)?
        .ok_or_else(|| format!("Resolved row '{}' was not persisted", record_id))?;
    let operation = if is_tombstone(&stored) {
        "DELETE"
    } else {
        "UPSERT"
    };
    Ok(FreshRow {
        table_name: spec.sql.to_string(),
        record_id: record_id.to_string(),
        operation: operation.to_string(),
        payload_json: canonical_json_string(&stored),
        base_hlc,
    })
}

fn bundle_row_specs<'a>(
    bundle: &Map<String, JsonValue>,
    transaction_id: &str,
) -> Result<Vec<(&'static TableSpec, String, Map<String, JsonValue>)>, String> {
    let tx_spec = find_table("transactions")
        .ok_or_else(|| "transactions table missing from allowlist".to_string())?;
    let je_spec = find_table("journal_entries")
        .ok_or_else(|| "journal_entries table missing from allowlist".to_string())?;
    let at_spec = find_table("asset_trades")
        .ok_or_else(|| "asset_trades table missing from allowlist".to_string())?;
    let mut output = Vec::new();
    match bundle.get("transaction") {
        Some(JsonValue::Object(row)) => {
            let record_id = row_string(row, "id").unwrap_or_else(|| transaction_id.to_string());
            output.push((tx_spec, record_id, row.clone()));
        }
        Some(JsonValue::Null) | None => {}
        Some(_) => return Err("Bundle transaction must be an object or null".to_string()),
    }
    for (key, spec) in [
        ("journalEntries", je_spec),
        ("assetTrades", at_spec),
    ] {
        match bundle.get(key) {
            Some(JsonValue::Array(rows)) => {
                for value in rows {
                    let JsonValue::Object(row) = value else {
                        return Err(format!("Bundle {key} rows must be objects"));
                    };
                    let record_id = row_string(row, "id")
                        .ok_or_else(|| format!("Bundle {key} row is missing id"))?;
                    output.push((spec, record_id, row.clone()));
                }
            }
            Some(JsonValue::Null) | None => {}
            Some(_) => return Err(format!("Bundle {key} must be an array")),
        }
    }
    Ok(output)
}

/// Resolve one open conflict atomically, applying the chosen winner and
/// emitting fresh unsynced oplog rows that supersede both sides.
pub fn resolve_conflict(
    connection: &Connection,
    conflict_id: &str,
    choice: SyncConflictChoice,
) -> Result<SyncConflictRecord, String> {
    let transaction = connection
        .unchecked_transaction()
        .map_err(|error| format!("Failed to begin resolve-conflict transaction: {error}"))?;
    transaction
        .execute_batch("PRAGMA defer_foreign_keys = ON;")
        .map_err(|error| format!("Failed to defer foreign keys: {error}"))?;
    let conflict_spec = find_table("syncConflicts")
        .ok_or_else(|| "sync_conflicts table is missing from schema allowlist".to_string())?;
    let Some(conflict_row) = commands::select_row(&transaction, conflict_spec, conflict_id)? else {
        return Err(format!("Sync conflict '{conflict_id}' was not found"));
    };
    let record = conflict_from_row(&conflict_row);
    if record.status != "OPEN" {
        return Err(format!(
            "Sync conflict '{}' is already {}",
            record.id, record.status
        ));
    }

    let local_device = local_device_id(&transaction)?;
    let mut bound: Option<String> = None;
    if !record.local_hlc.trim().is_empty() {
        bound = combine_max(bound, &record.local_hlc);
    }
    bound = combine_max(bound, &record.remote_hlc);
    let current_max = local_max_hlc(&transaction)?;
    let fresh_hlc = hlc::receive(
        current_max.as_deref(),
        bound.as_deref().unwrap_or(""),
        hlc::now_ms(),
        &local_device,
    );
    let batch_id = packet::new_batch_id();
    let resolved_at = hlc::now_iso();
    let supersedes_json = serde_json::to_string(&vec![
        record.local_hlc.clone(),
        record.remote_hlc.clone(),
    ])
    .map_err(|error| format!("Failed to serialize supersedes_hlcs_json: {error}"))?;

    let local_payload = parse_payload_json(&record.local_payload_json)
        .map_err(|error| format!("Invalid local conflict payload: {error}"))?;
    let remote_payload = parse_payload_json(&record.remote_payload_json)
        .map_err(|error| format!("Invalid remote conflict payload: {error}"))?;
    let keep_remote = matches!(choice, SyncConflictChoice::KeepRemote);
    let winner_payload = if keep_remote {
        &remote_payload
    } else {
        &local_payload
    };

    let mut fresh_rows: Vec<FreshRow> = Vec::new();
    match record.entity_type.as_str() {
        "RECORD" => {
            let spec = find_table(&record.table_name).ok_or_else(|| {
                format!(
                    "Conflict table '{}' is not in the schema allowlist",
                    record.table_name
                )
            })?;
            if is_device_local(spec) {
                return Err(format!(
                    "Conflict targets device-local table '{}'",
                    spec.domain
                ));
            }
            fresh_rows.push(apply_winner_record(
                &transaction,
                spec,
                &record.record_id,
                winner_payload,
                &fresh_hlc,
                &local_device,
            )?);
        }
        "TRANSACTION_BUNDLE" => {
            let rows = bundle_row_specs(winner_payload, &record.record_id)?;
            if rows.is_empty() {
                return Err("Transaction bundle winner has no rows".to_string());
            }
            for (spec, record_id, row) in rows {
                fresh_rows.push(apply_winner_record(
                    &transaction,
                    spec,
                    &record_id,
                    &row,
                    &fresh_hlc,
                    &local_device,
                )?);
            }
        }
        other => return Err(format!("Unsupported conflict entity type '{other}'")),
    }

    for (index, fresh) in fresh_rows.iter().enumerate() {
        fresh_to_oplog(
            &transaction,
            fresh,
            &fresh_hlc,
            &local_device,
            &batch_id,
            &supersedes_json,
            &resolved_at,
            index,
        )?;
    }

    let new_status = if keep_remote {
        "RESOLVED_REMOTE"
    } else {
        "RESOLVED_LOCAL"
    };
    transaction
        .execute(
            "UPDATE \"sync_conflicts\" SET \"status\" = ?1, \"resolved_at\" = ?2 WHERE \"id\" = ?3",
            params![new_status, resolved_at.as_str(), conflict_id],
        )
        .map_err(|error| format!("Failed to update sync conflict '{}': {error}", conflict_id))?;
    transaction
        .commit()
        .map_err(|error| format!("Failed to commit resolve-conflict transaction: {error}"))?;

    let mut resolved = record;
    resolved.status = new_status.to_string();
    resolved.resolved_at = Some(resolved_at);
    Ok(resolved)
}
