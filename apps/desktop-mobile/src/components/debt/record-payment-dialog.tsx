import { useEffect, useMemo, useState } from "react";
import { accrue } from "@herta/core-engine";
import { useHerTa } from "@/lib/store";
import { useCurrencyFormat } from "@/lib/currency-format";
import { useT } from "@/lib/i18n";
import { resolveValidationError } from "@/lib/validation-errors";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/** Installment entry: cash out of a ZBB wallet, split into principal / interest / fee. */
export function RecordDebtPaymentDialog({
  open,
  onOpenChange,
  debtWalletId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  debtWalletId?: string;
}) {
  const t = useT();
  const postDebtPayment = useHerTa((s) => s.postDebtPayment);
  const allWallets = useHerTa((s) => s.wallets);
  const categories = useHerTa((s) => s.categories);
  const { formatCurrency } = useCurrencyFormat();

  const wallets = useMemo(() => allWallets.filter((w) => !w.archived), [allWallets]);
  const cashWallets = wallets.filter((w) => w.includeInZbb);
  const debtWallets = wallets.filter((w) => w.typeId === "wt-credit-card" || w.typeId === "wt-loan");

  const [fromWalletId, setFromWalletId] = useState("");
  const [toWalletId, setToWalletId] = useState(debtWalletId ?? "");
  const [total, setTotal] = useState("");
  const [principal, setPrincipal] = useState("");
  const [interest, setInterest] = useState("");
  const [fee, setFee] = useState("");
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setTotal("");
    setPrincipal("");
    setInterest("");
    setFee("");
    setDate(new Date().toISOString().slice(0, 10));
    setToWalletId(debtWalletId ?? debtWallets[0]?.id ?? "");
    setFromWalletId(cashWallets[0]?.id ?? "");
  }, [open, debtWalletId]);

  const debt = useHerTa((s) => s.debts.find((d) => d.walletId === toWalletId));
  const parsedTotal = Math.round(Number(total) || 0);
  const parts = [principal, interest, fee].map((v) => Math.round(Number(v) || 0));
  const sum = parts.reduce((s, v) => s + v, 0);
  const valid = parsedTotal > 0 && fromWalletId !== "" && toWalletId !== "" && sum === parsedTotal;

  const suggestSplit = () => {
    const estimatedInterest = debt ? accrue(debt, debt.principal ?? 0) : 0;
    const capped = Math.min(estimatedInterest, parsedTotal);
    setInterest(String(capped));
    setFee("0");
    setPrincipal(String(parsedTotal - capped));
    setError(null);
  };

  const save = async () => {
    if (!valid) return;
    try {
      await postDebtPayment({
        id: "",
        date,
        fromWalletId,
        toWalletId,
        principal: parts[0],
        interest: parts[1],
        fee: parts[2],
        categoryId: categories.find((c) => c.cashflowClass === "DEBT_SERVICE" && !c.isSystemManaged)?.id,
        payee: debt?.name ?? "Debt payment",
      });
      onOpenChange(false);
    } catch (e) {
      setError(resolveValidationError(e, t));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("debtPayment")}</DialogTitle>
          <DialogDescription>{t("debtPaymentTotal")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <FormError message={error} />

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">{t("walletLabel")}</div>
              <Select value={fromWalletId || undefined} onValueChange={(v) => { setFromWalletId(v); setError(null); }}>
                <SelectTrigger><SelectValue placeholder={t("walletLabel")} /></SelectTrigger>
                <SelectContent>
                  {cashWallets.map((w) => <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">{t("loan")}</div>
              <Select value={toWalletId || undefined} onValueChange={(v) => { setToWalletId(v); setError(null); }}>
                <SelectTrigger><SelectValue placeholder={t("loan")} /></SelectTrigger>
                <SelectContent>
                  {debtWallets.map((w) => <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs text-muted-foreground">{t("debtPaymentTotal")}</div>
            <Input
              value={total}
              onChange={(e) => { setTotal(e.target.value.replace(/[^\d]/g, "")); setError(null); }}
              inputMode="numeric"
              placeholder="0"
              className="num text-right"
            />
            <Button size="sm" variant="outline" disabled={parsedTotal <= 0} onClick={suggestSplit}>
              {t("debtPaymentSuggest")}
            </Button>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">{t("debtPaymentPrincipal")}</div>
              <Input value={principal} onChange={(e) => { setPrincipal(e.target.value.replace(/[^\d]/g, "")); setError(null); }} inputMode="numeric" className="num text-right" />
            </div>
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">{t("debtPaymentInterest")}</div>
              <Input value={interest} onChange={(e) => { setInterest(e.target.value.replace(/[^\d]/g, "")); setError(null); }} inputMode="numeric" className="num text-right" />
            </div>
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">{t("debtPaymentFee")}</div>
              <Input value={fee} onChange={(e) => { setFee(e.target.value.replace(/[^\d]/g, "")); setError(null); }} inputMode="numeric" className="num text-right" />
            </div>
          </div>
          <div className="num text-[11px] text-muted-foreground">
            {formatCurrency(sum)} / {formatCurrency(parsedTotal)}
          </div>

          <div className="space-y-1.5">
            <div className="text-xs text-muted-foreground">{t("month")}</div>
            <input
              type="date"
              value={date}
              onChange={(e) => { setDate(e.target.value); setError(null); }}
              className="w-[170px] bg-transparent font-mono text-sm outline-none"
            />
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
