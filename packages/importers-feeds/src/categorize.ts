import type { CategorizationRule, RuleMatchType } from "@herta/core-engine";

export interface CategorizableRow {
  description: string;
  walletId?: string;
  /** Inflow/outflow filter used by rules scoped to a flow direction. */
  inflow: boolean;
  /** Absolute amount in minor units, for min/max filters. */
  amount: number;
}

export interface CategorizationMatch {
  rule: CategorizationRule;
  matchedRuleId: string;
  matchedPattern: string;
  matchType: RuleMatchType;
  categoryId?: string;
  transactionTypeId?: string;
  payee?: string;
  transferWalletId?: string;
}

function matches(pattern: string, matchType: RuleMatchType | string, text: string, description: string): boolean {
  if (!pattern) return false;
  switch (String(matchType).toLowerCase()) {
    case "exact":
      return text === pattern.toLowerCase();
    case "startswith":
      return text.startsWith(pattern.toLowerCase());
    case "regex":
      try {
        return new RegExp(pattern, "i").test(description);
      } catch {
        return false;
      }
    default:
      return text.includes(pattern.toLowerCase());
  }
}

/** First active matching rule wins; lower priority number is checked first. */
export function categorizeRow(row: CategorizableRow, rules: CategorizationRule[]): CategorizationMatch | null {
  const text = row.description.trim().replace(/\s+/g, " ").toLowerCase();
  if (!text) return null;

  const candidates = rules
    .filter((rule) => rule.active !== false && !rule.deletedAt)
    .filter((rule) => !rule.walletId || rule.walletId === row.walletId)
    .filter((rule) => !rule.direction || rule.direction === (row.inflow ? "INFLOW" : "OUTFLOW"))
    .filter((rule) => rule.minMinorAmount === undefined || row.amount >= rule.minMinorAmount)
    .filter((rule) => rule.maxMinorAmount === undefined || row.amount <= rule.maxMinorAmount)
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

  for (const rule of candidates) {
    const pattern = (rule.keywordPattern ?? rule.pattern ?? "").trim();
    if (!matches(pattern, rule.matchType, text, row.description)) continue;
    const categoryId = rule.categoryId || rule.targetCategoryId;
    return {
      rule,
      matchedRuleId: rule.id,
      matchedPattern: pattern,
      matchType: rule.matchType,
      categoryId: categoryId || undefined,
      transactionTypeId: rule.targetTransactionTypeId || undefined,
      payee: rule.targetPayee || undefined,
      transferWalletId: rule.transferWalletId || undefined,
    };
  }
  return null;
}
