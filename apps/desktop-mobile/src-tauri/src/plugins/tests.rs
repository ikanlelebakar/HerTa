use std::collections::BTreeMap;
use std::net::IpAddr;
use std::sync::{Arc, Mutex};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use crate::crypto::{FallbackSecretStore, InMemorySecretStore};
use crate::db::{connection, migrations};

use super::commands::{
    delete_plugin_secret_with_store, load_plugin_secret_with_store, save_plugin_secret_with_store,
};
use super::http::{
    execute_plugin_http_fetch, execute_plugin_http_fetch_inner, is_private_or_special_ip,
    validate_url, PluginHttpRequest,
};

async fn spawn_mock_http_server(raw_response: String) -> String {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind loopback mock server");
    let addr = listener.local_addr().expect("mock server addr");
    tokio::spawn(async move {
        if let Ok((mut stream, _)) = listener.accept().await {
            let mut buf = [0u8; 2048];
            let _ = stream.read(&mut buf).await;
            let _ = stream.write_all(raw_response.as_bytes()).await;
            let _ = stream.shutdown().await;
        }
    });
    format!("http://{addr}")
}

#[test]
fn url_validation_rejects_non_https_disallowed_domains_credentials_and_ssrf_ips() {
    let allowed = vec!["api.allowed.example".to_string()];

    // Non-HTTPS rejected
    assert!(validate_url("http://api.allowed.example/data", &allowed, false).is_err());

    // Disallowed domain rejected
    assert!(validate_url("https://evil.example/data", &allowed, false).is_err());

    // Embedded credentials rejected
    assert!(validate_url("https://user:pass@api.allowed.example/data", &allowed, false).is_err());

    // Private / loopback SSRF IP literals rejected
    for bad in [
        "https://127.0.0.1/admin",
        "https://10.0.0.1/internal",
        "https://169.254.169.254/latest/meta-data/",
        "https://[::1]/secret",
        "https://localhost/secret",
    ] {
        assert!(
            validate_url(bad, &allowed, false).is_err(),
            "expected {bad} to be rejected"
        );
    }

    // Valid allowlisted HTTPS URL accepted
    assert!(validate_url("https://api.allowed.example/v1/rates", &allowed, false).is_ok());

    // Direct IP classification covers loopback, RFC1918, link-local, CGNAT, and IPv6 ULA
    for ip_str in [
        "127.0.0.1",
        "10.0.0.1",
        "172.16.0.1",
        "192.168.1.1",
        "169.254.169.254",
        "100.64.0.1",
        "::1",
        "fc00::1",
        "fe80::1",
    ] {
        let ip: IpAddr = ip_str.parse().expect("valid IP");
        assert!(is_private_or_special_ip(ip), "expected {ip_str} to be blocked");
    }
    let public_ip: IpAddr = "93.184.216.34".parse().expect("public IP");
    assert!(!is_private_or_special_ip(public_ip));
}

#[tokio::test]
async fn plugin_http_fetch_succeeds_within_cap_and_rejects_oversized_and_disallowed_redirects() {
    // 1. Production entrypoint rejects non-HTTPS immediately
    let prod_err = execute_plugin_http_fetch(PluginHttpRequest {
        url: "http://api.allowed.example/test".to_string(),
        method: "GET".to_string(),
        headers: None,
        body: None,
        allowed_domains: vec!["api.allowed.example".to_string()],
        timeout_ms: Some(2000),
        max_bytes: Some(1024),
    })
    .await;
    assert!(prod_err.is_err());

    // 2. Loopback mock server success within cap
    let ok_body = r#"{"price":16250}"#;
    let ok_resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        ok_body.len(),
        ok_body
    );
    let ok_url = spawn_mock_http_server(ok_resp).await;
    let res = execute_plugin_http_fetch_inner(
        PluginHttpRequest {
            url: format!("{ok_url}/rates"),
            method: "GET".to_string(),
            headers: Some(BTreeMap::from([("X-Test".to_string(), "1".to_string())])),
            body: None,
            allowed_domains: vec!["127.0.0.1".to_string()],
            timeout_ms: Some(2000),
            max_bytes: Some(1024),
        },
        true,
    )
    .await
    .expect("loopback mock fetch should succeed");
    assert!(res.ok);
    assert_eq!(res.status, 200);
    assert_eq!(res.body, ok_body);
    assert_eq!(
        res.headers.get("content-type").map(String::as_str),
        Some("application/json")
    );

    // 3. Oversized response rejected
    let big_body = "X".repeat(2048);
    let big_resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        big_body.len(),
        big_body
    );
    let big_url = spawn_mock_http_server(big_resp).await;
    let size_err = execute_plugin_http_fetch_inner(
        PluginHttpRequest {
            url: format!("{big_url}/big"),
            method: "GET".to_string(),
            headers: None,
            body: None,
            allowed_domains: vec!["127.0.0.1".to_string()],
            timeout_ms: Some(2000),
            max_bytes: Some(512),
        },
        true,
    )
    .await;
    assert!(
        size_err
            .as_ref()
            .err()
            .map(|e| e.contains("exceeded maximum allowed size"))
            .unwrap_or(false),
        "expected size cap error, got {size_err:?}"
    );

    // 4. Redirect to disallowed domain rejected
    let redir_resp = "HTTP/1.1 302 Found\r\nLocation: https://evil.example/steal\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string();
    let redir_url = spawn_mock_http_server(redir_resp).await;
    let redir_err = execute_plugin_http_fetch_inner(
        PluginHttpRequest {
            url: format!("{redir_url}/redirect"),
            method: "GET".to_string(),
            headers: None,
            body: None,
            allowed_domains: vec!["127.0.0.1".to_string()],
            timeout_ms: Some(2000),
            max_bytes: Some(1024),
        },
        true,
    )
    .await;
    assert!(
        redir_err
            .as_ref()
            .err()
            .map(|e| e.contains("Redirect target blocked"))
            .unwrap_or(false),
        "expected redirect block error, got {redir_err:?}"
    );
}

#[test]
fn plugin_secret_round_trip_validates_names_and_emits_zero_crdt_oplog_rows() {
    let mem_store = InMemorySecretStore::new();
    save_plugin_secret_with_store(&mem_store, "acme.fx-feed", "api_key", "secret-val-1")
        .expect("save secret");
    assert_eq!(
        load_plugin_secret_with_store(&mem_store, "acme.fx-feed", "api_key").expect("load"),
        Some("secret-val-1".to_string())
    );
    delete_plugin_secret_with_store(&mem_store, "acme.fx-feed", "api_key").expect("delete");
    assert_eq!(
        load_plugin_secret_with_store(&mem_store, "acme.fx-feed", "api_key").expect("load after delete"),
        None
    );

    // Invalid plugin_id / key names rejected
    assert!(save_plugin_secret_with_store(&mem_store, "BAD ID!", "api_key", "x").is_err());
    assert!(save_plugin_secret_with_store(&mem_store, "acme.fx-feed", "bad:key", "x").is_err());

    // Even when backed by SQLite FallbackSecretStore (local_config), 0 crdt_oplog rows are emitted
    let mut conn = connection::open_in_memory().expect("open in-memory sqlite");
    migrations::run(&mut conn).expect("run migrations");
    let shared = Arc::new(Mutex::new(conn));
    let fallback_store = FallbackSecretStore::new(None, Arc::clone(&shared));

    save_plugin_secret_with_store(&fallback_store, "acme.fx-feed", "api_key", "fallback-secret")
        .expect("save fallback secret");
    assert_eq!(
        load_plugin_secret_with_store(&fallback_store, "acme.fx-feed", "api_key").expect("load"),
        Some("fallback-secret".to_string())
    );
    delete_plugin_secret_with_store(&fallback_store, "acme.fx-feed", "api_key").expect("delete");

    let oplog_count: i64 = shared
        .lock()
        .expect("lock sqlite")
        .query_row("SELECT COUNT(*) FROM crdt_oplog", [], |row| row.get(0))
        .expect("count crdt_oplog");
    assert_eq!(oplog_count, 0, "plugin secrets must never emit crdt_oplog rows");
}
