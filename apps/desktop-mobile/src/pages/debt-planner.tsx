import { Fragment, useMemo, useState } from "react";
import { ChevronRight, AlertTriangle, Plus, HandCoins } from "lucide-react";
import { formatPercent, simulatePayoff } from "@herta/core-engine";
import { useCurrencyFormat } from "@/lib/currency-format";
import { useHerTa } from "@/lib/store";
import { useT, useTf } from "@/lib/i18n";
import { EmptyState } from "@/components/empty-state";
import { RecordDebtPaymentDialog } from "@/components/debt/record-payment-dialog";
import { AddDebtDialog } from "@/components/debt/add-debt-dialog";
import { FormattedCurrency } from "@/components/formatted-currency";
import { usePayoff, useBudgetMonth } from "@/lib/queries";
import { Card, StatCard } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { DebtProjectionChart } from "@/components/charts";
import { cn } from "@/lib/utils";

export function DebtPlannerPage() {
  const { formatCurrency } = useCurrencyFormat();
  const t = useT();
  const tf = useTf();
  const locale = useHerTa((s) => s.locale);
  const activeMonth = useHerTa((s) => s.activeMonth);
  const { debts, payoffPlan, wallets, categories, transactions } = useHerTa();
  const toggle = useHerTa((s) => s.togglePayoffStrategy);
  const setExtra = useHerTa((s) => s.setExtraBudget);
  const payoff = usePayoff();
  const budget = useBudgetMonth(activeMonth);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [paymentWallet, setPaymentWallet] = useState<string | undefined>(undefined);
  const [addOpen, setAddOpen] = useState(false);

  // Liability wallets the user can settle; debts follow their wallets.
  const liabilityWallets = useMemo(() => wallets.filter((w) => !w.archived && w.typeId === "wt-credit-card"), [wallets]);

  const totalDebt = debts.reduce((s, d) => s + d.principal, 0);
  const avalanche = useMemo(() => simulatePayoff(debts, { strategy: "AVALANCHE", extraMonthlyBudget: payoffPlan.extraMonthlyBudget }), [debts, payoffPlan.extraMonthlyBudget]);
  const snowball = useMemo(() => simulatePayoff(debts, { strategy: "SNOWBALL", extraMonthlyBudget: payoffPlan.extraMonthlyBudget }), [debts, payoffPlan.extraMonthlyBudget]);
  const current = payoffPlan.strategy === "AVALANCHE" ? avalanche : snowball;

  const debtEnvelopes = useMemo(
    () => [...(budget.data?.envelopes ?? []), ...(budget.data ? [budget.data.ccBill] : [])]
      .filter((env) => {
        const c = categories.find((x) => x.id === env.categoryId);
        return Boolean(c && (c.cashflowClass === "DEBT_SERVICE" || (c.isSystemManaged && c.linkedWalletId)));
      }),
    [budget.data, categories],
  );
  const overbudget = debtEnvelopes.find((env) => env.available < 0);

  const monthlyIncome = useMemo(
    () => transactions.filter((t) => t.date.startsWith(`${activeMonth}-`) && t.type === "INCOME").reduce((s, t) => s + t.amount, 0),
    [transactions, activeMonth],
  );
  // Runway follows real cash: unassigned money plus this month's income.
  const sliderMax = Math.max(250_000, Math.round(((budget.data?.readyToAssign ?? 0) + monthlyIncome) / 250_000) * 250_000);

  const chartData = useMemo(() => {
    const byMonth = new Map<string, { av: number; sn: number }>();
    const avRemaining = new Map<string, number>();
    const snRemaining = new Map<string, number>();
    for (const row of avalanche.schedule) avRemaining.set(row.month, (avRemaining.get(row.month) ?? 0) + row.remainingBalance);
    for (const row of snowball.schedule) snRemaining.set(row.month, (snRemaining.get(row.month) ?? 0) + row.remainingBalance);
    const keys = [...new Set([...avRemaining.keys(), ...snRemaining.keys()])];
    keys.forEach((k) => byMonth.set(k, { av: avRemaining.get(k) ?? 0, sn: snRemaining.get(k) ?? 0 }));
    return [...byMonth.entries()].map(([month, v]) => ({ month, balance: v.av, avalanche: v.av / 1, snowball: v.sn }));
  }, [avalanche, snowball]);

  const extraSplit = useMemo(() => {
    const ordered = payoffPlan.strategy === "AVALANCHE" ? [...debts].sort((a, b) => b.apr - a.apr) : [...debts].sort((a, b) => a.principal - b.principal);
    return ordered.map((d) => ({ ...d, extra: Math.round(payoffPlan.extraMonthlyBudget / debts.length) }));
  }, [debts, payoffPlan]);

  return (
    <div className="grid w-full min-w-0 grid-cols-1 gap-5 p-6 xl:grid-cols-[minmax(0,1fr)_360px] 2xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="flex min-w-0 flex-col gap-4">
        <div className="@container">
          <div className="grid grid-cols-1 gap-4 @sm:grid-cols-2 @2xl:grid-cols-4">
            <StatCard label="Total Debt" value={<FormattedCurrency amount={totalDebt} notation="compact" />} hint={`${debts.length} active loans`} />
            <StatCard label="Debt-Free Date" value={current.payoffDate} hint="With current plan" />
            <StatCard label="Interest Saved" value={<FormattedCurrency amount={payoff.data?.saved ?? 0} notation="compact" />} hint="Avalanche vs Snowball" />
            <StatCard label="Est. Payoff" value={`${current.months} months`} hint={<>At <FormattedCurrency amount={payoffPlan.extraMonthlyBudget} notation="compact" /> / month</>} />
          </div>
        </div>

        <Card className="px-5 py-4">
          <div className="flex items-center justify-between">
            <div className="text-sm font-semibold">Payoff Projection</div>
            <div className="flex items-center gap-4 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <span className="h-0.5 w-4 bg-foreground" /> Avalanche
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-0.5 w-4 bg-chart-3" /> Snowball
              </span>
            </div>
          </div>
          <DebtProjectionChart avalanche={chartData.map((c) => ({ month: c.month, balance: c.avalanche }))} snowball={chartData.map((c) => ({ month: c.month, balance: c.snowball }))} />
        </Card>

        <Card className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div className="min-w-0">
            <div className="text-sm font-semibold">
              {payoffPlan.strategy === "AVALANCHE" ? "Avalanche Method — Highest Interest First" : "Snowball Method — Smallest Balance First"}
            </div>
            <div className="mt-0.5 text-xs text-muted-foreground">
              Recommended · saves <FormattedCurrency amount={payoff.data?.saved ?? 0} notation="compact" /> more in interest than {payoffPlan.strategy === "AVALANCHE" ? "Snowball" : "Avalanche"}
            </div>
          </div>
          <div className="flex shrink-0 gap-1 rounded-md bg-muted p-1">
            <button onClick={toggle} className={cn("cursor-pointer whitespace-nowrap rounded-sm px-3 py-1.5 text-sm font-medium", payoffPlan.strategy === "AVALANCHE" ? "bg-primary text-primary-foreground" : "text-muted-foreground")}>
              Avalanche
            </button>
            <button onClick={toggle} className={cn("cursor-pointer whitespace-nowrap rounded-sm px-3 py-1.5 text-sm font-medium", payoffPlan.strategy === "SNOWBALL" ? "bg-primary text-primary-foreground" : "text-muted-foreground")}>
              Snowball
            </button>
          </div>
        </Card>

        <Card className="overflow-hidden">
          <div className="w-full overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/60 text-left">
                  <th className="label-mono whitespace-nowrap px-5 py-3 font-medium">Loan</th>
                  <th className="label-mono whitespace-nowrap px-3 py-3 text-right font-medium">Balance</th>
                  <th className="label-mono whitespace-nowrap px-3 py-3 text-right font-medium">Rate</th>
                  <th className="label-mono whitespace-nowrap px-3 py-3 text-right font-medium">Min Payment</th>
                  <th className="label-mono whitespace-nowrap px-3 py-3 text-right font-medium">Extra Payment</th>
                  <th className="label-mono whitespace-nowrap px-5 py-3 text-right font-medium">Payoff</th>
                </tr>
              </thead>
              <tbody>
                {extraSplit.length === 0 ? (
                  <tr>
                    <td colSpan={6}>
                      <EmptyState title={t("emptyDebts")} />
                    </td>
                  </tr>
                ) : null}
                {extraSplit.map((d, i) => (
                  <Fragment key={d.id}>
                    <tr className="cursor-pointer border-b border-border/60" onClick={() => setExpanded((s) => { const n = new Set(s); n.has(d.id) ? n.delete(d.id) : n.add(d.id); return n; })}>
                      <td className="px-5 py-3">
                        <span className="flex items-center gap-2">
                          <ChevronRight className={cn("h-3.5 w-3.5 shrink-0 transition-transform", expanded.has(d.id) && "rotate-90")} />
                          <span>
                            <span className="block font-medium">{d.name}</span>
                            {i < 2 && <span className="mt-1 inline-block rounded-full bg-primary px-2 py-0.5 font-mono text-[9px] uppercase text-primary-foreground">Pay first</span>}
                          </span>
                        </span>
                      </td>
                      <td className="num whitespace-nowrap px-3 py-3 text-right">{formatCurrency(d.principal, { locale })}</td>
                      <td className="num whitespace-nowrap px-3 py-3 text-right text-muted-foreground">{formatPercent(d.apr, locale, 1)} p.a.</td>
                      <td className="num whitespace-nowrap px-3 py-3 text-right">{formatCurrency(d.minimumPayment, { locale })}</td>
                      <td className="num whitespace-nowrap px-3 py-3 text-right font-medium">{formatCurrency(d.extra, { locale, showSign: true })}</td>
                      <td className="num whitespace-nowrap px-5 py-3 text-right font-medium">{current.perDebtPayoff[d.id]}</td>
                    </tr>
                    {expanded.has(d.id) && (
                      <tr className="border-b border-border/60 bg-muted/30">
                        <td colSpan={6} className="px-12 py-3 text-xs text-muted-foreground">
                          Amortization: interest {formatCurrency(Math.round(d.principal * d.apr), { locale })} in year one · due day {d.dueDay} · minimum covers{" "}
                          {formatPercent(d.minimumPayment / d.principal, locale, 1)} of principal.
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      <div className="flex min-w-0 flex-col gap-4">
        <Card className="px-5 py-5">
          <div className="text-sm font-semibold">Extra Monthly Payment</div>
          <FormattedCurrency amount={payoffPlan.extraMonthlyBudget} notation="compact" showSign className="mt-2 text-[26px] font-medium tracking-tight" />
          <div className="text-xs text-muted-foreground">Above minimum payments</div>
          <Slider className="mt-4" min={0} max={sliderMax} step={250_000} value={[Math.min(payoffPlan.extraMonthlyBudget, sliderMax)]} onValueChange={([v]) => setExtra(v)} />
          <div className="num mt-2 flex justify-between whitespace-nowrap font-mono text-[9px] text-muted-foreground">
            <span>{formatCurrency(0, { locale })}</span>
            <span>{formatCurrency(sliderMax, { locale })}</span>
          </div>
        </Card>

        <Card className="px-5 py-4">
          <div className="text-sm font-semibold">Strategy Comparison</div>
          <div className="mt-3 space-y-3">
            <div className={cn("rounded-lg border p-3", payoffPlan.strategy === "AVALANCHE" ? "border-foreground border-2" : "border-border")}>
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold">Avalanche</span>
                <span className="rounded-full bg-primary px-2 py-0.5 font-mono text-[9px] uppercase text-primary-foreground">Recommended</span>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-center">
                <div>
                  <div className="label-mono text-[8px]">Debt-free</div>
                  <div className="num text-xs font-semibold">{avalanche.payoffDate}</div>
                </div>
                <div>
                  <div className="label-mono text-[8px]">Total interest</div>
                  <FormattedCurrency amount={avalanche.totalInterest} notation="compact" className="text-xs font-semibold" />
                </div>
              </div>
            </div>
            <div className={cn("rounded-lg border p-3", payoffPlan.strategy === "SNOWBALL" ? "border-foreground border-2" : "border-border")}>
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold">Snowball</span>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-center">
                <div>
                  <div className="label-mono text-[8px]">Debt-free</div>
                  <div className="num text-xs font-semibold">{snowball.payoffDate}</div>
                </div>
                <div>
                  <div className="label-mono text-[8px]">Payoff time</div>
                  <div className="num text-xs font-semibold">{snowball.months} months</div>
                </div>
                <div>
                  <div className="label-mono text-[8px]">Total interest</div>
                  <FormattedCurrency amount={snowball.totalInterest} notation="compact" className="text-xs font-semibold" />
                </div>
              </div>
            </div>
          </div>
        </Card>

        <Card className="flex items-center justify-between px-5 py-4">
          <div>
            <div className="text-sm font-semibold">Record a Payment</div>
            <div className="mt-0.5 text-xs text-muted-foreground">{t("debtPaymentTotal")}</div>
          </div>
          <Button onClick={() => { setPaymentWallet(debts[0]?.walletId ?? liabilityWallets[0]?.id); setPaymentOpen(true); }}>
            <HandCoins className="h-4 w-4" /> {t("debtPayment")}
          </Button>
        </Card>

        {overbudget ? (
          <Card className="border-2 border-foreground px-5 py-4">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <AlertTriangle className="h-4 w-4" />
              {tf("overbudgetEnvelope", { name: categories.find((c) => c.id === overbudget.categoryId)?.label ?? categories.find((c) => c.id === overbudget.categoryId)?.name ?? "" })}
            </div>
            <div className="mt-1 text-xs text-muted-foreground">
              {tf("envelopeExceeded", { amount: formatCurrency(overbudget.available, { locale }) })}
            </div>
          </Card>
        ) : null}

        <Button variant="outline" onClick={() => setAddOpen(true)}>
          <Plus className="h-4 w-4" /> {t("addDebt")}
        </Button>
      </div>

      <RecordDebtPaymentDialog open={paymentOpen} onOpenChange={setPaymentOpen} debtWalletId={paymentWallet} />
      <AddDebtDialog open={addOpen} onOpenChange={setAddOpen} />
    </div>
  );
}
