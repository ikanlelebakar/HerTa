import { useEffect, useMemo, useState } from "react";
import { X, Plus, ScanLine } from "lucide-react";
import { useHerTa } from "@/lib/store";
import {
  isCrossPoolTransfer,
  orderTransferEnvelopes,
  pickTransferEnvelope,
  type CurrencyCode,
  type Transaction,
  type TransactionType,
} from "@herta/core-engine";
import { useCurrencyFormat } from "@/lib/currency-format";
import { useT } from "@/lib/i18n";
import { matchRule } from "@/lib/rules";
import { getCategoryIcon } from "@/lib/category-icons";
import { resolveValidationError } from "@/lib/validation-errors";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { Slider } from "@/components/ui/slider";
import { MAX_AMOUNT, amountToSlider, formatAmountInput, heroFontClass, sanitizeAmount, sliderToAmount } from "@/lib/amount-input";

type Prefill = { payee?: string; amount?: number };

let opener: ((p?: Prefill) => void) | null = null;
let editOpener: ((t: Transaction) => void) | null = null;

export function openNewTransaction() {
  opener?.();
}

export function openNewTransactionWith(p: Prefill) {
  opener?.(p);
}

/** Reopen the modal pre-filled with an existing transaction; commits via replaceTransaction. */
export function openEditTransaction(t: Transaction) {
  editOpener?.(t);
}

const TYPES: { key: TransactionType; label: string }[] = [
  { key: "EXPENSE", label: "Expense" },
  { key: "INCOME", label: "Income" },
  { key: "TRANSFER", label: "Transfer" },
];

export function NewTransactionHost() {
  const { formatCurrency, formatNative, exchangeRates } = useCurrencyFormat();
  const t = useT();
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [prefill, setPrefill] = useState<Prefill>({});
  const [type, setType] = useState<TransactionType>("EXPENSE");
  const [amount, setAmount] = useState(0);
  const [payee, setPayee] = useState("");
  const [walletId, setWalletId] = useState("");
  const [toWalletId, setToWalletId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [splits, setSplits] = useState<{ id: string; categoryId: string; amount: number }[]>([]);
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [currency, setCurrency] = useState<CurrencyCode>("IDR");
  const isMultiCurrencyEnabled = useHerTa((s) => s.isMultiCurrencyEnabled);
  const enabledCurrencies = useHerTa((s) => s.enabledCurrencies);
  const locale = useHerTa((s) => s.locale);
  const add = useHerTa((s) => s.addTransaction);
  const update = useHerTa((s) => s.updateTransaction);
  const allWallets = useHerTa((s) => s.wallets);
  const wallets = useMemo(() => allWallets.filter((w) => !w.archived), [allWallets]);
  const walletTypes = useHerTa((s) => s.walletTypes);
  const groups = useHerTa((s) => s.categoryGroups);
  const categories = useHerTa((s) => s.categories);
  const rules = useHerTa((s) => s.rules);

  const categoriesFor = (kind: TransactionType) =>
    kind === "TRANSFER"
      ? orderTransferEnvelopes(categories)
      : categories.filter((c) => !c.isArchived && !c.archived && (kind === "INCOME" ? c.cashflowClass === "INCOME" : c.cashflowClass !== "INCOME"));
  const categoryOptions = useMemo(
    () => categoriesFor(type).map((c) => ({ value: c.id, label: c.label ?? c.name, iconKey: c.icon, group: groups.find((g) => g.id === c.groupId)?.name })),
    [categories, groups, type],
  );
  const fromWallet = useMemo(() => wallets.find((w) => w.id === walletId), [wallets, walletId]);
  const toWallet = useMemo(() => wallets.find((w) => w.id === toWalletId), [wallets, toWalletId]);
  const crossPoolTransfer = type === "TRANSFER" && isCrossPoolTransfer(fromWallet, toWallet);

  useEffect(() => {
    opener = (p) => {
      setEditingId(null);
      setError(null);
      setPrefill(p ?? {});
      setAmount(sanitizeAmount(String(p?.amount ?? 0)));
      setPayee(p?.payee ?? "");
      const suggested = matchRule(p?.payee ?? "", useHerTa.getState().rules);
      if (suggested && categoriesFor("EXPENSE").some((c) => c.id === suggested.categoryId)) setCategoryId(suggested.categoryId);
      setType("EXPENSE");
      setSplits([]);
      setWalletId("");
      setToWalletId("");
      setDate(new Date().toISOString().slice(0, 10));
      setOpen(true);
    };
    editOpener = (tx: Transaction) => {
      setEditingId(tx.id);
      setError(null);
      setType(tx.type);
      setAmount(tx.nativeAmount ?? tx.amount);
      setPayee(tx.payee ?? "");
      setWalletId(tx.walletId);
      setToWalletId(tx.toWalletId ?? "");
      setCategoryId(tx.categoryId ?? "");
      setSplits(tx.splits?.map((line) => ({ ...line })) ?? []);
      setDate(tx.date);
      setCurrency(tx.currency ?? "IDR");
      setOpen(true);
    };
    return () => {
      opener = null;
      editOpener = null;
    };
  }, []);

  const activeCurrencies: CurrencyCode[] = isMultiCurrencyEnabled
    ? ["IDR", ...enabledCurrencies.filter((code) => code !== "IDR")]
    : ["IDR"];

  useEffect(() => {
    if (!activeCurrencies.includes(currency)) setCurrency("IDR");
  }, [activeCurrencies, currency]);

  // Same-account guard: changing Account never leaves Account === To Account.
  const selectFromWallet = (nextId: string) => {
    setWalletId(nextId);
    if (nextId === toWalletId) setToWalletId("");
  };

  // Sync transfer envelope: pre-select Saving/Investment on cross-pool, clear on intra-pool.
  useEffect(() => {
    if (type !== "TRANSFER") return;
    if (crossPoolTransfer) {
      const validIds = new Set(orderTransferEnvelopes(categories).map((c) => c.id));
      if (!categoryId || !validIds.has(categoryId)) {
        setCategoryId(pickTransferEnvelope(categories)?.id ?? "");
      }
    } else if (categoryId !== "") {
      setCategoryId("");
    }
  }, [type, crossPoolTransfer, categories, categoryId]);

  const splitTotal = splits.reduce((s, l) => s + l.amount, 0);
  const remainder = Math.max(0, Math.min(MAX_AMOUNT, amount - splitTotal));
  const valid = amount > 0 && walletId !== ""
    && (type === "TRANSFER"
      ? toWalletId !== "" && toWalletId !== walletId && (!crossPoolTransfer || categoryOptions.some((o) => o.value === categoryId))
      : categoryOptions.some((o) => o.value === categoryId));

  const isCreditWallet = fromWallet != null
    && walletTypes.find((wt) => wt.id === fromWallet.typeId)?.accountingNature === "LIABILITY";

  // Any edit clears stale inline feedback.
  useEffect(() => {
    setError(null);
  }, [amount, walletId, toWalletId, categoryId, date, type, splits.length]);

  function switchType(next: TransactionType) {
    const matches = (id: string) => categoriesFor(next).some((c) => c.id === id);
    if (next === "TRANSFER") {
      if (!isCrossPoolTransfer(fromWallet, toWallet)) setCategoryId("");
      else if (!matches(categoryId)) setCategoryId(pickTransferEnvelope(categories)?.id ?? "");
    } else if (!matches(categoryId)) {
      setCategoryId("");
    }
    setSplits(next === "EXPENSE" ? splits.filter((l) => matches(l.categoryId)) : []);
    setType(next);
  }

  async function save(andAnother: boolean) {
    if (!valid) return;
    const draft = {
      date,
      type,
      status: "CLEARED" as const,
      payee: payee || (type === "TRANSFER" ? "Transfer" : "Untitled"),
      walletId,
      toWalletId: type === "TRANSFER" ? toWalletId : undefined,
      amount,
      currency,
      categoryId: type === "TRANSFER" ? (crossPoolTransfer ? categoryId : undefined) : categoryId,
      splits: splits.length
        ? [...splits, ...(remainder > 0 ? [{ id: `sp-${Date.now()}`, categoryId, amount: remainder }] : [])]
        : undefined,
    };
    try {
      if (editingId) {
        await update(editingId, draft);
      } else {
        await add(draft);
      }
    } catch (e) {
      setError(resolveValidationError(e, t));
      return;
    }
    if (andAnother && !editingId) {
      setAmount(0);
      setPayee("");
      setSplits([]);
    } else {
      setOpen(false);
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/25 p-4">
      <div className="relative z-50 max-h-[90vh] w-full max-w-[520px] overflow-y-auto rounded-xl border border-border bg-card p-6 shadow-2xl">
        <div className="flex items-start justify-between">
          <h2 className="text-base font-semibold">{editingId ? t("editTransaction") : t("newTransaction")}</h2>
          <button className="cursor-pointer text-muted-foreground hover:text-foreground" onClick={() => setOpen(false)}>
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && <div className="mt-3"><FormError message={error} /></div>}

        <div className="mt-4 grid grid-cols-3 gap-1 rounded-md bg-muted p-1">
          {TYPES.map((tb) => (
            <button
              key={tb.key}
              onClick={() => switchType(tb.key)}
              className={cn(
                "cursor-pointer rounded-sm py-1.5 text-sm font-medium transition-colors",
                type === tb.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {tb.label}
            </button>
          ))}
        </div>

        <div className="mt-6 text-center">
          <div className={cn("flex items-center justify-center gap-1 font-mono font-medium tabular-nums tracking-tight", heroFontClass(amount))}>
            <span>{type === "INCOME" ? "+" : "-"}</span>
            <input
              autoFocus
              value={amount ? formatAmountInput(amount) : ""}
              onChange={(e) => setAmount(sanitizeAmount(e.target.value))}
              placeholder="0"
              className="w-full max-w-full min-w-0 overflow-hidden bg-transparent text-center outline-none placeholder:text-muted-foreground"
              inputMode="numeric"
              aria-label="Amount"
            />
          </div>
          {amount >= 1_000_000 && <div className="mt-1 font-mono text-[10px] text-muted-foreground">≈ {formatCurrency(amount, { notation: "compact", locale })}</div>}
          <Slider
            className="mx-auto mt-3 w-full max-w-[320px]"
            min={0}
            max={1000}
            step={1}
            value={[amountToSlider(amount)]}
            onValueChange={([v]) => setAmount(sliderToAmount(v))}
            aria-label="Quick adjust amount"
          />
          {activeCurrencies.length > 1 && (
            <div className="mt-2 flex items-center justify-center gap-2 text-xs">
              {activeCurrencies.map((code) => (
                <button
                  key={code}
                  onClick={() => setCurrency(code)}
                  className={cn(
                    "cursor-pointer rounded px-2 py-0.5 font-mono text-[10px]",
                    currency === code ? "bg-foreground font-semibold text-background" : "text-muted-foreground",
                  )}
                >
                  {code}
                </button>
              ))}
              <span className="text-muted-foreground">
                {currency === "IDR"
                  ? "Base currency · 1 IDR = 1 IDR"
                  : `1 ${currency} ≈ ${Math.round(1 / exchangeRates[currency]).toLocaleString("en-US")} IDR`}
              </span>
            </div>
          )}
        </div>

        <div className="mt-5 space-y-2.5">
          <Field label="Account">
            <InlineSelect ariaLabel="Account" value={walletId} onChange={selectFromWallet} options={wallets.map((w) => ({ value: w.id, label: w.name }))} />
          </Field>

          {type === "TRANSFER" ? (
            <>
              <Field label="To Account">
                <InlineSelect ariaLabel="To Account" value={toWalletId} onChange={setToWalletId} options={wallets.filter((w) => w.id !== walletId).map((w) => ({ value: w.id, label: w.name }))} />
              </Field>
              {crossPoolTransfer && (
                <>
                  <Field label="Envelope">
                    <InlineSelect ariaLabel="Envelope" value={categoryId} onChange={setCategoryId} options={categoryOptions} />
                  </Field>
                  <p className="rounded-md bg-muted/50 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
                    {t("crossPoolTransferHint")}
                  </p>
                </>
              )}
            </>
          ) : (
            <Field label="Envelope">
              <InlineSelect ariaLabel="Envelope" value={categoryId} onChange={setCategoryId} options={categoryOptions} />
            </Field>
          )}

          {type === "INCOME" && isCreditWallet && (
            <p className="rounded-md bg-muted/50 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
              {categoryId ? t("ccRefundHint") : t("ccCashbackHint")}
            </p>
          )}

          <Field label="Date">
            <input type="date" aria-label="Date" value={date} onChange={(e) => setDate(e.target.value)} className="w-[170px] bg-transparent text-right font-mono text-sm outline-none" />
          </Field>

          <Field label="Merchant / Note">
            <input
              value={payee}
              onChange={(e) => {
                setPayee(e.target.value);
                const suggested = matchRule(e.target.value, rules);
                if (suggested && categoriesFor(type).some((c) => c.id === suggested.categoryId)) setCategoryId(suggested.categoryId);
              }}
              aria-label="Merchant / Note"
              placeholder="e.g. Kopi Kenangan — Sudirman"
              className="w-full bg-transparent text-right text-sm outline-none placeholder:text-muted-foreground"
            />
          </Field>

          {type === "EXPENSE" && (
            <>
              <div className="grid grid-cols-2 gap-2">
                {splits.map((l) => (
                  <div key={l.id} className="flex min-w-0 items-center justify-between rounded-md border border-border px-3 py-2 text-xs">
                    <span className="truncate">{categories.find((c) => c.id === l.categoryId)?.label ?? "Split"}</span>
                    <span className="num ml-2 min-w-0 max-w-full truncate">{formatNative(l.amount, currency)}</span>
                    <button className="ml-2 cursor-pointer text-muted-foreground" onClick={() => setSplits(splits.filter((x) => x.id !== l.id))}>
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
                <div className="flex min-w-0 items-center justify-between rounded-md border border-border px-3 py-2 text-xs">
                  <span className="truncate">{categories.find((c) => c.id === categoryId)?.label}</span>
                  <span className="num ml-2 min-w-0 max-w-full truncate" title={formatNative(remainder, currency)}>{formatNative(remainder, currency)}</span>
                </div>
              </div>
              <button
                className="flex cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                onClick={() =>
                  amount - splitTotal > 0 &&
                  setSplits([...splits, { id: `sp-${Date.now()}`, categoryId: categoryOptions.find((o) => o.value !== categoryId)?.value ?? categoryId, amount: Math.floor((amount - splitTotal) / 2) }])
                }
              >
                <Plus className="h-3 w-3" /> Add split envelope
              </button>
            </>
          )}

          <div className="flex items-center gap-2 rounded-md border border-border px-3 py-2 text-xs text-muted-foreground">
            <ScanLine className="h-4 w-4" />
            Scan receipt (OCR) or attach image — optional
          </div>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-2.5">
          <Button variant="outline" disabled={!valid} onClick={() => void save(true)}>
            {editingId ? t("save") : "Save & Add Another"}
          </Button>
          <Button disabled={!valid} onClick={() => void save(false)}>
            {editingId ? t("save") : "Save Transaction"}
          </Button>
        </div>
        <input type="hidden" value={prefill.payee ?? ""} readOnly />
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2.5">
      <span className="shrink-0 text-sm text-muted-foreground">{label}</span>
      <div className="min-w-0 flex-1 text-right">{children}</div>
    </div>
  );
}

function InlineSelect({ value, onChange, options, ariaLabel }: { value: string; onChange: (v: string) => void; ariaLabel: string; options: { value: string; label: string; group?: string; iconKey?: string }[] }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={ariaLabel} className="h-auto justify-end gap-1 border-0 bg-transparent p-0 text-sm shadow-none focus:ring-0">
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end">
        {options.map((o) => {
          const Icon = getCategoryIcon({ icon: o.iconKey, name: o.label });
          return (
            <SelectItem key={o.value} value={o.value}>
              <span className="flex items-center gap-2">
                <Icon size={16} className="shrink-0 text-foreground" strokeWidth={1.75} />
                {o.group ? `${o.group} · ${o.label}` : o.label}
              </span>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}
