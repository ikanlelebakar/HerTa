import type { CategorizationRule, CurrencyCode, ImportedRow } from "@herta/core-engine";
import { categorizeRow } from "./categorize";
import type { DedupedRow } from "./dedupe";

export interface BuildImportedRowsInput {
  deduped: DedupedRow[];
  rules: CategorizationRule[];
  walletId: string;
  currency: CurrencyCode;
  fxRate?: number;
}

/** Pure projection from parsed/deduplicated/categorized rows into UI rows. */
export function buildImportedRows(input: BuildImportedRowsInput): ImportedRow[] {
  const { deduped, rules, walletId, currency } = input;
  const fxRate = input.fxRate ?? 1;
  return deduped.map(({ row, hash, status }) => {
    const inflow = row.signedMinorAmount > 0;
    const amount = Math.abs(row.signedMinorAmount);
    const match = categorizeRow(
      { description: row.description, walletId, inflow, amount },
      rules,
    );
    return {
      id: `imp-${hash.slice(0, 16)}`,
      date: row.date,
      payee: match?.payee ?? row.description,
      rawDescription: row.description,
      amount,
      inflow,
      accepted: status === "NEW",
      status,
      suggestedCategoryId: match?.categoryId ?? null,
      transactionTypeId: match?.transactionTypeId ?? (inflow ? "INCOME" : "EXPENSE"),
      toWalletId: match?.transferWalletId,
      matchedRuleId: match?.matchedRuleId,
      matchedPattern: match?.matchedPattern,
      matchType: match?.matchType,
      importHash: hash,
      reference: row.reference,
      rowIndex: row.rowIndex,
      currency,
      nativeAmount: amount,
      fxRate,
    } satisfies ImportedRow;
  });
}
