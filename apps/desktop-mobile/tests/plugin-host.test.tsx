import { describe, expect, it, vi } from "vitest";
import { syncMarketPrices } from "@herta/core-engine";
import { createInMemoryDatabase } from "@herta/database-sync";
import { dedupeRows } from "@herta/importers-feeds";
import { createNodeWorkerTransport, type PluginBundle } from "@herta/plugin-sdk";
import { createPluginHost } from "@/lib/plugin-host";
import { createThemeHost } from "@/lib/theme-host";

function createFakeRoot() {
  const styles = new Map<string, string>();
  return {
    styles,
    root: {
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
    },
  };
}

const themeBundle: PluginBundle = {
  formatVersion: 1,
  manifest: {
    manifestVersion: 1,
    id: "acme.monochrome-plus",
    name: "Monochrome Plus",
    version: "1.0.0",
    author: "Acme",
    description: "Custom theme plugin",
    capabilities: ["theme"],
    permissions: { readScopes: [], networkDomains: [] },
  },
  theme: {
    id: "mono-plus",
    name: "Monochrome Plus",
    light: { background: "#fafafa", radius: "10px" },
  },
};

const workerBundle: PluginBundle = {
  formatVersion: 1,
  manifest: {
    manifestVersion: 1,
    id: "acme.multi-plugin",
    name: "Multi Plugin",
    version: "1.0.0",
    author: "Acme",
    description: "Importer, feed, widget, and connector",
    capabilities: ["layout", "importer", "market_feed", "connector"],
    permissions: {
      readScopes: ["wallets:read"],
      networkDomains: ["api.allowed.example"],
      secrets: [{ key: "token", label: "API Token" }],
    },
  },
  layout: {
    id: "custom-layout",
    name: "Custom Layout",
    widgets: [{ id: "wallet-count", title: "Wallets" }],
  },
  workerCode: `
    register({
      importer: async (req) => ({
        rows: [
          { date: "2026-04-01", description: "Coffee " + req.filename, signedMinorAmount: -45000, reference: "REF-1" }
        ],
        warnings: ["parsed via plugin"]
      }),
      market_feed: async (req) => ({
        quotes: req.requests.map((r) => ({
          key: r.key,
          symbol: r.symbol,
          assetClass: r.assetClass,
          quoteCurrency: r.quoteCurrency,
          price: 16500,
          priceInBase: 16500
        }))
      }),
      widget: async (payload) => ({
        title: "Wallet Count",
        kind: "kpi",
        value: String(Object.keys(payload.snapshotSlice).join(","))
      }),
      connector: async (req, ctx) => {
        const token = await ctx.getSecret("token");
        return {
          ok: true,
          summary: "keys=" + Object.keys(req.snapshotSlice).join(",") + ";token=" + token,
          proposedImportRows: [
            { date: "2026-04-02", description: "Pulled Tx", signedMinorAmount: 100000 }
          ]
        };
      }
    });
  `,
};

describe("pluginHost (device-local registry, Safe Mode, and extension seams)", () => {
  it("stores plugins and secrets strictly in localConfig with 0 crdt_oplog rows and enforces Safe Mode & readScopes", async () => {
    const db = createInMemoryDatabase();
    const { root, styles } = createFakeRoot();
    const themeHost = createThemeHost(() => root);
    const host = createPluginHost({
      db,
      themeHost,
      transport: createNodeWorkerTransport(),
      httpFetch: vi.fn(),
    });

    // Install disabled by default, then enable
    const installedTheme = await host.installPluginBundle(themeBundle);
    expect(installedTheme.enabled).toBe(false);
    await host.enablePlugin(themeBundle.manifest.id);
    await host.setActiveThemePlugin(themeBundle.manifest.id);
    expect(styles.get("--background")).toBe("#fafafa");

    await host.installPluginBundle(workerBundle, { kind: "file" }, { enabled: true });
    await host.savePluginSecret(workerBundle.manifest.id, "token", "abc-123");

    // Importer proposal converts into StatementRow[] compatible with dedupeRows()
    const imported = await host.runImporterPlugin(workerBundle.manifest.id, {
      filename: "stmt.csv",
      content: "raw",
    });
    expect(imported.rows).toHaveLength(1);
    const deduped = await dedupeRows(imported.rows, "w-cash");
    expect(deduped[0].status).toBe("NEW");

    // Market feed provider adapts cleanly into core-engine syncMarketPrices
    const providers = await host.buildPluginMarketProviders();
    expect(providers).toHaveLength(1);
    const marketRes = await syncMarketPrices(
      [{ key: "FX:USD/IDR", symbol: "USD", domain: "FX", quoteCurrency: "IDR", assetClass: "FIAT" }],
      [],
      {
        fetch: vi.fn(),
        enabledProviders: [],
        extraProviders: providers,
      },
    );
    expect(marketRes.prices[0].price).toBe(16500);
    expect(marketRes.prices[0].providerId).toBe("plugin:acme.multi-plugin");

    // Widget and connector receive ONLY authorized readScopes ("wallets"), never undeclared tables
    const fullSnap = { wallets: [{ id: "w1" }], transactions: [{ id: "t1" }], debts: [{ id: "d1" }] };
    const widgetSpec = await host.runWidgetPlugin(workerBundle.manifest.id, "wallet-count", fullSnap);
    expect(widgetSpec.value).toBe("wallets");

    const connRes = await host.runConnectorPlugin(workerBundle.manifest.id, "pull", fullSnap);
    expect(connRes.ok).toBe(true);
    expect(connRes.summary).toBe("keys=wallets;token=abc-123");
    expect(connRes.normalizedImportRows).toHaveLength(1);

    // Safe Mode immediately unloads theme and blocks execution while keeping installed plugins
    await host.setSafeMode(true);
    expect(styles.has("--background")).toBe(false);
    expect((await host.listInstalled()).length).toBe(2);
    await expect(host.runWidgetPlugin(workerBundle.manifest.id, "wallet-count", fullSnap)).rejects.toThrow(/Safe Mode/i);
    expect(await host.buildPluginMarketProviders()).toEqual([]);

    // Zero crdt_oplog rows emitted for all plugin operations & secrets
    const oplog = await db.crdtOplog.list();
    expect(oplog).toHaveLength(0);
  });
});
