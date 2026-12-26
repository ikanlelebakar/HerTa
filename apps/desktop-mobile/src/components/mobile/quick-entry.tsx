import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Delete, Plus, ScanLine, Trash2, X } from "lucide-react";
import {
  isCrossPoolTransfer,
  orderTransferEnvelopes,
  pickTransferEnvelope,
  type SplitLine,
} from "@herta/core-engine";
import { useHerTa } from "@/lib/store";

type QuickEntryTransactionDraft = Parameters<ReturnType<typeof useHerTa.getState>["addTransaction"]>[0];
import { useT, useTf } from "@/lib/i18n";
import { resolveValidationError } from "@/lib/validation-errors";
import { FormError } from "@/components/form-error";
import { cn } from "@/lib/utils";
import { useCurrencyFormat } from "@/lib/currency-format";
import { registerBackDismissHandler } from "@/lib/android-bridge";

let opener: (() => void) | null = null;
export function openQuickEntry() {
  opener?.();
}

export interface QuickEntrySplitDraft {
  id: string;
  categoryId: string;
  amount: string;
  memo: string;
}

export function todayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export interface BuildQuickEntryInput {
  type: "EXPENSE" | "INCOME" | "TRANSFER";
  date: string;
  amount: number;
  walletId: string;
  toWalletId: string;
  categoryId: string;
  note: string;
  crossPoolTransfer: boolean;
  splitMode: boolean;
  splits: QuickEntrySplitDraft[];
}

export function computeSplitRemaining(totalAmount: number, splits: QuickEntrySplitDraft[]): number {
  const sum = splits.reduce((acc, row) => acc + (Number(row.amount) || 0), 0);
  return totalAmount - sum;
}

export function validateQuickEntry(input: BuildQuickEntryInput): boolean {
  if (!input.date || !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return false;
  if (input.amount <= 0 || !input.walletId) return false;
  if (input.type === "TRANSFER") {
    return (
      input.toWalletId !== "" &&
      input.toWalletId !== input.walletId &&
      (!input.crossPoolTransfer || input.categoryId !== "")
    );
  }
  if (input.splitMode) {
    if (input.splits.length < 2) return false;
    const allValid = input.splits.every(
      (row) => row.categoryId !== "" && (Number(row.amount) || 0) > 0,
    );
    return allValid && computeSplitRemaining(input.amount, input.splits) === 0;
  }
  return true;
}

export function buildQuickEntryDraft(input: BuildQuickEntryInput): QuickEntryTransactionDraft {
  const parsedSplits: SplitLine[] | undefined =
    input.type !== "TRANSFER" && input.splitMode
      ? input.splits.map((row) => ({
          id: row.id,
          categoryId: row.categoryId,
          amount: Number(row.amount) || 0,
          note: row.memo.trim() || undefined,
        }))
      : undefined;

  return {
    date: input.date,
    type: input.type,
    status: "CLEARED",
    payee: input.note.trim() || (input.type === "TRANSFER" ? "Transfer" : "Quick entry"),
    walletId: input.walletId,
    toWalletId: input.type === "TRANSFER" ? input.toWalletId : undefined,
    amount: input.amount,
    categoryId:
      input.type === "TRANSFER"
        ? input.crossPoolTransfer
          ? input.categoryId
          : undefined
        : parsedSplits
          ? undefined
          : input.categoryId || undefined,
    splits: parsedSplits,
  };
}

const KEYS = [
  ["7", "8", "9"],
  ["4", "5", "6"],
  ["1", "2", "3"],
  ["000", "0", "del"],
];

let splitCounter = 1;
function nextSplitId(): string {
  splitCounter += 1;
  return `msp-${Date.now()}-${splitCounter}`;
}

export function QuickEntryHost() {
  const { formatCurrency, displayCurrency } = useCurrencyFormat();
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<"EXPENSE" | "INCOME" | "TRANSFER">("EXPENSE");
  const [date, setDate] = useState<string>(() => todayIsoDate());
  const [digits, setDigits] = useState("");
  const [walletId, setWalletId] = useState("");
  const [toWalletId, setToWalletId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [note, setNote] = useState("");
  const [splitMode, setSplitMode] = useState(false);
  const [splits, setSplits] = useState<QuickEntrySplitDraft[]>([]);
  const add = useHerTa((s) => s.addTransaction);
  const allWallets = useHerTa((s) => s.wallets);
  const wallets = useMemo(() => allWallets.filter((w) => !w.archived), [allWallets]);
  const categories = useHerTa((s) => s.categories);
  const activeCategories = useMemo(() => categories.filter((c) => !c.archived), [categories]);
  const t = useT();
  const tf = useTf();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    opener = () => {
      setDigits("");
      setDate(todayIsoDate());
      setNote("");
      setToWalletId("");
      setSplitMode(false);
      setSplits([]);
      setError(null);
      setOpen(true);
    };
    return () => {
      opener = null;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    return registerBackDismissHandler(() => {
      setOpen(false);
      return true;
    });
  }, [open]);

  // Clear split mode if user switches to Transfer
  useEffect(() => {
    if (type === "TRANSFER" && splitMode) {
      setSplitMode(false);
      setSplits([]);
    }
  }, [type, splitMode]);

  const amount = Number(digits || 0);
  const fromWallet = useMemo(() => wallets.find((w) => w.id === walletId), [wallets, walletId]);
  const toWallet = useMemo(() => wallets.find((w) => w.id === toWalletId), [wallets, toWalletId]);
  const destinationWallets = useMemo(() => wallets.filter((w) => w.id !== walletId), [wallets, walletId]);
  const transferCategories = useMemo(() => orderTransferEnvelopes(categories), [categories]);
  const crossPoolTransfer = type === "TRANSFER" && isCrossPoolTransfer(fromWallet, toWallet);

  useEffect(() => {
    if (type !== "TRANSFER") return;
    if (crossPoolTransfer) {
      if (!categoryId || !transferCategories.some((c) => c.id === categoryId)) {
        setCategoryId(pickTransferEnvelope(categories)?.id ?? "");
      }
    } else if (categoryId !== "") {
      setCategoryId("");
    }
  }, [type, crossPoolTransfer, transferCategories, categories, categoryId]);

  const splitRemaining = useMemo(() => computeSplitRemaining(amount, splits), [amount, splits]);

  const draftInput: BuildQuickEntryInput = {
    type,
    date,
    amount,
    walletId,
    toWalletId,
    categoryId,
    note,
    crossPoolTransfer,
    splitMode,
    splits,
  };
  const canSave = validateQuickEntry(draftInput);

  function press(k: string) {
    if (k === "del") setDigits((d) => d.slice(0, -1));
    else if (k === "000") setDigits((d) => (d ? d + "000" : ""));
    else setDigits((d) => d + k);
  }

  function toggleSplitMode() {
    if (type === "TRANSFER") return;
    if (splitMode) {
      setSplitMode(false);
      setSplits([]);
      return;
    }
    const firstCat = categoryId || activeCategories[0]?.id || "";
    const secondCat =
      activeCategories.find((c) => c.id !== firstCat)?.id ?? firstCat;
    const half = amount > 0 ? Math.floor(amount / 2) : 0;
    const other = amount > 0 ? amount - half : 0;
    setSplits([
      { id: nextSplitId(), categoryId: firstCat, amount: half > 0 ? String(half) : "", memo: "" },
      { id: nextSplitId(), categoryId: secondCat, amount: other > 0 ? String(other) : "", memo: "" },
    ]);
    setSplitMode(true);
  }

  function addSplitRow() {
    const used = new Set(splits.map((s) => s.categoryId));
    const nextCat =
      activeCategories.find((c) => !used.has(c.id))?.id ?? activeCategories[0]?.id ?? "";
    const prefill = splitRemaining > 0 ? String(splitRemaining) : "";
    setSplits((prev) => [
      ...prev,
      { id: nextSplitId(), categoryId: nextCat, amount: prefill, memo: "" },
    ]);
  }

  function updateSplitRow(id: string, patch: Partial<QuickEntrySplitDraft>) {
    setSplits((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }

  function removeSplitRow(id: string) {
    setSplits((prev) => {
      const next = prev.filter((row) => row.id !== id);
      if (next.length < 2) {
        setSplitMode(false);
        return [];
      }
      return next;
    });
  }

  function save() {
    if (!canSave) return;
    add(buildQuickEntryDraft(draftInput))
      .then(() => {
        setOpen(false);
        setDigits("");
        setDate(todayIsoDate());
        setNote("");
        setToWalletId("");
        setSplitMode(false);
        setSplits([]);
        setError(null);
      })
      .catch((e) => setError(resolveValidationError(e, t)));
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-foreground/25">
      <div className="flex max-h-[92dvh] w-full max-w-lg flex-col rounded-t-2xl border border-border bg-card px-4 pb-[calc(1rem+var(--safe-area-bottom))] pt-2">
        <div className="mx-auto mb-2.5 h-1 w-10 shrink-0 rounded-full bg-border" />
        <div className="flex shrink-0 items-center justify-between">
          <h2 className="text-lg font-bold">{t("quickRecordTitle")}</h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="flex items-center gap-1 rounded-full border border-border px-3 py-1.5 text-xs font-medium"
            >
              <ScanLine className="h-3.5 w-3.5" aria-hidden="true" /> OCR
            </button>
            <button
              type="button"
              aria-label={t("cancel")}
              onClick={() => setOpen(false)}
              className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="mt-2 min-h-0 flex-1 space-y-3 overflow-y-auto pr-0.5">
          <FormError message={error} />

          <div className="grid grid-cols-3 gap-1 rounded-md bg-muted p-1">
            {(["EXPENSE", "INCOME", "TRANSFER"] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                onClick={() => setType(kind)}
                className={cn(
                  "cursor-pointer rounded-sm py-1.5 text-sm font-medium capitalize",
                  type === kind ? "bg-primary text-primary-foreground" : "text-muted-foreground",
                )}
              >
                {kind.toLowerCase()}
              </button>
            ))}
          </div>

          <div className="text-center">
            {splitMode ? (
              <div className="flex flex-col items-center gap-1">
                <label htmlFor="quick-entry-total" className="label-mono">
                  {t("quickEntryTotalAmount")}
                </label>
                <input
                  id="quick-entry-total"
                  aria-label={t("quickEntryTotalAmount")}
                  inputMode="numeric"
                  value={digits}
                  onChange={(e) => setDigits(e.target.value.replace(/\D/g, ""))}
                  placeholder="0"
                  className="num w-full rounded-md border border-border bg-background px-3 py-2 text-center text-2xl font-semibold tracking-tight outline-none focus:border-foreground"
                />
              </div>
            ) : (
              <>
                <div className="num whitespace-nowrap text-[34px] font-medium tracking-tight">
                  {formatCurrency(amount)}
                </div>
                <div className="mt-0.5 text-[10px] text-muted-foreground">
                  ≈ {formatCurrency(amount)} · {displayCurrency}
                </div>
              </>
            )}
          </div>

          <div className="space-y-1.5">
            <SelectRow
              id="quick-entry-account"
              label={t("account")}
              ariaLabel="Account"
              value={walletId}
              placeholder={t("quickEntrySelectAccount")}
              options={wallets.map((w) => ({ value: w.id, label: w.name }))}
              onChange={(nextId) => {
                setWalletId(nextId);
                if (nextId === toWalletId) setToWalletId("");
              }}
            />

            {type === "TRANSFER" ? (
              <>
                <SelectRow
                  id="quick-entry-to-account"
                  label={t("quickEntryToAccount")}
                  ariaLabel="To Account"
                  value={toWalletId}
                  placeholder={t("quickEntrySelectAccount")}
                  options={destinationWallets.map((w) => ({ value: w.id, label: w.name }))}
                  onChange={setToWalletId}
                />
                {crossPoolTransfer && (
                  <>
                    <SelectRow
                      id="quick-entry-transfer-envelope"
                      label={t("envelope")}
                      ariaLabel="Envelope"
                      value={categoryId}
                      placeholder={t("quickEntrySelectEnvelope")}
                      options={transferCategories.map((c) => ({ value: c.id, label: c.label ?? c.name }))}
                      onChange={setCategoryId}
                    />
                    <p className="rounded-md bg-muted/50 px-3 py-1.5 text-[11px] leading-relaxed text-muted-foreground">
                      {t("crossPoolTransferHint")}
                    </p>
                  </>
                )}
              </>
            ) : !splitMode ? (
              <SelectRow
                id="quick-entry-envelope"
                label={t("envelope")}
                ariaLabel="Envelope"
                value={categoryId}
                placeholder={t("quickEntrySelectEnvelope")}
                options={activeCategories.map((c) => ({ value: c.id, label: c.label ?? c.name }))}
                onChange={setCategoryId}
              />
            ) : null}

            {/* Date / Month / Year picker */}
            <div className="flex min-h-11 items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2">
              <label htmlFor="quick-entry-date" className="shrink-0 text-sm text-muted-foreground">
                {t("date")}
              </label>
              <input
                id="quick-entry-date"
                aria-label="Date"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="num min-w-0 cursor-pointer bg-transparent text-right text-sm font-medium text-foreground outline-none"
              />
            </div>

            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Note"
              aria-label={t("note")}
              className="min-h-11 w-full rounded-md border border-border bg-background px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus:border-foreground"
            />
          </div>

          {/* Split Transaction Editor */}
          {splitMode && type !== "TRANSFER" && (
            <div
              className="space-y-2 rounded-lg border border-border bg-muted/30 p-3"
              data-testid="quick-entry-splits"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="label-mono">{t("quickEntrySplitsTitle")}</span>
                <span
                  className={cn(
                    "num rounded-full border px-2 py-0.5 text-[11px] font-medium",
                    splitRemaining === 0 && amount > 0
                      ? "border-foreground text-foreground"
                      : "border-border text-muted-foreground",
                  )}
                  data-testid="quick-entry-split-remaining"
                >
                  {splitRemaining === 0 && amount > 0
                    ? t("quickEntrySplitBalanced")
                    : tf("quickEntrySplitRemaining", { amount: formatCurrency(splitRemaining) })}
                </span>
              </div>

              <div className="space-y-2">
                {splits.map((row, idx) => (
                  <div
                    key={row.id}
                    className="space-y-1.5 rounded-md border border-border bg-card p-2.5"
                    data-split-row={idx}
                  >
                    <div className="flex items-center gap-2">
                      <div className="relative min-w-0 flex-1">
                        <select
                          aria-label={`${t("envelope")} ${idx + 1}`}
                          value={row.categoryId}
                          onChange={(e) => updateSplitRow(row.id, { categoryId: e.target.value })}
                          className="h-9 w-full appearance-none rounded-md border border-border bg-background pl-2.5 pr-7 text-xs font-medium text-foreground outline-none focus:border-foreground"
                        >
                          <option value="">{t("quickEntrySelectEnvelope")}</option>
                          {activeCategories.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.label}
                            </option>
                          ))}
                        </select>
                        <ChevronDown className="pointer-events-none absolute right-2 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                      </div>
                      <input
                        aria-label={`${t("amount")} ${idx + 1}`}
                        inputMode="numeric"
                        value={row.amount}
                        onChange={(e) =>
                          updateSplitRow(row.id, { amount: e.target.value.replace(/\D/g, "") })
                        }
                        placeholder="0"
                        className="num h-9 w-28 shrink-0 rounded-md border border-border bg-background px-2.5 text-right text-xs font-medium outline-none focus:border-foreground"
                      />
                      <button
                        type="button"
                        aria-label={t("quickEntryRemoveSplit")}
                        onClick={() => removeSplitRow(row.id)}
                        className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-md border border-border text-muted-foreground hover:text-foreground"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <input
                      aria-label={`${t("note")} ${idx + 1}`}
                      value={row.memo}
                      onChange={(e) => updateSplitRow(row.id, { memo: e.target.value })}
                      placeholder={t("quickEntrySplitMemoPlaceholder")}
                      className="h-8 w-full rounded-md border border-border bg-background px-2.5 text-xs outline-none placeholder:text-muted-foreground focus:border-foreground"
                    />
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={addSplitRow}
                className="flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-dashed border-border text-xs font-medium text-foreground hover:bg-muted/50"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                {t("quickEntryAddSplit")}
              </button>
            </div>
          )}

          {!splitMode && (
            <div className="grid grid-cols-3 gap-1.5">
              {KEYS.flat().map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => press(k)}
                  className="flex h-10 cursor-pointer items-center justify-center rounded-md border border-border font-mono text-sm hover:bg-muted"
                >
                  {k === "del" ? <Delete className="h-4 w-4" /> : k}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Sticky action bar reachable above soft keyboard */}
        <div className="mt-3 grid shrink-0 grid-cols-2 gap-2 border-t border-border pt-2.5">
          <button
            type="button"
            disabled={type === "TRANSFER"}
            onClick={toggleSplitMode}
            className={cn(
              "min-h-11 cursor-pointer rounded-lg border border-border py-2.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40",
              splitMode ? "border-foreground bg-muted text-foreground" : "bg-background text-foreground",
            )}
          >
            {splitMode ? t("quickEntrySingleMode") : t("quickEntrySplitMode")}
          </button>
          <button
            type="button"
            disabled={!canSave}
            onClick={save}
            className="min-h-11 cursor-pointer rounded-lg bg-primary py-2.5 text-sm font-semibold text-primary-foreground disabled:cursor-not-allowed disabled:opacity-40"
          >
            {t("saveTransaction")}
          </button>
        </div>
      </div>
    </div>
  );
}

function SelectRow({
  id,
  label,
  ariaLabel,
  value,
  placeholder,
  options,
  onChange,
}: {
  id: string;
  label: string;
  ariaLabel: string;
  value: string;
  placeholder: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <div className="relative flex min-h-11 items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2">
      <label htmlFor={id} className="shrink-0 text-sm text-muted-foreground">
        {label}
      </label>
      <div className="relative flex min-w-0 flex-1 items-center justify-end">
        <select
          id={id}
          aria-label={ariaLabel}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="w-full cursor-pointer appearance-none bg-transparent pr-6 text-right text-sm font-medium text-foreground outline-none"
        >
          <option value="">{placeholder}</option>
          {options.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <ChevronDown
          className="pointer-events-none absolute right-0 h-4 w-4 text-muted-foreground"
          aria-hidden="true"
        />
      </div>
    </div>
  );
}
