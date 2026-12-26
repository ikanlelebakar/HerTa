/**
 * @herta/plugin-sdk v1 — Manifest, capability, permission, theme, layout/widget,
 * importer, market feed, and external connector contracts.
 */

export const PLUGIN_CAPABILITIES = [
  "theme",
  "layout",
  "importer",
  "market_feed",
  "connector",
] as const;

export type PluginCapability = (typeof PLUGIN_CAPABILITIES)[number];

export const PLUGIN_READ_SCOPES = [
  "wallets:read",
  "transactions:read",
  "budgets:read",
  "portfolio:read",
  "debts:read",
  "health:read",
  "net_worth:read",
] as const;

export type PluginReadScope = (typeof PLUGIN_READ_SCOPES)[number];

export interface PluginSecretDeclaration {
  key: string;
  label: string;
  description?: string;
  required?: boolean;
}

export interface PluginPermissionSet {
  readScopes: PluginReadScope[];
  networkDomains: string[];
  secrets?: PluginSecretDeclaration[];
}

export interface PluginManifest {
  manifestVersion: 1;
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  homepageUrl?: string;
  capabilities: PluginCapability[];
  permissions: PluginPermissionSet;
  minAppVersion?: string;
}

// ── Theme Contract ──────────────────────────────────────────────────────────

export const THEME_COLOR_TOKEN_KEYS = [
  "background",
  "foreground",
  "card",
  "muted",
  "muted-foreground",
  "primary",
  "primary-foreground",
  "secondary",
  "border",
  "ring",
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
] as const;

export const THEME_TOKEN_KEYS = [
  ...THEME_COLOR_TOKEN_KEYS,
  "radius",
  "font-sans",
  "font-mono",
] as const;

export type ThemeColorTokenKey = (typeof THEME_COLOR_TOKEN_KEYS)[number];
export type ThemeTokenKey = (typeof THEME_TOKEN_KEYS)[number];

export interface ThemeTokens {
  background: string;
  foreground: string;
  card: string;
  muted: string;
  "muted-foreground": string;
  primary: string;
  "primary-foreground": string;
  secondary: string;
  border: string;
  ring: string;
  "chart-1": string;
  "chart-2": string;
  "chart-3": string;
  "chart-4": string;
  "chart-5": string;
  radius: string;
  "font-sans": string;
  "font-mono": string;
}

/** Backward-compatible single-appearance theme contract. */
export interface Theme {
  id: string;
  name: string;
  appearance: "light" | "dark";
  tokens: Partial<ThemeTokens>;
}

/** Declarative v1 theme plugin definition (supports light, dark, or both). */
export interface PluginThemeDefinition {
  id: string;
  name: string;
  light?: Partial<ThemeTokens>;
  dark?: Partial<ThemeTokens>;
}

// ── Layout & Declarative Widget Contract ────────────────────────────────────

export const BUILTIN_DASHBOARD_CARD_IDS = [
  "kpi_summary",
  "net_worth_chart",
  "recent_transactions",
  "envelope_highlights",
  "asset_allocation",
  "upcoming_bills",
  "health_score",
] as const;

export type BuiltinDashboardCardId = (typeof BUILTIN_DASHBOARD_CARD_IDS)[number];
export type PluginWidgetCardId = `plugin:${string}:${string}`;
export type DashboardCardId = BuiltinDashboardCardId | PluginWidgetCardId;

export interface WorkspaceCardPlacement {
  id: DashboardCardId;
  visible: boolean;
  span?: "half" | "full";
  column?: "main" | "aside";
}

export interface PluginWidgetMeta {
  id: string;
  title: string;
  description?: string;
  defaultSpan?: "half" | "full";
  defaultColumn?: "main" | "aside";
}

export interface PluginLayoutDefinition {
  id: string;
  name: string;
  description?: string;
  desktop?: WorkspaceCardPlacement[];
  mobile?: WorkspaceCardPlacement[];
  widgets?: PluginWidgetMeta[];
}

export interface DeclarativeWidgetItem {
  label: string;
  value: string;
  hint?: string;
  progressPct?: number;
}

export interface DeclarativeWidgetSeriesPoint {
  label: string;
  value: number;
}

export interface DeclarativeWidgetSpec {
  title: string;
  subtitle?: string;
  kind: "kpi" | "list" | "progress" | "sparkline";
  value?: string;
  delta?: string;
  items?: DeclarativeWidgetItem[];
  series?: DeclarativeWidgetSeriesPoint[];
  footerNote?: string;
}

// ── Importer Proposal Contract ──────────────────────────────────────────────

export interface PluginImporterRequest {
  filename: string;
  mimeType?: string;
  content: string;
}

export interface PluginImportProposalRow {
  date: string;
  description: string;
  signedMinorAmount: number;
  reference?: string;
  balanceMinorAmount?: number;
  currency?: string;
}

export interface PluginImportProposal {
  rows: PluginImportProposalRow[];
  warnings?: string[];
}

// ── Market Feed Contract ────────────────────────────────────────────────────

export type PluginMarketDomain = "FX" | "CRYPTO" | "STOCK" | "GOLD";

export interface PluginMarketFeedPriceRequest {
  key: string;
  symbol: string;
  assetClass: string;
  quoteCurrency: string;
}

export interface PluginMarketFeedRequest {
  domain: PluginMarketDomain;
  requests: PluginMarketFeedPriceRequest[];
  baseCurrency: string;
}

export interface PluginMarketFeedQuote {
  key: string;
  symbol: string;
  assetClass: string;
  quoteCurrency: string;
  price: number;
  priceInBase?: number;
  fetchedAt?: string;
}

export interface PluginMarketFeedResponse {
  quotes: PluginMarketFeedQuote[];
}

// ── External Tool Connector Contract ────────────────────────────────────────

export type PluginConnectorAction = "test" | "push" | "pull";

export interface PluginConnectorRequest {
  action: PluginConnectorAction;
  snapshotSlice: Record<string, unknown>;
  params?: Record<string, unknown>;
}

export interface PluginConnectorResponse {
  ok: boolean;
  summary: string;
  externalUrl?: string;
  proposedImportRows?: PluginImportProposalRow[];
  metadata?: Record<string, string | number | boolean>;
}

// ── Single-file Installable Bundle (.herta-plugin.json) ─────────────────────

export interface PluginBundle {
  formatVersion: 1;
  manifest: PluginManifest;
  theme?: PluginThemeDefinition;
  layout?: PluginLayoutDefinition;
  workerCode?: string;
  checksumSha256?: string;
}

// ── Host Bridge HTTP Contract ───────────────────────────────────────────────

export type PluginHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface PluginHttpFetchRequest {
  url: string;
  method?: PluginHttpMethod;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export interface PluginHttpFetchResponse {
  ok: boolean;
  status: number;
  headers: Record<string, string>;
  body: string;
}

// ── Validation Result ───────────────────────────────────────────────────────

export interface ValidationIssue {
  path: string;
  message: string;
}

export type ValidationResult<T> =
  | { ok: true; value: T; issues: [] }
  | { ok: false; issues: ValidationIssue[] };
