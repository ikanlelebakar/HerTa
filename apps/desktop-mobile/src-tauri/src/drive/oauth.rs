//! Google Drive BYOK OAuth 2.0 Authorization Code + PKCE helpers.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::Url;

use crate::crypto::SecretStore;

pub const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
pub const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
pub const DRIVE_APP_DATA_SCOPE: &str = "https://www.googleapis.com/auth/drive.appdata";
pub const OAUTH_CALLBACK_PATH: &str = "/oauth/callback";

pub const DRIVE_CLIENT_ID_KEY: &str = "drive_oauth_client_id";
pub const DRIVE_CLIENT_SECRET_KEY: &str = "drive_oauth_client_secret";
pub const DRIVE_TOKENS_KEY: &str = "drive_oauth_tokens";

const OAUTH_TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Clone, Serialize, Deserialize)]
pub struct OAuthTokens {
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: Option<String>,
    pub expires_at: i64,
    #[serde(default)]
    pub token_type: Option<String>,
}

impl OAuthTokens {
    pub fn is_expiring(&self, now_epoch_secs: i64) -> bool {
        self.expires_at <= now_epoch_secs + 60
    }
}

#[derive(Debug, Clone)]
pub struct PkcePair {
    pub verifier: String,
    pub challenge: String,
    pub state: String,
}

fn random_urlsafe(bytes_len: usize) -> String {
    let mut bytes = vec![0u8; bytes_len];
    OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn now_epoch_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

pub fn generate_pkce() -> PkcePair {
    let verifier = random_urlsafe(48);
    let digest = Sha256::digest(verifier.as_bytes());
    let challenge = URL_SAFE_NO_PAD.encode(digest);
    let state = random_urlsafe(24);
    PkcePair {
        verifier,
        challenge,
        state,
    }
}

pub fn build_auth_url(
    client_id: &str,
    redirect_uri: &str,
    state: &str,
    code_challenge: &str,
) -> Result<String, String> {
    let mut url = Url::parse(GOOGLE_AUTH_URL)
        .map_err(|error| format!("Invalid Google auth URL: {error}"))?;
    url.query_pairs_mut()
        .append_pair("client_id", client_id)
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("response_type", "code")
        .append_pair("scope", DRIVE_APP_DATA_SCOPE)
        .append_pair("access_type", "offline")
        .append_pair("prompt", "consent")
        .append_pair("code_challenge", code_challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("state", state);
    Ok(url.into())
}

pub(crate) fn load_tokens(store: &dyn SecretStore) -> Result<Option<OAuthTokens>, String> {
    let Some(raw) = store.load_secret(DRIVE_TOKENS_KEY)? else {
        return Ok(None);
    };
    let tokens: OAuthTokens = serde_json::from_slice(&raw)
        .map_err(|error| format!("Stored Google Drive tokens are corrupted: {error}"))?;
    Ok(Some(tokens))
}

pub(crate) fn save_tokens(store: &dyn SecretStore, tokens: &OAuthTokens) -> Result<(), String> {
    let raw = serde_json::to_vec(tokens)
        .map_err(|error| format!("Failed to serialize Google Drive tokens: {error}"))?;
    store.save_secret(DRIVE_TOKENS_KEY, &raw)
}

pub(crate) fn load_client_credentials(
    store: &dyn SecretStore,
) -> Result<Option<(String, Option<String>)>, String> {
    let Some(id_raw) = store.load_secret(DRIVE_CLIENT_ID_KEY)? else {
        return Ok(None);
    };
    let client_id = String::from_utf8(id_raw)
        .map_err(|_| "Stored Google OAuth client ID is not valid UTF-8".to_string())?;
    if client_id.trim().is_empty() {
        return Ok(None);
    }
    let secret = store
        .load_secret(DRIVE_CLIENT_SECRET_KEY)?
        .map(String::from_utf8)
        .transpose()
        .map_err(|_| "Stored Google OAuth client secret is not valid UTF-8".to_string())?
        .filter(|value| !value.trim().is_empty());
    Ok(Some((client_id, secret)))
}

pub(crate) fn save_client_credentials(
    store: &dyn SecretStore,
    client_id: &str,
    client_secret: Option<&str>,
) -> Result<(), String> {
    store.save_secret(DRIVE_CLIENT_ID_KEY, client_id.as_bytes())?;
    match client_secret.map(str::trim).filter(|value| !value.is_empty()) {
        Some(secret) => store.save_secret(DRIVE_CLIENT_SECRET_KEY, secret.as_bytes()),
        None => store.delete_secret(DRIVE_CLIENT_SECRET_KEY),
    }
}

pub(crate) async fn refresh_access_token(
    http: &reqwest::Client,
    client_id: &str,
    client_secret: Option<&str>,
    refresh_token: &str,
) -> Result<OAuthTokens, String> {
    let mut form: Vec<(&str, &str)> = vec![
        ("client_id", client_id),
        ("refresh_token", refresh_token),
        ("grant_type", "refresh_token"),
    ];
    if let Some(secret) = client_secret {
        form.push(("client_secret", secret));
    }
    let response = http
        .post(GOOGLE_TOKEN_URL)
        .form(&form)
        .send()
        .await
        .map_err(|error| format!("Google token refresh request failed: {error}"))?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|error| format!("Failed to read Google token refresh response: {error}"))?;
    if !status.is_success() {
        return Err(format!(
            "Google token refresh failed ({}): {}",
            status.as_u16(),
            token_error_message(&body)
        ));
    }
    let payload: TokenResponse = serde_json::from_str(&body)
        .map_err(|error| format!("Invalid Google token refresh response: {error}"))?;
    Ok(payload.into_tokens(Some(refresh_token)))
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_in: Option<i64>,
    #[serde(default)]
    token_type: Option<String>,
    #[serde(default)]
    scope: Option<String>,
}

impl TokenResponse {
    fn into_tokens(self, fallback_refresh: Option<&str>) -> OAuthTokens {
        let expires_in = self.expires_in.unwrap_or(3600);
        OAuthTokens {
            access_token: self.access_token,
            refresh_token: self
                .refresh_token
                .filter(|value| !value.is_empty())
                .or_else(|| fallback_refresh.map(str::to_string)),
            expires_at: now_epoch_secs() + expires_in,
            token_type: self.token_type,
        }
    }
}

pub(crate) fn validate_granted_scope(scope: Option<&str>) -> Result<(), String> {
    let Some(scope) = scope.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(());
    };
    let scopes: Vec<&str> = scope.split_whitespace().collect();
    if scopes.iter().any(|item| *item != DRIVE_APP_DATA_SCOPE) {
        return Err("Google OAuth granted unexpected scopes".to_string());
    }
    Ok(())
}

fn token_error_message(body: &str) -> String {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(body) else {
        return "unexpected response".to_string();
    };
    value
        .get("error")
        .and_then(|error| error.as_str())
        .map(str::to_string)
        .unwrap_or_else(|| "unexpected response".to_string())
}

async fn exchange_code(
    http: &reqwest::Client,
    client_id: &str,
    client_secret: Option<&str>,
    code: &str,
    redirect_uri: &str,
    verifier: &str,
) -> Result<OAuthTokens, String> {
    let mut form: Vec<(&str, &str)> = vec![
        ("client_id", client_id),
        ("code", code),
        ("code_verifier", verifier),
        ("grant_type", "authorization_code"),
        ("redirect_uri", redirect_uri),
    ];
    if let Some(secret) = client_secret {
        form.push(("client_secret", secret));
    }
    let response = http
        .post(GOOGLE_TOKEN_URL)
        .form(&form)
        .send()
        .await
        .map_err(|error| format!("Google token exchange request failed: {error}"))?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|error| format!("Failed to read Google token response: {error}"))?;
    if !status.is_success() {
        return Err(format!(
            "Google token exchange failed ({}): {}",
            status.as_u16(),
            token_error_message(&body)
        ));
    }
    let payload: TokenResponse = serde_json::from_str(&body)
        .map_err(|error| format!("Invalid Google token response: {error}"))?;
    validate_granted_scope(payload.scope.as_deref())?;
    Ok(payload.into_tokens(None))
}

async fn respond(mut stream: tokio::net::TcpStream, status: &str, body: &str) {
    use tokio::io::AsyncWriteExt;
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        body.len(),
        body
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

pub(crate) async fn wait_for_callback(
    listener: tokio::net::TcpListener,
    expected_state: &str,
) -> Result<String, String> {
    use tokio::io::AsyncReadExt;
    loop {
        let (mut stream, _) = listener
            .accept()
            .await
            .map_err(|error| format!("OAuth callback listener failed: {error}"))?;
        let mut buffer = vec![0u8; 8192];
        let read = match tokio::time::timeout(Duration::from_secs(10), stream.read(&mut buffer)).await {
            Ok(Ok(read)) => read,
            _ => {
                respond(
                    stream,
                    "400 Bad Request",
                    "<html><body>Invalid callback request.</body></html>",
                )
                .await;
                continue;
            }
        };
        let request = String::from_utf8_lossy(&buffer[..read]);
        let target = request
            .lines()
            .next()
            .and_then(|line| line.split_whitespace().nth(1))
            .unwrap_or("");
        let Some((path, query)) = target.split_once('?') else {
            respond(
                stream,
                "404 Not Found",
                "<html><body>Not found.</body></html>",
            )
            .await;
            continue;
        };
        if path != OAUTH_CALLBACK_PATH {
            respond(
                stream,
                "404 Not Found",
                "<html><body>Not found.</body></html>",
            )
            .await;
            continue;
        }
        let mut code: Option<String> = None;
        let mut state: Option<String> = None;
        let mut error: Option<String> = None;
        for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
            match key.as_ref() {
                "code" => code = Some(value.into_owned()),
                "state" => state = Some(value.into_owned()),
                "error" => error = Some(value.into_owned()),
                _ => {}
            }
        }
        if let Some(error) = error {
            respond(
                stream,
                "400 Bad Request",
                "<html><body>Google authorization was not completed. You can close this window.</body></html>",
            )
            .await;
            return Err(format!("Google OAuth authorization failed: {error}"));
        }
        if state.as_deref() != Some(expected_state) {
            respond(
                stream,
                "400 Bad Request",
                "<html><body>OAuth state mismatch. You can close this window.</body></html>",
            )
            .await;
            return Err("Google OAuth state mismatch".to_string());
        }
        let Some(code) = code.filter(|value| !value.is_empty()) else {
            respond(
                stream,
                "400 Bad Request",
                "<html><body>Missing OAuth authorization code.</body></html>",
            )
            .await;
            return Err("Google OAuth callback is missing authorization code".to_string());
        };
        respond(
            stream,
            "200 OK",
            "<html><body><p>HerTa is connected to Google Drive.</p><p>You can close this window and return to HerTa.</p></body></html>",
        )
        .await;
        return Ok(code);
    }
}

/// Run the loopback OAuth PKCE flow. The opener closure is injected so tests
/// can verify URL construction without launching a browser.
pub(crate) async fn run_oauth_connect<F>(
    http: &reqwest::Client,
    client_id: &str,
    client_secret: Option<&str>,
    opener: F,
) -> Result<OAuthTokens, String>
where
    F: FnOnce(&str) -> Result<(), String>,
{
    if client_id.trim().is_empty() {
        return Err("Google OAuth client ID is required".to_string());
    }
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|error| format!("Failed to bind OAuth loopback listener: {error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("Failed to read OAuth loopback address: {error}"))?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}{OAUTH_CALLBACK_PATH}");
    let pkce = generate_pkce();
    let auth_url = build_auth_url(client_id, &redirect_uri, &pkce.state, &pkce.challenge)?;
    opener(&auth_url)?;
    let code = tokio::time::timeout(
        OAUTH_TIMEOUT,
        wait_for_callback(listener, &pkce.state),
    )
    .await
    .map_err(|_| "Google OAuth timed out waiting for browser callback".to_string())??;
    exchange_code(
        http,
        client_id,
        client_secret,
        &code,
        &redirect_uri,
        &pkce.verifier,
    )
    .await
}
