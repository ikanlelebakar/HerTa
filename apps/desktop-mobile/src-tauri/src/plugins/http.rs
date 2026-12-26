//! Defense-in-depth outbound HTTP client for sandboxed HerTa plugins.
//!
//! Enforces HTTPS-only, manifest domain allowlist, private/loopback IP SSRF guards,
//! safe redirect re-validation, bounded timeouts, and streaming response byte caps.

use std::collections::BTreeMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::time::Duration;

use reqwest::header::{HeaderMap, HeaderName, HeaderValue, LOCATION};
use reqwest::{Method, redirect};
use serde::{Deserialize, Serialize};
use url::{Host, Url};

pub const DEFAULT_TIMEOUT_MS: u64 = 10_000;
pub const MAX_TIMEOUT_MS: u64 = 15_000;
pub const DEFAULT_MAX_BYTES: usize = 1024 * 1024;
pub const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
const MAX_REDIRECTS: usize = 3;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginHttpRequest {
    pub url: String,
    pub method: String,
    #[serde(default)]
    pub headers: Option<BTreeMap<String, String>>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub allowed_domains: Vec<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub max_bytes: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginHttpResponse {
    pub ok: bool,
    pub status: u16,
    pub headers: BTreeMap<String, String>,
    pub body: String,
}

pub fn is_private_or_special_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_private_or_special_v4(v4),
        IpAddr::V6(v6) => is_private_or_special_v6(v6),
    }
}

fn is_private_or_special_v4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
        // CGNAT 100.64.0.0/10
        || (o[0] == 100 && (o[1] & 0b1100_0000) == 64)
        // Benchmarking 198.18.0.0/15
        || (o[0] == 198 && (o[1] == 18 || o[1] == 19))
        // Reserved 240.0.0.0/4
        || o[0] >= 240
}

fn is_private_or_special_v6(ip: Ipv6Addr) -> bool {
    if let Some(mapped) = ip.to_ipv4_mapped() {
        return is_private_or_special_v4(mapped);
    }
    let seg0 = ip.segments()[0];
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        // Unique Local Addresses fc00::/7
        || (seg0 & 0xfe00) == 0xfc00
        // Link-local fe80::/10
        || (seg0 & 0xffc0) == 0xfe80
}

fn is_valid_allowed_domain_entry(domain: &str) -> bool {
    let trimmed = domain.trim().to_ascii_lowercase();
    if trimmed.is_empty() || trimmed.len() > 253 {
        return false;
    }
    if trimmed.contains('*')
        || trimmed.contains('/')
        || trimmed.contains(':')
        || trimmed.contains('@')
        || trimmed.chars().any(char::is_whitespace)
    {
        return false;
    }
    if trimmed == "localhost"
        || trimmed.ends_with(".localhost")
        || trimmed.ends_with(".local")
        || trimmed.ends_with(".internal")
    {
        return false;
    }
    if trimmed.parse::<IpAddr>().is_ok() {
        return false;
    }
    let labels: Vec<&str> = trimmed.split('.').collect();
    if labels.len() < 2 {
        return false;
    }
    labels.iter().all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    })
}

fn parse_method(method: &str) -> Result<Method, String> {
    match method.trim().to_ascii_uppercase().as_str() {
        "GET" => Ok(Method::GET),
        "POST" => Ok(Method::POST),
        "PUT" => Ok(Method::PUT),
        "PATCH" => Ok(Method::PATCH),
        "DELETE" => Ok(Method::DELETE),
        other => Err(format!("Unsupported HTTP method: {other}")),
    }
}

pub(crate) fn validate_url(
    url_str: &str,
    allowed_domains: &[String],
    allow_test_loopback: bool,
) -> Result<Url, String> {
    let parsed = Url::parse(url_str.trim()).map_err(|error| format!("Invalid URL: {error}"))?;

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("URLs with embedded credentials are not allowed".to_string());
    }

    let host = parsed
        .host()
        .ok_or_else(|| "URL must contain a host".to_string())?;

    if allow_test_loopback {
        if let Host::Ipv4(ip) = host {
            if ip.is_loopback() && parsed.scheme() == "http" {
                let allowed = allowed_domains
                    .iter()
                    .any(|entry| entry.trim().eq_ignore_ascii_case("127.0.0.1"));
                if !allowed {
                    return Err("Loopback test host is not in allowed_domains".to_string());
                }
                return Ok(parsed);
            }
        }
    }

    if parsed.scheme() != "https" {
        return Err("Only https:// URLs are allowed for plugin HTTP requests".to_string());
    }

    match host {
        Host::Ipv4(ip) => {
            if is_private_or_special_ip(IpAddr::V4(ip)) {
                return Err(format!("Blocked private or loopback IP address: {ip}"));
            }
            return Err("Raw IP addresses are not allowed; use an allowlisted domain".to_string());
        }
        Host::Ipv6(ip) => {
            if is_private_or_special_ip(IpAddr::V6(ip)) {
                return Err(format!("Blocked private or loopback IPv6 address: {ip}"));
            }
            return Err("Raw IPv6 addresses are not allowed; use an allowlisted domain".to_string());
        }
        Host::Domain(domain) => {
            let normalized = domain.to_ascii_lowercase();
            if !is_valid_allowed_domain_entry(&normalized) {
                return Err(format!("Blocked non-public or invalid host: {normalized}"));
            }
            let permitted = allowed_domains.iter().any(|entry| {
                is_valid_allowed_domain_entry(entry)
                    && entry.trim().eq_ignore_ascii_case(&normalized)
            });
            if !permitted {
                return Err(format!(
                    "Domain \"{normalized}\" is not in plugin allowed_domains"
                ));
            }
        }
    }

    Ok(parsed)
}

async fn verify_dns_not_private(url: &Url) -> Result<(), String> {
    let host = url
        .host_str()
        .ok_or_else(|| "URL host is missing".to_string())?;
    let port = url.port_or_known_default().unwrap_or(443);
    let addrs = tokio::net::lookup_host((host, port))
        .await
        .map_err(|error| format!("DNS resolution failed for {host}: {error}"))?;
    let mut resolved_any = false;
    for addr in addrs {
        resolved_any = true;
        if is_private_or_special_ip(addr.ip()) {
            return Err(format!(
                "Blocked SSRF target: {host} resolved to private/loopback IP {}",
                addr.ip()
            ));
        }
    }
    if !resolved_any {
        return Err(format!("DNS resolution returned no addresses for {host}"));
    }
    Ok(())
}

pub async fn execute_plugin_http_fetch(
    request: PluginHttpRequest,
) -> Result<PluginHttpResponse, String> {
    execute_plugin_http_fetch_inner(request, false).await
}

pub(crate) async fn execute_plugin_http_fetch_inner(
    request: PluginHttpRequest,
    allow_test_loopback: bool,
) -> Result<PluginHttpResponse, String> {
    let method = parse_method(&request.method)?;
    let timeout_ms = request
        .timeout_ms
        .unwrap_or(DEFAULT_TIMEOUT_MS)
        .clamp(500, MAX_TIMEOUT_MS);
    let max_bytes = request
        .max_bytes
        .unwrap_or(DEFAULT_MAX_BYTES)
        .clamp(1, MAX_RESPONSE_BYTES);

    let mut header_map = HeaderMap::new();
    if let Some(headers) = &request.headers {
        for (name, value) in headers {
            let parsed_name = HeaderName::from_bytes(name.as_bytes())
                .map_err(|error| format!("Invalid header name \"{name}\": {error}"))?;
            let parsed_value = HeaderValue::from_str(value)
                .map_err(|error| format!("Invalid header value for \"{name}\": {error}"))?;
            header_map.insert(parsed_name, parsed_value);
        }
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(timeout_ms))
        .redirect(redirect::Policy::none())
        .build()
        .map_err(|error| format!("Failed to build plugin HTTP client: {error}"))?;

    let mut current_url = validate_url(&request.url, &request.allowed_domains, allow_test_loopback)?;
    let mut current_method = method;
    let mut current_body = request.body;

    for hop in 0..=MAX_REDIRECTS {
        if !allow_test_loopback {
            verify_dns_not_private(&current_url).await?;
        }

        let mut builder = client
            .request(current_method.clone(), current_url.clone())
            .headers(header_map.clone());
        if let Some(body) = current_body.clone() {
            builder = builder.body(body);
        }

        let mut response = builder
            .send()
            .await
            .map_err(|error| format!("Plugin HTTP request failed: {error}"))?;

        let status = response.status();
        if status.is_redirection() {
            if hop == MAX_REDIRECTS {
                return Err("Too many HTTP redirects".to_string());
            }
            let location = response
                .headers()
                .get(LOCATION)
                .and_then(|value| value.to_str().ok())
                .ok_or_else(|| "Redirect response missing Location header".to_string())?;
            let next_url = current_url
                .join(location)
                .map_err(|error| format!("Invalid redirect URL: {error}"))?;
            current_url = validate_url(
                next_url.as_str(),
                &request.allowed_domains,
                allow_test_loopback,
            )
            .map_err(|reason| format!("Redirect target blocked: {reason}"))?;
            if status.as_u16() == 303 || ((status.as_u16() == 301 || status.as_u16() == 302) && current_method == Method::POST) {
                current_method = Method::GET;
                current_body = None;
            }
            continue;
        }

        let mut out_headers = BTreeMap::new();
        for (name, value) in response.headers() {
            if let Ok(text) = value.to_str() {
                out_headers.insert(name.as_str().to_ascii_lowercase(), text.to_string());
            }
        }

        let mut bytes: Vec<u8> = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|error| format!("Failed reading plugin HTTP response: {error}"))?
        {
            if bytes.len().saturating_add(chunk.len()) > max_bytes {
                return Err(format!(
                    "Plugin HTTP response exceeded maximum allowed size of {max_bytes} bytes"
                ));
            }
            bytes.extend_from_slice(&chunk);
        }

        let body = String::from_utf8_lossy(&bytes).into_owned();
        return Ok(PluginHttpResponse {
            ok: status.is_success(),
            status: status.as_u16(),
            headers: out_headers,
            body,
        });
    }

    Err("Too many HTTP redirects".to_string())
}
