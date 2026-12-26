import { expect, test } from "@playwright/test";
import { goTo, isMobile, stubExternal } from "./helpers";

const BCA_CSV = [
  "Tanggal,Keterangan,Cabang,Jumlah,CR/DB,Saldo",
  "05/12/2026,QRIS KOPI KENANGAN,JKT,-25.000,DB,1.225.000",
  "05/12/2026,QRIS KOPI KENANGAN,JKT,-25.000,DB,1.200.000",
  "04/12/2026,GAJI BULANAN,JKT,Rp 5.000.000,CR,6.200.000",
].join("\r\n");

async function createAccount(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "Add Account" }).click();
  await page.getByPlaceholder("e.g. Krom Bank, BRI BritAma, or GoPay").fill("Import Bank");
  await page.getByRole("button", { name: "Save Account" }).click();
  await expect(page.getByRole("combobox").first()).toContainText("Import Bank");
}

async function pickCategory(page: import("@playwright/test").Page, rowText: string, optionName: string) {
  const row = page.getByRole("row").filter({ hasText: rowText }).first();
  await row.getByRole("combobox").first().click();
  await page.getByRole("option", { name: optionName }).click();
}

test("smart import parses a bank CSV, saves rules, commits balanced rows and flags duplicates", async ({ page }) => {
  const pageErrors: Error[] = [];
  page.on("pageerror", (error) => pageErrors.push(error));
  await stubExternal(page);

  const mobile = isMobile();
  await page.goto("/smart-import");
  await expect(page).toHaveTitle(/HerTa/);
  await createAccount(page);

  if (mobile) {
    await expect(page.getByRole("heading", { name: "Smart Import" })).toBeVisible();
  } else {
    await expect(page.getByRole("navigation")).toBeVisible();
  }

  const input = page.getByLabel("Drop a statement here or click to browse");
  await input.setInputFiles({ name: "mutasi-bca.csv", mimeType: "text/csv", buffer: Buffer.from(BCA_CSV) });

  await expect(page.getByText("BCA e-Banking / myBCA")).toBeVisible();
  await expect(page.getByText("3", { exact: true }).first()).toBeVisible();

  // Save a rule on one row; the identical row is re-categorized immediately.
  await pickCategory(page, "QRIS KOPI KENANGAN", "Dining Out & Coffee");
  await page.getByRole("row").filter({ hasText: "QRIS KOPI KENANGAN" }).first().getByRole("button", { name: "Save as Rule" }).click();
  await expect(page.getByText("Auto-tagged: QRIS KOPI KENANGAN").first()).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "QRIS KOPI KENANGAN" }).nth(1).getByRole("combobox").first())
    .toContainText("Dining Out & Coffee");

  await pickCategory(page, "GAJI BULANAN", "Salary & Wages");
  await expect(page.getByRole("button", { name: "Import 3 transactions" })).toBeEnabled();
  await page.getByRole("button", { name: "Import 3 transactions" }).click();

  // Re-import the same file: identical hashes flag every row as a ledger duplicate.
  await page.getByLabel("Drop a statement here or click to browse")
    .setInputFiles({ name: "mutasi-bca.csv", mimeType: "text/csv", buffer: Buffer.from(BCA_CSV) });
  await expect(page.getByText("Duplicate in ledger").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Import 0 transactions" })).toBeDisabled();

  await goTo(page, "Transactions");
  await expect(page.getByText("QRIS KOPI KENANGAN").first()).toBeVisible();
  await expect(page.getByText("GAJI BULANAN").first()).toBeVisible();

  await goTo(page, "Accounts");
  await expect(page.getByText("Rp 4.950.000").first()).toBeVisible();

  await goTo(page, "Budget");
  const dining = mobile
    ? page.getByText("Dining Out & Coffee").first().locator("..")
    : page.getByRole("row").filter({ hasText: "Dining Out & Coffee" }).first();
  await expect(dining).toContainText("-Rp 50.000");
  await expect(page.getByText("Ready to Assign").locator("..")).toContainText("Rp 5M");

  await goTo(page, "Dashboard");
  await expect(page.getByText("Rp 4,95M").first()).toBeVisible();

  expect(pageErrors).toEqual([]);
});
