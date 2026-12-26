import { create } from "zustand";
import { SEED_CATEGORY_ICONS } from "./category-icons";
import { advanceDue, scheduleFrequency } from "./recurring";
import { writeLocalConfig } from "./local-config";
import {
  DEFAULT_MARKET_SETTINGS,
  applyBuybackOverride,
  fxRateToBase,
  loadMarketCache,
  loadMarketSettings,
  ratesFromMarketPrices,
  saveMarketCache,
  saveMarketSettings,
  type MarketSettings,
} from "./market-sync";
import { ibkrHttpTransport, isTauriRuntime, marketFetch, onChainHttpTransport } from "./market-transport";
import {
  DEFAULT_IBKR_CONFIG,
  clearIbkrConfigStorage,
  loadIbkrConfig,
  saveIbkrConfig as saveIbkrConfigStorage,
  type IbkrFlexConfig,
} from "./ibkr-sync";
import { commitIbkrImport, type CommitIbkrImportResult } from "./ibkr-commit";
import {
  clearOnChainStorage,
  loadOnChainCache,
  loadOnChainRpcConfig,
  loadWatchWallets,
  saveOnChainCache,
  saveOnChainRpcConfig,
  saveWatchWallets,
  type OnChainRpcConfig,
} from "./onchain-sync";
import {
  commitOnChainReconciliation,
  type CommitOnChainReconciliationInput,
  type CommitOnChainReconciliationResult,
} from "./onchain-commit";
import {
  createInMemoryDatabase,
  createSqliteDatabase,
  type CloudSyncReport,
  type DriveConnectionStatus,
  type FirebaseConfigInput,
  type HerTaDatabase,
  type MultiProviderSyncStatus,
  type MultiProviderSyncTransport,
  type PlatformSyncInfo,
  type PostingRequest,
  type ProviderConnectionTestResult,
  type RemoteVaultInspection,
  type SqliteHerTaDatabase,
  type SupabaseConfigInput,
  type SyncProviderKind,
  type VaultHeader,
  type VaultStatus,
} from "@herta/database-sync";
import { createTauriSqliteTransport, pluginHttpFetchBridge } from "./sqlite-transport";
import {
  createPluginHost,
  type InstalledPluginRecord,
  type PluginHostOptions,
  type PluginInstallSource,
} from "./plugin-host";
import { themeHost as defaultThemeHost } from "./theme-host";
import {
  isValidAllowedDomain,
  validatePluginBundle,
  type DeclarativeWidgetSpec,
  type PluginBundle,
  type PluginConnectorAction,
  type PluginConnectorResponse,
} from "@herta/plugin-sdk";
import {
  DEFAULT_DESKTOP_LAYOUT,
  DEFAULT_MOBILE_LAYOUT,
  defaultLayoutFor,
  listAvailablePluginWidgets,
  resolveWorkspaceLayout,
  type WorkspaceSurface,
} from "./workspace-layout";
import {
  IBKR_FALLBACK_BASE_URL,
  IBKR_PRIMARY_BASE_URL,
  IbkrFlexConnector,
  IbkrFlexError,
  buildImportedRows,
  categorizeRow,
  dedupeRows,
  isSameChainAddress,
  liveImportHashes,
  mapFlexStatementToPreview,
  parseFlexStatementXml,
  parseStatement,
  redactFlexSecret,
  syncOnChainWallets as syncCoreOnChainWallets,
  validateOnChainAddress,
  validateRpcUrl,
  type ColumnMapping,
  type DateFormat,
  type HttpTransport,
  type IbkrFlexErrorCode,
  type IbkrImportPreview,
  type OnChainId,
  type OnChainSyncError,
  type OnChainWalletSnapshot,
  type WatchTokenConfig,
  type WatchWalletEntry,
} from "@herta/importers-feeds";
import {
  CC_BILL_CATEGORY_ID,
  addMonths,
  averageCost,
  buyCostBasis,
  budgetAllocationId,
  buildCleanSnapshot,
  buildSnapshotIndex,
  cashflowHistory,
  computeBudgetTimeline,
  computeNetWorthNow,
  computePortfolio,
  debtPayoffPlans as defaultPayoffPlans,
  findDuplicateAsset,
  healthCheckupSettings as defaultHealthSettings,
  monthKey,
  normalizeSymbol,
  netWorthHistory,
  planAutoAssign,
  postAssetTrade,
  priceOf,
  roundHalfEven,
  sellAccounting,
  validateMoneyMove,
  validateSellQuantity,
  validateTransfer,
  MONTH,
  type AccountGroup,
  type AppSettings,
  type ApplyDeltaReport,
  type WorkspaceCardPlacement,
  type Asset,
  type AssetClass,
  type AssetLot,
  type AssetTrade,
  type AutoCategorizationRule,
  type BudgetAllocation,
  type Category,
  type CategoryGroup,
  type CurrencyCode,
  type DebtPayoffPlan,
  type DebtProfile,
  type FeatureModules,
  type FinanceSnapshot,
  type HealthCheckupSettings,
  type ImportedRow,
  type Locale,
  type MarketPrice,
  type MarketDomain,
  type ProviderId,
  type SyncConflict,
  type SyncConflictChoice,
  type SyncDeltaPacket,
  type WatchWallet,
  collectPriceRequests,
  isCacheFresh,
  syncMarketPrices as syncCoreMarketPrices,
  testProvider as testCoreProvider,
  type PayoffStrategy,
  type RecurringTemplate,
  type Transaction,
  type TransactionStatus,
  type Wallet,
  type WalletType,
  type DockItem,
} from "@herta/core-engine";

/** Reactive view of the repository snapshot; all writes go through the db. */

let idSeq = 0;
/** Collision-free ids for rapid successive UI mutations (Date.now alone collides). */
const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(++idSeq).toString(36)}`;

const MAX_PINNED_DOCK_ITEMS = 6;
const LOCKED_DOCK_IDS = new Set(["history", "settings"]);

export const isDockItemLocked = (id: string) => LOCKED_DOCK_IDS.has(id);

function withDockPin(dock: DockItem[], id: string, pinned: boolean): DockItem[] {
  const item = dock.find((d) => d.id === id);
  if (!item || item.pinned === pinned) return dock;
  if (!pinned && LOCKED_DOCK_IDS.has(id)) return dock;
  if (pinned && dock.filter((d) => d.pinned).length >= MAX_PINNED_DOCK_ITEMS) return dock;
  return dock.map((d) => (d.id === id ? { ...d, pinned } : d));
}

export interface SettingsAssetClass {
  id: string;
  name: string;
  desc: string;
  icon: string;
  enabled: boolean;
  classes: AssetClass[];
}

const assetClassDefaults: SettingsAssetClass[] = [
  { id: "stocks", name: "Stocks (IDX & US)", desc: "Equities on IDX and US exchanges · IBKR Flex Query sync", icon: "stocks", enabled: true, classes: ["IDX_STOCK", "US_STOCK"] },
  { id: "crypto", name: "Crypto", desc: "On-chain wallets and exchange accounts", icon: "crypto", enabled: true, classes: ["CRYPTO"] },
  { id: "gold", name: "Gold & Metals", desc: "Physical gold by weight (gram) with buyback override · XAU/IDR", icon: "gold", enabled: true, classes: ["GOLD"] },
  { id: "bonds", name: "Bonds & Sukuk", desc: "Government and corporate fixed income", icon: "bonds", enabled: false, classes: [] },
  { id: "funds", name: "Mutual Funds", desc: "Reksa Dana and money market units", icon: "funds", enabled: true, classes: ["MUTUAL_FUND"] },
  { id: "cash", name: "Cash & Deposits", desc: "Savings, checking, and time deposits", icon: "cash", enabled: false, classes: [] },
  { id: "reits", name: "REITs & Property", desc: "Real estate and REIT holdings", icon: "reits", enabled: false, classes: [] },
  { id: "p2p", name: "P2P Lending", desc: "Peer-to-peer lending receivables", icon: "p2p", enabled: false, classes: [] },
  { id: "pension", name: "Pension & Retirement", desc: "Employment and private pension funds", icon: "pension", enabled: false, classes: [] },
  { id: "commodities", name: "Commodities", desc: "Non-gold commodities and futures", icon: "commodities", enabled: false, classes: [] },
  { id: "collections", name: "Collections", desc: "Valuables and collectibles tracked manually", icon: "collections", enabled: false, classes: [] },
];

export type DisplayCurrency = "IDR" | "USD" | "EUR" | "SGD" | "JPY";
export type NumberTemplate = "id-dot-comma" | "us-comma-dot" | "space-comma" | "space-dot";

/** Device-local blobs in db.localConfig. */
const LOCAL_KEYS = {
  ibkr: "ibkr_flex_config",
  market: "market_settings",
  onchainRpc: "onchain_rpc_config",
  onchainCache: "onchain_wallet_cache",
  ui: "ui_preferences",
} as const;

const DEVICE_ID_KEY = "device_id";
const DEVICE_ID_STORAGE_KEY = "herta.device_id";
const APP_SETTINGS_ID = "app-settings";
const DEFAULT_DEVICE_STAMP = "1970-01-01T00:00:00.000Z-000000-bootstrap";

export interface UiPreferences {
  locale: Locale;
  themeMode: "light" | "dark" | "system";
  dock: DockItem[];
  displayCurrency: DisplayCurrency;
  numberTemplate: NumberTemplate;
}

const defaultFeatures: FeatureModules = { strictZeroBudgeting: true, investments: true, debtPayoff: true, healthCheckup: true };

function defaultAppSettings(): AppSettings {
  return {
    id: APP_SETTINGS_ID,
    baseCurrency: "IDR",
    isMultiCurrencyEnabled: false,
    enabledCurrencies: ["IDR", "USD"],
    features: { ...defaultFeatures },
    assetClasses: assetClassDefaults,
    hlcTimestamp: DEFAULT_DEVICE_STAMP,
    deviceId: "bootstrap",
    deletedAt: null,
  };
}

function defaultUiPreferences(): UiPreferences {
  return { locale: "en", themeMode: "light", dock: dockDefaults, displayCurrency: "IDR", numberTemplate: "id-dot-comma" };
}

function uiPreferencesOf(state: UiPreferences): UiPreferences {
  return {
    locale: state.locale,
    themeMode: state.themeMode,
    dock: state.dock,
    displayCurrency: state.displayCurrency,
    numberTemplate: state.numberTemplate,
  };
}

const UI_PREF_STORAGE_KEY = "herta.ui_preferences";

/** Browser-only mirror of db.localConfig["ui_preferences"]. */
function loadUiPreferencesMirror(): UiPreferences | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(UI_PREF_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UiPreferences>;
    return { ...defaultUiPreferences(), ...parsed };
  } catch {
    return null;
  }
}

function newDeviceId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch {
    /* fall through to the timestamp fallback */
  }
  return `device-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Device id: syncMetadata wins, then the legacy mirror, then a fresh UUID. */
function resolveDeviceId(syncMetadata: { key: string; value: string }[]): string {
  const stored = syncMetadata.find((row) => row.key === DEVICE_ID_KEY)?.value;
  if (stored) return stored;
  try {
    const legacy = typeof window !== "undefined" ? window.localStorage.getItem(DEVICE_ID_STORAGE_KEY) : null;
    if (legacy) return legacy;
  } catch {
    /* storage unavailable */
  }
  const id = newDeviceId();
  try {
    if (typeof window !== "undefined" && !isTauriRuntime()) window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, id);
  } catch {
    /* private mode */
  }
  return id;
}

function mirrorLocalStorage(write: () => void): void {
  if (isTauriRuntime()) return;
  try {
    write();
  } catch {
    /* private mode or quota: db stays canonical */
  }
}

function moveById<T extends { id: string }>(items: T[], fromId: string, toId: string): T[] {
  if (fromId === toId) return items;
  const from = items.findIndex((d) => d.id === fromId);
  const to = items.findIndex((d) => d.id === toId);
  if (from < 0 || to < 0) return items;
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

type TransactionDraft = Omit<Transaction, "id" | "hlcTimestamp" | "deviceId" | "deletedAt" | "imported" | "createdAt">;
type DebtPaymentDraft = import("@herta/core-engine").DebtPaymentInput;
type WalletDraft = Partial<Wallet> & Pick<Wallet, "typeId" | "name" | "currency" | "institution" | "initialBalance" | "openingBalance">;
type DebtDraft = Omit<DebtProfile, "id" | "hlcTimestamp" | "deviceId" | "deletedAt">;
type RecurringDraft = Omit<RecurringTemplate, "id" | "hlcTimestamp" | "deviceId" | "deletedAt">;
type AssetTradeDraft = Omit<AssetTrade, "id" | "hlcTimestamp" | "deviceId" | "deletedAt" | "walletId" | "tradeSide" | "costBasisDelta" | "realizedPnl" | "feeAmount">
  & Partial<Pick<AssetTrade, "walletId" | "tradeSide" | "costBasisDelta" | "realizedPnl" | "feeAmount">>;

interface HerTaState {
  walletTypes: WalletType[];
  transactionTypes: import("@herta/core-engine").TransactionTypeMeta[];
  wallets: Wallet[];
  categoryGroups: CategoryGroup[];
  categories: Category[];
  transactions: Transaction[];
  journalEntries: import("@herta/core-engine").JournalEntry[];
  allocations: BudgetAllocation[];
  assets: Asset[];
  lots: AssetLot[];
  trades: AssetTrade[];
  prices: MarketPrice[];
  marketSettings: MarketSettings;
  marketSync: { syncing: boolean; lastSyncedAt: string | null; error: string | null };
  debts: DebtProfile[];
  payoffPlan: DebtPayoffPlan;
  healthSettings: HealthCheckupSettings;
  recurring: RecurringTemplate[];
  rules: AutoCategorizationRule[];
  importRows: ImportedRow[];
  importMeta: {
    presetId: string;
    presetLabel: string;
    format: string;
    sheetNames: string[];
    warnings: string[];
    skipped: number;
    walletId: string;
  } | null;
  importError: string | null;
  ibkrConfig: IbkrFlexConfig;
  ibkrPreview: IbkrImportPreview | null;
  ibkrSync: {
    syncing: boolean;
    testing: boolean;
    lastSyncedAt: string | null;
    error: string | null;
    errorCode: IbkrFlexErrorCode | null;
    browserFallback: boolean;
    lastResult: CommitIbkrImportResult | null;
  };
  onChainWallets: WatchWalletEntry[];
  onChainRpcConfig: OnChainRpcConfig;
  onChainSnapshots: OnChainWalletSnapshot[];
  onChainSync: {
    syncing: boolean;
    lastSyncedAt: string | null;
    error: string | null;
    errors: OnChainSyncError[];
  };
  netWorthHistory: typeof netWorthHistory;
  cashflowHistory: typeof cashflowHistory;
  locale: Locale;
  themeMode: "light" | "dark" | "system";
  displayCurrency: DisplayCurrency;
  numberTemplate: NumberTemplate;
  baseCurrency: "IDR" | "USD";
  isMultiCurrencyEnabled: boolean;
  enabledCurrencies: CurrencyCode[];
  features: FeatureModules;
  dock: DockItem[];
  assetClasses: SettingsAssetClass[];
  activeMonth: string;
  /** True once hydrateHerTaStore() finished reading the active database. */
  isHydrated: boolean;
  /** Bumped on factory reset so view-level overrides (e.g. chart timeframe) reset. */
  resetGeneration: number;
  syncConflicts: SyncConflict[];
  openConflictCount: number;
  unsyncedOpCount: number;
  deviceId: string;
  lastDeltaReport: ApplyDeltaReport | null;
  cloudSync: {
    supported: boolean;
    loading: boolean;
    busy: boolean;
    error: string | null;
    status: MultiProviderSyncStatus | null;
    platformInfo: PlatformSyncInfo | null;
    connection: DriveConnectionStatus | null;
    inspection: RemoteVaultInspection | null;
    testResult: ProviderConnectionTestResult | null;
    recoveryKey: string | null;
  };
  addTransaction: (t: TransactionDraft) => Promise<void>;
  updateTransaction: (id: string, patch: Partial<Transaction>) => Promise<void>;
  deleteTransactions: (ids: string[]) => Promise<void>;
  exportLocalDelta: (markSynced?: boolean) => Promise<SyncDeltaPacket | null>;
  importLocalDelta: (packet: SyncDeltaPacket) => Promise<ApplyDeltaReport>;
  resolveSyncConflict: (conflictId: string, choice: SyncConflictChoice) => Promise<void>;
  refreshSyncStatus: () => Promise<void>;
  refreshCloudStatus: () => Promise<void>;
  setSyncProvider: (provider: SyncProviderKind) => Promise<void>;
  pickSyncthingFolder: () => Promise<string | null>;
  saveSyncthingConfig: (folderPath: string) => Promise<boolean>;
  saveSupabaseConfig: (input: SupabaseConfigInput) => Promise<boolean>;
  saveFirebaseConfig: (input: FirebaseConfigInput) => Promise<boolean>;
  clearSyncProviderConfig: (provider: SyncProviderKind) => Promise<void>;
  testSyncProviderConnection: (provider?: SyncProviderKind) => Promise<ProviderConnectionTestResult | null>;
  createVault: (passphrase: string) => Promise<string | null>;
  unlockVault: (passphrase: string, header?: VaultHeader | null) => Promise<boolean>;
  unlockVaultWithRecoveryKey: (recoveryKey: string, header?: VaultHeader | null) => Promise<boolean>;
  lockVault: () => Promise<void>;
  connectDrive: (clientId: string, clientSecret?: string | null) => Promise<void>;
  disconnectDrive: () => Promise<void>;
  inspectRemoteVault: (provider?: SyncProviderKind) => Promise<void>;
  syncCloudNow: (options?: boolean | { forceCompact?: boolean; silent?: boolean }) => Promise<CloudSyncReport | null>;
  setAutoSyncEnabled: (enabled: boolean) => Promise<void>;
  setDriveAutoSync: (enabled: boolean) => Promise<void>;
  dismissVaultRecoveryKey: () => void;
  setStatus: (ids: string[], status: TransactionStatus) => Promise<void>;
  setAssigned: (month: string, categoryId: string, amount: number) => Promise<void>;
  setRollover: (categoryId: string, on: boolean) => Promise<void>;
  moveMoney: (month: string, from: string, to: string, amount: number) => Promise<void>;
  autoAssign: (month: string) => Promise<void>;
  recordTrade: (t: AssetTradeDraft) => Promise<void>;
  addAsset: (input: { symbol: string; name: string; assetClass: AssetClass; currencyCode: CurrencyCode; walletId?: string }) => Promise<Asset>;
  setBuybackOverride: (assetId: string, price?: number) => Promise<void>;
  setProviderEnabled: (id: ProviderId, enabled: boolean) => void;
  setApiKey: (id: ProviderId, key: string) => void;
  removeApiKey: (id: ProviderId) => void;
  setProviderPreference: (domain: MarketDomain, provider: ProviderId | "AUTO") => void;
  setSymbolOverride: (key: string, value: string) => void;
  testProviderConnection: (id: ProviderId, key?: string) => Promise<{ ok: boolean; message: string }>;
  syncMarketPrices: (options?: { force?: boolean }) => Promise<void>;
  togglePayoffStrategy: () => Promise<void>;
  setExtraBudget: (amount: number) => Promise<void>;
  addWallet: (w: WalletDraft) => Promise<void>;
  addAccount: (input: {
    name: string;
    group: AccountGroup;
    currency: CurrencyCode;
    openingBalance: number;
    creditLimit?: number;
    statementDueDay?: number;
    includeInZbb: boolean;
  }) => Promise<void>;
  archiveWallet: (id: string) => Promise<void>;
  addDebt: (d: DebtDraft) => Promise<void>;
  postDebtPayment: (d: DebtPaymentDraft) => Promise<void>;
  updateHealthSettings: (patch: Partial<HealthCheckupSettings>) => Promise<void>;
  setEmergencyFundSource: (kind: "wallet" | "envelope" | "none", id?: string) => Promise<void>;
  addRecurring: (r: RecurringDraft) => Promise<void>;
  updateRecurring: (id: string, patch: Partial<RecurringTemplate>) => Promise<void>;
  deleteRecurring: (id: string) => Promise<void>;
  postRecurring: (id: string) => Promise<void>;
  skipRecurring: (id: string) => Promise<void>;
  toggleRecurringAuto: (id: string) => Promise<void>;
  addRule: (r: Omit<AutoCategorizationRule, "id">) => Promise<void>;
  addCategoryGroup: (name: string) => Promise<void>;
  renameCategoryGroup: (id: string, name: string) => Promise<void>;
  deleteCategoryGroup: (id: string) => Promise<void>;
  addCategory: (input: { name: string; groupId: string; icon?: string; rollover?: boolean; monthlyTarget?: number }) => Promise<void>;
  updateCategory: (id: string, patch: Partial<Category>) => Promise<void>;
  deleteCategory: (id: string) => Promise<void>;
  reorderCategory: (fromId: string, toId: string) => Promise<void>;
  saveRule: (rule: Omit<AutoCategorizationRule, "id" | "priority"> & { id?: string }) => Promise<void>;
  deleteRule: (id: string) => Promise<void>;
  toggleRule: (id: string) => Promise<void>;
  reorderRule: (fromId: string, toId: string) => Promise<void>;
  importStatementFile: (file: File, walletId: string, options?: {
    mapping?: Partial<ColumnMapping>;
    sheetName?: string;
    dateFormat?: DateFormat;
  }) => Promise<void>;
  acceptImportRow: (id: string, accepted: boolean) => void;
  setImportCategory: (id: string, categoryId: string) => void;
  setImportType: (id: string, type: string) => void;
  setImportTransferWallet: (id: string, toWalletId: string) => void;
  saveRuleFromRow: (id: string) => Promise<void>;
  commitImport: (walletId?: string) => Promise<void>;
  saveIbkrConfig: (patch: Partial<IbkrFlexConfig>) => void;
  clearIbkrConfig: () => void;
  testIbkrConnection: () => Promise<{ ok: boolean; code?: IbkrFlexErrorCode; message: string; browserFallback?: boolean }>;
  fetchIbkrFlex: (walletId?: string) => Promise<void>;
  importIbkrFlexXml: (xmlOrFile: string | File, walletId: string) => Promise<void>;
  toggleIbkrCandidate: (id: string, accepted: boolean) => void;
  commitIbkrPreview: (walletId?: string) => Promise<CommitIbkrImportResult | null>;
  clearIbkrPreview: () => void;
  addWatchWallet: (input: {
    label: string;
    chain: OnChainId;
    address: string;
    linkedWalletId?: string;
    trackedTokens?: WatchTokenConfig[];
  }) => WatchWalletEntry;
  updateWatchWallet: (
    id: string,
    patch: Partial<Pick<WatchWalletEntry, "label" | "chain" | "address" | "linkedWalletId" | "trackedTokens">>,
  ) => WatchWalletEntry | null;
  removeWatchWallet: (id: string) => void;
  setOnChainRpcUrl: (chain: OnChainId, url: string) => void;
  syncOnChainBalances: (options?: { force?: boolean; transport?: HttpTransport }) => Promise<void>;
  reconcileOnChainPosition: (input: CommitOnChainReconciliationInput) => Promise<CommitOnChainReconciliationResult>;
  setLocale: (l: Locale) => Promise<void>;
  setThemeMode: (m: "light" | "dark" | "system") => Promise<void>;
  setDisplayCurrency: (c: DisplayCurrency) => Promise<void>;
  setNumberTemplate: (t: NumberTemplate) => Promise<void>;
  setBaseCurrency: (c: "IDR" | "USD") => Promise<void>;
  toggleMultiCurrency: () => Promise<void>;
  toggleEnabledCurrency: (code: CurrencyCode) => Promise<void>;
  toggleFeature: (k: keyof FeatureModules) => Promise<void>;
  toggleDockPin: (id: string) => Promise<void>;
  setDockPinned: (id: string, pinned: boolean) => Promise<void>;
  reorderDock: (fromId: string, toId: string) => Promise<void>;
  toggleAssetClass: (id: string) => Promise<void>;
  reorderAssetClass: (fromId: string, toId: string) => Promise<void>;
  addAssetClass: (name: string, icon: string) => Promise<void>;
  setActiveMonth: (m: string) => void;
  resetAllData: () => Promise<void>;

  // Stage 4B — Device-local Plugin Manager slice
  installedPlugins: InstalledPluginRecord[];
  pluginsSafeMode: boolean;
  activeThemePluginId: string | null;
  pluginBusy: boolean;
  pluginLastError: string | null;
  pluginSecretStatus: Record<string, Record<string, boolean>>;
  pluginConnectorResults: Record<
    string,
    { ok: boolean; summary: string; externalUrl?: string; draftedCount?: number; ranAt: string }
  >;
  previewPluginBundle: (
    raw: unknown,
    source?: PluginInstallSource,
  ) => { bundle: PluginBundle; source: PluginInstallSource };
  fetchPluginBundleFromUrl: (
    url: string,
  ) => Promise<{
    bundle: PluginBundle;
    source: PluginInstallSource;
    resolvedUrl: string;
    resolvedHost: string;
  }>;
  confirmInstallPlugin: (
    bundle: PluginBundle,
    source: PluginInstallSource,
    enableImmediately: boolean,
  ) => Promise<InstalledPluginRecord>;
  togglePluginEnabled: (pluginId: string, enabled: boolean) => Promise<void>;
  uninstallPlugin: (pluginId: string) => Promise<void>;
  setActiveThemePlugin: (pluginId: string | null) => Promise<void>;
  setPluginsSafeMode: (enabled: boolean) => Promise<void>;
  savePluginSecret: (pluginId: string, key: string, value: string) => Promise<void>;
  deletePluginSecret: (pluginId: string, key: string) => Promise<void>;
  runPluginImporter: (
    pluginId: string,
    file: File | { name: string; text: () => Promise<string> },
    walletId: string,
  ) => Promise<void>;
  runPluginConnector: (
    pluginId: string,
    action: PluginConnectorAction,
    params?: Record<string, unknown>,
  ) => Promise<PluginConnectorResponse & { draftedCount?: number }>;

  // Stage 4C — CRDT-synced Modular Dashboard Workspace Layouts
  desktopLayout: WorkspaceCardPlacement[] | undefined;
  mobileLayout: WorkspaceCardPlacement[] | undefined;
  setWorkspaceLayout: (surface: WorkspaceSurface, layout: WorkspaceCardPlacement[]) => Promise<void>;
  toggleWorkspaceCard: (surface: WorkspaceSurface, cardId: string, visible: boolean) => Promise<void>;
  moveWorkspaceCard: (surface: WorkspaceSurface, cardId: string, direction: "up" | "down") => Promise<void>;
  updateWorkspaceCardPlacement: (
    surface: WorkspaceSurface,
    cardId: string,
    patch: Partial<WorkspaceCardPlacement>,
  ) => Promise<void>;
  addPluginWidgetToWorkspace: (
    surface: WorkspaceSurface,
    pluginId: string,
    widgetId: string,
  ) => Promise<void>;
  removePluginWidgetFromWorkspace: (surface: WorkspaceSurface, cardId: string) => Promise<void>;
  applyPluginLayoutPreset: (pluginId: string) => Promise<void>;
  resetWorkspaceLayout: (surface: WorkspaceSurface) => Promise<void>;
  runPluginWidget: (pluginId: string, widgetId: string) => Promise<DeclarativeWidgetSpec>;
}

const ACCOUNT_GROUP_META: Record<AccountGroup, { typeId: string; icon: string }> = {
  "Cash & Bank": { typeId: "wt-bank", icon: "landmark" },
  "E-Wallets": { typeId: "wt-ewallet", icon: "wallet" },
  "Emergency Fund": { typeId: "wt-bank", icon: "shield" },
  "Credit Cards": { typeId: "wt-credit-card", icon: "card" },
  "Investment Cash": { typeId: "wt-broker", icon: "trending" },
  "Loans & Debt": { typeId: "wt-loan", icon: "percent" },
  "Other Assets": { typeId: "wt-cash", icon: "briefcase" },
};

const dockDefaults: DockItem[] = [
  { id: "history", pinned: true },
  { id: "stats", pinned: true },
  { id: "quick-add", pinned: true },
  { id: "invest", pinned: true },
  { id: "settings", pinned: true },
  { id: "budget", pinned: false },
  { id: "accounts", pinned: false },
];

function newDatabase(): HerTaDatabase {
  const seed = buildCleanSnapshot();
  seed.marketPrices = loadMarketCache();
  const deviceId = resolveDeviceId(seed.syncMetadata);
  if (!seed.syncMetadata.some((row) => row.key === DEVICE_ID_KEY)) {
    seed.syncMetadata.push({ key: DEVICE_ID_KEY, value: deviceId });
  }
  seed.appSettings = [defaultAppSettings()];
  return createInMemoryDatabase({ seed, deviceId });
}

let db = newDatabase();
let syncTransport: MultiProviderSyncTransport | null = null;
let pluginHostOverrides: Partial<PluginHostOptions> = {};
let pluginHost = createPluginHost({ db, themeHost: defaultThemeHost, httpFetch: pluginHttpFetchBridge });
let autoSyncTimer: ReturnType<typeof setTimeout> | null = null;

function rebindPluginHost(overrides: Partial<PluginHostOptions> = pluginHostOverrides) {
  pluginHost.terminateAll();
  pluginHostOverrides = overrides;
  pluginHost = createPluginHost({
    db,
    themeHost: defaultThemeHost,
    httpFetch: pluginHttpFetchBridge,
    ...overrides,
  });
}

/** Normalizes a user-supplied HTTPS plugin URL (rewriting github.com/.../blob/... to raw.githubusercontent.com). */
export function normalizePluginUrl(rawUrl: string): { resolvedUrl: string; resolvedHost: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) throw new Error("Please enter an HTTPS URL to a .herta-plugin.json file.");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid URL format.");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Plugin URLs must use https://.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Plugin URLs cannot contain embedded credentials.");
  }
  if (parsed.hostname.toLowerCase() === "github.com") {
    const match = /^\/([^/]+)\/([^/]+)\/blob\/(.+)$/.exec(parsed.pathname);
    if (match) {
      parsed = new URL(`https://raw.githubusercontent.com/${match[1]}/${match[2]}/${match[3]}`);
    }
  }
  const resolvedHost = parsed.hostname.toLowerCase();
  if (!isValidAllowedDomain(resolvedHost)) {
    throw new Error(`Host "${resolvedHost}" is not a valid public domain.`);
  }
  return { resolvedUrl: parsed.toString(), resolvedHost };
}

async function loadPluginSecretStatusMap(
  records: InstalledPluginRecord[],
): Promise<Record<string, Record<string, boolean>>> {
  const result: Record<string, Record<string, boolean>> = {};
  for (const record of records) {
    const secrets = record.bundle.manifest.permissions.secrets ?? [];
    if (secrets.length === 0) continue;
    const map: Record<string, boolean> = {};
    for (const decl of secrets) {
      try {
        const val = await pluginHost.loadPluginSecret(record.id, decl.key);
        map[decl.key] = Boolean(val && val.length > 0);
      } catch {
        map[decl.key] = false;
      }
    }
    result[record.id] = map;
  }
  return result;
}
let cloudRefreshActive = false;
const CLOUD_STARTUP_SYNC_DELAY_MS = 2_000;
const CLOUD_AUTO_SYNC_DEBOUNCE_MS = 30_000;
const CLOUD_DESKTOP_ONLY_ERROR = "Cloud and folder sync is only available in the HerTa desktop app.";

export function isProviderReady(
  status: MultiProviderSyncStatus | null,
  provider?: SyncProviderKind,
): boolean {
  if (!status) return false;
  const target = provider ?? status.activeProvider;
  switch (target) {
    case "syncthing":
      return status.syncthing.configured;
    case "supabase":
      return status.supabase.configured;
    case "firebase":
      return status.firebase.configured;
    case "google_drive":
      return status.googleDrive.connected;
  }
}

function deriveDriveConnection(status: MultiProviderSyncStatus): DriveConnectionStatus {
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

function patchVaultStatus(
  status: MultiProviderSyncStatus | null,
  vault: VaultStatus,
): MultiProviderSyncStatus | null {
  if (!status) return null;
  return {
    ...status,
    vaultInitialized: vault.initialized,
    vaultUnlocked: vault.unlocked,
    vaultId: vault.vaultId,
    usingKeyringFallback: vault.usingKeyringFallback,
  };
}

function clearAutoSyncTimer(): void {
  if (autoSyncTimer !== null) {
    clearTimeout(autoSyncTimer);
    autoSyncTimer = null;
  }
}

function scheduleCloudAutoSync(delay = CLOUD_AUTO_SYNC_DEBOUNCE_MS): void {
  if (!syncTransport) return;
  const state = useHerTa.getState();
  const status = state.cloudSync.status;
  if (!status?.autoSyncEnabled || !status.vaultUnlocked || !isProviderReady(status)) return;
  clearAutoSyncTimer();
  const handle = setTimeout(() => {
    autoSyncTimer = null;
    const current = useHerTa.getState();
    const currentStatus = current.cloudSync.status;
    if (
      !syncTransport ||
      !currentStatus?.autoSyncEnabled ||
      !currentStatus.vaultUnlocked ||
      !isProviderReady(currentStatus) ||
      current.cloudSync.busy
    ) {
      return;
    }
    void current.syncCloudNow({ silent: true });
  }, delay) as ReturnType<typeof setTimeout> & { unref?: () => void };
  handle.unref?.();
  autoSyncTimer = handle;
}

/** Startup and post-change auto-sync timer; main only calls this in Tauri runtime. */
export function startCloudAutoSyncScheduler(): () => void {
  scheduleCloudAutoSync(CLOUD_STARTUP_SYNC_DELAY_MS);
  return () => clearAutoSyncTimer();
}

async function reloadDatabaseMirror(): Promise<void> {
  const candidate = db as HerTaDatabase & Partial<Pick<SqliteHerTaDatabase, "reloadMirror">>;
  if (typeof candidate.reloadMirror === "function") await candidate.reloadMirror();
}

function viewOf(snapshot: FinanceSnapshot, locale: Locale = "en") {
  const settings = snapshot.appSettings[0];
  return {
    walletTypes: snapshot.walletTypes,
    transactionTypes: snapshot.transactionTypes,
    wallets: snapshot.wallets.map((w) => ({
      ...w,
      archived: w.isArchived,
      institution: w.institution,
    })),
    categoryGroups: snapshot.categoryGroups,
    categories: snapshot.categories.map((c) => ({
      ...c,
      icon: SEED_CATEGORY_ICONS[c.id] ?? c.icon,
      archived: c.isArchived,
      label: locale === "id" ? (c.nameId ?? c.name) : c.name,
    })),
    transactions: snapshot.transactions,
    journalEntries: snapshot.journalEntries,
    allocations: snapshot.budgetAllocations.map((a) => ({ ...a, month: a.monthKey, assigned: a.assignedAmount })),
    assets: snapshot.assets,
    lots: snapshot.assetLots,
    trades: snapshot.assetTrades,
    prices: snapshot.marketPrices,
    debts: snapshot.debtProfiles,
    payoffPlan: snapshot.debtPayoffPlans[0] ?? defaultPayoffPlans[0],
    healthSettings: snapshot.healthCheckupSettings[0] ?? defaultHealthSettings[0],
    recurring: snapshot.recurringSchedules.map((r) => ({ ...r, frequency: scheduleFrequency(r) })),
    rules: snapshot.categorizationRules,
    baseCurrency: (settings?.baseCurrency as "IDR" | "USD" | undefined) ?? "IDR",
    isMultiCurrencyEnabled: settings?.isMultiCurrencyEnabled ?? false,
    enabledCurrencies: settings?.enabledCurrencies ?? ["IDR", "USD"],
    features: settings?.features ?? { ...defaultFeatures },
    assetClasses: (settings?.assetClasses as SettingsAssetClass[] | undefined) ?? assetClassDefaults,
    desktopLayout: settings?.desktopLayout,
    mobileLayout: settings?.mobileLayout,
  };
}

function syncViewOf(snapshot: FinanceSnapshot, deviceId: string, lastDeltaReport: ApplyDeltaReport | null) {
  return {
    syncConflicts: snapshot.syncConflicts,
    openConflictCount: snapshot.syncConflicts.filter((conflict) => conflict.status === "OPEN").length,
    unsyncedOpCount: snapshot.crdtOplog.filter((op) => !op.isSynced).length,
    deviceId,
    lastDeltaReport,
  };
}

function watchWalletRecord(entry: WatchWalletEntry): WatchWallet {
  return { ...entry, hlcTimestamp: db.clock.next(), deviceId: db.deviceId, deletedAt: null };
}

function persistWatchWallets(entries: WatchWalletEntry[]): void {
  for (const entry of entries) void db.watchWallets.upsert(watchWalletRecord(entry));
  mirrorLocalStorage(() => saveWatchWallets(entries));
}

function persistMarketSettings(settings: MarketSettings): void {
  mirrorLocalStorage(() => saveMarketSettings(settings));
  void writeLocalConfig(db, LOCAL_KEYS.market, settings);
}

function persistIbkrConfig(config: IbkrFlexConfig): void {
  mirrorLocalStorage(() => saveIbkrConfigStorage(config));
  void writeLocalConfig(db, LOCAL_KEYS.ibkr, config);
}

function persistOnChainRpcConfig(config: OnChainRpcConfig): void {
  mirrorLocalStorage(() => saveOnChainRpcConfig(config));
  void writeLocalConfig(db, LOCAL_KEYS.onchainRpc, config);
}

function persistOnChainCache(snapshots: OnChainWalletSnapshot[]): void {
  mirrorLocalStorage(() => saveOnChainCache(snapshots));
  void writeLocalConfig(db, LOCAL_KEYS.onchainCache, snapshots);
}

function toRequest(t: Partial<Transaction> & Pick<Transaction, "date" | "type" | "walletId" | "amount">): PostingRequest {
  const baseAmount = Math.round(t.amount);
  return {
    id: t.id ?? uid("tx"),
    date: t.date,
    type: t.type,
    amount: baseAmount,
    currency: t.currency ?? "IDR",
    fxRate: t.fxRate ?? 1,
    nativeAmount: t.nativeAmount,
    walletId: t.walletId,
    toWalletId: t.toWalletId,
    categoryId: t.categoryId,
    splits: t.splits,
    payee: t.payee,
    note: t.note,
    importHash: t.importHash,
  };
}

/** Convert a UI draft into base-currency ledger terms (shared by create and edit). */
function preparePosting(t: Partial<Transaction> & Pick<Transaction, "date" | "type" | "walletId" | "amount">) {
  if (!Number.isFinite(t.amount) || Math.round(t.amount!) <= 0) throw new Error("Amount must be greater than zero.");
  const currency = t.currency ?? "IDR";
  const fxRate = fxRateToBase(currency, useHerTa.getState().prices);
  if (!Number.isFinite(fxRate) || fxRate <= 0) throw new Error("Exchange rate must be greater than zero.");
  const nativeAmount = Math.round(t.amount!);
  // Core posting input is denominated in the entry currency; it derives base amounts.
  const request = toRequest({ ...t, amount: nativeAmount, currency, fxRate, nativeAmount });
  return { request, nativeAmount, currency, fxRate };
}

export const useHerTa = create<HerTaState>((set, get) => {
  const refresh = async () => {
    const snap = db.snapshot();
    set({
      ...viewOf(snap, get().locale),
      ...syncViewOf(snap, db.deviceId, get().lastDeltaReport),
    } as Partial<HerTaState>);
    if (!cloudRefreshActive) scheduleCloudAutoSync();
  };
  const snapshot = () => db.snapshot();

  const persistUi = async (patch: Partial<UiPreferences>): Promise<void> => {
    set(patch as Partial<HerTaState>);
    const next = { ...uiPreferencesOf(get()), ...patch };
    mirrorLocalStorage(() => window.localStorage.setItem(UI_PREF_STORAGE_KEY, JSON.stringify(next)));
    await writeLocalConfig(db, LOCAL_KEYS.ui, next);
  };

  const persistAppSettings = async (patch: Partial<AppSettings>): Promise<void> => {
    const current = (await db.appSettings.get(APP_SETTINGS_ID)) ?? defaultAppSettings();
    await db.appSettings.upsert({
      ...current,
      ...patch,
      hlcTimestamp: db.clock.next(),
      deviceId: db.deviceId,
      deletedAt: null,
    });
    await refresh();
  };

  /** Single canonical writer for budget_allocations; removes legacy duplicate ids. */
  const upsertAllocation = async (
    tx: HerTaDatabase,
    month: string,
    categoryId: string,
    assigned: number,
    rolloverEnabled: boolean,
  ) => {
    const id = budgetAllocationId(month, categoryId);
    const current = tx.snapshot().budgetAllocations.find((a) => a.monthKey === month && a.categoryId === categoryId);
    if (current && current.id !== id) await tx.budgetAllocations.remove(current.id);
    await tx.budgetAllocations.upsert({
      ...current,
      id,
      monthKey: month,
      month,
      categoryId,
      assignedAmount: assigned,
      assigned,
      rolloverEnabled,
      hlcTimestamp: current?.hlcTimestamp ?? db.clock.next(),
      deviceId: current?.deviceId ?? db.deviceId,
      deletedAt: null,
    });
  };

  return {
    ...viewOf(snapshot()),
    ...syncViewOf(snapshot(), db.deviceId, null),
    importRows: [],
    importMeta: null,
    importError: null,
    ibkrConfig: loadIbkrConfig(),
    ibkrPreview: null,
    ibkrSync: {
      syncing: false,
      testing: false,
      lastSyncedAt: loadIbkrConfig().lastSyncedAt,
      error: null,
      errorCode: null,
      browserFallback: !isTauriRuntime(),
      lastResult: null,
    },
    onChainWallets: loadWatchWallets(),
    onChainRpcConfig: loadOnChainRpcConfig(),
    onChainSnapshots: loadOnChainCache(),
    onChainSync: {
      syncing: false,
      lastSyncedAt: loadOnChainCache()[0]?.fetchedAt ?? null,
      error: null,
      errors: [],
    },
    netWorthHistory: [],
    cashflowHistory: [],
    locale: "en",
    themeMode: "light",
    displayCurrency: "IDR",
    numberTemplate: "id-dot-comma",
    baseCurrency: "IDR",
    isMultiCurrencyEnabled: false,
    enabledCurrencies: ["IDR", "USD"],
    features: { strictZeroBudgeting: true, investments: true, debtPayoff: true, healthCheckup: true },
    dock: dockDefaults,
    assetClasses: assetClassDefaults,
    activeMonth: monthKey(new Date()),
    isHydrated: false,
    resetGeneration: 0,
    marketSettings: loadMarketSettings(),
    marketSync: {
      syncing: false,
      lastSyncedAt: loadMarketCache()[0]?.fetchedAt ?? null,
      error: null,
    },
    cloudSync: {
      supported: false,
      loading: false,
      busy: false,
      error: null,
      status: null,
      platformInfo: null,
      connection: null,
      inspection: null,
      testResult: null,
      recoveryKey: null,
    },
    installedPlugins: [],
    pluginsSafeMode: false,
    activeThemePluginId: null,
    pluginBusy: false,
    pluginLastError: null,
    pluginSecretStatus: {},
    pluginConnectorResults: {},
    desktopLayout: undefined,
    mobileLayout: undefined,

    addTransaction: async (t) => {
      const { request } = preparePosting(t);
      if (t.type === "TRANSFER" && t.toWalletId) {
        const check = validateTransfer(buildSnapshotIndex(db.snapshot()), t.walletId, t.toWalletId, t.categoryId ?? t.splits?.[0]?.categoryId);
        if (!check.ok) throw new Error(check.reason ?? "Invalid transfer");
      }
      // db.postTransaction is one unit of work and persists all UI/ledger metadata.
      await db.postTransaction(request);
      await refresh();
    },

    updateTransaction: async (id, patch) => {
      const existing = snapshot().transactions.find((t) => t.id === id);
      if (!existing) return;
      const merged = { ...existing, ...patch };
      const { request, nativeAmount, currency, fxRate } = preparePosting(merged);
      await db.withTransaction(async (tx) => {
        await tx.replaceTransaction(id, request);
        // UI-only fields (status, import flags) are not part of a posting request.
        await tx.transactions.upsert({
          ...merged,
          amount: request.amount,
          nativeAmount,
          currency,
          fxRate,
          splits: merged.splits?.map((line) => ({ ...line, amount: Math.round(line.amount * fxRate) })),
        });
      });
      await refresh();
    },

    deleteTransactions: async (ids) => {
      await db.deleteTransactions(ids);
      await refresh();
    },

    exportLocalDelta: async (markSynced = true) => {
      const packet = await db.exportDelta(markSynced);
      await refresh();
      return packet;
    },

    importLocalDelta: async (packet) => {
      const report = await db.applyDelta(packet);
      set({ lastDeltaReport: report });
      await refresh();
      return report;
    },

    resolveSyncConflict: async (conflictId, choice) => {
      await db.resolveConflict(conflictId, choice);
      await refresh();
    },

    refreshSyncStatus: async () => {
      if (!syncTransport) {
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            supported: false,
            loading: false,
            status: null,
            connection: null,
          },
        }));
        return;
      }
      set((state) => ({
        cloudSync: { ...state.cloudSync, supported: true, loading: true, error: null },
      }));
      try {
        const [status, platformInfo] = await Promise.all([
          syncTransport.syncGetStatus(),
          syncTransport.syncPlatformInfo
            ? syncTransport.syncPlatformInfo().catch(() => get().cloudSync.platformInfo)
            : Promise.resolve(get().cloudSync.platformInfo),
        ]);
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            status,
            platformInfo: platformInfo ?? state.cloudSync.platformInfo,
            connection: deriveDriveConnection(status),
            loading: false,
          },
        }));
        if (status.autoSyncEnabled && status.vaultUnlocked && isProviderReady(status)) {
          scheduleCloudAutoSync();
        }
      } catch (err) {
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            loading: false,
            error: err instanceof Error ? err.message : String(err),
          },
        }));
      }
    },

    refreshCloudStatus: async () => {
      await get().refreshSyncStatus();
    },

    setSyncProvider: async (provider) => {
      if (!syncTransport) {
        set((state) => ({ cloudSync: { ...state.cloudSync, error: CLOUD_DESKTOP_ONLY_ERROR } }));
        return;
      }
      set((state) => ({
        cloudSync: {
          ...state.cloudSync,
          busy: true,
          error: null,
          inspection: null,
          testResult: null,
        },
      }));
      try {
        const status = await syncTransport.syncSetProvider(provider);
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            status,
            connection: deriveDriveConnection(status),
          },
        }));
        if (status.autoSyncEnabled && status.vaultUnlocked && isProviderReady(status)) {
          scheduleCloudAutoSync();
        } else {
          clearAutoSyncTimer();
        }
        if (isProviderReady(status, provider)) {
          try {
            const inspection = await syncTransport.syncInspectRemoteVault(provider);
            set((state) => ({ cloudSync: { ...state.cloudSync, inspection } }));
          } catch {
            /* keep switch smooth when remote is offline */
          }
        }
      } catch (err) {
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            error: err instanceof Error ? err.message : String(err),
          },
        }));
      }
    },

    pickSyncthingFolder: async () => {
      if (!syncTransport) {
        set((state) => ({ cloudSync: { ...state.cloudSync, error: CLOUD_DESKTOP_ONLY_ERROR } }));
        return null;
      }
      try {
        return await syncTransport.syncPickFolder();
      } catch (err) {
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            error: err instanceof Error ? err.message : String(err),
          },
        }));
        return null;
      }
    },

    saveSyncthingConfig: async (folderPath) => {
      if (!syncTransport) {
        set((state) => ({ cloudSync: { ...state.cloudSync, error: CLOUD_DESKTOP_ONLY_ERROR } }));
        return false;
      }
      set((state) => ({
        cloudSync: { ...state.cloudSync, busy: true, error: null, testResult: null },
      }));
      try {
        const status = await syncTransport.syncSaveSyncthingConfig(folderPath);
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            status,
            connection: deriveDriveConnection(status),
          },
        }));
        if (status.autoSyncEnabled && status.vaultUnlocked && isProviderReady(status)) {
          scheduleCloudAutoSync();
        }
        return true;
      } catch (err) {
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            error: err instanceof Error ? err.message : String(err),
          },
        }));
        return false;
      }
    },

    saveSupabaseConfig: async (input) => {
      if (!syncTransport) {
        set((state) => ({ cloudSync: { ...state.cloudSync, error: CLOUD_DESKTOP_ONLY_ERROR } }));
        return false;
      }
      set((state) => ({
        cloudSync: { ...state.cloudSync, busy: true, error: null, testResult: null },
      }));
      try {
        const status = await syncTransport.syncSaveSupabaseConfig(input);
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            status,
            connection: deriveDriveConnection(status),
          },
        }));
        if (status.autoSyncEnabled && status.vaultUnlocked && isProviderReady(status)) {
          scheduleCloudAutoSync();
        }
        return true;
      } catch (err) {
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            error: err instanceof Error ? err.message : String(err),
          },
        }));
        return false;
      }
    },

    saveFirebaseConfig: async (input) => {
      if (!syncTransport) {
        set((state) => ({ cloudSync: { ...state.cloudSync, error: CLOUD_DESKTOP_ONLY_ERROR } }));
        return false;
      }
      set((state) => ({
        cloudSync: { ...state.cloudSync, busy: true, error: null, testResult: null },
      }));
      try {
        const status = await syncTransport.syncSaveFirebaseConfig(input);
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            status,
            connection: deriveDriveConnection(status),
          },
        }));
        if (status.autoSyncEnabled && status.vaultUnlocked && isProviderReady(status)) {
          scheduleCloudAutoSync();
        }
        return true;
      } catch (err) {
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            error: err instanceof Error ? err.message : String(err),
          },
        }));
        return false;
      }
    },

    clearSyncProviderConfig: async (provider) => {
      if (!syncTransport) return;
      set((state) => ({
        cloudSync: { ...state.cloudSync, busy: true, error: null, testResult: null },
      }));
      try {
        const status = await syncTransport.syncClearProviderConfig(provider);
        if (status.activeProvider === provider) clearAutoSyncTimer();
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            status,
            connection: deriveDriveConnection(status),
            inspection: null,
            testResult: null,
          },
        }));
      } catch (err) {
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            error: err instanceof Error ? err.message : String(err),
          },
        }));
      }
    },

    testSyncProviderConnection: async (provider) => {
      if (!syncTransport) {
        set((state) => ({ cloudSync: { ...state.cloudSync, error: CLOUD_DESKTOP_ONLY_ERROR } }));
        return null;
      }
      set((state) => ({
        cloudSync: { ...state.cloudSync, busy: true, error: null, testResult: null },
      }));
      try {
        const result = await syncTransport.syncTestProviderConnection(provider ?? null);
        set((state) => ({
          cloudSync: { ...state.cloudSync, busy: false, testResult: result },
        }));
        return result;
      } catch (err) {
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            error: err instanceof Error ? err.message : String(err),
          },
        }));
        return null;
      }
    },

    createVault: async (passphrase) => {
      if (!syncTransport) {
        set((state) => ({ cloudSync: { ...state.cloudSync, error: CLOUD_DESKTOP_ONLY_ERROR } }));
        return null;
      }
      set((state) => ({ cloudSync: { ...state.cloudSync, busy: true, error: null } }));
      try {
        const result = await syncTransport.vaultCreate(passphrase);
        set((state) => {
          const nextStatus = patchVaultStatus(state.cloudSync.status, result.status);
          return {
            cloudSync: {
              ...state.cloudSync,
              busy: false,
              recoveryKey: result.recoveryKey,
              status: nextStatus,
              connection: nextStatus
                ? deriveDriveConnection(nextStatus)
                : state.cloudSync.connection
                  ? {
                      ...state.cloudSync.connection,
                      vaultInitialized: result.status.initialized,
                      vaultUnlocked: result.status.unlocked,
                      vaultId: result.status.vaultId,
                      usingKeyringFallback: result.status.usingKeyringFallback,
                    }
                  : null,
            },
          };
        });
        return result.recoveryKey;
      } catch (err) {
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            error: err instanceof Error ? err.message : String(err),
          },
        }));
        return null;
      }
    },

    unlockVault: async (passphrase, header = null) => {
      if (!syncTransport) {
        set((state) => ({ cloudSync: { ...state.cloudSync, error: CLOUD_DESKTOP_ONLY_ERROR } }));
        return false;
      }
      set((state) => ({ cloudSync: { ...state.cloudSync, busy: true, error: null } }));
      try {
        const vault: VaultStatus = await syncTransport.vaultUnlockPassphrase(passphrase, header ?? null);
        set((state) => {
          const nextStatus = patchVaultStatus(state.cloudSync.status, vault);
          return {
            cloudSync: {
              ...state.cloudSync,
              busy: false,
              status: nextStatus,
              connection: nextStatus
                ? deriveDriveConnection(nextStatus)
                : state.cloudSync.connection
                  ? {
                      ...state.cloudSync.connection,
                      vaultInitialized: vault.initialized,
                      vaultUnlocked: vault.unlocked,
                      vaultId: vault.vaultId,
                      usingKeyringFallback: vault.usingKeyringFallback,
                    }
                  : null,
            },
          };
        });
        const currentStatus = get().cloudSync.status;
        if (currentStatus?.autoSyncEnabled && isProviderReady(currentStatus)) {
          scheduleCloudAutoSync();
        }
        return true;
      } catch (err) {
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            error: err instanceof Error ? err.message : String(err),
          },
        }));
        return false;
      }
    },

    unlockVaultWithRecoveryKey: async (recoveryKey, header = null) => {
      if (!syncTransport) {
        set((state) => ({ cloudSync: { ...state.cloudSync, error: CLOUD_DESKTOP_ONLY_ERROR } }));
        return false;
      }
      set((state) => ({ cloudSync: { ...state.cloudSync, busy: true, error: null } }));
      try {
        const vault: VaultStatus = await syncTransport.vaultUnlockRecoveryKey(recoveryKey, header ?? null);
        set((state) => {
          const nextStatus = patchVaultStatus(state.cloudSync.status, vault);
          return {
            cloudSync: {
              ...state.cloudSync,
              busy: false,
              status: nextStatus,
              connection: nextStatus
                ? deriveDriveConnection(nextStatus)
                : state.cloudSync.connection
                  ? {
                      ...state.cloudSync.connection,
                      vaultInitialized: vault.initialized,
                      vaultUnlocked: vault.unlocked,
                      vaultId: vault.vaultId,
                      usingKeyringFallback: vault.usingKeyringFallback,
                    }
                  : null,
            },
          };
        });
        const currentStatus = get().cloudSync.status;
        if (currentStatus?.autoSyncEnabled && isProviderReady(currentStatus)) {
          scheduleCloudAutoSync();
        }
        return true;
      } catch (err) {
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            error: err instanceof Error ? err.message : String(err),
          },
        }));
        return false;
      }
    },

    lockVault: async () => {
      if (!syncTransport) return;
      set((state) => ({ cloudSync: { ...state.cloudSync, busy: true, error: null } }));
      try {
        const vault: VaultStatus = await syncTransport.vaultLock();
        clearAutoSyncTimer();
        set((state) => {
          const nextStatus = patchVaultStatus(state.cloudSync.status, vault);
          return {
            cloudSync: {
              ...state.cloudSync,
              busy: false,
              status: nextStatus,
              connection: nextStatus
                ? deriveDriveConnection(nextStatus)
                : state.cloudSync.connection
                  ? {
                      ...state.cloudSync.connection,
                      vaultInitialized: vault.initialized,
                      vaultUnlocked: vault.unlocked,
                      vaultId: vault.vaultId,
                      usingKeyringFallback: vault.usingKeyringFallback,
                    }
                  : null,
            },
          };
        });
      } catch (err) {
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            error: err instanceof Error ? err.message : String(err),
          },
        }));
      }
    },

    connectDrive: async (clientId, clientSecret = null) => {
      if (!syncTransport) {
        set((state) => ({ cloudSync: { ...state.cloudSync, error: CLOUD_DESKTOP_ONLY_ERROR } }));
        return;
      }
      set((state) => ({
        cloudSync: { ...state.cloudSync, busy: true, error: null, testResult: null },
      }));
      try {
        const connection = await syncTransport.driveOAuthConnect(clientId, clientSecret);
        const status = await syncTransport.syncGetStatus();
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            status,
            connection,
          },
        }));
        if (status.autoSyncEnabled && status.vaultUnlocked && isProviderReady(status)) {
          scheduleCloudAutoSync();
        }
      } catch (err) {
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            error: err instanceof Error ? err.message : String(err),
          },
        }));
      }
    },

    disconnectDrive: async () => {
      if (!syncTransport) return;
      set((state) => ({
        cloudSync: { ...state.cloudSync, busy: true, error: null, testResult: null },
      }));
      try {
        const connection = await syncTransport.driveDisconnect();
        const status = await syncTransport.syncGetStatus();
        clearAutoSyncTimer();
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            status,
            connection,
            inspection: null,
            recoveryKey: null,
          },
        }));
      } catch (err) {
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            error: err instanceof Error ? err.message : String(err),
          },
        }));
      }
    },

    inspectRemoteVault: async (provider) => {
      if (!syncTransport) {
        set((state) => ({ cloudSync: { ...state.cloudSync, error: CLOUD_DESKTOP_ONLY_ERROR } }));
        return;
      }
      set((state) => ({ cloudSync: { ...state.cloudSync, busy: true, error: null } }));
      try {
        const inspection = await syncTransport.syncInspectRemoteVault(provider ?? null);
        set((state) => ({ cloudSync: { ...state.cloudSync, busy: false, inspection } }));
      } catch (err) {
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            error: err instanceof Error ? err.message : String(err),
          },
        }));
      }
    },

    syncCloudNow: async (options) => {
      if (!syncTransport) {
        set((state) => ({ cloudSync: { ...state.cloudSync, error: CLOUD_DESKTOP_ONLY_ERROR } }));
        return null;
      }
      if (get().cloudSync.busy) return null;
      const forceCompact = typeof options === "boolean" ? options : Boolean(options?.forceCompact);
      const silent = typeof options === "object" && Boolean(options?.silent);
      clearAutoSyncTimer();
      set((state) => ({ cloudSync: { ...state.cloudSync, busy: true, error: silent ? state.cloudSync.error : null } }));
      try {
        const report = await syncTransport.syncRunNow(forceCompact);
        cloudRefreshActive = true;
        try {
          await reloadDatabaseMirror();
          await refresh();
        } finally {
          cloudRefreshActive = false;
        }
        let status = get().cloudSync.status;
        try {
          status = await syncTransport.syncGetStatus();
        } catch {
          /* keep prior status snapshot; report still updates UI */
        }
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            error: null,
            status: status ?? state.cloudSync.status,
            connection: status ? deriveDriveConnection(status) : state.cloudSync.connection,
          },
        }));
        return report;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        let status = get().cloudSync.status;
        try {
          status = await syncTransport.syncGetStatus();
        } catch {
          /* keep prior status snapshot */
        }
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            error: message,
            status: status ?? state.cloudSync.status,
            connection: status ? deriveDriveConnection(status) : state.cloudSync.connection,
          },
        }));
        return null;
      }
    },

    setAutoSyncEnabled: async (enabled) => {
      if (!syncTransport) {
        set((state) => ({ cloudSync: { ...state.cloudSync, error: CLOUD_DESKTOP_ONLY_ERROR } }));
        return;
      }
      set((state) => ({ cloudSync: { ...state.cloudSync, busy: true, error: null } }));
      try {
        await syncTransport.driveSetAutoSync(enabled);
        const status = await syncTransport.syncGetStatus();
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            status,
            connection: deriveDriveConnection(status),
          },
        }));
        if (enabled && status.vaultUnlocked && isProviderReady(status)) {
          scheduleCloudAutoSync();
        } else {
          clearAutoSyncTimer();
        }
      } catch (err) {
        set((state) => ({
          cloudSync: {
            ...state.cloudSync,
            busy: false,
            error: err instanceof Error ? err.message : String(err),
          },
        }));
      }
    },

    setDriveAutoSync: async (enabled) => {
      await get().setAutoSyncEnabled(enabled);
    },

    dismissVaultRecoveryKey: () => {
      set((state) => ({ cloudSync: { ...state.cloudSync, recoveryKey: null } }));
    },

    setStatus: async (ids, status) => {
      await db.withTransaction(async (tx) => {
        for (const t of tx.snapshot().transactions.filter((row) => ids.includes(row.id) && !row.deletedAt)) {
          await tx.transactions.upsert({ ...t, status });
        }
      });
      await refresh();
    },

    setAssigned: async (month, categoryId, amount) => {
      await db.withTransaction(async (tx) => {
        const rolloverEnabled = tx.snapshot().categories.find((c) => c.id === categoryId)?.rollover ?? true;
        await upsertAllocation(tx, month, categoryId, Math.max(0, amount), rolloverEnabled);
      });
      await refresh();
    },

    setRollover: async (categoryId, on) => {
      await db.withTransaction(async (tx) => {
        const current = tx.snapshot();
        const category = current.categories.find((c) => c.id === categoryId);
        if (!category) return;
        await tx.categories.upsert({ ...category, rollover: on });
        for (const allocation of current.budgetAllocations.filter((a) => a.categoryId === categoryId)) {
          await tx.budgetAllocations.upsert({ ...allocation, rolloverEnabled: on });
        }
      });
      await refresh();
    },

    moveMoney: async (month, from, to, amount) => {
      const index = buildSnapshotIndex(db.snapshot());
      const computed = computeBudgetTimeline(index, addMonths(month, -6), month).at(-1);
      if (!computed) throw new Error("Budget month could not be computed.");
      const check = validateMoneyMove(computed, from, to, Math.round(amount));
      if (!check.ok) throw new Error(check.reason);
      await db.withTransaction(async (tx) => {
        const rolloverOf = (categoryId: string) => tx.snapshot().categories.find((c) => c.id === categoryId)?.rollover ?? true;
        // Destination first so a failed source walk cannot over-assign.
        if (to !== "rta") {
          const currentAssigned = tx.snapshot().budgetAllocations.find((a) => a.monthKey === month && a.categoryId === to)?.assignedAmount ?? 0;
          await upsertAllocation(tx, month, to, currentAssigned + amount, rolloverOf(to));
        }
        if (from !== "rta") {
          let remaining = amount;
          // Draw down the active month first, then the rollover months behind it.
          for (let back = 0; back <= 12 && remaining > 0; back++) {
            const key = addMonths(month, -back);
            const allocation = tx.snapshot().budgetAllocations.find((a) => a.monthKey === key && a.categoryId === from);
            if (!allocation || allocation.assignedAmount <= 0) continue;
            const take = Math.min(allocation.assignedAmount, remaining);
            await upsertAllocation(tx, key, from, allocation.assignedAmount - take, allocation.rolloverEnabled ?? rolloverOf(from));
            remaining -= take;
          }
          if (remaining > 0) throw new Error("Not enough available in the source.");
        }
      });
      await refresh();
    },

    autoAssign: async (month) => {
      const computed = computeBudgetTimeline(buildSnapshotIndex(db.snapshot()), addMonths(month, -6), month).at(-1);
      if (!computed) return;
      const plan = planAutoAssign({ computed, categories: snapshot().categories });
      await db.withTransaction(async (tx) => {
        for (const row of plan) {
          const category = tx.snapshot().categories.find((c) => c.id === row.categoryId);
          await upsertAllocation(tx, month, row.categoryId, row.assigned, category?.rollover ?? true);
        }
      });
      await refresh();
    },

    recordTrade: async (t) => {
      let seededCache = false;
      await db.withTransaction(async (tx) => {
        const side = t.tradeSide ?? t.side ?? "BUY";
        const walletId = t.walletId ?? t.cashWalletId ?? "";
        const index = buildSnapshotIndex(tx.snapshot());
        const asset = index.assetsById.get(t.assetId);
        const fee = roundHalfEven(t.feeAmount ?? t.fee ?? 0);
        if (!Number.isFinite(t.quantity) || t.quantity <= 0) throw new Error("Amount must be greater than zero.");
        if (!Number.isFinite(t.pricePerUnit) || t.pricePerUnit <= 0) throw new Error("Price per unit must be greater than zero.");
        if (!Number.isFinite(fee) || fee < 0) throw new Error("Fee cannot be negative.");

        let quantity = t.quantity;
        if (side === "SELL") {
          const held = computePortfolio(index).holdings.find((h) => h.asset.id === t.assetId)?.quantity ?? 0;
          if (!validateSellQuantity(held, quantity)) {
            throw new Error("Sell quantity exceeds held position.");
          }
          if (quantity > held) quantity = held;
        }

        const avgCost = averageCost(index, t.assetId);
        const gross = roundHalfEven(quantity * t.pricePerUnit);
        const cashImpact = side === "BUY" ? gross + fee : side === "SELL" ? gross - fee : gross;
        if (side === "SELL" && cashImpact < 0) throw new Error("Fee cannot exceed gross proceeds.");

        const accounting = side === "SELL"
          ? sellAccounting(index, t.assetId, quantity, cashImpact)
          : { avgCost, costBasisDelta: buyCostBasis(quantity, t.pricePerUnit, fee), realizedPnl: 0, priorRealized: 0 };
        const id = uid("trd");
        const transactionId = `tx-trade-${id}`;
        const stamp = db.clock.next();
        const entries = postAssetTrade({
          id: transactionId, assetId: t.assetId, walletId, side,
          quantity, pricePerUnit: t.pricePerUnit, fee,
          date: t.date ?? MONTH + "-01", currency: "IDR", fxRate: 1, avgCost: accounting.avgCost,
        }, { hlcTimestamp: stamp, deviceId: db.deviceId });
        await tx.transactions.upsert({
          id: transactionId, date: t.date ?? MONTH + "-01", payee: asset?.symbol ?? t.assetId, type: side === "BUY" ? "INVESTMENT_BUY" : "INVESTMENT_SELL",
          walletId, amount: Math.abs(cashImpact), currency: "IDR", fxRate: 1, status: "CLEARED",
          imported: false, hlcTimestamp: stamp, deviceId: db.deviceId, deletedAt: null,
        });
        await tx.assetTrades.upsert({
          ...t, id, transactionId, walletId, tradeSide: side, side, quantity, feeAmount: fee, fee,
          costBasisDelta: accounting.costBasisDelta, realizedPnl: accounting.realizedPnl, cashWalletId: walletId,
          hlcTimestamp: stamp, deviceId: db.deviceId, deletedAt: null,
        });
        for (const entry of entries) await tx.journalEntries.upsert(entry);

        // Device-local fallback cache when offline with no price yet (non-CRDT, never writes journal entries).
        if (asset && priceOf(asset, tx.snapshot().marketPrices) <= 0) {
          const nowIso = new Date().toISOString();
          await tx.marketPrices.upsert({
            symbol: asset.symbol,
            key: `${asset.symbol}/IDR`,
            assetClass: asset.assetClass,
            price: t.pricePerUnit,
            currencyCode: "IDR",
            quoteCurrency: "IDR",
            baseCurrency: "IDR",
            priceInBase: t.pricePerUnit,
            updatedAt: nowIso,
            fetchedAt: nowIso,
            isStale: true,
          });
          seededCache = true;
        }
      });
      if (seededCache) {
        const prices = await db.marketPrices.list();
        mirrorLocalStorage(() => saveMarketCache(prices));
      }
      await refresh();
    },

    addAsset: async (input) => {
      const symbol = normalizeSymbol(input.symbol, input.assetClass);
      if (!symbol) throw new Error("Symbol is required.");
      if (findDuplicateAsset(snapshot().assets, symbol, input.assetClass)) {
        throw new Error(`Asset ${symbol} is already registered.`);
      }
      const asset: Asset = {
        id: uid("ast"),
        symbol,
        name: input.name.trim() || symbol,
        assetClass: input.assetClass,
        currencyCode: input.currencyCode,
        walletId: input.walletId,
        hlcTimestamp: db.clock.next(),
        deviceId: db.deviceId,
        deletedAt: null,
      };
      await db.assets.upsert(asset);
      await refresh();
      return asset;
    },

    setBuybackOverride: async (assetId, price) => {
      // Device-local cache fill only: never touches journal entries or the CRDT oplog.
      const asset = snapshot().assets.find((a) => a.id === assetId);
      if (!asset) return;
      const cached = snapshot().marketPrices.find((p) => p.symbol === asset.symbol);
      const updated = applyBuybackOverride(cached, price);
      if (!updated) return;
      await db.marketPrices.upsert(updated);
      const prices = await db.marketPrices.list();
      mirrorLocalStorage(() => saveMarketCache(prices));
      await refresh();
    },

    setProviderEnabled: (id, enabled) => {
      const settings = get().marketSettings;
      const enabledProviders = enabled
        ? [...new Set([...settings.enabledProviders, id])]
        : settings.enabledProviders.filter((p) => p !== id);
      persistMarketSettings({ ...settings, enabledProviders });
      set({ marketSettings: { ...settings, enabledProviders } });
    },

    setApiKey: (id, key) => {
      const settings = get().marketSettings;
      const apiKeys = { ...settings.apiKeys, [id]: key };
      persistMarketSettings({ ...settings, apiKeys });
      set({ marketSettings: { ...settings, apiKeys } });
    },

    removeApiKey: (id) => {
      const settings = get().marketSettings;
      const apiKeys = { ...settings.apiKeys };
      delete apiKeys[id];
      persistMarketSettings({ ...settings, apiKeys });
      set({ marketSettings: { ...settings, apiKeys } });
    },

    setProviderPreference: (domain, provider) => {
      const settings = get().marketSettings;
      const preferredProviders = { ...settings.preferredProviders };
      if (provider === "AUTO") delete preferredProviders[domain];
      else preferredProviders[domain] = provider;
      persistMarketSettings({ ...settings, preferredProviders });
      set({ marketSettings: { ...settings, preferredProviders } });
    },

    setSymbolOverride: (key, value) => {
      const settings = get().marketSettings;
      const symbolOverrides = { ...settings.symbolOverrides };
      if (value.trim()) symbolOverrides[key] = value.trim();
      else delete symbolOverrides[key];
      persistMarketSettings({ ...settings, symbolOverrides });
      set({ marketSettings: { ...settings, symbolOverrides } });
    },

    testProviderConnection: (id, key) => {
      const { apiKeys, symbolOverrides } = get().marketSettings;
      const effectiveKeys = key !== undefined ? { ...apiKeys, [id]: key } : apiKeys;
      return testCoreProvider(id, { fetch: marketFetch, apiKeys: effectiveKeys, symbolOverrides });
    },

    syncMarketPrices: async ({ force = false } = {}) => {
      if (get().marketSync.syncing) return;
      set((state) => ({ marketSync: { ...state.marketSync, syncing: true, error: null } }));
      try {
        const snap = snapshot();
        const enabledAssetClasses = get().features.investments
          ? get().assetClasses.filter((a) => a.enabled).flatMap((a) => a.classes)
          : [];
        const requests = collectPriceRequests(snap, get().baseCurrency, { enabledAssetClasses });
        const current = new Date();
        const due = force ? requests : requests.filter((request) => {
          const cached = snap.marketPrices.find((p) => p.key === request.key);
          return !cached || !isCacheFresh(cached, current, 5 * 60_000);
        });
        const settings = get().marketSettings;
        const preferredProviders = Object.fromEntries(
          Object.entries(settings.preferredProviders).filter(([, value]) => value && value !== "AUTO"),
        ) as Record<MarketDomain, ProviderId>;
        const extraProviders = get().pluginsSafeMode ? [] : await pluginHost.buildPluginMarketProviders();
        const result = await syncCoreMarketPrices(due, snap.marketPrices, {
          fetch: marketFetch,
          baseCurrency: get().baseCurrency,
          enabledProviders: settings.enabledProviders,
          extraProviders,
          apiKeys: settings.apiKeys,
          preferredProviders,
          symbolOverrides: settings.symbolOverrides,
          signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(30_000) : undefined,
        });
        await db.withTransaction(async (tx) => {
          for (const price of result.prices) await tx.marketPrices.upsert(price as MarketPrice);
        });
        const prices = await db.marketPrices.list();
        mirrorLocalStorage(() => saveMarketCache(prices));
        set({
          marketSync: {
            syncing: false,
            lastSyncedAt: new Date().toISOString(),
            error: result.errors.length ? `${result.errors.length} provider error(s)` : null,
          },
        });
        await refresh();
      } catch (error) {
        set((state) => ({
          marketSync: {
            syncing: false,
            lastSyncedAt: state.marketSync.lastSyncedAt,
            error: error instanceof Error ? error.message : "Market sync failed",
          },
        }));
      }
    },

    togglePayoffStrategy: async () => {
      const plan = snapshot().debtPayoffPlans[0];
      const next: PayoffStrategy = plan.strategy === "AVALANCHE" ? "SNOWBALL" : "AVALANCHE";
      await db.debtPayoffPlans.upsert({ ...plan, strategy: next, extraMonthlyBudget: plan.monthlyExtraBudget ?? plan.extraMonthlyBudget });
      await refresh();
    },

    setExtraBudget: async (amount) => {
      const plan = snapshot().debtPayoffPlans[0];
      await db.debtPayoffPlans.upsert({ ...plan, monthlyExtraBudget: amount, extraMonthlyBudget: amount });
      await refresh();
    },

    addWallet: async (w) => {
      await db.createWallet({
        id: uid("wal"),
        name: w.name,
        typeId: w.typeId,
        currency: w.currency,
        institution: w.institution,
        initialBalance: w.openingBalance ?? w.initialBalance,
        includeInZbb: w.includeInZbb,
        includeInNetWorth: w.includeInNetWorth,
        isEmergencyFund: w.isEmergencyFund,
        liquidityTier: w.liquidityTier,
        creditLimit: w.creditLimit,
        statementDueDay: w.statementDueDay,
        group: w.group,
        icon: w.icon,
      });
      await refresh();
    },

    addAccount: async ({ name, group, currency, openingBalance, creditLimit, statementDueDay, includeInZbb }) => {
      const meta = ACCOUNT_GROUP_META[group];
      const fxRate = fxRateToBase(currency, useHerTa.getState().prices);
      const balanceInIdr = currency === "IDR" ? openingBalance : roundHalfEven(openingBalance * fxRate);
      await get().addWallet({
        typeId: meta.typeId,
        name: name.trim(),
        currency,
        institution: name.trim().split(" ")[0] || "Other",
        initialBalance: balanceInIdr,
        openingBalance: balanceInIdr,
        group,
        icon: meta.icon,
        isEmergencyFund: group === "Emergency Fund",
        statementDueDay,
        includeInZbb,
        creditLimit: group === "Credit Cards" ? creditLimit : undefined,
      });
    },

    archiveWallet: async (id) => {
      const wallet = snapshot().wallets.find((w) => w.id === id);
      if (wallet) await db.wallets.upsert({ ...wallet, isArchived: true, archived: true });
      await refresh();
    },

    addDebt: async (d) => {
      const stamp = db.clock.next();
      await db.debtProfiles.upsert({
        ...d, id: uid("debt"), debtType: d.debtType ?? "AMORTIZING_LOAN",
        principalInitial: d.principalInitial ?? d.principal ?? 0,
        interestRateApr: d.interestRateApr ?? d.apr ?? 0,
        interestCompounding: d.interestCompounding ?? "MONTHLY",
        isIncludedInPlanner: d.isIncludedInPlanner ?? true,
        hlcTimestamp: stamp, deviceId: db.deviceId, deletedAt: null,
      });
      await refresh();
    },

    postDebtPayment: async (d) => {
      await db.postDebtPayment({ ...d, id: d.id || uid("tx-debt"), principal: Math.round(d.principal), interest: Math.round(d.interest), fee: Math.round(d.fee) });
      await refresh();
    },

    updateHealthSettings: async (patch) => {
      const current = snapshot().healthCheckupSettings[0];
      if (!current) throw new Error("Health settings are not initialized.");
      await db.healthCheckupSettings.upsert({ ...current, ...patch });
      await refresh();
    },

    setEmergencyFundSource: async (kind, id) => {
      await db.withTransaction(async (tx) => {
        // Mutually exclusive: activating one source clears the flag everywhere else.
        const stamp = db.clock.next();
        const current = tx.snapshot();
        for (const wallet of current.wallets.filter((w) => w.isEmergencyFund)) {
          await tx.wallets.upsert({ ...wallet, isEmergencyFund: kind === "wallet" && wallet.id === id, includeInZbb: kind === "wallet" && wallet.id === id ? false : wallet.includeInZbb, hlcTimestamp: stamp });
        }
        if (kind === "wallet" && id) {
          const wallet = current.wallets.find((w) => w.id === id);
          if (!wallet) throw new Error("Unknown emergency wallet.");
          await tx.wallets.upsert({ ...wallet, isEmergencyFund: true, includeInZbb: false, hlcTimestamp: stamp });
        }
        for (const category of current.categories.filter((c) => c.isEmergencyFund && !c.isSystemManaged)) {
          await tx.categories.upsert({ ...category, isEmergencyFund: kind === "envelope" && category.id === id, hlcTimestamp: stamp });
        }
        if (kind === "envelope" && id) {
          const category = current.categories.find((c) => c.id === id);
          if (!category) throw new Error("Unknown emergency envelope.");
          await tx.categories.upsert({ ...category, isEmergencyFund: true, hlcTimestamp: stamp });
        }
      });
      await refresh();
    },

    addRecurring: async (r) => {
      const stamp = db.clock.next();
      const id = uid("rec");
      await db.recurringSchedules.upsert({
        ...r, id, frequency: r.frequency ?? "MONTHLY", nextDueDate: r.nextDueDate ?? r.nextDue ?? "",
        payee: r.payee ?? r.name, type: r.type ?? "EXPENSE",
        hlcTimestamp: stamp, deviceId: db.deviceId, deletedAt: null,
      });
      await refresh();
    },

    updateRecurring: async (id, patch) => {
      const row = snapshot().recurringSchedules.find((r) => r.id === id);
      if (row) await db.recurringSchedules.upsert({ ...row, ...patch });
      await refresh();
    },

    deleteRecurring: async (id) => {
      await db.recurringSchedules.remove(id);
      await refresh();
    },

    postRecurring: async (id) => {
      await db.withTransaction(async (tx) => {
        const r = tx.snapshot().recurringSchedules.find((x) => x.id === id);
        if (!r) return;
        const nextDue = advanceDue(r.nextDueDate ?? r.nextDue ?? "", scheduleFrequency(r), r.everyMonths ?? 1);
        await tx.postTransaction(toRequest({
          id: uid("tx"), date: r.nextDueDate ?? r.nextDue ?? "", type: r.type ?? "EXPENSE",
          payee: r.payee, walletId: r.walletId, amount: r.amount, categoryId: r.categoryId,
        }));
        await tx.recurringSchedules.upsert({ ...r, nextDueDate: nextDue, nextDue });
      });
      await refresh();
    },

    skipRecurring: async (id) => {
      const r = snapshot().recurringSchedules.find((x) => x.id === id);
      if (!r) return;
      const next = advanceDue(r.nextDueDate ?? r.nextDue ?? "", scheduleFrequency(r), r.everyMonths ?? 1);
      await db.recurringSchedules.upsert({ ...r, nextDueDate: next, nextDue: next });
      await refresh();
    },

    toggleRecurringAuto: async (id) => {
      const r = snapshot().recurringSchedules.find((x) => x.id === id);
      if (r) await db.recurringSchedules.upsert({ ...r, autoPost: !r.autoPost });
      await refresh();
    },

    addRule: async (r) => {
      const stamp = db.clock.next();
      await db.categorizationRules.upsert({
        ...r, id: uid("rule"), priority: snapshot().categorizationRules.length + 1,
        keywordPattern: r.keywordPattern ?? r.pattern ?? "", pattern: r.pattern ?? r.keywordPattern ?? "",
        hlcTimestamp: stamp, deviceId: db.deviceId, deletedAt: null,
      });
      await refresh();
    },

    addCategoryGroup: async (name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      await db.categoryGroups.upsert({
        id: uid("grp"),
        name: trimmed,
        kind: "LIVING",
        hlcTimestamp: db.clock.next(),
        deviceId: db.deviceId,
        deletedAt: null,
      });
      await refresh();
    },

    renameCategoryGroup: async (id, name) => {
      const current = snapshot().categoryGroups.find((g) => g.id === id);
      if (!current) return;
      await db.categoryGroups.upsert({ ...current, name: name.trim() || current.name });
      await refresh();
    },

    deleteCategoryGroup: async (id) => {
      if (snapshot().categories.some((c) => c.groupId === id)) return;
      await db.categoryGroups.remove(id);
      await refresh();
    },

    addCategory: async ({ name, groupId, icon, rollover, monthlyTarget }) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      const stamp = db.clock.next();
      await db.categories.upsert({
        id: uid("cat"), name: trimmed, groupId, categoryGroup: groupId,
        defaultFlow: "OUTFLOW", cashflowClass: "DISCRETIONARY_EXPENSE",
        isSystemManaged: false, isEmergencyFund: false, isArchived: false, archived: false,
        monthlyTarget: monthlyTarget ?? 0, rollover: rollover ?? false, icon,
        hlcTimestamp: stamp, deviceId: db.deviceId, deletedAt: null,
      });
      await refresh();
    },

    updateCategory: async (id, patch) => {
      const category = snapshot().categories.find((c) => c.id === id);
      if (category) await db.categories.upsert({ ...category, ...patch });
      await refresh();
    },

    deleteCategory: async (id) => {
      if ([CC_BILL_CATEGORY_ID, "cat-income"].includes(id)) return;
      await db.categories.remove(id);
      await refresh();
    },

    reorderCategory: async (fromId, toId) => {
      const rows = moveById(snapshot().categories, fromId, toId);
      await db.withTransaction(async (tx) => {
        for (const row of rows) await tx.categories.upsert(row);
      });
      await refresh();
    },

    saveRule: async (rule) => {
      const stamp = db.clock.next();
      const rows = snapshot().categorizationRules;
      if (rule.id) {
        const existing = rows.find((r) => r.id === rule.id);
        if (existing) await db.categorizationRules.upsert({ ...existing, ...rule, keywordPattern: rule.keywordPattern ?? rule.pattern ?? existing.keywordPattern });
      } else {
        await db.categorizationRules.upsert({
          ...rule, id: uid("rule"), priority: rows.length + 1,
          keywordPattern: rule.keywordPattern ?? rule.pattern ?? "",
          hlcTimestamp: stamp, deviceId: db.deviceId, deletedAt: null,
        });
      }
      await refresh();
    },

    deleteRule: async (id) => {
      await db.withTransaction(async (tx) => {
        await tx.categorizationRules.remove(id);
        const remaining = (await tx.categorizationRules.list()).map((r, i) => ({ ...r, priority: i + 1 }));
        for (const r of remaining) await tx.categorizationRules.upsert(r);
      });
      await refresh();
    },

    toggleRule: async (id) => {
      const rule = snapshot().categorizationRules.find((r) => r.id === id);
      if (rule) await db.categorizationRules.upsert({ ...rule, active: !(rule.active ?? true) });
      await refresh();
    },

    reorderRule: async (fromId, toId) => {
      const rows = moveById(snapshot().categorizationRules, fromId, toId).map((r, i) => ({ ...r, priority: i + 1 }));
      await db.withTransaction(async (tx) => {
        for (const r of rows) await tx.categorizationRules.upsert(r);
      });
      await refresh();
    },

    importStatementFile: async (file, walletId, options) => {
      try {
        const currency = snapshot().wallets.find((w) => w.id === walletId)?.currency ?? "IDR";
        const content = /\.csv$/i.test(file.name) ? await file.text() : await file.arrayBuffer();
        const parsed = await parseStatement({
          content, filename: file.name, walletId, currency,
          sheetName: options?.sheetName, dateFormat: options?.dateFormat, mapping: options?.mapping,
        });
        const deduped = await dedupeRows(parsed.rows, walletId, liveImportHashes(snapshot().transactions));
        const rows = buildImportedRows({
          deduped,
          rules: snapshot().categorizationRules,
          walletId,
          currency,
          fxRate: fxRateToBase(currency, snapshot().marketPrices),
        });
        set({
          importRows: rows,
          importMeta: {
            presetId: parsed.presetId,
            presetLabel: parsed.presetLabel,
            format: parsed.format,
            sheetNames: parsed.sheetNames,
            warnings: parsed.warnings,
            skipped: parsed.skipped,
            walletId,
          },
          importError: parsed.warnings.length ? parsed.warnings.join(" ") : null,
        });
      } catch (error) {
        set({ importError: error instanceof Error ? error.message : "Import failed." });
      }
    },

    acceptImportRow: (id, accepted) =>
      set((s) => ({ importRows: s.importRows.map((r) => (r.id === id ? { ...r, accepted } : r)) })),

    setImportCategory: (id, categoryId) =>
      set((s) => ({ importRows: s.importRows.map((r) => (r.id === id ? { ...r, suggestedCategoryId: categoryId } : r)) })),

    setImportType: (id, type) =>
      set((s) => ({ importRows: s.importRows.map((r) => (r.id === id ? { ...r, transactionTypeId: type } : r)) })),

    setImportTransferWallet: (id, toWalletId) =>
      set((s) => ({ importRows: s.importRows.map((r) => (r.id === id ? { ...r, toWalletId } : r)) })),

    saveRuleFromRow: async (id) => {
      const row = get().importRows.find((r) => r.id === id);
      if (!row || !row.suggestedCategoryId) return;
      const pattern = (row.rawDescription ?? row.payee).trim();
      if (!pattern) return;
      await get().saveRule({
        pattern,
        keywordPattern: pattern,
        matchType: "CONTAINS",
        categoryId: row.suggestedCategoryId,
        targetCategoryId: row.suggestedCategoryId,
        targetTransactionTypeId: row.transactionTypeId,
        hlcTimestamp: db.clock.next(),
        deviceId: db.deviceId,
        deletedAt: null,
      });
      const rules = snapshot().categorizationRules;
      const walletId = get().importMeta?.walletId ?? "";
      set((s) => ({
        importRows: s.importRows.map((r) => {
          if (r.suggestedCategoryId) return r;
          const match = categorizeRow(
            { description: r.rawDescription ?? r.payee, walletId, inflow: r.inflow, amount: r.amount },
            rules,
          );
          return match ? {
            ...r,
            suggestedCategoryId: match.categoryId ?? r.suggestedCategoryId,
            transactionTypeId: match.transactionTypeId ?? r.transactionTypeId,
            matchedRuleId: match.matchedRuleId,
            matchedPattern: match.matchedPattern,
            matchType: match.matchType,
          } : r;
        }),
      }));
    },

    commitImport: async (walletId) => {
      const rows = get().importRows.filter((r) => r.accepted && r.suggestedCategoryId);
      if (rows.length === 0) return;
      const seen = liveImportHashes(snapshot().transactions);
      await db.withTransaction(async (tx) => {
        for (const r of rows) {
          if (r.importHash && seen.has(r.importHash)) continue;
          const currency = r.currency ?? "IDR";
          const fxRate = currency === "IDR" ? 1 : fxRateToBase(currency, tx.snapshot().marketPrices);
          const nativeAmount = r.nativeAmount ?? r.amount;
          const baseAmount = currency === "IDR" ? nativeAmount : roundHalfEven(nativeAmount * fxRate);
          await tx.postTransaction(toRequest({
            id: uid("tx-imp"),
            date: r.date,
            type: r.transactionTypeId ?? (r.inflow ? "INCOME" : "EXPENSE"),
            payee: r.payee,
            walletId: walletId ?? get().importMeta?.walletId ?? "",
            toWalletId: r.toWalletId,
            amount: baseAmount,
            nativeAmount,
            currency,
            fxRate,
            categoryId: r.suggestedCategoryId ?? undefined,
            importHash: r.importHash,
          }));
          if (r.importHash) seen.add(r.importHash);
        }
      });
      set({ importRows: [], importMeta: null, importError: null });
      await refresh();
    },

    saveIbkrConfig: (patch) => {
      const next: IbkrFlexConfig = {
        ...get().ibkrConfig,
        ...patch,
      };
      persistIbkrConfig(next);
      set((s) => ({
        ibkrConfig: next,
        ibkrSync: { ...s.ibkrSync, lastSyncedAt: next.lastSyncedAt },
      }));
    },

    clearIbkrConfig: () => {
      mirrorLocalStorage(clearIbkrConfigStorage);
      void db.localConfig.remove(LOCAL_KEYS.ibkr);
      set({
        ibkrConfig: { ...DEFAULT_IBKR_CONFIG },
        ibkrPreview: null,
        ibkrSync: {
          syncing: false,
          testing: false,
          lastSyncedAt: null,
          error: null,
          errorCode: null,
          browserFallback: !isTauriRuntime(),
          lastResult: null,
        },
      });
    },

    testIbkrConnection: async () => {
      const config = get().ibkrConfig;
      set((s) => ({ ibkrSync: { ...s.ibkrSync, testing: true, error: null, errorCode: null } }));
      const primaryBaseUrl = config.host === "gdcdyn" ? IBKR_FALLBACK_BASE_URL : IBKR_PRIMARY_BASE_URL;
      const fallbackBaseUrl = config.host === "gdcdyn" ? IBKR_PRIMARY_BASE_URL : IBKR_FALLBACK_BASE_URL;
      const connector = new IbkrFlexConnector({
        transport: ibkrHttpTransport,
        primaryBaseUrl,
        fallbackBaseUrl,
      });
      try {
        const result = await connector.fetchStatement({ token: config.token, queryId: config.queryId });
        const nextConfig: IbkrFlexConfig = { ...config, lastSyncedAt: result.fetchedAt };
        persistIbkrConfig(nextConfig);
        set((s) => ({
          ibkrConfig: nextConfig,
          ibkrSync: {
            ...s.ibkrSync,
            testing: false,
            lastSyncedAt: result.fetchedAt,
            error: null,
            errorCode: null,
            browserFallback: false,
          },
        }));
        return {
          ok: true,
          message: `Connected (${result.parsed.trades.length} trades, ${result.parsed.cashTransactions.length} cash events).`,
        };
      } catch (err) {
        const flexErr = err instanceof IbkrFlexError
          ? err
          : new IbkrFlexError("OFFLINE_OR_CORS", err instanceof Error ? err.message : "IBKR connection failed.", { token: config.token });
        const safeMessage = redactFlexSecret(flexErr.message, config.token);
        const browserFallback = flexErr.code === "OFFLINE_OR_CORS";
        set((s) => ({
          ibkrSync: {
            ...s.ibkrSync,
            testing: false,
            error: safeMessage,
            errorCode: flexErr.code,
            browserFallback,
          },
        }));
        return { ok: false, code: flexErr.code, message: safeMessage, browserFallback };
      }
    },

    fetchIbkrFlex: async (walletId) => {
      const config = get().ibkrConfig;
      const targetWalletId = walletId || config.defaultWalletId || snapshot().wallets.find((w) => !w.isArchived)?.id || "";
      set((s) => ({ ibkrSync: { ...s.ibkrSync, syncing: true, error: null, errorCode: null } }));
      const primaryBaseUrl = config.host === "gdcdyn" ? IBKR_FALLBACK_BASE_URL : IBKR_PRIMARY_BASE_URL;
      const fallbackBaseUrl = config.host === "gdcdyn" ? IBKR_PRIMARY_BASE_URL : IBKR_FALLBACK_BASE_URL;
      const connector = new IbkrFlexConnector({
        transport: ibkrHttpTransport,
        primaryBaseUrl,
        fallbackBaseUrl,
      });
      try {
        const fetched = await connector.fetchStatement({ token: config.token, queryId: config.queryId });
        const snap = snapshot();
        const baseCurrency = get().baseCurrency;
        const perIdr = ratesFromMarketPrices(snap.marketPrices);
        const basePerIdr = perIdr[baseCurrency] ?? 1;
        const fxRatesToBase: Record<string, number> = {};
        for (const [code, ratePerIdr] of Object.entries(perIdr)) {
          if (ratePerIdr > 0) fxRatesToBase[code] = basePerIdr / ratePerIdr;
        }
        const preview = await mapFlexStatementToPreview(fetched.parsed, {
          walletId: targetWalletId,
          baseCurrency,
          fxRatesToBase,
          existingAssets: snap.assets,
          existingTransactions: snap.transactions,
          existingTrades: snap.assetTrades,
          categories: snap.categories,
          rules: snap.categorizationRules,
        });
        const nextConfig: IbkrFlexConfig = { ...config, lastSyncedAt: fetched.fetchedAt };
        persistIbkrConfig(nextConfig);
        set((s) => ({
          ibkrConfig: nextConfig,
          ibkrPreview: preview,
          ibkrSync: {
            ...s.ibkrSync,
            syncing: false,
            lastSyncedAt: fetched.fetchedAt,
            error: null,
            errorCode: null,
            browserFallback: false,
          },
        }));
      } catch (err) {
        const flexErr = err instanceof IbkrFlexError
          ? err
          : new IbkrFlexError("OFFLINE_OR_CORS", err instanceof Error ? err.message : "IBKR Flex fetch failed.", { token: config.token });
        const safeMessage = redactFlexSecret(flexErr.message, config.token);
        set((s) => ({
          ibkrSync: {
            ...s.ibkrSync,
            syncing: false,
            error: safeMessage,
            errorCode: flexErr.code,
            browserFallback: flexErr.code === "OFFLINE_OR_CORS" || !isTauriRuntime(),
          },
        }));
      }
    },

    importIbkrFlexXml: async (xmlOrFile, walletId) => {
      set((s) => ({ ibkrSync: { ...s.ibkrSync, syncing: true, error: null, errorCode: null } }));
      try {
        const xml = typeof xmlOrFile === "string" ? xmlOrFile : await xmlOrFile.text();
        const parsed = parseFlexStatementXml(xml, get().ibkrConfig.token);
        const snap = snapshot();
        const baseCurrency = get().baseCurrency;
        const perIdr = ratesFromMarketPrices(snap.marketPrices);
        const basePerIdr = perIdr[baseCurrency] ?? 1;
        const fxRatesToBase: Record<string, number> = {};
        for (const [code, ratePerIdr] of Object.entries(perIdr)) {
          if (ratePerIdr > 0) fxRatesToBase[code] = basePerIdr / ratePerIdr;
        }
        const preview = await mapFlexStatementToPreview(parsed, {
          walletId,
          baseCurrency,
          fxRatesToBase,
          existingAssets: snap.assets,
          existingTransactions: snap.transactions,
          existingTrades: snap.assetTrades,
          categories: snap.categories,
          rules: snap.categorizationRules,
        });
        set((s) => ({
          ibkrPreview: preview,
          ibkrSync: {
            ...s.ibkrSync,
            syncing: false,
            error: null,
            errorCode: null,
          },
        }));
      } catch (err) {
        const flexErr = err instanceof IbkrFlexError
          ? err
          : new IbkrFlexError("MALFORMED_XML", err instanceof Error ? err.message : "Could not parse Flex XML.", {
            token: get().ibkrConfig.token,
          });
        set((s) => ({
          ibkrPreview: null,
          ibkrSync: {
            ...s.ibkrSync,
            syncing: false,
            error: redactFlexSecret(flexErr.message, get().ibkrConfig.token),
            errorCode: flexErr.code,
          },
        }));
      }
    },

    toggleIbkrCandidate: (id, accepted) =>
      set((s) => {
        if (!s.ibkrPreview) return s;
        return {
          ibkrPreview: {
            ...s.ibkrPreview,
            candidates: s.ibkrPreview.candidates.map((c) => (c.id === id ? { ...c, accepted } : c)),
          },
        };
      }),

    commitIbkrPreview: async (walletId) => {
      const preview = get().ibkrPreview;
      if (!preview) return null;
      const targetWalletId = walletId || preview.walletId || get().ibkrConfig.defaultWalletId;
      if (!targetWalletId) {
        set((s) => ({
          ibkrSync: { ...s.ibkrSync, error: "Select a target broker wallet before committing.", errorCode: null },
        }));
        return null;
      }
      const result = await commitIbkrImport(db, {
        candidates: preview.candidates,
        walletId: targetWalletId,
        baseCurrency: preview.baseCurrency,
      });
      const prices = await db.marketPrices.list();
      mirrorLocalStorage(() => saveMarketCache(prices));
      const nowIso = new Date().toISOString();
      const nextConfig: IbkrFlexConfig = { ...get().ibkrConfig, lastSyncedAt: nowIso };
      persistIbkrConfig(nextConfig);
      set((s) => ({
        ibkrConfig: nextConfig,
        ibkrPreview: null,
        ibkrSync: {
          ...s.ibkrSync,
          lastSyncedAt: nowIso,
          error: null,
          errorCode: null,
          lastResult: result,
        },
      }));
      await refresh();
      return result;
    },

    clearIbkrPreview: () => set({ ibkrPreview: null }),

    addWatchWallet: (input) => {
      const check = validateOnChainAddress(input.address, input.chain);
      if (!check.ok) throw new Error(check.reason);
      const existing = get().onChainWallets;
      if (existing.some((w) => w.chain === input.chain && isSameChainAddress(w.address, check.normalizedAddress, input.chain))) {
        throw new Error("This address is already watched on the selected chain.");
      }
      const entry: WatchWalletEntry = {
        id: uid("watch"),
        label: input.label.trim() || `${input.chain.toUpperCase()} Wallet`,
        chain: input.chain,
        address: check.normalizedAddress,
        linkedWalletId: input.linkedWalletId || undefined,
        trackedTokens: input.trackedTokens ?? [],
        lastSyncedAt: null,
      };
      const next = [...existing, entry];
      persistWatchWallets(next);
      set({ onChainWallets: next });
      return entry;
    },

    updateWatchWallet: (id, patch) => {
      const current = get().onChainWallets.find((w) => w.id === id);
      if (!current) return null;
      const chain = patch.chain ?? current.chain;
      const addressRaw = patch.address ?? current.address;
      const check = validateOnChainAddress(addressRaw, chain);
      if (!check.ok) throw new Error(check.reason);
      const duplicate = get().onChainWallets.some(
        (w) => w.id !== id && w.chain === chain && isSameChainAddress(w.address, check.normalizedAddress, chain),
      );
      if (duplicate) throw new Error("This address is already watched on the selected chain.");
      const updated: WatchWalletEntry = {
        ...current,
        label: patch.label !== undefined ? patch.label.trim() || current.label : current.label,
        chain,
        address: check.normalizedAddress,
        linkedWalletId: patch.linkedWalletId !== undefined ? patch.linkedWalletId || undefined : current.linkedWalletId,
        trackedTokens: patch.trackedTokens ?? current.trackedTokens,
      };
      const next = get().onChainWallets.map((w) => (w.id === id ? updated : w));
      persistWatchWallets(next);
      set({ onChainWallets: next });
      return updated;
    },

    removeWatchWallet: (id) => {
      const nextWallets = get().onChainWallets.filter((w) => w.id !== id);
      const nextSnapshots = get().onChainSnapshots.filter((s) => s.watchId !== id);
      persistWatchWallets(nextWallets);
      persistOnChainCache(nextSnapshots);
      set({ onChainWallets: nextWallets, onChainSnapshots: nextSnapshots });
    },

    setOnChainRpcUrl: (chain, url) => {
      const check = validateRpcUrl(url);
      if (!check.ok) throw new Error(check.reason);
      const next = { ...get().onChainRpcConfig };
      if (check.normalizedUrl) next[chain] = check.normalizedUrl;
      else delete next[chain];
      persistOnChainRpcConfig(next);
      set({ onChainRpcConfig: next });
    },

    syncOnChainBalances: async ({ force = false, transport } = {}) => {
      if (get().onChainSync.syncing) return;
      const entries = get().onChainWallets;
      if (entries.length === 0) {
        set((s) => ({ onChainSync: { ...s.onChainSync, syncing: false, error: null, errors: [] } }));
        return;
      }
      set((s) => ({ onChainSync: { ...s.onChainSync, syncing: true, error: null, errors: [] } }));
      try {
        const result = await syncCoreOnChainWallets(entries, get().onChainSnapshots, {
          transport: transport ?? onChainHttpTransport,
          customRpcUrls: get().onChainRpcConfig,
          force,
          signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(25_000) : undefined,
        });
        const snapById = new Map(result.snapshots.map((s) => [s.watchId, s]));
        const updatedWallets = entries.map((w) => {
          const snap = snapById.get(w.id);
          return snap && !snap.isStale ? { ...w, lastSyncedAt: snap.fetchedAt } : w;
        });
        persistWatchWallets(updatedWallets);
        persistOnChainCache(result.snapshots);
        set({
          onChainWallets: updatedWallets,
          onChainSnapshots: result.snapshots,
          onChainSync: {
            syncing: false,
            lastSyncedAt: result.fetchedAt,
            error: result.errors.length > 0 ? result.errors[0].message : null,
            errors: result.errors,
          },
        });
      } catch (err) {
        set((s) => ({
          onChainSync: {
            syncing: false,
            lastSyncedAt: s.onChainSync.lastSyncedAt,
            error: err instanceof Error ? err.message : "On-chain balance sync failed.",
            errors: s.onChainSync.errors,
          },
        }));
      }
    },

    reconcileOnChainPosition: async (input) => {
      const result = await commitOnChainReconciliation(db, {
        ...input,
        baseCurrency: input.baseCurrency ?? get().baseCurrency,
      });
      const prices = await db.marketPrices.list();
      mirrorLocalStorage(() => saveMarketCache(prices));
      await refresh();
      return result;
    },

    setLocale: async (locale) => {
      await persistUi({ locale });
      await refresh();
    },
    setThemeMode: async (themeMode) => {
      await persistUi({ themeMode });
    },
    setDisplayCurrency: async (displayCurrency) => {
      await persistUi({ displayCurrency });
    },
    setNumberTemplate: async (numberTemplate) => {
      await persistUi({ numberTemplate });
    },
    setBaseCurrency: async (baseCurrency) => {
      await persistAppSettings({ baseCurrency });
    },
    toggleMultiCurrency: async () => {
      await persistAppSettings({ isMultiCurrencyEnabled: !get().isMultiCurrencyEnabled });
    },
    toggleEnabledCurrency: async (code) => {
      if (code === "IDR") return;
      const current = get().enabledCurrencies;
      const enabledCurrencies = current.includes(code)
        ? current.filter((c) => c !== code)
        : [...current, code];
      await persistAppSettings({ enabledCurrencies });
    },
    toggleFeature: async (k) => {
      await persistAppSettings({ features: { ...get().features, [k]: !get().features[k] } });
    },
    toggleDockPin: async (id) => {
      const item = get().dock.find((d) => d.id === id);
      if (!item) return;
      await persistUi({ dock: withDockPin(get().dock, id, !item.pinned) });
    },
    setDockPinned: async (id, pinned) => {
      await persistUi({ dock: withDockPin(get().dock, id, pinned) });
    },
    reorderDock: async (fromId, toId) => {
      await persistUi({ dock: moveById(get().dock, fromId, toId) });
    },
    toggleAssetClass: async (id) => {
      await persistAppSettings({
        assetClasses: get().assetClasses.map((a) => (a.id === id ? { ...a, enabled: !a.enabled } : a)),
      });
    },
    reorderAssetClass: async (fromId, toId) => {
      await persistAppSettings({ assetClasses: moveById(get().assetClasses, fromId, toId) });
    },
    addAssetClass: async (name, icon) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      await persistAppSettings({
        assetClasses: [...get().assetClasses, { id: uid("custom"), name: trimmed, desc: "Custom asset class", icon, enabled: false, classes: [] }],
      });
    },
    setActiveMonth: (activeMonth) => set({ activeMonth }),

    resetAllData: async () => {
      const seed = buildCleanSnapshot();
      seed.appSettings = [defaultAppSettings()];
      await db.resetWithSeed(seed);
      clearIbkrConfigStorage();
      clearOnChainStorage();
      set({
        ...viewOf(db.snapshot(), "en"),
        ...syncViewOf(db.snapshot(), db.deviceId, null),
        importRows: [], importMeta: null, importError: null,
        ibkrConfig: { ...DEFAULT_IBKR_CONFIG },
        ibkrPreview: null,
        ibkrSync: {
          syncing: false,
          testing: false,
          lastSyncedAt: null,
          error: null,
          errorCode: null,
          browserFallback: !isTauriRuntime(),
          lastResult: null,
        },
        onChainWallets: [],
        onChainRpcConfig: {},
        onChainSnapshots: [],
        onChainSync: { syncing: false, lastSyncedAt: null, error: null, errors: [] },
        netWorthHistory: [], cashflowHistory: [],
        locale: "en", themeMode: "light", displayCurrency: "IDR", numberTemplate: "id-dot-comma",
        baseCurrency: "IDR",
        isMultiCurrencyEnabled: false, enabledCurrencies: ["IDR", "USD"],
        features: { strictZeroBudgeting: true, investments: true, debtPayoff: true, healthCheckup: true },
        dock: dockDefaults, assetClasses: assetClassDefaults, activeMonth: monthKey(new Date()),
        marketSettings: { ...DEFAULT_MARKET_SETTINGS, enabledProviders: [...DEFAULT_MARKET_SETTINGS.enabledProviders] },
        marketSync: { syncing: false, lastSyncedAt: null, error: null },
        cloudSync: {
          supported: syncTransport !== null,
          loading: false,
          busy: false,
          error: null,
          status: null,
          platformInfo: get().cloudSync.platformInfo,
          connection: null,
          inspection: null,
          testResult: null,
          recoveryKey: null,
        },
        isHydrated: true,
        resetGeneration: get().resetGeneration + 1,
        installedPlugins: [],
        pluginsSafeMode: false,
        activeThemePluginId: null,
        pluginBusy: false,
        pluginLastError: null,
        pluginSecretStatus: {},
        pluginConnectorResults: {},
        desktopLayout: undefined,
        mobileLayout: undefined,
      } as Partial<HerTaState>);
      rebindPluginHost();
      (pluginHostOverrides.themeHost ?? defaultThemeHost).clearTheme();
      await writeLocalConfig(db, LOCAL_KEYS.ui, defaultUiPreferences());
    },

    previewPluginBundle: (raw, source = { kind: "file" }) => {
      const validated = validatePluginBundle(raw);
      if (!validated.ok) {
        const msg = validated.issues.map((i) => `${i.path}: ${i.message}`).join("; ");
        throw new Error(`Invalid plugin bundle: ${msg}`);
      }
      return { bundle: validated.value, source };
    },

    fetchPluginBundleFromUrl: async (rawUrl) => {
      set({ pluginBusy: true, pluginLastError: null });
      try {
        const { resolvedUrl, resolvedHost } = normalizePluginUrl(rawUrl);
        const fetcher = pluginHostOverrides.httpFetch ?? pluginHttpFetchBridge;
        const response = await fetcher({ url: resolvedUrl, method: "GET" }, [resolvedHost]);
        if (!response.ok) {
          throw new Error(`Failed to fetch plugin bundle (HTTP ${response.status}).`);
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(response.body);
        } catch {
          throw new Error("Remote file is not valid JSON.");
        }
        const validated = validatePluginBundle(parsed);
        if (!validated.ok) {
          const msg = validated.issues.map((i) => `${i.path}: ${i.message}`).join("; ");
          throw new Error(`Invalid plugin bundle: ${msg}`);
        }
        set({ pluginBusy: false, pluginLastError: null });
        return {
          bundle: validated.value,
          source: { kind: "url", location: resolvedUrl },
          resolvedUrl,
          resolvedHost,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to fetch plugin bundle.";
        set({ pluginBusy: false, pluginLastError: message });
        throw new Error(message);
      }
    },

    confirmInstallPlugin: async (bundle, source, enableImmediately) => {
      set({ pluginBusy: true, pluginLastError: null });
      try {
        const record = await pluginHost.installPluginBundle(bundle, source, { enabled: enableImmediately });
        if (enableImmediately && bundle.theme && !get().pluginsSafeMode) {
          await pluginHost.setActiveThemePlugin(record.id);
        }
        const installedPlugins = await pluginHost.listInstalled();
        const activeThemePluginId = await pluginHost.getActiveThemePluginId();
        const pluginSecretStatus = await loadPluginSecretStatusMap(installedPlugins);
        set({
          installedPlugins,
          activeThemePluginId,
          pluginSecretStatus,
          pluginBusy: false,
          pluginLastError: null,
        });
        return record;
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to install plugin.";
        set({ pluginBusy: false, pluginLastError: message });
        throw new Error(message);
      }
    },

    togglePluginEnabled: async (pluginId, enabled) => {
      set({ pluginBusy: true, pluginLastError: null });
      try {
        if (enabled) await pluginHost.enablePlugin(pluginId);
        else await pluginHost.disablePlugin(pluginId);
        const installedPlugins = await pluginHost.listInstalled();
        const activeThemePluginId = await pluginHost.getActiveThemePluginId();
        set({ installedPlugins, activeThemePluginId, pluginBusy: false });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to update plugin state.";
        set({ pluginBusy: false, pluginLastError: message });
        throw new Error(message);
      }
    },

    uninstallPlugin: async (pluginId) => {
      set({ pluginBusy: true, pluginLastError: null });
      try {
        await pluginHost.uninstallPlugin(pluginId);
        const installedPlugins = await pluginHost.listInstalled();
        const activeThemePluginId = await pluginHost.getActiveThemePluginId();
        const pluginSecretStatus = await loadPluginSecretStatusMap(installedPlugins);
        const nextResults = { ...get().pluginConnectorResults };
        delete nextResults[pluginId];
        set({
          installedPlugins,
          activeThemePluginId,
          pluginSecretStatus,
          pluginConnectorResults: nextResults,
          pluginBusy: false,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to uninstall plugin.";
        set({ pluginBusy: false, pluginLastError: message });
        throw new Error(message);
      }
    },

    setActiveThemePlugin: async (pluginId) => {
      set({ pluginBusy: true, pluginLastError: null });
      try {
        await pluginHost.setActiveThemePlugin(pluginId);
        const activeThemePluginId = await pluginHost.getActiveThemePluginId();
        set({ activeThemePluginId, pluginBusy: false });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to apply theme plugin.";
        set({ pluginBusy: false, pluginLastError: message });
        throw new Error(message);
      }
    },

    setPluginsSafeMode: async (enabled) => {
      set({ pluginBusy: true, pluginLastError: null });
      try {
        await pluginHost.setSafeMode(enabled);
        set({ pluginsSafeMode: enabled, pluginBusy: false });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to toggle Safe Mode.";
        set({ pluginBusy: false, pluginLastError: message });
        throw new Error(message);
      }
    },

    savePluginSecret: async (pluginId, key, value) => {
      const trimmed = value.trim();
      if (!trimmed) throw new Error("Secret value cannot be empty.");
      await pluginHost.savePluginSecret(pluginId, key, trimmed);
      const installedPlugins = await pluginHost.listInstalled();
      const pluginSecretStatus = await loadPluginSecretStatusMap(installedPlugins);
      set({ pluginSecretStatus, pluginLastError: null });
    },

    deletePluginSecret: async (pluginId, key) => {
      await pluginHost.deletePluginSecret(pluginId, key);
      const installedPlugins = await pluginHost.listInstalled();
      const pluginSecretStatus = await loadPluginSecretStatusMap(installedPlugins);
      set({ pluginSecretStatus, pluginLastError: null });
    },

    runPluginImporter: async (pluginId, file, walletId) => {
      set({ pluginBusy: true, pluginLastError: null, importError: null });
      try {
        const currency = snapshot().wallets.find((w) => w.id === walletId)?.currency ?? "IDR";
        const content = await file.text();
        const { rows: statementRows, warnings } = await pluginHost.runImporterPlugin(pluginId, {
          filename: file.name,
          content,
        });
        const deduped = await dedupeRows(statementRows, walletId, liveImportHashes(snapshot().transactions));
        const rows = buildImportedRows({
          deduped,
          rules: snapshot().categorizationRules,
          walletId,
          currency,
          fxRate: fxRateToBase(currency, snapshot().marketPrices),
        });
        const record = get().installedPlugins.find((p) => p.id === pluginId);
        set({
          importRows: rows,
          importMeta: {
            presetId: `plugin:${pluginId}`,
            presetLabel: record?.bundle.manifest.name ?? pluginId,
            format: "csv",
            sheetNames: [],
            warnings,
            skipped: 0,
            walletId,
          },
          importError: warnings.length ? warnings.join(" ") : null,
          pluginBusy: false,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Plugin importer failed.";
        set({ importError: message, pluginLastError: message, pluginBusy: false });
      }
    },

    runPluginConnector: async (pluginId, action, params) => {
      set({ pluginBusy: true, pluginLastError: null });
      try {
        const snap = snapshot();
        const index = buildSnapshotIndex(snap);
        const activeMonth = get().activeMonth;
        const portfolio = computePortfolio(index);
        const netWorth = computeNetWorthNow(index, portfolio);
        const budgetMonth = computeBudgetTimeline(index, addMonths(activeMonth, -6), activeMonth).at(-1);
        const fullSlice: Record<string, unknown> = {
          wallets: snap.wallets.filter((w) => !w.deletedAt),
          transactions: snap.transactions.filter((t) => !t.deletedAt),
          budgets: budgetMonth ?? { readyToAssign: 0, totalAssigned: 0, envelopes: [] },
          portfolio,
          debts: snap.debtProfiles.filter((d) => !d.deletedAt),
          health: { settings: snap.healthCheckupSettings[0] ?? null },
          netWorth,
        };
        const res = await pluginHost.runConnectorPlugin(pluginId, action, fullSlice, params);
        let draftedCount = 0;
        if (res.normalizedImportRows && res.normalizedImportRows.length > 0) {
          const targetWallet =
            snap.wallets.find((w) => !w.deletedAt && !w.isArchived) ?? snap.wallets[0];
          const walletId = targetWallet?.id ?? "";
          const currency = targetWallet?.currency ?? get().baseCurrency;
          const deduped = await dedupeRows(
            res.normalizedImportRows,
            walletId,
            liveImportHashes(snap.transactions),
          );
          const rows = buildImportedRows({
            deduped,
            rules: snap.categorizationRules,
            walletId,
            currency,
            fxRate: fxRateToBase(currency, snap.marketPrices),
          });
          draftedCount = rows.length;
          const record = get().installedPlugins.find((p) => p.id === pluginId);
          set({
            importRows: rows,
            importMeta: {
              presetId: `plugin:${pluginId}`,
              presetLabel: record?.bundle.manifest.name ?? pluginId,
              format: "csv",
              sheetNames: [],
              warnings: [],
              skipped: 0,
              walletId,
            },
            importError: null,
          });
        }
        set((state) => ({
          pluginBusy: false,
          pluginLastError: null,
          pluginConnectorResults: {
            ...state.pluginConnectorResults,
            [pluginId]: {
              ok: res.ok,
              summary: res.summary,
              externalUrl: res.externalUrl,
              draftedCount,
              ranAt: new Date().toISOString(),
            },
          },
        }));
        return { ...res, draftedCount };
      } catch (error) {
        const message = error instanceof Error ? error.message : "Connector execution failed.";
        set((state) => ({
          pluginBusy: false,
          pluginLastError: message,
          pluginConnectorResults: {
            ...state.pluginConnectorResults,
            [pluginId]: {
              ok: false,
              summary: message,
              ranAt: new Date().toISOString(),
            },
          },
        }));
        throw new Error(message);
      }
    },

    setWorkspaceLayout: async (surface, layout) => {
      if (surface === "desktop") await persistAppSettings({ desktopLayout: layout });
      else await persistAppSettings({ mobileLayout: layout });
    },

    toggleWorkspaceCard: async (surface, cardId, visible) => {
      const defaults = defaultLayoutFor(surface);
      const current = surface === "desktop" ? get().desktopLayout : get().mobileLayout;
      const available = listAvailablePluginWidgets(get().installedPlugins, get().pluginsSafeMode);
      const { persisted } = resolveWorkspaceLayout(current, defaults, available, get().features);
      const next = persisted.map((item) => (item.id === cardId ? { ...item, visible } : item));
      await get().setWorkspaceLayout(surface, next);
    },

    moveWorkspaceCard: async (surface, cardId, direction) => {
      const defaults = defaultLayoutFor(surface);
      const current = surface === "desktop" ? get().desktopLayout : get().mobileLayout;
      const available = listAvailablePluginWidgets(get().installedPlugins, get().pluginsSafeMode);
      const { persisted } = resolveWorkspaceLayout(current, defaults, available, get().features);
      const idx = persisted.findIndex((item) => item.id === cardId);
      if (idx < 0) return;
      const targetIdx = direction === "up" ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= persisted.length) return;
      const next = [...persisted];
      const [moved] = next.splice(idx, 1);
      next.splice(targetIdx, 0, moved);
      await get().setWorkspaceLayout(surface, next);
    },

    updateWorkspaceCardPlacement: async (surface, cardId, patch) => {
      const defaults = defaultLayoutFor(surface);
      const current = surface === "desktop" ? get().desktopLayout : get().mobileLayout;
      const available = listAvailablePluginWidgets(get().installedPlugins, get().pluginsSafeMode);
      const { persisted } = resolveWorkspaceLayout(current, defaults, available, get().features);
      const next = persisted.map((item) => (item.id === cardId ? { ...item, ...patch, id: item.id } : item));
      await get().setWorkspaceLayout(surface, next);
    },

    addPluginWidgetToWorkspace: async (surface, pluginId, widgetId) => {
      const cardId = `plugin:${pluginId}:${widgetId}`;
      const record = get().installedPlugins.find((p) => p.id === pluginId);
      const meta = record?.bundle.layout?.widgets?.find((w) => w.id === widgetId);
      const defaults = defaultLayoutFor(surface);
      const current = surface === "desktop" ? get().desktopLayout : get().mobileLayout;
      const available = listAvailablePluginWidgets(get().installedPlugins, get().pluginsSafeMode);
      const { persisted } = resolveWorkspaceLayout(current, defaults, available, get().features);
      const existing = persisted.find((item) => item.id === cardId);
      const next = existing
        ? persisted.map((item) => (item.id === cardId ? { ...item, visible: true } : item))
        : [
            ...persisted,
            {
              id: cardId,
              visible: true,
              span: meta?.defaultSpan ?? "full",
              ...(surface === "desktop" ? { column: meta?.defaultColumn ?? "aside" } : {}),
            },
          ];
      await get().setWorkspaceLayout(surface, next);
    },

    removePluginWidgetFromWorkspace: async (surface, cardId) => {
      const defaults = defaultLayoutFor(surface);
      const current = surface === "desktop" ? get().desktopLayout : get().mobileLayout;
      const available = listAvailablePluginWidgets(get().installedPlugins, get().pluginsSafeMode);
      const { persisted } = resolveWorkspaceLayout(current, defaults, available, get().features);
      const next = persisted.filter((item) => item.id !== cardId);
      await get().setWorkspaceLayout(surface, next);
    },

    applyPluginLayoutPreset: async (pluginId) => {
      const record = get().installedPlugins.find((p) => p.id === pluginId && p.enabled);
      const preset = record?.bundle.layout;
      if (!preset) throw new Error(`Layout plugin "${pluginId}" is not enabled.`);
      const available = listAvailablePluginWidgets(get().installedPlugins, get().pluginsSafeMode);
      const patch: Partial<AppSettings> = {};
      if (preset.desktop) {
        patch.desktopLayout = resolveWorkspaceLayout(
          preset.desktop,
          DEFAULT_DESKTOP_LAYOUT,
          available,
          get().features,
        ).persisted;
      }
      if (preset.mobile) {
        patch.mobileLayout = resolveWorkspaceLayout(
          preset.mobile,
          DEFAULT_MOBILE_LAYOUT,
          available,
          get().features,
        ).persisted;
      }
      if (patch.desktopLayout || patch.mobileLayout) {
        await persistAppSettings(patch);
      }
    },

    resetWorkspaceLayout: async (surface) => {
      await get().setWorkspaceLayout(surface, defaultLayoutFor(surface));
    },

    runPluginWidget: async (pluginId, widgetId) => {
      const snap = snapshot();
      const index = buildSnapshotIndex(snap);
      const activeMonth = get().activeMonth;
      const portfolio = computePortfolio(index);
      const netWorth = computeNetWorthNow(index, portfolio);
      const budgetMonth = computeBudgetTimeline(index, addMonths(activeMonth, -6), activeMonth).at(-1);
      const fullSlice: Record<string, unknown> = {
        wallets: snap.wallets.filter((w) => !w.deletedAt),
        transactions: snap.transactions.filter((t) => !t.deletedAt),
        budgets: budgetMonth ?? { readyToAssign: 0, totalAssigned: 0, envelopes: [] },
        portfolio,
        debts: snap.debtProfiles.filter((d) => !d.deletedAt),
        health: { settings: snap.healthCheckupSettings[0] ?? null },
        netWorth,
      };
      return pluginHost.runWidgetPlugin(pluginId, widgetId, fullSlice);
    },
  };
});

/**
 * Async bootstrap: binds the store to a database, migrates legacy
 * localStorage mirrors into localConfig, and loads persisted settings.
 */
export async function hydrateHerTaStore(
  database?: HerTaDatabase,
  injectedSyncTransport?: MultiProviderSyncTransport,
  injectedPluginHostOptions?: Partial<PluginHostOptions>,
): Promise<void> {
  clearAutoSyncTimer();
  if (database) {
    db = database;
    syncTransport = injectedSyncTransport ?? null;
  } else if (isTauriRuntime()) {
    const seed = buildCleanSnapshot();
    seed.appSettings = [defaultAppSettings()];
    const transport = createTauriSqliteTransport();
    syncTransport = transport;
    db = await createSqliteDatabase(transport, {
      seed,
      deviceId: resolveDeviceId([]),
    });
  } else {
    syncTransport = injectedSyncTransport ?? null;
  }
  const seed = db.snapshot();
  const deviceId = resolveDeviceId(seed.syncMetadata);
  if (!seed.syncMetadata.some((row) => row.key === DEVICE_ID_KEY)) {
    await db.syncMetadata.upsert({ key: DEVICE_ID_KEY, value: deviceId });
  }
  if (!seed.appSettings.some((row) => row.id === APP_SETTINGS_ID)) {
    await db.appSettings.upsert(defaultAppSettings());
  }
  const localMap = new Map(seed.localConfig.map((row) => [row.key, row.valueJson]));
  const readJson = async <T,>(key: string, legacy: T): Promise<T> => {
    const raw = localMap.get(key);
    if (raw !== undefined) {
      try {
        return JSON.parse(raw) as T;
      } catch {
        return legacy;
      }
    }
    await writeLocalConfig(db, key, legacy);
    return legacy;
  };
  const ui = await readJson<UiPreferences>(LOCAL_KEYS.ui, loadUiPreferencesMirror() ?? defaultUiPreferences());
  const marketSettings = await readJson(LOCAL_KEYS.market, loadMarketSettings());
  const ibkrConfig = await readJson(LOCAL_KEYS.ibkr, loadIbkrConfig());
  const onChainRpcConfig = await readJson(LOCAL_KEYS.onchainRpc, loadOnChainRpcConfig());
  const onChainSnapshots = await readJson(LOCAL_KEYS.onchainCache, loadOnChainCache());
  let onChainWallets: WatchWalletEntry[] = seed.watchWallets
    .filter((w) => !w.deletedAt)
    .map((w) => ({
      id: w.id,
      label: w.label,
      chain: w.chain as WatchWalletEntry["chain"],
      address: w.address,
      linkedWalletId: w.linkedWalletId,
      trackedTokens: w.trackedTokens,
      lastSyncedAt: w.lastSyncedAt,
    }));
  if (seed.watchWallets.length === 0) {
    const legacyWallets = loadWatchWallets();
    for (const entry of legacyWallets) await db.watchWallets.upsert(watchWalletRecord(entry));
    onChainWallets = legacyWallets;
  }
  rebindPluginHost(injectedPluginHostOptions ?? {});
  const installedPlugins = await pluginHost.listInstalled();
  const pluginsSafeMode = await pluginHost.getSafeMode();
  const activeThemePluginId = await pluginHost.getActiveThemePluginId();
  const pluginSecretStatus = await loadPluginSecretStatusMap(installedPlugins);
  const resolvedThemeHost = (injectedPluginHostOptions?.themeHost ?? defaultThemeHost);
  if (pluginsSafeMode || !activeThemePluginId) {
    resolvedThemeHost.clearTheme();
  } else {
    const activeThemeRec = installedPlugins.find((p) => p.id === activeThemePluginId && p.enabled && p.bundle.theme);
    if (activeThemeRec?.bundle.theme) resolvedThemeHost.applyTheme(activeThemeRec.bundle.theme);
    else resolvedThemeHost.clearTheme();
  }

  useHerTa.setState({
    ...viewOf(db.snapshot(), ui.locale),
    ...syncViewOf(db.snapshot(), db.deviceId, null),
    locale: ui.locale,
    themeMode: ui.themeMode,
    displayCurrency: ui.displayCurrency ?? "IDR",
    numberTemplate: ui.numberTemplate ?? "id-dot-comma",
    dock: ui.dock ?? dockDefaults,
    marketSettings,
    ibkrConfig,
    ibkrSync: {
      syncing: false,
      testing: false,
      lastSyncedAt: ibkrConfig.lastSyncedAt,
      error: null,
      errorCode: null,
      browserFallback: !isTauriRuntime(),
      lastResult: null,
    },
    onChainWallets,
    onChainRpcConfig,
    onChainSnapshots,
    onChainSync: {
      syncing: false,
      lastSyncedAt: onChainSnapshots[0]?.fetchedAt ?? null,
      error: null,
      errors: [],
    },
    cloudSync: {
      supported: syncTransport !== null,
      loading: syncTransport !== null,
      busy: false,
      error: null,
      status: null,
      platformInfo: null,
      connection: null,
      inspection: null,
      testResult: null,
      recoveryKey: null,
    },
    installedPlugins,
    pluginsSafeMode,
    activeThemePluginId,
    pluginBusy: false,
    pluginLastError: null,
    pluginSecretStatus,
    pluginConnectorResults: {},
    isHydrated: true,
  } as Partial<HerTaState>);
  if (syncTransport) await useHerTa.getState().refreshSyncStatus();
}

/** Current calendar month key (YYYY-MM) — the default "now" for dashboards. */
export const currentMonth = monthKey(new Date());
export { CC_BILL_CATEGORY_ID };
