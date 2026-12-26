//! Generic storage backend abstraction for multi-provider E2EE cloud/folder sync (Stage 3D-1).

use std::future::Future;
use std::pin::Pin;

use serde::{Deserialize, Serialize};

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Supported sync storage providers in priority order.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum SyncProviderKind {
    Syncthing,
    Supabase,
    Firebase,
    GoogleDrive,
}

impl SyncProviderKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Syncthing => "syncthing",
            Self::Supabase => "supabase",
            Self::Firebase => "firebase",
            Self::GoogleDrive => "google_drive",
        }
    }

    pub fn from_str_name(value: &str) -> Option<Self> {
        match value.trim() {
            "syncthing" => Some(Self::Syncthing),
            "supabase" => Some(Self::Supabase),
            "firebase" => Some(Self::Firebase),
            "google_drive" => Some(Self::GoogleDrive),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSyncFile {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified_time: Option<String>,
}

/// Backward-compatible alias for Stage 3C-2 callers.
#[allow(dead_code)]
pub type RemoteDriveFile = RemoteSyncFile;

/// Dyn-compatible async storage backend trait implemented by all 4 providers.
pub trait SyncStorageBackend: Send + Sync {
    fn provider_kind(&self) -> SyncProviderKind;
    fn list_files(&self) -> BoxFuture<'_, Result<Vec<RemoteSyncFile>, String>>;
    fn download_file<'a>(&'a self, file_id: &'a str) -> BoxFuture<'a, Result<Vec<u8>, String>>;
    fn upload_file<'a>(
        &'a self,
        name: &'a str,
        content_type: &'a str,
        bytes: Vec<u8>,
    ) -> BoxFuture<'a, Result<RemoteSyncFile, String>>;
    fn delete_file<'a>(&'a self, file_id: &'a str) -> BoxFuture<'a, Result<(), String>>;
}

/// Strict filename & path traversal guard shared by folder and object-storage backends.
pub fn validate_sync_filename(name: &str) -> Result<(), String> {
    if name.is_empty() || name.trim().is_empty() {
        return Err("Sync filename must not be empty".to_string());
    }
    if name == "." || name == ".." || name.contains("..") {
        return Err(format!("Invalid sync filename '{name}': path traversal is not allowed"));
    }
    if name.contains('/') || name.contains('\\') || name.contains('\0') {
        return Err(format!("Invalid sync filename '{name}': path separators and NUL bytes are not allowed"));
    }
    if name.chars().any(|ch| ch.is_control()) {
        return Err(format!("Invalid sync filename '{name}': control characters are not allowed"));
    }
    Ok(())
}

/// Returns true only for HerTa E2EE vault/snapshot/delta filenames (excluding Syncthing conflict/temp files).
pub fn is_valid_remote_sync_filename(name: &str) -> bool {
    if validate_sync_filename(name).is_err() {
        return false;
    }
    if name == ".stfolder"
        || name == ".stignore"
        || name.starts_with(".syncthing.")
        || name.starts_with(".herta-tmp-")
        || name.ends_with(".tmp")
        || name.contains(".sync-conflict-")
    {
        return false;
    }
    name == crate::sync::compaction::VAULT_FILENAME || name.ends_with(".herta.enc")
}
