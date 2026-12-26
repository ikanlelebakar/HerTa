/**
 * Pure deterministic on-chain vs ledger portfolio reconciliation engine.
 * Compares live/cached watch-wallet balances against computePortfolio() holdings.
 * Never mutates ledger state on its own; produces explicit reconciliation candidates.
 */
import {
  findDuplicateAsset,
  normalizeSymbol,
  priceOf,
  type Asset,
  type MarketPrice,
  type PortfolioSummary,
} from "@herta/core-engine";
import { formatUnitsBigInt } from "./onchain-units";
import type { OnChainWalletSnapshot } from "./onchain-providers";
import type { OnChainId } from "./onchain-validation";

export const DEFAULT_ONCHAIN_DUST_THRESHOLD = 1e-9;

export type ReconciliationStatus =
  | "MATCHED"
  | "DRIFT_POSITIVE"
  | "DRIFT_NEGATIVE"
  | "UNTRACKED_ASSET";

export interface OnChainReconciliationRow {
  id: string;
  symbol: string;
  displaySymbol: string;
  name: string;
  chain: OnChainId;
  chains: OnChainId[];
  contractAddress: string | null;
  watchWalletIds: string[];
  linkedWalletId?: string;
  onChainQty: number;
  onChainFormatted: string;
  ledgerQty: number;
  deltaQty: number;
  absDeltaQty: number;
  status: ReconciliationStatus;
  matchedAssetId: string | null;
  suggestedSide: "BUY" | "DIVIDEND_UNIT" | "SELL" | null;
  cachedUnitPriceBase: number;
}

export interface ReconcileOnChainInput {
  snapshots: OnChainWalletSnapshot[];
  portfolio: PortfolioSummary;
  assets: Asset[];
  marketPrices: MarketPrice[];
  dustThreshold?: number;
}

interface AggregatedToken {
  canonicalSymbol: string;
  displaySymbol: string;
  name: string;
  primaryChain: OnChainId;
  chains: Set<OnChainId>;
  contractAddress: string | null;
  watchWalletIds: Set<string>;
  linkedWalletId?: string;
  quantity: number;
  sameDecimals: boolean;
  decimals: number;
  rawSum: bigint;
}

function formatDecimalQuantity(qty: number): string {
  if (!Number.isFinite(qty) || Math.abs(qty) < DEFAULT_ONCHAIN_DUST_THRESHOLD) return "0";
  const str = qty.toFixed(9).replace(/\.?0+$/, "");
  return str === "-0" ? "0" : str;
}

/**
 * Pure reconciliation comparing aggregated on-chain watch balances against portfolio ledger holdings.
 */
export function reconcileOnChainWithPortfolio(input: ReconcileOnChainInput): OnChainReconciliationRow[] {
  const dust = input.dustThreshold ?? DEFAULT_ONCHAIN_DUST_THRESHOLD;
  const aggregated = new Map<string, AggregatedToken>();

  for (const snap of input.snapshots) {
    for (const item of snap.balances) {
      const canonical = normalizeSymbol(item.symbol, "CRYPTO");
      let rawBig = 0n;
      try {
        rawBig = BigInt(item.rawBalance);
      } catch {
        rawBig = 0n;
      }
      const existing = aggregated.get(canonical);
      if (!existing) {
        aggregated.set(canonical, {
          canonicalSymbol: canonical,
          displaySymbol: item.symbol,
          name: item.name,
          primaryChain: item.chain,
          chains: new Set([item.chain]),
          contractAddress: item.contractAddress,
          watchWalletIds: new Set([snap.watchId]),
          linkedWalletId: snap.linkedWalletId,
          quantity: item.quantity,
          sameDecimals: true,
          decimals: item.decimals,
          rawSum: rawBig,
        });
      } else {
        existing.chains.add(item.chain);
        existing.watchWalletIds.add(snap.watchId);
        if (!existing.linkedWalletId && snap.linkedWalletId) {
          existing.linkedWalletId = snap.linkedWalletId;
        }
        existing.quantity += item.quantity;
        if (existing.sameDecimals && existing.decimals === item.decimals) {
          existing.rawSum += rawBig;
        } else {
          existing.sameDecimals = false;
        }
      }
    }
  }

  const holdingByAssetId = new Map(input.portfolio.holdings.map((h) => [h.asset.id, h]));
  const rows: OnChainReconciliationRow[] = [];

  for (const agg of aggregated.values()) {
    const matched = findDuplicateAsset(input.assets, agg.canonicalSymbol, "CRYPTO");
    const holding = matched ? holdingByAssetId.get(matched.id) : undefined;
    const ledgerQty = holding?.quantity ?? 0;
    const onChainQty = agg.quantity;
    const deltaQty = onChainQty - ledgerQty;
    const absDeltaQty = Math.abs(deltaQty);

    let status: ReconciliationStatus;
    let suggestedSide: "BUY" | "DIVIDEND_UNIT" | "SELL" | null;

    if (!matched) {
      if (onChainQty > dust) {
        status = "UNTRACKED_ASSET";
        suggestedSide = "BUY";
      } else {
        status = "MATCHED";
        suggestedSide = null;
      }
    } else if (absDeltaQty <= dust) {
      status = "MATCHED";
      suggestedSide = null;
    } else if (deltaQty > dust) {
      status = "DRIFT_POSITIVE";
      suggestedSide = "BUY";
    } else {
      status = "DRIFT_NEGATIVE";
      suggestedSide = "SELL";
    }

    const priceLookupAsset: Asset = matched ?? {
      id: `lookup-${agg.canonicalSymbol}`,
      symbol: agg.canonicalSymbol,
      name: agg.name,
      assetClass: "CRYPTO",
      currencyCode: "IDR",
      hlcTimestamp: "",
      deviceId: "",
      deletedAt: null,
    };
    const cachedUnitPriceBase = priceOf(priceLookupAsset, input.marketPrices);

    rows.push({
      id: `reconcile:${agg.canonicalSymbol}`,
      symbol: agg.canonicalSymbol,
      displaySymbol: agg.displaySymbol,
      name: agg.name,
      chain: agg.primaryChain,
      chains: [...agg.chains],
      contractAddress: agg.contractAddress,
      watchWalletIds: [...agg.watchWalletIds],
      linkedWalletId: agg.linkedWalletId ?? matched?.walletId,
      onChainQty,
      onChainFormatted: agg.sameDecimals
        ? formatUnitsBigInt(agg.rawSum, agg.decimals, 8)
        : formatDecimalQuantity(onChainQty),
      ledgerQty,
      deltaQty,
      absDeltaQty,
      status,
      matchedAssetId: matched?.id ?? null,
      suggestedSide,
      cachedUnitPriceBase,
    });
  }

  const order: Record<ReconciliationStatus, number> = {
    UNTRACKED_ASSET: 0,
    DRIFT_POSITIVE: 1,
    DRIFT_NEGATIVE: 2,
    MATCHED: 3,
  };
  return rows.sort((a, b) => order[a.status] - order[b.status] || a.symbol.localeCompare(b.symbol));
}

export function buildOnChainReconcileImportHash(params: {
  chain: OnChainId;
  symbol: string;
  side: "BUY" | "DIVIDEND_UNIT" | "SELL";
  quantity: number;
  unitPriceBase: number;
  walletId: string;
  date: string;
  nonce?: string;
}): string {
  const qtyKey = params.quantity.toFixed(9);
  const parts = [
    "onchain:reconcile",
    params.chain,
    normalizeSymbol(params.symbol, "CRYPTO"),
    params.side,
    params.date,
    qtyKey,
    String(Math.round(params.unitPriceBase)),
    params.walletId,
    ...(params.nonce ? [params.nonce] : []),
  ];
  return parts.join(":");
}
