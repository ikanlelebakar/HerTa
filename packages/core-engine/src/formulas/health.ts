import type { HealthCheckupSettings, HealthRatio } from "../types";
import { addMonths } from "../money";
import type { FinanceSnapshotIndex } from "./snapshot";
import { isZbbWallet, walletBaseBalance } from "./snapshot";

export interface HealthInputs {
  monthlyIncome: number;
  monthlyDebtService: number;
  liquidCash: number;
  /** Dedicated emergency wallets (isEmergencyFund, includeInZbb = false). */
  dedicatedEmergencyFund: number;
  /** Emergency envelope inside the ZBB pool (categories.isEmergencyFund). */
  emergencyEnvelopeBalance?: number;
  monthlyEssentialExpenses: number;
}

/**
 * Emergency funds are mutually exclusive: a dedicated wallet takes
 * precedence over an emergency envelope; they are never added together.
 */
export function computeHealthRatios(inputs: HealthInputs, settings: HealthCheckupSettings): HealthRatio[] {
  const income = inputs.monthlyIncome;
  const essential = inputs.monthlyEssentialExpenses;
  const savingsRatio = income > 0 ? (income - essential) / income : 0;
  const debtRatio = income > 0 ? inputs.monthlyDebtService / income : 0;
  const liquidityMonths = essential > 0 ? inputs.liquidCash / essential : 0;

  const emergencyFund = inputs.dedicatedEmergencyFund > 0 ? inputs.dedicatedEmergencyFund : (inputs.emergencyEnvelopeBalance ?? 0);
  const targetMonths = settings.emergencyFundTargetMonths;
  const emergencyAdequacy = essential > 0 ? emergencyFund / (targetMonths * essential) : 0;

  const grade = (v: number, t: number, inverted: boolean) =>
    inverted ? (v <= t ? "GOOD" : v <= t * 1.2 ? "WARN" : "BAD") : v >= t ? "GOOD" : v >= t * 0.7 ? "WARN" : "BAD";

  const savingsTarget = (settings.savingsRateTargetPct ?? settings.savingsRatioTarget ?? 0) / 100;
  const debtTarget = (settings.debtServiceMaxPct ?? settings.debtServiceRatioTarget ?? 0) / 100;
  const liquidityTarget = settings.liquidityMinMonths ?? settings.liquidityMonthsTarget?.[0] ?? 3;

  return [
    { id: "savings", label: "Savings Ratio", value: savingsRatio, target: savingsTarget || 0.2, inverted: false, unit: "percent", status: grade(savingsRatio, savingsTarget || 0.2, false) },
    { id: "debt", label: "Debt Service Ratio", value: debtRatio, target: debtTarget || 0.3, inverted: true, unit: "percent", status: grade(debtRatio, debtTarget || 0.3, true) },
    { id: "liquidity", label: "Liquidity Ratio", value: liquidityMonths, target: liquidityTarget, inverted: false, unit: "months", status: grade(liquidityMonths, liquidityTarget, false) },
    { id: "emergency", label: "Emergency Fund Adequacy", value: emergencyAdequacy, target: 1, inverted: false, unit: "percent", status: grade(emergencyAdequacy, 1, false) },
  ];
}

/** Rolling monthly averages driven by cashflow_class, not by hardcoded ids. */
export function windowAverages(index: FinanceSnapshotIndex, windowMonths: number, endMonth: string) {
  let income = 0;
  let essential = 0;
  let discretionary = 0;
  let debtService = 0;
  for (let i = 0; i < windowMonths; i++) {
    const month = addMonths(endMonth, -i);
    for (const tx of index.transactionsByMonth.get(month) ?? []) {
      const category = tx.categoryId ? index.categoriesById.get(tx.categoryId) : undefined;
      const cls = category?.cashflowClass;
      const amount = tx.amount;
      if (cls === "INCOME") income += amount;
      else if (cls === "ESSENTIAL_EXPENSE") essential += amount;
      else if (cls === "DISCRETIONARY_EXPENSE") discretionary += amount;
      else if (cls === "DEBT_SERVICE") debtService += amount;
    }
  }
  const months = Math.max(1, windowMonths);
  return {
    avgIncome: Math.round(income / months),
    avgEssential: Math.round(essential / months),
    avgDiscretionary: Math.round(discretionary / months),
    avgDebtService: Math.round(debtService / months),
  };
}

export function sumLiquid(index: FinanceSnapshotIndex) {
  const liquid = [...index.walletsById.values()]
    .filter((w) => !w.isArchived && isZbbWallet(index, w.id) && w.liquidityTier === "LIQUID")
    .reduce((s, w) => s + walletBaseBalance(index, w.id), 0);
  const dedicatedEmergencyFund = [...index.walletsById.values()]
    .filter((w) => !w.isArchived && w.isEmergencyFund && !w.includeInZbb)
    .reduce((s, w) => s + walletBaseBalance(index, w.id), 0);
  return { liquid, dedicatedEmergencyFund };
}

/** Available balance of the emergency envelope, derived from allocations + ledger activity. */
export function emergencyEnvelopeBalance(index: FinanceSnapshotIndex, endMonth: string): number {
  let total = 0;
  for (const category of index.categoriesById.values()) {
    if (!category.isEmergencyFund || category.isSystemManaged) continue;
    for (const allocation of index.allocationsByCategory.get(category.id) ?? []) {
      if ((allocation.monthKey || allocation.month || "") > endMonth) continue;
      total += allocation.assignedAmount;
    }
    for (const [month, byCategory] of index.activityByMonthCategory) {
      if (month > endMonth) continue;
      total += byCategory.get(category.id) ?? 0;
    }
  }
  return total;
}
