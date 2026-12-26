/**
 * Tauri bridge to the local rusqlite engine (app_data_dir/herta.db).
 * Only invoked in Tauri runtime; browser mode never calls these commands.
 */
import { invoke } from "@tauri-apps/api/core";
import {
  isUrlAllowedByManifest,
  type PluginHttpFetchRequest,
  type PluginHttpFetchResponse,
} from "@herta/plugin-sdk";
import { isTauriRuntime } from "./market-transport";
import type {
  ApplyDeltaReport,
  ApplySnapshotReport,
  CloudSyncReport,
  DbMutation,
  DriveConnectionStatus,
  EncryptedDeltaExport,
  EncryptedEnvelope,
  EncryptedSnapshotExport,
  FirebaseConfigInput,
  MultiProviderSyncStatus,
  MultiProviderSyncTransport,
  PlatformSyncInfo,
  ProviderConnectionTestResult,
  RemoteVaultInspection,
  SqliteSnapshotPayload,
  SqliteTransport,
  SupabaseConfigInput,
  SyncConflict,
  SyncDeltaPacket,
  SyncProviderKind,
  VaultCreateResult,
  VaultHeader,
  VaultStatus,
} from "@herta/database-sync";

export function createTauriSqliteTransport(): MultiProviderSyncTransport {
  const transport: SqliteTransport = {
    loadSnapshot: () => invoke<SqliteSnapshotPayload>("db_load_snapshot"),
    commitBatch: async (mutations: DbMutation[]) => {
      await invoke<void>("db_commit_batch", { mutations });
    },
    resetAll: async (seedMutations: DbMutation[]) => {
      await invoke<void>("db_reset_all", { seedMutations });
    },
    exportDelta: (markSynced) =>
      invoke<SyncDeltaPacket | null>("db_export_delta", { markSynced }),
    markOpsSynced: (opIds) => invoke<number>("db_mark_ops_synced", { opIds }),
    applyDelta: (packet) => invoke<ApplyDeltaReport>("db_apply_delta", { packet }),
    listConflicts: (status) =>
      invoke<SyncConflict[]>("db_list_conflicts", { status: status ?? null }),
    resolveConflict: (conflictId, choice) =>
      invoke<SyncConflict>("db_resolve_conflict", { conflictId, choice }),
  };
  return {
    ...transport,
    vaultStatus: () => invoke<VaultStatus>("vault_status"),
    vaultCreate: (passphrase) => invoke<VaultCreateResult>("vault_create", { passphrase }),
    vaultUnlockPassphrase: (passphrase, header: VaultHeader | null = null) =>
      invoke<VaultStatus>("vault_unlock_passphrase", { passphrase, header }),
    vaultUnlockRecoveryKey: (recoveryKey, header: VaultHeader | null = null) =>
      invoke<VaultStatus>("vault_unlock_recovery_key", { recoveryKey, header }),
    vaultLock: () => invoke<VaultStatus>("vault_lock"),
    exportEncryptedDelta: (markSynced) =>
      invoke<EncryptedDeltaExport | null>("db_export_encrypted_delta", { markSynced }),
    applyEncryptedDelta: (envelope: EncryptedEnvelope) =>
      invoke<ApplyDeltaReport>("db_apply_encrypted_delta", { envelope }),
    exportEncryptedSnapshot: () =>
      invoke<EncryptedSnapshotExport>("db_export_encrypted_snapshot"),
    applyEncryptedSnapshot: (envelope: EncryptedEnvelope) =>
      invoke<ApplySnapshotReport>("db_apply_encrypted_snapshot", { envelope }),
    driveConnectionStatus: () => invoke<DriveConnectionStatus>("drive_connection_status"),
    driveOAuthConnect: (clientId, clientSecret = null) =>
      invoke<DriveConnectionStatus>("drive_oauth_connect", { clientId, clientSecret }),
    driveDisconnect: () => invoke<DriveConnectionStatus>("drive_disconnect"),
    driveInspectRemoteVault: () => invoke<RemoteVaultInspection>("drive_inspect_remote_vault"),
    driveSyncNow: () => invoke<CloudSyncReport>("drive_sync_now"),
    driveSetAutoSync: (enabled) =>
      invoke<DriveConnectionStatus>("drive_set_auto_sync", { enabled }),
    syncPickFolder: () => invoke<string | null>("sync_pick_folder"),
    syncPlatformInfo: () => invoke<PlatformSyncInfo>("sync_platform_info"),
    syncGetStatus: () => invoke<MultiProviderSyncStatus>("sync_get_status"),
    syncSetProvider: (provider: SyncProviderKind) =>
      invoke<MultiProviderSyncStatus>("sync_set_provider", { provider }),
    syncSaveSyncthingConfig: (folderPath: string) =>
      invoke<MultiProviderSyncStatus>("sync_save_syncthing_config", { folderPath }),
    syncSaveSupabaseConfig: (input: SupabaseConfigInput) =>
      invoke<MultiProviderSyncStatus>("sync_save_supabase_config", {
        projectUrl: input.projectUrl,
        bucket: input.bucket,
        prefix: input.prefix ?? null,
        apiKey: input.apiKey ?? null,
      }),
    syncSaveFirebaseConfig: (input: FirebaseConfigInput) =>
      invoke<MultiProviderSyncStatus>("sync_save_firebase_config", {
        bucket: input.bucket,
        prefix: input.prefix ?? null,
        webApiKey: input.webApiKey ?? null,
        email: input.email,
        password: input.password ?? null,
      }),
    syncClearProviderConfig: (provider: SyncProviderKind) =>
      invoke<MultiProviderSyncStatus>("sync_clear_provider_config", { provider }),
    syncTestProviderConnection: (provider = null) =>
      invoke<ProviderConnectionTestResult>("sync_test_provider_connection", { provider }),
    syncInspectRemoteVault: (provider = null) =>
      invoke<RemoteVaultInspection>("sync_inspect_remote_vault", { provider }),
    syncRunNow: (forceCompact = false) =>
      invoke<CloudSyncReport>("sync_run_now", { forceCompact }),
  };
}

const DEFAULT_PLUGIN_HTTP_MAX_BYTES = 1024 * 1024;
const DEFAULT_PLUGIN_HTTP_TIMEOUT_MS = 10_000;

/**
 * Host Bridge outbound HTTP transport for plugins.
 * Uses Rust `plugin_http_fetch` (reqwest + SSRF/domain guard) in Tauri, and falls back to
 * browser `fetch()` with manifest domain validation + timeout + byte cap outside Tauri.
 */
export async function pluginHttpFetchBridge(
  request: PluginHttpFetchRequest,
  allowedDomains: readonly string[],
  maxBytes = DEFAULT_PLUGIN_HTTP_MAX_BYTES,
): Promise<PluginHttpFetchResponse> {
  if (!isUrlAllowedByManifest(request.url, allowedDomains)) {
    throw new Error(`URL "${request.url}" is not allowed by plugin manifest networkDomains`);
  }
  const method = (request.method ?? "GET").toUpperCase();
  const timeoutMs = Math.min(15_000, Math.max(500, request.timeoutMs ?? DEFAULT_PLUGIN_HTTP_TIMEOUT_MS));

  if (isTauriRuntime()) {
    return invoke<PluginHttpFetchResponse>("plugin_http_fetch", {
      request: {
        url: request.url,
        method,
        headers: request.headers ?? null,
        body: request.body ?? null,
        allowedDomains: [...allowedDomains],
        timeoutMs,
        maxBytes,
      },
    });
  }

  const signal = typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(timeoutMs) : undefined;
  const response = await globalThis.fetch(request.url, {
    method,
    headers: request.headers,
    body: request.body,
    redirect: "error",
    signal,
  });
  const buf = new Uint8Array(await response.arrayBuffer());
  if (buf.byteLength > maxBytes) {
    throw new Error(`Plugin HTTP response exceeded maximum allowed size of ${maxBytes} bytes`);
  }
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  return {
    ok: response.ok,
    status: response.status,
    headers,
    body: new TextDecoder().decode(buf),
  };
}

export async function tauriPluginSaveSecret(pluginId: string, key: string, value: string): Promise<void> {
  await invoke<void>("plugin_save_secret", { pluginId, key, value });
}

export async function tauriPluginLoadSecret(pluginId: string, key: string): Promise<string | null> {
  return invoke<string | null>("plugin_load_secret", { pluginId, key });
}

export async function tauriPluginDeleteSecret(pluginId: string, key: string): Promise<void> {
  await invoke<void>("plugin_delete_secret", { pluginId, key });
}
