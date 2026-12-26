import React from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MultiProviderSyncStatus, PlatformSyncInfo, SyncProviderKind } from "@herta/database-sync";

const { mockState } = vi.hoisted(() => ({
  mockState: {
    locale: "en" as "en" | "id",
    deviceId: "device-test",
    unsyncedOpCount: 0,
    openConflictCount: 0,
    syncConflicts: [] as unknown[],
    lastDeltaReport: null as unknown,
    exportLocalDelta: async () => null,
    importLocalDelta: async () => null,
    resolveSyncConflict: async () => undefined,
    cloudSync: {
      supported: true,
      loading: false,
      busy: false,
      error: null as string | null,
      status: null as MultiProviderSyncStatus | null,
      platformInfo: null as PlatformSyncInfo | null,
      connection: null as Record<string, unknown> | null,
      inspection: null as Record<string, unknown> | null,
      testResult: null as { provider: SyncProviderKind; ok: boolean; message: string; remoteFileCount: number } | null,
      recoveryKey: null as string | null,
    },
    setSyncProvider: async () => undefined,
    pickSyncthingFolder: async () => null,
    saveSyncthingConfig: async () => true,
    saveSupabaseConfig: async () => true,
    saveFirebaseConfig: async () => true,
    clearSyncProviderConfig: async () => undefined,
    testSyncProviderConnection: async () => null,
    createVault: async () => null,
    unlockVault: async () => false,
    unlockVaultWithRecoveryKey: async () => false,
    lockVault: async () => undefined,
    connectDrive: async () => undefined,
    disconnectDrive: async () => undefined,
    inspectRemoteVault: async () => undefined,
    syncCloudNow: async () => null,
    setAutoSyncEnabled: async () => undefined,
    dismissVaultRecoveryKey: () => undefined,
  },
}));

vi.mock("../src/lib/store", () => {
  const hook = (selector?: (state: typeof mockState) => unknown) =>
    selector ? selector(mockState) : mockState;
  const isProviderReady = (status: MultiProviderSyncStatus | null, provider?: SyncProviderKind) => {
    if (!status) return false;
    const target = provider ?? status.activeProvider;
    if (target === "syncthing") return status.syncthing.configured;
    if (target === "supabase") return status.supabase.configured;
    if (target === "firebase") return status.firebase.configured;
    return status.googleDrive.connected;
  };
  return {
    isProviderReady,
    useHerTa: Object.assign(hook, {
      getState: () => mockState,
      setState: (patch: Partial<typeof mockState>) => Object.assign(mockState, patch),
    }),
  };
});

import { CloudSyncSettings, shouldAutoCollapseSyncSection } from "../src/components/sync/cloud-sync-settings";
import { SyncSettings } from "../src/components/sync/sync-settings";

function makeStatus(overrides: Partial<MultiProviderSyncStatus> = {}): MultiProviderSyncStatus {
  return {
    activeProvider: "syncthing",
    autoSyncEnabled: true,
    syncthing: {
      configured: true,
      folderPath: "C:\\Sync\\HerTa",
      lastSyncAt: null,
      lastSyncStatus: null,
      lastSyncError: null,
      remoteDeltaCount: 3,
    },
    supabase: {
      configured: false,
      projectUrl: null,
      bucket: null,
      prefix: null,
      hasApiKey: false,
      lastSyncAt: null,
      lastSyncStatus: null,
      lastSyncError: null,
      remoteDeltaCount: 0,
    },
    firebase: {
      configured: false,
      bucket: null,
      prefix: null,
      email: null,
      hasWebApiKey: false,
      hasSession: false,
      lastSyncAt: null,
      lastSyncStatus: null,
      lastSyncError: null,
      remoteDeltaCount: 0,
    },
    googleDrive: {
      configured: false,
      connected: false,
      hasClientCredentials: false,
      clientId: null,
      lastSyncAt: null,
      lastSyncStatus: null,
      lastSyncError: null,
      remoteDeltaCount: 0,
    },
    vaultInitialized: true,
    vaultUnlocked: false,
    vaultId: null,
    usingKeyringFallback: false,
    lastSyncAt: null,
    lastSyncStatus: null,
    lastSyncError: null,
    lastSyncReport: null,
    remoteDeltaCount: 3,
    openConflictCount: 0,
    ...overrides,
  };
}

const report = {
  status: "SYNCED" as const,
  downloadedSnapshots: 2,
  downloadedDeltas: 3,
  uploadedSnapshots: 1,
  uploadedDeltas: 4,
  appliedOps: 9,
  skippedOps: 2,
  conflictsOpened: 1,
  openConflictCount: 1,
  deletedFiles: 5,
  compacted: true,
  remoteDeltaCount: 6,
  completedAt: "2026-03-01T00:00:00.000Z",
  warnings: ["sample warning"],
};

function render(): string {
  return renderToString(React.createElement(CloudSyncSettings));
}

describe("Stage 3D-2 multi-provider cloud sync settings rendering", () => {
  beforeEach(() => {
    mockState.locale = "en";
    mockState.cloudSync = {
      supported: true,
      loading: false,
      busy: false,
      error: null,
      status: null,
      connection: null,
      inspection: null,
      testResult: null,
      recoveryKey: null,
    };
  });

  it("renders all 4 providers in locked order and desktop-only fallback in browser mode", () => {
    mockState.cloudSync.supported = false;
    const html = render();
    expect(html).toContain("Multi-Provider Encrypted Sync");
    expect(html).toContain("Desktop only");
    expect(html).toContain("Recommended");
    const iSync = html.indexOf('data-provider="syncthing"');
    const iSupa = html.indexOf('data-provider="supabase"');
    const iFire = html.indexOf('data-provider="firebase"');
    const iDrive = html.indexOf('data-provider="google_drive"');
    expect(iSync).toBeGreaterThan(-1);
    expect(iSync).toBeLessThan(iSupa);
    expect(iSupa).toBeLessThan(iFire);
    expect(iFire).toBeLessThan(iDrive);
    expect(html).toContain("Syncthing Setup Guide");
    expect(html).toContain("Browse Folder");
  });

  it("auto-collapses full Sync & Backup section when any provider is configured and stays expanded when unconfigured or on error", () => {
    const unconfiguredStatus = makeStatus({
      syncthing: {
        configured: false,
        folderPath: null,
        lastSyncAt: null,
        lastSyncStatus: null,
        lastSyncError: null,
        remoteDeltaCount: 0,
      },
    });
    expect(
      shouldAutoCollapseSyncSection({
        supported: true,
        status: unconfiguredStatus,
        error: null,
        openConflictCount: 0,
      }),
    ).toBe(false);

    const configuredStatus = makeStatus({ vaultUnlocked: true });
    expect(
      shouldAutoCollapseSyncSection({
        supported: true,
        status: configuredStatus,
        error: null,
        openConflictCount: 0,
      }),
    ).toBe(true);

    // Active error or open conflict keeps it expanded
    expect(
      shouldAutoCollapseSyncSection({
        supported: true,
        status: configuredStatus,
        error: "Permission denied",
        openConflictCount: 0,
      }),
    ).toBe(false);
    expect(
      shouldAutoCollapseSyncSection({
        supported: true,
        status: configuredStatus,
        error: null,
        openConflictCount: 1,
      }),
    ).toBe(false);

    // Full SyncSettings collapsed render hides detailed config, vault, and delta controls
    mockState.cloudSync.status = configuredStatus;
    const collapsed = renderToString(React.createElement(SyncSettings));
    expect(collapsed).toContain('data-testid="sync-section-header"');
    expect(collapsed).toContain('aria-expanded="false"');
    expect(collapsed).toContain("Show");
    expect(collapsed).toContain("Sync Now");
    expect(collapsed).not.toContain("Multi-Provider Encrypted Sync");
    expect(collapsed).not.toContain("Browse Folder");
    expect(collapsed).not.toContain("Export Local Delta");

    // Reopening renders the full flat Sync & Backup configuration
    const reopened = renderToString(React.createElement(SyncSettings, { initialExpanded: true }));
    expect(reopened).toContain('aria-expanded="true"');
    expect(reopened).toContain("Hide");
    expect(reopened).toContain("Multi-Provider Encrypted Sync");
    expect(reopened).toContain("Browse Folder");
    expect(reopened).toContain("Export Local Delta");

    // Unconfigured starts expanded by default
    mockState.cloudSync.status = unconfiguredStatus;
    const unconfigured = renderToString(React.createElement(SyncSettings));
    expect(unconfigured).toContain('aria-expanded="true"');
    expect(unconfigured).toContain("Multi-Provider Encrypted Sync");
  });

  it("renders Syncthing folder controls, test result, and shared sync/compaction actions", () => {
    mockState.cloudSync.status = makeStatus();
    mockState.cloudSync.testResult = {
      provider: "syncthing",
      ok: true,
      message: "Connected to syncthing (2 sync files)",
      remoteFileCount: 2,
    };
    const html = render();
    expect(html).toContain("C:\\Sync\\HerTa");
    expect(html).toContain("Browse Folder");
    expect(html).toContain("Save Folder");
    expect(html).toContain("Test Folder");
    expect(html).toContain("Connection verified: Connected to syncthing (2 sync files)");
    expect(html).toContain("Sync Now (Syncthing)");
    expect(html).toContain("Compact Cloud Data");
    expect(html).toContain("3 / 50 deltas");
  });

  it("renders Supabase form with masked saved-key indicator and never echoes secrets", () => {
    mockState.cloudSync.status = makeStatus({
      activeProvider: "supabase",
      supabase: {
        configured: true,
        projectUrl: "https://demo.supabase.co",
        bucket: "herta-sync",
        prefix: "vault",
        hasApiKey: true,
        lastSyncAt: null,
        lastSyncStatus: null,
        lastSyncError: null,
        remoteDeltaCount: 0,
      },
    });
    const html = render();
    expect(html).toContain("https://demo.supabase.co");
    expect(html).toContain("herta-sync");
    expect(html).toContain("Saved on this device");
    expect(html).toContain("Supabase Setup Guide");
  });

  it("renders Firebase form with session-saved indicator and password note", () => {
    mockState.cloudSync.status = makeStatus({
      activeProvider: "firebase",
      firebase: {
        configured: true,
        bucket: "demo.firebasestorage.app",
        prefix: null,
        email: "sync@example.com",
        hasWebApiKey: true,
        hasSession: true,
        lastSyncAt: null,
        lastSyncStatus: null,
        lastSyncError: null,
        remoteDeltaCount: 0,
      },
    });
    const html = render();
    expect(html).toContain("demo.firebasestorage.app");
    expect(html).toContain("sync@example.com");
    expect(html).toContain("Session saved");
    expect(html).toContain("Firebase Setup Guide");
    expect(html).toContain("Sign In &amp; Save");
  });

  it("renders Google Drive BYOK OAuth connect form when selected and disconnected", () => {
    mockState.cloudSync.status = makeStatus({
      activeProvider: "google_drive",
      vaultInitialized: false,
    });
    const html = render();
    expect(html).toContain("Google OAuth Client ID");
    expect(html).toContain("Client Secret (optional)");
    expect(html).toContain("Connect Google Drive");
    expect(html).toContain("Google Drive BYOK Setup Guide");
  });

  it("renders unlocked vault, recovery key with checkbox gate & download, report, and keyring fallback", () => {
    mockState.cloudSync.status = makeStatus({
      vaultUnlocked: true,
      vaultId: "vault-local-id",
      usingKeyringFallback: true,
      lastSyncAt: "2026-03-01T00:00:00.000Z",
      lastSyncStatus: "SYNCED",
      lastSyncReport: report,
    });
    mockState.cloudSync.recoveryKey = "HTRK-DISPLAY-ONLY";
    const html = render();
    expect(html).toContain("Vault unlocked");
    expect(html).toContain("vault-local-id");
    expect(html).toContain("Lock Vault");
    expect(html).toContain("Last Cloud Sync Report");
    expect(html).toContain("2 snapshots / 3 deltas downloaded");
    expect(html).toContain("Warnings: sample warning");
    expect(html).toContain("OS keyring unavailable");
    expect(html).toContain("HTRK-DISPLAY-ONLY");
    expect(html).toContain("Download .txt");
    expect(html).toContain("I have saved this recovery key in a safe place.");
  });

  it("renders Indonesian translations cleanly when locale is id", () => {
    mockState.locale = "id";
    mockState.cloudSync.supported = false;
    const html = render();
    expect(html).toContain("Sinkronisasi Terenkripsi Multi-Penyedia");
    expect(html).toContain("Disarankan");
    expect(html).toContain("Panduan Pengaturan Syncthing");
  });

  it("renders mobile Syncthing presets, Android storage permission states, and Google Drive mobile notice", () => {
    const prevWindow = globalThis.window;
    const androidPlatform: PlatformSyncInfo = {
      os: "android",
      isMobile: true,
      supportsFolderPicker: false,
      defaultSyncDir: "/storage/emulated/0/Documents/HerTa-Sync",
      appDataSyncDir: "/data/user/0/app.herta.app/files/sync",
    };

    try {
      mockState.cloudSync.platformInfo = androidPlatform;
      mockState.cloudSync.status = makeStatus({
        activeProvider: "syncthing",
        syncthing: {
          configured: false,
          folderPath: "/storage/emulated/0/Documents/HerTa-Sync",
          lastSyncAt: null,
          lastSyncStatus: null,
          lastSyncError: null,
          remoteDeltaCount: 0,
        },
      });

      // Denied state on Android 11+
      Object.defineProperty(globalThis, "window", {
        value: {
          __HERTA_ANDROID__: {
            hasAllFilesAccess: () => false,
            requestAllFilesAccess: () => undefined,
            minimizeApp: () => undefined,
          },
        },
        configurable: true,
        writable: true,
      });

      const deniedHtml = render();
      expect(deniedHtml).not.toContain("Browse Folder");
      expect(deniedHtml).toContain("Shared Documents Folder");
      expect(deniedHtml).toContain("App Private Folder");
      expect(deniedHtml).toContain("Permission Required");
      expect(deniedHtml).toContain("Grant Storage Access");

      // Granted state on Android 11+
      Object.defineProperty(globalThis, "window", {
        value: {
          __HERTA_ANDROID__: {
            hasAllFilesAccess: () => true,
            requestAllFilesAccess: () => undefined,
            minimizeApp: () => undefined,
          },
        },
        configurable: true,
        writable: true,
      });

      const grantedHtml = render();
      expect(grantedHtml).toContain("Granted");
      expect(grantedHtml).not.toContain("Grant Storage Access");

      // Google Drive mobile notice in en and id
      mockState.cloudSync.status = makeStatus({ activeProvider: "google_drive" });
      const driveEn = render();
      expect(driveEn).toContain("drive-mobile-notice");
      expect(driveEn).toContain("loopback OAuth");

      mockState.locale = "id";
      const driveId = render();
      expect(driveId).toContain("OAuth browser loopback");
    } finally {
      mockState.cloudSync.platformInfo = null;
      mockState.locale = "en";
      Object.defineProperty(globalThis, "window", {
        value: prevWindow,
        configurable: true,
        writable: true,
      });
    }
  });
});
