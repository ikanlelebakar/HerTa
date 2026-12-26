import { FALLBACK_EXCHANGE_RATES, priceKey, xauIdrPerGram } from "./normalize";
import type {
  MarketDomain,
  ParsedQuote,
  PriceRequest,
  ProviderCall,
  ProviderContext,
  ProviderDefinition,
  ProviderId,
} from "./types";

/** User-overridable ticker → CoinGecko id map. */
export const COINGECKO_IDS: Record<string, string> = {
  BTC: "bitcoin",
  ETH: "ethereum",
  SOL: "solana",
  USDT: "tether",
  BNB: "binancecoin",
  XRP: "ripple",
  ADA: "cardano",
  DOGE: "dogecoin",
  AVAX: "avalanche-2",
  LINK: "chainlink",
  MATIC: "matic-network",
  TON: "the-open-network",
};

export const COINGECKO_PUBLIC = "https://api.coingecko.com/api/v3/simple/price";
export const COINGECKO_PRO = "https://pro-api.coingecko.com/api/v3/simple/price";
export const YAHOO_CHART = "https://query1.finance.yahoo.com/v8/finance/chart";
export const INDODAX_TICKERS = "https://indodax.com/api/ticker_all";
export const CURRENCY_CDN = "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/idr.json";
export const CURRENCY_CDN_MIRROR = "https://latest.currency-api.pages.dev/v1/currencies/idr.json";
export const FRANKFURTER = "https://api.frankfurter.app/latest?from=USD&to=IDR";

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function numeric(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function usdIdrOf(ctx: ProviderContext): number {
  const live = ctx.fxRates?.get("USD");
  if (live && live > 0) return live;
  const cached = ctx.existing.find((p) => p.key === "FX:USD/IDR" || p.symbol === "USD/IDR");
  return numeric(cached?.priceInBase ?? cached?.price) || 1 / FALLBACK_EXCHANGE_RATES.USD;
}

function fxRequests(ctx: ProviderContext): PriceRequest[] {
  return ctx.requests.filter((r) => r.domain === "FX");
}

function quoteFromFx(symbol: string, price: number, ctx: ProviderContext): ParsedQuote {
  return {
    key: priceKey("FX", symbol, "IDR"),
    symbol,
    assetClass: "FIAT",
    quoteCurrency: "IDR",
    price,
    priceInBase: price,
    fetchedAt: ctx.fetchedAt,
  };
}

function coingeckoIds(ctx: ProviderContext): { symbols: string[]; ids: string[] } {
  const symbols = ctx.requests.filter((r) => r.domain === "CRYPTO").map((r) => r.symbol);
  const ids = [...new Set(symbols.map((s) => ctx.symbolOverrides[s] ?? COINGECKO_IDS[s] ?? s.toLowerCase()))];
  return { symbols, ids };
}

function parseCoinGecko(body: unknown, ctx: ProviderContext): ParsedQuote[] {
  const data = record(body);
  if (!data) return [];
  const quotes: ParsedQuote[] = [];
  for (const request of ctx.requests.filter((r) => r.domain === "CRYPTO")) {
    const id = ctx.symbolOverrides[request.symbol] ?? COINGECKO_IDS[request.symbol] ?? request.symbol.toLowerCase();
    const row = record(data[id]);
    if (!row) continue;
    for (const currency of ["IDR", "USD"] as const) {
      const price = numeric(row[currency.toLowerCase()]);
      if (price <= 0) continue;
      quotes.push({
        key: priceKey("CRYPTO", request.symbol, currency),
        symbol: request.symbol,
        assetClass: request.assetClass ?? "CRYPTO",
        quoteCurrency: currency,
        price,
        fetchedAt: ctx.fetchedAt,
      });
    }
  }
  return quotes;
}

function coingeckoCall(url: string, apiKey: string | undefined): ProviderCall {
  return {
    url,
    headers: apiKey ? { "x-cg-demo-api-key": apiKey } : undefined,
    parse: (body, ctx) => parseCoinGecko(body, ctx),
  };
}

function yahooCall(symbol: string, domain: MarketDomain): ProviderCall {
  return {
    url: `${YAHOO_CHART}/${encodeURIComponent(symbol)}?interval=1d&range=1d`,
    parse: (body, ctx) => {
      const data = record(body);
      const chart = record(data?.chart);
      const result = Array.isArray(chart?.result) ? record(chart.result[0]) : null;
      const meta = record(result?.meta);
      const price = numeric(meta?.regularMarketPrice);
      if (price <= 0) return [];
      const currency = String(meta?.currency ?? (domain === "GOLD" ? "USD" : "IDR")).toUpperCase();
      if (domain === "GOLD") {
        const usdIdr = usdIdrOf(ctx);
        return [
          { key: priceKey("GOLD", "XAU_IDR", "IDR"), symbol: "XAU_IDR", assetClass: "GOLD", quoteCurrency: "IDR", price: xauIdrPerGram(price, usdIdr), fetchedAt: ctx.fetchedAt },
          { key: priceKey("GOLD", "XAUUSD", "USD"), symbol: "XAUUSD", assetClass: "GOLD", quoteCurrency: "USD", price, fetchedAt: ctx.fetchedAt },
        ];
      }
      const request = ctx.requests.find((r) => r.domain === "STOCK" && (r.symbol === symbol || r.key.endsWith(`${symbol}/${currency}`)));
      return [{
        key: request?.key ?? priceKey("STOCK", symbol, currency),
        symbol: request?.symbol ?? symbol,
        assetClass: request?.assetClass ?? "STOCK",
        quoteCurrency: currency,
        price,
        fetchedAt: ctx.fetchedAt,
      }];
    },
  };
}

function genericQuoteCall(url: string, request: PriceRequest, pick: (body: Record<string, unknown>) => number): ProviderCall {
  return {
    url,
    parse: (body, ctx) => {
      const data = record(body);
      const price = data ? pick(data) : 0;
      if (price <= 0) return [];
      return [{
        key: request.key,
        symbol: request.symbol,
        assetClass: request.assetClass ?? "",
        quoteCurrency: request.quoteCurrency,
        price,
        fetchedAt: ctx.fetchedAt,
      }];
    },
  };
}

function providerSymbol(request: PriceRequest, id: ProviderId): string {
  if (request.domain !== "FX") return request.symbol;
  if (id === "twelvedata-free") return `${request.symbol}/${request.quoteCurrency}`;
  if (id === "finnhub-free") return `OANDA:${request.symbol}_${request.quoteCurrency}`;
  return request.symbol;
}

function quoteUrl(base: string, symbol: string, apiKey: string, path = "quote"): string {
  return `${base}/${path}?symbol=${encodeURIComponent(symbol)}&token=${encodeURIComponent(apiKey)}`;
}

export const PROVIDERS: ProviderDefinition[] = [
  {
    id: "fx-free-cdn", tier: 1, label: "Currency CDN", domains: ["FX"], requiresKey: false,
    buildCalls: () => [
      {
        url: CURRENCY_CDN,
        parse: (body, ctx) => {
          const rates = record(record(body)?.rates);
          if (!rates) return [];
          return fxRequests(ctx).flatMap((r) => {
            const perUnit = numeric(rates[r.symbol.toLowerCase()]);
            return perUnit > 0 ? [quoteFromFx(r.symbol, 1 / perUnit, ctx)] : [];
          });
        },
      },
      {
        url: CURRENCY_CDN_MIRROR,
        parse: (body, ctx) => {
          const rates = record(record(body)?.rates);
          if (!rates) return [];
          return fxRequests(ctx).flatMap((r) => {
            const perUnit = numeric(rates[r.symbol.toLowerCase()]);
            return perUnit > 0 ? [quoteFromFx(r.symbol, 1 / perUnit, ctx)] : [];
          });
        },
      },
    ],
  },
  {
    id: "fx-frankfurter", tier: 1, label: "Frankfurter", domains: ["FX"], requiresKey: false,
    buildCalls: () => [{
      url: FRANKFURTER,
      parse: (body, ctx) => {
        const rates = record(record(body)?.rates);
        const idr = numeric(rates?.IDR);
        return idr > 0 ? fxRequests(ctx).filter((r) => r.symbol === "USD").map((r) => quoteFromFx(r.symbol, idr, ctx)) : [];
      },
    }],
  },
  {
    id: "crypto-indodax-public", tier: 1, label: "Indodax Public", domains: ["CRYPTO"], requiresKey: false,
    buildCalls: () => [{
      url: INDODAX_TICKERS,
      parse: (body, ctx) => {
        const ticker = record(record(body)?.ticker);
        if (!ticker) return [];
        return ctx.requests.filter((r) => r.domain === "CRYPTO").flatMap((r) => {
          const row = record(ticker[`${r.symbol.toLowerCase()}_idr`]);
          const price = numeric(row?.last);
          return price > 0 ? [{
            key: priceKey("CRYPTO", r.symbol, "IDR"),
            symbol: r.symbol,
            assetClass: r.assetClass ?? "CRYPTO",
            quoteCurrency: "IDR",
            price,
            fetchedAt: ctx.fetchedAt,
          }] : [];
        });
      },
    }],
  },
  {
    id: "crypto-coingecko-public", tier: 1, label: "CoinGecko Public", domains: ["CRYPTO"], requiresKey: false,
    buildCalls: (ctx) => {
      const { ids } = coingeckoIds(ctx);
      return [coingeckoCall(`${COINGECKO_PUBLIC}?ids=${ids.join(",")}&vs_currencies=usd,idr`, undefined)];
    },
  },
  {
    id: "stocks-yahoo-free", tier: 1, label: "Yahoo Finance", domains: ["STOCK"], requiresKey: false,
    buildCalls: (ctx) => ctx.requests.filter((r) => r.domain === "STOCK").map((r) => yahooCall(r.symbol, "STOCK")),
  },
  {
    id: "gold-xau-spot-free", tier: 1, label: "Gold Spot XAU/IDR", domains: ["GOLD"], requiresKey: false,
    buildCalls: () => [yahooCall("XAUUSD=X", "GOLD")],
  },
  {
    id: "finnhub-free", tier: 2, label: "Finnhub", domains: ["STOCK", "FX"], requiresKey: true,
    buildCalls: (ctx) => ctx.requests.filter((r) => r.domain === "STOCK" || r.domain === "FX").map((r) =>
      genericQuoteCall(quoteUrl("https://finnhub.io/api/v1", providerSymbol(r, "finnhub-free"), ctx.apiKey ?? ""), r, (b) => numeric(b.c))),
  },
  {
    id: "coingecko-demo", tier: 2, label: "CoinGecko Demo", domains: ["CRYPTO"], requiresKey: true,
    buildCalls: (ctx) => {
      const { ids } = coingeckoIds(ctx);
      return [coingeckoCall(`${COINGECKO_PUBLIC}?ids=${ids.join(",")}&vs_currencies=usd,idr`, ctx.apiKey)];
    },
  },
  {
    id: "alphavantage-free", tier: 2, label: "Alpha Vantage", domains: ["STOCK"], requiresKey: true,
    buildCalls: (ctx) => ctx.requests.filter((r) => r.domain === "STOCK").map((r) =>
      genericQuoteCall(`https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=${encodeURIComponent(r.symbol)}&apikey=${encodeURIComponent(ctx.apiKey ?? "")}`, r,
        (b) => numeric(record(b["Global Quote"])?.["05. price"]))),
  },
  {
    id: "twelvedata-free", tier: 2, label: "Twelve Data", domains: ["STOCK", "FX"], requiresKey: true,
    buildCalls: (ctx) => ctx.requests.filter((r) => r.domain === "STOCK" || r.domain === "FX").map((r) =>
      genericQuoteCall(`https://api.twelvedata.com/quote?symbol=${encodeURIComponent(providerSymbol(r, "twelvedata-free"))}&apikey=${encodeURIComponent(ctx.apiKey ?? "")}`, r, (b) => numeric(b.close))),
  },
  {
    id: "coingecko-pro", tier: 3, label: "CoinGecko Pro", domains: ["CRYPTO"], requiresKey: true,
    buildCalls: (ctx) => {
      const { ids } = coingeckoIds(ctx);
      const call = coingeckoCall(`${COINGECKO_PRO}?ids=${ids.join(",")}&vs_currencies=usd,idr`, ctx.apiKey);
      return [{ ...call, headers: { "x-cg-pro-api-key": ctx.apiKey ?? "" } }];
    },
  },
  {
    id: "fmp-paid", tier: 3, label: "Financial Modeling Prep", domains: ["STOCK"], requiresKey: true,
    buildCalls: (ctx) => ctx.requests.filter((r) => r.domain === "STOCK").map((r) =>
      genericQuoteCall(`https://financialmodelingprep.com/api/v3/quote/${encodeURIComponent(r.symbol)}?apikey=${encodeURIComponent(ctx.apiKey ?? "")}`, r,
        (b) => { const first = Array.isArray(b) ? record(b[0]) : null; return numeric(first?.price); })),
  },
  {
    id: "polygon-paid", tier: 3, label: "Polygon", domains: ["STOCK"], requiresKey: true,
    buildCalls: (ctx) => ctx.requests.filter((r) => r.domain === "STOCK").map((r) =>
      genericQuoteCall(`https://api.polygon.io/v2/last/trade/${encodeURIComponent(r.symbol)}?apiKey=${encodeURIComponent(ctx.apiKey ?? "")}`, r,
        (b) => numeric(record(record(b)?.results)?.p))),
  },
  {
    id: "ibkr-flex", tier: 3, label: "IBKR Flex Web Service", domains: ["STOCK", "FX"], requiresKey: true,
    buildCalls: (ctx) => ctx.requests.filter((r) => r.domain === "STOCK" || r.domain === "FX").map((r) =>
      genericQuoteCall(`https://www.ibkr.com/flex/statement?token=${encodeURIComponent(ctx.apiKey ?? "")}&queryid=${encodeURIComponent(ctx.symbolOverrides.queryId ?? "")}`, r, () => 0)),
  },
];

export function providerById(id: ProviderId): ProviderDefinition | undefined {
  return PROVIDERS.find((provider) => provider.id === id);
}
