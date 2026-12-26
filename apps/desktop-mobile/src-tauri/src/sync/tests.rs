use rusqlite::Connection;
use serde_json::{json, Map, Value};

use crate::db::commands::{self, load_snapshot};
use crate::db::connection::open_in_memory;
use crate::db::migrations::run;
use crate::db::schema_allowlist::find_table;

use super::engine;
use super::hlc;
use super::packet::{
    self, SyncConflictChoice, SyncDeltaOp, SyncDeltaPacket,
};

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
    let map = row(value);
    commands::upsert_row(connection, spec, &map).expect("upsert seed row");
}

fn insert_oplog(
    connection: &Connection,
    op_id: &str,
    table_name: &str,
    record_id: &str,
    operation: &str,
    payload: &Value,
    stamp: &str,
    device_id: &str,
    base_hlc: Option<&str>,
    batch_id: Option<&str>,
    supersedes: Option<&str>,
) {
    put_row(
        connection,
        "crdtOplog",
        json!({
            "op_id": op_id,
            "table_name": table_name,
            "record_id": record_id,
            "operation": operation,
            "payload_json": payload.to_string(),
            "hlc_timestamp": stamp,
            "device_id": device_id,
            "is_synced": 0,
            "created_at": "2026-02-01T00:00:00.000Z",
            "base_hlc": base_hlc,
            "batch_id": batch_id,
            "supersedes_hlcs_json": supersedes
        }),
    );
}

fn sync_oplog(snapshot: &commands::SnapshotPayload) -> Vec<Value> {
    snapshot.tables["crdtOplog"].as_array().cloned().unwrap_or_default()
}

fn table_rows(snapshot: &commands::SnapshotPayload, table: &str) -> Vec<Value> {
    snapshot.tables[table].as_array().cloned().unwrap_or_default()
}

fn group_row(id: &str, name: &str, stamp: &str, device_id: &str, deleted_at: Option<&str>) -> Value {
    json!({
        "id": id,
        "name": name,
        "kind": "LIVING",
        "hlc_timestamp": stamp,
        "device_id": device_id,
        "deleted_at": deleted_at
    })
}

fn transaction_row(id: &str, amount: i64, stamp: &str, device_id: &str) -> Value {
    json!({
        "id": id,
        "transaction_type_id": null,
        "transaction_date": "2026-02-01",
        "date": "2026-02-01",
        "payee": "Bundle Payee",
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

#[allow(clippy::too_many_arguments)]
fn make_op(
    table_name: &str,
    record_id: &str,
    operation: &str,
    payload: &Value,
    stamp: &str,
    device_id: &str,
    base_hlc: Option<&str>,
) -> SyncDeltaOp {
    SyncDeltaOp {
        op_id: format!("remote-{}-{}", table_name, record_id),
        table_name: table_name.to_string(),
        record_id: record_id.to_string(),
        operation: operation.to_string(),
        payload_json: payload.to_string(),
        hlc_timestamp: stamp.to_string(),
        device_id: device_id.to_string(),
        created_at: "2026-02-01T00:00:01.000Z".to_string(),
        base_hlc: base_hlc.map(str::to_string),
        batch_id: Some("remote-batch".to_string()),
        supersedes_hlcs_json: None,
    }
}

fn make_packet(source_device: &str, ops: Vec<SyncDeltaOp>) -> SyncDeltaPacket {
    packet::packet_bounds(
        &ops,
        "2026-02-01T00:00:02.000Z".to_string(),
        source_device.to_string(),
    )
}

fn assert_hlc_strictly_greater(candidate: &str, previous: &str) {
    assert_eq!(
        hlc::compare(candidate, previous),
        std::cmp::Ordering::Greater,
        "expected {candidate} > {previous}"
    );
}

#[test]
fn hlc_supports_six_digit_counters_and_receive_is_strictly_monotonic() {
    let formatted = hlc::format(
        hlc::parse("2026-02-01T00:00:00.000Z-000001-device-A").unwrap().ms,
        42,
        "device-A",
    );
    assert_eq!(formatted, "2026-02-01T00:00:00.000Z-000042-device-A");
    let parsed = hlc::parse(&formatted).unwrap();
    assert_eq!(parsed.counter, 42);
    assert_eq!(parsed.device_id, "device-A");

    let legacy = hlc::parse("2026-02-01T00:00:00.000Z-0001-device-B").unwrap();
    assert_eq!(legacy.counter, 1);
    assert!(hlc::equal(
        &formatted,
        "2026-02-01T00:00:00.000Z-000042-device-A"
    ));

    let received = hlc::receive(
        Some(&formatted),
        "2026-02-01T00:00:00.000Z-000042-device-B",
        0,
        "device-A",
    );
    assert_eq!(received, "2026-02-01T00:00:00.000Z-000043-device-A");
    assert_hlc_strictly_greater(&received, &formatted);
    assert_hlc_strictly_greater(
        &received,
        "2026-02-01T00:00:00.000Z-000042-device-B",
    );

    let future_remote = hlc::receive(
        Some(&received),
        "2026-02-02T00:00:00.000Z-000007-device-B",
        0,
        "device-A",
    );
    assert_hlc_strictly_greater(&future_remote, "2026-02-02T00:00:00.000Z-000007-device-B");
    assert_eq!(future_remote, "2026-02-02T00:00:00.000Z-000008-device-A");
}

#[test]
fn two_device_disjoint_offline_edits_auto_merge_and_replay_is_idempotent() {
    let device_a = migrated("device-A");
    let device_b = migrated("device-B");
    let stamp_a = "2026-02-01T00:00:00.000Z-000001-device-A";
    let stamp_b = "2026-02-01T00:00:00.000Z-000001-device-B";
    let local_group = group_row("grp-a", "Device A Group", stamp_a, "device-A", None);
    let remote_group = group_row("grp-b", "Device B Group", stamp_b, "device-B", None);
    put_row(&device_a, "categoryGroups", local_group.clone());
    put_row(&device_b, "categoryGroups", remote_group.clone());
    insert_oplog(
        &device_b,
        "op-b-1",
        "categoryGroups",
        "grp-b",
        "UPSERT",
        &remote_group,
        stamp_b,
        "device-B",
        None,
        Some("batch-b"),
        None,
    );

    let exported = engine::export_delta(&device_b, true)
        .expect("export")
        .expect("packet exists");
    assert_eq!(exported.source_device_id, "device-B");
    assert_eq!(exported.ops.len(), 1);
    assert_eq!(exported.from_hlc.as_deref(), Some(stamp_b));
    assert_eq!(exported.to_hlc.as_deref(), Some(stamp_b));
    assert!(engine::export_delta(&device_b, true).unwrap().is_none());

    let report = engine::apply_delta(&device_a, &exported).expect("apply");
    assert_eq!(report.conflicts_opened, 0);
    assert_eq!(report.open_conflict_count, 0);
    assert_eq!(report.applied_count, 1);
    assert_eq!(report.auto_merged_count, 1);
    let snapshot = load_snapshot(&device_a).unwrap();
    let groups = table_rows(&snapshot, "categoryGroups");
    assert_eq!(groups.len(), 2);
    assert!(groups.iter().any(|row| row["id"] == "grp-a"));
    assert!(groups.iter().any(|row| row["id"] == "grp-b"));
    // Applied remote ops are never inserted into crdt_oplog.
    assert!(sync_oplog(&snapshot).is_empty());

    let replay = engine::apply_delta(&device_a, &exported).expect("replay");
    assert_eq!(replay.applied_count, 0);
    assert_eq!(replay.conflicts_opened, 0);
    assert_eq!(replay.open_conflict_count, 0);
    assert!(replay.skipped_count >= 1);
    assert_eq!(table_rows(&load_snapshot(&device_a).unwrap(), "categoryGroups").len(), 2);

    let self_echo = make_packet(
        "device-A",
        vec![make_op(
            "categoryGroups",
            "grp-a",
            "UPSERT",
            &local_group,
            "2026-02-01T00:00:05.000Z-000001-device-A",
            "device-A",
            None,
        )],
    );
    let echo_report = engine::apply_delta(&device_a, &self_echo).expect("self echo");
    assert_eq!(echo_report.applied_count, 0);
    assert_eq!(echo_report.skipped_count, 1);
    assert_eq!(echo_report.conflicts_opened, 0);

    let already_synced = make_packet(
        "device-B",
        vec![make_op(
            "categoryGroups",
            "grp-a",
            "UPSERT",
            &group_row(
                "grp-a",
                "Other",
                "2026-02-01T00:00:06.000Z-000001-device-B",
                "device-B",
                None,
            ),
            "2026-02-01T00:00:06.000Z-000001-device-B",
            "device-B",
            None,
        )],
    );
    insert_oplog(
        &device_a,
        "remote-categoryGroups-grp-a",
        "categoryGroups",
        "grp-a",
        "UPSERT",
        &group_row(
            "grp-a",
            "Other",
            "2026-02-01T00:00:06.000Z-000001-device-B",
            "device-B",
            None,
        ),
        "2026-02-01T00:00:06.000Z-000001-device-B",
        "device-B",
        None,
        None,
        None,
    );
    let known_op_report = engine::apply_delta(&device_a, &already_synced).expect("known op");
    assert_eq!(known_op_report.applied_count, 0);
    assert_eq!(known_op_report.skipped_count, 1);
}

#[test]
fn sequential_edits_auto_merge_via_base_hlc() {
    let device_a = migrated("device-A");
    let device_b = migrated("device-B");
    let stamp_1 = "2026-02-01T00:00:00.000Z-000001-device-A";
    let stamp_2 = "2026-02-01T00:00:05.000Z-000002-device-B";
    let first = group_row("grp-seq", "First", stamp_1, "device-A", None);
    put_row(&device_a, "categoryGroups", first.clone());
    let packet_1 = make_packet(
        "device-A",
        vec![make_op(
            "categoryGroups",
            "grp-seq",
            "UPSERT",
            &first,
            stamp_1,
            "device-A",
            None,
        )],
    );
    let report_b = engine::apply_delta(&device_b, &packet_1).expect("apply first");
    assert_eq!(report_b.applied_count, 1);
    assert_eq!(report_b.conflicts_opened, 0);

    let second = group_row("grp-seq", "Second", stamp_2, "device-B", None);
    put_row(&device_b, "categoryGroups", second.clone());
    insert_oplog(
        &device_b,
        "op-b-seq",
        "categoryGroups",
        "grp-seq",
        "UPSERT",
        &second,
        stamp_2,
        "device-B",
        Some(stamp_1),
        Some("batch-seq"),
        None,
    );
    let packet_2 = engine::export_delta(&device_b, true)
        .unwrap()
        .expect("second packet");
    let report_a = engine::apply_delta(&device_a, &packet_2).expect("apply second");
    assert_eq!(report_a.applied_count, 1);
    assert_eq!(report_a.auto_merged_count, 1);
    assert_eq!(report_a.conflicts_opened, 0);
    let snapshot = load_snapshot(&device_a).unwrap();
    let row = &table_rows(&snapshot, "categoryGroups")[0];
    assert_eq!(row["name"], "Second");
    assert_eq!(row["hlc_timestamp"], stamp_2);
    assert_eq!(row["device_id"], "device-B");
}

fn setup_bundle_conflict() -> (Connection, Connection, String) {
    let device_a = migrated("device-A");
    let device_b = migrated("device-B");
    let stamp_a = "2026-02-01T00:00:00.000Z-000001-device-A";
    let stamp_b = "2026-02-02T00:00:00.000Z-000001-device-B";
    let local_tx = transaction_row("tx-bundle", 10_000, stamp_a, "device-A");
    let local_je_1 = journal_row("je-1", "tx-bundle", 10_000, -10_000, stamp_a, "device-A");
    let local_je_2 = journal_row("je-2", "tx-bundle", 10_000, 10_000, stamp_a, "device-A");
    put_row(&device_a, "transactions", local_tx);
    put_row(&device_a, "journal_entries", local_je_1);
    put_row(&device_a, "journal_entries", local_je_2);

    let remote_tx = transaction_row("tx-bundle", 20_000, stamp_b, "device-B");
    let remote_je_1 = journal_row("je-1", "tx-bundle", 20_000, -20_000, stamp_b, "device-B");
    let remote_je_2 = journal_row("je-2", "tx-bundle", 20_000, 20_000, stamp_b, "device-B");
    put_row(&device_b, "transactions", remote_tx.clone());
    put_row(&device_b, "journal_entries", remote_je_1.clone());
    put_row(&device_b, "journal_entries", remote_je_2.clone());

    let base = Some("2026-01-01T00:00:00.000Z-000001-device-Z");
    let packet = make_packet(
        "device-B",
        vec![
            make_op(
                "transactions",
                "tx-bundle",
                "UPSERT",
                &remote_tx,
                stamp_b,
                "device-B",
                base,
            ),
            make_op(
                "journalEntries",
                "je-1",
                "UPSERT",
                &remote_je_1,
                stamp_b,
                "device-B",
                base,
            ),
            make_op(
                "journalEntries",
                "je-2",
                "UPSERT",
                &remote_je_2,
                stamp_b,
                "device-B",
                base,
            ),
        ],
    );
    let report = engine::apply_delta(&device_a, &packet).expect("apply conflicting bundle");
    assert_eq!(report.applied_count, 0);
    assert_eq!(report.auto_merged_count, 0);
    assert_eq!(report.conflicts_opened, 1);
    assert_eq!(report.open_conflict_count, 1);

    let conflicts = engine::list_conflicts(&device_a, Some("OPEN")).unwrap();
    assert_eq!(conflicts.len(), 1);
    let conflict = &conflicts[0];
    assert_eq!(conflict.entity_type, "TRANSACTION_BUNDLE");
    assert_eq!(conflict.table_name, "transactions");
    assert_eq!(conflict.record_id, "tx-bundle");
    assert_eq!(conflict.local_hlc, stamp_a);
    assert_eq!(conflict.remote_hlc, stamp_b);
    assert_eq!(conflict.remote_device_id, "device-B");
    let local_payload: Value = serde_json::from_str(&conflict.local_payload_json).unwrap();
    let remote_payload: Value = serde_json::from_str(&conflict.remote_payload_json).unwrap();
    assert_eq!(local_payload["transaction"]["amount"], 10_000);
    assert_eq!(local_payload["journalEntries"].as_array().unwrap().len(), 2);
    assert_eq!(remote_payload["transaction"]["amount"], 20_000);
    assert_eq!(remote_payload["journalEntries"].as_array().unwrap().len(), 2);

    let snapshot = load_snapshot(&device_a).unwrap();
    assert_eq!(table_rows(&snapshot, "transactions")[0]["amount"], 10_000);
    let local_entries = table_rows(&snapshot, "journalEntries");
    assert_eq!(local_entries.len(), 2);
    assert!(local_entries.iter().all(|entry| entry["hlc_timestamp"] == stamp_a));
    (device_a, device_b, conflict.id.clone())
}

#[test]
fn transaction_bundle_conflict_opens_one_conflict_and_preserves_local_bundle() {
    let (_device_a, _device_b, conflict_id) = setup_bundle_conflict();
    assert!(conflict_id.starts_with("conflict-"));
}

#[test]
fn both_resolution_choices_converge_with_zero_ping_pong() {
    let stamp_a = "2026-02-01T00:00:00.000Z-000001-device-A";
    let stamp_b = "2026-02-02T00:00:00.000Z-000001-device-B";

    for (choice, expected_status, expected_amount, expected_remote_status) in [
        (SyncConflictChoice::KeepLocal, "RESOLVED_LOCAL", 10_000, "RESOLVED_LOCAL"),
        (SyncConflictChoice::KeepRemote, "RESOLVED_REMOTE", 20_000, "RESOLVED_REMOTE"),
    ] {
        let (device_a, device_b, conflict_id) = setup_bundle_conflict();
        let original_conflict = engine::list_conflicts(&device_a, Some("OPEN")).unwrap()[0].clone();
        let before = load_snapshot(&device_a).unwrap();
        let before_ops = sync_oplog(&before);

        let resolved = engine::resolve_conflict(&device_a, &conflict_id, choice)
            .expect("resolve conflict");
        assert_eq!(resolved.id, conflict_id);
        assert_eq!(resolved.status, expected_status);
        assert!(resolved.resolved_at.is_some());
        assert_eq!(
            engine::list_conflicts(&device_a, Some("OPEN"))
                .unwrap()
                .len(),
            0
        );
        let resolved_list = engine::list_conflicts(&device_a, Some(expected_status)).unwrap();
        assert_eq!(resolved_list.len(), 1);

        let snapshot = load_snapshot(&device_a).unwrap();
        let tx = &table_rows(&snapshot, "transactions")[0];
        assert_eq!(tx["amount"], expected_amount);
        let fresh_hlc = tx["hlc_timestamp"].as_str().unwrap().to_string();
        assert_eq!(tx["device_id"], "device-A");
        assert_hlc_strictly_greater(&fresh_hlc, stamp_a);
        assert_hlc_strictly_greater(&fresh_hlc, stamp_b);
        assert_hlc_strictly_greater(&fresh_hlc, &original_conflict.local_hlc);
        assert_hlc_strictly_greater(&fresh_hlc, &original_conflict.remote_hlc);
        for entry in table_rows(&snapshot, "journalEntries") {
            assert_eq!(entry["hlc_timestamp"], fresh_hlc);
            assert_eq!(entry["device_id"], "device-A");
        }

        let fresh_ops: Vec<Value> = sync_oplog(&snapshot)
            .into_iter()
            .filter(|op| op["supersedes_hlcs_json"].is_string())
            .collect();
        assert_eq!(fresh_ops.len(), 3);
        assert_eq!(fresh_ops.len(), before_ops.len() + 3);
        let batch_ids: std::collections::BTreeSet<String> = fresh_ops
            .iter()
            .map(|op| op["batch_id"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(batch_ids.len(), 1);
        let op_ids: std::collections::BTreeSet<String> = fresh_ops
            .iter()
            .map(|op| op["op_id"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(op_ids.len(), 3);
        for op in &fresh_ops {
            assert_eq!(op["is_synced"], 0);
            assert_eq!(op["hlc_timestamp"], fresh_hlc);
            assert_eq!(op["device_id"], "device-A");
            let supersedes: Vec<String> =
                serde_json::from_str(op["supersedes_hlcs_json"].as_str().unwrap()).unwrap();
            assert_eq!(
                supersedes,
                vec![
                    original_conflict.local_hlc.clone(),
                    original_conflict.remote_hlc.clone()
                ]
            );
            let payload: Value = serde_json::from_str(op["payload_json"].as_str().unwrap()).unwrap();
            assert_eq!(payload["hlc_timestamp"], fresh_hlc);
            assert_eq!(payload["device_id"], "device-A");
        }

        let exported = engine::export_delta(&device_a, true)
            .unwrap()
            .expect("resolution delta");
        assert_eq!(exported.ops.len(), 3);
        assert!(engine::export_delta(&device_a, true).unwrap().is_none());

        // Resolution echo to the resolving device must be ignored.
        let self_report = engine::apply_delta(&device_a, &exported).unwrap();
        assert_eq!(self_report.applied_count, 0);
        assert_eq!(self_report.conflicts_opened, 0);
        assert_eq!(self_report.open_conflict_count, 0);
        assert!(self_report.skipped_count >= 3);

        // The peer converges without opening any new conflict.
        let peer_report = engine::apply_delta(&device_b, &exported).expect("apply resolution on peer");
        assert_eq!(peer_report.conflicts_opened, 0);
        assert_eq!(peer_report.open_conflict_count, 0);
        assert_eq!(peer_report.applied_count, 3);
        let peer_snapshot = load_snapshot(&device_b).unwrap();
        assert_eq!(
            table_rows(&peer_snapshot, "transactions")[0]["amount"],
            expected_amount
        );
        assert_eq!(
            table_rows(&peer_snapshot, "transactions")[0]["hlc_timestamp"],
            fresh_hlc
        );
        assert!(sync_oplog(&peer_snapshot).is_empty());

        let replay_peer = engine::apply_delta(&device_b, &exported).expect("peer replay");
        assert_eq!(replay_peer.applied_count, 0);
        assert_eq!(replay_peer.conflicts_opened, 0);

        // Replaying the original conflicting packet must not reopen the conflict.
        let stamp = "2026-02-02T00:00:00.000Z-000001-device-B";
        let remote_tx = transaction_row("tx-bundle", 20_000, stamp, "device-B");
        let remote_je_1 = journal_row("je-1", "tx-bundle", 20_000, -20_000, stamp, "device-B");
        let remote_je_2 = journal_row("je-2", "tx-bundle", 20_000, 20_000, stamp, "device-B");
        let base = Some("2026-01-01T00:00:00.000Z-000001-device-Z");
        let original_packet = make_packet(
            "device-B",
            vec![
                make_op(
                    "transactions",
                    "tx-bundle",
                    "UPSERT",
                    &remote_tx,
                    stamp,
                    "device-B",
                    base,
                ),
                make_op(
                    "journalEntries",
                    "je-1",
                    "UPSERT",
                    &remote_je_1,
                    stamp,
                    "device-B",
                    base,
                ),
                make_op(
                    "journalEntries",
                    "je-2",
                    "UPSERT",
                    &remote_je_2,
                    stamp,
                    "device-B",
                    base,
                ),
            ],
        );
        let replay = engine::apply_delta(&device_a, &original_packet).unwrap();
        assert_eq!(replay.conflicts_opened, 0);
        assert_eq!(replay.open_conflict_count, 0);
        assert_eq!(
            load_snapshot(&device_a).unwrap().tables["transactions"][0]["amount"],
            expected_amount
        );
        let conflicts = engine::list_conflicts(&device_a, None).unwrap();
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].status, expected_remote_status);
    }
}

#[test]
fn edit_versus_soft_delete_opens_record_conflict_and_resolution_applies_tombstone() {
    let device_a = migrated("device-A");
    let stamp_a = "2026-02-01T00:00:00.000Z-000001-device-A";
    let stamp_b = "2026-02-02T00:00:00.000Z-000001-device-B";
    let local = group_row("grp-del", "Locally Edited", stamp_a, "device-A", None);
    put_row(&device_a, "categoryGroups", local.clone());
    let remote_tombstone = group_row("grp-del", "Locally Edited", stamp_b, "device-B", Some(stamp_b));
    let packet = make_packet(
        "device-B",
        vec![make_op(
            "categoryGroups",
            "grp-del",
            "DELETE",
            &remote_tombstone,
            stamp_b,
            "device-B",
            Some("2026-01-01T00:00:00.000Z-000001-device-Z"),
        )],
    );
    let report = engine::apply_delta(&device_a, &packet).unwrap();
    assert_eq!(report.conflicts_opened, 1);
    assert_eq!(report.open_conflict_count, 1);
    let conflict = engine::list_conflicts(&device_a, Some("OPEN"))
        .unwrap()
        .remove(0);
    assert_eq!(conflict.entity_type, "RECORD");
    assert_eq!(conflict.table_name, "category_groups");
    assert_eq!(conflict.record_id, "grp-del");

    let snapshot = load_snapshot(&device_a).unwrap();
    let local_row = &table_rows(&snapshot, "categoryGroups")[0];
    assert_eq!(local_row["name"], "Locally Edited");
    assert!(local_row["deleted_at"].is_null());

    let resolved = engine::resolve_conflict(&device_a, &conflict.id, SyncConflictChoice::KeepRemote)
        .unwrap();
    assert_eq!(resolved.status, "RESOLVED_REMOTE");
    let snapshot = load_snapshot(&device_a).unwrap();
    let row = &table_rows(&snapshot, "categoryGroups")[0];
    assert_eq!(row["deleted_at"], stamp_b);
    let fresh_hlc = row["hlc_timestamp"].as_str().unwrap();
    assert_hlc_strictly_greater(fresh_hlc, stamp_a);
    assert_hlc_strictly_greater(fresh_hlc, stamp_b);
    let fresh_ops: Vec<Value> = sync_oplog(&snapshot)
        .into_iter()
        .filter(|op| op["supersedes_hlcs_json"].is_string())
        .collect();
    assert_eq!(fresh_ops.len(), 1);
    assert_eq!(fresh_ops[0]["operation"], "DELETE");
}

#[test]
fn device_local_tables_never_export_or_apply_and_never_emit_oplog() {
    let device_a = migrated("device-A");
    put_row(
        &device_a,
        "localConfig",
        json!({
            "key": "rpc_secret",
            "value_json": "{\"token\":\"secret-local-only\"}",
            "updated_at": "2026-02-01T00:00:00.000Z"
        }),
    );
    put_row(
        &device_a,
        "marketPrices",
        json!({
            "key": "BTC/IDR",
            "symbol": "BTC",
            "price": 1_000_000,
            "currency_code": "IDR",
            "manual_override_price": null,
            "updated_at": "2026-02-01T00:00:00.000Z",
            "is_stale": 0
        }),
    );
    put_row(
        &device_a,
        "syncConflicts",
        json!({
            "id": "conflict-secret",
            "entity_type": "RECORD",
            "table_name": "categories",
            "record_id": "cat-1",
            "local_hlc": "2026-02-01T00:00:00.000Z-000001-device-A",
            "remote_hlc": "2026-02-01T00:00:01.000Z-000001-device-B",
            "remote_device_id": "device-B",
            "local_payload_json": "{\"secret\":\"local\"}",
            "remote_payload_json": "{\"secret\":\"remote\"}",
            "status": "OPEN",
            "created_at": "2026-02-01T00:00:02.000Z",
            "resolved_at": null
        }),
    );

    // Even a malformed oplog row targeting a device-local table must not export.
    let stamp_leak = "2026-02-01T00:00:00.000Z-000001-device-A";
    insert_oplog(
        &device_a,
        "op-leak",
        "localConfig",
        "rpc_secret",
        "UPSERT",
        &json!({"key": "rpc_secret", "value_json": "{\"token\":\"secret-local-only\"}"}),
        stamp_leak,
        "device-A",
        None,
        None,
        None,
    );
    assert!(engine::export_delta(&device_a, true).unwrap().is_none());

    let group = group_row("grp-export", "Exported", stamp_leak, "device-A", None);
    insert_oplog(
        &device_a,
        "op-valid",
        "categoryGroups",
        "grp-export",
        "UPSERT",
        &group,
        stamp_leak,
        "device-A",
        None,
        Some("batch-export"),
        None,
    );
    let exported = engine::export_delta(&device_a, true)
        .unwrap()
        .expect("valid op exported");
    assert_eq!(exported.ops.len(), 1);
    assert_eq!(exported.ops[0].table_name, "categoryGroups");
    let packet_json = serde_json::to_string(&exported).unwrap();
    assert!(!packet_json.contains("secret-local-only"));
    assert!(!packet_json.contains("rpc_secret"));
    assert!(!packet_json.contains("conflict-secret"));
    assert!(!packet_json.contains("BTC/IDR"));

    let op_rows = sync_oplog(&load_snapshot(&device_a).unwrap());
    let valid_op = op_rows
        .iter()
        .find(|row| row["op_id"] == "op-valid")
        .unwrap();
    assert_eq!(valid_op["is_synced"], 1);
    let leak_op = op_rows
        .iter()
        .find(|row| row["op_id"] == "op-leak")
        .unwrap();
    // Device-local rows are filtered, never marked as exported.
    assert_eq!(leak_op["is_synced"], 0);

    let before = load_snapshot(&device_a).unwrap();
    let before_oplog = sync_oplog(&before).len();
    let secret_payload = json!({
        "key": "rpc_secret",
        "value_json": "{\"token\":\"stolen\"}",
        "updated_at": "2026-02-03T00:00:00.000Z"
    });
    let stamp_b = "2026-02-03T00:00:00.000Z-000001-device-B";
    let hostile = make_packet(
        "device-B",
        vec![
            make_op(
                "localConfig",
                "rpc_secret",
                "UPSERT",
                &secret_payload,
                stamp_b,
                "device-B",
                None,
            ),
            make_op(
                "syncMetadata",
                "device_id",
                "UPSERT",
                &json!({"key": "device_id", "value": "device-evil"}),
                stamp_b,
                "device-B",
                None,
            ),
            make_op(
                "marketPrices",
                "BTC/IDR",
                "UPSERT",
                &json!({"key": "BTC/IDR", "symbol": "BTC", "price": 1}),
                stamp_b,
                "device-B",
                None,
            ),
            make_op(
                "syncConflicts",
                "conflict-evil",
                "UPSERT",
                &json!({"id": "conflict-evil", "status": "OPEN"}),
                stamp_b,
                "device-B",
                None,
            ),
            make_op(
                "crdtOplog",
                "op-evil",
                "UPSERT",
                &json!({"op_id": "op-evil", "table_name": "categories"}),
                stamp_b,
                "device-B",
                None,
            ),
        ],
    );
    let hostile_report = engine::apply_delta(&device_a, &hostile).unwrap();
    assert_eq!(hostile_report.applied_count, 0);
    assert_eq!(hostile_report.conflicts_opened, 0);
    assert!(hostile_report.skipped_count >= 5);

    let after = load_snapshot(&device_a).unwrap();
    assert_eq!(sync_oplog(&after).len(), before_oplog);
    let local = table_rows(&after, "localConfig");
    assert_eq!(local.len(), 1);
    assert_eq!(local[0]["value_json"], "{\"token\":\"secret-local-only\"}");
    assert_eq!(
        table_rows(&after, "syncMetadata")
            .iter()
            .find(|row| row["key"] == "device_id")
            .unwrap()["value"],
        "device-A"
    );
    assert_eq!(table_rows(&after, "syncConflicts").len(), 1);
    assert_eq!(table_rows(&after, "syncConflicts")[0]["id"], "conflict-secret");
    assert_eq!(table_rows(&after, "marketPrices").len(), 1);
    assert_eq!(table_rows(&after, "marketPrices")[0]["price"], 1_000_000);
}

#[test]
fn mark_delta_synced_counts_updates_and_is_idempotent() {
    let device_a = migrated("device-A");
    let stamp = "2026-02-01T00:00:00.000Z-000001-device-A";
    let group = group_row("grp-mark", "Marked", stamp, "device-A", None);
    insert_oplog(
        &device_a,
        "op-mark-1",
        "categoryGroups",
        "grp-mark",
        "UPSERT",
        &group,
        stamp,
        "device-A",
        None,
        None,
        None,
    );
    assert_eq!(
        engine::mark_delta_synced(&device_a, vec!["op-mark-1", "missing-op"]).unwrap(),
        1
    );
    assert_eq!(
        engine::mark_delta_synced(&device_a, ["op-mark-1"]).unwrap(),
        0
    );
    assert!(engine::export_delta(&device_a, false).unwrap().is_none());
}
