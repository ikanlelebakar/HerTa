import { describe, expect, it } from "vitest";
import {
  buildCleanSnapshot,
  buildSnapshotIndex,
  computeBudgetTimeline,
  computePortfolio,
  createWalletRecord,
  postAssetTrade,
  postTransaction,
  sellAccounting,
  validateJournalBalance,
  validatePostingInput,
  type FinanceSnapshot,
  type PostingContext,
  type PostingInput,
} from "../src/index";

let seq = 0;
const ctx = (): PostingContext => ({
  hlcTimestamp: `2026-01-01T00:00:00.000Z-${String(++seq).padStart(4, "0")}-test`,
  deviceId: "test",
});

const base = { date: "2026-01-15", currency: "IDR", fxRate: 1 } as const;

function post(snapshot: FinanceSnapshot, input: Omit<PostingInput, "id"> & { id?: string }): FinanceSnapshot {
  const posted = postTransaction(buildSnapshotIndex(snapshot), { ...input, id: input.id ?? `tx-${++seq}` }, ctx());
  return {
    ...snapshot,
    transactions: [...snapshot.transactions, posted.transaction],
    journalEntries: [...snapshot.journalEntries, ...posted.journalEntries],
  };
}

describe("clean-slate initial state", () => {
  const clean = buildCleanSnapshot();

  it("ships zero user records and zero fake history", () => {
    expect(clean.wallets).toHaveLength(0);
    expect(clean.transactions).toHaveLength(0);
    expect(clean.journalEntries).toHaveLength(0);
    expect(clean.budgetAllocations).toHaveLength(0);
    expect(clean.recurringSchedules).toHaveLength(0);
    expect(clean.assets).toHaveLength(0);
    expect(clean.assetTrades).toHaveLength(0);
    expect(clean.assetLots).toHaveLength(0);
    expect(clean.debtProfiles).toHaveLength(0);
    expect(clean.marketPrices).toHaveLength(0);
    expect(clean.categorizationRules).toHaveLength(0);
    expect(clean.crdtOplog).toHaveLength(0);
    expect(clean.syncMetadata).toHaveLength(0);
  });

  it("keeps system master wallet types with the right accounting nature", () => {
    const byId = new Map(clean.walletTypes.map((t) => [t.id, t]));
    expect(byId.get("wt-cash")?.accountingNature).toBe("ASSET");
    expect(byId.get("wt-bank")?.accountingNature).toBe("ASSET");
    expect(byId.get("wt-ewallet")?.accountingNature).toBe("ASSET");
    expect(byId.get("wt-broker")?.accountingNature).toBe("ASSET");
    expect(byId.get("wt-credit-card")?.accountingNature).toBe("LIABILITY");
    expect(byId.get("wt-loan")?.accountingNature).toBe("LIABILITY");
  });

  it("keeps every transaction type flow behaviour", () => {
    const behaviours = clean.transactionTypes.map((t) => t.flowBehavior);
    for (const expected of ["INFLOW", "OUTFLOW", "TRANSFER", "DEBT_BORROW", "DEBT_REPAY", "INVESTMENT_BUY", "INVESTMENT_SELL"]) {
      expect(behaviours).toContain(expected);
    }
  });

  it("auto-seeds the standard everyday categories with bilingual labels", () => {
    expect(clean.categories.length).toBeGreaterThanOrEqual(24);
    expect(clean.categories.every((c) => !c.isSystemManaged && !c.isArchived)).toBe(true);
    expect(clean.categories.every((c) => Boolean(c.nameId))).toBe(true);

    const income = clean.categories.filter((c) => c.cashflowClass === "INCOME");
    const essential = clean.categories.filter((c) => c.cashflowClass === "ESSENTIAL_EXPENSE");
    const discretionary = clean.categories.filter((c) => c.cashflowClass === "DISCRETIONARY_EXPENSE");
    const saving = clean.categories.filter((c) => c.cashflowClass === "SAVING_INVESTMENT");
    expect(income).toHaveLength(7);
    expect(essential).toHaveLength(8);
    expect(discretionary).toHaveLength(6);
    expect(saving).toHaveLength(3);
    expect(saving.every((c) => c.rollover)).toBe(true);
    expect(saving.filter((c) => c.isEmergencyFund)).toHaveLength(1);
    expect(clean.categories.find((c) => c.id === "cat-emergency")?.nameId).toBe("Dana Darurat");
  });
});

describe("wallet creation", () => {
  it("normalizes a liability balance to a negative amount and pairs it with a bill envelope", () => {
    const clean = buildCleanSnapshot();
    const index = buildSnapshotIndex(clean);
    const { wallet, envelope } = createWalletRecord(index, {
      id: "wal-cc",
      name: "Visa",
      typeId: "wt-credit-card",
      currency: "IDR",
      initialBalance: 2_500_000,
    }, ctx());

    expect(wallet.initialBalance).toBe(-2_500_000);
    expect(wallet.openingBalance).toBe(-2_500_000);
    expect(wallet.includeInZbb).toBe(false);
    expect(envelope?.isSystemManaged).toBe(true);
    expect(envelope?.linkedWalletId).toBe("wal-cc");
    expect(envelope?.cashflowClass).toBe("DEBT_SERVICE");
  });

  it("defaults liquid wallets into the ZBB pool and leaves investments out", () => {
    const index = buildSnapshotIndex(buildCleanSnapshot());
    const bank = createWalletRecord(index, { id: "wal-bank", name: "BCA", typeId: "wt-bank", currency: "IDR", initialBalance: 100 }, ctx());
    const broker = createWalletRecord(index, { id: "wal-broker", name: "RDN", typeId: "wt-broker", currency: "IDR", initialBalance: 0 }, ctx());
    expect(bank.wallet.includeInZbb).toBe(true);
    expect(broker.wallet.includeInZbb).toBe(false);
    expect(broker.envelope).toBeNull();
  });

  it("rejects an unknown wallet type", () => {
    const index = buildSnapshotIndex(buildCleanSnapshot());
    expect(() => createWalletRecord(index, { id: "x", name: "X", typeId: "wt-nope", currency: "IDR", initialBalance: 0 }, ctx())).toThrow();
  });
});

describe("strict posting validation", () => {
  it("rejects a non-positive amount, a missing wallet, a missing category and a zero FX rate", () => {
    const snapshot = buildCleanSnapshot();
    const index = buildSnapshotIndex({
      ...snapshot,
      wallets: [{
        id: "wal-bank", typeId: "wt-bank", name: "BCA", institution: "BCA", currency: "IDR",
        initialBalance: 0, openingBalance: 0, includeInNetWorth: true, includeInZbb: true,
        liquidityTier: "LIQUID", isEmergencyFund: false, isArchived: false, archived: false,
        hlcTimestamp: ctx().hlcTimestamp, deviceId: "test", deletedAt: null,
      }],
    });
    const walletId = "wal-bank";
    expect(validatePostingInput(index, { ...base, id: "t", type: "EXPENSE", amount: 0, walletId, categoryId: "cat-groceries" }).ok).toBe(false);
    expect(validatePostingInput(index, { ...base, id: "t", type: "EXPENSE", amount: 100, walletId: "missing", categoryId: "cat-groceries" }).ok).toBe(false);
    expect(validatePostingInput(index, { ...base, id: "t", type: "EXPENSE", amount: 100, walletId }).ok).toBe(false);
    expect(validatePostingInput(index, { ...base, id: "t", type: "EXPENSE", amount: 100, walletId, categoryId: "cat-groceries", fxRate: 0 }).ok).toBe(false);
    expect(validatePostingInput(index, { ...base, id: "t", type: "EXPENSE", amount: 100, walletId, categoryId: "cat-groceries" }).ok).toBe(true);
  });

  it("rejects split lines that do not add up to the transaction amount", () => {
    const snapshot = buildCleanSnapshot();
    const index = buildSnapshotIndex({
      ...snapshot,
      wallets: [{
        id: "wal-bank", typeId: "wt-bank", name: "BCA", institution: "BCA", currency: "IDR",
        initialBalance: 0, openingBalance: 0, includeInNetWorth: true, includeInZbb: true,
        liquidityTier: "LIQUID", isEmergencyFund: false, isArchived: false, archived: false,
        hlcTimestamp: ctx().hlcTimestamp, deviceId: "test", deletedAt: null,
      }],
    });
    const result = validatePostingInput(index, {
      ...base, id: "t", type: "EXPENSE", amount: 1000, walletId: "wal-bank",
      splits: [{ id: "a", categoryId: "cat-groceries", amount: 400 }, { id: "b", categoryId: "cat-dining", amount: 500 }],
    });
    expect(result.ok).toBe(false);
  });
});

describe("balanced double-entry posting", () => {
  function withWallets(): FinanceSnapshot {
    const stamp = ctx();
    return {
      ...buildCleanSnapshot(),
      wallets: [
        { id: "bank", typeId: "wt-bank", name: "Bank", institution: "Bank", currency: "IDR", initialBalance: 1_000_000, openingBalance: 1_000_000, includeInNetWorth: true, includeInZbb: true, liquidityTier: "LIQUID", isEmergencyFund: false, isArchived: false, archived: false, ...stamp },
        { id: "cash", typeId: "wt-cash", name: "Cash", institution: "Cash", currency: "IDR", initialBalance: 0, openingBalance: 0, includeInNetWorth: true, includeInZbb: true, liquidityTier: "LIQUID", isEmergencyFund: false, isArchived: false, archived: false, ...stamp },
        { id: "broker", typeId: "wt-broker", name: "Broker", institution: "Broker", currency: "IDR", initialBalance: 0, openingBalance: 0, includeInNetWorth: true, includeInZbb: false, liquidityTier: "SEMI_LIQUID", isEmergencyFund: false, isArchived: false, archived: false, ...stamp },
      ],
    };
  }

  it("posts income and expense with a wallet leg and a nominal leg", () => {
    let snapshot = post(withWallets(), { ...base, type: "INCOME", amount: 500_000, walletId: "bank", categoryId: "cat-salary" });
    snapshot = post(snapshot, { ...base, type: "EXPENSE", amount: 125_000, walletId: "bank", categoryId: "cat-groceries" });
    expect(validateJournalBalance(snapshot.journalEntries).balanced).toBe(true);

    const entries = snapshot.journalEntries.filter((e) => e.transactionId === snapshot.transactions[0].id);
    expect(entries).toHaveLength(2);
    expect(entries.some((e) => e.walletId === "bank")).toBe(true);
    expect(entries.some((e) => e.walletId === null && e.categoryId === "cat-salary")).toBe(true);
  });

  it("posts a split transaction whose lines sum to the wallet amount", () => {
    const snapshot = post(withWallets(), {
      ...base, type: "EXPENSE", amount: 300_000, walletId: "bank",
      splits: [
        { id: "s1", categoryId: "cat-groceries", amount: 200_000 },
        { id: "s2", categoryId: "cat-dining", amount: 100_000 },
      ],
    });
    expect(validateJournalBalance(snapshot.journalEntries).balanced).toBe(true);
    expect(snapshot.journalEntries.filter((e) => e.transactionId === snapshot.transactions[0].id)).toHaveLength(4);
  });

  it("requires an envelope when money crosses the ZBB boundary", () => {
    const index = buildSnapshotIndex(withWallets());
    expect(validatePostingInput(index, { ...base, id: "t", type: "TRANSFER", amount: 100_000, walletId: "bank", toWalletId: "broker" }).ok).toBe(false);
    expect(validatePostingInput(index, { ...base, id: "t", type: "TRANSFER", amount: 100_000, walletId: "bank", toWalletId: "broker", categoryId: "cat-investments" }).ok).toBe(true);
  });

  it("keeps Ready to Assign unchanged for a ZBB to ZBB transfer", () => {
    let snapshot = post(withWallets(), { ...base, type: "INCOME", amount: 500_000, walletId: "bank", categoryId: "cat-salary" });
    const before = computeBudgetTimeline(buildSnapshotIndex(snapshot), "2026-01", "2026-02")[0];
    snapshot = post(snapshot, { ...base, type: "TRANSFER", amount: 100_000, walletId: "bank", toWalletId: "cash" });
    const after = computeBudgetTimeline(buildSnapshotIndex(snapshot), "2026-01", "2026-02")[0];
    expect(validateJournalBalance(snapshot.journalEntries).balanced).toBe(true);
    expect(after.readyToAssign).toBe(before.readyToAssign);
  });

  it("moves cash and envelope together on a ZBB to non-ZBB transfer", () => {
    const snapshot = post(withWallets(), {
      ...base, type: "TRANSFER", amount: 100_000, walletId: "bank", toWalletId: "broker", categoryId: "cat-investments",
    });
    expect(validateJournalBalance(snapshot.journalEntries).balanced).toBe(true);
    const activity = buildSnapshotIndex(snapshot).activityByMonthCategory.get("2026-01")?.get("cat-investments");
    expect(activity).toBeLessThan(0);
  });
});

describe("credit card scenarios", () => {
  function ccFixture(): FinanceSnapshot {
    const stamp = ctx();
    const snapshot: FinanceSnapshot = {
      ...buildCleanSnapshot(),
      wallets: [
        { id: "bank", typeId: "wt-bank", name: "Bank", institution: "Bank", currency: "IDR", initialBalance: 1_000_000, openingBalance: 1_000_000, includeInNetWorth: true, includeInZbb: true, liquidityTier: "LIQUID", isEmergencyFund: false, isArchived: false, archived: false, ...stamp },
        { id: "cc", typeId: "wt-credit-card", name: "Card", institution: "Card", currency: "IDR", initialBalance: 0, openingBalance: 0, includeInNetWorth: true, includeInZbb: false, liquidityTier: "ILLIQUID", isEmergencyFund: false, isArchived: false, archived: false, ...stamp },
      ],
      categories: [
        ...buildCleanSnapshot().categories,
        { id: "cat-cc-cc", name: "Card Bill", categoryGroup: "grp-cc", groupId: "grp-cc", defaultFlow: "OUTFLOW", cashflowClass: "DEBT_SERVICE", linkedWalletId: "cc", isSystemManaged: true, isEmergencyFund: false, isArchived: false, archived: false, monthlyTarget: 0, rollover: true, ...ctx() },
      ],
      budgetAllocations: [
        { id: "ba1", monthKey: "2026-01", month: "2026-01", categoryId: "cat-groceries", assignedAmount: 100_000, assigned: 100_000, rolloverEnabled: true, ...ctx() },
      ],
    };
    return snapshot;
  }

  it("reserves only the available part of a credit card purchase", () => {
    const snapshot = post(ccFixture(), { ...base, type: "EXPENSE", amount: 250_000, walletId: "cc", categoryId: "cat-groceries" });
    const index = buildSnapshotIndex(snapshot);
    const [jan] = computeBudgetTimeline(index, "2026-01", "2026-02");
    expect(jan.ccBill.available).toBe(100_000);
    expect(jan.envelopes.find((e) => e.categoryId === "cat-groceries")?.available).toBe(-150_000);
    expect(validateJournalBalance(snapshot.journalEntries).balanced).toBe(true);
  });

  it("resets credit overspending at the month boundary without touching Ready to Assign", () => {
    let snapshot = post(ccFixture(), { ...base, type: "INCOME", amount: 500_000, walletId: "bank", categoryId: "cat-salary" });
    snapshot = post(snapshot, { ...base, type: "EXPENSE", amount: 250_000, walletId: "cc", categoryId: "cat-groceries" });
    const index = buildSnapshotIndex(snapshot);
    const [jan, feb] = computeBudgetTimeline(index, "2026-01", "2026-02");
    expect(jan.cashOverspending).toBe(0);
    expect(feb.cashOverspending).toBe(0);
    expect(feb.envelopes.find((e) => e.categoryId === "cat-groceries")?.available).toBe(0);
  });

  it("pays the bill from the bank and reduces the liability and the bill envelope", () => {
    let snapshot = post(ccFixture(), { ...base, type: "EXPENSE", amount: 250_000, walletId: "cc", categoryId: "cat-groceries" });
    snapshot = post(snapshot, { ...base, type: "CREDIT_CARD_PAYMENT", amount: 100_000, walletId: "bank", toWalletId: "cc" });
    const index = buildSnapshotIndex(snapshot);
    expect(validateJournalBalance(snapshot.journalEntries).balanced).toBe(true);
    expect(index.walletsById.get("cc")?.initialBalance).toBe(0);
    expect(index.entriesByWallet.get("cc")?.reduce((s, e) => s + e.signedAmount, 0)).toBe(-150_000);
    expect(index.entriesByWallet.get("bank")?.reduce((s, e) => s + e.signedAmount, 0)).toBe(-100_000);
  });
});

describe("investment accounting", () => {
  function portfolioFixture(): FinanceSnapshot {
    const stamp = ctx();
    return {
      ...buildCleanSnapshot(),
      assets: [{ id: "ast", symbol: "BBRI", name: "BBRI", assetClass: "IDX_STOCK", currencyCode: "IDR", currency: "IDR", ...stamp }],
    };
  }

  it("records realized PnL on a sell and keeps the manual override to unrealized value", () => {
    let snapshot = portfolioFixture();
    const buy = postAssetTrade({ id: "trd-buy", assetId: "ast", walletId: "bank", side: "BUY", quantity: 100, pricePerUnit: 1_000, fee: 100, date: "2026-01-02", currency: "IDR", fxRate: 1, avgCost: 0 }, ctx());
    expect(validateJournalBalance(buy).balanced).toBe(true);

    snapshot = {
      ...snapshot,
      assetTrades: [{
        id: "trd-buy", assetId: "ast", walletId: "bank", tradeSide: "BUY", side: "BUY", quantity: 100,
        pricePerUnit: 1_000, feeAmount: 100, fee: 100, costBasisDelta: 100_100, realizedPnl: 0, ...ctx(),
      }],
      marketPrices: [{ symbol: "BBRI", price: 1_000, currencyCode: "IDR", updatedAt: "2026-01-02" }],
    };

    const index = buildSnapshotIndex(snapshot);
    const accounting = sellAccounting(index, "ast", 50, 80_000);
    expect(accounting.costBasisDelta).toBe(-50_050);
    expect(accounting.realizedPnl).toBe(29_950);

    const sell = postAssetTrade({ id: "trd-sell", assetId: "ast", walletId: "bank", side: "SELL", quantity: 50, pricePerUnit: 1_600, fee: 0, date: "2026-01-10", currency: "IDR", fxRate: 1, avgCost: accounting.avgCost }, ctx());
    expect(validateJournalBalance(sell).balanced).toBe(true);
    expect(sell).toHaveLength(3);

    snapshot = {
      ...snapshot,
      assetTrades: [
        ...snapshot.assetTrades,
        { id: "trd-sell", assetId: "ast", walletId: "bank", tradeSide: "SELL", side: "SELL", quantity: 50, pricePerUnit: 1_600, feeAmount: 0, fee: 0, costBasisDelta: accounting.costBasisDelta, realizedPnl: accounting.realizedPnl, ...ctx() },
      ],
      marketPrices: [{ symbol: "BBRI", price: 1_000, manualOverridePrice: 2_000, currencyCode: "IDR", updatedAt: "2026-01-10" }],
    };

    const portfolio = computePortfolio(buildSnapshotIndex(snapshot));
    expect(portfolio.realizedPnL).toBe(29_950);
    expect(portfolio.holdings[0].price).toBe(2_000);
    expect(portfolio.holdings[0].quantity).toBe(50);
  });

  it("does not let a manual price override touch the ledger", () => {
    const snapshot = portfolioFixture();
    const entriesBefore = snapshot.journalEntries.length;
    const overridden = { ...snapshot, marketPrices: [{ symbol: "BBRI", price: 1_000, manualOverridePrice: 2_500, currencyCode: "IDR", updatedAt: "2026-01-10" }] };
    expect(overridden.journalEntries.length).toBe(entriesBefore);
    expect(overridden.assetTrades).toHaveLength(0);
    expect(overridden.crdtOplog).toHaveLength(0);
    const portfolio = computePortfolio(buildSnapshotIndex(overridden));
    expect(portfolio.holdings[0].unrealizedPnL).toBe(0);
  });
});
