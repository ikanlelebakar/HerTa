//! Static table/column allowlist mirrored 1:1 from ROW_SPECS in
//! packages/database-sync/src/index.ts. The frontend sends only table names,
//! column maps and values; SQL identifiers are always sourced from here.

pub struct TableSpec {
    /// Frontend `FinanceSnapshot` / ROW_SPECS key (protocol table name).
    pub domain: &'static str,
    /// Physical SQLite table name.
    pub sql: &'static str,
    /// Primary key column.
    pub pk: &'static str,
    /// Allowed columns in DDL order.
    pub columns: &'static [&'static str],
}

pub const TABLES: &[TableSpec] = &[
    TableSpec {
        domain: "walletTypes",
        sql: "wallet_types",
        pk: "id",
        columns: &[
            "id", "name", "accounting_nature", "icon", "sort_order", "is_archived", "kind", "liquidity",
            "counts_as_asset", "hlc_timestamp", "device_id", "deleted_at",
        ],
    },
    TableSpec {
        domain: "wallets",
        sql: "wallets",
        pk: "id",
        columns: &[
            "id", "wallet_type_id", "name", "currency_code", "institution_name", "initial_balance", "opening_balance",
            "include_in_net_worth", "include_in_zbb", "liquidity_tier", "is_emergency_fund", "color_hex",
            "is_archived", "archived", "account_group", "icon", "statement_due_day", "credit_limit",
            "public_address", "hlc_timestamp", "device_id", "deleted_at",
        ],
    },
    TableSpec {
        domain: "transactionTypes",
        sql: "transaction_types",
        pk: "id",
        columns: &[
            "id", "name", "flow_behavior", "requires_category", "is_archived", "hlc_timestamp", "device_id",
            "deleted_at",
        ],
    },
    TableSpec {
        domain: "categoryGroups",
        sql: "category_groups",
        pk: "id",
        columns: &["id", "name", "kind", "hlc_timestamp", "device_id", "deleted_at"],
    },
    TableSpec {
        domain: "categories",
        sql: "categories",
        pk: "id",
        columns: &[
            "id", "parent_id", "name", "name_id", "label", "category_group", "default_flow", "cashflow_class",
            "linked_wallet_id", "is_system_managed", "is_emergency_fund", "icon", "color_hex", "is_archived",
            "archived", "group_id", "monthly_target", "rollover", "sort_order", "hlc_timestamp", "device_id",
            "deleted_at",
        ],
    },
    TableSpec {
        domain: "transactions",
        sql: "transactions",
        pk: "id",
        columns: &[
            "id", "transaction_type_id", "transaction_date", "date", "payee", "note", "status",
            "import_source", "import_hash", "type", "wallet_id", "to_wallet_id", "category_id", "amount",
            "native_amount", "currency", "fx_rate", "splits_json", "imported", "created_at",
            "hlc_timestamp", "device_id", "deleted_at",
        ],
    },
    TableSpec {
        domain: "journalEntries",
        sql: "journal_entries",
        pk: "id",
        columns: &[
            "id", "transaction_id", "wallet_id", "category_id", "asset_id", "entry_side", "entry_role",
            "amount", "signed_amount", "currency_code", "exchange_rate", "base_signed_amount", "memo",
            "hlc_timestamp", "device_id", "deleted_at",
        ],
    },
    TableSpec {
        domain: "categorizationRules",
        sql: "categorization_rules",
        pk: "id",
        columns: &[
            "id", "keyword_pattern", "match_type", "target_category_id", "target_transaction_type_id",
            "priority", "pattern", "category_id", "active", "wallet_id", "direction", "min_minor_amount",
            "max_minor_amount", "target_payee", "transfer_wallet_id", "hlc_timestamp", "device_id",
            "deleted_at",
        ],
    },
    TableSpec {
        domain: "budgetAllocations",
        sql: "budget_allocations",
        pk: "id",
        columns: &[
            "id", "month_key", "category_id", "assigned_amount", "rollover_enabled", "target_type",
            "target_amount", "target_date", "month", "assigned", "hlc_timestamp", "device_id", "deleted_at",
        ],
    },
    TableSpec {
        domain: "recurringSchedules",
        sql: "recurring_schedules",
        pk: "id",
        columns: &[
            "id", "name", "wallet_id", "category_id", "transaction_type_id", "amount", "frequency",
            "next_due_date", "auto_post", "payee", "type", "every_months", "next_due", "hlc_timestamp",
            "device_id", "deleted_at",
        ],
    },
    TableSpec {
        domain: "assets",
        sql: "assets",
        pk: "id",
        columns: &[
            "id", "symbol", "name", "asset_class", "currency_code", "price_source", "public_address",
            "metadata_json", "currency", "wallet_id", "manual_buyback_price", "hlc_timestamp", "device_id",
            "deleted_at",
        ],
    },
    TableSpec {
        domain: "assetLots",
        sql: "asset_lots",
        pk: "id",
        columns: &[
            "id", "asset_id", "quantity", "cost_basis_per_unit", "opened_at", "hlc_timestamp", "device_id",
            "deleted_at",
        ],
    },
    TableSpec {
        domain: "assetTrades",
        sql: "asset_trades",
        pk: "id",
        columns: &[
            "id", "transaction_id", "asset_id", "wallet_id", "trade_side", "quantity", "price_per_unit",
            "fee_amount", "cost_basis_delta", "realized_pnl", "side", "date", "fee", "cash_wallet_id",
            "hlc_timestamp", "device_id", "deleted_at",
        ],
    },
    TableSpec {
        domain: "marketPrices",
        sql: "market_price_cache",
        pk: "key",
        columns: &[
            "key", "symbol", "price", "currency_code", "manual_override_price", "updated_at", "currency",
            "as_of", "asset_class", "quote_currency", "base_currency", "price_in_base", "provider_id",
            "provider_tier", "fetched_at", "is_stale",
        ],
    },
    TableSpec {
        domain: "debtProfiles",
        sql: "debt_profiles",
        pk: "id",
        columns: &[
            "id", "wallet_id", "debt_type", "principal_initial", "interest_rate_apr",
            "interest_compounding", "minimum_payment", "due_day_of_month", "is_included_in_planner",
            "name", "principal", "apr", "due_day", "hlc_timestamp", "device_id", "deleted_at",
        ],
    },
    TableSpec {
        domain: "debtPayoffPlans",
        sql: "debt_payoff_plans",
        pk: "id",
        columns: &[
            "id", "strategy", "monthly_extra_budget", "custom_priority_json", "extra_monthly_budget",
            "hlc_timestamp", "device_id", "deleted_at",
        ],
    },
    TableSpec {
        domain: "healthCheckupSettings",
        sql: "health_checkup_settings",
        pk: "id",
        columns: &[
            "id", "emergency_fund_target_months", "savings_rate_target_pct", "debt_service_max_pct",
            "liquidity_min_months", "evaluation_window_months", "window_months", "savings_ratio_target",
            "debt_service_ratio_target", "liquidity_months_target_json", "hlc_timestamp", "device_id",
            "deleted_at",
        ],
    },
    TableSpec {
        domain: "watchWallets",
        sql: "watch_wallets",
        pk: "id",
        columns: &[
            "id", "label", "chain", "address", "linked_wallet_id", "tracked_tokens_json", "last_synced_at",
            "hlc_timestamp", "device_id", "deleted_at",
        ],
    },
    TableSpec {
        domain: "appSettings",
        sql: "app_settings",
        pk: "id",
        columns: &[
            "id", "base_currency", "is_multi_currency_enabled", "enabled_currencies_json", "features_json",
            "asset_classes_json", "hlc_timestamp", "device_id", "deleted_at", "desktop_layout_json",
            "mobile_layout_json",
        ],
    },
    TableSpec {
        domain: "localConfig",
        sql: "local_config",
        pk: "key",
        columns: &["key", "value_json", "updated_at"],
    },
    TableSpec {
        domain: "crdtOplog",
        sql: "crdt_oplog",
        pk: "op_id",
        columns: &[
            "op_id", "table_name", "record_id", "operation", "payload_json", "hlc_timestamp", "device_id",
            "is_synced", "created_at", "base_hlc", "batch_id", "supersedes_hlcs_json",
        ],
    },
    TableSpec {
        domain: "syncMetadata",
        sql: "sync_metadata",
        pk: "key",
        columns: &["key", "value"],
    },
    TableSpec {
        domain: "syncConflicts",
        sql: "sync_conflicts",
        pk: "id",
        columns: &[
            "id", "entity_type", "table_name", "record_id", "local_hlc", "remote_hlc", "remote_device_id",
            "local_payload_json", "remote_payload_json", "status", "created_at", "resolved_at",
        ],
    },
];

/// Device-local tables never enter delta packets or emit crdt_oplog rows.
pub fn is_device_local(spec: &TableSpec) -> bool {
    matches!(
        spec.sql,
        "market_price_cache" | "local_config" | "crdt_oplog" | "sync_metadata" | "sync_conflicts"
    )
}

/// Accept the domain/protocol key and the physical SQL table name.
pub fn find_table(name: &str) -> Option<&'static TableSpec> {
    TABLES.iter().find(|spec| spec.domain == name || spec.sql == name)
}

pub fn is_allowed_column(spec: &TableSpec, column: &str) -> bool {
    spec.columns.contains(&column)
}
