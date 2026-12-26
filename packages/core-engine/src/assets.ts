import { normalizeSymbol } from "./market/normalize";
import type { Asset, AssetClass } from "./types";

/** Find a live asset with the same canonical symbol in the same class. */
export function findDuplicateAsset(
  assets: Asset[],
  symbol: string,
  assetClass: AssetClass,
): Asset | undefined {
  const canonical = normalizeSymbol(symbol, assetClass);
  return assets.find((asset) =>
    !asset.deletedAt
    && asset.assetClass === assetClass
    && normalizeSymbol(asset.symbol, asset.assetClass) === canonical,
  );
}
