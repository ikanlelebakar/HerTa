import { describe, expect, it } from "vitest";
import type { Asset, MarketPrice, Wallet } from "../src/types";
import { buildCleanSnapshot, assets as seedAssets, wallets as seedWallets, priceOf } from "../src/index";
import {
  collectPriceRequests,
  isCacheFresh,
  normalizePrice,
  syncMarketPrices,
  testProvider,
  type FetchFn,
  type FetchResponseLike,
  type NormalizedPrice,
  type PriceRequest,
} from "../src/market";

const NOW = "2026-12-06T12:00:00.000Z";
const now = () => new Date(NOW);

function response(ok: boolean, status: number, body: unknown): FetchResponseLike {
  return { ok, status, json: async () => body };
}

function asset(patch: Partial<Asset>): Asset {
  return { ...seedAssets[0], ...patch };
}

function wallet(patch: Partial<Wallet>): Wallet {
  return { ...seedWallets[0], ...patch };
}

const btcRequest: PriceRequest = {
  key: "CRYPTO:BTC/IDR",
  symbol: "BTC",
  domain: "CRYPTO",
  quoteCurrency: "IDR",
  assetClass: "CRYPTO",
};

describe("composite market price resolver", () => {
  it("falls through a 429 Tier 1 provider to the next Tier 1 provider", async () => {
    const calls: string[] = [];
    const fetch: FetchFn = async (url) => {
      calls.push(url);
      if (url.includes("indodax")) return response(false, 429, {});
      return response(true, 200, { bitcoin: { idr: 1_500_000_000, usd: 90_000 } });
    };
    const result = await syncMarketPrices([btcRequest], [], { fetch, now });
    const btc = result.prices.find((p) => p.key === "CRYPTO:BTC/IDR");
    expect(btc?.price).toBe(1_500_000_000);
    expect(btc?.providerId).toBe("crypto-coingecko-public");
    expect(result.errors.some((e) => e.providerId === "crypto-indodax-public" && e.status === 429)).toBe(true);
    expect(calls.some((u) => u.includes("indodax"))).toBe(true);
  });

  it("keeps manual override and stale price when every provider fails", async () => {
    const stale: NormalizedPrice = normalizePrice({
      key: "CRYPTO:BTC/IDR", symbol: "BTC", assetClass: "CRYPTO", price: 1_000_000_000,
      quoteCurrency: "IDR", baseCurrency: "IDR", fetchedAt: "2026-12-01T00:00:00.000Z",
      manualOverridePrice: 1_200_000_000, isStale: true,
    });
    const fetch: FetchFn = async () => { throw new Error("offline"); };
    const result = await syncMarketPrices([btcRequest], [stale], { fetch, now });
    const btc = result.prices.find((p) => p.key === "CRYPTO:BTC/IDR");
    expect(btc?.price).toBe(1_000_000_000);
    expect(btc?.manualOverridePrice).toBe(1_200_000_000);
    expect(btc?.isStale).toBe(true);
    expect(priceOf(asset({ symbol: "BTC" }), [btc!])).toBe(1_200_000_000);
  });

  it("respects TTL with an injected clock", () => {
    const row = normalizePrice({
      key: "FX:USD/IDR", symbol: "USD", quoteCurrency: "IDR", baseCurrency: "IDR",
      price: 16_200, fetchedAt: "2026-12-06T11:56:00.000Z",
    });
    expect(isCacheFresh(row, new Date("2026-12-06T12:00:00.000Z"), 5 * 60_000)).toBe(true);
    expect(isCacheFresh(row, new Date("2026-12-06T12:06:00.000Z"), 5 * 60_000)).toBe(false);
  });

  it("uses a keyed Tier 2 provider when Tier 1 is disabled", async () => {
    const fetch: FetchFn = async (url) => {
      expect(url).toContain("api.coingecko.com");
      return response(true, 200, { bitcoin: { idr: 1_700_000_000, usd: 95_000 } });
    };
    const result = await syncMarketPrices([btcRequest], [], {
      fetch, now,
      enabledProviders: ["coingecko-demo"],
      apiKeys: { "coingecko-demo": "demo-key" },
    });
    expect(result.prices.find((p) => p.key === "CRYPTO:BTC/IDR")?.providerId).toBe("coingecko-demo");
  });

  it("reports a 401 from a provider test without throwing", async () => {
    const fetch: FetchFn = async () => response(false, 401, {});
    const outcome = await testProvider("finnhub-free", { fetch, apiKeys: { "finnhub-free": "bad" } });
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain("401");
  });

  it("prefers manual override, then fresh base price, then stale cached price", () => {
    const fresh = normalizePrice({
      key: "STOCK:AAPL/USD", symbol: "AAPL", assetClass: "US_STOCK", price: 100,
      quoteCurrency: "USD", baseCurrency: "IDR", priceInBase: 1_620_000,
      fetchedAt: NOW,
    });
    const stale = normalizePrice({
      key: "STOCK:AAPL/USD", symbol: "AAPL", assetClass: "US_STOCK", price: 1_500_000,
      quoteCurrency: "IDR", baseCurrency: "IDR", priceInBase: 1_500_000,
      fetchedAt: "2026-12-01T00:00:00.000Z", isStale: true,
    });
    expect(priceOf(asset({ symbol: "AAPL" }), [stale, fresh])).toBe(1_620_000);
    expect(priceOf(asset({ symbol: "AAPL" }), [stale, { ...fresh, manualOverridePrice: 1_700_000 }])).toBe(1_700_000);
  });

  it("values an unsuffixed IDX asset from its normalized cached price", () => {
    const row = normalizePrice({
      key: "STOCK:BBCA.JK/IDR", symbol: "BBCA.JK", assetClass: "IDX_STOCK", price: 9_975,
      quoteCurrency: "IDR", baseCurrency: "IDR", fetchedAt: NOW,
    });
    expect(priceOf(asset({ symbol: "BBCA", assetClass: "IDX_STOCK" }), [row])).toBe(9_975);
  });

  it("carries a manual override forward when the cache key differs", async () => {
    const existing = normalizePrice({
      key: "BTC/IDR", symbol: "BTC", assetClass: "CRYPTO", price: 900_000_000,
      quoteCurrency: "IDR", baseCurrency: "IDR", fetchedAt: "2026-12-01T00:00:00.000Z",
      manualOverridePrice: 999_000_000,
    });
    const fetch: FetchFn = async () => response(true, 200, { ticker: { btc_idr: { last: "1500000000" } } });
    const result = await syncMarketPrices([btcRequest], [existing], { fetch, now });
    expect(result.prices.find((p) => p.key === "CRYPTO:BTC/IDR")?.manualOverridePrice).toBe(999_000_000);
  });

  it("uses a stale cached FX rate instead of the hardcoded fallback for foreign quotes", async () => {
    const cachedFx = normalizePrice({
      key: "FX:USD/IDR", symbol: "USD", quoteCurrency: "IDR", baseCurrency: "IDR",
      price: 15_000, priceInBase: 15_000, fetchedAt: "2026-12-01T00:00:00.000Z", isStale: true,
    });
    const fetch: FetchFn = async () => response(true, 200, { chart: { result: [{ meta: { regularMarketPrice: 100, currency: "USD" } }] } });
    const request: PriceRequest = { key: "STOCK:AAPL/USD", symbol: "AAPL", domain: "STOCK", quoteCurrency: "USD", assetClass: "US_STOCK" };
    const result = await syncMarketPrices([request], [cachedFx], { fetch, now });
    expect(result.prices.find((p) => p.key === "STOCK:AAPL/USD")?.priceInBase).toBe(1_500_000);
  });

  it("uses FX fetched in the same sync for XAU/IDR per gram", async () => {
    const fetch: FetchFn = async (url) => {
      if (url.includes("currency-api")) return response(true, 200, { rates: { usd: 1 / 16_000 } });
      if (url.includes("chart")) return response(true, 200, { chart: { result: [{ meta: { regularMarketPrice: 3_000, currency: "USD" } }] } });
      return response(false, 404, {});
    };
    const requests: PriceRequest[] = [
      { key: "FX:USD/IDR", symbol: "USD", domain: "FX", quoteCurrency: "IDR", assetClass: "FIAT" },
      { key: "GOLD:XAU_IDR/IDR", symbol: "XAU_IDR", domain: "GOLD", quoteCurrency: "IDR", assetClass: "GOLD" },
    ];
    const result = await syncMarketPrices(requests, [], { fetch, now });
    const gold = result.prices.find((p) => p.key === "GOLD:XAU_IDR/IDR");
    expect(gold?.price).toBeCloseTo((3_000 * 16_000) / 31.1034768, 4);
  });

  it("makes no network call for an empty request set", async () => {
    let calls = 0;
    const fetch: FetchFn = async () => { calls++; return response(true, 200, {}); };
    const result = await syncMarketPrices([], [], { fetch, now });
    expect(calls).toBe(0);
    expect(result.prices).toEqual([]);
  });
});

describe("online/offline scope isolation", () => {
  const snapshot = () => ({
    ...buildCleanSnapshot(),
    wallets: [wallet({ id: "wal-idr", currency: "IDR" })],
    assets: [],
  });

  it("emits no request for base-currency fiat wallets only", () => {
    expect(collectPriceRequests(snapshot(), "IDR")).toEqual([]);
  });

  it("emits an FX request only for foreign-currency wallets", () => {
    const requests = collectPriceRequests({ ...snapshot(), wallets: [wallet({ currency: "USD" })] }, "IDR");
    expect(requests.map((r) => r.key)).toContain("FX:USD/IDR");
  });

  it("skips manual assets and emits normalized requests for tracked assets", () => {
    const snap = {
      ...snapshot(),
      assets: [
        asset({ id: "a1", symbol: "BTC", assetClass: "CRYPTO", currencyCode: "IDR" }),
        asset({ id: "a2", symbol: "MANUAL-COIN", assetClass: "CRYPTO", currencyCode: "IDR", priceSource: "MANUAL" }),
        asset({ id: "a3", symbol: "BBCA", assetClass: "IDX_STOCK", currencyCode: "IDR" }),
        asset({ id: "a4", symbol: "XAU_IDR", assetClass: "GOLD", currencyCode: "IDR" }),
      ],
    };
    const keys = collectPriceRequests(snap, "IDR").map((r) => r.key);
    expect(keys).toContain("CRYPTO:BTC/IDR");
    expect(keys).toContain("STOCK:BBCA.JK/IDR");
    expect(keys).toContain("GOLD:XAU_IDR/IDR");
    expect(keys.some((k) => k.includes("MANUAL"))).toBe(false);
  });

  it("skips assets in disabled asset classes", () => {
    const snap = {
      ...snapshot(),
      assets: [asset({ id: "a1", symbol: "BTC", assetClass: "CRYPTO", currencyCode: "IDR" })],
    };
    expect(collectPriceRequests(snap, "IDR", { enabledAssetClasses: ["IDX_STOCK"] })).toEqual([]);
  });

  it("never derives requests from journal entries or allocations", () => {
    const snap = { ...snapshot(), transactions: [], journalEntries: [], budgetAllocations: [] };
    expect(collectPriceRequests(snap, "IDR")).toEqual([]);
  });
});
