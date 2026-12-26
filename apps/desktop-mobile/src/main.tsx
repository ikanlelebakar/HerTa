import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter, RouterProvider, Outlet } from "react-router-dom";
import "./index.css";
import { AppShell } from "@/components/layout/app-shell";
import { CommandPaletteHost } from "@/components/command-palette";
import { NewTransactionHost } from "@/components/new-transaction-modal";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CurrencyFormatProvider } from "@/lib/currency-format";
import { hydrateHerTaStore, startCloudAutoSyncScheduler, useHerTa } from "@/lib/store";
import { isTauriRuntime } from "@/lib/market-transport";
import { translate } from "@/lib/i18n";
import type { Locale } from "@herta/core-engine";
import { DashboardPage } from "@/pages/dashboard";
import { BudgetPage } from "@/pages/budget";
import { TransactionsPage } from "@/pages/transactions";
import { AccountsPage } from "@/pages/accounts";
import { RecurringPage } from "@/pages/recurring";
import { InvestmentsPage } from "@/pages/investments";
import { NetWorthPage } from "@/pages/net-worth";
import { DebtPlannerPage } from "@/pages/debt-planner";
import { StatisticsPage } from "@/pages/statistics";
import { HealthPage } from "@/pages/health";
import { SmartImportPage } from "@/pages/smart-import";
import { SettingsPage } from "@/pages/settings";

const queryClient = new QueryClient();

// Every repository mutation refreshes the Zustand snapshot. Invalidate derived
// queries centrally so no page keeps stale dashboard/budget/account figures.
useHerTa.subscribe(() => {
  void queryClient.invalidateQueries();
});

const router = createBrowserRouter([
  {
    element: (
      <AppShell>
        <Outlet />
        <CommandPaletteHost />
        <NewTransactionHost />
      </AppShell>
    ),
    children: [
      { path: "/", element: <DashboardPage /> },
      { path: "/budget", element: <BudgetPage /> },
      { path: "/transactions", element: <TransactionsPage /> },
      { path: "/accounts", element: <AccountsPage /> },
      { path: "/recurring", element: <RecurringPage /> },
      { path: "/investments", element: <InvestmentsPage /> },
      { path: "/net-worth", element: <NetWorthPage /> },
      { path: "/debt-planner", element: <DebtPlannerPage /> },
      { path: "/statistics", element: <StatisticsPage /> },
      { path: "/health", element: <HealthPage /> },
      { path: "/smart-import", element: <SmartImportPage /> },
      { path: "/settings", element: <SettingsPage /> },
    ],
  },
]);

const root = document.getElementById("root")!;
const bootLocale: Locale = typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("id") ? "id" : "en";

function renderBootFallback(message: string): void {
  root.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.className = "flex min-h-screen items-center justify-center bg-background px-6 text-foreground";
  const card = document.createElement("div");
  card.className = "flex max-w-sm flex-col items-center gap-2 text-center";
  const brand = document.createElement("p");
  brand.className = "label-mono text-muted-foreground";
  brand.textContent = "HerTa";
  const body = document.createElement("p");
  body.className = "text-sm text-muted-foreground";
  body.textContent = message;
  card.append(brand, body);
  wrap.append(card);
  root.append(wrap);
}

async function bootstrap() {
  renderBootFallback(translate("appLoading", bootLocale));
  try {
    await hydrateHerTaStore();
  } catch (error) {
    renderBootFallback(`${translate("appLoadError", bootLocale)} ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (isTauriRuntime()) startCloudAutoSyncScheduler();
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <CurrencyFormatProvider>
            <RouterProvider router={router} />
          </CurrencyFormatProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}

void bootstrap();
