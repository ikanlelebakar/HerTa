//! Syncthing-ready local folder backend (Stage 3D-1).
//!
//! Zero bundled binaries or REST clients: HerTa reads/writes E2EE files
//! (`vault.json`, `snapshot_*.herta.enc`, `delta_*.herta.enc`) atomically
//! inside a user-selected directory and ignores Syncthing metadata/conflict artifacts.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::time::UNIX_EPOCH;

use rand::rngs::OsRng;
use rand::RngCore;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::backend::{
    is_valid_remote_sync_filename, validate_sync_filename, BoxFuture, RemoteSyncFile,
    SyncProviderKind, SyncStorageBackend,
};
use super::config;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SyncthingConfig {
    pub folder_path: String,
}

impl SyncthingConfig {
    pub fn normalized(folder_path: &str) -> Result<Self, String> {
        let trimmed = folder_path.trim();
        if trimmed.is_empty() {
            return Err("Sync folder path is required".to_string());
        }
        if trimmed.contains('\0') {
            return Err("Sync folder path contains invalid NUL bytes".to_string());
        }
        Ok(Self {
            folder_path: trimmed.to_string(),
        })
    }
}

pub(crate) fn load_config(connection: &Connection) -> Result<Option<SyncthingConfig>, String> {
    let Some(value) = config::read_local_value(connection, config::KEY_SYNCTHING_CONFIG)? else {
        return Ok(None);
    };
    if value.is_null() {
        return Ok(None);
    }
    let parsed: SyncthingConfig = serde_json::from_value(value)
        .map_err(|error| format!("Stored Syncthing config is corrupted: {error}"))?;
    if parsed.folder_path.trim().is_empty() {
        return Ok(None);
    }
    Ok(Some(parsed))
}

pub(crate) fn save_config(
    connection: &Connection,
    cfg: &SyncthingConfig,
) -> Result<(), String> {
    let value = serde_json::to_value(cfg)
        .map_err(|error| format!("Failed to serialize Syncthing config: {error}"))?;
    config::write_local_value(connection, config::KEY_SYNCTHING_CONFIG, &value)
}

pub(crate) fn clear_config(connection: &Connection) -> Result<(), String> {
    config::delete_local_value(connection, config::KEY_SYNCTHING_CONFIG)
}

fn random_hex(bytes_len: usize) -> String {
    let mut buf = vec![0u8; bytes_len];
    OsRng.fill_bytes(&mut buf);
    let mut out = String::with_capacity(bytes_len * 2);
    for byte in buf {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn format_modified_time(meta: &fs::Metadata) -> Option<String> {
    let modified = meta.modified().ok()?;
    let duration = modified.duration_since(UNIX_EPOCH).ok()?;
    Some(duration.as_secs().to_string())
}

pub struct LocalFolderBackend {
    folder_path: PathBuf,
}

impl LocalFolderBackend {
    pub fn new(folder_path: impl Into<PathBuf>) -> Self {
        Self {
            folder_path: folder_path.into(),
        }
    }

    fn ensure_readable_dir(&self) -> Result<(), String> {
        if !self.folder_path.exists() {
            fs::create_dir_all(&self.folder_path).map_err(|error| {
                if error.kind() == std::io::ErrorKind::PermissionDenied {
                    format!(
                        "Permission denied creating sync folder '{}'. On Android 11+, grant All Files Access or choose App Private Folder: {error}",
                        self.folder_path.display()
                    )
                } else {
                    format!(
                        "Failed to create sync folder '{}': {error}",
                        self.folder_path.display()
                    )
                }
            })?;
        }
        if !self.folder_path.is_dir() {
            return Err(format!(
                "Sync path '{}' is not a directory",
                self.folder_path.display()
            ));
        }
        fs::read_dir(&self.folder_path).map_err(|error| {
            if error.kind() == std::io::ErrorKind::PermissionDenied {
                format!(
                    "Permission denied reading sync folder '{}'. On Android 11+, grant All Files Access or choose App Private Folder: {error}",
                    self.folder_path.display()
                )
            } else {
                format!(
                    "Sync folder '{}' is not readable: {error}",
                    self.folder_path.display()
                )
            }
        })?;
        Ok(())
    }

    /// Verify folder exists, is readable, and is writable using an atomic probe file.
    pub fn test_connection_sync(&self) -> Result<usize, String> {
        self.ensure_readable_dir()?;
        let probe_name = format!(".herta-tmp-probe-{}", random_hex(8));
        let probe_path = self.folder_path.join(&probe_name);
        let write_result = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&probe_path)
            .and_then(|mut file| {
                file.write_all(b"ok")?;
                file.sync_all()
            });
        let _ = fs::remove_file(&probe_path);
        write_result.map_err(|error| {
            format!(
                "Sync folder '{}' is not writable: {error}",
                self.folder_path.display()
            )
        })?;
        Ok(self.list_files_sync()?.len())
    }

    fn list_files_sync(&self) -> Result<Vec<RemoteSyncFile>, String> {
        self.ensure_readable_dir()?;
        let entries = fs::read_dir(&self.folder_path).map_err(|error| {
            format!(
                "Failed to read sync folder '{}': {error}",
                self.folder_path.display()
            )
        })?;
        let mut files: Vec<RemoteSyncFile> = Vec::new();
        for entry_result in entries {
            let entry = entry_result.map_err(|error| {
                format!("Failed to inspect entry in sync folder: {error}")
            })?;
            let file_type = match entry.file_type() {
                Ok(ft) => ft,
                Err(_) => continue,
            };
            if !file_type.is_file() {
                continue;
            }
            let os_name = entry.file_name();
            let Some(name) = os_name.to_str() else {
                continue;
            };
            if !is_valid_remote_sync_filename(name) {
                continue;
            }
            let meta = entry.metadata().ok();
            files.push(RemoteSyncFile {
                id: name.to_string(),
                name: name.to_string(),
                size: meta.as_ref().map(fs::Metadata::len),
                modified_time: meta.as_ref().and_then(format_modified_time),
            });
        }
        files.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(files)
    }

    fn download_file_sync(&self, file_id: &str) -> Result<Vec<u8>, String> {
        validate_sync_filename(file_id)?;
        self.ensure_readable_dir()?;
        let path = self.folder_path.join(file_id);
        fs::read(&path).map_err(|error| {
            format!("Failed to read sync file '{file_id}': {error}")
        })
    }

    fn upload_file_sync(&self, name: &str, bytes: &[u8]) -> Result<RemoteSyncFile, String> {
        validate_sync_filename(name)?;
        self.ensure_readable_dir()?;
        let tmp_name = format!(".herta-tmp-{}", random_hex(12));
        let tmp_path = self.folder_path.join(&tmp_name);
        let final_path = self.folder_path.join(name);

        let write_result = (|| -> Result<(), std::io::Error> {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&tmp_path)?;
            file.write_all(bytes)?;
            file.sync_all()?;
            drop(file);
            fs::rename(&tmp_path, &final_path)?;
            Ok(())
        })();

        if let Err(error) = write_result {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("Failed to atomically write sync file '{name}': {error}"));
        }

        let meta = fs::metadata(&final_path).ok();
        Ok(RemoteSyncFile {
            id: name.to_string(),
            name: name.to_string(),
            size: meta
                .as_ref()
                .map(fs::Metadata::len)
                .or(Some(bytes.len() as u64)),
            modified_time: meta.as_ref().and_then(format_modified_time),
        })
    }

    fn delete_file_sync(&self, file_id: &str) -> Result<(), String> {
        validate_sync_filename(file_id)?;
        self.ensure_readable_dir()?;
        let path = self.folder_path.join(file_id);
        match fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!("Failed to delete sync file '{file_id}': {error}")),
        }
    }
}

impl SyncStorageBackend for LocalFolderBackend {
    fn provider_kind(&self) -> SyncProviderKind {
        SyncProviderKind::Syncthing
    }

    fn list_files(&self) -> BoxFuture<'_, Result<Vec<RemoteSyncFile>, String>> {
        Box::pin(async move { self.list_files_sync() })
    }

    fn download_file<'a>(&'a self, file_id: &'a str) -> BoxFuture<'a, Result<Vec<u8>, String>> {
        Box::pin(async move { self.download_file_sync(file_id) })
    }

    fn upload_file<'a>(
        &'a self,
        name: &'a str,
        _content_type: &'a str,
        bytes: Vec<u8>,
    ) -> BoxFuture<'a, Result<RemoteSyncFile, String>> {
        Box::pin(async move { self.upload_file_sync(name, &bytes) })
    }

    fn delete_file<'a>(&'a self, file_id: &'a str) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move { self.delete_file_sync(file_id) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_connection_auto_creates_missing_nested_sync_directory() {
        let unique = format!(
            "herta-sync-autocreate-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let root = std::env::temp_dir().join(unique);
        let nested = root.join("Documents").join("HerTa-Sync");
        assert!(!nested.exists());

        let backend = LocalFolderBackend::new(&nested);
        let count = backend
            .test_connection_sync()
            .expect("missing sync folder should be auto-created and writable");
        assert_eq!(count, 0);
        assert!(nested.is_dir());

        let _ = fs::remove_dir_all(&root);
    }
}
