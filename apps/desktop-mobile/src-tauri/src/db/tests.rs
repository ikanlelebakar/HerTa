use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::Connection;
use serde_json::{json, Map, Value};

use super::commands::{
    commit_batch, load_snapshot, reset_all, DbMutation, SnapshotPayload,
};
use super::connection::{open_file, open_in_memory};
use super::migrations::{run, schema_version};
use super::schema_allowlist::TABLES;

fn row(value: Value) -> Map<String, Value> {
    value.as_object().expect("row must be object").clone()
}

fn upsert(table: &str, record_id: &str, value: Value) -> DbMutation {
    DbMutation {
        table: table.to_string(),
        record_id: record_id.to_string(),
        operation: "UPSERT".to_string(),
        row: Some(row(value)),
    }
}

fn tombstone(table: &str, record_id: &str, value: Value) -> DbMutation {
    DbMutation {
        table: table.to_string(),
        record_id: record_id.to_string(),
        operation: "DELETE".to_string(),
        row: Some(row(value)),
    }
}

fn hard_delete(table: &str, record_id: &str) -> DbMutation {
    DbMutation {
        table: table.to_string(),
        record_id: record_id.to_string(),
        operation: "DELETE".to_string(),
        row: None,
    }
}

fn migrated_memory() -> Connection {
    let mut connection = open_in_memory().expect("open memory");
    run(&mut connection).expect("run migrations");
    connection
}

fn rows(payload: &SnapshotPayload, table: &str) -> Vec<Value> {
    payload.tables[table]
        .as_array()
        .unwrap_or_else(|| panic!("missing table {table}"))
        .clone()
}

fn temp_path(label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    std::env::temp_dir().join(format!(
        "herta-sqlite-{label}-{}-{nanos}",
        std::process::id()
    ))
}

#[test]
fn migrations_create_23_tables_and_are_idempotent() {
    let mut connection = open_in_memory().expect("open memory");
    run(&mut connection).expect("first migration");
    run(&mut connection).expect("second migration is idempotent");
    assert_eq!(schema_version(&connection).unwrap(), 3);

    let mut statement = connection
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .unwrap();
    let actual_tables: Vec<String> = statement
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .map(|entry| entry.unwrap())
        .collect();
    assert_eq!(actual_tables.len(), 23);

    let expected_sql: BTreeSet<&str> = TABLES.iter().map(|spec| spec.sql).collect();
    assert_eq!(expected_sql.len(), 23);
    let actual_set: BTreeSet<&str> = actual_tables.iter().map(String::as_str).collect();
    assert_eq!(expected_sql, actual_set);

    for spec in TABLES {
        let pragma = format!("PRAGMA table_info(\"{}\")", spec.sql);
        let mut info = connection.prepare(&pragma).unwrap();
        let columns: Vec<(String, i64)> = info
            .query_map([], |row| Ok((row.get::<_, String>(1)?, row.get::<_, i64>(5)?)))
            .unwrap()
            .map(|entry| entry.unwrap())
            .collect();
        let names: Vec<&str> = columns.iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(
            names,
            spec.columns.to_vec(),
            "columns mismatch for {}",
            spec.sql
        );
        let pk_columns: Vec<&str> = columns
            .iter()
            .filter(|(_, pk)| *pk > 0)
            .map(|(name, _)| name.as_str())
            .collect();
        assert_eq!(
            pk_columns,
            vec![spec.pk],
            "primary key mismatch for {}",
            spec.sql
        );
    }

    let mut index_stmt = connection
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .unwrap();
    let indexes: BTreeSet<String> = index_stmt
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .map(|entry| entry.unwrap())
        .collect();
    for expected in [
        "idx_journal_entries_transaction_id",
        "idx_journal_entries_wallet_id",
        "idx_transactions_import_hash",
        "idx_transactions_transaction_date",
        "idx_budget_allocations_month_category",
        "idx_crdt_oplog_sync_hlc",
        "idx_sync_conflicts_status",
        "idx_sync_conflicts_target",
    ] {
        assert!(indexes.contains(expected), "missing index {expected}");
    }
}

#[test]
fn migration_v1_to_v2_preserves_existing_rows_and_adds_columns() {
    let mut connection = open_in_memory().expect("open memory");
    connection
        .execute_batch(include_str!("v1_initial.sql"))
        .unwrap();
    connection
        .execute_batch("PRAGMA user_version = 1;")
        .unwrap();
    let stamp = "2026-02-01T00:00:00.000Z-000001-device-A";
    connection
        .execute(
            "INSERT INTO crdt_oplog \
             (op_id, table_name, record_id, operation, payload_json, hlc_timestamp, device_id, is_synced, created_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8)",
            rusqlite::params![
                "op-v1",
                "categories",
                "cat-v1",
                "UPSERT",
                "{\"id\":\"cat-v1\"}",
                stamp,
                "device-A",
                "2026-02-01T00:00:00.000Z"
            ],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO sync_metadata (key, value) VALUES ('device_id', 'device-A')",
            [],
        )
        .unwrap();

    run(&mut connection).expect("v2 migration");
    assert_eq!(schema_version(&connection).unwrap(), 3);

    let payload = load_snapshot(&connection).unwrap();
    assert_eq!(payload.schema_version, 3);
    assert_eq!(payload.tables.len(), 23);
    let oplog = &rows(&payload, "crdtOplog")[0];
    assert_eq!(oplog["op_id"], "op-v1");
    assert_eq!(oplog["hlc_timestamp"], stamp);
    assert_eq!(oplog["base_hlc"], Value::Null);
    assert_eq!(oplog["batch_id"], Value::Null);
    assert_eq!(oplog["supersedes_hlcs_json"], Value::Null);
    assert_eq!(rows(&payload, "syncMetadata")[0]["value"], "device-A");
    assert!(rows(&payload, "syncConflicts").is_empty());
}

#[test]
fn file_database_creates_parent_dirs_and_uses_wal_and_pragmas() {
    let base = temp_path("wal");
    let path = base.join("nested").join("herta.db");
    {
        let mut connection = open_file(&path).expect("open file");
        run(&mut connection).expect("migrate file");
        let journal_mode: String = connection
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .unwrap();
        assert_eq!(journal_mode.to_lowercase(), "wal");
        let foreign_keys: i64 = connection
            .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
            .unwrap();
        assert_eq!(foreign_keys, 1);
        let busy_timeout: i64 = connection
            .query_row("PRAGMA busy_timeout", [], |row| row.get(0))
            .unwrap();
        assert_eq!(busy_timeout, 5000);
        let synchronous: i64 = connection
            .query_row("PRAGMA synchronous", [], |row| row.get(0))
            .unwrap();
        assert_eq!(synchronous, 1);
    }
    assert!(path.exists());
    let _ = fs::remove_dir_all(base);
}

#[test]
fn crdt_and_device_local_round_trip_json_booleans_and_nullable_fks() {
    let mut connection = migrated_memory();
    let stamp = "2026-02-01T00:00:00.000Z-000000-device-A";
    let mutations = vec![
        upsert(
            "walletTypes",
            "wt-bank",
            json!({
                "id": "wt-bank",
                "name": "Bank",
                "accounting_nature": "ASSET",
                "sort_order": 1,
                "is_archived": 0,
                "counts_as_asset": 1,
                "hlc_timestamp": stamp,
                "device_id": "device-A",
                "deleted_at": null
            }),
        ),
        upsert(
            "wallets",
            "wal-1",
            json!({
                "id": "wal-1",
                "wallet_type_id": "wt-bank",
                "name": "Main",
                "currency_code": "IDR",
                "initial_balance": 100000,
                "include_in_zbb": 1,
                "hlc_timestamp": stamp,
                "device_id": "device-A",
                "deleted_at": null
            }),
        ),
        upsert(
            "categoryGroups",
            "grp-1",
            json!({
                "id": "grp-1",
                "name": "Living",
                "kind": "LIVING",
                "hlc_timestamp": stamp,
                "device_id": "device-A",
                "deleted_at": null
            }),
        ),
        upsert(
            "categories",
            "cat-1",
            json!({
                "id": "cat-1",
                "parent_id": null,
                "name": "Food",
                "category_group": "grp-1",
                "default_flow": "OUTFLOW",
                "cashflow_class": "ESSENTIAL_EXPENSE",
                "linked_wallet_id": "wal-1",
                "is_system_managed": 1,
                "is_emergency_fund": 0,
                "is_archived": 0,
                "archived": 0,
                "group_id": "grp-1",
                "monthly_target": 500000,
                "rollover": 1,
                "hlc_timestamp": stamp,
                "device_id": "device-A",
                "deleted_at": null
            }),
        ),
        upsert(
            "watchWallets",
            "watch-1",
            json!({
                "id": "watch-1",
                "label": "Vault",
                "chain": "ethereum",
                "address": "0xabc",
                "linked_wallet_id": null,
                "tracked_tokens_json": "[{\"symbol\":\"USDC\",\"decimals\":6}]",
                "last_synced_at": null,
                "hlc_timestamp": stamp,
                "device_id": "device-A",
                "deleted_at": null
            }),
        ),
        upsert(
            "appSettings",
            "app-settings",
            json!({
                "id": "app-settings",
                "base_currency": "IDR",
                "is_multi_currency_enabled": 1,
                "enabled_currencies_json": "[\"IDR\",\"USD\"]",
                "features_json": "{\"investments\":true}",
                "asset_classes_json": "[]",
                "hlc_timestamp": stamp,
                "device_id": "device-A",
                "deleted_at": null
            }),
        ),
        upsert(
            "marketPrices",
            "BTC/IDR",
            json!({
                "key": "BTC/IDR",
                "symbol": "BTC",
                "price": 1000000,
                "currency_code": "IDR",
                "manual_override_price": null,
                "updated_at": "2026-02-01T00:00:00.000Z",
                "is_stale": 0
            }),
        ),
        upsert(
            "localConfig",
            "ui_preferences",
            json!({
                "key": "ui_preferences",
                "value_json": "{\"locale\":\"id\",\"nested\":[1,true]}",
                "updated_at": "2026-02-01T00:00:00.000Z"
            }),
        ),
        upsert(
            "syncMetadata",
            "device_id",
            json!({"key": "device_id", "value": "device-A"}),
        ),
        upsert(
            "crdtOplog",
            "op-1",
            json!({
                "op_id": "op-1",
                "table_name": "wallets",
                "record_id": "wal-1",
                "operation": "UPSERT",
                "payload_json": "{\"id\":\"wal-1\"}",
                "hlc_timestamp": stamp,
                "device_id": "device-A",
                "is_synced": 0,
                "created_at": "2026-02-01T00:00:00.000Z"
            }),
        ),
    ];

    commit_batch(&mut connection, &mutations).expect("commit batch");
    let payload = load_snapshot(&connection).expect("load snapshot");
    assert_eq!(payload.schema_version, 3);
    assert_eq!(payload.tables.len(), 23);

    let wallet = &rows(&payload, "wallets")[0];
    assert_eq!(wallet["wallet_type_id"], "wt-bank");
    assert_eq!(wallet["include_in_zbb"], 1);
    assert_eq!(wallet["deleted_at"], Value::Null);
    let category = &rows(&payload, "categories")[0];
    assert_eq!(category["parent_id"], Value::Null);
    assert_eq!(category["linked_wallet_id"], "wal-1");
    assert_eq!(category["rollover"], 1);
    let watch = &rows(&payload, "watchWallets")[0];
    assert_eq!(watch["linked_wallet_id"], Value::Null);
    assert_eq!(
        watch["tracked_tokens_json"],
        "[{\"symbol\":\"USDC\",\"decimals\":6}]"
    );
    let settings = &rows(&payload, "appSettings")[0];
    assert_eq!(
        settings["features_json"],
        "{\"investments\":true}"
    );
    assert_eq!(
        rows(&payload, "localConfig")[0]["value_json"],
        "{\"locale\":\"id\",\"nested\":[1,true]}"
    );
    assert_eq!(rows(&payload, "syncMetadata")[0]["value"], "device-A");
    let price = &rows(&payload, "marketPrices")[0];
    assert_eq!(price["key"], "BTC/IDR");
    assert_eq!(price["manual_override_price"], Value::Null);
    assert_eq!(price["is_stale"], 0);
    let op = &rows(&payload, "crdtOplog")[0];
    assert_eq!(op["op_id"], "op-1");
    assert_eq!(op["is_synced"], 0);
}

#[test]
fn allowlist_rejects_unknown_table_column_and_operation_atomically() {
    let mut connection = migrated_memory();
    let stamp = "2026-02-01T00:00:00.000Z-000000-device-A";
    let valid = upsert(
        "walletTypes",
        "wt-ok",
        json!({
            "id": "wt-ok",
            "name": "Bank",
            "hlc_timestamp": stamp,
            "device_id": "device-A",
            "deleted_at": null
        }),
    );

    let unknown_table = DbMutation {
        table: "raw_sql_table".to_string(),
        record_id: "x".to_string(),
        operation: "UPSERT".to_string(),
        row: Some(row(json!({"id": "x"}))),
    };
    let error = commit_batch(&mut connection, &[valid.clone(), unknown_table])
        .expect_err("unknown table must fail");
    assert!(error.contains("allowlist"));
    assert!(rows(&load_snapshot(&connection).unwrap(), "walletTypes").is_empty());

    let unknown_column = upsert("walletTypes", "wt-bad", json!({"id": "wt-bad", "evil": 1}));
    let error = commit_batch(&mut connection, &[valid.clone(), unknown_column])
        .expect_err("unknown column must fail");
    assert!(error.contains("not allowed"));
    assert!(rows(&load_snapshot(&connection).unwrap(), "walletTypes").is_empty());

    let unknown_op = DbMutation {
        table: "walletTypes".to_string(),
        record_id: "wt-ok".to_string(),
        operation: "DROP".to_string(),
        row: Some(row(json!({"id": "wt-ok"}))),
    };
    let error = commit_batch(&mut connection, &[valid, unknown_op])
        .expect_err("unknown operation must fail");
    assert!(error.contains("Unsupported"));
    assert!(rows(&load_snapshot(&connection).unwrap(), "walletTypes").is_empty());
}

#[test]
fn deferred_fk_violation_rolls_back_earlier_mutations() {
    let mut connection = migrated_memory();
    let stamp = "2026-02-01T00:00:00.000Z-000000-device-A";
    let mutations = vec![
        upsert(
            "walletTypes",
            "wt-ok",
            json!({
                "id": "wt-ok",
                "name": "Bank",
                "hlc_timestamp": stamp,
                "device_id": "device-A",
                "deleted_at": null
            }),
        ),
        upsert(
            "wallets",
            "wal-bad",
            json!({
                "id": "wal-bad",
                "wallet_type_id": "wt-missing",
                "name": "Broken",
                "currency_code": "IDR",
                "hlc_timestamp": stamp,
                "device_id": "device-A",
                "deleted_at": null
            }),
        ),
    ];
    let error = commit_batch(&mut connection, &mutations)
        .expect_err("deferred foreign key must reject commit");
    assert!(
        error.to_lowercase().contains("foreign key"),
        "unexpected error: {error}"
    );
    let payload = load_snapshot(&connection).unwrap();
    assert!(rows(&payload, "walletTypes").is_empty());
    assert!(rows(&payload, "wallets").is_empty());

    // Valid forward references inside one batch commit because FKs are deferred.
    let forward = vec![
        upsert(
            "categories",
            "cat-child",
            json!({
                "id": "cat-child",
                "parent_id": "cat-parent",
                "group_id": "grp-1",
                "name": "Child",
                "hlc_timestamp": stamp,
                "device_id": "device-A",
                "deleted_at": null
            }),
        ),
        upsert(
            "categories",
            "cat-parent",
            json!({
                "id": "cat-parent",
                "parent_id": null,
                "group_id": "grp-1",
                "name": "Parent",
                "hlc_timestamp": stamp,
                "device_id": "device-A",
                "deleted_at": null
            }),
        ),
        upsert(
            "categoryGroups",
            "grp-1",
            json!({
                "id": "grp-1",
                "name": "Living",
                "kind": "LIVING",
                "hlc_timestamp": stamp,
                "device_id": "device-A",
                "deleted_at": null
            }),
        ),
    ];
    commit_batch(&mut connection, &forward).expect("forward refs commit");
    assert_eq!(rows(&load_snapshot(&connection).unwrap(), "categories").len(), 2);
}

#[test]
fn tombstones_persist_and_device_local_hard_delete_removes_rows() {
    let mut connection = migrated_memory();
    let stamp = "2026-02-01T00:00:00.000Z-000000-device-A";
    commit_batch(
        &mut connection,
        &[
            upsert(
                "categoryGroups",
                "grp-1",
                json!({
                    "id": "grp-1",
                    "name": "Living",
                    "kind": "LIVING",
                    "hlc_timestamp": stamp,
                    "device_id": "device-A",
                    "deleted_at": null
                }),
            ),
            upsert(
                "localConfig",
                "temp",
                json!({
                    "key": "temp",
                    "value_json": "{}",
                    "updated_at": "2026-02-01T00:00:00.000Z"
                }),
            ),
        ],
    )
    .unwrap();

    commit_batch(
        &mut connection,
        &[
            tombstone(
                "categoryGroups",
                "grp-1",
                json!({
                    "id": "grp-1",
                    "name": "Living",
                    "kind": "LIVING",
                    "hlc_timestamp": stamp,
                    "device_id": "device-A",
                    "deleted_at": "2026-02-02T00:00:00.000Z-000000-device-A"
                }),
            ),
            hard_delete("localConfig", "temp"),
        ],
    )
    .unwrap();

    let payload = load_snapshot(&connection).unwrap();
    let group = &rows(&payload, "categoryGroups")[0];
    assert_eq!(
        group["deleted_at"],
        "2026-02-02T00:00:00.000Z-000000-device-A"
    );
    assert!(rows(&payload, "localConfig").is_empty());
}

#[test]
fn reset_all_replaces_every_table_atomically() {
    let mut connection = migrated_memory();
    let stamp = "2026-02-01T00:00:00.000Z-000000-device-A";
    commit_batch(
        &mut connection,
        &[
            upsert(
                "walletTypes",
                "wt-old",
                json!({
                    "id": "wt-old",
                    "name": "Old",
                    "hlc_timestamp": stamp,
                    "device_id": "device-A",
                    "deleted_at": null
                }),
            ),
            upsert(
                "wallets",
                "wal-old",
                json!({
                    "id": "wal-old",
                    "wallet_type_id": "wt-old",
                    "name": "Old Wallet",
                    "currency_code": "IDR",
                    "hlc_timestamp": stamp,
                    "device_id": "device-A",
                    "deleted_at": null
                }),
            ),
            upsert(
                "localConfig",
                "kept",
                json!({
                    "key": "kept",
                    "value_json": "{}",
                    "updated_at": "2026-02-01T00:00:00.000Z"
                }),
            ),
        ],
    )
    .unwrap();

    let seed = vec![
        upsert(
            "wallets",
            "wal-new",
            json!({
                "id": "wal-new",
                "wallet_type_id": "wt-new",
                "name": "New Wallet",
                "currency_code": "IDR",
                "hlc_timestamp": stamp,
                "device_id": "device-A",
                "deleted_at": null
            }),
        ),
        upsert(
            "walletTypes",
            "wt-new",
            json!({
                "id": "wt-new",
                "name": "New",
                "hlc_timestamp": stamp,
                "device_id": "device-A",
                "deleted_at": null
            }),
        ),
        upsert(
            "localConfig",
            "fresh",
            json!({
                "key": "fresh",
                "value_json": "{\"ok\":true}",
                "updated_at": "2026-02-01T00:00:00.000Z"
            }),
        ),
    ];
    reset_all(&mut connection, &seed).expect("reset succeeds");
    let payload = load_snapshot(&connection).unwrap();
    assert_eq!(rows(&payload, "walletTypes").len(), 1);
    assert_eq!(rows(&payload, "walletTypes")[0]["id"], "wt-new");
    assert_eq!(rows(&payload, "wallets")[0]["id"], "wal-new");
    let local = rows(&payload, "localConfig");
    assert_eq!(local.len(), 1);
    assert_eq!(local[0]["key"], "fresh");

    let bad_seed = vec![upsert(
        "wallets",
        "wal-broken",
        json!({
            "id": "wal-broken",
            "wallet_type_id": "missing-type",
            "name": "Broken",
            "currency_code": "IDR",
            "hlc_timestamp": stamp,
            "device_id": "device-A",
            "deleted_at": null
        }),
    )];
    assert!(reset_all(&mut connection, &bad_seed).is_err());
    let unchanged = load_snapshot(&connection).unwrap();
    assert_eq!(rows(&unchanged, "walletTypes")[0]["id"], "wt-new");
    assert_eq!(rows(&unchanged, "wallets")[0]["id"], "wal-new");
    assert_eq!(rows(&unchanged, "localConfig")[0]["key"], "fresh");
}

#[test]
fn migration_v2_to_v3_preserves_app_settings_and_adds_workspace_layouts() {
    let mut connection = open_in_memory().expect("open memory");
    connection
        .execute_batch(include_str!("v1_initial.sql"))
        .unwrap();
    connection
        .execute_batch(include_str!("v2_sync_conflicts.sql"))
        .unwrap();
    connection
        .execute_batch("PRAGMA user_version = 2;")
        .unwrap();

    let stamp = "2026-03-01T00:00:00.000Z-000001-device-A";
    connection
        .execute(
            "INSERT INTO app_settings \
             (id, base_currency, is_multi_currency_enabled, enabled_currencies_json, features_json, asset_classes_json, hlc_timestamp, device_id, deleted_at) \
             VALUES ('app-settings', 'IDR', 0, '[\"IDR\",\"USD\"]', '{\"investments\":true}', '[]', ?1, 'device-A', NULL)",
            rusqlite::params![stamp],
        )
        .unwrap();

    run(&mut connection).expect("v3 migration");
    assert_eq!(schema_version(&connection).unwrap(), 3);
    // Idempotent second run
    run(&mut connection).expect("v3 migration idempotent");
    assert_eq!(schema_version(&connection).unwrap(), 3);

    let payload = load_snapshot(&connection).unwrap();
    assert_eq!(payload.schema_version, 3);
    let existing = &rows(&payload, "appSettings")[0];
    assert_eq!(existing["id"], "app-settings");
    assert_eq!(existing["base_currency"], "IDR");
    assert_eq!(existing["desktop_layout_json"], Value::Null);
    assert_eq!(existing["mobile_layout_json"], Value::Null);

    let desktop_json = r#"[{"id":"kpi_summary","visible":true,"span":"full","column":"main"}]"#;
    let mobile_json = r#"[{"id":"kpi_summary","visible":true,"span":"full"}]"#;
    let stamp2 = "2026-03-01T00:00:01.000Z-000002-device-A";
    commit_batch(
        &mut connection,
        &[upsert(
            "appSettings",
            "app-settings",
            json!({
                "id": "app-settings",
                "base_currency": "IDR",
                "is_multi_currency_enabled": 0,
                "enabled_currencies_json": "[\"IDR\",\"USD\"]",
                "features_json": "{\"investments\":true}",
                "asset_classes_json": "[]",
                "desktop_layout_json": desktop_json,
                "mobile_layout_json": mobile_json,
                "hlc_timestamp": stamp2,
                "device_id": "device-A",
                "deleted_at": null
            }),
        )],
    )
    .expect("write v3 layout columns");

    let updated = load_snapshot(&connection).unwrap();
    let row = &rows(&updated, "appSettings")[0];
    assert_eq!(row["desktop_layout_json"], desktop_json);
    assert_eq!(row["mobile_layout_json"], mobile_json);
}

#[test]
fn workspace_layouts_crdt_sync_across_two_devices_without_leaking_plugins() {
    let mut dev_a = migrated_memory();
    let mut dev_b = migrated_memory();
    dev_a
        .execute(
            "INSERT INTO sync_metadata (key, value) VALUES ('device_id', 'device-A')",
            [],
        )
        .unwrap();
    dev_b
        .execute(
            "INSERT INTO sync_metadata (key, value) VALUES ('device_id', 'device-B')",
            [],
        )
        .unwrap();

    let desktop_json =
        r#"[{"id":"kpi_summary","visible":true,"column":"main"},{"id":"plugin:acme.pulse:net_worth_pulse","visible":true,"column":"aside"}]"#;
    let mobile_json = r#"[{"id":"kpi_summary","visible":true},{"id":"health_score","visible":false}]"#;
    let stamp = "2026-04-01T10:00:00.000Z-000001-device-A";
    let app_row = json!({
        "id": "app-settings",
        "base_currency": "IDR",
        "is_multi_currency_enabled": 0,
        "enabled_currencies_json": "[\"IDR\",\"USD\"]",
        "features_json": "{\"strictZeroBudgeting\":true,\"investments\":true,\"debtPayoff\":true,\"healthCheckup\":true}",
        "asset_classes_json": "[]",
        "desktop_layout_json": desktop_json,
        "mobile_layout_json": mobile_json,
        "hlc_timestamp": stamp,
        "device_id": "device-A",
        "deleted_at": null
    });

    commit_batch(
        &mut dev_a,
        &[
            upsert("appSettings", "app-settings", app_row.clone()),
            upsert(
                "crdtOplog",
                "op-app-layout-1",
                json!({
                    "op_id": "op-app-layout-1",
                    "table_name": "app_settings",
                    "record_id": "app-settings",
                    "operation": "UPSERT",
                    "payload_json": serde_json::to_string(&app_row).unwrap(),
                    "hlc_timestamp": stamp,
                    "device_id": "device-A",
                    "is_synced": 0,
                    "created_at": "2026-04-01T10:00:00.000Z",
                    "base_hlc": null,
                    "batch_id": "batch-layout-1",
                    "supersedes_hlcs_json": null
                }),
            ),
            upsert(
                "localConfig",
                "plugins_registry",
                json!({
                    "key": "plugins_registry",
                    "value_json": "[{\"id\":\"acme.pulse\"}]",
                    "updated_at": "2026-04-01T10:00:00.000Z"
                }),
            ),
        ],
    )
    .expect("commit app_settings + device-local plugin registry on dev_a");

    let packet = crate::sync::engine::export_delta(&mut dev_a, true)
        .expect("export delta")
        .expect("delta packet present");
    assert_eq!(packet.ops.len(), 1);
    assert_eq!(packet.ops[0].table_name, "app_settings");

    let report = crate::sync::engine::apply_delta(&mut dev_b, &packet).expect("apply delta on dev_b");
    assert_eq!(report.applied_count, 1);

    let snap_b = load_snapshot(&dev_b).unwrap();
    let settings_b = &rows(&snap_b, "appSettings")[0];
    assert_eq!(settings_b["desktop_layout_json"], desktop_json);
    assert_eq!(settings_b["mobile_layout_json"], mobile_json);
    assert!(
        rows(&snap_b, "localConfig")
            .iter()
            .all(|r| r["key"] != "plugins_registry"),
        "device-local plugins_registry must never leak across CRDT sync"
    );
}
