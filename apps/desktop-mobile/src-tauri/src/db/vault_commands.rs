//! Stage 3C-1 vault and encrypted sync commands.
//!
//! The DEK lives only in memory while unlocked and in the OS keyring (with a
//! device-local SQLite fallback) while cached. Every encrypted export/import
//! passes through the existing delta/snapshot engines; device-local tables are
//! filtered there and never reach an envelope.

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use tauri::State;
use zeroize::Zeroizing;

use crate::crypto::{
    self, EncryptedEnvelope, PayloadKind, VaultHeader,
};
use crate::sync::{compaction, engine, snapshot};
use crate::sync::packet::ApplyDeltaReport;
use crate::sync::snapshot::ApplySnapshotReport;

use super::commands;
use super::schema_allowlist::find_table;
use super::DbState;

pub const VAULT_HEADER_CONFIG_KEY: &str = "sync_vault_header";
pub const VAULT_DEK_SECRET_KEY: &str = "vault_dek";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatus {
    pub initialized: bool,
    pub unlocked: bool,
    pub vault_id: Option<String>,
    pub using_keyring_fallback: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VaultCreateResult {
    pub status: VaultStatus,
    pub recovery_key: String,
    pub header: VaultHeader,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EncryptedDeltaExport {
    pub filename: String,
    pub envelope: EncryptedEnvelope,
    pub op_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EncryptedSnapshotExport {
    pub filename: String,
    pub envelope: EncryptedEnvelope,
    pub included_op_count: usize,
}

fn local_config_spec() -> Result<&'static crate::db::schema_allowlist::TableSpec, String> {
    find_table("localConfig")
        .or_else(|| find_table("local_config"))
        .ok_or_else(|| "local_config table is missing from schema allowlist".to_string())
}

pub(crate) fn read_header_from(connection: &Connection) -> Result<Option<VaultHeader>, String> {
    let spec = local_config_spec()?;
    let Some(row) = commands::select_row(connection, spec, VAULT_HEADER_CONFIG_KEY)? else {
        return Ok(None);
    };
    let Some(value_json) = row
        .get("value_json")
        .and_then(|value| value.as_str())
        .filter(|text| !text.trim().is_empty())
    else {
        return Ok(None);
    };
    let header: VaultHeader = serde_json::from_str(value_json)
        .map_err(|error| format!("Stored vault header is corrupted: {error}"))?;
    Ok(Some(header))
}

pub(crate) fn read_header(state: &DbState) -> Result<Option<VaultHeader>, String> {
    let connection = state.lock()?;
    read_header_from(&connection)
}

pub(crate) fn write_header(connection: &Connection, header: &VaultHeader) -> Result<(), String> {
    let spec = local_config_spec()?;
    let value_json = serde_json::to_string(header)
        .map_err(|error| format!("Failed to serialize vault header: {error}"))?;
    let mut row = serde_json::Map::new();
    row.insert(
        "key".to_string(),
        serde_json::Value::String(VAULT_HEADER_CONFIG_KEY.to_string()),
    );
    row.insert("value_json".to_string(), serde_json::Value::String(value_json));
    row.insert(
        "updated_at".to_string(),
        serde_json::Value::String(crate::sync::hlc::now_iso()),
    );
    commands::upsert_row(connection, spec, &row)
}

fn status_for(
    state: &DbState,
    header: Option<&VaultHeader>,
    unlocked: bool,
) -> VaultStatus {
    VaultStatus {
        initialized: header.is_some(),
        unlocked,
        vault_id: header.map(|value| value.vault_id.clone()),
        using_keyring_fallback: state.secret_store().using_keyring_fallback(),
    }
}

fn decode_dek(secret: &[u8]) -> Result<Zeroizing<[u8; 32]>, String> {
    if secret.len() != 32 {
        return Err("Cached vault key has invalid length".to_string());
    }
    let mut dek = Zeroizing::new([0u8; 32]);
    dek.copy_from_slice(secret);
    Ok(dek)
}

fn save_dek(state: &DbState, dek: &Zeroizing<[u8; 32]>) -> Result<(), String> {
    state
        .secret_store()
        .save_secret(VAULT_DEK_SECRET_KEY, &dek[..])
}

fn load_cached_dek(state: &DbState, header: &VaultHeader) -> Result<Option<Zeroizing<[u8; 32]>>, String> {
    let secret = match state.secret_store().load_secret(VAULT_DEK_SECRET_KEY) {
        Ok(Some(secret)) => secret,
        Ok(None) => return Ok(None),
        Err(error) => return Err(format!("Failed to read cached vault key: {error}")),
    };
    let dek = decode_dek(&secret)?;
    if crypto::verify_key_check(&dek, header).is_err() {
        let _ = state.secret_store().delete_secret(VAULT_DEK_SECRET_KEY);
        return Ok(None);
    }
    Ok(Some(dek))
}

/// Return the local header and an unlocked DEK, restoring the keyring cache.
pub(crate) fn vault_material(state: &DbState) -> Result<(VaultHeader, Zeroizing<[u8; 32]>), String> {
    let header = read_header(state)?
        .ok_or_else(|| "Vault is not initialized".to_string())?;
    if let Some(dek) = state.cached_dek()? {
        return Ok((header, dek));
    }
    let dek = load_cached_dek(state, &header)?
        .ok_or_else(|| "Vault is locked; unlock it with a passphrase or recovery key".to_string())?;
    state.set_cached_dek(Some(dek.clone()))?;
    Ok((header, dek))
}

pub(crate) fn vault_status_impl(state: &DbState) -> Result<VaultStatus, String> {
    let header = read_header(state)?;
    let Some(header) = header else {
        state.set_cached_dek(None)?;
        return Ok(status_for(state, None, false));
    };
    let unlocked = match state.cached_dek()? {
        Some(dek) => crypto::verify_key_check(&dek, &header).is_ok(),
        None => match load_cached_dek(state, &header)? {
            Some(dek) => {
                state.set_cached_dek(Some(dek))?;
                true
            }
            None => false,
        },
    };
    Ok(status_for(state, Some(&header), unlocked))
}

fn finish_created_vault(
    state: &DbState,
    created: crypto::vault::CreatedVault,
) -> Result<VaultCreateResult, String> {
    // Persist the recovery-wrapped DEK before the header becomes visible.
    save_dek(state, &created.dek)?;
    {
        let connection = state.lock()?;
        write_header(&connection, &created.header)?;
    }
    state.set_cached_dek(Some(created.dek))?;
    let status = status_for(state, Some(&created.header), true);
    Ok(VaultCreateResult {
        status,
        recovery_key: created.recovery_key,
        header: created.header,
    })
}

fn vault_create_impl(state: &DbState, passphrase: &str) -> Result<VaultCreateResult, String> {
    if read_header(state)?.is_some() {
        return Err("A vault already exists on this device".to_string());
    }
    let created = crypto::create_vault(passphrase)?;
    finish_created_vault(state, created)
}

#[cfg(test)]
fn vault_create_with_params_impl(
    state: &DbState,
    passphrase: &str,
    params: crate::crypto::vault::KdfParams,
) -> Result<VaultCreateResult, String> {
    if read_header(state)?.is_some() {
        return Err("A vault already exists on this device".to_string());
    }
    let created = crypto::vault::create_vault_with_params(passphrase, params)?;
    finish_created_vault(state, created)
}

fn finish_unlock(
    state: &DbState,
    header: VaultHeader,
    dek: Zeroizing<[u8; 32]>,
) -> Result<VaultStatus, String> {
    save_dek(state, &dek)?;
    {
        let connection = state.lock()?;
        write_header(&connection, &header)?;
    }
    state.set_cached_dek(Some(dek))?;
    Ok(status_for(state, Some(&header), true))
}

fn vault_unlock_passphrase_impl(
    state: &DbState,
    passphrase: &str,
    header: Option<VaultHeader>,
) -> Result<VaultStatus, String> {
    let header = match header {
        Some(header) => header,
        None => read_header(state)?
            .ok_or_else(|| "Vault is not initialized".to_string())?,
    };
    let dek = crypto::unlock_with_passphrase(&header, passphrase)?;
    finish_unlock(state, header, dek)
}

fn vault_unlock_recovery_key_impl(
    state: &DbState,
    recovery_key: &str,
    header: Option<VaultHeader>,
) -> Result<VaultStatus, String> {
    let header = match header {
        Some(header) => header,
        None => read_header(state)?
            .ok_or_else(|| "Vault is not initialized".to_string())?,
    };
    let dek = crypto::unlock_with_recovery_key(&header, recovery_key)?;
    finish_unlock(state, header, dek)
}

fn vault_lock_impl(state: &DbState) -> Result<VaultStatus, String> {
    state.set_cached_dek(None)?;
    state.secret_store().delete_secret(VAULT_DEK_SECRET_KEY)?;
    let header = read_header(state)?;
    Ok(status_for(state, header.as_ref(), false))
}

fn check_envelope<'a>(
    header: &VaultHeader,
    envelope: &'a EncryptedEnvelope,
    kind: PayloadKind,
) -> Result<&'a EncryptedEnvelope, String> {
    if envelope.kind != kind {
        return Err(format!(
            "Encrypted envelope is a {} payload, not {}",
            envelope.kind.as_str(),
            kind.as_str()
        ));
    }
    if envelope.vault_id != header.vault_id {
        return Err("Encrypted envelope belongs to a different vault".to_string());
    }
    Ok(envelope)
}

fn export_encrypted_delta_impl(
    state: &DbState,
    mark_synced: bool,
) -> Result<Option<EncryptedDeltaExport>, String> {
    let (header, dek) = vault_material(state)?;
    let connection = state.lock()?;
    let Some(packet) = engine::export_delta(&connection, false)? else {
        return Ok(None);
    };
    let plaintext = serde_json::to_vec(&packet)
        .map_err(|error| format!("Failed to serialize delta packet: {error}"))?;
    let envelope = crypto::encrypt_payload(&dek, PayloadKind::Delta, &header.vault_id, &plaintext)?;
    if mark_synced {
        engine::mark_delta_synced(&connection, packet.ops.iter().map(|op| op.op_id.as_str()))?;
    }
    let filename = compaction::delta_filename(
        &packet.created_at,
        &packet.source_device_id,
        &packet.packet_id,
    );
    let op_ids = packet.ops.iter().map(|op| op.op_id.clone()).collect();
    Ok(Some(EncryptedDeltaExport {
        filename,
        envelope,
        op_ids,
    }))
}

fn apply_encrypted_delta_impl(
    state: &DbState,
    envelope: &EncryptedEnvelope,
) -> Result<ApplyDeltaReport, String> {
    let (header, dek) = vault_material(state)?;
    check_envelope(&header, envelope, PayloadKind::Delta)?;
    let plaintext = crypto::decrypt_payload(&dek, envelope)?;
    let packet = serde_json::from_slice(&plaintext)
        .map_err(|error| format!("Decrypted delta packet is invalid: {error}"))?;
    let connection = state.lock()?;
    engine::apply_delta(&connection, &packet)
}

fn export_encrypted_snapshot_impl(
    state: &DbState,
) -> Result<EncryptedSnapshotExport, String> {
    let (header, dek) = vault_material(state)?;
    let connection = state.lock()?;
    let packet = snapshot::export_snapshot(&connection)?;
    let plaintext = serde_json::to_vec(&packet)
        .map_err(|error| format!("Failed to serialize snapshot packet: {error}"))?;
    let envelope =
        crypto::encrypt_payload(&dek, PayloadKind::Snapshot, &header.vault_id, &plaintext)?;
    let filename = compaction::snapshot_filename(&packet.created_at, &packet.snapshot_id);
    Ok(EncryptedSnapshotExport {
        filename,
        envelope,
        included_op_count: packet.included_op_ids.len(),
    })
}

fn apply_encrypted_snapshot_impl(
    state: &DbState,
    envelope: &EncryptedEnvelope,
) -> Result<ApplySnapshotReport, String> {
    let (header, dek) = vault_material(state)?;
    check_envelope(&header, envelope, PayloadKind::Snapshot)?;
    let plaintext = crypto::decrypt_payload(&dek, envelope)?;
    let packet = serde_json::from_slice(&plaintext)
        .map_err(|error| format!("Decrypted snapshot packet is invalid: {error}"))?;
    let connection = state.lock()?;
    snapshot::apply_snapshot(&connection, &packet)
}

#[tauri::command]
pub fn vault_status(state: State<'_, DbState>) -> Result<VaultStatus, String> {
    vault_status_impl(state.inner())
}

#[tauri::command]
pub fn vault_create(
    state: State<'_, DbState>,
    passphrase: String,
) -> Result<VaultCreateResult, String> {
    vault_create_impl(state.inner(), &passphrase)
}

#[tauri::command]
pub fn vault_unlock_passphrase(
    state: State<'_, DbState>,
    passphrase: String,
    header: Option<VaultHeader>,
) -> Result<VaultStatus, String> {
    vault_unlock_passphrase_impl(state.inner(), &passphrase, header)
}

#[tauri::command]
pub fn vault_unlock_recovery_key(
    state: State<'_, DbState>,
    recovery_key: String,
    header: Option<VaultHeader>,
) -> Result<VaultStatus, String> {
    vault_unlock_recovery_key_impl(state.inner(), &recovery_key, header)
}

#[tauri::command]
pub fn vault_lock(state: State<'_, DbState>) -> Result<VaultStatus, String> {
    vault_lock_impl(state.inner())
}

#[tauri::command]
pub fn db_export_encrypted_delta(
    state: State<'_, DbState>,
    mark_synced: bool,
) -> Result<Option<EncryptedDeltaExport>, String> {
    export_encrypted_delta_impl(state.inner(), mark_synced)
}

#[tauri::command]
pub fn db_apply_encrypted_delta(
    state: State<'_, DbState>,
    envelope: EncryptedEnvelope,
) -> Result<ApplyDeltaReport, String> {
    apply_encrypted_delta_impl(state.inner(), &envelope)
}

#[tauri::command]
pub fn db_export_encrypted_snapshot(
    state: State<'_, DbState>,
) -> Result<EncryptedSnapshotExport, String> {
    export_encrypted_snapshot_impl(state.inner())
}

#[tauri::command]
pub fn db_apply_encrypted_snapshot(
    state: State<'_, DbState>,
    envelope: EncryptedEnvelope,
) -> Result<ApplySnapshotReport, String> {
    apply_encrypted_snapshot_impl(state.inner(), &envelope)
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use serde_json::{json, Value};

    use super::*;
    use crate::crypto::vault::KdfParams;
    use crate::crypto::InMemorySecretStore;
    use crate::db::connection::open_in_memory;
    use crate::db::migrations::run;

    fn migrated_state(device_id: &str) -> (DbState, Arc<InMemorySecretStore>) {
        let mut connection = open_in_memory().expect("open memory");
        run(&mut connection).expect("run migrations");
        connection
            .execute(
                "INSERT INTO \"sync_metadata\" (\"key\", \"value\") VALUES ('device_id', ?1) \
                 ON CONFLICT(\"key\") DO UPDATE SET \"value\" = excluded.\"value\"",
                [device_id],
            )
            .expect("seed device id");
        let store = Arc::new(InMemorySecretStore::new());
        let state = DbState::with_secret_store(connection, store.clone());
        (state, store)
    }

    fn put(state: &DbState, table: &str, value: Value) {
        let spec = find_table(table).expect("known table");
        let row = value.as_object().expect("row object").clone();
        let connection = state.lock().expect("lock connection");
        commands::upsert_row(&connection, spec, &row).expect("upsert row");
    }

    fn count_rows(state: &DbState, table: &str) -> usize {
        let snapshot_payload = {
            let connection = state.lock().expect("lock connection");
            commands::load_snapshot(&connection).expect("load snapshot")
        };
        snapshot_payload.tables[table]
            .as_array()
            .map(Vec::len)
            .unwrap_or(0)
    }

    #[test]
    fn vault_commands_roundtrip_and_encrypted_snapshot_delta_apply() {
        let (device_a, store_a) = migrated_state("device-A");
        let (device_b, store_b) = migrated_state("device-B");

        let initial = vault_status_impl(&device_a).expect("initial status");
        assert!(!initial.initialized);
        assert!(!initial.unlocked);

        let created = vault_create_with_params_impl(
            &device_a,
            "passphrase-A",
            KdfParams::fast_for_tests(),
        )
        .expect("create vault");
        assert!(created.status.initialized);
        assert!(created.status.unlocked);
        assert_eq!(
            created.status.vault_id.as_deref(),
            Some(created.header.vault_id.as_str())
        );
        assert!(!created.status.using_keyring_fallback);
        assert!(store_a.contains(VAULT_DEK_SECRET_KEY));
        assert!(vault_create_with_params_impl(
            &device_a,
            "passphrase-A",
            KdfParams::fast_for_tests()
        )
        .is_err());

        // Memory cache drops are restored from the cached secret store.
        device_a.set_cached_dek(None).expect("clear memory cache");
        let restored = vault_status_impl(&device_a).expect("restored status");
        assert!(restored.unlocked);

        let locked = vault_lock_impl(&device_a).expect("lock vault");
        assert!(locked.initialized);
        assert!(!locked.unlocked);
        assert!(!store_a.contains(VAULT_DEK_SECRET_KEY));
        assert!(vault_material(&device_a).is_err());

        assert!(vault_unlock_passphrase_impl(&device_a, "wrong", None).is_err());
        let passphrase_status =
            vault_unlock_passphrase_impl(&device_a, "passphrase-A", None).expect("unlock");
        assert!(passphrase_status.unlocked);
        vault_lock_impl(&device_a).expect("lock again");
        let recovery_status =
            vault_unlock_recovery_key_impl(&device_a, &created.recovery_key, None)
                .expect("unlock recovery");
        assert!(recovery_status.unlocked);

        let stamp = "2026-02-01T00:00:00.000Z-000001-device-A";
        let group = json!({
            "id": "grp-a",
            "name": "Group A",
            "kind": "LIVING",
            "hlc_timestamp": stamp,
            "device_id": "device-A",
            "deleted_at": null
        });
        put(&device_a, "categoryGroups", group.clone());
        put(
            &device_a,
            "crdtOplog",
            json!({
                "op_id": "op-a-1",
                "table_name": "categoryGroups",
                "record_id": "grp-a",
                "operation": "UPSERT",
                "payload_json": group.to_string(),
                "hlc_timestamp": stamp,
                "device_id": "device-A",
                "is_synced": 0,
                "created_at": "2026-02-01T00:00:00.000Z"
            }),
        );

        let snapshot_export =
            export_encrypted_snapshot_impl(&device_a).expect("export encrypted snapshot");
        assert!(snapshot_export.filename.starts_with("snapshot_"));
        assert_eq!(snapshot_export.included_op_count, 1);

        // Device B imports the public header, then unlocks with the recovery key.
        assert!(apply_encrypted_snapshot_impl(&device_b, &snapshot_export.envelope).is_err());
        let b_status = vault_unlock_recovery_key_impl(
            &device_b,
            &created.recovery_key,
            Some(created.header.clone()),
        )
        .expect("unlock recovery on B");
        assert!(b_status.unlocked);
        assert_eq!(b_status.vault_id, created.status.vault_id);
        assert!(store_b.contains(VAULT_DEK_SECRET_KEY));

        assert!(apply_encrypted_delta_impl(&device_b, &snapshot_export.envelope).is_err());
        let report = apply_encrypted_snapshot_impl(&device_b, &snapshot_export.envelope)
            .expect("apply snapshot on B");
        assert_eq!(report.mode, "FRESH");
        assert_eq!(report.conflicts_opened, 0);
        assert_eq!(count_rows(&device_b, "categoryGroups"), 1);

        let stamp_trailing = "2026-02-02T00:00:00.000Z-000001-device-A";
        let transaction = json!({
            "id": "tx-trailing",
            "transaction_date": "2026-02-02",
            "date": "2026-02-02",
            "payee": "Trailing",
            "status": "POSTED",
            "type": "EXPENSE",
            "amount": 10_000,
            "native_amount": 10_000,
            "currency": "IDR",
            "fx_rate": 1,
            "splits_json": "[]",
            "imported": 0,
            "hlc_timestamp": stamp_trailing,
            "device_id": "device-A",
            "deleted_at": null
        });
        put(&device_a, "transactions", transaction.clone());
        put(
            &device_a,
            "crdtOplog",
            json!({
                "op_id": "op-a-2",
                "table_name": "transactions",
                "record_id": "tx-trailing",
                "operation": "UPSERT",
                "payload_json": transaction.to_string(),
                "hlc_timestamp": stamp_trailing,
                "device_id": "device-A",
                "is_synced": 0,
                "created_at": "2026-02-02T00:00:00.000Z"
            }),
        );
        let delta_export = export_encrypted_delta_impl(&device_a, true)
            .expect("export encrypted delta")
            .expect("delta exists");
        assert!(delta_export.filename.starts_with("delta_"));
        assert!(delta_export.op_ids.iter().any(|id| id == "op-a-2"));
        assert!(delta_export.op_ids.iter().any(|id| id == "op-a-1"));
        let synced: i64 = device_a
            .lock()
            .expect("lock")
            .query_row(
                "SELECT COUNT(*) FROM \"crdt_oplog\" WHERE \"op_id\" = 'op-a-2' AND \"is_synced\" = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(synced, 1);
        assert!(
            export_encrypted_delta_impl(&device_a, false)
                .expect("second export")
                .is_none()
        );

        let delta_report = apply_encrypted_delta_impl(&device_b, &delta_export.envelope)
            .expect("apply delta on B");
        assert_eq!(delta_report.applied_count, 1);
        assert_eq!(delta_report.conflicts_opened, 0);
        assert_eq!(count_rows(&device_b, "transactions"), 1);
    }
}
