import { useEffect, useState } from "react";
import type { AccountGroup, CurrencyCode } from "@herta/core-engine";
import { useHerTa } from "@/lib/store";
import { useCurrencyFormat } from "@/lib/currency-format";
import { useT } from "@/lib/i18n";
import { resolveValidationError } from "@/lib/validation-errors";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export const ACCOUNT_GROUPS: AccountGroup[] = [
  "Cash & Bank",
  "E-Wallets",
  "Emergency Fund",
  "Credit Cards",
  "Investment Cash",
  "Loans & Debt",
  "Other Assets",
];

const ZBB_BY_GROUP: Record<AccountGroup, boolean> = {
  "Cash & Bank": true,
  "E-Wallets": true,
  "Emergency Fund": true,
  "Credit Cards": true,
  "Investment Cash": false,
  "Loans & Debt": false,
  "Other Assets": false,
};

export function AddAccountDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const addAccount = useHerTa((s) => s.addAccount);
  const t = useT();
  const isMultiCurrencyEnabled = useHerTa((s) => s.isMultiCurrencyEnabled);
  const enabledCurrencies = useHerTa((s) => s.enabledCurrencies);
  const { formatNative } = useCurrencyFormat();

  const currencies: CurrencyCode[] = isMultiCurrencyEnabled
    ? ["IDR", ...enabledCurrencies.filter((code) => code !== "IDR")]
    : ["IDR"];

  const [name, setName] = useState("");
  const [group, setGroup] = useState<AccountGroup>("Cash & Bank");
  const [currency, setCurrency] = useState<CurrencyCode>("IDR");
  const [openingBalance, setOpeningBalance] = useState("0");
  const [creditLimit, setCreditLimit] = useState("");
  const [statementDueDay, setStatementDueDay] = useState("28");
  const [includeInZbb, setIncludeInZbb] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName("");
    setGroup("Cash & Bank");
    setCurrency("IDR");
    setOpeningBalance("0");
    setCreditLimit("");
    setStatementDueDay("28");
    setIncludeInZbb(true);
    setError(null);
  }, [open]);

  useEffect(() => {
    if (!currencies.includes(currency)) setCurrency("IDR");
  }, [currencies, currency]);

  const balance = Number(openingBalance) || 0;
  const limit = Number(creditLimit) || 0;
  const dueDay = Math.min(31, Math.max(1, Number(statementDueDay) || 1));
  const isCard = group === "Credit Cards";
  const valid = name.trim().length > 0 && balance >= 0 && (!isCard || limit > 0);

  const save = async () => {
    if (!valid) return;
    setError(null);
    try {
      await addAccount({
        name,
        group,
        currency,
        openingBalance: balance,
        creditLimit: isCard ? limit : undefined,
        statementDueDay: isCard ? dueDay : undefined,
        includeInZbb,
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
          <DialogTitle>Add Account</DialogTitle>
          <DialogDescription>New accounts are kept in session memory only.</DialogDescription>
        </DialogHeader>

        <FormError message={error} />

        <div className="space-y-4">
          <div className="space-y-1.5">
            <div className="text-xs text-muted-foreground">Account Name</div>
            <Input aria-label="Account Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Krom Bank, BRI BritAma, or GoPay" />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">Account Group / Type</div>
              <Select
                value={group}
                onValueChange={(value) => {
                  const next = value as AccountGroup;
                  setGroup(next);
                  setIncludeInZbb(ZBB_BY_GROUP[next]);
                }}
              >
                <SelectTrigger aria-label="Account Group / Type"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {ACCOUNT_GROUPS.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">Currency</div>
              <Select value={currency} onValueChange={(value) => setCurrency(value as CurrencyCode)}>
                <SelectTrigger aria-label="Currency"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {currencies.map((code) => <SelectItem key={code} value={code}>{code}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs text-muted-foreground">Opening Balance</div>
            <Input
              value={openingBalance}
              onChange={(e) => setOpeningBalance(e.target.value.replace(/[^\d.-]/g, ""))}
              inputMode="decimal"
              className="num text-right"
            />
            <div className="num text-[11px] text-muted-foreground">Preview: {formatNative(balance, currency)}</div>
          </div>

          {isCard && (
            <div className="grid grid-cols-2 gap-3 rounded-md border border-border bg-muted/40 p-3">
              <div className="space-y-1.5">
                <div className="text-xs text-muted-foreground">Credit Limit</div>
                <Input aria-label="Credit Limit" value={creditLimit} onChange={(e) => setCreditLimit(e.target.value.replace(/\D/g, ""))} inputMode="numeric" className="num text-right" />
              </div>
              <div className="space-y-1.5">
                <div className="text-xs text-muted-foreground">Statement Due Day</div>
                <Input type="number" min={1} max={31} value={statementDueDay} onChange={(e) => setStatementDueDay(e.target.value)} className="num text-right" />
              </div>
            </div>
          )}

          <div className="flex items-center justify-between rounded-md border border-border px-3 py-2.5">
            <div>
              <div className="text-sm">Include in ZBB Budget</div>
              <div className="text-[11px] text-muted-foreground">Count this account in envelope planning.</div>
            </div>
            <Switch checked={includeInZbb} onCheckedChange={setIncludeInZbb} aria-label="Include in ZBB Budget" />
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button disabled={!valid} onClick={() => void save()}>Save Account</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
