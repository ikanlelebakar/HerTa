import {
  FALLBACK_EXCHANGE_RATES,
  findDuplicateAsset,
  normalizeDescription,
  normalizeSymbol,
  roundHalfEven,
  sha256Hex,
  type Asset,
  type AssetClass,
  type CategorizationRule,
  type Category,
  type CurrencyCode,
  type JournalEntry,
  type TradeSide,
} from "@herta/core-engine";
import { categorizeRow } from "./categorize";
import type { DuplicateStatus } from "./dedupe";
import type { IbkrCashRecord, IbkrOpenPosition, ParsedFlexStatement } from "./ibkr-xml";

export type IbkrEventKind =
  | "TRADE_BUY"
  | "TRADE_SELL"
  | "DIVIDEND_UNIT"
  | "DIVIDEND_CASH"
  | "WITHHOLDING_TAX"
  | "BROKER_INTEREST"
  | "DEPOSIT_WITHDRAWAL"
  | "BROKER_FEE";

export interface IbkrCommitCandidate {
  id: string;
  kind: IbkrEventKind;
  date: string;
  dateTime: string;
  symbol?: string;
  assetName?: string;
  assetClass?: AssetClass;
  description: string;
  currency: CurrencyCode;
  /** Major-unit FX rate: base major units per 1 entry major unit. */
  fxRateToBase: number;
  /** Minor-unit FX multiplier: base minor units per 1 entry minor unit. */
  minorFxRate: number;
  /** Absolute integer minor units in `currency`. */
  nativeAmount: number;
  /** Absolute integer minor units in `baseCurrency`. */
  baseAmount: number;
  inflow: boolean;
  importHash: string;
  status: DuplicateStatus;
  accepted: boolean;
  needsAssetRegistration: boolean;
  existingAssetId?: string;
  /** Trade fields (defined for TRADE_BUY, TRADE_SELL, DIVIDEND_UNIT). */
  tradeSide?: TradeSide;
  quantity?: number;
  pricePerUnitNative?: number;
  pricePerUnitBase?: number;
  feeNative?: number;
  feeBase?: number;
  costBasisDeltaBase?: number;
  realizedPnlBase?: number;
  avgBuyPriceBase?: number;
  /** Cash fields (defined for non-trade cash events). */
  cashflowType?: "INCOME" | "EXPENSE";
  suggestedCategoryId?: string | null;
  rawCashType?: string;
}

export interface IbkrImportSummary {
  totalEvents: number;
  newTrades: number;
  cashAndDividends: number;
  duplicatesSkipped: number;
  assetsToRegister: number;
}

export interface IbkrImportPreview {
  queryName: string;
  accountIds: string[];
  baseCurrency: CurrencyCode;
  walletId: string;
  candidates: IbkrCommitCandidate[];
  openPositions: IbkrOpenPosition[];
  summary: IbkrImportSummary;
  warnings: string[];
}

export interface MapFlexStatementOptions {
  walletId: string;
  baseCurrency: CurrencyCode;
  /** Major-unit FX rates: base major units per 1 foreign major unit (e.g. `{ USD: 16000 }`). */
  fxRatesToBase?: Record<string, number>;
  existingAssets: Asset[];
  existingTransactions: Array<{ id?: string; importHash?: string; deletedAt?: string | null }>;
  existingTrades?: Array<{
    assetId: string;
    transactionId?: string;
    tradeSide: TradeSide;
    quantity: number;
    costBasisDelta: number;
    deletedAt?: string | null;
    importHash?: string;
  }>;
  categories?: Category[];
  rules?: CategorizationRule[];
}

const ZERO_DECIMAL_CURRENCIES = new Set(["IDR", "JPY", "KRW", "VND"]);

export function currencyMinorDigits(currency: CurrencyCode): number {
  return ZERO_DECIMAL_CURRENCIES.has(String(currency).trim().toUpperCase()) ? 0 : 2;
}

export function toCurrencyMinor(majorAmount: number, currency: CurrencyCode): number {
  return roundHalfEven(majorAmount * 10 ** currencyMinorDigits(currency));
}

/** Major-unit FX rate (base major units per 1 entry major unit). */
export function resolveFxRateToBase(
  entryCurrency: CurrencyCode,
  statementBaseCurrency: CurrencyCode,
  xmlFxRateToBase: number,
  targetBaseCurrency: CurrencyCode,
  fxRatesToBase?: Record<string, number>,
): number {
  const entry = entryCurrency.trim().toUpperCase();
  const stmtBase = statementBaseCurrency.trim().toUpperCase();
  const targetBase = targetBaseCurrency.trim().toUpperCase();

  if (entry === targetBase) return 1;
  if (stmtBase === targetBase && Number.isFinite(xmlFxRateToBase) && xmlFxRateToBase > 0) {
    return xmlFxRateToBase;
  }
  const direct = fxRatesToBase?.[entry];
  if (direct !== undefined && Number.isFinite(direct) && direct > 0) {
    return direct;
  }
  const stmtToTarget = fxRatesToBase?.[stmtBase];
  if (
    Number.isFinite(xmlFxRateToBase)
    && xmlFxRateToBase > 0
    && stmtToTarget !== undefined
    && Number.isFinite(stmtToTarget)
    && stmtToTarget > 0
  ) {
    return xmlFxRateToBase * stmtToTarget;
  }
  if (Number.isFinite(xmlFxRateToBase) && xmlFxRateToBase > 0 && xmlFxRateToBase !== 1) {
    return xmlFxRateToBase;
  }
  // Safe fallback via IDR bridge from FALLBACK_EXCHANGE_RATES
  const entryPerIdr = FALLBACK_EXCHANGE_RATES[entry];
  const targetPerIdr = FALLBACK_EXCHANGE_RATES[targetBase];
  if (entryPerIdr && targetPerIdr) {
    return targetPerIdr / entryPerIdr;
  }
  return 1;
}

export function minorFxRateOf(
  entryCurrency: CurrencyCode,
  baseCurrency: CurrencyCode,
  fxRateMajorToBase: number,
): number {
  const entryDigits = currencyMinorDigits(entryCurrency);
  const baseDigits = currencyMinorDigits(baseCurrency);
  return fxRateMajorToBase * (10 ** baseDigits / 10 ** entryDigits);
}

/** Collect live (deletedAt === null) import hashes across transactions and asset_trades. */
export function liveIbkrImportHashes(
  transactions: Array<{ id?: string; importHash?: string; deletedAt?: string | null }>,
  assetTrades: Array<{ transactionId?: string; deletedAt?: string | null; importHash?: string }> = [],
): Set<string> {
  const tradeStatusByTx = new Map<string, { live: number; total: number }>();
  const liveHashes = new Set<string>();

  for (const trade of assetTrades) {
    if (!trade.deletedAt && trade.importHash) liveHashes.add(trade.importHash);
    if (trade.transactionId) {
      const entry = tradeStatusByTx.get(trade.transactionId) ?? { live: 0, total: 0 };
      entry.total += 1;
      if (!trade.deletedAt) entry.live += 1;
      tradeStatusByTx.set(trade.transactionId, entry);
    }
  }

  for (const tx of transactions) {
    if (tx.deletedAt || !tx.importHash) continue;
    if (tx.id) {
      const tradeState = tradeStatusByTx.get(tx.id);
      if (tradeState && tradeState.total > 0 && tradeState.live === 0) continue;
    }
    liveHashes.add(tx.importHash);
  }
  return liveHashes;
}

function defaultCategoryForCash(
  inflow: boolean,
  categories: Category[],
  kind: IbkrEventKind,
): string | null {
  const live = categories.filter((c) => !c.deletedAt && !c.isArchived && !c.isSystemManaged);
  if (inflow) {
    return live.find((c) => c.cashflowClass === "INCOME")?.id ?? live[0]?.id ?? null;
  }
  if (kind === "WITHHOLDING_TAX" || kind === "BROKER_FEE" || kind === "BROKER_INTEREST") {
    return (
      live.find((c) => /fee|tax|bank/i.test(c.name))?.id
      ?? live.find((c) => c.cashflowClass !== "INCOME")?.id
      ?? live[0]?.id
      ?? null
    );
  }
  return live.find((c) => c.cashflowClass !== "INCOME")?.id ?? live[0]?.id ?? null;
}

function mapCashKindToEventKind(cash: IbkrCashRecord): IbkrEventKind {
  switch (cash.kind) {
    case "DIVIDEND":
    case "PAYMENT_IN_LIEU":
      return "DIVIDEND_CASH";
    case "WITHHOLDING_TAX":
      return "WITHHOLDING_TAX";
    case "INTEREST_RECEIVED":
    case "INTEREST_PAID":
      return "BROKER_INTEREST";
    case "DEPOSIT":
    case "WITHDRAWAL":
      return "DEPOSIT_WITHDRAWAL";
    case "FEE":
      return "BROKER_FEE";
    case "DIVIDEND_REINVESTMENT":
      return cash.quantity && cash.quantity > 0 ? "DIVIDEND_UNIT" : "DIVIDEND_CASH";
    default:
      return cash.amount >= 0 ? "DEPOSIT_WITHDRAWAL" : "BROKER_FEE";
  }
}

/** Deterministic mapping from ParsedFlexStatement to preview/commit candidates with running avg cost basis. */
export async function mapFlexStatementToPreview(
  parsed: ParsedFlexStatement,
  options: MapFlexStatementOptions,
): Promise<IbkrImportPreview> {
  const {
    walletId,
    baseCurrency,
    fxRatesToBase,
    existingAssets,
    existingTransactions,
    existingTrades = [],
    categories = [],
    rules = [],
  } = options;

  const ledgerHashes = liveIbkrImportHashes(existingTransactions, existingTrades);
  const seenInBatch = new Set<string>();
  const fallbackBuckets = new Map<string, number>();

  // Track existing holdings by canonical asset key so partial SELLs in the same statement get accurate avgBuyPrice.
  const holdings = new Map<string, { quantity: number; costBasis: number }>();
  const assetKey = (symbol: string, assetClass: AssetClass) => `${assetClass}:${normalizeSymbol(symbol, assetClass)}`;

  for (const asset of existingAssets) {
    if (asset.deletedAt) continue;
    const key = assetKey(asset.symbol, asset.assetClass);
    const trades = existingTrades.filter((t) => !t.deletedAt && t.assetId === asset.id);
    let quantity = 0;
    let costBasis = 0;
    for (const t of trades) {
      if (t.tradeSide === "SELL") quantity -= t.quantity;
      else quantity += t.quantity;
      costBasis += t.costBasisDelta;
    }
    holdings.set(key, { quantity, costBasis });
  }

  // Sort trades chronologically so BUY precedes SELL within the same Flex statement.
  const sortedTrades = [...parsed.trades].sort((a, b) => a.dateTime.localeCompare(b.dateTime));
  const sortedCash = [...parsed.cashTransactions].sort((a, b) => a.dateTime.localeCompare(b.dateTime));

  const candidates: IbkrCommitCandidate[] = [];
  const symbolsToRegister = new Set<string>();

  for (const trade of sortedTrades) {
    const symbol = normalizeSymbol(trade.symbol, trade.assetClass);
    const key = assetKey(symbol, trade.assetClass);
    const existingAsset = findDuplicateAsset(existingAssets, symbol, trade.assetClass);
    const tradeSide: TradeSide = trade.isDrip ? "DIVIDEND_UNIT" : trade.buySell;
    const kind: IbkrEventKind = tradeSide === "DIVIDEND_UNIT"
      ? "DIVIDEND_UNIT"
      : tradeSide === "BUY"
        ? "TRADE_BUY"
        : "TRADE_SELL";

    const fxRateMajor = resolveFxRateToBase(
      trade.currency,
      trade.statementBaseCurrency,
      trade.fxRateToBase,
      baseCurrency,
      fxRatesToBase,
    );
    const minorFxRate = minorFxRateOf(trade.currency, baseCurrency, fxRateMajor);

    const pricePerUnitNative = toCurrencyMinor(trade.tradePrice, trade.currency);
    const feeNative = toCurrencyMinor(trade.ibCommission, trade.currency);
    const grossNative = roundHalfEven(trade.quantity * pricePerUnitNative);
    const nativeAmount = tradeSide === "BUY"
      ? grossNative + feeNative
      : tradeSide === "SELL"
        ? Math.max(0, grossNative - feeNative)
        : grossNative;

    const baseAmount = roundHalfEven(nativeAmount * minorFxRate);
    const feeBase = roundHalfEven(feeNative * minorFxRate);
    const pricePerUnitBase = roundHalfEven(pricePerUnitNative * minorFxRate);

    const anchorId = trade.tradeID || trade.ibExecID;
    let importHash: string;
    if (anchorId) {
      importHash = `ibkr:trade:${anchorId}`;
    } else {
      const bucketKey = [walletId, trade.tradeDate, symbol, tradeSide, trade.quantity, pricePerUnitNative, trade.currency].join("\u001f");
      const occ = (fallbackBuckets.get(bucketKey) ?? 0) + 1;
      fallbackBuckets.set(bucketKey, occ);
      const digest = await sha256Hex(`${bucketKey}\u001f#${occ}`);
      importHash = `ibkr:trade:fallback:${digest.slice(0, 24)}`;
    }

    const status: DuplicateStatus = ledgerHashes.has(importHash)
      ? "DUPLICATE_IN_LEDGER"
      : seenInBatch.has(importHash)
        ? "DUPLICATE_IN_FILE"
        : "NEW";
    seenInBatch.add(importHash);

    const pos = holdings.get(key) ?? { quantity: 0, costBasis: 0 };
    const avgBuyPriceBase = pos.quantity > 0 ? pos.costBasis / pos.quantity : 0;
    let costBasisDeltaBase: number;
    let realizedPnlBase = 0;

    if (tradeSide === "SELL") {
      const soldCost = roundHalfEven(trade.quantity * avgBuyPriceBase);
      costBasisDeltaBase = -soldCost;
      realizedPnlBase = baseAmount - soldCost;
      if (status === "NEW") {
        holdings.set(key, {
          quantity: Math.max(0, pos.quantity - trade.quantity),
          costBasis: Math.max(0, pos.costBasis + costBasisDeltaBase),
        });
      }
    } else {
      costBasisDeltaBase = baseAmount;
      if (status === "NEW") {
        holdings.set(key, {
          quantity: pos.quantity + trade.quantity,
          costBasis: pos.costBasis + costBasisDeltaBase,
        });
      }
    }

    if (!existingAsset && status === "NEW") {
      symbolsToRegister.add(key);
    }

    candidates.push({
      id: `ibkr-${importHash}-${candidates.length}`,
      kind,
      date: trade.tradeDate,
      dateTime: trade.dateTime,
      symbol,
      assetName: trade.description || symbol,
      assetClass: trade.assetClass,
      description: `${tradeSide} ${trade.quantity} ${symbol} @ ${trade.tradePrice} ${trade.currency}`,
      currency: trade.currency,
      fxRateToBase: fxRateMajor,
      minorFxRate,
      nativeAmount,
      baseAmount,
      inflow: tradeSide === "SELL",
      importHash,
      status,
      accepted: status === "NEW",
      needsAssetRegistration: !existingAsset,
      existingAssetId: existingAsset?.id,
      tradeSide,
      quantity: trade.quantity,
      pricePerUnitNative,
      pricePerUnitBase,
      feeNative,
      feeBase,
      costBasisDeltaBase,
      realizedPnlBase,
      avgBuyPriceBase,
    });
  }

  for (const cash of sortedCash) {
    const kind = mapCashKindToEventKind(cash);
    const fxRateMajor = resolveFxRateToBase(
      cash.currency,
      cash.statementBaseCurrency,
      cash.fxRateToBase,
      baseCurrency,
      fxRatesToBase,
    );
    const minorFxRate = minorFxRateOf(cash.currency, baseCurrency, fxRateMajor);
    const signedNative = toCurrencyMinor(cash.amount, cash.currency);
    const nativeAmount = Math.abs(signedNative);
    const baseAmount = roundHalfEven(nativeAmount * minorFxRate);
    const inflow = signedNative > 0;

    let importHash: string;
    if (cash.transactionID) {
      importHash = `ibkr:cash:${cash.transactionID}`;
    } else {
      const bucketKey = [
        walletId,
        cash.date,
        cash.type,
        cash.symbol,
        signedNative,
        cash.currency,
        normalizeDescription(cash.description),
      ].join("\u001f");
      const occ = (fallbackBuckets.get(bucketKey) ?? 0) + 1;
      fallbackBuckets.set(bucketKey, occ);
      const digest = await sha256Hex(`${bucketKey}\u001f#${occ}`);
      importHash = `ibkr:cash:fallback:${digest.slice(0, 24)}`;
    }

    const status: DuplicateStatus = ledgerHashes.has(importHash)
      ? "DUPLICATE_IN_LEDGER"
      : seenInBatch.has(importHash)
        ? "DUPLICATE_IN_FILE"
        : "NEW";
    seenInBatch.add(importHash);

    if (kind === "DIVIDEND_UNIT" && cash.symbol && cash.quantity && cash.quantity > 0) {
      const assetClass: AssetClass = cash.assetCategory === "FUND" ? "MUTUAL_FUND" : "US_STOCK";
      const symbol = normalizeSymbol(cash.symbol, assetClass);
      const key = assetKey(symbol, assetClass);
      const existingAsset = findDuplicateAsset(existingAssets, symbol, assetClass);
      if (!existingAsset && status === "NEW") symbolsToRegister.add(key);

      const pricePerUnitNative = cash.tradePrice
        ? toCurrencyMinor(cash.tradePrice, cash.currency)
        : roundHalfEven(nativeAmount / cash.quantity);
      const pricePerUnitBase = roundHalfEven(pricePerUnitNative * minorFxRate);

      if (status === "NEW") {
        const pos = holdings.get(key) ?? { quantity: 0, costBasis: 0 };
        holdings.set(key, { quantity: pos.quantity + cash.quantity, costBasis: pos.costBasis + baseAmount });
      }

      candidates.push({
        id: `ibkr-${importHash}-${candidates.length}`,
        kind: "DIVIDEND_UNIT",
        date: cash.date,
        dateTime: cash.dateTime,
        symbol,
        assetName: cash.description || symbol,
        assetClass,
        description: cash.description || `DRIP ${cash.quantity} ${symbol}`,
        currency: cash.currency,
        fxRateToBase: fxRateMajor,
        minorFxRate,
        nativeAmount,
        baseAmount,
        inflow: false,
        importHash,
        status,
        accepted: status === "NEW",
        needsAssetRegistration: !existingAsset,
        existingAssetId: existingAsset?.id,
        tradeSide: "DIVIDEND_UNIT",
        quantity: cash.quantity,
        pricePerUnitNative,
        pricePerUnitBase,
        feeNative: 0,
        feeBase: 0,
        costBasisDeltaBase: baseAmount,
        realizedPnlBase: 0,
        avgBuyPriceBase: 0,
      });
      continue;
    }

    const ruleMatch = rules.length > 0
      ? categorizeRow({ description: cash.description, walletId, inflow, amount: baseAmount }, rules)
      : null;

    const suggestedCategoryId = ruleMatch?.categoryId ?? defaultCategoryForCash(inflow, categories, kind);

    candidates.push({
      id: `ibkr-${importHash}-${candidates.length}`,
      kind,
      date: cash.date,
      dateTime: cash.dateTime,
      symbol: cash.symbol ? cash.symbol.toUpperCase() : undefined,
      description: cash.description || cash.type,
      currency: cash.currency,
      fxRateToBase: fxRateMajor,
      minorFxRate,
      nativeAmount,
      baseAmount,
      inflow,
      importHash,
      status,
      accepted: status === "NEW",
      needsAssetRegistration: false,
      cashflowType: inflow ? "INCOME" : "EXPENSE",
      suggestedCategoryId,
      rawCashType: cash.type,
    });
  }

  candidates.sort((a, b) => a.dateTime.localeCompare(b.dateTime));

  const newTrades = candidates.filter(
    (c) => c.status === "NEW" && (c.kind === "TRADE_BUY" || c.kind === "TRADE_SELL" || c.kind === "DIVIDEND_UNIT"),
  ).length;
  const cashAndDividends = candidates.filter(
    (c) => c.status === "NEW" && !(c.kind === "TRADE_BUY" || c.kind === "TRADE_SELL" || c.kind === "DIVIDEND_UNIT"),
  ).length;
  const duplicatesSkipped = candidates.filter((c) => c.status !== "NEW").length;

  return {
    queryName: parsed.queryName,
    accountIds: [...new Set(parsed.statements.map((s) => s.accountId).filter(Boolean))],
    baseCurrency,
    walletId,
    candidates,
    openPositions: parsed.openPositions,
    summary: {
      totalEvents: candidates.length,
      newTrades,
      cashAndDividends,
      duplicatesSkipped,
      assetsToRegister: symbolsToRegister.size,
    },
    warnings: parsed.warnings,
  };
}

export interface BuildIbkrEntriesContext {
  transactionId: string;
  walletId: string;
  assetId?: string;
  categoryId?: string | null;
  baseCurrency: CurrencyCode;
  hlcTimestamp: string;
  deviceId: string;
  /** Optional live-recomputed sell cost & realized PnL (base minor units) at commit time. */
  costBasisDeltaBase?: number;
  realizedPnlBase?: number;
}

/**
 * Pure balanced double-entry journal generator for any IBKR commit candidate.
 * Guarantees Σ baseSignedAmount === 0 across BUY (2-line), SELL (3-line),
 * DIVIDEND_UNIT (2-line), and Cash INFLOW/OUTFLOW (2-line) postings.
 */
export function buildIbkrLedgerEntries(
  candidate: IbkrCommitCandidate,
  ctx: BuildIbkrEntriesContext,
): JournalEntry[] {
  const meta = {
    transactionId: ctx.transactionId,
    hlcTimestamp: ctx.hlcTimestamp,
    deviceId: ctx.deviceId,
    deletedAt: null,
  };

  if (candidate.tradeSide === "BUY") {
    const base = candidate.baseAmount;
    const native = candidate.nativeAmount;
    return [
      {
        id: `je-${ctx.transactionId}-1`,
        ...meta,
        walletId: ctx.walletId,
        categoryId: null,
        assetId: null,
        entrySide: "CREDIT",
        entryRole: "STANDARD",
        amount: native,
        signedAmount: -native,
        currencyCode: candidate.currency,
        exchangeRate: candidate.minorFxRate,
        baseSignedAmount: -base,
        memo: `IBKR BUY ${candidate.symbol ?? ""}`.trim(),
      },
      {
        id: `je-${ctx.transactionId}-2`,
        ...meta,
        walletId: null,
        categoryId: null,
        assetId: ctx.assetId ?? null,
        entrySide: "DEBIT",
        entryRole: "STANDARD",
        amount: native,
        signedAmount: native,
        currencyCode: candidate.currency,
        exchangeRate: candidate.minorFxRate,
        baseSignedAmount: base,
        memo: "Asset cost basis",
      },
    ];
  }

  if (candidate.tradeSide === "DIVIDEND_UNIT") {
    const base = candidate.baseAmount;
    const native = candidate.nativeAmount;
    return [
      {
        id: `je-${ctx.transactionId}-1`,
        ...meta,
        walletId: null,
        categoryId: null,
        assetId: ctx.assetId ?? null,
        entrySide: "DEBIT",
        entryRole: "STANDARD",
        amount: native,
        signedAmount: native,
        currencyCode: candidate.currency,
        exchangeRate: candidate.minorFxRate,
        baseSignedAmount: base,
        memo: "Dividend units reinvested",
      },
      {
        id: `je-${ctx.transactionId}-2`,
        ...meta,
        walletId: null,
        categoryId: ctx.categoryId ?? null,
        assetId: null,
        entrySide: "CREDIT",
        entryRole: "STANDARD",
        amount: native,
        signedAmount: -native,
        currencyCode: candidate.currency,
        exchangeRate: candidate.minorFxRate,
        baseSignedAmount: -base,
        memo: "Dividend income (DRIP)",
      },
    ];
  }

  if (candidate.tradeSide === "SELL") {
    const netProceedsBase = candidate.baseAmount;
    const netProceedsNative = candidate.nativeAmount;
    const soldCostBase = Math.abs(ctx.costBasisDeltaBase ?? candidate.costBasisDeltaBase ?? 0);
    const realizedPnlBase = ctx.realizedPnlBase ?? candidate.realizedPnlBase ?? (netProceedsBase - soldCostBase);
    return [
      {
        id: `je-${ctx.transactionId}-1`,
        ...meta,
        walletId: null,
        categoryId: null,
        assetId: ctx.assetId ?? null,
        entrySide: "CREDIT",
        entryRole: "STANDARD",
        amount: soldCostBase,
        signedAmount: -soldCostBase,
        currencyCode: ctx.baseCurrency,
        exchangeRate: 1,
        baseSignedAmount: -soldCostBase,
        memo: "Close asset cost",
      },
      {
        id: `je-${ctx.transactionId}-2`,
        ...meta,
        walletId: null,
        categoryId: null,
        assetId: null,
        entrySide: realizedPnlBase >= 0 ? "CREDIT" : "DEBIT",
        entryRole: "STANDARD",
        amount: Math.abs(realizedPnlBase),
        signedAmount: -realizedPnlBase,
        currencyCode: ctx.baseCurrency,
        exchangeRate: 1,
        baseSignedAmount: -realizedPnlBase,
        memo: "Realized gain/loss",
      },
      {
        id: `je-${ctx.transactionId}-3`,
        ...meta,
        walletId: ctx.walletId,
        categoryId: null,
        assetId: null,
        entrySide: "DEBIT",
        entryRole: "STANDARD",
        amount: netProceedsNative,
        signedAmount: netProceedsNative,
        currencyCode: candidate.currency,
        exchangeRate: candidate.minorFxRate,
        baseSignedAmount: netProceedsBase,
        memo: `IBKR SELL ${candidate.symbol ?? ""}`.trim(),
      },
    ];
  }

  // Cash transaction (Dividends, Withholding Tax, Broker Interest, Deposits/Withdrawals, Fees)
  const sign = candidate.inflow ? 1 : -1;
  const native = candidate.nativeAmount;
  const base = candidate.baseAmount;
  const categoryId = ctx.categoryId ?? candidate.suggestedCategoryId ?? null;
  return [
    {
      id: `je-${ctx.transactionId}-1`,
      ...meta,
      walletId: ctx.walletId,
      categoryId,
      assetId: null,
      entrySide: sign === 1 ? "DEBIT" : "CREDIT",
      entryRole: "STANDARD",
      amount: native,
      signedAmount: sign * native,
      currencyCode: candidate.currency,
      exchangeRate: candidate.minorFxRate,
      baseSignedAmount: sign * base,
      memo: candidate.description,
    },
    {
      id: `je-${ctx.transactionId}-2`,
      ...meta,
      walletId: null,
      categoryId,
      assetId: null,
      entrySide: sign === 1 ? "CREDIT" : "DEBIT",
      entryRole: "STANDARD",
      amount: native,
      signedAmount: -sign * native,
      currencyCode: candidate.currency,
      exchangeRate: candidate.minorFxRate,
      baseSignedAmount: -sign * base,
      memo: candidate.rawCashType ?? candidate.kind,
    },
  ];
}
