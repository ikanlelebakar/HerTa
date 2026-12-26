import {
  BUILTIN_DASHBOARD_CARD_IDS,
  PLUGIN_CAPABILITIES,
  PLUGIN_READ_SCOPES,
  THEME_COLOR_TOKEN_KEYS,
  THEME_TOKEN_KEYS,
  type DeclarativeWidgetSpec,
  type PluginBundle,
  type PluginCapability,
  type PluginImportProposal,
  type PluginImportProposalRow,
  type PluginLayoutDefinition,
  type PluginManifest,
  type PluginReadScope,
  type PluginSecretDeclaration,
  type PluginThemeDefinition,
  type ThemeColorTokenKey,
  type ThemeTokenKey,
  type ThemeTokens,
  type ValidationIssue,
  type ValidationResult,
  type WorkspaceCardPlacement,
} from "./types";

export const MAX_PLUGIN_BUNDLE_BYTES = 512 * 1024;
export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{2,63}$/;
export const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
export const SECRET_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
export const WIDGET_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;

const CAPABILITY_SET = new Set<string>(PLUGIN_CAPABILITIES);
const READ_SCOPE_SET = new Set<string>(PLUGIN_READ_SCOPES);
const TOKEN_KEY_SET = new Set<string>(THEME_TOKEN_KEYS);
const COLOR_TOKEN_SET = new Set<string>(THEME_COLOR_TOKEN_KEYS);
const BUILTIN_CARD_SET = new Set<string>(BUILTIN_DASHBOARD_CARD_IDS);

const DANGEROUS_CSS_RE = /url\s*\(|@import|;|[{}]|expression\s*\(|javascript:|<\s*\/|\\/i;
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const FUNC_COLOR_RE = /^(?:rgb|rgba|hsl|hsla|oklch)\(\s*[0-9.%\s,/+deg-]{1,64}\)$/;
const RADIUS_RE = /^(?:0|(?:[0-9]+(?:\.[0-9]+)?)(px|rem))$/;
const SAFE_FONT_PART_RE = /^(?:"[A-Za-z0-9 _-]{1,48}"|'[A-Za-z0-9 _-]{1,48}'|[A-Za-z0-9 -]{1,48})$/;

const IPV4_LITERAL_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const HOSTNAME_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }
  return text.length * 2;
}

/** Strict domain validator: exact public dotted hostnames only (no wildcards, IPs, ports, or localhost). */
export function isValidAllowedDomain(domain: string): boolean {
  if (typeof domain !== "string") return false;
  const trimmed = domain.trim().toLowerCase();
  if (!trimmed || trimmed.length > 253) return false;
  if (
    trimmed.includes("*") ||
    trimmed.includes("/") ||
    trimmed.includes(":") ||
    trimmed.includes("@") ||
    /\s/.test(trimmed)
  ) {
    return false;
  }
  if (
    trimmed === "localhost" ||
    trimmed.endsWith(".localhost") ||
    trimmed.endsWith(".local") ||
    trimmed.endsWith(".internal")
  ) {
    return false;
  }
  if (IPV4_LITERAL_RE.test(trimmed)) return false;
  const labels = trimmed.split(".");
  if (labels.length < 2) return false;
  const tld = labels[labels.length - 1];
  if (!/^[a-z]{2,63}$/.test(tld)) return false;
  return labels.every((label) => HOSTNAME_LABEL_RE.test(label));
}

/** Enforces HTTPS, no embedded credentials, and exact hostname match against manifest allowlist. */
export function isUrlAllowedByManifest(url: string, allowedDomains: readonly string[]): boolean {
  if (typeof url !== "string" || !url.trim()) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  if (!isValidAllowedDomain(host)) return false;
  return allowedDomains.some((entry) => isValidAllowedDomain(entry) && entry.trim().toLowerCase() === host);
}

export interface SanitizeThemeTokensResult {
  sanitized: Partial<ThemeTokens>;
  rejected: { key: string; reason: string }[];
}

function validateColorValue(value: string): string | null {
  if (HEX_COLOR_RE.test(value) || FUNC_COLOR_RE.test(value)) return null;
  return "Invalid color value; expected hex, rgb/rgba, hsl/hsla, or oklch";
}

function validateRadiusValue(value: string): string | null {
  const match = RADIUS_RE.exec(value);
  if (!match) return "Invalid radius; expected 0, px, or rem";
  if (value === "0") return null;
  const unit = match[1];
  const numeric = Number.parseFloat(value);
  if (!Number.isFinite(numeric) || numeric < 0) return "Radius must be non-negative";
  if (unit === "px" && numeric > 32) return "Radius exceeds 32px limit";
  if (unit === "rem" && numeric > 2) return "Radius exceeds 2rem limit";
  return null;
}

function validateFontValue(value: string): string | null {
  if (value.length > 200) return "Font family exceeds 200 characters";
  const parts = value.split(",").map((part) => part.trim());
  if (parts.length === 0 || parts.some((part) => !SAFE_FONT_PART_RE.test(part))) {
    return "Invalid font family syntax";
  }
  return null;
}

/** Allowlist-only CSS custom property sanitizer blocking url(), @import, injection, and unknown tokens. */
export function sanitizeThemeTokens(
  tokens: Partial<Record<string, unknown>> | undefined | null,
): SanitizeThemeTokensResult {
  const sanitized: Partial<ThemeTokens> = {};
  const rejected: { key: string; reason: string }[] = [];
  if (!tokens || !isRecord(tokens)) return { sanitized, rejected };

  for (const [key, rawValue] of Object.entries(tokens)) {
    if (!TOKEN_KEY_SET.has(key)) {
      rejected.push({ key, reason: "Unknown theme token key" });
      continue;
    }
    if (typeof rawValue !== "string") {
      rejected.push({ key, reason: "Token value must be a string" });
      continue;
    }
    const value = rawValue.trim();
    if (!value) {
      rejected.push({ key, reason: "Token value cannot be empty" });
      continue;
    }
    if (DANGEROUS_CSS_RE.test(value)) {
      rejected.push({ key, reason: "Token value contains disallowed CSS syntax" });
      continue;
    }

    let error: string | null = null;
    if (COLOR_TOKEN_SET.has(key as ThemeColorTokenKey)) {
      error = validateColorValue(value);
    } else if (key === "radius") {
      error = validateRadiusValue(value);
    } else if (key === "font-sans" || key === "font-mono") {
      error = validateFontValue(value);
    }

    if (error) {
      rejected.push({ key, reason: error });
      continue;
    }
    sanitized[key as ThemeTokenKey] = value;
  }

  return { sanitized, rejected };
}

function validateCardPlacementList(
  raw: unknown,
  path: string,
  pluginId: string,
  widgetIds: Set<string>,
  issues: ValidationIssue[],
): WorkspaceCardPlacement[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    issues.push({ path, message: "Must be an array of card placements" });
    return undefined;
  }
  const placements: WorkspaceCardPlacement[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    const itemPath = `${path}[${i}]`;
    if (!isRecord(item) || typeof item.id !== "string" || typeof item.visible !== "boolean") {
      issues.push({ path: itemPath, message: "Placement requires string id and boolean visible" });
      continue;
    }
    const isBuiltin = BUILTIN_CARD_SET.has(item.id);
    const pluginPrefix = `plugin:${pluginId}:`;
    const isOwnWidget = item.id.startsWith(pluginPrefix) && widgetIds.has(item.id.slice(pluginPrefix.length));
    if (!isBuiltin && !isOwnWidget) {
      issues.push({ path: `${itemPath}.id`, message: `Unknown dashboard card id "${item.id}"` });
      continue;
    }
    if (item.span !== undefined && item.span !== "half" && item.span !== "full") {
      issues.push({ path: `${itemPath}.span`, message: 'span must be "half" or "full"' });
      continue;
    }
    if (item.column !== undefined && item.column !== "main" && item.column !== "aside") {
      issues.push({ path: `${itemPath}.column`, message: 'column must be "main" or "aside"' });
      continue;
    }
    placements.push({
      id: item.id as WorkspaceCardPlacement["id"],
      visible: item.visible,
      ...(item.span ? { span: item.span } : {}),
      ...(item.column ? { column: item.column } : {}),
    });
  }
  return placements;
}

export function validatePluginBundle(raw: unknown): ValidationResult<PluginBundle> {
  const issues: ValidationIssue[] = [];
  if (!isRecord(raw)) {
    return { ok: false, issues: [{ path: "$", message: "Plugin bundle must be a JSON object" }] };
  }

  let serializedSize = 0;
  try {
    serializedSize = utf8ByteLength(JSON.stringify(raw));
  } catch {
    return { ok: false, issues: [{ path: "$", message: "Plugin bundle is not JSON-serializable" }] };
  }
  if (serializedSize > MAX_PLUGIN_BUNDLE_BYTES) {
    return {
      ok: false,
      issues: [{ path: "$", message: `Plugin bundle exceeds ${MAX_PLUGIN_BUNDLE_BYTES} byte limit` }],
    };
  }

  if (raw.formatVersion !== 1) {
    issues.push({ path: "formatVersion", message: "formatVersion must be 1" });
  }

  if (!isRecord(raw.manifest)) {
    issues.push({ path: "manifest", message: "manifest object is required" });
    return { ok: false, issues };
  }

  const m = raw.manifest;
  if (m.manifestVersion !== 1) {
    issues.push({ path: "manifest.manifestVersion", message: "manifestVersion must be 1" });
  }
  const pluginId = typeof m.id === "string" ? m.id.trim() : "";
  if (!PLUGIN_ID_RE.test(pluginId)) {
    issues.push({ path: "manifest.id", message: "id must match /^[a-z0-9][a-z0-9._-]{2,63}$/" });
  }
  if (typeof m.name !== "string" || !m.name.trim() || m.name.length > 80) {
    issues.push({ path: "manifest.name", message: "name is required (1..80 chars)" });
  }
  if (typeof m.version !== "string" || !SEMVER_RE.test(m.version)) {
    issues.push({ path: "manifest.version", message: "version must be valid semver" });
  }
  if (typeof m.author !== "string" || !m.author.trim() || m.author.length > 80) {
    issues.push({ path: "manifest.author", message: "author is required (1..80 chars)" });
  }
  if (typeof m.description !== "string" || !m.description.trim() || m.description.length > 500) {
    issues.push({ path: "manifest.description", message: "description is required (1..500 chars)" });
  }
  if (m.homepageUrl !== undefined) {
    if (typeof m.homepageUrl !== "string") {
      issues.push({ path: "manifest.homepageUrl", message: "homepageUrl must be an HTTPS URL" });
    } else {
      try {
        const parsed = new URL(m.homepageUrl);
        if (parsed.protocol !== "https:") {
          issues.push({ path: "manifest.homepageUrl", message: "homepageUrl must use https://" });
        }
      } catch {
        issues.push({ path: "manifest.homepageUrl", message: "homepageUrl is not a valid URL" });
      }
    }
  }

  const capabilities: PluginCapability[] = [];
  if (!Array.isArray(m.capabilities) || m.capabilities.length === 0) {
    issues.push({ path: "manifest.capabilities", message: "At least one capability is required" });
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < m.capabilities.length; i += 1) {
      const cap = m.capabilities[i];
      if (typeof cap !== "string" || !CAPABILITY_SET.has(cap)) {
        issues.push({ path: `manifest.capabilities[${i}]`, message: `Unknown capability "${String(cap)}"` });
      } else if (!seen.has(cap)) {
        seen.add(cap);
        capabilities.push(cap as PluginCapability);
      }
    }
  }

  const readScopes: PluginReadScope[] = [];
  const networkDomains: string[] = [];
  const secrets: PluginSecretDeclaration[] = [];

  if (!isRecord(m.permissions)) {
    issues.push({ path: "manifest.permissions", message: "permissions object is required" });
  } else {
    if (!Array.isArray(m.permissions.readScopes)) {
      issues.push({ path: "manifest.permissions.readScopes", message: "readScopes must be an array" });
    } else {
      for (let i = 0; i < m.permissions.readScopes.length; i += 1) {
        const scope = m.permissions.readScopes[i];
        if (typeof scope !== "string" || !READ_SCOPE_SET.has(scope)) {
          issues.push({ path: `manifest.permissions.readScopes[${i}]`, message: `Invalid readScope "${String(scope)}"` });
        } else if (!readScopes.includes(scope as PluginReadScope)) {
          readScopes.push(scope as PluginReadScope);
        }
      }
    }

    if (!Array.isArray(m.permissions.networkDomains)) {
      issues.push({ path: "manifest.permissions.networkDomains", message: "networkDomains must be an array" });
    } else {
      for (let i = 0; i < m.permissions.networkDomains.length; i += 1) {
        const domain = m.permissions.networkDomains[i];
        if (typeof domain !== "string" || !isValidAllowedDomain(domain)) {
          issues.push({
            path: `manifest.permissions.networkDomains[${i}]`,
            message: `Invalid network domain "${String(domain)}" (exact public hostname required; no wildcards, IPs, or localhost)`,
          });
        } else {
          const normalized = domain.trim().toLowerCase();
          if (!networkDomains.includes(normalized)) networkDomains.push(normalized);
        }
      }
    }

    if (m.permissions.secrets !== undefined) {
      if (!Array.isArray(m.permissions.secrets)) {
        issues.push({ path: "manifest.permissions.secrets", message: "secrets must be an array" });
      } else {
        const seenKeys = new Set<string>();
        for (let i = 0; i < m.permissions.secrets.length; i += 1) {
          const entry = m.permissions.secrets[i];
          if (!isRecord(entry) || typeof entry.key !== "string" || !SECRET_KEY_RE.test(entry.key) || typeof entry.label !== "string" || !entry.label.trim()) {
            issues.push({ path: `manifest.permissions.secrets[${i}]`, message: "Secret declaration requires valid key and label" });
          } else if (!seenKeys.has(entry.key)) {
            seenKeys.add(entry.key);
            secrets.push({
              key: entry.key,
              label: entry.label.trim(),
              ...(typeof entry.description === "string" ? { description: entry.description } : {}),
              ...(typeof entry.required === "boolean" ? { required: entry.required } : {}),
            });
          }
        }
      }
    }
  }

  // Capability-to-payload consistency
  const hasCap = (c: PluginCapability) => capabilities.includes(c);

  let validatedTheme: PluginThemeDefinition | undefined;
  if (hasCap("theme")) {
    if (!isRecord(raw.theme) || typeof raw.theme.id !== "string" || !raw.theme.id.trim() || typeof raw.theme.name !== "string" || !raw.theme.name.trim()) {
      issues.push({ path: "theme", message: 'Capability "theme" requires a theme definition with id and name' });
    } else if (!raw.theme.light && !raw.theme.dark) {
      issues.push({ path: "theme", message: "Theme definition must include at least one of light or dark tokens" });
    } else {
      const lightRes = raw.theme.light ? sanitizeThemeTokens(raw.theme.light as Record<string, unknown>) : null;
      const darkRes = raw.theme.dark ? sanitizeThemeTokens(raw.theme.dark as Record<string, unknown>) : null;
      for (const rej of lightRes?.rejected ?? []) {
        issues.push({ path: `theme.light.${rej.key}`, message: rej.reason });
      }
      for (const rej of darkRes?.rejected ?? []) {
        issues.push({ path: `theme.dark.${rej.key}`, message: rej.reason });
      }
      validatedTheme = {
        id: raw.theme.id.trim(),
        name: raw.theme.name.trim(),
        ...(lightRes ? { light: lightRes.sanitized } : {}),
        ...(darkRes ? { dark: darkRes.sanitized } : {}),
      };
    }
  } else if (raw.theme !== undefined) {
    issues.push({ path: "theme", message: 'theme payload provided without "theme" capability' });
  }

  let validatedLayout: PluginLayoutDefinition | undefined;
  let requiresWorkerForWidgets = false;
  if (hasCap("layout")) {
    if (!isRecord(raw.layout) || typeof raw.layout.id !== "string" || !raw.layout.id.trim() || typeof raw.layout.name !== "string" || !raw.layout.name.trim()) {
      issues.push({ path: "layout", message: 'Capability "layout" requires a layout definition with id and name' });
    } else {
      const widgetIds = new Set<string>();
      const widgets: PluginLayoutDefinition["widgets"] = [];
      if (raw.layout.widgets !== undefined) {
        if (!Array.isArray(raw.layout.widgets)) {
          issues.push({ path: "layout.widgets", message: "layout.widgets must be an array" });
        } else {
          for (let i = 0; i < raw.layout.widgets.length; i += 1) {
            const w = raw.layout.widgets[i];
            if (!isRecord(w) || typeof w.id !== "string" || !WIDGET_ID_RE.test(w.id) || typeof w.title !== "string" || !w.title.trim()) {
              issues.push({ path: `layout.widgets[${i}]`, message: "Widget requires valid id and title" });
            } else {
              widgetIds.add(w.id);
              widgets.push({
                id: w.id,
                title: w.title.trim(),
                ...(typeof w.description === "string" ? { description: w.description } : {}),
                ...(w.defaultSpan === "half" || w.defaultSpan === "full" ? { defaultSpan: w.defaultSpan } : {}),
                ...(w.defaultColumn === "main" || w.defaultColumn === "aside" ? { defaultColumn: w.defaultColumn } : {}),
              });
            }
          }
        }
      }
      requiresWorkerForWidgets = widgets.length > 0;
      const desktop = validateCardPlacementList(raw.layout.desktop, "layout.desktop", pluginId, widgetIds, issues);
      const mobile = validateCardPlacementList(raw.layout.mobile, "layout.mobile", pluginId, widgetIds, issues);
      validatedLayout = {
        id: raw.layout.id.trim(),
        name: raw.layout.name.trim(),
        ...(typeof raw.layout.description === "string" ? { description: raw.layout.description } : {}),
        ...(desktop ? { desktop } : {}),
        ...(mobile ? { mobile } : {}),
        ...(widgets.length > 0 ? { widgets } : {}),
      };
    }
  } else if (raw.layout !== undefined) {
    issues.push({ path: "layout", message: 'layout payload provided without "layout" capability' });
  }

  const needsWorker =
    hasCap("importer") || hasCap("market_feed") || hasCap("connector") || requiresWorkerForWidgets;
  if (needsWorker && (typeof raw.workerCode !== "string" || !raw.workerCode.trim())) {
    issues.push({
      path: "workerCode",
      message: "workerCode is required for importer, market_feed, connector, or dynamic widget plugins",
    });
  }
  if (raw.workerCode !== undefined && typeof raw.workerCode !== "string") {
    issues.push({ path: "workerCode", message: "workerCode must be a string" });
  }
  if (raw.checksumSha256 !== undefined && (typeof raw.checksumSha256 !== "string" || !/^[a-fA-F0-9]{64}$/.test(raw.checksumSha256))) {
    issues.push({ path: "checksumSha256", message: "checksumSha256 must be a 64-char hex digest" });
  }

  if (issues.length > 0) return { ok: false, issues };

  const manifest: PluginManifest = {
    manifestVersion: 1,
    id: pluginId,
    name: (m.name as string).trim(),
    version: m.version as string,
    author: (m.author as string).trim(),
    description: (m.description as string).trim(),
    ...(typeof m.homepageUrl === "string" ? { homepageUrl: m.homepageUrl } : {}),
    capabilities,
    permissions: {
      readScopes,
      networkDomains,
      ...(secrets.length > 0 ? { secrets } : {}),
    },
    ...(typeof m.minAppVersion === "string" ? { minAppVersion: m.minAppVersion } : {}),
  };

  return {
    ok: true,
    issues: [],
    value: {
      formatVersion: 1,
      manifest,
      ...(validatedTheme ? { theme: validatedTheme } : {}),
      ...(validatedLayout ? { layout: validatedLayout } : {}),
      ...(typeof raw.workerCode === "string" && raw.workerCode.trim() ? { workerCode: raw.workerCode } : {}),
      ...(typeof raw.checksumSha256 === "string" ? { checksumSha256: raw.checksumSha256.toLowerCase() } : {}),
    },
  };
}

export function validateDeclarativeWidgetSpec(raw: unknown): ValidationResult<DeclarativeWidgetSpec> {
  const issues: ValidationIssue[] = [];
  if (!isRecord(raw)) {
    return { ok: false, issues: [{ path: "$", message: "Widget spec must be an object" }] };
  }
  if (typeof raw.title !== "string" || !raw.title.trim()) {
    issues.push({ path: "title", message: "title is required" });
  }
  if (raw.kind !== "kpi" && raw.kind !== "list" && raw.kind !== "progress" && raw.kind !== "sparkline") {
    issues.push({ path: "kind", message: 'kind must be "kpi", "list", "progress", or "sparkline"' });
  }

  let items: DeclarativeWidgetSpec["items"];
  if (raw.items !== undefined) {
    if (!Array.isArray(raw.items)) {
      issues.push({ path: "items", message: "items must be an array" });
    } else {
      items = [];
      for (let i = 0; i < raw.items.length; i += 1) {
        const it = raw.items[i];
        if (!isRecord(it) || typeof it.label !== "string" || typeof it.value !== "string") {
          issues.push({ path: `items[${i}]`, message: "item requires string label and value" });
        } else {
          items.push({
            label: it.label,
            value: it.value,
            ...(typeof it.hint === "string" ? { hint: it.hint } : {}),
            ...(typeof it.progressPct === "number" && Number.isFinite(it.progressPct)
              ? { progressPct: Math.max(0, Math.min(100, it.progressPct)) }
              : {}),
          });
        }
      }
    }
  }

  let series: DeclarativeWidgetSpec["series"];
  if (raw.series !== undefined) {
    if (!Array.isArray(raw.series)) {
      issues.push({ path: "series", message: "series must be an array" });
    } else {
      series = [];
      for (let i = 0; i < raw.series.length; i += 1) {
        const pt = raw.series[i];
        if (!isRecord(pt) || typeof pt.label !== "string" || typeof pt.value !== "number" || !Number.isFinite(pt.value)) {
          issues.push({ path: `series[${i}]`, message: "series point requires string label and finite numeric value" });
        } else {
          series.push({ label: pt.label, value: pt.value });
        }
      }
    }
  }

  if (issues.length > 0) return { ok: false, issues };

  return {
    ok: true,
    issues: [],
    value: {
      title: (raw.title as string).trim(),
      ...(typeof raw.subtitle === "string" ? { subtitle: raw.subtitle } : {}),
      kind: raw.kind as DeclarativeWidgetSpec["kind"],
      ...(typeof raw.value === "string" ? { value: raw.value } : {}),
      ...(typeof raw.delta === "string" ? { delta: raw.delta } : {}),
      ...(items ? { items } : {}),
      ...(series ? { series } : {}),
      ...(typeof raw.footerNote === "string" ? { footerNote: raw.footerNote } : {}),
    },
  };
}

export function validateImportProposal(raw: unknown): ValidationResult<PluginImportProposal> {
  const issues: ValidationIssue[] = [];
  if (!isRecord(raw) || !Array.isArray(raw.rows)) {
    return { ok: false, issues: [{ path: "rows", message: "Importer must return { rows: [...] }" }] };
  }
  const rows: PluginImportProposalRow[] = [];
  for (let i = 0; i < raw.rows.length; i += 1) {
    const r = raw.rows[i];
    if (
      !isRecord(r) ||
      typeof r.date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(r.date) ||
      typeof r.description !== "string" ||
      !r.description.trim() ||
      typeof r.signedMinorAmount !== "number" ||
      !Number.isFinite(r.signedMinorAmount)
    ) {
      issues.push({
        path: `rows[${i}]`,
        message: "Row requires YYYY-MM-DD date, non-empty description, and finite signedMinorAmount",
      });
      continue;
    }
    rows.push({
      date: r.date,
      description: r.description.trim(),
      signedMinorAmount: Math.round(r.signedMinorAmount),
      ...(typeof r.reference === "string" && r.reference.trim() ? { reference: r.reference.trim() } : {}),
      ...(typeof r.balanceMinorAmount === "number" && Number.isFinite(r.balanceMinorAmount)
        ? { balanceMinorAmount: Math.round(r.balanceMinorAmount) }
        : {}),
      ...(typeof r.currency === "string" && r.currency.trim() ? { currency: r.currency.trim().toUpperCase() } : {}),
    });
  }
  const warnings = Array.isArray(raw.warnings)
    ? raw.warnings.filter((w): w is string => typeof w === "string")
    : undefined;
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, issues: [], value: { rows, ...(warnings ? { warnings } : {}) } };
}
