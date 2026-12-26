//! Google Drive `appDataFolder` transport used by the cloud sync orchestrator.

use std::time::Duration;

use reqwest::multipart::{Form, Part};
use reqwest::Response;
use serde::Deserialize;
use url::Url;

use super::backend::{BoxFuture, RemoteSyncFile, SyncProviderKind, SyncStorageBackend};

const DRIVE_FILES_URL: &str = "https://www.googleapis.com/drive/v3/files";
const DRIVE_UPLOAD_URL: &str = "https://www.googleapis.com/upload/drive/v3/files";
const DRIVE_LIST_FIELDS: &str = "nextPageToken,files(id,name,size,modifiedTime)";
const DRIVE_UPLOAD_FIELDS: &str = "id,name,size,modifiedTime";
const DRIVE_APP_DATA_SPACE: &str = "appDataFolder";

pub(crate) fn build_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|error| format!("Failed to build HTTP client: {error}"))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DriveRawFile {
    id: String,
    name: String,
    #[serde(default)]
    size: Option<String>,
    #[serde(default)]
    modified_time: Option<String>,
}

impl From<DriveRawFile> for RemoteSyncFile {
    fn from(raw: DriveRawFile) -> Self {
        Self {
            id: raw.id,
            name: raw.name,
            size: raw.size.and_then(|value| value.parse::<u64>().ok()),
            modified_time: raw.modified_time,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListResponse {
    #[serde(default)]
    next_page_token: Option<String>,
    #[serde(default)]
    files: Vec<DriveRawFile>,
}

async fn drive_error(response: Response, action: &str) -> String {
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    let detail = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|value| {
            value
                .get("error")
                .and_then(|error| error.get("message"))
                .and_then(|message| message.as_str())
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
    format!("Google Drive {action} failed ({}): {detail}", status.as_u16())
}

fn file_url(file_id: &str) -> Result<String, String> {
    if file_id.trim().is_empty() {
        return Err("Google Drive file id must not be empty".to_string());
    }
    let mut url = Url::parse(DRIVE_FILES_URL)
        .map_err(|error| format!("Invalid Google Drive files URL: {error}"))?;
    url.path_segments_mut()
        .map_err(|_| "Invalid Google Drive files URL".to_string())?
        .push(file_id);
    Ok(url.into())
}

pub struct GoogleDriveClient {
    http: reqwest::Client,
    access_token: String,
}

impl GoogleDriveClient {
    pub fn new(http: reqwest::Client, access_token: String) -> Self {
        Self { http, access_token }
    }
}

/// Alias matching Stage 3D-1 naming.
pub type GoogleDriveBackend = GoogleDriveClient;

impl SyncStorageBackend for GoogleDriveClient {
    fn provider_kind(&self) -> SyncProviderKind {
        SyncProviderKind::GoogleDrive
    }

    fn list_files(&self) -> BoxFuture<'_, Result<Vec<RemoteSyncFile>, String>> {
        Box::pin(async move {
            let mut files: Vec<RemoteSyncFile> = Vec::new();
            let mut page_token: Option<String> = None;
            loop {
                let mut query: Vec<(&str, &str)> = vec![
                    ("spaces", DRIVE_APP_DATA_SPACE),
                    ("pageSize", "1000"),
                    ("fields", DRIVE_LIST_FIELDS),
                ];
                if let Some(token) = page_token.as_deref() {
                    query.push(("pageToken", token));
                }
                let response = self
                    .http
                    .get(DRIVE_FILES_URL)
                    .bearer_auth(&self.access_token)
                    .query(&query)
                    .send()
                    .await
                    .map_err(|error| format!("Google Drive file list request failed: {error}"))?;
                if !response.status().is_success() {
                    return Err(drive_error(response, "file list").await);
                }
                let page: ListResponse = response
                    .json()
                    .await
                    .map_err(|error| format!("Invalid Google Drive file list response: {error}"))?;
                files.extend(page.files.into_iter().map(RemoteSyncFile::from));
                match page.next_page_token.filter(|token| !token.is_empty()) {
                    Some(token) => page_token = Some(token),
                    None => break,
                }
            }
            Ok(files)
        })
    }

    fn download_file<'a>(&'a self, file_id: &'a str) -> BoxFuture<'a, Result<Vec<u8>, String>> {
        Box::pin(async move {
            let url = file_url(file_id)?;
            let response = self
                .http
                .get(url)
                .query(&[("alt", "media")])
                .bearer_auth(&self.access_token)
                .send()
                .await
                .map_err(|error| format!("Google Drive download request failed: {error}"))?;
            if !response.status().is_success() {
                return Err(drive_error(response, "download").await);
            }
            let bytes = response
                .bytes()
                .await
                .map_err(|error| format!("Failed to read Google Drive download body: {error}"))?;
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
            let metadata = serde_json::json!({
                "name": name,
                "parents": [DRIVE_APP_DATA_SPACE],
            });
            let metadata_part = Part::text(metadata.to_string())
                .mime_str("application/json")
                .map_err(|error| format!("Failed to build Drive upload metadata part: {error}"))?;
            let content_part = Part::bytes(bytes)
                .file_name(name.to_string())
                .mime_str(content_type)
                .map_err(|error| format!("Failed to build Drive upload content part: {error}"))?;
            let form = Form::new()
                .part("metadata", metadata_part)
                .part("file", content_part);
            let response = self
                .http
                .post(DRIVE_UPLOAD_URL)
                .query(&[("uploadType", "multipart"), ("fields", DRIVE_UPLOAD_FIELDS)])
                .bearer_auth(&self.access_token)
                .multipart(form)
                .send()
                .await
                .map_err(|error| format!("Google Drive upload request failed: {error}"))?;
            if !response.status().is_success() {
                return Err(drive_error(response, "upload").await);
            }
            let raw: DriveRawFile = response
                .json()
                .await
                .map_err(|error| format!("Invalid Google Drive upload response: {error}"))?;
            let file: RemoteSyncFile = raw.into();
            if file.id.trim().is_empty() || file.name.trim().is_empty() {
                return Err("Google Drive upload response is missing file id".to_string());
            }
            Ok(file)
        })
    }

    fn delete_file<'a>(&'a self, file_id: &'a str) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move {
            let url = file_url(file_id)?;
            let response = self
                .http
                .delete(url)
                .bearer_auth(&self.access_token)
                .send()
                .await
                .map_err(|error| format!("Google Drive delete request failed: {error}"))?;
            if response.status().is_success() || response.status().as_u16() == 404 {
                return Ok(());
            }
            Err(drive_error(response, "delete").await)
        })
    }
}

#[cfg(test)]
pub(crate) struct InMemoryDriveClient {
    provider: SyncProviderKind,
    files: std::sync::Mutex<std::collections::BTreeMap<String, (String, Vec<u8>)>>,
    next_id: std::sync::atomic::AtomicU64,
    pub fail_uploads: std::sync::atomic::AtomicBool,
    pub fail_downloads: std::sync::atomic::AtomicBool,
    pub fail_deletes: std::sync::atomic::AtomicBool,
    pub upload_calls: std::sync::atomic::AtomicUsize,
    pub delete_calls: std::sync::atomic::AtomicUsize,
}

#[cfg(test)]
impl InMemoryDriveClient {
    pub(crate) fn new() -> Self {
        Self::with_provider(SyncProviderKind::GoogleDrive)
    }

    pub(crate) fn with_provider(provider: SyncProviderKind) -> Self {
        Self {
            provider,
            files: std::sync::Mutex::new(std::collections::BTreeMap::new()),
            next_id: std::sync::atomic::AtomicU64::new(1),
            fail_uploads: std::sync::atomic::AtomicBool::new(false),
            fail_downloads: std::sync::atomic::AtomicBool::new(false),
            fail_deletes: std::sync::atomic::AtomicBool::new(false),
            upload_calls: std::sync::atomic::AtomicUsize::new(0),
            delete_calls: std::sync::atomic::AtomicUsize::new(0),
        }
    }

    pub(crate) fn insert_file(&self, name: &str, content: Vec<u8>) -> RemoteSyncFile {
        let id = format!(
            "drive-file-{}",
            self.next_id
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
        );
        let size = Some(content.len() as u64);
        let mut files = self.files.lock().expect("drive files lock");
        files.insert(id.clone(), (name.to_string(), content));
        RemoteSyncFile {
            id,
            name: name.to_string(),
            size,
            modified_time: None,
        }
    }

    pub(crate) fn snapshot(&self) -> Vec<(RemoteSyncFile, Vec<u8>)> {
        let files = self.files.lock().expect("drive files lock");
        files
            .iter()
            .map(|(id, (name, content))| {
                (
                    RemoteSyncFile {
                        id: id.clone(),
                        name: name.clone(),
                        size: Some(content.len() as u64),
                        modified_time: None,
                    },
                    content.clone(),
                )
            })
            .collect()
    }

    pub(crate) fn file_names(&self) -> Vec<String> {
        let files = self.files.lock().expect("drive files lock");
        files.values().map(|(name, _)| name.clone()).collect()
    }
}

#[cfg(test)]
impl SyncStorageBackend for InMemoryDriveClient {
    fn provider_kind(&self) -> SyncProviderKind {
        self.provider
    }

    fn list_files(&self) -> BoxFuture<'_, Result<Vec<RemoteSyncFile>, String>> {
        Box::pin(async move {
            Ok(self.snapshot().into_iter().map(|(file, _)| file).collect())
        })
    }

    fn download_file<'a>(&'a self, file_id: &'a str) -> BoxFuture<'a, Result<Vec<u8>, String>> {
        Box::pin(async move {
            if self
                .fail_downloads
                .load(std::sync::atomic::Ordering::SeqCst)
            {
                return Err("simulated download failure".to_string());
            }
            let files = self.files.lock().map_err(|_| "drive files lock poisoned")?;
            files
                .get(file_id)
                .map(|(_, content)| content.clone())
                .ok_or_else(|| format!("remote file '{file_id}' not found"))
        })
    }

    fn upload_file<'a>(
        &'a self,
        name: &'a str,
        _content_type: &'a str,
        bytes: Vec<u8>,
    ) -> BoxFuture<'a, Result<RemoteSyncFile, String>> {
        Box::pin(async move {
            self.upload_calls
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if self
                .fail_uploads
                .load(std::sync::atomic::Ordering::SeqCst)
            {
                return Err("simulated upload failure".to_string());
            }
            Ok(self.insert_file(name, bytes))
        })
    }

    fn delete_file<'a>(&'a self, file_id: &'a str) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move {
            self.delete_calls
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if self
                .fail_deletes
                .load(std::sync::atomic::Ordering::SeqCst)
            {
                return Err("simulated delete failure".to_string());
            }
            let mut files = self.files.lock().map_err(|_| "drive files lock poisoned")?;
            files.remove(file_id);
            Ok(())
        })
    }
}
