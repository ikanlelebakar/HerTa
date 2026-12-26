import { expect, test } from "@playwright/test";
import { addTransaction, createWallet, goHome, goTo, isMobile, stubExternal } from "./helpers";

test("New Transaction figures agree across Transactions, Dashboard, Budget and Accounts", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await stubExternal(page);
  await page.goto("/");
  expect(await page.evaluate(() => "__TAURI__" in window)).toBe(false);

  await createWallet(page, "Krom");
  await goHome(page);
  await addTransaction(page, { type: "INCOME", amount: 2_000_000, payee: "Upah Bunda", envelope: "Salary & Wages", date: "2026-12-01" });
  await addTransaction(page, { type: "EXPENSE", amount: 10_000, payee: "Mie ayam", envelope: "Groceries & Household", date: "2026-12-02" });

  await goTo(page, "Transactions");
  await expect(page.getByText("Upah Bunda").first()).toBeVisible();
  await expect(page.getByText(isMobile() ? "Rp 2M" : "Rp 2.000.000").first()).toBeVisible();
  await expect(page.getByText("Mie ayam").first()).toBeVisible();
  await expect(page.getByText("Rp 10.000").first()).toBeVisible();

  await goTo(page, "Dashboard");
  await expect(page.getByText("Rp 1,99M").first()).toBeVisible();
  await expect(page.getByText("Rp 2M").first()).toBeVisible();

  await goTo(page, "Budget");
  const rta = page.getByText("Ready to Assign").locator("..");
  await expect(rta).toContainText("Rp 2M");
  const envelopeRow = isMobile()
    ? page.getByText("Groceries & Household").first().locator("..")
    : page.getByRole("row").filter({ hasText: "Groceries & Household" }).first();
  await expect(envelopeRow).toContainText("-Rp 10.000");

  const rtaAmount = async () => ((await rta.textContent()) ?? "").match(/Rp [\d.,]+/)?.[0] ?? "";
  const beforeAssign = await rtaAmount();
  if (isMobile()) {
    await page.getByRole("button", { name: "Assign to Groceries & Household" }).click();
  } else {
    await page.getByRole("button", { name: "Move Money" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("combobox", { name: "From" }).click();
    await page.getByRole("option", { name: /Ready to Assign/i }).click();
    await dialog.getByRole("combobox", { name: "To" }).click();
    await page.getByRole("option", { name: /Groceries & Household/ }).click();
    await dialog.getByLabel("Amount").fill("10000");
    await dialog.getByRole("button", { name: "Move", exact: true }).click();
    await expect(dialog).toBeHidden();
  }
  await expect.poll(rtaAmount).not.toBe(beforeAssign);

  await goTo(page, "Accounts");
  await expect(page.getByText("Rp 1.990.000").first()).toBeVisible();
  if (!isMobile()) await expect(page.getByText("Cleared Balance").locator("..")).toContainText("Rp 1.990.000");

  expect(errors).toEqual([]);
});

test("credit card spend reserves the system bill envelope without changing Ready to Assign", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await stubExternal(page);
  await page.goto("/");

  await createWallet(page, "Krom");
  await createWallet(page, "Krom CC", "Credit Cards", "10000000");
  await goHome(page);

  // Fund the envelope first so reservation is not capped at zero.
  await addTransaction(page, { type: "INCOME", amount: 1_000_000, payee: "Gaji", envelope: "Salary & Wages", account: "Krom", date: "2026-12-01" });
  await goTo(page, "Budget");
  if (!isMobile()) {
    await page.getByRole("button", { name: "Move Money" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("combobox", { name: "From" }).click();
    await page.getByRole("option", { name: /Ready to Assign/i }).click();
    await dialog.getByRole("combobox", { name: "To" }).click();
    await page.getByRole("option", { name: /Dining Out & Coffee/ }).click();
    await dialog.getByLabel("Amount").fill("100000");
    await dialog.getByRole("button", { name: "Move", exact: true }).click();
    await expect(dialog).toBeHidden();
  } else {
    await page.getByRole("button", { name: "Auto-Assign Funds" }).click();
  }
  const rtaCard = page.getByText("Ready to Assign").locator("..");
  const rtaAmount = async () => ((await rtaCard.textContent()) ?? "").match(/Rp [\d.,]+/)?.[0] ?? "";
  const rtaBefore = await rtaAmount();

  await goHome(page);
  await addTransaction(page, {
    type: "EXPENSE", amount: 25_000, payee: "Kopi Kenangan CC",
    envelope: "Dining Out & Coffee", account: "Krom CC", date: "2026-12-05",
  });

  await goTo(page, "Budget");
  await expect.poll(rtaAmount).toBe(rtaBefore);
  if (!isMobile()) await expect(page.getByText("Krom CC Bill").first()).toBeVisible();
  await expect(page.getByText("Dining Out & Coffee").first()).toBeVisible();

  await goTo(page, "Accounts");
  await expect(page.getByText("Krom CC").first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("cross-pool ZBB to non-ZBB transfer shows envelope selector and updates both account balances", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await stubExternal(page);
  await page.goto("/");
  expect(await page.evaluate(() => "__TAURI__" in window)).toBe(false);

  await createWallet(page, "BRI", "Cash & Bank");
  await createWallet(page, "Stockbit", "Investment Cash");
  await goHome(page);

  await addTransaction(page, {
    type: "INCOME",
    amount: 2_000_000,
    payee: "Gaji",
    envelope: "Salary & Wages",
    account: "BRI",
    date: "2026-12-01",
  });

  await page.getByRole("button", { name: "New Transaction" }).click();
  if (isMobile()) {
    await page.getByRole("button", { name: "transfer", exact: true }).click();
    for (const digit of "400000") await page.getByRole("button", { name: digit, exact: true }).click();

    const accountSelect = page.getByLabel("Account", { exact: true });
    const briVal = await accountSelect.locator("option").evaluateAll(
      (opts) => opts.find((o) => (o.textContent ?? "").includes("BRI"))?.getAttribute("value") ?? "",
    );
    await accountSelect.selectOption(briVal);

    const toAccountSelect = page.getByLabel("To Account", { exact: true });
    const stockbitVal = await toAccountSelect.locator("option").evaluateAll(
      (opts) => opts.find((o) => (o.textContent ?? "").includes("Stockbit"))?.getAttribute("value") ?? "",
    );
    await toAccountSelect.selectOption(stockbitVal);

    const envelopeSelect = page.getByLabel("Envelope", { exact: true });
    await expect(envelopeSelect).toBeVisible();
    await expect(page.getByText(/Cross-pool transfer/i)).toBeVisible();
    const investVal = await envelopeSelect.locator("option").evaluateAll(
      (opts) => opts.find((o) => (o.textContent ?? "").includes("Investments"))?.getAttribute("value") ?? "",
    );
    await envelopeSelect.selectOption(investVal);
    await page.getByPlaceholder("Note").fill("Top up Stockbit");
  } else {
    await page.getByRole("button", { name: "Transfer", exact: true }).click();
    await page.getByRole("textbox", { name: "Amount", exact: true }).fill("400000");

    await page.getByRole("combobox", { name: "Account", exact: true }).click();
    await page.getByRole("option", { name: /BRI/ }).click();

    await page.getByRole("combobox", { name: "To Account", exact: true }).click();
    await page.getByRole("option", { name: /Stockbit/ }).click();

    const envelopeBox = page.getByRole("combobox", { name: "Envelope", exact: true });
    await expect(envelopeBox).toBeVisible();
    await expect(page.getByText(/Cross-pool transfer/i)).toBeVisible();
    await envelopeBox.click();
    await page.getByRole("option", { name: /Investments/ }).click();
    await page.getByLabel("Merchant / Note").fill("Top up Stockbit");
  }

  await page.getByRole("button", { name: "Save Transaction" }).click();
  await expect(page.getByRole("button", { name: "New Transaction" })).toBeVisible();

  await goTo(page, "Accounts");
  const briRow = isMobile()
    ? page.getByText("BRI", { exact: true }).locator("..")
    : page.getByRole("button", { name: /BRI/ }).first();
  const stockbitRow = isMobile()
    ? page.getByText("Stockbit", { exact: true }).locator("..")
    : page.getByRole("button", { name: /Stockbit/ }).first();
  await expect(briRow).toContainText("Rp 1.600.000");
  await expect(stockbitRow).toContainText("Rp 400.000");

  expect(errors).toEqual([]);
});
