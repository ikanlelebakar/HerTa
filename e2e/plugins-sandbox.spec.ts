import { expect, test, type Page } from "@playwright/test";

async function openPluginsSettings(page: Page, isMobile: boolean) {
  await page.route(/https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) => route.abort());
  await page.goto("/settings");
  if (isMobile) {
    await page.getByRole("button", { name: /IBKR · On-Chain/i }).click();
  } else {
    await page.getByRole("button", { name: /Plugins & Importers/i }).click();
  }
  await expect(page.getByText("Install Plugin")).toBeVisible();
}

test("sandboxed plugins: Permission Review, Theme + Safe Mode, real Blob Worker Importer, URL guard, and Connector pull", async ({
  page,
}, testInfo) => {
  const isMobile = testInfo.project.name === "mobile-chromium";
  const pageErrors: Error[] = [];
  page.on("pageerror", (err) => pageErrors.push(err));

  await openPluginsSettings(page, isMobile);

  // 1. Install Reference Theme via mandatory Permission Review Modal
  const themeCard = page.locator('[data-ref-plugin="herta.ref.warm-paper-theme"]');
  await themeCard.getByRole("button", { name: "Review & Install" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Permission Review")).toBeVisible();
  await expect(dialog.getByText("Offline — Zero network access")).toBeVisible();
  await expect(dialog.getByText("Proposal-only / Zero direct SQLite write access")).toBeVisible();
  await dialog.getByRole("button", { name: "Approve & Enable" }).click();

  // Verify CSS custom properties applied to <html>
  const applied = await page.evaluate(() => ({
    radius: document.documentElement.style.getPropertyValue("--radius").trim(),
    bg: document.documentElement.style.getPropertyValue("--background").trim(),
  }));
  expect(applied.radius).toBe("12px");
  expect(applied.bg).toBe("#faf8f5");

  // 2. Toggle Safe Mode ON → immediately reverts CSS tokens; OFF → restores
  const safeModeSwitch = page.getByRole("switch", { name: "Safe Mode" });
  await safeModeSwitch.click();
  await expect(page.getByText(/Safe Mode active/i)).toBeVisible();
  const reverted = await page.evaluate(() => ({
    radius: document.documentElement.style.getPropertyValue("--radius").trim(),
    bg: document.documentElement.style.getPropertyValue("--background").trim(),
  }));
  expect(reverted.radius).toBe("");
  expect(reverted.bg).toBe("");

  await safeModeSwitch.click();
  const restored = await page.evaluate(() => ({
    radius: document.documentElement.style.getPropertyValue("--radius").trim(),
  }));
  expect(restored.radius).toBe("12px");

  // 3. URL installer rejects insecure http:// URL inline
  await page.locator("#plugin-url-input").fill("http://example.com/bad.herta-plugin.json");
  await page.getByRole("button", { name: "Fetch & Review" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(/https/i);

  // 4. Install Reference Webhook Connector & pull draft rows
  const connCard = page.locator('[data-ref-plugin="herta.ref.webhook-connector"]');
  await connCard.getByRole("button", { name: "Review & Install" }).click();
  await expect(page.getByRole("dialog").getByText("https://httpbin.org")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Approve & Enable" }).click();

  const installedConn = page.locator('[data-installed-plugin="herta.ref.webhook-connector"]');
  await installedConn.getByRole("button", { name: "Pull to Import Preview" }).click();
  await expect(installedConn.getByText(/Pulled 2 draft rows/i)).toBeVisible();

  // 5. Install Reference E-Wallet Importer & run inside real Chromium Blob Web Worker
  const impCard = page.locator('[data-ref-plugin="herta.ref.ewallet-importer"]');
  await impCard.getByRole("button", { name: "Review & Install" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Approve & Enable" }).click();

  // Navigate client-side to Smart Import (preserving InMemoryDatabase state in browser mode)
  if (!isMobile) {
    await page.getByRole("link", { name: "Smart Import" }).first().click();
    await page.getByRole("button", { name: "Add Account" }).click();
    await page.getByPlaceholder("e.g. Krom Bank, BRI BritAma, or GoPay").fill("Test Wallet");
    await page.getByRole("button", { name: "Save Account" }).click();

    await page.getByRole("combobox", { name: "Import Parser" }).click();
    await page.getByRole("option", { name: /E-Wallet Pipe Statement Importer/i }).click();

    await page.locator("#smart-import-file").setInputFiles({
      name: "statement.pipe",
      mimeType: "text/plain",
      buffer: Buffer.from("DATE|MERCHANT|AMOUNT|REF\n2026-12-15|Kopi Kenangan|-35000|REF001\n", "utf8"),
    });

    await expect(page.getByText("Kopi Kenangan")).toBeVisible();
  }

  expect(pageErrors).toEqual([]);
});
