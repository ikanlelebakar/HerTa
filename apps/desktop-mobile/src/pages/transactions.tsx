import { useMemo, useState } from "react";
import { Search, Filter, ArrowUpDown, Download, X, Check, Trash2, Tags, Pencil } from "lucide-react";
import { useCurrencyFormat } from "@/lib/currency-format";
import { FormattedCurrency } from "@/components/formatted-currency";
import { openEditTransaction } from "@/components/new-transaction-modal";
import { useHerTa } from "@/lib/store";
import { useT } from "@/lib/i18n";
import { resolveValidationError } from "@/lib/validation-errors";
import { FormError } from "@/components/form-error";
import { EmptyState } from "@/components/empty-state";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { getCategoryIcon } from "@/lib/category-icons";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { Transaction } from "@herta/core-engine";

export function TransactionsPage() {
  const { formatCurrency } = useCurrencyFormat();
  const t = useT();
  const locale = useHerTa((s) => s.locale);
  const { transactions, categories, wallets } = useHerTa();
  const setStatus = useHerTa((s) => s.setStatus);
  const deleteTransactions = useHerTa((s) => s.deleteTransactions);
  const updateTransaction = useHerTa((s) => s.updateTransaction);

  const [q, setQ] = useState("");
  const [wallet, setWallet] = useState("all");
  const [category, setCategory] = useState("all");
  const [type, setType] = useState("all");
  const [page, setPage] = useState(1);
  const [density, setDensity] = useState<"compact" | "comfort">("compact");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [detail, setDetail] = useState<Transaction | null>(null);
  const [deleteIds, setDeleteIds] = useState<string[] | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const pageSize = 9;

  const filtered = useMemo(() => {
    return transactions.filter((t) => {
      if (q && !`${t.payee} ${categories.find((c) => c.id === t.categoryId)?.label ?? ""}`.toLowerCase().includes(q.toLowerCase())) return false;
      if (wallet !== "all" && t.walletId !== wallet) return false;
      if (category !== "all" && t.categoryId !== category) return false;
      if (type !== "all" && t.type !== type) return false;
      return true;
    });
  }, [transactions, q, wallet, category, type, categories]);

  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const rows = filtered.slice((page - 1) * pageSize, page * pageSize);
  const allOnPage = rows.length > 0 && rows.every((r) => selectedIds.has(r.id));
  const rowPad = density === "compact" ? "py-1.5" : "py-3.5";

  function toggleAll() {
    const n = new Set(selectedIds);
    if (allOnPage) rows.forEach((r) => n.delete(r.id));
    else rows.forEach((r) => n.add(r.id));
    setSelectedIds(n);
  }

  function toggle(id: string) {
    const n = new Set(selectedIds);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setSelectedIds(n);
  }

  const sumSelected = filtered.filter((t) => selectedIds.has(t.id)).reduce((s, t) => s + (t.type === "INCOME" ? t.amount : -t.amount), 0);

  const runAction = (fn: () => Promise<void>) => {
    fn().catch((e) => setActionError(resolveValidationError(e, t)));
  };

  const confirmDelete = async () => {
    if (!deleteIds) return;
    try {
      await deleteTransactions(deleteIds);
      setSelectedIds(new Set());
      setDetail(null);
      setDeleteIds(null);
    } catch (e) {
      setActionError(resolveValidationError(e, t));
      setDeleteIds(null);
    }
  };

  return (
    <div className={cn("grid w-full min-w-0 gap-5 p-6", detail ? "grid-cols-1 xl:grid-cols-[minmax(0,1fr)_360px]" : "grid-cols-1")}>
      <div className="flex min-w-0 flex-col gap-4">
        <FormError message={actionError} />
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter transactions…" className="h-9 pl-9" />
          </div>
          <FilterSelect value={wallet} onChange={setWallet} placeholder="Account" options={wallets.map((w) => ({ value: w.id, label: w.name }))} />
          <FilterSelect value={category} onChange={setCategory} placeholder="Category" options={categories.map((c) => ({ value: c.id, label: c.label ?? c.name, iconKey: c.icon }))} />
          <FilterSelect
            value={type}
            onChange={setType}
            placeholder="Type"
            options={[
              { value: "INCOME", label: "Income" },
              { value: "EXPENSE", label: "Expense" },
              { value: "TRANSFER", label: "Transfer" },
              { value: "CREDIT_CARD_PAYMENT", label: "CC Payment" },
            ]}
          />
          <Button variant="outline" className="shrink-0 whitespace-nowrap">
            <Download className="h-4 w-4 shrink-0" /> Export CSV
          </Button>
          <div data-density-toggle className="inline-flex h-9 shrink-0 items-center gap-1 rounded-md bg-muted p-1">
            <button
              onClick={() => setDensity("compact")}
              className={cn("h-full shrink-0 cursor-pointer whitespace-nowrap rounded-sm px-3 font-mono text-[11px]", density === "compact" ? "bg-primary text-primary-foreground" : "text-muted-foreground")}
            >
              Compact
            </button>
            <button
              onClick={() => setDensity("comfort")}
              className={cn("h-full shrink-0 cursor-pointer whitespace-nowrap rounded-sm px-3 font-mono text-[11px]", density === "comfort" ? "bg-primary text-primary-foreground" : "text-muted-foreground")}
            >
              Comfort
            </button>
          </div>
        </div>

        <Card className="overflow-hidden">
          <div className="w-full overflow-x-auto">
            <table className="w-full min-w-[680px] text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/60 text-left">
                  <th className="w-10 px-3 py-2.5">
                    <input type="checkbox" checked={allOnPage} onChange={toggleAll} className="h-3.5 w-3.5 accent-foreground" />
                  </th>
                  <th className="label-mono whitespace-nowrap px-3 py-2.5 font-medium">Date</th>
                  <th className="label-mono whitespace-nowrap px-3 py-2.5 font-medium">Merchant</th>
                  <th className="label-mono whitespace-nowrap px-3 py-2.5 font-medium">
                    <span className="inline-flex items-center gap-1">Envelope <ArrowUpDown className="h-3 w-3" /></span>
                  </th>
                  <th className="label-mono whitespace-nowrap px-3 py-2.5 font-medium">Account</th>
                  <th className="label-mono whitespace-nowrap px-3 py-2.5 font-medium">Status</th>
                  <th className="label-mono whitespace-nowrap px-4 py-2.5 text-right font-medium">Amount</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={7}>
                      <EmptyState title={t("emptyTransactions")} />
                    </td>
                  </tr>
                ) : null}
                {rows.map((t) => {
                  const cat = categories.find((c) => c.id === t.categoryId);
                  return (
                    <tr key={t.id} onClick={() => setDetail(t)} className={cn("cursor-pointer border-b border-border/60 hover:bg-muted/40", selectedIds.has(t.id) && "bg-muted/50")}>
                      <td className={cn("px-3", rowPad)} onClick={(e) => e.stopPropagation()}>
                        <input type="checkbox" checked={selectedIds.has(t.id)} onChange={() => toggle(t.id)} className="h-3.5 w-3.5 accent-foreground" />
                      </td>
                      <td className={cn("num whitespace-nowrap px-3 text-xs text-muted-foreground", rowPad)}>
                        {new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-US", { day: "2-digit", month: "short" }).format(new Date(t.date))}
                      </td>
                      <td className={cn("px-3", rowPad)}>
                        <span className="flex items-center gap-1.5 font-medium">
                          {t.payee}
                          {t.type === "TRANSFER" && <span className="text-muted-foreground">⇄</span>}
                        </span>
                      </td>
                      <td className={cn("px-3 text-muted-foreground", rowPad)}>
                        {cat?.label ?? cat?.name ?? (t.type === "TRANSFER" ? "Transfer" : "—")}
                        {t.splits?.length ? <span className="ml-1 text-[10px] uppercase text-muted-foreground/70">· Split</span> : null}
                      </td>
                      <td className={cn("whitespace-nowrap px-3 text-xs text-muted-foreground", rowPad)}>{wallets.find((w) => w.id === t.walletId)?.name}</td>
                      <td className={cn("whitespace-nowrap px-3", rowPad)}>
                        <StatusPill status={t.status} />
                      </td>
                      <td className={cn("num whitespace-nowrap px-4 text-right", rowPad, t.type === "INCOME" && "font-semibold")}>
                        {t.type === "INCOME" ? "+" : "−"}
                        {formatCurrency(t.amount, { locale })}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between border-t border-border px-4 py-2.5 text-xs text-muted-foreground">
            <span>
              {filtered.length} transactions · Selected: {selectedIds.size}
            </span>
            <div className="flex items-center gap-1">
              <button className="cursor-pointer rounded border border-border px-2 py-1" onClick={() => setPage((p) => Math.max(1, p - 1))}>
                ←
              </button>
              {Array.from({ length: Math.min(5, pages) }, (_, i) => i + 1).map((p) => (
                <button key={p} onClick={() => setPage(p)} className={cn("cursor-pointer rounded px-2 py-1", page === p ? "bg-primary text-primary-foreground" : "hover:bg-muted")}>
                  {p}
                </button>
              ))}
              {pages > 5 && <span>…</span>}
              <button className="cursor-pointer rounded border border-border px-2 py-1" onClick={() => setPage((p) => Math.min(pages, p + 1))}>
                →
              </button>
            </div>
          </div>
        </Card>

        {selectedIds.size > 0 && (
          <div className="flex items-center justify-between rounded-lg bg-primary px-5 py-3 text-primary-foreground">
            <span className="text-sm font-medium">{selectedIds.size} selected</span>
            <div className="flex items-center gap-4 text-sm">
              <span className="text-xs opacity-80">Net <FormattedCurrency amount={sumSelected} notation="compact" /></span>
              <button className="flex cursor-pointer items-center gap-1.5 hover:opacity-80">
                <Tags className="h-4 w-4" /> Categorize
              </button>
              <button className="flex cursor-pointer items-center gap-1.5 hover:opacity-80" onClick={() => runAction(() => setStatus([...selectedIds], "CLEARED"))}>
                <Check className="h-4 w-4" /> Mark Cleared
              </button>
              <button className="flex cursor-pointer items-center gap-1.5 hover:opacity-80" onClick={() => setDeleteIds([...selectedIds])}>
                <Trash2 className="h-4 w-4" /> Delete
              </button>
            </div>
          </div>
        )}
      </div>

      {detail ? (
        <Card className="relative h-fit px-5 py-5">
          <button className="absolute right-4 top-4 cursor-pointer text-muted-foreground hover:text-foreground" onClick={() => setDetail(null)}>
            <X className="h-4 w-4" />
          </button>
          <h3 className="text-sm font-semibold">Transaction Detail</h3>
          <div className="mt-4 text-center">
            <div className="num whitespace-nowrap text-[30px] font-medium tracking-tight">
              {detail.type === "INCOME" ? "+" : "−"}
              {formatCurrency(detail.amount, { locale })}
            </div>
            <div className="mt-2 flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
              {detail.type === "INCOME" ? <Check className="h-3.5 w-3.5" /> : <span>↗</span>}
              {detail.type === "INCOME" ? "Income" : detail.type === "TRANSFER" ? "Transfer" : "Expense"} · {categories.find((c) => c.id === detail.categoryId)?.label}
            </div>
          </div>

          <dl className="mt-4 space-y-3 border-t border-border pt-4 text-sm">
            <Row label="Date" value={new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-US", { dateStyle: "long" }).format(new Date(detail.date))} />
            <Row label="Account" value={wallets.find((w) => w.id === detail.walletId)?.name ?? ""} />
            <Row label="Envelope" value={categories.find((c) => c.id === detail.categoryId)?.label ?? "—"} />
            <Row label="Status" value={<StatusPill status={detail.status} />} />
            <Row label="Note" value={detail.note ?? "—"} />
          </dl>

          {detail.splits?.length ? (
            <div className="mt-4 border-t border-border pt-4">
              <div className="label-mono">Split Breakdown</div>
              <div className="mt-3 space-y-3">
                {detail.splits.map((s) => (
                  <div key={s.id}>
                    <div className="flex items-center justify-between text-sm">
                      <span>{s.payee ?? categories.find((c) => c.id === s.categoryId)?.label}</span>
                      <span className="num whitespace-nowrap">{formatCurrency(s.amount, { locale })}</span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                      <div className="h-full rounded-full bg-foreground" style={{ width: `${(s.amount / detail.amount) * 100}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="mt-5 flex items-center justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setDetail(null);
                openEditTransaction(detail);
              }}
            >
              <Pencil className="h-3.5 w-3.5" /> {t("edit")}
            </Button>
            <Button size="sm" variant="destructive" onClick={() => setDeleteIds([detail.id])}>
              <Trash2 className="h-3.5 w-3.5" /> {t("delete")}
            </Button>
            <Button size="sm" onClick={() => runAction(() => updateTransaction(detail.id, { status: "CLEARED" }))}>
              {t("save")}
            </Button>
          </div>
        </Card>
      ) : null}

      <Dialog open={deleteIds !== null} onOpenChange={(next) => { if (!next) setDeleteIds(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("deleteConfirmTitle")}</DialogTitle>
            <DialogDescription>{t("deleteConfirmDesc")}</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDeleteIds(null)}>{t("cancel")}</Button>
            <Button variant="destructive" onClick={() => void confirmDelete()}>{t("delete")}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-right text-sm">{value}</dd>
    </div>
  );
}

function StatusPill({ status }: { status: string }) {
  const map: Record<string, string> = { CLEARED: "bg-foreground", PENDING: "bg-chart-3", RECONCILED: "bg-chart-2" };
  const label = status === "CLEARED" ? "Cleared" : status === "PENDING" ? "Uncleared" : "Reconciled";
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <span className={cn("h-1.5 w-1.5 rounded-full", map[status])} />
      {label}
    </span>
  );
}

function FilterSelect({ value, onChange, placeholder, options }: { value: string; onChange: (v: string) => void; placeholder: string; options: { value: string; label: string; iconKey?: string }[] }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="h-9 w-auto min-w-[132px] shrink-0 gap-1.5 whitespace-nowrap">
        <Filter className="h-3.5 w-3.5 shrink-0" />
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">All {placeholder}s</SelectItem>
        {options.map((o) => {
          const Icon = o.iconKey ? getCategoryIcon({ icon: o.iconKey, name: o.label }) : null;
          return (
            <SelectItem key={o.value} value={o.value}>
              <span className="flex items-center gap-2">
                {Icon && <Icon size={16} className="shrink-0 text-foreground" strokeWidth={1.75} />}
                {o.label}
              </span>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}

export { Badge };
