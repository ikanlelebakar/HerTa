import type { AssetClass, CurrencyCode, MarketPrice } from "../types";

/** Minimal HTTP surface injected by the host; core-engine never imports a transport. */
export interface FetchInit {
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface FetchResponseLike {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

export type FetchFn = (url: string, init?: FetchInit) => Promise<FetchResponseLike>;

export type ProviderTier = 1 | 2 | 3;
export type MarketDomain = "FX" | "CRYPTO" | "STOCK" | "GOLD";

export type BuiltinProviderId =
  | "fx-free-cdn"
  | "fx-frankfurter"
  | "crypto-indodax-public"
  | "crypto-coingecko-public"
  | "stocks-yahoo-free"
  | "gold-xau-spot-free"
  | "finnhub-free"
  | "coingecko-demo"
  | "alphavantage-free"
  | "twelvedata-free"
  | "coingecko-pro"
  | "fmp-paid"
  | "polygon-paid"
  | "ibkr-flex";

export type ProviderId = BuiltinProviderId | `plugin:${string}`;

export type PriceSourceId = ProviderId | "seed" | "manual";

export interface PriceRequest {
  key: string;
  symbol: string;
  domain: MarketDomain;
  quoteCurrency: CurrencyCode;
  assetClass?: AssetClass;
}

export interface ParsedQuote {
  key: string;
  symbol: string;
  assetClass: AssetClass;
  quoteCurrency: CurrencyCode;
  price: number;
  priceInBase?: number;
  fetchedAt: string;
}

export interface ProviderContext {
  requests: PriceRequest[];
  apiKey?: string;
  symbolOverrides: Record<string, string>;
  existing: MarketPrice[];
  /** IDR per unit, seeded from cache and updated as fresh FX quotes arrive. */
  fxRates?: Map<string, number>;
  signal?: AbortSignal;
  fetchedAt: string;
}

export interface ProviderCall {
  url: string;
  headers?: Record<string, string>;
  parse: (body: unknown, ctx: ProviderContext) => ParsedQuote[];
}

export interface ProviderDefinition {
  id: ProviderId;
  tier: ProviderTier;
  label: string;
  domains: MarketDomain[];
  requiresKey: boolean;
  buildCalls: (ctx: ProviderContext) => ProviderCall[];
  /** Optional custom async executor for sandboxed plugin market_feed providers. */
  execute?: (ctx: ProviderContext) => Promise<ParsedQuote[]>;
}

/** Normalized market_price_cache row: native price plus base-currency valuation. */
export interface NormalizedPrice extends MarketPrice {
  key: string;
  assetClass: AssetClass;
  quoteCurrency: CurrencyCode;
  baseCurrency: CurrencyCode;
  priceInBase: number;
  providerId: PriceSourceId;
  providerTier: ProviderTier;
  fetchedAt: string;
  isStale: boolean;
}

export interface ProviderError {
  providerId: ProviderId;
  domain: MarketDomain;
  status?: number;
  reason: string;
}

export interface MarketSyncOptions {
  fetch: FetchFn;
  baseCurrency?: CurrencyCode;
  now?: () => Date;
  ttlMs?: number;
  enabledProviders?: ProviderId[];
  extraProviders?: ProviderDefinition[];
  apiKeys?: Partial<Record<ProviderId, string>>;
  preferredProviders?: Partial<Record<MarketDomain, ProviderId | "AUTO">>;
  symbolOverrides?: Record<string, string>;
  signal?: AbortSignal;
}

export interface SyncResult {
  prices: NormalizedPrice[];
  errors: ProviderError[];
  fetchedAt: string;
}
