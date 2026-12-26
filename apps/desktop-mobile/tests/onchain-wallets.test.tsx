import { beforeEach, describe, expect, it } from "vitest";
import {
  buildCleanSnapshot,
  buildSnapshotIndex,
  computeNetWorthNow,
  computePortfolio,
  validateJournalBalance,
  walletBaseBalance,
} from "@herta/core-engine";
import { createInMemoryDatabase } from "@herta/database-sync";
import { reconcileOnChainWithPortfolio, type HttpTransport } from "@herta/importers-feeds";
import { commitOnChainReconciliation } from "../src/lib/onchain-commit";
import { useHerTa } from "../src/lib/store";

const VALID_EVM = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const VALID_SOL = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";

describe("On-chain atomic reconciliation commit (InMemoryRepository)", () => {
  it("auto-registers untracked crypto asset, commits balanced BUY, DIVIDEND_UNIT, and SELL reconciliations with CRDT metadata", async () => {
    const db = createInMemoryDatabase({ seed: buildCleanSnapshot() });
    await db.createWallet({
      id: "wal-crypto",
      name: "Crypto Exchange",
      typeId: "wt-broker",
      currency: "IDR",
      institution: "Self-Custody",
      initialBalance: 100_000_000,
      includeInZbb: false,
    });

    const walletBefore = walletBaseBalance(buildSnapshotIndex(db.snapshot()), "wal-crypto");

    // 1. Reconcile untracked ETH (+1.5 ETH @ Rp 50,000,000 via BUY)
    const buyResult = await commitOnChainReconciliation(db, {
      chain: "ethereum",
      symbol: "ETH",
      assetName: "Ethereum",
      side: "BUY",
      quantity: 1.5,
      unitPriceBase: 50_000_000,
      walletId: "wal-crypto",
      date: "2026-12-08",
      publicAddress: VALID_EVM,
    });

    expect(buyResult.registeredAsset).toBe(true);
    let snap = db.snapshot();
    expect(validateJournalBalance(snap.journalEntries).balanced).toBe(true);
    expect(snap.assets.filter((a) => !a.deletedAt && a.symbol === "ETH")).toHaveLength(1);
    expect(walletBaseBalance(buildSnapshotIndex(snap), "wal-crypto")).toBe(walletBefore - 75_000_000);

    let portfolio = computePortfolio(buildSnapshotIndex(snap));
    let ethHolding = portfolio.holdings.find((h) => h.asset.symbol === "ETH")!;
    expect(ethHolding.quantity).toBeCloseTo(1.5, 9);
    expect(ethHolding.costBasis).toBe(75_000_000);

    // 2. Positive staking drift (+0.5 ETH via DIVIDEND_UNIT @ 0 cost basis) - must NOT debit cash wallet
    const divResult = await commitOnChainReconciliation(db, {
      chain: "ethereum",
      symbol: "ETH",
      assetName: "Ethereum",
      side: "DIVIDEND_UNIT",
      quantity: 0.5,
      unitPriceBase: 0,
      walletId: "wal-crypto",
      date: "2026-12-08",
    });

    expect(divResult.registeredAsset).toBe(false);
    snap = db.snapshot();
    expect(validateJournalBalance(snap.journalEntries).balanced).toBe(true);
    expect(walletBaseBalance(buildSnapshotIndex(snap), "wal-crypto")).toBe(walletBefore - 75_000_000);
    portfolio = computePortfolio(buildSnapshotIndex(snap));
    ethHolding = portfolio.holdings.find((h) => h.asset.symbol === "ETH")!;
    expect(ethHolding.quantity).toBeCloseTo(2.0, 9);
    expect(ethHolding.costBasis).toBe(75_000_000);

    // 3. Negative drift (-0.5 ETH via SELL @ Rp 60,000,000)
    const sellResult = await commitOnChainReconciliation(db, {
      chain: "ethereum",
      symbol: "ETH",
      assetName: "Ethereum",
      side: "SELL",
      quantity: 0.5,
      unitPriceBase: 60_000_000,
      walletId: "wal-crypto",
      date: "2026-12-08",
    });
    expect(sellResult.registeredAsset).toBe(false);

    snap = db.snapshot();
    expect(validateJournalBalance(snap.journalEntries).balanced).toBe(true);
    portfolio = computePortfolio(buildSnapshotIndex(snap));
    ethHolding = portfolio.holdings.find((h) => h.asset.symbol === "ETH")!;
    expect(ethHolding.quantity).toBeCloseTo(1.5, 9);
    // Avg cost before sell = 75M / 2 = 37.5M per ETH; sold 0.5 ETH = 18.75M cost vs 30M proceeds -> +11.25M realized PnL
    expect(ethHolding.realizedPnL).toBe(11_250_000);

    // CRDT metadata & importHash present on every reconciliation transaction
    const reconcileTxs = snap.transactions.filter((t) => t.importSource === "ONCHAIN_RECONCILE");
    expect(reconcileTxs).toHaveLength(3);
    for (const tx of reconcileTxs) {
      expect(tx.importHash).toMatch(/^onchain:reconcile:/);
      expect(tx.hlcTimestamp).toBeTruthy();
      expect(tx.deviceId).toBeTruthy();
      expect(tx.deletedAt).toBeNull();
    }
    expect(snap.crdtOplog.length).toBeGreaterThan(0);
  });
});

describe("useHerTa on-chain store wiring and passive-sync safety invariant", () => {
  beforeEach(async () => {
    await useHerTa.getState().resetAllData();
  });

  it("never mutates ledger on background sync and updates portfolio/net worth only on explicit reconcile", async () => {
    await useHerTa.getState().addAccount({
      name: "Crypto Vault",
      group: "Investment Cash",
      currency: "IDR",
      openingBalance: 0,
      includeInZbb: false,
    });
    const cryptoWallet = useHerTa.getState().wallets.find((w) => w.name === "Crypto Vault")!;

    useHerTa.getState().addWatchWallet({
      label: "Main SOL",
      chain: "solana",
      address: VALID_SOL,
      linkedWalletId: cryptoWallet.id,
      trackedTokens: [],
    });
    expect(useHerTa.getState().onChainWallets).toHaveLength(1);

    const txCountBefore = useHerTa.getState().transactions.length;
    const jeCountBefore = useHerTa.getState().journalEntries.length;
    const tradeCountBefore = useHerTa.getState().trades.length;
    const assetCountBefore = useHerTa.getState().assets.length;

    const mockTransport: HttpTransport = async (_url, init) => {
      const payload = JSON.parse(init?.body ?? "{}") as { method: string };
      if (payload.method === "getBalance") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: 4_000_000_000 } }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ jsonrpc: "2.0", id: 2, result: { value: [] } }),
      };
    };

    // Background/explicit balance sync is strictly read-only on ledger
    await useHerTa.getState().syncOnChainBalances({ force: true, transport: mockTransport });

    expect(useHerTa.getState().onChainSnapshots).toHaveLength(1);
    expect(useHerTa.getState().onChainSnapshots[0].balances[0].formattedBalance).toBe("4");
    expect(useHerTa.getState().transactions.length).toBe(txCountBefore);
    expect(useHerTa.getState().journalEntries.length).toBe(jeCountBefore);
    expect(useHerTa.getState().trades.length).toBe(tradeCountBefore);
    expect(useHerTa.getState().assets.length).toBe(assetCountBefore);

    // Reconciliation shows UNTRACKED_ASSET for SOL (4 SOL)
    const stateBeforeReconcile = useHerTa.getState();
    const snapBefore = {
      walletTypes: stateBeforeReconcile.walletTypes,
      wallets: stateBeforeReconcile.wallets,
      transactionTypes: stateBeforeReconcile.transactionTypes,
      categoryGroups: stateBeforeReconcile.categoryGroups,
      categories: stateBeforeReconcile.categories,
      transactions: stateBeforeReconcile.transactions,
      journalEntries: stateBeforeReconcile.journalEntries,
      categorizationRules: stateBeforeReconcile.rules,
      budgetAllocations: stateBeforeReconcile.allocations,
      recurringSchedules: stateBeforeReconcile.recurring,
      assets: stateBeforeReconcile.assets,
      assetLots: stateBeforeReconcile.lots,
      assetTrades: stateBeforeReconcile.trades,
      marketPrices: stateBeforeReconcile.prices,
      debtProfiles: stateBeforeReconcile.debts,
      debtPayoffPlans: [stateBeforeReconcile.payoffPlan],
      healthCheckupSettings: [stateBeforeReconcile.healthSettings],
      watchWallets: [],
      appSettings: [],
      localConfig: [],
      crdtOplog: [],
      syncMetadata: [],
      syncConflicts: [],
    };
    const rowsBefore = reconcileOnChainWithPortfolio({
      snapshots: stateBeforeReconcile.onChainSnapshots,
      portfolio: computePortfolio(buildSnapshotIndex(snapBefore)),
      assets: stateBeforeReconcile.assets,
      marketPrices: stateBeforeReconcile.prices,
    });
    expect(rowsBefore.find((r) => r.symbol === "SOL")?.status).toBe("UNTRACKED_ASSET");

    const indexBefore = buildSnapshotIndex(snapBefore);
    const nwBefore = computeNetWorthNow(indexBefore, computePortfolio(indexBefore)).net;

    // Explicit user-confirmed Reconcile via DIVIDEND_UNIT @ Rp 3,000,000 -> +Rp 12,000,000 net worth
    await useHerTa.getState().reconcileOnChainPosition({
      chain: "solana",
      symbol: "SOL",
      assetName: "Solana",
      side: "DIVIDEND_UNIT",
      quantity: 4,
      unitPriceBase: 3_000_000,
      walletId: cryptoWallet.id,
    });

    const stateAfter = useHerTa.getState();
    const snapAfter = {
      ...snapBefore,
      transactions: stateAfter.transactions,
      journalEntries: stateAfter.journalEntries,
      assets: stateAfter.assets,
      assetTrades: stateAfter.trades,
      marketPrices: stateAfter.prices,
    };
    expect(validateJournalBalance(stateAfter.journalEntries).balanced).toBe(true);
    const portfolioAfter = computePortfolio(buildSnapshotIndex(snapAfter));
    expect(portfolioAfter.holdings.find((h) => h.asset.symbol === "SOL")?.quantity).toBe(4);
    expect(computeNetWorthNow(buildSnapshotIndex(snapAfter), portfolioAfter).net).toBe(nwBefore + 12_000_000);

    const rowsAfter = reconcileOnChainWithPortfolio({
      snapshots: stateAfter.onChainSnapshots,
      portfolio: portfolioAfter,
      assets: stateAfter.assets,
      marketPrices: stateAfter.prices,
    });
    expect(rowsAfter.find((r) => r.symbol === "SOL")?.status).toBe("MATCHED");
  });
});
