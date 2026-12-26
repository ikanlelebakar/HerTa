import {
  buildSnapshotIndex,
  findDuplicateAsset,
  normalizeSymbol,
  priceOf,
  sellAccounting,
  validateJournalBalance,
  type Asset,
  type AssetClass,
  type CurrencyCode,
} from "@herta/core-engine";
import type { HerTaDatabase } from "@herta/database-sync";
import {
  buildIbkrLedgerEntries,
  liveIbkrImportHashes,
  type IbkrCommitCandidate,
} from "@herta/importers-feeds";

export interface CommitIbkrImportInput {
  candidates: IbkrCommitCandidate[];
  walletId: string;
  baseCurrency: CurrencyCode;
}

export interface CommitIbkrImportResult {
  committedTransactions: number;
  committedTrades: number;
  registeredAssets: number;
  skippedDuplicates: number;
}

let commitSeq = 0;
const nextId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(++commitSeq).toString(36)}`;

/**
 * Atomically commits accepted IBKR Flex candidates into the repository inside one unit of work.
 * Auto-registers missing assets via canonical dedupe, recomputes live moving-average SELL PnL,
 * validates Σ baseSignedAmount === 0 for every posting, and skips existing live import hashes.
 */
export async function commitIbkrImport(
  db: HerTaDatabase,
  input: CommitIbkrImportInput,
): Promise<CommitIbkrImportResult> {
  const accepted = input.candidates
    .filter((c) => c.accepted)
    .sort((a, b) => a.dateTime.localeCompare(b.dateTime));

  if (accepted.length === 0) {
    return {
      committedTransactions: 0,
      committedTrades: 0,
      registeredAssets: 0,
      skippedDuplicates: input.candidates.filter((c) => c.status !== "NEW").length,
    };
  }

  let committedTransactions = 0;
  let committedTrades = 0;
  let registeredAssets = 0;
  let skippedDuplicates = 0;

  await db.withTransaction(async (tx) => {
    const initialSnap = tx.snapshot();
    if (!initialSnap.wallets.some((w) => !w.deletedAt && w.id === input.walletId)) {
      throw new Error("A valid target broker wallet is required for IBKR Flex import.");
    }

    const liveHashes = liveIbkrImportHashes(initialSnap.transactions, initialSnap.assetTrades);

    const ensureAsset = async (
      symbolRaw: string,
      assetName: string,
      assetClass: AssetClass,
      currencyCode: CurrencyCode,
    ): Promise<Asset> => {
      const symbol = normalizeSymbol(symbolRaw, assetClass);
      const existing = findDuplicateAsset(tx.snapshot().assets, symbol, assetClass);
      if (existing) return existing;
      const asset: Asset = {
        id: nextId("ast-ibkr"),
        symbol,
        name: assetName.trim() || symbol,
        assetClass,
        currencyCode,
        priceSource: "ibkr-flex",
        walletId: input.walletId,
        hlcTimestamp: tx.clock.next(),
        deviceId: tx.deviceId,
        deletedAt: null,
      };
      await tx.assets.upsert(asset);
      registeredAssets += 1;
      return asset;
    };

    for (const candidate of accepted) {
      if (liveHashes.has(candidate.importHash)) {
        skippedDuplicates += 1;
        continue;
      }

      const stamp = tx.clock.next();
      const transactionId = nextId("tx-ibkr");

      if (candidate.tradeSide && candidate.symbol && candidate.quantity && candidate.quantity > 0) {
        const assetClass = candidate.assetClass ?? "US_STOCK";
        const asset = await ensureAsset(
          candidate.symbol,
          candidate.assetName ?? candidate.symbol,
          assetClass,
          candidate.currency,
        );

        let costBasisDelta = candidate.costBasisDeltaBase ?? candidate.baseAmount;
        let realizedPnl = candidate.realizedPnlBase ?? 0;

        if (candidate.tradeSide === "SELL") {
          const liveIndex = buildSnapshotIndex(tx.snapshot());
          const sell = sellAccounting(liveIndex, asset.id, candidate.quantity, candidate.baseAmount);
          costBasisDelta = sell.costBasisDelta;
          realizedPnl = sell.realizedPnl;
        }

        const entries = buildIbkrLedgerEntries(candidate, {
          transactionId,
          walletId: input.walletId,
          assetId: asset.id,
          categoryId: candidate.suggestedCategoryId ?? null,
          baseCurrency: input.baseCurrency,
          hlcTimestamp: stamp,
          deviceId: tx.deviceId,
          costBasisDeltaBase: costBasisDelta,
          realizedPnlBase: realizedPnl,
        });

        const check = validateJournalBalance(entries);
        if (!check.balanced) {
          throw new Error(`Unbalanced IBKR trade journal entries for ${candidate.importHash}.`);
        }

        await tx.transactions.upsert({
          id: transactionId,
          transactionTypeId: candidate.tradeSide === "SELL" ? "INVESTMENT_SELL" : "INVESTMENT_BUY",
          transactionDate: candidate.date,
          date: candidate.date,
          type: candidate.tradeSide === "SELL" ? "INVESTMENT_SELL" : "INVESTMENT_BUY",
          payee: asset.symbol,
          note: candidate.description,
          status: "CLEARED",
          importSource: "IBKR_FLEX",
          importHash: candidate.importHash,
          walletId: input.walletId,
          amount: candidate.baseAmount,
          nativeAmount: candidate.nativeAmount,
          currency: candidate.currency,
          fxRate: candidate.fxRateToBase,
          imported: true,
          createdAt: Date.now(),
          hlcTimestamp: stamp,
          deviceId: tx.deviceId,
          deletedAt: null,
        });

        await tx.assetTrades.upsert({
          id: nextId("trd-ibkr"),
          transactionId,
          assetId: asset.id,
          walletId: input.walletId,
          cashWalletId: input.walletId,
          tradeSide: candidate.tradeSide,
          side: candidate.tradeSide,
          date: candidate.date,
          quantity: candidate.quantity,
          pricePerUnit: candidate.pricePerUnitBase ?? 0,
          feeAmount: candidate.feeBase ?? 0,
          fee: candidate.feeBase ?? 0,
          costBasisDelta,
          realizedPnl,
          hlcTimestamp: stamp,
          deviceId: tx.deviceId,
          deletedAt: null,
        });

        for (const entry of entries) await tx.journalEntries.upsert(entry);

        // Seed device-local market price cache when asset has no price yet (non-CRDT).
        if ((candidate.pricePerUnitBase ?? 0) > 0 && priceOf(asset, tx.snapshot().marketPrices) <= 0) {
          const nowIso = new Date().toISOString();
          await tx.marketPrices.upsert({
            symbol: asset.symbol,
            key: `${asset.symbol}/${input.baseCurrency}`,
            assetClass: asset.assetClass,
            price: candidate.pricePerUnitBase ?? 0,
            currencyCode: input.baseCurrency,
            quoteCurrency: input.baseCurrency,
            baseCurrency: input.baseCurrency,
            priceInBase: candidate.pricePerUnitBase ?? 0,
            providerId: "ibkr-flex",
            updatedAt: nowIso,
            fetchedAt: nowIso,
            isStale: true,
          });
        }

        liveHashes.add(candidate.importHash);
        committedTransactions += 1;
        committedTrades += 1;
      } else {
        const entries = buildIbkrLedgerEntries(candidate, {
          transactionId,
          walletId: input.walletId,
          categoryId: candidate.suggestedCategoryId ?? null,
          baseCurrency: input.baseCurrency,
          hlcTimestamp: stamp,
          deviceId: tx.deviceId,
        });

        const check = validateJournalBalance(entries);
        if (!check.balanced) {
          throw new Error(`Unbalanced IBKR cash journal entries for ${candidate.importHash}.`);
        }

        const txType = candidate.inflow ? "INCOME" : "EXPENSE";
        await tx.transactions.upsert({
          id: transactionId,
          transactionTypeId: txType,
          transactionDate: candidate.date,
          date: candidate.date,
          type: txType,
          payee: candidate.symbol ? `IBKR ${candidate.symbol}` : "Interactive Brokers",
          note: candidate.description,
          status: "CLEARED",
          importSource: "IBKR_FLEX",
          importHash: candidate.importHash,
          walletId: input.walletId,
          categoryId: candidate.suggestedCategoryId ?? undefined,
          amount: candidate.baseAmount,
          nativeAmount: candidate.nativeAmount,
          currency: candidate.currency,
          fxRate: candidate.fxRateToBase,
          imported: true,
          createdAt: Date.now(),
          hlcTimestamp: stamp,
          deviceId: tx.deviceId,
          deletedAt: null,
        });

        for (const entry of entries) await tx.journalEntries.upsert(entry);

        liveHashes.add(candidate.importHash);
        committedTransactions += 1;
      }
    }
  });

  return {
    committedTransactions,
    committedTrades,
    registeredAssets,
    skippedDuplicates,
  };
}
