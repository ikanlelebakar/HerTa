import { describe, expect, it } from "vitest";
import type { MarketPrice } from "@herta/core-engine";
import { DEFAULT_EXCHANGE_RATES, applyBuybackOverride, fxRateToBase, hydrateMarketCache, ratesFromMarketPrices } from "../src/lib/market-sync";

describe("FX rates from market price cache", () => {
  it("derives IDR-per-unit display rates from cached FX rows", () => {
    const prices: MarketPrice[] = [
      { key: "FX:USD/IDR", symbol: "USD", price: 16_000, currencyCode: "IDR", quoteCurrency: "IDR", baseCurrency: "IDR", priceInBase: 16_000, fetchedAt: "2026-12-06T00:00:00.000Z" },
      { key: "FX:EUR/IDR", symbol: "EUR", price: 17_600, currencyCode: "IDR", quoteCurrency: "IDR", baseCurrency: "IDR", priceInBase: 17_600, fetchedAt: "2026-12-06T00:00:00.000Z" },
    ];
    const rates = ratesFromMarketPrices(prices, DEFAULT_EXCHANGE_RATES);
    expect(rates.USD).toBeCloseTo(1 / 16_000, 10);
    expect(rates.EUR).toBeCloseTo(1 / 17_600, 10);
    expect(rates.IDR).toBe(1);
  });

  it("falls back to safe offline rates for uncached currencies", () => {
    const rates = ratesFromMarketPrices([], DEFAULT_EXCHANGE_RATES);
    expect(rates.USD).toBe(DEFAULT_EXCHANGE_RATES.USD);
    expect(rates.SGD).toBe(DEFAULT_EXCHANGE_RATES.SGD);
  });

  it("converts a foreign amount to base using cached FX rather than the fallback", () => {
    const prices: MarketPrice[] = [
      { key: "FX:USD/IDR", symbol: "USD", price: 15_000, currencyCode: "IDR", quoteCurrency: "IDR", baseCurrency: "IDR", priceInBase: 15_000, fetchedAt: "2026-12-06T00:00:00.000Z" },
    ];
    expect(fxRateToBase("USD", prices)).toBe(15_000);
    expect(fxRateToBase("USD", [])).toBe(1 / DEFAULT_EXCHANGE_RATES.USD);
  });

  it("hydrates cached prices without erasing a manual override", () => {
    const stored: MarketPrice[] = [
      { key: "GOLD:XAU_IDR/IDR", symbol: "XAU_IDR", price: 1_900_000, currencyCode: "IDR", fetchedAt: "2026-12-06T00:00:00.000Z", isStale: true },
      { key: "CRYPTO:BTC/IDR", symbol: "BTC", price: 1_500_000_000, currencyCode: "IDR", fetchedAt: "2026-12-06T00:00:00.000Z" },
    ];
    const seed: MarketPrice[] = [
      { symbol: "XAU_IDR", price: 1_895_000, manualOverridePrice: 1_895_000, currencyCode: "IDR", updatedAt: "2025-12-18" },
    ];
    const hydrated = hydrateMarketCache(stored, seed);
    expect(hydrated.find((p) => p.symbol === "XAU_IDR")?.manualOverridePrice).toBe(1_895_000);
    expect(hydrated.find((p) => p.symbol === "XAU_IDR")?.price).toBe(1_900_000);
    expect(hydrated.find((p) => p.symbol === "BTC")?.isStale).toBe(false);
  });

  it("keeps normalized cache fields when writing a manual buyback override", () => {
    const cached: MarketPrice = {
      key: "GOLD:XAU_IDR/IDR", symbol: "XAU_IDR", assetClass: "GOLD", price: 1_900_000,
      currencyCode: "IDR", quoteCurrency: "IDR", baseCurrency: "IDR", priceInBase: 1_900_000,
      providerId: "gold-xau-spot-free", providerTier: 1, fetchedAt: "2026-12-06T00:00:00.000Z",
    };
    const updated = applyBuybackOverride(cached, 2_000_000);
    expect(updated).not.toBeNull();
    expect(updated?.key).toBe("GOLD:XAU_IDR/IDR");
    expect(updated?.fetchedAt).toBe("2026-12-06T00:00:00.000Z");
    expect(updated?.priceInBase).toBe(1_900_000);
    expect(updated?.manualOverridePrice).toBe(2_000_000);
    expect(updated?.isStale).toBe(false);
  });
});
