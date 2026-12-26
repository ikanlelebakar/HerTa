import { describe, expect, it } from "vitest";
import { validateJournalBalance, type Asset, type Category } from "@herta/core-engine";
import {
  IbkrFlexConnector,
  IbkrFlexError,
  buildIbkrLedgerEntries,
  liveIbkrImportHashes,
  mapFlexStatementToPreview,
  parseFlexStatementXml,
  redactFlexSecret,
  type HttpTransport,
} from "../src/index";

const SAMPLE_FLEX_XML = `<?xml version="1.0" encoding="UTF-8"?>
<FlexQueryResponse queryName="HerTaActivity" type="AF">
  <FlexStatements count="1">
    <FlexStatement accountId="U1234567" fromDate="20260101" toDate="20260131" whenGenerated="20260131;180000" currency="USD">
      <Trades>
        <Trade accountId="U1234567" currency="USD" fxRateToBase="1" assetCategory="STK" symbol="AAPL" description="APPLE INC" listingExchange="NASDAQ" tradeID="T-1001" ibExecID="E-1001" tradeDate="20260105" dateTime="20260105;103000" buySell="BUY" quantity="10" tradePrice="100.00" ibCommission="-1.00" ibCommissionCurrency="USD" />
        <Trade accountId="U1234567" currency="USD" fxRateToBase="1" assetCategory="STK" symbol="AAPL" description="APPLE INC" listingExchange="NASDAQ" tradeID="T-1002" ibExecID="E-1002" tradeDate="20260115" dateTime="20260115;141500" buySell="SELL" quantity="-4" tradePrice="120.00" ibCommission="-1.00" ibCommissionCurrency="USD" />
        <Trade accountId="U1234567" currency="USD" fxRateToBase="1" assetCategory="STK" symbol="VOO" description="VANGUARD S&amp;P 500 ETF" listingExchange="ARCA" tradeID="" ibExecID="E-DRIP-1" tradeDate="20260120" dateTime="20260120;160000" buySell="BUY" quantity="0.5" tradePrice="500.00" ibCommission="0" notes="O;RI" />
      </Trades>
      <CashTransactions>
        <CashTransaction accountId="U1234567" currency="USD" fxRateToBase="1" assetCategory="STK" symbol="AAPL" description="AAPL(US0378331005) Cash Dividend USD 0.25 per Share" dateTime="20260122;090000" amount="25.00" type="Dividends" transactionID="C-2001" />
        <CashTransaction accountId="U1234567" currency="USD" fxRateToBase="1" assetCategory="STK" symbol="AAPL" description="AAPL(US0378331005) Cash Dividend - US Tax" dateTime="20260122;090001" amount="-3.75" type="Withholding Tax" transactionID="C-2002" />
        <CashTransaction accountId="U1234567" currency="USD" fxRateToBase="1" symbol="" description="Electronic Fund Transfer" dateTime="20260102;080000" amount="2000.00" type="Deposits/Withdrawals" transactionID="C-2003" />
        <CashTransaction accountId="U1234567" currency="USD" fxRateToBase="1" symbol="" description="USD Credit Interest for Jan-2026" dateTime="20260131;170000" amount="4.20" type="Broker Interest Received" transactionID="C-2004" />
        <CashTransaction accountId="U1234567" currency="USD" fxRateToBase="1" assetCategory="STK" symbol="MSFT" description="MSFT Payment In Lieu of Dividend" dateTime="20260125;090000" amount="10.00" type="Payment In Lieu Of Dividends" transactionID="C-2005" />
      </CashTransactions>
      <OpenPositions>
        <OpenPosition accountId="U1234567" currency="USD" fxRateToBase="1" assetCategory="STK" symbol="AAPL" description="APPLE INC" position="6" markPrice="125.50" positionValue="753.00" costBasisPrice="100.10" costBasisMoney="600.60" fifoPnlUnrealized="152.40" reportDate="20260131" />
      </OpenPositions>
    </FlexStatement>
  </FlexStatements>
</FlexQueryResponse>`;

const MULTI_CCY_XML = `<?xml version="1.0" encoding="UTF-8"?>
<FlexQueryResponse queryName="MultiCcy" type="AF">
  <FlexStatements count="1">
    <FlexStatement accountId="U999" fromDate="20260101" toDate="20260131" currency="USD">
      <Trades>
        <Trade currency="EUR" fxRateToBase="1.10" assetCategory="STK" symbol="ASML" description="ASML HOLDING NV" tradeID="T-EUR-1" tradeDate="20260110" buySell="BUY" quantity="2" tradePrice="700.00" ibCommission="-2.00" />
      </Trades>
      <CashTransactions>
        <CashTransaction currency="USD" fxRateToBase="1" symbol="AAPL" description="Cash Dividend" dateTime="20260112" amount="12.50" type="Dividends" transactionID="C-USD-1" />
      </CashTransactions>
    </FlexStatement>
  </FlexStatements>
</FlexQueryResponse>`;

const NO_ID_FALLBACK_XML = `<?xml version="1.0" encoding="UTF-8"?>
<FlexQueryResponse queryName="NoIds" type="AF">
  <FlexStatements count="1">
    <FlexStatement accountId="U999" currency="USD">
      <Trades>
        <Trade currency="USD" fxRateToBase="1" assetCategory="STK" symbol="SPY" description="SPDR S&amp;P 500" tradeDate="20260110" buySell="BUY" quantity="1" tradePrice="500.00" ibCommission="-0.50" />
        <Trade currency="USD" fxRateToBase="1" assetCategory="STK" symbol="SPY" description="SPDR S&amp;P 500" tradeDate="20260110" buySell="BUY" quantity="1" tradePrice="500.00" ibCommission="-0.50" />
      </Trades>
    </FlexStatement>
  </FlexStatements>
</FlexQueryResponse>`;

const CATEGORIES: Category[] = [
  {
    id: "cat-income", name: "Income", categoryGroup: "grp-income", groupId: "grp-income",
    defaultFlow: "INFLOW", cashflowClass: "INCOME", isSystemManaged: false, isEmergencyFund: false,
    isArchived: false, archived: false, monthlyTarget: 0, rollover: false,
    hlcTimestamp: "t", deviceId: "d", deletedAt: null,
  },
  {
    id: "cat-bank-fees", name: "Bank Fees", categoryGroup: "grp-lifestyle", groupId: "grp-lifestyle",
    defaultFlow: "OUTFLOW", cashflowClass: "DISCRETIONARY_EXPENSE", isSystemManaged: false, isEmergencyFund: false,
    isArchived: false, archived: false, monthlyTarget: 0, rollover: false,
    hlcTimestamp: "t", deviceId: "d", deletedAt: null,
  },
];

describe("IBKR Flex XML parser and accounting mapper", () => {
  it("parses BUY, partial SELL, DIVIDEND_UNIT, CashTransactions, and read-only OpenPositions", async () => {
    const parsed = parseFlexStatementXml(SAMPLE_FLEX_XML);
    expect(parsed.trades).toHaveLength(3);
    expect(parsed.cashTransactions).toHaveLength(5);
    expect(parsed.openPositions).toHaveLength(1);
    expect(parsed.openPositions[0]).toMatchObject({
      symbol: "AAPL",
      position: 6,
      markPrice: 125.5,
      positionValue: 753,
    });

    const preview = await mapFlexStatementToPreview(parsed, {
      walletId: "wal-ibkr",
      baseCurrency: "USD",
      existingAssets: [],
      existingTransactions: [],
      existingTrades: [],
      categories: CATEGORIES,
    });

    // OpenPositions never becomes a commit candidate
    expect(preview.candidates).toHaveLength(8);
    expect(preview.openPositions).toHaveLength(1);
    expect(preview.summary.totalEvents).toBe(8);
    expect(preview.summary.newTrades).toBe(3);
    expect(preview.summary.cashAndDividends).toBe(5);
    expect(preview.summary.duplicatesSkipped).toBe(0);
    expect(preview.summary.assetsToRegister).toBe(2); // AAPL and VOO

    const buy = preview.candidates.find((c) => c.importHash === "ibkr:trade:T-1001")!;
    expect(buy.kind).toBe("TRADE_BUY");
    expect(buy.quantity).toBe(10);
    expect(buy.pricePerUnitNative).toBe(10_000);
    expect(buy.feeNative).toBe(100);
    expect(buy.costBasisDeltaBase).toBe(100_100);
    expect(buy.realizedPnlBase).toBe(0);

    // Partial SELL uses avgBuyPrice = 100100 / 10 = 10010 cents/share
    // Net proceeds = 4 * 12000 - 100 = 47900 cents
    // Cost of sold = 4 * 10010 = 40040 cents -> realizedPnl = +7860 cents
    const sell = preview.candidates.find((c) => c.importHash === "ibkr:trade:T-1002")!;
    expect(sell.kind).toBe("TRADE_SELL");
    expect(sell.quantity).toBe(4);
    expect(sell.feeNative).toBe(100);
    expect(sell.avgBuyPriceBase).toBe(10_010);
    expect(sell.costBasisDeltaBase).toBe(-40_040);
    expect(sell.realizedPnlBase).toBe(7_860);

    // Balanced 3-line journal entries on SELL
    const sellEntries = buildIbkrLedgerEntries(sell, {
      transactionId: "tx-sell",
      walletId: "wal-ibkr",
      assetId: "ast-aapl",
      baseCurrency: "USD",
      hlcTimestamp: "2026-01-15T00:00:00.000Z-0001-test",
      deviceId: "test",
    });
    expect(sellEntries).toHaveLength(3);
    expect(validateJournalBalance(sellEntries).balanced).toBe(true);
    expect(sellEntries.find((e) => e.assetId === "ast-aapl")?.baseSignedAmount).toBe(-40_040);
    expect(sellEntries.find((e) => e.walletId === "wal-ibkr")?.baseSignedAmount).toBe(47_900);
    expect(sellEntries.find((e) => !e.walletId && !e.assetId)?.baseSignedAmount).toBe(-7_860);

    // DIVIDEND_UNIT (DRIP) anchored on ibExecID when tradeID is empty
    const drip = preview.candidates.find((c) => c.importHash === "ibkr:trade:E-DRIP-1")!;
    expect(drip.kind).toBe("DIVIDEND_UNIT");
    expect(drip.tradeSide).toBe("DIVIDEND_UNIT");
    expect(drip.quantity).toBe(0.5);
    expect(drip.costBasisDeltaBase).toBe(25_000);
    const dripEntries = buildIbkrLedgerEntries(drip, {
      transactionId: "tx-drip",
      walletId: "wal-ibkr",
      assetId: "ast-voo",
      baseCurrency: "USD",
      hlcTimestamp: "2026-01-20T00:00:00.000Z-0001-test",
      deviceId: "test",
    });
    expect(dripEntries).toHaveLength(2);
    expect(dripEntries.some((e) => e.walletId === "wal-ibkr")).toBe(false);
    expect(validateJournalBalance(dripEntries).balanced).toBe(true);

    // Dividends + Withholding Tax + Payment In Lieu + Deposits + Interest
    const div = preview.candidates.find((c) => c.importHash === "ibkr:cash:C-2001")!;
    expect(div.kind).toBe("DIVIDEND_CASH");
    expect(div.inflow).toBe(true);
    expect(div.nativeAmount).toBe(2_500);

    const tax = preview.candidates.find((c) => c.importHash === "ibkr:cash:C-2002")!;
    expect(tax.kind).toBe("WITHHOLDING_TAX");
    expect(tax.inflow).toBe(false);
    expect(tax.nativeAmount).toBe(375);

    const taxEntries = buildIbkrLedgerEntries(tax, {
      transactionId: "tx-tax",
      walletId: "wal-ibkr",
      baseCurrency: "USD",
      hlcTimestamp: "2026-01-22T00:00:00.000Z-0001-test",
      deviceId: "test",
    });
    expect(taxEntries).toHaveLength(2);
    expect(validateJournalBalance(taxEntries).balanced).toBe(true);
    expect(taxEntries.find((e) => e.walletId === "wal-ibkr")?.baseSignedAmount).toBe(-375);

    const pil = preview.candidates.find((c) => c.importHash === "ibkr:cash:C-2005")!;
    expect(pil.kind).toBe("DIVIDEND_CASH");
    expect(pil.inflow).toBe(true);
    expect(pil.nativeAmount).toBe(1_000);
  });

  it("converts multi-currency FX into integer base minor units and keeps every posting balanced", async () => {
    const parsed = parseFlexStatementXml(MULTI_CCY_XML);
    const preview = await mapFlexStatementToPreview(parsed, {
      walletId: "wal-ibkr",
      baseCurrency: "IDR",
      fxRatesToBase: { USD: 16_000, EUR: 17_600, IDR: 1 },
      existingAssets: [],
      existingTransactions: [],
      existingTrades: [],
      categories: CATEGORIES,
    });

    const eurBuy = preview.candidates.find((c) => c.importHash === "ibkr:trade:T-EUR-1")!;
    // 2 * 700 EUR + 2 EUR fee = 1402 EUR = 140_200 EUR cents; @ 17_600 IDR/EUR => 24_675_200 IDR
    expect(eurBuy.currency).toBe("EUR");
    expect(eurBuy.nativeAmount).toBe(140_200);
    expect(eurBuy.baseAmount).toBe(24_675_200);
    expect(eurBuy.costBasisDeltaBase).toBe(24_675_200);

    const buyEntries = buildIbkrLedgerEntries(eurBuy, {
      transactionId: "tx-eur",
      walletId: "wal-ibkr",
      assetId: "ast-asml",
      baseCurrency: "IDR",
      hlcTimestamp: "2026-01-10T00:00:00.000Z-0001-test",
      deviceId: "test",
    });
    expect(validateJournalBalance(buyEntries).balanced).toBe(true);
    expect(buyEntries.find((e) => e.walletId === "wal-ibkr")?.baseSignedAmount).toBe(-24_675_200);

    const usdDiv = preview.candidates.find((c) => c.importHash === "ibkr:cash:C-USD-1")!;
    // $12.50 = 1250 cents; @ 16_000 IDR/USD => 200_000 IDR
    expect(usdDiv.nativeAmount).toBe(1_250);
    expect(usdDiv.baseAmount).toBe(200_000);
  });

  it("dedupes against live non-deleted ledger rows, ignores tombstoned rows, and uses occurrence fallback when ID missing", async () => {
    const parsed = parseFlexStatementXml(NO_ID_FALLBACK_XML);
    const preview1 = await mapFlexStatementToPreview(parsed, {
      walletId: "wal-ibkr",
      baseCurrency: "USD",
      existingAssets: [],
      existingTransactions: [],
      existingTrades: [],
      categories: CATEGORIES,
    });
    expect(preview1.candidates).toHaveLength(2);
    expect(preview1.candidates[0].importHash).toMatch(/^ibkr:trade:fallback:/);
    expect(preview1.candidates[0].importHash).not.toBe(preview1.candidates[1].importHash);

    const hash0 = preview1.candidates[0].importHash;
    const hash1 = preview1.candidates[1].importHash;

    // Live transaction flags DUPLICATE_IN_LEDGER; tombstoned transaction (deletedAt !== null) stays NEW
    const liveHashes = liveIbkrImportHashes([
      { id: "tx-1", importHash: hash0, deletedAt: null },
      { id: "tx-2", importHash: hash1, deletedAt: "2026-01-11T00:00:00.000Z-0001-d" },
    ]);
    expect(liveHashes.has(hash0)).toBe(true);
    expect(liveHashes.has(hash1)).toBe(false);

    const preview2 = await mapFlexStatementToPreview(parsed, {
      walletId: "wal-ibkr",
      baseCurrency: "USD",
      existingAssets: [
        {
          id: "ast-spy", symbol: "SPY", name: "SPY", assetClass: "US_STOCK", currencyCode: "USD",
          hlcTimestamp: "t", deviceId: "d", deletedAt: null,
        } satisfies Asset,
      ],
      existingTransactions: [
        { id: "tx-1", importHash: hash0, deletedAt: null },
        { id: "tx-2", importHash: hash1, deletedAt: "2026-01-11T00:00:00.000Z-0001-d" },
      ],
      existingTrades: [],
      categories: CATEGORIES,
    });

    expect(preview2.candidates[0].status).toBe("DUPLICATE_IN_LEDGER");
    expect(preview2.candidates[0].accepted).toBe(false);
    expect(preview2.candidates[1].status).toBe("NEW");
    expect(preview2.candidates[1].accepted).toBe(true);
    expect(preview2.summary.duplicatesSkipped).toBe(1);
    expect(preview2.summary.assetsToRegister).toBe(0);
  });

  it("returns structured MALFORMED_XML diagnostic for broken XML", () => {
    expect(() => parseFlexStatementXml("<FlexQueryResponse><Unclosed>")).toThrowError(IbkrFlexError);
    try {
      parseFlexStatementXml("<FlexQueryResponse><Unclosed>");
    } catch (err) {
      expect(err).toBeInstanceOf(IbkrFlexError);
      expect((err as IbkrFlexError).code).toBe("MALFORMED_XML");
    }
  });
});

describe("IbkrFlexConnector", () => {
  const SECRET_TOKEN = "998877665544332211_SECRET_FLEX_TOKEN";
  const QUERY_ID = "123456";

  it("completes two-step SendRequest + GetStatement with 1019 retry using injected delay", async () => {
    const calls: string[] = [];
    const delays: number[] = [];
    let getAttempt = 0;

    const transport: HttpTransport = async (url) => {
      calls.push(url);
      if (url.includes("/SendRequest?")) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            `<FlexStatementResponse timestamp="20260131"><Status>Success</Status><ReferenceCode>REF-42</ReferenceCode><Url>https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement</Url></FlexStatementResponse>`,
        };
      }
      getAttempt += 1;
      if (getAttempt === 1) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            `<FlexStatementResponse timestamp="20260131"><Status>Warn</Status><ErrorCode>1019</ErrorCode><ErrorMessage>Statement generation in progress. Please try again shortly.</ErrorMessage></FlexStatementResponse>`,
        };
      }
      return { ok: true, status: 200, text: async () => SAMPLE_FLEX_XML };
    };

    const connector = new IbkrFlexConnector({
      transport,
      initialDelayMs: 500,
      delay: async (ms) => {
        delays.push(ms);
      },
      now: () => Date.UTC(2026, 0, 31, 18, 0, 0),
    });

    const result = await connector.fetchStatement({ token: SECRET_TOKEN, queryId: QUERY_ID });
    expect(calls).toHaveLength(3);
    expect(calls[0]).toContain("https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest");
    expect(calls[0]).toContain(`q=${QUERY_ID}`);
    expect(calls[0]).toContain("v=3");
    expect(delays).toEqual([500]);
    expect(result.referenceCode).toBe("REF-42");
    expect(result.parsed.trades).toHaveLength(3);
    expect(JSON.stringify(result)).not.toContain(SECRET_TOKEN);
  });

  it("falls back to gdcdyn host when ndcdyn fails transiently", async () => {
    const calls: string[] = [];
    const transport: HttpTransport = async (url) => {
      calls.push(url);
      if (url.startsWith("https://ndcdyn.interactivebrokers.com")) {
        throw new Error(`connect ECONNREFUSED ${url}`);
      }
      if (url.includes("/SendRequest?")) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            `<FlexStatementResponse><Status>Success</Status><ReferenceCode>REF-99</ReferenceCode><Url>https://gdcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement</Url></FlexStatementResponse>`,
        };
      }
      return { ok: true, status: 200, text: async () => SAMPLE_FLEX_XML };
    };

    const connector = new IbkrFlexConnector({ transport, delay: async () => {} });
    const result = await connector.fetchStatement({ token: SECRET_TOKEN, queryId: QUERY_ID });
    expect(calls[0]).toContain("ndcdyn.interactivebrokers.com");
    expect(calls[1]).toContain("gdcdyn.interactivebrokers.com");
    expect(result.parsed.trades).toHaveLength(3);
  });

  it("maps invalid token (1012) and never leaks Flex Token in any error", async () => {
    const transport: HttpTransport = async () => ({
      ok: true,
      status: 200,
      text: async () =>
        `<FlexStatementResponse><Status>Fail</Status><ErrorCode>1012</ErrorCode><ErrorMessage>Token ${SECRET_TOKEN} has expired.</ErrorMessage></FlexStatementResponse>`,
    });

    const connector = new IbkrFlexConnector({ transport, delay: async () => {} });
    await expect(connector.fetchStatement({ token: SECRET_TOKEN, queryId: QUERY_ID })).rejects.toMatchObject({
      code: "INVALID_TOKEN",
    });

    try {
      await connector.fetchStatement({ token: SECRET_TOKEN, queryId: QUERY_ID });
    } catch (err) {
      expect((err as Error).message).not.toContain(SECRET_TOKEN);
    }
  });

  it("redacts token even when transport throws raw URL error and maps OFFLINE_OR_CORS", async () => {
    const transport: HttpTransport = async (url) => {
      throw new Error(`NetworkError fetching ${url}`);
    };
    const connector = new IbkrFlexConnector({
      transport,
      fallbackBaseUrl: "",
      delay: async () => {},
    });

    try {
      await connector.fetchStatement({ token: SECRET_TOKEN, queryId: QUERY_ID });
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(IbkrFlexError);
      expect((err as IbkrFlexError).code).toBe("OFFLINE_OR_CORS");
      expect((err as Error).message).not.toContain(SECRET_TOKEN);
      expect((err as Error).message).toContain("[REDACTED]");
    }
    expect(redactFlexSecret(`https://ndcdyn.interactivebrokers.com?t=${SECRET_TOKEN}&q=1`, SECRET_TOKEN)).not.toContain(SECRET_TOKEN);
  });

  it("throws GENERATION_TIMEOUT when 1019 persists past maxRetries and RATE_LIMITED on 429", async () => {
    const transport1019: HttpTransport = async (url) => {
      if (url.includes("/SendRequest?")) {
        return {
          ok: true,
          status: 200,
          text: async () => `<FlexStatementResponse><Status>Success</Status><ReferenceCode>REF-1</ReferenceCode></FlexStatementResponse>`,
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => `<FlexStatementResponse><Status>Warn</Status><ErrorCode>1019</ErrorCode><ErrorMessage>In progress</ErrorMessage></FlexStatementResponse>`,
      };
    };
    const connector1019 = new IbkrFlexConnector({ transport: transport1019, maxRetries: 2, delay: async () => {} });
    await expect(connector1019.fetchStatement({ token: SECRET_TOKEN, queryId: QUERY_ID })).rejects.toMatchObject({
      code: "GENERATION_TIMEOUT",
    });

    const transport429: HttpTransport = async () => ({
      ok: false,
      status: 429,
      text: async () => "Too Many Requests",
    });
    const connector429 = new IbkrFlexConnector({ transport: transport429, fallbackBaseUrl: "", maxRetries: 1, delay: async () => {} });
    await expect(connector429.fetchStatement({ token: SECRET_TOKEN, queryId: QUERY_ID })).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
  });
});
