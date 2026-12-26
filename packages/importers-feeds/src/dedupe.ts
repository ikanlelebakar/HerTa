import { computeImportHash, normalizeDescription } from "@herta/core-engine";
import type { StatementRow } from "./statement";

export type DuplicateStatus = "NEW" | "DUPLICATE_IN_LEDGER" | "DUPLICATE_IN_FILE";

export interface DedupedRow {
  row: StatementRow;
  hash: string;
  status: DuplicateStatus;
  /** `ref:<bank reference>` or the per-file `#1`, `#2` occurrence tag. */
  occurrence: string;
}

export function liveImportHashes(transactions: Array<{ importHash?: string; deletedAt?: string | null }>): Set<string> {
  return new Set(transactions.filter((t) => !t.deletedAt && t.importHash).map((t) => t.importHash as string));
}

/**
 * Canonical hash per row: wallet | date | signed minor | normalized description |
 * reference or occurrence index. Same-day identical rows get #1/#2 so both import;
 * re-importing the same file yields the same hashes and flags them as duplicates.
 */
export async function dedupeRows(
  rows: StatementRow[],
  walletId: string,
  existingHashes: Iterable<string> = [],
): Promise<DedupedRow[]> {
  const ledger = new Set(existingHashes);
  const seen = new Set<string>();
  const buckets = new Map<string, number>();

  const result: DedupedRow[] = [];
  // Sequential: occurrence tags and duplicate status depend on statement order.
  for (const row of rows) {
    const bucket = [walletId, row.date, row.signedMinorAmount, row.normalizedDescription].join("\u001f");
    const occurrence = row.reference
      ? `ref:${normalizeDescription(row.reference)}`
      : `#${(buckets.get(bucket) ?? 0) + 1}`;
    buckets.set(bucket, (buckets.get(bucket) ?? 0) + 1);

    const hash = await computeImportHash({
      walletId,
      date: row.date,
      signedMinorAmount: row.signedMinorAmount,
      normalizedDescription: row.normalizedDescription,
      referenceOrOccurrence: occurrence,
    });

    const status: DuplicateStatus = ledger.has(hash)
      ? "DUPLICATE_IN_LEDGER"
      : seen.has(hash) ? "DUPLICATE_IN_FILE" : "NEW";
    seen.add(hash);
    result.push({ row, hash, status, occurrence });
  }
  return result;
}
