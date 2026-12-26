import { beforeEach, describe, expect, it } from "vitest";
import {
  addMonths,
  buildSnapshotIndex,
  computeBudgetTimeline,
  computePortfolio,
  validateJournalBalance,
  walletBalancesByStatus,
  walletBaseBalance,
  type FinanceSnapshot,
} from "@herta/core-engine";
import { useHerTa } from "../src/lib/store";

function snapshot(): FinanceSnapshot {
  const s = useHerTa.getState();
  return {
    walletTypes: s.walletTypes,
    wallets: s.wallets,
    transactionTypes: s.transactionTypes,
    categoryGroups: s.categoryGroups,
    categories: s.categories,
    transactions: s.transactions,
    journalEntries: s.journalEntries,
    categorizationRules: s.rules,
    budgetAllocations: s.allocations,
    recurringSchedules: s.recurring,
    assets: s.assets,
    assetLots: s.lots,
    assetTrades: s.trades,
    marketPrices: s.prices,
    debtProfiles: s.debts,
    debtPayoffPlans: [s.payoffPlan],
    healthCheckupSettings: [s.healthSettings],
    watchWallets: [],
    appSettings: [],
    localConfig: [],
    crdtOplog: [],
    syncMetadata: [],
    syncConflicts: [],
  };
}

describe("New Transaction cross-page propagation", () => {
  beforeEach(async () => {
    await useHerTa.getState().resetAllData();
  });

  it("posts a balanced ledger for income and expense created through the store", async () => {
    await useHerTa.getState().addAccount({
      name: "Krom", group: "Cash & Bank", currency: "IDR",
      openingBalance: 0, includeInZbb: true,
    });
    const wallet = useHerTa.getState().wallets.find((w) => w.name === "Krom")!;

    await useHerTa.getState().addTransaction({
      date: "2026-12-01", type: "INCOME", status: "CLEARED", payee: "Upah Bunda",
      walletId: wallet.id, amount: 2_000_000, currency: "IDR", categoryId: "cat-salary",
    });
    await useHerTa.getState().addTransaction({
      date: "2026-12-02", type: "EXPENSE", status: "CLEARED", payee: "Mie ayam",
      walletId: wallet.id, amount: 10_000, currency: "IDR", categoryId: "cat-groceries",
    });

    const state = useHerTa.getState();
    expect(state.transactions).toHaveLength(2);
    expect(state.journalEntries.length).toBeGreaterThanOrEqual(4);
    expect(validateJournalBalance(state.journalEntries).balanced).toBe(true);
    for (const entry of state.journalEntries) {
      expect(entry.hlcTimestamp).toBeTruthy();
      expect(entry.deviceId).toBeTruthy();
      expect(entry.deletedAt).toBeNull();
    }
  });

  it("derives ready-to-assign, negative envelope activity and wallet balance from the same ledger", async () => {
    await useHerTa.getState().addAccount({
      name: "Krom", group: "Cash & Bank", currency: "IDR",
      openingBalance: 0, includeInZbb: true,
    });
    const wallet = useHerTa.getState().wallets.find((w) => w.name === "Krom")!;
    await useHerTa.getState().addTransaction({
      date: "2026-12-01", type: "INCOME", status: "CLEARED", payee: "Upah Bunda",
      walletId: wallet.id, amount: 2_000_000, currency: "IDR", categoryId: "cat-salary",
    });
    await useHerTa.getState().addTransaction({
      date: "2026-12-02", type: "EXPENSE", status: "CLEARED", payee: "Mie ayam",
      walletId: wallet.id, amount: 10_000, currency: "IDR", categoryId: "cat-groceries",
    });

    const index = buildSnapshotIndex(snapshot());
    expect(walletBaseBalance(index, wallet.id)).toBe(1_990_000);
    expect(walletBalancesByStatus(index, wallet.id)).toEqual({
      balance: 1_990_000,
      cleared: 1_990_000,
      uncleared: 0,
    });

    const month = "2026-12";
    const budget = computeBudgetTimeline(index, addMonths(month, -1), month).at(-1)!;
    expect(budget.readyToAssign).toBe(2_000_000);
    expect(budget.envelopes.find((e) => e.categoryId === "cat-groceries")).toMatchObject({
      activity: -10_000,
      available: -10_000,
    });
  });

  it("posts cross-pool transfer with envelope and intra-ZBB transfer without envelope through the store", async () => {
    await useHerTa.getState().addAccount({
      name: "BRI", group: "Cash & Bank", currency: "IDR",
      openingBalance: 0, includeInZbb: true,
    });
    await useHerTa.getState().addAccount({
      name: "Krom", group: "Cash & Bank", currency: "IDR",
      openingBalance: 0, includeInZbb: true,
    });
    await useHerTa.getState().addAccount({
      name: "Stockbit", group: "Investment Cash", currency: "IDR",
      openingBalance: 0, includeInZbb: false,
    });

    const bri = useHerTa.getState().wallets.find((w) => w.name === "BRI")!;
    const krom = useHerTa.getState().wallets.find((w) => w.name === "Krom")!;
    const stockbit = useHerTa.getState().wallets.find((w) => w.name === "Stockbit")!;

    await useHerTa.getState().addTransaction({
      date: "2026-12-01", type: "INCOME", status: "CLEARED", payee: "Salary",
      walletId: bri.id, amount: 2_000_000, currency: "IDR", categoryId: "cat-salary",
    });
    await useHerTa.getState().setAssigned("2026-12", "cat-investments", 500_000);

    // Cross-pool ZBB -> non-ZBB without envelope must fail.
    await expect(useHerTa.getState().addTransaction({
      date: "2026-12-02", type: "TRANSFER", status: "CLEARED", payee: "Top up",
      walletId: bri.id, toWalletId: stockbit.id, amount: 400_000, currency: "IDR",
    })).rejects.toThrow(/envelope category/i);

    // Cross-pool ZBB -> non-ZBB with envelope succeeds and updates both wallets + envelope.
    await useHerTa.getState().addTransaction({
      date: "2026-12-02", type: "TRANSFER", status: "CLEARED", payee: "Top up Stockbit",
      walletId: bri.id, toWalletId: stockbit.id, amount: 400_000, currency: "IDR", categoryId: "cat-investments",
    });

    const midIndex = buildSnapshotIndex(snapshot());
    const rtaBeforeIntra = computeBudgetTimeline(midIndex, "2026-11", "2026-12").at(-1)!.readyToAssign;

    // Intra-ZBB without envelope succeeds and leaves Ready to Assign unchanged.
    await useHerTa.getState().addTransaction({
      date: "2026-12-03", type: "TRANSFER", status: "CLEARED", payee: "Move to Krom",
      walletId: bri.id, toWalletId: krom.id, amount: 300_000, currency: "IDR",
    });

    const finalState = useHerTa.getState();
    expect(validateJournalBalance(finalState.journalEntries).balanced).toBe(true);
    const index = buildSnapshotIndex(snapshot());
    expect(walletBaseBalance(index, bri.id)).toBe(1_300_000);
    expect(walletBaseBalance(index, stockbit.id)).toBe(400_000);
    expect(walletBaseBalance(index, krom.id)).toBe(300_000);

    const budget = computeBudgetTimeline(index, "2026-11", "2026-12").at(-1)!;
    expect(budget.readyToAssign).toBe(rtaBeforeIntra);
    expect(budget.envelopes.find((e) => e.categoryId === "cat-investments")).toMatchObject({
      activity: -400_000,
      available: 100_000,
    });
  });

  it("records IDX lot shares and fractional BTC trades with balanced 3-line realized PnL", async () => {
    await useHerTa.getState().addAccount({
      name: "Stockbit", group: "Investment Cash", currency: "IDR",
      openingBalance: 5_000_000, includeInZbb: false,
    });
    const stockbit = useHerTa.getState().wallets.find((w) => w.name === "Stockbit")!;

    const bbri = await useHerTa.getState().addAsset({
      symbol: "BBRI.JK", name: "Bank Rakyat Indonesia", assetClass: "IDX_STOCK", currencyCode: "IDR", walletId: stockbit.id,
    });
    await useHerTa.getState().recordTrade({
      assetId: bbri.id, side: "BUY", quantity: 100, pricePerUnit: 4_000, fee: 0, date: "2026-12-05", cashWalletId: stockbit.id,
    });

    const btc = await useHerTa.getState().addAsset({
      symbol: "BTC", name: "Bitcoin", assetClass: "CRYPTO", currencyCode: "IDR", walletId: stockbit.id,
    });
    await useHerTa.getState().recordTrade({
      assetId: btc.id, side: "BUY", quantity: 0.002, pricePerUnit: 500_000_000, fee: 0, date: "2026-12-05", cashWalletId: stockbit.id,
    });

    // Reject selling more than held.
    await expect(useHerTa.getState().recordTrade({
      assetId: btc.id, side: "SELL", quantity: 0.003, pricePerUnit: 600_000_000, fee: 0, date: "2026-12-06", cashWalletId: stockbit.id,
    })).rejects.toThrow(/exceeds held position/i);

    // Partial fractional sell emits 3 balanced journal lines and computes realized PnL.
    await useHerTa.getState().recordTrade({
      assetId: btc.id, side: "SELL", quantity: 0.001, pricePerUnit: 600_000_000, fee: 5_000, date: "2026-12-06", cashWalletId: stockbit.id,
    });

    const state = useHerTa.getState();
    expect(validateJournalBalance(state.journalEntries).balanced).toBe(true);
    const sellTx = state.transactions.find((tx) => tx.type === "INVESTMENT_SELL")!;
    const sellEntries = state.journalEntries.filter((e) => e.transactionId === sellTx.id);
    expect(sellEntries).toHaveLength(3);

    const portfolio = computePortfolio(buildSnapshotIndex(snapshot()));
    const bbriHolding = portfolio.holdings.find((h) => h.asset.id === bbri.id)!;
    expect(bbriHolding.quantity).toBe(100);
    expect(bbriHolding.costBasis).toBe(400_000);
    expect(bbriHolding.marketValue).toBe(400_000);

    const btcHolding = portfolio.holdings.find((h) => h.asset.id === btc.id)!;
    expect(btcHolding.quantity).toBeCloseTo(0.001, 10);
    expect(btcHolding.realizedPnL).toBe(95_000);
  });
});
