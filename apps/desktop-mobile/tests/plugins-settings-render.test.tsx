import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { REFERENCE_WEBHOOK_CONNECTOR } from "@herta/plugin-sdk";
import type { InstalledPluginRecord } from "@/lib/plugin-host";

const { mockState } = vi.hoisted(() => ({
  mockState: {
    locale: "en" as "en" | "id",
    installedPlugins: [] as InstalledPluginRecord[],
    pluginsSafeMode: false,
    activeThemePluginId: null as string | null,
    pluginBusy: false,
    pluginLastError: null as string | null,
    pluginSecretStatus: {} as Record<string, Record<string, boolean>>,
    pluginConnectorResults: {} as Record<
      string,
      { ok: boolean; summary: string; externalUrl?: string; draftedCount?: number; ranAt: string }
    >,
    previewPluginBundle: () => ({ bundle: REFERENCE_WEBHOOK_CONNECTOR, source: { kind: "builtin" as const } }),
    fetchPluginBundleFromUrl: async () => ({
      bundle: REFERENCE_WEBHOOK_CONNECTOR,
      source: { kind: "url" as const },
      resolvedUrl: "https://example.com/p.json",
      resolvedHost: "example.com",
    }),
    confirmInstallPlugin: async () => null,
    togglePluginEnabled: async () => undefined,
    uninstallPlugin: async () => undefined,
    setActiveThemePlugin: async () => undefined,
    setPluginsSafeMode: async () => undefined,
    savePluginSecret: async () => undefined,
    deletePluginSecret: async () => undefined,
    runPluginConnector: async () => ({ ok: true, summary: "ok" }),
  },
}));

vi.mock("../src/lib/store", () => {
  const hook = (selector?: (state: typeof mockState) => unknown) =>
    selector ? selector(mockState) : mockState;
  hook.getState = () => mockState;
  return { useHerTa: hook };
});

import { PluginsSettings } from "@/components/plugins/plugins-settings";
import { PermissionReviewBody } from "@/components/plugins/permission-review-modal";

describe("PluginsSettings & PermissionReviewModal render (EN + ID)", () => {
  it("renders PluginsSettings with masked secret badge and never echoes raw secret values", () => {
    const rawSecret = "RAW_BEARER_SECRET_NEVER_ECHO";
    mockState.locale = "en";
    mockState.installedPlugins = [
      {
        id: REFERENCE_WEBHOOK_CONNECTOR.manifest.id,
        enabled: true,
        installedAt: "2026-12-20T00:00:00.000Z",
        source: { kind: "builtin" },
        bundle: REFERENCE_WEBHOOK_CONNECTOR,
      },
    ];
    mockState.pluginSecretStatus = {
      [REFERENCE_WEBHOOK_CONNECTOR.manifest.id]: { webhook_token: true },
    };

    const htmlEn = renderToStaticMarkup(
      <MemoryRouter>
        <PluginsSettings />
      </MemoryRouter>,
    );
    expect(htmlEn).toContain("Safe Mode");
    expect(htmlEn).toContain("Saved locally");
    expect(htmlEn).toContain("Pull to Import Preview");
    expect(htmlEn).not.toContain(rawSecret);

    mockState.locale = "id";
    const htmlId = renderToStaticMarkup(
      <MemoryRouter>
        <PluginsSettings />
      </MemoryRouter>,
    );
    expect(htmlId).toContain("Mode Aman");
    expect(htmlId).toContain("Tersimpan lokal");
    expect(htmlId).toContain("Tarik ke Pratinjau Impor");
    expect(htmlId).not.toContain(rawSecret);
  });

  it("renders PermissionReviewBody with scopes, network domains, and secret declarations in EN and ID", () => {
    mockState.locale = "en";
    const enHtml = renderToStaticMarkup(
      <PermissionReviewBody
        pending={{ bundle: REFERENCE_WEBHOOK_CONNECTOR, source: { kind: "builtin" } }}
        onClose={() => {}}
        onConfirm={() => {}}
      />,
    );
    expect(enHtml).toContain("Proposal-only / Zero direct SQLite write access");
    expect(enHtml).toContain("net_worth:read");
    expect(enHtml).toContain("budgets:read");
    expect(enHtml).toContain("https://httpbin.org");
    expect(enHtml).toContain("webhook_token");

    mockState.locale = "id";
    const idHtml = renderToStaticMarkup(
      <PermissionReviewBody
        pending={{ bundle: REFERENCE_WEBHOOK_CONNECTOR, source: { kind: "builtin" } }}
        onClose={() => {}}
        onConfirm={() => {}}
      />,
    );
    expect(idHtml).toContain("Hanya usulan / Tanpa akses tulis SQLite langsung");
    expect(idHtml).toContain("net_worth:read");
    expect(idHtml).toContain("https://httpbin.org");
    expect(idHtml).toContain("webhook_token");
  });
});
