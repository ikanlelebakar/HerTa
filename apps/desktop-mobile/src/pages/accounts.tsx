import { useMemo, useState } from "react";
import {
  Landmark,
  Smartphone,
  Wallet as WalletIcon,
  Shield,
  ShieldCheck,
  CreditCard,
  TrendingUp,
  Plus,
  Check,
  Percent,
  Briefcase,
} from "lucide-react";
import { useCurrencyFormat } from "@/lib/currency-format";
import { useHerTa } from "@/lib/store";
import { useLedgerBalances } from "@/lib/queries";
import { useT } from "@/lib/i18n";
import { EmptyState } from "@/components/empty-state";
import { FormattedCurrency } from "@/components/formatted-currency";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { AddAccountDialog } from "@/components/accounts/add-account-dialog";

const iconByKey: Record<string, typeof Landmark> = {
  landmark: Landmark,
  wallet: WalletIcon,
  shield: ShieldCheck,
  card: CreditCard,
  trending: TrendingUp,
  percent: Percent,
  briefcase: Briefcase,
};

const iconFor = (wallet: { typeId: string; icon?: string }) => {
  if (wallet.icon && iconByKey[wallet.icon]) return iconByKey[wallet.icon];
  switch (wallet.typeId) {
    case "wt-bank":
      return Landmark;
    case "wt-ewallet":
      return Smartphone;
    case "wt-cash":
      return WalletIcon;
    case "wt-credit-card":
      return CreditCard;
    case "wt-broker":
    case "wt-mutual-fund":
      return TrendingUp;
    case "wt-loan":
      return Shield;
    default:
      return WalletIcon;
  }
};

export function AccountsPage() {
  const { formatCurrency } = useCurrencyFormat();
  const t = useT();
  const locale = useHerTa((s) => s.locale);
  const { wallets, walletTypes, transactions } = useHerTa();
  const balances = useLedgerBalances().data;
  const archiveWallet = useHerTa((s) => s.archiveWallet);
  const [selected, setSelected] = useState("");
  const [isAddAccountOpen, setAddAccountOpen] = useState(false);

  const groups = useMemo(() => {
    const active = wallets.filter((w) => !w.archived);
    const names = ["Cash & Bank", "E-Wallets", "Emergency Fund", "Credit Cards", "Investment Cash", "Loans & Debt", "Other Assets"];
    const rowsFor = (name: string) =>
      active.filter((w) => {
        if (w.group) return w.group === name;
        switch (name) {
          case "Cash & Bank":
            return ["wt-bank", "wt-cash", "wt-ewallet"].includes(w.typeId) && !w.isEmergencyFund;
          case "Emergency Fund":
            return w.isEmergencyFund === true;
          case "Credit Cards":
            return w.typeId === "wt-credit-card";
          case "Investment Cash":
            return ["wt-broker", "wt-mutual-fund"].includes(w.typeId);
          case "Loans & Debt":
            return w.typeId === "wt-loan";
          default:
            return false;
        }
      });
    return names.map((name) => {
      const rows = rowsFor(name);
      return { name, rows, total: rows.reduce((sum, w) => sum + (balances[w.id]?.balance ?? w.initialBalance), 0) };
    });
  }, [wallets, balances]);

  const sel = wallets.find((w) => w.id === selected) ?? wallets.find((w) => !w.archived);
  const cleared = sel ? balances[sel.id]?.cleared ?? sel.initialBalance : 0;
  const uncleared = sel ? balances[sel.id]?.uncleared ?? 0 : 0;
  const linked = transactions.filter((t) => t.walletId === sel?.id).slice(0, 4);

  return (
    <div className="grid w-full min-w-0 grid-cols-1 gap-5 p-6 xl:grid-cols-[minmax(0,1fr)_360px] 2xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="flex min-w-0 flex-col gap-4">
        {wallets.length === 0 ? (
          <Card>
            <EmptyState title={t("emptyWallets")} />
          </Card>
        ) : null}
        {groups.map((g) => (
          <Card key={g.name} className="overflow-hidden">
            <div className="flex items-center justify-between border-b border-border bg-muted/50 px-5 py-2.5">
              <span className="text-sm font-semibold">{g.name}</span>
              <span className="text-xs text-muted-foreground">
                Total: <FormattedCurrency amount={g.total} notation="compact" />
              </span>
            </div>
            {g.rows.map((w) => {
              const Icon = iconFor(w);
              const isCard = w.typeId === "wt-credit-card";
              const balance = balances[w.id]?.balance ?? w.initialBalance;
              const used = isCard ? Math.abs(balance) / (w.creditLimit || 1) : 0;
              return (
                <button
                  key={w.id}
                  onClick={() => setSelected(w.id)}
                  className="flex w-full items-center justify-between border-b border-border/60 px-5 py-3.5 text-left last:border-0 hover:bg-muted/40"
                >
                  <span className="flex items-center gap-3">
                    <span className="flex h-8 w-8 items-center justify-center rounded-md bg-muted">
                      <Icon className="h-4 w-4" strokeWidth={1.75} />
                    </span>
                    <span>
                      <span className="block text-sm font-medium">{w.name}</span>
                      {w.isEmergencyFund ? (
                        <span className="mt-0.5 inline-flex items-center gap-1 font-mono text-[9px] uppercase tracking-wide text-muted-foreground">
                          <Shield className="h-2.5 w-2.5" /> Emergency Fund
                        </span>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">
                          {isCard ? `Statement · Due ${w.statementDueDay ?? 28}` : "Cleared · Synced 2 min ago"}
                        </span>
                      )}
                    </span>
                  </span>
                  <span className="text-right">
                    <FormattedCurrency amount={balance} className="block text-sm font-semibold" />
                    {isCard && (
                      <span className="mt-1 flex flex-col items-end gap-1">
                        <Progress value={used * 100} className="w-16" />
                        <span className="text-[10px] text-muted-foreground">
                          <FormattedCurrency amount={Math.abs(balance)} notation="compact" /> / <FormattedCurrency amount={w.creditLimit ?? 0} notation="compact" /> · Due {w.statementDueDay ?? 28} · Reserved
                        </span>
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </Card>
        ))}

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" className="shrink-0 whitespace-nowrap">
            <Check className="h-4 w-4" /> Reconcile Account
          </Button>
          <Button className="shrink-0 whitespace-nowrap" onClick={() => setAddAccountOpen(true)}>
            <Plus className="h-4 w-4" /> Add Account
          </Button>
          <span className="ml-auto font-mono text-[11px] text-muted-foreground">
            {wallets.filter((w) => !w.archived).length} active · {walletTypes.length} types
          </span>
        </div>
      </div>

      <Card className="h-fit px-5 py-5">
        <h3 className="text-base font-semibold">Account Inspector & Reconciliation</h3>
        {sel && (
          <>
            <div className="mt-1 text-xs text-muted-foreground">
              {sel.name} · {new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-US", { month: "long", year: "numeric" }).format(new Date())}
            </div>
            <dl className="mt-4 space-y-4 text-sm">
              <div className="flex justify-between">
                <dt className="text-xs text-muted-foreground">Cleared Balance</dt>
                <dd className="num whitespace-nowrap">{formatCurrency(cleared, { locale })}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-xs text-muted-foreground">Uncleared (pending)</dt>
                <dd className="num whitespace-nowrap">{formatCurrency(uncleared, { locale })}</dd>
              </div>
              <div className="flex justify-between border-t border-border pt-4 font-medium">
                <dt className="text-xs text-muted-foreground">Statement Balance</dt>
                <dd className="num whitespace-nowrap">{formatCurrency(cleared + uncleared, { locale })}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-xs text-muted-foreground">Difference</dt>
                <dd>
                  <Badge variant="strong">{formatCurrency(0, { locale })} — Matched</Badge>
                </dd>
              </div>
            </dl>
            <Button className="mt-4 w-full" onClick={() => void archiveWallet(sel.id).catch(() => undefined)}>
              Finish Reconciliation
            </Button>
            <div className="mt-4 border-t border-border pt-3">
              <div className="label-mono">Recent linked activity</div>
              <div className="mt-2 space-y-2">
                {linked.map((t) => (
                  <div key={t.id} className="flex items-center justify-between text-xs">
                    <span className="truncate">{t.payee}</span>
                    <span className="num whitespace-nowrap">{formatCurrency(t.type === "INCOME" ? t.amount : -t.amount, { locale, showSign: true })}</span>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </Card>
      <AddAccountDialog open={isAddAccountOpen} onOpenChange={setAddAccountOpen} />
    </div>
  );
}
