import { useMemo } from "react";
import { Camera } from "lucide-react";
import { buildNetWorthSeries, formatPercent } from "@herta/core-engine";
import { useHerTa } from "@/lib/store";
import { formatBucketLabel, useAdaptiveTimeframe, useDataSpanMonths } from "@/lib/timeframe";
import { useT, useTf } from "@/lib/i18n";
import { FormattedCurrency } from "@/components/formatted-currency";
import { useNetWorth, usePortfolio } from "@/lib/queries";
import { Card, StatCard } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { NetWorthChart } from "@/components/charts";
import { cn } from "@/lib/utils";

export function NetWorthPage() {
  const locale = useHerTa((s) => s.locale);
  const t = useT();
  const tf = useTf();
  const activeMonth = useHerTa((s) => s.activeMonth);
  const { netWorthHistory, wallets, lots, transactions } = useHerTa();
  const netWorth = useNetWorth();
  const portfolio = usePortfolio();
  const spanMonths = useDataSpanMonths();
  const [timeframe, setTimeframe] = useAdaptiveTimeframe(["3M", "6M", "1Y", "ALL"], spanMonths);

  const prior = netWorthHistory.at(-1);
  const assetDelta = prior ? netWorth.data!.assets - prior.assets : null;
  const liabilityDelta = prior ? netWorth.data!.liabilities - prior.liabilities : null;
  const netMoM = prior && prior.net !== 0 ? (netWorth.data!.net - prior.net) / Math.abs(prior.net) : null;
  const snapshotDate = new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-US", { month: "short", day: "2-digit", year: "numeric" }).format(new Date(`${prior?.month ?? activeMonth}-01`));

  const series = useMemo(
    () =>
      buildNetWorthSeries({
        timeframe,
        today: new Date().toISOString().slice(0, 10),
        transactions,
        wallets,
        lots,
        current: { net: netWorth.data!.net, assets: netWorth.data!.assets, liabilities: netWorth.data!.liabilities },
      }),
    [timeframe, transactions, wallets, lots, netWorth.data],
  );
  const chart = series.points.map((p) => ({ date: p.date, label: formatBucketLabel(p.date, series.granularity, locale), net: p.net }));

  const liquid = wallets.filter((w) => ["wt-bank", "wt-cash", "wt-ewallet"].includes(w.typeId)).reduce((s, w) => s + w.openingBalance, 0);
  const emergency = wallets.find((w) => w.isEmergencyFund)?.openingBalance ?? 0;
  const gold = portfolio.data!.holdings.filter((h) => h.asset.assetClass === "GOLD").reduce((s, h) => s + h.marketValue, 0);
  const crypto = portfolio.data!.holdings.filter((h) => h.asset.assetClass === "CRYPTO").reduce((s, h) => s + h.marketValue, 0);
  const stocks = portfolio.data!.holdings.filter((h) => ["IDX_STOCK", "US_STOCK", "MUTUAL_FUND"].includes(h.asset.assetClass)).reduce((s, h) => s + h.marketValue, 0);
  const totalAssets = netWorth.data!.assets || 1;

  const assetRows = [
    { name: "Cash & Bank", value: liquid - emergency, pct: Math.round(((liquid - emergency) / totalAssets) * 100) },
    { name: "Emergency Fund", value: emergency, pct: Math.round((emergency / totalAssets) * 100) },
    { name: "Stocks & Reksa Dana", value: stocks, pct: Math.round((stocks / totalAssets) * 100) },
    { name: "Crypto", value: crypto, pct: Math.round((crypto / totalAssets) * 100) },
    { name: "Gold", value: gold, pct: Math.round((gold / totalAssets) * 100) },
  ];

  const liabRows = wallets
    .filter((w) => !w.archived && w.typeId === "wt-credit-card")
    .map((w) => ({ name: w.name, value: Math.abs(w.openingBalance), pct: Math.round((Math.abs(w.openingBalance) / (netWorth.data!.liabilities || 1)) * 100) }));

  const history = [...netWorthHistory]
    .reverse()
    .slice(0, 3)
    .map((h, i, arr) => ({ ...h, change: h.net - (arr[i + 1]?.net ?? h.net) }));

  return (
    <div className="flex w-full min-w-0 flex-col gap-5 p-6">
      <div className="@container">
        <div className="grid grid-cols-1 gap-4 @sm:grid-cols-2 @2xl:grid-cols-4">
          <StatCard label="Net Worth" value={<FormattedCurrency amount={netWorth.data!.net} notation="compact" />} hint={netMoM === null ? t("noPriorMonthData") : `${formatPercent(netMoM, locale, 1)} ${t("thisMonth")}`} />
          <StatCard label="Total Assets" value={<FormattedCurrency amount={netWorth.data!.assets} notation="compact" />} hint={assetDelta === null ? t("noPriorMonthData") : <><FormattedCurrency amount={assetDelta} notation="compact" showSign /> {t("thisMonth")}</>} />
          <StatCard label="Total Liabilities" value={<FormattedCurrency amount={-netWorth.data!.liabilities} notation="compact" />} hint={liabilityDelta === null ? t("noPriorMonthData") : <><FormattedCurrency amount={-liabilityDelta} notation="compact" /> {t("thisMonth")}</>} />
          <StatCard
            label="Snapshots"
            value={netWorthHistory.length === 0 ? "0" : tf("snapshotsCount", { n: netWorthHistory.length })}
            hint={netWorthHistory.length === 0 ? t("noSnapshots") : tf("lastSnapshot", { date: snapshotDate })}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex shrink-0 gap-1 rounded-md bg-muted p-1">
          {(["3M", "6M", "1Y", "ALL"] as const).map((option) => (
            <button key={option} onClick={() => setTimeframe(option)} className={cn("cursor-pointer whitespace-nowrap rounded-sm px-3 py-1.5 font-mono text-[11px]", timeframe === option ? "bg-primary text-primary-foreground" : "text-muted-foreground")}>
              {option}
            </button>
          ))}
        </div>
        <Button className="shrink-0 whitespace-nowrap" variant="outline">
          <Camera className="h-4 w-4" /> Take Snapshot
        </Button>
      </div>

      <Card className="px-5 pb-2 pt-4">
        <div className="flex items-center gap-5 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 bg-foreground" /> Total Assets
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 bg-chart-3" /> Total Liabilities
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-1 w-4 bg-foreground" /> Net Worth (thick)
          </span>
        </div>
        <NetWorthChart data={chart} />
      </Card>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card className="px-5 py-4">
          <div className="text-sm font-semibold">Assets Breakdown — <FormattedCurrency amount={netWorth.data!.assets} notation="compact" /></div>
          <div className="mt-4 space-y-3">
            {assetRows.map((r) => (
              <div key={r.name}>
                <div className="flex items-center justify-between text-sm">
                  <span>{r.name}</span>
                  <span className="text-xs text-muted-foreground">
                    <FormattedCurrency amount={r.value} notation="compact" /> · {r.pct}%
                  </span>
                </div>
                <Progress value={r.pct} className="mt-1.5 h-1.5" />
              </div>
            ))}
          </div>
        </Card>

        <Card className="px-5 py-4">
          <div className="text-sm font-semibold">Liabilities Breakdown — <FormattedCurrency amount={netWorth.data!.liabilities} notation="compact" /></div>
          <div className="mt-4 space-y-3">
            {liabRows.map((r) => (
              <div key={r.name}>
                <div className="flex items-center justify-between text-sm">
                  <span>{r.name}</span>
                  <span className="text-xs text-muted-foreground">
                    <FormattedCurrency amount={r.value} notation="compact" /> · {r.pct}%
                  </span>
                </div>
                <Progress value={r.pct} tone="muted" className="mt-1.5 h-1.5" />
              </div>
            ))}
          </div>

          <div className="mt-5 border-t border-border pt-4">
            <div className="label-mono">Monthly History</div>
            <table className="mt-2 w-full text-sm">
              <thead>
                <tr className="text-left">
                  <th className="label-mono py-1.5 font-medium">Month</th>
                  <th className="label-mono py-1.5 text-right font-medium">Net Worth</th>
                  <th className="label-mono py-1.5 text-right font-medium">MoM Change</th>
                </tr>
              </thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.month}>
                    <td className="num py-2 text-xs">{new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-US", { month: "short", year: "numeric" }).format(new Date(`${h.month}-01`))}</td>
                    <td className="py-2 text-right"><FormattedCurrency amount={h.net} notation="compact" /></td>
                    <td className={cn("py-2 text-right font-medium", h.change < 0 && "text-muted-foreground")}>
                      <FormattedCurrency amount={h.change} notation="compact" showSign />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    </div>
  );
}
