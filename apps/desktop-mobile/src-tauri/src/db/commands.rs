//! Tauri commands and shared SQLite batch engine.
//!
//! Identifiers come exclusively from `schema_allowlist`; the frontend only
//! supplies table keys, allowed column maps and parameter values. All writes
//! execute inside one SQLite transaction and roll back on any error.

use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{params_from_iter, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value as JsonValue};
use tauri::State;

use super::migrations;
use super::schema_allowlist::{find_table, is_allowed_column, TableSpec, TABLES};
use super::DbState;
use crate::sync::engine;
use crate::sync::packet::{
    ApplyDeltaReport, SyncConflictChoice, SyncConflictRecord, SyncDeltaPacket,
};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbMutation {
    pub table: String,
    pub record_id: String,
    pub operation: String,
    pub row: Option<Map<String, JsonValue>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotPayload {
    pub tables: Map<String, JsonValue>,
    pub schema_version: u32,
}

pub(crate) fn quote(identifier: &str) -> String {
    format!("\"{}\"", identifier.replace('"', "\"\""))
}

fn json_to_sql(value: &JsonValue) -> Result<SqlValue, String> {
    Ok(match value {
        JsonValue::Null => SqlValue::Null,
        JsonValue::Bool(flag) => SqlValue::Integer(if *flag { 1 } else { 0 }),
        JsonValue::Number(number) => {
            if let Some(integer) = number.as_i64() {
                SqlValue::Integer(integer)
            } else if let Some(unsigned) = number.as_u64() {
                let integer = i64::try_from(unsigned)
                    .map_err(|_| "Integer value out of SQLite range".to_string())?;
                SqlValue::Integer(integer)
            } else if let Some(real) = number.as_f64() {
                SqlValue::Real(real)
            } else {
                return Err("Unsupported numeric value".to_string());
            }
        }
        JsonValue::String(text) => SqlValue::Text(text.clone()),
        JsonValue::Array(_) | JsonValue::Object(_) => {
            return Err("Column values must be scalar JSON values".to_string());
        }
    })
}

fn sql_to_json(value: ValueRef<'_>) -> Result<JsonValue, String> {
    Ok(match value {
        ValueRef::Null => JsonValue::Null,
        ValueRef::Integer(integer) => JsonValue::Number(integer.into()),
        ValueRef::Real(real) => serde_json::Number::from_f64(real)
            .map(JsonValue::Number)
            .unwrap_or(JsonValue::Null),
        ValueRef::Text(bytes) => JsonValue::String(
            std::str::from_utf8(bytes)
                .map_err(|_| "SQLite text column is not valid UTF-8".to_string())?
                .to_string(),
        ),
        ValueRef::Blob(_) => return Err("SQLite blob columns are not supported".to_string()),
    })
}

pub(crate) fn load_snapshot(connection: &Connection) -> Result<SnapshotPayload, String> {
    let mut tables = Map::new();
    for spec in TABLES {
        let columns = spec
            .columns
            .iter()
            .map(|column| quote(column))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "SELECT {columns} FROM {} ORDER BY {}",
            quote(spec.sql),
            quote(spec.pk)
        );
        let mut statement = connection
            .prepare(&sql)
            .map_err(|error| format!("Failed to prepare snapshot query for {}: {error}", spec.domain))?;
        let column_count = spec.columns.len();
        let mut rows = statement
            .query([])
            .map_err(|error| format!("Failed to query {}: {error}", spec.domain))?;
        let mut table_rows = Vec::new();
        while let Some(db_row) = rows
            .next()
            .map_err(|error| format!("Failed to read {}: {error}", spec.domain))?
        {
            let mut object = Map::new();
            for index in 0..column_count {
                let value = db_row
                    .get_ref(index)
                    .map_err(|error| format!("Failed to read {} column {index}: {error}", spec.domain))?;
                object.insert(spec.columns[index].to_string(), sql_to_json(value)?);
            }
            table_rows.push(JsonValue::Object(object));
        }
        tables.insert(spec.domain.to_string(), JsonValue::Array(table_rows));
    }
    Ok(SnapshotPayload {
        tables,
        schema_version: migrations::schema_version(connection)?,
    })
}

pub(crate) fn validate_row(spec: &TableSpec, row: &Map<String, JsonValue>) -> Result<(), String> {
    for column in row.keys() {
        if !is_allowed_column(spec, column) {
            return Err(format!(
                "Column '{}' is not allowed for table '{}'",
                column, spec.domain
            ));
        }
    }
    match row.get(spec.pk) {
        None | Some(JsonValue::Null) => Err(format!(
            "Missing primary key '{}' for table '{}'",
            spec.pk, spec.domain
        )),
        Some(_) => Ok(()),
    }
}

pub(crate) fn upsert_row(
    connection: &Connection,
    spec: &TableSpec,
    row: &Map<String, JsonValue>,
) -> Result<(), String> {
    validate_row(spec, row)?;
    let columns = spec
        .columns
        .iter()
        .filter(|column| row.contains_key(**column))
        .copied()
        .collect::<Vec<_>>();
    if columns.is_empty() {
        return Err(format!("No columns supplied for table '{}'", spec.domain));
    }
    let placeholders = vec!["?"; columns.len()].join(", ");
    let column_list = columns
        .iter()
        .map(|column| quote(column))
        .collect::<Vec<_>>()
        .join(", ");
    let updates = columns
        .iter()
        .filter(|column| **column != spec.pk)
        .map(|column| format!("{0} = excluded.{0}", quote(column)))
        .collect::<Vec<_>>();
    let conflict = if updates.is_empty() {
        "DO NOTHING".to_string()
    } else {
        format!("DO UPDATE SET {}", updates.join(", "))
    };
    let sql = format!(
        "INSERT INTO {} ({column_list}) VALUES ({placeholders}) ON CONFLICT({}) {conflict}",
        quote(spec.sql),
        quote(spec.pk)
    );
    let values = columns
        .iter()
        .map(|column| json_to_sql(row.get(*column).unwrap_or(&JsonValue::Null)))
        .collect::<Result<Vec<_>, _>>()?;
    connection
        .execute(&sql, params_from_iter(values.iter()))
        .map_err(|error| format!("Failed to upsert {} ({}): {error}", spec.domain, spec.pk))?;
    Ok(())
}

/// Read one row mapped to canonical DDL column names (Null for SQL NULLs).
pub(crate) fn select_row(
    connection: &Connection,
    spec: &TableSpec,
    record_id: &str,
) -> Result<Option<Map<String, JsonValue>>, String> {
    let columns = spec
        .columns
        .iter()
        .map(|column| quote(column))
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "SELECT {columns} FROM {} WHERE {} = ?1 LIMIT 1",
        quote(spec.sql),
        quote(spec.pk)
    );
    let mut statement = connection
        .prepare(&sql)
        .map_err(|error| format!("Failed to prepare row query for {}: {error}", spec.domain))?;
    let mut rows = statement
        .query([record_id])
        .map_err(|error| format!("Failed to query {} row {record_id}: {error}", spec.domain))?;
    let Some(db_row) = rows
        .next()
        .map_err(|error| format!("Failed to read {} row {record_id}: {error}", spec.domain))?
    else {
        return Ok(None);
    };
    let mut object = Map::new();
    for (index, column) in spec.columns.iter().enumerate() {
        let value = db_row
            .get_ref(index)
            .map_err(|error| format!("Failed to read {} column {column}: {error}", spec.domain))?;
        object.insert((*column).to_string(), sql_to_json(value)?);
    }
    Ok(Some(object))
}

/// Read every row where `column = value`, ordered by primary key.
pub(crate) fn select_rows_where_eq(
    connection: &Connection,
    spec: &TableSpec,
    column: &str,
    value: &str,
) -> Result<Vec<Map<String, JsonValue>>, String> {
    if !is_allowed_column(spec, column) {
        return Err(format!(
            "Column '{column}' is not allowed for table '{}'",
            spec.domain
        ));
    }
    let columns = spec
        .columns
        .iter()
        .map(|column| quote(column))
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "SELECT {columns} FROM {} WHERE {} = ?1 ORDER BY {}",
        quote(spec.sql),
        quote(column),
        quote(spec.pk)
    );
    let mut statement = connection
        .prepare(&sql)
        .map_err(|error| format!("Failed to prepare rows query for {}: {error}", spec.domain))?;
    let mut rows = statement
        .query([value])
        .map_err(|error| format!("Failed to query {} rows: {error}", spec.domain))?;
    let mut output = Vec::new();
    while let Some(db_row) = rows
        .next()
        .map_err(|error| format!("Failed to read {} rows: {error}", spec.domain))?
    {
        let mut object = Map::new();
        for (index, column_name) in spec.columns.iter().enumerate() {
            let cell = db_row
                .get_ref(index)
                .map_err(|error| format!("Failed to read {} column {column_name}: {error}", spec.domain))?;
            object.insert((*column_name).to_string(), sql_to_json(cell)?);
        }
        output.push(object);
    }
    Ok(output)
}

/// Read every row in the table, ordered by primary key.
pub(crate) fn select_all_rows(
    connection: &Connection,
    spec: &TableSpec,
) -> Result<Vec<Map<String, JsonValue>>, String> {
    let columns = spec
        .columns
        .iter()
        .map(|column| quote(column))
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "SELECT {columns} FROM {} ORDER BY {}",
        quote(spec.sql),
        quote(spec.pk)
    );
    let mut statement = connection
        .prepare(&sql)
        .map_err(|error| format!("Failed to prepare rows query for {}: {error}", spec.domain))?;
    let mut rows = statement
        .query([])
        .map_err(|error| format!("Failed to query {} rows: {error}", spec.domain))?;
    let mut output = Vec::new();
    while let Some(db_row) = rows
        .next()
        .map_err(|error| format!("Failed to read {} rows: {error}", spec.domain))?
    {
        let mut object = Map::new();
        for (index, column_name) in spec.columns.iter().enumerate() {
            let cell = db_row
                .get_ref(index)
                .map_err(|error| format!("Failed to read {} column {column_name}: {error}", spec.domain))?;
            object.insert((*column_name).to_string(), sql_to_json(cell)?);
        }
        output.push(object);
    }
    Ok(output)
}

fn delete_row(connection: &Connection, spec: &TableSpec, record_id: &str) -> Result<(), String> {
    let sql = format!(
        "DELETE FROM {} WHERE {} = ?1",
        quote(spec.sql),
        quote(spec.pk)
    );
    connection
        .execute(&sql, [record_id])
        .map_err(|error| format!("Failed to delete {} ({}): {error}", spec.domain, spec.pk))?;
    Ok(())
}

fn apply_mutation(connection: &Connection, mutation: &DbMutation) -> Result<(), String> {
    let spec = find_table(&mutation.table)
        .ok_or_else(|| format!("Table '{}' is not in the schema allowlist", mutation.table))?;
    match mutation.operation.as_str() {
        "UPSERT" => {
            let row = mutation.row.as_ref().ok_or_else(|| {
                format!("UPSERT on '{}' requires a row payload", spec.domain)
            })?;
            if !row.contains_key(spec.pk) {
                return Err(format!(
                    "UPSERT on '{}' is missing primary key '{}'",
                    spec.domain, spec.pk
                ));
            }
            upsert_row(connection, spec, row)
        }
        "DELETE" => match mutation.row.as_ref() {
            Some(row) => {
                // SyncMeta deletes persist a tombstone row (deleted_at set).
                upsert_row(connection, spec, row)
            }
            None => delete_row(connection, spec, &mutation.record_id),
        },
        other => Err(format!(
            "Unsupported mutation operation '{other}' for table '{}'",
            spec.domain
        )),
    }
}

fn apply_batch(connection: &Connection, mutations: &[DbMutation]) -> Result<(), String> {
    for mutation in mutations {
        apply_mutation(connection, mutation)?;
    }
    Ok(())
}

pub(crate) fn commit_batch(
    connection: &mut Connection,
    mutations: &[DbMutation],
) -> Result<(), String> {
    let transaction = connection
        .transaction()
        .map_err(|error| format!("Failed to begin SQLite transaction: {error}"))?;
    if let Err(error) = apply_batch(&transaction, mutations) {
        drop(transaction);
        return Err(error);
    }
    if let Err(error) = transaction.commit() {
        let _ = connection.execute_batch("ROLLBACK;");
        return Err(format!("Failed to commit SQLite transaction: {error}"));
    }
    Ok(())
}

pub(crate) fn reset_all(
    connection: &mut Connection,
    seed_mutations: &[DbMutation],
) -> Result<(), String> {
    let transaction = connection
        .transaction()
        .map_err(|error| format!("Failed to begin SQLite reset transaction: {error}"))?;
    transaction
        .execute_batch("PRAGMA defer_foreign_keys = ON;")
        .map_err(|error| format!("Failed to defer foreign keys for reset: {error}"))?;
    for spec in TABLES {
        let sql = format!("DELETE FROM {}", quote(spec.sql));
        transaction
            .execute(&sql, [])
            .map_err(|error| format!("Failed to clear table {}: {error}", spec.domain))?;
    }
    if let Err(error) = apply_batch(&transaction, seed_mutations) {
        drop(transaction);
        return Err(error);
    }
    if let Err(error) = transaction.commit() {
        let _ = connection.execute_batch("ROLLBACK;");
        return Err(format!("Failed to commit SQLite reset transaction: {error}"));
    }
    Ok(())
}

#[tauri::command]
pub fn db_load_snapshot(state: State<'_, DbState>) -> Result<SnapshotPayload, String> {
    let connection = state.lock()?;
    load_snapshot(&connection)
}

#[tauri::command]
pub fn db_commit_batch(
    state: State<'_, DbState>,
    mutations: Vec<DbMutation>,
) -> Result<(), String> {
    let mut connection = state.lock()?;
    commit_batch(&mut connection, &mutations)
}

#[tauri::command]
pub fn db_reset_all(
    state: State<'_, DbState>,
    seed_mutations: Vec<DbMutation>,
) -> Result<(), String> {
    let mut connection = state.lock()?;
    reset_all(&mut connection, &seed_mutations)
}

#[tauri::command]
pub fn db_export_delta(
    state: State<'_, DbState>,
    mark_synced: bool,
) -> Result<Option<SyncDeltaPacket>, String> {
    let connection = state.lock()?;
    engine::export_delta(&connection, mark_synced)
}

#[tauri::command]
pub fn db_mark_ops_synced(
    state: State<'_, DbState>,
    op_ids: Vec<String>,
) -> Result<usize, String> {
    let connection = state.lock()?;
    engine::mark_delta_synced(&connection, op_ids)
}

#[tauri::command]
pub fn db_apply_delta(
    state: State<'_, DbState>,
    packet: SyncDeltaPacket,
) -> Result<ApplyDeltaReport, String> {
    let connection = state.lock()?;
    engine::apply_delta(&connection, &packet)
}

#[tauri::command]
pub fn db_list_conflicts(
    state: State<'_, DbState>,
    status: Option<String>,
) -> Result<Vec<SyncConflictRecord>, String> {
    let connection = state.lock()?;
    engine::list_conflicts(&connection, status.as_deref())
}

#[tauri::command]
pub fn db_resolve_conflict(
    state: State<'_, DbState>,
    conflict_id: String,
    choice: SyncConflictChoice,
) -> Result<SyncConflictRecord, String> {
    let connection = state.lock()?;
    engine::resolve_conflict(&connection, &conflict_id, choice)
}
