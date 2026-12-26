//! Stage 3D-1 generalized multi-provider sync Tauri commands + native folder picker.

use serde::{Deserialize, Serialize};
use tauri::{Manager, State};
#[cfg(desktop)]
use tauri_plugin_dialog::DialogExt;

use crate::db::vault_commands::{self, VaultStatus};
use crate::db::DbState;
use crate::drive::backend::{SyncProviderKind, SyncStorageBackend};
use crate::drive::client::{build_http_client, GoogleDriveBackend};
use crate::drive::config;
use crate::drive::firebase::{self, FirebaseConfig, FirebaseStorageBackend};
use crate::drive::local_folder::{self, LocalFolderBackend, SyncthingConfig};
use crate::drive::oauth;
use crate::drive::orchestrator::{
    self, CloudSyncReport, RemoteVaultInspection,
};
use crate::drive::supabase::{self, SupabaseConfig, SupabaseStorageBackend};
use crate::drive::{DriveSyncGuard, DriveSyncState, DRIVE_BUSY_ERROR};
use crate::sync::engine;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncthingProviderStatus {
    pub configured: bool,
    pub folder_path: Option<String>,
    pub last_sync_at: Option<String>,
    pub last_sync_status: Option<String>,
    pub last_sync_error: Option<String>,
    pub remote_delta_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SupabaseProviderStatus {
    pub configured: bool,
    pub project_url: Option<String>,
    pub bucket: Option<String>,
    pub prefix: Option<String>,
    pub has_api_key: bool,
    pub last_sync_at: Option<String>,
    pub last_sync_status: Option<String>,
    pub last_sync_error: Option<String>,
    pub remote_delta_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FirebaseProviderStatus {
    pub configured: bool,
    pub bucket: Option<String>,
    pub prefix: Option<String>,
    pub email: Option<String>,
    pub has_web_api_key: bool,
    pub has_session: bool,
    pub last_sync_at: Option<String>,
    pub last_sync_status: Option<String>,
    pub last_sync_error: Option<String>,
    pub remote_delta_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GoogleDriveProviderStatus {
    pub configured: bool,
    pub connected: bool,
    pub has_client_credentials: bool,
    pub client_id: Option<String>,
    pub last_sync_at: Option<String>,
    pub last_sync_status: Option<String>,
    pub last_sync_error: Option<String>,
    pub remote_delta_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MultiProviderSyncStatus {
    pub active_provider: SyncProviderKind,
    pub auto_sync_enabled: bool,
    pub syncthing: SyncthingProviderStatus,
    pub supabase: SupabaseProviderStatus,
    pub firebase: FirebaseProviderStatus,
    pub google_drive: GoogleDriveProviderStatus,
    pub vault_initialized: bool,
    pub vault_unlocked: bool,
    pub vault_id: Option<String>,
    pub using_keyring_fallback: bool,
    pub last_sync_at: Option<String>,
    pub last_sync_status: Option<String>,
    pub last_sync_error: Option<String>,
    pub last_sync_report: Option<CloudSyncReport>,
    pub remote_delta_count: usize,
    pub open_conflict_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConnectionTestResult {
    pub provider: SyncProviderKind,
    pub ok: bool,
    pub message: String,
    pub remote_file_count: usize,
}

fn begin<'a>(guard: &'a DriveSyncState) -> Result<DriveSyncGuard<'a>, String> {
    guard.try_begin().ok_or_else(|| DRIVE_BUSY_ERROR.to_string())
}

pub(crate) fn multi_provider_status_impl(state: &DbState) -> Result<MultiProviderSyncStatus, String> {
    let active_provider = config::get_active_provider(state)?;
    let vault: VaultStatus = vault_commands::vault_status_impl(state)?;
    let store = state.secret_store();

    let supabase_has_api_key = supabase::load_api_key(store)?.is_some();
    let firebase_secrets = firebase::load_secrets(store)?;
    let firebase_has_web_api_key = firebase_secrets
        .as_ref()
        .map(|s| !s.web_api_key.trim().is_empty())
        .unwrap_or(false);
    let firebase_has_session = firebase_secrets
        .as_ref()
        .map(|s| {
            s.refresh_token
                .as_deref()
                .map(|t| !t.trim().is_empty())
                .unwrap_or(false)
                || s.id_token
                    .as_deref()
                    .map(|t| !t.trim().is_empty())
                    .unwrap_or(false)
        })
        .unwrap_or(false);
    let drive_creds = oauth::load_client_credentials(store)?;
    let drive_tokens = oauth::load_tokens(store)?;

    let (
        auto_sync_enabled,
        syncthing_cfg,
        supabase_cfg,
        firebase_cfg,
        syncthing_meta,
        supabase_meta,
        firebase_meta,
        drive_meta,
        open_conflict_count,
    ) = {
        let connection = state.lock()?;
        let auto_sync_enabled = config::read_local_value(&connection, config::KEY_AUTO_SYNC)?
            .and_then(|value| value.as_bool())
            .unwrap_or(false);
        let syncthing_cfg = local_folder::load_config(&connection)?;
        let supabase_cfg = supabase::load_config(&connection)?;
        let firebase_cfg = firebase::load_config(&connection)?;
        let syncthing_meta =
            orchestrator::read_provider_metadata(&connection, SyncProviderKind::Syncthing)?;
        let supabase_meta =
            orchestrator::read_provider_metadata(&connection, SyncProviderKind::Supabase)?;
        let firebase_meta =
            orchestrator::read_provider_metadata(&connection, SyncProviderKind::Firebase)?;
        let drive_meta =
            orchestrator::read_provider_metadata(&connection, SyncProviderKind::GoogleDrive)?;
        let open_conflict_count = engine::list_conflicts(&connection, Some("OPEN"))?.len();
        (
            auto_sync_enabled,
            syncthing_cfg,
            supabase_cfg,
            firebase_cfg,
            syncthing_meta,
            supabase_meta,
            firebase_meta,
            drive_meta,
            open_conflict_count,
        )
    };

    let active_meta = match active_provider {
        SyncProviderKind::Syncthing => &syncthing_meta,
        SyncProviderKind::Supabase => &supabase_meta,
        SyncProviderKind::Firebase => &firebase_meta,
        SyncProviderKind::GoogleDrive => &drive_meta,
    };

    let syncthing = SyncthingProviderStatus {
        configured: syncthing_cfg.is_some(),
        folder_path: syncthing_cfg.map(|cfg| cfg.folder_path),
        last_sync_at: syncthing_meta.last_sync_at.clone(),
        last_sync_status: syncthing_meta.last_sync_status.clone(),
        last_sync_error: syncthing_meta.last_sync_error.clone(),
        remote_delta_count: syncthing_meta.remote_delta_count,
    };

    let supabase = SupabaseProviderStatus {
        configured: supabase_cfg.is_some() && supabase_has_api_key,
        project_url: supabase_cfg.as_ref().map(|cfg| cfg.project_url.clone()),
        bucket: supabase_cfg.as_ref().map(|cfg| cfg.bucket.clone()),
        prefix: supabase_cfg.and_then(|cfg| cfg.prefix),
        has_api_key: supabase_has_api_key,
        last_sync_at: supabase_meta.last_sync_at.clone(),
        last_sync_status: supabase_meta.last_sync_status.clone(),
        last_sync_error: supabase_meta.last_sync_error.clone(),
        remote_delta_count: supabase_meta.remote_delta_count,
    };

    let firebase = FirebaseProviderStatus {
        configured: firebase_cfg.is_some() && firebase_has_web_api_key && firebase_has_session,
        bucket: firebase_cfg.as_ref().map(|cfg| cfg.bucket.clone()),
        prefix: firebase_cfg.as_ref().and_then(|cfg| cfg.prefix.clone()),
        email: firebase_cfg.map(|cfg| cfg.email),
        has_web_api_key: firebase_has_web_api_key,
        has_session: firebase_has_session,
        last_sync_at: firebase_meta.last_sync_at.clone(),
        last_sync_status: firebase_meta.last_sync_status.clone(),
        last_sync_error: firebase_meta.last_sync_error.clone(),
        remote_delta_count: firebase_meta.remote_delta_count,
    };

    let google_drive = GoogleDriveProviderStatus {
        configured: drive_tokens.is_some() && drive_creds.is_some(),
        connected: drive_tokens.is_some(),
        has_client_credentials: drive_creds.is_some(),
        client_id: drive_creds.map(|(client_id, _)| client_id),
        last_sync_at: drive_meta.last_sync_at.clone(),
        last_sync_status: drive_meta.last_sync_status.clone(),
        last_sync_error: drive_meta.last_sync_error.clone(),
        remote_delta_count: drive_meta.remote_delta_count,
    };

    Ok(MultiProviderSyncStatus {
        active_provider,
        auto_sync_enabled,
        syncthing,
        supabase,
        firebase,
        google_drive,
        vault_initialized: vault.initialized,
        vault_unlocked: vault.unlocked,
        vault_id: vault.vault_id,
        using_keyring_fallback: vault.using_keyring_fallback,
        last_sync_at: active_meta.last_sync_at.clone(),
        last_sync_status: active_meta.last_sync_status.clone(),
        last_sync_error: active_meta.last_sync_error.clone(),
        last_sync_report: active_meta.last_sync_report.clone(),
        remote_delta_count: active_meta.remote_delta_count,
        open_conflict_count,
    })
}

async fn build_backend_for_provider(
    state: &DbState,
    provider: SyncProviderKind,
) -> Result<Box<dyn SyncStorageBackend>, String> {
    match provider {
        SyncProviderKind::Syncthing => {
            let cfg = {
                let connection = state.lock()?;
                local_folder::load_config(&connection)?
            }
            .ok_or_else(|| "Syncthing sync folder is not configured".to_string())?;
            Ok(Box::new(LocalFolderBackend::new(cfg.folder_path)))
        }
        SyncProviderKind::Supabase => {
            let cfg = {
                let connection = state.lock()?;
                supabase::load_config(&connection)?
            }
            .ok_or_else(|| "Supabase Storage is not configured".to_string())?;
            let api_key = supabase::load_api_key(state.secret_store())?
                .ok_or_else(|| "Supabase API key is missing".to_string())?;
            let http = build_http_client()?;
            Ok(Box::new(SupabaseStorageBackend::new(http, cfg, api_key)))
        }
        SyncProviderKind::Firebase => {
            let cfg = {
                let connection = state.lock()?;
                firebase::load_config(&connection)?
            }
            .ok_or_else(|| "Firebase Cloud Storage is not configured".to_string())?;
            let http = build_http_client()?;
            Ok(Box::new(FirebaseStorageBackend::new(
                http,
                cfg,
                state.secret_store_arc(),
            )))
        }
        SyncProviderKind::GoogleDrive => {
            let http = build_http_client()?;
            let (access_token, _, _) = orchestrator::access_token_for_state(state, &http).await?;
            Ok(Box::new(GoogleDriveBackend::new(http, access_token)))
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlatformSyncInfo {
    pub os: String,
    pub is_mobile: bool,
    pub supports_folder_picker: bool,
    pub default_sync_dir: Option<String>,
    pub app_data_sync_dir: Option<String>,
}

#[tauri::command]
pub fn sync_platform_info(app: tauri::AppHandle) -> PlatformSyncInfo {
    let app_data_sync_dir = app
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("sync").to_string_lossy().into_owned());
    #[cfg(target_os = "android")]
    let default_sync_dir = Some("/storage/emulated/0/Documents/HerTa-Sync".to_string());
    #[cfg(not(target_os = "android"))]
    let default_sync_dir = None;

    PlatformSyncInfo {
        os: std::env::consts::OS.to_string(),
        is_mobile: cfg!(mobile),
        supports_folder_picker: cfg!(desktop),
        default_sync_dir,
        app_data_sync_dir,
    }
}

#[tauri::command]
pub async fn sync_pick_folder(app: tauri::AppHandle) -> Result<Option<String>, String> {
    #[cfg(desktop)]
    {
        let (tx, rx) = tokio::sync::oneshot::channel::<Option<String>>();
        app.dialog().file().pick_folder(move |folder| {
            let resolved = folder.map(|file_path| {
                file_path
                    .into_path()
                    .map(|path| path.to_string_lossy().into_owned())
                    .unwrap_or_default()
            });
            let _ = tx.send(resolved.filter(|path| !path.is_empty()));
        });
        rx.await
            .map_err(|_| "Folder selection dialog did not complete".to_string())
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
        Err(
            "Native folder picker is unavailable on mobile. Enter a sync folder path manually or use the default sync directory."
                .to_string(),
        )
    }
}

#[tauri::command]
pub fn sync_get_status(state: State<'_, DbState>) -> Result<MultiProviderSyncStatus, String> {
    multi_provider_status_impl(state.inner())
}

#[tauri::command]
pub fn sync_set_provider(
    state: State<'_, DbState>,
    provider: SyncProviderKind,
) -> Result<MultiProviderSyncStatus, String> {
    config::set_active_provider(state.inner(), provider)?;
    multi_provider_status_impl(state.inner())
}

#[tauri::command]
pub fn sync_save_syncthing_config(
    state: State<'_, DbState>,
    folder_path: String,
) -> Result<MultiProviderSyncStatus, String> {
    let cfg = SyncthingConfig::normalized(&folder_path)?;
    {
        let connection = state.lock()?;
        local_folder::save_config(&connection, &cfg)?;
    }
    multi_provider_status_impl(state.inner())
}

#[tauri::command]
pub fn sync_save_supabase_config(
    state: State<'_, DbState>,
    project_url: String,
    bucket: String,
    prefix: Option<String>,
    api_key: Option<String>,
) -> Result<MultiProviderSyncStatus, String> {
    let cfg = SupabaseConfig::normalized(&project_url, &bucket, prefix.as_deref())?;
    let trimmed_key = api_key
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if let Some(key) = trimmed_key {
        supabase::save_api_key(state.secret_store(), key)?;
    } else if supabase::load_api_key(state.secret_store())?.is_none() {
        return Err("Supabase API key is required".to_string());
    }
    {
        let connection = state.lock()?;
        supabase::save_config(&connection, &cfg)?;
    }
    multi_provider_status_impl(state.inner())
}

#[tauri::command]
pub async fn sync_save_firebase_config(
    state: State<'_, DbState>,
    bucket: String,
    prefix: Option<String>,
    web_api_key: Option<String>,
    email: String,
    password: Option<String>,
) -> Result<MultiProviderSyncStatus, String> {
    let cfg = FirebaseConfig::normalized(&bucket, prefix.as_deref(), &email)?;
    let existing_secrets = firebase::load_secrets(state.secret_store())?;
    let existing_config = {
        let connection = state.lock()?;
        firebase::load_config(&connection)?
    };
    let effective_web_api_key = web_api_key
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or_else(|| existing_secrets.as_ref().map(|s| s.web_api_key.clone()))
        .ok_or_else(|| "Firebase Web API key is required".to_string())?;

    let trimmed_password = password
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());

    if let Some(pw) = trimmed_password {
        let http = build_http_client()?;
        let secrets = firebase::sign_in_with_password(
            &http,
            firebase::DEFAULT_AUTH_BASE_URL,
            &effective_web_api_key,
            &cfg.email,
            pw,
        )
        .await?;
        firebase::save_secrets(state.secret_store(), &secrets)?;
    } else {
        let same_email = existing_config
            .as_ref()
            .map(|old| old.email.eq_ignore_ascii_case(&cfg.email))
            .unwrap_or(false);
        let has_refresh = existing_secrets
            .as_ref()
            .and_then(|s| s.refresh_token.as_deref())
            .map(|t| !t.trim().is_empty())
            .unwrap_or(false);
        if same_email && has_refresh {
            if let Some(mut secrets) = existing_secrets {
                secrets.web_api_key = effective_web_api_key;
                firebase::save_secrets(state.secret_store(), &secrets)?;
            }
        } else {
            return Err("Firebase password is required to sign in".to_string());
        }
    }

    {
        let connection = state.lock()?;
        firebase::save_config(&connection, &cfg)?;
    }
    multi_provider_status_impl(state.inner())
}

#[tauri::command]
pub fn sync_clear_provider_config(
    state: State<'_, DbState>,
    sync_state: State<'_, DriveSyncState>,
    provider: SyncProviderKind,
) -> Result<MultiProviderSyncStatus, String> {
    let _guard = begin(sync_state.inner())?;
    match provider {
        SyncProviderKind::Syncthing => {
            let connection = state.lock()?;
            local_folder::clear_config(&connection)?;
            config::clear_provider_sync_metadata(&connection, provider)?;
        }
        SyncProviderKind::Supabase => {
            let connection = state.lock()?;
            supabase::clear_config(&connection, state.secret_store())?;
            config::clear_provider_sync_metadata(&connection, provider)?;
        }
        SyncProviderKind::Firebase => {
            let connection = state.lock()?;
            firebase::clear_config(&connection, state.secret_store())?;
            config::clear_provider_sync_metadata(&connection, provider)?;
        }
        SyncProviderKind::GoogleDrive => {
            let _ = orchestrator::disconnect(state.inner())?;
        }
    }
    multi_provider_status_impl(state.inner())
}

#[tauri::command]
pub async fn sync_test_provider_connection(
    state: State<'_, DbState>,
    sync_state: State<'_, DriveSyncState>,
    provider: Option<SyncProviderKind>,
) -> Result<ProviderConnectionTestResult, String> {
    let _guard = begin(sync_state.inner())?;
    let target = match provider {
        Some(p) => p,
        None => config::get_active_provider(state.inner())?,
    };
    let count = match target {
        SyncProviderKind::Syncthing => {
            let cfg = {
                let connection = state.lock()?;
                local_folder::load_config(&connection)?
            }
            .ok_or_else(|| "Syncthing sync folder is not configured".to_string())?;
            LocalFolderBackend::new(cfg.folder_path).test_connection_sync()?
        }
        SyncProviderKind::Supabase => {
            let cfg = {
                let connection = state.lock()?;
                supabase::load_config(&connection)?
            }
            .ok_or_else(|| "Supabase Storage is not configured".to_string())?;
            let api_key = supabase::load_api_key(state.secret_store())?
                .ok_or_else(|| "Supabase API key is missing".to_string())?;
            let http = build_http_client()?;
            SupabaseStorageBackend::new(http, cfg, api_key)
                .test_connection()
                .await?
        }
        SyncProviderKind::Firebase => {
            let cfg = {
                let connection = state.lock()?;
                firebase::load_config(&connection)?
            }
            .ok_or_else(|| "Firebase Cloud Storage is not configured".to_string())?;
            let http = build_http_client()?;
            FirebaseStorageBackend::new(http, cfg, state.secret_store_arc())
                .test_connection()
                .await?
        }
        SyncProviderKind::GoogleDrive => {
            let backend = build_backend_for_provider(state.inner(), target).await?;
            backend.list_files().await?.len()
        }
    };
    Ok(ProviderConnectionTestResult {
        provider: target,
        ok: true,
        message: format!("Connected to {} ({count} sync files)", target.as_str()),
        remote_file_count: count,
    })
}

#[tauri::command]
pub async fn sync_inspect_remote_vault(
    state: State<'_, DbState>,
    sync_state: State<'_, DriveSyncState>,
    provider: Option<SyncProviderKind>,
) -> Result<RemoteVaultInspection, String> {
    let _guard = begin(sync_state.inner())?;
    let target = match provider {
        Some(p) => p,
        None => config::get_active_provider(state.inner())?,
    };
    let backend = build_backend_for_provider(state.inner(), target).await?;
    orchestrator::inspect_remote_vault_with_backend(state.inner(), backend.as_ref()).await
}

#[tauri::command]
pub async fn sync_run_now(
    state: State<'_, DbState>,
    sync_state: State<'_, DriveSyncState>,
    force_compact: bool,
) -> Result<CloudSyncReport, String> {
    let _guard = begin(sync_state.inner())?;
    let active = config::get_active_provider(state.inner())?;
    let backend = match build_backend_for_provider(state.inner(), active).await {
        Ok(backend) => backend,
        Err(error) => {
            let _ = orchestrator::record_sync_failure_for_provider(state.inner(), active, &error);
            return Err(error);
        }
    };
    orchestrator::sync_now_with_backend(state.inner(), backend.as_ref(), force_compact).await
}
