import type { DebtPayoffPlan, DebtProfile, PayoffResult, PayoffScheduleRow } from "../types";
import { roundHalfEven } from "../money";
import type { FinanceSnapshotIndex } from "./snapshot";

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function monthLabel(start: string, offset: number): string {
  const [y, m] = start.split("-").map(Number);
  const d = new Date(y, m - 1 + offset, 1);
  return `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`;
}

/** Monthly interest charge for a debt at its current balance. */
export function accrue(debt: DebtProfile, balance: number): number {
  const apr = debt.interestRateApr ?? debt.apr ?? 0;
  const monthly = apr / 100 / 12;
  if (debt.interestCompounding === "FLAT") {
    return roundHalfEven((debt.principalInitial ?? debt.principal ?? 0) * monthly);
  }
  if (debt.interestCompounding === "DAILY") {
    const daily = apr / 100 / 365;
    return roundHalfEven(balance * (Math.pow(1 + daily, 30) - 1));
  }
  return roundHalfEven(balance * monthly);
}

/** Principal actually retired by ledger entries tagged DEBT_PRINCIPAL. */
export function principalFromLedger(index: FinanceSnapshotIndex, walletId: string): number {
  const entries = index.entriesByWallet.get(walletId) ?? [];
  const paid = entries
    .filter((e) => !e.deletedAt && e.entryRole === "DEBT_PRINCIPAL")
    .reduce((s, e) => s + e.baseSignedAmount, 0);
  return Math.max(0, paid);
}

/** Split an installment into its three entry roles; only principal reduces debt. */
export function installmentRoles(total: number, interest: number, fee = 0) {
  const principal = total - interest - fee;
  return {
    principal: Math.max(0, roundHalfEven(principal)),
    interest: roundHalfEven(interest),
    fee: roundHalfEven(fee),
    entryRoles: ["DEBT_PRINCIPAL", "DEBT_INTEREST", "DEBT_FEE"] as const,
  };
}

export type PayoffPlanInput = Pick<DebtPayoffPlan, "strategy"> & Partial<Pick<DebtPayoffPlan, "monthlyExtraBudget" | "extraMonthlyBudget">>;

export function simulatePayoff(debts: DebtProfile[], plan: PayoffPlanInput, startMonth = "2026-12"): PayoffResult {
  const extraMonthly = plan.monthlyExtraBudget ?? plan.extraMonthlyBudget ?? 0;
  type State = { debt: DebtProfile; balance: number; payoffMonth?: string };
  const states: State[] = debts
    .filter((d) => d.isIncludedInPlanner !== false)
    .map((d) => ({ debt: d, balance: d.principal ?? d.principalInitial ?? 0 }));

  const order = (a: State, b: State) => {
    const aprA = a.debt.interestRateApr ?? a.debt.apr ?? 0;
    const aprB = b.debt.interestRateApr ?? b.debt.apr ?? 0;
    return plan.strategy === "SNOWBALL"
      ? a.balance - b.balance || aprB - aprA
      : aprB - aprA || a.balance - b.balance;
  };

  const schedule: PayoffScheduleRow[] = [];
  let totalInterest = 0;
  let month = 0;
  let freedFromPrevious = 0;
  const maxMonths = 600;

  while (states.some((s) => s.balance > 0.5) && month < maxMonths) {
    const label = monthLabel(startMonth, month);
    let extra = extraMonthly + freedFromPrevious;
    let freedThisMonth = 0;

    for (const state of [...states].sort(order)) {
      if (state.balance <= 0.5) continue;
      const interest = accrue(state.debt, state.balance);
      const minimum = state.debt.minimumPayment;
      const payoffNeed = state.balance + interest;
      let payment = Math.min(payoffNeed, minimum) + extra;
      extra = 0;
      let principalPayment = roundHalfEven(Math.min(payment - interest, state.balance));
      if (principalPayment < 0) principalPayment = 0;
      state.balance = roundHalfEven(state.balance - principalPayment);

      if (state.balance <= 0.5) {
        state.balance = 0;
        state.payoffMonth = label;
        // Cascading within the same month: leftover flows to the next target.
        extra = Math.max(0, roundHalfEven(payment - interest - principalPayment));
        freedThisMonth += minimum;
      }
      schedule.push({
        month: label,
        debtId: state.debt.id,
        payment: roundHalfEven(principalPayment + interest),
        interest,
        principal: principalPayment,
        remainingBalance: state.balance,
      });
      totalInterest += interest;
    }

    freedFromPrevious = freedThisMonth;
    month++;
  }

  const perDebtPayoff: Record<string, string> = {};
  for (const state of states) perDebtPayoff[state.debt.id] = state.payoffMonth ?? "—";

  return {
    schedule,
    months: month,
    totalInterest: roundHalfEven(totalInterest),
    payoffDate: schedule.at(-1)?.month ?? monthLabel(startMonth, 0),
    perDebtPayoff,
  };
}

export function totalDebtPrincipal(debts: DebtProfile[]): number {
  return debts.reduce((s, d) => s + (d.principal ?? d.principalInitial ?? 0), 0);
}

/** Minimum-interest projection used for the "interest saved" comparison. */
export function interestSaved(debts: DebtProfile[], plan: PayoffPlanInput): number {
  const baseline = simulatePayoff(debts, { ...plan, monthlyExtraBudget: 0, extraMonthlyBudget: 0 });
  return baseline.totalInterest - simulatePayoff(debts, plan).totalInterest;
}
