import { ArrowDown, ArrowUp, Plus, Puzzle, RotateCcw, ShieldAlert, Trash2 } from "lucide-react";
import { useHerTa } from "@/lib/store";
import { useT, type TranslationKey } from "@/lib/i18n";
import {
  defaultLayoutFor,
  isCardDisabledByFeature,
  isPluginWidgetCardId,
  listAvailablePluginWidgets,
  parsePluginWidgetCardId,
  resolveWorkspaceLayout,
  type WorkspaceSurface,
} from "@/lib/workspace-layout";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

const BUILTIN_CARD_LABEL_KEYS: Record<string, TranslationKey> = {
  kpi_summary: "wsCardKpiSummary",
  net_worth_chart: "wsCardNetWorthChart",
  recent_transactions: "wsCardRecentTransactions",
  envelope_highlights: "wsCardEnvelopeHighlights",
  asset_allocation: "wsCardAssetAllocation",
  upcoming_bills: "wsCardUpcomingBills",
  health_score: "wsCardHealthScore",
};

export function WorkspaceCustomizer({
  surface,
  onDone,
}: {
  surface: WorkspaceSurface;
  onDone: () => void;
}) {
  const t = useT();
  const features = useHerTa((s) => s.features);
  const installedPlugins = useHerTa((s) => s.installedPlugins);
  const pluginsSafeMode = useHerTa((s) => s.pluginsSafeMode);
  const savedLayout = useHerTa((s) => (surface === "desktop" ? s.desktopLayout : s.mobileLayout));

  const toggleWorkspaceCard = useHerTa((s) => s.toggleWorkspaceCard);
  const moveWorkspaceCard = useHerTa((s) => s.moveWorkspaceCard);
  const updateWorkspaceCardPlacement = useHerTa((s) => s.updateWorkspaceCardPlacement);
  const addPluginWidgetToWorkspace = useHerTa((s) => s.addPluginWidgetToWorkspace);
  const removePluginWidgetFromWorkspace = useHerTa((s) => s.removePluginWidgetFromWorkspace);
  const applyPluginLayoutPreset = useHerTa((s) => s.applyPluginLayoutPreset);
  const resetWorkspaceLayout = useHerTa((s) => s.resetWorkspaceLayout);

  const availableWidgets = listAvailablePluginWidgets(installedPlugins, pluginsSafeMode);
  const { persisted } = resolveWorkspaceLayout(
    savedLayout,
    defaultLayoutFor(surface),
    availableWidgets,
    features,
  );

  const layoutPresetPlugins = pluginsSafeMode
    ? []
    : installedPlugins.filter(
        (p) =>
          p.enabled &&
          p.bundle.layout &&
          (surface === "desktop" ? Boolean(p.bundle.layout.desktop?.length) : Boolean(p.bundle.layout.mobile?.length)),
      );

  const labelForCard = (cardId: string): string => {
    const key = BUILTIN_CARD_LABEL_KEYS[cardId];
    if (key) return t(key);
    const parsed = parsePluginWidgetCardId(cardId);
    if (!parsed) return cardId;
    const found = availableWidgets.find((w) => w.cardId === cardId);
    return found ? `${found.title} (${found.pluginName})` : `${parsed.widgetId} (${parsed.pluginId})`;
  };

  return (
    <Card data-workspace-customizer={surface} className="space-y-4 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="text-sm font-semibold">{t("wsBuilderTitle")}</div>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("wsBuilderHint")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void resetWorkspaceLayout(surface)}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t("wsResetDefaultBtn")}
          </Button>
          <Button type="button" size="sm" onClick={onDone}>
            {t("wsDoneBtn")}
          </Button>
        </div>
      </div>

      {/* Card Order, Visibility, & Placement */}
      <div className="space-y-2">
        {persisted.map((item, idx) => {
          const isPlugin = isPluginWidgetCardId(item.id);
          const pluginInstalled = !isPlugin || availableWidgets.some((w) => w.cardId === item.id);
          const featureDisabled = isCardDisabledByFeature(item.id, features);
          if (isPlugin && !pluginInstalled) {
            // Keep uninstalled synced plugin widget untouched in storage without cluttering UI
            return null;
          }
          const label = labelForCard(item.id);
          return (
            <div
              key={item.id}
              data-customizer-card={item.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <Switch
                  aria-label={`Toggle ${label}`}
                  checked={item.visible}
                  disabled={featureDisabled}
                  onCheckedChange={(checked) => void toggleWorkspaceCard(surface, item.id, checked)}
                />
                <span className={cn("truncate text-xs font-medium", (!item.visible || featureDisabled) && "text-muted-foreground")}>
                  {label}
                </span>
                {featureDisabled && (
                  <span className="rounded-full border border-border bg-background px-2 py-0.5 font-mono text-[9px] uppercase text-muted-foreground">
                    {t("wsDisabledInFeatures")}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {surface === "desktop" && (
                  <>
                    <div className="inline-flex rounded-md border border-border bg-background p-0.5">
                      {(["main", "aside"] as const).map((col) => (
                        <button
                          key={col}
                          type="button"
                          onClick={() => void updateWorkspaceCardPlacement(surface, item.id, { column: col })}
                          className={cn(
                            "cursor-pointer rounded-sm px-2 py-0.5 font-mono text-[10px]",
                            (item.column ?? "main") === col
                              ? "bg-primary text-primary-foreground"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {col === "main" ? t("wsColumnMain") : t("wsColumnAside")}
                        </button>
                      ))}
                    </div>
                    {(item.column ?? "main") === "main" && (
                      <div className="inline-flex rounded-md border border-border bg-background p-0.5">
                        {(["full", "half"] as const).map((span) => (
                          <button
                            key={span}
                            type="button"
                            onClick={() => void updateWorkspaceCardPlacement(surface, item.id, { span })}
                            className={cn(
                              "cursor-pointer rounded-sm px-2 py-0.5 font-mono text-[10px]",
                              (item.span ?? "full") === span
                                ? "bg-primary text-primary-foreground"
                                : "text-muted-foreground hover:text-foreground",
                            )}
                          >
                            {span === "full" ? t("wsSpanFull") : t("wsSpanHalf")}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 w-7 p-0"
                  disabled={idx === 0}
                  aria-label={`${t("wsMoveUp")} ${label}`}
                  onClick={() => void moveWorkspaceCard(surface, item.id, "up")}
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 w-7 p-0"
                  disabled={idx === persisted.length - 1}
                  aria-label={`${t("wsMoveDown")} ${label}`}
                  onClick={() => void moveWorkspaceCard(surface, item.id, "down")}
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </Button>
                {isPlugin && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 w-7 p-0"
                    aria-label={`${t("wsRemoveWidgetBtn")} ${label}`}
                    onClick={() => void removePluginWidgetFromWorkspace(surface, item.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Safe Mode notice or Plugin Widgets / Layout Presets */}
      {pluginsSafeMode ? (
        <div
          role="status"
          className="flex items-center gap-2 rounded-md border border-border bg-muted/50 px-3 py-2 text-xs text-muted-foreground"
        >
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          <span>{t("wsSafeModeWidgetsNotice")}</span>
        </div>
      ) : (
        (availableWidgets.length > 0 || layoutPresetPlugins.length > 0) && (
          <div className="grid gap-3 border-t border-border pt-3 md:grid-cols-2">
            {availableWidgets.length > 0 && (
              <div className="space-y-2">
                <div className="label-mono flex items-center gap-1.5">
                  <Puzzle className="h-3 w-3" />
                  {t("wsPluginWidgetsTitle")}
                </div>
                {availableWidgets.map((widget) => {
                  const alreadyInLayout = persisted.some((p) => p.id === widget.cardId && p.visible);
                  return (
                    <div
                      key={widget.cardId}
                      className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium">{widget.title}</div>
                        <div className="truncate text-[11px] text-muted-foreground">{widget.pluginName}</div>
                      </div>
                      {alreadyInLayout ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => void removePluginWidgetFromWorkspace(surface, widget.cardId)}
                        >
                          {t("wsRemoveWidgetBtn")}
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => void addPluginWidgetToWorkspace(surface, widget.pluginId, widget.widgetId)}
                        >
                          <Plus className="h-3.5 w-3.5" />
                          {t("wsAddWidgetBtn")}
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {layoutPresetPlugins.length > 0 && (
              <div className="space-y-2">
                <div className="label-mono">{t("wsPluginPresetsTitle")}</div>
                {layoutPresetPlugins.map((plugin) => (
                  <div
                    key={plugin.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">{plugin.bundle.layout?.name ?? plugin.bundle.manifest.name}</div>
                      <div className="truncate text-[11px] text-muted-foreground">{plugin.bundle.manifest.name}</div>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void applyPluginLayoutPreset(plugin.id)}
                    >
                      {t("wsApplyPresetBtn")}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )
      )}
    </Card>
  );
}
