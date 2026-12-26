import { expect, test } from "@playwright/test";
import { addTransaction, createWallet, goHome, goTo, isMobile, stubExternal } from "./helpers";

test("Budget Move Money excludes income targets and Auto-Assign syncs with Move Money", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await stubExternal(page);
  await page.goto("/");

  await createWallet(page, "Krom");
  await goHome(page);
  await addTransaction(page, { type: "INCOME", amount: 100_000, payee: "Upah", envelope: "Salary & Wages" });
  await addTransaction(page, { type: "EXPENSE", amount: 15_000, payee: "Belanja", envelope: "Groceries & Household" });

  await goTo(page, "Budget");
  const rta = page.getByText("Ready to Assign").locator("..");
  await expect(rta).toContainText("Rp 100.000");
  const row = isMobile()
    ? page.getByText("Groceries & Household").first().locator("..")
    : page.getByRole("row").filter({ hasText: "Groceries & Household" }).first();
  await expect(row).toContainText("-Rp 15.000");

  await page.getByRole("button", { name: "Move Money" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "To" }).click();
  for (const income of ["Salary & Wages", "Freelance & Side Hustle", "Gifts & Refunds"]) {
    await expect(page.getByRole("option", { name: new RegExp(income) })).toHaveCount(0);
  }
  await expect(page.getByRole("option", { name: /Groceries & Household/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("button", { name: /Auto-Assign/ }).click();
  await expect(rta).toContainText("Rp 85.000");
  await expect(row).toContainText("Rp 0");
  if (!isMobile()) await expect(row).toContainText("Rp 15.000");

  await page.getByRole("button", { name: "Move Money" }).click();
  const second = page.getByRole("dialog");
  await expect(second.getByRole("combobox", { name: "From" })).toContainText(/Ready to Assign/);
  await expect(second.getByRole("combobox", { name: "To" })).toContainText(/Groceries & Household/);
  await second.getByLabel("Amount").fill("5000");
  await second.getByRole("button", { name: "Move", exact: true }).click();
  await expect(second).toBeHidden();

  await expect(rta).toContainText("Rp 80.000");
  await expect(row).toContainText("Rp 5.000");
  if (!isMobile()) await expect(row).toContainText("Rp 20.000");

  expect(errors).toEqual([]);
});
