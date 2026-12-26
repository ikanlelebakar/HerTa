import { describe, expect, it, vi } from "vitest";
import {
  syncMarketPrices,
  type PriceRequest,
  type ProviderDefinition,
} from "../src/market";

describe("syncMarketPrices with plugin extraProviders", () => {
  const requests: PriceRequest[] = [
    { key: "FX:USD/IDR", symbol: "USD", domain: "FX", quoteCurrency: "IDR", assetClass: "FIAT" },
  ];

  it("resolves quotes from a preferred plugin provider and respects 3-tier fallback", async () => {
    const pluginProvider: ProviderDefinition = {
      id: "plugin:acme.fx-feed",
      tier: 2,
      label: "Acme FX Feed",
      domains: ["FX"],
      requiresKey: false,
      buildCalls: () => [],
      execute: vi.fn(async (ctx) => [
        {
          key: "FX:USD/IDR",
          symbol: "USD",
          assetClass: "FIAT",
          quoteCurrency: "IDR",
          price: 16420,
          priceInBase: 16420,
          fetchedAt: ctx.fetchedAt,
        },
      ]),
    };

    const builtinFetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ rates: { IDR: 16000 } }),
    }));

    // Preferred plugin provider wins over Tier 1 built-in
    const preferredRes = await syncMarketPrices(requests, [], {
      fetch: builtinFetch,
      baseCurrency: "IDR",
      enabledProviders: ["fx-frankfurter"],
      extraProviders: [pluginProvider],
      preferredProviders: { FX: "plugin:acme.fx-feed" },
    });
    expect(preferredRes.errors).toEqual([]);
    expect(preferredRes.prices).toHaveLength(1);
    expect(preferredRes.prices[0].price).toBe(16420);
    expect(preferredRes.prices[0].providerId).toBe("plugin:acme.fx-feed");
    expect(builtinFetch).not.toHaveBeenCalled();

    // Without preference, Tier 1 built-in runs first and falls back to Tier 2 plugin on failure
    const failingFetch = vi.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
    }));
    const fallbackRes = await syncMarketPrices(requests, [], {
      fetch: failingFetch,
      baseCurrency: "IDR",
      enabledProviders: ["fx-frankfurter"],
      extraProviders: [pluginProvider],
    });
    expect(failingFetch).toHaveBeenCalled();
    expect(fallbackRes.prices).toHaveLength(1);
    expect(fallbackRes.prices[0].providerId).toBe("plugin:acme.fx-feed");
    expect(fallbackRes.prices[0].price).toBe(16420);
  });
});
