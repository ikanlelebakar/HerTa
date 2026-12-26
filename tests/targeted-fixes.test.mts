import { describe, expect, it } from "vitest";
import {
  buildCleanSnapshot,
  buildSnapshotIndex,
  createWalletRecord,
  dataSpanMonths,
  resolveDefaultTimeframe,
  type Timeframe,
} from "../packages/core-engine/src/index";
import { createInMemoryDatabase } from "../packages/database-sync/src/index";

const ALL_OPTIONS: Timeframe[] = ["1M", "3M", "6M", "1Y", "ALL"];

describe("clean-slate credit card envelopes", () => {
  it("ships zero system-managed envelopes until a liability wallet is created", async () => {
    const clean = buildCleanSnapshot();
    expect(clean.wallets).toHaveLength(0);
    expect(clean.categories.filter((c) => c.isSystemManaged)).toHaveLength(0);
    expect(clean.categories.some((c) => c.id === "cat-cc-bill")).toBe(false);

    const db = createInMemoryDatabase({ seed: buildCleanSnapshot(), deviceId: "test" });
    expect(db.snapshot().categories.filter((c) => c.isSystemManaged)).toHaveLength(0);

    await db.createWallet({ id: "wal-cc", name: "Visa", typeId: "wt-credit-card", currency: "IDR", initialBalance: 0 });
    const envelopes = db.snapshot().categories.filter((c) => c.isSystemManaged);
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0].linkedWalletId).toBe("wal-cc");
  });

  it("does not create an envelope for an asset wallet", () => {
    const created = createWalletRecord(buildSnapshotIndex(buildCleanSnapshot()), {
      id: "wal-bank", name: "Bank", typeId: "wt-bank", currency: "IDR", initialBalance: 0,
    }, { hlcTimestamp: "2026-01-01T00:00:00.000Z-0000-test", deviceId: "test" });
    expect(created.envelope).toBeNull();
  });
});

describe("adaptive default timeframe", () => {
  it("derives the span from the earliest record to the active month", () => {
    expect(dataSpanMonths(null, "2026-01")).toBe(0);
    expect(dataSpanMonths("2025-11-14", "2026-01")).toBe(2);
    expect(dataSpanMonths("2025-01", "2026-01")).toBe(12);
  });

  it("selects progressively larger windows as data grows", () => {
    expect(resolveDefaultTimeframe(ALL_OPTIONS, 0)).toBe("1M");
    expect(resolveDefaultTimeframe(ALL_OPTIONS, 1)).toBe("1M");
    expect(resolveDefaultTimeframe(ALL_OPTIONS, 2)).toBe("3M");
    expect(resolveDefaultTimeframe(ALL_OPTIONS, 3)).toBe("3M");
    expect(resolveDefaultTimeframe(ALL_OPTIONS, 4)).toBe("6M");
    expect(resolveDefaultTimeframe(ALL_OPTIONS, 6)).toBe("6M");
    expect(resolveDefaultTimeframe(ALL_OPTIONS, 7)).toBe("1Y");
    expect(resolveDefaultTimeframe(ALL_OPTIONS, 24)).toBe("1Y");
  });

  it("respects each chart's available options", () => {
    expect(resolveDefaultTimeframe(["3M", "6M", "1Y", "ALL"], 0)).toBe("3M");
    expect(resolveDefaultTimeframe(["3M", "6M", "1Y", "ALL"], 4)).toBe("6M");
    expect(resolveDefaultTimeframe(["1M", "6M", "1Y"], 2)).toBe("1M");
    expect(resolveDefaultTimeframe(["1M", "6M", "1Y"], 4)).toBe("6M");
  });

  it("never auto-selects ALL", () => {
    for (let span = 0; span <= 120; span++) {
      expect(resolveDefaultTimeframe(ALL_OPTIONS, span)).not.toBe("ALL");
    }
  });
});
