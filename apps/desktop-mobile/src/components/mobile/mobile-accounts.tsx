import { useState } from "react";
import { Plus } from "lucide-react";
import { useHerTa } from "@/lib/store";
import { useLedgerBalances, usePayoff } from "@/lib/queries";
import { FormattedCurrency } from "@/components/formatted-currency";
import { AddAccountDialog } from "@/components/accounts/add-account-dialog";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";

export function groupMobileWallets<
  T extends {
    id: string;
    name: string;
    typeId: string;
    group?: string;
    archived?: boolean;
    isEmergencyFund?: boolean;
  },
>(wallets: T[]) {
  const activeWallets = wallets.filter((w) => !w.archived);
  return {
    cash: activeWallets.filter((w) =>
      w.group
        ? w.group === "Cash & Bank" || w.group === "E-Wallets" || w.group === "Other Assets"
        : ["wt-bank", "wt-cash", "wt-ewallet"].includes(w.typeId) && !w.isEmergencyFund,
    ),
    emergency: activeWallets.filter((w) =>
      w.group ? w.group === "Emergency Fund" : Boolean(w.isEmergencyFund),
    ),
    credit: activeWallets.filter((w) =>
      w.group ? w.group === "Credit Cards" : w.typeId === "wt-credit-card",
    ),
    investmentCash: activeWallets.filter((w) =>
      w.group ? w.group === "Investment Cash" : ["wt-broker", "wt-mutual-fund"].includes(w.typeId),
    ),
    loans: activeWallets.filter((w) =>
      w.group ? w.group === "Loans & Debt" : w.typeId === "wt-loan",
    ),
  };
}

export function MobileAccounts() {
  const [addOpen, setAddOpen] = useState(false);
  const { wallets, debts, payoffPlan } = useHerTa();
  const balances = useLedgerBalances().data;
  const balanceOf = (w: { id: string; initialBalance: number }) => balances[w.id]?.balance ?? w.initialBalance;
  const payoff = usePayoff();
  const { cash, emergency, credit, investmentCash, loans } = groupMobileWallets(wallets);

  const totalDebt = debts.reduce((s, d) => s + d.principal, 0);
  const initialDebt = debts.reduce((s, d) => s + (d.principalInitial ?? d.principal), 0);
  const paidPct = initialDebt > 0 ? Math.max(0, Math.round(((initialDebt - totalDebt) / initialDebt) * 100)) : 0;

  return (
    <div className="space-y-3 pt-1">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">Accounts & Debt</h1>
        <Button variant="outline" size="sm" onClick={() => setAddOpen(true)} aria-label="Add Account">
          <Plus className="h-4 w-4" /> Add
        </Button>
      </div>
      <AddAccountDialog open={addOpen} onOpenChange={setAddOpen} />

      <GroupCard title="Cash" total={cash.reduce((s, w) => s + balanceOf(w), 0)} rows={cash.map((w) => ({ name: w.name, value: balanceOf(w) }))}  />
      <GroupCard title="Emergency Fund" total={emergency.reduce((s, w) => s + balanceOf(w), 0)} rows={emergency.map((w) => ({ name: w.name, value: balanceOf(w) }))}  />
      <GroupCard title="Credit Cards" total={credit.reduce((s, w) => s + balanceOf(w), 0)} rows={credit.map((w) => ({ name: w.name, value: balanceOf(w) }))}  />

      <div className="rounded-lg border border-border bg-card px-4 py-4">
        <div className="flex items-start justify-between">
          <div>
            <div className="text-sm font-semibold">Debt Payoff Progress</div>
            <div className="mt-0.5 grid grid-cols-2 gap-6">
              <div>
                <div className="label-mono mt-2">Remaining</div>
                <FormattedCurrency amount={totalDebt} notation="compact" className="text-sm font-semibold" />
              </div>
              <div>
                <div className="label-mono mt-2">Debt-Free</div>
                <div className="num text-sm font-semibold">{payoff.data?.result.payoffDate}</div>
              </div>
            </div>
          </div>
          <Badge variant="solid">{payoffPlan.strategy}</Badge>
        </div>
        <Progress value={paidPct} className="mt-3 h-2" />
        <div className="mt-1.5 text-[11px] text-muted-foreground">
          {paidPct}% paid · Extra <FormattedCurrency amount={payoffPlan.extraMonthlyBudget} notation="compact" /> / month
        </div>
      </div>

      {investmentCash.length > 0 && (
        <GroupCard title="Investments Cash" total={investmentCash.reduce((s, w) => s + balanceOf(w), 0)} rows={investmentCash.map((w) => ({ id: w.id, name: w.name, value: balanceOf(w) }))} />
      )}
      {loans.length > 0 && (
        <GroupCard title="Loans & Debt" total={loans.reduce((s, w) => s + balanceOf(w), 0)} rows={loans.map((w) => ({ id: w.id, name: w.name, value: balanceOf(w) }))} />
      )}
    </div>
  );
}

function GroupCard({ title, total, rows }: { title: string; total: number; rows: { id?: string; name: string; value: number }[] }) {
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex items-center justify-between border-b border-border bg-muted/50 px-4 py-2.5">
        <span className="text-sm font-semibold">{title}</span>
        <FormattedCurrency amount={total} className="text-xs text-muted-foreground" />
      </div>
      {rows.map((r) => (
        <div key={r.id ?? r.name} className="flex items-center justify-between border-b border-border/60 px-4 py-3 last:border-0">
          <span className="text-sm">{r.name}</span>
          <FormattedCurrency amount={r.value} className="text-sm" />
        </div>
      ))}
    </div>
  );
}
