use std::sync::Arc;
use std::time::Duration;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use rusqlite::Connection;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::crypto::vault::{
    create_vault_with_params, unlock_with_recovery_key, KdfParams,
};
use crate::crypto::InMemorySecretStore;
use crate::db::commands;
use crate::db::connection::open_in_memory;
use crate::db::migrations::run;
use crate::db::schema_allowlist::find_table;
use crate::db::vault_commands::{self, VAULT_DEK_SECRET_KEY};
use crate::db::DbState;
use crate::sync::engine;
use crate::sync::packet::{SyncConflictChoice, SyncDeltaPacket};
use crate::sync::compaction;

use super::client::InMemoryDriveClient;
use super::oauth;
use super::orchestrator;
use super::{DriveSyncState, DRIVE_BUSY_ERROR};

fn device(device_id: &str) -> (DbState, Arc<InMemorySecretStore>) {
    let mut connection: Connection = open_in_memory().expect("open memory");
    run(&mut connection).expect("run migrations");
    connection
        .execute(
            "INSERT INTO \"sync_metadata\" (\"key\", \"value\") VALUES ('device_id', ?1) \
             ON CONFLICT(\"key\") DO UPDATE SET \"value\" = excluded.\"value\"",
            [device_id],
        )
        .expect("seed device id");
    let store = Arc::new(InMemorySecretStore::new());
    (DbState::with_secret_store(connection, store.clone()), store)
}

fn put_row(state: &DbState, table: &str, value: Value) {
    let spec = find_table(table).expect("known table");
    let row = value.as_object().expect("row object").clone();
    let connection = state.lock().expect("lock connection");
    commands::upsert_row(&connection, spec, &row).expect("upsert row");
}

fn group_row(id: &str, name: &str, stamp: &str, device_id: &str) -> Value {
    json!({
        "id": id,
        "name": name,
        "kind": "LIVING",
        "hlc_timestamp": stamp,
        "device_id": device_id,
        "deleted_at": null,
    })
}

fn insert_oplog(
    state: &DbState,
    op_id: &str,
    record_id: &str,
    payload: &Value,
    stamp: &str,
    device_id: &str,
    base_hlc: Option<&str>,
) {
    put_row(
        state,
        "crdtOplog",
        json!({
            "op_id": op_id,
            "table_name": "categoryGroups",
            "record_id": record_id,
            "operation": "UPSERT",
            "payload_json": payload.to_string(),
            "hlc_timestamp": stamp,
            "device_id": device_id,
            "is_synced": 0,
            "created_at": "2026-02-01T00:00:00.000Z",
            "base_hlc": base_hlc,
            "batch_id": "batch-test",
            "supersedes_hlcs_json": null,
        }),
    );
}

fn install_vault(state: &DbState, passphrase: &str) -> crate::crypto::vault::CreatedVault {
    let created = create_vault_with_params(passphrase, KdfParams::fast_for_tests())
        .expect("create vault");
    state
        .secret_store()
        .save_secret(VAULT_DEK_SECRET_KEY, &created.dek[..])
        .expect("save dek");
    {
        let connection = state.lock().expect("lock");
        vault_commands::write_header(&connection, &created.header).expect("write header");
    }
    state
        .set_cached_dek(Some(created.dek.clone()))
        .expect("cache dek");
    created
}

fn adopt_vault(state: &DbState, created: &crate::crypto::vault::CreatedVault, recovery_key: &str) {
    let dek = unlock_with_recovery_key(&created.header, recovery_key).expect("unlock recovery");
    state
        .secret_store()
        .save_secret(VAULT_DEK_SECRET_KEY, &dek[..])
        .expect("save dek");
    {
        let connection = state.lock().expect("lock");
        vault_commands::write_header(&connection, &created.header).expect("write header");
    }
    state.set_cached_dek(Some(dek)).expect("cache dek");
}

fn connect_drive(state: &DbState) {
    oauth::save_client_credentials(state.secret_store(), "client-id", None)
        .expect("save client credentials");
    oauth::save_tokens(
        state.secret_store(),
        &oauth::OAuthTokens {
            access_token: "test-access-token".to_string(),
            refresh_token: Some("test-refresh-token".to_string()),
            expires_at: i64::MAX / 2,
            token_type: Some("Bearer".to_string()),
        },
    )
    .expect("save tokens");
}

fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .expect("http client")
}

fn unsynced_op_count(state: &DbState) -> usize {
    let connection = state.lock().expect("lock");
    connection
        .query_row(
            "SELECT COUNT(*) FROM \"crdt_oplog\" WHERE \"is_synced\" = 0",
            [],
            |row| row.get(0),
        )
        .expect("count unsynced")
}

fn group_name(state: &DbState, id: &str) -> Option<String> {
    let connection = state.lock().expect("lock");
    let spec = find_table("categoryGroups").expect("categoryGroups");
    commands::select_row(&connection, spec, id)
        .expect("select row")
        .and_then(|row| row.get("name").and_then(Value::as_str).map(str::to_string))
}

fn remote_names(client: &InMemoryDriveClient) -> Vec<String> {
    let mut names = client.file_names();
    names.sort();
    names
}

fn empty_delta_envelope(
    dek: &[u8; 32],
    vault_id: &str,
    created_at: &str,
    packet_id: &str,
) -> Vec<u8> {
    let packet = SyncDeltaPacket {
        format_version: 1,
        packet_id: packet_id.to_string(),
        source_device_id: "device-remote".to_string(),
        created_at: created_at.to_string(),
        from_hlc: None,
        to_hlc: None,
        ops: Vec::new(),
    };
    let plaintext = serde_json::to_vec(&packet).expect("serialize packet");
    let envelope = crate::crypto::encrypt_payload(
        dek,
        crate::crypto::PayloadKind::Delta,
        vault_id,
        &plaintext,
    )
    .expect("encrypt packet");
    serde_json::to_vec(&envelope).expect("serialize envelope")
}

#[tokio::test]
async fn oauth_pkce_and_auth_url_are_strict_appdata_scope() {
    let pkce = oauth::generate_pkce();
    let expected_challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(pkce.verifier.as_bytes()));
    assert_eq!(pkce.challenge, expected_challenge);
    assert!(!pkce.verifier.is_empty());
    assert!(!pkce.state.is_empty());

    let url = oauth::build_auth_url(
        "client-123",
        "http://127.0.0.1:43210/oauth/callback",
        &pkce.state,
        &pkce.challenge,
    )
    .expect("auth url");
    let parsed = url::Url::parse(&url).expect("parse auth url");
    assert_eq!(parsed.host_str(), Some("accounts.google.com"));
    let params: std::collections::BTreeMap<String, String> = parsed
        .query_pairs()
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    assert_eq!(params.get("client_id").map(String::as_str), Some("client-123"));
    assert_eq!(params.get("response_type").map(String::as_str), Some("code"));
    assert_eq!(
        params.get("scope").map(String::as_str),
        Some(oauth::DRIVE_APP_DATA_SCOPE)
    );
    assert_eq!(
        params.get("redirect_uri").map(String::as_str),
        Some("http://127.0.0.1:43210/oauth/callback")
    );
    assert_eq!(
        params.get("code_challenge_method").map(String::as_str),
        Some("S256")
    );
    assert_eq!(
        params.get("code_challenge").map(String::as_str),
        Some(pkce.challenge.as_str())
    );
    assert_eq!(params.get("state").map(String::as_str), Some(pkce.state.as_str()));
    assert_eq!(params.get("access_type").map(String::as_str), Some("offline"));
    assert_eq!(params.get("prompt").map(String::as_str), Some("consent"));

    assert!(oauth::validate_granted_scope(None).is_ok());
    assert!(oauth::validate_granted_scope(Some(oauth::DRIVE_APP_DATA_SCOPE)).is_ok());
    assert!(oauth::validate_granted_scope(Some(
        "https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/drive"
    ))
    .is_err());
}

#[tokio::test]
async fn oauth_loopback_callback_validates_state_and_returns_code() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let task = tokio::spawn(async move {
        oauth::wait_for_callback(listener, "expected-state").await
    });
    let mut stream = TcpStream::connect(addr).await.expect("connect");
    stream
        .write_all(
            b"GET /oauth/callback?code=code-123&state=expected-state HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .await
        .expect("write");
    let mut response = vec![0u8; 1024];
    let read = stream.read(&mut response).await.unwrap_or(0);
    let text = String::from_utf8_lossy(&response[..read]);
    assert!(text.starts_with("HTTP/1.1 200 OK"));
    assert_eq!(task.await.expect("join").expect("code"), "code-123");

    let listener_bad = TcpListener::bind(("127.0.0.1", 0)).await.expect("bind");
    let addr_bad = listener_bad.local_addr().expect("addr");
    let bad_task = tokio::spawn(async move {
        oauth::wait_for_callback(listener_bad, "expected-state").await
    });
    let mut stream_bad = TcpStream::connect(addr_bad).await.expect("connect");
    stream_bad
        .write_all(
            b"GET /oauth/callback?code=code-123&state=wrong-state HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .await
        .expect("write");
    let mut response_bad = vec![0u8; 1024];
    let _ = stream_bad.read(&mut response_bad).await;
    assert!(bad_task.await.expect("join").is_err());
}

#[test]
fn sync_guard_allows_single_concurrent_operation() {
    let state = DriveSyncState::new();
    let guard = state.try_begin().expect("first guard");
    assert!(state.try_begin().is_none());
    drop(guard);
    let second = state.try_begin().expect("second guard after drop");
    drop(second);
    assert!(DRIVE_BUSY_ERROR.contains("already in progress"));
}

#[tokio::test]
async fn multi_device_onboarding_passphrase_and_recovery_converges() {
    let client = InMemoryDriveClient::new();
    let http = http_client();
    let (device_a, _) = device("device-A");
    let (device_b, _) = device("device-B");
    let created = install_vault(&device_a, "passphrase-A");
    connect_drive(&device_a);
    connect_drive(&device_b);

    let stamp_a1 = "2026-02-01T00:00:00.000Z-000001-device-A";
    let base = group_row("grp-main", "Initial", stamp_a1, "device-A");
    put_row(&device_a, "categoryGroups", base.clone());
    insert_oplog(
        &device_a,
        "op-a-1",
        "grp-main",
        &base,
        stamp_a1,
        "device-A",
        None,
    );

    let report_a = orchestrator::sync_now_with_client(&device_a, &client, &http)
        .await
        .expect("sync A");
    assert_eq!(report_a.status, "SYNCED");
    assert_eq!(report_a.uploaded_snapshots, 1);
    assert_eq!(unsynced_op_count(&device_a), 0);
    let names = remote_names(&client);
    assert!(names.contains(&"vault.json".to_string()));
    assert_eq!(
        names.iter().filter(|name| name.starts_with("snapshot_")).count(),
        1
    );

    // Device B has no local vault yet: the first sync reports the remote header.
    let report_b_unlock = orchestrator::sync_now_with_client(&device_b, &client, &http)
        .await
        .expect("sync B before unlock");
    assert_eq!(report_b_unlock.status, "NEEDS_VAULT_UNLOCK");
    let remote_header = report_b_unlock.remote_header.expect("remote header");
    assert_eq!(remote_header.vault_id, created.header.vault_id);
    assert!(group_name(&device_b, "grp-main").is_none());

    adopt_vault(&device_b, &created, &created.recovery_key);
    let report_b = orchestrator::sync_now_with_client(&device_b, &client, &http)
        .await
        .expect("sync B after unlock");
    assert_eq!(report_b.status, "SYNCED");
    assert_eq!(report_b.downloaded_snapshots, 1);
    assert_eq!(group_name(&device_b, "grp-main").as_deref(), Some("Initial"));

    // B edits with the base HLC of the snapshot row; A receives the delta.
    let stamp_b2 = "2026-02-02T00:00:00.000Z-000001-device-B";
    let edited = group_row("grp-main", "Renamed on B", stamp_b2, "device-B");
    put_row(&device_b, "categoryGroups", edited.clone());
    insert_oplog(
        &device_b,
        "op-b-2",
        "grp-main",
        &edited,
        stamp_b2,
        "device-B",
        Some(stamp_a1),
    );
    let report_b_push = orchestrator::sync_now_with_client(&device_b, &client, &http)
        .await
        .expect("sync B push");
    assert_eq!(report_b_push.uploaded_deltas, 1);
    assert_eq!(unsynced_op_count(&device_b), 0);

    let report_a_pull = orchestrator::sync_now_with_client(&device_a, &client, &http)
        .await
        .expect("sync A pull");
    assert_eq!(report_a_pull.downloaded_deltas, 1);
    assert_eq!(report_a_pull.conflicts_opened, 0);
    assert_eq!(
        group_name(&device_a, "grp-main").as_deref(),
        Some("Renamed on B")
    );

    let status = orchestrator::connection_status(&device_a).expect("status");
    assert!(status.connected);
    assert!(status.has_client_credentials);
    assert_eq!(status.last_sync_status.as_deref(), Some("SYNCED"));
    assert!(status.last_sync_report.is_some());
}

#[tokio::test]
async fn concurrent_edit_conflict_resolves_without_ping_pong() {
    let client = InMemoryDriveClient::new();
    let http = http_client();
    let (device_a, _) = device("device-A");
    let (device_b, _) = device("device-B");
    let created = install_vault(&device_a, "passphrase-A");
    connect_drive(&device_a);
    connect_drive(&device_b);

    let base_stamp = "2026-02-01T00:00:00.000Z-000001-device-A";
    let base = group_row("grp-conflict", "Base", base_stamp, "device-A");
    put_row(&device_a, "categoryGroups", base.clone());
    insert_oplog(
        &device_a,
        "op-a-base",
        "grp-conflict",
        &base,
        base_stamp,
        "device-A",
        None,
    );
    orchestrator::sync_now_with_client(&device_a, &client, &http)
        .await
        .expect("A bootstrap");
    adopt_vault(&device_b, &created, &created.recovery_key);
    orchestrator::sync_now_with_client(&device_b, &client, &http)
        .await
        .expect("B pull base");
    assert_eq!(group_name(&device_b, "grp-conflict").as_deref(), Some("Base"));

    // Concurrent edits based on the same base HLC.
    let stamp_a = "2026-02-03T00:00:00.000Z-000001-device-A";
    let stamp_b = "2026-02-03T00:00:00.000Z-000002-device-B";
    let edit_a = group_row("grp-conflict", "Edited on A", stamp_a, "device-A");
    put_row(&device_a, "categoryGroups", edit_a.clone());
    insert_oplog(
        &device_a,
        "op-a-edit",
        "grp-conflict",
        &edit_a,
        stamp_a,
        "device-A",
        Some(base_stamp),
    );
    let edit_b = group_row("grp-conflict", "Edited on B", stamp_b, "device-B");
    put_row(&device_b, "categoryGroups", edit_b.clone());
    insert_oplog(
        &device_b,
        "op-b-edit",
        "grp-conflict",
        &edit_b,
        stamp_b,
        "device-B",
        Some(base_stamp),
    );

    orchestrator::sync_now_with_client(&device_b, &client, &http)
        .await
        .expect("B push edit");
    let report_conflict = orchestrator::sync_now_with_client(&device_a, &client, &http)
        .await
        .expect("A pull conflicting edit");
    assert_eq!(report_conflict.conflicts_opened, 1);
    assert_eq!(report_conflict.open_conflict_count, 1);
    assert_eq!(
        group_name(&device_a, "grp-conflict").as_deref(),
        Some("Edited on A")
    );

    let conflict_id = {
        let connection = device_a.lock().expect("lock");
        let conflicts = engine::list_conflicts(&connection, Some("OPEN")).expect("list");
        assert_eq!(conflicts.len(), 1);
        conflicts[0].id.clone()
    };
    {
        let connection = device_a.lock().expect("lock");
        let resolved =
            engine::resolve_conflict(&connection, &conflict_id, SyncConflictChoice::KeepLocal)
                .expect("resolve");
        assert!(resolved.status.starts_with("RESOLVED"));
    }

    let report_a_resolved = orchestrator::sync_now_with_client(&device_a, &client, &http)
        .await
        .expect("A push resolution");
    assert_eq!(report_a_resolved.uploaded_deltas, 1);
    assert_eq!(unsynced_op_count(&device_a), 0);

    let report_b_converge = orchestrator::sync_now_with_client(&device_b, &client, &http)
        .await
        .expect("B apply resolution");
    assert_eq!(report_b_converge.open_conflict_count, 0);
    assert_eq!(
        group_name(&device_b, "grp-conflict").as_deref(),
        Some("Edited on A")
    );

    let names_before = remote_names(&client);
    let final_a = orchestrator::sync_now_with_client(&device_a, &client, &http)
        .await
        .expect("A final");
    let final_b = orchestrator::sync_now_with_client(&device_b, &client, &http)
        .await
        .expect("B final");
    assert_eq!(final_a.open_conflict_count, 0);
    assert_eq!(final_a.downloaded_deltas, 0);
    assert_eq!(final_b.downloaded_deltas, 0);
    assert_eq!(final_b.conflicts_opened, 0);
    assert_eq!(unsynced_op_count(&device_a), 0);
    assert_eq!(unsynced_op_count(&device_b), 0);
    assert_eq!(remote_names(&client), names_before);
    assert_eq!(
        group_name(&device_a, "grp-conflict").as_deref(),
        Some("Edited on A")
    );
}

#[tokio::test]
async fn failed_upload_keeps_ops_unsynced_until_remote_confirms() {
    let client = InMemoryDriveClient::new();
    let http = http_client();
    let (device_a, _) = device("device-A");
    install_vault(&device_a, "passphrase-A");
    connect_drive(&device_a);

    let stamp1 = "2026-02-01T00:00:00.000Z-000001-device-A";
    let first = group_row("grp-1", "One", stamp1, "device-A");
    put_row(&device_a, "categoryGroups", first.clone());
    insert_oplog(&device_a, "op-1", "grp-1", &first, stamp1, "device-A", None);
    orchestrator::sync_now_with_client(&device_a, &client, &http)
        .await
        .expect("bootstrap");
    let names_before = remote_names(&client);

    let stamp2 = "2026-02-02T00:00:00.000Z-000001-device-A";
    let second = group_row("grp-2", "Two", stamp2, "device-A");
    put_row(&device_a, "categoryGroups", second.clone());
    insert_oplog(&device_a, "op-2", "grp-2", &second, stamp2, "device-A", None);
    client
        .fail_uploads
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let error = orchestrator::sync_now_with_client(&device_a, &client, &http)
        .await
        .expect_err("upload should fail");
    assert!(error.contains("simulated upload failure"));
    assert_eq!(unsynced_op_count(&device_a), 1);
    assert_eq!(remote_names(&client), names_before);
    let status = orchestrator::connection_status(&device_a).expect("status");
    assert_eq!(status.last_sync_status.as_deref(), Some("FAILED"));
    assert!(status.last_sync_error.is_some());

    client
        .fail_uploads
        .store(false, std::sync::atomic::Ordering::SeqCst);
    let recovered = orchestrator::sync_now_with_client(&device_a, &client, &http)
        .await
        .expect("retry sync");
    assert_eq!(recovered.status, "SYNCED");
    assert_eq!(recovered.uploaded_deltas, 1);
    assert_eq!(unsynced_op_count(&device_a), 0);
    assert!(remote_names(&client)
        .iter()
        .any(|name| name.starts_with("delta_")));
}

#[tokio::test]
async fn compaction_at_fifty_deltas_verifies_snapshot_before_safe_deletes() {
    let http = http_client();
    let (device_a, _) = device("device-A");
    let created = install_vault(&device_a, "passphrase-A");
    connect_drive(&device_a);
    let client = InMemoryDriveClient::new();
    let vault_bytes = serde_json::to_vec(&created.header).expect("serialize header");
    client.insert_file("vault.json", vault_bytes);
    for index in 0..50 {
        let created_at = format!("2026-03-01T00:00:{:02}.000Z", index);
        let packet_id = format!("pkt-{index:02}");
        let envelope = empty_delta_envelope(
            &created.dek,
            &created.header.vault_id,
            &created_at,
            &packet_id,
        );
        let filename = compaction::delta_filename(&created_at, "device-remote", &packet_id);
        client.insert_file(&filename, envelope);
    }
    assert_eq!(
        client
            .file_names()
            .iter()
            .filter(|name| name.starts_with("delta_"))
            .count(),
        50
    );

    let report = orchestrator::sync_now_with_client(&device_a, &client, &http)
        .await
        .expect("sync with compaction");
    assert!(report.compacted);
    assert_eq!(report.deleted_files, 50);
    assert_eq!(report.remote_delta_count, 0);
    assert_eq!(report.warnings.len(), 0);
    let names = remote_names(&client);
    assert_eq!(names.len(), 2);
    assert!(names.contains(&"vault.json".to_string()));
    assert_eq!(
        names.iter().filter(|name| name.starts_with("snapshot_")).count(),
        1
    );
    assert_eq!(client.delete_calls.load(std::sync::atomic::Ordering::SeqCst), 50);

    // Upload failure during compaction: no old files are deleted.
    let (device_c, _) = device("device-C");
    let created_c = install_vault(&device_c, "passphrase-C");
    connect_drive(&device_c);
    let client_c = InMemoryDriveClient::new();
    client_c.insert_file(
        "vault.json",
        serde_json::to_vec(&created_c.header).expect("serialize header"),
    );
    for index in 0..50 {
        let created_at = format!("2026-03-01T00:00:{:02}.000Z", index);
        let packet_id = format!("pkt-{index:02}");
        let envelope = empty_delta_envelope(
            &created_c.dek,
            &created_c.header.vault_id,
            &created_at,
            &packet_id,
        );
        let filename = compaction::delta_filename(&created_at, "device-remote", &packet_id);
        client_c.insert_file(&filename, envelope);
    }
    client_c
        .fail_uploads
        .store(true, std::sync::atomic::Ordering::SeqCst);
    assert!(orchestrator::sync_now_with_client(&device_c, &client_c, &http)
        .await
        .is_err());
    assert_eq!(client_c.delete_calls.load(std::sync::atomic::Ordering::SeqCst), 0);
    assert_eq!(
        client_c
            .file_names()
            .iter()
            .filter(|name| name.starts_with("delta_"))
            .count(),
        50
    );

    // Delete failure leaves old files with warnings instead of crashing.
    let (device_d, _) = device("device-D");
    let created_d = install_vault(&device_d, "passphrase-D");
    connect_drive(&device_d);
    let client_d = InMemoryDriveClient::new();
    client_d.insert_file(
        "vault.json",
        serde_json::to_vec(&created_d.header).expect("serialize header"),
    );
    for index in 0..50 {
        let created_at = format!("2026-03-01T00:00:{:02}.000Z", index);
        let packet_id = format!("pkt-{index:02}");
        let envelope = empty_delta_envelope(
            &created_d.dek,
            &created_d.header.vault_id,
            &created_at,
            &packet_id,
        );
        let filename = compaction::delta_filename(&created_at, "device-remote", &packet_id);
        client_d.insert_file(&filename, envelope);
    }
    client_d
        .fail_deletes
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let report_d = orchestrator::sync_now_with_client(&device_d, &client_d, &http)
        .await
        .expect("compaction with delete failures");
    assert!(report_d.compacted);
    assert_eq!(report_d.deleted_files, 0);
    assert_eq!(report_d.warnings.len(), 50);
    assert_eq!(
        client_d
            .file_names()
            .iter()
            .filter(|name| name.starts_with("delta_"))
            .count(),
        50
    );
}

#[tokio::test]
async fn connection_status_tracks_auto_sync_and_disconnect() {
    let (device_a, store) = device("device-A");
    install_vault(&device_a, "passphrase-A");
    connect_drive(&device_a);

    let initial = orchestrator::connection_status(&device_a).expect("initial");
    assert!(initial.connected);
    assert!(initial.vault_initialized);
    assert!(initial.vault_unlocked);
    assert!(!initial.auto_sync_enabled);

    let enabled = orchestrator::set_auto_sync(&device_a, true).expect("enable");
    assert!(enabled.auto_sync_enabled);
    let stored = {
        let connection = device_a.lock().expect("lock");
        super::config::read_local_value(&connection, super::config::KEY_AUTO_SYNC)
            .expect("read config")
            .and_then(|value| value.as_bool())
    };
    assert_eq!(stored, Some(true));

    let disconnected = orchestrator::disconnect(&device_a).expect("disconnect");
    assert!(!disconnected.connected);
    assert!(!disconnected.auto_sync_enabled);
    assert!(!store.contains(oauth::DRIVE_TOKENS_KEY));
    assert!(!store.contains(oauth::DRIVE_CLIENT_ID_KEY));
    assert!(!store.contains(oauth::DRIVE_CLIENT_SECRET_KEY));
    let applied = {
        let connection = device_a.lock().expect("lock");
        super::config::read_applied_file_ids(&connection).expect("applied ids")
    };
    assert!(applied.is_empty());
}
