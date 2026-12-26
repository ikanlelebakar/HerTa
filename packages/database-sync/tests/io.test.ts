import { describe, expect, it } from "vitest";
import { buildCleanSnapshot, validateJournalBalance } from "@herta/core-engine";
import { createInMemoryDatabase } from "../src/index";

const fixedNow = () => new Date("2026-02-01T00:00:00.000Z");

function makeDb() {
  return createInMemoryDatabase({ seed: buildCleanSnapshot(), deviceId: "device-A", now: fixedNow });
}

describe("repository write boundary", () => {
  it("creates a liability wallet and its system-managed bill envelope in one unit of work", async () => {
    const db = makeDb();
    const { wallet, envelope } = await db.createWallet({
      id: "wal-cc",
      name: "Visa",
      typeId: "wt-credit-card",
      currency: "IDR",
      initialBalance: 1_500_000,
    });

    expect(wallet.initialBalance).toBe(-1_500_000);
    expect(envelope?.isSystemManaged).toBe(true);
    expect(envelope?.linkedWalletId).toBe("wal-cc");

    const snapshot = db.snapshot();
    expect(snapshot.wallets.map((w) => w.id)).toContain("wal-cc");
    expect(snapshot.categories.some((c) => c.linkedWalletId === "wal-cc")).toBe(true);
    expect(snapshot.crdtOplog.some((o) => o.tableName === "wallets" && o.operation === "UPSERT")).toBe(true);
    expect(snapshot.crdtOplog.some((o) => o.tableName === "categories" && o.operation === "UPSERT")).toBe(true);
  });

  it("discards the wallet when the paired envelope write fails", async () => {
    const db = makeDb();
    await expect(db.withTransaction(async (tx) => {
      await tx.wallets.upsert({
        id: "wal-x", typeId: "wt-bank", name: "X", institution: "X", currency: "IDR",
        initialBalance: 0, openingBalance: 0, includeInNetWorth: true, includeInZbb: true,
        liquidityTier: "LIQUID", isEmergencyFund: false, isArchived: false, archived: false,
        hlcTimestamp: db.clock.next(), deviceId: db.deviceId, deletedAt: null,
      });
      throw new Error("boom");
    })).rejects.toThrow("boom");
    expect(db.snapshot().wallets).toHaveLength(0);
  });

  it("rejects an invalid posting before any row is written", async () => {
    const db = makeDb();
    await db.createWallet({ id: "wal-bank", name: "BCA", typeId: "wt-bank", currency: "IDR", initialBalance: 0 });
    const before = db.snapshot();

    await expect(db.postTransaction({
      id: "tx-bad", date: "2026-02-01", type: "EXPENSE", amount: 0, currency: "IDR", fxRate: 1,
      walletId: "wal-bank", categoryId: "cat-groceries",
    })).rejects.toThrow();

    const after = db.snapshot();
    expect(after.transactions).toHaveLength(before.transactions.length);
    expect(after.journalEntries).toHaveLength(before.journalEntries.length);
    expect(after.crdtOplog).toHaveLength(before.crdtOplog.length);
  });

  it("keeps a manual price override out of the ledger and the CRDT oplog", async () => {
    const db = makeDb();
    await db.createWallet({ id: "wal-bank", name: "BCA", typeId: "wt-bank", currency: "IDR", initialBalance: 0 });
    await db.assets.upsert({
      id: "ast-gold", symbol: "XAU_IDR", name: "Antam Gold", assetClass: "GOLD", currencyCode: "IDR",
      hlcTimestamp: db.clock.next(), deviceId: db.deviceId, deletedAt: null,
    });
    const before = db.snapshot();

    await db.marketPrices.upsert({
      symbol: "XAU_IDR", price: 1_800_000, manualOverridePrice: 1_950_000,
      currencyCode: "IDR", updatedAt: "2026-02-01T00:00:00.000Z",
    });

    const after = db.snapshot();
    expect(after.journalEntries).toHaveLength(before.journalEntries.length);
    expect(after.crdtOplog).toHaveLength(before.crdtOplog.length);
    expect(after.marketPrices[0].manualOverridePrice).toBe(1_950_000);
  });

  it("balances every posted transaction and tombstones it on delete", async () => {
    const db = makeDb();
    await db.createWallet({ id: "wal-bank", name: "BCA", typeId: "wt-bank", currency: "IDR", initialBalance: 1_000_000 });
    await db.postTransaction({
      id: "tx-1", date: "2026-02-01", type: "EXPENSE", amount: 250_000, currency: "IDR", fxRate: 1,
      walletId: "wal-bank", categoryId: "cat-groceries",
    });
    expect(validateJournalBalance(db.snapshot().journalEntries).balanced).toBe(true);

    await db.deleteTransactions(["tx-1"]);
    const snapshot = db.snapshot();
    expect(snapshot.transactions.find((t) => t.id === "tx-1")?.deletedAt).not.toBeNull();
    expect(validateJournalBalance(snapshot.journalEntries).balanced).toBe(true);
  });
});
