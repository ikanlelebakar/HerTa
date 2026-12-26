import type {
  Category,
  CurrencyCode,
  EntryRole,
  FlowBehavior,
  JournalEntry,
  Transaction,
  TransactionType,
  Wallet,
} from "../types";
import { allocateBase, roundHalfEven } from "../money";
import type { FinanceSnapshotIndex } from "./snapshot";
import { isLiability, isZbbWallet } from "./snapshot";

export interface PostingContext {
  hlcTimestamp: string;
  deviceId: string;
}

export interface PostingInput {
  id: string;
  date: string;
  type: TransactionType;
  amount: number;
  currency: CurrencyCode;
  fxRate: number;
  walletId?: string;
  toWalletId?: string;
  categoryId?: string;
  splits?: { id: string; categoryId: string; amount: number }[];
  payee?: string;
  note?: string;
  importHash?: string;
  entryRole?: EntryRole;
}

export interface PostingResult {
  transaction: Transaction;
  journalEntries: JournalEntry[];
}

interface Leg {
  walletId?: string | null;
  categoryId?: string | null;
  assetId?: string | null;
  sign: 1 | -1;
  amount: number;
  entryRole: EntryRole;
  memo?: string;
}

let entrySeq = 0;
function makeEntry(leg: Leg, base: number, input: PostingInput, ctx: PostingContext, native: number): JournalEntry {
  return {
    id: `je-${input.id}-${++entrySeq}`,
    transactionId: input.id,
    walletId: leg.walletId ?? null,
    categoryId: leg.categoryId ?? null,
    assetId: leg.assetId ?? null,
    entrySide: leg.sign === 1 ? "DEBIT" : "CREDIT",
    entryRole: leg.entryRole,
    amount: native,
    signedAmount: leg.sign * native,
    currencyCode: input.currency,
    exchangeRate: input.fxRate,
    baseSignedAmount: leg.sign * base,
    memo: leg.memo,
    hlcTimestamp: ctx.hlcTimestamp,
    deviceId: ctx.deviceId,
    deletedAt: null,
  };
}

/**
 * Build balanced legs: every leg except the balancing one is converted with
 * half-even rounding; the balancing leg takes the negative sum so the
 * invariant Σ baseSignedAmount === 0 holds even with a ±1 FX residue.
 */
function postLegs(input: PostingInput, legs: Leg[], balancingIndex: number, ctx: PostingContext): JournalEntry[] {
  const others = legs.map((leg, i) => ({ leg, i })).filter((x) => x.i !== balancingIndex);
  const bases = allocateBase(
    others.map((x) => x.leg.amount),
    input.fxRate,
  );
  const baseByIndex = new Map<number, number>();
  others.forEach((x, i) => baseByIndex.set(x.i, bases[i]));
  const balancingSign = legs[balancingIndex].sign;
  const balancingBase = -balancingSign * others.reduce((s, x, i) => s + x.leg.sign * bases[i], 0);
  baseByIndex.set(balancingIndex, balancingBase);

  return legs.map((leg, i) => makeEntry(leg, baseByIndex.get(i) ?? 0, input, ctx, leg.amount));
}

function behaviorOf(index: FinanceSnapshotIndex, input: PostingInput): FlowBehavior {
  const meta = input.id && index.snapshot.transactionTypes.find((t) => t.id === input.type);
  if (meta && !meta.deletedAt) return meta.flowBehavior;
  const fallback: Record<string, FlowBehavior> = {
    INCOME: "INFLOW",
    EXPENSE: "OUTFLOW",
    TRANSFER: "TRANSFER",
    CREDIT_CARD_PAYMENT: "DEBT_REPAY",
    DEBT_BORROW: "DEBT_BORROW",
    DEBT_REPAY: "DEBT_REPAY",
    INVESTMENT_BUY: "INVESTMENT_BUY",
    INVESTMENT_SELL: "INVESTMENT_SELL",
  };
  return fallback[input.type] ?? "OUTFLOW";
}

function toTransaction(input: PostingInput, ctx: PostingContext): Transaction {
  const nativeAmount = input.amount;
  const amountInBase = input.currency === "IDR" ? nativeAmount : roundHalfEven(nativeAmount * input.fxRate);
  return {
    id: input.id,
    transactionTypeId: input.type,
    transactionDate: input.date,
    date: input.date,
    type: input.type,
    payee: input.payee ?? "",
    note: input.note,
    status: "CLEARED",
    importSource: input.importHash ? "CSV_IMPORT" : "MANUAL",
    importHash: input.importHash,
    walletId: input.walletId ?? "",
    toWalletId: input.toWalletId,
    categoryId: input.categoryId,
    splits: input.splits,
    amount: amountInBase,
    nativeAmount,
    currency: input.currency,
    fxRate: input.fxRate,
    imported: Boolean(input.importHash),
    createdAt: Date.now(),
    hlcTimestamp: ctx.hlcTimestamp,
    deviceId: ctx.deviceId,
    deletedAt: null,
  };
}

export interface PostingValidation {
  ok: boolean;
  reason?: string;
}

/** Strict, framework-free validation applied at the repository write boundary. */
export function validatePostingInput(index: FinanceSnapshotIndex, input: PostingInput): PostingValidation {
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) return { ok: false, reason: "Amount must be a positive whole number of minor units." };
  if (!/^\d{4}-\d{2}-\d{2}/.test(input.date) || Number.isNaN(Date.parse(input.date))) return { ok: false, reason: "A valid transaction date is required." };
  if (!Number.isFinite(input.fxRate) || input.fxRate <= 0) return { ok: false, reason: "Exchange rate must be greater than zero." };
  if (!input.walletId || !index.walletsById.has(input.walletId)) return { ok: false, reason: "A valid wallet is required." };

  const behavior = behaviorOf(index, input);
  const master = index.snapshot.transactionTypes.find((t) => t.id === input.type && !t.deletedAt);
  const knownBehavior: FlowBehavior[] = ["INFLOW", "OUTFLOW", "TRANSFER", "DEBT_BORROW", "DEBT_REPAY", "INVESTMENT_BUY", "INVESTMENT_SELL"];
  if (!master && !knownBehavior.includes(behavior)) return { ok: false, reason: "Unknown transaction type." };

  if (input.splits?.length) {
    const sum = input.splits.reduce((s, line) => s + line.amount, 0);
    if (input.splits.some((line) => !Number.isSafeInteger(line.amount) || line.amount <= 0 || !index.categoriesById.has(line.categoryId))) {
      return { ok: false, reason: "Every split line needs a valid category and positive amount." };
    }
    if (sum !== input.amount) return { ok: false, reason: "Split amounts must add up to the transaction amount." };
  } else if ((behavior === "INFLOW" || behavior === "OUTFLOW") && !input.categoryId) {
    return { ok: false, reason: "Income and expenses require a category." };
  }

  if (behavior === "TRANSFER" || behavior === "DEBT_BORROW") {
    if (input.walletId === input.toWalletId) return { ok: false, reason: "A transfer needs two different wallets." };
    const categoryId = input.categoryId ?? input.splits?.[0]?.categoryId;
    const transfer = validateTransfer(index, input.walletId, input.toWalletId ?? "", categoryId);
    if (!transfer.ok) return transfer;
  }
  if (behavior === "DEBT_REPAY" && input.toWalletId) {
    if (input.walletId === input.toWalletId) return { ok: false, reason: "A payment needs two different wallets." };
    if (!index.walletsById.has(input.toWalletId)) return { ok: false, reason: "A valid debt wallet is required." };
  }
  return { ok: true };
}

/** Post a transaction, deriving all journal lines from master-data behavior flags. */
export function postTransaction(index: FinanceSnapshotIndex, input: PostingInput, ctx: PostingContext): PostingResult {
  const behavior = behaviorOf(index, input);
  const role = input.entryRole ?? "STANDARD";
  const ccEnvelopeId = ccEnvelopeFor(index, input.walletId)?.id ?? ccEnvelopeFor(index, input.toWalletId)?.id;
  const splitLines = input.splits?.length ? input.splits : input.categoryId ? [{ id: "sp-single", categoryId: input.categoryId, amount: input.amount }] : [];

  let legs: Leg[];
  let balancingIndex = 0;

  if (behavior === "INFLOW") {
    legs = [
      { walletId: input.walletId, categoryId: input.categoryId, sign: 1, amount: input.amount, entryRole: role },
      { categoryId: splitLines[0]?.categoryId ?? input.categoryId, sign: -1, amount: input.amount, entryRole: role },
    ];
    balancingIndex = 0;
  } else if (behavior === "DEBT_REPAY" && isLiability(index, input.toWalletId)) {
    legs = [
      { walletId: input.walletId, categoryId: ccEnvelopeId, sign: -1, amount: input.amount, entryRole: "DEBT_PRINCIPAL", memo: "CC bill payment" },
      { walletId: input.toWalletId, sign: 1, amount: input.amount, entryRole: "DEBT_PRINCIPAL" },
    ];
    balancingIndex = 0;
  } else if (behavior === "TRANSFER" || behavior === "DEBT_BORROW" || behavior === "DEBT_REPAY") {
    const fromZbb = isZbbWallet(index, input.walletId);
    const toZbb = isZbbWallet(index, input.toWalletId);
    const crossPool = fromZbb !== toZbb;
    const categoryId = crossPool ? splitLines[0]?.categoryId : undefined;
    const inflowToZbb = !fromZbb && toZbb;
    legs = [
      { walletId: input.walletId, categoryId: categoryId && !inflowToZbb ? categoryId : undefined, sign: -1, amount: input.amount, entryRole: role },
      { walletId: input.toWalletId, categoryId: categoryId && inflowToZbb ? categoryId : undefined, sign: 1, amount: input.amount, entryRole: role },
    ];
    if (categoryId) {
      legs.push({ categoryId, sign: inflowToZbb ? -1 : 1, amount: input.amount, entryRole: role });
      legs.push({ sign: inflowToZbb ? 1 : -1, amount: input.amount, entryRole: role });
    }
    balancingIndex = 0;
  } else {
    // OUTFLOW (ordinary spend or credit purchase), investment buy/sell settlement.
    if (splitLines.length > 0) {
      legs = [];
      for (const line of splitLines) {
        legs.push({ walletId: input.walletId, categoryId: line.categoryId, sign: -1, amount: line.amount, entryRole: role });
        legs.push({ categoryId: line.categoryId, sign: 1, amount: line.amount, entryRole: role });
      }
      balancingIndex = 0;
    } else {
      legs = [
        { walletId: input.walletId, categoryId: input.categoryId, sign: -1, amount: input.amount, entryRole: role },
        { categoryId: input.categoryId, sign: 1, amount: input.amount, entryRole: role },
      ];
      balancingIndex = 0;
    }
  }

  return { transaction: toTransaction(input, ctx), journalEntries: postLegs(input, legs, balancingIndex, ctx) };
}

/** Split posting with the wallet leg absorbing the FX residue. */
export function postSplitTransaction(index: FinanceSnapshotIndex, input: PostingInput, ctx: PostingContext): PostingResult {
  if (!input.splits?.length) return postTransaction(index, input, ctx);
  return postTransaction(index, input, ctx);
}

export interface TransferValidation {
  ok: boolean;
  reason?: string;
}

export function isCrossPoolTransfer(
  from?: Pick<Wallet, "includeInZbb"> | null,
  to?: Pick<Wallet, "includeInZbb"> | null,
): boolean {
  return Boolean(from && to && from.includeInZbb !== to.includeInZbb);
}

function transferEnvelopeRank(category: Category): number {
  if (category.cashflowClass !== "SAVING_INVESTMENT") return 2;
  if (!category.isEmergencyFund && /invest/i.test(category.name)) return 0;
  return 1;
}

/** Non-INCOME active envelopes ordered with Saving/Investment envelopes prioritized first. */
export function orderTransferEnvelopes(categories: Category[]): Category[] {
  return categories
    .filter((c) => !c.deletedAt && !c.isArchived && !c.archived && !c.isSystemManaged && c.cashflowClass !== "INCOME")
    .sort((a, b) => transferEnvelopeRank(a) - transferEnvelopeRank(b));
}

/** Best default envelope for a cross-pool transfer (prefers Investments / Saving envelopes). */
export function pickTransferEnvelope(categories: Category[]): Category | undefined {
  return orderTransferEnvelopes(categories)[0];
}

export function validateTransfer(index: FinanceSnapshotIndex, fromWalletId: string, toWalletId: string, categoryId?: string): TransferValidation {
  const from = index.walletsById.get(fromWalletId);
  const to = index.walletsById.get(toWalletId);
  if (!from || !to) return { ok: false, reason: "Both wallets must exist." };
  const fromZbb = isZbbWallet(index, fromWalletId);
  const toZbb = isZbbWallet(index, toWalletId);
  if (fromZbb !== toZbb && !categoryId) return { ok: false, reason: "Cross-pool transfers require an envelope category." };
  if (categoryId && !index.categoriesById.has(categoryId)) return { ok: false, reason: "Unknown envelope category." };
  return { ok: true };
}

/** Σ baseSignedAmount must be 0 for every transaction. */
export function validateJournalBalance(entries: JournalEntry[]): { balanced: boolean; sums: Record<string, number> } {
  const sums: Record<string, number> = {};
  for (const e of entries) {
    if (e.deletedAt) continue;
    sums[e.transactionId] = (sums[e.transactionId] ?? 0) + e.baseSignedAmount;
  }
  return { balanced: Object.values(sums).every((v) => v === 0), sums };
}

/** Wallet balance = initial_balance + Σ signed_amount, derived from the ledger. */
export function balanceFromLedger(wallet: Wallet, entries: JournalEntry[]): number {
  return wallet.initialBalance + entries.filter((e) => !e.deletedAt).reduce((s, e) => s + e.signedAmount, 0);
}

/** Find the system-managed CC envelope by linked wallet, never by a hardcoded id. */
export function ccEnvelopeFor(index: FinanceSnapshotIndex, walletId?: string): Category | undefined {
  if (!walletId) return undefined;
  return [...index.categoriesById.values()].find((c) => c.isSystemManaged && c.linkedWalletId === walletId);
}

/** Auto-provision the single system-managed envelope for a liability wallet. */
export function provisionCcEnvelope(index: FinanceSnapshotIndex, wallet: Wallet, ctx: PostingContext): Category | null {
  const nature = index.walletTypesById.get(wallet.typeId)?.accountingNature;
  if (nature !== "LIABILITY") return null;
  const existing = ccEnvelopeFor(index, wallet.id);
  if (existing) return existing;
  return {
    id: `cat-cc-${wallet.id}`,
    name: `${wallet.name} Bill`,
    categoryGroup: "Credit Card Payments",
    defaultFlow: "OUTFLOW",
    cashflowClass: "DEBT_SERVICE",
    linkedWalletId: wallet.id,
    isSystemManaged: true,
    isEmergencyFund: false,
    isArchived: false,
    archived: false,
    groupId: "grp-cc",
    monthlyTarget: 0,
    rollover: true,
    hlcTimestamp: ctx.hlcTimestamp,
    deviceId: ctx.deviceId,
    deletedAt: null,
  };
}

export interface DebtPaymentInput {
  id: string;
  date: string;
  /** Cash (ZBB) wallet the installment leaves. */
  fromWalletId: string;
  /** Liability wallet whose principal is reduced. */
  toWalletId: string;
  principal: number;
  interest: number;
  fee: number;
  /** Category for the interest/fee expense legs (optional). */
  categoryId?: string;
  payee?: string;
}

/** Installment invariants: roles split the cash outflow, only principal reduces debt. */
export function validateDebtPayment(index: FinanceSnapshotIndex, input: DebtPaymentInput): PostingValidation {
  const parts = [input.principal, input.interest, input.fee];
  if (parts.some((p) => !Number.isSafeInteger(p) || p < 0)) return { ok: false, reason: "Principal, interest and fee must be non-negative whole numbers." };
  const total = input.principal + input.interest + input.fee;
  if (total <= 0) return { ok: false, reason: "Amount must be greater than zero." };
  const from = input.fromWalletId ? index.walletsById.get(input.fromWalletId) : undefined;
  if (!from) return { ok: false, reason: "A valid source wallet is required." };
  if (isLiability(index, input.fromWalletId)) return { ok: false, reason: "The payment must leave a cash wallet." };
  if (!isLiability(index, input.toWalletId)) return { ok: false, reason: "Payments must target a liability wallet." };
  if (input.categoryId && !index.categoriesById.has(input.categoryId)) return { ok: false, reason: "Unknown envelope category." };
  return { ok: true };
}

/**
 * Post an installment: one cash leg plus DEBT_PRINCIPAL / DEBT_INTEREST / DEBT_FEE
 * legs, balanced because principal + interest + fee equals the cash outflow.
 */
export function postDebtPayment(input: DebtPaymentInput, ctx: PostingContext): PostingResult {
  const total = input.principal + input.interest + input.fee;
  const posting: PostingInput = {
    id: input.id,
    date: input.date,
    type: "DEBT_REPAY",
    amount: total,
    currency: "IDR",
    fxRate: 1,
    walletId: input.fromWalletId,
    toWalletId: input.toWalletId,
    categoryId: input.categoryId,
    payee: input.payee,
  };
  const legs: Leg[] = [
    { walletId: input.fromWalletId, sign: -1, amount: total, entryRole: "STANDARD" },
    { walletId: input.toWalletId, sign: 1, amount: input.principal, entryRole: "DEBT_PRINCIPAL", memo: "Principal payment" },
  ];
  if (input.interest > 0) legs.push({ categoryId: input.categoryId ?? null, sign: 1, amount: input.interest, entryRole: "DEBT_INTEREST", memo: "Interest" });
  if (input.fee > 0) legs.push({ categoryId: input.categoryId ?? null, sign: 1, amount: input.fee, entryRole: "DEBT_FEE", memo: "Admin fee" });
  return { transaction: toTransaction(posting, ctx), journalEntries: postLegs(posting, legs, 0, ctx) };
}

export interface TradePostingInput {  id: string;
  assetId: string;
  walletId: string;
  side: "BUY" | "SELL" | "DIVIDEND_UNIT";
  quantity: number;
  pricePerUnit: number;
  fee: number;
  date: string;
  currency: CurrencyCode;
  fxRate: number;
  avgCost: number;
}

/** BUY / SELL / DIVIDEND_UNIT journal postings; SELL emits three balanced lines. */
export function postAssetTrade(input: TradePostingInput, ctx: PostingContext): JournalEntry[] {
  const gross = roundHalfEven(input.quantity * input.pricePerUnit);
  const fee = roundHalfEven(input.fee);
  const costOfSold = input.side === "SELL" ? roundHalfEven(input.quantity * input.avgCost) : 0;
  const native = input.side === "BUY" ? gross + fee : input.side === "SELL" ? gross - fee : gross;
  const tx: PostingInput = {
    id: input.id,
    date: input.date,
    type: input.side === "BUY" ? "INVESTMENT_BUY" : "INVESTMENT_SELL",
    amount: Math.abs(native),
    currency: input.currency,
    fxRate: input.fxRate,
    walletId: input.walletId,
  };

  if (input.side === "BUY") {
    return postLegs(tx, [
      { walletId: input.walletId, sign: -1, amount: native, entryRole: "STANDARD", memo: "Asset purchase" },
      { assetId: input.assetId, sign: 1, amount: native, entryRole: "STANDARD", memo: "Asset cost basis" },
    ], 0, ctx);
  }

  if (input.side === "DIVIDEND_UNIT") {
    return postLegs(tx, [
      { assetId: input.assetId, sign: 1, amount: native, entryRole: "STANDARD", memo: "Dividend units reinvested" },
      { sign: -1, amount: native, entryRole: "STANDARD", memo: "Dividend income" },
    ], 1, ctx);
  }

  const realized = native - costOfSold;
  const legs: Leg[] = [
    { assetId: input.assetId, sign: -1, amount: costOfSold, entryRole: "STANDARD", memo: "Close asset cost" },
    { sign: realized >= 0 ? -1 : 1, amount: Math.abs(realized), entryRole: "STANDARD", memo: "Realized gain/loss" },
    { walletId: input.walletId, sign: 1, amount: native, entryRole: "STANDARD", memo: "Sale proceeds" },
  ];
  return postLegs(tx, legs, 2, ctx);
}
