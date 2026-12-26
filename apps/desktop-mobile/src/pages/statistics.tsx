import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { addMonths } from "@herta/core-engine";
import { useHerTa } from "@/lib/store";
import { useAdaptiveTimeframe, useDataSpanMonths } from "@/lib/timeframe";
import { useT } from "@/lib/i18n";
import { EmptyState } from "@/components/empty-state";
import { FormattedCurrency } from "@/components/formatted-currency";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { IncomeExpenseChart, SavingsTrendChart } from "@/components/charts";
import { cn } from "@/lib/utils";

export function StatisticsPage() {
  const { transactions, categories, wallets } = useHerTa();
  const activeMonth = useHerTa((s) => s.activeMonth);
  const t = useT();
  const spanMonths = useDataSpanMonths();
  const [timeframe, setTimeframe] = useAdaptiveTimeframe(["1M", "3M", "6M", "1Y"], spanMonths);
  const [account, setAccount] = useState("all");
  const period = timeframe === "6M" ? "6m" : timeframe === "1Y" ? "ytd" : "month";
  const periodMonths = timeframe === "6M" ? 6 : timeframe === "1Y" ? 12 : timeframe === "3M" ? 3 : 1;

  const scoped = useMemo(() => (account === "all" ? transactions : transactions.filter((t) => t.walletId === account)), [transactions, account]);

  const bars = useMemo(() => {
    const months = Array.from({ length: periodMonths }, (_, i) => addMonths(activeMonth, i - periodMonths + 1));
    return months.map((m) => {
      const inMonth = scoped.filter((t) => t.date.startsWith(m));
      const income = inMonth.filter((t) => t.type === "INCOME").reduce((s, t) => s + t.amount, 0);
      const expense = inMonth.filter((t) => t.type === "EXPENSE").reduce((s, t) => s + t.amount, 0);
      return {
        label: new Intl.DateTimeFormat("en-US", { month: "short" }).format(new Date(`${m}-01`)),
        income,
        expense,
      };
    });
  }, [scoped, activeMonth, periodMonths]);

  const byCategory = useMemo(() => {
    const map = new Map<string, number>();
    scoped.filter((t) => t.type === "EXPENSE" && t.date.startsWith(activeMonth)).forEach((t) => {
      const lines = t.splits?.length ? t.splits : t.categoryId ? [{ categoryId: t.categoryId, amount: t.amount }] : [];
      lines.forEach((l) => map.set(l.categoryId, (map.get(l.categoryId) ?? 0) + l.amount));
    });
    const max = Math.max(1, ...map.values());
    return [...map.entries()]
      .map(([id, value]) => ({ name: categories.find((c) => c.id === id)?.label ?? "Other", value, pct: Math.round((value / max) * 100) }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 6);
  }, [scoped, categories, activeMonth]);

  const merchants = useMemo(() => {
    const map = new Map<string, { freq: number; total: number }>();
    scoped.filter((t) => t.type === "EXPENSE").forEach((t) => {
      const e = map.get(t.payee) ?? { freq: 0, total: 0 };
      map.set(t.payee, { freq: e.freq + 1, total: e.total + t.amount });
    });
    return [...map.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.total - a.total).slice(0, 5);
  }, [scoped]);

  const savingsTrend = useMemo(
    () =>
      bars.map((b) => ({ month: b.label, rate: b.income > 0 ? Math.max(0, 1 - b.expense / b.income) : 0 })),
    [bars],
  );

  return (
    <div className="flex w-full min-w-0 flex-col gap-4 p-6">
      {transactions.length === 0 ? (
        <Card>
          <EmptyState title={t("emptyTransactions")} />
        </Card>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex shrink-0 gap-1 rounded-md bg-muted p-1">
            {([
              ["month", "This Month"],
              ["6m", "Last 6 Months"],
              ["ytd", "Year to Date"],
            ] as const).map(([v, l]) => (
              <button key={v} onClick={() => setTimeframe(v === "month" ? "1M" : v === "6m" ? "6M" : "1Y")} className={cn("cursor-pointer whitespace-nowrap rounded-sm px-3 py-1.5 text-sm", period === v ? "bg-primary font-medium text-primary-foreground" : "text-muted-foreground")}>
                {l}
              </button>
            ))}
          </div>
          <Select value={account} onValueChange={setAccount}>
            <SelectTrigger className="h-9 w-40 shrink-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Accounts</SelectItem>
              {wallets.map((w) => (
                <SelectItem key={w.id} value={w.id}>
                  {w.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button variant="outline" className="shrink-0 whitespace-nowrap">
          <Download className="h-4 w-4" /> Export Report
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <Card className="px-5 py-4">
          <div className="text-sm font-semibold">Income vs. Expense — 6 Months</div>
          <IncomeExpenseChart data={bars} />
          <div className="mt-2 flex items-center gap-4 font-mono text-[9px] text-muted-foreground">
            <span className="flex items-center gap-1">
              <span className="h-2 w-2 bg-foreground" /> solid = Income
            </span>
            <span className="flex items-center gap-1">
              <span className="h-2 w-2 bg-chart-4" /> light = Expense
            </span>
            <span>avg line <FormattedCurrency amount={bars.reduce((s, b) => s + b.expense, 0) / bars.length} notation="compact" /></span>
          </div>
        </Card>

        <Card className="px-5 py-4">
          <div className="text-sm font-semibold">Spending by Envelope Category</div>
          <div className="mt-4 space-y-2.5">
            {byCategory.map((c) => (
              <div key={c.name} className="flex items-center gap-3">
                <span className="w-32 shrink-0 truncate text-xs">{c.name}</span>
                <div className="flex-1">
                  <Progress value={c.pct} tone="muted" className="h-2" />
                </div>
                <FormattedCurrency amount={c.value} notation="compact" className="w-24 text-right text-xs text-muted-foreground" />
              </div>
            ))}
          </div>
        </Card>

        <Card className="px-5 py-4">
          <div className="flex items-center justify-between">
            <div className="text-sm font-semibold">Savings Rate Trend</div>
            <span className="flex items-center gap-1.5 font-mono text-[10px] text-muted-foreground">
              <span className="h-0.5 w-3 bg-foreground" /> Target 20%
            </span>
          </div>
          <SavingsTrendChart data={savingsTrend} target={0.2} />
        </Card>

        <Card className="px-5 py-4">
          <div className="text-sm font-semibold">Top Merchants</div>
          <table className="mt-3 w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/50 text-left">
                <th className="label-mono px-2 py-1.5 font-medium">Merchant</th>
                <th className="label-mono py-1.5 text-right font-medium">Freq</th>
                <th className="label-mono px-2 py-1.5 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody>
              {merchants.map((m) => (
                <tr key={m.name} className="border-b border-border/60 last:border-0">
                  <td className="px-2 py-2.5">{m.name}</td>
                  <td className="num py-2.5 text-right text-muted-foreground">{m.freq}×</td>
                  <td className="px-2 py-2.5 text-right"><FormattedCurrency amount={m.total} notation="compact" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
    </div>
  );
}
