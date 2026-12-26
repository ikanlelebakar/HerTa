//! Device-local DEK caching behind the OS keyring with a SQLite fallback.

#[cfg(test)]
use std::collections::HashMap;
#[cfg(any(target_os = "android", test))]
use std::fs::{self, OpenOptions};
#[cfg(any(target_os = "android", test))]
use std::io::Write;
#[cfg(any(target_os = "android", test))]
use std::path::PathBuf;
#[cfg(not(target_os = "android"))]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(not(target_os = "android"))]
use std::sync::Arc;
use std::sync::Mutex;

use base64::{engine::general_purpose::STANDARD, Engine as _};
#[cfg(any(target_os = "android", test))]
use rand::rngs::OsRng;
#[cfg(any(target_os = "android", test))]
use rand::RngCore;
#[cfg(not(target_os = "android"))]
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
#[cfg(any(target_os = "android", test))]
use zeroize::Zeroize;

#[cfg(not(target_os = "android"))]
use crate::db::commands;
#[cfg(not(target_os = "android"))]
use crate::db::schema_allowlist::find_table;
#[cfg(not(target_os = "android"))]
use crate::sync::hlc;

#[cfg(not(target_os = "android"))]
const KEYRING_SERVICE: &str = "app.herta.app";
#[cfg(not(target_os = "android"))]
pub const VAULT_FALLBACK_CONFIG_KEY: &str = "vault_cached_dek_fallback";

pub trait SecretStore: Send + Sync {
    fn save_secret(&self, key: &str, secret: &[u8]) -> Result<(), String>;
    fn load_secret(&self, key: &str) -> Result<Option<Vec<u8>>, String>;
    fn delete_secret(&self, key: &str) -> Result<(), String>;

    /// True when the OS keyring is unavailable and the SQLite fallback holds the secret.
    fn using_keyring_fallback(&self) -> bool {
        false
    }
}

#[cfg(test)]
#[derive(Default)]
pub struct InMemorySecretStore {
    inner: Mutex<HashMap<String, Vec<u8>>>,
}

#[cfg(test)]
impl InMemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn contains(&self, key: &str) -> bool {
        self.inner
            .lock()
            .map(|map| map.contains_key(key))
            .unwrap_or(false)
    }
}

#[cfg(test)]
impl SecretStore for InMemorySecretStore {
    fn save_secret(&self, key: &str, secret: &[u8]) -> Result<(), String> {
        let mut map = self
            .inner
            .lock()
            .map_err(|_| "In-memory secret store lock was poisoned".to_string())?;
        map.insert(key.to_string(), secret.to_vec());
        Ok(())
    }

    fn load_secret(&self, key: &str) -> Result<Option<Vec<u8>>, String> {
        let map = self
            .inner
            .lock()
            .map_err(|_| "In-memory secret store lock was poisoned".to_string())?;
        Ok(map.get(key).cloned())
    }

    fn delete_secret(&self, key: &str) -> Result<(), String> {
        let mut map = self
            .inner
            .lock()
            .map_err(|_| "In-memory secret store lock was poisoned".to_string())?;
        if let Some(mut secret) = map.remove(key) {
            secret.zeroize();
        }
        Ok(())
    }
}

#[cfg(not(target_os = "android"))]
pub struct OsKeyringSecretStore;

#[cfg(not(target_os = "android"))]
impl OsKeyringSecretStore {
    pub fn new() -> Self {
        Self
    }
}

#[cfg(not(target_os = "android"))]
impl Default for OsKeyringSecretStore {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(any(
    target_os = "windows",
    target_os = "linux",
    target_os = "macos",
    target_os = "ios"
))]
impl SecretStore for OsKeyringSecretStore {
    fn save_secret(&self, key: &str, secret: &[u8]) -> Result<(), String> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, key)
            .map_err(|error| format!("OS keyring entry unavailable: {error}"))?;
        entry
            .set_password(&STANDARD.encode(secret))
            .map_err(|error| format!("OS keyring save failed: {error}"))
    }

    fn load_secret(&self, key: &str) -> Result<Option<Vec<u8>>, String> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, key)
            .map_err(|error| format!("OS keyring entry unavailable: {error}"))?;
        match entry.get_password() {
            Ok(value) => STANDARD
                .decode(value)
                .map(Some)
                .map_err(|_| "OS keyring secret was not valid base64".to_string()),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(format!("OS keyring load failed: {error}")),
        }
    }

    fn delete_secret(&self, key: &str) -> Result<(), String> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, key)
            .map_err(|error| format!("OS keyring entry unavailable: {error}"))?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(format!("OS keyring delete failed: {error}")),
        }
    }
}

#[cfg(not(any(
    target_os = "windows",
    target_os = "linux",
    target_os = "macos",
    target_os = "ios",
    target_os = "android"
)))]
impl SecretStore for OsKeyringSecretStore {
    fn save_secret(&self, _key: &str, _secret: &[u8]) -> Result<(), String> {
        Err("OS keyring is not supported on this platform".to_string())
    }

    fn load_secret(&self, _key: &str) -> Result<Option<Vec<u8>>, String> {
        Err("OS keyring is not supported on this platform".to_string())
    }

    fn delete_secret(&self, _key: &str) -> Result<(), String> {
        Err("OS keyring is not supported on this platform".to_string())
    }
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, Clone, Serialize, Deserialize)]
struct FallbackRecord {
    secret_key: String,
    value_b64: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct FallbackMap {
    #[serde(default)]
    secrets: std::collections::BTreeMap<String, String>,
}

// shortcut: FBE-protected app-private file store for Android; replace with Android Keystore JNI bridge later without changing SecretStore callers.
#[cfg(any(target_os = "android", test))]
pub struct FileSecretStore {
    dir: PathBuf,
    lock: Mutex<()>,
}

#[cfg(any(target_os = "android", test))]
impl FileSecretStore {
    const FILE_NAME: &'static str = "herta_secrets.json";

    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self {
            dir: dir.into(),
            lock: Mutex::new(()),
        }
    }

    fn file_path(&self) -> PathBuf {
        self.dir.join(Self::FILE_NAME)
    }

    fn read_map(&self) -> Result<FallbackMap, String> {
        let path = self.file_path();
        if !path.exists() {
            return Ok(FallbackMap::default());
        }
        let mut raw = fs::read_to_string(&path)
            .map_err(|error| format!("Failed to read secret store file: {error}"))?;
        let parsed = serde_json::from_str::<FallbackMap>(&raw)
            .map_err(|error| format!("Corrupted secret store file: {error}"));
        raw.zeroize();
        parsed
    }

    fn write_map(&self, map: &FallbackMap) -> Result<(), String> {
        let target = self.file_path();
        if map.secrets.is_empty() {
            if target.exists() {
                fs::remove_file(&target)
                    .map_err(|error| format!("Failed to remove empty secret store file: {error}"))?;
            }
            return Ok(());
        }

        fs::create_dir_all(&self.dir)
            .map_err(|error| format!("Failed to create secret store directory: {error}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&self.dir, fs::Permissions::from_mode(0o700));
        }

        let mut payload = serde_json::to_vec(map)
            .map_err(|error| format!("Failed to serialize secret store: {error}"))?;

        let mut suffix_bytes = [0u8; 8];
        OsRng.fill_bytes(&mut suffix_bytes);
        let mut suffix = String::with_capacity(16);
        for byte in suffix_bytes {
            suffix.push_str(&format!("{byte:02x}"));
        }
        let tmp_path = self.dir.join(format!("{}.tmp.{suffix}", Self::FILE_NAME));

        let write_result = (|| -> Result<(), String> {
            let mut opts = OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            let mut file = opts
                .open(&tmp_path)
                .map_err(|error| format!("Failed to create temp secret file: {error}"))?;
            file.write_all(&payload)
                .map_err(|error| format!("Failed to write temp secret file: {error}"))?;
            file.sync_all()
                .map_err(|error| format!("Failed to flush temp secret file: {error}"))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600))
                    .map_err(|error| format!("Failed to set secret file permissions: {error}"))?;
            }
            drop(file);
            fs::rename(&tmp_path, &target)
                .map_err(|error| format!("Failed to replace secret store file: {error}"))?;
            Ok(())
        })();

        payload.zeroize();
        if write_result.is_err() {
            let _ = fs::remove_file(&tmp_path);
        }
        write_result
    }
}

#[cfg(any(target_os = "android", test))]
impl SecretStore for FileSecretStore {
    fn save_secret(&self, key: &str, secret: &[u8]) -> Result<(), String> {
        let _guard = self
            .lock
            .lock()
            .map_err(|_| "File secret store lock was poisoned".to_string())?;
        let mut map = self.read_map()?;
        map.secrets.insert(key.to_string(), STANDARD.encode(secret));
        self.write_map(&map)
    }

    fn load_secret(&self, key: &str) -> Result<Option<Vec<u8>>, String> {
        let _guard = self
            .lock
            .lock()
            .map_err(|_| "File secret store lock was poisoned".to_string())?;
        let map = self.read_map()?;
        let Some(value_b64) = map.secrets.get(key) else {
            return Ok(None);
        };
        STANDARD
            .decode(value_b64)
            .map(Some)
            .map_err(|_| "Stored secret is not valid base64".to_string())
    }

    fn delete_secret(&self, key: &str) -> Result<(), String> {
        let _guard = self
            .lock
            .lock()
            .map_err(|_| "File secret store lock was poisoned".to_string())?;
        let mut map = self.read_map()?;
        if let Some(mut removed) = map.secrets.remove(key) {
            removed.zeroize();
            self.write_map(&map)?;
        }
        Ok(())
    }
}

#[cfg(not(target_os = "android"))]
pub struct FallbackSecretStore {
    primary: Option<Arc<dyn SecretStore>>,
    connection: Arc<Mutex<Connection>>,
    using_fallback: AtomicBool,
}

#[cfg(not(target_os = "android"))]
impl FallbackSecretStore {
    pub fn new(primary: Option<Arc<dyn SecretStore>>, connection: Arc<Mutex<Connection>>) -> Self {
        let using_fallback = primary.is_none();
        Self {
            primary,
            connection,
            using_fallback: AtomicBool::new(using_fallback),
        }
    }

    fn lock_connection(&self) -> Result<std::sync::MutexGuard<'_, Connection>, String> {
        self.connection
            .lock()
            .map_err(|_| "SQLite connection lock was poisoned".to_string())
    }

    fn read_fallback(&self) -> Result<FallbackMap, String> {
        let connection = self.lock_connection()?;
        let spec = find_table("localConfig")
            .ok_or_else(|| "local_config table is missing from schema allowlist".to_string())?;
        let Some(row) = commands::select_row(&connection, spec, VAULT_FALLBACK_CONFIG_KEY)? else {
            return Ok(FallbackMap::default());
        };
        let Some(value_json) = row
            .get("value_json")
            .and_then(|value| value.as_str())
            .filter(|text| !text.trim().is_empty())
        else {
            return Ok(FallbackMap::default());
        };
        let value: serde_json::Value = serde_json::from_str(value_json)
            .map_err(|error| format!("Corrupted fallback secret row: {error}"))?;
        if value.get("secrets").is_some() {
            return serde_json::from_value(value)
                .map_err(|error| format!("Corrupted fallback secret map: {error}"));
        }
        let legacy: FallbackRecord = serde_json::from_value(value)
            .map_err(|error| format!("Corrupted fallback secret row: {error}"))?;
        let mut map = FallbackMap::default();
        map.secrets.insert(legacy.secret_key, legacy.value_b64);
        Ok(map)
    }

    fn write_fallback(&self, map: &FallbackMap) -> Result<(), String> {
        let connection = self.lock_connection()?;
        if map.secrets.is_empty() {
            connection
                .execute(
                    "DELETE FROM \"local_config\" WHERE \"key\" = ?1",
                    [VAULT_FALLBACK_CONFIG_KEY],
                )
                .map_err(|error| format!("Failed to delete fallback secret: {error}"))?;
            return Ok(());
        }
        let spec = find_table("localConfig")
            .or_else(|| find_table("local_config"))
            .ok_or_else(|| "local_config table is missing from schema allowlist".to_string())?;
        let value_json = serde_json::to_string(map)
            .map_err(|error| format!("Failed to serialize fallback secrets: {error}"))?;
        let mut row = serde_json::Map::new();
        row.insert(
            "key".to_string(),
            serde_json::Value::String(VAULT_FALLBACK_CONFIG_KEY.to_string()),
        );
        row.insert("value_json".to_string(), serde_json::Value::String(value_json));
        row.insert(
            "updated_at".to_string(),
            serde_json::Value::String(hlc::now_iso()),
        );
        commands::upsert_row(&connection, spec, &row)
    }

    fn delete_fallback_key(&self, key: &str) -> Result<(), String> {
        let mut map = self.read_fallback()?;
        if map.secrets.remove(key).is_some() {
            self.write_fallback(&map)?;
        }
        Ok(())
    }
}

#[cfg(not(target_os = "android"))]
impl SecretStore for FallbackSecretStore {
    fn using_keyring_fallback(&self) -> bool {
        self.using_fallback.load(Ordering::SeqCst)
    }

    fn save_secret(&self, key: &str, secret: &[u8]) -> Result<(), String> {
        if let Some(primary) = &self.primary {
            if primary.save_secret(key, secret).is_ok() {
                if let Err(error) = self.delete_fallback_key(key) {
                    self.using_fallback.store(true, Ordering::SeqCst);
                    return Err(error);
                }
                self.using_fallback.store(false, Ordering::SeqCst);
                return Ok(());
            }
        }
        let mut map = self.read_fallback()?;
        map.secrets.insert(key.to_string(), STANDARD.encode(secret));
        self.write_fallback(&map)?;
        self.using_fallback.store(true, Ordering::SeqCst);
        Ok(())
    }

    fn load_secret(&self, key: &str) -> Result<Option<Vec<u8>>, String> {
        let mut primary_failed = self.primary.is_none();
        if let Some(primary) = &self.primary {
            match primary.load_secret(key) {
                Ok(Some(secret)) => {
                    self.using_fallback.store(false, Ordering::SeqCst);
                    return Ok(Some(secret));
                }
                Ok(None) => {}
                Err(_) => primary_failed = true,
            }
        }
        let map = self.read_fallback()?;
        if let Some(value_b64) = map.secrets.get(key) {
            let decoded = STANDARD
                .decode(value_b64)
                .map_err(|_| "Fallback secret row is not valid base64".to_string())?;
            self.using_fallback.store(true, Ordering::SeqCst);
            return Ok(Some(decoded));
        }
        if primary_failed {
            self.using_fallback.store(true, Ordering::SeqCst);
        }
        Ok(None)
    }

    fn delete_secret(&self, key: &str) -> Result<(), String> {
        let mut primary_error: Option<String> = None;
        if let Some(primary) = &self.primary {
            if let Err(error) = primary.delete_secret(key) {
                primary_error = Some(error);
            }
        }
        self.delete_fallback_key(key)?;
        match primary_error {
            Some(error) if self.primary.is_some() => {
                self.using_fallback.store(true, Ordering::SeqCst);
                // Fallback entry is gone, so the cached secret is cleared even if keyring is down.
                let _ = error;
                Ok(())
            }
            _ => Ok(()),
        }
    }
}
