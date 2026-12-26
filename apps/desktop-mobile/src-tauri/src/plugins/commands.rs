//! Tauri commands for plugin HTTP fetch and device-local plugin secrets.

use tauri::State;

use crate::crypto::SecretStore;
use crate::db::DbState;

use super::http::{execute_plugin_http_fetch, PluginHttpRequest, PluginHttpResponse};

fn validate_plugin_id(plugin_id: &str) -> Result<&str, String> {
    let trimmed = plugin_id.trim();
    if trimmed.len() < 3 || trimmed.len() > 64 {
        return Err("Invalid plugin_id length (expected 3..64 chars)".to_string());
    }
    let bytes = trimmed.as_bytes();
    if !(bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit()) {
        return Err("plugin_id must start with a lowercase alphanumeric character".to_string());
    }
    if !bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err("plugin_id contains disallowed characters".to_string());
    }
    Ok(trimmed)
}

fn validate_secret_key(key: &str) -> Result<&str, String> {
    let trimmed = key.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err("Invalid secret key length (expected 1..64 chars)".to_string());
    }
    let bytes = trimmed.as_bytes();
    if !bytes[0].is_ascii_alphanumeric() {
        return Err("Secret key must start with an alphanumeric character".to_string());
    }
    if !bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err("Secret key contains disallowed characters".to_string());
    }
    Ok(trimmed)
}

pub(crate) fn secret_storage_key(plugin_id: &str, key: &str) -> Result<String, String> {
    let pid = validate_plugin_id(plugin_id)?;
    let sk = validate_secret_key(key)?;
    Ok(format!("plugin_secret:{pid}:{sk}"))
}

pub(crate) fn save_plugin_secret_with_store(
    store: &dyn SecretStore,
    plugin_id: &str,
    key: &str,
    value: &str,
) -> Result<(), String> {
    let namespaced = secret_storage_key(plugin_id, key)?;
    store.save_secret(&namespaced, value.as_bytes())
}

pub(crate) fn load_plugin_secret_with_store(
    store: &dyn SecretStore,
    plugin_id: &str,
    key: &str,
) -> Result<Option<String>, String> {
    let namespaced = secret_storage_key(plugin_id, key)?;
    match store.load_secret(&namespaced)? {
        Some(bytes) => String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| "Stored plugin secret is not valid UTF-8".to_string()),
        None => Ok(None),
    }
}

pub(crate) fn delete_plugin_secret_with_store(
    store: &dyn SecretStore,
    plugin_id: &str,
    key: &str,
) -> Result<(), String> {
    let namespaced = secret_storage_key(plugin_id, key)?;
    store.delete_secret(&namespaced)
}

#[tauri::command]
pub async fn plugin_http_fetch(request: PluginHttpRequest) -> Result<PluginHttpResponse, String> {
    execute_plugin_http_fetch(request).await
}

#[tauri::command]
pub fn plugin_save_secret(
    state: State<'_, DbState>,
    plugin_id: String,
    key: String,
    value: String,
) -> Result<(), String> {
    save_plugin_secret_with_store(state.secret_store(), &plugin_id, &key, &value)
}

#[tauri::command]
pub fn plugin_load_secret(
    state: State<'_, DbState>,
    plugin_id: String,
    key: String,
) -> Result<Option<String>, String> {
    load_plugin_secret_with_store(state.secret_store(), &plugin_id, &key)
}

#[tauri::command]
pub fn plugin_delete_secret(
    state: State<'_, DbState>,
    plugin_id: String,
    key: String,
) -> Result<(), String> {
    delete_plugin_secret_with_store(state.secret_store(), &plugin_id, &key)
}
