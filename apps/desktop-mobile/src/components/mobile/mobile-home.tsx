import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { SlidersHorizontal } from "lucide-react";
import { useHerTa } from "@/lib/store";
import { useT } from "@/lib/i18n";
import { FormattedCurrency } from "@/components/formatted-currency";
import { useBudgetMonth, useHealth, useNetWorth } from "@/lib/queries";
import { Progress } from "@/components/ui/progress";
import { Button } from "@/components/ui/button";
import {
  DEFAULT_MOBILE_LAYOUT,
  listAvailablePluginWidgets,
  parsePluginWidgetCardId,
  resolveWorkspaceLayout,
} from "@/lib/workspace-layout";
import { DeclarativeWidgetCard } from "@/components/dashboard/declarative-widget-card";
import { WorkspaceCustomizer } from "@/components/dashboard/workspace-customizer";

function iconFor(): string {
  return "•";
}

export function MobileHome() {
  const t = useT();
  const {
    transactions,
    categories,
    activeMonth,
    features,
    mobileLayout,
    installedPlugins,
    pluginsSafeMode,
  } = useHerTa();
  const netWorth = useNetWorth();
  const budget = useBudgetMonth(activeMonth);
  const health = useHealth();
  const [customizing, setCustomizing] = useState(false);

  const highlights = (budget.data?.envelopes ?? []).slice(0, 3);

  const availableWidgets = useMemo(
    () => listAvailablePluginWidgets(installedPlugins, pluginsSafeMode),
    [installedPlugins, pluginsSafeMode],
  );

  const { rendered } = useMemo(
    () => resolveWorkspaceLayout(mobileLayout, DEFAULT_MOBILE_LAYOUT, availableWidgets, features),
    [mobileLayout, availableWidgets, features],
  );

  const renderCard = (cardId: string): ReactNode => {
    switch (cardId) {
      case "kpi_summary":
        return (
          <div className="grid grid-cols-2 gap-3">
            <Card>
              <div className="label-mono">Net Worth</div>
              <FormattedCurrency amount={netWorth.data?.net ?? 0} notation="compact" className="mt-1.5 text-[15px] font-semibold" />
            </Card>
            <Card>
              <div className="label-mono">Ready to Assign</div>
              <FormattedCurrency amount={budget.data?.readyToAssign ?? 0} notation="compact" className="mt-1.5 text-[15px] font-semibold" />
              <div className="mt-1 text-[10px] text-muted-foreground">{budget.data?.envelopes.length ?? 0} active envelopes</div>
            </Card>
          </div>
        );

      case "envelope_highlights":
        return (
          <Card className="px-4 py-4">
            <div className="text-sm font-semibold">Budget Pulse — {new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" }).format(new Date(`${activeMonth}-01`))}</div>
            <div className="mt-3 space-y-3">
              {highlights.map((e) => {
                const c = categories.find((x) => x.id === e.categoryId);
                const target = c?.monthlyTarget || 1;
                const pct = Math.min(100, Math.round((-e.activity / target) * 100));
                return (
                  <div key={e.categoryId}>
                    <div className="flex items-baseline justify-between text-xs">
                      <span className="font-medium">{c?.name}</span>
                      <span className="text-muted-foreground">
                        <FormattedCurrency amount={Math.max(0, e.available)} notation="compact" /> of <FormattedCurrency amount={target} notation="compact" /> left
                      </span>
                    </div>
                    <Progress value={pct} tone={e.available < 0 ? "solid" : pct > 80 ? "muted" : "solid"} className="mt-1.5 h-1.5" />
                  </div>
                );
              })}
            </div>
          </Card>
        );

      case "recent_transactions":
        return (
          <Card className="px-4 py-4">
            <div className="flex items-center justify-between">
              <div className="text-sm font-semibold">Recent Activity</div>
              <Link to="/transactions" className="text-xs text-muted-foreground">
                View all →
              </Link>
            </div>
            <div className="mt-3 space-y-1">
              {transactions.slice(0, 4).map((tx) => (
                <div key={tx.id} className="flex items-center gap-3 py-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-sm">{iconFor()}</span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{tx.payee}</div>
                    <div className="text-[11px] text-muted-foreground">{categories.find((c) => c.id === tx.categoryId)?.label ?? "Transfer"}</div>
                  </div>
                  <FormattedCurrency amount={tx.type === "INCOME" ? tx.amount : -tx.amount} notation="compact" showSign className={`text-sm ${tx.type === "INCOME" ? "font-bold" : ""}`} />
                </div>
              ))}
            </div>
          </Card>
        );

      case "health_score":
        return (
          <Card className="px-4 py-4">
            <div className="text-sm font-semibold">Health Score</div>
            <div className="num mt-1.5 text-[15px] font-semibold">{health.data?.score ?? 0} / 100</div>
          </Card>
        );

      default: {
        const parsed = parsePluginWidgetCardId(cardId);
        if (!parsed) return null;
        return <DeclarativeWidgetCard pluginId={parsed.pluginId} widgetId={parsed.widgetId} />;
      }
    }
  };

  return (
    <div className="space-y-3.5 pt-1">
      <div className="flex justify-end">
        <Button
          type="button"
          variant={customizing ? "default" : "outline"}
          size="sm"
          onClick={() => setCustomizing((prev) => !prev)}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          {customizing ? t("wsDoneBtn") : t("wsCustomizeBtn")}
        </Button>
      </div>

      {customizing && <WorkspaceCustomizer surface="mobile" onDone={() => setCustomizing(false)} />}

      {rendered.map((card) => (
        <div key={card.id} data-dashboard-card={card.id}>
          {renderCard(card.id)}
        </div>
      ))}
    </div>
  );
}

function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={`rounded-lg border border-border bg-card px-3.5 py-3.5 ${className ?? ""}`}>{children}</div>;
}
