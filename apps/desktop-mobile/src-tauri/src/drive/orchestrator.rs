//! Multi-provider E2EE cloud/folder sync orchestrator (Stage 3C-2 / 3D-1).
//!
//! Network/IO calls never hold the SQLite mutex. Remote changes are applied only
//! after decryption/authentication, local ops are marked synced only after a
//! confirmed upload, and old remote files are deleted only after a fresh
//! snapshot upload is verified.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use zeroize::Zeroizing;

use crate::crypto::{self, EncryptedEnvelope, PayloadKind, VaultHeader};
use crate::db::vault_commands::{self, VaultStatus};
use crate::db::DbState;
use crate::sync::hlc;
use crate::sync::packet::SyncDeltaPacket;
use crate::sync::snapshot::SyncSnapshotPacket;
use crate::sync::{compaction, engine, snapshot};

use super::backend::{RemoteSyncFile, SyncProviderKind, SyncStorageBackend};
use super::config;
use super::oauth;

pub const DRIVE_SYNCED: &str = "SYNCED";
pub const DRIVE_NEEDS_VAULT_SETUP: &str = "NEEDS_VAULT_SETUP";
pub const DRIVE_NEEDS_VAULT_UNLOCK: &str = "NEEDS_VAULT_UNLOCK";
pub const DRIVE_VAULT_LOCKED: &str = "VAULT_LOCKED";
pub const DRIVE_SYNC_FAILED: &str = "FAILED";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncReport {
    pub status: String,
    #[serde(default)]
    pub remote_header: Option<VaultHeader>,
    pub downloaded_snapshots: usize,
    pub downloaded_deltas: usize,
    pub uploaded_snapshots: usize,
    pub uploaded_deltas: usize,
    pub applied_ops: usize,
    pub skipped_ops: usize,
    pub conflicts_opened: usize,
    pub open_conflict_count: usize,
    pub deleted_files: usize,
    pub compacted: bool,
    pub remote_delta_count: usize,
    pub completed_at: String,
    #[serde(default)]
    pub warnings: Vec<String>,
}

impl CloudSyncReport {
    fn new(status: &str) -> Self {
        Self {
            status: status.to_string(),
            remote_header: None,
            downloaded_snapshots: 0,
            downloaded_deltas: 0,
            uploaded_snapshots: 0,
            uploaded_deltas: 0,
            applied_ops: 0,
            skipped_ops: 0,
            conflicts_opened: 0,
            open_conflict_count: 0,
            deleted_files: 0,
            compacted: false,
            remote_delta_count: 0,
            completed_at: hlc::now_iso(),
            warnings: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteVaultInspection {
    pub connected: bool,
    pub remote_header: Option<VaultHeader>,
    pub snapshot_count: usize,
    pub delta_count: usize,
    pub latest_snapshot_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DriveConnectionStatus {
    pub connected: bool,
    pub has_client_credentials: bool,
    pub client_id: Option<String>,
    pub auto_sync_enabled: bool,
    pub last_sync_at: Option<String>,
    pub last_sync_status: Option<String>,
    pub last_sync_error: Option<String>,
    pub last_sync_report: Option<CloudSyncReport>,
    pub remote_delta_count: usize,
    pub vault_initialized: bool,
    pub vault_unlocked: bool,
    pub vault_id: Option<String>,
    pub using_keyring_fallback: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct ProviderSyncMetadata {
    pub last_sync_at: Option<String>,
    pub last_sync_status: Option<String>,
    pub last_sync_error: Option<String>,
    pub last_sync_report: Option<CloudSyncReport>,
    pub remote_delta_count: usize,
}

fn optional_string(value: Option<JsonValue>) -> Option<String> {
    value.and_then(|item| item.as_str().map(str::to_string))
}

pub(crate) fn read_provider_metadata(
    connection: &rusqlite::Connection,
    provider: SyncProviderKind,
) -> Result<ProviderSyncMetadata, String> {
    let last_sync_at = optional_string(config::read_local_value(
        connection,
        &config::last_sync_at_key(provider),
    )?);
    let last_sync_status = optional_string(config::read_local_value(
        connection,
        &config::last_sync_status_key(provider),
    )?);
    let last_sync_error = optional_string(config::read_local_value(
        connection,
        &config::last_sync_error_key(provider),
    )?);
    let last_sync_report =
        config::read_local_value(connection, &config::last_sync_report_key(provider))?
            .and_then(|value| serde_json::from_value::<CloudSyncReport>(value).ok());
    let remote_delta_count =
        config::read_local_value(connection, &config::remote_delta_count_key(provider))?
            .and_then(|value| value.as_u64())
            .unwrap_or(0) as usize;
    Ok(ProviderSyncMetadata {
        last_sync_at,
        last_sync_status,
        last_sync_error,
        last_sync_report,
        remote_delta_count,
    })
}

pub(crate) fn connection_status(state: &DbState) -> Result<DriveConnectionStatus, String> {
    let vault: VaultStatus = vault_commands::vault_status_impl(state)?;
    let creds = oauth::load_client_credentials(state.secret_store())?;
    let tokens = oauth::load_tokens(state.secret_store())?;
    let (auto_sync_enabled, meta) = {
        let connection = state.lock()?;
        let auto_sync_enabled = config::read_local_value(&connection, config::KEY_AUTO_SYNC)?
            .and_then(|value| value.as_bool())
            .unwrap_or(false);
        let meta = read_provider_metadata(&connection, SyncProviderKind::GoogleDrive)?;
        (auto_sync_enabled, meta)
    };
    Ok(DriveConnectionStatus {
        connected: tokens.is_some(),
        has_client_credentials: creds.is_some(),
        client_id: creds.map(|(client_id, _)| client_id),
        auto_sync_enabled,
        last_sync_at: meta.last_sync_at,
        last_sync_status: meta.last_sync_status,
        last_sync_error: meta.last_sync_error,
        last_sync_report: meta.last_sync_report,
        remote_delta_count: meta.remote_delta_count,
        vault_initialized: vault.initialized,
        vault_unlocked: vault.unlocked,
        vault_id: vault.vault_id,
        using_keyring_fallback: vault.using_keyring_fallback,
    })
}

pub(crate) fn set_auto_sync(state: &DbState, enabled: bool) -> Result<DriveConnectionStatus, String> {
    {
        let connection = state.lock()?;
        config::write_local_value(
            &connection,
            config::KEY_AUTO_SYNC,
            &JsonValue::Bool(enabled),
        )?;
    }
    connection_status(state)
}

pub(crate) fn disconnect(state: &DbState) -> Result<DriveConnectionStatus, String> {
    let store = state.secret_store();
    store.delete_secret(oauth::DRIVE_TOKENS_KEY)?;
    store.delete_secret(oauth::DRIVE_CLIENT_SECRET_KEY)?;
    store.delete_secret(oauth::DRIVE_CLIENT_ID_KEY)?;
    {
        let connection = state.lock()?;
        config::write_local_value(
            &connection,
            config::KEY_AUTO_SYNC,
            &JsonValue::Bool(false),
        )?;
        config::clear_provider_sync_metadata(&connection, SyncProviderKind::GoogleDrive)?;
    }
    connection_status(state)
}

fn write_report_metadata_for_provider(
    state: &DbState,
    provider: SyncProviderKind,
    report: &CloudSyncReport,
) -> Result<(), String> {
    let connection = state.lock()?;
    config::write_local_value(
        &connection,
        &config::last_sync_status_key(provider),
        &JsonValue::String(report.status.clone()),
    )?;
    let report_value = serde_json::to_value(report)
        .map_err(|error| format!("Failed to serialize cloud sync report: {error}"))?;
    config::write_local_value(
        &connection,
        &config::last_sync_report_key(provider),
        &report_value,
    )?;
    config::write_local_value(
        &connection,
        &config::remote_delta_count_key(provider),
        &serde_json::json!(report.remote_delta_count),
    )?;
    if report.status == DRIVE_SYNCED {
        config::write_local_value(
            &connection,
            &config::last_sync_at_key(provider),
            &JsonValue::String(report.completed_at.clone()),
        )?;
        config::write_local_value(
            &connection,
            &config::last_sync_error_key(provider),
            &JsonValue::Null,
        )?;
    }
    Ok(())
}

pub(crate) fn record_sync_failure_for_provider(
    state: &DbState,
    provider: SyncProviderKind,
    message: &str,
) -> Result<(), String> {
    let connection = state.lock()?;
    config::write_local_value(
        &connection,
        &config::last_sync_status_key(provider),
        &JsonValue::String(DRIVE_SYNC_FAILED.to_string()),
    )?;
    config::write_local_value(
        &connection,
        &config::last_sync_error_key(provider),
        &JsonValue::String(message.to_string()),
    )?;
    Ok(())
}

pub(crate) fn record_sync_failure(state: &DbState, message: &str) -> Result<(), String> {
    record_sync_failure_for_provider(state, SyncProviderKind::GoogleDrive, message)
}

fn finish_report(
    state: &DbState,
    provider: SyncProviderKind,
    mut report: CloudSyncReport,
) -> Result<CloudSyncReport, String> {
    report.completed_at = hlc::now_iso();
    write_report_metadata_for_provider(state, provider, &report)?;
    Ok(report)
}

pub(crate) async fn access_token_for_state(
    state: &DbState,
    http: &reqwest::Client,
) -> Result<(String, String, Option<String>), String> {
    let tokens = oauth::load_tokens(state.secret_store())?
        .ok_or_else(|| "Google Drive is not connected".to_string())?;
    let (client_id, client_secret) = oauth::load_client_credentials(state.secret_store())?
        .ok_or_else(|| "Google OAuth client credentials are missing".to_string())?;
    let access_token = if !tokens.access_token.trim().is_empty()
        && !tokens.is_expiring(oauth::now_epoch_secs())
    {
        tokens.access_token
    } else {
        let refresh_token = tokens
            .refresh_token
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "Google Drive session expired; reconnect Google Drive".to_string())?;
        let refreshed = oauth::refresh_access_token(
            http,
            &client_id,
            client_secret.as_deref(),
            &refresh_token,
        )
        .await?;
        oauth::save_tokens(state.secret_store(), &refreshed)?;
        refreshed.access_token
    };
    Ok((access_token, client_id, client_secret))
}

pub(crate) async fn inspect_remote_vault_with_backend(
    state: &DbState,
    backend: &dyn SyncStorageBackend,
) -> Result<RemoteVaultInspection, String> {
    let provider = backend.provider_kind();
    let files = backend.list_files().await?;
    let remote_vault_file = files
        .iter()
        .find(|file| file.name == compaction::VAULT_FILENAME)
        .cloned();
    let remote_header = if let Some(file) = &remote_vault_file {
        let bytes = backend.download_file(&file.id).await?;
        Some(
            serde_json::from_slice::<VaultHeader>(&bytes)
                .map_err(|error| format!("Remote vault.json is invalid: {error}"))?,
        )
    } else {
        None
    };
    let names: Vec<String> = files.iter().map(|file| file.name.clone()).collect();
    let (snapshots, deltas) = compaction::classify_remote_files(&names);
    {
        let connection = state.lock()?;
        config::write_local_value(
            &connection,
            &config::remote_delta_count_key(provider),
            &serde_json::json!(deltas.len()),
        )?;
    }
    Ok(RemoteVaultInspection {
        connected: true,
        remote_header,
        snapshot_count: snapshots.len(),
        delta_count: deltas.len(),
        latest_snapshot_name: snapshots.last().map(|file| file.name.clone()),
    })
}

/// Backward-compatible Stage 3C-2 wrapper for Google Drive tests/callers.
#[cfg(test)]
#[allow(dead_code)]
pub(crate) async fn inspect_remote_vault<C: SyncStorageBackend>(
    state: &DbState,
    client: &C,
    http: &reqwest::Client,
) -> Result<RemoteVaultInspection, String> {
    if client.provider_kind() == SyncProviderKind::GoogleDrive {
        let _ = access_token_for_state(state, http).await?;
    }
    inspect_remote_vault_with_backend(state, client).await
}

fn decrypt_envelope(
    dek: &[u8; 32],
    header: &VaultHeader,
    bytes: &[u8],
    expected: PayloadKind,
) -> Result<Vec<u8>, String> {
    let envelope: EncryptedEnvelope = serde_json::from_slice(bytes)
        .map_err(|error| format!("Remote encrypted file is invalid: {error}"))?;
    if envelope.kind != expected {
        return Err(format!(
            "Remote encrypted file is a {} payload, expected {}",
            envelope.kind.as_str(),
            expected.as_str()
        ));
    }
    if envelope.vault_id != header.vault_id {
        return Err("Remote encrypted file belongs to a different vault".to_string());
    }
    crypto::decrypt_payload(dek, &envelope)
}

fn write_applied_to_connection(
    connection: &rusqlite::Connection,
    provider: SyncProviderKind,
    applied: &BTreeSet<String>,
) -> Result<(), String> {
    let ids: Vec<String> = applied.iter().cloned().collect();
    config::write_applied_file_ids_for_provider(connection, provider, &ids)
}

fn is_sync_data_file(file: &RemoteSyncFile) -> bool {
    (file.name.starts_with("snapshot_") || file.name.starts_with("delta_"))
        && file.name.ends_with(".herta.enc")
}

async fn sync_unlocked(
    state: &DbState,
    backend: &dyn SyncStorageBackend,
    header: &VaultHeader,
    dek: &Zeroizing<[u8; 32]>,
    initial_files: Vec<RemoteSyncFile>,
    force_compact: bool,
) -> Result<CloudSyncReport, String> {
    let provider = backend.provider_kind();
    let mut report = CloudSyncReport::new(DRIVE_SYNCED);
    let mut applied: BTreeSet<String> = {
        let connection = state.lock()?;
        config::read_applied_file_ids_for_provider(&connection, provider)?
    }
    .into_iter()
    .collect();
    let initial_names: Vec<String> = initial_files.iter().map(|file| file.name.clone()).collect();
    let (snapshots, deltas) = compaction::classify_remote_files(&initial_names);
    let had_remote_data = !snapshots.is_empty() || !deltas.is_empty();
    let files_by_name: BTreeMap<String, RemoteSyncFile> = initial_files
        .iter()
        .cloned()
        .map(|file| (file.name.clone(), file))
        .collect();
    let mut superseded_ids: BTreeSet<String> = initial_files
        .iter()
        .filter(|file| is_sync_data_file(file))
        .map(|file| file.id.clone())
        .collect();

    let latest_snapshot = snapshots.last().cloned();
    if let Some(latest) = &latest_snapshot {
        let snapshot_file = files_by_name
            .get(&latest.name)
            .cloned()
            .ok_or_else(|| format!("Remote snapshot '{}' disappeared", latest.name))?;
        if !applied.contains(&snapshot_file.id) {
            let bytes = backend.download_file(&snapshot_file.id).await?;
            let plaintext = decrypt_envelope(dek, header, &bytes, PayloadKind::Snapshot)?;
            let packet: SyncSnapshotPacket = serde_json::from_slice(&plaintext)
                .map_err(|error| format!("Decrypted snapshot packet is invalid: {error}"))?;
            let apply_report = {
                let connection = state.lock()?;
                let apply_report = snapshot::apply_snapshot(&connection, &packet)?;
                applied.insert(snapshot_file.id.clone());
                write_applied_to_connection(&connection, provider, &applied)?;
                apply_report
            };
            report.downloaded_snapshots += 1;
            report.applied_ops += apply_report.applied_count;
            report.skipped_ops += apply_report.skipped_count;
            report.conflicts_opened += apply_report.conflicts_opened;
        }
    }

    for delta in &deltas {
        let Some(file) = files_by_name.get(&delta.name).cloned() else {
            continue;
        };
        if applied.contains(&file.id) {
            continue;
        }
        let bytes = backend.download_file(&file.id).await?;
        let plaintext = decrypt_envelope(dek, header, &bytes, PayloadKind::Delta)?;
        let packet: SyncDeltaPacket = serde_json::from_slice(&plaintext)
            .map_err(|error| format!("Decrypted delta packet is invalid: {error}"))?;
        let delta_report = {
            let connection = state.lock()?;
            let delta_report = engine::apply_delta(&connection, &packet)?;
            applied.insert(file.id.clone());
            write_applied_to_connection(&connection, provider, &applied)?;
            delta_report
        };
        report.downloaded_deltas += 1;
        report.applied_ops += delta_report.applied_count;
        report.skipped_ops += delta_report.skipped_count;
        report.conflicts_opened += delta_report.conflicts_opened;
    }

    // Bootstrap the remote vault with a full encrypted snapshot when no data files exist yet.
    if !had_remote_data {
        let (included_op_ids, envelope, filename) = {
            let connection = state.lock()?;
            let packet = snapshot::export_snapshot(&connection)?;
            let plaintext = serde_json::to_vec(&packet)
                .map_err(|error| format!("Failed to serialize snapshot packet: {error}"))?;
            let envelope = crypto::encrypt_payload(
                dek,
                PayloadKind::Snapshot,
                &header.vault_id,
                &plaintext,
            )?;
            let filename = compaction::snapshot_filename(&packet.created_at, &packet.snapshot_id);
            (packet.included_op_ids, envelope, filename)
        };
        let bytes = serde_json::to_vec(&envelope)
            .map_err(|error| format!("Failed to serialize encrypted snapshot: {error}"))?;
        let uploaded = backend
            .upload_file(&filename, "application/octet-stream", bytes)
            .await?;
        {
            let connection = state.lock()?;
            if !included_op_ids.is_empty() {
                engine::mark_delta_synced(&connection, included_op_ids.iter().map(String::as_str))?;
            }
            applied.insert(uploaded.id.clone());
            superseded_ids.insert(uploaded.id.clone());
            write_applied_to_connection(&connection, provider, &applied)?;
        }
        report.uploaded_snapshots += 1;
    }

    // Push local unsynced ops as an encrypted delta. Mark synced only after upload succeeds.
    let pending = {
        let connection = state.lock()?;
        match engine::export_delta(&connection, false)? {
            Some(packet) => {
                let plaintext = serde_json::to_vec(&packet)
                    .map_err(|error| format!("Failed to serialize delta packet: {error}"))?;
                let envelope = crypto::encrypt_payload(
                    dek,
                    PayloadKind::Delta,
                    &header.vault_id,
                    &plaintext,
                )?;
                let filename = compaction::delta_filename(
                    &packet.created_at,
                    &packet.source_device_id,
                    &packet.packet_id,
                );
                Some((packet, envelope, filename))
            }
            None => None,
        }
    };
    if let Some((packet, envelope, filename)) = pending {
        let bytes = serde_json::to_vec(&envelope)
            .map_err(|error| format!("Failed to serialize encrypted delta: {error}"))?;
        let uploaded = backend
            .upload_file(&filename, "application/octet-stream", bytes)
            .await?;
        let op_ids: Vec<String> = packet.ops.iter().map(|op| op.op_id.clone()).collect();
        {
            let connection = state.lock()?;
            engine::mark_delta_synced(&connection, op_ids.iter().map(String::as_str))?;
            applied.insert(uploaded.id.clone());
            superseded_ids.insert(uploaded.id.clone());
            write_applied_to_connection(&connection, provider, &applied)?;
        }
        report.uploaded_deltas += 1;
    }

    let files_after_push = backend.list_files().await?;
    let names_after_push: Vec<String> = files_after_push.iter().map(|file| file.name.clone()).collect();
    let plan = compaction::plan_compaction_default(&names_after_push);
    let mut final_delta_count = plan.delta_count;
    let should_compact = plan.should_compact || (force_compact && plan.delta_count > 0);

    if should_compact {
        let (included_op_ids, envelope, filename) = {
            let connection = state.lock()?;
            let packet = snapshot::export_snapshot(&connection)?;
            let plaintext = serde_json::to_vec(&packet)
                .map_err(|error| format!("Failed to serialize snapshot packet: {error}"))?;
            let envelope = crypto::encrypt_payload(
                dek,
                PayloadKind::Snapshot,
                &header.vault_id,
                &plaintext,
            )?;
            let filename = compaction::snapshot_filename(&packet.created_at, &packet.snapshot_id);
            (packet.included_op_ids, envelope, filename)
        };
        let bytes = serde_json::to_vec(&envelope)
            .map_err(|error| format!("Failed to serialize encrypted snapshot: {error}"))?;
        let uploaded = backend
            .upload_file(&filename, "application/octet-stream", bytes)
            .await?;
        let verify_files = backend.list_files().await?;
        let verified = verify_files
            .iter()
            .any(|file| file.id == uploaded.id && file.name == filename);
        if !verified {
            return Err(
                "Compaction snapshot upload could not be verified; old remote files were kept"
                    .to_string(),
            );
        }
        {
            let connection = state.lock()?;
            if !included_op_ids.is_empty() {
                engine::mark_delta_synced(&connection, included_op_ids.iter().map(String::as_str))?;
            }
            applied.insert(uploaded.id.clone());
            write_applied_to_connection(&connection, provider, &applied)?;
        }
        report.uploaded_snapshots += 1;
        report.compacted = true;

        let mut deleted_ids: BTreeSet<String> = BTreeSet::new();
        for old in verify_files.iter() {
            if old.id == uploaded.id || !superseded_ids.contains(&old.id) {
                continue;
            }
            match backend.delete_file(&old.id).await {
                Ok(()) => {
                    deleted_ids.insert(old.id.clone());
                    report.deleted_files += 1;
                }
                Err(error) => {
                    report.warnings.push(format!(
                        "Could not delete superseded remote file '{}': {}",
                        old.name, error
                    ));
                }
            }
        }
        let remaining: Vec<String> = verify_files
            .into_iter()
            .filter(|file| !deleted_ids.contains(&file.id))
            .map(|file| file.name)
            .collect();
        let (_, remaining_deltas) = compaction::classify_remote_files(&remaining);
        final_delta_count = remaining_deltas.len();
    }

    report.remote_delta_count = final_delta_count;
    report.open_conflict_count = {
        let connection = state.lock()?;
        engine::list_conflicts(&connection, Some("OPEN"))?.len()
    };
    finish_report(state, provider, report)
}

/// Run a full pull -> apply -> push -> compact sync cycle against any `SyncStorageBackend`.
/// Any transport or engine failure is recorded locally and leaves pending ops unsynced.
pub(crate) async fn sync_now_with_backend(
    state: &DbState,
    backend: &dyn SyncStorageBackend,
    force_compact: bool,
) -> Result<CloudSyncReport, String> {
    let provider = backend.provider_kind();
    match sync_now_with_backend_inner(state, backend, force_compact).await {
        Ok(report) => Ok(report),
        Err(error) => {
            let _ = record_sync_failure_for_provider(state, provider, &error);
            Err(error)
        }
    }
}

/// Backward-compatible Stage 3C-2 wrapper for Google Drive tests/callers.
#[cfg(test)]
pub(crate) async fn sync_now_with_client<C: SyncStorageBackend>(
    state: &DbState,
    client: &C,
    http: &reqwest::Client,
) -> Result<CloudSyncReport, String> {
    if client.provider_kind() == SyncProviderKind::GoogleDrive {
        if let Err(error) = access_token_for_state(state, http).await {
            let _ = record_sync_failure_for_provider(state, SyncProviderKind::GoogleDrive, &error);
            return Err(error);
        }
    }
    sync_now_with_backend(state, client, false).await
}

async fn sync_now_with_backend_inner(
    state: &DbState,
    backend: &dyn SyncStorageBackend,
    force_compact: bool,
) -> Result<CloudSyncReport, String> {
    let provider = backend.provider_kind();
    let local_header = vault_commands::read_header(state)?;
    let remote_files = backend.list_files().await?;
    let remote_vault_file = remote_files
        .iter()
        .find(|file| file.name == compaction::VAULT_FILENAME)
        .cloned();
    let remote_header = if let Some(file) = &remote_vault_file {
        let bytes = backend.download_file(&file.id).await?;
        Some(
            serde_json::from_slice::<VaultHeader>(&bytes)
                .map_err(|error| format!("Remote vault.json is invalid: {error}"))?,
        )
    } else {
        None
    };
    let remote_names: Vec<String> = remote_files.iter().map(|file| file.name.clone()).collect();
    let (_, remote_deltas) = compaction::classify_remote_files(&remote_names);

    if local_header.is_none() && remote_header.is_none() {
        let mut report = CloudSyncReport::new(DRIVE_NEEDS_VAULT_SETUP);
        report.remote_delta_count = remote_deltas.len();
        return finish_report(state, provider, report);
    }
    if local_header.is_none() {
        let mut report = CloudSyncReport::new(DRIVE_NEEDS_VAULT_UNLOCK);
        report.remote_header = remote_header;
        report.remote_delta_count = remote_deltas.len();
        return finish_report(state, provider, report);
    }
    if let Some(remote) = &remote_header {
        if local_header.as_ref().map(|header| header.vault_id.as_str())
            != Some(remote.vault_id.as_str())
        {
            let mut report = CloudSyncReport::new(DRIVE_NEEDS_VAULT_UNLOCK);
            report.remote_header = remote_header;
            report.remote_delta_count = remote_deltas.len();
            return finish_report(state, provider, report);
        }
    }
    let local_header = local_header.expect("local header checked");
    let (header, dek) = match vault_commands::vault_material(state) {
        Ok(material) => material,
        Err(error) if error.to_ascii_lowercase().contains("locked") => {
            let mut report = CloudSyncReport::new(DRIVE_VAULT_LOCKED);
            report.remote_header = remote_header.or(Some(local_header));
            report.remote_delta_count = remote_deltas.len();
            return finish_report(state, provider, report);
        }
        Err(error) => return Err(error),
    };

    if remote_header.is_none() {
        let bytes = serde_json::to_vec(&header)
            .map_err(|error| format!("Failed to serialize vault header: {error}"))?;
        backend
            .upload_file(compaction::VAULT_FILENAME, "application/json", bytes)
            .await?;
    }

    sync_unlocked(state, backend, &header, &dek, remote_files, force_compact).await
}
