import React from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncConflict } from "@herta/core-engine";

const { mockState } = vi.hoisted(() => ({
  mockState: {
    locale: "en",
    themeMode: "light",
    baseCurrency: "IDR",
    displayCurrency: "IDR",
    numberTemplate: "id-dot-comma",
    prices: [],
    dock: [
      { id: "history", pinned: true },
      { id: "stats", pinned: true },
      { id: "quick-add", pinned: true },
      { id: "invest", pinned: true },
      { id: "settings", pinned: true },
    ],
    deviceId: "device-test",
    unsyncedOpCount: 0,
    openConflictCount: 0,
    syncConflicts: [] as SyncConflict[],
    lastDeltaReport: null as null | Record<string, unknown>,
    cloudSync: {
      supported: false,
      loading: false,
      busy: false,
      error: null as string | null,
      connection: null as Record<string, unknown> | null,
      inspection: null as Record<string, unknown> | null,
      recoveryKey: null as string | null,
    },
    exportLocalDelta: async () => null,
    importLocalDelta: async () => null,
    resolveSyncConflict: async () => undefined,
    refreshCloudStatus: async () => undefined,
    createVault: async () => null,
    unlockVault: async () => false,
    unlockVaultWithRecoveryKey: async () => false,
    lockVault: async () => undefined,
    connectDrive: async () => undefined,
    disconnectDrive: async () => undefined,
    inspectRemoteVault: async () => undefined,
    syncCloudNow: async () => null,
    setDriveAutoSync: async () => undefined,
    dismissVaultRecoveryKey: () => undefined,
    setThemeMode: async () => undefined,
    setBaseCurrency: async () => undefined,
    setDisplayCurrency: async () => undefined,
    setNumberTemplate: async () => undefined,
    toggleDockPin: async () => undefined,
  },
}));

vi.mock("../src/lib/store", () => {
  const hook = (selector?: (state: typeof mockState) => unknown) =>
    selector ? selector(mockState) : mockState;
  return {
    useHerTa: Object.assign(hook, {
      getState: () => mockState,
      setState: (patch: Partial<typeof mockState>) => Object.assign(mockState, patch),
    }),
    isDockItemLocked: () => true,
  };
});

import { CurrencyFormatProvider } from "../src/lib/currency-format";
import { TooltipProvider } from "../src/components/ui/tooltip";
import { SyncSettings } from "../src/components/sync/sync-settings";
import { Sidebar } from "../src/components/layout/sidebar";
import { MobileSettings } from "../src/components/mobile/mobile-settings";

const openConflict: SyncConflict = {
  id: "conflict-1",
  entityType: "RECORD",
  tableName: "category_groups",
  recordId: "grp-essential",
  localHlc: "2026-02-01T00:00:00.000Z-000002-device-test",
  remoteHlc: "2026-03-01T00:00:00.000Z-000001-device-B",
  remoteDeviceId: "device-B",
  localPayloadJson: JSON.stringify({ id: "grp-essential", name: "Local Name" }),
  remotePayloadJson: JSON.stringify({ id: "grp-essential", name: "Remote Name" }),
  status: "OPEN",
  createdAt: "2026-03-01T00:00:00.000Z",
  resolvedAt: null,
};

function render(node: React.ReactElement): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToString(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          CurrencyFormatProvider,
          null,
          React.createElement(TooltipProvider, null, node),
        ),
      ),
    ),
  );
}

describe("Stage 3B-2 sync settings UI rendering", () => {
  beforeEach(() => {
    mockState.deviceId = "device-test";
    mockState.unsyncedOpCount = 0;
    mockState.openConflictCount = 0;
    mockState.syncConflicts = [];
    mockState.lastDeltaReport = null;
    mockState.cloudSync = {
      supported: false,
      loading: false,
      busy: false,
      error: null,
      connection: null,
      inspection: null,
      recoveryKey: null,
    };
  });

  it("renders the empty conflict inbox and local-first encryption note", () => {
    const html = render(React.createElement(SyncSettings));
    expect(html).toContain("Local Sync Status");
    expect(html).toContain("device-test");
    expect(html).toContain("No conflicts in this view.");
    expect(html).toContain("encrypts snapshots and deltas locally");
    expect(html).not.toContain("Keep This Device");
  });

  it("renders side-by-side conflict diffs and resolution actions", () => {
    mockState.openConflictCount = 1;
    mockState.syncConflicts = [openConflict];
    const html = render(React.createElement(SyncSettings));
    expect(html).toContain("Conflict Inbox");
    expect(html).toContain("Field");
    expect(html).toContain("This Device");
    expect(html).toContain("Other Device");
    expect(html).toContain("Local Name");
    expect(html).toContain("Remote Name");
    expect(html).toContain("device-B");
    expect(html).toContain("Keep This Device");
    expect(html).toContain("Use Other Device");
  });

  it("shows the conflict badge and banner only when open conflicts exist", () => {
    const cleanSidebar = render(React.createElement(Sidebar));
    expect(cleanSidebar).not.toContain("open sync conflicts need review");
    const cleanMobile = render(React.createElement(MobileSettings));
    expect(cleanMobile).not.toContain("open sync conflicts need review");
    expect(cleanMobile).toContain("Sync &amp; Backup");

    mockState.openConflictCount = 1;
    mockState.syncConflicts = [openConflict];
    const sidebar = render(React.createElement(Sidebar));
    expect(sidebar).toContain("1 open sync conflicts need review.");
    const mobile = render(React.createElement(MobileSettings));
    expect(mobile).toContain("1 open sync conflicts need review.");
    expect(mobile).toContain('href="#sync-conflict-inbox"');
    expect(mobile).toContain("Sync &amp; Backup");
  });
});
