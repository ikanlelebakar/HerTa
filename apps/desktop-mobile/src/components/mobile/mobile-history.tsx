import { useMemo, useState } from "react";
import { SlidersHorizontal, Search, CheckCircle2, CircleDashed } from "lucide-react";
import { useHerTa } from "@/lib/store";
import { FormattedCurrency } from "@/components/formatted-currency";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export function MobileHistory() {
  const { transactions, categories, wallets } = useHerTa();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("all");

  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

  const filtered = useMemo(
    () =>
      transactions.filter((t) => {
        if (q && !t.payee.toLowerCase().includes(q.toLowerCase())) return false;
        if (filter === "uncleared") return t.status === "PENDING";
        if (filter === "split") return !!t.splits?.length;
        if (filter === "cash") return wallets.find((w) => w.id === t.walletId)?.typeId === "wt-bank";
        if (filter === "cc") return wallets.find((w) => w.id === t.walletId)?.typeId === "wt-credit-card";
        return true;
      }),
    [transactions, q, filter, wallets],
  );

  const groups = useMemo(() => {
    const map = new Map<string, typeof filtered>();
    for (const t of filtered) {
      const key = t.date === today ? "TODAY" : t.date === yesterday ? "YESTERDAY" : new Intl.DateTimeFormat("en-US", { day: "2-digit", month: "short" }).format(new Date(t.date)).toUpperCase();
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(t);
    }
    return [...map.entries()].slice(0, 4);
  }, [filtered, today, yesterday]);

  const chips = [
    ["all", "All"],
    ["uncleared", "Uncleared"],
    ["split", "Split"],
    ["cash", "Bank"],
    ["cc", "Credit Card"],
  ];

  return (
    <div className="space-y-3 pt-1">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">History</h1>
        <button className="flex h-9 w-9 items-center justify-center rounded-full border border-border">
          <SlidersHorizontal className="h-4 w-4" />
        </button>
      </div>

      <div className="relative">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search transactions…"
          className="h-11 w-full rounded-full border border-border bg-background pl-9 pr-3 text-sm outline-none placeholder:text-muted-foreground focus:ring-2 focus:ring-ring"
        />
      </div>

      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {chips.map(([k, l]) => (
          <button
            key={k}
            onClick={() => setFilter(k)}
            className={cn(
              "shrink-0 cursor-pointer rounded-full px-3.5 py-1.5 text-xs font-medium",
              filter === k ? "bg-primary text-primary-foreground" : "border border-border text-muted-foreground",
            )}
          >
            {l}
          </button>
        ))}
      </div>

      {groups.map(([label, rows]) => (
        <div key={label}>
          <div className="label-mono mb-1.5">{label}</div>
          <div className="space-y-2">
            {rows.map((t) => (
              <div key={t.id} className="flex items-center justify-between rounded-lg border border-border bg-card px-3.5 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-medium">{t.payee}</span>
                    {t.splits?.length ? <Badge variant="outline">Split</Badge> : null}
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    {categories.find((c) => c.id === t.categoryId)?.label ?? (t.type === "TRANSFER" ? "Transfer" : "—")}
                    {t.splits?.length ? " · Split" : ""}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <FormattedCurrency amount={t.type === "INCOME" ? t.amount : -t.amount} notation="compact" showSign className={cn("text-sm", t.type === "INCOME" && "font-bold")} />
                  {t.status === "CLEARED" ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-muted-foreground" />
                  ) : (
                    <CircleDashed className="h-3.5 w-3.5 text-muted-foreground" />
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
