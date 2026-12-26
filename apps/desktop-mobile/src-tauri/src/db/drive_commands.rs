//! Stage 3C-2 Google Drive BYOK OAuth and cloud sync Tauri commands.

use tauri::State;

use crate::drive::client::{build_http_client, GoogleDriveClient};
use crate::drive::orchestrator::{
    self, CloudSyncReport, DriveConnectionStatus, RemoteVaultInspection,
};
use crate::drive::{oauth, DriveSyncState, DRIVE_BUSY_ERROR};
use crate::db::DbState;

fn begin<'a>(guard: &'a DriveSyncState) -> Result<crate::drive::DriveSyncGuard<'a>, String> {
    guard.try_begin().ok_or_else(|| DRIVE_BUSY_ERROR.to_string())
}

#[tauri::command]
pub fn drive_connection_status(
    state: State<'_, DbState>,
) -> Result<DriveConnectionStatus, String> {
    orchestrator::connection_status(state.inner())
}

#[tauri::command]
pub async fn drive_oauth_connect(
    state: State<'_, DbState>,
    sync_state: State<'_, DriveSyncState>,
    client_id: String,
    client_secret: Option<String>,
) -> Result<DriveConnectionStatus, String> {
    let _guard = begin(sync_state.inner())?;
    let client_id = client_id.trim().to_string();
    if client_id.is_empty() {
        return Err("Google OAuth client ID is required".to_string());
    }
    let client_secret = client_secret
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let http = build_http_client()?;
    let mut tokens = oauth::run_oauth_connect(
        &http,
        &client_id,
        client_secret.as_deref(),
        |url| {
            tauri_plugin_opener::open_url(url, None::<&str>)
                .map_err(|error| format!("Failed to open browser for Google sign-in: {error}"))
        },
    )
    .await?;
    if tokens
        .refresh_token
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .is_empty()
    {
        if let Some(previous) = oauth::load_tokens(state.secret_store())? {
            tokens.refresh_token = previous.refresh_token;
        }
    }
    oauth::save_client_credentials(
        state.secret_store(),
        &client_id,
        client_secret.as_deref(),
    )?;
    oauth::save_tokens(state.secret_store(), &tokens)?;
    orchestrator::connection_status(state.inner())
}

#[tauri::command]
pub fn drive_disconnect(
    state: State<'_, DbState>,
    sync_state: State<'_, DriveSyncState>,
) -> Result<DriveConnectionStatus, String> {
    let _guard = begin(sync_state.inner())?;
    orchestrator::disconnect(state.inner())
}

#[tauri::command]
pub fn drive_set_auto_sync(
    state: State<'_, DbState>,
    enabled: bool,
) -> Result<DriveConnectionStatus, String> {
    orchestrator::set_auto_sync(state.inner(), enabled)
}

#[tauri::command]
pub async fn drive_inspect_remote_vault(
    state: State<'_, DbState>,
    sync_state: State<'_, DriveSyncState>,
) -> Result<RemoteVaultInspection, String> {
    let _guard = begin(sync_state.inner())?;
    let http = build_http_client()?;
    let (access_token, _, _) = orchestrator::access_token_for_state(state.inner(), &http).await?;
    let client = GoogleDriveClient::new(http, access_token);
    orchestrator::inspect_remote_vault_with_backend(state.inner(), &client).await
}

#[tauri::command]
pub async fn drive_sync_now(
    state: State<'_, DbState>,
    sync_state: State<'_, DriveSyncState>,
) -> Result<CloudSyncReport, String> {
    let _guard = begin(sync_state.inner())?;
    let http = match build_http_client() {
        Ok(http) => http,
        Err(error) => {
            let _ = orchestrator::record_sync_failure(state.inner(), &error);
            return Err(error);
        }
    };
    let (access_token, _, _) = match orchestrator::access_token_for_state(state.inner(), &http).await
    {
        Ok(result) => result,
        Err(error) => {
            let _ = orchestrator::record_sync_failure(state.inner(), &error);
            return Err(error);
        }
    };
    let client = GoogleDriveClient::new(http, access_token);
    orchestrator::sync_now_with_backend(state.inner(), &client, false).await
}
