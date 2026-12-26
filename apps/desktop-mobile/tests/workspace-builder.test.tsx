import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildCleanSnapshot } from "@herta/core-engine";
import { createInMemoryDatabase, type HerTaDatabase } from "@herta/database-sync";
import { REFERENCE_WEBHOOK_CONNECTOR, createNodeWorkerTransport } from "@herta/plugin-sdk";
import { hydrateHerTaStore, useHerTa } from "@/lib/store";
import {
  DEFAULT_DESKTOP_LAYOUT,
  DEFAULT_MOBILE_LAYOUT,
  isCardDisabledByFeature,
  listAvailablePluginWidgets,
  resolveWorkspaceLayout,
} from "@/lib/workspace-layout";
import { DeclarativeWidgetSpecView } from "@/components/dashboard/declarative-widget-card";

describe("Modular Dashboard Workspace Builder & Feature Gating (Stage 4C)", () => {
  let db: HerTaDatabase;

  beforeEach(async () => {
    db = createInMemoryDatabase({ seed: buildCleanSnapshot(), deviceId: "dev-ws" });
    await hydrateHerTaStore(db, undefined, {
      transport: createNodeWorkerTransport(),
      httpFetch: vi.fn(),
    });
  });

  it("toggleWorkspaceCard, moveWorkspaceCard, applyPluginLayoutPreset, and resetWorkspaceLayout persist to CRDT appSettings", async () => {
    const oplogBefore = (await db.crdtOplog.list()).length;

    await useHerTa.getState().toggleWorkspaceCard("desktop", "upcoming_bills", false);
    expect(useHerTa.getState().desktopLayout?.find((c) => c.id === "upcoming_bills")?.visible).toBe(false);

    await useHerTa.getState().moveWorkspaceCard("desktop", "net_worth_chart", "up");
    expect(useHerTa.getState().desktopLayout?.[0].id).toBe("net_worth_chart");

    // Emit CRDT oplog rows on appSettings
    const oplogAfter = await db.crdtOplog.list();
    expect(oplogAfter.length).toBeGreaterThan(oplogBefore);
    expect(oplogAfter.some((op) => op.tableName === "appSettings" || op.tableName === "app_settings")).toBe(true);

    // Apply layout preset from enabled Reference Webhook Connector
    await useHerTa
      .getState()
      .confirmInstallPlugin(REFERENCE_WEBHOOK_CONNECTOR, { kind: "builtin" }, true);
    await useHerTa.getState().applyPluginLayoutPreset(REFERENCE_WEBHOOK_CONNECTOR.manifest.id);
    expect(
      useHerTa
        .getState()
        .desktopLayout?.some((c) => c.id === "plugin:herta.ref.webhook-connector:net_worth_pulse"),
    ).toBe(true);

    // Reset restores clean default layout
    await useHerTa.getState().resetWorkspaceLayout("desktop");
    expect(useHerTa.getState().desktopLayout).toEqual(DEFAULT_DESKTOP_LAYOUT);
  });

  it("silently skips uninstalled synced plugin widgets while preserving them in persisted layout and hides widgets in Safe Mode", () => {
    const saved = [
      ...DEFAULT_DESKTOP_LAYOUT,
      { id: "plugin:other.dev:ghost", visible: true, span: "half" as const, column: "aside" as const },
      { id: "plugin:herta.ref.webhook-connector:net_worth_pulse", visible: true, span: "half" as const, column: "aside" as const },
    ];
    const installed = [
      {
        id: REFERENCE_WEBHOOK_CONNECTOR.manifest.id,
        enabled: true,
        installedAt: "2026-12-20T00:00:00.000Z",
        source: { kind: "builtin" as const },
        bundle: REFERENCE_WEBHOOK_CONNECTOR,
      },
    ];
    const allFeatures = { strictZeroBudgeting: true, investments: true, debtPayoff: true, healthCheckup: true };

    const normalAvail = listAvailablePluginWidgets(installed, false);
    const normalRes = resolveWorkspaceLayout(saved, DEFAULT_DESKTOP_LAYOUT, normalAvail, allFeatures);
    // Ghost widget preserved in storage, skipped from rendered list
    expect(normalRes.persisted.some((c) => c.id === "plugin:other.dev:ghost")).toBe(true);
    expect(normalRes.rendered.some((c) => c.id === "plugin:other.dev:ghost")).toBe(false);
    // Installed widget rendered when Safe Mode is OFF
    expect(normalRes.rendered.some((c) => c.id === "plugin:herta.ref.webhook-connector:net_worth_pulse")).toBe(true);

    // Safe Mode hides ALL plugin widgets without deleting them from persisted layout
    const safeAvail = listAvailablePluginWidgets(installed, true);
    const safeRes = resolveWorkspaceLayout(saved, DEFAULT_DESKTOP_LAYOUT, safeAvail, allFeatures);
    expect(safeRes.persisted.some((c) => c.id === "plugin:herta.ref.webhook-connector:net_worth_pulse")).toBe(true);
    expect(safeRes.rendered.some((c) => c.id === "plugin:herta.ref.webhook-connector:net_worth_pulse")).toBe(false);
  });

  it("gates dashboard cards when investments or healthCheckup features are toggled off and restores when re-enabled", () => {
    const offFeatures = { strictZeroBudgeting: true, investments: false, debtPayoff: false, healthCheckup: false };
    expect(isCardDisabledByFeature("asset_allocation", offFeatures)).toBe(true);
    expect(isCardDisabledByFeature("health_score", offFeatures)).toBe(true);

    const desktopOff = resolveWorkspaceLayout(DEFAULT_DESKTOP_LAYOUT, DEFAULT_DESKTOP_LAYOUT, [], offFeatures);
    expect(desktopOff.rendered.some((c) => c.id === "asset_allocation")).toBe(false);

    const mobileOff = resolveWorkspaceLayout(DEFAULT_MOBILE_LAYOUT, DEFAULT_MOBILE_LAYOUT, [], offFeatures);
    expect(mobileOff.rendered.some((c) => c.id === "health_score")).toBe(false);

    const onFeatures = { strictZeroBudgeting: true, investments: true, debtPayoff: true, healthCheckup: true };
    const desktopOn = resolveWorkspaceLayout(DEFAULT_DESKTOP_LAYOUT, DEFAULT_DESKTOP_LAYOUT, [], onFeatures);
    expect(desktopOn.rendered.some((c) => c.id === "asset_allocation")).toBe(true);
  });

  it("renders all 4 DeclarativeWidgetSpec kinds safely in monochrome without raw HTML execution", () => {
    const kpiHtml = renderToStaticMarkup(
      <DeclarativeWidgetSpecView
        pluginName="Pulse"
        spec={{ title: "Cash Runway", kind: "kpi", value: "8.5 mo", delta: "+0.5 mo", footerNote: "Escaped <b>tag</b>" }}
      />,
    );
    expect(kpiHtml).toContain("Cash Runway");
    expect(kpiHtml).toContain("8.5 mo");
    expect(kpiHtml).toContain("&lt;b&gt;tag&lt;/b&gt;");

    const listHtml = renderToStaticMarkup(
      <DeclarativeWidgetSpecView
        pluginName="Pulse"
        spec={{ title: "Top Envelopes", kind: "list", items: [{ label: "Groceries", value: "Rp 1,2M", hint: "60%" }] }}
      />,
    );
    expect(listHtml).toContain("Groceries");

    const progressHtml = renderToStaticMarkup(
      <DeclarativeWidgetSpecView
        pluginName="Pulse"
        spec={{ title: "Goal", kind: "progress", value: "50%", items: [{ label: "Emergency", value: "50%", progressPct: 50 }] }}
      />,
    );
    expect(progressHtml).toContain("Emergency");

    const sparkHtml = renderToStaticMarkup(
      <DeclarativeWidgetSpecView
        pluginName="Pulse"
        spec={{
          title: "Trend",
          kind: "sparkline",
          series: [
            { label: "Oct", value: 10 },
            { label: "Nov", value: 20 },
            { label: "Dec", value: 30 },
          ],
        }}
      />,
    );
    expect(sparkHtml).toContain("<polyline");
    expect(sparkHtml).toContain("Dec");
  });
});
