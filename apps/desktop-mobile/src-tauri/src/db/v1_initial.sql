-- Version 1 initial schema for HerTa. Every column mirrors ROW_SPECS in
-- packages/database-sync/src/index.ts; logical foreign keys are deferred so
-- one batch may insert related rows in any order.

CREATE TABLE IF NOT EXISTS wallet_types (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT,
    accounting_nature TEXT,
    icon TEXT,
    sort_order INTEGER,
    is_archived INTEGER,
    kind TEXT,
    liquidity TEXT,
    counts_as_asset INTEGER,
    hlc_timestamp TEXT,
    device_id TEXT,
    deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS wallets (
    id TEXT PRIMARY KEY NOT NULL,
    wallet_type_id TEXT,
    name TEXT,
    currency_code TEXT,
    institution_name TEXT,
    initial_balance INTEGER,
    opening_balance INTEGER,
    include_in_net_worth INTEGER,
    include_in_zbb INTEGER,
    liquidity_tier TEXT,
    is_emergency_fund INTEGER,
    color_hex TEXT,
    is_archived INTEGER,
    archived INTEGER,
    account_group TEXT,
    icon TEXT,
    statement_due_day INTEGER,
    credit_limit INTEGER,
    public_address TEXT,
    hlc_timestamp TEXT,
    device_id TEXT,
    deleted_at TEXT,
    FOREIGN KEY (wallet_type_id) REFERENCES wallet_types(id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS transaction_types (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT,
    flow_behavior TEXT,
    requires_category INTEGER,
    is_archived INTEGER,
    hlc_timestamp TEXT,
    device_id TEXT,
    deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS category_groups (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT,
    kind TEXT,
    hlc_timestamp TEXT,
    device_id TEXT,
    deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY NOT NULL,
    parent_id TEXT,
    name TEXT,
    name_id TEXT,
    label TEXT,
    category_group TEXT,
    default_flow TEXT,
    cashflow_class TEXT,
    linked_wallet_id TEXT,
    is_system_managed INTEGER,
    is_emergency_fund INTEGER,
    icon TEXT,
    color_hex TEXT,
    is_archived INTEGER,
    archived INTEGER,
    group_id TEXT,
    monthly_target INTEGER,
    rollover INTEGER,
    sort_order INTEGER,
    hlc_timestamp TEXT,
    device_id TEXT,
    deleted_at TEXT,
    FOREIGN KEY (parent_id) REFERENCES categories(id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (linked_wallet_id) REFERENCES wallets(id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (group_id) REFERENCES category_groups(id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY NOT NULL,
    transaction_type_id TEXT,
    transaction_date TEXT,
    date TEXT,
    payee TEXT,
    note TEXT,
    status TEXT,
    import_source TEXT,
    import_hash TEXT,
    type TEXT,
    wallet_id TEXT,
    to_wallet_id TEXT,
    category_id TEXT,
    amount INTEGER,
    native_amount INTEGER,
    currency TEXT,
    fx_rate REAL,
    splits_json TEXT,
    imported INTEGER,
    created_at INTEGER,
    hlc_timestamp TEXT,
    device_id TEXT,
    deleted_at TEXT,
    FOREIGN KEY (transaction_type_id) REFERENCES transaction_types(id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (wallet_id) REFERENCES wallets(id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (to_wallet_id) REFERENCES wallets(id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (category_id) REFERENCES categories(id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS journal_entries (
    id TEXT PRIMARY KEY NOT NULL,
    transaction_id TEXT,
    wallet_id TEXT,
    category_id TEXT,
    asset_id TEXT,
    entry_side TEXT,
    entry_role TEXT,
    amount INTEGER,
    signed_amount INTEGER,
    currency_code TEXT,
    exchange_rate REAL,
    base_signed_amount INTEGER,
    memo TEXT,
    hlc_timestamp TEXT,
    device_id TEXT,
    deleted_at TEXT,
    FOREIGN KEY (transaction_id) REFERENCES transactions(id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (wallet_id) REFERENCES wallets(id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (category_id) REFERENCES categories(id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (asset_id) REFERENCES assets(id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS categorization_rules (
    id TEXT PRIMARY KEY NOT NULL,
    keyword_pattern TEXT,
    match_type TEXT,
    target_category_id TEXT,
    target_transaction_type_id TEXT,
    priority INTEGER,
    pattern TEXT,
    category_id TEXT,
    active INTEGER,
    wallet_id TEXT,
    direction TEXT,
    min_minor_amount INTEGER,
    max_minor_amount INTEGER,
    target_payee TEXT,
    transfer_wallet_id TEXT,
    hlc_timestamp TEXT,
    device_id TEXT,
    deleted_at TEXT,
    FOREIGN KEY (target_category_id) REFERENCES categories(id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (target_transaction_type_id) REFERENCES transaction_types(id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (category_id) REFERENCES categories(id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (wallet_id) REFERENCES wallets(id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (transfer_wallet_id) REFERENCES wallets(id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS budget_allocations (
    id TEXT PRIMARY KEY NOT NULL,
    month_key TEXT,
    category_id TEXT,
    assigned_amount INTEGER,
    rollover_enabled INTEGER,
    target_type TEXT,
    target_amount INTEGER,
    target_date TEXT,
    month TEXT,
    assigned INTEGER,
    hlc_timestamp TEXT,
    device_id TEXT,
    deleted_at TEXT,
    FOREIGN KEY (category_id) REFERENCES categories(id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS recurring_schedules (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT,
    wallet_id TEXT,
    category_id TEXT,
    transaction_type_id TEXT,
    amount INTEGER,
    frequency TEXT,
    next_due_date TEXT,
    auto_post INTEGER,
    payee TEXT,
    type TEXT,
    every_months INTEGER,
    next_due TEXT,
    hlc_timestamp TEXT,
    device_id TEXT,
    deleted_at TEXT,
    FOREIGN KEY (wallet_id) REFERENCES wallets(id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (category_id) REFERENCES categories(id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (transaction_type_id) REFERENCES transaction_types(id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY NOT NULL,
    symbol TEXT,
    name TEXT,
    asset_class TEXT,
    currency_code TEXT,
    price_source TEXT,
    public_address TEXT,
    metadata_json TEXT,
    currency TEXT,
    wallet_id TEXT,
    manual_buyback_price INTEGER,
    hlc_timestamp TEXT,
    device_id TEXT,
    deleted_at TEXT,
    FOREIGN KEY (wallet_id) REFERENCES wallets(id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS asset_lots (
    id TEXT PRIMARY KEY NOT NULL,
    asset_id TEXT,
    quantity REAL,
    cost_basis_per_unit INTEGER,
    opened_at TEXT,
    hlc_timestamp TEXT,
    device_id TEXT,
    deleted_at TEXT,
    FOREIGN KEY (asset_id) REFERENCES assets(id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS asset_trades (
    id TEXT PRIMARY KEY NOT NULL,
    transaction_id TEXT,
    asset_id TEXT,
    wallet_id TEXT,
    trade_side TEXT,
    quantity REAL,
    price_per_unit INTEGER,
    fee_amount INTEGER,
    cost_basis_delta INTEGER,
    realized_pnl INTEGER,
    side TEXT,
    date TEXT,
    fee INTEGER,
    cash_wallet_id TEXT,
    hlc_timestamp TEXT,
    device_id TEXT,
    deleted_at TEXT,
    FOREIGN KEY (transaction_id) REFERENCES transactions(id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (asset_id) REFERENCES assets(id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (wallet_id) REFERENCES wallets(id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (cash_wallet_id) REFERENCES wallets(id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS market_price_cache (
    key TEXT PRIMARY KEY NOT NULL,
    symbol TEXT,
    price INTEGER,
    currency_code TEXT,
    manual_override_price INTEGER,
    updated_at TEXT,
    currency TEXT,
    as_of TEXT,
    asset_class TEXT,
    quote_currency TEXT,
    base_currency TEXT,
    price_in_base INTEGER,
    provider_id TEXT,
    provider_tier INTEGER,
    fetched_at TEXT,
    is_stale INTEGER
);

CREATE TABLE IF NOT EXISTS debt_profiles (
    id TEXT PRIMARY KEY NOT NULL,
    wallet_id TEXT,
    debt_type TEXT,
    principal_initial INTEGER,
    interest_rate_apr REAL,
    interest_compounding TEXT,
    minimum_payment INTEGER,
    due_day_of_month INTEGER,
    is_included_in_planner INTEGER,
    name TEXT,
    principal INTEGER,
    apr REAL,
    due_day INTEGER,
    hlc_timestamp TEXT,
    device_id TEXT,
    deleted_at TEXT,
    FOREIGN KEY (wallet_id) REFERENCES wallets(id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS debt_payoff_plans (
    id TEXT PRIMARY KEY NOT NULL,
    strategy TEXT,
    monthly_extra_budget INTEGER,
    custom_priority_json TEXT,
    extra_monthly_budget INTEGER,
    hlc_timestamp TEXT,
    device_id TEXT,
    deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS health_checkup_settings (
    id TEXT PRIMARY KEY NOT NULL,
    emergency_fund_target_months INTEGER,
    savings_rate_target_pct REAL,
    debt_service_max_pct REAL,
    liquidity_min_months INTEGER,
    evaluation_window_months INTEGER,
    window_months INTEGER,
    savings_ratio_target REAL,
    debt_service_ratio_target REAL,
    liquidity_months_target_json TEXT,
    hlc_timestamp TEXT,
    device_id TEXT,
    deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS watch_wallets (
    id TEXT PRIMARY KEY NOT NULL,
    label TEXT,
    chain TEXT,
    address TEXT,
    linked_wallet_id TEXT,
    tracked_tokens_json TEXT,
    last_synced_at TEXT,
    hlc_timestamp TEXT,
    device_id TEXT,
    deleted_at TEXT,
    FOREIGN KEY (linked_wallet_id) REFERENCES wallets(id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE IF NOT EXISTS app_settings (
    id TEXT PRIMARY KEY NOT NULL,
    base_currency TEXT,
    is_multi_currency_enabled INTEGER,
    enabled_currencies_json TEXT,
    features_json TEXT,
    asset_classes_json TEXT,
    hlc_timestamp TEXT,
    device_id TEXT,
    deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS local_config (
    key TEXT PRIMARY KEY NOT NULL,
    value_json TEXT,
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS crdt_oplog (
    op_id TEXT PRIMARY KEY NOT NULL,
    table_name TEXT,
    record_id TEXT,
    operation TEXT,
    payload_json TEXT,
    hlc_timestamp TEXT,
    device_id TEXT,
    is_synced INTEGER,
    created_at TEXT
);

CREATE TABLE IF NOT EXISTS sync_metadata (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT
);

CREATE INDEX IF NOT EXISTS idx_journal_entries_transaction_id ON journal_entries(transaction_id);
CREATE INDEX IF NOT EXISTS idx_journal_entries_wallet_id ON journal_entries(wallet_id);
CREATE INDEX IF NOT EXISTS idx_transactions_import_hash ON transactions(import_hash);
CREATE INDEX IF NOT EXISTS idx_transactions_transaction_date ON transactions(transaction_date);
CREATE INDEX IF NOT EXISTS idx_budget_allocations_month_category ON budget_allocations(month_key, category_id);
CREATE INDEX IF NOT EXISTS idx_crdt_oplog_sync_hlc ON crdt_oplog(is_synced, hlc_timestamp);
