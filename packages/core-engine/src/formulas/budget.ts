import type { CashflowClass, JournalEntry, Transaction } from "../types";
import { addMonths } from "../money";
import type { FinanceSnapshotIndex } from "./snapshot";
import { isLiability, isZbbWallet, walletBaseBalance } from "./snapshot";

/** Legacy seeded id kept for the demo UI; behavior is resolved via linkedWalletId. */
export const CC_BILL_CATEGORY_ID = "cat-cc-bill";

export interface EnvelopeComputed {
  categoryId: string;
  assigned: number;
  activity: number;
  available: number;
  rolloverIn: number;
  overspent: boolean;
  ccReserved: number;
}

export interface BudgetMonthComputed {
  envelopes: EnvelopeComputed[];
  readyToAssign: number;
  totalAssigned: number;
  totalLiquidCash: number;
  uncoveredOverspending: number;
  ccBill: EnvelopeComputed;
  /** Positive surplus returned to Ready to Assign under rollover rule 2. */
  sweptToReady: number;
  /** Cash overspending carried into next month's Ready to Assign under rule 3. */
  cashOverspending: number;
}

function allocationEnabled(index: FinanceSnapshotIndex, month: string, categoryId: string): boolean {
  const rows = index.allocationsByMonth.get(month) ?? [];
  return rows.find((a) => a.categoryId === categoryId)?.rolloverEnabled ?? true;
}

function isInflow(index: FinanceSnapshotIndex, transactionId: string): boolean {
  const tx: Transaction | undefined = index.transactionsById.get(transactionId);
  if (!tx) return false;
  const meta = index.snapshot.transactionTypes.find((t) => t.id === tx.type);
  if (meta && !meta.deletedAt) return meta.flowBehavior === "INFLOW";
  return tx.type === "INCOME";
}

function isCategorizedCcSpend(index: FinanceSnapshotIndex, e: JournalEntry, ccEnvelopeIds: Set<string>): boolean {
  return Boolean(e.walletId && isLiability(index, e.walletId) && e.categoryId && !ccEnvelopeIds.has(e.categoryId));
}

/** Zero-based budget for one month. liquidity, activity and rollover all derive from the ledger. */
export function computeBudgetMonth(
  index: FinanceSnapshotIndex,
  month: string,
  rolloverIn: Map<string, number>,
  priorReadyToAssign?: number,
  sweepBack = 0,
  deficitCarry = 0,
): BudgetMonthComputed {
  const allocations = index.allocationsByMonth.get(month) ?? [];
  const assignedOf = new Map<string, number>();
  let totalAssigned = 0;
  for (const a of allocations) {
    assignedOf.set(a.categoryId, (assignedOf.get(a.categoryId) ?? 0) + a.assignedAmount);
    totalAssigned += a.assignedAmount;
  }

  const activityOf = index.activityByMonthCategory.get(month) ?? new Map<string, number>();
  const monthEntries: JournalEntry[] = index.entriesByMonth.get(month) ?? [];
  const ccEnvelopes = [...index.categoriesById.values()].filter((c) => c.isSystemManaged && c.linkedWalletId);
  const ccEnvelopeIds = new Set(ccEnvelopes.map((c) => c.id));

  const ccNetByCategory = new Map<string, number>();
  let paymentsToCc = 0;
  for (const e of monthEntries) {
    if (isCategorizedCcSpend(index, e, ccEnvelopeIds) && e.categoryId) {
      ccNetByCategory.set(e.categoryId, (ccNetByCategory.get(e.categoryId) ?? 0) - e.baseSignedAmount);
    }
    if (e.categoryId && ccEnvelopeIds.has(e.categoryId) && e.walletId && isZbbWallet(index, e.walletId) && e.baseSignedAmount < 0) {
      paymentsToCc -= e.baseSignedAmount;
    }
  }

  const envelopes: EnvelopeComputed[] = [];
  const reservedByCategory = new Map<string, number>();

  for (const category of index.categoriesById.values()) {
    if (category.isArchived || ccEnvelopeIds.has(category.id)) continue;
    const assigned = assignedOf.get(category.id) ?? 0;
    const activity = activityOf.get(category.id) ?? 0;
    const rollover = rolloverIn.get(category.id) ?? 0;
    let available = rollover + assigned + activity;
    const ccNet = ccNetByCategory.get(category.id) ?? 0;
    const availableBefore = rollover + assigned + activity + Math.max(0, ccNet);
    const ccReserved = Math.min(Math.max(0, ccNet), Math.max(0, availableBefore));
    reservedByCategory.set(category.id, ccReserved);

    envelopes.push({
      categoryId: category.id,
      assigned,
      activity,
      available,
      rolloverIn: rollover,
      overspent: available < 0,
      ccReserved,
    });
  }

  const ccBillCategories = ccEnvelopes.length
    ? ccEnvelopes
    : [...index.categoriesById.values()].filter((c) => c.id === CC_BILL_CATEGORY_ID);
  let ccAssigned = 0;
  let ccRollover = 0;
  let coveredCcSpending = 0;
  for (const c of ccBillCategories) {
    ccAssigned += assignedOf.get(c.id) ?? 0;
    ccRollover += rolloverIn.get(c.id) ?? 0;
  }
  for (const reserved of reservedByCategory.values()) coveredCcSpending += reserved;
  const ccAvailable = ccRollover + ccAssigned + coveredCcSpending - paymentsToCc;
  const ccBill: EnvelopeComputed = {
    categoryId: ccBillCategories[0]?.id ?? CC_BILL_CATEGORY_ID,
    assigned: ccAssigned,
    activity: coveredCcSpending - paymentsToCc,
    available: ccAvailable,
    rolloverIn: ccRollover,
    overspent: ccAvailable < 0,
    ccReserved: coveredCcSpending,
  };

  const totalLiquidCash = [...index.walletsById.values()]
    .filter((w) => !w.isArchived && isZbbWallet(index, w.id))
    .reduce((s, w) => s + walletBaseBalance(index, w.id), 0);

  let inflow = 0;
  for (const e of monthEntries) {
    if (e.baseSignedAmount > 0 && e.walletId && isZbbWallet(index, e.walletId) && isInflow(index, e.transactionId)) {
      inflow += e.baseSignedAmount;
    }
  }
  const baseCash = [...index.walletsById.values()]
    .filter((w) => !w.isArchived && isZbbWallet(index, w.id))
    .reduce((s, w) => s + w.initialBalance, 0);
  const readyToAssign =
    (priorReadyToAssign ?? baseCash) + inflow - totalAssigned + sweepBack - deficitCarry;

  const uncoveredOverspending = envelopes.reduce((s, e) => s + Math.max(0, -e.available), 0);

  return {
    envelopes,
    readyToAssign,
    totalAssigned,
    totalLiquidCash,
    uncoveredOverspending,
    ccBill,
    sweptToReady: sweepBack,
    cashOverspending: deficitCarry,
  };
}

/** Rollover into `month` from the computed previous month. */
export function rolloverFor(
  index: FinanceSnapshotIndex,
  previous: BudgetMonthComputed | null,
  month: string,
): Map<string, number> {
  const map = new Map<string, number>();
  if (!previous || month.startsWith("1900")) return map;
  const previousMonth = addMonths(month, -1);
  for (const envelope of [...previous.envelopes, previous.ccBill]) {
    const enabled = allocationEnabled(index, previousMonth, envelope.categoryId);
    const category = index.categoriesById.get(envelope.categoryId);
    if (category?.isSystemManaged) {
      map.set(envelope.categoryId, Math.max(0, envelope.available));
    } else if (envelope.available > 0 && enabled) {
      // Rule 1: positive surplus with rollover enabled carries forward.
      map.set(envelope.categoryId, envelope.available);
    }
    // Rules 2 & 3 both yield a zero rollover; rule 2 returns the surplus to RTA
    // and rule 3 applies the deficit to next month's RTA in computeBudgetMonth.
  }
  return map;
}

/** One canonical allocation id per (month, category) — shared by every write path. */
export function budgetAllocationId(month: string, categoryId: string): string {
  return `ba-${month}-${categoryId}`;
}

export interface AutoAssignCategory {
  id: string;
  cashflowClass: CashflowClass;
  isArchived?: boolean;
  monthlyTarget?: number;
  rollover?: boolean;
}

export interface AutoAssignment {
  categoryId: string;
  /** Absolute assigned amount, not a delta. */
  assigned: number;
}

/**
 * Cover overspent non-income envelopes first, then fund remaining envelopes by
 * target, in a deterministic order. Income categories never receive funds and
 * the total never exceeds the available Ready to Assign.
 */
export function planAutoAssign(input: {
  computed: BudgetMonthComputed;
  categories: AutoAssignCategory[];
}): AutoAssignment[] {
  const byId = new Map(input.categories.map((category) => [category.id, category]));
  const candidates = input.computed.envelopes.filter((envelope) => {
    const category = byId.get(envelope.categoryId);
    return category && category.cashflowClass !== "INCOME" && !category.isArchived;
  });

  const ordered = [...candidates].sort((a, b) => {
    const aOverspent = a.available < 0;
    const bOverspent = b.available < 0;
    if (aOverspent !== bOverspent) return aOverspent ? -1 : 1;
    if (aOverspent) return a.available - b.available;
    const targetA = byId.get(a.categoryId)?.monthlyTarget ?? 0;
    const targetB = byId.get(b.categoryId)?.monthlyTarget ?? 0;
    return targetB - targetA || a.categoryId.localeCompare(b.categoryId);
  });

  let remaining = Math.max(0, input.computed.readyToAssign);
  const plan: AutoAssignment[] = [];
  for (const envelope of ordered) {
    if (remaining <= 0) break;
    const category = byId.get(envelope.categoryId)!;
    const target = Math.max(envelope.assigned + Math.max(0, -envelope.available), category.monthlyTarget ?? 0);
    const delta = Math.max(0, target - envelope.assigned);
    if (delta === 0) continue;
    const assigned = Math.min(delta, remaining);
    plan.push({ categoryId: envelope.categoryId, assigned: envelope.assigned + assigned });
    remaining -= assigned;
  }
  return plan;
}

/** `"rta"` moves money through Ready to Assign; any other value is an envelope category id. */
export type MoneyMoveParty = "rta" | string;

export interface MoneyMoveValidation {
  ok: boolean;
  reason?: string;
}

/** Envelope-to-envelope and RTA-to-envelope moves validate against live Available balances. */
export function validateMoneyMove(computed: BudgetMonthComputed, from: MoneyMoveParty, to: MoneyMoveParty, amount: number): MoneyMoveValidation {
  if (!Number.isSafeInteger(amount) || amount <= 0) return { ok: false, reason: "Amount must be a positive whole number of minor units." };
  if (from === to) return { ok: false, reason: "Source and destination must be different." };
  if (to === "rta" && from === "rta") return { ok: false, reason: "Source and destination must be different." };

  const availableOf = (party: MoneyMoveParty): number | null => {
    if (party === "rta") return computed.readyToAssign;
    const envelope = [...computed.envelopes, computed.ccBill].find((e) => e.categoryId === party);
    return envelope ? envelope.available : null;
  };

  if (availableOf(from) === null) return { ok: false, reason: "Unknown envelope." };
  if (to !== "rta" && availableOf(to) === null) return { ok: false, reason: "Unknown envelope." };

  const sourceAvailable = availableOf(from) ?? 0;
  if (sourceAvailable < amount) return { ok: false, reason: "Not enough available in the source." };
  return { ok: true };
}

/** Rule 2 returns positive surpluses; rule 3 charges cash deficits to next month's RTA. */
export function rolloverAdjustments(index: FinanceSnapshotIndex, previous: BudgetMonthComputed, previousMonth: string) {
  let sweep = 0;
  let deficit = 0;
  for (const envelope of previous.envelopes) {
    const category = index.categoriesById.get(envelope.categoryId);
    if (category?.isSystemManaged) continue;
    if (envelope.available > 0 && !allocationEnabled(index, previousMonth, envelope.categoryId)) sweep += envelope.available;
    if (envelope.available < 0 && !(envelope.ccReserved > 0)) deficit -= envelope.available;
  }
  return { sweep, deficit };
}

/** Walk a contiguous month range once; each month sees only the previous result. */
export function computeBudgetTimeline(index: FinanceSnapshotIndex, fromMonth: string, toMonth: string): BudgetMonthComputed[] {
  const results: BudgetMonthComputed[] = [];
  let rollover = new Map<string, number>();
  let ready: number | undefined;
  let sweep = 0;
  let deficit = 0;
  let month = fromMonth;
  let guard = 0;
  while (month <= toMonth && guard++ < 240) {
    const computed = computeBudgetMonth(index, month, rollover, ready, sweep, deficit);
    ready = computed.readyToAssign;
    results.push(computed);
    const adjustments = rolloverAdjustments(index, computed, month);
    sweep = adjustments.sweep;
    deficit = adjustments.deficit;
    rollover = rolloverFor(index, computed, addMonths(month, 1));
    month = addMonths(month, 1);
  }
  return results;
}
