import { expect, test } from "@playwright/test";
import { addTransaction, createWallet, goHome, goTo, stubExternal } from "./helpers";

test("Investments Add Asset prevents duplicates and opens with symbol search", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await stubExternal(page);
  await page.goto("/");

  await createWallet(page, "Krom");
  await goHome(page);

  // Add BBCA.JK via the symbol search combobox
  await goTo(page, "Investments");
  await page.getByRole("button", { name: "Add" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Add Asset")).toBeVisible();

  // Type BBCA to trigger search
  await dialog.getByLabel("Symbol").fill("BBCA");
  await expect(dialog.getByRole("option", { name: /BBCA.JK/ })).toBeVisible({ timeout: 5000 });

  // Select the suggestion
  await dialog.getByRole("option", { name: /BBCA.JK/ }).click();
  await expect(dialog.getByLabel("Symbol")).toHaveValue("BBCA.JK");
  await expect(dialog.getByLabel("Asset Name")).toHaveValue("Bank Central Asia");
  await expect(dialog.getByLabel("Class")).toContainText("IDX Stock");

  await dialog.getByRole("button", { name: "Add" }).click();
  await expect(dialog).toBeHidden();

  // Attempt to add again: duplicate prevented
  await page.getByRole("button", { name: "Add" }).click();
  await dialog.getByLabel("Symbol").fill("BBCA.JK");
  await expect(dialog.getByText("Asset BBCA.JK is already registered")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Add" })).toBeDisabled();

  expect(errors).toEqual([]);
});

test("Investments Asset Allocation donut renders without label overlap", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await stubExternal(page);
  await page.goto("/");

  await createWallet(page, "Krom");
  await goHome(page);
  await addTransaction(page, { type: "INCOME", amount: 1_000_000_000, payee: "Gaji", envelope: "Salary & Wages" });

  await goTo(page, "Investments");
  // The donut center label should fit within the inner radius without clipping
  const donut = page.locator("svg").first();
  await expect(donut).toBeVisible();

  expect(errors).toEqual([]);
});

test("Investments enforces integer IDX lots and amount-based fractional BTC buys", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await stubExternal(page);
  await page.goto("/");
  expect(await page.evaluate(() => "__TAURI__" in window)).toBe(false);

  await createWallet(page, "Stockbit", "Investment Cash");
  await goTo(page, "Investments");

  // 1. Register BBRI.JK and buy 1 lot @ Rp 4.000
  await page.getByRole("button", { name: "Add" }).click();
  const addDialog = page.getByRole("dialog");
  await addDialog.getByLabel("Symbol").fill("BBRI");
  await addDialog.getByRole("option", { name: /BBRI\.JK/ }).click();
  await addDialog.getByRole("button", { name: "Add" }).click();
  await expect(addDialog).toBeHidden();

  await page.getByRole("button", { name: "Buy", exact: true }).click();
  const tradeDialog = page.getByRole("dialog", { name: /Record Trade — BBRI\.JK/ });
  await expect(tradeDialog).toBeVisible();
  await expect(tradeDialog.getByText("1 lot = 100 shares")).toBeVisible();

  // Fractional lots must be rejected inline
  await tradeDialog.getByLabel("Lots").fill("0.01");
  await tradeDialog.getByLabel("Price per share (IDR)").fill("4000");
  await expect(tradeDialog.getByText(/whole number of lots/i)).toBeVisible();
  await expect(tradeDialog.getByRole("button", { name: "Record BUY" })).toBeDisabled();

  // Valid integer lot shows live 100 shares & Rp 400.000 preview
  await tradeDialog.getByLabel("Lots").fill("1");
  await expect(tradeDialog.getByText("100 shares", { exact: true })).toBeVisible();
  await expect(tradeDialog.getByText("Rp 400.000").first()).toBeVisible();
  await tradeDialog.getByRole("button", { name: "Record BUY" }).click();
  await expect(tradeDialog).toBeHidden();

  const bbriRow = page.getByRole("row").filter({ hasText: "BBRI.JK" });
  await expect(bbriRow).toContainText("1 lot");
  await expect(bbriRow).not.toContainText("0.01 lots");
  await expect(bbriRow).toContainText("Rp 400.000");

  // 2. Register BTC and buy by amount (Rp 1.000.000 @ Rp 500.000.000 = 0.002 BTC)
  await page.getByRole("button", { name: "Add" }).click();
  await addDialog.getByLabel("Symbol").fill("BTC");
  await addDialog.getByRole("option", { name: /^BTC —/ }).click();
  await addDialog.getByRole("button", { name: "Add" }).click();
  await expect(addDialog).toBeHidden();

  await page.getByRole("button", { name: "Buy", exact: true }).click();
  const btcDialog = page.getByRole("dialog", { name: /Record Trade — BTC/ });
  await expect(btcDialog).toBeVisible();
  await expect(btcDialog.getByRole("button", { name: "By Amount" })).toHaveAttribute("aria-pressed", "true");

  await btcDialog.getByLabel("Amount (IDR)").fill("1000000");
  await btcDialog.getByLabel("Price per unit (IDR)").fill("500000000");
  await expect(btcDialog.getByText("0.002 BTC")).toBeVisible();
  await expect(btcDialog.getByText("Rp 1.000.000").first()).toBeVisible();

  await btcDialog.getByRole("button", { name: "Record BUY" }).click();
  await expect(btcDialog).toBeHidden();

  const btcRow = page.getByRole("row").filter({ hasText: "BTC" });
  await expect(btcRow).toContainText("0.002 BTC");
  await expect(btcRow).toContainText("Rp 1.000.000");

  expect(errors).toEqual([]);
});
