import { describe, expect, it } from "vitest";
import type {
  AssetTrade,
  BudgetAllocation,
  Category,
  FinanceSnapshot,
  JournalEntry,
  PostingInput,
  Transaction,
  Wallet,
  WalletType,
} from "../src/index";
import {
  buildSeedSnapshot,
  buildSnapshotIndex,
  computeBudgetTimeline,
  computeHealthRatios,
  computePortfolio,
  isLiability,
  postAssetTrade,
  postTransaction,
  priceOf,
  rolloverFor,
  sellAccounting,
  simulatePayoff,
  validateJournalBalance,
  validateTransfer,
  walletBalance,
  type FinanceSnapshotIndex,
} from "../src/index";

let seq = 0;
const ctx = () => ({ hlcTimestamp: `2026-01-01T00:00:00.000Z-${String(++seq).padStart(4, "0")}-test`, deviceId: "test" });

const walletTypes: WalletType[] = [
  { id: "wt-bank", name: "Bank", accountingNature: "ASSET", sortOrder: 1, isArchived: false, ...ctx() },
  { id: "wt-cc", name: "Credit Card", accountingNature: "LIABILITY", sortOrder: 2, isArchived: false, ...ctx() },
];

function wallet(id: string, typeId: string, initialBalance: number, includeInZbb: boolean): Wallet {
  return {
    id, typeId, name: id, institution: id, currency: "IDR", initialBalance, openingBalance: initialBalance,
    currencyCode: "IDR", includeInNetWorth: true, includeInZbb, liquidityTier: typeId === "wt-cc" ? "ILLIQUID" : "LIQUID",
    isEmergencyFund: false, isArchived: false, archived: false, ...ctx(),
  } as Wallet;
}

const cat = (id: string, cashflowClass: Category["cashflowClass"], rollover = false): Category => ({
  id, name: id, categoryGroup: "g", groupId: "g", defaultFlow: "OUTFLOW", cashflowClass,
  isSystemManaged: false, isEmergencyFund: false, isArchived: false, archived: false,
  monthlyTarget: 0, rollover, isIncludedInPlanner: true as never, ...ctx(),
} as Category);

function fixture(): FinanceSnapshot {
  return {
    walletTypes,
    transactionTypes: [
      { id: "INCOME", name: "Income", flowBehavior: "INFLOW", requiresCategory: true, isArchived: false, ...ctx() },
      { id: "EXPENSE", name: "Expense", flowBehavior: "OUTFLOW", requiresCategory: true, isArchived: false, ...ctx() },
      { id: "TRANSFER", name: "Transfer", flowBehavior: "TRANSFER", requiresCategory: false, isArchived: false, ...ctx() },
      { id: "CREDIT_CARD_PAYMENT", name: "CC Payment", flowBehavior: "DEBT_REPAY", requiresCategory: false, isArchived: false, ...ctx() },
    ],
    wallets: [wallet("bank", "wt-bank", 1_000_000, true), wallet("broker", "wt-bank", 0, false), wallet("cc", "wt-cc", -100_000, false)],
    categories: [
      cat("groceries", "ESSENTIAL_EXPENSE", true),
      cat("dining", "DISCRETIONARY_EXPENSE", false),
      cat("income", "INCOME"),
      { ...cat("cc-bill", "DEBT_SERVICE", true), isSystemManaged: true, linkedWalletId: "cc" },
    ],
    transactions: [], journalEntries: [], categorizationRules: [], budgetAllocations: [],
    recurringSchedules: [], assets: [], assetLots: [], assetTrades: [], marketPrices: [],
    debtProfiles: [], debtPayoffPlans: [], healthCheckupSettings: [], crdtOplog: [], syncMetadata: [], syncConflicts: [],
  };
}

function post(snapshot: FinanceSnapshot, input: Omit<PostingInput, "id"> & { id?: string }): FinanceSnapshot {
  const index = buildSnapshotIndex(snapshot);
  const posted = postTransaction(index, { ...input, id: input.id ?? `tx-${++seq}` }, ctx());
  return {
    ...snapshot,
    transactions: [...snapshot.transactions, posted.transaction],
    journalEntries: [...snapshot.journalEntries, ...posted.journalEntries],
  };
}

const baseInput = { date: "2026-01-15", currency: "IDR", fxRate: 1, type: "EXPENSE" } as const;

describe("double-entry posting", () => {
  it("balances a multi-currency income with a ±1 FX residue on the balancing leg", () => {
    const snapshot = post(fixture(), { ...baseInput, type: "INCOME", amount: 1000, currency: "USD", fxRate: 16200.5, walletId: "bank", categoryId: "income" });
    const result = validateJournalBalance(snapshot.journalEntries);
    expect(result.balanced).toBe(true);
    expect(Object.values(result.sums)[0]).toBe(0);
    const index = buildSnapshotIndex(snapshot);
    expect(walletBalance(index, "bank")).toBe(1_000_000 + 16_200_500);
  });

  it("balances split transactions with fractional FX", () => {
    const snapshot = post(fixture(), {
      ...baseInput, amount: 1000, fxRate: 1.5, walletId: "bank",
      splits: [{ id: "a", categoryId: "groceries", amount: 333 }, { id: "b", categoryId: "dining", amount: 333 }, { id: "c", categoryId: "groceries", amount: 334 }],
    });
    expect(validateJournalBalance(snapshot.journalEntries).balanced).toBe(true);
  });

  it("requires an envelope for cross-pool transfers and keeps the ledger balanced", () => {
    const index = buildSnapshotIndex(fixture());
    expect(validateTransfer(index, "bank", "broker").ok).toBe(false);
    expect(validateTransfer(index, "bank", "broker", "groceries").ok).toBe(true);
    expect(validateTransfer(index, "bank", "broker", "missing").ok).toBe(false);
    const snapshot = post(fixture(), { ...baseInput, type: "TRANSFER", amount: 500, walletId: "bank", toWalletId: "broker", categoryId: "groceries" });
    expect(validateJournalBalance(snapshot.journalEntries).balanced).toBe(true);
    const built = buildSnapshotIndex(snapshot);
    expect(built.activityByMonthCategory.get("2026-01")?.get("groceries")).toBeLessThan(0);
  });

  it("treats credit-card spend as debt and reserves only available envelope funds", () => {
    const snapshot = post(fixture(), { ...baseInput, amount: 3_000, walletId: "cc", categoryId: "groceries" });
    const index = buildSnapshotIndex(snapshot);
    expect(isLiability(index, "cc")).toBe(true);
    expect(walletBalance(index, "cc")).toBe(-103_000);
    expect(validateJournalBalance(snapshot.journalEntries).balanced).toBe(true);
  });

  it("applies the ±1 residue to the balancing leg of a bill payment", () => {
    const snapshot = post(fixture(), { ...baseInput, type: "CREDIT_CARD_PAYMENT", amount: 7_777, fxRate: 1.7, walletId: "bank", toWalletId: "cc" });
    expect(validateJournalBalance(snapshot.journalEntries).balanced).toBe(true);
    const entries = snapshot.journalEntries.filter((e) => e.baseSignedAmount > 0);
    expect(entries[0].baseSignedAmount).toBe(-(snapshot.journalEntries.find((e) => e.baseSignedAmount < 0)!.baseSignedAmount));
  });

  it("keeps seeded journal entries balanced", () => {
    const result = validateJournalBalance(buildSeedSnapshot().journalEntries);
    expect(result.balanced).toBe(true);
  });
});

describe("ZBB rollover rules", () => {
  function budgetFixture(overspend = false): FinanceSnapshot {
    let snapshot = fixture();
    snapshot = {
      ...snapshot,
      budgetAllocations: ([
        { id: "a1", monthKey: "2026-01", month: "2026-01", categoryId: "groceries", assignedAmount: 1000, assigned: 1000, rolloverEnabled: true },
        { id: "a2", monthKey: "2026-01", month: "2026-01", categoryId: "dining", assignedAmount: 1000, assigned: 1000, rolloverEnabled: false },
      ] as BudgetAllocation[]).map((a) => ({ ...a, ...ctx() })),
    };
    snapshot = post(snapshot, { ...baseInput, date: "2026-01-01", type: "INCOME", amount: 5000, walletId: "bank", categoryId: "income" });
    snapshot = post(snapshot, { ...baseInput, date: "2026-01-02", amount: 200, walletId: "bank", categoryId: "groceries" });
    snapshot = post(snapshot, { ...baseInput, date: "2026-01-03", amount: 200, walletId: "bank", categoryId: "dining" });
    if (overspend) snapshot = post(snapshot, { ...baseInput, date: "2026-01-04", amount: 1_500, walletId: "bank", categoryId: "dining" });
    return snapshot;
  }

  it("carries positive surplus only when rollover is enabled (rule 1)", () => {
    const index = buildSnapshotIndex(budgetFixture());
    const [jan, feb] = computeBudgetTimeline(index, "2026-01", "2026-02");
    const rollover = rolloverFor(index, jan, "2026-02");
    expect(rollover.get("groceries")).toBe(800);
    expect(rollover.get("dining")).toBeUndefined();
    expect(feb.envelopes.find((e) => e.categoryId === "groceries")?.rolloverIn).toBe(800);
  });

  it("returns disabled-envelope surplus to Ready to Assign next month (rule 2)", () => {
    const index = buildSnapshotIndex(budgetFixture());
    const [jan, feb] = computeBudgetTimeline(index, "2026-01", "2026-02");
    expect(jan.envelopes.find((e) => e.categoryId === "dining")?.available).toBe(800);
    expect(feb.sweptToReady).toBe(800);
    expect(feb.readyToAssign).toBeGreaterThan(jan.readyToAssign);
  });

  it("never carries a cash deficit forward and charges it to next month's RTA (rule 3)", () => {
    const index = buildSnapshotIndex(budgetFixture(true));
    const [jan, feb] = computeBudgetTimeline(index, "2026-01", "2026-02");
    const rollover = rolloverFor(index, jan, "2026-02");
    expect(rollover.get("dining")).toBeUndefined();
    expect(feb.cashOverspending).toBeGreaterThan(0);
  });

  it("does not let credit overspending reduce Ready to Assign", () => {
    let snapshot = budgetFixture();
    snapshot = post(snapshot, { ...baseInput, date: "2026-01-05", amount: 1_000, walletId: "cc", categoryId: "groceries" });
    const index = buildSnapshotIndex(snapshot);
    const [jan, feb] = computeBudgetTimeline(index, "2026-01", "2026-02");
    expect(jan.ccBill.available).toBeGreaterThan(0);
    expect(feb.cashOverspending).toBe(0);
  });
});

describe("credit-card scenarios", () => {
  it("partial bill payment reduces liability and the CC envelope", () => {
    let snapshot = post(fixture(), { ...baseInput, amount: 500, walletId: "cc", categoryId: "groceries" });
    snapshot = post(snapshot, { ...baseInput, type: "CREDIT_CARD_PAYMENT", amount: 200, walletId: "bank", toWalletId: "cc" });
    const index = buildSnapshotIndex(snapshot);
    expect(walletBalance(index, "cc")).toBe(-100_300);
    expect(buildSnapshotIndex(snapshot).activityByMonthCategory.get("2026-01")?.get("cc-bill")).toBe(-200);
  });

  it("categorized refund restores the spending envelope and releases the reservation", () => {
    let snapshot = post(fixture(), { ...baseInput, amount: 500, walletId: "cc", categoryId: "groceries" });
    snapshot = post(snapshot, { ...baseInput, date: "2026-01-16", type: "INCOME", amount: 300, walletId: "cc", categoryId: "groceries" });
    const index = buildSnapshotIndex(snapshot);
    const activity = index.activityByMonthCategory.get("2026-01")?.get("groceries") ?? 0;
    expect(activity).toBe(-200);
  });
});

describe("portfolio", () => {
  it("uses average cost basis for partial sells and DIVIDEND_UNIT, plus manual price override", () => {
    let snapshot: FinanceSnapshot = {
      ...fixture(),
      assets: [{ id: "a", symbol: "X", name: "X", assetClass: "STOCK", currencyCode: "IDR", currency: "IDR", isArchived: false as never, ...ctx() } as never],
      assetTrades: [
        { id: "t1", assetId: "a", walletId: "broker", tradeSide: "BUY", side: "BUY", quantity: 10, pricePerUnit: 100, feeAmount: 100, fee: 100, costBasisDelta: 1100, realizedPnl: 0, ...ctx() } as AssetTrade,
      ],
      marketPrices: [{ symbol: "X", price: 150, manualOverridePrice: 200, currencyCode: "IDR", updatedAt: "2026-01-01" }],
    };
    const index = buildSnapshotIndex(snapshot);
    const accounting = sellAccounting(index, "a", 5, 750);
    expect(accounting.costBasisDelta).toBe(-550);
    expect(accounting.realizedPnl).toBe(200);
    const sell = postAssetTrade({ id: "trade-sell", assetId: "a", walletId: "broker", side: "SELL", quantity: 5, pricePerUnit: 150, fee: 0, date: "2026-01-10", currency: "IDR", fxRate: 1, avgCost: accounting.avgCost }, ctx());
    expect(validateJournalBalance(sell).balanced).toBe(true);
    snapshot = {
      ...snapshot,
      assetTrades: [
        ...snapshot.assetTrades,
        { id: "t2", assetId: "a", walletId: "broker", tradeSide: "SELL", side: "SELL", quantity: 5, pricePerUnit: 150, feeAmount: 0, fee: 0, costBasisDelta: accounting.costBasisDelta, realizedPnl: accounting.realizedPnl, ...ctx() } as AssetTrade,
        { id: "t3", assetId: "a", walletId: "broker", tradeSide: "DIVIDEND_UNIT", side: "DIVIDEND_UNIT", quantity: 2, pricePerUnit: 100, feeAmount: 0, fee: 0, costBasisDelta: 200, realizedPnl: 0, ...ctx() } as AssetTrade,
      ],
    };
    const built = buildSnapshotIndex(snapshot);
    const portfolio = computePortfolio(built);
    const holding = portfolio.holdings[0];
    expect(holding.quantity).toBe(7);
    expect(holding.costBasis).toBe(750);
    expect(holding.price).toBe(200);
    expect(holding.marketValue).toBe(1400);
    expect(portfolio.realizedPnL).toBe(200);
    expect(priceOf(holding.asset, snapshot.marketPrices)).toBe(200);
  });
});

describe("debt payoff", () => {
  const debts = [
    { id: "small", walletId: "cc", debtType: "REVOLVING_CREDIT" as const, principalInitial: 1000, principal: 1000, interestRateApr: 10, apr: 10, interestCompounding: "MONTHLY" as const, minimumPayment: 100, dueDay: 1, isIncludedInPlanner: true, name: "small", ...ctx() },
    { id: "large", walletId: "broker", debtType: "AMORTIZING_LOAN" as const, principalInitial: 5000, principal: 5000, interestRateApr: 30, apr: 30, interestCompounding: "DAILY" as const, minimumPayment: 200, dueDay: 1, isIncludedInPlanner: true, name: "large", ...ctx() },
  ] as never[];

  it("orders snowball by balance and avalanche by APR", () => {
    const snow = simulatePayoff(debts, { strategy: "SNOWBALL", extraMonthlyBudget: 0 }, "2026-01");
    const ava = simulatePayoff(debts, { strategy: "AVALANCHE", extraMonthlyBudget: 0 }, "2026-01");
    expect(snow.schedule[0].debtId).toBe("small");
    expect(ava.schedule[0].debtId).toBe("large");
  });

  it("cascades remaining extra budget within the same month", () => {
    const result = simulatePayoff(debts, { strategy: "SNOWBALL", monthlyExtraBudget: 2000 }, "2026-01");
    const jan = result.schedule.filter((r) => r.month === "Jan 26");
    expect(jan.length).toBeGreaterThan(1);
    expect(jan.some((r) => r.debtId === "large" && r.principal > 0)).toBe(true);
  });

  it("supports FLAT compounding", () => {
    const flat = [{ ...debts[0], interestCompounding: "FLAT", interestRateApr: 12, apr: 12 }] as never[];
    const result = simulatePayoff(flat, { strategy: "SNOWBALL", extraMonthlyBudget: 0 }, "2026-01");
    expect(result.schedule[0].interest).toBe(10);
  });
});

describe("health check-up", () => {
  const settings = {
    id: "default", emergencyFundTargetMonths: 6, savingsRateTargetPct: 20, debtServiceMaxPct: 30,
    liquidityMinMonths: 3, evaluationWindowMonths: 3, ...ctx(),
  } as never;

  it("counts a dedicated emergency wallet OR an emergency envelope, never both", () => {
    const base = { monthlyIncome: 1000, monthlyDebtService: 100, liquidCash: 5000, monthlyEssentialExpenses: 1000 };
    const walletOnly = computeHealthRatios({ ...base, dedicatedEmergencyFund: 1000, emergencyEnvelopeBalance: 5000 }, settings)[3];
    const envelopeOnly = computeHealthRatios({ ...base, dedicatedEmergencyFund: 0, emergencyEnvelopeBalance: 5000 }, settings)[3];
    expect(walletOnly.value).toBeCloseTo(1000 / 6000);
    expect(envelopeOnly.value).toBeCloseTo(5000 / 6000);
  });
});
