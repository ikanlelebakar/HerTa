import type { Category, CurrencyCode, LiquidityTier, Wallet } from "../types";
import type { FinanceSnapshotIndex } from "./snapshot";
import { provisionCcEnvelope, type PostingContext } from "./ledger";

/** Wallet kinds whose balance defaults into the ZBB cash pool. */
const ZBB_KINDS = new Set(["BANK", "E_WALLET", "CASH"]);

export interface WalletInput {
  id: string;
  name: string;
  typeId: string;
  currency: CurrencyCode;
  institution?: string;
  initialBalance: number;
  includeInZbb?: boolean;
  includeInNetWorth?: boolean;
  isEmergencyFund?: boolean;
  liquidityTier?: LiquidityTier;
  creditLimit?: number;
  statementDueDay?: number;
  group?: string;
  icon?: string;
}

export interface WalletCreation {
  wallet: Wallet;
  /** System-managed bill envelope created alongside a liability wallet. */
  envelope: Category | null;
}

/**
 * Build a wallet from master data: liability balances are stored negative,
 * `includeInZbb` defaults from the wallet type, and a liability wallet gets its
 * paired system-managed bill envelope in the same unit of work.
 */
export function createWalletRecord(index: FinanceSnapshotIndex, input: WalletInput, ctx: PostingContext): WalletCreation {
  const type = index.walletTypesById.get(input.typeId);
  if (!type) throw new Error("Unknown wallet type.");
  const isLiability = type.accountingNature === "LIABILITY";
  const initialBalance = isLiability
    ? -Math.abs(Math.round(input.initialBalance))
    : Math.round(input.initialBalance);

  const wallet: Wallet = {
    id: input.id,
    typeId: input.typeId,
    name: input.name,
    institution: input.institution ?? "",
    currency: input.currency,
    initialBalance,
    openingBalance: initialBalance,
    includeInNetWorth: input.includeInNetWorth ?? true,
    includeInZbb: input.includeInZbb ?? ZBB_KINDS.has(type.kind ?? ""),
    liquidityTier: input.liquidityTier ?? (isLiability ? "ILLIQUID" : "LIQUID"),
    isEmergencyFund: input.isEmergencyFund ?? false,
    isArchived: false,
    archived: false,
    creditLimit: input.creditLimit,
    statementDueDay: input.statementDueDay,
    group: input.group as Wallet["group"],
    icon: input.icon,
    hlcTimestamp: ctx.hlcTimestamp,
    deviceId: ctx.deviceId,
    deletedAt: null,
  };
  return { wallet, envelope: provisionCcEnvelope(index, wallet, ctx) };
}
