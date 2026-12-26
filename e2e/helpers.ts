import { expect, test, type Page } from "@playwright/test";

export const isMobile = () => test.info().project.name === "mobile-chromium";

export async function stubExternal(page: Page) {
  await page.route(/https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) => route.abort());
  await page.route(/https?:\/\/(api\.coingecko\.com|query1\.finance\.yahoo\.com|api\.finnhub\.io)\//, (route) => route.abort());
}

export async function pinMobileDock(page: Page, id: string) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const section = page.getByText("Customize Floating Dock").locator("..");
  const row = section.getByText(id, { exact: true }).locator("..");
  if ((await row.innerText()).toLowerCase().includes("hidden")) {
    const pinnedCount = await section.locator("button").filter({ hasText: "Pinned" }).count();
    if (pinnedCount >= 6 && id !== "stats") await section.getByText("stats", { exact: true }).locator("..").click();
    await row.click();
  }
}

export async function goHome(page: Page) {
  if (!isMobile()) {
    await page.getByRole("navigation").getByRole("link", { name: "Dashboard", exact: true }).click();
    return;
  }
  await page.getByRole("button", { name: "Dashboard", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/");
}

/** Client-side navigation only: a full page load would reset the in-memory ledger. */
export async function goTo(page: Page, name: "Dashboard" | "Transactions" | "Budget" | "Accounts" | "Investments") {
  if (!isMobile()) {
    await page.getByRole("navigation").getByRole("link", { name, exact: true }).click();
    return;
  }
  if (name === "Transactions") {
    await page.getByRole("button", { name: "History", exact: true }).click();
    return;
  }
  if (name === "Dashboard") {
    await goHome(page);
    return;
  }
  if (name === "Investments") {
    await page.getByRole("button", { name: "Invest", exact: true }).click();
    return;
  }
  const id = name.toLowerCase();
  await pinMobileDock(page, id);
  await page.getByRole("button", { name, exact: true }).click();
}

export async function createWallet(page: Page, name: string, group = "Cash & Bank", creditLimit?: string) {
  await goTo(page, "Accounts");
  await page.getByRole("button", { name: "Add Account" }).click();
  await page.getByLabel("Account Name").fill(name);
  if (group !== "Cash & Bank") {
    await page.getByLabel("Account Group / Type").click();
    await page.getByRole("option", { name: group }).click();
  }
  if (creditLimit) await page.getByLabel("Credit Limit").fill(creditLimit);
  await page.getByRole("button", { name: "Save Account" }).click();
  await expect(page.getByText(name).first()).toBeVisible();
}

async function choose(page: Page, label: string, option: string) {
  await page.getByRole("combobox", { name: label }).click();
  const escaped = option.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await page.getByRole("option", { name: new RegExp(`${escaped}(?:\\s*·.*)?$`) }).click();
}

/** Desktop full modal; mobile uses Quick Record which has no date picker. */
export async function addTransaction(page: Page, input: {
  type: "INCOME" | "EXPENSE";
  amount: number;
  payee: string;
  envelope: string;
  date?: string;
  account?: string;
}) {
  const account = input.account ?? "Krom";
  await page.getByRole("button", { name: "New Transaction" }).click();
  if (isMobile()) {
    await page.getByRole("button", { name: input.type.toLowerCase(), exact: true }).click();
    for (const digit of String(input.amount)) await page.getByRole("button", { name: digit, exact: true }).click();
    const note = page.getByPlaceholder("Note");
    await note.fill(input.payee);
    const accountSelect = page.getByLabel("Account", { exact: true });
    const envelopeSelect = page.getByLabel("Envelope", { exact: true });
    const accountOption = await accountSelect.locator("option").evaluateAll(
      (opts, needle) => opts.find((o) => (o.textContent ?? "").includes(needle))?.getAttribute("value") ?? "",
      input.account ?? "Krom",
    );
    const envelopeOption = await envelopeSelect.locator("option").evaluateAll(
      (opts, needle) => opts.find((o) => (o.textContent ?? "").includes(needle))?.getAttribute("value") ?? "",
      input.envelope,
    );
    if (accountOption) await accountSelect.selectOption(accountOption);
    if (envelopeOption) await envelopeSelect.selectOption(envelopeOption);
    if (input.date) await page.getByLabel("Date", { exact: true }).fill(input.date);
  } else {
    await page.getByRole("button", { name: input.type === "INCOME" ? "Income" : "Expense", exact: true }).click();
    await page.getByRole("textbox", { name: "Amount", exact: true }).fill(String(input.amount));
    await choose(page, "Account", account);
    await choose(page, "Envelope", input.envelope);
    if (input.date) await page.getByLabel("Date").fill(input.date);
    await page.getByLabel("Merchant / Note").fill(input.payee);
  }
  await page.getByRole("button", { name: "Save Transaction" }).click();
  await expect(page.getByRole("button", { name: "New Transaction" })).toBeVisible();
}
