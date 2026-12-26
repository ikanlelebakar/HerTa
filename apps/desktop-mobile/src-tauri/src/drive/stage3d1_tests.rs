use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::Connection;
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::crypto::vault::{
    create_vault_with_params, unlock_with_passphrase, unlock_with_recovery_key, KdfParams,
};
use crate::crypto::InMemorySecretStore;
use crate::db::commands;
use crate::db::connection::open_in_memory;
use crate::db::migrations::run;
use crate::db::schema_allowlist::find_table;
use crate::db::sync_commands::multi_provider_status_impl;
use crate::db::vault_commands::{self, VAULT_DEK_SECRET_KEY};
use crate::db::DbState;
use crate::sync::engine;
use crate::sync::packet::SyncConflictChoice;

use super::backend::{SyncProviderKind, SyncStorageBackend};
use super::config;
use super::firebase::{self, FirebaseConfig, FirebaseSecrets, FirebaseStorageBackend};
use super::local_folder::LocalFolderBackend;
use super::oauth;
use super::orchestrator;
use super::supabase::{self, SupabaseConfig, SupabaseStorageBackend};

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn new(label: &str) -> Self {
        let mut dir = std::env::temp_dir();
        let unique = format!(
            "herta-3d1-{}-{}-{}",
            label,
            std::process::id(),
            super::firebase::now_epoch_ms()
        );
        dir.push(unique);
        fs::create_dir_all(&dir).expect("create temp dir");
        Self { path: dir }
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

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

fn insert_oplog(
    state: &DbState,
    op_id: &str,
    table_name: &str,
    record_id: &str,
    payload: &Value,
    stamp: &str,
    device_id: &str,
    base_hlc: Option<&str>,
    batch_id: &str,
) {
    put_row(
        state,
        "crdtOplog",
        json!({
            "op_id": op_id,
            "table_name": table_name,
            "record_id": record_id,
            "operation": "UPSERT",
            "payload_json": payload.to_string(),
            "hlc_timestamp": stamp,
            "device_id": device_id,
            "is_synced": 0,
            "created_at": "2026-02-01T00:00:00.000Z",
            "base_hlc": base_hlc,
            "batch_id": batch_id,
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

fn unlock_remote_vault_passphrase(
    state: &DbState,
    header: &crate::crypto::VaultHeader,
    passphrase: &str,
) {
    let dek = unlock_with_passphrase(header, passphrase).expect("unlock passphrase");
    state
        .secret_store()
        .save_secret(VAULT_DEK_SECRET_KEY, &dek[..])
        .expect("save dek");
    {
        let connection = state.lock().expect("lock");
        vault_commands::write_header(&connection, header).expect("write header");
    }
    state.set_cached_dek(Some(dek)).expect("cache dek");
}

fn unlock_remote_vault_recovery(
    state: &DbState,
    header: &crate::crypto::VaultHeader,
    recovery_key: &str,
) {
    let dek = unlock_with_recovery_key(header, recovery_key).expect("unlock recovery");
    state
        .secret_store()
        .save_secret(VAULT_DEK_SECRET_KEY, &dek[..])
        .expect("save dek");
    {
        let connection = state.lock().expect("lock");
        vault_commands::write_header(&connection, header).expect("write header");
    }
    state.set_cached_dek(Some(dek)).expect("cache dek");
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

fn seed_wallet_and_tx(state: &DbState, stamp: &str, device_id: &str, payee: &str, amount: i64) {
    let wt = json!({
        "id": "wt-bank",
        "name": "Bank",
        "accounting_nature": "ASSET",
        "icon": "bank",
        "sort_order": 1,
        "is_archived": 0,
        "kind": "bank",
        "liquidity": "LIQUID",
        "counts_as_asset": 1,
        "hlc_timestamp": stamp,
        "device_id": device_id,
        "deleted_at": null
    });
    let wallet = json!({
        "id": "w-main",
        "wallet_type_id": "wt-bank",
        "name": "Main Bank",
        "currency_code": "IDR",
        "institution_name": "BCA",
        "initial_balance": 1000000,
        "opening_balance": 1000000,
        "include_in_net_worth": 1,
        "include_in_zbb": 1,
        "liquidity_tier": "LIQUID",
        "is_emergency_fund": 0,
        "color_hex": "#111111",
        "is_archived": 0,
        "archived": 0,
        "account_group": "cash",
        "icon": "bank",
        "statement_due_day": null,
        "credit_limit": null,
        "public_address": null,
        "hlc_timestamp": stamp,
        "device_id": device_id,
        "deleted_at": null
    });
    let tt = json!({
        "id": "tt-expense",
        "name": "Expense",
        "flow_behavior": "OUTFLOW",
        "requires_category": 1,
        "is_archived": 0,
        "hlc_timestamp": stamp,
        "device_id": device_id,
        "deleted_at": null
    });
    let tx = json!({
        "id": "tx-1",
        "transaction_type_id": "tt-expense",
        "transaction_date": "2026-02-01",
        "date": "2026-02-01",
        "payee": payee,
        "note": "lunch",
        "status": "CLEARED",
        "import_source": null,
        "import_hash": null,
        "type": "expense",
        "wallet_id": "w-main",
        "to_wallet_id": null,
        "category_id": null,
        "amount": amount,
        "native_amount": amount,
        "currency": "IDR",
        "fx_rate": 1.0,
        "splits_json": null,
        "imported": 0,
        "created_at": "2026-02-01T00:00:00.000Z",
        "hlc_timestamp": stamp,
        "device_id": device_id,
        "deleted_at": null
    });
    let je = json!({
        "id": "je-1",
        "transaction_id": "tx-1",
        "wallet_id": "w-main",
        "category_id": null,
        "asset_id": null,
        "entry_side": "CREDIT",
        "entry_role": "CASH_FLOW",
        "amount": amount,
        "signed_amount": -amount,
        "currency_code": "IDR",
        "exchange_rate": 1.0,
        "base_signed_amount": -amount,
        "memo": payee,
        "hlc_timestamp": stamp,
        "device_id": device_id,
        "deleted_at": null
    });

    put_row(state, "walletTypes", wt.clone());
    put_row(state, "wallets", wallet.clone());
    put_row(state, "transactionTypes", tt.clone());
    put_row(state, "transactions", tx.clone());
    put_row(state, "journalEntries", je.clone());

    insert_oplog(state, "op-wt-1", "walletTypes", "wt-bank", &wt, stamp, device_id, None, "b-init");
    insert_oplog(state, "op-w-1", "wallets", "w-main", &wallet, stamp, device_id, None, "b-init");
    insert_oplog(state, "op-tt-1", "transactionTypes", "tt-expense", &tt, stamp, device_id, None, "b-init");
    insert_oplog(state, "op-tx-1", "transactions", "tx-1", &tx, stamp, device_id, None, "b-init");
    insert_oplog(state, "op-je-1", "journalEntries", "je-1", &je, stamp, device_id, None, "b-init");
}

fn update_tx_bundle(
    state: &DbState,
    op_prefix: &str,
    stamp: &str,
    device_id: &str,
    base_hlc: &str,
    payee: &str,
    amount: i64,
) {
    let tx = json!({
        "id": "tx-1",
        "transaction_type_id": "tt-expense",
        "transaction_date": "2026-02-01",
        "date": "2026-02-01",
        "payee": payee,
        "note": "edited",
        "status": "CLEARED",
        "import_source": null,
        "import_hash": null,
        "type": "expense",
        "wallet_id": "w-main",
        "to_wallet_id": null,
        "category_id": null,
        "amount": amount,
        "native_amount": amount,
        "currency": "IDR",
        "fx_rate": 1.0,
        "splits_json": null,
        "imported": 0,
        "created_at": "2026-02-01T00:00:00.000Z",
        "hlc_timestamp": stamp,
        "device_id": device_id,
        "deleted_at": null
    });
    let je = json!({
        "id": "je-1",
        "transaction_id": "tx-1",
        "wallet_id": "w-main",
        "category_id": null,
        "asset_id": null,
        "entry_side": "CREDIT",
        "entry_role": "CASH_FLOW",
        "amount": amount,
        "signed_amount": -amount,
        "currency_code": "IDR",
        "exchange_rate": 1.0,
        "base_signed_amount": -amount,
        "memo": payee,
        "hlc_timestamp": stamp,
        "device_id": device_id,
        "deleted_at": null
    });
    put_row(state, "transactions", tx.clone());
    put_row(state, "journalEntries", je.clone());
    let batch = format!("batch-{op_prefix}");
    insert_oplog(
        state,
        &format!("{op_prefix}-tx"),
        "transactions",
        "tx-1",
        &tx,
        stamp,
        device_id,
        Some(base_hlc),
        &batch,
    );
    insert_oplog(
        state,
        &format!("{op_prefix}-je"),
        "journalEntries",
        "je-1",
        &je,
        stamp,
        device_id,
        Some(base_hlc),
        &batch,
    );
}

fn tx_payee(state: &DbState, id: &str) -> Option<String> {
    let connection = state.lock().expect("lock");
    let spec = find_table("transactions").expect("transactions");
    commands::select_row(&connection, spec, id)
        .expect("select tx")
        .and_then(|row| row.get("payee").and_then(Value::as_str).map(str::to_string))
}

fn wallet_name(state: &DbState, id: &str) -> Option<String> {
    let connection = state.lock().expect("lock");
    let spec = find_table("wallets").expect("wallets");
    commands::select_row(&connection, spec, id)
        .expect("select wallet")
        .and_then(|row| row.get("name").and_then(Value::as_str).map(str::to_string))
}

// ── 1. Real Two-Device Syncthing Folder Sync E2E ─────────────────────────────

#[tokio::test]
async fn syncthing_two_device_real_folder_e2e_artifacts_conflicts_and_traversal() {
    let temp = TempDirGuard::new("syncthing");
    let backend = LocalFolderBackend::new(&temp.path);

    // Path traversal guard
    for bad in ["../escape.txt", "sub/file.enc", "a\\b.enc", "bad\0name.enc", ""] {
        assert!(backend.upload_file(bad, "application/octet-stream", b"x".to_vec()).await.is_err());
        assert!(backend.download_file(bad).await.is_err());
        assert!(backend.delete_file(bad).await.is_err());
    }

    assert_eq!(backend.test_connection_sync().expect("folder writable"), 0);

    let (device_a, _) = device("device-A");
    let (device_b, _) = device("device-B");
    let (device_c, _) = device("device-C");

    let created = install_vault(&device_a, "syncthing-passphrase");
    let stamp_a1 = "2026-02-01T00:00:00.000Z-000001-device-A";
    seed_wallet_and_tx(&device_a, stamp_a1, "device-A", "Warung Kopi", 50000);

    // Device-local secret must NEVER leak to folder or Device B
    {
        let conn = device_a.lock().expect("lock A");
        config::write_local_value(
            &conn,
            "ibkr_flex_token",
            &json!("SUPER_SECRET_DEVICE_LOCAL_TOKEN"),
        )
        .expect("write local secret");
    }

    let report_a = orchestrator::sync_now_with_backend(&device_a, &backend, false)
        .await
        .expect("sync A");
    assert_eq!(report_a.status, "SYNCED");
    assert_eq!(report_a.uploaded_snapshots, 1);
    assert_eq!(unsynced_op_count(&device_a), 0);

    // Verify atomic writes left no .herta-tmp-* files and vault.json + snapshot exist
    let disk_names: Vec<String> = fs::read_dir(&temp.path)
        .expect("read dir")
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();
    assert!(disk_names.iter().any(|n| n == "vault.json"));
    assert!(disk_names.iter().any(|n| n.starts_with("snapshot_") && n.ends_with(".herta.enc")));
    assert!(!disk_names.iter().any(|n| n.starts_with(".herta-tmp-")));

    // Plant synthetic Syncthing artifacts and conflict files — all must be ignored!
    fs::create_dir_all(temp.path.join(".stfolder")).expect("stfolder");
    fs::write(temp.path.join(".stignore"), b"*.tmp\n").expect("stignore");
    fs::write(temp.path.join(".syncthing.delta.tmp"), b"partial").expect("syncthing tmp");
    fs::write(
        temp.path.join("delta_1.sync-conflict-20261220.herta.enc"),
        b"conflict-artifact",
    )
    .expect("conflict artifact");

    let listed = backend.list_files().await.expect("list filtered");
    assert_eq!(listed.len(), 2); // vault.json + snapshot_*.herta.enc only

    // Device B detects NEEDS_VAULT_UNLOCK, unlocks with passphrase, and converges
    let report_b_init = orchestrator::sync_now_with_backend(&device_b, &backend, false)
        .await
        .expect("sync B needs unlock");
    assert_eq!(report_b_init.status, "NEEDS_VAULT_UNLOCK");
    let remote_header = report_b_init.remote_header.expect("remote header");
    unlock_remote_vault_passphrase(&device_b, &remote_header, "syncthing-passphrase");

    let report_b = orchestrator::sync_now_with_backend(&device_b, &backend, false)
        .await
        .expect("sync B unlocked");
    assert_eq!(report_b.status, "SYNCED");
    assert_eq!(report_b.downloaded_snapshots, 1);
    assert_eq!(wallet_name(&device_b, "w-main").as_deref(), Some("Main Bank"));
    assert_eq!(tx_payee(&device_b, "tx-1").as_deref(), Some("Warung Kopi"));

    // Verify 0 DEVICE_LOCAL secrets leaked to Device B
    {
        let conn_b = device_b.lock().expect("lock B");
        assert!(config::read_local_value(&conn_b, "ibkr_flex_token")
            .expect("read local B")
            .is_none());
    }

    // Device C unlocks with Recovery Key and also converges
    unlock_remote_vault_recovery(&device_c, &remote_header, &created.recovery_key);
    let report_c = orchestrator::sync_now_with_backend(&device_c, &backend, false)
        .await
        .expect("sync C recovery");
    assert_eq!(report_c.status, "SYNCED");
    assert_eq!(tx_payee(&device_c, "tx-1").as_deref(), Some("Warung Kopi"));

    // Offline concurrent edit on same transaction bundle -> TRANSACTION_BUNDLE conflict
    let stamp_a2 = "2026-02-01T00:05:00.000Z-000001-device-A";
    let stamp_b2 = "2026-02-01T00:06:00.000Z-000001-device-B";
    update_tx_bundle(&device_a, "a2", stamp_a2, "device-A", stamp_a1, "Coffee A", 55000);
    update_tx_bundle(&device_b, "b2", stamp_b2, "device-B", stamp_a1, "Coffee B", 60000);

    // Device A pushes its edit
    let push_a = orchestrator::sync_now_with_backend(&device_a, &backend, false)
        .await
        .expect("push A");
    assert_eq!(push_a.uploaded_deltas, 1);

    // Device B pulls A's edit -> opens 1 TRANSACTION_BUNDLE conflict
    let pull_b = orchestrator::sync_now_with_backend(&device_b, &backend, false)
        .await
        .expect("pull B");
    assert_eq!(pull_b.conflicts_opened, 1);
    assert_eq!(pull_b.open_conflict_count, 1);

    let conflict = {
        let conn_b = device_b.lock().expect("lock B");
        let list = engine::list_conflicts(&conn_b, Some("OPEN")).expect("list conflicts");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].entity_type, "TRANSACTION_BUNDLE");
        list[0].clone()
    };

    // Resolve on Device B (keep local "Coffee B") and sync both ways -> 0 ping-pong conflicts
    {
        let conn_b = device_b.lock().expect("lock B");
        engine::resolve_conflict(&conn_b, &conflict.id, SyncConflictChoice::KeepLocal)
            .expect("resolve conflict");
    }
    let sync_b_after = orchestrator::sync_now_with_backend(&device_b, &backend, false)
        .await
        .expect("sync B after resolve");
    assert_eq!(sync_b_after.open_conflict_count, 0);
    assert_eq!(sync_b_after.uploaded_deltas, 1);

    let sync_a_after = orchestrator::sync_now_with_backend(&device_a, &backend, false)
        .await
        .expect("sync A after resolve");
    // Device A may see B's pre-resolution delta then B's resolution delta in the same pass,
    // which auto-closes any transient conflict to RESOLVED_REMOTE -> 0 open conflicts & convergence.
    assert_eq!(sync_a_after.open_conflict_count, 0);
    assert_eq!(tx_payee(&device_a, "tx-1").as_deref(), Some("Coffee B"));
    assert_eq!(tx_payee(&device_b, "tx-1").as_deref(), Some("Coffee B"));

    // Subsequent syncs on both devices produce 0 conflicts (no ping-pong)
    let sync_b_final = orchestrator::sync_now_with_backend(&device_b, &backend, false)
        .await
        .expect("sync B final");
    let sync_a_final = orchestrator::sync_now_with_backend(&device_a, &backend, false)
        .await
        .expect("sync A final");
    assert_eq!(sync_b_final.conflicts_opened, 0);
    assert_eq!(sync_b_final.open_conflict_count, 0);
    assert_eq!(sync_a_final.conflicts_opened, 0);
    assert_eq!(sync_a_final.open_conflict_count, 0);
}

// ── Minimal Deterministic Loopback HTTP Mock Helper ──────────────────────────

struct HttpReq {
    method: String,
    target: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

async fn read_http_request(stream: &mut TcpStream) -> Option<HttpReq> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end;
    loop {
        let n = stream.read(&mut chunk).await.ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = pos + 4;
            break;
        }
    }
    let header_str = String::from_utf8_lossy(&buf[..header_end]);
    let mut lines = header_str.lines();
    let request_line = lines.next()?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    let content_len: usize = headers
        .get("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    let mut body = buf[header_end..].to_vec();
    while body.len() < content_len {
        let n = stream.read(&mut chunk).await.ok()?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(content_len);
    Some(HttpReq {
        method,
        target,
        headers,
        body,
    })
}

async fn write_http_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
) {
    let header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(header.as_bytes()).await;
    let _ = stream.write_all(body).await;
    let _ = stream.shutdown().await;
}

// ── 2. Supabase Storage Backend Mock HTTP Tests ──────────────────────────────

#[tokio::test]
async fn supabase_backend_pagination_headers_two_device_sync_and_upload_failure() {
    let objects: Arc<Mutex<BTreeMap<String, Vec<u8>>>> = Arc::new(Mutex::new(BTreeMap::new()));
    let fail_uploads = Arc::new(AtomicBool::new(false));
    let list_offsets = Arc::new(Mutex::new(Vec::<usize>::new()));
    let saw_upsert = Arc::new(AtomicBool::new(false));
    let saw_delete = Arc::new(AtomicBool::new(false));

    let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("bind");
    let addr = listener.local_addr().expect("addr");

    let objs = Arc::clone(&objects);
    let fail_up = Arc::clone(&fail_uploads);
    let offsets = Arc::clone(&list_offsets);
    let upsert_flag = Arc::clone(&saw_upsert);
    let delete_flag = Arc::clone(&saw_delete);

    let server = tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let Some(req) = read_http_request(&mut stream).await else {
                continue;
            };
            // Verify apikey & Authorization headers on every request
            let api_key_ok = req.headers.get("apikey").map(String::as_str) == Some("sb-secret-key")
                && req.headers.get("authorization").map(String::as_str)
                    == Some("Bearer sb-secret-key");
            if !api_key_ok {
                write_http_response(&mut stream, "401 Unauthorized", "application/json", br#"{"message":"bad key"}"#).await;
                continue;
            }

            if req.method == "POST" && req.target == "/storage/v1/object/list/herta-bucket" {
                let body: Value = serde_json::from_slice(&req.body).unwrap_or_default();
                let prefix = body.get("prefix").and_then(Value::as_str).unwrap_or("");
                let limit = body.get("limit").and_then(Value::as_u64).unwrap_or(1000) as usize;
                let offset = body.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
                offsets.lock().unwrap().push(offset);

                let prefix_slash = if prefix.is_empty() {
                    String::new()
                } else {
                    format!("{prefix}/")
                };
                let all_items: Vec<Value> = objs
                    .lock()
                    .unwrap()
                    .iter()
                    .filter_map(|(k, v)| {
                        let rel = k.strip_prefix(&prefix_slash)?;
                        Some(json!({
                            "name": rel,
                            "updated_at": "2026-02-01T00:00:00Z",
                            "metadata": { "size": v.len() }
                        }))
                    })
                    .collect();
                let slice: Vec<Value> = all_items.into_iter().skip(offset).take(limit).collect();
                let payload = serde_json::to_vec(&slice).unwrap();
                write_http_response(&mut stream, "200 OK", "application/json", &payload).await;
            } else if req.method == "POST" && req.target.starts_with("/storage/v1/object/herta-bucket/") {
                if req.headers.get("x-upsert").map(String::as_str) == Some("true") {
                    upsert_flag.store(true, Ordering::SeqCst);
                }
                if fail_up.load(Ordering::SeqCst) {
                    write_http_response(&mut stream, "500 Internal Server Error", "application/json", br#"{"message":"upload failed"}"#).await;
                    continue;
                }
                let path = req.target.trim_start_matches("/storage/v1/object/herta-bucket/");
                objs.lock().unwrap().insert(path.to_string(), req.body);
                write_http_response(&mut stream, "200 OK", "application/json", br#"{"Key":"ok"}"#).await;
            } else if req.method == "GET" && req.target.starts_with("/storage/v1/object/herta-bucket/") {
                let path = req.target.trim_start_matches("/storage/v1/object/herta-bucket/");
                let maybe = objs.lock().unwrap().get(path).cloned();
                if let Some(bytes) = maybe {
                    write_http_response(&mut stream, "200 OK", "application/octet-stream", &bytes).await;
                } else {
                    write_http_response(&mut stream, "404 Not Found", "application/json", br#"{"message":"not found"}"#).await;
                }
            } else if req.method == "DELETE" && req.target == "/storage/v1/object/herta-bucket" {
                delete_flag.store(true, Ordering::SeqCst);
                let body: Value = serde_json::from_slice(&req.body).unwrap_or_default();
                if let Some(prefixes) = body.get("prefixes").and_then(Value::as_array) {
                    let mut map = objs.lock().unwrap();
                    for p in prefixes {
                        if let Some(key) = p.as_str() {
                            map.remove(key);
                        }
                    }
                }
                write_http_response(&mut stream, "200 OK", "application/json", b"[]").await;
            } else {
                write_http_response(&mut stream, "404 Not Found", "text/plain", b"not found").await;
            }
        }
    });

    let cfg = SupabaseConfig::normalized(
        &format!("http://127.0.0.1:{}", addr.port()),
        "herta-bucket",
        Some("/sync/vault/"),
    )
    .expect("normalized config");
    assert_eq!(cfg.prefix.as_deref(), Some("sync/vault"));

    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .expect("http");
    let backend = SupabaseStorageBackend::new(http, cfg, "sb-secret-key".to_string());

    // Pagination check: seed 1005 synthetic files and verify offset=0 and offset=1000 are fetched
    {
        let mut map = objects.lock().unwrap();
        for i in 0..1005 {
            map.insert(format!("sync/vault/delta_{i:04}.herta.enc"), b"x".to_vec());
        }
    }
    let listed = backend.list_files().await.expect("paginated list");
    assert_eq!(listed.len(), 1005);
    assert_eq!(*list_offsets.lock().unwrap(), vec![0, 1000]);
    objects.lock().unwrap().clear();

    // Two-device full sync via SupabaseStorageBackend
    let (device_a, _) = device("device-A");
    let (device_b, _) = device("device-B");
    let created = install_vault(&device_a, "sb-passphrase");
    let stamp_a1 = "2026-02-01T00:00:00.000Z-000001-device-A";
    seed_wallet_and_tx(&device_a, stamp_a1, "device-A", "Supabase Cafe", 42000);

    let rep_a = orchestrator::sync_now_with_backend(&device_a, &backend, false)
        .await
        .expect("sync A supabase");
    assert_eq!(rep_a.status, "SYNCED");
    assert_eq!(rep_a.uploaded_snapshots, 1);
    assert!(saw_upsert.load(Ordering::SeqCst));
    assert_eq!(unsynced_op_count(&device_a), 0);

    unlock_remote_vault_passphrase(&device_b, &created.header, "sb-passphrase");
    let rep_b = orchestrator::sync_now_with_backend(&device_b, &backend, false)
        .await
        .expect("sync B supabase");
    assert_eq!(rep_b.status, "SYNCED");
    assert_eq!(tx_payee(&device_b, "tx-1").as_deref(), Some("Supabase Cafe"));

    // Crash-safe upload failure must keep is_synced = 0
    let stamp_a2 = "2026-02-01T00:10:00.000Z-000001-device-A";
    update_tx_bundle(&device_a, "sb-a2", stamp_a2, "device-A", stamp_a1, "Pending Edit", 99000);
    assert_eq!(unsynced_op_count(&device_a), 2);
    fail_uploads.store(true, Ordering::SeqCst);
    assert!(orchestrator::sync_now_with_backend(&device_a, &backend, false).await.is_err());
    assert_eq!(unsynced_op_count(&device_a), 2);

    // Retry succeeds and force_compact triggers DELETE with prefixes
    fail_uploads.store(false, Ordering::SeqCst);
    let rep_compact = orchestrator::sync_now_with_backend(&device_a, &backend, true)
        .await
        .expect("retry + compact");
    assert_eq!(rep_compact.status, "SYNCED");
    assert!(rep_compact.compacted);
    assert!(saw_delete.load(Ordering::SeqCst));
    assert_eq!(unsynced_op_count(&device_a), 0);

    server.abort();
}

// ── 3. Firebase Cloud Storage Backend Mock HTTP Tests ────────────────────────

#[tokio::test]
async fn firebase_backend_auth_refresh_pagination_sync_and_upload_failure() {
    let objects: Arc<Mutex<BTreeMap<String, Vec<u8>>>> = Arc::new(Mutex::new(BTreeMap::new()));
    let fail_uploads = Arc::new(AtomicBool::new(false));
    let refresh_calls = Arc::new(AtomicUsize::new(0));
    let active_token = Arc::new(Mutex::new("fresh-token-1".to_string()));

    let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let base_url = format!("http://127.0.0.1:{}", addr.port());

    let objs = Arc::clone(&objects);
    let fail_up = Arc::clone(&fail_uploads);
    let ref_calls = Arc::clone(&refresh_calls);
    let tok = Arc::clone(&active_token);

    let server = tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let Some(req) = read_http_request(&mut stream).await else {
                continue;
            };

            if req.method == "POST" && req.target.starts_with("/v1/accounts:signInWithPassword") {
                let resp = json!({
                    "idToken": "fresh-token-1",
                    "refreshToken": "fb-refresh-1",
                    "expiresIn": "3600"
                });
                write_http_response(&mut stream, "200 OK", "application/json", resp.to_string().as_bytes()).await;
                continue;
            }

            if req.method == "POST" && req.target.starts_with("/v1/token") {
                let count = ref_calls.fetch_add(1, Ordering::SeqCst) + 1;
                let next = format!("refreshed-token-{count}");
                *tok.lock().unwrap() = next.clone();
                let resp = json!({
                    "id_token": next,
                    "refresh_token": "fb-refresh-2",
                    "expires_in": "3600"
                });
                write_http_response(&mut stream, "200 OK", "application/json", resp.to_string().as_bytes()).await;
                continue;
            }

            // All storage endpoints require Bearer token matching active_token
            let expected_auth = format!("Bearer {}", tok.lock().unwrap());
            if req.headers.get("authorization").map(String::as_str) != Some(expected_auth.as_str()) {
                write_http_response(&mut stream, "401 Unauthorized", "application/json", br#"{"error":{"message":"invalid token"}}"#).await;
                continue;
            }

            if req.method == "GET" && req.target.starts_with("/v0/b/my-bucket/o?") {
                let parsed = url::Url::parse(&format!("http://localhost{}", req.target)).unwrap();
                let params: HashMap<String, String> = parsed
                    .query_pairs()
                    .map(|(k, v)| (k.into_owned(), v.into_owned()))
                    .collect();
                let prefix = params.get("prefix").map(String::as_str).unwrap_or("");
                let page_offset: usize = params
                    .get("pageToken")
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(0);
                let matching: Vec<(String, usize)> = objs
                    .lock()
                    .unwrap()
                    .iter()
                    .filter(|(k, _)| k.starts_with(prefix))
                    .map(|(k, v)| (k.clone(), v.len()))
                    .collect();
                // Paginate 2 items per page to exercise nextPageToken
                let page_size = 2usize;
                let page: Vec<Value> = matching
                    .iter()
                    .skip(page_offset)
                    .take(page_size)
                    .map(|(k, len)| json!({ "name": k, "size": len.to_string(), "updated": "2026-02-01T00:00:00Z" }))
                    .collect();
                let next_token = if page_offset + page_size < matching.len() {
                    Some((page_offset + page_size).to_string())
                } else {
                    None
                };
                let resp = json!({ "items": page, "nextPageToken": next_token });
                write_http_response(&mut stream, "200 OK", "application/json", resp.to_string().as_bytes()).await;
            } else if req.method == "POST" && req.target.starts_with("/v0/b/my-bucket/o?") {
                if fail_up.load(Ordering::SeqCst) {
                    write_http_response(&mut stream, "500 Internal Server Error", "application/json", br#"{"error":{"message":"boom"}}"#).await;
                    continue;
                }
                let parsed = url::Url::parse(&format!("http://localhost{}", req.target)).unwrap();
                let name = parsed
                    .query_pairs()
                    .find(|(k, _)| k == "name")
                    .map(|(_, v)| v.into_owned())
                    .unwrap_or_default();
                objs.lock().unwrap().insert(name, req.body);
                write_http_response(&mut stream, "200 OK", "application/json", br#"{"name":"ok"}"#).await;
            } else if req.method == "GET" && req.target.starts_with("/v0/b/my-bucket/o/") {
                let rest = req.target.trim_start_matches("/v0/b/my-bucket/o/");
                let encoded = rest.split('?').next().unwrap_or("");
                let decoded = encoded.replace("%2F", "/");
                let maybe = objs.lock().unwrap().get(&decoded).cloned();
                if let Some(bytes) = maybe {
                    write_http_response(&mut stream, "200 OK", "application/octet-stream", &bytes).await;
                } else {
                    write_http_response(&mut stream, "404 Not Found", "application/json", br#"{"error":{"message":"missing"}}"#).await;
                }
            } else if req.method == "DELETE" && req.target.starts_with("/v0/b/my-bucket/o/") {
                let encoded = req.target.trim_start_matches("/v0/b/my-bucket/o/");
                let decoded = encoded.replace("%2F", "/");
                objs.lock().unwrap().remove(&decoded);
                write_http_response(&mut stream, "204 No Content", "text/plain", b"").await;
            } else {
                write_http_response(&mut stream, "404 Not Found", "text/plain", b"unknown").await;
            }
        }
    });

    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .expect("http");

    // 1. Sign in via Identity Toolkit
    let signed_in = firebase::sign_in_with_password(
        &http,
        &base_url,
        "fb-web-key",
        "user@example.com",
        "secret-pass",
    )
    .await
    .expect("firebase sign in");
    assert_eq!(signed_in.id_token.as_deref(), Some("fresh-token-1"));
    assert_eq!(signed_in.refresh_token.as_deref(), Some("fb-refresh-1"));

    let (device_a, store_a) = device("device-A");
    let (device_b, store_b) = device("device-B");
    firebase::save_secrets(store_a.as_ref(), &signed_in).expect("save secrets A");
    // Seed Device B with an EXPIRED token to prove automatic Secure Token refresh works!
    firebase::save_secrets(
        store_b.as_ref(),
        &FirebaseSecrets {
            web_api_key: "fb-web-key".to_string(),
            id_token: Some("expired-token".to_string()),
            refresh_token: Some("fb-refresh-1".to_string()),
            expires_at_ms: Some(1), // expired
        },
    )
    .expect("save expired secrets B");

    let cfg = FirebaseConfig::normalized("gs://my-bucket/", Some("herta/user1"), "user@example.com")
        .expect("fb config");
    assert_eq!(cfg.bucket, "my-bucket");
    assert_eq!(cfg.prefix.as_deref(), Some("herta/user1"));

    let backend_a = FirebaseStorageBackend::with_base_urls(
        http.clone(),
        cfg.clone(),
        store_a.clone(),
        base_url.clone(),
        base_url.clone(),
    );
    let backend_b = FirebaseStorageBackend::with_base_urls(
        http,
        cfg,
        store_b.clone(),
        base_url.clone(),
        base_url,
    );

    let created = install_vault(&device_a, "fb-vault-pass");
    let stamp_a1 = "2026-02-01T00:00:00.000Z-000001-device-A";
    seed_wallet_and_tx(&device_a, stamp_a1, "device-A", "Firebase Bistro", 75000);

    let rep_a = orchestrator::sync_now_with_backend(&device_a, &backend_a, false)
        .await
        .expect("sync A firebase");
    assert_eq!(rep_a.status, "SYNCED");
    assert_eq!(rep_a.uploaded_snapshots, 1);

    // Push a delta too so there are 3 files (> page_size 2) to test nextPageToken pagination
    let stamp_a2 = "2026-02-01T00:05:00.000Z-000001-device-A";
    update_tx_bundle(&device_a, "fb-a2", stamp_a2, "device-A", stamp_a1, "Firebase Bistro v2", 80000);
    let rep_a2 = orchestrator::sync_now_with_backend(&device_a, &backend_a, false)
        .await
        .expect("sync A2 firebase");
    assert_eq!(rep_a2.uploaded_deltas, 1);

    // Device B has expired token -> auto-refreshes -> paginates all 3 files -> converges!
    unlock_remote_vault_passphrase(&device_b, &created.header, "fb-vault-pass");
    let rep_b = orchestrator::sync_now_with_backend(&device_b, &backend_b, false)
        .await
        .expect("sync B firebase");
    assert_eq!(rep_b.status, "SYNCED");
    assert_eq!(refresh_calls.load(Ordering::SeqCst), 1);
    assert_eq!(tx_payee(&device_b, "tx-1").as_deref(), Some("Firebase Bistro v2"));

    // Upload failure safety on Device B
    let stamp_b2 = "2026-02-01T00:10:00.000Z-000001-device-B";
    update_tx_bundle(&device_b, "fb-b2", stamp_b2, "device-B", stamp_a2, "Unsynced FB Edit", 85000);
    fail_uploads.store(true, Ordering::SeqCst);
    assert!(orchestrator::sync_now_with_backend(&device_b, &backend_b, false).await.is_err());
    assert_eq!(unsynced_op_count(&device_b), 2);

    server.abort();
}

// ── 4. Per-Provider Watermarks, Default Provider & Secret Masking Tests ──────

#[test]
fn per_provider_watermarks_legacy_drive_compat_and_secret_masking() {
    // Fresh device defaults to Syncthing
    let (fresh, _) = device("device-fresh");
    assert_eq!(
        config::get_active_provider(&fresh).expect("default provider"),
        SyncProviderKind::Syncthing
    );

    // Device with legacy Drive credentials defaults to GoogleDrive
    let (legacy, _) = device("device-legacy");
    oauth::save_client_credentials(legacy.secret_store(), "legacy-client-id", Some("legacy-secret"))
        .expect("save legacy creds");
    assert_eq!(
        config::get_active_provider(&legacy).expect("legacy provider"),
        SyncProviderKind::GoogleDrive
    );

    // Legacy drive_applied_file_ids_json transparently read for GoogleDrive, isolated from Syncthing/Supabase
    {
        let conn = legacy.lock().expect("lock");
        config::write_local_value(
            &conn,
            config::KEY_APPLIED_FILE_IDS,
            &json!(["drive-legacy-1", "drive-legacy-2"]),
        )
        .expect("write legacy applied");

        let drive_ids =
            config::read_applied_file_ids_for_provider(&conn, SyncProviderKind::GoogleDrive)
                .expect("read drive ids");
        assert_eq!(drive_ids, vec!["drive-legacy-1", "drive-legacy-2"]);

        let syncthing_ids =
            config::read_applied_file_ids_for_provider(&conn, SyncProviderKind::Syncthing)
                .expect("read syncthing ids");
        assert!(syncthing_ids.is_empty());

        config::write_applied_file_ids_for_provider(
            &conn,
            SyncProviderKind::Syncthing,
            &["snap-1.herta.enc".to_string()],
        )
        .expect("write syncthing ids");
        config::write_applied_file_ids_for_provider(
            &conn,
            SyncProviderKind::Supabase,
            &["sb-snap-1.herta.enc".to_string()],
        )
        .expect("write supabase ids");

        assert_eq!(
            config::read_applied_file_ids_for_provider(&conn, SyncProviderKind::Syncthing).unwrap(),
            vec!["snap-1.herta.enc"]
        );
        assert_eq!(
            config::read_applied_file_ids_for_provider(&conn, SyncProviderKind::Supabase).unwrap(),
            vec!["sb-snap-1.herta.enc"]
        );
        assert_eq!(
            config::read_applied_file_ids_for_provider(&conn, SyncProviderKind::GoogleDrive)
                .unwrap(),
            vec!["drive-legacy-1", "drive-legacy-2"]
        );
    }

    // Verify multi_provider_status_impl never leaks raw secrets
    supabase::save_api_key(fresh.secret_store(), "RAW_SUPABASE_SECRET_KEY").expect("save sb key");
    firebase::save_secrets(
        fresh.secret_store(),
        &FirebaseSecrets {
            web_api_key: "RAW_FIREBASE_WEB_KEY".to_string(),
            id_token: Some("RAW_ID_TOKEN".to_string()),
            refresh_token: Some("RAW_REFRESH_TOKEN".to_string()),
            expires_at_ms: Some(i64::MAX / 2),
        },
    )
    .expect("save fb secrets");

    let status = multi_provider_status_impl(&fresh).expect("status");
    let serialized = serde_json::to_string(&status).expect("serialize status");
    assert!(!serialized.contains("RAW_SUPABASE_SECRET_KEY"));
    assert!(!serialized.contains("RAW_FIREBASE_WEB_KEY"));
    assert!(!serialized.contains("RAW_ID_TOKEN"));
    assert!(!serialized.contains("RAW_REFRESH_TOKEN"));
    assert!(status.supabase.has_api_key);
    assert!(status.firebase.has_web_api_key);
    assert!(status.firebase.has_session);
}
