/**
 * Local statement parsers, import deduplication, rule evaluation and
 * (from later milestones) read-only external connectors. All parsers are
 * deterministic: bytes/string in, normalized structured rows out.
 */
import type { ImportedRow, MarketPrice } from "@herta/core-engine";

export * from "./csv";
export * from "./dates";
export * from "./numbers";
export * from "./presets";
export * from "./statement";
export * from "./dedupe";
export * from "./categorize";
export * from "./import-rows";
export * from "./ibkr-xml";
export * from "./ibkr-mapper";
export * from "./ibkr-connector";
export * from "./onchain-units";
export * from "./onchain-validation";
export * from "./onchain-providers";
export * from "./onchain-reconcile";

export interface CsvImporter {
  /** Detect bank format and parse rows. */
  parse(content: string): Promise<ImportedRow[]>;
  detectFormat(content: string): Promise<string | null>;
}

export interface OcrScanner {
  /** Extract merchant, date and total from a receipt image. */
  scanReceipt(image: Uint8Array): Promise<{ merchant: string; date: string; total: number } | null>;
}

export interface PriceFeed {
  /** IDX price feed (Yahoo Finance / IDX) and gold buyback sync. */
  fetchPrices(symbols: string[]): Promise<MarketPrice[]>;
}
