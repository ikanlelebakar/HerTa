import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Battery, Wifi, Signal } from "lucide-react";
import { RefreshCw, Search, Settings, ReceiptText, BarChart3, TrendingUp, Plus, Wallet, Landmark } from "lucide-react";
import { cn } from "@/lib/utils";
import { useHerTa } from "@/lib/store";
import { isNativeAndroid } from "@/lib/android-bridge";
import { useAndroidBackNavigation } from "@/hooks/use-android-back";
import { openQuickEntry } from "@/components/mobile/quick-entry";
import { MobileHome } from "@/components/mobile/mobile-home";
import { MobileBudget } from "@/components/mobile/mobile-budget";
import { MobileHistory } from "@/components/mobile/mobile-history";
import { MobileStats } from "@/components/mobile/mobile-stats";
import { MobileAccounts } from "@/components/mobile/mobile-accounts";
import { MobileSettings } from "@/components/mobile/mobile-settings";
import { SmartImportPage } from "@/pages/smart-import";
import { InvestmentsPage } from "@/pages/investments";
import { QuickEntryHost } from "@/components/mobile/quick-entry";
import { useT, useTf } from "@/lib/i18n";

const dockIcons: Record<string, typeof ReceiptText> = {
  history: ReceiptText,
  stats: BarChart3,
  "quick-add": Plus,
  invest: TrendingUp,
  settings: Settings,
  budget: Wallet,
  accounts: Landmark,
};

export function MobileShell({ children }: { children: ReactNode }) {
  const t = useT();
  const tf = useTf();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const mainRef = useRef<HTMLElement>(null);
  const [exitPromptVisible, setExitPromptVisible] = useState(false);
  const nativeAndroid = isNativeAndroid();

  useAndroidBackNavigation({
    pathname,
    navigate: (to) => {
      if (typeof to === "number") navigate(to);
      else navigate(to);
    },
    onExitPromptChange: setExitPromptVisible,
  });

  useEffect(() => {
    mainRef.current?.scrollTo(0, 0);
  }, [pathname]);
  const dock = useHerTa((s) => s.dock);
  const features = useHerTa((s) => s.features) ?? {
    strictZeroBudgeting: true,
    investments: true,
    debtPayoff: true,
    healthCheckup: true,
  };
  const openConflictCount = useHerTa((s) => s.openConflictCount);
  const pinned = dock.filter((d) => {
    if (!d.pinned) return false;
    if (d.id === "invest" && !features.investments) return false;
    return true;
  });

  const views: Record<string, ReactNode> = {
    "/": <MobileHome />,
    "/budget": <MobileBudget />,
    "/transactions": <MobileHistory />,
    "/statistics": <MobileStats />,
    "/health": <MobileStats />,
    "/investments": <InvestmentsPage />,
    "/net-worth": <InvestmentsPage />,
    "/accounts": <MobileAccounts />,
    "/debt-planner": <MobileAccounts />,
    "/settings": <MobileSettings />,
    "/recurring": <MobileHome />,
    "/smart-import": <SmartImportPage />,
  };

  const content = views[pathname] ?? children;
  // Views with their own headers (Budget, History, Stats…) render their own h1;
  // the shell only titles bare routes (Recurring, Smart Import).
  const bareRoutes: Record<string, string> = {
    "/recurring": t("recurring"),
    "/smart-import": t("smartImport"),
  };
  const title = bareRoutes[pathname];

  return (
    <div
      data-mobile-shell="true"
      className="h-screen-dynamic px-safe relative flex w-full flex-col bg-background"
    >
      {/* Status bar (preview-only outside native Android, which renders the real system bar) */}
      {!nativeAndroid && (
        <div className="pt-safe flex min-h-12 items-center justify-between px-6 pt-2 text-[13px] font-semibold">
          <span>9:41</span>
          <div className="flex items-center gap-1.5">
            <Signal className="h-4 w-4" />
            <Wifi className="h-4 w-4" />
            <Battery className="h-4 w-4" />
          </div>
        </div>
      )}

      {/* Top bar */}
      <div className={cn("flex min-h-14 items-center justify-between px-5", nativeAndroid && "pt-safe")}>
        {title ? (
          <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
        ) : (
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-md bg-primary font-mono text-sm font-bold text-primary-foreground">H</div>
            <span className="text-lg font-bold tracking-tight">HerTa</span>
          </div>
        )}
        <div className="flex items-center gap-2">
          <button aria-label="Dashboard" onClick={() => navigate("/")} className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-border font-mono text-sm font-bold">
            H
          </button>
          {!title && (
            <span className="flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 font-mono text-[10px] uppercase text-muted-foreground">
              <RefreshCw className="h-3 w-3" />
              {t("synced")}
            </span>
          )}
          {title && (
            <button aria-label={t("transactions")} className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-border" onClick={() => navigate("/transactions")}>
              <Search className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Content */}
      <main ref={mainRef} className="pb-dock-safe min-h-0 flex-1 overflow-y-auto px-4">{content}</main>

      {/* Double-back exit toast */}
      {exitPromptVisible && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed inset-x-0 bottom-[calc(5.25rem+var(--safe-area-bottom))] z-50 flex justify-center px-4"
        >
          <div className="rounded-full border border-border bg-foreground px-3.5 py-1.5 text-xs font-medium text-background shadow-md">
            {t("mobileBackExitPrompt")}
          </div>
        </div>
      )}

      {/* Floating bottom dock */}
      <div className="bottom-dock-safe pointer-events-none absolute inset-x-0 z-40 flex justify-center">
        <div className="pointer-events-auto flex items-center gap-1 rounded-full border border-border bg-card/95 px-2 py-1.5 shadow-lg backdrop-blur">
          {pinned.map((item) => {
            const Icon = dockIcons[item.id] ?? ReceiptText;
            const active = pathname === routeFor(item.id);
            if (item.id === "quick-add") {
              return (
                <button key={item.id} onClick={openQuickEntry} aria-label="New Transaction" className="mx-1 flex h-12 w-12 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground shadow">
                  <Icon className="h-5 w-5" />
                </button>
              );
            }
            const showConflictBadge = item.id === "settings" && openConflictCount > 0;
            return (
              <button
                key={item.id}
                onClick={() => navigate(routeFor(item.id))}
                title={showConflictBadge ? tf("syncConflictBanner", { count: openConflictCount }) : undefined}
                className={cn(
                  "flex w-14 cursor-pointer flex-col items-center gap-0.5 rounded-full py-1.5 text-[10px]",
                  active ? "text-foreground" : "text-muted-foreground",
                )}
              >
                <span className="relative">
                  <Icon className="h-5 w-5" strokeWidth={active ? 2 : 1.75} />
                  {showConflictBadge && (
                    <span
                      aria-hidden="true"
                      className="absolute -right-2.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground px-1 font-mono text-[9px] font-semibold text-background"
                    >
                      {openConflictCount}
                    </span>
                  )}
                </span>
                {dockLabel(item.id, t)}
              </button>
            );
          })}
        </div>
      </div>
      <QuickEntryHost />
    </div>
  );
}

function routeFor(id: string): string {
  return { history: "/transactions", stats: "/statistics", invest: "/investments", settings: "/settings", budget: "/budget", accounts: "/accounts" }[id] ?? "/";
}

function dockLabel(id: string, t: ReturnType<typeof useT>): string {
  return { history: t("history"), stats: t("stats"), invest: t("invest"), settings: t("settings"), budget: t("budget"), accounts: t("accounts") }[id] ?? "";
}
