import { beforeEach, describe, expect, it } from "vitest";
import {
  addMonths,
  budgetAllocationId,
  buildSnapshotIndex,
  computeBudgetTimeline,
} from "@herta/core-engine";
import { useHerTa } from "../src/lib/store";

function monthNow() {
  return new Date().toISOString().slice(0, 7);
}

function allocationsFor(month: string, categoryId: string) {
  return useHerTa.getState().allocations.filter((a) => a.monthKey === month && a.categoryId === categoryId);
}

function budgetFor(month: string) {
  const s = useHerTa.getState();
  return computeBudgetTimeline(
    buildSnapshotIndex({
      walletTypes: s.walletTypes, wallets: s.wallets, transactionTypes: s.transactionTypes,
      categoryGroups: s.categoryGroups, categories: s.categories, transactions: s.transactions, journalEntries: s.journalEntries,
      categorizationRules: s.rules, budgetAllocations: s.allocations, recurringSchedules: s.recurring,
      assets: s.assets, assetLots: s.lots, assetTrades: s.trades, marketPrices: s.prices,
      debtProfiles: s.debts, debtPayoffPlans: [s.payoffPlan], healthCheckupSettings: [s.healthSettings],
      watchWallets: [], appSettings: [], localConfig: [], crdtOplog: [], syncMetadata: [], syncConflicts: [],
    }),
    addMonths(month, -6),
    month,
  ).at(-1)!;
}

describe("Budget Auto-Assign and Move Money", () => {
  beforeEach(async () => {
    await useHerTa.getState().resetAllData();
    await useHerTa.getState().addAccount({
      name: "Krom", group: "Cash & Bank", currency: "IDR",
      openingBalance: 0, includeInZbb: true,
    });
  });

  it("auto-assign covers overspending, skips income and keeps Ready to Assign non-negative", async () => {
    const month = monthNow();
    const date = `${month}-05`;
    const wallet = useHerTa.getState().wallets[0];
    await useHerTa.getState().addTransaction({
      date, type: "INCOME", status: "CLEARED", payee: "Upah", walletId: wallet.id,
      amount: 100_000, currency: "IDR", categoryId: "cat-salary",
    });
    await useHerTa.getState().addTransaction({
      date, type: "EXPENSE", status: "CLEARED", payee: "Belanja", walletId: wallet.id,
      amount: 15_000, currency: "IDR", categoryId: "cat-groceries",
    });

    expect(budgetFor(month).envelopes.find((e) => e.categoryId === "cat-groceries")?.available).toBe(-15_000);

    await useHerTa.getState().autoAssign(month);

    const after = budgetFor(month);
    expect(after.readyToAssign).toBeGreaterThanOrEqual(0);
    expect(after.envelopes.find((e) => e.categoryId === "cat-groceries")?.assigned).toBe(15_000);
    expect(after.envelopes.find((e) => e.categoryId === "cat-groceries")?.available).toBe(0);
    expect(after.envelopes.find((e) => e.categoryId === "cat-salary")?.assigned).toBe(0);
    expect(allocationsFor(month, "cat-groceries")).toHaveLength(1);
    expect(allocationsFor(month, "cat-groceries")[0].id).toBe(budgetAllocationId(month, "cat-groceries"));
  });

  it("moveMoney into the same category after auto-assign updates one canonical allocation", async () => {
    const month = monthNow();
    const date = `${month}-05`;
    const wallet = useHerTa.getState().wallets[0];
    await useHerTa.getState().addTransaction({
      date, type: "INCOME", status: "CLEARED", payee: "Upah", walletId: wallet.id,
      amount: 100_000, currency: "IDR", categoryId: "cat-salary",
    });
    await useHerTa.getState().addTransaction({
      date, type: "EXPENSE", status: "CLEARED", payee: "Belanja", walletId: wallet.id,
      amount: 15_000, currency: "IDR", categoryId: "cat-groceries",
    });

    await useHerTa.getState().autoAssign(month);
    const beforeRta = budgetFor(month).readyToAssign;
    await useHerTa.getState().moveMoney(month, "rta", "cat-groceries", 5_000);

    expect(allocationsFor(month, "cat-groceries")).toHaveLength(1);
    expect(allocationsFor(month, "cat-groceries")[0].assignedAmount).toBe(20_000);
    const after = budgetFor(month);
    expect(after.readyToAssign).toBe(beforeRta - 5_000);
    expect(after.envelopes.find((e) => e.categoryId === "cat-groceries")?.available).toBe(5_000);
  });
});
