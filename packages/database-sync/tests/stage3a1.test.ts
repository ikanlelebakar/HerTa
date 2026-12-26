import { describe, expect, it } from "vitest";
import {
  buildCleanSnapshot,
  buildSeedSnapshot,
  type AppSettings,
  type CrdtOplogEntry,
  type FinanceSnapshot,
  type LocalConfigEntry,
  type MarketPrice,
  type SyncConflict,
  type SyncMetadata,
  type WatchWallet,
} from "@herta/core-engine";
import {
  createHlc,
  createInMemoryDatabase,
  DEVICE_LOCAL_TABLES,
  fromDbRow,
  SCHEMA_MAP,
  toCanonicalPayload,
  toDbRow,
  type TableName,
} from "../src/index";

const stamp = "2026-02-01T00:00:00.000Z-000000-device-A";
const fixedNow = () => new Date("2026-02-01T00:00:00.000Z");

function fullSeed(): FinanceSnapshot {
  const seed = buildSeedSnapshot();
  const watch: WatchWallet = {
    id: "watch-1",
    label: "Main Wallet",
    chain: "ethereum",
    address: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
    linkedWalletId: "wal-bca",
    trackedTokens: [{ symbol: "USDC", name: "USD Coin", address: "0xa0b8", decimals: 6, isCustom: false }],
    lastSyncedAt: "2026-02-01T00:00:00.000Z",
    hlcTimestamp: stamp,
    deviceId: "device-A",
    deletedAt: null,
  };
  const settings: AppSettings = {
    id: "app-settings",
    baseCurrency: "IDR",
    isMultiCurrencyEnabled: true,
    enabledCurrencies: ["IDR", "USD", "EUR"],
    features: { strictZeroBudgeting: true, investments: true, debtPayoff: false, healthCheckup: true },
    assetClasses: [
      { id: "stocks", name: "Stocks", desc: "Equities", icon: "stocks", enabled: true, classes: ["IDX_STOCK", "US_STOCK"] },
    ],
    hlcTimestamp: stamp,
    deviceId: "device-A",
    deletedAt: null,
  };
  const config: LocalConfigEntry = {
    key: "ui_preferences",
    valueJson: JSON.stringify({ locale: "id", themeMode: "dark" }),
    updatedAt: "2026-02-01T00:00:00.000Z",
  };
  const metadata: SyncMetadata = { key: "device_id", value: "device-A" };
  const conflict: SyncConflict = {
    id: "conflict-sample",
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
  const oplog: CrdtOplogEntry = {
    opId: "op-1",
    tableName: "wallets",
    recordId: "wal-bca",
    operation: "UPSERT",
    payloadJson: "{}",
    hlcTimestamp: stamp,
    deviceId: "device-A",
    isSynced: false,
    createdAt: "2026-02-01T00:00:00.000Z",
  };
  seed.watchWallets = [watch];
  seed.appSettings = [settings];
  seed.localConfig = [config];
  seed.crdtOplog = [oplog];
  seed.syncMetadata = [metadata];
  seed.syncConflicts = [conflict];
  return seed;
}

describe("Stage 3A-1 schema coverage", () => {
  it("maps all 23 FinanceSnapshot tables and marks exactly 5 device-local", () => {
    const snapshotKeys = Object.keys(buildCleanSnapshot()).sort();
    expect(snapshotKeys).toHaveLength(23);
    expect(Object.keys(SCHEMA_MAP).sort()).toEqual(snapshotKeys);
    expect([...DEVICE_LOCAL_TABLES].sort()).toEqual([
      "crdtOplog", "localConfig", "marketPrices", "syncConflicts", "syncMetadata",
    ]);
    const crdtTables = snapshotKeys.filter((table) => !DEVICE_LOCAL_TABLES.includes(table as TableName));
    expect(crdtTables).toHaveLength(18);
  });

  it("round-trips every populated table through toDbRow/fromDbRow losslessly", () => {
    const seed = fullSeed();
    const tables = Object.keys(seed) as TableName[];
    let checkedRows = 0;
    for (const table of tables) {
      const rows = seed[table] as unknown as Record<string, unknown>[];
      expect(Array.isArray(rows)).toBe(true);
      expect(rows.length, `table ${table} should have sample rows`).toBeGreaterThan(0);
      for (const row of rows) {
        const dbRow = toDbRow(table, row);
        const restored = fromDbRow<Record<string, unknown>>(table, dbRow);
        expect(restored, `round-trip ${table}`).toEqual(JSON.parse(JSON.stringify(row)));
        checkedRows += 1;
      }
    }
    expect(checkedRows).toBeGreaterThan(40);
  });

  it("uses snake_case DDL columns for new CRDT tables in canonical payloads", () => {
    const seed = fullSeed();
    const watch = JSON.parse(toCanonicalPayload("watchWallets", seed.watchWallets[0]));
    expect(watch).toHaveProperty("hlc_timestamp", stamp);
    expect(watch).toHaveProperty("tracked_tokens_json");
    expect(watch).toHaveProperty("linked_wallet_id", "wal-bca");

    const settings = JSON.parse(toCanonicalPayload("appSettings", seed.appSettings[0]));
    expect(settings).toHaveProperty("base_currency", "IDR");
    expect(settings).toHaveProperty("asset_classes_json");
    expect(settings).toHaveProperty("enabled_currencies_json");

    const group = JSON.parse(toCanonicalPayload("categoryGroups", seed.categoryGroups[0]));
    expect(group).toHaveProperty("hlc_timestamp");
    expect(group).toHaveProperty("device_id");
    expect(group).toHaveProperty("deleted_at");
  });
});

describe("CRDT vs device-local boundary", () => {
  const localPrice = {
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
  } satisfies MarketPrice;

  it("device-local tables never append to crdt_oplog", async () => {
    const db = createInMemoryDatabase({ seed: buildCleanSnapshot(), deviceId: "device-A", now: fixedNow });
    const before = db.snapshot().crdtOplog.length;

    await db.localConfig.upsert({ key: "ui_preferences", valueJson: "{}", updatedAt: "2026-02-01T00:00:00.000Z" });
    await db.syncMetadata.upsert({ key: "device_id", value: "device-A" });
    await db.marketPrices.upsert(localPrice);
    await db.crdtOplog.upsert({
      opId: "op-self",
      tableName: "wallets",
      recordId: "x",
      operation: "UPSERT",
      payloadJson: "{}",
      hlcTimestamp: stamp,
      deviceId: "device-A",
      isSynced: true,
      createdAt: "2026-02-01T00:00:00.000Z",
    });
    await db.localConfig.remove("ui_preferences");

    expect(db.snapshot().crdtOplog.filter((op) => op.opId === "op-self")).toHaveLength(1);
    expect(db.snapshot().crdtOplog.filter((op) => op.tableName === "localConfig" || op.tableName === "syncMetadata" || op.tableName === "marketPrices")).toHaveLength(0);
    expect(db.snapshot().crdtOplog.length).toBe(before + 1);

    // Non-SyncMeta table deletes are hard deletes, not tombstones.
    await db.marketPrices.upsert(localPrice);
    await db.marketPrices.remove("BTC/IDR");
    expect(await db.marketPrices.get("BTC/IDR")).toBeNull();
  });

  it("keys market_price_cache by canonical key and keeps currencies separate", async () => {
    const db = createInMemoryDatabase({ seed: buildCleanSnapshot(), deviceId: "device-A", now: fixedNow });
    await db.marketPrices.upsert(localPrice);
    const stored = await db.marketPrices.get("BTC/IDR");
    expect(stored?.key).toBe("BTC/IDR");
    expect(stored?.symbol).toBe("BTC");

    const usdRow: MarketPrice = { ...localPrice, symbol: "BTC", currencyCode: "USD", quoteCurrency: "USD", baseCurrency: "USD", price: 50000, priceInBase: 50000 };
    await db.marketPrices.upsert(usdRow);
    expect((await db.marketPrices.list()).filter((p) => p.symbol === "BTC")).toHaveLength(2);
    expect((await db.marketPrices.get("BTC/USD"))?.currencyCode).toBe("USD");

    // Explicit key preserved (provider-domain keys stay untouched).
    const keyed: MarketPrice = { ...localPrice, key: "fx:USD/IDR", symbol: "USD", currencyCode: "IDR" };
    await db.marketPrices.upsert(keyed);
    expect((await db.marketPrices.get("fx:USD/IDR"))?.key).toBe("fx:USD/IDR");
  });

  it("CRDT tables (including the 4 new ones) emit canonical oplog entries", async () => {
    const seed = fullSeed();
    const db = createInMemoryDatabase({ seed, deviceId: "device-A", now: fixedNow });
    const before = db.snapshot().crdtOplog.length;

    await db.categoryGroups.upsert({ id: "grp-new", name: "New Group", kind: "LIVING", hlcTimestamp: stamp, deviceId: "device-A", deletedAt: null });
    await db.watchWallets.upsert({ ...seed.watchWallets[0], id: "watch-2", label: "Second" });
    await db.appSettings.upsert({ ...seed.appSettings[0], baseCurrency: "USD" });
    await db.assetLots.upsert({ id: "lot-new", assetId: seed.assets[0].id, quantity: 2, costBasisPerUnit: 1000, openedAt: "2026-02-01T00:00:00.000Z", hlcTimestamp: stamp, deviceId: "device-A", deletedAt: null });

    const added = db.snapshot().crdtOplog.slice(before);
    expect(added.map((op) => op.tableName).sort()).toEqual(["appSettings", "assetLots", "categoryGroups", "watchWallets"]);
    const watchOp = added.find((op) => op.tableName === "watchWallets")!;
    const payload = JSON.parse(watchOp.payloadJson);
    expect(watchOp.recordId).toBe("watch-2");
    expect(payload).toHaveProperty("label", "Second");
    expect(payload).toHaveProperty("tracked_tokens_json");
    // Oplog HLC matches the 6-digit padded format.
    expect(watchOp.hlcTimestamp).toMatch(/^2026-02-01T00:00:00\.000Z-\d{6}-device-A$/);
  });

  it("delete on CRDT SyncMeta tables emits a DELETE tombstone", async () => {
    const db = createInMemoryDatabase({ seed: buildCleanSnapshot(), deviceId: "device-A", now: fixedNow });
    await db.categoryGroups.upsert({ id: "grp-del", name: "Temp", kind: "LIVING", hlcTimestamp: stamp, deviceId: "device-A", deletedAt: null });
    const before = db.snapshot().crdtOplog.length;
    await db.categoryGroups.remove("grp-del");
    const added = db.snapshot().crdtOplog.slice(before);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ tableName: "categoryGroups", recordId: "grp-del", operation: "DELETE" });
    expect((await db.categoryGroups.list()).some((g) => g.id === "grp-del")).toBe(false);
    expect(db.snapshot().categoryGroups.find((g) => g.id === "grp-del")?.deletedAt).not.toBeNull();
  });
});

describe("HLC ordering and receive()", () => {
  it("emits monotonically sortable 6-digit counters within one millisecond", () => {
    const clock = createHlc("device-A", fixedNow);
    let previous = "";
    for (let i = 0; i < 12; i++) {
      const value = clock.next();
      expect(value).toMatch(new RegExp(`^2026-02-01T00:00:00\\.000Z-\\d{6}-device-A$`));
      expect(value > previous).toBe(true);
      previous = value;
    }
    expect(previous).toBe("2026-02-01T00:00:00.000Z-000011-device-A");
  });

  it("resets the counter when physical time advances", () => {
    let ms = Date.parse("2026-02-01T00:00:00.000Z");
    const clock = createHlc("device-A", () => new Date(ms));
    expect(clock.next()).toBe("2026-02-01T00:00:00.000Z-000000-device-A");
    expect(clock.next()).toBe("2026-02-01T00:00:00.000Z-000001-device-A");
    ms += 1;
    expect(clock.next()).toBe("2026-02-01T00:00:00.001Z-000000-device-A");
  });

  it("receive() advances past remote timestamps and keeps local counter monotonic", () => {
    let ms = Date.parse("2026-02-01T00:00:00.000Z");
    const clock = createHlc("device-A", () => new Date(ms));
    expect(clock.next()).toBe("2026-02-01T00:00:00.000Z-000000-device-A");

    // Remote same-ms higher counter wins.
    expect(clock.receive("2026-02-01T00:00:00.000Z-000007-device-B")).toBe("2026-02-01T00:00:00.000Z-000008-device-A");
    expect(clock.next()).toBe("2026-02-01T00:00:00.000Z-000009-device-A");

    // Remote lower same-ms counter does not rewind.
    expect(clock.receive("2026-02-01T00:00:00.000Z-000002-device-B")).toBe("2026-02-01T00:00:00.000Z-000010-device-A");

    // Remote future timestamp pulls the clock forward.
    expect(clock.receive("2026-02-01T00:00:05.000Z-000003-device-B")).toBe("2026-02-01T00:00:05.000Z-000004-device-A");
    expect(clock.next()).toBe("2026-02-01T00:00:05.000Z-000005-device-A");

    // Stale remote timestamps never move the clock backwards.
    expect(clock.receive("2025-12-31T23:59:59.000Z-000099-device-C")).toBe("2026-02-01T00:00:05.000Z-000006-device-A");
    // Invalid timestamps fall back to a normal local tick.
    expect(clock.receive("not-an-hlc")).toBe("2026-02-01T00:00:05.000Z-000007-device-A");
  });
});

describe("unit-of-work batching and nesting", () => {
  it("shares one buffer for nested withTransaction and collects one commit batch", async () => {
    const db = createInMemoryDatabase({ seed: buildCleanSnapshot(), deviceId: "device-A", now: fixedNow });
    const oplogBefore = db.snapshot().crdtOplog.length;

    await db.withTransaction(async (tx) => {
      await tx.categoryGroups.upsert({ id: "grp-outer", name: "Outer", kind: "LIVING", hlcTimestamp: stamp, deviceId: "device-A", deletedAt: null });
      await tx.localConfig.upsert({ key: "outer", valueJson: "{}", updatedAt: "2026-02-01T00:00:00.000Z" });
      await tx.withTransaction(async (inner) => {
        await inner.categoryGroups.upsert({ id: "grp-inner", name: "Inner", kind: "LIVING", hlcTimestamp: stamp, deviceId: "device-A", deletedAt: null });
        await inner.localConfig.upsert({ key: "inner", valueJson: "{}", updatedAt: "2026-02-01T00:00:00.000Z" });
      });
    });

    const snap = db.snapshot();
    expect(snap.categoryGroups.some((g) => g.id === "grp-outer")).toBe(true);
    expect(snap.categoryGroups.some((g) => g.id === "grp-inner")).toBe(true);
    expect(snap.localConfig.some((c) => c.key === "outer")).toBe(true);
    expect(snap.localConfig.some((c) => c.key === "inner")).toBe(true);

    const batch = db.lastCommitBatch();
    expect(batch).not.toBeNull();
    expect(batch!.mutations.map((m) => `${m.table}:${m.recordId}`)).toEqual([
      "categoryGroups:grp-outer",
      "localConfig:outer",
      "categoryGroups:grp-inner",
      "localConfig:inner",
    ]);
    expect(batch!.mutations[0].row).toHaveProperty("hlc_timestamp", stamp);
    expect(batch!.oplog.map((op) => op.recordId)).toEqual(["grp-outer", "grp-inner"]);
    expect(db.snapshot().crdtOplog.length).toBe(oplogBefore + 2);
  });

  it("rolls back every staged write and oplog entry when a nested error propagates", async () => {
    const db = createInMemoryDatabase({ seed: buildSeedSnapshot(), deviceId: "device-A", now: fixedNow });
    const before = db.snapshot();

    await expect(db.withTransaction(async (tx) => {
      await tx.localConfig.upsert({ key: "temp", valueJson: "{}", updatedAt: "2026-02-01T00:00:00.000Z" });
      await tx.categoryGroups.upsert({ id: "grp-temp", name: "Temp", kind: "LIVING", hlcTimestamp: stamp, deviceId: "device-A", deletedAt: null });
      await tx.withTransaction(async (inner) => {
        await inner.postTransaction({
          id: "tx-inner",
          date: "2026-02-01",
          type: "EXPENSE",
          amount: 5000,
          currency: "IDR",
          fxRate: 1,
          walletId: before.wallets[0].id,
          categoryId: "cat-groceries",
        });
        throw new Error("inner boom");
      });
    })).rejects.toThrow("inner boom");

    const after = db.snapshot();
    expect(after.localConfig.some((c) => c.key === "temp")).toBe(false);
    expect(after.categoryGroups.some((g) => g.id === "grp-temp")).toBe(false);
    expect(after.transactions.some((t) => t.id === "tx-inner")).toBe(false);
    expect(after.journalEntries.some((e) => e.transactionId === "tx-inner")).toBe(false);
    expect(after.crdtOplog.length).toBe(before.crdtOplog.length);
  });

  it("postTransaction preserves UI metadata, including scaled splits and replaceTransaction edits", async () => {
    const db = createInMemoryDatabase({ seed: buildSeedSnapshot(), deviceId: "device-A", now: fixedNow });
    const walletId = db.snapshot().wallets[0].id;
    await db.postTransaction({
      id: "tx-meta",
      date: "2026-02-01",
      type: "EXPENSE",
      amount: 10,
      currency: "USD",
      fxRate: 16000,
      nativeAmount: 10,
      walletId,
      splits: [{ id: "s1", categoryId: "cat-groceries", amount: 10 }],
      payee: "Store",
    });
    let row = db.snapshot().transactions.find((t) => t.id === "tx-meta")!;
    expect(row.amount).toBe(160_000);
    expect(row.nativeAmount).toBe(10);
    expect(row.currency).toBe("USD");
    expect(row.fxRate).toBe(16000);
    expect(row.splits?.[0].amount).toBe(160_000);

    await db.replaceTransaction("tx-meta", {
      id: "tx-meta",
      date: "2026-02-02",
      type: "EXPENSE",
      amount: 20,
      currency: "USD",
      fxRate: 16000,
      nativeAmount: 20,
      walletId,
      splits: [{ id: "s1", categoryId: "cat-groceries", amount: 20 }],
      payee: "Store 2",
    });
    row = db.snapshot().transactions.find((t) => t.id === "tx-meta")!;
    expect(row.amount).toBe(320_000);
    expect(row.nativeAmount).toBe(20);
    expect(row.splits?.[0].amount).toBe(320_000);
  });
});
