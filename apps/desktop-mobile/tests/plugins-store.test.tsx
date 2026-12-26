import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildCleanSnapshot } from "@herta/core-engine";
import { createInMemoryDatabase, type HerTaDatabase } from "@herta/database-sync";
import {
  REFERENCE_EWALLET_IMPORTER,
  REFERENCE_WARM_PAPER_THEME,
  createNodeWorkerTransport,
  type PluginBundle,
} from "@herta/plugin-sdk";
import { createThemeHost, type StyleTarget } from "@/lib/theme-host";
import { hydrateHerTaStore, useHerTa } from "@/lib/store";

function createFakeRoot() {
  const styles = new Map<string, string>();
  const root: StyleTarget = {
    style: {
      setProperty(name: string, value: string) {
        styles.set(name, value);
      },
      removeProperty(name: string) {
        const prev = styles.get(name) ?? "";
        styles.delete(name);
        return prev;
      },
    },
  };
  return { root, styles };
}

describe("store plugin slice (Stage 4B)", () => {
  let db: HerTaDatabase;
  let styles: Map<string, string>;

  beforeEach(async () => {
    const seed = buildCleanSnapshot();
    db = createInMemoryDatabase({ seed, deviceId: "dev-plugins-test" });
    const fake = createFakeRoot();
    styles = fake.styles;
    await hydrateHerTaStore(db, undefined, {
      themeHost: createThemeHost(() => fake.root),
      transport: createNodeWorkerTransport(),
      httpFetch: vi.fn(),
    });
  });

  it("applies Reference Theme CSS tokens, reverts on Safe Mode, restores on Safe Mode OFF, and emits 0 crdt_oplog rows", async () => {
    const oplogBefore = (await db.crdtOplog.list()).length;
    await useHerTa
      .getState()
      .confirmInstallPlugin(REFERENCE_WARM_PAPER_THEME, { kind: "builtin" }, true);

    expect(useHerTa.getState().activeThemePluginId).toBe(REFERENCE_WARM_PAPER_THEME.manifest.id);
    expect(styles.get("--background")).toBe("#faf8f5");
    expect(styles.get("--radius")).toBe("12px");

    await useHerTa.getState().setPluginsSafeMode(true);
    expect(useHerTa.getState().pluginsSafeMode).toBe(true);
    expect(styles.has("--background")).toBe(false);
    expect(styles.has("--radius")).toBe(false);

    await useHerTa.getState().setPluginsSafeMode(false);
    expect(useHerTa.getState().pluginsSafeMode).toBe(false);
    expect(styles.get("--background")).toBe("#faf8f5");
    expect(styles.get("--radius")).toBe("12px");

    // Verify 0 new crdt_oplog entries were emitted by plugin installs/toggles
    expect((await db.crdtOplog.list()).length - oplogBefore).toBe(0);
  });

  it("runs Reference Importer into Smart Import Preview without writing directly to SQLite transactions", async () => {
    await useHerTa
      .getState()
      .confirmInstallPlugin(REFERENCE_EWALLET_IMPORTER, { kind: "builtin" }, true);

    const beforeTxCount = (await db.transactions.list()).length;
    const fakeFile = {
      name: "ewallet.pipe",
      text: async () => "DATE|MERCHANT|AMOUNT|REF\n2026-12-15|Kopi Kenangan|-35000|REF001",
    };

    await useHerTa.getState().runPluginImporter(REFERENCE_EWALLET_IMPORTER.manifest.id, fakeFile, "w-cash");

    const rows = useHerTa.getState().importRows;
    expect(rows).toHaveLength(1);
    expect(rows[0].payee).toBe("Kopi Kenangan");
    expect(rows[0].amount).toBe(35000);
    expect(rows[0].inflow).toBe(false);
    // Proposal-only: ledger transactions must NOT change until user explicitly commits
    expect((await db.transactions.list()).length).toBe(beforeTxCount);
  });

  it("injects enabled market_feed plugins into syncMarketPrices via extraProviders", async () => {
    const mockFeedBundle: PluginBundle = {
      formatVersion: 1,
      manifest: {
        manifestVersion: 1,
        id: "test.mock-fx-feed",
        name: "Mock FX Feed",
        version: "1.0.0",
        author: "Test",
        description: "Deterministic FX plugin feed",
        capabilities: ["market_feed"],
        permissions: {
          readScopes: [],
          networkDomains: [],
          secrets: [{ key: "api_key", label: "API Key" }],
        },
      },
      workerCode: `
        register({
          market_feed: async (req) => ({
            quotes: req.requests.map((r) => ({
              key: r.key,
              symbol: r.symbol,
              assetClass: r.assetClass,
              quoteCurrency: r.quoteCurrency,
              price: 16888,
              priceInBase: 16888
            }))
          })
        });
      `,
    };

    // Add a USD wallet so collectPriceRequests requests FX:USD/IDR
    await db.wallets.upsert({
      id: "w-usd",
      typeId: "wt-bank",
      name: "USD Bank",
      currency: "USD",
      initialBalance: 100,
      openingBalance: 100,
      includeInNetWorth: true,
      includeInZbb: true,
      liquidityTier: "LIQUID",
      isEmergencyFund: false,
      isArchived: false,
      archived: false,
      group: "Cash & Bank",
      icon: "landmark",
      hlcTimestamp: db.clock.next(),
      deviceId: db.deviceId,
      deletedAt: null,
    });

    await useHerTa.getState().confirmInstallPlugin(mockFeedBundle, { kind: "file" }, true);
    await useHerTa.getState().savePluginSecret(mockFeedBundle.manifest.id, "api_key", "super-secret-value");
    // Store holds ONLY boolean presence, never the raw secret string
    expect(useHerTa.getState().pluginSecretStatus[mockFeedBundle.manifest.id]?.api_key).toBe(true);

    // Disable built-in providers so only the plugin provider supplies FX:USD/IDR
    useHerTa.setState((s) => ({
      marketSettings: { ...s.marketSettings, enabledProviders: [] },
    }));
    await useHerTa.getState().syncMarketPrices({ force: true });

    const usdQuote = useHerTa.getState().prices.find((p) => p.key === "FX:USD/IDR");
    expect(usdQuote?.price).toBe(16888);
    expect(usdQuote?.providerId).toBe("plugin:test.mock-fx-feed");
  });
});
