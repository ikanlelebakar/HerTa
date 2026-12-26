import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  addMonths,
  buildSnapshotIndex,
  computeBudgetTimeline,
  computeHealthRatios,
  computeNetWorthNow,
  computePortfolio,
  debtPayoffPlans as defaultDebtPayoffPlans,
  emergencyEnvelopeBalance,
  healthCheckupSettings as defaultHealthCheckupSettings,
  interestSaved,
  simulatePayoff,
  sumLiquid,
  windowAverages,
  type BudgetMonthComputed,
  type FinanceSnapshot,
  walletBalancesByStatus,
  type HealthInputs,
  type Transaction,
} from "@herta/core-engine";
import {
  reconcileOnChainWithPortfolio,
  type ColumnMapping,
  type DateFormat,
} from "@herta/importers-feeds";
import type { CommitOnChainReconciliationInput } from "./onchain-commit";
import { useHerTa } from "./store";

/** Every aggregate is a pure core-engine selector over one indexed snapshot. */
const KEYS = {
  budget: (m: string) => ["budget", m] as const,
  portfolio: ["portfolio"] as const,
  netWorth: ["netWorth"] as const,
  debt: ["debt"] as const,
  health: ["health"] as const,
  transactions: ["transactions"] as const,
  accounts: ["accounts"] as const,
};

export type WalletBalanceView = ReturnType<typeof walletBalancesByStatus>;

function useIndex() {
  const s = useHerTa();
  return useMemo(() => {
    const snapshot: FinanceSnapshot = {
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
    return buildSnapshotIndex(snapshot);
  }, [s.walletTypes, s.transactionTypes, s.categoryGroups, s.wallets, s.categories, s.transactions, s.journalEntries, s.rules, s.allocations, s.recurring, s.assets, s.lots, s.trades, s.prices, s.debts, s.payoffPlan, s.healthSettings]);
}

export function useBudgetMonth(month: string) {
  const index = useIndex();
  const data = useMemo(() => {
    const start = addMonths(month, -6);
    return computeBudgetTimeline(index, start, month).at(-1) as BudgetMonthComputed;
  }, [index, month]);
  return useQuery({
    queryKey: [
      ...KEYS.budget(month), data.readyToAssign, data.totalAssigned,
      data.envelopes.length, data.envelopes.map((e) => `${e.categoryId}:${e.activity}:${e.available}`).join("|"),
    ],
    queryFn: () => data,
    initialData: data,
    staleTime: Infinity,
  });
}

export function usePortfolio() {
  const index = useIndex();
  const data = useMemo(() => computePortfolio(index), [index]);
  return useQuery({
    queryKey: [
      ...KEYS.portfolio,
      data.marketValue,
      data.costBasis,
      data.realizedPnL,
      data.holdings.map((h) => `${h.asset.id}:${h.quantity}:${h.costBasis}:${h.price}`).join("|"),
    ],
    queryFn: () => data,
    initialData: data,
    staleTime: Infinity,
  });
}

export function useNetWorth() {
  const index = useIndex();
  const history = useHerTa((s) => s.netWorthHistory);
  const portfolio = usePortfolio().data;
  const live = useMemo(() => computeNetWorthNow(index, portfolio), [index, portfolio]);
  return useQuery({
    queryKey: [...KEYS.netWorth, live.net],
    queryFn: () => ({ ...live, history }),
    initialData: { ...live, history },
    staleTime: Infinity,
  });
}

export function usePayoff() {
  const index = useIndex();
  const data = useMemo(() => {
    const plan = index.snapshot.debtPayoffPlans[0] ?? defaultDebtPayoffPlans[0];
    const debts = index.snapshot.debtProfiles;
    return { result: simulatePayoff(debts, plan), saved: interestSaved(debts, plan) };
  }, [index]);
  return useQuery({ queryKey: [...KEYS.debt, data.result.totalInterest], queryFn: () => data, initialData: data, staleTime: Infinity });
}

export function useHealth() {
  const index = useIndex();
  const endMonth = useHerTa((s) => s.activeMonth);
  const data = useMemo(() => {
    const settings = index.snapshot.healthCheckupSettings[0] ?? defaultHealthCheckupSettings[0];
    const averages = windowAverages(index, settings.evaluationWindowMonths, endMonth);
    const { liquid, dedicatedEmergencyFund } = sumLiquid(index);
    const scheduledDebtService = index.snapshot.debtProfiles.reduce((sum, d) => sum + d.minimumPayment, 0);
    const debtService = averages.avgDebtService > 0 ? averages.avgDebtService : scheduledDebtService;
    const inputs: HealthInputs = {
      monthlyIncome: averages.avgIncome,
      monthlyDebtService: debtService,
      liquidCash: liquid,
      dedicatedEmergencyFund,
      emergencyEnvelopeBalance: emergencyEnvelopeBalance(index, endMonth),
      monthlyEssentialExpenses: averages.avgEssential + debtService,
    };
    const ratios = computeHealthRatios(inputs, settings);
    const score = Math.max(0, Math.min(100, Math.round(
      ratios.reduce((s, r) => {
        const pct = r.inverted ? Math.max(0, 1 - (r.value - r.target) / Math.max(r.target, 0.001)) : Math.min(1, Math.max(0, r.value / Math.max(r.target, 0.001)));
        return s + pct * 25;
      }, 0),
    )));
    return { ratios, inputs, score };
  }, [index, endMonth]);
  return useQuery({ queryKey: [...KEYS.health, data.score], queryFn: () => data, initialData: data, staleTime: Infinity });
}

export function useTransactionsQuery() {
  const transactions = useHerTa((s) => s.transactions);
  return useQuery({ queryKey: [...KEYS.transactions, transactions.length], queryFn: () => transactions, initialData: transactions, staleTime: Infinity });
}

/** All account figures come from one indexed ledger view. */
export function useLedgerBalances() {
  const index = useIndex();
  const wallets = useHerTa((s) => s.wallets);
  const data = useMemo(() => {
    const balances: Record<string, WalletBalanceView> = {};
    for (const wallet of wallets) balances[wallet.id] = walletBalancesByStatus(index, wallet.id);
    return balances;
  }, [index, wallets]);
  return useQuery({
    queryKey: [...KEYS.accounts, Object.entries(data).map(([id, b]) => `${id}:${b.balance}:${b.cleared}:${b.uncleared}`).join("|")],
    queryFn: () => data,
    initialData: data,
    staleTime: Infinity,
  });
}

export function useInvalidateAll() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries();
}

export function useAddTransaction() {
  const add = useHerTa((s) => s.addTransaction);
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async (t: Parameters<typeof add>[0]) => add(t),
    onSuccess: invalidate,
  });
}

export function useUpdateTransaction() {
  const update = useHerTa((s) => s.updateTransaction);
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: Partial<Transaction> }) => update(id, patch),
    onSuccess: invalidate,
  });
}

export function useImportStatementFile() {
  const importFile = useHerTa((s) => s.importStatementFile);
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async ({ file, walletId, options }: {
      file: File;
      walletId: string;
      options?: { mapping?: Partial<ColumnMapping>; sheetName?: string; dateFormat?: DateFormat };
    }) => importFile(file, walletId, options),
    onSuccess: invalidate,
  });
}

export function useCommitImport() {
  const commit = useHerTa((s) => s.commitImport);
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async (walletId?: string) => commit(walletId),
    onSuccess: invalidate,
  });
}

export function useSaveImportRule() {
  const saveRule = useHerTa((s) => s.saveRuleFromRow);
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async (id: string) => saveRule(id),
    onSuccess: invalidate,
  });
}

export function useFetchIbkrFlex() {
  const fetchFlex = useHerTa((s) => s.fetchIbkrFlex);
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async (walletId?: string) => fetchFlex(walletId),
    onSuccess: invalidate,
  });
}

export function useImportIbkrFlexXml() {
  const importXml = useHerTa((s) => s.importIbkrFlexXml);
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async ({ xmlOrFile, walletId }: { xmlOrFile: string | File; walletId: string }) =>
      importXml(xmlOrFile, walletId),
    onSuccess: invalidate,
  });
}

export function useCommitIbkrImport() {
  const commit = useHerTa((s) => s.commitIbkrPreview);
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async (walletId?: string) => commit(walletId),
    onSuccess: invalidate,
  });
}

export function useOnChainReconciliation() {
  const portfolio = usePortfolio().data;
  const snapshots = useHerTa((s) => s.onChainSnapshots);
  const assets = useHerTa((s) => s.assets);
  const prices = useHerTa((s) => s.prices);
  return useMemo(
    () =>
      reconcileOnChainWithPortfolio({
        snapshots,
        portfolio,
        assets,
        marketPrices: prices,
      }),
    [snapshots, portfolio, assets, prices],
  );
}

export function useReconcileOnChainPosition() {
  const reconcile = useHerTa((s) => s.reconcileOnChainPosition);
  const invalidate = useInvalidateAll();
  return useMutation({
    mutationFn: async (input: CommitOnChainReconciliationInput) => reconcile(input),
    onSuccess: invalidate,
  });
}

export function useSearchTransactions(q: string) {
  const transactions = useHerTa((s) => s.transactions);
  return useMemo(() => {
    if (!q.trim()) return transactions.slice(0, 5);
    const needle = q.toLowerCase();
    return transactions.filter((t) => t.payee?.toLowerCase().includes(needle) || String(t.amount).includes(needle)).slice(0, 8);
  }, [transactions, q]);
}
