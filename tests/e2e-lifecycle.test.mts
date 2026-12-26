import { describe, expect, it } from "vitest";
import {
  buildSnapshotIndex,
  computeHealthRatios,
  emergencyEnvelopeBalance,
  simulatePayoff,
  sumLiquid,
  validateJournalBalance,
  windowAverages,
  type FinanceSnapshot,
} from "../packages/core-engine/src/index";
import { useHerTa } from "../apps/desktop-mobile/src/lib/store";

const s = () => useHerTa.getState();
const MONTH = "2026-01";
const day = (d: number) => `${MONTH}-${String(d).padStart(2, "0")}`;

function snapshot(): FinanceSnapshot {
  const state = s();
  return {
    walletTypes: state.walletTypes,
    wallets: state.wallets,
    transactionTypes: state.transactionTypes,
    categories: state.categories,
    transactions: state.transactions,
    journalEntries: state.journalEntries,
    categorizationRules: state.rules,
    budgetAllocations: state.allocations,
    recurringSchedules: state.recurring,
    assets: state.assets,
    assetLots: state.lots,
    assetTrades: state.trades,
    marketPrices: state.prices,
    debtProfiles: state.debts,
    debtPayoffPlans: [state.payoffPlan],
    healthCheckupSettings: [state.healthSettings],
    crdtOplog: [],
    syncMetadata: [],
  };
}

describe("end-to-end monthly lifecycle", () => {
  it("walks a full month from clean boot to factory reset with a balanced ledger", async () => {
    // ── 1. Clean slate ────────────────────────────────────────────────────
    await s().resetAllData();
    expect(s().wallets).toHaveLength(0);
    expect(s().transactions).toHaveLength(0);
    expect(s().journalEntries).toHaveLength(0);
    expect(s().debts).toHaveLength(0);
    expect(s().assets).toHaveLength(0);
    expect(s().categories.length).toBeGreaterThanOrEqual(24);
    expect(s().walletTypes.length).toBeGreaterThanOrEqual(6);

    // ── 2. Wallets: ZBB bank, CC (+ bill envelope), loan, non-ZBB broker ──
    await s().addAccount({ name: "BCA", group: "Cash & Bank", currency: "IDR", openingBalance: 0, includeInZbb: true });
    const bank = s().wallets.find((w) => w.name === "BCA")!.id;
    await s().addAccount({ name: "Visa", group: "Credit Cards", currency: "IDR", openingBalance: 0, creditLimit: 10_000_000, statementDueDay: 28, includeInZbb: false });
    const cc = s().wallets.find((w) => w.typeId === "wt-credit-card")!.id;
    expect(s().categories.some((c) => c.isSystemManaged && c.linkedWalletId === cc)).toBe(true);

    await s().addWallet({ typeId: "wt-loan", name: "Kredit Motor", currency: "IDR", institution: "Adira", initialBalance: 5_000_000, openingBalance: 5_000_000, includeInZbb: false } as never);
    const loan = s().wallets.find((w) => w.typeId === "wt-loan")!.id;
    expect(s().wallets.find((w) => w.id === loan)!.initialBalance).toBe(-5_000_000);
    await s().addWallet({ typeId: "wt-broker", name: "RDN", currency: "IDR", institution: "Broker", initialBalance: 0, openingBalance: 0, includeInZbb: false } as never);
    const broker = s().wallets.find((w) => w.typeId === "wt-broker")!.id;
    expect(s().wallets.find((w) => w.id === bank)!.includeInZbb).toBe(true);
    expect(s().wallets.find((w) => w.id === broker)!.includeInZbb).toBe(false);

    await s().addDebt({
      id: "", walletId: loan, name: "Kredit Motor", principal: 5_000_000, principalInitial: 5_000_000,
      apr: 12, interestRateApr: 12, interestCompounding: "MONTHLY", minimumPayment: 500_000,
      dueDay: 5, dueDayOfMonth: 5, debtType: "AMORTIZING_LOAN", isIncludedInPlanner: true,
    } as never);
    const monthsBefore = simulatePayoff(s().debts, { strategy: "SNOWBALL", extraMonthlyBudget: 0 }, MONTH).months;

    // ── 3. Salary → allocations → move money ─────────────────────────────
    await s().addTransaction({ date: day(1), type: "INCOME", walletId: bank, amount: 10_000_000, categoryId: "cat-salary", payee: "Salary", status: "CLEARED" } as never);
    await s().setAssigned(MONTH, "cat-groceries", 2_000_000);
    await s().setAssigned(MONTH, "cat-dining", 300_000);
    await s().setAssigned(MONTH, "cat-emergency", 1_000_000);
    await s().setAssigned(MONTH, "cat-investments", 500_000);
    await s().moveMoney(MONTH, "cat-groceries", "cat-dining", 200_000);
    expect(s().allocations.find((a) => a.categoryId === "cat-dining" && a.monthKey === MONTH)?.assignedAmount).toBe(500_000);
    expect(s().allocations.find((a) => a.categoryId === "cat-groceries" && a.monthKey === MONTH)?.assignedAmount).toBe(1_800_000);

    // ── 4. CC spend, overspend, refund, bill payment ─────────────────────
    await s().addTransaction({ date: day(3), type: "EXPENSE", walletId: cc, amount: 1_200_000, categoryId: "cat-groceries", payee: "Groceries", status: "CLEARED" } as never);
    await s().addTransaction({ date: day(4), type: "EXPENSE", walletId: cc, amount: 400_000, categoryId: "cat-dining", payee: "Dinner", status: "CLEARED" } as never);
    await s().addTransaction({ date: day(5), type: "INCOME", walletId: cc, amount: 200_000, categoryId: "cat-groceries", payee: "Refund", status: "CLEARED" } as never);
    await s().addTransaction({ date: day(6), type: "CREDIT_CARD_PAYMENT", walletId: bank, toWalletId: cc, amount: 700_000, payee: "Card bill", status: "CLEARED" } as never);
    const ccEntries = s().journalEntries.filter((e) => e.walletId === cc);
    expect(ccEntries.some((e) => e.entryRole === "DEBT_PRINCIPAL")).toBe(true);

    // ── 5. Split debt payment → planner updates ──────────────────────────
    await s().postDebtPayment({
      id: `tx-debt-e2e-${Date.now()}`, date: day(7), fromWalletId: bank, toWalletId: loan,
      principal: 2_000_000, interest: 100_000, fee: 10_000, payee: "Installment",
    });
    expect(s().debts[0].principal).toBe(3_000_000);
    const roles = s().journalEntries.filter((e) => ["Principal payment", "Interest", "Admin fee"].includes(e.memo ?? ""));
    expect(roles.map((e) => e.entryRole)).toEqual(expect.arrayContaining(["DEBT_PRINCIPAL", "DEBT_INTEREST", "DEBT_FEE"]));
    const monthsAfter = simulatePayoff(s().debts, { strategy: "SNOWBALL", extraMonthlyBudget: 0 }, MONTH).months;
    expect(monthsAfter).toBeLessThan(monthsBefore);

    // ── 6. Asset BUY → override → partial SELL ───────────────────────────
    await s().addAsset({ symbol: "BBCA", name: "BBCA — Bank Central Asia", assetClass: "IDX_STOCK", currencyCode: "IDR", walletId: broker });
    const asset = s().assets.find((a) => a.symbol === "BBCA.JK")!;
    await s().recordTrade({ assetId: asset.id, side: "BUY", quantity: 200, pricePerUnit: 1_000, fee: 0, date: day(8), cashWalletId: bank } as never);
    const entriesBeforeOverride = s().journalEntries.length;
    await s().setBuybackOverride(asset.id, 1_500);
    expect(s().journalEntries).toHaveLength(entriesBeforeOverride);
    await s().recordTrade({ assetId: asset.id, side: "SELL", quantity: 100, pricePerUnit: 1_600, fee: 0, date: day(9), cashWalletId: bank } as never);

    const index = buildSnapshotIndex(snapshot());
    const holding = index.tradesByAsset.get(asset.id) ?? [];
    expect(holding.reduce((sum, t) => sum + (t.tradeSide === "SELL" ? -t.quantity : t.quantity), 0)).toBe(100);
    const sellTrade = holding.find((t) => t.tradeSide === "SELL")!;
    expect(sellTrade.realizedPnl).toBe(60_000);

    // ── 7. Health settings: mutually exclusive emergency source ──────────
    await s().addWallet({ typeId: "wt-bank", name: "Emergency Vault", currency: "IDR", institution: "Blu", initialBalance: 2_000_000, openingBalance: 2_000_000, includeInZbb: false, isEmergencyFund: true, liquidityTier: "SEMI_LIQUID" } as never);
    const vault = s().wallets.find((w) => w.name === "Emergency Vault")!.id;
    await s().updateHealthSettings({ evaluationWindowMonths: 3, windowMonths: 3, savingsRateTargetPct: 20, debtServiceMaxPct: 30, liquidityMinMonths: 3, emergencyFundTargetMonths: 6 });
    await s().setEmergencyFundSource("wallet", vault);
    expect(s().wallets.find((w) => w.id === vault)!.isEmergencyFund).toBe(true);
    expect(s().categories.find((c) => c.id === "cat-emergency")!.isEmergencyFund).toBe(false);

    await s().setEmergencyFundSource("envelope", "cat-emergency");
    expect(s().wallets.find((w) => w.id === vault)!.isEmergencyFund).toBe(false);
    expect(s().categories.find((c) => c.id === "cat-emergency")!.isEmergencyFund).toBe(true);

    const healthIndex = buildSnapshotIndex(snapshot());
    const settings = s().healthSettings;
    const averages = windowAverages(healthIndex, settings.evaluationWindowMonths, MONTH);
    const liquid = sumLiquid(healthIndex);
    const ratios = computeHealthRatios({
      monthlyIncome: averages.avgIncome,
      monthlyDebtService: averages.avgDebtService,
      liquidCash: liquid.liquid,
      dedicatedEmergencyFund: liquid.dedicatedEmergencyFund,
      emergencyEnvelopeBalance: emergencyEnvelopeBalance(healthIndex, MONTH),
      monthlyEssentialExpenses: averages.avgEssential + averages.avgDebtService,
    }, settings);
    expect(ratios.map((r) => r.id)).toEqual(["savings", "debt", "liquidity", "emergency"]);

    // ── 8. Ledger invariant + factory reset ──────────────────────────────
    const check = validateJournalBalance(s().journalEntries);
    expect(check.balanced, JSON.stringify(check.sums)).toBe(true);
    for (const transaction of s().transactions) {
      expect(check.sums[transaction.id]).toBe(0);
    }

    await s().resetAllData();
    expect(s().wallets).toHaveLength(0);
    expect(s().transactions).toHaveLength(0);
    expect(s().debts).toHaveLength(0);
    expect(s().assets).toHaveLength(0);
    expect(s().categories.length).toBeGreaterThanOrEqual(24);
  });
});
