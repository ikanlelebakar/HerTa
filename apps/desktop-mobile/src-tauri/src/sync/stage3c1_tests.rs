use rusqlite::Connection;
use serde_json::{json, Map, Value};

use crate::crypto::envelope::{decrypt_payload, encrypt_payload, PayloadKind};
use crate::crypto::vault::{
    create_vault_with_params, unlock_with_passphrase, unlock_with_recovery_key, KdfParams,
};
use crate::db::commands::{self, load_snapshot};
use crate::db::connection::open_in_memory;
use crate::db::migrations::run;
use crate::db::schema_allowlist::{find_table, is_device_local, TABLES};

use super::compaction::{
    compact_timestamp, delta_filename, plan_compaction, plan_compaction_default,
    short_device_id, snapshot_filename, DEFAULT_COMPACTION_THRESHOLD,
};
use super::engine;
use super::packet::SyncDeltaPacket;
use super::snapshot::{apply_snapshot, export_snapshot};

fn migrated(device_id: &str) -> Connection {
    let mut connection = open_in_memory().expect("open memory");
    run(&mut connection).expect("run migrations");
    connection
        .execute(
            "INSERT INTO \"sync_metadata\" (\"key\", \"value\") VALUES ('device_id', ?1) \
             ON CONFLICT(\"key\") DO UPDATE SET \"value\" = excluded.\"value\"",
            [device_id],
        )
        .expect("seed device id");
    connection
}

fn row(value: Value) -> Map<String, Value> {
    value.as_object().expect("row object").clone()
}

fn put_row(connection: &Connection, table: &str, value: Value) {
    let spec = find_table(table).expect("known table");
    commands::upsert_row(connection, spec, &row(value)).expect("upsert row");
}

fn insert_oplog(
    connection: &Connection,
    op_id: &str,
    table_name: &str,
    record_id: &str,
    payload: &Value,
    stamp: &str,
    device_id: &str,
) {
    put_row(
        connection,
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
            "base_hlc": null,
            "batch_id": "batch-local",
            "supersedes_hlcs_json": null,
        }),
    );
}

fn table_rows(snapshot: &commands::SnapshotPayload, table: &str) -> Vec<Value> {
    snapshot.tables[table].as_array().cloned().unwrap_or_default()
}

fn transaction_row(id: &str, amount: i64, stamp: &str, device_id: &str) -> Value {
    json!({
        "id": id,
        "transaction_type_id": null,
        "transaction_date": "2026-02-01",
        "date": "2026-02-01",
        "payee": "Sim Payee",
        "note": null,
        "status": "POSTED",
        "type": "EXPENSE",
        "wallet_id": null,
        "to_wallet_id": null,
        "category_id": null,
        "amount": amount,
        "native_amount": amount,
        "currency": "IDR",
        "fx_rate": 1,
        "splits_json": "[]",
        "imported": 0,
        "hlc_timestamp": stamp,
        "device_id": device_id,
        "deleted_at": null
    })
}

fn journal_row(
    id: &str,
    transaction_id: &str,
    amount: i64,
    signed_amount: i64,
    stamp: &str,
    device_id: &str,
) -> Value {
    json!({
        "id": id,
        "transaction_id": transaction_id,
        "wallet_id": null,
        "category_id": null,
        "asset_id": null,
        "entry_side": if signed_amount < 0 { "CREDIT" } else { "DEBIT" },
        "entry_role": "STANDARD",
        "amount": amount,
        "signed_amount": signed_amount,
        "currency_code": "IDR",
        "exchange_rate": 1,
        "base_signed_amount": signed_amount,
        "memo": null,
        "hlc_timestamp": stamp,
        "device_id": device_id,
        "deleted_at": null
    })
}

fn assert_crdt_tables_equal(left: &Connection, right: &Connection) {
    let left_snapshot = load_snapshot(left).unwrap();
    let right_snapshot = load_snapshot(right).unwrap();
    let mut checked = 0usize;
    for spec in TABLES {
        if is_device_local(spec) {
            continue;
        }
        checked += 1;
        assert_eq!(
            table_rows(&left_snapshot, spec.domain),
            table_rows(&right_snapshot, spec.domain),
            "table {} diverged",
            spec.domain
        );
    }
    assert_eq!(checked, 18);
}

#[test]
fn encrypted_snapshot_and_delta_roundtrip_converge_two_devices_without_leaks() {
    let device_a = migrated("device-A");
    let device_b = migrated("device-B");
    let stamp_a = "2026-02-01T00:00:00.000Z-000001-device-A";

    let vault = create_vault_with_params("passphrase-A", KdfParams::fast_for_tests())
        .expect("create vault");

    // Device B has a clean seeded database (no oplog, no conflicts).
    put_row(
        &device_b,
        "categoryGroups",
        json!({
            "id": "seed-group",
            "name": "Seed Group",
            "kind": "LIVING",
            "hlc_timestamp": "2026-01-01T00:00:00.000Z-000001-device-B",
            "device_id": "device-B",
            "deleted_at": null
        }),
    );
    put_row(
        &device_b,
        "localConfig",
        json!({
            "key": "device_b_setting",
            "value_json": "{\"kept\":true}",
            "updated_at": "2026-01-01T00:00:00.000Z"
        }),
    );

    // Device A holds synced CRDT rows, a tombstone, sensitive device-local data,
    // and one unsynced oplog operation that predates the snapshot.
    put_row(
        &device_a,
        "walletTypes",
        json!({
            "id": "wt-cash",
            "name": "Cash",
            "accounting_nature": "ASSET",
            "hlc_timestamp": stamp_a,
            "device_id": "device-A",
            "deleted_at": null
        }),
    );
    put_row(
        &device_a,
        "wallets",
        json!({
            "id": "wal-cash",
            "wallet_type_id": "wt-cash",
            "name": "Main Wallet",
            "currency_code": "IDR",
            "include_in_net_worth": 1,
            "include_in_zbb": 1,
            "hlc_timestamp": stamp_a,
            "device_id": "device-A",
            "deleted_at": null
        }),
    );
    let group_a = json!({
        "id": "grp-living",
        "name": "Living",
        "kind": "LIVING",
        "hlc_timestamp": stamp_a,
        "device_id": "device-A",
        "deleted_at": null
    });
    put_row(&device_a, "categoryGroups", group_a.clone());
    put_row(
        &device_a,
        "categories",
        json!({
            "id": "cat-default",
            "name": "Default",
            "group_id": "grp-living",
            "hlc_timestamp": stamp_a,
            "device_id": "device-A",
            "deleted_at": "2026-02-03T00:00:00.000Z-000001-device-A"
        }),
    );
    put_row(
        &device_a,
        "categories",
        json!({
            "id": "cat-food",
            "name": "Food",
            "group_id": "grp-living",
            "hlc_timestamp": stamp_a,
            "device_id": "device-A",
            "deleted_at": null
        }),
    );
    put_row(
        &device_a,
        "transactions",
        json!({
            "id": "tx-1",
            "transaction_date": "2026-02-01",
            "date": "2026-02-01",
            "payee": "Canteen",
            "status": "POSTED",
            "type": "EXPENSE",
            "wallet_id": "wal-cash",
            "category_id": "cat-food",
            "amount": 15_000,
            "native_amount": 15_000,
            "currency": "IDR",
            "fx_rate": 1,
            "splits_json": "[]",
            "imported": 0,
            "hlc_timestamp": stamp_a,
            "device_id": "device-A",
            "deleted_at": null
        }),
    );
    put_row(
        &device_a,
        "journalEntries",
        json!({
            "id": "je-1",
            "transaction_id": "tx-1",
            "wallet_id": "wal-cash",
            "category_id": null,
            "entry_side": "CREDIT",
            "entry_role": "STANDARD",
            "amount": 15_000,
            "signed_amount": -15_000,
            "currency_code": "IDR",
            "exchange_rate": 1,
            "base_signed_amount": -15_000,
            "hlc_timestamp": stamp_a,
            "device_id": "device-A",
            "deleted_at": null
        }),
    );
    put_row(
        &device_a,
        "journalEntries",
        json!({
            "id": "je-2",
            "transaction_id": "tx-1",
            "wallet_id": null,
            "category_id": "cat-food",
            "entry_side": "DEBIT",
            "entry_role": "STANDARD",
            "amount": 15_000,
            "signed_amount": 15_000,
            "currency_code": "IDR",
            "exchange_rate": 1,
            "base_signed_amount": 15_000,
            "hlc_timestamp": stamp_a,
            "device_id": "device-A",
            "deleted_at": null
        }),
    );
    let large_features = "feature-toggle-off;".repeat(400);
    put_row(
        &device_a,
        "appSettings",
        json!({
            "id": "app-main",
            "base_currency": "IDR",
            "features_json": large_features,
            "hlc_timestamp": stamp_a,
            "device_id": "device-A",
            "deleted_at": null
        }),
    );
    // Device-local rows that must never leave device A.
    put_row(
        &device_a,
        "localConfig",
        json!({
            "key": "sensitive_local_secret",
            "value_json": "{\"token\":\"SUPER_SECRET_LOCAL_TOKEN\"}",
            "updated_at": "2026-02-01T00:00:00.000Z"
        }),
    );
    put_row(
        &device_a,
        "marketPrices",
        json!({
            "key": "XAU/IDR",
            "symbol": "XAU",
            "price": 1_000_000,
            "currency_code": "IDR",
            "provider_id": "local-provider",
            "fetched_at": "2026-02-01T00:00:00.000Z"
        }),
    );
    insert_oplog(
        &device_a,
        "op-a-1",
        "categoryGroups",
        "grp-living",
        &group_a,
        stamp_a,
        "device-A",
    );

    let pre_snapshot_delta = engine::export_delta(&device_a, false)
        .expect("export pre-snapshot delta")
        .expect("pre-snapshot delta exists");
    assert_eq!(pre_snapshot_delta.ops.len(), 1);

    let snapshot = export_snapshot(&device_a).expect("export snapshot");
    assert_eq!(snapshot.tables.len(), 18);
    assert!(snapshot.included_op_ids.contains(&"op-a-1".to_string()));
    for device_local in [
        "market_price_cache",
        "local_config",
        "crdt_oplog",
        "sync_metadata",
        "sync_conflicts",
    ] {
        assert!(
            !snapshot.tables.contains_key(device_local),
            "snapshot leaked device-local table {device_local}"
        );
    }
    let snapshot_plaintext = serde_json::to_vec(&snapshot).expect("serialize snapshot");
    let snapshot_text = String::from_utf8(snapshot_plaintext.clone()).unwrap();
    assert!(!snapshot_text.contains("SUPER_SECRET_LOCAL_TOKEN"));
    assert!(!snapshot_text.contains("local-provider"));
    assert!(!snapshot_text.contains("\"sensitive_local_secret\""));

    let snapshot_envelope = encrypt_payload(
        &vault.dek,
        PayloadKind::Snapshot,
        &vault.header.vault_id,
        &snapshot_plaintext,
    )
    .expect("encrypt snapshot");
    let envelope_json = serde_json::to_string(&snapshot_envelope).expect("serialize envelope");
    assert!(!envelope_json.contains("SUPER_SECRET_LOCAL_TOKEN"));
    assert!(envelope_json.len() < snapshot_plaintext.len());
    let filename = snapshot_filename(&snapshot.created_at, &snapshot.snapshot_id);
    assert!(filename.starts_with("snapshot_") && filename.ends_with(".herta.enc"));

    // Device B can unlock the same header with either passphrase or recovery key.
    let dek_from_passphrase = unlock_with_passphrase(&vault.header, "passphrase-A")
        .expect("unlock passphrase on device B");
    let dek_from_recovery =
        unlock_with_recovery_key(&vault.header, &vault.recovery_key).expect("unlock recovery");
    assert_eq!(*dek_from_passphrase, *vault.dek);
    assert_eq!(*dek_from_recovery, *vault.dek);

    let snapshot_plain = decrypt_payload(&dek_from_passphrase, &snapshot_envelope)
        .expect("decrypt snapshot on device B");
    let received_snapshot = serde_json::from_slice(&snapshot_plain).expect("parse snapshot");
    let fresh_report = apply_snapshot(&device_b, &received_snapshot).expect("apply snapshot");
    assert_eq!(fresh_report.mode, "FRESH");
    assert_eq!(fresh_report.conflicts_opened, 0);
    assert_eq!(fresh_report.open_conflict_count, 0);
    assert!(fresh_report.applied_count >= 6);

    let b_after_snapshot = load_snapshot(&device_b).unwrap();
    assert_eq!(
        table_rows(&b_after_snapshot, "categoryGroups").len(),
        1,
        "fresh snapshot replaced the seeded group"
    );
    let tombstones = table_rows(&b_after_snapshot, "categories");
    assert!(tombstones
        .iter()
        .any(|row| row["id"] == "cat-default" && !row["deleted_at"].is_null()));
    let b_local = table_rows(&b_after_snapshot, "localConfig");
    assert!(b_local.iter().all(|row| row["key"] != "sensitive_local_secret"));
    assert!(b_local.iter().any(|row| row["key"] == "device_b_setting"));
    assert!(table_rows(&b_after_snapshot, "marketPrices").is_empty());
    let metadata = table_rows(&b_after_snapshot, "syncMetadata");
    assert!(metadata.iter().any(|row| row["key"] == "schema_seeded_v1"));
    let floor = metadata
        .iter()
        .find(|row| row["key"] == "hlc_floor")
        .and_then(|row| row["value"].as_str())
        .expect("hlc_floor stored");
    assert!(
        snapshot
            .max_hlc
            .as_deref()
            .map(|max| floor > max)
            .unwrap_or(true),
        "hlc_floor {floor} must advance past snapshot max"
    );

    // Replaying a delta that predates the snapshot must be fully suppressed.
    let pre_delta_plaintext = serde_json::to_vec(&pre_snapshot_delta).unwrap();
    let pre_delta_envelope = encrypt_payload(
        &dek_from_recovery,
        PayloadKind::Delta,
        &vault.header.vault_id,
        &pre_delta_plaintext,
    )
    .unwrap();
    let pre_delta_plain =
        decrypt_payload(&dek_from_recovery, &pre_delta_envelope).expect("decrypt old delta");
    let pre_delta: SyncDeltaPacket = serde_json::from_slice(&pre_delta_plain).unwrap();
    let replay_report = engine::apply_delta(&device_b, &pre_delta).expect("replay old delta");
    assert_eq!(replay_report.applied_count, 0);
    assert_eq!(replay_report.conflicts_opened, 0);
    assert_eq!(replay_report.open_conflict_count, 0);
    assert!(replay_report.skipped_count >= 1);

    // Device A creates a trailing edit and delta after the snapshot.
    let stamp_trailing = "2026-02-04T00:00:00.000Z-000001-device-A";
    let tx_trailing = transaction_row("tx-2", 25_000, stamp_trailing, "device-A");
    let je_trailing_1 =
        journal_row("je-3", "tx-2", 25_000, -25_000, stamp_trailing, "device-A");
    let je_trailing_2 =
        journal_row("je-4", "tx-2", 25_000, 25_000, stamp_trailing, "device-A");
    put_row(&device_a, "transactions", tx_trailing.clone());
    put_row(&device_a, "journalEntries", je_trailing_1.clone());
    put_row(&device_a, "journalEntries", je_trailing_2.clone());
    insert_oplog(
        &device_a,
        "op-a-2",
        "transactions",
        "tx-2",
        &tx_trailing,
        stamp_trailing,
        "device-A",
    );
    insert_oplog(
        &device_a,
        "op-a-3",
        "journalEntries",
        "je-3",
        &je_trailing_1,
        stamp_trailing,
        "device-A",
    );
    insert_oplog(
        &device_a,
        "op-a-4",
        "journalEntries",
        "je-4",
        &je_trailing_2,
        stamp_trailing,
        "device-A",
    );
    let trailing_delta = engine::export_delta(&device_a, true)
        .expect("export trailing delta")
        .expect("trailing delta exists");
    assert_eq!(trailing_delta.ops.len(), 4);
    assert!(trailing_delta.ops.iter().any(|op| op.op_id == "op-a-2"));
    assert!(trailing_delta
        .ops
        .iter()
        .all(|op| find_table(&op.table_name).map(|spec| !is_device_local(spec)).unwrap_or(false)));
    let trailing_plaintext = serde_json::to_vec(&trailing_delta).unwrap();
    assert!(!String::from_utf8_lossy(&trailing_plaintext).contains("SUPER_SECRET_LOCAL_TOKEN"));
    let trailing_envelope = encrypt_payload(
        &dek_from_passphrase,
        PayloadKind::Delta,
        &vault.header.vault_id,
        &trailing_plaintext,
    )
    .unwrap();
    let trailing_decrypted =
        decrypt_payload(&dek_from_passphrase, &trailing_envelope).expect("decrypt delta");
    let trailing_packet: SyncDeltaPacket = serde_json::from_slice(&trailing_decrypted).unwrap();
    let delta_report = engine::apply_delta(&device_b, &trailing_packet).expect("apply delta");
    assert_eq!(delta_report.applied_count, 3);
    assert!(delta_report.skipped_count >= 1);
    assert_eq!(delta_report.conflicts_opened, 0);
    let delta_file = delta_filename(
        &trailing_packet.created_at,
        &trailing_packet.source_device_id,
        &trailing_packet.packet_id,
    );
    assert!(delta_file.starts_with("delta_") && delta_file.ends_with(".herta.enc"));

    assert_crdt_tables_equal(&device_a, &device_b);
    let final_b = load_snapshot(&device_b).unwrap();
    assert!(table_rows(&final_b, "transactions")
        .iter()
        .any(|row| row["id"] == "tx-2"));
    assert!(table_rows(&final_b, "localConfig")
        .iter()
        .all(|row| row["key"] != "sensitive_local_secret"));
    assert!(table_rows(&final_b, "marketPrices").is_empty());
}

#[test]
fn merging_snapshot_on_existing_device_preserves_local_writes_and_opens_conflict() {
    let device_a = migrated("device-A");
    let device_b = migrated("device-B");
    let stamp_a = "2026-02-01T00:00:00.000Z-000001-device-A";
    let stamp_b = "2026-02-02T00:00:00.000Z-000001-device-B";

    let local_tx = transaction_row("tx-merge", 10_000, stamp_a, "device-A");
    put_row(&device_a, "transactions", local_tx.clone());
    put_row(
        &device_a,
        "journalEntries",
        journal_row("je-m1", "tx-merge", 10_000, -10_000, stamp_a, "device-A"),
    );
    put_row(
        &device_a,
        "journalEntries",
        journal_row("je-m2", "tx-merge", 10_000, 10_000, stamp_a, "device-A"),
    );
    let local_only = transaction_row("tx-local-only", 7_000, stamp_a, "device-A");
    put_row(&device_a, "transactions", local_only.clone());
    put_row(
        &device_a,
        "journalEntries",
        journal_row("je-l1", "tx-local-only", 7_000, -7_000, stamp_a, "device-A"),
    );
    put_row(
        &device_a,
        "journalEntries",
        journal_row("je-l2", "tx-local-only", 7_000, 7_000, stamp_a, "device-A"),
    );
    insert_oplog(
        &device_a,
        "op-local-only",
        "transactions",
        "tx-local-only",
        &local_only,
        stamp_a,
        "device-A",
    );

    put_row(
        &device_b,
        "transactions",
        transaction_row("tx-merge", 20_000, stamp_b, "device-B"),
    );
    put_row(
        &device_b,
        "journalEntries",
        journal_row("je-m1", "tx-merge", 20_000, -20_000, stamp_b, "device-B"),
    );
    put_row(
        &device_b,
        "journalEntries",
        journal_row("je-m2", "tx-merge", 20_000, 20_000, stamp_b, "device-B"),
    );
    put_row(
        &device_b,
        "categoryGroups",
        json!({
            "id": "grp-b-only",
            "name": "Remote Group",
            "kind": "LIVING",
            "hlc_timestamp": stamp_b,
            "device_id": "device-B",
            "deleted_at": null
        }),
    );

    let snapshot = export_snapshot(&device_b).expect("snapshot from B");
    let report = apply_snapshot(&device_a, &snapshot).expect("merge snapshot into A");
    assert_eq!(report.mode, "MERGE");
    assert!(report.conflicts_opened >= 1);
    assert!(report.open_conflict_count >= 1);
    assert!(report.applied_count >= 1);

    let conflicts = engine::list_conflicts(&device_a, Some("OPEN")).expect("list conflicts");
    assert!(!conflicts.is_empty());
    assert!(conflicts.iter().any(|conflict| conflict.entity_type == "TRANSACTION_BUNDLE"));

    let after = load_snapshot(&device_a).unwrap();
    let transactions = table_rows(&after, "transactions");
    assert!(transactions.iter().any(|row| row["id"] == "tx-local-only"));
    let merged = transactions
        .iter()
        .find(|row| row["id"] == "tx-merge")
        .expect("conflicting tx kept locally");
    assert_eq!(merged["amount"], 10_000);
    assert_eq!(merged["device_id"], "device-A");
    assert!(table_rows(&after, "categoryGroups")
        .iter()
        .any(|row| row["id"] == "grp-b-only"));

    let unsynced: i64 = device_a
        .query_row(
            "SELECT COUNT(*) FROM \"crdt_oplog\" WHERE \"is_synced\" = 0",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(unsynced, 1);
    let remaining = engine::export_delta(&device_a, false)
        .expect("export local")
        .expect("local op remains");
    assert!(remaining.ops.iter().any(|op| op.op_id == "op-local-only"));
}

#[test]
fn compaction_planner_triggers_at_threshold_and_only_supersedes_old_deltas() {
    assert_eq!(DEFAULT_COMPACTION_THRESHOLD, 50);
    assert_eq!(
        compact_timestamp("2026-02-01T03:04:05.000Z-000001-device-A"),
        "20260201T030405Z"
    );
    assert_eq!(short_device_id("Device-A:1234"), "devicea1");
    assert_eq!(
        snapshot_filename("2026-02-01T03:04:05.000Z", "snap-abc"),
        "snapshot_20260201T030405Z_snap-abc.herta.enc"
    );
    assert_eq!(
        delta_filename(
            "2026-02-01T03:04:05.000Z",
            "device-A",
            "pkt-abc"
        ),
        "delta_20260201T030405Z_devicea_pkt-abc.herta.enc"
    );

    let below: Vec<String> = (0..10)
        .map(|index| {
            delta_filename(
                &format!("2026-02-01T00:00:{:02}.000Z", index),
                "device-A",
                &format!("pkt-{index}"),
            )
        })
        .collect();
    let below_plan = plan_compaction_default(&below);
    assert!(!below_plan.should_compact);
    assert_eq!(below_plan.delta_count, 10);
    assert!(below_plan.latest_snapshot.is_none());
    assert!(below_plan.deletion_candidates.is_empty());
    assert!(!below_plan.new_snapshot_required);

    let fifty: Vec<String> = (0..50)
        .map(|index| {
            delta_filename(
                &format!("2026-02-01T00:{:02}:{:02}.000Z", index / 60, index % 60),
                "device-A",
                &format!("pkt-{index}"),
            )
        })
        .collect();
    let trigger = plan_compaction_default(&fifty);
    assert!(trigger.should_compact);
    assert_eq!(trigger.delta_count, 50);
    assert!(trigger.new_snapshot_required);
    assert!(trigger.deletion_candidates.is_empty());

    let mixed = vec![
        "vault.json".to_string(),
        snapshot_filename("2026-02-01T00:00:10.000Z", "snap-old"),
        snapshot_filename("2026-02-01T00:00:30.000Z", "snap-new"),
        delta_filename("2026-02-01T00:00:05.000Z", "device-A", "pkt-before-old"),
        delta_filename("2026-02-01T00:00:20.000Z", "device-A", "pkt-between"),
        delta_filename("2026-02-01T00:00:40.000Z", "device-A", "pkt-after"),
    ];
    let plan = plan_compaction(&mixed, 2);
    assert!(plan.should_compact);
    assert_eq!(plan.delta_count, 3);
    assert_eq!(
        plan.latest_snapshot.as_deref(),
        Some("snapshot_20260201T000030Z_snap-new.herta.enc")
    );
    assert_eq!(
        plan.deletion_candidates,
        vec![
            "delta_20260201T000005Z_devicea_pkt-before-old.herta.enc".to_string(),
            "delta_20260201T000020Z_devicea_pkt-between.herta.enc".to_string()
        ]
    );
    assert!(!plan
        .deletion_candidates
        .iter()
        .any(|name| name.contains("pkt-after")));
}
