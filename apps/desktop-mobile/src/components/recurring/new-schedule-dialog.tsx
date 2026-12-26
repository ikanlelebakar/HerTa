import { useEffect, useMemo, useState } from "react";
import type { RecurringTemplate, TransactionType } from "@herta/core-engine";
import { useHerTa } from "@/lib/store";
import { useCurrencyFormat } from "@/lib/currency-format";
import { useT } from "@/lib/i18n";
import { resolveValidationError } from "@/lib/validation-errors";
import { FormError } from "@/components/form-error";
import { DEMO_TODAY, FREQUENCIES, monthsForFrequency, type ScheduleFrequency } from "@/lib/recurring";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type Draft = {
  type: "EXPENSE" | "INCOME";
  name: string;
  amount: string;
  frequency: ScheduleFrequency;
  nextDue: string;
  walletId: string;
  categoryId: string;
  autoPost: boolean;
};

const emptyDraft = (walletId: string): Draft => ({
  type: "EXPENSE",
  name: "",
  amount: "",
  frequency: "monthly",
  nextDue: DEMO_TODAY,
  walletId,
  categoryId: "",
  autoPost: false,
});

export function NewScheduleDialog({
  open,
  onOpenChange,
  editing,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editing?: RecurringTemplate | null;
}) {
  const categories = useHerTa((s) => s.categories);
  const allWallets = useHerTa((s) => s.wallets);
  const addRecurring = useHerTa((s) => s.addRecurring);
  const updateRecurring = useHerTa((s) => s.updateRecurring);
  const { formatCurrency } = useCurrencyFormat();
  const t = useT();

  const wallets = useMemo(() => allWallets.filter((w) => !w.archived), [allWallets]);
  const incomeId = categories.find((c) => c.cashflowClass === "INCOME")?.id ?? "";
  const [draft, setDraft] = useState<Draft>(() => emptyDraft(wallets[0]?.id ?? ""));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setDraft(
      editing
        ? {
            type: (editing.type === "INCOME" ? "INCOME" : "EXPENSE") as Draft["type"],
            name: editing.name,
            amount: String(editing.amount),
            frequency: (editing.frequency as ScheduleFrequency | undefined) ?? "monthly",
            nextDue: editing.nextDue,
            walletId: editing.walletId,
            categoryId: editing.categoryId ?? incomeId,
            autoPost: editing.autoPost,
          }
        : emptyDraft(wallets[0]?.id ?? ""),
    );
  }, [open, editing, incomeId, wallets]);

  const setType = (type: Draft["type"]) =>
    setDraft((prev) => ({ ...prev, type, categoryId: type === "INCOME" ? incomeId : prev.categoryId }));
  const effectiveCategoryId = draft.type === "INCOME" ? incomeId : draft.categoryId;
  const valid = draft.name.trim().length > 0 && Number(draft.amount) > 0 && Boolean(draft.nextDue) && Boolean(draft.walletId) && Boolean(effectiveCategoryId);

  const save = async () => {
    if (!valid) return;
    setError(null);
    const payload = {
      name: draft.name.trim(),
      payee: draft.name.trim(),
      amount: Number(draft.amount),
      categoryId: effectiveCategoryId,
      walletId: draft.walletId,
      type: draft.type as TransactionType,
      frequency: draft.frequency,
      everyMonths: monthsForFrequency(draft.frequency),
      nextDue: draft.nextDue,
      autoPost: draft.autoPost,
    };
    try {
      if (editing) await updateRecurring(editing.id, payload);
      else await addRecurring(payload);
      onOpenChange(false);
    } catch (e) {
      setError(resolveValidationError(e, t));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit Schedule" : "New Schedule"}</DialogTitle>
          <DialogDescription>Recurring entries stay in session memory until persistence is added.</DialogDescription>
        </DialogHeader>

        <FormError message={error} />

        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-1 rounded-md bg-muted p-1">
            {(["EXPENSE", "INCOME"] as const).map((type) => (
              <button
                key={type}
                type="button"
                onClick={() => setType(type)}
                className={cn(
                  "cursor-pointer rounded-sm py-1.5 text-sm font-medium",
                  draft.type === type ? "bg-primary text-primary-foreground" : "text-muted-foreground",
                )}
              >
                {type === "EXPENSE" ? "Expense" : "Income"}
              </button>
            ))}
          </div>

          <div className="space-y-1.5">
            <div className="text-xs text-muted-foreground">Name / Merchant</div>
            <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. Spotify Duo or Monthly Rent" />
          </div>

          <div className="space-y-1.5">
            <div className="text-xs text-muted-foreground">Amount (IDR)</div>
            <Input
              value={draft.amount}
              onChange={(e) => setDraft({ ...draft, amount: e.target.value.replace(/[^\d.]/g, "") })}
              inputMode="decimal"
              placeholder="0"
              className="num text-right"
            />
            <div className="num text-[11px] text-muted-foreground">Preview: {formatCurrency(Number(draft.amount) || 0)}</div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">Frequency</div>
              <Select value={draft.frequency} onValueChange={(frequency) => setDraft({ ...draft, frequency: frequency as ScheduleFrequency })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {FREQUENCIES.map((f) => <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">Next Due Date</div>
              <Input type="date" value={draft.nextDue} onChange={(e) => setDraft({ ...draft, nextDue: e.target.value })} className="num" />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs text-muted-foreground">Account</div>
            <Select value={draft.walletId} onValueChange={(walletId) => setDraft({ ...draft, walletId })}>
              <SelectTrigger><SelectValue placeholder="Select account" /></SelectTrigger>
              <SelectContent>
                {wallets.map((w) => <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs text-muted-foreground">Envelope (Category)</div>
            <Select value={effectiveCategoryId} onValueChange={(categoryId) => setDraft({ ...draft, categoryId })} disabled={draft.type === "INCOME"}>
              <SelectTrigger><SelectValue placeholder="Select envelope" /></SelectTrigger>
              <SelectContent>
                {categories.map((c) => <SelectItem key={c.id} value={c.id}>{c.label ?? c.name}</SelectItem>)}
              </SelectContent>
            </Select>
            {draft.type === "INCOME" && <div className="text-[11px] text-muted-foreground">Income schedules post to Ready to Assign.</div>}
          </div>

          <div className="flex items-center justify-between rounded-md border border-border px-3 py-2.5">
            <div>
              <div className="text-sm">Auto-Post</div>
              <div className="text-[11px] text-muted-foreground">Post automatically on the due date.</div>
            </div>
            <Switch checked={draft.autoPost} onCheckedChange={(autoPost) => setDraft({ ...draft, autoPost })} aria-label="Auto-Post" />
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button disabled={!valid} onClick={() => void save()}>{editing ? "Save Changes" : "Save Schedule"}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
