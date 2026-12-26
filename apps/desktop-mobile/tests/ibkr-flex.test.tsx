import { beforeEach, describe, expect, it } from "vitest";
import {
  buildCleanSnapshot,
  buildSeedSnapshot,
  buildSnapshotIndex,
  computePortfolio,
  validateJournalBalance,
  walletBalancesByStatus,
  walletBaseBalance,
} from "@herta/core-engine";
import { createInMemoryDatabase } from "@herta/database-sync";
import { mapFlexStatementToPreview, parseFlexStatementXml } from "@herta/importers-feeds";
import { commitIbkrImport } from "../src/lib/ibkr-commit";
import { useHerTa } from "../src/lib/store";

const FULL_FLEX_XML = `<?xml version="1.0" encoding="UTF-8"?>
<FlexQueryResponse queryName="HerTaFull" type="AF">
  <FlexStatements count="1">
    <FlexStatement accountId="U777000" fromDate="20260101" toDate="20260131" currency="USD">
      <Trades>
        <Trade currency="USD" fxRateToBase="1" assetCategory="STK" symbol="AAPL" description="APPLE INC" tradeID="IB-TRD-1" tradeDate="20260105" dateTime="20260105;100000" buySell="BUY" quantity="10" tradePrice="100.00" ibCommission="-1.00" />
        <Trade currency="USD" fxRateToBase="1" assetCategory="STK" symbol="AAPL" description="APPLE INC" tradeID="IB-TRD-2" tradeDate="20260112" dateTime="20260112;150000" buySell="SELL" quantity="-4" tradePrice="120.00" ibCommission="-1.00" />
        <Trade currency="USD" fxRateToBase="1" assetCategory="STK" symbol="VOO" description="VANGUARD S&amp;P 500" ibExecID="IB-DRIP-3" tradeDate="20260120" dateTime="20260120;160000" buySell="BUY" quantity="0.5" tradePrice="500.00" ibCommission="0" notes="RI" />
      </Trades>
      <CashTransactions>
        <CashTransaction currency="USD" fxRateToBase="1" symbol="AAPL" description="AAPL Cash Dividend" dateTime="20260122;090000" amount="25.00" type="Dividends" transactionID="IB-CASH-1" />
        <CashTransaction currency="USD" fxRateToBase="1" symbol="AAPL" description="US Withholding Tax" dateTime="20260122;090001" amount="-3.75" type="Withholding Tax" transactionID="IB-CASH-2" />
      </CashTransactions>
      <OpenPositions>
        <OpenPosition currency="USD" fxRateToBase="1" assetCategory="STK" symbol="TSLA" description="TESLA INC" position="2" markPrice="250.00" positionValue="500.00" costBasisPrice="200.00" costBasisMoney="400.00" fifoPnlUnrealized="100.00" reportDate="20260131" />
      </OpenPositions>
    </FlexStatement>
  </FlexStatements>
</FlexQueryResponse>`;

describe("IBKR Flex InMemoryRepository atomic commit", () => {
  it("commits balanced ledger entries, auto-registers assets, updates broker balance, and dedupes re-imports", async () => {
    const db = createInMemoryDatabase({ seed: buildCleanSnapshot() });
    await db.createWallet({
      id: "wal-ibkr",
      name: "IBKR USD Cash",
      typeId: "wt-broker",
      currency: "USD",
      institution: "Interactive Brokers",
      initialBalance: 50_000_000,
      includeInZbb: false,
    });
    const parsed = parseFlexStatementXml(FULL_FLEX_XML);
    const snapBefore = db.snapshot();
    const walletBefore = walletBaseBalance(buildSnapshotIndex(snapBefore), "wal-ibkr");

    const preview = await mapFlexStatementToPreview(parsed, {
      walletId: "wal-ibkr",
      baseCurrency: "IDR",
      fxRatesToBase: { USD: 16_000, IDR: 1 },
      existingAssets: snapBefore.assets,
      existingTransactions: snapBefore.transactions,
      existingTrades: snapBefore.assetTrades,
      categories: snapBefore.categories,
      rules: snapBefore.categorizationRules,
    });

    const result = await commitIbkrImport(db, {
      candidates: preview.candidates,
      walletId: "wal-ibkr",
      baseCurrency: "IDR",
    });

    expect(result.committedTransactions).toBe(5);
    expect(result.committedTrades).toBe(3);
    expect(result.registeredAssets).toBe(2);
    expect(result.skippedDuplicates).toBe(0);

    const snapAfter = db.snapshot();
    // Every transaction has Σ baseSignedAmount === 0
    expect(validateJournalBalance(snapAfter.journalEntries).balanced).toBe(true);

    // OpenPositions symbol TSLA must NEVER be registered or posted to ledger
    expect(snapAfter.assets.some((a) => a.symbol === "TSLA")).toBe(false);
    // AAPL and VOO are registered cleanly (canonical dedupe, no duplicate AAPL)
    const aaplAssets = snapAfter.assets.filter((a) => !a.deletedAt && a.symbol === "AAPL");
    const vooAssets = snapAfter.assets.filter((a) => !a.deletedAt && a.symbol === "VOO");
    expect(aaplAssets).toHaveLength(1);
    expect(vooAssets).toHaveLength(1);

    // Verify broker wallet cash delta in IDR base minor units (@ 16_000 IDR/USD):
    // BUY 10 AAPL @ $100 + $1 fee = -$1,001 = -16_016_000 IDR
    // SELL 4 AAPL @ $120 - $1 fee = +$479 = +7_664_000 IDR
    // DRIP VOO = $0 cash
    // Dividend +$25 = +400_000 IDR
    // Withholding Tax -$3.75 = -60_000 IDR
    // Net wallet cash delta = -8_012_000 IDR
    const expectedDelta = -16_016_000 + 7_664_000 + 400_000 - 60_000;
    const indexAfter = buildSnapshotIndex(snapAfter);
    expect(walletBaseBalance(indexAfter, "wal-ibkr")).toBe(walletBefore + expectedDelta);
    expect(walletBalancesByStatus(indexAfter, "wal-ibkr").balance).toBe(walletBefore + expectedDelta);

    // Verify portfolio holdings and realized PnL
    const portfolio = computePortfolio(indexAfter);
    const aaplHolding = portfolio.holdings.find((h) => h.asset.symbol === "AAPL")!;
    expect(aaplHolding.quantity).toBe(6);
    expect(aaplHolding.costBasis).toBe(16_016_000 - Math.round(4 * (16_016_000 / 10)));
    expect(aaplHolding.realizedPnL).toBe(7_664_000 - Math.round(4 * (16_016_000 / 10)));

    const vooHolding = portfolio.holdings.find((h) => h.asset.symbol === "VOO")!;
    expect(vooHolding.quantity).toBe(0.5);
    expect(vooHolding.costBasis).toBe(4_000_000);

    // Verify CRDT metadata + oplog staging
    const ibkrTxs = snapAfter.transactions.filter((t) => t.importSource === "IBKR_FLEX");
    expect(ibkrTxs).toHaveLength(5);
    for (const tx of ibkrTxs) {
      expect(tx.hlcTimestamp).toBeTruthy();
      expect(tx.deviceId).toBeTruthy();
      expect(tx.deletedAt).toBeNull();
      expect(tx.importHash).toMatch(/^ibkr:(trade|cash):/);
    }
    expect(snapAfter.crdtOplog.length).toBeGreaterThan(0);

    // Re-importing the exact same XML flags every event DUPLICATE_IN_LEDGER and commits 0 rows
    const preview2 = await mapFlexStatementToPreview(parsed, {
      walletId: "wal-ibkr",
      baseCurrency: "IDR",
      fxRatesToBase: { USD: 16_000, IDR: 1 },
      existingAssets: snapAfter.assets,
      existingTransactions: snapAfter.transactions,
      existingTrades: snapAfter.assetTrades,
      categories: snapAfter.categories,
      rules: snapAfter.categorizationRules,
    });
    expect(preview2.candidates.every((c) => c.status === "DUPLICATE_IN_LEDGER")).toBe(true);
    expect(preview2.summary.duplicatesSkipped).toBe(5);

    const result2 = await commitIbkrImport(db, {
      candidates: preview2.candidates.map((c) => ({ ...c, accepted: true })),
      walletId: "wal-ibkr",
      baseCurrency: "IDR",
    });
    expect(result2.committedTransactions).toBe(0);
    expect(result2.skippedDuplicates).toBe(5);
  });

  it("reuses pre-existing canonical assets via findDuplicateAsset without creating duplicates", async () => {
    const db = createInMemoryDatabase({ seed: buildSeedSnapshot() });
    const parsed = parseFlexStatementXml(FULL_FLEX_XML);
    const snapBefore = db.snapshot();
    const preview = await mapFlexStatementToPreview(parsed, {
      walletId: "wal-ibkr",
      baseCurrency: "IDR",
      fxRatesToBase: { USD: 16_000, IDR: 1 },
      existingAssets: snapBefore.assets,
      existingTransactions: snapBefore.transactions,
      existingTrades: snapBefore.assetTrades,
      categories: snapBefore.categories,
    });
    const result = await commitIbkrImport(db, {
      candidates: preview.candidates,
      walletId: "wal-ibkr",
      baseCurrency: "IDR",
    });
    expect(result.registeredAssets).toBe(1); // Only VOO is new; AAPL already exists in seed
    const snapAfter = db.snapshot();
    expect(snapAfter.assets.filter((a) => !a.deletedAt && a.symbol === "AAPL")).toHaveLength(1);
    expect(validateJournalBalance(snapAfter.journalEntries).balanced).toBe(true);
  });
});

describe("useHerTa IBKR Flex store wiring and browser fallback", () => {
  beforeEach(async () => {
    await useHerTa.getState().resetAllData();
  });

  it("saves device-local config, falls back gracefully in browser mode without leaking token, and commits uploaded XML", async () => {
    const SECRET = "MY_SUPER_SECRET_IBKR_TOKEN_999";
    await useHerTa.getState().addAccount({
      name: "IBKR Broker",
      group: "Investment Cash",
      currency: "USD",
      openingBalance: 0,
      includeInZbb: false,
    });
    const broker = useHerTa.getState().wallets.find((w) => w.name === "IBKR Broker")!;

    useHerTa.getState().saveIbkrConfig({
      token: SECRET,
      queryId: "654321",
      defaultWalletId: broker.id,
    });
    expect(useHerTa.getState().ibkrConfig.queryId).toBe("654321");

    // Browser mode (__TAURI_INTERNALS__ absent): graceful OFFLINE_OR_CORS fallback, never leaks token
    await useHerTa.getState().fetchIbkrFlex(broker.id);
    const syncState = useHerTa.getState().ibkrSync;
    expect(syncState.errorCode).toBe("OFFLINE_OR_CORS");
    expect(syncState.browserFallback).toBe(true);
    expect(syncState.error).toBeTruthy();
    expect(syncState.error).not.toContain(SECRET);

    // Fallback: Upload Flex XML through exact same pipeline
    await useHerTa.getState().importIbkrFlexXml(FULL_FLEX_XML, broker.id);
    const preview = useHerTa.getState().ibkrPreview;
    expect(preview).not.toBeNull();
    expect(preview!.candidates).toHaveLength(5);

    await useHerTa.getState().commitIbkrPreview(broker.id);
    expect(useHerTa.getState().ibkrPreview).toBeNull();
    expect(useHerTa.getState().transactions.filter((t) => t.importSource === "IBKR_FLEX")).toHaveLength(5);
    expect(useHerTa.getState().assets.some((a) => a.symbol === "AAPL")).toBe(true);
    expect(useHerTa.getState().assets.some((a) => a.symbol === "VOO")).toBe(true);
  });
});
