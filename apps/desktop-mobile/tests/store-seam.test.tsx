import { beforeEach, describe, expect, it } from "vitest";
import { buildCleanSnapshot } from "@herta/core-engine";
import { createInMemoryDatabase, type HerTaDatabase } from "@herta/database-sync";
import { hydrateHerTaStore, useHerTa } from "../src/lib/store";

const VALID_EVM = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const fixedNow = () => new Date("2026-02-01T00:00:00.000Z");

function freshDb(seed = buildCleanSnapshot()): HerTaDatabase {
  return createInMemoryDatabase({ seed, deviceId: "device-test", now: fixedNow });
}

async function readUi(): Promise<Record<string, unknown>> {
  const row = await activeDb().localConfig.get("ui_preferences");
  return row ? JSON.parse(row.valueJson) : {};
}

let currentDb: HerTaDatabase;
function activeDb(): HerTaDatabase {
  return currentDb;
}

describe("Stage 3A-1 store seam", () => {
  beforeEach(async () => {
    currentDb = freshDb();
    await hydrateHerTaStore(currentDb);
  });

  it("hydrates async: seeds app settings, persists device_id, writes default ui prefs", async () => {
    const state = useHerTa.getState();
    expect(state.isHydrated).toBe(true);

    const snap = currentDb.snapshot();
    const device = snap.syncMetadata.find((row) => row.key === "device_id")?.value;
    expect(device).toBeTruthy();
    expect(device).not.toBe("device-demo");
    expect(snap.appSettings).toHaveLength(1);
    expect(snap.appSettings[0].id).toBe("app-settings");
    expect(snap.appSettings[0].baseCurrency).toBe("IDR");
    expect(snap.localConfig.some((row) => row.key === "ui_preferences")).toBe(true);
    // device_id and ui prefs are device-local: never synced.
    expect(snap.crdtOplog.some((op) => op.tableName === "syncMetadata" || op.tableName === "localConfig")).toBe(false);
  });

  it("keeps the persisted device_id stable across re-hydration", async () => {
    const first = currentDb.snapshot().syncMetadata.find((row) => row.key === "device_id")?.value;
    await hydrateHerTaStore(currentDb);
    const second = currentDb.snapshot().syncMetadata.find((row) => row.key === "device_id")?.value;
    expect(second).toBe(first);
  });

  it("routes UI preferences through localConfig with no CRDT oplog and restores them after restart", async () => {
    const oplogBefore = currentDb.snapshot().crdtOplog.length;

    await useHerTa.getState().setLocale("id");
    await useHerTa.getState().setThemeMode("dark");
    await useHerTa.getState().setDisplayCurrency("EUR");
    await useHerTa.getState().setNumberTemplate("space-dot");

    let state = useHerTa.getState();
    expect(state.locale).toBe("id");
    expect(state.themeMode).toBe("dark");
    expect(state.displayCurrency).toBe("EUR");
    expect(state.numberTemplate).toBe("space-dot");
    expect(await readUi()).toMatchObject({
      locale: "id",
      themeMode: "dark",
      displayCurrency: "EUR",
      numberTemplate: "space-dot",
    });
    expect(currentDb.snapshot().crdtOplog.length).toBe(oplogBefore);

    // Simulate an app restart with the same persisted rows in a new repository.
    const restarted = freshDb(currentDb.snapshot());
    currentDb = restarted;
    await hydrateHerTaStore(restarted);
    state = useHerTa.getState();
    expect(state.locale).toBe("id");
    expect(state.themeMode).toBe("dark");
    expect(state.displayCurrency).toBe("EUR");
    expect(state.numberTemplate).toBe("space-dot");
  });

  it("persists dock pinning/reordering as UI prefs (localConfig only)", async () => {
    const oplogBefore = currentDb.snapshot().crdtOplog.length;
    await useHerTa.getState().setDockPinned("budget", true);
    await useHerTa.getState().reorderDock("budget", "stats");
    const state = useHerTa.getState();
    expect(state.dock.find((item) => item.id === "budget")?.pinned).toBe(true);
    expect(state.dock.findIndex((item) => item.id === "budget")).toBeLessThan(state.dock.findIndex((item) => item.id === "stats"));
    const ui = await readUi();
    expect(Array.isArray(ui.dock)).toBe(true);
    expect(currentDb.snapshot().crdtOplog.length).toBe(oplogBefore);
  });

  it("writes app settings through the CRDT repository and emits oplog entries", async () => {
    const oplogBefore = currentDb.snapshot().crdtOplog.length;
    await useHerTa.getState().setBaseCurrency("USD");
    await useHerTa.getState().toggleMultiCurrency();
    await useHerTa.getState().toggleEnabledCurrency("EUR");
    await useHerTa.getState().toggleFeature("debtPayoff");
    await useHerTa.getState().toggleAssetClass("bonds");
    await useHerTa.getState().addAssetClass("Forex", "cash");

    const state = useHerTa.getState();
    expect(state.baseCurrency).toBe("USD");
    expect(state.isMultiCurrencyEnabled).toBe(true);
    expect(state.enabledCurrencies).toContain("EUR");
    expect(state.features.debtPayoff).toBe(false);
    expect(state.assetClasses.find((a) => a.id === "bonds")?.enabled).toBe(true);
    expect(state.assetClasses.some((a) => a.name === "Forex" && a.enabled === false)).toBe(true);

    const stored = await currentDb.appSettings.get("app-settings");
    expect(stored).toMatchObject({ baseCurrency: "USD", isMultiCurrencyEnabled: true });
    expect(stored?.features.debtPayoff).toBe(false);
    expect(stored?.enabledCurrencies).toContain("EUR");
    expect(stored?.assetClasses.some((a) => a.name === "Forex")).toBe(true);

    const added = currentDb.snapshot().crdtOplog.slice(oplogBefore).filter((op) => op.tableName === "appSettings");
    expect(added.length).toBeGreaterThanOrEqual(6);
    expect(added.every((op) => op.operation === "UPSERT")).toBe(true);
    expect(added.some((op) => JSON.parse(op.payloadJson).base_currency === "USD")).toBe(true);

    // IDR is mandatory: toggling it must not drop it or emit an oplog entry.
    const beforeIdr = currentDb.snapshot().crdtOplog.length;
    await useHerTa.getState().toggleEnabledCurrency("IDR");
    expect(useHerTa.getState().enabledCurrencies).toContain("IDR");
    expect(currentDb.snapshot().crdtOplog.length).toBe(beforeIdr);

    // Restart restores app settings from the snapshot.
    const restarted = freshDb(currentDb.snapshot());
    currentDb = restarted;
    await hydrateHerTaStore(restarted);
    expect(useHerTa.getState().baseCurrency).toBe("USD");
    expect(useHerTa.getState().features.debtPayoff).toBe(false);
  });

  it("manages category groups through db.categoryGroups (CRDT) with tombstones", async () => {
    await useHerTa.getState().addCategoryGroup("  Travel  ");
    const added = await currentDb.categoryGroups.list();
    const group = added.find((g) => g.name === "Travel");
    expect(group).toBeDefined();
    expect(group?.kind).toBe("LIVING");
    expect(group?.hlcTimestamp).toMatch(/-device-test$/);
    expect(useHerTa.getState().categoryGroups.some((g) => g.name === "Travel")).toBe(true);

    const upsertOp = currentDb.snapshot().crdtOplog.find((op) => op.tableName === "categoryGroups" && op.recordId === group!.id && op.operation === "UPSERT");
    expect(upsertOp).toBeDefined();

    await useHerTa.getState().renameCategoryGroup(group!.id, "Adventures");
    expect((await currentDb.categoryGroups.get(group!.id))?.name).toBe("Adventures");
    expect(useHerTa.getState().categoryGroups.find((g) => g.id === group!.id)?.name).toBe("Adventures");

    // Groups that still contain categories are not deletable (no write, no oplog).
    const snap = currentDb.snapshot();
    const nonEmpty = snap.categoryGroups.find((g) => snap.categories.some((c) => c.groupId === g.id && !c.deletedAt));
    expect(nonEmpty).toBeDefined();
    const before = currentDb.snapshot().crdtOplog.length;
    await useHerTa.getState().deleteCategoryGroup(nonEmpty!.id);
    expect(currentDb.snapshot().crdtOplog.length).toBe(before);
    expect((await currentDb.categoryGroups.list()).some((g) => g.id === nonEmpty!.id)).toBe(true);

    // Empty group delete emits a tombstone DELETE and disappears from live reads.
    await useHerTa.getState().deleteCategoryGroup(group!.id);
    expect((await currentDb.categoryGroups.list()).some((g) => g.id === group!.id)).toBe(false);
    expect(currentDb.snapshot().categoryGroups.find((g) => g.id === group!.id)?.deletedAt).not.toBeNull();
    expect(currentDb.snapshot().crdtOplog.some((op) => op.tableName === "categoryGroups" && op.recordId === group!.id && op.operation === "DELETE")).toBe(true);
  });

  it("persists watch wallets as CRDT rows and RPC/secret blobs as localConfig only", async () => {
    const oplogBefore = currentDb.snapshot().crdtOplog.length;
    const entry = useHerTa.getState().addWatchWallet({
      label: "Treasury",
      chain: "ethereum",
      address: VALID_EVM,
      trackedTokens: [],
    });
    const watch = (await currentDb.watchWallets.get(entry.id))!;
    expect(watch.label).toBe("Treasury");
    expect(watch.chain).toBe("ethereum");
    expect(watch.deviceId).toBe("device-test");
    expect(currentDb.snapshot().crdtOplog.slice(oplogBefore).some((op) => op.tableName === "watchWallets" && op.recordId === entry.id)).toBe(true);

    const rpcBefore = currentDb.snapshot().crdtOplog.length;
    useHerTa.getState().setOnChainRpcUrl("ethereum", "https://rpc.example.com");
    const rpcRow = await currentDb.localConfig.get("onchain_rpc_config");
    expect(rpcRow?.valueJson).toContain("https://rpc.example.com");
    expect(currentDb.snapshot().crdtOplog.length).toBe(rpcBefore);

    useHerTa.getState().setProviderPreference("crypto", "coingecko");
    const marketRow = await currentDb.localConfig.get("market_settings");
    expect(marketRow?.valueJson).toContain("coingecko");
    expect(currentDb.snapshot().crdtOplog.length).toBe(rpcBefore);
  });
});
