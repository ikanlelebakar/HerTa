import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Command } from "cmdk";
import { Plus, Sparkles, Target, HeartPulse, Landmark, Settings, ArrowRight } from "lucide-react";
import { useHerTa } from "@/lib/store";
import { useCurrencyFormat } from "@/lib/currency-format";
import { useSearchTransactions, useBudgetMonth } from "@/lib/queries";
import { openNewTransactionWith } from "@/components/new-transaction-modal";

let setOpenExternal: ((v: boolean) => void) | null = null;

export function openCommandPalette() {
  setOpenExternal?.(true);
}

export function CommandPaletteHost() {
  const { formatCurrency } = useCurrencyFormat();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const navigate = useNavigate();
  const locale = useHerTa((s) => s.locale);
  const transactions = useSearchTransactions(query);
  const autoAssign = useHerTa((s) => s.autoAssign);
  const activeMonth = useHerTa((s) => s.activeMonth);
  const budget = useBudgetMonth(activeMonth);

  useEffect(() => {
    setOpenExternal = setOpen;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      setOpenExternal = null;
    };
  }, []);

  const run = (fn: () => void) => {
    setOpen(false);
    setQuery("");
    fn();
  };

  const amount = Number(query.replace(/\D/g, ""));
  const quickAmount = Number.isFinite(amount) && amount > 0 ? amount : 0;

  return (
    <Command.Dialog
      open={open}
      onOpenChange={setOpen}
      label="Command Palette"
      shouldFilter={false}
      className="fixed inset-0 z-[70] flex items-start justify-center bg-foreground/25 pt-[22vh]"
    >
      <div className="w-[560px] overflow-hidden rounded-xl border border-border bg-card shadow-2xl">
        <Command.Input
          value={query}
          onValueChange={setQuery}
          placeholder="Search or type an amount…"
          className="h-12 w-full border-b border-border bg-transparent px-4 text-sm outline-none placeholder:text-muted-foreground"
        />
        <Command.List className="max-h-[320px] overflow-y-auto p-2">
          <Command.Empty className="px-3 py-6 text-center text-sm text-muted-foreground">No results.</Command.Empty>

          <Command.Group heading="Quick Actions" className="[&_[cmdk-group-heading]]:label-mono [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5">
            <Item
              icon={Plus}
              label={quickAmount > 0
                ? `New Transaction — ${formatCurrency(quickAmount, { locale })}`
                : "New Transaction — type an amount"}
              onSelect={() =>
                run(() =>
                  openNewTransactionWith({
                    payee: query || "",
                    amount: quickAmount,
                  }),
                )
              }
              kbd="↵"
            />
            <Item icon={Sparkles} label={`Auto-Assign Ready Funds (${formatCurrency(budget.data?.readyToAssign ?? 0, { notation: "compact", locale })})`} onSelect={() => run(() => autoAssign(activeMonth))} />
          </Command.Group>

          <Command.Group heading="Navigation" className="[&_[cmdk-group-heading]]:label-mono [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5">
            {[
              { label: "Go to Dashboard", to: "/", icon: ArrowRight },
              { label: "Go to Budget", to: "/budget", icon: ArrowRight },
              { label: "Go to Debt Planner", to: "/debt-planner", icon: Target },
              { label: "Go to Health Check-up", to: "/health", icon: HeartPulse },
              { label: "Go to Accounts", to: "/accounts", icon: Landmark },
              { label: "Go to Settings", to: "/settings", icon: Settings },
            ].map((n) => (
              <Item key={n.to} icon={n.icon} label={n.label} onSelect={() => run(() => navigate(n.to))} />
            ))}
          </Command.Group>

          {query && transactions.length > 0 && (
            <Command.Group heading="Transactions" className="[&_[cmdk-group-heading]]:label-mono [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5">
              {transactions.map((t) => (
                <Item
                  key={t.id}
                  icon={ArrowRight}
                  label={`${t.payee} · ${formatCurrency(t.amount, { locale })}`}
                  onSelect={() => run(() => navigate("/transactions"))}
                />
              ))}
            </Command.Group>
          )}
        </Command.List>
      </div>
    </Command.Dialog>
  );
}

function Item({ icon: Icon, label, onSelect, kbd }: { icon: typeof Plus; label: string; onSelect: () => void; kbd?: string }) {
  return (
    <Command.Item
      onSelect={onSelect}
      className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-2 text-sm aria-selected:bg-muted"
    >
      <Icon className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {kbd && <kbd className="rounded border border-border px-1.5 font-mono text-[10px] text-muted-foreground">{kbd}</kbd>}
    </Command.Item>
  );
}
