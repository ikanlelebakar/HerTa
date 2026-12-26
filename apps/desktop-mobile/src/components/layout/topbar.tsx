import { useLocation, Link } from "react-router-dom";
import { ChevronRight, Search, Plus } from "lucide-react";
import { useT, type TranslationKey } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { openCommandPalette } from "@/components/command-palette";
import { openNewTransaction } from "@/components/new-transaction-modal";

const crumbs: Record<string, { section: TranslationKey; page: TranslationKey }> = {
  "/": { section: "overview", page: "dashboard" },
  "/budget": { section: "budgetCash", page: "budget" },
  "/transactions": { section: "budgetCash", page: "transactions" },
  "/accounts": { section: "budgetCash", page: "accounts" },
  "/recurring": { section: "budgetCash", page: "recurring" },
  "/investments": { section: "wealthDebt", page: "investments" },
  "/net-worth": { section: "wealthDebt", page: "netWorth" },
  "/debt-planner": { section: "wealthDebt", page: "debtPlanner" },
  "/statistics": { section: "analytics", page: "statistics" },
  "/health": { section: "analytics", page: "health" },
  "/smart-import": { section: "systemTools", page: "smartImport" },
  "/settings": { section: "systemTools", page: "settings" },
};

export function Topbar() {
  const t = useT();
  const { pathname } = useLocation();
  const crumb = crumbs[pathname] ?? crumbs["/"];

  return (
    <header className="flex h-16 shrink-0 items-center justify-between gap-3 border-b border-border bg-background px-6">
      <div className="flex min-w-0 items-center gap-1.5 text-sm">
        <Link to={crumb.section === "overview" ? "/" : `/${crumb.page === "budget" ? "budget" : ""}`.replace(/\/$/, "")} className="truncate text-muted-foreground hover:text-foreground">
          {t(crumb.section)}
        </Link>
        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate font-semibold">{t(crumb.page)}</span>
      </div>
      <div className="flex shrink-0 items-center gap-2.5">
        <button
          onClick={openCommandPalette}
          className="flex h-9 w-52 cursor-pointer items-center gap-2 rounded-md border border-border bg-muted/60 px-3 text-sm text-muted-foreground hover:bg-muted xl:w-64"
        >
          <Search className="h-4 w-4 shrink-0" />
          <span className="truncate">{t("search")}</span>
          <kbd className="ml-auto shrink-0 rounded border border-border bg-background px-1.5 font-mono text-[10px]">⌘K</kbd>
        </button>
        <Button className="shrink-0 whitespace-nowrap" onClick={openNewTransaction}>
          <Plus className="h-4 w-4" />
          {t("newTransaction")}
        </Button>
      </div>
    </header>
  );
}
