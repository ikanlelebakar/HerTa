import { beforeEach, describe, expect, it } from "vitest";
import {
  buildCleanSnapshot,
  buildSeedSnapshot,
  type SyncDeltaOp,
  type SyncDeltaPacket,
} from "@herta/core-engine";
import { createInMemoryDatabase, type HerTaDatabase } from "@herta/database-sync";
import { hydrateHerTaStore, useHerTa } from "../src/lib/store";

const fixedNow = () => new Date("2026-02-01T00:00:00.000Z");

let currentDb: HerTaDatabase;

function makeOp(input: {
  tableName: string;
  recordId: string;
  payload: Record<string, unknown>;
  hlc: string;
  deviceId: string;
  opId?: string;
}): SyncDeltaOp {
  return {
    opId: input.opId ?? `op-${input.tableName}-${input.recordId}`,
    tableName: input.tableName,
    recordId: input.recordId,
    operation: "UPSERT",
    payloadJson: JSON.stringify(input.payload),
    hlcTimestamp: input.hlc,
    deviceId: input.deviceId,
    createdAt: "2026-03-01T00:00:00.000Z",
    baseHlc: null,
    batchId: "remote-batch",
    supersedesHlcsJson: null,
  };
}

function packetOf(ops: SyncDeltaOp[], sourceDeviceId = "device-B"): SyncDeltaPacket {
  return {
    formatVersion: 1,
    packetId: "pkt-remote",
    sourceDeviceId,
    createdAt: "2026-03-01T00:00:00.000Z",
    fromHlc: ops[0]?.hlcTimestamp ?? null,
    toHlc: ops[ops.length - 1]?.hlcTimestamp ?? null,
    ops,
  };
}

async function importRecordConflict(): Promise<{ groupId: string; conflictId: string }> {
  await useHerTa.getState().renameCategoryGroup(useHerTa.getState().categoryGroups[0].id, "Local Name");
  const groupId = useHerTa.getState().categoryGroups[0].id;
  const packet = packetOf([
    makeOp({
      tableName: "category_groups",
      recordId: groupId,
      payload: { id: groupId, name: "Remote Name" },
      hlc: "2026-03-01T00:00:00.000Z-000001-device-B",
      deviceId: "device-B",
    }),
  ]);
  await useHerTa.getState().importLocalDelta(packet);
  await useHerTa.getState().exportLocalDelta(true);
  const conflict = useHerTa.getState().syncConflicts.find((c) => c.status === "OPEN")!;
  return { groupId, conflictId: conflict.id };
}

describe("Stage 3B-2 store sync slice", () => {
  beforeEach(async () => {
    currentDb = createInMemoryDatabase({ seed: buildCleanSnapshot(), deviceId: "device-test", now: fixedNow });
    await hydrateHerTaStore(currentDb);
  });

  it("hydrates sync view state from the active database", () => {
    const state = useHerTa.getState();
    expect(state.deviceId).toBe("device-test");
    expect(state.openConflictCount).toBe(0);
    expect(state.syncConflicts).toEqual([]);
    expect(state.unsyncedOpCount).toBe(currentDb.snapshot().crdtOplog.filter((op) => !op.isSynced).length);
  });

  it("imports a record conflict into the store and resolves it through the db", async () => {
    const { groupId, conflictId } = await importRecordConflict();
    let state = useHerTa.getState();
    expect(state.openConflictCount).toBe(1);
    expect(state.syncConflicts).toHaveLength(1);
    expect(state.lastDeltaReport).toMatchObject({ conflictsOpened: 1, openConflictCount: 1, appliedCount: 0 });
    expect(state.categoryGroups.find((group) => group.id === groupId)?.name).toBe("Local Name");
    const unsyncedAfterImport = state.unsyncedOpCount;

    await useHerTa.getState().resolveSyncConflict(conflictId, "KEEP_REMOTE");
    state = useHerTa.getState();
    expect(state.openConflictCount).toBe(0);
    expect(state.syncConflicts[0].status).toBe("RESOLVED_REMOTE");
    expect(state.categoryGroups.find((group) => group.id === groupId)?.name).toBe("Remote Name");
    expect(state.unsyncedOpCount).toBe(unsyncedAfterImport + 1);

    const exported = await useHerTa.getState().exportLocalDelta(true);
    expect(exported).not.toBeNull();
    expect(exported!.ops).toHaveLength(1);
    expect(exported!.ops[0].tableName).toBe("category_groups");
    expect(JSON.parse(exported!.ops[0].supersedesHlcsJson ?? "[]")).toHaveLength(2);
    expect(useHerTa.getState().unsyncedOpCount).toBe(0);
    expect(await useHerTa.getState().exportLocalDelta(true)).toBeNull();
  });

  it("opens and resolves a TRANSACTION_BUNDLE conflict from concurrent edits", async () => {
    currentDb = createInMemoryDatabase({ seed: buildSeedSnapshot(), deviceId: "device-test", now: fixedNow });
    await hydrateHerTaStore(currentDb);
    await useHerTa.getState().addTransaction({
      date: "2026-02-01",
      type: "EXPENSE",
      walletId: "wal-bca",
      amount: 15_000,
      categoryId: "cat-groceries",
      payee: "Baseline Merchant",
    });
    const tx = useHerTa.getState().transactions.find((row) => row.payee === "Baseline Merchant")!;
    expect(tx).toBeDefined();

    const baselineSnapshot = currentDb.snapshot();
    const remoteSeed = {
      ...baselineSnapshot,
      transactions: baselineSnapshot.transactions.map((row) =>
        row.id === tx.id
          ? { ...row, hlcTimestamp: "2026-01-15T00:00:00.000Z-000001-device-old", deviceId: "device-old" }
          : row,
      ),
      journalEntries: baselineSnapshot.journalEntries.map((row) =>
        row.transactionId === tx.id
          ? { ...row, hlcTimestamp: "2026-01-15T00:00:00.000Z-000001-device-old", deviceId: "device-old" }
          : row,
      ),
      crdtOplog: [],
      syncConflicts: [],
    };
    const remoteDb = createInMemoryDatabase({
      seed: remoteSeed,
      deviceId: "device-remote",
      now: () => new Date("2026-03-01T00:00:00.000Z"),
    });
    await useHerTa.getState().updateTransaction(tx.id, { payee: "Local Merchant" });
    const posting = {
      date: "2026-02-01",
      type: "EXPENSE" as const,
      amount: 15_000,
      currency: "IDR" as const,
      fxRate: 1,
      walletId: "wal-bca",
      categoryId: "cat-groceries",
      payee: "Remote Merchant",
    };
    await remoteDb.replaceTransaction(tx.id, posting);
    const packet = await remoteDb.exportDelta(true);
    expect(packet).not.toBeNull();

    const report = await useHerTa.getState().importLocalDelta(packet!);
    expect(report).toMatchObject({ conflictsOpened: 1, openConflictCount: 1, appliedCount: 0 });
    let state = useHerTa.getState();
    expect(state.openConflictCount).toBe(1);
    expect(state.syncConflicts[0].entityType).toBe("TRANSACTION_BUNDLE");
    expect(state.syncConflicts[0].tableName).toBe("transactions");
    expect(state.syncConflicts[0].recordId).toBe(tx.id);
    expect(state.transactions.find((row) => row.id === tx.id)?.payee).toBe("Local Merchant");

    await useHerTa.getState().resolveSyncConflict(state.syncConflicts[0].id, "KEEP_REMOTE");
    state = useHerTa.getState();
    expect(state.openConflictCount).toBe(0);
    expect(state.syncConflicts[0].status).toBe("RESOLVED_REMOTE");
    expect(state.transactions.find((row) => row.id === tx.id)?.payee).toBe("Remote Merchant");
    expect(state.lastDeltaReport).not.toBeNull();
  });
});
