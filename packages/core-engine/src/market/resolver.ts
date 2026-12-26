import type { AssetClass, CurrencyCode, FinanceSnapshot, MarketPrice } from "../types";
import { FALLBACK_EXCHANGE_RATES, normalizePrice, normalizeSymbol, priceKey } from "./normalize";
import { applyStaleFallback, domainOf } from "./cache";
import { PROVIDERS, providerById } from "./providers";
import type {
  MarketDomain,
  MarketSyncOptions,
  NormalizedPrice,
  ParsedQuote,
  PriceRequest,
  ProviderContext,
  ProviderDefinition,
  ProviderError,
  SyncResult,
} from "./types";

const DOMAINS: MarketDomain[] = ["FX", "CRYPTO", "STOCK", "GOLD"];

/** Derive only the symbols actually held. Ledger, budget, debt and health rows are ignored. */
export function collectPriceRequests(
  snapshot: Pick<FinanceSnapshot, "wallets" | "assets">,
  baseCurrency: CurrencyCode,
  options: { enabledAssetClasses?: AssetClass[] } = {},
): PriceRequest[] {
  const requests: PriceRequest[] = [];
  const seen = new Set<string>();
  const add = (request: PriceRequest) => {
    if (seen.has(request.key)) return;
    seen.add(request.key);
    requests.push(request);
  };

  for (const wallet of snapshot.wallets) {
    if (wallet.deletedAt || wallet.currency === baseCurrency) continue;
    add({
      key: priceKey("FX", wallet.currency, baseCurrency),
      symbol: wallet.currency,
      domain: "FX",
      quoteCurrency: baseCurrency,
      assetClass: "FIAT",
    });
  }

  for (const asset of snapshot.assets) {
    if (asset.deletedAt || asset.priceSource === "MANUAL" || asset.priceSource === "NONE") continue;
    const domain = domainOf(asset.assetClass);
    if (!domain) continue;
    if (options.enabledAssetClasses && !options.enabledAssetClasses.includes(asset.assetClass)) continue;
    const symbol = domain === "GOLD" ? "XAU_IDR" : normalizeSymbol(asset.symbol, asset.assetClass);
    const quoteCurrency = domain === "GOLD" ? "IDR" : asset.currencyCode;
    add({ key: priceKey(domain, symbol, quoteCurrency), symbol, domain, quoteCurrency, assetClass: asset.assetClass });
    if (quoteCurrency !== baseCurrency) {
      add({
        key: priceKey("FX", quoteCurrency, baseCurrency),
        symbol: quoteCurrency,
        domain: "FX",
        quoteCurrency: baseCurrency,
        assetClass: "FIAT",
      });
    }
  }

  return requests;
}

function orderedProviders(domain: MarketDomain, options: MarketSyncOptions): ProviderDefinition[] {
  const extra = options.extraProviders ?? [];
  const extraIds = new Set(extra.map((p) => p.id));
  const allProviders = [...PROVIDERS, ...extra];
  const enabled = options.enabledProviders;
  const preferred = options.preferredProviders?.[domain];
  return allProviders
    .filter((p) => p.domains.includes(domain))
    .filter((p) => !enabled || enabled.includes(p.id) || extraIds.has(p.id))
    .filter((p) => !p.requiresKey || Boolean(options.apiKeys?.[p.id]))
    .sort((a, b) => {
      if (preferred && a.id === preferred) return -1;
      if (preferred && b.id === preferred) return 1;
      return a.tier - b.tier;
    });
}

function basePriceOf(quote: ParsedQuote, fxRates: Map<string, number>, baseCurrency: CurrencyCode): number {
  if (quote.priceInBase !== undefined) return quote.priceInBase;
  if (quote.quoteCurrency === baseCurrency) return quote.price;
  const live = fxRates.get(quote.quoteCurrency);
  if (live && live > 0) return quote.price * live;
  const fallback = FALLBACK_EXCHANGE_RATES[quote.quoteCurrency];
  return fallback && fallback > 0 ? quote.price / fallback : quote.price;
}

function normalizeQuote(
  quote: ParsedQuote,
  provider: ProviderDefinition,
  existing: Map<string, MarketPrice>,
  fxRates: Map<string, number>,
  baseCurrency: CurrencyCode,
): NormalizedPrice {
  const previous = existing.get(quote.key) ?? existing.get(quote.symbol);
  return normalizePrice({
    ...quote,
    key: quote.key,
    currencyCode: quote.quoteCurrency,
    baseCurrency,
    priceInBase: basePriceOf(quote, fxRates, baseCurrency),
    providerId: provider.id,
    providerTier: provider.tier,
    manualOverridePrice: previous?.manualOverridePrice,
    isStale: false,
  });
}

/** Tier 1 → Tier 2 → Tier 3 → stale cache, per asset class. */
export async function syncMarketPrices(
  requests: PriceRequest[],
  existing: MarketPrice[],
  options: MarketSyncOptions,
): Promise<SyncResult> {
  const fetchedAt = (options.now ?? (() => new Date()))().toISOString();
  const baseCurrency = options.baseCurrency ?? "IDR";
  const errors: ProviderError[] = [];
  const fresh = new Map<string, NormalizedPrice>();
  const fxRates = new Map<string, number>();
  const previous = new Map<string, MarketPrice>();
  for (const p of existing) {
    previous.set(p.key ?? `${p.symbol}/${p.currencyCode}`, p);
    previous.set(p.symbol, p);
    const fxKey = /^FX:([A-Z]+)\/IDR$/.exec(p.key ?? "");
    const rate = p.priceInBase ?? p.price;
    if (fxKey && rate > 0) fxRates.set(fxKey[1], rate);
  }
  const byDomain = new Map<MarketDomain, PriceRequest[]>();
  for (const request of requests) {
    const list = byDomain.get(request.domain) ?? [];
    list.push(request);
    byDomain.set(request.domain, list);
  }

  const pending = new Set(requests.map((r) => r.key));
  for (const domain of DOMAINS) {
    const domainRequests = byDomain.get(domain) ?? [];
    if (domainRequests.length === 0) continue;
    for (const provider of orderedProviders(domain, options)) {
      if (!domainRequests.some((r) => pending.has(r.key))) break;
      const ctx: ProviderContext = {
        requests: domainRequests,
        apiKey: options.apiKeys?.[provider.id],
        symbolOverrides: options.symbolOverrides ?? {},
        existing,
        fxRates,
        signal: options.signal,
        fetchedAt,
      };
      if (provider.execute) {
        try {
          const quotes = await provider.execute(ctx);
          if (quotes.length === 0) {
            errors.push({ providerId: provider.id, domain, reason: "No quote in response" });
          } else {
            for (const quote of quotes) {
              if (quote.key.startsWith("FX:") && quote.price > 0) fxRates.set(quote.symbol, quote.price);
              if (!pending.has(quote.key)) continue;
              fresh.set(quote.key, normalizeQuote(quote, provider, previous, fxRates, baseCurrency));
              pending.delete(quote.key);
            }
          }
        } catch (error) {
          errors.push({
            providerId: provider.id,
            domain,
            reason: error instanceof Error ? error.message : "Plugin provider failure",
          });
        }
        continue;
      }
      for (const call of provider.buildCalls(ctx)) {
        try {
          const response = await options.fetch(call.url, { headers: call.headers, signal: ctx.signal });
          if (!response.ok) {
            errors.push({ providerId: provider.id, domain, status: response.status, reason: `HTTP ${response.status}` });
            continue;
          }
          const quotes = call.parse(await response.json(), ctx);
          if (quotes.length === 0) {
            errors.push({ providerId: provider.id, domain, reason: "No quote in response" });
            continue;
          }
          for (const quote of quotes) {
            if (quote.key.startsWith("FX:") && quote.price > 0) fxRates.set(quote.symbol, quote.price);
            if (!pending.has(quote.key)) continue;
            fresh.set(quote.key, normalizeQuote(quote, provider, previous, fxRates, baseCurrency));
            pending.delete(quote.key);
          }
        } catch (error) {
          errors.push({
            providerId: provider.id,
            domain,
            reason: error instanceof Error ? error.message : "Network failure",
          });
        }
      }
    }
  }

  const stale = applyStaleFallback(
    requests.filter((r) => pending.has(r.key)),
    existing,
    fetchedAt,
    baseCurrency,
  );
  return { prices: [...fresh.values(), ...stale], errors, fetchedAt };
}

const PROBE_REQUESTS: Record<MarketDomain, PriceRequest> = {
  FX: { key: "FX:USD/IDR", symbol: "USD", domain: "FX", quoteCurrency: "IDR", assetClass: "FIAT" },
  CRYPTO: { key: "CRYPTO:BTC/IDR", symbol: "BTC", domain: "CRYPTO", quoteCurrency: "IDR", assetClass: "CRYPTO" },
  STOCK: { key: "STOCK:AAPL/USD", symbol: "AAPL", domain: "STOCK", quoteCurrency: "USD", assetClass: "US_STOCK" },
  GOLD: { key: "GOLD:XAU_IDR/IDR", symbol: "XAU_IDR", domain: "GOLD", quoteCurrency: "IDR", assetClass: "GOLD" },
};

/** Lightweight connectivity check used by the Settings Test button. */
export async function testProvider(id: ProviderDefinition["id"], options: MarketSyncOptions): Promise<{ ok: boolean; message: string }> {
  const provider = providerById(id);
  if (!provider) return { ok: false, message: "Unknown provider" };
  if (provider.requiresKey && !options.apiKeys?.[id]) return { ok: false, message: "API key required" };
  const domain = provider.domains[0];
  const ctx: ProviderContext = {
    requests: [PROBE_REQUESTS[domain]],
    apiKey: options.apiKeys?.[id],
    symbolOverrides: options.symbolOverrides ?? {},
    existing: [],
    signal: options.signal,
    fetchedAt: (options.now ?? (() => new Date()))().toISOString(),
  };
  const call = provider.buildCalls(ctx)[0];
  if (!call) return { ok: false, message: "No test request" };
  try {
    const response = await options.fetch(call.url, { headers: call.headers, signal: ctx.signal });
    return response.ok
      ? { ok: true, message: "Connected" }
      : { ok: false, message: `HTTP ${response.status}` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Network failure" };
  }
}
