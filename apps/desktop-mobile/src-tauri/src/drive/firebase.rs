//! BYOK Firebase Cloud Storage REST v0 backend with Identity Toolkit + Secure Token refresh (Stage 3D-1).
//!
//! Non-secret config (`bucket`, `prefix`, `email`) lives in `local_config`;
//! `web_api_key`, `id_token`, `refresh_token`, and `expires_at_ms` live strictly
//! in `SecretStore` (password is never persisted after sign-in).

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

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

pub const FIREBASE_SECRETS_KEY: &str = "sync_firebase_secrets";

pub const DEFAULT_AUTH_BASE_URL: &str = "https://identitytoolkit.googleapis.com";
pub const DEFAULT_TOKEN_BASE_URL: &str = "https://securetoken.googleapis.com";
pub const DEFAULT_STORAGE_BASE_URL: &str = "https://firebasestorage.googleapis.com";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FirebaseConfig {
    pub bucket: String,
    #[serde(default)]
    pub prefix: Option<String>,
    pub email: String,
}

impl FirebaseConfig {
    pub fn normalized(
        bucket: &str,
        prefix: Option<&str>,
        email: &str,
    ) -> Result<Self, String> {
        let trimmed_bucket = bucket
            .trim()
            .trim_start_matches("gs://")
            .trim_end_matches('/');
        if trimmed_bucket.is_empty()
            || trimmed_bucket.contains('/')
            || trimmed_bucket.contains('\\')
            || trimmed_bucket.contains("..")
            || trimmed_bucket.chars().any(char::is_whitespace)
        {
            return Err("Firebase Storage bucket name is invalid".to_string());
        }

        let trimmed_email = email.trim();
        if trimmed_email.is_empty() || !trimmed_email.contains('@') {
            return Err("A valid Firebase user email is required".to_string());
        }

        let normalized_prefix = match prefix {
            Some(raw) => {
                let cleaned = raw.trim().trim_matches('/').to_string();
                if cleaned.is_empty() {
                    None
                } else if cleaned.contains("..") || cleaned.contains('\\') || cleaned.contains('\0')
                {
                    return Err("Firebase prefix contains invalid path characters".to_string());
                } else {
                    Some(cleaned)
                }
            }
            None => None,
        };

        Ok(Self {
            bucket: trimmed_bucket.to_string(),
            prefix: normalized_prefix,
            email: trimmed_email.to_string(),
        })
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct FirebaseSecrets {
    pub web_api_key: String,
    #[serde(default)]
    pub id_token: Option<String>,
    #[serde(default)]
    pub refresh_token: Option<String>,
    #[serde(default)]
    pub expires_at_ms: Option<i64>,
}

impl FirebaseSecrets {
    pub fn is_token_valid(&self, now_ms: i64) -> bool {
        let has_token = self
            .id_token
            .as_deref()
            .map(|token| !token.trim().is_empty())
            .unwrap_or(false);
        let not_expiring = self
            .expires_at_ms
            .map(|exp| exp > now_ms + 60_000)
            .unwrap_or(false);
        has_token && not_expiring
    }
}

pub(crate) fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

pub(crate) fn load_config(connection: &Connection) -> Result<Option<FirebaseConfig>, String> {
    let Some(value) = config::read_local_value(connection, config::KEY_FIREBASE_CONFIG)? else {
        return Ok(None);
    };
    if value.is_null() {
        return Ok(None);
    }
    let parsed: FirebaseConfig = serde_json::from_value(value)
        .map_err(|error| format!("Stored Firebase config is corrupted: {error}"))?;
    if parsed.bucket.trim().is_empty() || parsed.email.trim().is_empty() {
        return Ok(None);
    }
    Ok(Some(parsed))
}

pub(crate) fn save_config(connection: &Connection, cfg: &FirebaseConfig) -> Result<(), String> {
    let value = serde_json::to_value(cfg)
        .map_err(|error| format!("Failed to serialize Firebase config: {error}"))?;
    config::write_local_value(connection, config::KEY_FIREBASE_CONFIG, &value)
}

pub(crate) fn load_secrets(store: &dyn SecretStore) -> Result<Option<FirebaseSecrets>, String> {
    let Some(raw) = store.load_secret(FIREBASE_SECRETS_KEY)? else {
        return Ok(None);
    };
    let parsed: FirebaseSecrets = serde_json::from_slice(&raw)
        .map_err(|error| format!("Stored Firebase secrets are corrupted: {error}"))?;
    Ok(Some(parsed))
}

pub(crate) fn save_secrets(
    store: &dyn SecretStore,
    secrets: &FirebaseSecrets,
) -> Result<(), String> {
    let raw = serde_json::to_vec(secrets)
        .map_err(|error| format!("Failed to serialize Firebase secrets: {error}"))?;
    store.save_secret(FIREBASE_SECRETS_KEY, &raw)
}

pub(crate) fn clear_config(
    connection: &Connection,
    store: &dyn SecretStore,
) -> Result<(), String> {
    store.delete_secret(FIREBASE_SECRETS_KEY)?;
    config::delete_local_value(connection, config::KEY_FIREBASE_CONFIG)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignInResponse {
    id_token: String,
    refresh_token: String,
    #[serde(default)]
    expires_in: Option<String>,
}

#[derive(Deserialize)]
struct RefreshResponse {
    id_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_in: Option<serde_json::Value>,
}

async fn firebase_error(response: Response, action: &str) -> String {
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    let detail = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|value| {
            value
                .get("error")
                .and_then(|err| {
                    err.get("message")
                        .and_then(|msg| msg.as_str())
                        .or_else(|| err.as_str())
                })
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
    format!("Firebase {action} failed ({}): {detail}", status.as_u16())
}

pub(crate) async fn sign_in_with_password(
    http: &reqwest::Client,
    auth_base_url: &str,
    web_api_key: &str,
    email: &str,
    password: &str,
) -> Result<FirebaseSecrets, String> {
    let key = web_api_key.trim();
    if key.is_empty() {
        return Err("Firebase Web API key is required".to_string());
    }
    let mut url = Url::parse(&format!(
        "{}/v1/accounts:signInWithPassword",
        auth_base_url.trim_end_matches('/')
    ))
    .map_err(|error| format!("Invalid Firebase auth URL: {error}"))?;
    url.query_pairs_mut().append_pair("key", key);

    let body = serde_json::json!({
        "email": email,
        "password": password,
        "returnSecureToken": true,
    });
    let response = http
        .post(url)
        .json(&body)
        .send()
        .await
        .map_err(|error| format!("Firebase sign-in request failed: {error}"))?;
    if !response.status().is_success() {
        return Err(firebase_error(response, "sign-in").await);
    }
    let payload: SignInResponse = response
        .json()
        .await
        .map_err(|error| format!("Invalid Firebase sign-in response: {error}"))?;
    let expires_secs = payload
        .expires_in
        .as_deref()
        .and_then(|raw| raw.parse::<i64>().ok())
        .unwrap_or(3600);
    Ok(FirebaseSecrets {
        web_api_key: key.to_string(),
        id_token: Some(payload.id_token),
        refresh_token: Some(payload.refresh_token),
        expires_at_ms: Some(now_epoch_ms() + expires_secs * 1000),
    })
}

pub(crate) async fn refresh_id_token(
    http: &reqwest::Client,
    token_base_url: &str,
    web_api_key: &str,
    refresh_token: &str,
) -> Result<FirebaseSecrets, String> {
    let mut url = Url::parse(&format!(
        "{}/v1/token",
        token_base_url.trim_end_matches('/')
    ))
    .map_err(|error| format!("Invalid Firebase token URL: {error}"))?;
    url.query_pairs_mut().append_pair("key", web_api_key.trim());

    let form = [
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh_token),
    ];
    let response = http
        .post(url)
        .form(&form)
        .send()
        .await
        .map_err(|error| format!("Firebase token refresh request failed: {error}"))?;
    if !response.status().is_success() {
        return Err(firebase_error(response, "token refresh").await);
    }
    let payload: RefreshResponse = response
        .json()
        .await
        .map_err(|error| format!("Invalid Firebase token refresh response: {error}"))?;
    let expires_secs = payload
        .expires_in
        .as_ref()
        .and_then(|val| {
            val.as_i64()
                .or_else(|| val.as_str().and_then(|s| s.parse::<i64>().ok()))
        })
        .unwrap_or(3600);
    Ok(FirebaseSecrets {
        web_api_key: web_api_key.trim().to_string(),
        id_token: Some(payload.id_token),
        refresh_token: payload
            .refresh_token
            .filter(|value| !value.trim().is_empty())
            .or_else(|| Some(refresh_token.to_string())),
        expires_at_ms: Some(now_epoch_ms() + expires_secs * 1000),
    })
}

/// RFC 3986 percent-encoding for Firebase Storage v0 object paths (`/` -> `%2F`).
pub(crate) fn encode_object_name(full_path: &str) -> String {
    let mut out = String::with_capacity(full_path.len() * 2);
    for byte in full_path.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            other => {
                out.push_str(&format!("%{other:02X}"));
            }
        }
    }
    out
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FirebaseListResponse {
    #[serde(default)]
    items: Vec<FirebaseListItem>,
    #[serde(default)]
    next_page_token: Option<String>,
}

#[derive(Deserialize)]
struct FirebaseListItem {
    name: String,
    #[serde(default)]
    size: Option<serde_json::Value>,
    #[serde(default)]
    updated: Option<String>,
}

pub struct FirebaseStorageBackend {
    http: reqwest::Client,
    config: FirebaseConfig,
    secret_store: Arc<dyn SecretStore>,
    token_base_url: String,
    storage_base_url: String,
}

impl FirebaseStorageBackend {
    pub fn new(
        http: reqwest::Client,
        config: FirebaseConfig,
        secret_store: Arc<dyn SecretStore>,
    ) -> Self {
        Self::with_base_urls(
            http,
            config,
            secret_store,
            DEFAULT_TOKEN_BASE_URL.to_string(),
            DEFAULT_STORAGE_BASE_URL.to_string(),
        )
    }

    pub fn with_base_urls(
        http: reqwest::Client,
        config: FirebaseConfig,
        secret_store: Arc<dyn SecretStore>,
        token_base_url: String,
        storage_base_url: String,
    ) -> Self {
        Self {
            http,
            config,
            secret_store,
            token_base_url: token_base_url.trim_end_matches('/').to_string(),
            storage_base_url: storage_base_url.trim_end_matches('/').to_string(),
        }
    }

    fn full_path(&self, name: &str) -> Result<String, String> {
        validate_sync_filename(name)?;
        match self.config.prefix.as_deref() {
            Some(prefix) if !prefix.is_empty() => Ok(format!("{prefix}/{name}")),
            _ => Ok(name.to_string()),
        }
    }

    async fn ensure_valid_id_token(&self) -> Result<String, String> {
        let secrets = load_secrets(self.secret_store.as_ref())?
            .ok_or_else(|| "Firebase credentials are missing; sign in again".to_string())?;
        if secrets.is_token_valid(now_epoch_ms()) {
            if let Some(token) = secrets.id_token {
                return Ok(token);
            }
        }
        let refresh_token = secrets
            .refresh_token
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "Firebase session expired; sign in again".to_string())?;
        let refreshed = refresh_id_token(
            &self.http,
            &self.token_base_url,
            &secrets.web_api_key,
            &refresh_token,
        )
        .await?;
        save_secrets(self.secret_store.as_ref(), &refreshed)?;
        refreshed
            .id_token
            .ok_or_else(|| "Firebase token refresh returned empty id_token".to_string())
    }

    pub async fn test_connection(&self) -> Result<usize, String> {
        Ok(self.list_files().await?.len())
    }
}

impl SyncStorageBackend for FirebaseStorageBackend {
    fn provider_kind(&self) -> SyncProviderKind {
        SyncProviderKind::Firebase
    }

    fn list_files(&self) -> BoxFuture<'_, Result<Vec<RemoteSyncFile>, String>> {
        Box::pin(async move {
            let id_token = self.ensure_valid_id_token().await?;
            let list_prefix = match self.config.prefix.as_deref() {
                Some(prefix) if !prefix.is_empty() => format!("{prefix}/"),
                _ => String::new(),
            };
            let base = format!(
                "{}/v0/b/{}/o",
                self.storage_base_url, self.config.bucket
            );

            let mut files: Vec<RemoteSyncFile> = Vec::new();
            let mut page_token: Option<String> = None;
            loop {
                let mut url = Url::parse(&base)
                    .map_err(|error| format!("Invalid Firebase Storage list URL: {error}"))?;
                {
                    let mut pairs = url.query_pairs_mut();
                    if !list_prefix.is_empty() {
                        pairs.append_pair("prefix", &list_prefix);
                    }
                    if let Some(token) = page_token.as_deref() {
                        pairs.append_pair("pageToken", token);
                    }
                }
                let response = self
                    .http
                    .get(url)
                    .bearer_auth(&id_token)
                    .send()
                    .await
                    .map_err(|error| format!("Firebase Storage list request failed: {error}"))?;
                if !response.status().is_success() {
                    return Err(firebase_error(response, "storage list").await);
                }
                let page: FirebaseListResponse = response
                    .json()
                    .await
                    .map_err(|error| format!("Invalid Firebase Storage list response: {error}"))?;
                for item in page.items {
                    let relative = if !list_prefix.is_empty() {
                        match item.name.strip_prefix(&list_prefix) {
                            Some(rest) => rest,
                            None => continue,
                        }
                    } else {
                        &item.name
                    };
                    if !is_valid_remote_sync_filename(relative) {
                        continue;
                    }
                    let size = item.size.as_ref().and_then(|val| {
                        val.as_u64()
                            .or_else(|| val.as_str().and_then(|s| s.parse::<u64>().ok()))
                    });
                    files.push(RemoteSyncFile {
                        id: relative.to_string(),
                        name: relative.to_string(),
                        size,
                        modified_time: item.updated,
                    });
                }
                match page.next_page_token.filter(|token| !token.is_empty()) {
                    Some(token) => page_token = Some(token),
                    None => break,
                }
            }
            files.sort_by(|a, b| a.name.cmp(&b.name));
            Ok(files)
        })
    }

    fn download_file<'a>(&'a self, file_id: &'a str) -> BoxFuture<'a, Result<Vec<u8>, String>> {
        Box::pin(async move {
            let id_token = self.ensure_valid_id_token().await?;
            let full = self.full_path(file_id)?;
            let encoded = encode_object_name(&full);
            let url = format!(
                "{}/v0/b/{}/o/{}?alt=media",
                self.storage_base_url, self.config.bucket, encoded
            );
            let response = self
                .http
                .get(&url)
                .bearer_auth(&id_token)
                .send()
                .await
                .map_err(|error| format!("Firebase Storage download request failed: {error}"))?;
            if !response.status().is_success() {
                return Err(firebase_error(response, "storage download").await);
            }
            let bytes = response
                .bytes()
                .await
                .map_err(|error| format!("Failed to read Firebase download body: {error}"))?;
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
            let id_token = self.ensure_valid_id_token().await?;
            let full = self.full_path(name)?;
            let encoded = encode_object_name(&full);
            let size = bytes.len() as u64;
            let url = format!(
                "{}/v0/b/{}/o?uploadType=media&name={}",
                self.storage_base_url, self.config.bucket, encoded
            );
            let response = self
                .http
                .post(&url)
                .bearer_auth(&id_token)
                .header(reqwest::header::CONTENT_TYPE, content_type)
                .body(bytes)
                .send()
                .await
                .map_err(|error| format!("Firebase Storage upload request failed: {error}"))?;
            if !response.status().is_success() {
                return Err(firebase_error(response, "storage upload").await);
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
            let id_token = self.ensure_valid_id_token().await?;
            let full = self.full_path(file_id)?;
            let encoded = encode_object_name(&full);
            let url = format!(
                "{}/v0/b/{}/o/{}",
                self.storage_base_url, self.config.bucket, encoded
            );
            let response = self
                .http
                .delete(&url)
                .bearer_auth(&id_token)
                .send()
                .await
                .map_err(|error| format!("Firebase Storage delete request failed: {error}"))?;
            if response.status().is_success() || response.status().as_u16() == 404 {
                return Ok(());
            }
            Err(firebase_error(response, "storage delete").await)
        })
    }
}
