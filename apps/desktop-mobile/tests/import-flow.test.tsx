import { describe, expect, it } from "vitest";
import {
  addMonths,
  buildSeedSnapshot,
  buildSnapshotIndex,
  computeBudgetTimeline,
  validateJournalBalance,
  walletBaseBalance,
  type CategorizationRule,
  type ImportedRow,
} from "@herta/core-engine";
import { createInMemoryDatabase } from "@herta/database-sync";
import {
  buildImportedRows,
  dedupeRows,
  liveImportHashes,
  parseStatement,
} from "@herta/importers-feeds";

const BCA_CSV = [
  "Tanggal,Keterangan,Cabang,Jumlah,CR/DB,Saldo",
  "05/12/2026,QRIS KOPI KENANGAN,JKT,-25.000,DB,1.225.000",
  "05/12/2026,QRIS KOPI KENANGAN,JKT,-25.000,DB,1.200.000",
  "04/12/2026,GAJI BULANAN,JKT,Rp 5.000.000,CR,6.200.000",
].join("\r\n");

const rule: CategorizationRule = {
  id: "rule-kopi", hlcTimestamp: "t", deviceId: "d", deletedAt: null,
  matchType: "CONTAINS", priority: 1, pattern: "KOPI", keywordPattern: "KOPI",
  categoryId: "cat-dining", targetCategoryId: "cat-dining",
};

async function importRows(walletId: string) {
  const parsed = await parseStatement({ content: BCA_CSV, filename: "mutasi-bca.csv", walletId });
  const deduped = await dedupeRows(parsed.rows, walletId, liveImportHashes([]));
  return buildImportedRows({ deduped, rules: [rule], walletId, currency: "IDR" });
}

function post(db: ReturnType<typeof createInMemoryDatabase>, row: ImportedRow, walletId: string, categoryId?: string) {
  return db.postTransaction({
    id: `tx-${row.importHash?.slice(0, 10)}`,
    date: row.date,
    type: row.transactionTypeId ?? (row.inflow ? "INCOME" : "EXPENSE"),
    amount: row.amount,
    currency: "IDR",
    fxRate: 1,
    nativeAmount: row.amount,
    walletId,
    categoryId,
    payee: row.payee,
    importHash: row.importHash,
  });
}

describe("statement import ledger integration", () => {
  it("commits same-day identical rows as two balanced transactions", async () => {
    const db = createInMemoryDatabase({ seed: buildSeedSnapshot() });
    const rows = await importRows("wal-bca");
    expect(rows).toHaveLength(3);
    expect(rows.filter((r) => r.status === "NEW")).toHaveLength(3);
    expect(rows[0].importHash).not.toBe(rows[1].importHash);

    const before = walletBaseBalance(buildSnapshotIndex(db.snapshot()), "wal-bca");
    for (const row of rows) {
      expect(row.suggestedCategoryId ?? (row.inflow ? "cat-income" : "cat-dining")).toBeTruthy();
      await post(db, row, "wal-bca", row.suggestedCategoryId ?? (row.inflow ? "cat-income" : undefined));
    }

    const snapshot = db.snapshot();
    expect(validateJournalBalance(snapshot.journalEntries).balanced).toBe(true);
    expect(snapshot.transactions.filter((t) => !t.deletedAt && t.importHash).length).toBe(3);
    const expected = before - 25_000 - 25_000 + 5_000_000;
    expect(walletBaseBalance(buildSnapshotIndex(snapshot), "wal-bca")).toBe(expected);
  });

  it("reserves a CC bill envelope when importing a categorized liability spend", async () => {
    const db = createInMemoryDatabase({ seed: buildSeedSnapshot() });
    const rows = await importRows("wal-bca-cc");
    const spend = rows.find((r) => !r.inflow)!;
    const before = walletBaseBalance(buildSnapshotIndex(db.snapshot()), "wal-bca-cc");
    await db.budgetAllocations.upsert({
      id: "ba-import-cc", monthKey: "2026-12", categoryId: "cat-dining",
      assignedAmount: 100_000, rolloverEnabled: true,
      hlcTimestamp: "t", deviceId: "d", deletedAt: null,
    });

    await post(db, spend, "wal-bca-cc", "cat-dining");

    const snapshot = db.snapshot();
    expect(validateJournalBalance(snapshot.journalEntries).balanced).toBe(true);
    expect(walletBaseBalance(buildSnapshotIndex(snapshot), "wal-bca-cc")).toBe(before - 25_000);

    const month = spend.date.slice(0, 7);
    const computed = computeBudgetTimeline(buildSnapshotIndex(snapshot), addMonths(month, -1), month).at(-1)!;
    const ccEnvelope = computed.ccBill;
    expect(ccEnvelope.ccReserved).toBeGreaterThanOrEqual(25_000);
    expect(computed.envelopes.find((e) => e.categoryId === "cat-dining")?.ccReserved).toBeGreaterThan(0);
  });

  it("enforces envelope requirement on cross-pool transfer imports", async () => {
    const db = createInMemoryDatabase({ seed: buildSeedSnapshot() });
    const request = {
      id: "tx-xpool", date: "2026-12-05", type: "TRANSFER", amount: 50_000,
      currency: "IDR", fxRate: 1, walletId: "wal-bca", toWalletId: "wal-bibit",
      payee: "Invest",
    };
    await expect(db.postTransaction(request)).rejects.toThrow(/envelope/i);
    const posted = await db.postTransaction({ ...request, categoryId: "cat-japan" });
    expect(validateJournalBalance([...posted.journalEntries]).balanced).toBe(true);
  });
});

