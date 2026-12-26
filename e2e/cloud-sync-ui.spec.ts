import { expect, test } from "@playwright/test";
import { isMobile, stubExternal } from "./helpers";

test("multi-provider sync settings render all 4 providers in order with collapsible setup guides", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await stubExternal(page);
  await page.goto("/");
  expect(await page.evaluate(() => "__TAURI__" in window)).toBe(false);

  if (isMobile()) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
  } else {
    await page.getByRole("navigation").getByRole("link", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Sync & Backup" }).click();
  }

  await expect(page.getByText("Multi-Provider Encrypted Sync", { exact: true })).toBeVisible();
  await expect(page.getByText("Desktop only").first()).toBeVisible();

  // Verify strict provider order: Syncthing (Recommended) -> Supabase -> Firebase -> Google Drive
  const tabs = page.locator('[role="tab"][data-provider]');
  await expect(tabs).toHaveCount(4);
  const providerOrder = await tabs.evaluateAll((els) =>
    els.map((el) => el.getAttribute("data-provider")),
  );
  expect(providerOrder).toEqual(["syncthing", "supabase", "firebase", "google_drive"]);

  // Syncthing is active by default with Recommended badge + collapsible setup guide
  await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
  await expect(tabs.nth(0)).toContainText("Recommended");
  await page.getByRole("button", { name: "Syncthing Setup Guide" }).click();
  await expect(page.getByText(/HerTa does not bundle Syncthing/)).toBeVisible();

  // Switch to Supabase + expand setup guide
  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByLabel("Project URL")).toBeVisible();
  await page.getByRole("button", { name: "Supabase Setup Guide" }).click();
  await expect(page.getByText(/Create a free Supabase project/)).toBeVisible();

  // Switch to Firebase + expand setup guide
  await tabs.nth(2).click();
  await expect(tabs.nth(2)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByLabel("Storage Bucket")).toBeVisible();
  await page.getByRole("button", { name: "Firebase Setup Guide" }).click();
  await expect(page.getByText(/Enable Cloud Storage \(Google requires the Blaze plan/)).toBeVisible();

  // Switch to Google Drive + expand setup guide
  await tabs.nth(3).click();
  await expect(tabs.nth(3)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByLabel("Google OAuth Client ID")).toBeVisible();
  await page.getByRole("button", { name: "Google Drive BYOK Setup Guide" }).click();
  await expect(page.getByText(/drive\.appdata/)).toBeVisible();

  // Conflict Inbox, Local Sync Status, and Manual Delta Transfer remain intact
  await expect(page.locator("#sync-conflict-inbox")).toBeVisible();
  await expect(page.getByText("Local Sync Status")).toBeVisible();
  await expect(page.getByText("No conflicts in this view.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Export Local Delta" })).toBeVisible();
  await expect(page.getByLabel("Import delta JSON file")).toHaveCount(1);

  // Full Sync & Backup section collapses and reopens cleanly
  const sectionToggle = page.getByTestId("sync-section-toggle");
  await expect(sectionToggle).toHaveAttribute("aria-expanded", "true");
  await sectionToggle.click();
  await expect(sectionToggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText("Multi-Provider Encrypted Sync", { exact: true })).toHaveCount(0);
  await expect(page.locator("#sync-conflict-inbox")).toHaveCount(0);
  await sectionToggle.click();
  await expect(sectionToggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText("Multi-Provider Encrypted Sync", { exact: true })).toBeVisible();

  expect(errors).toEqual([]);
});
