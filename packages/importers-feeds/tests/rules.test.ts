import { describe, expect, it } from "vitest";
import type { CategorizationRule } from "@herta/core-engine";
import { categorizeRow } from "../src/categorize";

function rule(patch: Partial<CategorizationRule> & { id: string; priority: number }): CategorizationRule {
  const merged = {
    hlcTimestamp: "t", deviceId: "d", deletedAt: null,
    matchType: "CONTAINS" as const, pattern: "kopi",
    categoryId: "cat-a", targetCategoryId: "cat-a",
    ...patch,
  };
  return { ...merged, keywordPattern: merged.keywordPattern ?? merged.pattern };
}

describe("categorizeRow", () => {
  const target = { description: "QRIS KOPI KENANGAN", inflow: false, amount: 25000, walletId: "w1" };

  it("picks the lowest-priority-number active match and explains it", () => {
    const match = categorizeRow(target, [
      rule({ id: "late", priority: 9, pattern: "KOPI", keywordPattern: "KOPI", categoryId: "cat-b", targetCategoryId: "cat-b" }),
      rule({ id: "early", priority: 1, pattern: "KOPI", keywordPattern: "KOPI" }),
    ]);
    expect(match?.matchedRuleId).toBe("early");
    expect(match).toMatchObject({ matchedPattern: "KOPI", matchType: "CONTAINS", categoryId: "cat-a" });
  });

  it("supports exact, startsWith, regex and invalid-regex fallback", () => {
    expect(categorizeRow(target, [rule({ id: "e", priority: 1, matchType: "EXACT", pattern: "qris kopi kenangan" })])?.rule.id).toBe("e");
    expect(categorizeRow(target, [rule({ id: "s", priority: 1, matchType: "startsWith", pattern: "qris" })])?.rule.id).toBe("s");
    expect(categorizeRow(target, [rule({ id: "r", priority: 1, matchType: "REGEX", pattern: "^QRIS\\s+KOPI" })])?.rule.id).toBe("r");
    expect(categorizeRow(target, [rule({ id: "bad", priority: 1, matchType: "REGEX", pattern: "[" })])).toBeNull();
  });

  it("applies wallet, direction and amount filters", () => {
    const rules = [
      rule({ id: "wrong-wallet", priority: 1, walletId: "w2" }),
      rule({ id: "wrong-flow", priority: 2, direction: "INFLOW" }),
      rule({ id: "too-small", priority: 3, minMinorAmount: 50000 }),
      rule({ id: "ok", priority: 4, maxMinorAmount: 30000, targetPayee: "Kopi Kenangan", transferWalletId: "w2", targetTransactionTypeId: "TRANSFER" }),
    ];
    expect(categorizeRow(target, rules)).toMatchObject({
      matchedRuleId: "ok", payee: "Kopi Kenangan", transferWalletId: "w2", transactionTypeId: "TRANSFER",
    });
  });

  it("skips inactive and tombstoned rules", () => {
    const rules = [
      rule({ id: "off", priority: 1, active: false }),
      rule({ id: "deleted", priority: 2, deletedAt: "2026-12-01" }),
      rule({ id: "on", priority: 3 }),
    ];
    expect(categorizeRow(target, rules)?.matchedRuleId).toBe("on");
  });
});
