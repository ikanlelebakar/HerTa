import { describe, expect, it } from "vitest";
import { buildSeedSnapshot, validateJournalBalance } from "@herta/core-engine";
import { createHlc, createInMemoryDatabase, toCanonicalPayload } from "../src/index";

const fixedNow = () => new Date("2026-02-01T00:00:00.000Z");

function makeDb() {
  return createInMemoryDatabase({ seed: buildSeedSnapshot(), deviceId: "device-A", now: fixedNow });
}

const posting = {
  id: "tx-new",
  date: "2026-02-01",
  type: "EXPENSE",
  amount: 1234,
  currency: "IDR",
  fxRate: 1,
  walletId: "wal-bca",
  categoryId: "cat-groceries",
};

describe("InMemoryRepository", () => {
  it("generates canonical HLC timestamps with an injectable clock", () => {
    const clock = createHlc("device-A", fixedNow);
    expect(clock.next()).toBe("2026-02-01T00:00:00.000Z-000000-device-A");
    expect(clock.next()).toBe("2026-02-01T00:00:00.000Z-000001-device-A");
  });

  it("serializes oplog payloads with snake_case DDL keys", () => {
    const payload = JSON.parse(toCanonicalPayload("transactions", { id: "x", transactionTypeId: "EXPENSE", importHash: "h", deletedAt: null }));
    expect(payload).toHaveProperty("transaction_type_id", "EXPENSE");
    expect(payload).toHaveProperty("import_hash", "h");
    expect(payload).toHaveProperty("deleted_at", null);
  });

  it("posts transaction, journal entries and oplog in one unit of work", async () => {
    const db = makeDb();
    const before = db.snapshot().crdtOplog.length;
    await db.postTransaction(posting);
    const snapshot = db.snapshot();
    expect(snapshot.journalEntries.filter((e) => e.transactionId === "tx-new")).toHaveLength(2);
    expect(validateJournalBalance(snapshot.journalEntries).balanced).toBe(true);
    const ops = snapshot.crdtOplog.slice(before);
    expect(ops.some((o) => o.tableName === "transactions" && o.operation === "UPSERT")).toBe(true);
    expect(ops.some((o) => o.tableName === "journalEntries" && o.operation === "UPSERT")).toBe(true);
  });

  it("tombstones superseded journal entries on an edit", async () => {
    const db = makeDb();
    await db.postTransaction(posting);
    await db.replaceTransaction("tx-new", { ...posting, amount: 2000 });
    const entries = db.snapshot().journalEntries.filter((e) => e.transactionId === "tx-new");
    expect(entries.filter((e) => e.deletedAt === null)).toHaveLength(2);
    expect(entries.filter((e) => e.deletedAt !== null)).toHaveLength(2);
    expect(validateJournalBalance(db.snapshot().journalEntries).balanced).toBe(true);
  });

  it("tombstones the transaction and its entries on delete", async () => {
    const db = makeDb();
    await db.postTransaction(posting);
    await db.deleteTransactions(["tx-new"]);
    const snapshot = db.snapshot();
    expect(snapshot.transactions.find((t) => t.id === "tx-new")?.deletedAt).not.toBeNull();
    expect(snapshot.journalEntries.filter((e) => e.transactionId === "tx-new").every((e) => e.deletedAt !== null)).toBe(true);
    expect(await db.journalEntries.list().then((rows) => rows.filter((e) => e.transactionId === "tx-new"))).toHaveLength(0);
  });

  it("rolls back a failed unit of work entirely", async () => {
    const db = makeDb();
    const before = db.snapshot();
    await expect(db.withTransaction(async (tx) => {
      await tx.transactions.upsert({ ...before.transactions[0], payee: "mutated" });
      throw new Error("fail");
    })).rejects.toThrow("fail");
    const after = db.snapshot();
    expect(after.transactions.find((t) => t.id === before.transactions[0].id)?.payee).toBe(before.transactions[0].payee);
    expect(after.crdtOplog.length).toBe(before.crdtOplog.length);
  });
});
