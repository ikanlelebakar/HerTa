//! Device-local sync metadata stored in `local_config` and `sync_metadata`.

use rusqlite::Connection;
use serde_json::Value as JsonValue;

use crate::db::commands;
use crate::db::schema_allowlist::find_table;
use crate::db::DbState;

use super::backend::SyncProviderKind;
use super::oauth;

pub(crate) const KEY_AUTO_SYNC: &str = "drive_auto_sync_enabled";
pub(crate) const KEY_APPLIED_FILE_IDS: &str = "drive_applied_file_ids_json";
pub(crate) const KEY_LAST_SYNC_AT: &str = "drive_last_sync_at";
pub(crate) const KEY_LAST_SYNC_STATUS: &str = "drive_last_sync_status";
pub(crate) const KEY_LAST_SYNC_REPORT: &str = "drive_last_sync_report_json";
pub(crate) const KEY_LAST_SYNC_ERROR: &str = "drive_last_sync_error";
pub(crate) const KEY_REMOTE_DELTA_COUNT: &str = "drive_remote_delta_count";

pub(crate) const KEY_ACTIVE_PROVIDER: &str = "sync_active_provider";
pub(crate) const KEY_SYNCTHING_CONFIG: &str = "sync_provider_syncthing";
pub(crate) const KEY_SUPABASE_CONFIG: &str = "sync_provider_supabase";
pub(crate) const KEY_FIREBASE_CONFIG: &str = "sync_provider_firebase";

fn local_config_spec() -> Result<&'static crate::db::schema_allowlist::TableSpec, String> {
    find_table("localConfig")
        .or_else(|| find_table("local_config"))
        .ok_or_else(|| "local_config table is missing from schema allowlist".to_string())
}

fn sync_metadata_spec() -> Result<&'static crate::db::schema_allowlist::TableSpec, String> {
    find_table("syncMetadata")
        .or_else(|| find_table("sync_metadata"))
        .ok_or_else(|| "sync_metadata table is missing from schema allowlist".to_string())
}

pub(crate) fn read_local_value(
    connection: &Connection,
    key: &str,
) -> Result<Option<JsonValue>, String> {
    let spec = local_config_spec()?;
    let Some(row) = commands::select_row(connection, spec, key)? else {
        return Ok(None);
    };
    let Some(raw) = row
        .get("value_json")
        .and_then(JsonValue::as_str)
        .filter(|text| !text.trim().is_empty())
    else {
        return Ok(None);
    };
    serde_json::from_str(raw)
        .map(Some)
        .map_err(|error| format!("Stored local_config '{key}' is corrupted: {error}"))
}

pub(crate) fn write_local_value(
    connection: &Connection,
    key: &str,
    value: &JsonValue,
) -> Result<(), String> {
    let spec = local_config_spec()?;
    let value_json = serde_json::to_string(value)
        .map_err(|error| format!("Failed to serialize local_config '{key}': {error}"))?;
    let mut row = serde_json::Map::new();
    row.insert("key".to_string(), JsonValue::String(key.to_string()));
    row.insert("value_json".to_string(), JsonValue::String(value_json));
    row.insert(
        "updated_at".to_string(),
        JsonValue::String(crate::sync::hlc::now_iso()),
    );
    commands::upsert_row(connection, spec, &row)
}

pub(crate) fn delete_local_value(connection: &Connection, key: &str) -> Result<(), String> {
    connection
        .execute("DELETE FROM \"local_config\" WHERE \"key\" = ?1", [key])
        .map(|_| ())
        .map_err(|error| format!("Failed to delete local_config '{key}': {error}"))
}

pub(crate) fn read_sync_metadata(
    connection: &Connection,
    key: &str,
) -> Result<Option<String>, String> {
    let spec = sync_metadata_spec()?;
    let Some(row) = commands::select_row(connection, spec, key)? else {
        return Ok(None);
    };
    Ok(row
        .get("value")
        .and_then(JsonValue::as_str)
        .filter(|text| !text.trim().is_empty())
        .map(str::to_string))
}

pub(crate) fn write_sync_metadata(
    connection: &Connection,
    key: &str,
    value: &str,
) -> Result<(), String> {
    let spec = sync_metadata_spec()?;
    let mut row = serde_json::Map::new();
    row.insert("key".to_string(), JsonValue::String(key.to_string()));
    row.insert("value".to_string(), JsonValue::String(value.to_string()));
    commands::upsert_row(connection, spec, &row)
}

pub(crate) fn applied_file_ids_metadata_key(provider: SyncProviderKind) -> String {
    format!("sync_applied_file_ids:{}", provider.as_str())
}

pub(crate) fn last_sync_at_key(provider: SyncProviderKind) -> String {
    match provider {
        SyncProviderKind::GoogleDrive => KEY_LAST_SYNC_AT.to_string(),
        other => format!("sync_last_sync_at:{}", other.as_str()),
    }
}

pub(crate) fn last_sync_status_key(provider: SyncProviderKind) -> String {
    match provider {
        SyncProviderKind::GoogleDrive => KEY_LAST_SYNC_STATUS.to_string(),
        other => format!("sync_last_sync_status:{}", other.as_str()),
    }
}

pub(crate) fn last_sync_report_key(provider: SyncProviderKind) -> String {
    match provider {
        SyncProviderKind::GoogleDrive => KEY_LAST_SYNC_REPORT.to_string(),
        other => format!("sync_last_sync_report_json:{}", other.as_str()),
    }
}

pub(crate) fn last_sync_error_key(provider: SyncProviderKind) -> String {
    match provider {
        SyncProviderKind::GoogleDrive => KEY_LAST_SYNC_ERROR.to_string(),
        other => format!("sync_last_sync_error:{}", other.as_str()),
    }
}

pub(crate) fn remote_delta_count_key(provider: SyncProviderKind) -> String {
    match provider {
        SyncProviderKind::GoogleDrive => KEY_REMOTE_DELTA_COUNT.to_string(),
        other => format!("sync_remote_delta_count:{}", other.as_str()),
    }
}

fn parse_applied_ids_json(raw: &str, context: &str) -> Result<Vec<String>, String> {
    let parsed: JsonValue = serde_json::from_str(raw)
        .map_err(|error| format!("Stored {context} applied file ids are corrupted: {error}"))?;
    match parsed {
        JsonValue::Null => Ok(Vec::new()),
        JsonValue::Array(items) => Ok(items
            .into_iter()
            .filter_map(|item| item.as_str().map(str::to_string))
            .filter(|id| !id.trim().is_empty())
            .collect()),
        _ => Err(format!("Stored {context} applied file ids are corrupted")),
    }
}

pub(crate) fn read_applied_file_ids_for_provider(
    connection: &Connection,
    provider: SyncProviderKind,
) -> Result<Vec<String>, String> {
    let meta_key = applied_file_ids_metadata_key(provider);
    if let Some(raw) = read_sync_metadata(connection, &meta_key)? {
        return parse_applied_ids_json(&raw, provider.as_str());
    }
    if provider == SyncProviderKind::GoogleDrive {
        return read_legacy_drive_applied_file_ids(connection);
    }
    Ok(Vec::new())
}

pub(crate) fn write_applied_file_ids_for_provider(
    connection: &Connection,
    provider: SyncProviderKind,
    ids: &[String],
) -> Result<(), String> {
    let value = JsonValue::Array(ids.iter().cloned().map(JsonValue::String).collect());
    let serialized = serde_json::to_string(&value)
        .map_err(|error| format!("Failed to serialize applied file ids: {error}"))?;
    let meta_key = applied_file_ids_metadata_key(provider);
    write_sync_metadata(connection, &meta_key, &serialized)?;
    if provider == SyncProviderKind::GoogleDrive {
        write_local_value(connection, KEY_APPLIED_FILE_IDS, &value)?;
    }
    Ok(())
}

pub(crate) fn read_legacy_drive_applied_file_ids(
    connection: &Connection,
) -> Result<Vec<String>, String> {
    match read_local_value(connection, KEY_APPLIED_FILE_IDS)? {
        None | Some(JsonValue::Null) => Ok(Vec::new()),
        Some(JsonValue::Array(items)) => Ok(items
            .into_iter()
            .filter_map(|item| item.as_str().map(str::to_string))
            .filter(|id| !id.trim().is_empty())
            .collect()),
        Some(_) => Err("Stored Drive applied file ids are corrupted".to_string()),
    }
}

#[cfg(test)]
pub(crate) fn read_applied_file_ids(connection: &Connection) -> Result<Vec<String>, String> {
    read_applied_file_ids_for_provider(connection, SyncProviderKind::GoogleDrive)
}

pub(crate) fn get_active_provider(state: &DbState) -> Result<SyncProviderKind, String> {
    let stored = {
        let connection = state.lock()?;
        read_local_value(&connection, KEY_ACTIVE_PROVIDER)?
            .and_then(|value| value.as_str().and_then(SyncProviderKind::from_str_name))
    };
    if let Some(provider) = stored {
        return Ok(provider);
    }
    let has_legacy_drive = oauth::load_tokens(state.secret_store())?.is_some()
        || oauth::load_client_credentials(state.secret_store())?.is_some();
    if has_legacy_drive {
        Ok(SyncProviderKind::GoogleDrive)
    } else {
        Ok(SyncProviderKind::Syncthing)
    }
}

pub(crate) fn set_active_provider(
    state: &DbState,
    provider: SyncProviderKind,
) -> Result<(), String> {
    let connection = state.lock()?;
    write_local_value(
        &connection,
        KEY_ACTIVE_PROVIDER,
        &JsonValue::String(provider.as_str().to_string()),
    )
}

pub(crate) fn clear_provider_sync_metadata(
    connection: &Connection,
    provider: SyncProviderKind,
) -> Result<(), String> {
    write_local_value(connection, &last_sync_at_key(provider), &JsonValue::Null)?;
    write_local_value(connection, &last_sync_status_key(provider), &JsonValue::Null)?;
    write_local_value(connection, &last_sync_error_key(provider), &JsonValue::Null)?;
    write_local_value(connection, &last_sync_report_key(provider), &JsonValue::Null)?;
    write_local_value(
        connection,
        &remote_delta_count_key(provider),
        &serde_json::json!(0),
    )?;
    write_applied_file_ids_for_provider(connection, provider, &[])
}
