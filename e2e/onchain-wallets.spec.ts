import { expect, test, type Page } from "@playwright/test";
import { createWallet, goTo, isMobile, stubExternal } from "./helpers";

const VALID_EVM = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const VALID_SOL = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const PRIVATE_KEY_64 = "4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318";
const MNEMONIC_12 = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

const ETH_USDC_ADDRESS = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const SOL_JITO_MINT = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";

async function stubOnChainRpcs(page: Page) {
  await page.route(/https:\/\/(ethereum-rpc\.publicnode\.com|cloudflare-eth\.com)/, async (route) => {
    const body = route.request().postDataJSON() as { id?: number; method?: string; params?: unknown[] };
    const id = body?.id ?? 1;
    if (body?.method === "eth_getBalance") {
      // 1.5 ETH
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ jsonrpc: "2.0", id, result: "0x14d1120d7b160000" }),
      });
      return;
    }
    if (body?.method === "eth_call") {
      const target = (body.params?.[0] as { to?: string } | undefined)?.to?.toLowerCase();
      // 1250.5 USDC (6 decimals) = 1250500000 = 0x4a891da0
      const result = target === ETH_USDC_ADDRESS
        ? "0x000000000000000000000000000000000000000000000000000000004a891da0"
        : "0x0";
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ jsonrpc: "2.0", id, result }),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id, result: "0x0" }) });
  });

  await page.route(/https:\/\/(api\.mainnet-beta\.solana\.com|solana-rpc\.publicnode\.com)/, async (route) => {
    const body = route.request().postDataJSON() as { id?: number; method?: string };
    const id = body?.id ?? 1;
    if (body?.method === "getBalance") {
      // 3.25 SOL
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ jsonrpc: "2.0", id, result: { value: 3_250_000_000 } }),
      });
      return;
    }
    if (body?.method === "getTokenAccountsByOwner") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          result: {
            value: [
              {
                account: {
                  data: {
                    parsed: {
                      info: {
                        mint: SOL_JITO_MINT,
                        tokenAmount: { amount: "2000000000", decimals: 9 },
                      },
                    },
                  },
                },
              },
            ],
          },
        }),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id, result: { value: [] } }) });
  });
}

async function openPluginsSettings(page: Page) {
  if (isMobile()) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: /Plugins & Importers/i }).click();
  } else {
    await page.getByRole("navigation").getByRole("link", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Plugins & Importers", exact: true }).click();
  }
}

test("On-Chain Watch Wallets reject secrets, sync EVM and Solana balances, and perform explicit user-confirmed reconciliation", async ({ page }) => {
  const pageErrors: Error[] = [];
  page.on("pageerror", (error) => pageErrors.push(error));

  await stubExternal(page);
  await stubOnChainRpcs(page);

  await page.goto("/");
  await expect(page).toHaveTitle(/HerTa/);
  expect(await page.evaluate(() => "__TAURI__" in window)).toBe(false);

  // Create a linked crypto/investment wallet
  await createWallet(page, "Crypto Vault", "Investment Cash");

  // Open Settings > Plugins & Importers
  await openPluginsSettings(page);
  await expect(page.getByText("On-Chain Watch Wallets")).toBeVisible();

  const addressInput = page.getByLabel("Public Address");
  const addWatchBtn = page.getByRole("button", { name: "Add Watch Wallet" });

  // Reject 64-hex private key immediately
  await addressInput.fill(PRIVATE_KEY_64);
  await expect(page.getByRole("alert")).toContainText(/Never enter a private key/i);
  await expect(addWatchBtn).toBeDisabled();

  // Reject 12-word mnemonic phrase immediately
  await addressInput.fill(MNEMONIC_12);
  await expect(page.getByRole("alert")).toContainText(/Never enter a seed phrase or mnemonic/i);
  await expect(addWatchBtn).toBeDisabled();

  // Add valid Ethereum watch address
  await page.getByLabel("Wallet Label").fill("Main ETH Vault");
  await addressInput.fill(VALID_EVM);
  await page.getByRole("combobox", { name: "Linked Portfolio Wallet" }).click();
  await page.getByRole("option", { name: /Crypto Vault/ }).click();
  await expect(addWatchBtn).toBeEnabled();
  await addWatchBtn.click();
  await expect(page.getByText("Main ETH Vault")).toBeVisible();

  // Add valid Solana watch address
  await page.getByLabel("Wallet Label").fill("Main SOL Vault");
  await page.getByRole("combobox", { name: "Blockchain" }).click();
  await page.getByRole("option", { name: /Solana \(SOL\)/ }).click();
  await addressInput.fill(VALID_SOL);
  await page.getByRole("combobox", { name: "Linked Portfolio Wallet" }).click();
  await page.getByRole("option", { name: /Crypto Vault/ }).click();
  await expect(addWatchBtn).toBeEnabled();
  await addWatchBtn.click();
  await expect(page.getByText("Main SOL Vault")).toBeVisible();

  // Sync stubbed balances from Settings
  await page.getByRole("button", { name: "Sync Balances" }).click();
  await expect(page.getByText(/1\.5 ETH/).first()).toBeVisible();
  await expect(page.getByText(/3\.25 SOL/).first()).toBeVisible();

  // Open Investments via client-side link
  await page.getByRole("link", { name: "Open in Investments" }).click();
  await expect(page).toHaveURL(/\/investments/);

  // Verify normalized balances and untracked reconciliation rows (no passive ledger mutation!)
  await expect(page.getByText("1.5 ETH").first()).toBeVisible();
  await expect(page.getByText("1250.5 USDC").first()).toBeVisible();
  await expect(page.getByText("3.25 SOL").first()).toBeVisible();
  await expect(page.getByText("2 JitoSOL").first()).toBeVisible();

  const ethReconcileRow = page.getByRole("row").filter({ hasText: "ETH" }).filter({ hasText: "Untracked" }).first();
  await expect(ethReconcileRow).toBeVisible();

  // Perform explicit user-confirmed Reconcile on ETH via DIVIDEND_UNIT @ Rp 50,000,000
  await page.getByRole("button", { name: "Reconcile ETH" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("combobox", { name: "Adjustment Type" }).click();
  await page.getByRole("option", { name: /DIVIDEND_UNIT/ }).click();
  await dialog.getByLabel("Unit Price Basis (IDR)").fill("50000000");
  await dialog.getByRole("button", { name: "Confirm Reconcile" }).click();
  await expect(dialog).toBeHidden();

  // Reconciliation status transitions to Matched and Reconcile button disables
  await expect(page.getByRole("button", { name: "Reconcile ETH" })).toBeDisabled();

  // Holdings table on Investments now shows 1.5 ETH valued at Rp 75.000.000
  const ethHoldingRow = page.getByRole("row").filter({ hasText: "ETH —" }).first();
  await expect(ethHoldingRow).toContainText("1.5 ETH");
  await expect(ethHoldingRow).toContainText("Rp 75.000.000");

  // Dashboard Net Worth reflects Rp 75M
  await goTo(page, "Dashboard");
  await expect(page.getByText("Rp 75M").first()).toBeVisible();

  expect(pageErrors).toEqual([]);
});
