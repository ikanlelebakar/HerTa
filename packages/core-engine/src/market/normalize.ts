import type { AssetClass, CurrencyCode } from "../types";
import type { MarketDomain, NormalizedPrice } from "./types";

/** 1 troy ounce = 31.1034768 grams. */
export const TROY_OZ_GRAMS = 31.1034768;

/** Offline fallbacks only; live values come from cached FX rates. */
export const FALLBACK_EXCHANGE_RATES: Record<string, number> = {
  IDR: 1,
  USD: 1 / 16200,
  EUR: 1 / 17500,
  SGD: 1 / 12100,
  JPY: 1 / 108,
};

export function normalizeSymbol(symbol: string, assetClass?: AssetClass): string {
  const value = symbol.trim().toUpperCase();
  if (assetClass === "IDX_STOCK" && !value.includes(".")) return `${value}.JK`;
  return value;
}

export function xauIdrPerGram(xauUsdPerOz: number, usdIdr: number): number {
  return (xauUsdPerOz * usdIdr) / TROY_OZ_GRAMS;
}

export function priceKey(domain: MarketDomain, symbol: string, quoteCurrency: CurrencyCode): string {
  return `${domain}:${symbol}/${quoteCurrency}`;
}

/** Canonical market_price_cache primary key; derives a deterministic fallback for legacy rows. */
export function marketPriceCacheKey(price: { key?: string; symbol: string; currencyCode: CurrencyCode }): string {
  return price.key ?? `${price.symbol}/${price.currencyCode}`;
}

export function normalizePrice(
  input: Partial<NormalizedPrice> & Pick<NormalizedPrice, "symbol" | "price" | "quoteCurrency" | "baseCurrency" | "fetchedAt">,
): NormalizedPrice {
  const sameCurrency = input.quoteCurrency === input.baseCurrency;
  return {
    key: input.key ?? `${input.symbol}/${input.quoteCurrency}`,
    symbol: input.symbol,
    assetClass: input.assetClass ?? "",
    price: input.price,
    currencyCode: input.currencyCode ?? input.quoteCurrency,
    quoteCurrency: input.quoteCurrency,
    baseCurrency: input.baseCurrency,
    priceInBase: input.priceInBase ?? (sameCurrency ? input.price : 0),
    providerId: input.providerId ?? "seed",
    providerTier: input.providerTier ?? 1,
    fetchedAt: input.fetchedAt,
    updatedAt: input.updatedAt ?? input.fetchedAt,
    asOf: input.asOf ?? input.fetchedAt,
    isStale: input.isStale ?? false,
    manualOverridePrice: input.manualOverridePrice,
  };
}
