import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { formatMonth } from "@herta/core-engine";
import { useHerTa } from "@/lib/store";
import { useT } from "@/lib/i18n";
import { useBudgetMonth } from "@/lib/queries";
import { FormattedCurrency } from "@/components/formatted-currency";
import { MoveMoneyDialog } from "@/components/budget/move-money-dialog";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";

export function MobileBudget() {
  const locale = useHerTa((s) => s.locale);
  const { categoryGroups, categories, activeMonth, setActiveMonth, autoAssign, setAssigned, wallets } = useHerTa();
  const [moveOpen, setMoveOpen] = useState(false);
  const t = useT();
  const budget = useBudgetMonth(activeMonth);
  const hasCcAccounts = wallets.some((w) => !w.archived && w.typeId === "wt-credit-card");
  const cc = hasCcAccounts ? budget.data?.ccBill : undefined;

  return (
    <div className="space-y-3 pt-1">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">Budget</h1>
        <div className="flex items-center gap-1 rounded-full border border-border px-3 py-1">
          <button className="cursor-pointer text-sm text-muted-foreground" onClick={() => setActiveMonth(activeMonth)}>
            ‹
          </button>
          <span className="num px-1 text-xs font-medium">{formatMonth(activeMonth, locale)}</span>
          <button className="cursor-pointer text-sm text-muted-foreground">›</button>
        </div>
      </div>

      <Card>
        <div className="label-mono">Ready to Assign</div>
        <FormattedCurrency amount={budget.data?.readyToAssign ?? 0} notation="compact" className="mt-1.5 text-[22px] font-medium tracking-tight" />
        <button onClick={() => autoAssign(activeMonth)} className="mt-3 w-full cursor-pointer rounded-lg bg-primary py-3 text-sm font-semibold text-primary-foreground">
          Auto-Assign Funds
        </button>
        <button onClick={() => setMoveOpen(true)} className="mt-2 w-full cursor-pointer rounded-lg border border-border py-2.5 text-sm font-medium">
          Move Money
        </button>
      </Card>
      {budget.data && (
        <MoveMoneyDialog
          open={moveOpen}
          onOpenChange={setMoveOpen}
          month={activeMonth}
          computed={budget.data}
          categories={categories}
        />
      )}

      {categoryGroups
        .filter((g) => ["LIVING", "SAVINGS", "SYSTEM"].includes(g.kind))
        .map((g) => {
          const rows =
            g.kind === "SYSTEM"
              ? cc
                ? [{ categoryId: cc.categoryId, assigned: cc.assigned, activity: cc.activity, available: cc.available }]
                : []
              : (budget.data?.envelopes ?? []).filter((e) => categories.find((c) => c.id === e.categoryId)?.groupId === g.id);
          if (!rows.length) {
            if (g.kind !== "SYSTEM") return null;
            return (
              <Card key={g.id} className="px-3.5 py-3 text-xs text-muted-foreground">
                {t("noCcAccounts")}
              </Card>
            );
          }
          return (
            <Card key={g.id} className="px-0 py-0">
              <button className="flex w-full items-center gap-2 border-b border-border bg-muted/50 px-3.5 py-2.5 text-sm font-semibold">
                <ChevronDown className="h-3.5 w-3.5" />
                {g.name}
              </button>
              {rows.map((e) => {
                const c = categories.find((x) => x.id === e.categoryId);
                const target = c?.monthlyTarget || 1;
                const pct = g.kind === "SYSTEM" ? 100 : Math.min(100, Math.round((Math.max(0, e.assigned + Math.min(0, "activity" in e ? e.activity : 0)) / target) * 100));
                return (
                  <div key={e.categoryId} className="border-b border-border/60 px-3.5 py-3 last:border-0">
                    <div className="flex items-baseline justify-between text-sm">
                      <span className="font-medium">{c?.name}</span>
                      <span className="flex items-center gap-2">
                        <FormattedCurrency amount={e.available ?? 0} notation="compact" className={cn("text-xs", (e.available ?? 0) < 0 && "font-bold")} />
                        <button
                          aria-label={`Assign to ${c?.name ?? e.categoryId}`}
                          onClick={() => setAssigned(activeMonth, e.categoryId, (e.assigned ?? 0) + 10_000)}
                          className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border border-border text-xs"
                        >
                          +
                        </button>
                      </span>
                    </div>
                    <Progress value={pct} tone={pct > 80 ? "muted" : "solid"} className="mt-1.5 h-1.5" />
                  </div>
                );
              })}
            </Card>
          );
        })}
    </div>
  );
}

function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={`rounded-lg border border-border bg-card ${className ?? ""}`}>{children}</div>;
}
