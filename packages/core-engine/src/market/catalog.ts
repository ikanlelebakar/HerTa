import type { AssetClass, CurrencyCode } from "../types";

/** Offline-first ticker catalog shared by the Add Asset combobox. */
export interface SymbolCatalogEntry {
  symbol: string;
  name: string;
  assetClass: AssetClass;
  currencyCode: CurrencyCode;
}

export const SYMBOL_CATALOG: SymbolCatalogEntry[] = [
  { symbol: "BBCA.JK", name: "Bank Central Asia", assetClass: "IDX_STOCK", currencyCode: "IDR" },
  { symbol: "BBRI.JK", name: "Bank Rakyat Indonesia", assetClass: "IDX_STOCK", currencyCode: "IDR" },
  { symbol: "BMRI.JK", name: "Bank Mandiri", assetClass: "IDX_STOCK", currencyCode: "IDR" },
  { symbol: "BBNI.JK", name: "Bank Negara Indonesia", assetClass: "IDX_STOCK", currencyCode: "IDR" },
  { symbol: "TLKM.JK", name: "Telkom Indonesia", assetClass: "IDX_STOCK", currencyCode: "IDR" },
  { symbol: "ASII.JK", name: "Astra International", assetClass: "IDX_STOCK", currencyCode: "IDR" },
  { symbol: "ICBP.JK", name: "Indofood CBP Sukses Makmur", assetClass: "IDX_STOCK", currencyCode: "IDR" },
  { symbol: "INDF.JK", name: "Indofood Sukses Makmur", assetClass: "IDX_STOCK", currencyCode: "IDR" },
  { symbol: "UNVR.JK", name: "Unilever Indonesia", assetClass: "IDX_STOCK", currencyCode: "IDR" },
  { symbol: "GOTO.JK", name: "GoTo Gojek Tokopedia", assetClass: "IDX_STOCK", currencyCode: "IDR" },
  { symbol: "AMMN.JK", name: "Amman Mineral Internasional", assetClass: "IDX_STOCK", currencyCode: "IDR" },
  { symbol: "BREN.JK", name: "Barito Renewables Energy", assetClass: "IDX_STOCK", currencyCode: "IDR" },
  { symbol: "ADRO.JK", name: "Alamtri Resources Indonesia", assetClass: "IDX_STOCK", currencyCode: "IDR" },
  { symbol: "ANTM.JK", name: "Aneka Tambang", assetClass: "IDX_STOCK", currencyCode: "IDR" },
  { symbol: "PGAS.JK", name: "Perusahaan Gas Negara", assetClass: "IDX_STOCK", currencyCode: "IDR" },
  { symbol: "AAPL", name: "Apple Inc.", assetClass: "US_STOCK", currencyCode: "USD" },
  { symbol: "MSFT", name: "Microsoft Corporation", assetClass: "US_STOCK", currencyCode: "USD" },
  { symbol: "NVDA", name: "NVIDIA Corporation", assetClass: "US_STOCK", currencyCode: "USD" },
  { symbol: "GOOGL", name: "Alphabet Inc.", assetClass: "US_STOCK", currencyCode: "USD" },
  { symbol: "AMZN", name: "Amazon.com Inc.", assetClass: "US_STOCK", currencyCode: "USD" },
  { symbol: "META", name: "Meta Platforms Inc.", assetClass: "US_STOCK", currencyCode: "USD" },
  { symbol: "TSLA", name: "Tesla Inc.", assetClass: "US_STOCK", currencyCode: "USD" },
  { symbol: "VOO", name: "Vanguard S&P 500 ETF", assetClass: "US_STOCK", currencyCode: "USD" },
  { symbol: "VTI", name: "Vanguard Total Stock Market ETF", assetClass: "US_STOCK", currencyCode: "USD" },
  { symbol: "QQQ", name: "Invesco QQQ Trust", assetClass: "US_STOCK", currencyCode: "USD" },
  { symbol: "SCHD", name: "Schwab US Dividend Equity ETF", assetClass: "US_STOCK", currencyCode: "USD" },
  { symbol: "VT", name: "Vanguard Total World Stock ETF", assetClass: "US_STOCK", currencyCode: "USD" },
  { symbol: "BTC", name: "Bitcoin", assetClass: "CRYPTO", currencyCode: "USD" },
  { symbol: "ETH", name: "Ethereum", assetClass: "CRYPTO", currencyCode: "USD" },
  { symbol: "SOL", name: "Solana", assetClass: "CRYPTO", currencyCode: "USD" },
  { symbol: "BNB", name: "BNB", assetClass: "CRYPTO", currencyCode: "USD" },
  { symbol: "XRP", name: "XRP", assetClass: "CRYPTO", currencyCode: "USD" },
  { symbol: "USDT", name: "Tether USD", assetClass: "CRYPTO", currencyCode: "USD" },
  { symbol: "USDC", name: "USD Coin", assetClass: "CRYPTO", currencyCode: "USD" },
  { symbol: "XAU", name: "Spot Gold / Emas Global", assetClass: "GOLD", currencyCode: "USD" },
  { symbol: "ANTAM", name: "Emas Antam", assetClass: "GOLD", currencyCode: "IDR" },
  { symbol: "XAG", name: "Silver", assetClass: "GOLD", currencyCode: "USD" },
  { symbol: "RDPU", name: "Reksa Dana Pasar Uang", assetClass: "MUTUAL_FUND", currencyCode: "IDR" },
  { symbol: "RDPT", name: "Reksa Dana Pendapatan Tetap", assetClass: "MUTUAL_FUND", currencyCode: "IDR" },
  { symbol: "RDS", name: "Reksa Dana Saham", assetClass: "MUTUAL_FUND", currencyCode: "IDR" },
  { symbol: "RDI", name: "Reksa Dana Indeks", assetClass: "MUTUAL_FUND", currencyCode: "IDR" },
];

/** Instant offline search by ticker or display name. */
export function searchSymbolCatalog(query: string): SymbolCatalogEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  return SYMBOL_CATALOG
    .filter((entry) => entry.symbol.toLowerCase().includes(needle) || entry.name.toLowerCase().includes(needle))
    .slice(0, 20);
}
