import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCleanSnapshot } from "@herta/core-engine";
import {
  createInMemoryDatabase,
  type CloudSyncReport,
  type DriveConnectionStatus,
  type FirebaseConfigInput,
  type HerTaDatabase,
  type MultiProviderSyncStatus,
  type MultiProviderSyncTransport,
  type ProviderConnectionTestResult,
  type RemoteVaultInspection,
  type SupabaseConfigInput,
  type SyncProviderKind,
  type VaultCreateResult,
  type VaultHeader,
  type VaultStatus,
} from "@herta/database-sync";
import { hydrateHerTaStore, startCloudAutoSyncScheduler, useHerTa } from "../src/lib/store";

const fixedNow = () => new Date("2026-02-01T00:00:00.000Z");

function makeStatus(overrides: Partial<MultiProviderSyncStatus> = {}): MultiProviderSyncStatus {
  return {
    activeProvider: "syncthing",
    autoSyncEnabled: false,
    syncthing: {
      configured: false,
      folderPath: null,
      lastSyncAt: null,
      lastSyncStatus: null,
      lastSyncError: null,
      remoteDeltaCount: 0,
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
    vaultInitialized: false,
    vaultUnlocked: false,
    vaultId: null,
    usingKeyringFallback: false,
    lastSyncAt: null,
    lastSyncStatus: null,
    lastSyncError: null,
    lastSyncReport: null,
    remoteDeltaCount: 0,
    openConflictCount: 0,
    ...overrides,
  };
}

function vaultStatus(overrides: Partial<VaultStatus> = {}): VaultStatus {
  return {
    initialized: true,
    unlocked: true,
    vaultId: "vault-test",
    usingKeyringFallback: false,
    ...overrides,
  };
}

function header(vaultId = "vault-remote"): VaultHeader {
  return {
    format_version: 1,
    vault_id: vaultId,
    kdf: {
      algorithm: "argon2id",
      salt_b64: "c2FsdA==",
      mem_kib: 19456,
      iterations: 2,
      parallelism: 1,
    },
    wrapped_dek_nonce_b64: "bm9uY2U=",
    wrapped_dek_ct_b64: "Y3Q=",
    key_check_nonce_b64: "bm9uY2U=",
    key_check_ct_b64: "Y3Q=",
    created_at: "2026-02-01T00:00:00.000Z",
  };
}

function syncReport(overrides: Partial<CloudSyncReport> = {}): CloudSyncReport {
  return {
    status: "SYNCED",
    remoteHeader: null,
    downloadedSnapshots: 1,
    downloadedDeltas: 2,
    uploadedSnapshots: 1,
    uploadedDeltas: 1,
    appliedOps: 4,
    skippedOps: 1,
    conflictsOpened: 0,
    openConflictCount: 0,
    deletedFiles: 2,
    compacted: true,
    remoteDeltaCount: 3,
    completedAt: "2026-03-01T00:00:00.000Z",
    warnings: [],
    ...overrides,
  };
}

function driveConnOf(status: MultiProviderSyncStatus): DriveConnectionStatus {
  return {
    connected: status.googleDrive.connected,
    hasClientCredentials: status.googleDrive.hasClientCredentials,
    clientId: status.googleDrive.clientId,
    autoSyncEnabled: status.autoSyncEnabled,
    lastSyncAt: status.lastSyncAt,
    lastSyncStatus: status.lastSyncStatus,
    lastSyncError: status.lastSyncError,
    lastSyncReport: status.lastSyncReport,
    remoteDeltaCount: status.remoteDeltaCount,
    vaultInitialized: status.vaultInitialized,
    vaultUnlocked: status.vaultUnlocked,
    vaultId: status.vaultId,
    usingKeyringFallback: status.usingKeyringFallback,
  };
}

interface FakeSyncOptions {
  initial?: MultiProviderSyncStatus;
  sync?: CloudSyncReport;
  syncError?: Error;
  pickedFolder?: string | null;
}

function fakeTransport(options: FakeSyncOptions = {}) {
  let status = makeStatus(options.initial);
  const calls: string[] = [];
  const unlockHeaders: Array<VaultHeader | null | undefined> = [];

  const transport = {
    syncGetStatus: async (): Promise<MultiProviderSyncStatus> => {
      calls.push("status");
      return structuredClone(status);
    },
    syncSetProvider: async (provider: SyncProviderKind): Promise<MultiProviderSyncStatus> => {
      calls.push(`setProvider:${provider}`);
      status = { ...status, activeProvider: provider };
      return structuredClone(status);
    },
    syncPickFolder: async (): Promise<string | null> => {
      calls.push("pickFolder");
      return options.pickedFolder ?? "/Users/test/Syncthing/HerTa";
    },
    syncSaveSyncthingConfig: async (folderPath: string): Promise<MultiProviderSyncStatus> => {
      calls.push(`saveSyncthing:${folderPath}`);
      status = {
        ...status,
        syncthing: { ...status.syncthing, configured: true, folderPath },
      };
      return structuredClone(status);
    },
    syncSaveSupabaseConfig: async (input: SupabaseConfigInput): Promise<MultiProviderSyncStatus> => {
      calls.push(`saveSupabase:${input.projectUrl}:${input.bucket}`);
      status = {
        ...status,
        supabase: {
          ...status.supabase,
          configured: true,
          projectUrl: input.projectUrl,
          bucket: input.bucket,
          prefix: input.prefix ?? null,
          hasApiKey: Boolean(input.apiKey || status.supabase.hasApiKey),
        },
      };
      return structuredClone(status);
    },
    syncSaveFirebaseConfig: async (input: FirebaseConfigInput): Promise<MultiProviderSyncStatus> => {
      calls.push(`saveFirebase:${input.bucket}:${input.email}`);
      status = {
        ...status,
        firebase: {
          ...status.firebase,
          configured: true,
          bucket: input.bucket,
          prefix: input.prefix ?? null,
          email: input.email,
          hasWebApiKey: true,
          hasSession: true,
        },
      };
      return structuredClone(status);
    },
    syncClearProviderConfig: async (provider: SyncProviderKind): Promise<MultiProviderSyncStatus> => {
      calls.push(`clear:${provider}`);
      if (provider === "syncthing") {
        status = { ...status, syncthing: { ...status.syncthing, configured: false, folderPath: null } };
      } else if (provider === "supabase") {
        status = {
          ...status,
          supabase: {
            ...status.supabase,
            configured: false,
            projectUrl: null,
            bucket: null,
            prefix: null,
            hasApiKey: false,
          },
        };
      } else if (provider === "firebase") {
        status = {
          ...status,
          firebase: {
            ...status.firebase,
            configured: false,
            bucket: null,
            prefix: null,
            email: null,
            hasWebApiKey: false,
            hasSession: false,
          },
        };
      }
      return structuredClone(status);
    },
    syncTestProviderConnection: async (
      provider?: SyncProviderKind | null,
    ): Promise<ProviderConnectionTestResult> => {
      const target = provider ?? status.activeProvider;
      calls.push(`test:${target}`);
      return {
        provider: target,
        ok: true,
        message: `Connected to ${target} (2 sync files)`,
        remoteFileCount: 2,
      };
    },
    syncInspectRemoteVault: async (
      provider?: SyncProviderKind | null,
    ): Promise<RemoteVaultInspection> => {
      calls.push(`inspect:${provider ?? status.activeProvider}`);
      return {
        connected: true,
        remoteHeader: header("vault-remote"),
        snapshotCount: 2,
        deltaCount: 5,
        latestSnapshotName: "snapshot_remote.herta.enc",
      };
    },
    syncRunNow: async (forceCompact = false): Promise<CloudSyncReport> => {
      calls.push(`sync:${status.activeProvider}:${forceCompact}`);
      if (options.syncError) throw options.syncError;
      const report = options.sync ?? syncReport();
      status = {
        ...status,
        lastSyncAt: report.completedAt,
        lastSyncStatus: report.status,
        lastSyncError: null,
        lastSyncReport: report,
        remoteDeltaCount: report.remoteDeltaCount,
      };
      return report;
    },
    driveConnectionStatus: async () => driveConnOf(status),
    driveOAuthConnect: async (clientId: string, clientSecret?: string | null) => {
      calls.push(`connect:${clientId}:${clientSecret ?? ""}`);
      status = {
        ...status,
        googleDrive: {
          ...status.googleDrive,
          configured: true,
          connected: true,
          hasClientCredentials: true,
          clientId,
        },
      };
      return driveConnOf(status);
    },
    driveDisconnect: async () => {
      calls.push("disconnect");
      status = {
        ...status,
        autoSyncEnabled: false,
        googleDrive: {
          ...status.googleDrive,
          configured: false,
          connected: false,
          hasClientCredentials: false,
          clientId: null,
        },
      };
      return driveConnOf(status);
    },
    driveInspectRemoteVault: async () => ({
      connected: status.googleDrive.connected,
      remoteHeader: header("vault-remote"),
      snapshotCount: 2,
      deltaCount: 5,
      latestSnapshotName: "snapshot_remote.herta.enc",
    }),
    driveSyncNow: async () => transport.syncRunNow(false),
    driveSetAutoSync: async (enabled: boolean) => {
      calls.push(`autoSync:${enabled}`);
      status = { ...status, autoSyncEnabled: enabled };
      return driveConnOf(status);
    },
    vaultCreate: async (passphrase: string): Promise<VaultCreateResult> => {
      calls.push(`vaultCreate:${passphrase}`);
      const nextStatus = vaultStatus();
      status = {
        ...status,
        vaultInitialized: true,
        vaultUnlocked: true,
        vaultId: nextStatus.vaultId,
        usingKeyringFallback: nextStatus.usingKeyringFallback,
      };
      return { status: nextStatus, recoveryKey: "HTRK-TEST-RECOVERY", header: header() };
    },
    vaultUnlockPassphrase: async (
      passphrase: string,
      remoteHeader: VaultHeader | null = null,
    ): Promise<VaultStatus> => {
      calls.push(`vaultUnlockPassphrase:${passphrase}`);
      unlockHeaders.push(remoteHeader);
      const nextStatus = vaultStatus({ vaultId: remoteHeader?.vault_id ?? "vault-local" });
      status = {
        ...status,
        vaultInitialized: true,
        vaultUnlocked: true,
        vaultId: nextStatus.vaultId,
      };
      return nextStatus;
    },
    vaultUnlockRecoveryKey: async (
      recoveryKey: string,
      remoteHeader: VaultHeader | null = null,
    ): Promise<VaultStatus> => {
      calls.push(`vaultUnlockRecoveryKey:${recoveryKey}`);
      unlockHeaders.push(remoteHeader);
      const nextStatus = vaultStatus({ vaultId: remoteHeader?.vault_id ?? "vault-local" });
      status = {
        ...status,
        vaultInitialized: true,
        vaultUnlocked: true,
        vaultId: nextStatus.vaultId,
      };
      return nextStatus;
    },
    vaultLock: async (): Promise<VaultStatus> => {
      calls.push("vaultLock");
      const nextStatus = vaultStatus({ unlocked: false });
      status = { ...status, vaultUnlocked: false };
      return nextStatus;
    },
    vaultStatus: async () => vaultStatus(),
    exportEncryptedDelta: async () => null,
    applyEncryptedDelta: async () => {
      throw new Error("unused");
    },
    exportEncryptedSnapshot: async () => {
      throw new Error("unused");
    },
    applyEncryptedSnapshot: async () => {
      throw new Error("unused");
    },
    exportDelta: async () => null,
    markOpsSynced: async () => 0,
    applyDelta: async () => {
      throw new Error("unused");
    },
    listConflicts: async () => [],
    resolveConflict: async () => {
      throw new Error("unused");
    },
    loadSnapshot: async () => {
      throw new Error("unused");
    },
    commitBatch: async () => {
      throw new Error("unused");
    },
    resetAll: async () => {
      throw new Error("unused");
    },
  };
  return { transport: transport as unknown as MultiProviderSyncTransport, calls, unlockHeaders };
}

function makeDb(): { db: HerTaDatabase & { reloadMirror: () => Promise<void> }; reloads: () => number } {
  const db = createInMemoryDatabase({ seed: buildCleanSnapshot(), deviceId: "device-test", now: fixedNow });
  let reloadCount = 0;
  (db as HerTaDatabase & { reloadMirror: () => Promise<void> }).reloadMirror = async () => {
    reloadCount += 1;
  };
  return { db: db as HerTaDatabase & { reloadMirror: () => Promise<void> }, reloads: () => reloadCount };
}

describe("Stage 3D-2 multi-provider sync store state", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports desktop-only fallback when no sync transport is injected", async () => {
    const { db } = makeDb();
    await hydrateHerTaStore(db);
    let state = useHerTa.getState();
    expect(state.cloudSync.supported).toBe(false);
    expect(state.cloudSync.status).toBeNull();

    expect(await state.pickSyncthingFolder()).toBeNull();
    expect(await state.createVault("secret")).toBeNull();
    expect(await state.syncCloudNow()).toBeNull();
    await state.connectDrive("client-id");
    state = useHerTa.getState();
    expect(state.cloudSync.error).toContain("desktop app");
  });

  it("switches providers in order and saves Syncthing, Supabase, Firebase, and Drive configs", async () => {
    const { db } = makeDb();
    const fake = fakeTransport({ pickedFolder: "/sync/herta-shared" });
    await hydrateHerTaStore(db, fake.transport);

    expect(useHerTa.getState().cloudSync.status?.activeProvider).toBe("syncthing");

    const picked = await useHerTa.getState().pickSyncthingFolder();
    expect(picked).toBe("/sync/herta-shared");
    expect(await useHerTa.getState().saveSyncthingConfig(picked!)).toBe(true);
    expect(useHerTa.getState().cloudSync.status?.syncthing.configured).toBe(true);
    expect(useHerTa.getState().cloudSync.status?.syncthing.folderPath).toBe("/sync/herta-shared");

    const testRes = await useHerTa.getState().testSyncProviderConnection("syncthing");
    expect(testRes?.ok).toBe(true);
    expect(useHerTa.getState().cloudSync.testResult?.provider).toBe("syncthing");

    await useHerTa.getState().setSyncProvider("supabase");
    expect(useHerTa.getState().cloudSync.status?.activeProvider).toBe("supabase");
    expect(
      await useHerTa.getState().saveSupabaseConfig({
        projectUrl: "https://demo.supabase.co",
        bucket: "herta-sync",
        prefix: "vault",
        apiKey: "sb-key-123",
      }),
    ).toBe(true);
    expect(useHerTa.getState().cloudSync.status?.supabase.configured).toBe(true);
    expect(useHerTa.getState().cloudSync.status?.supabase.hasApiKey).toBe(true);

    await useHerTa.getState().setSyncProvider("firebase");
    expect(useHerTa.getState().cloudSync.status?.activeProvider).toBe("firebase");
    expect(
      await useHerTa.getState().saveFirebaseConfig({
        bucket: "demo.firebasestorage.app",
        webApiKey: "AIza-key",
        email: "sync@example.com",
        password: "secret",
      }),
    ).toBe(true);
    expect(useHerTa.getState().cloudSync.status?.firebase.configured).toBe(true);

    await useHerTa.getState().setSyncProvider("google_drive");
    await useHerTa.getState().connectDrive("client-abc", "secret-xyz");
    expect(useHerTa.getState().cloudSync.status?.googleDrive.connected).toBe(true);

    await useHerTa.getState().clearSyncProviderConfig("supabase");
    expect(useHerTa.getState().cloudSync.status?.supabase.configured).toBe(false);
  });

  it("handles vault create, lock, unlock with remote header, recovery unlock, and dismiss", async () => {
    const { db } = makeDb();
    const fake = fakeTransport({
      initial: makeStatus({
        activeProvider: "syncthing",
        syncthing: {
          configured: true,
          folderPath: "/sync/herta",
          lastSyncAt: null,
          lastSyncStatus: null,
          lastSyncError: null,
          remoteDeltaCount: 0,
        },
      }),
    });
    await hydrateHerTaStore(db, fake.transport);

    expect(await useHerTa.getState().createVault("correct horse")).toBe("HTRK-TEST-RECOVERY");
    expect(useHerTa.getState().cloudSync.recoveryKey).toBe("HTRK-TEST-RECOVERY");
    expect(useHerTa.getState().cloudSync.status?.vaultUnlocked).toBe(true);

    useHerTa.getState().dismissVaultRecoveryKey();
    expect(useHerTa.getState().cloudSync.recoveryKey).toBeNull();

    await useHerTa.getState().lockVault();
    expect(useHerTa.getState().cloudSync.status?.vaultUnlocked).toBe(false);

    const remoteHeader = header("vault-remote");
    expect(await useHerTa.getState().unlockVault("open sesame", remoteHeader)).toBe(true);
    expect(fake.unlockHeaders[0]).toBe(remoteHeader);
    expect(await useHerTa.getState().unlockVaultWithRecoveryKey("HTRK-REMOTE", remoteHeader)).toBe(true);
    expect(useHerTa.getState().cloudSync.status?.vaultId).toBe("vault-remote");
  });

  it("syncs active provider, reloads database mirror, and handles errors cleanly", async () => {
    const { db, reloads } = makeDb();
    const report = syncReport({ appliedOps: 7, warnings: ["sample warning"] });
    const fake = fakeTransport({
      initial: makeStatus({
        activeProvider: "syncthing",
        syncthing: {
          configured: true,
          folderPath: "/sync/herta",
          lastSyncAt: null,
          lastSyncStatus: null,
          lastSyncError: null,
          remoteDeltaCount: 4,
        },
        vaultInitialized: true,
        vaultUnlocked: true,
        vaultId: "vault-1",
      }),
      sync: report,
    });
    await hydrateHerTaStore(db, fake.transport);

    const returned = await useHerTa.getState().syncCloudNow(true);
    expect(returned).toEqual(report);
    expect(reloads()).toBe(1);
    expect(fake.calls).toContain("sync:syncthing:true");
    expect(useHerTa.getState().cloudSync.status?.lastSyncReport?.appliedOps).toBe(7);

    const failing = fakeTransport({
      initial: makeStatus({
        activeProvider: "syncthing",
        syncthing: {
          configured: true,
          folderPath: "/sync/herta",
          lastSyncAt: null,
          lastSyncStatus: null,
          lastSyncError: null,
          remoteDeltaCount: 0,
        },
        vaultInitialized: true,
        vaultUnlocked: true,
      }),
      syncError: new Error("Folder not writable"),
    });
    await hydrateHerTaStore(db, failing.transport);
    expect(await useHerTa.getState().syncCloudNow()).toBeNull();
    expect(useHerTa.getState().cloudSync.error).toBe("Folder not writable");
  });

  it("triggers generalized auto-sync for Syncthing when vault is unlocked and skips when locked", async () => {
    vi.useFakeTimers();
    const { db } = makeDb();
    const fake = fakeTransport({
      initial: makeStatus({
        activeProvider: "syncthing",
        autoSyncEnabled: true,
        syncthing: {
          configured: true,
          folderPath: "/sync/herta",
          lastSyncAt: null,
          lastSyncStatus: null,
          lastSyncError: null,
          remoteDeltaCount: 0,
        },
        vaultInitialized: true,
        vaultUnlocked: true,
        vaultId: "vault-1",
      }),
    });
    await hydrateHerTaStore(db, fake.transport);
    const stop = startCloudAutoSyncScheduler();
    try {
      await vi.advanceTimersByTimeAsync(2_000);
      expect(fake.calls.filter((call) => call === "sync:syncthing:false")).toHaveLength(1);
    } finally {
      stop();
    }

    // When vault is locked, auto-sync must skip gracefully
    const lockedFake = fakeTransport({
      initial: makeStatus({
        activeProvider: "syncthing",
        autoSyncEnabled: true,
        syncthing: {
          configured: true,
          folderPath: "/sync/herta",
          lastSyncAt: null,
          lastSyncStatus: null,
          lastSyncError: null,
          remoteDeltaCount: 0,
        },
        vaultInitialized: true,
        vaultUnlocked: false,
        vaultId: "vault-1",
      }),
    });
    await hydrateHerTaStore(db, lockedFake.transport);
    const stopLocked = startCloudAutoSyncScheduler();
    try {
      await vi.advanceTimersByTimeAsync(2_000);
      expect(lockedFake.calls.filter((call) => call.startsWith("sync:"))).toHaveLength(0);
    } finally {
      stopLocked();
    }
  });
});
