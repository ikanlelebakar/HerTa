/**
 * Phase 2/3 persistence seam. Async Repository<T> matches the SQLite API;
 * InMemoryRepository is its RAM implementation and createSqliteDatabase adds a
 * write-through Tauri SQLite mirror. All multi-entity writes (transaction +
 * journal_entries + crdt_oplog) go through withTransaction.
 *
 * Stage 3A-2/3B-1: SqliteDatabase loads all 23 tables through a SqliteTransport,
 * flushes each write unit (including crdt_oplog) before swapping its mirror,
 * restores HLC monotonicity, seeds idempotently via syncMetadata, and exposes
 * typed delta apply/export/conflict methods with mirror rehydration.
 */
import type {
  AppSettings,
  Asset,
  AssetLot,
  AssetTrade,
  CategorizationRule,
  CrdtOplogEntry,
  BudgetAllocation,
  Category,
  CategoryGroup,
  DebtPayoffPlan,
  DebtPaymentInput,
  DebtProfile,
  FinanceSnapshot,
  HealthCheckupSettings,
  JournalEntry,
  LocalConfigEntry,
  MarketPrice,
  OplogOperation,
  RecurringTemplate,
  SyncMetadata,
  Transaction,
  WatchWallet,
  Wallet,
  WalletType,
  TransactionTypeMeta,
  SyncConflict,
  SyncConflictChoice,
  SyncDeltaOp,
  SyncDeltaPacket,
  ApplyDeltaReport,
} from "@herta/core-engine";
import {
  buildSnapshotIndex,
  createWalletRecord,
  marketPriceCacheKey,
  postDebtPayment,
  postTransaction as postCoreTransaction,
  roundHalfEven,
  validateDebtPayment,
  validatePostingInput,
  type WalletInput,
} from "@herta/core-engine";

export type TableName = keyof FinanceSnapshot;

// ── Row specs: one source of truth for columns, encoding and mappers ─────────

type RowFieldKind = "scalar" | "boolean" | "json";

interface RowField {
  field: string;
  column: string;
  kind?: RowFieldKind;
}

const field = (fieldName: string, column: string, kind: RowFieldKind = "scalar"): RowField => ({
  field: fieldName,
  column,
  kind,
});

const ROW_SPECS: Record<TableName, RowField[]> = {
  walletTypes: [
    field("id", "id"), field("name", "name"), field("accountingNature", "accounting_nature"),
    field("icon", "icon"), field("sortOrder", "sort_order"), field("isArchived", "is_archived", "boolean"),
    field("kind", "kind"), field("liquidity", "liquidity"), field("countsAsAsset", "counts_as_asset", "boolean"),
    field("hlcTimestamp", "hlc_timestamp"), field("deviceId", "device_id"), field("deletedAt", "deleted_at"),
  ],
  wallets: [
    field("id", "id"), field("typeId", "wallet_type_id"), field("name", "name"),
    field("currency", "currency_code"), field("institution", "institution_name"),
    field("initialBalance", "initial_balance"), field("openingBalance", "opening_balance"),
    field("includeInNetWorth", "include_in_net_worth", "boolean"),
    field("includeInZbb", "include_in_zbb", "boolean"), field("liquidityTier", "liquidity_tier"),
    field("isEmergencyFund", "is_emergency_fund", "boolean"), field("colorHex", "color_hex"),
    field("isArchived", "is_archived", "boolean"), field("archived", "archived", "boolean"),
    field("group", "account_group"), field("icon", "icon"),
    field("statementDueDay", "statement_due_day"), field("creditLimit", "credit_limit"),
    field("publicAddress", "public_address"),
    field("hlcTimestamp", "hlc_timestamp"), field("deviceId", "device_id"), field("deletedAt", "deleted_at"),
  ],
  transactionTypes: [
    field("id", "id"), field("name", "name"), field("flowBehavior", "flow_behavior"),
    field("requiresCategory", "requires_category", "boolean"), field("isArchived", "is_archived", "boolean"),
    field("hlcTimestamp", "hlc_timestamp"), field("deviceId", "device_id"), field("deletedAt", "deleted_at"),
  ],
  categoryGroups: [
    field("id", "id"), field("name", "name"), field("kind", "kind"),
    field("hlcTimestamp", "hlc_timestamp"), field("deviceId", "device_id"), field("deletedAt", "deleted_at"),
  ],
  categories: [
    field("id", "id"), field("parentId", "parent_id"), field("name", "name"), field("nameId", "name_id"),
    field("label", "label"), field("categoryGroup", "category_group"), field("defaultFlow", "default_flow"),
    field("cashflowClass", "cashflow_class"), field("linkedWalletId", "linked_wallet_id"),
    field("isSystemManaged", "is_system_managed", "boolean"),
    field("isEmergencyFund", "is_emergency_fund", "boolean"), field("icon", "icon"), field("colorHex", "color_hex"),
    field("isArchived", "is_archived", "boolean"), field("archived", "archived", "boolean"),
    field("groupId", "group_id"), field("monthlyTarget", "monthly_target"),
    field("rollover", "rollover", "boolean"), field("sortOrder", "sort_order"),
    field("hlcTimestamp", "hlc_timestamp"), field("deviceId", "device_id"), field("deletedAt", "deleted_at"),
  ],
  transactions: [
    field("id", "id"), field("transactionTypeId", "transaction_type_id"),
    field("transactionDate", "transaction_date"), field("date", "date"), field("payee", "payee"),
    field("note", "note"), field("status", "status"), field("importSource", "import_source"),
    field("importHash", "import_hash"), field("type", "type"), field("walletId", "wallet_id"),
    field("toWalletId", "to_wallet_id"), field("categoryId", "category_id"), field("amount", "amount"),
    field("nativeAmount", "native_amount"), field("currency", "currency"), field("fxRate", "fx_rate"),
    field("splits", "splits_json", "json"), field("imported", "imported", "boolean"),
    field("createdAt", "created_at"),
    field("hlcTimestamp", "hlc_timestamp"), field("deviceId", "device_id"), field("deletedAt", "deleted_at"),
  ],
  journalEntries: [
    field("id", "id"), field("transactionId", "transaction_id"), field("walletId", "wallet_id"),
    field("categoryId", "category_id"), field("assetId", "asset_id"), field("entrySide", "entry_side"),
    field("entryRole", "entry_role"), field("amount", "amount"), field("signedAmount", "signed_amount"),
    field("currencyCode", "currency_code"), field("exchangeRate", "exchange_rate"),
    field("baseSignedAmount", "base_signed_amount"), field("memo", "memo"),
    field("hlcTimestamp", "hlc_timestamp"), field("deviceId", "device_id"), field("deletedAt", "deleted_at"),
  ],
  categorizationRules: [
    field("id", "id"), field("keywordPattern", "keyword_pattern"), field("matchType", "match_type"),
    field("targetCategoryId", "target_category_id"), field("targetTransactionTypeId", "target_transaction_type_id"),
    field("priority", "priority"), field("pattern", "pattern"), field("categoryId", "category_id"),
    field("active", "active", "boolean"), field("walletId", "wallet_id"), field("direction", "direction"),
    field("minMinorAmount", "min_minor_amount"), field("maxMinorAmount", "max_minor_amount"),
    field("targetPayee", "target_payee"), field("transferWalletId", "transfer_wallet_id"),
    field("hlcTimestamp", "hlc_timestamp"), field("deviceId", "device_id"), field("deletedAt", "deleted_at"),
  ],
  budgetAllocations: [
    field("id", "id"), field("monthKey", "month_key"), field("categoryId", "category_id"),
    field("assignedAmount", "assigned_amount"), field("rolloverEnabled", "rollover_enabled", "boolean"),
    field("targetType", "target_type"), field("targetAmount", "target_amount"), field("targetDate", "target_date"),
    field("month", "month"), field("assigned", "assigned"),
    field("hlcTimestamp", "hlc_timestamp"), field("deviceId", "device_id"), field("deletedAt", "deleted_at"),
  ],
  recurringSchedules: [
    field("id", "id"), field("name", "name"), field("walletId", "wallet_id"), field("categoryId", "category_id"),
    field("transactionTypeId", "transaction_type_id"), field("amount", "amount"), field("frequency", "frequency"),
    field("nextDueDate", "next_due_date"), field("autoPost", "auto_post", "boolean"),
    field("payee", "payee"), field("type", "type"), field("everyMonths", "every_months"),
    field("nextDue", "next_due"),
    field("hlcTimestamp", "hlc_timestamp"), field("deviceId", "device_id"), field("deletedAt", "deleted_at"),
  ],
  assets: [
    field("id", "id"), field("symbol", "symbol"), field("name", "name"), field("assetClass", "asset_class"),
    field("currencyCode", "currency_code"), field("priceSource", "price_source"),
    field("publicAddress", "public_address"), field("metadataJson", "metadata_json"),
    field("currency", "currency"), field("walletId", "wallet_id"),
    field("manualBuybackPrice", "manual_buyback_price"),
    field("hlcTimestamp", "hlc_timestamp"), field("deviceId", "device_id"), field("deletedAt", "deleted_at"),
  ],
  assetLots: [
    field("id", "id"), field("assetId", "asset_id"), field("quantity", "quantity"),
    field("costBasisPerUnit", "cost_basis_per_unit"), field("openedAt", "opened_at"),
    field("hlcTimestamp", "hlc_timestamp"), field("deviceId", "device_id"), field("deletedAt", "deleted_at"),
  ],
  assetTrades: [
    field("id", "id"), field("transactionId", "transaction_id"), field("assetId", "asset_id"),
    field("walletId", "wallet_id"), field("tradeSide", "trade_side"), field("quantity", "quantity"),
    field("pricePerUnit", "price_per_unit"), field("feeAmount", "fee_amount"),
    field("costBasisDelta", "cost_basis_delta"), field("realizedPnl", "realized_pnl"),
    field("side", "side"), field("date", "date"), field("fee", "fee"),
    field("cashWalletId", "cash_wallet_id"),
    field("hlcTimestamp", "hlc_timestamp"), field("deviceId", "device_id"), field("deletedAt", "deleted_at"),
  ],
  marketPrices: [
    field("key", "key"), field("symbol", "symbol"), field("price", "price"),
    field("currencyCode", "currency_code"), field("manualOverridePrice", "manual_override_price"),
    field("updatedAt", "updated_at"), field("currency", "currency"), field("asOf", "as_of"),
    field("assetClass", "asset_class"), field("quoteCurrency", "quote_currency"),
    field("baseCurrency", "base_currency"), field("priceInBase", "price_in_base"),
    field("providerId", "provider_id"), field("providerTier", "provider_tier"),
    field("fetchedAt", "fetched_at"), field("isStale", "is_stale", "boolean"),
  ],
  debtProfiles: [
    field("id", "id"), field("walletId", "wallet_id"), field("debtType", "debt_type"),
    field("principalInitial", "principal_initial"), field("interestRateApr", "interest_rate_apr"),
    field("interestCompounding", "interest_compounding"), field("minimumPayment", "minimum_payment"),
    field("dueDayOfMonth", "due_day_of_month"), field("isIncludedInPlanner", "is_included_in_planner", "boolean"),
    field("name", "name"), field("principal", "principal"), field("apr", "apr"), field("dueDay", "due_day"),
    field("hlcTimestamp", "hlc_timestamp"), field("deviceId", "device_id"), field("deletedAt", "deleted_at"),
  ],
  debtPayoffPlans: [
    field("id", "id"), field("strategy", "strategy"), field("monthlyExtraBudget", "monthly_extra_budget"),
    field("customPriorityJson", "custom_priority_json"), field("extraMonthlyBudget", "extra_monthly_budget"),
    field("hlcTimestamp", "hlc_timestamp"), field("deviceId", "device_id"), field("deletedAt", "deleted_at"),
  ],
  healthCheckupSettings: [
    field("id", "id"), field("emergencyFundTargetMonths", "emergency_fund_target_months"),
    field("savingsRateTargetPct", "savings_rate_target_pct"), field("debtServiceMaxPct", "debt_service_max_pct"),
    field("liquidityMinMonths", "liquidity_min_months"),
    field("evaluationWindowMonths", "evaluation_window_months"), field("windowMonths", "window_months"),
    field("savingsRatioTarget", "savings_ratio_target"),
    field("debtServiceRatioTarget", "debt_service_ratio_target"),
    field("liquidityMonthsTarget", "liquidity_months_target_json", "json"),
    field("hlcTimestamp", "hlc_timestamp"), field("deviceId", "device_id"), field("deletedAt", "deleted_at"),
  ],
  watchWallets: [
    field("id", "id"), field("label", "label"), field("chain", "chain"), field("address", "address"),
    field("linkedWalletId", "linked_wallet_id"),
    field("trackedTokens", "tracked_tokens_json", "json"), field("lastSyncedAt", "last_synced_at"),
    field("hlcTimestamp", "hlc_timestamp"), field("deviceId", "device_id"), field("deletedAt", "deleted_at"),
  ],
  appSettings: [
    field("id", "id"), field("baseCurrency", "base_currency"),
    field("isMultiCurrencyEnabled", "is_multi_currency_enabled", "boolean"),
    field("enabledCurrencies", "enabled_currencies_json", "json"),
    field("features", "features_json", "json"),
    field("assetClasses", "asset_classes_json", "json"),
    field("desktopLayout", "desktop_layout_json", "json"),
    field("mobileLayout", "mobile_layout_json", "json"),
    field("hlcTimestamp", "hlc_timestamp"), field("deviceId", "device_id"), field("deletedAt", "deleted_at"),
  ],
  localConfig: [
    field("key", "key"), field("valueJson", "value_json"), field("updatedAt", "updated_at"),
  ],
  crdtOplog: [
    field("opId", "op_id"), field("tableName", "table_name"), field("recordId", "record_id"),
    field("operation", "operation"), field("payloadJson", "payload_json"),
    field("hlcTimestamp", "hlc_timestamp"), field("deviceId", "device_id"),
    field("isSynced", "is_synced", "boolean"), field("createdAt", "created_at"),
    field("baseHlc", "base_hlc"), field("batchId", "batch_id"),
    field("supersedesHlcsJson", "supersedes_hlcs_json"),
  ],
  syncMetadata: [field("key", "key"), field("value", "value")],
  syncConflicts: [
    field("id", "id"), field("entityType", "entity_type"), field("tableName", "table_name"),
    field("recordId", "record_id"), field("localHlc", "local_hlc"), field("remoteHlc", "remote_hlc"),
    field("remoteDeviceId", "remote_device_id"), field("localPayloadJson", "local_payload_json"),
    field("remotePayloadJson", "remote_payload_json"), field("status", "status"),
    field("createdAt", "created_at"), field("resolvedAt", "resolved_at"),
  ],
};

/** Canonical snake_case DDL column names per table (crdt_oplog payload_json + SQLite). */
export const SCHEMA_MAP: Record<TableName, Record<string, string>> = Object.fromEntries(
  (Object.entries(ROW_SPECS) as [TableName, RowField[]][]).map(([table, fields]) => [
    table,
    Object.fromEntries(fields.map((entry) => [entry.field, entry.column])),
  ]),
) as Record<TableName, Record<string, string>>;

/** Optional foreign-key domain fields: "" / undefined become SQL NULL. */
const FK_FIELDS: Record<TableName, Set<string>> = {
  walletTypes: new Set(),
  wallets: new Set(["typeId"]),
  transactionTypes: new Set(),
  categoryGroups: new Set(),
  categories: new Set(["parentId", "linkedWalletId", "groupId"]),
  transactions: new Set(["transactionTypeId", "walletId", "toWalletId", "categoryId"]),
  journalEntries: new Set(["transactionId", "walletId", "categoryId", "assetId"]),
  categorizationRules: new Set([
    "targetCategoryId", "targetTransactionTypeId", "categoryId", "walletId", "transferWalletId",
  ]),
  budgetAllocations: new Set(["categoryId"]),
  recurringSchedules: new Set(["walletId", "categoryId", "transactionTypeId"]),
  assets: new Set(["walletId"]),
  assetLots: new Set(["assetId"]),
  assetTrades: new Set(["transactionId", "assetId", "walletId", "cashWalletId"]),
  marketPrices: new Set(),
  debtProfiles: new Set(["walletId"]),
  debtPayoffPlans: new Set(),
  healthCheckupSettings: new Set(),
  watchWallets: new Set(["linkedWalletId"]),
  appSettings: new Set(),
  localConfig: new Set(),
  crdtOplog: new Set(),
  syncMetadata: new Set(),
  syncConflicts: new Set(),
};

/** Domain FKs whose TypeScript type explicitly allows null (kept on read). */
const EXPLICIT_NULL_FK_FIELDS: Partial<Record<TableName, Set<string>>> = {
  journalEntries: new Set(["walletId", "categoryId", "assetId"]),
};

/** Tables that must never emit crdt_oplog entries, even across devices. */
export const DEVICE_LOCAL_TABLES: readonly TableName[] = [
  "marketPrices", "syncMetadata", "crdtOplog", "localConfig", "syncConflicts",
];
const DEVICE_LOCAL = new Set<TableName>(DEVICE_LOCAL_TABLES);

const TABLE_ORDER: TableName[] = [
  "walletTypes", "wallets", "transactionTypes", "categoryGroups", "categories", "transactions", "journalEntries",
  "categorizationRules", "budgetAllocations", "recurringSchedules", "assets", "assetLots", "assetTrades",
  "marketPrices", "debtProfiles", "debtPayoffPlans", "healthCheckupSettings", "watchWallets", "appSettings",
  "localConfig", "crdtOplog", "syncMetadata", "syncConflicts",
];

/** Physical SQLite names, matching the Rust schema allowlist and sync wire format. */
const TABLE_SQL_NAMES: Record<TableName, string> = {
  walletTypes: "wallet_types",
  wallets: "wallets",
  transactionTypes: "transaction_types",
  categoryGroups: "category_groups",
  categories: "categories",
  transactions: "transactions",
  journalEntries: "journal_entries",
  categorizationRules: "categorization_rules",
  budgetAllocations: "budget_allocations",
  recurringSchedules: "recurring_schedules",
  assets: "assets",
  assetLots: "asset_lots",
  assetTrades: "asset_trades",
  marketPrices: "market_price_cache",
  debtProfiles: "debt_profiles",
  debtPayoffPlans: "debt_payoff_plans",
  healthCheckupSettings: "health_checkup_settings",
  watchWallets: "watch_wallets",
  appSettings: "app_settings",
  localConfig: "local_config",
  crdtOplog: "crdt_oplog",
  syncMetadata: "sync_metadata",
  syncConflicts: "sync_conflicts",
};

const TABLE_BY_WIRE = new Map<string, TableName>();
for (const table of TABLE_ORDER) {
  TABLE_BY_WIRE.set(table, table);
  TABLE_BY_WIRE.set(TABLE_SQL_NAMES[table], table);
}

function resolveTableName(name: string): TableName | null {
  return TABLE_BY_WIRE.get(name) ?? null;
}


function encodeValue(value: unknown, kind: RowFieldKind = "scalar"): unknown {
  if (kind === "boolean") return value ? 1 : 0;
  if (kind === "json") return JSON.stringify(value);
  return value;
}

function decodeValue(value: unknown, kind: RowFieldKind = "scalar"): unknown {
  if (kind === "boolean") return value === 1 || value === true || value === "1";
  if (kind === "json") {
    if (typeof value !== "string") return value;
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

/** camelCase domain entity → snake_case SQLite row. Optional FKs become SQL NULL. */
export function toDbRow<T extends object>(table: TableName, entity: T): Record<string, unknown> {
  const source = entity as Record<string, unknown>;
  const row: Record<string, unknown> = {};
  for (const spec of ROW_SPECS[table]) {
    if (FK_FIELDS[table].has(spec.field)) {
      const value = source[spec.field];
      row[spec.column] = value === undefined || value === null || value === "" ? null : encodeValue(value, spec.kind);
      continue;
    }
    if (!(spec.field in source) || source[spec.field] === undefined) continue;
    row[spec.column] = encodeValue(source[spec.field], spec.kind);
  }
  return row;
}

/** snake_case SQLite row → camelCase domain entity. Optional FK NULLs restore as absent. */
export function fromDbRow<T = Record<string, unknown>>(table: TableName, row: Record<string, unknown>): T {
  const entity: Record<string, unknown> = {};
  for (const spec of ROW_SPECS[table]) {
    if (!(spec.column in row)) continue;
    const value = decodeValue(row[spec.column], spec.kind);
    if (value === null && FK_FIELDS[table].has(spec.field)) {
      if (EXPLICIT_NULL_FK_FIELDS[table]?.has(spec.field)) entity[spec.field] = null;
      continue;
    }
    entity[spec.field] = value;
  }
  return entity as T;
}

/** Serialize an entity with canonical DDL column names for oplog payload_json. */
export function toCanonicalPayload<T extends object>(table: TableName, entity: T): string {
  return JSON.stringify(toDbRow(table, entity));
}

// ── Hybrid Logical Clock ────────────────────────────────────────────────────

export interface HlcClock {
  next(): string;
  /** Advance the clock past a remote timestamp before merging its writes. */
  receive(remoteHlc: string): string;
}

const HLC_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)-(\d+)-(.+)$/;

/**
 * Hybrid Logical Clock with injectable time for deterministic tests.
 * Counter is zero-padded to 6 digits so TEXT ordering stays lexicographic up
 * to 999,999 operations per millisecond.
 */
export function createHlc(deviceId: string, now: () => Date = () => new Date()): HlcClock {
  let lastMs = 0;
  let counter = 0;
  const format = (ms: number, tick: number) => `${new Date(ms).toISOString()}-${String(tick).padStart(6, "0")}-${deviceId}`;
  return {
    next() {
      const ms = Math.max(now().getTime(), lastMs);
      counter = ms === lastMs ? counter + 1 : 0;
      lastMs = ms;
      return format(ms, counter);
    },
    receive(remoteHlc) {
      const match = HLC_RE.exec(remoteHlc);
      if (!match) return this.next();
      const remoteMs = Date.parse(match[1]);
      const remoteCounter = Number(match[2]);
      if (!Number.isFinite(remoteMs) || !Number.isFinite(remoteCounter)) return this.next();
      const nowMs = now().getTime();
      const ms = Math.max(nowMs, lastMs, remoteMs);
      if (ms === lastMs && ms === remoteMs) counter = Math.max(counter, remoteCounter) + 1;
      else if (ms === lastMs) counter += 1;
      else if (ms === remoteMs) counter = remoteCounter + 1;
      else counter = 0;
      lastMs = ms;
      return format(ms, counter);
    },
  };
}

// ── Repository contract ─────────────────────────────────────────────────────

export interface Repository<T> {
  list(): Promise<T[]>;
  get(id: string): Promise<T | null>;
  upsert(entity: T): Promise<void>;
  remove(id: string): Promise<void>;
}

interface TableStore<T> {
  data: Map<string, T>;
}

type OplogSink = (
  table: TableName,
  recordId: string,
  operation: OplogOperation,
  payload: string,
  baseHlc: string | null,
  hlcTimestamp: string,
) => void;

function randomUuid(): string {
  const source = globalThis.crypto as Crypto | undefined;
  if (source && typeof source.randomUUID === "function") return source.randomUUID();
  const bytes = new Uint8Array(16);
  for (let index = 0; index < 16; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** One staged row write inside a unit of work, ready for a single Rust batch. */
export interface DbMutation {
  table: TableName;
  recordId: string;
  operation: OplogOperation;
  row: Record<string, unknown> | null;
}

/** Everything a withTransaction block staged, in commit order. */
export interface CommitBatch {
  mutations: DbMutation[];
  oplog: CrdtOplogEntry[];
}

type MutationSink = (mutation: DbMutation) => void;

type Stores = {
  walletTypes: TableStore<WalletType>;
  wallets: TableStore<Wallet>;
  transactionTypes: TableStore<TransactionTypeMeta>;
  categoryGroups: TableStore<CategoryGroup>;
  categories: TableStore<Category>;
  transactions: TableStore<Transaction>;
  journalEntries: TableStore<JournalEntry>;
  categorizationRules: TableStore<CategorizationRule>;
  budgetAllocations: TableStore<BudgetAllocation>;
  recurringSchedules: TableStore<RecurringTemplate>;
  assets: TableStore<Asset>;
  assetLots: TableStore<AssetLot>;
  assetTrades: TableStore<AssetTrade>;
  marketPrices: TableStore<MarketPrice>;
  debtProfiles: TableStore<DebtProfile>;
  debtPayoffPlans: TableStore<DebtPayoffPlan>;
  healthCheckupSettings: TableStore<HealthCheckupSettings>;
  watchWallets: TableStore<WatchWallet>;
  appSettings: TableStore<AppSettings>;
  localConfig: TableStore<LocalConfigEntry>;
  crdtOplog: TableStore<CrdtOplogEntry>;
  syncMetadata: TableStore<SyncMetadata>;
  syncConflicts: TableStore<SyncConflict>;
};

interface TxContext {
  depth: number;
  mutations: DbMutation[];
  batchId: string;
}

class InMemoryRepository<T extends object> implements Repository<T> {
  constructor(
    private readonly store: TableStore<T>,
    private readonly table: TableName,
    private readonly getId: (entity: T) => string,
    private readonly sink: OplogSink,
    private readonly clock: HlcClock,
    private readonly deviceId: string,
    private readonly onMutation?: MutationSink,
  ) {}

  private isLive(row: T): boolean {
    return !("deletedAt" in row) || !row.deletedAt;
  }

  private normalize(entity: T): T {
    // market_price_cache is keyed by the canonical cache key, not the bare symbol.
    if (this.table === "marketPrices") {
      const price = entity as unknown as MarketPrice;
      return { ...price, key: marketPriceCacheKey(price) } as T;
    }
    return entity;
  }

  async list(): Promise<T[]> {
    return [...this.store.data.values()].filter((row) => this.isLive(row));
  }

  async get(id: string): Promise<T | null> {
    const row = this.store.data.get(id);
    return row && this.isLive(row) ? row : null;
  }

  async upsert(entity: T): Promise<void> {
    let row = this.normalize(entity);
    const id = this.getId(row);
    const previous = this.store.data.get(id) as Record<string, unknown> | undefined;
    const baseHlc = typeof previous?.hlcTimestamp === "string" ? previous.hlcTimestamp : null;
    let stamp: string | null = null;
    if (!DEVICE_LOCAL.has(this.table)) {
      stamp = this.clock.next();
      row = { ...(row as object), hlcTimestamp: stamp, deviceId: this.deviceId } as T;
    }
    const operation: OplogOperation =
      "deletedAt" in (row as object) && Boolean((row as { deletedAt?: string | null }).deletedAt)
        ? "DELETE"
        : "UPSERT";
    this.store.data.set(id, row);
    this.onMutation?.({ table: this.table, recordId: id, operation, row: toDbRow(this.table, row) });
    if (!DEVICE_LOCAL.has(this.table) && stamp) {
      this.sink(this.table, id, operation, toCanonicalPayload(this.table, row), baseHlc, stamp);
    }
  }

  async remove(id: string): Promise<void> {
    const row = this.store.data.get(id);
    if (!row) return;
    if ("deletedAt" in row) {
      const baseHlc = typeof (row as Record<string, unknown>).hlcTimestamp === "string"
        ? ((row as Record<string, unknown>).hlcTimestamp as string)
        : null;
      const stamp = this.clock.next();
      const tombstoned = {
        ...row,
        deletedAt: stamp,
        ...(DEVICE_LOCAL.has(this.table) ? {} : { hlcTimestamp: stamp, deviceId: this.deviceId }),
      } as T;
      this.store.data.set(id, tombstoned);
      this.onMutation?.({ table: this.table, recordId: id, operation: "DELETE", row: toDbRow(this.table, tombstoned) });
      if (!DEVICE_LOCAL.has(this.table)) {
        this.sink(this.table, id, "DELETE", toCanonicalPayload(this.table, tombstoned), baseHlc, stamp);
      }
    } else {
      this.store.data.delete(id);
      this.onMutation?.({ table: this.table, recordId: id, operation: "DELETE", row: null });
    }
  }
}

// ── Unit-of-work API ────────────────────────────────────────────────────────

export interface PostingRequest {
  id: string;
  date: string;
  type: string;
  amount: number;
  currency: string;
  fxRate: number;
  /** Original amount in the entry currency; base amount is `amount`. */
  nativeAmount?: number;
  walletId?: string;
  toWalletId?: string;
  categoryId?: string;
  splits?: { id: string; categoryId: string; amount: number }[];
  payee?: string;
  note?: string;
  importHash?: string;
}

export interface HerTaDatabase {
  walletTypes: Repository<WalletType>;
  wallets: Repository<Wallet>;
  transactionTypes: Repository<TransactionTypeMeta>;
  categoryGroups: Repository<CategoryGroup>;
  categories: Repository<Category>;
  transactions: Repository<Transaction>;
  journalEntries: Repository<JournalEntry>;
  categorizationRules: Repository<CategorizationRule>;
  budgetAllocations: Repository<BudgetAllocation>;
  recurringSchedules: Repository<RecurringTemplate>;
  assets: Repository<Asset>;
  assetLots: Repository<AssetLot>;
  assetTrades: Repository<AssetTrade>;
  marketPrices: Repository<MarketPrice>;
  debtProfiles: Repository<DebtProfile>;
  debtPayoffPlans: Repository<DebtPayoffPlan>;
  healthCheckupSettings: Repository<HealthCheckupSettings>;
  watchWallets: Repository<WatchWallet>;
  appSettings: Repository<AppSettings>;
  localConfig: Repository<LocalConfigEntry>;
  crdtOplog: Repository<CrdtOplogEntry>;
  syncMetadata: Repository<SyncMetadata>;
  syncConflicts: Repository<SyncConflict>;
  /** Unit of work: staged writes commit together or are discarded on error. Nested calls share the block. */
  withTransaction<T>(work: (tx: HerTaDatabase) => Promise<T>): Promise<T>;
  /** Staged mutations from the most recent committed unit of work (Stage 3A-2 batch flush). */
  lastCommitBatch(): CommitBatch | null;
  snapshot(): FinanceSnapshot;
  clock: HlcClock;
  deviceId: string;
  postTransaction(input: PostingRequest): Promise<{ transaction: Transaction; journalEntries: JournalEntry[] }>;
  /** Post an installment split into DEBT_PRINCIPAL / DEBT_INTEREST / DEBT_FEE and reduce the debt profile principal. */
  postDebtPayment(input: DebtPaymentInput): Promise<{ transaction: Transaction; journalEntries: JournalEntry[] }>;
  /** Create a wallet and, for liability types, its system-managed bill envelope in one unit of work. */
  createWallet(input: WalletInput): Promise<{ wallet: Wallet; envelope: Category | null }>;
  /** Supersede a transaction: tombstone old entries, post the new ones. */
  replaceTransaction(id: string, input: PostingRequest): Promise<void>;
  /** Tombstone a transaction and all of its journal entries. */
  deleteTransactions(ids: string[]): Promise<void>;
  /** Export unsynced CRDT ops as a versioned delta packet; device-local tables never leave. */
  exportDelta(markSynced?: boolean): Promise<SyncDeltaPacket | null>;
  /** Mark exported ops as synced, returning the changed row count. */
  markOpsSynced(opIds: string[]): Promise<number>;
  /** Merge an incoming delta packet atomically, grouping transaction bundles. */
  applyDelta(packet: SyncDeltaPacket): Promise<ApplyDeltaReport>;
  /** List device-local sync conflicts, optionally filtered by status. */
  listConflicts(status?: string | null): Promise<SyncConflict[]>;
  /** Resolve one open conflict atomically and emit fresh unsynced oplog rows. */
  resolveConflict(conflictId: string, choice: SyncConflictChoice): Promise<SyncConflict>;
  /** Atomically replace every table with the supplied seed snapshot. */
  resetWithSeed(seedSnapshot: FinanceSnapshot): Promise<void>;
}

export interface DatabaseOptions {
  seed?: FinanceSnapshot;
  deviceId?: string;
  now?: () => Date;
}

function makeStore<T>(rows: T[], idOf: (row: T) => string): TableStore<T> {
  return { data: new Map(rows.map((row) => [idOf(row), row])) };
}

function makeSnapshot(stores: Stores): FinanceSnapshot {
  return {
    walletTypes: [...stores.walletTypes.data.values()],
    wallets: [...stores.wallets.data.values()],
    transactionTypes: [...stores.transactionTypes.data.values()],
    categoryGroups: [...stores.categoryGroups.data.values()],
    categories: [...stores.categories.data.values()],
    transactions: [...stores.transactions.data.values()],
    journalEntries: [...stores.journalEntries.data.values()],
    categorizationRules: [...stores.categorizationRules.data.values()],
    budgetAllocations: [...stores.budgetAllocations.data.values()],
    recurringSchedules: [...stores.recurringSchedules.data.values()],
    assets: [...stores.assets.data.values()],
    assetLots: [...stores.assetLots.data.values()],
    assetTrades: [...stores.assetTrades.data.values()],
    marketPrices: [...stores.marketPrices.data.values()],
    debtProfiles: [...stores.debtProfiles.data.values()],
    debtPayoffPlans: [...stores.debtPayoffPlans.data.values()],
    healthCheckupSettings: [...stores.healthCheckupSettings.data.values()],
    watchWallets: [...stores.watchWallets.data.values()],
    appSettings: [...stores.appSettings.data.values()],
    localConfig: [...stores.localConfig.data.values()],
    crdtOplog: [...stores.crdtOplog.data.values()],
    syncMetadata: [...stores.syncMetadata.data.values()],
    syncConflicts: [...stores.syncConflicts.data.values()],
  };
}

function cloneStores(stores: Stores): Stores {
  const copy = {} as Record<TableName, TableStore<unknown>>;
  for (const table of TABLE_ORDER) {
    copy[table] = { data: new Map((stores[table] as TableStore<unknown>).data) };
  }
  return copy as unknown as Stores;
}

function applyStores(target: Stores, source: Stores): void {
  for (const table of TABLE_ORDER) {
    (target[table] as TableStore<unknown>).data = (source[table] as TableStore<unknown>).data;
  }
}

/** Apply optional UI/ledger metadata carried by a posting request. */
function withPostingMetadata(transaction: Transaction, input: PostingRequest): Transaction {
  return {
    ...transaction,
    nativeAmount: input.nativeAmount ?? transaction.nativeAmount,
    currency: input.currency,
    fxRate: input.fxRate,
    // UI rows keep split lines in base currency; validator split totals are native.
    splits: input.splits
      ? input.splits.map((line) => ({ ...line, amount: roundHalfEven(line.amount * input.fxRate) }))
      : transaction.splits,
  };
}

function makeStoresFromSeed(seed?: FinanceSnapshot): Stores {
  const empty = <T,>(rows: T[] = [], idOf: (row: T) => string = (row: T) => (row as unknown as { id: string }).id): TableStore<T> => makeStore(rows, idOf);
  return {
    walletTypes: empty(seed?.walletTypes),
    wallets: empty(seed?.wallets),
    transactionTypes: empty(seed?.transactionTypes),
    categoryGroups: empty(seed?.categoryGroups),
    categories: empty(seed?.categories),
    transactions: empty(seed?.transactions),
    journalEntries: empty(seed?.journalEntries),
    categorizationRules: empty(seed?.categorizationRules),
    budgetAllocations: empty(seed?.budgetAllocations),
    recurringSchedules: empty(seed?.recurringSchedules),
    assets: empty(seed?.assets),
    assetLots: empty(seed?.assetLots),
    assetTrades: empty(seed?.assetTrades),
    marketPrices: empty(seed?.marketPrices, marketPriceCacheKey),
    debtProfiles: empty(seed?.debtProfiles),
    debtPayoffPlans: empty(seed?.debtPayoffPlans),
    healthCheckupSettings: empty(seed?.healthCheckupSettings),
    watchWallets: empty(seed?.watchWallets),
    appSettings: empty(seed?.appSettings),
    localConfig: empty(seed?.localConfig, (row) => row.key),
    crdtOplog: empty(seed?.crdtOplog, (o) => o.opId),
    syncMetadata: empty(seed?.syncMetadata, (m) => m.key),
    syncConflicts: empty(seed?.syncConflicts, (c) => c.id),
  };
}

function makeEmptyStores(): Stores {
  return makeStoresFromSeed();
}

function idOfTable(table: TableName, entity: unknown): string {
  if (table === "marketPrices") return marketPriceCacheKey(entity as MarketPrice);
  if (table === "localConfig") return (entity as LocalConfigEntry).key;
  if (table === "crdtOplog") return (entity as CrdtOplogEntry).opId;
  if (table === "syncMetadata") return (entity as SyncMetadata).key;
  if (table === "syncConflicts") return (entity as SyncConflict).id;
  return (entity as { id?: string }).id ?? "";
}

/** Normalize a seed entity through the SQL row shape so mirrors match reloads. */
function prepareSeedRecord<T extends object>(
  table: TableName,
  entity: T,
): { entity: T; row: Record<string, unknown>; recordId: string } {
  let source: object = entity;
  if (table === "marketPrices") {
    source = { ...(entity as Record<string, unknown>), key: marketPriceCacheKey(entity as unknown as MarketPrice) };
  }
  const encoded = toDbRow(table, source);
  const fullRow: Record<string, unknown> = {};
  for (const spec of ROW_SPECS[table]) {
    fullRow[spec.column] = spec.column in encoded ? encoded[spec.column] : null;
  }
  const normalized = fromDbRow<T>(table, fullRow);
  return { entity: normalized, row: fullRow, recordId: idOfTable(table, normalized) };
}

function normalizeSnapshot(seed: FinanceSnapshot): FinanceSnapshot {
  const out = {} as Record<TableName, object[]>;
  for (const table of TABLE_ORDER) {
    out[table] = ((seed[table] ?? []) as unknown as object[]).map((row) => prepareSeedRecord(table, row).entity);
  }
  return out as unknown as FinanceSnapshot;
}

function snapshotMutations(snapshot: FinanceSnapshot): DbMutation[] {
  const mutations: DbMutation[] = [];
  for (const table of TABLE_ORDER) {
    for (const raw of (snapshot[table] ?? []) as unknown as object[]) {
      const prepared = prepareSeedRecord(table, raw);
      mutations.push({
        table,
        recordId: prepared.recordId,
        operation: "UPSERT",
        row: prepared.row,
      });
    }
  }
  return mutations;
}

function withResetMetadata(seed: FinanceSnapshot, deviceId: string): FinanceSnapshot {
  const metadata = [...(seed.syncMetadata ?? [])];
  if (!metadata.some((row) => row.key === "device_id")) {
    metadata.push({ key: "device_id", value: deviceId });
  }
  if (!metadata.some((row) => row.key === "schema_seeded_v1")) {
    metadata.push({ key: "schema_seeded_v1", value: "true" });
  }
  return { ...seed, syncMetadata: metadata };
}

// ── In-memory delta engine helpers (mirror of Rust src/sync) ────────────────

const HLC_PARSE_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)-(\d+)-(.+)$/;

interface ParsedHlc {
  ms: number;
  counter: number;
  deviceId: string;
}

function parseHlc(hlc: string): ParsedHlc | null {
  const match = HLC_PARSE_RE.exec(hlc);
  if (!match) return null;
  const ms = Date.parse(match[1]);
  const counter = Number(match[2]);
  if (!Number.isFinite(ms) || !Number.isFinite(counter)) return null;
  return { ms, counter, deviceId: match[3] };
}

function compareHlc(left: string, right: string): number {
  const a = parseHlc(left);
  const b = parseHlc(right);
  if (a && b) {
    if (a.ms !== b.ms) return a.ms < b.ms ? -1 : 1;
    if (a.counter !== b.counter) return a.counter < b.counter ? -1 : 1;
    return a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0;
  }
  if (a) return 1;
  if (b) return -1;
  return left < right ? -1 : left > right ? 1 : 0;
}

function hlcEqual(left: string, right: string): boolean {
  return left === right || compareHlc(left, right) === 0;
}

function maxHlc(left: string | null, right: string | null | undefined): string | null {
  if (!right || !right.trim()) return left;
  if (!left) return right;
  return compareHlc(left, right) >= 0 ? left : right;
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) out[key] = stableValue(source[key]);
    return out;
  }
  return value;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(stableValue(value));
}

function payloadFingerprint(row: Record<string, unknown>): string {
  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === "hlc_timestamp" || key === "device_id" || value === null || value === undefined) continue;
    filtered[key] = value;
  }
  return canonicalJson(filtered);
}

function fullDbRow(table: TableName, entity: object): Record<string, unknown> {
  const encoded = toDbRow(table, entity);
  const row: Record<string, unknown> = {};
  for (const spec of ROW_SPECS[table]) {
    row[spec.column] = spec.column in encoded ? encoded[spec.column] : null;
  }
  return row;
}

function sanitizeDbRow(table: TableName, row: Record<string, unknown>): Record<string, unknown> {
  const allowed = new Set(ROW_SPECS[table].map((spec) => spec.column));
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (allowed.has(key)) out[key] = value;
  }
  return out;
}

function rowHlc(row: Record<string, unknown> | undefined): string | null {
  const value = row?.hlc_timestamp;
  return typeof value === "string" && value ? value : null;
}

function isTombstone(row: Record<string, unknown>): boolean {
  const value = row.deleted_at;
  if (value === null || value === undefined) return false;
  return typeof value === "string" ? value.length > 0 : true;
}

function normalizeOperation(raw: string): OplogOperation {
  const operation = raw.trim().toUpperCase();
  if (operation !== "UPSERT" && operation !== "DELETE") {
    throw new Error(`Unsupported sync operation '${operation}'`);
  }
  return operation;
}

function parsePayload(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Sync payload must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function parseSupersedes(raw: string | undefined | null): string[] {
  if (!raw || !raw.trim()) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("supersedes_hlcs_json must be an array");
  return parsed.filter((value): value is string => typeof value === "string");
}

function bundlePayload(
  transaction: Record<string, unknown> | null,
  entries: Record<string, unknown>[],
  trades: Record<string, unknown>[],
): Record<string, unknown> {
  return { transaction, journalEntries: entries, assetTrades: trades };
}

function sortRowsById(rows: Record<string, unknown>[]): void {
  rows.sort((left, right) => String(left.id ?? "").localeCompare(String(right.id ?? "")));
}

function nowIso(): string {
  return new Date().toISOString();
}


interface EngineHooks {
  normalizeSeed?: boolean;
  beforeApply?: (batch: CommitBatch) => Promise<void> | void;
  beforeReset?: (seedSnapshot: FinanceSnapshot) => Promise<void> | void;
}

function buildEngine(stores: Stores, deviceId: string, clock: HlcClock, hooks?: EngineHooks): HerTaDatabase {
  function build(storesRef: Stores, context?: TxContext): HerTaDatabase {
    let lastBatch: CommitBatch | null = null;
    const sink: OplogSink = (table, recordId, operation, payload, baseHlc, hlcTimestamp) => {
      const stamp = hlcTimestamp;
      const opId = `op-${stamp}`;
      storesRef.crdtOplog.data.set(opId, {
        opId,
        tableName: table,
        recordId,
        operation,
        payloadJson: payload,
        hlcTimestamp: stamp,
        deviceId,
        isSynced: false,
        createdAt: new Date().toISOString(),
        baseHlc,
        batchId: context?.batchId ?? randomUuid(),
      });
    };

    const onMutation: MutationSink | undefined = context
      ? (mutation) => context.mutations.push(mutation)
      : undefined;

    interface MemoryWrite {
      table: TableName;
      wireTable: string;
      recordId: string;
      operation: OplogOperation;
      payload: Record<string, unknown>;
      hlc: string;
      deviceId: string;
      baseHlc: string | null;
      supersedes: string[];
    }

    const localMaxHlc = (): string | null => {
      let highest: string | null = null;
      for (const table of TABLE_ORDER) {
        if (DEVICE_LOCAL.has(table)) continue;
        for (const row of storesRef[table].data.values()) {
          const value = rowHlc(row as unknown as Record<string, unknown>);
          if (value) highest = maxHlc(highest, value);
        }
      }
      for (const op of storesRef.crdtOplog.data.values()) {
        highest = maxHlc(highest, op.hlcTimestamp);
      }
      const floor = storesRef.syncMetadata.data.get("hlc_floor")?.value;
      if (floor) highest = maxHlc(highest, floor);
      return highest;
    };

    const oplogContains = (opId: string): boolean => storesRef.crdtOplog.data.has(opId);

    const localRow = (table: TableName, recordId: string): Record<string, unknown> | null => {
      const entity = storesRef[table].data.get(recordId);
      return entity ? fullDbRow(table, entity) : null;
    };

    const buildRemoteFull = (
      table: TableName,
      recordId: string,
      local: Record<string, unknown> | null,
      write: MemoryWrite,
    ): Record<string, unknown> => {
      const merged: Record<string, unknown> = { ...(local ?? {}), ...write.payload };
      const row = sanitizeDbRow(table, merged);
      row.id = recordId;
      row.hlc_timestamp = write.hlc;
      row.device_id = write.deviceId;
      if (write.operation === "DELETE") {
        if (!isTombstone(row)) row.deleted_at = write.hlc;
      } else if (!("deleted_at" in write.payload)) {
        row.deleted_at = null;
      }
      return row;
    };

    type MemoryEvaluation =
      | { kind: "apply"; row: Record<string, unknown> }
      | { kind: "skip" }
      | { kind: "conflict"; localRow: Record<string, unknown>; remoteRow: Record<string, unknown> };

    const evaluateWrite = (write: MemoryWrite): MemoryEvaluation => {
      const local = localRow(write.table, write.recordId);
      const remote = buildRemoteFull(write.table, write.recordId, local, write);
      if (!local) return { kind: "apply", row: remote };
      const localHlc = rowHlc(local);
      if (payloadFingerprint(local) === payloadFingerprint(remote)) {
        if (localHlc && compareHlc(write.hlc, localHlc) <= 0) return { kind: "skip" };
        return { kind: "apply", row: remote };
      }
      const baseMatches = Boolean(write.baseHlc && localHlc && hlcEqual(write.baseHlc, localHlc));
      const supersedesLocal = Boolean(
        localHlc && write.supersedes.some((candidate) => hlcEqual(candidate, localHlc)),
      );
      if (baseMatches || supersedesLocal) return { kind: "apply", row: remote };
      return { kind: "conflict", localRow: local, remoteRow: remote };
    };

    const findExistingConflict = (
      wireTable: string,
      recordId: string,
      remoteHlc: string,
      remoteDeviceId: string,
    ): boolean =>
      [...storesRef.syncConflicts.data.values()].some(
        (conflict) =>
          conflict.tableName === wireTable &&
          conflict.recordId === recordId &&
          conflict.remoteHlc === remoteHlc &&
          conflict.remoteDeviceId === remoteDeviceId,
      );

    const insertConflict = (input: {
      entityType: "RECORD" | "TRANSACTION_BUNDLE";
      wireTable: string;
      recordId: string;
      localHlc: string;
      remoteHlc: string;
      remoteDeviceId: string;
      localPayloadJson: string;
      remotePayloadJson: string;
    }): void => {
      const conflict: SyncConflict = {
        id: `conflict-${randomUuid()}`,
        entityType: input.entityType,
        tableName: input.wireTable,
        recordId: input.recordId,
        localHlc: input.localHlc,
        remoteHlc: input.remoteHlc,
        remoteDeviceId: input.remoteDeviceId,
        localPayloadJson: input.localPayloadJson,
        remotePayloadJson: input.remotePayloadJson,
        status: "OPEN",
        createdAt: nowIso(),
        resolvedAt: null,
      };
      storesRef.syncConflicts.data.set(conflict.id, conflict);
    };

    const loadLocalBundle = (transactionId: string): Record<string, unknown> => {
      const transaction = localRow("transactions", transactionId);
      const entries = [...storesRef.journalEntries.data.values()]
        .filter((entry) => entry.transactionId === transactionId)
        .map((entry) => fullDbRow("journalEntries", entry));
      const trades = [...storesRef.assetTrades.data.values()]
        .filter((trade) => trade.transactionId === transactionId)
        .map((trade) => fullDbRow("assetTrades", trade));
      sortRowsById(entries);
      sortRowsById(trades);
      return bundlePayload(transaction, entries, trades);
    };

    const buildRemoteBundle = (writes: MemoryWrite[]): Record<string, unknown> => {
      let transaction: Record<string, unknown> | null = null;
      const entries: Record<string, unknown>[] = [];
      const trades: Record<string, unknown>[] = [];
      for (const write of writes) {
        const local = localRow(write.table, write.recordId);
        const remote = buildRemoteFull(write.table, write.recordId, local, write);
        if (write.table === "transactions") transaction = remote;
        else if (write.table === "journalEntries") entries.push(remote);
        else if (write.table === "assetTrades") trades.push(remote);
      }
      sortRowsById(entries);
      sortRowsById(trades);
      return bundlePayload(transaction, entries, trades);
    };

    const writeEntity = (table: TableName, row: Record<string, unknown>): void => {
      const entity = fromDbRow(table, row);
      const recordId = idOfTable(table, entity);
      if (!recordId) throw new Error(`Sync row for table '${table}' is missing its primary key`);
      storesRef[table].data.set(recordId, entity as never);
    };

    const bundleTransactionId = (write: MemoryWrite): string => {
      if (write.table === "transactions") return write.recordId;
      const value = write.payload.transaction_id;
      return typeof value === "string" && value ? value : write.recordId;
    };

    function repository<T extends object>(table: TableName, store: TableStore<T>, idOf: (row: T) => string): Repository<T> {
      return new InMemoryRepository<T>(store, table, idOf, (...args) => sink(...args), clock, deviceId, onMutation);
    }

    const db: HerTaDatabase = {
      walletTypes: repository("walletTypes", storesRef.walletTypes, (r) => r.id),
      wallets: repository("wallets", storesRef.wallets, (r) => r.id),
      transactionTypes: repository("transactionTypes", storesRef.transactionTypes, (r) => r.id),
      categoryGroups: repository("categoryGroups", storesRef.categoryGroups, (r) => r.id),
      categories: repository("categories", storesRef.categories, (r) => r.id),
      transactions: repository("transactions", storesRef.transactions, (r) => r.id),
      journalEntries: repository("journalEntries", storesRef.journalEntries, (r) => r.id),
      categorizationRules: repository("categorizationRules", storesRef.categorizationRules, (r) => r.id),
      budgetAllocations: repository("budgetAllocations", storesRef.budgetAllocations, (r) => r.id),
      recurringSchedules: repository("recurringSchedules", storesRef.recurringSchedules, (r) => r.id),
      assets: repository("assets", storesRef.assets, (r) => r.id),
      assetLots: repository("assetLots", storesRef.assetLots, (r) => r.id),
      assetTrades: repository("assetTrades", storesRef.assetTrades, (r) => r.id),
      marketPrices: repository("marketPrices", storesRef.marketPrices, marketPriceCacheKey),
      debtProfiles: repository("debtProfiles", storesRef.debtProfiles, (r) => r.id),
      debtPayoffPlans: repository("debtPayoffPlans", storesRef.debtPayoffPlans, (r) => r.id),
      healthCheckupSettings: repository("healthCheckupSettings", storesRef.healthCheckupSettings, (r) => r.id),
      watchWallets: repository("watchWallets", storesRef.watchWallets, (r) => r.id),
      appSettings: repository("appSettings", storesRef.appSettings, (r) => r.id),
      localConfig: repository("localConfig", storesRef.localConfig, (r) => r.key),
      crdtOplog: repository("crdtOplog", storesRef.crdtOplog, (r) => r.opId),
      syncMetadata: repository("syncMetadata", storesRef.syncMetadata, (r) => r.key),
      syncConflicts: repository("syncConflicts", storesRef.syncConflicts, (r) => r.id),
      clock,
      deviceId,
      snapshot: () => makeSnapshot(storesRef),
      lastCommitBatch: () => lastBatch,
      async withTransaction<T>(work: (tx: HerTaDatabase) => Promise<T>): Promise<T> {
        // Nested call: join the active unit of work instead of committing early.
        if (context) {
          context.depth += 1;
          try {
            return await work(db);
          } finally {
            context.depth -= 1;
          }
        }
        const staged = cloneStores(storesRef);
        const txContext: TxContext = { depth: 1, mutations: [], batchId: randomUuid() };
        const beforeOplog = new Set(staged.crdtOplog.data.keys());
        const tx = build(staged, txContext);
        const result = await work(tx);
        // Reached only when every nested block succeeded: finalize once.
        const batch: CommitBatch = {
          mutations: txContext.mutations,
          oplog: [...staged.crdtOplog.data.values()].filter((entry) => !beforeOplog.has(entry.opId)),
        };
        if (hooks?.beforeApply) await hooks.beforeApply(batch);
        applyStores(storesRef, staged);
        lastBatch = batch;
        return result;
      },
      async postTransaction(input) {
        const check = validatePostingInput(buildSnapshotIndex(makeSnapshot(storesRef)), input);
        if (!check.ok) throw new Error(check.reason);
        return this.withTransaction(async (tx) => {
          const index = buildSnapshotIndex(tx.snapshot());
          const posted = postCoreTransaction(index, input, { hlcTimestamp: clock.next(), deviceId });
          const transaction = withPostingMetadata(posted.transaction, input);
          await tx.transactions.upsert(transaction);
          for (const entry of posted.journalEntries) await tx.journalEntries.upsert(entry);
          return { transaction, journalEntries: posted.journalEntries };
        });
      },
      async createWallet(input) {
        return this.withTransaction(async (tx) => {
          const stamp = clock.next();
          const { wallet, envelope } = createWalletRecord(
            buildSnapshotIndex(tx.snapshot()),
            input,
            { hlcTimestamp: stamp, deviceId },
          );
          await tx.wallets.upsert(wallet);
          if (envelope) await tx.categories.upsert(envelope);
          return { wallet, envelope };
        });
      },
      async postDebtPayment(input) {
        const check = validateDebtPayment(buildSnapshotIndex(makeSnapshot(storesRef)), input);
        if (!check.ok) throw new Error(check.reason);
        return this.withTransaction(async (tx) => {
          const index = buildSnapshotIndex(tx.snapshot());
          const stamp = clock.next();
          const posted = postDebtPayment(input, { hlcTimestamp: stamp, deviceId });
          await tx.transactions.upsert(posted.transaction);
          for (const entry of posted.journalEntries) await tx.journalEntries.upsert(entry);
          // Keep the planner principal in lockstep with DEBT_PRINCIPAL postings.
          for (const debt of index.snapshot.debtProfiles.filter((d) => d.walletId === input.toWalletId && !d.deletedAt)) {
            await tx.debtProfiles.upsert({
              ...debt,
              principal: Math.max(0, (debt.principal ?? 0) - input.principal),
              principalInitial: debt.principalInitial ?? debt.principal ?? 0,
            });
          }
          return posted;
        });
      },
      async replaceTransaction(id, input) {
        const check = validatePostingInput(buildSnapshotIndex(makeSnapshot(storesRef)), { ...input, id });
        if (!check.ok) throw new Error(check.reason);
        await this.withTransaction(async (tx) => {
          const current = tx.snapshot();
          const stamp = clock.next();
          for (const entry of current.journalEntries.filter((e) => e.transactionId === id && !e.deletedAt)) {
            await tx.journalEntries.upsert({ ...entry, deletedAt: stamp });
          }
          const index = buildSnapshotIndex(tx.snapshot());
          const posted = postCoreTransaction(index, { ...input, id }, { hlcTimestamp: clock.next(), deviceId });
          await tx.transactions.upsert(withPostingMetadata(posted.transaction, input));
          for (const entry of posted.journalEntries) await tx.journalEntries.upsert(entry);
        });
      },
      async deleteTransactions(ids) {
        await this.withTransaction(async (tx) => {
          const current = tx.snapshot();
          const stamp = clock.next();
          for (const id of ids) {
            const row = current.transactions.find((t) => t.id === id && !t.deletedAt);
            if (row) await tx.transactions.upsert({ ...row, deletedAt: stamp });
            for (const entry of current.journalEntries.filter((e) => e.transactionId === id && !e.deletedAt)) {
              await tx.journalEntries.upsert({ ...entry, deletedAt: stamp });
            }
          }
        });
      },
      async exportDelta(markSynced = true) {
        const ops: SyncDeltaOp[] = [];
        for (const op of storesRef.crdtOplog.data.values()) {
          if (op.isSynced) continue;
          const table = resolveTableName(op.tableName);
          if (!table || DEVICE_LOCAL.has(table)) continue;
          ops.push({
            opId: op.opId,
            tableName: TABLE_SQL_NAMES[table],
            recordId: op.recordId,
            operation: op.operation,
            payloadJson: op.payloadJson,
            hlcTimestamp: op.hlcTimestamp,
            deviceId: op.deviceId,
            createdAt: op.createdAt,
            baseHlc: op.baseHlc ?? null,
            batchId: op.batchId,
            supersedesHlcsJson: op.supersedesHlcsJson,
          });
        }
        if (ops.length === 0) return null;
        ops.sort((left, right) => compareHlc(left.hlcTimestamp, right.hlcTimestamp) || left.opId.localeCompare(right.opId));
        if (markSynced) {
          for (const op of ops) {
            const entry = storesRef.crdtOplog.data.get(op.opId);
            if (entry) entry.isSynced = true;
          }
        }
        let fromHlc: string | null = null;
        let toHlc: string | null = null;
        for (const op of ops) {
          if (!fromHlc || compareHlc(op.hlcTimestamp, fromHlc) < 0) fromHlc = op.hlcTimestamp;
          if (!toHlc || compareHlc(op.hlcTimestamp, toHlc) > 0) toHlc = op.hlcTimestamp;
        }
        return {
          formatVersion: 1,
          packetId: `pkt-${randomUuid()}`,
          sourceDeviceId: deviceId,
          createdAt: nowIso(),
          fromHlc,
          toHlc,
          ops,
        };
      },
      async markOpsSynced(opIds) {
        let updated = 0;
        for (const opId of opIds) {
          const entry = storesRef.crdtOplog.data.get(opId);
          if (entry && !entry.isSynced) {
            entry.isSynced = true;
            updated += 1;
          }
        }
        return updated;
      },
      async applyDelta(packet) {
        let skippedCount = 0;
        let appliedCount = 0;
        let autoMergedCount = 0;
        let conflictsOpened = 0;
        let latestHlc: string | null = null;

        const grouped = new Map<string, { table: TableName; recordId: string; ops: { op: SyncDeltaOp; operation: OplogOperation; payload: Record<string, unknown> }[] }>();
        for (const op of packet.ops ?? []) {
          const table = resolveTableName(op.tableName);
          if (!table || DEVICE_LOCAL.has(table)) {
            skippedCount += 1;
            continue;
          }
          latestHlc = maxHlc(latestHlc, op.hlcTimestamp);
          if (op.deviceId === deviceId || oplogContains(op.opId)) {
            skippedCount += 1;
            continue;
          }
          const operation = normalizeOperation(op.operation);
          const payload = parsePayload(op.payloadJson);
          if (operation === "DELETE" && !isTombstone(payload)) payload.deleted_at = op.hlcTimestamp;
          payload.id = op.recordId;
          payload.hlc_timestamp = op.hlcTimestamp;
          payload.device_id = op.deviceId;
          const key = `${table}:${op.recordId}`;
          const group = grouped.get(key) ?? { table, recordId: op.recordId, ops: [] };
          group.ops.push({ op, operation, payload });
          grouped.set(key, group);
        }

        const writes: MemoryWrite[] = [];
        for (const group of grouped.values()) {
          group.ops.sort((left, right) => compareHlc(left.op.hlcTimestamp, right.op.hlcTimestamp));
          const last = group.ops[group.ops.length - 1];
          const first = group.ops[0];
          const supersedes: string[] = [];
          for (const entry of group.ops) {
            for (const candidate of parseSupersedes(entry.op.supersedesHlcsJson)) {
              if (!supersedes.some((existing) => hlcEqual(existing, candidate))) supersedes.push(candidate);
            }
          }
          const payload = { ...last.payload };
          const operation: OplogOperation =
            last.operation === "DELETE" || isTombstone(payload) ? "DELETE" : "UPSERT";
          if (operation === "DELETE" && !isTombstone(payload)) payload.deleted_at = last.op.hlcTimestamp;
          payload.id = group.recordId;
          payload.hlc_timestamp = last.op.hlcTimestamp;
          payload.device_id = last.op.deviceId;
          writes.push({
            table: group.table,
            wireTable: TABLE_SQL_NAMES[group.table],
            recordId: group.recordId,
            operation,
            payload,
            hlc: last.op.hlcTimestamp,
            deviceId: last.op.deviceId,
            baseHlc: first.op.baseHlc ?? null,
            supersedes,
          });
        }

        const recordWrites: MemoryWrite[] = [];
        const bundleWrites = new Map<string, MemoryWrite[]>();
        for (const write of writes) {
          if (write.table === "transactions" || write.table === "journalEntries" || write.table === "assetTrades") {
            const transactionId = bundleTransactionId(write);
            const bundle = bundleWrites.get(transactionId) ?? [];
            bundle.push(write);
            bundleWrites.set(transactionId, bundle);
          } else {
            recordWrites.push(write);
          }
        }

        for (const write of recordWrites) {
          const evaluation = evaluateWrite(write);
          if (evaluation.kind === "apply") {
            writeEntity(write.table, evaluation.row);
            appliedCount += 1;
            autoMergedCount += 1;
          } else if (evaluation.kind === "skip") {
            skippedCount += 1;
          } else {
            if (findExistingConflict(write.wireTable, write.recordId, write.hlc, write.deviceId)) {
              skippedCount += 1;
            } else {
              insertConflict({
                entityType: "RECORD",
                wireTable: write.wireTable,
                recordId: write.recordId,
                localHlc: rowHlc(evaluation.localRow) ?? "",
                remoteHlc: write.hlc,
                remoteDeviceId: write.deviceId,
                localPayloadJson: canonicalJson(evaluation.localRow),
                remotePayloadJson: canonicalJson(evaluation.remoteRow),
              });
              conflictsOpened += 1;
            }
          }
        }

        for (const [transactionId, bundle] of bundleWrites) {
          const evaluations = bundle.map((write) => evaluateWrite(write));
          if (evaluations.some((evaluation) => evaluation.kind === "conflict")) {
            const maxWrite = bundle.reduce((best, write) =>
              compareHlc(write.hlc, best.hlc) > 0 ? write : best,
            );
            if (findExistingConflict("transactions", transactionId, maxWrite.hlc, maxWrite.deviceId)) {
              skippedCount += bundle.length;
              continue;
            }
            const localBundle = loadLocalBundle(transactionId);
            const remoteBundle = buildRemoteBundle(bundle);
            let localHlc: string | null = null;
            const rows = [localBundle.transaction, ...(localBundle.journalEntries as unknown[]), ...(localBundle.assetTrades as unknown[])];
            for (const row of rows) {
              if (row && typeof row === "object") localHlc = maxHlc(localHlc, rowHlc(row as Record<string, unknown>));
            }
            insertConflict({
              entityType: "TRANSACTION_BUNDLE",
              wireTable: "transactions",
              recordId: transactionId,
              localHlc: localHlc ?? "",
              remoteHlc: maxWrite.hlc,
              remoteDeviceId: maxWrite.deviceId,
              localPayloadJson: canonicalJson(localBundle),
              remotePayloadJson: canonicalJson(remoteBundle),
            });
            conflictsOpened += 1;
            continue;
          }
          for (const [index, write] of bundle.entries()) {
            const evaluation = evaluations[index];
            if (evaluation.kind === "apply") {
              writeEntity(write.table, evaluation.row);
              appliedCount += 1;
              autoMergedCount += 1;
            } else if (evaluation.kind === "skip") {
              skippedCount += 1;
            }
          }
        }

        if (latestHlc) clock.receive(latestHlc);
        const openConflictCount = [...storesRef.syncConflicts.data.values()].filter(
          (conflict) => conflict.status === "OPEN",
        ).length;
        const latest = maxHlc(localMaxHlc(), latestHlc);
        return {
          appliedCount,
          skippedCount,
          autoMergedCount,
          conflictsOpened,
          openConflictCount,
          latestHlc: latest,
        };
      },
      async listConflicts(status) {
        const filter = status && status.trim() && !status.trim().toUpperCase().startsWith("ALL")
          ? status.trim()
          : null;
        return [...storesRef.syncConflicts.data.values()]
          .filter((conflict) => !filter || conflict.status === filter)
          .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
      },
      async resolveConflict(conflictId, choice) {
        const current = storesRef.syncConflicts.data.get(conflictId);
        if (!current) throw new Error(`Sync conflict '${conflictId}' was not found`);
        if (current.status !== "OPEN") {
          throw new Error(`Sync conflict '${current.id}' is already ${current.status}`);
        }
        const bound = maxHlc(maxHlc(localMaxHlc(), current.localHlc), current.remoteHlc);
        const freshHlc = clock.receive(bound ?? current.remoteHlc);
        const batchId = randomUuid();
        const resolvedAt = nowIso();
        const supersedesJson = JSON.stringify([current.localHlc, current.remoteHlc]);
        const keepRemote = choice === "KEEP_REMOTE";
        const winner = parsePayload(keepRemote ? current.remotePayloadJson : current.localPayloadJson);
        const freshRows: {
          table: TableName;
          recordId: string;
          operation: OplogOperation;
          payloadJson: string;
          baseHlc: string | null;
        }[] = [];

        const applyWinner = (table: TableName, recordId: string, row: Record<string, unknown>): void => {
          const existing = localRow(table, recordId);
          const merged = sanitizeDbRow(table, { ...(existing ?? {}), ...row });
          merged.id = recordId;
          merged.hlc_timestamp = freshHlc;
          merged.device_id = deviceId;
          writeEntity(table, merged);
          const stored = localRow(table, recordId);
          if (!stored) throw new Error(`Resolved row '${recordId}' was not persisted`);
          freshRows.push({
            table,
            recordId,
            operation: isTombstone(stored) ? "DELETE" : "UPSERT",
            payloadJson: canonicalJson(stored),
            baseHlc: rowHlc(existing ?? undefined),
          });
        };

        if (current.entityType === "RECORD") {
          const table = resolveTableName(current.tableName);
          if (!table || DEVICE_LOCAL.has(table)) {
            throw new Error(`Conflict targets device-local table '${current.tableName}'`);
          }
          applyWinner(table, current.recordId, winner);
        } else if (current.entityType === "TRANSACTION_BUNDLE") {
          const rows: { table: TableName; recordId: string; row: Record<string, unknown> }[] = [];
          if (winner.transaction && typeof winner.transaction === "object") {
            const row = winner.transaction as Record<string, unknown>;
            rows.push({ table: "transactions", recordId: String(row.id ?? current.recordId), row });
          }
          for (const [key, table] of [["journalEntries", "journalEntries"], ["assetTrades", "assetTrades"]] as const) {
            const list = winner[key];
            if (Array.isArray(list)) {
              for (const value of list) {
                if (!value || typeof value !== "object") throw new Error(`Bundle ${key} rows must be objects`);
                const row = value as Record<string, unknown>;
                if (!row.id) throw new Error(`Bundle ${key} row is missing id`);
                rows.push({ table, recordId: String(row.id), row });
              }
            }
          }
          if (rows.length === 0) throw new Error("Transaction bundle winner has no rows");
          for (const entry of rows) applyWinner(entry.table, entry.recordId, entry.row);
        } else {
          throw new Error(`Unsupported conflict entity type '${current.entityType}'`);
        }

        freshRows.forEach((fresh, index) => {
          const opId = `op-${freshHlc}-${index}`;
          storesRef.crdtOplog.data.set(opId, {
            opId,
            tableName: TABLE_SQL_NAMES[fresh.table],
            recordId: fresh.recordId,
            operation: fresh.operation,
            payloadJson: fresh.payloadJson,
            hlcTimestamp: freshHlc,
            deviceId,
            isSynced: false,
            createdAt: resolvedAt,
            baseHlc: fresh.baseHlc,
            batchId,
            supersedesHlcsJson: supersedesJson,
          });
        });

        const updated: SyncConflict = {
          ...current,
          status: keepRemote ? "RESOLVED_REMOTE" : "RESOLVED_LOCAL",
          resolvedAt,
        };
        storesRef.syncConflicts.data.set(conflictId, updated);
        return updated;
      },
      async resetWithSeed(seedSnapshot) {
        const effective = withResetMetadata(seedSnapshot, deviceId);
        const prepared = hooks?.normalizeSeed ? normalizeSnapshot(effective) : effective;
        if (hooks?.beforeReset) await hooks.beforeReset(prepared);
        const nextStores = makeStoresFromSeed(prepared);
        applyStores(storesRef, nextStores);
        lastBatch = null;
      },
    };
    return db;
  }

  return build(stores);
}

export function createInMemoryDatabase(options: DatabaseOptions = {}): HerTaDatabase {
  const deviceId = options.deviceId ?? "device-demo";
  const clock = createHlc(deviceId, options.now);
  return buildEngine(makeStoresFromSeed(options.seed), deviceId, clock);
}

/** Snapshot payload returned by the Tauri `db_load_snapshot` command. */
export interface SqliteSnapshotPayload {
  tables: Record<string, Record<string, unknown>[]>;
  schemaVersion: number;
}

/** Narrow seam over Tauri invoke so this package never imports @tauri-apps/api. */
export interface SqliteTransport {
  loadSnapshot(): Promise<SqliteSnapshotPayload>;
  commitBatch(mutations: DbMutation[]): Promise<void>;
  resetAll(seedMutations: DbMutation[]): Promise<void>;
  /** Stage 3B-1 local delta engine seams (mirror the Rust sync module). */
  exportDelta(markSynced: boolean): Promise<SyncDeltaPacket | null>;
  markOpsSynced(opIds: string[]): Promise<number>;
  applyDelta(packet: SyncDeltaPacket): Promise<ApplyDeltaReport>;
  listConflicts(status?: string | null): Promise<SyncConflict[]>;
  resolveConflict(conflictId: string, choice: SyncConflictChoice): Promise<SyncConflict>;
}

/** Argon2id parameters stored in the local vault header. */
export interface VaultKdf {
  algorithm: string;
  salt_b64: string;
  mem_kib: number;
  iterations: number;
  parallelism: number;
}

/** Passphrase-wrapped DEK header persisted in `local_config.sync_vault_header`. */
export interface VaultHeader {
  format_version: number;
  vault_id: string;
  kdf: VaultKdf;
  wrapped_dek_nonce_b64: string;
  wrapped_dek_ct_b64: string;
  key_check_nonce_b64: string;
  key_check_ct_b64: string;
  created_at: string;
}

export interface VaultStatus {
  initialized: boolean;
  unlocked: boolean;
  vaultId: string | null;
  usingKeyringFallback: boolean;
}

export interface VaultCreateResult {
  status: VaultStatus;
  recoveryKey: string;
  header: VaultHeader;
}

export type EncryptedPayloadKind = "DELTA" | "SNAPSHOT";

/** Gzip + AES-256-GCM payload envelope uploaded to the sync transport. */
export interface EncryptedEnvelope {
  magic: string;
  version: number;
  kind: EncryptedPayloadKind;
  vault_id: string;
  compression: string;
  nonce_b64: string;
  ciphertext_b64: string;
}

export interface EncryptedDeltaExport {
  filename: string;
  envelope: EncryptedEnvelope;
  opIds: string[];
}

export interface EncryptedSnapshotExport {
  filename: string;
  envelope: EncryptedEnvelope;
  includedOpCount: number;
}

export interface ApplySnapshotReport {
  appliedCount: number;
  skippedCount: number;
  autoMergedCount: number;
  conflictsOpened: number;
  openConflictCount: number;
  latestHlc: string | null;
  mode: "FRESH" | "MERGE";
}

/** Stage 3C-1 vault + encrypted snapshot seams layered over the Stage 3B transport. */
export interface VaultSyncTransport extends SqliteTransport {
  vaultStatus(): Promise<VaultStatus>;
  vaultCreate(passphrase: string): Promise<VaultCreateResult>;
  vaultUnlockPassphrase(
    passphrase: string,
    header?: VaultHeader | null,
  ): Promise<VaultStatus>;
  vaultUnlockRecoveryKey(
    recoveryKey: string,
    header?: VaultHeader | null,
  ): Promise<VaultStatus>;
  vaultLock(): Promise<VaultStatus>;
  exportEncryptedDelta(markSynced: boolean): Promise<EncryptedDeltaExport | null>;
  applyEncryptedDelta(envelope: EncryptedEnvelope): Promise<ApplyDeltaReport>;
  exportEncryptedSnapshot(): Promise<EncryptedSnapshotExport>;
  applyEncryptedSnapshot(envelope: EncryptedEnvelope): Promise<ApplySnapshotReport>;
}

export type CloudSyncStatus =
  | "SYNCED"
  | "NEEDS_VAULT_SETUP"
  | "NEEDS_VAULT_UNLOCK"
  | "VAULT_LOCKED"
  | "FAILED";

export interface CloudSyncReport {
  status: CloudSyncStatus | string;
  remoteHeader?: VaultHeader | null;
  downloadedSnapshots: number;
  downloadedDeltas: number;
  uploadedSnapshots: number;
  uploadedDeltas: number;
  appliedOps: number;
  skippedOps: number;
  conflictsOpened: number;
  openConflictCount: number;
  deletedFiles: number;
  compacted: boolean;
  remoteDeltaCount: number;
  completedAt: string;
  warnings: string[];
}

export interface RemoteVaultInspection {
  connected: boolean;
  remoteHeader: VaultHeader | null;
  snapshotCount: number;
  deltaCount: number;
  latestSnapshotName: string | null;
}

export interface DriveConnectionStatus {
  connected: boolean;
  hasClientCredentials: boolean;
  clientId: string | null;
  autoSyncEnabled: boolean;
  lastSyncAt: string | null;
  lastSyncStatus: CloudSyncStatus | string | null;
  lastSyncError: string | null;
  lastSyncReport: CloudSyncReport | null;
  remoteDeltaCount: number;
  vaultInitialized: boolean;
  vaultUnlocked: boolean;
  vaultId: string | null;
  usingKeyringFallback: boolean;
}

/** Stage 3C-2 Google Drive BYOK OAuth and encrypted cloud sync transport. */
export interface DriveSyncTransport extends VaultSyncTransport {
  driveConnectionStatus(): Promise<DriveConnectionStatus>;
  driveOAuthConnect(
    clientId: string,
    clientSecret?: string | null,
  ): Promise<DriveConnectionStatus>;
  driveDisconnect(): Promise<DriveConnectionStatus>;
  driveInspectRemoteVault(): Promise<RemoteVaultInspection>;
  driveSyncNow(): Promise<CloudSyncReport>;
  driveSetAutoSync(enabled: boolean): Promise<DriveConnectionStatus>;
}

/** Stage 3D-1 multi-provider sync types (Syncthing, Supabase, Firebase, Google Drive). */
export type SyncProviderKind = "syncthing" | "supabase" | "firebase" | "google_drive";

export interface SyncthingProviderStatus {
  configured: boolean;
  folderPath: string | null;
  lastSyncAt: string | null;
  lastSyncStatus: CloudSyncStatus | string | null;
  lastSyncError: string | null;
  remoteDeltaCount: number;
}

export interface SupabaseProviderStatus {
  configured: boolean;
  projectUrl: string | null;
  bucket: string | null;
  prefix: string | null;
  hasApiKey: boolean;
  lastSyncAt: string | null;
  lastSyncStatus: CloudSyncStatus | string | null;
  lastSyncError: string | null;
  remoteDeltaCount: number;
}

export interface FirebaseProviderStatus {
  configured: boolean;
  bucket: string | null;
  prefix: string | null;
  email: string | null;
  hasWebApiKey: boolean;
  hasSession: boolean;
  lastSyncAt: string | null;
  lastSyncStatus: CloudSyncStatus | string | null;
  lastSyncError: string | null;
  remoteDeltaCount: number;
}

export interface GoogleDriveProviderStatus {
  configured: boolean;
  connected: boolean;
  hasClientCredentials: boolean;
  clientId: string | null;
  lastSyncAt: string | null;
  lastSyncStatus: CloudSyncStatus | string | null;
  lastSyncError: string | null;
  remoteDeltaCount: number;
}

export interface MultiProviderSyncStatus {
  activeProvider: SyncProviderKind;
  autoSyncEnabled: boolean;
  syncthing: SyncthingProviderStatus;
  supabase: SupabaseProviderStatus;
  firebase: FirebaseProviderStatus;
  googleDrive: GoogleDriveProviderStatus;
  vaultInitialized: boolean;
  vaultUnlocked: boolean;
  vaultId: string | null;
  usingKeyringFallback: boolean;
  lastSyncAt: string | null;
  lastSyncStatus: CloudSyncStatus | string | null;
  lastSyncError: string | null;
  lastSyncReport: CloudSyncReport | null;
  remoteDeltaCount: number;
  openConflictCount: number;
}

export interface ProviderConnectionTestResult {
  provider: SyncProviderKind;
  ok: boolean;
  message: string;
  remoteFileCount: number;
}

export interface SupabaseConfigInput {
  projectUrl: string;
  bucket: string;
  prefix?: string | null;
  apiKey?: string | null;
}

export interface FirebaseConfigInput {
  bucket: string;
  prefix?: string | null;
  webApiKey?: string | null;
  email: string;
  password?: string | null;
}

export interface PlatformSyncInfo {
  os: string;
  isMobile: boolean;
  supportsFolderPicker: boolean;
  defaultSyncDir: string | null;
  appDataSyncDir: string | null;
}

/** Stage 3D-1 generalized multi-provider sync transport (superset of DriveSyncTransport). */
export interface MultiProviderSyncTransport extends DriveSyncTransport {
  syncPickFolder(): Promise<string | null>;
  syncPlatformInfo?(): Promise<PlatformSyncInfo>;
  syncGetStatus(): Promise<MultiProviderSyncStatus>;
  syncSetProvider(provider: SyncProviderKind): Promise<MultiProviderSyncStatus>;
  syncSaveSyncthingConfig(folderPath: string): Promise<MultiProviderSyncStatus>;
  syncSaveSupabaseConfig(input: SupabaseConfigInput): Promise<MultiProviderSyncStatus>;
  syncSaveFirebaseConfig(input: FirebaseConfigInput): Promise<MultiProviderSyncStatus>;
  syncClearProviderConfig(provider: SyncProviderKind): Promise<MultiProviderSyncStatus>;
  syncTestProviderConnection(
    provider?: SyncProviderKind | null,
  ): Promise<ProviderConnectionTestResult>;
  syncInspectRemoteVault(provider?: SyncProviderKind | null): Promise<RemoteVaultInspection>;
  syncRunNow(forceCompact?: boolean): Promise<CloudSyncReport>;
}

export interface SyncCapableDatabase {
  exportDelta(markSynced?: boolean): Promise<SyncDeltaPacket | null>;
  markOpsSynced(opIds: string[]): Promise<number>;
  applyDelta(packet: SyncDeltaPacket): Promise<ApplyDeltaReport>;
  listConflicts(status?: string | null): Promise<SyncConflict[]>;
  resolveConflict(conflictId: string, choice: SyncConflictChoice): Promise<SyncConflict>;
}

export interface SqliteHerTaDatabase extends HerTaDatabase, SyncCapableDatabase {
  reloadMirror(): Promise<void>;
}

export type {
  ApplyDeltaReport,
  SyncConflict,
  SyncConflictChoice,
  SyncDeltaOp,
  SyncDeltaPacket,
} from "@herta/core-engine";

const HLC_VALUE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z-\d+-.+$/;

function highestHlc(stores: Stores): string | null {
  let highest: string | null = null;
  for (const table of TABLE_ORDER) {
    for (const row of stores[table].data.values()) {
      if (!row || typeof row !== "object") continue;
      for (const value of Object.values(row as unknown as Record<string, unknown>)) {
        if (typeof value !== "string" || !HLC_VALUE_RE.test(value)) continue;
        if (highest === null || value > highest) highest = value;
      }
    }
  }
  return highest;
}

/**
 * Load all 22 tables through `transport`, seed once (keyed absence keeps
 * tombstones authoritative), restore HLC monotonicity, and flush every write
 * unit including crdt_oplog before swapping the in-memory mirror.
 */
export async function createSqliteDatabase(
  transport: SqliteTransport,
  options: DatabaseOptions = {},
): Promise<SqliteHerTaDatabase> {
  const payload = await transport.loadSnapshot();
  const stores = makeEmptyStores();
  for (const table of TABLE_ORDER) {
    const rawRows = payload.tables?.[table] ?? [];
    for (const raw of rawRows) {
      const entity = fromDbRow(table, raw);
      const recordId = idOfTable(table, entity);
      if (!recordId) throw new Error(`Snapshot row for table '${table}' is missing its primary key`);
      stores[table].data.set(recordId, entity as never);
    }
  }

  const existingDeviceId = stores.syncMetadata.data.get("device_id")?.value;
  const deviceId = existingDeviceId || options.deviceId || "device-demo";
  const seededMarker = stores.syncMetadata.data.get("schema_seeded_v1")?.value === "true";

  const pendingMutations: DbMutation[] = [];
  const pendingById = new Map<string, unknown>();
  const stageSeedEntity = (table: TableName, raw: object): void => {
    const prepared = prepareSeedRecord(table, raw);
    if (!prepared.recordId) throw new Error(`Seed row for table '${table}' is missing its primary key`);
    const key = `${table}:${prepared.recordId}`;
    if (stores[table].data.has(prepared.recordId) || pendingById.has(key)) return;
    pendingById.set(key, prepared.entity);
    pendingMutations.push({
      table,
      recordId: prepared.recordId,
      operation: "UPSERT",
      row: prepared.row,
    });
  };

  if (!seededMarker && options.seed) {
    for (const table of TABLE_ORDER) {
      // Baseline seed never rewrites the oplog or managed sync metadata.
      if (table === "crdtOplog" || table === "syncMetadata") continue;
      for (const raw of (options.seed[table] ?? []) as unknown as object[]) {
        stageSeedEntity(table, raw);
      }
    }
    stageSeedEntity("syncMetadata", { key: "schema_seeded_v1", value: "true" });
  }
  if (!existingDeviceId) {
    stageSeedEntity("syncMetadata", { key: "device_id", value: deviceId });
  }

  if (pendingMutations.length > 0) {
    await transport.commitBatch(pendingMutations);
    for (const [key, entity] of pendingById) {
      const table = key.slice(0, key.indexOf(":")) as TableName;
      stores[table].data.set(idOfTable(table, entity), entity as never);
    }
  }

  const clock = createHlc(deviceId, options.now);
  const highest = highestHlc(stores);
  if (highest) clock.receive(highest);

  const base = buildEngine(stores, deviceId, clock, {
    normalizeSeed: true,
    beforeApply: async (batch) => {
      const mutations: DbMutation[] = [...batch.mutations];
      for (const entry of batch.oplog) {
        mutations.push({
          table: "crdtOplog",
          recordId: entry.opId,
          operation: "UPSERT",
          row: toDbRow("crdtOplog", entry),
        });
      }
      if (mutations.length > 0) await transport.commitBatch(mutations);
    },
    beforeReset: async (prepared) => {
      await transport.resetAll(snapshotMutations(prepared));
    },
  });

  let tail: Promise<void> = Promise.resolve();
  const enqueue = <T,>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const replaceAllTables = (tables: Record<string, Record<string, unknown>[] | undefined>): void => {
    for (const table of TABLE_ORDER) {
      const rows = tables?.[table] ?? [];
      const next = new Map<string, unknown>();
      for (const raw of rows) {
        const entity = fromDbRow(table, raw);
        const recordId = idOfTable(table, entity);
        if (!recordId) throw new Error(`Snapshot row for table '${table}' is missing its primary key`);
        next.set(recordId, entity);
      }
      (stores[table] as TableStore<unknown>).data = next;
    }
    const highestAfter = highestHlc(stores);
    if (highestAfter) clock.receive(highestAfter);
  };

  const rehydrateMirror = async (): Promise<void> => {
    const nextPayload = await transport.loadSnapshot();
    replaceAllTables(nextPayload.tables ?? {});
  };

  const wrapRepository = <T extends object>(table: TableName, repo: Repository<T>): Repository<T> => ({
    list: () => repo.list(),
    get: (id) => repo.get(id),
    upsert: (entity) =>
      enqueue(() =>
        base.withTransaction(async (tx) => {
          await (tx[table] as unknown as Repository<T>).upsert(entity);
        }),
      ),
    remove: (id) =>
      enqueue(() =>
        base.withTransaction(async (tx) => {
          await (tx[table] as unknown as Repository<T>).remove(id);
        }),
      ),
  });

  return {
    walletTypes: wrapRepository("walletTypes", base.walletTypes),
    wallets: wrapRepository("wallets", base.wallets),
    transactionTypes: wrapRepository("transactionTypes", base.transactionTypes),
    categoryGroups: wrapRepository("categoryGroups", base.categoryGroups),
    categories: wrapRepository("categories", base.categories),
    transactions: wrapRepository("transactions", base.transactions),
    journalEntries: wrapRepository("journalEntries", base.journalEntries),
    categorizationRules: wrapRepository("categorizationRules", base.categorizationRules),
    budgetAllocations: wrapRepository("budgetAllocations", base.budgetAllocations),
    recurringSchedules: wrapRepository("recurringSchedules", base.recurringSchedules),
    assets: wrapRepository("assets", base.assets),
    assetLots: wrapRepository("assetLots", base.assetLots),
    assetTrades: wrapRepository("assetTrades", base.assetTrades),
    marketPrices: wrapRepository("marketPrices", base.marketPrices),
    debtProfiles: wrapRepository("debtProfiles", base.debtProfiles),
    debtPayoffPlans: wrapRepository("debtPayoffPlans", base.debtPayoffPlans),
    healthCheckupSettings: wrapRepository("healthCheckupSettings", base.healthCheckupSettings),
    watchWallets: wrapRepository("watchWallets", base.watchWallets),
    appSettings: wrapRepository("appSettings", base.appSettings),
    localConfig: wrapRepository("localConfig", base.localConfig),
    crdtOplog: wrapRepository("crdtOplog", base.crdtOplog),
    syncMetadata: wrapRepository("syncMetadata", base.syncMetadata),
    syncConflicts: wrapRepository("syncConflicts", base.syncConflicts),
    clock,
    deviceId,
    snapshot: () => base.snapshot(),
    lastCommitBatch: () => base.lastCommitBatch(),
    withTransaction: (work) => enqueue(() => base.withTransaction(async (tx) => work(tx))),
    resetWithSeed: (seedSnapshot) => enqueue(() => base.resetWithSeed(seedSnapshot)),
    postTransaction: (input) => enqueue(() => base.postTransaction(input)),
    postDebtPayment: (input) => enqueue(() => base.postDebtPayment(input)),
    createWallet: (input) => enqueue(() => base.createWallet(input)),
    replaceTransaction: (id, input) => enqueue(() => base.replaceTransaction(id, input)),
    deleteTransactions: (ids) => enqueue(() => base.deleteTransactions(ids)),
    exportDelta: (markSynced = true) =>
      enqueue(async () => {
        const packet = await transport.exportDelta(markSynced);
        if (markSynced) await rehydrateMirror();
        return packet;
      }),
    markOpsSynced: (opIds) =>
      enqueue(async () => {
        const updated = await transport.markOpsSynced(opIds);
        await rehydrateMirror();
        return updated;
      }),
    applyDelta: (packet) =>
      enqueue(async () => {
        const report = await transport.applyDelta(packet);
        await rehydrateMirror();
        return report;
      }),
    listConflicts: (status) => transport.listConflicts(status),
    resolveConflict: (conflictId, choice) =>
      enqueue(async () => {
        const conflict = await transport.resolveConflict(conflictId, choice);
        await rehydrateMirror();
        return conflict;
      }),
    reloadMirror: () => enqueue(() => rehydrateMirror()),
  };
}

export interface SyncProvider {
  push(snapshot: Uint8Array): Promise<void>;
  pull(): Promise<Uint8Array | null>;
  lastSyncedAt(): Promise<number | null>;
}

export type { Repository as FinanceRepository };
