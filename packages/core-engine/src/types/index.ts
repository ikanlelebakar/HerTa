/**
 * HerTa domain models — field-for-field parity with the SQLite DDL in
 * docs/Database/database_architecture_financial_logic_specification.md.
 *
 * Field names stay camelCase; `SCHEMA_MAP` in @herta/database-sync maps them
 * to canonical snake_case DDL columns when writing crdt_oplog payloads.
 * Monetary amounts are integers in the currency's minor unit; quantities,
 * rates and ratios are numbers rounded at calculation boundaries.
 */

// ── Closed engine-behavior unions ───────────────────────────────────────────

export type Locale = "en" | "id";
export type AccountingNature = "ASSET" | "LIABILITY";
export type FlowBehavior =
  | "INFLOW"
  | "OUTFLOW"
  | "TRANSFER"
  | "DEBT_BORROW"
  | "DEBT_REPAY"
  | "INVESTMENT_BUY"
  | "INVESTMENT_SELL";
export type CashflowClass =
  | "INCOME"
  | "ESSENTIAL_EXPENSE"
  | "DISCRETIONARY_EXPENSE"
  | "DEBT_SERVICE"
  | "SAVING_INVESTMENT";
export type EntrySide = "DEBIT" | "CREDIT";
export type EntryRole = "STANDARD" | "DEBT_PRINCIPAL" | "DEBT_INTEREST" | "DEBT_FEE";
export type TradeSide = "BUY" | "SELL" | "DIVIDEND_UNIT";
export type TransactionStatus = "PENDING" | "CLEARED" | "RECONCILED";
export type LiquidityTier = "LIQUID" | "SEMI_LIQUID" | "ILLIQUID";
export type DefaultFlow = "INFLOW" | "OUTFLOW" | "BOTH";
export type RuleMatchType = "CONTAINS" | "EXACT" | "REGEX" | "contains" | "startsWith" | "exact" | "regex";
export type TargetType = "NONE" | "MONTHLY_SPENDING" | "SAVINGS_BALANCE" | "TARGET_BY_DATE";
export type DebtType = "AMORTIZING_LOAN" | "REVOLVING_CREDIT" | "ZERO_INTEREST";
export type InterestCompounding = "MONTHLY" | "DAILY" | "FLAT";
export type ScheduleFrequency = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
export type PayoffStrategy = "SNOWBALL" | "AVALANCHE" | "CUSTOM";
export type OplogOperation = "UPSERT" | "DELETE";

/** User-extensible display types: known values autocomplete, new ones are accepted. */
export type AssetClass = string & {};
export type CurrencyCode = string & {};
/** UI form selection; master data is keyed by id, behavior comes from flowBehavior. */
export type TransactionType = string & {};

// ── CRDT metadata ───────────────────────────────────────────────────────────

export interface SyncMeta {
  id: string;
  /** e.g. 2026-11-20T13:30:00.000Z-0001-deviceA */
  hlcTimestamp: string;
  deviceId: string;
  /** Tombstone: never hard-delete a syncable entity. */
  deletedAt: string | null;
}

// ── Master data ─────────────────────────────────────────────────────────────

export type WalletKind =
  | "BANK"
  | "E_WALLET"
  | "CASH"
  | "INVESTMENT_BROKER"
  | "MUTUAL_FUND"
  | "CRYPTO"
  | "GOLD"
  | "CREDIT_CARD"
  | "LOAN";

export type AccountGroup =
  | "Cash & Bank"
  | "E-Wallets"
  | "Emergency Fund"
  | "Credit Cards"
  | "Investment Cash"
  | "Loans & Debt"
  | "Other Assets";

/** wallet_types */
export interface WalletType extends SyncMeta {
  name: string;
  accountingNature: AccountingNature;
  icon?: string;
  sortOrder: number;
  isArchived: boolean;
  /** UI projections of the seed type; engine reads accountingNature only. */
  kind?: WalletKind;
  liquidity?: LiquidityTier;
  countsAsAsset?: boolean;
}

/** wallets */
export interface Wallet extends SyncMeta {
  typeId: string; // wallet_type_id
  name: string;
  currency: CurrencyCode; // currency_code
  institution: string; // institution_name
  initialBalance: number; // initial_balance
  /** UI alias of initialBalance; both are written together. */
  openingBalance: number;
  includeInNetWorth: boolean;
  includeInZbb: boolean;
  liquidityTier: LiquidityTier;
  isEmergencyFund: boolean;
  colorHex?: string;
  isArchived: boolean;
  /** UI-only projections (accounts view / add-account dialog). */
  archived?: boolean;
  group?: AccountGroup;
  icon?: string;
  statementDueDay?: number;
  creditLimit?: number;
  publicAddress?: string;
}

/** transaction_types */
export interface TransactionTypeMeta extends SyncMeta {
  name: string;
  flowBehavior: FlowBehavior;
  requiresCategory: boolean;
  isArchived: boolean;
}

export type CategoryGroupKind = "LIVING" | "SAVINGS" | "DEBT" | "INCOME" | "SYSTEM";

/** category_groups — user-extensible envelope groups, CRDT-synced. */
export interface CategoryGroup extends SyncMeta {
  name: string;
  kind: CategoryGroupKind;
}

/** categories */
export interface Category extends SyncMeta {
  parentId?: string;
  name: string;
  /** UI-only Indonesian label for system default categories. */
  nameId?: string;
  /** UI-only localized display label, resolved from the active locale. */
  label?: string;
  categoryGroup: string;
  defaultFlow: DefaultFlow;
  cashflowClass: CashflowClass;
  linkedWalletId?: string;
  isSystemManaged: boolean;
  isEmergencyFund: boolean;
  icon?: string;
  colorHex?: string;
  isArchived: boolean;
  /** UI-only defaults used when creating budget_allocations. */
  archived: boolean;
  groupId: string;
  monthlyTarget: number;
  rollover: boolean;
  sortOrder?: number;
}

// ── Double-entry ledger ─────────────────────────────────────────────────────

/** transactions */
export interface Transaction extends SyncMeta {
  transactionTypeId?: string;
  transactionDate?: string; // ISO 8601 date/time
  payee: string;
  note?: string;
  status: TransactionStatus;
  importSource?: string;
  importHash?: string;
  /** UI projections derived from journal_entries; canonical after Phase 3. */
  date: string;
  type: TransactionType;
  walletId: string;
  categoryId?: string;
  toWalletId?: string;
  amount: number;
  nativeAmount?: number;
  currency?: CurrencyCode;
  fxRate?: number;
  splits?: SplitLine[];
  imported?: boolean;
  createdAt?: number;
}

/** journal_entries — Σ baseSignedAmount per transactionId must be 0. */
export interface JournalEntry extends SyncMeta {
  transactionId: string;
  walletId?: string | null;
  categoryId?: string | null;
  assetId?: string | null;
  entrySide: EntrySide;
  entryRole: EntryRole;
  amount: number;
  signedAmount: number;
  currencyCode: CurrencyCode;
  exchangeRate: number;
  baseSignedAmount: number;
  memo?: string;
}

export interface SplitLine {
  id: string;
  categoryId: string;
  payee?: string;
  note?: string;
  amount: number;
}

/** categorization_rules */
export interface CategorizationRule extends SyncMeta {
  keywordPattern?: string;
  matchType: RuleMatchType;
  targetCategoryId?: string;
  targetTransactionTypeId?: string;
  priority: number;
  /** UI aliases kept in sync with keywordPattern / targetCategoryId. */
  pattern: string;
  categoryId: string;
  active?: boolean;
  /** Optional scope filters; absent fields match everything. */
  walletId?: string;
  direction?: "INFLOW" | "OUTFLOW";
  minMinorAmount?: number;
  maxMinorAmount?: number;
  /** Optional rule actions beyond the category assignment. */
  targetPayee?: string;
  transferWalletId?: string;
}

export type AutoCategorizationRule = CategorizationRule;

// ── Budget ──────────────────────────────────────────────────────────────────

/** budget_allocations */
export interface BudgetAllocation extends SyncMeta {
  monthKey: string; // YYYY-MM
  categoryId: string;
  assignedAmount: number;
  rolloverEnabled: boolean;
  targetType?: TargetType;
  targetAmount?: number;
  targetDate?: string;
  /** UI aliases kept in sync with monthKey / assignedAmount. */
  month?: string;
  assigned?: number;
}

/** recurring_schedules */
export interface RecurringTemplate extends SyncMeta {
  name: string;
  walletId: string;
  categoryId?: string;
  transactionTypeId?: string;
  amount: number;
  frequency: ScheduleFrequency | string;
  nextDueDate?: string;
  autoPost: boolean;
  /** UI aliases. */
  payee: string;
  type: TransactionType;
  everyMonths: number;
  nextDue: string;
}

// ── Investments ─────────────────────────────────────────────────────────────

/** assets */
export interface Asset extends SyncMeta {
  symbol: string;
  name: string;
  assetClass: AssetClass;
  currencyCode: CurrencyCode;
  priceSource?: string;
  publicAddress?: string;
  metadataJson?: string;
  /** UI projections. */
  currency?: "IDR" | "USD";
  walletId?: string;
  manualBuybackPrice?: number;
}

/** asset_lots — CRDT-synced like every other ledger entity. */
export interface AssetLot extends SyncMeta {
  assetId: string;
  quantity: number;
  costBasisPerUnit: number;
  openedAt: string;
}

/** asset_trades */
export interface AssetTrade extends SyncMeta {
  transactionId?: string;
  assetId: string;
  walletId: string;
  tradeSide: TradeSide;
  quantity: number;
  pricePerUnit: number;
  feeAmount: number;
  costBasisDelta: number;
  realizedPnl: number;
  /** UI aliases. */
  side?: TradeSide;
  date?: string;
  fee?: number;
  cashWalletId?: string;
}

/** market_price_cache — device-local, no CRDT metadata. */
export interface MarketPrice {
  symbol: string;
  price: number;
  currencyCode: CurrencyCode;
  manualOverridePrice?: number;
  updatedAt: string;
  /** UI aliases. */
  currency?: "IDR" | "USD";
  asOf?: string;
  /** Normalized market cache fields (filled by the price resolver). */
  key?: string;
  assetClass?: AssetClass;
  quoteCurrency?: CurrencyCode;
  baseCurrency?: CurrencyCode;
  priceInBase?: number;
  providerId?: string;
  providerTier?: 1 | 2 | 3;
  fetchedAt?: string;
  isStale?: boolean;
}

// ── Debt & health ───────────────────────────────────────────────────────────

/** debt_profiles */
export interface DebtProfile extends SyncMeta {
  walletId: string;
  debtType: DebtType;
  principalInitial?: number;
  interestRateApr?: number; // percent, e.g. 18.5
  interestCompounding: InterestCompounding;
  minimumPayment: number;
  dueDayOfMonth?: number;
  isIncludedInPlanner: boolean;
  /** UI aliases. */
  name: string;
  principal: number;
  apr: number;
  dueDay: number;
}

/** debt_payoff_plans */
export interface DebtPayoffPlan extends SyncMeta {
  strategy: PayoffStrategy;
  monthlyExtraBudget?: number;
  customPriorityJson?: string;
  /** UI alias. */
  extraMonthlyBudget: number;
}

/** health_checkup_settings */
export interface HealthCheckupSettings extends SyncMeta {
  emergencyFundTargetMonths: number;
  savingsRateTargetPct: number;
  debtServiceMaxPct: number;
  liquidityMinMonths: number;
  evaluationWindowMonths: number;
  /** UI aliases. */
  windowMonths?: number;
  savingsRatioTarget?: number;
  debtServiceRatioTarget?: number;
  liquidityMonthsTarget?: [number, number];
}

// ── CRDT outbox / sync metadata ─────────────────────────────────────────────

/** crdt_oplog */
export interface CrdtOplogEntry {
  opId: string;
  tableName: string;
  recordId: string;
  operation: OplogOperation;
  payloadJson: string;
  hlcTimestamp: string;
  deviceId: string;
  isSynced: boolean;
  createdAt: string;
  /** Prior entity HLC this op supersedes; null for inserts. */
  baseHlc?: string | null;
  /** Shared UUID across all ops staged in one withTransaction unit of work. */
  batchId?: string;
  /** JSON array of HLCs explicitly superseded (conflict resolution). */
  supersedesHlcsJson?: string;
}

export type SyncConflictEntityType = "RECORD" | "TRANSACTION_BUNDLE";
export type SyncConflictStatus = "OPEN" | "RESOLVED_LOCAL" | "RESOLVED_REMOTE";
export type SyncConflictChoice = "KEEP_LOCAL" | "KEEP_REMOTE";

/** sync_conflicts — device-local conflict inbox rows, never CRDT-synced. */
export interface SyncConflict {
  id: string;
  entityType: SyncConflictEntityType;
  tableName: string;
  recordId: string;
  localHlc: string;
  remoteHlc: string;
  remoteDeviceId: string;
  localPayloadJson: string;
  remotePayloadJson: string;
  status: SyncConflictStatus;
  createdAt: string;
  resolvedAt: string | null;
}

export interface SyncDeltaOp {
  opId: string;
  tableName: string;
  recordId: string;
  operation: OplogOperation;
  payloadJson: string;
  hlcTimestamp: string;
  deviceId: string;
  createdAt: string;
  baseHlc?: string | null;
  batchId?: string;
  supersedesHlcsJson?: string;
}

export interface SyncDeltaPacket {
  formatVersion: number;
  packetId: string;
  sourceDeviceId: string;
  createdAt: string;
  fromHlc: string | null;
  toHlc: string | null;
  ops: SyncDeltaOp[];
}

export interface ApplyDeltaReport {
  appliedCount: number;
  skippedCount: number;
  autoMergedCount: number;
  conflictsOpened: number;
  openConflictCount: number;
  latestHlc: string | null;
}

/** sync_metadata — device-local, no CRDT metadata. */
export interface SyncMetadata {
  key: string;
  value: string;
}

/** Device-local key/value blob: secrets, caches, UI preferences. Never synced. */
export interface LocalConfigEntry {
  key: string;
  valueJson: string;
  updatedAt: string;
}

/** Public watch-only on-chain address. Never holds private keys or RPC URLs. */
export interface WatchToken {
  symbol: string;
  name: string;
  address: string;
  decimals: number;
  isCustom?: boolean;
}

/** watch_wallets — CRDT-synced public addresses and labels only. */
export interface WatchWallet extends SyncMeta {
  label: string;
  /** Chain id from @herta/importers-feeds; kept as string in the pure core. */
  chain: string;
  address: string;
  linkedWalletId?: string;
  trackedTokens: WatchToken[];
  lastSyncedAt: string | null;
}

/** UI asset-class toggle persisted across devices. */
export interface AppAssetClassSetting {
  id: string;
  name: string;
  desc: string;
  icon: string;
  enabled: boolean;
  classes: AssetClass[];
}

/** Dashboard workspace card placement (structurally compatible with @herta/plugin-sdk). */
export interface WorkspaceCardPlacement {
  id: string;
  visible: boolean;
  span?: "half" | "full";
  column?: "main" | "aside";
}

/** app_settings — cross-device accounting/domain settings. */
export interface AppSettings extends SyncMeta {
  baseCurrency: CurrencyCode;
  isMultiCurrencyEnabled: boolean;
  enabledCurrencies: CurrencyCode[];
  features: FeatureModules;
  assetClasses: AppAssetClassSetting[];
  desktopLayout?: WorkspaceCardPlacement[];
  mobileLayout?: WorkspaceCardPlacement[];
}

/** Complete RAM snapshot that mirrors the future SQLite schema. */
export interface FinanceSnapshot {
  walletTypes: WalletType[];
  wallets: Wallet[];
  transactionTypes: TransactionTypeMeta[];
  categoryGroups: CategoryGroup[];
  categories: Category[];
  transactions: Transaction[];
  journalEntries: JournalEntry[];
  categorizationRules: CategorizationRule[];
  budgetAllocations: BudgetAllocation[];
  recurringSchedules: RecurringTemplate[];
  assets: Asset[];
  assetLots: AssetLot[];
  assetTrades: AssetTrade[];
  marketPrices: MarketPrice[];
  debtProfiles: DebtProfile[];
  debtPayoffPlans: DebtPayoffPlan[];
  healthCheckupSettings: HealthCheckupSettings[];
  watchWallets: WatchWallet[];
  appSettings: AppSettings[];
  localConfig: LocalConfigEntry[];
  crdtOplog: CrdtOplogEntry[];
  syncMetadata: SyncMetadata[];
  syncConflicts: SyncConflict[];
}

// ── Selector result types ───────────────────────────────────────────────────

export interface PayoffScheduleRow {
  month: string;
  debtId: string;
  payment: number;
  interest: number;
  principal: number;
  remainingBalance: number;
}

export interface PayoffResult {
  schedule: PayoffScheduleRow[];
  months: number;
  totalInterest: number;
  payoffDate: string;
  perDebtPayoff: Record<string, string>;
}

export interface HealthRatio {
  id: "savings" | "debt" | "liquidity" | "emergency";
  label: string;
  value: number;
  target: number;
  inverted: boolean;
  unit: "percent" | "months";
  status: "GOOD" | "WARN" | "BAD";
}

export interface ImportedRow {
  id: string;
  date: string;
  payee: string;
  /** Absolute amount in base minor units; `inflow` carries the sign. */
  amount: number;
  inflow: boolean;
  suggestedCategoryId: string | null;
  accepted: boolean;
  /** Populated by the statement import pipeline. */
  reference?: string;
  currency?: CurrencyCode;
  nativeAmount?: number;
  fxRate?: number;
  importHash?: string;
  status?: "NEW" | "DUPLICATE_IN_LEDGER" | "DUPLICATE_IN_FILE";
  matchedRuleId?: string;
  matchedPattern?: string;
  matchType?: RuleMatchType;
  transactionTypeId?: string;
  toWalletId?: string;
  rowIndex?: number;
  rawDescription?: string;
}

export interface FeatureModules {
  strictZeroBudgeting: boolean;
  investments: boolean;
  debtPayoff: boolean;
  healthCheckup: boolean;
}

export interface DockItem {
  id: string;
  pinned: boolean;
}
