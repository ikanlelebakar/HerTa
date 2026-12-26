import { describe, expect, it } from "vitest";
import { buildCleanSnapshot, type SyncDeltaPacket } from "@herta/core-engine";
import {
  createInMemoryDatabase,
  createSqliteDatabase,
  DEVICE_LOCAL_TABLES,
  SCHEMA_MAP,
  type ApplyDeltaReport,
  type DbMutation,
  type SqliteSnapshotPayload,
  type SqliteTransport,
  type SyncConflict,
  type TableName,
} from "../src/index";

const fixedNow = () => new Date("2026-02-01T00:00:00.000Z");
const TABLES = Object.keys(SCHEMA_MAP) as TableName[];
const pkOf = (table: TableName): string => Object.values(SCHEMA_MAP[table])[0];

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

class MemoryTransport implements SqliteTransport {
  readonly tables = new Map<TableName, Map<string, Record<string, unknown>>>(
    TABLES.map((table) => [table, new Map()]),
  );

  apply(mutations: DbMutation[]): void {
    for (const mutation of mutations) {
      const table = this.tables.get(mutation.table)!;
      const pk = pkOf(mutation.table);
      if (mutation.operation === "UPSERT" || (mutation.operation === "DELETE" && mutation.row)) {
        const row = mutation.row!;
        table.set(String(row[pk]), { ...(table.get(String(row[pk])) ?? {}), ...row });
      } else {
        table.delete(mutation.recordId);
      }
    }
  }

  async loadSnapshot(): Promise<SqliteSnapshotPayload> {
    return {
      tables: Object.fromEntries(
        TABLES.map((table) => [table, [...this.tables.get(table)!.values()].map((row) => clone(row))]),
      ),
      schemaVersion: 2,
    };
  }

  async commitBatch(mutations: DbMutation[]): Promise<void> {
    this.apply(mutations);
  }

  async resetAll(): Promise<void> {
    throw new Error("resetAll unused");
  }

  async exportDelta(): Promise<null> {
    return null;
  }

  async markOpsSynced(): Promise<number> {
    return 0;
  }

  async applyDelta(): Promise<ApplyDeltaReport> {
    throw new Error("applyDelta unused");
  }

  async listConflicts(): Promise<SyncConflict[]> {
    return [];
  }

  async resolveConflict(): Promise<SyncConflict> {
    throw new Error("resolveConflict unused");
  }
}

describe("Stage 3C-1 Option B HLC auto-bump", () => {
  it("stamps stored CRDT rows and oplog with the same fresh HLC and baseHlc", async () => {
    const db = createInMemoryDatabase({ deviceId: "device-A", now: fixedNow });
    const stale = "2020-01-01T00:00:00.000Z-000000-device-OLD";

    await db.categoryGroups.upsert({
      id: "grp-auto",
      name: "Auto",
      kind: "LIVING",
      hlcTimestamp: stale,
      deviceId: "device-OLD",
      deletedAt: null,
    });

    const first = db.snapshot();
    const storedFirst = first.categoryGroups.find((row) => row.id === "grp-auto")!;
    expect(storedFirst.hlcTimestamp > stale).toBe(true);
    expect(storedFirst.hlcTimestamp.startsWith("2026-02-01T00:00:00.000Z-")).toBe(true);
    expect(storedFirst.deviceId).toBe("device-A");
    expect(first.crdtOplog).toHaveLength(1);
    const op1 = first.crdtOplog[0];
    expect(op1.tableName).toBe("categoryGroups");
    expect(op1.recordId).toBe("grp-auto");
    expect(op1.operation).toBe("UPSERT");
    expect(op1.opId).toBe(`op-${storedFirst.hlcTimestamp}`);
    expect(op1.hlcTimestamp).toBe(storedFirst.hlcTimestamp);
    expect(op1.deviceId).toBe("device-A");
    expect(op1.baseHlc).toBeNull();

    await db.categoryGroups.upsert({
      id: "grp-auto",
      name: "Auto Updated",
      kind: "LIVING",
      hlcTimestamp: stale,
      deviceId: "device-OLD",
      deletedAt: null,
    });

    const second = db.snapshot();
    const storedSecond = second.categoryGroups.find((row) => row.id === "grp-auto")!;
    expect(storedSecond.name).toBe("Auto Updated");
    expect(storedSecond.hlcTimestamp > storedFirst.hlcTimestamp).toBe(true);
    expect(storedSecond.deviceId).toBe("device-A");
    expect(second.crdtOplog).toHaveLength(2);
    const op2 = second.crdtOplog[1];
    expect(op2.opId).toBe(`op-${storedSecond.hlcTimestamp}`);
    expect(op2.hlcTimestamp).toBe(storedSecond.hlcTimestamp);
    expect(op2.deviceId).toBe("device-A");
    expect(op2.baseHlc).toBe(storedFirst.hlcTimestamp);
  });

  it("stamps remove as a tombstone with fresh HLC, previous baseHlc, and DELETE op", async () => {
    const db = createInMemoryDatabase({ deviceId: "device-A", now: fixedNow });
    await db.categoryGroups.upsert({
      id: "grp-remove",
      name: "Remove Me",
      kind: "LIVING",
      hlcTimestamp: "2020-01-01T00:00:00.000Z-000000-device-OLD",
      deviceId: "device-OLD",
      deletedAt: null,
    });
    const inserted = db.snapshot().categoryGroups.find((row) => row.id === "grp-remove")!;
    const opsBefore = db.snapshot().crdtOplog.length;

    await db.categoryGroups.remove("grp-remove");

    const after = db.snapshot();
    const tombstoned = after.categoryGroups.find((row) => row.id === "grp-remove")!;
    expect(tombstoned.deletedAt).toBeTruthy();
    expect(tombstoned.hlcTimestamp).toBe(tombstoned.deletedAt);
    expect(tombstoned.hlcTimestamp > inserted.hlcTimestamp).toBe(true);
    expect(tombstoned.deviceId).toBe("device-A");
    expect(await db.categoryGroups.get("grp-remove")).toBeNull();
    expect((await db.categoryGroups.list()).some((row) => row.id === "grp-remove")).toBe(false);

    expect(after.crdtOplog).toHaveLength(opsBefore + 1);
    const op = after.crdtOplog[after.crdtOplog.length - 1];
    expect(op.operation).toBe("DELETE");
    expect(op.hlcTimestamp).toBe(tombstoned.hlcTimestamp);
    expect(op.opId).toBe(`op-${tombstoned.hlcTimestamp}`);
    expect(op.baseHlc).toBe(inserted.hlcTimestamp);
  });

  it("leaves all 5 device-local tables unstamped with zero oplog rows", async () => {
    const db = createInMemoryDatabase({ deviceId: "device-A", now: fixedNow });
    expect(DEVICE_LOCAL_TABLES).toHaveLength(5);
    const oplogBefore = db.snapshot().crdtOplog.length;

    await db.localConfig.upsert({
      key: "cfg-a",
      valueJson: "{}",
      updatedAt: "2026-02-01T00:00:00.000Z",
    });
    await db.syncMetadata.upsert({ key: "meta-a", value: "v1" });
    await db.marketPrices.upsert({
      symbol: "BTC",
      assetClass: "CRYPTO",
      price: 1_000_000_000,
      currencyCode: "IDR",
      quoteCurrency: "IDR",
      baseCurrency: "IDR",
      priceInBase: 1_000_000_000,
      updatedAt: "2026-02-01T00:00:00.000Z",
    });
    await db.syncConflicts.upsert({
      id: "conflict-a",
      entityType: "RECORD",
      tableName: "categories",
      recordId: "cat-a",
      localHlc: "2026-01-01T00:00:00.000Z-000000-device-A",
      remoteHlc: "2026-01-02T00:00:00.000Z-000000-device-B",
      remoteDeviceId: "device-B",
      localPayloadJson: "{}",
      remotePayloadJson: "{}",
      status: "OPEN",
      createdAt: "2026-02-01T00:00:00.000Z",
      resolvedAt: null,
    });
    const manualOp = {
      opId: "manual-op",
      tableName: "categories",
      recordId: "cat-a",
      operation: "UPSERT" as const,
      payloadJson: "{}",
      hlcTimestamp: "2020-01-01T00:00:00.000Z-000000-device-OLD",
      deviceId: "device-OLD",
      isSynced: false,
      createdAt: "2020-01-01T00:00:00.000Z",
    };
    await db.crdtOplog.upsert(manualOp);

    let snap = db.snapshot();
    expect(snap.crdtOplog).toHaveLength(oplogBefore + 1);
    const storedManual = snap.crdtOplog.find((op) => op.opId === "manual-op")!;
    expect(storedManual.hlcTimestamp).toBe(manualOp.hlcTimestamp);
    expect(storedManual.deviceId).toBe("device-OLD");
    const local = snap.localConfig.find((row) => row.key === "cfg-a")! as unknown as Record<string, unknown>;
    expect("hlcTimestamp" in local).toBe(false);
    expect("deviceId" in local).toBe(false);
    expect((snap.syncMetadata.find((row) => row.key === "meta-a")! as unknown as Record<string, unknown>).hlcTimestamp).toBeUndefined();
    expect((snap.marketPrices.find((row) => row.symbol === "BTC")! as unknown as Record<string, unknown>).deviceId).toBeUndefined();

    await db.localConfig.remove("cfg-a");
    await db.syncMetadata.remove("meta-a");
    await db.marketPrices.remove("BTC/IDR");
    await db.syncConflicts.remove("conflict-a");
    await db.crdtOplog.remove("manual-op");

    snap = db.snapshot();
    expect(snap.crdtOplog).toHaveLength(oplogBefore);
    expect(snap.localConfig.some((row) => row.key === "cfg-a")).toBe(false);
    expect(snap.syncMetadata.some((row) => row.key === "meta-a")).toBe(false);
    expect(snap.marketPrices.some((row) => row.symbol === "BTC")).toBe(false);
    expect(snap.syncConflicts.some((row) => row.id === "conflict-a")).toBe(false);
  });
});

describe("Stage 3C-1 HLC floor parity", () => {
  const floor = "2030-01-01T00:00:00.000Z-000000-device-FUTURE";
  const emptyPacket = (): SyncDeltaPacket => ({
    formatVersion: 1,
    packetId: "pkt-empty",
    sourceDeviceId: "device-B",
    createdAt: "2026-02-01T00:00:00.000Z",
    fromHlc: null,
    toHlc: floor,
    ops: [],
  });

  it("includes sync_metadata.hlc_floor in the in-memory applyDelta latestHlc", async () => {
    const db = createInMemoryDatabase({ deviceId: "device-A", now: fixedNow });
    await db.syncMetadata.upsert({ key: "hlc_floor", value: floor });
    const report = await db.applyDelta(emptyPacket());
    expect(report.latestHlc).toBe(floor);
  });

  it("advances the SQLite adapter clock past hlc_floor on hydration and rehydrate", async () => {
    const transport = new MemoryTransport();
    transport.tables.get("syncMetadata")!.set("device_id", { key: "device_id", value: "device-A" });
    transport.tables.get("syncMetadata")!.set("schema_seeded_v1", {
      key: "schema_seeded_v1",
      value: "true",
    });
    transport.tables.get("syncMetadata")!.set("hlc_floor", { key: "hlc_floor", value: floor });

    const db = await createSqliteDatabase(transport, {
      seed: buildCleanSnapshot(),
      deviceId: "device-A",
      now: fixedNow,
    });
    const firstNext = db.clock.next();
    expect(firstNext > floor).toBe(true);

    const higherFloor = "2031-01-01T00:00:00.000Z-000000-device-FUTURE";
    transport.applyDelta = async () => {
      transport.tables.get("syncMetadata")!.set("hlc_floor", {
        key: "hlc_floor",
        value: higherFloor,
      });
      return {
        appliedCount: 0,
        skippedCount: 0,
        autoMergedCount: 0,
        conflictsOpened: 0,
        openConflictCount: 0,
        latestHlc: higherFloor,
      };
    };
    await db.applyDelta(emptyPacket());
    expect(db.clock.next() > higherFloor).toBe(true);
  });

  it("reloadMirror refreshes the mirror from transport state without appending local ops", async () => {
    const transport = new MemoryTransport();
    const db = await createSqliteDatabase(transport, {
      seed: buildCleanSnapshot(),
      deviceId: "device-A",
      now: fixedNow,
    });
    const groupId = db.snapshot().categoryGroups[0].id;
    const opsBefore = transport.tables.get("crdtOplog")!.size;
    const stored = transport.tables.get("categoryGroups")!.get(groupId)!;
    transport.tables.get("categoryGroups")!.set(groupId, { ...stored, name: "Reloaded Remote Name" });

    await db.reloadMirror();

    expect(db.snapshot().categoryGroups.find((group) => group.id === groupId)?.name).toBe(
      "Reloaded Remote Name",
    );
    expect(transport.tables.get("crdtOplog")!.size).toBe(opsBefore);
  });
});
