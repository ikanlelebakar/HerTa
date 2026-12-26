import type { FeatureModules, WorkspaceCardPlacement } from "@herta/core-engine";
import type { InstalledPluginRecord } from "./plugin-host";

export type WorkspaceSurface = "desktop" | "mobile";

export const DEFAULT_DESKTOP_LAYOUT: WorkspaceCardPlacement[] = [
  { id: "kpi_summary", visible: true, span: "full", column: "main" },
  { id: "net_worth_chart", visible: true, span: "full", column: "main" },
  { id: "recent_transactions", visible: true, span: "full", column: "main" },
  { id: "envelope_highlights", visible: true, span: "full", column: "aside" },
  { id: "asset_allocation", visible: true, span: "full", column: "aside" },
  { id: "upcoming_bills", visible: true, span: "full", column: "aside" },
];

export const DEFAULT_MOBILE_LAYOUT: WorkspaceCardPlacement[] = [
  { id: "kpi_summary", visible: true, span: "full" },
  { id: "envelope_highlights", visible: true, span: "full" },
  { id: "recent_transactions", visible: true, span: "full" },
  { id: "health_score", visible: true, span: "full" },
];

export interface AvailablePluginWidget {
  cardId: `plugin:${string}:${string}`;
  pluginId: string;
  pluginName: string;
  widgetId: string;
  title: string;
  description?: string;
  defaultSpan?: "half" | "full";
  defaultColumn?: "main" | "aside";
}

export function isPluginWidgetCardId(cardId: string): cardId is `plugin:${string}:${string}` {
  return /^plugin:[a-z0-9][a-z0-9._-]{2,63}:[a-z0-9][a-z0-9_-]{1,47}$/.test(cardId);
}

export function parsePluginWidgetCardId(
  cardId: string,
): { pluginId: string; widgetId: string } | null {
  if (!isPluginWidgetCardId(cardId)) return null;
  const parts = cardId.split(":");
  if (parts.length !== 3) return null;
  return { pluginId: parts[1], widgetId: parts[2] };
}

export function listAvailablePluginWidgets(
  installedPlugins: readonly InstalledPluginRecord[],
  safeMode: boolean,
): AvailablePluginWidget[] {
  if (safeMode) return [];
  const list: AvailablePluginWidget[] = [];
  for (const record of installedPlugins) {
    if (!record.enabled || !record.bundle.layout?.widgets?.length) continue;
    for (const widget of record.bundle.layout.widgets) {
      list.push({
        cardId: `plugin:${record.id}:${widget.id}`,
        pluginId: record.id,
        pluginName: record.bundle.manifest.name,
        widgetId: widget.id,
        title: widget.title,
        description: widget.description,
        defaultSpan: widget.defaultSpan,
        defaultColumn: widget.defaultColumn,
      });
    }
  }
  return list;
}

export function isCardDisabledByFeature(cardId: string, features: FeatureModules): boolean {
  if (cardId === "asset_allocation" && !features.investments) return true;
  if (cardId === "health_score" && !features.healthCheckup) return true;
  return false;
}

export function defaultLayoutFor(surface: WorkspaceSurface): WorkspaceCardPlacement[] {
  return (surface === "desktop" ? DEFAULT_DESKTOP_LAYOUT : DEFAULT_MOBILE_LAYOUT).map((item) => ({ ...item }));
}

/**
 * Normalizes a saved layout against built-in defaults (preserving any synced plugin:*
 * entries even if the plugin is not installed on this device) and produces both:
 * - `persisted`: full normalized layout safe to save back to CRDT `app_settings`
 * - `rendered`: cards currently renderable on this device (skipping hidden, feature-gated,
 *   or uninstalled/disabled/Safe-Mode plugin widgets without deleting them from storage).
 */
export function resolveWorkspaceLayout(
  saved: readonly WorkspaceCardPlacement[] | undefined | null,
  defaults: readonly WorkspaceCardPlacement[],
  availablePluginWidgets: readonly AvailablePluginWidget[],
  features: FeatureModules,
): {
  persisted: WorkspaceCardPlacement[];
  rendered: WorkspaceCardPlacement[];
} {
  const defaultMap = new Map(defaults.map((item) => [item.id, item]));
  const availableWidgetIds = new Set(availablePluginWidgets.map((w) => w.cardId));

  const seen = new Set<string>();
  const persisted: WorkspaceCardPlacement[] = [];

  for (const item of saved ?? []) {
    if (!item || typeof item.id !== "string" || seen.has(item.id)) continue;
    const isKnownBuiltin = defaultMap.has(item.id);
    const isPlugin = isPluginWidgetCardId(item.id);
    if (!isKnownBuiltin && !isPlugin) continue;
    seen.add(item.id);
    const fallback = defaultMap.get(item.id);
    persisted.push({
      id: item.id,
      visible: typeof item.visible === "boolean" ? item.visible : true,
      span: item.span ?? fallback?.span ?? "full",
      ...(item.column ?? fallback?.column ? { column: item.column ?? fallback?.column } : {}),
    });
  }

  for (const fallback of defaults) {
    if (!seen.has(fallback.id)) {
      seen.add(fallback.id);
      persisted.push({ ...fallback });
    }
  }

  const rendered = persisted.filter((item) => {
    if (!item.visible) return false;
    if (isCardDisabledByFeature(item.id, features)) return false;
    if (isPluginWidgetCardId(item.id) && !availableWidgetIds.has(item.id)) return false;
    return true;
  });

  return { persisted, rendered };
}
