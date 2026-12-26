import { useEffect, useState } from "react";
import { AlertTriangle, Puzzle } from "lucide-react";
import type { DeclarativeWidgetSpec } from "@herta/plugin-sdk";
import { useHerTa } from "@/lib/store";
import { useT, useTf } from "@/lib/i18n";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";

/**
 * Pure monochrome renderer for validated `DeclarativeWidgetSpec` JSON.
 * Never uses dangerouslySetInnerHTML, raw HTML, or dynamic inline styles.
 */
export function DeclarativeWidgetSpecView({
  spec,
  pluginName,
}: {
  spec: DeclarativeWidgetSpec;
  pluginName: string;
}) {
  return (
    <Card data-plugin-widget-card={spec.title}>
      <CardHeader className="flex-row items-start justify-between gap-2">
        <div className="min-w-0">
          <CardTitle>{spec.title}</CardTitle>
          {spec.subtitle ? <CardDescription className="mt-1">{spec.subtitle}</CardDescription> : null}
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-muted/60 px-2 py-0.5 font-mono text-[9px] uppercase text-muted-foreground">
          <Puzzle className="h-2.5 w-2.5" />
          {pluginName}
        </span>
      </CardHeader>

      <CardContent className="space-y-3">
        {spec.kind === "kpi" && (
          <div>
            <div className="num text-2xl font-semibold tracking-tight">{spec.value ?? "—"}</div>
            {spec.delta ? (
              <span className="mt-1.5 inline-block rounded-full border border-border bg-muted px-2 py-0.5 font-mono text-[10px] text-foreground">
                {spec.delta}
              </span>
            ) : null}
          </div>
        )}

        {spec.kind === "list" && (
          <div className="space-y-2.5">
            {(spec.items ?? []).map((item, idx) => (
              <div key={`${item.label}-${idx}`} className="flex items-baseline justify-between gap-3 text-sm">
                <div className="min-w-0">
                  <div className="truncate font-medium">{item.label}</div>
                  {item.hint ? <div className="text-[11px] text-muted-foreground">{item.hint}</div> : null}
                </div>
                <span className="num shrink-0 text-xs font-medium">{item.value}</span>
              </div>
            ))}
          </div>
        )}

        {spec.kind === "progress" && (
          <div className="space-y-3">
            {spec.value ? (
              <div className="flex items-baseline justify-between gap-2">
                <span className="num text-xl font-semibold tracking-tight">{spec.value}</span>
                {spec.delta ? (
                  <span className="rounded-full border border-border bg-muted px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {spec.delta}
                  </span>
                ) : null}
              </div>
            ) : null}
            {(spec.items ?? []).map((item, idx) => {
              const pct = Math.max(0, Math.min(100, Math.round(item.progressPct ?? 0)));
              return (
                <div key={`${item.label}-${idx}`}>
                  <div className="flex items-baseline justify-between gap-2 text-xs">
                    <span className="truncate font-medium">{item.label}</span>
                    <span className="num shrink-0 text-muted-foreground">{item.value}</span>
                  </div>
                  <Progress value={pct} tone="solid" className="mt-1.5" />
                </div>
              );
            })}
          </div>
        )}

        {spec.kind === "sparkline" && (
          <SparklineBody spec={spec} />
        )}

        {spec.footerNote ? (
          <div className="border-t border-border/60 pt-2 text-[11px] text-muted-foreground">{spec.footerNote}</div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function SparklineBody({ spec }: { spec: DeclarativeWidgetSpec }) {
  const series = spec.series ?? [];
  if (series.length === 0) {
    return <div className="num text-lg font-medium">{spec.value ?? "—"}</div>;
  }
  const values = series.map((pt) => pt.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const width = 240;
  const height = 56;
  const pad = 4;
  const points = series
    .map((pt, idx) => {
      const x = series.length === 1 ? width / 2 : pad + (idx / (series.length - 1)) * (width - pad * 2);
      const y = height - pad - ((pt.value - min) / span) * (height - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const latest = series[series.length - 1];

  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="num text-lg font-semibold">{spec.value ?? String(latest.value)}</span>
        <span className="font-mono text-[10px] text-muted-foreground">{latest.label}</span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-14 w-full text-foreground"
        role="img"
        aria-label={spec.title}
      >
        <polyline
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
          points={points}
        />
      </svg>
    </div>
  );
}

export function DeclarativeWidgetCard({
  pluginId,
  widgetId,
}: {
  pluginId: string;
  widgetId: string;
}) {
  const t = useT();
  const tf = useTf();
  const pluginsSafeMode = useHerTa((s) => s.pluginsSafeMode);
  const installedPlugins = useHerTa((s) => s.installedPlugins);
  const transactionsLen = useHerTa((s) => s.transactions.length);
  const walletsLen = useHerTa((s) => s.wallets.length);
  const activeMonth = useHerTa((s) => s.activeMonth);
  const runPluginWidget = useHerTa((s) => s.runPluginWidget);

  const record = installedPlugins.find((p) => p.id === pluginId && p.enabled);
  const widgetMeta = record?.bundle.layout?.widgets?.find((w) => w.id === widgetId);

  const [spec, setSpec] = useState<DeclarativeWidgetSpec | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (pluginsSafeMode || !record || !widgetMeta) {
      setSpec(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setError(null);
    void runPluginWidget(pluginId, widgetId).then(
      (result) => {
        if (!cancelled) setSpec(result);
      },
      (err) => {
        if (!cancelled) {
          setSpec(null);
          setError(err instanceof Error ? err.message : "Widget execution failed");
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [pluginsSafeMode, record, widgetMeta, pluginId, widgetId, transactionsLen, walletsLen, activeMonth, runPluginWidget]);

  if (pluginsSafeMode || !record || !widgetMeta) return null;

  if (error) {
    return (
      <Card data-plugin-widget-error={`${pluginId}:${widgetId}`}>
        <CardHeader className="flex-row items-center justify-between gap-2">
          <CardTitle>{widgetMeta.title}</CardTitle>
          <span className="font-mono text-[9px] uppercase text-muted-foreground">{record.bundle.manifest.name}</span>
        </CardHeader>
        <CardContent className="flex items-center gap-2 text-xs text-muted-foreground">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{tf("wsWidgetError", { message: error })}</span>
        </CardContent>
      </Card>
    );
  }

  if (!spec) {
    return (
      <Card>
        <CardHeader className="flex-row items-center justify-between gap-2">
          <CardTitle>{widgetMeta.title}</CardTitle>
          <span className="font-mono text-[9px] uppercase text-muted-foreground">{record.bundle.manifest.name}</span>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">{t("wsWidgetLoading")}</CardContent>
      </Card>
    );
  }

  return <DeclarativeWidgetSpecView spec={spec} pluginName={record.bundle.manifest.name} />;
}
