import { useEffect, useMemo, useState } from "react";
import type { BudgetMonthComputed, CashflowClass } from "@herta/core-engine";
import { useHerTa } from "@/lib/store";
import { useCurrencyFormat } from "@/lib/currency-format";
import { useT } from "@/lib/i18n";
import { resolveValidationError } from "@/lib/validation-errors";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export interface MoveMoneyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  month: string;
  computed: BudgetMonthComputed;
  categories: { id: string; label?: string; name: string; cashflowClass?: CashflowClass }[];
  initialFrom?: string;
  initialTo?: string;
}

/** Envelope-to-envelope and Ready-to-Assign transfers for the active month. */
export function MoveMoneyDialog({ open, onOpenChange, month, computed, categories, initialFrom, initialTo }: MoveMoneyDialogProps) {
  const t = useT();
  const moveMoney = useHerTa((s) => s.moveMoney);
  const { formatCurrency, formatNative } = useCurrencyFormat();
  const [from, setFrom] = useState(initialFrom ?? "rta");
  const [to, setTo] = useState(initialTo ?? "");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);

  const envelopes = useMemo(() => [...computed.envelopes, computed.ccBill], [computed]);
  const envelopeById = new Map(envelopes.map((e) => [e.categoryId, e]));
  const labelOf = (id: string) => categories.find((c) => c.id === id)?.label ?? categories.find((c) => c.id === id)?.name ?? id;
  const isIncome = (id: string) => categories.find((c) => c.id === id)?.cashflowClass === "INCOME";

  const sourceOptions = useMemo(() => [
    { value: "rta", label: t("moveMoneyReadyToAssign"), available: computed.readyToAssign },
    ...envelopes.filter((e) => e.available > 0).map((e) => ({ value: e.categoryId, label: labelOf(e.categoryId), available: e.available })),
  ], [computed.readyToAssign, envelopes, categories]);

  const destinationOptions = useMemo(() => envelopes
    .filter((e) => !isIncome(e.categoryId))
    .map((e) => ({
      value: e.categoryId,
      label: labelOf(e.categoryId),
      available: e.available,
      overspent: e.available < 0,
    })), [envelopes, categories]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setAmount("");
    const defaultFrom = initialFrom && sourceOptions.some((o) => o.value === initialFrom) ? initialFrom : "rta";
    const preferredTo = initialTo && destinationOptions.some((o) => o.value === initialTo) ? initialTo : "";
    const defaultTo = preferredTo && preferredTo !== defaultFrom
      ? preferredTo
      : destinationOptions.find((o) => o.value !== defaultFrom)?.value ?? "";
    setFrom(defaultFrom);
    setTo(defaultTo);
  }, [open, initialFrom, initialTo, sourceOptions, destinationOptions]);

  const sourceAvailable = sourceOptions.find((o) => o.value === from)?.available ?? 0;
  const destination = envelopeById.get(to);
  const parsed = Math.round(Number(amount) || 0);
  const valid = parsed > 0 && from !== to && sourceAvailable >= parsed;

  const save = async () => {
    if (!valid) return;
    try {
      await moveMoney(month, from, to, parsed);
      onOpenChange(false);
    } catch (e) {
      setError(resolveValidationError(e, t));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("moveMoney")}</DialogTitle>
          <DialogDescription>{month}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <FormError message={error} />

          <div className="space-y-1.5">
            <div className="text-xs text-muted-foreground">{t("moveMoneyFrom")}</div>
            <Select value={from} onValueChange={(v) => { setFrom(v); setError(null); }}>
              <SelectTrigger aria-label="From"><SelectValue /></SelectTrigger>
              <SelectContent>
                {sourceOptions.map((o) => (
                  <SelectItem key={o.value} value={o.value} disabled={o.available <= 0 && o.value !== "rta"}>
                    <span className="flex items-center justify-between gap-4">
                      <span className="truncate">{o.label}</span>
                      <span className="num text-muted-foreground">{formatCurrency(o.available)}</span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="num text-[11px] text-muted-foreground">{t("moveMoneyFrom")}: {formatCurrency(sourceAvailable)}</div>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs text-muted-foreground">{t("moveMoneyTo")}</div>
            <Select value={to || undefined} onValueChange={(v) => { setTo(v); setError(null); }}>
              <SelectTrigger aria-label="To"><SelectValue placeholder={t("envelopeLabel")} /></SelectTrigger>
              <SelectContent>
                {destinationOptions.map((o) => (
                  <SelectItem key={o.value} value={o.value} disabled={o.value === from}>
                    <span className="flex items-center justify-between gap-4">
                      <span className="truncate">{o.label}{o.overspent ? " ·!" : ""}</span>
                      <span className={cn("num", o.overspent ? "font-semibold text-foreground" : "text-muted-foreground")}>{formatCurrency(o.available)}</span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs text-muted-foreground">{t("moveMoneyAmount")}</div>
            <Input
              aria-label="Amount"
              value={amount}
              onChange={(e) => { setAmount(e.target.value.replace(/[^\d]/g, "")); setError(null); }}
              inputMode="numeric"
              placeholder="0"
              className="num text-right"
            />
            <div className="flex items-center justify-between">
              <div className="num text-[11px] text-muted-foreground">{formatNative(parsed, "IDR")}</div>
              {destination && destination.available < 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setAmount(String(Math.min(-destination.available, Math.max(0, sourceAvailable))))}
                >
                  {t("moveMoneyCover")}
                </Button>
              )}
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>{t("cancel")}</Button>
            <Button disabled={!valid} onClick={() => void save()}>{t("moveMoneyDone")}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
