import { describe, expect, it } from "vitest";
import { buildCleanSnapshot } from "@herta/core-engine";
import { createInMemoryDatabase } from "../src/index";

describe("appSettings workspace layouts CRDT round-trip (Stage 4C)", () => {
  it("persists desktopLayout and mobileLayout including plugin:* widgets and syncs via CRDT delta", async () => {
    const devA = createInMemoryDatabase({ seed: buildCleanSnapshot(), deviceId: "dev-a" });
    const devB = createInMemoryDatabase({ seed: buildCleanSnapshot(), deviceId: "dev-b" });

    const desktopLayout = [
      { id: "kpi_summary", visible: true, span: "full" as const, column: "main" as const },
      { id: "plugin:acme.pulse:net_worth_pulse", visible: true, span: "half" as const, column: "aside" as const },
      { id: "upcoming_bills", visible: false, span: "full" as const, column: "aside" as const },
    ];
    const mobileLayout = [
      { id: "kpi_summary", visible: true, span: "full" as const },
      { id: "health_score", visible: false, span: "full" as const },
    ];

    await devA.appSettings.upsert({
      id: "app-settings",
      baseCurrency: "IDR",
      isMultiCurrencyEnabled: false,
      enabledCurrencies: ["IDR", "USD"],
      features: { strictZeroBudgeting: true, investments: true, debtPayoff: true, healthCheckup: true },
      assetClasses: [],
      desktopLayout,
      mobileLayout,
      hlcTimestamp: devA.clock.next(),
      deviceId: devA.deviceId,
      deletedAt: null,
    });

    // Also write device-local plugins_registry on Device A (must never leak in delta)
    await devA.localConfig.upsert({
      key: "plugins_registry",
      valueJson: JSON.stringify([{ id: "acme.pulse" }]),
      updatedAt: "2026-12-20T00:00:00.000Z",
    });

    const oplog = await devA.crdtOplog.list();
    expect(
      oplog.some((op) => (op.tableName === "appSettings" || op.tableName === "app_settings") && op.recordId === "app-settings"),
    ).toBe(true);
    expect(oplog.some((op) => op.tableName === "localConfig" || op.tableName === "local_config")).toBe(false);

    const packet = await devA.exportDelta(true);
    expect(packet).not.toBeNull();
    const report = await devB.applyDelta(packet!);
    expect(report.appliedCount).toBeGreaterThanOrEqual(1);

    const synced = await devB.appSettings.get("app-settings");
    expect(synced?.desktopLayout).toEqual(desktopLayout);
    expect(synced?.mobileLayout).toEqual(mobileLayout);
    expect(await devB.localConfig.get("plugins_registry")).toBeNull();
  });
});
