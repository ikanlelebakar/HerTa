import { useMemo, useState } from "react";
import { formatPercent } from "@herta/core-engine";
import { useCurrencyFormat } from "@/lib/currency-format";
import { useHerTa } from "@/lib/store";
import { useT } from "@/lib/i18n";
import { usePortfolio } from "@/lib/queries";
import { FormattedCurrency } from "@/components/formatted-currency";
import { cn } from "@/lib/utils";

const FILTERS: { key: string; label: string; classes: string[] }[] = [
  { key: "all", label: "All", classes: [] },
  { key: "stock", label: "Stocks", classes: ["IDX_STOCK", "US_STOCK"] },
  { key: "crypto", label: "Crypto", classes: ["CRYPTO"] },
  { key: "gold", label: "Gold", classes: ["GOLD"] },
];

export function MobileInvest() {
  const { formatCurrency } = useCurrencyFormat();
  const locale = useHerTa((s) => s.locale);
  const t = useT();
  const portfolio = usePortfolio();
  const [filter, setFilter] = useState("all");
  const data = portfolio.data!;

  const holdings = useMemo(() => {
    const f = FILTERS.find((x) => x.key === filter)!;
    return f.classes.length ? data.holdings.filter((h) => f.classes.includes(h.asset.assetClass)) : data.holdings;
  }, [data.holdings, filter]);

  return (
    <div className="space-y-3 pt-1">
      <h1 className="text-2xl font-bold tracking-tight">Invest</h1>

      <Card className="px-4 py-4">
        <div className="label-mono">Total Portfolio</div>
        <div className="mt-1.5 flex items-baseline gap-2">
          <FormattedCurrency amount={data.marketValue} notation="compact" className="text-[20px] font-semibold tracking-tight" />
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">
            {formatPercent(data.costBasis ? data.unrealizedPnL / data.costBasis : 0, locale, 1)}
          </span>
        </div>
      </Card>

      <div>
        <div className="label-mono mb-1.5">Filter</div>
        <div className="flex gap-1.5">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              onClick={() => setFilter(f.key)}
              className={cn(
                "cursor-pointer rounded-full px-3.5 py-1.5 text-xs font-medium",
                filter === f.key ? "bg-primary text-primary-foreground" : "border border-border text-muted-foreground",
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        {holdings.map((h) => (
          <div key={h.asset.id} className="rounded-lg border border-border bg-card px-4 py-3">
            <div className="flex items-start justify-between">
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">
                  {h.asset.symbol} — {h.asset.name.split("— ")[1] ?? h.asset.name}
                </div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">
                  {h.asset.assetClass === "IDX_STOCK"
                    ? `${h.quantity / 100} lots · avg ${formatCurrency(Math.round(h.avgCost / 100), { locale })}`
                    : `${h.quantity < 10 ? h.quantity : h.quantity.toLocaleString("en-US")} ${h.asset.assetClass === "GOLD" ? "g" : h.asset.assetClass === "CRYPTO" ? h.asset.symbol : "units"} · avg ${formatCurrency(Math.round(h.avgCost), { locale })}`}
                </div>
              </div>
              <div className="text-right">
                <FormattedCurrency amount={h.marketValue} notation="compact" className="text-sm font-medium" />
                <div className="num text-[11px] text-muted-foreground">↘ {formatPercent(h.costBasis ? h.unrealizedPnL / h.costBasis : 0, locale)}</div>
              </div>
            </div>
          </div>
        ))}
      </div>

      <Card className="px-4 py-3">
        <div className="label-mono">{t("portfolioValue")}</div>
        <FormattedCurrency amount={data.marketValue} notation="compact" className="mt-1 text-sm font-semibold" />
      </Card>
    </div>
  );
}

function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={`rounded-lg border border-border bg-card ${className ?? ""}`}>{children}</div>;
}
