import { useState } from "react";
import { Repeat, Plus, Pencil, Trash2 } from "lucide-react";
import type { RecurringTemplate } from "@herta/core-engine";
import { useCurrencyFormat } from "@/lib/currency-format";
import { useHerTa } from "@/lib/store";
import { useT } from "@/lib/i18n";
import { resolveValidationError } from "@/lib/validation-errors";
import { FormError } from "@/components/form-error";
import { EmptyState } from "@/components/empty-state";
import {
  DEMO_TODAY,
  FREQUENCIES,
  formatDueDate,
  isUpcoming,
  monthlyFactor,
  scheduleFrequency,
} from "@/lib/recurring";
import { FormattedCurrency } from "@/components/formatted-currency";
import { NewScheduleDialog } from "@/components/recurring/new-schedule-dialog";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

export function RecurringPage() {
  const { formatCurrency } = useCurrencyFormat();
  const t = useT();
  const locale = useHerTa((s) => s.locale);
  const { recurring, wallets, categories } = useHerTa();
  const post = useHerTa((s) => s.postRecurring);
  const skip = useHerTa((s) => s.skipRecurring);
  const toggleAuto = useHerTa((s) => s.toggleRecurringAuto);
  const deleteRecurring = useHerTa((s) => s.deleteRecurring);
  const [view, setView] = useState<"list" | "calendar">("list");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<RecurringTemplate | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const runAction = (fn: () => Promise<void>) => {
    fn().catch((e) => setActionError(resolveValidationError(e, t)));
  };

  const expenses = recurring.filter((r) => r.type === "EXPENSE");
  const income = recurring.filter((r) => r.type === "INCOME");
  const upcoming = expenses.filter((r) => isUpcoming(r.nextDue));
  const monthlyBills = expenses.reduce((sum, r) => sum + r.amount * monthlyFactor(scheduleFrequency(r)), 0);
  const next7 = upcoming.reduce((sum, r) => sum + r.amount, 0);
  const scheduledIncome = income.reduce((sum, r) => sum + r.amount * monthlyFactor(scheduleFrequency(r)), 0);

  const openNew = () => {
    setEditing(null);
    setDialogOpen(true);
  };
  const openEdit = (rule: RecurringTemplate) => {
    setEditing(rule);
    setDialogOpen(true);
  };

  return (
    <div className="flex flex-col gap-4 p-6">
      <div className="flex items-center gap-1 rounded-md bg-muted p-1" style={{ width: "fit-content" }}>
        <button onClick={() => setView("list")} className={cn("cursor-pointer rounded-sm px-3 py-1.5 text-sm font-medium", view === "list" ? "bg-primary text-primary-foreground" : "text-muted-foreground")}>
          List View
        </button>
        <button onClick={() => setView("calendar")} className={cn("cursor-pointer rounded-sm px-3 py-1.5 text-sm font-medium", view === "calendar" ? "bg-primary text-primary-foreground" : "text-muted-foreground")}>
          Calendar View
        </button>
      </div>

      <div className="@container">
        <div className="grid grid-cols-1 gap-4 @sm:grid-cols-3">
          <Card className="px-5 py-4">
            <div className="label-mono">Total Monthly Bills</div>
            <FormattedCurrency amount={monthlyBills} notation="compact" className="mt-2 text-2xl font-medium" />
            <div className="mt-1 text-xs text-muted-foreground">{expenses.length} schedules</div>
          </Card>
          <Card className="px-5 py-4">
            <div className="label-mono">Upcoming (next 7 days)</div>
            <FormattedCurrency amount={next7} notation="compact" className="mt-2 text-2xl font-medium" />
            <div className="mt-1 text-xs text-muted-foreground">{upcoming.length} due</div>
          </Card>
          <Card className="px-5 py-4">
            <div className="label-mono">Scheduled Income</div>
            <FormattedCurrency amount={scheduledIncome} notation="compact" className="mt-2 text-2xl font-medium" />
            <div className="mt-1 text-xs text-muted-foreground">{income.length} sources</div>
          </Card>
        </div>
      </div>

      {view === "list" ? (
        <Card className="overflow-hidden">
          <FormError message={actionError} className="m-3" />
          <div className="w-full overflow-x-auto">
            <table className="w-full min-w-[820px] text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/60 text-left">
                  <th className="label-mono whitespace-nowrap px-5 py-3 font-medium">Name / Merchant</th>
                  <th className="label-mono whitespace-nowrap px-3 py-3 font-medium">Frequency</th>
                  <th className="label-mono whitespace-nowrap px-3 py-3 font-medium">Next Due</th>
                  <th className="label-mono whitespace-nowrap px-3 py-3 font-medium">Account</th>
                  <th className="label-mono whitespace-nowrap px-3 py-3 font-medium">Envelope</th>
                  <th className="label-mono whitespace-nowrap px-3 py-3 text-right font-medium">Amount</th>
                  <th className="label-mono whitespace-nowrap px-3 py-3 text-center font-medium">Auto-Post</th>
                  <th className="label-mono whitespace-nowrap px-5 py-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {recurring.length === 0 ? (
                  <tr>
                    <td colSpan={8}>
                      <EmptyState title={t("emptyRecurring")} />
                    </td>
                  </tr>
                ) : null}
                {recurring.map((r) => (
                  <tr key={r.id} className="border-b border-border/60 last:border-0">
                    <td className="px-5 py-3">
                      <span className="flex items-center gap-2 font-medium">
                        <Repeat className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        {r.name}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-muted-foreground">{FREQUENCIES.find((f) => f.value === scheduleFrequency(r))?.label ?? "Monthly"}</td>
                    <td className="num whitespace-nowrap px-3 py-3">{formatDueDate(r.nextDue, locale)}</td>
                    <td className="whitespace-nowrap px-3 py-3 text-muted-foreground">{wallets.find((w) => w.id === r.walletId)?.name}</td>
                    <td className="whitespace-nowrap px-3 py-3 text-muted-foreground">{categories.find((c) => c.id === r.categoryId)?.label}</td>
                    <td className="num whitespace-nowrap px-3 py-3 text-right font-medium">{formatCurrency(r.amount, { locale })}</td>
                    <td className="px-3 py-3 text-center">
                      <Switch checked={r.autoPost} onCheckedChange={() => toggleAuto(r.id)} aria-label={`Auto-Post ${r.name}`} />
                    </td>
                    <td className="px-5 py-3">
                      <div className="flex justify-end gap-1.5">
                        <Button size="sm" className="shrink-0 whitespace-nowrap" onClick={() => runAction(() => post(r.id))}>Post Now</Button>
                        <Button size="sm" variant="outline" className="shrink-0 whitespace-nowrap" onClick={() => runAction(() => skip(r.id))}>Skip</Button>
                        <Button size="sm" variant="outline" className="shrink-0" aria-label={`Edit ${r.name}`} onClick={() => openEdit(r)}>
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button size="sm" variant="outline" className="shrink-0" aria-label={`Delete ${r.name}`} onClick={() => deleteRecurring(r.id)}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : (
        <Card className="p-5">
          <div className="label-mono mb-3">Due dates · {formatDueDate(DEMO_TODAY, locale)} onward</div>
          <div className="w-full overflow-x-auto">
            <div className="grid min-w-[640px] grid-cols-7 gap-2">
            {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => {
              const due = recurring.filter((r) => Number(r.nextDue.slice(8, 10)) === day);
              return (
                <div key={day} className="min-h-[74px] rounded-md border border-border p-1.5">
                  <div className="num text-[10px] text-muted-foreground">{day}</div>
                  {due.map((r) => (
                    <div key={r.id} className="mt-1 truncate rounded bg-muted px-1.5 py-0.5 text-[10px]" title={`${r.name} · ${formatCurrency(r.amount, { notation: "compact", locale })}`}>
                      {r.name}
                    </div>
                  ))}
                </div>
              );
            })}
            </div>
          </div>
        </Card>
      )}

      <div>
        <Button variant="outline" onClick={openNew}>
          <Plus className="h-4 w-4" /> New Schedule
        </Button>
      </div>

      <NewScheduleDialog open={dialogOpen} onOpenChange={setDialogOpen} editing={editing} />
    </div>
  );
}
