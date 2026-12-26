import { describe, expect, it } from "vitest";
import { PROVIDERS, normalizePrice, normalizeSymbol, xauIdrPerGram } from "../src/market";

describe("market price normalization", () => {
  it("appends .JK to unsuffixed IDX tickers", () => {
    expect(normalizeSymbol("BBCA", "IDX_STOCK")).toBe("BBCA.JK");
  });

  it("preserves explicit exchange suffixes and non-IDX symbols", () => {
    expect(normalizeSymbol("BBCA.JK", "IDX_STOCK")).toBe("BBCA.JK");
    expect(normalizeSymbol("CSPX.L", "US_STOCK")).toBe("CSPX.L");
    expect(normalizeSymbol("AAPL", "US_STOCK")).toBe("AAPL");
  });

  it("converts XAU USD per troy ounce to IDR per gram", () => {
    expect(xauIdrPerGram(3000, 16_000)).toBeCloseTo((3000 * 16_000) / 31.1034768, 6);
  });

  it("fills normalized cache fields from a partial row", () => {
    const row = normalizePrice({
      key: "CRYPTO:BTC/IDR",
      symbol: "BTC",
      assetClass: "CRYPTO",
      price: 1_600_000_000,
      quoteCurrency: "IDR",
      baseCurrency: "IDR",
      providerId: "crypto-indodax-public",
      providerTier: 1,
      fetchedAt: "2026-12-06T00:00:00.000Z",
    });
    expect(row.key).toBe("CRYPTO:BTC/IDR");
    expect(row.priceInBase).toBe(1_600_000_000);
    expect(row.isStale).toBe(false);
    expect(row.manualOverridePrice).toBeUndefined();
  });

  it("registers every provider with a unique id, valid tier and at least one domain", () => {
    expect(new Set(PROVIDERS.map((p) => p.id)).size).toBe(PROVIDERS.length);
    for (const provider of PROVIDERS) {
      expect([1, 2, 3]).toContain(provider.tier);
      expect(provider.domains.length).toBeGreaterThan(0);
    }
    expect(PROVIDERS.some((p) => p.id === "crypto-indodax-public" && p.tier === 1 && !p.requiresKey)).toBe(true);
    expect(PROVIDERS.some((p) => p.id === "coingecko-pro" && p.tier === 3 && p.requiresKey)).toBe(true);
  });
});
