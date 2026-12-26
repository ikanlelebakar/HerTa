import { describe, expect, it } from "vitest";
import {
  buildCleanSnapshot,
  buildSeedSnapshot,
  type SyncConflict,
  type SyncDeltaOp,
  type SyncDeltaPacket,
} from "@herta/core-engine";
import { createInMemoryDatabase } from "../src/index";

const fixedNow = () => new Date("2026-02-01T00:00:00.000Z");
const stampA = "2026-01-01T00:00:00.000Z-000000-device-A";
const stampB = "2026-01-02T00:00:00.000Z-000001-device-B";

function makeOp(input: {
  tableName: string;
  recordId: string;
  payload: Record<string, unknown>;
  hlc: string;
  deviceId: string;
  opId?: string;
  operation?: "UPSERT" | "DELETE";
  baseHlc?: string | null;
  supersedesHlcsJson?: string | null;
}): SyncDeltaOp {
  return {
    opId: input.opId ?? `op-${input.tableName}-${input.recordId}`,
    tableName: input.tableName,
    recordId: input.recordId,
    operation: input.operation ?? "UPSERT",
    payloadJson: JSON.stringify(input.payload),
    hlcTimestamp: input.hlc,
    deviceId: input.deviceId,
    createdAt: stampA,
    baseHlc: input.baseHlc ?? null,
    batchId: "remote-batch",
    supersedesHlcsJson: input.supersedesHlcsJson ?? null,
  };
}

function makePacket(sourceDeviceId: string, ops: SyncDeltaOp[]): SyncDeltaPacket {
  const stamps = ops.map((op) => op.hlcTimestamp).sort();
  return {
    formatVersion: 1,
    packetId: `pkt-${sourceDeviceId}`,
    sourceDeviceId,
    createdAt: stampA,
    fromHlc: stamps[0] ?? null,
    toHlc: stamps[stamps.length - 1] ?? null,
    ops,
  };
}

function groupPayload(id: string, name: string): Record<string, unknown> {
  return { id, name, kind: "LIVING" };
}

function parseJson(raw: string): Record<string, unknown> {
  return JSON.parse(raw) as Record<string, unknown>;
}

async function setupRecordConflict() {
  const db = createInMemoryDatabase({ seed: buildCleanSnapshot(), deviceId: "device-A", now: fixedNow });
  await db.categoryGroups.upsert({
    id: "grp-c",
    name: "Local Name",
    kind: "LIVING",
    hlcTimestamp: stampA,
    deviceId: "device-A",
    deletedAt: null,
  });
  const localHlc = db.snapshot().categoryGroups.find((group) => group.id === "grp-c")!.hlcTimestamp;
  await db.markOpsSynced(db.snapshot().crdtOplog.map((op) => op.opId));
  const packet = makePacket("device-B", [
    makeOp({
      tableName: "category_groups",
      recordId: "grp-c",
      payload: groupPayload("grp-c", "Remote Name"),
      hlc: stampB,
      deviceId: "device-B",
    }),
  ]);
  const report = await db.applyDelta(packet);
  expect(report.conflictsOpened).toBe(1);
  expect(report.openConflictCount).toBe(1);
  const conflicts = await db.listConflicts("OPEN");
  expect(conflicts).toHaveLength(1);
  return { db, packet, report, conflict: conflicts[0], localHlc };
}

async function setupBundleConflict() {
  const seed = buildSeedSnapshot();
  const dbA = createInMemoryDatabase({ seed, deviceId: "device-A", now: () => new Date("2026-02-01T00:00:00.000Z") });
  await dbA.postTransaction({
    id: "tx-bundle",
    date: "2026-02-01",
    type: "EXPENSE",
    amount: 10_000,
    currency: "IDR",
    fxRate: 1,
    walletId: "wal-bca",
    categoryId: "cat-groceries",
    payee: "Original Payee",
  });
  const baseline = await dbA.exportDelta(true);
  expect(baseline).not.toBeNull();
  expect(baseline!.ops.length).toBeGreaterThanOrEqual(3);

  const dbB = createInMemoryDatabase({ seed, deviceId: "device-B", now: () => new Date("2026-02-02T00:00:00.000Z") });
  const baselineReport = await dbB.applyDelta(baseline!);
  expect(baselineReport.conflictsOpened).toBe(0);
  expect(baselineReport.appliedCount).toBe(baseline!.ops.length);

  const posting = {
    date: "2026-02-01",
    type: "EXPENSE" as const,
    amount: 10_000,
    currency: "IDR" as const,
    fxRate: 1,
    walletId: "wal-bca",
    categoryId: "cat-groceries",
  };
  await dbA.replaceTransaction("tx-bundle", { ...posting, payee: "Local Payee" });
  const divergent = await dbA.exportDelta(true);
  expect(divergent).not.toBeNull();

  await dbB.replaceTransaction("tx-bundle", { ...posting, payee: "Remote Payee" });
  const report = await dbB.applyDelta(divergent!);
  expect(report.conflictsOpened).toBe(1);
  expect(report.openConflictCount).toBe(1);
  expect(report.appliedCount).toBe(0);

  const conflicts = await dbB.listConflicts("OPEN");
  expect(conflicts).toHaveLength(1);
  return { dbA, dbB, conflict: conflicts[0], divergent: divergent! };
}

describe("Stage 3B-2 local delta export", () => {
  it("exports only unsynced syncable ops with SQL wire names and optional mark-synced", async () => {
    const db = createInMemoryDatabase({ seed: buildCleanSnapshot(), deviceId: "device-A", now: fixedNow });
    await db.categoryGroups.upsert({
      id: "grp-export",
      name: "Exported Group",
      kind: "LIVING",
      hlcTimestamp: stampA,
      deviceId: "device-A",
      deletedAt: null,
    });
    await db.localConfig.upsert({
      key: "rpc_secret",
      valueJson: JSON.stringify({ token: "secret-local-only" }),
      updatedAt: stampA,
    });
    const localConflict: SyncConflict = {
      id: "conflict-local",
      entityType: "RECORD",
      tableName: "category_groups",
      recordId: "grp-export",
      localHlc: stampA,
      remoteHlc: stampB,
      remoteDeviceId: "device-B",
      localPayloadJson: "{}",
      remotePayloadJson: "{}",
      status: "OPEN",
      createdAt: "2026-02-01T00:00:02.000Z",
      resolvedAt: null,
    };
    await db.syncConflicts.upsert(localConflict);

    expect(db.snapshot().crdtOplog).toHaveLength(1);
    const unmarked = await db.exportDelta(false);
    expect(unmarked).not.toBeNull();
    expect(unmarked!.sourceDeviceId).toBe("device-A");
    expect(unmarked!.ops).toHaveLength(1);
    const op = unmarked!.ops[0];
    expect(op.tableName).toBe("category_groups");
    expect(op.recordId).toBe("grp-export");
    expect(op.operation).toBe("UPSERT");
    expect(parseJson(op.payloadJson).name).toBe("Exported Group");
    expect(unmarked!.fromHlc).toBeTruthy();
    expect(unmarked!.toHlc).toBe(op.hlcTimestamp);
    expect(JSON.stringify(unmarked)).not.toContain("secret-local-only");
    expect(db.snapshot().crdtOplog.every((entry) => !entry.isSynced)).toBe(true);

    const marked = await db.exportDelta(true);
    expect(marked!.ops).toHaveLength(1);
    expect(db.snapshot().crdtOplog.every((entry) => entry.isSynced)).toBe(true);
    expect(await db.exportDelta(true)).toBeNull();
  });
});

describe("Stage 3B-2 apply remote deltas", () => {
  it("auto-applies new rows once, skips self/device-local/known ops, and advances the clock", async () => {
    const db = createInMemoryDatabase({ seed: buildCleanSnapshot(), deviceId: "device-A", now: fixedNow });
    await db.categoryGroups.upsert({
      id: "grp-local",
      name: "Local",
      kind: "LIVING",
      hlcTimestamp: stampA,
      deviceId: "device-A",
      deletedAt: null,
    });
    const localOpId = db.snapshot().crdtOplog[0].opId;
    const remoteHlc = "2026-02-05T00:00:00.000Z-000001-device-B";
    const packet = makePacket("device-B", [
      makeOp({
        tableName: "category_groups",
        recordId: "grp-remote",
        payload: groupPayload("grp-remote", "Remote Group"),
        hlc: remoteHlc,
        deviceId: "device-B",
        opId: "op-remote-1",
      }),
      makeOp({
        tableName: "category_groups",
        recordId: "grp-self",
        payload: groupPayload("grp-self", "Self Echo"),
        hlc: remoteHlc,
        deviceId: "device-A",
        opId: "op-self",
      }),
      makeOp({
        tableName: "local_config",
        recordId: "rpc_secret",
        payload: { key: "rpc_secret", value_json: "{}" },
        hlc: remoteHlc,
        deviceId: "device-B",
        opId: "op-local-table",
      }),
      makeOp({
        tableName: "categoryGroups",
        recordId: "grp-local",
        payload: groupPayload("grp-local", "Local"),
        hlc: remoteHlc,
        deviceId: "device-B",
        opId: localOpId,
      }),
    ]);

    const oplogBefore = db.snapshot().crdtOplog.length;
    const report = await db.applyDelta(packet);
    expect(report).toMatchObject({
      appliedCount: 1,
      skippedCount: 3,
      autoMergedCount: 1,
      conflictsOpened: 0,
      openConflictCount: 0,
    });
    const row = db.snapshot().categoryGroups.find((group) => group.id === "grp-remote")!;
    expect(row.name).toBe("Remote Group");
    expect(row.hlcTimestamp).toBe(remoteHlc);
    expect(row.deviceId).toBe("device-B");
    expect(db.snapshot().categoryGroups.some((group) => group.id === "grp-self")).toBe(false);
    expect(db.snapshot().localConfig).toHaveLength(0);
    expect(db.snapshot().crdtOplog).toHaveLength(oplogBefore);
    expect(db.clock.next() > remoteHlc).toBe(true);

    const replay = await db.applyDelta(packet);
    expect(replay.appliedCount).toBe(0);
    expect(replay.skippedCount).toBe(4);
    expect(replay.conflictsOpened).toBe(0);
  });

  it("auto-merges a sequential edit whose baseHlc matches local ancestry", async () => {
    const db = createInMemoryDatabase({ seed: buildCleanSnapshot(), deviceId: "device-A", now: fixedNow });
    await db.categoryGroups.upsert({
      id: "grp-seq",
      name: "First",
      kind: "LIVING",
      hlcTimestamp: stampA,
      deviceId: "device-A",
      deletedAt: null,
    });
    const localHlc = db.snapshot().categoryGroups.find((group) => group.id === "grp-seq")!.hlcTimestamp;
    const packet = makePacket("device-B", [
      makeOp({
        tableName: "category_groups",
        recordId: "grp-seq",
        payload: groupPayload("grp-seq", "Second"),
        hlc: stampB,
        deviceId: "device-B",
        baseHlc: localHlc,
      }),
    ]);
    const report = await db.applyDelta(packet);
    expect(report.appliedCount).toBe(1);
    expect(report.conflictsOpened).toBe(0);
    const row = db.snapshot().categoryGroups.find((group) => group.id === "grp-seq")!;
    expect(row.name).toBe("Second");
    expect(row.hlcTimestamp).toBe(stampB);
    expect(row.deviceId).toBe("device-B");
  });
});

describe("Stage 3B-2 record conflict inbox and resolution", () => {
  it("opens a deduped RECORD conflict with canonical wire payloads and keeps local state", async () => {
    const { db, packet, conflict, report, localHlc } = await setupRecordConflict();
    expect(report).toMatchObject({ appliedCount: 0, autoMergedCount: 0, conflictsOpened: 1, openConflictCount: 1 });
    expect(conflict.entityType).toBe("RECORD");
    expect(conflict.tableName).toBe("category_groups");
    expect(conflict.recordId).toBe("grp-c");
    expect(conflict.localHlc).toBe(localHlc);
    expect(conflict.remoteHlc).toBe(stampB);
    expect(conflict.remoteDeviceId).toBe("device-B");
    expect(conflict.status).toBe("OPEN");
    expect(conflict.resolvedAt).toBeNull();

    const localPayload = parseJson(conflict.localPayloadJson);
    const remotePayload = parseJson(conflict.remotePayloadJson);
    expect(localPayload.name).toBe("Local Name");
    expect(localPayload.hlc_timestamp).toBe(localHlc);
    expect(localPayload.device_id).toBe("device-A");
    expect(remotePayload.name).toBe("Remote Name");
    expect(remotePayload.hlc_timestamp).toBe(stampB);
    expect(remotePayload.device_id).toBe("device-B");

    const localRow = db.snapshot().categoryGroups.find((group) => group.id === "grp-c")!;
    expect(localRow.name).toBe("Local Name");
    expect(localRow.hlcTimestamp).toBe(localHlc);
    expect(db.snapshot().crdtOplog.filter((op) => !op.isSynced)).toHaveLength(0);
    expect(db.snapshot().crdtOplog).toHaveLength(1);

    const replay = await db.applyDelta(packet);
    expect(replay).toMatchObject({ appliedCount: 0, conflictsOpened: 0, openConflictCount: 1 });
    expect(replay.skippedCount).toBeGreaterThanOrEqual(1);
    expect(await db.listConflicts("ALL")).toHaveLength(1);
    expect(await db.listConflicts("RESOLVED_LOCAL")).toHaveLength(0);
  });

  it.each([
    ["KEEP_LOCAL", "RESOLVED_LOCAL", "Local Name"],
    ["KEEP_REMOTE", "RESOLVED_REMOTE", "Remote Name"],
  ] as const)("resolves %s, emits one superseding fresh op, and converges without ping-pong", async (choice, status, winnerName) => {
    const { db, packet, conflict, localHlc } = await setupRecordConflict();
    const resolved = await db.resolveConflict(conflict.id, choice);
    expect(resolved.status).toBe(status);
    expect(resolved.resolvedAt).toBeTruthy();

    const row = db.snapshot().categoryGroups.find((group) => group.id === "grp-c")!;
    const freshHlc = row.hlcTimestamp;
    expect(row.name).toBe(winnerName);
    expect(row.deviceId).toBe("device-A");
    expect(freshHlc > localHlc).toBe(true);
    expect(freshHlc > stampB).toBe(true);

    const freshOps = db.snapshot().crdtOplog.filter((op) => op.supersedesHlcsJson);
    expect(freshOps).toHaveLength(1);
    const fresh = freshOps[0];
    expect(fresh.opId).toBe(`op-${freshHlc}-0`);
    expect(fresh.tableName).toBe("category_groups");
    expect(fresh.recordId).toBe("grp-c");
    expect(fresh.operation).toBe("UPSERT");
    expect(fresh.hlcTimestamp).toBe(freshHlc);
    expect(fresh.deviceId).toBe("device-A");
    expect(fresh.isSynced).toBe(false);
    expect(fresh.batchId).toBeTruthy();
    expect(fresh.baseHlc).toBe(localHlc);
    expect(fresh.supersedesHlcsJson).toBe(JSON.stringify([localHlc, stampB]));
    const payload = parseJson(fresh.payloadJson);
    expect(payload.name).toBe(winnerName);
    expect(payload.hlc_timestamp).toBe(freshHlc);
    expect(payload.device_id).toBe("device-A");

    await expect(db.resolveConflict(conflict.id, choice)).rejects.toThrow(/already RESOLVED_/);
    await expect(db.resolveConflict("conflict-missing", choice)).rejects.toThrow(/not found/);

    expect(await db.listConflicts("OPEN")).toHaveLength(0);
    expect(await db.listConflicts(status)).toHaveLength(1);

    const echo = await db.applyDelta(makePacket("device-A", freshOps.map((op) => ({
      opId: op.opId,
      tableName: op.tableName,
      recordId: op.recordId,
      operation: op.operation,
      payloadJson: op.payloadJson,
      hlcTimestamp: op.hlcTimestamp,
      deviceId: op.deviceId,
      createdAt: op.createdAt,
      baseHlc: op.baseHlc ?? null,
      batchId: op.batchId ?? null,
      supersedesHlcsJson: op.supersedesHlcsJson ?? null,
    }))));
    expect(echo).toMatchObject({ appliedCount: 0, conflictsOpened: 0, openConflictCount: 0 });
    expect(echo.skippedCount).toBeGreaterThanOrEqual(1);

    const replay = await db.applyDelta(packet);
    expect(replay).toMatchObject({ appliedCount: 0, conflictsOpened: 0, openConflictCount: 0 });
    expect(db.snapshot().categoryGroups.find((group) => group.id === "grp-c")!.name).toBe(winnerName);

    const peerSeed = buildCleanSnapshot();
    peerSeed.categoryGroups = [{
      id: "grp-c",
      name: "Remote Name",
      kind: "LIVING",
      hlcTimestamp: stampB,
      deviceId: "device-B",
      deletedAt: null,
    }];
    const peer = createInMemoryDatabase({ seed: peerSeed, deviceId: "device-B", now: fixedNow });
    const exported = await db.exportDelta(true);
    expect(exported).not.toBeNull();
    expect(exported!.ops).toHaveLength(1);
    expect(exported!.ops[0].tableName).toBe("category_groups");
    expect(exported!.ops[0].supersedesHlcsJson).toBe(JSON.stringify([localHlc, stampB]));

    const peerReport = await peer.applyDelta(exported!);
    expect(peerReport).toMatchObject({ appliedCount: 1, conflictsOpened: 0, openConflictCount: 0 });
    const peerRow = peer.snapshot().categoryGroups.find((group) => group.id === "grp-c")!;
    expect(peerRow.name).toBe(winnerName);
    expect(peerRow.hlcTimestamp).toBe(freshHlc);
    expect(peer.snapshot().crdtOplog).toHaveLength(0);

    const peerReplay = await peer.applyDelta(exported!);
    expect(peerReplay).toMatchObject({ appliedCount: 0, conflictsOpened: 0 });
    expect(peerReplay.skippedCount).toBeGreaterThanOrEqual(1);
  });
});

describe("Stage 3B-2 transaction bundle conflicts", () => {
  it("groups a diverged transaction and journal into one TRANSACTION_BUNDLE conflict", async () => {
    const { dbB, conflict } = await setupBundleConflict();
    expect(conflict.entityType).toBe("TRANSACTION_BUNDLE");
    expect(conflict.tableName).toBe("transactions");
    expect(conflict.recordId).toBe("tx-bundle");
    expect(conflict.remoteDeviceId).toBe("device-A");
    expect(conflict.status).toBe("OPEN");

    const localPayload = parseJson(conflict.localPayloadJson);
    const remotePayload = parseJson(conflict.remotePayloadJson);
    expect((localPayload.transaction as Record<string, unknown>).payee).toBe("Remote Payee");
    expect((remotePayload.transaction as Record<string, unknown>).payee).toBe("Local Payee");
    expect(Array.isArray(localPayload.journalEntries)).toBe(true);
    expect(Array.isArray(remotePayload.journalEntries)).toBe(true);
    expect((localPayload.journalEntries as unknown[]).length).toBeGreaterThanOrEqual(2);
    expect((remotePayload.journalEntries as unknown[]).length).toBeGreaterThanOrEqual(2);
    expect(localPayload.assetTrades).toEqual([]);
    expect(remotePayload.assetTrades).toEqual([]);
    expect(dbB.snapshot().transactions.find((tx) => tx.id === "tx-bundle")!.payee).toBe("Remote Payee");
  });

  it.each([
    ["KEEP_LOCAL", "RESOLVED_LOCAL", "Remote Payee"],
    ["KEEP_REMOTE", "RESOLVED_REMOTE", "Local Payee"],
  ] as const)("resolves bundle with %s, updates rows, and shares one fresh batch", async (choice, status, winnerPayee) => {
    const { dbB, conflict } = await setupBundleConflict();
    const winnerPayload = parseJson(choice === "KEEP_REMOTE" ? conflict.remotePayloadJson : conflict.localPayloadJson);
    const expectedFreshCount =
      (winnerPayload.transaction ? 1 : 0) +
      (winnerPayload.journalEntries as unknown[]).length +
      (winnerPayload.assetTrades as unknown[]).length;

    const resolved = await dbB.resolveConflict(conflict.id, choice);
    expect(resolved.status).toBe(status);
    expect(resolved.resolvedAt).toBeTruthy();
    expect(await dbB.listConflicts("OPEN")).toHaveLength(0);

    const tx = dbB.snapshot().transactions.find((row) => row.id === "tx-bundle")!;
    expect(tx.payee).toBe(winnerPayee);
    expect(tx.deviceId).toBe("device-B");
    const freshHlc = tx.hlcTimestamp;
    expect(freshHlc > conflict.localHlc).toBe(true);
    expect(freshHlc > conflict.remoteHlc).toBe(true);

    const freshOps = dbB.snapshot().crdtOplog.filter((op) => op.supersedesHlcsJson);
    expect(freshOps).toHaveLength(expectedFreshCount);
    expect(new Set(freshOps.map((op) => op.batchId)).size).toBe(1);
    expect(new Set(freshOps.map((op) => op.opId)).size).toBe(expectedFreshCount);
    const supersedes = JSON.stringify([conflict.localHlc, conflict.remoteHlc]);
    freshOps.forEach((op, index) => {
      expect(op.opId).toBe(`op-${freshHlc}-${index}`);
      expect(op.hlcTimestamp).toBe(freshHlc);
      expect(op.deviceId).toBe("device-B");
      expect(op.isSynced).toBe(false);
      expect(op.supersedesHlcsJson).toBe(supersedes);
      expect(["transactions", "journal_entries", "asset_trades"]).toContain(op.tableName as string);
      const payload = parseJson(op.payloadJson);
      expect(payload.hlc_timestamp).toBe(freshHlc);
      expect(payload.device_id).toBe("device-B");
    });
    const freshTables = freshOps.map((op) => op.tableName);
    expect(freshTables[0]).toBe("transactions");
    expect(freshTables).toContain("journal_entries");

    const winnerEntries = winnerPayload.journalEntries as Record<string, unknown>[];
    const freshEntryCount = freshOps.filter((op) => op.tableName === "journal_entries").length;
    expect(freshEntryCount).toBe(winnerEntries.length);
  });
});
