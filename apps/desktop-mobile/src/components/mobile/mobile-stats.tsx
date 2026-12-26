import { useMemo } from "react";
import { addMonths, formatPercent } from "@herta/core-engine";
import { useHerTa } from "@/lib/store";
import { useAdaptiveTimeframe, useDataSpanMonths } from "@/lib/timeframe";
import { useT } from "@/lib/i18n";
import { useBudgetMonth, useNetWorth } from "@/lib/queries";
import { FormattedCurrency } from "@/components/formatted-currency";
import { IncomeExpenseChart } from "@/components/charts";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";

export function MobileStats() {
  const { transactions, categories, activeMonth, netWorthHistory, locale } = useHerTa();
  const t = useT();
  const netWorth = useNetWorth();
  const budget = useBudgetMonth(activeMonth);
  const priorBudget = useBudgetMonth(addMonths(activeMonth, -1));
  const spanMonths = useDataSpanMonths();
  const [timeframe, setTimeframe] = useAdaptiveTimeframe(["1M", "6M", "1Y"], spanMonths);
  const range = timeframe === "1M" ? 1 : timeframe === "6M" ? 6 : 12;

  const priorNet = netWorthHistory.at(-1);
  const netMoM = priorNet && priorNet.net !== 0 ? (netWorth.data?.net ?? 0) / Math.abs(priorNet.net) - 1 : null;
  const rtaDelta = priorBudget.data ? (budget.data?.readyToAssign ?? 0) - priorBudget.data.readyToAssign : null;

  const bars = useMemo(() => {
    const months = Array.from({ length: 6 }, (_, i) => addMonths(activeMonth, i - 5));
    return months.slice(-range).map((m) => {
      const inMonth = transactions.filter((t) => t.date.startsWith(m));
      const income = inMonth.filter((t) => t.type === "INCOME").reduce((s, t) => s + t.amount, 0);
      const expense = inMonth.filter((t) => t.type === "EXPENSE").reduce((s, t) => s + t.amount, 0);
      return {
        label: new Intl.DateTimeFormat("en-US", { month: "short" }).format(new Date(`${m}-01`)),
        income,
        expense,
      };
    });
  }, [transactions, activeMonth, range]);

  const envelopes = (budget.data?.envelopes ?? []).slice(0, 3);

  return (
    <div className="space-y-3 pt-1">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">Stats</h1>
        <div className="flex gap-2">
          <button className="flex h-9 w-9 items-center justify-center rounded-full border border-border">⌕</button>
          <button className="flex h-9 w-9 items-center justify-center rounded-full border border-border">☰</button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Card>
          <div className="label-mono">Net Worth</div>
          <FormattedCurrency amount={netWorth.data?.net ?? 0} notation="compact" className="mt-1.5 text-[15px] font-semibold" />
          <div className="mt-1 text-[10px] text-muted-foreground">{netMoM === null ? t("noPriorMonthData") : formatPercent(netMoM, locale, 1)}</div>
        </Card>
        <Card>
          <div className="label-mono">Ready to Assign</div>
          <FormattedCurrency amount={budget.data?.readyToAssign ?? 0} notation="compact" className="mt-1.5 text-[15px] font-semibold" />
          <div className="mt-1 text-[10px] text-muted-foreground">
            {rtaDelta === null ? t("noPriorMonthData") : <FormattedCurrency amount={rtaDelta} notation="compact" showSign />}
          </div>
        </Card>
      </div>

      <Card className="px-4 py-4">
        <div className="flex items-center justify-between">
          <div className="text-sm font-semibold">Monthly Cash Flow</div>
          <div className="flex gap-1 rounded-md bg-muted p-1">
            {(["1M", "6M", "1Y"] as const).map((option) => (
              <button
                key={option}
                onClick={() => setTimeframe(option)}
                className={cn("cursor-pointer rounded-sm px-2 py-0.5 font-mono text-[10px]", timeframe === option ? "bg-primary text-primary-foreground" : "text-muted-foreground")}
              >
                {option}
              </button>
            ))}
          </div>
        </div>
        <div className="mt-3">
          <IncomeExpenseChart data={bars} />
        </div>
      </Card>

      <Card className="px-4 py-4">
        <div className="text-sm font-semibold">Top Envelopes — {new Intl.DateTimeFormat("en-US", { month: "long" }).format(new Date(`${activeMonth}-01`))}</div>
        <div className="mt-3 space-y-3">
          {envelopes.map((e) => {
            const c = categories.find((x) => x.id === e.categoryId);
            const target = c?.monthlyTarget || 1;
            const pct = Math.min(100, Math.round((-e.activity / target) * 100));
            return (
              <div key={e.categoryId}>
                <div className="flex items-baseline justify-between text-xs">
                  <span className="font-medium">{c?.label ?? c?.name}</span>
                  <span className="text-muted-foreground">
                    {e.available < 0 ? <><FormattedCurrency amount={-e.available} notation="compact" /> over</> : <><FormattedCurrency amount={e.available} notation="compact" /> of <FormattedCurrency amount={target} notation="compact" /> left</>}
                  </span>
                </div>
                <Progress value={pct} tone={e.available < 0 ? "solid" : pct > 80 ? "muted" : "solid"} className="mt-1.5 h-1.5" />
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}

function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={`rounded-lg border border-border bg-card px-3.5 py-3.5 ${className ?? ""}`}>{children}</div>;
}
