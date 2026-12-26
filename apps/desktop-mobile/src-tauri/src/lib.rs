mod crypto;
mod db;
mod drive;
mod plugins;
mod sync;

use db::drive_commands::{
    drive_connection_status, drive_disconnect, drive_inspect_remote_vault, drive_oauth_connect,
    drive_set_auto_sync, drive_sync_now,
};
use db::sync_commands::{
    sync_clear_provider_config, sync_get_status, sync_inspect_remote_vault, sync_pick_folder,
    sync_platform_info, sync_run_now, sync_save_firebase_config, sync_save_supabase_config,
    sync_save_syncthing_config, sync_set_provider, sync_test_provider_connection,
};
use db::commands::{
    db_apply_delta, db_commit_batch, db_export_delta, db_list_conflicts, db_load_snapshot,
    db_mark_ops_synced, db_reset_all, db_resolve_conflict,
};
use db::vault_commands::{
    db_apply_encrypted_delta, db_apply_encrypted_snapshot, db_export_encrypted_delta,
    db_export_encrypted_snapshot, vault_create, vault_lock, vault_status, vault_unlock_passphrase,
    vault_unlock_recovery_key,
};
use plugins::commands::{
    plugin_delete_secret, plugin_http_fetch, plugin_load_secret, plugin_save_secret,
};
use db::{connection, migrations, DbState};
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init());
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_dialog::init());

    builder
        .setup(|app| {
            let app_data_dir = app.path().app_data_dir().map_err(|error| {
                std::io::Error::new(
                    std::io::ErrorKind::Other,
                    format!("Failed to resolve app data directory: {error}"),
                )
            })?;
            let secrets_root = app
                .path()
                .app_local_data_dir()
                .unwrap_or_else(|_| app_data_dir.clone());
            let database_path = app_data_dir.join("herta.db");
            let mut opened = connection::open_file(&database_path)
                .map_err(|error| std::io::Error::new(std::io::ErrorKind::Other, error))?;
            migrations::run(&mut opened)
                .map_err(|error| std::io::Error::new(std::io::ErrorKind::Other, error))?;
            app.manage(DbState::new_with_data_dir(opened, &secrets_root));
            app.manage(drive::DriveSyncState::new());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            db_load_snapshot,
            db_commit_batch,
            db_reset_all,
            db_export_delta,
            db_mark_ops_synced,
            db_apply_delta,
            db_list_conflicts,
            db_resolve_conflict,
            vault_status,
            vault_create,
            vault_unlock_passphrase,
            vault_unlock_recovery_key,
            vault_lock,
            db_export_encrypted_delta,
            db_apply_encrypted_delta,
            db_export_encrypted_snapshot,
            db_apply_encrypted_snapshot,
            drive_connection_status,
            drive_oauth_connect,
            drive_disconnect,
            drive_inspect_remote_vault,
            drive_sync_now,
            drive_set_auto_sync,
            sync_pick_folder,
            sync_platform_info,
            sync_get_status,
            sync_set_provider,
            sync_save_syncthing_config,
            sync_save_supabase_config,
            sync_save_firebase_config,
            sync_clear_provider_config,
            sync_test_provider_connection,
            sync_inspect_remote_vault,
            sync_run_now,
            plugin_http_fetch,
            plugin_save_secret,
            plugin_load_secret,
            plugin_delete_secret
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
