//! Local SQLite persistence for HerTa (Phase 3A).
//!
//! All SQL DDL lives in `v1_initial.sql`; the frontend never supplies raw SQL.
//! Every table/column is validated against the static `schema_allowlist` before
//! parameterized statements are built.

pub mod commands;
pub mod connection;
pub mod drive_commands;
pub mod migrations;
pub mod schema_allowlist;
pub mod sync_commands;
pub mod vault_commands;

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

use rusqlite::Connection;
use zeroize::Zeroizing;

#[cfg(target_os = "android")]
use crate::crypto::FileSecretStore;
#[cfg(not(target_os = "android"))]
use crate::crypto::{FallbackSecretStore, OsKeyringSecretStore};
use crate::crypto::SecretStore;

pub struct DbState {
    connection: Arc<Mutex<Connection>>,
    secret_store: Arc<dyn SecretStore>,
    cached_dek: Mutex<Option<Zeroizing<[u8; 32]>>>,
}

impl DbState {
    #[cfg(not(target_os = "android"))]
    #[allow(dead_code)]
    pub fn new(connection: Connection) -> Self {
        let connection = Arc::new(Mutex::new(connection));
        let primary: Arc<dyn SecretStore> = Arc::new(OsKeyringSecretStore::new());
        let secret_store: Arc<dyn SecretStore> =
            Arc::new(FallbackSecretStore::new(Some(primary), Arc::clone(&connection)));
        Self {
            connection,
            secret_store,
            cached_dek: Mutex::new(None),
        }
    }

    pub fn new_with_data_dir(connection: Connection, data_dir: &Path) -> Self {
        let connection = Arc::new(Mutex::new(connection));
        #[cfg(target_os = "android")]
        let secret_store: Arc<dyn SecretStore> =
            Arc::new(FileSecretStore::new(data_dir.join("secrets")));
        #[cfg(not(target_os = "android"))]
        let secret_store: Arc<dyn SecretStore> = {
            let _ = data_dir;
            let primary: Arc<dyn SecretStore> = Arc::new(OsKeyringSecretStore::new());
            Arc::new(FallbackSecretStore::new(
                Some(primary),
                Arc::clone(&connection),
            ))
        };
        Self {
            connection,
            secret_store,
            cached_dek: Mutex::new(None),
        }
    }

    #[cfg(test)]
    pub fn with_secret_store(connection: Connection, secret_store: Arc<dyn SecretStore>) -> Self {
        Self {
            connection: Arc::new(Mutex::new(connection)),
            secret_store,
            cached_dek: Mutex::new(None),
        }
    }

    pub fn lock(&self) -> Result<MutexGuard<'_, Connection>, String> {
        self.connection
            .lock()
            .map_err(|_| "SQLite connection lock was poisoned".to_string())
    }

    pub fn secret_store(&self) -> &dyn SecretStore {
        self.secret_store.as_ref()
    }

    pub fn secret_store_arc(&self) -> Arc<dyn SecretStore> {
        Arc::clone(&self.secret_store)
    }

    pub fn cached_dek(&self) -> Result<Option<Zeroizing<[u8; 32]>>, String> {
        let cache = self
            .cached_dek
            .lock()
            .map_err(|_| "Vault key cache lock was poisoned".to_string())?;
        Ok(cache.clone())
    }

    pub fn set_cached_dek(&self, dek: Option<Zeroizing<[u8; 32]>>) -> Result<(), String> {
        let mut cache = self
            .cached_dek
            .lock()
            .map_err(|_| "Vault key cache lock was poisoned".to_string())?;
        *cache = dek;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
