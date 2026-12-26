import { Fragment, useMemo, useState } from "react";
import { ArrowLeftRight, ChevronDown, ChevronRight, X, Sparkles } from "lucide-react";
import { formatMonth, addMonths, CC_BILL_CATEGORY_ID } from "@herta/core-engine";
import { useCurrencyFormat } from "@/lib/currency-format";
import { useHerTa } from "@/lib/store";
import { useT } from "@/lib/i18n";
import { EmptyState } from "@/components/empty-state";
import { FormError } from "@/components/form-error";
import { resolveValidationError } from "@/lib/validation-errors";
import { MoveMoneyDialog } from "@/components/budget/move-money-dialog";
import { getCategoryIcon } from "@/lib/category-icons";
import { useBudgetMonth } from "@/lib/queries";
import { FormattedCurrency } from "@/components/formatted-currency";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";

export function BudgetPage() {
  const { formatCurrency } = useCurrencyFormat();
  const t = useT();
  const locale = useHerTa((s) => s.locale);
  const activeMonth = useHerTa((s) => s.activeMonth);
  const setActiveMonth = useHerTa((s) => s.setActiveMonth);
  const setAssigned = useHerTa((s) => s.setAssigned);
  const autoAssign = useHerTa((s) => s.autoAssign);
  const { categoryGroups, categories, transactions, wallets } = useHerTa();
  const budget = useBudgetMonth(activeMonth);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTo, setMoveTo] = useState<string | undefined>(undefined);
  const [assignError, setAssignError] = useState<string | null>(null);

  const envelopes = budget.data?.envelopes ?? [];
  const hasCcAccounts = wallets.some((w) => !w.archived && w.typeId === "wt-credit-card");
  const ccBill = hasCcAccounts ? budget.data?.ccBill : undefined;

  const byGroup = useMemo(
    () =>
      categoryGroups
        .filter((g) => !["INCOME", "SYSTEM"].includes(g.kind))
        .map((g) => ({ group: g, rows: envelopes.filter((e) => categories.find((c) => c.id === e.categoryId)?.groupId === g.id) }))
        .filter((g) => g.rows.length > 0),
    [categoryGroups, envelopes, categories],
  );

  const selectedEnvelope = envelopes.find((e) => e.categoryId === selected) ?? (selected === ccBill?.categoryId ? ccBill : null);
  const selectedActivity = useMemo(
    () =>
      transactions
        .filter((t) => t.date.startsWith(`${activeMonth}-`) && (t.categoryId === selected || t.splits?.some((s) => s.categoryId === selected)))
        .slice(0, 3),
    [transactions, activeMonth, selected],
  );

  const moveDialog = budget.data ? (
    <MoveMoneyDialog
      open={moveOpen}
      onOpenChange={(next) => { setMoveOpen(next); if (!next) setMoveTo(undefined); }}
      month={activeMonth}
      computed={budget.data}
      categories={categories}
      initialTo={moveTo}
    />
  ) : null;

  const toggleGroup = (id: string) =>
    setCollapsed((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <div className={cn("grid w-full min-w-0 gap-5 p-6", selectedEnvelope ? "grid-cols-1 xl:grid-cols-[minmax(0,1fr)_360px]" : "grid-cols-1")}>
      <div className="flex min-w-0 flex-col gap-5">
        {/* Ready to Assign banner */}
        <Card className="px-5 py-5 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="label-mono">Ready to Assign</div>
              <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
                <FormattedCurrency amount={budget.data?.readyToAssign ?? 0} notation="compact" className="text-[28px] font-medium leading-none tracking-tight sm:text-[32px]" />
                <Badge variant="soft" className="shrink-0 whitespace-nowrap">ZBB · {formatMonth(activeMonth, locale).split(" ")[0]}</Badge>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" className="shrink-0 whitespace-nowrap" onClick={() => autoAssign(activeMonth).catch((err) => setAssignError(resolveValidationError(err, t)))}>
                <Sparkles className="h-4 w-4 shrink-0" /> Auto-Assign
              </Button>
              <Button className="shrink-0 whitespace-nowrap" onClick={() => setMoveOpen(true)}>
                <ArrowLeftRight className="h-4 w-4 shrink-0" /> {t("moveMoney")}
              </Button>
            </div>
          </div>
          {budget.data!.uncoveredOverspending > 0 && (
            <div className="mt-3 border-t border-border pt-3 text-xs text-muted-foreground">
              Uncovered overspending: <FormattedCurrency amount={budget.data!.uncoveredOverspending} notation="compact" className="font-semibold text-foreground" />
            </div>
          )}
        </Card>

        {/* Month selector */}
        <div className="flex items-center gap-1 rounded-md bg-muted p-1" style={{ width: "fit-content" }}>
          <button className="cursor-pointer px-3 py-1 text-sm text-muted-foreground hover:text-foreground" onClick={() => setActiveMonth(addMonths(activeMonth, -1))}>
            ‹
          </button>
          <span className="num px-3 py-1 text-sm font-medium">{formatMonth(activeMonth, locale)}</span>
          <button className="cursor-pointer px-3 py-1 text-sm text-muted-foreground hover:text-foreground" onClick={() => setActiveMonth(addMonths(activeMonth, 1))}>
            ›
          </button>
        </div>

        <FormError message={assignError} />

        {/* Envelope table */}
        <Card className="overflow-hidden" data-budget-table-card>
          <div className="w-full overflow-x-auto">
            <table className="w-full min-w-[680px] text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/60 text-left">
                  <th className="label-mono whitespace-nowrap px-5 py-3 font-medium">Category / Envelope</th>
                  <th className="label-mono whitespace-nowrap px-3 py-3 text-right font-medium">Assigned</th>
                  <th className="label-mono whitespace-nowrap px-3 py-3 text-right font-medium">Activity</th>
                  <th className="label-mono whitespace-nowrap px-3 py-3 text-right font-medium">Available</th>
                  <th className="label-mono whitespace-nowrap px-5 py-3 font-medium">Target Progress</th>
                </tr>
              </thead>
              <tbody>
                {budget.data?.envelopes.length === 0 ? (
                  <tr>
                    <td colSpan={5}>
                      <EmptyState title={t("emptyEnvelopes")} />
                    </td>
                  </tr>
                ) : null}
                {byGroup.map(({ group, rows }) => {
                  const total = (key: "assigned" | "activity" | "available") => rows.reduce((sum, e) => sum + e[key], 0);
                  return (
                  <Fragment key={group.id}>
                    <tr className="cursor-pointer border-b border-border/60" onClick={() => toggleGroup(group.id)}>
                      <td colSpan={5} className="px-5 py-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <button className="flex items-center gap-1.5 text-sm font-semibold">
                            {collapsed.has(group.id) ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                            {group.name}
                            <span className="text-xs font-normal text-muted-foreground">{rows.length} envelopes</span>
                          </button>
                          <span className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                            <span>Assigned <FormattedCurrency amount={total("assigned")} notation="compact" /></span>
                            <span>Activity <FormattedCurrency amount={total("activity")} notation="compact" /></span>
                            <span>Available <FormattedCurrency amount={total("available")} notation="compact" /></span>
                          </span>
                        </div>
                      </td>
                    </tr>
                    {!collapsed.has(group.id) &&
                      rows.map((e) => {
                        const c = categories.find((x) => x.id === e.categoryId)!;
                        const Icon = getCategoryIcon(c);
                        const target = c.monthlyTarget || 1;
                        const pct = Math.min(100, Math.round((Math.max(0, e.assigned + Math.min(0, e.activity)) / target) * 100));
                        return (
                          <tr
                            key={e.categoryId}
                            onClick={() => setSelected(e.categoryId)}
                            className={cn("cursor-pointer border-b border-border/60 last:border-0 hover:bg-muted/40", selected === e.categoryId && "bg-muted/60")}
                          >
                            <td className="px-5 py-3">
                              <span className="flex items-center gap-2 pl-4 font-medium">
                                <Icon size={16} className="shrink-0 text-foreground" strokeWidth={1.75} />
                                {c.label ?? c.name}
                              </span>
                            </td>
                            <td className="px-3 py-3 text-right">
                              {editing === e.categoryId ? (
                                <input
                                  autoFocus
                                  className="num w-32 rounded border border-ring bg-background px-2 py-1 text-right text-sm outline-none"
                                  defaultValue={e.assigned}
                                  onBlur={(ev) => {
                                    setAssigned(activeMonth, e.categoryId, Number(ev.target.value.replace(/\D/g, "")) || 0)
                                      .catch((err) => setAssignError(resolveValidationError(err, t)));
                                    setEditing(null);
                                  }}
                                  onKeyDown={(ev) => ev.key === "Enter" && (ev.target as HTMLInputElement).blur()}
                                />
                              ) : (
                                <button
                                  className="num cursor-pointer whitespace-nowrap rounded px-2 py-0.5 hover:bg-muted"
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    setEditing(e.categoryId);
                                  }}
                                >
                                  {formatCurrency(e.assigned, { locale })}
                                </button>
                              )}
                            </td>
                            <td className="num whitespace-nowrap px-3 py-3 text-right text-muted-foreground">{formatCurrency(e.activity, { locale })}</td>
                            <td className="px-3 py-3 text-right">
                              <button
                                className={cn("num cursor-pointer whitespace-nowrap rounded px-2 py-0.5 font-medium hover:bg-muted", e.available < 0 && "font-bold")}
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  setMoveTo(e.categoryId);
                                  setMoveOpen(true);
                                }}
                                title={t("moveMoney")}
                              >
                                {formatCurrency(e.available, { locale })}
                              </button>
                            </td>
                            <td className="px-5 py-3">
                              <div className="flex items-center gap-2">
                                <Progress value={pct} tone={e.available < 0 ? "solid" : pct > 80 ? "muted" : "solid"} className="w-28" />
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                  </Fragment>
                  );
                })}

                <tr className="border-t-2 border-border">
                  <td colSpan={5} className="px-5 py-2.5">
                    <span className="text-sm font-semibold">Credit Card Payments</span>
                  </td>
                </tr>
                {ccBill && (
                  <tr onClick={() => setSelected(ccBill.categoryId)} className={cn("cursor-pointer hover:bg-muted/40", selected === ccBill.categoryId && "bg-muted/60")}>
                    <td className="px-5 py-3">
                      <span className="flex items-center gap-2 pl-4">
                        <span className="font-medium">{categories.find((c) => c.id === ccBill.categoryId)?.label ?? categories.find((c) => c.id === ccBill.categoryId)?.name ?? CC_BILL_CATEGORY_ID}</span>
                        <Badge variant="solid">Auto</Badge>
                      </span>
                    </td>
                    <td className="num whitespace-nowrap px-3 py-3 text-right">{formatCurrency(ccBill.assigned, { locale })}</td>
                    <td className="num whitespace-nowrap px-3 py-3 text-right text-muted-foreground">{formatCurrency(ccBill.activity, { locale })}</td>
                    <td className="px-3 py-3 text-right">
                      <button
                        className="num cursor-pointer whitespace-nowrap rounded px-2 py-0.5 font-medium hover:bg-muted"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setMoveTo(ccBill.categoryId);
                          setMoveOpen(true);
                        }}
                        title={t("moveMoney")}
                      >
                        {formatCurrency(ccBill.available, { locale, showSign: true })}
                      </button>
                    </td>
                    <td className="px-5 py-3">
                      <Progress value={100} className="w-28" />
                    </td>
                  </tr>
                )}
                {!ccBill ? (
                  <tr>
                    <td colSpan={5} className="px-5 py-3 pl-9 text-xs text-muted-foreground">
                      {t("noCcAccounts")} — {t("noCcAccountsHint")}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      {/* Inspector */}
      {selectedEnvelope ? (
        <Card className="relative h-fit px-5 py-5">
          <button className="absolute right-4 top-4 cursor-pointer text-muted-foreground hover:text-foreground" onClick={() => setSelected(null)}>
            <X className="h-4 w-4" />
          </button>
          <h3 className="text-base font-semibold">{categories.find((c) => c.id === selectedEnvelope.categoryId)?.label ?? "Credit Card Bill"}</h3>
          <div className="mt-3 grid grid-cols-3 gap-2">
            <div>
              <div className="label-mono">Assigned</div>
              <FormattedCurrency amount={selectedEnvelope.assigned} notation="compact" className="mt-1 text-sm font-medium" />
            </div>
            <div>
              <div className="label-mono">Activity</div>
              <FormattedCurrency amount={selectedEnvelope.activity} notation="compact" className="mt-1 text-sm font-medium" />
            </div>
            <div>
              <div className="label-mono">Available</div>
              <FormattedCurrency amount={selectedEnvelope.available} notation="compact" className="mt-1 text-sm font-medium" />
            </div>
          </div>

          {selected === ccBill?.categoryId ? (
            <div className="mt-5 border-t border-border pt-4">
              <div className="label-mono">Automatic Reservation</div>
              <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                Every expense charged to BCA Visa Platinum immediately moves its funds from the spending envelope into this bill
                envelope, so the cash is reserved until the statement is paid.
              </p>
              <div className="num mt-3 flex items-center justify-between text-sm">
                <span className="text-muted-foreground">Reserved this month</span>
                <FormattedCurrency amount={selectedEnvelope.ccReserved} notation="compact" showSign className="font-semibold" />
              </div>
            </div>
          ) : (
            <>
              <div className="mt-5 border-t border-border pt-4">
                <div className="label-mono">Rollover Rule</div>
                <div className="mt-2 grid w-full grid-cols-2 gap-1 rounded-md bg-muted p-1">
                  <button className={cn("cursor-pointer whitespace-nowrap rounded-sm py-1.5 text-center text-xs font-medium", categories.find((c) => c.id === selectedEnvelope.categoryId)?.rollover ? "bg-primary text-primary-foreground" : "text-muted-foreground")} onClick={() => toggleRollover(selectedEnvelope.categoryId, true)}>
                    Carry over
                  </button>
                  <button className={cn("cursor-pointer whitespace-nowrap rounded-sm py-1.5 text-center text-xs font-medium", !categories.find((c) => c.id === selectedEnvelope.categoryId)?.rollover ? "bg-primary text-primary-foreground" : "text-muted-foreground")} onClick={() => toggleRollover(selectedEnvelope.categoryId, false)}>
                    Reset
                  </button>
                </div>
              </div>
              <div className="mt-5 border-t border-border pt-4">
                <div className="label-mono">Recent Activity</div>
                <div className="mt-3 space-y-3">
                  {selectedActivity.map((t) => (
                    <div key={t.id} className="flex items-center justify-between">
                      <div>
                        <div className="text-sm font-medium">{t.payee}</div>
                        <div className="text-xs text-muted-foreground">
                          {new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-US", { day: "numeric", month: "short" }).format(new Date(t.date))}
                        </div>
                      </div>
                      <span className="num whitespace-nowrap text-sm">{formatCurrency(-t.amount, { locale })}</span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </Card>
      ) : null}
      {moveDialog}
    </div>
  );

  function toggleRollover(categoryId: string, on: boolean) {
    const cat = categories.find((c) => c.id === categoryId);
    if (!cat || cat.rollover === on) return;
    void useHerTa.getState().setRollover(categoryId, on);
  }
}
