import {
  FALLBACK_EXCHANGE_RATES as CORE_DEFAULT_RATES,
  PROVIDERS,
  normalizePrice,
  type MarketDomain,
  type MarketPrice,
  type NormalizedPrice,
  type ProviderId,
} from "@herta/core-engine";

export const DEFAULT_EXCHANGE_RATES = CORE_DEFAULT_RATES;

const CACHE_KEY = "herta.market.v1";
const SETTINGS_KEY = "herta.market.settings.v1";

export interface MarketSettings {
  enabledProviders: ProviderId[];
  apiKeys: Partial<Record<ProviderId, string>>;
  preferredProviders: Partial<Record<MarketDomain, ProviderId | "AUTO">>;
  symbolOverrides: Record<string, string>;
}

export const DEFAULT_MARKET_SETTINGS: MarketSettings = {
  enabledProviders: PROVIDERS.filter((p) => p.tier === 1).map((p) => p.id),
  apiKeys: {},
  preferredProviders: {},
  symbolOverrides: {},
};

/** Display rates are units of currency per 1 IDR; FX cache rows store IDR per unit. */
export function ratesFromMarketPrices(
  prices: MarketPrice[],
  fallback: Record<string, number> = DEFAULT_EXCHANGE_RATES,
): Record<string, number> {
  const rates: Record<string, number> = { ...fallback };
  for (const price of prices) {
    const key = price.key ?? `${price.symbol}/${price.currencyCode}`;
    const match = /^FX:([A-Z]+)\/([A-Z]+)$/.exec(key);
    if (!match || match[2] !== "IDR") continue;
    const idrPerUnit = price.priceInBase ?? price.price;
    if (Number.isFinite(idrPerUnit) && idrPerUnit > 0) rates[match[1]] = 1 / idrPerUnit;
  }
  return rates;
}

/** Device-local override: preserve feed metadata so a refresh cannot erase the override. */
export function applyBuybackOverride(cached: MarketPrice | undefined, price?: number): MarketPrice | null {
  if (!cached) return null;
  return { ...cached, manualOverridePrice: price, isStale: cached.isStale ?? false };
}

/** IDR per one unit of currency, from the live cache with a safe offline fallback. */
export function fxRateToBase(currency: string, prices: MarketPrice[]): number {
  if (currency === "IDR") return 1;
  const rate = ratesFromMarketPrices(prices)[currency];
  if (Number.isFinite(rate) && rate > 0) return 1 / rate;
  const fallback = DEFAULT_EXCHANGE_RATES[currency];
  return Number.isFinite(fallback) && fallback > 0 ? 1 / fallback : 1;
}

/** Offline hydration: last known prices return immediately; manual overrides stay authoritative. */
export function hydrateMarketCache(stored: MarketPrice[], seed: MarketPrice[]): NormalizedPrice[] {
  const overrides = new Map(
    seed.filter((p) => typeof p.manualOverridePrice === "number").map((p) => [p.symbol, p.manualOverridePrice]),
  );
  return stored.map((price) => normalizePrice({
    key: price.key ?? `${price.symbol}/${price.currencyCode}`,
    symbol: price.symbol,
    assetClass: price.assetClass,
    price: price.price,
    currencyCode: price.currencyCode,
    quoteCurrency: price.quoteCurrency ?? price.currencyCode,
    baseCurrency: price.baseCurrency ?? "IDR",
    priceInBase: price.priceInBase ?? price.price,
    providerId: price.providerId as NormalizedPrice["providerId"] | undefined,
    providerTier: price.providerTier,
    fetchedAt: price.fetchedAt ?? price.updatedAt ?? "",
    isStale: price.isStale ?? false,
    manualOverridePrice: overrides.get(price.symbol) ?? price.manualOverridePrice,
  }));
}

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadMarketCache(): NormalizedPrice[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(CACHE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return hydrateMarketCache(parsed as MarketPrice[], []);
  } catch {
    return [];
  }
}

export function saveMarketCache(prices: MarketPrice[]): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(CACHE_KEY, JSON.stringify(prices));
  } catch {
    /* private mode or quota: cache stays in RAM */
  }
}

export function loadMarketSettings(): MarketSettings {
  const store = storage();
  if (!store) return { ...DEFAULT_MARKET_SETTINGS };
  try {
    const raw = store.getItem(SETTINGS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    const value = parsed && typeof parsed === "object" ? (parsed as Partial<MarketSettings>) : {};
    return {
      enabledProviders: Array.isArray(value.enabledProviders) ? value.enabledProviders : [...DEFAULT_MARKET_SETTINGS.enabledProviders],
      apiKeys: value.apiKeys ?? {},
      preferredProviders: value.preferredProviders ?? {},
      symbolOverrides: value.symbolOverrides ?? {},
    };
  } catch {
    return { ...DEFAULT_MARKET_SETTINGS };
  }
}

export function saveMarketSettings(settings: MarketSettings): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* keys stay in RAM only */
  }
}
