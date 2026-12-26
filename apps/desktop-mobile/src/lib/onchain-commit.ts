import {
  averageCost,
  buildSnapshotIndex,
  buyCostBasis,
  computePortfolio,
  findDuplicateAsset,
  normalizeSymbol,
  postAssetTrade,
  priceOf,
  roundHalfEven,
  sellAccounting,
  validateJournalBalance,
  validateSellQuantity,
  type Asset,
  type CurrencyCode,
} from "@herta/core-engine";
import type { HerTaDatabase } from "@herta/database-sync";
import { buildOnChainReconcileImportHash, type OnChainId } from "@herta/importers-feeds";

export interface CommitOnChainReconciliationInput {
  chain: OnChainId;
  symbol: string;
  assetName: string;
  side: "BUY" | "DIVIDEND_UNIT" | "SELL";
  quantity: number;
  unitPriceBase: number;
  walletId: string;
  baseCurrency?: CurrencyCode;
  date?: string;
  publicAddress?: string;
  note?: string;
}

export interface CommitOnChainReconciliationResult {
  transactionId: string;
  tradeId: string;
  assetId: string;
  registeredAsset: boolean;
  importHash: string;
}

let reconcileSeq = 0;
const nextId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(++reconcileSeq).toString(36)}`;

/**
 * Atomically commits a user-confirmed on-chain reconciliation adjustment via db.withTransaction.
 * Auto-registers untracked crypto assets via canonical dedupe, verifies Σ baseSignedAmount === 0,
 * writes importHash + HLC + deviceId + deletedAt: null, and stages crdt_oplog entries.
 */
export async function commitOnChainReconciliation(
  db: HerTaDatabase,
  input: CommitOnChainReconciliationInput,
): Promise<CommitOnChainReconciliationResult> {
  if (!Number.isFinite(input.quantity) || input.quantity <= 0) {
    throw new Error("Reconciliation quantity must be greater than zero.");
  }
  if (!Number.isFinite(input.unitPriceBase) || input.unitPriceBase < 0) {
    throw new Error("Unit price basis cannot be negative.");
  }

  const baseCurrency = input.baseCurrency ?? "IDR";
  const date = input.date ?? new Date().toISOString().slice(0, 10);
  const unitPrice = roundHalfEven(input.unitPriceBase);
  let transactionId = "";
  let tradeId = "";
  let assetId = "";
  let registeredAsset = false;
  let importHash = "";

  await db.withTransaction(async (tx) => {
    const initialSnap = tx.snapshot();
    if (!initialSnap.wallets.some((w) => !w.deletedAt && w.id === input.walletId)) {
      throw new Error("Select a valid crypto or investment wallet before reconciling.");
    }

    const symbol = normalizeSymbol(input.symbol, "CRYPTO");
    let asset = findDuplicateAsset(initialSnap.assets, symbol, "CRYPTO");
    if (!asset) {
      const created: Asset = {
        id: nextId("ast-onchain"),
        symbol,
        name: input.assetName.trim() || symbol,
        assetClass: "CRYPTO",
        currencyCode: baseCurrency,
        priceSource: "onchain-rpc",
        publicAddress: input.publicAddress,
        walletId: input.walletId,
        hlcTimestamp: tx.clock.next(),
        deviceId: tx.deviceId,
        deletedAt: null,
      };
      await tx.assets.upsert(created);
      asset = created;
      registeredAsset = true;
    }
    assetId = asset.id;

    const index = buildSnapshotIndex(tx.snapshot());
    let quantity = input.quantity;
    if (input.side === "SELL") {
      const held = computePortfolio(index).holdings.find((h) => h.asset.id === asset.id)?.quantity ?? 0;
      if (!validateSellQuantity(held, quantity)) {
        throw new Error("Sell reconciliation quantity exceeds held ledger position.");
      }
      if (quantity > held) quantity = held;
    }

    const avgCost = averageCost(index, asset.id);
    const gross = roundHalfEven(quantity * unitPrice);
    const accounting =
      input.side === "SELL"
        ? sellAccounting(index, asset.id, quantity, gross)
        : input.side === "BUY"
          ? { avgCost, costBasisDelta: buyCostBasis(quantity, unitPrice, 0), realizedPnl: 0, priorRealized: 0 }
          : { avgCost, costBasisDelta: gross, realizedPnl: 0, priorRealized: 0 };

    const stamp = tx.clock.next();
    transactionId = nextId("tx-onchain");
    tradeId = nextId("trd-onchain");
    importHash = buildOnChainReconcileImportHash({
      chain: input.chain,
      symbol: asset.symbol,
      side: input.side,
      quantity,
      unitPriceBase: unitPrice,
      walletId: input.walletId,
      date,
      nonce: stamp,
    });

    const entries = postAssetTrade(
      {
        id: transactionId,
        assetId: asset.id,
        walletId: input.walletId,
        side: input.side,
        quantity,
        pricePerUnit: unitPrice,
        fee: 0,
        date,
        currency: baseCurrency,
        fxRate: 1,
        avgCost: accounting.avgCost,
      },
      { hlcTimestamp: stamp, deviceId: tx.deviceId },
    );

    const balanceCheck = validateJournalBalance(entries);
    if (!balanceCheck.balanced) {
      throw new Error(`Unbalanced on-chain reconciliation entries for ${asset.symbol}.`);
    }

    const txType = input.side === "SELL" ? "INVESTMENT_SELL" : "INVESTMENT_BUY";
    await tx.transactions.upsert({
      id: transactionId,
      transactionTypeId: txType,
      transactionDate: date,
      date,
      type: txType,
      payee: asset.symbol,
      note: input.note ?? `On-chain reconciliation (${input.chain})`,
      status: "RECONCILED",
      importSource: "ONCHAIN_RECONCILE",
      importHash,
      walletId: input.walletId,
      amount: Math.abs(gross),
      nativeAmount: Math.abs(gross),
      currency: baseCurrency,
      fxRate: 1,
      imported: true,
      createdAt: Date.now(),
      hlcTimestamp: stamp,
      deviceId: tx.deviceId,
      deletedAt: null,
    });

    await tx.assetTrades.upsert({
      id: tradeId,
      transactionId,
      assetId: asset.id,
      walletId: input.walletId,
      cashWalletId: input.walletId,
      tradeSide: input.side,
      side: input.side,
      date,
      quantity,
      pricePerUnit: unitPrice,
      feeAmount: 0,
      fee: 0,
      costBasisDelta: accounting.costBasisDelta,
      realizedPnl: accounting.realizedPnl,
      hlcTimestamp: stamp,
      deviceId: tx.deviceId,
      deletedAt: null,
    });

    for (const entry of entries) {
      await tx.journalEntries.upsert(entry);
    }

    // Seed device-local price cache when user supplied a unit price and asset has no cached price yet.
    if (unitPrice > 0 && priceOf(asset, tx.snapshot().marketPrices) <= 0) {
      const nowIso = new Date().toISOString();
      await tx.marketPrices.upsert({
        symbol: asset.symbol,
        key: `CRYPTO:${asset.symbol}/${baseCurrency}`,
        assetClass: "CRYPTO",
        price: unitPrice,
        currencyCode: baseCurrency,
        quoteCurrency: baseCurrency,
        baseCurrency,
        priceInBase: unitPrice,
        providerId: "onchain-rpc",
        updatedAt: nowIso,
        fetchedAt: nowIso,
        isStale: true,
      });
    }
  });

  return { transactionId, tradeId, assetId, registeredAsset, importHash };
}
