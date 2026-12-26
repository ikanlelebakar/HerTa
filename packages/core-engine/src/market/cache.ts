import type { MarketPrice } from "../types";
import { normalizePrice } from "./normalize";
import type { MarketDomain, NormalizedPrice, PriceRequest, PriceSourceId } from "./types";

/** A cache row is fresh while it is not tombstoned as stale and within TTL. */
export function isCacheFresh(price: Pick<MarketPrice, "fetchedAt" | "isStale">, now: Date, ttlMs: number): boolean {
  if (price.isStale) return false;
  const fetched = Date.parse(price.fetchedAt ?? "");
  if (!Number.isFinite(fetched)) return false;
  return now.getTime() - fetched <= ttlMs;
}

/** Retain last known prices for unresolved keys so offline mode never zeroes Net Worth. */
export function applyStaleFallback(
  requests: PriceRequest[],
  existing: MarketPrice[],
  fetchedAt: string,
  baseCurrency = "IDR",
): NormalizedPrice[] {
  const byKey = new Map(existing.map((p) => [p.key ?? `${p.symbol}/${p.currencyCode}`, p]));
  const bySymbol = new Map(existing.map((p) => [p.symbol, p]));
  const result: NormalizedPrice[] = [];
  for (const request of requests) {
    const cached = byKey.get(request.key) ?? bySymbol.get(request.symbol);
    if (!cached) continue;
    result.push(normalizePrice({
      key: request.key,
      symbol: request.symbol,
      assetClass: request.assetClass,
      price: cached.price,
      currencyCode: cached.currencyCode,
      quoteCurrency: cached.quoteCurrency ?? cached.currencyCode,
      baseCurrency,
      priceInBase: cached.priceInBase ?? cached.price,
      providerId: (cached.providerId as PriceSourceId | undefined) ?? "seed",
      providerTier: cached.providerTier ?? 1,
      fetchedAt: cached.fetchedAt ?? fetchedAt,
      updatedAt: cached.updatedAt,
      asOf: fetchedAt,
      isStale: true,
      manualOverridePrice: cached.manualOverridePrice,
    }));
  }
  return result;
}

export function domainOf(assetClass: string): MarketDomain | null {
  if (assetClass === "CRYPTO") return "CRYPTO";
  if (assetClass === "IDX_STOCK" || assetClass === "US_STOCK" || assetClass === "STOCK") return "STOCK";
  if (assetClass === "GOLD") return "GOLD";
  return null;
}
