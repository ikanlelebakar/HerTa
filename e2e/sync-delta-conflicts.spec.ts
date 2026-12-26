import { expect, test } from "@playwright/test";
import { addTransaction, createWallet, goHome, goTo, isMobile, stubExternal } from "./helpers";

function remoteOp(input: {
  opId: string;
  tableName: string;
  recordId: string;
  payload: Record<string, unknown>;
  hlc: string;
}) {
  return {
    opId: input.opId,
    tableName: input.tableName,
    recordId: input.recordId,
    operation: "UPSERT",
    payloadJson: JSON.stringify(input.payload),
    hlcTimestamp: input.hlc,
    deviceId: "device-remote",
    createdAt: "2026-03-01T00:00:00.000Z",
    baseHlc: null,
    batchId: "remote-batch",
    supersedesHlcsJson: null,
  };
}

const DELTA_PACKET = {
  formatVersion: 1,
  packetId: "pkt-e2e",
  sourceDeviceId: "device-remote",
  createdAt: "2026-03-01T00:00:00.000Z",
  fromHlc: "2026-03-01T00:00:00.000Z-000001-device-remote",
  toHlc: "2026-03-01T00:00:00.000Z-000002-device-remote",
  ops: [
    remoteOp({
      opId: "op-remote-cat-groceries",
      tableName: "categories",
      recordId: "cat-groceries",
      payload: { id: "cat-groceries", name: "Remote Groceries" },
      hlc: "2026-03-01T00:00:00.000Z-000001-device-remote",
    }),
    remoteOp({
      opId: "op-remote-cat-transport",
      tableName: "categories",
      recordId: "cat-transport",
      payload: { id: "cat-transport", name: "Remote Transport" },
      hlc: "2026-03-01T00:00:00.000Z-000002-device-remote",
    }),
  ],
};

test("local delta import opens conflicts, resolves them, and updates category labels", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await stubExternal(page);
  await page.goto("/");
  expect(await page.evaluate(() => "__TAURI__" in window)).toBe(false);

  await createWallet(page, "Krom");
  await goHome(page);
  await addTransaction(page, { type: "EXPENSE", amount: 10_000, payee: "Mie ayam", envelope: "Groceries & Household", date: "2026-12-02" });
  await addTransaction(page, { type: "EXPENSE", amount: 12_000, payee: "Bensin", envelope: "Transportation & Fuel", date: "2026-12-03" });

  if (isMobile()) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
  } else {
    await page.getByRole("navigation").getByRole("link", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Sync & Backup" }).click();
  }
  await expect(page.getByText("Local Sync Status")).toBeVisible();
  await expect(page.getByText("No conflicts in this view.")).toBeVisible();

  const settingsButton = isMobile()
    ? page.getByRole("button", { name: "Settings", exact: true })
    : page.getByRole("navigation").getByRole("link", { name: "Settings", exact: true });
  await expect(settingsButton).not.toHaveAttribute("title", /open sync conflicts need review/);

  const fileInput = page.getByLabel("Import delta JSON file");
  await fileInput.setInputFiles({
    name: "broken.herta-delta.json",
    mimeType: "application/json",
    buffer: Buffer.from("{not valid json"),
  });
  await expect(page.getByText("Import failed: file is not valid JSON")).toBeVisible();

  await fileInput.setInputFiles({
    name: "remote.herta-delta.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(DELTA_PACKET)),
  });
  await expect(page.getByText("Imported delta: 0 applied, 0 skipped, 0 auto-merged.")).toBeVisible();
  await expect(page.getByText("2 new conflicts opened · 2 open in inbox.")).toBeVisible();
  await expect(page.getByText("2 open sync conflicts need review.")).toBeVisible();
  await expect(settingsButton).toHaveAttribute("title", "2 open sync conflicts need review.");

  await page.getByRole("button", { name: /cat-groceries/ }).click();
  await expect(page.getByText("This Device").first()).toBeVisible();
  await expect(page.getByText("Other Device").first()).toBeVisible();
  await expect(page.getByText("Groceries & Household").first()).toBeVisible();
  await expect(page.getByText("Remote Groceries").first()).toBeVisible();

  await page.getByRole("button", { name: "Use Other Device", exact: true }).click();
  const remoteDialog = page.getByRole("dialog");
  await expect(remoteDialog).toContainText("Use the other device's version?");
  await expect(remoteDialog).toContainText("Categories · cat-groceries");
  await remoteDialog.getByRole("button", { name: "Use Other Device", exact: true }).click();
  await expect(remoteDialog).toBeHidden();
  await expect(page.getByText("Resolved: used the other device's version.")).toBeVisible();
  await expect(page.getByText("1 open sync conflicts need review.")).toBeVisible();
  await expect(settingsButton).toHaveAttribute("title", "1 open sync conflicts need review.");

  await expect(page.getByText("Transportation & Fuel").first()).toBeVisible();
  await expect(page.getByText("Remote Transport").first()).toBeVisible();
  await page.getByRole("button", { name: "Keep This Device", exact: true }).click();
  const localDialog = page.getByRole("dialog");
  await expect(localDialog).toContainText("Keep this device's version?");
  await expect(localDialog).toContainText("Categories · cat-transport");
  await localDialog.getByRole("button", { name: "Keep This Device", exact: true }).click();
  await expect(localDialog).toBeHidden();
  await expect(page.getByText("Resolved: kept this device's version.")).toBeVisible();
  await expect(page.getByText("No conflicts in this view.")).toBeVisible();
  await expect(page.getByText(/open sync conflicts need review\./)).toHaveCount(0);
  await expect(settingsButton).not.toHaveAttribute("title", /open sync conflicts need review/);

  await page.getByRole("button", { name: /^Resolved/ }).click();
  await expect(page.getByText("Resolved — used other device").first()).toBeVisible();
  await expect(page.getByText("Resolved — kept this device").first()).toBeVisible();

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export Local Delta" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^herta-delta-.*\.herta-delta\.json$/);
  await expect(page.getByText(/Exported \d+ operations\./)).toBeVisible();

  await goTo(page, "Transactions");
  await expect(page.getByText("Mie ayam").first()).toBeVisible();
  await expect(page.getByText("Bensin").first()).toBeVisible();
  await expect(page.getByText("Remote Groceries").first()).toBeVisible();
  await expect(page.getByText("Transportation & Fuel").first()).toBeVisible();
  await expect(page.getByText("Groceries & Household")).toHaveCount(0);
  await expect(page.getByText("Remote Transport")).toHaveCount(0);

  expect(errors).toEqual([]);
});
