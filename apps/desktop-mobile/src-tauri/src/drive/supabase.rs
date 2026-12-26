//! BYOK Supabase Storage REST API backend (Stage 3D-1).
//!
//! Non-secret config (`project_url`, `bucket`, `prefix`) lives in `local_config`;
//! the API key lives strictly in `SecretStore` (never in CRDT tables or oplog).

use reqwest::Response;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use url::Url;

use crate::crypto::SecretStore;

use super::backend::{
    is_valid_remote_sync_filename, validate_sync_filename, BoxFuture, RemoteSyncFile,
    SyncProviderKind, SyncStorageBackend,
};
use super::config;

pub const SUPABASE_API_KEY_SECRET: &str = "sync_supabase_api_key";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SupabaseConfig {
    pub project_url: String,
    pub bucket: String,
    #[serde(default)]
    pub prefix: Option<String>,
}

impl SupabaseConfig {
    pub fn normalized(
        project_url: &str,
        bucket: &str,
        prefix: Option<&str>,
    ) -> Result<Self, String> {
        let trimmed_url = project_url.trim().trim_end_matches('/');
        if trimmed_url.is_empty() {
            return Err("Supabase project URL is required".to_string());
        }
        let parsed = Url::parse(trimmed_url)
            .map_err(|error| format!("Invalid Supabase project URL: {error}"))?;
        let is_https = parsed.scheme() == "https";
        let is_loopback_http = parsed.scheme() == "http"
            && matches!(parsed.host_str(), Some("127.0.0.1") | Some("localhost"));
        if !is_https && !is_loopback_http {
            return Err(
                "Supabase project URL must use https:// (or http://localhost for local testing)"
                    .to_string(),
            );
        }

        let trimmed_bucket = bucket.trim();
        if trimmed_bucket.is_empty()
            || trimmed_bucket.contains('/')
            || trimmed_bucket.contains('\\')
            || trimmed_bucket.contains("..")
            || trimmed_bucket.chars().any(char::is_whitespace)
        {
            return Err("Supabase bucket name is invalid".to_string());
        }

        let normalized_prefix = match prefix {
            Some(raw) => {
                let cleaned = raw.trim().trim_matches('/').to_string();
                if cleaned.is_empty() {
                    None
                } else if cleaned.contains("..") || cleaned.contains('\\') || cleaned.contains('\0')
                {
                    return Err("Supabase prefix contains invalid path characters".to_string());
                } else {
                    Some(cleaned)
                }
            }
            None => None,
        };

        Ok(Self {
            project_url: trimmed_url.to_string(),
            bucket: trimmed_bucket.to_string(),
            prefix: normalized_prefix,
        })
    }
}

pub(crate) fn load_config(connection: &Connection) -> Result<Option<SupabaseConfig>, String> {
    let Some(value) = config::read_local_value(connection, config::KEY_SUPABASE_CONFIG)? else {
        return Ok(None);
    };
    if value.is_null() {
        return Ok(None);
    }
    let parsed: SupabaseConfig = serde_json::from_value(value)
        .map_err(|error| format!("Stored Supabase config is corrupted: {error}"))?;
    if parsed.project_url.trim().is_empty() || parsed.bucket.trim().is_empty() {
        return Ok(None);
    }
    Ok(Some(parsed))
}

pub(crate) fn save_config(connection: &Connection, cfg: &SupabaseConfig) -> Result<(), String> {
    let value = serde_json::to_value(cfg)
        .map_err(|error| format!("Failed to serialize Supabase config: {error}"))?;
    config::write_local_value(connection, config::KEY_SUPABASE_CONFIG, &value)
}

pub(crate) fn clear_config(
    connection: &Connection,
    store: &dyn SecretStore,
) -> Result<(), String> {
    store.delete_secret(SUPABASE_API_KEY_SECRET)?;
    config::delete_local_value(connection, config::KEY_SUPABASE_CONFIG)
}

pub(crate) fn load_api_key(store: &dyn SecretStore) -> Result<Option<String>, String> {
    let Some(raw) = store.load_secret(SUPABASE_API_KEY_SECRET)? else {
        return Ok(None);
    };
    let key = String::from_utf8(raw)
        .map_err(|_| "Stored Supabase API key is not valid UTF-8".to_string())?;
    if key.trim().is_empty() {
        Ok(None)
    } else {
        Ok(Some(key))
    }
}

pub(crate) fn save_api_key(store: &dyn SecretStore, api_key: &str) -> Result<(), String> {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return Err("Supabase API key is required".to_string());
    }
    store.save_secret(SUPABASE_API_KEY_SECRET, trimmed.as_bytes())
}

#[derive(Deserialize)]
struct SupabaseListItem {
    name: String,
    #[serde(default)]
    updated_at: Option<String>,
    #[serde(default)]
    metadata: Option<SupabaseObjectMetadata>,
}

#[derive(Deserialize)]
struct SupabaseObjectMetadata {
    #[serde(default)]
    size: Option<u64>,
}

async fn supabase_error(response: Response, action: &str) -> String {
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    let detail = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|value| {
            value
                .get("message")
                .or_else(|| value.get("error"))
                .and_then(|v| v.as_str())
                .map(str::to_string)
        })
        .or_else(|| {
            let trimmed = body.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.chars().take(200).collect())
            }
        })
        .unwrap_or_else(|| "unexpected response".to_string());
    format!("Supabase Storage {action} failed ({}): {detail}", status.as_u16())
}

pub struct SupabaseStorageBackend {
    http: reqwest::Client,
    config: SupabaseConfig,
    api_key: String,
}

impl SupabaseStorageBackend {
    pub fn new(http: reqwest::Client, config: SupabaseConfig, api_key: String) -> Self {
        Self {
            http,
            config,
            api_key,
        }
    }

    fn full_path(&self, name: &str) -> Result<String, String> {
        validate_sync_filename(name)?;
        match self.config.prefix.as_deref() {
            Some(prefix) if !prefix.is_empty() => Ok(format!("{prefix}/{name}")),
            _ => Ok(name.to_string()),
        }
    }

    pub async fn test_connection(&self) -> Result<usize, String> {
        Ok(self.list_files().await?.len())
    }
}

impl SyncStorageBackend for SupabaseStorageBackend {
    fn provider_kind(&self) -> SyncProviderKind {
        SyncProviderKind::Supabase
    }

    fn list_files(&self) -> BoxFuture<'_, Result<Vec<RemoteSyncFile>, String>> {
        Box::pin(async move {
            let url = format!(
                "{}/storage/v1/object/list/{}",
                self.config.project_url, self.config.bucket
            );
            let prefix_str = self.config.prefix.as_deref().unwrap_or("");
            let prefix_slash = if prefix_str.is_empty() {
                String::new()
            } else {
                format!("{prefix_str}/")
            };

            let mut files: Vec<RemoteSyncFile> = Vec::new();
            let mut offset: usize = 0;
            const LIMIT: usize = 1000;

            loop {
                let body = serde_json::json!({
                    "prefix": prefix_str,
                    "limit": LIMIT,
                    "offset": offset,
                });
                let response = self
                    .http
                    .post(&url)
                    .header("apikey", &self.api_key)
                    .bearer_auth(&self.api_key)
                    .json(&body)
                    .send()
                    .await
                    .map_err(|error| format!("Supabase Storage file list request failed: {error}"))?;
                if !response.status().is_success() {
                    return Err(supabase_error(response, "file list").await);
                }
                let page: Vec<SupabaseListItem> = response
                    .json()
                    .await
                    .map_err(|error| format!("Invalid Supabase Storage list response: {error}"))?;
                let page_len = page.len();
                for item in page {
                    let relative = if !prefix_slash.is_empty() {
                        item.name
                            .strip_prefix(&prefix_slash)
                            .unwrap_or(&item.name)
                    } else {
                        &item.name
                    };
                    if !is_valid_remote_sync_filename(relative) {
                        continue;
                    }
                    files.push(RemoteSyncFile {
                        id: relative.to_string(),
                        name: relative.to_string(),
                        size: item.metadata.and_then(|meta| meta.size),
                        modified_time: item.updated_at,
                    });
                }
                if page_len < LIMIT {
                    break;
                }
                offset += LIMIT;
            }
            files.sort_by(|a, b| a.name.cmp(&b.name));
            Ok(files)
        })
    }

    fn download_file<'a>(&'a self, file_id: &'a str) -> BoxFuture<'a, Result<Vec<u8>, String>> {
        Box::pin(async move {
            let full = self.full_path(file_id)?;
            let url = format!(
                "{}/storage/v1/object/{}/{}",
                self.config.project_url, self.config.bucket, full
            );
            let response = self
                .http
                .get(&url)
                .header("apikey", &self.api_key)
                .bearer_auth(&self.api_key)
                .send()
                .await
                .map_err(|error| format!("Supabase Storage download request failed: {error}"))?;
            if !response.status().is_success() {
                return Err(supabase_error(response, "download").await);
            }
            let bytes = response
                .bytes()
                .await
                .map_err(|error| format!("Failed to read Supabase download body: {error}"))?;
            Ok(bytes.to_vec())
        })
    }

    fn upload_file<'a>(
        &'a self,
        name: &'a str,
        content_type: &'a str,
        bytes: Vec<u8>,
    ) -> BoxFuture<'a, Result<RemoteSyncFile, String>> {
        Box::pin(async move {
            let full = self.full_path(name)?;
            let size = bytes.len() as u64;
            let url = format!(
                "{}/storage/v1/object/{}/{}",
                self.config.project_url, self.config.bucket, full
            );
            let response = self
                .http
                .post(&url)
                .header("apikey", &self.api_key)
                .bearer_auth(&self.api_key)
                .header("x-upsert", "true")
                .header(reqwest::header::CONTENT_TYPE, content_type)
                .body(bytes)
                .send()
                .await
                .map_err(|error| format!("Supabase Storage upload request failed: {error}"))?;
            if !response.status().is_success() {
                return Err(supabase_error(response, "upload").await);
            }
            Ok(RemoteSyncFile {
                id: name.to_string(),
                name: name.to_string(),
                size: Some(size),
                modified_time: None,
            })
        })
    }

    fn delete_file<'a>(&'a self, file_id: &'a str) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move {
            let full = self.full_path(file_id)?;
            let url = format!(
                "{}/storage/v1/object/{}",
                self.config.project_url, self.config.bucket
            );
            let body = serde_json::json!({ "prefixes": [full] });
            let response = self
                .http
                .delete(&url)
                .header("apikey", &self.api_key)
                .bearer_auth(&self.api_key)
                .json(&body)
                .send()
                .await
                .map_err(|error| format!("Supabase Storage delete request failed: {error}"))?;
            if response.status().is_success() || response.status().as_u16() == 404 {
                return Ok(());
            }
            Err(supabase_error(response, "delete").await)
        })
    }
}
