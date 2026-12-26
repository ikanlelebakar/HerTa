import { expect, test } from "@playwright/test";

test("modular dashboard: customize, hide/reorder, reset, plugin widget in Blob Worker, Safe Mode, and feature gating", async ({
  page,
}, testInfo) => {
  const isMobile = testInfo.project.name === "mobile-chromium";
  const pageErrors: Error[] = [];
  page.on("pageerror", (err) => pageErrors.push(err));

  await page.goto("/");

  // 1. Open Customize mode, hide a built-in card, reorder, then Done
  await page.getByRole("button", { name: "Customize" }).click();
  await expect(page.locator(`[data-workspace-customizer="${isMobile ? "mobile" : "desktop"}"]`)).toBeVisible();

  const cardToHide = isMobile ? "health_score" : "upcoming_bills";
  const cardLabel = isMobile ? "Health Score" : "Upcoming Bills";
  await page.getByRole("switch", { name: `Toggle ${cardLabel}` }).click();

  const cardToMove = isMobile ? "envelope_highlights" : "net_worth_chart";
  const moveLabel = isMobile ? "Envelope Highlights" : "Net Worth & Cash Flow";
  await page.getByRole("button", { name: `Move up ${moveLabel}` }).click();
  await page.getByRole("button", { name: "Done" }).first().click();

  await expect(page.locator(`[data-dashboard-card="${cardToHide}"]`)).toHaveCount(0);
  const firstCardId = await page.locator("[data-dashboard-card]").first().getAttribute("data-dashboard-card");
  expect(firstCardId).toBe(cardToMove);

  // 2. Reset Default Layout restores original cards and order
  await page.getByRole("button", { name: "Customize" }).click();
  await page.getByRole("button", { name: "Reset Default Layout" }).click();
  await page.getByRole("button", { name: "Done" }).first().click();

  await expect(page.locator(`[data-dashboard-card="${cardToHide}"]`)).toBeVisible();
  const restoredFirst = await page.locator("[data-dashboard-card]").first().getAttribute("data-dashboard-card");
  expect(restoredFirst).toBe("kpi_summary");

  // 3. Install Reference Webhook & Pulse Widget plugin via client-side navigation to Settings -> Plugins
  if (isMobile) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: /IBKR · On-Chain/i }).click();
  } else {
    await page.getByRole("link", { name: "Settings" }).click();
    await page.getByRole("button", { name: /Plugins & Importers/i }).click();
  }

  const connCard = page.locator('[data-ref-plugin="herta.ref.webhook-connector"]');
  await connCard.getByRole("button", { name: "Review & Install" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Approve & Enable" }).click();

  // Navigate back to Dashboard client-side and add Net Worth Pulse plugin widget
  if (isMobile) {
    await page.getByRole("button", { name: "Dashboard" }).click();
  } else {
    await page.getByRole("link", { name: "Dashboard" }).click();
  }

  await page.getByRole("button", { name: "Customize" }).click();
  await page.getByRole("button", { name: "Add to Dashboard" }).first().click();
  await page.getByRole("button", { name: "Done" }).first().click();

  // Real Chromium Blob Web Worker executes widget handler and renders monochrome DeclarativeWidgetCard
  await expect(page.locator('[data-plugin-widget-card="Net Worth Pulse"]')).toBeVisible();

  // 4. Toggle Safe Mode ON -> widget cleanly hidden; Safe Mode OFF -> widget returns
  if (isMobile) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: /IBKR · On-Chain/i }).click();
  } else {
    await page.getByRole("link", { name: "Settings" }).click();
    await page.getByRole("button", { name: /Plugins & Importers/i }).click();
  }
  await page.getByRole("switch", { name: "Safe Mode" }).click();

  if (isMobile) {
    await page.getByRole("button", { name: "Dashboard" }).click();
  } else {
    await page.getByRole("link", { name: "Dashboard" }).click();
  }
  await expect(page.locator('[data-plugin-widget-card="Net Worth Pulse"]')).toHaveCount(0);

  if (isMobile) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: /IBKR · On-Chain/i }).click();
  } else {
    await page.getByRole("link", { name: "Settings" }).click();
    await page.getByRole("button", { name: /Plugins & Importers/i }).click();
  }
  await page.getByRole("switch", { name: "Safe Mode" }).click();

  if (isMobile) {
    await page.getByRole("button", { name: "Dashboard" }).click();
  } else {
    await page.getByRole("link", { name: "Dashboard" }).click();
  }
  await expect(page.locator('[data-plugin-widget-card="Net Worth Pulse"]')).toBeVisible();

  // 5. Desktop: toggle Investments feature OFF in Settings -> Modules -> hides nav item & Asset Allocation card
  if (!isMobile) {
    await page.getByRole("link", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Modules" }).click();
    await page.getByRole("switch", { name: "Investments" }).click();

    await expect(page.getByRole("link", { name: "Investments" })).toHaveCount(0);
    await page.getByRole("link", { name: "Dashboard" }).click();
    await expect(page.locator('[data-dashboard-card="asset_allocation"]')).toHaveCount(0);
  }

  expect(pageErrors).toEqual([]);
});
