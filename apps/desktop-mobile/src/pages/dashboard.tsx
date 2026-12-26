import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, RefreshCw, SlidersHorizontal } from "lucide-react";
import { addMonths, buildNetWorthSeries, formatPercent } from "@herta/core-engine";
import { useCurrencyFormat } from "@/lib/currency-format";
import { useHerTa } from "@/lib/store";
import { formatBucketLabel, formatSeriesDate, useAdaptiveTimeframe, useDataSpanMonths } from "@/lib/timeframe";
import { useT, useTf } from "@/lib/i18n";
import { EmptyState } from "@/components/empty-state";
import { FormattedCurrency } from "@/components/formatted-currency";
import { useBudgetMonth, useHealth, useNetWorth, usePortfolio } from "@/lib/queries";
import { StatCard, Card, CardHeader, CardTitle, CardContent, CardDescription } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { NetWorthChart, AllocationDonut } from "@/components/charts";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  DEFAULT_DESKTOP_LAYOUT,
  listAvailablePluginWidgets,
  parsePluginWidgetCardId,
  resolveWorkspaceLayout,
} from "@/lib/workspace-layout";
import { DeclarativeWidgetCard } from "@/components/dashboard/declarative-widget-card";
import { WorkspaceCustomizer } from "@/components/dashboard/workspace-customizer";

const ranges = [
  { key: "1M", label: "1M", months: 1 },
  { key: "3M", label: "3M", months: 3 },
  { key: "6M", label: "6M", months: 6 },
  { key: "1Y", label: "1Y", months: 12 },
  { key: "ALL", label: "ALL", months: 240 },
] as const;

export function DashboardPage() {
  const { formatCurrency } = useCurrencyFormat();
  const t = useT();
  const tf = useTf();
  const locale = useHerTa((s) => s.locale);
  const {
    transactions,
    categories,
    activeMonth,
    recurring,
    netWorthHistory,
    wallets,
    lots,
    marketSync,
    features,
    desktopLayout,
    installedPlugins,
    pluginsSafeMode,
  } = useHerTa();
  const syncMarketPrices = useHerTa((s) => s.syncMarketPrices);
  const netWorth = useNetWorth();
  const portfolio = usePortfolio();
  const health = useHealth();
  const budget = useBudgetMonth(activeMonth);
  const priorBudget = useBudgetMonth(addMonths(activeMonth, -1));
  const spanMonths = useDataSpanMonths();
  const [timeframe, setTimeframe] = useAdaptiveTimeframe(ranges.map((r) => r.key), spanMonths);
  const [customizing, setCustomizing] = useState(false);

  const series = useMemo(
    () =>
      buildNetWorthSeries({
        timeframe,
        today: new Date().toISOString().slice(0, 10),
        transactions,
        wallets,
        lots,
        current: { net: netWorth.data?.net ?? 0, assets: netWorth.data?.assets ?? 0, liabilities: netWorth.data?.liabilities ?? 0 },
      }),
    [timeframe, transactions, wallets, lots, netWorth.data],
  );
  const chart = useMemo(
    () => series.points.map((p) => ({ date: p.date, label: formatBucketLabel(p.date, series.granularity, locale), net: p.net, cash: p.cash })),
    [series, locale],
  );

  const months = ranges.find((r) => r.key === timeframe)?.months ?? 12;
  const period = timeframe === "ALL" ? t("chartAllTime") : timeframe === "1Y" ? t("last1Year") : months === 1 ? t("last1Month") : tf("lastNMonths", { n: months });
  const dates = tf("chartDateRange", { start: formatSeriesDate(series.windowStart, locale), end: formatSeriesDate(series.windowEnd, locale, true) });
  const subtitle = series.clamped ? dates : tf("chartRangeWithDates", { period, dates });

  const cashflow = useMemo(() => {
    const prefix = `${activeMonth}-`;
    const inMonth = transactions.filter((tx) => tx.date.startsWith(prefix));
    const income = inMonth.filter((tx) => tx.type === "INCOME").reduce((s, tx) => s + tx.amount, 0);
    const expense = inMonth.filter((tx) => tx.type === "EXPENSE").reduce((s, tx) => s + tx.amount, 0);
    return { net: income - expense, income, expense };
  }, [transactions, activeMonth]);

  const recent = useMemo(() => transactions.slice(0, 6), [transactions]);

  const envelopeHighlights = useMemo(() => {
    const classes = new Set(["ESSENTIAL_EXPENSE", "DISCRETIONARY_EXPENSE", "SAVING_INVESTMENT"]);
    return (budget.data?.envelopes ?? [])
      .filter((e) => {
        const c = categories.find((x) => x.id === e.categoryId);
        return Boolean(c && !c.isSystemManaged && classes.has(c.cashflowClass));
      })
      .slice(0, 5);
  }, [budget.data, categories]);

  const netWorthMoM = useMemo(() => {
    const prior = netWorthHistory.at(-1);
    if (!prior || prior.net === 0) return null;
    return ((netWorth.data?.net ?? 0) - prior.net) / Math.abs(prior.net);
  }, [netWorthHistory, netWorth.data]);

  const readyToAssignDelta = useMemo(() => {
    if (priorBudget.data === undefined) return null;
    return (budget.data?.readyToAssign ?? 0) - (priorBudget.data?.readyToAssign ?? 0);
  }, [budget.data, priorBudget.data]);

  const allocation = useMemo(() => {
    const p = portfolio.data;
    const total = p?.marketValue || 1;
    const nameOf = (c: string) => ({ IDX_STOCK: "Stocks (IDX & US)", US_STOCK: "Stocks (IDX & US)", CRYPTO: "Crypto", GOLD: "Gold", MUTUAL_FUND: "Mutual Funds" })[c] ?? c;
    const agg = new Map<string, number>();
    for (const h of p?.holdings ?? []) agg.set(nameOf(h.asset.assetClass), (agg.get(nameOf(h.asset.assetClass)) ?? 0) + h.marketValue);
    return [...agg.entries()].map(([name, value]) => ({ name, value, pct: Math.round((value / total) * 100) })).sort((a, b) => b.value - a.value);
  }, [portfolio.data]);

  const upcoming = useMemo(
    () =>
      recurring
        .filter((r) => r.type === "EXPENSE")
        .slice(0, 3)
        .map((r) => ({ name: r.name, date: r.nextDue, amount: r.amount })),
    [recurring],
  );

  const availableWidgets = useMemo(
    () => listAvailablePluginWidgets(installedPlugins, pluginsSafeMode),
    [installedPlugins, pluginsSafeMode],
  );

  const { rendered } = useMemo(
    () => resolveWorkspaceLayout(desktopLayout, DEFAULT_DESKTOP_LAYOUT, availableWidgets, features),
    [desktopLayout, availableWidgets, features],
  );

  const mainCards = rendered.filter((card) => (card.column ?? "main") === "main");
  const asideCards = rendered.filter((card) => card.column === "aside");

  const renderCard = (cardId: string): ReactNode => {
    switch (cardId) {
      case "kpi_summary":
        return (
          <div className="@container">
            <div className={cn("grid grid-cols-1 gap-4 @sm:grid-cols-2", features.healthCheckup ? "@2xl:grid-cols-4" : "@2xl:grid-cols-3")}>
              <StatCard
                label="Net Worth"
                value={<FormattedCurrency amount={netWorth.data?.net ?? 0} notation="compact" />}
                hint={netWorthMoM === null ? t("noPriorMonthData") : `${formatPercent(netWorthMoM, locale, 1)} ${t("thisMonth")}`}
              />
              <StatCard
                label="Ready to Assign"
                value={<FormattedCurrency amount={budget.data?.readyToAssign ?? 0} notation="compact" />}
                hint={readyToAssignDelta === null ? t("noPriorMonthData") : <><FormattedCurrency amount={readyToAssignDelta} notation="compact" showSign /> {t("thisMonth")}</>}
              />
              <StatCard
                label="Monthly Cash Flow"
                value={<FormattedCurrency amount={cashflow.net} notation="compact" showSign />}
                hint={<>Income <FormattedCurrency amount={cashflow.income} notation="compact" /> · Expenses <FormattedCurrency amount={cashflow.expense} notation="compact" /></>}
              />
              {features.healthCheckup && (
                <StatCard label="Health Score" value={`${health.data?.score ?? 0} / 100`} hint={transactions.length === 0 ? t("noHistory") : t("basedOnRatios")} />
              )}
            </div>
          </div>
        );

      case "net_worth_chart":
        return (
          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <div>
                <CardTitle>Net Worth & Cash Flow</CardTitle>
                <CardDescription>{subtitle}</CardDescription>
              </div>
              <div className="flex items-center gap-1 rounded-md bg-muted p-1">
                {ranges.map((r) => (
                  <button
                    key={r.key}
                    onClick={() => setTimeframe(r.key)}
                    className={cn(
                      "cursor-pointer rounded-sm px-2.5 py-1 font-mono text-[11px] font-medium",
                      timeframe === r.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </CardHeader>
            <CardContent>
              <NetWorthChart data={chart} />
              <div className="mt-2 flex items-center gap-5 text-xs text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <span className="h-0.5 w-4 bg-foreground" /> Net Worth
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-0.5 w-4 bg-chart-3" /> Cash Flow
                </span>
              </div>
            </CardContent>
          </Card>
        );

      case "recent_transactions":
        return (
          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>Recent Transactions</CardTitle>
              <Link to="/transactions" className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                View all <ArrowRight className="h-3 w-3" />
              </Link>
            </CardHeader>
            <CardContent className="px-0 pb-0 pt-0">
              <div className="w-full overflow-x-auto">
                <table className="w-full min-w-[480px] text-sm">
                  <thead>
                    <tr className="border-b border-border bg-muted/60 text-left">
                      <th className="label-mono px-5 py-2.5 font-medium">Merchant</th>
                      <th className="label-mono py-2.5 font-medium">Envelope</th>
                      <th className="label-mono py-2.5 font-medium">Date</th>
                      <th className="label-mono px-5 py-2.5 text-right font-medium">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recent.length === 0 ? (
                      <tr>
                        <td colSpan={4}>
                          <EmptyState title={t("emptyTransactions")} />
                        </td>
                      </tr>
                    ) : null}
                    {recent.map((tx) => (
                      <tr key={tx.id} className="border-b border-border/60 last:border-0">
                        <td className="px-5 py-3 font-medium">{tx.payee}</td>
                        <td className="py-3 text-muted-foreground">{categories.find((c) => c.id === tx.categoryId)?.label ?? (tx.type === "TRANSFER" ? "Transfer" : "—")}</td>
                        <td className="py-3 text-muted-foreground">
                          {new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-US", { day: "numeric", month: "short" }).format(new Date(tx.date))}
                        </td>
                        <td className={cn("num whitespace-nowrap px-5 py-3 text-right font-medium", tx.type === "INCOME" && "font-semibold")}>
                          {tx.type === "INCOME" ? "+" : "−"}
                          {formatCurrency(tx.amount, { locale })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        );

      case "envelope_highlights":
        return (
          <Card>
            <CardHeader>
              <CardTitle>Envelope Highlights</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3.5">
              {envelopeHighlights.length === 0 ? <EmptyState title={t("emptyEnvelopes")} /> : null}
              {envelopeHighlights.map((e) => {
                const c = categories.find((x) => x.id === e.categoryId);
                const target = c?.monthlyTarget || 1;
                const pct = Math.min(100, Math.round((-e.activity / target) * 100));
                const over = e.available < 0;
                return (
                  <div key={e.categoryId}>
                    <div className="flex items-baseline justify-between text-sm">
                      <span className="font-medium">{c?.label ?? c?.name}</span>
                      <span className={cn("num text-xs", over && "font-bold text-foreground")}>
                        <FormattedCurrency amount={e.available} notation="compact" /> left
                      </span>
                    </div>
                    <Progress value={pct} tone={over ? "solid" : pct > 80 ? "muted" : "solid"} className="mt-1.5" />
                  </div>
                );
              })}
            </CardContent>
          </Card>
        );

      case "asset_allocation":
        return (
          <Card>
            <CardHeader>
              <CardTitle>Asset Allocation</CardTitle>
            </CardHeader>
            <CardContent>
              <AllocationDonut
                data={allocation}
                centerLabel="Total"
                centerValue={<FormattedCurrency amount={portfolio.data?.marketValue ?? 0} notation="compact" />}
              />
            </CardContent>
          </Card>
        );

      case "upcoming_bills":
        return (
          <Card>
            <CardHeader>
              <CardTitle>Upcoming Bills</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {upcoming.map((b) => (
                <div key={b.name} className="flex items-center justify-between">
                  <div>
                    <div className="text-sm font-medium">{b.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-US", { day: "numeric", month: "short" }).format(new Date(b.date))}
                    </div>
                  </div>
                  <FormattedCurrency amount={b.amount} notation="compact" className="text-sm font-medium" />
                </div>
              ))}
            </CardContent>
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
    <div className="flex w-full min-w-0 flex-col gap-5 p-6">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {features.investments && (
          <>
            <span className="font-mono text-[10px] text-muted-foreground">
              {marketSync.syncing
                ? t("syncingPrices")
                : marketSync.error
                  ? tf("providerError", { message: marketSync.error })
                  : marketSync.lastSyncedAt
                    ? tf("lastSynced", { time: new Date(marketSync.lastSyncedAt).toLocaleTimeString() })
                    : t("offlineCached")}
            </span>
            <Button variant="outline" size="sm" disabled={marketSync.syncing} onClick={() => void syncMarketPrices({ force: true })}>
              <RefreshCw className={`h-3.5 w-3.5 ${marketSync.syncing ? "animate-spin" : ""}`} />
            </Button>
          </>
        )}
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

      {customizing && <WorkspaceCustomizer surface="desktop" onDone={() => setCustomizing(false)} />}

      <div
        className={cn(
          "grid w-full min-w-0 grid-cols-1 gap-5",
          asideCards.length > 0 && "xl:grid-cols-[minmax(0,1fr)_360px] 2xl:grid-cols-[minmax(0,1fr)_380px]",
        )}
      >
        <div className="grid min-w-0 grid-cols-1 content-start gap-5 lg:grid-cols-2">
          {mainCards.map((card) => (
            <div
              key={card.id}
              data-dashboard-card={card.id}
              className={cn("min-w-0", card.span === "half" ? "lg:col-span-1" : "lg:col-span-2")}
            >
              {renderCard(card.id)}
            </div>
          ))}
        </div>

        {asideCards.length > 0 && (
          <div className="flex min-w-0 flex-col gap-5">
            {asideCards.map((card) => (
              <div key={card.id} data-dashboard-card={card.id} className="min-w-0">
                {renderCard(card.id)}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
