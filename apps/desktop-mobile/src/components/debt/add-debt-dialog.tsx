import { useEffect, useState } from "react";
import type { InterestCompounding } from "@herta/core-engine";
import { useHerTa } from "@/lib/store";
import { useCurrencyFormat } from "@/lib/currency-format";
import { useT } from "@/lib/i18n";
import { resolveValidationError } from "@/lib/validation-errors";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const COMPOUNDING: InterestCompounding[] = ["MONTHLY", "DAILY", "FLAT"];

/** Register a liability wallet plus its debt profile in one flow. */
export function AddDebtDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  const addWallet = useHerTa((s) => s.addWallet);
  const addDebt = useHerTa((s) => s.addDebt);
  const { formatNative } = useCurrencyFormat();

  const [name, setName] = useState("");
  const [principal, setPrincipal] = useState("");
  const [apr, setApr] = useState("");
  const [minimum, setMinimum] = useState("");
  const [compounding, setCompounding] = useState<InterestCompounding>("MONTHLY");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName("");
    setPrincipal("");
    setApr("");
    setMinimum("");
    setCompounding("MONTHLY");
    setError(null);
  }, [open]);

  const parsedPrincipal = Math.round(Number(principal) || 0);
  const parsedMinimum = Math.round(Number(minimum) || 0);
  const valid = name.trim().length > 0 && parsedPrincipal > 0 && parsedMinimum > 0;

  const save = async () => {
    if (!valid) return;
    try {
      const walletId = `wal-${Date.now()}`;
      // Liability wallet carries the owed amount as a negative balance.
      await addWallet({
        typeId: "wt-loan",
        name: name.trim(),
        currency: "IDR",
        institution: name.trim().split(" ")[0] || "Other",
        initialBalance: -parsedPrincipal,
        openingBalance: -parsedPrincipal,
        includeInZbb: false,
        group: "Loans & Debt",
        icon: "percent",
      });
      await addDebt({
        id: "",
        walletId,
        name: name.trim(),
        principal: parsedPrincipal,
        principalInitial: parsedPrincipal,
        apr: Number(apr) || 0,
        interestRateApr: Number(apr) || 0,
        minimumPayment: parsedMinimum,
        dueDay: 1,
        dueDayOfMonth: 1,
        debtType: "AMORTIZING_LOAN",
        interestCompounding: compounding,
        isIncludedInPlanner: true,
      } as never);
      onOpenChange(false);
    } catch (e) {
      setError(resolveValidationError(e, t));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("addDebt")}</DialogTitle>
          <DialogDescription>{t("emptyDebts")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <FormError message={error} />

          <div className="space-y-1.5">
            <div className="text-xs text-muted-foreground">{t("loan")}</div>
            <Input value={name} onChange={(e) => { setName(e.target.value); setError(null); }} placeholder="e.g. KPR — Top-up" />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">{t("balance")}</div>
              <Input value={principal} onChange={(e) => { setPrincipal(e.target.value.replace(/[^\d]/g, "")); setError(null); }} inputMode="numeric" className="num text-right" />
              <div className="num text-[11px] text-muted-foreground">{formatNative(parsedPrincipal, "IDR")}</div>
            </div>
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">{t("rate")} (%)</div>
              <Input value={apr} onChange={(e) => { setApr(e.target.value.replace(/[^\d.]/g, "")); setError(null); }} inputMode="decimal" className="num text-right" />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">{t("minPayment")}</div>
              <Input value={minimum} onChange={(e) => { setMinimum(e.target.value.replace(/[^\d]/g, "")); setError(null); }} inputMode="numeric" className="num text-right" />
            </div>
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">Compounding</div>
              <Select value={compounding} onValueChange={(v) => setCompounding(v as InterestCompounding)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {COMPOUNDING.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>{t("cancel")}</Button>
            <Button disabled={!valid} onClick={() => void save()}>{t("save")}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
