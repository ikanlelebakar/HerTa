import { describe, expect, it, vi } from "vitest";
import {
  PluginSandboxHost,
  REFERENCE_EWALLET_IMPORTER,
  REFERENCE_PLUGINS,
  REFERENCE_WEBHOOK_CONNECTOR,
  createNodeWorkerTransport,
  filterSnapshotByReadScopes,
  validateDeclarativeWidgetSpec,
  validateImportProposal,
  validatePluginBundle,
  type PluginConnectorResponse,
} from "../src/index";

describe("Reference Plugins", () => {
  const transport = createNodeWorkerTransport();

  it("all 4 reference plugins pass validatePluginBundle with zero issues", () => {
    expect(REFERENCE_PLUGINS).toHaveLength(4);
    for (const bundle of REFERENCE_PLUGINS) {
      const res = validatePluginBundle(bundle);
      expect(res.ok, `${bundle.manifest.id}: ${JSON.stringify(res.issues)}`).toBe(true);
    }
  });

  it("Reference E-Wallet Importer parses pipe-delimited statements inside sandbox", async () => {
    const host = new PluginSandboxHost({
      bundle: REFERENCE_EWALLET_IMPORTER,
      transport,
      hostHttpFetch: vi.fn(),
      getSecret: vi.fn(),
    });
    const raw = await host.invoke("importer", {
      filename: "ewallet.pipe",
      content: [
        "DATE|MERCHANT|AMOUNT|REF",
        "2026-12-15|Kopi Kenangan|-35000|REF001",
        "2026-12-16|Top Up Salary|1500000|REF002",
      ].join("\n"),
    });
    const validated = validateImportProposal(raw);
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(validated.value.rows).toHaveLength(2);
      expect(validated.value.rows[0]).toEqual({
        date: "2026-12-15",
        description: "Kopi Kenangan",
        signedMinorAmount: -35000,
        reference: "REF001",
      });
    }
  });

  it("Reference Webhook Connector respects readScopes and returns valid connector & widget specs", async () => {
    const host = new PluginSandboxHost({
      bundle: REFERENCE_WEBHOOK_CONNECTOR,
      transport,
      hostHttpFetch: vi.fn(),
      getSecret: vi.fn(async () => null),
    });

    const filtered = filterSnapshotByReadScopes(
      {
        netWorth: { net: 50_000_000 },
        budgets: { readyToAssign: 5_000_000 },
        transactions: [{ id: "secret-tx" }],
        wallets: [{ id: "w1" }],
      },
      REFERENCE_WEBHOOK_CONNECTOR.manifest.permissions.readScopes,
    );
    expect(Object.keys(filtered).sort()).toEqual(["budgets", "netWorth"]);

    const testRes = await host.invoke<PluginConnectorResponse>("connector", {
      action: "test",
      snapshotSlice: filtered,
    });
    expect(testRes.ok).toBe(true);
    expect(testRes.summary).toContain("netWorth");
    expect(testRes.summary).not.toContain("transactions");

    const pullRes = await host.invoke<PluginConnectorResponse>("connector", {
      action: "pull",
      snapshotSlice: filtered,
    });
    expect(pullRes.ok).toBe(true);
    expect(pullRes.proposedImportRows?.length).toBe(2);

    const rawWidget = await host.invoke("widget", {
      widgetId: "net_worth_pulse",
      snapshotSlice: filtered,
    });
    const widgetRes = validateDeclarativeWidgetSpec(rawWidget);
    expect(widgetRes.ok).toBe(true);
    if (widgetRes.ok) {
      expect(widgetRes.value.title).toBe("Net Worth Pulse");
      expect(widgetRes.value.kind).toBe("progress");
      expect(widgetRes.value.items?.[0]?.progressPct).toBe(10);
    }
  });
});
