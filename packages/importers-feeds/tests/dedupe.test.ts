import { describe, expect, it } from "vitest";
import { computeImportHash, normalizeDescription } from "@herta/core-engine";
import { dedupeRows, liveImportHashes, type StatementRow } from "../src/dedupe";
import { buildImportedRows } from "../src/import-rows";

function row(overrides: Partial<StatementRow> = {}): StatementRow {
  return {
    rowIndex: 1,
    date: "2026-12-05",
    description: "QRIS KOPI KENANGAN",
    normalizedDescription: normalizeDescription("QRIS KOPI KENANGAN"),
    signedMinorAmount: -25000,
    ...overrides,
  };
}

describe("dedupeRows", () => {
  it("gives same-day identical rows distinct #1/#2 hashes and re-import detects them", async () => {
    const rows = [row(), row()];
    const first = await dedupeRows(rows, "wal-bca");
    expect(first.map((r) => r.occurrence)).toEqual(["#1", "#2"]);
    expect(first[0].hash).not.toBe(first[1].hash);
    expect(first.every((r) => r.status === "NEW")).toBe(true);

    const second = await dedupeRows(rows, "wal-bca", liveImportHashes(first.map((r) => ({ importHash: r.hash }))));
    expect(second.map((r) => r.status)).toEqual(["DUPLICATE_IN_LEDGER", "DUPLICATE_IN_LEDGER"]);
  });

  it("uses the bank reference instead of an occurrence tag when present", async () => {
    const result = await dedupeRows([row({ reference: "TRX-9981" }), row({ reference: "TRX-9981" })], "wal-bca");
    expect(result[0].hash).toBe(result[1].hash);
    expect(result.map((r) => r.status)).toEqual(["NEW", "DUPLICATE_IN_FILE"]);
  });

  it("ignores tombstoned transactions when collecting ledger hashes", () => {
    const hashes = liveImportHashes([
      { importHash: "keep", deletedAt: null },
      { importHash: "gone", deletedAt: "2026-12-06" },
    ]);
    expect([...hashes]).toEqual(["keep"]);
  });

  it("projects categorized UI rows with import hashes", async () => {
    const deduped = await dedupeRows([row()], "wal-bca");
    const rows = buildImportedRows({
      deduped,
      rules: [{
        id: "r1", hlcTimestamp: "t", deviceId: "d", deletedAt: null,
        matchType: "CONTAINS", priority: 1, pattern: "KOPI",
        keywordPattern: "KOPI", categoryId: "cat-coffee", targetCategoryId: "cat-coffee",
      }],
      walletId: "wal-bca",
      currency: "IDR",
    });
    expect(rows[0]).toMatchObject({
      amount: 25000,
      inflow: false,
      accepted: true,
      status: "NEW",
      suggestedCategoryId: "cat-coffee",
      matchedRuleId: "r1",
      transactionTypeId: "EXPENSE",
    });
    expect(rows[0].importHash).toBe(deduped[0].hash);
    expect(await computeImportHash({
      walletId: "wal-bca", date: "2026-12-05", signedMinorAmount: -25000,
      normalizedDescription: "qris kopi kenangan", referenceOrOccurrence: "#1",
    })).toBe(rows[0].importHash);
  });
});
