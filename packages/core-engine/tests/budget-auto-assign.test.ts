import { describe, expect, it } from "vitest";
import { budgetAllocationId, planAutoAssign, type BudgetMonthComputed } from "../src/formulas/budget";

function envelope(categoryId: string, assigned: number, activity: number) {
  return {
    categoryId,
    assigned,
    activity,
    available: assigned + activity,
    rolloverIn: 0,
    overspent: assigned + activity < 0,
    ccReserved: 0,
  };
}

function computed(envelopes: BudgetMonthComputed["envelopes"], readyToAssign: number): BudgetMonthComputed {
  return {
    envelopes,
    readyToAssign,
    totalAssigned: envelopes.reduce((s, e) => s + e.assigned, 0),
    totalLiquidCash: 0,
    uncoveredOverspending: envelopes.reduce((s, e) => s + Math.max(0, -e.available), 0),
    ccBill: envelope("cat-cc-bill", 0, 0),
    sweptToReady: 0,
    cashOverspending: 0,
  };
}

const categories = [
  { id: "cat-salary", cashflowClass: "INCOME" as const, isArchived: false, monthlyTarget: 9_000_000, rollover: false },
  { id: "cat-gifts", cashflowClass: "INCOME" as const, isArchived: false, monthlyTarget: 6_000_000, rollover: false },
  { id: "cat-groceries", cashflowClass: "ESSENTIAL_EXPENSE" as const, isArchived: false, monthlyTarget: 0, rollover: false },
  { id: "cat-transport", cashflowClass: "ESSENTIAL_EXPENSE" as const, isArchived: false, monthlyTarget: 5_000_000, rollover: false },
];

describe("budgetAllocationId", () => {
  it("is canonical for a (month, category) pair", () => {
    expect(budgetAllocationId("2026-12", "cat-groceries")).toBe("ba-2026-12-cat-groceries");
  });
});

describe("planAutoAssign", () => {
  it("excludes income categories, covers overspending first and never exceeds Ready to Assign", () => {
    const plan = planAutoAssign({
      computed: computed([
        envelope("cat-salary", 0, 1_000_000),
        envelope("cat-gifts", 0, 0),
        envelope("cat-groceries", 0, -15_000),
        envelope("cat-transport", 0, 0),
      ], 20_000),
      categories,
    });

    expect(plan.map((row) => row.categoryId)).not.toContain("cat-salary");
    expect(plan.map((row) => row.categoryId)).not.toContain("cat-gifts");
    expect(plan[0]).toEqual({ categoryId: "cat-groceries", assigned: 15_000 });
    expect(plan.reduce((s, row) => s + row.assigned, 0)).toBeLessThanOrEqual(20_000);
  });

  it("preserves existing assigned amounts when topping up a deficit", () => {
    const plan = planAutoAssign({
      computed: computed([envelope("cat-groceries", 10_000, -25_000)], 50_000),
      categories,
    });
    expect(plan).toEqual([{ categoryId: "cat-groceries", assigned: 25_000 }]);
  });

  it("assigns nothing when Ready to Assign is zero", () => {
    const plan = planAutoAssign({
      computed: computed([envelope("cat-groceries", 0, -15_000)], 0),
      categories,
    });
    expect(plan).toEqual([]);
  });
});
