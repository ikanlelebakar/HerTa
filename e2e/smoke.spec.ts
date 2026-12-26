import { expect, test } from "@playwright/test";

const CORE_VIEWS = [
  { path: "/", label: "Dashboard" },
  { path: "/budget", label: "Budget" },
  { path: "/transactions", label: "Transactions" },
  { path: "/investments", label: "Investments" },
] as const;

test("browser mode renders both shells and navigates core views without page errors", async ({ page }) => {
  const pageErrors: Error[] = [];
  page.on("pageerror", (error) => pageErrors.push(error));

  // The CDN font stylesheet blocks script execution when offline.
  await page.route(/https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) => route.abort());

  const mobile = test.info().project.name === "mobile-chromium";

  await page.goto("/");
  await expect(page).toHaveTitle(/HerTa/);

  // Browser fallback: no Tauri runtime, yet the app still mounts.
  expect(await page.evaluate(() => "__TAURI__" in window)).toBe(false);
  await expect(page.getByText("HerTa", { exact: true }).first()).toBeVisible();

  if (mobile) {
    await expect(page.getByText("9:41")).toBeVisible();
    await expect(page.getByRole("button", { name: "History" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Invest" })).toBeVisible();
  } else {
    const nav = page.getByRole("navigation");
    await expect(nav).toBeVisible();
    for (const { label } of CORE_VIEWS) {
      await expect(nav.getByRole("link", { name: label, exact: true })).toBeVisible();
    }
  }

  for (const { path, label } of CORE_VIEWS) {
    if (mobile && path === "/transactions") {
      await page.getByRole("button", { name: "History" }).click();
    } else if (mobile && path === "/investments") {
      await page.getByRole("button", { name: "Invest", exact: true }).click();
    } else if (mobile) {
      await page.goto(path);
    } else {
      await page.getByRole("navigation").getByRole("link", { name: label, exact: true }).click();
    }
    await expect(page).toHaveURL((url) => url.pathname === path);
    await expect(page.locator("main")).toBeVisible();
  }

  expect(pageErrors).toEqual([]);
});
