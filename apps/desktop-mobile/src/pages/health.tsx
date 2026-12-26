import { useState } from "react";
import { Settings2 } from "lucide-react";
import { formatPercent } from "@herta/core-engine";
import { useCurrencyFormat } from "@/lib/currency-format";
import { useHerTa } from "@/lib/store";
import { useT, useTf } from "@/lib/i18n";
import { useHealth } from "@/lib/queries";
import { HealthSettingsDialog } from "@/components/health/health-settings-dialog";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";

export function HealthPage() {
  const { formatCurrency } = useCurrencyFormat();
  const t = useT();
  const tf = useTf();
  const locale = useHerTa((s) => s.locale);
  const transactionCount = useHerTa((s) => s.transactions.length);
  const health = useHealth();
  const settings = useHerTa((s) => s.healthSettings);
  const updateHealthSettings = useHerTa((s) => s.updateHealthSettings);
  const [configureOpen, setConfigureOpen] = useState(false);

  const data = health.data!;
  const hasHistory = transactionCount > 0;
  const display = data.ratios.map((r) => ({ ...r, displayValue: r.unit === "percent" ? formatPercent(r.value, locale) : `${r.value.toFixed(1)} Months` }));
  const [emergency, debt, liquidity, savings] = display;
  const pct = (value: number) => formatPercent(value, locale);
  const emergencyAmount = Math.max(data.inputs.dedicatedEmergencyFund, data.inputs.emergencyEnvelopeBalance ?? 0);
  const emergencyMonths = data.inputs.monthlyEssentialExpenses > 0 ? emergencyAmount / data.inputs.monthlyEssentialExpenses : 0;

  const recommendation = (() => {
    if (!hasHistory) return t("noHealthHistory");
    if (savings.value < savings.target) return tf("recSavings", { current: pct(savings.value), target: pct(savings.target) });
    if (debt.value > debt.target) return tf("recDebt", { current: pct(debt.value), target: pct(debt.target) });
    if (liquidity.value < liquidity.target) return tf("recLiquidity", { current: liquidity.value.toFixed(1), target: liquidity.target.toFixed(1) });
    if (emergency.value < 1) return tf("recEmergency", { current: pct(emergency.value), target: settings.emergencyFundTargetMonths });
    return t("recAllGood");
  })();

  const statusLabel = (status: string) => status === "GOOD" ? t("statusOptimal") : status === "WARN" ? t("statusHealthy") : t("statusAtRisk");

  const description = (id: string) => {
    if (!hasHistory) return t("noHealthHistory");
    if (id === "emergency") return tf("ratioEmergency", { amount: formatCurrency(emergencyAmount, { locale, notation: "compact" }), months: emergencyMonths.toFixed(1) });
    if (id === "debt") return tf("ratioDebt", { current: pct(debt.value), target: pct(debt.target) });
    if (id === "savings") return tf("ratioSavings", { current: pct(savings.value), target: pct(savings.target) });
    return tf("ratioLiquidity", { months: liquidity.value.toFixed(1), target: liquidity.target.toFixed(1) });
  };

  return (
    <div className="flex w-full min-w-0 flex-col gap-5 p-6">
      {!hasHistory ? (
        <Card className="px-5 py-3 text-sm text-muted-foreground">{t("noHealthHistory")}</Card>
      ) : null}
      <Card className="flex flex-col gap-5 px-6 py-6 lg:flex-row lg:items-center lg:gap-6">
        <div className="relative flex h-[116px] w-[116px] shrink-0 items-center justify-center">
          <svg viewBox="0 0 100 100" className="absolute inset-0 -rotate-90">
            <circle cx="50" cy="50" r="44" fill="none" stroke="var(--chart-5)" strokeWidth="7" />
            <circle cx="50" cy="50" r="44" fill="none" stroke="var(--chart-1)" strokeWidth="7" strokeDasharray={`${data.score * 2.76} 276`} strokeLinecap="round" />
          </svg>
          <div className="text-center">
            <div className="num text-2xl font-semibold leading-none">{data.score}</div>
            <div className="font-mono text-[9px] text-muted-foreground">/ 100</div>
          </div>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold">Financial Health Check-up</h2>
            <Badge variant="solid" className="shrink-0 whitespace-nowrap">{data.score >= 80 ? "Healthy & Resilient" : data.score >= 60 ? "On Track" : "Needs Attention"}</Badge>
          </div>
          <p className="mt-1.5 max-w-xl text-sm text-muted-foreground">
            {hasHistory
              ? `${tf("ratioSavings", { current: pct(savings.value), target: pct(savings.target) })} ${tf("ratioDebt", { current: pct(debt.value), target: pct(debt.target) })}`
              : t("noHealthHistory")}
          </p>
        </div>
        <div className="w-full lg:w-56 lg:shrink-0 lg:text-right">
          <div className="label-mono">{t("topRecommendation")}</div>
          <p className="mt-1 text-xs leading-relaxed">{recommendation}</p>
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        {[emergency, debt, savings, liquidity].map((r) => (
          <Card key={r.id} className="min-w-0 px-5 py-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="text-sm font-semibold">{r.label}</div>
              <Badge variant={r.status === "GOOD" ? "solid" : r.status === "WARN" ? "outline" : "strong"} className="shrink-0 whitespace-nowrap">{statusLabel(r.status)}</Badge>
            </div>
            <div className="mt-3 flex flex-wrap items-baseline gap-2">
              <div className="num text-[28px] font-medium leading-none tracking-tight">{r.displayValue}</div>
              <div className="text-xs text-muted-foreground">
                {r.inverted ? "Target: ≤ " : "Target: ≥ "}
                {r.unit === "percent" ? formatPercent(r.target, locale, 0) : `${r.target.toFixed(1)} Months`}
              </div>
            </div>
            <div className="relative mt-4">
              <Progress value={r.inverted ? Math.min(100, (r.target / Math.max(r.value, 0.001)) * 100) : Math.min(100, (r.value / Math.max(r.target, 0.001)) * 100)} className="h-2" />
              <div
                className="absolute -top-1 h-4 w-0.5 bg-muted-foreground"
                style={{ left: `${r.inverted ? 100 : Math.min(96, (r.target / Math.max(r.value * 1.25, r.target * 1.25)) * 100)}%` }}
              />
            </div>
            <p className="mt-3 text-xs text-muted-foreground">{description(r.id)}</p>
          </Card>
        ))}
      </div>

      <Card className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">{t("healthWindow")}</div>
          <div className="text-xs text-muted-foreground">{t("windowHint")}</div>
        </div>
        <div className="flex shrink-0 gap-1 rounded-md bg-muted p-1">
          {[3, 6, 12].map((m) => (
            <button
              key={m}
              onClick={() => void updateHealthSettings({ evaluationWindowMonths: m, windowMonths: m }).catch(() => undefined)}
              className={cn("cursor-pointer whitespace-nowrap rounded-sm px-3 py-1.5 text-xs font-medium", settings.evaluationWindowMonths === m ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}
            >
              {m} months
            </button>
          ))}
        </div>
        <Button variant="outline" size="sm" className="shrink-0 whitespace-nowrap" onClick={() => setConfigureOpen(true)}>
          <Settings2 className="h-4 w-4" /> {t("configureTargets")}
        </Button>
      </Card>

      <HealthSettingsDialog open={configureOpen} onOpenChange={setConfigureOpen} />
    </div>
  );
}
