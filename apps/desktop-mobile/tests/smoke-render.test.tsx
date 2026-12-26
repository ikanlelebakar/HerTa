import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import React from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { CurrencyFormatProvider } from "../src/lib/currency-format";
import { TooltipProvider } from "../src/components/ui/tooltip";
import { useHerTa } from "../src/lib/store";
import { translate } from "../src/lib/i18n";
import { DashboardPage } from "../src/pages/dashboard";
import { InvestmentsPage } from "../src/pages/investments";
import { NetWorthPage } from "../src/pages/net-worth";
import { DebtPlannerPage } from "../src/pages/debt-planner";
import { HealthPage } from "../src/pages/health";

const SRC = path.resolve(__dirname, "../src");

const pages = [
  ["investments", InvestmentsPage],
  ["dashboard", DashboardPage],
  ["net-worth", NetWorthPage],
  ["debt-planner", DebtPlannerPage],
  ["health", HealthPage],
] as const;

function render(Page: React.ComponentType) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToString(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          CurrencyFormatProvider,
          null,
          React.createElement(TooltipProvider, null, React.createElement(Page)),
        ),
      ),
    ),
  );
}

/** Demo strings that must never appear in a clean-slate render. */
const DEMO_MARKERS = [
  "+2.8%",
  "+ 4 pts",
  "24 recorded",
  "Dec 01, 2025",
  "+11.6%",
  "+2.4%",
  "BCA Tahapan",
  "Food & Dining",
  "7 closed lots",
  "Dec 18",
  "1.240.000",
  "4.913.500",
  "106.000.000",
  "24.000.000",
  "713.250",
  "22.000.000",
  "Reduce dining-out",
  "well above the 20% benchmark",
  "Liabilities are well controlled",
  "comfortable headroom",
  "Overbudget: Debt category",
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    return statSync(full).isDirectory() ? sourceFiles(full) : full.endsWith(".tsx") || full.endsWith(".ts") ? [full] : [];
  });
}

describe("clean-slate page smoke renders", () => {
  beforeEach(async () => {
    await useHerTa.getState().resetAllData();
  });

  it.each(pages)("renders %s without demo content", (_name, Page) => {
    const html = render(Page);
    for (const marker of DEMO_MARKERS) {
      expect(html, `${marker} leaked into clean-slate render`).not.toContain(marker);
    }
  });

  it("ships bilingual empty-state and delta copy", () => {
    expect(translate("noHealthHistory", "en")).toBe("Record income and expenses to evaluate financial health");
    expect(translate("noHealthHistory", "id")).toBe("Catat pemasukan dan pengeluaran untuk menilai kesehatan keuangan");
    expect(translate("noPriorMonthData", "id")).toBe("Belum ada data bulan lalu");
    expect(translate("snapshotsCount", "id", { n: 3 })).toBe("3 tercatat");
  });

  it("guards against selectors that allocate a new array on every store read", () => {
    // Zustand v5 snapshots must be referentially stable: an inline `.filter()`
    // selector re-renders forever ("Maximum update depth exceeded").
    const offenders = sourceFiles(SRC).filter((file) => {
      const source = readFileSync(file, "utf8");
      return /useHerTa\(\s*\(s\)\s*=>\s*s\.\w+\.(filter|map|slice)\(/.test(source);
    });
    expect(offenders).toEqual([]);
  });
});
