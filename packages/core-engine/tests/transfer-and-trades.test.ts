import { describe, expect, it } from "vitest";
import {
  IDX_LOT_SIZE,
  buildCleanSnapshot,
  buildSnapshotIndex,
  calculateTradeOrder,
  computeBudgetTimeline,
  computePortfolio,
  formatTradeQuantity,
  isCrossPoolTransfer,
  orderTransferEnvelopes,
  pickTransferEnvelope,
  postAssetTrade,
  postTransaction,
  sellAccounting,
  validateJournalBalance,
  validatePostingInput,
  validateTransfer,
  walletBalance,
  type AssetTrade,
  type FinanceSnapshot,
  type PostingContext,
  type Wallet,
} from "../src/index";

let seq = 0;
const ctx = (): PostingContext => ({
  hlcTimestamp: `2026-12-01T00:00:00.000Z-${String(++seq).padStart(4, "0")}-test`,
  deviceId: "test",
});

function makeWallet(id: string, typeId: string, name: string, initialBalance: number, includeInZbb: boolean): Wallet {
  return {
    id,
    typeId,
    name,
    institution: name,
    currency: "IDR",
    initialBalance,
    openingBalance: initialBalance,
    includeInNetWorth: true,
    includeInZbb,
    liquidityTier: includeInZbb ? "LIQUID" : "SEMI_LIQUID",
    isEmergencyFund: false,
    isArchived: false,
    archived: false,
    ...ctx(),
  };
}

function transferFixture(): FinanceSnapshot {
  const base = buildCleanSnapshot();
  return {
    ...base,
    wallets: [
      makeWallet("wal-bri", "wt-bank", "BRI", 2_000_000, true),
      makeWallet("wal-krom", "wt-bank", "Krom", 500_000, true),
      makeWallet("wal-stockbit", "wt-broker", "Stockbit", 0, false),
    ],
    budgetAllocations: [
      {
        id: "ba-2026-12-cat-investments",
        monthKey: "2026-12",
        month: "2026-12",
        categoryId: "cat-investments",
        assignedAmount: 1_000_000,
        assigned: 1_000_000,
        rolloverEnabled: true,
        ...ctx(),
      },
    ],
  };
}

describe("cross-pool and intra-ZBB transfer helpers & accounting", () => {
  it("detects cross-pool transfers strictly by includeInZbb mismatch", () => {
    const snap = transferFixture();
    const bri = snap.wallets.find((w) => w.id === "wal-bri")!;
    const krom = snap.wallets.find((w) => w.id === "wal-krom")!;
    const stockbit = snap.wallets.find((w) => w.id === "wal-stockbit")!;

    expect(isCrossPoolTransfer(bri, stockbit)).toBe(true);
    expect(isCrossPoolTransfer(stockbit, bri)).toBe(true);
    expect(isCrossPoolTransfer(bri, krom)).toBe(false);
    expect(isCrossPoolTransfer(stockbit, stockbit)).toBe(false);
    expect(isCrossPoolTransfer(bri, undefined)).toBe(false);
  });

  it("excludes INCOME categories and prioritizes SAVING_INVESTMENT envelopes", () => {
    const clean = buildCleanSnapshot();
    const ordered = orderTransferEnvelopes(clean.categories);
    expect(ordered.length).toBeGreaterThan(0);
    expect(ordered.every((c) => c.cashflowClass !== "INCOME" && !c.isSystemManaged && !c.isArchived)).toBe(true);
    expect(ordered[0].cashflowClass).toBe("SAVING_INVESTMENT");

    const preferred = pickTransferEnvelope(clean.categories);
    expect(preferred?.cashflowClass).toBe("SAVING_INVESTMENT");
    expect(preferred?.id).toBe("cat-investments");
  });

  it("posts ZBB to non-ZBB transfer with envelope, balances ledger, and updates wallets & envelope", () => {
    const snap = transferFixture();
    const indexBefore = buildSnapshotIndex(snap);
    const budgetBefore = computeBudgetTimeline(indexBefore, "2026-12", "2026-12")[0];

    expect(validateTransfer(indexBefore, "wal-bri", "wal-stockbit").ok).toBe(false);
    expect(validateTransfer(indexBefore, "wal-bri", "wal-stockbit", "cat-investments").ok).toBe(true);

    const posted = postTransaction(
      indexBefore,
      {
        id: "tx-cross-1",
        date: "2026-12-05",
        type: "TRANSFER",
        amount: 400_000,
        currency: "IDR",
        fxRate: 1,
        walletId: "wal-bri",
        toWalletId: "wal-stockbit",
        categoryId: "cat-investments",
        payee: "Top up Stockbit",
      },
      ctx(),
    );

    const afterSnap: FinanceSnapshot = {
      ...snap,
      transactions: [...snap.transactions, posted.transaction],
      journalEntries: [...snap.journalEntries, ...posted.journalEntries],
    };

    expect(validateJournalBalance(afterSnap.journalEntries).balanced).toBe(true);

    const indexAfter = buildSnapshotIndex(afterSnap);
    expect(walletBalance(indexAfter, "wal-bri")).toBe(1_600_000);
    expect(walletBalance(indexAfter, "wal-stockbit")).toBe(400_000);

    const budgetAfter = computeBudgetTimeline(indexAfter, "2026-12", "2026-12")[0];
    const invEnv = budgetAfter.envelopes.find((e) => e.categoryId === "cat-investments")!;
    expect(invEnv.activity).toBe(-400_000);
    expect(invEnv.available).toBe(600_000);
    expect(budgetAfter.readyToAssign).toBe(budgetBefore.readyToAssign);
  });

  it("posts non-ZBB to ZBB transfer with envelope and increases envelope available", () => {
    const snap = transferFixture();
    snap.wallets.find((w) => w.id === "wal-stockbit")!.initialBalance = 500_000;
    const indexBefore = buildSnapshotIndex(snap);

    const posted = postTransaction(
      indexBefore,
      {
        id: "tx-cross-in",
        date: "2026-12-06",
        type: "TRANSFER",
        amount: 250_000,
        currency: "IDR",
        fxRate: 1,
        walletId: "wal-stockbit",
        toWalletId: "wal-bri",
        categoryId: "cat-investments",
        payee: "Withdraw from Stockbit",
      },
      ctx(),
    );

    const afterSnap: FinanceSnapshot = {
      ...snap,
      transactions: [...snap.transactions, posted.transaction],
      journalEntries: [...snap.journalEntries, ...posted.journalEntries],
    };

    expect(validateJournalBalance(afterSnap.journalEntries).balanced).toBe(true);
    const indexAfter = buildSnapshotIndex(afterSnap);
    expect(walletBalance(indexAfter, "wal-stockbit")).toBe(250_000);
    expect(walletBalance(indexAfter, "wal-bri")).toBe(2_250_000);
    const budgetAfter = computeBudgetTimeline(indexAfter, "2026-12", "2026-12")[0];
    const invEnv = budgetAfter.envelopes.find((e) => e.categoryId === "cat-investments")!;
    expect(invEnv.activity).toBe(250_000);
    expect(invEnv.available).toBe(1_250_000);
  });

  it("posts intra-ZBB transfer without envelope and leaves Ready to Assign unchanged", () => {
    const snap = transferFixture();
    const indexBefore = buildSnapshotIndex(snap);
    const budgetBefore = computeBudgetTimeline(indexBefore, "2026-12", "2026-12")[0];

    expect(
      validatePostingInput(indexBefore, {
        id: "tx-intra-1",
        date: "2026-12-05",
        type: "TRANSFER",
        amount: 300_000,
        currency: "IDR",
        fxRate: 1,
        walletId: "wal-bri",
        toWalletId: "wal-krom",
      }).ok,
    ).toBe(true);

    const posted = postTransaction(
      indexBefore,
      {
        id: "tx-intra-1",
        date: "2026-12-05",
        type: "TRANSFER",
        amount: 300_000,
        currency: "IDR",
        fxRate: 1,
        walletId: "wal-bri",
        toWalletId: "wal-krom",
      },
      ctx(),
    );

    const afterSnap: FinanceSnapshot = {
      ...snap,
      transactions: [...snap.transactions, posted.transaction],
      journalEntries: [...snap.journalEntries, ...posted.journalEntries],
    };

    expect(validateJournalBalance(afterSnap.journalEntries).balanced).toBe(true);
    const indexAfter = buildSnapshotIndex(afterSnap);
    expect(walletBalance(indexAfter, "wal-bri")).toBe(1_700_000);
    expect(walletBalance(indexAfter, "wal-krom")).toBe(800_000);

    const budgetAfter = computeBudgetTimeline(indexAfter, "2026-12", "2026-12")[0];
    expect(budgetAfter.readyToAssign).toBe(budgetBefore.readyToAssign);
    expect(budgetAfter.envelopes.find((e) => e.categoryId === "cat-investments")?.activity).toBe(0);
  });
});

describe("IDX lot-based and fractional investment trade helpers", () => {
  it("converts 1 IDX lot @ 4000 to 100 shares and 400,000 subtotal with fee math", () => {
    expect(IDX_LOT_SIZE).toBe(100);
    const buy = calculateTradeOrder({
      assetClass: "IDX_STOCK",
      side: "BUY",
      lots: 1,
      pricePerUnit: 4_000,
      fee: 1_500,
    });
    expect(buy).toEqual({
      ok: true,
      quantity: 100,
      lots: 1,
      pricePerUnit: 4_000,
      subtotal: 400_000,
      fee: 1_500,
      totalCashImpact: 401_500,
    });

    const sell = calculateTradeOrder({
      assetClass: "IDX_STOCK",
      side: "SELL",
      lots: 1,
      pricePerUnit: 4_500,
      fee: 2_000,
      heldQuantity: 100,
    });
    expect(sell).toEqual({
      ok: true,
      quantity: 100,
      lots: 1,
      pricePerUnit: 4_500,
      subtotal: 450_000,
      fee: 2_000,
      totalCashImpact: 448_000,
    });
  });

  it("rejects fractional, zero, or negative IDX lots", () => {
    for (const badLots of [0.5, 0.01, 1.5, 0, -2, Number.NaN]) {
      const res = calculateTradeOrder({
        assetClass: "IDX_STOCK",
        side: "BUY",
        lots: badLots,
        pricePerUnit: 4_000,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe("INVALID_LOTS");
    }
  });

  it("computes fractional units by amount (1,000,000 / 500,000,000 = 0.002) and rejects zero price or amount", () => {
    const buy = calculateTradeOrder({
      assetClass: "CRYPTO",
      side: "BUY",
      mode: "AMOUNT",
      amount: 1_000_000,
      pricePerUnit: 500_000_000,
      fee: 5_000,
    });
    expect(buy.ok).toBe(true);
    if (buy.ok) {
      expect(buy.quantity).toBeCloseTo(0.002, 10);
      expect(buy.subtotal).toBe(1_000_000);
      expect(buy.totalCashImpact).toBe(1_005_000);
    }

    const zeroPrice = calculateTradeOrder({
      assetClass: "CRYPTO",
      side: "BUY",
      mode: "AMOUNT",
      amount: 1_000_000,
      pricePerUnit: 0,
    });
    expect(zeroPrice.ok).toBe(false);
    if (!zeroPrice.ok) expect(zeroPrice.code).toBe("INVALID_PRICE");

    const zeroAmount = calculateTradeOrder({
      assetClass: "CRYPTO",
      side: "BUY",
      mode: "AMOUNT",
      amount: 0,
      pricePerUnit: 500_000_000,
    });
    expect(zeroAmount.ok).toBe(false);
    if (!zeroAmount.ok) expect(zeroAmount.code).toBe("INVALID_AMOUNT");
  });

  it("validates SELL quantity against held balance with epsilon and posts balanced 3-line realized PnL", () => {
    const tooMuch = calculateTradeOrder({
      assetClass: "CRYPTO",
      side: "SELL",
      mode: "AMOUNT",
      amount: 1_500_000,
      pricePerUnit: 500_000_000,
      heldQuantity: 0.002,
    });
    expect(tooMuch.ok).toBe(false);
    if (!tooMuch.ok) expect(tooMuch.code).toBe("INSUFFICIENT_HOLDING");

    const exact = calculateTradeOrder({
      assetClass: "CRYPTO",
      side: "SELL",
      mode: "AMOUNT",
      amount: 1_200_000,
      pricePerUnit: 600_000_000,
      fee: 10_000,
      heldQuantity: 0.002,
    });
    expect(exact.ok).toBe(true);
    if (!exact.ok) return;
    expect(exact.quantity).toBeCloseTo(0.002, 10);
    expect(exact.totalCashImpact).toBe(1_190_000);

    const snap: FinanceSnapshot = {
      ...buildCleanSnapshot(),
      assets: [{ id: "ast-btc", symbol: "BTC", name: "Bitcoin", assetClass: "CRYPTO", currencyCode: "IDR", ...ctx() }],
      assetTrades: [
        {
          id: "trd-1",
          assetId: "ast-btc",
          walletId: "wal-stockbit",
          tradeSide: "BUY",
          quantity: 0.002,
          pricePerUnit: 500_000_000,
          feeAmount: 0,
          costBasisDelta: 1_000_000,
          realizedPnl: 0,
          ...ctx(),
        } as AssetTrade,
      ],
      marketPrices: [{ symbol: "BTC", price: 600_000_000, currencyCode: "IDR", updatedAt: "2026-12-05" }],
    };

    const idx = buildSnapshotIndex(snap);
    const acc = sellAccounting(idx, "ast-btc", exact.quantity, exact.totalCashImpact);
    expect(acc.costBasisDelta).toBe(-1_000_000);
    expect(acc.realizedPnl).toBe(190_000);

    const sellEntries = postAssetTrade(
      {
        id: "tx-sell-btc",
        assetId: "ast-btc",
        walletId: "wal-stockbit",
        side: "SELL",
        quantity: exact.quantity,
        pricePerUnit: 600_000_000,
        fee: 10_000,
        date: "2026-12-05",
        currency: "IDR",
        fxRate: 1,
        avgCost: acc.avgCost,
      },
      ctx(),
    );
    expect(sellEntries).toHaveLength(3);
    expect(validateJournalBalance(sellEntries).balanced).toBe(true);

    const portfolio = computePortfolio(idx);
    expect(formatTradeQuantity(portfolio.holdings[0].quantity, "CRYPTO")).toBe("0.002");
    expect(formatTradeQuantity(100, "IDX_STOCK")).toBe("1");
  });
});
