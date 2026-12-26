/**
 * Device-local Plugin Registry & Host Bridge (Stage 4A).
 *
 * All plugin bundles, Safe Mode state, active theme selection, and secrets are strictly
 * DEVICE_LOCAL (`db.localConfig` + Tauri `SecretStore`) and NEVER enter CRDT tables or `crdt_oplog`.
 */
import {
  normalizeDescription,
  type AssetClass,
  type CurrencyCode,
  type MarketDomain,
  type ParsedQuote,
  type ProviderDefinition,
} from "@herta/core-engine";
import type { HerTaDatabase } from "@herta/database-sync";
import type { StatementRow } from "@herta/importers-feeds";
import {
  PluginSandboxHost,
  createBlobWorkerTransport,
  filterSnapshotByReadScopes,
  validateDeclarativeWidgetSpec,
  validateImportProposal,
  validatePluginBundle,
  type DeclarativeWidgetSpec,
  type HostHttpFetchFn,
  type PluginBundle,
  type PluginConnectorAction,
  type PluginConnectorResponse,
  type PluginImportProposalRow,
  type PluginImporterRequest,
  type PluginMarketFeedRequest,
  type PluginMarketFeedResponse,
  type PluginWorkerTransport,
} from "@herta/plugin-sdk";
import { isTauriRuntime } from "./market-transport";
import {
  pluginHttpFetchBridge,
  tauriPluginDeleteSecret,
  tauriPluginLoadSecret,
  tauriPluginSaveSecret,
} from "./sqlite-transport";
import { themeHost as defaultThemeHost, type ThemeHost } from "./theme-host";

export const PLUGINS_REGISTRY_KEY = "plugins_registry";
export const PLUGINS_SAFE_MODE_KEY = "plugins_safe_mode";
export const PLUGINS_ACTIVE_THEME_KEY = "plugins_active_theme";
const LOCAL_SECRET_KEY_PREFIX = "plugin_secret_local:";

export interface PluginInstallSource {
  kind: "file" | "url" | "builtin";
  location?: string;
}

export interface InstalledPluginRecord {
  id: string;
  enabled: boolean;
  installedAt: string;
  source: PluginInstallSource;
  bundle: PluginBundle;
}

export interface PluginSecretBackend {
  save(pluginId: string, key: string, value: string): Promise<void>;
  load(pluginId: string, key: string): Promise<string | null>;
  remove(pluginId: string, key: string): Promise<void>;
}

export interface PluginHostOptions {
  db: HerTaDatabase;
  themeHost?: ThemeHost;
  transport?: PluginWorkerTransport;
  httpFetch?: HostHttpFetchFn;
  secretBackend?: PluginSecretBackend;
  defaultTimeoutMs?: number;
}

async function readLocalConfigJson<T>(db: HerTaDatabase, key: string, fallback: T): Promise<T> {
  const entry = await db.localConfig.get(key);
  if (!entry?.valueJson) return fallback;
  try {
    return JSON.parse(entry.valueJson) as T;
  } catch {
    return fallback;
  }
}

async function writeLocalConfigJson(db: HerTaDatabase, key: string, value: unknown): Promise<void> {
  await db.localConfig.upsert({
    key,
    valueJson: JSON.stringify(value),
    updatedAt: new Date().toISOString(),
  });
}

function createDefaultSecretBackend(db: HerTaDatabase): PluginSecretBackend {
  return {
    async save(pluginId, key, value) {
      if (isTauriRuntime()) {
        await tauriPluginSaveSecret(pluginId, key, value);
        return;
      }
      await writeLocalConfigJson(db, `${LOCAL_SECRET_KEY_PREFIX}${pluginId}:${key}`, value);
    },
    async load(pluginId, key) {
      if (isTauriRuntime()) {
        return tauriPluginLoadSecret(pluginId, key);
      }
      return readLocalConfigJson<string | null>(db, `${LOCAL_SECRET_KEY_PREFIX}${pluginId}:${key}`, null);
    },
    async remove(pluginId, key) {
      if (isTauriRuntime()) {
        await tauriPluginDeleteSecret(pluginId, key);
        return;
      }
      await db.localConfig.remove(`${LOCAL_SECRET_KEY_PREFIX}${pluginId}:${key}`);
    },
  };
}

function toStatementRows(rows: PluginImportProposalRow[]): StatementRow[] {
  return rows.map((row, idx) => ({
    rowIndex: idx + 1,
    date: row.date,
    description: row.description,
    normalizedDescription: normalizeDescription(row.description),
    signedMinorAmount: Math.round(row.signedMinorAmount),
    ...(row.reference ? { reference: row.reference } : {}),
    ...(row.balanceMinorAmount !== undefined ? { balanceMinorAmount: Math.round(row.balanceMinorAmount) } : {}),
  }));
}

export function createPluginHost(options: PluginHostOptions) {
  const db = options.db;
  const themeHost = options.themeHost ?? defaultThemeHost;
  const transport = options.transport ?? createBlobWorkerTransport();
  const httpFetch = options.httpFetch ?? pluginHttpFetchBridge;
  const secretBackend = options.secretBackend ?? createDefaultSecretBackend(db);
  const sandboxes = new Map<string, PluginSandboxHost>();

  const loadRegistry = async (): Promise<InstalledPluginRecord[]> => {
    const raw = await readLocalConfigJson<unknown>(db, PLUGINS_REGISTRY_KEY, []);
    return Array.isArray(raw) ? (raw as InstalledPluginRecord[]) : [];
  };

  const saveRegistry = async (records: InstalledPluginRecord[]): Promise<void> => {
    await writeLocalConfigJson(db, PLUGINS_REGISTRY_KEY, records);
  };

  const getSafeMode = async (): Promise<boolean> => {
    const raw = await readLocalConfigJson<unknown>(db, PLUGINS_SAFE_MODE_KEY, false);
    return raw === true;
  };

  const terminateSandbox = (id: string) => {
    const existing = sandboxes.get(id);
    if (existing) {
      existing.terminateAll();
      sandboxes.delete(id);
    }
  };

  const terminateAllSandboxes = () => {
    for (const host of sandboxes.values()) {
      host.terminateAll();
    }
    sandboxes.clear();
  };

  const getEnabledRecord = async (id: string): Promise<InstalledPluginRecord> => {
    if (await getSafeMode()) {
      throw new Error("Plugin execution is disabled while Safe Mode is active");
    }
    const records = await loadRegistry();
    const found = records.find((r) => r.id === id);
    if (!found) throw new Error(`Plugin "${id}" is not installed`);
    if (!found.enabled) throw new Error(`Plugin "${id}" is disabled`);
    return found;
  };

  const sandboxFor = (record: InstalledPluginRecord): PluginSandboxHost => {
    let host = sandboxes.get(record.id);
    if (!host) {
      host = new PluginSandboxHost({
        bundle: record.bundle,
        transport,
        hostHttpFetch: httpFetch,
        getSecret: (key) => secretBackend.load(record.id, key),
        defaultTimeoutMs: options.defaultTimeoutMs,
      });
      sandboxes.set(record.id, host);
    }
    return host;
  };

  const getActiveThemePluginId = async (): Promise<string | null> => {
    const raw = await readLocalConfigJson<unknown>(db, PLUGINS_ACTIVE_THEME_KEY, null);
    return typeof raw === "string" && raw.trim() ? raw : null;
  };

  const syncActiveTheme = async (): Promise<void> => {
    if (await getSafeMode()) {
      themeHost.clearTheme();
      return;
    }
    const activeId = await getActiveThemePluginId();
    if (!activeId) {
      themeHost.clearTheme();
      return;
    }
    const records = await loadRegistry();
    const record = records.find((r) => r.id === activeId && r.enabled && r.bundle.theme);
    if (!record?.bundle.theme) {
      themeHost.clearTheme();
      return;
    }
    themeHost.applyTheme(record.bundle.theme);
  };

  return {
    listInstalled: loadRegistry,
    getSafeMode,
    getActiveThemePluginId,

    async setSafeMode(enabled: boolean): Promise<void> {
      await writeLocalConfigJson(db, PLUGINS_SAFE_MODE_KEY, enabled);
      if (enabled) {
        terminateAllSandboxes();
        themeHost.clearTheme();
      } else {
        await syncActiveTheme();
      }
    },

    async installPluginBundle(
      rawBundle: unknown,
      source: PluginInstallSource = { kind: "file" },
      opts?: { enabled?: boolean },
    ): Promise<InstalledPluginRecord> {
      const validated = validatePluginBundle(rawBundle);
      if (!validated.ok) {
        const msg = validated.issues.map((i) => `${i.path}: ${i.message}`).join("; ");
        throw new Error(`Invalid plugin bundle: ${msg}`);
      }
      const bundle = validated.value;
      const records = await loadRegistry();
      const record: InstalledPluginRecord = {
        id: bundle.manifest.id,
        enabled: opts?.enabled ?? false,
        installedAt: new Date().toISOString(),
        source,
        bundle,
      };
      const next = [...records.filter((r) => r.id !== record.id), record];
      terminateSandbox(record.id);
      await saveRegistry(next);
      return record;
    },

    async enablePlugin(id: string): Promise<InstalledPluginRecord> {
      const records = await loadRegistry();
      const idx = records.findIndex((r) => r.id === id);
      if (idx < 0) throw new Error(`Plugin "${id}" is not installed`);
      const updated = { ...records[idx], enabled: true };
      const next = [...records];
      next[idx] = updated;
      await saveRegistry(next);
      await syncActiveTheme();
      return updated;
    },

    async disablePlugin(id: string): Promise<InstalledPluginRecord> {
      const records = await loadRegistry();
      const idx = records.findIndex((r) => r.id === id);
      if (idx < 0) throw new Error(`Plugin "${id}" is not installed`);
      const updated = { ...records[idx], enabled: false };
      const next = [...records];
      next[idx] = updated;
      terminateSandbox(id);
      await saveRegistry(next);
      const activeThemeId = await getActiveThemePluginId();
      if (activeThemeId === id) {
        themeHost.clearTheme();
      }
      return updated;
    },

    async uninstallPlugin(id: string): Promise<void> {
      const records = await loadRegistry();
      const target = records.find((r) => r.id === id);
      terminateSandbox(id);
      if (target) {
        for (const secret of target.bundle.manifest.permissions.secrets ?? []) {
          await secretBackend.remove(id, secret.key);
        }
      }
      await saveRegistry(records.filter((r) => r.id !== id));
      const activeThemeId = await getActiveThemePluginId();
      if (activeThemeId === id) {
        await writeLocalConfigJson(db, PLUGINS_ACTIVE_THEME_KEY, null);
        themeHost.clearTheme();
      }
    },

    async setActiveThemePlugin(id: string | null): Promise<void> {
      if (id === null) {
        await writeLocalConfigJson(db, PLUGINS_ACTIVE_THEME_KEY, null);
        themeHost.clearTheme();
        return;
      }
      const records = await loadRegistry();
      const record = records.find((r) => r.id === id);
      if (!record || !record.bundle.theme) {
        throw new Error(`Theme plugin "${id}" is not installed`);
      }
      await writeLocalConfigJson(db, PLUGINS_ACTIVE_THEME_KEY, id);
      await syncActiveTheme();
    },

    async savePluginSecret(pluginId: string, key: string, value: string): Promise<void> {
      const records = await loadRegistry();
      const record = records.find((r) => r.id === pluginId);
      if (!record) throw new Error(`Plugin "${pluginId}" is not installed`);
      const declared = (record.bundle.manifest.permissions.secrets ?? []).some((s) => s.key === key);
      if (!declared) throw new Error(`Secret "${key}" is not declared in plugin "${pluginId}" manifest`);
      await secretBackend.save(pluginId, key, value);
    },

    async loadPluginSecret(pluginId: string, key: string): Promise<string | null> {
      const records = await loadRegistry();
      const record = records.find((r) => r.id === pluginId);
      if (!record) throw new Error(`Plugin "${pluginId}" is not installed`);
      const declared = (record.bundle.manifest.permissions.secrets ?? []).some((s) => s.key === key);
      if (!declared) throw new Error(`Secret "${key}" is not declared in plugin "${pluginId}" manifest`);
      return secretBackend.load(pluginId, key);
    },

    async deletePluginSecret(pluginId: string, key: string): Promise<void> {
      await secretBackend.remove(pluginId, key);
    },

    async runImporterPlugin(
      id: string,
      input: PluginImporterRequest,
    ): Promise<{ rows: StatementRow[]; warnings: string[] }> {
      const record = await getEnabledRecord(id);
      if (!record.bundle.manifest.capabilities.includes("importer")) {
        throw new Error(`Plugin "${id}" does not declare "importer" capability`);
      }
      const raw = await sandboxFor(record).invoke("importer", input);
      const validated = validateImportProposal(raw);
      if (!validated.ok) {
        const msg = validated.issues.map((i) => `${i.path}: ${i.message}`).join("; ");
        throw new Error(`Invalid importer proposal from "${id}": ${msg}`);
      }
      return {
        rows: toStatementRows(validated.value.rows),
        warnings: validated.value.warnings ?? [],
      };
    },

    async buildPluginMarketProviders(): Promise<ProviderDefinition[]> {
      if (await getSafeMode()) return [];
      const records = await loadRegistry();
      const enabledFeeds = records.filter(
        (r) => r.enabled && r.bundle.manifest.capabilities.includes("market_feed") && r.bundle.workerCode,
      );
      return enabledFeeds.map((record): ProviderDefinition => ({
        id: `plugin:${record.id}`,
        tier: 2,
        label: record.bundle.manifest.name,
        domains: ["FX", "CRYPTO", "STOCK", "GOLD"] as MarketDomain[],
        requiresKey: false,
        buildCalls: () => [],
        execute: async (ctx) => {
          if (await getSafeMode()) return [];
          const domain = ctx.requests[0]?.domain;
          if (!domain) return [];
          const request: PluginMarketFeedRequest = {
            domain,
            requests: ctx.requests.map((r) => ({
              key: r.key,
              symbol: r.symbol,
              assetClass: r.assetClass ?? "FIAT",
              quoteCurrency: r.quoteCurrency,
            })),
            baseCurrency: "IDR",
          };
          const response = await sandboxFor(record).invoke<PluginMarketFeedResponse>("market_feed", request);
          if (!response || !Array.isArray(response.quotes)) return [];
          const quotes: ParsedQuote[] = [];
          for (const q of response.quotes) {
            if (
              !q ||
              typeof q.key !== "string" ||
              typeof q.symbol !== "string" ||
              typeof q.price !== "number" ||
              !Number.isFinite(q.price) ||
              q.price <= 0
            ) {
              continue;
            }
            quotes.push({
              key: q.key,
              symbol: q.symbol,
              assetClass: q.assetClass as AssetClass,
              quoteCurrency: q.quoteCurrency as CurrencyCode,
              price: q.price,
              ...(typeof q.priceInBase === "number" && Number.isFinite(q.priceInBase) && q.priceInBase > 0
                ? { priceInBase: q.priceInBase }
                : {}),
              fetchedAt: typeof q.fetchedAt === "string" && q.fetchedAt ? q.fetchedAt : ctx.fetchedAt,
            });
          }
          return quotes;
        },
      }));
    },

    async runWidgetPlugin(
      id: string,
      widgetId: string,
      fullSnapshot: Record<string, unknown>,
    ): Promise<DeclarativeWidgetSpec> {
      const record = await getEnabledRecord(id);
      if (!record.bundle.manifest.capabilities.includes("layout")) {
        throw new Error(`Plugin "${id}" does not declare "layout" capability`);
      }
      const snapshotSlice = filterSnapshotByReadScopes(
        fullSnapshot,
        record.bundle.manifest.permissions.readScopes,
      );
      const raw = await sandboxFor(record).invoke("widget", { widgetId, snapshotSlice });
      const validated = validateDeclarativeWidgetSpec(raw);
      if (!validated.ok) {
        const msg = validated.issues.map((i) => `${i.path}: ${i.message}`).join("; ");
        throw new Error(`Invalid widget spec from "${id}": ${msg}`);
      }
      return validated.value;
    },

    async runConnectorPlugin(
      id: string,
      action: PluginConnectorAction,
      fullSnapshot: Record<string, unknown>,
      params?: Record<string, unknown>,
    ): Promise<PluginConnectorResponse & { normalizedImportRows?: StatementRow[] }> {
      const record = await getEnabledRecord(id);
      if (!record.bundle.manifest.capabilities.includes("connector")) {
        throw new Error(`Plugin "${id}" does not declare "connector" capability`);
      }
      const snapshotSlice = filterSnapshotByReadScopes(
        fullSnapshot,
        record.bundle.manifest.permissions.readScopes,
      );
      const res = await sandboxFor(record).invoke<PluginConnectorResponse>(
        "connector",
        { action, snapshotSlice, ...(params ? { params } : {}) },
        { timeoutMs: 15_000 },
      );
      if (!res || typeof res.ok !== "boolean" || typeof res.summary !== "string") {
        throw new Error(`Invalid connector response from "${id}"`);
      }
      let normalizedImportRows: StatementRow[] | undefined;
      if (res.proposedImportRows) {
        const validated = validateImportProposal({ rows: res.proposedImportRows });
        if (!validated.ok) {
          const msg = validated.issues.map((i) => `${i.path}: ${i.message}`).join("; ");
          throw new Error(`Invalid connector proposedImportRows from "${id}": ${msg}`);
        }
        normalizedImportRows = toStatementRows(validated.value.rows);
      }
      return { ...res, ...(normalizedImportRows ? { normalizedImportRows } : {}) };
    },

    terminateAll: terminateAllSandboxes,
  };
}
