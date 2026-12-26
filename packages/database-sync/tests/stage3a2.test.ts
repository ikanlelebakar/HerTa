import { describe, expect, it } from "vitest";
import {
  buildCleanSnapshot,
  buildSeedSnapshot,
  buildSnapshotIndex,
  validateDebtPayment,
  validateJournalBalance,
  type FinanceSnapshot,
} from "@herta/core-engine";
import {
  createSqliteDatabase,
  SCHEMA_MAP,
  type ApplyDeltaReport,
  type DbMutation,
  type SqliteSnapshotPayload,
  type SqliteTransport,
  type SyncConflict,
  type SyncDeltaPacket,
  type TableName,
} from "../src/index";

const fixedNow = () => new Date("2026-02-01T00:00:00.000Z");
const TABLES = Object.keys(SCHEMA_MAP) as TableName[];
const pkOf = (table: TableName): string => Object.values(SCHEMA_MAP[table])[0];

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Emulates the Rust db_load_snapshot/db_commit_batch/db_reset_all commands. */
class MemorySqliteTransport implements SqliteTransport {
  readonly tables = new Map<TableName, Map<string, Record<string, unknown>>>(
    TABLES.map((table) => [table, new Map()]),
  );
  readonly commits: DbMutation[][] = [];
  rejectNextCommit = false;

  private apply(mutations: DbMutation[]): void {
    for (const mutation of mutations) {
      const table = this.tables.get(mutation.table);
      if (!table) throw new Error(`Unknown table ${mutation.table}`);
      const pk = pkOf(mutation.table);
      if (mutation.operation === "UPSERT" || (mutation.operation === "DELETE" && mutation.row)) {
        const row = mutation.row;
        if (!row) throw new Error("row required");
        const id = row[pk];
        if (typeof id !== "string" || !id) throw new Error(`Missing primary key ${pk} for ${mutation.table}`);
        table.set(id, { ...(table.get(id) ?? {}), ...row });
      } else if (mutation.operation === "DELETE") {
        table.delete(mutation.recordId);
      } else {
        throw new Error(`Unsupported operation ${mutation.operation}`);
      }
    }
  }

  async loadSnapshot(): Promise<SqliteSnapshotPayload> {
    return {
      tables: Object.fromEntries(
        TABLES.map((table) => [table, [...this.tables.get(table)!.values()].map((row) => clone(row))]),
      ),
      schemaVersion: 1,
    };
  }

  async commitBatch(mutations: DbMutation[]): Promise<void> {
    if (this.rejectNextCommit) {
      this.rejectNextCommit = false;
      throw new Error("transport rejected");
    }
    this.apply(mutations);
    this.commits.push(clone(mutations));
  }

  async resetAll(seedMutations: DbMutation[]): Promise<void> {
    const backup = new Map(TABLES.map((table) => [table, new Map(this.tables.get(table)!)]));
    try {
      for (const table of TABLES) this.tables.get(table)!.clear();
      this.apply(seedMutations);
      this.commits.push(clone(seedMutations));
    } catch (error) {
      this.tables.clear();
      for (const [table, rows] of backup) this.tables.set(table, rows);
      throw error;
    }
  }

  async exportDelta(_markSynced: boolean): Promise<SyncDeltaPacket | null> {
    return null;
  }

  async markOpsSynced(_opIds: string[]): Promise<number> {
    return 0;
  }

  async applyDelta(_packet: SyncDeltaPacket): Promise<ApplyDeltaReport> {
    throw new Error("MemorySqliteTransport.applyDelta is not used in Stage 3A-2 tests");
  }

  async listConflicts(): Promise<SyncConflict[]> {
    return [];
  }

  async resolveConflict(): Promise<SyncConflict> {
    throw new Error("MemorySqliteTransport.resolveConflict is not used in Stage 3A-2 tests");
  }
}

async function open(
  transport: MemorySqliteTransport,
  seed: FinanceSnapshot | undefined,
  deviceId = "device-A",
) {
  return createSqliteDatabase(transport, { seed, deviceId, now: fixedNow });
}

describe("Stage 3A-2 SqliteDatabase adapter", () => {
  it("seeds all 23 tables idempotently and persists metadata", async () => {
    const transport = new MemorySqliteTransport();
    const db = await open(transport, buildCleanSnapshot());
    const snap = db.snapshot();

    expect(snap.wallets).toHaveLength(0);
    expect(snap.categories.some((c) => c.id === "cat-groceries")).toBe(true);
    expect(snap.syncMetadata.find((m) => m.key === "device_id")?.value).toBe("device-A");
    expect(snap.syncMetadata.find((m) => m.key === "schema_seeded_v1")?.value).toBe("true");
    expect(snap.crdtOplog).toHaveLength(0);

    const loaded = await transport.loadSnapshot();
    expect(Object.keys(loaded.tables).sort()).toEqual([...TABLES].sort());
    expect(loaded.tables.syncMetadata).toHaveLength(2);

    const commitsBefore = transport.commits.length;
    const restarted = await open(transport, buildCleanSnapshot());
    expect(restarted.snapshot().syncMetadata.find((m) => m.key === "device_id")?.value).toBe("device-A");
    expect(restarted.snapshot().categories).toHaveLength(snap.categories.length);
    expect(transport.commits.length).toBe(commitsBefore);
  });

  it("persists CRUD through the transport and restores rows after restart", async () => {
    const transport = new MemorySqliteTransport();
    let db = await open(transport, buildSeedSnapshot());

    await db.categoryGroups.upsert({
      id: "grp-sqlite",
      name: "SQLite Group",
      kind: "LIVING",
      hlcTimestamp: db.clock.next(),
      deviceId: db.deviceId,
      deletedAt: null,
    });
    expect((await db.categoryGroups.get("grp-sqlite"))?.name).toBe("SQLite Group");
    expect(db.lastCommitBatch()?.mutations.map((m) => `${m.table}:${m.recordId}`)).toEqual([
      "categoryGroups:grp-sqlite",
    ]);
    expect(transport.commits.some((batch) => batch.some((m) => m.table === "crdtOplog"))).toBe(true);

    // Restart with marker present: hydration must restore without re-seeding.
    db = await open(transport, buildSeedSnapshot());
    expect((await db.categoryGroups.get("grp-sqlite"))?.name).toBe("SQLite Group");
    expect(db.snapshot().crdtOplog.some((op) => op.tableName === "categoryGroups" && op.recordId === "grp-sqlite")).toBe(true);
  });

  it("createWallet persists liability wallet and system envelope across restart", async () => {
    const transport = new MemorySqliteTransport();
    let db = await open(transport, buildSeedSnapshot());

    const { wallet, envelope } = await db.createWallet({
      id: "wal-sqlite-cc",
      name: "SQLite Visa",
      typeId: "wt-credit-card",
      currency: "IDR",
      initialBalance: 1_500_000,
    });
    expect(wallet.initialBalance).toBe(-1_500_000);
    expect(envelope?.linkedWalletId).toBe("wal-sqlite-cc");
    expect(envelope?.isSystemManaged).toBe(true);

    db = await open(transport, buildSeedSnapshot());
    const restored = await db.wallets.get("wal-sqlite-cc");
    expect(restored?.initialBalance).toBe(-1_500_000);
    const restoredEnvelope = db.snapshot().categories.find((c) => c.linkedWalletId === "wal-sqlite-cc");
    expect(restoredEnvelope?.isSystemManaged).toBe(true);
  });

  it("postTransaction persists FX metadata, splits and balanced journal entries", async () => {
    const transport = new MemorySqliteTransport();
    let db = await open(transport, buildSeedSnapshot());
    const seedEntries = db.snapshot().journalEntries.length;

    const posted = await db.postTransaction({
      id: "tx-sqlite-fx",
      date: "2026-02-01",
      type: "EXPENSE",
      amount: 10,
      currency: "USD",
      fxRate: 16000,
      nativeAmount: 10,
      walletId: "wal-bca",
      splits: [{ id: "s1", categoryId: "cat-groceries", amount: 10 }],
      payee: "Foreign Store",
    });

    expect(posted.transaction.amount).toBe(160_000);
    expect(posted.transaction.nativeAmount).toBe(10);
    expect(posted.transaction.currency).toBe("USD");
    expect(posted.transaction.fxRate).toBe(16000);
    expect(posted.transaction.splits?.[0].amount).toBe(160_000);
    expect(validateJournalBalance(posted.journalEntries).balanced).toBe(true);
    expect(posted.journalEntries.reduce((sum, e) => sum + e.baseSignedAmount, 0)).toBe(0);

    db = await open(transport, buildSeedSnapshot());
    const restored = db.snapshot().transactions.find((t) => t.id === "tx-sqlite-fx");
    expect(restored).toMatchObject({ amount: 160_000, nativeAmount: 10, currency: "USD", fxRate: 16000 });
    expect(restored?.splits?.[0].amount).toBe(160_000);
    expect(db.snapshot().journalEntries.length).toBe(seedEntries + posted.journalEntries.length);
    const restoredEntries = db.snapshot().journalEntries.filter((e) => e.transactionId === "tx-sqlite-fx");
    expect(restoredEntries).toHaveLength(posted.journalEntries.length);
    expect(restoredEntries.reduce((sum, e) => sum + e.baseSignedAmount, 0)).toBe(0);
  });

  it("postDebtPayment persists split roles and reduces planner principal", async () => {
    const transport = new MemorySqliteTransport();
    let db = await open(transport, buildSeedSnapshot());
    const input = {
      id: "tx-sqlite-debt",
      date: "2026-02-01",
      fromWalletId: "wal-bca",
      toWalletId: "wal-bca-cc",
      principal: 50_000,
      interest: 10_000,
      fee: 500,
      categoryId: "cat-groceries",
      payee: "CC payment",
    };
    const seedIndex = db.snapshot();
    expect(validateDebtPayment(buildSnapshotIndex(seedIndex), input).ok).toBe(true);
    const beforePrincipal = seedIndex.debtProfiles.find((d) => d.walletId === "wal-bca-cc")?.principal ?? 0;

    const posted = await db.postDebtPayment(input);
    expect(posted.journalEntries.reduce((sum, e) => sum + e.baseSignedAmount, 0)).toBe(0);
    const roles = new Set(posted.journalEntries.map((e) => e.entryRole));
    expect(roles).toEqual(new Set(["STANDARD", "DEBT_PRINCIPAL", "DEBT_INTEREST", "DEBT_FEE"]));
    const afterPrincipal = db.snapshot().debtProfiles.find((d) => d.walletId === "wal-bca-cc")?.principal;
    expect(afterPrincipal).toBe(Math.max(0, beforePrincipal - input.principal));

    db = await open(transport, buildSeedSnapshot());
    const restoredEntries = db.snapshot().journalEntries.filter((e) => e.transactionId === input.id);
    expect(new Set(restoredEntries.map((e) => e.entryRole))).toEqual(roles);
    expect(db.snapshot().debtProfiles.find((d) => d.walletId === "wal-bca-cc")?.principal).toBe(afterPrincipal);
  });

  it("deleteTransactions tombstones transaction and journal entries durably", async () => {
    const transport = new MemorySqliteTransport();
    let db = await open(transport, buildSeedSnapshot());
    await db.postTransaction({
      id: "tx-sqlite-del",
      date: "2026-02-01",
      type: "EXPENSE",
      amount: 25_000,
      currency: "IDR",
      fxRate: 1,
      walletId: "wal-bca",
      categoryId: "cat-groceries",
    });

    await db.deleteTransactions(["tx-sqlite-del"]);
    expect(await db.transactions.get("tx-sqlite-del")).toBeNull();
    expect((await db.transactions.list()).some((t) => t.id === "tx-sqlite-del")).toBe(false);
    const tombstoned = db.snapshot().transactions.find((t) => t.id === "tx-sqlite-del");
    expect(tombstoned?.deletedAt).toBeTruthy();
    const entries = db.snapshot().journalEntries.filter((e) => e.transactionId === "tx-sqlite-del");
    expect(entries).toHaveLength(2);
    expect(entries.every((e) => Boolean(e.deletedAt))).toBe(true);

    db = await open(transport, buildSeedSnapshot());
    expect(await db.transactions.get("tx-sqlite-del")).toBeNull();
    expect(db.snapshot().transactions.find((t) => t.id === "tx-sqlite-del")?.deletedAt).toBeTruthy();
    expect(db.snapshot().journalEntries.filter((e) => e.transactionId === "tx-sqlite-del").every((e) => Boolean(e.deletedAt))).toBe(true);
  });

  it("nested withTransaction flushes one combined batch and rolls back mirror on transport rejection", async () => {
    const transport = new MemorySqliteTransport();
    const db = await open(transport, buildSeedSnapshot());
    const commitsBefore = transport.commits.length;
    const oplogBefore = db.snapshot().crdtOplog.length;

    await db.withTransaction(async (tx) => {
      await tx.categoryGroups.upsert({
        id: "grp-outer",
        name: "Outer",
        kind: "LIVING",
        hlcTimestamp: tx.clock.next(),
        deviceId: tx.deviceId,
        deletedAt: null,
      });
      await tx.localConfig.upsert({ key: "outer", valueJson: "{}", updatedAt: "2026-02-01T00:00:00.000Z" });
      await tx.withTransaction(async (inner) => {
        await inner.categoryGroups.upsert({
          id: "grp-inner",
          name: "Inner",
          kind: "LIVING",
          hlcTimestamp: inner.clock.next(),
          deviceId: inner.deviceId,
          deletedAt: null,
        });
        await inner.localConfig.upsert({ key: "inner", valueJson: "{}", updatedAt: "2026-02-01T00:00:00.000Z" });
      });
    });

    expect(transport.commits.length).toBe(commitsBefore + 1);
    const flushed = transport.commits[transport.commits.length - 1];
    expect(flushed.filter((m) => m.table === "categoryGroups").map((m) => m.recordId)).toEqual([
      "grp-outer",
      "grp-inner",
    ]);
    expect(flushed.filter((m) => m.table === "localConfig").map((m) => m.recordId)).toEqual(["outer", "inner"]);
    expect(flushed.filter((m) => m.table === "crdtOplog")).toHaveLength(2);
    expect(db.snapshot().crdtOplog.length).toBe(oplogBefore + 2);

    const beforeReject = db.snapshot();
    const commitsAtReject = transport.commits.length;
    transport.rejectNextCommit = true;
    await expect(
      db.withTransaction(async (tx) => {
        await tx.categoryGroups.upsert({
          id: "grp-rejected",
          name: "Rejected",
          kind: "LIVING",
          hlcTimestamp: tx.clock.next(),
          deviceId: tx.deviceId,
          deletedAt: null,
        });
        await tx.localConfig.upsert({ key: "rejected", valueJson: "{}", updatedAt: "2026-02-01T00:00:00.000Z" });
      }),
    ).rejects.toThrow("transport rejected");

    const afterReject = db.snapshot();
    expect(afterReject.categoryGroups.some((g) => g.id === "grp-rejected")).toBe(false);
    expect(afterReject.localConfig.some((c) => c.key === "rejected")).toBe(false);
    expect(afterReject.crdtOplog.length).toBe(beforeReject.crdtOplog.length);
    expect(transport.commits.length).toBe(commitsAtReject);
    expect(db.lastCommitBatch()?.mutations.map((m) => m.recordId)).toEqual(["grp-outer", "outer", "grp-inner", "inner"]);

    await db.categoryGroups.upsert({
      id: "grp-after",
      name: "After",
      kind: "LIVING",
      hlcTimestamp: db.clock.next(),
      deviceId: db.deviceId,
      deletedAt: null,
    });
    expect((await db.categoryGroups.get("grp-after"))?.name).toBe("After");
  });

  it("restores HLC monotonicity past the highest persisted timestamp", async () => {
    const transport = new MemorySqliteTransport();
    let db = await open(transport, buildSeedSnapshot());
    await db.categoryGroups.upsert({
      id: "grp-hlc-1",
      name: "HLC 1",
      kind: "LIVING",
      hlcTimestamp: db.clock.next(),
      deviceId: db.deviceId,
      deletedAt: null,
    });
    const beforeRestart = db.snapshot();
    const highest = beforeRestart.crdtOplog
      .map((op) => op.hlcTimestamp)
      .concat(beforeRestart.categoryGroups.map((g) => g.hlcTimestamp))
      .sort()
      .at(-1)!;

    db = await open(transport, buildSeedSnapshot());
    const next = db.clock.next();
    expect(next > highest).toBe(true);
    expect(next).toContain("-device-A");
  });

  it("does not resurrect a deleted default category even when seed marker is missing", async () => {
    const transport = new MemorySqliteTransport();
    let db = await open(transport, buildCleanSnapshot());
    await db.categories.remove("cat-groceries");
    expect((await db.categories.list()).some((c) => c.id === "cat-groceries")).toBe(false);
    expect(db.snapshot().categories.find((c) => c.id === "cat-groceries")?.deletedAt).toBeTruthy();

    // Simulate a pre-marker database: tombstones remain authoritative.
    transport.tables.get("syncMetadata")!.delete("schema_seeded_v1");
    db = await open(transport, buildCleanSnapshot());
    expect((await db.categories.list()).some((c) => c.id === "cat-groceries")).toBe(false);
    expect(db.snapshot().categories.find((c) => c.id === "cat-groceries")?.deletedAt).toBeTruthy();
    expect(db.snapshot().syncMetadata.find((m) => m.key === "schema_seeded_v1")?.value).toBe("true");
    expect(db.snapshot().categories.filter((c) => c.id === "cat-dining")).toHaveLength(1);
  });

  it("persists device-local tables with zero crdt_oplog entries", async () => {
    const transport = new MemorySqliteTransport();
    let db = await open(transport, buildCleanSnapshot());
    const oplogBefore = db.snapshot().crdtOplog.length;
    const commitIndex = transport.commits.length;

    await db.localConfig.upsert({
      key: "onchain_rpc_config",
      valueJson: JSON.stringify({ ethereum: "https://rpc.example.com" }),
      updatedAt: "2026-02-01T00:00:00.000Z",
    });
    await db.syncMetadata.upsert({ key: "last_backup", value: "2026-02-01T00:00:00.000Z" });
    await db.marketPrices.upsert({
      symbol: "BTC",
      assetClass: "CRYPTO",
      price: 1_000_000_000,
      currencyCode: "IDR",
      quoteCurrency: "IDR",
      baseCurrency: "IDR",
      priceInBase: 1_000_000_000,
      updatedAt: "2026-02-01T00:00:00.000Z",
      fetchedAt: "2026-02-01T00:00:00.000Z",
      isStale: false,
    });

    expect(db.snapshot().crdtOplog.length).toBe(oplogBefore);
    for (const batch of transport.commits.slice(commitIndex)) {
      expect(batch.some((m) => m.table === "crdtOplog")).toBe(false);
    }

    db = await open(transport, buildCleanSnapshot());
    expect((await db.localConfig.get("onchain_rpc_config"))?.valueJson).toContain("rpc.example.com");
    expect((await db.syncMetadata.get("last_backup"))?.value).toBe("2026-02-01T00:00:00.000Z");
    expect((await db.marketPrices.get("BTC/IDR"))?.price).toBe(1_000_000_000);
    expect(db.snapshot().crdtOplog).toHaveLength(0);
  });

  it("resetWithSeed atomically replaces all tables through resetAll", async () => {
    const transport = new MemorySqliteTransport();
    let db = await open(transport, buildSeedSnapshot());
    await db.categoryGroups.upsert({
      id: "grp-before-reset",
      name: "Before Reset",
      kind: "LIVING",
      hlcTimestamp: db.clock.next(),
      deviceId: db.deviceId,
      deletedAt: null,
    });
    const commitsBefore = transport.commits.length;
    await db.resetWithSeed(buildCleanSnapshot());
    expect(transport.commits.length).toBe(commitsBefore + 1);
    let snap = db.snapshot();
    expect(snap.wallets).toHaveLength(0);
    expect(snap.transactions).toHaveLength(0);
    expect(snap.crdtOplog).toHaveLength(0);
    expect(snap.categoryGroups.some((g) => g.id === "grp-before-reset")).toBe(false);
    expect(snap.syncMetadata.find((m) => m.key === "device_id")?.value).toBe("device-A");
    expect(snap.syncMetadata.find((m) => m.key === "schema_seeded_v1")?.value).toBe("true");

    db = await open(transport, buildCleanSnapshot());
    snap = db.snapshot();
    expect(snap.categories.some((c) => c.id === "cat-groceries")).toBe(true);
    expect(snap.wallets).toHaveLength(0);
  });
});
