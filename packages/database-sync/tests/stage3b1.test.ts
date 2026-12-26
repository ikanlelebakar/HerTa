import { describe, expect, it } from "vitest";
import {
  buildCleanSnapshot,
  buildSeedSnapshot,
  type CrdtOplogEntry,
  type FinanceSnapshot,
  type SyncConflict,
} from "@herta/core-engine";
import {
  createInMemoryDatabase,
  createSqliteDatabase,
  DEVICE_LOCAL_TABLES,
  fromDbRow,
  SCHEMA_MAP,
  toDbRow,
  type TableName,
  type SyncDeltaPacket,
} from "../src/index";

const fixedNow = () => new Date("2026-02-01T00:00:00.000Z");
const stamp = "2026-02-01T00:00:00.000Z-000000-device-A";

describe("Stage 3B-1 schema and device-local boundary", () => {
  it("maps 23 snapshot tables and marks exactly 5 device-local", () => {
    const snapshotKeys = Object.keys(buildCleanSnapshot()).sort();
    expect(snapshotKeys).toHaveLength(23);
    expect(Object.keys(SCHEMA_MAP).sort()).toEqual(snapshotKeys);
    expect([...DEVICE_LOCAL_TABLES].sort()).toEqual([
      "crdtOplog",
      "localConfig",
      "marketPrices",
      "syncConflicts",
      "syncMetadata",
    ]);
    expect(snapshotKeys.filter((table) => !DEVICE_LOCAL_TABLES.includes(table as TableName))).toHaveLength(18);
  });

  it("round-trips crdtOplog ancestry columns and syncConflicts rows", () => {
    const oplog: CrdtOplogEntry = {
      opId: "op-ancestry",
      tableName: "categories",
      recordId: "cat-1",
      operation: "UPSERT",
      payloadJson: "{}",
      hlcTimestamp: stamp,
      deviceId: "device-A",
      isSynced: false,
      createdAt: "2026-02-01T00:00:00.000Z",
      baseHlc: "2026-01-31T23:59:59.000Z-000000-device-A",
      batchId: "00000000-0000-4000-8000-000000000001",
      supersedesHlcsJson: JSON.stringify(["local", "remote"]),
    };
    const restoredOplog = fromDbRow<CrdtOplogEntry>("crdtOplog", toDbRow("crdtOplog", oplog));
    expect(restoredOplog).toEqual(oplog);

    const conflict: SyncConflict = {
      id: "conflict-1",
      entityType: "RECORD",
      tableName: "categories",
      recordId: "cat-1",
      localHlc: stamp,
      remoteHlc: "2026-02-01T00:00:01.000Z-000000-device-B",
      remoteDeviceId: "device-B",
      localPayloadJson: "{\"id\":\"cat-1\",\"name\":\"Local\"}",
      remotePayloadJson: "{\"id\":\"cat-1\",\"name\":\"Remote\"}",
      status: "OPEN",
      createdAt: "2026-02-01T00:00:02.000Z",
      resolvedAt: null,
    };
    const restoredConflict = fromDbRow<SyncConflict>("syncConflicts", toDbRow("syncConflicts", conflict));
    expect(restoredConflict).toEqual(conflict);
  });
});

describe("Stage 3B-1 TS oplog ancestry and batching", () => {
  it("captures baseHlc on updates, soft-deletes and deleteTransactions", async () => {
    const db = createInMemoryDatabase({ seed: buildSeedSnapshot(), deviceId: "device-A", now: fixedNow });
    const staleHlc = "2026-01-01T00:00:00.000Z-000000-device-A";
    await db.categoryGroups.upsert({
      id: "grp-ancestry",
      name: "Ancestry",
      kind: "LIVING",
      hlcTimestamp: staleHlc,
      deviceId: "device-A",
      deletedAt: null,
    });
    const oldHlc = db.snapshot().categoryGroups.find((group) => group.id === "grp-ancestry")!.hlcTimestamp;
    expect(oldHlc > staleHlc).toBe(true);
    let ops = db.snapshot().crdtOplog.filter((op) => op.recordId === "grp-ancestry");
    expect(ops).toHaveLength(1);
    expect(ops[0].baseHlc).toBeNull();
    expect(ops[0].hlcTimestamp).toBe(oldHlc);
    expect(ops[0].batchId).toMatch(/^[0-9a-f-]{36}$/i);

    const updateHlc = "2026-01-02T00:00:01.000Z-000001-device-A";
    await db.categoryGroups.upsert({
      id: "grp-ancestry",
      name: "Ancestry Updated",
      kind: "LIVING",
      hlcTimestamp: updateHlc,
      deviceId: "device-A",
      deletedAt: null,
    });
    const storedUpdateHlc = db.snapshot().categoryGroups.find((group) => group.id === "grp-ancestry")!.hlcTimestamp;
    ops = db.snapshot().crdtOplog.filter((op) => op.recordId === "grp-ancestry");
    expect(ops).toHaveLength(2);
    expect(ops[1].baseHlc).toBe(oldHlc);
    expect(ops[1].hlcTimestamp).toBe(storedUpdateHlc);
    expect(storedUpdateHlc > updateHlc).toBe(true);

    await db.categoryGroups.remove("grp-ancestry");
    ops = db.snapshot().crdtOplog.filter((op) => op.recordId === "grp-ancestry");
    expect(ops).toHaveLength(3);
    expect(ops[2].operation).toBe("DELETE");
    expect(ops[2].baseHlc).toBe(storedUpdateHlc);

    const seeded = buildSeedSnapshot();
    const tx = seeded.transactions[0];
    await db.postTransaction({
      id: "tx-delete-ancestry",
      date: "2026-02-01",
      type: "EXPENSE",
      amount: 12_500,
      currency: "IDR",
      fxRate: 1,
      walletId: seeded.wallets[0].id,
      categoryId: "cat-groceries",
    });
    const beforeDelete = db.snapshot().transactions.find((t) => t.id === "tx-delete-ancestry")!;
    const beforeEntries = db.snapshot().journalEntries.filter((e) => e.transactionId === "tx-delete-ancestry");
    await db.deleteTransactions(["tx-delete-ancestry"]);
    const after = db.snapshot().crdtOplog;
    const txDelete = after.find((op) => op.tableName === "transactions" && op.recordId === "tx-delete-ancestry" && op.operation === "DELETE")!;
    expect(txDelete.baseHlc).toBe(beforeDelete.hlcTimestamp);
    for (const entry of beforeEntries) {
      const entryDelete = after.find((op) => op.tableName === "journalEntries" && op.recordId === entry.id && op.operation === "DELETE")!;
      expect(entryDelete.baseHlc).toBe(entry.hlcTimestamp);
    }
    expect(tx).toBeTruthy();
  });

  it("shares one batchId across every oplog entry emitted by withTransaction", async () => {
    const db = createInMemoryDatabase({ seed: buildSeedSnapshot(), deviceId: "device-A", now: fixedNow });
    const before = db.snapshot().crdtOplog.length;
    const posted = await db.postTransaction({
      id: "tx-batch",
      date: "2026-02-01",
      type: "EXPENSE",
      amount: 25_000,
      currency: "IDR",
      fxRate: 1,
      walletId: "wal-bca",
      categoryId: "cat-groceries",
    });
    const ops = db.snapshot().crdtOplog.slice(before);
    expect(ops.length).toBeGreaterThanOrEqual(1 + posted.journalEntries.length);
    const batchIds = new Set(ops.map((op) => op.batchId));
    expect(batchIds.size).toBe(1);
    expect([...batchIds][0]).toBeTruthy();

    const outerBefore = db.snapshot().crdtOplog.length;
    await db.withTransaction(async (tx) => {
      await tx.categoryGroups.upsert({
        id: "grp-outer-b",
        name: "Outer",
        kind: "LIVING",
        hlcTimestamp: tx.clock.next(),
        deviceId: tx.deviceId,
        deletedAt: null,
      });
      await tx.withTransaction(async (inner) => {
        await inner.categoryGroups.upsert({
          id: "grp-inner-b",
          name: "Inner",
          kind: "LIVING",
          hlcTimestamp: inner.clock.next(),
          deviceId: inner.deviceId,
          deletedAt: null,
        });
      });
    });
    const nestedOps = db.snapshot().crdtOplog.slice(outerBefore);
    expect(nestedOps).toHaveLength(2);
    expect(new Set(nestedOps.map((op) => op.batchId)).size).toBe(1);
    expect(nestedOps[0].batchId).not.toBe(ops[0].batchId);
  });

  it("keeps syncConflicts strictly device-local with zero oplog rows", async () => {
    const db = createInMemoryDatabase({ seed: buildCleanSnapshot(), deviceId: "device-A", now: fixedNow });
    const before = db.snapshot().crdtOplog.length;
    const conflict: SyncConflict = {
      id: "conflict-local",
      entityType: "RECORD",
      tableName: "categories",
      recordId: "cat-groceries",
      localHlc: stamp,
      remoteHlc: "2026-02-01T00:00:01.000Z-000000-device-B",
      remoteDeviceId: "device-B",
      localPayloadJson: "{}",
      remotePayloadJson: "{}",
      status: "OPEN",
      createdAt: "2026-02-01T00:00:02.000Z",
      resolvedAt: null,
    };
    await db.syncConflicts.upsert(conflict);
    expect((await db.syncConflicts.get("conflict-local"))?.status).toBe("OPEN");
    expect(db.snapshot().crdtOplog.length).toBe(before);
    await db.syncConflicts.remove("conflict-local");
    expect(db.snapshot().syncConflicts).toHaveLength(0);
    expect(db.snapshot().crdtOplog.length).toBe(before);
  });

  it("exposes typed SQLite sync methods and rehydrates the mirror after apply and resolve", async () => {
    const tables = new Map<TableName, Map<string, Record<string, unknown>>>(
      Object.keys(SCHEMA_MAP).map((table) => [table as TableName, new Map()]),
    );
    const seed = buildCleanSnapshot();
    const pkOf = (table: TableName) => Object.values(SCHEMA_MAP[table])[0];
    const applyMutations = (mutations: { table: TableName; operation: string; row: Record<string, unknown> | null }[]) => {
      for (const mutation of mutations) {
        if (!mutation.row) continue;
        const table = tables.get(mutation.table)!;
        const pk = pkOf(mutation.table);
        const row = { ...(table.get(String(mutation.row[pk])) ?? {}), ...mutation.row };
        table.set(String(row[pk]), row);
      }
    };
    const appliedPackets: SyncDeltaPacket[] = [];
    let conflict: SyncConflict | null = null;
    const transport = {
      loadSnapshot: async () => ({
        tables: Object.fromEntries([...tables].map(([table, rows]) => [table, [...rows.values()].map((row) => ({ ...row }))])),
        schemaVersion: 2,
      }),
      commitBatch: async (mutations: { table: TableName; operation: string; row: Record<string, unknown> | null }[]) => {
        applyMutations(mutations);
      },
      resetAll: async () => undefined,
      exportDelta: async () => null,
      markOpsSynced: async () => 0,
      applyDelta: async (packet: SyncDeltaPacket) => {
        appliedPackets.push(packet);
        for (const op of packet.ops) {
          const table = tables.get("journalEntries")!;
          table.set(op.recordId, {
            id: op.recordId,
            transaction_id: op.recordId,
            amount: 60_000,
            signed_amount: 60_000,
            hlc_timestamp: op.hlcTimestamp,
            device_id: op.deviceId,
            deleted_at: null,
          });
        }
        return { appliedCount: 1, skippedCount: 0, autoMergedCount: 1, conflictsOpened: 1, openConflictCount: 1, latestHlc: stamp };
      },
      listConflicts: async () => (conflict ? [conflict] : []),
      resolveConflict: async (_id: string, choice: "KEEP_LOCAL" | "KEEP_REMOTE") => {
        conflict = {
          ...conflict!,
          status: choice === "KEEP_REMOTE" ? "RESOLVED_REMOTE" : "RESOLVED_LOCAL",
          resolvedAt: "2026-02-01T00:00:03.000Z",
        };
        const table = tables.get("syncConflicts")!;
        table.set(conflict.id, {
          id: conflict.id,
          entity_type: conflict.entityType,
          table_name: conflict.tableName,
          record_id: conflict.recordId,
          local_hlc: conflict.localHlc,
          remote_hlc: conflict.remoteHlc,
          remote_device_id: conflict.remoteDeviceId,
          local_payload_json: conflict.localPayloadJson,
          remote_payload_json: conflict.remotePayloadJson,
          status: conflict.status,
          created_at: conflict.createdAt,
          resolved_at: conflict.resolvedAt,
        });
        return conflict;
      },
    };
    const db = await createSqliteDatabase(transport, { seed, deviceId: "device-A", now: fixedNow });
    const packet: SyncDeltaPacket = {
      formatVersion: 1,
      packetId: "pkt-1",
      sourceDeviceId: "device-B",
      createdAt: "2026-02-01T00:00:01.000Z",
      fromHlc: stamp,
      toHlc: stamp,
      ops: [{
        opId: "op-remote-je",
        tableName: "journalEntries",
        recordId: "je-remote",
        operation: "UPSERT",
        payloadJson: "{}",
        hlcTimestamp: stamp,
        deviceId: "device-B",
        createdAt: "2026-02-01T00:00:01.000Z",
      }],
    };
    const report = await db.applyDelta(packet);
    expect(appliedPackets).toHaveLength(1);
    expect(report.conflictsOpened).toBe(1);
    expect(db.snapshot().journalEntries.find((e) => e.id === "je-remote")?.amount).toBe(60_000);
    conflict = {
      id: "conflict-remote",
      entityType: "RECORD",
      tableName: "journal_entries",
      recordId: "je-remote",
      localHlc: stamp,
      remoteHlc: stamp,
      remoteDeviceId: "device-B",
      localPayloadJson: "{}",
      remotePayloadJson: "{}",
      status: "OPEN",
      createdAt: "2026-02-01T00:00:02.000Z",
      resolvedAt: null,
    };
    const resolved = await db.resolveConflict("conflict-remote", "KEEP_REMOTE");
    expect(resolved.status).toBe("RESOLVED_REMOTE");
    expect(db.snapshot().syncConflicts.find((row) => row.id === "conflict-remote")?.status).toBe("RESOLVED_REMOTE");
  });
});
