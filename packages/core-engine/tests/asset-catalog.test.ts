import { describe, expect, it } from "vitest";
import { findDuplicateAsset } from "../src/assets";
import { normalizeSymbol } from "../src/market/normalize";
import { searchSymbolCatalog } from "../src/market/catalog";
import type { Asset } from "../src/types";

function asset(symbol: string, assetClass: string, id = "a1", deletedAt: string | null = null): Asset {
  return {
    id, symbol, name: symbol, assetClass, currencyCode: "IDR",
    includeInNetWorth: true, walletId: undefined,
    hlcTimestamp: "t", deviceId: "d", deletedAt,
  };
}

describe("canonical asset symbols", () => {
  it("normalizes IDX tickers with .JK", () => {
    expect(normalizeSymbol(" bbca ", "IDX_STOCK")).toBe("BBCA.JK");
    expect(normalizeSymbol("BBCA.JK", "IDX_STOCK")).toBe("BBCA.JK");
    expect(normalizeSymbol("aapl", "US_STOCK")).toBe("AAPL");
  });

  it("rejects duplicates in the same class and ignores tombstoned assets", () => {
    const assets = [asset("BBCA.JK", "IDX_STOCK"), asset("AAPL", "US_STOCK"), asset("BTC", "CRYPTO", "a3", "2026-01-01")];
    expect(findDuplicateAsset(assets, "bbca", "IDX_STOCK")?.id).toBe("a1");
    expect(findDuplicateAsset(assets, "BBCA.JK", "IDX_STOCK")?.id).toBe("a1");
    expect(findDuplicateAsset(assets, "BBCA", "US_STOCK")).toBeUndefined();
    expect(findDuplicateAsset(assets, "BTC", "CRYPTO")).toBeUndefined();
  });
});

describe("symbol catalog", () => {
  it("filters by ticker and by company name across classes", () => {
    expect(searchSymbolCatalog("bbca").map((e) => e.symbol)).toContain("BBCA.JK");
    expect(searchSymbolCatalog("bank central").map((e) => e.symbol)).toContain("BBCA.JK");
    expect(searchSymbolCatalog("aapl").map((e) => e.symbol)).toContain("AAPL");
    expect(searchSymbolCatalog("bitcoin").map((e) => e.symbol)).toContain("BTC");
    expect(searchSymbolCatalog("gold").map((e) => e.symbol)).toContain("XAU");
    expect(searchSymbolCatalog("reksa").every((e) => e.assetClass === "MUTUAL_FUND")).toBe(true);
  });

  it("returns an empty list for an unknown query", () => {
    expect(searchSymbolCatalog("zzzzzz-not-a-ticker")).toEqual([]);
  });
});
