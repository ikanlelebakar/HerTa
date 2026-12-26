import { expect, test, type Page } from "@playwright/test";
import { createWallet, goTo, isMobile, stubExternal } from "./helpers";

const SAMPLE_FLEX_XML = `<?xml version="1.0" encoding="UTF-8"?>
<FlexQueryResponse queryName="HerTaE2E" type="AF">
  <FlexStatements count="1">
    <FlexStatement accountId="U991000" fromDate="20260101" toDate="20260131" currency="USD">
      <Trades>
        <Trade currency="USD" fxRateToBase="1" assetCategory="STK" symbol="AAPL" description="APPLE INC" tradeID="E2E-TRD-1" tradeDate="20260105" dateTime="20260105;100000" buySell="BUY" quantity="10" tradePrice="100.00" ibCommission="-1.00" />
        <Trade currency="USD" fxRateToBase="1" assetCategory="STK" symbol="AAPL" description="APPLE INC" tradeID="E2E-TRD-2" tradeDate="20260112" dateTime="20260112;150000" buySell="SELL" quantity="-4" tradePrice="120.00" ibCommission="-1.00" />
        <Trade currency="USD" fxRateToBase="1" assetCategory="STK" symbol="VOO" description="VANGUARD S&amp;P 500" ibExecID="E2E-DRIP-3" tradeDate="20260120" dateTime="20260120;160000" buySell="BUY" quantity="0.5" tradePrice="500.00" ibCommission="0" notes="RI" />
      </Trades>
      <CashTransactions>
        <CashTransaction currency="USD" fxRateToBase="1" symbol="AAPL" description="AAPL Cash Dividend" dateTime="20260122;090000" amount="25.00" type="Dividends" transactionID="E2E-CASH-1" />
        <CashTransaction currency="USD" fxRateToBase="1" symbol="AAPL" description="US Withholding Tax" dateTime="20260122;090001" amount="-3.75" type="Withholding Tax" transactionID="E2E-CASH-2" />
      </CashTransactions>
      <OpenPositions>
        <OpenPosition currency="USD" fxRateToBase="1" assetCategory="STK" symbol="TSLA" description="TESLA INC" position="2" markPrice="250.00" positionValue="500.00" costBasisPrice="200.00" costBasisMoney="400.00" fifoPnlUnrealized="100.00" reportDate="20260131" />
      </OpenPositions>
    </FlexStatement>
  </FlexStatements>
</FlexQueryResponse>`;

async function openPluginsSettings(page: Page) {
  if (isMobile()) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: /Plugins & Importers/i }).click();
  } else {
    await page.getByRole("navigation").getByRole("link", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Plugins & Importers", exact: true }).click();
  }
}

test("IBKR Flex configures credentials, uploads XML, commits trades/dividends, skips duplicates, and updates holdings/accounts", async ({ page }) => {
  const pageErrors: Error[] = [];
  page.on("pageerror", (error) => pageErrors.push(error));

  await stubExternal(page);
  await page.route(/https:\/\/(ndcdyn|gdcdyn)\.interactivebrokers\.com\//, (route) => route.abort());
  await page.route(/https:\/\/www\.ibkr\.com\//, (route) => route.abort());

  await page.goto("/");
  await expect(page).toHaveTitle(/HerTa/);
  expect(await page.evaluate(() => "__TAURI__" in window)).toBe(false);

  // Create target broker wallet first
  await createWallet(page, "IBKR USD", "Investment Cash");

  // Configure IBKR Flex credentials in Settings > Plugins & Importers
  await openPluginsSettings(page);
  const ibkrCard = page.getByRole("region", { name: "IBKR Flex Web Service" });
  await expect(ibkrCard).toBeVisible();
  await ibkrCard.getByLabel("Flex Token", { exact: true }).fill("E2E_FLEX_TOKEN_SECRET");
  await ibkrCard.getByLabel("Query ID", { exact: true }).fill("789012");
  await ibkrCard.getByRole("combobox", { name: "Default Broker Wallet" }).click();
  await page.getByRole("option", { name: /IBKR USD/ }).click();
  await ibkrCard.getByRole("button", { name: "Save", exact: true }).click();
  await expect(ibkrCard.getByText("Synced", { exact: true })).toBeVisible();

  // Navigate client-side to Smart Import (mode=ibkr)
  await ibkrCard.getByRole("link", { name: "Open in Smart Import" }).click();
  await expect(page).toHaveURL(/\/smart-import\?mode=ibkr/);
  await expect(page.getByText(/Direct IBKR Flex API fetch runs in the HerTa desktop app/i)).toBeVisible();

  // Upload Flex XML and preview trades + dividends
  const xmlInput = page.getByLabel("Drop an IBKR Flex XML file here or click to browse");
  await xmlInput.setInputFiles({
    name: "ibkr-flex.xml",
    mimeType: "application/xml",
    buffer: Buffer.from(SAMPLE_FLEX_XML),
  });

  await expect(page.getByText("HerTaE2E")).toBeVisible();
  await expect(page.getByText("AAPL Cash Dividend")).toBeVisible();
  await expect(page.getByText("Open Positions (Read-Only Reconciliation)")).toBeVisible();
  await expect(page.getByRole("button", { name: "Import 5 IBKR events" })).toBeEnabled();

  // Commit all 5 accepted events
  await page.getByRole("button", { name: "Import 5 IBKR events" }).click();
  await expect(page.getByText(/Committed 5 events \(3 trades, 2 new assets, 0 duplicates skipped\)/i)).toBeVisible();

  // Re-upload the identical Flex XML -> every event flagged as duplicate in ledger
  await xmlInput.setInputFiles({
    name: "ibkr-flex.xml",
    mimeType: "application/xml",
    buffer: Buffer.from(SAMPLE_FLEX_XML),
  });
  await expect(page.getByText("Duplicate in ledger").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Import 0 IBKR events" })).toBeDisabled();

  // Verify holdings on Investments (AAPL = 6 sh, VOO = 0.5 sh; OpenPosition TSLA never imported)
  await goTo(page, "Investments");
  const aaplRow = page.getByRole("row").filter({ hasText: "AAPL" }).first();
  await expect(aaplRow).toContainText("6 sh");
  const vooRow = page.getByRole("row").filter({ hasText: "VOO" }).first();
  await expect(vooRow).toContainText("0.5 sh");
  await expect(page.getByRole("row").filter({ hasText: "TSLA" })).toHaveCount(0);

  // Verify transactions recorded
  await goTo(page, "Transactions");
  await expect(page.getByText("IBKR AAPL").first()).toBeVisible();

  // Verify broker wallet balance updated in Accounts
  await goTo(page, "Accounts");
  await expect(page.getByText("IBKR USD").first()).toBeVisible();
  await expect(page.getByText(/-Rp/).first()).toBeVisible();

  expect(pageErrors).toEqual([]);
});
