import type {
  Asset,
  AssetTrade,
  BudgetAllocation,
  Category,
  FinanceSnapshot,
  JournalEntry,
  MarketPrice,
  RecurringTemplate,
  Transaction,
  Wallet,
  WalletType,
} from "../types";

/**
 * Single-pass index over the RAM snapshot. Every formula queries this instead
 * of re-filtering raw arrays. Tombstoned rows are excluded from all indexes.
 */
export interface FinanceSnapshotIndex {
  snapshot: FinanceSnapshot;
  walletsById: Map<string, Wallet>;
  walletTypesById: Map<string, WalletType>;
  categoriesById: Map<string, Category>;
  entriesByTransaction: Map<string, JournalEntry[]>;
  entriesByWallet: Map<string, JournalEntry[]>;
  entriesByCategory: Map<string, JournalEntry[]>;
  entriesByAsset: Map<string, JournalEntry[]>;
  entriesByMonth: Map<string, JournalEntry[]>;
  transactionsByMonth: Map<string, Transaction[]>;
  transactionsById: Map<string, Transaction>;
  allocationsByMonth: Map<string, BudgetAllocation[]>;
  allocationsByCategory: Map<string, BudgetAllocation[]>;
  tradesByAsset: Map<string, AssetTrade[]>;
  tradesByTransaction: Map<string, AssetTrade[]>;
  priceBySymbol: Map<string, MarketPrice>;
  assetsById: Map<string, Asset>;
  recurringByWallet: Map<string, RecurringTemplate[]>;
  /** month -> category -> signed base activity on real (non-nominal) accounts. */
  activityByMonthCategory: Map<string, Map<string, number>>;
  months: string[];
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function live<T extends { deletedAt?: string | null }>(row: T): boolean {
  return !row.deletedAt;
}

export function buildSnapshotIndex(snapshot: FinanceSnapshot): FinanceSnapshotIndex {
  const walletsById = new Map<string, Wallet>();
  for (const w of snapshot.wallets) if (live(w)) walletsById.set(w.id, w);

  const walletTypesById = new Map<string, WalletType>();
  for (const t of snapshot.walletTypes) if (live(t)) walletTypesById.set(t.id, t);

  const categoriesById = new Map<string, Category>();
  for (const c of snapshot.categories) if (live(c)) categoriesById.set(c.id, c);

  const transactionsByMonth = new Map<string, Transaction[]>();
  const transactionsById = new Map<string, Transaction>();
  for (const t of snapshot.transactions) {
    if (!live(t)) continue;
    transactionsById.set(t.id, t);
    push(transactionsByMonth, t.date.slice(0, 7), t);
  }

  const entriesByTransaction = new Map<string, JournalEntry[]>();
  const entriesByWallet = new Map<string, JournalEntry[]>();
  const entriesByCategory = new Map<string, JournalEntry[]>();
  const entriesByAsset = new Map<string, JournalEntry[]>();
  const entriesByMonth = new Map<string, JournalEntry[]>();
  const activityByMonthCategory = new Map<string, Map<string, number>>();

  for (const e of snapshot.journalEntries) {
    if (!live(e)) continue;
    push(entriesByTransaction, e.transactionId, e);
    const month = transactionsById.get(e.transactionId)?.date.slice(0, 7) ?? "";
    if (month) push(entriesByMonth, month, e);
    if (e.walletId) push(entriesByWallet, e.walletId, e);
    if (e.categoryId) {
      push(entriesByCategory, e.categoryId, e);
      if (month && e.walletId) {
        let byCategory = activityByMonthCategory.get(month);
        if (!byCategory) {
          byCategory = new Map<string, number>();
          activityByMonthCategory.set(month, byCategory);
        }
        byCategory.set(e.categoryId, (byCategory.get(e.categoryId) ?? 0) + e.baseSignedAmount);
      }
    }
    if (e.assetId) push(entriesByAsset, e.assetId, e);
  }

  const allocationsByMonth = new Map<string, BudgetAllocation[]>();
  const allocationsByCategory = new Map<string, BudgetAllocation[]>();
  for (const a of snapshot.budgetAllocations) {
    if (!live(a)) continue;
    const month = a.monthKey || a.month || "";
    push(allocationsByMonth, month, a);
    push(allocationsByCategory, a.categoryId, a);
  }

  const tradesByAsset = new Map<string, AssetTrade[]>();
  const tradesByTransaction = new Map<string, AssetTrade[]>();
  for (const t of snapshot.assetTrades) {
    if (!live(t)) continue;
    push(tradesByAsset, t.assetId, t);
    if (t.transactionId) push(tradesByTransaction, t.transactionId, t);
  }

  const priceBySymbol = new Map<string, MarketPrice>();
  for (const p of snapshot.marketPrices) priceBySymbol.set(p.symbol, p);

  const assetsById = new Map<string, Asset>();
  for (const a of snapshot.assets) if (live(a)) assetsById.set(a.id, a);

  const recurringByWallet = new Map<string, RecurringTemplate[]>();
  for (const r of snapshot.recurringSchedules) {
    if (live(r)) push(recurringByWallet, r.walletId, r);
  }

  const months = new Set<string>([...transactionsByMonth.keys(), ...allocationsByMonth.keys(), ...entriesByMonth.keys()]);

  return {
    snapshot,
    walletsById,
    walletTypesById,
    categoriesById,
    entriesByTransaction,
    entriesByWallet,
    entriesByCategory,
    entriesByAsset,
    entriesByMonth,
    transactionsByMonth,
    transactionsById,
    allocationsByMonth,
    allocationsByCategory,
    tradesByAsset,
    tradesByTransaction,
    priceBySymbol,
    assetsById,
    recurringByWallet,
    activityByMonthCategory,
    months: [...months].sort(),
  };
}

/** Balance of a wallet derived from the ledger, never from a stored column. */
export function walletBalance(index: FinanceSnapshotIndex, walletId: string): number {
  const wallet = index.walletsById.get(walletId);
  const initial = wallet?.initialBalance ?? 0;
  const entries = index.entriesByWallet.get(walletId) ?? [];
  return initial + entries.reduce((s, e) => s + e.baseSignedAmount, 0);
}

/** Base-currency balance of a wallet (all entries converted at posting time). */
export function walletBaseBalance(index: FinanceSnapshotIndex, walletId: string): number {
  const wallet = index.walletsById.get(walletId);
  const initial = wallet?.initialBalance ?? 0;
  const entries = index.entriesByWallet.get(walletId) ?? [];
  return initial + entries.reduce((s, e) => s + e.baseSignedAmount, 0);
}

/** Master-data-driven behavior lookup — no hardcoded type or wallet ids. */
/** Cleared/pending split derived from ledger entries; never reads a stale wallet balance field. */
export function walletBalancesByStatus(index: FinanceSnapshotIndex, walletId: string): {
  balance: number;
  cleared: number;
  uncleared: number;
} {
  const wallet = index.walletsById.get(walletId);
  if (!wallet) return { balance: 0, cleared: 0, uncleared: 0 };
  let cleared = 0;
  let uncleared = 0;
  for (const entry of index.entriesByWallet.get(walletId) ?? []) {
    if (entry.deletedAt) continue;
    const status = index.transactionsById.get(entry.transactionId)?.status;
    if (status === "PENDING") uncleared += entry.baseSignedAmount;
    else cleared += entry.baseSignedAmount;
  }
  return {
    balance: wallet.initialBalance + cleared + uncleared,
    cleared: wallet.initialBalance + cleared,
    uncleared,
  };
}

export function isLiability(index: FinanceSnapshotIndex, walletId?: string | null): boolean {
  if (!walletId) return false;
  const wallet = index.walletsById.get(walletId);
  if (!wallet) return false;
  return index.walletTypesById.get(wallet.typeId)?.accountingNature === "LIABILITY";
}

export function isZbbWallet(index: FinanceSnapshotIndex, walletId?: string | null): boolean {
  if (!walletId) return false;
  return index.walletsById.get(walletId)?.includeInZbb === true;
}
